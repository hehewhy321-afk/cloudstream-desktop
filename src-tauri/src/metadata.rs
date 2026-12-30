use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use cs_core::models::{
    ActorBioResult, AiringCalendarItem, EnrichedActor, EnrichedMediaMetadata, HomePageResponse,
    HomePageSection, RecommendationShelf, SearchItem, SkipSegment,
};
use serde::Deserialize;
use tracing::{debug, warn};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);
const MEDIA_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const BIO_CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const SKIP_CACHE_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_CACHE_ENTRIES: usize = 512;
const MAX_ACTORS: usize = 25;

#[derive(Clone)]
struct CacheEntry<T> {
    value: T,
    expires_at: Instant,
}

/// In-memory TTL cache for enriched media metadata, Wikipedia actor bios, skip timestamps, and Unified Home.
#[derive(Default)]
pub struct MetadataCache {
    media: Mutex<HashMap<String, CacheEntry<EnrichedMediaMetadata>>>,
    bios: Mutex<HashMap<String, CacheEntry<ActorBioResult>>>,
    skip_segments: Mutex<HashMap<String, CacheEntry<Vec<SkipSegment>>>>,
    unified_home: Mutex<HashMap<String, CacheEntry<HomePageResponse>>>,
    smart_recs: Mutex<HashMap<String, CacheEntry<Vec<RecommendationShelf>>>>,
    airing_calendar: Mutex<HashMap<String, CacheEntry<Vec<AiringCalendarItem>>>>,
}

impl MetadataCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get_media(&self, key: &str) -> Option<EnrichedMediaMetadata> {
        let now = Instant::now();
        let mut guard = self.media.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(key) {
            if entry.expires_at > now {
                return Some(entry.value.clone());
            }
        }
        guard.remove(key);
        None
    }

    pub fn insert_media(&self, key: String, value: EnrichedMediaMetadata) {
        let now = Instant::now();
        let mut guard = self.media.lock().unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_CACHE_ENTRIES {
            guard.retain(|_, v| v.expires_at > now);
            if guard.len() >= MAX_CACHE_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(
            key,
            CacheEntry {
                value,
                expires_at: now + MEDIA_CACHE_TTL,
            },
        );
    }

    pub fn get_bio(&self, key: &str) -> Option<ActorBioResult> {
        let now = Instant::now();
        let mut guard = self.bios.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(key) {
            if entry.expires_at > now {
                return Some(entry.value.clone());
            }
        }
        guard.remove(key);
        None
    }

    pub fn insert_bio(&self, key: String, value: ActorBioResult) {
        let now = Instant::now();
        let mut guard = self.bios.lock().unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_CACHE_ENTRIES {
            guard.retain(|_, v| v.expires_at > now);
            if guard.len() >= MAX_CACHE_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(
            key,
            CacheEntry {
                value,
                expires_at: now + BIO_CACHE_TTL,
            },
        );
    }

    pub fn get_skip_segments(&self, key: &str) -> Option<Vec<SkipSegment>> {
        let now = Instant::now();
        let mut guard = self
            .skip_segments
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(key) {
            if entry.expires_at > now {
                return Some(entry.value.clone());
            }
        }
        guard.remove(key);
        None
    }

    pub fn insert_skip_segments(&self, key: String, value: Vec<SkipSegment>) {
        let now = Instant::now();
        let mut guard = self
            .skip_segments
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_CACHE_ENTRIES {
            guard.retain(|_, v| v.expires_at > now);
            if guard.len() >= MAX_CACHE_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(
            key,
            CacheEntry {
                value,
                expires_at: now + SKIP_CACHE_TTL,
            },
        );
    }
}

/// Cached entry point for fetching Intro/Opening, Recap, and Outro/Credits skip timestamps.
#[allow(clippy::too_many_arguments)]
pub async fn get_skip_segments_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    title: &str,
    tv_type: Option<&str>,
    season: Option<i32>,
    episode: Option<i32>,
    duration_secs: Option<f64>,
    imdb_id: Option<&str>,
    mal_id: Option<i64>,
) -> Vec<SkipSegment> {
    let cleaned = clean_title(title);
    let cache_key = format!(
        "{}|{}|{}|{}|{}|{}",
        cleaned.to_ascii_lowercase(),
        tv_type.unwrap_or_default().trim().to_ascii_lowercase(),
        season.map(|v| v.to_string()).unwrap_or_default(),
        episode.map(|v| v.to_string()).unwrap_or_default(),
        imdb_id.unwrap_or_default().trim().to_ascii_lowercase(),
        mal_id.map(|v| v.to_string()).unwrap_or_default(),
    );

    if let Some(cached) = cache.get_skip_segments(&cache_key) {
        return cached;
    }

    let segments = fetch_skip_segments(
        client,
        &cleaned,
        tv_type,
        season,
        episode,
        duration_secs,
        imdb_id,
        mal_id,
    )
    .await;

    cache.insert_skip_segments(cache_key, segments.clone());
    segments
}

#[allow(clippy::too_many_arguments)]
async fn fetch_skip_segments(
    client: &reqwest::Client,
    cleaned_title: &str,
    tv_type: Option<&str>,
    season: Option<i32>,
    episode: Option<i32>,
    duration_secs: Option<f64>,
    imdb_id: Option<&str>,
    mal_id: Option<i64>,
) -> Vec<SkipSegment> {
    let type_lc = tv_type.unwrap_or_default().trim().to_ascii_lowercase();
    let is_anime_hint = type_lc.contains("anime")
        || type_lc.contains("ova")
        || type_lc.contains("cartoon")
        || mal_id.is_some();
    let is_movie_hint = type_lc.contains("movie") && !is_anime_hint && episode.is_none();

    let introdb_fut = fetch_introdb_for_title(
        client,
        cleaned_title,
        is_movie_hint,
        season,
        episode,
        imdb_id,
    );

    let should_query_aniskip = (is_anime_hint || episode.is_some()) && episode.unwrap_or(1) >= 1;
    let aniskip_fut = async {
        if !should_query_aniskip {
            return Vec::new();
        }
        let ep = episode.unwrap_or(1);
        fetch_aniskip_for_title(client, cleaned_title, ep, duration_secs, mal_id, is_anime_hint)
            .await
    };

    let (introdb_segs, aniskip_segs) = tokio::join!(introdb_fut, aniskip_fut);

    let mut out: Vec<SkipSegment> = Vec::new();
    let mut seen_types: HashSet<String> = HashSet::new();
    let primary = if is_anime_hint {
        aniskip_segs.into_iter().chain(introdb_segs)
    } else {
        introdb_segs.into_iter().chain(aniskip_segs)
    };
    for seg in primary {
        if seg.end_secs <= seg.start_secs + 3.0 {
            continue;
        }
        if seen_types.insert(seg.skip_type.clone()) {
            out.push(seg);
        }
    }
    out.sort_by(|a, b| {
        a.start_secs
            .partial_cmp(&b.start_secs)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

async fn fetch_introdb_for_title(
    client: &reqwest::Client,
    cleaned_title: &str,
    is_movie: bool,
    season: Option<i32>,
    episode: Option<i32>,
    provided_imdb: Option<&str>,
) -> Vec<SkipSegment> {
    let resolved_imdb = match provided_imdb.map(str::trim).filter(|s| s.starts_with("tt")) {
        Some(id) => Some(id.to_string()),
        None => {
            if cleaned_title.is_empty() {
                return Vec::new();
            }
            let kind = if is_movie { "movie" } else { "series" };
            let outcome = fetch_cinemeta(client, cleaned_title, None, kind, None).await;
            outcome.and_then(|o| o.metadata.imdb_id)
        }
    };

    let Some(imdb_id) = resolved_imdb else {
        return Vec::new();
    };

    let url = if !is_movie && episode.is_some() {
        let s = season.unwrap_or(1).max(1);
        let e = episode.unwrap_or(1).max(1);
        format!(
            "https://api.introdb.app/segments?imdb_id={}&season={s}&episode={e}",
            percent_encode(&imdb_id)
        )
    } else {
        format!(
            "https://api.introdb.app/segments?imdb_id={}",
            percent_encode(&imdb_id)
        )
    };

    let resp = match client.get(&url).timeout(REQUEST_TIMEOUT).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("IntroDB returned {} for {imdb_id}", r.status());
            return Vec::new();
        }
        Err(err) => {
            debug!("IntroDB request failed for {imdb_id}: {err}");
            return Vec::new();
        }
    };

    let body = match resp.text().await {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    parse_introdb_segments_json(&body)
}

async fn resolve_mal_id_via_anilist(client: &reqwest::Client, title: &str) -> Option<i64> {
    if title.trim().is_empty() {
        return None;
    }
    let payload = serde_json::json!({
        "query": "query ($search: String) { Media(search: $search, type: ANIME) { idMal } }",
        "variables": { "search": title },
    });
    let resp = client
        .post("https://graphql.anilist.co")
        .timeout(REQUEST_TIMEOUT)
        .json(&payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    json.pointer("/data/Media/idMal")?.as_i64()
}

async fn fetch_aniskip_for_title(
    client: &reqwest::Client,
    cleaned_title: &str,
    episode: i32,
    duration_secs: Option<f64>,
    provided_mal_id: Option<i64>,
    is_anime_hint: bool,
) -> Vec<SkipSegment> {
    let mal_id = match provided_mal_id {
        Some(id) if id > 0 => Some(id),
        _ if is_anime_hint => resolve_mal_id_via_anilist(client, cleaned_title).await,
        _ => None,
    };

    let Some(mal_id) = mal_id else {
        return Vec::new();
    };

    let ep_len = duration_secs
        .filter(|d| d.is_finite() && *d > 0.0)
        .map(|d| format!("{d:.0}"))
        .unwrap_or_else(|| "0".to_string());
    let url = format!(
        "https://api.aniskip.com/v2/skip-times/{mal_id}/{episode}?types=op&types=mixed-op&types=recap&types=ed&types=mixed-ed&episodeLength={ep_len}"
    );
    let resp = match client.get(&url).timeout(REQUEST_TIMEOUT).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("AniSkip returned {} for mal={mal_id} ep={episode}", r.status());
            return Vec::new();
        }
        Err(err) => {
            debug!("AniSkip request failed for mal={mal_id} ep={episode}: {err}");
            return Vec::new();
        }
    };

    let body = match resp.text().await {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    parse_aniskip_results_json(&body)
}

pub fn parse_introdb_segments_json(json: &str) -> Vec<SkipSegment> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let specs: [(&str, &str, &str); 3] = [
        ("intro", "opening", "Skip Intro"),
        ("recap", "recap", "Skip Recap"),
        ("outro", "ending", "Skip Credits"),
    ];
    for (field, skip_type, label) in specs {
        if let Some(obj) = val.get(field).and_then(|v| v.as_object()) {
            let start = obj
                .get("start_sec")
                .and_then(|v| v.as_f64())
                .or_else(|| obj.get("start_ms").and_then(|v| v.as_f64()).map(|ms| ms / 1000.0));
            let end = obj
                .get("end_sec")
                .and_then(|v| v.as_f64())
                .or_else(|| obj.get("end_ms").and_then(|v| v.as_f64()).map(|ms| ms / 1000.0));
            if let (Some(s), Some(e)) = (start, end) {
                if s.is_finite() && e.is_finite() && s >= 0.0 && e > s + 3.0 {
                    out.push(SkipSegment {
                        skip_type: skip_type.to_string(),
                        label: label.to_string(),
                        start_secs: s,
                        end_secs: e,
                        source: "introdb".to_string(),
                    });
                }
            }
        }
    }
    out
}

pub fn parse_aniskip_results_json(json: &str) -> Vec<SkipSegment> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let Some(results) = val.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in results {
        let raw_type = item
            .get("skipType")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let (skip_type, label) = match raw_type.as_str() {
            "op" | "mixed-op" => ("opening", "Skip Opening"),
            "recap" => ("recap", "Skip Recap"),
            "ed" | "mixed-ed" => ("ending", "Skip Credits"),
            _ => continue,
        };
        let start = item
            .pointer("/interval/startTime")
            .and_then(|v| v.as_f64());
        let end = item
            .pointer("/interval/endTime")
            .and_then(|v| v.as_f64());
        if let (Some(s), Some(e)) = (start, end) {
            if s.is_finite() && e.is_finite() && s >= 0.0 && e > s + 3.0 {
                out.push(SkipSegment {
                    skip_type: skip_type.to_string(),
                    label: label.to_string(),
                    start_secs: s,
                    end_secs: e,
                    source: "aniskip".to_string(),
                });
            }
        }
    }
    out
}

/// Cached entry point for enriching media metadata from public endpoints.
pub async fn enrich_media_metadata_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    title: &str,
    year: Option<i32>,
    tv_type: Option<&str>,
    existing_actors: &[String],
    imdb_id: Option<&str>,
) -> EnrichedMediaMetadata {
    let cleaned = clean_title(title);
    let cache_key = format!(
        "{}|{}|{}|{}|{}",
        cleaned.to_ascii_lowercase(),
        year.map(|y| y.to_string()).unwrap_or_default(),
        tv_type.unwrap_or_default().trim().to_ascii_lowercase(),
        imdb_id.unwrap_or_default().trim().to_ascii_lowercase(),
        existing_actors
            .iter()
            .map(|a| a.trim().to_ascii_lowercase())
            .collect::<Vec<_>>()
            .join(",")
    );

    if let Some(cached) = cache.get_media(&cache_key) {
        return cached;
    }

    let result = enrich_media_metadata(client, title, year, tv_type, existing_actors, imdb_id).await;
    cache.insert_media(cache_key, result.clone());
    result
}

