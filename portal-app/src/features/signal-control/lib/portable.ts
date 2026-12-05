// The portable library: a versioned manifest that names media by identity (stable id, fingerprint, content digest and a
// path RELATIVE to the library folder, never a computer-specific one), backups that can carry the media too, restoring that
// merges and never overwrites, and reconnecting a library folder or drive to the records that describe it. Pure (it uses
// only Web Crypto and Blob, which Node also has), unit-tested in tests/security/signalControlPortable.test.mjs.
import { normalizeAsset, safeRelative, type UniversalAsset } from './universal.ts';
import { normalizeBank, normalizeConfig, type Bank, type VisualConfig } from './visualConfig.ts';

export const PORTABLE_KIND = 'signal-control.portable-library';
export const PORTABLE_SCHEMA = 1;
export const MAX_MANIFEST_BYTES = 40_000_000;
export const BACKUP_MAGIC = 'SIGNAL-CONTROL-BACKUP\n';
const LENGTH_DIGITS = 10;
const CHUNK = 8 * 1024 * 1024;

/** The library folder layout the app proposes for a portable library. Existing folders are never moved or renamed to fit it. */
export const LIBRARY_FOLDERS = ['Cinematic Masters', 'Cinematic Variations', 'Animated Media', 'Graphic Overlays', 'Atmospheric Textures', 'Backgrounds', 'Branding', 'Transitions', 'Optimized Media', 'Thumbnails', 'Configurations', 'Performance Banks', 'Library Manifest'] as const;
export const MANIFEST_FILE = 'Library Manifest/signal-control-library.json';

// ------------------------------------------------------------------ content digest
const hex = (buffer: ArrayBuffer): string => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * A SHA-256 over the whole file, computed in 8 MiB steps so that memory stays flat for any size: each step is hashed, then
 * the step hashes (with the size) are hashed. The same file always gives the same digest; one changed byte changes it.
 * (It is not the SHA-256 of the raw bytes: it is the identity this library compares, on every computer.)
 */
export async function contentDigest(blob: Blob, onProgress?: (fraction: number) => void): Promise<string> {
  const parts: Uint8Array[] = [new TextEncoder().encode(`${blob.size}:`)];
  for (let offset = 0; offset < blob.size; offset += CHUNK) {
    parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.slice(offset, offset + CHUNK).arrayBuffer())));
    onProgress?.(Math.min(1, (offset + CHUNK) / blob.size));
  }
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { joined.set(p, at); at += p.length; }
  return hex(await crypto.subtle.digest('SHA-256', joined));
}

// ------------------------------------------------------------------ the manifest
export type PortablePreset = { presetId: string; name: string; category: string; variations: { /** The variation's id on the machine that made the backup, so a saved show that named it can be pointed at the restored one. Older backups lack it. */ id?: string; fingerprint: string; label: string; fileName: string; relativePath: string; bytes: number; mime: string; active: boolean }[] };
export type PortableOverlayArtwork = { assetId: string; name: string; category: string; variations: { /** The variation's id on the machine that made the backup, so a saved overlay that used a particular variation can be pointed at the same one after a restore. Older backups lack it. */ id?: string; fingerprint: string; label: string; fileName: string; relativePath: string; mime: string; kind: string; bytes: number; width: number; height: number; durationSec: number; frames: number }[] };

export type PortableManifest = {
  kind: typeof PORTABLE_KIND; schema: number; createdAt: string; app: string; device: string;
  assets: UniversalAsset[];
  presets: PortablePreset[];
  overlayArtwork: PortableOverlayArtwork[];
  /** Saved FX chains by name, and the global chain, as the FX Rack stores them (checked again on restore). */
  fx: { global: unknown; saved: Record<string, unknown> };
  looks: VisualConfig[];
  banks: Bank[];
  /** Everything else that is configuration: cue sets, overlay looks, atmosphere configurations, preferences. Passed through untouched. */
  extras: Record<string, unknown>;
  /** Content digests by fingerprint, for the media a backup carries. */
  digests: Record<string, string>;
};

export function newManifest(over: Partial<PortableManifest> & { device?: string; now?: string } = {}): PortableManifest {
  return {
    kind: PORTABLE_KIND, schema: PORTABLE_SCHEMA, createdAt: over.now ?? new Date().toISOString(), app: 'Signal Control V5', device: (over.device ?? 'this computer').slice(0, 80),
    assets: [], presets: [], overlayArtwork: [], fx: { global: null, saved: {} }, looks: [], banks: [], extras: {}, digests: {}, ...over,
  };
}

