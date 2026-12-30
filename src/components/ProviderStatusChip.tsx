import { AlertCircle, CheckCircle2, HelpCircle, Loader2, MinusCircle } from 'lucide-react';
import type { ProviderHealthStatus } from '../types/cloudstream';

interface ProviderStatusChipProps {
  health?: ProviderHealthStatus | null;
  checking?: boolean;
  unloaded?: boolean;
  compact?: boolean;
  onClick?: () => void;
}

export function ProviderStatusChip({
  health,
  checking = false,
  unloaded = false,
  compact = false,
  onClick,
}: ProviderStatusChipProps) {
  let label = 'Untested';
  let title = 'Click to test if this provider is working';
  let className =
    'border-white/10 bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]';
  let icon = <HelpCircle className="h-3 w-3 shrink-0" />;

  if (checking) {
    label = 'Checking';
    title = 'Testing provider response...';
    className = 'border-sky-400/30 bg-sky-500/15 text-sky-300';
    icon = <Loader2 className="h-3 w-3 shrink-0 animate-spin" />;
  } else if (unloaded) {
    label = 'Not Loaded';
    title = 'Plugin failed to register a provider in the runtime';
    className = 'border-rose-500/35 bg-rose-500/15 text-rose-300';
    icon = <AlertCircle className="h-3 w-3 shrink-0" />;
  } else if (health?.status === 'working') {
    label = compact ? 'Working' : `Working · ${health.latencyMs}ms`;
    title = `Working (${health.itemCount} items in ${health.latencyMs}ms)`;
    className = 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300';
    icon = <CheckCircle2 className="h-3 w-3 shrink-0" />;
  } else if (health?.status === 'empty') {
    label = 'Empty';
    title = health.message || 'Returned 0 items (site may be blocked or down)';
    className = 'border-amber-500/35 bg-amber-500/15 text-amber-300';
    icon = <MinusCircle className="h-3 w-3 shrink-0" />;
  } else if (health?.status === 'error') {
    label = 'Error';
    title = health.message || 'Provider returned an error';
    className = 'border-rose-500/35 bg-rose-500/15 text-rose-300';
    icon = <AlertCircle className="h-3 w-3 shrink-0" />;
  }

  if (compact) {
    const dotClass = checking
      ? 'bg-sky-400 animate-pulse'
      : unloaded || health?.status === 'error'
      ? 'bg-rose-400'
      : health?.status === 'working'
      ? 'bg-emerald-400'
      : health?.status === 'empty'
      ? 'bg-amber-400'
      : 'bg-slate-500';
    return (
      <span
        title={title}
        aria-label={label}
        className={`inline-block h-2 w-2 shrink-0 rounded-full ${dotClass}`}
      />
    );
  }

  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      title={title}
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${className} ${
        onClick ? 'cursor-pointer' : ''
      }`}
    >
      {icon}
      <span>{label}</span>
    </Tag>
  );
}
