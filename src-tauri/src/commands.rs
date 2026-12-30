use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use cs_core::models::{
    ActorBioResult, AiringCalendarItem, AppSettings, BackupBundle, CustomCollection,
    DetectedPlayer, DiscordPresencePayload, DownloadTask, EnrichedMediaMetadata, HomePageResponse,
    InstalledPlugin, LibraryItem, LoadLinksResult, MediaDetails, PluginSettings,
    ProviderHealthStatus, ProviderInfo, RecommendationShelf, RepoPreview, RepositoryConfig, RuntimeStatus, SearchItem,
    SitePlugin, StorageStats, SuggestedRepo, SyncMergeReport, UserProfile, WatchProgress,
};
use cs_core::repo::RepoManager;
use cs_proxy::{LanSyncHostInfo, StreamMediaInfo, WatchTogetherHostInfo};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;
use tokio::task::JoinSet;
use tracing::warn;

use crate::metadata;
use crate::native_player::{NativePlayerAvailability, NativePlayerOpenRequest};
use crate::player;
use crate::shaders;
use crate::state::{AppState, PopupWindowState, RuntimeBootState};
use crate::updater::{self, UpdateCheckResult};

fn err_str(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

fn resolve_download_dir(settings: &AppSettings, default_dir: &Path) -> PathBuf {
    if settings.download_dir.trim().is_empty() {
        default_dir.to_path_buf()
    } else {
        PathBuf::from(settings.download_dir.trim())
    }
}

#[tauri::command]
pub fn get_runtime_boot_state(state: State<'_, AppState>) -> RuntimeBootState {
    state.get_boot_state()
}

#[tauri::command]
pub async fn get_runtime_status(state: State<'_, AppState>) -> Result<RuntimeStatus, String> {
    Ok(state.runtime_status().await)
}

#[tauri::command]
pub async fn restart_runtime(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeStatus, String> {
    match state.start_or_restart_bridge(Some(&app)).await {
        Ok(status) => Ok(status),
        Err(_) => {
            let _ = state.emit_plugins_loaded().await;
            Ok(state.runtime_status().await)
        }
    }
}

#[tauri::command]
pub async fn get_runtime_logs(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    if let Some(bridge) = state.bridge.read().await.as_ref() {
        return Ok(bridge.get_logs().await);
    }
    let captured = state.last_runtime_logs.read().await.clone();
    if !captured.is_empty() {
        return Ok(captured);
    }
    if let Some(err) = state.last_runtime_error.read().await.as_ref() {
        return Ok(vec![format!("[runtime error] {err}")]);
    }
    Ok(Vec::new())
}

#[tauri::command]
pub async fn list_repos(state: State<'_, AppState>) -> Result<Vec<RepositoryConfig>, String> {
    state.db.list_repos().map_err(err_str)
}

#[tauri::command]
pub async fn add_repo(
    state: State<'_, AppState>,
    url: String,
) -> Result<RepositoryConfig, String> {
    let client = state.http_client();
    let repo = RepoManager::fetch_repo(&client, url.trim())
        .await
        .map_err(err_str)?;
    state.db.upsert_repo(&repo).map_err(err_str)?;
    Ok(repo)
}

#[tauri::command]
pub async fn remove_repo(state: State<'_, AppState>, repo_id: String) -> Result<(), String> {
    state.db.delete_repo(&repo_id).map_err(err_str)
}

#[tauri::command]
pub async fn fetch_repo_plugins(
    state: State<'_, AppState>,
    repo_url: String,
) -> Result<Vec<SitePlugin>, String> {
    let client = state.http_client();
    RepoManager::fetch_repo_plugins(&client, repo_url.trim())
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn preview_repo(
    state: State<'_, AppState>,
    url: String,
) -> Result<RepoPreview, String> {
    let existing = state.db.list_repos().map_err(err_str)?;
    let client = state.http_client();
    RepoManager::preview_repo(&client, url.trim(), &existing)
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn fetch_suggested_repos(
    state: State<'_, AppState>,
) -> Result<Vec<SuggestedRepo>, String> {
    let client = state.http_client();
    Ok(RepoManager::fetch_suggested_repos(&client).await)
}

#[tauri::command]
pub async fn list_installed_plugins(
    state: State<'_, AppState>,
) -> Result<Vec<InstalledPlugin>, String> {
    state.db.list_installed_plugins().map_err(err_str)
}

#[tauri::command]
pub async fn install_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin: SitePlugin,
) -> Result<InstalledPlugin, String> {
    let client = state.http_client();
    let installed =
        RepoManager::download_plugin_cs3(&client, &plugin, &state.paths.plugins_dir)
            .await
            .map_err(err_str)?;

    state
        .db
        .upsert_installed_plugin(&installed)
        .map_err(err_str)?;

    if installed.enabled {
        if state.bridge.read().await.is_none() {
            state
                .start_or_restart_bridge(Some(&app))
                .await
                .map_err(err_str)?;
        }
        if let Some(bridge) = state.bridge.read().await.as_ref() {
            bridge
                .load_plugin(&installed.internal_name, Path::new(&installed.file_path))
                .await
                .map_err(err_str)?;
        }
    }

    let _ = state.emit_plugins_loaded().await;

    Ok(installed)
}

#[tauri::command]
pub async fn import_local_cs3(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
) -> Result<InstalledPlugin, String> {
    let installed =
        RepoManager::import_local_cs3(Path::new(&file_path), &state.paths.plugins_dir)
            .map_err(err_str)?;

    state
        .db
        .upsert_installed_plugin(&installed)
        .map_err(err_str)?;

    if installed.enabled {
        if state.bridge.read().await.is_none() {
            state
                .start_or_restart_bridge(Some(&app))
                .await
                .map_err(err_str)?;
        }
        if let Some(bridge) = state.bridge.read().await.as_ref() {
            bridge
                .load_plugin(&installed.internal_name, Path::new(&installed.file_path))
                .await
                .map_err(err_str)?;
        }
    }

    let _ = state.emit_plugins_loaded().await;

    Ok(installed)
}

#[tauri::command]
pub async fn toggle_plugin(
    state: State<'_, AppState>,
    internal_name: String,
    enabled: bool,
) -> Result<InstalledPlugin, String> {
    let plugin = state
        .db
        .set_plugin_enabled(&internal_name, enabled)
        .map_err(err_str)?;

    if let Some(bridge) = state.bridge.read().await.as_ref() {
        if enabled {
            bridge
                .load_plugin(&plugin.internal_name, Path::new(&plugin.file_path))
                .await
                .map_err(err_str)?;
        } else {
            bridge
                .unload_plugin(&plugin.internal_name)
                .await
                .map_err(err_str)?;
        }
    }

    let _ = state.emit_plugins_loaded().await;

    Ok(plugin)
}

#[tauri::command]
pub async fn uninstall_plugin(
    state: State<'_, AppState>,
    internal_name: String,
) -> Result<(), String> {
    let plugins = state.db.list_installed_plugins().map_err(err_str)?;
    let existing = plugins.into_iter().find(|p| p.internal_name == internal_name);

    if let Some(bridge) = state.bridge.read().await.as_ref() {
        let _ = bridge.unload_plugin(&internal_name).await;
    }

    if let Some(plugin) = existing {
        let file = Path::new(&plugin.file_path);
        if file.exists() {
            let _ = std::fs::remove_file(file);
        }
    }

    state
        .db
        .delete_installed_plugin(&internal_name)
        .map_err(err_str)?;

    let _ = state.emit_plugins_loaded().await;

    Ok(())
}

#[tauri::command]
pub async fn check_plugin_updates(state: State<'_, AppState>) -> Result<Vec<SitePlugin>, String> {
    let installed = state.db.list_installed_plugins().map_err(err_str)?;
    if installed.is_empty() {
        return Ok(Vec::new());
    }

    let repos = state.db.list_repos().map_err(err_str)?;
    let installed_versions: HashMap<String, i64> = installed
        .into_iter()
        .map(|p| (p.internal_name, p.version))
        .collect();

    let client = state.http_client();
    let mut updates = Vec::new();
    for repo in repos.into_iter().filter(|r| r.enabled) {
        match RepoManager::fetch_repo_plugins(&client, &repo.url).await {
            Ok(remote_plugins) => {
                for remote in remote_plugins {
                    if let Some(&local_ver) = installed_versions.get(&remote.internal_name) {
                        if remote.version > local_ver {
                            updates.push(remote);
                        }
                    }
                }
            }
            Err(err) => {
                warn!("Failed to check updates from repo '{}': {err}", repo.url);
            }
        }
    }

    Ok(updates)
}

#[tauri::command]
pub async fn get_plugin_settings(
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<PluginSettings, String> {
    let bridge = state.require_bridge().await?;
    bridge.get_plugin_settings(&plugin_id).await.map_err(err_str)
}

#[tauri::command]
pub async fn save_plugin_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
    domain_overrides: HashMap<String, String>,
    entries: HashMap<String, String>,
) -> Result<PluginSettings, String> {
    let bridge = state.require_bridge().await?;
    let updated = bridge
        .save_plugin_settings(&plugin_id, domain_overrides, entries)
        .await
        .map_err(err_str)?;
    let _ = app.emit("plugins-loaded", bridge.list_providers().await.unwrap_or_default());
    Ok(updated)
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderInfo>, String> {
    let Some(bridge) = state.bridge.read().await.as_ref().cloned() else {
        return Ok(Vec::new());
    };
    bridge.list_providers().await.map_err(err_str)
}

#[tauri::command]
pub async fn refresh_providers(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ProviderInfo>, String> {
    if state.bridge.read().await.is_none() {
        state
            .start_or_restart_bridge(Some(&app))
            .await
            .map_err(err_str)?;
    }

    let bridge = state.require_bridge().await?;
    let providers = bridge.list_providers().await.map_err(err_str)?;
    let _ = app.emit("plugins-loaded", &providers);
    Ok(providers)
}

#[tauri::command]
pub async fn get_home_page(
    state: State<'_, AppState>,
    api_name: String,
    page: u32,
    request_id: Option<String>,
) -> Result<HomePageResponse, String> {
    let bridge = state.require_bridge().await?;
    bridge
        .get_main_page_with_request(&api_name, page, request_id.as_deref())
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn search_provider(
    state: State<'_, AppState>,
    api_name: String,
    query: String,
    page: u32,
) -> Result<Vec<SearchItem>, String> {
    let bridge = state.require_bridge().await?;
    bridge.search(&api_name, &query, page).await.map_err(err_str)
}

#[tauri::command]
pub async fn search_all_providers(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchItem>, String> {
    let bridge = state.require_bridge().await?;
    let providers = bridge.list_providers().await.map_err(err_str)?;

    let mut set = JoinSet::new();
    for provider in providers {
        let b = Arc::clone(&bridge);
        let q = query.clone();
        set.spawn(async move {
            let res = if provider.has_quick_search {
                b.quick_search(&provider.name, &q).await
            } else {
                b.search(&provider.name, &q, 1).await
            };
            (provider.name, res)
        });
    }

    let mut results = Vec::new();
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((_name, Ok(items))) => results.extend(items),
            Ok((name, Err(err))) => warn!("Provider '{name}' failed during global search: {err}"),
            Err(err) => warn!("Search task join error: {err}"),
        }
    }

    Ok(results)
}

#[tauri::command]
pub async fn get_media_details(
    state: State<'_, AppState>,
    api_name: String,
    url: String,
) -> Result<MediaDetails, String> {
    let bridge = state.require_bridge().await?;
    bridge.load(&api_name, &url).await.map_err(err_str)
}

#[tauri::command]
pub async fn get_stream_links(
    state: State<'_, AppState>,
    api_name: String,
    data: String,
    stream_id: Option<String>,
) -> Result<LoadLinksResult, String> {
    let bridge = state.require_bridge().await?;
    bridge
        .load_links_streaming(&api_name, &data, stream_id.as_deref())
        .await
        .map_err(err_str)
}

fn normalize_match_key(raw: &str) -> String {
    raw.to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn find_cross_provider_sources(
    state: State<'_, AppState>,
    title: String,
    exclude_provider: Option<String>,
    season: Option<i32>,
    episode: Option<i32>,
    tv_type: Option<String>,
    max_providers: Option<usize>,
) -> Result<LoadLinksResult, String> {
    let bridge = state.require_bridge().await?;
    let providers = bridge.list_providers().await.map_err(err_str)?;
    let exclude_lc = exclude_provider
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let limit = max_providers.unwrap_or(6).clamp(1, 10);
    let target_norm = normalize_match_key(&title);
    let target_tokens: Vec<String> = target_norm
        .split_whitespace()
        .filter(|t| t.len() >= 2)
        .map(str::to_string)
        .collect();
    let is_series = season.is_some()
        || episode.is_some()
        || tv_type
            .as_deref()
            .is_some_and(|t| {
                let l = t.to_ascii_lowercase();
                l.contains("series") || l.contains("tv") || l.contains("anime")
            });

    let candidates: Vec<ProviderInfo> = providers
        .into_iter()
        .filter(|p| p.name.trim().to_ascii_lowercase() != exclude_lc)
        .take(limit)
        .collect();

    let mut set = JoinSet::new();
    for prov in candidates {
        let b = Arc::clone(&bridge);
        let q = title.clone();
        let t_norm = target_norm.clone();
        let t_tokens = target_tokens.clone();
        set.spawn(async move {
            let search_res = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                async {
                    if prov.has_quick_search {
                        b.quick_search(&prov.name, &q).await
                    } else {
                        b.search(&prov.name, &q, 1).await
                    }
                },
            )
            .await;

            let Ok(Ok(items)) = search_res else {
                return (prov.name, LoadLinksResult::default());
            };
            if items.is_empty() {
                return (prov.name, LoadLinksResult::default());
            }

            let best = items.into_iter().max_by_key(|item| {
                let key = normalize_match_key(&item.name);
                if key == t_norm {
                    1000i32
                } else if key.contains(&t_norm) || t_norm.contains(&key) {
                    500
                } else {
                    let hits = t_tokens.iter().filter(|tok| key.contains(tok.as_str())).count() as i32;
                    hits * 50
                }
            });

            let Some(chosen) = best else {
                return (prov.name, LoadLinksResult::default());
            };

            let details_res = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                b.load(&prov.name, &chosen.url),
            )
            .await;
            let Ok(Ok(details)) = details_res else {
                return (prov.name, LoadLinksResult::default());
            };

            let ep_data = if is_series && !details.episodes.is_empty() {
                details
                    .episodes
                    .iter()
                    .find(|ep| {
                        let s_ok = season.is_none_or(|s| ep.season.unwrap_or(1) == s);
                        let e_ok = episode.is_none_or(|e| ep.episode == Some(e));
                        s_ok && e_ok
                    })
                    .or_else(|| details.episodes.first())
                    .map(|ep| ep.data.clone())
            } else {
                details
                    .movie_data
                    .clone()
                    .or_else(|| details.episodes.first().map(|ep| ep.data.clone()))
            };

            let Some(data) = ep_data else {
                return (prov.name, LoadLinksResult::default());
            };

            let links_res = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                b.load_links_streaming(&prov.name, &data, None),
            )
            .await;
            match links_res {
                Ok(Ok(mut res)) => {
                    for link in &mut res.links {
                        let prefix = format!("[{}] ", prov.name);
                        if !link.source.starts_with(&prefix) {
                            link.source = format!("{prefix}{}", link.source);
                        }
                    }
                    (prov.name, res)
                }
                _ => (prov.name, LoadLinksResult::default()),
            }
        });
    }

    let mut seen_links = std::collections::HashSet::new();
    let mut seen_subs = std::collections::HashSet::new();
    let mut merged = LoadLinksResult::default();

    while let Some(joined) = set.join_next().await {
        if let Ok((_name, res)) = joined {
            for link in res.links {
                if !link.url.trim().is_empty() && seen_links.insert(link.url.clone()) {
                    merged.links.push(link);
                }
            }
            for sub in res.subtitles {
                if !sub.url.trim().is_empty() && seen_subs.insert(sub.url.clone()) {
                    merged.subtitles.push(sub);
                }
            }
        }
    }

    merged
        .links
        .sort_by(|a, b| b.quality.unwrap_or(0).cmp(&a.quality.unwrap_or(0)));
    Ok(merged)
}

#[tauri::command]
pub async fn check_providers_health(
    state: State<'_, AppState>,
    api_names: Option<Vec<String>>,
) -> Result<Vec<ProviderHealthStatus>, String> {
    let bridge = state.require_bridge().await?;
    let providers = bridge.list_providers().await.map_err(err_str)?;
    let filter_set: Option<std::collections::HashSet<String>> = api_names
        .filter(|list| !list.is_empty())
        .map(|list| list.into_iter().map(|s| s.to_ascii_lowercase()).collect());

    let targets: Vec<ProviderInfo> = providers
        .into_iter()
        .filter(|p| {
            filter_set
                .as_ref()
                .is_none_or(|set| set.contains(&p.name.to_ascii_lowercase()))
        })
        .collect();

    let mut set = JoinSet::new();
    for prov in targets {
        let b = Arc::clone(&bridge);
        set.spawn(async move {
            let started = std::time::Instant::now();
            let now = chrono::Utc::now().timestamp();
            let res = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                b.get_main_page_with_request(&prov.name, 1, None),
            )
            .await;
            let latency_ms = started.elapsed().as_millis() as u64;
            match res {
                Ok(Ok(home)) => {
                    let count: usize = home.sections.iter().map(|s| s.items.len()).sum();
                    if count > 0 {
                        ProviderHealthStatus {
                            api_name: prov.name,
                            source_plugin: prov.source_plugin,
                            status: "working".to_string(),
                            latency_ms,
                            item_count: count,
                            message: None,
                            checked_at: now,
                        }
                    } else {
                        ProviderHealthStatus {
                            api_name: prov.name,
                            source_plugin: prov.source_plugin,
                            status: "empty".to_string(),
                            latency_ms,
                            item_count: 0,
                            message: Some("Returned 0 items (site may be blocked or down)".to_string()),
                            checked_at: now,
                        }
                    }
                }
                Ok(Err(err)) => ProviderHealthStatus {
                    api_name: prov.name,
                    source_plugin: prov.source_plugin,
                    status: "error".to_string(),
                    latency_ms,
                    item_count: 0,
                    message: Some(format!("{err:#}")),
                    checked_at: now,
                },
                Err(_) => ProviderHealthStatus {
                    api_name: prov.name,
                    source_plugin: prov.source_plugin,
                    status: "error".to_string(),
                    latency_ms,
                    item_count: 0,
                    message: Some("Timed out after 10s".to_string()),
                    checked_at: now,
                },
            }
        });
    }

    let mut out = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(entry) = joined {
            out.push(entry);
        }
    }
    out.sort_by(|a, b| a.api_name.cmp(&b.api_name));
    Ok(out)
}

#[tauri::command]
pub async fn get_airing_calendar(
    state: State<'_, AppState>,
) -> Result<Vec<AiringCalendarItem>, String> {
    let pid = active_profile_id_from_state(&state);
    let library = state.db.list_library_for_profile(&pid).unwrap_or_default();
    let history = state
        .db
        .list_watch_history_for_profile(&pid)
        .unwrap_or_default();

    let mut candidates: Vec<metadata::AiringCandidate> = Vec::new();
    for item in library {
        let is_series = item
            .tv_type
            .as_deref()
            .is_none_or(|t| !t.eq_ignore_ascii_case("movie"));
        if is_series {
            candidates.push((
                item.api_name,
                item.url,
                item.name,
                item.poster_url,
                item.tv_type,
                item.status,
            ));
        }
    }
    for wp in history {
        if wp.season.is_some() || wp.episode.is_some() {
            candidates.push((
                wp.api_name,
                wp.media_url,
                wp.title,
                wp.poster_url,
                Some("TvSeries".to_string()),
                "watching".to_string(),
            ));
        }
    }

    let client = state.http_client();
    Ok(metadata::get_airing_calendar_cached(&client, &state.metadata_cache, candidates).await)
}

#[tauri::command]
pub async fn native_player_set_shader(
    state: State<'_, AppState>,
    preset: String,
) -> Result<String, String> {
    let path_opt = shaders::ensure_shader_file(&state.paths.data_dir, &preset)?;
    let path_str = path_opt
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let _ = state
        .native_player
        .command("set_video_shader", Some(serde_json::Value::String(path_str.clone())));
    Ok(path_str)
}

#[tauri::command]
pub async fn native_player_screenshot(
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<String, String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let base_dir = dirs::picture_dir()
        .map(|p| p.join("CloudStream Screenshots"))
        .unwrap_or_else(|| resolve_download_dir(&settings, &state.paths.downloads_dir).join("screenshots"));
    std::fs::create_dir_all(&base_dir).map_err(err_str)?;

    let safe_title: String = title
        .as_deref()
        .unwrap_or("frame")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let stamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
    let filename = format!("{}_{}.png", safe_title.trim_matches('_'), stamp);
    let out_path = base_dir.join(filename);
    state.native_player.take_screenshot(&out_path)
}

pub fn sync_with_folder_blocking(
    db: &cs_core::db::Database,
    folder_path: &str,
) -> anyhow::Result<SyncMergeReport> {
    let dir = Path::new(folder_path.trim());
    if folder_path.trim().is_empty() {
        anyhow::bail!("Sync folder path is empty");
    }
    std::fs::create_dir_all(dir)?;
    let sync_file = dir.join("cloudstream-sync.json");
    let mut report = SyncMergeReport {
        synced_at: chrono::Utc::now().timestamp(),
        ..Default::default()
    };
    if sync_file.is_file() {
        let raw = std::fs::read_to_string(&sync_file)?;
        if let Ok(bundle) = serde_json::from_str::<BackupBundle>(&raw) {
            report = db.merge_sync_bundle(&bundle)?;
        }
    }
    let exported = db.export_backup()?;
    let json = serde_json::to_string_pretty(&exported)?;
    let tmp_file = dir.join("cloudstream-sync.json.tmp");
    std::fs::write(&tmp_file, json)?;
    std::fs::rename(&tmp_file, &sync_file)?;
    Ok(report)
}

#[tauri::command]
pub async fn sync_with_folder(
    state: State<'_, AppState>,
    folder_path: String,
) -> Result<SyncMergeReport, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || sync_with_folder_blocking(&db, &folder_path))
        .await
        .map_err(err_str)?
        .map_err(err_str)
}

