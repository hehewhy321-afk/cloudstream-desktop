use crate::doh::{DohProvider, DohResolver};
use crate::m3u8::{decode_url_b64, encode_url_b64, extract_media_segment_urls, rewrite_m3u8};
use crate::media_probe::{
    capture_seek_thumbnail, probe_stream_media, quantize_thumb_bucket, spawn_audio_remux_body,
    StreamMediaInfo,
};
use crate::subtitle::to_webvtt;
use crate::turbo_stream::{StreamPerformanceMode, StreamStatsSnapshot, TurboPrefetcher};
use crate::watch_together::{
    generate_room_code, handle_watch_together_ws, WatchTogetherHostInfo, WatchTogetherHub,
};
use anyhow::{Context, Result};
use axum::body::Body;
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CACHE_CONTROL, CONTENT_LENGTH,
    CONTENT_RANGE, CONTENT_TYPE, RANGE, REFERER,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::Router;
use bytes::Bytes;
use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::{SocketAddr, UdpSocket};
use std::sync::{Arc, RwLock};
use std::time::Instant;
use tokio::sync::{oneshot, Mutex as AsyncMutex, Notify, OnceCell};
use url::Url;
use uuid::Uuid;

const MAX_HLS_CACHE_ITEMS: usize = 6;
const MAX_HLS_CACHE_BYTES: usize = 16 * 1024 * 1024;
const MAX_HLS_SINGLE_SEGMENT_BYTES: usize = 8 * 1024 * 1024;
const MAX_SUBTITLE_BYTES: usize = 4 * 1024 * 1024;
const MAX_ACTIVE_STREAM_SESSIONS: usize = 2;
const MAX_ACTIVE_SUBTITLE_SESSIONS: usize = 16;
const MAX_THUMB_CACHE_ITEMS: usize = 48;
const MAX_LAN_SYNC_BUNDLE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LanSyncHostInfo {
    pub url: String,
    pub lan_ip: String,
    pub port: u16,
    pub pin: String,
    pub qr_payload: String,
}

#[derive(Clone)]
struct LanSyncSession {
    pin: String,
    bundle_json: String,
    incoming_bundles: VecDeque<String>,
}

#[derive(Clone)]
struct CachedHlsSegment {
    content_type: HeaderValue,
    bytes: Bytes,
}

struct HlsSegmentCache {
    items: VecDeque<(String, CachedHlsSegment)>,
    total_bytes: usize,
    in_flight: HashSet<String>,
    ewma_bps: f64,
    hits: u64,
    misses: u64,
}

impl HlsSegmentCache {
    fn new() -> Self {
        Self {
            items: VecDeque::new(),
            total_bytes: 0,
            in_flight: HashSet::new(),
            ewma_bps: 0.0,
            hits: 0,
            misses: 0,
        }
    }

    fn get(&self, url: &str) -> Option<CachedHlsSegment> {
        self.items
            .iter()
            .find(|(k, _)| k == url)
            .map(|(_, v)| v.clone())
    }

    fn contains_or_loading(&self, url: &str) -> bool {
        self.in_flight.contains(url) || self.items.iter().any(|(k, _)| k == url)
    }

    fn insert(&mut self, url: String, seg: CachedHlsSegment) {
        self.in_flight.remove(&url);
        if self.items.iter().any(|(k, _)| k == &url) {
            return;
        }
        let seg_len = seg.bytes.len();
        if seg_len > MAX_HLS_SINGLE_SEGMENT_BYTES {
            return;
        }
        self.total_bytes += seg_len;
        self.items.push_back((url, seg));
        while self.items.len() > MAX_HLS_CACHE_ITEMS || self.total_bytes > MAX_HLS_CACHE_BYTES {
            if let Some((_, popped)) = self.items.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(popped.bytes.len());
            } else {
                break;
            }
        }
    }
}

#[derive(Clone)]
struct StreamSession {
    url: String,
    referer: Option<String>,
    headers: HashMap<String, String>,
    is_hls: bool,
    turbo: Arc<TurboPrefetcher>,
    hls_segments: Arc<RwLock<Vec<String>>>,
    hls_cache: Arc<AsyncMutex<HlsSegmentCache>>,
    probed_info: Arc<OnceCell<StreamMediaInfo>>,
    thumb_cache: Arc<AsyncMutex<VecDeque<(u64, Bytes)>>>,
    thumb_in_flight: Arc<AsyncMutex<HashMap<u64, Arc<Notify>>>>,
    thumb_sem: Arc<tokio::sync::Semaphore>,
    created_at: Instant,
}

#[derive(Clone)]
struct SubtitleSession {
    url: String,
    headers: HashMap<String, String>,
    created_at: Instant,
}

#[derive(Clone)]
struct ProxyState {
    client: Arc<RwLock<reqwest::Client>>,
    doh_provider: Arc<RwLock<DohProvider>>,
    perf_mode: Arc<RwLock<StreamPerformanceMode>>,
    base_url: String,
    streams: Arc<DashMap<String, StreamSession>>,
    subtitles: Arc<DashMap<String, SubtitleSession>>,
    watch_together: Arc<WatchTogetherHub>,
    lan_sync: Arc<AsyncMutex<Option<LanSyncSession>>>,
}

