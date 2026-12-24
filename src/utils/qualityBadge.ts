export type QualityTier = 'ultra' | 'high' | 'standard' | 'low' | 'cam';

export interface QualityBadgeInfo {
  label: string;
  tier: QualityTier;
  title: string;
}

const KNOWN_QUALITY_KEY = 'cs_known_quality_v1';
const MAX_KNOWN_QUALITY_ENTRIES = 300;

const ENUM_QUALITY_MAP: Record<string, QualityBadgeInfo> = {
  fourk: { label: '4K', tier: 'ultra', title: '4K Ultra HD (2160p)' },
  uhd: { label: '4K UHD', tier: 'ultra', title: 'Ultra HD (2160p)' },
  hdr: { label: 'HDR', tier: 'ultra', title: 'High Dynamic Range' },
  blueray: { label: 'BluRay', tier: 'high', title: 'Blu-ray Disc Rip' },
  bluray: { label: 'BluRay', tier: 'high', title: 'Blu-ray Disc Rip' },
  fhd: { label: '1080p', tier: 'high', title: 'Full HD (1080p)' },
  webdl: { label: 'WEB-DL', tier: 'standard', title: 'Web Download' },
  webrip: { label: 'WEB', tier: 'standard', title: 'Web Rip / WEB-DL' },
  hd: { label: 'HD', tier: 'standard', title: 'High Definition (720p)' },
  sdr: { label: 'HD', tier: 'standard', title: 'Standard Dynamic Range HD' },
  hq: { label: 'HQ', tier: 'standard', title: 'High Quality' },
  dvdrip: { label: 'DVDRip', tier: 'low', title: 'DVD Rip' },
  dvd: { label: 'DVD', tier: 'low', title: 'DVD Quality' },
  sd: { label: 'SD', tier: 'low', title: 'Standard Definition (480p)' },
  hdcam: { label: 'CamHD', tier: 'cam', title: 'HD Camera Recording' },
  hdts: { label: 'HDTS', tier: 'cam', title: 'HD Telesync Recording' },
  camrip: { label: 'CamRip', tier: 'cam', title: 'Camera Rip' },
  cam: { label: 'CAM', tier: 'cam', title: 'Theater Camera Recording' },
  tsync: { label: 'TS', tier: 'cam', title: 'Telesync Recording' },
  telesync: { label: 'TS', tier: 'cam', title: 'Telesync Recording' },
  telecine: { label: 'TC', tier: 'cam', title: 'Telecine Recording' },
  workprint: { label: 'WP', tier: 'cam', title: 'Workprint Copy' },
};

let knownQualityCache: Record<string, string> | null = null;

function loadKnownQualityCache(): Record<string, string> {
  if (knownQualityCache) return knownQualityCache;
  try {
    const raw = localStorage.getItem(KNOWN_QUALITY_KEY);
    if (!raw) {
      knownQualityCache = {};
      return knownQualityCache;
    }
    const parsed = JSON.parse(raw) as Record<string, string>;
    knownQualityCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    knownQualityCache = {};
  }
  return knownQualityCache;
}

export function recordKnownMediaQuality(
  apiName: string | null | undefined,
  url: string | null | undefined,
  maxHeight: number,
): void {
  if (!apiName || !url || !Number.isFinite(maxHeight) || maxHeight <= 0) return;
  const tag =
    maxHeight >= 2160
      ? 'FourK'
      : maxHeight >= 1080
      ? 'FHD'
      : maxHeight >= 720
      ? 'HD'
      : maxHeight >= 480
      ? 'SD'
      : '';
  if (!tag) return;
  const cache = loadKnownQualityCache();
  const key = `${apiName}::${url}`;
  if (cache[key] === tag) return;
  cache[key] = tag;
  const keys = Object.keys(cache);
  if (keys.length > MAX_KNOWN_QUALITY_ENTRIES) {
    for (const k of keys.slice(0, keys.length - MAX_KNOWN_QUALITY_ENTRIES)) {
      delete cache[k];
    }
  }
  try {
    localStorage.setItem(KNOWN_QUALITY_KEY, JSON.stringify(cache));
  } catch {
    // ignore quota errors
  }
}

export function getKnownMediaQuality(
  apiName?: string | null,
  url?: string | null,
): QualityBadgeInfo | null {
  if (!apiName || !url) return null;
  const cache = loadKnownQualityCache();
  const stored = cache[`${apiName}::${url}`];
  return stored ? parseQualityString(stored) : null;
}

