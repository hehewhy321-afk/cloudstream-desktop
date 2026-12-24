import { useMemo, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  FolderPlus,
  Heart,
  History,
  Play,
  Trash2,
  Upload,
} from 'lucide-react';
import * as api from '../api/tauri';
import { MediaCard } from '../components/MediaCard';
import { ProxiedImage } from '../components/ProxiedImage';
import { useApp } from '../context/AppContext';
import type { CustomCollection, LibraryStatus, SearchItem } from '../types/cloudstream';
import {
  extractErrorMessage,
  formatDuration,
  formatRelativeTime,
  LIBRARY_STATUS_LABELS,
} from '../utils/format';

type LibraryTab = 'all' | LibraryStatus | 'collections' | 'history';

const TABS: Array<{ id: LibraryTab; label: string }> = [
  { id: 'favorite', label: 'Favorites' },
  { id: 'collections', label: 'Collections' },
  { id: 'all', label: 'All Saved' },
  { id: 'watching', label: 'Watching' },
  { id: 'plan_to_watch', label: 'Plan to Watch' },
  { id: 'completed', label: 'Completed' },
  { id: 'on_hold', label: 'On Hold' },
  { id: 'dropped', label: 'Dropped' },
  { id: 'history', label: 'Watch History' },
];

const COL_EMOJIS = ['🚀', '🌙', '🍿', '🔥', '🎭', '💫', '🧠', '🎧'];

