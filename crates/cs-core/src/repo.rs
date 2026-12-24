use crate::models::{InstalledPlugin, RepoPreview, RepositoryConfig, SitePlugin, SuggestedRepo};
use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;
use uuid::Uuid;
use zip::ZipArchive;

pub const DEFAULT_RAGHAV_REPO_URL: &str =
    "https://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json";
pub const EXTENSIONS_WIKI_URL: &str =
    "https://cloudstream.miraheze.org/wiki/List_of_extensions";

const BROWSER_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub struct RepoManager;

/// Normalize CloudStream repository URLs (`cloudstreamrepo://...`, `cs3repo://...`, whitespace).
pub fn normalize_repo_url(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    for prefix in ["cloudstreamrepo://", "cs3repo://"] {
        if lower.starts_with(prefix) {
            let rest = trimmed[prefix.len()..].trim();
            let rest_lower = rest.to_ascii_lowercase();
            if rest_lower.starts_with("http://") || rest_lower.starts_with("https://") {
                return rest.to_string();
            }
            return format!("https://{rest}");
        }
    }
    trimmed.to_string()
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Cs3Manifest {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    internal_name: Option<String>,
    #[serde(default)]
    version: Option<i64>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    authors: Option<Vec<String>>,
    #[serde(default)]
    tv_types: Option<Vec<String>>,
    #[serde(default)]
    language: Option<String>,
    #[serde(default)]
    icon_url: Option<String>,
    #[serde(default)]
    plugin_class_name: Option<String>,
}

impl RepoManager {
    /// Fetch a repository configuration (`repo.json`) or synthesize one if `url` points directly to `plugins.json`.
    pub async fn fetch_repo(client: &reqwest::Client, url: &str) -> Result<RepositoryConfig> {
        let (repo, _, _) = fetch_repo_internal(client, url).await?;
        Ok(repo)
    }

    /// Fetch all plugins listed by a repository (`repo.json` -> `pluginLists` -> `plugins.json`, or direct `plugins.json`).
    pub async fn fetch_repo_plugins(
        client: &reqwest::Client,
        repo_url: &str,
    ) -> Result<Vec<SitePlugin>> {
        let normalized = normalize_repo_url(repo_url);
        let (repo, final_url, maybe_plugins) = fetch_repo_internal(client, &normalized).await?;
        if let Some(plugins) = maybe_plugins {
            return Ok(plugins);
        }
        fetch_plugin_lists(client, &repo.plugin_lists, &final_url, &normalized).await
    }

    /// Fetch a repository and its plugins for preview, reporting whether it is already installed.
    pub async fn preview_repo(
        client: &reqwest::Client,
        url: &str,
        existing_repos: &[RepositoryConfig],
    ) -> Result<RepoPreview> {
        let input_norm = normalize_repo_url(url);
        let (repo, final_url, maybe_plugins) = fetch_repo_internal(client, &input_norm).await?;
        let plugins = match maybe_plugins {
            Some(plugins) => plugins,
            None => {
                fetch_plugin_lists(client, &repo.plugin_lists, &final_url, &repo.url).await?
            }
        };

        let repo_norm = normalize_repo_url(&repo.url);
        let already_installed = existing_repos.iter().any(|existing| {
            let existing_norm = normalize_repo_url(&existing.url);
            existing_norm == repo_norm || existing_norm == input_norm
        });

        Ok(RepoPreview {
            repo,
            plugins,
            already_installed,
        })
    }

    /// Fetch suggested repositories from the CloudStream extensions wiki and merge with curated defaults.
    pub async fn fetch_suggested_repos(client: &reqwest::Client) -> Vec<SuggestedRepo> {
        Self::fetch_suggested_repos_from_url(client, EXTENSIONS_WIKI_URL).await
    }

    /// Fetch suggested repositories from a specific wiki/HTML URL and merge with curated defaults.
    pub async fn fetch_suggested_repos_from_url(
        client: &reqwest::Client,
        wiki_url: &str,
    ) -> Vec<SuggestedRepo> {
        let scraped = match client
            .get(wiki_url)
            .timeout(Duration::from_secs(8))
            .header(reqwest::header::USER_AGENT, BROWSER_USER_AGENT)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(html) => parse_suggested_repos_html(&html),
                Err(_) => Vec::new(),
            },
            _ => Vec::new(),
        };

        merge_suggested_repos(curated_fallback_repos(), scraped)
    }

    /// Download a `.cs3` plugin atomically, validate ZIP + `manifest.json`, compute SHA-256, and save to `plugins_dir`.
    pub async fn download_plugin_cs3(
        client: &reqwest::Client,
        plugin: &SitePlugin,
        plugins_dir: &Path,
    ) -> Result<InstalledPlugin> {
        fs::create_dir_all(plugins_dir).with_context(|| {
            format!(
                "Failed to create plugins directory: {}",
                plugins_dir.display()
            )
        })?;

        let resp = client
            .get(&plugin.url)
            .send()
            .await
            .with_context(|| format!("Failed to download plugin from {}", plugin.url))?
            .error_for_status()
            .with_context(|| format!("HTTP error downloading plugin from {}", plugin.url))?;

        let bytes = resp
            .bytes()
            .await
            .with_context(|| format!("Failed to read plugin bytes from {}", plugin.url))?;

        let tmp_path = plugins_dir.join(format!(".tmp-{}.cs3", Uuid::new_v4()));
        {
            let mut f = File::create(&tmp_path).with_context(|| {
                format!("Failed to create temporary plugin file: {}", tmp_path.display())
            })?;
            f.write_all(&bytes)?;
            f.sync_all()?;
        }

        let validation = validate_cs3_file(&tmp_path);
        let (manifest, sha256) = match validation {
            Ok(res) => res,
            Err(err) => {
                let _ = fs::remove_file(&tmp_path);
                return Err(err);
            }
        };

        let internal_name = non_empty_first(&[
            Some(plugin.internal_name.as_str()),
            manifest.internal_name.as_deref(),
            Some(plugin.name.as_str()),
            manifest.name.as_deref(),
        ])
        .unwrap_or_else(|| "plugin".to_string());

        let name = non_empty_first(&[
            Some(plugin.name.as_str()),
            manifest.name.as_deref(),
            Some(internal_name.as_str()),
        ])
        .unwrap_or_else(|| internal_name.clone());

        let dest_path = plugins_dir.join(format!("{}.cs3", sanitize_filename(&internal_name)));
        atomic_replace(&tmp_path, &dest_path)?;

        Ok(InstalledPlugin {
            internal_name,
            name,
            repo_url: plugin
                .repo_url
                .clone()
                .or_else(|| plugin.repository_url.clone()),
            version: if plugin.version != 0 {
                plugin.version
            } else {
                manifest.version.unwrap_or(1)
            },
            file_path: dest_path.to_string_lossy().to_string(),
            sha256,
            enabled: true,
            icon_url: plugin.icon_url.clone().or(manifest.icon_url),
            description: plugin.description.clone().or(manifest.description),
            authors: if !plugin.authors.is_empty() {
                plugin.authors.clone()
            } else {
                manifest.authors.unwrap_or_default()
            },
            tv_types: if !plugin.tv_types.is_empty() {
                plugin.tv_types.clone()
            } else {
                manifest.tv_types.unwrap_or_default()
            },
            language: plugin.language.clone().or(manifest.language),
            installed_at: chrono::Utc::now().timestamp(),
        })
    }

    /// Validate and import a local `.cs3` file into `plugins_dir`.
    pub fn import_local_cs3(src_path: &Path, plugins_dir: &Path) -> Result<InstalledPlugin> {
        if !src_path.exists() {
            return Err(anyhow!(
                "Local plugin file does not exist: {}",
                src_path.display()
            ));
        }

        fs::create_dir_all(plugins_dir).with_context(|| {
            format!(
                "Failed to create plugins directory: {}",
                plugins_dir.display()
            )
        })?;

        let (manifest, sha256) = validate_cs3_file(src_path)?;

        let stem = src_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("local-plugin");

        let internal_name = non_empty_first(&[
            manifest.internal_name.as_deref(),
            manifest.name.as_deref(),
            manifest
                .plugin_class_name
                .as_deref()
                .and_then(|c| c.rsplit('.').next()),
            Some(stem),
        ])
        .unwrap_or_else(|| stem.to_string());

        let name = non_empty_first(&[manifest.name.as_deref(), Some(internal_name.as_str())])
            .unwrap_or_else(|| internal_name.clone());

        let dest_path = plugins_dir.join(format!("{}.cs3", sanitize_filename(&internal_name)));

        let same_file = match (fs::canonicalize(src_path), fs::canonicalize(&dest_path)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };

        if !same_file {
            let tmp_path = plugins_dir.join(format!(".tmp-{}.cs3", Uuid::new_v4()));
            if let Err(err) = fs::copy(src_path, &tmp_path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(err).with_context(|| {
                    format!("Failed to copy {} to {}", src_path.display(), tmp_path.display())
                });
            }
            atomic_replace(&tmp_path, &dest_path)?;
        }

        Ok(InstalledPlugin {
            internal_name,
            name,
            repo_url: None,
            version: manifest.version.unwrap_or(1),
            file_path: dest_path.to_string_lossy().to_string(),
            sha256,
            enabled: true,
            icon_url: manifest.icon_url,
            description: manifest.description,
            authors: manifest.authors.unwrap_or_default(),
            tv_types: manifest.tv_types.unwrap_or_default(),
            language: manifest.language,
            installed_at: chrono::Utc::now().timestamp(),
        })
    }
}

