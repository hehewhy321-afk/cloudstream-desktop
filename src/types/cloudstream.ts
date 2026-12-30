export interface RepositoryConfig {
  id: string;
  name: string;
  url: string;
  description?: string | null;
  iconUrl?: string | null;
  pluginLists: string[];
  enabled: boolean;
  addedAt: number;
}

export interface SitePlugin {
  url: string;
  status: number;
  version: number;
  apiVersion: number;
  name: string;
  internalName: string;
  authors: string[];
  description?: string | null;
  repositoryUrl?: string | null;
  tvTypes: string[];
  language?: string | null;
  iconUrl?: string | null;
  fileSize?: number | null;
  repoUrl: string;
}

export interface InstalledPlugin {
  internalName: string;
  name: string;
  repoUrl: string;
  version: number;
  filePath: string;
  sha256: string;
  enabled: boolean;
  iconUrl?: string | null;
  description?: string | null;
  authors: string[];
  tvTypes: string[];
  language?: string | null;
  installedAt: number;
}

export interface ProviderInfo {
  name: string;
  mainUrl: string;
  lang: string;
  hasMainPage: boolean;
  hasQuickSearch: boolean;
  supportedTypes: string[];
  sourcePlugin: string;
}

export interface SearchItem {
  name: string;
  url: string;
  apiName: string;
  tvType: string;
  posterUrl?: string | null;
  posterHeaders?: Record<string, string> | null;
  year?: number | null;
  quality?: string | null;
  rating?: number | null;
  dubStatus?: string | null;
}

export interface HomePageSection {
  name: string;
  items: SearchItem[];
  isHorizontal: boolean;
}

export interface HomePageResponse {
  sections: HomePageSection[];
  hasNext: boolean;
}

export interface Episode {
  name: string;
  season?: number | null;
  episode?: number | null;
  data: string;
  posterUrl?: string | null;
  description?: string | null;
  rating?: number | null;
  runtimeMinutes?: number | null;
  airDate?: string | null;
}

export interface ActorProfile {
  name: string;
  imageUrl?: string | null;
  role?: string | null;
}

export interface EnrichedActor {
  name: string;
  role?: string;
  imageUrl?: string;
}

export interface EnrichedMediaMetadata {
  actors: EnrichedActor[];
  backdropUrl?: string;
  logoUrl?: string;
  imdbId?: string;
  tmdbId?: number;
  description?: string;
  genres: string[];
  rating?: string;
  duration?: number;
  director?: string;
  writer?: string;
  source?: string;
}

export interface ActorBioResult {
  name: string;
  imageUrl?: string;
  summary?: string;
  pageUrl?: string;
}

export interface PluginProviderDomain {
  name: string;
  mainUrl: string;
  defaultMainUrl: string;
  lang: string;
}

export interface PluginSettingEntry {
  key: string;
  value: string;
}

export interface PluginSettings {
  pluginId: string;
  hasCustomSettings: boolean;
  providers: PluginProviderDomain[];
  entries: PluginSettingEntry[];
}

export interface MediaDetails {
  name: string;
  url: string;
  apiName: string;
  tvType: string;
  posterUrl?: string | null;
  backgroundPosterUrl?: string | null;
  plot?: string | null;
  year?: number | null;
  rating?: number | null;
  durationMinutes?: number | null;
  tags: string[];
  actors: string[];
  actorProfiles?: ActorProfile[];
  contentRating?: string | null;
  externalIds?: Record<string, string>;
  recommendations: SearchItem[];
  episodes: Episode[];
  movieData?: string | null;
  trailerUrl?: string | null;
}

export type LinkType = 'Video' | 'M3u8' | 'Dash' | 'Torrent' | 'Magnet';

export interface StreamLink {
  source: string;
  name: string;
  url: string;
  referer?: string | null;
  quality: number;
  linkType: LinkType | string;
  headers: Record<string, string>;
  isDrm: boolean;
}

