// The Universal Visual Asset Library service: import once, reuse in every role, share the bytes, protect what is used.
// It sits above the cinematic preset library and the overlay library and drives them through their own public methods;
// it never edits their records directly and never deletes anyone's media.
import {
  HOST_FOR_ROLE, MAX_UNIVERSAL_ASSETS, ROLE_LABELS, descriptiveName, isAnimated, rolesOf, mediaKindOf, newAssetId, normalizeAsset, removalCheck, roleSupport, storageReport, uniqueName, usageOf, duplicateGroups,
  type Role, type UniversalAsset, type Usage, type UsageSnapshot, type StorageReport,
} from '../lib/universal';
import { hasTransparency } from '../lib/alphaProbe';
import { fingerprintBlob } from '../lib/mediaCheck';
import { inspectOverlayFile, overlayThumbnail, type InspectedOverlay } from '../media/overlayImport';
import { playable } from '../media/playbackCopy';
import { assess, estimateOutputBytes, needsPlaybackCopy, type Alternative, type Environment, type QualityProfile, type Severity } from '../lib/mediaLimits';
import { sniffAsset } from '../lib/graphics';
import { conversionCapability, type Capability } from '../media/animationConvert';
import { deleteUniversal, listUniversal, listUniversalThumbs, putUniversal, putUniversalThumb } from '../media/universalStore';
import { discardFresh, poolBlobId, putInPool, readPool, registerCopyUser } from '../media/pool';
import { listCopyNames, readCopy, storageEstimate } from '../media/localStore';
import { overlayMod, type OverlayItem, type OverlayRole } from '../lib/graphics';
import type { OverlayAsset } from '../lib/overlayAssets';
import type { PresetEntry } from '../lib/assetLibrary';

export type ImportOptions = {
  category: string;
  /** 'pool': one shared copy in this browser (survives restarts). 'session': this tab only. */
  storage: 'pool' | 'session';
  skipDuplicates: boolean;
  naming: 'file' | 'describe';
  /** Which roles to enable as the file is imported. Every one is independent; Select all and Clear all set them together. */
  also: { cinematic: boolean; overlay: boolean; atmosphere: boolean; background?: boolean; foreground?: boolean; branding?: boolean; reactive?: boolean };
};
export const DEFAULT_IMPORT: ImportOptions = { category: 'Uncategorized', storage: 'pool', skipDuplicates: true, naming: 'describe', also: { cinematic: false, overlay: false, atmosphere: false } };
export const MAX_IMPORT_BATCH = 1000;

export type ImportItem = { key: string; name: string; bytes: number; status: 'waiting' | 'working' | 'done' | 'skipped' | 'failed' | 'cancelled'; note: string; assetId?: string };
export type UseOptions = { place?: boolean; presetId?: string; name?: string; /** The name the new video is listed under (a restore passes the one it had); without it, the asset's name. */ label?: string; layer?: 'L1' | 'L3' | 'L4' | 'L5' };
export type FileAssessment = {
  name: string; bytes: number; severity: Severity; warnings: string[]; alternatives: Alternative[]; reason?: string;
  /** Memory the conversion would peak at for this file. */
  convertPeakBytes: number;
  /** Converted size under the chosen profile, when it can be estimated before reading the file. */
  estimate: { low: number; high: number } | null;
  animated: boolean;
};
export type ImportPlan = {
  count: number; bytes: number; freeBytes: number | null; ok: boolean; message: string;
  assessments: FileAssessment[];
  /** The largest peak any one file needs (files are converted one at a time, so peaks do not add). */
  peakMemoryBytes: number;
  /** Files past their hard ceiling: left out, each with its reason and an alternative. */
  refused: number;
};

export type UniversalSnapshot = {
  loaded: boolean;
  assets: UniversalAsset[];
  thumbs: Record<string, string>;
  items: ImportItem[];
  running: boolean;
  paused: boolean;
  cancelling: boolean;
  /** What is being done right now beyond reading files (making a playable video, for example); empty when idle. */
  activity: string;
  /** Bumped on every change, so a view can tell. */
  revision: number;
};
const EMPTY: UniversalSnapshot = { loaded: false, assets: [], thumbs: {}, items: [], running: false, paused: false, cancelling: false, activity: '', revision: 0 };

/** What this service needs from the rest of Signal Control. */
export type UniversalHost = {
  entries(): PresetEntry[];
  presetName(presetId: string): string;
  overlayAssets(): OverlayAsset[];
  findOverlayByFingerprint(fingerprint: string): OverlayAsset | undefined;
  addOverlayFromPool(info: InspectedOverlay, fileName: string, poolName: string, category: string): Promise<string>;
  addOverlayFromFolder(path: string, category: string): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  placeOverlay(assetId: string, patch: Partial<OverlayItem>): string | null;
  createCinematic(name: string, category: string): Promise<string | null>;
  addCinematicFile(presetId: string, file: File, poolName?: string, label?: string): Promise<{ added: number; problems: string[]; ids?: string[] }>;
  addCinematicFromFolder(presetId: string, path: string): Promise<{ added: number; problems: string[] }>;
  readVariationFile(presetId: string, variationId: string): Promise<File | null>;
  /** Overlay instances (live, per preset, in saved looks) and saved visual configurations that name artwork. */
  extraUsage(): Pick<UsageSnapshot, 'instances' | 'configurations'>;
  readFolderFile(path: string): Promise<File | null>;
  /** Media files in the linked folder (path and size), or null when no folder is linked. */
  listFolder(): Promise<{ path: string; size: number }[] | null>;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
};

const now = () => new Date().toISOString();
const baseName = (fileName: string): string => fileName.replace(/\.[^.]+$/, '').trim();
const PICTURE_MIME = /^image\//;

export class UniversalLibrary {
  snapshot: UniversalSnapshot = EMPTY;
  private readonly host: UniversalHost;
  private readonly listeners = new Set<() => void>();
  private thumbUrls = new Map<string, { at: number; url: string }>();
  private session = new Map<string, File>();
  private queue: Promise<unknown> = Promise.resolve();
  private pending: { file: File; key: string }[] = [];
  private options: ImportOptions = DEFAULT_IMPORT;
  private loop: Promise<void> | null = null;
  private cancelled = false;
  private disposed = false;
  private release: (() => void) | null = null;

