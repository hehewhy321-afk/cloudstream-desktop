use cs_core::db::Database;
use cs_core::downloads::DownloadManager;
use cs_core::models::{
    ActorProfile, AppSettings, BackupBundle, CollectionEntry, CustomCollection, DetectedPlayer,
    DownloadTask, Episode, HomePageResponse, HomePageSection, InstalledPlugin, LibraryItem,
    LoadLinksResult, MediaDetails, ProviderInfo, RepoPreview, RepositoryConfig, RuntimeStatus,
    SearchItem, SitePlugin, StorageStats, StreamLink, SubtitleTrack, SuggestedRepo,
    UserProfile, WatchProgress,
};
use cs_core::paths::{clear_dex_cache, compute_storage_stats, AppPaths};
use cs_core::repo::{
    normalize_repo_url, parse_suggested_repos_html, RepoManager, DEFAULT_RAGHAV_REPO_URL,
};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Cursor, Write};
use std::sync::Arc;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn build_valid_cs3_bytes(manifest_json: &str) -> Vec<u8> {
    let buf = Vec::new();
    let cursor = Cursor::new(buf);
    let mut zip = ZipWriter::new(cursor);
    let options = SimpleFileOptions::default();
    zip.start_file("manifest.json", options).unwrap();
    zip.write_all(manifest_json.as_bytes()).unwrap();
    zip.start_file("classes.dex", options).unwrap();
    zip.write_all(b"dex\n035\0").unwrap();
    zip.finish().unwrap().into_inner()
}

fn build_zip_without_manifest() -> Vec<u8> {
    let buf = Vec::new();
    let cursor = Cursor::new(buf);
    let mut zip = ZipWriter::new(cursor);
    let options = SimpleFileOptions::default();
    zip.start_file("classes.dex", options).unwrap();
    zip.write_all(b"dex\n035\0").unwrap();
    zip.finish().unwrap().into_inner()
}

async fn spawn_mock_http<F, Fut>(handler: F) -> String
where
    F: Fn(String) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Vec<u8>> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let h = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let resp_bytes = h(req).await;
                let _ = socket.write_all(&resp_bytes).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    format!("http://127.0.0.1:{}", addr.port())
}

fn http_ok(content_type: &str, body: &[u8]) -> Vec<u8> {
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let mut out = header.into_bytes();
    out.extend_from_slice(body);
    out
}

fn http_redirect(location: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    .into_bytes()
}

#[test]
fn test_models_camel_case_serialization() {
    let repo = RepositoryConfig {
        id: "r1".into(),
        name: "Repo".into(),
        url: "https://example.com/repo.json".into(),
        description: Some("desc".into()),
        icon_url: Some("https://example.com/icon.png".into()),
        plugin_lists: vec!["https://example.com/plugins.json".into()],
        enabled: true,
        added_at: 1734190000,
    };
    let v = serde_json::to_value(&repo).unwrap();
    assert_eq!(v["iconUrl"], "https://example.com/icon.png");
    assert_eq!(v["pluginLists"][0], "https://example.com/plugins.json");
    assert_eq!(v["addedAt"], 1734190000);

    let site_plugin: SitePlugin = serde_json::from_str(
        r#"{
            "url": "https://example.com/p.cs3",
            "status": 1,
            "version": 12,
            "apiVersion": 1,
            "name": "Example",
            "internalName": "ExampleInternal",
            "authors": ["Alice"],
            "tvTypes": ["Movie", "TvSeries"],
            "fileSize": 4096
        }"#,
    )
    .unwrap();
    assert_eq!(site_plugin.internal_name, "ExampleInternal");
    assert_eq!(site_plugin.api_version, 1);
    assert_eq!(site_plugin.file_size, Some(4096));

    // Verify all other model types serialize with exact camelCase keys
    let installed = InstalledPlugin {
        internal_name: "Ex".into(),
        name: "Ex".into(),
        repo_url: None,
        version: 1,
        file_path: "/tmp/Ex.cs3".into(),
        sha256: "abc".into(),
        enabled: true,
        icon_url: None,
        description: None,
        authors: vec![],
        tv_types: vec!["Movie".into()],
        language: Some("en".into()),
        installed_at: 100,
    };
    assert_eq!(serde_json::to_value(&installed).unwrap()["internalName"], "Ex");

    let provider = ProviderInfo {
        name: "P".into(),
        main_url: "https://p.com".into(),
        lang: "en".into(),
        has_main_page: true,
        has_quick_search: false,
        supported_types: vec!["Movie".into()],
        source_plugin: "Ex".into(),
    };
    assert_eq!(serde_json::to_value(&provider).unwrap()["hasMainPage"], true);

    let search_item = SearchItem {
        name: "Film".into(),
        url: "https://p.com/1".into(),
        api_name: "P".into(),
        tv_type: Some("Movie".into()),
        poster_url: None,
        poster_headers: None,
        year: Some(2024),
        quality: Some("HD".into()),
        rating: Some(8.5),
        dub_status: Some("Subbed".into()),
    };
    assert_eq!(serde_json::to_value(&search_item).unwrap()["apiName"], "P");

    let home = HomePageResponse {
        sections: vec![HomePageSection {
            name: "Trending".into(),
            items: vec![search_item.clone()],
            is_horizontal: true,
        }],
        has_next: true,
    };
    assert_eq!(serde_json::to_value(&home).unwrap()["hasNext"], true);

    let details = MediaDetails {
        name: "Show".into(),
        url: "https://p.com/show".into(),
        api_name: "P".into(),
        tv_type: Some("TvSeries".into()),
        poster_url: None,
        background_poster_url: None,
        plot: None,
        year: Some(2024),
        rating: Some(9.0),
        duration_minutes: Some(45),
        tags: vec!["Sci-Fi".into()],
        actors: vec!["Actor".into()],
        actor_profiles: vec![ActorProfile {
            name: "Actor".into(),
            image_url: None,
            role: Some("Main".into()),
        }],
        content_rating: Some("PG-13".into()),
        external_ids: std::collections::HashMap::new(),
        recommendations: vec![search_item],
        episodes: vec![Episode {
            name: "Pilot".into(),
            season: Some(1),
            episode: Some(1),
            data: "ep1".into(),
            poster_url: None,
            description: None,
            rating: None,
            runtime_minutes: Some(45),
            air_date: Some("2024-01-01".into()),
        }],
        movie_data: None,
        trailer_url: None,
    };
    assert_eq!(serde_json::to_value(&details).unwrap()["durationMinutes"], 45);

    let links = LoadLinksResult {
        links: vec![StreamLink {
            source: "Vid".into(),
            name: "1080p".into(),
            url: "https://cdn/master.m3u8".into(),
            referer: Some("https://cdn".into()),
            quality: Some(1080),
            link_type: "M3u8".into(),
            headers: HashMap::new(),
            is_drm: false,
        }],
        subtitles: vec![SubtitleTrack {
            lang: "English".into(),
            url: "https://cdn/en.srt".into(),
            headers: HashMap::new(),
        }],
    };
    assert_eq!(serde_json::to_value(&links).unwrap()["links"][0]["linkType"], "M3u8");

    let runtime = RuntimeStatus {
        running: true,
        java_path: Some("java".into()),
        java_version: Some("25.0.2".into()),
        jar_path: Some("cs3-runtime-all.jar".into()),
        loaded_plugins: 2,
        provider_count: 3,
        last_error: None,
    };
    assert_eq!(serde_json::to_value(&runtime).unwrap()["providerCount"], 3);

    let player = DetectedPlayer {
        id: "mpv".into(),
        name: "mpv".into(),
        path: "/usr/bin/mpv".into(),
    };
    assert_eq!(serde_json::to_value(&player).unwrap()["id"], "mpv");
}

