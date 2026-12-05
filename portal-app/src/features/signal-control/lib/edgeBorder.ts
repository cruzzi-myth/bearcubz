// Edge blending and border styling for one animation instance (a picture or video on the overlay layers). Pure: no browser
// APIs, so it is unit-tested in node. The drawing lives in engine/edgeBorder*.ts.
//
// Both are stored on the overlay instance, only when they differ from the defaults, so an instance that never used them is
// byte-for-byte what it was before and a look or backup saved earlier loads unchanged. The underlying media is never touched:
// every instance of the same animation has its own edge and border.

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);
const HEX = /^#[0-9a-fA-F]{6}$/;
const colour = (v: unknown, fallback: string): string => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : fallback);
const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => ((list as readonly string[]).includes(v as string) ? (v as T) : fallback);

// ------------------------------------------------------------------ edge blending
export const EDGE_SHAPES = ['rect', 'rounded', 'circle', 'oval', 'alpha'] as const;
export type EdgeShape = (typeof EDGE_SHAPES)[number];
export const EDGE_SHAPE_LABELS: Record<EdgeShape, string> = { rect: 'Rectangle', rounded: 'Rounded rectangle', circle: 'Circle', oval: 'Oval', alpha: 'Original alpha silhouette' };
export const FEATHER_CURVES = ['smooth', 'linear', 'ease-in', 'ease-out', 'sharp'] as const;
export type FeatherCurve = (typeof FEATHER_CURVES)[number];
export const FEATHER_CURVE_LABELS: Record<FeatherCurve, string> = { smooth: 'Smooth', linear: 'Linear', 'ease-in': 'Soft start', 'ease-out': 'Soft end', sharp: 'Sharp' };

export type EdgeSettings = {
  on: boolean;
  shape: EdgeShape;
  /** How far the fade reaches in from the edge, in pixels at 1080p. */
  feather: number;
  /** Softness added only inside that band, in pixels at 1080p. The centre of the picture is never blurred. */
  blur: number;
  /** How visible the very edge stays: 0 fades to nothing, 1 leaves the edge as it was. */
  opacity: number;
  curve: FeatherCurve;
  /** Corner radius of the rounded rectangle, as a percent of the shorter side. */
  radius: number;
  /** Each side's share of the feather (0 leaves that side crisp). Used for rectangles and rounded rectangles. */
  top: number; bottom: number; left: number; right: number;
  /** Changing one side moves the other three with it. */
  linked: boolean;
};
export const DEFAULT_EDGE: EdgeSettings = { on: false, shape: 'rect', feather: 40, blur: 0, opacity: 0, curve: 'smooth', radius: 12, top: 1, bottom: 1, left: 1, right: 1, linked: true };
export const EDGE_LIMITS = { feather: [0, 300], blur: [0, 40], radius: [0, 50] } as const;

export function normalizeEdge(raw: unknown): EdgeSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<EdgeSettings>;
  const next: EdgeSettings = {
    on: r.on === true, shape: pick(EDGE_SHAPES, r.shape, DEFAULT_EDGE.shape), feather: num(r.feather, ...EDGE_LIMITS.feather, DEFAULT_EDGE.feather), blur: num(r.blur, ...EDGE_LIMITS.blur, 0),
    opacity: num(r.opacity, 0, 1, 0), curve: pick(FEATHER_CURVES, r.curve, 'smooth'), radius: num(r.radius, ...EDGE_LIMITS.radius, DEFAULT_EDGE.radius),
    top: num(r.top, 0, 1, 1), bottom: num(r.bottom, 0, 1, 1), left: num(r.left, 0, 1, 1), right: num(r.right, 0, 1, 1), linked: r.linked !== false,
  };
  return sameSettings(next, DEFAULT_EDGE) ? undefined : next;
}