/// Cached entry point for fetching an actor's biography from Wikipedia.
pub async fn get_actor_bio_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    name: &str,
) -> Result<ActorBioResult, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Actor name cannot be empty".to_string());
    }
    let cache_key = normalize_name_key(trimmed);
    if let Some(cached) = cache.get_bio(&cache_key) {
        return Ok(cached);
    }

    let bio = get_actor_bio(client, trimmed).await?;
    if bio.summary.is_some() || bio.image_url.is_some() || bio.page_url.is_some() {
        cache.insert_bio(cache_key, bio.clone());
    }
    Ok(bio)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MediaKind {
    Movie,
    Series,
    Unknown,
}

fn classify_tv_type(tv_type: Option<&str>) -> MediaKind {
    let Some(raw) = tv_type else {
        return MediaKind::Unknown;
    };
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return MediaKind::Unknown;
    }
    if lower.contains("animemovie") || lower == "movie" || lower == "film" {
        return MediaKind::Movie;
    }
    if lower.contains("series")
        || lower.contains("tv")
        || lower.contains("anime")
        || lower.contains("drama")
        || lower.contains("cartoon")
        || lower == "ova"
        || lower.contains("show")
    {
        return MediaKind::Series;
    }
    MediaKind::Unknown
}

/// Enriches media metadata from TVMaze, Cinemeta, and Wikipedia (fail-soft).
pub async fn enrich_media_metadata(
    client: &reqwest::Client,
    title: &str,
    year: Option<i32>,
    tv_type: Option<&str>,
    existing_actors: &[String],
    imdb_id: Option<&str>,
) -> EnrichedMediaMetadata {
    let cleaned_title = clean_title(title);
    let effective_year = year.or_else(|| extract_year_from_title(title));
    let kind = classify_tv_type(tv_type);
    let clean_imdb = imdb_id
        .map(str::trim)
        .filter(|s| s.starts_with("tt") && s.len() > 2);

    if cleaned_title.is_empty() && clean_imdb.is_none() {
        return fallback_from_existing(existing_actors);
    }

    let (tvmaze_opt, cinemeta_opt) = match kind {
        MediaKind::Series => {
            let (tm, cm) = tokio::join!(
                fetch_tvmaze_show(client, &cleaned_title),
                fetch_cinemeta(client, &cleaned_title, effective_year, "series", clean_imdb)
            );
            (tm, cm.map(|c| c.metadata))
        }
        MediaKind::Movie => {
            let cm = fetch_cinemeta(client, &cleaned_title, effective_year, "movie", clean_imdb).await;
            (None, cm.map(|c| c.metadata))
        }
        MediaKind::Unknown => {
            let (tm, cm_movie, cm_series) = tokio::join!(
                fetch_tvmaze_show(client, &cleaned_title),
                fetch_cinemeta(client, &cleaned_title, effective_year, "movie", clean_imdb),
                fetch_cinemeta(client, &cleaned_title, effective_year, "series", clean_imdb)
            );
            let cm = pick_best_cinemeta(&cleaned_title, cm_movie, cm_series, tm.is_some());
            (tm, cm)
        }
    };

    let mut result = EnrichedMediaMetadata::default();
    let mut sources: Vec<&'static str> = Vec::new();
    let mut discovered_actors: Vec<EnrichedActor> = Vec::new();

    if let Some(cm) = cinemeta_opt {
        sources.push("cinemeta");
        result.backdrop_url = cm.backdrop_url;
        result.logo_url = cm.logo_url;
        result.imdb_id = cm.imdb_id;
        result.tmdb_id = cm.tmdb_id;
        result.description = cm.description;
        result.genres = cm.genres;
        result.rating = cm.rating;
        result.duration = cm.duration;
        result.director = cm.director;
        result.writer = cm.writer;
        discovered_actors.extend(cm.actors);
    }

    if let Some(tm) = tvmaze_opt {
        sources.push("tvmaze");
        if result.imdb_id.is_none() {
            result.imdb_id = tm.imdb_id;
        }
        if result.description.is_none() {
            result.description = tm.description;
        }
        if result.genres.is_empty() {
            result.genres = tm.genres;
        }
        if result.rating.is_none() {
            result.rating = tm.rating;
        }
        if result.duration.is_none() {
            result.duration = tm.duration;
        }
        // Prefer TVMaze cast entries ahead of plain name-only lists since they include character roles + portraits.
        if !tm.actors.is_empty() {
            let mut combined = tm.actors;
            combined.extend(discovered_actors);
            discovered_actors = combined;
        }
    }

    let mut merged_actors = merge_actors(existing_actors, discovered_actors);

    // If any actors still lack character roles, try parsing Wikipedia's Cast section.
    let needs_roles = merged_actors.is_empty() || merged_actors.iter().any(|a| a.role.is_none());
    if needs_roles && !cleaned_title.is_empty() {
        let wiki_cast = fetch_wikipedia_cast_roles(client, &cleaned_title, effective_year, kind).await;
        if !wiki_cast.is_empty() {
            sources.push("wikipedia");
            apply_wiki_roles(&mut merged_actors, wiki_cast);
        }
    }

    // Batch-fetch Wikipedia portraits for any actors missing an imageUrl.
    let missing_images: Vec<String> = merged_actors
        .iter()
        .filter(|a| a.image_url.is_none())
        .map(|a| a.name.clone())
        .take(MAX_ACTORS)
        .collect();

    if !missing_images.is_empty() {
        let portraits = fetch_wikipedia_portraits(client, &missing_images).await;
        if !portraits.is_empty() {
            if !sources.contains(&"wikipedia") {
                sources.push("wikipedia");
            }
            for actor in &mut merged_actors {
                if actor.image_url.is_none() {
                    if let Some(url) = portraits.get(&normalize_name_key(&actor.name)) {
                        actor.image_url = Some(url.clone());
                    }
                }
            }
        }
    }

    merged_actors.truncate(MAX_ACTORS);
    result.actors = merged_actors;
    result.source = if sources.is_empty() {
        None
    } else {
        Some(sources.join("+"))
    };
    result
}

fn fallback_from_existing(existing_actors: &[String]) -> EnrichedMediaMetadata {
    let mut seen = HashSet::new();
    let actors = existing_actors
        .iter()
        .filter_map(|raw| {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return None;
            }
            let key = normalize_name_key(trimmed);
            if !seen.insert(key) {
                return None;
            }
            Some(EnrichedActor {
                name: trimmed.to_string(),
                role: None,
                image_url: None,
            })
        })
        .take(MAX_ACTORS)
        .collect();

    EnrichedMediaMetadata {
        actors,
        ..Default::default()
    }
}

