// One place for what Signal Control will import, how big, and what to say when a file is heavy. Every import entry point
// (cinematic presets and variations, overlays, atmospheres, backgrounds, foregrounds, branding, transitions, cue assets,
// the Universal Visual Asset Library) asks this module, so no entry point can have a different limit by accident.
//
// Pure: no browser APIs, no storage. The caller supplies facts (sizes, free space, what the browser can do).
//
// Principle: a compatible file is never refused for being heavy. It is assessed, the operator is told what it costs, and
// an optimisation is offered. The only refusals are for files that are not media we can read, and for the hard ceilings
// below, which exist because a browser tab cannot hold more (each with its reason and an alternative).

const MB = 1024 * 1024;
const GB = 1024 * MB;

export type MediaClass = 'still' | 'animated-gif' | 'animated-webp' | 'webm' | 'mp4' | 'svg';

/** The size ceilings, by kind of file. `linked` files are played from where they are and have no ceiling. */
export const SIZE_LIMITS: Record<MediaClass, number> = {
  still: 50 * MB,
  'animated-gif': 250 * MB,
  'animated-webp': 250 * MB,
  webm: 2 * GB,
  mp4: 5 * GB,
  svg: 1 * MB,
};
export const LIMIT_LABEL = (c: MediaClass): string => (SIZE_LIMITS[c] >= GB ? `${SIZE_LIMITS[c] / GB} GB` : `${Math.round(SIZE_LIMITS[c] / MB)} MB`);

/** Why each ceiling is where it is (shown in the documentation and, for a refused file, to the operator). */
export const LIMIT_REASON: Record<MediaClass, string> = {
  still: 'A still is decoded whole; 50 MB covers the largest print-resolution artwork a projector can show.',
  'animated-gif': 'A GIF is converted one frame at a time, but the browser must index the whole file first.',
  'animated-webp': 'An animated WebP is converted one frame at a time, but the browser must index the whole file first.',
  webm: 'A WebM is copied into the browser store without being decoded; 2 GB is a practical store size on this computer class.',
  mp4: 'An MP4 or MOV is copied without being decoded; 5 GB is the most a browser store is expected to hold reliably. Larger files can be linked from a folder instead.',
  svg: 'An SVG is read as text and checked; logos and line art need far less than 1 MB.',
};

export function classify(mime: string, animated: boolean): MediaClass | null {
  switch (mime) {
    case 'image/png': case 'image/jpeg': return 'still';
    case 'image/gif': return animated ? 'animated-gif' : 'still';
    case 'image/webp': return animated ? 'animated-webp' : 'still';
    case 'image/svg+xml': return 'svg';
    case 'video/webm': return 'webm';
    case 'video/mp4': case 'video/quicktime': return 'mp4';
    default: return null;
  }
}

/** The ceiling for a file by what its first bytes say. A GIF is judged as animated until it is read (the larger ceiling). */
export function sizeLimitFor(mime: string, animatedHint: boolean): number {
  const c = classify(mime, animatedHint);
  return c ? SIZE_LIMITS[c] : 0;
}

/** The ceiling for a copy kept in browser storage, judged from a file's name and type (cinematic imports know no more than that). */
export function copyCeiling(name: string, mime: string): { limit: number; label: string; cls: MediaClass } | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  const by: Record<string, MediaClass> = { gif: 'animated-gif', webp: 'animated-webp', png: 'still', apng: 'animated-gif', jpg: 'still', jpeg: 'still', svg: 'svg', webm: 'webm', mp4: 'mp4', mov: 'mp4', m4v: 'mp4' };
  const cls = (mime ? classify(mime, true) : null) ?? by[ext] ?? null;
  return cls ? { limit: SIZE_LIMITS[cls], label: LIMIT_LABEL(cls), cls } : null;
}

// ---------------------------------------------------------------- quality profiles
export const PROFILE_IDS = ['original', 'high', 'balanced', 'performance', 'custom'] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export type QualityProfile = {
  id: ProfileId;
  label: string;
  /** Longest side in pixels (0 = as it is). */
  maxSide: number;
  /** Frames per second ceiling (0 = as it is). */
  maxFps: number;
  /** 0 (best) … 63: the encoder's quantizer. Only used when converting. */
  quantizer: number;
  /** Always true unless the operator switches it off for a file that has transparency they do not need. */
  keepAlpha: boolean;
  /** True when the file is kept exactly as it is (no conversion at all, where the browser can play it). */
  keepOriginal: boolean;
  hint: string;
};

