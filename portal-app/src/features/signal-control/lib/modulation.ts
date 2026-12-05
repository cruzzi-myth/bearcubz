// The universal modulation core (Stage G.3, G.4, G.7): any audio, beat or manual source can drive any parameter through a
// shaping chain, several assignments can share one parameter, and twelve reusable profiles set sensible shaping for a style of
// music. Pure: it is handed numbers and time and returns numbers.
//
// What this module does NOT do, on purpose: it never decides what a value means for the picture (the consumer maps 0..1 to a
// parameter's own range) and it never bypasses a safety rule. Every output passes `safeStep` for the kind of parameter it
// drives, and the consumers still run the existing flash governor, blackout, effect bypass and GPU limits after it. A modulation
// that goes wrong can at worst be ignored: the picture keeps playing.
import { DIVISION_BEATS, divisionPhase, type ClockState, type Division } from './beatClock.ts';

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);

// ---------------------------------------------------------------- sources
export const SOURCES = [
  { id: 'sub', label: 'Sub-bass (20–60 Hz)', kind: 'level' }, { id: 'bass', label: 'Bass (60–250 Hz)', kind: 'level' }, { id: 'lowMid', label: 'Low-mid (250–500 Hz)', kind: 'level' },
  { id: 'mid', label: 'Mid (0.5–2 kHz)', kind: 'level' }, { id: 'highMid', label: 'High-mid (2–4 kHz)', kind: 'level' }, { id: 'high', label: 'High (4–16 kHz)', kind: 'level' },
  { id: 'kick', label: 'Kick drum hits', kind: 'trigger' }, { id: 'snare', label: 'Snare and clap hits', kind: 'trigger' }, { id: 'percussion', label: 'Hi-hat and percussion hits', kind: 'trigger' },
  { id: 'loudness', label: 'Overall loudness', kind: 'level' }, { id: 'rms', label: 'Average level (RMS)', kind: 'level' }, { id: 'peak', label: 'Peak level', kind: 'level' },
  { id: 'flux', label: 'Spectral change', kind: 'level' }, { id: 'onset', label: 'Any onset', kind: 'trigger' }, { id: 'beat', label: 'Beat (from the clock)', kind: 'trigger' },
  { id: 'barPhase', label: 'Position in the bar (0 to 1)', kind: 'level' }, { id: 'manual', label: 'Manual fader', kind: 'level' },
] as const;
export type SourceId = (typeof SOURCES)[number]['id'];
export const SOURCE_IDS: readonly SourceId[] = SOURCES.map((s) => s.id);
export type SourceValues = Partial<Record<SourceId, number>>;

// ---------------------------------------------------------------- shaping
export const CURVES = ['linear', 'ease-in', 'ease-out', 's-curve', 'exponential', 'logarithmic', 'steps'] as const;
export type ShapeCurve = (typeof CURVES)[number];
export function applyCurve(curve: ShapeCurve, x: number): number {
  const v = clamp(x);
  switch (curve) {
    case 'ease-in': return v * v;
    case 'ease-out': return 1 - (1 - v) * (1 - v);
    case 's-curve': return v * v * (3 - 2 * v);
    case 'exponential': return (Math.exp(3 * v) - 1) / (Math.exp(3) - 1);
    case 'logarithmic': return Math.log1p(9 * v) / Math.log(10);
    case 'steps': return Math.floor(v * 4 + 1e-9) / 4;
    default: return v;
  }
}

