import { useState } from 'react';
import { Check, Lock, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type { UserProfile } from '../types/cloudstream';
import { extractErrorMessage } from '../utils/format';

const AVATAR_COLORS = ['#F5B82E', '#22C55E', '#38BDF8', '#A855F7', '#F43F5E', '#FB923C'];
const AVATAR_EMOJIS = ['🎬', '🍿', '🚀', '🧸', '🎧', '🌟', '🎮', '🐉'];

export function ProfileSwitcherModal() {
  const {
    profileModalOpen,
    setProfileModalOpen,
    profiles,
    activeProfile,
    refreshProfiles,
    switchProfile,
    notify,
  } = useApp();

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState(AVATAR_COLORS[2]);
  const [emoji, setEmoji] = useState(AVATAR_EMOJIS[1]);
  const [isKids, setIsKids] = useState(false);
  const [pin, setPin] = useState('');
  const [pinPromptFor, setPinPromptFor] = useState<UserProfile | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  if (!profileModalOpen) return null;

  const handleSelectProfile = async (profile: UserProfile) => {
    if (profile.pin && profile.pin.trim() && profile.id !== activeProfile?.id) {
      setPinPromptFor(profile);
      setPinDraft('');
      setPinError(null);
      return;
    }
    await switchProfile(profile.id);
    setProfileModalOpen(false);
  };

  const handleVerifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinPromptFor) return;
    if (pinDraft.trim() !== (pinPromptFor.pin ?? '').trim()) {
      setPinError('Incorrect PIN');
      return;
    }
    await switchProfile(pinPromptFor.id);
    setPinPromptFor(null);
    setProfileModalOpen(false);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const profile: UserProfile = {
        id: `prof-${Date.now()}`,
        name: trimmed,
        avatarColor: color,
        avatarEmoji: emoji,
        isKids,
        pin: pin.trim() || null,
        createdAt: Math.floor(Date.now() / 1000),
      };
      await api.saveProfile(profile);
      await refreshProfiles();
      setCreating(false);
      setName('');
      setPin('');
      setIsKids(false);
      notify(`Created profile "${trimmed}"`, 'success');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleDelete = async (profile: UserProfile) => {
    if (profile.id === 'default') return;
    try {
      await api.deleteProfile(profile.id);
      await refreshProfiles();
      if (activeProfile?.id === profile.id) {
        await switchProfile('default');
      }
      notify(`Deleted profile "${profile.name}"`, 'info');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={() => setProfileModalOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-3xl border border-white/15 bg-[#12161F] p-6 text-white shadow-2xl"
      >
        <div className="mb-5 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Who&apos;s Watching?</h2>
            <p className="text-xs text-slate-400">
              Separate watch history, favorites, collections, and Kids Mode filtering.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setProfileModalOpen(false)}
            className="rounded-full p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {pinPromptFor ? (
          <form onSubmit={handleVerifyPin} className="space-y-4 py-4">
            <p className="text-sm font-medium text-center">
              Enter PIN for <span className="text-[var(--accent-brand)]">{pinPromptFor.name}</span>
            </p>
            <input
              type="password"
              maxLength={8}
              value={pinDraft}
              onChange={(e) => setPinDraft(e.target.value)}
              placeholder="PIN"
              autoFocus
              className="mx-auto block w-40 rounded-xl border border-white/15 bg-black/40 px-4 py-2 text-center tracking-widest text-white focus:border-[var(--accent-brand)] focus:outline-none"
            />
            {pinError && <p className="text-center text-xs text-rose-400">{pinError}</p>}
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => setPinPromptFor(null)}
                className="rounded-full bg-white/10 px-4 py-2 text-xs font-medium text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-full bg-[var(--accent-brand)] px-5 py-2 text-xs font-semibold text-[#14171C]"
              >
                Unlock
              </button>
            </div>
          </form>
        ) : creating ? (
          <form onSubmit={handleCreate} className="space-y-4">
            <div>
              <label className="text-[11px] font-semibold text-slate-400">Profile Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Kids, Alex, Late Night"
                autoFocus
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3.5 py-2 text-sm text-white focus:border-[var(--accent-brand)] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {AVATAR_EMOJIS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => setEmoji(em)}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl text-lg transition-all ${
                    emoji === em
                      ? 'bg-[var(--accent-brand)]/25 ring-2 ring-[var(--accent-brand)]'
                      : 'bg-white/[0.06] hover:bg-white/[0.12]'
                  }`}
                >
                  {em}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              {AVATAR_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setColor(hex)}
                  style={{ backgroundColor: hex }}
                  className={`h-7 w-7 rounded-full transition-transform ${
                    color === hex ? 'scale-110 ring-2 ring-white' : 'opacity-70 hover:opacity-100'
                  }`}
                />
              ))}
            </div>

            <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
              <div>
                <p className="text-xs font-semibold text-white">Kids Mode</p>
                <p className="text-[11px] text-slate-400">
                  Hides NSFW providers and filters to Family/Animation content.
                </p>
              </div>
              <input
                type="checkbox"
                checked={isKids}
                onChange={(e) => setIsKids(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent-brand)]"
              />
            </div>

            <div>
              <label className="text-[11px] font-semibold text-slate-400">
                Optional PIN (leaves profile unlocked if blank)
              </label>
              <input
                type="password"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="4-digit PIN"
                className="mt-1 w-40 rounded-xl border border-white/15 bg-black/30 px-3.5 py-2 text-sm text-white focus:border-[var(--accent-brand)] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-full bg-white/10 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-white/15"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-full bg-[var(--accent-brand)] px-5 py-2 text-xs font-semibold text-[#14171C] hover:bg-[var(--accent-brand-hover)]"
              >
                Create Profile
              </button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {profiles.map((prof) => {
              const selected = prof.id === activeProfile?.id;
              return (
                <div
                  key={prof.id}
                  className={`group relative rounded-2xl border p-4 text-center transition-all ${
                    selected
                      ? 'border-[var(--accent-brand)] bg-[var(--accent-brand)]/10'
                      : 'border-white/10 bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.06]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleSelectProfile(prof)}
                    className="flex w-full flex-col items-center gap-2.5"
                  >
                    <div
                      style={{ backgroundColor: prof.avatarColor }}
                      className="flex h-14 w-14 items-center justify-center rounded-2xl text-2xl shadow-lg"
                    >
                      {prof.avatarEmoji}
                    </div>
                    <div className="space-y-0.5">
                      <p className="flex items-center justify-center gap-1 text-xs font-bold text-white">
                        <span className="truncate">{prof.name}</span>
                        {prof.pin && <Lock className="h-3 w-3 text-slate-400" />}
                      </p>
                      {prof.isKids && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <ShieldCheck className="h-2.5 w-2.5" />
                          Kids
                        </span>
                      )}
                      {selected && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--accent-brand)]">
                          <Check className="h-2.5 w-2.5" />
                          Active
                        </span>
                      )}
                    </div>
                  </button>

                  {prof.id !== 'default' && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(prof)}
                      title="Delete profile"
                      className="absolute top-2 right-2 rounded-full p-1 text-slate-500 opacity-0 transition-opacity hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex min-h-[132px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/20 bg-transparent text-slate-300 transition-colors hover:border-[var(--accent-brand)] hover:text-white"
            >
              <Plus className="h-6 w-6" />
              <span className="text-xs font-semibold">Add Profile</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
