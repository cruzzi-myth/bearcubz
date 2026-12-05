// What each effect costs the graphics processor, MEASURED (tests/signal-control/fx-harness/collections.mjs, "cost at
// 1920×1080"): the median time of one frame with the effect alone on a held 1080p picture, minus the same frame with no
// effect (the base pass alone, 1.0 ms). Measured on a Mac mini M4 (Chrome, Metal); another graphics processor will
// differ, so the app shows these as estimates for that kind of machine and says so. The reaction to a slow machine is
// not these numbers but the performance budget, which measures the real frame times while the show runs.
import type { FxRack } from './rack.ts';

/** Marginal milliseconds per frame at 1920×1080. */
export const MEASURED_MS: Readonly<Record<string, number>> = {
  ripple: 0.1, displace: 0.4, wave: 0.2, kaleidoscope: 0.3, mirror: 0.3, zoom: 0.1, pixelate: 0.2, rgbsplit: 0.2, glitch: 0.3, hue: 0.3,
  saturation: 0.3, freqcolor: 0.4, duotone: 0.3, feedback: 0.5, bloom: 0.6, particles: 1.2, scanlines: 0.3, grain: 0.3, vignette: 0.3, exposure: 0.3, strobe: 0.3,
  'lq-refraction': 2.1, 'lq-flow': 5.5, 'lq-tension': 1.9, 'lq-chrome': 2.9, 'lq-turbulence': 1.6, 'lq-underwater': 1.9, 'lq-morph': 1.4, 'lq-viscous': 0.6, 'lq-feedback': 3.1, 'lq-audiofluid': 0.5,
  'at-liquid': 0.2, 'at-chrome': 0.4, 'at-acid': 0.5, 'at-underwater': 0.3, 'at-overloaded': 0.2, 'at-possession': 1.0, 'at-neotokyo': 0.5, 'at-darkfantasy': 0.7, 'at-thermal': 0.4, 'at-prism': 0.6, 'at-blackhole': 0.3, 'at-mythraxian': 0.9,
  'cr-interference': 2.3, 'cr-industrial': 0.7, 'cr-chromatic': 1.3, 'cr-fragment': 1.9, 'cr-temporal': 0.6, 'cr-possession': 0.8, 'cr-datamosh': 1.5, 'cr-tearing': 1.0, 'cr-glitchfb': 0.7, 'cr-overload': 0.8,
};
export const BASE_MS = 1;
/** Used for an effect with no measurement yet (a collection still to come): assumed heavy until measured. */
export const UNMEASURED_MS = 3;

export type CostClass = 'light' | 'moderate' | 'heavy';
export const costOf = (id: string): number => MEASURED_MS[id] ?? UNMEASURED_MS;
export const costClass = (ms: number): CostClass => (ms < 1 ? 'light' : ms < 2.5 ? 'moderate' : 'heavy');

export type ChainCost = { ms: number; enabled: number; level: 'ok' | 'caution' | 'high'; heaviest: { id: string; ms: number } | null };

/**
 * The estimated frame time of the active chain: effects add up (each is its own pass). `frameMs` is the frame the
 * operator aims for (33 ms at 30 fps). Above half of it the chain is a caution, above three quarters a high warning.
 */
export function chainCost(rack: FxRack, frameMs: number): ChainCost {
  let ms = BASE_MS; let enabled = 0; let heaviest: ChainCost['heaviest'] = null;
  for (const e of rack.effects) {
    if (!e.enabled) continue;
    enabled += 1;
    const c = costOf(e.id);
    ms += c;
    if (!heaviest || c > heaviest.ms) heaviest = { id: e.id, ms: c };
  }
  const share = ms / frameMs;
  return { ms: Math.round(ms * 10) / 10, enabled, level: enabled === 0 ? 'ok' : share > 0.75 ? 'high' : share > 0.5 ? 'caution' : 'ok', heaviest };
}