export interface AudioTrackInfo {
  index: number;
  streamIndex: number;
  codec: string;
  language?: string | null;
  title?: string | null;
  channels?: number | null;
  channelLayout?: string | null;
  browserSupported: boolean;
}

export interface StreamMediaInfo {
  ffmpegAvailable: boolean;
  durationSecs?: number | null;
  videoCodec?: string | null;
  width?: number | null;
  height?: number | null;
  audioTracks: AudioTrackInfo[];
  needsAudioTranscode: boolean;
}

export interface SubtitleTrack {
  lang: string;
  url: string;
  headers: Record<string, string>;
}

export interface LoadLinksResult {
  links: StreamLink[];
  subtitles: SubtitleTrack[];
}

export interface StreamLinkFoundEvent {
  streamId: string;
  link?: StreamLink | null;
  subtitle?: SubtitleTrack | null;
}

export type LibraryStatus =
  | 'favorite'
  | 'watching'
  | 'plan_to_watch'
  | 'completed'
  | 'on_hold'
  | 'dropped';

export interface LibraryItem {
  id: string;
  apiName: string;
  url: string;
  name: string;
  posterUrl?: string | null;
  tvType: string;
  status: LibraryStatus;
  updatedAt: number;
}

export interface WatchProgress {
  id: string;
  apiName: string;
  mediaUrl: string;
  episodeData: string;
  title: string;
  episodeName?: string | null;
  season?: number | null;
  episode?: number | null;
  posterUrl?: string | null;
  positionSecs: number;
  durationSecs: number;
  updatedAt: number;
}

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DownloadTask {
  id: string;
  title: string;
  episodeName?: string | null;
  url: string;
  outputPath: string;
  status: DownloadStatus;
  bytesDownloaded: number;
  totalBytes?: number | null;
  percent: number;
  error?: string | null;
  createdAt: number;
}

export type ThemeName = 'system' | 'light' | 'dark' | 'serivia' | 'amoled' | 'slate';
export type UiLayout = 'serivia' | 'topbar' | 'dock' | 'bento';
export type SidebarMode = 'expanded' | 'compact' | 'hidden';
export type StartupTab = 'home' | 'search' | 'library';
export type PlayerMode = 'builtin' | 'mpv' | 'vlc' | 'custom';
export type ResizeMode = 'contain' | 'cover' | 'fill';
export type SubtitleFontFamily = 'sans' | 'serif' | 'mono';
export type SubtitleEdgeStyle = 'shadow' | 'outline' | 'none';
export type PosterSize = 'compact' | 'normal' | 'large';
export type DnsProvider = 'system' | 'cloudflare' | 'google' | 'adguard' | 'quad9';
export type StreamPerformanceMode = 'auto' | 'turbo' | 'saver';
export type DownloadFormat = 'mp4' | 'ts';

export interface AppSettings {
  theme: ThemeName;
  startupTab: StartupTab;
  preferredLanguage: string;
  preferredLanguages: string[];
  confirmOnExit: boolean;
  lastActiveProvider?: string | null;

  playerMode: PlayerMode;
  customPlayerPath?: string | null;
  preferredQuality: number;
  defaultPlaybackSpeed: number;
  seekStepSecs: number;
  skipIntroSecs: number;
  autoPlayNext: boolean;
  rememberTrackPrefs: boolean;
  resizeMode: ResizeMode;
  resumeThresholdSecs: number;

  autoLoadSubtitles: boolean;
  preferredSubtitleLanguage: string;
  subtitleFontSize: number;
  subtitleFontFamily: SubtitleFontFamily;
  subtitleColor: string;
  subtitleBgColor: string;
  subtitleBgOpacity: number;
  subtitleEdgeStyle: SubtitleEdgeStyle;
  subtitleBottomOffset: number;
  subtitleDelayMs: number;

  posterSize: PosterSize;
  showContinueWatchingInSidebar: boolean;
  showRatings: boolean;
  showQualityBadges: boolean;
  heroAutoRotateSecs: number;
  compactSidebar: boolean;
  sidebarMode: SidebarMode;
  enableNsfw: boolean;