fn merge_actors(existing: &[String], discovered: Vec<EnrichedActor>) -> Vec<EnrichedActor> {
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut out: Vec<EnrichedActor> = Vec::new();

    // Seed with provider's existing actor order if present, so provider cast isn't dropped.
    for raw in existing {
        let name = raw.trim();
        if name.is_empty() {
            continue;
        }
        let key = normalize_name_key(name);
        if key.is_empty() || by_key.contains_key(&key) {
            continue;
        }
        by_key.insert(key, out.len());
        out.push(EnrichedActor {
            name: name.to_string(),
            role: None,
            image_url: None,
        });
    }

    for actor in discovered {
        let name = actor.name.trim();
        if name.is_empty() {
            continue;
        }
        let key = normalize_name_key(name);
        if key.is_empty() {
            continue;
        }
        if let Some(&idx) = by_key.get(&key) {
            if out[idx].role.is_none() {
                out[idx].role = clean_non_empty(actor.role);
            }
            if out[idx].image_url.is_none() {
                out[idx].image_url = clean_non_empty(actor.image_url);
            }
        } else if out.len() < MAX_ACTORS {
            by_key.insert(key, out.len());
            out.push(EnrichedActor {
                name: name.to_string(),
                role: clean_non_empty(actor.role),
                image_url: clean_non_empty(actor.image_url),
            });
        }
    }

    out
}

fn apply_wiki_roles(actors: &mut Vec<EnrichedActor>, wiki_cast: Vec<(String, String)>) {
    let mut role_map: HashMap<String, String> = HashMap::new();
    for (actor, role) in &wiki_cast {
        let key = normalize_name_key(actor);
        if !key.is_empty() && !role.trim().is_empty() {
            role_map.entry(key).or_insert_with(|| role.trim().to_string());
        }
    }

    for actor in actors.iter_mut() {
        if actor.role.is_none() {
            if let Some(role) = role_map.get(&normalize_name_key(&actor.name)) {
                actor.role = Some(role.clone());
            }
        }
    }

    if actors.is_empty() {
        let mut seen = HashSet::new();
        for (actor, role) in wiki_cast {
            let key = normalize_name_key(&actor);
            if !key.is_empty() && seen.insert(key) {
                actors.push(EnrichedActor {
                    name: actor,
                    role: Some(role),
                    image_url: None,
                });
                if actors.len() >= MAX_ACTORS {
                    break;
                }
            }
        }
    }
}

/// Fetches an actor's biography and portrait from Wikipedia REST summary API, with search fallback.
pub async fn get_actor_bio(
    client: &reqwest::Client,
    name: &str,
) -> Result<ActorBioResult, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Actor name cannot be empty".to_string());
    }

    let slug = trimmed.replace(' ', "_");
    if let Some(summary) = fetch_wiki_summary(client, &slug).await? {
        if !summary.is_disambiguation() && (summary.extract.is_some() || summary.page_url().is_some())
        {
            return Ok(summary.into_actor_bio(trimmed));
        }
    }

    // Fallback search when direct REST lookup returns 404 or a disambiguation page.
    let mut candidate_title = search_wiki_person_title(client, &format!("{trimmed} actor")).await;
    if candidate_title.is_none() {
        candidate_title = search_wiki_person_title(client, trimmed).await;
    }

    if let Some(title) = candidate_title {
        let fallback_slug = title.replace(' ', "_");
        if let Some(summary) = fetch_wiki_summary(client, &fallback_slug).await? {
            return Ok(summary.into_actor_bio(trimmed));
        }
    }

    Ok(ActorBioResult {
        name: trimmed.to_string(),
        image_url: None,
        summary: None,
        page_url: None,
    })
}

// ---------------------------------------------------------------------------
// Title Cleaning
// ---------------------------------------------------------------------------

/// Strips noisy release tags like `(2024)`, `[1080p]`, `Hindi`, `Dual Audio`, `WEB-DL`, etc.
pub fn clean_title(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return s;
    }

    // Replace underscores and release-style dots when title has no spaces and multiple dots.
    s = s.replace('_', " ");
    if !s.contains(' ') && s.matches('.').count() >= 2 {
        s = s.replace('.', " ");
    }

    // Remove [...] and {...} blocks completely.
    s = strip_bracket_groups(&s, '[', ']');
    s = strip_bracket_groups(&s, '{', '}');

    // Remove (...) blocks that look like years or release/language/quality tags.
    s = strip_noisy_parens(&s);

    // Strip known multi-word release phrases (case-insensitive).
    let lower_phrases = [
        "dual audio",
        "multi audio",
        "hindi dubbed",
        "english sub",
        "eng sub",
        "full movie",
        "watch online",
        "all episodes",
    ];
    for phrase in lower_phrases {
        s = strip_case_insensitive_phrase(&s, phrase);
    }

    // Filter token-by-token.
    let hard_tags: HashSet<&'static str> = [
        "2160p", "1080p", "720p", "480p", "360p", "4k", "8k", "uhd", "fhd", "web-dl", "webdl",
        "web-rip", "webrip", "bluray", "blu-ray", "bdrip", "brrip", "dvdrip", "hdrip", "hdts",
        "hdcam", "camrip", "predvd", "pre-dvd", "x264", "x265", "h264", "h.264", "h265", "h.265",
        "hevc", "av1", "10bit", "hdr10", "hdr10+", "dolby", "atmos", "eac3", "ddp5.1", "dd5.1",
        "dual-audio", "multi-audio", "esub", "esubs", "hcsub", "dubbed", "subbed", "remastered",
        "unrated", "repack", "telesync", "download",
    ]
    .into_iter()
    .collect();

    let trailing_tags: HashSet<&'static str> = [
        "hindi",
        "english",
        "tamil",
        "telugu",
        "malayalam",
        "kannada",
        "bengali",
        "punjabi",
        "marathi",
        "korean",
        "japanese",
        "spanish",
        "french",
        "hd",
        "sd",
        "ts",
        "cam",
        "aac",
        "ac3",
        "dts",
        "hdr",
        "dv",
        "proper",
        "uncut",
        "extended",
        "complete",
        "dual",
        "multi",
        "audio",
        "nf",
        "amzn",
        "dsnp",
        "hmax",
        "atvp",
        "web",
        "rip",
    ]
    .into_iter()
    .collect();

    let mut tokens: Vec<String> = s
        .split_whitespace()
        .map(|t| t.trim_matches(|c| c == '|' || c == ',').to_string())
        .filter(|t| !t.is_empty())
        .collect();

    // Remove hard release tags anywhere, plus season/episode markers like S01 / S01E02.
    tokens.retain(|tok| {
        let lower = tok
            .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '.')
            .to_ascii_lowercase();
        if lower.is_empty() {
            return false;
        }
        if hard_tags.contains(lower.as_str()) {
            return false;
        }
        if is_season_episode_marker(&lower) {
            return false;
        }
        true
    });

    // Strip trailing `Season <num>` or trailing noisy language/codec tags.
    loop {
        if tokens.len() <= 1 {
            break;
        }
        let last_lower = tokens
            .last()
            .map(|t| {
                t.trim_matches(|c: char| !c.is_ascii_alphanumeric())
                    .to_ascii_lowercase()
            })
            .unwrap_or_default();

        if trailing_tags.contains(last_lower.as_str()) {
            tokens.pop();
            continue;
        }

        // Strip trailing "Season 1", "Season 02", etc.
        if tokens.len() >= 3
            && tokens[tokens.len() - 2].eq_ignore_ascii_case("season")
            && last_lower.chars().all(|c| c.is_ascii_digit())
        {
            tokens.pop();
            tokens.pop();
            continue;
        }

        // Strip trailing bare release year if preceded by title words and there are >= 2 tokens.
        if is_plausible_year_str(&last_lower) && tokens.len() >= 2 {
            // Keep iconic year-titled sequels like "Blade Runner 2049" if year > current-era release tags,
            // or strip standard release years (1950..=2035) when attached as a suffix.
            if let Ok(y) = last_lower.parse::<i32>() {
                if (1950..=2035).contains(&y) {
                    tokens.pop();
                    continue;
                }
            }
        }

        break;
    }

    let cleaned = tokens
        .join(" ")
        .trim_matches(|c: char| c == '-' || c == ':' || c == '|' || c == '/' || c.is_whitespace())
        .to_string();

    if cleaned.is_empty() {
        raw.trim().to_string()
    } else {
        cleaned
    }
}

fn extract_year_from_title(raw: &str) -> Option<i32> {
    for token in raw.split(|c: char| !c.is_ascii_digit()) {
        if token.len() == 4 {
            if let Ok(y) = token.parse::<i32>() {
                if (1920..=2035).contains(&y) {
                    return Some(y);
                }
            }
        }
    }
    None
}

fn strip_bracket_groups(input: &str, open: char, close: char) -> String {
    let mut out = String::with_capacity(input.len());
    let mut depth = 0usize;
    for ch in input.chars() {
        if ch == open {
            depth += 1;
        } else if ch == close && depth > 0 {
            depth -= 1;
        } else if depth == 0 {
            out.push(ch);
        }
    }
    out
}

fn strip_noisy_parens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find('(') {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 1..];
        if let Some(end) = after_open.find(')') {
            let inner = after_open[..end].trim();
            if is_noisy_paren_content(inner) {
                out.push(' ');
            } else {
                out.push('(');
                out.push_str(inner);
                out.push(')');
            }
            rest = &after_open[end + 1..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn is_noisy_paren_content(inner: &str) -> bool {
    let lower = inner.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    if is_plausible_year_str(&lower) {
        return true;
    }
    let noise_keywords = [
        "1080p", "720p", "480p", "2160p", "4k", "web", "rip", "bluray", "blu-ray", "cam",
        "hindi", "dub", "dual", "audio", "sub", "eng", "tamil", "telugu", "multi", "unrated",
        "extended", "remastered", "hdr", "x264", "x265", "hevc", "aac", "season", "complete",
    ];
    noise_keywords.iter().any(|kw| lower.contains(kw))
}

fn strip_case_insensitive_phrase(input: &str, phrase: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut idx = 0usize;
    while let Some(pos) = lower[idx..].find(phrase) {
        let abs = idx + pos;
        let before_ok = abs == 0
            || !input[..abs]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric());
        let end = abs + phrase.len();
        let after_ok = end >= input.len()
            || !input[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric());
        if before_ok && after_ok {
            out.push_str(&input[idx..abs]);
            out.push(' ');
            idx = end;
        } else {
            out.push_str(&input[idx..abs + 1]);
            idx = abs + 1;
        }
    }
    out.push_str(&input[idx..]);
    out
}

fn is_plausible_year_str(s: &str) -> bool {
    s.len() == 4
        && s.chars().all(|c| c.is_ascii_digit())
        && s.parse::<i32>().is_ok_and(|y| (1900..=2099).contains(&y))
}

fn is_season_episode_marker(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    if bytes.len() < 2 || bytes[0] != b's' {
        return false;
    }
    let mut i = 1usize;
    let mut s_digits = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        s_digits += 1;
        i += 1;
    }
    if s_digits == 0 || s_digits > 2 {
        return false;
    }
    if i == bytes.len() {
        return true;
    }
    if bytes[i] == b'e' {
        i += 1;
        let mut e_digits = 0usize;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            e_digits += 1;
            i += 1;
        }
        return e_digits > 0 && e_digits <= 3 && i == bytes.len();
    }
    false
}

