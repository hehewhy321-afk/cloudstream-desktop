import { invoke } from '@tauri-apps/api/core';
import {
  DEFAULT_APP_SETTINGS,
  type ActorBioResult,
  type AiringCalendarItem,
  type AppSettings,
  type BackupBundle,
  type CustomCollection,
  type DetectedPlayer,
  type DiscordPresencePayload,
  type DownloadTask,
  type EnrichedMediaMetadata,
  type HomePageResponse,
  type InstalledPlugin,
  type LanSyncHostInfo,
  type LibraryItem,
  type LoadLinksResult,
  type MediaDetails,
  type NativePlayerAvailability,
  type NativePlayerOpenRequest,
  type PluginSettings,
  type ProviderHealthStatus,
  type ProviderInfo,
  type RecommendationShelf,
  type RepoPreview,
  type RepositoryConfig,
  type RuntimeBootState,
  type RuntimeStatus,
  type SearchItem,
  type SitePlugin,
  type SkipSegment,
  type StorageStats,
  type StreamMediaInfo,
  type SuggestedRepo,
  type SyncMergeReport,
  type UpdateCheckResult,
  type UserProfile,
  type WatchProgress,
  type WatchTogetherHostInfo,
} from '../types/cloudstream';

export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Normalizes `cloudstreamrepo://...` and `cs3repo://...` deep-link URLs to `https://...`.
 */
export function normalizeRepoUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('cloudstreamrepo://https://')) {
    return trimmed.slice('cloudstreamrepo://'.length);
  }
  if (trimmed.startsWith('cloudstreamrepo://http://')) {
    return trimmed.slice('cloudstreamrepo://'.length);
  }
  if (trimmed.startsWith('cloudstreamrepo://')) {
    return `https://${trimmed.slice('cloudstreamrepo://'.length)}`;
  }
  if (trimmed.startsWith('cs3repo://https://') || trimmed.startsWith('cs3repo://http://')) {
    return trimmed.slice('cs3repo://'.length);
  }
  if (trimmed.startsWith('cs3repo://')) {
    return `https://${trimmed.slice('cs3repo://'.length)}`;
  }
  return trimmed;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriEnv()) {
    throw new Error(`Tauri runtime unavailable in browser preview (command: ${cmd})`);
  }
  return invoke<T>(cmd, args);
}

// Runtime commands
export async function getRuntimeBootState(): Promise<RuntimeBootState> {
  if (!isTauriEnv()) {
    return { phase: 'ready', message: 'Ready', percent: 100 };
  }
  return call<RuntimeBootState>('get_runtime_boot_state');
}

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauriEnv()) {
    return {
      running: false,
      javaPath: null,
      javaVersion: null,
      jarPath: null,
      loadedPlugins: 0,
      providerCount: 0,
      lastError: 'Browser preview mode — launch via Tauri for JVM .cs3 runtime.',
    };
  }
  return call<RuntimeStatus>('get_runtime_status');
}

export async function restartRuntime(): Promise<RuntimeStatus> {
  return call<RuntimeStatus>('restart_runtime');
}

export async function getRuntimeLogs(): Promise<string[]> {
  if (!isTauriEnv()) return [];
  return call<string[]>('get_runtime_logs');
}

// Repository & Plugin commands
export async function listRepos(): Promise<RepositoryConfig[]> {
  if (!isTauriEnv()) return [];
  return call<RepositoryConfig[]>('list_repos');
}

export async function addRepo(url: string): Promise<RepositoryConfig> {
  return call<RepositoryConfig>('add_repo', { url: normalizeRepoUrl(url) });
}

export async function removeRepo(repoId: string): Promise<void> {
  return call<void>('remove_repo', { repoId });
}

export async function fetchRepoPlugins(repoUrl: string): Promise<SitePlugin[]> {
  return call<SitePlugin[]>('fetch_repo_plugins', {
    repoUrl: normalizeRepoUrl(repoUrl),
  });
}

export async function previewRepo(url: string): Promise<RepoPreview> {
  return call<RepoPreview>('preview_repo', { url: normalizeRepoUrl(url) });
}

