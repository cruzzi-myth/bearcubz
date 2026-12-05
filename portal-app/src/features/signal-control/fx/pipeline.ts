// The WebGL2 multi-pass renderer used by both the workstation preview and the projector. It samples the video
// elements the deck is already playing, runs the resolved chain, and limits how fast effects may change brightness.
// A shader that will not compile or draw disables only its own effect; a lost GPU context is rebuilt.
//
// What it keeps between frames belongs to one effect INSTANCE (its key), so two copies of an effect never share a
// memory. A memory whose instance has left the chain is forgotten at once and its buffers are freed a few seconds
// later (soon enough to be predictable, late enough that a bypass and back does not rebuild them).
import { effectById, type Memory } from './registry.ts';
import { RING_FRAMES } from './define.ts';
import { passIsVisible, type FxFrame, type ResolvedPass } from './resolve.ts';
import { BASE_SHADER, BLOOM_SHADER, BLUR_SHADER, BRIGHT_SHADER, COLLECTION_SHADERS, CUSTOM_SHADERS, EFFECT_SHADERS, LIMIT_SHADER, LUMINANCE_SHADER, MOTION_LUMA_SHADER, MOTION_SHADER, OUTPUT_SHADER, SURFACE_SHADERS, VERTEX } from './shaders.ts';

export type VideoLayerInput = { video: HTMLVideoElement; opacity: number };
export type RenderOptions = {
  fit: 'contain' | 'cover';
  /** Resolution of the effect chain relative to the canvas (performance budget). */
  scale: number;
  /** Optional effects costing at least this much are skipped. */
  shedCost: number;
  nowMs: number;
};
export type RenderResult = { drawn: boolean; passesRun: number; shed: string[] };
/** What this renderer holds on the GPU right now. Bytes are arithmetic from buffer sizes, not a driver measurement. */
export type FxResources = { textures: number; framebuffers: number; programs: number; compiling: number; instances: number; bufferBytes: number };

/** Largest change of effect-induced relative luminance per second. At 0.6, a swing of 0.1 up and 0.1 down needs a third
 *  of a second, so the effects cannot add more than three general flashes a second in any region. */
export const GUARD_RATE_PER_SEC = 0.6;
const LUMA_W = 256;
const LUMA_H = 144;
const LUMA_LEVEL = 4; // 256x144 -> 16x9 regions
const MAX_LOSSES_PER_MINUTE = 3;
/** Textures are created here, on a unit no shader samples, so creating one never disturbs a binding in use. */
const SCRATCH_UNIT = 7;
/** Buffers belonging to an instance or an effect that has not drawn for this long are freed. */
export const IDLE_RELEASE_MS = 5000;
/** The motion estimate works on a copy this size and answers on a grid this size, whatever the picture's size. */
const MOTION_LUMA = [240, 135] as const;
const MOTION_GRID = [96, 54] as const;
/** The simulation's own clock, so that it moves at one speed however often the window draws. */
const SIM_STEP_SEC = 1 / 60;
const SIM_MAX_STEPS = 4;

type Kind = 'colour' | 'luma' | 'limit' | 'float' | 'motion';
type Target = { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number; kind: Kind; usedAtMs: number };
type Program = { program: WebGLProgram; uniforms: Map<string, WebGLUniformLocation | null> };
type Pending = { program: WebGLProgram; shaders: WebGLShader[] };
type VideoSlot = { texture: WebGLTexture; video: HTMLVideoElement | null; time: number; mipmapped: boolean };
/** What one effect instance remembers. */
type Instance = { fresh: boolean; videoSerial: number; lumaIndex: number; haveLuma: boolean; surfaceIndex: number; simDebtSec: number; ringNewest: number; ringTick: number };

/** macOS shows BT.709-family video decoded with this gamma (measured against the <video> element: 0.07/255 error). */
const MAC_VIDEO_GAMMA = 1.961;
const gammaCache = new WeakMap<HTMLVideoElement, { src: string; gamma: number }>();

/** 0 when the uploaded frame already matches what the <video> element shows. */
export function displayGamma(video: HTMLVideoElement): number {
  const cached = gammaCache.get(video);
  if (cached && cached.src === video.currentSrc) return cached.gamma;
  let gamma = 0;
  if (/Mac/i.test(navigator.platform)) {
    let transfer: string | null = null;
    try {
      const frame = new VideoFrame(video);
      transfer = frame.colorSpace?.transfer ?? null;
      frame.close();
    } catch { /* no frame yet or no WebCodecs: treat as ordinary video */ }
    // sRGB-tagged material needs no conversion; HDR is not handled and is left alone.
    gamma = transfer === null || transfer === 'bt709' || transfer === 'smpte170m' ? MAC_VIDEO_GAMMA : 0;
  }
  gammaCache.set(video, { src: video.currentSrc, gamma });
  return gamma;
}