// ---------------------------------------------------------------------------
// TVMaze Client
// ---------------------------------------------------------------------------

struct PartialMetadata {
    actors: Vec<EnrichedActor>,
    backdrop_url: Option<String>,
    logo_url: Option<String>,
    imdb_id: Option<String>,
    tmdb_id: Option<i64>,
    description: Option<String>,
    genres: Vec<String>,
    rating: Option<String>,
    duration: Option<i32>,
    director: Option<String>,
    writer: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TvMazeShow {
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    runtime: Option<i32>,
    #[serde(default)]
    average_runtime: Option<i32>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    rating: Option<TvMazeRating>,
    #[serde(default)]
    externals: Option<TvMazeExternals>,
    #[serde(rename = "_embedded", default)]
    embedded: Option<TvMazeEmbedded>,
}

#[derive(Deserialize)]
struct TvMazeRating {
    average: Option<f64>,
}

#[derive(Deserialize)]
struct TvMazeExternals {
    imdb: Option<String>,
}

#[derive(Deserialize)]
struct TvMazeEmbedded {
    #[serde(default)]
    cast: Vec<TvMazeCastEntry>,
}

#[derive(Deserialize)]
struct TvMazeCastEntry {
    person: Option<TvMazePerson>,
    character: Option<TvMazeCharacter>,
}

#[derive(Deserialize)]
struct TvMazePerson {
    name: Option<String>,
    image: Option<TvMazeImage>,
}

#[derive(Deserialize)]
struct TvMazeCharacter {
    name: Option<String>,
}

#[derive(Deserialize)]
struct TvMazeImage {
    medium: Option<String>,
    original: Option<String>,
}

async fn fetch_tvmaze_show(client: &reqwest::Client, title: &str) -> Option<PartialMetadata> {
    if title.trim().is_empty() {
        return None;
    }
    let url = format!(
        "https://api.tvmaze.com/singlesearch/shows?q={}&embed=cast",
        percent_encode(title)
    );
    let resp = client.get(&url).timeout(REQUEST_TIMEOUT).send().await;
    let resp = match resp {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("TVMaze returned status {} for '{}'", r.status(), title);
            return None;
        }
        Err(err) => {
            debug!("TVMaze request failed for '{}': {err}", title);
            return None;
        }
    };

    let show: TvMazeShow = match resp.json().await {
        Ok(parsed) => parsed,
        Err(err) => {
            warn!("TVMaze JSON parse failed for '{}': {err}", title);
            return None;
        }
    };

    let actors = show
        .embedded
        .map(|e| e.cast)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| {
            let person = entry.person?;
            let name = clean_non_empty(person.name)?;
            let role = entry.character.and_then(|c| clean_non_empty(c.name));
            let image_url = person
                .image
                .and_then(|img| clean_non_empty(img.medium).or_else(|| clean_non_empty(img.original)))
                .map(upgrade_https);
            Some(EnrichedActor {
                name,
                role,
                image_url,
            })
        })
        .take(MAX_ACTORS)
        .collect();

    Some(PartialMetadata {
        actors,
        backdrop_url: None,
        logo_url: None,
        imdb_id: show.externals.and_then(|e| clean_non_empty(e.imdb)),
        tmdb_id: None,
        description: show
            .summary
            .map(|s| strip_html_tags(&s))
            .filter(|s| !s.is_empty()),
        genres: show.genres,
        rating: show
            .rating
            .and_then(|r| r.average)
            .map(|v| format!("{v:.1}")),
        duration: show.average_runtime.or(show.runtime),
        director: None,
        writer: None,
    })
}

// ---------------------------------------------------------------------------
// Cinemeta Client
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(untagged)]
enum StringOrVec {
    One(String),
    Many(Vec<String>),
}

impl StringOrVec {
    fn into_joined(self) -> Option<String> {
        match self {
            StringOrVec::One(s) => clean_non_empty(Some(s)),
            StringOrVec::Many(v) => {
                let items: Vec<String> = v
                    .into_iter()
                    .filter_map(|s| clean_non_empty(Some(s)))
                    .collect();
                if items.is_empty() {
                    None
                } else {
                    Some(items.join(", "))
                }
            }
        }
    }
}

#[derive(Deserialize)]
struct CinemetaCatalogResponse {
    #[serde(default)]
    metas: Vec<CinemetaCatalogEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CinemetaCatalogEntry {
    id: Option<String>,
    name: Option<String>,
    release_info: Option<String>,
}

#[derive(Deserialize)]
struct CinemetaMetaResponse {
    meta: Option<CinemetaMeta>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CinemetaMeta {
    id: Option<String>,
    imdb_id: Option<String>,
    #[serde(rename = "moviedb_id")]
    moviedb_id: Option<i64>,
    name: Option<String>,
    background: Option<String>,
    logo: Option<String>,
    description: Option<String>,
    #[serde(default)]
    genre: Vec<String>,
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    cast: Vec<String>,
    director: Option<StringOrVec>,
    writer: Option<StringOrVec>,
    imdb_rating: Option<serde_json::Value>,
    runtime: Option<serde_json::Value>,
    app_extras: Option<CinemetaAppExtras>,
}

#[derive(Deserialize)]
struct CinemetaAppExtras {
    #[serde(default)]
    cast: Vec<CinemetaExtraCast>,
}

#[derive(Deserialize)]
struct CinemetaExtraCast {
    name: Option<String>,
    character: Option<String>,
    photo: Option<String>,
}

struct CinemetaOutcome {
    matched_title: Option<String>,
    metadata: PartialMetadata,
}

async fn fetch_cinemeta(
    client: &reqwest::Client,
    title: &str,
    year: Option<i32>,
    kind: &str,
    imdb_id: Option<&str>,
) -> Option<CinemetaOutcome> {
    let target_id = if let Some(id) = imdb_id {
        id.to_string()
    } else {
        if title.trim().is_empty() {
            return None;
        }
        let search_url = format!(
            "https://v3-cinemeta.strem.io/catalog/{kind}/top/search={}.json",
            percent_encode(title)
        );
        let resp = match client.get(&search_url).timeout(REQUEST_TIMEOUT).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                debug!("Cinemeta catalog {kind} returned {} for '{title}'", r.status());
                return None;
            }
            Err(err) => {
                debug!("Cinemeta catalog {kind} request failed for '{title}': {err}");
                return None;
            }
        };
        let catalog: CinemetaCatalogResponse = resp.json().await.ok()?;
        pick_best_catalog_id(title, year, &catalog.metas)?
    };

    let meta_url = format!(
        "https://v3-cinemeta.strem.io/meta/{kind}/{}.json",
        percent_encode(&target_id)
    );
    let resp = match client.get(&meta_url).timeout(REQUEST_TIMEOUT).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("Cinemeta meta {kind}/{target_id} returned {}", r.status());
            return None;
        }
        Err(err) => {
            debug!("Cinemeta meta {kind}/{target_id} failed: {err}");
            return None;
        }
    };

    let wrapper: CinemetaMetaResponse = resp.json().await.ok()?;
    let meta = wrapper.meta?;

    let matched_title = clean_non_empty(meta.name);
    let mut actors: Vec<EnrichedActor> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();

    if let Some(extras) = meta.app_extras {
        for entry in extras.cast {
            if let Some(name) = clean_non_empty(entry.name) {
                let key = normalize_name_key(&name);
                if seen_names.insert(key) {
                    actors.push(EnrichedActor {
                        name,
                        role: clean_non_empty(entry.character),
                        image_url: clean_non_empty(entry.photo).map(upgrade_https),
                    });
                }
            }
        }
    }

    for name in meta.cast {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = normalize_name_key(trimmed);
        if seen_names.insert(key) {
            actors.push(EnrichedActor {
                name: trimmed.to_string(),
                role: None,
                image_url: None,
            });
        }
    }

    let genres = if !meta.genres.is_empty() {
        meta.genres
    } else {
        meta.genre
    };

    let resolved_imdb = clean_non_empty(meta.imdb_id)
        .or_else(|| clean_non_empty(meta.id).filter(|id| id.starts_with("tt")));

    Some(CinemetaOutcome {
        matched_title,
        metadata: PartialMetadata {
            actors,
            backdrop_url: clean_non_empty(meta.background).map(upgrade_https),
            logo_url: clean_non_empty(meta.logo).map(upgrade_https),
            imdb_id: resolved_imdb,
            tmdb_id: meta.moviedb_id,
            description: clean_non_empty(meta.description),
            genres,
            rating: parse_rating_value(meta.imdb_rating),
            duration: parse_runtime_minutes(meta.runtime),
            director: meta.director.and_then(|d| d.into_joined()),
            writer: meta.writer.and_then(|w| w.into_joined()),
        },
    })
}

fn pick_best_catalog_id(
    query: &str,
    year: Option<i32>,
    entries: &[CinemetaCatalogEntry],
) -> Option<String> {
    let q_norm = normalize_title_for_match(query);
    if q_norm.is_empty() {
        return entries.first().and_then(|e| clean_non_empty(e.id.clone()));
    }

    let mut best_id: Option<String> = None;
    let mut best_score = i32::MIN;

    for (idx, entry) in entries.iter().enumerate() {
        let Some(id) = clean_non_empty(entry.id.clone()) else {
            continue;
        };
        let Some(name) = clean_non_empty(entry.name.clone()) else {
            continue;
        };
        let c_norm = normalize_title_for_match(&name);
        let mut score = title_similarity_score(&q_norm, &c_norm);

        if let Some(target_year) = year {
            if let Some(ref rel) = entry.release_info {
                if release_info_matches_year(rel, target_year) {
                    score += 50;
                } else if let Some(rel_year) = extract_year_from_title(rel) {
                    if (rel_year - target_year).abs() > 2 {
                        score -= 20;
                    }
                }
            }
        }

        // Slight preference for higher-ranked Cinemeta results when tied.
        score -= (idx as i32).min(10);

        if score > best_score {
            best_score = score;
            best_id = Some(id);
        }
    }

    if best_score >= 30 {
        best_id
    } else {
        None
    }
}