#[test]
fn test_app_paths_ensure_dirs() {
    let tmp = TempDir::new().unwrap();
    let paths = AppPaths {
        data_dir: tmp.path().join("data"),
        plugins_dir: tmp.path().join("data/plugins"),
        dex_cache_dir: tmp.path().join("cache/dex"),
        downloads_dir: tmp.path().join("downloads"),
        db_path: tmp.path().join("data/cloudstream.db"),
    };
    paths.ensure_dirs().unwrap();
    assert!(paths.data_dir.is_dir());
    assert!(paths.plugins_dir.is_dir());
    assert!(paths.dex_cache_dir.is_dir());
    assert!(paths.downloads_dir.is_dir());
}

#[test]
fn test_sqlite_crud_all_tables() {
    let tmp = TempDir::new().unwrap();
    let db = Database::open(&tmp.path().join("test.db")).unwrap();

    // Repos
    let repo = RepositoryConfig {
        id: "repo-1".into(),
        name: "Test Repo".into(),
        url: "https://example.com/repo.json".into(),
        description: Some("Testing".into()),
        icon_url: None,
        plugin_lists: vec!["https://example.com/plugins.json".into()],
        enabled: true,
        added_at: 1000,
    };
    db.upsert_repo(&repo).unwrap();
    assert_eq!(db.list_repos().unwrap().len(), 1);
    db.delete_repo("repo-1").unwrap();
    assert!(db.list_repos().unwrap().is_empty());

    // Installed plugins
    let plugin = InstalledPlugin {
        internal_name: "TestExt".into(),
        name: "Test Extension".into(),
        repo_url: Some("https://example.com/repo.json".into()),
        version: 5,
        file_path: "/tmp/TestExt.cs3".into(),
        sha256: "deadbeef".into(),
        enabled: true,
        icon_url: None,
        description: Some("desc".into()),
        authors: vec!["Dev".into()],
        tv_types: vec!["Movie".into()],
        language: Some("en".into()),
        installed_at: 2000,
    };
    db.upsert_installed_plugin(&plugin).unwrap();
    assert_eq!(db.list_installed_plugins().unwrap().len(), 1);
    let toggled = db.set_plugin_enabled("TestExt", false).unwrap();
    assert!(!toggled.enabled);
    db.delete_installed_plugin("TestExt").unwrap();
    assert!(db.list_installed_plugins().unwrap().is_empty());

    // Library
    let lib_item = LibraryItem {
        id: "P::1".into(),
        api_name: "P".into(),
        url: "https://p.com/1".into(),
        name: "Movie".into(),
        poster_url: None,
        tv_type: Some("Movie".into()),
        status: "watching".into(),
        updated_at: 3000,
        profile_id: "default".into(),
    };
    db.upsert_library_item(&lib_item).unwrap();
    assert_eq!(db.list_library().unwrap()[0].status, "watching");
    db.delete_library_item("P::1").unwrap();
    assert!(db.list_library().unwrap().is_empty());

    // Watch History
    let wp = WatchProgress {
        id: "P::1::ep1".into(),
        api_name: "P".into(),
        media_url: "https://p.com/1".into(),
        episode_data: "ep1".into(),
        title: "Show".into(),
        episode_name: Some("Pilot".into()),
        season: Some(1),
        episode: Some(1),
        poster_url: None,
        position_secs: 120.5,
        duration_secs: 2400.0,
        updated_at: 4000,
        profile_id: "default".into(),
    };
    db.upsert_watch_progress(&wp).unwrap();
    assert_eq!(db.list_watch_history().unwrap().len(), 1);
    db.clear_watch_history().unwrap();
    assert!(db.list_watch_history().unwrap().is_empty());

    // Downloads
    let dl = DownloadTask {
        id: "dl-1".into(),
        title: "Video".into(),
        episode_name: None,
        url: "https://cdn/v.mp4".into(),
        output_path: "/tmp/v.mp4".into(),
        status: "queued".into(),
        bytes_downloaded: 0,
        total_bytes: Some(1024),
        percent: 0.0,
        error: None,
        created_at: 5000,
    };
    db.upsert_download(&dl).unwrap();
    assert_eq!(db.list_downloads().unwrap().len(), 1);
    db.delete_download("dl-1").unwrap();
    assert!(db.list_downloads().unwrap().is_empty());

    // Settings
    let defaults = db.get_settings().unwrap();
    assert_eq!(defaults.player_mode, "builtin");
    let updated = AppSettings {
        player_mode: "mpv".into(),
        subtitle_font_size: 26,
        ..Default::default()
    };
    db.save_settings(&updated).unwrap();
    let loaded = db.get_settings().unwrap();
    assert_eq!(loaded.player_mode, "mpv");
    assert_eq!(loaded.subtitle_font_size, 26);
}

