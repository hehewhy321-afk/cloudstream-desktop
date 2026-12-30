import { Camera, Moon, RotateCcw, Sparkles, X } from 'lucide-react';
import type { VideoShaderPreset } from '../types/cloudstream';

export type AspectCropMode = 'off' | 'ultrawide_21_9' | 'zoom_fill' | 'stretch_16_9';
export type SleepTimerMode = 'off' | '15' | '30' | '45' | '60' | 'eoe';

export interface VideoEqState {
  brightness: number;
  contrast: number;
  saturation: number;
  gamma: number;
  hue: number;
}

export const DEFAULT_VIDEO_EQ: VideoEqState = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  gamma: 0,
  hue: 0,
};

interface PlayerVideoFxDrawerProps {
  nativeActive: boolean;
  shaderPreset: VideoShaderPreset;
  videoEq: VideoEqState;
  deinterlace: boolean;
  aspectCrop: AspectCropMode;
  sleepTimerMode: SleepTimerMode;
  sleepRemainingLabel: string | null;
  onChangeShader: (preset: VideoShaderPreset) => void;
  onChangeEq: (next: VideoEqState) => void;
  onChangeDeinterlace: (on: boolean) => void;
  onChangeAspectCrop: (mode: AspectCropMode) => void;
  onChangeSleepTimer: (mode: SleepTimerMode) => void;
  onScreenshot: () => void;
  onClose: () => void;
}

const SHADER_PRESETS: Array<{ id: VideoShaderPreset; label: string; desc: string }> = [
  { id: 'none', label: 'Off', desc: 'Original' },
  { id: 'anime4k_fast', label: 'Anime4K Fast', desc: 'Crisp lines' },
  { id: 'anime4k_hq', label: 'Anime4K HQ', desc: 'High clarity' },
  { id: 'fsrcnnx_sharp', label: 'Cinema Sharp', desc: 'CAS upscale' },
];

const CROP_MODES: Array<{ id: AspectCropMode; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'ultrawide_21_9', label: '21:9 Crop' },
  { id: 'zoom_fill', label: 'Zoom Fill' },
  { id: 'stretch_16_9', label: '16:9' },
];

const SLEEP_OPTIONS: Array<{ id: SleepTimerMode; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: '15', label: '15m' },
  { id: '30', label: '30m' },
  { id: '45', label: '45m' },
  { id: '60', label: '60m' },
  { id: 'eoe', label: 'End of Ep' },
];

export function PlayerVideoFxDrawer({
  nativeActive,
  shaderPreset,
  videoEq,
  deinterlace,
  aspectCrop,
  sleepTimerMode,
  sleepRemainingLabel,
  onChangeShader,
  onChangeEq,
  onChangeDeinterlace,
  onChangeAspectCrop,
  onChangeSleepTimer,
  onScreenshot,
  onClose,
}: PlayerVideoFxDrawerProps) {
  const sliders: Array<{ key: keyof VideoEqState; label: string }> = [
    { key: 'brightness', label: 'Brightness' },
    { key: 'contrast', label: 'Contrast' },
    { key: 'saturation', label: 'Saturation' },
    { key: 'gamma', label: 'Gamma' },
    { key: 'hue', label: 'Hue' },
  ];

  const hasEqChanges =
    videoEq.brightness !== 0 ||
    videoEq.contrast !== 0 ||
    videoEq.saturation !== 0 ||
    videoEq.gamma !== 0 ||
    videoEq.hue !== 0;

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 bottom-12 z-40 w-[330px] max-w-[92vw] rounded-2xl border border-white/15 bg-[#12151C]/95 p-4 text-xs text-white shadow-2xl backdrop-blur-xl"
    >
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-bold">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
          Video Upscaling &amp; Controls
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* GPU Upscaling Shaders */}
      <div className="mb-3.5 space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
          <span>GPU Upscaling Shader</span>
          {!nativeActive && <span className="text-amber-300">Native 4K only</span>}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {SHADER_PRESETS.map((p) => {
            const active = shaderPreset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                disabled={!nativeActive && p.id !== 'none'}
                onClick={() => onChangeShader(p.id)}
                className={`rounded-xl border px-2.5 py-1.5 text-left transition-colors disabled:opacity-40 ${
                  active
                    ? 'border-[var(--accent-brand)] bg-[var(--accent-brand)]/20 text-[var(--accent-brand)]'
                    : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/10'
                }`}
              >
                <div className="text-[11px] font-semibold">{p.label}</div>
                <div className="text-[9.5px] opacity-70">{p.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Picture Controls */}
      <div className="mb-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Picture Controls
          </span>
          {hasEqChanges && (
            <button
              type="button"
              onClick={() => onChangeEq(DEFAULT_VIDEO_EQ)}
              className="inline-flex items-center gap-1 text-[10px] text-[var(--accent-brand)] hover:underline"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              Reset
            </button>
          )}
        </div>
        {sliders.map(({ key, label }) => (
          <div key={key} className="flex items-center gap-2">
            <span className="w-16 text-[11px] text-slate-300">{label}</span>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              value={videoEq[key]}
              onChange={(e) => onChangeEq({ ...videoEq, [key]: Number(e.target.value) })}
              className="h-1 flex-1 cursor-pointer accent-[#F5B82E]"
            />
            <span className="w-7 text-right font-mono text-[10px] text-slate-300">
              {videoEq[key] > 0 ? `+${videoEq[key]}` : videoEq[key]}
            </span>
          </div>
        ))}
      </div>

      {/* Deinterlace & 21:9 Crop */}
      <div className="mb-3.5 space-y-2">
        <div className="flex items-center justify-between rounded-xl bg-white/[0.04] px-3 py-2">
          <span className="text-[11px] font-medium text-slate-200">Deinterlace</span>
          <input
            type="checkbox"
            disabled={!nativeActive}
            checked={deinterlace}
            onChange={(e) => onChangeDeinterlace(e.target.checked)}
            className="h-3.5 w-3.5 accent-[#F5B82E]"
          />
        </div>
        <div className="space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Aspect &amp; 21:9 Black-Bar Crop
          </span>
          <div className="grid grid-cols-4 gap-1">
            {CROP_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeAspectCrop(m.id)}
                className={`rounded-lg py-1 text-[10px] font-semibold transition-colors ${
                  aspectCrop === m.id
                    ? 'bg-[var(--accent-brand)] text-[#14171C]'
                    : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.14]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Sleep Timer */}
      <div className="mb-3 space-y-1">
        <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Moon className="h-3 w-3" />
            Sleep Timer
          </span>
          {sleepRemainingLabel && (
            <span className="font-mono text-[var(--accent-brand)]">{sleepRemainingLabel}</span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {SLEEP_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeSleepTimer(opt.id)}
              className={`rounded-lg py-1 text-[10px] font-semibold transition-colors ${
                sleepTimerMode === opt.id
                  ? 'bg-[var(--accent-brand)] text-[#14171C]'
                  : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.14]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Clean Frame Screenshot */}
      <button
        type="button"
        onClick={onScreenshot}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-white/10 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/20"
      >
        <Camera className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
        Take Clean Screenshot (F12)
      </button>
    </div>
  );
}