impl ProxyState {
    fn http_client(&self) -> reqwest::Client {
        self.client
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn current_doh(&self) -> DohProvider {
        *self
            .doh_provider
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn current_perf_mode(&self) -> StreamPerformanceMode {
        *self
            .perf_mode
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub struct ProxyServer {
    state: ProxyState,
    shutdown_tx: Option<oneshot::Sender<()>>,
    cast_port: Arc<AsyncMutex<Option<u16>>>,
    cast_shutdown_tx: Arc<std::sync::Mutex<Option<oneshot::Sender<()>>>>,
}

#[derive(Deserialize)]
struct UrlQuery {
    u: Option<String>,
    noprefetch: Option<u8>,
}

#[derive(Deserialize)]
struct RemuxQuery {
    audio: Option<usize>,
    start: Option<f64>,
}
#[derive(Deserialize)]
struct ThumbQuery {
    t: Option<f64>,
}
#[derive(Deserialize)]
struct ImageQuery {
    u: Option<String>,
    r: Option<String>,
}
#[derive(Deserialize)]
struct SyncPinQuery {
    pin: Option<String>,
}

impl ProxyServer {
    /// Start the local HTTP streaming/HLS/subtitle/image proxy strictly on `127.0.0.1:0`.
    pub async fn start() -> Result<Self> {
        Self::start_with_config(None, None, false, None, None).await
    }

    /// Start the local HTTP proxy with optional User-Agent, HTTP proxy, TLS relaxation,
    /// DNS-over-HTTPS provider, and streaming acceleration mode.
    pub async fn start_with_config(
        custom_user_agent: Option<String>,
        http_proxy_url: Option<String>,
        allow_insecure_ssl: bool,
        dns_provider: Option<String>,
        stream_performance_mode: Option<String>,
    ) -> Result<Self> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .context("Failed to bind cs-proxy to 127.0.0.1:0")?;
        let addr: SocketAddr = listener.local_addr()?;
        let base_url = format!("http://127.0.0.1:{}", addr.port());

        let doh = dns_provider
            .as_deref()
            .map(DohProvider::from_str_lossy)
            .unwrap_or(DohProvider::System);
        let perf_mode = stream_performance_mode
            .as_deref()
            .map(StreamPerformanceMode::from_str_lossy)
            .unwrap_or(StreamPerformanceMode::Auto);

        let client = build_proxy_client(
            custom_user_agent.as_deref(),
            http_proxy_url.as_deref(),
            allow_insecure_ssl,
            doh,
        )?;

        let state = ProxyState {
            client: Arc::new(RwLock::new(client)),
            doh_provider: Arc::new(RwLock::new(doh)),
            perf_mode: Arc::new(RwLock::new(perf_mode)),
            base_url,
            streams: Arc::new(DashMap::new()),
            subtitles: Arc::new(DashMap::new()),
            watch_together: Arc::new(WatchTogetherHub::new()),
            lan_sync: Arc::new(AsyncMutex::new(None)),
        };

        let app = build_proxy_router(state.clone());

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async {
                let _ = shutdown_rx.await;
            });
            if let Err(err) = server.await {
                tracing::error!("cs-proxy server error: {err}");
            }
        });

        Ok(Self {
            state,
            shutdown_tx: Some(shutdown_tx),
            cast_port: Arc::new(AsyncMutex::new(None)),
            cast_shutdown_tx: Arc::new(std::sync::Mutex::new(None)),
        })
    }

    /// Hot-update the upstream HTTP client, DoH provider, and streaming acceleration mode.
    pub fn configure_network(
        &self,
        custom_user_agent: Option<String>,
        http_proxy_url: Option<String>,
        allow_insecure_ssl: bool,
        dns_provider: Option<String>,
        stream_performance_mode: Option<String>,
    ) -> Result<()> {
        let doh = dns_provider
            .as_deref()
            .map(DohProvider::from_str_lossy)
            .unwrap_or(DohProvider::System);
        let perf_mode = stream_performance_mode
            .as_deref()
            .map(StreamPerformanceMode::from_str_lossy)
            .unwrap_or(StreamPerformanceMode::Auto);

        let new_client = build_proxy_client(
            custom_user_agent.as_deref(),
            http_proxy_url.as_deref(),
            allow_insecure_ssl,
            doh,
        )?;
        {
            let mut guard = self
                .state
                .client
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = new_client;
        }
        {
            let mut guard = self
                .state
                .doh_provider
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = doh;
        }
        {
            let mut guard = self
                .state
                .perf_mode
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = perf_mode;
        }
        Ok(())
    }

    pub fn base_url(&self) -> String {
        self.state.base_url.clone()
    }

    fn insert_stream_session(
        &self,
        url: String,
        referer: Option<String>,
        headers: HashMap<String, String>,
        link_type: Option<&str>,
    ) -> (String, bool) {
        let session_id = Uuid::new_v4().to_string();
        let is_hls = link_type
            .map(|lt| lt.eq_ignore_ascii_case("m3u8") || lt.eq_ignore_ascii_case("hls"))
            .unwrap_or(false)
            || is_hls_url(&url);

        let turbo = TurboPrefetcher::new(
            url.clone(),
            referer.clone(),
            headers.clone(),
            Arc::clone(&self.state.client),
            Arc::clone(&self.state.perf_mode),
        );

        self.state.streams.insert(
            session_id.clone(),
            StreamSession {
                url,
                referer,
                headers,
                is_hls,
                turbo,
                hls_segments: Arc::new(RwLock::new(Vec::new())),
                hls_cache: Arc::new(AsyncMutex::new(HlsSegmentCache::new())),
                probed_info: Arc::new(OnceCell::new()),
                thumb_cache: Arc::new(AsyncMutex::new(VecDeque::new())),
                thumb_in_flight: Arc::new(AsyncMutex::new(HashMap::new())),
                thumb_sem: Arc::new(tokio::sync::Semaphore::new(4)),
                created_at: Instant::now(),
            },
        );

        // Evict oldest stream sessions so completed videos / switched servers never leak buffers in RAM.
        if self.state.streams.len() > MAX_ACTIVE_STREAM_SESSIONS {
            let mut entries: Vec<(String, Instant)> = self
                .state
                .streams
                .iter()
                .filter(|entry| entry.key() != &session_id)
                .map(|entry| (entry.key().clone(), entry.value().created_at))
                .collect();
            entries.sort_by_key(|(_, created)| *created);
            let remove_count = self
                .state
                .streams
                .len()
                .saturating_sub(MAX_ACTIVE_STREAM_SESSIONS);
            for (old_id, _) in entries.into_iter().take(remove_count) {
                self.state.streams.remove(&old_id);
            }
        }

        (session_id, is_hls)
    }

