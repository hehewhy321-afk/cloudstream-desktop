import { useCallback, useEffect, useState } from 'react';
import { Dices, Info, Loader2, Play, Star, X } from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type { SearchItem } from '../types/cloudstream';
import { ProxiedImage } from './ProxiedImage';
import { QualityBadge } from './QualityBadge';
import { resolveQualityBadge } from '../utils/qualityBadge';

export function SurpriseMeModal() {
  const {
    surpriseMeOpen,
    setSurpriseMeOpen,
    activeProvider,
    library,
    settings,
    isKidsMode,
    openMediaDetails,
    openUnifiedItem,
  } = useApp();

  const [pool, setPool] = useState<SearchItem[]>([]);
  const [pick, setPick] = useState<SearchItem | null>(null);
  const [loading, setLoading] = useState(false);

  const pickRandom = useCallback((items: SearchItem[], current?: SearchItem | null) => {
    if (items.length === 0) return null;
    if (items.length === 1) return items[0];
    const candidates = items.filter((it) => it.url !== current?.url);
    return candidates[Math.floor(Math.random() * candidates.length)] ?? items[0];
  }, []);

  useEffect(() => {
    if (!surpriseMeOpen) return;
    let cancelled = false;
    setLoading(true);

    const loadPool = async () => {
      const gathered: SearchItem[] = library.map((l) => ({
        name: l.name,
        url: l.url,
        apiName: l.apiName,
        tvType: l.tvType ?? 'Movie',
        posterUrl: l.posterUrl,
      }));
      try {
        const unified = await api.getUnifiedHomeCatalog(isKidsMode);
        for (const s of unified.sections) {
          gathered.push(...s.items);
        }
      } catch {
        // ignore
      }
      if (gathered.length < 6 && activeProvider) {
        try {
          const home = await api.getHomePage(activeProvider, 1);
          for (const s of home.sections) {
            gathered.push(...s.items);
          }
        } catch {
          // ignore
        }
      }
      if (cancelled) return;
      const dedup = new Map<string, SearchItem>();
      for (const it of gathered) {
        if (!dedup.has(it.url)) dedup.set(it.url, it);
      }
      const list = Array.from(dedup.values());
      setPool(list);
      setPick(pickRandom(list, null));
      setLoading(false);
    };
    void loadPool();
    return () => {
      cancelled = true;
    };
  }, [activeProvider, isKidsMode, library, pickRandom, surpriseMeOpen]);

  if (!surpriseMeOpen) return null;

  const badge =
    pick && settings.showQualityBadges
      ? resolveQualityBadge(pick.quality, pick.name)
      : null;

  const handleOpen = () => {
    if (!pick) return;
    setSurpriseMeOpen(false);
    if (pick.apiName === '__unified__') {
      void openUnifiedItem(pick);
    } else {
      openMediaDetails(pick.apiName, pick.url, pick);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => setSurpriseMeOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-3xl border border-white/15 bg-[#12161F] text-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2">
            <Dices className="h-4 w-4 text-[var(--accent-brand)]" />
            <h2 className="text-sm font-bold">Surprise Me</h2>
          </div>
          <button
            type="button"
            onClick={() => setSurpriseMeOpen(false)}
            className="rounded-full p-1 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-slate-400">
              <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-brand)]" />
              <span className="text-xs">Rolling the dice...</span>
            </div>
          ) : !pick ? (
            <p className="py-12 text-center text-xs text-slate-400">
              No titles found yet — install an extension or add favorites first.
            </p>
          ) : (
            <div className="flex flex-col items-center text-center">
              <div className="relative mb-4 aspect-[2/3] w-44 overflow-hidden rounded-2xl bg-black/40 shadow-2xl ring-1 ring-white/15">
                <ProxiedImage
                  src={pick.posterUrl}
                  alt={pick.name}
                  className="h-full w-full object-cover"
                />
                <div className="absolute top-2.5 left-2.5">
                  <QualityBadge badge={badge} size="sm" />
                </div>
              </div>
              <h3 className="text-lg font-bold text-white">{pick.name}</h3>
              <p className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                <span>{pick.tvType}</span>
                {pick.year && <span>• {pick.year}</span>}
                {pick.rating && pick.rating > 0 && (
                  <span className="inline-flex items-center gap-1 text-amber-300">
                    • <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                    {pick.rating.toFixed(1)}
                  </span>
                )}
              </p>
              <div className="mt-5 flex w-full gap-2">
                <button
                  type="button"
                  onClick={() => setPick(pickRandom(pool, pick))}
                  className="inline-flex items-center justify-center gap-1.5 rounded-full bg-white/10 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-white/15"
                >
                  <Dices className="h-4 w-4" />
                  Re-roll
                </button>
                <button
                  type="button"
                  onClick={handleOpen}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-2.5 text-xs font-semibold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)]"
                >
                  <Play className="h-4 w-4 fill-current" />
                  Open &amp; Watch
                </button>
                <button
                  type="button"
                  onClick={handleOpen}
                  title="Details"
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-slate-200 hover:bg-white/15"
                >
                  <Info className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
