// The Universal Visual Asset Library: ONE record per piece of media, whatever it is used for.
//
// What it is NOT: another copy of the media. Cinematic presets (lib/assetLibrary.ts) and graphic overlays
// (lib/overlayAssets.ts) already keep their own records, and both identify a file by the same SHA-256 fingerprint of the
// original. This module is the index above them. A record says what the media is and where its bytes live; where those
// bytes are shared (one file in the shared pool, or one path in the linked folder) every role points at the same bytes.
//
// Pure: no browser APIs. Unit-tested in tests/security/signalControlUniversal.test.mjs.

export const UNIVERSAL_SCHEMA = 1;
export const MAX_UNIVERSAL_ASSETS = 5000;

export const ROLES = ['cinematic', 'variation', 'overlay', 'background', 'foreground', 'atmosphere', 'branding', 'reactive', 'transition', 'cue'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  cinematic: 'Cinematic preset', variation: 'Cinematic variation', overlay: 'Graphic overlay', background: 'Background layer', foreground: 'Foreground layer',
  atmosphere: 'Atmospheric texture', branding: 'Branding element', reactive: 'Audio-reactive visual', transition: 'Transition', cue: 'Performance cue asset',
};
/** The words on the action buttons. */
export const ROLE_ACTIONS: Record<Role, string> = {
  cinematic: 'Use as cinematic', variation: 'Use as variation', overlay: 'Use as overlay', background: 'Use as background', foreground: 'Use as foreground',
  atmosphere: 'Use as atmospheric texture', branding: 'Use as branding', reactive: 'Use as reactive visual', transition: 'Use as transition', cue: 'Use as cue asset',
};
/** The words on the placement menu (what happens now, as opposed to what an asset is registered for). */
export const PLACE_ACTIONS: Record<Role, string> = {
  cinematic: 'Play as cinematic', variation: 'Add as a variation', overlay: 'Place as overlay', background: 'Place as background', foreground: 'Place as foreground',
  atmosphere: 'Place as atmosphere', branding: 'Place as branding', reactive: 'Place as reactive visual', transition: 'Set as transition', cue: 'Set as cue asset',
};

export type MediaKind = 'still' | 'animation' | 'video' | 'vector';
/** The formats the library takes, by what the file says it is (never by its name). */
export const ACCEPTED_MIMES = ['image/gif', 'image/webp', 'image/png', 'image/jpeg', 'image/svg+xml', 'video/webm', 'video/mp4', 'video/quicktime'] as const;

/** Where the bytes are. Only 'pool', 'folder', 'preset' and 'overlay' share bytes with other places; 'session' lives for this tab. */
export type SourceRef =
  | { origin: 'pool'; name: string }
  | { origin: 'folder'; path: string }
  | { origin: 'preset'; presetId: string; variationId: string }
  | { origin: 'overlay'; assetId: string; variationId: string }
  | { origin: 'session' };

export type License = { source: string; licence: string; notes: string };

export type PlaybackCopy = { fingerprint: string; poolName: string; bytes: number; profile: string; width: number; height: number; hasAlpha: boolean };
const cleanPlayback = (v: unknown): PlaybackCopy | undefined => {
  const p = v as Partial<PlaybackCopy> | null;
  if (!p || typeof p !== 'object' || typeof p.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(p.fingerprint) || typeof p.poolName !== 'string' || !/^ua-[0-9a-f]{40}\.[a-z0-9]{2,5}$/.test(p.poolName)) return undefined;
  return { fingerprint: p.fingerprint, poolName: p.poolName, bytes: num(p.bytes, 1e12), profile: text(p.profile, 40), width: num(p.width, 30_000), height: num(p.height, 30_000), hasAlpha: p.hasAlpha === true };
};

export type UniversalAsset = {
  id: string;
  name: string;
  fileName: string;
  mime: string;
  mediaKind: MediaKind;
  bytes: number;
  width: number;
  height: number;
  /** One pass of an animation or video; 0 for a still. */
  durationSec: number;
  frames: number;
  hasAlpha: boolean;
  /** SHA-256 of the original file, hex. The identity of the media across every store, device and backup. */
  fingerprint: string;
  source: SourceRef;
  /** Where the file is inside a library folder, `/` separated, never absolute. Travels between computers. */
  relativePath: string;
  category: string;
  tags: string[];
  favorite: boolean;
  /** Names of the operator's own collections. */
  collections: string[];
  /**
   * What this asset has been enabled for. Persisted, so every section of the workstation can list it by role. A role is
   * added when the operator switches it on at import, uses the asset in that role, or repairs the roles of an older asset.
   */
  roles: Role[];
  /**
   * The video this animated picture plays from in overlay-type roles (see needsPlaybackCopy in mediaLimits). It is a second,
   * smaller file in the shared pool made from the original, which is never changed. Absent when the picture plays as it is.
   */
  playback?: PlaybackCopy;
  license: License;
  addedAt: string;
  updatedAt: string;
  usedAt: string;
};

