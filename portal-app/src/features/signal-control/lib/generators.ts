// The built-in graphic generators: what each is called, what can be set, and how fast it may move. Pure data — the
// drawing is in engine/generatorDraw.ts. A saved configuration can name a generator and set these values; it can never
// supply code. Unit-tested in tests/security/signalControlOverlays.test.mjs. Imports here must stay type-only.
import type { ParamDef } from '../fx/registry.ts';

export type GeneratorParam = ParamDef | { id: string; label: string; type: 'text'; default: string; maxLength: number };
export type GeneratorValue = number | string | boolean;
export type GeneratorValues = Record<string, GeneratorValue>;

export const GENERATOR_IDS = ['particles', 'starfield', 'rings', 'grid', 'spectrum', 'radial', 'waveform', 'scan', 'trails', 'typography'] as const;
export type GeneratorId = (typeof GENERATOR_IDS)[number];

/** The shape of the box a generator draws in: the whole frame, a square, or a wide strip. */
export type GeneratorShape = 'frame' | 'square' | 'strip';

/** Repeating bands (rings, scan bars, grid lines) may pass any point at most this often: no flicker by speed. */
export const MAX_BAND_HZ = 2.7;

export type GeneratorDefinition = {
  id: GeneratorId;
  name: string;
  hint: string;
  shape: GeneratorShape;
  /** Draws the live sound: with no audio input it draws nothing. */
  needsAudio?: boolean;
  /** Relative drawing cost, 1 (light) to 3 (heavy). */
  cost: 1 | 2 | 3;
  /** What "energy" changes, for the editor. Energy only ever changes shape and movement, never brightness. */
  energy: string;
  /** The audio source suggested for energy when the generator is created. */
  energySource: 'sub' | 'bass' | 'mid' | 'high' | 'level' | 'beat' | 'bpm' | null;
  scale: number;
  y: number;
  params: readonly GeneratorParam[];
  /** For band generators: how many bands pass a point per second at animation speed 1. */
  bandHz?: (values: GeneratorValues) => number;
};

const float = (id: string, label: string, min: number, max: number, value: number, step = 0.01): GeneratorParam => ({ id, label, type: 'float', min, max, step, default: value });
const choice = (id: string, label: string, options: readonly string[], value: string): GeneratorParam => ({ id, label, type: 'choice', options, default: value });
const color = (id: string, label: string, value: string): GeneratorParam => ({ id, label, type: 'color', default: value });
const bool = (id: string, label: string, value: boolean): GeneratorParam => ({ id, label, type: 'bool', default: value });
const text = (id: string, label: string, value: string, maxLength: number): GeneratorParam => ({ id, label, type: 'text', default: value, maxLength });
const n = (values: GeneratorValues, id: string, fallback: number): number => (typeof values[id] === 'number' ? (values[id] as number) : fallback);

const colours = (a = '#4ae3ff', b = '#d946ef'): GeneratorParam[] => [color('colorA', 'First colour', a), color('colorB', 'Second colour', b)];

