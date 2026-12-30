import type { LibraryItem, WatchProgress } from '../types/cloudstream';

export interface WatchBreakdownEntry {
  label: string;
  seconds: number;
  pct: number;
}

export interface MostWatchedItem {
  key: string;
  apiName: string;
  mediaUrl: string;
  title: string;
  posterUrl?: string | null;
  totalSeconds: number;
  episodesCount: number;
  isSeries: boolean;
  pct: number;
}

export interface DailyWatchBar {
  dayLabel: string;
  dateKey: string;
  minutes: number;
  pct: number;
}

export interface WatchMilestone {
  id: string;
  emoji: string;
  title: string;
  subtitle: string;
  unlocked: boolean;
}

export interface WatchStatsSummary {
  totalSeconds: number;
  weeklySeconds: number;
  moviesEquivalent: number;
  completedCount: number;
  savedCount: number;
  streakDays: number;
  longestStreakDays: number;
  activeDays: number;
  avgDailyMinutes: number;
  completionRatePct: number;
  episodesWatched: number;
  moviesWatched: number;
  peakTimeOfDay: 'Morning' | 'Afternoon' | 'Evening' | 'Late Night';
  topTitle: string | null;
  mostWatched: MostWatchedItem[];
  weeklyBars: DailyWatchBar[];
  typeBreakdown: WatchBreakdownEntry[];
  providerBreakdown: WatchBreakdownEntry[];
  milestones: WatchMilestone[];
}

export function formatHoursMins(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours > 0 && mins > 0) return `${hours} h ${mins} min`;
  if (hours > 0) return `${hours} h`;
  if (mins > 0) return `${mins} min`;
  return '0 min';
}