fn normalize_plugins(plugins: &mut [SitePlugin], list_url: &Url, repo_url: &str) {
    for p in plugins.iter_mut() {
        if p.internal_name.trim().is_empty() {
            p.internal_name = p.name.clone();
        }
        if p.repo_url.is_none() {
            p.repo_url = Some(repo_url.to_string());
        }
        if !p.url.is_empty() {
            if let Ok(resolved) = list_url.join(&p.url) {
                p.url = resolved.to_string();
            }
        }
    }
}

async fn fetch_repo_internal(
    client: &reqwest::Client,
    url: &str,
) -> Result<(RepositoryConfig, Url, Option<Vec<SitePlugin>>)> {
    let normalized = normalize_repo_url(url);
    let resp = client
        .get(&normalized)
        .send()
        .await
        .with_context(|| format!("Failed to fetch repository URL: {normalized}"))?
        .error_for_status()
        .with_context(|| format!("HTTP error fetching repository URL: {normalized}"))?;

    let final_url = resp.url().clone();
    let value: serde_json::Value = resp
        .json()
        .await
        .with_context(|| format!("Invalid JSON from repository URL: {normalized}"))?;

    if value.is_array() {
        let fallback_name = final_url
            .host_str()
            .unwrap_or("Custom Repository")
            .to_string();
        let repo = RepositoryConfig {
            id: Uuid::new_v4().to_string(),
            name: fallback_name,
            url: final_url.to_string(),
            description: None,
            icon_url: None,
            plugin_lists: vec![final_url.to_string()],
            enabled: true,
            added_at: chrono::Utc::now().timestamp(),
        };
        let mut plugins: Vec<SitePlugin> = serde_json::from_value(value)
            .with_context(|| format!("Failed to parse plugins array from {normalized}"))?;
        normalize_plugins(&mut plugins, &final_url, &repo.url);
        return Ok((repo, final_url, Some(plugins)));
    }

    let mut repo: RepositoryConfig = serde_json::from_value(value)
        .with_context(|| format!("Failed to parse RepositoryConfig from {normalized}"))?;

    if repo.id.is_empty() {
        repo.id = Uuid::new_v4().to_string();
    }
    if repo.url.trim().is_empty() {
        repo.url = final_url.to_string();
    } else {
        repo.url = normalize_repo_url(&repo.url);
    }
    if repo.name.is_empty() {
        repo.name = final_url
            .host_str()
            .unwrap_or("CloudStream Repository")
            .to_string();
    }
    if repo.added_at == 0 {
        repo.added_at = chrono::Utc::now().timestamp();
    }

    let mut resolved_lists = Vec::with_capacity(repo.plugin_lists.len());
    for list_url in &repo.plugin_lists {
        if let Ok(joined) = final_url.join(list_url) {
            resolved_lists.push(joined.to_string());
        } else {
            resolved_lists.push(list_url.clone());
        }
    }
    repo.plugin_lists = resolved_lists;

    Ok((repo, final_url, None))
}