#[tauri::command]
pub async fn start_lan_sync_host(state: State<'_, AppState>) -> Result<LanSyncHostInfo, String> {
    let bundle = state.db.export_backup().map_err(err_str)?;
    let json = serde_json::to_string(&bundle).map_err(err_str)?;
    state.proxy.start_lan_sync_host(json).await.map_err(err_str)
}

#[tauri::command]
pub async fn stop_lan_sync_host(state: State<'_, AppState>) -> Result<(), String> {
    state.proxy.stop_lan_sync_host().await;
    Ok(())
}

#[tauri::command]
pub async fn apply_lan_sync_incoming(
    state: State<'_, AppState>,
) -> Result<SyncMergeReport, String> {
    let incoming = state.proxy.take_lan_sync_incoming().await;
    let mut total = SyncMergeReport {
        synced_at: chrono::Utc::now().timestamp(),
        ..Default::default()
    };
    for raw in incoming {
        if let Ok(bundle) = serde_json::from_str::<BackupBundle>(&raw) {
            let r = state.db.merge_sync_bundle(&bundle).map_err(err_str)?;
            total.profiles_merged += r.profiles_merged;
            total.repos_merged += r.repos_merged;
            total.library_merged += r.library_merged;
            total.history_merged += r.history_merged;
            total.collections_merged += r.collections_merged;
        }
    }
    let updated = state.db.export_backup().map_err(err_str)?;
    if let Ok(json) = serde_json::to_string(&updated) {
        state.proxy.update_lan_sync_bundle(json).await;
    }
    Ok(total)
}

