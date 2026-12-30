import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Dices,
  Film,
  Globe,
  Heart,
  Loader2,
  Play,
  Puzzle,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Star,
} from 'lucide-react';
import * as api from '../api/tauri';
import {
  countActiveHomeFilters,
  DEFAULT_HOME_FILTER,
  HomeFilterModal,
  type HomeFilterState,
} from '../components/HomeFilterModal';
import { MediaCard } from '../components/MediaCard';
import { ProxiedImage } from '../components/ProxiedImage';
import { QualityBadge } from '../components/QualityBadge';
import { useApp } from '../context/AppContext';
import { useProxiedImage } from '../hooks/useProxiedImage';
import type {
  EnrichedMediaMetadata,
  HomePageSection,
  SearchItem,
} from '../types/cloudstream';
import { extractErrorMessage, formatDuration } from '../utils/format';
import { resolveQualityBadge } from '../utils/qualityBadge';
import { buildPersonalizedRecommendations } from '../utils/recommendations';

function sectionPriority(name: string): number {
  const n = name.trim().toLowerCase();
  if (n === 'latest') return 0;
  if (n.startsWith('latest') || n.includes('latest')) return 1;
  if (n.includes('recent') || n.includes('new release')) return 2;
  return 3;
}

function sortHomeSections(list: HomePageSection[]): HomePageSection[] {
  return list
    .map((section, idx) => ({ section, idx }))
    .sort((a, b) => {
      const diff =
        sectionPriority(a.section.name) - sectionPriority(b.section.name);
      return diff !== 0 ? diff : a.idx - b.idx;
    })
    .map((entry) => entry.section);
}

const HOME_CACHE_KEY = 'cs_home_cache_v2';
const HOME_CACHE_MAX_PROVIDERS = 8;
const HOME_CACHE_MAX_ITEMS_PER_SECTION = 24;

interface CachedHomeFeed {
  sections: HomePageSection[];
  hasNext: boolean;
  updatedAt: number;
}

interface HomeSectionFoundPayload {
  requestId?: string;
  apiName?: string;
  sections?: HomePageSection[];
}

function readHomeCacheMap(): Record<string, CachedHomeFeed> {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedHomeFeed>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readCachedHomeFeed(providerName: string): CachedHomeFeed | null {
  if (!providerName) return null;
  const map = readHomeCacheMap();
  const entry = map[providerName];
  if (!entry || !Array.isArray(entry.sections) || entry.sections.length === 0) {
    return null;
  }
  return entry;
}

function writeCachedHomeFeed(
  providerName: string,
  sections: HomePageSection[],
  hasNext: boolean,
): void {
  if (!providerName || sections.length === 0) return;
  try {
    const map = readHomeCacheMap();
    const trimmedSections = sections.map((sec) => ({
      ...sec,
      items: sec.items.slice(0, HOME_CACHE_MAX_ITEMS_PER_SECTION),
    }));
    map[providerName] = {
      sections: trimmedSections,
      hasNext,
      updatedAt: Date.now(),
    };
    const entries = Object.entries(map).sort(
      (a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0),
    );
    const pruned: Record<string, CachedHomeFeed> = {};
    for (const [k, v] of entries.slice(0, HOME_CACHE_MAX_PROVIDERS)) {
      pruned[k] = v;
    }
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

function mergeIncomingSections(
  prev: HomePageSection[],
  incomingList: HomePageSection[],
  appendItems: boolean,
): HomePageSection[] {
  const merged = [...prev];
  for (const incoming of incomingList) {
    if (!incoming || !Array.isArray(incoming.items) || incoming.items.length === 0) {
      continue;
    }
    const existingIdx = merged.findIndex((s) => s.name === incoming.name);
    if (existingIdx >= 0) {
      if (appendItems) {
        const existingUrls = new Set(merged[existingIdx].items.map((it) => it.url));
        const deduped = incoming.items.filter((it) => !existingUrls.has(it.url));
        merged[existingIdx] = {
          ...merged[existingIdx],
          items: [...merged[existingIdx].items, ...deduped],
        };
      } else {
        merged[existingIdx] = incoming;
      }
    } else {
      merged.push(incoming);
    }
  }
  return sortHomeSections(merged);
}

interface HeroMetaPillsProps {
  item: SearchItem;
  showQualityBadges: boolean;
  showRatings: boolean;
  surface?: 'overlay' | 'card';
}

function HeroMetaPills({
  item,
  showQualityBadges,
  showRatings,
  surface = 'overlay',
}: HeroMetaPillsProps) {
  const pillClass =
    surface === 'card'
      ? 'rounded-full bg-[var(--bg-control)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)]'
      : 'rounded-full bg-black/50 px-3 py-1 text-[11px] font-medium text-white/95 backdrop-blur-md ring-1 ring-white/10';

  const dubClass =
    surface === 'card'
      ? 'rounded-full bg-[var(--accent-brand-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-brand)]'
      : 'rounded-full bg-black/50 px-3 py-1 text-[11px] font-semibold text-[var(--accent-brand)] backdrop-blur-md ring-1 ring-white/10';

  const qualityBadge = showQualityBadges
    ? resolveQualityBadge(item.quality, item.name, item.url, item.apiName)
    : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {item.tvType && <span className={pillClass}>{item.tvType}</span>}
      {item.year && <span className={pillClass}>{item.year}</span>}
      <QualityBadge badge={qualityBadge} size="md" />
      {showRatings && item.rating != null && item.rating > 0 && (
        <span className={`inline-flex items-center gap-1 font-semibold ${pillClass}`}>
          <Star className="h-3 w-3 fill-[#F5B82E] text-[#F5B82E]" />
          {item.rating.toFixed(1)}
        </span>
      )}
      {item.dubStatus && <span className={dubClass}>{item.dubStatus}</span>}
    </div>
  );
}

interface HeroEditorialArtworkProps {
  item: SearchItem;
  onSelect?: () => void;
  variant: 'backdrop-only' | 'poster-card' | 'dock-stage';
  isLandscape: boolean;
  showQualityBadge?: boolean;
  onDetectOrientation: (url: string, landscape: boolean) => void;
}

function HeroEditorialArtwork({
  item,
  onSelect,
  variant,
  isLandscape,
  showQualityBadge = false,
  onDetectOrientation,
}: HeroEditorialArtworkProps) {
  const qualityBadge = showQualityBadge
    ? resolveQualityBadge(item.quality, item.name, item.url, item.apiName)
    : null;
  const resolved = useProxiedImage(
    item.posterUrl,
    item.posterHeaders?.Referer ?? item.posterHeaders?.referer,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!item.posterUrl || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      return;
    }
    const landscape =
      img.naturalWidth / img.naturalHeight >= 1.25 && img.naturalWidth >= 400;
    onDetectOrientation(item.posterUrl, landscape);
  };

  if (variant === 'backdrop-only') {
    if (!resolved || failed) {
      return (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#1b2230] via-[#12161f] to-[#0b0e14]" />
      );
    }
    return (
      <img
        src={resolved}
        alt={isLandscape ? item.name : ''}
        aria-hidden={!isLandscape}
        onLoad={handleLoad}
        onError={() => setFailed(true)}
        className={
          isLandscape
            ? 'pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-center transition-transform duration-700'
            : 'pointer-events-none absolute inset-0 h-full w-full scale-125 select-none object-cover opacity-60 brightness-90 saturate-125 blur-2xl'
        }
      />
    );
  }

  if (variant === 'poster-card') {
    return (
      <button
        type="button"
        onClick={onSelect}
        title={`Open ${item.name}`}
        className="group/poster relative block aspect-[2/3] h-[200px] shrink-0 overflow-hidden rounded-2xl border border-white/25 bg-black/50 shadow-[0_18px_45px_rgba(0,0,0,0.7)] transition-transform duration-300 hover:scale-[1.03] sm:h-[245px] lg:h-[285px]"
      >
        {!resolved || failed ? (
          <div className="flex h-full w-full items-center justify-center bg-[#181c24] text-white/40">
            <Film className="h-8 w-8" />
          </div>
        ) : (
          <img
            src={resolved}
            alt={item.name}
            onLoad={handleLoad}
            onError={() => setFailed(true)}
            className="h-full w-full object-cover object-top"
          />
        )}
        {qualityBadge && (
          <div className="pointer-events-none absolute top-2.5 left-2.5 z-10">
            <QualityBadge badge={qualityBadge} size="sm" />
          </div>
        )}
      </button>
    );
  }

  // dock-stage
  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0b0e14]">
      {resolved && !failed ? (
        <img
          src={resolved}
          alt={isLandscape ? item.name : ''}
          aria-hidden={!isLandscape}
          onLoad={handleLoad}
          onError={() => setFailed(true)}
          className={
            isLandscape
              ? 'pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-center'
              : 'pointer-events-none absolute inset-0 h-full w-full scale-125 select-none object-cover opacity-60 brightness-90 saturate-125 blur-2xl'
          }
        />
      ) : (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#1b2230] via-[#12161f] to-[#0b0e14]" />
      )}
      {!isLandscape && resolved && !failed && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-5">
          <button
            type="button"
            onClick={onSelect}
            title={`Open ${item.name}`}
            className="relative aspect-[2/3] h-[215px] overflow-hidden rounded-2xl border border-white/25 bg-black/50 shadow-[0_18px_45px_rgba(0,0,0,0.7)] transition-transform duration-300 hover:scale-[1.03] md:h-[285px]"
          >
            <img
              src={resolved}
              alt={item.name}
              className="h-full w-full object-cover object-top"
            />
            {qualityBadge && (
              <div className="pointer-events-none absolute top-2.5 left-2.5 z-10">
                <QualityBadge badge={qualityBadge} size="sm" />
              </div>
            )}
          </button>
        </div>
      )}
    </div>
  );
}