export async function fetchSuggestedRepos(): Promise<SuggestedRepo[]> {
  if (!isTauriEnv()) {
    return [
      {
        name: 'raghav repo',
        url: 'cloudstreamrepo://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json',
        rawUrl: 'https://raw.githubusercontent.com/KSHITIJ8473/raghav/builds/repo.json',
        description: 'Default pre-seeded community repository',
        language: 'en',
        iconUrl: null,
      },
    ];
  }
  return call<SuggestedRepo[]>('fetch_suggested_repos');
}

export async function listInstalledPlugins(): Promise<InstalledPlugin[]> {
  if (!isTauriEnv()) return [];
  return call<InstalledPlugin[]>('list_installed_plugins');
}

export async function installPlugin(plugin: SitePlugin): Promise<InstalledPlugin> {
  return call<InstalledPlugin>('install_plugin', { plugin });
}

export async function importLocalCs3(filePath: string): Promise<InstalledPlugin> {
  return call<InstalledPlugin>('import_local_cs3', { filePath });
}

export async function togglePlugin(
  internalName: string,
  enabled: boolean,
): Promise<InstalledPlugin> {
  return call<InstalledPlugin>('toggle_plugin', { internalName, enabled });
}

export async function uninstallPlugin(internalName: string): Promise<void> {
  return call<void>('uninstall_plugin', { internalName });
}

export async function checkPluginUpdates(): Promise<SitePlugin[]> {
  if (!isTauriEnv()) return [];
  return call<SitePlugin[]>('check_plugin_updates');
}

export async function getPluginSettings(pluginId: string): Promise<PluginSettings> {
  if (!isTauriEnv()) {
    return { pluginId, hasCustomSettings: false, providers: [], entries: [] };
  }
  return call<PluginSettings>('get_plugin_settings', { pluginId });
}

export async function savePluginSettings(
  pluginId: string,
  domainOverrides: Record<string, string>,
  entries: Record<string, string>,
): Promise<PluginSettings> {
  return call<PluginSettings>('save_plugin_settings', {
    pluginId,
    domainOverrides,
    entries,
  });
}

// Provider content commands
export async function listProviders(): Promise<ProviderInfo[]> {
  if (!isTauriEnv()) return [];
  return call<ProviderInfo[]>('list_providers');
}

export async function refreshProviders(): Promise<ProviderInfo[]> {
  if (!isTauriEnv()) return [];
  return call<ProviderInfo[]>('refresh_providers');
}

export async function getHomePage(
  apiName: string,
  page = 1,
  requestId?: string,
): Promise<HomePageResponse> {
  return call<HomePageResponse>('get_home_page', {
    apiName,
    page,
    requestId: requestId ?? null,
  });
}

export async function searchProvider(
  apiName: string,
  query: string,
  page = 1,
): Promise<SearchItem[]> {
  return call<SearchItem[]>('search_provider', { apiName, query, page });
}

export async function searchAllProviders(query: string): Promise<SearchItem[]> {
  return call<SearchItem[]>('search_all_providers', { query });
}

export async function getMediaDetails(
  apiName: string,
  url: string,
): Promise<MediaDetails> {
  return call<MediaDetails>('get_media_details', { apiName, url });
}

export async function getStreamLinks(
  apiName: string,
  data: string,
  streamId?: string | null,
): Promise<LoadLinksResult> {
  return call<LoadLinksResult>('get_stream_links', {
    apiName,
    data,
    streamId: streamId ?? null,
  });
}

// Local proxy & streaming commands
export async function createStreamSession(
  url: string,
  referer?: string | null,
  headers?: Record<string, string> | null,
  linkType?: string | null,
): Promise<string> {
  if (!isTauriEnv()) return url;
  return call<string>('create_stream_session', {
    url,
    referer: referer ?? null,
    headers: headers ?? null,
    linkType: linkType ?? null,
  });
}

export async function getCastStreamUrl(
  url: string,
  referer?: string | null,
  headers?: Record<string, string> | null,
  linkType?: string | null,
): Promise<string> {
  if (!isTauriEnv()) return url;
  return call<string>('get_cast_stream_url', {
    url,
    referer: referer ?? null,
    headers: headers ?? null,
    linkType: linkType ?? null,
  });
}