fn parse_lan_peer_and_pin(peer_url: &str, pin: &str) -> Result<(String, String), String> {
    let trimmed = peer_url.trim();
    if let Some(rest) = trimmed.strip_prefix("cssync://") {
        let mut parts = rest.splitn(2, '/');
        let host_port = parts.next().unwrap_or("").trim();
        let extracted_pin = parts.next().unwrap_or(pin).trim();
        if host_port.is_empty() || extracted_pin.is_empty() {
            return Err("Invalid cssync:// pairing code".to_string());
        }
        return Ok((format!("http://{host_port}"), extracted_pin.to_string()));
    }
    let clean_url = trimmed.trim_end_matches('/').to_string();
    let clean_pin = pin.trim().to_string();
    if clean_url.is_empty() || clean_pin.is_empty() {
        return Err("Enter both the peer LAN URL and 6-digit PIN".to_string());
    }
    let full_url = if clean_url.starts_with("http://") || clean_url.starts_with("https://") {
        clean_url
    } else {
        format!("http://{clean_url}")
    };
    Ok((full_url, clean_pin))
}

#[tauri::command]
pub async fn sync_with_lan_peer(
    state: State<'_, AppState>,
    peer_url: String,
    pin: String,
) -> Result<SyncMergeReport, String> {
    let (base_url, clean_pin) = parse_lan_peer_and_pin(&peer_url, &pin)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(err_str)?;

    let get_resp = client
        .get(format!("{base_url}/sync/bundle?pin={clean_pin}"))
        .send()
        .await
        .map_err(err_str)?;
    if !get_resp.status().is_success() {
        return Err(format!(
            "Peer rejected sync request (HTTP {}) — check URL and PIN",
            get_resp.status()
        ));
    }
    let peer_bundle: BackupBundle = get_resp.json().await.map_err(err_str)?;
    let report = state.db.merge_sync_bundle(&peer_bundle).map_err(err_str)?;

    let merged_bundle = state.db.export_backup().map_err(err_str)?;
    let merged_json = serde_json::to_string(&merged_bundle).map_err(err_str)?;
    let _ = client
        .post(format!("{base_url}/sync/push?pin={clean_pin}"))
        .header("content-type", "application/json")
        .body(merged_json)
        .send()
        .await;

    Ok(report)
}