export const GENERATORS: readonly GeneratorDefinition[] = [
  {
    id: 'particles', name: 'Floating particles', shape: 'frame', cost: 2, energy: 'Turbulence and size', energySource: 'mid', scale: 100, y: 50,
    hint: 'Points carried by a slowly changing flow field: their paths keep evolving instead of repeating.',
    params: [float('count', 'Particles', 20, 600, 220, 10), float('size', 'Size', 0.4, 4, 1.4, 0.1), float('flow', 'Flow strength', 0, 1, 0.55), float('rise', 'Rise', -1, 1, 0.35), float('depth', 'Depth', 0, 1, 0.6), ...colours()],
  },
  {
    id: 'starfield', name: 'Star field', shape: 'frame', cost: 2, energy: 'Streak length and star size', energySource: 'bass', scale: 100, y: 50,
    hint: 'Flies through stars while the heading slowly wanders.',
    params: [float('count', 'Stars', 40, 700, 280, 10), float('travel', 'Travel', 0, 1, 0.35), float('streak', 'Streaks', 0, 1, 0.45), float('wander', 'Wandering heading', 0, 1, 0.5), float('size', 'Size', 0.4, 3, 1.2, 0.1), ...colours('#ffffff', '#8fb8ff')],
  },
  {
    id: 'rings', name: 'Geometric rings', shape: 'square', cost: 1, energy: 'Shape distortion and line weight', energySource: 'bass', scale: 46, y: 50,
    hint: 'Rings travel outward, turning and bending as they go.',
    params: [choice('form', 'Form', ['circle', 'hexagon', 'triangle', 'square'], 'circle'), float('count', 'Rings', 2, 12, 6, 1), float('travel', 'Outward travel', 0, 1, 0.3), float('turn', 'Turning', -1, 1, 0.25), float('distort', 'Distortion', 0, 1, 0.35), float('breaks', 'Arc breaks', 0, 1, 0.35), float('weight', 'Line weight', 0.2, 3, 1, 0.1), ...colours()],
    bandHz: (v) => n(v, 'travel', 0.3) * 0.25 * n(v, 'count', 6),
  },
  {
    id: 'grid', name: 'Digital grid', shape: 'frame', cost: 1, energy: 'Wave height', energySource: 'sub', scale: 100, y: 50,
    hint: 'A perspective floor or a flat mesh, scrolling over a moving surface.',
    params: [choice('mode', 'Layout', ['floor', 'mesh', 'tunnel'], 'floor'), float('lines', 'Lines', 6, 28, 14, 1), float('scroll', 'Scroll', 0, 1, 0.35), float('wave', 'Surface waves', 0, 1, 0.4), float('horizon', 'Horizon', 0.2, 0.8, 0.52), float('weight', 'Line weight', 0.3, 3, 1, 0.1), ...colours('#4ae3ff', '#7928ff')],
    bandHz: (v) => n(v, 'scroll', 0.35) * 3,
  },
  {
    id: 'spectrum', name: 'Linear spectrum', shape: 'strip', cost: 1, needsAudio: true, energy: 'Height', energySource: null, scale: 80, y: 82,
    hint: 'The live frequency spectrum. Needs an audio input.',
    params: [choice('style', 'Style', ['bars', 'mirrored', 'line', 'dots'], 'mirrored'), float('bars', 'Bars', 12, 64, 48, 1), float('height', 'Height', 0.2, 1, 0.85), float('gap', 'Gap', 0.1, 0.8, 0.4), ...colours()],
  },
  {
    id: 'radial', name: 'Circular spectrum', shape: 'square', cost: 1, needsAudio: true, energy: 'Radius', energySource: 'bass', scale: 42, y: 50,
    hint: 'The live spectrum bent into a slowly turning circle. Needs an audio input.',
    params: [choice('style', 'Style', ['bars', 'blob', 'dots'], 'bars'), float('bars', 'Points', 24, 128, 96, 2), float('radius', 'Inner radius', 0.15, 0.7, 0.42), float('length', 'Reach', 0.1, 1, 0.6), float('turn', 'Turning', -1, 1, 0.2), bool('mirror', 'Mirror the halves', true), ...colours()],
  },
  {
    id: 'waveform', name: 'Audio waveform', shape: 'strip', cost: 1, needsAudio: true, energy: 'Amplitude', energySource: 'level', scale: 90, y: 50,
    hint: 'The live waveform with flowing echoes. Needs an audio input.',
    params: [choice('style', 'Style', ['line', 'ribbon', 'dots'], 'ribbon'), float('layers', 'Echoes', 1, 6, 4, 1), float('amplitude', 'Amplitude', 0.2, 2, 1), float('spread', 'Echo spread', 0, 1, 0.45), float('weight', 'Line weight', 0.3, 4, 1.4, 0.1), ...colours()],
  },
  {
    id: 'scan', name: 'Scanning lines', shape: 'frame', cost: 1, energy: 'Line bending', energySource: 'high', scale: 100, y: 50,
    hint: 'Soft light bars or fine lines sweeping the frame. Speed is limited so a bar never passes a point 3 times a second.',
    params: [choice('mode', 'Style', ['sweep', 'fine lines', 'interference'], 'sweep'), choice('direction', 'Direction', ['down', 'up', 'right', 'left'], 'down'), float('count', 'Bars', 1, 6, 2, 1), float('sweep', 'Sweep', 0, 1, 0.3), float('thickness', 'Thickness', 0.01, 0.12, 0.05, 0.005), float('bend', 'Bend', 0, 1, 0.2), ...colours('#4ae3ff', '#7928ff')],
    bandHz: (v) => (v.mode === 'sweep' ? n(v, 'sweep', 0.3) * n(v, 'count', 2) * 0.5 : n(v, 'sweep', 0.3) * 2),
  },
  {
    id: 'trails', name: 'Energy trails', shape: 'frame', cost: 3, energy: 'Reach and thickness', energySource: 'bass', scale: 100, y: 50,
    hint: 'Ribbons of light that wind along ever-changing paths.',
    params: [float('count', 'Trails', 1, 14, 7, 1), float('length', 'Length', 0.1, 1, 0.85), float('curl', 'Curl', 0, 1, 0.55), float('reach', 'Reach', 0.2, 1, 0.75), float('weight', 'Thickness', 0.5, 8, 3.6, 0.1), ...colours()],
  },
  {
    id: 'typography', name: 'Text and typography', shape: 'strip', cost: 1, energy: 'Wave height and spacing', energySource: null, scale: 70, y: 50,
    hint: 'Your own words, with flowing colour and letter movement. Use | for a new line.',
    params: [text('text', 'Words', 'BEλR CUBZ', 80), choice('font', 'Typeface', ['display', 'sans', 'mono', 'serif'], 'display'), choice('weight', 'Weight', ['light', 'regular', 'bold', 'heavy'], 'bold'), choice('motion', 'Movement', ['flow', 'wave', 'drift', 'still'], 'flow'), choice('fill', 'Fill', ['flowing gradient', 'solid', 'outline', 'gradient outline'], 'flowing gradient'), float('size', 'Letter size', 0.3, 1, 0.8), float('tracking', 'Letter spacing', 0, 0.8, 0.12), float('glow', 'Glow', 0, 1, 0.5), bool('uppercase', 'Capitals', true), ...colours()],
  },
];

