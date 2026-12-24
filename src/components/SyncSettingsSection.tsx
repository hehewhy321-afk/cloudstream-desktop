import { ShieldCheck, UserCircle2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { AppSettings } from '../types/cloudstream';

interface SyncSettingsSectionProps {
  draft: AppSettings;
  onPatch: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

export function SyncSettingsSection({ draft, onPatch }: SyncSettingsSectionProps) {
  const { activeProfile, setProfileModalOpen } = useApp();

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