// ------------------------------------------------------------------ border styling
export const BORDER_STYLES = ['solid', 'double', 'dashed', 'dotted', 'neon', 'chrome', 'gradient', 'cyberpunk', 'glitch', 'electric', 'liquid', 'holographic', 'gothic', 'hud', 'feathered'] as const;
export type BorderStyle = (typeof BORDER_STYLES)[number];
export const BORDER_STYLE_INFO: Record<BorderStyle, { label: string; hint: string; moves: boolean }> = {
  solid: { label: 'Solid', hint: 'A plain line.', moves: false },
  double: { label: 'Double', hint: 'Two thin lines with a gap, in the two colours.', moves: false },
  dashed: { label: 'Dashed', hint: 'Dashes that run along the edge.', moves: true },
  dotted: { label: 'Dotted', hint: 'Round dots that travel along the edge.', moves: true },
  neon: { label: 'Neon', hint: 'A bright tube with a glow and a slow flicker of movement.', moves: true },
  chrome: { label: 'Chrome', hint: 'Polished metal: light bands sweep around the frame.', moves: true },
  gradient: { label: 'Gradient', hint: 'The two colours blend around the frame, turning slowly.', moves: true },
  cyberpunk: { label: 'Cyberpunk', hint: 'Offset cyan and magenta lines, cut corners and data blocks.', moves: true },
  glitch: { label: 'Glitch', hint: 'A broken line whose pieces jump and split colour.', moves: true },
  electric: { label: 'Electric', hint: 'Jagged lightning that crackles along the edge.', moves: true },
  liquid: { label: 'Liquid', hint: 'A wavering, flowing edge.', moves: true },
  holographic: { label: 'Holographic', hint: 'A shifting rainbow sheen.', moves: true },
  gothic: { label: 'Gothic', hint: 'A heavy dark frame, a fine gold line and corner ornaments.', moves: true },
  hud: { label: 'HUD', hint: 'Corner brackets, tick marks and a scanning bar.', moves: true },
  feathered: { label: 'Invisible feathered edge', hint: 'No line: a soft glow just inside the edge.', moves: false },
};
export const BORDER_POSITIONS = ['inside', 'center', 'outside'] as const;
export type BorderPosition = (typeof BORDER_POSITIONS)[number];
export const BORDER_GEOMETRIES = ['canvas', 'silhouette'] as const;
export type BorderGeometry = (typeof BORDER_GEOMETRIES)[number];
export const BORDER_BLENDS = ['normal', 'screen', 'add', 'multiply', 'overlay', 'difference'] as const;
export type BorderBlend = (typeof BORDER_BLENDS)[number];
export const BORDER_BLEND_CSS: Record<BorderBlend, string> = { normal: 'normal', screen: 'screen', add: 'plus-lighter', multiply: 'multiply', overlay: 'overlay', difference: 'difference' };

export type BorderSettings = {
  on: boolean;
  style: BorderStyle;
  /** canvas: follows the picture's rectangle or edge shape. silhouette: follows the visible subject of a transparent picture. */
  geometry: BorderGeometry;
  /** Pixels at 1080p. */
  thickness: number;
  color: string;
  color2: string;
  opacity: number;
  position: BorderPosition;
  /** Corner radius as a percent of the shorter side (canvas geometry). */
  radius: number;
  glow: number;
  glowColor: string;
  /** Pixels at 1080p. */
  glowRadius: number;
  /** 0 holds the pattern still; 1 is the style's own pace. */
  speed: number;
  intensity: number;
  blend: BorderBlend;
};
export const DEFAULT_BORDER: BorderSettings = {
  on: false, style: 'solid', geometry: 'canvas', thickness: 6, color: '#00e5ff', color2: '#ff2bd6', opacity: 1, position: 'center', radius: 0, glow: 0, glowColor: '#00e5ff', glowRadius: 16, speed: 1, intensity: 1, blend: 'normal',
};
export const BORDER_LIMITS = { thickness: [1, 60], radius: [0, 50], glowRadius: [0, 80], speed: [0, 4] } as const;

