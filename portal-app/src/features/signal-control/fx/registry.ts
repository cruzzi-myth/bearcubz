// The versioned effect registry: what each built-in effect is, its parameters and what it costs.
// Pure data — no GLSL (see shaders.ts) and no browser APIs. Unit-tested in tests/security/signalControlFx.test.mjs.
//
// Only effects listed here can run. A saved configuration can name an effect and set its parameters; it can never
// supply code. Other source kinds (ISF filters, visual generators) would be new adapters, reviewed and added here.

import { COLLECTION_LABELS, bool, choice, color, define, float, instanceLimit, performanceClass, type Collection, type EffectDefinition, type Memory, type ParamDef, type PerformanceClass } from './define.ts';
import { LIQUID_EFFECTS } from './collections/liquid.ts';
import { CORRUPTION_EFFECTS } from './collections/corruption.ts';
import { ATMOSPHERE_EFFECTS } from './collections/atmosphere.ts';

export { COLLECTIONS, COLLECTION_LABELS, MAX_COPIES, instanceLimit, performanceClass } from './define.ts';
export type { AdapterKind, Collection, EffectDefinition, EffectGroup, Memory, ParamDef, PerformanceClass } from './define.ts';

export const REGISTRY_SCHEMA = 1;

export const FX_SOURCES = ['sub', 'bass', 'mid', 'high', 'level', 'beat', 'bpm'] as const;
export type FxSource = (typeof FX_SOURCES)[number];
export const SOURCE_LABELS: Record<FxSource, string> = { sub: 'Sub-bass', bass: 'Bass', mid: 'Midrange', high: 'Treble', level: 'Overall amplitude', beat: 'Beat detection', bpm: 'BPM pulse' };

export const CURVES = ['linear', 'ease-in', 'ease-out', 's-curve', 'gate'] as const;
export type Curve = (typeof CURVES)[number];

/** One audio (or tempo) assignment onto one parameter. With no assignment a parameter is manual. */
export type ModAssignment = {
  target: string;
  source: FxSource;
  sensitivity: number;
  smoothing: number;
  /** Value produced by silence and by a full-scale signal, in the target's own units. */
  min: number;
  max: number;
  /** 0 = stay at the manual value, 1 = follow the mapped value completely. */
  amount: number;
  curve: Curve;
  /** Own rise and fall times in ms. Absent: both follow `smoothing`, exactly as every earlier link does. */
  attackMs?: number;
  releaseMs?: number;
};

