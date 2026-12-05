// Atmosphere Studio logic that needs no browser: which filters a search shows, safe randomization, and reusable
// configurations (their exact shape, and what a file from outside may and may not set). Pure; unit-tested.
import { scopedName } from '../lib/accountScope.ts';
import { ATMOSPHERE_CATEGORIES, categoryOf } from './collections/atmosphere.ts';
import { ALL_EFFECTS, effectById, type EffectDefinition, type ParamDef } from './registry.ts';
import { addEffect, keyOf, patchEffect, removeEffect, type FxRack, type ParamValue } from './rack.ts';

export { ATMOSPHERE_CATEGORIES, categoryOf };
export const ATMOSPHERE_FILTERS: readonly EffectDefinition[] = ALL_EFFECTS.filter((e) => e.collection === 'atmosphere');
export const CONFIG_KIND = 'signal-control.atmosphere-config';
export const MAX_CONFIGS = 60;
export const MAX_CONFIG_NAME = 60;
export const MAX_CONFIG_FILE_BYTES = 200_000;

/** What a saved configuration holds: the filter, its version and every control. Never code. */
export type AtmosphereConfig = {
  id: string;
  version: number;
  intensity: number;
  mix: number;
  speed: number;
  params: Record<string, ParamValue>;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const HEX = /^#[0-9a-fA-F]{6}$/;

/** One control's value, forced inside what the control allows (or its starting value when it is not usable). */
export function cleanParam(def: ParamDef, raw: unknown): ParamValue {
  if (def.type === 'float') {
    const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : def.default;
    const snapped = def.step >= 1 ? Math.round(n) : n;
    return clamp(snapped, def.min, def.max);
  }
  if (def.type === 'choice') return typeof raw === 'string' && def.options.includes(raw) ? raw : def.default;
  if (def.type === 'color') return typeof raw === 'string' && HEX.test(raw) ? raw.toLowerCase() : def.default;
  return typeof raw === 'boolean' ? raw : def.default;
}

/** The starting configuration of a filter. */
export function startingConfig(id: string): AtmosphereConfig | null {
  const d = effectById(id);
  if (!d || d.collection !== 'atmosphere') return null;
  return { id, version: d.version, intensity: d.intensity, mix: 1, speed: 1, params: Object.fromEntries(d.params.map((p) => [p.id, p.default])) };
}

/** A configuration from storage or a file: only known filters, only their own controls, every value in range. */
export function sanitizeConfig(raw: unknown): AtmosphereConfig | null {
  const r = raw as Partial<AtmosphereConfig> | null;
  if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
  const base = startingConfig(r.id);
  if (!base) return null;
  const d = effectById(r.id)!;
  const given = (r.params && typeof r.params === 'object' ? r.params : {}) as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback);
  return {
    id: r.id,
    version: d.version,
    intensity: num(r.intensity, 0, 1, base.intensity),
    mix: num(r.mix, 0, 1, 1),
    speed: num(r.speed, 0, 3, 1),
    params: Object.fromEntries(d.params.map((p) => [p.id, cleanParam(p, given[p.id])])),
  };
}

/**
 * New values for a filter's controls, drawn from the middle of each range (15% to 85%) so that a random look is never at
 * an extreme. `random` returns 0..1 (injected so a test can fix it). Colours and the colour ramp keep their meaning:
 * a choice may change, a colour is left as it is.
 */
export function randomParams(id: string, random: () => number = Math.random): Record<string, ParamValue> | null {
  const d = effectById(id);
  if (!d || d.collection !== 'atmosphere') return null;
  const out: Record<string, ParamValue> = {};
  for (const p of d.params) {
    if (p.type === 'float') {
      const v = p.min + (p.max - p.min) * (0.15 + 0.7 * random());
      out[p.id] = cleanParam(p, p.step >= 1 ? Math.round(v) : Math.round(v * 100) / 100);
    } else if (p.type === 'choice') out[p.id] = p.options[Math.min(p.options.length - 1, Math.floor(random() * p.options.length))];
    else out[p.id] = p.default;
  }
  return out;
}

export type StudioQuery = { text: string; category: string; favoritesOnly: boolean; favorites: ReadonlySet<string> };
/** The filters a search, category and favourites switch leave on show, in the studio's own order. */
export function visibleFilters(q: StudioQuery): EffectDefinition[] {
  const text = q.text.trim().toLowerCase();
  return ATMOSPHERE_FILTERS.filter((d) => {
    if (q.category !== 'all' && categoryOf(d.id) !== q.category) return false;
    if (q.favoritesOnly && !q.favorites.has(d.id)) return false;
    if (!text) return true;
    return [d.name, categoryOf(d.id) ?? '', d.hint].some((s) => s.toLowerCase().includes(text));
  });
}
/** Only categories that hold at least one filter are offered. */
export const usedCategories = (): string[] => ATMOSPHERE_CATEGORIES.filter((c) => ATMOSPHERE_FILTERS.some((d) => categoryOf(d.id) === c));

