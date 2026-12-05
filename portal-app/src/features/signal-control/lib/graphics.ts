// Graphic overlays and branding: the model, safe rebuilding from storage, and checks on imported artwork.
// Pure — unit-tested in tests/security/signalControlFx.test.mjs.
import { BLEND_CSS, BLEND_MODES, type BlendMode, type Layer, type LayerConfig } from './layers.ts';
import { generatorById, normalizeGeneratorValues, type GeneratorId, type GeneratorValues } from './generators.ts';
import { CURVES, FX_SOURCES, type Curve } from '../fx/registry.ts';
import { LIMIT_LABEL, SIZE_LIMITS, classify } from './mediaLimits.ts';
import { normalizeBorder, normalizeEdge, type BorderSettings, type EdgeSettings } from './edgeBorder.ts';
import { normalizeSyncLevel, type SyncLevel } from './mediaSync.ts';

export const OVERLAY_KINDS = ['image', 'video', 'text', 'shape', 'hud', 'atmosphere', 'generator'] as const;
export type OverlayKind = (typeof OVERLAY_KINDS)[number];
/** The compositor layer an overlay belongs to: it is drawn just above that layer and hides with it. */
export const OVERLAY_HOSTS = ['L1', 'L3', 'L4', 'L5'] as const;
export type OverlayHost = (typeof OVERLAY_HOSTS)[number];

export const VARIANTS = {
  shape: ['ring', 'double ring', 'triangle', 'hexagon', 'grid', 'frame', 'lines'],
  hud: ['reticle', 'corner brackets', 'radar sweep', 'tick arc'],
  atmosphere: ['haze', 'light leak', 'aurora', 'fog'],
} as const;
export const FONTS = ['display', 'sans', 'mono', 'serif'] as const;

/** Overlays offer a few more blend modes than the five compositor layers. */
export const OVERLAY_BLENDS = [...BLEND_MODES, 'darken', 'soft-light', 'color-dodge', 'difference'] as const;
export type OverlayBlend = (typeof OVERLAY_BLENDS)[number];
export const OVERLAY_BLEND_CSS: Record<OverlayBlend, string> = { ...BLEND_CSS, darken: 'darken', 'soft-light': 'soft-light', 'color-dodge': 'color-dodge', difference: 'difference' };

// ---------------------------------------------------------------- audio, tempo and manual modulation
export const OVERLAY_SOURCES = [...FX_SOURCES, 'manual'] as const;
export type OverlaySource = (typeof OVERLAY_SOURCES)[number];
export const OVERLAY_SOURCE_LABELS: Record<OverlaySource, string> = { sub: 'Sub-bass', bass: 'Bass', mid: 'Midrange', high: 'Treble', level: 'Overall amplitude', beat: 'Beat detection', bpm: 'Manual BPM pulse', manual: 'Manual control fader' };

/** What a source may drive, in the target's own units. `scale` and `speed` multiply the manual value; x, y and rotation add to it. */
export const OVERLAY_TARGETS = [
  { id: 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.01 },
  { id: 'energy', label: 'Energy', min: 0, max: 1, step: 0.01 },
  { id: 'scale', label: 'Size (×)', min: 0.25, max: 2.5, step: 0.01 },
  { id: 'speed', label: 'Animation speed (×)', min: 0, max: 4, step: 0.05 },
  { id: 'rotation', label: 'Rotation (± degrees)', min: -180, max: 180, step: 1 },
  { id: 'x', label: 'Horizontal shift (± %)', min: -50, max: 50, step: 0.5 },
  { id: 'y', label: 'Vertical shift (± %)', min: -50, max: 50, step: 0.5 },
  // Edge and border (see lib/edgeBorder.ts). Multipliers around the manual value, except hue.
  { id: 'borderThickness', label: 'Border thickness (×)', min: 0.25, max: 3, step: 0.05 },
  { id: 'borderOpacity', label: 'Border opacity (×)', min: 0, max: 1.5, step: 0.05 },
  { id: 'glowIntensity', label: 'Border glow intensity (×)', min: 0, max: 2, step: 0.05 },
  { id: 'glowRadius', label: 'Border glow radius (×)', min: 0.25, max: 3, step: 0.05 },
  { id: 'borderSpeed', label: 'Border animation speed (×)', min: 0, max: 4, step: 0.05 },
  { id: 'edgeFeather', label: 'Edge feathering (×)', min: 0.25, max: 3, step: 0.05 },
  { id: 'borderHue', label: 'Border colour shift (± degrees)', min: -180, max: 180, step: 1 },
] as const;
/** Targets whose resting value is 1 (they scale the manual setting). */
const MULTIPLIER_TARGETS: readonly string[] = ['scale', 'speed', 'borderThickness', 'borderOpacity', 'glowIntensity', 'glowRadius', 'borderSpeed', 'edgeFeather'];
export type OverlayTarget = (typeof OVERLAY_TARGETS)[number]['id'];
export const overlayTarget = (id: unknown) => OVERLAY_TARGETS.find((t) => t.id === id);
/** The value a target has with nothing modulating it. */
export const restingValue = (item: Pick<OverlayItem, 'opacity' | 'energy'>, target: OverlayTarget): number => (target === 'opacity' ? item.opacity : target === 'energy' ? item.energy : MULTIPLIER_TARGETS.includes(target) ? 1 : 0);

