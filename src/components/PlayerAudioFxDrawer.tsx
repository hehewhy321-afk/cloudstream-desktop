import { Moon, RotateCcw, Sliders, X } from 'lucide-react';

export const EQ_PRESETS: Record<string, { label: string; bands: number[] }> = {
  flat: { label: 'Flat', bands: [0, 0, 0, 0, 0] },
  cinema: { label: 'Cinema', bands: [4, 2, -1, 2, 3] },
  voice: { label: 'Voice Boost', bands: [-2, 1, 4, 5, 1] },
  bass: { label: 'Bass Boost', bands: [6, 4, 0, 1, 2] },
  night: { label: 'Late Night', bands: [-3, 1, 3, 4, -2] },
};

const BAND_LABELS = ['60Hz', '230Hz', '910Hz', '3.6kHz', '14kHz'];

interface PlayerAudioFxDrawerProps {
  audioDelayMs: number;
  nightMode: boolean;
  eqPreset: string;
  eqBands: number[];
  onChangeDelay: (ms: number) => void;
  onToggleNightMode: (enabled: boolean) => void;
  onSelectPreset: (preset: string, bands: number[]) => void;
  onChangeBand: (index: number, db: number) => void;
  onClose: () => void;
}

export function PlayerAudioFxDrawer({
  audioDelayMs,
  nightMode,
  eqPreset,
  eqBands,
  onChangeDelay,
  onToggleNightMode,
  onSelectPreset,
  onChangeBand,
  onClose,
}: PlayerAudioFxDrawerProps) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="pointer-events-auto absolute right-6 bottom-28 z-40 w-[340px] max-w-[calc(100vw-48px)] rounded-3xl border border-white/15 bg-[#10141D]/95 p-5 text-white shadow-[0_24px_70px_rgba(0,0,0,0.85)] backdrop-blur-xl"
    >
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-[var(--accent-brand)]" />
          <h3 className="text-sm font-bold">Audio Sync &amp; Equalizer</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-white/10 p-1 text-slate-300 hover:bg-white/20"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Audio Sync Offset */}
      <div className="space-y-2 border-b border-white/10 pb-4">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-300">Audio Sync Offset</span>
          <span className="font-mono text-[var(--accent-brand)]">
            {audioDelayMs > 0 ? `+${audioDelayMs}` : audioDelayMs} ms
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onChangeDelay(Math.max(-2000, audioDelayMs - 50))}
            className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-medium hover:bg-white/20"
          >
            -50ms
          </button>
          <input
            type="range"
            min={-2000}
            max={2000}
            step={50}
            value={audioDelayMs}
            onChange={(e) => onChangeDelay(Number(e.target.value))}
            className="flex-1 accent-[var(--accent-brand)]"
          />
          <button
            type="button"
            onClick={() => onChangeDelay(Math.min(2000, audioDelayMs + 50))}
            className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-medium hover:bg-white/20"
          >
            +50ms
          </button>
          <button
            type="button"
            onClick={() => onChangeDelay(0)}
            title="Reset offset"
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Night Mode (DRC) / Dialogue Boost */}
      <button
        type="button"
        onClick={() => onToggleNightMode(!nightMode)}
        className={`mt-4 flex w-full items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left transition-colors ${
          nightMode
            ? 'border-[var(--accent-brand)]/60 bg-[var(--accent-brand)]/15'
            : 'border-white/10 bg-white/[0.04] hover:bg-white/[0.08]'
        }`}
      >
        <div className="flex items-center gap-2.5">
          <Moon
            className={`h-4 w-4 ${
              nightMode ? 'text-[var(--accent-brand)]' : 'text-slate-400'
            }`}
          />
          <div>
            <p className="text-xs font-semibold text-white">
              Night Mode (Dialogue Boost)
            </p>
            <p className="text-[10px] text-slate-400">
              Compresses loud explosions &amp; lifts quiet voices
            </p>
          </div>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
            nightMode
              ? 'bg-[var(--accent-brand)] text-[#14171C]'
              : 'bg-white/10 text-slate-400'
          }`}
        >
          {nightMode ? 'ON' : 'OFF'}
        </span>
      </button>

      {/* EQ Presets */}
      <div className="mt-4 space-y-2">
        <p className="text-[11px] font-semibold text-slate-300">EQ Preset</p>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(EQ_PRESETS).map(([key, preset]) => (
            <button
              key={key}
              type="button"
              onClick={() => onSelectPreset(key, [...preset.bands])}
              className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                eqPreset === key
                  ? 'bg-[var(--accent-brand)] text-[#14171C]'
                  : 'bg-white/10 text-slate-300 hover:bg-white/20'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* 5-Band Sliders */}
      <div className="mt-4 space-y-2">
        {BAND_LABELS.map((label, idx) => {
          const val = eqBands[idx] ?? 0;
          return (
            <div key={label} className="flex items-center gap-2 text-[10px]">
              <span className="w-10 font-mono text-slate-400">{label}</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={val}
                onChange={(e) => onChangeBand(idx, Number(e.target.value))}
                className="flex-1 accent-[var(--accent-brand)]"
              />
              <span className="w-10 text-right font-mono text-slate-200">
                {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