async fn fetch_plugin_lists(
    client: &reqwest::Client,
    plugin_lists: &[String],
    base_url: &Url,
    repo_url: &str,
) -> Result<Vec<SitePlugin>> {
    let mut all_plugins = Vec::new();
    for list_entry in plugin_lists {
        let list_url = base_url
            .join(list_entry)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| list_entry.clone());

        let list_resp = client
            .get(&list_url)
            .send()
            .await
            .with_context(|| format!("Failed to fetch plugin list: {list_url}"))?
            .error_for_status()
            .with_context(|| format!("HTTP error fetching plugin list: {list_url}"))?;

        let list_final_url = list_resp.url().clone();
        let mut plugins: Vec<SitePlugin> = list_resp
            .json()
            .await
            .with_context(|| format!("Failed to parse plugins JSON from {list_url}"))?;

        normalize_plugins(&mut plugins, &list_final_url, repo_url);
        all_plugins.extend(plugins);
    }
    Ok(all_plugins)
}

fn curated_fallback_repos() -> Vec<SuggestedRepo> {
    vec![
        SuggestedRepo {
            name: "raghav repo".to_string(),
            url: "cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json"
                .to_string(),
            raw_url: DEFAULT_RAGHAV_REPO_URL.to_string(),
            description: Some(
                "Multi-language movies, TV series, and anime providers".to_string(),
            ),
            language: Some("en".to_string()),
            icon_url: None,
        },
        SuggestedRepo {
            name: "CloudStream Official Extensions".to_string(),
            url: "cloudstreamrepo://raw.githubusercontent.com/recloudstream/extensions/master/repo.json"
                .to_string(),
            raw_url: "https://raw.githubusercontent.com/recloudstream/extensions/master/repo.json"
                .to_string(),
            description: Some("Official CloudStream reference extensions".to_string()),
            language: Some("Multi".to_string()),
            icon_url: None,
        },
        SuggestedRepo {
            name: "MegaRepo".to_string(),
            url: "cloudstreamrepo://raw.githubusercontent.com/self-similarity/MegaRepo/builds/repo.json"
                .to_string(),
            raw_url: "https://raw.githubusercontent.com/self-similarity/MegaRepo/builds/repo.json"
                .to_string(),
            description: Some("Meta repository aggregating community extension lists".to_string()),
            language: Some("Multi".to_string()),
            icon_url: None,
        },
    ]
}

