use axum::body::Body;
use axum::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CONTENT_LENGTH, CONTENT_RANGE,
    CONTENT_TYPE, RANGE, REFERER,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bytes::{Bytes, BytesMut};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Notify, OnceCell};

pub const TURBO_CHUNK_SIZE: u64 = 2 * 1024 * 1024; // 2 MiB chunks
pub const MIN_TURBO_FILE_SIZE: u64 = 4 * 1024 * 1024; // Enable parallel range cache at >= 4 MiB
const MAX_CACHE_BYTES: usize = 32 * 1024 * 1024; // Hard memory cap per stream session (avoids doubling libmpv's demuxer)
const MAX_CHUNK_RETRIES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamPerformanceMode {
    Auto,
    Turbo,
    Saver,
}

impl StreamPerformanceMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "turbo" | "high" | "fast" => Self::Turbo,
            "saver" | "low" | "slow" | "data_saver" => Self::Saver,
            _ => Self::Auto,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Turbo => "turbo",
            Self::Saver => "saver",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamStatsSnapshot {
    pub mode: String,
    pub active_profile: String,
    pub workers: usize,
    pub throughput_bps: u64,
    pub buffered_ahead_bytes: u64,
    pub total_bytes: Option<u64>,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub turbo_active: bool,
    pub doh_provider: String,
}

#[derive(Debug, Clone)]
struct TurboMeta {
    total_size: u64,
    content_type: String,
}

#[derive(Debug, Clone, Copy)]
struct AdaptiveProfile {
    name: &'static str,
    workers: usize,
    lookahead_chunks: u64,
    behind_chunks: u64,
}

enum ChunkSlot {
    Ready(Bytes),
    Loading(Arc<Notify>),
}

struct ChunkCacheState {
    chunks: HashMap<u64, ChunkSlot>,
    cursor_chunk: u64,
    ewma_bps: f64,
    cache_hits: u64,
    cache_misses: u64,
    active_prefetch: usize,
    last_reader_activity: Instant,
}

impl ChunkCacheState {
    fn new() -> Self {
        Self {
            chunks: HashMap::new(),
            cursor_chunk: 0,
            ewma_bps: 0.0,
            cache_hits: 0,
            cache_misses: 0,
            active_prefetch: 0,
            last_reader_activity: Instant::now(),
        }
    }

    fn total_cached_bytes(&self) -> usize {
        self.chunks
            .values()
            .map(|slot| match slot {
                ChunkSlot::Ready(b) => b.len(),
                ChunkSlot::Loading(_) => 0,
            })
            .sum()
    }

    fn buffered_ahead_bytes(&self) -> u64 {
        let mut total = 0u64;
        for idx in self.cursor_chunk.. {
            if let Some(ChunkSlot::Ready(b)) = self.chunks.get(&idx) {
                total += b.len() as u64;
            } else {
                break;
            }
        }
        total
    }
}

fn compute_profile(mode: StreamPerformanceMode, ewma_bps: f64) -> AdaptiveProfile {
    match mode {
        StreamPerformanceMode::Turbo => AdaptiveProfile {
            name: "turbo",
            workers: 6,
            lookahead_chunks: 12, // 24 MiB lookahead (stacks cleanly with libmpv's demuxer)
            behind_chunks: 1,     // 2 MiB behind seek cursor
        },
        StreamPerformanceMode::Saver => AdaptiveProfile {
            name: "saver",
            workers: 2,
            lookahead_chunks: 4, // 8 MiB lookahead
            behind_chunks: 1,    // 2 MiB behind seek cursor
        },
        StreamPerformanceMode::Auto => {
            // Cold start (ewma == 0) starts at 6 parallel workers for instant throughput
            // and quickly adapts if the link turns out slow (< 2.5 MB/s) or medium (2.5 - 6 MB/s).
            if ewma_bps == 0.0 || ewma_bps >= 6_000_000.0 {
                AdaptiveProfile {
                    name: "turbo",
                    workers: 6,
                    lookahead_chunks: 12, // 24 MiB lookahead
                    behind_chunks: 1,
                }
            } else if ewma_bps >= 2_500_000.0 {
                AdaptiveProfile {
                    name: "balanced",
                    workers: 4,
                    lookahead_chunks: 8, // 16 MiB lookahead
                    behind_chunks: 1,
                }
            } else {
                AdaptiveProfile {
                    name: "saver",
                    workers: 2,
                    lookahead_chunks: 4, // 8 MiB lookahead
                    behind_chunks: 1,
                }
            }
        }
    }
}