export function LibraryPage() {
  const {
    library,
    watchHistory,
    refreshWatchHistory,
    collections,
    refreshCollections,
    removeItemFromCollection,
    activeProfile,
    openMediaDetails,
    notify,
  } = useApp();

  const [tab, setTab] = useState<LibraryTab>('favorite');
  const [clearing, setClearing] = useState(false);
  const [creatingCol, setCreatingCol] = useState(false);
  const [colName, setColName] = useState('');
  const [colDesc, setColDesc] = useState('');
  const [colEmoji, setColEmoji] = useState(COL_EMOJIS[0]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [showImport, setShowImport] = useState(false);

  const filteredLibrary = useMemo(() => {
    if (tab === 'history' || tab === 'collections') return [];
    if (tab === 'all') return library;
    return library.filter((item) => item.status === tab);
  }, [library, tab]);

  const handleClearHistory = async () => {
    setClearing(true);
    try {
      await api.clearWatchHistory();
      await refreshWatchHistory();
      notify('Watch history cleared', 'info');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setClearing(false);
    }
  };

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = colName.trim();
    if (!trimmed) return;
    const now = Math.floor(Date.now() / 1000);
    const col: CustomCollection = {
      id: `col-${Date.now()}`,
      profileId: activeProfile?.id || 'default',
      name: trimmed,
      description: colDesc.trim() || null,
      emoji: colEmoji,
      items: [],
      createdAt: now,
      updatedAt: now,
    };
    try {
      await api.saveCollection(col);
      await refreshCollections();
      setColName('');
      setColDesc('');
      setCreatingCol(false);
      notify(`Created collection "${trimmed}"`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleDeleteCollection = async (col: CustomCollection) => {
    try {
      await api.deleteCollection(col.id);
      await refreshCollections();
      notify(`Deleted "${col.name}"`, 'info');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleShareCollection = async (col: CustomCollection) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(col, null, 2));
      setCopiedId(col.id);
      window.setTimeout(() => setCopiedId(null), 1800);
      notify(`Copied "${col.name}" JSON to clipboard`, 'success');
    } catch {
      notify('Could not copy to clipboard', 'error');
    }
  };

  const handleImportCollection = async () => {
    try {
      const parsed = JSON.parse(importText) as Partial<CustomCollection>;
      if (!parsed.name || !Array.isArray(parsed.items)) {
        throw new Error('Invalid collection JSON');
      }
      const now = Math.floor(Date.now() / 1000);
      await api.saveCollection({
        id: `col-${Date.now()}`,
        profileId: activeProfile?.id || 'default',
        name: parsed.name,
        description: parsed.description ?? null,
        emoji: parsed.emoji || '🍿',
        items: parsed.items,
        createdAt: now,
        updatedAt: now,
      });
      await refreshCollections();
      setImportText('');
      setShowImport(false);
      notify(`Imported collection "${parsed.name}"`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header & Tabs */}
      <div className="border-b border-white/[0.06] bg-[var(--bg-stage)] px-6 py-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold text-white">
              {tab === 'favorite' && (
                <Heart className="h-5 w-5 fill-[#EF4444] text-[#EF4444]" />
              )}
              Favorites, Collections &amp; Library
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              {library.length} saved titles · {collections.length} collections · {watchHistory.length} history entries
            </p>
          </div>

          {tab === 'collections' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowImport((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)]"
              >
                <Upload className="h-3.5 w-3.5" />
                Import JSON
              </button>
              <button
                type="button"
                onClick={() => setCreatingCol((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-2 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                New Collection
              </button>
            </div>
          )}

          {tab === 'history' && watchHistory.length > 0 && (
            <button
              type="button"
              disabled={clearing}
              onClick={handleClearHistory}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear History
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs transition-colors ${
                tab === t.id
                  ? 'bg-[var(--pill-active-bg)] font-semibold text-[var(--pill-active-text)]'
                  : 'bg-[var(--bg-control)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-white'
              }`}
            >
              {t.id === 'favorite' && <Heart className="h-3.5 w-3.5" />}
              {t.id === 'collections' && <FolderPlus className="h-3.5 w-3.5" />}
              {t.id === 'history' && <History className="h-3.5 w-3.5" />}
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        {tab === 'collections' ? (
          <div className="space-y-6">
            {creatingCol && (
              <form
                onSubmit={handleCreateCollection}
                className="rounded-2xl border border-white/10 bg-[var(--bg-sidebar)] p-4 space-y-3"
              >
                <div className="flex flex-wrap gap-2">
                  {COL_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setColEmoji(em)}
                      className={`h-8 w-8 rounded-lg text-base ${
                        colEmoji === em
                          ? 'bg-[var(--accent-brand)]/25 ring-1 ring-[var(--accent-brand)]'
                          : 'bg-white/[0.05]'
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={colName}
                    onChange={(e) => setColName(e.target.value)}
                    placeholder="Collection name (e.g. Weekend Sci-Fi)"
                    className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white focus:border-[var(--accent-brand)] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={colDesc}
                    onChange={(e) => setColDesc(e.target.value)}
                    placeholder="Optional mood note or description"
                    className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white focus:border-[var(--accent-brand)] focus:outline-none"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCreatingCol(false)}
                    className="rounded-full bg-white/10 px-3.5 py-1.5 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C]"
                  >
                    Save Collection
                  </button>
                </div>
              </form>
            )}

            {showImport && (
              <div className="rounded-2xl border border-white/10 bg-[var(--bg-sidebar)] p-4 space-y-2.5">
                <textarea
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  rows={4}
                  placeholder="Paste shared collection JSON here..."
                  className="w-full rounded-xl border border-white/10 bg-black/30 p-3 font-mono text-[11px] text-white focus:border-[var(--accent-brand)] focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowImport(false)}
                    className="rounded-full bg-white/10 px-3.5 py-1.5 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportCollection()}
                    className="rounded-full bg-[var(--accent-brand)] px-4 py-1.5 text-xs font-semibold text-[#14171C]"
                  >
                    Import
                  </button>
                </div>
              </div>
            )}

            {collections.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center text-slate-500">
                <FolderPlus className="mb-3 h-10 w-10 opacity-30" />
                <p className="text-sm font-medium text-slate-300">No collections yet</p>
                <p className="mt-1 text-xs">
                  Create custom playlists like &ldquo;Weekend Sci-Fi&rdquo; or &ldquo;Cozy Anime&rdquo;.
                </p>
              </div>
            ) : (
              collections.map((col) => (
                <section
                  key={col.id}
                  className="rounded-2xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="flex items-center gap-2 text-base font-bold text-white">
                        <span>{col.emoji}</span>
                        {col.name}
                        <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-slate-400">
                          {col.items.length}
                        </span>
                      </h2>
                      {col.description && (
                        <p className="mt-0.5 text-xs text-slate-400">{col.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleShareCollection(col)}
                        className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-3 py-1.5 text-[11px] text-slate-200 hover:bg-white/[0.12]"
                      >
                        {copiedId === col.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Share JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCollection(col)}
                        className="rounded-full bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                        title="Delete collection"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {col.items.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Empty collection — hover any poster or open a movie page to add titles here.
                    </p>
                  ) : (
                    <div className="no-scrollbar flex gap-4 overflow-x-auto pb-1">
                      {col.items.map((entry) => {
                        const cardItem: SearchItem = {
                          name: entry.name,
                          url: entry.url,
                          apiName: entry.apiName,
                          tvType: entry.tvType ?? 'Movie',
                          posterUrl: entry.posterUrl,
                          year: entry.year,
                          quality: entry.quality,
                        };
                        return (
                          <div key={`${col.id}-${entry.apiName}-${entry.url}`} className="relative shrink-0">
                            <MediaCard
                              item={cardItem}
                              compact
                              onSelect={() => openMediaDetails(entry.apiName, entry.url, cardItem)}
                            />
                            <button
                              type="button"
                              onClick={() =>
                                void removeItemFromCollection(col.id, entry.apiName, entry.url)
                              }
                              title="Remove from collection"
                              className="absolute bottom-14 right-2 z-20 rounded-full bg-black/75 p-1 text-rose-300 hover:bg-rose-600 hover:text-white"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              ))
            )}
          </div>
        ) : tab === 'history' ? (
          watchHistory.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-center text-slate-500">
              <History className="mb-3 h-10 w-10 opacity-30" />
              <p className="text-sm font-medium text-slate-300">No watch history yet</p>
              <p className="mt-1 text-xs">Your playback progress will appear here automatically.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {watchHistory.map((wp) => {
                const pct =
                  wp.durationSecs > 0
                    ? Math.min(100, Math.max(2, (wp.positionSecs / wp.durationSecs) * 100))
                    : 0;
                return (
                  <button
                    key={wp.id}
                    type="button"
                    onClick={() => openMediaDetails(wp.apiName, wp.mediaUrl)}
                    className="group flex items-center gap-3.5 rounded-2xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-3 text-left transition-colors hover:border-white/20"
                  >
                    <div className="relative h-20 w-14 shrink-0 overflow-hidden rounded-xl bg-[var(--bg-control)]">
                      <ProxiedImage
                        src={wp.posterUrl}
                        alt={wp.title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-white group-hover:text-blue-300">
                        {wp.title}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-400">
                        {wp.episodeName ?? wp.apiName}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          {formatDuration(wp.positionSecs)}
                          {wp.durationSecs > 0 ? ` / ${formatDuration(wp.durationSecs)}` : ''}
                        </span>
                        <span>{formatRelativeTime(wp.updatedAt)}</span>
                      </div>
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full bg-[var(--accent-brand)]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                    <Play className="h-4 w-4 shrink-0 text-[var(--text-secondary)] group-hover:text-[var(--accent-brand)]" />
                  </button>
                );
              })}
            </div>
          )
        ) : filteredLibrary.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 text-center text-slate-500">
            {tab === 'favorite' ? (
              <Heart className="mb-3 h-10 w-10 opacity-30" />
            ) : (
              <Bookmark className="mb-3 h-10 w-10 opacity-30" />
            )}
            <p className="text-sm font-medium text-[var(--text-secondary)]">
              No titles in {tab === 'all' ? 'your library' : LIBRARY_STATUS_LABELS[tab]}
            </p>
            <p className="mt-1 text-xs">
              {tab === 'favorite'
                ? 'Click the heart icon on any movie, series, or anime to favorite it.'
                : 'Open any movie or series and choose a bookmark status to track it here.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {filteredLibrary.map((item) => {
              const cardItem: SearchItem = {
                name: item.name,
                url: item.url,
                apiName: item.apiName,
                tvType: item.tvType,
                posterUrl: item.posterUrl,
                dubStatus: LIBRARY_STATUS_LABELS[item.status],
              };
              return (
                <MediaCard
                  key={item.id}
                  item={cardItem}
                  showProviderBadge
                  onSelect={() => openMediaDetails(item.apiName, item.url, cardItem)}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
