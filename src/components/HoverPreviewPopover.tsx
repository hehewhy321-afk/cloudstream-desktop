import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderPlus, Heart, Info, Play, Star } from 'lucide-react';
import * as api from '../api/tauri';
import { useApp } from '../context/AppContext';
import type { EnrichedMediaMetadata, SearchItem } from '../types/cloudstream';
import { resolveQualityBadge } from '../utils/qualityBadge';
import { ProxiedImage } from './ProxiedImage';
import { QualityBadge } from './QualityBadge';

const META_PREVIEW_CACHE = new Map<string, EnrichedMediaMetadata | null>();

interface HoverPreviewPopoverProps {
  item: SearchItem;
  anchorRect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onClose: () => void;
  onPlay: () => void;
  onDetails: () => void;
}

export function HoverPreviewPopover({
  item,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  onClose,
  onPlay,
  onDetails,
}: HoverPreviewPopoverProps) {
  const {
    settings,
    library,
    toggleLibraryBookmark,
    collections,
    addItemToCollection,
  } = useApp();
  const [meta, setMeta] = useState<EnrichedMediaMetadata | null>(() => {
    const key = `${item.name.toLowerCase()}|${item.year ?? ''}`;
    return META_PREVIEW_CACHE.get(key) ?? null;
  });
  const [colMenuOpen, setColMenuOpen] = useState(false);

  useEffect(() => {
    const key = `${item.name.toLowerCase()}|${item.year ?? ''}`;
    if (META_PREVIEW_CACHE.has(key)) {
      setMeta(META_PREVIEW_CACHE.get(key) ?? null);
      return;
    }
    let cancelled = false;
    api
      .enrichMediaMetadata({
        title: item.name,
        year: item.year ?? undefined,
        tvType: item.tvType ?? undefined,
      })
      .then((res) => {
        META_PREVIEW_CACHE.set(key, res);
        if (!cancelled) setMeta(res);
      })
      .catch(() => {
        META_PREVIEW_CACHE.set(key, null);
      });
    return () => {
      cancelled = true;
    };
  }, [item.name, item.tvType, item.year]);

  const width = 308;
  const estHeight = 290;
  const pad = 12;
  const left = Math.max(
    pad,
    Math.min(
      window.innerWidth - width - pad,
      anchorRect.left + anchorRect.width / 2 - width / 2,
    ),
  );
  const top = Math.max(
    pad,
    Math.min(
      window.innerHeight - estHeight - pad,
      anchorRect.top - 18,
    ),
  );

  const isFav = library.some(
    (entry) => entry.apiName === item.apiName && entry.url === item.url,
  );
  const qualityBadge = settings.showQualityBadges
    ? resolveQualityBadge(item.quality, item.name, item.url, item.apiName)
    : null;
  const referer =
    item.posterHeaders?.Referer ?? item.posterHeaders?.referer ?? undefined;
  const heroArt = meta?.backdropUrl ?? item.posterUrl;
  const ratingText =
    item.rating && item.rating > 0
      ? item.rating.toFixed(1)
      : meta?.rating ?? null;

  return createPortal(
    <div
      style={{ top, left, width }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-50 overflow-hidden rounded-2xl border border-white/15 bg-[#151922]/98 text-white shadow-[0_24px_64px_rgba(0,0,0,0.8)] backdrop-blur-xl transition-all duration-150"
    >
      {/* 16:9 Artwork Preview */}
      <button
        type="button"
        onClick={() => {
          onClose();
          onDetails();
        }}
        className="relative block aspect-video w-full overflow-hidden bg-black/50 text-left"
      >
        <ProxiedImage
          src={heroArt}
          referer={meta?.backdropUrl ? undefined : referer}
          alt={item.name}
          className="h-full w-full object-cover"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#151922] via-transparent to-black/25" />
        <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
          <QualityBadge badge={qualityBadge} size="xs" />
        </div>
        {ratingText && (
          <div className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-amber-300 backdrop-blur-md">
            <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
            {ratingText}
          </div>
        )}
      </button>

      {/* Info & Quick Actions */}
      <div className="space-y-2.5 p-3.5 pt-2">
        <div>
          <p className="line-clamp-1 text-sm font-bold text-white">{item.name}</p>
          <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
            {[
              item.year ?? null,
              meta?.duration ? `${meta.duration}m` : null,
              ...(meta?.genres?.slice(0, 2) ?? [item.tvType]),
            ]
              .filter(Boolean)
              .join(' • ')}
          </p>
        </div>

        {meta?.description && (
          <p className="line-clamp-2 text-[11px] leading-relaxed text-slate-300">
            {meta.description}
          </p>
        )}

        <div className="relative flex items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => {
              onClose();
              onPlay();
            }}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-3 py-1.5 text-xs font-semibold text-[#14171C] transition-colors hover:bg-[var(--accent-brand-hover)]"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            Play
          </button>

          <button
            type="button"
            onClick={() => toggleLibraryBookmark(item)}
            title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
            className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${
              isFav
                ? 'border-red-500/40 bg-red-500/20 text-red-400'
                : 'border-white/15 bg-white/[0.06] text-slate-200 hover:bg-white/[0.14]'
            }`}
          >
            <Heart className={`h-3.5 w-3.5 ${isFav ? 'fill-current' : ''}`} />
          </button>

          {collections.length > 0 && (
            <button
              type="button"
              onClick={() => setColMenuOpen((o) => !o)}
              title="Add to Collection"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-slate-200 transition-colors hover:bg-white/[0.14]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onClose();
              onDetails();
            }}
            title="More Info"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-slate-200 transition-colors hover:bg-white/[0.14]"
          >
            <Info className="h-3.5 w-3.5" />
          </button>

          {colMenuOpen && (
            <div className="absolute right-0 bottom-10 z-20 w-44 rounded-xl border border-white/15 bg-[#10141C] p-1 shadow-2xl">
              {collections.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    void addItemToCollection(c.id, item);
                    setColMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] text-slate-200 hover:bg-white/10"
                >
                  <span>{c.emoji}</span>
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
