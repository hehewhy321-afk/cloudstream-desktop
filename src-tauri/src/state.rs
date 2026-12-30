use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use cs_bridge::{discover_java, BridgeConfig, SidecarBridge};
use cs_core::db::Database;
use cs_core::downloads::DownloadManager;
use cs_core::models::{AppSettings, InstalledPlugin, ProviderInfo, RepositoryConfig, RuntimeStatus};
use cs_core::paths::{normalize_fs_path, AppPaths};
use cs_core::repo::{RepoManager, DEFAULT_RAGHAV_REPO_URL};
use cs_proxy::{DohProvider, DohResolver, ProxyServer};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinHandle;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::metadata::MetadataCache;
use crate::presence::DiscordPresenceClient;
use crate::native_player::NativePlayerController;
use crate::runtime_extract::{self, ExtractedRuntime};

const DEFAULT_HTTP_USER_AGENT: &str = "CloudStreamDesktop/0.2.10";

/// Saved desktop window geometry for cleanly restoring from floating popup overlay mode.
#[derive(Debug, Clone, Default)]
pub struct PopupWindowState {
    pub active: bool,
    pub prev_size: Option<tauri::PhysicalSize<u32>>,
    pub prev_position: Option<tauri::PhysicalPosition<i32>>,
    pub was_maximized: bool,
}

/// Startup progress state exposed to the frontend via `get_runtime_boot_state`
/// and `"runtime-status"` events.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeBootState {
    pub phase: String,
    pub message: String,
    pub percent: u8,
}

/// Shared application state managed by Tauri.
pub struct AppState {
    pub app_handle: AppHandle,
    pub paths: AppPaths,
    pub db: Arc<Database>,
    http_client: std::sync::RwLock<reqwest::Client>,
    pub proxy: Arc<ProxyServer>,
    pub downloads: Arc<DownloadManager>,
    pub bridge: RwLock<Option<Arc<SidecarBridge>>>,
    pub resolved_jar_path: RwLock<Option<PathBuf>>,
    pub last_java_path: RwLock<Option<PathBuf>>,
    pub last_runtime_error: RwLock<Option<String>>,
    pub last_runtime_logs: RwLock<Vec<String>>,
    pub mpv_ipc_task: Mutex<Option<JoinHandle<()>>>,
    pub pending_deep_link: std::sync::Mutex<Option<String>>,
    pub boot_state: std::sync::Mutex<RuntimeBootState>,
    pub extracted_runtime: std::sync::Mutex<Option<ExtractedRuntime>>,
    pub native_player: Arc<NativePlayerController>,
    pub popup_mode: std::sync::Mutex<PopupWindowState>,
    pub metadata_cache: MetadataCache,
    pub presence: Arc<DiscordPresenceClient>,
    pub quitting: std::sync::atomic::AtomicBool,
}

