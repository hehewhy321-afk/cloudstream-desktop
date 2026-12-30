import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Dices,
  Download,
  FolderOpen,
  Globe,
  Heart,
  Home,
  LayoutGrid,
  Play,
  Puzzle,
  Search,
  Settings,
  SunMoon,
  UserCircle2,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { UiLayout } from '../types/cloudstream';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: typeof Search;
  keywords?: string;
  action: () => void;
}

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    providers,
    activeProvider,
    setActiveProvider,
    library,
    watchHistory,
    collections,
    settings,
    updateSettings,
    setActiveTab,
    openMediaDetails,
    openResumeModal,
    triggerGlobalSearch,
    cycleThemeMode,
    setUiLayout,
    setSurpriseMeOpen,
    setProfileModalOpen,
    setCalendarOpen,
    setStatsOpen,
  } = useApp();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      } else if (e.key === 'Escape' && commandPaletteOpen) {
        e.preventDefault();
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [commandPaletteOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const close = () => setCommandPaletteOpen(false);
    const list: PaletteItem[] = [];

    if (query.trim()) {
      list.push({
        id: 'search-global',
        group: 'Search',
        label: `Search "${query.trim()}" across all providers`,
        subtitle: 'Open global search',
        icon: Search,
        action: () => {
          close();
          triggerGlobalSearch(query.trim());
        },
      });
    }

    // Quick actions
    list.push(
      {
        id: 'act-surprise',
        group: 'Quick Actions',
        label: 'Surprise Me — Pick something to watch',
        subtitle: 'Random pick from catalog & favorites',
        icon: Dices,
        keywords: 'random dice movie show',
        action: () => {
          close();
          setSurpriseMeOpen(true);
        },
      },
      {
        id: 'act-calendar',
        group: 'Quick Actions',
        label: 'Airing Calendar & New Episodes',
        subtitle: 'Weekly TV & anime schedule from your library',
        icon: Calendar,
        keywords: 'calendar schedule upcoming airing episodes',
        action: () => {
          close();
          setCalendarOpen(true);
        },
      },
      {
        id: 'act-stats',
        group: 'Quick Actions',
        label: 'Watch Stats & Activity Insights',
        subtitle: 'Hours watched, binge streaks, genres & recap card',
        icon: BarChart3,
        keywords: 'stats analytics insights wrapped streaks genres actors',
        action: () => {
          close();
          setStatsOpen(true);
        },
      },
      {
        id: 'act-unified',
        group: 'Quick Actions',
        label: settings.unifiedHomeEnabled
          ? 'Switch Home to Single Provider Feed'
          : 'Switch Home to Unified Home (Cinemeta)',
        subtitle: 'Cross-provider discovery mode',
        icon: Globe,
        keywords: 'unified home cinemeta stremio',
        action: () => {
          close();
          void updateSettings({
            ...settings,
            unifiedHomeEnabled: !settings.unifiedHomeEnabled,
          });
          setActiveTab('home');
        },
      },
      {
        id: 'act-profiles',
        group: 'Quick Actions',
        label: 'Switch Profile / Kids Mode',
        subtitle: 'Manage family profiles & PIN locks',
        icon: UserCircle2,
        keywords: 'profile user kids account',
        action: () => {
          close();
          setProfileModalOpen(true);
        },
      },
      {
        id: 'act-theme',
        group: 'Quick Actions',
        label: 'Cycle Theme (System / Light / Dark)',
        icon: SunMoon,
        keywords: 'theme dark light system',
        action: () => {
          close();
          cycleThemeMode();
        },
      },
    );

    const layouts: Array<{ id: UiLayout; label: string }> = [
      { id: 'bento', label: 'Editorial Bento' },
      { id: 'serivia', label: 'Classic Cinema' },
      { id: 'topbar', label: 'Streamline Top-Nav' },
      { id: 'dock', label: 'Floating Dock' },
    ];
    for (const l of layouts) {
      list.push({
        id: `layout-${l.id}`,
        group: 'Layouts',
        label: `Layout: ${l.label}`,
        icon: LayoutGrid,
        keywords: `layout ui design ${l.id}`,
        action: () => {
          close();
          setUiLayout(l.id);
        },
      });
    }

    // Navigation
    list.push(
      { id: 'nav-home', group: 'Navigate', label: 'Home', icon: Home, action: () => { close(); setActiveTab('home'); } },
      { id: 'nav-lib', group: 'Navigate', label: 'Favorites & Collections', icon: Heart, action: () => { close(); setActiveTab('library'); } },
      { id: 'nav-party', group: 'Navigate', label: 'Watch Together', icon: Users, action: () => { close(); setActiveTab('watch_together'); } },
      { id: 'nav-ext', group: 'Navigate', label: 'Extensions & Repositories', icon: Puzzle, action: () => { close(); setActiveTab('extensions'); } },
      { id: 'nav-dl', group: 'Navigate', label: 'Downloads', icon: Download, action: () => { close(); setActiveTab('downloads'); } },
      { id: 'nav-set', group: 'Navigate', label: 'Settings', icon: Settings, action: () => { close(); setActiveTab('settings'); } },
    );

    // Continue watching
    for (const wp of watchHistory.slice(0, 8)) {
      list.push({
        id: `hist-${wp.id}`,
        group: 'Continue Watching',
        label: wp.title,
        subtitle: wp.episodeName ?? wp.apiName,
        icon: Play,
        action: () => {
          close();
          openResumeModal(wp);
        },
      });
    }

    // Library
    for (const lib of library.slice(0, 12)) {
      list.push({
        id: `lib-${lib.id}`,
        group: 'Favorites',
        label: lib.name,
        subtitle: lib.apiName,
        icon: Heart,
        action: () => {
          close();
          openMediaDetails(lib.apiName, lib.url, {
            name: lib.name,
            url: lib.url,
            apiName: lib.apiName,
            tvType: lib.tvType ?? 'Movie',
            posterUrl: lib.posterUrl,
          });
        },
      });
    }

    // Collections
    for (const col of collections) {
      list.push({
        id: `col-${col.id}`,
        group: 'Collections',
        label: `${col.emoji} ${col.name}`,
        subtitle: `${col.items.length} titles`,
        icon: FolderOpen,
        action: () => {
          close();
          setActiveTab('library');
        },
      });
    }

    // Providers
    for (const p of providers) {
      list.push({
        id: `prov-${p.name}`,
        group: 'Providers',
        label: p.name,
        subtitle: p.name === activeProvider ? 'Active provider' : p.lang.toUpperCase(),
        icon: Globe,
        action: () => {
          close();
          setActiveProvider(p.name);
          setActiveTab('home');
        },
      });
    }

    return list;
  }, [
    activeProvider,
    collections,
    cycleThemeMode,
    library,
    openMediaDetails,
    openResumeModal,
    providers,
    query,
    setActiveProvider,
    setActiveTab,
    setCommandPaletteOpen,
    setProfileModalOpen,
    setSurpriseMeOpen,
    setUiLayout,
    settings,
    triggerGlobalSearch,
    updateSettings,
    watchHistory,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 28);
    return items
      .filter((it) => {
        const hay = `${it.label} ${it.subtitle ?? ''} ${it.group} ${it.keywords ?? ''}`.toLowerCase();
        return q.split(/\s+/).every((part) => hay.includes(part));
      })
      .slice(0, 32);
  }, [items, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!commandPaletteOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      filtered[selectedIndex]?.action();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-sm"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl overflow-hidden rounded-3xl border border-white/15 bg-[#12161F]/98 text-white shadow-[0_30px_90px_rgba(0,0,0,0.85)]"
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
          <Search className="h-4 w-4 text-[var(--accent-brand)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search movies, providers, collections, actions..."
            className="flex-1 bg-transparent text-sm text-white placeholder-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="rounded-full p-1 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-400">
              No matching commands or titles.
            </p>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === selectedIndex;
              const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
              return (
                <div key={item.id}>
                  {item.group !== prevGroup && (
                    <p className="px-3 pt-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {item.group}
                    </p>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={item.action}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs transition-colors ${
                      active
                        ? 'bg-[var(--accent-brand)]/20 text-white'
                        : 'text-slate-300 hover:bg-white/[0.06]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-[var(--accent-brand)]' : 'text-slate-400'
                      }`}
                    />
                    <span className="flex-1 truncate font-medium">{item.label}</span>
                    {item.subtitle && (
                      <span className="shrink-0 text-[10px] text-slate-400">
                        {item.subtitle}
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/10 px-4 py-2 text-[10px] text-slate-500">
          <span>↑↓ Navigate • Enter Select • Esc Close</span>
          <span className="font-mono">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