fn merge_suggested_repos(
    curated: Vec<SuggestedRepo>,
    scraped: Vec<SuggestedRepo>,
) -> Vec<SuggestedRepo> {
    let mut out: Vec<SuggestedRepo> = Vec::new();
    let mut index_by_raw: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();

    for item in curated.into_iter().chain(scraped) {
        let key = normalize_repo_url(&item.raw_url).to_ascii_lowercase();
        if key.is_empty() {
            continue;
        }
        if let Some(&idx) = index_by_raw.get(&key) {
            let existing = &mut out[idx];
            if existing.description.as_deref().unwrap_or("").is_empty() {
                existing.description = item.description;
            }
            if existing.language.as_deref().unwrap_or("").is_empty() {
                existing.language = item.language;
            }
            if existing.icon_url.is_none() {
                existing.icon_url = item.icon_url;
            }
        } else {
            index_by_raw.insert(key, out.len());
            out.push(item);
        }
    }

    out
}

/// Parse `cloudstreamrepo://` repository links and nearby metadata from HTML (e.g. Miraheze wiki).
pub fn parse_suggested_repos_html(html: &str) -> Vec<SuggestedRepo> {
    let mut results = Vec::new();
    let mut seen_raw = HashSet::new();
    let lower = html.to_ascii_lowercase();

    // 1. Parse table rows (`<tr>...</tr>`) first for rich cell context (Name / Language / Description)
    let mut pos = 0;
    while let Some(rel_start) = lower[pos..].find("<tr") {
        let tr_start = pos + rel_start;
        let Some(rel_open_end) = lower[tr_start..].find('>') else {
            break;
        };
        let content_start = tr_start + rel_open_end + 1;
        let Some(rel_end) = lower[content_start..].find("</tr>") else {
            break;
        };
        let tr_end = content_start + rel_end;
        let tr_slice = &html[content_start..tr_end];
        let tr_lower = &lower[content_start..tr_end];

        if tr_lower.contains("cloudstreamrepo://") || tr_lower.contains("cs3repo://") {
            let cells = extract_table_cells(tr_slice, tr_lower);
            let anchors = extract_repo_anchors(tr_slice, tr_lower);

            for (href, anchor_text) in anchors {
                if let Some(repo) = build_suggested_from_row(&href, &anchor_text, &cells) {
                    let key = repo.raw_url.to_ascii_lowercase();
                    if seen_raw.insert(key) {
                        results.push(repo);
                    }
                }
            }

            for raw_link in extract_bare_repo_links(tr_slice, tr_lower) {
                let raw_url = normalize_repo_url(&raw_link);
                let key = raw_url.to_ascii_lowercase();
                if !raw_url.is_empty() && seen_raw.insert(key) {
                    if let Some(repo) = build_suggested_from_row(&raw_link, "", &cells) {
                        results.push(repo);
                    }
                }
            }
        }

        pos = tr_end + "</tr>".len();
    }

    // 2. Parse any remaining `<a>` tags with `cloudstreamrepo://` / `cs3repo://` (e.g. inside `<li>` or `<p>`)
    for (start_idx, href, anchor_text) in extract_repo_anchors_with_offsets(html, &lower) {
        let raw_url = normalize_repo_url(&href);
        let key = raw_url.to_ascii_lowercase();
        if raw_url.is_empty() || seen_raw.contains(&key) {
            continue;
        }
        seen_raw.insert(key);

        let context_text = enclosing_block_text(html, &lower, start_idx);
        let name = if !is_generic_link_label(&anchor_text) {
            anchor_text.clone()
        } else if let Some(ctx_name) = context_text.as_deref().and_then(extract_leading_label) {
            ctx_name
        } else {
            derive_name_from_url(&raw_url)
        };

        let description = context_text.and_then(|ctx| {
            let cleaned = clean_context_description(&ctx, &name, &href);
            if cleaned.is_empty() {
                None
            } else {
                Some(cleaned)
            }
        });

        results.push(SuggestedRepo {
            name,
            url: canonical_cloudstream_url(&href, &raw_url),
            raw_url,
            description,
            language: None,
            icon_url: None,
        });
    }

    // 3. Fallback for bare `cloudstreamrepo://` strings outside `<a>` tags
    for raw_link in extract_bare_repo_links(html, &lower) {
        let raw_url = normalize_repo_url(&raw_link);
        let key = raw_url.to_ascii_lowercase();
        if raw_url.is_empty() || !seen_raw.insert(key) {
            continue;
        }
        results.push(SuggestedRepo {
            name: derive_name_from_url(&raw_url),
            url: canonical_cloudstream_url(&raw_link, &raw_url),
            raw_url,
            description: None,
            language: None,
            icon_url: None,
        });
    }

    results
}