pub struct TurboPrefetcher {
    url: String,
    referer: Option<String>,
    headers: HashMap<String, String>,
    client: Arc<RwLock<reqwest::Client>>,
    mode: Arc<RwLock<StreamPerformanceMode>>,
    meta: OnceCell<Option<TurboMeta>>,
    cache: Arc<Mutex<ChunkCacheState>>,
}

impl TurboPrefetcher {
    pub fn new(
        url: String,
        referer: Option<String>,
        headers: HashMap<String, String>,
        client: Arc<RwLock<reqwest::Client>>,
        mode: Arc<RwLock<StreamPerformanceMode>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            url,
            referer,
            headers,
            client,
            mode,
            meta: OnceCell::new(),
            cache: Arc::new(Mutex::new(ChunkCacheState::new())),
        })
    }

    fn http_client(&self) -> reqwest::Client {
        self.client
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    fn current_mode(&self) -> StreamPerformanceMode {
        *self.mode.read().unwrap_or_else(|p| p.into_inner())
    }

    async fn probe_meta(&self) -> Option<TurboMeta> {
        self.meta
            .get_or_init(|| async { self.probe_upstream_ranges().await })
            .await
            .clone()
    }

    async fn probe_upstream_ranges(&self) -> Option<TurboMeta> {
        let client = self.http_client();
        let range_val = format!("bytes=0-{}", TURBO_CHUNK_SIZE - 1);
        let req_headers = build_range_headers(&self.headers, self.referer.as_deref(), &range_val);
        let started_at = Instant::now();
        let resp = client.get(&self.url).headers(req_headers).send().await.ok()?;

        if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return None;
        }

        let content_range = resp
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())?;
        let total_size = parse_total_size_from_content_range(content_range)?;
        if total_size < MIN_TURBO_FILE_SIZE {
            return None;
        }

        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream")
            .to_string();

        if let Ok(bytes) = read_bounded_bytes(resp, TURBO_CHUNK_SIZE as usize).await {
            if bytes.len() == TURBO_CHUNK_SIZE as usize {
                let elapsed_secs = started_at.elapsed().as_secs_f64().max(0.001);
                let sample_bps = (bytes.len() as f64) / elapsed_secs;
                let mut st = self.cache.lock().await;
                if st.ewma_bps == 0.0 {
                    st.ewma_bps = sample_bps;
                }
                st.chunks.entry(0).or_insert(ChunkSlot::Ready(bytes));
            }
        }

        Some(TurboMeta {
            total_size,
            content_type,
        })
    }

    /// Serves a byte range (or full stream if `incoming_range` is `None`) via the multi-connection
    /// adaptive chunk cache when upstream supports `206 Partial Content` and is `>= 4 MiB`.
    /// Returns `None` if passthrough streaming should be used instead.
    pub async fn serve_range(
        self: &Arc<Self>,
        incoming_range: Option<&str>,
        is_head: bool,
    ) -> Option<Response> {
        let meta = self.probe_meta().await?;
        let total_size = meta.total_size;

        let (start, end_inclusive, is_partial) = match parse_http_range(incoming_range, total_size) {
            Some(parsed) => parsed,
            None => {
                let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                if let Ok(val) = HeaderValue::from_str(&format!("bytes */{total_size}")) {
                    resp.headers_mut().insert(CONTENT_RANGE, val);
                }
                apply_range_cors(resp.headers_mut());
                return Some(resp);
            }
        };

        let content_length = end_inclusive - start + 1;
        let first_chunk = start / TURBO_CHUNK_SIZE;
        let last_chunk = end_inclusive / TURBO_CHUNK_SIZE;

        {
            let mut st = self.cache.lock().await;
            st.cursor_chunk = first_chunk;
            st.last_reader_activity = Instant::now();
        }

        self.schedule_prefetch(first_chunk, total_size).await;

        let mut resp = if is_head {
            Response::new(Body::empty())
        } else {
            let prefetcher = Arc::clone(self);
            let stream = futures_util::stream::unfold(
                (prefetcher, first_chunk, last_chunk, start, end_inclusive, total_size),
                |(pf, chunk_idx, end_chunk, cursor_pos, end_inc, total)| async move {
                    if chunk_idx > end_chunk || cursor_pos > end_inc {
                        return None;
                    }
                    match pf.get_chunk(chunk_idx, total).await {
                        Ok(chunk_bytes) => {
                            let chunk_base = chunk_idx * TURBO_CHUNK_SIZE;
                            let local_start = cursor_pos.saturating_sub(chunk_base) as usize;
                            let chunk_end_abs = chunk_base + chunk_bytes.len() as u64 - 1;
                            let local_end = (end_inc.min(chunk_end_abs) - chunk_base) as usize;

                            if local_start >= chunk_bytes.len() || local_start > local_end {
                                return Some((
                                    Err(std::io::Error::new(
                                        std::io::ErrorKind::UnexpectedEof,
                                        "Chunk slice out of bounds",
                                    )),
                                    (pf, chunk_idx + 1, end_chunk, end_inc + 1, end_inc, total),
                                ));
                            }

                            let slice = chunk_bytes.slice(local_start..=local_end);
                            let next_pos = cursor_pos + slice.len() as u64;
                            Some((
                                Ok(slice),
                                (pf, chunk_idx + 1, end_chunk, next_pos, end_inc, total),
                            ))
                        }
                        Err(err) => Some((
                            Err(std::io::Error::other(err.to_string())),
                            (pf, chunk_idx + 1, end_chunk, end_inc + 1, end_inc, total),
                        )),
                    }
                },
            );
            Response::new(Body::from_stream(stream))
        };

        *resp.status_mut() = if is_partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        };

        if let Ok(ct) = HeaderValue::from_str(&meta.content_type) {
            resp.headers_mut().insert(CONTENT_TYPE, ct);
        }
        if let Ok(cl) = HeaderValue::from_str(&content_length.to_string()) {
            resp.headers_mut().insert(CONTENT_LENGTH, cl);
        }
        if is_partial {
            if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end_inclusive}/{total_size}")) {
                resp.headers_mut().insert(CONTENT_RANGE, cr);
            }
        }
        resp.headers_mut()
            .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        apply_range_cors(resp.headers_mut());

        Some(resp)
    }

    pub async fn get_chunk(
        self: &Arc<Self>,
        chunk_idx: u64,
        total_size: u64,
    ) -> anyhow::Result<Bytes> {
        {
            let mut st = self.cache.lock().await;
            st.cursor_chunk = chunk_idx;
            st.last_reader_activity = Instant::now();
        }
        self.schedule_prefetch(chunk_idx + 1, total_size).await;

        let mut is_first_miss = true;
        loop {
            let wait_notify: Option<Arc<Notify>> = {
                let mut st = self.cache.lock().await;
                match st.chunks.get(&chunk_idx) {
                    Some(ChunkSlot::Ready(bytes)) => {
                        let out = bytes.clone();
                        if is_first_miss {
                            st.cache_hits += 1;
                        }
                        return Ok(out);
                    }
                    Some(ChunkSlot::Loading(notify)) => Some(Arc::clone(notify)),
                    None => {
                        let notify = Arc::new(Notify::new());
                        st.chunks.insert(chunk_idx, ChunkSlot::Loading(Arc::clone(&notify)));
                        if is_first_miss {
                            st.cache_misses += 1;
                        }
                        None
                    }
                }
            };

            if let Some(notify) = wait_notify {
                is_first_miss = false;
                notify.notified().await;
                continue;
            }

            // We own fetching this chunk
            match self.fetch_and_store_chunk(chunk_idx, total_size).await {
                Ok(bytes) => return Ok(bytes),
                Err(err) => return Err(err),
            }
        }
    }

    async fn fetch_and_store_chunk(
        &self,
        chunk_idx: u64,
        total_size: u64,
    ) -> anyhow::Result<Bytes> {
        let range_start = chunk_idx * TURBO_CHUNK_SIZE;
        if range_start >= total_size {
            self.clear_loading_chunk(chunk_idx).await;
            anyhow::bail!("Chunk index {chunk_idx} beyond end of stream");
        }
        let range_end = ((chunk_idx + 1) * TURBO_CHUNK_SIZE - 1).min(total_size - 1);

        let started_at = Instant::now();
        let fetched = self.fetch_chunk_with_retries(range_start, range_end).await;

        match fetched {
            Ok(bytes) => {
                let elapsed_secs = started_at.elapsed().as_secs_f64().max(0.001);
                let sample_bps = (bytes.len() as f64) / elapsed_secs;
                let mode = self.current_mode();

                let notify_to_wake: Option<Arc<Notify>> = {
                    let mut st = self.cache.lock().await;
                    st.ewma_bps = if st.ewma_bps == 0.0 {
                        sample_bps
                    } else {
                        0.7 * st.ewma_bps + 0.3 * sample_bps
                    };
                    let prev = st.chunks.insert(chunk_idx, ChunkSlot::Ready(bytes.clone()));
                    let profile = compute_profile(mode, st.ewma_bps);
                    evict_chunks_outside_window(&mut st, profile);
                    match prev {
                        Some(ChunkSlot::Loading(n)) => Some(n),
                        _ => None,
                    }
                };

                if let Some(n) = notify_to_wake {
                    n.notify_waiters();
                }
                Ok(bytes)
            }
            Err(err) => {
                let notify_to_wake: Option<Arc<Notify>> = {
                    let mut st = self.cache.lock().await;
                    match st.chunks.remove(&chunk_idx) {
                        Some(ChunkSlot::Loading(n)) => Some(n),
                        other => {
                            if let Some(slot) = other {
                                st.chunks.insert(chunk_idx, slot);
                            }
                            None
                        }
                    }
                };
                if let Some(n) = notify_to_wake {
                    n.notify_waiters();
                }
                Err(err)
            }
        }
    }

    async fn clear_loading_chunk(&self, chunk_idx: u64) {
        let notify = {
            let mut st = self.cache.lock().await;
            match st.chunks.remove(&chunk_idx) {
                Some(ChunkSlot::Loading(n)) => Some(n),
                Some(other) => {
                    st.chunks.insert(chunk_idx, other);
                    None
                }
                None => None,
            }
        };
        if let Some(n) = notify {
            n.notify_waiters();
        }
    }

    async fn claim_next_prefetch_chunk(&self, total_size: u64, decrement_on_none: bool) -> Option<u64> {
        let total_chunks = total_size.div_ceil(TURBO_CHUNK_SIZE);
        let mode = self.current_mode();
        let mut st = self.cache.lock().await;
        let profile = compute_profile(mode, st.ewma_bps);
        if st.last_reader_activity.elapsed() > Duration::from_secs(20)
            || st.active_prefetch > profile.workers
        {
            if decrement_on_none && st.active_prefetch > 0 {
                st.active_prefetch -= 1;
            }
            return None;
        }
        let window_start = st.cursor_chunk;
        let window_end = (st.cursor_chunk + profile.lookahead_chunks).min(total_chunks);
        for idx in window_start..window_end {
            if let std::collections::hash_map::Entry::Vacant(e) = st.chunks.entry(idx) {
                let notify = Arc::new(Notify::new());
                e.insert(ChunkSlot::Loading(notify));
                return Some(idx);
            }
        }
        if decrement_on_none && st.active_prefetch > 0 {
            st.active_prefetch -= 1;
        }
        None
    }

    async fn schedule_prefetch(self: &Arc<Self>, start_chunk: u64, total_size: u64) {
        let total_chunks = total_size.div_ceil(TURBO_CHUNK_SIZE);
        let mode = self.current_mode();
        let mut to_spawn: Vec<u64> = Vec::new();

        {
            let mut st = self.cache.lock().await;
            // Do not keep fetching in the background if nobody has read in >20s
            if st.last_reader_activity.elapsed() > Duration::from_secs(20) {
                return;
            }
            let profile = compute_profile(mode, st.ewma_bps);
            let window_start = start_chunk.max(st.cursor_chunk);
            let window_end = (st.cursor_chunk + profile.lookahead_chunks).min(total_chunks);

            for idx in window_start..window_end {
                if st.active_prefetch + to_spawn.len() >= profile.workers {
                    break;
                }
                if let std::collections::hash_map::Entry::Vacant(e) = st.chunks.entry(idx) {
                    let notify = Arc::new(Notify::new());
                    e.insert(ChunkSlot::Loading(notify));
                    to_spawn.push(idx);
                }
            }
            st.active_prefetch += to_spawn.len();
        }

        for initial_idx in to_spawn {
            let pf = Arc::clone(self);
            tokio::spawn(async move {
                let mut current_idx = initial_idx;
                loop {
                    if pf.fetch_and_store_chunk(current_idx, total_size).await.is_err() {
                        let mut st = pf.cache.lock().await;
                        if st.active_prefetch > 0 {
                            st.active_prefetch -= 1;
                        }
                        break;
                    }
                    match pf.claim_next_prefetch_chunk(total_size, true).await {
                        Some(next_idx) => current_idx = next_idx,
                        None => break,
                    }
                }
            });
        }
    }

    async fn fetch_chunk_with_retries(&self, start: u64, end_inclusive: u64) -> anyhow::Result<Bytes> {
        let expected_len = (end_inclusive - start + 1) as usize;
        let range_val = format!("bytes={start}-{end_inclusive}");
        let mut last_err: Option<anyhow::Error> = None;

        for attempt in 0..MAX_CHUNK_RETRIES {
            if attempt > 0 {
                let backoff_ms = if attempt == 1 { 250 } else { 650 };
                tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
            }

            let client = self.http_client();
            let req_headers =
                build_range_headers(&self.headers, self.referer.as_deref(), &range_val);

            match client.get(&self.url).headers(req_headers).send().await {
                Ok(resp) => {
                    let status = resp.status();
                    if status == reqwest::StatusCode::PARTIAL_CONTENT {
                        match read_bounded_bytes(resp, expected_len).await {
                            Ok(bytes) if bytes.len() == expected_len => {
                                return Ok(bytes);
                            }
                            Ok(bytes) => {
                                last_err = Some(anyhow::anyhow!(
                                    "Short upstream chunk ({} != {expected_len} bytes)",
                                    bytes.len()
                                ));
                            }
                            Err(e) => {
                                last_err = Some(anyhow::anyhow!("Chunk body read failed: {e}"));
                            }
                        }
                    } else if status == reqwest::StatusCode::OK {
                        // Never buffer a full 200 OK video response into RAM or pin it via Bytes::slice().
                        anyhow::bail!(
                            "Upstream ignored Range header and returned 200 OK for {range_val}"
                        );
                    } else if status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                        last_err = Some(anyhow::anyhow!("Upstream temporary HTTP {status}"));
                    } else {
                        anyhow::bail!("Upstream HTTP {status} for range {range_val}");
                    }
                }
                Err(e) => {
                    last_err = Some(anyhow::anyhow!("Upstream request error: {e}"));
                }
            }
        }

        Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Failed fetching range {range_val}")))
    }

    pub async fn stats(&self, doh_provider: &str) -> StreamStatsSnapshot {
        let meta = self.meta.get().and_then(|opt| opt.as_ref());
        let mode = self.current_mode();
        let st = self.cache.lock().await;
        let profile = compute_profile(mode, st.ewma_bps);
        let turbo_active = meta.is_some();

        StreamStatsSnapshot {
            mode: mode.as_str().to_string(),
            active_profile: if turbo_active {
                profile.name.to_string()
            } else {
                "passthrough".to_string()
            },
            workers: if turbo_active { profile.workers } else { 1 },
            throughput_bps: st.ewma_bps.round() as u64,
            buffered_ahead_bytes: st.buffered_ahead_bytes(),
            total_bytes: meta.map(|m| m.total_size),
            cache_hits: st.cache_hits,
            cache_misses: st.cache_misses,
            turbo_active,
            doh_provider: doh_provider.to_string(),
        }
    }
}