export type OverlayMod = {
  target: OverlayTarget;
  source: OverlaySource;
  sensitivity: number;
  smoothing: number;
  curve: Curve;
  /** The value at silence and at a full-scale signal: the limits of what this link may do. */
  min: number;
  max: number;
  /** 0 = stay at the manual value, 1 = follow the mapped value completely. */
  amount: number;
};
export const MAX_OVERLAY_MODS = 6;

export const overlayMod = (target: OverlayTarget, source: OverlaySource, min: number, max: number, patch: Partial<OverlayMod> = {}): OverlayMod =>
  ({ target, source, sensitivity: 1, smoothing: 0.35, curve: 'linear', min, max, amount: 1, ...patch });

export const TINT_MODES = ['colorize', 'multiply'] as const;
export type Tint = { color: string; amount: number; mode: (typeof TINT_MODES)[number] };
export const NO_TINT: Tint = { color: '#7928ff', amount: 0, mode: 'colorize' };

export type OverlayItem = {
  id: string;
  kind: OverlayKind;
  name: string;
  layer: OverlayHost;
  visible: boolean;
  opacity: number;
  /** Centre of the item, in percent of the frame. */
  x: number;
  y: number;
  /** Width in percent of the frame (for text: type size). */
  scale: number;
  rotation: number;
  blend: OverlayBlend;
  /** Animation clock multiplier. 0 holds the picture still. */
  speed: number;
  /** How strongly this overlay answers its audio links: 0 ignores them, 1 as set, 2 twice as far. */
  audio: number;
  /** Generator drive when nothing modulates it. Changes shape and movement, never brightness. */
  energy: number;
  /** The most opaque this overlay may ever become, whatever drives it. */
  limit: number;
  tint: Tint;
  mods: OverlayMod[];
  /** image / video: the library asset, and which of its variations ('' = the one chosen in the library). */
  assetId?: string;
  variationId?: string;
  /** generator. */
  generator?: GeneratorId;
  params?: GeneratorValues;
  /** shape / hud / atmosphere. */
  variant?: string;
  text?: string;
  font?: (typeof FONTS)[number];
  color?: string;
  glow?: boolean;
  /** Letter spacing in hundredths of an em. */
  tracking?: number;
  // ---- Stage E instance controls. Each is stored only when it differs from its default, so looks saved before Stage E are unchanged.
  /** What the operator is using this for (the universal library's roles). Informational: the layer decides where it is drawn. */
  role?: OverlayRole;
  /** Softness, in pixels at 1080p. */
  blur?: number;
  /** A soft glow around the picture in the tint colour (or white), 0..1. */
  halo?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  /** Animation or video start point, in seconds. */
  offset?: number;
  /** false: an animation or video plays once each time it appears and holds its last frame. */
  loop?: boolean;
  /** A locked overlay cannot be edited, moved or removed by accident. */
  locked?: boolean;
  /** While any overlay is soloed, only soloed overlays show. */
  solo?: boolean;
  /**
   * How a picture fills its box. Absent: natural, the width is the scale and the height follows the picture. Otherwise the box
   * is scale% × scale% of the picture area and the picture is fitted (whole, inside), filled (cropped), stretched, or tiled.
   */
  fit?: (typeof OVERLAY_FITS)[number];
  /** Edge blending and border styling (pictures and videos). Stored only when they differ from the defaults. */
  edge?: EdgeSettings;
  border?: BorderSettings;
  /** Tempo-synchronised playback for this instance (lib/mediaSync.ts). Anything left out is inherited from the global setting; absent = free running. */
  sync?: SyncLevel;
};
export const OVERLAY_FITS = ['contain', 'cover', 'stretch', 'tile'] as const;
export const OVERLAY_FIT_LABELS: Record<(typeof OVERLAY_FITS)[number], string> = { contain: 'Fit inside', cover: 'Fill (crop)', stretch: 'Stretch', tile: 'Tile (stills only)' };