  autoUpdatePlugins: boolean;
  providerTimeoutSecs: number;
  preferDub: boolean;
  hideDownPlugins: boolean;
  concurrentSearchLimit: number;

  dnsProvider: DnsProvider;
  streamPerformanceMode: StreamPerformanceMode;
  customUserAgent?: string | null;
  httpProxyUrl?: string | null;
  allowInsecureSsl: boolean;

  downloadDir: string;
  maxConcurrentDownloads: number;
  downloadFormat: DownloadFormat;

  javaPath?: string | null;
  jvmMaxHeapMb: number;
  hasCompletedOnboarding: boolean;
  uiLayout: UiLayout;
  autoCheckUpdates: boolean;
  skippedUpdateVersion?: string | null;

  unifiedHomeEnabled: boolean;
  hoverPreviewsEnabled: boolean;
  xrayOnPause: boolean;
  seekThumbnailsEnabled: boolean;

  audioDelayMs: number;
  audioNightMode: boolean;
  audioEqPreset: string;
  audioEqBands: number[];

  autoDownloadNextEpisodes: number;
  autoDeleteWatchedDownloads: boolean;
  offlineStorageLimitGb: number;

  discordRpcEnabled: boolean;
  minimizeToTray: boolean;
  activeProfileId: string;

  syncFolderPath?: string | null;
  autoSyncFolder: boolean;
  videoShaderPreset: VideoShaderPreset;
}

export type VideoShaderPreset = 'none' | 'anime4k_fast' | 'anime4k_hq' | 'fsrcnnx_sharp';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'system',
  startupTab: 'home',
  preferredLanguage: 'en',
  preferredLanguages: ['en'],
  confirmOnExit: false,
  lastActiveProvider: null,

  playerMode: 'builtin',
  customPlayerPath: null,
  preferredQuality: 1080,
  defaultPlaybackSpeed: 1.0,
  seekStepSecs: 10,
  skipIntroSecs: 85,
  autoPlayNext: true,
  rememberTrackPrefs: true,
  resizeMode: 'contain',
  resumeThresholdSecs: 10,

  autoLoadSubtitles: true,
  preferredSubtitleLanguage: 'en',
  subtitleFontSize: 20,
  subtitleFontFamily: 'sans',
  subtitleColor: '#FFFFFF',
  subtitleBgColor: '#000000',
  subtitleBgOpacity: 0.65,
  subtitleEdgeStyle: 'shadow',
  subtitleBottomOffset: 48,
  subtitleDelayMs: 0,

  posterSize: 'normal',
  showContinueWatchingInSidebar: true,
  showRatings: true,
  showQualityBadges: true,
  heroAutoRotateSecs: 3,
  compactSidebar: false,
  sidebarMode: 'expanded',
  enableNsfw: false,

  autoUpdatePlugins: true,
  providerTimeoutSecs: 60,
  preferDub: false,
  hideDownPlugins: false,
  concurrentSearchLimit: 6,

  dnsProvider: 'system',
  streamPerformanceMode: 'auto',
  customUserAgent: null,
  httpProxyUrl: null,
  allowInsecureSsl: false,

  downloadDir: '',
  maxConcurrentDownloads: 2,
  downloadFormat: 'mp4',

  javaPath: null,
  jvmMaxHeapMb: 512,
  hasCompletedOnboarding: false,
  uiLayout: 'bento',
  autoCheckUpdates: true,
  skippedUpdateVersion: null,

  unifiedHomeEnabled: false,
  hoverPreviewsEnabled: true,
  xrayOnPause: true,
  seekThumbnailsEnabled: true,

  audioDelayMs: 0,
  audioNightMode: false,
  audioEqPreset: 'flat',
  audioEqBands: [0, 0, 0, 0, 0],

  autoDownloadNextEpisodes: 0,
  autoDeleteWatchedDownloads: false,
  offlineStorageLimitGb: 10,

  discordRpcEnabled: true,
  minimizeToTray: false,
  activeProfileId: 'default',

  syncFolderPath: null,
  autoSyncFolder: false,
  videoShaderPreset: 'none',
};