    /// Drops all cached stream and subtitle sessions to immediately reclaim proxy RAM.
    pub fn clear_media_sessions(&self) {
        self.state.streams.clear();
        self.state.subtitles.clear();
    }

    /// Returns counts of active `(streams, subtitles)` sessions (used in diagnostics and tests).
    pub fn active_session_counts(&self) -> (usize, usize) {
        (self.state.streams.len(), self.state.subtitles.len())
    }

    pub fn register_stream(
        &self,
        url: String,
        referer: Option<String>,
        headers: HashMap<String, String>,
    ) -> String {
        self.register_stream_with_kind(url, referer, headers, None)
    }

    pub fn register_stream_with_kind(
        &self,
        url: String,
        referer: Option<String>,
        headers: HashMap<String, String>,
        link_type: Option<&str>,
    ) -> String {
        let (session_id, is_hls) = self.insert_stream_session(url, referer, headers, link_type);
        if is_hls {
            format!("{}/stream/{}/index.m3u8", self.state.base_url, session_id)
        } else {
            format!("{}/stream/{}/direct", self.state.base_url, session_id)
        }
    }

    /// Ensures the shared on-demand LAN (`0.0.0.0:0`) HTTP/WS server is running
    /// and returns its bound port.
    async fn ensure_lan_server(&self) -> Result<u16> {
        let mut port_guard = self.cast_port.lock().await;
        if let Some(existing) = *port_guard {
            return Ok(existing);
        }

        let listener = tokio::net::TcpListener::bind("0.0.0.0:0")
            .await
            .context("Failed to bind LAN proxy server")?;
        let port = listener.local_addr()?.port();
        let lan_host = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let lan_state = ProxyState {
            client: Arc::clone(&self.state.client),
            doh_provider: Arc::clone(&self.state.doh_provider),
            perf_mode: Arc::clone(&self.state.perf_mode),
            base_url: format!("http://{lan_host}:{port}"),
            streams: Arc::clone(&self.state.streams),
            subtitles: Arc::clone(&self.state.subtitles),
            watch_together: Arc::clone(&self.state.watch_together),
            lan_sync: Arc::clone(&self.state.lan_sync),
        };
        let app = build_proxy_router(lan_state);
        let (tx, rx) = oneshot::channel::<()>();
        if let Ok(mut guard) = self.cast_shutdown_tx.lock() {
            *guard = Some(tx);
        }
        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async {
                let _ = rx.await;
            });
            if let Err(err) = server.await {
                tracing::error!("cs-proxy LAN server error: {err}");
            }
        });
        *port_guard = Some(port);
        Ok(port)
    }

    /// Registers a stream and ensures an on-demand LAN (`0.0.0.0:0`) cast proxy is running
    /// so devices on the same network (Smart TVs, VLC mobile, Chromecast apps) can play it.
    pub async fn register_cast_stream(
        &self,
        url: String,
        referer: Option<String>,
        headers: HashMap<String, String>,
        link_type: Option<&str>,
    ) -> Result<String> {
        let port = self.ensure_lan_server().await?;
        let lan_host = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let (session_id, is_hls) = self.insert_stream_session(url, referer, headers, link_type);

        let base = format!("http://{lan_host}:{port}");
        if is_hls {
            Ok(format!("{base}/stream/{session_id}/index.m3u8"))
        } else {
            Ok(format!("{base}/stream/{session_id}/direct"))
        }
    }

    /// Ensures the LAN proxy/WebSocket server is listening and returns connection URLs
    /// for hosting a LAN Watch Together room.
    pub async fn start_watch_together_host(
        &self,
        room_code: Option<String>,
    ) -> Result<WatchTogetherHostInfo> {
        let port = self.ensure_lan_server().await?;
        let lan_host = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let code = room_code
            .as_deref()
            .map(WatchTogetherHub::normalize_code)
            .unwrap_or_else(generate_room_code);
        Ok(WatchTogetherHostInfo {
            lan_ws_url: format!("ws://{lan_host}:{port}/ws/watch-together/{code}"),
            local_ws_url: format!("ws://127.0.0.1:{port}/ws/watch-together/{code}"),
            room_code: code,
            port,
        })
    }

    /// Starts (or refreshes) a PIN-protected LAN device sync session on the shared LAN server.
    pub async fn start_lan_sync_host(
        &self,
        bundle_json: String,
    ) -> Result<LanSyncHostInfo> {
        let port = self.ensure_lan_server().await?;
        let lan_ip = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let raw_num = (Uuid::new_v4().as_u128() % 900_000) + 100_000;
        let pin = format!("{raw_num:06}");
        {
            let mut guard = self.state.lan_sync.lock().await;
            *guard = Some(LanSyncSession {
                pin: pin.clone(),
                bundle_json,
                incoming_bundles: VecDeque::new(),
            });
        }
        Ok(LanSyncHostInfo {
            url: format!("http://{lan_ip}:{port}"),
            lan_ip: lan_ip.clone(),
            port,
            pin: pin.clone(),
            qr_payload: format!("cssync://{lan_ip}:{port}/{pin}"),
        })
    }

    /// Updates the hosted snapshot JSON served to LAN sync peers.
    pub async fn update_lan_sync_bundle(&self, bundle_json: String) {
        let mut guard = self.state.lan_sync.lock().await;
        if let Some(session) = guard.as_mut() {
            session.bundle_json = bundle_json;
        }
    }

    /// Drains any JSON bundles pushed by LAN peers so the host can merge them into SQLite.
    pub async fn take_lan_sync_incoming(&self) -> Vec<String> {
        let mut guard = self.state.lan_sync.lock().await;
        if let Some(session) = guard.as_mut() {
            session.incoming_bundles.drain(..).collect()
        } else {
            Vec::new()
        }
    }

    /// Clears the active LAN sync pairing session and PIN.
    pub async fn stop_lan_sync_host(&self) {
        let mut guard = self.state.lan_sync.lock().await;
        *guard = None;
    }

    pub async fn probe_url_tracks(
        &self,
        url: &str,
        referer: Option<&str>,
        headers: &HashMap<String, String>,
    ) -> StreamMediaInfo {
        probe_stream_media(url, referer, headers).await
    }

    pub fn register_subtitle(&self, url: String, headers: HashMap<String, String>) -> String {
        let sub_id = Uuid::new_v4().to_string();
        self.state.subtitles.insert(
            sub_id.clone(),
            SubtitleSession {
                url,
                headers,
                created_at: Instant::now(),
            },
        );
        if self.state.subtitles.len() > MAX_ACTIVE_SUBTITLE_SESSIONS {
            let mut entries: Vec<(String, Instant)> = self
                .state
                .subtitles
                .iter()
                .filter(|entry| entry.key() != &sub_id)
                .map(|entry| (entry.key().clone(), entry.value().created_at))
                .collect();
            entries.sort_by_key(|(_, created)| *created);
            let remove_count = self
                .state
                .subtitles
                .len()
                .saturating_sub(MAX_ACTIVE_SUBTITLE_SESSIONS);
            for (old_id, _) in entries.into_iter().take(remove_count) {
                self.state.subtitles.remove(&old_id);
            }
        }
        format!("{}/subtitle/{}", self.state.base_url, sub_id)
    }

    pub fn image_proxy_url(&self, url: &str, referer: Option<&str>) -> String {
        let encoded_u = encode_url_b64(url);
        match referer {
            Some(r) if !r.trim().is_empty() => {
                format!(
                    "{}/image?u={}&r={}",
                    self.state.base_url,
                    encoded_u,
                    encode_url_b64(r)
                )
            }
            _ => format!("{}/image?u={}", self.state.base_url, encoded_u),
        }
    }
}

