import { useState, type ReactNode } from 'react';
import { Film } from 'lucide-react';
import { useProxiedImage } from '../hooks/useProxiedImage';

interface ProxiedImageProps {
  src?: string | null;
  referer?: string | null;
  alt: string;
  className?: string;
  fallback?: ReactNode;
}

export function ProxiedImage({
  src,
  referer,
  alt,
  className = '',
  fallback,
}: ProxiedImageProps) {
  const resolved = useProxiedImage(src, referer);
  const [failed, setFailed] = useState(false);

  if (!resolved || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-[var(--bg-control)] text-[var(--text-muted)] ${className}`}
      >
        {fallback ?? <Film className="h-7 w-7 opacity-40" />}
      </div>
    );
  }

  return (
    <img
      src={resolved}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