export const ASSET_ID = /^ua-[a-z0-9-]{4,40}$/;
export const MAX_NAME = 80;
export const MAX_CATEGORY = 40;
export const MAX_TAGS = 12;
export const MAX_TAG = 30;
export const MAX_COLLECTIONS = 12;

const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);
const num = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, v) : 0);
const SAFE_PATH = (p: string): boolean => p.length > 0 && p.length < 400 && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '' || s === '.' || s === '..');
export const safeRelative = (p: unknown): p is string => typeof p === 'string' && SAFE_PATH(p);
const POOL_NAME = /^ua-[0-9a-f]{40}\.[a-z0-9]{2,5}$/;
export const isPoolName = (name: unknown): name is string => typeof name === 'string' && POOL_NAME.test(name);

export function normalizeSource(raw: unknown): SourceRef | null {
  const s = raw as { origin?: unknown; name?: unknown; path?: unknown; presetId?: unknown; variationId?: unknown; assetId?: unknown } | null;
  if (!s || typeof s !== 'object') return null;
  if (s.origin === 'pool' && isPoolName(s.name)) return { origin: 'pool', name: s.name };
  if (s.origin === 'folder' && safeRelative(s.path)) return { origin: 'folder', path: s.path };
  if (s.origin === 'preset' && typeof s.presetId === 'string' && /^\d{3}$/.test(s.presetId) && typeof s.variationId === 'string' && s.variationId.length < 60) return { origin: 'preset', presetId: s.presetId, variationId: s.variationId };
  if (s.origin === 'overlay' && typeof s.assetId === 'string' && s.assetId.length < 60 && typeof s.variationId === 'string' && s.variationId.length < 60) return { origin: 'overlay', assetId: s.assetId, variationId: s.variationId };
  if (s.origin === 'session') return { origin: 'session' };
  return null;
}

export const mediaKindOf = (mime: string, animated: boolean): MediaKind =>
  mime === 'image/svg+xml' ? 'vector' : mime.startsWith('video/') ? 'video' : animated ? 'animation' : 'still';

const cleanTags = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((t): t is string => typeof t === 'string').map((t) => t.trim().toLowerCase().slice(0, MAX_TAG)).filter(Boolean))].slice(0, MAX_TAGS);
const cleanRoles = (v: unknown): Role[] => [...new Set((Array.isArray(v) ? v : []).filter((r): r is Role => (ROLES as readonly string[]).includes(r as string)))];
const cleanCollections = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((t): t is string => typeof t === 'string').map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, MAX_COLLECTIONS);

/** A record from storage, a backup or another computer: anything unusable is repaired or refused, never trusted. */
export function normalizeAsset(raw: unknown): UniversalAsset | null {
  const a = raw as Partial<UniversalAsset> | null;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !ASSET_ID.test(a.id)) return null;
  const source = normalizeSource(a.source);
  if (!source || !(ACCEPTED_MIMES as readonly string[]).includes(a.mime as string)) return null;
  const mime = a.mime as string;
  const kind: MediaKind = mime === 'image/svg+xml' ? 'vector' : mime.startsWith('video/') ? 'video' : a.mediaKind === 'animation' && mime !== 'image/jpeg' ? 'animation' : 'still';
  const lic = (a.license && typeof a.license === 'object' ? a.license : {}) as Partial<License>;
  const added = text(a.addedAt, 40);
  return {
    id: a.id, name: text(a.name, MAX_NAME, text(a.fileName, 120, 'Untitled')), fileName: text(a.fileName, 160, 'media').replace(/[\\/]/g, '_'), mime, mediaKind: kind,
    bytes: num(a.bytes, 1e12), width: num(a.width, 30_000), height: num(a.height, 30_000), durationSec: num(a.durationSec, 86_400), frames: Math.round(num(a.frames, 1_000_000)),
    hasAlpha: a.hasAlpha === true, fingerprint: typeof a.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(a.fingerprint) ? a.fingerprint : '',
    source, relativePath: safeRelative(a.relativePath) ? a.relativePath : source.origin === 'folder' ? source.path : '',
    category: text(a.category, MAX_CATEGORY, 'Uncategorized'), tags: cleanTags(a.tags), favorite: a.favorite === true, collections: cleanCollections(a.collections), roles: cleanRoles(a.roles),
    ...(cleanPlayback(a.playback) ? { playback: cleanPlayback(a.playback) } : {}),
    license: { source: text(lic.source, 200), licence: text(lic.licence, 120), notes: text(lic.notes, 600) },
    addedAt: added, updatedAt: text(a.updatedAt, 40, added), usedAt: text(a.usedAt, 40),
  };
}

