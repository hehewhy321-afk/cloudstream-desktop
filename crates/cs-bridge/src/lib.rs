use anyhow::{anyhow, Context, Result};
use cs_core::models::{
    AppSettings, HomePageResponse, LoadLinksResult, MediaDetails, PluginSettings, ProviderInfo,
    RuntimeStatus, SearchItem,
};
use cs_core::paths::{normalize_fs_path, strip_windows_verbatim_prefix};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};
use tokio::task::JoinHandle;
use tracing::{debug, error, info, warn};

const DEFAULT_LOG_CAPACITY: usize = 500;
const DEFAULT_RPC_TIMEOUT_SECS: u64 = 60;
const DEFAULT_JVM_MAX_HEAP_MB: u32 = 256;

#[derive(Debug, Clone)]
pub struct BridgeConfig {
    pub java_path: Option<PathBuf>,
    pub bundled_java_path: Option<PathBuf>,
    pub jvm_max_heap_mb: u32,
    pub call_timeout_secs: u64,
    pub dns_provider: String,
    pub custom_user_agent: Option<String>,
    pub http_proxy_url: Option<String>,
    pub allow_insecure_ssl: bool,
}

impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            java_path: None,
            bundled_java_path: None,
            jvm_max_heap_mb: DEFAULT_JVM_MAX_HEAP_MB,
            call_timeout_secs: DEFAULT_RPC_TIMEOUT_SECS,
            dns_provider: "system".to_string(),
            custom_user_agent: None,
            http_proxy_url: None,
            allow_insecure_ssl: false,
        }
    }
}