export const PROFILES: Record<Exclude<ProfileId, 'custom'>, QualityProfile> = {
  original: { id: 'original', label: 'Original', maxSide: 0, maxFps: 0, quantizer: 0, keepAlpha: true, keepOriginal: true, hint: 'Kept exactly as it is. Heavy files may play less smoothly.' },
  high: { id: 'high', label: 'High quality', maxSide: 3840, maxFps: 60, quantizer: 12, keepAlpha: true, keepOriginal: false, hint: 'Converted for smooth playback with the least visible change.' },
  balanced: { id: 'balanced', label: 'Balanced', maxSide: 1920, maxFps: 30, quantizer: 20, keepAlpha: true, keepOriginal: false, hint: 'The best choice for most shows: 1080p-class, 30 fps.' },
  performance: { id: 'performance', label: 'Performance', maxSide: 1280, maxFps: 30, quantizer: 32, keepAlpha: true, keepOriginal: false, hint: 'Smallest and lightest. For many layers, or modest computers.' },
};

export type CustomProfile = { maxSide: number; maxFps: number; quantizer: number; keepAlpha: boolean };
export const CUSTOM_LIMITS = { maxSide: [320, 4096], maxFps: [5, 60], quantizer: [0, 63] } as const;

const clamp = (v: unknown, [lo, hi]: readonly [number, number], fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
export function customProfile(raw: Partial<CustomProfile> | undefined): QualityProfile {
  return {
    id: 'custom', label: 'Custom', keepOriginal: false, hint: 'Your own settings.',
    maxSide: clamp(raw?.maxSide, CUSTOM_LIMITS.maxSide, 1920), maxFps: clamp(raw?.maxFps, CUSTOM_LIMITS.maxFps, 30), quantizer: clamp(raw?.quantizer, CUSTOM_LIMITS.quantizer, 20), keepAlpha: raw?.keepAlpha !== false,
  };
}
export const profileFor = (id: ProfileId, custom?: Partial<CustomProfile>): QualityProfile => (id === 'custom' ? customProfile(custom) : PROFILES[id]);

/**
 * What the converter is given. "Original" cannot mean "do not convert" for an animated picture that has to play as a
 * cinematic, so it converts at the picture's own size (up to the converter's ceiling), every frame, at a fine quantizer.
 */
export function convertSettings(profile: QualityProfile): { maxSide: number; maxFps: number; quantizer: number; keepAlpha: boolean } {
  return profile.keepOriginal ? { maxSide: 4096, maxFps: 0, quantizer: 12, keepAlpha: true } : { maxSide: profile.maxSide, maxFps: profile.maxFps, quantizer: profile.quantizer, keepAlpha: profile.keepAlpha };
}
/** A short tag for the cache key: different profiles make different videos from the same original. */
export const profileTag = (p: QualityProfile): string => { const s = convertSettings(p); return `${p.id}-${s.maxSide}-${s.maxFps}-${s.quantizer}${s.keepAlpha ? '' : '-flat'}`; };

// ---------------------------------------------------------------- assessment
export type MediaFacts = {
  mime: string;
  bytes: number;
  animated: boolean;
  width: number;
  height: number;
  /** 0 when not known yet. */
  frames: number;
  durationSec: number;
  hasAlpha: boolean;
  /** Played from where it is, never copied or decoded here. */
  linked?: boolean;
};

export type Environment = {
  /** Bytes the browser will let this origin store beyond what is already used; null when unknown. */
  freeBytes: number | null;
  /** navigator.deviceMemory in GB (capped at 8 by browsers); null when unknown. */
  deviceMemoryGB: number | null;
  /** Whether this browser can convert an animated picture to video (WebCodecs ImageDecoder + VideoEncoder). */
  canConvert: boolean;
  /** Whether this browser can encode video with transparency. */
  canEncodeAlpha: boolean;
};

export type Severity = 'fine' | 'heavy' | 'very-heavy' | 'refused';
export type Alternative = { id: 'convert-balanced' | 'convert-performance' | 'link-folder' | 'use-webm' | 'reduce' | 'free-space'; label: string; profile?: ProfileId };

export type Assessment = {
  severity: Severity;
  /** What the picture costs in memory if a browser decoded every frame at once (what the old path risked). */
  decodedBytes: number;
  /** Peak extra memory while converting (one frame at a time plus the file). */
  convertPeakBytes: number;
  warnings: string[];
  alternatives: Alternative[];
  /** Only for refusals. */
  reason?: string;
};

export const RGBA = 4;
/** Memory for all frames decoded (width × height × 4 × frames). */
export const decodedBytes = (f: Pick<MediaFacts, 'width' | 'height' | 'frames'>): number => f.width * f.height * RGBA * Math.max(1, f.frames);

const mb = (n: number) => `${Math.round(n / MB).toLocaleString('en-US')} MB`;

export function assess(f: MediaFacts, env: Environment): Assessment {
  const warnings: string[] = [];
  const alternatives: Alternative[] = [];
  const cls = classify(f.mime, f.animated);
  const decoded = f.animated && f.frames ? decodedBytes(f) : f.width * f.height * RGBA;
  // Convert: the whole file is read once, plus one frame, a canvas and the encoder queue.
  const frameBytes = f.width * f.height * RGBA;
  const convertPeak = f.bytes + frameBytes * 8;
  if (!cls) return { severity: 'refused', decodedBytes: 0, convertPeakBytes: 0, warnings, alternatives, reason: 'Use a PNG, JPEG, WebP, GIF or SVG image, or a WebM / MP4 / MOV video.' };
  if (!f.linked && f.bytes > SIZE_LIMITS[cls]) {
    const linkable = cls === 'webm' || cls === 'mp4';
    return {
      severity: 'refused', decodedBytes: decoded, convertPeakBytes: convertPeak, warnings,
      alternatives: linkable ? [{ id: 'link-folder', label: 'Link its folder: the file is played from where it is, with no size limit' }] : [{ id: 'use-webm', label: 'Export it as a WebM or MP4 video (much smaller) and import that' }],
      reason: `This file is ${mb(f.bytes)}; the limit for this kind of file is ${LIMIT_LABEL(cls)} (${LIMIT_REASON[cls]})`,
    };
  }
  let severity: Severity = 'fine';
  const raise = (s: Severity) => { if (['fine', 'heavy', 'very-heavy'].indexOf(s) > ['fine', 'heavy', 'very-heavy'].indexOf(severity)) severity = s; };

  if (f.animated && cls !== 'webm' && cls !== 'mp4') {
    if (f.bytes > 20 * MB) { warnings.push(`A ${mb(f.bytes)} animated picture is heavy to play directly. Converting to video keeps the look and plays far more smoothly.`); raise('heavy'); }
    if (f.frames && decoded > 1 * GB) { warnings.push(`Decoded whole it would need ${mb(decoded)} of memory (${f.frames} frames of ${f.width}×${f.height}). Signal Control converts it one frame at a time instead, so this does not happen.`); raise('very-heavy'); }
    if (!env.canConvert) { warnings.push('This browser cannot convert pictures to video here, so the file would be played as it is, which can stutter. Use Chrome, or export a WebM.'); raise('very-heavy'); alternatives.push({ id: 'use-webm', label: 'Export it as a WebM or MP4 video and import that' }); }
    else { alternatives.push({ id: 'convert-balanced', label: 'Convert to video (Balanced)', profile: 'balanced' }, { id: 'convert-performance', label: 'Convert to video (Performance)', profile: 'performance' }); }
    if (f.hasAlpha && !env.canEncodeAlpha) warnings.push('This picture has transparency and this browser cannot encode transparent video; converting would lose it, so it will not be converted unless you choose to.');
  }
  if ((cls === 'webm' || cls === 'mp4') && !f.linked) {
    if (f.bytes > 500 * MB) { warnings.push(`A ${mb(f.bytes)} video is copied into this browser's storage; it is not decoded or held in memory. Linking its folder instead uses no storage.`); raise('heavy'); alternatives.push({ id: 'link-folder', label: 'Link the folder instead (no copy, no limit)' }); }
    if (f.bytes > 2 * GB) raise('very-heavy');
    if (f.hasAlpha && cls === 'mp4') warnings.push('MP4 and MOV cannot carry transparency in a browser. For overlays and atmospheres use a transparent WebM.');
    if (Math.max(f.width, f.height) > 3840) { warnings.push(`${f.width}×${f.height} is larger than a 4K projector can show; playback may be limited by the computer's decoder.`); raise('heavy'); }
  }
  if (cls === 'still' && decoded > 512 * MB) { warnings.push(`Decoded it needs ${mb(decoded)} of memory. Consider a smaller version.`); raise('heavy'); alternatives.push({ id: 'reduce', label: 'Reduce it to 4096 pixels or less' }); }

  if (env.deviceMemoryGB !== null && convertPeak > env.deviceMemoryGB * GB * 0.35) { warnings.push(`Converting needs about ${mb(convertPeak)} at its peak; this computer reports ${env.deviceMemoryGB} GB, so other work may slow down meanwhile.`); raise('heavy'); }
  if (!f.linked && env.freeBytes !== null) {
    // The original is stored, and so may a converted copy be (it is usually smaller).
    if (f.bytes * 1.1 > env.freeBytes) { warnings.push(`Only about ${mb(env.freeBytes)} of storage is free for ${mb(f.bytes)}. Free some space, or link the folder instead.`); raise('very-heavy'); alternatives.push({ id: 'free-space', label: 'Free storage first (remove unused assets)' }, { id: 'link-folder', label: 'Link the folder instead (no copy)' }); }
    else if (f.bytes > env.freeBytes * 0.5) { warnings.push('This will use more than half of the free storage that is left.'); raise('heavy'); }
  }
  return { severity, decodedBytes: decoded, convertPeakBytes: convertPeak, warnings, alternatives: dedupe(alternatives) };
}
function dedupe(a: Alternative[]): Alternative[] { const seen = new Set<string>(); return a.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true))); }