fn pick_best_cinemeta(
    query: &str,
    movie: Option<CinemetaOutcome>,
    series: Option<CinemetaOutcome>,
    has_tvmaze_match: bool,
) -> Option<PartialMetadata> {
    match (movie, series) {
        (Some(m), None) => Some(m.metadata),
        (None, Some(s)) => Some(s.metadata),
        (None, None) => None,
        (Some(m), Some(s)) => {
            if has_tvmaze_match {
                return Some(s.metadata);
            }
            let q_norm = normalize_title_for_match(query);
            let m_score = m
                .matched_title
                .as_deref()
                .map(|t| title_similarity_score(&q_norm, &normalize_title_for_match(t)))
                .unwrap_or(0);
            let s_score = s
                .matched_title
                .as_deref()
                .map(|t| title_similarity_score(&q_norm, &normalize_title_for_match(t)))
                .unwrap_or(0);
            if s_score > m_score {
                Some(s.metadata)
            } else {
                Some(m.metadata)
            }
        }
    }
}

fn release_info_matches_year(release_info: &str, target: i32) -> bool {
    let target_str = target.to_string();
    if release_info.contains(&target_str) {
        return true;
    }
    // Handle ranges like "2018-2023" or "2018–2023".
    let nums: Vec<i32> = release_info
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| p.len() == 4)
        .filter_map(|p| p.parse::<i32>().ok())
        .collect();
    if nums.len() >= 2 {
        return target >= nums[0] && target <= nums[1];
    }
    false
}

fn title_similarity_score(a: &str, b: &str) -> i32 {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    if a == b {
        return 100;
    }
    let mut score = 0;
    if b.starts_with(a) || a.starts_with(b) {
        score += 45;
    } else if b.contains(a) || a.contains(b) {
        score += 30;
    }

    let a_words: HashSet<&str> = a.split_whitespace().collect();
    let b_words: HashSet<&str> = b.split_whitespace().collect();
    if !a_words.is_empty() && !b_words.is_empty() {
        let overlap = a_words.intersection(&b_words).count();
        let denom = a_words.len().max(b_words.len());
        score += ((overlap * 35) / denom) as i32;
    }
    score
}

fn parse_rating_value(val: Option<serde_json::Value>) -> Option<String> {
    match val? {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed == "N/A" {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        serde_json::Value::Number(n) => n.as_f64().map(|f| format!("{f:.1}")),
        _ => None,
    }
}

fn parse_runtime_minutes(val: Option<serde_json::Value>) -> Option<i32> {
    match val? {
        serde_json::Value::Number(n) => n.as_i64().and_then(|v| i32::try_from(v).ok()),
        serde_json::Value::String(s) => parse_runtime_str(&s),
        _ => None,
    }
}

fn parse_runtime_str(raw: &str) -> Option<i32> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if let Ok(mins) = lower.parse::<i32>() {
        return (mins > 0).then_some(mins);
    }

    let mut total_mins = 0i32;
    let mut matched_unit = false;
    let mut num_buf = String::new();

    for ch in lower.chars() {
        if ch.is_ascii_digit() {
            num_buf.push(ch);
        } else if !num_buf.is_empty() {
            if let Ok(n) = num_buf.parse::<i32>() {
                if ch == 'h' {
                    total_mins += n * 60;
                    matched_unit = true;
                } else if ch == 'm' {
                    total_mins += n;
                    matched_unit = true;
                }
            }
            num_buf.clear();
        }
    }

    if matched_unit && total_mins > 0 {
        return Some(total_mins);
    }

    // Fallback: first positive integer in string like "148 min".
    for part in lower.split(|c: char| !c.is_ascii_digit()) {
        if let Ok(n) = part.parse::<i32>() {
            if n > 0 {
                return Some(n);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Wikipedia Cast & Portrait & Bio Clients
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct WikiQueryResponse {
    query: Option<WikiQueryBody>,
}

#[derive(Deserialize)]
struct WikiQueryBody {
    #[serde(default)]
    normalized: Vec<WikiTitleMap>,
    #[serde(default)]
    redirects: Vec<WikiTitleMap>,
    #[serde(default)]
    pages: HashMap<String, WikiPage>,
    #[serde(default)]
    search: Vec<WikiSearchHit>,
}

#[derive(Deserialize)]
struct WikiTitleMap {
    from: String,
    to: String,
}

#[derive(Deserialize)]
struct WikiPage {
    title: Option<String>,
    thumbnail: Option<WikiImageRef>,
    extract: Option<String>,
}

#[derive(Deserialize)]
struct WikiSearchHit {
    title: String,
}

#[derive(Deserialize)]
struct WikiImageRef {
    source: Option<String>,
}

async fn fetch_wikipedia_portraits(
    client: &reqwest::Client,
    actor_names: &[String],
) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if actor_names.is_empty() {
        return out;
    }

    let titles_param = actor_names
        .iter()
        .take(MAX_ACTORS)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("|");

    if titles_param.is_empty() {
        return out;
    }

    let url = format!(
        "https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=240&titles={}",
        percent_encode(&titles_param)
    );

    let resp = match client.get(&url).timeout(REQUEST_TIMEOUT).send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            debug!("Wikipedia pageimages returned {}", r.status());
            return out;
        }
        Err(err) => {
            debug!("Wikipedia pageimages request failed: {err}");
            return out;
        }
    };

    let parsed: WikiQueryResponse = match resp.json().await {
        Ok(p) => p,
        Err(_) => return out,
    };
    let Some(body) = parsed.query else {
        return out;
    };

    let mut alias_map: HashMap<String, String> = HashMap::new();
    for entry in body.normalized.into_iter().chain(body.redirects) {
        alias_map.insert(entry.from, entry.to);
    }

    let mut page_thumbs: HashMap<String, String> = HashMap::new();
    for page in body.pages.into_values() {
        if let (Some(title), Some(thumb)) = (page.title, page.thumbnail.and_then(|t| t.source)) {
            if !thumb.trim().is_empty() {
                page_thumbs.insert(title, upgrade_https(thumb));
            }
        }
    }

    for input_name in actor_names {
        let mut cur = input_name.trim().to_string();
        for _ in 0..4 {
            if let Some(next) = alias_map.get(&cur) {
                cur = next.clone();
            } else {
                break;
            }
        }
        if let Some(thumb) = page_thumbs
            .get(&cur)
            .or_else(|| page_thumbs.get(input_name.trim()))
        {
            out.insert(normalize_name_key(input_name), thumb.clone());
        }
    }

    out
}

async fn fetch_wikipedia_cast_roles(
    client: &reqwest::Client,
    title: &str,
    year: Option<i32>,
    kind: MediaKind,
) -> Vec<(String, String)> {
    let suffix = match kind {
        MediaKind::Series => "TV series",
        MediaKind::Movie => "film",
        MediaKind::Unknown => "film",
    };
    let query = match year {
        Some(y) => format!("\"{title}\" {y} {suffix}"),
        None => format!("\"{title}\" {suffix}"),
    };

    let url = format!(
        "https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&generator=search&gsrsearch={}&gsrlimit=2&prop=extracts&explaintext=1&exsectionformat=plain",
        percent_encode(&query)
    );

    let resp = match client.get(&url).timeout(REQUEST_TIMEOUT).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let parsed: WikiQueryResponse = match resp.json().await {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    let Some(body) = parsed.query else {
        return Vec::new();
    };

    let target_norm = normalize_title_for_match(title);
    let mut best_extract: Option<String> = None;
    let mut best_score = i32::MIN;

    for page in body.pages.into_values() {
        let Some(page_title) = page.title else {
            continue;
        };
        let Some(extract) = page.extract else {
            continue;
        };
        let base_page_title = page_title
            .split('(')
            .next()
            .unwrap_or(&page_title)
            .trim();
        let score = title_similarity_score(&target_norm, &normalize_title_for_match(base_page_title));
        if score > best_score {
            best_score = score;
            best_extract = Some(extract);
        }
    }

    if best_score < 35 {
        return Vec::new();
    }

    best_extract
        .map(|text| parse_wikipedia_cast_extract(&text))
        .unwrap_or_default()
}

/// Parses `"Actor as Character"` (and `"Actor – Character"` inside Cast sections) from Wikipedia plaintext extracts.
pub fn parse_wikipedia_cast_extract(extract: &str) -> Vec<(String, String)> {
    let mut results = Vec::new();
    let mut in_cast_section = false;

    for raw_line in extract.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        // Plaintext section headings from exsectionformat=plain appear as standalone short lines.
        let lower_line = line.to_ascii_lowercase();
        if is_cast_heading(&lower_line) {
            in_cast_section = true;
            continue;
        }
        if in_cast_section && is_non_cast_heading(&lower_line) {
            in_cast_section = false;
            continue;
        }

        let cleaned_line = line
            .trim_start_matches(['*', '-', '•', ' '])
            .trim();

        if let Some((actor, role)) = parse_actor_as_role_line(cleaned_line, in_cast_section) {
            results.push((actor, role));
            if results.len() >= MAX_ACTORS {
                break;
            }
        }
    }

    results
}

fn is_cast_heading(lower: &str) -> bool {
    matches!(
        lower,
        "cast" | "main cast" | "cast and characters" | "voice cast" | "starring" | "recurring cast"
    )
}

fn is_non_cast_heading(lower: &str) -> bool {
    matches!(
        lower,
        "plot"
            | "synopsis"
            | "production"
            | "development"
            | "filming"
            | "music"
            | "release"
            | "reception"
            | "critical response"
            | "box office"
            | "accolades"
            | "awards"
            | "episodes"
            | "references"
            | "external links"
            | "see also"
            | "soundtrack"
            | "sequel"
            | "legacy"
    )
}

fn parse_actor_as_role_line(line: &str, in_cast_section: bool) -> Option<(String, String)> {
    if let Some(idx) = line.find(" as ") {
        let actor_raw = line[..idx].trim();
        let role_raw = line[idx + 4..].trim();
        return validate_actor_role_pair(actor_raw, role_raw);
    }

    if in_cast_section {
        for sep in [" – ", " — ", ": "] {
            if let Some(idx) = line.find(sep) {
                let actor_raw = line[..idx].trim();
                let role_raw = line[idx + sep.len()..].trim();
                if let Some(pair) = validate_actor_role_pair(actor_raw, role_raw) {
                    return Some(pair);
                }
            }
        }
    }

    None
}

fn validate_actor_role_pair(actor_raw: &str, role_raw: &str) -> Option<(String, String)> {
    let actor = strip_citations(actor_raw)
        .trim_matches(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .to_string();
    if actor.len() < 3 || actor.len() > 50 {
        return None;
    }
    if actor.chars().next().is_none_or(|c| !c.is_uppercase()) {
        return None;
    }
    let words: Vec<&str> = actor.split_whitespace().collect();
    if words.is_empty() || words.len() > 5 {
        return None;
    }
    let first_lower = words[0].to_ascii_lowercase();
    if matches!(
        first_lower.as_str(),
        "the"
            | "in"
            | "on"
            | "at"
            | "he"
            | "she"
            | "it"
            | "they"
            | "this"
            | "that"
            | "when"
            | "while"
            | "after"
            | "before"
            | "during"
            | "meanwhile"
            | "also"
            | "later"
    ) {
        return None;
    }

    let mut role = strip_citations(role_raw);
    // Trim parenthetical notes or long trailing descriptions like ", a former detective..."
    if let Some(paren_idx) = role.find('(') {
        let before = role[..paren_idx].trim();
        if !before.is_empty() {
            role = before.to_string();
        }
    }
    if let Some(comma_idx) = role.find(", ") {
        let after = role[comma_idx + 2..].to_ascii_lowercase();
        if after.starts_with("a ")
            || after.starts_with("an ")
            || after.starts_with("the ")
            || after.starts_with("who ")
            || role.len() > 45
        {
            role = role[..comma_idx].trim().to_string();
        }
    }
    role = role
        .trim_matches(|c: char| c == '.' || c == ',' || c == ';' || c == ':' || c.is_whitespace())
        .to_string();

    if role.is_empty() || role.len() > 70 {
        return None;
    }
    Some((actor, role))
}

fn strip_citations(input: &str) -> String {
    strip_bracket_groups(input, '[', ']')
}

#[derive(Deserialize)]
struct WikiRestSummary {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    title: Option<String>,
    extract: Option<String>,
    thumbnail: Option<WikiImageRef>,
    originalimage: Option<WikiImageRef>,
    content_urls: Option<WikiContentUrls>,
}

#[derive(Deserialize)]
struct WikiContentUrls {
    desktop: Option<WikiDesktopUrl>,
}

#[derive(Deserialize)]
struct WikiDesktopUrl {
    page: Option<String>,
}

impl WikiRestSummary {
    fn is_disambiguation(&self) -> bool {
        self.kind
            .as_deref()
            .is_some_and(|k| k.eq_ignore_ascii_case("disambiguation"))
    }

    fn page_url(&self) -> Option<String> {
        self.content_urls
            .as_ref()
            .and_then(|c| c.desktop.as_ref())
            .and_then(|d| clean_non_empty(d.page.clone()))
    }

    fn into_actor_bio(self, fallback_name: &str) -> ActorBioResult {
        let page_url = self.page_url();
        let name = clean_non_empty(self.title).unwrap_or_else(|| fallback_name.to_string());
        let image_url = self
            .thumbnail
            .and_then(|t| clean_non_empty(t.source))
            .or_else(|| self.originalimage.and_then(|o| clean_non_empty(o.source)))
            .map(upgrade_https);
        let summary = clean_non_empty(self.extract);

        ActorBioResult {
            name,
            image_url,
            summary,
            page_url,
        }
    }
}

async fn fetch_wiki_summary(
    client: &reqwest::Client,
    slug: &str,
) -> Result<Option<WikiRestSummary>, String> {
    let url = format!(
        "https://en.wikipedia.org/api/rest_v1/page/summary/{}",
        percent_encode(slug)
    );
    let resp = client
        .get(&url)
        .timeout(REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("Failed to reach Wikipedia: {e}"))?;

    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!("Wikipedia returned status {}", resp.status()));
    }

    let summary: WikiRestSummary = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Wikipedia response: {e}"))?;
    Ok(Some(summary))
}

