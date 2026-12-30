import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BarChart3,
  CheckCircle2,
  Clock,
  Flame,
  Share2,
  SunMoon,
  Users,
  X,
} from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import { computeWatchStats, formatHoursMins } from '../utils/watchStats';
import { ProxiedImage } from './ProxiedImage';

const CARD_THEMES = [
  { bg: '#a8c7fa', fg: '#0c234d', blob: '#2c4a86' },
  { bg: '#ffd2e4', fg: '#4a0d27', blob: '#8e2d57' },
  { bg: '#c7f0b8', fg: '#16380d', blob: '#356b26' },
  { bg: '#ffe3a3', fg: '#462b00', blob: '#916310' },
];

export function WatchStatsModal() {
  const {
    statsOpen,
    setStatsOpen,
    watchHistory,
    library,
    activeProfile,
    openMediaDetails,
    notify,
  } = useApp();
  const [cardIdx, setCardIdx] = useState(0);
  const [topGenres, setTopGenres] = useState<Array<{ label: string; count: number }>>([]);
  const [topActors, setTopActors] = useState<Array<{ name: string; count: number; imageUrl?: string | null }>>([]);

  const stats = useMemo(
    () => computeWatchStats(watchHistory, library),
    [watchHistory, library],
  );

  // Lazily enrich top 6 most-watched titles for Top Genres & Favorite Actors
  useEffect(() => {
    if (!statsOpen || stats.mostWatched.length === 0) return;
    let cancelled = false;
    const sample = stats.mostWatched.slice(0, 6);
    Promise.allSettled(
      sample.map((item) =>
        api.enrichMediaMetadata({
          title: item.title,
          tvType: item.isSeries ? 'TvSeries' : 'Movie',
        }),
      ),
    ).then((results) => {
      if (cancelled) return;
      const gCounts = new Map<string, number>();
      const aCounts = new Map<string, { name: string; count: number; imageUrl?: string | null }>();
      for (const res of results) {
        if (res.status !== 'fulfilled') continue;
        for (const g of res.value.genres || []) {
          gCounts.set(g, (gCounts.get(g) ?? 0) + 1);
        }
        for (const a of (res.value.actors || []).slice(0, 8)) {
          const prev = aCounts.get(a.name);
          if (prev) prev.count += 1;
          else aCounts.set(a.name, { name: a.name, count: 1, imageUrl: a.imageUrl });
        }
      }
      setTopGenres(
        [...gCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([label, count]) => ({ label, count })),
      );
      setTopActors(
        [...aCounts.values()]
          .sort((a, b) => b.count - a.count)
          .slice(0, 6),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [statsOpen, stats.mostWatched]);

  if (!statsOpen) return null;

  const topItem = stats.mostWatched[0] ?? null;
  const recapCards = [
    {
      kicker: "You've watched",
      big: formatHoursMins(stats.totalSeconds),
      sub:
        stats.moviesEquivalent > 0
          ? `~${stats.moviesEquivalent} movies back to back`
          : 'Start watching to build your stats',
    },
    ...(topItem
      ? [
          {
            kicker: '#1 Most watched',
            big: topItem.title,
            sub: `${formatHoursMins(topItem.totalSeconds)}${
              topItem.isSeries && topItem.episodesCount > 0
                ? ` · ${topItem.episodesCount} eps`
                : ''
            }`,
          },
        ]
      : []),
    {
      kicker: 'This week',
      big: formatHoursMins(stats.weeklySeconds),
      sub:
        stats.streakDays > 0
          ? `${stats.streakDays}-day watch streak going strong`
          : 'Watch something today to start a streak',
    },
    {
      kicker: 'So far',
      big: `${stats.episodesWatched} eps · ${stats.moviesWatched} films`,
      sub: `${stats.savedCount} saved · ${stats.completedCount} completed`,
    },
  ];

  const activeCard = recapCards[cardIdx % recapCards.length];
  const activeTheme = CARD_THEMES[cardIdx % CARD_THEMES.length];

  const handleSaveRecapCard = async () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1080;
      canvas.height = 1350;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = activeTheme.bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      ctx.fillStyle = activeTheme.blob;
      ctx.beginPath();
      ctx.arc(920, 180, 290, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = activeTheme.fg;
      ctx.font = '700 54px sans-serif';
      ctx.fillText(activeCard.kicker, 96, 600);
      ctx.font = '900 96px sans-serif';
      ctx.fillText(activeCard.big.slice(0, 22), 96, 740);
      ctx.font = '600 40px sans-serif';
      ctx.fillText(activeCard.sub.slice(0, 46), 96, 840);
      ctx.font = '800 46px sans-serif';
      ctx.fillText('CloudStream Desktop', 540, 1220);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      );
      if (blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'cloudstream-watch-stats.png';
        a.click();
        URL.revokeObjectURL(url);
        notify('Saved watch stats recap card', 'success');
      }
    } catch {
      notify('Could not export recap card', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[72] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={() => setStatsOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#12161F] text-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--accent-brand)]/15 text-[var(--accent-brand)]">
              <BarChart3 className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold">
                Watch Stats &amp; Insights
                {activeProfile ? ` · ${activeProfile.name}` : ''}
              </h2>
              <p className="text-[11px] text-slate-400">
                100% local SQLite analytics — no account or tracker required.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatsOpen(false)}
            className="rounded-full p-2 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Hero Stat Tiles */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
              <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Clock className="h-3.5 w-3.5 text-sky-400" />
                Total Watched
              </p>
              <p className="mt-1.5 text-xl font-extrabold text-white">
                {formatHoursMins(stats.totalSeconds)}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-400">
                ~{stats.moviesEquivalent} movies · {stats.avgDailyMinutes}m/active day
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
              <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Flame className="h-3.5 w-3.5 text-amber-400" />
                Binge Streak
              </p>
              <p className="mt-1.5 text-xl font-extrabold text-white">
                {stats.streakDays} {stats.streakDays === 1 ? 'day' : 'days'}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-400">
                Best streak: {stats.longestStreakDays} days
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
              <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                Completion Rate
              </p>
              <p className="mt-1.5 text-xl font-extrabold text-white">
                {stats.completionRatePct}%
              </p>
              <p className="mt-0.5 text-[10px] text-slate-400">
                {stats.episodesWatched} eps · {stats.moviesWatched} films
              </p>
            </div>

            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
              <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <SunMoon className="h-3.5 w-3.5 text-purple-400" />
                Peak Time
              </p>
              <p className="mt-1.5 text-xl font-extrabold text-white">
                {stats.peakTimeOfDay}
              </p>
              <p className="mt-0.5 text-[10px] text-slate-400">
                {stats.savedCount} saved · {stats.completedCount} completed
              </p>
            </div>
          </div>

          {/* 7-Day Activity + Shareable Recap Card */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4 lg:col-span-7">
              <h3 className="mb-4 text-xs font-bold uppercase tracking-wider text-slate-400">
                Last 7 Days Activity ({formatHoursMins(stats.weeklySeconds)})
              </h3>
              <div className="flex h-36 items-end justify-between gap-2">
                {stats.weeklyBars.map((bar) => (
                  <div key={bar.dateKey} className="flex flex-1 flex-col items-center gap-1.5">
                    <span className="font-mono text-[10px] text-slate-400">
                      {bar.minutes > 0 ? `${bar.minutes}m` : ''}
                    </span>
                    <div className="relative flex h-24 w-full items-end overflow-hidden rounded-lg bg-white/[0.05]">
                      <div
                        style={{ height: `${Math.max(bar.minutes > 0 ? 12 : 0, bar.pct)}%` }}
                        className="w-full rounded-t-lg bg-[var(--accent-brand)] transition-all duration-300"
                      />
                    </div>
                    <span className="text-[10px] font-semibold text-slate-300">
                      {bar.dayLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Shareable Recap Card */}
            <div
              style={{ backgroundColor: activeTheme.bg, color: activeTheme.fg }}
              className="flex flex-col justify-between rounded-2xl p-5 shadow-xl lg:col-span-5"
            >
              <div>
                <p className="text-xs font-bold opacity-80">{activeCard.kicker}</p>
                <p className="mt-1 line-clamp-2 text-2xl font-black tracking-tight">
                  {activeCard.big}
                </p>
                <p className="mt-1 text-xs font-semibold opacity-80">{activeCard.sub}</p>
              </div>
              <div className="mt-4 flex items-center justify-between gap-2">
                <div className="flex gap-1.5">
                  {recapCards.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setCardIdx(idx)}
                      aria-label={`Recap card ${idx + 1}`}
                      className={`h-2 rounded-full transition-all ${
                        idx === cardIdx % recapCards.length ? 'w-5 bg-current' : 'w-2 bg-current/35'
                      }`}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveRecapCard()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-black/20 px-3 py-1.5 text-[11px] font-bold backdrop-blur-sm hover:bg-black/30"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Save Card
                </button>
              </div>
            </div>
          </div>

          {/* Top Genres & Favorite Actors */}
          {(topGenres.length > 0 || topActors.length > 0) && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {topGenres.length > 0 && (
                <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
                  <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
                    Top Genres
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {topGenres.map((g) => (
                      <span
                        key={g.label}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)]/15 px-3 py-1 text-xs font-semibold text-[var(--accent-brand)]"
                      >
                        {g.label}
                        <span className="rounded-full bg-black/30 px-1.5 text-[10px] text-white">
                          {g.count}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {topActors.length > 0 && (
                <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4">
                  <h3 className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                    <Users className="h-3.5 w-3.5" />
                    Favorite Actors
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {topActors.map((a) => (
                      <span
                        key={a.name}
                        className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.07] py-1 pr-3 pl-1 text-xs text-slate-200"
                      >
                        {a.imageUrl ? (
                          <img
                            src={a.imageUrl}
                            alt=""
                            className="h-5 w-5 rounded-full object-cover"
                          />
                        ) : (
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/10 text-[10px]">
                            {a.name[0]}
                          </span>
                        )}
                        {a.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Milestones */}
          <div className="space-y-2.5">
            <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
              <Award className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
              Milestones &amp; Badges
            </h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {stats.milestones.map((m) => (
                <div
                  key={m.id}
                  className={`flex items-center gap-3 rounded-2xl border p-3 ${
                    m.unlocked
                      ? 'border-[var(--accent-brand)]/35 bg-[var(--accent-brand)]/10'
                      : 'border-white/[0.05] bg-white/[0.02] opacity-50'
                  }`}
                >
                  <span className="text-2xl">{m.emoji}</span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">{m.title}</p>
                    <p className="truncate text-[10px] text-slate-400">{m.subtitle}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Most Watched */}
          {stats.mostWatched.length > 0 && (
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Most Watched
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {stats.mostWatched.slice(0, 8).map((item, idx) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setStatsOpen(false);
                      openMediaDetails(item.apiName, item.mediaUrl);
                    }}
                    className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-2.5 text-left transition-colors hover:bg-white/[0.07]"
                  >
                    <span className="w-5 text-center font-mono text-xs font-bold text-slate-500">
                      #{idx + 1}
                    </span>
                    <div className="h-12 w-9 shrink-0 overflow-hidden rounded-lg bg-black/40">
                      <ProxiedImage
                        src={item.posterUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-white">{item.title}</p>
                      <p className="text-[10px] text-slate-400">
                        {formatHoursMins(item.totalSeconds)}
                        {item.isSeries && item.episodesCount > 0
                          ? ` · ${item.episodesCount} eps`
                          : ''}
                      </p>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          style={{ width: `${item.pct}%` }}
                          className="h-full rounded-full bg-[var(--accent-brand)]"
                        />
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