/// Reads an HTTP response body strictly bounded by `max_bytes`, failing fast on
/// oversized `Content-Length` headers or streaming chunks so rogue/200-OK servers
/// can never allocate gigabytes into RAM.
pub(crate) async fn read_bounded_bytes(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> anyhow::Result<Bytes> {
    if let Some(cl) = resp.content_length() {
        if cl > max_bytes as u64 {
            anyhow::bail!("Response Content-Length ({cl} bytes) exceeds limit ({max_bytes} bytes)");
        }
    }
    let init_cap = resp
        .content_length()
        .map(|cl| (cl as usize).min(max_bytes))
        .unwrap_or(0)
        .min(256 * 1024);
    let mut buf = BytesMut::with_capacity(init_cap);
    while let Some(chunk) = resp.chunk().await? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            anyhow::bail!("Response body exceeded bounded limit ({max_bytes} bytes)");
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf.freeze())
}

fn evict_chunks_outside_window(st: &mut ChunkCacheState, profile: AdaptiveProfile) {
    let min_keep = st.cursor_chunk.saturating_sub(profile.behind_chunks);
    let max_keep = st.cursor_chunk + profile.lookahead_chunks + 4;

    st.chunks.retain(|idx, slot| match slot {
        ChunkSlot::Loading(_) => true,
        ChunkSlot::Ready(_) => *idx >= min_keep && *idx <= max_keep,
    });

    while st.total_cached_bytes() > MAX_CACHE_BYTES {
        let candidate = st
            .chunks
            .iter()
            .filter_map(|(idx, slot)| match slot {
                ChunkSlot::Ready(_) if *idx != st.cursor_chunk => {
                    let dist = idx.abs_diff(st.cursor_chunk);
                    Some((*idx, dist))
                }
                _ => None,
            })
            .max_by_key(|(_, dist)| *dist)
            .map(|(idx, _)| idx);

        if let Some(evict_idx) = candidate {
            st.chunks.remove(&evict_idx);
        } else {
            break;
        }
    }
}