impl BridgeConfig {
    pub fn from_settings(settings: &AppSettings) -> Self {
        Self {
            java_path: settings
                .java_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from),
            bundled_java_path: None,
            jvm_max_heap_mb: settings.jvm_max_heap_mb.max(128),
            call_timeout_secs: settings.provider_timeout_secs.max(5),
            dns_provider: if settings.dns_provider.trim().is_empty() {
                "system".to_string()
            } else {
                settings.dns_provider.trim().to_string()
            },
            custom_user_agent: settings
                .custom_user_agent
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            http_proxy_url: settings
                .http_proxy_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            allow_insecure_ssl: settings.allow_insecure_ssl,
        }
    }
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Error)]
pub enum BridgeError {
    #[error("Java runtime not found: {0}")]
    JavaNotFound(String),
    #[error("Sidecar RPC error ({code}): {message}")]
    Rpc {
        code: i64,
        message: String,
        data: Option<String>,
    },
    #[error("Sidecar timed out after {0:?}")]
    Timeout(Duration),
    #[error("Sidecar process disconnected: {0}")]
    Disconnected(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingResult {
    pub ok: bool,
    pub java_version: String,
    pub loaded_plugins: usize,
    pub providers: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadPluginResult {
    pub plugin_name: String,
    pub providers: Vec<ProviderInfo>,
    pub extractors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidecarNotification {
    pub method: String,
    pub params: serde_json::Value,
}

struct ProcessHandles {
    child: Arc<std::sync::Mutex<Option<Child>>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>>,
    alive: Arc<AtomicBool>,
    stdout_task: JoinHandle<()>,
    stderr_task: JoinHandle<()>,
}

impl ProcessHandles {
    fn kill_sync(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.stdout_task.abort();
        self.stderr_task.abort();
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.start_kill();
            }
        }
    }
}

pub struct SidecarBridge {
    jar_path: PathBuf,
    data_dir: PathBuf,
    cache_dir: PathBuf,
    config: BridgeConfig,
    java_path: PathBuf,
    java_version: Arc<Mutex<Option<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    logs: Arc<Mutex<VecDeque<String>>>,
    loaded_plugins: Arc<Mutex<Vec<(String, PathBuf)>>>,
    cached_counts: Arc<Mutex<(usize, usize)>>,
    process: Arc<Mutex<Option<ProcessHandles>>>,
    restart_lock: Arc<Mutex<()>>,
    notification_tx: broadcast::Sender<SidecarNotification>,
    next_id: AtomicU64,
    shutting_down: AtomicBool,
}

impl SidecarBridge {
    /// Starts the JVM `.cs3` sidecar runtime, verifies connectivity via `ping`,
    /// and returns a multiplexed JSON-RPC 2.0 bridge.
    pub async fn start(
        jar_path: PathBuf,
        data_dir: PathBuf,
        cache_dir: PathBuf,
        java_path: Option<PathBuf>,
    ) -> Result<Self> {
        let config = BridgeConfig {
            java_path,
            ..Default::default()
        };
        Self::start_with_config(jar_path, data_dir, cache_dir, config).await
    }

    /// Starts the JVM `.cs3` sidecar runtime using an explicit `BridgeConfig`.
    pub async fn start_with_config(
        jar_path: PathBuf,
        data_dir: PathBuf,
        cache_dir: PathBuf,
        config: BridgeConfig,
    ) -> Result<Self> {
        let jar_path = normalize_fs_path(&jar_path);
        let data_dir = normalize_fs_path(&data_dir);
        let cache_dir = normalize_fs_path(&cache_dir);

        if !jar_path.is_file() {
            return Err(anyhow!(
                "cs3-runtime JAR does not exist: {}",
                jar_path.display()
            ));
        }
        std::fs::create_dir_all(&data_dir)
            .with_context(|| format!("Failed to create data_dir {}", data_dir.display()))?;
        std::fs::create_dir_all(&cache_dir)
            .with_context(|| format!("Failed to create cache_dir {}", cache_dir.display()))?;

        let resolved_java = strip_windows_verbatim_prefix(&discover_java(
            config.java_path.as_deref(),
            config.bundled_java_path.as_deref(),
        )?);

        let (notification_tx, _) = broadcast::channel(256);

        let bridge = Self {
            jar_path,
            data_dir,
            cache_dir,
            config,
            java_path: resolved_java,
            java_version: Arc::new(Mutex::new(None)),
            last_error: Arc::new(Mutex::new(None)),
            logs: Arc::new(Mutex::new(VecDeque::with_capacity(DEFAULT_LOG_CAPACITY))),
            loaded_plugins: Arc::new(Mutex::new(Vec::new())),
            cached_counts: Arc::new(Mutex::new((0, 0))),
            process: Arc::new(Mutex::new(None)),
            restart_lock: Arc::new(Mutex::new(())),
            notification_tx,
            next_id: AtomicU64::new(1),
            shutting_down: AtomicBool::new(false),
        };

        bridge.spawn_process().await?;
        let ping_res = match bridge.ping_once().await {
            Ok(res) => res,
            Err(err) => {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let logs = bridge.logs.lock().await;
                let tail: Vec<String> = logs
                    .iter()
                    .rev()
                    .take(8)
                    .cloned()
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                if tail.is_empty() {
                    return Err(err);
                }
                return Err(anyhow!("{err:#}\nSidecar output:\n{}", tail.join("\n")));
            }
        };
        *bridge.java_version.lock().await = Some(ping_res.java_version.clone());
        *bridge.cached_counts.lock().await = (ping_res.loaded_plugins, ping_res.providers);

        Ok(bridge)
    }

    pub fn config(&self) -> &BridgeConfig {
        &self.config
    }

    pub async fn status(&self) -> RuntimeStatus {
        let alive = self.is_alive().await;
        let java_version = self.java_version.lock().await.clone();
        let last_error = self.last_error.lock().await.clone();
        let (loaded_plugins, provider_count) = if alive {
            if let Ok(p) = self.ping_once().await {
                *self.cached_counts.lock().await = (p.loaded_plugins, p.providers);
                (p.loaded_plugins, p.providers)
            } else {
                *self.cached_counts.lock().await
            }
        } else {
            *self.cached_counts.lock().await
        };

        RuntimeStatus {
            running: self.is_alive().await,
            java_path: Some(self.java_path.to_string_lossy().into_owned()),
            java_version,
            jar_path: Some(self.jar_path.to_string_lossy().into_owned()),
            loaded_plugins,
            provider_count,
            last_error,
        }
    }

    pub async fn get_logs(&self) -> Vec<String> {
        self.logs.lock().await.iter().cloned().collect()
    }

    pub async fn restart(&self) -> Result<()> {
        let _guard = self.restart_lock.lock().await;
        self.shutting_down.store(false, Ordering::SeqCst);
        self.stop_current_process().await;
        self.spawn_process().await?;
        let ping_res = self.ping_once().await?;
        *self.java_version.lock().await = Some(ping_res.java_version);
        *self.last_error.lock().await = None;
        self.reload_tracked_plugins().await;
        Ok(())
    }

    pub async fn ping(&self) -> Result<PingResult> {
        let res: PingResult = self.call("ping", json!({})).await?;
        *self.java_version.lock().await = Some(res.java_version.clone());
        *self.cached_counts.lock().await = (res.loaded_plugins, res.providers);
        Ok(res)
    }

    pub async fn load_plugin(&self, id: &str, path: &Path) -> Result<LoadPluginResult> {
        let abs_path = normalize_fs_path(path).to_string_lossy().into_owned();
        let res: LoadPluginResult = self
            .call(
                "loadPlugin",
                json!({
                    "id": id,
                    "path": abs_path,
                }),
            )
            .await?;

        let mut tracked = self.loaded_plugins.lock().await;
        if let Some(existing) = tracked.iter_mut().find(|(pid, _)| pid == id) {
            existing.1 = path.to_path_buf();
        } else {
            tracked.push((id.to_string(), path.to_path_buf()));
        }
        Ok(res)
    }

    pub async fn unload_plugin(&self, id: &str) -> Result<()> {
        let _: Value = self.call("unloadPlugin", json!({ "id": id })).await?;
        let mut tracked = self.loaded_plugins.lock().await;
        tracked.retain(|(pid, _)| pid != id);
        Ok(())
    }

    pub async fn list_providers(&self) -> Result<Vec<ProviderInfo>> {
        self.call("listProviders", json!({})).await
    }

    pub async fn get_main_page(&self, api_name: &str, page: u32) -> Result<HomePageResponse> {
        self.get_main_page_with_request(api_name, page, None).await
    }

    pub async fn get_main_page_with_request(
        &self,
        api_name: &str,
        page: u32,
        request_id: Option<&str>,
    ) -> Result<HomePageResponse> {
        let mut params = json!({
            "apiName": api_name,
            "page": page,
        });
        if let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
            params["requestId"] = Value::String(req_id.to_string());
        }
        self.call("getMainPage", params).await
    }

    pub async fn search(
        &self,
        api_name: &str,
        query: &str,
        page: u32,
    ) -> Result<Vec<SearchItem>> {
        self.call(
            "search",
            json!({
                "apiName": api_name,
                "query": query,
                "page": page,
            }),
        )
        .await
    }

    pub async fn quick_search(&self, api_name: &str, query: &str) -> Result<Vec<SearchItem>> {
        self.call(
            "quickSearch",
            json!({
                "apiName": api_name,
                "query": query,
            }),
        )
        .await
    }

    pub async fn load(&self, api_name: &str, url: &str) -> Result<MediaDetails> {
        self.call(
            "load",
            json!({
                "apiName": api_name,
                "url": url,
            }),
        )
        .await
    }

    pub fn subscribe_notifications(&self) -> broadcast::Receiver<SidecarNotification> {
        self.notification_tx.subscribe()
    }

    pub async fn load_links(&self, api_name: &str, data: &str) -> Result<LoadLinksResult> {
        self.load_links_streaming(api_name, data, None).await
    }

    pub async fn load_links_streaming(
        &self,
        api_name: &str,
        data: &str,
        stream_id: Option<&str>,
    ) -> Result<LoadLinksResult> {
        let mut params = json!({
            "apiName": api_name,
            "data": data,
        });
        if let Some(id) = stream_id.map(str::trim).filter(|s| !s.is_empty()) {
            params["streamId"] = Value::String(id.to_string());
        }
        self.call("loadLinks", params).await
    }

    pub async fn get_plugin_settings(&self, plugin_id: &str) -> Result<PluginSettings> {
        self.call(
            "getPluginSettings",
            json!({
                "pluginId": plugin_id,
            }),
        )
        .await
    }

    pub async fn save_plugin_settings(
        &self,
        plugin_id: &str,
        domain_overrides: std::collections::HashMap<String, String>,
        entries: std::collections::HashMap<String, String>,
    ) -> Result<PluginSettings> {
        self.call(
            "savePluginSettings",
            json!({
                "pluginId": plugin_id,
                "domainOverrides": domain_overrides,
                "entries": entries,
            }),
        )
        .await
    }

    pub async fn shutdown(&self) -> Result<()> {
        self.shutting_down.store(true, Ordering::SeqCst);
        if self.is_alive().await {
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                self.send_rpc_once("shutdown", json!({})),
            )
            .await;
        }
        self.stop_current_process().await;
        Ok(())
    }

