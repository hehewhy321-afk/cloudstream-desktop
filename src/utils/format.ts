import type { LibraryStatus } from '../types/cloudstream';

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeTime(epochSecs: number): string {
  if (!epochSecs) return '';
  const now = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, now - epochSecs);
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(epochSecs * 1000).toLocaleDateString();
}

export function qualityLabel(quality?: number | null): string {
  if (!quality || quality <= 0) return 'Auto';
  if (quality >= 2160) return '4K';
  return `${quality}p`;
}

export const LIBRARY_STATUS_LABELS: Record<LibraryStatus, string> = {
  favorite: 'Favorites',
  watching: 'Watching',
  plan_to_watch: 'Plan to Watch',
  completed: 'Completed',
  on_hold: 'On Hold',
  dropped: 'Dropped',
};

function rawErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return '';
}

const ERROR_PATTERNS: Array<{ pattern: RegExp; message: string }> = [
  {
    pattern:
      /tauri runtime unavailable in browser preview/i,
    message: 'This action is only available in the CloudStream Desktop app.',
  },
  {
    pattern:
      /unknownhostexception|connectexception|noroutetohostexception|err_connection_refused|err_name_not_resolved|failed to lookup address|dns error|connection refused|network is unreachable|error sending request for url|unable to resolve host/i,
    message:
      'Could not reach this site. Check your internet connection or try switching providers.',
  },
  {
    pattern:
      /sockettimeoutexception|timeoutexception|\btimed out\b|deadline has elapsed|connect timed out|read timed out/i,
    message:
      'This site took too long to respond. Try again in a moment or switch providers.',
  },
  {
    pattern:
      /sslhandshakeexception|certpathvalidatorexception|unable to find valid certification path|tls|ssl error|certificate verify failed/i,
    message:
      'Could not establish a secure connection to this site. Try switching providers or checking your network settings.',
  },
  {
    pattern:
      /\bhttp\s*403\b|\b403\s*forbidden\b|status(?:\s+code)?\s*[:=]?\s*403\b|\bhttp\s*503\b|\b503\s*service|\bhttp\s*429\b|too many requests|cloudflare|attention required|cf-ray|captcha/i,
    message: 'This site blocked the request or is temporarily unavailable.',
  },
  {
    pattern:
      /\bhttp\s*404\b|\b404\s*not found\b|status(?:\s+code)?\s*[:=]?\s*404\b/i,
    message:
      'This content could not be found on the provider. Try searching again or switching providers.',
  },
  {
    pattern:
      /\bhttp\s*5\d\d\b|status(?:\s+code)?\s*[:=]?\s*5\d\d\b|bad gateway|internal server error/i,
    message:
      'The site is experiencing temporary server issues. Please try again later.',
  },
  {
    pattern:
      /noclassdeffounderror|classnotfoundexception|nosuchmethoderror|abstractmethoderror|nullpointerexception|indexoutofboundsexception|illegalstateexception|illegalargumentexception|jsonsyntaxexception|serializationexception|kotlinnullpointerexception|\b(?:java|kotlin|com\.lagradost)\.[a-z0-9_.]+|\n\s*at\s+[a-z0-9_.$]+\(/i,
    message:
      'This extension encountered an internal error while loading content.',
  },
  {
    pattern:
      /\bos error\b|broken pipe|sidecar\b.*\bnot running|failed to spawn|java runtime|embedded runtime|\benoent\b|\beacces\b|stream closed/i,
    message:
      'The extension runtime ran into an issue. You can restart it from Extensions Diagnostics.',
  },
];

export function extractErrorMessage(err: unknown): string {
  const raw = rawErrorText(err).trim();
  if (!raw) return 'Something went wrong. Please try again.';

  for (const entry of ERROR_PATTERNS) {
    if (entry.pattern.test(raw)) {
      return entry.message;
    }
  }

  // Strip RPC wrappers, leading Java/Rust class prefixes, stack frames, and OS error codes
  let cleaned = raw
    .replace(/^Sidecar RPC error\s*\(-?\d+\)\s*:\s*/i, '')
    .replace(/^Error\s*:\s*/i, '')
    .split(/\r?\n\s*at\s+/)[0]
    .split(/\r?\n/)[0]
    .replace(/^(?:[a-z_][\w$.]*(?:Exception|Error))\s*:\s*/i, '')
    .replace(/\s*\(os error \d+\)\s*$/i, '')
    .trim();

  if (!cleaned) {
    return 'Something went wrong. Please try again.';
  }

  // If the remaining text still looks like a raw class path or stack dump, generalize it
  if (/^(?:java|javax|kotlin|com|org|android)\.[a-z0-9_.]+$/i.test(cleaned)) {
    return 'This extension encountered an internal error while loading content.';
  }

  if (cleaned.length > 220) {
    cleaned = `${cleaned.slice(0, 217).trimEnd()}...`;
  }

  return cleaned;
}

export interface FormattedPluginError {
  summary: string;
  raw: string;
  missingSymbol?: string;
}

/**
 * Formats plugin install/load errors into a user-friendly summary while preserving
 * the raw error text (and any missing Java/Android class or method symbol) for diagnostics.
 */
export function formatPluginError(
  err: unknown,
  pluginName?: string,
): FormattedPluginError {
  const raw = rawErrorText(err).trim() || 'Unknown plugin error.';
  const prefix = pluginName ? `${pluginName}: ` : '';

  const noClassMatch = raw.match(
    /(?:NoClassDefFoundError|ClassNotFoundException)\s*:\s*([^\r\n]+)/i,
  );
  if (noClassMatch?.[1]) {
    const sym = noClassMatch[1].trim().replace(/\//g, '.');
    return {
      summary: `${prefix}Requires an unshimmed CloudStream/Android class (${sym}).`,
      raw,
      missingSymbol: sym,
    };
  }

  const noMethodMatch = raw.match(/NoSuchMethodError\s*:\s*'?([^'\r\n]+)'?/i);
  if (noMethodMatch?.[1]) {
    const sym = noMethodMatch[1].trim();
    return {
      summary: `${prefix}Requires an unshimmed CloudStream/Android method (${sym}).`,
      raw,
      missingSymbol: sym,
    };
  }

  if (/InvocationTargetException/i.test(raw)) {
    return {
      summary: `${prefix}Plugin failed during initialization. Copy diagnostics or check Engine Logs.`,
      raw,
    };
  }

  return {
    summary: `${prefix}${extractErrorMessage(err)}`,
    raw,
  };
}
