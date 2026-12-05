// Draws one window's overlays, frame by frame, from the shared overlay frame: placement, opacity, the generator
// canvases, animated pictures and overlay video. One failing overlay is switched off on its own; the rest carry on.
import { OVERLAY_STALE_MS, holdOverlay, overlayStale, type OverlayControl, type OverlayFrame, type OverlayLive } from '../lib/overlayResolve';
import { generatorById } from '../lib/generators';
import type { OverlayItem } from '../lib/graphics';
import type { AudioLevels } from '../lib/analysis';
import { AnimatedPicture } from './animatedImage';
import { drawGenerator } from './generatorDraw';
import { EdgeBorderRenderer } from './edgeBorder';

/** What each performance-budget step allows generators: canvas size, redraw rate and detail. The last pauses them. */
export const OVERLAY_QUALITY = [
  { longSide: 1280, maxFps: 60, detail: 1 },
  { longSide: 960, maxFps: 60, detail: 0.85 },
  { longSide: 720, maxFps: 30, detail: 0.7 },
  { longSide: 640, maxFps: 20, detail: 0.5 },
  { longSide: 0, maxFps: 0, detail: 0 },
] as const;

export type OverlayElement = {
  root: HTMLElement;
  canvas: HTMLCanvasElement | null;
  video: HTMLVideoElement | null;
  /** The animated picture's bytes, when this overlay is one. */
  animation: { blob: Blob; mime: string } | null;
};

type Runtime = {
  element: OverlayElement; picture: AnimatedPicture | null; pictureBlob: Blob | null; drawnAtMs: number; videoCheckedAtMs: number; seekedAtMs: number; failed: string | null; attributes: string;
  /** Fade progress 0..1, the last alpha it was fading from, when it last ticked, and when it last appeared (for play-once). */
  fade: number; lastAlpha: number; lastTickMs: number; appearedAtMs: number | null;
  /** Edge blending and border styling for this overlay, created the first time it has either. */
  edge: EdgeBorderRenderer | null;
};

export type OverlayReport = { shown: number; generators: number; videos: number; failed: Record<string, string>; generatorMs: number | null };
export const NO_OVERLAY_REPORT: OverlayReport = { shown: 0, generators: 0, videos: 0, failed: {}, generatorMs: null };

export type OverlayTick = {
  items: ReadonlyMap<string, OverlayItem>;
  frame: OverlayFrame;
  control: OverlayControl;
  /** The opacity of each host layer, or 0 when it is hidden. */
  layerOpacity: (item: OverlayItem) => number;
  levels: AudioLevels | null;
  blackout: boolean;
  /** Performance budget step, 0..4. */
  level: number;
  nowMs: number;
};

const round = (v: number, places = 3) => { const f = 10 ** places; return Math.round(v * f) / f; };

export class OverlayRuntime {
  private elements = new Map<string, Runtime>();
  private costs: number[] = [];
  report: OverlayReport = NO_OVERLAY_REPORT;
  /** A local animation clock for items the workstation has not described (or when it has gone quiet). */
  private startedAtMs = Date.now();

  set(id: string, element: OverlayElement | null): void {
    const existing = this.elements.get(id);
    if (!element) {
      existing?.picture?.close();
      existing?.edge?.dispose();
      this.elements.delete(id);
      return;
    }
    // A new element (its content changed): the edge and border are made again on it.
    if (existing) { existing.edge?.dispose(); existing.edge = null; existing.element = element; return; }
    this.elements.set(id, { element, picture: null, pictureBlob: null, drawnAtMs: 0, videoCheckedAtMs: 0, seekedAtMs: 0, failed: null, attributes: '', fade: 1, lastAlpha: 0, lastTickMs: 0, appearedAtMs: null, edge: null });
  }

  destroy(): void {
    for (const runtime of this.elements.values()) { runtime.picture?.close(); runtime.edge?.dispose(); }
    this.elements.clear();
  }

  private liveFor(item: OverlayItem, tick: OverlayTick): OverlayLive {
    const live = tick.frame.live[item.id];
    if (live) return holdOverlay(live, tick.frame.atMs, tick.nowMs);
    // Fresh frame without this overlay: it appears on the next tick. A quiet workstation: show it as set.
    const quiet = overlayStale(tick.frame, tick.nowMs);
    const alpha = quiet && item.visible && !tick.control.bypass ? Math.min(item.opacity, item.limit) * tick.control.intensity : 0;
    return { alpha, still: alpha, scale: 1, dx: 0, dy: 0, rotation: 0, phase: ((tick.nowMs - this.startedAtMs) / 1000) * item.speed, rate: item.speed, energy: item.energy };
  }