    async fn is_alive(&self) -> bool {
        let guard = self.process.lock().await;
        guard
            .as_ref()
            .map(|p| p.alive.load(Ordering::SeqCst))
            .unwrap_or(false)
    }

    async fn ping_once(&self) -> Result<PingResult> {
        let val = self.send_rpc_once("ping", json!({})).await?;
        Ok(serde_json::from_value(val)?)
    }

    async fn call<T: for<'de> Deserialize<'de>>(&self, method: &str, params: Value) -> Result<T> {
        match self.send_rpc_once(method, params.clone()).await {
            Ok(val) => Ok(serde_json::from_value(val)?),
            Err(err) => {
                if !self.shutting_down.load(Ordering::SeqCst) && self.should_auto_restart(&err).await
                {
                    warn!("Sidecar unavailable during '{method}' ({err}); auto-restarting JVM sidecar");
                    self.restart().await?;
                    let val = self.send_rpc_once(method, params).await?;
                    Ok(serde_json::from_value(val)?)
                } else {
                    Err(err)
                }
            }
        }
    }

    async fn should_auto_restart(&self, err: &anyhow::Error) -> bool {
        if !self.is_alive().await {
            return true;
        }
        err.downcast_ref::<BridgeError>()
            .map(|e| matches!(e, BridgeError::Disconnected(_)))
            .unwrap_or(false)
    }