fn build_suggested_from_row(
    href: &str,
    anchor_text: &str,
    cells: &[String],
) -> Option<SuggestedRepo> {
    let raw_url = normalize_repo_url(href);
    if raw_url.is_empty() {
        return None;
    }

    let first_non_url_cell = cells
        .iter()
        .find(|c| !is_generic_link_label(c))
        .cloned();

    let name = if let Some(ref cell_name) = first_non_url_cell {
        cell_name.clone()
    } else if !is_generic_link_label(anchor_text) {
        anchor_text.trim().to_string()
    } else {
        derive_name_from_url(&raw_url)
    };

    let language = cells
        .iter()
        .find(|c| !c.eq_ignore_ascii_case(&name) && looks_like_language(c))
        .cloned();

    let description = cells
        .iter()
        .filter(|c| {
            !c.eq_ignore_ascii_case(&name)
                && language.as_deref().is_none_or(|l| !c.eq_ignore_ascii_case(l))
                && !is_generic_link_label(c)
        })
        .max_by_key(|c| c.len())
        .cloned();

    Some(SuggestedRepo {
        name,
        url: canonical_cloudstream_url(href, &raw_url),
        raw_url,
        description,
        language,
        icon_url: None,
    })
}

fn canonical_cloudstream_url(original: &str, raw_url: &str) -> String {
    let trimmed = original.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("cloudstreamrepo://") && !lower.starts_with("cloudstreamrepo://http") {
        return trimmed.to_string();
    }
    if let Some(rest) = raw_url.strip_prefix("https://") {
        format!("cloudstreamrepo://{rest}")
    } else if let Some(rest) = raw_url.strip_prefix("http://") {
        format!("cloudstreamrepo://http://{rest}")
    } else {
        format!("cloudstreamrepo://{raw_url}")
    }
}

