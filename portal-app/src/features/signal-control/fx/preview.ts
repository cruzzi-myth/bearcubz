// Off-air effect previews. A SEPARATE small renderer (its own canvas and graphics context, 320×180) runs the real effect
// shaders over a built-in synthetic picture. It never reads, touches or waits for the program's video, the projector or
// the program's renderer, so a preview cannot change what is on air. The picture is drawn here (shapes, bars, a grid):
// no footage and no artwork of anyone's is used, so the previews are the same on every machine.
import { FxPipeline } from './pipeline';
import { newResolveMemory, resolveFrame, type FxFrame } from './resolve';
import { addEffect, defaultRack, disableAll, keyOf, patchEffect, type FxRack } from './rack';
import { effectById } from './registry';
import { scopedName } from '../lib/accountScope';

export const PREVIEW_W = 320;
export const PREVIEW_H = 180;
/** Frames played before a still is taken, so effects that need a past (trails, tearing, datamosh) have one. */
const STILL_FRAMES = 14;
const STORE_KEY = 'sc5.fx-previews';
/** Bump when the synthetic picture or the way stills are made changes: every cached still is then made again. */
export const PREVIEW_STYLE = 1;

/** Effects whose whole point is flashing: they get a still only, never a moving preview. */
export const NO_LIVE_PREVIEW = new Set(['strobe']);

export const previewKey = (id: string): string => `${id}@${effectById(id)?.version ?? 0}.${PREVIEW_STYLE}`;

/** One effect, alone, at its starting settings. */
export function previewRack(id: string, params?: Record<string, number | string | boolean>): FxRack {
  const base = disableAll(defaultRack());
  const present = base.effects.find((e) => e.id === id && !e.uid);
  if (present) return patchEffect(base, keyOf(present), { enabled: true, ...(params ? { params } : {}) });
  return addEffect(base, id, params ? { params } : {}).rack;
}