    async fn send_rpc_once(&self, method: &str, params: Value) -> Result<Value> {
        let (stdin_arc, pending_arc, alive_arc) = {
            let guard = self.process.lock().await;
            let proc = guard.as_ref().ok_or_else(|| {
                anyhow!(BridgeError::Disconnected("Sidecar is not running".into()))
            })?;
            if !proc.alive.load(Ordering::SeqCst) {
                return Err(anyhow!(BridgeError::Disconnected(
                    "Sidecar process has exited".into()
                )));
            }
            (
                Arc::clone(&proc.stdin),
                Arc::clone(&proc.pending),
                Arc::clone(&proc.alive),
            )
        };

        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let mut line = serde_json::to_string(&req)?;
        line.push('\n');

        let (tx, rx) = oneshot::channel();
        pending_arc.lock().await.insert(id, tx);

        {
            let mut stdin_guard = stdin_arc.lock().await;
            let write_res = if let Some(stdin) = stdin_guard.as_mut() {
                match stdin.write_all(line.as_bytes()).await {
                    Ok(()) => stdin.flush().await,
                    Err(e) => Err(e),
                }
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::BrokenPipe,
                    "stdin closed",
                ))
            };
            if let Err(e) = write_res {
                pending_arc.lock().await.remove(&id);
                alive_arc.store(false, Ordering::SeqCst);
                return Err(anyhow!(BridgeError::Disconnected(format!(
                    "Failed writing RPC '{method}': {e}"
                ))));
            }
        }

        let call_timeout = Duration::from_secs(self.config.call_timeout_secs.max(5));
        match tokio::time::timeout(call_timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_canceled)) => Err(anyhow!(BridgeError::Disconnected(
                "Response channel closed".into()
            ))),
            Err(_) => {
                pending_arc.lock().await.remove(&id);
                Err(anyhow!(BridgeError::Timeout(call_timeout)))
            }
        }
    }

    async fn spawn_process(&self) -> Result<()> {
        let java_bin = strip_windows_verbatim_prefix(
            &discover_java(
                self.config.java_path.as_deref(),
                self.config.bundled_java_path.as_deref(),
            )
            .unwrap_or_else(|_| self.java_path.clone()),
        );
        let jar_path = normalize_fs_path(&self.jar_path);
        let data_dir = normalize_fs_path(&self.data_dir);
        let cache_dir = normalize_fs_path(&self.cache_dir);

        let heap_mb = self.config.jvm_max_heap_mb.max(128);
        let mut cmd = Command::new(&java_bin);
        cmd.arg("-XX:+UseSerialGC")
            .arg("-Xms16m")
            .arg("-XX:MinHeapFreeRatio=10")
            .arg("-XX:MaxHeapFreeRatio=25")
            .arg("-XX:MaxMetaspaceSize=128m")
            .arg("-XX:+TieredCompilation")
            .arg("-XX:TieredStopAtLevel=1")
            .arg(format!("-Xmx{heap_mb}m"))
            .arg("-jar")
            .arg(&jar_path)
            .arg("--data-dir")
            .arg(&data_dir)
            .arg("--cache-dir")
            .arg(&cache_dir);

        let dns = self.config.dns_provider.trim();
        if !dns.is_empty() {
            cmd.arg("--dns").arg(dns);
        }
        if let Some(ua) = self.config.custom_user_agent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            cmd.arg("--user-agent").arg(ua);
        }
        if let Some(proxy) = self.config.http_proxy_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            cmd.arg("--proxy").arg(proxy);
        }
        if self.config.allow_insecure_ssl {
            cmd.arg("--insecure-ssl");
        }

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().with_context(|| {
            format!(
                "Failed to spawn Java runtime '{}' with JAR '{}'",
                java_bin.display(),
                self.jar_path.display()
            )
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("Failed to open sidecar stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("Failed to open sidecar stdout"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| anyhow!("Failed to open sidecar stderr"))?;

        let alive = Arc::new(AtomicBool::new(true));
        let pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let stdin_arc = Arc::new(Mutex::new(Some(stdin)));
        let child_arc = Arc::new(std::sync::Mutex::new(Some(child)));

        let stdout_task = {
            let pending = Arc::clone(&pending);
            let alive = Arc::clone(&alive);
            let last_error = Arc::clone(&self.last_error);
            let logs = Arc::clone(&self.logs);
            let child_arc = Arc::clone(&child_arc);
            let notification_tx = self.notification_tx.clone();

            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let parsed: Value = match serde_json::from_str(trimmed) {
                        Ok(v) => v,
                        Err(e) => {
                            warn!("Non-JSON line from sidecar stdout: {trimmed} ({e})");
                            push_log(&logs, format!("[stdout-parse-error] {trimmed}")).await;
                            continue;
                        }
                    };
                    if parsed.get("id").is_none() {
                        if let Some(method) = parsed.get("method").and_then(|v| v.as_str()) {
                            let params = parsed.get("params").cloned().unwrap_or(Value::Null);
                            let _ = notification_tx.send(SidecarNotification {
                                method: method.to_string(),
                                params,
                            });
                            continue;
                        }
                    }
                    let Some(id) = parsed.get("id").and_then(|v| v.as_u64()) else {
                        debug!("JSON-RPC message without numeric id: {trimmed}");
                        continue;
                    };
                    let tx = pending.lock().await.remove(&id);
                    if let Some(tx) = tx {
                        if let Some(err_obj) = parsed.get("error") {
                            let code = err_obj
                                .get("code")
                                .and_then(|v| v.as_i64())
                                .unwrap_or(-32000);
                            let message = err_obj
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Unknown JVM error")
                                .to_string();
                            let data = err_obj
                                .get("data")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            let _ = tx.send(Err(anyhow!(BridgeError::Rpc {
                                code,
                                message,
                                data
                            })));
                        } else {
                            let result = parsed.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(result));
                        }
                    }
                }

                // EOF on stdout -> process exited
                alive.store(false, Ordering::SeqCst);
                let exit_msg = {
                    let taken = child_arc.lock().ok().and_then(|mut g| g.take());
                    if let Some(mut c) = taken {
                        match c.try_wait() {
                            Ok(Some(status)) => format!("JVM sidecar exited ({status})"),
                            _ => "JVM sidecar stdout closed".to_string(),
                        }
                    } else {
                        "JVM sidecar stdout closed".to_string()
                    }
                };
                *last_error.lock().await = Some(exit_msg.clone());
                let mut map = pending.lock().await;
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err(anyhow!(BridgeError::Disconnected(exit_msg.clone()))));
                }
            })
        };

        let stderr_task = {
            let logs = Arc::clone(&self.logs);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    debug!("[cs3-runtime] {line}");
                    push_log(&logs, line).await;
                }
            })
        };

        let handles = ProcessHandles {
            child: child_arc,
            stdin: stdin_arc,
            pending,
            alive,
            stdout_task,
            stderr_task,
        };

        *self.process.lock().await = Some(handles);
        info!("Spawned cs3-runtime JVM sidecar using {}", java_bin.display());
        Ok(())
    }

    async fn stop_current_process(&self) {
        let taken = self.process.lock().await.take();
        if let Some(handles) = taken {
            handles.alive.store(false, Ordering::SeqCst);
            handles.stdin.lock().await.take();
            let child = handles.child.lock().ok().and_then(|mut g| g.take());
            if let Some(mut child) = child {
                match tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
                    Ok(_) => {}
                    Err(_) => {
                        let _ = child.kill().await;
                    }
                }
            }
            handles.stdout_task.abort();
            handles.stderr_task.abort();
        }
    }

    async fn reload_tracked_plugins(&self) {
        let plugins = self.loaded_plugins.lock().await.clone();
        for (id, path) in plugins {
            if !path.is_file() {
                warn!(
                    "Cannot reload plugin '{}' after restart; missing {}",
                    id,
                    path.display()
                );
                continue;
            }
            let abs = normalize_fs_path(&path).to_string_lossy().into_owned();
            if let Err(err) = self
                .send_rpc_once("loadPlugin", json!({ "id": id, "path": abs }))
                .await
            {
                error!("Failed to reload plugin '{}' after sidecar restart: {err}", id);
            }
        }
    }
}

