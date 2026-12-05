// Canvas drawing for the built-in generators. Every frame is worked out from the animation clock and the current
// values alone — nothing is carried over from the frame before — so the preview and the projector draw the same
// picture from the same numbers, and a projector opened mid-show matches at once. Movement comes from smooth noise
// that changes through time, so paths keep evolving instead of repeating.
// Energy, beat and sound change shape and movement only. Brightness is decided by the resolver's flash limiter.
import type { GeneratorId, GeneratorValues } from '../lib/generators.ts';

export type GeneratorFrame = {
  w: number;
  h: number;
  /** The animation clock in seconds. */
  phase: number;
  energy: number;
  beat: number;
  spectrum: readonly number[] | null;
  waveform: readonly number[] | null;
  values: GeneratorValues;
  /** 0.35..1: how much detail the performance budget allows. */
  detail: number;
};

const TAU = Math.PI * 2;
const frac = (v: number) => v - Math.floor(v);
const clamp01 = (v: number) => (v > 1 ? 1 : v > 0 ? v : 0);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A fixed pseudo-random 0..1 for element `i`: the same in every window. */
export const scatter = (i: number, salt: number): number => frac(Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453);

const lattice = (x: number, y: number, z: number) => frac(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453);
const ease = (t: number) => t * t * (3 - 2 * t);
/** Smooth value noise, 0..1. */
export function noise(x: number, y: number, z: number): number {
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [fx, fy, fz] = [ease(x - ix), ease(y - iy), ease(z - iz)];
  const at = (dx: number, dy: number, dz: number) => lattice(ix + dx, iy + dy, iz + dz);
  return lerp(
    lerp(lerp(at(0, 0, 0), at(1, 0, 0), fx), lerp(at(0, 1, 0), at(1, 1, 0), fx), fy),
    lerp(lerp(at(0, 0, 1), at(1, 0, 1), fx), lerp(at(0, 1, 1), at(1, 1, 1), fx), fy),
    fz,
  );
}
/** -1..1 */
const wander = (a: number, b: number, t: number) => noise(a, b, t) * 2 - 1;

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
export function mixColour(a: string, b: string, t: number, alpha = 1): string {
  const [p, q] = [rgb(a), rgb(b)];
  return `rgba(${Math.round(lerp(p[0], q[0], t))},${Math.round(lerp(p[1], q[1], t))},${Math.round(lerp(p[2], q[2], t))},${Math.round(clamp01(alpha) * 1000) / 1000})`;
}

const num = (f: GeneratorFrame, id: string) => f.values[id] as number;
const str = (f: GeneratorFrame, id: string) => f.values[id] as string;
const colourA = (f: GeneratorFrame) => str(f, 'colorA');
const colourB = (f: GeneratorFrame) => str(f, 'colorB');
const gradientAcross = (ctx: CanvasRenderingContext2D, f: GeneratorFrame, alpha = 1) => {
  const g = ctx.createLinearGradient(0, 0, f.w, 0);
  g.addColorStop(0, mixColour(colourA(f), colourB(f), 0, alpha));
  g.addColorStop(1, mixColour(colourA(f), colourB(f), 1, alpha));
  return g;
};
/** Line weights and point sizes are written for a 720-pixel-tall frame. */
const unit = (f: GeneratorFrame) => Math.max(0.35, f.h / 720);
const frameUnit = (f: GeneratorFrame) => Math.max(0.35, f.w / 1280);