// ------------------------------------------------------------------ what a piece of media may be used for
/** Which roles an asset can take, and for the others, why not (shown on the disabled action). */
export function roleSupport(a: Pick<UniversalAsset, 'mediaKind' | 'durationSec' | 'mime' | 'bytes' | 'width' | 'height'>, role: Role): { ok: true } | { ok: false; why: string } {
  const full = a.mediaKind !== 'vector';
  switch (role) {
    case 'cinematic':
    case 'variation':
      if (!full) return { ok: false, why: 'An SVG is a vector drawing, not a picture or video that can play as a cinematic. Use it as an overlay, background, foreground, atmospheric texture or branding.' };
      if (a.mime === 'image/jpeg' || a.mediaKind === 'still') return { ok: true };
      return { ok: true };
    case 'transition':
      if (a.mediaKind === 'still' || a.mediaKind === 'vector') return { ok: false, why: 'A transition needs movement: choose an animation or a video.' };
      if (a.durationSec > 12) return { ok: false, why: 'A transition plays once between presets and may last at most 12 seconds.' };
      return { ok: true };
    default:
      return { ok: true };
  }
}
export const compatibleRoles = (a: Parameters<typeof roleSupport>[0]): Role[] => ROLES.filter((r) => roleSupport(a, r).ok);

/** The compositor layer an overlay-type role is drawn on (see lib/graphics.ts OVERLAY_HOSTS). */
export const HOST_FOR_ROLE: Partial<Record<Role, 'L1' | 'L3' | 'L4' | 'L5'>> = { background: 'L1', atmosphere: 'L3', foreground: 'L4', overlay: 'L4', branding: 'L5', reactive: 'L3', transition: 'L4', cue: 'L4' };

/** The roles an asset can be browsed under: the ones recorded on it, plus the ones its uses show. Never fewer than either. */
export const rolesOf = (asset: Pick<UniversalAsset, 'roles'>, used: ReadonlySet<Role> = new Set()): Set<Role> => new Set([...asset.roles, ...used]);

/** Animated media (and only that) is what the animation placement and the animation browser deal in. */
export const isAnimated = (a: Pick<UniversalAsset, 'mediaKind' | 'durationSec'>): boolean => a.mediaKind === 'animation' || a.mediaKind === 'video';

// ------------------------------------------------------------------ usage and protection
/** What the rest of Signal Control holds right now, handed in by the caller so that this module stays pure. */
export type UsageSnapshot = {
  /** Every cinematic variation, with the preset it belongs to. */
  variations: { presetId: string; presetName: string; variationId: string; fingerprint: string; storageName?: string }[];
  /** Every overlay artwork variation. */
  overlayVariations: { assetId: string; assetName: string; variationId: string; fingerprint: string; blobId?: string }[];
  /** Every overlay instance that shows artwork, wherever it lives (live stack, a preset's own overlays, a saved configuration). */
  instances: { where: string; itemId: string; name: string; assetId: string; role?: string }[];
  /** Saved visual configurations and performance banks that name the asset. */
  configurations: { id: string; name: string; assetIds: string[]; /** The media a saved look names, by file identity (a look is portable, so it does not name this computer's ids). */ fingerprints?: string[] }[];
};

export type Usage = { kind: 'cinematic' | 'overlay-artwork' | 'overlay-instance' | 'configuration'; label: string; where?: string };