/**
 * Whether an animated picture should be played from a video made from it. The browser can show a small GIF live frame by
 * frame, but a heavy one (many frames, large, or a big file) stutters and holds a great deal of memory, so for overlays,
 * atmospheres and the other layers it is converted once to a transparent WebM, and that plays instead. The original stays.
 */
export const LIVE_ANIMATION = { maxFrames: 600, maxSide: 2048, maxBytes: 20 * MB } as const;
export function needsPlaybackCopy(f: Pick<MediaFacts, 'animated' | 'frames' | 'width' | 'height' | 'bytes'>): boolean {
  return f.animated && (f.frames > LIVE_ANIMATION.maxFrames || Math.max(f.width, f.height) > LIVE_ANIMATION.maxSide || f.bytes > LIVE_ANIMATION.maxBytes);
}

// ---------------------------------------------------------------- planning a conversion
/** The size a picture will be converted to: never enlarged, aspect ratio kept, even numbers (video needs them). */
export function targetSize(width: number, height: number, profile: Pick<QualityProfile, 'maxSide'>): { width: number; height: number; scaled: boolean } {
  const side = Math.max(width, height);
  const factor = profile.maxSide > 0 && side > profile.maxSide ? profile.maxSide / side : 1;
  const even = (n: number) => Math.max(2, Math.round((n * factor) / 2) * 2);
  return factor === 1 ? { width: width + (width & 1), height: height + (height & 1), scaled: false } : { width: even(width), height: even(height), scaled: true };
}

