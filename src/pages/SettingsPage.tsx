import { useCallback, useEffect, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  ArchiveRestore,
  ArrowUpCircle,
  Captions,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  LayoutGrid,
  Link2,
  Loader2,
  MonitorPlay,
  Palette,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import * as api from '../api/tauri';
import { SyncSettingsSection } from '../components/SyncSettingsSection';
import { CHECK_UPDATE_EVENT } from '../components/UpdateModal';
import { useApp } from '../context/AppContext';
import type {
  AppSettings,
  DetectedPlayer,
  DnsProvider,
  DownloadFormat,
  PlayerMode,
  PosterSize,
  ResizeMode,
  SidebarMode,
  StartupTab,
  StorageStats,
  StreamPerformanceMode,
  SubtitleEdgeStyle,
  SubtitleFontFamily,
  ThemeName,
  UiLayout,
} from '../types/cloudstream';
import { extractErrorMessage, formatBytes } from '../utils/format';

type SettingsSectionId =
  | 'general'
  | 'player'
  | 'subtitles'
  | 'layout'
  | 'extensions'
  | 'network'
  | 'storage'
  | 'sync'
  | 'backup'
  | 'runtime';

const SECTIONS: Array<{
  id: SettingsSectionId;
  label: string;
  icon: typeof Settings2;
}> = [
  { id: 'general', label: 'General', icon: Settings2 },
  { id: 'player', label: 'Player', icon: MonitorPlay },
  { id: 'subtitles', label: 'Subtitles', icon: Captions },
  { id: 'layout', label: 'Layout & UI', icon: LayoutGrid },
  { id: 'extensions', label: 'Extensions', icon: Puzzle },
  { id: 'network', label: 'Network & DNS', icon: Globe },
  { id: 'storage', label: 'Downloads & Storage', icon: HardDrive },
  { id: 'sync', label: 'Profiles & Integrations', icon: Users },
  { id: 'backup', label: 'Backup & Restore', icon: ArchiveRestore },
  { id: 'runtime', label: 'System', icon: Cpu },
];

const PLAYER_MODES: Array<{ id: PlayerMode; label: string; desc: string }> = [
  { id: 'builtin', label: 'Built-in Theater', desc: 'HLS.js + HTML5 player' },
  { id: 'mpv', label: 'mpv', desc: 'External player with IPC progress' },
  { id: 'vlc', label: 'VLC Media Player', desc: 'External VLC launcher' },
  { id: 'custom', label: 'Custom Executable', desc: 'User-defined binary path' },
];

const UI_LAYOUTS: Array<{
  id: UiLayout;
  label: string;
  desc: string;
}> = [
  {
    id: 'serivia',
    label: 'Classic Cinema',
    desc: 'Left sidebar with Continue Watching + peeking hero',
  },
  {
    id: 'topbar',
    label: 'Streamline Top-Nav',
    desc: 'Inline top navigation + widescreen horizontal shelves',
  },
  {
    id: 'dock',
    label: 'Floating Dock',
    desc: 'Floating icon rail + split hero + clean poster grid',
  },
  {
    id: 'bento',
    label: 'Editorial Bento',
    desc: 'Top nav + 2/3 spotlight & 1/3 Up Next bento panel',
  },
];

function LayoutWireframe({ layoutId }: { layoutId: UiLayout }) {
  if (layoutId === 'serivia') {
    return (
      <div className="flex h-14 w-full gap-1.5 rounded-xl border border-white/[0.08] bg-[var(--bg-stage)] p-1.5">
        <div className="flex w-5 flex-col gap-1 rounded-md bg-[var(--bg-control)] p-1">
          <div className="h-1.5 w-full rounded-sm bg-[var(--accent-brand)]" />
          <div className="h-1 w-full rounded-sm bg-white/15" />
          <div className="h-1 w-3/4 rounded-sm bg-white/15" />
          <div className="mt-auto h-2.5 w-full rounded-sm bg-white/15" />
        </div>
        <div className="flex flex-1 flex-col gap-1.5">
          <div className="flex flex-1 gap-1">
            <div className="flex-1 rounded-md bg-[var(--bg-control)]" />
            <div className="w-3 rounded-md bg-[var(--bg-control)] opacity-60" />
          </div>
          <div className="grid grid-cols-4 gap-1">
            <div className="h-2.5 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2.5 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2.5 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2.5 rounded-sm bg-[var(--bg-control)]" />
          </div>
        </div>
      </div>
    );
  }

  if (layoutId === 'topbar') {
    return (
      <div className="flex h-14 w-full flex-col gap-1.5 rounded-xl border border-white/[0.08] bg-[var(--bg-stage)] p-1.5">
        <div className="flex h-2.5 items-center gap-1 rounded-full bg-[var(--bg-control)] px-1.5">
          <div className="h-1 w-2.5 rounded-full bg-[var(--accent-brand)]" />
          <div className="h-1 w-3 rounded-full bg-white/20" />
          <div className="h-1 w-3 rounded-full bg-white/20" />
          <div className="h-1 w-3 rounded-full bg-white/20" />
        </div>
        <div className="flex-1 rounded-md bg-[var(--bg-control)]" />
        <div className="grid grid-cols-5 gap-1">
          <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
          <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
          <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
          <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
          <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
        </div>
      </div>
    );
  }

  if (layoutId === 'dock') {
    return (
      <div className="flex h-14 w-full gap-1.5 rounded-xl border border-white/[0.08] bg-[var(--bg-stage)] p-1.5">
        <div className="flex w-3 flex-col items-center gap-1 rounded-lg border border-white/10 bg-[var(--bg-control)] py-1">
          <div className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brand)]" />
          <div className="h-1 w-1 rounded-full bg-white/20" />
          <div className="h-1 w-1 rounded-full bg-white/20" />
        </div>
        <div className="flex flex-1 flex-col gap-1.5">
          <div className="mx-auto h-1.5 w-14 rounded-full bg-[var(--bg-control)]" />
          <div className="grid flex-1 grid-cols-2 gap-1 rounded-md bg-[var(--bg-control)] p-1">
            <div className="rounded-sm bg-[var(--bg-stage)]" />
            <div className="rounded-sm bg-[var(--accent-brand-soft)]" />
          </div>
          <div className="grid grid-cols-4 gap-1">
            <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
            <div className="h-2 rounded-sm bg-[var(--bg-control)]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-14 w-full flex-col gap-1.5 rounded-xl border border-white/[0.08] bg-[var(--bg-stage)] p-1.5">
      <div className="flex h-2.5 items-center gap-1 rounded-full bg-[var(--bg-control)] px-1.5">
        <div className="h-1 w-2.5 rounded-full bg-[var(--accent-brand)]" />
        <div className="h-1 w-3 rounded-full bg-white/20" />
        <div className="h-1 w-3 rounded-full bg-white/20" />
      </div>
      <div className="grid flex-1 grid-cols-3 gap-1.5">
        <div className="col-span-2 rounded-md bg-[var(--bg-control)]" />
        <div className="flex flex-col gap-1 rounded-md bg-[var(--bg-control)] p-1">
          <div className="h-1.5 w-full rounded-sm bg-[var(--accent-brand)]/60" />
          <div className="h-1.5 w-full rounded-sm bg-white/15" />
          <div className="h-1.5 w-full rounded-sm bg-white/15" />
        </div>
      </div>
      <div className="h-1.5 w-full border-t border-white/[0.08]" />
    </div>
  );
}