impl AppState {
    /// Initializes persistent storage, local proxy, and download manager without blocking
    /// the main window on network seeding or JVM sidecar startup.
    pub async fn initialize(
        app_handle: &AppHandle,
        initial_deep_link: Option<String>,
    ) -> anyhow::Result<Self> {
        let paths = AppPaths::resolve()?;
        paths.ensure_dirs()?;

        let db = Arc::new(Database::open(&paths.db_path)?);
        let settings = db.get_settings().unwrap_or_default();

        let http_client = build_http_client(&settings).unwrap_or_else(|err| {
            warn!("Failed to build configured HTTP client on startup ({err}); falling back to defaults");
            reqwest::Client::builder()
                .user_agent(DEFAULT_HTTP_USER_AGENT)
                .build()
                .expect("default reqwest client")
        });

        let proxy = match ProxyServer::start_with_config(
            settings.custom_user_agent.clone(),
            settings.http_proxy_url.clone(),
            settings.allow_insecure_ssl,
            Some(settings.dns_provider.clone()),
            Some(settings.stream_performance_mode.clone()),
        )
        .await
        {
            Ok(p) => Arc::new(p),
            Err(err) => {
                warn!("Failed to start cs-proxy with saved network settings ({err}); falling back to defaults");
                Arc::new(ProxyServer::start().await?)
            }
        };

        let downloads = Arc::new(DownloadManager::new(
            Arc::clone(&db),
            http_client.clone(),
        ));

        let jar_path = resolve_jar_path(Some(app_handle), None);

        Ok(Self {
            app_handle: app_handle.clone(),
            paths,
            db,
            http_client: std::sync::RwLock::new(http_client),
            proxy,
            downloads,
            bridge: RwLock::new(None),
            resolved_jar_path: RwLock::new(jar_path),
            last_java_path: RwLock::new(None),
            last_runtime_error: RwLock::new(None),
            last_runtime_logs: RwLock::new(Vec::new()),
            mpv_ipc_task: Mutex::new(None),
            pending_deep_link: std::sync::Mutex::new(initial_deep_link),
            boot_state: std::sync::Mutex::new(RuntimeBootState {
                phase: "starting".to_string(),
                message: "Preparing CloudStream runtime...".to_string(),
                percent: 5,
            }),
            extracted_runtime: std::sync::Mutex::new(None),
            native_player: Arc::new(NativePlayerController::new()),
            popup_mode: std::sync::Mutex::new(PopupWindowState::default()),
            metadata_cache: MetadataCache::new(),
            presence: Arc::new(DiscordPresenceClient::new()),
            quitting: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// Updates the cached boot state and emits a `"runtime-status"` event to the frontend.
    pub fn set_boot_state(&self, phase: &str, message: &str, percent: u8) {
        let next = RuntimeBootState {
            phase: phase.to_string(),
            message: message.to_string(),
            percent,
        };
        {
            let mut guard = self
                .boot_state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = next.clone();
        }
        if let Err(err) = self.app_handle.emit("runtime-status", &next) {
            warn!("Failed emitting runtime-status event: {err}");
        }
    }

    /// Returns the most recent runtime boot state.
    pub fn get_boot_state(&self) -> RuntimeBootState {
        self.boot_state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Ensures any embedded runtime archive is extracted once and cached in `self.extracted_runtime`.
    async fn ensure_runtime_extracted(&self) -> anyhow::Result<Option<ExtractedRuntime>> {
        if let Some(existing) = self
            .extracted_runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            return Ok(Some(existing));
        }

        let data_dir = self.paths.data_dir.clone();
        let app_handle = self.app_handle.clone();

        let extracted = tokio::task::spawn_blocking(move || {
            runtime_extract::ensure_embedded_runtime(&data_dir, |percent, message| {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.set_boot_state("extracting", message, percent);
                }
            })
        })
        .await??;

        if let Some(ref ext) = extracted {
            let mut guard = self
                .extracted_runtime
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(ext.clone());
        }

        Ok(extracted)
    }

    /// Runs background startup tasks: embedded runtime self-extraction, JVM sidecar boot,
    /// default repository seeding, plugin loading, `"plugins-loaded"` event emission,
    /// `"runtime-status"` updates, and pending deep-link notification.
    pub async fn run_startup_tasks(&self) {
        if let Err(err) = self.ensure_runtime_extracted().await {
            let msg = format!("{err:#}");
            error!("Failed to extract embedded CloudStream runtime: {msg}");
            *self.last_runtime_error.write().await = Some(msg);
            self.seed_default_repo_if_needed().await;
            let _ = self.emit_plugins_loaded().await;
            self.set_boot_state("error", &friendly_startup_error(&err), 0);
            // Auto-sync shared folder on startup if configured (non-blocking, fail-soft).
        if let Ok(settings) = self.db.get_settings() {
            if settings.auto_sync_folder {
                if let Some(folder) = settings.sync_folder_path.filter(|s| !s.trim().is_empty()) {
                    let db = Arc::clone(&self.db);
                    tokio::task::spawn_blocking(move || {
                        if let Err(err) = crate::commands::sync_with_folder_blocking(&db, &folder) {
                            warn!("Startup folder sync skipped: {err}");
                        }
                    });
                }
            }
        }

        self.emit_pending_deep_link();
            return;
        }

        self.set_boot_state("starting", "Starting extension runtime...", 85);

        let mut start_attempt = self.start_bridge_only_with_mode(Some(&self.app_handle), true).await;
        if start_attempt.is_err() {
            // Self-heal once: if extracted runtime directory was partially/corruptedly staged, re-extract cleanly.
            let had_extracted = {
                let mut guard = self
                    .extracted_runtime
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let prev = guard.take();
                if let Some(ref ext) = prev {
                    if let Some(target_dir) = ext.jar_path.parent() {
                        let _ = std::fs::remove_file(target_dir.join(".ready"));
                    }
                }
                prev.is_some()
            };
            if had_extracted && self.ensure_runtime_extracted().await.is_ok() {
                warn!("Retrying JVM sidecar after re-extracting embedded runtime");
                start_attempt = self.start_bridge_only_with_mode(Some(&self.app_handle), true).await;
            }
            // Fallback once to system-discovered Java if bundled JRE still fails
            if start_attempt.is_err() {
                warn!("Retrying JVM sidecar using system Java fallback");
                if let Ok(bridge) = self.start_bridge_only_with_mode(Some(&self.app_handle), false).await {
                    start_attempt = Ok(bridge);
                }
            }
        }

        match start_attempt {
            Ok(bridge) => {
                self.set_boot_state("loading_plugins", "Loading installed extensions...", 92);
                self.seed_default_repo_if_needed().await;
                self.load_enabled_plugins(&bridge).await;
                let _ = self.emit_plugins_loaded().await;
                self.set_boot_state("ready", "Ready", 100);
            }
            Err(err) => {
                warn!("JVM runtime could not start on boot (non-fatal): {err}");
                self.seed_default_repo_if_needed().await;
                let _ = self.emit_plugins_loaded().await;
                self.set_boot_state("error", &friendly_startup_error(&err), 0);
            }
        }

        // Auto-register cloudstreamrepo:// and cs3repo:// OS handlers in the background (idempotent, HKCU/xdg-mime).
        tokio::task::spawn_blocking(|| {
            if let Err(err) = crate::commands::register_protocol_handler_blocking() {
                warn!("Auto-registration of deep-link protocol handlers skipped: {err}");
            }
        });

        // Auto-sync shared folder on startup if configured (non-blocking, fail-soft).
        if let Ok(settings) = self.db.get_settings() {
            if settings.auto_sync_folder {
                if let Some(folder) = settings.sync_folder_path.filter(|s| !s.trim().is_empty()) {
                    let db = Arc::clone(&self.db);
                    tokio::task::spawn_blocking(move || {
                        if let Err(err) = crate::commands::sync_with_folder_blocking(&db, &folder) {
                            warn!("Startup folder sync skipped: {err}");
                        }
                    });
                }
            }
        }

        self.emit_pending_deep_link();
    }

    pub fn handle_deep_link(&self, url: String) {
        if let Ok(mut guard) = self.pending_deep_link.lock() {
            *guard = Some(url.clone());
        }
        let _ = self.app_handle.emit("deep-link-repo", url);
    }

    fn emit_pending_deep_link(&self) {
        if let Ok(guard) = self.pending_deep_link.lock() {
            if let Some(url) = guard.as_ref() {
                let _ = self.app_handle.emit("deep-link-repo", url.clone());
            }
        }
    }

    /// Seeds the default Raghav community repository once on first launch when no repos exist.
    pub async fn seed_default_repo_if_needed(&self) {
        let already_seeded = match self.db.get_meta("default_repo_seeded") {
            Ok(val) => val.is_some(),
            Err(err) => {
                warn!("Failed reading default_repo_seeded meta flag: {err}");
                return;
            }
        };
        if already_seeded {
            return;
        }

        let existing_repos = match self.db.list_repos() {
            Ok(list) => list,
            Err(err) => {
                warn!("Failed listing repositories before default seeding: {err}");
                return;
            }
        };
        if !existing_repos.is_empty() {
            let _ = self.db.set_meta("default_repo_seeded", "1");
            return;
        }

        let client = self.http_client();
        let repo = match tokio::time::timeout(
            Duration::from_secs(6),
            RepoManager::fetch_repo(&client, DEFAULT_RAGHAV_REPO_URL),
        )
        .await
        {
            Ok(Ok(fetched)) => fetched,
            Ok(Err(err)) => {
                warn!("Could not fetch default Raghav repo online ({err}); using offline metadata");
                fallback_raghav_repo()
            }
            Err(_) => {
                warn!("Timed out fetching default Raghav repo; using offline metadata");
                fallback_raghav_repo()
            }
        };

        if let Err(err) = self.db.upsert_repo(&repo) {
            warn!("Failed to persist seeded default Raghav repository: {err}");
            return;
        }

        if let Err(err) = self.db.set_meta("default_repo_seeded", "1") {
            warn!("Failed to record default_repo_seeded meta flag: {err}");
        } else {
            info!("Seeded default repository '{}'", repo.name);
        }
    }

    /// Returns a cloned `reqwest::Client` configured with current network settings.
    pub fn http_client(&self) -> reqwest::Client {
        self.http_client
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Reconfigures both `ProxyServer` and the shared `reqwest::Client` from `AppSettings`.
    pub fn reconfigure_network(&self, settings: &AppSettings) -> anyhow::Result<()> {
        let next_client = build_http_client(settings)?;
        self.proxy.configure_network(
            settings.custom_user_agent.clone(),
            settings.http_proxy_url.clone(),
            settings.allow_insecure_ssl,
            Some(settings.dns_provider.clone()),
            Some(settings.stream_performance_mode.clone()),
        )?;
        let mut guard = self
            .http_client
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = next_client;
        Ok(())
    }

    /// Queries current providers from the bridge and emits `"plugins-loaded"` to the frontend.
    pub async fn emit_plugins_loaded(&self) -> Vec<ProviderInfo> {
        let providers = if let Some(bridge) = self.bridge.read().await.as_ref().cloned() {
            match bridge.list_providers().await {
                Ok(list) => list,
                Err(err) => {
                    warn!("Failed listing providers for plugins-loaded event: {err}");
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };

        if let Err(err) = self.app_handle.emit("plugins-loaded", &providers) {
            warn!("Failed emitting plugins-loaded event: {err}");
        }
        providers
    }

    /// Applies network and runtime sidecar changes when settings are saved or imported.
    pub async fn apply_updated_settings(
        &self,
        app_handle: &AppHandle,
        prev: &AppSettings,
        next: &AppSettings,
    ) -> anyhow::Result<()> {
        let network_changed = prev.custom_user_agent != next.custom_user_agent
            || prev.http_proxy_url != next.http_proxy_url
            || prev.allow_insecure_ssl != next.allow_insecure_ssl
            || prev.dns_provider != next.dns_provider
            || prev.stream_performance_mode != next.stream_performance_mode;

        if network_changed {
            self.reconfigure_network(next)?;
        }

        let sidecar_changed = prev.custom_user_agent != next.custom_user_agent
            || prev.http_proxy_url != next.http_proxy_url
            || prev.allow_insecure_ssl != next.allow_insecure_ssl
            || prev.java_path != next.java_path
            || prev.jvm_max_heap_mb != next.jvm_max_heap_mb
            || prev.provider_timeout_secs != next.provider_timeout_secs
            || prev.dns_provider != next.dns_provider;

        if sidecar_changed {
            if let Err(err) = self.start_or_restart_bridge(Some(app_handle)).await {
                warn!("Sidecar restart after settings update failed: {err}");
            }
        }

        Ok(())
    }

    /// Starts (or restarts) the JVM sidecar bridge process without loading plugins yet.
    async fn start_bridge_only(
        &self,
        app_handle: Option<&AppHandle>,
    ) -> anyhow::Result<Arc<SidecarBridge>> {
        self.start_bridge_only_with_mode(app_handle, true).await
    }

    async fn start_bridge_only_with_mode(
        &self,
        app_handle: Option<&AppHandle>,
        allow_bundled_java: bool,
    ) -> anyhow::Result<Arc<SidecarBridge>> {
        // Shut down existing bridge cleanly if present.
        let existing = { self.bridge.write().await.take() };
        if let Some(old_bridge) = existing {
            if let Err(err) = old_bridge.shutdown().await {
                warn!("Error shutting down previous sidecar bridge: {err}");
            }
        }

        let effective_handle = app_handle.or(Some(&self.app_handle));
        let extracted = self
            .extracted_runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();

        let jar_path = resolve_jar_path(effective_handle, extracted.as_ref())
            .or_else(|| self.resolved_jar_path.try_read().ok().and_then(|g| g.clone()));

        {
            *self.resolved_jar_path.write().await = jar_path.clone();
        }

        let Some(jar_path) = jar_path else {
            let msg =
                "cs3-runtime-all.jar not found in bundled resources or dev build output"
                    .to_string();
            *self.last_runtime_error.write().await = Some(msg.clone());
            *self.last_runtime_logs.write().await = vec![msg.clone()];
            anyhow::bail!(msg);
        };

        let settings = self.db.get_settings().unwrap_or_default();
        let mut config = BridgeConfig::from_settings(&settings);
        if allow_bundled_java {
            config.bundled_java_path =
                resolve_bundled_java_path(effective_handle, extracted.as_ref());
        }

        let discovered_java = discover_java(
            config.java_path.as_deref(),
            config.bundled_java_path.as_deref(),
        )
        .ok();
        *self.last_java_path.write().await = discovered_java;

        match SidecarBridge::start_with_config(
            jar_path.clone(),
            self.paths.data_dir.clone(),
            self.paths.dex_cache_dir.clone(),
            config,
        )
        .await
        {
            Ok(bridge) => {
                let bridge = Arc::new(bridge);
                let mut rx = bridge.subscribe_notifications();
                let notif_app = effective_handle
                    .cloned()
                    .unwrap_or_else(|| self.app_handle.clone());
                tokio::spawn(async move {
                    loop {
                        match rx.recv().await {
                            Ok(notif) => {
                                if notif.method == "loadLinksProgress" {
                                    if let Err(err) = notif_app.emit_to(
                                        "main",
                                        "stream-link-found",
                                        &notif.params,
                                    ) {
                                        warn!("Failed emitting stream-link-found event: {err}");
                                    }
                                } else if notif.method == "homeSectionFound" {
                                    if let Err(err) = notif_app.emit_to(
                                        "main",
                                        "home-section-found",
                                        &notif.params,
                                    ) {
                                        warn!("Failed emitting home-section-found event: {err}");
                                    }
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                                warn!(
                                    "Sidecar notification listener lagged by {skipped} messages"
                                );
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        }
                    }
                });
                *self.last_runtime_error.write().await = None;
                *self.last_runtime_logs.write().await = Vec::new();
                *self.bridge.write().await = Some(Arc::clone(&bridge));
                Ok(bridge)
            }
            Err(err) => {
                let msg = format!("{err:#}");
                *self.last_runtime_error.write().await = Some(msg.clone());
                *self.last_runtime_logs.write().await =
                    msg.lines().map(|l| l.to_string()).collect();
                Err(err)
            }
        }
    }

    /// Starts (or restarts) the JVM sidecar bridge, loads all enabled plugins from SQLite,
    /// and emits `"plugins-loaded"`.
    pub async fn start_or_restart_bridge(
        &self,
        app_handle: Option<&AppHandle>,
    ) -> anyhow::Result<RuntimeStatus> {
        if let Err(err) = self.ensure_runtime_extracted().await {
            let msg = format!("{err:#}");
            *self.last_runtime_error.write().await = Some(msg);
            self.set_boot_state("error", &friendly_startup_error(&err), 0);
            return Err(err);
        }

        self.set_boot_state("starting", "Starting extension runtime...", 85);

        match self.start_bridge_only(app_handle).await {
            Ok(bridge) => {
                self.set_boot_state("loading_plugins", "Loading installed extensions...", 92);
                self.load_enabled_plugins(&bridge).await;
                let _ = self.emit_plugins_loaded().await;
                self.set_boot_state("ready", "Ready", 100);
                Ok(bridge.status().await)
            }
            Err(err) => {
                self.set_boot_state("error", &friendly_startup_error(&err), 0);
                Err(err)
            }
        }
    }

    /// Loads all enabled plugins recorded in SQLite into the active `SidecarBridge`.
    /// Loads the user's last active provider plugin first so Home starts fetching immediately,
    /// then loads any remaining enabled plugins in the background.
    async fn load_enabled_plugins(&self, bridge: &Arc<SidecarBridge>) {
        let plugins: Vec<InstalledPlugin> = match self.db.list_installed_plugins() {
            Ok(list) => list.into_iter().filter(|p| p.enabled).collect(),
            Err(err) => {
                error!("Failed to list installed plugins from SQLite: {err}");
                return;
            }
        };

        if plugins.is_empty() {
            return;
        }

        let preferred_lc = self
            .db
            .get_settings()
            .ok()
            .and_then(|s| s.last_active_provider)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        let mut priority = Vec::new();
        let mut deferred = Vec::new();

        for plugin in plugins {
            let is_preferred = preferred_lc.as_deref().is_some_and(|pref| {
                let internal_lc = plugin.internal_name.to_ascii_lowercase();
                let name_lc = plugin.name.to_ascii_lowercase();
                internal_lc == pref
                    || name_lc == pref
                    || internal_lc.contains(pref)
                    || pref.contains(&internal_lc)
                    || name_lc.contains(pref)
                    || pref.contains(&name_lc)
            });
            if is_preferred {
                priority.push(plugin);
            } else {
                deferred.push(plugin);
            }
        }

        if priority.is_empty() && !deferred.is_empty() {
            priority.push(deferred.remove(0));
        }

        for plugin in priority {
            let path = Path::new(&plugin.file_path);
            if !path.exists() {
                warn!(
                    "Skipping enabled plugin '{}' because file does not exist: {}",
                    plugin.internal_name, plugin.file_path
                );
                continue;
            }
            match bridge.load_plugin(&plugin.internal_name, path).await {
                Ok(_) => info!("Loaded priority plugin '{}'", plugin.internal_name),
                Err(err) => warn!(
                    "Failed to load priority plugin '{}' on startup: {err}",
                    plugin.internal_name
                ),
            }
        }

        if !deferred.is_empty() {
            let bg_bridge = Arc::clone(bridge);
            let bg_app = self.app_handle.clone();
            tokio::spawn(async move {
                let mut loaded_any = false;
                for plugin in deferred {
                    let path = Path::new(&plugin.file_path);
                    if !path.exists() {
                        warn!(
                            "Skipping enabled plugin '{}' because file does not exist: {}",
                            plugin.internal_name, plugin.file_path
                        );
                        continue;
                    }
                    match bg_bridge.load_plugin(&plugin.internal_name, path).await {
                        Ok(_) => {
                            loaded_any = true;
                            info!("Loaded background plugin '{}'", plugin.internal_name);
                        }
                        Err(err) => warn!(
                            "Failed to load background plugin '{}' on startup: {err}",
                            plugin.internal_name
                        ),
                    }
                }
                if loaded_any {
                    if let Ok(providers) = bg_bridge.list_providers().await {
                        let _ = bg_app.emit("plugins-loaded", &providers);
                    }
                }
            });
        }
    }

    /// Returns a handle to the active `SidecarBridge`, or a helpful error if the runtime is down.
    pub async fn require_bridge(&self) -> Result<Arc<SidecarBridge>, String> {
        if let Some(bridge) = self.bridge.read().await.as_ref() {
            return Ok(Arc::clone(bridge));
        }
        let last_err = self.last_runtime_error.read().await.clone();
        Err(match last_err {
            Some(err) => format!("JVM .cs3 runtime is unavailable: {err}"),
            None => "JVM .cs3 runtime is not running".to_string(),
        })
    }

    /// Builds the current `RuntimeStatus`, even when the sidecar failed to start.
    pub async fn runtime_status(&self) -> RuntimeStatus {
        if let Some(bridge) = self.bridge.read().await.as_ref() {
            return bridge.status().await;
        }

        let jar_path = self
            .resolved_jar_path
            .read()
            .await
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned());
        let java_path = self
            .last_java_path
            .read()
            .await
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned());
        let last_error = self.last_runtime_error.read().await.clone();

        RuntimeStatus {
            running: false,
            java_path,
            java_version: None,
            jar_path,
            loaded_plugins: 0,
            provider_count: 0,
            last_error,
        }
    }

    /// Replaces any running mpv IPC watcher task with a new one.
    pub async fn set_mpv_ipc_task(&self, handle: JoinHandle<()>) {
        let mut guard = self.mpv_ipc_task.lock().await;
        if let Some(prev) = guard.take() {
            prev.abort();
        }
        *guard = Some(handle);
    }

    /// Returns a snapshot of the extracted embedded runtime paths, if any.
    pub fn extracted_runtime_snapshot(&self) -> Option<ExtractedRuntime> {
        self.extracted_runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Cleanly terminates background tasks, native player, and the JVM sidecar on application exit.
    pub async fn shutdown(&self) {
        if let Ok(settings) = self.db.get_settings() {
            if settings.auto_sync_folder {
                if let Some(folder) = settings.sync_folder_path.filter(|s| !s.trim().is_empty()) {
                    if let Err(err) = crate::commands::sync_with_folder_blocking(&self.db, &folder) {
                        warn!("Shutdown folder sync skipped: {err}");
                    }
                }
            }
        }

        self.native_player.close();

        if let Some(task) = self.mpv_ipc_task.lock().await.take() {
            task.abort();
        }

        let bridge = self.bridge.write().await.take();
        if let Some(bridge) = bridge {
            if let Err(err) = bridge.shutdown().await {
                warn!("Error shutting down SidecarBridge on exit: {err}");
            }
        }
    }
}

fn build_http_client(settings: &AppSettings) -> anyhow::Result<reqwest::Client> {
    let user_agent = settings
        .custom_user_agent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_HTTP_USER_AGENT);

    let mut builder = reqwest::Client::builder()
        .user_agent(user_agent)
        .connect_timeout(Duration::from_secs(15));

    let doh = DohProvider::from_str_lossy(&settings.dns_provider);
    if doh != DohProvider::System {
        builder = builder.dns_resolver(std::sync::Arc::new(DohResolver::new(doh)));
    }

    if let Some(proxy_url) = settings
        .http_proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let proxy = reqwest::Proxy::all(proxy_url)?;
        builder = builder.proxy(proxy);
    }

    if settings.allow_insecure_ssl {
        builder = builder.danger_accept_invalid_certs(true);
    }

    Ok(builder.build()?)
}

fn fallback_raghav_repo() -> RepositoryConfig {
    RepositoryConfig {
        id: Uuid::new_v4().to_string(),
        name: "raghav repo".to_string(),
        url: DEFAULT_RAGHAV_REPO_URL.to_string(),
        description: Some("Default pre-seeded community repository".to_string()),
        icon_url: None,
        plugin_lists: vec![
            "https://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/plugins.json".to_string(),
        ],
        enabled: true,
        added_at: chrono::Utc::now().timestamp(),
    }
}

fn friendly_startup_error(err: &anyhow::Error) -> String {
    let raw = format!("{err:#}").to_ascii_lowercase();
    if raw.contains("cs3-runtime-all.jar") && raw.contains("not found") {
        return "The extension runtime package could not be located.".to_string();
    }
    if raw.contains("java") && (raw.contains("not found") || raw.contains("does not exist")) {
        return "Could not find a Java runtime to run extensions. Check Settings or reinstall the app."
            .to_string();
    }
    if raw.contains("timed out") || raw.contains("timeout") {
        return "The extension runtime took too long to start. Try restarting it.".to_string();
    }
    if raw.contains("permission")
        || raw.contains("access is denied")
        || raw.contains("space")
        || raw.contains("embedded runtime")
    {
        return "Could not prepare the extension runtime on disk. Check folder permissions and free space."
            .to_string();
    }
    "The extension runtime could not start. Open Diagnostics for technical details.".to_string()
}

/// Resolves `cs3-runtime-all.jar` across extracted embedded runtime, env override,
/// executable-adjacent paths, Tauri bundled resource dir, and local dev workspace build outputs.
pub fn resolve_jar_path(
    app_handle: Option<&AppHandle>,
    extracted: Option<&ExtractedRuntime>,
) -> Option<PathBuf> {
    if let Some(ext) = extracted {
        if ext.jar_path.is_file() {
            return Some(normalize_fs_path(&ext.jar_path));
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(env_path) = std::env::var("CS3_RUNTIME_JAR") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("resources").join("cs3-runtime-all.jar"));
            candidates.push(exe_dir.join("cs3-runtime-all.jar"));
        }
    }

    if let Some(handle) = app_handle {
        if let Ok(res_dir) = handle.path().resource_dir() {
            candidates.push(res_dir.join("resources").join("cs3-runtime-all.jar"));
            candidates.push(res_dir.join("cs3-runtime-all.jar"));
            candidates.push(res_dir.join("_up_").join("cs3-runtime").join("build").join("libs").join("cs3-runtime-all.jar"));
            candidates.push(res_dir.join("cs3-runtime").join("build").join("libs").join("cs3-runtime-all.jar"));
        }
    }

    // Dev workspace relative locations
    candidates.push(PathBuf::from("../cs3-runtime/build/libs/cs3-runtime-all.jar"));
    candidates.push(PathBuf::from("cs3-runtime/build/libs/cs3-runtime-all.jar"));
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("cs3-runtime")
            .join("build")
            .join("libs")
            .join("cs3-runtime-all.jar"),
    );

    for path in candidates {
        if path.is_file() {
            return Some(normalize_fs_path(&path));
        }
    }

    None
}

/// Resolves the bundled JRE `java` executable from the extracted embedded runtime,
/// executable-adjacent `resources/jre` / `jre` directories, or Tauri's `resource_dir`.
pub fn resolve_bundled_java_path(
    app_handle: Option<&AppHandle>,
    extracted: Option<&ExtractedRuntime>,
) -> Option<PathBuf> {
    if let Some(ext) = extracted {
        if ext.java_path.is_file() {
            return Some(normalize_fs_path(&ext.java_path));
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    let bin_names: &[&str] = if cfg!(windows) {
        &["java.exe", "java"]
    } else {
        &["java"]
    };

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for bin in bin_names {
                candidates.push(exe_dir.join("resources").join("jre").join("bin").join(bin));
                candidates.push(exe_dir.join("jre").join("bin").join(bin));
            }
        }
    }

    if let Some(handle) = app_handle {
        if let Ok(res_dir) = handle.path().resource_dir() {
            for bin in bin_names {
                candidates.push(res_dir.join("resources").join("jre").join("bin").join(bin));
                candidates.push(res_dir.join("jre").join("bin").join(bin));
            }
        }
    }

    for path in candidates {
        if path.is_file() {
            return Some(normalize_fs_path(&path));
        }
    }

    None
}
