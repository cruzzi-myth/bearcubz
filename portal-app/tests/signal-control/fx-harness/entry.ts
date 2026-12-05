// Runs the real FX pipeline on its own, on a fixed picture, so that effects can be judged pixel by pixel without the
// application around it. `@fx` is the fx folder of whichever source tree is being measured (see run.mjs).
import { FxPipeline } from '@fx/pipeline';
import * as registry from '@fx/registry';
const { effectById } = registry;
/** Every registered effect: the core list, plus the collections where the source tree has them. */
const everyEffect = () => (registry as unknown as { ALL_EFFECTS?: typeof registry.EFFECTS }).ALL_EFFECTS ?? registry.EFFECTS;
import * as resolve from '@fx/resolve';

type Spec = {
  id: string; key?: string; intensity?: number; mix?: number; phase?: number; blend?: number;
  values?: Record<string, number | number[]>;
};
type Options = { frames?: number; stepMs?: number; phaseStep?: number; guard?: boolean; ringAge?: number; tint?: [number, number, number]; keepState?: boolean };

const WIDTH = 960; const HEIGHT = 540; const GRID_W = 96; const GRID_H = 54;
const newCanvas = () => { const c = document.createElement('canvas'); c.width = WIDTH; c.height = HEIGHT; document.body.replaceChildren(c); return c; };
let canvas = newCanvas();
let pipeline: FxPipeline | null = null;
const videos: HTMLVideoElement[] = [];

const hexToRgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** Parameter values as the resolver would hand them to the renderer, from the registry defaults. */
function defaults(id: string): Record<string, number | number[]> {
  const definition = effectById(id)!;
  const values: Record<string, number | number[]> = {};
  for (const p of definition.params) {
    if (p.type === 'float') values[p.id] = p.default;
    else if (p.type === 'choice') values[p.id] = Math.max(0, p.options.indexOf(p.default));
    else if (p.type === 'color') values[p.id] = hexToRgb(p.default);
    else values[p.id] = p.default ? 1 : 0;
  }
  if (id === 'glitch') values.step = 5;
  if (id === 'strobe') values.level = 0.5;
  return values;
}

async function load(url: string): Promise<{ width: number; height: number; duration: number }> {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto';
  video.src = url;
  await new Promise<void>((ok, bad) => { video.onloadeddata = () => ok(); video.onerror = () => bad(new Error('the test video did not load')); });
  videos.push(video);
  return { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
}

async function seek(index: number, time: number): Promise<void> {
  const video = videos[index];
  if (Math.abs(video.currentTime - time) < 0.001) return;
  await new Promise<void>((ok) => { video.onseeked = () => ok(); video.currentTime = time; });
}

/** A box-averaged RGB grid of what is on the canvas now. */
function grid(): number[] {
  const gl = canvas.getContext('webgl2')!;
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  const out: number[] = [];
  const bw = WIDTH / GRID_W; const bh = HEIGHT / GRID_H;
  for (let gy = 0; gy < GRID_H; gy += 1) for (let gx = 0; gx < GRID_W; gx += 1) {
    let r = 0; let g = 0; let b = 0;
    for (let y = 0; y < bh; y += 1) for (let x = 0; x < bw; x += 1) {
      const i = (((GRID_H - 1 - gy) * bh + y) * WIDTH + gx * bw + x) * 4;
      r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2];
    }
    const n = bw * bh;
    out.push(Math.round((r / n) * 10) / 10, Math.round((g / n) * 10) / 10, Math.round((b / n) * 10) / 10);
  }
  return out;
}

let clock = 10_000;
let phaseNow = 0;