fn extract_table_cells(tr_slice: &str, tr_lower: &str) -> Vec<String> {
    let mut cells = Vec::new();
    let mut pos = 0;
    while pos < tr_lower.len() {
        let next_td = tr_lower[pos..].find("<td");
        let next_th = tr_lower[pos..].find("<th");
        let (rel_start, close_tag) = match (next_td, next_th) {
            (Some(a), Some(b)) if a <= b => (a, "</td>"),
            (Some(_), Some(b)) => (b, "</th>"),
            (Some(a), None) => (a, "</td>"),
            (None, Some(b)) => (b, "</th>"),
            (None, None) => break,
        };
        let tag_start = pos + rel_start;
        let Some(rel_open_end) = tr_lower[tag_start..].find('>') else {
            break;
        };
        let content_start = tag_start + rel_open_end + 1;
        let Some(rel_end) = tr_lower[content_start..].find(close_tag) else {
            break;
        };
        let cell_end = content_start + rel_end;
        let text = strip_html_tags(&tr_slice[content_start..cell_end]);
        if !text.is_empty() {
            cells.push(text);
        }
        pos = cell_end + close_tag.len();
    }
    cells
}

fn extract_repo_anchors(block: &str, block_lower: &str) -> Vec<(String, String)> {
    extract_repo_anchors_with_offsets(block, block_lower)
        .into_iter()
        .map(|(_, href, text)| (href, text))
        .collect()
}

fn extract_repo_anchors_with_offsets(
    block: &str,
    block_lower: &str,
) -> Vec<(usize, String, String)> {
    let mut anchors = Vec::new();
    let mut pos = 0;
    while let Some(rel_start) = block_lower[pos..].find("<a") {
        let a_start = pos + rel_start;
        let after_a = block_lower.as_bytes().get(a_start + 2).copied();
        if !matches!(after_a, Some(b' ' | b'\t' | b'\n' | b'\r' | b'>')) {
            pos = a_start + 2;
            continue;
        }
        let Some(rel_open_end) = block_lower[a_start..].find('>') else {
            break;
        };
        let open_end = a_start + rel_open_end;
        let attrs = &block[a_start + 2..open_end];
        let attrs_lower = &block_lower[a_start + 2..open_end];
        let content_start = open_end + 1;
        let Some(rel_close) = block_lower[content_start..].find("</a>") else {
            break;
        };
        let content_end = content_start + rel_close;

        if let Some(href) = extract_href_attr(attrs, attrs_lower) {
            let href_lower = href.to_ascii_lowercase();
            if href_lower.starts_with("cloudstreamrepo://") || href_lower.starts_with("cs3repo://")
            {
                let text = strip_html_tags(&block[content_start..content_end]);
                anchors.push((a_start, href, text));
            }
        }
        pos = content_end + "</a>".len();
    }
    anchors
}

