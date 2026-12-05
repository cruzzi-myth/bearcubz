// Backup, restore and reconnection for the portable library. It reads from the other libraries through their public
// methods, writes only into this browser's own stores through the universal library, and never overwrites: a restore is a
// merge, and anything that would clash is renamed or skipped and reported.
import {
  backupEstimate, contentDigest, encodeBackup, newManifest, normalizeManifest, previewRestore, readBackup, reconnect, reconnectionSummary, serializeManifest, verifyBackup,
  type BackupKind, type ParsedBackup, type PortableManifest, type Reconnection, type RestorePreview, type Wanted,
} from '../lib/portable';
import { serialize as serializeLooks } from '../lib/visualConfig';
import type { UniversalLibrary } from './universalLibrary';
import type { VisualConfigs } from './visualConfigs';
import type { PresetEntry } from '../lib/assetLibrary';
import type { OverlayAsset } from '../lib/overlayAssets';
import { putInPool } from '../media/pool';
import { inspectOverlayFile } from '../media/overlayImport';
import { storageEstimate } from '../media/localStore';

export type BackupSelection = { assetIds?: readonly string[]; lookIds?: readonly string[]; bankIds?: readonly string[]; collections?: readonly string[] };
export type Progress = { phase: string; done: number; total: number } | null;

export type PortableHost = {
  universal: UniversalLibrary;
  looks: VisualConfigs;
  entries(): PresetEntry[];
  overlayAssets(): OverlayAsset[];
  /** The saved FX chains and the global chain, as the FX Rack stores them. */
  chains(): { global: unknown; saved: Record<string, unknown> };
  /** Adds saved chains without replacing any (renamed on a clash). */
  addChains(chains: Record<string, unknown>): void;
  extras(): Record<string, unknown>;
  /** Adds saved edge-blending and border configurations from a backup (a name that clashes is numbered). Returns how many were added. */
  addEdgeBorder(raw: unknown): number;
  /** Adds per-preset and per-variation tempo-sync settings from a backup (what is already set here is kept). Returns how many were added. */
  addMediaSync(raw: unknown): number;
  /** Adds the modulation matrix and custom performance profiles from a backup; what is already here is kept. */
  addModulation(raw: unknown): number;
  /** Adds shows from a backup (the Show Builder); a show already here (same id) is kept. */
  addShows?(raw: unknown, restored?: { presets: ReadonlyMap<string, string>; variations: ReadonlyMap<string, string> }): number;
  /** Adds imported effects from a backup; each is re-checked off-air on this computer before it can be used. */
  addCustomEffects(raw: unknown): number;
  /** Adds saved atmospheres from a backup (a clashing name is numbered; an identical one is not added twice). Returns how many were added. */
  addAtmospheres?(raw: unknown): number;
  /** Adds saved overlay configurations from a backup, pointing each at the artwork this computer holds (matched by fingerprint). Returns how many were added and how many items lost their artwork. */
  addOverlayConfigs?(raw: unknown, artwork: PortableManifest['overlayArtwork']): Promise<{ added: number; itemsLost: number }>;
  /** Adds the backup's cue set as a saved set of its own (it never replaces the working set or an existing one). */
  addCueSet?(raw: unknown): number;
  /** The media of a preset's variation (a browser copy, a linked or chosen file, a converted picture), or null if it cannot be read now. */
  readVariationFile?(presetId: string, variationId: string): Promise<File | null>;
  /** Official (and other) masters copied into this browser: their records, and whether a preset here already holds one. */
  localMasters?(): { presetId: string; name: string; category: string; custom: boolean; fingerprint: string; fileName: string; mime: string; bytes: number; durationSec: number; width: number; height: number; verification: string; notes: string[] }[];
  readLocalMaster?(presetId: string): Promise<File | null>;
  hasLocalMaster?(presetId: string): boolean;
  /** Stores a master as the browser copy of an official preset (only called when it has none). */
  restoreLocalMaster?(presetId: string, file: File, meta: Record<string, unknown>): Promise<boolean>;
  deletePreset?(presetId: string): Promise<boolean>;
  /** Preset thumbnails as data URLs, and a way to add one that is missing. */
  thumbnails?(): Promise<Record<string, string>>;
  addThumbnail?(presetId: string, blob: Blob): Promise<void>;
  /** The media of one overlay-artwork variation, or null. */
  readOverlayFile?(assetId: string, variationId: string): Promise<File | null>;
  /** Whether this computer has an OFFICIAL preset with this number (its media is added to it, not made into a new preset). */
  hasOfficialPreset?(presetId: string): boolean;
  createPreset?(name: string, category: string): Promise<string | null>;
  addVariationFile?(presetId: string, file: File, poolName: string, label: string): Promise<{ added: number; problems: string[]; ids?: string[] }>;
  /** Restores performance, timing, Director, MIDI-mapping, overlay-stack and per-preset profile settings that this browser does not already have. */
  addSettings?(raw: unknown, ctx: { presets: ReadonlyMap<string, string>; artwork: PortableManifest['overlayArtwork'] }): { applied: number; itemsLost: number };
  /** Every preset's own record (number, added or official, operator name, category, order): so presets awaiting media, renames and order travel too. */
  presetRecords?(): { presetId: string; custom: boolean; name?: string; category?: string; order?: number }[];
  /** This computer's record of a preset, or null when it has no preset with that number. */
  presetRecord?(presetId: string): { custom: boolean; name?: string; category?: string } | null;
  renamePreset?(presetId: string, name: string): Promise<boolean>;
  setPresetCategory?(presetId: string, category: string): Promise<void>;
  /** Adds every saved cue set from a backup (merge-only). Returns how many were added. */
  addCueSets?(raw: unknown): number;
  listFolder(): Promise<{ path: string; size: number }[] | null>;
  readFolderFile(path: string): Promise<File | null>;
  fingerprint(file: Blob): Promise<string>;
  device(): string;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
};