export const OVERLAY_ROLES = ['overlay', 'background', 'foreground', 'atmosphere', 'branding', 'reactive', 'transition', 'cue'] as const;
export type OverlayRole = (typeof OVERLAY_ROLES)[number];

export const MAX_OVERLAYS = 24;
/** Each playing overlay video is another decoder on top of the program video. */
export const MAX_VIDEO_OVERLAYS = 3;
export const MAX_GENERATOR_OVERLAYS = 12;

const num = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const color = (v: unknown, fallback: string): string => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback);
export const ASSET_ID = /^gfx-[a-z0-9-]{4,40}$/;
export const VARIATION_ID = /^av-[a-z0-9-]{4,40}$/;
const OVERLAY_ID = /^ov-[a-z0-9-]{4,40}$/;

export function newOverlay(kind: OverlayKind, id: string, patch: Partial<OverlayItem> = {}): OverlayItem {
  const base: OverlayItem = {
    id, kind, name: kind, layer: 'L4', visible: true, opacity: 0.85, x: 50, y: 50, scale: kind === 'atmosphere' ? 100 : kind === 'text' ? 40 : 30, rotation: 0,
    blend: kind === 'image' || kind === 'video' || kind === 'text' ? 'normal' : 'screen',
    speed: 1, audio: 1, energy: 0.4, limit: 1, tint: { ...NO_TINT }, mods: [],
  };
  if (kind === 'text') Object.assign(base, { text: 'BEλR CUBZ', font: 'display', color: '#ffffff', glow: true, tracking: 12 });
  if (kind === 'shape' || kind === 'hud' || kind === 'atmosphere') Object.assign(base, { variant: VARIANTS[kind][0], color: kind === 'atmosphere' ? '#7928ff' : '#4ae3ff', glow: true });
  if (kind === 'generator') {
    const definition = generatorById(patch.generator) ?? generatorById('particles')!;
    Object.assign(base, {
      generator: definition.id, params: normalizeGeneratorValues(definition, {}), name: definition.name, scale: definition.scale, y: definition.y,
      blend: definition.id === 'typography' ? 'normal' : 'screen', variationId: undefined,
      mods: definition.energySource ? [overlayMod('energy', definition.energySource, 0.2, 1)] : [],
    });
  }
  return { ...base, ...patch, id, kind };
}

function normalizeMods(raw: unknown): OverlayMod[] {
  const seen = new Set<string>();
  const out: OverlayMod[] = [];
  for (const entry of Array.isArray(raw) ? raw.slice(0, 24) : []) {
    const m = entry as Partial<OverlayMod> | null;
    const target = m ? overlayTarget(m.target) : undefined;
    if (!m || !target || seen.has(target.id) || !(OVERLAY_SOURCES as readonly string[]).includes(m.source as string) || out.length >= MAX_OVERLAY_MODS) continue;
    seen.add(target.id); // one link per target: two would fight over it
    out.push({
      target: target.id, source: m.source as OverlaySource,
      sensitivity: num(m.sensitivity, 0.25, 4, 1), smoothing: num(m.smoothing, 0, 0.95, 0.35),
      curve: (CURVES as readonly string[]).includes(m.curve as string) ? (m.curve as Curve) : 'linear',
      min: num(m.min, target.min, target.max, target.min), max: num(m.max, target.min, target.max, target.max), amount: num(m.amount, 0, 1, 1),
    });
  }
  return out;
}

function normalizeTint(raw: unknown): Tint {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Partial<Tint>;
  return { color: color(t.color, NO_TINT.color), amount: num(t.amount, 0, 1, 0), mode: (TINT_MODES as readonly string[]).includes(t.mode as string) ? (t.mode as Tint['mode']) : 'colorize' };
}

