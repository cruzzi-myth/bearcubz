// The FX rack: an ordered chain of registry effects with their settings and audio assignments.
// Everything read from storage or a file is rebuilt value by value; nothing is trusted. Pure.
//
// Every core effect is in every chain exactly once (its "primary"), as it always has been. A chain may also hold
// further copies of an effect, and effects from the collections; those can be removed again. Fields added after the
// first format (uid, blend, trigger, master) are left out when they hold their default, so a chain that uses none of
// them is stored byte for byte as before. An older build reading a newer chain keeps the first copy of each core
// effect and ignores the rest.
import { CURVES, EFFECTS, FX_SOURCES, effectById, instanceLimit, targetRange, type EffectDefinition, type ModAssignment } from './registry.ts';
import { isBlendMode, type BlendMode } from '../lib/blend.ts';
import { normalizeTrigger, type TriggerSettings } from '../lib/envelope.ts';

export type ParamValue = number | string | boolean;
export type EffectState = {
  id: string;
  v: number;
  enabled: boolean;
  intensity: number;
  speed: number;
  mix: number;
  params: Record<string, ParamValue>;
  mods: ModAssignment[];
  /** Set only on additional copies ("ripple~2"). Use keyOf() to name an instance. */
  uid?: string;
  /** How the result is combined with the picture beneath it; absent means normal. */
  blend?: BlendMode;
  /** How the effect is brought on and off; absent means an instant switch. */
  trigger?: TriggerSettings;
};
/** Order of `effects` is processing order. Global bypass, held buttons and strobe arming are live and never saved. */
export type FxRack = { schema: 1; effects: EffectState[]; /** Scales every effect's strength; absent means 1. */ master?: number };

/** What names one instance in a chain: the effect's id for its primary, or the copy's own id. */
export const keyOf = (e: Pick<EffectState, 'id' | 'uid'>): string => e.uid ?? e.id;
const COPY_KEY = /^([a-z0-9-]+)~([2-9])$/;

export const RACK_FILE_KIND = 'signal-control.fx-rack';
export const MAX_MODS_PER_EFFECT = 6;
export const MAX_RACK_FILE_BYTES = 200_000;
export const MAX_CHAIN_LENGTH = 48;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const num = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback);
const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

export function effectDefaults(definition: EffectDefinition): EffectState {
  const params: Record<string, ParamValue> = {};
  for (const p of definition.params) params[p.id] = p.default;
  return { id: definition.id, v: definition.version, enabled: false, intensity: definition.intensity, speed: 1, mix: 1, params, mods: [] };
}

export const assignment = (target: string, source: ModAssignment['source'], min: number, max: number, patch: Partial<ModAssignment> = {}): ModAssignment =>
  ({ target, source, sensitivity: 1, smoothing: 0.35, min, max, amount: 1, curve: 'linear', ...patch });

/** The starting chain. Its three enabled effects sit at zero until audio arrives, so the original picture is untouched. */
export function defaultRack(): FxRack {
  const effects = EFFECTS.map(effectDefaults);
  const set = (id: string, patch: Partial<EffectState>) => Object.assign(effects.find((e) => e.id === id)!, patch);
  set('ripple', { enabled: true, intensity: 0, mods: [assignment('intensity', 'bass', 0, 0.75, { smoothing: 0.2 }), assignment('rings', 'beat', 0, 0.6, { smoothing: 0 })] });
  set('freqcolor', { enabled: true, intensity: 0, mods: [assignment('intensity', 'level', 0, 0.75)] });
  set('exposure', { enabled: true, intensity: 0, mods: [assignment('intensity', 'bass', 0, 0.4, { curve: 'ease-in' })] });
  return { schema: 1, effects };
}