/** Draws `frames` frames of a chain and returns the last one (or null if the renderer declined to draw). */
function render(specs: Spec[], options: Options = {}, source = 0) {
  pipeline ??= FxPipeline.create(canvas);
  if (!pipeline) throw new Error('WebGL2 is unavailable');
  if (!options.keepState) { pipeline.reset(); phaseNow = 0; }
  const frames = options.frames ?? 1;
  let result = { drawn: false, passesRun: 0, shed: [] as string[] };
  for (let n = 0; n < frames; n += 1) {
    clock += options.stepMs ?? 33.3;
    phaseNow += options.phaseStep ?? 0;
    const passes = specs.map((s) => ({
      id: s.id, key: s.key ?? s.id, blend: s.blend ?? 0, intensity: s.intensity ?? 1, mix: s.mix ?? 1,
      phase: (s.phase ?? 1.7) + phaseNow, rate: 0, values: { ...defaults(s.id), ...s.values },
    }));
    const frame = { atMs: clock, passes, guard: options.guard ?? false, tintMix: options.tint ?? [0.5, 0.3, 0.2], ringAge: options.ringAge ?? 0.4, glow: 0, pulse: 0, strobing: false };
    result = pipeline.render([{ video: videos[source], opacity: 1 }], frame as never, { fit: 'contain', scale: 1, shedCost: Infinity, nowMs: clock });
  }
  return { ...result, failed: Object.fromEntries(pipeline.failed) };
}

/** Milliseconds per frame at 1920×1080, waiting for the GPU to finish each time. */
function time(specs: Spec[], frames = 90) {
  canvas.width = 1920; canvas.height = 1080;
  const gl = canvas.getContext('webgl2')!;
  const one = new Uint8Array(4);
  const samples: number[] = [];
  render(specs, { frames: 5 });
  for (let n = 0; n < frames; n += 1) {
    const began = performance.now();
    render(specs, { keepState: true, phaseStep: 0.033 });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); // makes the CPU wait for the GPU
    samples.push(performance.now() - began);
  }
  canvas.width = WIDTH; canvas.height = HEIGHT;
  samples.sort((a, b) => a - b);
  const at = (p: number) => Math.round(samples[Math.min(samples.length - 1, Math.floor(samples.length * p))] * 100) / 100;
  return { medianMs: at(0.5), p95Ms: at(0.95) };
}

function gpu() {
  const gl = (pipeline ? canvas.getContext('webgl2') : null) as WebGL2RenderingContext | null;
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    renderer: gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unknown',
    parallelCompile: Boolean(gl?.getExtension('KHR_parallel_shader_compile')),
    timerQuery: Boolean(gl?.getExtension('EXT_disjoint_timer_query_webgl2')),
    floatTargets: Boolean(gl?.getExtension('EXT_color_buffer_float')),
  };
}

/** A new renderer on a new canvas, with nothing compiled and nothing remembered. */
function fresh() {
  pipeline?.destroy(); pipeline = null; canvas = newCanvas(); phaseNow = 0;
  pipeline = FxPipeline.create(canvas);
}

/** Exact RGB values at fixed pixel positions (a regular scatter across the picture). */
function pixels(count = 2000): number[] {
  const gl = canvas.getContext('webgl2')!;
  const all = new Uint8Array(WIDTH * HEIGHT * 4);
  gl.readPixels(0, 0, WIDTH, HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, all);
  const out: number[] = [];
  for (let n = 0; n < count; n += 1) { const i = ((n * 7919 + 131) % (WIDTH * HEIGHT)) * 4; out.push(all[i], all[i + 1], all[i + 2]); }
  return out;
}

/** The current picture as a PNG, for a person to look at. */
const picture = () => canvas.toDataURL('image/png').split(',')[1];

