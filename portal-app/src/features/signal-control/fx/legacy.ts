// Going back to an earlier build without losing Stage D chains. Pure; unit-tested.
//
// An earlier build reads a Stage D chain by keeping the first copy of each core effect and dropping everything else
// (copies, collection effects, blend, activation, overall strength). It then writes what it kept back to the same
// storage names whenever any preset setting changes. So a Stage D build keeps a second, complete copy of every chain
// that holds something the earlier build cannot represent, under a name the earlier build never reads or writes
// ("sc5.d-shadow"). When the Stage D build starts again it compares the two:
//   - the earlier build changed nothing it could see → the complete copy is used as it was;
//   - the earlier build changed something it could see → its changes are kept and what it could not see is put back.
// Nothing is ever dropped without the operator's own action: a chain deleted in the earlier build stays deleted.
import { COLLECTION_EFFECTS, EFFECTS } from './registry.ts';
import { keyOf, normalizeRack, type EffectState, type FxRack } from './rack.ts';

export const SHADOW_KEY = 'sc5.d-shadow';
export const SHADOW_VERSION = 1;

/** Complete copies of the chains that an earlier build would shorten. */
export type Shadow = {
  v: typeof SHADOW_VERSION;
  fx?: FxRack;
  saved?: Record<string, FxRack>;
  profiles?: Record<string, FxRack>;
};

const CORE = new Set(EFFECTS.map((e) => e.id));

/** Sorted-key JSON, so two racks that mean the same thing compare equal whatever their key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** What an earlier build keeps of a chain: the first copy of each core effect, with only the fields it knew. */
export function legacyView(rack: FxRack): FxRack {
  const seen = new Set<string>();
  const effects: EffectState[] = [];
  for (const e of rack.effects) {
    if (!CORE.has(e.id) || e.uid || seen.has(e.id)) continue;
    seen.add(e.id);
    const { blend: _blend, trigger: _trigger, uid: _uid, ...rest } = e;
    // An audio link's own attack and release are also fields an earlier build does not know.
    effects.push({ ...rest, mods: rest.mods.map(({ attackMs: _attack, releaseMs: _release, ...mod }) => mod) });
  }
  return { schema: 1, effects };
}

// ------------------------------------------------------------------ two earlier builds
// 'c'   = the Stage C build: core effects only, one of each, none of the Stage D fields.
// 'rc1' = Stage D release candidate 1: core and Liquid Dynamics effects, every Stage D field, but NOT Signal Corruption,
//         which would drop silently from a chain the first time that build rewrote it. Each level has its own copy under
//         its own name, because a Stage D build keeps (and rewrites) the 'c' copy from what IT can hold.
export type Level = 'c' | 'rc1';
/** Applied in this order: first what the oldest build dropped, then what release candidate 1 dropped. */
export const LEVELS: readonly Level[] = ['c', 'rc1'];
export const SHADOW_KEYS: Record<Level, string> = { c: SHADOW_KEY, rc1: 'sc5.d-shadow-rc1' };
const RC1_HOLDS = new Set([...CORE, ...COLLECTION_EFFECTS.filter((e) => e.collection === 'liquid').map((e) => e.id)]);

/** What the earlier build at `level` keeps of a chain. */
export function viewFor(rack: FxRack, level: Level): FxRack {
  if (level === 'c') return legacyView(rack);
  return { schema: 1, effects: rack.effects.filter((e) => RC1_HOLDS.has(e.id)), ...(rack.master !== undefined ? { master: rack.master } : {}) };
}
const holds = (e: EffectState, level: Level): boolean => (level === 'c' ? !e.uid && CORE.has(e.id) : RC1_HOLDS.has(e.id));

export const sameRack = (a: FxRack, b: FxRack): boolean => canonical(a) === canonical(b);
/** True when the earlier build at `level` would lose something from this chain. */
export const hasExtras = (rack: FxRack, level: Level = 'c'): boolean => !sameRack(rack, viewFor(rack, level));

export type Reconciled = { rack: FxRack; outcome: 'same' | 'restored' | 'merged' };

/**
 * `shadow` is the complete copy, `stored` is what is in the chain's own storage name now (possibly rewritten by an
 * earlier build).
 */
export function reconcile(shadow: unknown, stored: unknown, level: Level = 'c'): Reconciled {
  const complete = normalizeRack(shadow).rack;
  if (stored === null || stored === undefined) return { rack: complete, outcome: 'restored' };
  const current = normalizeRack(stored).rack;
  if (sameRack(complete, current)) return { rack: current, outcome: 'same' };
  if (sameRack(viewFor(complete, level), viewFor(current, level))) return { rack: complete, outcome: 'restored' };

  // The earlier build changed something it could see. Keep every one of its changes.
  const hidden = new Map(complete.effects.map((e) => [keyOf(e), e] as const));
  const effects: EffectState[] = current.effects.map((e) => {
    const was = hidden.get(keyOf(e));
    return level === 'c' ? { ...e, ...(was?.blend ? { blend: was.blend } : {}), ...(was?.trigger ? { trigger: was.trigger } : {}) } : e;
  });
  // Put back each effect the earlier build could not hold, after the effect that preceded it.
  complete.effects.forEach((e, i) => {
    if (holds(e, level)) return;
    const after = i > 0 ? keyOf(complete.effects[i - 1]) : null;
    const at = after === null ? 0 : effects.findIndex((x) => keyOf(x) === after) + 1;
    effects.splice(at, 0, e);
  });
  const rack = normalizeRack({ ...current, effects, ...(level === 'c' && complete.master !== undefined ? { master: complete.master } : {}) }).rack;
  return { rack, outcome: 'merged' };
}

/** The complete copies to keep, or null when no chain holds anything the earlier build at `level` would lose. */
export function buildShadow(parts: { fx: FxRack; saved: Record<string, unknown>; profiles: Record<string, FxRack | undefined> }, level: Level = 'c'): Shadow | null {
  const out: Shadow = { v: SHADOW_VERSION };
  if (hasExtras(parts.fx, level)) out.fx = parts.fx;
  const saved: Record<string, FxRack> = {};
  for (const [name, raw] of Object.entries(parts.saved)) { const rack = normalizeRack(raw).rack; if (hasExtras(rack, level)) saved[name] = rack; }
  if (Object.keys(saved).length) out.saved = saved;
  const profiles: Record<string, FxRack> = {};
  for (const [id, rack] of Object.entries(parts.profiles)) if (rack && hasExtras(rack, level)) profiles[id] = rack;
  if (Object.keys(profiles).length) out.profiles = profiles;
  return out.fx || out.saved || out.profiles ? out : null;
}

/** Reads a stored shadow defensively. Anything unusable is treated as no shadow. */
export function parseShadow(raw: unknown): Shadow | null {
  const s = raw as Partial<Shadow> | null;
  if (!s || typeof s !== 'object' || s.v !== SHADOW_VERSION) return null;
  const isMap = (m: unknown): m is Record<string, FxRack> => Boolean(m) && typeof m === 'object' && !Array.isArray(m);
  return { v: SHADOW_VERSION, ...(s.fx ? { fx: s.fx } : {}), ...(isMap(s.saved) ? { saved: s.saved } : {}), ...(isMap(s.profiles) ? { profiles: s.profiles } : {}) };
}
