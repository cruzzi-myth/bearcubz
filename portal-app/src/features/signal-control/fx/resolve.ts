// Turns the rack, the live audio features and the tempo into one drawable frame. The workstation calls this once per
// tick and both windows draw the result, so preview and projector share one modulation clock and one flash limiter.
// Pure — unit-tested in tests/security/signalControlFx.test.mjs.
import { clamp01, governRise, newFlashGovernor, slewLimit, type AudioLevels, type FlashGovernor } from '../lib/analysis.ts';
import { newRippleState, stepRipple, tintWeights, type RippleState } from '../lib/effects.ts';
import { pulseEnvelope } from '../lib/tempo.ts';
import { effectById, targetRange, type Curve, type FxSource, type ModAssignment } from './registry.ts';
import { keyOf, type EffectState, type FxRack } from './rack.ts';
import { blendIndex } from '../lib/blend.ts';
import { stepGain, wantsOn, type TriggerSettings } from '../lib/envelope.ts';

/** The fastest the strobe runs, with or without flash safety: kept under three a second with room for frame jitter. */
export const STROBE_MAX_HZ = 2.7;
/** Deepest strobe while flash safety is on. */
export const SAFE_STROBE_DEPTH = 0.35;
/** With flash safety on, the glitch pattern changes no more often than this. */
export const SAFE_GLITCH_STEP_MS = 340;
/** Below this an effect is skipped entirely, so the picture is left exactly as it was. */
export const FX_FLOOR = 0.004;

export type ResolvedPass = {
  id: string;
  /** 0..1 strength and wet/dry. */
  intensity: number;
  mix: number;
  /** Animation clock in seconds, already scaled by speed; `rate` lets a renderer carry it forward between ticks. */
  phase: number;
  rate: number;
  /** Numeric parameters; colours as r,g,b 0..1; choices as their index; booleans as 0/1. */
  values: Record<string, number | number[]>;
  /** Which instance this is (the renderer keeps memory per key); the effect's id for its only or primary instance. */
  key?: string;
  /** Blend mode number; absent or 0 is normal. */
  blend?: number;
  /** This instance's own ripple ring, 0..1 (1 = none). */
  ringAge?: number;
};

export type FxFrame = {
  atMs: number;
  passes: ResolvedPass[];
  /** True while the output luminance limiter must run. */
  guard: boolean;
  tintMix: [number, number, number];
  /** Age 0..1 of the current liquid-ripple ring (1 = none). */
  ringAge: number;
  /** Brightness of the L4 beat pulse and bass glow, limited by the same flash governor as the effects. */
  glow: number;
  pulse: number;
  /** A strobe is pulsing with flash safety on: no other source, overlays included, may pulse beside it. */
  strobing: boolean;
  /** Effects that are switched on, drawing or not (armed buttons, beat launches): the renderer prepares them early. */
  warm?: string[];
};

export const EMPTY_FRAME: FxFrame = { atMs: 0, passes: [], guard: true, tintMix: [0, 0, 0], ringAge: 1, glow: 0, pulse: 0, strobing: false };

export type ResolveInput = {
  rack: FxRack;
  bypass: boolean;
  strobeArmed: boolean;
  flashSafety: boolean;
  /** The operator's reactive intensity: scales how far audio assignments move parameters. */
  audioDepth: number;
  /** Modulation-matrix results by target text, 0..1 (see lib/modulation.ts). */
  matrix?: Record<string, number>;
  levels: AudioLevels | null;
  playing: boolean;
  bpm: number;
  beatAnchorMs: number;
  palette: readonly string[];
  /** L4 requests before limiting (0..1). */
  wantGlow: number;
  wantPulse: number;
  nowMs: number;
  /** Live performance gestures, by instance key: buttons being held, and when timed ones were last pressed. */
  held?: ReadonlySet<string>;
  fired?: ReadonlyMap<string, number>;
};

export type ResolveMemory = {
  atMs: number;
  smoothed: Map<string, number>;
  phases: Map<string, number>;
  ring: RippleState;
  flash: FlashGovernor;
  brightness: number;
  strobeCycle: number;
  /** The strobe's own rise limiter. It runs with or without flash safety: three a second is never exceeded. */
  strobeRate: FlashGovernor;
  strobeShown: number;
  glitchStep: number;
  /** Each instance's current strength, 0..1, while it comes on or goes off. */
  gains: Map<string, number>;
  /** Ripple rings of additional ripple instances (the primary uses `ring`). */
  rings: Map<string, RippleState>;
  /** True while the first frame of this memory is being resolved. */
  fresh?: boolean;
};

