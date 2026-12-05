// The Dynamic Cinematic Asset Manager's data model: what the operator has added, renamed or duplicated, the video
// variations of each preset, and the library manifest that backs it all up. Pure — unit-tested in
// tests/security/signalControlLibrary.test.mjs. A manifest never holds an absolute path or a file handle.
import { CLOUD_PATH } from './cloudAccess';
import { officialRecord, type OfficialRecord } from '../registry/catalog.ts';
import { safeRelativePath, VIDEO_EXTENSIONS } from './mediaManifest.ts';
import type { Verification } from './mediaCheck.ts';

export const MAX_PRESETS = 999; // preset numbers are three digits everywhere, including the cloud table
export const MAX_VARIATIONS = 30;
export const MAX_CATEGORY = 30;
export const MAX_NAME = 40;
export const MAX_LABEL = 60;
export const LIBRARY_FILE_KIND = 'signal-control.library';
export const MAX_LIBRARY_FILE_CHARS = 60_000_000;
const MAX_ARTWORK_CHARS = 2_000_000;
export { CLOUD_PATH };
export const CLOUD_VIDEO_EXTENSIONS = /\.(mp4|webm)$/i;
const COPY_NAME = /^[A-Za-z0-9._-]{1,120}$/;
const VARIATION_ID = /^v-[a-z0-9-]{6,48}$/i;
const PRESET_ID = /^\d{3}$/;

/** 'default' = whatever the preset itself prescribes (catalogue or folder manifest). */
export type LoopMode = 'default' | 'crossfade' | 'native' | 'once';
export type LoopSetting = { mode: LoopMode; overlapSec: number };
export const DEFAULT_LOOP: LoopSetting = { mode: 'default', overlapSec: 1.5 };

export type VariationSource =
  /** A file picked on this machine and left where it is. Its read-only handle is stored beside the library. */
  | { kind: 'file' }
  /** A file inside the linked media folder, by relative path. */
  | { kind: 'folder'; path: string }
  /** A copy in this browser's private storage. */
  | { kind: 'copy'; storageName: string }
  /** Chosen for this tab only. */
  | { kind: 'session' }
  /** An object already in the private `signal-control-media` bucket. */
  | { kind: 'cloud'; path: string };

export type Variation = {
  id: string;
  label: string;
  source: VariationSource;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** '' for cloud media, which is not downloaded to be fingerprinted. */
  fingerprint: string;
  durationSec: number;
  width: number;
  height: number;
  verification: Verification;
  notes: string[];
  loop: LoopSetting;
  addedAt: string;
};

export type PresetEntry = {
  presetId: string;
  custom: boolean;
  /** An operator name. Absent on an official preset that keeps its official name. */
  name?: string;
  mood?: string;
  palette?: string[];
  /** The operator's own grouping. */
  category?: string;
  /** Where an added preset sits among the added ones; absent = by number. */
  order?: number;
  variations: Variation[];
  /** The variation on air for this preset; null = the automatic original (linked folder, browser copy, cloud row). */
  activeId: string | null;
  /** Loop setting for the automatic original. */
  loop: LoopSetting;
};

/** Whether a variation can be played on this machine right now. */
export type VariationState = 'ready' | 'needs-permission' | 'missing' | 'changed' | 'session-ended' | 'unchecked';

export const newVariationId = (): string => `v-${crypto.randomUUID().slice(0, 13)}`;
export const emptyEntry = (presetId: string, custom = false): PresetEntry => ({ presetId, custom, variations: [], activeId: null, loop: { ...DEFAULT_LOOP } });

/** True when the entry records nothing, so an official preset needs no stored row. */
export const isBlankEntry = (e: PresetEntry): boolean => !e.custom && !e.name && !e.mood && !e.palette && !e.category && !e.variations.length && e.loop.mode === 'default';

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? [...v].filter((c) => c.charCodeAt(0) >= 32).join('').trim().slice(0, max) : '');
const num = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
/** A bare file name: never a path. */
export const baseName = (v: unknown): string => clean(typeof v === 'string' ? v.split(/[\\/]/).pop() : '', 120);