export type Shaping = {
  /** Multiplies the incoming signal before anything else. */
  sensitivity: number;
  /** Below this the signal counts as silence; above it the rest of the range is stretched to fill 0..1. */
  threshold: number;
  attackMs: number;
  releaseMs: number;
  /** After the envelope, a further one-pole smoothing (0 off). */
  smoothing: number;
  delayMs: number;
  invert: boolean;
  curve: ShapeCurve;
  /** The output range, as fractions of the parameter's own range. */
  min: number;
  max: number;
  /** A peak is held this long before it may fall. */
  holdMs: number;
  /** When set, the value is only updated on this division of the beat (a stepped, on-the-beat movement). */
  division: Division | 'off';
  /** Adds a steady, repeatable wobble of this depth (never random per frame, so it cannot flicker). */
  randomize: number;
  /** The fastest the output may move, in whole ranges per second: what keeps a movement from becoming unstable. */
  maxSlew: number;
};
export const DEFAULT_SHAPING: Shaping = { sensitivity: 1, threshold: 0, attackMs: 20, releaseMs: 250, smoothing: 0.2, delayMs: 0, invert: false, curve: 'linear', min: 0, max: 1, holdMs: 0, division: 'off', randomize: 0, maxSlew: 8 };
export const SHAPING_LIMITS = { sensitivity: [0.1, 4], threshold: [0, 0.95], attackMs: [0, 2000], releaseMs: [0, 5000], smoothing: [0, 0.95], delayMs: [0, 1000], holdMs: [0, 2000], randomize: [0, 1], maxSlew: [0.5, 20] } as const;

export function normalizeShaping(raw: unknown): Shaping {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Shaping>;
  const L = SHAPING_LIMITS;
  const min = num(r.min, 0, 1, 0); const max = num(r.max, 0, 1, 1);
  return {
    sensitivity: num(r.sensitivity, ...L.sensitivity, 1), threshold: num(r.threshold, ...L.threshold, 0), attackMs: num(r.attackMs, ...L.attackMs, 20), releaseMs: num(r.releaseMs, ...L.releaseMs, 250),
    smoothing: num(r.smoothing, ...L.smoothing, 0.2), delayMs: num(r.delayMs, ...L.delayMs, 0), invert: r.invert === true, curve: (CURVES as readonly string[]).includes(r.curve as string) ? (r.curve as ShapeCurve) : 'linear',
    min: Math.min(min, max), max: Math.max(min, max), holdMs: num(r.holdMs, ...L.holdMs, 0), division: r.division && r.division in DIVISION_BEATS ? (r.division as Division) : 'off', randomize: num(r.randomize, ...L.randomize, 0), maxSlew: num(r.maxSlew, ...L.maxSlew, 8),
  };
}

export type ShapeState = { envelope: number; smoothed: number; out: number; held: number; heldAtMs: number; history: { t: number; v: number }[]; lastCycle: number; stepped: number; init: boolean };
export const newShapeState = (): ShapeState => ({ envelope: 0, smoothed: 0, out: 0, held: 0, heldAtMs: -1e9, history: [], lastCycle: -1, stepped: 0, init: false });