#[tauri::command]
pub async fn create_stream_session(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
    headers: Option<HashMap<String, String>>,
    link_type: Option<String>,
) -> Result<String, String> {
    Ok(state.proxy.register_stream_with_kind(
        url,
        referer,
        headers.unwrap_or_default(),
        link_type.as_deref(),
    ))
}

#[tauri::command]
pub async fn get_cast_stream_url(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
    headers: Option<HashMap<String, String>>,
    link_type: Option<String>,
) -> Result<String, String> {
    state
        .proxy
        .register_cast_stream(
            url,
            referer,
            headers.unwrap_or_default(),
            link_type.as_deref(),
        )
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn start_watch_together_host(
    state: State<'_, AppState>,
    room_code: Option<String>,
) -> Result<WatchTogetherHostInfo, String> {
    state
        .proxy
        .start_watch_together_host(room_code)
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn probe_stream_tracks(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
    headers: Option<HashMap<String, String>>,
) -> Result<StreamMediaInfo, String> {
    Ok(state
        .proxy
        .probe_url_tracks(&url, referer.as_deref(), &headers.unwrap_or_default())
        .await)
}

#[tauri::command]
pub async fn create_subtitle_url(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
) -> Result<String, String> {
    Ok(state
        .proxy
        .register_subtitle(url, headers.unwrap_or_default()))
}

#[tauri::command]
pub fn get_proxy_base_url(state: State<'_, AppState>) -> String {
    state.proxy.base_url()
}

#[tauri::command]
pub async fn create_image_proxy_url(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
) -> Result<String, String> {
    Ok(state.proxy.image_proxy_url(&url, referer.as_deref()))
}

#[tauri::command]
pub async fn detect_external_players() -> Result<Vec<DetectedPlayer>, String> {
    tokio::task::spawn_blocking(player::detect_external_players)
        .await
        .map_err(err_str)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn launch_external_player(
    state: State<'_, AppState>,
    player_id: String,
    url: String,
    referer: Option<String>,
    headers: Option<HashMap<String, String>>,
    subtitle_url: Option<String>,
    title: Option<String>,
    start_secs: Option<f64>,
    progress_context: Option<WatchProgress>,
) -> Result<(), String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let custom_path = settings.custom_player_path.clone();
    let db = Arc::clone(&state.db);

    let handle = tokio::task::spawn_blocking(move || {
        player::launch_external_player(
            db,
            &player_id,
            custom_path.as_deref(),
            &url,
            referer.as_deref(),
            headers.as_ref(),
            subtitle_url.as_deref(),
            title.as_deref(),
            start_secs,
            progress_context,
        )
    })
    .await
    .map_err(err_str)?
    .map_err(err_str)?;

    if let Some(ipc_task) = handle {
        state.set_mpv_ipc_task(ipc_task).await;
    }

    Ok(())
}

#[tauri::command]
pub async fn native_player_available(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<NativePlayerAvailability, String> {
    let controller = Arc::clone(&state.native_player);
    let extracted = state.extracted_runtime_snapshot();
    tokio::task::spawn_blocking(move || controller.availability(Some(&app), extracted.as_ref()))
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn native_player_open(
    app: AppHandle,
    state: State<'_, AppState>,
    mut req: NativePlayerOpenRequest,
) -> Result<(), String> {
    if req.allow_insecure_ssl.is_none() || req.stream_performance_mode.is_none() {
        if let Ok(settings) = state.db.get_settings() {
            if req.allow_insecure_ssl.is_none() {
                req.allow_insecure_ssl = Some(settings.allow_insecure_ssl);
            }
            if req.stream_performance_mode.is_none() {
                req.stream_performance_mode = Some(settings.stream_performance_mode);
            }
        }
    }
    let controller = Arc::clone(&state.native_player);
    let extracted = state.extracted_runtime_snapshot();
    let diag_path = Some(state.paths.data_dir.join("player-diag.json"));
    tokio::task::spawn_blocking(move || controller.open(&app, extracted.as_ref(), req, diag_path))
        .await
        .map_err(err_str)?
}

#[tauri::command]
pub async fn native_player_command(
    state: State<'_, AppState>,
    action: String,
    value: Option<serde_json::Value>,
) -> Result<(), String> {
    let controller = Arc::clone(&state.native_player);
    tokio::task::spawn_blocking(move || controller.command(&action, value))
        .await
        .map_err(err_str)?
}

#[tauri::command]
pub async fn native_player_close(state: State<'_, AppState>) -> Result<(), String> {
    let controller = Arc::clone(&state.native_player);
    tokio::task::spawn_blocking(move || controller.close())
        .await
        .map_err(err_str)
}

#[tauri::command]
pub fn release_player_memory(state: State<'_, AppState>) {
    state.proxy.clear_media_sessions();
    crate::native_player::trim_process_working_set();
}

#[tauri::command]
pub fn set_window_fullscreen(window: tauri::WebviewWindow, fullscreen: bool) -> Result<(), String> {
    window.set_fullscreen(fullscreen).map_err(err_str)
}

#[tauri::command]
pub fn is_window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_fullscreen().map_err(err_str)
}

#[tauri::command]
pub fn set_window_popup_mode(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<bool, String> {
    if enabled {
        {
            let mut guard = state
                .popup_mode
                .lock()
                .map_err(|e| format!("Popup state lock poisoned: {e}"))?;
            if !guard.active {
                guard.was_maximized = window.is_maximized().unwrap_or(false);
                guard.prev_size = window.outer_size().ok();
                guard.prev_position = window.outer_position().ok();
                guard.active = true;
            }
        }

        if window.is_fullscreen().unwrap_or(false) {
            window.set_fullscreen(false).map_err(err_str)?;
        }
        if window.is_maximized().unwrap_or(false) {
            window.unmaximize().map_err(err_str)?;
        }

        window
            .set_min_size(Some(tauri::LogicalSize::new(320.0, 180.0)))
            .map_err(err_str)?;
        window.set_decorations(false).map_err(err_str)?;
        window.set_always_on_top(true).map_err(err_str)?;
        window
            .set_size(tauri::LogicalSize::new(480.0, 270.0))
            .map_err(err_str)?;

        let monitor = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten());
        if let Some(monitor) = monitor {
            let scale = monitor.scale_factor();
            let work = monitor.work_area();
            let popup_w = (480.0 * scale).round() as i32;
            let popup_h = (270.0 * scale).round() as i32;
            let margin = (24.0 * scale).round() as i32;
            let x = (work.position.x + (work.size.width as i32) - popup_w - margin)
                .max(work.position.x);
            let y = (work.position.y + (work.size.height as i32) - popup_h - margin)
                .max(work.position.y);
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }

        Ok(true)
    } else {
        let saved = {
            let mut guard = state
                .popup_mode
                .lock()
                .map_err(|e| format!("Popup state lock poisoned: {e}"))?;
            let prev = guard.clone();
            *guard = PopupWindowState::default();
            prev
        };

        window.set_decorations(true).map_err(err_str)?;
        window.set_always_on_top(false).map_err(err_str)?;
        window
            .set_min_size(Some(tauri::LogicalSize::new(960.0, 640.0)))
            .map_err(err_str)?;

        if saved.active {
            if let Some(size) = saved.prev_size {
                let _ = window.set_size(size);
            }
            if let Some(pos) = saved.prev_position {
                let _ = window.set_position(pos);
            }
            if saved.was_maximized {
                let _ = window.maximize();
            }
        }

        Ok(false)
    }
}

#[tauri::command]
pub fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(err_str)
}

#[tauri::command]
pub async fn enrich_media_metadata(
    state: State<'_, AppState>,
    title: String,
    year: Option<i32>,
    tv_type: Option<String>,
    existing_actors: Option<Vec<String>>,
    imdb_id: Option<String>,
) -> Result<EnrichedMediaMetadata, String> {
    let client = state.http_client();
    let actors = existing_actors.unwrap_or_default();
    Ok(metadata::enrich_media_metadata_cached(
        &client,
        &state.metadata_cache,
        &title,
        year,
        tv_type.as_deref(),
        &actors,
        imdb_id.as_deref(),
    )
    .await)
}

#[tauri::command]
pub async fn get_actor_bio(
    state: State<'_, AppState>,
    name: String,
) -> Result<ActorBioResult, String> {
    let client = state.http_client();
    metadata::get_actor_bio_cached(&client, &state.metadata_cache, &name).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_skip_segments(
    state: State<'_, AppState>,
    title: String,
    tv_type: Option<String>,
    season: Option<i32>,
    episode: Option<i32>,
    duration_secs: Option<f64>,
    imdb_id: Option<String>,
    mal_id: Option<i64>,
) -> Result<Vec<cs_core::models::SkipSegment>, String> {
    let client = state.http_client();
    Ok(metadata::get_skip_segments_cached(
        &client,
        &state.metadata_cache,
        &title,
        tv_type.as_deref(),
        season,
        episode,
        duration_secs,
        imdb_id.as_deref(),
        mal_id,
    )
    .await)
}

fn active_profile_id_from_state(state: &AppState) -> String {
    state
        .db
        .get_settings()
        .map(|s| s.active_profile_id)
        .ok()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| "default".to_string())
}

#[tauri::command]
pub async fn list_library(
    state: State<'_, AppState>,
    profile_id: Option<String>,
) -> Result<Vec<LibraryItem>, String> {
    let pid = profile_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| active_profile_id_from_state(&state));
    state.db.list_library_for_profile(&pid).map_err(err_str)
}

#[tauri::command]
pub async fn upsert_library_item(
    state: State<'_, AppState>,
    mut item: LibraryItem,
) -> Result<LibraryItem, String> {
    if item.profile_id.trim().is_empty() || item.profile_id == "default" {
        let active_pid = active_profile_id_from_state(&state);
        item.profile_id = active_pid;
    }
    state.db.upsert_library_item(&item).map_err(err_str)?;
    Ok(item)
}

#[tauri::command]
pub async fn remove_library_item(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_library_item(&id).map_err(err_str)
}

#[tauri::command]
pub async fn list_watch_history(
    state: State<'_, AppState>,
    profile_id: Option<String>,
) -> Result<Vec<WatchProgress>, String> {
    let pid = profile_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| active_profile_id_from_state(&state));
    state
        .db
        .list_watch_history_for_profile(&pid)
        .map_err(err_str)
}

