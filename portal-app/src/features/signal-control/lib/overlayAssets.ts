// The overlay library's model: artwork with variations and categories, saved overlay configurations, and the bundle
// file used to move both between machines. Everything read from storage or from a file is rebuilt value by value.
// Pure — unit-tested in tests/security/signalControlOverlays.test.mjs.
import { CLOUD_PATH } from './cloudAccess';
import { ASSET_ID, VARIATION_ID, normalizeOverlays, type OverlayItem } from './graphics.ts';
import { safeRelativePath } from './mediaManifest.ts';

export const SUGGESTED_CATEGORIES = ['Branding', 'Atmosphere', 'Geometry', 'Holographic', 'Textures', 'Typography', 'Other'] as const;
export const ASSET_KINDS = ['image', 'animation', 'video'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'video/webm', 'video/mp4', 'video/quicktime'] as const;

/** Where a variation's bytes are. Nothing here is ever substituted silently: a missing file is reported as missing. */
export type AssetSource =
  /** A copy kept in this browser: works offline and after restarts with no permission prompt. */
  | { kind: 'copy'; blobId: string }
  /** A file inside the linked show folder, by its path there. */
  | { kind: 'folder'; path: string }
  /** An object already in the private cloud bucket. */
  | { kind: 'cloud'; path: string }
  /** Artwork imported before the overlay library existed, still in its original place. */
  | { kind: 'legacy'; key: string };

export type AssetVariation = {
  id: string;
  label: string;
  fileName: string;
  mime: string;
  kind: AssetKind;
  bytes: number;
  width: number;
  height: number;
  /** Length of one pass of an animation or video; 0 for a still picture. */
  durationSec: number;
  frames: number;
  fingerprint: string;
  source: AssetSource;
  addedAt: string;
};

export type OverlayAsset = { id: string; name: string; category: string; variations: AssetVariation[]; activeId: string; order: number; addedAt: string };

export const MAX_ASSETS = 500;
export const MAX_ASSET_VARIATIONS = 30;
const MAX_NAME = 60;
const MAX_CATEGORY = 30;

const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);
const count = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, v) : 0);
const BLOB_ID = /^blob-[a-z0-9-]{4,60}$/;
const LEGACY_KEY = ASSET_ID;

export const cleanCategory = (v: unknown): string => text(v, MAX_CATEGORY, 'Other');

export function normalizeSource(raw: unknown): AssetSource | null {
  const s = raw as { kind?: unknown; blobId?: unknown; path?: unknown; key?: unknown } | null;
  if (!s || typeof s !== 'object') return null;
  if (s.kind === 'copy' && typeof s.blobId === 'string' && BLOB_ID.test(s.blobId)) return { kind: 'copy', blobId: s.blobId };
  if (s.kind === 'folder' && typeof s.path === 'string' && safeRelativePath(s.path)) return { kind: 'folder', path: s.path };
  if (s.kind === 'cloud' && typeof s.path === 'string' && CLOUD_PATH.test(s.path)) return { kind: 'cloud', path: s.path };
  if (s.kind === 'legacy' && typeof s.key === 'string' && LEGACY_KEY.test(s.key)) return { kind: 'legacy', key: s.key };
  return null;
}

export function normalizeVariation(raw: unknown): AssetVariation | null {
  const v = raw as Partial<AssetVariation> | null;
  if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !VARIATION_ID.test(v.id)) return null;
  const source = normalizeSource(v.source);
  if (!source || !(ASSET_MIMES as readonly string[]).includes(v.mime as string)) return null;
  const mime = v.mime as string;
  const kind: AssetKind = mime.startsWith('video/') ? 'video' : v.kind === 'animation' && mime !== 'image/svg+xml' && mime !== 'image/jpeg' ? 'animation' : 'image';
  return {
    id: v.id, label: text(v.label, MAX_NAME, 'Original'), fileName: text(v.fileName, 120, 'artwork').replace(/[\\/]/g, '_'), mime, kind,
    bytes: count(v.bytes, 1e11), width: count(v.width, 20_000), height: count(v.height, 20_000), durationSec: count(v.durationSec, 36_000), frames: Math.round(count(v.frames, 100_000)),
    fingerprint: typeof v.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(v.fingerprint) ? v.fingerprint : '', source, addedAt: text(v.addedAt, 40),
  };
}