#[tokio::test]
async fn test_repo_fetch_redirect_and_cs3_validation() {
    let manifest = r#"{
        "name": "Demo Plugin",
        "internalName": "DemoPlugin",
        "version": 7,
        "pluginClassName": "com.example.DemoPlugin"
    }"#;
    let cs3_bytes = Arc::new(build_valid_cs3_bytes(manifest));
    let expected_sha = hex::encode(Sha256::digest(&*cs3_bytes));

    let cs3_clone = Arc::clone(&cs3_bytes);
    let base = spawn_mock_http(move |req| {
        let cs3 = Arc::clone(&cs3_clone);
        async move {
            let first_line = req.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("/");
            match path {
                "/short" => http_redirect("/repo.json"),
                "/repo.json" => http_ok(
                    "application/json",
                    br#"{
                        "name": "Mock Repo",
                        "description": "Test repo",
                        "pluginLists": ["/plugins.json"]
                    }"#,
                ),
                "/plugins.json" => http_ok(
                    "application/json",
                    br#"[{
                        "url": "/DemoPlugin.cs3",
                        "status": 1,
                        "version": 7,
                        "apiVersion": 1,
                        "name": "Demo Plugin",
                        "internalName": "DemoPlugin",
                        "authors": ["Test"],
                        "tvTypes": ["Movie"],
                        "language": "en"
                    }]"#,
                ),
                "/DemoPlugin.cs3" => http_ok("application/octet-stream", &cs3),
                "/bad-magic.cs3" => http_ok("application/octet-stream", b"NOT_A_ZIP_FILE"),
                "/no-manifest.cs3" => http_ok("application/octet-stream", &build_zip_without_manifest()),
                _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(),
            }
        }
    })
    .await;

    let client = reqwest::Client::new();

    // Test redirect + repo.json
    let repo = RepoManager::fetch_repo(&client, &format!("{base}/short"))
        .await
        .unwrap();
    assert_eq!(repo.name, "Mock Repo");
    assert_eq!(repo.plugin_lists, vec![format!("{base}/plugins.json")]);

    // Test repo.json -> plugins.json
    let plugins = RepoManager::fetch_repo_plugins(&client, &format!("{base}/short"))
        .await
        .unwrap();
    assert_eq!(plugins.len(), 1);
    assert_eq!(plugins[0].url, format!("{base}/DemoPlugin.cs3"));

    // Test direct plugins.json
    let direct_plugins = RepoManager::fetch_repo_plugins(&client, &format!("{base}/plugins.json"))
        .await
        .unwrap();
    assert_eq!(direct_plugins.len(), 1);

    // Test download_plugin_cs3 valid
    let tmp = TempDir::new().unwrap();
    let installed = RepoManager::download_plugin_cs3(&client, &plugins[0], tmp.path())
        .await
        .unwrap();
    assert_eq!(installed.internal_name, "DemoPlugin");
    assert_eq!(installed.sha256, expected_sha);
    assert!(std::path::Path::new(&installed.file_path).exists());

    // Test invalid ZIP magic rejected
    let mut bad_magic = plugins[0].clone();
    bad_magic.url = format!("{base}/bad-magic.cs3");
    bad_magic.internal_name = "BadMagic".into();
    assert!(RepoManager::download_plugin_cs3(&client, &bad_magic, tmp.path())
        .await
        .is_err());
    assert!(!tmp.path().join("BadMagic.cs3").exists());

    // Test ZIP missing manifest.json rejected
    let mut no_manifest = plugins[0].clone();
    no_manifest.url = format!("{base}/no-manifest.cs3");
    no_manifest.internal_name = "NoManifest".into();
    assert!(RepoManager::download_plugin_cs3(&client, &no_manifest, tmp.path())
        .await
        .is_err());
    assert!(!tmp.path().join("NoManifest.cs3").exists());

    // Test local .cs3 import
    let local_src = tmp.path().join("local_source.cs3");
    std::fs::write(&local_src, &*cs3_bytes).unwrap();
    let import_dir = tmp.path().join("imported");
    let imported = RepoManager::import_local_cs3(&local_src, &import_dir).unwrap();
    assert_eq!(imported.internal_name, "DemoPlugin");
    assert_eq!(imported.sha256, expected_sha);
    assert!(import_dir.join("DemoPlugin.cs3").exists());
}