#[tauri::command]
pub async fn save_watch_progress(
    state: State<'_, AppState>,
    mut progress: WatchProgress,
) -> Result<WatchProgress, String> {
    if progress.profile_id.trim().is_empty() || progress.profile_id == "default" {
        let active_pid = active_profile_id_from_state(&state);
        progress.profile_id = active_pid;
    }
    state
        .db
        .upsert_watch_progress(&progress)
        .map_err(err_str)?;
    Ok(progress)
}

#[tauri::command]
pub async fn clear_watch_history(
    state: State<'_, AppState>,
    profile_id: Option<String>,
) -> Result<(), String> {
    let pid = profile_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| active_profile_id_from_state(&state));
    state
        .db
        .clear_watch_history_for_profile(&pid)
        .map_err(err_str)
}

#[tauri::command]
pub async fn list_profiles(state: State<'_, AppState>) -> Result<Vec<UserProfile>, String> {
    state.db.list_profiles().map_err(err_str)
}

#[tauri::command]
pub async fn save_profile(
    state: State<'_, AppState>,
    profile: UserProfile,
) -> Result<UserProfile, String> {
    state.db.upsert_profile(&profile).map_err(err_str)?;
    Ok(profile)
}

#[tauri::command]
pub async fn delete_profile(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_profile(&id).map_err(err_str)?;
    if let Ok(mut settings) = state.db.get_settings() {
        if settings.active_profile_id == id {
            settings.active_profile_id = "default".to_string();
            let _ = state.db.save_settings(&settings);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn switch_profile(
    state: State<'_, AppState>,
    id: String,
) -> Result<AppSettings, String> {
    let mut settings = state.db.get_settings().map_err(err_str)?;
    settings.active_profile_id = id.trim().to_string();
    state.db.save_settings(&settings).map_err(err_str)?;
    Ok(settings)
}

#[tauri::command]
pub async fn list_collections(
    state: State<'_, AppState>,
    profile_id: Option<String>,
) -> Result<Vec<CustomCollection>, String> {
    let pid = profile_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| active_profile_id_from_state(&state));
    state.db.list_collections(&pid).map_err(err_str)
}

#[tauri::command]
pub async fn save_collection(
    state: State<'_, AppState>,
    mut collection: CustomCollection,
) -> Result<CustomCollection, String> {
    if collection.profile_id.trim().is_empty() {
        collection.profile_id = active_profile_id_from_state(&state);
    }
    state.db.upsert_collection(&collection).map_err(err_str)?;
    Ok(collection)
}

#[tauri::command]
pub async fn delete_collection(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_collection(&id).map_err(err_str)
}

#[tauri::command]
pub async fn get_unified_home_catalog(
    state: State<'_, AppState>,
    kids_mode: Option<bool>,
) -> Result<HomePageResponse, String> {
    let client = state.http_client();
    Ok(metadata::get_unified_home_catalog_cached(
        &client,
        &state.metadata_cache,
        kids_mode.unwrap_or(false),
    )
    .await)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_smart_recommendations(
    state: State<'_, AppState>,
    title: String,
    tv_type: Option<String>,
    genres: Option<Vec<String>>,
    actors: Option<Vec<String>>,
    year: Option<i32>,
    kids_mode: Option<bool>,
) -> Result<Vec<RecommendationShelf>, String> {
    let client = state.http_client();
    Ok(metadata::get_smart_recommendations_cached(
        &client,
        &state.metadata_cache,
        &title,
        tv_type.as_deref(),
        &genres.unwrap_or_default(),
        &actors.unwrap_or_default(),
        year,
        kids_mode.unwrap_or(false),
    )
    .await)
}

#[tauri::command]
pub async fn update_discord_presence(
    state: State<'_, AppState>,
    payload: DiscordPresencePayload,
) -> Result<(), String> {
    let enabled = state
        .db
        .get_settings()
        .map(|s| s.discord_rpc_enabled)
        .unwrap_or(true);
    if !enabled {
        return Ok(());
    }
    let presence = Arc::clone(&state.presence);
    tokio::task::spawn_blocking(move || presence.update(&payload))
        .await
        .map_err(err_str)?;
    Ok(())
}

#[tauri::command]
pub async fn clear_discord_presence(state: State<'_, AppState>) -> Result<(), String> {
    let presence = Arc::clone(&state.presence);
    tokio::task::spawn_blocking(move || presence.clear())
        .await
        .map_err(err_str)?;
    Ok(())
}

#[tauri::command]
pub async fn cleanup_offline_downloads(
    state: State<'_, AppState>,
    watched_titles: Option<Vec<String>>,
) -> Result<usize, String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let max_bytes = (settings.offline_storage_limit_gb as u64) * 1024 * 1024 * 1024;
    let titles = if settings.auto_delete_watched_downloads {
        watched_titles.unwrap_or_default()
    } else {
        Vec::new()
    };
    state
        .db
        .prune_offline_downloads(max_bytes, &titles)
        .map_err(err_str)
}

#[tauri::command]
pub async fn list_downloads(state: State<'_, AppState>) -> Result<Vec<DownloadTask>, String> {
    state.db.list_downloads().map_err(err_str)
}

#[tauri::command]
pub async fn start_download(
    state: State<'_, AppState>,
    title: String,
    episode_name: Option<String>,
    url: String,
    headers: Option<HashMap<String, String>>,
    referer: Option<String>,
) -> Result<DownloadTask, String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let download_dir = if settings.download_dir.trim().is_empty() {
        state.paths.downloads_dir.clone()
    } else {
        PathBuf::from(settings.download_dir.trim())
    };

    std::fs::create_dir_all(&download_dir).map_err(err_str)?;

    state
        .downloads
        .start_download(
            title,
            episode_name,
            url,
            &download_dir,
            headers,
            referer,
        )
        .await
        .map_err(err_str)
}

#[tauri::command]
pub async fn cancel_download(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.downloads.cancel_download(&id).map_err(err_str)
}

#[tauri::command]
pub async fn delete_download(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let _ = state.downloads.cancel_download(&id);
    if let Ok(tasks) = state.db.list_downloads() {
        if let Some(task) = tasks.into_iter().find(|t| t.id == id) {
            let p = Path::new(&task.output_path);
            if p.exists() {
                let _ = std::fs::remove_file(p);
            }
        }
    }
    state.db.delete_download(&id).map_err(err_str)
}

#[tauri::command]
pub async fn open_downloads_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let download_dir = if settings.download_dir.trim().is_empty() {
        state.paths.downloads_dir.clone()
    } else {
        PathBuf::from(settings.download_dir.trim())
    };
    std::fs::create_dir_all(&download_dir).map_err(err_str)?;

    app.opener()
        .open_path(download_dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(err_str)
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let mut settings = state.db.get_settings().map_err(err_str)?;
    if settings.download_dir.trim().is_empty() {
        settings.download_dir = state.paths.downloads_dir.to_string_lossy().into_owned();
    }
    Ok(settings)
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    if settings.download_dir.trim().is_empty() {
        settings.download_dir = state.paths.downloads_dir.to_string_lossy().into_owned();
    }
    let prev = state.db.get_settings().unwrap_or_default();

    let network_changed = prev.custom_user_agent != settings.custom_user_agent
        || prev.http_proxy_url != settings.http_proxy_url
        || prev.allow_insecure_ssl != settings.allow_insecure_ssl;
    if network_changed {
        state.reconfigure_network(&settings).map_err(err_str)?;
    }

    state.db.save_settings(&settings).map_err(err_str)?;

    let sidecar_changed = network_changed
        || prev.java_path != settings.java_path
        || prev.jvm_max_heap_mb != settings.jvm_max_heap_mb
        || prev.provider_timeout_secs != settings.provider_timeout_secs
        || prev.dns_provider != settings.dns_provider;
    if sidecar_changed {
        let _ = state.start_or_restart_bridge(Some(&app)).await;
    }

    Ok(settings)
}

#[tauri::command]
pub async fn get_storage_stats(state: State<'_, AppState>) -> Result<StorageStats, String> {
    let settings = state.db.get_settings().unwrap_or_default();
    let download_dir = resolve_download_dir(&settings, &state.paths.downloads_dir);
    let paths = state.paths.clone();
    tokio::task::spawn_blocking(move || {
        cs_core::paths::compute_storage_stats(&paths, &download_dir)
    })
    .await
    .map_err(err_str)
}

#[tauri::command]
pub async fn clear_dex_cache(state: State<'_, AppState>) -> Result<u64, String> {
    let paths = state.paths.clone();
    tokio::task::spawn_blocking(move || cs_core::paths::clear_dex_cache(&paths))
        .await
        .map_err(err_str)?
        .map_err(err_str)
}

#[tauri::command]
pub async fn export_backup(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<BackupBundle, String> {
    let bundle = state.db.export_backup().map_err(err_str)?;
    let json = serde_json::to_string_pretty(&bundle).map_err(err_str)?;
    let path = PathBuf::from(file_path.trim());
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(err_str)?;
        }
    }
    std::fs::write(&path, json).map_err(err_str)?;
    Ok(bundle)
}

