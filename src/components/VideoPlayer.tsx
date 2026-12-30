import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import Hls from 'hls.js';
import {
  ArrowLeft,
  AudioLines,
  Captions,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  FastForward,
  Gauge,
  GripHorizontal,
  Layers,
  Loader2,
  Maximize,
  Maximize2,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Send,
  SkipForward,
  Sliders,
  Sparkles,
  ScanEye,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import * as api from '../api/tauri';
import { PlayerAudioFxDrawer } from './PlayerAudioFxDrawer';
import {
  DEFAULT_VIDEO_EQ,
  PlayerVideoFxDrawer,
  type AspectCropMode,
  type SleepTimerMode,
  type VideoEqState,
} from './PlayerVideoFxDrawer';
import { PlayerXRayOverlay } from './PlayerXRayOverlay';
import { useApp, type PlaybackSession } from '../context/AppContext';
import { useWatchTogether } from '../context/WatchTogetherContext';
import type {
  EnrichedMediaMetadata,
  NativeExternalSubtitle,
  NativePlayerChapter,
  NativePlayerState,
  NativePlayerTrack,
  ResizeMode,
  SkipSegment,
  StreamMediaInfo,
  StreamPerformanceMode,
  StreamStatsSnapshot,
  VideoShaderPreset,
} from '../types/cloudstream';
import { extractErrorMessage, formatDuration, qualityLabel } from '../utils/format';
import { recordKnownMediaQuality } from '../utils/qualityBadge';
import {
  isPlayableStreamLink,
  pickBestStreamIndexForSpeed,
  recordMeasuredBandwidthBps,
} from '../utils/stream';

interface VideoPlayerProps {
  session: PlaybackSession;
  onClose: () => void;
  onSessionChange: (next: PlaybackSession) => void;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const RESIZE_MODES: ResizeMode[] = ['contain', 'cover', 'fill'];
const HUD_IDLE_MS = 10_000;
const TIME_UPDATE_THROTTLE_MS = 250;
const POINTER_MOVE_THROTTLE_MS = 250;

function classifyChapterToSkip(
  chapter: NativePlayerChapter,
  fallbackDuration: number,
): SkipSegment | null {
  const title = chapter.title.trim();
  const lower = title.toLowerCase();
  const start = chapter.time;
  const end =
    chapter.endTime != null && chapter.endTime > start
      ? chapter.endTime
      : fallbackDuration > start
      ? fallbackDuration
      : 0;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 4 || end - start > 360) {
    return null;
  }
  if (/\b(op|opening|intro|theme\s*song)\b/.test(lower)) {
    return {
      skipType: 'opening',
      label: lower.includes('opening') || /\bop\b/.test(lower) ? 'Skip Opening' : 'Skip Intro',
      startSecs: start,
      endSecs: end,
      source: 'chapter',
    };
  }
  if (/\b(recap|previously)\b/.test(lower)) {
    return {
      skipType: 'recap',
      label: 'Skip Recap',
      startSecs: start,
      endSecs: end,
      source: 'chapter',
    };
  }
  if (/\b(ed|ending|outro|credits|end\s*credits)\b/.test(lower)) {
    return {
      skipType: 'ending',
      label: 'Skip Credits',
      startSecs: start,
      endSecs: end,
      source: 'chapter',
    };
  }
  if (/\bpreview\b/.test(lower)) {
    return {
      skipType: 'preview',
      label: 'Skip Preview',
      startSecs: start,
      endSecs: end,
      source: 'chapter',
    };
  }
  return null;
}

function extractSkipExternalIds(externalIds?: Record<string, string> | null): {
  imdbId: string | null;
  malId: number | null;
} {
  let imdbId: string | null = null;
  let malId: number | null = null;
  if (!externalIds) return { imdbId, malId };
  for (const [k, v] of Object.entries(externalIds)) {
    const key = k.trim().toLowerCase();
    const val = (v ?? '').trim();
    if (!val) continue;
    if (!imdbId && (key.includes('imdb') || /^tt\d{5,}$/i.test(val))) {
      const m = val.match(/tt\d{5,}/i);
      if (m) imdbId = m[0];
    }
    if (malId == null && (key === 'myanimelist' || key === 'mal' || key === 'malid')) {
      const parsed = Number.parseInt(val.replace(/[^\d]/g, ''), 10);
      if (Number.isFinite(parsed) && parsed > 0) malId = parsed;
    }
  }
  return { imdbId, malId };
}

function chaptersEqual(
  a: NativePlayerChapter[],
  b: NativePlayerChapter[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].title !== b[i].title ||
      a[i].time !== b[i].time ||
      (a[i].endTime ?? null) !== (b[i].endTime ?? null)
    ) {
      return false;
    }
  }
  return true;
}

const LANGUAGE_TAGS = [
  'Hindi',
  'English',
  'Tamil',
  'Telugu',
  'Malayalam',
  'Kannada',
  'Bengali',
  'Marathi',
  'Punjabi',
  'Japanese',
  'Korean',
  'Chinese',
  'Spanish',
  'French',
  'Dual Audio',
  'Multi Audio',
  'Dubbed',
  'Subbed',
];

function extractLinkLanguageHint(name: string, source: string): string | null {
  const hay = `${name} ${source}`.toLowerCase();
  for (const tag of LANGUAGE_TAGS) {
    if (hay.includes(tag.toLowerCase())) return tag;
  }
  if (/\bhin\b/.test(hay)) return 'Hindi';
  if (/\beng\b/.test(hay)) return 'English';
  if (/\bjpn\b|\bjap\b/.test(hay)) return 'Japanese';
  if (/\bkor\b/.test(hay)) return 'Korean';
  if (/\bdub\b/.test(hay)) return 'Dubbed';
  return null;
}

function buildHlsConfig(
  mode: StreamPerformanceMode | undefined,
  startPosition: number,
): Partial<ConstructorParameters<typeof Hls>[0]> {
  const startPos = startPosition > 1 && Number.isFinite(startPosition) ? startPosition : -1;
  if (mode === 'turbo') {
    return {
      enableWorker: true,
      lowLatencyMode: false,
      startPosition: startPos,
      maxBufferLength: 35,
      maxMaxBufferLength: 60,
      maxBufferSize: 90 * 1000 * 1000,
      backBufferLength: 15,
      startFragPrefetch: true,
      capLevelOnFPSDrop: true,
      abrEwmaDefaultEstimate: 12_000_000,
      fragLoadingTimeOut: 30000,
      manifestLoadingTimeOut: 20000,
      levelLoadingTimeOut: 20000,
    };
  }
  if (mode === 'saver') {
    return {
      enableWorker: true,
      lowLatencyMode: false,
      startPosition: startPos,
      maxBufferLength: 20,
      maxMaxBufferLength: 45,
      maxBufferSize: 40 * 1000 * 1000,
      backBufferLength: 10,
      startFragPrefetch: false,
      capLevelOnFPSDrop: true,
      abrEwmaDefaultEstimate: 1_200_000,
      maxStarvationDelay: 4,
      fragLoadingTimeOut: 30000,
      manifestLoadingTimeOut: 20000,
      levelLoadingTimeOut: 20000,
    };
  }
  return {
    enableWorker: true,
    lowLatencyMode: false,
    startPosition: startPos,
    maxBufferLength: 25,
    maxMaxBufferLength: 45,
    maxBufferSize: 60 * 1000 * 1000,
    backBufferLength: 12,
    startFragPrefetch: true,
    capLevelOnFPSDrop: true,
    abrEwmaDefaultEstimate: 5_000_000,
    fragLoadingTimeOut: 30000,
    manifestLoadingTimeOut: 20000,
    levelLoadingTimeOut: 20000,
  };
}

function formatBandwidthRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  const mbps = bps / (1024 * 1024);
  if (mbps >= 10) return `${mbps.toFixed(0)} MB/s`;
  if (mbps >= 1) return `${mbps.toFixed(1)} MB/s`;
  const kbps = bps / 1024;
  return `${Math.round(kbps)} KB/s`;
}

function formatAudioTrackLabel(
  track: StreamMediaInfo['audioTracks'][number],
  idx: number,
): string {
  const lang = track.language ? track.language.toUpperCase() : '';
  const parts = [
    track.title || (lang ? `Audio (${lang})` : `Track ${idx + 1}`),
    lang && !track.title?.toUpperCase().includes(lang) ? lang : null,
    track.codec.toUpperCase(),
    track.channels ? `${track.channels}ch` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

function formatNativeTrackLabel(
  track: NativePlayerTrack,
  idx: number,
  kind: 'audio' | 'sub',
): string {
  const lang = track.lang ? track.lang.toUpperCase() : '';
  const fallback =
    kind === 'audio'
      ? lang
        ? `Audio (${lang})`
        : `Track ${idx + 1}`
      : lang
      ? `Subtitles (${lang})`
      : `Subtitle ${idx + 1}`;
  const parts = [
    track.title || fallback,
    lang && !track.title?.toUpperCase().includes(lang) ? lang : null,
    track.codec ? track.codec.toUpperCase() : null,
    kind === 'audio' && track.channels ? `${track.channels}ch` : null,
  ].filter(Boolean);
  return parts.join(' · ');
}

function formatNativeVideoLabel(track: NativePlayerTrack, idx: number): string {
  const res =
    track.height && track.height >= 2160
      ? '4K'
      : track.height && track.height > 0
      ? `${track.height}p`
      : track.title || `Track ${idx + 1}`;
  return track.codec ? `${res} · ${track.codec.toUpperCase()}` : res;
}

function tracksEqual(a: NativePlayerTrack[], b: NativePlayerTrack[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].selected !== b[i].selected ||
      a[i].title !== b[i].title ||
      a[i].lang !== b[i].lang ||
      a[i].width !== b[i].width ||
      a[i].height !== b[i].height ||
      a[i].external !== b[i].external
    ) {
      return false;
    }
  }
  return true;
}
const STORAGE_VOLUME_KEY = 'cs_player_volume';
const STORAGE_MUTED_KEY = 'cs_player_muted';

function readInitialVolume(): number {
  try {
    const raw = localStorage.getItem(STORAGE_VOLUME_KEY);
    if (raw === null) return 1;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(1, Math.max(0, parsed));
  } catch {
    return 1;
  }
}