export function normalizeLoop(raw: unknown): LoopSetting {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<LoopSetting>;
  const mode: LoopMode = r.mode === 'crossfade' || r.mode === 'native' || r.mode === 'once' ? r.mode : 'default';
  return { mode, overlapSec: Math.round(num(r.overlapSec, 0, 10, DEFAULT_LOOP.overlapSec) * 10) / 10 };
}

function normalizeSource(raw: unknown): VariationSource | null {
  const s = (raw && typeof raw === 'object' ? raw : {}) as { kind?: unknown; path?: unknown; storageName?: unknown };
  if (s.kind === 'file' || s.kind === 'session') return { kind: s.kind };
  if (s.kind === 'folder') return typeof s.path === 'string' && safeRelativePath(s.path) && VIDEO_EXTENSIONS.test(s.path) ? { kind: 'folder', path: s.path } : null;
  if (s.kind === 'copy') return typeof s.storageName === 'string' && COPY_NAME.test(s.storageName) ? { kind: 'copy', storageName: s.storageName } : null;
  if (s.kind === 'cloud') return typeof s.path === 'string' && CLOUD_PATH.test(s.path) && CLOUD_VIDEO_EXTENSIONS.test(s.path) ? { kind: 'cloud', path: s.path } : null;
  return null;
}

export function normalizeVariation(raw: unknown): Variation | null {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const source = normalizeSource(v.source);
  if (!source || typeof v.id !== 'string' || !VARIATION_ID.test(v.id)) return null;
  const fileName = baseName(v.fileName) || 'video';
  return {
    id: v.id,
    label: clean(v.label, MAX_LABEL) || fileName.replace(/\.[^.]+$/, '').slice(0, MAX_LABEL) || 'Variation',
    source,
    fileName,
    mimeType: clean(v.mimeType, 80),
    bytes: Math.round(num(v.bytes, 0, 1e13, 0)),
    fingerprint: typeof v.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(v.fingerprint) ? v.fingerprint : '',
    durationSec: num(v.durationSec, 0, 1e6, 0),
    width: Math.round(num(v.width, 0, 20_000, 0)),
    height: Math.round(num(v.height, 0, 20_000, 0)),
    verification: v.verification === 'verified' ? 'verified' : 'operator',
    notes: Array.isArray(v.notes) ? v.notes.slice(0, 6).map((n) => clean(n, 240)).filter(Boolean) : [],
    loop: normalizeLoop(v.loop),
    addedAt: clean(v.addedAt, 40),
  };
}

export function normalizeEntry(raw: unknown): PresetEntry | null {
  const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof e.presetId !== 'string' || !PRESET_ID.test(e.presetId) || Number(e.presetId) < 1) return null;
  const seen = new Set<string>();
  const variations: Variation[] = [];
  for (const item of Array.isArray(e.variations) ? e.variations.slice(0, MAX_VARIATIONS) : []) {
    const variation = normalizeVariation(item);
    if (variation && !seen.has(variation.id)) { seen.add(variation.id); variations.push(variation); }
  }
  const palette = Array.isArray(e.palette) ? e.palette.filter((c): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 6) : [];
  const order = typeof e.order === 'number' && Number.isInteger(e.order) && e.order > 0 && e.order <= MAX_PRESETS ? e.order : undefined;
  const official = officialRecord(e.presetId);
  const name = clean(e.name, MAX_NAME);
  const entry: PresetEntry = {
    presetId: e.presetId,
    // An official number is never an "added" preset, whatever an older file says (Neo Tokyo was added as 016
    // before it became official).
    custom: !official && e.custom === true,
    name: (official && name === official.name ? '' : name) || undefined,
    mood: clean(e.mood, 80) || undefined,
    palette: palette.length >= 2 ? palette : undefined,
    category: clean(e.category, MAX_CATEGORY) || undefined,
    order: official ? undefined : order,
    variations,
    activeId: typeof e.activeId === 'string' && seen.has(e.activeId) ? e.activeId : null,
    loop: normalizeLoop(e.loop),
  };
  return official ? withoutDuplicateMaster(entry, official) : entry;
}

/**
 * Where a library already holds the official master as an added variation of the same name, that variation IS
 * variation 001: it is folded into the automatic original so it is listed once. Only a show-folder reference is
 * folded (the original finds the same file there by fingerprint); a person's own copy or chosen file is kept.
 */