async fn search_wiki_person_title(client: &reqwest::Client, query: &str) -> Option<String> {
    let url = format!(
        "https://en.wikipedia.org/w/api.php?action=query&format=json&list=search&srsearch={}&srlimit=3",
        percent_encode(query)
    );
    let resp = client.get(&url).timeout(REQUEST_TIMEOUT).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let parsed: WikiQueryResponse = resp.json().await.ok()?;
    parsed
        .query?
        .search
        .into_iter()
        .map(|h| h.title)
        .find(|t| !t.trim().is_empty())
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn clean_non_empty(opt: Option<String>) -> Option<String> {
    opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn upgrade_https(url: String) -> String {
    if let Some(rest) = url.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        url
    }
}

fn normalize_name_key(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn normalize_title_for_match(title: &str) -> String {
    title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c.is_whitespace() {
                c.to_ascii_lowercase()
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_html_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            b' ' => out.push_str("%20"),
            b => {
                out.push('%');
                out.push(hex_digit(b >> 4));
                out.push(hex_digit(b & 0x0f));
            }
        }
    }
    out
}

fn hex_digit(n: u8) -> char {
    match n {
        0..=9 => (b'0' + n) as char,
        10..=15 => (b'A' + (n - 10)) as char,
        _ => '0',
    }
}

#[derive(Deserialize)]
struct UnifiedCatalogMeta {
    id: Option<String>,
    name: Option<String>,
    poster: Option<String>,
    #[serde(rename = "releaseInfo")]
    release_info: Option<String>,
    #[serde(rename = "imdbRating")]
    imdb_rating: Option<serde_json::Value>,
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    genre: Vec<String>,
}

#[derive(Deserialize)]
struct UnifiedCatalogResponse {
    #[serde(default)]
    metas: Vec<UnifiedCatalogMeta>,
}

const UNIFIED_HOME_TTL: Duration = Duration::from_secs(30 * 60);

fn is_kids_friendly_genres(genres: &[String]) -> bool {
    if genres.is_empty() {
        return false;
    }
    let blocked = ["horror", "thriller", "crime", "adult", "erotica", "war", "mystery"];
    let lower: Vec<String> = genres.iter().map(|g| g.to_ascii_lowercase()).collect();
    if lower.iter().any(|g| blocked.iter().any(|b| g.contains(b))) {
        return false;
    }
    let allowed = ["animation", "family", "kids", "children", "comedy", "adventure", "fantasy"];
    lower.iter().any(|g| allowed.iter().any(|a| g.contains(a)))
}

pub(crate) fn parse_unified_catalog_json(
    json_str: &str,
    media_type: &str,
    kids_mode: bool,
) -> Vec<SearchItem> {
    let Ok(parsed) = serde_json::from_str::<UnifiedCatalogResponse>(json_str) else {
        return Vec::new();
    };
    let tv_type = if media_type == "series" {
        "TvSeries"
    } else {
        "Movie"
    };
    let mut items = Vec::new();
    for meta in parsed.metas {
        let Some(id) = clean_non_empty(meta.id) else {
            continue;
        };
        let Some(name) = clean_non_empty(meta.name) else {
            continue;
        };
        let genres = if !meta.genres.is_empty() {
            meta.genres
        } else {
            meta.genre
        };
        if kids_mode && !is_kids_friendly_genres(&genres) {
            continue;
        }
        let year = meta
            .release_info
            .as_deref()
            .and_then(|s| s.get(..4))
            .and_then(|y| y.parse::<i32>().ok())
            .filter(|&y| (1900..=2100).contains(&y));
        let rating = parse_rating_value(meta.imdb_rating)
            .and_then(|r| r.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0);

        items.push(SearchItem {
            name,
            url: format!("cinemeta:{media_type}:{id}"),
            api_name: "__unified__".to_string(),
            tv_type: Some(tv_type.to_string()),
            poster_url: clean_non_empty(meta.poster).map(upgrade_https),
            poster_headers: None,
            year,
            quality: None,
            rating,
            dub_status: None,
        });
        if items.len() >= 24 {
            break;
        }
    }
    items
}

async fn fetch_unified_section(
    client: &reqwest::Client,
    url: &str,
    section_name: &str,
    media_type: &str,
    kids_mode: bool,
) -> Option<HomePageSection> {
    let resp = client.get(url).timeout(REQUEST_TIMEOUT).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    let items = parse_unified_catalog_json(&text, media_type, kids_mode);
    if items.is_empty() {
        return None;
    }
    Some(HomePageSection {
        name: section_name.to_string(),
        items,
        is_horizontal: true,
    })
}

/// Fetches a cross-provider Unified Home discovery catalog from Cinemeta with 30-min caching.
pub async fn get_unified_home_catalog_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    kids_mode: bool,
) -> HomePageResponse {
    let key = if kids_mode { "kids" } else { "all" };
    {
        let now = Instant::now();
        let mut guard = cache
            .unified_home
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(key) {
            if entry.expires_at > now {
                return entry.value.clone();
            }
        }
        guard.remove(key);
    }

    let (m_top, s_top, m_rate, s_rate) = tokio::join!(
        fetch_unified_section(
            client,
            "https://v3-cinemeta.strem.io/catalog/movie/top.json",
            if kids_mode { "Family & Kids Movies" } else { "Trending Movies" },
            "movie",
            kids_mode,
        ),
        fetch_unified_section(
            client,
            "https://v3-cinemeta.strem.io/catalog/series/top.json",
            if kids_mode { "Kids & Animated Series" } else { "Popular Series" },
            "series",
            kids_mode,
        ),
        fetch_unified_section(
            client,
            "https://v3-cinemeta.strem.io/catalog/movie/imdbRating.json",
            "Top Rated Movies",
            "movie",
            kids_mode,
        ),
        fetch_unified_section(
            client,
            "https://v3-cinemeta.strem.io/catalog/series/imdbRating.json",
            "Top Rated Series",
            "series",
            kids_mode,
        ),
    );

    let sections: Vec<HomePageSection> = [m_top, s_top, m_rate, s_rate]
        .into_iter()
        .flatten()
        .collect();
    let response = HomePageResponse {
        sections,
        has_next: false,
    };

    if !response.sections.is_empty() {
        let mut guard = cache
            .unified_home
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        guard.insert(
            key.to_string(),
            CacheEntry {
                value: response.clone(),
                expires_at: Instant::now() + UNIFIED_HOME_TTL,
            },
        );
    }

    response
}