/** The programs an effect needs, so that all of them can be prepared before it first goes on air. */
export function programsFor(effectId: string): string[] {
  if (effectId === 'bloom') return ['bright', 'blur', 'bloom'];
  const memory = effectById(effectId)?.memory ?? [];
  return [effectId, ...(memory.includes('surface') ? [`${effectId}:sim`] : []), ...(memory.includes('motion') ? ['motion-luma', 'motion'] : []), ...(memory.includes('relief') ? ['motion-luma', 'blur'] : [])];
}

export class FxPipeline {
  private gl: WebGL2RenderingContext;
  private programs = new Map<string, Program>();
  private pending = new Map<string, Pending>();
  private wanted: string[] = [];
  /** Programs that have drawn once ahead of time. */
  private warmed = new Set<string>();
  private parallel: { COMPLETION_STATUS_KHR: number } | null = null;
  private targets = new Map<string, Target>();
  private instances = new Map<string, Instance>();
  private slots: VideoSlot[] = [];
  private videoSerial = 0;
  private lastAtMs = 0;
  private nowMs = 0;
  private limitIndex = 0;
  private floatTargets = false;
  private lost = false;
  private losses: number[] = [];
  /** Set when a render target was (re)created during the current frame. */
  private rebuilt = false;
  /** Effect id -> why it was switched off on this machine. */
  readonly failed = new Map<string, string>();

  private canvas: HTMLCanvasElement;

  private constructor(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement) {
    this.gl = gl;
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.setup();
  }