const BY_ID = new Map(GENERATORS.map((g) => [g.id as string, g]));
export const generatorById = (id: unknown): GeneratorDefinition | undefined => (typeof id === 'string' ? BY_ID.get(id) : undefined);

const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

/** Rebuilds a generator's settings value by value. Unknown settings are dropped; missing ones take the default. */
export function normalizeGeneratorValues(definition: GeneratorDefinition, raw: unknown): GeneratorValues {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: GeneratorValues = {};
  for (const p of definition.params) {
    const v = data[p.id];
    if (p.type === 'float') out[p.id] = typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
    else if (p.type === 'choice') out[p.id] = typeof v === 'string' && p.options.includes(v) ? v : p.default;
    else if (p.type === 'color') out[p.id] = isColour(v) ? v : p.default;
    else if (p.type === 'bool') out[p.id] = typeof v === 'boolean' ? v : p.default;
    else out[p.id] = typeof v === 'string' ? v.slice(0, p.maxLength) : p.default;
  }
  return out;
}

/** The fastest animation clock this generator may run at, so repeating bands stay under the flicker limit. */
export function maxClockRate(definition: GeneratorDefinition, values: GeneratorValues): number {
  const hz = definition.bandHz?.(values) ?? 0;
  return hz > 0 ? MAX_BAND_HZ / hz : Number.POSITIVE_INFINITY;
}