fn extract_href_attr(attrs: &str, attrs_lower: &str) -> Option<String> {
    let mut search_from = 0;
    while let Some(rel) = attrs_lower[search_from..].find("href") {
        let idx = search_from + rel;
        let before_ok = idx == 0
            || attrs_lower.as_bytes()[idx - 1].is_ascii_whitespace();
        let after_idx = idx + 4;
        if !before_ok {
            search_from = after_idx;
            continue;
        }
        let rest = attrs[after_idx..].trim_start();
        if !rest.starts_with('=') {
            search_from = after_idx;
            continue;
        }
        let val_start = rest[1..].trim_start();
        if let Some(quoted) = val_start.strip_prefix('"') {
            if let Some(end) = quoted.find('"') {
                return Some(decode_html_entities(quoted[..end].trim()));
            }
        } else if let Some(quoted) = val_start.strip_prefix('\'') {
            if let Some(end) = quoted.find('\'') {
                return Some(decode_html_entities(quoted[..end].trim()));
            }
        } else {
            let token = val_start
                .split(|c: char| c.is_ascii_whitespace() || c == '>')
                .next()
                .unwrap_or("");
            if !token.is_empty() {
                return Some(decode_html_entities(token));
            }
        }
        search_from = after_idx;
    }
    None
}

fn extract_bare_repo_links(block: &str, block_lower: &str) -> Vec<String> {
    let mut links = Vec::new();
    for scheme in ["cloudstreamrepo://", "cs3repo://"] {
        let mut pos = 0;
        while let Some(rel) = block_lower[pos..].find(scheme) {
            let start = pos + rel;
            let rest = &block[start..];
            let end_offset = rest
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')'))
                .unwrap_or(rest.len());
            let candidate = decode_html_entities(rest[..end_offset].trim());
            if candidate.len() > scheme.len() {
                links.push(candidate);
            }
            pos = start + end_offset.max(scheme.len());
        }
    }
    links
}

fn enclosing_block_text(html: &str, lower: &str, offset: usize) -> Option<String> {
    for (open, close) in [("<li", "</li>"), ("<p", "</p>")] {
        if let Some(start) = lower[..offset].rfind(open) {
            if let Some(rel_end) = lower[offset..].find(close) {
                let end = offset + rel_end;
                let inner_start = lower[start..offset].find('>').map(|i| start + i + 1)?;
                if inner_start <= end {
                    let text = strip_html_tags(&html[inner_start..end]);
                    if !text.is_empty() {
                        return Some(text);
                    }
                }
            }
        }
    }
    None
}

fn extract_leading_label(text: &str) -> Option<String> {
    let head = text
        .split(['-', '–', ':', '|', '('])
        .next()
        .map(str::trim)
        .unwrap_or("");
    if !head.is_empty() && !is_generic_link_label(head) && head.len() <= 60 {
        Some(head.to_string())
    } else {
        None
    }
}

