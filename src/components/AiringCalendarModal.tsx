import { useEffect, useMemo, useState } from 'react';
import { Bell, BellRing, Calendar, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type { AiringCalendarItem } from '../types/cloudstream';
import { ProxiedImage } from './ProxiedImage';

const REMINDERS_KEY = 'cs_airing_reminders_v1';

function readReminders(): Set<string> {
  try {
    const raw = localStorage.getItem(REMINDERS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeReminders(set: Set<string>): void {
  try {
    localStorage.setItem(REMINDERS_KEY, JSON.stringify([...set]));
  } catch {
    // ignore storage errors
  }
}

export function AiringCalendarModal() {
  const { calendarOpen, setCalendarOpen, openMediaDetails, setNewEpisodesCount, notify } = useApp();
  const [items, setItems] = useState<AiringCalendarItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | 'new' | 'week' | 'reminded'>('all');
  const [reminders, setReminders] = useState<Set<string>>(() => readReminders());

  const loadCalendar = async () => {
    setLoading(true);
    try {
      const list = await api.getAiringCalendar();
      setItems(list);
      setNewEpisodesCount(list.filter((i) => i.isNewRecent).length);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!calendarOpen) return;
    void loadCalendar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarOpen]);

  const toggleReminder = (item: AiringCalendarItem) => {
    const key = `${item.apiName}::${item.mediaUrl}`;
    setReminders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
        notify(`Removed reminder for ${item.title}`, 'info');
      } else {
        next.add(key);
        notify(`Reminder set for ${item.title}`, 'success');
      }
      writeReminders(next);
      return next;
    });
  };

  const groups = useMemo(() => {
    const filtered = items.filter((it) => {
      const key = `${it.apiName}::${it.mediaUrl}`;
      if (filter === 'new') return it.isNewRecent || it.daysUntil === 0;
      if (filter === 'week') return it.daysUntil != null && it.daysUntil <= 7;
      if (filter === 'reminded') return reminders.has(key);
      return true;
    });

    const buckets: Array<{ title: string; items: AiringCalendarItem[] }> = [
      { title: 'New & Airing Today', items: [] },
      { title: 'Tomorrow', items: [] },
      { title: 'This Week', items: [] },
      { title: 'Coming Soon', items: [] },
      { title: 'Date TBA', items: [] },
    ];

    for (const it of filtered) {
      if (it.isNewRecent || it.daysUntil === 0) buckets[0].items.push(it);
      else if (it.daysUntil === 1) buckets[1].items.push(it);
      else if (it.daysUntil != null && it.daysUntil <= 7) buckets[2].items.push(it);
      else if (it.daysUntil != null) buckets[3].items.push(it);
      else buckets[4].items.push(it);
    }

    return buckets.filter((b) => b.items.length > 0);
  }, [items, filter, reminders]);

  if (!calendarOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[72] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={() => setCalendarOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#12161F] text-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[var(--accent-brand)]/15 text-[var(--accent-brand)]">
              <Calendar className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold">Airing Calendar &amp; New Episodes</h2>
              <p className="text-[11px] text-slate-400">
                Tracks ongoing shows &amp; anime in your Favorites and Watching list (no login needed).
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadCalendar()}
              disabled={loading}
              title="Refresh schedule"
              className="rounded-full p-2 text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setCalendarOpen(false)}
              className="rounded-full p-2 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Filter pills */}
        <div className="flex items-center gap-1.5 border-b border-white/5 px-6 py-3">
          {(
            [
              ['all', 'All Upcoming'],
              ['new', 'New / Today'],
              ['week', 'This Week'],
              ['reminded', 'Reminders'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                filter === id
                  ? 'bg-[var(--accent-brand)] text-[#14171C]'
                  : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-400">
              <Loader2 className="mb-2.5 h-7 w-7 animate-spin text-[var(--accent-brand)]" />
              <span className="text-xs">Checking TVMaze &amp; AniList schedules...</span>
            </div>
          ) : groups.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <Calendar className="mb-3 h-10 w-10 text-slate-600" />
              <p className="text-sm font-bold text-white">No upcoming episodes found</p>
              <p className="mt-1 max-w-xs text-xs text-slate-400">
                Save ongoing TV shows or seasonal anime to your Favorites or start watching them to track air dates here.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <section key={group.title} className="space-y-2.5">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--accent-brand)]">
                    {group.title === 'New & Airing Today' && <Sparkles className="h-3.5 w-3.5" />}
                    {group.title}
                  </h3>
                  <div className="space-y-2">
                    {group.items.map((rel) => {
                      const key = `${rel.apiName}::${rel.mediaUrl}`;
                      const reminded = reminders.has(key);
                      const epLabel =
                        rel.season != null && rel.episode != null
                          ? `S${rel.season} · E${rel.episode}`
                          : rel.episode != null
                          ? `Ep ${rel.episode}`
                          : 'Next episode';
                      return (
                        <div
                          key={key}
                          className="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-2.5 transition-colors hover:bg-white/[0.06]"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCalendarOpen(false);
                              openMediaDetails(rel.apiName, rel.mediaUrl);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            <div className="h-16 w-12 shrink-0 overflow-hidden rounded-xl bg-black/40">
                              <ProxiedImage
                                src={rel.posterUrl}
                                alt={rel.title}
                                className="h-full w-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <p className="truncate text-sm font-bold text-white">{rel.title}</p>
                                {rel.isNewRecent && (
                                  <span className="shrink-0 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                    NEW
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-xs text-slate-300">
                                {epLabel}
                                {rel.nextEpisodeName ? ` · ${rel.nextEpisodeName}` : ''}
                              </p>
                              <p className="mt-0.5 text-[11px] font-semibold text-[var(--accent-brand)]">
                                {rel.airDate
                                  ? rel.daysUntil === 0
                                    ? rel.isNewRecent
                                      ? `Aired recently (${rel.airDate})`
                                      : 'Airs today'
                                    : rel.daysUntil === 1
                                    ? 'Tomorrow'
                                    : rel.daysUntil != null && rel.daysUntil > 1
                                    ? `${rel.airDate} · in ${rel.daysUntil}d`
                                    : rel.airDate
                                  : 'Air date TBA'}
                                {rel.network ? ` · ${rel.network}` : ''}
                              </p>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleReminder(rel)}
                            title={reminded ? 'Remove reminder' : 'Set reminder'}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                              reminded
                                ? 'bg-[var(--accent-brand)] text-[#14171C]'
                                : 'bg-white/[0.07] text-slate-300 hover:bg-white/[0.15]'
                            }`}
                          >
                            {reminded ? (
                              <BellRing className="h-4 w-4" />
                            ) : (
                              <Bell className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