// ------------------------------------------------------------------ files and storage
export const serializeConfig = (name: string, config: AtmosphereConfig): string => JSON.stringify({ kind: CONFIG_KIND, schema: 1, name: name.slice(0, MAX_CONFIG_NAME), config });

export function parseConfigFile(text: string): { ok: true; name: string; config: AtmosphereConfig } | { ok: false; error: string } {
  if (text.length > MAX_CONFIG_FILE_BYTES) return { ok: false, error: 'That file is too large to be a saved Atmosphere configuration.' };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'That file is not a saved Atmosphere configuration (it is not valid JSON).' }; }
  const r = raw as { kind?: unknown; name?: unknown; config?: unknown } | null;
  if (!r || r.kind !== CONFIG_KIND) return { ok: false, error: 'That file is not a saved Atmosphere configuration.' };
  const config = sanitizeConfig(r.config);
  if (!config) return { ok: false, error: 'That configuration names a filter this build does not have.' };
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, MAX_CONFIG_NAME) : 'Imported configuration';
  return { ok: true, name, config };
}

const CONFIGS_KEY = 'sc5.atmos-configs';
const FAVORITES_KEY = 'sc5.atmos-favorites';
const read = <T>(key: string): T | null => { try { return JSON.parse(window.localStorage.getItem(scopedName(key)) ?? 'null') as T | null; } catch { return null; } };
const write = (key: string, value: unknown): boolean => { try { window.localStorage.setItem(scopedName(key), JSON.stringify(value)); return true; } catch { return false; } };

export function loadConfigs(): Record<string, AtmosphereConfig> {
  const raw = read<Record<string, unknown>>(CONFIGS_KEY);
  const out: Record<string, AtmosphereConfig> = {};
  if (raw && typeof raw === 'object') for (const [name, value] of Object.entries(raw).slice(0, MAX_CONFIGS)) { const c = sanitizeConfig(value); if (c && name !== '__proto__') out[name.slice(0, MAX_CONFIG_NAME)] = c; }
  return out;
}
export const saveConfigs = (configs: Record<string, AtmosphereConfig>): boolean => write(CONFIGS_KEY, configs);

export function loadFavorites(): Set<string> {
  const raw = read<unknown>(FAVORITES_KEY);
  return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && ATMOSPHERE_FILTERS.some((d) => d.id === id)) : []);
}
export const saveFavorites = (favorites: ReadonlySet<string>): boolean => write(FAVORITES_KEY, [...favorites]);

// ---------------------------------------------------------------- the shared atmosphere application service (pure part)
// The operator's Atmosphere Studio and the Intelligent Visual Director both put an atmosphere on the picture through THESE functions,
// never by driving the interface. A configuration is applied to the FX Rack (which both windows already draw from), so the workstation
// and the projector always agree.

/** The keys of the atmosphere filters currently in the rack (each filter, and each extra copy of it). */
export const atmosphereKeys = (rack: FxRack): string[] => rack.effects.filter((e) => effectById(e.id)?.collection === 'atmosphere').map((e) => keyOf(e));

/** Whether the filter a configuration names exists in this version (a configuration from elsewhere may name one that does not). */
export const atmosphereAvailable = (config: AtmosphereConfig): boolean => ATMOSPHERE_FILTERS.some((d) => d.id === config.id);

/** The rack with one configuration applied: the filter is updated if it is already in the chain, added if not. Nothing else changes. */
export function applyConfigToRack(rack: FxRack, config: AtmosphereConfig, intensity: number = config.intensity): FxRack {
  const there = rack.effects.find((e) => e.id === config.id && !e.uid);
  const patch = { intensity, mix: config.mix, speed: config.speed, params: config.params };
  return there ? patchEffect(rack, keyOf(there), patch) : addEffect(rack, config.id, patch).rack;
}

/**
 * The racks to show, in order, to change smoothly from `from` to a configuration over `steps` steps: the new filter's strength rises
 * to its saved value, and, when `exclusive`, every OTHER atmosphere filter's strength falls to zero and it is taken out on the last
 * step. The first rack is the first step, the last is the finished change. Pure.
 */
export function transitionRacks(from: FxRack, config: AtmosphereConfig, steps: number, exclusive: boolean): FxRack[] {
  const n = Math.max(1, Math.round(steps));
  const startIntensity = from.effects.find((e) => e.id === config.id && !e.uid)?.intensity ?? 0;
  const others = exclusive ? atmosphereKeys(from).filter((k) => k !== config.id) : [];
  const startOthers = new Map(others.map((k) => [k, from.effects.find((e) => keyOf(e) === k)?.intensity ?? 0]));
  const out: FxRack[] = [];
  for (let i = 1; i <= n; i += 1) {
    const f = i / n;
    let rack = applyConfigToRack(from, config, startIntensity + (config.intensity - startIntensity) * f);
    for (const k of others) rack = f >= 1 ? removeEffect(rack, k) : patchEffect(rack, k, { intensity: (startOthers.get(k) ?? 0) * (1 - f) });
    out.push(rack);
  }
  return out;
}