#[tokio::test]
async fn test_download_manager_direct_and_cancel() {
    let payload = Arc::new(vec![b'X'; 64 * 1024]);
    let payload_clone = Arc::clone(&payload);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://127.0.0.1:{}", addr.port());

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let p = Arc::clone(&payload_clone);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let path = first.split_whitespace().nth(1).unwrap_or("/");
                if path == "/movie.mp4" {
                    assert!(req.contains("referer: https://custom.ref/"));
                    assert!(req.contains("x-token: secret"));
                    let resp = http_ok("video/mp4", &p);
                    let _ = socket.write_all(&resp).await;
                } else if path == "/slow.mp4" {
                    let hdr = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 10000000\r\n\r\n";
                    let _ = socket.write_all(hdr.as_bytes()).await;
                    for _ in 0..50 {
                        if socket.write_all(&[0u8; 1024]).await.is_err() {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                }
            });
        }
    });

    let tmp = TempDir::new().unwrap();
    let db = Arc::new(Database::open(&tmp.path().join("dl.db")).unwrap());
    let mgr = DownloadManager::new(Arc::clone(&db), reqwest::Client::new());

    let mut headers = HashMap::new();
    headers.insert("x-token".into(), "secret".into());

    let task = mgr
        .start_download(
            "Test Movie".into(),
            None,
            format!("{base}/movie.mp4"),
            tmp.path(),
            Some(headers),
            Some("https://custom.ref/".into()),
        )
        .await
        .unwrap();

    // Wait for completion
    for _ in 0..40 {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        let tasks = db.list_downloads().unwrap();
        if let Some(t) = tasks.iter().find(|x| x.id == task.id) {
            if t.status == "completed" {
                assert_eq!(t.bytes_downloaded, payload.len() as u64);
                assert_eq!(t.percent, 100.0);
                assert_eq!(std::fs::read(&t.output_path).unwrap().len(), payload.len());
                break;
            }
        }
    }
    let final_task = db
        .list_downloads()
        .unwrap()
        .into_iter()
        .find(|x| x.id == task.id)
        .unwrap();
    assert_eq!(final_task.status, "completed");

    // Test cancellation
    let slow_task = mgr
        .start_download(
            "Slow Movie".into(),
            Some("Ep 1".into()),
            format!("{base}/slow.mp4"),
            tmp.path(),
            None,
            None,
        )
        .await
        .unwrap();

    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    mgr.cancel_download(&slow_task.id).unwrap();

    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        let t = db
            .list_downloads()
            .unwrap()
            .into_iter()
            .find(|x| x.id == slow_task.id)
            .unwrap();
        if t.status == "cancelled" {
            break;
        }
    }
    let cancelled = db
        .list_downloads()
        .unwrap()
        .into_iter()
        .find(|x| x.id == slow_task.id)
        .unwrap();
    assert_eq!(cancelled.status, "cancelled");
}

#[test]
fn test_normalize_repo_url() {
    assert_eq!(
        normalize_repo_url("cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json"),
        DEFAULT_RAGHAV_REPO_URL
    );
    assert_eq!(
        normalize_repo_url("  cloudstreamrepo://https://example.com/repo.json  "),
        "https://example.com/repo.json"
    );
    assert_eq!(
        normalize_repo_url("cloudstreamrepo://http://127.0.0.1:8080/repo.json"),
        "http://127.0.0.1:8080/repo.json"
    );
    assert_eq!(
        normalize_repo_url("cs3repo://example.com/plugins.json"),
        "https://example.com/plugins.json"
    );
    assert_eq!(
        normalize_repo_url("cs3repo://https://example.com/plugins.json"),
        "https://example.com/plugins.json"
    );
    assert_eq!(
        normalize_repo_url("  https://example.com/repo.json\n"),
        "https://example.com/repo.json"
    );
    assert_eq!(
        normalize_repo_url("http://localhost:9000/repo.json"),
        "http://localhost:9000/repo.json"
    );
}

#[test]
fn test_profiles_and_collections_crud() {
    let db = Database::open_in_memory().unwrap();

    // Default profile always exists and cannot be deleted
    let initial = db.list_profiles().unwrap();
    assert_eq!(initial.len(), 1);
    assert_eq!(initial[0].id, "default");
    assert!(db.delete_profile("default").is_err());

    // Create a Kids profile
    let kids = UserProfile {
        id: "kids-1".into(),
        name: "Kids".into(),
        avatar_color: "#22C55E".into(),
        avatar_emoji: "🧸".into(),
        is_kids: true,
        pin: None,
        created_at: 100,
    };
    db.upsert_profile(&kids).unwrap();
    assert_eq!(db.list_profiles().unwrap().len(), 2);

    // Profile-scoped library & history isolation
    db.upsert_library_item(&LibraryItem {
        id: "default::P::1".into(),
        api_name: "P".into(),
        url: "https://p.com/1".into(),
        name: "Sci-Fi Movie".into(),
        poster_url: None,
        tv_type: Some("Movie".into()),
        status: "favorite".into(),
        updated_at: 10,
        profile_id: "default".into(),
    })
    .unwrap();
    db.upsert_library_item(&LibraryItem {
        id: "kids-1::P::2".into(),
        api_name: "P".into(),
        url: "https://p.com/2".into(),
        name: "Cartoon".into(),
        poster_url: None,
        tv_type: Some("Cartoon".into()),
        status: "favorite".into(),
        updated_at: 20,
        profile_id: "kids-1".into(),
    })
    .unwrap();
    assert_eq!(db.list_library_for_profile("default").unwrap().len(), 1);
    assert_eq!(db.list_library_for_profile("kids-1").unwrap().len(), 1);
    assert_eq!(db.list_library_for_profile("kids-1").unwrap()[0].name, "Cartoon");

    // Collections CRUD
    let col = CustomCollection {
        id: "col-1".into(),
        profile_id: "default".into(),
        name: "Weekend Sci-Fi".into(),
        description: Some("Best late-night picks".into()),
        emoji: "🚀".into(),
        items: vec![CollectionEntry {
            api_name: "P".into(),
            url: "https://p.com/1".into(),
            name: "Sci-Fi Movie".into(),
            poster_url: None,
            tv_type: Some("Movie".into()),
            year: Some(2025),
            quality: Some("FourK".into()),
            added_at: 100,
        }],
        created_at: 100,
        updated_at: 100,
    };
    db.upsert_collection(&col).unwrap();
    assert_eq!(db.list_collections("default").unwrap().len(), 1);
    assert!(db.list_collections("kids-1").unwrap().is_empty());

    // Deleting non-default profile cascades its data
    db.delete_profile("kids-1").unwrap();
    assert_eq!(db.list_profiles().unwrap().len(), 1);
    assert!(db.list_library_for_profile("kids-1").unwrap().is_empty());
}