export function normalizeBorder(raw: unknown): BorderSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<BorderSettings>;
  const next: BorderSettings = {
    on: r.on === true, style: pick(BORDER_STYLES, r.style, 'solid'), geometry: pick(BORDER_GEOMETRIES, r.geometry, 'canvas'), thickness: num(r.thickness, ...BORDER_LIMITS.thickness, DEFAULT_BORDER.thickness),
    color: colour(r.color, DEFAULT_BORDER.color), color2: colour(r.color2, DEFAULT_BORDER.color2), opacity: num(r.opacity, 0, 1, 1), position: pick(BORDER_POSITIONS, r.position, 'center'),
    radius: num(r.radius, ...BORDER_LIMITS.radius, 0), glow: num(r.glow, 0, 1, 0), glowColor: colour(r.glowColor, DEFAULT_BORDER.glowColor), glowRadius: num(r.glowRadius, ...BORDER_LIMITS.glowRadius, DEFAULT_BORDER.glowRadius),
    speed: num(r.speed, ...BORDER_LIMITS.speed, 1), intensity: num(r.intensity, 0, 1, 1), blend: pick(BORDER_BLENDS, r.blend, 'normal'),
  };
  return sameSettings(next, DEFAULT_BORDER) ? undefined : next;
}

function sameSettings<T extends object>(a: T, b: T): boolean {
  return (Object.keys(b) as (keyof T)[]).every((k) => a[k] === b[k]);
}