function particles(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const count = Math.round(num(f, 'count') * f.detail);
  const flow = num(f, 'flow');
  const rise = num(f, 'rise');
  const depth = num(f, 'depth');
  const reach = flow * 0.22 * (0.6 + f.energy);
  for (let i = 0; i < count; i += 1) {
    const near = 1 - depth * scatter(i, 7); // nearer points are larger, brighter and move more
    const x0 = scatter(i, 1);
    const y0 = scatter(i, 2);
    // Two octaves of noise moving through time: a flow field whose currents keep changing.
    const x = frac(x0 + wander(x0 * 2.6, y0 * 2.6, f.phase * 0.075) * reach + wander(x0 * 6.1 + 9, y0 * 6.1, f.phase * 0.16) * reach * 0.4 + 1);
    const y = frac(y0 - f.phase * rise * 0.028 * (0.4 + near) + wander(x0 * 2.6 + 31, y0 * 2.6, f.phase * 0.075) * reach + 100);
    const twinkle = 0.62 + 0.38 * Math.sin(f.phase * (0.5 + scatter(i, 4) * 1.4) + scatter(i, 5) * TAU);
    const radius = num(f, 'size') * (0.5 + near * 0.9) * (1 + f.energy * 0.35) * unit(f) * 1.5;
    ctx.fillStyle = mixColour(colourA(f), colourB(f), noise(x0 * 3, y0 * 3, f.phase * 0.05), (0.35 + near * 0.65) * twinkle);
    ctx.beginPath();
    ctx.arc(x * f.w, y * f.h, radius, 0, TAU);
    ctx.fill();
  }
}

function starfield(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const count = Math.round(num(f, 'count') * f.detail);
  const travel = num(f, 'travel');
  const wanderAmount = num(f, 'wander');
  const cx = f.w * (0.5 + wander(3.1, 0.4, f.phase * 0.045) * 0.22 * wanderAmount);
  const cy = f.h * (0.5 + wander(8.7, 1.9, f.phase * 0.038) * 0.22 * wanderAmount);
  const roll = wander(5.5, 2.2, f.phase * 0.03) * wanderAmount * 0.9;
  const streak = num(f, 'streak') * (0.5 + f.energy);
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i += 1) {
    const z = 1 - frac(scatter(i, 3) + f.phase * travel * 0.12);
    const angle = scatter(i, 1) * TAU + roll;
    const spread = 0.06 + scatter(i, 2) * 0.94;
    const project = (depth: number) => spread / (depth * 0.9 + 0.1);
    const r = project(z) * f.w * 0.16;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (x < -20 || x > f.w + 20 || y < -20 || y > f.h + 20) continue;
    const closeness = 1 - z;
    // Fading in at the far end and out as it arrives, so nothing pops into view.
    const alpha = clamp01(closeness * 4) * clamp01(z * 12) * (0.35 + closeness * 0.65);
    const width = num(f, 'size') * (0.4 + closeness * 1.8) * (1 + f.energy * 0.25) * unit(f);
    const tail = travel > 0 ? project(Math.min(1, z + streak * travel * 0.12)) * f.w * 0.16 : r;
    ctx.strokeStyle = mixColour(colourA(f), colourB(f), scatter(i, 6), alpha);
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * Math.min(r, tail), cy + Math.sin(angle) * Math.min(r, tail));
    ctx.lineTo(x + 0.01, y);
    ctx.stroke();
  }
}

const SIDES: Record<string, number> = { circle: 96, hexagon: 6, triangle: 3, square: 4 };
function rings(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const count = Math.round(num(f, 'count'));
  const form = str(f, 'form');
  const sides = SIDES[form] ?? 96;
  const steps = form === 'circle' ? Math.max(40, Math.round(96 * f.detail)) : sides * 14;
  const size = Math.min(f.w, f.h) / 2;
  const distort = num(f, 'distort') * (0.35 + f.energy);
  const breaks = num(f, 'breaks');
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i += 1) {
    const age = frac(i / count + f.phase * num(f, 'travel') * 0.25);
    const radius = size * (0.08 + age * 0.84);
    const turn = f.phase * num(f, 'turn') * 0.5 * (i % 2 ? 1 : -0.7) + i * 0.4;
    ctx.strokeStyle = mixColour(colourA(f), colourB(f), age, Math.sin(Math.PI * age) * 0.95);
    ctx.lineWidth = Math.max(0.5, num(f, 'weight') * (1 + f.energy * 0.3) * size * 0.008);
    ctx.beginPath();
    let drawing = false;
    for (let s = 0; s <= steps; s += 1) {
      const u = s / steps;
      const angle = u * TAU;
      // A circle sampled around; a polygon by walking its flat sides.
      const flat = form === 'circle' ? 1 : Math.cos(Math.PI / sides) / Math.cos((((angle + TAU) % (TAU / sides))) - Math.PI / sides);
      const bend = 1 + wander(Math.cos(angle) * 1.6 + i, Math.sin(angle) * 1.6, f.phase * 0.22) * distort * 0.14;
      const r = radius * flat * bend;
      const x = f.w / 2 + Math.cos(angle + turn) * r;
      const y = f.h / 2 + Math.sin(angle + turn) * r;
      const open = breaks > 0 && noise(u * 5 + i * 3.7, i, f.phase * 0.12) < breaks * 0.42;
      if (open) { drawing = false; continue; }
      if (drawing) ctx.lineTo(x, y); else { ctx.moveTo(x, y); drawing = true; }
    }
    ctx.stroke();
  }
}