impl Drop for ProxyServer {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Ok(mut guard) = self.cast_shutdown_tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
    }
}

fn build_proxy_router(state: ProxyState) -> Router {
    Router::new()
        .route("/stream/{session_id}/index.m3u8", any(handle_playlist))
        .route("/stream/{session_id}/playlist", any(handle_playlist))
        .route("/stream/{session_id}/segment", any(handle_segment))
        .route("/stream/{session_id}/direct", any(handle_direct))
        .route("/stream/{session_id}/raw", any(handle_raw))
        .route(
            "/stream/{session_id}/tracks",
            get(handle_tracks).options(handle_cors_preflight),
        )
        .route(
            "/stream/{session_id}/remux",
            get(handle_remux).options(handle_cors_preflight),
        )
        .route(
            "/stream/{session_id}/stats",
            get(handle_stats).options(handle_cors_preflight),
        )
        .route(
            "/stream/{session_id}/thumb",
            get(handle_thumb).options(handle_cors_preflight),
        )
        .route(
            "/subtitle/{sub_id}",
            get(handle_subtitle).options(handle_cors_preflight),
        )
        .route("/image", get(handle_image).options(handle_cors_preflight))
        .route(
            "/ws/watch-together/{room_code}",
            get(ws_watch_together_handler),
        )
        .route(
            "/sync/bundle",
            get(handle_lan_sync_get).options(handle_cors_preflight),
        )
        .route(
            "/sync/push",
            post(handle_lan_sync_push).options(handle_cors_preflight),
        )
        .with_state(state)
}

