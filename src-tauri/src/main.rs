#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(all(not(debug_assertions), not(feature = "custom-protocol")))]
compile_error!("Release builds must enable --features custom-protocol so the UI is embedded.");

mod commands;
mod metadata;
mod native_player;
mod player;
mod presence;
mod runtime_extract;
mod shaders;
mod state;
mod updater;

use state::AppState;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tracing::error;
use tracing_subscriber::EnvFilter;

fn extract_deep_link_from_iter<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().skip(1).find_map(|arg| {
        let trimmed = arg.as_ref().trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("cloudstreamrepo://") || lower.starts_with("cs3repo://") {
            let normalized = cs_core::repo::normalize_repo_url(trimmed);
            if !normalized.is_empty() {
                return Some(normalized);
            }
        }
        None
    })
}

fn extract_deep_link_from_args() -> Option<String> {
    extract_deep_link_from_iter(std::env::args())
}

fn main() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,cs_core=info,cs_proxy=info,cs_bridge=info"));

    tracing_subscriber::fmt().with_env_filter(filter).init();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(url) = extract_deep_link_from_iter(&args) {
                if let Some(state) = app.try_state::<AppState>() {
                    state.handle_deep_link(url);
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            if let (Some(window), Some(icon)) = (
                app.get_webview_window("main"),
                app.default_window_icon().cloned(),
            ) {
                let _ = window.set_icon(icon);
            }
            let handle = app.handle().clone();
            let initial_deep_link = extract_deep_link_from_args();
            let state = tauri::async_runtime::block_on(AppState::initialize(
                &handle,
                initial_deep_link,
            ))
            .map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            app.manage(state);

            let startup_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(state) = startup_handle.try_state::<AppState>() {
                    state.run_startup_tasks().await;
                }
            });

            // Build system tray icon for quick restore & playback toggle
            if let (Ok(show_item), Ok(toggle_item), Ok(quit_item)) = (
                MenuItemBuilder::with_id("show", "Show CloudStream").build(app),
                MenuItemBuilder::with_id("toggle_play", "Play / Pause").build(app),
                MenuItemBuilder::with_id("quit", "Quit").build(app),
            ) {
                if let Ok(menu) = MenuBuilder::new(app)
                    .items(&[&show_item, &toggle_item, &quit_item])
                    .build()
                {
                    let mut tray_builder = TrayIconBuilder::new()
                        .menu(&menu)
                        .tooltip("CloudStream Desktop")
                        .on_menu_event(|app_handle, event| match event.id().as_ref() {
                            "show" => {
                                if let Some(win) = app_handle.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                            "toggle_play" => {
                                let _ = app_handle.emit_to("main", "tray-toggle-playback", ());
                            }
                            "quit" => {
                                if let Some(st) = app_handle.try_state::<AppState>() {
                                    st.quitting
                                        .store(true, std::sync::atomic::Ordering::SeqCst);
                                }
                                app_handle.exit(0);
                            }
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } = event
                            {
                                let app_handle = tray.app_handle();
                                if let Some(win) = app_handle.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                        });
                    if let Some(icon) = app.default_window_icon().cloned() {
                        tray_builder = tray_builder.icon(icon);
                    }
                    let _ = tray_builder.build(app);
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app_handle = window.app_handle();
                if let Some(state) = app_handle.try_state::<AppState>() {
                    let is_quitting = state.quitting.load(std::sync::atomic::Ordering::SeqCst);
                    let minimize = state
                        .db
                        .get_settings()
                        .map(|s| s.minimize_to_tray)
                        .unwrap_or(false);
                    if !is_quitting && minimize {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_boot_state,
            commands::get_runtime_status,
            commands::restart_runtime,
            commands::get_runtime_logs,
            commands::list_repos,
            commands::add_repo,
            commands::remove_repo,
            commands::fetch_repo_plugins,
            commands::preview_repo,
            commands::fetch_suggested_repos,
            commands::list_installed_plugins,
            commands::install_plugin,
            commands::import_local_cs3,
            commands::toggle_plugin,
            commands::uninstall_plugin,
            commands::check_plugin_updates,
            commands::get_plugin_settings,
            commands::save_plugin_settings,
            commands::list_providers,
            commands::refresh_providers,
            commands::get_home_page,
            commands::search_provider,
            commands::search_all_providers,
            commands::get_media_details,
            commands::get_stream_links,
            commands::find_cross_provider_sources,
            commands::check_providers_health,
            commands::get_airing_calendar,
            commands::native_player_set_shader,
            commands::native_player_screenshot,
            commands::sync_with_folder,
            commands::start_lan_sync_host,
            commands::stop_lan_sync_host,
            commands::apply_lan_sync_incoming,
            commands::sync_with_lan_peer,
            commands::create_stream_session,
            commands::get_cast_stream_url,
            commands::start_watch_together_host,
            commands::probe_stream_tracks,
            commands::create_subtitle_url,
            commands::get_proxy_base_url,
            commands::create_image_proxy_url,
            commands::detect_external_players,
            commands::launch_external_player,
            commands::native_player_available,
            commands::native_player_open,
            commands::native_player_command,
            commands::native_player_close,
            commands::release_player_memory,
            commands::set_window_fullscreen,
            commands::is_window_fullscreen,
            commands::set_window_popup_mode,
            commands::start_window_drag,
            commands::enrich_media_metadata,
            commands::get_actor_bio,
            commands::get_skip_segments,
            commands::list_library,
            commands::upsert_library_item,
            commands::remove_library_item,
            commands::list_watch_history,
            commands::save_watch_progress,
            commands::clear_watch_history,
            commands::list_profiles,
            commands::save_profile,
            commands::delete_profile,
            commands::switch_profile,
            commands::list_collections,
            commands::save_collection,
            commands::delete_collection,
            commands::get_unified_home_catalog,
            commands::get_smart_recommendations,
            commands::update_discord_presence,
            commands::clear_discord_presence,
            commands::cleanup_offline_downloads,
            commands::list_downloads,
            commands::start_download,
            commands::cancel_download,
            commands::delete_download,
            commands::open_downloads_folder,
            commands::get_settings,
            commands::save_settings,
            commands::get_storage_stats,
            commands::clear_dex_cache,
            commands::export_backup,
            commands::import_backup,
            commands::register_protocol_handler,
            commands::take_pending_deep_link,
            commands::get_app_version,
            commands::check_app_update,
            commands::download_and_install_update,
        ])
        .build(tauri::generate_context!())
        .unwrap_or_else(|err| {
            error!("Error while building CloudStream Desktop Tauri application: {err}");
            panic!("Failed to build Tauri application: {err}");
        });

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                tauri::async_runtime::block_on(state.shutdown());
            }
        }
    });
}