export class PortableLibrary {
  private readonly host: PortableHost;
  private cancelRequested = false;
  constructor(host: PortableHost) { this.host = host; }
  cancel(): void { this.cancelRequested = true; }

  /** The manifest of what is in this library, optionally limited to a selection. Nothing is read from disk but records. */
  buildManifest(selection: BackupSelection = {}): PortableManifest {
    const lib = this.host.universal;
    const wanted = (id: string) => !selection.assetIds || selection.assetIds.includes(id);
    const assets = lib.snapshot.assets.filter((a) => wanted(a.id) && (!selection.collections?.length || a.collections.some((c) => selection.collections!.includes(c)) || selection.collections.includes(a.category)));
    const fingerprints = new Set(assets.map((a) => a.fingerprint));
    const m = newManifest({ device: this.host.device() });
    m.assets = assets;
    m.presets = this.host.entries().filter((e) => !selection.assetIds || e.variations.some((v) => fingerprints.has(v.fingerprint))).map((e) => ({
      presetId: e.presetId, name: e.name ?? e.presetId, category: e.category ?? '',
      variations: e.variations.filter((v) => v.fingerprint && v.source.kind !== 'cloud').map((v) => ({ id: v.id, fingerprint: v.fingerprint, label: v.label, fileName: v.fileName, relativePath: v.source.kind === 'folder' ? v.source.path : '', bytes: v.bytes, mime: v.mimeType, active: v.id === e.activeId })),
    })).filter((p) => p.variations.length);
    m.overlayArtwork = this.host.overlayAssets().filter((a) => !selection.assetIds || a.variations.some((v) => fingerprints.has(v.fingerprint))).map((a) => ({
      assetId: a.id, name: a.name, category: a.category,
      variations: a.variations.filter((v) => v.fingerprint && v.source.kind !== 'cloud').map((v) => ({ id: v.id, fingerprint: v.fingerprint, label: v.label, fileName: v.fileName, relativePath: v.source.kind === 'folder' ? v.source.path : '', mime: v.mime, kind: v.kind, bytes: v.bytes, width: v.width, height: v.height, durationSec: v.durationSec, frames: v.frames })),
    })).filter((a) => a.variations.length);
    const chains = this.host.chains();
    m.fx = { global: chains.global, saved: chains.saved };
    const snap = this.host.looks.snapshot;
    m.looks = snap.configs.filter((c) => !selection.lookIds || selection.lookIds.includes(c.id));
    m.banks = snap.banks.filter((b) => !selection.bankIds || selection.bankIds.includes(b.id));
    m.extras = this.host.extras();
    return m;
  }