/** Reads one of the renderer's own buffers (for judging the motion estimate). */
function buffer(name: string): { width: number; height: number; data: number[] } | null {
  const gl = canvas.getContext('webgl2')!;
  const target = (pipeline as unknown as { targets: Map<string, { framebuffer: WebGLFramebuffer; width: number; height: number }> }).targets.get(name);
  if (!target) return null;
  const data = new Uint8Array(target.width * target.height * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { width: target.width, height: target.height, data: [...data] };
}

/** Prepares effects the way the application does, one step per animation frame; returns how long it took. */
async function prewarm(ids: string[]) {
  const began = performance.now(); let steps = 0;
  const p = pipeline as unknown as { prewarm: (ids: string[]) => number; resources: () => { compiling: number } };
  while (p.prewarm(ids) > 0 || p.resources().compiling > 0) { steps += 1; if (steps > 600) break; await new Promise((r) => requestAnimationFrame(r)); }
  return { ms: Math.round(performance.now() - began), steps };
}

/** Milliseconds until one frame of a chain is really on the GPU (includes any compiling it still needs). */
function firstFrame(specs: Spec[]) {
  const began = performance.now();
  render(specs);
  const gl = canvas.getContext('webgl2')!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  return Math.round((performance.now() - began) * 10) / 10;
}

async function loseAndRestore() {
  const extension = canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
  const lost = new Promise((r) => canvas.addEventListener('webglcontextlost', r, { once: true }));
  extension.loseContext(); await lost;
  const during = pipeline!.render([{ video: videos[0], opacity: 1 }], { atMs: clock, passes: [], guard: false, tintMix: [0, 0, 0], ringAge: 1 } as never, { fit: 'contain', scale: 1, shedCost: Infinity, nowMs: clock });
  await new Promise((r) => setTimeout(r, 100));
  const back = new Promise((r) => canvas.addEventListener('webglcontextrestored', r, { once: true }));
  extension.restoreContext(); await back;
  await new Promise((r) => setTimeout(r, 100));
  return { drewWhileLost: during.drawn, losses: pipeline!.contextLosses };
}

/**
 * The application's own path: a chain goes through the frame resolver (smooth activation, flash governor, strobe limit)
 * and the renderer, optionally with a second clip crossfading over the first. `rack` is a chain as the app stores it.
 */
let appMemory = resolve.newResolveMemory();
type AppInput = { rack: unknown; a: number; b?: number; mixB?: number; flashSafety?: boolean; strobeArmed?: boolean; wantGlow?: number; wantPulse?: number; held?: string[]; bpm?: number };
function renderApp(input: AppInput) {
  pipeline ??= FxPipeline.create(canvas);
  if (!pipeline) throw new Error('WebGL2 is unavailable');
  clock += 33.3;
  const frame = resolve.resolveFrame({
    rack: input.rack as never, bypass: false, strobeArmed: Boolean(input.strobeArmed), flashSafety: input.flashSafety ?? true, audioDepth: 1, levels: null, playing: true,
    bpm: input.bpm ?? 140, beatAnchorMs: 0, palette: [], wantGlow: input.wantGlow ?? 0, wantPulse: input.wantPulse ?? 0, nowMs: clock, held: new Set(input.held ?? []),
  }, appMemory);
  const layers = [{ video: videos[input.a], opacity: 1 }];
  if (input.b !== undefined) layers.push({ video: videos[input.b], opacity: input.mixB ?? 0 });
  const result = pipeline.render(layers, frame, { fit: 'contain', scale: 1, shedCost: Infinity, nowMs: clock });
  return { drawn: result.drawn, passes: result.passesRun };
}
function resetApp() { appMemory = resolve.newResolveMemory(); pipeline?.reset(); }

const resources = () => (pipeline as unknown as { resources?: () => unknown }).resources?.() ?? null;
const advance = (ms: number) => { clock += ms; (pipeline as unknown as { trim?: (now: number) => void }).trim?.(clock); };

Object.assign(window, {
  fxHarness: {
    load, seek, render, renderApp, resetApp, grid, time, gpu, fresh, pixels, picture, buffer, prewarm, firstFrame, loseAndRestore, resources, advance,
    effects: () => everyEffect().map((e) => ({ id: e.id, name: e.name, cost: e.cost, collection: (e as { collection?: string }).collection ?? 'core', params: e.params, memory: (e as { memory?: unknown }).memory ?? null })),
    canvas: () => canvas,
    pipeline: () => pipeline,
    destroy: () => { pipeline?.destroy(); pipeline = null; },
    resolve,
  },
});