pub fn parse_total_size_from_content_range(header: &str) -> Option<u64> {
    let (_, total_str) = header.trim().rsplit_once('/')?;
    if total_str == "*" {
        return None;
    }
    total_str.trim().parse::<u64>().ok().filter(|&n| n > 0)
}

pub fn parse_http_range(header: Option<&str>, total_size: u64) -> Option<(u64, u64, bool)> {
    if total_size == 0 {
        return None;
    }
    let Some(raw) = header.map(str::trim).filter(|s| !s.is_empty()) else {
        return Some((0, total_size - 1, false));
    };

    let spec = raw.strip_prefix("bytes=")?.trim();
    // Handle single range (multi-range not emitted by video players)
    let first_range = spec.split(',').next().unwrap_or(spec).trim();
    let (start_str, end_str) = first_range.split_once('-')?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_size.saturating_sub(suffix);
        return Some((start, total_size - 1, true));
    }

    let start: u64 = start_str.parse().ok()?;
    if start >= total_size {
        return None;
    }

    let end = if end_str.is_empty() {
        total_size - 1
    } else {
        let parsed_end: u64 = end_str.parse().ok()?;
        if parsed_end < start {
            return None;
        }
        parsed_end.min(total_size - 1)
    };

    Some((start, end, true))
}

