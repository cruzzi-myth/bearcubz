// Complete visual configurations and performance banks. A configuration captures the whole visual environment (not just an
// FX chain); a bank is a page of numbered slots, each pointing at a configuration. Pure; unit-tested in
// tests/security/signalControlVisualConfig.test.mjs.
//
// What is deliberately NEVER captured or applied, so that recalling a configuration can never make the show less safe:
// flash safety, strobe arming, emergency bypass, blackout, the overlay bypass and the performance budget. Those belong to
// the operator and to this session, not to a look.
import { normalizeRack, type FxRack } from '../fx/rack.ts';
import { effectById } from '../fx/registry.ts';
import { BLEND_MODES, type BlendMode, type LayerId } from './layers.ts';
import { normalizeOverlays, type OverlayItem } from './graphics.ts';
import { normalizeSyncLevel, type SyncLevel } from './mediaSync.ts';

export const VC_SCHEMA = 1;
export const VC_KIND = 'signal-control.visual-configurations';
export const MAX_CONFIGS = 500;
export const MAX_BANKS = 60;
export const BANK_SLOTS = 16;
export const MAX_FILE_BYTES = 8_000_000;
export type Scope = 'full' | 'atmosphere';

export type CaptureInput = {
  presetId: string | null;
  /** Fingerprint of the video on air, so the configuration finds the same media on another computer. */
  fingerprint: string;
  fx: FxRack;
  overlays: readonly OverlayItem[];
  /** assetId → file identity, from the overlay library, for every artwork the overlays use. */
  artwork: Record<string, { fingerprint: string; name: string }>;
  layers: readonly { id: LayerId; visible: boolean; opacity: number; blend: BlendMode }[];
  rate: number; loop: boolean; loopOverlapSec: number;
  /** The workstation-wide tempo-synchronised playback setting (undefined = free running). Part of a complete look. */
  mediaSync?: SyncLevel;
  transitionType: 'crossfade' | 'cut' | 'dip'; transitionSec: number;
  intensity: number;
  reactive: { sensitivity: number; smoothing: number; intensity: number };
  bpm: number; beatSync: boolean;
};

export type VisualConfig = {
  id: string; name: string; category: string; favorite: boolean; scope: Scope; schema: number;
  createdAt: string; updatedAt: string;
  cinematic: { presetId: string; fingerprint: string } | null;
  fx: FxRack | null;
  overlays: OverlayItem[];
  artwork: Record<string, { fingerprint: string; name: string }>;
  layers: { id: LayerId; visible: boolean; opacity: number; blend: BlendMode }[] | null;
  playback: { rate: number; loop: boolean; loopOverlapSec: number; sync?: SyncLevel } | null;
  transition: { type: 'crossfade' | 'cut' | 'dip'; durationSec: number } | null;
  intensity: number | null;
  reactive: { sensitivity: number; smoothing: number; intensity: number } | null;
  tempo: { bpm: number; beatSync: boolean } | null;
};

export const CONFIG_ID = /^vc-[a-z0-9-]{4,40}$/;
export const BANK_ID = /^pb-[a-z0-9-]{4,40}$/;
const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const LAYERS: readonly LayerId[] = ['L1', 'L2', 'L3', 'L4', 'L5'];
const TRANSITIONS = ['crossfade', 'cut', 'dip'] as const;
const FP = /^[0-9a-f]{64}$/;

/** Effects that belong to Atmosphere Studio: the part of an FX chain an atmosphere configuration owns. */
export const isAtmosphereEffect = (id: string): boolean => effectById(id)?.collection === 'atmosphere';
/** Overlays an atmosphere configuration owns: imported atmospheric textures and the built-in atmosphere overlays. */
export const isAtmosphereOverlay = (o: OverlayItem): boolean => o.role === 'atmosphere' || o.kind === 'atmosphere';