function grid(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const lines = Math.round(num(f, 'lines'));
  const mode = str(f, 'mode');
  const offset = frac(f.phase * num(f, 'scroll') * 3);
  const waves = num(f, 'wave') * (0.35 + f.energy);
  const weight = num(f, 'weight') * frameUnit(f) * 1.4;
  const across = Math.max(16, Math.round(48 * f.detail));
  const surface = (u: number, v: number) => wander(u * 3.1, v * 3.1, f.phase * 0.23) * waves;
  const path = (points: [number, number][]) => { ctx.beginPath(); points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); };
  ctx.lineWidth = weight;
  if (mode === 'floor') {
    const horizon = f.h * num(f, 'horizon');
    const depthAt = (d: number) => horizon + (f.h - horizon) * (0.09 / (1.09 - d)); // d: 0 far .. 1 near
    const height = (u: number, d: number) => surface(u * 2.2, d * 2.2 - f.phase * num(f, 'scroll') * 0.5) * f.h * 0.07 * d;
    for (let i = 0; i < lines; i += 1) {
      const d = (i + offset) / lines;
      ctx.strokeStyle = mixColour(colourB(f), colourA(f), d, clamp01(d * 2.2));
      path(Array.from({ length: across + 1 }, (_, k) => { const u = k / across; return [u * f.w, depthAt(d) - height(u, d)] as [number, number]; }));
    }
    const columns = lines + 6;
    ctx.strokeStyle = mixColour(colourA(f), colourB(f), 0.5, 0.65);
    for (let c = 0; c <= columns; c += 1) {
      const near = (c / columns - 0.5) * f.w * 3.4;
      path(Array.from({ length: 25 }, (_, k) => {
        const d = k / 24;
        const spread = 0.09 / (1.09 - d);
        const x = f.w / 2 + near * spread;
        return [x, depthAt(d) - height(x / f.w, d)] as [number, number];
      }));
    }
  } else if (mode === 'mesh') {
    const columns = Math.round(lines * 1.4);
    const displace = (u: number, v: number): [number, number] => [(u + surface(u, v) * 0.045) * f.w, (v + surface(u + 7, v) * 0.075) * f.h];
    for (let i = -1; i <= lines; i += 1) {
      const v = (i + offset) / lines;
      ctx.strokeStyle = mixColour(colourA(f), colourB(f), clamp01(v), 0.8);
      path(Array.from({ length: across + 1 }, (_, k) => displace(k / across, v)));
    }
    ctx.strokeStyle = gradientAcross(ctx, f, 0.55);
    for (let c = 0; c <= columns; c += 1) path(Array.from({ length: across + 1 }, (_, k) => displace(c / columns, k / across)));
  } else {
    for (let i = 0; i < lines; i += 1) {
      const d = (i + offset) / lines;
      const scale = 0.04 / (1.04 - d);
      ctx.strokeStyle = mixColour(colourB(f), colourA(f), d, clamp01(d * 1.6));
      const turn = wander(1.3, d * 1.7, f.phase * 0.13) * waves * 0.5;
      path(Array.from({ length: 9 }, (_, k) => {
        const angle = (k / 8) * TAU + Math.PI / 8 + turn;
        return [f.w / 2 + Math.cos(angle) * f.w * 0.72 * scale, f.h / 2 + Math.sin(angle) * f.h * 0.86 * scale] as [number, number];
      }));
    }
    ctx.strokeStyle = mixColour(colourA(f), colourB(f), 0.5, 0.4);
    for (let k = 0; k < 8; k += 1) {
      path(Array.from({ length: 13 }, (_, j) => {
        const d = j / 12;
        const scale = 0.04 / (1.04 - d);
        const angle = (k / 8) * TAU + Math.PI / 8 + wander(1.3, d * 1.7, f.phase * 0.13) * waves * 0.5;
        return [f.w / 2 + Math.cos(angle) * f.w * 0.72 * scale, f.h / 2 + Math.sin(angle) * f.h * 0.86 * scale] as [number, number];
      }));
    }
  }
}

