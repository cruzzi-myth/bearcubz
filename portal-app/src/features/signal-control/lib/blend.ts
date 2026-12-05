// The blend modes an effect can use to combine its result with the picture beneath it. Pure — unit-tested, and the
// reference the shader is checked against pixel by pixel. Formulas follow the W3C compositing definitions ('add' is the
// usual clamped sum). The order of this list is the number the shader is given: append only.
export const BLEND_MODES = ['normal', 'add', 'screen', 'multiply', 'overlay', 'soft-light', 'hard-light', 'difference', 'exclusion', 'lighten', 'darken'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

export const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Normal', add: 'Add', screen: 'Screen', multiply: 'Multiply', overlay: 'Overlay', 'soft-light': 'Soft light', 'hard-light': 'Hard light', difference: 'Difference', exclusion: 'Exclusion', lighten: 'Lighten', darken: 'Darken',
};

export const blendIndex = (mode: BlendMode | undefined): number => Math.max(0, BLEND_MODES.indexOf(mode ?? 'normal'));
export const isBlendMode = (v: unknown): v is BlendMode => typeof v === 'string' && (BLEND_MODES as readonly string[]).includes(v);

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const multiply = (b: number, s: number) => b * s;
const screen = (b: number, s: number) => b + s - b * s;
const hardLight = (b: number, s: number) => (s <= 0.5 ? multiply(b, 2 * s) : screen(b, 2 * s - 1));

/** One colour channel, 0..1: `base` is the picture beneath, `layer` is what the effect drew. */
export function blendChannel(mode: BlendMode, base: number, layer: number): number {
  switch (mode) {
    case 'add': return clamp(base + layer);
    case 'screen': return screen(base, layer);
    case 'multiply': return multiply(base, layer);
    case 'overlay': return hardLight(layer, base);
    case 'soft-light': {
      if (layer <= 0.5) return base - (1 - 2 * layer) * base * (1 - base);
      const d = base <= 0.25 ? ((16 * base - 12) * base + 4) * base : Math.sqrt(base);
      return base + (2 * layer - 1) * (d - base);
    }
    case 'hard-light': return hardLight(base, layer);
    case 'difference': return Math.abs(base - layer);
    case 'exclusion': return base + layer - 2 * base * layer;
    case 'lighten': return Math.max(base, layer);
    case 'darken': return Math.min(base, layer);
    default: return layer;
  }
}

/** Declared once here so that the shader and the reference above stay side by side. Needs `uniform int uBlend;`. */
export const BLEND_GLSL = `
vec3 blendRgb(vec3 b, vec3 s, int mode) {
  if (mode == 1) return min(b + s, vec3(1.0));
  if (mode == 2) return b + s - b * s;
  if (mode == 3) return b * s;
  if (mode == 4) return mix(s * 2.0 * b, s + (2.0 * b - 1.0) - s * (2.0 * b - 1.0), step(vec3(0.5000001), b));
  if (mode == 5) {
    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(vec3(0.2500001), b));
    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(vec3(0.5000001), s));
  }
  if (mode == 6) return mix(b * 2.0 * s, b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0), step(vec3(0.5000001), s));
  if (mode == 7) return abs(b - s);
  if (mode == 8) return b + s - 2.0 * b * s;
  if (mode == 9) return max(b, s);
  if (mode == 10) return min(b, s);
  return s;
}
`;