async fn handle_lan_sync_get(
    State(state): State<ProxyState>,
    Query(query): Query<SyncPinQuery>,
) -> Response {
    let provided = query.pin.unwrap_or_default();
    let guard = state.lan_sync.lock().await;
    let Some(session) = guard.as_ref() else {
        return error_response(StatusCode::NOT_FOUND, "No active LAN sync session");
    };
    if provided.trim() != session.pin {
        return error_response(StatusCode::FORBIDDEN, "Invalid LAN sync PIN");
    }
    let body = session.bundle_json.clone();
    drop(guard);
    let mut resp = Response::new(Body::from(body));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_lan_sync_push(
    State(state): State<ProxyState>,
    Query(query): Query<SyncPinQuery>,
    body: axum::body::Bytes,
) -> Response {
    let provided = query.pin.unwrap_or_default();
    if body.len() > MAX_LAN_SYNC_BUNDLE_BYTES {
        return error_response(StatusCode::PAYLOAD_TOO_LARGE, "Sync bundle exceeds 8 MiB");
    }
    let Ok(payload) = std::str::from_utf8(&body) else {
        return error_response(StatusCode::BAD_REQUEST, "Sync payload must be UTF-8 JSON");
    };
    if serde_json::from_str::<serde_json::Value>(payload).is_err() {
        return error_response(StatusCode::BAD_REQUEST, "Invalid JSON sync payload");
    }
    let mut guard = state.lan_sync.lock().await;
    let Some(session) = guard.as_mut() else {
        return error_response(StatusCode::NOT_FOUND, "No active LAN sync session");
    };
    if provided.trim() != session.pin {
        return error_response(StatusCode::FORBIDDEN, "Invalid LAN sync PIN");
    }
    if session.incoming_bundles.len() >= 16 {
        session.incoming_bundles.pop_front();
    }
    session.incoming_bundles.push_back(payload.to_string());
    session.bundle_json = payload.to_string();
    drop(guard);

    let mut resp = Response::new(Body::from(r#"{"ok":true}"#));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn ws_watch_together_handler(
    ws: WebSocketUpgrade,
    Path(room_code): Path<String>,
    State(state): State<ProxyState>,
) -> Response {
    handle_watch_together_ws(ws, Arc::clone(&state.watch_together), room_code).await
}

fn detect_lan_ip() -> Option<String> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    let addr = socket.local_addr().ok()?;
    Some(addr.ip().to_string())
}

async fn handle_cors_preflight() -> Response {
    let mut resp = StatusCode::NO_CONTENT.into_response();
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_playlist(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    Query(query): Query<UrlQuery>,
    method: Method,
) -> Response {
    if method == Method::OPTIONS {
        return handle_cors_preflight().await;
    }

    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let target_url = match query.u {
        Some(ref encoded) => match decode_target_url(encoded) {
            Some(u) => u,
            None => return error_response(StatusCode::BAD_REQUEST, "Invalid target URL"),
        },
        None => session.url.clone(),
    };

    let req_headers = build_upstream_headers(&session.headers, session.referer.as_deref(), None);
    let client = state.http_client();
    let upstream = match client.get(&target_url).headers(req_headers).send().await {
        Ok(r) => r,
        Err(e) => return error_response(StatusCode::BAD_GATEWAY, &format!("Upstream error: {e}")),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let final_url = upstream.url().clone();
    if !status.is_success() {
        return error_response(status, &format!("Upstream returned HTTP {status}"));
    }

    let body_text = match upstream.text().await {
        Ok(t) => t,
        Err(e) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("Failed to read playlist: {e}"),
            )
        }
    };

    let base_parsed = final_url;
    let segments = extract_media_segment_urls(&body_text, &base_parsed);
    if !segments.is_empty() && query.noprefetch != Some(1) {
        {
            let mut guard = session
                .hls_segments
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = segments;
        }
        let lookahead = hls_lookahead_count(state.current_perf_mode());
        schedule_hls_prefetch(&state, &session, 0, lookahead).await;
    }

    let rewritten = rewrite_m3u8(&body_text, &base_parsed, &state.base_url, &session_id);

    let mut resp = Response::new(Body::from(rewritten));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.apple.mpegurl; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

fn hls_lookahead_count(mode: StreamPerformanceMode) -> usize {
    match mode {
        StreamPerformanceMode::Turbo => 3,
        StreamPerformanceMode::Auto => 2,
        StreamPerformanceMode::Saver => 1,
    }
}

async fn schedule_hls_prefetch(
    state: &ProxyState,
    session: &StreamSession,
    start_idx: usize,
    count: usize,
) {
    if count == 0 {
        return;
    }
    let targets: Vec<String> = {
        let list = session
            .hls_segments
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        list.iter()
            .skip(start_idx)
            .take(count)
            .cloned()
            .collect()
    };
    if targets.is_empty() {
        return;
    }

    let mut queued = Vec::new();
    {
        let mut cache = session.hls_cache.lock().await;
        for url in targets {
            if !cache.contains_or_loading(&url) {
                cache.in_flight.insert(url.clone());
                queued.push(url);
            }
        }
    }

    for seg_url in queued {
        let client = state.http_client();
        let headers = session.headers.clone();
        let referer = session.referer.clone();
        let cache_arc = Arc::clone(&session.hls_cache);

        tokio::spawn(async move {
            let started = Instant::now();
            let req_headers = build_upstream_headers(&headers, referer.as_deref(), None);
            let fetched = match client.get(&seg_url).headers(req_headers).send().await {
                Ok(resp) if resp.status().is_success() => {
                    let ct = resp
                        .headers()
                        .get(CONTENT_TYPE)
                        .cloned()
                        .unwrap_or_else(|| HeaderValue::from_static("video/mp2t"));
                    match crate::turbo_stream::read_bounded_bytes(resp, MAX_HLS_SINGLE_SEGMENT_BYTES)
                        .await
                    {
                        Ok(bytes) => Some((ct, bytes, started.elapsed().as_secs_f64().max(0.001))),
                        Err(_) => None,
                    }
                }
                _ => None,
            };

            let mut cache = cache_arc.lock().await;
            if let Some((content_type, bytes, secs)) = fetched {
                let bps = (bytes.len() as f64) / secs;
                cache.ewma_bps = if cache.ewma_bps == 0.0 {
                    bps
                } else {
                    0.7 * cache.ewma_bps + 0.3 * bps
                };
                cache.insert(seg_url, CachedHlsSegment { content_type, bytes });
            } else {
                cache.in_flight.remove(&seg_url);
            }
        });
    }
}

async fn handle_segment(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    Query(query): Query<UrlQuery>,
    method: Method,
    incoming_headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return handle_cors_preflight().await;
    }

    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let Some(target_url) = query.u.as_deref().and_then(decode_target_url) else {
        return error_response(StatusCode::BAD_REQUEST, "Missing or invalid 'u' query param");
    };

    // Fast path for HLS segment cache hits on plain GET (no Range)
    if method == Method::GET && !incoming_headers.contains_key(RANGE) {
        let cached = {
            let mut cache = session.hls_cache.lock().await;
            if let Some(hit) = cache.get(&target_url) {
                cache.hits += 1;
                Some(hit)
            } else {
                cache.misses += 1;
                None
            }
        };

        let next_idx = {
            let list = session
                .hls_segments
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            list.iter().position(|u| u == &target_url).map(|i| i + 1)
        };
        if let Some(idx) = next_idx {
            let lookahead = hls_lookahead_count(state.current_perf_mode());
            schedule_hls_prefetch(&state, &session, idx, lookahead).await;
        }

        if let Some(seg) = cached {
            let mut resp = Response::new(Body::from(seg.bytes.clone()));
            *resp.status_mut() = StatusCode::OK;
            resp.headers_mut().insert(CONTENT_TYPE, seg.content_type);
            if let Ok(cl) = HeaderValue::from_str(&seg.bytes.len().to_string()) {
                resp.headers_mut().insert(CONTENT_LENGTH, cl);
            }
            resp.headers_mut()
                .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            apply_cors_headers(resp.headers_mut());
            return resp;
        }
    }

    let client = state.http_client();
    proxy_byte_stream(&client, &target_url, &session, &incoming_headers, method).await
}

async fn handle_direct(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    method: Method,
    incoming_headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return handle_cors_preflight().await;
    }

    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    if method == Method::GET || method == Method::HEAD {
        let range_str = incoming_headers.get(RANGE).and_then(|v| v.to_str().ok());
        if let Some(turbo_resp) = session
            .turbo
            .serve_range(range_str, method == Method::HEAD)
            .await
        {
            return turbo_resp;
        }
    }

    let client = state.http_client();
    proxy_byte_stream(
        &client,
        &session.url,
        &session,
        &incoming_headers,
        method,
    )
    .await
}

async fn handle_raw(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    method: Method,
    incoming_headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return handle_cors_preflight().await;
    }

    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let client = state.http_client();
    proxy_byte_stream(&client, &session.url, &session, &incoming_headers, method).await
}