/** A steady wobble from a time cell and a seed: the same cell always gives the same number, so it never flickers. */
const wobble = (nowMs: number, seed: number): number => {
  const cell = nowMs / 450; const i = Math.floor(cell); const f = cell - i;
  const h = (n: number) => { let x = Math.imul((n + seed) ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967295; };
  const s = f * f * (3 - 2 * f);
  return h(i) * (1 - s) + h(i + 1) * s;
};

/** One tick of the chain. `raw` is the source value 0..1 (or null when the source is missing: the output then eases to the minimum). */
export function shapeStep(state: ShapeState, raw: number | null, p: Shaping, nowMs: number, dtMs: number, clock?: ClockState, seed = 0): number {
  const dt = Math.min(250, Math.max(0, dtMs));
  let x = raw === null ? 0 : clamp(raw * p.sensitivity);
  // Threshold with the rest of the range stretched to fill it.
  x = p.threshold > 0 ? clamp((x - p.threshold) / (1 - p.threshold)) : x;
  // Delay: the value from `delayMs` ago.
  if (p.delayMs > 0) {
    state.history.push({ t: nowMs, v: x });
    while (state.history.length > 2 && state.history[1].t <= nowMs - p.delayMs) state.history.shift();
    x = state.history[0].t <= nowMs - p.delayMs + 1 ? state.history[0].v : 0;
  } else state.history.length = 0;
  // Hold: a peak stays for holdMs before it may fall.
  if (p.holdMs > 0) {
    if (x >= state.held || nowMs - state.heldAtMs >= p.holdMs) { if (x >= state.held) state.heldAtMs = nowMs; state.held = x; }
    x = Math.max(x, state.held);
  } else state.held = 0;
  // Attack and release: how fast the envelope may rise and fall.
  const rising = x > state.envelope;
  const tc = rising ? p.attackMs : p.releaseMs;
  state.envelope = tc <= 0 ? x : state.envelope + (x - state.envelope) * (1 - Math.exp(-dt / tc));
  // Smoothing on top.
  state.smoothed = p.smoothing > 0 ? state.smoothed + (state.envelope - state.smoothed) * (1 - p.smoothing) : state.envelope;
  let y = applyCurve(p.curve, state.smoothed);
  if (p.invert) y = 1 - y;
  if (p.randomize > 0) y = clamp(y + (wobble(nowMs, seed) - 0.5) * p.randomize);
  // On a division of the beat the value is taken once and held until the next one.
  if (p.division !== 'off' && clock && clock.source !== 'none') {
    const { cycle } = divisionPhase(clock, nowMs, p.division);
    if (cycle !== state.lastCycle) { state.lastCycle = cycle; state.stepped = y; }
    y = state.stepped;
  }
  let out = p.min + y * (p.max - p.min);
  // Stability: the output may only move so fast, so no setting can make a parameter jitter.
  const limit = p.maxSlew * (dt / 1000);
  out = state.init ? clamp(out, state.out - limit, state.out + limit) : out;
  state.init = true; state.out = clamp(out);
  return state.out;
}

// ---------------------------------------------------------------- the matrix
export const COMBINES = ['add', 'max', 'average', 'multiply'] as const;
export type Combine = (typeof COMBINES)[number];
export type Assignment = { id: string; label: string; source: SourceId; /** A parameter anywhere in the workstation, as text: "overlay:<id>:borderThickness". */ target: string; shaping: Shaping; combine: Combine; enabled: boolean };
export const MAX_ASSIGNMENTS = 200;
const ASSIGN_ID = /^mod-[a-z0-9-]{4,40}$/;
const TARGET = /^[a-z][a-z0-9-]{0,24}:[A-Za-z0-9._-]{1,48}(:[A-Za-z0-9._-]{1,32})?$/;

export function normalizeAssignment(raw: unknown): Assignment | null {
  const a = raw as Partial<Assignment> | null;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !ASSIGN_ID.test(a.id) || typeof a.target !== 'string' || !TARGET.test(a.target) || !SOURCE_IDS.includes(a.source as SourceId)) return null;
  return { id: a.id, label: typeof a.label === 'string' ? a.label.slice(0, 60) : a.target, source: a.source as SourceId, target: a.target, shaping: normalizeShaping(a.shaping), combine: (COMBINES as readonly string[]).includes(a.combine as string) ? (a.combine as Combine) : 'add', enabled: a.enabled !== false };
}
export function normalizeAssignments(raw: unknown): Assignment[] {
  const out: Assignment[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) { const a = normalizeAssignment(entry); if (a && out.length < MAX_ASSIGNMENTS && !out.some((o) => o.id === a.id)) out.push(a); }
  return out;
}
export const newAssignmentId = (): string => `mod-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

export type MatrixMemory = { states: Map<string, ShapeState> };
export const newMatrixMemory = (): MatrixMemory => ({ states: new Map() });

/**
 * Every enabled assignment is shaped and the results that share a target are combined. Returns, per target, the combined value
 * 0..1 and how many assignments fed it. A source that is missing (no input, a lost device) gives the assignment's minimum and
 * does not stop the rest: one broken input never takes the others down.
 */
export function evaluateMatrix(assignments: readonly Assignment[], sources: SourceValues, memory: MatrixMemory, nowMs: number, dtMs: number, clock?: ClockState): Record<string, { value: number; contributions: number }> {
  const groups = new Map<string, { combine: Combine; values: number[] }>();
  const live = new Set<string>();
  assignments.forEach((a, i) => {
    if (!a.enabled) return;
    live.add(a.id);
    let state = memory.states.get(a.id);
    if (!state) { state = newShapeState(); memory.states.set(a.id, state); }
    const raw = a.source === 'beat' && clock ? beatPulse(clock, nowMs) : a.source === 'barPhase' && clock ? divisionPhase(clock, nowMs, '4 beats').phase : sources[a.source] ?? null;
    let value = 0;
    try { value = shapeStep(state, raw, a.shaping, nowMs, dtMs, clock, i * 31 + 7); } catch { value = a.shaping.min; }
    const group = groups.get(a.target) ?? { combine: a.combine, values: [] };
    group.values.push(value); groups.set(a.target, group);
  });
  for (const id of [...memory.states.keys()]) if (!live.has(id)) memory.states.delete(id);
  const out: Record<string, { value: number; contributions: number }> = {};
  for (const [target, { combine, values }] of groups) {
    const v = combine === 'max' ? Math.max(...values) : combine === 'average' ? values.reduce((s, x) => s + x, 0) / values.length : combine === 'multiply' ? values.reduce((s, x) => s * x, 1) : clamp(values.reduce((s, x) => s + x, 0));
    out[target] = { value: clamp(v), contributions: values.length };
  }
  return out;
}

/** The beat as a short pulse (1 at the beat, falling to 0 over a fifth of a beat), from the clock rather than from the audio. */
export function beatPulse(clock: ClockState, nowMs: number): number {
  if (clock.source === 'none') return 0;
  const { phase } = divisionPhase(clock, nowMs, '1 beat');
  return clamp(1 - phase * 5);
}

// ---------------------------------------------------------------- safety
export const PARAMETER_KINDS = ['brightness', 'motion', 'colour', 'size', 'other'] as const;
export type ParameterKind = (typeof PARAMETER_KINDS)[number];
/** The most a parameter of each kind may move per second (in whole ranges) with flash safety on and off. */
export const SAFE_SLEW: Record<ParameterKind, { safe: number; open: number }> = { brightness: { safe: 2.5, open: 12 }, motion: { safe: 4, open: 16 }, colour: { safe: 1.2, open: 6 }, size: { safe: 3, open: 12 }, other: { safe: 4, open: 16 } };
/** The value a parameter may take next, given where it is. Always applied on top of the shaping, and before the flash governor. */
export function safeStep(kind: ParameterKind, previous: number, wanted: number, dtMs: number, flashSafety: boolean, blackout = false, bypass = false): number {
  if (bypass || blackout) return 0;
  const limit = (flashSafety ? SAFE_SLEW[kind].safe : SAFE_SLEW[kind].open) * (Math.min(250, Math.max(0, dtMs)) / 1000);
  return clamp(wanted, previous - limit, previous + limit);
}

// ---------------------------------------------------------------- profiles
/** What a profile sets. The slots are roles, not parameters: a profile does not know what the picture is. */
export const PROFILE_ROLES = ['pulse', 'accent', 'glow', 'motion', 'wash', 'edge'] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];
export type ProfileSlot = { source: SourceId; shaping: Shaping; combine: Combine };
export type ModulationProfile = { id: string; name: string; description: string; builtin: boolean; slots: Record<ProfileRole, ProfileSlot> };

const slot = (source: SourceId, over: Partial<Shaping> = {}, combine: Combine = 'add'): ProfileSlot => ({ source, shaping: normalizeShaping({ ...DEFAULT_SHAPING, ...over }), combine });
/** Twelve starting points. They configure how music is followed; the look is the operator's. */
export const BUILTIN_PROFILES: ModulationProfile[] = [
  { id: 'liquid-experimental-bass', name: 'Liquid / Experimental Bass', description: 'Slow, flowing movement from sub and bass, with a long tail and gentle wobble.', builtin: true, slots: {
    pulse: slot('bass', { sensitivity: 1.3, attackMs: 60, releaseMs: 700, smoothing: 0.5, curve: 's-curve' }), accent: slot('kick', { attackMs: 10, releaseMs: 300, threshold: 0.3 }), glow: slot('sub', { releaseMs: 900, smoothing: 0.6, min: 0.1, max: 0.9 }),
    motion: slot('flux', { sensitivity: 1.2, releaseMs: 600, smoothing: 0.6, randomize: 0.15, max: 0.7 }), wash: slot('loudness', { releaseMs: 1200, smoothing: 0.7, max: 0.6 }), edge: slot('lowMid', { releaseMs: 500, smoothing: 0.5, max: 0.8 }) } },
  { id: 'melodic-future-bass', name: 'Melodic Future Bass', description: 'Lifts with the chords and the drops: mid and high-mid carry it, the kick punctuates.', builtin: true, slots: {
    pulse: slot('mid', { sensitivity: 1.2, attackMs: 40, releaseMs: 500, smoothing: 0.4 }), accent: slot('kick', { attackMs: 8, releaseMs: 260, threshold: 0.35 }), glow: slot('highMid', { releaseMs: 600, smoothing: 0.5, max: 0.9 }),
    motion: slot('loudness', { releaseMs: 800, smoothing: 0.6, max: 0.8 }), wash: slot('rms', { releaseMs: 1500, smoothing: 0.7, max: 0.6 }), edge: slot('high', { releaseMs: 400, smoothing: 0.4, max: 0.8 }) } },
  { id: 'festival-trap', name: 'Festival Trap', description: 'Hard, fast hits: kick and snare snap the picture and let go quickly.', builtin: true, slots: {
    pulse: slot('kick', { sensitivity: 1.2, attackMs: 4, releaseMs: 180, threshold: 0.3, curve: 'ease-out' }), accent: slot('snare', { attackMs: 3, releaseMs: 160, threshold: 0.3 }), glow: slot('bass', { attackMs: 10, releaseMs: 300, max: 0.9 }),
    motion: slot('percussion', { attackMs: 5, releaseMs: 120, threshold: 0.25, max: 0.8 }), wash: slot('loudness', { releaseMs: 500, smoothing: 0.4, max: 0.7 }), edge: slot('snare', { attackMs: 4, releaseMs: 200, max: 0.9 }) } },
  { id: 'dark-hip-hop', name: 'Dark Hip-Hop', description: 'Heavy and restrained: the kick and the low end move it, the snare marks the back beat.', builtin: true, slots: {
    pulse: slot('kick', { sensitivity: 1, attackMs: 8, releaseMs: 260, threshold: 0.35, smoothing: 0.3 }), accent: slot('snare', { attackMs: 6, releaseMs: 240, threshold: 0.35, max: 0.8 }), glow: slot('sub', { releaseMs: 600, smoothing: 0.5, max: 0.8 }),
    motion: slot('lowMid', { releaseMs: 500, smoothing: 0.5, max: 0.6 }), wash: slot('rms', { releaseMs: 1200, smoothing: 0.7, max: 0.5 }), edge: slot('bass', { releaseMs: 400, smoothing: 0.4, max: 0.8 }) } },
  { id: 'experimental-dnb', name: 'Experimental DnB', description: 'Quick, busy and a little unpredictable: onsets and spectral change drive it.', builtin: true, slots: {
    pulse: slot('onset', { attackMs: 3, releaseMs: 110, threshold: 0.2 }), accent: slot('snare', { attackMs: 3, releaseMs: 110, threshold: 0.3 }), glow: slot('flux', { sensitivity: 1.3, attackMs: 8, releaseMs: 200, max: 0.9 }),
    motion: slot('high', { attackMs: 5, releaseMs: 150, randomize: 0.25, max: 0.8 }), wash: slot('bass', { releaseMs: 300, smoothing: 0.4, max: 0.7 }), edge: slot('percussion', { attackMs: 4, releaseMs: 120, max: 0.9 }) } },
  { id: 'liquid-dnb', name: 'Liquid DnB', description: 'Fast tempo, soft edges: smooth movement from bass and mids with the break lightly marked.', builtin: true, slots: {
    pulse: slot('bass', { attackMs: 25, releaseMs: 350, smoothing: 0.4 }), accent: slot('snare', { attackMs: 6, releaseMs: 180, threshold: 0.35, max: 0.8 }), glow: slot('mid', { releaseMs: 500, smoothing: 0.5, max: 0.8 }),
    motion: slot('flux', { releaseMs: 400, smoothing: 0.5, max: 0.7 }), wash: slot('loudness', { releaseMs: 900, smoothing: 0.6, max: 0.6 }), edge: slot('highMid', { releaseMs: 350, smoothing: 0.4, max: 0.8 }) } },
  { id: 'tech-house', name: 'Tech House', description: 'Locked to the groove: the kick on the beat, the hats on the half beat.', builtin: true, slots: {
    pulse: slot('kick', { attackMs: 5, releaseMs: 200, threshold: 0.3 }), accent: slot('percussion', { attackMs: 3, releaseMs: 110, threshold: 0.25, division: '1/2' }), glow: slot('bass', { releaseMs: 350, smoothing: 0.4, max: 0.8 }),
    motion: slot('beat', { releaseMs: 150, max: 0.7 }), wash: slot('rms', { releaseMs: 900, smoothing: 0.6, max: 0.5 }), edge: slot('high', { releaseMs: 250, smoothing: 0.3, max: 0.7 }) } },
  { id: 'traditional-house', name: 'Traditional House', description: 'A steady four-on-the-floor with the clap on two and four.', builtin: true, slots: {
    pulse: slot('kick', { attackMs: 6, releaseMs: 240, threshold: 0.3, smoothing: 0.3 }), accent: slot('snare', { attackMs: 5, releaseMs: 200, threshold: 0.3 }), glow: slot('bass', { releaseMs: 400, smoothing: 0.4, max: 0.8 }),
    motion: slot('barPhase', { smoothing: 0.5, max: 0.6 }), wash: slot('loudness', { releaseMs: 1000, smoothing: 0.6, max: 0.6 }), edge: slot('mid', { releaseMs: 300, smoothing: 0.4, max: 0.7 }) } },
  { id: 'bass-house', name: 'Bass House', description: 'Heavy low-end with a punchy kick and a pushed, sidechained feel.', builtin: true, slots: {
    pulse: slot('bass', { sensitivity: 1.3, attackMs: 8, releaseMs: 280, threshold: 0.25, curve: 'ease-out' }), accent: slot('kick', { attackMs: 4, releaseMs: 200, threshold: 0.3 }), glow: slot('sub', { releaseMs: 500, smoothing: 0.4, max: 0.9 }),
    motion: slot('lowMid', { releaseMs: 350, smoothing: 0.4, max: 0.7 }), wash: slot('loudness', { releaseMs: 700, smoothing: 0.5, max: 0.7 }), edge: slot('percussion', { attackMs: 4, releaseMs: 150, max: 0.8 }) } },
  { id: 'trance', name: 'Trance', description: 'Builds and releases: slow swells follow the energy, the pulse rides the half beat.', builtin: true, slots: {
    pulse: slot('loudness', { attackMs: 120, releaseMs: 900, smoothing: 0.5, curve: 's-curve' }), accent: slot('kick', { attackMs: 8, releaseMs: 260, threshold: 0.3, division: '1/2' }), glow: slot('high', { releaseMs: 700, smoothing: 0.6, max: 0.9 }),
    motion: slot('flux', { attackMs: 60, releaseMs: 700, smoothing: 0.6, max: 0.8 }), wash: slot('rms', { attackMs: 200, releaseMs: 1800, smoothing: 0.75, max: 0.7 }), edge: slot('highMid', { releaseMs: 500, smoothing: 0.5, max: 0.8 }) } },
  { id: 'dark-techno', name: 'Dark Techno', description: 'Relentless and low: the kick drives it, the rest barely moves.', builtin: true, slots: {
    pulse: slot('kick', { attackMs: 5, releaseMs: 220, threshold: 0.35, smoothing: 0.3 }), accent: slot('percussion', { attackMs: 4, releaseMs: 140, threshold: 0.35, max: 0.6 }), glow: slot('sub', { releaseMs: 500, smoothing: 0.5, max: 0.7 }),
    motion: slot('flux', { releaseMs: 600, smoothing: 0.6, max: 0.5 }), wash: slot('rms', { releaseMs: 1400, smoothing: 0.7, max: 0.4 }), edge: slot('lowMid', { releaseMs: 400, smoothing: 0.5, max: 0.6 }) } },
  { id: 'ambient-cinematic', name: 'Ambient / Cinematic', description: 'Slow and spacious: nothing snaps, everything breathes with the overall level.', builtin: true, slots: {
    pulse: slot('loudness', { sensitivity: 1, attackMs: 400, releaseMs: 2200, smoothing: 0.8, max: 0.6 }), accent: slot('onset', { attackMs: 150, releaseMs: 1500, threshold: 0.4, smoothing: 0.7, max: 0.5 }), glow: slot('rms', { attackMs: 500, releaseMs: 2500, smoothing: 0.85, max: 0.6 }),
    motion: slot('flux', { attackMs: 300, releaseMs: 2000, smoothing: 0.8, max: 0.4 }), wash: slot('rms', { attackMs: 600, releaseMs: 3000, smoothing: 0.85, max: 0.5 }), edge: slot('mid', { attackMs: 300, releaseMs: 1800, smoothing: 0.8, max: 0.5 }) } },
];

export function normalizeProfile(raw: unknown, builtin = false): ModulationProfile | null {
  const p = raw as Partial<ModulationProfile> | null;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[a-z0-9-]{3,48}$/.test(p.id) || typeof p.name !== 'string' || !p.name.trim()) return null;
  const slots = {} as Record<ProfileRole, ProfileSlot>;
  for (const role of PROFILE_ROLES) {
    const s = (p.slots as Partial<Record<ProfileRole, Partial<ProfileSlot>>> | undefined)?.[role];
    slots[role] = { source: SOURCE_IDS.includes(s?.source as SourceId) ? (s!.source as SourceId) : 'loudness', shaping: normalizeShaping(s?.shaping), combine: (COMBINES as readonly string[]).includes(s?.combine as string) ? (s!.combine as Combine) : 'add' };
  }
  return { id: p.id, name: p.name.trim().slice(0, 60), description: typeof p.description === 'string' ? p.description.slice(0, 240) : '', builtin, slots };
}

/** A custom profile: a copy that can be edited under a new name (a built-in one is never changed). */
export function duplicateProfile(p: ModulationProfile, name: string, taken: readonly string[]): ModulationProfile {
  const base = name.trim().slice(0, 56) || `${p.name} copy`;
  let id = `custom-${base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'profile'}`;
  const ids = new Set(taken);
  for (let n = 2; ids.has(id); n += 1) id = `${id.replace(/-\d+$/, '')}-${n}`;
  return { ...structuredClone(p), id, name: base, builtin: false };
}

export const PROFILE_FILE_VERSION = 1;
export function exportProfiles(list: readonly ModulationProfile[]): string {
  return JSON.stringify({ kind: 'signal-control-modulation-profiles', version: PROFILE_FILE_VERSION, profiles: list.filter((p) => !p.builtin) }, null, 1);
}
/** Reads a profile file: custom profiles only, cleaned; ids that clash with existing ones are renamed, nothing is replaced. */
export function importProfiles(text: string, taken: readonly string[]): { ok: true; profiles: ModulationProfile[]; skipped: number } | { ok: false; error: string } {
  if (text.length > 2_000_000) return { ok: false, error: 'That file is too large to be a set of profiles.' };
  let data: unknown;
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'That is not a profile file.' }; }
  const d = data as { kind?: unknown; version?: unknown; profiles?: unknown };
  if (d?.kind !== 'signal-control-modulation-profiles' || typeof d.version !== 'number' || !Array.isArray(d.profiles)) return { ok: false, error: 'That is not a set of modulation profiles.' };
  if (d.version > PROFILE_FILE_VERSION) return { ok: false, error: 'These profiles were saved by a newer version.' };
  const ids = [...taken]; const out: ModulationProfile[] = []; let skipped = 0;
  for (const raw of d.profiles.slice(0, 100)) {
    const p = normalizeProfile(raw, false);
    if (!p) { skipped += 1; continue; }
    const renamed = ids.includes(p.id) ? duplicateProfile(p, p.name, ids) : p;
    ids.push(renamed.id); out.push({ ...renamed, builtin: false });
  }
  return { ok: true, profiles: out, skipped };
}

/** The assignments a profile makes for a set of targets (role → parameter). Profiles configure movement; the targets are the operator's choice. */
export function assignmentsFor(profile: ModulationProfile, targets: Partial<Record<ProfileRole, string>>): Assignment[] {
  const out: Assignment[] = [];
  for (const role of PROFILE_ROLES) {
    const target = targets[role];
    if (!target || !TARGET.test(target)) continue;
    const s = profile.slots[role];
    out.push({ id: newAssignmentId(), label: `${profile.name}: ${role}`, source: s.source, target, shaping: { ...s.shaping }, combine: s.combine, enabled: true });
  }
  return out;
}