/** The synthetic scene: moving coloured shapes and bars over a grid, with plenty of edges and some flat areas. */
export function drawScene(g: CanvasRenderingContext2D, t: number): void {
  const w = g.canvas.width; const h = g.canvas.height;
  const sky = g.createLinearGradient(0, 0, w, h);
  sky.addColorStop(0, '#13204a'); sky.addColorStop(0.5, '#4a2a7a'); sky.addColorStop(1, '#0f5a64');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1;
  for (let x = 0; x <= w; x += w / 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  for (let y = 0; y <= h; y += h / 9) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  const bars = ['#e8433f', '#f2a43a', '#f5e050', '#4cc36b', '#3ab5e0', '#7a5af0'];
  bars.forEach((c, i) => { g.fillStyle = c; g.fillRect((i * w) / 6, h * 0.78, w / 6 + 1, h * 0.22); });
  const shapes: [number, number, number, string][] = [[0.28, 0.42, 0.17, '#ffd166'], [0.68, 0.4, 0.13, '#ef476f'], [0.48, 0.58, 0.1, '#06d6a0']];
  shapes.forEach(([x, y, r, c], i) => {
    g.fillStyle = c; g.beginPath();
    g.arc(w * (x + 0.07 * Math.sin(t * 1.3 + i * 2)), h * (y + 0.06 * Math.cos(t * 1.1 + i)), h * r, 0, Math.PI * 2); g.fill();
  });
  g.fillStyle = '#f4f4f8';
  g.fillRect(((t * 60) % (w + 80)) - 80, h * 0.12, 80, 10);
  g.fillStyle = '#10101a';
  g.fillRect(w * 0.08, h * 0.08, 6, h * 0.5);
}

const hasStorage = () => { try { return typeof window.localStorage !== 'undefined'; } catch { return false; } };
export function loadStills(): Record<string, string> {
  if (!hasStorage()) return {};
  try {
    const raw = JSON.parse(window.localStorage.getItem(scopedName(STORE_KEY)) ?? 'null') as { style?: number; items?: Record<string, string> } | null;
    return raw?.style === PREVIEW_STYLE && raw.items ? raw.items : {};
  } catch { return {}; }
}
function saveStills(items: Record<string, string>): void {
  try { window.localStorage.setItem(scopedName(STORE_KEY), JSON.stringify({ style: PREVIEW_STYLE, items })); } catch { /* a cache: it is made again */ }
}

/** Owns the small renderer. Created on demand, released when the browser panel closes. */
export class PreviewRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly pipeline: FxPipeline;
  private readonly source = document.createElement('canvas');
  private readonly video = document.createElement('video');
  private readonly stream: MediaStream;
  private memory = newResolveMemory();
  private clock = 100_000;
  private t = 0;
  private timer: number | null = null;
  private liveId: string | null = null;
  private liveUntil = 0;
  private disposed = false;

  private constructor(canvas: HTMLCanvasElement, pipeline: FxPipeline) {
    this.canvas = canvas; this.pipeline = pipeline;
    this.source.width = PREVIEW_W; this.source.height = PREVIEW_H;
    // The scene canvas becomes a video through a stream, because the renderer samples <video> elements.
    this.stream = this.source.captureStream(30);
    this.video.muted = true; this.video.playsInline = true; this.video.srcObject = this.stream;
  }

  /** Null when the browser cannot make a second graphics context or a canvas stream: the browser panel then shows names only. */
  static async create(): Promise<PreviewRenderer | null> {
    if (typeof HTMLCanvasElement.prototype.captureStream !== 'function') return null;
    let renderer: PreviewRenderer | null = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = PREVIEW_W; canvas.height = PREVIEW_H;
      const pipeline = FxPipeline.create(canvas);
      if (!pipeline) return null;
      renderer = new PreviewRenderer(canvas, pipeline);
      await renderer.start();
      return renderer;
    } catch { renderer?.dispose(); return null; }
  }

  private async start(): Promise<void> {
    const g = this.source.getContext('2d')!;
    drawScene(g, 0);
    await this.video.play();
    for (let n = 0; n < 40 && !(this.video.readyState >= 2 && this.video.videoWidth > 0); n += 1) { drawScene(g, n / 30); await new Promise((r) => setTimeout(r, 25)); }
    if (!(this.video.videoWidth > 0)) throw new Error('no picture');
  }

  private frameFor(rack: FxRack, armed: boolean): FxFrame {
    this.clock += 33.3;
    return resolveFrame({ rack, bypass: false, strobeArmed: armed, flashSafety: true, audioDepth: 0, levels: null, playing: false, bpm: 120, beatAnchorMs: 0, palette: [], wantGlow: 0, wantPulse: 0, nowMs: this.clock }, this.memory);
  }

  /** Draws one frame of the scene with the effect on it. */
  private draw(rack: FxRack, armed: boolean): void {
    const g = this.source.getContext('2d')!;
    this.t += 1 / 30;
    drawScene(g, this.t);
    this.pipeline.render([{ video: this.video, opacity: 1 }], this.frameFor(rack, armed), { fit: 'contain', scale: 1, shedCost: Infinity, nowMs: this.clock });
  }

  private reset(): void { this.pipeline.reset(); this.memory = newResolveMemory(); }

  /** A still of one effect, as a small JPEG data URL, or null if it could not be drawn. Takes about half a second. */
  async still(id: string): Promise<string | null> {
    if (this.disposed) return null;
    this.stopLive();
    this.reset();
    const rack = previewRack(id);
    for (let n = 0; n < STILL_FRAMES; n += 1) {
      this.draw(rack, true);
      // The stream delivers a new picture about every 33 ms; waiting for it is what gives memory effects a real past.
      await new Promise((r) => setTimeout(r, 34));
    }
    this.draw(rack, true);
    if (this.pipeline.failed.has(id)) return null;
    return this.canvas.toDataURL('image/jpeg', 0.72);
  }

  /** Plays the effect on the canvas for a few seconds (not for effects that flash). */
  live(id: string, seconds = 8, onEnd?: () => void, params?: Record<string, number | string | boolean>): boolean {
    if (this.disposed || NO_LIVE_PREVIEW.has(id)) return false;
    this.stopLive();
    this.reset();
    this.liveId = id; this.liveUntil = performance.now() + seconds * 1000;
    const rack = previewRack(id, params);
    const step = () => {
      if (this.disposed || this.liveId !== id) return;
      if (performance.now() > this.liveUntil) { this.stopLive(); onEnd?.(); return; }
      this.draw(rack, false);
      this.timer = window.setTimeout(step, 33);
    };
    step();
    return true;
  }

  /** Plays a whole chain (a saved look's effects) off-air on the test picture. Strobe is never armed here. */
  liveRack(rack: FxRack, seconds = 10, onEnd?: () => void): boolean {
    if (this.disposed) return false;
    this.stopLive();
    this.reset();
    const id = '(chain)';
    this.liveId = id; this.liveUntil = performance.now() + seconds * 1000;
    const step = () => {
      if (this.disposed || this.liveId !== id) return;
      if (performance.now() > this.liveUntil) { this.stopLive(); onEnd?.(); return; }
      this.draw(rack, false);
      this.timer = window.setTimeout(step, 33);
    };
    step();
    return true;
  }

  stopLive(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null; this.liveId = null;
  }

  get playing(): string | null { return this.liveId; }

  dispose(): void {
    this.disposed = true;
    this.stopLive();
    this.stream.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
    try { (this.canvas.getContext('webgl2') as WebGL2RenderingContext | null)?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ }
  }
}

/** Makes every missing still, one at a time with a pause between, and reports each as it is made. Stops when `cancelled()`. */
export async function makeStills(renderer: PreviewRenderer, ids: string[], cancelled: () => boolean, onStill: (id: string, url: string) => void): Promise<void> {
  const items = loadStills();
  for (const id of ids) {
    if (cancelled()) return;
    const key = previewKey(id);
    if (items[key]) { onStill(id, items[key]); continue; }
    const url = await renderer.still(id);
    if (url) { items[key] = url; onStill(id, url); saveStills(items); }
    // Idle between effects: a small, steady load rather than a burst.
    await new Promise((r) => setTimeout(r, 120));
  }
}