async fn handle_tracks(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
) -> Response {
    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let info = session
        .probed_info
        .get_or_init(|| async {
            if session.is_hls {
                probe_stream_media(
                    &session.url,
                    session.referer.as_deref(),
                    &session.headers,
                )
                .await
            } else {
                // Probe through local loopback Turbo proxy so ffprobe inherits DoH, proxy,
                // custom headers, and multi-connection Range prefetching.
                let local_direct = format!("{}/stream/{}/direct", state.base_url, session_id);
                let empty_headers = HashMap::new();
                probe_stream_media(&local_direct, None, &empty_headers).await
            }
        })
        .await;

    let body = serde_json::to_string(info).unwrap_or_else(|_| "{}".to_string());
    let mut resp = Response::new(Body::from(body));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_remux(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    Query(query): Query<RemuxQuery>,
) -> Response {
    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let audio_idx = query.audio.unwrap_or(0);
    let start_secs = query.start.unwrap_or(0.0).max(0.0);

    let (input_url, referer, headers_owned) = if session.is_hls {
        (
            session.url.clone(),
            session.referer.clone(),
            session.headers.clone(),
        )
    } else {
        // Pull through local loopback Turbo prefetcher so ffmpeg benefits from
        // 2x-6x parallel Range workers, DoH DNS, HTTP proxy, and injected headers.
        (
            format!("{}/stream/{}/direct", state.base_url, session_id),
            None,
            HashMap::new(),
        )
    };

    let body = match spawn_audio_remux_body(
        &input_url,
        referer.as_deref(),
        &headers_owned,
        audio_idx,
        start_secs,
    ) {
        Ok(b) => b,
        Err(e) => return error_response(StatusCode::BAD_GATEWAY, &format!("{e:#}")),
    };

    let mut resp = Response::new(body);
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    apply_cors_headers(resp.headers_mut());
    resp
}

fn thumb_source_url(base_url: &str, session_id: &str, is_hls: bool) -> String {
    if is_hls {
        format!("{base_url}/stream/{session_id}/index.m3u8?noprefetch=1")
    } else {
        format!("{base_url}/stream/{session_id}/raw")
    }
}

async fn read_cached_thumb(session: &StreamSession, bucket: u64) -> Option<Bytes> {
    let mut cache = session.thumb_cache.lock().await;
    if let Some(pos) = cache.iter().position(|(k, _)| *k == bucket) {
        if let Some(entry) = cache.remove(pos) {
            let bytes = entry.1.clone();
            cache.push_back(entry);
            return Some(bytes);
        }
    }
    None
}

async fn store_cached_thumb(session: &StreamSession, bucket: u64, bytes: Bytes) {
    let mut cache = session.thumb_cache.lock().await;
    cache.retain(|(k, _)| *k != bucket);
    cache.push_back((bucket, bytes));
    while cache.len() > MAX_THUMB_CACHE_ITEMS {
        cache.pop_front();
    }
}

fn spawn_prewarm_thumb_bucket(
    base_url: String,
    session_id: String,
    session: StreamSession,
    bucket: u64,
) {
    tokio::spawn(async move {
        if read_cached_thumb(&session, bucket).await.is_some() {
            return;
        }
        let Ok(permit) = session.thumb_sem.clone().try_acquire_owned() else {
            return;
        };
        let notify = {
            let mut in_flight = session.thumb_in_flight.lock().await;
            if in_flight.contains_key(&bucket) {
                return;
            }
            let n = Arc::new(Notify::new());
            in_flight.insert(bucket, Arc::clone(&n));
            n
        };

        let local_url = thumb_source_url(&base_url, &session_id, session.is_hls);
        let empty_headers = HashMap::new();
        let res = capture_seek_thumbnail(&local_url, None, &empty_headers, bucket as f64).await;
        if let Ok(bytes) = res {
            store_cached_thumb(&session, bucket, bytes).await;
        }

        let mut in_flight = session.thumb_in_flight.lock().await;
        in_flight.remove(&bucket);
        drop(in_flight);
        notify.notify_waiters();
        drop(permit);
    });
}

fn thumb_jpeg_response(bytes: Bytes) -> Response {
    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_thumb(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
    Query(query): Query<ThumbQuery>,
) -> Response {
    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let bucket = quantize_thumb_bucket(query.t.unwrap_or(0.0));

    // Fast path: check bounded LRU cache first
    if let Some(bytes) = read_cached_thumb(&session, bucket).await {
        spawn_prewarm_thumb_bucket(
            state.base_url.clone(),
            session_id,
            session,
            bucket.saturating_add(10),
        );
        return thumb_jpeg_response(bytes);
    }

    // Deduplicate concurrent requests for the same 10s bucket
    let (owner_notify, wait_notify) = {
        let mut in_flight = session.thumb_in_flight.lock().await;
        if let Some(existing) = in_flight.get(&bucket) {
            (None, Some(Arc::clone(existing)))
        } else {
            let n = Arc::new(Notify::new());
            in_flight.insert(bucket, Arc::clone(&n));
            (Some(n), None)
        }
    };

    if let Some(existing_notify) = wait_notify {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(6),
            existing_notify.notified(),
        )
        .await;
        if let Some(bytes) = read_cached_thumb(&session, bucket).await {
            return thumb_jpeg_response(bytes);
        }
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut());
        return resp;
    }

    let notify = owner_notify.expect("owner notify present when not waiting");

    let permit = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        session.thumb_sem.clone().acquire_owned(),
    )
    .await
    .map_err(|_| ())
    .and_then(|r| r.map_err(|_| ()));

    let result = match permit {
        Ok(_permit) => {
            // Pull via local loopback /raw (direct) or ?noprefetch=1 (HLS) so ffmpeg reuses
            // cs-proxy's warm keep-alive TLS pool + DoH without touching TurboPrefetcher's cursor.
            let local_url = thumb_source_url(&state.base_url, &session_id, session.is_hls);
            let empty_headers = HashMap::new();
            capture_seek_thumbnail(&local_url, None, &empty_headers, bucket as f64).await
        }
        Err(_) => Err(anyhow::anyhow!("thumbnail semaphore timed out")),
    };

    if let Ok(ref bytes) = result {
        store_cached_thumb(&session, bucket, bytes.clone()).await;
    }

    {
        let mut in_flight = session.thumb_in_flight.lock().await;
        in_flight.remove(&bucket);
    }
    notify.notify_waiters();

    match result {
        Ok(bytes) => {
            spawn_prewarm_thumb_bucket(
                state.base_url.clone(),
                session_id,
                session,
                bucket.saturating_add(10),
            );
            thumb_jpeg_response(bytes)
        }
        Err(_) => {
            let mut resp = StatusCode::NO_CONTENT.into_response();
            apply_cors_headers(resp.headers_mut());
            resp
        }
    }
}