  /** What a backup of this selection needs, before anything is written. */
  async estimate(kind: BackupKind, selection: BackupSelection = {}): Promise<{ files: number; bytes: number; manifestBytes: number; browserFree: number | null; unreadable: string[] }> {
    const manifest = this.buildManifest(selection);
    const media = kind === 'configuration' ? [] : [...manifest.assets.map((a) => ({ fingerprint: a.fingerprint, bytes: a.bytes })),
      ...(kind === 'complete' ? [...(this.host.localMasters?.() ?? []).map((x) => ({ fingerprint: x.fingerprint, bytes: x.bytes })), ...manifest.presets.flatMap((p) => p.variations), ...manifest.overlayArtwork.flatMap((a) => a.variations)].map((v) => ({ fingerprint: v.fingerprint, bytes: 'bytes' in v ? (v as { bytes: number }).bytes : 0 })) : [])];
    const space = await storageEstimate().catch(() => null);
    const free = space ? Math.max(0, space.quotaBytes - space.usedBytes) : null;
    const e = backupEstimate(manifest, media, free);
    return { files: e.files, bytes: e.bytes, manifestBytes: e.manifestBytes, browserFree: free, unreadable: [] };
  }

  /** Makes the backup file. A complete backup reads every file once (and checks its digest); it can be cancelled between files. */
  async backup(kind: BackupKind, selection: BackupSelection, onProgress: (p: Progress) => void): Promise<{ ok: true; file: Blob; files: number; missing: string[] } | { ok: false; error: string; cancelled?: boolean }> {
    this.cancelRequested = false;
    const manifest = this.buildManifest(selection);
    const files: { fingerprint: string; fileName: string; blob: Blob }[] = [];
    const missing: string[] = [];
    if (kind !== 'configuration') {
      const seen = new Set<string>();
      const list = manifest.assets.filter((a) => a.fingerprint && !seen.has(a.fingerprint) && seen.add(a.fingerprint));
      for (const [i, asset] of list.entries()) {
        if (this.cancelRequested) { onProgress(null); return { ok: false, error: 'The backup was cancelled. Nothing was kept.', cancelled: true }; }
        onProgress({ phase: `Reading ${asset.name}`, done: i, total: list.length });
        const file = await this.host.universal.fileOf(asset).catch(() => null);
        if (!file) { missing.push(asset.name); continue; }
        manifest.digests[asset.fingerprint] = await contentDigest(file);
        files.push({ fingerprint: asset.fingerprint, fileName: asset.fileName, blob: file });
      }
    }
    // LEGACY AND PRESET MEDIA: every variation of every preset (official masters kept in this browser, added videos, converted pictures) and every overlay
    // artwork variation whose file is not already carried as a universal asset. Read-only; each file is read once and checked by its digest.
    if (kind === 'complete') {
      const carried = new Set(files.map((f) => f.fingerprint));
      const todo: { fingerprint: string; fileName: string; read: () => Promise<File | null>; what: string }[] = [];
      const masters = this.host.localMasters?.() ?? [];
      for (const mst of masters) {
        if (!mst.fingerprint || carried.has(mst.fingerprint) || todo.some((t) => t.fingerprint === mst.fingerprint)) continue;
        todo.push({ fingerprint: mst.fingerprint, fileName: mst.fileName, what: `${mst.name}: master copy`, read: () => this.host.readLocalMaster?.(mst.presetId) ?? Promise.resolve(null) });
      }
      manifest.extras.masters = masters.map((x) => ({ ...x }));
      manifest.extras.presetRecords = this.host.presetRecords?.() ?? [];
      try { const t = await this.host.thumbnails?.(); if (t) manifest.extras.thumbnails = t; } catch { /* thumbnails are regenerated from the media */ }
      for (const e of this.host.entries()) for (const v of e.variations) {
        if (!v.fingerprint || v.source.kind === 'cloud' || carried.has(v.fingerprint) || todo.some((t) => t.fingerprint === v.fingerprint)) continue;
        todo.push({ fingerprint: v.fingerprint, fileName: v.fileName, what: `${e.name ?? e.presetId}: ${v.label}`, read: () => this.host.readVariationFile?.(e.presetId, v.id) ?? Promise.resolve(null) });
      }
      for (const a of this.host.overlayAssets()) for (const v of a.variations) {
        if (!v.fingerprint || v.source.kind === 'cloud' || carried.has(v.fingerprint) || todo.some((t) => t.fingerprint === v.fingerprint)) continue;
        todo.push({ fingerprint: v.fingerprint, fileName: v.fileName, what: `${a.name}: ${v.label}`, read: () => this.host.readOverlayFile?.(a.id, v.id) ?? Promise.resolve(null) });
      }
      for (const [i, t] of todo.entries()) {
        if (this.cancelRequested) { onProgress(null); return { ok: false, error: 'The backup was cancelled. Nothing was kept.', cancelled: true }; }
        onProgress({ phase: `Reading ${t.what}`, done: i, total: todo.length });
        const file = await t.read().catch(() => null);
        if (!file) { missing.push(t.what); continue; }
        manifest.digests[t.fingerprint] = await contentDigest(file);
        files.push({ fingerprint: t.fingerprint, fileName: t.fileName, blob: file });
      }
    }
    onProgress(null);
    if (this.cancelRequested) return { ok: false, error: 'The backup was cancelled. Nothing was kept.', cancelled: true };
    return { ok: true, file: encodeBackup(manifest, kind, files), files: files.length, missing };
  }