function dayKeyFromEpoch(epochSecs: number): string {
  const d = new Date(epochSecs * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function normalizeCategory(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('anime')) return 'Anime';
  if (lower.includes('asian') || lower.includes('drama')) return 'Asian Drama';
  if (lower.includes('cartoon') || lower.includes('anim')) return 'Animation';
  if (lower.includes('tv') || lower.includes('series')) return 'TV Series';
  return 'Movies';
}

function computeStreaks(dayKeys: Set<string>, nowEpochSecs: number): {
  streakDays: number;
  longestStreakDays: number;
} {
  if (dayKeys.size === 0) return { streakDays: 0, longestStreakDays: 0 };

  let streakDays = 0;
  const todayKey = dayKeyFromEpoch(nowEpochSecs);
  const yesterdayKey = dayKeyFromEpoch(nowEpochSecs - 86_400);
  let cursor = dayKeys.has(todayKey)
    ? nowEpochSecs
    : dayKeys.has(yesterdayKey)
    ? nowEpochSecs - 86_400
    : -1;
  if (cursor >= 0) {
    while (dayKeys.has(dayKeyFromEpoch(cursor))) {
      streakDays += 1;
      cursor -= 86_400;
    }
  }

  const sorted = [...dayKeys].sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = Date.parse(`${sorted[i - 1]}T00:00:00Z`);
    const cur = Date.parse(`${sorted[i]}T00:00:00Z`);
    if (Math.round((cur - prev) / 86_400_000) === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }
  return { streakDays, longestStreakDays: Math.max(longest, streakDays) };
}

/**
 * Computes local Watch Stats, streaks, breakdowns, and milestones from SQLite data.
 * Aligned with the OpenStream Android Watch Stats engine.
 */
export function computeWatchStats(
  watchHistory: WatchProgress[],
  library: LibraryItem[],
  nowEpochSecs = Math.floor(Date.now() / 1000),
): WatchStatsSummary {
  const weekCutoff = nowEpochSecs - 7 * 86_400;
  let totalSeconds = 0;
  let weeklySeconds = 0;
  let finishedRows = 0;
  let rowsWithDuration = 0;
  let episodesWatched = 0;
  let moviesWatched = 0;

  const daySeconds = new Map<string, number>();
  const dayKeys = new Set<string>();
  const libTypeMap = new Map<string, string>();
  for (const l of library) {
    libTypeMap.set(`${l.apiName}::${l.url}`, l.tvType || 'Movie');
  }
  const typeTotals = new Map<string, number>();
  const providerTotals = new Map<string, number>();
  const titleAgg = new Map<
    string,
    {
      apiName: string;
      mediaUrl: string;
      title: string;
      posterUrl?: string | null;
      totalSeconds: number;
      episodes: Set<string>;
      isSeries: boolean;
      updatedAt: number;
    }
  >();
  const timeBuckets: Record<'Morning' | 'Afternoon' | 'Evening' | 'Late Night', number> = {
    Morning: 0,
    Afternoon: 0,
    Evening: 0,
    'Late Night': 0,
  };

  for (const wp of watchHistory) {
    const pos = Number.isFinite(wp.positionSecs) && wp.positionSecs > 0 ? wp.positionSecs : 0;
    const dur = Number.isFinite(wp.durationSecs) && wp.durationSecs > 0 ? wp.durationSecs : 0;
    const isFinished = dur > 0 && pos / dur >= 0.85;
    const effectiveSecs = isFinished ? Math.max(pos, dur) : pos;

    totalSeconds += effectiveSecs;
    if (dur > 0) {
      rowsWithDuration += 1;
      if (isFinished) finishedRows += 1;
    }

    const isSeries = wp.season != null || wp.episode != null;
    if (isSeries) episodesWatched += 1;
    else if (effectiveSecs > 60) moviesWatched += 1;

    if (wp.updatedAt >= weekCutoff) weeklySeconds += effectiveSecs;

    if (wp.updatedAt > 0) {
      const dk = dayKeyFromEpoch(wp.updatedAt);
      dayKeys.add(dk);
      daySeconds.set(dk, (daySeconds.get(dk) ?? 0) + effectiveSecs);

      const hour = new Date(wp.updatedAt * 1000).getHours();
      if (hour >= 5 && hour < 12) timeBuckets.Morning += effectiveSecs;
      else if (hour >= 12 && hour < 17) timeBuckets.Afternoon += effectiveSecs;
      else if (hour >= 17 && hour < 22) timeBuckets.Evening += effectiveSecs;
      else timeBuckets['Late Night'] += effectiveSecs;
    }

    const rawType = libTypeMap.get(`${wp.apiName}::${wp.mediaUrl}`) || (isSeries ? 'TvSeries' : 'Movie');
    const category = normalizeCategory(rawType);
    typeTotals.set(category, (typeTotals.get(category) ?? 0) + effectiveSecs);

    if (wp.apiName) {
      providerTotals.set(wp.apiName, (providerTotals.get(wp.apiName) ?? 0) + effectiveSecs);
    }

    if (wp.title) {
      const normKey = wp.title.trim().toLowerCase();
      const prev = titleAgg.get(normKey);
      if (prev) {
        prev.totalSeconds += effectiveSecs;
        if (isSeries) prev.episodes.add(wp.episodeData || `${wp.season}:${wp.episode}`);
        if (wp.updatedAt >= prev.updatedAt) {
          prev.updatedAt = wp.updatedAt;
          if (wp.posterUrl) prev.posterUrl = wp.posterUrl;
        }
      } else {
        titleAgg.set(normKey, {
          apiName: wp.apiName,
          mediaUrl: wp.mediaUrl,
          title: wp.title,
          posterUrl: wp.posterUrl,
          totalSeconds: effectiveSecs,
          episodes: isSeries ? new Set([wp.episodeData || `${wp.season}:${wp.episode}`]) : new Set(),
          isSeries,
          updatedAt: wp.updatedAt,
        });
      }
    }
  }

  const mostWatchedRaw = [...titleAgg.entries()]
    .map(([key, v]) => ({
      key,
      apiName: v.apiName,
      mediaUrl: v.mediaUrl,
      title: v.title,
      posterUrl: v.posterUrl,
      totalSeconds: v.totalSeconds,
      episodesCount: v.episodes.size,
      isSeries: v.isSeries,
    }))
    .sort((a, b) => b.totalSeconds - a.totalSeconds)
    .slice(0, 12);

  const maxTitleSecs = Math.max(1, mostWatchedRaw[0]?.totalSeconds ?? 1);
  const mostWatched: MostWatchedItem[] = mostWatchedRaw.map((item) => ({
    ...item,
    pct: Math.round((item.totalSeconds / maxTitleSecs) * 100),
  }));

  const weeklyBarsRaw: Array<{ dayLabel: string; dateKey: string; minutes: number }> = [];
  for (let i = 6; i >= 0; i -= 1) {
    const ts = nowEpochSecs - i * 86_400;
    const d = new Date(ts * 1000);
    const dk = dayKeyFromEpoch(ts);
    weeklyBarsRaw.push({
      dayLabel: WEEKDAY_LABELS[d.getDay()],
      dateKey: dk,
      minutes: Math.round((daySeconds.get(dk) ?? 0) / 60),
    });
  }
  const maxWeekMins = Math.max(1, ...weeklyBarsRaw.map((b) => b.minutes));
  const weeklyBars: DailyWatchBar[] = weeklyBarsRaw.map((b) => ({
    ...b,
    pct: Math.round((b.minutes / maxWeekMins) * 100),
  }));

  const toBreakdown = (map: Map<string, number>): WatchBreakdownEntry[] => {
    const maxVal = Math.max(1, ...map.values());
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([label, seconds]) => ({
        label,
        seconds,
        pct: Math.round((seconds / maxVal) * 100),
      }));
  };

  let peakTimeOfDay: WatchStatsSummary['peakTimeOfDay'] = 'Evening';
  let peakSecs = -1;
  (Object.entries(timeBuckets) as Array<[WatchStatsSummary['peakTimeOfDay'], number]>).forEach(
    ([label, secs]) => {
      if (secs > peakSecs) {
        peakSecs = secs;
        peakTimeOfDay = label;
      }
    },
  );

  const { streakDays, longestStreakDays } = computeStreaks(dayKeys, nowEpochSecs);
  const activeDays = dayKeys.size;
  const avgDailyMinutes = activeDays > 0 ? Math.round(totalSeconds / 60 / activeDays) : 0;
  const completionRatePct =
    rowsWithDuration > 0 ? Math.round((finishedRows / rowsWithDuration) * 100) : 0;
  const completedCount = library.filter((l) => l.status === 'completed').length;
  const totalHours = totalSeconds / 3600;

  const milestones: WatchMilestone[] = [
    {
      id: 'first-play',
      emoji: '🎬',
      title: 'Opening Night',
      subtitle: 'Watch your first title',
      unlocked: watchHistory.length >= 1,
    },
    {
      id: 'binge-10',
      emoji: '🍿',
      title: 'Binge Starter',
      subtitle: 'Watch 10+ episodes or films',
      unlocked: episodesWatched + moviesWatched >= 10,
    },
    {
      id: 'hours-10',
      emoji: '⏱️',
      title: '10-Hour Club',
      subtitle: 'Reach 10 hours watched',
      unlocked: totalHours >= 10,
    },
    {
      id: 'hours-50',
      emoji: '🏆',
      title: 'Cinema Enthusiast',
      subtitle: 'Reach 50 hours watched',
      unlocked: totalHours >= 50,
    },
    {
      id: 'streak-3',
      emoji: '🔥',
      title: 'Hot Streak',
      subtitle: '3+ consecutive days',
      unlocked: longestStreakDays >= 3,
    },
    {
      id: 'collector-10',
      emoji: '💎',
      title: 'Curator',
      subtitle: 'Save 10+ favorites',
      unlocked: library.length >= 10,
    },
  ];

  return {
    totalSeconds,
    weeklySeconds,
    moviesEquivalent: Math.max(0, Math.round(totalSeconds / (115 * 60))),
    completedCount,
    savedCount: library.length,
    streakDays,
    longestStreakDays,
    activeDays,
    avgDailyMinutes,
    completionRatePct,
    episodesWatched,
    moviesWatched,
    peakTimeOfDay,
    topTitle: mostWatched[0]?.title ?? null,
    mostWatched,
    weeklyBars,
    typeBreakdown: toBreakdown(typeTotals),
    providerBreakdown: toBreakdown(providerTotals),
    milestones,
  };
}