function normalizeMod(definition: EffectDefinition, raw: unknown): ModAssignment | null {
  const m = raw as Partial<ModAssignment> | null;
  if (!m || typeof m !== 'object' || typeof m.target !== 'string') return null;
  const range = targetRange(definition, m.target);
  if (!range || !(FX_SOURCES as readonly string[]).includes(m.source as string)) return null;
  return {
    target: m.target,
    source: m.source as ModAssignment['source'],
    sensitivity: num(m.sensitivity, 0.25, 4, 1),
    smoothing: num(m.smoothing, 0, 0.95, 0.35),
    min: num(m.min, range.min, range.max, range.min),
    max: num(m.max, range.min, range.max, range.max),
    amount: num(m.amount, 0, 1, 1),
    curve: (CURVES as readonly string[]).includes(m.curve as string) ? (m.curve as ModAssignment['curve']) : 'linear',
    ...(typeof m.attackMs === 'number' && Number.isFinite(m.attackMs) ? { attackMs: num(m.attackMs, 0, 5000, 0) } : {}),
    ...(typeof m.releaseMs === 'number' && Number.isFinite(m.releaseMs) ? { releaseMs: num(m.releaseMs, 0, 10_000, 0) } : {}),
  };
}

function normalizeEffect(definition: EffectDefinition, raw: Partial<EffectState>, warnings: string[]): EffectState {
  const base = effectDefaults(definition);
  if (typeof raw.v === 'number' && raw.v > definition.version) {
    warnings.push(`${definition.name} was saved by a newer version (v${raw.v}); it has been switched off.`);
    return base;
  }
  const rawParams = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>;
  for (const p of definition.params) {
    const v = Object.hasOwn(rawParams, p.id) ? rawParams[p.id] : undefined;
    if (p.type === 'float') base.params[p.id] = num(v, p.min, p.max, p.default);
    else if (p.type === 'choice') base.params[p.id] = typeof v === 'string' && p.options.includes(v) ? v : p.default;
    else if (p.type === 'color') base.params[p.id] = isColor(v) ? v.toLowerCase() : p.default;
    else base.params[p.id] = typeof v === 'boolean' ? v : p.default;
  }
  const seen = new Set<string>();
  const mods: ModAssignment[] = [];
  for (const entry of Array.isArray(raw.mods) ? raw.mods.slice(0, 32) : []) {
    const mod = normalizeMod(definition, entry);
    if (mod && !seen.has(mod.target) && mods.length < MAX_MODS_PER_EFFECT) { seen.add(mod.target); mods.push(mod); }
  }
  const trigger = normalizeTrigger(raw.trigger);
  return {
    ...base,
    enabled: raw.enabled === true,
    intensity: num(raw.intensity, 0, 1, base.intensity),
    speed: num(raw.speed, 0, 3, 1),
    mix: num(raw.mix, 0, 1, 1),
    mods,
    ...(isBlendMode(raw.blend) && raw.blend !== 'normal' ? { blend: raw.blend } : {}),
    ...(trigger ? { trigger } : {}),
  };
}

/**
 * Rebuilds a complete, safe rack: the saved order first, every core effect's primary exactly once, then whatever copies
 * and collection effects are listed, within each effect's limit. Unknown effects are dropped.
 */
export function normalizeRack(raw: unknown): { rack: FxRack; warnings: string[] } {
  const list = (raw as { effects?: unknown } | null)?.effects;
  if (!Array.isArray(list)) return { rack: defaultRack(), warnings: [] };
  const warnings: string[] = [];
  const effects: EffectState[] = [];
  const used = new Set<string>();
  const count = new Map<string, number>();
  let unknown = 0;
  let extra = 0;
  for (const entry of list.slice(0, 100)) {
    const e = entry as Partial<EffectState> | null;
    const definition = typeof e?.id === 'string' ? effectById(e.id) : undefined;
    if (!definition) { unknown += 1; continue; }
    const copy = typeof e!.uid === 'string' ? COPY_KEY.exec(e!.uid) : null;
    const uid = copy && copy[1] === definition.id ? e!.uid : undefined;
    const key = uid ?? definition.id;
    if (used.has(key)) continue;
    const have = count.get(definition.id) ?? 0;
    if (have >= instanceLimit(definition)) { extra += 1; continue; }
    used.add(key);
    count.set(definition.id, have + 1);
    effects.push({ ...normalizeEffect(definition, e!, warnings), ...(uid ? { uid } : {}) });
  }
  if (unknown) warnings.push(`${unknown} unknown effect${unknown === 1 ? ' was' : 's were'} ignored.`);
  if (extra) warnings.push(`${extra} copy${extra === 1 ? '' : 'ies'} beyond an effect’s limit ${extra === 1 ? 'was' : 'were'} ignored.`);
  // Core effects the file does not mention (for example, added since it was saved) are appended switched off.
  for (const definition of EFFECTS) if (!used.has(definition.id)) effects.push(effectDefaults(definition));
  const master = (raw as { master?: unknown }).master;
  const level = num(master, 0, 1, 1);
  return { rack: { schema: 1, effects: effects.slice(0, MAX_CHAIN_LENGTH), ...(level < 1 ? { master: level } : {}) }, warnings };
}