const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback);
const FP = /^[0-9a-f]{64}$/;
const rel = (v: unknown): string => (safeRelative(v) ? v : '');

export function normalizeManifest(raw: unknown): { ok: true; manifest: PortableManifest; skipped: string[] } | { ok: false; error: string } {
  const m = raw as Partial<PortableManifest> | null;
  if (!m || typeof m !== 'object' || m.kind !== PORTABLE_KIND) return { ok: false, error: 'That file is not a Signal Control portable library.' };
  if (typeof m.schema !== 'number' || m.schema > PORTABLE_SCHEMA) return { ok: false, error: 'It was made by a newer version of Signal Control, so it was not read.' };
  const skipped: string[] = [];
  const assets = (Array.isArray(m.assets) ? m.assets.slice(0, 20_000) : []).flatMap((a) => { const n = normalizeAsset(a); if (!n) skipped.push('an asset record'); return n ? [n] : []; });
  const presets: PortablePreset[] = (Array.isArray(m.presets) ? m.presets.slice(0, 999) : []).flatMap((p) => {
    const q = p as Partial<PortablePreset> | null;
    if (!q || typeof q.presetId !== 'string' || !/^\d{3}$/.test(q.presetId)) { skipped.push('a preset record'); return []; }
    return [{ presetId: q.presetId, name: text(q.name, 60, q.presetId), category: text(q.category, 40), variations: (Array.isArray(q.variations) ? q.variations.slice(0, 40) : []).flatMap((v) => (v && typeof v.fingerprint === 'string' && (FP.test(v.fingerprint) || v.fingerprint === '') ? [{ ...(typeof v.id === 'string' && v.id && v.id.length <= 64 ? { id: v.id } : {}), fingerprint: v.fingerprint, label: text(v.label, 60), fileName: text(v.fileName, 160, 'media'), relativePath: rel(v.relativePath), bytes: typeof v.bytes === 'number' && v.bytes >= 0 ? v.bytes : 0, mime: text(v.mime, 60), active: v.active === true }] : [])) }];
  });
  const overlayArtwork: PortableOverlayArtwork[] = (Array.isArray(m.overlayArtwork) ? m.overlayArtwork.slice(0, 2000) : []).flatMap((a) => {
    const q = a as Partial<PortableOverlayArtwork> | null;
    if (!q || typeof q.assetId !== 'string' || !/^gfx-[a-z0-9-]{4,40}$/.test(q.assetId)) { skipped.push('an overlay artwork record'); return []; }
    return [{ assetId: q.assetId, name: text(q.name, 60, 'Artwork'), category: text(q.category, 40, 'Other'), variations: (Array.isArray(q.variations) ? q.variations.slice(0, 40) : []).flatMap((v) => (v && typeof v.fingerprint === 'string' && FP.test(v.fingerprint) ? [{ ...(typeof v.id === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(v.id) ? { id: v.id } : {}), fingerprint: v.fingerprint, label: text(v.label, 60), fileName: text(v.fileName, 160, 'artwork'), relativePath: rel(v.relativePath), mime: text(v.mime, 60), kind: text(v.kind, 20), bytes: Number(v.bytes) || 0, width: Number(v.width) || 0, height: Number(v.height) || 0, durationSec: Number(v.durationSec) || 0, frames: Number(v.frames) || 0 }] : [])) }];
  });
  const looks = (Array.isArray(m.looks) ? m.looks.slice(0, 500) : []).flatMap((c) => { const n = normalizeConfig(c); if (!n) skipped.push('a saved look'); return n ? [n] : []; });
  const banks = (Array.isArray(m.banks) ? m.banks.slice(0, 60) : []).flatMap((b) => { const n = normalizeBank(b); if (!n) skipped.push('a bank'); return n ? [n] : []; });
  const digests: Record<string, string> = {};
  if (m.digests && typeof m.digests === 'object') for (const [k, v] of Object.entries(m.digests).slice(0, 50_000)) if (FP.test(k) && typeof v === 'string' && FP.test(v)) digests[k] = v;
  const fx = (m.fx && typeof m.fx === 'object' ? m.fx : { global: null, saved: {} }) as PortableManifest['fx'];
  const saved: Record<string, unknown> = {};
  if (fx.saved && typeof fx.saved === 'object') for (const [k, v] of Object.entries(fx.saved).slice(0, 200)) if (k !== '__proto__') saved[k.slice(0, 60)] = v;
  return {
    ok: true, skipped,
    manifest: {
      kind: PORTABLE_KIND, schema: PORTABLE_SCHEMA, createdAt: text(m.createdAt, 40), app: text(m.app, 60, 'Signal Control V5'), device: text(m.device, 80, 'another computer'),
      assets, presets, overlayArtwork, fx: { global: fx.global ?? null, saved }, looks, banks, extras: m.extras && typeof m.extras === 'object' && !Array.isArray(m.extras) ? Object.fromEntries(Object.entries(m.extras).filter(([k]) => k !== '__proto__').slice(0, 50)) : {}, digests,
    },
  };
}