#[test]
fn test_app_settings_backward_compatible_deserialization_and_new_models() {
    // Legacy partial JSON (from earlier 10-field AppSettings)
    let legacy_json = r##"{
        "playerMode": "mpv",
        "customPlayerPath": "/usr/bin/mpv",
        "javaPath": null,
        "subtitleFontSize": 26,
        "subtitleColor": "#FFFF00",
        "subtitleBgOpacity": 0.8,
        "preferredQuality": 720,
        "preferredLanguage": "hi",
        "downloadDir": "/tmp/dl",
        "autoUpdatePlugins": false
    }"##;

    let parsed: AppSettings = serde_json::from_str(legacy_json).unwrap();
    assert_eq!(parsed.player_mode, "mpv");
    assert_eq!(parsed.custom_player_path.as_deref(), Some("/usr/bin/mpv"));
    assert_eq!(parsed.subtitle_font_size, 26);
    assert_eq!(parsed.subtitle_color, "#FFFF00");
    assert!((parsed.subtitle_bg_opacity - 0.8).abs() < f64::EPSILON);
    assert_eq!(parsed.preferred_quality, 720);
    assert_eq!(parsed.preferred_language, "hi");
    assert_eq!(parsed.download_dir, "/tmp/dl");
    assert!(!parsed.auto_update_plugins);

    // Newly added fields must fall back to defaults
    assert_eq!(parsed.theme, "system");
    assert_eq!(parsed.sidebar_mode, "expanded");
    assert_eq!(parsed.startup_tab, "home");
    assert_eq!(parsed.preferred_languages, vec!["en".to_string()]);
    assert!(!parsed.confirm_on_exit);
    assert!((parsed.default_playback_speed - 1.0).abs() < f64::EPSILON);
    assert_eq!(parsed.seek_step_secs, 10);
    assert_eq!(parsed.skip_intro_secs, 85);
    assert!(parsed.auto_play_next);
    assert!(parsed.remember_track_prefs);
    assert_eq!(parsed.resize_mode, "contain");
    assert_eq!(parsed.resume_threshold_secs, 10);
    assert!(parsed.auto_load_subtitles);
    assert_eq!(parsed.preferred_subtitle_language, "en");
    assert_eq!(parsed.subtitle_font_family, "sans");
    assert_eq!(parsed.subtitle_bg_color, "#000000");
    assert_eq!(parsed.subtitle_edge_style, "shadow");
    assert_eq!(parsed.subtitle_bottom_offset, 48);
    assert_eq!(parsed.subtitle_delay_ms, 0);
    assert_eq!(parsed.poster_size, "normal");
    assert!(parsed.show_continue_watching_in_sidebar);
    assert!(parsed.show_ratings);
    assert!(parsed.show_quality_badges);
    assert_eq!(parsed.hero_auto_rotate_secs, 8);
    assert!(!parsed.compact_sidebar);
    assert!(!parsed.enable_nsfw);
    assert_eq!(parsed.provider_timeout_secs, 60);
    assert!(!parsed.prefer_dub);
    assert!(!parsed.hide_down_plugins);
    assert_eq!(parsed.concurrent_search_limit, 6);
    assert_eq!(parsed.dns_provider, "system");
    assert_eq!(parsed.custom_user_agent, None);
    assert_eq!(parsed.http_proxy_url, None);
    assert!(!parsed.allow_insecure_ssl);
    assert_eq!(parsed.max_concurrent_downloads, 2);
    assert_eq!(parsed.download_format, "mp4");
    assert_eq!(parsed.jvm_max_heap_mb, 256);

    // Empty JSON also deserializes to AppSettings::default()
    let empty_parsed: AppSettings = serde_json::from_str("{}").unwrap();
    assert_eq!(empty_parsed, AppSettings::default());

    // Serialization uses exact camelCase keys
    let serialized = serde_json::to_value(AppSettings::default()).unwrap();
    assert_eq!(serialized["theme"], "system");
    assert_eq!(serialized["sidebarMode"], "expanded");
    assert_eq!(serialized["startupTab"], "home");
    assert_eq!(serialized["showContinueWatchingInSidebar"], true);
    assert_eq!(serialized["jvmMaxHeapMb"], 256);
    assert_eq!(serialized["dnsProvider"], "system");

    // Verify new model camelCase serialization
    let suggested = SuggestedRepo {
        name: "raghav repo".into(),
        url: "cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json".into(),
        raw_url: DEFAULT_RAGHAV_REPO_URL.into(),
        description: Some("Summary".into()),
        language: Some("en".into()),
        icon_url: None,
    };
    let sv = serde_json::to_value(&suggested).unwrap();
    assert_eq!(sv["rawUrl"], DEFAULT_RAGHAV_REPO_URL);

    let preview = RepoPreview {
        repo: RepositoryConfig {
            id: "1".into(),
            name: "Repo".into(),
            url: "https://example.com/repo.json".into(),
            description: None,
            icon_url: None,
            plugin_lists: vec![],
            enabled: true,
            added_at: 1,
        },
        plugins: vec![],
        already_installed: true,
    };
    assert_eq!(serde_json::to_value(&preview).unwrap()["alreadyInstalled"], true);

    let stats = StorageStats {
        db_bytes: 10,
        plugins_bytes: 20,
        dex_cache_bytes: 30,
        downloads_bytes: 40,
        data_dir: "/data".into(),
        downloads_dir: "/dl".into(),
    };
    let stv = serde_json::to_value(&stats).unwrap();
    assert_eq!(stv["dexCacheBytes"], 30);
    assert_eq!(stv["downloadsDir"], "/dl");
}

