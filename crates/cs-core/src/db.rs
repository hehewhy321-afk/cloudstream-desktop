use crate::models::{
    AppSettings, BackupBundle, CollectionEntry, CustomCollection, DownloadTask, InstalledPlugin,
    LibraryItem, RepositoryConfig, SyncMergeReport, UserProfile, WatchProgress,
};
pub use crate::paths::{clear_dex_cache, compute_storage_stats};
use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).with_context(|| {
                    format!("Failed to create parent directory for DB: {}", parent.display())
                })?;
            }
        }

        let conn = Connection::open(path)
            .with_context(|| format!("Failed to open SQLite database at {}", path.display()))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            ",
        )?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.migrate()?;
        Ok(db)
    }

    /// Open an in-memory SQLite database (useful for tests).
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;

        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS repos (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                url TEXT NOT NULL UNIQUE,
                description TEXT,
                icon_url TEXT,
                plugin_lists_json TEXT NOT NULL DEFAULT '[]',
                enabled INTEGER NOT NULL DEFAULT 1,
                added_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS installed_plugins (
                internal_name TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                repo_url TEXT,
                version INTEGER NOT NULL,
                file_path TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                icon_url TEXT,
                description TEXT,
                authors_json TEXT NOT NULL DEFAULT '[]',
                tv_types_json TEXT NOT NULL DEFAULT '[]',
                language TEXT,
                installed_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS library (
                id TEXT PRIMARY KEY,
                api_name TEXT NOT NULL,
                url TEXT NOT NULL,
                name TEXT NOT NULL,
                poster_url TEXT,
                tv_type TEXT,
                status TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watch_history (
                id TEXT PRIMARY KEY,
                api_name TEXT NOT NULL,
                media_url TEXT NOT NULL,
                episode_data TEXT NOT NULL,
                title TEXT NOT NULL,
                episode_name TEXT,
                season INTEGER,
                episode INTEGER,
                poster_url TEXT,
                position_secs REAL NOT NULL,
                duration_secs REAL NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS downloads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                episode_name TEXT,
                url TEXT NOT NULL,
                output_path TEXT NOT NULL,
                status TEXT NOT NULL,
                bytes_downloaded INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER,
                percent REAL NOT NULL DEFAULT 0.0,
                error TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                avatar_color TEXT NOT NULL DEFAULT '#F5B82E',
                avatar_emoji TEXT NOT NULL DEFAULT '🎬',
                is_kids INTEGER NOT NULL DEFAULT 0,
                pin TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS collections (
                id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL,
                description TEXT,
                emoji TEXT NOT NULL DEFAULT '📁',
                items_json TEXT NOT NULL DEFAULT '[]',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )
        .context("Failed to run SQLite migrations")?;

        conn.execute(
            "INSERT OR IGNORE INTO profiles (id, name, avatar_color, avatar_emoji, is_kids, pin, created_at)
             VALUES ('default', 'Main', '#F5B82E', '🎬', 0, NULL, ?1)",
            params![chrono::Utc::now().timestamp()],
        )?;

        ensure_column_exists(
            &conn,
            "library",
            "profile_id",
            "TEXT NOT NULL DEFAULT 'default'",
        )?;
        ensure_column_exists(
            &conn,
            "watch_history",
            "profile_id",
            "TEXT NOT NULL DEFAULT 'default'",
        )?;

        Ok(())
    }

    // --- Repositories ---

    pub fn list_repos(&self) -> Result<Vec<RepositoryConfig>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, url, description, icon_url, plugin_lists_json, enabled, added_at
             FROM repos ORDER BY added_at DESC, name ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let plugin_lists_json: String = row.get(5)?;
            let plugin_lists: Vec<String> =
                serde_json::from_str(&plugin_lists_json).unwrap_or_default();
            let enabled_int: i64 = row.get(6)?;
            Ok(RepositoryConfig {
                id: row.get(0)?,
                name: row.get(1)?,
                url: row.get(2)?,
                description: row.get(3)?,
                icon_url: row.get(4)?,
                plugin_lists,
                enabled: enabled_int != 0,
                added_at: row.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_repo(&self, repo: &RepositoryConfig) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let plugin_lists_json = serde_json::to_string(&repo.plugin_lists)?;
        conn.execute(
            "INSERT INTO repos (id, name, url, description, icon_url, plugin_lists_json, enabled, added_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(url) DO UPDATE SET
                id = excluded.id,
                name = excluded.name,
                description = excluded.description,
                icon_url = excluded.icon_url,
                plugin_lists_json = excluded.plugin_lists_json,
                enabled = excluded.enabled,
                added_at = excluded.added_at",
            params![
                repo.id,
                repo.name,
                repo.url,
                repo.description,
                repo.icon_url,
                plugin_lists_json,
                if repo.enabled { 1 } else { 0 },
                repo.added_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_repo(&self, id: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM repos WHERE id = ?1 OR url = ?1", params![id])?;
        Ok(())
    }

    // --- Installed Plugins ---

    pub fn list_installed_plugins(&self) -> Result<Vec<InstalledPlugin>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT internal_name, name, repo_url, version, file_path, sha256, enabled,
                    icon_url, description, authors_json, tv_types_json, language, installed_at
             FROM installed_plugins ORDER BY name ASC",
        )?;
        let rows = stmt.query_map([], map_installed_plugin_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_installed_plugin(&self, internal_name: &str) -> Result<Option<InstalledPlugin>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.query_row(
            "SELECT internal_name, name, repo_url, version, file_path, sha256, enabled,
                    icon_url, description, authors_json, tv_types_json, language, installed_at
             FROM installed_plugins WHERE internal_name = ?1",
            params![internal_name],
            map_installed_plugin_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_installed_plugin(&self, plugin: &InstalledPlugin) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let authors_json = serde_json::to_string(&plugin.authors)?;
        let tv_types_json = serde_json::to_string(&plugin.tv_types)?;
        conn.execute(
            "INSERT INTO installed_plugins (
                internal_name, name, repo_url, version, file_path, sha256, enabled,
                icon_url, description, authors_json, tv_types_json, language, installed_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(internal_name) DO UPDATE SET
                name = excluded.name,
                repo_url = excluded.repo_url,
                version = excluded.version,
                file_path = excluded.file_path,
                sha256 = excluded.sha256,
                enabled = excluded.enabled,
                icon_url = excluded.icon_url,
                description = excluded.description,
                authors_json = excluded.authors_json,
                tv_types_json = excluded.tv_types_json,
                language = excluded.language,
                installed_at = excluded.installed_at",
            params![
                plugin.internal_name,
                plugin.name,
                plugin.repo_url,
                plugin.version,
                plugin.file_path,
                plugin.sha256,
                if plugin.enabled { 1 } else { 0 },
                plugin.icon_url,
                plugin.description,
                authors_json,
                tv_types_json,
                plugin.language,
                plugin.installed_at,
            ],
        )?;
        Ok(())
    }

    pub fn set_plugin_enabled(
        &self,
        internal_name: &str,
        enabled: bool,
    ) -> Result<InstalledPlugin> {
        {
            let conn = self
                .conn
                .lock()
                .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
            let changed = conn.execute(
                "UPDATE installed_plugins SET enabled = ?1 WHERE internal_name = ?2",
                params![if enabled { 1 } else { 0 }, internal_name],
            )?;
            if changed == 0 {
                return Err(anyhow!("Plugin '{internal_name}' not found"));
            }
        }
        self.get_installed_plugin(internal_name)?
            .ok_or_else(|| anyhow!("Plugin '{internal_name}' disappeared after update"))
    }

    pub fn delete_installed_plugin(&self, internal_name: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "DELETE FROM installed_plugins WHERE internal_name = ?1",
            params![internal_name],
        )?;
        Ok(())
    }

    // --- Library ---

    pub fn list_library(&self) -> Result<Vec<LibraryItem>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, api_name, url, name, poster_url, tv_type, status, updated_at, profile_id
             FROM library ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_library_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_library_for_profile(&self, profile_id: &str) -> Result<Vec<LibraryItem>> {
        let pid = normalize_profile_id(profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, api_name, url, name, poster_url, tv_type, status, updated_at, profile_id
             FROM library WHERE profile_id = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![pid], map_library_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_library_item(&self, item: &LibraryItem) -> Result<()> {
        let pid = normalize_profile_id(&item.profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "INSERT INTO library (id, api_name, url, name, poster_url, tv_type, status, updated_at, profile_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                api_name = excluded.api_name,
                url = excluded.url,
                name = excluded.name,
                poster_url = excluded.poster_url,
                tv_type = excluded.tv_type,
                status = excluded.status,
                updated_at = excluded.updated_at,
                profile_id = excluded.profile_id",
            params![
                item.id,
                item.api_name,
                item.url,
                item.name,
                item.poster_url,
                item.tv_type,
                item.status,
                item.updated_at,
                pid,
            ],
        )?;
        Ok(())
    }

    pub fn delete_library_item(&self, id: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM library WHERE id = ?1", params![id])?;
        Ok(())
    }

    // --- Watch History ---

    pub fn list_watch_history(&self) -> Result<Vec<WatchProgress>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, api_name, media_url, episode_data, title, episode_name,
                    season, episode, poster_url, position_secs, duration_secs, updated_at, profile_id
             FROM watch_history ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], map_watch_history_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_watch_history_for_profile(&self, profile_id: &str) -> Result<Vec<WatchProgress>> {
        let pid = normalize_profile_id(profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, api_name, media_url, episode_data, title, episode_name,
                    season, episode, poster_url, position_secs, duration_secs, updated_at, profile_id
             FROM watch_history WHERE profile_id = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![pid], map_watch_history_row)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_watch_progress(&self, progress: &WatchProgress) -> Result<()> {
        let pid = normalize_profile_id(&progress.profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "INSERT INTO watch_history (
                id, api_name, media_url, episode_data, title, episode_name,
                season, episode, poster_url, position_secs, duration_secs, updated_at, profile_id
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
                api_name = excluded.api_name,
                media_url = excluded.media_url,
                episode_data = excluded.episode_data,
                title = excluded.title,
                episode_name = excluded.episode_name,
                season = excluded.season,
                episode = excluded.episode,
                poster_url = excluded.poster_url,
                position_secs = excluded.position_secs,
                duration_secs = excluded.duration_secs,
                updated_at = excluded.updated_at,
                profile_id = excluded.profile_id",
            params![
                progress.id,
                progress.api_name,
                progress.media_url,
                progress.episode_data,
                progress.title,
                progress.episode_name,
                progress.season,
                progress.episode,
                progress.poster_url,
                progress.position_secs,
                progress.duration_secs,
                progress.updated_at,
                pid,
            ],
        )?;
        Ok(())
    }

    pub fn clear_watch_history(&self) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM watch_history", [])?;
        Ok(())
    }

    pub fn clear_watch_history_for_profile(&self, profile_id: &str) -> Result<()> {
        let pid = normalize_profile_id(profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "DELETE FROM watch_history WHERE profile_id = ?1",
            params![pid],
        )?;
        Ok(())
    }

    // --- Profiles ---

    pub fn list_profiles(&self) -> Result<Vec<UserProfile>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, avatar_color, avatar_emoji, is_kids, pin, created_at
             FROM profiles ORDER BY CASE WHEN id = 'default' THEN 0 ELSE 1 END, created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let is_kids_int: i64 = row.get(4)?;
            Ok(UserProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                avatar_color: row.get(2)?,
                avatar_emoji: row.get(3)?,
                is_kids: is_kids_int != 0,
                pin: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_profile(&self, profile: &UserProfile) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let id = profile.id.trim();
        if id.is_empty() {
            return Err(anyhow!("Profile ID cannot be empty"));
        }
        conn.execute(
            "INSERT INTO profiles (id, name, avatar_color, avatar_emoji, is_kids, pin, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                avatar_color = excluded.avatar_color,
                avatar_emoji = excluded.avatar_emoji,
                is_kids = excluded.is_kids,
                pin = excluded.pin",
            params![
                id,
                profile.name.trim(),
                profile.avatar_color.trim(),
                profile.avatar_emoji.trim(),
                if profile.is_kids { 1 } else { 0 },
                profile.pin.as_deref().filter(|p| !p.trim().is_empty()),
                profile.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_profile(&self, id: &str) -> Result<()> {
        let trimmed = id.trim();
        if trimmed == "default" {
            return Err(anyhow!("The default profile cannot be deleted"));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM library WHERE profile_id = ?1", params![trimmed])?;
        conn.execute(
            "DELETE FROM watch_history WHERE profile_id = ?1",
            params![trimmed],
        )?;
        conn.execute(
            "DELETE FROM collections WHERE profile_id = ?1",
            params![trimmed],
        )?;
        conn.execute("DELETE FROM profiles WHERE id = ?1", params![trimmed])?;
        Ok(())
    }

    // --- Custom Collections ---

    pub fn list_collections(&self, profile_id: &str) -> Result<Vec<CustomCollection>> {
        let pid = normalize_profile_id(profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, profile_id, name, description, emoji, items_json, created_at, updated_at
             FROM collections WHERE profile_id = ?1 ORDER BY updated_at DESC, name ASC",
        )?;
        let rows = stmt.query_map(params![pid], |row| {
            let items_json: String = row.get(5)?;
            let items: Vec<CollectionEntry> =
                serde_json::from_str(&items_json).unwrap_or_default();
            Ok(CustomCollection {
                id: row.get(0)?,
                profile_id: row.get(1)?,
                name: row.get(2)?,
                description: row.get(3)?,
                emoji: row.get(4)?,
                items,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_collection(&self, col: &CustomCollection) -> Result<()> {
        let pid = normalize_profile_id(&col.profile_id);
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let items_json = serde_json::to_string(&col.items)?;
        conn.execute(
            "INSERT INTO collections (id, profile_id, name, description, emoji, items_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                profile_id = excluded.profile_id,
                name = excluded.name,
                description = excluded.description,
                emoji = excluded.emoji,
                items_json = excluded.items_json,
                updated_at = excluded.updated_at",
            params![
                col.id,
                pid,
                col.name.trim(),
                col.description.as_deref(),
                col.emoji.trim(),
                items_json,
                col.created_at,
                col.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_collection(&self, id: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_all_collections(&self) -> Result<Vec<CustomCollection>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, profile_id, name, description, emoji, items_json, created_at, updated_at
             FROM collections ORDER BY updated_at DESC, name ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            let items_json: String = row.get(5)?;
            let items: Vec<CollectionEntry> =
                serde_json::from_str(&items_json).unwrap_or_default();
            Ok(CustomCollection {
                id: row.get(0)?,
                profile_id: row.get(1)?,
                name: row.get(2)?,
                description: row.get(3)?,
                emoji: row.get(4)?,
                items,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    /// Removes completed offline downloads matching watched title keys or oldest entries
    /// exceeding `max_bytes` (when `max_bytes > 0`). Returns count of deleted tasks.
    pub fn prune_offline_downloads(
        &self,
        max_bytes: u64,
        delete_completed_titles: &[String],
    ) -> Result<usize> {
        let mut tasks = self.list_downloads()?;
        tasks.sort_by_key(|t| t.created_at);
        let watched_keys: Vec<String> = delete_completed_titles
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();

        let mut removed = 0usize;
        let mut remaining_completed: Vec<(DownloadTask, u64)> = Vec::new();
        let mut total_bytes = 0u64;

        for task in tasks {
            if task.status != "completed" {
                continue;
            }
            let file_path = Path::new(&task.output_path);
            let file_size = std::fs::metadata(file_path)
                .map(|m| m.len())
                .unwrap_or(task.bytes_downloaded);

            let title_lc = task.title.to_ascii_lowercase();
            let ep_lc = task
                .episode_name
                .as_deref()
                .unwrap_or_default()
                .to_ascii_lowercase();
            let should_delete_watched = !watched_keys.is_empty()
                && watched_keys.iter().any(|key| {
                    key == &title_lc
                        || (!ep_lc.is_empty() && key == &format!("{title_lc}::{ep_lc}"))
                });

            if should_delete_watched {
                if file_path.is_file() {
                    let _ = std::fs::remove_file(file_path);
                }
                let _ = self.delete_download(&task.id);
                removed += 1;
            } else {
                total_bytes = total_bytes.saturating_add(file_size);
                remaining_completed.push((task, file_size));
            }
        }

        if max_bytes > 0 && total_bytes > max_bytes {
            for (task, file_size) in remaining_completed {
                if total_bytes <= max_bytes {
                    break;
                }
                let file_path = Path::new(&task.output_path);
                if file_path.is_file() {
                    let _ = std::fs::remove_file(file_path);
                }
                let _ = self.delete_download(&task.id);
                total_bytes = total_bytes.saturating_sub(file_size);
                removed += 1;
            }
        }

        Ok(removed)
    }

    // --- Downloads ---

    pub fn list_downloads(&self) -> Result<Vec<DownloadTask>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let mut stmt = conn.prepare(
            "SELECT id, title, episode_name, url, output_path, status,
                    bytes_downloaded, total_bytes, percent, error, created_at
             FROM downloads ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let bytes_downloaded: i64 = row.get(6)?;
            let total_bytes: Option<i64> = row.get(7)?;
            Ok(DownloadTask {
                id: row.get(0)?,
                title: row.get(1)?,
                episode_name: row.get(2)?,
                url: row.get(3)?,
                output_path: row.get(4)?,
                status: row.get(5)?,
                bytes_downloaded: bytes_downloaded.max(0) as u64,
                total_bytes: total_bytes.map(|v| v.max(0) as u64),
                percent: row.get(8)?,
                error: row.get(9)?,
                created_at: row.get(10)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_download(&self, task: &DownloadTask) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "INSERT INTO downloads (
                id, title, episode_name, url, output_path, status,
                bytes_downloaded, total_bytes, percent, error, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                episode_name = excluded.episode_name,
                url = excluded.url,
                output_path = excluded.output_path,
                status = excluded.status,
                bytes_downloaded = excluded.bytes_downloaded,
                total_bytes = excluded.total_bytes,
                percent = excluded.percent,
                error = excluded.error,
                created_at = excluded.created_at",
            params![
                task.id,
                task.title,
                task.episode_name,
                task.url,
                task.output_path,
                task.status,
                task.bytes_downloaded as i64,
                task.total_bytes.map(|v| v as i64),
                task.percent,
                task.error,
                task.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_download(&self, id: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute("DELETE FROM downloads WHERE id = ?1", params![id])?;
        Ok(())
    }

    // --- Settings ---

    pub fn get_settings(&self) -> Result<AppSettings> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let raw: Option<String> = conn
            .query_row("SELECT json FROM settings WHERE id = 1", [], |row| row.get(0))
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        let json = serde_json::to_string(settings)?;
        conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET json = excluded.json",
            params![json],
        )?;
        Ok(())
    }

    // --- Metadata ---

    pub fn get_meta(&self, key: &str) -> Result<Option<String>> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| anyhow!("DB lock poisoned: {e}"))?;
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // --- Backup & Restore ---

    pub fn export_backup(&self) -> Result<BackupBundle> {
        Ok(BackupBundle {
            version: 2,
            exported_at: chrono::Utc::now().timestamp(),
            repos: self.list_repos()?,
            installed_plugins: self.list_installed_plugins()?,
            library: self.list_library()?,
            watch_history: self.list_watch_history()?,
            settings: self.get_settings()?,
            profiles: self.list_profiles()?,
            collections: self.list_all_collections()?,
        })
    }

    pub fn import_backup(&self, bundle: &BackupBundle) -> Result<()> {
        for profile in &bundle.profiles {
            self.upsert_profile(profile)?;
        }
        for repo in &bundle.repos {
            self.upsert_repo(repo)?;
        }
        for item in &bundle.library {
            self.upsert_library_item(item)?;
        }
        for wp in &bundle.watch_history {
            self.upsert_watch_progress(wp)?;
        }
        for col in &bundle.collections {
            self.upsert_collection(col)?;
        }
        self.save_settings(&bundle.settings)?;
        Ok(())
    }

    /// Conflict-free latest-`updated_at`-wins merge for zero-account folder & LAN sync.
    /// Never deletes local profiles, repos, library items, history, or collections.
    pub fn merge_sync_bundle(&self, bundle: &BackupBundle) -> Result<SyncMergeReport> {
        use std::collections::HashMap;

        let mut report = SyncMergeReport {
            synced_at: chrono::Utc::now().timestamp(),
            ..Default::default()
        };

        let existing_profiles: HashMap<String, UserProfile> = self
            .list_profiles()?
            .into_iter()
            .map(|p| (p.id.clone(), p))
            .collect();
        for profile in &bundle.profiles {
            if profile.id.trim().is_empty() {
                continue;
            }
            if !existing_profiles.contains_key(&profile.id) {
                self.upsert_profile(profile)?;
                report.profiles_merged += 1;
            }
        }

        let existing_repos: HashMap<String, RepositoryConfig> = self
            .list_repos()?
            .into_iter()
            .map(|r| (r.url.clone(), r))
            .collect();
        for repo in &bundle.repos {
            if repo.url.trim().is_empty() {
                continue;
            }
            if !existing_repos.contains_key(&repo.url) {
                self.upsert_repo(repo)?;
                report.repos_merged += 1;
            }
        }

        let existing_library: HashMap<String, i64> = self
            .list_library()?
            .into_iter()
            .map(|item| (item.id, item.updated_at))
            .collect();
        for item in &bundle.library {
            match existing_library.get(&item.id) {
                None => {
                    self.upsert_library_item(item)?;
                    report.library_merged += 1;
                }
                Some(&local_ts) if item.updated_at > local_ts => {
                    self.upsert_library_item(item)?;
                    report.library_merged += 1;
                }
                _ => {}
            }
        }

        let existing_history: HashMap<String, i64> = self
            .list_watch_history()?
            .into_iter()
            .map(|wp| (wp.id, wp.updated_at))
            .collect();
        for wp in &bundle.watch_history {
            match existing_history.get(&wp.id) {
                None => {
                    self.upsert_watch_progress(wp)?;
                    report.history_merged += 1;
                }
                Some(&local_ts) if wp.updated_at > local_ts => {
                    self.upsert_watch_progress(wp)?;
                    report.history_merged += 1;
                }
                _ => {}
            }
        }

        let existing_collections: HashMap<String, i64> = self
            .list_all_collections()?
            .into_iter()
            .map(|c| (c.id, c.updated_at))
            .collect();
        for col in &bundle.collections {
            match existing_collections.get(&col.id) {
                None => {
                    self.upsert_collection(col)?;
                    report.collections_merged += 1;
                }
                Some(&local_ts) if col.updated_at > local_ts => {
                    self.upsert_collection(col)?;
                    report.collections_merged += 1;
                }
                _ => {}
            }
        }

        Ok(report)
    }
}

fn normalize_profile_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "default"
    } else {
        trimmed
    }
}

fn ensure_column_exists(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !cols.iter().any(|c| c.eq_ignore_ascii_case(column)) {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
            [],
        )?;
    }
    Ok(())
}

fn map_library_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryItem> {
    Ok(LibraryItem {
        id: row.get(0)?,
        api_name: row.get(1)?,
        url: row.get(2)?,
        name: row.get(3)?,
        poster_url: row.get(4)?,
        tv_type: row.get(5)?,
        status: row.get(6)?,
        updated_at: row.get(7)?,
        profile_id: row.get(8)?,
    })
}

fn map_watch_history_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WatchProgress> {
    Ok(WatchProgress {
        id: row.get(0)?,
        api_name: row.get(1)?,
        media_url: row.get(2)?,
        episode_data: row.get(3)?,
        title: row.get(4)?,
        episode_name: row.get(5)?,
        season: row.get(6)?,
        episode: row.get(7)?,
        poster_url: row.get(8)?,
        position_secs: row.get(9)?,
        duration_secs: row.get(10)?,
        updated_at: row.get(11)?,
        profile_id: row.get(12)?,
    })
}

fn map_installed_plugin_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<InstalledPlugin> {
    let authors_json: String = row.get(9)?;
    let tv_types_json: String = row.get(10)?;
    let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
    let tv_types: Vec<String> = serde_json::from_str(&tv_types_json).unwrap_or_default();
    let enabled_int: i64 = row.get(6)?;
    Ok(InstalledPlugin {
        internal_name: row.get(0)?,
        name: row.get(1)?,
        repo_url: row.get(2)?,
        version: row.get(3)?,
        file_path: row.get(4)?,
        sha256: row.get(5)?,
        enabled: enabled_int != 0,
        icon_url: row.get(7)?,
        description: row.get(8)?,
        authors,
        tv_types,
        language: row.get(11)?,
        installed_at: row.get(12)?,
    })
}