async fn handle_stats(
    State(state): State<ProxyState>,
    Path(session_id): Path<String>,
) -> Response {
    let Some(session) = state.streams.get(&session_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown stream session");
    };

    let doh_str = state.current_doh().as_str();
    let snapshot: StreamStatsSnapshot = if session.is_hls {
        let mode = state.current_perf_mode();
        let lookahead = hls_lookahead_count(mode);
        let cache = session.hls_cache.lock().await;
        StreamStatsSnapshot {
            mode: mode.as_str().to_string(),
            active_profile: match mode {
                StreamPerformanceMode::Turbo => "turbo".to_string(),
                StreamPerformanceMode::Saver => "saver".to_string(),
                StreamPerformanceMode::Auto => "hls-adaptive".to_string(),
            },
            workers: lookahead,
            throughput_bps: cache.ewma_bps.round() as u64,
            buffered_ahead_bytes: cache.total_bytes as u64,
            total_bytes: None,
            cache_hits: cache.hits,
            cache_misses: cache.misses,
            turbo_active: cache.hits > 0 || cache.total_bytes > 0,
            doh_provider: doh_str.to_string(),
        }
    } else {
        session.turbo.stats(doh_str).await
    };

    let body = serde_json::to_string(&snapshot).unwrap_or_else(|_| "{}".to_string());
    let mut resp = Response::new(Body::from(body));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn proxy_byte_stream(
    client: &reqwest::Client,
    target_url: &str,
    session: &StreamSession,
    incoming_headers: &HeaderMap,
    method: Method,
) -> Response {
    let range_header = incoming_headers.get(RANGE);
    let req_headers =
        build_upstream_headers(&session.headers, session.referer.as_deref(), range_header);

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let upstream = match client
        .request(req_method, target_url)
        .headers(req_headers)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return error_response(StatusCode::BAD_GATEWAY, &format!("Upstream error: {e}")),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let upstream_headers = upstream.headers().clone();

    let mut resp = if method == Method::HEAD {
        Response::new(Body::empty())
    } else {
        Response::new(Body::from_stream(upstream.bytes_stream()))
    };
    *resp.status_mut() = status;

    for hdr in [CONTENT_TYPE, CONTENT_LENGTH, CONTENT_RANGE, ACCEPT_RANGES] {
        if let Some(val) = upstream_headers.get(&hdr) {
            resp.headers_mut().insert(hdr, val.clone());
        }
    }
    if !resp.headers().contains_key(ACCEPT_RANGES) {
        resp.headers_mut()
            .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }

    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_subtitle(
    State(state): State<ProxyState>,
    Path(sub_id): Path<String>,
) -> Response {
    let Some(sub) = state.subtitles.get(&sub_id).map(|s| s.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "Unknown subtitle ID");
    };

    let req_headers = build_upstream_headers(&sub.headers, None, None);
    let client = state.http_client();
    let upstream = match client.get(&sub.url).headers(req_headers).send().await {
        Ok(r) => r,
        Err(e) => return error_response(StatusCode::BAD_GATEWAY, &format!("Upstream error: {e}")),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() {
        return error_response(status, &format!("Upstream subtitle HTTP {status}"));
    }

    let bytes = match crate::turbo_stream::read_bounded_bytes(upstream, MAX_SUBTITLE_BYTES).await {
        Ok(b) => b,
        Err(e) => {
            return error_response(
                StatusCode::BAD_GATEWAY,
                &format!("Failed to read subtitle bytes: {e}"),
            )
        }
    };

    let vtt = to_webvtt(&bytes);
    let mut resp = Response::new(Body::from(vtt));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/vtt; charset=utf-8"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

async fn handle_image(
    State(state): State<ProxyState>,
    Query(query): Query<ImageQuery>,
) -> Response {
    let Some(target_url) = query.u.as_deref().and_then(decode_target_url) else {
        return error_response(StatusCode::BAD_REQUEST, "Missing or invalid 'u' query param");
    };
    let referer = query.r.as_deref().and_then(decode_target_url);

    let req_headers = build_upstream_headers(&HashMap::new(), referer.as_deref(), None);
    let client = state.http_client();
    let upstream = match client
        .get(&target_url)
        .headers(req_headers)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return error_response(StatusCode::BAD_GATEWAY, &format!("Upstream error: {e}")),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = upstream.headers().get(CONTENT_TYPE).cloned();
    let content_length = upstream.headers().get(CONTENT_LENGTH).cloned();

    let mut resp = Response::new(Body::from_stream(upstream.bytes_stream()));
    *resp.status_mut() = status;
    if let Some(ct) = content_type {
        resp.headers_mut().insert(CONTENT_TYPE, ct);
    }
    if let Some(cl) = content_length {
        resp.headers_mut().insert(CONTENT_LENGTH, cl);
    }
    resp.headers_mut().insert(
        CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    apply_cors_headers(resp.headers_mut());
    resp
}

fn decode_target_url(raw: &str) -> Option<String> {
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return Some(raw.to_string());
    }
    decode_url_b64(raw)
}

fn build_upstream_headers(
    headers: &HashMap<String, String>,
    referer: Option<&str>,
    range: Option<&HeaderValue>,
) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (k, v) in headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            map.insert(name, val);
        }
    }
    if let Some(r) = referer {
        if !r.is_empty() && !map.contains_key(REFERER) {
            if let Ok(val) = HeaderValue::from_str(r) {
                map.insert(REFERER, val);
            }
        }
    }
    if let Some(rng) = range {
        map.insert(RANGE, rng.clone());
    }
    map
}

