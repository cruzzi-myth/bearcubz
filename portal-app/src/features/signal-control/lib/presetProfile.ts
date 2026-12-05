// Everything a preset may own — transition, reactive settings, effect chain (with its audio assignments), overlays,
// palette, default intensity and branding — layered over the operator's global settings. Stored apart from the video.
// Pure — unit-tested in tests/security/signalControlEngine.test.mjs. Imports here must stay type-only.
import type { ReactiveSettings, Routing } from './analysis.ts';
import type { LayerConfig } from './layers.ts';
import type { TransitionType } from './sequence.ts';
import type { Branding, OverlayItem } from './graphics.ts';
import type { FxRack } from '../fx/rack.ts';

export type ReactiveStyle = NonNullable<LayerConfig['reactiveStyle']>;

export type PresetTransition = { type: TransitionType; durationSec: number };

/** The part of the reactive set-up a preset may own. Flash safety is deliberately NOT per preset. */
export type PresetReactive = { sensitivity: number; smoothing: number; intensity: number; routing: Routing; style: ReactiveStyle };

export type PresetProfile = {
  transition?: PresetTransition;
  reactive?: PresetReactive;
  fx?: FxRack;
  overlays?: OverlayItem[];
  /** The name of the saved overlay configuration those overlays were copied from, if they were. */
  overlaySet?: string;
  palette?: string[];
  /** Compositor intensity this preset starts at. */
  intensity?: number;
  branding?: Branding;
};
/** The parts a preset can own, each switched on independently. */
export type OwnedPart = 'reactive' | 'fx' | 'overlays' | 'palette' | 'intensity' | 'branding';

export type GlobalReactive = PresetReactive;

const num = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);

export function normalizeTransition(raw: unknown): PresetTransition | undefined {
  const t = raw as Partial<PresetTransition> | null | undefined;
  if (!t || (t.type !== 'crossfade' && t.type !== 'cut' && t.type !== 'dip')) return undefined;
  return { type: t.type, durationSec: Math.round(num(t.durationSec, 0, 20, 4) * 10) / 10 };
}

/** `routing` is validated by the caller-supplied normaliser so this file stays free of runtime imports. */
export function normalizePresetReactive(raw: unknown, base: GlobalReactive, normalizeRouting: (r: unknown) => Routing): PresetReactive | undefined {
  const r = raw as Partial<PresetReactive> | null | undefined;
  if (!r || typeof r !== 'object') return undefined;
  const styles: ReactiveStyle[] = ['spectrum', 'waveform', 'ring', 'particles'];
  return {
    sensitivity: num(r.sensitivity, 0.25, 4, base.sensitivity),
    smoothing: num(r.smoothing, 0, 0.95, base.smoothing),
    intensity: num(r.intensity, 0, 1, base.intensity),
    routing: r.routing ? normalizeRouting(r.routing) : base.routing,
    style: styles.includes(r.style as ReactiveStyle) ? (r.style as ReactiveStyle) : base.style,
  };
}

/** What should actually drive the picture while this preset is live. */
export function effectiveReactive(global: GlobalReactive, profile: PresetProfile | undefined, flashSafety: boolean): { reactive: ReactiveSettings; routing: Routing; style: ReactiveStyle; own: boolean } {
  const source = profile?.reactive ?? global;
  return { reactive: { sensitivity: source.sensitivity, smoothing: source.smoothing, intensity: source.intensity, flashSafety }, routing: source.routing, style: source.style, own: Boolean(profile?.reactive) };
}

export function effectiveTransition(profile: PresetProfile | undefined, globalSec: number): PresetTransition {
  return profile?.transition ?? { type: 'crossfade', durationSec: globalSec };
}
