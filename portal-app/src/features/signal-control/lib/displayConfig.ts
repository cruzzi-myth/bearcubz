// Projector output settings (Stage K), pure: how the picture is placed in the projector window (fit, fill, stretch, a small shift and zoom, a
// safe area) and how it is tuned (brightness, contrast, gamma, colour temperature), plus the alignment test patterns. These are the settings
// of the program output only: they never change the show, they are saved on this computer, and they are kept apart from the projector's own
// controls (Signal Control does not try to replace a projector's keystone or colour menus; it offers only light software trim).
import { clamp01 } from './analysis.ts';

export const FIT_MODES = ['fit', 'fill', 'stretch'] as const;
export type FitMode = (typeof FIT_MODES)[number];
export const PATTERNS = ['off', 'grid', 'bars', 'checker', 'white', 'black', 'crosshair'] as const;
export type Pattern = (typeof PATTERNS)[number];
export type OutputSettings = {
  fit: FitMode;
  /** Shift and zoom of the picture inside the window, in percent of the window. */
  shiftX: number; shiftY: number; zoom: number;
  /** 1 = unchanged. */
  brightness: number; contrast: number; gamma: number;
  /** Colour temperature in kelvin the picture should look like (6500 = unchanged). */
  temperatureK: number;
  /** Percent of the window, on each side, outside which nothing important should sit; drawn as guides while a pattern is shown. */
  safeAreaPct: number;
  /** Aspect ratio of the picture the show makes, as "w:h"; the window may differ. */
  aspect: '16:9' | '16:10' | '4:3' | '21:9' | '1:1';
};
export const DEFAULT_OUTPUT: OutputSettings = { fit: 'fit', shiftX: 0, shiftY: 0, zoom: 1, brightness: 1, contrast: 1, gamma: 1, temperatureK: 6500, safeAreaPct: 0, aspect: '16:9' };
export const OUTPUT_LIMITS = { shiftX: [-25, 25], shiftY: [-25, 25], zoom: [0.5, 1.5], brightness: [0.5, 1.3], contrast: [0.6, 1.4], gamma: [0.6, 2.2], temperatureK: [3000, 9500], safeAreaPct: [0, 15] } as const;
const num = (v: unknown, [lo, hi]: readonly [number, number] | readonly number[], d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function normalizeOutput(raw: unknown): OutputSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<OutputSettings>;
  const L = OUTPUT_LIMITS;
  return {
    fit: (FIT_MODES as readonly string[]).includes(r.fit as string) ? (r.fit as FitMode) : 'fit',
    shiftX: num(r.shiftX, L.shiftX, 0), shiftY: num(r.shiftY, L.shiftY, 0), zoom: num(r.zoom, L.zoom, 1),
    brightness: num(r.brightness, L.brightness, 1), contrast: num(r.contrast, L.contrast, 1), gamma: num(r.gamma, L.gamma, 1),
    temperatureK: num(r.temperatureK, L.temperatureK, 6500), safeAreaPct: num(r.safeAreaPct, L.safeAreaPct, 0),
    aspect: (['16:9', '16:10', '4:3', '21:9', '1:1'] as const).find((a) => a === r.aspect) ?? '16:9',
  };
}
export const isDefaultOutput = (s: OutputSettings): boolean => JSON.stringify(s) === JSON.stringify(DEFAULT_OUTPUT);

export const aspectOf = (a: OutputSettings['aspect']): number => { const [w, h] = a.split(':').map(Number); return w / h; };

/**
 * The rectangle the picture occupies inside a window (all in pixels), for each mode: fit keeps the whole picture and bars the rest, fill covers
 * the whole window and crops, stretch fills the window and distorts. The shift and zoom are applied after.
 */
export function pictureRect(win: { w: number; h: number }, s: OutputSettings): { x: number; y: number; w: number; h: number } {
  const a = aspectOf(s.aspect); const winA = win.w / win.h;
  let w = win.w; let h = win.h;
  if (s.fit === 'fit') { if (winA > a) w = win.h * a; else h = win.w / a; }
  else if (s.fit === 'fill') { if (winA > a) h = win.w / a; else w = win.h * a; }
  w *= s.zoom; h *= s.zoom;
  return { x: (win.w - w) / 2 + (s.shiftX / 100) * win.w, y: (win.h - h) / 2 + (s.shiftY / 100) * win.h, w, h };
}

/** Per-channel gain for a colour temperature (a standard black-body approximation), normalised so 6500 K is exactly 1, 1, 1. */
export function temperatureGain(k: number): [number, number, number] {
  const rgb = (t: number): [number, number, number] => {
    const x = t / 100;
    const r = x <= 66 ? 255 : 329.698727446 * Math.pow(x - 60, -0.1332047592);
    const g = x <= 66 ? 99.4708025861 * Math.log(x) - 161.1195681661 : 288.1221695283 * Math.pow(x - 60, -0.0755148492);
    const b = x >= 66 ? 255 : x <= 19 ? 0 : 138.5177312231 * Math.log(x - 10) - 305.0447927307;
    return [Math.min(255, Math.max(0, r)) / 255, Math.min(255, Math.max(0, g)) / 255, Math.min(255, Math.max(0, b)) / 255];
  };
  // The picture should LOOK like `k`: a warm (low) value adds red and removes blue.
  const [tr, tg, tb] = rgb(k); const [nr, ng, nb] = rgb(6500);
  return [tr / nr, tg / ng, tb / nb].map((v) => Math.round(Math.min(1.25, Math.max(0.5, v)) * 1000) / 1000) as [number, number, number];
}