/** The loudest value in each of `count` equal slices of the spectrum. */
export function resample(values: readonly number[], count: number): number[] {
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i / count) * values.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / count) * values.length));
    let peak = 0;
    for (let k = from; k < to && k < values.length; k += 1) peak = Math.max(peak, values[k]);
    return peak;
  });
}

function spectrum(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  if (!f.spectrum?.length) return; // no input: nothing is drawn, rather than something that looks like sound
  const values = resample(f.spectrum, Math.round(num(f, 'bars')));
  const style = str(f, 'style');
  const reach = num(f, 'height') * (0.62 + f.energy * 0.38) * f.h;
  const slot = f.w / values.length;
  const width = Math.max(1, slot * (1 - num(f, 'gap')));
  ctx.fillStyle = gradientAcross(ctx, f);
  ctx.strokeStyle = gradientAcross(ctx, f);
  if (style === 'line') {
    ctx.lineWidth = Math.max(1.5, f.h * 0.018);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    values.forEach((v, i) => { const x = (i + 0.5) * slot; const y = f.h * 0.97 - v * reach * 0.94; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke();
    return;
  }
  values.forEach((v, i) => {
    const x = i * slot + (slot - width) / 2;
    if (style === 'mirrored') { const half = Math.max(1, (v * reach) / 2); ctx.fillRect(x, f.h / 2 - half, width, half * 2); }
    else if (style === 'dots') { ctx.beginPath(); ctx.arc(x + width / 2, f.h * 0.94 - v * reach * 0.88, Math.max(1, Math.min(width / 2, f.h * 0.05)), 0, TAU); ctx.fill(); }
    else { const bar = Math.max(1, v * reach); ctx.fillRect(x, f.h - bar, width, bar); }
  });
}

function radial(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  if (!f.spectrum?.length) return;
  const count = Math.round(num(f, 'bars'));
  const mirrored = f.values.mirror === true;
  const half = resample(f.spectrum, mirrored ? Math.ceil(count / 2) : count);
  const values = Array.from({ length: count }, (_, i) => (mirrored ? half[Math.min(half.length - 1, i < count / 2 ? i : count - 1 - i)] : half[i]));
  const size = Math.min(f.w, f.h) / 2;
  const inner = size * num(f, 'radius') * (0.94 + f.energy * 0.14);
  const length = Math.max(0, size * 0.97 - inner) * num(f, 'length');
  const turn = f.phase * num(f, 'turn') * 0.35 - Math.PI / 2;
  const style = str(f, 'style');
  const at = (i: number, r: number): [number, number] => { const a = (i / count) * TAU + turn; return [f.w / 2 + Math.cos(a) * r, f.h / 2 + Math.sin(a) * r]; };
  ctx.strokeStyle = gradientAcross(ctx, f);
  ctx.fillStyle = gradientAcross(ctx, f);
  ctx.lineCap = 'round';
  if (style === 'blob') {
    ctx.lineWidth = Math.max(1.2, size * 0.012);
    for (const [share, wobble] of [[1, 0], [0.62, 2.1]] as const) {
      ctx.beginPath();
      for (let i = 0; i <= count; i += 1) {
        const k = i % count;
        const drift = wander(Math.cos((k / count) * TAU) * 2 + wobble, Math.sin((k / count) * TAU) * 2, f.phase * 0.3) * size * 0.035;
        const [x, y] = at(i, inner + values[k] * length * share + drift);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
    return;
  }
  ctx.lineWidth = Math.max(1, ((TAU * inner) / count) * 0.55);
  for (let i = 0; i < count; i += 1) {
    if (style === 'dots') { const [x, y] = at(i, inner + values[i] * length); ctx.beginPath(); ctx.arc(x, y, ctx.lineWidth / 2 + 0.5, 0, TAU); ctx.fill(); continue; }
    const [x1, y1] = at(i, inner);
    const [x2, y2] = at(i, inner + values[i] * length + 1);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
}

function waveform(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  if (!f.waveform?.length) return;
  const layers = Math.round(num(f, 'layers'));
  const style = str(f, 'style');
  const spread = num(f, 'spread');
  const amplitude = num(f, 'amplitude') * (0.6 + f.energy * 0.8) * f.h * 0.44;
  const weight = num(f, 'weight') * unit(f) * 2.2;
  const points = f.waveform.length;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let layer = layers - 1; layer >= 0; layer -= 1) {
    const share = 1 - layer / (layers + 1);
    const line = Array.from({ length: points }, (_, i) => {
      const u = i / (points - 1);
      const taper = Math.sin(Math.PI * u) ** 0.35; // the ends settle on the centre line
      const lift = layer ? wander(u * 3 + layer * 5.3, layer, f.phase * 0.32) * spread * f.h * 0.2 : 0;
      const sample = f.waveform![(i + layer * 3) % points];
      return [u * f.w, f.h / 2 + (sample * amplitude * share + lift) * taper] as [number, number];
    });
    const alpha = layer ? 0.5 * share : 1;
    ctx.strokeStyle = gradientAcross(ctx, f, alpha);
    ctx.fillStyle = gradientAcross(ctx, f, style === 'ribbon' ? alpha * 0.28 : alpha);
    ctx.lineWidth = Math.max(0.8, weight * share);
    if (style === 'dots') { for (let i = 0; i < points; i += 2) { ctx.beginPath(); ctx.arc(line[i][0], line[i][1], Math.max(0.8, weight * share * 0.7), 0, TAU); ctx.fill(); } continue; }
    ctx.beginPath();
    line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (style === 'ribbon') {
      for (let i = points - 1; i >= 0; i -= 1) ctx.lineTo(line[i][0], f.h - line[i][1]);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    }
    ctx.stroke();
  }
}

function scan(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const mode = str(f, 'mode');
  const direction = str(f, 'direction');
  const upright = direction === 'right' || direction === 'left';
  const sign = direction === 'up' || direction === 'left' ? -1 : 1;
  const long = upright ? f.w : f.h;
  const span = upright ? f.h : f.w;
  const bend = num(f, 'bend') * (0.35 + f.energy) * long * 0.06;
  const travel = f.phase * num(f, 'sweep');
  const segments = Math.max(12, Math.round(36 * f.detail));
  const point = (along: number, u: number): [number, number] => (upright ? [along, u * span] : [u * span, along]);
  const curve = (along: number, u: number, k: number) => along + wander(u * 2.4 + k * 3.3, k, f.phase * 0.27) * bend;
  if (mode === 'sweep') {
    const count = Math.round(num(f, 'count'));
    const half = (num(f, 'thickness') * long) / 2;
    for (let k = 0; k < count; k += 1) {
      const position = frac(k / count + travel * 0.5);
      const centre = (sign > 0 ? position : 1 - position) * (long + half * 4) - half * 2;
      // A soft bar: several nested bands, each faint.
      for (let step = 5; step >= 1; step -= 1) {
        const reach = (half * step) / 5;
        ctx.fillStyle = mixColour(colourA(f), colourB(f), k / Math.max(1, count - 1), step === 1 ? 0.6 : 0.13);
        ctx.beginPath();
        for (let i = 0; i <= segments; i += 1) { const [x, y] = point(curve(centre - reach, i / segments, k), i / segments); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
        for (let i = segments; i >= 0; i -= 1) { const [x, y] = point(curve(centre + reach, i / segments, k), i / segments); ctx.lineTo(x, y); }
        ctx.closePath();
        ctx.fill();
      }
    }
    return;
  }
  const sets = mode === 'interference' ? 2 : 1;
  const spacing = Math.max(4, long / (mode === 'interference' ? 34 : 90));
  for (let set = 0; set < sets; set += 1) {
    const gap = spacing * (set ? 1.13 : 1);
    const offset = frac(travel * 2) * gap * (set ? -sign : sign);
    ctx.strokeStyle = mixColour(colourA(f), colourB(f), set, mode === 'interference' ? 0.5 : 0.42);
    ctx.lineWidth = Math.max(0.6, gap * num(f, 'thickness') * 3.5);
    for (let at = -gap; at <= long + gap; at += gap) {
      ctx.beginPath();
      for (let i = 0; i <= segments; i += 1) { const [x, y] = point(curve(at + offset, i / segments, set * 4 + 1), i / segments); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
      ctx.stroke();
    }
  }
}

/** Where trail `k`'s head is at time `t`, in -1..1. */
export function trailPoint(k: number, t: number, curl: number): [number, number] {
  const x = wander(k * 7.31, 0.5, t * 0.19) * 1.5 + wander(k * 3.77 + 20, 4.2, t * 0.47) * 0.45 + Math.cos(t * (0.7 + scatter(k, 1) * 0.8) + k * 2.4) * curl * 0.28;
  const y = wander(k * 5.17 + 40, 1.5, t * 0.17) * 1.5 + wander(k * 2.93 + 60, 8.1, t * 0.43) * 0.45 + Math.sin(t * (0.6 + scatter(k, 2) * 0.9) + k * 1.7) * curl * 0.28;
  return [Math.tanh(x), Math.tanh(y)];
}

function trails(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const count = Math.max(1, Math.round(num(f, 'count') * Math.max(0.5, f.detail)));
  const seconds = 0.4 + num(f, 'length') * 3.4;
  const segments = Math.max(18, Math.round(40 * f.detail));
  const curl = num(f, 'curl');
  const reach = num(f, 'reach') * (0.85 + f.energy * 0.2);
  const weight = num(f, 'weight') * unit(f) * 1.8 * (0.75 + f.energy * 0.6);
  const before = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'lighter';
  // Flat ends: rounded ones overlap where pieces meet and, added together, show as beads along the ribbon.
  ctx.lineCap = 'butt';
  for (let k = 0; k < count; k += 1) {
    const tone = count === 1 ? 0.5 : k / (count - 1);
    let previous: [number, number] | null = null;
    for (let s = 0; s <= segments; s += 1) {
      const life = s / segments; // 0 = tail, 1 = head
      const [u, v] = trailPoint(k, f.phase - seconds * (1 - life), curl);
      const point: [number, number] = [f.w * (0.5 + u * 0.5 * reach), f.h * (0.5 + v * 0.5 * reach)];
      if (previous) {
        // A wide soft glow, a body and a bright core, fading toward the tail.
        for (const [spread, alpha] of [[6, 0.07], [2.4, 0.2], [0.9, 0.85]] as const) {
          ctx.strokeStyle = mixColour(colourA(f), colourB(f), tone, alpha * life ** 1.25);
          ctx.lineWidth = Math.max(0.6, weight * spread * (0.2 + life * 0.8));
          ctx.beginPath();
          ctx.moveTo(previous[0], previous[1]);
          ctx.lineTo(point[0], point[1]);
          ctx.stroke();
        }
      }
      previous = point;
    }
  }
  ctx.globalCompositeOperation = before;
}

export const FONT_STACKS: Record<string, string> = {
  display: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', system-ui, sans-serif",
  sans: "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif",
  mono: "ui-monospace, 'SF Mono', Menlo, monospace",
  serif: "ui-serif, 'New York', Georgia, serif",
};
const WEIGHTS: Record<string, number> = { light: 300, regular: 500, bold: 700, heavy: 900 };

function typography(ctx: CanvasRenderingContext2D, f: GeneratorFrame): void {
  const raw = str(f, 'text');
  const lines = (f.values.uppercase === true ? raw.toUpperCase() : raw).split('|').slice(0, 3).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return;
  const motion = str(f, 'motion');
  const fill = str(f, 'fill');
  const lineHeight = f.h / lines.length;
  let size = lineHeight * 0.72 * num(f, 'size');
  const font = (px: number) => `${WEIGHTS[str(f, 'weight')] ?? 700} ${Math.max(4, px).toFixed(1)}px ${FONT_STACKS[str(f, 'font')] ?? FONT_STACKS.display}`;
  const spacing = (px: number) => px * num(f, 'tracking') * (1 + f.energy * 0.18);
  ctx.font = font(size);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  // Each letter is placed by hand, so it can move; shrink until the longest line fits.
  const measure = (letters: string[], px: number) => letters.reduce((sum, ch) => sum + ctx.measureText(ch).width + spacing(px), -spacing(px));
  const split = lines.map((l) => Array.from(l));
  const widest = Math.max(...split.map((l) => measure(l, size)));
  const room = f.w * 0.94;
  if (widest > room) { size *= room / widest; ctx.font = font(size); }
  // A gradient that repeats every frame width, so it can flow for ever without a seam.
  const shift = frac(f.phase * 0.11) * f.w;
  const flowing = () => {
    const g = ctx.createLinearGradient(shift - f.w, 0, shift + f.w, f.h * 0.5);
    [0, 0.25, 0.5, 0.75, 1].forEach((at, i) => g.addColorStop(at, i % 2 ? colourB(f) : colourA(f)));
    return g;
  };
  const paint = fill === 'solid' || fill === 'outline' ? colourA(f) : flowing();
  ctx.fillStyle = paint;
  ctx.strokeStyle = paint;
  ctx.lineWidth = Math.max(0.8, size * 0.028);
  ctx.shadowColor = colourB(f);
  ctx.shadowBlur = num(f, 'glow') * size * 0.34;
  const amplitude = size * 0.16 * (0.4 + f.energy);
  split.forEach((letters, row) => {
    const total = measure(letters, size);
    const sway = motion === 'drift' ? wander(row * 3.1, 0.7, f.phase * 0.16) * Math.max(0, (f.w - total) / 2) * 0.9 : 0;
    let x = (f.w - total) / 2 + sway;
    const y = lineHeight * (row + 0.5) + (motion === 'drift' ? wander(row * 5.9 + 9, 2.2, f.phase * 0.21) * amplitude : 0);
    letters.forEach((letter, i) => {
      const dy = motion === 'wave' ? Math.sin(f.phase * 2.1 - i * 0.55 + row) * amplitude : motion === 'flow' ? wander(i * 0.34, row * 4.4, f.phase * 0.42) * amplitude * 1.2 : 0;
      const dx = motion === 'flow' ? wander(i * 0.34 + 50, row * 4.4, f.phase * 0.31) * amplitude * 0.35 : 0;
      if (fill === 'outline' || fill === 'gradient outline') ctx.strokeText(letter, x + dx, y + dy);
      else ctx.fillText(letter, x + dx, y + dy);
      x += ctx.measureText(letter).width + spacing(size);
    });
  });
  ctx.shadowBlur = 0;
}

const DRAWERS: Record<GeneratorId, (ctx: CanvasRenderingContext2D, f: GeneratorFrame) => void> = { particles, starfield, rings, grid, spectrum, radial, waveform, scan, trails, typography };

/** Draws one frame of a generator onto an already cleared canvas. */
export function drawGenerator(id: GeneratorId, ctx: CanvasRenderingContext2D, frame: GeneratorFrame): void {
  ctx.save();
  try { DRAWERS[id](ctx, frame); } finally { ctx.restore(); }
}

/** A made-up signal for the off-air editor only. It is never sent to the program or the projector. */
export function testSignal(timeSec: number): { spectrum: number[]; waveform: number[]; level: number; sub: number; bass: number; mid: number; high: number; beat: number; detectedBpm: null } {
  const beat = Math.max(0, 1 - frac(timeSec * 2) * 3.2);
  const band = (centre: number, i: number) => Math.exp(-((i - centre) ** 2) / 90) * (0.45 + 0.4 * noise(centre, i * 0.2, timeSec * 2.2));
  const spectrum = Array.from({ length: 64 }, (_, i) => clamp01(band(6, i) * (0.7 + beat * 0.5) + band(24, i) * 0.8 + band(46, i) * 0.55 + 0.05));
  const waveform = Array.from({ length: 128 }, (_, i) => Math.sin(i * 0.21 + timeSec * 7) * 0.32 + wander(i * 0.12, 1, timeSec * 3) * 0.28);
  return { spectrum, waveform, level: 0.45 + beat * 0.2, sub: 0.3 + beat * 0.5, bass: 0.35 + beat * 0.5, mid: 0.35 + 0.3 * noise(1, 2, timeSec * 1.7), high: 0.25 + 0.3 * noise(7, 3, timeSec * 3.1), beat, detectedBpm: null };
}