/** The core effects, in every chain. Listed in the default processing order: geometry first, then colour, then light and texture. */
export const EFFECTS: readonly EffectDefinition[] = [
  define({ id: 'ripple', name: 'Liquid ripple', group: 'distortion', cost: 2, usesSpeed: true, intensity: 0.4, hint: 'Flowing liquid movement, with rings launched by the source assigned to Rings. Frame edges stay still.', params: [float('scale', 'Wave size', 0.4, 2.5, 1), float('rings', 'Rings', 0, 1, 0)] }),
  define({ id: 'displace', name: 'Displacement distortion', group: 'distortion', cost: 2, usesSpeed: true, intensity: 0.4, hint: 'Noise-driven displacement. Frame edges stay still.', params: [float('scale', 'Noise scale', 2, 30, 11, 0.5)] }),
  define({ id: 'wave', name: 'Wave warp', group: 'distortion', cost: 1, usesSpeed: true, intensity: 0.4, hint: 'Sine-wave bending. Frame edges stay still.', params: [float('frequency', 'Waves', 1, 30, 7, 0.5), choice('direction', 'Direction', ['horizontal', 'vertical'], 'horizontal')] }),
  define({ id: 'kaleidoscope', name: 'Kaleidoscope', group: 'distortion', cost: 1, remaps: true, usesSpeed: true, intensity: 1, hint: 'Mirrored wedges around the centre.', params: [float('segments', 'Segments', 3, 16, 6, 1), float('rotation', 'Rotation', 0, 360, 0, 1), float('spin', 'Spin', 0, 1, 0)] }),
  define({ id: 'mirror', name: 'Mirror', group: 'distortion', cost: 1, remaps: true, intensity: 1, hint: 'Reflects one half onto the other.', params: [choice('mode', 'Mode', ['left to right', 'right to left', 'top to bottom', 'bottom to top', 'four-way'], 'left to right')] }),
  define({ id: 'zoom', name: 'Zoom pulse', group: 'distortion', cost: 1, remaps: true, intensity: 0.4, hint: 'Pushes into the picture. The edges leave the frame while it is above zero.', params: [float('depth', 'Depth', 0, 0.25, 0.08, 0.005)] }),
  define({ id: 'pixelate', name: 'Pixelation', group: 'texture', cost: 1, intensity: 1, hint: 'Square pixel blocks.', params: [float('size', 'Block size', 0.003, 0.08, 0.012, 0.001)] }),
  define({ id: 'rgbsplit', name: 'RGB separation', group: 'colour', cost: 1, intensity: 0.4, hint: 'Offsets the red and blue channels.', params: [float('amount', 'Distance', 0, 1, 0.4), float('angle', 'Angle', 0, 360, 0, 1)] }),
  define({ id: 'glitch', name: 'Digital glitch', group: 'distortion', cost: 2, usesSpeed: true, intensity: 0.4, hint: 'Shifted blocks and channel breaks. With flash safety on the pattern changes fewer than 3 times a second.', params: [float('blocks', 'Blocks', 4, 40, 14, 1), float('split', 'Channel break', 0, 1, 0.4)] }),
  define({ id: 'hue', name: 'Hue shift', group: 'colour', cost: 1, usesSpeed: true, intensity: 1, hint: 'Rotates colour without changing brightness.', params: [float('angle', 'Angle', -180, 180, 60, 1), float('cycle', 'Cycle', 0, 1, 0)] }),
  define({ id: 'saturation', name: 'Saturation', group: 'colour', cost: 1, intensity: 1, hint: 'From monochrome (0) to vivid (2).', params: [float('amount', 'Amount', 0, 2, 1.4)] }),
  define({ id: 'freqcolor', name: 'Frequency colour', group: 'colour', cost: 1, intensity: 0.5, hint: 'Bass pulls toward magenta, mids toward violet, treble toward electric blue. Keeps brightness. Needs audio.', params: [] }),
  define({ id: 'duotone', name: 'Duotone', group: 'colour', cost: 1, intensity: 0.8, hint: 'Maps dark and light areas to two colours.', params: [bool('palette', 'Use the preset palette', true), color('shadow', 'Shadow colour', '#14063a'), color('highlight', 'Highlight colour', '#4ae3ff')] }),
  define({ id: 'feedback', name: 'Feedback trails', group: 'texture', cost: 3, optional: true, memory: ['output'], intensity: 0.7, hint: 'Light leaves decaying echoes.', params: [float('decay', 'Trail length', 0.5, 0.97, 0.86), float('drift', 'Zoom drift', -0.04, 0.04, 0.008, 0.001), float('twist', 'Twist', -3, 3, 0, 0.1)] }),
  define({ id: 'bloom', name: 'Bloom', group: 'light', cost: 4, optional: true, brightens: true, intensity: 0.5, hint: 'Soft glow around bright areas.', params: [float('threshold', 'Threshold', 0.2, 0.95, 0.62), float('radius', 'Radius', 0.2, 2, 1)] }),
  define({ id: 'particles', name: 'Particle field', group: 'light', cost: 3, optional: true, brightens: true, usesSpeed: true, intensity: 0.6, hint: 'A drifting field of points over the picture.', params: [float('density', 'Density', 0, 1, 0.45), float('size', 'Size', 0.3, 2.5, 1), bool('palette', 'Use the preset palette', true), color('tint', 'Colour', '#9fd8ff')] }),
  define({ id: 'scanlines', name: 'Scanlines', group: 'texture', cost: 1, usesSpeed: true, intensity: 0.4, hint: 'Fine horizontal display lines.', params: [float('lines', 'Lines', 90, 540, 270, 10), float('scroll', 'Scroll', 0, 1, 0)] }),
  define({ id: 'grain', name: 'Film grain', group: 'texture', cost: 2, optional: true, usesSpeed: true, intensity: 0.35, hint: 'Moving grain.', params: [float('size', 'Grain size', 0.5, 3, 1, 0.1)] }),
  define({ id: 'vignette', name: 'Vignette', group: 'light', cost: 1, intensity: 0.6, hint: 'Darkens toward the corners.', params: [float('radius', 'Radius', 0.3, 1.1, 0.72), float('softness', 'Softness', 0.05, 0.8, 0.4)] }),
  define({ id: 'exposure', name: 'Exposure pulse', group: 'light', cost: 1, brightens: true, intensity: 0.4, hint: 'Lifts exposure. Rises are limited to 3 a second while flash safety is on.', params: [float('stops', 'Stops', 0, 1.2, 0.5)] }),
  define({ id: 'strobe', name: 'Controlled strobe', group: 'light', cost: 1, brightens: true, needsArm: true, intensity: 0.5, hint: 'Never faster than 2.7 a second. Must be armed each session; with flash safety on the output limiter softens it, and other brightness pulses (exposure, bloom, bass glow, beat pulse) pause while it runs.', params: [float('rate', 'Flashes per second', 0.5, 2.7, 2, 0.1), float('depth', 'Depth', 0, 1, 0.5), bool('tempo', 'Follow BPM', false), choice('mode', 'Mode', ['dim', 'flash'], 'dim'), color('tint', 'Flash colour', '#b9a7ff')] }),
];