impl Drop for SidecarBridge {
    fn drop(&mut self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.process.try_lock() {
            if let Some(handles) = guard.take() {
                handles.kill_sync();
            }
        }
    }
}

async fn push_log(logs: &Arc<Mutex<VecDeque<String>>>, line: String) {
    let mut guard = logs.lock().await;
    if guard.len() >= DEFAULT_LOG_CAPACITY {
        guard.pop_front();
    }
    guard.push_back(line);
}

fn java_binary_name() -> &'static str {
    if cfg!(windows) {
        "java.exe"
    } else {
        "java"
    }
}

fn resolve_java_candidate(path: &Path) -> Option<PathBuf> {
    let candidate = if path.is_dir() {
        let bin = path.join("bin").join(java_binary_name());
        if bin.is_file() {
            bin
        } else {
            path.join(java_binary_name())
        }
    } else {
        path.to_path_buf()
    };
    if candidate.is_file() {
        Some(candidate)
    } else {
        None
    }
}

/// Resolves the `java` executable in priority order:
/// 1. Explicit `java_path` setting
/// 2. Bundled JRE path (from Tauri resource dir)
/// 3. Portable executable-adjacent JRE (`<exe_dir>/resources/jre/bin/java` or `<exe_dir>/jre/bin/java`)
/// 4. `JAVA_HOME` environment variable
/// 5. `PATH` (and common install directories on Windows/Linux)
pub fn discover_java(java_override: Option<&Path>, bundled_java: Option<&Path>) -> Result<PathBuf> {
    if let Some(custom) = java_override {
        if let Some(candidate) = resolve_java_candidate(custom) {
            return Ok(strip_windows_verbatim_prefix(&candidate));
        }
        return Err(anyhow!(BridgeError::JavaNotFound(format!(
            "Configured javaPath does not exist: {}",
            custom.display()
        ))));
    }

    if let Some(bundled) = bundled_java {
        if let Some(candidate) = resolve_java_candidate(bundled) {
            return Ok(strip_windows_verbatim_prefix(&candidate));
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for candidate in [
                exe_dir
                    .join("resources")
                    .join("jre")
                    .join("bin")
                    .join(java_binary_name()),
                exe_dir.join("jre").join("bin").join(java_binary_name()),
            ] {
                if candidate.is_file() {
                    return Ok(strip_windows_verbatim_prefix(&candidate));
                }
            }
        }
    }

    if let Ok(java_home) = std::env::var("JAVA_HOME") {
        let trimmed = java_home.trim();
        if !trimmed.is_empty() {
            let bin = PathBuf::from(trimmed).join("bin").join(java_binary_name());
            if bin.is_file() {
                return Ok(strip_windows_verbatim_prefix(&bin));
            }
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(java_binary_name());
            if candidate.is_file() {
                return Ok(strip_windows_verbatim_prefix(&candidate));
            }
        }
    }

    #[cfg(windows)]
    {
        for root in [
            r"C:\Program Files\Java",
            r"C:\Program Files\Eclipse Adoptium",
            r"C:\Program Files\Microsoft",
        ] {
            if let Ok(entries) = std::fs::read_dir(root) {
                let mut dirs: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path().join("bin").join("java.exe"))
                    .filter(|p| p.is_file())
                    .collect();
                dirs.sort();
                if let Some(last) = dirs.pop() {
                    return Ok(strip_windows_verbatim_prefix(&last));
                }
            }
        }
    }

    #[cfg(not(windows))]
    {
        for candidate in ["/usr/bin/java", "/usr/local/bin/java"] {
            let p = PathBuf::from(candidate);
            if p.is_file() {
                return Ok(p);
            }
        }
    }

    Err(anyhow!(BridgeError::JavaNotFound(
        "Could not locate java executable in settings, JAVA_HOME, or PATH".into()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    #[tokio::test]
    async fn test_load_links_streaming_emits_unique_notifications() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let jar_path = manifest_dir
            .join("..")
            .join("..")
            .join("cs3-runtime")
            .join("build")
            .join("libs")
            .join("cs3-runtime-all.jar");
        assert!(
            jar_path.is_file(),
            "Expected cs3-runtime-all.jar at {}",
            jar_path.display()
        );

        let temp = TempDir::new().unwrap();
        let src_dir = temp.path().join("src").join("com").join("streamtest");
        let out_dir = temp.path().join("out");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::create_dir_all(&out_dir).unwrap();

        let java_source = r#"
package com.streamtest;

import android.content.Context;
import com.lagradost.cloudstream3.*;
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin;
import com.lagradost.cloudstream3.plugins.Plugin;
import com.lagradost.cloudstream3.utils.ExtractorLink;
import com.lagradost.cloudstream3.utils.ExtractorLinkType;
import com.lagradost.cloudstream3.utils.Qualities;
import kotlin.Unit;
import kotlin.coroutines.Continuation;
import kotlin.jvm.functions.Function1;
import java.util.*;

@CloudstreamPlugin
public class StreamTestPlugin extends Plugin {
    @Override
    public void load(Context context) {
        registerMainAPI(new StreamTestApi());
    }
}

class StreamTestApi extends MainAPI {
    StreamTestApi() {
        setName("StreamTestApi");
        setMainUrl("https://streamtest.example.com");
        setLang("en");
        setSupportedTypes(new HashSet<>(Collections.singletonList(TvType.Movie)));
    }

    @Override
    public Object loadLinks(
        String data,
        boolean isCasting,
        Function1<? super SubtitleFile, Unit> subtitleCallback,
        Function1<? super ExtractorLink, Unit> callback,
        Continuation<? super Boolean> cont
    ) {
        subtitleCallback.invoke(new SubtitleFile("English", "https://streamtest.example.com/en.srt", Collections.emptyMap()));
        subtitleCallback.invoke(new SubtitleFile("English", "https://streamtest.example.com/en.srt", Collections.emptyMap()));
        ExtractorLink link = new ExtractorLink(
            "TestSource",
            "TestSource 1080p",
            "https://streamtest.example.com/video.m3u8",
            "https://streamtest.example.com/",
            Qualities.P1080.getValue(),
            ExtractorLinkType.M3U8,
            Collections.emptyMap(),
            null,
            true,
            false
        );
        callback.invoke(link);
        callback.invoke(link);
        return Boolean.TRUE;
    }
}
"#;

        let java_file = src_dir.join("StreamTestPlugin.java");
        std::fs::write(&java_file, java_source).unwrap();

        let java_bin = discover_java(None, None).expect("java must be installed");
        let javac_name = if cfg!(windows) { "javac.exe" } else { "javac" };
        let javac_bin = java_bin.with_file_name(javac_name);
        let output = std::process::Command::new(&javac_bin)
            .arg("-cp")
            .arg(&jar_path)
            .arg("-d")
            .arg(&out_dir)
            .arg(&java_file)
            .output()
            .expect("Failed to run javac");
        assert!(
            output.status.success(),
            "javac failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let cs3_path = temp.path().join("StreamTestPlugin.cs3");
        let file = std::fs::File::create(&cs3_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        zip.start_file("manifest.json", opts).unwrap();
        zip.write_all(
            br#"{"name":"StreamTestPlugin","pluginClassName":"com.streamtest.StreamTestPlugin","version":1}"#,
        )
        .unwrap();
        for entry in std::fs::read_dir(out_dir.join("com").join("streamtest")).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.is_file() {
                let name = format!("com/streamtest/{}", entry.file_name().to_string_lossy());
                zip.start_file(name, opts).unwrap();
                zip.write_all(&std::fs::read(&path).unwrap()).unwrap();
            }
        }
        zip.finish().unwrap();

        let bridge = SidecarBridge::start(
            jar_path,
            temp.path().join("data"),
            temp.path().join("cache"),
            None,
        )
        .await
        .unwrap();
        bridge
            .load_plugin("stream_test", &cs3_path)
            .await
            .unwrap();

        let mut rx = bridge.subscribe_notifications();
        let res = bridge
            .load_links_streaming("StreamTestApi", "ep1", Some("sid-42"))
            .await
            .unwrap();
        assert_eq!(res.links.len(), 1);
        assert_eq!(res.subtitles.len(), 1);

        let mut received = Vec::new();
        while let Ok(Ok(notif)) =
            tokio::time::timeout(Duration::from_millis(200), rx.recv()).await
        {
            received.push(notif);
        }

        assert_eq!(
            received.len(),
            2,
            "Expected exactly 1 unique subtitle and 1 unique link notification, got: {received:?}"
        );
        assert!(received.iter().all(|n| n.method == "loadLinksProgress"));
        assert!(received
            .iter()
            .all(|n| n.params.get("streamId").and_then(|v| v.as_str()) == Some("sid-42")));
        assert!(received.iter().any(|n| n.params.get("subtitle").is_some()));
        assert!(received.iter().any(|n| n.params.get("link").is_some()));

        bridge.shutdown().await.unwrap();
    }
}