export async function startWatchTogetherHost(
  roomCode?: string | null,
): Promise<WatchTogetherHostInfo> {
  if (!isTauriEnv()) {
    throw new Error('LAN Watch Together hosting requires the desktop app runtime.');
  }
  return call<WatchTogetherHostInfo>('start_watch_together_host', {
    roomCode: roomCode ?? null,
  });
}

export async function probeStreamTracks(
  url: string,
  referer?: string | null,
  headers?: Record<string, string> | null,
): Promise<StreamMediaInfo> {
  if (!isTauriEnv()) {
    return {
      ffmpegAvailable: false,
      audioTracks: [],
      needsAudioTranscode: false,
    };
  }
  return call<StreamMediaInfo>('probe_stream_tracks', {
    url,
    referer: referer ?? null,
    headers: headers ?? null,
  });
}

export async function createSubtitleUrl(
  url: string,
  headers?: Record<string, string> | null,
): Promise<string> {
  if (!isTauriEnv()) return url;
  return call<string>('create_subtitle_url', {
    url,
    headers: headers ?? null,
  });
}

// Native libmpv 4K player commands
export async function nativePlayerAvailable(): Promise<NativePlayerAvailability> {
  if (!isTauriEnv()) {
    return { available: false, path: null, backend: 'libmpv' };
  }
  return call<NativePlayerAvailability>('native_player_available');
}

export async function nativePlayerOpen(
  req: NativePlayerOpenRequest,
): Promise<void> {
  return call<void>('native_player_open', { req });
}

export async function nativePlayerCommand(
  action: string,
  value?: unknown,
): Promise<void> {
  return call<void>('native_player_command', {
    action,
    value: value === undefined ? null : value,
  });
}

export async function nativePlayerClose(): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('native_player_close');
}

export async function releasePlayerMemory(): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('release_player_memory');
}

export async function setWindowFullscreen(fullscreen: boolean): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('set_window_fullscreen', { fullscreen });
}

export async function isWindowFullscreen(): Promise<boolean> {
  if (!isTauriEnv()) return false;
  return call<boolean>('is_window_fullscreen');
}

export async function setWindowPopupMode(enabled: boolean): Promise<boolean> {
  if (!isTauriEnv()) return enabled;
  return call<boolean>('set_window_popup_mode', { enabled });
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('start_window_drag');
}

export async function enrichMediaMetadata(params: {
  title: string;
  year?: number;
  tvType?: string;
  existingActors?: string[];
  imdbId?: string;
}): Promise<EnrichedMediaMetadata> {
  if (!isTauriEnv()) {
    return { actors: [], genres: [] };
  }
  return call<EnrichedMediaMetadata>('enrich_media_metadata', {
    title: params.title,
    year: params.year ?? null,
    tvType: params.tvType ?? null,
    existingActors: params.existingActors ?? null,
    imdbId: params.imdbId ?? null,
  });
}

export async function getActorBio(name: string): Promise<ActorBioResult> {
  if (!isTauriEnv()) {
    return { name };
  }
  return call<ActorBioResult>('get_actor_bio', { name });
}

export async function getSkipSegments(params: {
  title: string;
  tvType?: string | null;
  season?: number | null;
  episode?: number | null;
  durationSecs?: number | null;
  imdbId?: string | null;
  malId?: number | null;
}): Promise<SkipSegment[]> {
  if (!isTauriEnv()) return [];
  return call<SkipSegment[]>('get_skip_segments', {
    title: params.title,
    tvType: params.tvType ?? null,
    season: params.season ?? null,
    episode: params.episode ?? null,
    durationSecs: params.durationSecs ?? null,
    imdbId: params.imdbId ?? null,
    malId: params.malId ?? null,
  });
}

const imageProxyCache = new Map<string, string>();
let cachedProxyBaseUrl: string | null = null;
let proxyBaseUrlPromise: Promise<string | null> | null = null;

function encodeUrlB64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildLocalImageProxyUrl(
  baseUrl: string,
  url: string,
  referer?: string | null,
): string {
  const encodedU = encodeUrlB64(url);
  const trimmedRef = referer?.trim();
  if (trimmedRef) {
    return `${baseUrl}/image?u=${encodedU}&r=${encodeUrlB64(trimmedRef)}`;
  }
  return `${baseUrl}/image?u=${encodedU}`;
}