export const EFFECT_IDS: readonly string[] = EFFECTS.map((e) => e.id);
/** Effects added to a chain when wanted. A new collection is registered by listing it here and giving it shaders. */
export const COLLECTION_EFFECTS: readonly EffectDefinition[] = [...LIQUID_EFFECTS, ...CORRUPTION_EFFECTS, ...ATMOSPHERE_EFFECTS];
const ALL: EffectDefinition[] = [...EFFECTS, ...COLLECTION_EFFECTS];
/** Every effect that can run. Custom (imported) effects are added to and removed from this same list as the operator's library changes. */
export const ALL_EFFECTS: readonly EffectDefinition[] = ALL;
const BY_ID = new Map(ALL.map((e) => [e.id, e]));
export const effectById = (id: string): EffectDefinition | undefined => BY_ID.get(id);

/**
 * Adds an imported effect. Only collection 'custom' may be registered here, and never over a built-in id: an import can add an
 * effect, it can never replace or change one that ships with Signal Control.
 */
export function registerCustomEffect(definition: EffectDefinition): boolean {
  if (definition.collection !== 'custom' || definition.adapter !== 'external-glsl' || !/^x-[a-z0-9-]{3,38}$/.test(definition.id)) return false;
  const present = BY_ID.get(definition.id);
  if (present && present.collection !== 'custom') return false;
  if (present) ALL.splice(ALL.indexOf(present), 1);
  ALL.push(definition); BY_ID.set(definition.id, definition);
  return true;
}
export function unregisterCustomEffect(id: string): void {
  const present = BY_ID.get(id);
  if (!present || present.collection !== 'custom') return;
  ALL.splice(ALL.indexOf(present), 1); BY_ID.delete(id);
}

/** Everything the registry knows about an effect, in one standard shape, for browsers and checks. */
export type EffectRecord = {
  id: string; version: number; name: string; description: string; collection: Collection; collectionLabel: string; category: string;
  /** What the renderer runs, and what a browser may use as this effect's preview picture. */
  shader: string; preview: string;
  params: readonly ParamDef[]; performance: PerformanceClass; cost: number;
  /** Any numeric control can follow audio; beat-reactive effects can also be launched on the beat. */
  audioReactive: boolean; beatReactive: boolean;
  requires: readonly Memory[];
  safety: { brightens: boolean; needsArm: boolean; reframes: boolean; maxInstances: number; pausedUnderLoad: boolean };
};

export function describeEffect(d: EffectDefinition): EffectRecord {
  return {
    id: d.id, version: d.version, name: d.name, description: d.hint, collection: d.collection, collectionLabel: COLLECTION_LABELS[d.collection], category: d.group,
    shader: d.id, preview: d.id, params: d.params, performance: performanceClass(d), cost: d.cost,
    audioReactive: true, beatReactive: true, requires: d.memory ?? [],
    safety: { brightens: Boolean(d.brightens), needsArm: Boolean(d.needsArm), reframes: Boolean(d.remaps), maxInstances: instanceLimit(d), pausedUnderLoad: Boolean(d.optional) },
  };
}

export type Range = { min: number; max: number };
/** The range of anything audio may drive: the three standard controls, or a numeric parameter of the effect. */
export function targetRange(definition: EffectDefinition, target: string): Range | null {
  if (target === 'intensity' || target === 'mix') return { min: 0, max: 1 };
  if (target === 'speed') return definition.usesSpeed ? { min: 0, max: 3 } : null;
  const p = definition.params.find((x) => x.id === target);
  return p && p.type === 'float' ? { min: p.min, max: p.max } : null;
}

export function modTargets(definition: EffectDefinition): { id: string; label: string }[] {
  return [
    { id: 'intensity', label: 'Intensity' }, { id: 'mix', label: 'Wet/dry mix' },
    ...(definition.usesSpeed ? [{ id: 'speed', label: 'Speed' }] : []),
    ...definition.params.filter((p) => p.type === 'float').map((p) => ({ id: p.id, label: p.label })),
  ];
}