export function normalizeAsset(raw: unknown): OverlayAsset | null {
  const a = raw as Partial<OverlayAsset> | null;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !ASSET_ID.test(a.id)) return null;
  const seen = new Set<string>();
  const variations: AssetVariation[] = [];
  for (const entry of Array.isArray(a.variations) ? a.variations.slice(0, MAX_ASSET_VARIATIONS) : []) {
    const v = normalizeVariation(entry);
    if (v && !seen.has(v.id)) { seen.add(v.id); variations.push(v); }
  }
  if (!variations.length) return null;
  return {
    id: a.id, name: text(a.name, MAX_NAME, variations[0].fileName), category: cleanCategory(a.category), variations,
    activeId: variations.some((v) => v.id === a.activeId) ? (a.activeId as string) : variations[0].id,
    order: typeof a.order === 'number' && Number.isFinite(a.order) ? a.order : 0, addedAt: text(a.addedAt, 40),
  };
}

export const sortAssets = (assets: readonly OverlayAsset[]): OverlayAsset[] => [...assets].sort((a, b) => a.order - b.order || a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id));

/** The variation an overlay shows: the one it names, else the one chosen in the library. */
export function variationFor(asset: OverlayAsset | undefined, variationId?: string): AssetVariation | null {
  if (!asset) return null;
  return asset.variations.find((v) => v.id === variationId) ?? (variationId ? null : asset.variations.find((v) => v.id === asset.activeId) ?? asset.variations[0] ?? null);
}