export function capture(input: CaptureInput, scope: Scope, name: string, id: string, now: string, category = 'Uncategorized'): VisualConfig {
  const atmosphere = scope === 'atmosphere';
  const overlays = input.overlays.filter((o) => !atmosphere || isAtmosphereOverlay(o)).map((o) => structuredClone(o));
  const used = new Set(overlays.map((o) => o.assetId).filter((v): v is string => Boolean(v)));
  return {
    id, name: name.trim().slice(0, 60) || 'Untitled', category: category.slice(0, 40), favorite: false, scope, schema: VC_SCHEMA, createdAt: now, updatedAt: now,
    cinematic: atmosphere || !input.presetId ? null : { presetId: input.presetId, fingerprint: input.fingerprint },
    fx: atmosphere ? { schema: 1, effects: input.fx.effects.filter((e) => isAtmosphereEffect(e.id)).map((e) => structuredClone(e)) } : structuredClone(input.fx),
    overlays,
    artwork: Object.fromEntries(Object.entries(input.artwork).filter(([assetId]) => used.has(assetId))),
    layers: atmosphere ? null : input.layers.map((l) => ({ ...l })),
    // A complete look records the media-sync setting too (free running is recorded as free, so recalling it switches sync off).
    playback: atmosphere ? null : { rate: input.rate, loop: input.loop, loopOverlapSec: input.loopOverlapSec, sync: input.mediaSync ?? { mode: 'free' } },
    transition: atmosphere ? null : { type: input.transitionType, durationSec: input.transitionSec },
    intensity: atmosphere ? null : input.intensity,
    reactive: atmosphere ? null : { ...input.reactive },
    tempo: atmosphere ? null : { bpm: input.bpm, beatSync: input.beatSync },
  };
}

/** A configuration from storage, a file or another computer. Unusable parts are dropped; the rest is kept and made valid. */
export function normalizeConfig(raw: unknown): VisualConfig | null {
  const c = raw as Partial<VisualConfig> | null;
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !CONFIG_ID.test(c.id)) return null;
  if (typeof c.schema === 'number' && c.schema > VC_SCHEMA) return null; // made by a newer version: refused, not guessed at
  const art: VisualConfig['artwork'] = {};
  if (c.artwork && typeof c.artwork === 'object') for (const [k, v] of Object.entries(c.artwork).slice(0, 100)) {
    const e = v as { fingerprint?: unknown; name?: unknown };
    if (/^gfx-[a-z0-9-]{4,40}$/.test(k) && typeof e?.fingerprint === 'string' && FP.test(e.fingerprint)) art[k] = { fingerprint: e.fingerprint, name: text(e.name, 60, 'Artwork') };
  }
  const layers = Array.isArray(c.layers) ? c.layers.flatMap((l) => (l && LAYERS.includes(l.id) ? [{ id: l.id, visible: l.visible !== false, opacity: num(l.opacity, 0, 1, 1), blend: (BLEND_MODES as readonly string[]).includes(l.blend) ? l.blend : 'normal' as BlendMode }] : [])) : null;
  const pb = c.playback; const tr = c.transition; const rx = c.reactive; const tp = c.tempo;
  const cin = c.cinematic;
  return {
    id: c.id, name: text(c.name, 60, 'Untitled'), category: text(c.category, 40, 'Uncategorized'), favorite: c.favorite === true, scope: c.scope === 'atmosphere' ? 'atmosphere' : 'full', schema: VC_SCHEMA,
    createdAt: text(c.createdAt, 40), updatedAt: text(c.updatedAt, 40, text(c.createdAt, 40)),
    cinematic: cin && typeof cin.presetId === 'string' && /^\d{3}$/.test(cin.presetId) ? { presetId: cin.presetId, fingerprint: typeof cin.fingerprint === 'string' && FP.test(cin.fingerprint) ? cin.fingerprint : '' } : null,
    fx: c.fx ? normalizeRack(c.fx).rack : null,
    overlays: normalizeOverlays(c.overlays),
    artwork: art,
    layers: layers && layers.length ? layers : null,
    // `sync` is absent in looks saved before tempo-synchronised playback existed: recalling those leaves the setting alone.
    playback: pb ? { rate: num(pb.rate, 0.25, 2, 1), loop: pb.loop !== false, loopOverlapSec: num(pb.loopOverlapSec, 0, 10, 1.5), ...(normalizeSyncLevel((pb as { sync?: unknown }).sync) ? { sync: normalizeSyncLevel((pb as { sync?: unknown }).sync) } : {}) } : null,
    transition: tr ? { type: (TRANSITIONS as readonly string[]).includes(tr.type) ? tr.type : 'crossfade', durationSec: num(tr.durationSec, 0, 20, 1.5) } : null,
    intensity: typeof c.intensity === 'number' ? num(c.intensity, 0, 1, 0.65) : null,
    reactive: rx ? { sensitivity: num(rx.sensitivity, 0, 4, 1), smoothing: num(rx.smoothing, 0, 1, 0.5), intensity: num(rx.intensity, 0, 1, 0.65) } : null,
    tempo: tp ? { bpm: num(tp.bpm, 40, 240, 120), beatSync: tp.beatSync === true } : null,
  };
}