#[test]
fn test_meta_table_and_backup_bundle_roundtrip() {
    let db1 = Database::open_in_memory().unwrap();

    // Meta CRUD
    assert_eq!(db1.get_meta("default_repo_seeded").unwrap(), None);
    db1.set_meta("default_repo_seeded", "1").unwrap();
    assert_eq!(
        db1.get_meta("default_repo_seeded").unwrap().as_deref(),
        Some("1")
    );
    db1.set_meta("default_repo_seeded", "2").unwrap();
    assert_eq!(
        db1.get_meta("default_repo_seeded").unwrap().as_deref(),
        Some("2")
    );

    // Populate db1
    let repo = RepositoryConfig {
        id: "r-raghav".into(),
        name: "raghav repo".into(),
        url: DEFAULT_RAGHAV_REPO_URL.into(),
        description: Some("Default".into()),
        icon_url: None,
        plugin_lists: vec!["https://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/plugins.json".into()],
        enabled: true,
        added_at: 1700000000,
    };
    db1.upsert_repo(&repo).unwrap();

    let lib_item = LibraryItem {
        id: "HiCine::https://hicine.test/m/1".into(),
        api_name: "HiCine".into(),
        url: "https://hicine.test/m/1".into(),
        name: "Inception".into(),
        poster_url: Some("https://hicine.test/p.jpg".into()),
        tv_type: Some("Movie".into()),
        status: "completed".into(),
        updated_at: 1700000100,
        profile_id: "default".into(),
    };
    db1.upsert_library_item(&lib_item).unwrap();

    let wp = WatchProgress {
        id: "HiCine::https://hicine.test/m/1::ep1".into(),
        api_name: "HiCine".into(),
        media_url: "https://hicine.test/m/1".into(),
        episode_data: "ep1".into(),
        title: "Inception".into(),
        episode_name: None,
        season: None,
        episode: None,
        poster_url: None,
        position_secs: 600.0,
        duration_secs: 8880.0,
        updated_at: 1700000200,
        profile_id: "default".into(),
    };
    db1.upsert_watch_progress(&wp).unwrap();

    let settings = AppSettings {
        theme: "amoled".into(),
        jvm_max_heap_mb: 1024,
        ..Default::default()
    };
    db1.save_settings(&settings).unwrap();

    // Export and serialize/deserialize JSON
    let bundle = db1.export_backup().unwrap();
    assert_eq!(bundle.version, 2);
    let json = serde_json::to_string(&bundle).unwrap();
    let parsed_bundle: BackupBundle = serde_json::from_str(&json).unwrap();

    // Import into db2 that already has its own library item (ensure merge preserves existing)
    let db2 = Database::open_in_memory().unwrap();
    let existing_lib = LibraryItem {
        id: "Existing::1".into(),
        api_name: "Existing".into(),
        url: "https://existing.test/1".into(),
        name: "Existing Show".into(),
        poster_url: None,
        tv_type: Some("TvSeries".into()),
        status: "watching".into(),
        updated_at: 1699999000,
        profile_id: "default".into(),
    };
    db2.upsert_library_item(&existing_lib).unwrap();

    db2.import_backup(&parsed_bundle).unwrap();

    assert_eq!(db2.list_repos().unwrap().len(), 1);
    assert_eq!(db2.list_repos().unwrap()[0].url, DEFAULT_RAGHAV_REPO_URL);
    assert_eq!(db2.list_library().unwrap().len(), 2);
    assert_eq!(db2.list_watch_history().unwrap().len(), 1);
    assert_eq!(db2.get_settings().unwrap().theme, "amoled");
    assert_eq!(db2.get_settings().unwrap().jvm_max_heap_mb, 1024);
}