fn filter_out_title_and_seen(
    items: Vec<SearchItem>,
    exclude_title_norm: &str,
    seen_titles: &mut HashSet<String>,
    limit: usize,
) -> Vec<SearchItem> {
    let mut out = Vec::new();
    for item in items {
        let norm = normalize_title_for_match(&item.name);
        if norm.is_empty() || norm == exclude_title_norm {
            continue;
        }
        if !seen_titles.insert(norm) {
            continue;
        }
        out.push(item);
        if out.len() >= limit {
            break;
        }
    }
    out
}

async fn fetch_genre_shelf(
    client: &reqwest::Client,
    media_type: &str,
    genre: &str,
    title: String,
    subtitle: String,
    kids_mode: bool,
) -> Option<(String, String, Vec<SearchItem>)> {
    let url = format!(
        "https://v3-cinemeta.strem.io/catalog/{media_type}/top/genre={}.json",
        percent_encode(genre)
    );
    let resp = client.get(&url).timeout(REQUEST_TIMEOUT).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    let items = parse_unified_catalog_json(&text, media_type, kids_mode);
    if items.is_empty() {
        return None;
    }
    Some((title, subtitle, items))
}

/// Fetches multi-section genre & era recommendations from Cinemeta with 30-min caching,
/// excluding the current title and deduplicating across shelves.
#[allow(clippy::too_many_arguments)]
pub async fn get_smart_recommendations_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    title: &str,
    tv_type: Option<&str>,
    genres: &[String],
    _actors: &[String],
    year: Option<i32>,
    kids_mode: bool,
) -> Vec<RecommendationShelf> {
    let type_lc = tv_type.unwrap_or_default().to_ascii_lowercase();
    let media_type = if type_lc.contains("series")
        || type_lc.contains("tv")
        || type_lc.contains("anime")
        || type_lc.contains("drama")
    {
        "series"
    } else {
        "movie"
    };
    let clean_genres: Vec<String> = genres
        .iter()
        .map(|g| g.trim().to_string())
        .filter(|g| !g.is_empty())
        .take(2)
        .collect();
    let key = format!(
        "{}|{}|{}|{}|{}",
        normalize_title_for_match(title),
        media_type,
        clean_genres.join(",").to_ascii_lowercase(),
        year.unwrap_or(0),
        kids_mode
    );
    {
        let now = Instant::now();
        let mut guard = cache.smart_recs.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(&key) {
            if entry.expires_at > now {
                return entry.value.clone();
            }
        }
        guard.remove(&key);
    }

    let primary_genre = clean_genres
        .first()
        .cloned()
        .unwrap_or_else(|| if kids_mode { "Family".to_string() } else { "Action".to_string() });
    let secondary_genre = clean_genres.get(1).cloned();

    let rated_url = format!(
        "https://v3-cinemeta.strem.io/catalog/{media_type}/imdbRating.json"
    );
    let (primary_res, secondary_res, rated_res) = tokio::join!(
        fetch_genre_shelf(
            client,
            media_type,
            &primary_genre,
            format!("More {primary_genre} Picks"),
            format!("Popular {primary_genre} titles similar to {title}"),
            kids_mode,
        ),
        async {
            if let Some(ref g2) = secondary_genre {
                fetch_genre_shelf(
                    client,
                    media_type,
                    g2,
                    format!("{g2} Favorites"),
                    format!("Top trending {g2} releases"),
                    kids_mode,
                )
                .await
            } else {
                None
            }
        },
        fetch_unified_section(
            client,
            &rated_url,
            "Critically Acclaimed",
            media_type,
            kids_mode,
        ),
    );

    let exclude_norm = normalize_title_for_match(title);
    let mut seen_titles = HashSet::new();
    let mut shelves = Vec::new();

    if let Some((t, sub, raw)) = primary_res {
        let items = filter_out_title_and_seen(raw, &exclude_norm, &mut seen_titles, 14);
        if !items.is_empty() {
            shelves.push(RecommendationShelf {
                title: t,
                subtitle: sub,
                items,
            });
        }
    }

    if let Some((t, sub, raw)) = secondary_res {
        let items = filter_out_title_and_seen(raw, &exclude_norm, &mut seen_titles, 14);
        if !items.is_empty() {
            shelves.push(RecommendationShelf {
                title: t,
                subtitle: sub,
                items,
            });
        }
    }

    if let Some(sec) = rated_res {
        let era_items: Vec<SearchItem> = if let Some(y) = year {
            let matching: Vec<SearchItem> = sec
                .items
                .iter()
                .filter(|it| it.year.map(|iy| (iy - y).abs() <= 8).unwrap_or(false))
                .cloned()
                .collect();
            if matching.len() >= 6 { matching } else { sec.items }
        } else {
            sec.items
        };
        let items = filter_out_title_and_seen(era_items, &exclude_norm, &mut seen_titles, 14);
        if !items.is_empty() {
            shelves.push(RecommendationShelf {
                title: if let Some(y) = year {
                    format!("Top Rated Around {y}")
                } else {
                    "Critically Acclaimed".to_string()
                },
                subtitle: "Highest-rated picks across catalogs".to_string(),
                items,
            });
        }
    }

    if !shelves.is_empty() {
        let mut guard = cache.smart_recs.lock().unwrap_or_else(|p| p.into_inner());
        guard.insert(
            key,
            CacheEntry {
                value: shelves.clone(),
                expires_at: Instant::now() + UNIFIED_HOME_TTL,
            },
        );
    }

    shelves
}

// ---------------------------------------------------------------------------
// Airing Calendar (TVMaze + AniList, login-free)
// ---------------------------------------------------------------------------

pub type AiringCandidate = (
    String,         // api_name
    String,         // media_url
    String,         // title
    Option<String>, // poster_url
    Option<String>, // tv_type
    String,         // status
);

pub fn parse_tvmaze_airing_json(
    json: &str,
    api_name: &str,
    media_url: &str,
    title: &str,
    poster_url: Option<&str>,
    status: &str,
    now_epoch_secs: i64,
) -> Option<AiringCalendarItem> {
    let val: serde_json::Value = serde_json::from_str(json).ok()?;
    let network = val
        .get("network")
        .and_then(|n| n.get("name"))
        .or_else(|| val.get("webChannel").and_then(|n| n.get("name")))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let fallback_poster = val
        .get("image")
        .and_then(|img| img.get("medium").or_else(|| img.get("original")))
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let embedded = val.get("_embedded")?;
    let next_ep = embedded.get("nextepisode");
    let prev_ep = embedded.get("previousepisode");

    struct ParsedAirEpisode {
        name: Option<String>,
        season: Option<i32>,
        number: Option<i32>,
        air_date: Option<String>,
        air_stamp: Option<i64>,
    }

    let parse_ep = |ep: &serde_json::Value| -> ParsedAirEpisode {
        let name = ep.get("name").and_then(|v| v.as_str()).map(str::to_string);
        let season = ep.get("season").and_then(|v| v.as_i64()).map(|n| n as i32);
        let number = ep.get("number").and_then(|v| v.as_i64()).map(|n| n as i32);
        let air_date = ep.get("airdate").and_then(|v| v.as_str()).map(str::to_string);
        let air_stamp = ep
            .get("airstamp")
            .and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.timestamp());
        ParsedAirEpisode {
            name,
            season,
            number,
            air_date,
            air_stamp,
        }
    };

    if let Some(ep) = next_ep.filter(|v| v.is_object()) {
        let parsed = parse_ep(ep);
        let days_until = parsed.air_stamp.map(|ts| {
            let diff = ts - now_epoch_secs;
            if diff <= 0 {
                0
            } else {
                (diff + 86_399) / 86_400
            }
        });
        let is_new_recent = days_until.is_some_and(|d| d == 0);
        return Some(AiringCalendarItem {
            api_name: api_name.to_string(),
            media_url: media_url.to_string(),
            title: title.to_string(),
            poster_url: poster_url.map(str::to_string).or(fallback_poster),
            status: status.to_string(),
            next_episode_name: parsed.name,
            season: parsed.season,
            episode: parsed.number,
            air_date: parsed.air_date,
            air_stamp: parsed.air_stamp,
            days_until,
            network,
            source: "tvmaze".to_string(),
            is_new_recent,
        });
    }

    if let Some(ep) = prev_ep.filter(|v| v.is_object()) {
        let parsed = parse_ep(ep);
        if let Some(ts) = parsed.air_stamp {
            let age_secs = now_epoch_secs - ts;
            if (0..=172_800).contains(&age_secs) {
                return Some(AiringCalendarItem {
                    api_name: api_name.to_string(),
                    media_url: media_url.to_string(),
                    title: title.to_string(),
                    poster_url: poster_url.map(str::to_string).or(fallback_poster),
                    status: status.to_string(),
                    next_episode_name: parsed.name,
                    season: parsed.season,
                    episode: parsed.number,
                    air_date: parsed.air_date,
                    air_stamp: Some(ts),
                    days_until: Some(0),
                    network,
                    source: "tvmaze".to_string(),
                    is_new_recent: true,
                });
            }
        }
    }

    None
}