// ------------------------------------------------------------------ recall
/** The chain after an atmosphere configuration is applied: its filters replace the current ones, everything else stays. */
export function mergeAtmosphereRack(current: FxRack, saved: FxRack): FxRack {
  const keep = current.effects.filter((e) => !isAtmosphereEffect(e.id));
  return normalizeRack({ ...current, effects: [...keep, ...saved.effects.filter((e) => isAtmosphereEffect(e.id))] }).rack;
}

/** Overlays after an atmosphere configuration is applied: its textures replace the current atmosphere overlays, the rest stay. */
export function mergeAtmosphereOverlays(current: readonly OverlayItem[], saved: readonly OverlayItem[]): OverlayItem[] {
  return [...current.filter((o) => !isAtmosphereOverlay(o)), ...saved];
}

/**
 * Points each overlay at the artwork this computer holds for the same file. An item whose file is not here is left out and
 * named, so the recall still works with everything that is available.
 */
export function remapOverlays(items: readonly OverlayItem[], artwork: VisualConfig['artwork'], find: (fingerprint: string) => string | undefined): { items: OverlayItem[]; missing: string[] } {
  const out: OverlayItem[] = []; const missing: string[] = [];
  for (const item of items) {
    if (!item.assetId) { out.push(item); continue; }
    const wanted = artwork[item.assetId];
    const local = wanted ? find(wanted.fingerprint) : undefined;
    if (local) out.push({ ...item, assetId: local, variationId: undefined });
    // No file identity recorded (an older configuration): keep naming the artwork by its id here.
    else if (!wanted) out.push(item);
    else missing.push(wanted.name);
  }
  return { items: out, missing };
}

export type Step =
  | { kind: 'cinematic'; presetId: string }
  | { kind: 'fx'; rack: FxRack }
  | { kind: 'overlays'; items: OverlayItem[] }
  | { kind: 'layers'; layers: NonNullable<VisualConfig['layers']> }
  | { kind: 'playback'; rate: number; loop: boolean; loopOverlapSec: number; sync?: SyncLevel }
  | { kind: 'intensity'; value: number }
  | { kind: 'reactive'; sensitivity: number; smoothing: number; intensity: number }
  | { kind: 'tempo'; bpm: number; beatSync: boolean };

export type RecallPlan = { steps: Step[]; missing: string[]; transition: VisualConfig['transition']; cinematicMissing: boolean };

/** What recalling a configuration will do, in order, before anything is touched. `localPresetFor` finds the preset that holds the media. */
export function planRecall(config: VisualConfig, current: { fx: FxRack; overlays: readonly OverlayItem[] }, find: (fingerprint: string) => string | undefined, localPresetFor: (c: NonNullable<VisualConfig['cinematic']>) => string | null): RecallPlan {
  const steps: Step[] = [];
  let cinematicMissing = false;
  if (config.cinematic) {
    const preset = localPresetFor(config.cinematic);
    if (preset) steps.push({ kind: 'cinematic', presetId: preset }); else cinematicMissing = true;
  }
  if (config.layers) steps.push({ kind: 'layers', layers: config.layers });
  if (config.playback) steps.push({ kind: 'playback', ...config.playback });
  if (config.intensity !== null) steps.push({ kind: 'intensity', value: config.intensity });
  if (config.reactive) steps.push({ kind: 'reactive', ...config.reactive });
  if (config.tempo) steps.push({ kind: 'tempo', ...config.tempo });
  if (config.fx) steps.push({ kind: 'fx', rack: config.scope === 'atmosphere' ? mergeAtmosphereRack(current.fx, config.fx) : config.fx });
  const mapped = remapOverlays(config.overlays, config.artwork, find);
  steps.push({ kind: 'overlays', items: config.scope === 'atmosphere' ? mergeAtmosphereOverlays(current.overlays, mapped.items) : mapped.items });
  return { steps, missing: mapped.missing, transition: config.transition, cinematicMissing };
}

// ------------------------------------------------------------------ banks
export type Bank = { id: string; name: string; favorite: boolean; slots: (string | null)[]; labels: string[]; createdAt: string; updatedAt: string };