export function primeProxyBaseUrl(): Promise<string | null> {
  if (!isTauriEnv()) return Promise.resolve(null);
  if (cachedProxyBaseUrl) return Promise.resolve(cachedProxyBaseUrl);
  if (!proxyBaseUrlPromise) {
    proxyBaseUrlPromise = call<string>('get_proxy_base_url')
      .then((base) => {
        const cleaned = typeof base === 'string' ? base.trim().replace(/\/+$/, '') : '';
        if (cleaned) {
          cachedProxyBaseUrl = cleaned;
          return cleaned;
        }
        return null;
      })
      .catch(() => {
        proxyBaseUrlPromise = null;
        return null;
      });
  }
  return proxyBaseUrlPromise;
}

if (typeof window !== 'undefined' && isTauriEnv()) {
  void primeProxyBaseUrl();
}

export function proxyImageSync(
  url?: string | null,
  referer?: string | null,
): string | null {
  if (!url) return null;
  if (!isTauriEnv()) return url;
  if (url.startsWith('data:') || url.startsWith('http://127.0.0.1:')) {
    return url;
  }
  const cacheKey = `${url}::${referer ?? ''}`;
  const cached = imageProxyCache.get(cacheKey);
  if (cached) return cached;
  if (cachedProxyBaseUrl) {
    const proxied = buildLocalImageProxyUrl(cachedProxyBaseUrl, url, referer);
    imageProxyCache.set(cacheKey, proxied);
    return proxied;
  }
  return null;
}

export async function createImageProxyUrl(
  url: string,
  referer?: string | null,
): Promise<string> {
  if (!isTauriEnv()) return url;
  return call<string>('create_image_proxy_url', {
    url,
    referer: referer ?? null,
  });
}

export async function proxyImage(
  url?: string | null,
  referer?: string | null,
): Promise<string | null> {
  const sync = proxyImageSync(url, referer);
  if (sync || !url) return sync;
  const cacheKey = `${url}::${referer ?? ''}`;
  try {
    const base = await primeProxyBaseUrl();
    if (base) {
      const proxied = buildLocalImageProxyUrl(base, url, referer);
      imageProxyCache.set(cacheKey, proxied);
      return proxied;
    }
    const proxied = await createImageProxyUrl(url, referer);
    imageProxyCache.set(cacheKey, proxied);
    return proxied;
  } catch {
    return url;
  }
}

// External player commands
export async function detectExternalPlayers(): Promise<DetectedPlayer[]> {
  if (!isTauriEnv()) return [];
  return call<DetectedPlayer[]>('detect_external_players');
}

export async function launchExternalPlayer(params: {
  playerId: string;
  url: string;
  referer?: string | null;
  headers?: Record<string, string> | null;
  subtitleUrl?: string | null;
  title?: string | null;
  startSecs?: number | null;
  progressContext?: WatchProgress | null;
}): Promise<void> {
  return call<void>('launch_external_player', {
    playerId: params.playerId,
    url: params.url,
    referer: params.referer ?? null,
    headers: params.headers ?? null,
    subtitleUrl: params.subtitleUrl ?? null,
    title: params.title ?? null,
    startSecs: params.startSecs ?? null,
    progressContext: params.progressContext ?? null,
  });
}

// Library & Watch History commands
export async function listLibrary(): Promise<LibraryItem[]> {
  if (!isTauriEnv()) return [];
  return call<LibraryItem[]>('list_library');
}

export async function upsertLibraryItem(item: LibraryItem): Promise<LibraryItem> {
  return call<LibraryItem>('upsert_library_item', { item });
}

export async function removeLibraryItem(id: string): Promise<void> {
  return call<void>('remove_library_item', { id });
}

export async function listWatchHistory(): Promise<WatchProgress[]> {
  if (!isTauriEnv()) return [];
  return call<WatchProgress[]>('list_watch_history');
}

export async function saveWatchProgress(
  progress: WatchProgress,
): Promise<WatchProgress> {
  if (!isTauriEnv()) return progress;
  return call<WatchProgress>('save_watch_progress', { progress });
}