export const serializeRack = (rack: FxRack, name: string): string => JSON.stringify({ kind: RACK_FILE_KIND, schema: 1, name: name.slice(0, 60), effects: rack.effects, ...(rack.master !== undefined ? { master: rack.master } : {}) }, null, 2);

export function parseRackFile(text: string): { ok: true; rack: FxRack; name: string; warnings: string[] } | { ok: false; error: string } {
  if (text.length > MAX_RACK_FILE_BYTES) return { ok: false, error: 'That file is too large to be an FX configuration.' };
  let data: { kind?: unknown; schema?: unknown; name?: unknown; effects?: unknown };
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  if (data?.kind !== RACK_FILE_KIND || !Array.isArray(data.effects)) return { ok: false, error: 'That file is not a Signal Control FX configuration.' };
  if (data.schema !== 1) return { ok: false, error: `FX configuration format ${String(data.schema)} is not supported.` };
  const { rack, warnings } = normalizeRack(data);
  return { ok: true, rack, name: typeof data.name === 'string' ? data.name.slice(0, 60) : 'Imported', warnings };
}

// ------------------------------------------------------------------ named chains: names, bundles
export const BUNDLE_FILE_KIND = 'signal-control.fx-bundle';
export const MAX_BUNDLE_FILE_BYTES = 4_000_000;
export const MAX_CHAIN_NAME = 60;

/** `wanted` if it is free, otherwise "wanted 2", "wanted 3", … Never reuses a name, never exceeds the length limit. */
export function uniqueName(wanted: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const clean = wanted.trim().slice(0, MAX_CHAIN_NAME) || 'Chain';
  if (!used.has(clean)) return clean;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` ${n}`;
    const candidate = `${clean.slice(0, MAX_CHAIN_NAME - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${clean.slice(0, MAX_CHAIN_NAME - 4)} ${Date.now() % 1000}`;
}

/** Every saved chain in one file, for backup or moving to another machine. */
export const serializeBundle = (chains: Record<string, FxRack>): string =>
  `${JSON.stringify({ kind: BUNDLE_FILE_KIND, schema: 1, chains: Object.fromEntries(Object.entries(chains).map(([name, rack]) => [name, { effects: rack.effects, ...(rack.master !== undefined ? { master: rack.master } : {}) }])) }, null, 2)}\n`;

export function parseBundleFile(text: string): { ok: true; chains: Record<string, FxRack>; warnings: string[] } | { ok: false; error: string } {
  if (text.length > MAX_BUNDLE_FILE_BYTES) return { ok: false, error: 'That file is too large to be a bundle of FX chains.' };
  let data: { kind?: unknown; schema?: unknown; chains?: unknown };
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  if (data?.kind !== BUNDLE_FILE_KIND || !data.chains || typeof data.chains !== 'object' || Array.isArray(data.chains)) return { ok: false, error: 'That file is not a bundle of Signal Control FX chains.' };
  if (data.schema !== 1) return { ok: false, error: `FX bundle format ${String(data.schema)} is not supported.` };
  const chains: Record<string, FxRack> = {};
  const warnings: string[] = [];
  for (const [name, raw] of Object.entries(data.chains as Record<string, unknown>).slice(0, 200)) {
    const clean = name.trim().slice(0, MAX_CHAIN_NAME);
    if (!clean || clean === '__proto__' || Object.hasOwn(chains, clean)) continue;
    const out = normalizeRack(raw);
    chains[clean] = out.rack;
    for (const w of out.warnings) warnings.push(`${clean}: ${w}`);
  }
  return { ok: true, chains, warnings };
}