export function normalizeOverlay(raw: unknown): OverlayItem | null {
  const o = raw as Partial<OverlayItem> | null;
  if (!o || typeof o !== 'object' || !(OVERLAY_KINDS as readonly string[]).includes(o.kind as string) || typeof o.id !== 'string' || !OVERLAY_ID.test(o.id)) return null;
  const kind = o.kind as OverlayKind;
  // A generator this version does not have is dropped rather than replaced by a different one.
  const definition = kind === 'generator' ? generatorById(o.generator) : undefined;
  if (kind === 'generator' && !definition) return null;
  const base = newOverlay(kind, o.id, definition ? { generator: definition.id } : {});
  const item: OverlayItem = {
    ...base,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.slice(0, 60) : base.name,
    layer: (OVERLAY_HOSTS as readonly string[]).includes(o.layer as string) ? (o.layer as OverlayHost) : base.layer,
    visible: o.visible !== false,
    opacity: num(o.opacity, 0, 1, base.opacity),
    x: num(o.x, -50, 150, 50),
    y: num(o.y, -50, 150, 50),
    scale: num(o.scale, 1, 300, base.scale),
    rotation: num(o.rotation, -180, 180, 0),
    blend: (OVERLAY_BLENDS as readonly string[]).includes(o.blend as string) ? (o.blend as OverlayBlend) : base.blend,
    speed: num(o.speed, 0, 4, 1),
    audio: num(o.audio, 0, 2, 1),
    energy: num(o.energy, 0, 1, 0.4),
    limit: num(o.limit, 0, 1, 1),
    tint: normalizeTint(o.tint),
    // An overlay saved before Stage C has no links; one saved since keeps exactly the links it had, even none.
    mods: o.mods === undefined ? base.mods : normalizeMods(o.mods),
  };
  if (kind === 'image' || kind === 'video') {
    if (typeof o.assetId !== 'string' || !ASSET_ID.test(o.assetId)) return null;
    item.assetId = o.assetId;
    if (typeof o.variationId === 'string' && VARIATION_ID.test(o.variationId)) item.variationId = o.variationId;
  }
  if (definition) item.params = normalizeGeneratorValues(definition, o.params);
  if ((OVERLAY_ROLES as readonly string[]).includes(o.role as string)) item.role = o.role as OverlayRole;
  const blur = num(o.blur, 0, 40, 0); if (blur > 0) item.blur = blur;
  const halo = num(o.halo, 0, 1, 0); if (halo > 0) item.halo = halo;
  const fadeIn = num(o.fadeInMs, 0, 10_000, 0); if (fadeIn > 0) item.fadeInMs = Math.round(fadeIn);
  const fadeOut = num(o.fadeOutMs, 0, 10_000, 0); if (fadeOut > 0) item.fadeOutMs = Math.round(fadeOut);
  const offset = num(o.offset, 0, 3600, 0); if (offset > 0) item.offset = offset;
  if (o.loop === false) item.loop = false;
  if (o.locked === true) item.locked = true;
  if (o.solo === true) item.solo = true;
  if ((OVERLAY_FITS as readonly string[]).includes(o.fit as string) && (kind === 'image' || kind === 'video')) item.fit = o.fit as OverlayItem['fit'];
  if (kind !== 'text') { const sync = normalizeSyncLevel(o.sync); if (sync) item.sync = sync; }
  if (kind === 'image' || kind === 'video') {
    const edge = normalizeEdge(o.edge); if (edge) item.edge = edge;
    const border = normalizeBorder(o.border); if (border) item.border = border;
  }
  if (kind === 'text') {
    item.text = typeof o.text === 'string' ? o.text.slice(0, 80) : base.text;
    item.font = (FONTS as readonly string[]).includes(o.font as string) ? o.font : base.font;
    item.tracking = num(o.tracking, 0, 80, 12);
  }
  if (kind === 'shape' || kind === 'hud' || kind === 'atmosphere') item.variant = (VARIANTS[kind] as readonly string[]).includes(o.variant as string) ? o.variant : base.variant;
  if (base.color !== undefined) { item.color = color(o.color, base.color); item.glow = o.glow !== false; }
  return item;
}

export function normalizeOverlays(raw: unknown): OverlayItem[] {
  const seen = new Set<string>();
  let videos = 0;
  let generators = 0;
  const out: OverlayItem[] = [];
  for (const entry of Array.isArray(raw) ? raw.slice(0, 100) : []) {
    const item = normalizeOverlay(entry);
    if (!item || seen.has(item.id) || out.length >= MAX_OVERLAYS) continue;
    if (item.kind === 'video' && ++videos > MAX_VIDEO_OVERLAYS) continue;
    if (item.kind === 'generator' && ++generators > MAX_GENERATOR_OVERLAYS) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------- branding (the L5 layer)
export type Branding = { visible: boolean; opacity: number; blend: BlendMode; text: string; position: NonNullable<LayerConfig['position']>; logo: boolean };

export function brandingOf(layer: Layer): Branding {
  return { visible: layer.visible, opacity: layer.opacity, blend: layer.blend, text: layer.config.text ?? '', position: layer.config.position ?? 'bottom-right', logo: layer.config.logo === true };
}

export function withBranding(layer: Layer, b: Branding): Layer {
  return { ...layer, visible: b.visible, opacity: b.opacity, blend: b.blend, config: { ...layer.config, text: b.text, position: b.position, logo: b.logo } };
}

export function normalizeBranding(raw: unknown, base: Branding): Branding | undefined {
  const b = raw as Partial<Branding> | null | undefined;
  if (!b || typeof b !== 'object') return undefined;
  const positions = ['bottom-left', 'bottom-center', 'bottom-right', 'top-right'];
  return {
    visible: typeof b.visible === 'boolean' ? b.visible : base.visible,
    opacity: num(b.opacity, 0, 1, base.opacity),
    blend: (BLEND_MODES as readonly string[]).includes(b.blend as string) ? (b.blend as BlendMode) : base.blend,
    text: typeof b.text === 'string' ? b.text.slice(0, 80) : base.text,
    position: positions.includes(b.position as string) ? (b.position as Branding['position']) : base.position,
    logo: typeof b.logo === 'boolean' ? b.logo : base.logo,
  };
}

export const normalizePalette = (raw: unknown): string[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const colours = raw.filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)).slice(0, 5);
  return colours.length >= 2 ? colours : undefined;
};