async fn fetch_anilist_next_airing(
    client: &reqwest::Client,
    title: &str,
    now_epoch_secs: i64,
) -> Option<(Option<i32>, Option<i64>, Option<String>, Option<String>)> {
    let query = r#"query ($search: String) {
        Media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
            nextAiringEpisode { airingAt episode }
            coverImage { large }
        }
    }"#;
    let body = serde_json::json!({
        "query": query,
        "variables": { "search": title },
    });
    let resp = client
        .post("https://graphql.anilist.co")
        .timeout(REQUEST_TIMEOUT)
        .json(&body)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().await.ok()?;
    let media = val.get("data")?.get("Media")?;
    let next = media.get("nextAiringEpisode")?;
    let airing_at = next.get("airingAt").and_then(|v| v.as_i64())?;
    let ep_num = next.get("episode").and_then(|v| v.as_i64()).map(|n| n as i32);
    let air_date = chrono::DateTime::from_timestamp(airing_at, 0)
        .map(|dt| dt.format("%Y-%m-%d").to_string());
    let cover = media
        .get("coverImage")
        .and_then(|c| c.get("large"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let _ = now_epoch_secs;
    Some((ep_num, Some(airing_at), air_date, cover))
}

pub async fn get_airing_calendar_cached(
    client: &reqwest::Client,
    cache: &MetadataCache,
    candidates: Vec<AiringCandidate>,
) -> Vec<AiringCalendarItem> {
    if candidates.is_empty() {
        return Vec::new();
    }

    let mut seen_titles = HashSet::new();
    let deduped: Vec<AiringCandidate> = candidates
        .into_iter()
        .filter(|(_, _, title, _, _, _)| {
            let cleaned = clean_title(title).to_ascii_lowercase();
            !cleaned.is_empty() && seen_titles.insert(cleaned)
        })
        .take(24)
        .collect();

    let cache_key = deduped
        .iter()
        .map(|(_, _, t, _, _, _)| clean_title(t).to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join("|");

    {
        let now = Instant::now();
        let guard = cache.airing_calendar.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get(&cache_key) {
            if entry.expires_at > now {
                return entry.value.clone();
            }
        }
    }

    let now_epoch = chrono::Utc::now().timestamp();
    let mut out = Vec::new();

    for (api_name, media_url, title, poster_url, tv_type, status) in deduped {
        let cleaned = clean_title(&title);
        let url = format!(
            "https://api.tvmaze.com/singlesearch/shows?q={}&embed[]=nextepisode&embed[]=previousepisode",
            percent_encode(&cleaned)
        );
        let mut item: Option<AiringCalendarItem> = None;
        if let Ok(resp) = client.get(&url).timeout(REQUEST_TIMEOUT).send().await {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    item = parse_tvmaze_airing_json(
                        &text,
                        &api_name,
                        &media_url,
                        &title,
                        poster_url.as_deref(),
                        &status,
                        now_epoch,
                    );
                }
            }
        }

        let is_anime = tv_type
            .as_deref()
            .is_some_and(|t| t.to_ascii_lowercase().contains("anime"));
        if item.is_none() && is_anime {
            if let Some((ep_num, air_stamp, air_date, cover)) =
                fetch_anilist_next_airing(client, &cleaned, now_epoch).await
            {
                let days_until = air_stamp.map(|ts| {
                    let diff = ts - now_epoch;
                    if diff <= 0 {
                        0
                    } else {
                        (diff + 86_399) / 86_400
                    }
                });
                item = Some(AiringCalendarItem {
                    api_name,
                    media_url,
                    title,
                    poster_url: poster_url.or(cover),
                    status,
                    next_episode_name: None,
                    season: None,
                    episode: ep_num,
                    air_date,
                    air_stamp,
                    days_until,
                    network: Some("Anime".to_string()),
                    source: "anilist".to_string(),
                    is_new_recent: days_until.is_some_and(|d| d == 0),
                });
            }
        }

        if let Some(entry) = item {
            out.push(entry);
        }
    }

    out.sort_by(|a, b| {
        b.is_new_recent
            .cmp(&a.is_new_recent)
            .then_with(|| a.days_until.unwrap_or(9999).cmp(&b.days_until.unwrap_or(9999)))
            .then_with(|| a.title.cmp(&b.title))
    });

    let mut guard = cache.airing_calendar.lock().unwrap_or_else(|p| p.into_inner());
    guard.insert(
        cache_key,
        CacheEntry {
            value: out.clone(),
            expires_at: Instant::now() + Duration::from_secs(30 * 60),
        },
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_title_strips_release_noise() {
        assert_eq!(
            clean_title("Dune: Part Two (2024) [1080p] Dual Audio Hindi WEB-DL x264"),
            "Dune: Part Two"
        );
        assert_eq!(
            clean_title("Inception.2010.1080p.BluRay.x265.HEVC"),
            "Inception"
        );
        assert_eq!(clean_title("Breaking Bad S01E01 720p"), "Breaking Bad");
        assert_eq!(clean_title("Hindi Medium (2017)"), "Hindi Medium");
        assert_eq!(clean_title("1917 [4K UHD]"), "1917");
    }

    #[test]
    fn parses_wikipedia_cast_extract() {
        let sample = "\
Plot
Something happens.

Cast
* Timothée Chalamet as Paul Atreides, the young duke of House Atreides[1]
* Zendaya as Chani (a Fremen warrior)
* Rebecca Ferguson – Lady Jessica

Reception
Critics praised it.
";
        let parsed = parse_wikipedia_cast_extract(sample);
        assert_eq!(
            parsed,
            vec![
                ("Timothée Chalamet".to_string(), "Paul Atreides".to_string()),
                ("Zendaya".to_string(), "Chani".to_string()),
                ("Rebecca Ferguson".to_string(), "Lady Jessica".to_string()),
            ]
        );
    }

    #[test]
    fn parses_runtime_variants() {
        assert_eq!(parse_runtime_str("148 min"), Some(148));
        assert_eq!(parse_runtime_str("2h 28m"), Some(148));
        assert_eq!(parse_runtime_str("45m"), Some(45));
    }

    #[test]
    fn merges_existing_and_discovered_actors() {
        let existing = vec!["Actor A".to_string(), "Actor B".to_string()];
        let discovered = vec![
            EnrichedActor {
                name: "Actor B".to_string(),
                role: Some("Hero".to_string()),
                image_url: Some("https://example.com/b.jpg".to_string()),
            },
            EnrichedActor {
                name: "Actor C".to_string(),
                role: Some("Villain".to_string()),
                image_url: None,
            },
        ];
        let merged = merge_actors(&existing, discovered);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].name, "Actor A");
        assert_eq!(merged[1].role.as_deref(), Some("Hero"));
        assert_eq!(merged[2].name, "Actor C");
    }

    #[test]
    fn parses_unified_cinemeta_catalog_and_kids_filter() {
        let sample = r#"{
            "metas": [
                {
                    "id": "tt2948356",
                    "name": "Zootopia",
                    "poster": "http://img.example/z.jpg",
                    "releaseInfo": "2016",
                    "imdbRating": "8.0",
                    "genres": ["Animation", "Family", "Comedy"]
                },
                {
                    "id": "tt1457767",
                    "name": "The Conjuring",
                    "poster": "https://img.example/c.jpg",
                    "releaseInfo": "2013",
                    "imdbRating": "7.5",
                    "genres": ["Horror", "Mystery", "Thriller"]
                }
            ]
        }"#;
        let all = parse_unified_catalog_json(sample, "movie", false);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].api_name, "__unified__");
        assert_eq!(all[0].url, "cinemeta:movie:tt2948356");
        assert_eq!(all[0].poster_url.as_deref(), Some("https://img.example/z.jpg"));
        assert_eq!(all[0].year, Some(2016));

        let kids = parse_unified_catalog_json(sample, "movie", true);
        assert_eq!(kids.len(), 1);
        assert_eq!(kids[0].name, "Zootopia");

        let mut seen = HashSet::new();
        let filtered = filter_out_title_and_seen(all, "zootopia", &mut seen, 10);
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "The Conjuring");
    }

    #[test]
    fn parses_introdb_segments_json() {
        let sample = r#"{
            "imdb_id": "tt0903747",
            "intro": {"start_sec": 2.5, "end_sec": 58.0},
            "recap": {"start_ms": 60000, "end_ms": 95000},
            "outro": {"start_sec": 3431, "end_sec": 3500}
        }"#;
        let segs = parse_introdb_segments_json(sample);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].skip_type, "opening");
        assert_eq!(segs[0].label, "Skip Intro");
        assert_eq!(segs[0].start_secs, 2.5);
        assert_eq!(segs[0].end_secs, 58.0);
        assert_eq!(segs[1].skip_type, "recap");
        assert_eq!(segs[1].start_secs, 60.0);
        assert_eq!(segs[1].end_secs, 95.0);
        assert_eq!(segs[2].skip_type, "ending");
        assert_eq!(segs[2].start_secs, 3431.0);
    }

    #[test]
    fn parses_aniskip_results_json() {
        let sample = r#"{
            "found": true,
            "results": [
                {"skipType": "op", "interval": {"startTime": 28.7, "endTime": 118.7}},
                {"skipType": "recap", "interval": {"startTime": 132.7, "endTime": 201.3}},
                {"skipType": "ed", "interval": {"startTime": 1388.0, "endTime": 1500.0}}
            ]
        }"#;
        let segs = parse_aniskip_results_json(sample);
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0].skip_type, "opening");
        assert_eq!(segs[0].label, "Skip Opening");
        assert_eq!(segs[0].source, "aniskip");
        assert_eq!(segs[1].skip_type, "recap");
        assert_eq!(segs[2].skip_type, "ending");
    }

    #[test]
    fn parses_tvmaze_airing_next_and_recent_episodes() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-30T12:00:00+00:00")
            .unwrap()
            .timestamp();
        let next_json = r#"{
            "name": "Severance",
            "network": {"name": "Apple TV+"},
            "_embedded": {
                "nextepisode": {
                    "name": "The After Hours",
                    "season": 2,
                    "number": 5,
                    "airdate": "2027-01-01",
                    "airstamp": "2027-01-01T12:00:00+00:00"
                }
            }
        }"#;
        let parsed = parse_tvmaze_airing_json(
            next_json,
            "HiCine",
            "https://test/sev",
            "Severance",
            None,
            "watching",
            now,
        )
        .unwrap();
        assert_eq!(parsed.season, Some(2));
        assert_eq!(parsed.episode, Some(5));
        assert_eq!(parsed.days_until, Some(2));
        assert!(!parsed.is_new_recent);
        assert_eq!(parsed.network.as_deref(), Some("Apple TV+"));

        let recent_json = r#"{
            "name": "Solo Show",
            "_embedded": {
                "previousepisode": {
                    "name": "Dropped Yesterday",
                    "season": 1,
                    "number": 3,
                    "airdate": "2026-12-29",
                    "airstamp": "2026-12-29T18:00:00+00:00"
                }
            }
        }"#;
        let recent = parse_tvmaze_airing_json(
            recent_json,
            "HiCine",
            "https://test/solo",
            "Solo Show",
            None,
            "watching",
            now,
        )
        .unwrap();
        assert!(recent.is_new_recent);
        assert_eq!(recent.days_until, Some(0));
    }
}