#[tauri::command]
pub async fn import_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
) -> Result<BackupBundle, String> {
    let content = std::fs::read_to_string(file_path.trim()).map_err(err_str)?;
    let bundle: BackupBundle = serde_json::from_str(&content).map_err(err_str)?;
    let prev = state.db.get_settings().unwrap_or_default();
    state.db.import_backup(&bundle).map_err(err_str)?;
    state
        .apply_updated_settings(&app, &prev, &bundle.settings)
        .await
        .map_err(err_str)?;
    Ok(bundle)
}

#[tauri::command]
pub async fn register_protocol_handler() -> Result<String, String> {
    tokio::task::spawn_blocking(register_protocol_handler_blocking)
        .await
        .map_err(err_str)?
        .map_err(err_str)
}

#[tauri::command]
pub async fn take_pending_deep_link(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let mut guard = state
        .pending_deep_link
        .lock()
        .map_err(|e| format!("Deep link lock poisoned: {e}"))?;
    Ok(guard.take())
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    let client = state.http_client();
    updater::check_latest_release(&client).await
}

#[tauri::command]
pub async fn download_and_install_update(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    download_url: String,
    asset_name: String,
) -> Result<String, String> {
    let client = state.http_client();
    updater::download_and_install(&app_handle, &client, &download_url, &asset_name).await
}