/** Which frames of the source to encode so the result does not exceed `maxFps`. Timing is kept: skipped frames lengthen the last kept one. */
export function frameKeepPlan(delaysMs: readonly number[], maxFps: number): boolean[] {
  if (!maxFps) return delaysMs.map(() => true);
  const minGap = 1000 / maxFps;
  const keep: boolean[] = [];
  let since = Infinity;
  for (const d of delaysMs) { if (since >= minGap - 1e-6) { keep.push(true); since = 0; } else keep.push(false); since += d; }
  return keep;
}

/**
 * A rough estimate of the converted size, shown before converting. It is a range, because the encoder decides: flat artwork
 * compresses far better than film. It is scaled from the source's own size, so it follows the picture rather than a guess:
 * measured here, a noise-heavy GIF came out at 0.47–0.53 of its size, and a 209-GIF real corpus at about 1.3 of its size
 * (GIF is very compact for flat colour). So the range is 0.25 to 1.6 of the source at the default quantizer, scaled by how
 * many pixels and frames remain and by the quantizer (every 16 steps coarser halves the size).
 */
export function estimateOutputBytes(f: Pick<MediaFacts, 'bytes' | 'width' | 'height' | 'frames' | 'durationSec' | 'hasAlpha'>, profile: QualityProfile): { low: number; high: number } {
  if (profile.keepOriginal) return { low: f.bytes, high: f.bytes };
  const size = targetSize(f.width, f.height, profile);
  const pixelScale = f.width && f.height ? (size.width * size.height) / (f.width * f.height) : 1;
  const sourceFps = f.frames && f.durationSec ? f.frames / f.durationSec : 0;
  const fpsScale = profile.maxFps && sourceFps > profile.maxFps ? profile.maxFps / sourceFps : 1;
  const quantizer = Math.pow(0.5, (Math.min(63, Math.max(0, profile.quantizer)) - 20) / 16);
  const base = f.bytes * pixelScale * fpsScale * quantizer;
  const alpha = f.hasAlpha && profile.keepAlpha ? 1.4 : 1;
  return { low: Math.round(base * 0.25), high: Math.round(base * 1.6 * alpha) };
}

export const formatBytes = (n: number): string => (n >= GB ? `${(n / GB).toFixed(1)} GB` : n >= MB ? `${Math.round(n / MB)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