function withoutDuplicateMaster(entry: PresetEntry, official: OfficialRecord): PresetEntry {
  if (!official.master) return entry;
  const same = (v: Variation) => v.source.kind === 'folder' && v.fingerprint === official.master!.fingerprint && v.label.toUpperCase() === official.master!.label.toUpperCase();
  const folded = entry.variations.find(same);
  if (!folded) return entry;
  return { ...entry, variations: entry.variations.filter((v) => !same(v)), activeId: entry.activeId && entry.variations.some((v) => v.id === entry.activeId && same(v)) ? null : entry.activeId, loop: entry.loop.mode === 'default' ? folded.loop : entry.loop };
}

export const activeVariation = (entry: PresetEntry | undefined): Variation | null => entry?.variations.find((v) => v.id === entry.activeId) ?? null;

export function moveVariation(entry: PresetEntry, id: string, delta: -1 | 1): PresetEntry {
  const from = entry.variations.findIndex((v) => v.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= entry.variations.length) return entry;
  const variations = [...entry.variations];
  [variations[from], variations[to]] = [variations[to], variations[from]];
  return { ...entry, variations };
}

/** Removing the on-air variation returns the preset to its automatic original; it never silently picks another. */
export function withoutVariation(entry: PresetEntry, id: string): PresetEntry {
  return { ...entry, variations: entry.variations.filter((v) => v.id !== id), activeId: entry.activeId === id ? null : entry.activeId };
}

/**
 * The next free preset number. `highWater` is the highest number ever used here, so a deleted preset's number is not
 * handed to a new one (old cue sets and preset looks refer to presets by number).
 */
export function nextPresetId(existing: readonly string[], highWater: number): string | null {
  const next = Math.max(highWater, 0, ...existing.map(Number)) + 1;
  return next > MAX_PRESETS ? null : String(next).padStart(3, '0');
}

/** A number the operator chose for a new preset. Official numbers and numbers in use are refused. */
export function checkNewPresetId(requested: string, existing: readonly string[], highWater: number): { ok: true; id: string; reused: boolean } | { ok: false; error: string } {
  if (!/^\d{1,3}$/.test(requested.trim()) || Number(requested) < 1) return { ok: false, error: `A preset number is 1 to ${MAX_PRESETS}.` };
  const id = requested.trim().padStart(3, '0');
  if (officialRecord(id)) return { ok: false, error: `SC-${id} is an official BEλR CUBZ preset.` };
  if (existing.includes(id)) return { ok: false, error: `SC-${id} is already in use.` };
  return { ok: true, id, reused: Number(id) <= highWater };
}

/** The added presets in a new order after moving one of them, as the order each should now record. */
export function reorderAdded(ids: readonly string[], presetId: string, delta: -1 | 1, first: number): Record<string, number> | null {
  const from = ids.indexOf(presetId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to], next[from]];
  return Object.fromEntries(next.map((id, i) => [id, first + i]));
}

export function copyPresetName(name: string, taken: readonly string[]): string {
  const base = name.replace(/ copy( \d+)?$/i, '');
  for (let n = 1; n <= MAX_PRESETS; n += 1) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const candidate = `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`;
    if (!taken.some((t) => t.toLowerCase() === candidate.toLowerCase())) return candidate;
  }
  return base.slice(0, MAX_NAME);
}

export type LoopContext = {
  /** What the preset prescribes: the folder manifest's overlap, else the catalogue's, else the current setting. */
  presetOverlapSec: number;
  presetNative: boolean;
  /** The operator's transport loop switch. */
  operatorLoop: boolean;
};

export function effectiveLoop(setting: LoopSetting, context: LoopContext): { loop: boolean; overlapSec: number; nativeLoop: boolean } {
  if (setting.mode === 'once') return { loop: false, overlapSec: 0, nativeLoop: false };
  if (setting.mode === 'native') return { loop: context.operatorLoop, overlapSec: context.presetOverlapSec, nativeLoop: true };
  if (setting.mode === 'crossfade') return { loop: context.operatorLoop, overlapSec: setting.overlapSec, nativeLoop: false };
  return { loop: context.operatorLoop, overlapSec: context.presetOverlapSec, nativeLoop: context.presetNative };
}

// ------------------------------------------------------------------ finding moved files again
export type Wanted = { key: string; bytes: number; fingerprint: string };
export type Found = { path: string; size: number };