/** "Name", "Name 2", "Name 3"… */
export function uniqueName(wanted: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const base = wanted.trim().slice(0, MAX_NAME) || 'Untitled';
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) {
    const candidate = `${base.slice(0, MAX_NAME - 5)} ${i}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** A copy of an asset with new ids. Copied bytes are shared, not duplicated on disk. */
export function duplicateAsset(asset: OverlayAsset, newAssetId: string, newVariationId: () => string, name: string, order: number, now: string): OverlayAsset {
  const ids = new Map(asset.variations.map((v) => [v.id, newVariationId()]));
  return { ...asset, id: newAssetId, name, order, addedAt: now, activeId: ids.get(asset.activeId)!, variations: asset.variations.map((v) => ({ ...v, id: ids.get(v.id)!, source: { ...v.source } })) };
}

/** Stored byte keys still in use, so removing or replacing never deletes bytes something else shows. */
export function blobsInUse(assets: readonly OverlayAsset[]): Set<string> {
  return new Set(assets.flatMap((a) => a.variations.flatMap((v) => (v.source.kind === 'copy' ? [v.source.blobId] : []))));
}

export const withoutAsset = (items: readonly OverlayItem[], assetId: string): OverlayItem[] => items.filter((o) => o.assetId !== assetId);
/** Overlays that named a removed variation fall back to the library's chosen one. */
export const withoutAssetVariation = (items: readonly OverlayItem[], assetId: string, variationId: string): OverlayItem[] =>
  items.map((o) => (o.assetId === assetId && o.variationId === variationId ? { ...o, variationId: undefined } : o));

export const referencedAssets = (items: readonly OverlayItem[]): { assetId: string; variationId: string }[] =>
  items.flatMap((o) => (o.assetId ? [{ assetId: o.assetId, variationId: o.variationId ?? '' }] : []));

// ---------------------------------------------------------------- saved configurations
export type OverlayConfig = { id: string; name: string; category: string; items: OverlayItem[]; quickSlot: number | null; createdAt: string; updatedAt: string };
export const MAX_CONFIGS = 200;
const CONFIG_ID = /^oc-[a-z0-9-]{4,40}$/;

export function normalizeConfig(raw: unknown): OverlayConfig | null {
  const c = raw as Partial<OverlayConfig> | null;
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !CONFIG_ID.test(c.id)) return null;
  const slot = c.quickSlot;
  return {
    id: c.id, name: text(c.name, MAX_NAME, 'Untitled'), category: cleanCategory(c.category), items: normalizeOverlays(c.items),
    quickSlot: typeof slot === 'number' && Number.isInteger(slot) && slot >= 1 && slot <= 8 ? slot : null, createdAt: text(c.createdAt, 40), updatedAt: text(c.updatedAt, 40),
  };
}

/** One configuration per quick key: giving a key to one takes it from whichever had it. Returns only what changed. */
export function withQuickSlot(configs: readonly OverlayConfig[], id: string, slot: number | null): OverlayConfig[] {
  return configs.flatMap((c) => (c.id === id ? [{ ...c, quickSlot: slot }] : slot !== null && c.quickSlot === slot ? [{ ...c, quickSlot: null }] : []));
}

// ---------------------------------------------------------------- the bundle file
// A short text header, a JSON manifest, then the artwork bytes one after another. The bytes are never turned into
// text, so saving or reading a large bundle cannot stall the show: slicing a file costs nothing.
export const BUNDLE_MAGIC = 'SIGNAL-CONTROL-OVERLAYS\n';
export const BUNDLE_KIND = 'signal-control.overlays';
export const MAX_MANIFEST_BYTES = 4_000_000;
export const MAX_BUNDLE_BYTES = 800_000_000;
const LENGTH_DIGITS = 10;

export type Embedded = { offset: number; length: number };
export type BundleVariation = AssetVariation & { embedded?: Embedded };
export type BundleAsset = Omit<OverlayAsset, 'variations'> & { variations: BundleVariation[] };
export type BundleManifest = { kind: typeof BUNDLE_KIND; schema: 1; exportedAt: string; configs: OverlayConfig[]; assets: BundleAsset[]; assignments: Record<string, OverlayItem[]> };

export function encodeBundle(manifest: BundleManifest, parts: Blob[]): Blob {
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  return new Blob([BUNDLE_MAGIC, `${String(json.length).padStart(LENGTH_DIGITS, '0')}\n`, json, ...parts], { type: 'application/octet-stream' });
}

export type ParsedBundle = { manifest: BundleManifest; dataStart: number; skipped: string[] };

export async function readBundle(file: Blob): Promise<{ ok: true; bundle: ParsedBundle } | { ok: false; error: string }> {
  const refuse = (error: string) => ({ ok: false as const, error });
  const headLength = BUNDLE_MAGIC.length + LENGTH_DIGITS + 1;
  if (file.size > MAX_BUNDLE_BYTES) return refuse('That bundle is larger than 800 MB.');
  const head = await file.slice(0, headLength).text();
  const length = Number(head.slice(BUNDLE_MAGIC.length, BUNDLE_MAGIC.length + LENGTH_DIGITS));
  if (!head.startsWith(BUNDLE_MAGIC) || !Number.isInteger(length) || length <= 0) return refuse('That file is not a Signal Control overlay bundle.');
  if (length > MAX_MANIFEST_BYTES || headLength + length > file.size) return refuse('The bundle’s contents list is damaged.');
  let data: Record<string, unknown>;
  try { data = JSON.parse(await file.slice(headLength, headLength + length).text()) as Record<string, unknown>; } catch { return refuse('The bundle’s contents list is damaged.'); }
  if (!data || data.kind !== BUNDLE_KIND) return refuse('That file is not a Signal Control overlay bundle.');
  if (data.schema !== 1) return refuse('This bundle was made by a newer version of Signal Control.');
  const dataStart = headLength + length;
  const available = file.size - dataStart;
  const skipped: string[] = [];

  const assets: BundleAsset[] = [];
  for (const raw of (Array.isArray(data.assets) ? data.assets : []).slice(0, MAX_ASSETS)) {
    const asset = normalizeAsset(raw);
    if (!asset) { skipped.push('an asset that could not be read'); continue; }
    const rawVariations = (raw as { variations?: unknown[] }).variations ?? [];
    const variations: BundleVariation[] = asset.variations.map((v) => {
      const e = (rawVariations.find((r) => (r as { id?: unknown })?.id === v.id) as { embedded?: Partial<Embedded> } | undefined)?.embedded;
      if (!e) return v;
      const fits = Number.isInteger(e.offset) && Number.isInteger(e.length) && e.offset! >= 0 && e.length! > 0 && e.offset! + e.length! <= available;
      if (!fits) skipped.push(`the artwork inside “${asset.name}” (the bundle is cut short)`);
      return fits ? { ...v, embedded: { offset: e.offset!, length: e.length! } } : v;
    });
    assets.push({ ...asset, variations });
  }
  const configs = (Array.isArray(data.configs) ? data.configs : []).slice(0, MAX_CONFIGS).flatMap((raw) => {
    const config = normalizeConfig(raw);
    if (!config) skipped.push('a configuration that could not be read');
    return config ? [config] : [];
  });
  const assignments: Record<string, OverlayItem[]> = {};
  const rawAssignments = data.assignments && typeof data.assignments === 'object' ? (data.assignments as Record<string, unknown>) : {};
  for (const [id, items] of Object.entries(rawAssignments).slice(0, 999)) if (/^\d{3}$/.test(id) && Array.isArray(items)) assignments[id] = normalizeOverlays(items);
  return { ok: true, bundle: { manifest: { kind: BUNDLE_KIND, schema: 1, exportedAt: text(data.exportedAt, 40), configs, assets, assignments }, dataStart, skipped } };
}

export type ImportPlan = {
  /** Assets to add, with their final ids. */
  assets: BundleAsset[];
  configs: OverlayConfig[];
  assignments: Record<string, OverlayItem[]>;
  /** Already here, identical: reused, not added again. */
  reusedAssets: number;
  reusedConfigs: number;
};

const sameArtwork = (a: OverlayAsset, b: OverlayAsset) => a.variations.length === b.variations.length && a.variations.every((v, i) => v.id === b.variations[i].id && v.fingerprint !== '' && v.fingerprint === b.variations[i].fingerprint);

/** Importing only ever adds. Something that differs from what is here under the same id arrives as a separate copy. */
export function planImport(manifest: BundleManifest, existingAssets: readonly OverlayAsset[], existingConfigs: readonly OverlayConfig[], newId: (prefix: 'gfx' | 'oc' | 'av') => string): ImportPlan {
  const remap = new Map<string, { assetId: string; variations: Map<string, string> }>();
  const assets: BundleAsset[] = [];
  let reusedAssets = 0;
  const names = existingAssets.map((a) => a.name);
  let order = existingAssets.reduce((n, a) => Math.max(n, a.order), 0);
  for (const asset of manifest.assets) {
    const present = existingAssets.find((a) => a.id === asset.id);
    if (present && sameArtwork(present, asset)) { reusedAssets += 1; continue; }
    const id = present ? newId('gfx') : asset.id;
    const variations = new Map(asset.variations.map((v) => [v.id, present ? newId('av') : v.id]));
    remap.set(asset.id, { assetId: id, variations });
    const name = uniqueName(asset.name, names);
    names.push(name);
    order += 1;
    assets.push({ ...asset, id, name, order, activeId: variations.get(asset.activeId)!, variations: asset.variations.map((v) => ({ ...v, id: variations.get(v.id)! })) });
  }
  const rewrite = (items: OverlayItem[]) => items.map((item) => {
    const to = item.assetId ? remap.get(item.assetId) : undefined;
    return to ? { ...item, assetId: to.assetId, variationId: item.variationId ? to.variations.get(item.variationId) : undefined } : item;
  });
  const configs: OverlayConfig[] = [];
  let reusedConfigs = 0;
  const configNames = existingConfigs.map((c) => c.name);
  const usedSlots = new Set(existingConfigs.flatMap((c) => (c.quickSlot ? [c.quickSlot] : [])));
  for (const config of manifest.configs) {
    const items = rewrite(config.items);
    const present = existingConfigs.find((c) => c.id === config.id);
    if (present && present.name === config.name && JSON.stringify(present.items) === JSON.stringify(items)) { reusedConfigs += 1; continue; }
    const name = uniqueName(config.name, configNames);
    configNames.push(name);
    // A quick key already in use here keeps its current job.
    const quickSlot = config.quickSlot && !usedSlots.has(config.quickSlot) ? config.quickSlot : null;
    if (quickSlot) usedSlots.add(quickSlot);
    configs.push({ ...config, id: present ? newId('oc') : config.id, name, items, quickSlot });
  }
  return { assets, configs, assignments: Object.fromEntries(Object.entries(manifest.assignments).map(([id, items]) => [id, rewrite(items)])), reusedAssets, reusedConfigs };
}