export const serializeManifest = (m: PortableManifest): string => JSON.stringify(m);

// ------------------------------------------------------------------ backups
export type BackupFile = { fingerprint: string; fileName: string; bytes: number; offset: number; length: number };
export type BackupKind = 'configuration' | 'complete' | 'selective';

/** What a backup would need before anything is written. */
export function backupEstimate(manifest: PortableManifest, media: readonly { fingerprint: string; bytes: number }[], freeBytes: number | null): { files: number; bytes: number; manifestBytes: number; enough: boolean | null } {
  const unique = new Map<string, number>();
  for (const m of media) if (m.fingerprint && !unique.has(m.fingerprint)) unique.set(m.fingerprint, m.bytes);
  const bytes = [...unique.values()].reduce((n, b) => n + b, 0);
  const manifestBytes = serializeManifest(manifest).length;
  return { files: unique.size, bytes, manifestBytes, enough: freeBytes === null ? null : (bytes + manifestBytes) * 1.05 < freeBytes };
}

/** Header, manifest (with the index of carried files) and then the media bytes, one after another. Media parts are slices, never text. */
export function encodeBackup(manifest: PortableManifest, kind: BackupKind, files: readonly { fingerprint: string; fileName: string; blob: Blob }[]): Blob {
  let offset = 0;
  const index: BackupFile[] = files.map((f) => { const entry = { fingerprint: f.fingerprint, fileName: f.fileName, bytes: f.blob.size, offset, length: f.blob.size }; offset += f.blob.size; return entry; });
  const json = new TextEncoder().encode(JSON.stringify({ backup: { kind, createdAt: manifest.createdAt, files: index }, manifest }));
  return new Blob([BACKUP_MAGIC, `${String(json.length).padStart(LENGTH_DIGITS, '0')}\n`, json, ...files.map((f) => f.blob)], { type: 'application/octet-stream' });
}

export type ParsedBackup = { manifest: PortableManifest; kind: BackupKind; files: BackupFile[]; dataStart: number; skipped: string[] };

export async function readBackup(file: Blob): Promise<{ ok: true; backup: ParsedBackup } | { ok: false; error: string }> {
  const refuse = (error: string) => ({ ok: false as const, error });
  const headLength = BACKUP_MAGIC.length + LENGTH_DIGITS + 1;
  const head = await file.slice(0, headLength).text();
  const length = Number(head.slice(BACKUP_MAGIC.length, BACKUP_MAGIC.length + LENGTH_DIGITS));
  if (!head.startsWith(BACKUP_MAGIC) || !Number.isInteger(length) || length <= 0) return refuse('That file is not a Signal Control backup.');
  if (length > MAX_MANIFEST_BYTES || headLength + length > file.size) return refuse('The backup’s contents list is damaged or cut short.');
  let raw: { backup?: { kind?: unknown; files?: unknown }; manifest?: unknown };
  try { raw = JSON.parse(await file.slice(headLength, headLength + length).text()); } catch { return refuse('The backup’s contents list is damaged.'); }
  const parsed = normalizeManifest(raw.manifest);
  if (!parsed.ok) return refuse(parsed.error);
  const dataStart = headLength + length;
  const available = file.size - dataStart;
  const skipped = [...parsed.skipped];
  const files: BackupFile[] = [];
  for (const f of (Array.isArray(raw.backup?.files) ? raw.backup!.files : []) as Partial<BackupFile>[]) {
    const ok = f && typeof f.fingerprint === 'string' && FP.test(f.fingerprint) && Number.isInteger(f.offset) && Number.isInteger(f.length) && f.offset! >= 0 && f.length! >= 0 && f.offset! + f.length! <= available;
    if (ok) files.push({ fingerprint: f.fingerprint!, fileName: text(f.fileName, 160, 'media'), bytes: f.bytes ?? f.length!, offset: f.offset!, length: f.length! });
    else skipped.push(`media for ${typeof f?.fileName === 'string' ? f.fileName : 'a file'} (the backup is cut short)`);
  }
  const kind: BackupKind = raw.backup?.kind === 'complete' || raw.backup?.kind === 'selective' ? raw.backup.kind : 'configuration';
  return { ok: true, backup: { manifest: parsed.manifest, kind, files, dataStart, skipped } };
}