/** Everything that uses this media, found by its fingerprint (and by shared storage name), so a copy imported twice is still seen. */
export function usageOf(asset: Pick<UniversalAsset, 'id' | 'fingerprint' | 'source'> & { playback?: { fingerprint: string } }, snap: UsageSnapshot): Usage[] {
  const out: Usage[] = [];
  const poolName = asset.source.origin === 'pool' ? asset.source.name : '';
  // The video an animated picture plays from is the same media for every purpose of "what uses this".
  const sameFile = (fp: string) => fp !== '' && (fp === asset.fingerprint || fp === asset.playback?.fingerprint);
  for (const v of snap.variations) if (sameFile(v.fingerprint) || (poolName && v.storageName === poolName)) out.push({ kind: 'cinematic', label: `Preset ${v.presetId} ${v.presetName}`, where: v.variationId });
  const artworkIds = new Set<string>();
  for (const o of snap.overlayVariations) if (sameFile(o.fingerprint)) { artworkIds.add(o.assetId); out.push({ kind: 'overlay-artwork', label: `Overlay artwork “${o.assetName}”`, where: o.variationId }); }
  for (const i of snap.instances) if (artworkIds.has(i.assetId)) out.push({ kind: 'overlay-instance', label: `${i.name}${i.role ? ` (${i.role})` : ''}`, where: i.where });
  for (const c of snap.configurations) if (c.assetIds.includes(asset.id) || (asset.fingerprint !== '' && c.fingerprints?.includes(asset.fingerprint))) out.push({ kind: 'configuration', label: c.name });
  return out;
}

/** An asset that something uses is never removed by accident. */
export function removalCheck(usage: readonly Usage[]): { allowed: boolean; reason: string } {
  if (!usage.length) return { allowed: true, reason: '' };
  const names = usage.slice(0, 4).map((u) => u.label).join(', ');
  return { allowed: false, reason: `It is used by ${usage.length} thing${usage.length === 1 ? '' : 's'} (${names}${usage.length > 4 ? ', …' : ''}). Remove those first; the media itself is never deleted from here.` };
}

// ------------------------------------------------------------------ duplicates
/** Groups of records that are the same file (same fingerprint). Longer than one means duplicate storage or records. */
export function duplicateGroups(assets: readonly Pick<UniversalAsset, 'id' | 'fingerprint' | 'bytes' | 'source'>[]): { fingerprint: string; ids: string[]; bytes: number; sharedStorage: boolean }[] {
  const by = new Map<string, typeof assets[number][]>();
  for (const a of assets) if (a.fingerprint) by.set(a.fingerprint, [...(by.get(a.fingerprint) ?? []), a]);
  return [...by.entries()].filter(([, list]) => list.length > 1).map(([fingerprint, list]) => ({
    fingerprint, ids: list.map((a) => a.id), bytes: list[0].bytes,
    // Records that point at the same pool file or the same folder path cost one copy of storage.
    sharedStorage: new Set(list.map((a) => (a.source.origin === 'pool' ? `p:${a.source.name}` : a.source.origin === 'folder' ? `f:${a.source.path}` : `x:${a.id}`))).size === 1,
  }));
}

// ------------------------------------------------------------------ browsing
export const COLLECTIONS = ['all', 'cinematics', 'animated', 'overlays', 'atmospheres', 'backgrounds', 'foregrounds', 'branding', 'reactive', 'transitions', 'favorites', 'recently-imported', 'recently-used', 'missing'] as const;
export type Collection = (typeof COLLECTIONS)[number];
export const COLLECTION_LABELS: Record<Collection, string> = {
  all: 'All assets', cinematics: 'Cinematics', animated: 'Animated media', overlays: 'Graphic overlays', atmospheres: 'Atmospheres', backgrounds: 'Backgrounds', foregrounds: 'Foregrounds',
  branding: 'Branding', reactive: 'Reactive visuals', transitions: 'Transitions', favorites: 'Favorites', 'recently-imported': 'Recently imported', 'recently-used': 'Recently used', missing: 'Missing media',
};

export type Facts = { roles: ReadonlySet<Role>; missing: boolean };
export type Query = { text: string; collection: Collection | `mine:${string}`; category: string; kind: MediaKind | 'all'; sort: 'name' | 'added' | 'used' | 'size' | 'duration'; descending: boolean };
export const EMPTY_QUERY: Query = { text: '', collection: 'all', category: 'all', kind: 'all', sort: 'added', descending: true };
const RECENT = 24;