  constructor(host: UniversalHost) {
    this.host = host;
    // A shared file must outlive the preset that first held it as long as anything else here uses it.
    this.release = registerCopyUser((storageName) => this.stillUsed(storageName));
  }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = (): UniversalSnapshot => this.snapshot;
  private set(patch: Partial<UniversalSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch, revision: this.snapshot.revision + 1 };
    if (!this.disposed) for (const l of this.listeners) l();
  }
  /** Writes run one at a time so two quick clicks cannot undo each other. */
  private edit<T>(work: () => Promise<T>): Promise<T> { const run = this.queue.then(work, work); this.queue = run.catch(() => undefined); return run; }

  // ---------------------------------------------------------------- loading and indexing
  async load(): Promise<void> {
    await this.edit(async () => { await this.index(); await this.read(); });
  }

  private async read(): Promise<void> {
    const [assets, thumbs] = await Promise.all([listUniversal(), listUniversalThumbs().catch(() => [])]);
    const urls: Record<string, string> = {};
    const kept = new Set<string>();
    for (const t of thumbs) {
      kept.add(t.id);
      let known = this.thumbUrls.get(t.id);
      if (!known || known.at !== t.at) { if (known) URL.revokeObjectURL(known.url); known = { at: t.at, url: URL.createObjectURL(t.blob) }; this.thumbUrls.set(t.id, known); }
      urls[t.id] = known.url;
    }
    for (const [id, entry] of this.thumbUrls) if (!kept.has(id)) { URL.revokeObjectURL(entry.url); this.thumbUrls.delete(id); }
    this.set({ loaded: true, assets: assets.sort((a, b) => b.addedAt.localeCompare(a.addedAt)), thumbs: urls });
  }

  /**
   * Gives every piece of media Signal Control already holds a record here, without moving or copying anything. Run on
   * load and whenever the other libraries change. A file is recorded once, whatever it is used for.
   */
  private async index(): Promise<void> {
    const have = await listUniversal();
    // A video made from an animated picture (its playback copy) is not a new asset: it belongs to the picture it was made from.
    const known = new Set([...have.map((a) => a.fingerprint), ...have.map((a) => a.playback?.fingerprint ?? '')].filter(Boolean));
    const fresh: UniversalAsset[] = [];
    const taken = have.map((a) => a.name);
    const add = (a: Omit<UniversalAsset, 'id' | 'updatedAt' | 'usedAt' | 'tags' | 'favorite' | 'collections' | 'roles' | 'license' | 'relativePath'> & { relativePath?: string }) => {
      if (!a.fingerprint || known.has(a.fingerprint) || have.length + fresh.length >= MAX_UNIVERSAL_ASSETS) return;
      const record = normalizeAsset({ ...a, id: newAssetId(), name: uniqueName(a.name, [...taken, ...fresh.map((f) => f.name)]), tags: [], favorite: false, collections: [], roles: [], license: {}, updatedAt: a.addedAt, usedAt: '' });
      if (record) { known.add(a.fingerprint); fresh.push(record); }
    };
    for (const entry of this.host.entries()) {
      for (const v of entry.variations) {
        if (v.source.kind === 'cloud' || !PICTURE_MIME.test(v.mimeType) && !v.mimeType.startsWith('video/')) continue;
        add({
          name: entry.name || this.host.presetName(entry.presetId), fileName: v.fileName, mime: v.mimeType, mediaKind: mediaKindOf(v.mimeType, v.mimeType === 'image/gif' || v.mimeType === 'image/webp'),
          bytes: v.bytes, width: v.width, height: v.height, durationSec: v.durationSec, frames: 0, hasAlpha: false, fingerprint: v.fingerprint,
          source: { origin: 'preset', presetId: entry.presetId, variationId: v.id }, category: entry.category ?? 'Cinematics', addedAt: v.addedAt || now(),
          relativePath: v.source.kind === 'folder' ? v.source.path : '',
        });
      }
    }
    for (const a of this.host.overlayAssets()) {
      for (const v of a.variations) {
        if (v.source.kind === 'cloud') continue;
        add({
          name: a.name, fileName: v.fileName, mime: v.mime, mediaKind: v.mime === 'image/svg+xml' ? 'vector' : v.kind === 'video' ? 'video' : v.kind === 'animation' ? 'animation' : 'still',
          bytes: v.bytes, width: v.width, height: v.height, durationSec: v.durationSec, frames: v.frames, hasAlpha: false, fingerprint: v.fingerprint,
          source: { origin: 'overlay', assetId: a.id, variationId: v.id }, category: a.category, addedAt: v.addedAt || a.addedAt || now(),
          relativePath: v.source.kind === 'folder' ? v.source.path : '',
        });
      }
    }
    if (fresh.length) await putUniversal(fresh);
    await this.recordUsedRoles();
  }

  /** After the cinematic or overlay libraries change. Cheap when nothing is new. */
  refresh(): Promise<void> { return this.edit(async () => { await this.index(); await this.read(); }); }

  // ---------------------------------------------------------------- importing
  /** What an import would need, before anything is read or written. */
  /**
   * What each file will cost, judged from its first bytes only (nothing is decoded): size against the ceiling for its kind,
   * memory the conversion would peak at, storage left, and what this browser can do. Heavy files are warned about and offered
   * a lighter way in; only a file past its hard ceiling is refused, with the reason.
   */
  async assessFile(file: File, free: number | null, profile: QualityProfile | null): Promise<FileAssessment> {
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
    const sniff = sniffAsset(head, 0);
    const mime = sniff.ok ? sniff.mime : '';
    const view = new DataView(head.buffer);
    const animated = mime === 'image/gif' || (mime === 'image/webp' && head.length > 20 && (head[20] & 0x02) !== 0);
    // Only a GIF names its size in its first bytes; everything else is measured when it is imported.
    const width = mime === 'image/gif' && head.length >= 10 ? view.getUint16(6, true) : 0;
    const height = mime === 'image/gif' && head.length >= 10 ? view.getUint16(8, true) : 0;
    const capability = await (this.capability ??= conversionCapability());
    const env: Environment = {
      freeBytes: free, deviceMemoryGB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
      canConvert: capability.ok, canEncodeAlpha: capability.ok && capability.alpha,
    };
    const verdict = assess({ mime, bytes: file.size, animated, width, height, frames: 0, durationSec: 0, hasAlpha: false }, env);
    const estimate = animated && profile && width ? estimateOutputBytes({ bytes: file.size, width, height, frames: 0, durationSec: 0, hasAlpha: false }, profile) : null;
    return { name: file.name, bytes: file.size, severity: verdict.severity, warnings: verdict.warnings, alternatives: verdict.alternatives, reason: verdict.reason, convertPeakBytes: verdict.convertPeakBytes, estimate, animated };
  }
  private capability: Promise<Capability> | null = null;

  async plan(files: readonly File[], storage: ImportOptions['storage'] = 'pool', profile: QualityProfile | null = null): Promise<ImportPlan> {
    const bytes = files.reduce((n, f) => n + f.size, 0);
    const space = await storageEstimate().catch(() => null);
    const free = space ? Math.max(0, space.quotaBytes - space.usedBytes) : null;
    if (files.length > MAX_IMPORT_BATCH) return { count: files.length, bytes, freeBytes: free, ok: false, message: `At most ${MAX_IMPORT_BATCH} files at a time.`, assessments: [], peakMemoryBytes: 0, refused: 0 };
    // Assessed one at a time and only the first few hundred (the head of each file is all that is read).
    const assessments: FileAssessment[] = [];
    for (const file of files.slice(0, 400)) assessments.push(await this.assessFile(file, free, profile).catch(() => ({ name: file.name, bytes: file.size, severity: 'fine' as const, warnings: [], alternatives: [], convertPeakBytes: 0, estimate: null, animated: false })));
    const refused = assessments.filter((a) => a.severity === 'refused').length;
    const peakMemoryBytes = assessments.reduce((n, a) => Math.max(n, a.convertPeakBytes), 0);
    const extra = { assessments, peakMemoryBytes, refused };
    if (refused === files.length) return { count: files.length, bytes, freeBytes: free, ok: false, message: assessments[0]?.reason ?? 'These files cannot be imported.', ...extra };
    if (storage === 'pool' && free !== null && bytes * 1.1 > free) return { count: files.length, bytes, freeBytes: free, ok: false, ...extra, message: 'This browser does not have enough free storage for these files. Import fewer, link them from a folder, or free some space.' };
    return { count: files.length, bytes, freeBytes: free, ok: true, message: '', ...extra };
  }

  start(files: readonly File[], options: Partial<ImportOptions> = {}): { refused: number } {
    this.options = { ...DEFAULT_IMPORT, ...options, also: { ...DEFAULT_IMPORT.also, ...options.also } };
    const take = files.slice(0, MAX_IMPORT_BATCH);
    const batch = take.map((file, i) => ({ file, key: `${Date.now()}-${i}-${file.name}` }));
    this.pending.push(...batch);
    for (const { file, key } of batch) this.offered.set(key, file);
    const done = this.snapshot.running ? this.snapshot.items : this.snapshot.items.filter((i) => i.status === 'waiting' || i.status === 'working');
    this.set({ items: [...done, ...batch.map(({ file, key }): ImportItem => ({ key, name: file.name, bytes: file.size, status: 'waiting', note: '' }))] });
    if (!this.loop) { this.cancelled = false; this.loop = this.run().finally(() => { this.loop = null; }); }
    return { refused: files.length - take.length };
  }

  pause(): void { this.set({ paused: true }); }
  resume(): void { this.set({ paused: false }); }
  cancel(): void {
    if (!this.snapshot.running) return;
    this.cancelled = true;
    this.pending = [];
    this.set({ cancelling: true, items: this.snapshot.items.map((i) => (i.status === 'waiting' ? { ...i, status: 'cancelled', note: 'Cancelled before it started.' } : i)) });
  }
  /**
   * Tries again the files that failed or were cancelled, with the options they were first offered with. A file that already
   * went in is never imported twice: the library recognises it by its fingerprint and skips it. Returns how many were queued.
   */
  retryFailed(): number {
    if (this.snapshot.running) return 0;
    const again = this.snapshot.items.filter((i) => (i.status === 'failed' || i.status === 'cancelled') && this.offered.has(i.key));
    const files = again.map((i) => this.offered.get(i.key)!);
    if (!files.length) return 0;
    const keys = new Set(again.map((i) => i.key));
    this.set({ items: this.snapshot.items.filter((i) => !keys.has(i.key)) });
    for (const key of keys) this.offered.delete(key);
    this.start(files, { ...this.options, skipDuplicates: true });
    return files.length;
  }
  /** The files of the last imports, by queue key, kept in memory only so that a failed one can be tried again. */
  private offered = new Map<string, File>();
  clearFinished(): void { if (!this.snapshot.running) { this.offered.clear(); this.set({ items: [] }); } }

  private patchItem(key: string, patch: Partial<ImportItem>): void { this.set({ items: this.snapshot.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }); }

  private async run(): Promise<void> {
    this.set({ running: true, cancelling: false });
    try {
      while (this.pending.length && !this.cancelled) {
        while (this.snapshot.paused && !this.cancelled) await new Promise((r) => setTimeout(r, 200));
        if (this.cancelled) break;
        const next = this.pending.shift()!;
        this.patchItem(next.key, { status: 'working', note: '' });
        // One file at a time: the next is not even opened until this one is finished, so a thousand animations are never decoded together.
        const result = await this.importOne(next.file).catch((error: unknown) => ({ status: 'failed' as const, note: error instanceof Error ? error.message : 'It could not be imported.' }));
        this.patchItem(next.key, result);
        if (result.status === 'done' || result.status === 'skipped') this.offered.delete(next.key);
      }
    } finally {
      this.pending = [];
      await this.edit(() => this.read());
      this.set({ running: false, cancelling: false });
    }
  }

  private async importOne(file: File): Promise<Pick<ImportItem, 'status' | 'note' | 'assetId'>> {
    const inspected = await inspectOverlayFile(file);
    if (!inspected.ok) return { status: 'failed', note: inspected.error };
    const info = inspected.info;
    const existing = this.snapshot.assets.find((a) => a.fingerprint === info.fingerprint);
    if (existing && this.options.skipDuplicates) return { status: 'skipped', note: `Already in the library as “${existing.name}”.`, assetId: existing.id };
    if (this.snapshot.assets.length >= MAX_UNIVERSAL_ASSETS) return { status: 'failed', note: `The library holds ${MAX_UNIVERSAL_ASSETS} assets.` };
    let source: UniversalAsset['source'];
    let poolName = '';
    let fresh = false;
    if (this.options.storage === 'session') source = { origin: 'session' };
    else {
      const put = await putInPool(info.blob, info.fingerprint, info.mime);
      poolName = put.name; fresh = !put.reused; source = { origin: 'pool', name: put.name };
      // Integrity: what was written is read back and must be the file that was offered (same size, same identity).
      const back = await readPool(put.name);
      if (!back || back.size !== info.bytes || (await fingerprintBlob(back)) !== info.fingerprint) {
        if (fresh) await discardFresh(poolName);
        return { status: 'failed', note: 'The copy kept in this browser did not match the file, so it was discarded. Nothing was added.' };
      }
    }
    const head = new Uint8Array(await info.blob.slice(0, 65_536).arrayBuffer());
    const id = newAssetId();
    const name = uniqueName(this.options.naming === 'describe' ? descriptiveName(file.name) : baseName(file.name) || file.name, this.snapshot.assets.map((a) => a.name));
    const record = normalizeAsset({
      id, name, fileName: file.name, mime: info.mime, mediaKind: mediaKindOf(info.mime, info.kind === 'animation'), bytes: info.bytes, width: info.width, height: info.height,
      durationSec: info.durationSec, frames: info.frames, hasAlpha: hasTransparency(head, info.mime), fingerprint: info.fingerprint, source, category: this.options.category,
      tags: [], favorite: false, collections: [], roles: [], license: {}, addedAt: now(), updatedAt: now(), usedAt: '',
    });
    if (!record) { if (fresh) await discardFresh(poolName); return { status: 'failed', note: 'The file could not be recorded.' }; }
    if (this.options.storage === 'session') this.session.set(id, file);
    try {
      await this.edit(async () => {
        await putUniversal([record]);
        const thumb = await overlayThumbnail(info).catch(() => null);
        if (thumb) await putUniversalThumb(id, thumb).catch(() => undefined);
        await this.read();
      });
    } catch (error) {
      if (fresh) await discardFresh(poolName);
      throw error;
    }
    const roles: string[] = [];
    if (this.options.also.overlay) { await this.useAs(id, 'overlay', { place: false }); roles.push('overlay artwork'); }
    if (this.options.also.atmosphere) { await this.useAs(id, 'atmosphere', { place: false }); roles.push('atmospheric texture'); }
    for (const [key, role, label] of [['background', 'background', 'background layer'], ['foreground', 'foreground', 'foreground layer'], ['branding', 'branding', 'branding element'], ['reactive', 'reactive', 'reactive visual']] as const) {
      if (this.options.also[key]) { const made = await this.useAs(id, role, { place: false }); if (made.ok) roles.push(label); }
    }
    if (this.options.also.cinematic) { const made = await this.useAs(id, 'cinematic'); if (made.ok) roles.push('cinematic preset'); }
    return { status: 'done', note: roles.length ? `Also made: ${roles.join(', ')}.` : existing ? 'Added again (it was already here).' : '', assetId: id };
  }

  // ---------------------------------------------------------------- reading the media back
  /** The file itself, from wherever it lives; null when it cannot be read now. */
  async fileOf(asset: UniversalAsset): Promise<File | null> {
    const s = asset.source;
    if (s.origin === 'pool') return readPool(s.name);
    if (s.origin === 'folder') return this.host.readFolderFile(s.path);
    if (s.origin === 'session') return this.session.get(asset.id) ?? null;
    if (s.origin === 'preset') return this.host.readVariationFile(s.presetId, s.variationId);
    return this.overlayFile(s.assetId, s.variationId);
  }
  readOverlayFile(assetId: string, variationId: string): Promise<File | null> { return this.overlayFile(assetId, variationId); }
  private async overlayFile(assetId: string, variationId: string): Promise<File | null> {
    const v = this.host.overlayAssets().find((a) => a.id === assetId)?.variations.find((x) => x.id === variationId);
    if (!v) return null;
    if (v.source.kind === 'folder') return this.host.readFolderFile(v.source.path);
    if (v.source.kind === 'copy') {
      const { readSource } = await import('../media/overlayMedia');
      const got = await readSource(v, null);
      return 'blob' in got ? new File([got.blob], v.fileName, { type: v.mime }) : null;
    }
    return null;
  }

  /** "Where is it?" in words the operator can use. */
  locateSource(asset: UniversalAsset): string {
    const s = asset.source;
    if (s.origin === 'pool') return `Kept once in this browser’s shared storage (${s.name}); every use points at that one file.`;
    if (s.origin === 'folder') return `In your linked folder: ${s.path}. Nothing is copied.`;
    if (s.origin === 'preset') return `A cinematic you already imported: preset ${s.presetId} “${this.host.presetName(s.presetId)}”. Its media stays where it is.`;
    if (s.origin === 'overlay') return `Overlay artwork you already imported. Its media stays where it is.`;
    return 'Held for this tab only; it is gone when the tab closes.';
  }

  usageSnapshot(): UsageSnapshot {
    const variations = this.host.entries().flatMap((e) => e.variations.map((v) => ({
      presetId: e.presetId, presetName: e.name || this.host.presetName(e.presetId), variationId: v.id, fingerprint: v.fingerprint, ...(v.source.kind === 'copy' ? { storageName: v.source.storageName } : {}),
    })));
    const overlayVariations = this.host.overlayAssets().flatMap((a) => a.variations.map((v) => ({ assetId: a.id, assetName: a.name, variationId: v.id, fingerprint: v.fingerprint, ...(v.source.kind === 'copy' ? { blobId: v.source.blobId } : {}) })));
    return { variations, overlayVariations, ...this.host.extraUsage() };
  }
  usage(asset: UniversalAsset): Usage[] {
    // The record's own origin is not a "use": an asset adopted from a preset is that preset's media, which is shown as its use.
    return usageOf(asset, this.usageSnapshot());
  }
  /** Every role the asset is registered for: the persisted ones and the ones its current uses show. */
  rolesFor(asset: UniversalAsset): Set<Role> { return rolesOf(asset, this.roleUses(asset)); }

  /** Animated assets that lack a role (for the repair prompts). Assets already used in that role elsewhere are not listed. */
  missingRole(role: Role, assets: readonly UniversalAsset[] = this.snapshot.assets): UniversalAsset[] {
    return assets.filter((a) => roleSupport(a, role).ok && isAnimated(a) && !this.rolesFor(a).has(role));
  }

  /**
   * Registers roles on existing assets without importing anything again: overlay-type roles make sure the artwork exists
   * (sharing the stored file), cinematics are not made here. Returns what was registered and what could not be.
   */
  async enableRoles(assetIds: readonly string[], roles: readonly Role[]): Promise<{ registered: number; failed: string[] }> {
    let registered = 0;
    const failed: string[] = [];
    for (const id of assetIds) {
      const asset = this.snapshot.assets.find((a) => a.id === id);
      if (!asset) continue;
      for (const role of roles) {
        if (this.rolesFor(asset).has(role)) continue;
        if (role === 'cinematic' || role === 'variation') { failed.push(`${asset.name}: make a cinematic with “Use as cinematic”.`); continue; }
        const out = await this.useAs(id, role, { place: false });
        if (out.ok) registered += 1; else failed.push(`${asset.name}: ${out.error}`);
      }
    }
    return { registered, failed };
  }

  /**
   * Takes a role off an asset's registration (it stops being listed under that role) without touching anything placed: an
   * instance on the picture or a preset made from it keeps working, and the role still shows as "in use" while that is so.
   */
  removeRole(assetId: string, role: Role): Promise<void> { return this.update(assetId, (a) => ({ ...a, roles: a.roles.filter((r) => r !== role) })); }
  /** Several at once (Clear all). */
  async removeRoles(assetIds: readonly string[], roles: readonly Role[]): Promise<void> { for (const id of assetIds) for (const role of roles) await this.removeRole(id, role); }

  /** Writes the roles that current uses show onto the records (older assets get their roles recorded). Cheap when nothing changed. */
  private async recordUsedRoles(): Promise<void> {
    const have = await listUniversal();
    const changed: UniversalAsset[] = [];
    for (const a of have) {
      const used = this.roleUses(a);
      const missing = [...used].filter((r) => !a.roles.includes(r));
      if (missing.length) changed.push({ ...a, roles: [...a.roles, ...missing] });
    }
    if (changed.length) await putUniversal(changed);
  }

  roleUses(asset: UniversalAsset): Set<Role> {
    const out = new Set<Role>();
    for (const u of this.usage(asset)) {
      if (u.kind === 'cinematic') out.add('cinematic');
      if (u.kind === 'overlay-artwork') out.add('overlay');
      if (u.kind === 'overlay-instance') { const m = /\((\w+)\)$/.exec(u.label); out.add((m?.[1] as Role) ?? 'overlay'); }
    }
    return out;
  }

  // ---------------------------------------------------------------- using an asset in a role
  /** The overlay asset that holds this media: the existing one when there is one (nothing duplicated), else a new one sharing the bytes. */
  private async overlayAssetFor(asset: UniversalAsset): Promise<{ id: string } | { error: string }> {
    const category = asset.category === 'Uncategorized' ? 'Other' : asset.category;
    // A heavy animated picture plays from a video made from it (made once, kept in the shared pool, recorded on the asset).
    const heavy = needsPlaybackCopy({ animated: asset.mediaKind === 'animation', frames: asset.frames, width: asset.width, height: asset.height, bytes: asset.bytes });
    if (heavy) {
      const made = asset.playback ? this.host.findOverlayByFingerprint(asset.playback.fingerprint) : undefined;
      if (made) return { id: made.id };
      const original = await this.fileOf(asset);
      if (!original) return { error: 'The media cannot be read right now (it may be missing or need permission).' };
      const first = await inspectOverlayFile(original);
      if (!first.ok) return { error: first.error };
      this.notifyProgress(`Making a playable video from “${asset.name}”…`);
      const copy = await playable(first.info, asset.name, (f) => this.notifyProgress(`Making a playable video from “${asset.name}”: ${Math.round(f * 100)}%`));
      this.notifyProgress('');
      if (!copy.ok) return { error: copy.error };
      if (!copy.converted) return this.overlayFromInspected(asset, copy.info, category);
      const put = await putInPool(copy.info.blob, copy.info.fingerprint, copy.info.mime);
      const back = await readPool(put.name);
      if (!back || back.size !== copy.info.bytes) { if (!put.reused) await discardFresh(put.name); return { error: 'The video made from the picture did not store correctly, so it was discarded. Nothing was added.' }; }
      const shared = this.host.findOverlayByFingerprint(copy.info.fingerprint);
      const id = shared ? shared.id : await this.host.addOverlayFromPool(copy.info, `${asset.name}.webm`, put.name, category);
      const current = (await listUniversal()).find((a) => a.id === asset.id);
      if (current) await putUniversal([{ ...current, playback: { fingerprint: copy.info.fingerprint, poolName: put.name, bytes: copy.info.bytes, profile: copy.profile, width: copy.info.width, height: copy.info.height, hasAlpha: copy.hasAlpha }, updatedAt: now() }]);
      return { id };
    }
    const existing = this.host.findOverlayByFingerprint(asset.fingerprint);
    if (existing) return { id: existing.id };
    if (asset.source.origin === 'folder') {
      const added = await this.host.addOverlayFromFolder(asset.source.path, category);
      return added.ok ? { id: added.ids[0] } : { error: added.error };
    }
    const file = await this.fileOf(asset);
    if (!file) return { error: 'The media cannot be read right now (it may be missing or need permission).' };
    const inspected = await inspectOverlayFile(file);
    if (!inspected.ok) return { error: inspected.error };
    return this.overlayFromInspected(asset, inspected.info, category);
  }

  private lastActivityAt = 0;
  private notifyProgress(text: string): void {
    const now = performance.now();
    if (text && now - this.lastActivityAt < 250 && this.snapshot.activity) return;
    this.lastActivityAt = now;
    this.set({ activity: text });
  }

  /** Puts inspected media in the shared pool (once) and makes overlay artwork from it. */
  private async overlayFromInspected(asset: UniversalAsset, info: InspectedOverlay, category: string): Promise<{ id: string } | { error: string }> {
    const inspected = { info };
    // Pool files are shared directly; a cinematic's own stored copy is shared by name too. Anything else is put in the pool once.
    let poolName = '';
    if (asset.source.origin === 'pool') poolName = asset.source.name;
    else if (asset.source.origin === 'preset') {
      const entry = this.host.entries().find((e) => e.presetId === (asset.source as { presetId: string }).presetId);
      const v = entry?.variations.find((x) => x.id === (asset.source as { variationId: string }).variationId);
      if (v?.source.kind === 'copy') poolName = v.source.storageName;
    }
    if (!poolName) poolName = (await putInPool(inspected.info.blob, inspected.info.fingerprint, inspected.info.mime)).name;
    // The overlay artwork carries the library's descriptive name (never the stored file name), so every section shows the same name.
    return { id: await this.host.addOverlayFromPool(inspected.info, `${asset.name}${/\.[^.]+$/.exec(asset.fileName)?.[0] ?? ''}`, poolName, category) };
  }

  /**
   * Makes the asset available in a role. Overlay-type roles place an instance on the picture (unless `place` is false);
   * 'cinematic' makes a preset; 'variation' adds the media to `presetId`. Reuses what exists; never writes the bytes twice.
   */
  async useAs(assetId: string, role: Role, options: UseOptions = {}): Promise<{ ok: true; detail: string; presetId?: string; itemId?: string } | { ok: false; error: string }> {
    const asset = this.snapshot.assets.find((a) => a.id === assetId);
    if (!asset) return { ok: false, error: 'That asset is not in the library.' };
    const support = roleSupport(asset, role);
    if (!support.ok) return { ok: false, error: support.why };
    const result = await this.edit(async () => this.applyRole(asset, role, options));
    if (result.ok) {
      // The role is recorded on the asset (persisted), so every section of the workstation can list it by role.
      await this.edit(async () => {
        const current = (await listUniversal()).find((a) => a.id === assetId) ?? asset;
        await putUniversal([{ ...current, roles: [...new Set([...current.roles, role])], usedAt: now(), updatedAt: now() }]);
        await this.index(); await this.read();
      });
    }
    else this.host.notify(result.error, 'warn');
    return result;
  }

  private async applyRole(asset: UniversalAsset, role: Role, options: UseOptions): Promise<{ ok: true; detail: string; presetId?: string; itemId?: string } | { ok: false; error: string }> {
    if (role === 'cinematic' || role === 'variation') {
      const sameFile = this.host.entries().find((e) => e.variations.some((v) => asset.fingerprint && v.fingerprint === asset.fingerprint));
      if (role === 'cinematic' && sameFile) return { ok: true, detail: `Already a cinematic: preset ${sameFile.presetId}.`, presetId: sameFile.presetId };
      let presetId = options.presetId ?? '';
      if (role === 'cinematic') {
        const made = await this.host.createCinematic(options.name?.trim() || asset.name, asset.category === 'Uncategorized' ? 'Animations' : asset.category);
        if (!made) return { ok: false, error: 'A new preset could not be made (the preset list is full?).' };
        presetId = made;
      } else if (!presetId) return { ok: false, error: 'Choose the preset that gets this variation.' };
      const s = asset.source;
      let outcome: { added: number; problems: string[]; ids?: string[] };
      if (s.origin === 'folder') outcome = await this.host.addCinematicFromFolder(presetId, s.path);
      else {
        const file = await this.fileOf(asset);
        if (!file) return { ok: false, error: 'The media cannot be read right now (it may be missing or need permission).' };
        outcome = await this.host.addCinematicFile(presetId, file, s.origin === 'pool' ? s.name : undefined, options.label?.trim() || asset.name);
      }
      return outcome.added ? { ok: true, detail: role === 'cinematic' ? `Made preset ${presetId}.` : `Added as a variation of preset ${presetId}.`, presetId, itemId: outcome.ids?.[0] } : { ok: false, error: outcome.problems[0] ?? 'It could not be added.' };
    }
    const overlay = await this.overlayAssetFor(asset);
    if ('error' in overlay) return { ok: false, error: overlay.error };
    if (options.place === false) return { ok: true, detail: 'Available as overlay artwork.' };
    // The operator may pick the destination layer before activating; otherwise the role decides.
    const layer = options.layer ?? HOST_FOR_ROLE[role] ?? 'L4';
    // The instance remembers what it is for (it can be changed later); the layer decides where it is drawn.
    const itemId = this.host.placeOverlay(overlay.id, { name: options.name?.trim() || asset.name, layer, role: role as OverlayRole, ...roleDefaults(role) });
    return itemId ? { ok: true, detail: `${ROLE_LABELS[role]} placed.`, itemId } : { ok: false, error: 'It could not be placed (the overlay limit may be reached).' };
  }

  // ---------------------------------------------------------------- managing records
  private update(assetId: string, change: (a: UniversalAsset) => UniversalAsset): Promise<void> {
    return this.edit(async () => {
      const current = (await listUniversal()).find((a) => a.id === assetId);
      if (!current) return;
      const next = normalizeAsset({ ...change(current), updatedAt: now() });
      if (next) { await putUniversal([next]); await this.read(); }
    });
  }
  rename(assetId: string, name: string): Promise<void> { const taken = this.snapshot.assets.filter((a) => a.id !== assetId).map((a) => a.name); return name.trim() ? this.update(assetId, (a) => ({ ...a, name: uniqueName(name, taken) })) : Promise.resolve(); }
  setCategory(assetId: string, category: string): Promise<void> { return this.update(assetId, (a) => ({ ...a, category })); }
  toggleFavorite(assetId: string): Promise<void> { return this.update(assetId, (a) => ({ ...a, favorite: !a.favorite })); }
  setTags(assetId: string, tags: string[]): Promise<void> { return this.update(assetId, (a) => ({ ...a, tags })); }
  setLicense(assetId: string, license: UniversalAsset['license']): Promise<void> { return this.update(assetId, (a) => ({ ...a, license })); }
  setCollections(assetId: string, collections: string[]): Promise<void> { return this.update(assetId, (a) => ({ ...a, collections })); }
  /** Applies a change to many records in one go (bulk categorize, tag, collect). */
  bulk(assetIds: readonly string[], change: (a: UniversalAsset) => UniversalAsset): Promise<void> {
    return this.edit(async () => {
      const wanted = new Set(assetIds);
      const next = (await listUniversal()).filter((a) => wanted.has(a.id)).map((a) => normalizeAsset({ ...change(a), updatedAt: now() })).filter((a): a is UniversalAsset => a !== null);
      if (next.length) { await putUniversal(next); await this.read(); }
    });
  }
  /** Bulk rename with a pattern: "{name}", "{n}" (1, 2, …) and "{category}". */
  async bulkRename(assetIds: readonly string[], pattern: string): Promise<void> {
    const order = new Map(assetIds.map((id, i) => [id, i + 1]));
    const taken = this.snapshot.assets.filter((a) => !order.has(a.id)).map((a) => a.name);
    await this.bulk(assetIds, (a) => {
      const wanted = pattern.replace(/\{name\}/g, a.name).replace(/\{n\}/g, String(order.get(a.id))).replace(/\{category\}/g, a.category);
      const name = uniqueName(wanted, taken); taken.push(name);
      return { ...a, name };
    });
  }

  /**
   * Adds a record for media that a restore just put in the shared pool, keeping everything the backup knew about it (name,
   * category, tags, favourite, licence). Returns the new id, or null when this file is already in the library.
   */
  adopt(from: UniversalAsset | null, info: InspectedOverlay, fingerprint: string, poolName: string, fileName: string): Promise<string | null> {
    return this.edit(async () => {
      if ((await listUniversal()).some((a) => a.fingerprint === fingerprint)) return null;
      const names = this.snapshot.assets.map((a) => a.name);
      const id = from && !this.snapshot.assets.some((a) => a.id === from.id) ? from.id : newAssetId();
      const record = normalizeAsset({
        ...(from ?? {}), id, name: uniqueName(from?.name ?? descriptiveName(fileName), names), fileName, mime: info.mime, mediaKind: mediaKindOf(info.mime, info.kind === 'animation'),
        bytes: info.bytes, width: info.width, height: info.height, durationSec: info.durationSec, frames: info.frames, fingerprint, source: { origin: 'pool', name: poolName },
        relativePath: '', addedAt: from?.addedAt || now(), updatedAt: now(), usedAt: '',
      });
      if (!record) return null;
      await putUniversal([record]);
      const thumb = await overlayThumbnail(info).catch(() => null);
      if (thumb) await putUniversalThumb(id, thumb).catch(() => undefined);
      await this.read();
      return id;
    });
  }

  /** Files in the linked folder that are not in the library yet, for choosing from. Nothing is read beyond their names and sizes. */
  async folderCandidates(): Promise<{ path: string; size: number }[] | null> {
    const list = await this.host.listFolder();
    if (!list) return null;
    const known = new Set(this.snapshot.assets.flatMap((a) => (a.source.origin === 'folder' ? [a.source.path] : [])));
    return list.filter((f) => !known.has(f.path) && /\.(gif|webp|png|jpe?g|svg|webm|mp4|mov)$/i.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Adds files that stay where they are in the linked folder: nothing is copied, the record holds the relative path. */
  async addFromFolder(paths: readonly string[], category: string): Promise<{ added: number; skipped: number; problems: string[] }> {
    let added = 0; let skipped = 0; const problems: string[] = [];
    for (const path of paths) {
      const file = await this.host.readFolderFile(path);
      const inspected = file ? await inspectOverlayFile(file) : { ok: false as const, error: 'It is not in the linked folder any more.' };
      if (!inspected.ok) { problems.push(`${path}: ${inspected.error}`); continue; }
      if (this.snapshot.assets.some((a) => a.fingerprint === inspected.info.fingerprint)) { skipped += 1; continue; }
      const info = inspected.info;
      const id = newAssetId();
      const head = new Uint8Array(await info.blob.slice(0, 65_536).arrayBuffer());
      const record = normalizeAsset({
        id, name: uniqueName(descriptiveName(path.split('/').pop() ?? path), this.snapshot.assets.map((a) => a.name)), fileName: path.split('/').pop() ?? path, mime: info.mime, mediaKind: mediaKindOf(info.mime, info.kind === 'animation'),
        bytes: info.bytes, width: info.width, height: info.height, durationSec: info.durationSec, frames: info.frames, hasAlpha: hasTransparency(head, info.mime), fingerprint: info.fingerprint,
        source: { origin: 'folder', path }, category, addedAt: now(), updatedAt: now(),
      });
      if (!record) { problems.push(`${path}: it could not be recorded.`); continue; }
      await this.edit(async () => { await putUniversal([record]); const thumb = await overlayThumbnail(info).catch(() => null); if (thumb) await putUniversalThumb(id, thumb).catch(() => undefined); await this.read(); });
      added += 1;
    }
    return { added, skipped, problems };
  }

  /** Which assets cannot be read right now (the file is gone, moved, or needs permission). Reads headers only. */
  async checkMissing(): Promise<Set<string>> {
    const missing = new Set<string>();
    for (const a of this.snapshot.assets) {
      const file = await this.fileOf(a).catch(() => null);
      if (!file || (a.bytes && file.size !== a.bytes)) missing.add(a.id);
    }
    return missing;
  }

  /**
   * Replaces the media behind an asset. Only when nothing uses it: a use names the old file by its identity, so replacing
   * the bytes underneath would break it silently. For an asset that is in use, add the new file and use that instead.
   */
  async replaceMedia(assetId: string, file: File): Promise<{ ok: true } | { ok: false; reason: string }> {
    const asset = this.snapshot.assets.find((a) => a.id === assetId);
    if (!asset) return { ok: false, reason: 'That asset is not in the library.' };
    const uses = this.usage(asset);
    if (uses.length) return { ok: false, reason: `It is used by ${uses.length} thing${uses.length === 1 ? '' : 's'} (${uses.slice(0, 3).map((u) => u.label).join(', ')}), so its media is not swapped underneath them. Import the new file and use that, or remove those uses first.` };
    const inspected = await inspectOverlayFile(file);
    if (!inspected.ok) return { ok: false, reason: inspected.error };
    const info = inspected.info;
    if (this.snapshot.assets.some((a) => a.id !== assetId && a.fingerprint === info.fingerprint)) return { ok: false, reason: 'That file is already in the library as another asset.' };
    const put = await putInPool(info.blob, info.fingerprint, info.mime);
    const head = new Uint8Array(await info.blob.slice(0, 65_536).arrayBuffer());
    await this.update(assetId, (a) => ({ ...a, fileName: file.name, mime: info.mime, mediaKind: mediaKindOf(info.mime, info.kind === 'animation'), bytes: info.bytes, width: info.width, height: info.height, durationSec: info.durationSec, frames: info.frames, hasAlpha: hasTransparency(head, info.mime), fingerprint: info.fingerprint, source: { origin: 'pool', name: put.name }, relativePath: '' }));
    const thumb = await overlayThumbnail(info).catch(() => null);
    if (thumb) await this.edit(async () => { await putUniversalThumb(assetId, thumb).catch(() => undefined); await this.read(); });
    if (asset.source.origin === 'pool' && asset.source.name !== put.name && !(await this.stillUsed(asset.source.name))) await this.dropPoolFile(asset.source.name);
    return { ok: true };
  }

  /** Points a record at a file inside the linked folder (after a reconnection found it there). */
  relink(assetId: string, path: string): Promise<void> {
    return this.update(assetId, (a) => ({ ...a, source: { origin: 'folder', path }, relativePath: path }));
  }

  /** Removes the record (and the pooled file when nothing else uses it). Refused while anything uses the media. */
  async remove(assetId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const asset = this.snapshot.assets.find((a) => a.id === assetId);
    if (!asset) return { ok: true };
    // A record adopted from a preset or overlay is only an index entry: removing it leaves that media alone and is allowed.
    const adopted = asset.source.origin === 'preset' || asset.source.origin === 'overlay';
    if (!adopted) {
      const check = removalCheck(this.usage(asset));
      if (!check.allowed) return { ok: false, reason: check.reason };
    }
    await this.edit(async () => { await deleteUniversal([assetId]); await this.read(); });
    if (asset.source.origin === 'pool' && !(await this.stillUsed(asset.source.name))) await this.dropPoolFile(asset.source.name);
    this.session.delete(assetId);
    return { ok: true };
  }

  private async dropPoolFile(name: string): Promise<void> {
    const { deleteCopyIfUnused } = await import('../media/localStore');
    await deleteCopyIfUnused(name);
  }

  /** True when anything here still names this stored file: a library record, an overlay artwork, or a cinematic variation. */
  async stillUsed(storageName: string): Promise<boolean> {
    if ((await listUniversal()).some((a) => a.source.origin === 'pool' && a.source.name === storageName)) return true;
    const id = await poolBlobId(storageName);
    return this.host.overlayAssets().some((a) => a.variations.some((v) => v.source.kind === 'copy' && v.source.blobId === id));
  }

  // ---------------------------------------------------------------- diagnostics
  async diagnostics(): Promise<{ report: StorageReport; poolFiles: number; poolBytes: number; unusedPoolFiles: string[]; thumbBytes: number; duplicates: ReturnType<typeof duplicateGroups>; browser: { usedBytes: number; quotaBytes: number } | null }> {
    const assets = this.snapshot.assets;
    const names = await listCopyNames();
    const unused: string[] = [];
    let bytes = 0;
    const pool = names.filter((n) => n.startsWith('ua-'));
    for (const name of pool) {
      const file = await readCopy(name);
      bytes += file?.size ?? 0;
      if (!(await this.stillUsed(name)) && !this.host.entries().some((e) => e.variations.some((v) => v.source.kind === 'copy' && v.source.storageName === name))) unused.push(name);
    }
    const thumbs = await listUniversalThumbs().catch(() => []);
    const space = await storageEstimate().catch(() => null);
    return { report: storageReport(assets), poolFiles: pool.length, poolBytes: bytes, unusedPoolFiles: unused, thumbBytes: thumbs.reduce((n, t) => n + t.blob.size, 0), duplicates: duplicateGroups(assets), browser: space ? { usedBytes: space.usedBytes, quotaBytes: space.quotaBytes } : null };
  }

  /** Deletes the pool files that nothing uses. Only ever called when the operator asks. */
  async sweepPool(names: readonly string[]): Promise<number> {
    let removed = 0;
    for (const name of names) {
      if (await this.stillUsed(name) || this.host.entries().some((e) => e.variations.some((v) => v.source.kind === 'copy' && v.source.storageName === name))) continue;
      await this.dropPoolFile(name); removed += 1;
    }
    return removed;
  }

  dispose(): void {
    this.disposed = true;
    this.release?.();
    for (const entry of this.thumbUrls.values()) URL.revokeObjectURL(entry.url);
    this.thumbUrls.clear();
    this.listeners.clear();
  }
}

/** Starting placement for each role (the operator changes everything afterwards). */
function roleDefaults(role: Role): Partial<OverlayItem> {
  switch (role) {
    case 'background': return { x: 50, y: 50, scale: 100, opacity: 1, blend: 'normal' };
    case 'foreground': return { x: 50, y: 50, scale: 100, opacity: 0.9, blend: 'normal' };
    case 'atmosphere': return { x: 50, y: 50, scale: 100, opacity: 0.55, blend: 'screen' };
    case 'branding': return { x: 88, y: 90, scale: 16, opacity: 0.9, blend: 'normal' };
    // Reactive: starts with its opacity following the bass, within limits the operator can change (never above full).
    case 'reactive': return { x: 50, y: 50, scale: 100, opacity: 0.6, blend: 'screen', mods: [overlayMod('opacity', 'bass', 0.15, 0.9)] };
    case 'transition': return { x: 50, y: 50, scale: 100, opacity: 1, blend: 'normal', visible: false };
    default: return { x: 50, y: 50, scale: 40, blend: 'normal' };
  }
}