/** Checks every carried file against the digest the manifest recorded. Returns the ones that do not match. */
export async function verifyBackup(file: Blob, backup: ParsedBackup, onProgress?: (done: number, total: number) => void, cancelled: () => boolean = () => false): Promise<{ checked: number; bad: string[]; cancelled: boolean }> {
  const bad: string[] = []; let checked = 0;
  for (const [i, f] of backup.files.entries()) {
    if (cancelled()) return { checked, bad, cancelled: true };
    const want = backup.manifest.digests[f.fingerprint];
    if (want) {
      const got = await contentDigest(file.slice(backup.dataStart + f.offset, backup.dataStart + f.offset + f.length));
      if (got !== want) bad.push(f.fileName);
    }
    checked += 1; onProgress?.(i + 1, backup.files.length);
  }
  return { checked, bad, cancelled: false };
}

// ------------------------------------------------------------------ restoring
export type RestorePreview = {
  assets: { added: number; same: number; withoutMedia: number };
  looks: { added: number; renamed: number }; banks: { added: number; renamed: number };
  savedChains: { added: number; renamed: number };
  presets: { added: number; sameMedia: number };
  /** Preset media kept in the other browser (official masters, added presets' own videos, converted pictures): to add, and already here. */
  masters: { added: number; same: number };
  mediaBytes: number;
  conflicts: string[];
};

/** What a MERGE would do with this backup on this computer. Nothing is replaced: a clash gets a new name, a known file is not added again. */
export function previewRestore(backup: ParsedBackup, here: { assetFingerprints: ReadonlySet<string>; lookNames: ReadonlySet<string>; bankNames: ReadonlySet<string>; chainNames: ReadonlySet<string>; presetFingerprints: ReadonlySet<string> }): RestorePreview {
  const carried = new Set(backup.files.map((f) => f.fingerprint));
  const lower = (s: ReadonlySet<string>) => new Set([...s].map((x) => x.toLowerCase()));
  const lookNames = lower(here.lookNames); const bankNames = lower(here.bankNames); const chains = lower(here.chainNames);
  const m = backup.manifest;
  const newAssets = m.assets.filter((a) => !here.assetFingerprints.has(a.fingerprint));
  return {
    assets: { added: newAssets.filter((a) => carried.has(a.fingerprint)).length, same: m.assets.length - newAssets.length, withoutMedia: newAssets.filter((a) => !carried.has(a.fingerprint)).length },
    looks: { added: m.looks.length, renamed: m.looks.filter((l) => lookNames.has(l.name.toLowerCase())).length },
    banks: { added: m.banks.length, renamed: m.banks.filter((b) => bankNames.has(b.name.toLowerCase())).length },
    savedChains: { added: Object.keys(m.fx.saved).length, renamed: Object.keys(m.fx.saved).filter((n) => chains.has(n.toLowerCase())).length },
    presets: { added: m.presets.filter((p) => p.variations.some((v) => v.fingerprint && !here.presetFingerprints.has(v.fingerprint))).length, sameMedia: m.presets.filter((p) => p.variations.length && p.variations.every((v) => !v.fingerprint || here.presetFingerprints.has(v.fingerprint))).length },
    masters: (() => { const list = Array.isArray(m.extras.masters) ? (m.extras.masters as { fingerprint?: unknown }[]) : []; const fp = list.map((x) => (typeof x.fingerprint === 'string' ? x.fingerprint : '')).filter(Boolean); return { added: fp.filter((f) => carried.has(f) && !here.presetFingerprints.has(f) && !here.assetFingerprints.has(f)).length, same: fp.filter((f) => here.presetFingerprints.has(f) || here.assetFingerprints.has(f)).length }; })(),
    mediaBytes: backup.files.reduce((n, f) => n + f.length, 0),
    conflicts: [...m.looks.filter((l) => lookNames.has(l.name.toLowerCase())).map((l) => `look “${l.name}”`), ...m.banks.filter((b) => bankNames.has(b.name.toLowerCase())).map((b) => `bank “${b.name}”`)],
  };
}

// ------------------------------------------------------------------ reconnecting a library folder
export type Wanted = { assetId: string; name: string; fingerprint: string; relativePath: string; fileName: string; bytes: number };
export type Found = { path: string; size: number };
export type MatchHow = 'path' | 'manifest' | 'fingerprint' | 'filename';
export type Reconnection = {
  matched: { assetId: string; path: string; how: MatchHow }[];
  /** Same path, but the file is not the one that was recorded. */
  changed: { assetId: string; path: string }[];
  /** More than one file in the folder could be it, and nothing settles which. */
  ambiguous: { assetId: string; paths: string[] }[];
  missing: string[];
  /** Files in the folder with the same content: duplicate storage. */
  duplicates: { fingerprint: string; paths: string[] }[];
  unresolved: string[];
};