  /** Reads a backup file and checks it: its structure and, if asked, every carried file against its recorded digest. */
  async inspect(file: Blob, verify: boolean, onProgress: (p: Progress) => void): Promise<{ ok: true; backup: ParsedBackup; preview: RestorePreview; bad: string[]; checked: number } | { ok: false; error: string }> {
    this.cancelRequested = false;
    const read = await readBackup(file);
    if (!read.ok) return read;
    let bad: string[] = []; let checked = 0;
    if (verify) {
      const out = await verifyBackup(file, read.backup, (done, total) => onProgress({ phase: 'Checking the media against its digests', done, total }), () => this.cancelRequested);
      bad = out.bad; checked = out.checked; onProgress(null);
      if (out.cancelled) return { ok: false, error: 'Checking was cancelled.' };
    }
    const lib = this.host.universal.snapshot.assets;
    const here = {
      assetFingerprints: new Set(lib.map((a) => a.fingerprint)),
      lookNames: new Set(this.host.looks.snapshot.configs.map((c) => c.name)),
      bankNames: new Set(this.host.looks.snapshot.banks.map((b) => b.name)),
      chainNames: new Set(Object.keys(this.host.chains().saved)),
      presetFingerprints: new Set([...this.host.entries().flatMap((e) => e.variations.map((v) => v.fingerprint)), ...(this.host.localMasters?.() ?? []).map((x) => x.fingerprint)].filter(Boolean)),
    };
    return { ok: true, backup: read.backup, preview: previewRestore(read.backup, here), bad, checked };
  }