/** `facts` says, per asset, which roles it is used in and whether its media is missing (both are computed outside). */
export function browse(assets: readonly UniversalAsset[], facts: (a: UniversalAsset) => Facts, q: Query): UniversalAsset[] {
  const text = q.text.trim().toLowerCase();
  let list = assets.filter((a) => {
    if (q.category !== 'all' && a.category !== q.category) return false;
    if (q.kind !== 'all' && a.mediaKind !== q.kind) return false;
    if (text && ![a.name, a.fileName, a.category, a.license.source, ...a.tags].some((s) => s.toLowerCase().includes(text))) return false;
    const f = facts(a);
    switch (q.collection) {
      case 'all': return true;
      case 'cinematics': return f.roles.has('cinematic') || f.roles.has('variation');
      case 'animated': return a.mediaKind === 'animation' || a.mediaKind === 'video';
      case 'overlays': return f.roles.has('overlay');
      case 'atmospheres': return f.roles.has('atmosphere');
      case 'backgrounds': return f.roles.has('background');
      case 'foregrounds': return f.roles.has('foreground');
      case 'branding': return f.roles.has('branding');
      case 'reactive': return f.roles.has('reactive');
      case 'transitions': return f.roles.has('transition');
      case 'favorites': return a.favorite;
      case 'missing': return f.missing;
      case 'recently-imported':
      case 'recently-used': return true;
      default: return q.collection.startsWith('mine:') && a.collections.includes(q.collection.slice(5));
    }
  });
  if (q.collection === 'recently-imported') list = [...list].sort((a, b) => b.addedAt.localeCompare(a.addedAt)).slice(0, RECENT);
  else if (q.collection === 'recently-used') list = [...list].filter((a) => a.usedAt).sort((a, b) => b.usedAt.localeCompare(a.usedAt)).slice(0, RECENT);
  const key = (a: UniversalAsset): string | number => (q.sort === 'name' ? a.name.toLowerCase() : q.sort === 'size' ? a.bytes : q.sort === 'duration' ? a.durationSec : q.sort === 'used' ? a.usedAt : a.addedAt);
  const sign = q.descending ? -1 : 1;
  return [...list].sort((a, b) => { const x = key(a); const y = key(b); return (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id)) * sign; });
}

/** Names that do not clash: "Name", "Name 2", … */
export function uniqueName(wanted: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const base = wanted.trim().slice(0, MAX_NAME) || 'Untitled';
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i += 1) { const c = `${base.slice(0, MAX_NAME - 6)} ${i}`; if (!used.has(c.toLowerCase())) return c; }
}

/** A readable name from a file name: "neon_rain-02.gif" → "Neon rain 02". Never empty. */
export function descriptiveName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // A bare identifier (a UUID, a camera number) stays as it is: guessing would make it worse.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(stem) || /^[0-9a-f]{16,}$/i.test(stem)) return stem.slice(0, MAX_NAME);
  const spaced = stem.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  return (spaced ? spaced[0].toUpperCase() + spaced.slice(1) : 'Untitled').slice(0, MAX_NAME);
}

export function newAssetId(random: () => string = () => crypto.randomUUID()): string { return `ua-${random().replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 16)}`; }

// ------------------------------------------------------------------ storage report
export type StorageReport = {
  assets: number;
  /** Bytes of media the records describe, counting each shared file once. */
  distinctBytes: number;
  /** Bytes that would be saved by sharing the copies that are stored more than once. */
  duplicateBytes: number;
  byOrigin: Record<SourceRef['origin'], { count: number; bytes: number }>;
};

export function storageReport(assets: readonly UniversalAsset[]): StorageReport {
  const byOrigin: StorageReport['byOrigin'] = { pool: { count: 0, bytes: 0 }, folder: { count: 0, bytes: 0 }, preset: { count: 0, bytes: 0 }, overlay: { count: 0, bytes: 0 }, session: { count: 0, bytes: 0 } };
  const seen = new Set<string>();
  let distinct = 0;
  for (const a of assets) {
    byOrigin[a.source.origin].count += 1;
    const key = a.source.origin === 'pool' ? `p:${a.source.name}` : a.source.origin === 'folder' ? `f:${a.source.path}` : `x:${a.id}`;
    if (!seen.has(key)) { seen.add(key); distinct += a.bytes; byOrigin[a.source.origin].bytes += a.bytes; }
  }
  const dupes = duplicateGroups(assets).filter((g) => !g.sharedStorage).reduce((n, g) => n + g.bytes * (g.ids.length - 1), 0);
  return { assets: assets.length, distinctBytes: distinct, duplicateBytes: dupes, byOrigin };
}
