import { useEffect, useRef, useState } from 'react';
import { Heart, Play, Star } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { SearchItem } from '../types/cloudstream';
import { resolveQualityBadge } from '../utils/qualityBadge';
import { HoverPreviewPopover } from './HoverPreviewPopover';
import { ProxiedImage } from './ProxiedImage';
import { QualityBadge } from './QualityBadge';

interface MediaCardProps {
  item: SearchItem;
  onSelect: (item: SearchItem) => void;
  showProviderBadge?: boolean;
  compact?: boolean;
}

export function MediaCard({
  item,
  onSelect,
  showProviderBadge = false,
  compact = false,
}: MediaCardProps) {
  const { settings, library, toggleLibraryBookmark } = useApp();
  const isFavorited = library.some(
    (entry) => entry.apiName === item.apiName && entry.url === item.url,
  );

  const cardRef = useRef<HTMLButtonElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [previewRect, setPreviewRect] = useState<DOMRect | null>(null);

  const clearTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!previewRect) return;
    const onScroll = () => setPreviewRect(null);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [previewRect]);

  useEffect(() => () => clearTimers(), []);

  const handleMouseEnter = () => {
    if (!settings.hoverPreviewsEnabled) return;
    if (window.matchMedia && !window.matchMedia('(hover: hover)').matches) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (openTimerRef.current === null && !previewRect) {
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        const rect = cardRef.current?.getBoundingClientRect();
        if (rect && rect.width > 0) setPreviewRect(rect);
      }, 550);
    }
  };

  const handleMouseLeave = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (previewRect) {
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setPreviewRect(null);
      }, 180);
    }
  };

  const referer =
    item.posterHeaders?.Referer ??
    item.posterHeaders?.referer ??
    undefined;

  const compactWidthClass =
    settings.posterSize === 'compact'
      ? 'w-[136px]'
      : settings.posterSize === 'large'
      ? 'w-[184px]'
      : 'w-[158px]';

  const hasRating =
    settings.showRatings && item.rating != null && item.rating > 0;
  const qualityBadge = settings.showQualityBadges
    ? resolveQualityBadge(item.quality, item.name, item.url, item.apiName)
    : null;

  return (
    <>
      <button
        ref={cardRef}
        type="button"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={() => {
          clearTimers();
          setPreviewRect(null);
          onSelect(item);
        }}
        className={`group relative flex flex-col text-left focus:outline-none ${
          compact ? `${compactWidthClass} shrink-0` : 'w-full'
        }`}
      >
        <div className="keep-dark-overlay relative aspect-[2/3] w-full overflow-hidden rounded-2xl bg-[var(--bg-card)] shadow-lg ring-1 ring-white/[0.06] transition-all duration-200 group-hover:-translate-y-1 group-hover:ring-white/25">
          <ProxiedImage
            src={item.posterUrl}
            referer={referer}
            alt={item.name}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />

          {/* Clean top-left Quality Badge Pill */}
          {settings.showQualityBadges && (qualityBadge || item.dubStatus) && (
            <div className="pointer-events-none absolute top-2.5 left-2.5 right-10 z-10 flex flex-wrap items-center gap-1">
              <QualityBadge badge={qualityBadge} size="sm" />
              {item.dubStatus && (
                <span className="rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand)] backdrop-blur-md ring-1 ring-white/15">
                  {item.dubStatus}
                </span>
              )}
            </div>
          )}

          {/* Top-right Favorite Heart Toggle (appears on hover or when saved) */}
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              toggleLibraryBookmark(item);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                toggleLibraryBookmark(item);
              }
            }}
            aria-label={isFavorited ? 'Remove from Favorites' : 'Add to Favorites'}
            title={isFavorited ? 'Remove from Favorites' : 'Add to Favorites'}
            className={`absolute top-2.5 right-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-full backdrop-blur-md transition-all hover:scale-110 ${
              isFavorited
                ? 'bg-[#EF4444] text-white opacity-100 shadow-md'
                : 'bg-black/55 text-white/90 opacity-0 group-hover:opacity-100 hover:bg-black/75'
            }`}
          >
            <Heart className={`h-3.5 w-3.5 ${isFavorited ? 'fill-current' : ''}`} />
          </span>

          {/* Subtle Hover Scrim + Frosted Play Circle */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-gradient-to-t from-black/70 via-black/15 to-transparent opacity-0 transition-opacity duration-200 group-hover:opacity-100">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/25 text-white shadow-lg backdrop-blur-md transition-transform duration-200 group-hover:scale-105">
              <Play className="h-5 w-5 fill-current pl-0.5" />
            </div>
          </div>

          {showProviderBadge && item.apiName && item.apiName !== '__unified__' && (
            <div className="pointer-events-none absolute bottom-2.5 left-2.5">
              <span className="max-w-[130px] truncate rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-md">
                {item.apiName}
              </span>
            </div>
          )}
        </div>

        {/* Minimal Title & Year • ★ Rating */}
        <div className="mt-2 px-0.5">
          <p className="line-clamp-1 text-[13px] font-semibold leading-snug text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent-brand)]">
            {item.name}
          </p>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
            {item.year ? <span>{item.year}</span> : <span>{item.tvType}</span>}
            {hasRating && (
              <>
                <span className="text-[var(--text-muted)]">•</span>
                <span className="inline-flex items-center gap-1 font-medium text-white">
                  <Star className="h-3 w-3 fill-[#F5B82E] text-[#F5B82E]" />
                  {item.rating!.toFixed(1)}
                </span>
              </>
            )}
          </div>
        </div>
      </button>

      {previewRect && (
        <HoverPreviewPopover
          item={item}
          anchorRect={previewRect}
          onMouseEnter={() => {
            if (closeTimerRef.current !== null) {
              window.clearTimeout(closeTimerRef.current);
              closeTimerRef.current = null;
            }
          }}
          onMouseLeave={handleMouseLeave}
          onClose={() => {
            clearTimers();
            setPreviewRect(null);
          }}
          onPlay={() => onSelect(item)}
          onDetails={() => onSelect(item)}
        />
      )}
    </>
  );
}