export function newBank(id: string, name: string, now: string): Bank {
  return { id, name: name.trim().slice(0, 40) || 'Bank', favorite: false, slots: Array(BANK_SLOTS).fill(null), labels: Array(BANK_SLOTS).fill(''), createdAt: now, updatedAt: now };
}
export function normalizeBank(raw: unknown): Bank | null {
  const b = raw as Partial<Bank> | null;
  if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !BANK_ID.test(b.id)) return null;
  const slots: (string | null)[] = Array(BANK_SLOTS).fill(null);
  const labels: string[] = Array(BANK_SLOTS).fill('');
  for (let i = 0; i < BANK_SLOTS; i += 1) {
    const s = Array.isArray(b.slots) ? b.slots[i] : null;
    slots[i] = typeof s === 'string' && CONFIG_ID.test(s) ? s : null;
    labels[i] = Array.isArray(b.labels) ? text(b.labels[i], 30) : '';
  }
  return { id: b.id, name: text(b.name, 40, 'Bank'), favorite: b.favorite === true, slots, labels, createdAt: text(b.createdAt, 40), updatedAt: text(b.updatedAt, 40, text(b.createdAt, 40)) };
}
export const assignSlot = (bank: Bank, slot: number, configId: string | null, now: string): Bank => (slot < 0 || slot >= BANK_SLOTS ? bank : { ...bank, slots: bank.slots.map((s, i) => (i === slot ? configId : s)), updatedAt: now });
export function moveSlot(bank: Bank, from: number, to: number, now: string): Bank {
  if (from === to || from < 0 || to < 0 || from >= BANK_SLOTS || to >= BANK_SLOTS) return bank;
  const slots = [...bank.slots]; const labels = [...bank.labels];
  [slots[from], slots[to]] = [slots[to], slots[from]]; [labels[from], labels[to]] = [labels[to], labels[from]];
  return { ...bank, slots, labels, updatedAt: now };
}
/** A bank without the configurations that no longer exist (the slots empty, nothing else changes). */
export const pruneBank = (bank: Bank, exists: (id: string) => boolean): Bank => (bank.slots.some((s) => s && !exists(s)) ? { ...bank, slots: bank.slots.map((s) => (s && exists(s) ? s : null)) } : bank);
/** The key that fires a slot: Alt+1 … Alt+9, Alt+0 for the tenth. Beyond ten there is no key (the pad still works). */
export const slotKey = (slot: number): string | null => (slot < 9 ? `Alt+${slot + 1}` : slot === 9 ? 'Alt+0' : null);
export const slotForKey = (code: string): number | null => (/^Digit[1-9]$/.test(code) ? Number(code.slice(5)) - 1 : code === 'Digit0' ? 9 : null);

export const EXAMPLE_BANKS = ['Liquid Hour', 'Peak Frequency', 'Dark Signal', 'Neo Tokyo', 'Celestial Frequency', 'Experimental Bass', 'Daytime House', 'Festival Mainstage'] as const;

// ------------------------------------------------------------------ files
export function serialize(configs: readonly VisualConfig[], banks: readonly Bank[]): string {
  return JSON.stringify({ kind: VC_KIND, schema: VC_SCHEMA, exportedAt: new Date().toISOString(), configs, banks });
}
export function parseFile(textual: string): { ok: true; configs: VisualConfig[]; banks: Bank[]; skipped: number } | { ok: false; error: string } {
  if (textual.length > MAX_FILE_BYTES) return { ok: false, error: 'That file is too large to be a set of saved looks.' };
  let raw: { kind?: unknown; schema?: unknown; configs?: unknown; banks?: unknown };
  try { raw = JSON.parse(textual); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  if (!raw || raw.kind !== VC_KIND) return { ok: false, error: 'That file is not a set of saved looks or performance banks.' };
  if (typeof raw.schema === 'number' && raw.schema > VC_SCHEMA) return { ok: false, error: 'It was made by a newer version of Signal Control.' };
  let skipped = 0;
  const configs = (Array.isArray(raw.configs) ? raw.configs.slice(0, MAX_CONFIGS) : []).flatMap((c) => { const n = normalizeConfig(c); if (!n) skipped += 1; return n ? [n] : []; });
  const banks = (Array.isArray(raw.banks) ? raw.banks.slice(0, MAX_BANKS) : []).flatMap((b) => { const n = normalizeBank(b); if (!n) skipped += 1; return n ? [n] : []; });
  return { ok: true, configs, banks, skipped };
}

/** An id that is not taken: "vc-…" / "pb-…" from a random source. */
export const newConfigId = (random = () => crypto.randomUUID()): string => `vc-${random().replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 14)}`;
export const newBankId = (random = () => crypto.randomUUID()): string => `pb-${random().replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 14)}`;
export function uniqueName(wanted: string, taken: Iterable<string>, max = 60): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const base = wanted.trim().slice(0, max) || 'Untitled';
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) { const c = `${base.slice(0, max - 5)} ${i}`; if (!used.has(c.toLowerCase())) return c; }
}