interface EdgeHeroSlideProps {
  item: SearchItem;
  meta: EnrichedMediaMetadata | null;
  showQualityBadges: boolean;
  showRatings: boolean;
  heroBusy: boolean;
  isBookmarked: boolean;
  slideCount: number;
  slideIndex: number;
  allSlides: SearchItem[];
  onPlay: () => void;
  onDetails: () => void;
  onBookmark: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSelectIndex: (idx: number) => void;
}

function EdgeHeroSlide({
  item,
  meta,
  showQualityBadges,
  showRatings,
  heroBusy,
  isBookmarked,
  slideCount,
  slideIndex,
  allSlides,
  onPlay,
  onDetails,
  onBookmark,
  onPrev,
  onNext,
  onSelectIndex,
}: EdgeHeroSlideProps) {
  const referer =
    item.posterHeaders?.Referer ?? item.posterHeaders?.referer ?? undefined;
  const proxiedPoster = useProxiedImage(item.posterUrl, referer);
  const proxiedBackdrop = useProxiedImage(meta?.backdropUrl, undefined);

  const [backdropFailed, setBackdropFailed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setBackdropFailed(false);
    setPosterFailed(false);
    setLogoFailed(false);
  }, [item.url, meta?.backdropUrl, meta?.logoUrl]);

  const useWideBackdrop = Boolean(proxiedBackdrop && !backdropFailed);
  const activeBgSrc = useWideBackdrop ? proxiedBackdrop : !posterFailed ? proxiedPoster : null;
  const qualityBadge = showQualityBadges
    ? resolveQualityBadge(item.quality, item.name, item.url, item.apiName)
    : null;

  const taglineBits = [
    item.year ?? null,
    meta?.genres?.slice(0, 2).join(' / ') || item.tvType,
    meta?.duration
      ? `${Math.floor(meta.duration / 60) > 0 ? `${Math.floor(meta.duration / 60)}h ` : ''}${meta.duration % 60}m`
      : null,
    showRatings && (item.rating || meta?.rating)
      ? `★ ${item.rating ? item.rating.toFixed(1) : meta?.rating}`
      : null,
  ].filter(Boolean);

  return (
    <section className="keep-dark-overlay relative -mx-6 -mt-2 h-[clamp(280px,42vh,420px)] overflow-hidden bg-[#0B0E14]">
      {activeBgSrc ? (
        <img
          src={activeBgSrc}
          alt={item.name}
          onError={() => {
            if (useWideBackdrop) setBackdropFailed(true);
            else setPosterFailed(true);
          }}
          className={
            useWideBackdrop
              ? 'pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-center transition-all duration-700'
              : 'pointer-events-none absolute inset-0 h-full w-full scale-115 select-none object-cover opacity-55 blur-xl'
          }
        />
      ) : (
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#1b2230] via-[#12161f] to-[#0b0e14]" />
      )}

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[var(--bg-stage)] via-[var(--bg-stage)]/65 to-transparent" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--bg-stage)] via-transparent to-black/25" />

      <div className="relative z-10 flex h-full items-end justify-between gap-6 px-8 pb-8">
        <div className="max-w-xl space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-white/85">
            <QualityBadge badge={qualityBadge} size="sm" />
            <span>{taglineBits.join('  •  ')}</span>
          </div>

          {meta?.logoUrl && !logoFailed ? (
            <img
              src={meta.logoUrl}
              alt={item.name}
              onError={() => setLogoFailed(true)}
              className="max-h-16 max-w-[320px] object-contain object-left drop-shadow-[0_6px_18px_rgba(0,0,0,0.85)]"
            />
          ) : (
            <h1 className="line-clamp-2 text-3xl font-bold tracking-tight text-white drop-shadow sm:text-4xl">
              {item.name}
            </h1>
          )}

          {meta?.description && (
            <p className="line-clamp-2 max-w-lg text-xs leading-relaxed text-white/75">
              {meta.description}
            </p>
          )}

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={heroBusy}
              onClick={onPlay}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-6 py-2.5 text-xs font-bold text-[#14171C] shadow-lg transition-transform hover:scale-[1.02] hover:bg-[var(--accent-brand-hover)] disabled:opacity-60"
            >
              {heroBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4 fill-current" />
              )}
              Play
            </button>
            <button
              type="button"
              onClick={onDetails}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/12 px-4 py-2.5 text-xs font-semibold text-white backdrop-blur-md transition-colors hover:bg-white/22"
            >
              More Info
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onBookmark}
              aria-label={isBookmarked ? 'Remove from Favorites' : 'Save to Favorites'}
              className={`flex h-10 w-10 items-center justify-center rounded-full backdrop-blur-md transition-all hover:scale-105 ${
                isBookmarked
                  ? 'bg-[var(--accent-brand)] text-[#14171C]'
                  : 'bg-white/12 text-white hover:bg-white/22'
              }`}
            >
              <Heart className={`h-4 w-4 ${isBookmarked ? 'fill-current' : ''}`} />
            </button>
          </div>
        </div>

        {/* Crisp framed portrait poster fallback when no true 16:9 backdrop exists */}
        {!useWideBackdrop && proxiedPoster && !posterFailed && (
          <button
            type="button"
            onClick={onDetails}
            className="hidden aspect-[2/3] h-[220px] shrink-0 overflow-hidden rounded-2xl border border-white/20 bg-black/40 shadow-2xl transition-transform hover:scale-[1.03] md:block lg:h-[250px]"
          >
            <img
              src={proxiedPoster}
              alt={item.name}
              onError={() => setPosterFailed(true)}
              className="h-full w-full object-cover object-top"
            />
          </button>
        )}

        {slideCount > 1 && (
          <div className="flex items-center gap-2 pb-1">
            <button
              type="button"
              onClick={onPrev}
              aria-label="Previous slide"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45 text-white/85 backdrop-blur-md hover:bg-black/75"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-1.5">
              {allSlides.map((slide, idx) => (
                <button
                  key={`edge-dot-${slide.url}-${idx}`}
                  type="button"
                  aria-label={`Slide ${idx + 1}`}
                  onClick={() => onSelectIndex(idx)}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === slideIndex
                      ? 'w-5 bg-white'
                      : 'w-1.5 bg-white/35 hover:bg-white/70'
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={onNext}
              aria-label="Next slide"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/45 text-white/85 backdrop-blur-md hover:bg-black/75"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

export function HomePage() {
  const {
    activeProvider,
    providers,
    runtimeBootState,
    settings,
    updateSettings,
    uiLayout,
    library,
    watchHistory,
    toggleLibraryBookmark,
    openMediaDetails,
    openUnifiedItem,
    openResumeModal,
    setActiveTab,
    setSurpriseMeOpen,
    isKidsMode,
    homeRefreshNonce,
    refreshRuntimeAndProviders,
    recordProviderHealth,
    notify,
  } = useApp();

  const unifiedMode = Boolean(settings.unifiedHomeEnabled);
  const [heroEnrichMap, setHeroEnrichMap] = useState<
    Record<string, EnrichedMediaMetadata | null>
  >({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [homeFilter, setHomeFilter] = useState<HomeFilterState>(DEFAULT_HOME_FILTER);
  const activeFilterCount = countActiveHomeFilters(homeFilter);

  const openItem = useCallback(
    (item: SearchItem) => {
      if (item.apiName === '__unified__') {
        void openUnifiedItem(item);
      } else {
        openMediaDetails(item.apiName, item.url, item);
      }
    },
    [openMediaDetails, openUnifiedItem],
  );

  const initialCachedFeed = useMemo(
    () => readCachedHomeFeed(activeProvider),
    // Read once on mount for 0ms instant paint; provider switches read inside effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [sections, setSections] = useState<HomePageSection[]>(
    () => initialCachedFeed?.sections ?? [],
  );
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState<boolean>(
    () => initialCachedFeed?.hasNext ?? false,
  );
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedProvider, setFetchedProvider] = useState<string | null>(null);
  const [heroBusy, setHeroBusy] = useState(false);
  const [heroIndex, setHeroIndex] = useState(0);
  const [prevHeroIndex, setPrevHeroIndex] = useState<number | null>(null);
  const lastHeroIndexRef = useRef(0);
  const [heroPressed, setHeroPressed] = useState(false);
  const [heroLandscapeMap, setHeroLandscapeMap] = useState<Record<string, boolean>>({});
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [refreshingManual, setRefreshingManual] = useState(false);
  const [retryingStartup, setRetryingStartup] = useState(false);
  const [providerRecs, setProviderRecs] = useState<SearchItem[]>([]);
  const recCacheRef = useRef<Map<string, SearchItem[]>>(new Map());
  const sectionsRef = useRef<HomePageSection[]>(sections);
  sectionsRef.current = sections;
  const activeRequestIdRef = useRef<string | null>(null);
  const receivedStreamedFreshRef = useRef<boolean>(false);
  const requestSeqRef = useRef<number>(0);

  // Listen to progressive home section notifications emitted by cs3-runtime as each section finishes
  useEffect(() => {
    if (!api.isTauriEnv()) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    listen<HomeSectionFoundPayload>('home-section-found', (event) => {
      if (disposed) return;
      const payload = event.payload;
      if (
        !payload ||
        !payload.requestId ||
        payload.requestId !== activeRequestIdRef.current ||
        !Array.isArray(payload.sections) ||
        payload.sections.length === 0
      ) {
        return;
      }
      const incoming = payload.sections;
      const isFirstFresh = !receivedStreamedFreshRef.current;
      receivedStreamedFreshRef.current = true;
      setSections((prev) =>
        isFirstFresh
          ? sortHomeSections(incoming)
          : mergeIncomingSections(prev, incoming, false),
      );
      setLoading(false);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenFn = unlisten;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlistenFn) unlistenFn();
    };
  }, []);

  const loadHomePage = useCallback(
    async (providerName: string, pageNum: number, append: boolean, silent = false) => {
      if (!providerName) {
        activeRequestIdRef.current = null;
        if (!silent) {
          setSections([]);
          setHasNext(false);
        }
        return;
      }

      const cached = !append && pageNum === 1 ? readCachedHomeFeed(providerName) : null;
      const hasDisplayData =
        append || Boolean(cached) || (silent && sectionsRef.current.length > 0);

      if (cached && !append && sectionsRef.current.length === 0) {
        setSections(cached.sections);
        setHasNext(cached.hasNext);
      }

      const reqId =
        !append && pageNum === 1
          ? `home-${++requestSeqRef.current}-${Date.now()}`
          : null;
      if (!append) {
        activeRequestIdRef.current = reqId;
        receivedStreamedFreshRef.current = false;
      }

      if (append) {
        setLoadingMore(true);
      } else if (!hasDisplayData) {
        setLoading(true);
      }
      setError(null);

      const startedAt = Date.now();
      try {
        const res = await api.getHomePage(providerName, pageNum, reqId ?? undefined);
        if (!append && reqId && activeRequestIdRef.current !== reqId) {
          return;
        }
        const nextSections = append
          ? mergeIncomingSections(sectionsRef.current, res.sections, true)
          : sortHomeSections(res.sections);

        setSections(nextSections);
        setPage(pageNum);
        setHasNext(res.hasNext);
        if (!append && pageNum === 1) {
          const itemCount = nextSections.reduce((sum, s) => sum + s.items.length, 0);
          recordProviderHealth({
            apiName: providerName,
            sourcePlugin: providerName,
            status: itemCount > 0 ? 'working' : 'empty',
            latencyMs: Math.max(1, Date.now() - startedAt),
            itemCount,
            message: itemCount > 0 ? null : 'Returned 0 items',
            checkedAt: Math.floor(Date.now() / 1000),
          });
          if (nextSections.length > 0) {
            writeCachedHomeFeed(providerName, nextSections, res.hasNext);
          }
        }
      } catch (err) {
        if (!append && reqId && activeRequestIdRef.current !== reqId) {
          return;
        }
        if (!append && pageNum === 1) {
          recordProviderHealth({
            apiName: providerName,
            sourcePlugin: providerName,
            status: 'error',
            latencyMs: Math.max(1, Date.now() - startedAt),
            itemCount: 0,
            message: extractErrorMessage(err),
            checkedAt: Math.floor(Date.now() / 1000),
          });
        }
        // Only show full error banner when we have neither cached nor streamed sections to display
        if (!hasDisplayData && !receivedStreamedFreshRef.current) {
          setError(extractErrorMessage(err));
        }
      } finally {
        if (!append && (!reqId || activeRequestIdRef.current === reqId)) {
          activeRequestIdRef.current = null;
          setFetchedProvider(providerName);
          setLoading(false);
        }
        setLoadingMore(false);
      }
    },
    [recordProviderHealth],
  );

  // Auto-fetch when activeProvider, unifiedMode, kidsMode, or refresh fires
  useEffect(() => {
    setSelectedCategory('All');
    setHeroIndex(0);
    setHeroPressed(false);
    if (unifiedMode) {
      activeRequestIdRef.current = null;
      setLoading(true);
      setError(null);
      api
        .getUnifiedHomeCatalog(isKidsMode)
        .then((res) => {
          setSections(res.sections);
          setHasNext(false);
          setFetchedProvider('__unified__');
        })
        .catch((err) => {
          setError(extractErrorMessage(err));
        })
        .finally(() => {
          setLoading(false);
        });
      return;
    }
    if (!activeProvider) return;
    // Show this provider's cached feed instantly (0ms) while refreshing silently in the background.
    const cached = readCachedHomeFeed(activeProvider);
    if (cached) {
      setSections(cached.sections);
      setHasNext(cached.hasNext);
      void loadHomePage(activeProvider, 1, false, true);
    } else {
      setSections([]);
      void loadHomePage(activeProvider, 1, false, false);
    }
  }, [activeProvider, homeRefreshNonce, isKidsMode, loadHomePage, unifiedMode]);

  // Fetch provider recommendations only after initial Home feed settles (never compete with boot fetch)
  useEffect(() => {
    if (!activeProvider || loading || sections.length === 0) {
      if (!activeProvider) setProviderRecs([]);
      return;
    }
    const seeds: Array<{ apiName: string; url: string }> = [];
    const seenSeed = new Set<string>();
    for (const wp of watchHistory) {
      if (wp.apiName === activeProvider && !seenSeed.has(wp.mediaUrl)) {
        seenSeed.add(wp.mediaUrl);
        seeds.push({ apiName: wp.apiName, url: wp.mediaUrl });
      }
      if (seeds.length >= 2) break;
    }
    if (seeds.length < 2) {
      for (const lib of library) {
        if (lib.apiName === activeProvider && !seenSeed.has(lib.url)) {
          seenSeed.add(lib.url);
          seeds.push({ apiName: lib.apiName, url: lib.url });
        }
        if (seeds.length >= 2) break;
      }
    }
    if (seeds.length === 0) {
      setProviderRecs([]);
      return;
    }

    let cancelled = false;
    const timerId = window.setTimeout(async () => {
      const collected: SearchItem[] = [];
      for (const seed of seeds) {
        if (cancelled) return;
        const key = `${seed.apiName}::${seed.url}`;
        const cached = recCacheRef.current.get(key);
        if (cached) {
          collected.push(...cached);
          continue;
        }
        try {
          const details = await api.getMediaDetails(seed.apiName, seed.url);
          recCacheRef.current.set(key, details.recommendations);
          collected.push(...details.recommendations);
        } catch {
          recCacheRef.current.set(key, []);
        }
      }
      if (!cancelled) {
        setProviderRecs(collected);
      }
    }, 1200);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [activeProvider, loading, sections.length, watchHistory, library]);

  const recommendedItems = useMemo(
    () =>
      buildPersonalizedRecommendations({
        sections,
        library,
        watchHistory,
        providerRecommendations: providerRecs,
        limit: 14,
      }),
    [sections, library, watchHistory, providerRecs],
  );

  const heroSlides = useMemo(() => {
    const seen = new Set<string>();
    const list: SearchItem[] = [];
    for (const sec of sections) {
      for (const item of sec.items) {
        if (!item.posterUrl || seen.has(item.url)) continue;
        seen.add(item.url);
        list.push(item);
        if (list.length >= 6) return list;
      }
    }
    return list;
  }, [sections]);

  useEffect(() => {
    if (heroIndex >= heroSlides.length && heroSlides.length > 0) {
      setHeroIndex(0);
    }
  }, [heroIndex, heroSlides.length]);

  // Keep only the active + outgoing slide mounted during crossfade to cut GPU blur-layer RAM.
  useEffect(() => {
    if (lastHeroIndexRef.current === heroIndex) return;
    setPrevHeroIndex(lastHeroIndexRef.current);
    lastHeroIndexRef.current = heroIndex;
    const id = window.setTimeout(() => setPrevHeroIndex(null), 550);
    return () => window.clearTimeout(id);
  }, [heroIndex]);

  const handleHeroOrientation = useCallback((url: string, landscape: boolean) => {
    setHeroLandscapeMap((prev) =>
      prev[url] === landscape ? prev : { ...prev, [url]: landscape },
    );
  }, []);

  // Auto-rotate hero spotlight via settings.heroAutoRotateSecs (fallback 3s; hover does not freeze)
  useEffect(() => {
    const secs =
      typeof settings.heroAutoRotateSecs === 'number'
        ? settings.heroAutoRotateSecs
        : 3;
    if (secs <= 0 || heroSlides.length <= 1 || heroPressed) return;
    const id = window.setTimeout(() => {
      setHeroIndex((idx) => (idx + 1) % heroSlides.length);
    }, secs * 1000);
    return () => window.clearTimeout(id);
  }, [heroIndex, heroSlides.length, heroPressed, settings.heroAutoRotateSecs]);

  useEffect(() => {
    if (!heroPressed) return;
    const release = () => setHeroPressed(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [heroPressed]);

  const goPrevHero = () => {
    if (heroSlides.length <= 1) return;
    setHeroIndex((idx) => (idx - 1 + heroSlides.length) % heroSlides.length);
  };

  const goNextHero = () => {
    if (heroSlides.length <= 1) return;
    setHeroIndex((idx) => (idx + 1) % heroSlides.length);
  };

  const handleManualRefresh = async () => {
    if (refreshingManual) return;
    setRefreshingManual(true);
    try {
      if (unifiedMode) {
        const res = await api.getUnifiedHomeCatalog(isKidsMode);
        setSections(res.sections);
        setHasNext(false);
        setFetchedProvider('__unified__');
        return;
      }
      await api.refreshProviders().catch(() => []);
      await refreshRuntimeAndProviders();
      if (activeProvider) {
        await loadHomePage(activeProvider, 1, false);
      }
    } finally {
      setRefreshingManual(false);
    }
  };

  const handleRetryStartup = async () => {
    if (retryingStartup) return;
    setRetryingStartup(true);
    try {
      await api.restartRuntime();
      await refreshRuntimeAndProviders();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setRetryingStartup(false);
    }
  };

  const handleHeroPlay = async (item: SearchItem) => {
    if (item.apiName === '__unified__') {
      await openUnifiedItem(item);
      return;
    }
    setHeroBusy(true);
    try {
      const details = await api.getMediaDetails(item.apiName, item.url);
      const data = details.movieData || details.episodes[0]?.data;
      if (data) {
        const ep = details.episodes[0];
        openResumeModal({
          apiName: details.apiName,
          mediaUrl: details.url,
          title: details.name,
          posterUrl: details.posterUrl,
          episodeData: data,
          episodeName: ep?.name ?? null,
          season: ep?.season ?? null,
          episode: ep?.episode ?? null,
          episodes: details.movieData ? undefined : details.episodes,
          currentEpisodeIndex: details.movieData ? undefined : 0,
          startSecs: 0,
          tvType: details.tvType,
          externalIds: details.externalIds,
        });
      } else {
        openMediaDetails(item.apiName, item.url, item);
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
      openMediaDetails(item.apiName, item.url, item);
    } finally {
      setHeroBusy(false);
    }
  };

  const categories = useMemo(
    () => ['All', ...sections.map((s) => s.name)],
    [sections],
  );

  const categoryBarRef = useRef<HTMLDivElement | null>(null);
  const [catScrollState, setCatScrollState] = useState<{
    left: boolean;
    right: boolean;
  }>({ left: false, right: false });

  const syncCategoryScroll = useCallback(() => {
    const el = categoryBarRef.current;
    if (!el) {
      setCatScrollState((prev) =>
        prev.left || prev.right ? { left: false, right: false } : prev,
      );
      return;
    }
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setCatScrollState((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    syncCategoryScroll();
    const rafId = window.requestAnimationFrame(syncCategoryScroll);
    const onResize = () => syncCategoryScroll();
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
    };
  }, [syncCategoryScroll, categories, uiLayout, activeFilterCount]);

  const scrollCategoryBar = useCallback((delta: number) => {
    const el = categoryBarRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  const visibleSections = useMemo(() => {
    if (selectedCategory === 'All') return sections;
    return sections.filter((s) => s.name === selectedCategory);
  }, [sections, selectedCategory]);

  // Lazily fetch true 16:9 widescreen backdrops + transparent logos for hero slides
  // (Must stay ABOVE all early returns so React hook order never changes on 0 -> 1+ providers!)
  useEffect(() => {
    if (heroSlides.length === 0) return;
    let cancelled = false;
    const missing = heroSlides.filter((s) => !(s.url in heroEnrichMap));
    if (missing.length === 0) return;
    missing.slice(0, 6).forEach((slide) => {
      const imdbId = slide.url.startsWith('cinemeta:')
        ? slide.url.split(':')[2]
        : undefined;
      api
        .enrichMediaMetadata({
          title: slide.name,
          year: slide.year ?? undefined,
          tvType: slide.tvType ?? undefined,
          imdbId: imdbId ?? undefined,
        })
        .then((meta) => {
          if (cancelled) return;
          setHeroEnrichMap((prev) => ({ ...prev, [slide.url]: meta }));
        })
        .catch(() => {
          if (cancelled) return;
          setHeroEnrichMap((prev) => ({ ...prev, [slide.url]: null }));
        });
    });
    return () => {
      cancelled = true;
    };
  }, [heroSlides, heroEnrichMap]);

  const filterAndSortItems = useCallback(
    (items: SearchItem[], sectionName: string): SearchItem[] => {
      if (activeFilterCount === 0) return items;
      const tierRank = (q?: string | null) => {
        if (!q) return 0;
        if (q === '4K' || q === '4K UHD' || q === 'HDR') return 5;
        if (q === 'BluRay' || q === '1080p') return 4;
        if (q === 'WEB-DL' || q === 'WEB') return 3;
        if (q === 'HD' || q === 'HQ') return 2;
        if (q === 'SD' || q === 'DVD' || q === 'DVDRip') return 1;
        return 0;
      };
      const out = items.filter((item) => {
        const badge = resolveQualityBadge(item.quality, item.name, item.url, item.apiName);
        const hay = `${item.name} ${item.url} ${item.tvType} ${item.dubStatus ?? ''} ${sectionName}`.toLowerCase();
        if (homeFilter.hideCam && badge?.tier === 'cam') return false;
        if (homeFilter.contentType !== 'all') {
          const tv = (item.tvType ?? '').toLowerCase();
          if (homeFilter.contentType === 'movie' && !tv.includes('movie')) return false;
          if (homeFilter.contentType === 'series' && !(tv.includes('tv') || tv.includes('series'))) return false;
          if (homeFilter.contentType === 'anime' && !tv.includes('anime')) return false;
          if (homeFilter.contentType === 'cartoon' && !tv.includes('cartoon') && !hay.includes('cartoon')) return false;
          if (homeFilter.contentType === 'asian' && !tv.includes('asian') && !hay.includes('drama') && !hay.includes('korean')) return false;
        }
        if (homeFilter.genres.length > 0) {
          const meta = heroEnrichMap[item.url];
          const genreHay = `${hay} ${(meta?.genres ?? []).join(' ').toLowerCase()}`;
          if (!homeFilter.genres.some((g) => genreHay.includes(g.toLowerCase()))) return false;
        }
        if (homeFilter.qualities.length > 0) {
          const lbl = (badge?.label ?? '').toLowerCase();
          const ok = homeFilter.qualities.some((q) => {
            if (q === '4k') return lbl.includes('4k') || lbl.includes('hdr');
            if (q === 'bluray') return lbl.includes('bluray');
            if (q === '1080p') return lbl.includes('1080');
            if (q === 'web') return lbl.includes('web');
            if (q === 'hd') return lbl === 'hd' || lbl === 'hq';
            if (q === 'sd') return lbl === 'sd' || lbl.includes('dvd');
            return false;
          });
          if (!ok) return false;
        }
        if (homeFilter.audio !== 'all' && !hay.includes(homeFilter.audio)) return false;
        if (homeFilter.minYear !== null && (!item.year || item.year < homeFilter.minYear)) return false;
        if (homeFilter.maxYear !== null && (!item.year || item.year > homeFilter.maxYear)) return false;
        if (homeFilter.minRating !== null && (!item.rating || item.rating < homeFilter.minRating)) return false;
        return true;
      });
      if (homeFilter.sortBy === 'rating_desc') {
        return [...out].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      }
      if (homeFilter.sortBy === 'year_desc') {
        return [...out].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
      }
      if (homeFilter.sortBy === 'year_asc') {
        return [...out].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999));
      }
      if (homeFilter.sortBy === 'quality_desc') {
        return [...out].sort(
          (a, b) =>
            tierRank(resolveQualityBadge(b.quality, b.name, b.url, b.apiName)?.label) -
            tierRank(resolveQualityBadge(a.quality, a.name, a.url, a.apiName)?.label),
        );
      }
      if (homeFilter.sortBy === 'title_asc') {
        return [...out].sort((a, b) => a.name.localeCompare(b.name));
      }
      return out;
    },
    [activeFilterCount, heroEnrichMap, homeFilter],
  );

  const gridColsClass =
    settings.posterSize === 'compact'
      ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8'
      : settings.posterSize === 'large'
      ? 'grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
      : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';

  const renderFullHomeShimmer = () => (
    <div
      className="h-full overflow-y-auto px-6 pt-2 pb-8 space-y-6"
      aria-busy="true"
      aria-label="Loading CloudStream"
    >
      {/* Shimmer Hero matching active layout */}
      {uiLayout === 'bento' ? (
        <section className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-12">
          <div className="skeleton-shimmer h-[340px] rounded-3xl border border-white/[0.06] lg:col-span-8 lg:h-[380px]" />
          <aside className="flex h-[340px] flex-col gap-3 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-4 lg:col-span-4 lg:h-[380px]">
            <div className="skeleton-shimmer h-5 w-40 rounded-lg" />
            <div className="flex-1 space-y-2.5">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={`boot-bento-${idx}`}
                  className="flex items-center gap-3 rounded-2xl border border-white/[0.05] bg-[var(--bg-stage)] p-2"
                >
                  <div className="skeleton-shimmer h-12 w-20 shrink-0 rounded-xl" />
                  <div className="flex-1 space-y-2">
                    <div className="skeleton-shimmer h-3.5 w-3/4 rounded" />
                    <div className="skeleton-shimmer h-2.5 w-1/2 rounded" />
                  </div>
                </div>
              ))}
            </div>
          </aside>
        </section>
      ) : uiLayout === 'dock' ? (
        <section className="grid grid-cols-1 overflow-hidden rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] md:grid-cols-12">
          <div className="flex flex-col justify-between gap-6 p-6 md:col-span-5 lg:p-8">
            <div className="space-y-3">
              <div className="skeleton-shimmer h-3.5 w-20 rounded-full" />
              <div className="flex gap-2">
                <div className="skeleton-shimmer h-6 w-16 rounded-full" />
                <div className="skeleton-shimmer h-6 w-12 rounded-full" />
                <div className="skeleton-shimmer h-6 w-14 rounded-full" />
              </div>
            </div>
            <div className="space-y-3">
              <div className="skeleton-shimmer h-8 w-4/5 rounded-xl" />
              <div className="skeleton-shimmer h-4 w-1/2 rounded-lg" />
            </div>
            <div className="flex gap-2.5">
              <div className="skeleton-shimmer h-10 w-28 rounded-full" />
              <div className="skeleton-shimmer h-10 w-24 rounded-full" />
            </div>
          </div>
          <div className="skeleton-shimmer min-h-[250px] md:col-span-7 md:min-h-[340px]" />
        </section>
      ) : (
        <section className="flex items-center gap-3.5">
          <div className="skeleton-shimmer h-[300px] min-w-0 flex-1 rounded-3xl border border-white/[0.06] sm:h-[330px] lg:h-[360px]" />
          {uiLayout === 'serivia' && (
            <div className="hidden w-[190px] shrink-0 items-center gap-3 md:flex lg:w-[250px]">
              <div className="skeleton-shimmer h-[265px] w-[135px] shrink-0 rounded-3xl lg:h-[310px] lg:w-[175px]" />
              <div className="skeleton-shimmer h-[225px] min-w-[44px] flex-1 rounded-3xl opacity-70 lg:h-[265px]" />
            </div>
          )}
        </section>
      )}

      {/* Shimmer Category Pills */}
      <div className="flex items-center gap-2 overflow-hidden">
        {Array.from({ length: 7 }).map((_, idx) => (
          <div
            key={`boot-pill-${idx}`}
            className="skeleton-shimmer h-9 shrink-0 rounded-full"
            style={{ width: `${idx === 0 ? 58 : 74 + (idx % 3) * 20}px` }}
          />
        ))}
      </div>

      {/* Shimmer Media Cards Grid */}
      <div className="space-y-4">
        <div className="skeleton-shimmer h-5 w-44 rounded-lg" />
        <div className={`grid gap-4 ${gridColsClass}`}>
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={`boot-card-${idx}`} className="space-y-2.5">
              <div className="skeleton-shimmer aspect-[2/3] w-full rounded-2xl border border-white/[0.05]" />
              <div className="skeleton-shimmer h-3.5 w-4/5 rounded-md" />
              <div className="skeleton-shimmer h-2.5 w-1/2 rounded-md" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if (providers.length === 0 && sections.length === 0 && !unifiedMode) {
    const isBooting =
      runtimeBootState.phase === 'extracting' ||
      runtimeBootState.phase === 'starting' ||
      runtimeBootState.phase === 'loading_plugins';

    if (isBooting) {
      return renderFullHomeShimmer();
    }

    if (runtimeBootState.phase === 'error') {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <div className="w-full max-w-lg rounded-3xl border border-white/[0.08] bg-[var(--bg-sidebar)] p-8 text-center shadow-2xl">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
              <AlertTriangle className="h-7 w-7" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-white">
              Startup Interrupted
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
              {extractErrorMessage(runtimeBootState.message)} Your library and settings are safe.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={retryingStartup}
                onClick={handleRetryStartup}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-6 py-2.5 text-sm font-semibold text-[#14171C] shadow-lg transition-colors hover:bg-[var(--accent-brand-hover)] disabled:opacity-60"
              >
                {retryingStartup ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RotateCcw className="h-4 w-4" />
                )}
                Retry Startup
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('extensions')}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[var(--bg-control-hover)]"
              >
                Open Diagnostics
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-3xl border border-white/[0.08] bg-[var(--bg-sidebar)] p-8 text-center shadow-2xl">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
            <Puzzle className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white">
            Welcome to CloudStream
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[var(--text-secondary)]">
            Install your first streaming extensions to start browsing movies, series, and anime. A community repository is already pre-loaded for one-click setup.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('extensions')}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-6 py-2.5 text-sm font-semibold text-[#14171C] shadow-lg transition-colors hover:bg-[var(--accent-brand-hover)]"
            >
              Install Extensions
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Keep the SAME single full-page shimmer seamlessly until the initial home feed arrives
  // (avoids jumping from boot shimmer into a second smaller feed shimmer).
  if (
    sections.length === 0 &&
    !error &&
    (loading ||
      (unifiedMode
        ? fetchedProvider !== '__unified__'
        : Boolean(activeProvider) && fetchedProvider !== activeProvider))
  ) {
    return renderFullHomeShimmer();
  }

  const currentHero = heroSlides[heroIndex];
  const peekOne =
    heroSlides.length > 1
      ? heroSlides[(heroIndex + 1) % heroSlides.length]
      : undefined;
  const peekTwo =
    heroSlides.length > 2
      ? heroSlides[(heroIndex + 2) % heroSlides.length]
      : undefined;

  const isHeroBookmarked = currentHero
    ? library.some(
        (l) => l.apiName === currentHero.apiName && l.url === currentHero.url,
      )
    : false;

  const renderOverlayHeroCard = (
    heightClass: string,
    showDotsInside = false,
  ) => (
    <div
      onPointerDown={() => setHeroPressed(true)}
      className={`keep-dark-overlay relative ${heightClass} min-w-0 flex-1 overflow-hidden rounded-3xl bg-[#0B0E14] shadow-2xl ring-1 ring-white/15`}
    >
      {/* Smooth cross-fading slides (mount only active + outgoing slide to reduce GPU texture RAM) */}
      {heroSlides.map((slide, idx) => {
        if (idx !== heroIndex && idx !== prevHeroIndex) return null;
        const isActive = idx === heroIndex;
        const isSlideLandscape = Boolean(
          slide.posterUrl && heroLandscapeMap[slide.posterUrl],
        );
        const isSlideBookmarked = library.some(
          (l) => l.apiName === slide.apiName && l.url === slide.url,
        );

        return (
          <div
            key={`${slide.url}-${idx}`}
            aria-hidden={!isActive}
            className={`absolute inset-0 transition-all duration-500 ease-out ${
              isActive
                ? 'z-10 translate-x-0 opacity-100 pointer-events-auto'
                : 'z-0 scale-[1.015] opacity-0 pointer-events-none'
            }`}
          >
            {/* Ambient blurred backdrop (for portrait posters) or crisp landscape backdrop */}
            <HeroEditorialArtwork
              item={slide}
              variant="backdrop-only"
              isLandscape={isSlideLandscape}
              onDetectOrientation={handleHeroOrientation}
            />

            {/* Crisp editorial scrims for guaranteed dark/light-theme text legibility */}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0B0E14]/92 via-[#0B0E14]/65 to-[#0B0E14]/20" />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B0E14]/85 via-transparent to-[#0B0E14]/30" />

            {/* Foreground editorial layout */}
            <div className="relative z-10 flex h-full items-center justify-between gap-4 px-14 py-5 sm:gap-6">
              <div className="flex h-full min-w-0 flex-1 flex-col justify-between gap-3">
                <div className={showDotsInside ? 'pr-24' : ''}>
                  <HeroMetaPills
                    item={slide}
                    showQualityBadges={settings.showQualityBadges}
                    showRatings={settings.showRatings}
                  />
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    onClick={() =>
                      openMediaDetails(slide.apiName, slide.url, slide)
                    }
                    className="group block max-w-xl text-left"
                  >
                    <h1 className="line-clamp-2 text-xl font-bold leading-tight tracking-tight text-white drop-shadow transition-colors group-hover:text-[var(--accent-brand)] sm:text-2xl lg:text-[28px]">
                      {slide.name}
                    </h1>
                    <p className="mt-1 flex items-center gap-2 text-xs text-white/75">
                      <span>{slide.apiName}</span>
                      <span>•</span>
                      <span className="underline-offset-2 group-hover:underline">
                        View details &amp; episodes
                      </span>
                    </p>
                  </button>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={heroBusy}
                      onClick={() => handleHeroPlay(slide)}
                      title="Play Now"
                      className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-5 py-2.5 text-xs font-semibold text-[#14171C] shadow-lg transition-all hover:scale-[1.02] hover:bg-[var(--accent-brand-hover)] disabled:opacity-60"
                    >
                      {heroBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4 fill-current" />
                      )}
                      <span>Play Now</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        openMediaDetails(slide.apiName, slide.url, slide)
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-black/50 px-4 py-2.5 text-xs font-medium text-white backdrop-blur-md transition-colors hover:bg-black/75"
                    >
                      <span>Details</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleLibraryBookmark(slide)}
                      title={
                        isSlideBookmarked
                          ? 'Remove from Favorites'
                          : 'Save to Favorites'
                      }
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full backdrop-blur-md transition-all hover:scale-105 ${
                        isSlideBookmarked
                          ? 'bg-[var(--accent-brand)] text-[#14171C]'
                          : 'border border-white/25 bg-black/50 text-white hover:bg-black/75'
                      }`}
                    >
                      <Heart
                        className={`h-4 w-4 ${
                          isSlideBookmarked ? 'fill-current' : ''
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              {!isSlideLandscape && (
                <HeroEditorialArtwork
                  item={slide}
                  variant="poster-card"
                  isLandscape={false}
                  showQualityBadge={settings.showQualityBadges}
                  onDetectOrientation={handleHeroOrientation}
                  onSelect={() =>
                    openMediaDetails(slide.apiName, slide.url, slide)
                  }
                />
              )}
            </div>
          </div>
        );
      })}

      {/* Indicator dots pill (top-right inside hero) */}
      {showDotsInside && heroSlides.length > 1 && (
        <div className="absolute right-5 top-4 z-20 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1.5 backdrop-blur-md ring-1 ring-white/15">
          {heroSlides.map((slide, idx) => (
            <button
              key={`dot-${slide.url}-${idx}`}
              type="button"
              aria-label={`Show spotlight ${idx + 1}`}
              onClick={() => setHeroIndex(idx)}
              className={`h-1.5 rounded-full transition-all ${
                idx === heroIndex
                  ? 'w-4 bg-white'
                  : 'w-1.5 bg-white/40 hover:bg-white/75'
              }`}
            />
          ))}
        </div>
      )}

      {/* Left & Right Hero Navigation Arrows */}
      {heroSlides.length > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goPrevHero();
            }}
            aria-label="Previous slide"
            title="Previous slide"
            className="absolute left-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white backdrop-blur-md transition-all hover:scale-105 hover:bg-black/80"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goNextHero();
            }}
            aria-label="Next slide"
            title="Next slide"
            className="absolute right-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white backdrop-blur-md transition-all hover:scale-105 hover:bg-black/80"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );

  const renderCategoryBar = (centered = false) => {
    const hasOverflow = catScrollState.left || catScrollState.right;
    return (
      <div
        className={`flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap ${
          centered && !hasOverflow ? 'justify-center' : ''
        }`}
      >
        <div
          className={`relative flex min-w-0 flex-1 items-center gap-1.5 ${
            centered && !hasOverflow ? 'max-w-full justify-center' : ''
          }`}
        >
          {catScrollState.left && (
            <button
              type="button"
              onClick={() => scrollCategoryBar(-220)}
              aria-label="Scroll categories left"
              title="Scroll categories left"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] shadow-md transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          )}

          <div
            ref={categoryBarRef}
            onScroll={syncCategoryScroll}
            onWheel={(e) => {
              const el = e.currentTarget;
              if (
                Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
                el.scrollWidth > el.clientWidth
              ) {
                e.preventDefault();
                el.scrollLeft += e.deltaY;
              }
            }}
            className={`no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto scroll-smooth py-0.5 ${
              centered && !hasOverflow ? 'justify-center' : ''
            }`}
          >
            {categories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-[12px] transition-all ${
                    active
                      ? 'bg-[var(--pill-active-bg)] font-semibold text-[var(--pill-active-text)] shadow-sm'
                      : 'bg-[var(--bg-control)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          {catScrollState.right && (
            <button
              type="button"
              onClick={() => scrollCategoryBar(220)}
              aria-label="Scroll categories right"
              title="Scroll categories right"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] shadow-md transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              void updateSettings({
                ...settings,
                unifiedHomeEnabled: !unifiedMode,
              })
            }
            title={
              unifiedMode
                ? 'Showing Unified Home (Cinemeta) — click for single provider'
                : 'Switch to Unified Home (Netflix/Stremio-style catalog)'
            }
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold transition-colors ${
              unifiedMode
                ? 'bg-[var(--accent-brand)] text-[#14171C]'
                : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-white'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{unifiedMode ? 'Unified' : 'Provider'}</span>
          </button>

          <button
            type="button"
            onClick={() => setSurpriseMeOpen(true)}
            title="Surprise Me — Pick a random movie or show"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
          >
            <Dices className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Surprise</span>
          </button>

          <button
            type="button"
            onClick={() => setFilterOpen(true)}
            title="Advanced Discovery Filter"
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold transition-colors ${
              activeFilterCount > 0
                ? 'bg-[var(--accent-brand)] text-[#14171C]'
                : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-white'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Filter</span>
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-[#14171C]/20 px-1.5 text-[10px] font-bold">
                {activeFilterCount}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={loading || refreshingManual}
            onClick={handleManualRefresh}
            title="Refresh home feed"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                loading || refreshingManual ? 'animate-spin text-[var(--accent-brand)]' : ''
              }`}
            />
          </button>
        </div>
      </div>
    );
  };

  const renderSectionItems = (section: HomePageSection) => {
    const filteredItems = filterAndSortItems(section.items, section.name);
    if (filteredItems.length === 0) {
      return (
        <p className="rounded-2xl bg-[var(--bg-sidebar)] px-4 py-6 text-center text-xs text-[var(--text-muted)]">
          No titles in this section match your active filters.
        </p>
      );
    }
    const forceGrid = uiLayout === 'dock' || selectedCategory !== 'All' || activeFilterCount > 0;
    const forceShelf = uiLayout === 'topbar' && selectedCategory === 'All' && activeFilterCount === 0;
    const useHorizontal = forceShelf || (!forceGrid && section.isHorizontal);

    if (useHorizontal) {
      return (
        <div className="no-scrollbar flex gap-4 overflow-x-auto pb-2">
          {filteredItems.map((item, idx) => (
            <MediaCard
              key={`${item.url}-${idx}`}
              item={item}
              compact
              onSelect={openItem}
            />
          ))}
        </div>
      );
    }

    return (
      <div className={`grid gap-4 ${gridColsClass}`}>
        {filteredItems.map((item, idx) => (
          <MediaCard
            key={`${item.url}-${idx}`}
            item={item}
            onSelect={openItem}
          />
        ))}
      </div>
    );
  };

  const renderRecommendedSection = () => {
    if (selectedCategory !== 'All' || recommendedItems.length === 0) return null;
    const useGrid = uiLayout === 'dock';

    return (
      <section className="space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent-brand)]" />
            <h2 className="text-base font-bold tracking-tight text-white">
              Recommended For You
            </h2>
          </div>
          <span className="text-xs text-[var(--text-secondary)]">
            {watchHistory.length > 0 || library.length > 0
              ? 'Based on your watch history & favorites'
              : `Top picks from ${activeProvider}`}
          </span>
        </div>

        {useGrid ? (
          <div className={`grid gap-4 ${gridColsClass}`}>
            {recommendedItems.map((item, idx) => (
              <MediaCard
                key={`rec-${item.url}-${idx}`}
                item={item}
                onSelect={openItem}
              />
            ))}
          </div>
        ) : (
          <div className="no-scrollbar flex gap-4 overflow-x-auto pb-2">
            {recommendedItems.map((item, idx) => (
              <MediaCard
                key={`rec-${item.url}-${idx}`}
                item={item}
                compact
                onSelect={openItem}
              />
            ))}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="h-full overflow-y-auto px-6 pt-2 pb-8 space-y-6">
      {/* Dock: Centered pill filter bar sits at the very top */}
      {uiLayout === 'dock' && renderCategoryBar(true)}

      {/* Hero Spotlight Area — Distinct per layout */}
      {currentHero && uiLayout === 'serivia' && (
        <section className="space-y-2.5">
          {heroSlides.length > 1 && (
            <div className="flex items-center justify-end gap-1.5 pr-2">
              {heroSlides.map((slide, idx) => (
                <button
                  key={`${slide.url}-${idx}`}
                  type="button"
                  aria-label={`Show spotlight ${idx + 1}`}
                  onClick={() => setHeroIndex(idx)}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === heroIndex
                      ? 'w-5 bg-[var(--accent-brand)]'
                      : 'w-1.5 bg-[var(--text-muted)]/40 hover:bg-[var(--text-secondary)]'
                  }`}
                />
              ))}
            </div>
          )}

          <div className="flex items-center gap-3.5">
            {renderOverlayHeroCard('h-[300px] sm:h-[330px] lg:h-[360px]')}

            {peekOne && (
              <div className="hidden w-[190px] shrink-0 items-center gap-3 md:flex lg:w-[250px]">
                <button
                  type="button"
                  onClick={() => setHeroIndex((heroIndex + 1) % heroSlides.length)}
                  title={`Next: ${peekOne.name}`}
                  className="keep-dark-overlay group relative h-[265px] w-[135px] shrink-0 overflow-hidden rounded-3xl bg-[var(--bg-card)] shadow-xl ring-1 ring-white/[0.08] transition-all duration-300 hover:scale-[1.02] hover:ring-white/25 lg:h-[310px] lg:w-[175px]"
                >
                  <ProxiedImage
                    src={peekOne.posterUrl}
                    referer={
                      peekOne.posterHeaders?.Referer ??
                      peekOne.posterHeaders?.referer
                    }
                    alt={peekOne.name}
                    className="h-full w-full object-cover opacity-80 transition-opacity group-hover:opacity-100"
                  />
                  {settings.showQualityBadges && (
                    <div className="pointer-events-none absolute top-2.5 left-2.5 z-10">
                      <QualityBadge
                        badge={resolveQualityBadge(
                          peekOne.quality,
                          peekOne.name,
                          peekOne.url,
                          peekOne.apiName,
                        )}
                        size="sm"
                      />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/20" />
                  <span className="absolute right-3 bottom-3 left-3 truncate text-left text-xs font-semibold text-white/90">
                    {peekOne.name}
                  </span>
                </button>

                {peekTwo && (
                  <button
                    type="button"
                    onClick={() =>
                      setHeroIndex((heroIndex + 2) % heroSlides.length)
                    }
                    title={`Preview: ${peekTwo.name}`}
                    className="keep-dark-overlay group relative h-[225px] min-w-[44px] flex-1 overflow-hidden rounded-3xl bg-[var(--bg-card)] opacity-65 shadow-lg ring-1 ring-white/[0.06] transition-all duration-300 hover:opacity-95 lg:h-[265px]"
                  >
                    <ProxiedImage
                      src={peekTwo.posterUrl}
                      referer={
                        peekTwo.posterHeaders?.Referer ??
                        peekTwo.posterHeaders?.referer
                      }
                      alt={peekTwo.name}
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/25" />
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {currentHero && uiLayout === 'topbar' && (
        <section>{renderOverlayHeroCard('h-[380px]', true)}</section>
      )}

      {currentHero && uiLayout === 'dock' && (
        <section
          onPointerDown={() => setHeroPressed(true)}
          className="grid grid-cols-1 overflow-hidden rounded-3xl border border-white/[0.08] bg-[var(--bg-sidebar)] shadow-xl md:grid-cols-12"
        >
          <div className="flex flex-col justify-between gap-5 p-6 md:col-span-5 lg:p-8">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-brand)]">
                  Spotlight
                </span>
                {heroSlides.length > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={goPrevHero}
                      aria-label="Previous slide"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={goNextHero}
                      aria-label="Next slide"
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <HeroMetaPills
                item={currentHero}
                showQualityBadges={settings.showQualityBadges}
                showRatings={settings.showRatings}
                surface="card"
              />
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() =>
                  openMediaDetails(
                    currentHero.apiName,
                    currentHero.url,
                    currentHero,
                  )
                }
                className="group block w-full text-left"
              >
                <h1 className="line-clamp-2 text-2xl font-bold tracking-tight text-white transition-colors group-hover:text-[var(--accent-brand)] lg:text-3xl">
                  {currentHero.name}
                </h1>
              </button>
              <p className="text-xs text-[var(--text-secondary)]">
                Source: {currentHero.apiName}
              </p>

              {heroSlides.length > 1 && (
                <div className="flex items-center gap-1.5 pt-2">
                  {heroSlides.map((slide, idx) => (
                    <button
                      key={`${slide.url}-${idx}`}
                      type="button"
                      aria-label={`Show spotlight ${idx + 1}`}
                      onClick={() => setHeroIndex(idx)}
                      className={`h-1.5 rounded-full transition-all ${
                        idx === heroIndex
                          ? 'w-5 bg-[var(--accent-brand)]'
                          : 'w-1.5 bg-[var(--bg-control-hover)] hover:bg-[var(--text-muted)]'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={heroBusy}
                onClick={() => handleHeroPlay(currentHero)}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-5 py-2.5 text-xs font-semibold text-[#14171C] shadow-md transition-colors hover:bg-[var(--accent-brand-hover)] disabled:opacity-60"
              >
                {heroBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
                Play Now
              </button>

              <button
                type="button"
                onClick={() =>
                  openMediaDetails(
                    currentHero.apiName,
                    currentHero.url,
                    currentHero,
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-[var(--bg-control-hover)]"
              >
                Details
                <ArrowRight className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => toggleLibraryBookmark(currentHero)}
                title={
                  isHeroBookmarked
                    ? 'Remove from Favorites'
                    : 'Save to Favorites'
                }
                className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${
                  isHeroBookmarked
                    ? 'bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]'
                    : 'bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-white'
                }`}
              >
                <Heart
                  className={`h-4 w-4 ${isHeroBookmarked ? 'fill-current' : ''}`}
                />
              </button>
            </div>
          </div>

          <div className="keep-dark-overlay relative min-h-[250px] md:col-span-7 md:min-h-[340px]">
            {heroSlides.map((slide, idx) => {
              if (idx !== heroIndex && idx !== prevHeroIndex) return null;
              const isActive = idx === heroIndex;
              const isSlideLandscape = Boolean(
                slide.posterUrl && heroLandscapeMap[slide.posterUrl],
              );
              return (
                <div
                  key={`dock-art-${slide.url}-${idx}`}
                  aria-hidden={!isActive}
                  className={`absolute inset-0 transition-opacity duration-500 ease-out ${
                    isActive
                      ? 'z-10 opacity-100 pointer-events-auto'
                      : 'z-0 opacity-0 pointer-events-none'
                  }`}
                >
                  <HeroEditorialArtwork
                    item={slide}
                    variant="dock-stage"
                    isLandscape={isSlideLandscape}
                    showQualityBadge={settings.showQualityBadges}
                    onDetectOrientation={handleHeroOrientation}
                    onSelect={() =>
                      openMediaDetails(slide.apiName, slide.url, slide)
                    }
                  />
                </div>
              );
            })}
            <div className="pointer-events-none absolute inset-y-0 left-0 z-20 hidden w-24 bg-gradient-to-r from-[var(--bg-sidebar)] to-transparent md:block" />
          </div>
        </section>
      )}

      {currentHero && uiLayout === 'bento' && (
        <div onPointerDown={() => setHeroPressed(true)}>
          <EdgeHeroSlide
            item={currentHero}
            meta={heroEnrichMap[currentHero.url] ?? null}
            showQualityBadges={settings.showQualityBadges}
            showRatings={settings.showRatings}
            heroBusy={heroBusy}
            isBookmarked={isHeroBookmarked}
            slideCount={heroSlides.length}
            slideIndex={heroIndex}
            allSlides={heroSlides}
            onPlay={() => handleHeroPlay(currentHero)}
            onDetails={() => openItem(currentHero)}
            onBookmark={() => toggleLibraryBookmark(currentHero)}
            onPrev={goPrevHero}
            onNext={goNextHero}
            onSelectIndex={setHeroIndex}
          />
        </div>
      )}

      {/* Clean borderless 16:9 Continue Watching shelf with sleek thin progress bar */}
      {watchHistory.length > 0 && selectedCategory === 'All' && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold tracking-tight text-white">
              <Clapperboard className="h-4 w-4 text-[var(--accent-brand)]" />
              Continue Watching
            </h2>
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className="text-xs text-[var(--text-secondary)] hover:text-white"
            >
              See all
            </button>
          </div>
          <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-1">
            {watchHistory.slice(0, 10).map((wp) => {
              const pct =
                wp.durationSecs > 0
                  ? Math.min(100, Math.max(2, Math.round((wp.positionSecs / wp.durationSecs) * 100)))
                  : 0;
              const tag =
                wp.season != null && wp.episode != null
                  ? `S${wp.season} E${wp.episode}`
                  : wp.durationSecs > 0
                  ? `${formatDuration(Math.max(0, wp.durationSecs - wp.positionSecs))} left`
                  : formatDuration(wp.positionSecs);
              return (
                <button
                  key={`cw-${wp.id}`}
                  type="button"
                  onClick={() => openResumeModal(wp)}
                  className="group relative w-[236px] shrink-0 overflow-hidden rounded-2xl bg-[var(--bg-card)] text-left transition-transform duration-200 hover:-translate-y-0.5"
                >
                  <div className="relative aspect-video w-full overflow-hidden">
                    <ProxiedImage
                      src={wp.posterUrl}
                      alt={wp.title}
                      className="h-full w-full object-cover opacity-90 transition-transform duration-300 group-hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-transparent" />
                    <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/25 text-white backdrop-blur-md">
                        <Play className="h-4 w-4 fill-current pl-0.5" />
                      </span>
                    </div>
                    <span className="absolute right-3 bottom-3 left-3 truncate text-xs font-semibold text-white">
                      {wp.title}
                    </span>
                    {/* Sleek thin progress bar directly overlaid on bottom edge */}
                    <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/20">
                      <div
                        className="h-full bg-[var(--accent-brand)] shadow-[0_0_8px_rgba(245,184,46,0.75)] transition-[width] duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-[var(--text-secondary)]">
                    <span>{tag}</span>
                    {pct > 0 && <span className="font-mono tabular-nums text-white/80">{pct}%</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Non-dock layouts show category pill bar below hero */}
      {uiLayout !== 'dock' && renderCategoryBar(false)}

      {/* Feed Content */}
      {loading ? (
        <div className="space-y-8" aria-busy="true" aria-label="Loading feed">
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <div className="skeleton-shimmer h-5 w-40 rounded-lg" />
              <div className="skeleton-shimmer h-3.5 w-16 rounded-md" />
            </div>
            <div className={`grid gap-4 ${gridColsClass}`}>
              {Array.from({ length: 12 }).map((_, idx) => (
                <div key={`feed-shimmer-${idx}`} className="space-y-2.5">
                  <div className="skeleton-shimmer aspect-[2/3] w-full rounded-2xl border border-white/[0.05]" />
                  <div className="skeleton-shimmer h-3.5 w-4/5 rounded-md" />
                  <div className="skeleton-shimmer h-2.5 w-1/2 rounded-md" />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-red-500/25 bg-red-500/10 p-5 text-sm text-red-200">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Failed to load {activeProvider}</p>
              <p className="mt-1 text-xs text-red-300/80">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => loadHomePage(activeProvider, 1, false)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-red-500/20 px-4 py-2 text-xs font-medium text-red-100 hover:bg-red-500/30"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        </div>
      ) : visibleSections.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-10 text-center text-sm text-[var(--text-secondary)]">
          No items returned by {activeProvider}. Try refreshing or switching providers.
        </div>
      ) : (
        <div
          className={
            uiLayout === 'bento'
              ? 'divide-y divide-[var(--border-hairline)] space-y-7'
              : 'space-y-8'
          }
        >
          {visibleSections.map((section, sectionIdx) => (
            <div
              key={section.name}
              className={
                uiLayout === 'bento'
                  ? 'space-y-7 pt-7 first:pt-0'
                  : 'space-y-8'
              }
            >
              <section className="space-y-3.5">
                {selectedCategory === 'All' && (
                  <div className="flex items-center justify-between">
                    <div className="flex items-baseline gap-2.5">
                      {uiLayout === 'bento' && (
                        <span className="font-mono text-[11px] font-semibold text-[var(--accent-brand)]">
                          {String(sectionIdx + 1).padStart(2, '0')}
                        </span>
                      )}
                      <h2 className="text-base font-bold tracking-tight text-white">
                        {section.name}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedCategory(section.name)}
                      className="text-xs font-medium text-[var(--text-secondary)] hover:text-white"
                    >
                      See all ({section.items.length})
                    </button>
                  </div>
                )}

                {renderSectionItems(section)}
              </section>

              {selectedCategory === 'All' && sectionIdx === 0 && (
                <div
                  className={
                    uiLayout === 'bento'
                      ? 'border-t border-[var(--border-hairline)] pt-7'
                      : ''
                  }
                >
                  {renderRecommendedSection()}
                </div>
              )}
            </div>
          ))}

          {hasNext && (
            <div className="flex justify-center pt-4 pb-4">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => loadHomePage(activeProvider, page + 1, true)}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-6 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[var(--bg-control-hover)] disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                Load More
              </button>
            </div>
          )}
        </div>
      )}

      <HomeFilterModal
        open={filterOpen}
        value={homeFilter}
        onChange={setHomeFilter}
        onClose={() => setFilterOpen(false)}
      />
    </div>
  );
}