function readInitialMuted(): boolean {
  try {
    return localStorage.getItem(STORAGE_MUTED_KEY) === 'true';
  } catch {
    return false;
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha))})`;
}

export function VideoPlayer({
  session,
  onClose,
  onSessionChange,
}: VideoPlayerProps) {
  const { settings, notify } = useApp();
  const wt = useWatchTogether();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [streamSrc, setStreamSrc] = useState<string | null>(null);
  const [subtitleUrls, setSubtitleUrls] = useState<
    Array<{ lang: string; src: string }>
  >([]);
  const subtitleUrlsRef = useRef<Array<{ lang: string; src: string }>>([]);
  subtitleUrlsRef.current = subtitleUrls;
  const [selectedSubIndex, setSelectedSubIndex] = useState<number>(
    settings.autoLoadSubtitles && session.subtitles.length > 0 ? 0 : -1,
  );
  const selectedSubIndexRef = useRef(selectedSubIndex);
  selectedSubIndexRef.current = selectedSubIndex;
  const [activeCueLines, setActiveCueLines] = useState<string[]>([]);
  const [subtitleDelayMs, setSubtitleDelayMs] = useState<number>(
    settings.subtitleDelayMs ?? 0,
  );

  const [loadingStream, setLoadingStream] = useState(true);
  const [streamError, setStreamError] = useState<string | null>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(session.startSecs ?? 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState<number>(readInitialVolume);
  const [muted, setMuted] = useState<boolean>(readInitialMuted);
  const [playbackRate, setPlaybackRate] = useState(
    settings.defaultPlaybackSpeed || 1,
  );
  const [resizeMode, setResizeMode] = useState<ResizeMode>(
    settings.resizeMode || 'contain',
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPopupMode, setIsPopupMode] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [activeDrawer, setActiveDrawer] = useState<
    'sources' | 'audio' | 'subtitles' | 'speed' | 'party' | 'audiofx' | 'videofx' | null
  >(null);
  const [shaderPreset, setShaderPreset] = useState<VideoShaderPreset>(
    settings.videoShaderPreset || 'none',
  );
  const [videoEq, setVideoEq] = useState<VideoEqState>(DEFAULT_VIDEO_EQ);
  const [deinterlace, setDeinterlace] = useState(false);
  const [aspectCrop, setAspectCrop] = useState<AspectCropMode>('off');
  const [sleepTimerMode, setSleepTimerMode] = useState<SleepTimerMode>('off');
  const [sleepEndsAt, setSleepEndsAt] = useState<number | null>(null);
  const [sleepRemainingLabel, setSleepRemainingLabel] = useState<string | null>(null);
  const [searchingMoreProviders, setSearchingMoreProviders] = useState(false);
  const [xrayMeta, setXrayMeta] = useState<EnrichedMediaMetadata | null>(null);
  const [xrayOpen, setXrayOpen] = useState(false);
  const xrayDismissedForPauseRef = useRef(false);
  const [audioDelayMs, setAudioDelayMs] = useState<number>(settings.audioDelayMs || 0);
  const [audioNightMode, setAudioNightMode] = useState<boolean>(Boolean(settings.audioNightMode));
  const [audioEqPreset, setAudioEqPreset] = useState<string>(settings.audioEqPreset || 'flat');
  const [audioEqBands, setAudioEqBands] = useState<number[]>(
    Array.isArray(settings.audioEqBands) && settings.audioEqBands.length === 5
      ? settings.audioEqBands
      : [0, 0, 0, 0, 0],
  );
  const [hoverSeekTime, setHoverSeekTime] = useState<number | null>(null);
  const [hoverSeekPct, setHoverSeekPct] = useState<number>(0);
  const [debouncedThumbBucket, setDebouncedThumbBucket] = useState<number | null>(null);
  const [thumbLoaded, setThumbLoaded] = useState<boolean>(false);
  const [thumbErrorBucket, setThumbErrorBucket] = useState<number | null>(null);
  const [lastLoadedThumbUrl, setLastLoadedThumbUrl] = useState<string | null>(null);
  const loadedThumbBucketsRef = useRef<Set<number>>(new Set());
  const webAudioChainRef = useRef<{
    ctx: AudioContext;
    compressor: DynamicsCompressorNode;
    filters: BiquadFilterNode[];
  } | null>(null);
  const autoDownloadedEpRef = useRef<Set<string>>(new Set());
  const watchedDeletedEpRef = useRef<Set<string>>(new Set());
  const [hlsLevels, setHlsLevels] = useState<
    Array<{ index: number; height: number; bitrate: number }>
  >([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<
    Array<{ id: number; name: string; lang?: string }>
  >([]);
  const [selectedHlsAudio, setSelectedHlsAudio] = useState<number>(-1);
  const [probedMedia, setProbedMedia] = useState<StreamMediaInfo | null>(null);
  const [isRemuxActive, setIsRemuxActive] = useState(false);
  const [remuxOffsetSecs, setRemuxOffsetSecs] = useState(0);
  const [selectedDirectAudioIdx, setSelectedDirectAudioIdx] = useState(0);
  const [silentAudioWarning, setSilentAudioWarning] = useState(false);
  const [silentWarningDismissed, setSilentWarningDismissed] = useState(false);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [streamStats, setStreamStats] = useState<StreamStatsSnapshot | null>(null);
  const [partyChatDraft, setPartyChatDraft] = useState('');
  const [copiedPartyCode, setCopiedPartyCode] = useState(false);
  const [nextEpBusy, setNextEpBusy] = useState(false);
  const [nativeAvailable, setNativeAvailable] = useState<boolean | null>(null);
  const [engineMode, setEngineMode] = useState<'native' | 'web'>('native');
  const [nativeActive, setNativeActive] = useState(false);
  const [nativeVideoReady, setNativeVideoReady] = useState(false);
  const [nativeBufferingPct, setNativeBufferingPct] = useState(100);
  const [nativeAudioTracks, setNativeAudioTracks] = useState<NativePlayerTrack[]>([]);
  const [nativeSubtitleTracks, setNativeSubtitleTracks] = useState<NativePlayerTrack[]>([]);
  const [nativeVideoTracks, setNativeVideoTracks] = useState<NativePlayerTrack[]>([]);
  const [nativeChapters, setNativeChapters] = useState<NativePlayerChapter[]>([]);
  const [remoteSkipSegments, setRemoteSkipSegments] = useState<SkipSegment[]>([]);
  const [dismissedSkipKeys, setDismissedSkipKeys] = useState<Set<string>>(() => new Set());
  const [nextEpDismissed, setNextEpDismissed] = useState(false);
  const [nextEpCountdown, setNextEpCountdown] = useState<number | null>(null);
  const [nativeSelectedAid, setNativeSelectedAid] = useState<number | null>(null);
  const [nativeSelectedSid, setNativeSelectedSid] = useState<number | null>(null);
  const [nativeSelectedVid, setNativeSelectedVid] = useState<number | null>(null);
  const [nativeVideoAuto, setNativeVideoAuto] = useState(true);
  const [nativeDiag, setNativeDiag] = useState<{
    codec?: string;
    hwdec?: string;
    pixfmt?: string;
    cacheMb?: number;
  } | null>(null);

  const suppressBroadcastUntilRef = useRef(0);
  const directSessionBaseRef = useRef<string | null>(null);
  const sessionBaseRef = useRef<string | null>(null);
  const baseStreamSrcRef = useRef<string | null>(null);
  const remuxOffsetRef = useRef(0);
  remuxOffsetRef.current = remuxOffsetSecs;
  const isRemuxActiveRef = useRef(false);
  isRemuxActiveRef.current = isRemuxActive;
  const autoRemuxTriggeredRef = useRef(false);
  const silentCheckDoneRef = useRef(false);
  const initialSeekAppliedRef = useRef(false);
  const scrubTimeRef = useRef<number | null>(null);
  scrubTimeRef.current = scrubTime;
  const nativeActiveRef = useRef(false);
  nativeActiveRef.current = nativeActive;
  const nativeVideoReadyRef = useRef(false);
  nativeVideoReadyRef.current = nativeVideoReady;
  const isFullscreenRef = useRef(false);
  isFullscreenRef.current = isFullscreen;
  const isPopupModeRef = useRef(false);
  isPopupModeRef.current = isPopupMode;
  const popupTransitionRef = useRef(false);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const resolvedSourceSubUrlsRef = useRef<Set<string>>(new Set());
  const nativeOpQueueRef = useRef<Promise<void>>(Promise.resolve());
  const nativeEofHandledRef = useRef(false);
  const nativeSubPrefAppliedRef = useRef(false);
  const lastNativePausedRef = useRef<boolean | null>(null);
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const resizeModeRef = useRef(resizeMode);
  resizeModeRef.current = resizeMode;
  const subtitleDelayMsRef = useRef(subtitleDelayMs);
  subtitleDelayMsRef.current = subtitleDelayMs;
  const autoLoadSubtitlesRef = useRef(settings.autoLoadSubtitles);
  autoLoadSubtitlesRef.current = settings.autoLoadSubtitles;
  const autoPlayNextRef = useRef(settings.autoPlayNext);
  autoPlayNextRef.current = settings.autoPlayNext;
  const nextEpBusyRef = useRef(nextEpBusy);
  nextEpBusyRef.current = nextEpBusy;
  const wtRef = useRef(wt);
  wtRef.current = wt;

  const enqueueNativeOp = useCallback((fn: () => Promise<void>): Promise<void> => {
    const next = nativeOpQueueRef.current.then(fn, fn);
    nativeOpQueueRef.current = next;
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .nativePlayerAvailable()
      .then((res) => {
        if (!cancelled) setNativeAvailable(res.available);
      })
      .catch(() => {
        if (!cancelled) setNativeAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const seekStep = Math.max(1, settings.seekStepSecs || 10);
  const skipIntroSecs = Math.max(0, settings.skipIntroSecs || 0);
  const activeLink = session.links[session.selectedLinkIndex] ?? session.links[0];
  const activeLinkKey = activeLink
    ? `${activeLink.url}::${activeLink.linkType ?? ''}::${activeLink.referer ?? ''}`
    : '';

  const triedUrlsRef = useRef<Set<string>>(
    new Set(activeLink?.url ? [activeLink.url] : []),
  );
  const activeAttemptKeyRef = useRef<string>('');
  const handledFailureKeyRef = useRef<string | null>(null);
  const streamSrcRef = useRef<string | null>(null);
  streamSrcRef.current = streamSrc;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const bufferedEndRef = useRef(0);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const controlsHoveredRef = useRef(false);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const hudVisibleRef = useRef(hudVisible);
  hudVisibleRef.current = hudVisible;
  const activeDrawerRef = useRef(activeDrawer);
  activeDrawerRef.current = activeDrawer;
  const lastPointerMoveRef = useRef<number>(0);
  const lastTimeUpdateRef = useRef<number>(0);
  const lastCueKeyRef = useRef<string>('');

  useEffect(() => {
    triedUrlsRef.current = new Set(activeLink?.url ? [activeLink.url] : []);
    handledFailureKeyRef.current = null;
  }, [session.apiName, session.mediaUrl, session.episodeData]);

  useEffect(() => {
    if (activeLink?.url) {
      triedUrlsRef.current.add(activeLink.url);
    }
    handledFailureKeyRef.current = null;
  }, [activeLink?.url]);

  const findNextPlayableIndex = useCallback((onlyUntried: boolean): number => {
    const { links, selectedLinkIndex } = sessionRef.current;
    const total = links.length;
    for (let offset = 1; offset < total; offset += 1) {
      const idx = (selectedLinkIndex + offset) % total;
      const link = links[idx];
      if (!link || !isPlayableStreamLink(link)) continue;
      if (onlyUntried && triedUrlsRef.current.has(link.url)) continue;
      return idx;
    }
    return -1;
  }, []);

  const handleSourceFailure = useCallback(
    (attemptKey: string, errorMessage: string) => {
      if (attemptKey !== activeAttemptKeyRef.current) return;
      if (handledFailureKeyRef.current === attemptKey) return;
      handledFailureKeyRef.current = attemptKey;

      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }

      const currentSession = sessionRef.current;
      const failedLink = currentSession.links[currentSession.selectedLinkIndex];
      if (failedLink?.url) {
        triedUrlsRef.current.add(failedLink.url);
      }

      const nextIdx = findNextPlayableIndex(true);
      if (nextIdx >= 0) {
        const playableTotal = currentSession.links.filter(
          isPlayableStreamLink,
        ).length;
        const triedPlayableCount = currentSession.links.filter(
          (l) => isPlayableStreamLink(l) && triedUrlsRef.current.has(l.url),
        ).length;
        const nextNum = Math.min(playableTotal, triedPlayableCount + 1);

        notify(
          `Source failed — trying next server (${nextNum}/${playableTotal})...`,
          'info',
        );

        const pos = nativeActiveRef.current
          ? currentTimeRef.current > 0
            ? currentTimeRef.current
            : currentSession.startSecs ?? 0
          : (() => {
              const rawVideoPos = videoRef.current?.currentTime ?? 0;
              const absPos = isRemuxActiveRef.current
                ? remuxOffsetRef.current + rawVideoPos
                : rawVideoPos;
              return Number.isFinite(absPos) && absPos > 0
                ? absPos
                : currentSession.startSecs ?? currentTimeRef.current;
            })();

        setStreamError(null);
        setLoadingStream(true);
        onSessionChangeRef.current({
          ...currentSession,
          selectedLinkIndex: nextIdx,
          startSecs: pos,
        });
        return;
      }

      setStreamError(errorMessage);
      setLoadingStream(false);
    },
    [findNextPlayableIndex, notify],
  );

  const handleTryNextSource = useCallback(() => {
    const currentSession = sessionRef.current;
    const untriedIdx = findNextPlayableIndex(true);
    const nextIdx = untriedIdx >= 0 ? untriedIdx : findNextPlayableIndex(false);
    if (nextIdx < 0) return;

    const pos = nativeActiveRef.current
      ? currentTimeRef.current > 0
        ? currentTimeRef.current
        : currentSession.startSecs ?? 0
      : (() => {
          const rawVideoPos = videoRef.current?.currentTime ?? 0;
          const absPos = isRemuxActiveRef.current
            ? remuxOffsetRef.current + rawVideoPos
            : rawVideoPos;
          return Number.isFinite(absPos) && absPos > 0
            ? absPos
            : currentSession.startSecs ?? currentTimeRef.current;
        })();

    setStreamError(null);
    setLoadingStream(true);
    onSessionChangeRef.current({
      ...currentSession,
      selectedLinkIndex: nextIdx,
      startSecs: pos,
    });
  }, [findNextPlayableIndex]);

  useEffect(() => {
    setSubtitleDelayMs(settings.subtitleDelayMs ?? 0);
  }, [settings.subtitleDelayMs]);

  useEffect(() => {
    setResizeMode(settings.resizeMode || 'contain');
  }, [settings.resizeMode]);

  const persistProgress = useCallback(
    async (pos?: number, dur?: number): Promise<void> => {
      const video = videoRef.current;
      const rawPos = video?.currentTime ?? 0;
      const computedPos = isRemuxActiveRef.current
        ? remuxOffsetRef.current + rawPos
        : rawPos;
      // Preserve last known timeline position if <video> reset to 0 during src switch/unmount
      const positionSecs =
        pos ??
        (nativeActiveRef.current
          ? currentTimeRef.current
          : computedPos > 0.5
          ? computedPos
          : Math.max(computedPos, currentTimeRef.current));
      const probedDur = probedMedia?.durationSecs ?? 0;
      const rawDur = video?.duration ?? 0;
      const resolvedDur = nativeActiveRef.current
        ? durationRef.current
        : Number.isFinite(rawDur) && rawDur > 0
        ? rawDur
        : probedDur;
      const durationSecs = dur ?? resolvedDur;
      if (!Number.isFinite(positionSecs) || positionSecs <= 0) return;

      try {
        await api.saveWatchProgress({
          id: `${session.apiName}::${session.mediaUrl}::${session.episodeData}`,
          apiName: session.apiName,
          mediaUrl: session.mediaUrl,
          episodeData: session.episodeData,
          title: session.title,
          episodeName: session.episodeName ?? null,
          season: session.season ?? null,
          episode: session.episode ?? null,
          posterUrl: session.posterUrl ?? null,
          positionSecs,
          durationSecs: Number.isFinite(durationSecs) ? durationSecs : 0,
          updatedAt: Math.floor(Date.now() / 1000),
        });
      } catch {
        // ignore persistence errors on teardown
      }
    },
    [probedMedia?.durationSecs, session],
  );

  const applyVolume = useCallback((nextVol: number, nextMuted?: boolean) => {
    const clamped = Math.round(Math.min(1, Math.max(0, nextVol)) * 100) / 100;
    const resolvedMuted = nextMuted !== undefined ? nextMuted : clamped === 0;
    volumeRef.current = clamped;
    mutedRef.current = resolvedMuted;
    const video = videoRef.current;
    if (video) {
      video.volume = clamped;
      video.muted = resolvedMuted;
    }
    if (nativeActiveRef.current) {
      void api
        .nativePlayerCommand('set_volume', Math.round(clamped * 100))
        .catch(() => {});
      void api.nativePlayerCommand('set_mute', resolvedMuted).catch(() => {});
    }
    setVolume(clamped);
    setMuted(resolvedMuted);
    try {
      localStorage.setItem(STORAGE_VOLUME_KEY, String(clamped));
      localStorage.setItem(STORAGE_MUTED_KEY, String(resolvedMuted));
    } catch {
      // ignore storage errors
    }
  }, []);

  const applyMuted = useCallback((nextMuted: boolean) => {
    mutedRef.current = nextMuted;
    const video = videoRef.current;
    if (video) {
      video.muted = nextMuted;
    }
    if (nativeActiveRef.current) {
      void api.nativePlayerCommand('set_mute', nextMuted).catch(() => {});
    }
    setMuted(nextMuted);
    try {
      localStorage.setItem(STORAGE_MUTED_KEY, String(nextMuted));
    } catch {
      // ignore storage errors
    }
  }, []);

  // Apply persisted volume/mute immediately when <video> mounts
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volumeRef.current;
    video.muted = mutedRef.current;
  }, []);

  const scheduleHideHud = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (
        controlsHoveredRef.current ||
        activeDrawerRef.current !== null ||
        !playingRef.current
      ) {
        return;
      }
      hudVisibleRef.current = false;
      setHudVisible(false);
      setActiveDrawer(null);
    }, HUD_IDLE_MS);
  }, []);

  const revealHud = useCallback(() => {
    if (!hudVisibleRef.current) {
      hudVisibleRef.current = true;
      setHudVisible(true);
    }
    scheduleHideHud();
  }, [scheduleHideHud]);

  const handlePointerMove = useCallback(() => {
    if (!hudVisibleRef.current) {
      hudVisibleRef.current = true;
      setHudVisible(true);
      lastPointerMoveRef.current = performance.now();
      scheduleHideHud();
      return;
    }
    const now = performance.now();
    if (now - lastPointerMoveRef.current >= POINTER_MOVE_THROTTLE_MS) {
      lastPointerMoveRef.current = now;
      scheduleHideHud();
    }
  }, [scheduleHideHud]);

  useEffect(() => {
    revealHud();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [revealHud]);

  useEffect(() => {
    if (playing && hudVisible) {
      scheduleHideHud();
    } else if (!playing) {
      if (!hudVisibleRef.current) {
        hudVisibleRef.current = true;
        setHudVisible(true);
      }
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    }
  }, [playing, hudVisible, scheduleHideHud]);

  // Resolve local proxy URLs for stream & initial subtitles
  useEffect(() => {
    let cancelled = false;
    const currentLink = activeLink;
    const attemptKey = `${session.episodeData}::${activeLinkKey}`;
    activeAttemptKeyRef.current = attemptKey;

    nativeVideoReadyRef.current = false;
    setNativeVideoReady(false);

    if (!currentLink) {
      setStreamSrc(null);
      setStreamError('No stream link selected.');
      setLoadingStream(false);
      return;
    }

    baseStreamSrcRef.current = null;
    setStreamSrc(null);
    setLoadingStream(true);
    setStreamError(null);
    setHlsLevels([]);
    setSelectedHlsLevel(-1);
    setHlsAudioTracks([]);
    setSelectedHlsAudio(-1);
    setNativeAudioTracks([]);
    setNativeSubtitleTracks([]);
    setNativeVideoTracks([]);
    setNativeSelectedAid(null);
    setNativeSelectedSid(null);
    setNativeSelectedVid(null);
    setNativeVideoAuto(true);
    setNativeBufferingPct(100);
    nativeEofHandledRef.current = false;
    nativeSubPrefAppliedRef.current = false;
    lastNativePausedRef.current = null;
    setProbedMedia(null);
    setDuration(0);
    durationRef.current = 0;
    setScrubTime(null);
    setStreamStats(null);
    setNativeDiag(null);
    setIsRemuxActive(false);
    isRemuxActiveRef.current = false;
    setRemuxOffsetSecs(0);
    remuxOffsetRef.current = 0;
    setSelectedDirectAudioIdx(0);
    setSilentAudioWarning(false);
    setSilentWarningDismissed(false);
    directSessionBaseRef.current = null;
    sessionBaseRef.current = null;
    autoRemuxTriggeredRef.current = false;
    silentCheckDoneRef.current = false;
    initialSeekAppliedRef.current = false;
    const resumeStart = sessionRef.current.startSecs ?? 0;
    currentTimeRef.current = resumeStart;
    setCurrentTime(resumeStart);

    const initialSubtitles = sessionRef.current.subtitles ?? [];
    resolvedSourceSubUrlsRef.current = new Set(
      initialSubtitles.map((s) => s.url).filter(Boolean),
    );

    Promise.all([
      api.createStreamSession(
        currentLink.url,
        currentLink.referer,
        currentLink.headers,
        currentLink.linkType,
      ),
      Promise.all(
        initialSubtitles.map(async (sub) => {
          try {
            const src = await api.createSubtitleUrl(sub.url, sub.headers);
            return { lang: sub.lang, src };
          } catch {
            return null;
          }
        }),
      ),
    ])
      .then(([resolvedStream, resolvedSubs]) => {
        if (cancelled) return;
        baseStreamSrcRef.current = resolvedStream;
        if (resolvedStream.endsWith('/direct')) {
          const base = resolvedStream.slice(0, -'/direct'.length);
          directSessionBaseRef.current = base;
          sessionBaseRef.current = base;
        } else if (resolvedStream.endsWith('/index.m3u8')) {
          sessionBaseRef.current = resolvedStream.slice(0, -'/index.m3u8'.length);
        }
        const validSubs = resolvedSubs.filter(
          (s): s is { lang: string; src: string } => s !== null,
        );
        subtitleUrlsRef.current = validSubs;
        setSubtitleUrls(validSubs);
        let initialSubIdx = -1;
        if (settings.autoLoadSubtitles && validSubs.length > 0) {
          const prefLang = (
            settings.preferredSubtitleLanguage ||
            settings.preferredLanguage ||
            'en'
          ).toLowerCase();
          const prefIdx = validSubs.findIndex((s) =>
            s.lang.toLowerCase().includes(prefLang),
          );
          initialSubIdx = prefIdx >= 0 ? prefIdx : 0;
        }
        selectedSubIndexRef.current = initialSubIdx;
        setSelectedSubIndex(initialSubIdx);
        setStreamSrc(resolvedStream);
      })
      .catch((err) => {
        if (cancelled) return;
        handleSourceFailure(attemptKey, extractErrorMessage(err));
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeLinkKey,
    handleSourceFailure,
    session.episodeData,
    settings.autoLoadSubtitles,
    settings.preferredLanguage,
    settings.preferredSubtitleLanguage,
  ]);

  // Incrementally resolve subtitles discovered in the background without restarting playback
  useEffect(() => {
    const newSubs = session.subtitles.filter(
      (s) => s.url && !resolvedSourceSubUrlsRef.current.has(s.url),
    );
    if (newSubs.length === 0) return;

    for (const s of newSubs) {
      resolvedSourceSubUrlsRef.current.add(s.url);
    }

    let cancelled = false;
    Promise.all(
      newSubs.map(async (sub) => {
        try {
          const src = await api.createSubtitleUrl(sub.url, sub.headers);
          return { lang: sub.lang, src };
        } catch {
          return null;
        }
      }),
    )
      .then((resolved) => {
        if (cancelled) return;
        const valid = resolved.filter(
          (s): s is { lang: string; src: string } => s !== null,
        );
        if (valid.length === 0) return;

        const merged = [...subtitleUrlsRef.current, ...valid];
        subtitleUrlsRef.current = merged;
        setSubtitleUrls(merged);

        if (nativeActiveRef.current) {
          for (const sub of valid) {
            void api
              .nativePlayerCommand('add_subtitle', {
                url: sub.src,
                lang: sub.lang,
                title: sub.lang,
                select: false,
              })
              .catch(() => {});
          }
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [session.subtitles, session.episodeData, activeLinkKey]);

  // Keep WebView2 backing transparent ONLY when native video is actively rendering frames
  useEffect(() => {
    if (nativeActive && nativeVideoReady) {
      document.documentElement.classList.add('cs-native-video-active');
    } else {
      document.documentElement.classList.remove('cs-native-video-active');
    }
  }, [nativeActive, nativeVideoReady]);

  // Attach Native 4K Engine (libmpv) or Web Player (hls.js / HTML5 <video>)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamSrc || !activeLink || nativeAvailable === null) return;

    const attemptKey = activeAttemptKeyRef.current;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    bufferedEndRef.current = 0;
    setBufferedEnd(0);
    lastTimeUpdateRef.current = 0;

    const useNative = nativeAvailable === true && engineMode === 'native';

    if (useNative) {
      let cancelled = false;

      // Ensure HTML5 <video> is completely idle so it never competes for bandwidth/audio
      video.pause();
      video.removeAttribute('src');
      video.load();

      nativeActiveRef.current = true;
      nativeVideoReadyRef.current = false;
      setNativeActive(true);
      setNativeVideoReady(false);
      setSilentAudioWarning(false);
      setLoadingStream(true);
      nativeEofHandledRef.current = false;
      nativeSubPrefAppliedRef.current = false;
      lastNativePausedRef.current = null;

      const nativeUrl =
        streamSrc.includes('/remux') && baseStreamSrcRef.current
          ? baseStreamSrcRef.current
          : streamSrc;
      const startPos =
        currentTimeRef.current > 0.5
          ? currentTimeRef.current
          : session.startSecs ?? 0;

      const externalSubs: NativeExternalSubtitle[] = subtitleUrlsRef.current.map(
        (sub, idx) => ({
          url: sub.src,
          lang: sub.lang,
          title: sub.lang,
          selected:
            autoLoadSubtitlesRef.current && idx === selectedSubIndexRef.current,
        }),
      );

      void enqueueNativeOp(async () => {
        if (cancelled) return;
        try {
          await api.nativePlayerOpen({
            url: nativeUrl,
            startSecs: startPos > 0.5 ? startPos : 0,
            volume: Math.round(volumeRef.current * 100),
            muted: mutedRef.current,
            playbackRate: playbackRateRef.current,
            resizeMode: resizeModeRef.current,
            subtitles: externalSubs,
            subtitleStyle: {
              fontSize: settings.subtitleFontSize,
              fontFamily: settings.subtitleFontFamily,
              color: settings.subtitleColor,
              bgColor: settings.subtitleBgColor,
              bgOpacity: settings.subtitleBgOpacity,
              edgeStyle: settings.subtitleEdgeStyle,
              bottomOffset: settings.subtitleBottomOffset,
              delayMs: subtitleDelayMsRef.current,
            },
            streamPerformanceMode: settings.streamPerformanceMode,
            allowInsecureSsl: settings.allowInsecureSsl,
            title: session.episodeName
              ? `${session.title} - ${session.episodeName}`
              : session.title,
            referer: nativeUrl.startsWith('http://127.0.0.1:')
              ? null
              : activeLink.referer ?? null,
            headers: nativeUrl.startsWith('http://127.0.0.1:')
              ? null
              : activeLink.headers ?? null,
            audioDelayMs,
            audioNightMode,
            audioEqBands,
          });
        } catch (err) {
          if (cancelled) return;
          nativeActiveRef.current = false;
          nativeVideoReadyRef.current = false;
          setNativeActive(false);
          setNativeVideoReady(false);
          document.documentElement.classList.remove('cs-native-video-active');
          void api.nativePlayerClose().catch(() => {});
          notify(
            `Native 4K Engine unavailable (${extractErrorMessage(err)}) — switched to Web Player`,
            'info',
          );
          setEngineMode('web');
        }
      });

      return () => {
        cancelled = true;
        nativeActiveRef.current = false;
        nativeVideoReadyRef.current = false;
        setNativeActive(false);
        setNativeVideoReady(false);
        document.documentElement.classList.remove('cs-native-video-active');
        void enqueueNativeOp(() => api.nativePlayerClose().catch(() => {}));
      };
    }

    nativeActiveRef.current = false;
    nativeVideoReadyRef.current = false;
    setNativeActive(false);
    setNativeVideoReady(false);
    document.documentElement.classList.remove('cs-native-video-active');

    video.volume = volumeRef.current;
    video.muted = mutedRef.current;

    const isHls =
      !streamSrc.includes('/remux') &&
      (activeLink.linkType === 'M3u8' ||
        activeLink.url.toLowerCase().includes('.m3u8'));

    const applyInitialSeek = () => {
      const target =
        currentTimeRef.current > 1
          ? currentTimeRef.current
          : session.startSecs ?? 0;
      if (
        !isRemuxActiveRef.current &&
        !initialSeekAppliedRef.current &&
        target > 1 &&
        Number.isFinite(target)
      ) {
        if (Math.abs(video.currentTime - target) > 2) {
          try {
            video.currentTime = target;
          } catch {
            // retry on canplay if browser wasn't seekable yet at loadedmetadata
          }
        }
        if (Math.abs(video.currentTime - target) <= 2 || video.readyState >= 3) {
          initialSeekAppliedRef.current = true;
        }
      } else if (!isRemuxActiveRef.current && target <= 1) {
        initialSeekAppliedRef.current = true;
      }
      video.volume = volumeRef.current;
      video.muted = mutedRef.current;
      video.playbackRate = playbackRateRef.current;
      video.play().catch(() => {});
      setLoadingStream(false);
    };

    let onLoaded: (() => void) | null = null;
    let onCanPlay: (() => void) | null = null;
    let onSeeked: (() => void) | null = null;

    if (isHls && Hls.isSupported()) {
      const resumePos =
        !initialSeekAppliedRef.current && (session.startSecs ?? 0) > 1
          ? session.startSecs!
          : -1;
      const hls = new Hls(buildHlsConfig(settings.streamPerformanceMode, resumePos));
      hlsRef.current = hls;
      hls.loadSource(streamSrc);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setHlsLevels(
          hls.levels.map((lvl, idx) => ({
            index: idx,
            height: lvl.height || 0,
            bitrate: lvl.bitrate || 0,
          })),
        );
        setSelectedHlsLevel(hls.currentLevel);
        if (resumePos > 1) {
          initialSeekAppliedRef.current = true;
        }
        applyInitialSeek();
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
        setSelectedHlsLevel(hls.autoLevelEnabled ? -1 : data.level);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
        const mapped = data.audioTracks.map((t, i) => ({
          id: typeof t.id === 'number' ? t.id : i,
          name: t.name || t.lang || `Audio ${i + 1}`,
          lang: t.lang,
        }));
        setHlsAudioTracks(mapped);
        if (mapped.length > 1) {
          const pref = (settings.preferredLanguage || 'en').toLowerCase();
          const matched = mapped.find(
            (t) =>
              t.lang?.toLowerCase().includes(pref) ||
              t.name.toLowerCase().includes(pref),
          );
          if (matched && hls.audioTrack !== matched.id) {
            hls.audioTrack = matched.id;
          }
        }
        setSelectedHlsAudio(hls.audioTrack);
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_ev, data) => {
        setSelectedHlsAudio(data.id);
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          handleSourceFailure(
            attemptKey,
            `HLS playback error: ${data.details}`,
          );
        }
      });
    } else {
      video.src = streamSrc;
      onLoaded = () => applyInitialSeek();
      onCanPlay = () => applyInitialSeek();
      onSeeked = () => {
        const target =
          currentTimeRef.current > 1 ? currentTimeRef.current : session.startSecs ?? 0;
        if (target <= 1 || Math.abs(video.currentTime - target) <= 3) {
          initialSeekAppliedRef.current = true;
        }
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.addEventListener('canplay', onCanPlay);
      video.addEventListener('seeked', onSeeked);
    }

    // Background audio/codec inspection on direct MKV/MP4 proxy streams
    const directBase = directSessionBaseRef.current;
    if (!isHls && directBase && !probedMedia && !streamSrc.includes('/remux')) {
      fetch(`${directBase}/tracks`)
        .then((r) => (r.ok ? r.json() : null))
        .then((info: StreamMediaInfo | null) => {
          if (!info) return;
          setProbedMedia(info);
          if (info.durationSecs && info.durationSecs > 0) {
            setDuration((prev) =>
              Number.isFinite(prev) && prev > 0 ? prev : info.durationSecs!,
            );
          }
          if (
            info.needsAudioTranscode &&
            info.ffmpegAvailable &&
            !autoRemuxTriggeredRef.current
          ) {
            autoRemuxTriggeredRef.current = true;
            const pref = (settings.preferredLanguage || 'en').toLowerCase();
            const preferredTrack =
              info.audioTracks.find(
                (t) =>
                  t.language?.toLowerCase().includes(pref) ||
                  t.title?.toLowerCase().includes(pref),
              ) ?? info.audioTracks[0];
            const audioIdx = preferredTrack?.index ?? 0;
            const livePos = videoRef.current?.currentTime ?? 0;
            const resumeFallback = session.startSecs ?? 0;
            const curPos =
              !initialSeekAppliedRef.current && resumeFallback > livePos
                ? resumeFallback
                : remuxOffsetRef.current + Math.max(livePos, currentTimeRef.current);
            initialSeekAppliedRef.current = true;
            setSelectedDirectAudioIdx(audioIdx);
            setRemuxOffsetSecs(curPos);
            remuxOffsetRef.current = curPos;
            setIsRemuxActive(true);
            isRemuxActiveRef.current = true;
            currentTimeRef.current = curPos;
            setCurrentTime(curPos);
            setLoadingStream(true);
            setStreamSrc(
              `${directBase}/remux?audio=${audioIdx}&start=${Math.max(0, curPos).toFixed(2)}`,
            );
            notify(
              'Converted surround audio track (AC-3/DTS -> AAC) for smooth playback',
              'info',
            );
          }
        })
        .catch(() => {});
    }

    return () => {
      if (onLoaded) video.removeEventListener('loadedmetadata', onLoaded);
      if (onCanPlay) video.removeEventListener('canplay', onCanPlay);
      if (onSeeked) video.removeEventListener('seeked', onSeeked);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      } else if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamSrc, nativeAvailable, engineMode]);

  // Keep native textTracks parsed in 'hidden' mode so our custom styled subtitle overlay
  // renders with exact fontFamily, bgColor, edgeStyle, bottomOffset, and delayMs.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i += 1) {
      tracks[i].mode = i === selectedSubIndex ? 'hidden' : 'disabled';
    }
    if (selectedSubIndex < 0 && lastCueKeyRef.current !== '') {
      lastCueKeyRef.current = '';
      setActiveCueLines([]);
    }
  }, [selectedSubIndex, subtitleUrls]);

  // Sync active subtitle cues with subtitleDelayMs, deduplicating identical cue text
  const updateSubtitleOverlay = useCallback(
    (timeSecs: number) => {
      const video = videoRef.current;
      if (!video || selectedSubIndex < 0) {
        if (lastCueKeyRef.current !== '') {
          lastCueKeyRef.current = '';
          setActiveCueLines([]);
        }
        return;
      }
      const track = video.textTracks[selectedSubIndex];
      if (!track || !track.cues) {
        if (lastCueKeyRef.current !== '') {
          lastCueKeyRef.current = '';
          setActiveCueLines([]);
        }
        return;
      }
      const adjustedTime = timeSecs - subtitleDelayMs / 1000;
      const lines: string[] = [];
      for (let i = 0; i < track.cues.length; i += 1) {
        const cue = track.cues[i] as VTTCue;
        if (adjustedTime >= cue.startTime && adjustedTime <= cue.endTime) {
          if (cue.text) {
            const stripped = cue.text.replace(/<[^>]+>/g, '').trim();
            if (stripped) lines.push(stripped);
          }
        }
      }
      const cueKey = lines.join('\n');
      if (cueKey !== lastCueKeyRef.current) {
        lastCueKeyRef.current = cueKey;
        setActiveCueLines(lines);
      }
    },
    [selectedSubIndex, subtitleDelayMs],
  );

  useEffect(() => {
    updateSubtitleOverlay(videoRef.current?.currentTime ?? currentTimeRef.current);
  }, [subtitleDelayMs, selectedSubIndex, updateSubtitleOverlay]);

  // Periodic watch progress save every 5 seconds while playing
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      void persistProgress();
    }, 5000);
    return () => window.clearInterval(id);
  }, [playing, persistProgress]);

  // Save on actual unmount and ensure native libmpv is closed cleanly
  const persistProgressRef = useRef(persistProgress);
  persistProgressRef.current = persistProgress;
  const handleSourceFailureRef = useRef(handleSourceFailure);
  handleSourceFailureRef.current = handleSourceFailure;
  const handleNextEpisodeRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const hasNextEpisodeRef = useRef(false);

  useEffect(() => {
    return () => {
      document.documentElement.classList.remove('cs-native-video-active');
      if (isPopupModeRef.current) {
        isPopupModeRef.current = false;
        void api.setWindowPopupMode(false).catch(() => {});
      }
      void persistProgressRef.current();
      void enqueueNativeOp(() => api.nativePlayerClose().catch(() => {}));
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    };
  }, [enqueueNativeOp]);

  // Subscribe to ~150ms native libmpv state events
  useEffect(() => {
    if (!api.isTauriEnv()) return;
    let unlisten: (() => void) | null = null;
    let mounted = true;

    listen<NativePlayerState>('native-player-state', (event) => {
      if (!mounted || !nativeActiveRef.current) return;
      const st = event.payload;
      if (!st) return;

      if (st.error) {
        handleSourceFailureRef.current(activeAttemptKeyRef.current, st.error);
        return;
      }

      if (
        !nativeVideoReadyRef.current &&
        st.active &&
        (st.videoReady === true || st.timePos > 0.05)
      ) {
        nativeVideoReadyRef.current = true;
        setNativeVideoReady(true);
      }

      if (st.duration > 0 || st.timePos >= 1) {
        initialSeekAppliedRef.current = true;
      }

      const isPlaying = st.active && !st.paused && !st.eofReached;
      if (playingRef.current !== isPlaying) {
        playingRef.current = isPlaying;
        setPlaying(isPlaying);
      }

      // Broadcast Watch Together play/pause transitions
      if (lastNativePausedRef.current !== null && lastNativePausedRef.current !== st.paused) {
        const curWt = wtRef.current;
        if (
          curWt.connected &&
          (curWt.isHost || curWt.allowGuestControl) &&
          performance.now() > suppressBroadcastUntilRef.current
        ) {
          curWt.broadcastSync({
            action: st.paused ? 'pause' : 'play',
            playing: !st.paused,
            positionSecs: st.timePos,
            playbackRate: st.speed || playbackRateRef.current,
          });
        }
        if (st.paused) {
          void persistProgressRef.current(st.timePos, st.duration);
        }
      }
      lastNativePausedRef.current = st.paused;

      const stillInitialLoading =
        st.active && st.duration <= 0 && st.timePos <= 0 && !st.eofReached && !st.error;
      const isBuffering = st.pausedForCache || stillInitialLoading;
      setLoadingStream(isBuffering);
      setNativeBufferingPct(Math.round(st.bufferingPercent ?? 0));

      const pendingResume =
        !initialSeekAppliedRef.current &&
        (sessionRef.current.startSecs ?? 0) > 1 &&
        st.timePos < 1;
      if (!pendingResume) {
        currentTimeRef.current = st.timePos;
      }

      if (
        Number.isFinite(st.duration) &&
        st.duration > 0 &&
        Math.abs(st.duration - durationRef.current) >= 0.25
      ) {
        durationRef.current = st.duration;
        setDuration(st.duration);
      }

      if (
        Number.isFinite(st.bufferedEnd) &&
        (Math.abs(st.bufferedEnd - bufferedEndRef.current) >= 0.5 ||
          (st.duration > 0 && st.bufferedEnd >= st.duration))
      ) {
        bufferedEndRef.current = st.bufferedEnd;
        setBufferedEnd(st.bufferedEnd);
      }

      if (
        !pendingResume &&
        (hudVisibleRef.current ||
          !isPlaying ||
          activeDrawerRef.current !== null ||
          st.eofReached)
      ) {
        const now = performance.now();
        const isAtEnd = st.duration > 0 && st.timePos >= st.duration - 0.1;
        if (now - lastTimeUpdateRef.current >= TIME_UPDATE_THROTTLE_MS || isAtEnd) {
          lastTimeUpdateRef.current = now;
          setCurrentTime(st.timePos);
        }
      }

      setNativeAudioTracks((prev) =>
        tracksEqual(prev, st.audioTracks) ? prev : st.audioTracks,
      );
      setNativeSubtitleTracks((prev) =>
        tracksEqual(prev, st.subtitleTracks) ? prev : st.subtitleTracks,
      );
      setNativeVideoTracks((prev) =>
        tracksEqual(prev, st.videoTracks) ? prev : st.videoTracks,
      );
      if (Array.isArray(st.chapters)) {
        const nextChapters = st.chapters;
        setNativeChapters((prev) =>
          chaptersEqual(prev, nextChapters) ? prev : nextChapters,
        );
      }
      setNativeSelectedAid(st.selectedAid ?? null);
      setNativeSelectedSid(st.selectedSid ?? null);
      setNativeSelectedVid(st.selectedVid ?? null);
      if (
        st.videoCodec ||
        st.hwdecCurrent ||
        st.videoPixelFormat ||
        typeof st.demuxerCacheBytes === 'number'
      ) {
        const nextCodec = st.videoCodec ?? undefined;
        const nextHwdec = st.hwdecCurrent ?? undefined;
        const nextPixfmt = st.videoPixelFormat ?? undefined;
        const nextCacheMb =
          typeof st.demuxerCacheBytes === 'number' && st.demuxerCacheBytes >= 0
            ? Math.round(st.demuxerCacheBytes / (1024 * 1024))
            : undefined;
        setNativeDiag((prev) => {
          if (
            prev &&
            prev.codec === nextCodec &&
            prev.hwdec === nextHwdec &&
            prev.pixfmt === nextPixfmt &&
            (prev.cacheMb === nextCacheMb ||
              (prev.cacheMb !== undefined &&
                nextCacheMb !== undefined &&
                Math.abs(prev.cacheMb - nextCacheMb) < 4))
          ) {
            return prev;
          }
          return {
            codec: nextCodec,
            hwdec: nextHwdec,
            pixfmt: nextPixfmt,
            cacheMb: nextCacheMb,
          };
        });
      }

      if (!nativeSubPrefAppliedRef.current && st.subtitleTracks.length > 0) {
        nativeSubPrefAppliedRef.current = true;
        if (!autoLoadSubtitlesRef.current && st.selectedSid != null) {
          void api.nativePlayerCommand('set_subtitle_track', 'no').catch(() => {});
        }
      }

      if (st.eofReached && !nativeEofHandledRef.current) {
        nativeEofHandledRef.current = true;
        if (st.duration > 0) {
          currentTimeRef.current = st.duration;
          setCurrentTime(st.duration);
        }
        void persistProgressRef.current(
          st.duration > 0 ? st.duration : st.timePos,
          st.duration,
        );
        if (
          autoPlayNextRef.current &&
          hasNextEpisodeRef.current &&
          !nextEpBusyRef.current
        ) {
          void handleNextEpisodeRef.current();
        }
      } else if (!st.eofReached && nativeEofHandledRef.current) {
        nativeEofHandledRef.current = false;
      }
    })
      .then((fn) => {
        if (!mounted) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (unlisten) unlisten();
    };
  }, []);

  // Poll live proxy Turbo/HLS throughput stats while HUD is open or buffering
  useEffect(() => {
    const base = sessionBaseRef.current;
    if (!base || (!hudVisible && !loadingStream && playing)) return;
    let cancelled = false;
    const poll = () => {
      fetch(`${base}/stats`)
        .then((r) => (r.ok ? r.json() : null))
        .then((snap: StreamStatsSnapshot | null) => {
          if (!cancelled && snap) {
            setStreamStats(snap);
            if (snap.throughputBps > 0) {
              recordMeasuredBandwidthBps(snap.throughputBps);
            }
          }
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [streamSrc, hudVisible, loadingStream, playing]);

  // Sync native window fullscreen state on mount
  useEffect(() => {
    let mounted = true;
    api
      .isWindowFullscreen()
      .then((fs) => {
        if (mounted) {
          isFullscreenRef.current = fs;
          setIsFullscreen(fs);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const togglePlay = useCallback(() => {
    if (nativeActiveRef.current) {
      if (nativeEofHandledRef.current) {
        nativeEofHandledRef.current = false;
        currentTimeRef.current = 0;
        setCurrentTime(0);
        void api.nativePlayerCommand('seek', 0).catch(() => {});
        void api.nativePlayerCommand('play').catch(() => {});
      } else {
        const nextPlaying = !playingRef.current;
        playingRef.current = nextPlaying;
        setPlaying(nextPlaying);
        void api.nativePlayerCommand('toggle_pause').catch(() => {});
      }
      revealHud();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
    revealHud();
  }, [revealHud]);

  const syncBuffered = useCallback((video: HTMLVideoElement) => {
    const buf = video.buffered;
    if (!buf || buf.length === 0) return;
    const t = video.currentTime;
    let maxEnd = 0;
    for (let i = 0; i < buf.length; i += 1) {
      if (buf.start(i) <= t + 1 && buf.end(i) > maxEnd) {
        maxEnd = buf.end(i);
      }
    }
    if (maxEnd === 0) {
      maxEnd = buf.end(buf.length - 1);
    }
    const absEnd = (isRemuxActiveRef.current ? remuxOffsetRef.current : 0) + maxEnd;
    const dur = Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : probedMedia?.durationSecs ?? 0;
    if (Math.abs(absEnd - bufferedEndRef.current) >= 0.5 || (dur > 0 && absEnd >= dur)) {
      bufferedEndRef.current = absEnd;
      setBufferedEnd(absEnd);
    }
  }, [probedMedia?.durationSecs]);

  const switchRemuxStream = useCallback(
    (audioIdx: number, seekPosSecs: number) => {
      const directBase = directSessionBaseRef.current;
      if (!directBase) return false;
      const clampedStart = Math.max(0, seekPosSecs);
      initialSeekAppliedRef.current = true;
      setSilentAudioWarning(false);
      setSelectedDirectAudioIdx(audioIdx);
      setRemuxOffsetSecs(clampedStart);
      remuxOffsetRef.current = clampedStart;
      setIsRemuxActive(true);
      isRemuxActiveRef.current = true;
      setLoadingStream(true);
      currentTimeRef.current = clampedStart;
      setCurrentTime(clampedStart);
      setStreamSrc(
        `${directBase}/remux?audio=${audioIdx}&start=${clampedStart.toFixed(2)}`,
      );
      return true;
    },
    [],
  );

  const commitSeekTarget = useCallback(
    (next: number) => {
      initialSeekAppliedRef.current = true;
      if (nativeActiveRef.current) {
        lastTimeUpdateRef.current = performance.now();
        currentTimeRef.current = next;
        setCurrentTime(next);
        void api.nativePlayerCommand('seek', next).catch(() => {});
        if (
          wt.connected &&
          (wt.isHost || wt.allowGuestControl) &&
          performance.now() > suppressBroadcastUntilRef.current
        ) {
          wt.broadcastSync({
            action: 'seek',
            playing: playingRef.current,
            positionSecs: next,
            playbackRate: playbackRateRef.current,
          });
        }
        revealHud();
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      if (isRemuxActiveRef.current && directSessionBaseRef.current) {
        switchRemuxStream(selectedDirectAudioIdx, next);
      } else {
        video.currentTime = next;
        lastTimeUpdateRef.current = performance.now();
        currentTimeRef.current = next;
        setCurrentTime(next);
        updateSubtitleOverlay(next);
      }
      if (
        wt.connected &&
        (wt.isHost || wt.allowGuestControl) &&
        performance.now() > suppressBroadcastUntilRef.current
      ) {
        wt.broadcastSync({
          action: 'seek',
          playing: !video.paused,
          positionSecs: next,
          playbackRate: playbackRateRef.current,
        });
      }
      revealHud();
    },
    [revealHud, selectedDirectAudioIdx, switchRemuxStream, updateSubtitleOverlay, wt],
  );

  const commitPendingScrub = useCallback(
    (explicitTarget?: number) => {
      const target = explicitTarget ?? scrubTimeRef.current;
      if (target === null || !Number.isFinite(target)) return;
      scrubTimeRef.current = null;
      setScrubTime(null);
      commitSeekTarget(Math.max(0, target));
    },
    [commitSeekTarget],
  );

  const seekBy = useCallback(
    (deltaSecs: number) => {
      if (nativeActiveRef.current) {
        const curTimelinePos = currentTimeRef.current;
        const maxDur = durationRef.current;
        const maxTime = maxDur > 0 ? maxDur : curTimelinePos + Math.max(0, deltaSecs);
        const next = Math.min(maxTime, Math.max(0, curTimelinePos + deltaSecs));
        lastTimeUpdateRef.current = performance.now();
        currentTimeRef.current = next;
        setCurrentTime(next);
        void api.nativePlayerCommand('seek', next).catch(() => {});
        if (
          wt.connected &&
          (wt.isHost || wt.allowGuestControl) &&
          performance.now() > suppressBroadcastUntilRef.current
        ) {
          wt.broadcastSync({
            action: 'seek',
            playing: playingRef.current,
            positionSecs: next,
            playbackRate: playbackRateRef.current || 1,
          });
        }
        revealHud();
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      const curTimelinePos = isRemuxActiveRef.current
        ? remuxOffsetRef.current + video.currentTime
        : video.currentTime;
      const maxDur =
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : probedMedia?.durationSecs ?? 0;
      const maxTime = maxDur > 0 ? maxDur : curTimelinePos + Math.max(0, deltaSecs);
      const next = Math.min(maxTime, Math.max(0, curTimelinePos + deltaSecs));

      if (isRemuxActiveRef.current && directSessionBaseRef.current) {
        switchRemuxStream(selectedDirectAudioIdx, next);
      } else {
        video.currentTime = next;
        lastTimeUpdateRef.current = performance.now();
        currentTimeRef.current = next;
        setCurrentTime(next);
        updateSubtitleOverlay(next);
      }
      if (
        wt.connected &&
        (wt.isHost || wt.allowGuestControl) &&
        performance.now() > suppressBroadcastUntilRef.current
      ) {
        wt.broadcastSync({
          action: 'seek',
          playing: !video.paused,
          positionSecs: next,
          playbackRate: video.playbackRate || 1,
        });
      }
      revealHud();
    },
    [
      probedMedia?.durationSecs,
      revealHud,
      selectedDirectAudioIdx,
      switchRemuxStream,
      updateSubtitleOverlay,
      wt,
    ],
  );

  // Sync current session metadata with Watch Together party
  useEffect(() => {
    if (!wt.connected || (!wt.isHost && !wt.allowGuestControl)) return;
    wt.broadcastMedia({
      apiName: session.apiName,
      mediaUrl: session.mediaUrl,
      title: session.title,
      posterUrl: session.posterUrl ?? null,
      episodeData: session.episodeData,
      episodeName: session.episodeName ?? null,
      season: session.season ?? null,
      episode: session.episode ?? null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    wt.connected,
    wt.isHost,
    wt.allowGuestControl,
    session.apiName,
    session.mediaUrl,
    session.episodeData,
  ]);

  // Apply incoming Watch Together sync events
  useEffect(() => {
    const evt = wt.remoteSyncEvent;
    if (!evt) return;

    suppressBroadcastUntilRef.current = performance.now() + 900;
    const elapsed = evt.playing
      ? Math.max(0, (Date.now() - evt.sentAtMs) / 1000)
      : 0;
    const targetTime = Math.max(0, evt.positionSecs + elapsed);

    if (nativeActiveRef.current) {
      if (evt.action === 'seek' || Math.abs(currentTimeRef.current - targetTime) > 1.5) {
        currentTimeRef.current = targetTime;
        setCurrentTime(targetTime);
        void api.nativePlayerCommand('seek', targetTime).catch(() => {});
      }
      if (Math.abs(playbackRateRef.current - evt.playbackRate) > 0.01) {
        playbackRateRef.current = evt.playbackRate;
        setPlaybackRate(evt.playbackRate);
        void api.nativePlayerCommand('set_speed', evt.playbackRate).catch(() => {});
      }
      if (evt.playing !== playingRef.current) {
        void api
          .nativePlayerCommand(evt.playing ? 'play' : 'pause')
          .catch(() => {});
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;

    if (evt.action === 'seek' || Math.abs(video.currentTime - targetTime) > 1.5) {
      video.currentTime = targetTime;
      currentTimeRef.current = targetTime;
      setCurrentTime(targetTime);
    }

    if (Math.abs(video.playbackRate - evt.playbackRate) > 0.01) {
      video.playbackRate = evt.playbackRate;
      playbackRateRef.current = evt.playbackRate;
      setPlaybackRate(evt.playbackRate);
    }

    if (evt.playing && video.paused) {
      video.play().catch(() => {});
    } else if (!evt.playing && !video.paused) {
      video.pause();
    }
  }, [wt.remoteSyncEvent]);

  // Heartbeat sync every 4s while playing
  useEffect(() => {
    if (!wt.connected || (!wt.isHost && !wt.allowGuestControl) || !playing) return;
    const id = window.setInterval(() => {
      if (nativeActiveRef.current) {
        if (!playingRef.current) return;
        wt.broadcastSync({
          action: 'heartbeat',
          playing: true,
          positionSecs: currentTimeRef.current,
          playbackRate: playbackRateRef.current || 1,
        });
        return;
      }
      const video = videoRef.current;
      if (!video || video.paused) return;
      wt.broadcastSync({
        action: 'heartbeat',
        playing: true,
        positionSecs: video.currentTime,
        playbackRate: video.playbackRate || 1,
      });
    }, 4000);
    return () => window.clearInterval(id);
  }, [playing, wt]);

  const toggleMute = useCallback(() => {
    if (mutedRef.current && volumeRef.current === 0) {
      applyVolume(0.5, false);
    } else {
      applyMuted(!mutedRef.current);
    }
    revealHud();
  }, [applyMuted, applyVolume, revealHud]);

  const setNativeFullscreen = useCallback(async (next: boolean) => {
    isFullscreenRef.current = next;
    setIsFullscreen(next);
    try {
      await api.setWindowFullscreen(next);
      const actual = await api.isWindowFullscreen();
      isFullscreenRef.current = actual;
      setIsFullscreen(actual);
    } catch {
      // ignore window fullscreen errors
    }
  }, []);

  const enterPopupMode = useCallback(async () => {
    if (isPopupModeRef.current || popupTransitionRef.current) return;
    popupTransitionRef.current = true;
    try {
      setActiveDrawer(null);
      const currentlyFs =
        isFullscreenRef.current ||
        (await api.isWindowFullscreen().catch(() => false));
      if (currentlyFs) {
        await setNativeFullscreen(false);
      }
      const enabled = await api.setWindowPopupMode(true);
      if (enabled) {
        isPopupModeRef.current = true;
        setIsPopupMode(true);
        revealHud();
      }
    } catch (err) {
      notify(
        `Failed to enter popup overlay: ${extractErrorMessage(err)}`,
        'error',
      );
    } finally {
      popupTransitionRef.current = false;
    }
  }, [notify, revealHud, setNativeFullscreen]);

  const exitPopupMode = useCallback(async () => {
    if (!isPopupModeRef.current && !popupTransitionRef.current) return;
    isPopupModeRef.current = false;
    setIsPopupMode(false);
    setActiveDrawer(null);
    controlsHoveredRef.current = false;
    revealHud();
    try {
      await api.setWindowPopupMode(false);
    } catch {
      // ignore window restore errors
    }
  }, [revealHud]);

  const toggleFullscreen = useCallback(() => {
    if (isPopupModeRef.current) {
      void exitPopupMode().then(() => setNativeFullscreen(true));
      revealHud();
      return;
    }
    void setNativeFullscreen(!isFullscreenRef.current);
    revealHud();
  }, [exitPopupMode, revealHud, setNativeFullscreen]);

  const handleContainerMouseLeave = useCallback(() => {
    if (!isPopupModeRef.current) return;
    controlsHoveredRef.current = false;
    if (!playingRef.current || scrubTimeRef.current !== null) return;
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    hudVisibleRef.current = false;
    setHudVisible(false);
  }, []);

  const handleClose = useCallback(async () => {
    await persistProgress();
    if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      nativeVideoReadyRef.current = false;
      setNativeActive(false);
      setNativeVideoReady(false);
      document.documentElement.classList.remove('cs-native-video-active');
      await enqueueNativeOp(() => api.nativePlayerClose().catch(() => {}));
    }
    if (isPopupModeRef.current) {
      isPopupModeRef.current = false;
      setIsPopupMode(false);
      await api.setWindowPopupMode(false).catch(() => {});
    }
    const currentlyFs =
      isFullscreenRef.current ||
      (await api.isWindowFullscreen().catch(() => false));
    if (currentlyFs) {
      isFullscreenRef.current = false;
      setIsFullscreen(false);
      await api.setWindowFullscreen(false).catch(() => {});
    }
    void api.releasePlayerMemory().catch(() => {});
    onClose();
  }, [enqueueNativeOp, onClose, persistProgress]);

  // Keyboard shortcuts respecting settings.seekStepSecs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!nativeActiveRef.current && !videoRef.current) return;
      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seekBy(-seekStep);
          break;
        case 'ArrowRight':
          e.preventDefault();
          seekBy(seekStep);
          break;
        case 'ArrowUp': {
          e.preventDefault();
          applyVolume(volumeRef.current + 0.1, false);
          revealHud();
          break;
        }
        case 'ArrowDown': {
          e.preventDefault();
          const nextVol = Math.max(0, volumeRef.current - 0.1);
          applyVolume(nextVol, nextVol === 0 ? true : mutedRef.current);
          revealHud();
          break;
        }
        case 'm':
        case 'M':
          e.preventDefault();
          toggleMute();
          break;
        case 's':
        case 'S':
          if (activeSkipSegmentRef.current) {
            e.preventDefault();
            handleSkipActiveSegmentRef.current();
          }
          break;
        case 'x':
        case 'X':
          e.preventDefault();
          setXrayOpen((v) => {
            const next = !v;
            if (!next) xrayDismissedForPauseRef.current = true;
            return next;
          });
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'F12':
          e.preventDefault();
          e.stopPropagation();
          void handleTakeScreenshotRef.current();
          break;
        case 'Escape':
          e.preventDefault();
          if (activeDrawer) {
            setActiveDrawer(null);
          } else if (isPopupModeRef.current) {
            void exitPopupMode();
          } else if (isFullscreenRef.current) {
            void setNativeFullscreen(false);
          } else {
            void handleClose();
          }
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDrawer,
    applyVolume,
    exitPopupMode,
    handleClose,
    revealHud,
    seekBy,
    seekStep,
    setNativeFullscreen,
    toggleFullscreen,
    toggleMute,
    togglePlay,
  ]);

  const handleVideoWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.deltaY === 0) return;
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      const nextVol = Math.min(1, Math.max(0, volumeRef.current + delta));
      applyVolume(nextVol, nextVol === 0);
      revealHud();
    },
    [applyVolume, revealHud],
  );

  const hasNextEpisode =
    session.episodes != null &&
    session.currentEpisodeIndex != null &&
    session.currentEpisodeIndex < session.episodes.length - 1;
  hasNextEpisodeRef.current = hasNextEpisode;

  // Fetch remote skip segments (IntroDB + AniSkip) when episode changes (non-blocking, fail-soft)
  useEffect(() => {
    setRemoteSkipSegments([]);
    setDismissedSkipKeys(new Set());
    setNextEpDismissed(false);
    setNextEpCountdown(null);
    setNativeChapters([]);

    let cancelled = false;
    const { imdbId, malId } = extractSkipExternalIds(session.externalIds);
    const epNum =
      session.episode ??
      (session.currentEpisodeIndex != null ? session.currentEpisodeIndex + 1 : null);

    api
      .getSkipSegments({
        title: session.title,
        tvType: session.tvType ?? null,
        season: session.season ?? null,
        episode: epNum,
        durationSecs: durationRef.current > 0 ? durationRef.current : null,
        imdbId,
        malId,
      })
      .then((segs) => {
        if (!cancelled && Array.isArray(segs)) {
          setRemoteSkipSegments(segs);
        }
      })
      .catch(() => {
        if (!cancelled) setRemoteSkipSegments([]);
      });

    return () => {
      cancelled = true;
    };
  }, [
    session.mediaUrl,
    session.episodeData,
    session.title,
    session.tvType,
    session.season,
    session.episode,
    session.currentEpisodeIndex,
    session.externalIds,
  ]);

  // Merge embedded video chapters (highest priority) with remote API skip segments
  const skipSegments = useMemo<SkipSegment[]>(() => {
    const fallbackDur =
      Number.isFinite(duration) && duration > 0
        ? duration
        : probedMedia?.durationSecs ?? 0;
    const chapterSegs = nativeChapters
      .map((ch) => classifyChapterToSkip(ch, fallbackDur))
      .filter((s): s is SkipSegment => s !== null);
    const seen = new Set<string>();
    const merged: SkipSegment[] = [];
    for (const seg of [...chapterSegs, ...remoteSkipSegments]) {
      if (seg.endSecs <= seg.startSecs + 3) continue;
      if (seen.has(seg.skipType)) continue;
      seen.add(seg.skipType);
      merged.push(seg);
    }
    return merged.sort((a, b) => a.startSecs - b.startSecs);
  }, [nativeChapters, remoteSkipSegments, duration, probedMedia?.durationSecs]);

  const skipSegmentsRef = useRef<SkipSegment[]>(skipSegments);
  skipSegmentsRef.current = skipSegments;

  const activeSkipSegment = useMemo<SkipSegment | null>(() => {
    for (const seg of skipSegments) {
      const segKey = `${seg.skipType}:${Math.round(seg.startSecs)}:${Math.round(seg.endSecs)}`;
      if (dismissedSkipKeys.has(segKey)) continue;
      if (currentTime >= seg.startSecs && currentTime < seg.endSecs - 0.5) {
        return seg;
      }
    }
    return null;
  }, [skipSegments, currentTime, dismissedSkipKeys]);

  const activeSkipSegmentRef = useRef<SkipSegment | null>(activeSkipSegment);
  activeSkipSegmentRef.current = activeSkipSegment;

  const effectiveDurForOverlay =
    Number.isFinite(duration) && duration > 0
      ? duration
      : probedMedia?.durationSecs ?? 0;

  const showNextEpisodeOverlay = useMemo(() => {
    if (!hasNextEpisode || nextEpDismissed || nextEpBusy || isPopupMode) return false;
    if (activeSkipSegment?.skipType === 'ending') return true;
    if (effectiveDurForOverlay >= 180) {
      return effectiveDurForOverlay - currentTime <= 35 && currentTime > 30;
    }
    if (effectiveDurForOverlay >= 60) {
      return effectiveDurForOverlay - currentTime <= 15 && currentTime > 15;
    }
    return false;
  }, [
    hasNextEpisode,
    nextEpDismissed,
    nextEpBusy,
    isPopupMode,
    activeSkipSegment,
    effectiveDurForOverlay,
    currentTime,
  ]);

  const showSkipOverlay =
    !isPopupMode &&
    activeSkipSegment !== null &&
    !(activeSkipSegment.skipType === 'ending' && hasNextEpisode);

  const handleSkipActiveSegment = useCallback(() => {
    const seg = activeSkipSegmentRef.current;
    if (!seg) return;
    const maxDur = durationRef.current;
    const target =
      maxDur > 0 ? Math.min(maxDur - 0.5, seg.endSecs) : seg.endSecs;
    commitSeekTarget(Math.max(0, target));
    const segKey = `${seg.skipType}:${Math.round(seg.startSecs)}:${Math.round(seg.endSecs)}`;
    setDismissedSkipKeys((prev) => {
      const next = new Set(prev);
      next.add(segKey);
      return next;
    });
  }, [commitSeekTarget]);

  const handleSkipActiveSegmentRef = useRef(handleSkipActiveSegment);
  handleSkipActiveSegmentRef.current = handleSkipActiveSegment;

  // Auto-play countdown when the Next Episode overlay card is visible
  useEffect(() => {
    if (!showNextEpisodeOverlay || !settings.autoPlayNext || !playing || nextEpBusy) {
      setNextEpCountdown(null);
      return;
    }
    setNextEpCountdown(10);
    const id = window.setInterval(() => {
      setNextEpCountdown((prev) => {
        if (prev == null) return null;
        if (prev <= 1) {
          window.clearInterval(id);
          void handleNextEpisodeRef.current();
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [showNextEpisodeOverlay, settings.autoPlayNext, playing, nextEpBusy]);

  const handleNextEpisode = useCallback(async () => {
    if (!session.episodes || session.currentEpisodeIndex == null) return;
    const nextIdx = session.currentEpisodeIndex + 1;
    const nextEp = session.episodes[nextIdx];
    if (!nextEp) return;
    setNextEpBusy(true);
    await persistProgress();
    try {
      const res = await api.getStreamLinks(session.apiName, nextEp.data);
      const sortedLinks = [...res.links].sort(
        (a, b) => (b.quality || 0) - (a.quality || 0),
      );
      if (sortedLinks.length === 0) {
        notify('No stream links found for next episode', 'error');
        return;
      }
      const bestIdx = pickBestStreamIndexForSpeed(
        sortedLinks,
        settings.preferredQuality,
        settings.streamPerformanceMode,
      );
      onSessionChange({
        ...session,
        episodeData: nextEp.data,
        episodeName:
          nextEp.name || `S${nextEp.season ?? 1}E${nextEp.episode ?? nextIdx + 1}`,
        season: nextEp.season ?? null,
        episode: nextEp.episode ?? null,
        links: sortedLinks,
        subtitles: res.subtitles ?? [],
        selectedLinkIndex: bestIdx >= 0 ? bestIdx : 0,
        startSecs: 0,
        currentEpisodeIndex: nextIdx,
        extractionStreamId: null,
        extractingMore: false,
      });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setNextEpBusy(false);
    }
  }, [
    notify,
    onSessionChange,
    persistProgress,
    session,
    settings.preferredQuality,
    settings.streamPerformanceMode,
  ]);
  handleNextEpisodeRef.current = handleNextEpisode;

  const handleOpenExternal = async () => {
    if (!activeLink) return;
    const playerId =
      settings.playerMode === 'mpv' ||
      settings.playerMode === 'vlc' ||
      settings.playerMode === 'custom'
        ? settings.playerMode
        : 'mpv';

    try {
      const subUrl =
        selectedSubIndex >= 0 && subtitleUrls[selectedSubIndex]
          ? subtitleUrls[selectedSubIndex].src
          : null;
      const startSecs = nativeActiveRef.current
        ? currentTimeRef.current
        : videoRef.current?.currentTime ?? currentTime;
      await api.launchExternalPlayer({
        playerId,
        url: activeLink.url,
        referer: activeLink.referer,
        headers: activeLink.headers,
        subtitleUrl: subUrl,
        title: session.episodeName
          ? `${session.title} - ${session.episodeName}`
          : session.title,
        startSecs,
      });
      if (nativeActiveRef.current) {
        void api.nativePlayerCommand('pause').catch(() => {});
      } else {
        videoRef.current?.pause();
      }
      notify(`Opened in ${playerId.toUpperCase()}`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const cycleResizeMode = () => {
    const idx = RESIZE_MODES.indexOf(resizeMode);
    const next = RESIZE_MODES[(idx + 1) % RESIZE_MODES.length];
    resizeModeRef.current = next;
    setResizeMode(next);
    if (nativeActiveRef.current) {
      void api.nativePlayerCommand('set_resize_mode', next).catch(() => {});
    }
    revealHud();
  };

  const handleToggleEngine = useCallback(() => {
    if (!nativeAvailable) return;
    setStreamError(null);
    setLoadingStream(true);
    setActiveDrawer(null);

    if (engineMode === 'native') {
      const pos = currentTimeRef.current;
      currentTimeRef.current = pos;
      setCurrentTime(pos);
      initialSeekAppliedRef.current = false;
      setEngineMode('web');
    } else {
      const rawPos = videoRef.current?.currentTime ?? 0;
      const pos = isRemuxActiveRef.current
        ? remuxOffsetRef.current + rawPos
        : rawPos > 0.5
        ? rawPos
        : currentTimeRef.current;
      currentTimeRef.current = pos;
      setCurrentTime(pos);
      initialSeekAppliedRef.current = false;
      if (isRemuxActiveRef.current && baseStreamSrcRef.current) {
        setIsRemuxActive(false);
        isRemuxActiveRef.current = false;
        setRemuxOffsetSecs(0);
        remuxOffsetRef.current = 0;
        setStreamSrc(baseStreamSrcRef.current);
      }
      setEngineMode('native');
    }
    revealHud();
  }, [engineMode, nativeAvailable, revealHud]);

  const subtitleFontCss = useMemo(() => {
    if (settings.subtitleFontFamily === 'serif') {
      return 'Georgia, Cambria, "Times New Roman", serif';
    }
    if (settings.subtitleFontFamily === 'mono') {
      return 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    }
    return 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  }, [settings.subtitleFontFamily]);

  const subtitleShadowCss = useMemo(() => {
    if (settings.subtitleEdgeStyle === 'outline') {
      return '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000';
    }
    if (settings.subtitleEdgeStyle === 'none') return 'none';
    return '0 2px 6px rgba(0, 0, 0, 0.95)';
  }, [settings.subtitleEdgeStyle]);

  const subtitleBgCss = useMemo(
    () => hexToRgba(settings.subtitleBgColor || '#000000', settings.subtitleBgOpacity),
    [settings.subtitleBgColor, settings.subtitleBgOpacity],
  );

  const handleTakeScreenshot = useCallback(async () => {
    try {
      if (nativeActiveRef.current) {
        const saved = await api.takeNativeScreenshot(session.title);
        notify(`Screenshot saved: ${saved}`, 'success');
        return;
      }
      const video = videoRef.current;
      if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
        notify('No video frame ready for screenshot', 'info');
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      );
      if (blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${session.title.replace(/[^a-z0-9_-]+/gi, '_')}_${Date.now()}.png`;
        a.click();
        URL.revokeObjectURL(url);
        notify('Saved screenshot PNG', 'success');
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  }, [notify, session.title]);

  const handleTakeScreenshotRef = useRef(handleTakeScreenshot);
  handleTakeScreenshotRef.current = handleTakeScreenshot;

  const handleChangeShader = useCallback(
    (preset: VideoShaderPreset) => {
      setShaderPreset(preset);
      void api.setNativeVideoShader(preset).catch((err) => {
        notify(extractErrorMessage(err), 'error');
      });
      notify(
        preset === 'none' ? 'GPU upscaling shader disabled' : `Shader enabled: ${preset}`,
        'info',
      );
    },
    [notify],
  );

  const handleChangeVideoEq = useCallback((next: VideoEqState) => {
    setVideoEq(next);
    if (nativeActiveRef.current) {
      void api.nativePlayerCommand('set_video_eq', next).catch(() => {});
    }
  }, []);

  const handleChangeDeinterlace = useCallback((on: boolean) => {
    setDeinterlace(on);
    if (nativeActiveRef.current) {
      void api.nativePlayerCommand('set_deinterlace', on).catch(() => {});
    }
  }, []);

  const handleChangeAspectCrop = useCallback((mode: AspectCropMode) => {
    setAspectCrop(mode);
    if (nativeActiveRef.current) {
      void api.nativePlayerCommand('set_aspect_crop', mode).catch(() => {});
    }
  }, []);

  const handleChangeSleepTimer = useCallback(
    (mode: SleepTimerMode) => {
      setSleepTimerMode(mode);
      if (mode === 'off') {
        setSleepEndsAt(null);
        setSleepRemainingLabel(null);
      } else if (mode === 'eoe') {
        setSleepEndsAt(null);
        setSleepRemainingLabel('End of Ep');
        notify('Sleep timer set: pause at end of episode', 'info');
      } else {
        const mins = Number(mode);
        setSleepEndsAt(Date.now() + mins * 60_000);
        setSleepRemainingLabel(`${mins}m`);
        notify(`Sleep timer set for ${mins} minutes`, 'info');
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!sleepEndsAt) return;
    const tick = () => {
      const remMs = sleepEndsAt - Date.now();
      if (remMs <= 0) {
        setSleepEndsAt(null);
        setSleepTimerMode('off');
        setSleepRemainingLabel(null);
        if (nativeActiveRef.current) {
          void api.nativePlayerCommand('pause').catch(() => {});
        } else {
          videoRef.current?.pause();
        }
        setPlaying(false);
        notify('Sleep timer finished — playback paused', 'info');
        return;
      }
      const totalSecs = Math.ceil(remMs / 1000);
      const mins = Math.floor(totalSecs / 60);
      const secs = totalSecs % 60;
      setSleepRemainingLabel(`${mins}:${String(secs).padStart(2, '0')}`);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [notify, sleepEndsAt]);

  const handleSearchOtherProvidersInPlayer = useCallback(async () => {
    if (searchingMoreProviders) return;
    setSearchingMoreProviders(true);
    notify(`Searching other enabled providers for "${session.title}"...`, 'info');
    try {
      const alt = await api.findCrossProviderSources({
        title: session.title,
        excludeProvider: session.apiName,
        season: session.season ?? null,
        episode: session.episode ?? null,
        tvType: session.tvType ?? null,
        maxProviders: 6,
      });
      const seenLinks = new Set(session.links.map((l) => l.url));
      const seenSubs = new Set(session.subtitles.map((s) => s.url));
      const addedLinks = (alt.links ?? []).filter((l) => l.url && !seenLinks.has(l.url));
      const addedSubs = (alt.subtitles ?? []).filter((s) => s.url && !seenSubs.has(s.url));
      if (addedLinks.length > 0 || addedSubs.length > 0) {
        onSessionChange({
          ...session,
          links: [...session.links, ...addedLinks].sort(
            (a, b) => (b.quality || 0) - (a.quality || 0),
          ),
          subtitles: [...session.subtitles, ...addedSubs],
        });
        setStreamError(null);
        setActiveDrawer('sources');
        notify(
          `Added ${addedLinks.length} mirror${addedLinks.length === 1 ? '' : 's'} from other providers`,
          'success',
        );
      } else {
        notify('No additional streams found on other enabled providers', 'info');
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSearchingMoreProviders(false);
    }
  }, [notify, onSessionChange, searchingMoreProviders, session]);

  const hasAlternativeSource = useMemo(() => {
    for (let i = 0; i < session.links.length; i += 1) {
      if (
        i !== session.selectedLinkIndex &&
        isPlayableStreamLink(session.links[i])
      ) {
        return true;
      }
    }
    return false;
  }, [session.links, session.selectedLinkIndex]);

  const objectFitClass =
    resizeMode === 'cover'
      ? 'object-cover'
      : resizeMode === 'fill'
      ? 'object-fill'
      : 'object-contain';

  const showHud = hudVisible || !playing || activeDrawer !== null;
  const activeNativeVideoTrack = nativeActive
    ? nativeVideoTracks.find((t) => t.id === nativeSelectedVid)
    : undefined;
  const hasActiveSubtitle = nativeActive
    ? nativeSelectedSid != null
    : selectedSubIndex >= 0;

  const effectiveDuration =
    Number.isFinite(duration) && duration > 0
      ? duration
      : probedMedia?.durationSecs && probedMedia.durationSecs > 0
      ? probedMedia.durationSecs
      : 0;
  const displayedTime = scrubTime ?? currentTime;
  const progressPct =
    effectiveDuration > 0
      ? Math.min(100, Math.max(0, (displayedTime / effectiveDuration) * 100))
      : 0;
  const bufferedPct =
    effectiveDuration > 0
      ? Math.min(100, Math.max(0, (bufferedEnd / effectiveDuration) * 100))
      : 0;

  const applyAudioFxLive = useCallback(
    (delayMs: number, nightMode: boolean, bands: number[]) => {
      if (nativeActiveRef.current) {
        void api.nativePlayerCommand('set_audio_delay', delayMs / 1000).catch(() => {});
        void api
          .nativePlayerCommand('set_audio_filters', { nightMode, eqBands: bands })
          .catch(() => {});
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      try {
        if (!webAudioChainRef.current) {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          if (!AudioCtx) return;
          const ctx = new AudioCtx();
          const source = ctx.createMediaElementSource(video);
          const compressor = ctx.createDynamicsCompressor();
          const freqs = [60, 230, 910, 3600, 14000];
          const filters = freqs.map((f, i) => {
            const node = ctx.createBiquadFilter();
            node.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking';
            node.frequency.value = f;
            node.Q.value = 1.0;
            return node;
          });
          let prev: AudioNode = source;
          prev.connect(compressor);
          prev = compressor;
          for (const node of filters) {
            prev.connect(node);
            prev = node;
          }
          prev.connect(ctx.destination);
          webAudioChainRef.current = { ctx, compressor, filters };
        }
        const chain = webAudioChainRef.current;
        if (chain.ctx.state === 'suspended') {
          void chain.ctx.resume().catch(() => {});
        }
        chain.compressor.threshold.value = nightMode ? -24 : 0;
        chain.compressor.ratio.value = nightMode ? 6 : 1;
        chain.filters.forEach((node, i) => {
          node.gain.value = bands[i] ?? 0;
        });
      } catch {
        // Ignore CORS-tainted media elements where Web Audio cannot attach
      }
    },
    [],
  );

  // Fetch X-Ray metadata once per title
  useEffect(() => {
    let cancelled = false;
    setXrayMeta(null);
    const imdbId =
      session.externalIds?.imdb ?? session.externalIds?.imdbid ?? null;
    api
      .enrichMediaMetadata({
        title: session.title,
        tvType: session.tvType ?? undefined,
        imdbId: imdbId ?? undefined,
      })
      .then((meta) => {
        if (!cancelled) setXrayMeta(meta);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.mediaUrl, session.title, session.tvType, session.externalIds]);

  // Auto-show X-Ray on pause (when enabled) and reset dismissal when playback resumes
  useEffect(() => {
    if (playing) {
      xrayDismissedForPauseRef.current = false;
      setXrayOpen(false);
    } else if (
      settings.xrayOnPause &&
      xrayMeta &&
      !isPopupMode &&
      activeDrawer === null &&
      !loadingStream &&
      !xrayDismissedForPauseRef.current
    ) {
      setXrayOpen(true);
    }
  }, [playing, settings.xrayOnPause, xrayMeta, isPopupMode, activeDrawer, loadingStream]);

  // Discord Rich Presence + OS Media Session + Tray Toggle Listener
  useEffect(() => {
    if (settings.discordRpcEnabled) {
      void api.updateDiscordPresence({
        title: session.title,
        details: session.title,
        state: session.episodeName
          ? `${playing ? 'Watching' : 'Paused'} · ${session.episodeName}`
          : playing
          ? 'Watching'
          : 'Paused',
        positionSecs: currentTimeRef.current,
        durationSecs: durationRef.current > 0 ? durationRef.current : null,
        paused: !playing,
      });
    }
  }, [playing, session.title, session.episodeName, settings.discordRpcEnabled]);

  useEffect(() => {
    return () => {
      void api.clearDiscordPresence();
    };
  }, []);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: session.episodeName
          ? `${session.title} — ${session.episodeName}`
          : session.title,
        artist: session.apiName,
        artwork: session.posterUrl
          ? [{ src: session.posterUrl, sizes: '512x512', type: 'image/jpeg' }]
          : [],
      });
      navigator.mediaSession.setActionHandler('play', () => togglePlay());
      navigator.mediaSession.setActionHandler('pause', () => togglePlay());
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-seekStep));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(seekStep));
    } catch {
      // ignore unsupported handlers
    }
  }, [session.title, session.episodeName, session.apiName, session.posterUrl, seekBy, seekStep, togglePlay]);

  useEffect(() => {
    if (!api.isTauriEnv()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    listen('tray-toggle-playback', () => {
      if (!disposed) togglePlay();
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenFn = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlistenFn) unlistenFn();
    };
  }, [togglePlay]);

  // Background Cloud Sync Push + Auto-Download Next Episodes + Smart Offline Cleanup
  useEffect(() => {
    const dur = durationRef.current;
    const pos = currentTimeRef.current;
    if (dur < 60 || pos <= 0) return;
    const pct = (pos / dur) * 100;
    const epKey = `${session.apiName}::${session.mediaUrl}::${session.episodeData}`;

    if (
      pct >= 50 &&
      settings.autoDownloadNextEpisodes > 0 &&
      session.episodes &&
      session.currentEpisodeIndex != null &&
      !autoDownloadedEpRef.current.has(epKey)
    ) {
      autoDownloadedEpRef.current.add(epKey);
      const upcoming = session.episodes.slice(
        session.currentEpisodeIndex + 1,
        session.currentEpisodeIndex + 1 + settings.autoDownloadNextEpisodes,
      );
      for (const nextEp of upcoming) {
        void api
          .getStreamLinks(session.apiName, nextEp.data)
          .then((res) => {
            const best = res.links.find((l) => isPlayableStreamLink(l));
            if (best) {
              return api.startDownload({
                title: session.title,
                episodeName: nextEp.name,
                url: best.url,
                headers: best.headers,
                referer: best.referer,
              });
            }
            return undefined;
          })
          .catch(() => {});
      }
    }

    if (
      pct >= 90 &&
      settings.autoDeleteWatchedDownloads &&
      !watchedDeletedEpRef.current.has(epKey)
    ) {
      watchedDeletedEpRef.current.add(epKey);
      const keys = [session.title];
      if (session.episodeName) {
        keys.push(`${session.title}::${session.episodeName}`);
      }
      void api.cleanupOfflineDownloads(keys).catch(() => {});
    }
  }, [
    currentTime,
    duration,
    session.apiName,
    session.currentEpisodeIndex,
    session.episode,
    session.episodeData,
    session.episodeName,
    session.episodes,
    session.externalIds,
    session.mediaUrl,
    session.season,
    session.title,
    settings.autoDeleteWatchedDownloads,
    settings.autoDownloadNextEpisodes,
  ]);

  // Record verified stream quality so clean-URL providers display badges on cards after opening
  useEffect(() => {
    let maxH = 0;
    for (const lnk of session.links) {
      if (lnk.quality && lnk.quality > maxH) maxH = lnk.quality;
    }
    if (probedMedia?.height && probedMedia.height > maxH) {
      maxH = probedMedia.height;
    }
    if (maxH > 0) {
      recordKnownMediaQuality(session.apiName, session.mediaUrl, maxH);
    }
  }, [probedMedia?.height, session.apiName, session.links, session.mediaUrl]);

  // Reset cached seek-bar thumbnail state when switching streams
  useEffect(() => {
    loadedThumbBucketsRef.current.clear();
    setLastLoadedThumbUrl(null);
    setThumbLoaded(false);
    setThumbErrorBucket(null);
  }, [streamSrc]);

  // Debounce seek-bar thumbnail bucket when hovering (instant while scrubbing)
  useEffect(() => {
    const rawTime = scrubTime ?? hoverSeekTime;
    if (rawTime === null || !settings.seekThumbnailsEnabled) {
      setDebouncedThumbBucket(null);
      return;
    }
    const bucket = Math.floor(Math.max(0, rawTime) / 10) * 10;
    if (scrubTime !== null) {
      setDebouncedThumbBucket(bucket);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedThumbBucket(bucket);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [hoverSeekTime, scrubTime, settings.seekThumbnailsEnabled]);

  useEffect(() => {
    if (debouncedThumbBucket !== null && loadedThumbBucketsRef.current.has(debouncedThumbBucket)) {
      setThumbLoaded(true);
      setThumbErrorBucket(null);
      return;
    }
    setThumbLoaded(false);
    setThumbErrorBucket(null);
  }, [debouncedThumbBucket]);

  const renderSeekBar = (compact: boolean) => {
    const activePreviewTime = scrubTime ?? hoverSeekTime;
    const previewPct =
      scrubTime !== null && effectiveDuration > 0
        ? Math.min(100, Math.max(0, (scrubTime / effectiveDuration) * 100))
        : hoverSeekPct;
    const thumbUrl =
      !compact &&
      settings.seekThumbnailsEnabled &&
      debouncedThumbBucket !== null &&
      sessionBaseRef.current &&
      thumbErrorBucket !== debouncedThumbBucket
        ? `${sessionBaseRef.current}/thumb?t=${debouncedThumbBucket}`
        : null;

    return (
    <div className={compact ? 'mb-1.5 flex items-center gap-2' : 'mb-3 flex items-center gap-3'}>
      <span
        className={
          compact
            ? 'w-10 text-right font-mono text-[10px] text-slate-200'
            : 'w-14 text-right font-mono text-xs text-slate-200'
        }
      >
        {formatDuration(displayedTime)}
      </span>
      <div
        onMouseMove={(e) => {
          if (compact || effectiveDuration <= 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          setHoverSeekPct(pct * 100);
          setHoverSeekTime(pct * effectiveDuration);
        }}
        onMouseLeave={() => {
          setHoverSeekTime(null);
        }}
        className={compact ? 'relative flex h-4 flex-1 items-center' : 'relative flex h-5 flex-1 items-center'}
      >
        {!compact && activePreviewTime !== null && effectiveDuration > 0 && (
          <div
            style={{
              left: `${Math.min(92, Math.max(8, previewPct))}%`,
            }}
            className="pointer-events-none absolute bottom-7 z-30 -translate-x-1/2 overflow-hidden rounded-xl border border-white/20 bg-black/90 p-1 shadow-2xl"
          >
            {thumbUrl && (
              <div className="relative mb-1 h-[84px] w-[150px] overflow-hidden rounded-lg bg-white/10">
                {!thumbLoaded && lastLoadedThumbUrl && (
                  <img
                    src={lastLoadedThumbUrl}
                    alt=""
                    aria-hidden="true"
                    className="absolute inset-0 h-full w-full object-cover opacity-80"
                  />
                )}
                {!thumbLoaded && !lastLoadedThumbUrl && (
                  <div className="skeleton-shimmer absolute inset-0" />
                )}
                <img
                  src={thumbUrl}
                  alt=""
                  onLoad={() => {
                    if (debouncedThumbBucket !== null) {
                      loadedThumbBucketsRef.current.add(debouncedThumbBucket);
                    }
                    setLastLoadedThumbUrl(thumbUrl);
                    setThumbLoaded(true);
                  }}
                  onError={() => setThumbErrorBucket(debouncedThumbBucket)}
                  className={`relative h-full w-full object-cover transition-opacity duration-150 ${
                    thumbLoaded ? 'opacity-100' : 'opacity-0'
                  }`}
                />
                {!thumbLoaded && (
                  <span className="absolute right-1.5 bottom-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/65">
                    <Loader2 className="h-2.5 w-2.5 animate-spin text-white/90" />
                  </span>
                )}
              </div>
            )}
            <p className="text-center font-mono text-[11px] font-semibold text-white">
              {formatDuration(activePreviewTime)}
            </p>
          </div>
        )}
        <div
          className={`pointer-events-none absolute inset-x-0 overflow-hidden rounded-full bg-white/20 ${
            compact ? 'h-1' : 'h-1.5'
          }`}
        >
          <div
            className="h-full rounded-full bg-white/35 transition-[width] duration-200"
            style={{ width: `${bufferedPct}%` }}
          />
          {!compact &&
            effectiveDuration > 0 &&
            skipSegments.map((seg) => {
              const leftPct = Math.min(100, Math.max(0, (seg.startSecs / effectiveDuration) * 100));
              const widthPct = Math.min(
                100 - leftPct,
                Math.max(0.6, ((seg.endSecs - seg.startSecs) / effectiveDuration) * 100),
              );
              return (
                <div
                  key={`marker-${seg.skipType}-${Math.round(seg.startSecs)}`}
                  title={`${seg.label} (${formatDuration(seg.startSecs)}–${formatDuration(seg.endSecs)})`}
                  className="absolute inset-y-0 bg-amber-300/60"
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                />
              );
            })}
        </div>
        <div
          className={`pointer-events-none absolute left-0 rounded-full bg-[#F5B82E] ${
            compact ? 'h-1' : 'h-1.5'
          }`}
          style={{ width: `${progressPct}%` }}
        />
        <input
          type="range"
          min={0}
          max={effectiveDuration > 0 ? effectiveDuration : 100}
          step={0.5}
          disabled={effectiveDuration <= 0}
          value={
            effectiveDuration > 0
              ? Math.min(displayedTime, effectiveDuration)
              : 0
          }
          onChange={(e) => {
            const next = Number(e.target.value);
            scrubTimeRef.current = next;
            setScrubTime(next);
            revealHud();
          }}
          onPointerUp={() => commitPendingScrub()}
          onMouseUp={() => commitPendingScrub()}
          onTouchEnd={() => commitPendingScrub()}
          onKeyUp={() => commitPendingScrub()}
          className={`relative z-10 h-4 w-full cursor-pointer appearance-none bg-transparent disabled:cursor-not-allowed [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#F5B82E] [&::-webkit-slider-thumb]:shadow [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-125 ${
            compact
              ? '[&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:w-2.5'
              : '[&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5'
          }`}
        />
      </div>
      <span
        className={
          compact
            ? 'w-10 font-mono text-[10px] text-slate-400'
            : 'w-14 font-mono text-xs text-slate-400'
        }
      >
        {effectiveDuration > 0 ? formatDuration(effectiveDuration) : '--:--'}
      </span>
    </div>
    );
  };

  return (
    <div
      ref={containerRef}
      onMouseEnter={revealHud}
      onMouseMove={handlePointerMove}
      onMouseLeave={handleContainerMouseLeave}
      className={`cs-native-player-overlay fixed inset-0 ${
        isPopupMode ? 'z-[100]' : 'z-[60]'
      } flex flex-col select-none ${
        nativeActive && nativeVideoReady ? 'bg-transparent' : 'bg-black'
      } ${showHud ? '' : 'cursor-none'}`}
    >
      {/* Video Surface */}
      <div
        onPointerDown={(e) => {
          if (!isPopupModeRef.current || e.button !== 0) return;
          dragOriginRef.current = { x: e.clientX, y: e.clientY };
          void api.startWindowDrag().catch(() => {});
        }}
        onClick={(e) => {
          if (isPopupModeRef.current && dragOriginRef.current) {
            const dx = Math.abs(e.clientX - dragOriginRef.current.x);
            const dy = Math.abs(e.clientY - dragOriginRef.current.y);
            dragOriginRef.current = null;
            if (dx > 4 || dy > 4) return;
          }
          togglePlay();
        }}
        onDoubleClick={() => {
          if (!isPopupModeRef.current) toggleFullscreen();
        }}
        onWheel={handleVideoWheel}
        className="relative flex flex-1 items-center justify-center overflow-hidden"
      >
        <video
          ref={videoRef}
          crossOrigin="anonymous"
          playsInline
          onPlay={(e) => {
            setPlaying(true);
            if (
              wt.connected &&
              (wt.isHost || wt.allowGuestControl) &&
              performance.now() > suppressBroadcastUntilRef.current
            ) {
              wt.broadcastSync({
                action: 'play',
                playing: true,
                positionSecs: e.currentTarget.currentTime,
                playbackRate: e.currentTarget.playbackRate || 1,
              });
            }
          }}
          onPause={(e) => {
            setPlaying(false);
            persistProgress();
            if (
              wt.connected &&
              (wt.isHost || wt.allowGuestControl) &&
              performance.now() > suppressBroadcastUntilRef.current
            ) {
              wt.broadcastSync({
                action: 'pause',
                playing: false,
                positionSecs: e.currentTarget.currentTime,
                playbackRate: e.currentTarget.playbackRate || 1,
              });
            }
          }}
          onEnded={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) {
              lastTimeUpdateRef.current = performance.now();
              currentTimeRef.current = dur;
              setCurrentTime(dur);
              updateSubtitleOverlay(dur);
            }
            if (sleepTimerMode === 'eoe') {
              setSleepTimerMode('off');
              setSleepEndsAt(null);
              setSleepRemainingLabel(null);
              notify('Sleep timer: paused at end of episode', 'info');
              return;
            }
            if (settings.autoPlayNext && hasNextEpisode && !nextEpBusy) {
              handleNextEpisode();
            }
          }}
          onProgress={(e) => syncBuffered(e.currentTarget)}
          onTimeUpdate={(e) => {
            const video = e.currentTarget;
            const rawTime = video.currentTime;
            // Guard against initial 0.0s ticks overwriting our saved Resume timestamp before seek completes
            if (
              !isRemuxActiveRef.current &&
              !initialSeekAppliedRef.current &&
              (session.startSecs ?? 0) > 1 &&
              rawTime < 1
            ) {
              return;
            }
            const t = isRemuxActiveRef.current
              ? remuxOffsetRef.current + rawTime
              : rawTime;
            currentTimeRef.current = t;
            updateSubtitleOverlay(t);

            // Detect silent 4K AC-3/E-AC-3/DTS playback and trigger remux/banner once
            if (
              !silentCheckDoneRef.current &&
              !isRemuxActiveRef.current &&
              video.currentTime > 2.8 &&
              !video.paused &&
              !video.muted &&
              video.volume > 0
            ) {
              silentCheckDoneRef.current = true;
              const decodedAudioBytes = (
                video as unknown as { webkitAudioDecodedByteCount?: number }
              ).webkitAudioDecodedByteCount;
              if (decodedAudioBytes === 0) {
                if (
                  directSessionBaseRef.current &&
                  probedMedia?.ffmpegAvailable &&
                  !autoRemuxTriggeredRef.current
                ) {
                  autoRemuxTriggeredRef.current = true;
                  switchRemuxStream(selectedDirectAudioIdx, t);
                  notify('Fixing silent audio track with AAC remux...', 'info');
                } else {
                  setSilentAudioWarning(true);
                }
              }
            }

            // Skip React state updates while HUD is hidden unless skip overlays / next-ep need ticking
            const needsOverlayTick =
              skipSegmentsRef.current.length > 0 || hasNextEpisodeRef.current;
            if (
              !hudVisibleRef.current &&
              playingRef.current &&
              activeDrawerRef.current === null &&
              !needsOverlayTick
            ) {
              return;
            }

            const now = performance.now();
            const minTickMs =
              !hudVisibleRef.current && needsOverlayTick ? 500 : TIME_UPDATE_THROTTLE_MS;
            const effectiveDur =
              Number.isFinite(video.duration) && video.duration > 0
                ? video.duration
                : probedMedia?.durationSecs ?? 0;
            const isAtEnd = effectiveDur > 0 && t >= effectiveDur - 0.1;
            if (now - lastTimeUpdateRef.current >= minTickMs || isAtEnd) {
              lastTimeUpdateRef.current = now;
              setCurrentTime(t);
              syncBuffered(video);
            }
          }}
          onDurationChange={(e) => {
            const rawDur = e.currentTarget.duration;
            if (Number.isFinite(rawDur) && rawDur > 0) {
              setDuration(rawDur);
            } else if (probedMedia?.durationSecs && probedMedia.durationSecs > 0) {
              setDuration((prev) =>
                Number.isFinite(prev) && prev > 0 ? prev : probedMedia.durationSecs!,
              );
            }
          }}
          onWaiting={() => setLoadingStream(true)}
          onPlaying={() => setLoadingStream(false)}
          onError={(e) => {
            if (nativeActiveRef.current || !streamSrcRef.current) return;
            const mediaErr = e.currentTarget.error;
            const msg = mediaErr?.message
              ? `Video playback error: ${mediaErr.message}`
              : mediaErr?.code
              ? `Video playback error (code ${mediaErr.code})`
              : 'Video playback failed for this source.';
            handleSourceFailure(activeAttemptKeyRef.current, msg);
          }}
          style={
            !nativeActive &&
            (videoEq.brightness !== 0 ||
              videoEq.contrast !== 0 ||
              videoEq.saturation !== 0 ||
              videoEq.hue !== 0)
              ? {
                  filter: `brightness(${1 + videoEq.brightness / 100}) contrast(${
                    1 + videoEq.contrast / 100
                  }) saturate(${1 + videoEq.saturation / 100}) hue-rotate(${
                    videoEq.hue * 1.8
                  }deg)`,
                }
              : undefined
          }
          className={
            nativeActive
              ? 'hidden'
              : `cs-theater-video h-full w-full ${objectFitClass}`
          }
        >
          {subtitleUrls.map((sub, idx) => (
            <track
              key={`${sub.src}-${idx}`}
              kind="subtitles"
              label={sub.lang}
              src={sub.src}
              default={idx === selectedSubIndex}
            />
          ))}
        </video>

        {/* Styled Subtitle Overlay (Web Player mode; libmpv renders native subtitles directly) */}
        {!nativeActive && activeCueLines.length > 0 && (
          <div
            className="pointer-events-none absolute inset-x-8 flex flex-col items-center gap-1 text-center"
            style={{
              bottom: `${Math.max(16, settings.subtitleBottomOffset || 48)}px`,
            }}
          >
            {activeCueLines.map((line, idx) => (
              <span
                key={idx}
                className="max-w-4xl whitespace-pre-line rounded-lg px-3.5 py-1 leading-snug"
                style={{
                  fontSize: `${settings.subtitleFontSize}px`,
                  fontFamily: subtitleFontCss,
                  color: settings.subtitleColor,
                  backgroundColor: subtitleBgCss,
                  textShadow: subtitleShadowCss,
                }}
              >
                {line}
              </span>
            ))}
          </div>
        )}

        {wt.connected && wt.recentReactions.length > 0 && (
          <div className="pointer-events-none absolute right-6 bottom-28 z-20 flex flex-col items-end gap-1.5">
            {wt.recentReactions.slice(-5).map((rxn) => (
              <div
                key={rxn.id}
                className="inline-flex items-center gap-1.5 rounded-full bg-black/80 px-3 py-1 text-xs text-white shadow-lg"
              >
                <span className="text-base">{rxn.emoji}</span>
                <span className="font-medium text-slate-200">{rxn.senderName}</span>
              </div>
            ))}
          </div>
        )}

        {!nativeActive && silentAudioWarning && !silentWarningDismissed && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-16 left-1/2 z-30 flex -translate-x-1/2 flex-wrap items-center gap-3 rounded-2xl border border-amber-500/40 bg-[#12151C]/95 px-4 py-2.5 text-xs shadow-2xl"
          >
            <span className="text-amber-200">
              This 4K/surround audio codec is silent in WebView. Try another server or External Player.
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveDrawer('sources');
                revealHud();
              }}
              className="rounded-full bg-[var(--accent-brand)] px-3 py-1 font-semibold text-[#14171C]"
            >
              Switch Server
            </button>
            <button
              type="button"
              onClick={handleOpenExternal}
              className="rounded-full bg-white/15 px-3 py-1 font-medium text-white hover:bg-white/25"
            >
              External Player
            </button>
            <button
              type="button"
              onClick={() => setSilentWarningDismissed(true)}
              className="text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {loadingStream && !streamError && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/30">
            <Loader2 className="h-10 w-10 animate-spin text-[var(--accent-brand)]" />
            {nativeActive && nativeBufferingPct > 0 && nativeBufferingPct < 100 && (
              <span className="rounded-full bg-black/70 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-200">
                Buffering {nativeBufferingPct}%
              </span>
            )}
          </div>
        )}

        {streamError && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            className="absolute max-w-md transform-gpu rounded-2xl border border-red-500/30 bg-[#12151C]/95 p-6 text-center shadow-2xl"
          >
            <p className="text-sm font-semibold text-red-300">Playback Error</p>
            <p className="mt-1.5 text-xs text-slate-300">{streamError}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {hasAlternativeSource && (
                <button
                  type="button"
                  onClick={handleTryNextSource}
                  className="rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
                >
                  Try Next Source
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (isPopupModeRef.current) {
                    void exitPopupMode();
                  }
                  setActiveDrawer('sources');
                  revealHud();
                }}
                className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
                  hasAlternativeSource
                    ? 'border border-white/15 bg-white/10 text-white hover:bg-white/20'
                    : 'bg-[var(--accent-brand)] text-[#14171C] hover:bg-[var(--accent-brand-hover)]'
                }`}
              >
                Switch Source
              </button>
              <button
                type="button"
                disabled={searchingMoreProviders}
                onClick={() => void handleSearchOtherProvidersInPlayer()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-brand)]/40 bg-[var(--accent-brand)]/15 px-4 py-1.5 text-xs font-semibold text-[var(--accent-brand)] hover:bg-[var(--accent-brand)]/25 disabled:opacity-50"
              >
                {searchingMoreProviders && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Search Other Providers
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="rounded-full border border-white/10 px-4 py-1.5 text-xs text-slate-200 hover:bg-white/10"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>

      {isPopupMode ? (
        <>
          {/* Compact Floating Popup Drag Bar */}
          <div
            onMouseEnter={() => {
              controlsHoveredRef.current = true;
              revealHud();
            }}
            onMouseLeave={() => {
              controlsHoveredRef.current = false;
              scheduleHideHud();
            }}
            onPointerDown={(e) => {
              if (e.button === 0) {
                void api.startWindowDrag().catch(() => {});
              }
            }}
            className={`absolute inset-x-0 top-0 flex cursor-grab items-center justify-between gap-2 bg-gradient-to-b from-black/90 via-black/55 to-transparent px-3 py-2 transition-opacity duration-200 active:cursor-grabbing ${
              showHud ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-300" />
              <span className="truncate text-[11px] font-semibold text-white">
                {session.title}
                {session.episodeName ? ` · ${session.episodeName}` : ''}
              </span>
            </div>

            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="flex shrink-0 items-center gap-1.5"
            >
              <button
                type="button"
                onClick={() => void exitPopupMode()}
                title="Restore full window (Esc)"
                className="inline-flex h-7 items-center gap-1 rounded-full border border-[#F5B82E]/50 bg-black/80 px-2.5 text-[11px] font-semibold text-[#F5B82E] shadow transition-colors hover:bg-[#F5B82E] hover:text-[#14171C]"
              >
                <Maximize2 className="h-3 w-3 shrink-0" />
                <span>Back to Default</span>
              </button>
              <button
                type="button"
                onClick={() => void handleClose()}
                title="Close player"
                aria-label="Close player"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/15 bg-black/80 text-slate-200 transition-colors hover:bg-red-500/80 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Compact Floating Popup Bottom Hover Controls */}
          <div
            onMouseEnter={() => {
              controlsHoveredRef.current = true;
              revealHud();
            }}
            onMouseLeave={() => {
              controlsHoveredRef.current = false;
              scheduleHideHud();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className={`absolute inset-x-0 bottom-0 transform-gpu bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pt-5 pb-2.5 transition-opacity duration-200 ${
              showHud ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            {renderSeekBar(true)}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={playing ? 'Pause' : 'Play'}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
                >
                  {playing ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current pl-0.5" />
                  )}
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
                    className="rounded-full p-1.5 text-slate-200 hover:bg-white/10"
                  >
                    {muted || volume === 0 ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    onChange={(e) => {
                      applyVolume(Number(e.target.value));
                      revealHud();
                    }}
                    className="h-1 w-16 cursor-pointer accent-[#F5B82E]"
                  />
                </div>
              </div>
              <span className="truncate text-[10px] font-medium text-slate-300">
                {activeNativeVideoTrack?.height && activeNativeVideoTrack.height > 0
                  ? activeNativeVideoTrack.height >= 2160
                    ? '4K'
                    : `${activeNativeVideoTrack.height}p`
                  : qualityLabel(activeLink?.quality)}
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Top HUD */}
          <div
            onMouseEnter={() => {
              controlsHoveredRef.current = true;
              revealHud();
            }}
            onMouseLeave={() => {
              controlsHoveredRef.current = false;
              scheduleHideHud();
            }}
            className={`absolute inset-x-0 top-0 flex transform-gpu items-center justify-between bg-gradient-to-b from-black/85 via-black/40 to-transparent px-6 py-4 transition-opacity duration-300 ${
              showHud ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={handleClose}
            title="Back (Esc)"
            className="inline-flex h-9 transform-gpu items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-white/20"
          >
            <ArrowLeft className="h-4 w-4" />
            {/* <span>Back</span> */}
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white">
              {session.title}
            </h2>
            <p className="truncate text-xs text-slate-300">
              {session.episodeName ? `${session.episodeName} · ` : ''}
              {activeLink?.source} ({qualityLabel(activeLink?.quality)})
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {streamStats && streamStats.throughputBps > 0 && (
            <div
              title={`Engine: ${streamStats.activeProfile} (${streamStats.workers}x connections) · DNS: ${streamStats.dohProvider}${
                nativeDiag
                  ? ` · Video: ${nativeDiag.codec || 'unknown'} (${nativeDiag.hwdec || 'sw'}${
                      nativeDiag.pixfmt ? `, ${nativeDiag.pixfmt}` : ''
                    })${
                      nativeDiag.cacheMb !== undefined
                        ? ` · Demuxer: ${nativeDiag.cacheMb} MB`
                        : ''
                    }`
                  : ''
              }`}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/75 px-3 py-1.5 text-[11px] font-medium text-slate-200"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  streamStats.activeProfile === 'turbo'
                    ? 'bg-emerald-400'
                    : streamStats.activeProfile === 'saver'
                    ? 'bg-amber-400'
                    : 'bg-sky-400'
                }`}
              />
              <span>{formatBandwidthRate(streamStats.throughputBps)}</span>
              <span className="text-slate-400">
                {streamStats.turboActive
                  ? `${streamStats.workers}x ${streamStats.activeProfile === 'turbo' ? 'Turbo' : streamStats.activeProfile}`
                  : streamStats.activeProfile}
              </span>
            </div>
          )}
          {xrayMeta && (
            <button
              type="button"
              onClick={() =>
                setXrayOpen((v) => {
                  const next = !v;
                  if (!next) xrayDismissedForPauseRef.current = true;
                  return next;
                })
              }
              title="Toggle X-Ray Cast & Info (X)"
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                xrayOpen
                  ? 'border-[var(--accent-brand)] bg-[var(--accent-brand)]/25 text-[var(--accent-brand)]'
                  : 'border-white/15 bg-black/75 text-slate-200 hover:bg-white/20'
              }`}
            >
              <ScanEye className="h-3.5 w-3.5" />
              X-Ray
            </button>
          )}
          {wt.connected && (
            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'party' ? null : 'party'))
              }
              className={`inline-flex transform-gpu items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
                activeDrawer === 'party'
                  ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200'
                  : 'border-emerald-500/40 bg-black/75 text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              <Users className="h-3.5 w-3.5" />
              Party · {wt.participants.length}
            </button>
          )}
          {nativeAvailable && (
            <button
              type="button"
              onClick={handleToggleEngine}
              title={
                nativeActive
                  ? 'Playing via Native 4K Engine (libmpv) — click to switch to Web Player'
                  : 'Playing via Web Player — click to switch to Native 4K Engine (libmpv)'
              }
              className={`inline-flex transform-gpu items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                nativeActive
                  ? 'border-[#F5B82E]/35 bg-black/75 text-[#F5B82E] hover:bg-[#F5B82E]/15'
                  : 'border-white/15 bg-black/75 text-slate-300 hover:bg-white/15 hover:text-white'
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>{nativeActive ? 'Native 4K' : 'Web Player'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleOpenExternal}
            className="inline-flex transform-gpu items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-3.5 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/15"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            External Player
          </button>
        </div>
      </div>

      {/* Floating Skip Opening / Recap / Credits Overlay */}
      {showSkipOverlay && activeSkipSegment && (
        <div
          className={`fixed right-6 z-30 flex items-center gap-1.5 rounded-full border border-white/20 bg-black/85 p-1.5 pl-4 text-white shadow-2xl backdrop-blur-md transition-all duration-300 ${
            showHud ? 'bottom-28' : 'bottom-8'
          }`}
        >
          <button
            type="button"
            onClick={handleSkipActiveSegment}
            className="inline-flex items-center gap-2 pr-1 text-xs font-semibold tracking-wide text-white transition-colors hover:text-[var(--accent-brand)]"
          >
            <FastForward className="h-4 w-4 text-[var(--accent-brand)]" />
            <span>{activeSkipSegment.label}</span>
            <span className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white/80">
              S
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const segKey = `${activeSkipSegment.skipType}:${Math.round(activeSkipSegment.startSecs)}:${Math.round(activeSkipSegment.endSecs)}`;
              setDismissedSkipKeys((prev) => {
                const next = new Set(prev);
                next.add(segKey);
                return next;
              });
            }}
            aria-label={`Dismiss ${activeSkipSegment.label}`}
            className="flex h-6 w-6 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/15 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Auto Next Episode Ending Overlay Card */}
      {showNextEpisodeOverlay && (() => {
        const nextIdx = (session.currentEpisodeIndex ?? 0) + 1;
        const nextEp = session.episodes?.[nextIdx];
        const nextLabel = nextEp
          ? `${nextEp.season != null && nextEp.episode != null ? `S${nextEp.season} E${nextEp.episode} · ` : ''}${nextEp.name || `Episode ${nextIdx + 1}`}`
          : 'Next Episode';
        return (
          <div
            className={`fixed right-6 z-30 w-72 rounded-2xl border border-white/15 bg-[#11151D]/92 p-3.5 text-white shadow-2xl backdrop-blur-md transition-all duration-300 ${
              showHud ? 'bottom-28' : 'bottom-8'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--accent-brand)]">
                  {nextEpCountdown != null
                    ? `Next Episode in ${nextEpCountdown}s`
                    : 'Up Next'}
                </p>
                <p className="mt-0.5 truncate text-xs font-semibold text-white">
                  {nextLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNextEpDismissed(true)}
                aria-label="Watch credits"
                className="rounded-lg p-1 text-white/50 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                disabled={nextEpBusy}
                onClick={() => void handleNextEpisode()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent-brand)] px-3 py-2 text-xs font-bold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)] disabled:opacity-60"
              >
                {nextEpBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <SkipForward className="h-3.5 w-3.5" />
                )}
                <span>Next Episode</span>
              </button>
              <button
                type="button"
                onClick={() => setNextEpDismissed(true)}
                className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-medium text-white/85 transition-colors hover:bg-white/20"
              >
                Watch Credits
              </button>
            </div>
          </div>
        );
      })()}

      {/* Bottom HUD */}
      <div
        onMouseEnter={() => {
          controlsHoveredRef.current = true;
          revealHud();
        }}
        onMouseLeave={() => {
          controlsHoveredRef.current = false;
          scheduleHideHud();
        }}
        className={`absolute inset-x-0 bottom-0 transform-gpu bg-gradient-to-t from-black/90 via-black/60 to-transparent px-6 pt-8 pb-5 transition-opacity duration-300 ${
          showHud ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Seek Bar */}
        {renderSeekBar(false)}

        {/* Control Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
            >
              {playing ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="h-5 w-5 fill-current pl-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => seekBy(-seekStep)}
              title={`Rewind ${seekStep}s`}
              className="inline-flex h-9 items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{seekStep}s</span>
            </button>

            <button
              type="button"
              onClick={() => seekBy(seekStep)}
              title={`Forward ${seekStep}s`}
              className="inline-flex h-9 items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>{seekStep}s</span>
            </button>

            {skipIntroSecs > 0 && (
              <button
                type="button"
                onClick={() => seekBy(skipIntroSecs)}
                title={`Skip Intro (+${skipIntroSecs}s)`}
                className="inline-flex h-9 transform-gpu items-center gap-1.5 rounded-full border border-white/15 bg-[#12151C]/95 px-3 text-xs font-semibold text-white hover:bg-white/20"
              >
                <FastForward className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                Skip Intro (+{skipIntroSecs}s)
              </button>
            )}

            {hasNextEpisode && (
              <button
                type="button"
                disabled={nextEpBusy}
                onClick={handleNextEpisode}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
              >
                {nextEpBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <SkipForward className="h-3.5 w-3.5" />
                )}
                Next Ep
              </button>
            )}

            <div className="ml-1 flex items-center gap-2">
              <button
                type="button"
                onClick={toggleMute}
                className="rounded-full p-2 text-slate-200 hover:bg-white/10"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  applyVolume(Number(e.target.value));
                  revealHud();
                }}
                className="h-1 w-20 cursor-pointer accent-[#F5B82E]"
              />
            </div>
          </div>

          <div className="relative flex items-center gap-2">
            <button
              type="button"
              onClick={cycleResizeMode}
              title={`Resize mode: ${resizeMode}`}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium capitalize text-slate-100 hover:bg-white/20"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              {resizeMode}
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'speed' ? null : 'speed'))
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/20"
            >
              <Gauge className="h-3.5 w-3.5" />
              {playbackRate}x
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'audio' ? null : 'audio'))
              }
              title="Audio tracks & Dub languages"
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                activeDrawer === 'audio' || (!nativeActive && isRemuxActive)
                  ? 'border border-[#F5B82E]/40 bg-[#F5B82E]/20 text-[#F5B82E]'
                  : 'bg-white/10 text-slate-100 hover:bg-white/20'
              }`}
            >
              <AudioLines className="h-3.5 w-3.5" />
              Audio
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'audiofx' ? null : 'audiofx'))
              }
              title="Audio Sync, Night Mode & Equalizer"
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                activeDrawer === 'audiofx' || audioNightMode || audioDelayMs !== 0
                  ? 'border border-[#F5B82E]/40 bg-[#F5B82E]/20 text-[#F5B82E]'
                  : 'bg-white/10 text-slate-100 hover:bg-white/20'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              FX
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'videofx' ? null : 'videofx'))
              }
              title="GPU Upscaling Shaders, Picture Controls, Sleep Timer & Screenshot (F12)"
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                activeDrawer === 'videofx' ||
                shaderPreset !== 'none' ||
                sleepTimerMode !== 'off' ||
                aspectCrop !== 'off'
                  ? 'border border-[#F5B82E]/40 bg-[#F5B82E]/20 text-[#F5B82E]'
                  : 'bg-white/10 text-slate-100 hover:bg-white/20'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {sleepRemainingLabel ? sleepRemainingLabel : 'Pro'}
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'subtitles' ? null : 'subtitles'))
              }
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ${
                hasActiveSubtitle
                  ? 'border border-[#F5B82E]/40 bg-[#F5B82E]/20 text-[#F5B82E]'
                  : 'bg-white/10 text-slate-100 hover:bg-white/20'
              }`}
            >
              <Captions className="h-3.5 w-3.5" />
              Subtitles
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveDrawer((d) => (d === 'sources' ? null : 'sources'))
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/20"
            >
              <Layers className="h-3.5 w-3.5" />
              {activeNativeVideoTrack?.height && activeNativeVideoTrack.height > 0
                ? activeNativeVideoTrack.height >= 2160
                  ? '4K'
                  : `${activeNativeVideoTrack.height}p`
                : qualityLabel(activeLink?.quality)}
              {session.links.length > 1 ? ` (${session.links.length})` : ''}
            </button>

            <button
              type="button"
              onClick={() => void enterPopupMode()}
              title="Pop out overlay player"
              aria-label="Pop out overlay player"
              className="rounded-full bg-white/10 p-2 text-slate-100 transition-colors hover:bg-white/20"
            >
              <PictureInPicture2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              className="rounded-full bg-white/10 p-2 text-slate-100 hover:bg-white/20"
            >
              {isFullscreen ? (
                <Minimize className="h-4 w-4" />
              ) : (
                <Maximize className="h-4 w-4" />
              )}
            </button>

            {/* Popover Drawers */}
            {activeDrawer === 'speed' && (
              <div className="absolute right-0 bottom-12 w-36 transform-gpu rounded-2xl border border-white/10 bg-[#12151C]/95 p-1.5 shadow-2xl">
                {SPEEDS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => {
                      playbackRateRef.current = spd;
                      setPlaybackRate(spd);
                      if (nativeActiveRef.current) {
                        void api.nativePlayerCommand('set_speed', spd).catch(() => {});
                      } else if (videoRef.current) {
                        videoRef.current.playbackRate = spd;
                      }
                      if (
                        wt.connected &&
                        (wt.isHost || wt.allowGuestControl) &&
                        performance.now() > suppressBroadcastUntilRef.current
                      ) {
                        wt.broadcastSync({
                          action: 'rate',
                          playing: nativeActiveRef.current
                            ? playingRef.current
                            : !(videoRef.current?.paused ?? true),
                          positionSecs: currentTimeRef.current,
                          playbackRate: spd,
                        });
                      }
                      setActiveDrawer(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs ${
                      playbackRate === spd
                        ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                        : 'text-slate-200 hover:bg-white/[0.06]'
                    }`}
                  >
                    <span>{spd}x</span>
                    {playbackRate === spd && <ChevronRight className="h-3 w-3" />}
                  </button>
                ))}
              </div>
            )}

            {activeDrawer === 'subtitles' && (
              <div className="absolute right-0 bottom-12 max-h-72 w-72 transform-gpu space-y-1 overflow-y-auto rounded-2xl border border-white/10 bg-[#12151C]/95 p-2 shadow-2xl">
                <div className="mb-1.5 flex items-center justify-between rounded-xl bg-white/[0.05] px-2.5 py-1.5 text-[11px]">
                  <span className="text-slate-300">Delay: {subtitleDelayMs}ms</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const nextDelay = subtitleDelayMs - 250;
                        setSubtitleDelayMs(nextDelay);
                        if (nativeActiveRef.current) {
                          void api
                            .nativePlayerCommand('set_sub_delay', nextDelay / 1000)
                            .catch(() => {});
                        }
                      }}
                      className="rounded bg-white/10 px-1.5 py-0.5 text-white hover:bg-white/20"
                    >
                      -250
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextDelay = subtitleDelayMs + 250;
                        setSubtitleDelayMs(nextDelay);
                        if (nativeActiveRef.current) {
                          void api
                            .nativePlayerCommand('set_sub_delay', nextDelay / 1000)
                            .catch(() => {});
                        }
                      }}
                      className="rounded bg-white/10 px-1.5 py-0.5 text-white hover:bg-white/20"
                    >
                      +250
                    </button>
                  </div>
                </div>

                {nativeActive ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        void api
                          .nativePlayerCommand('set_subtitle_track', 'no')
                          .catch(() => {});
                        setNativeSelectedSid(null);
                        setActiveDrawer(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs ${
                        nativeSelectedSid == null
                          ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                          : 'text-slate-200 hover:bg-white/[0.06]'
                      }`}
                    >
                      <span>Off</span>
                      {nativeSelectedSid == null && <Check className="h-3.5 w-3.5" />}
                    </button>
                    {nativeSubtitleTracks.map((sub, idx) => {
                      const active = nativeSelectedSid === sub.id;
                      return (
                        <button
                          key={`${sub.id}-${idx}`}
                          type="button"
                          onClick={() => {
                            void api
                              .nativePlayerCommand('set_subtitle_track', sub.id)
                              .catch(() => {});
                            setNativeSelectedSid(sub.id);
                            setActiveDrawer(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${
                            active
                              ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                              : 'text-slate-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">
                            {formatNativeTrackLabel(sub, idx, 'sub')}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {sub.external ? 'Ext' : 'MKV'}
                            </span>
                            {active && <Check className="h-3.5 w-3.5" />}
                          </span>
                        </button>
                      );
                    })}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSubIndex(-1);
                        setActiveDrawer(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs ${
                        selectedSubIndex === -1
                          ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                          : 'text-slate-200 hover:bg-white/[0.06]'
                      }`}
                    >
                      Off
                    </button>
                    {subtitleUrls.map((sub, idx) => (
                      <button
                        key={`${sub.src}-${idx}`}
                        type="button"
                        onClick={() => {
                          setSelectedSubIndex(idx);
                          setActiveDrawer(null);
                        }}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs ${
                          selectedSubIndex === idx
                            ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                            : 'text-slate-200 hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="truncate">{sub.lang}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            {activeDrawer === 'audio' && (
              <div className="absolute right-0 bottom-12 max-h-80 w-72 transform-gpu space-y-2 overflow-y-auto rounded-2xl border border-white/10 bg-[#12151C]/95 p-2 shadow-2xl">
                {/* Native libmpv embedded/stream audio tracks */}
                {nativeActive && nativeAudioTracks.length > 0 && (
                  <div className="space-y-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Audio Tracks
                    </p>
                    {nativeAudioTracks.map((trk, idx) => {
                      const active = nativeSelectedAid === trk.id;
                      return (
                        <button
                          key={`${trk.id}-${idx}`}
                          type="button"
                          onClick={() => {
                            void api
                              .nativePlayerCommand('set_audio_track', trk.id)
                              .catch(() => {});
                            setNativeSelectedAid(trk.id);
                            setActiveDrawer(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${
                            active
                              ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                              : 'text-slate-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">
                            {formatNativeTrackLabel(trk, idx, 'audio')}
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* HLS embedded audio tracks (Web Player) */}
                {!nativeActive && hlsAudioTracks.length > 0 && (
                  <div className="space-y-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Stream Audio Tracks
                    </p>
                    {hlsAudioTracks.map((trk) => (
                      <button
                        key={trk.id}
                        type="button"
                        onClick={() => {
                          if (hlsRef.current) {
                            hlsRef.current.audioTrack = trk.id;
                          }
                          setSelectedHlsAudio(trk.id);
                          setActiveDrawer(null);
                        }}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-xs ${
                          selectedHlsAudio === trk.id
                            ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                            : 'text-slate-200 hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="truncate">
                          {trk.name}
                          {trk.lang && !trk.name.toLowerCase().includes(trk.lang.toLowerCase())
                            ? ` (${trk.lang.toUpperCase()})`
                            : ''}
                        </span>
                        {selectedHlsAudio === trk.id && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                )}

                {/* Direct file embedded audio tracks (probed via ffprobe in Web Player) */}
                {!nativeActive && probedMedia && probedMedia.audioTracks.length > 0 && (
                  <div className="space-y-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Embedded Audio Tracks
                    </p>
                    {probedMedia.audioTracks.map((trk, idx) => {
                      const active = selectedDirectAudioIdx === trk.index;
                      return (
                        <button
                          key={`${trk.streamIndex}-${idx}`}
                          type="button"
                          onClick={() => {
                            if (probedMedia.ffmpegAvailable) {
                              const pos = isRemuxActiveRef.current
                                ? remuxOffsetRef.current + (videoRef.current?.currentTime ?? 0)
                                : videoRef.current?.currentTime ?? currentTimeRef.current;
                              switchRemuxStream(trk.index, pos);
                            } else {
                              notify(
                                'Switching embedded MKV tracks requires External Player or ffmpeg.',
                                'info',
                              );
                            }
                            setActiveDrawer(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${
                            active
                              ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                              : 'text-slate-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">{formatAudioTrackLabel(trk, idx)}</span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Language / Dub servers from provider */}
                {session.links.some((l) => extractLinkLanguageHint(l.name, l.source) !== null) && (
                  <div className="space-y-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Language / Dub Servers
                    </p>
                    {session.links.map((lnk, idx) => {
                      const langHint = extractLinkLanguageHint(lnk.name, lnk.source);
                      if (!langHint) return null;
                      return (
                        <button
                          key={`${lnk.url}-${idx}`}
                          type="button"
                          onClick={() => {
                            const pos = nativeActiveRef.current
                              ? currentTimeRef.current
                              : isRemuxActiveRef.current
                              ? remuxOffsetRef.current + (videoRef.current?.currentTime ?? 0)
                              : videoRef.current?.currentTime ?? currentTimeRef.current;
                            setStreamError(null);
                            setLoadingStream(true);
                            onSessionChange({
                              ...session,
                              selectedLinkIndex: idx,
                              startSecs: pos,
                            });
                            setActiveDrawer(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left text-xs ${
                            idx === session.selectedLinkIndex
                              ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                              : 'text-slate-200 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="truncate">{lnk.name || lnk.source}</span>
                          <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px]">
                            {langHint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {(nativeActive
                  ? nativeAudioTracks.length === 0
                  : hlsAudioTracks.length === 0 &&
                    (!probedMedia || probedMedia.audioTracks.length === 0)) &&
                  !session.links.some((l) => extractLinkLanguageHint(l.name, l.source) !== null) && (
                    <p className="px-2 py-3 text-center text-xs text-slate-400">
                      Single default audio track on this source. Try switching servers under Sources if dubbed audio is listed separately.
                    </p>
                  )}
              </div>
            )}

            {activeDrawer === 'sources' && (
              <div className="absolute right-0 bottom-12 max-h-80 w-80 transform-gpu space-y-2 overflow-y-auto rounded-2xl border border-white/10 bg-[#12151C]/95 p-2 shadow-2xl">
                {nativeActive && nativeVideoTracks.length > 1 && (
                  <div className="space-y-1 border-b border-white/10 pb-2">
                    <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Stream Quality
                    </p>
                    <div className="flex flex-wrap gap-1 px-1">
                      <button
                        type="button"
                        onClick={() => {
                          void api
                            .nativePlayerCommand('set_video_track', 'auto')
                            .catch(() => {});
                          setNativeVideoAuto(true);
                        }}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                          nativeVideoAuto
                            ? 'bg-[var(--accent-brand)] text-[#14171C]'
                            : 'bg-white/10 text-slate-200 hover:bg-white/20'
                        }`}
                      >
                        Auto
                      </button>
                      {nativeVideoTracks.map((trk, idx) => (
                        <button
                          key={`${trk.id}-${idx}`}
                          type="button"
                          onClick={() => {
                            void api
                              .nativePlayerCommand('set_video_track', trk.id)
                              .catch(() => {});
                            setNativeVideoAuto(false);
                            setNativeSelectedVid(trk.id);
                          }}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                            !nativeVideoAuto && nativeSelectedVid === trk.id
                              ? 'bg-[var(--accent-brand)] text-[#14171C]'
                              : 'bg-white/10 text-slate-200 hover:bg-white/20'
                          }`}
                        >
                          {formatNativeVideoLabel(trk, idx)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!nativeActive && hlsLevels.length > 1 && (
                  <div className="space-y-1 border-b border-white/10 pb-2">
                    <p className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Stream Quality
                    </p>
                    <div className="flex flex-wrap gap-1 px-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (hlsRef.current) hlsRef.current.currentLevel = -1;
                          setSelectedHlsLevel(-1);
                        }}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                          selectedHlsLevel === -1
                            ? 'bg-[var(--accent-brand)] text-[#14171C]'
                            : 'bg-white/10 text-slate-200 hover:bg-white/20'
                        }`}
                      >
                        Auto
                      </button>
                      {hlsLevels.map((lvl) => (
                        <button
                          key={lvl.index}
                          type="button"
                          onClick={() => {
                            if (hlsRef.current) hlsRef.current.currentLevel = lvl.index;
                            setSelectedHlsLevel(lvl.index);
                          }}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                            selectedHlsLevel === lvl.index
                              ? 'bg-[var(--accent-brand)] text-[#14171C]'
                              : 'bg-white/10 text-slate-200 hover:bg-white/20'
                          }`}
                        >
                          {lvl.height >= 2160 ? '4K' : lvl.height > 0 ? `${lvl.height}p` : `L${lvl.index + 1}`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 px-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Servers ({session.links.length})
                    </p>
                    <button
                      type="button"
                      disabled={searchingMoreProviders}
                      onClick={() => void handleSearchOtherProvidersInPlayer()}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand)]/15 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand)] hover:bg-[var(--accent-brand)]/25 disabled:opacity-50"
                    >
                      {searchingMoreProviders && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                      + Other Providers
                    </button>
                  </div>
                  {session.links.map((link, idx) => {
                    const langHint = extractLinkLanguageHint(link.name, link.source);
                    return (
                      <button
                        key={`${link.url}-${idx}`}
                        type="button"
                        onClick={() => {
                          const pos = nativeActiveRef.current
                            ? currentTimeRef.current
                            : isRemuxActiveRef.current
                            ? remuxOffsetRef.current + (videoRef.current?.currentTime ?? 0)
                            : videoRef.current?.currentTime ?? currentTime;
                          setStreamError(null);
                          setLoadingStream(true);
                          onSessionChange({
                            ...session,
                            selectedLinkIndex: idx,
                            startSecs: pos,
                          });
                          setActiveDrawer(null);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs ${
                          idx === session.selectedLinkIndex
                            ? 'bg-[var(--accent-brand-soft)] font-semibold text-[var(--accent-brand)]'
                            : 'text-slate-200 hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="truncate">{link.name || link.source}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          {langHint && (
                            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
                              {langHint}
                            </span>
                          )}
                          <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px]">
                            {qualityLabel(link.quality)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeDrawer === 'party' && wt.connected && (
              <div
                onKeyDown={(e) => e.stopPropagation()}
                className="absolute right-0 bottom-12 flex max-h-96 w-80 transform-gpu flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#12151C]/95 p-3 shadow-2xl"
              >
                <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/10 pb-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">
                      Watch Party ({wt.participants.length})
                    </p>
                    <p className="truncate font-mono text-[10px] text-emerald-300">
                      {wt.roomCode}
                      {wt.rttMs != null ? ` · ${wt.rttMs}ms` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!wt.inviteString) return;
                      try {
                        await navigator.clipboard.writeText(wt.inviteString);
                        setCopiedPartyCode(true);
                        notify('Invite copied', 'success');
                        window.setTimeout(() => setCopiedPartyCode(false), 1500);
                      } catch {
                        // ignore
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[10px] font-medium text-white hover:bg-white/20"
                  >
                    {copiedPartyCode ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedPartyCode ? 'Copied' : 'Invite'}
                  </button>
                </div>

                <div className="mb-2 flex items-center justify-between gap-1">
                  {['🔥', '😂', '😱', '❤️', '👏'].map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => wt.sendReaction(em)}
                      className="rounded-lg bg-white/[0.06] px-2 py-1 text-sm hover:bg-white/15"
                    >
                      {em}
                    </button>
                  ))}
                </div>

                <div className="mb-2 flex-1 space-y-1.5 overflow-y-auto rounded-xl bg-black/40 p-2 text-[11px]">
                  {wt.chatMessages.length === 0 ? (
                    <p className="py-4 text-center text-slate-500">No messages yet</p>
                  ) : (
                    wt.chatMessages.slice(-25).map((m) => (
                      <div key={m.id} className={m.system ? 'italic text-slate-400' : ''}>
                        {!m.system && (
                          <span className="mr-1 font-semibold text-[#F5B82E]">
                            {m.senderName}:
                          </span>
                        )}
                        <span className="text-slate-100">{m.text}</span>
                      </div>
                    ))
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!partyChatDraft.trim()) return;
                    wt.sendChat(partyChatDraft);
                    setPartyChatDraft('');
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={partyChatDraft}
                    onChange={(e) => setPartyChatDraft(e.target.value)}
                    placeholder="Chat in party..."
                    className="h-8 min-w-0 flex-1 rounded-full bg-white/10 px-3 text-xs text-white placeholder:text-slate-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!partyChatDraft.trim()}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand)] text-[#14171C] disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                </form>
              </div>
            )}

            {activeDrawer === 'audiofx' && (
              <PlayerAudioFxDrawer
                audioDelayMs={audioDelayMs}
                nightMode={audioNightMode}
                eqPreset={audioEqPreset}
                eqBands={audioEqBands}
                onChangeDelay={(ms) => {
                  setAudioDelayMs(ms);
                  applyAudioFxLive(ms, audioNightMode, audioEqBands);
                }}
                onToggleNightMode={(enabled) => {
                  setAudioNightMode(enabled);
                  applyAudioFxLive(audioDelayMs, enabled, audioEqBands);
                }}
                onSelectPreset={(preset, bands) => {
                  setAudioEqPreset(preset);
                  setAudioEqBands(bands);
                  applyAudioFxLive(audioDelayMs, audioNightMode, bands);
                }}
                onChangeBand={(idx, db) => {
                  const next = [...audioEqBands];
                  next[idx] = db;
                  setAudioEqPreset('custom');
                  setAudioEqBands(next);
                  applyAudioFxLive(audioDelayMs, audioNightMode, next);
                }}
                onClose={() => setActiveDrawer(null)}
              />
            )}

            {activeDrawer === 'videofx' && (
              <PlayerVideoFxDrawer
                nativeActive={nativeActive}
                shaderPreset={shaderPreset}
                videoEq={videoEq}
                deinterlace={deinterlace}
                aspectCrop={aspectCrop}
                sleepTimerMode={sleepTimerMode}
                sleepRemainingLabel={sleepRemainingLabel}
                onChangeShader={handleChangeShader}
                onChangeEq={handleChangeVideoEq}
                onChangeDeinterlace={handleChangeDeinterlace}
                onChangeAspectCrop={handleChangeAspectCrop}
                onChangeSleepTimer={handleChangeSleepTimer}
                onScreenshot={() => void handleTakeScreenshot()}
                onClose={() => setActiveDrawer(null)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Amazon Prime-style X-Ray overlay */}
      <PlayerXRayOverlay
        visible={xrayOpen && !isPopupMode}
        title={session.title}
        episodeName={session.episodeName}
        meta={xrayMeta}
        onClose={() => {
          xrayDismissedForPauseRef.current = true;
          setXrayOpen(false);
        }}
      />
        </>
      )}
    </div>
  );
}