export const newResolveMemory = (): ResolveMemory => ({ atMs: 0, smoothed: new Map(), phases: new Map(), ring: newRippleState(), flash: newFlashGovernor(), brightness: 0, strobeCycle: 0, strobeRate: newFlashGovernor(), strobeShown: 0, glitchStep: 1, gains: new Map(), rings: new Map() });

export function applyCurve(x: number, curve: Curve): number {
  const v = clamp01(x);
  if (curve === 'ease-in') return v * v;
  if (curve === 'ease-out') return 1 - (1 - v) * (1 - v);
  if (curve === 's-curve') return v * v * (3 - 2 * v);
  if (curve === 'gate') return v >= 0.5 ? 1 : 0;
  return v;
}

/** The raw 0..1 signal for a source, or null when there is nothing to measure (no audio input, or the show is paused). */
export function sourceSignal(source: FxSource, input: Pick<ResolveInput, 'levels' | 'playing' | 'bpm' | 'beatAnchorMs' | 'nowMs'>): number | null {
  if (source === 'bpm') return input.playing ? pulseEnvelope(input.nowMs, input.beatAnchorMs, input.bpm) : null;
  return input.levels ? clamp01(input.levels[source]) : null;
}

/** The time constant, in ms, that a `smoothing` setting (the share kept per 33 ms) stands for. 0 is instant. */
export const smoothingToMs = (smoothing: number): number => {
  const s = Math.min(0.95, Math.max(0, smoothing));
  return s <= 0 ? 0 : -33 / Math.log(s);
};

/**
 * Sensitivity, then frame-rate-independent smoothing (`smoothing` is the share kept per 33 ms). A link that has its own
 * attack or release uses them for rising and falling; one that has neither behaves exactly as it always has.
 */
export function shapeSignal(previous: number, raw: number, mod: Pick<ModAssignment, 'sensitivity' | 'smoothing' | 'attackMs' | 'releaseMs'>, dtMs: number): number {
  const target = clamp01(raw * mod.sensitivity);
  const dt = Math.max(0, Math.min(200, dtMs));
  if (mod.attackMs === undefined && mod.releaseMs === undefined) {
    const keep = Math.pow(Math.min(0.95, Math.max(0, mod.smoothing)), dt / 33);
    return previous * keep + target * (1 - keep);
  }
  const own = target > previous ? mod.attackMs : mod.releaseMs;
  const tau = own ?? smoothingToMs(mod.smoothing);
  if (tau <= 0) return target;
  const keep = Math.exp(-dt / tau);
  return previous * keep + target * (1 - keep);
}

/** How quickly a hand-set value follows a slider, in ms. Short enough to feel direct, long enough to hide a jump. */
export const SLIDER_EASE_MS = 90;
/** An effect switched on or off at its own switch eases in and out over this long unless it has its own times. */
export const SOFT_TRIGGER: TriggerSettings = { mode: 'toggle', attackMs: 140, releaseMs: 220, lengthMs: 500, everyBeats: 4 };

/** Eases a hand-set value toward its target. The first sight of a value snaps to it, so nothing sweeps in from zero. */
function ease(memory: ResolveMemory, id: string, target: number, dtMs: number): number {
  const previous = memory.smoothed.get(id);
  if (previous === undefined) { memory.smoothed.set(id, target); return target; }
  const step = 1 - Math.exp(-Math.max(0, Math.min(250, dtMs)) / SLIDER_EASE_MS);
  const next = previous + (target - previous) * step;
  const out = Math.abs(target - next) < 1e-4 ? target : next;
  memory.smoothed.set(id, out);
  return out;
}

export function modulate(manual: number, signal: number | null, mod: ModAssignment, depth: number): number {
  if (signal === null) return manual; // with nothing to listen to, the parameter stays where the operator put it
  const mapped = mod.min + (mod.max - mod.min) * applyCurve(signal, mod.curve);
  return manual + (mapped - manual) * clamp01(mod.amount) * clamp01(depth);
}

const hexToRgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const usableColor = (value: string | undefined, fallback: string) => (value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback);

