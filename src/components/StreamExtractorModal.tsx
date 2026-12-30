import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertTriangle,
  Captions,
  Download,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type {
  DetectedPlayer,
  Episode,
  LoadLinksResult,
  StreamLink,
  StreamLinkFoundEvent,
  SubtitleTrack,
} from '../types/cloudstream';
import { extractErrorMessage, qualityLabel } from '../utils/format';
import {
  getEffectivePreferredQuality,
  isPlayableStreamLink,
  pickBestStreamIndexForSpeed,
} from '../utils/stream';

interface StreamExtractorModalProps {
  apiName: string;
  mediaUrl: string;
  title: string;
  posterUrl?: string | null;
  episodeData: string;
  episodeName?: string | null;
  season?: number | null;
  episode?: number | null;
  episodes?: Episode[];
  currentEpisodeIndex?: number;
  startSecs?: number;
  autoPlayIfBuiltin?: boolean;
  tvType?: string | null;
  externalIds?: Record<string, string> | null;
  onClose: () => void;
}

export function StreamExtractorModal({
  apiName,
  mediaUrl,
  title,
  posterUrl,
  episodeData,
  episodeName,
  season,
  episode,
  episodes,
  currentEpisodeIndex,
  startSecs = 0,
  autoPlayIfBuiltin = true,
  tvType,
  externalIds,
  onClose,
}: StreamExtractorModalProps) {
  const {
    settings,
    startPlayback,
    registerStreamExtraction,
    notify,
    setActiveTab,
  } = useApp();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LoadLinksResult | null>(null);
  const [players, setPlayers] = useState<DetectedPlayer[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [autoLaunched, setAutoLaunched] = useState(false);
  const [searchingOthers, setSearchingOthers] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [serverFilter, setServerFilter] = useState<
    'all' | '4k' | '1080' | '720' | 'hindi' | 'english'
  >('all');

  const shouldAutoPlay =
    autoPlayIfBuiltin && settings.playerMode === 'builtin';

  const shouldAutoPlayRef = useRef(shouldAutoPlay);
  shouldAutoPlayRef.current = shouldAutoPlay;

  const preferredQualityRef = useRef(settings.preferredQuality);
  preferredQualityRef.current = settings.preferredQuality;

  const streamPerformanceModeRef = useRef(settings.streamPerformanceMode);
  streamPerformanceModeRef.current = settings.streamPerformanceMode;

  const startPlaybackRef = useRef(startPlayback);
  startPlaybackRef.current = startPlayback;

  const registerStreamExtractionRef = useRef(registerStreamExtraction);
  registerStreamExtractionRef.current = registerStreamExtraction;

  const activeExtractionRef = useRef<{
    streamId: string;
    promise: Promise<LoadLinksResult>;
    finished: boolean;
  } | null>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    let fallbackTimer: number | null = null;
    let launched = false;
    let extractionFinished = false;
    const discoveredLinks: StreamLink[] = [];
    const discoveredLinkUrls = new Set<string>();
    const discoveredSubtitles: SubtitleTrack[] = [];
    const discoveredSubUrls = new Set<string>();

    const streamId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `stream-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    setLoading(true);
    setError(null);
    setResult(null);
    setAutoLaunched(false);

    const sortLinks = (links: StreamLink[]): StreamLink[] =>
      [...links].sort((a, b) => (b.quality || 0) - (a.quality || 0));

    const addLink = (link: StreamLink): boolean => {
      if (!link?.url || discoveredLinkUrls.has(link.url)) return false;
      discoveredLinkUrls.add(link.url);
      discoveredLinks.push(link);
      return true;
    };

    const addSubtitle = (sub: SubtitleTrack): boolean => {
      if (!sub?.url || discoveredSubUrls.has(sub.url)) return false;
      discoveredSubUrls.add(sub.url);
      discoveredSubtitles.push(sub);
      return true;
    };

    const matchesTargetQuality = (
      link: StreamLink,
      targetQuality: number,
    ): boolean => {
      if (!isPlayableStreamLink(link)) return false;
      if (targetQuality <= 0) return true;
      const q = link.quality || 0;
      if (targetQuality >= 2160) return q >= 2160;
      return q === targetQuality;
    };

    let linksPromise: Promise<LoadLinksResult> | null = null;

    const launchPlaybackNow = (stillExtracting: boolean) => {
      if (!active || launched) return;
      const sorted = sortLinks(discoveredLinks);
      const bestIdx = pickBestStreamIndexForSpeed(
        sorted,
        preferredQualityRef.current,
        streamPerformanceModeRef.current,
      );
      if (bestIdx < 0) return;

      launched = true;
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      setAutoLaunched(true);
      if (stillExtracting && linksPromise) {
        registerStreamExtractionRef.current(streamId, linksPromise);
      }
      onCloseRef.current();
      startPlaybackRef.current({
        apiName,
        mediaUrl,
        title,
        posterUrl,
        episodeData,
        episodeName,
        season,
        episode,
        links: sorted,
        subtitles: [...discoveredSubtitles],
        selectedLinkIndex: bestIdx,
        startSecs,
        episodes,
        currentEpisodeIndex,
        extractionStreamId: stillExtracting ? streamId : null,
        extractingMore: stillExtracting,
      });
    };

    const run = async () => {
      if (api.isTauriEnv()) {
        try {
          const fn = await listen<StreamLinkFoundEvent>(
            'stream-link-found',
            (event) => {
              if (!active) return;
              const payload = event.payload;
              if (!payload || payload.streamId !== streamId) return;

              let changed = false;
              if (payload.link && addLink(payload.link)) {
                changed = true;
              }
              if (payload.subtitle && addSubtitle(payload.subtitle)) {
                changed = true;
              }
              if (!changed) return;

              if (!shouldAutoPlayRef.current) {
                setResult({
                  links: sortLinks(discoveredLinks),
                  subtitles: [...discoveredSubtitles],
                });
                return;
              }

              if (!launched && payload.link && isPlayableStreamLink(payload.link)) {
                const targetQuality = getEffectivePreferredQuality(
                  preferredQualityRef.current,
                  streamPerformanceModeRef.current,
                );
                if (matchesTargetQuality(payload.link, targetQuality)) {
                  launchPlaybackNow(!extractionFinished);
                } else if (fallbackTimer === null) {
                  fallbackTimer = window.setTimeout(() => {
                    fallbackTimer = null;
                    launchPlaybackNow(!extractionFinished);
                  }, 1500);
                }
              }
            },
          );
          if (!active) {
            fn();
            return;
          }
          unlisten = fn;
        } catch {
          // ignore listener setup errors
        }
      }

      if (!active) return;
      linksPromise = api.getStreamLinks(apiName, episodeData, streamId);
      activeExtractionRef.current = {
        streamId,
        promise: linksPromise,
        finished: false,
      };

      try {
        const [linksRes, detected] = await Promise.all([
          linksPromise,
          api.detectExternalPlayers().catch(() => [] as DetectedPlayer[]),
        ]);
        extractionFinished = true;
        if (activeExtractionRef.current?.streamId === streamId) {
          activeExtractionRef.current.finished = true;
        }
        if (!active) return;

        for (const l of linksRes.links ?? []) addLink(l);
        for (const s of linksRes.subtitles ?? []) addSubtitle(s);

        const sortedLinks = sortLinks(discoveredLinks);
        const subtitles = [...discoveredSubtitles];
        setServerFilter('all');
        setResult({
          links: sortedLinks,
          subtitles,
        });
        setPlayers(detected);

        if (shouldAutoPlayRef.current && !launched && sortedLinks.length > 0) {
          launchPlaybackNow(false);
        } else if (sortedLinks.filter((l) => isPlayableStreamLink(l)).length === 0) {
          // Automatic cross-provider fallback when primary provider returns zero playable links
          setSearchingOthers(true);
          setFallbackNotice(`No working streams on ${apiName} — searching other enabled plugins...`);
          try {
            const alt = await api.findCrossProviderSources({
              title,
              excludeProvider: apiName,
              season,
              episode,
              tvType,
              maxProviders: 6,
            });
            if (!active) return;
            for (const l of alt.links ?? []) addLink(l);
            for (const s of alt.subtitles ?? []) addSubtitle(s);
            const mergedLinks = sortLinks(discoveredLinks);
            const mergedSubs = [...discoveredSubtitles];
            setResult({ links: mergedLinks, subtitles: mergedSubs });
            if (shouldAutoPlayRef.current && !launched && mergedLinks.length > 0) {
              launchPlaybackNow(false);
            }
          } catch {
            // keep empty result message cleanly
          } finally {
            if (active) {
              setSearchingOthers(false);
              setFallbackNotice(null);
            }
          }
        }
      } catch (err) {
        extractionFinished = true;
        if (activeExtractionRef.current?.streamId === streamId) {
          activeExtractionRef.current.finished = true;
        }
        if (!active) return;
        if (fallbackTimer !== null) {
          window.clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        setError(extractErrorMessage(err));
      } finally {
        if (active) setLoading(false);
      }
    };

    void run();

    return () => {
      active = false;
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
  }, [
    apiName,
    currentEpisodeIndex,
    episode,
    episodeData,
    episodeName,
    episodes,
    mediaUrl,
    posterUrl,
    retryNonce,
    season,
    startSecs,
    title,
  ]);

  const handlePlayBuiltin = (index: number) => {
    if (!result) return;
    const activeExt = activeExtractionRef.current;
    const stillExtracting = Boolean(activeExt && !activeExt.finished);
    if (stillExtracting && activeExt) {
      registerStreamExtraction(activeExt.streamId, activeExt.promise);
    }
    onClose();
    startPlayback({
      apiName,
      mediaUrl,
      title,
      posterUrl,
      episodeData,
      episodeName,
      season,
      episode,
      links: result.links,
      subtitles: result.subtitles,
      selectedLinkIndex: index,
      startSecs,
      episodes,
      currentEpisodeIndex,
      extractionStreamId: stillExtracting ? activeExt!.streamId : null,
      extractingMore: stillExtracting,
      tvType: tvType ?? null,
      externalIds: externalIds ?? null,
    });
  };

  const handleExternalPlay = async (link: StreamLink, playerId: string) => {
    setBusyAction(`ext-${link.url}`);
    try {
      let subtitleUrl: string | null = null;
      if (result && result.subtitles.length > 0) {
        const preferred =
          result.subtitles.find((s) =>
            s.lang.toLowerCase().includes(settings.preferredLanguage.toLowerCase()),
          ) ?? result.subtitles[0];
        subtitleUrl = await api.createSubtitleUrl(
          preferred.url,
          preferred.headers,
        );
      }

      const displayTitle = episodeName ? `${title} - ${episodeName}` : title;
      await api.launchExternalPlayer({
        playerId,
        url: link.url,
        referer: link.referer,
        headers: link.headers,
        subtitleUrl,
        title: displayTitle,
        startSecs: startSecs > 0 ? startSecs : null,
        progressContext: {
          id: `${apiName}::${mediaUrl}::${episodeData}`,
          apiName,
          mediaUrl,
          episodeData,
          title,
          episodeName: episodeName ?? null,
          season: season ?? null,
          episode: episode ?? null,
          posterUrl: posterUrl ?? null,
          positionSecs: startSecs,
          durationSecs: 0,
          updatedAt: Math.floor(Date.now() / 1000),
        },
      });
      notify(`Launched ${playerId.toUpperCase()}`, 'success');
      onClose();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearchOtherProviders = async () => {
    if (searchingOthers) return;
    setSearchingOthers(true);
    setFallbackNotice(`Searching other enabled providers for "${title}"...`);
    try {
      const alt = await api.findCrossProviderSources({
        title,
        excludeProvider: apiName,
        season,
        episode,
        tvType,
        maxProviders: 6,
      });
      const existing = result?.links ?? [];
      const existingSubs = result?.subtitles ?? [];
      const seenLinks = new Set(existing.map((l) => l.url));
      const seenSubs = new Set(existingSubs.map((s) => s.url));
      const addedLinks = (alt.links ?? []).filter((l) => l.url && !seenLinks.has(l.url));
      const addedSubs = (alt.subtitles ?? []).filter((s) => s.url && !seenSubs.has(s.url));
      const mergedLinks = [...existing, ...addedLinks].sort((a, b) => (b.quality || 0) - (a.quality || 0));
      const mergedSubs = [...existingSubs, ...addedSubs];
      setResult({ links: mergedLinks, subtitles: mergedSubs });
      setError(null);
      if (addedLinks.length > 0) {
        notify(`Found ${addedLinks.length} extra source${addedLinks.length === 1 ? '' : 's'} from other providers`, 'success');
      } else {
        notify('No extra sources found on other enabled providers', 'info');
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSearchingOthers(false);
      setFallbackNotice(null);
    }
  };

  const handleDownload = async (link: StreamLink) => {
    setBusyAction(`dl-${link.url}`);
    try {
      await api.startDownload({
        title,
        episodeName,
        url: link.url,
        headers: link.headers,
        referer: link.referer,
      });
      notify('Download added to queue', 'success');
      onClose();
      setActiveTab('downloads');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const preferredExternalId =
    settings.playerMode === 'mpv' ||
    settings.playerMode === 'vlc' ||
    settings.playerMode === 'custom'
      ? settings.playerMode
      : players[0]?.id ?? 'mpv';

  if (shouldAutoPlay && (loading || autoLaunched)) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
        <div className="flex w-full max-w-sm items-center gap-3.5 rounded-2xl border border-white/10 bg-[var(--bg-sidebar)]/95 px-5 py-4 shadow-2xl">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[var(--accent-brand)]" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white">
              {searchingOthers ? 'Searching other providers...' : 'Loading streams...'}
            </p>
            <p className="truncate text-xs text-slate-400">
              {fallbackNotice || `${title}${episodeName ? ` · ${episodeName}` : ''}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Cancel"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[var(--bg-sidebar)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold text-white">
                Select Stream Source
                {result && result.links.length > 0
                  ? ` (${result.links.length} ${result.links.length === 1 ? 'server' : 'servers'})`
                  : ''}
              </h2>
              {loading && result && result.links.length > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-slate-300">
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-brand)]" />
                  Scanning...
                </span>
              )}
            </div>
            <p className="truncate text-xs text-slate-400">
              {title}
              {episodeName ? ` · ${episodeName}` : ''}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={searchingOthers}
              onClick={() => void handleSearchOtherProviders()}
              title="Search other enabled .cs3 providers for better or working links"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-[11px] font-semibold text-slate-200 transition-colors hover:bg-white/[0.14] disabled:opacity-50"
            >
              {searchingOthers ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-brand)]" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
              )}
              Other Providers
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading && (!result || result.links.length === 0) ? (
            <div className="flex flex-col items-center justify-center py-14 text-slate-400">
              <Loader2 className="mb-3 h-7 w-7 animate-spin text-[var(--accent-brand)]" />
              <p className="text-sm">Extracting stream links from {apiName}...</p>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-red-500/25 bg-red-500/10 p-4 text-sm text-red-200">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 text-red-400" />
                Failed to extract stream links
              </div>
              <p className="mt-1 text-xs text-red-300/80">{error}</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </button>
                <button
                  type="button"
                  disabled={searchingOthers}
                  onClick={() => void handleSearchOtherProviders()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-brand)]/40 bg-[var(--accent-brand)]/15 px-4 py-1.5 text-xs font-semibold text-[var(--accent-brand)] hover:bg-[var(--accent-brand)]/25 disabled:opacity-50"
                >
                  {searchingOthers ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  Search Other Providers
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-full border border-white/10 px-4 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                >
                  Close
                </button>
              </div>
            </div>
          ) : !result || result.links.length === 0 ? (
            <div className="flex flex-col items-center py-12 text-center text-sm text-slate-400">
              <p>No playable stream links were returned by this provider.</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </button>
                <button
                  type="button"
                  disabled={searchingOthers}
                  onClick={() => void handleSearchOtherProviders()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-brand)]/40 bg-[var(--accent-brand)]/15 px-4 py-1.5 text-xs font-semibold text-[var(--accent-brand)] hover:bg-[var(--accent-brand)]/25 disabled:opacity-50"
                >
                  {searchingOthers ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  Search Other Providers
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-full border border-white/10 px-4 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                >
                  Close
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {result.subtitles.length > 0 && (
                <div className="flex items-center gap-2 rounded-2xl border border-[#F5B82E]/25 bg-[var(--accent-brand-soft)] px-3.5 py-2 text-xs text-white">
                  <Captions className="h-4 w-4 shrink-0 text-[var(--accent-brand)]" />
                  <span>
                    {result.subtitles.length} subtitle track
                    {result.subtitles.length === 1 ? '' : 's'} detected (
                    {result.subtitles.map((s) => s.lang).slice(0, 4).join(', ')}
                    {result.subtitles.length > 4 ? '…' : ''})
                  </span>
                </div>
              )}

              {result.links.length > 4 && (
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {(
                    [
                      ['all', `All (${result.links.length})`],
                      ['4k', '4K'],
                      ['1080', '1080p'],
                      ['720', '720p'],
                      ['hindi', 'Hindi / Dual'],
                      ['english', 'English'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setServerFilter(id)}
                      className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                        serverFilter === id
                          ? 'bg-[var(--pill-active-bg)] text-[var(--pill-active-text)]'
                          : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {result.links
                .map((link, originalIdx) => ({ link, originalIdx }))
                .filter(({ link }) => {
                  const txt = `${link.name} ${link.source} ${link.url}`.toLowerCase();
                  switch (serverFilter) {
                    case '4k':
                      return (link.quality || 0) >= 2160 || txt.includes('4k') || txt.includes('2160');
                    case '1080':
                      return link.quality === 1080 || txt.includes('1080');
                    case '720':
                      return link.quality === 720 || txt.includes('720');
                    case 'hindi':
                      return txt.includes('hindi') || txt.includes('dual') || txt.includes('hin');
                    case 'english':
                      return txt.includes('english') || txt.includes('eng');
                    default:
                      return true;
                  }
                })
                .map(({ link, originalIdx }) => {
                const idx = originalIdx;
                const isTorrentOrMagnet =
                  link.linkType === 'Torrent' || link.linkType === 'Magnet';
                const isBuiltinPlayable = isPlayableStreamLink(link);
                const isBusyExt = busyAction === `ext-${link.url}`;
                const isBusyDl = busyAction === `dl-${link.url}`;

                return (
                  <div
                    key={`${link.url}-${idx}`}
                    className="flex flex-col gap-3 rounded-2xl border border-white/[0.06] bg-[var(--bg-stage)] p-3.5 transition-colors hover:border-white/15 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[var(--accent-brand-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-brand)]">
                          {qualityLabel(link.quality)}
                        </span>
                        <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-slate-300">
                          {link.linkType}
                        </span>
                        {link.isDrm && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                            <ShieldAlert className="h-3 w-3" />
                            DRM
                          </span>
                        )}
                        <span className="truncate text-sm font-medium text-slate-100">
                          {link.name || link.source}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                        <span>Source: {link.source}</span>
                        {link.referer && (
                          <span className="truncate max-w-xs">
                            Referer: {link.referer}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!isBuiltinPlayable}
                        onClick={() => handlePlayBuiltin(idx)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        Play
                      </button>

                      <button
                        type="button"
                        disabled={isTorrentOrMagnet || isBusyExt}
                        onClick={() =>
                          handleExternalPlay(link, preferredExternalId)
                        }
                        title={`Open in ${preferredExternalId}`}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--bg-control-hover)] disabled:opacity-40"
                      >
                        {isBusyExt ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ExternalLink className="h-3.5 w-3.5" />
                        )}
                        {preferredExternalId === 'vlc' ? 'VLC' : 'mpv'}
                      </button>

                      <button
                        type="button"
                        disabled={isTorrentOrMagnet || isBusyDl}
                        onClick={() => handleDownload(link)}
                        title="Download"
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--bg-control-hover)] disabled:opacity-40"
                      >
                        {isBusyDl ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
