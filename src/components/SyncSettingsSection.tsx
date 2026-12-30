import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Copy,
  FolderSync,
  Loader2,
  RefreshCw,
  ShieldCheck,
  UserCircle2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type { AppSettings, LanSyncHostInfo, SyncMergeReport } from '../types/cloudstream';
import { extractErrorMessage } from '../utils/format';

interface SyncSettingsSectionProps {
  draft: AppSettings;
  onPatch: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

function formatMergeSummary(r: SyncMergeReport): string {
  const total =
    r.profilesMerged + r.reposMerged + r.libraryMerged + r.historyMerged + r.collectionsMerged;
  if (total === 0) return 'Everything is already up to date';
  return `Merged ${r.historyMerged} history · ${r.libraryMerged} favorites · ${r.collectionsMerged} collections · ${r.reposMerged} repos · ${r.profilesMerged} profiles`;
}

export function SyncSettingsSection({ draft, onPatch }: SyncSettingsSectionProps) {
  const {
    activeProfile,
    setProfileModalOpen,
    refreshLibrary,
    refreshWatchHistory,
    refreshProfiles,
    refreshCollections,
    notify,
  } = useApp();

  const [folderBusy, setFolderBusy] = useState(false);
  const [lastReport, setLastReport] = useState<SyncMergeReport | null>(null);
  const [lanHost, setLanHost] = useState<LanSyncHostInfo | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [peerInput, setPeerInput] = useState('');
  const [peerPin, setPeerPin] = useState('');

  const refreshAllAfterMerge = async () => {
    await Promise.all([
      refreshProfiles(),
      refreshLibrary(),
      refreshWatchHistory(),
      refreshCollections(),
    ]);
  };

  const handlePickFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Choose Shared Sync Folder (OneDrive, Google Drive, Syncthing)',
      });
      if (typeof selected === 'string' && selected.trim()) {
        onPatch('syncFolderPath', selected.trim());
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleFolderSyncNow = async () => {
    const folder = draft.syncFolderPath?.trim();
    if (!folder) {
      notify('Choose a shared sync folder first', 'info');
      return;
    }
    setFolderBusy(true);
    try {
      const report = await api.syncWithFolder(folder);
      setLastReport(report);
      await refreshAllAfterMerge();
      notify(formatMergeSummary(report), 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setFolderBusy(false);
    }
  };

  const handleStartLanHost = async () => {
    setLanBusy(true);
    try {
      const info = await api.startLanSyncHost();
      setLanHost(info);
      notify(`LAN Sync Host ready (PIN: ${info.pin})`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleStopLanHost = async () => {
    setLanBusy(true);
    try {
      await api.stopLanSyncHost();
      setLanHost(null);
      notify('Stopped LAN Sync Host', 'info');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handlePullLanIncoming = async () => {
    setLanBusy(true);
    try {
      const report = await api.applyLanSyncIncoming();
      setLastReport(report);
      await refreshAllAfterMerge();
      notify(formatMergeSummary(report), 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleJoinLanPeer = async () => {
    if (!peerInput.trim()) {
      notify('Paste a cssync:// pairing code or LAN URL', 'info');
      return;
    }
    setLanBusy(true);
    try {
      const report = await api.syncWithLanPeer(peerInput.trim(), peerPin.trim());
      setLastReport(report);
      await refreshAllAfterMerge();
      notify(`Two-way LAN sync done — ${formatMergeSummary(report)}`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setLanBusy(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label}`, 'success');
    } catch {
      notify(`Could not copy ${label}`, 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Profiles & Kids Mode */}
      <div className="rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div
              style={{ backgroundColor: activeProfile?.avatarColor || '#F5B82E' }}
              className="flex h-12 w-12 items-center justify-center rounded-2xl text-2xl shadow-lg"
            >
              {activeProfile?.avatarEmoji || '🎬'}
            </div>
            <div>
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                {activeProfile?.name || 'Main Profile'}
                {activeProfile?.isKids && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <ShieldCheck className="h-3 w-3" />
                    Kids Mode
                  </span>
                )}
              </h3>
              <p className="text-xs text-slate-400">
                Manage separate profiles, Kids Mode filtering, and optional PIN locks.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-2 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
          >
            <UserCircle2 className="h-4 w-4" />
            Manage Profiles
          </button>
        </div>
      </div>

      {/* Zero-Account Cloud-Folder Sync */}
      <div className="rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <FolderSync className="h-4 w-4 text-[var(--accent-brand)]" />
              Zero-Account Cloud-Folder Sync
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Sync watch history, favorites, profiles, and collections via OneDrive, Google Drive, Dropbox, or Syncthing using conflict-free latest-wins merging (no login needed).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={draft.syncFolderPath || ''}
            onChange={(e) => onPatch('syncFolderPath', e.target.value || null)}
            placeholder="Select a shared folder (e.g. C:\Users\You\OneDrive\CloudStreamSync)"
            className="min-w-[240px] flex-1 rounded-xl border border-white/10 bg-[var(--bg-stage)] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[var(--accent-brand)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void handlePickFolder()}
            className="rounded-full bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/20"
          >
            Browse
          </button>
          <button
            type="button"
            disabled={folderBusy || !draft.syncFolderPath?.trim()}
            onClick={() => void handleFolderSyncNow()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-4 py-2 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)] disabled:opacity-50"
          >
            {folderBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Sync Now
          </button>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl bg-[var(--bg-stage)] px-4 py-3">
          <div>
            <p className="text-xs font-semibold text-white">Auto-Sync on Launch &amp; Exit</p>
            <p className="text-[11px] text-slate-400">
              Automatically merge changes from <code>cloudstream-sync.json</code> when opening or closing the app.
            </p>
          </div>
          <input
            type="checkbox"
            checked={Boolean(draft.autoSyncFolder)}
            onChange={(e) => onPatch('autoSyncFolder', e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-brand)]"
          />
        </label>

        {lastReport && (
          <p className="text-[11px] text-emerald-300">
            Last sync: {formatMergeSummary(lastReport)}
          </p>
        )}
      </div>

      {/* Zero-Account LAN Device Sync */}
      <div className="rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-bold text-white">
              <Wifi className="h-4 w-4 text-sky-400" />
              Direct LAN Device Sync (PC &harr; PC)
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Pair two computers on the same Wi-Fi with a one-time 6-digit PIN for instant two-way sync.
            </p>
          </div>
          {lanHost ? (
            <button
              type="button"
              disabled={lanBusy}
              onClick={() => void handleStopLanHost()}
              className="inline-flex items-center gap-1.5 rounded-full bg-red-500/20 px-4 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/30"
            >
              <WifiOff className="h-3.5 w-3.5" />
              Stop Host
            </button>
          ) : (
            <button
              type="button"
              disabled={lanBusy}
              onClick={() => void handleStartLanHost()}
              className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/20 px-4 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/30"
            >
              {lanBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wifi className="h-3.5 w-3.5" />}
              Host LAN Sync
            </button>
          )}
        </div>

        {lanHost && (
          <div className="space-y-3 rounded-2xl border border-sky-400/25 bg-sky-500/10 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                  Pairing Code
                </p>
                <p className="mt-0.5 font-mono text-sm font-bold text-white break-all">
                  {lanHost.qrPayload}
                </p>
                <p className="mt-1 text-[11px] text-slate-300">
                  URL: <span className="font-mono">{lanHost.url}</span> &middot; PIN:{' '}
                  <span className="font-mono font-bold text-[var(--accent-brand)]">{lanHost.pin}</span>
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy(lanHost.qrPayload, 'pairing code')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 font-semibold text-white hover:bg-white/25"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Code
                </button>
                <button
                  type="button"
                  disabled={lanBusy}
                  onClick={() => void handlePullLanIncoming()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-3 py-1.5 font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Apply Peer Updates
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <input
            type="text"
            value={peerInput}
            onChange={(e) => setPeerInput(e.target.value)}
            placeholder="cssync://192.168.1.10:12345/123456 or http://..."
            className="rounded-xl border border-white/10 bg-[var(--bg-stage)] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[var(--accent-brand)] focus:outline-none sm:col-span-7"
          />
          <input
            type="text"
            value={peerPin}
            onChange={(e) => setPeerPin(e.target.value)}
            placeholder="PIN (optional w/ cssync)"
            className="rounded-xl border border-white/10 bg-[var(--bg-stage)] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-[var(--accent-brand)] focus:outline-none sm:col-span-2"
          />
          <button
            type="button"
            disabled={lanBusy}
            onClick={() => void handleJoinLanPeer()}
            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20 disabled:opacity-50 sm:col-span-3"
          >
            {lanBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wifi className="h-3.5 w-3.5" />}
            Sync With Peer
          </button>
        </div>
      </div>

      {/* Desktop Integrations */}
      <div className="rounded-3xl border border-white/[0.06] bg-[var(--bg-sidebar)] p-6 space-y-4">
        <h3 className="text-sm font-bold text-white">Desktop Integrations</h3>
        <label className="flex items-center justify-between gap-4 cursor-pointer rounded-2xl bg-[var(--bg-stage)] px-4 py-3">
          <div>
            <p className="text-xs font-semibold text-white">Discord Rich Presence</p>
            <p className="text-[11px] text-slate-400">
              Show the movie, episode, and progress timer on your Discord status when Discord is running.
            </p>
          </div>
          <input
            type="checkbox"
            checked={draft.discordRpcEnabled}
            onChange={(e) => onPatch('discordRpcEnabled', e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-brand)]"
          />
        </label>
        <label className="flex items-center justify-between gap-4 cursor-pointer rounded-2xl bg-[var(--bg-stage)] px-4 py-3">
          <div>
            <p className="text-xs font-semibold text-white">Minimize to System Tray on Close</p>
            <p className="text-[11px] text-slate-400">
              Closing the window keeps CloudStream running in the tray with quick Play/Pause controls.
            </p>
          </div>
          <input
            type="checkbox"
            checked={draft.minimizeToTray}
            onChange={(e) => onPatch('minimizeToTray', e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-brand)]"
          />
        </label>
      </div>
    </div>
  );
}