function parseQualityString(raw: string): QualityBadgeInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const compact = trimmed.toLowerCase().replace(/[\s._-]+/g, '');
  if (ENUM_QUALITY_MAP[compact]) {
    return ENUM_QUALITY_MAP[compact];
  }

  // Cam / theatrical tiers checked BEFORE resolution so "1080p HDCam" -> CamHD
  if (/hdcam|camhd|hdcamrip|hqcam/i.test(compact)) return ENUM_QUALITY_MAP.hdcam;
  if (/hdts|hdtc/i.test(compact)) return ENUM_QUALITY_MAP.hdts;
  if (/camrip/i.test(compact)) return ENUM_QUALITY_MAP.camrip;
  if (/telesync|tsync/i.test(compact) || /\bts\b/i.test(trimmed)) return ENUM_QUALITY_MAP.tsync;
  if (/telecine/i.test(compact) || /\btc\b/i.test(trimmed)) return ENUM_QUALITY_MAP.telecine;
  if (/workprint/i.test(compact) || /\bwp\b/i.test(trimmed)) return ENUM_QUALITY_MAP.workprint;
  if (/predvd|pdvdrip/i.test(compact) || /\bcam\b/i.test(trimmed)) return ENUM_QUALITY_MAP.cam;

  // High / Ultra tiers
  if (/ds4k|4k|2160/.test(compact)) return ENUM_QUALITY_MAP.fourk;
  if (/uhd/.test(compact)) return ENUM_QUALITY_MAP.uhd;
  if (/bluray|blueray|bdrip|brrip|remux/.test(compact)) return ENUM_QUALITY_MAP.bluray;
  if (/webdl/.test(compact)) return ENUM_QUALITY_MAP.webdl;
  if (/webrip/.test(compact)) return ENUM_QUALITY_MAP.webrip;
  if (/\bhdr(?:10\+|10|\+|dv)?\b(?!ip)/i.test(trimmed)) return ENUM_QUALITY_MAP.hdr;
  if (/1080|fhd/.test(compact)) return ENUM_QUALITY_MAP.fhd;
  if (/720|hdrip|hdtv/.test(compact) || /\bhd\b/i.test(trimmed)) return ENUM_QUALITY_MAP.hd;
  if (/\bweb\b/i.test(trimmed)) return ENUM_QUALITY_MAP.webrip;
  if (/dvdrip/.test(compact)) return ENUM_QUALITY_MAP.dvdrip;
  if (/\bdvd\b/i.test(trimmed)) return ENUM_QUALITY_MAP.dvd;
  if (/\bhq\b/i.test(trimmed)) return ENUM_QUALITY_MAP.hq;
  if (/480|360|sdtv/.test(compact) || /\bsd\b/i.test(trimmed)) return ENUM_QUALITY_MAP.sd;

  if (trimmed.length <= 10) {
    return {
      label: trimmed.toUpperCase(),
      tier: 'standard',
      title: `Quality: ${trimmed}`,
    };
  }
  return null;
}

/**
 * Strict title-based release tag fallback so normal English titles
 * ("Spider-Man: Web of Shadows", "Camp Rock", "Camera Obscura") never false-match.
 */
