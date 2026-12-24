import type { QualityBadgeInfo, QualityTier } from '../utils/qualityBadge';

interface QualityBadgeProps {
  badge: QualityBadgeInfo | null | undefined;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const TIER_CLASSES: Record<QualityTier, string> = {
  ultra:
    'bg-amber-400/95 text-[#14171C] ring-1 ring-amber-200/70 shadow-sm shadow-black/40',
  high:
    'bg-emerald-500/92 text-[#061810] ring-1 ring-emerald-300/50 shadow-sm shadow-black/40',
  standard:
    'bg-sky-500/92 text-white ring-1 ring-sky-300/45 shadow-sm shadow-black/40',
  low:
    'bg-slate-800/90 text-slate-100 ring-1 ring-white/20 shadow-sm shadow-black/40',
  cam:
    'bg-rose-600/92 text-white ring-1 ring-rose-300/45 shadow-sm shadow-black/40',
};

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'px-1.5 py-[1px] text-[8px] leading-tight tracking-wide',
  sm: 'px-2 py-0.5 text-[10px] leading-tight tracking-wide',
  md: 'px-2.5 py-0.5 text-[11px] leading-tight tracking-wide',
};

export function QualityBadge({
  badge,
  size = 'sm',
  className = '',
}: QualityBadgeProps) {
  if (!badge) return null;

  return (
    <span
      title={badge.title}
      className={`inline-flex shrink-0 items-center rounded-full font-bold uppercase whitespace-nowrap backdrop-blur-md ${TIER_CLASSES[badge.tier]} ${SIZE_CLASSES[size]} ${className}`}
    >
      {badge.label}
    </span>
  );
}