/** What the projector window applies: a CSS filter chain (brightness, contrast) and an SVG colour matrix plus a gamma exponent for the rest. */
export function filterPlan(s: OutputSettings): { css: string; matrix: string | null; gammaExponent: number | null } {
  const [r, g, b] = temperatureGain(s.temperatureK);
  const warm = r !== 1 || g !== 1 || b !== 1;
  const parts: string[] = [];
  if (s.brightness !== 1) parts.push(`brightness(${s.brightness.toFixed(3)})`);
  if (s.contrast !== 1) parts.push(`contrast(${s.contrast.toFixed(3)})`);
  return { css: parts.join(' ') || 'none', matrix: warm ? `${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0` : null, gammaExponent: s.gamma !== 1 ? 1 / s.gamma : null };
}

/** The safe-area guide, as a rectangle in the window. */
export const safeAreaRect = (win: { w: number; h: number }, s: OutputSettings): { x: number; y: number; w: number; h: number } => {
  const px = (s.safeAreaPct / 100) * win.w; const py = (s.safeAreaPct / 100) * win.h;
  return { x: px, y: py, w: win.w - 2 * px, h: win.h - 2 * py };
};

/** A test pattern as drawing instructions (so it can be drawn the same way on any size), never as stored pictures. */
export type Shape = { kind: 'rect'; x: number; y: number; w: number; h: number; fill: string } | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number };
export function patternShapes(pattern: Pattern, win: { w: number; h: number }): Shape[] {
  const out: Shape[] = [];
  if (pattern === 'white') return [{ kind: 'rect', x: 0, y: 0, w: win.w, h: win.h, fill: '#ffffff' }];
  if (pattern === 'black') return [{ kind: 'rect', x: 0, y: 0, w: win.w, h: win.h, fill: '#000000' }];
  if (pattern === 'bars') { const colours = ['#ffffff', '#ffff00', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#0000ff', '#000000']; colours.forEach((fill, i) => out.push({ kind: 'rect', x: (win.w / 8) * i, y: 0, w: win.w / 8, h: win.h, fill })); return out; }
  if (pattern === 'checker') { const n = 16; const cw = win.w / n; const ch = win.h / (n * (win.h / win.w)); for (let y = 0; y * ch < win.h; y += 1) for (let x = 0; x < n; x += 1) if ((x + y) % 2 === 0) out.push({ kind: 'rect', x: x * cw, y: y * ch, w: cw, h: ch, fill: '#ffffff' }); return out; }
  if (pattern === 'grid' || pattern === 'crosshair') {
    out.push({ kind: 'rect', x: 0, y: 0, w: win.w, h: win.h, fill: '#000000' });
    if (pattern === 'grid') { for (let i = 0; i <= 16; i += 1) out.push({ kind: 'line', x1: (win.w / 16) * i, y1: 0, x2: (win.w / 16) * i, y2: win.h, stroke: '#ffffff', width: i % 4 === 0 ? 3 : 1 }); for (let j = 0; j <= 9; j += 1) out.push({ kind: 'line', x1: 0, y1: (win.h / 9) * j, x2: win.w, y2: (win.h / 9) * j, stroke: '#ffffff', width: j % 3 === 0 ? 3 : 1 }); }
    out.push({ kind: 'line', x1: win.w / 2, y1: 0, x2: win.w / 2, y2: win.h, stroke: '#ff3030', width: 2 }, { kind: 'line', x1: 0, y1: win.h / 2, x2: win.w, y2: win.h / 2, stroke: '#ff3030', width: 2 });
    out.push({ kind: 'line', x1: 0, y1: 0, x2: win.w, y2: win.h, stroke: '#30ff30', width: 1 }, { kind: 'line', x1: win.w, y1: 0, x2: 0, y2: win.h, stroke: '#30ff30', width: 1 });
  }
  return out;
}

/** What a window knows about its display, kept short and free of anything that identifies the person. */
export type DisplayInfo = { index: number; label: string; width: number; height: number; scale: number; primary: boolean; internal: boolean };
export const describeDisplay = (d: DisplayInfo): string => `${d.label || `Display ${d.index + 1}`} · ${d.width}×${d.height}${d.scale > 1 ? ` (×${d.scale})` : ''}${d.primary ? ' · main' : ''}`;
/** True when the picture would be drawn outside a safe area or clipped by the window: warned about in the output panel. */
export const clipsPicture = (win: { w: number; h: number }, s: OutputSettings): boolean => { const r = pictureRect(win, s); return r.x < -0.5 || r.y < -0.5 || r.x + r.w > win.w + 0.5 || r.y + r.h > win.h + 0.5; };
export const luminanceGuard = (s: OutputSettings): number => clamp01(s.brightness * Math.pow(s.contrast, 0.5));