const THEMES: Array<{
  id: ThemeName;
  label: string;
  desc: string;
  swatches: [string, string, string];
}> = [
  {
    id: 'system',
    label: 'System Default',
    desc: 'Automatically matches Windows / OS light or dark mode',
    swatches: ['#F6F7FB', '#14171C', '#F5B82E'],
  },
  {
    id: 'light',
    label: 'Light Daylight',
    desc: 'Clean bright surfaces with high-contrast slate ink',
    swatches: ['#F6F7FB', '#FFFFFF', '#D9920B'],
  },
  {
    id: 'dark',
    label: 'Serivia Dark',
    desc: 'Matte charcoal & warm gold accent',
    swatches: ['#14171C', '#181C22', '#F5B82E'],
  },
  {
    id: 'amoled',
    label: 'AMOLED Pitch',
    desc: 'True black canvas for OLED screens',
    swatches: ['#050507', '#000000', '#F5B82E'],
  },
  {
    id: 'slate',
    label: 'Cool Slate',
    desc: 'Deep slate blue-gray surfaces',
    swatches: ['#161B24', '#1D232F', '#F5B82E'],
  },
];

const QUALITIES = [2160, 1080, 720, 480, 360];
const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const SEEK_STEPS = [5, 10, 15, 30];
const HEAP_SIZES = [256, 512, 1024, 2048];
const TEXT_SWATCHES = ['#FFFFFF', '#FDE047', '#60A5FA', '#4ADE80', '#F472B6'];
const BG_SWATCHES = ['#000000', '#14171C', '#1E293B', '#0F172A'];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha))})`;
}

export function SettingsPage() {
  const {
    settings,
    updateSettings,
    setThemeMode,
    uiLayout,
    setUiLayout,
    runtimeStatus,
    refreshRuntimeAndProviders,
    refreshLibrary,
    refreshWatchHistory,
    notify,
  } = useApp();

  const [activeSection, setActiveSection] = useState<SettingsSectionId>('general');
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [languagesText, setLanguagesText] = useState(
    settings.preferredLanguages.join(', '),
  );
  const [detectedPlayers, setDetectedPlayers] = useState<DetectedPlayer[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [clearingDex, setClearingDex] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [backupBusy, setBackupBusy] = useState<'export' | 'import' | null>(null);
  const [registeringProtocol, setRegisteringProtocol] = useState(false);
  const [restartingRuntime, setRestartingRuntime] = useState(false);
  const [showAdvancedEngine, setShowAdvancedEngine] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('');

  useEffect(() => {
    setDraft(settings);
    setLanguagesText(settings.preferredLanguages.join(', '));
  }, [settings]);

  useEffect(() => {
    setDraft((prev) =>
      prev.uiLayout === uiLayout ? prev : { ...prev, uiLayout },
    );
  }, [uiLayout]);

  useEffect(() => {
    api
      .getAppVersion()
      .then((ver) => setAppVersion(ver))
      .catch(() => {});
  }, []);

  const scanPlayers = useCallback(async () => {
    setDetecting(true);
    try {
      const list = await api.detectExternalPlayers();
      setDetectedPlayers(list);
    } catch {
      setDetectedPlayers([]);
    } finally {
      setDetecting(false);
    }
  }, []);

  const loadStorageStats = useCallback(async () => {
    setLoadingStorage(true);
    try {
      const stats = await api.getStorageStats();
      setStorageStats(stats);
    } catch {
      // ignore
    } finally {
      setLoadingStorage(false);
    }
  }, []);

  useEffect(() => {
    scanPlayers();
    loadStorageStats();
  }, [loadStorageStats, scanPlayers]);

  const handleBrowsePath = async (
    field: 'customPlayerPath' | 'javaPath',
    title: string,
  ) => {
    if (!api.isTauriEnv()) {
      notify('File picker requires the Tauri desktop shell.', 'info');
      return;
    }
    const picked = await open({ multiple: false, title });
    if (picked && !Array.isArray(picked)) {
      setDraft((prev) => ({ ...prev, [field]: picked }));
    }
  };

  const handleBrowseDownloadDir = async () => {
    if (!api.isTauriEnv()) {
      notify('Directory picker requires the Tauri desktop shell.', 'info');
      return;
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: 'Select Downloads Directory',
    });
    if (picked && !Array.isArray(picked)) {
      setDraft((prev) => ({ ...prev, downloadDir: picked }));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedLangs = languagesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const next: AppSettings = {
        ...draft,
        preferredLanguages:
          parsedLangs.length > 0 ? parsedLangs : [draft.preferredLanguage || 'en'],
      };
      await updateSettings(next);
      notify('Settings saved', 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleClearDexCache = async () => {
    setClearingDex(true);
    try {
      const freed = await api.clearDexCache();
      await loadStorageStats();
      notify(`Cleared DEX cache (${formatBytes(freed)} freed)`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setClearingDex(false);
    }
  };

  const handleClearHistory = async () => {
    setClearingHistory(true);
    try {
      await api.clearWatchHistory();
      await refreshWatchHistory();
      notify('Watch history cleared', 'info');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setClearingHistory(false);
    }
  };

  const handleExportBackup = async () => {
    if (!api.isTauriEnv()) {
      notify('Backup export requires the Tauri desktop shell.', 'info');
      return;
    }
    try {
      const targetPath = await save({
        title: 'Export CloudStream Backup',
        defaultPath: `cloudstream-backup-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: 'CloudStream Backup JSON', extensions: ['json'] }],
      });
      if (!targetPath) return;
      setBackupBusy('export');
      const bundle = await api.exportBackup(targetPath);
      notify(
        `Exported ${bundle.repos.length} repos, ${bundle.library.length} library items`,
        'success',
      );
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setBackupBusy(null);
    }
  };

  const handleImportBackup = async () => {
    if (!api.isTauriEnv()) {
      notify('Backup import requires the Tauri desktop shell.', 'info');
      return;
    }
    try {
      const picked = await open({
        multiple: false,
        title: 'Import CloudStream Backup JSON',
        filters: [{ name: 'CloudStream Backup JSON', extensions: ['json'] }],
      });
      if (!picked || Array.isArray(picked)) return;
      setBackupBusy('import');
      const bundle = await api.importBackup(picked);
      const freshSettings = await api.getSettings();
      setDraft(freshSettings);
      await Promise.all([
        updateSettings(freshSettings).catch(() => {}),
        refreshLibrary(),
        refreshWatchHistory(),
        refreshRuntimeAndProviders(),
      ]);
      notify(
        `Imported ${bundle.repos.length} repos and ${bundle.library.length} library items`,
        'success',
      );
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setBackupBusy(null);
    }
  };

  const handleRegisterProtocol = async () => {
    setRegisteringProtocol(true);
    try {
      const msg = await api.registerProtocolHandler();
      notify(msg || 'Registered cloudstreamrepo:// protocol handler', 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setRegisteringProtocol(false);
    }
  };

  const handleRestartRuntime = async () => {
    setRestartingRuntime(true);
    try {
      await api.restartRuntime();
      await refreshRuntimeAndProviders();
      notify('JVM .cs3 runtime restarted', 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setRestartingRuntime(false);
    }
  };

  const previewFontFamily =
    draft.subtitleFontFamily === 'serif'
      ? 'Georgia, Cambria, "Times New Roman", serif'
      : draft.subtitleFontFamily === 'mono'
      ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      : 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  const previewTextShadow =
    draft.subtitleEdgeStyle === 'shadow'
      ? '0 2px 6px rgba(0,0,0,0.95)'
      : draft.subtitleEdgeStyle === 'outline'
      ? '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000'
      : 'none';

  const totalStorageBytes = storageStats
    ? storageStats.dbBytes +
      storageStats.pluginsBytes +
      storageStats.dexCacheBytes +
      storageStats.downloadsBytes
    : 0;

  return (
    <form
      onSubmit={handleSave}
      className="flex h-full flex-col overflow-hidden"
    >
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] bg-[var(--bg-stage)] px-6 py-4">
        <div>
          <h1 className="text-xl font-bold text-white">Settings</h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Full CloudStream Desktop preferences — General, Player, Subtitles, Theme, Network, Storage & Backup.
          </p>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-5 py-2 text-xs font-semibold text-[#14171C] shadow-lg transition-colors hover:bg-[var(--accent-brand-hover)] disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          Save Settings
        </button>
      </div>

      {/* Category Sidebar + Content Split */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Category Tabs */}
        <nav className="no-scrollbar flex shrink-0 gap-1.5 overflow-x-auto border-b border-white/[0.06] bg-[var(--bg-sidebar)]/50 p-3 md:w-60 md:flex-col md:overflow-y-auto md:border-r md:border-b-0 md:p-4">
          {SECTIONS.map(({ id, label, icon: Icon }) => {
            const active = activeSection === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveSection(id)}
                className={`flex shrink-0 items-center gap-3 rounded-full px-4 py-2.5 text-left text-xs transition-all md:w-full ${
                  active
                    ? 'bg-[var(--pill-active-bg)] font-semibold text-[var(--pill-active-text)] shadow-sm'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Active Category Body */}
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-3xl space-y-6">
            {activeSection === 'general' && (
              <div className="space-y-6">
                <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                  <h2 className="text-base font-bold text-white">General Preferences</h2>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                        Startup Tab
                      </label>
                      <select
                        value={draft.startupTab}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            startupTab: e.target.value as StartupTab,
                          }))
                        }
                        className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                      >
                        <option value="home" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Home</option>
                        <option value="search" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Search</option>
                        <option value="library" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Favorites / Library</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                        Primary Language Code
                      </label>
                      <input
                        type="text"
                        value={draft.preferredLanguage}
                        onChange={(e) =>
                          setDraft((p) => ({ ...p, preferredLanguage: e.target.value }))
                        }
                        placeholder="en"
                        className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Preferred Provider Languages (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={languagesText}
                      onChange={(e) => setLanguagesText(e.target.value)}
                      placeholder="en, hi, ja"
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Confirm before exiting</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Prompt before closing when downloads or playback are active.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.confirmOnExit}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, confirmOnExit: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>
                </section>

                {/* App Updates Card */}
                <section className="space-y-4 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-base font-bold text-white">App Updates</h2>
                        {appVersion && (
                          <span className="rounded-full bg-[var(--accent-brand-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand)]">
                            v{appVersion}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        Check GitHub Releases for new CloudStream Desktop builds and installers.
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        window.dispatchEvent(new CustomEvent(CHECK_UPDATE_EVENT))
                      }
                      className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--bg-control-hover)]"
                    >
                      <ArrowUpCircle className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                      Check for Updates
                    </button>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">
                        Automatically check for updates on launch
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Quietly notify when a newer release is published on GitHub.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.autoCheckUpdates}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          autoCheckUpdates: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>
                </section>
              </div>
            )}

            {activeSection === 'player' && (
              <section className="space-y-6 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white">Playback Engine</h2>
                  <button
                    type="button"
                    disabled={detecting}
                    onClick={scanPlayers}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-brand)] hover:text-[var(--accent-brand-hover)]"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${detecting ? 'animate-spin' : ''}`}
                    />
                    Scan Players
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {PLAYER_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setDraft((p) => ({ ...p, playerMode: mode.id }))}
                      className={`rounded-2xl border p-3.5 text-left transition-colors ${
                        draft.playerMode === mode.id
                          ? 'border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]'
                          : 'border-white/[0.06] bg-[var(--bg-stage)] hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">
                          {mode.label}
                        </span>
                        {draft.playerMode === mode.id && (
                          <Check className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                        {mode.desc}
                      </p>
                    </button>
                  ))}
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-[var(--text-secondary)]">
                    Detected External Players
                  </p>
                  {detectedPlayers.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                      No external players (`mpv`, `vlc`, `ffplay`) detected on PATH or standard install locations.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {detectedPlayers.map((pl) => (
                        <div
                          key={pl.id}
                          className="flex items-center justify-between rounded-xl bg-[var(--bg-stage)] px-3.5 py-2.5 text-xs"
                        >
                          <span className="font-semibold text-white">{pl.name}</span>
                          <span className="max-w-[60%] truncate font-mono text-[11px] text-[var(--text-secondary)]">
                            {pl.path}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                    Custom Player Executable Path
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.customPlayerPath ?? ''}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          customPlayerPath: e.target.value || null,
                        }))
                      }
                      placeholder="Optional path to mpv / vlc / player binary"
                      className="h-10 flex-1 rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        handleBrowsePath('customPlayerPath', 'Select Player Executable')
                      }
                      className="rounded-xl bg-[var(--bg-control)] px-4 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)]"
                    >
                      Browse
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Preferred Quality
                    </label>
                    <select
                      value={draft.preferredQuality}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          preferredQuality: Number(e.target.value),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      {QUALITIES.map((q) => (
                        <option key={q} value={q} className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                          {q === 2160 ? '4K (2160p)' : `${q}p`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Default Speed
                    </label>
                    <select
                      value={draft.defaultPlaybackSpeed}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          defaultPlaybackSpeed: Number(e.target.value),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      {SPEEDS.map((spd) => (
                        <option key={spd} value={spd} className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                          {spd}x
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Video Resize Mode
                    </label>
                    <select
                      value={draft.resizeMode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          resizeMode: e.target.value as ResizeMode,
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      <option value="contain" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Fit (Contain)</option>
                      <option value="cover" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Zoom (Cover)</option>
                      <option value="fill" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Stretch (Fill)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Seek Step (seconds)
                    </label>
                    <select
                      value={draft.seekStepSecs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          seekStepSecs: Number(e.target.value),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      {SEEK_STEPS.map((s) => (
                        <option key={s} value={s} className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                          {s}s
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Skip Intro Duration (s)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      value={draft.skipIntroSecs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          skipIntroSecs: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Resume Threshold (s)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={120}
                      value={draft.resumeThresholdSecs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          resumeThresholdSecs: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2.5">
                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Auto-play next episode</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Automatically advance when the current episode finishes.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.autoPlayNext}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, autoPlayNext: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Remember subtitle & audio track preferences</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Keep preferred subtitle language across episodes.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.rememberTrackPrefs}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, rememberTrackPrefs: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Show X-Ray cast &amp; info overlay on pause</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Prime-style cast photos, roles, director &amp; plot when paused (press X to toggle).
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.xrayOnPause}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, xrayOnPause: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Seek-bar frame thumbnail previews</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Show a preview frame above the progress bar when hovering or scrubbing (uses ffmpeg).
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.seekThumbnailsEnabled}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, seekThumbnailsEnabled: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <div>
                      <p className="font-medium text-white">Default Night Mode (Dialogue Boost)</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Compress loud explosions and boost quiet dialogue automatically.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.audioNightMode}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, audioNightMode: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>
                </div>
              </section>
            )}

            {activeSection === 'subtitles' && (
              <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <h2 className="text-base font-bold text-white">Subtitles & Styling</h2>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                    <span className="font-medium text-white">Auto-load subtitles</span>
                    <input
                      type="checkbox"
                      checked={draft.autoLoadSubtitles}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, autoLoadSubtitles: e.target.checked }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Preferred Subtitle Language
                    </label>
                    <input
                      type="text"
                      value={draft.preferredSubtitleLanguage}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          preferredSubtitleLanguage: e.target.value,
                        }))
                      }
                      placeholder="en"
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Font Family
                    </label>
                    <select
                      value={draft.subtitleFontFamily}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleFontFamily: e.target.value as SubtitleFontFamily,
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      <option value="sans" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Sans Serif</option>
                      <option value="serif" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Serif</option>
                      <option value="mono" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Monospace</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Edge Style
                    </label>
                    <select
                      value={draft.subtitleEdgeStyle}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleEdgeStyle: e.target.value as SubtitleEdgeStyle,
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      <option value="shadow" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Drop Shadow</option>
                      <option value="outline" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Text Outline</option>
                      <option value="none" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">None</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Subtitle Delay (ms)
                    </label>
                    <input
                      type="number"
                      step={100}
                      value={draft.subtitleDelayMs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleDelayMs: Number(e.target.value) || 0,
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">Font Size</span>
                      <span className="font-mono text-white">{draft.subtitleFontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={40}
                      value={draft.subtitleFontSize}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleFontSize: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-[#F5B82E]"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">Bg Opacity</span>
                      <span className="font-mono text-white">
                        {Math.round(draft.subtitleBgOpacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={draft.subtitleBgOpacity}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleBgOpacity: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-[#F5B82E]"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">Bottom Offset</span>
                      <span className="font-mono text-white">{draft.subtitleBottomOffset}px</span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={120}
                      step={4}
                      value={draft.subtitleBottomOffset}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          subtitleBottomOffset: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-[#F5B82E]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <span className="mb-2 block text-xs font-medium text-[var(--text-secondary)]">
                      Text Color
                    </span>
                    <div className="flex items-center gap-2">
                      {TEXT_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setDraft((p) => ({ ...p, subtitleColor: hex }))}
                          className={`h-7 w-7 rounded-full border-2 transition-transform ${
                            draft.subtitleColor.toUpperCase() === hex
                              ? 'scale-110 border-[#F5B82E]'
                              : 'border-white/20'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <input
                        type="color"
                        aria-label="Custom subtitle text color"
                        value={draft.subtitleColor}
                        onChange={(e) =>
                          setDraft((p) => ({ ...p, subtitleColor: e.target.value }))
                        }
                        className="h-7 w-9 cursor-pointer rounded border border-white/15 bg-transparent"
                      />
                    </div>
                  </div>

                  <div>
                    <span className="mb-2 block text-xs font-medium text-[var(--text-secondary)]">
                      Background Color
                    </span>
                    <div className="flex items-center gap-2">
                      {BG_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => setDraft((p) => ({ ...p, subtitleBgColor: hex }))}
                          className={`h-7 w-7 rounded-full border-2 transition-transform ${
                            draft.subtitleBgColor.toUpperCase() === hex
                              ? 'scale-110 border-[#F5B82E]'
                              : 'border-white/20'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                      <input
                        type="color"
                        aria-label="Custom subtitle background color"
                        value={draft.subtitleBgColor}
                        onChange={(e) =>
                          setDraft((p) => ({ ...p, subtitleBgColor: e.target.value }))
                        }
                        className="h-7 w-9 cursor-pointer rounded border border-white/15 bg-transparent"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Styled Subtitle Preview Box */}
                <div className="relative flex h-40 items-end justify-center overflow-hidden rounded-2xl border border-white/[0.08] bg-gradient-to-br from-[#232A36] via-[#171B24] to-[#0D1015]">
                  <div className="absolute top-3 left-3 rounded-full bg-black/40 px-2.5 py-0.5 text-[10px] font-medium text-white/70">
                    Live Subtitle Preview
                  </div>
                  <span
                    className="rounded-lg px-3.5 py-1 font-medium transition-all"
                    style={{
                      marginBottom: `${Math.min(72, Math.max(8, Math.round(draft.subtitleBottomOffset * 0.6)))}px`,
                      fontSize: `${draft.subtitleFontSize}px`,
                      fontFamily: previewFontFamily,
                      color: draft.subtitleColor,
                      backgroundColor: hexToRgba(
                        draft.subtitleBgColor,
                        draft.subtitleBgOpacity,
                      ),
                      textShadow: previewTextShadow,
                    }}
                  >
                    CloudStream Desktop subtitle preview
                  </span>
                </div>
              </section>
            )}

            {activeSection === 'layout' && (
              <section className="space-y-6 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-[var(--accent-brand)]" />
                  <h2 className="text-base font-bold text-white">Theme & Layout</h2>
                </div>

                {/* 4-Card Visual Wireframe Interface Layout Selector */}
                <div className="space-y-2.5">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Interface Layout
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Switch navigation style and home showcase layout instantly.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {UI_LAYOUTS.map((layout) => {
                      const active = draft.uiLayout === layout.id;
                      return (
                        <button
                          key={layout.id}
                          type="button"
                          onClick={() => {
                            setDraft((p) => ({ ...p, uiLayout: layout.id }));
                            setUiLayout(layout.id);
                          }}
                          className={`rounded-2xl border p-3.5 text-left transition-all ${
                            active
                              ? 'border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]'
                              : 'border-white/[0.06] bg-[var(--bg-stage)] hover:border-white/20'
                          }`}
                        >
                          <div className="mb-3">
                            <LayoutWireframe layoutId={layout.id} />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white">
                              {layout.label}
                            </span>
                            {active && (
                              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]" />
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                            {layout.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Color Theme
                  </h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {THEMES.map((t) => {
                      const active = draft.theme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setDraft((p) => ({ ...p, theme: t.id }));
                            setThemeMode(t.id);
                          }}
                          className={`rounded-2xl border p-3.5 text-left transition-all ${
                            active
                              ? 'border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]'
                              : 'border-white/[0.06] bg-[var(--bg-stage)] hover:border-white/20'
                          }`}
                        >
                          <div className="mb-2.5 flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                              {t.swatches.map((hex, i) => (
                                <span
                                  key={i}
                                  className="h-4 w-4 rounded-full border border-white/15"
                                  style={{ backgroundColor: hex }}
                                />
                              ))}
                            </div>
                            {active && (
                              <Check className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                            )}
                          </div>
                          <p className="text-xs font-semibold text-white">{t.label}</p>
                          <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                            {t.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Sidebar Mode
                    </label>
                    <select
                      value={draft.sidebarMode}
                      onChange={(e) => {
                        const mode = e.target.value as SidebarMode;
                        setDraft((p) => ({
                          ...p,
                          sidebarMode: mode,
                          compactSidebar: mode === 'compact',
                        }));
                      }}
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      <option value="expanded" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                        Expanded
                      </option>
                      <option value="compact" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                        Compact Icon Rail
                      </option>
                      <option value="hidden" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                        Hidden
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Poster Card Size
                    </label>
                    <select
                      value={draft.posterSize}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          posterSize: e.target.value as PosterSize,
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    >
                      <option value="compact" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Compact</option>
                      <option value="normal" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Normal</option>
                      <option value="large" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Large</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Hero Auto-Rotate Interval (secs, 0 = off)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={draft.heroAutoRotateSecs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          heroAutoRotateSecs: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2.5">
                  {(
                    [
                      ['showContinueWatchingInSidebar', 'Show Continue Watching in Sidebar', 'Display recent 16:9 resume cards at the bottom of the sidebar.'],
                      ['unifiedHomeEnabled', 'Unified Home Discovery (Cinemeta)', 'Browse trending movies & series across all providers instead of a single source.'],
                      ['hoverPreviewsEnabled', 'Netflix-Style Hover Preview Cards', 'Expand poster cards after a short hover with plot, genres & quick Play.'],
                      ['showRatings', 'Show Star Ratings', 'Display gold star ratings on cards and spotlight pills.'],
                      ['showQualityBadges', 'Show Quality & Dub Badges', 'Show resolution and Sub/Dub badges on media posters.'],
                      ['compactSidebar', 'Compact Icon-Only Sidebar', 'Collapse sidebar to a slim icon rail for more stage space.'],
                      ['enableNsfw', 'Enable NSFW Extensions / Content', 'Allow adult-tagged sources when browsing extensions.'],
                    ] as const
                  ).map(([key, title, desc]) => (
                    <label
                      key={key}
                      className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs"
                    >
                      <div>
                        <p className="font-medium text-white">{title}</p>
                        <p className="text-[11px] text-[var(--text-muted)]">{desc}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft[key]}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setDraft((p) => ({
                            ...p,
                            [key]: checked,
                            ...(key === 'compactSidebar'
                              ? { sidebarMode: checked ? 'compact' : 'expanded' }
                              : {}),
                          }));
                        }}
                        className="h-4 w-4 accent-[#F5B82E]"
                      />
                    </label>
                  ))}
                </div>
              </section>
            )}

            {activeSection === 'extensions' && (
              <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <h2 className="text-base font-bold text-white">Extension Behavior</h2>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Provider Timeout (seconds)
                    </label>
                    <input
                      type="number"
                      min={10}
                      max={180}
                      value={draft.providerTimeoutSecs}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          providerTimeoutSecs: Math.max(10, Number(e.target.value) || 60),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Concurrent Global Search Limit
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={draft.concurrentSearchLimit}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          concurrentSearchLimit: Math.max(1, Number(e.target.value) || 6),
                        }))
                      }
                      className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-2.5">
                  {(
                    [
                      ['autoUpdatePlugins', 'Auto-check extension updates on startup', 'Automatically check enabled repositories for newer plugin versions.'],
                      ['preferDub', 'Prefer Dubbed streams when available', 'Prioritize dubbed anime/series links over subbed links.'],
                      ['hideDownPlugins', 'Hide down or deprecated plugins', 'Filter out plugins marked inactive/broken in repository lists.'],
                    ] as const
                  ).map(([key, title, desc]) => (
                    <label
                      key={key}
                      className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs"
                    >
                      <div>
                        <p className="font-medium text-white">{title}</p>
                        <p className="text-[11px] text-[var(--text-muted)]">{desc}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft[key]}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            [key]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 accent-[#F5B82E]"
                      />
                    </label>
                  ))}
                </div>
              </section>
            )}

            {activeSection === 'network' && (
              <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <h2 className="text-base font-bold text-white">Network & DNS</h2>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                    DNS over HTTPS (DoH) Provider
                  </label>
                  <select
                    value={draft.dnsProvider}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        dnsProvider: e.target.value as DnsProvider,
                      }))
                    }
                    className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                  >
                    <option value="system" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">System Default DNS</option>
                    <option value="cloudflare" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Cloudflare (1.1.1.1)</option>
                    <option value="google" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Google Public DNS (8.8.8.8)</option>
                    <option value="adguard" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">AdGuard DNS</option>
                    <option value="quad9" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">Quad9 (9.9.9.9)</option>
                  </select>
                  <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                    Routes extension APIs and 4K/HLS video hosters over encrypted DoH to bypass ISP DNS blocks and throttling.
                  </p>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-[var(--text-secondary)]">
                    Streaming Acceleration Mode
                  </label>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {(
                      [
                        {
                          id: 'auto' as StreamPerformanceMode,
                          label: 'Auto (Adaptive)',
                          desc: 'Automatically scales 2x–6x parallel connections and buffer ahead to your live internet speed.',
                        },
                        {
                          id: 'turbo' as StreamPerformanceMode,
                          label: '4K Turbo (6x)',
                          desc: 'Maximum 6x parallel connections and 56 MB prefetch window for fast 4K streams.',
                        },
                        {
                          id: 'saver' as StreamPerformanceMode,
                          label: 'Data Saver (2x)',
                          desc: 'Lightweight 2x connections and 10 MB window for slower or metered networks.',
                        },
                      ]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setDraft((p) => ({ ...p, streamPerformanceMode: opt.id }))
                        }
                        className={`rounded-2xl border p-3.5 text-left transition-colors ${
                          draft.streamPerformanceMode === opt.id
                            ? 'border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]'
                            : 'border-white/[0.06] bg-[var(--bg-stage)] hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-white">
                            {opt.label}
                          </span>
                          {draft.streamPerformanceMode === opt.id && (
                            <Check className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                          {opt.desc}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                    Custom User-Agent Override
                  </label>
                  <input
                    type="text"
                    value={draft.customUserAgent ?? ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        customUserAgent: e.target.value || null,
                      }))
                    }
                    placeholder="Leave empty for default Chrome desktop User-Agent"
                    className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                    HTTP / SOCKS Proxy URL
                  </label>
                  <input
                    type="text"
                    value={draft.httpProxyUrl ?? ''}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        httpProxyUrl: e.target.value || null,
                      }))
                    }
                    placeholder="e.g. http://127.0.0.1:8080"
                    className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:outline-none"
                  />
                </div>

                <label className="flex cursor-pointer items-center justify-between rounded-2xl bg-[var(--bg-stage)] px-4 py-3 text-xs">
                  <div>
                    <p className="font-medium text-white">Allow insecure SSL certificates</p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      Bypass TLS certificate validation for providers with expired/self-signed certs.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.allowInsecureSsl}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, allowInsecureSsl: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#F5B82E]"
                  />
                </label>
              </section>
            )}

            {activeSection === 'storage' && (
              <div className="space-y-6">
                <section className="space-y-4 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                  <h2 className="text-base font-bold text-white">Download Settings</h2>

                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      Downloads Directory
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={draft.downloadDir}
                        onChange={(e) =>
                          setDraft((p) => ({ ...p, downloadDir: e.target.value }))
                        }
                        placeholder="Default app downloads directory"
                        className="h-10 flex-1 rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleBrowseDownloadDir}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-control)] px-4 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)]"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Browse
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                        Max Concurrent Downloads
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={6}
                        value={draft.maxConcurrentDownloads}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            maxConcurrentDownloads: Math.max(1, Number(e.target.value) || 2),
                          }))
                        }
                        className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                        Preferred Container Format
                      </label>
                      <select
                        value={draft.downloadFormat}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            downloadFormat: e.target.value as DownloadFormat,
                          }))
                        }
                        className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                      >
                        <option value="mp4" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">MP4 (.mp4)</option>
                        <option value="ts" className="bg-[var(--bg-stage)] text-[var(--text-primary)]">MPEG-TS (.ts)</option>
                      </select>
                    </div>
                  </div>
                </section>

                <section className="space-y-4 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-bold text-white">Storage Usage</h2>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Total used: {formatBytes(totalStorageBytes)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={loadingStorage}
                      onClick={loadStorageStats}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-brand)] hover:text-[var(--accent-brand-hover)]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loadingStorage ? 'animate-spin' : ''}`}
                      />
                      Refresh
                    </button>
                  </div>

                  {storageStats && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <div className="rounded-2xl bg-[var(--bg-stage)] p-3">
                          <p className="text-[11px] text-[var(--text-muted)]">Database</p>
                          <p className="mt-1 text-sm font-bold text-white">
                            {formatBytes(storageStats.dbBytes)}
                          </p>
                        </div>
                        <div className="rounded-2xl bg-[var(--bg-stage)] p-3">
                          <p className="text-[11px] text-[var(--text-muted)]">Extensions</p>
                          <p className="mt-1 text-sm font-bold text-white">
                            {formatBytes(storageStats.pluginsBytes)}
                          </p>
                        </div>
                        <div className="rounded-2xl bg-[var(--bg-stage)] p-3">
                          <p className="text-[11px] text-[var(--text-muted)]">DEX Cache</p>
                          <p className="mt-1 text-sm font-bold text-white">
                            {formatBytes(storageStats.dexCacheBytes)}
                          </p>
                        </div>
                        <div className="rounded-2xl bg-[var(--bg-stage)] p-3">
                          <p className="text-[11px] text-[var(--text-muted)]">Downloads</p>
                          <p className="mt-1 text-sm font-bold text-white">
                            {formatBytes(storageStats.downloadsBytes)}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-2xl bg-[var(--bg-stage)] p-3 text-[11px] text-[var(--text-secondary)] space-y-1">
                        <p className="truncate font-mono">Data: {storageStats.dataDir}</p>
                        <p className="truncate font-mono">Downloads: {storageStats.downloadsDir}</p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-3 pt-1">
                    <button
                      type="button"
                      disabled={clearingDex}
                      onClick={handleClearDexCache}
                      className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)] disabled:opacity-50"
                    >
                      {clearingDex ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                      )}
                      Clear DEX Cache
                    </button>

                    <button
                      type="button"
                      disabled={clearingHistory}
                      onClick={handleClearHistory}
                      className="inline-flex items-center gap-2 rounded-full border border-red-500/25 bg-red-500/10 px-4 py-2 text-xs font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                    >
                      {clearingHistory ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      Clear Watch History
                    </button>
                  </div>
                </section>
              </div>
            )}

            {activeSection === 'storage' && (
              <section className="rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6 space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Smart Offline Storage</h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Automatically download upcoming episodes and clean up watched files within your storage budget.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-300">Auto-download next episodes</span>
                    <select
                      value={draft.autoDownloadNextEpisodes}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          autoDownloadNextEpisodes: Number(e.target.value) || 0,
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-stage)] px-3 py-2 text-white"
                    >
                      <option value={0}>Off</option>
                      <option value={1}>Next 1 episode</option>
                      <option value={2}>Next 2 episodes</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-300">Offline storage limit (GB)</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={draft.offlineStorageLimitGb}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          offlineStorageLimitGb: Math.max(1, Number(e.target.value) || 10),
                        }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-[var(--bg-stage)] px-3 py-2 text-white"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between rounded-xl bg-[var(--bg-stage)] px-3 py-2">
                    <span className="font-medium text-white">Auto-delete watched</span>
                    <input
                      type="checkbox"
                      checked={draft.autoDeleteWatchedDownloads}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          autoDeleteWatchedDownloads: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 accent-[#F5B82E]"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const removed = await api.cleanupOfflineDownloads();
                      notify(
                        removed > 0
                          ? `Pruned ${removed} completed download(s)`
                          : 'Offline storage is already within limits',
                        'success',
                      );
                    } catch (err) {
                      notify(extractErrorMessage(err), 'error');
                    }
                  }}
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)]"
                >
                  <HardDrive className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                  Prune Offline Storage Now
                </button>
              </section>
            )}

            {activeSection === 'sync' && (
              <SyncSettingsSection
                draft={draft}
                onPatch={(key, value) =>
                  setDraft((prev) => ({ ...prev, [key]: value }))
                }
              />
            )}

            {activeSection === 'backup' && (
              <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <div>
                  <h2 className="text-base font-bold text-white">Backup & Restore</h2>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    Export or restore your repositories, favorites library, watch history, and CloudStream settings as a portable JSON bundle.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="flex flex-col justify-between gap-4 rounded-2xl bg-[var(--bg-stage)] p-5">
                    <div>
                      <h3 className="text-sm font-semibold text-white">Export Backup</h3>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        Save a complete `.json` snapshot of your repositories, library, history, and preferences.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={backupBusy !== null}
                      onClick={handleExportBackup}
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent-brand)] px-4 py-2.5 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)] disabled:opacity-50"
                    >
                      {backupBusy === 'export' ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                      Export Backup JSON
                    </button>
                  </div>

                  <div className="flex flex-col justify-between gap-4 rounded-2xl bg-[var(--bg-stage)] p-5">
                    <div>
                      <h3 className="text-sm font-semibold text-white">Import Backup</h3>
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">
                        Merge repositories, library bookmarks, and watch history from an existing backup file.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={backupBusy !== null}
                      onClick={handleImportBackup}
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-[var(--bg-control)] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[var(--bg-control-hover)] disabled:opacity-50"
                    >
                      {backupBusy === 'import' ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Upload className="h-4 w-4" />
                      )}
                      Import Backup JSON
                    </button>
                  </div>
                </div>
              </section>
            )}

            {activeSection === 'runtime' && (
              <section className="space-y-5 rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
                <div>
                  <h2 className="text-base font-bold text-white">System &amp; Extension Engine</h2>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    CloudStream Desktop bundles its own self-contained extension engine, so no external Java or runtime setup is required.
                  </p>
                </div>

                {/* Built-in Engine Status */}
                <div className="rounded-2xl bg-[var(--bg-stage)] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2.5 w-2.5 rounded-full ${
                            runtimeStatus?.running ? 'bg-emerald-400' : 'bg-[var(--accent-brand)]'
                          }`}
                        />
                        <span className="text-sm font-semibold text-white">
                          Built-in Extension Engine · {runtimeStatus?.running ? 'Ready' : 'Offline'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                        {runtimeStatus?.loadedPlugins ?? 0} plugins loaded ·{' '}
                        {runtimeStatus?.providerCount ?? 0} active providers
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={restartingRuntime}
                      onClick={handleRestartRuntime}
                      className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-control)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--bg-control-hover)] disabled:opacity-50"
                    >
                      {restartingRuntime ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      Restart Engine
                    </button>
                  </div>

                  {runtimeStatus?.lastError && (
                    <p className="text-xs text-red-300">{runtimeStatus.lastError}</p>
                  )}
                </div>

                {/* Protocol Handler Registration */}
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[var(--bg-stage)] p-4">
                  <div>
                    <p className="text-sm font-semibold text-white">
                      Register <code className="text-[var(--accent-brand)]">cloudstreamrepo://</code> Links
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      Open repository links from browsers directly inside CloudStream Desktop.
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={registeringProtocol}
                    onClick={handleRegisterProtocol}
                    className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-brand)] px-4 py-2 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)] disabled:opacity-50"
                  >
                    {registeringProtocol ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Link2 className="h-3.5 w-3.5" />
                    )}
                    Register Link Handler
                  </button>
                </div>

                {/* Collapsed Developer Overrides */}
                <div className="rounded-2xl border border-white/[0.06] bg-[var(--bg-stage)]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedEngine((v) => !v)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-[var(--text-secondary)] hover:text-white"
                  >
                    <span>Developer Overrides</span>
                    {showAdvancedEngine ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>

                  {showAdvancedEngine && (
                    <div className="space-y-4 border-t border-white/[0.06] p-4">
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Only needed if you want to override the bundled engine.
                      </p>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                            Custom Runtime Path
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={draft.javaPath ?? ''}
                              onChange={(e) =>
                                setDraft((p) => ({
                                  ...p,
                                  javaPath: e.target.value || null,
                                }))
                              }
                              placeholder="Bundled (recommended)"
                              className="h-10 flex-1 rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => handleBrowsePath('javaPath', 'Select Java Binary')}
                              className="rounded-xl bg-[var(--bg-control)] px-4 text-xs font-medium text-white hover:bg-[var(--bg-control-hover)]"
                            >
                              Browse
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                            Engine Memory Limit (MB)
                          </label>
                          <select
                            value={draft.jvmMaxHeapMb}
                            onChange={(e) =>
                              setDraft((p) => ({
                                ...p,
                                jvmMaxHeapMb: Number(e.target.value),
                              }))
                            }
                            className="h-10 w-full rounded-xl bg-[var(--bg-control)] px-3.5 text-xs text-white focus:outline-none"
                          >
                            {HEAP_SIZES.map((mb) => (
                              <option key={mb} value={mb} className="bg-[var(--bg-stage)] text-[var(--text-primary)]">
                                {mb} MB
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </form>
  );
}