  /**
   * Merges a backup into this library. Files that are already here are not added again; looks, banks and chains that clash get
   * a new name; nothing is replaced. A carried file that fails its digest is skipped and named. Returns what was done.
   */
  async restore(file: Blob, backup: ParsedBackup, onProgress: (p: Progress) => void): Promise<{ assets: number; skippedBad: string[]; looks: number; banks: number; chains: number; presets: number; atmospheres: number; overlayConfigs: number; overlayItemsLost: number; cueSets: number; settings: number; settingsItemsLost: number; notRestored: string[] }> {
    this.cancelRequested = false;
    const m = backup.manifest;
    const have = new Set(this.host.universal.snapshot.assets.map((a) => a.fingerprint));
    const skippedBad: string[] = [];
    let assets = 0;
    const isAsset = new Set(m.assets.map((a) => a.fingerprint));
    const held = new Set([...this.host.entries().flatMap((e) => e.variations.map((v) => v.fingerprint)), ...(this.host.localMasters?.() ?? []).map((x) => x.fingerprint)].filter(Boolean));
    const carried = backup.files.filter((f) => isAsset.has(f.fingerprint) && !have.has(f.fingerprint));
    // Media that is not a universal asset (official masters, added videos, converted pictures): kept for the presets below. Duplicates (already held here) are skipped.
    const legacy = backup.files.filter((f) => !isAsset.has(f.fingerprint) && !held.has(f.fingerprint) && !have.has(f.fingerprint));
    const legacyFiles = new Map<string, { file: File; poolName: string }>();
    for (const [i, f] of legacy.entries()) {
      if (this.cancelRequested) break;
      onProgress({ phase: `Restoring ${f.fileName}`, done: i, total: legacy.length });
      const slice = file.slice(backup.dataStart + f.offset, backup.dataStart + f.offset + f.length);
      const want = m.digests[f.fingerprint];
      if (want && (await contentDigest(slice)) !== want) { skippedBad.push(f.fileName); continue; }
      const mime = m.presets.flatMap((p) => p.variations).find((v) => v.fingerprint === f.fingerprint)?.mime ?? m.overlayArtwork.flatMap((a) => a.variations).find((v) => v.fingerprint === f.fingerprint)?.mime ?? '';
      // A picture that was converted here is stored as a video but keeps its original file name: give the file the name of what it is, so it is not converted again.
      const fileName = /^video\//.test(mime) && /\.(gif|png|jpe?g|webp)$/i.test(f.fileName) ? f.fileName.replace(/\.[a-z]+$/i, mime === 'video/mp4' ? '.mp4' : '.webm') : f.fileName;
      const named = new File([slice], fileName, { type: mime });
      try { const pooled = await putInPool(named, f.fingerprint, mime); legacyFiles.set(f.fingerprint, { file: named, poolName: pooled.name }); } catch { skippedBad.push(`${f.fileName}: it could not be stored`); }
    }
    const restoredIds = new Map<string, string>();
    for (const [i, f] of carried.entries()) {
      if (this.cancelRequested) break;
      onProgress({ phase: `Restoring ${f.fileName}`, done: i, total: carried.length });
      const slice = file.slice(backup.dataStart + f.offset, backup.dataStart + f.offset + f.length);
      const want = m.digests[f.fingerprint];
      if (want && (await contentDigest(slice)) !== want) { skippedBad.push(f.fileName); continue; }
      const named = new File([slice], f.fileName, { type: m.assets.find((a) => a.fingerprint === f.fingerprint)?.mime ?? '' });
      const inspected = await inspectOverlayFile(named);
      if (!inspected.ok) { skippedBad.push(`${f.fileName}: ${inspected.error}`); continue; }
      const fingerprint = await this.host.fingerprint(named);
      const pooled = await putInPool(inspected.info.blob, fingerprint, inspected.info.mime);
      const made = await this.host.universal.adopt(m.assets.find((a) => a.fingerprint === f.fingerprint) ?? null, inspected.info, fingerprint, pooled.name, f.fileName);
      if (made) { assets += 1; restoredIds.set(f.fingerprint, made); }
    }
    onProgress(null);
    // Cinematics: a preset whose media came back is made again, sharing the restored file. Existing presets are never touched.
    let presets = 0;
    // Which preset and variation here stands for each one that was named in the backup (a saved show names them by id, and ids are made again here).
    const presetMap = new Map<string, string>(); const variationMap = new Map<string, string>();
    // Official masters that were stored in the other browser: each becomes this browser's copy of the same official preset, unless this one already holds that file
    // (a duplicate) or already has a different copy (then it is added as a variation, never replacing it).
    let masters = 0;
    const listed = Array.isArray(m.extras.masters) ? (m.extras.masters as { presetId?: unknown; name?: unknown; category?: unknown; custom?: unknown; fingerprint?: unknown; fileName?: unknown }[]) : [];
    for (const mst of listed) {
      const id = typeof mst.presetId === 'string' ? mst.presetId : ''; const fp = typeof mst.fingerprint === 'string' ? mst.fingerprint : '';
      const got = legacyFiles.get(fp);
      if (!got || !/^\d{3}$/.test(id)) continue;
      if (!this.host.hasOfficialPreset?.(id)) {
        // An added (custom) preset whose own master lived in the other browser: made again here, with its name and category, holding that master.
        const name = typeof mst.name === 'string' && mst.name ? mst.name : id; const cat = typeof (mst as { category?: unknown }).category === 'string' ? String((mst as { category?: unknown }).category) : '';
        if ((mst as { custom?: unknown }).custom !== true || m.presets.some((p) => p.presetId === id && presetMap.has(id))) continue;
        const target = await this.host.createPreset?.(name, cat || 'Animations');
        if (target) { if (await this.host.restoreLocalMaster?.(target, got.file, mst as Record<string, unknown>)) { masters += 1; presetMap.set(id, target); legacyFiles.delete(fp); } else { await this.host.deletePreset?.(target); skippedBad.push(`${name}: its master could not be stored, so the preset was not made`); } }
        continue;
      }
      if (this.host.hasOfficialPreset?.(id)) {
        if (!this.host.hasLocalMaster?.(id)) { if (await this.host.restoreLocalMaster?.(id, got.file, mst as Record<string, unknown>)) { masters += 1; presetMap.set(id, id); } }
        else if (this.host.addVariationFile) { const out = await this.host.addVariationFile(id, got.file, got.poolName, 'Restored master'); if (out.added) { masters += 1; presetMap.set(id, id); } }
        legacyFiles.delete(fp);
      }
    }
    for (const p of m.presets) {
      // The same preset here: the same number, or (for an added preset) an added preset holding the same file. Two different presets may share one file
      // (an official preset's variation and an added preset made from it), so a file alone never merges an added preset into an official one.
      const official = this.host.hasOfficialPreset?.(p.presetId) ?? false;
      const here = this.host.entries().find((e) => (official ? e.presetId === p.presetId : e.custom) && e.variations.some((v) => p.variations.some((x) => x.fingerprint && x.fingerprint === v.fingerprint)));
      if (here) {
        presetMap.set(p.presetId, here.presetId);
        for (const x of p.variations) { const same = here.variations.find((v) => x.id && v.fingerprint === x.fingerprint); if (same && x.id) variationMap.set(x.id, same.id); }
        continue;
      }
      const legacyVars = p.variations.filter((v) => legacyFiles.has(v.fingerprint));
      if (legacyVars.length && this.host.addVariationFile) {
        // An official preset here gets its media back as variations; any other preset is made again with its name and category.
        const target = this.host.hasOfficialPreset?.(p.presetId) ? p.presetId : await this.host.createPreset?.(p.name, p.category || 'Animations');
        if (target) {
          for (const v of legacyVars) {
            const got = legacyFiles.get(v.fingerprint)!;
            const out = await this.host.addVariationFile(target, got.file, got.poolName, v.label);
            if (out.added && out.ids?.[0] && v.id) variationMap.set(v.id, out.ids[0]);
          }
          presets += 1; presetMap.set(p.presetId, target); continue;
        }
      }
      const first = p.variations.find((v) => restoredIds.has(v.fingerprint));
      if (!first) continue;
      if (this.host.hasOfficialPreset?.(p.presetId)) {
        // An OFFICIAL preset's added videos go back onto that same official preset, never into a new one.
        let attached = 0;
        for (const v of p.variations.filter((x) => restoredIds.has(x.fingerprint))) {
          const added = await this.host.universal.useAs(restoredIds.get(v.fingerprint)!, 'variation', { presetId: p.presetId, ...(v.label ? { label: v.label } : {}) });
          if (added.ok) { attached += 1; if (v.id && added.itemId) variationMap.set(v.id, added.itemId); }
        }
        if (attached) { presets += 1; presetMap.set(p.presetId, p.presetId); }
        continue;
      }
      // An added preset is made again under its own name and category, and each of its videos is attached to it. (Making it "from the asset" would reuse an existing
      // use of that file when another preset, e.g. an official one, already holds it.)
      const target = this.host.createPreset ? await this.host.createPreset(p.name, p.category || 'Animations') : null;
      if (target) {
        let attached = 0;
        for (const v of p.variations.filter((x) => restoredIds.has(x.fingerprint))) {
          const added = await this.host.universal.useAs(restoredIds.get(v.fingerprint)!, 'variation', { presetId: target, ...(v.label ? { label: v.label } : {}) });
          if (added.ok) { attached += 1; if (v.id && added.itemId) variationMap.set(v.id, added.itemId); }
        }
        if (attached) { presets += 1; presetMap.set(p.presetId, target); } else { await this.host.deletePreset?.(target); skippedBad.push(`${p.name}: its videos could not be attached, so the preset was not made`); }
      }
    }
    // Preset records: an added preset that is still awaiting media is made again (by name, once); an official preset's operator name and category come back
    // where this computer has none. Added presets are made in their original order.
    const records = Array.isArray(m.extras.presetRecords) ? (m.extras.presetRecords as { presetId?: unknown; custom?: unknown; name?: unknown; category?: unknown; order?: unknown }[]) : [];
    const sorted = [...records].sort((a, b) => (Number(a.order ?? a.presetId) || 0) - (Number(b.order ?? b.presetId) || 0));
    for (const r of sorted) {
      const id = typeof r.presetId === 'string' ? r.presetId : ''; if (!/^\d{3}$/.test(id)) continue;
      const name = typeof r.name === 'string' ? r.name.slice(0, 60) : ''; const category = typeof r.category === 'string' ? r.category.slice(0, 40) : '';
      if (r.custom === true) {
        if (presetMap.has(id) || !name) continue;
        const sameName = this.host.entries().some((e) => e.custom && e.name === name);
        if (sameName) continue;
        const made = await this.host.createPreset?.(name, category); if (made) { presets += 1; presetMap.set(id, made); }
        continue;
      }
      const here = this.host.presetRecord?.(id); if (!here || here.custom) continue;
      if (name && !here.name) await this.host.renamePreset?.(id, name);
      if (category && !here.category) await this.host.setPresetCategory?.(id, category);
    }
    for (const art of m.overlayArtwork) for (const v of art.variations) if (restoredIds.has(v.fingerprint)) await this.host.universal.useAs(restoredIds.get(v.fingerprint)!, 'overlay', { place: false });
    // Thumbnails: only for presets that have none here (generated thumbnails of restored media are left alone).
    const thumbs = m.extras.thumbnails && typeof m.extras.thumbnails === 'object' ? (m.extras.thumbnails as Record<string, unknown>) : {};
    const have2 = (await this.host.thumbnails?.().catch(() => ({} as Record<string, string>))) ?? {};
    for (const [from, data] of Object.entries(thumbs)) {
      const to = presetMap.get(from) ?? (this.host.hasOfficialPreset?.(from) ? from : '');
      if (!to || have2[to] || typeof data !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(data) || data.length > 900_000) continue;
      try { await this.host.addThumbnail?.(to, await (await fetch(data)).blob()); } catch { /* regenerated later */ }
    }
    let looks = 0; let banks = 0;
    if (m.looks.length || m.banks.length) {
      const out = await this.host.looks.importFile(serializeLooks(m.looks, m.banks));
      if (out.ok) { looks = out.configs; banks = out.banks; }
    }
    const savedChains = m.fx.saved;
    if (Object.keys(savedChains).length) this.host.addChains(savedChains);
    // Reusable edge and border configurations (the settings on each animation travel inside the looks above).
    this.host.addEdgeBorder(m.extras.edgeBorderConfigs);
    this.host.addMediaSync(m.extras.mediaSync);
    this.host.addModulation(m.extras.modulation);
    this.host.addShows?.(m.extras.shows, { presets: presetMap, variations: variationMap });
    this.host.addCustomEffects(m.extras.customEffects);
    await this.host.universal.refresh();
    // Saved atmospheres, overlay configurations (after their artwork is back, so each can be pointed at it) and the cue set: all merge-only.
    const atmospheres = this.host.addAtmospheres?.(m.extras.atmosphereConfigs) ?? 0;
    const overlay = (await this.host.addOverlayConfigs?.(m.extras.overlayLooks, m.overlayArtwork)) ?? { added: 0, itemsLost: 0 };
    const restoredSettings = this.host.addSettings?.(m.extras.settings, { presets: presetMap, artwork: m.overlayArtwork }) ?? { applied: 0, itemsLost: 0 };
    const cueSets = (this.host.addCueSet?.(m.extras.cueSet) ?? 0) + (this.host.addCueSets?.(m.extras.cueSets) ?? 0);
    return {
      assets, skippedBad, looks, banks, chains: Object.keys(savedChains).length, presets: presets + masters, atmospheres, overlayConfigs: overlay.added, overlayItemsLost: overlay.itemsLost, cueSets, settings: restoredSettings.applied, settingsItemsLost: restoredSettings.itemsLost,
      notRestored: ['device choices stay as they are on this computer (the projector display and the audio device); settings this browser already had are kept; reload the page to apply restored settings'],
    };
  }

  // ---------------------------------------------------------------- reconnecting a library folder
  async reconnectFolder(onProgress: (p: Progress) => void): Promise<{ result: Reconnection; summary: string; total: number } | { error: string }> {
    const found = await this.host.listFolder();
    if (!found) return { error: 'No media folder is linked. Link one first (Library → link the media folder).' };
    const assets = this.host.universal.snapshot.assets.filter((a) => a.source.origin === 'folder' || a.source.origin === 'session');
    const wanted: Wanted[] = assets.map((a) => ({ assetId: a.id, name: a.name, fingerprint: a.fingerprint, relativePath: a.relativePath, fileName: a.fileName, bytes: a.bytes }));
    const manifestPaths: Record<string, string> = {};
    let read = 0;
    const result = await reconnect(wanted, found, {
      manifestPaths,
      fingerprintOf: async (path) => { const f = await this.host.readFolderFile(path); onProgress({ phase: `Reading ${path}`, done: ++read, total: found.length }); return f ? this.host.fingerprint(f) : null; },
    });
    onProgress(null);
    return { result, summary: reconnectionSummary(result, wanted.length), total: wanted.length };
  }
}

export { serializeManifest, normalizeManifest };