export async function clearWatchHistory(): Promise<void> {
  return call<void>('clear_watch_history');
}

// Downloads commands
export async function listDownloads(): Promise<DownloadTask[]> {
  if (!isTauriEnv()) return [];
  return call<DownloadTask[]>('list_downloads');
}

export async function startDownload(params: {
  title: string;
  episodeName?: string | null;
  url: string;
  headers?: Record<string, string> | null;
  referer?: string | null;
}): Promise<DownloadTask> {
  return call<DownloadTask>('start_download', {
    title: params.title,
    episodeName: params.episodeName ?? null,
    url: params.url,
    headers: params.headers ?? null,
    referer: params.referer ?? null,
  });
}

export async function cancelDownload(id: string): Promise<void> {
  return call<void>('cancel_download', { id });
}

export async function deleteDownload(id: string): Promise<void> {
  return call<void>('delete_download', { id });
}

export async function openDownloadsFolder(): Promise<void> {
  return call<void>('open_downloads_folder');
}

// Settings, Storage, Backup & Protocol commands
export async function getSettings(): Promise<AppSettings> {
  if (!isTauriEnv()) return DEFAULT_APP_SETTINGS;
  const loaded = await call<Partial<AppSettings>>('get_settings');
  return { ...DEFAULT_APP_SETTINGS, ...loaded };
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isTauriEnv()) return settings;
  const saved = await call<Partial<AppSettings>>('save_settings', { settings });
  return { ...DEFAULT_APP_SETTINGS, ...saved };
}

export async function getStorageStats(): Promise<StorageStats> {
  if (!isTauriEnv()) {
    return {
      dbBytes: 0,
      pluginsBytes: 0,
      dexCacheBytes: 0,
      downloadsBytes: 0,
      dataDir: 'Browser preview',
      downloadsDir: 'Browser preview',
    };
  }
  return call<StorageStats>('get_storage_stats');
}

export async function clearDexCache(): Promise<number> {
  if (!isTauriEnv()) return 0;
  return call<number>('clear_dex_cache');
}

export async function exportBackup(filePath: string): Promise<BackupBundle> {
  return call<BackupBundle>('export_backup', { filePath });
}

export async function importBackup(filePath: string): Promise<BackupBundle> {
  return call<BackupBundle>('import_backup', { filePath });
}

export async function registerProtocolHandler(): Promise<string> {
  return call<string>('register_protocol_handler');
}

export async function takePendingDeepLink(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  return call<string | null>('take_pending_deep_link');
}

// App auto-updater commands
export async function getAppVersion(): Promise<string> {
  if (!isTauriEnv()) return '0.2.4';
  return call<string>('get_app_version');
}

export async function checkAppUpdate(): Promise<UpdateCheckResult> {
  return call<UpdateCheckResult>('check_app_update');
}

export async function downloadAndInstallUpdate(
  downloadUrl: string,
  assetName: string,
): Promise<string> {
  return call<string>('download_and_install_update', {
    downloadUrl,
    assetName,
  });
}

// Profiles
export async function listProfiles(): Promise<UserProfile[]> {
  if (!isTauriEnv()) {
    return [
      {
        id: 'default',
        name: 'Main',
        avatarColor: '#F5B82E',
        avatarEmoji: '🎬',
        isKids: false,
        pin: null,
        createdAt: 0,
      },
    ];
  }
  return call<UserProfile[]>('list_profiles');
}

export async function saveProfile(profile: UserProfile): Promise<UserProfile> {
  return call<UserProfile>('save_profile', { profile });
}

export async function deleteProfile(id: string): Promise<void> {
  return call<void>('delete_profile', { id });
}

export async function switchProfile(id: string): Promise<AppSettings> {
  const saved = await call<Partial<AppSettings>>('switch_profile', { id });
  return { ...DEFAULT_APP_SETTINGS, ...saved };
}

// Custom Collections
export async function listCollections(profileId?: string): Promise<CustomCollection[]> {
  if (!isTauriEnv()) return [];
  return call<CustomCollection[]>('list_collections', { profileId: profileId ?? null });
}

export async function saveCollection(collection: CustomCollection): Promise<CustomCollection> {
  return call<CustomCollection>('save_collection', { collection });
}