export interface SuggestedRepo {
  name: string;
  url: string;
  rawUrl: string;
  description?: string | null;
  language?: string | null;
  iconUrl?: string | null;
}

export interface RepoPreview {
  repo: RepositoryConfig;
  plugins: SitePlugin[];
  alreadyInstalled: boolean;
}

export interface StorageStats {
  dbBytes: number;
  pluginsBytes: number;
  dexCacheBytes: number;
  downloadsBytes: number;
  dataDir: string;
  downloadsDir: string;
}

export interface BackupBundle {
  version: number;
  exportedAt: number;
  repos: RepositoryConfig[];
  installedPlugins: InstalledPlugin[];
  library: LibraryItem[];
  watchHistory: WatchProgress[];
  settings: AppSettings;
  profiles?: UserProfile[];
  collections?: CustomCollection[];
}

export type RuntimeBootPhase =
  | 'extracting'
  | 'starting'
  | 'loading_plugins'
  | 'ready'
  | 'error';

export interface RuntimeBootState {
  phase: RuntimeBootPhase;
  message: string;
  percent: number;
}

export interface RuntimeStatus {
  running: boolean;
  javaPath?: string | null;
  javaVersion?: string | null;
  jarPath?: string | null;
  loadedPlugins: number;
  providerCount: number;
  lastError?: string | null;
}

export interface DetectedPlayer {
  id: string;
  name: string;
  path: string;
}

export type NavTab =
  | 'home'
  | 'search'
  | 'library'
  | 'watch_together'
  | 'extensions'
  | 'downloads'
  | 'guide'
  | 'settings';

export interface WatchTogetherHostInfo {
  roomCode: string;
  lanWsUrl: string;
  localWsUrl: string;
  port: number;
}

export interface WatchTogetherMedia {
  apiName: string;
  mediaUrl: string;
  title: string;
  posterUrl?: string | null;
  episodeData: string;
  episodeName?: string | null;
  season?: number | null;
  episode?: number | null;
}

export interface WatchTogetherParticipant {
  id: string;
  name: string;
  isHost: boolean;
  joinedAtMs: number;
}

export interface WatchTogetherRoomState {
  roomCode: string;
  hostId: string;
  allowGuestControl: boolean;
  media: WatchTogetherMedia | null;
  playing: boolean;
  positionSecs: number;
  playbackRate: number;
  updatedAtMs: number;
  participants: WatchTogetherParticipant[];
}

export interface WatchTogetherChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  sentAtMs: number;
  system?: boolean;
}

export interface WatchTogetherReaction {
  id: string;
  senderId: string;
  senderName: string;
  emoji: string;
  sentAtMs: number;
}

export interface WatchTogetherSyncEvent {
  seq: number;
  senderId: string;
  action: string;
  playing: boolean;
  positionSecs: number;
  playbackRate: number;
  sentAtMs: number;
}

export interface StreamStatsSnapshot {
  mode: string;
  activeProfile: string;
  workers: number;
  throughputBps: number;
  bufferedAheadBytes: number;
  totalBytes?: number | null;
  cacheHits: number;
  cacheMisses: number;
  turboActive: boolean;
  dohProvider: string;
}

export interface NativePlayerAvailability {
  available: boolean;
  path?: string | null;
  backend: string;
}

export interface NativePlayerTrack {
  id: number;
  trackType: string;
  title?: string | null;
  lang?: string | null;
  codec?: string | null;
  channels?: number | null;
  width?: number | null;
  height?: number | null;
  selected: boolean;
  external: boolean;
}

export interface SkipSegment {
  skipType: 'opening' | 'recap' | 'ending' | 'preview' | string;
  label: string;
  startSecs: number;
  endSecs: number;
  source: string;
}

export interface NativePlayerChapter {
  title: string;
  time: number;
  endTime?: number | null;
}