export function patchEffect(rack: FxRack, key: string, patch: Partial<Omit<EffectState, 'id' | 'uid' | 'v' | 'params'>> & { params?: Record<string, ParamValue> }): FxRack {
  return normalizeRack({ ...rack, effects: rack.effects.map((e) => (keyOf(e) === key ? { ...e, ...patch, params: { ...e.params, ...patch.params } } : e)) }).rack;
}

export function moveEffect(rack: FxRack, key: string, delta: -1 | 1): FxRack {
  const from = rack.effects.findIndex((e) => keyOf(e) === key);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= rack.effects.length) return rack;
  const effects = [...rack.effects];
  [effects[from], effects[to]] = [effects[to], effects[from]];
  return { ...rack, effects };
}

/** Back to the registry values (keeping its place in the chain), with the starting assignments if a primary has them. */
export function resetEffect(rack: FxRack, key: string): FxRack {
  const current = rack.effects.find((e) => keyOf(e) === key);
  const definition = current && effectById(current.id);
  if (!current || !definition) return rack;
  const start = defaultRack().effects.find((e) => e.id === key) ?? { ...effectDefaults(definition), ...(current.uid ? { uid: current.uid } : {}) };
  return { ...rack, effects: rack.effects.map((e) => (keyOf(e) === key ? start : e)) };
}

/** The next free name for another instance of an effect, or null when the chain holds as many as it may. */
function freeKey(rack: FxRack, definition: EffectDefinition): { uid?: string } | null {
  const mine = rack.effects.filter((e) => e.id === definition.id);
  if (mine.length >= instanceLimit(definition) || rack.effects.length >= MAX_CHAIN_LENGTH) return null;
  if (!mine.some((e) => !e.uid)) return {};
  for (let n = 2; n <= 9; n += 1) if (!mine.some((e) => e.uid === `${definition.id}~${n}`)) return { uid: `${definition.id}~${n}` };
  return null;
}

export const canAdd = (rack: FxRack, id: string): boolean => { const d = effectById(id); return Boolean(d && freeKey(rack, d)); };

/** Adds an effect (from a collection, or another copy) at the end of the chain, switched on. */
export function addEffect(rack: FxRack, id: string, patch: Partial<Pick<EffectState, 'intensity' | 'mix' | 'speed' | 'blend' | 'trigger'>> & { params?: Record<string, ParamValue> } = {}): { rack: FxRack; key: string | null } {
  const definition = effectById(id);
  const name = definition && freeKey(rack, definition);
  if (!definition || !name) return { rack, key: null };
  const base = effectDefaults(definition);
  const made: EffectState = { ...base, ...patch, params: { ...base.params, ...patch.params }, enabled: true, ...name };
  const next = normalizeRack({ ...rack, effects: [...rack.effects, made] }).rack;
  return { rack: next, key: keyOf(made) };
}

/** A copy with the same settings, placed directly after the original. */
export function duplicateEffect(rack: FxRack, key: string): { rack: FxRack; key: string | null } {
  const index = rack.effects.findIndex((e) => keyOf(e) === key);
  const source = rack.effects[index];
  const definition = source && effectById(source.id);
  const name = definition && freeKey(rack, definition);
  if (!source || !name) return { rack, key: null };
  const copy: EffectState = { ...source, params: { ...source.params }, mods: source.mods.map((m) => ({ ...m })) };
  delete copy.uid;
  Object.assign(copy, name);
  const effects = [...rack.effects.slice(0, index + 1), copy, ...rack.effects.slice(index + 1)];
  return { rack: normalizeRack({ ...rack, effects }).rack, key: keyOf(copy) };
}