fn clean_context_description(ctx: &str, name: &str, href: &str) -> String {
    let mut s = ctx.replace(href, "");
    if let Some(rest) = s.strip_prefix(name) {
        s = rest.to_string();
    }
    s.trim()
        .trim_start_matches(['-', '–', ':', '|', ' '])
        .trim()
        .to_string()
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut quote: Option<char> = None;

    for ch in input.chars() {
        if in_tag {
            if let Some(q) = quote {
                if ch == q {
                    quote = None;
                }
            } else if ch == '"' || ch == '\'' {
                quote = Some(ch);
            } else if ch == '>' {
                in_tag = false;
                out.push(' ');
            }
        } else if ch == '<' {
            in_tag = true;
        } else {
            out.push(ch);
        }
    }

    let decoded = decode_html_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn is_generic_link_label(label: &str) -> bool {
    let lower = label.trim().to_ascii_lowercase();
    if lower.is_empty()
        || lower.starts_with("cloudstreamrepo://")
        || lower.starts_with("cs3repo://")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
    {
        return true;
    }
    matches!(
        lower.as_str(),
        "install"
            | "add"
            | "add repo"
            | "add repository"
            | "click here"
            | "here"
            | "link"
            | "repo"
            | "repository"
            | "download"
            | "url"
            | "direct"
            | "raw"
            | "open"
    )
}

fn looks_like_language(cell: &str) -> bool {
    let trimmed = cell.trim();
    if trimmed.is_empty() || trimmed.len() > 30 || is_generic_link_label(trimmed) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let known = [
        "en", "english", "hi", "hindi", "ar", "arabic", "es", "spanish", "fr", "french", "de",
        "german", "pt", "portuguese", "ru", "russian", "id", "indonesian", "tr", "turkish", "vi",
        "vietnamese", "th", "thai", "ja", "japanese", "ko", "korean", "zh", "chinese", "it",
        "italian", "pl", "polish", "nl", "dutch", "multi", "multilingual", "multi-language",
        "all", "international",
    ];
    if known.contains(&lower.as_str()) {
        return true;
    }
    // Check comma/slash separated language tags like "en, hi" or "Multi / English"
    let parts: Vec<&str> = lower
        .split([',', '/', '|'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    !parts.is_empty() && parts.iter().all(|p| known.contains(p))
}

fn derive_name_from_url(raw_url: &str) -> String {
    if let Ok(parsed) = Url::parse(raw_url) {
        let segments: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        if parsed.host_str() == Some("raw.githubusercontent.com") && segments.len() >= 2 {
            let owner = segments[0];
            let repo = segments[1];
            if !repo.eq_ignore_ascii_case("cloudstream")
                && !repo.eq_ignore_ascii_case("extensions")
            {
                return repo.to_string();
            }
            return format!("{owner}/{repo}");
        }
        if let Some(host) = parsed.host_str() {
            return host.to_string();
        }
    }
    "CloudStream Repo".to_string()
}

fn validate_cs3_file(path: &Path) -> Result<(Cs3Manifest, String)> {
    let mut file =
        File::open(path).with_context(|| format!("Failed to open .cs3 file: {}", path.display()))?;

    let mut magic = [0u8; 4];
    let n = file.read(&mut magic)?;
    if n < 4 || magic != [0x50, 0x4B, 0x03, 0x04] {
        return Err(anyhow!(
            "Invalid .cs3 file (missing ZIP magic PK\\x03\\x04): {}",
            path.display()
        ));
    }

    // Compute SHA-256 over the full file
    let mut hasher = Sha256::new();
    hasher.update(&magic[..n]);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buf)?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let sha256 = hex::encode(hasher.finalize());

    // Re-open for ZIP inspection & manifest.json verification
    let zip_file = File::open(path)?;
    let mut archive = ZipArchive::new(zip_file)
        .with_context(|| format!("Corrupt ZIP archive in .cs3: {}", path.display()))?;

    let mut manifest_entry = archive.by_name("manifest.json").with_context(|| {
        format!(
            "Invalid .cs3 plugin: missing manifest.json in {}",
            path.display()
        )
    })?;

    let mut manifest_str = String::new();
    manifest_entry
        .read_to_string(&mut manifest_str)
        .context("Failed to read manifest.json from .cs3")?;

    let manifest: Cs3Manifest = serde_json::from_str(&manifest_str)
        .context("Invalid JSON in .cs3 manifest.json")?;

    Ok((manifest, sha256))
}

fn atomic_replace(tmp_path: &Path, dest_path: &Path) -> Result<()> {
    if dest_path.exists() {
        let _ = fs::remove_file(dest_path);
    }
    fs::rename(tmp_path, dest_path).with_context(|| {
        format!(
            "Failed to move {} to {}",
            tmp_path.display(),
            dest_path.display()
        )
    })
}

fn non_empty_first(candidates: &[Option<&str>]) -> Option<String> {
    candidates
        .iter()
        .flatten()
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .map(|s| s.to_string())
}

pub(crate) fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "download".to_string()
    } else {
        trimmed.to_string()
    }
}

#[allow(dead_code)]
fn _unused_pathbuf_marker(_: PathBuf) {}