// ---------------------------------------------------------------- imported artwork
// The size ceilings live in mediaLimits.ts: one table for every import entry point.
export const SVG_LIMIT_BYTES = SIZE_LIMITS.svg;
export const MAX_IMAGE_SIDE = 4096;

export type AssetCheck = { ok: true; kind: 'image' | 'video'; mime: string } | { ok: false; error: string };

/** Identifies a file by its first bytes, never by its name. `head` needs at least 16 bytes (or the whole SVG text). */
export function sniffAsset(head: Uint8Array, size: number): AssetCheck {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  // A file is judged by the ceiling for what it is: a still 50 MB, an animated GIF or WebP 250 MB, WebM 2 GB, MP4/MOV 5 GB.
  // A GIF is judged as animated (it cannot be told from the first bytes); an animated WebP says so in its header flags.
  const within = (mime: string, kind: 'image' | 'video', animated: boolean): AssetCheck => {
    const cls = classify(mime, animated)!;
    return size <= SIZE_LIMITS[cls]
      ? { ok: true, kind, mime }
      : { ok: false, error: `This file is ${Math.round(size / 1048576).toLocaleString('en-US')} MB; the limit for this kind of file is ${LIMIT_LABEL(cls)}.${kind === 'video' ? ' A larger video can be linked from its folder instead.' : ' Export it as a WebM or MP4 video for a much smaller file.'}` };
  };
  const image = (mime: string, animated = false) => within(mime, 'image', animated);
  const video = (mime: string) => within(mime, 'video', false);
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return image('image/png');
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return image('image/jpeg');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return image('image/webp', ascii(12, 16) === 'VP8X' && head.length > 20 && (head[20] & 0x02) !== 0);
  if (ascii(0, 4) === 'GIF8') return image('image/gif', true);
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return video('video/webm');
  if (ascii(4, 8) === 'ftyp') return video(ascii(8, 10) === 'qt' ? 'video/quicktime' : 'video/mp4');
  if (/^﻿?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE\s+svg[^>[]*>\s*)?<svg[\s>]/i.test(new TextDecoder().decode(head))) {
    return size <= SVG_LIMIT_BYTES ? { ok: true, kind: 'image', mime: 'image/svg+xml' } : { ok: false, error: 'SVG files must be under 1 MB.' };
  }
  return { ok: false, error: 'Use a PNG, JPEG, WebP, GIF or SVG image, or a WebM / MP4 / MOV video.' };
}

/** Why an SVG is refused, or null. Deliberately strict: logos and line art need none of these. */
export function svgProblem(text: string): string | null {
  const rules: [RegExp, string][] = [
    [/<\s*script/i, 'it contains a script'],
    [/<\s*(foreignObject|iframe|embed|object|audio|video)\b/i, 'it embeds other content'],
    [/<!ENTITY/i, 'it declares XML entities'],
    [/<!DOCTYPE[^>]*\[/i, 'it has an internal DTD'],
    [/\son[a-z]+\s*=/i, 'it has event handlers'],
    [/javascript\s*:/i, 'it contains a script link'],
    [/(?:\bhref|\bsrc)\s*=\s*(["'])\s*(?!#|data:image\/(?:png|jpe?g|webp|gif)[;,])[^"']/i, 'it links to something outside the file'],
    [/url\(\s*(["']?)\s*(?!#|data:image\/(?:png|jpe?g|webp|gif)[;,])[^)"'\s]/i, 'its styles load something outside the file'],
    [/@import/i, 'its styles import another file'],
    [/&#x?0*(?:106|6a);/i, 'it hides characters with entities'],
  ];
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}