fn build_range_headers(
    headers: &HashMap<String, String>,
    referer: Option<&str>,
    range_val: &str,
) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("range") {
            continue;
        }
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
    if let Ok(rv) = HeaderValue::from_str(range_val) {
        map.insert(RANGE, rv);
    }
    map
}

fn apply_range_cors(headers: &mut HeaderMap) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn zero_rtt_probe_caches_chunk_zero_and_skips_body_on_small_or_200() {
        let total_size = MIN_TURBO_FILE_SIZE as usize + 512;
        let payload: Arc<Vec<u8>> = Arc::new((0..total_size).map(|i| (i & 0xFF) as u8).collect());
        let requests = Arc::new(AtomicUsize::new(0));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let payload_srv = Arc::clone(&payload);
        let reqs_srv = Arc::clone(&requests);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let data = Arc::clone(&payload_srv);
                let reqs = Arc::clone(&reqs_srv);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    reqs.fetch_add(1, Ordering::SeqCst);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let path = first_line.split_whitespace().nth(1).unwrap_or("/");
                    let range_hdr = req
                        .lines()
                        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                        .and_then(|l| l.split_once(':'))
                        .map(|(_, v)| v.trim().to_string());

                    if path == "/full200" {
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len()
                        );
                        let _ = socket.write_all(hdr.as_bytes()).await;
                        let _ = socket.write_all(&data).await;
                        return;
                    }

                    if path == "/small" {
                        let small_len = 1024usize;
                        let hdr = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-1023/{small_len}\r\nContent-Length: {small_len}\r\nConnection: close\r\n\r\n"
                        );
                        let _ = socket.write_all(hdr.as_bytes()).await;
                        let _ = socket.write_all(&data[..small_len]).await;
                        return;
                    }

                    if let Some(rng) = range_hdr {
                        assert_eq!(rng, format!("bytes=0-{}", TURBO_CHUNK_SIZE - 1));
                        let end = (TURBO_CHUNK_SIZE as usize - 1).min(data.len() - 1);
                        let slice = &data[0..=end];
                        let hdr = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            end,
                            data.len(),
                            slice.len()
                        );
                        let _ = socket.write_all(hdr.as_bytes()).await;
                        let _ = socket.write_all(slice).await;
                    }
                });
            }
        });

        let client = Arc::new(RwLock::new(reqwest::Client::new()));
        let mode = Arc::new(RwLock::new(StreamPerformanceMode::Auto));

        // 1. 206 >= MIN_TURBO_FILE_SIZE caches chunk 0 directly during probe
        let pf = TurboPrefetcher::new(
            format!("http://127.0.0.1:{}/movie.mp4", addr.port()),
            None,
            HashMap::new(),
            Arc::clone(&client),
            Arc::clone(&mode),
        );
        let meta = pf.probe_meta().await.expect("expected turbo meta");
        assert_eq!(meta.total_size, total_size as u64);
        assert_eq!(requests.load(Ordering::SeqCst), 1);

        {
            let st = pf.cache.lock().await;
            assert!(st.ewma_bps > 0.0);
            match st.chunks.get(&0) {
                Some(ChunkSlot::Ready(b)) => assert_eq!(b.len(), TURBO_CHUNK_SIZE as usize),
                _ => panic!("expected chunk 0 to be cached from zero-RTT probe"),
            }
        }

        let chunk0 = pf.get_chunk(0, total_size as u64).await.unwrap();
        assert_eq!(&chunk0[..], &payload[..TURBO_CHUNK_SIZE as usize]);
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        let st = pf.cache.lock().await;
        assert_eq!(st.cache_hits, 1);
        assert_eq!(st.cache_misses, 0);
        drop(st);

        // 2. 200 OK returns None
        let pf_200 = TurboPrefetcher::new(
            format!("http://127.0.0.1:{}/full200", addr.port()),
            None,
            HashMap::new(),
            Arc::clone(&client),
            Arc::clone(&mode),
        );
        assert!(pf_200.probe_meta().await.is_none());

        // 3. < MIN_TURBO_FILE_SIZE returns None
        let pf_small = TurboPrefetcher::new(
            format!("http://127.0.0.1:{}/small", addr.port()),
            None,
            HashMap::new(),
            Arc::clone(&client),
            Arc::clone(&mode),
        );
        assert!(pf_small.probe_meta().await.is_none());

        // 4. fetch_chunk_with_retries rejects 200 OK full-body responses immediately
        let err = pf_200
            .fetch_chunk_with_retries(0, TURBO_CHUNK_SIZE - 1)
            .await
            .expect_err("200 OK must not be buffered as a range chunk");
        assert!(err.to_string().contains("200 OK"));

        // 5. read_bounded_bytes aborts when body exceeds limit
        let raw_client = client.read().unwrap().clone();
        let resp = raw_client
            .get(format!("http://127.0.0.1:{}/full200", addr.port()))
            .send()
            .await
            .unwrap();
        let bounded_err = read_bounded_bytes(resp, 1024)
            .await
            .expect_err("oversized body must be rejected");
        assert!(bounded_err.to_string().contains("exceed"));
    }
}