export interface NativePlayerState {
  active: boolean;
  videoReady: boolean;
  paused: boolean;
  pausedForCache: boolean;
  bufferingPercent: number;
  timePos: number;
  duration: number;
  bufferedEnd: number;
  volume: number;
  muted: boolean;
  speed: number;
  eofReached: boolean;
  audioTracks: NativePlayerTrack[];
  subtitleTracks: NativePlayerTrack[];
  videoTracks: NativePlayerTrack[];
  chapters?: NativePlayerChapter[];
  selectedAid?: number | null;
  selectedSid?: number | null;
  selectedVid?: number | null;
  videoCodec?: string | null;
  hwdecCurrent?: string | null;
  videoPixelFormat?: string | null;
  demuxerCacheBytes?: number | null;
  error?: string | null;
}

export interface NativeSubtitleStyle {
  fontSize?: number | null;
  fontFamily?: SubtitleFontFamily | null;
  color?: string | null;
  bgColor?: string | null;
  bgOpacity?: number | null;
  edgeStyle?: SubtitleEdgeStyle | null;
  bottomOffset?: number | null;
  delayMs?: number | null;
}

export interface NativeExternalSubtitle {
  url: string;
  lang?: string | null;
  title?: string | null;
  selected?: boolean;
}

export interface NativePlayerOpenRequest {
  url: string;
  startSecs?: number | null;
  volume?: number | null;
  muted?: boolean | null;
  playbackRate?: number | null;
  resizeMode?: ResizeMode | null;
  subtitles?: NativeExternalSubtitle[];
  subtitleStyle?: NativeSubtitleStyle | null;
  streamPerformanceMode?: StreamPerformanceMode | null;
  allowInsecureSsl?: boolean | null;
  title?: string | null;
  referer?: string | null;
  headers?: Record<string, string> | null;
  audioDelayMs?: number | null;
  audioNightMode?: boolean | null;
  audioEqBands?: number[] | null;
}

export interface UserProfile {
  id: string;
  name: string;
  avatarColor: string;
  avatarEmoji: string;
  isKids: boolean;
  pin?: string | null;
  createdAt: number;
}

export interface CollectionEntry {
  apiName: string;
  url: string;
  name: string;
  posterUrl?: string | null;
  tvType?: string | null;
  year?: number | null;
  quality?: string | null;
  addedAt: number;
}

export interface CustomCollection {
  id: string;
  profileId: string;
  name: string;
  description?: string | null;
  emoji: string;
  items: CollectionEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface DiscordPresencePayload {
  title: string;
  details: string;
  state: string;
  durationSecs?: number | null;
  positionSecs?: number | null;
  paused: boolean;
}

export interface RecommendationShelf {
  title: string;
  subtitle: string;
  items: SearchItem[];
}

export interface AiringCalendarItem {
  apiName: string;
  mediaUrl: string;
  title: string;
  posterUrl?: string | null;
  status: string;
  nextEpisodeName?: string | null;
  season?: number | null;
  episode?: number | null;
  airDate?: string | null;
  airStamp?: number | null;
  daysUntil?: number | null;
  network?: string | null;
  source: string;
  isNewRecent: boolean;
}

export interface SyncMergeReport {
  profilesMerged: number;
  reposMerged: number;
  libraryMerged: number;
  historyMerged: number;
  collectionsMerged: number;
  syncedAt: number;
}

export interface LanSyncHostInfo {
  url: string;
  lanIp: string;
  port: number;
  pin: string;
  qrPayload: string;
}

export interface ProviderHealthStatus {
  apiName: string;
  sourcePlugin: string;
  status: 'working' | 'empty' | 'error' | 'unloaded';
  latencyMs: number;
  itemCount: number;
  message?: string | null;
  checkedAt: number;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt?: string | null;
  downloadUrl?: string | null;
  assetName?: string | null;
  assetSize?: number | null;
}

export interface UpdateDownloadProgress {
  stage: string;
  downloadedBytes: number;
  totalBytes?: number | null;
  percent: number;
  message: string;
}