// ------------------------------------------------------------------ reusable configurations
export type EdgeBorderKind = 'edge' | 'border';
export type SavedEdgeBorder = { id: string; kind: EdgeBorderKind; name: string; edge?: EdgeSettings; border?: BorderSettings; updatedAt: string };
export const MAX_SAVED_EDGE_BORDER = 80;
const SAVED_ID = /^eb-[a-z0-9]{6,16}$/;
export function normalizeSaved(raw: unknown): SavedEdgeBorder | null {
  const r = raw as Partial<SavedEdgeBorder> | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !SAVED_ID.test(r.id) || (r.kind !== 'edge' && r.kind !== 'border')) return null;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
  if (!name) return null;
  const edge = r.kind === 'edge' ? normalizeEdge(r.edge) ?? { ...DEFAULT_EDGE } : undefined;
  const border = r.kind === 'border' ? normalizeBorder(r.border) ?? { ...DEFAULT_BORDER } : undefined;
  return { id: r.id, kind: r.kind, name, ...(edge ? { edge } : {}), ...(border ? { border } : {}), updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt.slice(0, 40) : '' };
}
export function normalizeSavedList(raw: unknown): SavedEdgeBorder[] {
  const out: SavedEdgeBorder[] = [];
  const names = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const saved = normalizeSaved(entry);
    if (!saved || out.length >= MAX_SAVED_EDGE_BORDER || out.some((o) => o.id === saved.id)) continue;
    const key = `${saved.kind}:${saved.name.toLowerCase()}`;
    if (names.has(key)) continue;
    names.add(key); out.push(saved);
  }
  return out;
}
export const newSavedId = (): string => `eb-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

// ------------------------------------------------------------------ audio modulation
/** What the audio links may do to edge and border settings (see OVERLAY_TARGETS). All are multipliers around the manual value, except hue (degrees). */
export type EdgeBorderFx = { thickness: number; opacity: number; glow: number; glowRadius: number; speed: number; feather: number; hue: number };
export const NEUTRAL_FX: EdgeBorderFx = { thickness: 1, opacity: 1, glow: 1, glowRadius: 1, speed: 1, feather: 1, hue: 0 };

/** With flash safety on, a border may brighten and move only a little, and its colour may turn only a little. */
export const SAFE_BORDER_SWING = 0.35;
export const SAFE_HUE_SWING = 45;
export function safeFx(now: EdgeBorderFx, quiet: EdgeBorderFx): EdgeBorderFx {
  return {
    thickness: Math.min(now.thickness, quiet.thickness * 1.5),
    opacity: Math.min(now.opacity, quiet.opacity + SAFE_BORDER_SWING),
    glow: Math.min(now.glow, quiet.glow + SAFE_BORDER_SWING * 2),
    glowRadius: Math.min(now.glowRadius, quiet.glowRadius * 1.5),
    speed: Math.min(now.speed, quiet.speed * 1.5),
    feather: now.feather,
    hue: clamp(now.hue, -SAFE_HUE_SWING, SAFE_HUE_SWING),
  };
}

// ------------------------------------------------------------------ the feather
export function curveOf(curve: FeatherCurve, t: number): number {
  const x = clamp(t, 0, 1);
  switch (curve) {
    case 'linear': return x;
    case 'ease-in': return x * x;
    case 'ease-out': return 1 - (1 - x) * (1 - x);
    case 'sharp': return x * x * x * x;
    default: return x * x * (3 - 2 * x);
  }
}

/**
 * How much of the picture shows at a point: 1 in the interior, falling to 0 at the edge along the curve. (x, y) are in pixels
 * inside a w × h box; `feather` is in the same pixels. Independent sides and the shape are applied here, so the centre is
 * untouched: anything further from every edge than the feather is exactly 1. The "alpha" shape has no geometry of its own
 * (it follows the picture's transparency): it returns 1 everywhere and the drawing code erodes the picture's own alpha.
 */
export function edgeWeight(x: number, y: number, w: number, h: number, e: Pick<EdgeSettings, 'shape' | 'curve' | 'radius' | 'top' | 'bottom' | 'left' | 'right'>, feather: number): number {
  if (e.shape === 'alpha' || feather <= 0) return e.shape === 'circle' || e.shape === 'oval' || e.shape === 'rounded' ? shapeWeight(x, y, w, h, e, 0.0001) : 1;
  const side = (distance: number, share: number) => (share <= 0 ? 1 : curveOf(e.curve, distance / (feather * share)));
  const fromSides = e.shape === 'circle' || e.shape === 'oval' ? 1 : Math.min(side(x, e.left), side(w - x, e.right), side(y, e.top), side(h - y, e.bottom));
  return Math.min(fromSides, e.shape === 'rect' ? 1 : shapeWeight(x, y, w, h, e, feather));
}

function shapeWeight(x: number, y: number, w: number, h: number, e: Pick<EdgeSettings, 'shape' | 'curve' | 'radius'>, feather: number): number {
  const short = Math.min(w, h);
  if (e.shape === 'rounded') {
    const r = clamp((e.radius / 100) * short, 0, short / 2);
    // Signed distance inside a rounded rectangle (positive inside).
    const qx = Math.abs(x - w / 2) - (w / 2 - r);
    const qy = Math.abs(y - h / 2) - (h / 2 - r);
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    const d = -(outside + Math.min(Math.max(qx, qy), 0) - r);
    return curveOf(e.curve, d / feather);
  }
  // A circle uses the shorter side; an oval the whole box. Distance is measured along the radius, scaled to the shorter semi-axis.
  const a = e.shape === 'circle' ? short / 2 : w / 2;
  const b = e.shape === 'circle' ? short / 2 : h / 2;
  const nx = (x - w / 2) / a; const ny = (y - h / 2) / b;
  const d = (1 - Math.hypot(nx, ny)) * Math.min(a, b);
  return curveOf(e.curve, d / feather);
}

/** A small RGBA picture of the feather (alpha = how much shows), at most `maxSide` pixels on the longer side. */
export function buildEdgeMask(width: number, height: number, e: EdgeSettings, featherPx: number, maxSide = 384, bakeEdgeOpacity = false): { width: number; height: number; data: Uint8ClampedArray } {
  const k = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(2, Math.round(width * k)); const h = Math.max(2, Math.round(height * k));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let py = 0; py < h; py += 1) {
    for (let px = 0; px < w; px += 1) {
      let weight = edgeWeight(((px + 0.5) / w) * width, ((py + 0.5) / h) * height, width, height, e, featherPx);
      // With the edge opacity baked in, the picture is the visibility itself: opacity at the very edge, 1 in the interior.
      if (bakeEdgeOpacity) weight = e.opacity + (1 - e.opacity) * weight;
      const i = (py * w + px) * 4;
      data[i + 3] = Math.round(weight * 255);
    }
  }
  return { width: w, height: h, data };
}

/** The pixel size of the feather for the picture: the setting is at 1080p and follows the stage's height; never beyond half the shorter side. */
export const featherPixels = (feather: number, fx: number, stageHeight: number, boxW: number, boxH: number): number =>
  clamp(feather * fx * (stageHeight / 1080), 0, Math.min(boxW, boxH) / 2);

// ------------------------------------------------------------------ colour and geometry helpers (used by the drawing code)
const hexToRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const toHex = (r: number, g: number, b: number): string => `#${[r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
export function lerpColor(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a); const [br, bg, bb] = hexToRgb(b); const k = clamp(t, 0, 1);
  return toHex(ar + (br - ar) * k, ag + (bg - ag) * k, ab + (bb - ab) * k);
}
export function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360; const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + hh / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return toHex(f(0) * 255, f(8) * 255, f(4) * 255);
}
/** Turns a colour's hue by `degrees` (saturation and lightness stay). */
export function shiftHue(hex: string, degrees: number): string {
  if (!degrees) return hex;
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2; const d = max - min;
  let h = 0; let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return hslToHex(h + degrees, s, l);
}