pub(crate) fn register_protocol_handler_blocking() -> anyhow::Result<String> {
    let exe = std::env::current_exe()?;
    let exe_str = exe.to_string_lossy();

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let icon_val = format!("\"{exe_str}\",0");
        let cmd_val = format!("\"{exe_str}\" \"%1\"");

        for (scheme, label) in [
            ("cloudstreamrepo", "URL:CloudStream Repository"),
            ("cs3repo", "URL:CloudStream CS3 Repository"),
        ] {
            let base = format!(r"HKCU\Software\Classes\{scheme}");
            let default_icon = format!(r"{base}\DefaultIcon");
            let open_cmd = format!(r"{base}\shell\open\command");

            let commands: [Vec<String>; 4] = [
                vec!["add".into(), base.clone(), "/ve".into(), "/d".into(), label.into(), "/f".into()],
                vec!["add".into(), base, "/v".into(), "URL Protocol".into(), "/d".into(), "".into(), "/f".into()],
                vec!["add".into(), default_icon, "/ve".into(), "/d".into(), icon_val.clone(), "/f".into()],
                vec!["add".into(), open_cmd, "/ve".into(), "/d".into(), cmd_val.clone(), "/f".into()],
            ];

            for args in &commands {
                let status = Command::new("reg")
                    .args(args)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()?;
                if !status.success() {
                    anyhow::bail!("reg.exe exited with status {status} for {scheme}://");
                }
            }
        }

        Ok(format!(
            "Registered cloudstreamrepo:// and cs3repo:// Windows protocol handlers for {exe_str}"
        ))
    }

    #[cfg(target_os = "linux")]
    {
        let data_home = dirs::data_local_dir().ok_or_else(|| {
            anyhow::anyhow!("Could not resolve ~/.local/share directory for desktop entry")
        })?;
        let apps_dir = data_home.join("applications");
        std::fs::create_dir_all(&apps_dir)?;
        let desktop_path = apps_dir.join("cloudstream-desktop.desktop");

        let desktop_contents = format!(
            "[Desktop Entry]\n\
             Name=CloudStream Desktop\n\
             Exec=\"{exe_str}\" %u\n\
             Type=Application\n\
             Terminal=false\n\
             MimeType=x-scheme-handler/cloudstreamrepo;x-scheme-handler/cs3repo;\n\
             NoDisplay=true\n"
        );
        std::fs::write(&desktop_path, desktop_contents)?;

        for mime in ["x-scheme-handler/cloudstreamrepo", "x-scheme-handler/cs3repo"] {
            let status = Command::new("xdg-mime")
                .args(["default", "cloudstream-desktop.desktop", mime])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()?;
            if !status.success() {
                anyhow::bail!("xdg-mime exited with status {status} for {mime}");
            }
        }

        Ok(format!(
            "Registered cloudstreamrepo:// and cs3repo:// Linux protocol handlers at {}",
            desktop_path.display()
        ))
    }

    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = exe_str;
        anyhow::bail!("Protocol handler registration is supported on Windows and Linux only")
    }
}
