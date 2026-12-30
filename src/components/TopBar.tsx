import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  Download,
  Heart,
  HelpCircle,
  Home,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Search,
  Settings,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useWatchTogether } from '../context/WatchTogetherContext';
import type { NavTab } from '../types/cloudstream';
import { ProviderStatusChip } from './ProviderStatusChip';

const TOP_NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'library', label: 'Favorites', icon: Heart },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'watch_together', label: 'Party', icon: Users },
  { id: 'extensions', label: 'Extensions', icon: Puzzle },
  { id: 'downloads', label: 'Downloads', icon: Download },
  { id: 'guide', label: 'Guide', icon: BookOpen },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function TopBar() {
  const {
    activeTab,
    selectedMedia,
    providers,
    activeProvider,
    setActiveProvider,
    uiLayout,
    sidebarMode,
    cycleSidebarMode,
    setActiveTab,
    canGoBack,
    goBack,
    closeMediaDetails,
    globalSearchQuery,
    triggerGlobalSearch,
    setCommandPaletteOpen,
    activeProfile,
    setProfileModalOpen,
    setCalendarOpen,
    newEpisodesCount,
    setStatsOpen,
    providerHealth,
  } = useApp();
  const { connected: partyConnected } = useWatchTogether();

  const [draft, setDraft] = useState(globalSearchQuery);
  const [providerMenuOpen, setProviderMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(globalSearchQuery);
  }, [globalSearchQuery]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProviderMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (dropdownRef.current && !dropdownRef.current.contains(target)) {
        setProviderMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    triggerGlobalSearch(draft.trim());
  };

  const isTopNavMode = uiLayout === 'topbar' || uiLayout === 'bento';
  const showBackButton = canGoBack && !selectedMedia && activeTab !== 'home';
  const activeProvObj = providers.find((p) => p.name === activeProvider);

  return (
    <header className="flex h-[70px] shrink-0 items-center justify-between gap-3 bg-[var(--bg-stage)] px-6">
      {/* Left: Brand (top-nav modes) or Sidebar Toggle (serivia) + Back + Provider Pill */}
      <div className="flex shrink-0 items-center gap-2">
        {isTopNavMode ? (
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            title="CloudStream Desktop"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--accent-brand)] transition-transform hover:scale-105"
          >
            <svg viewBox="0 0 28 24" className="h-5 w-5" fill="currentColor">
              <rect x="2" y="2" width="11" height="20" rx="3.2" />
              <circle cx="5.2" cy="6.2" r="1.1" fill="#14171C" />
              <circle cx="5.2" cy="12" r="1.1" fill="#14171C" />
              <circle cx="5.2" cy="17.8" r="1.1" fill="#14171C" />
              <circle cx="9.8" cy="6.2" r="1.1" fill="#14171C" />
              <circle cx="9.8" cy="17.8" r="1.1" fill="#14171C" />
              <rect x="15" y="4.5" width="11" height="15" rx="3" opacity="0.92" />
              <polygon points="18.8,9.2 23.2,12 18.8,14.8" fill="#14171C" />
            </svg>
          </button>
        ) : uiLayout === 'serivia' ? (
          <button
            type="button"
            onClick={cycleSidebarMode}
            title={
              sidebarMode === 'expanded'
                ? 'Shrink sidebar'
                : sidebarMode === 'compact'
                ? 'Hide sidebar'
                : 'Show sidebar'
            }
            aria-label="Toggle sidebar size"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
          >
            {sidebarMode === 'expanded' ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : sidebarMode === 'compact' ? (
              <PanelLeft className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
        ) : null}

        {showBackButton && (
          <button
            type="button"
            onClick={goBack}
            title="Back (Alt+Left)"
            aria-label="Go back"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        )}

        <div ref={dropdownRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setProviderMenuOpen((o) => !o)}
            aria-label="Active Provider"
            className="flex h-10 items-center gap-2.5 rounded-full bg-[var(--bg-control)] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[var(--bg-control-hover)]"
          >
            <span
              className={`truncate ${
                isTopNavMode ? 'max-w-[110px] xl:max-w-[140px]' : 'max-w-[160px]'
              }`}
            >
              {activeProvObj
                ? activeProvObj.name
                : providers.length === 0
                ? 'No providers'
                : 'Select provider'}
            </span>
            {activeProvObj?.lang && !isTopNavMode && (
              <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--text-secondary)]">
                {activeProvObj.lang}
              </span>
            )}
            <ChevronDown
              className={`h-3.5 w-3.5 text-[var(--text-secondary)] transition-transform ${
                providerMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {providerMenuOpen && (
            <div className="absolute left-0 top-12 z-40 max-h-80 w-64 overflow-y-auto rounded-2xl border border-white/10 bg-[var(--bg-control)] p-1.5 shadow-2xl backdrop-blur-md">
              {providers.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setProviderMenuOpen(false);
                    closeMediaDetails();
                    setActiveTab('extensions');
                  }}
                  className="w-full rounded-xl px-3 py-2.5 text-left text-xs text-[var(--text-secondary)] hover:bg-white/[0.06] hover:text-white"
                >
                  No providers loaded — open Extensions
                </button>
              ) : (
                providers.map((p) => {
                  const selected = p.name === activeProvider;
                  return (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => {
                        setActiveProvider(p.name);
                        closeMediaDetails();
                        setProviderMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-white/[0.12] font-semibold text-white'
                          : 'text-[var(--text-secondary)] hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="flex items-center gap-1.5 truncate">
                          <ProviderStatusChip health={providerHealth[p.name]} compact />
                          <span className="truncate">{p.name}</span>
                        </p>
                        <p className="text-[10px] text-[var(--text-muted)]">
                          {p.lang.toUpperCase()} · {p.supportedTypes.slice(0, 2).join(', ')}
                        </p>
                      </div>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Top-Nav Pills (Streamline Top-Nav & Editorial Bento) */}
      {isTopNavMode && (
        <nav
          aria-label="Primary navigation"
          className="no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-full border border-white/[0.06] bg-[var(--bg-control)]/70 p-1"
        >
          {TOP_NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const isActive = activeTab === id && !selectedMedia;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                title={label}
                className={`relative flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[12px] transition-all ${
                  isActive
                    ? 'bg-[var(--pill-active-bg)] font-semibold text-[var(--pill-active-text)] shadow-sm'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
                {id === 'watch_together' && partyConnected && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* Search Pill */}
      <form
        onSubmit={handleSubmit}
        className={`relative ${
          isTopNavMode ? 'w-40 shrink-0 lg:w-48 xl:w-56' : 'flex-1 max-w-xl'
        }`}
      >
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]" />
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={isTopNavMode ? 'Search...' : 'Movies, series, shows...'}
          className={`h-10 w-full rounded-full bg-[var(--bg-control)] pl-10 text-[13px] text-white placeholder:text-[var(--text-muted)] transition-colors focus:bg-[var(--bg-control-hover)] focus:outline-none focus:ring-1 focus:ring-white/20 ${
            isTopNavMode ? 'pr-10' : 'pr-24'
          }`}
        />
        {draft ? (
          <button
            type="button"
            onClick={() => {
              setDraft('');
              inputRef.current?.focus();
            }}
            title="Clear search"
            className={`absolute top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--text-secondary)] hover:text-white ${
              isTopNavMode ? 'right-8' : 'right-12'
            }`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : (
          !isTopNavMode && (
            <kbd className="pointer-events-none absolute right-12 top-1/2 -translate-y-1/2 hidden rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)] sm:inline-block">
              Ctrl+K
            </kbd>
          )
        )}

        <button
          type="button"
          onClick={() => {
            closeMediaDetails();
            if (draft.trim()) {
              triggerGlobalSearch(draft.trim());
            } else {
              setActiveTab('search');
            }
          }}
          title="Search & Filters"
          className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
      </form>

      {/* Right: Calendar, Stats, Commands & Help (Ctrl+K) + Profile Switcher */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => setCalendarOpen(true)}
          title="Airing Calendar & New Episodes"
          aria-label="Open Airing Calendar"
          className="relative flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
        >
          <Calendar className="h-4 w-4" />
          {newEpisodesCount > 0 && (
            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-[var(--bg-control)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setStatsOpen(true)}
          title="Watch Stats & Insights"
          aria-label="Open Watch Stats"
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-control)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
        >
          <BarChart3 className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title="Commands & Help (Ctrl+K)"
          aria-label="Open Commands and Help"
          className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-white"
        >
          <HelpCircle className="h-4 w-4 text-[var(--accent-brand)]" />
          <kbd className="hidden font-mono text-[10px] opacity-80 sm:inline">Ctrl+K</kbd>
        </button>

        <button
          type="button"
          onClick={() => setProfileModalOpen(true)}
          title={
            activeProfile
              ? `Profile: ${activeProfile.name}${activeProfile.isKids ? ' (Kids Mode)' : ''}`
              : 'Switch Profile'
          }
          aria-label="Switch Profile"
          style={{ backgroundColor: activeProfile?.avatarColor || '#F5B82E' }}
          className="flex h-10 w-10 items-center justify-center rounded-full text-base shadow-md ring-2 ring-white/15 transition-transform hover:scale-105"
        >
          {activeProfile?.avatarEmoji || '🎬'}
        </button>
      </div>
    </header>
  );
}