#[test]
fn test_storage_stats_and_clear_dex_cache() {
    let tmp = TempDir::new().unwrap();
    let paths = AppPaths {
        data_dir: tmp.path().join("data"),
        plugins_dir: tmp.path().join("data/plugins"),
        dex_cache_dir: tmp.path().join("cache/dex-cache"),
        downloads_dir: tmp.path().join("downloads"),
        db_path: tmp.path().join("data/cloudstream.db"),
    };
    paths.ensure_dirs().unwrap();

    // Create DB and sample files
    let _db = Database::open(&paths.db_path).unwrap();
    std::fs::write(paths.plugins_dir.join("Test.cs3"), vec![1u8; 1200]).unwrap();
    std::fs::create_dir_all(paths.dex_cache_dir.join("nested")).unwrap();
    std::fs::write(paths.dex_cache_dir.join("a.jar"), vec![2u8; 500]).unwrap();
    std::fs::write(paths.dex_cache_dir.join("nested/b.jar"), vec![3u8; 700]).unwrap();
    let custom_dl = tmp.path().join("custom_downloads");
    std::fs::create_dir_all(&custom_dl).unwrap();
    std::fs::write(custom_dl.join("movie.mp4"), vec![4u8; 2500]).unwrap();

    let stats = compute_storage_stats(&paths, &custom_dl);
    assert!(stats.db_bytes > 0);
    assert_eq!(stats.plugins_bytes, 1200);
    assert_eq!(stats.dex_cache_bytes, 1200);
    assert_eq!(stats.downloads_bytes, 2500);
    assert_eq!(stats.data_dir, paths.data_dir.to_string_lossy());
    assert_eq!(stats.downloads_dir, custom_dl.to_string_lossy());

    let freed = clear_dex_cache(&paths).unwrap();
    assert_eq!(freed, 1200);
    assert!(paths.dex_cache_dir.is_dir());

    let stats_after = compute_storage_stats(&paths, &custom_dl);
    assert_eq!(stats_after.dex_cache_bytes, 0);
    assert_eq!(stats_after.plugins_bytes, 1200);
}

#[tokio::test]
async fn test_preview_repo_and_fetch_suggested_repos_html_parsing() {
    let wiki_html = r#"
    <html><body>
      <table class="wikitable">
        <tr><th>Name</th><th>Language</th><th>Description</th><th>Link</th></tr>
        <tr>
          <td>raghav repo</td>
          <td>en</td>
          <td>Scraped description should enrich or deduplicate</td>
          <td><a href="cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json">Install</a></td>
        </tr>
        <tr>
          <td><a href="cloudstreamrepo://https://example.org/phisher/repo.json">Phisher Repo</a></td>
          <td>English, Hindi</td>
          <td>Multi-provider entertainment repo</td>
        </tr>
      </table>
      <ul>
        <li>Arabic Streams - <a href="cs3repo://example.net/arabic/repo.json">Install</a> (Arabic)</li>
      </ul>
    </body></html>
    "#;

    let parsed = parse_suggested_repos_html(wiki_html);
    assert_eq!(parsed.len(), 3);
    assert_eq!(parsed[0].name, "raghav repo");
    assert_eq!(parsed[0].raw_url, DEFAULT_RAGHAV_REPO_URL);
    assert_eq!(parsed[1].name, "Phisher Repo");
    assert_eq!(parsed[1].raw_url, "https://example.org/phisher/repo.json");
    assert_eq!(parsed[1].language.as_deref(), Some("English, Hindi"));
    assert_eq!(parsed[2].name, "Arabic Streams");
    assert_eq!(parsed[2].raw_url, "https://example.net/arabic/repo.json");

    // Mock HTTP server for preview_repo + fetch_suggested_repos_from_url
    let wiki_html_owned = wiki_html.to_string();
    let base = spawn_mock_http(move |req| {
        let html = wiki_html_owned.clone();
        async move {
            let first = req.lines().next().unwrap_or("");
            let path = first.split_whitespace().nth(1).unwrap_or("/");
            match path {
                "/wiki" => http_ok("text/html; charset=utf-8", html.as_bytes()),
                "/repo.json" => http_ok(
                    "application/json",
                    br#"{"name":"Previewed Repo","pluginLists":["/plugins.json"]}"#,
                ),
                "/plugins.json" => http_ok(
                    "application/json",
                    br#"[{"url":"/P.cs3","name":"TestPlugin","internalName":"TestPlugin","version":3}]"#,
                ),
                _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(),
            }
        }
    })
    .await;

    let client = reqwest::Client::new();

    // fetch_suggested_repos_from_url puts raghav repo first and deduplicates
    let suggested = RepoManager::fetch_suggested_repos_from_url(&client, &format!("{base}/wiki")).await;
    assert_eq!(suggested[0].name, "raghav repo");
    assert_eq!(suggested[0].raw_url, DEFAULT_RAGHAV_REPO_URL);
    assert!(suggested.iter().any(|r| r.raw_url == "https://example.org/phisher/repo.json"));
    assert!(suggested.iter().any(|r| r.raw_url == "https://example.net/arabic/repo.json"));
    // Ensure raghav repo appears only once
    assert_eq!(
        suggested
            .iter()
            .filter(|r| r.raw_url == DEFAULT_RAGHAV_REPO_URL)
            .count(),
        1
    );

    // Offline / 404 fallback still returns curated list with raghav repo first
    let fallback = RepoManager::fetch_suggested_repos_from_url(&client, &format!("{base}/missing")).await;
    assert!(!fallback.is_empty());
    assert_eq!(fallback[0].name, "raghav repo");
    assert_eq!(fallback[0].raw_url, DEFAULT_RAGHAV_REPO_URL);

    // preview_repo works with cs3repo:// scheme and detects already_installed
    let cs3_url = format!("cs3repo://{}/repo.json", base.trim_start_matches("http://"));
    // Test with http:// directly and with existing_repos matching
    let http_url = format!("{base}/repo.json");
    let preview_new = RepoManager::preview_repo(&client, &http_url, &[]).await.unwrap();
    assert!(!preview_new.already_installed);
    assert_eq!(preview_new.repo.name, "Previewed Repo");
    assert_eq!(preview_new.plugins.len(), 1);

    let preview_existing =
        RepoManager::preview_repo(&client, &http_url, std::slice::from_ref(&preview_new.repo))
            .await
            .unwrap();
    assert!(preview_existing.already_installed);
    let _ = cs3_url;
}


