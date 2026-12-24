import { RotateCcw, SlidersHorizontal, Sparkles, X } from 'lucide-react';

export interface HomeFilterState {
  contentType: string;
  genres: string[];
  qualities: string[];
  hideCam: boolean;
  audio: string;
  minYear: number | null;
  maxYear: number | null;
  minRating: number | null;
  sortBy: 'default' | 'rating_desc' | 'year_desc' | 'year_asc' | 'quality_desc' | 'title_asc';
}

export const DEFAULT_HOME_FILTER: HomeFilterState = {
  contentType: 'all',
  genres: [],
  qualities: [],
  hideCam: false,
  audio: 'all',
  minYear: null,
  maxYear: null,
  minRating: null,
  sortBy: 'default',
};

export function countActiveHomeFilters(f: HomeFilterState): number {
  let n = 0;
  if (f.contentType !== 'all') n += 1;
  n += f.genres.length;
  n += f.qualities.length;
  if (f.hideCam) n += 1;
  if (f.audio !== 'all') n += 1;
  if (f.minYear !== null) n += 1;
  if (f.maxYear !== null) n += 1;
  if (f.minRating !== null) n += 1;
  if (f.sortBy !== 'default') n += 1;
  return n;
}

const CONTENT_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'movie', label: 'Movies' },
  { id: 'series', label: 'TV Series' },
  { id: 'anime', label: 'Anime' },
  { id: 'cartoon', label: 'Cartoons' },
  { id: 'asian', label: 'Asian Drama' },
];

const GENRES = [
  'Action',
  'Sci-Fi',
  'Thriller',
  'Horror',
  'Comedy',
  'Drama',
  'Romance',
  'Mystery',
  'Crime',
  'Fantasy',
  'Adventure',
  'Animation',
  'Documentary',
  'Family',
  'War',
  'History',
];

const QUALITY_TIERS = [
  { id: '4k', label: '4K / UHD' },
  { id: 'bluray', label: 'BluRay' },
  { id: '1080p', label: '1080p' },
  { id: 'web', label: 'WEB-DL / WEB' },
  { id: 'hd', label: 'HD / 720p' },
  { id: 'sd', label: 'SD / DVD' },
];

const AUDIO_OPTIONS = [
  { id: 'all', label: 'Any' },
  { id: 'dual', label: 'Dual Audio' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'english', label: 'English' },
  { id: 'dub', label: 'Dubbed' },
  { id: 'sub', label: 'Subbed' },
  { id: 'japanese', label: 'Japanese' },
  { id: 'korean', label: 'Korean' },
  { id: 'spanish', label: 'Spanish' },
];

const RATING_OPTIONS = [
  { val: null, label: 'Any' },
  { val: 6.0, label: '6.0+' },
  { val: 7.0, label: '7.0+' },
  { val: 7.5, label: '7.5+' },
  { val: 8.0, label: '8.0+' },
  { val: 8.5, label: '8.5+' },
];

const DECADE_PRESETS: Array<{ label: string; min: number | null; max: number | null }> = [
  { label: 'Any', min: null, max: null },
  { label: '2020s', min: 2020, max: null },
  { label: '2010s', min: 2010, max: 2019 },
  { label: '2000s', min: 2000, max: 2009 },
  { label: '90s & Older', min: null, max: 1999 },
];

interface HomeFilterModalProps {
  open: boolean;
  value: HomeFilterState;
  onChange: (next: HomeFilterState) => void;
  onClose: () => void;
}