/**
 * Matches missing variations to files by exact size, then by fingerprint (`fingerprintOf` reads only the first and
 * last MiB). Each file is fingerprinted at most once. Anything without a fingerprint is never matched by guesswork.
 */
export async function matchByContent(wanted: readonly Wanted[], files: readonly Found[], fingerprintOf: (path: string) => Promise<string | null>): Promise<Record<string, string>> {
  const bySize = new Map<number, string[]>();
  for (const file of files) bySize.set(file.size, [...(bySize.get(file.size) ?? []), file.path]);
  const prints = new Map<string, string | null>();
  const matches: Record<string, string> = {};
  for (const item of wanted) {
    if (!item.fingerprint) continue;
    for (const path of bySize.get(item.bytes) ?? []) {
      if (!prints.has(path)) prints.set(path, await fingerprintOf(path));
      if (prints.get(path) === item.fingerprint) { matches[item.key] = path; break; }
    }
  }
  return matches;
}

// ------------------------------------------------------------------ the library manifest (backup and restore)
export type LibraryFile = {
  kind: typeof LIBRARY_FILE_KIND;
  schema: 1;
  exportedAt: string;
  presets: PresetEntry[];
  /** Preset looks and transitions, by preset number. Validated again by the controller. */
  looks: Record<string, unknown>;
  /** Thumbnails as data URLs, keyed by preset number or `var-<variation id>`. Optional. */
  artwork: Record<string, string>;
};

const ARTWORK_KEY = /^(\d{3}|var-v-[a-z0-9-]{6,48})$/i;
const ARTWORK_DATA = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const variationThumbKey = (variationId: string): string => `var-${variationId}`;

export function serializeLibrary(entries: readonly PresetEntry[], looks: Record<string, unknown>, artwork: Record<string, string>, exportedAt: string): string {
  const file: LibraryFile = { kind: LIBRARY_FILE_KIND, schema: 1, exportedAt, presets: [...entries].sort((a, b) => a.presetId.localeCompare(b.presetId)), looks, artwork };
  return `${JSON.stringify(file, null, 1)}\n`;
}

export function parseLibraryFile(text: string): { ok: true; file: LibraryFile; skipped: string[] } | { ok: false; error: string } {
  if (text.length > MAX_LIBRARY_FILE_CHARS) return { ok: false, error: 'That file is too large to be a library manifest.' };
  let data: Partial<LibraryFile> | null;
  try { data = JSON.parse(text) as Partial<LibraryFile>; } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  if (!data || typeof data !== 'object' || data.kind !== LIBRARY_FILE_KIND || !Array.isArray(data.presets)) return { ok: false, error: 'That is not a Signal Control library manifest.' };
  if (data.schema !== 1) return { ok: false, error: 'That library was saved by a newer version of Signal Control.' };
  if (data.presets.length > MAX_PRESETS) return { ok: false, error: `A library holds at most ${MAX_PRESETS} presets.` };
  const presets: PresetEntry[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const raw of data.presets) {
    const entry = normalizeEntry(raw);
    if (!entry || seen.has(entry.presetId)) { skipped.push('a preset with a bad or repeated number'); continue; }
    seen.add(entry.presetId);
    const given = Array.isArray((raw as { variations?: unknown[] }).variations) ? (raw as { variations: unknown[] }).variations.length : 0;
    if (given > entry.variations.length) skipped.push(`${given - entry.variations.length} variation(s) of preset ${entry.presetId} that did not pass the checks`);
    presets.push(entry);
  }
  const looks = data.looks && typeof data.looks === 'object' ? data.looks : {};
  const artwork: Record<string, string> = {};
  for (const [key, value] of Object.entries(data.artwork && typeof data.artwork === 'object' ? data.artwork : {})) {
    if (ARTWORK_KEY.test(key) && typeof value === 'string' && value.length <= MAX_ARTWORK_CHARS && ARTWORK_DATA.test(value)) artwork[key] = value;
    else skipped.push('an artwork item that is not a small JPEG, PNG or WebP');
  }
  return { ok: true, file: { kind: LIBRARY_FILE_KIND, schema: 1, exportedAt: clean(data.exportedAt, 40), presets, looks, artwork }, skipped };
}