fn apply_cors_headers(headers: &mut HeaderMap) {
    headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(
        ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, OPTIONS"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Length, Content-Range, Accept-Ranges, Content-Type"),
    );
}

fn error_response(status: StatusCode, msg: &str) -> Response {
    let mut resp = (status, msg.to_string()).into_response();
    apply_cors_headers(resp.headers_mut());
    resp
}

fn is_hls_url(url: &str) -> bool {
    if let Ok(parsed) = Url::parse(url) {
        parsed.path().to_ascii_lowercase().ends_with(".m3u8")
    } else {
        url.to_ascii_lowercase().contains(".m3u8")
    }
}

fn build_proxy_client(
    custom_user_agent: Option<&str>,
    http_proxy_url: Option<&str>,
    allow_insecure_ssl: bool,
    doh: DohProvider,
) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::limited(10))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(32)
        .connect_timeout(std::time::Duration::from_secs(15));

    if doh != DohProvider::System {
        builder = builder.dns_resolver(Arc::new(DohResolver::new(doh)));
    }

    if let Some(ua) = custom_user_agent {
        let trimmed = ua.trim();
        if !trimmed.is_empty() {
            builder = builder.user_agent(trimmed);
        }
    }

    if let Some(proxy_url) = http_proxy_url {
        let trimmed = proxy_url.trim();
        if !trimmed.is_empty() {
            let proxy = reqwest::Proxy::all(trimmed)
                .with_context(|| format!("Invalid HTTP proxy URL: {trimmed}"))?;
            builder = builder.proxy(proxy);
        }
    }

    if allow_insecure_ssl {
        builder = builder.danger_accept_invalid_certs(true);
    }

    builder
        .build()
        .context("Failed to build reqwest client for cs-proxy")
}
