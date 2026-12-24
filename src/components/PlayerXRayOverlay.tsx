import { Film, ScanEye, Star, Users, X } from 'lucide-react';
import type { EnrichedMediaMetadata } from '../types/cloudstream';
import { ProxiedImage } from './ProxiedImage';

interface PlayerXRayOverlayProps {
  visible: boolean;
  title: string;
  episodeName?: string | null;
  meta: EnrichedMediaMetadata | null;
  onClose: () => void;
}

export function PlayerXRayOverlay({
  visible,
  title,
  episodeName,
  meta,
  onClose,
}: PlayerXRayOverlayProps) {
  if (!visible || !meta) return null;

  const hasInfo =
    meta.actors.length > 0 || Boolean(meta.director) || Boolean(meta.description);
  if (!hasInfo) return null;

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="pointer-events-auto absolute top-20 left-6 z-30 w-[340px] max-w-[calc(100vw-48px)] max-h-[calc(100vh-200px)] overflow-y-auto rounded-3xl border border-white/15 bg-[#0B0F17]/90 p-5 text-white shadow-[0_24px_70px_rgba(0,0,0,0.8)] backdrop-blur-xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand)]/20 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--accent-brand)]">
            <ScanEye className="h-3 w-3" />
            X-Ray
          </span>
          <h3 className="mt-1.5 text-base font-bold leading-snug text-white">
            {title}
          </h3>
          {episodeName && (
            <p className="text-[11px] text-slate-300">{episodeName}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close X-Ray (X)"
          className="rounded-full bg-white/10 p-1.5 text-slate-300 hover:bg-white/20 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Meta pills */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
        {meta.rating && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-300">
            <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
            {meta.rating}
          </span>
        )}
        {meta.duration && (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5">
            <Film className="h-3 w-3" />
            {meta.duration} min
          </span>
        )}
        {meta.genres.slice(0, 3).map((g) => (
          <span key={g} className="rounded-full bg-white/10 px-2 py-0.5">
            {g}
          </span>
        ))}
      </div>

      {meta.director && (
        <p className="mt-3 text-[11px] text-slate-300">
          <span className="font-semibold text-slate-400">Director:</span>{' '}
          {meta.director}
        </p>
      )}

      {meta.description && (
        <p className="mt-2.5 line-clamp-3 text-xs leading-relaxed text-slate-300">
          {meta.description}
        </p>
      )}

      {meta.actors.length > 0 && (
        <div className="mt-4 space-y-2.5">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            <Users className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
            Cast &amp; Roles
          </p>
          <div className="grid grid-cols-1 gap-2">
            {meta.actors.slice(0, 8).map((actor) => (
              <div
                key={actor.name}
                className="flex items-center gap-2.5 rounded-xl bg-white/[0.05] p-2"
              >
                <div className="h-9 w-9 shrink-0 overflow-hidden rounded-full bg-white/10">
                  {actor.imageUrl ? (
                    <ProxiedImage
                      src={actor.imageUrl}
                      alt={actor.name}
                      className="h-full w-full object-cover object-top"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs font-bold text-slate-300">
                      {actor.name.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-white">
                    {actor.name}
                  </p>
                  {actor.role && (
                    <p className="truncate text-[10px] text-slate-400">
                      as {actor.role}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