function inferQualityFromTitle(title: string): QualityBadgeInfo | null {
  if (!title.trim()) return null;

  if (/\b(?:hd[\s._-]*cam(?:rip)?|cam[\s._-]*hd|hq[\s._-]*cam)\b/i.test(title)) {
    return ENUM_QUALITY_MAP.hdcam;
  }
  if (/\b(?:hd[\s._-]*ts|hd[\s._-]*tc|hdts|hdtc)\b/i.test(title)) {
    return ENUM_QUALITY_MAP.hdts;
  }
  if (/\bcam[\s._-]*rip\b/i.test(title)) return ENUM_QUALITY_MAP.camrip;
  if (/\btelesync\b|\btsync\b|[\[(]\s*ts\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.tsync;
  if (/\btelecine\b|[\[(]\s*tc\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.telecine;
  if (/\bworkprint\b|[\[(]\s*wp\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.workprint;
  if (
    /\b(?:predvd(?:rip)?|pdvd(?:rip)?|hdcam|camhd)\b|[\[(]\s*cam\s*[\])]|\b(?:2160p|1080p|720p|480p)\s+cam\b|\bcam\s+(?:2160p|1080p|720p|480p)\b/i.test(
      title,
    )
  ) {
    return ENUM_QUALITY_MAP.cam;
  }
  if (/\b(?:ds4k|4k|2160p)\b/i.test(title)) return ENUM_QUALITY_MAP.fourk;
  if (/\buhd\b/i.test(title)) return ENUM_QUALITY_MAP.uhd;
  if (/\b(?:blu[\s._-]*ray|bd[\s._-]*rip|br[\s._-]*rip|remux)\b/i.test(title)) {
    return ENUM_QUALITY_MAP.bluray;
  }
  if (/\bweb[\s._-]*dl\b/i.test(title)) return ENUM_QUALITY_MAP.webdl;
  if (/\bweb[\s._-]*rip\b/i.test(title)) return ENUM_QUALITY_MAP.webrip;
  if (/\bhdr(?:10\+|10|\+|dv)?\b(?!ip)/i.test(title)) return ENUM_QUALITY_MAP.hdr;
  if (/\b(?:1080p|fhd)\b/i.test(title)) return ENUM_QUALITY_MAP.fhd;
  if (/\b(?:720p|hd[\s._-]*rip|hdtv)\b|[\[(]\s*hd\s*[\])]/i.test(title)) {
    return ENUM_QUALITY_MAP.hd;
  }
  if (
    /[\[(]\s*web\s*[\])]|\b(?:2160p|1080p|720p|480p)\s+web\b|\bweb\s+(?:2160p|1080p|720p|480p)\b/i.test(
      title,
    )
  ) {
    return ENUM_QUALITY_MAP.webrip;
  }
  if (/\bdvd[\s._-]*rip\b/i.test(title)) return ENUM_QUALITY_MAP.dvdrip;
  if (/[\[(]\s*dvd\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.dvd;
  if (/[\[(]\s*hq\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.hq;
  if (/\b(?:480p|360p|sdtv)\b|[\[(]\s*sd\s*[\])]/i.test(title)) return ENUM_QUALITY_MAP.sd;

  return null;
}

export function inferQualityFromUrl(url?: string | null): QualityBadgeInfo | null {
  if (!url || !url.trim()) return null;
  let pathOnly = '';
  try {
    pathOnly = new URL(url).pathname.toLowerCase();
  } catch {
    pathOnly = url.split('?')[0].split('#')[0].toLowerCase();
  }
  if (!pathOnly) return null;
  const padded = ` ${pathOnly.replace(/[^a-z0-9]+/g, ' ').trim()} `;
  if (/ (?:hdcam|camhd|hd cam|cam hd|hdcamrip|hqcam) /.test(padded)) return ENUM_QUALITY_MAP.hdcam;
  if (/ (?:hdts|hdtc|hd ts) /.test(padded)) return ENUM_QUALITY_MAP.hdts;
  if (/ (?:camrip|cam rip) /.test(padded)) return ENUM_QUALITY_MAP.camrip;
  if (/ (?:telesync|tsync) /.test(padded)) return ENUM_QUALITY_MAP.tsync;
  if (/ telecine /.test(padded)) return ENUM_QUALITY_MAP.telecine;
  if (/ workprint /.test(padded)) return ENUM_QUALITY_MAP.workprint;
  if (/ (?:predvd|predvdrip|pdvdrip|pdvd) /.test(padded)) return ENUM_QUALITY_MAP.cam;
  if (/ (?:ds4k|4k|2160p) /.test(padded)) return ENUM_QUALITY_MAP.fourk;
  if (/ uhd /.test(padded)) return ENUM_QUALITY_MAP.uhd;
  if (/ (?:bluray|blueray|bdrip|brrip|remux) /.test(padded)) return ENUM_QUALITY_MAP.bluray;
  if (/ (?:web dl|webdl) /.test(padded)) return ENUM_QUALITY_MAP.webdl;
  if (/ (?:webrip|web rip) /.test(padded)) return ENUM_QUALITY_MAP.webrip;
  if (/ (?:hdr10|hdr10plus) /.test(padded)) return ENUM_QUALITY_MAP.hdr;
  if (/ (?:1080p|fhd) /.test(padded)) return ENUM_QUALITY_MAP.fhd;
  if (/ (?:720p|hdrip|hdtv) /.test(padded)) return ENUM_QUALITY_MAP.hd;
  if (/ web /.test(padded)) return ENUM_QUALITY_MAP.webrip;
  if (/ dvdrip /.test(padded)) return ENUM_QUALITY_MAP.dvdrip;
  if (/ (?:480p|360p|sdtv) /.test(padded)) return ENUM_QUALITY_MAP.sd;
  return null;
}

export function resolveQualityBadge(
  quality?: string | null,
  title?: string | null,
  url?: string | null,
  apiName?: string | null,
): QualityBadgeInfo | null {
  if (quality) {
    const parsed = parseQualityString(quality);
    if (parsed) return parsed;
  }
  if (title) {
    const fromTitle = inferQualityFromTitle(title);
    if (fromTitle) return fromTitle;
  }
  if (url) {
    const fromUrl = inferQualityFromUrl(url);
    if (fromUrl) return fromUrl;
  }
  if (apiName && url) {
    return getKnownMediaQuality(apiName, url);
  }
  return null;
}