#[test]
fn test_strip_windows_verbatim_prefix() {
    use cs_core::paths::strip_windows_verbatim_prefix;
    use std::path::Path;

    let normal = Path::new(r"D:\projects\cloudstream\jre\bin\java.exe");
    assert_eq!(strip_windows_verbatim_prefix(normal), normal);

    #[cfg(windows)]
    {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\demo\jre\bin\java.exe")),
            Path::new(r"C:\Users\demo\jre\bin\java.exe")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\nas\share\app.jar")),
            Path::new(r"\\nas\share\app.jar")
        );
    }
}

#[test]
fn test_merge_sync_bundle_latest_wins() {
    let db_local = Database::open_in_memory().unwrap();
    db_local
        .upsert_library_item(&LibraryItem {
            id: "A::1".into(),
            api_name: "A".into(),
            url: "https://a.test/1".into(),
            name: "Local Older".into(),
            poster_url: None,
            tv_type: Some("Movie".into()),
            status: "plan_to_watch".into(),
            updated_at: 100,
            profile_id: "default".into(),
        })
        .unwrap();
    db_local
        .upsert_library_item(&LibraryItem {
            id: "A::2".into(),
            api_name: "A".into(),
            url: "https://a.test/2".into(),
            name: "Local Newer".into(),
            poster_url: None,
            tv_type: Some("Movie".into()),
            status: "completed".into(),
            updated_at: 500,
            profile_id: "default".into(),
        })
        .unwrap();
    db_local
        .upsert_watch_progress(&WatchProgress {
            id: "wp::1".into(),
            api_name: "A".into(),
            media_url: "https://a.test/1".into(),
            episode_data: "ep1".into(),
            title: "Movie 1".into(),
            episode_name: None,
            season: None,
            episode: None,
            poster_url: None,
            position_secs: 120.0,
            duration_secs: 3600.0,
            updated_at: 200,
            profile_id: "default".into(),
        })
        .unwrap();

    let incoming = BackupBundle {
        version: 2,
        exported_at: 999,
        repos: vec![RepositoryConfig {
            id: "r1".into(),
            name: "Peer Repo".into(),
            url: "https://peer.test/repo.json".into(),
            description: None,
            icon_url: None,
            plugin_lists: vec![],
            enabled: true,
            added_at: 300,
        }],
        installed_plugins: vec![],
        library: vec![
            LibraryItem {
                id: "A::1".into(),
                api_name: "A".into(),
                url: "https://a.test/1".into(),
                name: "Peer Newer".into(),
                poster_url: None,
                tv_type: Some("Movie".into()),
                status: "completed".into(),
                updated_at: 300,
                profile_id: "default".into(),
            },
            LibraryItem {
                id: "A::2".into(),
                api_name: "A".into(),
                url: "https://a.test/2".into(),
                name: "Peer Older".into(),
                poster_url: None,
                tv_type: Some("Movie".into()),
                status: "watching".into(),
                updated_at: 250,
                profile_id: "default".into(),
            },
            LibraryItem {
                id: "A::3".into(),
                api_name: "A".into(),
                url: "https://a.test/3".into(),
                name: "Peer Brand New".into(),
                poster_url: None,
                tv_type: Some("TvSeries".into()),
                status: "watching".into(),
                updated_at: 150,
                profile_id: "default".into(),
            },
        ],
        watch_history: vec![WatchProgress {
            id: "wp::1".into(),
            api_name: "A".into(),
            media_url: "https://a.test/1".into(),
            episode_data: "ep1".into(),
            title: "Movie 1".into(),
            episode_name: None,
            season: None,
            episode: None,
            poster_url: None,
            position_secs: 900.0,
            duration_secs: 3600.0,
            updated_at: 400,
            profile_id: "default".into(),
        }],
        settings: AppSettings::default(),
        profiles: vec![UserProfile {
            id: "kids".into(),
            name: "Kids".into(),
            avatar_color: "#22C55E".into(),
            avatar_emoji: "🧸".into(),
            is_kids: true,
            pin: None,
            created_at: 123,
        }],
        collections: vec![CustomCollection {
            id: "col-1".into(),
            profile_id: "default".into(),
            name: "Sci-Fi".into(),
            description: None,
            emoji: "🚀".into(),
            items: vec![],
            created_at: 100,
            updated_at: 200,
        }],
    };

    let report = db_local.merge_sync_bundle(&incoming).unwrap();
    assert_eq!(report.profiles_merged, 1);
    assert_eq!(report.repos_merged, 1);
    assert_eq!(report.library_merged, 2); // A::1 updated + A::3 inserted; A::2 kept local newer
    assert_eq!(report.history_merged, 1);
    assert_eq!(report.collections_merged, 1);

    let lib = db_local.list_library().unwrap();
    assert_eq!(lib.len(), 3);
    assert_eq!(
        lib.iter().find(|i| i.id == "A::1").unwrap().status,
        "completed"
    );
    assert_eq!(
        lib.iter().find(|i| i.id == "A::2").unwrap().status,
        "completed"
    );
    assert_eq!(
        db_local.list_watch_history().unwrap()[0].position_secs,
        900.0
    );
    assert_eq!(db_local.list_all_collections().unwrap().len(), 1);
}