/**
 * Finds each wanted file in a folder. In order of trust: the same relative path with the same size; the path the folder's own
 * manifest records for that asset id; the same content fingerprint among files of the same size; the same file name and size.
 * Only a content match settles a tie. `fingerprintOf` reads a candidate file (lazily: only same-size candidates are read).
 */
export async function reconnect(wanted: readonly Wanted[], found: readonly Found[], options: { manifestPaths?: Readonly<Record<string, string>>; fingerprintOf: (path: string) => Promise<string | null>; limit?: number }): Promise<Reconnection> {
  const out: Reconnection = { matched: [], changed: [], ambiguous: [], missing: [], duplicates: [], unresolved: [] };
  const byPath = new Map(found.map((f) => [f.path, f] as const));
  const bySize = new Map<number, Found[]>();
  for (const f of found) bySize.set(f.size, [...(bySize.get(f.size) ?? []), f]);
  const cache = new Map<string, string | null>();
  const fp = async (path: string) => { if (!cache.has(path)) cache.set(path, await options.fingerprintOf(path).catch(() => null)); return cache.get(path) ?? null; };
  const base = (p: string) => p.split('/').pop()!.toLowerCase();
  for (const w of wanted) {
    const direct = w.relativePath ? byPath.get(w.relativePath) : undefined;
    if (direct && direct.size === w.bytes && (!w.fingerprint || (await fp(direct.path)) === w.fingerprint)) { out.matched.push({ assetId: w.assetId, path: direct.path, how: 'path' }); continue; }
    if (direct && w.relativePath) { out.changed.push({ assetId: w.assetId, path: direct.path }); continue; }
    const recorded = options.manifestPaths?.[w.assetId];
    const viaManifest = recorded ? byPath.get(recorded) : undefined;
    if (viaManifest && viaManifest.size === w.bytes) { out.matched.push({ assetId: w.assetId, path: viaManifest.path, how: 'manifest' }); continue; }
    const sameSize = (bySize.get(w.bytes) ?? []).slice(0, options.limit ?? 400);
    const hits: string[] = [];
    if (w.fingerprint) for (const c of sameSize) if ((await fp(c.path)) === w.fingerprint) hits.push(c.path);
    if (hits.length === 1) { out.matched.push({ assetId: w.assetId, path: hits[0], how: 'fingerprint' }); continue; }
    if (hits.length > 1) {
      const preferred = hits.find((p) => base(p) === w.fileName.toLowerCase());
      if (preferred) out.matched.push({ assetId: w.assetId, path: preferred, how: 'fingerprint' }); else out.ambiguous.push({ assetId: w.assetId, paths: hits });
      continue;
    }
    // A file name and size is a weaker claim: it is accepted only when the content cannot be read to contradict it.
    const named = sameSize.filter((c) => base(c.path) === w.fileName.toLowerCase());
    if (named.length === 1 && (!w.fingerprint || (await fp(named[0].path)) === null)) out.matched.push({ assetId: w.assetId, path: named[0].path, how: 'filename' });
    else if (named.length > 1) out.ambiguous.push({ assetId: w.assetId, paths: named.map((c) => c.path) });
    else out.missing.push(w.name);
  }
  const seen = new Map<string, string[]>();
  for (const [path, fingerprint] of cache) if (fingerprint) seen.set(fingerprint, [...(seen.get(fingerprint) ?? []), path]);
  out.duplicates = [...seen.entries()].filter(([, paths]) => paths.length > 1).map(([fingerprint, paths]) => ({ fingerprint, paths }));
  out.unresolved = [...out.ambiguous.map((a) => a.assetId), ...out.changed.map((c) => c.assetId)];
  return out;
}

/** The sentence for a reconnection summary. */
export function reconnectionSummary(r: Reconnection, total: number): string {
  const parts = [`${r.matched.length} of ${total} reconnected`];
  if (r.missing.length) parts.push(`${r.missing.length} missing`);
  if (r.changed.length) parts.push(`${r.changed.length} changed since they were recorded`);
  if (r.ambiguous.length) parts.push(`${r.ambiguous.length} ambiguous`);
  if (r.duplicates.length) parts.push(`${r.duplicates.length} duplicated in the folder`);
  return `${parts.join(' · ')}.`;
}