/** Copies and collection effects can leave a chain. A core effect's primary stays; switch it off or reset it. */
export const canRemove = (e: Pick<EffectState, 'id' | 'uid'>): boolean => Boolean(e.uid) || !EFFECTS.some((d) => d.id === e.id);

export function removeEffect(rack: FxRack, key: string): FxRack {
  const target = rack.effects.find((e) => keyOf(e) === key);
  return target && canRemove(target) ? { ...rack, effects: rack.effects.filter((e) => e !== target) } : rack;
}

export function setMaster(rack: FxRack, level: number): FxRack {
  return normalizeRack({ ...rack, master: level }).rack;
}

// ------------------------------------------------------------------ management (D.2)
// None of these touches an effect's settings except the ones named, and none can remove a built-in effect's primary:
// the list of available effects is the registry, never the chain, so nothing here can make an effect unavailable.

/** Moves one effect so that it sits directly before or after another. Everything else keeps its relative order. */
export function moveRelative(rack: FxRack, key: string, targetKey: string, place: 'before' | 'after'): FxRack {
  if (key === targetKey) return rack;
  const moving = rack.effects.find((e) => keyOf(e) === key);
  if (!moving || !rack.effects.some((e) => keyOf(e) === targetKey)) return rack;
  const rest = rack.effects.filter((e) => e !== moving);
  const at = rest.findIndex((e) => keyOf(e) === targetKey) + (place === 'after' ? 1 : 0);
  const effects = [...rest.slice(0, at), moving, ...rest.slice(at)];
  return effects.every((e, i) => e === rack.effects[i]) ? rack : { ...rack, effects };
}

/**
 * One step earlier or later among the effects that satisfy `among` (a visible section, for example). The effect passes
 * its neighbour and nothing else, so effects of other sections keep their places.
 */
export function moveAmong(rack: FxRack, key: string, delta: -1 | 1, among: (e: EffectState) => boolean): FxRack {
  const group = rack.effects.filter(among);
  const at = group.findIndex((e) => keyOf(e) === key);
  const neighbour = group[at + delta];
  return at < 0 || !neighbour ? rack : moveRelative(rack, key, keyOf(neighbour), delta < 0 ? 'before' : 'after');
}

/** To the very start or end of the chain. */
export function moveToEdge(rack: FxRack, key: string, edge: 'start' | 'end'): FxRack {
  const target = edge === 'start' ? rack.effects[0] : rack.effects[rack.effects.length - 1];
  return target ? moveRelative(rack, key, keyOf(target), edge === 'start' ? 'before' : 'after') : rack;
}

/** Switches every effect off. Settings, order and added copies stay as they are. */
export function disableAll(rack: FxRack): FxRack {
  return rack.effects.some((e) => e.enabled) ? { ...rack, effects: rack.effects.map((e) => (e.enabled ? { ...e, enabled: false } : e)) } : rack;
}

/** Removable copies and collection effects that are switched off. Built-in primaries stay (they cannot leave the chain). */
export const removableDisabled = (rack: FxRack): EffectState[] => rack.effects.filter((e) => !e.enabled && canRemove(e));

export function removeDisabledAdded(rack: FxRack): FxRack {
  const gone = new Set(removableDisabled(rack));
  return gone.size ? { ...rack, effects: rack.effects.filter((e) => !gone.has(e)) } : rack;
}

/** Everything that can leave the chain does; the built-in effects stay, switched off. Their settings are untouched. */
export function clearChain(rack: FxRack): FxRack {
  return disableAll({ ...rack, effects: rack.effects.filter((e) => !canRemove(e)) });
}

/** The same effects in the same order, in the two display groups. Only a view: the rack itself is never reordered by it. */
export function sections(rack: FxRack): { active: EffectState[]; inactive: EffectState[] } {
  return { active: rack.effects.filter((e) => e.enabled), inactive: rack.effects.filter((e) => !e.enabled) };
}
