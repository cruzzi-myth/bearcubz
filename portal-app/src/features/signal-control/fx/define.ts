// What an effect declares about itself. Pure data and types: the registry and the effect collections build on this.

export type AdapterKind = 'builtin-glsl' | 'external-glsl';
export type EffectGroup = 'colour' | 'distortion' | 'texture' | 'light';
/** Where an effect comes from. 'core' effects are in every chain; the others are added to a chain when wanted. 'custom' effects are imported by the operator (single-pass GLSL or ISF), checked off-air first. */
export const COLLECTIONS = ['core', 'liquid', 'corruption', 'atmosphere', 'custom'] as const;
export type Collection = (typeof COLLECTIONS)[number];
export const COLLECTION_LABELS: Record<Collection, string> = { core: 'Core', liquid: 'Liquid Dynamics', corruption: 'Signal Corruption', atmosphere: 'Atmosphere Studio', custom: 'Custom Effects' };

export type ParamDef =
  | { id: string; label: string; type: 'float'; min: number; max: number; step: number; default: number }
  | { id: string; label: string; type: 'choice'; options: readonly string[]; default: string }
  | { id: string; label: string; type: 'color'; default: string }
  | { id: string; label: string; type: 'bool'; default: boolean };

/**
 * Pictures an effect may keep between frames, each instance its own: 'output' is what it drew last frame, 'input' is
 * what it was given last frame. 'motion' asks for a coarse estimate of how the picture is moving (needs 'input'), and
 * 'surface' for a small water simulation of its own. 'relief' asks for a small, properly blurred brightness copy of
 * what it is given (the picture's large shapes); it is remade every frame.
 */
export type Memory = 'output' | 'input' | 'motion' | 'surface' | 'relief' | 'ring';
/** A ring keeps this many earlier frames, at half size. The effect's own `span` setting says how many video frames apart. */
export const RING_FRAMES = 8;

export type EffectDefinition = {
  id: string;
  version: number;
  adapter: AdapterKind;
  name: string;
  collection: Collection;
  group: EffectGroup;
  /** Relative GPU weight, 1 (trivial) to 5 (heavy). */
  cost: number;
  /** Optional effects are the first to be paused when the performance budget is missed. */
  optional?: boolean;
  /** Moves or re-frames the whole picture, including its edges, while active. */
  remaps?: boolean;
  /** Can raise brightness, so it shares the flash limiter. */
  brightens?: boolean;
  /** Overrides the default instance limit. A custom effect is allowed a few copies: whatever it draws still passes the final luminance limiter. */
  maxCopies?: number;
  usesSpeed?: boolean;
  /** Must be armed in this session before it runs, even if a saved configuration enables it. */
  needsArm?: boolean;
  memory?: readonly Memory[];
  intensity: number;
  params: readonly ParamDef[];
  hint: string;
};

export const float = (id: string, label: string, min: number, max: number, value: number, step = 0.01): ParamDef => ({ id, label, type: 'float', min, max, step, default: value });
export const choice = (id: string, label: string, options: readonly string[], value: string): ParamDef => ({ id, label, type: 'choice', options, default: value });
export const color = (id: string, label: string, value: string): ParamDef => ({ id, label, type: 'color', default: value });
export const bool = (id: string, label: string, value: boolean): ParamDef => ({ id, label, type: 'bool', default: value });
export const define = (d: Omit<EffectDefinition, 'version' | 'adapter' | 'collection'> & { version?: number; collection?: Collection }): EffectDefinition => ({ version: 1, adapter: 'builtin-glsl', collection: 'core', ...d });

export const MAX_COPIES = 4;
/**
 * How many instances of an effect one chain may hold. Effects that raise brightness, or that must be armed, are held to
 * one: the flash governor judges the strongest source, and two copies taking turns could pulse faster than it can see.
 */
export const instanceLimit = (d: EffectDefinition): number => d.maxCopies ?? (d.brightens || d.needsArm ? 1 : MAX_COPIES);

export type PerformanceClass = 'light' | 'medium' | 'heavy';
export const performanceClass = (d: EffectDefinition): PerformanceClass => (d.cost <= 1 ? 'light' : d.cost === 2 ? 'medium' : 'heavy');