export async function deleteCollection(id: string): Promise<void> {
  return call<void>('delete_collection', { id });
}

// Unified Home Catalog (Cinemeta)
export async function getUnifiedHomeCatalog(kidsMode = false): Promise<HomePageResponse> {
  if (!isTauriEnv()) return { sections: [], hasNext: false };
  return call<HomePageResponse>('get_unified_home_catalog', { kidsMode });
}

// Multi-section Smart Recommendations (Cinemeta genres & era)
export async function getSmartRecommendations(params: {
  title: string;
  tvType?: string | null;
  genres?: string[];
  actors?: string[];
  year?: number | null;
  kidsMode?: boolean;
}): Promise<RecommendationShelf[]> {
  if (!isTauriEnv()) return [];
  return call<RecommendationShelf[]>('get_smart_recommendations', {
    title: params.title,
    tvType: params.tvType ?? null,
    genres: params.genres ?? [],
    actors: params.actors ?? [],
    year: params.year ?? null,
    kidsMode: params.kidsMode ?? false,
  });
}

// Discord Rich Presence
export async function updateDiscordPresence(payload: DiscordPresencePayload): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('update_discord_presence', { payload }).catch(() => {});
}

export async function clearDiscordPresence(): Promise<void> {
  if (!isTauriEnv()) return;
  return call<void>('clear_discord_presence').catch(() => {});
}

// Smart Offline Storage Cleanup
export async function cleanupOfflineDownloads(watchedTitles?: string[]): Promise<number> {
  if (!isTauriEnv()) return 0;
  return call<number>('cleanup_offline_downloads', {
    watchedTitles: watchedTitles ?? null,
  });
}

// Cross-Provider "Find Better Sources" & Auto-Fallback
export async function findCrossProviderSources(params: {
  title: string;
  excludeProvider?: string | null;
  season?: number | null;
  episode?: number | null;
  tvType?: string | null;
  maxProviders?: number;
}): Promise<LoadLinksResult> {
  if (!isTauriEnv()) return { links: [], subtitles: [] };
  return call<LoadLinksResult>('find_cross_provider_sources', {
    title: params.title,
    excludeProvider: params.excludeProvider ?? null,
    season: params.season ?? null,
    episode: params.episode ?? null,
    tvType: params.tvType ?? null,
    maxProviders: params.maxProviders ?? 6,
  });
}

// Airing Calendar & New Episode Tracker
export async function getAiringCalendar(): Promise<AiringCalendarItem[]> {
  if (!isTauriEnv()) return [];
  return call<AiringCalendarItem[]>('get_airing_calendar');
}

// Provider Working / Health Status Check
export async function checkProvidersHealth(
  apiNames?: string[],
): Promise<ProviderHealthStatus[]> {
  if (!isTauriEnv()) return [];
  return call<ProviderHealthStatus[]>('check_providers_health', {
    apiNames: apiNames && apiNames.length > 0 ? apiNames : null,
  });
}

// Pro libmpv Shaders & Clean Frame Screenshot
export async function setNativeVideoShader(preset: string): Promise<string> {
  if (!isTauriEnv()) return '';
  return call<string>('native_player_set_shader', { preset });
}

export async function takeNativeScreenshot(title?: string | null): Promise<string> {
  return call<string>('native_player_screenshot', { title: title ?? null });
}

// Zero-Account Cross-Device Sync (Shared Folder & LAN Pairing)
export async function syncWithFolder(folderPath: string): Promise<SyncMergeReport> {
  return call<SyncMergeReport>('sync_with_folder', { folderPath });
}

export async function startLanSyncHost(): Promise<LanSyncHostInfo> {
  return call<LanSyncHostInfo>('start_lan_sync_host');
}

export async function stopLanSyncHost(): Promise<void> {
  return call<void>('stop_lan_sync_host');
}

export async function applyLanSyncIncoming(): Promise<SyncMergeReport> {
  return call<SyncMergeReport>('apply_lan_sync_incoming');
}

export async function syncWithLanPeer(peerUrl: string, pin: string): Promise<SyncMergeReport> {
  return call<SyncMergeReport>('sync_with_lan_peer', { peerUrl, pin });
}