/** Saturated red flashing is the most hazardous kind: a flash colour may not be dominated by red. */
export function tameRed([r, g, b]: number[]): number[] {
  const total = r + g + b;
  if (total <= 0 || r / total < 0.7) return [r, g, b];
  const lift = (r * 0.3 / 0.7 - (g + b)) / 2;
  return [r, Math.min(1, g + lift), Math.min(1, b + lift)];
}

/** How strong this instance is right now, following its trigger and its attack and release. */
function activation(state: EffectState, key: string, input: ResolveInput, memory: ResolveMemory, dtMs: number): number {
  const on = wantsOn(state.trigger, {
    enabled: state.enabled, held: input.held?.has(key) ?? false, firedAtMs: input.fired?.get(key) ?? null,
    nowMs: input.nowMs, playing: input.playing, bpm: input.bpm, beatAnchorMs: input.beatAnchorMs,
  });
  const previous = memory.gains.get(key) ?? 0;
  if (!on && previous === 0) return 0;
  // Switching an effect off at its own switch releases it too, and one with an attack time also eases in when first
  // loaded. An effect with no times of its own uses the short default, so nothing ever snaps on or off. Emergency
  // bypass and disarming never come through here: they are immediate.
  const gain = stepGain(previous, on, dtMs, state.trigger ?? (memory.fresh ? undefined : SOFT_TRIGGER));
  if (gain > 0) memory.gains.set(key, gain);
  else {
    memory.gains.delete(key);
    // Hand-set values are forgotten with the instance, so switching it on again starts from where the sliders are.
    for (const id of memory.smoothed.keys()) if (id.startsWith(`${key}#`)) memory.smoothed.delete(id);
  }
  return gain;
}

function resolveEffect(state: EffectState, input: ResolveInput, memory: ResolveMemory, dtMs: number): { pass: ResolvedPass; trigger: number } | null {
  const definition = effectById(state.id);
  if (!definition) return null;
  const key = keyOf(state);
  // Disarming stops at once, with no release.
  if (definition.needsArm && !input.strobeArmed) { memory.gains.delete(key); return null; }
  const gain = activation(state, key, input, memory, dtMs);
  if (gain <= 0) return null;
  // Sliders ease toward their value instead of jumping, in the preview and on the projector alike.
  const numbers: Record<string, number> = {
    intensity: ease(memory, `${key}#intensity`, state.intensity, dtMs),
    mix: ease(memory, `${key}#mix`, state.mix, dtMs),
    speed: ease(memory, `${key}#speed`, state.speed, dtMs),
  };
  for (const p of definition.params) if (p.type === 'float') numbers[p.id] = ease(memory, `${key}#${p.id}`, state.params[p.id] as number, dtMs);
  let trigger = 0;
  for (const mod of state.mods) {
    const range = targetRange(definition, mod.target);
    if (!range) continue;
    const raw = sourceSignal(mod.source, input);
    const linked = `${key}.${mod.target}`;
    let signal: number | null = null;
    if (raw !== null) {
      signal = shapeSignal(memory.smoothed.get(linked) ?? 0, raw, mod, dtMs);
      memory.smoothed.set(linked, signal);
    } else memory.smoothed.delete(linked);
    if (state.id === 'ripple' && mod.target === 'rings') {
      // A ring is an event: the source rising launches it, and the mapped maximum is its strength.
      trigger = signal ?? 0;
      numbers.rings = signal === null ? numbers.rings : numbers.rings + (mod.max - numbers.rings) * mod.amount * clamp01(input.audioDepth);
      continue;
    }
    numbers[mod.target] = Math.min(range.max, Math.max(range.min, modulate(numbers[mod.target], signal, mod, input.audioDepth)));
  }
  const rate = definition.usesSpeed ? numbers.speed : 1;
  const phase = ((memory.phases.get(key) ?? 0) + (input.playing ? (dtMs / 1000) * rate : 0)) % 3600;
  memory.phases.set(key, phase);

  const values: Record<string, number | number[]> = {};
  for (const p of definition.params) {
    const v = state.params[p.id];
    if (p.type === 'float') values[p.id] = numbers[p.id];
    else if (p.type === 'choice') values[p.id] = Math.max(0, p.options.indexOf(v as string));
    else if (p.type === 'color') values[p.id] = hexToRgb(v as string);
    else values[p.id] = v ? 1 : 0;
  }
  if (state.id === 'duotone' && state.params.palette) {
    values.shadow = hexToRgb(usableColor(input.palette[0], state.params.shadow as string));
    values.highlight = hexToRgb(usableColor(input.palette[input.palette.length - 1], state.params.highlight as string));
  }
  if (state.id === 'particles' && state.params.palette) values.tint = hexToRgb(usableColor(input.palette[input.palette.length - 1], state.params.tint as string));
  // The envelope and the chain's master level act on the wet/dry mix, so that every effect, however it uses its
  // intensity, arrives and leaves as a smooth cross-fade from the picture beneath it.
  const mix = clamp01(numbers.mix) * gain * clamp01(input.rack.master ?? 1);
  return { pass: { id: state.id, intensity: clamp01(numbers.intensity), mix, phase, rate: input.playing ? rate : 0, values, ...(state.uid ? { key } : {}), ...(state.blend ? { blend: blendIndex(state.blend) } : {}) }, trigger };
}