  /** Returns null when WebGL2 is unavailable; the plain video then stays on screen and the UI says so. */
  static create(canvas: HTMLCanvasElement): FxPipeline | null {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl || gl.isContextLost()) return null;
    try {
      const pipeline = new FxPipeline(gl, canvas);
      for (const id of ['base', 'output', 'luminance', 'limit']) if (!pipeline.program(id)) return null;
      return pipeline;
    } catch {
      return null;
    }
  }

  private onLost = (event: Event) => {
    event.preventDefault(); // asks the browser to give the context back
    this.lost = true;
    const now = Date.now();
    this.losses = [...this.losses.filter((t) => now - t < 60_000), now];
  };

  private onRestored = () => {
    this.programs.clear();
    this.pending.clear();
    this.wanted = [];
    this.warmed.clear();
    this.targets.clear();
    this.instances.clear();
    this.setup();
    this.lost = false;
  };

  /** The GPU keeps resetting: stop using it rather than keep disturbing the show. */
  get unstable(): boolean {
    const now = Date.now();
    return this.losses.filter((t) => now - t < 60_000).length >= MAX_LOSSES_PER_MINUTE;
  }

  get contextLosses(): number {
    return this.losses.length;
  }

  get usable(): boolean {
    return !this.lost && !this.gl.isContextLost() && !this.unstable;
  }

  resources(): FxResources {
    let bytes = 0;
    for (const t of this.targets.values()) bytes += t.width * t.height * (t.kind === 'float' || ((t.kind === 'luma' || t.kind === 'limit') && this.floatTargets) ? 8 : 4) * (t.kind === 'luma' ? 1.33 : 1);
    return { textures: this.targets.size + this.slots.length, framebuffers: this.targets.size, programs: this.programs.size, compiling: this.pending.size, instances: this.instances.size, bufferBytes: Math.round(bytes) };
  }

  private setup(): void {
    const gl = this.gl;
    this.floatTargets = Boolean(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.slots = [0, 1].map(() => {
      const texture = this.texture(gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      return { texture, video: null, time: -1, mipmapped: false };
    });
  }

  private texture(filter: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return texture;
  }

  private source(id: string): string | undefined {
    const stages: Record<string, string> = { base: BASE_SHADER, bright: BRIGHT_SHADER, blur: BLUR_SHADER, bloom: BLOOM_SHADER, luminance: LUMINANCE_SHADER, limit: LIMIT_SHADER, output: OUTPUT_SHADER, motion: MOTION_SHADER, 'motion-luma': MOTION_LUMA_SHADER };
    return stages[id] ?? EFFECT_SHADERS[id] ?? COLLECTION_SHADERS[id] ?? SURFACE_SHADERS[id] ?? CUSTOM_SHADERS[id];
  }

  private fail(id: string, why: string): null {
    this.failed.set(id, why.slice(0, 300) || 'shader rejected');
    return null;
  }

  /** Hands the shaders to the driver without asking how it went: asking is what makes a frame wait. */
  private begin(id: string): Pending | null {
    const gl = this.gl;
    const fragment = this.source(id);
    if (!fragment) return this.fail(id, 'no shader for this effect');
    const program = gl.createProgram()!;
    const shaders: WebGLShader[] = [];
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      shaders.push(shader);
    }
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.linkProgram(program);
    return { program, shaders };
  }

  private finish(id: string, work: Pending): Program | null {
    const gl = this.gl;
    this.pending.delete(id);
    const linked = gl.getProgramParameter(work.program, gl.LINK_STATUS);
    const why = linked ? '' : [...work.shaders.map((s) => (gl.getShaderParameter(s, gl.COMPILE_STATUS) ? '' : gl.getShaderInfoLog(s) ?? '')), gl.getProgramInfoLog(work.program) ?? ''].join(' ').trim();
    for (const s of work.shaders) gl.deleteShader(s);
    if (!linked) {
      gl.deleteProgram(work.program);
      return gl.isContextLost() ? null : this.fail(id, why); // a lost context is not the shader's fault
    }
    const made = { program: work.program, uniforms: new Map<string, WebGLUniformLocation | null>() };
    this.programs.set(id, made);
    return made;
  }

  /** Ready now, compiling it (and waiting) if it was never prepared. Null (with the reason kept) if this GPU rejects it. */
  private program(id: string): Program | null {
    const existing = this.programs.get(id);
    if (existing) return existing;
    if (this.failed.has(id)) return null;
    const work = this.pending.get(id) ?? this.begin(id);
    return work ? this.finish(id, work) : null;
  }

  /**
   * Prepares the programs of effects that may go on air soon. Call every tick; it does one small step each time.
   * With parallel compilation the driver compiles in the background and nothing waits for that. Without it, one program
   * is compiled per call, off the frame that will first need it. Either way each program then draws once into a tiny
   * hidden buffer: on this kind of GPU, part of the work is only done at the first draw. That step can still cost the
   * current frame some time, so only one program takes it per call. Returns how many are still to be done.
   */
  prewarm(effectIds: readonly string[]): number {
    if (!this.usable) return 0;
    this.wanted = [...new Set(effectIds.flatMap(programsFor))].filter((id) => !this.warmed.has(id) && !this.failed.has(id));
    if (this.parallel) {
      for (const id of this.wanted) {
        if (!this.pending.has(id) && !this.programs.has(id)) { const work = this.begin(id); if (work) this.pending.set(id, work); }
      }
    }
    for (const id of this.wanted) {
      const work = this.pending.get(id);
      if (work && this.parallel && !this.gl.getProgramParameter(work.program, this.parallel.COMPLETION_STATUS_KHR)) continue;
      const ready = this.program(id);
      if (ready) this.warmDraw(id, ready);
      break;
    }
    return this.wanted.filter((id) => !this.warmed.has(id) && !this.failed.has(id)).length;
  }

  private warmDraw(id: string, program: Program): void {
    const gl = this.gl;
    const simulation = id.endsWith(':sim');
    if (simulation && !this.floatTargets) { this.warmed.add(id); return; }
    const into = this.target(simulation ? 'warm-float' : 'warm', 4, 4, simulation ? 'float' : 'colour');
    gl.useProgram(program.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.draw(into);
    this.warmed.add(id);
  }

  private target(name: string, width: number, height: number, kind: Kind = 'colour'): Target {
    const gl = this.gl;
    const existing = this.targets.get(name);
    if (existing && existing.width === width && existing.height === height) { existing.usedAtMs = this.nowMs; return existing; }
    if (existing) this.release(name);
    this.rebuilt = true;
    // Binding the new texture on whatever unit happened to be active once replaced a video texture with the very
    // buffer being drawn into: the GPU refused the draw and the whole frame came out black.
    gl.activeTexture(gl.TEXTURE0 + SCRATCH_UNIT);
    const texture = this.texture(kind === 'luma' ? gl.LINEAR_MIPMAP_NEAREST : gl.LINEAR);
    const float = kind === 'float' || (this.floatTargets && (kind === 'luma' || kind === 'limit'));
    const levels = kind === 'luma' ? LUMA_LEVEL + 1 : 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, float ? gl.RGBA16F : gl.RGBA8, width, height);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const made = { texture, framebuffer, width, height, kind, usedAtMs: this.nowMs };
    this.clear(made);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.targets.set(name, made);
    return made;
  }

  private clear(t: Target): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.framebuffer);
    // "No change allowed yet" is 0.5 in the limiter's encoding; "no movement" is 0.5, 0.5; everything else is empty.
    gl.clearColor(t.kind === 'limit' || t.kind === 'motion' ? 0.5 : 0, t.kind === 'motion' ? 0.5 : 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  private release(name: string): void {
    const t = this.targets.get(name);
    if (!t) return;
    this.gl.deleteTexture(t.texture);
    this.gl.deleteFramebuffer(t.framebuffer);
    this.targets.delete(name);
    // A resized or freed memory holds nothing: its instance starts again.
    if (name.startsWith('i:')) {
      const instance = this.instances.get(name.slice(2, name.lastIndexOf(':')));
      if (instance) { instance.fresh = true; instance.haveLuma = false; }
    }
  }

  /** Frees buffers that belong to instances (and to bloom and prewarming) which have not drawn for IDLE_RELEASE_MS. */
  trim(nowMs: number): void {
    if (!this.usable) return;
    for (const [name, t] of this.targets) {
      if ((name.startsWith('i:') || name.startsWith('bloom-') || name.startsWith('warm')) && nowMs - t.usedAtMs >= IDLE_RELEASE_MS) this.release(name);
    }
    for (const key of this.instances.keys()) if (![...this.targets.keys()].some((name) => name.startsWith(`i:${key}:`))) this.instances.delete(key);
  }

  private bind(unit: number, texture: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
  }

  private draw(into: Target | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, into?.framebuffer ?? null);
    gl.viewport(0, 0, into?.width ?? gl.drawingBufferWidth, into?.height ?? gl.drawingBufferHeight);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private use(p: Program, textures: Record<string, WebGLTexture>): void {
    this.gl.useProgram(p.program);
    Object.entries(textures).forEach(([name, texture], unit) => { this.bind(unit, texture); this.gl.uniform1i(this.at(p, name), unit); });
  }

  private at(p: Program, name: string): WebGLUniformLocation | null {
    if (!p.uniforms.has(name)) p.uniforms.set(name, this.gl.getUniformLocation(p.program, name));
    return p.uniforms.get(name)!;
  }

  private copy(from: Target, to: Target, smooth = false): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.framebuffer);
    gl.blitFramebuffer(0, 0, from.width, from.height, 0, 0, to.width, to.height, gl.COLOR_BUFFER_BIT, smooth ? gl.LINEAR : gl.NEAREST);
  }

  private values(program: Program, values: ResolvedPass['values']): void {
    const gl = this.gl;
    for (const [name, value] of Object.entries(values)) {
      const location = this.at(program, `p_${name}`);
      if (location === null) continue;
      if (Array.isArray(value)) gl.uniform3f(location, value[0], value[1], value[2]); else gl.uniform1f(location, value);
    }
  }

  private runBloom(pass: ResolvedPass, input: Target, output: Target): boolean {
    const gl = this.gl;
    const bright = this.program('bright');
    const blur = this.program('blur');
    const combine = this.program('bloom');
    if (!bright || !blur || !combine) { this.failed.set('bloom', this.failed.get('bright') ?? this.failed.get('blur') ?? this.failed.get('bloom') ?? 'shader rejected'); return false; }
    const w = Math.max(1, input.width >> 2);
    const h = Math.max(1, input.height >> 2);
    const a = this.target('bloom-a', w, h);
    const b = this.target('bloom-b', w, h);
    this.use(bright, { uTex: input.texture });
    gl.uniform1f(this.at(bright, 'uThreshold'), pass.values.threshold as number);
    this.draw(a);
    const radius = pass.values.radius as number;
    for (let i = 0; i < 2; i += 1) {
      this.use(blur, { uTex: a.texture });
      gl.uniform2f(this.at(blur, 'uStep'), (radius * (i + 1)) / w, 0);
      this.draw(b);
      this.use(blur, { uTex: b.texture });
      gl.uniform2f(this.at(blur, 'uStep'), 0, (radius * (i + 1)) / h);
      this.draw(a);
    }
    this.use(combine, { uTex: input.texture, uGlow: a.texture });
    gl.uniform1f(this.at(combine, 'uIntensity'), pass.intensity);
    gl.uniform1f(this.at(combine, 'uMix'), pass.mix);
    gl.uniform1i(this.at(combine, 'uBlend'), pass.blend ?? 0);
    this.draw(output);
    return true;
  }

  /** The motion grid for one instance: refreshed when the video moves on, held in between. */
  private estimateMotion(key: string, instance: Instance, input: Target, newFrame: boolean): Target | null {
    const gl = this.gl;
    const motion = this.target(`i:${key}:motion`, MOTION_GRID[0], MOTION_GRID[1], 'motion');
    const coarse = this.target(`i:${key}:motion-coarse`, MOTION_GRID[0], MOTION_GRID[1], 'motion');
    const lumas = [0, 1].map((n) => this.target(`i:${key}:luma${n}`, MOTION_LUMA[0], MOTION_LUMA[1]));
    const halves = [0, 1].map((n) => this.target(`i:${key}:half${n}`, MOTION_LUMA[0] >> 1, Math.round(MOTION_LUMA[1] / 2)));
    if (!newFrame && instance.haveLuma) return motion;
    const shrink = this.program('motion-luma');
    const match = this.program('motion');
    if (!shrink || !match) return null;
    const next = 1 - instance.lumaIndex;
    for (const [from, into] of [[input, lumas[next]], [lumas[next], halves[next]]] as const) {
      this.use(shrink, { uTex: from.texture });
      gl.uniform2f(this.at(shrink, 'uTexel'), 1 / into.width, 1 / into.height);
      this.draw(into);
    }
    if (instance.haveLuma) {
      const before = instance.lumaIndex;
      this.use(match, { uNow: halves[next].texture, uBefore: halves[before].texture, uStart: motion.texture });
      gl.uniform2f(this.at(match, 'uTexel'), 1 / halves[next].width, 1 / halves[next].height);
      gl.uniform1f(this.at(match, 'uFine'), 0);
      this.draw(coarse);
      this.use(match, { uNow: lumas[next].texture, uBefore: lumas[before].texture, uStart: coarse.texture });
      gl.uniform2f(this.at(match, 'uTexel'), 1 / MOTION_LUMA[0], 1 / MOTION_LUMA[1]);
      gl.uniform1f(this.at(match, 'uFine'), 1);
      this.draw(motion);
    } else this.clear(motion);
    instance.lumaIndex = 1 - instance.lumaIndex;
    instance.haveLuma = true;
    return motion;
  }

  /**
   * The picture's large shapes: brightness, halved twice with every source pixel counted, then blurred twice each way.
   * Sampling the full picture sparsely instead leaves faint copies of every bright dot, which shows as hatching.
   */
  private relief(key: string, input: Target): Target | null {
    const gl = this.gl;
    const shrink = this.program('motion-luma');
    const blur = this.program('blur');
    if (!shrink || !blur) return null;
    const size = (divisor: number) => [Math.max(8, Math.round(input.width / divisor)), Math.max(8, Math.round(input.height / divisor))] as const;
    const quarter = this.target(`i:${key}:relief-quarter`, ...size(4));
    const small = this.target(`i:${key}:relief`, ...size(8));
    const spare = this.target(`i:${key}:relief-spare`, ...size(8));
    for (const [from, into] of [[input, quarter], [quarter, small]] as const) {
      this.use(shrink, { uTex: from.texture });
      gl.uniform2f(this.at(shrink, 'uTexel'), 2 / from.width, 2 / from.height);
      this.draw(into);
    }
    for (const reach of [1, 2]) {
      this.use(blur, { uTex: small.texture });
      gl.uniform2f(this.at(blur, 'uStep'), reach / small.width, 0);
      this.draw(spare);
      this.use(blur, { uTex: spare.texture });
      gl.uniform2f(this.at(blur, 'uStep'), 0, reach / small.height);
      this.draw(small);
    }
    return small;
  }

  /** Steps an instance's water surface on its own fixed clock and returns the current state. */
  private simulate(pass: ResolvedPass, key: string, instance: Instance, input: Target, phase: number, dtSec: number): Target | null {
    const gl = this.gl;
    const program = this.program(`${pass.id}:sim`);
    if (!program) return null;
    const width = Math.max(16, Math.min(480, input.width >> 2));
    const height = Math.max(16, Math.round((width * input.height) / input.width));
    const surfaces = [0, 1].map((n) => this.target(`i:${key}:surface${n}`, width, height, 'float'));
    instance.simDebtSec = Math.min(SIM_MAX_STEPS * SIM_STEP_SEC, instance.simDebtSec + dtSec);
    while (instance.simDebtSec >= SIM_STEP_SEC - 1e-6) {
      const from = surfaces[instance.surfaceIndex];
      const into = surfaces[1 - instance.surfaceIndex];
      this.use(program, { uSurface: from.texture });
      gl.uniform1f(this.at(program, 'uAspect'), input.width / input.height);
      gl.uniform1f(this.at(program, 'uPhase'), phase);
      this.values(program, pass.values);
      this.draw(into);
      instance.surfaceIndex = 1 - instance.surfaceIndex;
      instance.simDebtSec -= SIM_STEP_SEC;
    }
    return surfaces[instance.surfaceIndex];
  }

  private runEffect(pass: ResolvedPass, frame: FxFrame, input: Target, output: Target, elapsedSec: number, dtSec: number): boolean {
    const gl = this.gl;
    const phase = pass.phase + pass.rate * elapsedSec;
    if (pass.id === 'bloom') return this.runBloom(pass, input, output);
    const program = this.program(pass.id);
    if (!program) return false;
    const memory: readonly Memory[] = effectById(pass.id)?.memory ?? [];
    const key = pass.key ?? pass.id;
    const textures: Record<string, WebGLTexture> = { uTex: input.texture };
    let instance: Instance | null = null;
    let history: Target | null = null;
    let previous: Target | null = null;
    const ring: Target[] = [];
    let newFrame = false;
    if (memory.length) {
      if (memory.includes('surface') && !this.floatTargets) { this.failed.set(pass.id, 'this GPU has no 16-bit colour buffers, which the simulation needs'); return false; }
      instance = this.instances.get(key) ?? { fresh: true, videoSerial: -1, lumaIndex: 0, haveLuma: false, surfaceIndex: 0, simDebtSec: SIM_STEP_SEC, ringNewest: 0, ringTick: 0 };
      this.instances.set(key, instance);
      newFrame = instance.videoSerial !== this.videoSerial;
      instance.videoSerial = this.videoSerial;
      if (memory.includes('output')) history = this.target(`i:${key}:history`, input.width, input.height);
      if (memory.includes('input')) previous = this.target(`i:${key}:previous`, input.width, input.height);
      if (memory.includes('surface')) {
        const surface = this.simulate(pass, key, instance, input, phase, dtSec);
        if (!surface) { this.failed.set(pass.id, this.failed.get(`${pass.id}:sim`) ?? 'simulation rejected'); return false; }
        textures.uSurface = surface.texture;
      }
      if (memory.includes('relief')) {
        const relief = this.relief(key, input);
        if (!relief) { this.failed.set(pass.id, this.failed.get('motion-luma') ?? this.failed.get('blur') ?? 'blur rejected'); return false; }
        textures.uRelief = relief.texture;
      }
      if (memory.includes('motion')) {
        const motion = this.estimateMotion(key, instance, input, newFrame);
        if (!motion) { this.failed.set(pass.id, this.failed.get('motion') ?? this.failed.get('motion-luma') ?? 'motion estimate rejected'); return false; }
        textures.uMotion = motion.texture;
      }
      if (memory.includes('ring')) {
        const rw = Math.max(2, input.width >> 1); const rh = Math.max(2, input.height >> 1);
        for (let i = 0; i < RING_FRAMES; i += 1) ring.push(this.target(`i:${key}:ring${i}`, rw, rh));
        // Nothing stored yet: every slot starts as the current picture, so the past is the present, never black.
        if (instance.fresh) { for (const slot of ring) this.copy(input, slot, true); instance.ringNewest = 0; instance.ringTick = 0; }
        ring.forEach((slot, i) => { textures[`uRing${i}`] = slot.texture; });
      }
      if (history) textures.uHistory = history.texture;
      // With nothing remembered, "what was there before" is what is there now.
      if (previous) textures.uPrevious = instance.fresh ? input.texture : previous.texture;
    }
    const fresh = instance?.fresh ?? false;
    this.use(program, textures);
    gl.uniform2f(this.at(program, 'uSize'), input.width, input.height);
    gl.uniform1f(this.at(program, 'uAspect'), input.width / input.height);
    gl.uniform1f(this.at(program, 'uIntensity'), pass.intensity);
    gl.uniform1f(this.at(program, 'uMix'), pass.mix);
    gl.uniform1i(this.at(program, 'uBlend'), pass.blend ?? 0);
    gl.uniform1f(this.at(program, 'uPhase'), phase);
    gl.uniform1f(this.at(program, 'uRingAge'), pass.ringAge ?? frame.ringAge);
    gl.uniform3f(this.at(program, 'uTintMix'), ...frame.tintMix);
    if (instance) {
      gl.uniform1f(this.at(program, 'uFrames'), fresh ? 60 : Math.min(6, dtSec * 30));
      gl.uniform1f(this.at(program, 'uFresh'), fresh ? 1 : 0);
      gl.uniform1f(this.at(program, 'uNewFrame'), newFrame ? 1 : 0);
      gl.uniform1f(this.at(program, 'uRingNewest'), instance.ringNewest);
    }
    this.values(program, pass.values);
    this.draw(output);
    if (history) this.copy(output, history); // remember this result for the next frame
    if (previous && (newFrame || fresh)) this.copy(input, previous);
    if (ring.length && instance && newFrame) {
      // One stored frame every `span` video frames, so the ring covers from a quarter second to about a second.
      instance.ringTick += 1;
      if (instance.ringTick >= Math.max(1, Math.min(4, Math.round(Number(pass.values.span ?? 1))))) {
        instance.ringTick = 0;
        instance.ringNewest = (instance.ringNewest + 1) % RING_FRAMES;
        this.copy(input, ring[instance.ringNewest], true);
      }
    }
    if (instance) instance.fresh = false;
    return true;
  }

  /** `layers` bottom first, at most two. `drawn: false` means "keep showing the plain video". */
  render(layers: VideoLayerInput[], frame: FxFrame, options: RenderOptions): RenderResult {
    const nothing: RenderResult = { drawn: false, passesRun: 0, shed: [] };
    const gl = this.gl;
    if (!this.usable) return nothing;
    const ready = layers.filter((l) => l.video.readyState >= 2 && l.video.videoWidth > 0).slice(-2);
    if (!ready.length) return nothing;
    this.nowMs = options.nowMs;
    const canvasW = gl.drawingBufferWidth;
    const canvasH = gl.drawingBufferHeight;
    const canvasAspect = canvasW / canvasH;
    // The picture is the top video's rectangle, placed exactly where CSS object-fit would put it.
    const aspectOf = (v: HTMLVideoElement) => v.videoWidth / v.videoHeight;
    const fitRect = (aspect: number, frameAspect: number, fit: 'contain' | 'cover') => {
      const bound = fit === 'contain' ? aspect > frameAspect : !(aspect > frameAspect);
      const w = bound ? 1 : aspect / frameAspect;
      const h = bound ? frameAspect / aspect : 1;
      return [(1 - w) / 2, (1 - h) / 2, w, h] as const;
    };
    const top = ready[ready.length - 1].video;
    const rect = fitRect(aspectOf(top), canvasAspect, options.fit);
    const width = Math.max(2, Math.round(Math.min(1, rect[2]) * canvasW * options.scale));
    const height = Math.max(2, Math.round(Math.min(1, rect[3]) * canvasH * options.scale));
    const pictureAspect = (rect[2] * canvasW) / (rect[3] * canvasH);
    const visibleRect = options.fit === 'cover' ? ([0, 0, 1, 1] as const) : rect;

    const dtSec = this.lastAtMs ? Math.min(0.1, Math.max(0, options.nowMs - this.lastAtMs) / 1000) : 0.016;
    this.lastAtMs = options.nowMs;
    const elapsedSec = Math.min(0.1, Math.max(0, options.nowMs - frame.atMs) / 1000);

    const pictureW = options.fit === 'cover' ? Math.max(2, Math.round(canvasW * options.scale)) : width;
    const pictureH = options.fit === 'cover' ? Math.max(2, Math.round(canvasH * options.scale)) : height;
    this.rebuilt = false;
    // Before the video textures are bound (belt and braces with the scratch unit above).
    const clean = this.target('clean', pictureW, pictureH);
    const base = this.program('base')!;
    gl.useProgram(base.program);
    for (let i = 0; i < 2; i += 1) {
      const layer = ready[i];
      const slot = this.slots[i];
      this.bind(i, slot.texture);
      gl.uniform1i(this.at(base, i ? 'uB' : 'uA'), i);
      gl.uniform1f(this.at(base, i ? 'uOpacityB' : 'uOpacityA'), layer ? layer.opacity : 0);
      if (!layer) continue;
      // A much smaller picture (the preview) needs mipmaps, or fine detail shimmers.
      const shrinking = layer.video.videoWidth > pictureW * 1.35;
      if (slot.video !== layer.video || slot.time !== layer.video.currentTime || slot.mipmapped !== shrinking) {
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.video); } catch { return nothing; }
        if (shrinking) gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, shrinking ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        if (slot.video !== layer.video || slot.time !== layer.video.currentTime) this.videoSerial += 1;
        slot.video = layer.video;
        slot.time = layer.video.currentTime;
        slot.mipmapped = shrinking;
      }
      gl.uniform1f(this.at(base, i ? 'uGammaB' : 'uGammaA'), displayGamma(layer.video));
      let [x, y, w, h] = fitRect(aspectOf(layer.video), pictureAspect, 'contain') as readonly number[];
      if (options.fit === 'cover') { // the picture is the whole canvas; crop each video as CSS "cover" would
        const covered = fitRect(aspectOf(layer.video), canvasAspect, 'cover');
        [x, y, w, h] = covered;
      }
      gl.uniform4f(this.at(base, i ? 'uRectB' : 'uRectA'), x, y, w, h);
    }
    this.draw(clean);

    const buffers = [this.target('chain-a', pictureW, pictureH), this.target('chain-b', pictureW, pictureH)];
    let current = clean;
    let next = 0;
    let passesRun = 0;
    const shed: string[] = [];
    for (const pass of frame.passes) {
      const definition = effectById(pass.id);
      if (!definition || !passIsVisible(frame, pass)) continue;
      if (definition.optional && definition.cost >= options.shedCost) { shed.push(pass.id); continue; }
      if (this.runEffect(pass, frame, current, buffers[next], elapsedSec, dtSec)) {
        current = buffers[next];
        next = 1 - next;
        passesRun += 1;
      }
    }
    // An instance that has left the chain forgets what it saw: when it comes back it starts clean.
    for (const [key, instance] of this.instances) {
      if (!frame.passes.some((p) => (p.key ?? p.id) === key)) { instance.fresh = true; instance.haveLuma = false; }
    }
    for (const [name, t] of this.targets) if (name.endsWith(':surface0') || name.endsWith(':surface1')) {
      const key = name.slice(2, name.lastIndexOf(':'));
      if (!frame.passes.some((p) => (p.key ?? p.id) === key)) this.clear(t);
    }

    const luminance = this.program('luminance')!;
    const limit = this.program('limit')!;
    const luma = this.target('luma', LUMA_W, LUMA_H, 'luma');
    const limits = [this.target('limit-0', LUMA_W >> LUMA_LEVEL, LUMA_H >> LUMA_LEVEL, 'limit'), this.target('limit-1', LUMA_W >> LUMA_LEVEL, LUMA_H >> LUMA_LEVEL, 'limit')];
    if (frame.guard) {
      this.use(luminance, { uClean: clean.texture, uEffected: current.texture });
      this.draw(luma);
      this.bind(0, luma.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
      const previous = limits[this.limitIndex];
      this.limitIndex = 1 - this.limitIndex;
      this.use(limit, { uLuma: luma.texture, uPrevious: previous.texture });
      gl.uniform1f(this.at(limit, 'uLevel'), LUMA_LEVEL);
      gl.uniform1f(this.at(limit, 'uMaxStep'), GUARD_RATE_PER_SEC * dtSec);
      this.draw(limits[this.limitIndex]);
    }
    const output = this.program('output')!;
    this.use(output, { uPicture: current.texture, uLuma: luma.texture, uLimit: limits[this.limitIndex].texture });
    gl.uniform1f(this.at(output, 'uLevel'), LUMA_LEVEL);
    gl.uniform1f(this.at(output, 'uGuard'), frame.guard ? 1 : 0);
    gl.uniform4f(this.at(output, 'uRect'), ...(visibleRect as [number, number, number, number]));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.trim(options.nowMs);
    // Asking for errors stalls the pipeline, so it is only done on frames that rebuilt something. If anything went
    // wrong, show the plain video for this frame rather than risk a black one.
    if (this.rebuilt && gl.getError() !== gl.NO_ERROR) { for (const i of this.instances.values()) { i.fresh = true; i.haveLuma = false; } return nothing; }
    return { drawn: true, passesRun, shed };
  }

  /** Forget the limiter's memory, e.g. after the pass has been off: it restarts from the clean picture. */
  reset(): void {
    if (!this.usable) return;
    for (const name of ['limit-0', 'limit-1']) {
      const t = this.targets.get(name);
      if (t) this.clear(t);
    }
    for (const [name, t] of this.targets) if (name.startsWith('i:') && (t.kind === 'float' || t.kind === 'motion')) this.clear(t);
    for (const i of this.instances.values()) { i.fresh = true; i.haveLuma = false; }
    this.lastAtMs = 0;
  }

  /** `releaseContext` false keeps the canvas's context usable: a canvas whose context was deliberately lost can never get a working one again. */
  destroy(releaseContext = true): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    const gl = this.gl;
    for (const t of this.targets.values()) { gl.deleteTexture(t.texture); gl.deleteFramebuffer(t.framebuffer); }
    for (const p of this.programs.values()) gl.deleteProgram(p.program);
    for (const p of this.pending.values()) gl.deleteProgram(p.program);
    for (const s of this.slots) gl.deleteTexture(s.texture);
    this.targets.clear();
    this.programs.clear();
    this.pending.clear();
    this.instances.clear();
    if (releaseContext) gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