export type PerimeterPoint = { x: number; y: number; nx: number; ny: number; u: number };
/**
 * Points evenly spaced around a rounded rectangle (radius `r`, 0 for square corners) or an ellipse, `inset` pixels in from the
 * edge (negative = outside), with the outward normal at each. `u` runs 0..1 around the shape. Used by the styles that draw
 * a line of their own (electric, liquid, glitch, dotted).
 */
export function samplePerimeter(w: number, h: number, shape: 'rect' | 'ellipse', r: number, inset: number, count: number): PerimeterPoint[] {
  const out: PerimeterPoint[] = [];
  const n = Math.max(8, Math.round(count));
  if (shape === 'ellipse') {
    const a = Math.max(1, w / 2 - inset); const b = Math.max(1, h / 2 - inset);
    for (let i = 0; i < n; i += 1) {
      const t = (i / n) * Math.PI * 2; const nx0 = Math.cos(t) / a; const ny0 = Math.sin(t) / b; const m = Math.hypot(nx0, ny0) || 1;
      out.push({ x: w / 2 + a * Math.cos(t), y: h / 2 + b * Math.sin(t), nx: nx0 / m, ny: ny0 / m, u: i / n });
    }
    return out;
  }
  const rr = clamp(r - inset, 0, Math.min(w, h) / 2 - inset);
  const x0 = inset; const y0 = inset; const x1 = w - inset; const y1 = h - inset;
  const sw = Math.max(0, x1 - x0 - 2 * rr); const sh = Math.max(0, y1 - y0 - 2 * rr);
  const arc = (Math.PI / 2) * rr;
  const total = 2 * sw + 2 * sh + 4 * arc;
  for (let i = 0; i < n; i += 1) {
    let s = (i / n) * total;
    let x: number; let y: number; let nx: number; let ny: number;
    if (s < sw) { x = x0 + rr + s; y = y0; nx = 0; ny = -1; }
    else if ((s -= sw) < arc) { const t = s / (rr || 1); x = x1 - rr + Math.sin(t) * rr; y = y0 + rr - Math.cos(t) * rr; nx = Math.sin(t); ny = -Math.cos(t); }
    else if ((s -= arc) < sh) { x = x1; y = y0 + rr + s; nx = 1; ny = 0; }
    else if ((s -= sh) < arc) { const t = s / (rr || 1); x = x1 - rr + Math.cos(t) * rr; y = y1 - rr + Math.sin(t) * rr; nx = Math.cos(t); ny = Math.sin(t); }
    else if ((s -= arc) < sw) { x = x1 - rr - s; y = y1; nx = 0; ny = 1; }
    else if ((s -= sw) < arc) { const t = s / (rr || 1); x = x0 + rr - Math.sin(t) * rr; y = y1 - rr + Math.cos(t) * rr; nx = -Math.sin(t); ny = Math.cos(t); }
    else if ((s -= arc) < sh) { x = x0; y = y1 - rr - s; nx = -1; ny = 0; }
    else { s -= sh; const t = s / (rr || 1); x = x0 + rr - Math.cos(t) * rr; y = y0 + rr - Math.sin(t) * rr; nx = -Math.cos(t); ny = -Math.sin(t); }
    out.push({ x, y, nx, ny, u: i / n });
  }
  return out;
}

// ------------------------------------------------------------------ the instance, with a saved configuration applied
/** Linked sides: changing one moves the others. Returns the new settings. */
export function setSide(e: EdgeSettings, side: 'top' | 'bottom' | 'left' | 'right', value: number): EdgeSettings {
  const v = clamp(value, 0, 1);
  return e.linked ? { ...e, top: v, bottom: v, left: v, right: v } : { ...e, [side]: v };
}