export function HomeFilterModal({
  open,
  value,
  onChange,
  onClose,
}: HomeFilterModalProps) {
  if (!open) return null;

  const toggleItem = (list: string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  const activeCount = countActiveHomeFilters(value);

  const applyPreset = (patch: Partial<HomeFilterState>) => {
    onChange({ ...DEFAULT_HOME_FILTER, ...patch });
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#12161F] text-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="h-4 w-4 text-[var(--accent-brand)]" />
            <h2 className="text-base font-bold">Advanced Discovery Filter</h2>
            {activeCount > 0 && (
              <span className="rounded-full bg-[var(--accent-brand)] px-2 py-0.5 text-[10px] font-bold text-[#14171C]">
                {activeCount} active
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {activeCount > 0 && (
              <button
                type="button"
                onClick={() => onChange(DEFAULT_HOME_FILTER)}
                className="inline-flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-[11px] text-slate-200 hover:bg-white/20"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-xs">
          {/* Quick Niche Presets */}
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <Sparkles className="h-3 w-3 text-[var(--accent-brand)]" />
              Quick Presets
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  applyPreset({ qualities: ['4k'], minRating: 7.5, hideCam: true, sortBy: 'rating_desc' })
                }
                className="rounded-full border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 font-semibold text-amber-300 hover:bg-amber-400/20"
              >
                4K Gems (7.5+)
              </button>
              <button
                type="button"
                onClick={() =>
                  applyPreset({ qualities: ['1080p', 'bluray', 'web', '4k'], hideCam: true })
                }
                className="rounded-full border border-emerald-400/35 bg-emerald-400/10 px-3 py-1.5 font-semibold text-emerald-300 hover:bg-emerald-400/20"
              >
                No Cam / HD Only
              </button>
              <button
                type="button"
                onClick={() =>
                  applyPreset({ minYear: 2023, minRating: 6.5, sortBy: 'year_desc' })
                }
                className="rounded-full border border-sky-400/35 bg-sky-400/10 px-3 py-1.5 font-semibold text-sky-300 hover:bg-sky-400/20"
              >
                Recent Hits (2023+)
              </button>
              <button
                type="button"
                onClick={() =>
                  applyPreset({ maxYear: 2015, minRating: 7.5, sortBy: 'rating_desc' })
                }
                className="rounded-full border border-purple-400/35 bg-purple-400/10 px-3 py-1.5 font-semibold text-purple-300 hover:bg-purple-400/20"
              >
                Hidden Classics (&le;2015)
              </button>
            </div>
          </div>

          {/* Content Type */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Content Type
            </p>
            <div className="flex flex-wrap gap-1.5">
              {CONTENT_TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onChange({ ...value, contentType: t.id })}
                  className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${
                    value.contentType === t.id
                      ? 'bg-[var(--accent-brand)] font-semibold text-[#14171C]'
                      : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Genres */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Genres (multi-select)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {GENRES.map((g) => {
                const active = value.genres.includes(g);
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() =>
                      onChange({ ...value, genres: toggleItem(value.genres, g) })
                    }
                    className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
                      active
                        ? 'bg-white font-semibold text-[#14171C]'
                        : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                    }`}
                  >
                    {g}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quality Tier & Hide CAM */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Quality Tier
              </p>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-rose-300">
                <input
                  type="checkbox"
                  checked={value.hideCam}
                  onChange={(e) => onChange({ ...value, hideCam: e.target.checked })}
                  className="h-3.5 w-3.5 accent-rose-500"
                />
                Hide CAM / HDTS / TS
              </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUALITY_TIERS.map((q) => {
                const active = value.qualities.includes(q.id);
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() =>
                      onChange({ ...value, qualities: toggleItem(value.qualities, q.id) })
                    }
                    className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
                      active
                        ? 'bg-emerald-400 font-semibold text-[#061810]'
                        : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                    }`}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Audio / Language / Dub */}
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Audio / Language / Dub
            </p>
            <div className="flex flex-wrap gap-1.5">
              {AUDIO_OPTIONS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onChange({ ...value, audio: a.id })}
                  className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
                    value.audio === a.id
                      ? 'bg-sky-400 font-semibold text-[#071822]'
                      : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                  }`}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>

          {/* Release Year & Rating */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Release Year
              </p>
              <div className="flex flex-wrap gap-1">
                {DECADE_PRESETS.map((d) => {
                  const active = value.minYear === d.min && value.maxYear === d.max;
                  return (
                    <button
                      key={d.label}
                      type="button"
                      onClick={() =>
                        onChange({ ...value, minYear: d.min, maxYear: d.max })
                      }
                      className={`rounded-full px-2.5 py-1 text-[11px] ${
                        active
                          ? 'bg-[var(--accent-brand)] font-semibold text-[#14171C]'
                          : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="number"
                  placeholder="Min (e.g. 2015)"
                  value={value.minYear ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      minYear: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-white focus:border-[var(--accent-brand)] focus:outline-none"
                />
                <span className="text-slate-500">–</span>
                <input
                  type="number"
                  placeholder="Max (e.g. 2025)"
                  value={value.maxYear ?? ''}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      maxYear: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-white focus:border-[var(--accent-brand)] focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Minimum Rating
              </p>
              <div className="flex flex-wrap gap-1.5">
                {RATING_OPTIONS.map((r) => (
                  <button
                    key={r.label}
                    type="button"
                    onClick={() => onChange({ ...value, minRating: r.val })}
                    className={`rounded-full px-3 py-1.5 font-medium ${
                      value.minRating === r.val
                        ? 'bg-amber-400 font-semibold text-[#14171C]'
                        : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <div className="pt-2">
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Sort By
                </p>
                <select
                  value={value.sortBy}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      sortBy: e.target.value as HomeFilterState['sortBy'],
                    })
                  }
                  className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-white focus:border-[var(--accent-brand)] focus:outline-none"
                >
                  <option value="default">Default Order</option>
                  <option value="rating_desc">Highest Rated</option>
                  <option value="year_desc">Newest First</option>
                  <option value="year_asc">Oldest First</option>
                  <option value="quality_desc">Highest Quality</option>
                  <option value="title_asc">Title A–Z</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-white/10 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[var(--accent-brand)] px-6 py-2 text-xs font-bold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
          >
            Apply Filters
          </button>
        </div>
      </div>
    </div>
  );
}