/** The strobe's 0..1 envelope. Tempo-locked or free-running, it can never exceed STROBE_MAX_HZ. */
export function strobeEnvelope(memory: Pick<ResolveMemory, 'strobeCycle'>, input: Pick<ResolveInput, 'nowMs' | 'bpm' | 'beatAnchorMs' | 'playing'>, rateHz: number, tempoLocked: boolean, soft: boolean, dtMs: number): number {
  if (!input.playing) return 0;
  if (tempoLocked) return pulseEnvelope(input.nowMs, input.beatAnchorMs, input.bpm);
  memory.strobeCycle = (memory.strobeCycle + (dtMs / 1000) * Math.min(STROBE_MAX_HZ, Math.max(0, rateHz))) % 1;
  const c = memory.strobeCycle;
  if (c >= 0.5) return 0;
  return soft ? Math.sin((c / 0.5) * Math.PI) : 1;
}

export function resolveFrame(input: ResolveInput, memory: ResolveMemory): FxFrame {
  const dtMs = memory.atMs ? Math.min(100, Math.max(0, input.nowMs - memory.atMs)) : 33;
  // The first frame of a fresh memory shows the chain as saved: effects already switched on are on, not fading in.
  memory.fresh = !memory.atMs;
  memory.atMs = input.nowMs;
  const passes: ResolvedPass[] = [];
  let ringAge = 1;
  // Emergency bypass forgets every envelope: nothing fades out, and nothing is left half-on to come back.
  if (input.bypass) memory.gains.clear();
  if (!input.bypass) {
    for (const state of input.rack.effects) {
      const resolved = resolveEffect(state, input, memory, dtMs);
      if (!resolved) continue;
      const { pass } = resolved;
      // The modulation matrix: "fx:<instance>:intensity|mix" for one instance, "fx:all:…" for every effect (an extra copy "ripple~2"
      // is written "ripple.2"). The brightness governor below still sees the result, so safety is unchanged.
      if (input.matrix) {
        const instance = keyOf(state).replace('~', '.');
        const atmosphere = effectById(state.id)?.collection === 'atmosphere';
        for (const part of ['intensity', 'mix'] as const) { const m = input.matrix[`fx:${instance}:${part}`] ?? (atmosphere && part === 'intensity' ? input.matrix['atmos:all:intensity'] : undefined) ?? input.matrix[`fx:all:${part}`]; if (m !== undefined) pass[part] = clamp01(m); }
      }
      if (pass.id === 'glitch') {
        // Which random pattern is showing. Counted in real time so that speed can never push it past the safe rate.
        const interval = input.flashSafety ? SAFE_GLITCH_STEP_MS : Math.max(60, 150 / Math.max(0.1, state.speed));
        if (input.playing && pass.rate > 0) memory.glitchStep = (Math.floor(input.nowMs / interval) % 997) + 1;
        pass.values.step = memory.glitchStep;
      }
      let ownRing = 1;
      if (pass.id === 'ripple') {
        if (!pass.key) ownRing = ringAge = stepRipple(memory.ring, resolved.trigger, input.nowMs);
        else {
          const ring = memory.rings.get(pass.key) ?? newRippleState();
          memory.rings.set(pass.key, ring);
          ownRing = pass.ringAge = stepRipple(ring, resolved.trigger, input.nowMs);
        }
      }
      if (pass.id === 'strobe') {
        let depth = clamp01(pass.values.depth as number);
        if (input.flashSafety) depth = Math.min(depth, SAFE_STROBE_DEPTH);
        const envelope = strobeEnvelope(memory, input, pass.values.rate as number, Boolean(pass.values.tempo), input.flashSafety, dtMs);
        // Frame timing alone could squeeze a fourth rise into a second at exactly 3 Hz.
        memory.strobeShown = governRise(memory.strobeRate, memory.strobeShown, envelope, input.nowMs);
        pass.values.level = memory.strobeShown * depth;
        pass.values.tint = tameRed(pass.values.tint as number[]);
      }
      const alive = pass.mix > FX_FLOOR && (pass.intensity > FX_FLOOR || (pass.id === 'ripple' && (pass.values.rings as number) > FX_FLOOR && ownRing < 1));
      if (alive) passes.push(pass);
    }
  }

  // With flash safety on, a running strobe is the only thing allowed to pulse brightness. A limiter on rises is not
  // enough beside it: a dimming strobe brightens the picture when each pulse ENDS, at a moment nothing else knows about,
  // and that once added a fourth rise to a second of beat-driven exposure.
  const strobing = input.flashSafety && passes.some((p) => p.id === 'strobe' && p.intensity * p.mix > FX_FLOOR && (p.values.depth as number) > FX_FLOOR);
  if (strobing) for (let i = passes.length - 1; i >= 0; i -= 1) if (passes[i].id === 'exposure' || passes[i].id === 'bloom') passes.splice(i, 1);

  // One governor for every brightness source, so two of them can never interleave into more than 3 rises a second.
  const liftOf = (p: ResolvedPass): number => {
    if (p.id === 'strobe') return (p.values.level as number) * p.intensity * p.mix;
    if (p.id === 'exposure') return p.intensity * p.mix * (p.values.stops as number) / 1.2;
    if (p.id === 'bloom') return p.intensity * p.mix * 0.5;
    return 0;
  };
  const wantGlow = input.bypass || strobing ? 0 : clamp01(input.wantGlow);
  const wantPulse = input.bypass || strobing ? 0 : clamp01(input.wantPulse);
  const wanted = Math.max(wantGlow * 0.6, wantPulse * 0.6, 0, ...passes.map(liftOf));
  let scale = 1;
  if (input.flashSafety) {
    const allowed = governRise(memory.flash, memory.brightness, wanted, input.nowMs);
    memory.brightness = slewLimit(memory.brightness, allowed, dtMs, true);
    scale = wanted > 0.002 ? Math.min(1, memory.brightness / wanted) : 1;
  } else memory.brightness = wanted;
  if (scale < 1) {
    for (const p of passes) {
      if (p.id === 'strobe') p.values.level = (p.values.level as number) * scale;
      else if (p.id === 'exposure' || p.id === 'bloom') p.intensity *= scale;
    }
  }
  const levels = input.levels;
  return {
    atMs: input.nowMs,
    passes,
    guard: input.flashSafety,
    tintMix: levels ? tintWeights(levels.bass, levels.mid, levels.high) : [0, 0, 0],
    ringAge,
    glow: wantGlow * scale,
    pulse: wantPulse * scale,
    strobing,
    warm: input.bypass ? [] : [...new Set(input.rack.effects.filter((e) => e.enabled).map((e) => e.id))],
  };
}

/** Frequency colour has nothing to show without sound, whatever its intensity says. */
export const passIsVisible = (frame: FxFrame, pass: ResolvedPass): boolean => pass.id !== 'freqcolor' || frame.tintMix.some((v) => v > 0);

/** A projector that has stopped hearing from the workstation keeps the look but drops everything that can flash. */
export const STALE_FRAME_MS = 600;
export function holdSafely(frame: FxFrame, nowMs: number): FxFrame {
  if (nowMs - frame.atMs <= STALE_FRAME_MS) return frame;
  return { ...frame, passes: frame.passes.filter((p) => p.id !== 'strobe' && p.id !== 'exposure').map((p) => (p.ringAge === undefined ? p : { ...p, ringAge: 1 })), glow: 0, pulse: 0, ringAge: 1, guard: true, strobing: false };
}