  tick(tick: OverlayTick): void {
    let shown = 0;
    let generators = 0;
    let videos = 0;
    let cost = 0;
    const failed: Record<string, string> = {};
    const quality = OVERLAY_QUALITY[Math.min(OVERLAY_QUALITY.length - 1, Math.max(0, tick.level))];
    const fps = Math.min(tick.control.fps, quality.maxFps);
    const spectrum = tick.frame.spectrum;
    // A silent or lost workstation means no sound to draw.
    const sounding = tick.nowMs - tick.frame.atMs <= OVERLAY_STALE_MS;
    // While any overlay is soloed, the others are held back (their own windows apply the same rule).
    let soloing = false;
    for (const candidate of tick.items.values()) if (candidate.solo) { soloing = true; break; }
    for (const [id, runtime] of this.elements) {
      const item = tick.items.get(id);
      if (!item) continue;
      const { element } = runtime;
      const live = this.liveFor(item, tick);
      const target = tick.control.bypass || runtime.failed || (soloing && !item.solo) ? 0 : live.alpha * tick.layerOpacity(item);
      // Fades. Bypass and a failure end it at once: nothing lingers when the operator hits the emergency control.
      // A new overlay that has a fade-in starts from nothing, however it came to exist (placed, recalled, restored).
      if (!runtime.lastTickMs && item.fadeInMs) runtime.fade = 0;
      const dt = runtime.lastTickMs ? Math.min(250, tick.nowMs - runtime.lastTickMs) : 0;
      runtime.lastTickMs = tick.nowMs;
      const wantOn = target > 0.001;
      if (tick.control.bypass || runtime.failed) { runtime.fade = wantOn ? 1 : 0; runtime.lastAlpha = 0; }
      else if (wantOn) { runtime.fade = item.fadeInMs ? Math.min(1, runtime.fade + dt / item.fadeInMs) : 1; runtime.lastAlpha = target; }
      else runtime.fade = item.fadeOutMs && runtime.lastAlpha > 0 ? Math.max(0, runtime.fade - dt / item.fadeOutMs) : 0;
      const alpha = (wantOn ? target : runtime.lastAlpha) * runtime.fade;
      if (alpha > 0.001 && runtime.appearedAtMs === null) runtime.appearedAtMs = tick.nowMs;
      else if (alpha <= 0.001) runtime.appearedAtMs = null;
      const style = element.root.style;
      if (item.blur) style.setProperty('--sc-blur', `${item.blur}px`); else style.removeProperty('--sc-blur');
      if (item.halo) style.setProperty('--sc-halo', `0 0 ${round(item.halo * 24, 1)}px ${item.tint.amount > 0 ? item.tint.color : '#ffffff'}`); else style.removeProperty('--sc-halo');
      style.opacity = String(round(alpha));
      style.left = `${round(item.x + live.dx, 2)}%`;
      style.top = `${round(item.y + live.dy, 2)}%`;
      style.transform = `translate(-50%, -50%) rotate(${round(item.rotation + live.rotation, 2)}deg) scale(${round(live.scale)})`;
      style.visibility = alpha > 0.001 ? 'visible' : 'hidden';
      let phase = live.phase + (item.offset ?? 0);
      // Play once: the animation or video runs from its start each time it appears and then holds its last picture.
      let onceOver = false;
      if (item.loop === false && runtime.appearedAtMs !== null) {
        const length = element.video && element.video.duration > 0 ? element.video.duration : runtime.picture?.durationSec ?? 0;
        phase = ((tick.nowMs - runtime.appearedAtMs) / 1000) * live.rate + (item.offset ?? 0);
        if (length > 0 && phase >= length) { phase = Math.max(0, length - 0.001); onceOver = true; }
      }
      style.setProperty('--sc-t', round(phase % 86_400).toString());
      const visible = alpha > 0.001 && !tick.blackout;
      if (visible) shown += 1;
      if (element.video) {
        if (visible) videos += 1;
        this.alignVideo(runtime, element.video, phase, onceOver ? 0 : live.rate, visible, tick.nowMs, item.loop !== false);
      }
      if (element.canvas && element.animation) {
        if (runtime.pictureBlob !== element.animation.blob) {
          runtime.picture?.close();
          runtime.picture = new AnimatedPicture(element.animation.blob, element.animation.mime);
          runtime.pictureBlob = element.animation.blob;
        }
        if (visible && runtime.picture) {
          const frame = runtime.picture.frameAt(phase);
          if (frame) {
            const canvas = element.canvas;
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) { canvas.width = frame.displayWidth; canvas.height = frame.displayHeight; }
            const ctx = canvas.getContext('2d');
            if (ctx) { ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.drawImage(frame, 0, 0); }
          }
          if (runtime.picture.failed) runtime.failed = runtime.picture.failed;
        }
      } else if (element.canvas && item.kind === 'generator' && item.generator) {
        if (visible && fps > 0) {
          generators += 1;
          // 1 ms of slack: a 60 Hz window asked for 30 draws every second frame, not every third.
          if (tick.nowMs - runtime.drawnAtMs >= 1000 / fps - 1) {
            runtime.drawnAtMs = tick.nowMs;
            const started = performance.now();
            try {
              this.drawCanvas(element.canvas, item, live, quality.longSide, quality.detail, sounding ? spectrum : null, sounding ? tick.levels?.waveform ?? null : null, tick.frame.beat);
            } catch (error) {
              runtime.failed = error instanceof Error ? error.message : 'It could not be drawn.';
              console.warn(`[signal-control] overlay “${item.name}” switched off in this window: ${runtime.failed}`);
            }
            cost += performance.now() - started;
          }
        } else if (fps === 0) element.canvas.getContext('2d')?.clearRect(0, 0, element.canvas.width, element.canvas.height);
      }
      // Edge blending and border styling (pictures and videos). Its own failure drops only the edge and border.
      if (item.edge?.on || item.border?.on || runtime.edge) {
        const edgeEl = element.root.querySelector<HTMLElement>('.sc-ov__edge');
        if (edgeEl) {
          runtime.edge ??= new EdgeBorderRenderer(element.root, edgeEl);
          const started = performance.now();
          runtime.edge.update(item, { nowMs: tick.nowMs, dtMs: dt, alpha, visible, level: tick.level, fx: live.fx ?? null });
          cost += performance.now() - started;
        }
      }
      if (runtime.failed) failed[id] = runtime.failed;
      const attributes = `${round(alpha, 2)}|${round(phase, 2)}|${round(live.scale, 2)}|${round(live.energy, 2)}`;
      if (attributes !== runtime.attributes) {
        runtime.attributes = attributes;
        element.root.dataset.alpha = String(round(alpha, 3));
        element.root.dataset.phase = String(round(phase, 3));
        element.root.dataset.energy = String(round(live.energy, 3));
      }
    }
    if (cost > 0) { this.costs.push(cost); if (this.costs.length > 120) this.costs.shift(); }
    const sorted = [...this.costs].sort((a, b) => a - b);
    this.report = { shown, generators, videos, failed, generatorMs: generators && sorted.length >= 10 ? round(sorted[Math.floor(sorted.length * 0.75)], 1) : null };
  }

  private drawCanvas(canvas: HTMLCanvasElement, item: OverlayItem, live: OverlayLive, longSide: number, detail: number, spectrum: number[] | null, waveform: number[] | null, beat: number): void {
    const definition = generatorById(item.generator);
    if (!definition || !canvas.clientWidth || !canvas.clientHeight) return;
    const ratio = Math.min(window.devicePixelRatio || 1, longSide / Math.max(canvas.clientWidth, canvas.clientHeight), 2);
    const width = Math.max(2, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(2, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This window could not get a drawing surface.');
    ctx.clearRect(0, 0, width, height);
    drawGenerator(definition.id, ctx, { w: width, h: height, phase: live.phase, energy: live.energy, beat, spectrum, waveform, values: item.params ?? {}, detail });
  }

  /** Overlay video follows the overlay's own clock: speed changes its rate, and both windows show the same moment. */
  private alignVideo(runtime: Runtime, video: HTMLVideoElement, phase: number, rate: number, visible: boolean, nowMs: number, loops = true): void {
    if (nowMs - runtime.videoCheckedAtMs < 250) return;
    runtime.videoCheckedAtMs = nowMs;
    if (!(video.duration > 0) || !Number.isFinite(video.duration)) return;
    video.loop = loops;
    if (!visible || rate <= 0) {
      if (!video.paused) video.pause();
      // A video that played once rests on its last picture.
      if (!loops && visible && rate <= 0) video.currentTime = Math.max(0, video.duration - 0.001);
      return;
    }
    const wanted = ((phase % video.duration) + video.duration) % video.duration;
    let drift = video.currentTime - wanted;
    if (drift > video.duration / 2) drift -= video.duration;
    if (drift < -video.duration / 2) drift += video.duration;
    const speed = Math.min(8, Math.max(0.0625, rate));
    if (Math.abs(drift) > 0.3 && nowMs - runtime.seekedAtMs > 1500) {
      runtime.seekedAtMs = nowMs;
      video.currentTime = wanted;
      video.playbackRate = speed;
    } else video.playbackRate = Math.min(8, Math.max(0.0625, speed * (1 - Math.max(-0.08, Math.min(0.08, drift * 0.5)))));
    if (video.paused) void video.play().catch(() => undefined);
  }
}
