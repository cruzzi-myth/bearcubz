// The self-service side of the Overlay Studio: the artwork library, saved configurations and bundles. It changes
// only this browser's own records — never an operator's files — and tells the show controller what changed.
import {
  BUNDLE_KIND, MAX_ASSETS, MAX_ASSET_VARIATIONS, MAX_CONFIGS, blobsInUse, cleanCategory, duplicateAsset, encodeBundle, normalizeAsset, normalizeConfig, planImport, readBundle, referencedAssets,
  sortAssets, uniqueName, withQuickSlot, withoutAsset, withoutAssetVariation,
  type AssetSource, type AssetVariation, type BundleAsset, type BundleManifest, type OverlayAsset, type OverlayConfig, type ParsedBundle,
} from '../lib/overlayAssets';
import { normalizeOverlays, type OverlayItem } from '../lib/graphics';
import { moveItem } from '../lib/sequence';
import { fingerprintBlob } from '../lib/mediaCheck';
import { safeRelativePath } from '../lib/mediaManifest';
import {
  deleteAssetRecord, deleteBlobs, deleteConfigRecord, deleteOverlayThumbs, listBlobIds, listConfigs, listOverlayAssets, listOverlayThumbs, putAssets, putBlob, putConfigs, putOverlayThumb,
} from '../media/overlayStore';
import { inspectOverlayFile, overlayThumbnail, type InspectedOverlay } from '../media/overlayImport';
import { playable } from '../media/playbackCopy';
import { readSource, type ArtworkState } from '../media/overlayMedia';
import { poolBlobId } from '../media/pool';
import { deleteGraphic, listGraphics } from '../media/localStore';
import { listCloudObjects, type CloudObject } from '../media/cloudStore';
import { listFiles, type LinkedFolder, type PermissionedDirectory } from '../media/linkedStore';

export type OverlayLibrarySnapshot = {
  loaded: boolean;
  assets: OverlayAsset[];
  configs: OverlayConfig[];
  /** Object URLs of thumbnails, by variation id. */
  thumbs: Record<string, string>;
  /** Variations that cannot be read right now, from the last check. */
  problems: Record<string, { state: ArtworkState; error: string }>;
  busy: string | null;
  error: string | null;
};
export const EMPTY_OVERLAY_LIBRARY: OverlayLibrarySnapshot = { loaded: false, assets: [], configs: [], thumbs: {}, problems: {}, busy: null, error: null };

export type StudioHost = {
  folder(): LinkedFolder;
  publish(snapshot: OverlayLibrarySnapshot): void;
  /** The artwork or its records changed: both windows must read the library again. */
  libraryChanged(): void;
  configsChanged(configs: OverlayConfig[]): void;
  /** Rewrites every look that is stored outside this library: the global one and each preset's own. */
  rewriteLooks(change: (items: OverlayItem[]) => OverlayItem[]): void;
  presetLooks(): Record<string, OverlayItem[]>;
  setPresetLooks(looks: Record<string, OverlayItem[]>): void;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
};

export type BundlePreview = { assets: number; reusedAssets: number; configs: number; reusedConfigs: number; presets: string[]; embeddedBytes: number; withoutFiles: string[]; skipped: string[] };
export type ImportOutcome = { ok: true; ids: string[] } | { ok: false; error: string };

const now = () => new Date().toISOString();
const id = (prefix: 'gfx' | 'oc' | 'av' | 'blob') => `${prefix}-${crypto.randomUUID().slice(0, 18)}`;
const ARTWORK_FILE = /\.(png|jpe?g|webp|gif|svg|webm|mp4|mov)$/i;
const EMBED_LIMIT_BYTES = 600_000_000;

const variationFrom = (info: InspectedOverlay, label: string, fileName: string, source: AssetSource, variationId = id('av')): AssetVariation => ({
  id: variationId, label: label.slice(0, 60) || 'Original', fileName: fileName.slice(0, 120), mime: info.mime, kind: info.kind, bytes: info.bytes, width: info.width, height: info.height,
  durationSec: info.durationSec, frames: info.frames, fingerprint: info.fingerprint, source, addedAt: now(),
});
const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, '').slice(0, 60) || 'Artwork';

export class OverlayStudio {
  snapshot: OverlayLibrarySnapshot = EMPTY_OVERLAY_LIBRARY;
  private host: StudioHost;
  private queue: Promise<unknown> = Promise.resolve();
  private thumbUrls = new Map<string, { at: number; url: string }>();
  private disposed = false;

  constructor(host: StudioHost) {
    this.host = host;
  }

  /** Edits run one at a time, so two quick clicks cannot undo each other. Slow reading happens before joining. */
  private edit<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private set(patch: Partial<OverlayLibrarySnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    if (!this.disposed) this.host.publish(this.snapshot);
  }

  private async read(): Promise<void> {
    const [assets, configs, thumbs] = await Promise.all([listOverlayAssets(), listConfigs(), listOverlayThumbs()]);
    const urls: Record<string, string> = {};
    const kept = new Set<string>();
    for (const thumb of thumbs) {
      kept.add(thumb.id);
      let known = this.thumbUrls.get(thumb.id);
      if (!known || known.at !== thumb.at) {
        if (known) URL.revokeObjectURL(known.url);
        known = { at: thumb.at, url: URL.createObjectURL(thumb.blob) };
        this.thumbUrls.set(thumb.id, known);
      }
      urls[thumb.id] = known.url;
    }
    for (const [key, entry] of this.thumbUrls) if (!kept.has(key)) { URL.revokeObjectURL(entry.url); this.thumbUrls.delete(key); }
    const present = new Set(assets.flatMap((a) => a.variations.map((v) => v.id)));
    this.set({ loaded: true, assets, configs, thumbs: urls, problems: Object.fromEntries(Object.entries(this.snapshot.problems).filter(([key]) => present.has(key))), error: null });
  }

  /** After a change: read what is stored (never assume it was written), then tell both windows. */
  private async changed(artwork = true): Promise<void> {
    await this.read();
    this.host.configsChanged(this.snapshot.configs);
    if (artwork) this.host.libraryChanged();
  }

  async load(): Promise<void> {
    await this.edit(async () => {
      try {
        await this.adoptEarlierArtwork();
        await this.changed();
      } catch {
        this.set({ loaded: true, error: 'The overlay library could not be opened: private browser storage is unavailable.' });
      }
    });
  }

  /** Artwork imported before the library existed appears in it, its bytes left where they are. */
  private async adoptEarlierArtwork(): Promise<void> {
    const [earlier, assets] = await Promise.all([listGraphics().catch(() => []), listOverlayAssets()]);
    const known = new Set(assets.flatMap((a) => [a.id, ...a.variations.flatMap((v) => (v.source.kind === 'legacy' ? [v.source.key] : []))]));
    let order = assets.reduce((n, a) => Math.max(n, a.order), 0);
    for (const graphic of earlier) {
      if (known.has(graphic.key)) continue;
      const inspected = await inspectOverlayFile(graphic.blob);
      const variationId = `av-${graphic.key.slice(4)}`.slice(0, 43);
      const source: AssetSource = { kind: 'legacy', key: graphic.key };
      const variation: AssetVariation = inspected.ok
        ? variationFrom(inspected.info, 'Original', graphic.name, source, variationId)
        // Refused by the stricter checks: kept visible, so it can be replaced rather than silently vanish.
        : { id: variationId, label: 'Original', fileName: graphic.name, mime: graphic.mime, kind: graphic.mime.startsWith('video/') ? 'video' : 'image', bytes: graphic.bytes, width: 0, height: 0, durationSec: 0, frames: 0, fingerprint: '', source, addedAt: now() };
      const asset = normalizeAsset({ id: graphic.key, name: baseName(graphic.name), category: 'Other', variations: [variation], activeId: variationId, order: (order += 1), addedAt: now() });
      if (!asset) continue;
      await putAssets([asset]);
      if (inspected.ok) { const thumb = await overlayThumbnail(inspected.info); if (thumb) await putOverlayThumb(variationId, thumb); }
      else this.host.notify(`Overlay artwork “${graphic.name}” no longer passes the checks: ${inspected.error}`, 'warn');
    }
  }

  asset(assetId: string): OverlayAsset | undefined {
    return this.snapshot.assets.find((a) => a.id === assetId);
  }

  config(configId: string): OverlayConfig | undefined {
    return this.snapshot.configs.find((c) => c.id === configId);
  }

  private failure(error: unknown): string {
    return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'This browser’s private storage is full.' : 'Private browser storage could not be written.';
  }

  /** Keeps a copy of the bytes in this browser and returns where they are. */
  private async keep(blob: Blob): Promise<AssetSource> {
    await navigator.storage.persist?.().catch(() => false);
    const blobId = id('blob');
    await putBlob(blobId, blob);
    return { kind: 'copy', blobId };
  }

  private async thumbnail(variationId: string, info: InspectedOverlay): Promise<void> {
    const thumb = await overlayThumbnail(info);
    if (thumb) await putOverlayThumb(variationId, thumb).catch(() => undefined);
    else await deleteOverlayThumbs([variationId]).catch(() => undefined);
  }

  private async addAsset(info: InspectedOverlay, fileName: string, source: AssetSource, category: string): Promise<string> {
    const assets = await listOverlayAssets();
    if (assets.length >= MAX_ASSETS) throw new Error(`The overlay library holds ${MAX_ASSETS} assets.`);
    const variation = variationFrom(info, 'Original', fileName, source);
    const asset: OverlayAsset = { id: id('gfx'), name: uniqueName(baseName(fileName), assets.map((a) => a.name)), category: cleanCategory(category), variations: [variation], activeId: variation.id, order: assets.reduce((n, a) => Math.max(n, a.order), 0) + 1, addedAt: now() };
    await this.thumbnail(variation.id, info);
    await putAssets([asset]);
    return asset.id;
  }

  /** One new asset per file, each kept as a copy in this browser. A refused file never stops the others. */
  async importFiles(files: readonly File[], category = 'Other'): Promise<ImportOutcome> {
    const added: string[] = [];
    const refused: string[] = [];
    for (const [index, file] of files.entries()) {
      this.set({ busy: `Checking ${index + 1} of ${files.length}: ${file.name}` });
      const inspected = await inspectOverlayFile(file);
      if (!inspected.ok) { refused.push(`${file.name}: ${inspected.error}`); continue; }
      // A heavy animation is not refused: a playable video is made from it (your file is not changed) and that is kept.
      this.set({ busy: `Making a playable video from ${file.name}…` });
      const prepared = await playable(inspected.info, file.name, (f) => this.set({ busy: `Making a playable video from ${file.name}: ${Math.round(f * 100)}%` }));
      if (!prepared.ok) { refused.push(`${file.name}: ${prepared.error}`); continue; }
      const stored = prepared.info;
      const storedName = prepared.converted ? `${file.name.replace(/\.[^.]+$/, '')}.webm` : file.name;
      try {
        added.push(await this.edit(async () => this.addAsset(stored, storedName, await this.keep(stored.blob), category)));
      } catch (error) {
        refused.push(`${file.name}: ${error instanceof Error && /holds/.test(error.message) ? error.message : this.failure(error)}`);
      }
    }
    await this.edit(() => this.changed());
    this.set({ busy: null });
    if (refused.length) this.host.notify(refused.slice(0, 3).join(' · ') + (refused.length > 3 ? ` · and ${refused.length - 3} more` : ''), 'error');
    return added.length ? { ok: true, ids: added } : { ok: false, error: refused[0] ?? 'No file was chosen.' };
  }

  /** The overlay asset that already holds this exact file (by fingerprint), if any: a file is never added twice. */
  findByFingerprint(fingerprint: string): OverlayAsset | undefined {
    return fingerprint ? this.snapshot.assets.find((a) => a.variations.some((v) => v.fingerprint === fingerprint)) : undefined;
  }

  /**
   * Adds artwork whose bytes are in the shared pool (the universal library put them there): nothing is copied.
   * Returns the existing overlay asset when this file is already one.
   */
  async addFromPool(info: InspectedOverlay, fileName: string, poolName: string, category = 'Other'): Promise<string> {
    const existing = this.findByFingerprint(info.fingerprint);
    if (existing) return existing.id;
    const blobId = await poolBlobId(poolName);
    const assetId = await this.edit(() => this.addAsset(info, fileName, { kind: 'copy', blobId }, category));
    await this.edit(() => this.changed());
    return assetId;
  }

  /** Artwork files in the linked show folder, for adding where they are. */
  async folderFiles(): Promise<{ path: string; size: number }[]> {
    const folder = this.host.folder();
    const directory = await folder.directory();
    if (!directory) return [];
    return (await listArtworkFiles(directory)).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Adds files that stay in the show folder: nothing is copied, and the folder's one permission covers them. */
  async addFromFolder(paths: readonly string[], category = 'Other'): Promise<ImportOutcome> {
    const added: string[] = [];
    const refused: string[] = [];
    for (const [index, path] of paths.entries()) {
      this.set({ busy: `Checking ${index + 1} of ${paths.length}: ${path}` });
      const file = safeRelativePath(path) ? await this.host.folder().fileAtPath(path) : null;
      const inspected = file ? await inspectOverlayFile(file) : { ok: false as const, error: 'It is not in the linked show folder.' };
      if (!inspected.ok) { refused.push(`${path}: ${inspected.error}`); continue; }
      added.push(await this.edit(() => this.addAsset(inspected.info, path.split('/').pop()!, { kind: 'folder', path }, category)));
    }
    await this.edit(() => this.changed());
    this.set({ busy: null });
    if (refused.length) this.host.notify(refused.slice(0, 3).join(' · '), 'error');
    return added.length ? { ok: true, ids: added } : { ok: false, error: refused[0] ?? 'Nothing was added.' };
  }

  cloudObjects(presetId: string): Promise<{ ok: true; objects: CloudObject[] } | { ok: false; error: string }> {
    return listCloudObjects(presetId, /\.(png|jpe?g|webp|webm|mp4)$/i);
  }

  /** Registers an object already in the private bucket. Nothing is uploaded and no public address is made. */
  async addFromCloud(path: string, category = 'Other'): Promise<ImportOutcome> {
    this.set({ busy: `Reading ${path}` });
    const found = await readSource({ source: { kind: 'cloud', path } } as AssetVariation, null);
    const inspected = 'blob' in found ? await inspectOverlayFile(found.blob) : { ok: false as const, error: found.error };
    if (!inspected.ok) { this.set({ busy: null }); this.host.notify(`${path}: ${inspected.error}`, 'error'); return { ok: false, error: inspected.error }; }
    const assetId = await this.edit(() => this.addAsset(inspected.info, path.split('/').pop()!, { kind: 'cloud', path }, category));
    await this.edit(() => this.changed());
    this.set({ busy: null });
    return { ok: true, ids: [assetId] };
  }

  /** Only inside edit(): rewrites one asset record from what is stored now. */
  private async rewrite(assetId: string, change: (asset: OverlayAsset) => OverlayAsset): Promise<OverlayAsset | null> {
    const current = (await listOverlayAssets()).find((a) => a.id === assetId);
    if (!current) return null;
    await putAssets([change(current)]);
    return current;
  }

  private async update(assetId: string, change: (asset: OverlayAsset) => OverlayAsset, artwork = true): Promise<void> {
    await this.edit(async () => { if (await this.rewrite(assetId, change)) await this.changed(artwork); });
  }

  rename(assetId: string, name: string): Promise<void> {
    const taken = this.snapshot.assets.filter((a) => a.id !== assetId).map((a) => a.name);
    return name.trim() ? this.update(assetId, (a) => ({ ...a, name: uniqueName(name, taken) })) : Promise.resolve();
  }

  setCategory(assetId: string, category: string): Promise<void> {
    return this.update(assetId, (a) => ({ ...a, category: cleanCategory(category) }), false);
  }

  renameVariation(assetId: string, variationId: string, label: string): Promise<void> {
    return label.trim() ? this.update(assetId, (a) => ({ ...a, variations: a.variations.map((v) => (v.id === variationId ? { ...v, label: label.trim().slice(0, 60) } : v)) }), false) : Promise.resolve();
  }

  /** The variation shown by every overlay that does not name one. */
  activate(assetId: string, variationId: string): Promise<void> {
    return this.update(assetId, (a) => (a.variations.some((v) => v.id === variationId) ? { ...a, activeId: variationId } : a));
  }

  moveVariation(assetId: string, variationId: string, delta: -1 | 1): Promise<void> {
    return this.update(assetId, (a) => { const from = a.variations.findIndex((v) => v.id === variationId); return from < 0 ? a : { ...a, variations: moveItem(a.variations, from, Math.min(a.variations.length - 1, Math.max(0, from + delta))) }; }, false);
  }

  /** Moves an asset up or down among the ones shown with it (the same category when one is chosen). */
  async move(assetId: string, delta: -1 | 1, shown: readonly string[]): Promise<void> {
    await this.edit(async () => {
      const assets = sortAssets(await listOverlayAssets()).map((a, index) => ({ ...a, order: index + 1 }));
      const at = shown.indexOf(assetId);
      const other = assets.find((a) => a.id === shown[at + delta]);
      const mine = assets.find((a) => a.id === assetId);
      if (!mine || !other) return;
      [mine.order, other.order] = [other.order, mine.order];
      await putAssets(assets);
      await this.changed(false);
    });
  }

  async duplicate(assetId: string): Promise<string | null> {
    return this.edit(async () => {
      const assets = await listOverlayAssets();
      const source = assets.find((a) => a.id === assetId);
      if (!source || assets.length >= MAX_ASSETS) return null;
      const copy = duplicateAsset(source, id('gfx'), () => id('av'), uniqueName(`${source.name} copy`, assets.map((a) => a.name)), assets.reduce((n, a) => Math.max(n, a.order), 0) + 1, now());
      // Earlier artwork has one stored original, which belongs to the asset it came with: the copy gets bytes of its own.
      for (const variation of copy.variations) {
        if (variation.source.kind !== 'legacy') continue;
        const found = await readSource(variation, null);
        if ('blob' in found) variation.source = await this.keep(found.blob);
      }
      const thumbs = await listOverlayThumbs();
      for (const [index, variation] of copy.variations.entries()) { const thumb = thumbs.find((t) => t.id === source.variations[index].id); if (thumb) await putOverlayThumb(variation.id, thumb.blob); }
      await putAssets([copy]);
      await this.changed();
      return copy.id;
    });
  }

  /** Only inside edit(): deletes stored bytes nothing refers to. */
  private async tidy(): Promise<void> {
    const used = blobsInUse(await listOverlayAssets());
    await deleteBlobs((await listBlobIds()).filter((key) => !used.has(key)));
  }

  /** …and the thumbnails and earlier-style originals of variations that were removed. */
  private async collect(removed: readonly AssetVariation[]): Promise<void> {
    await this.tidy();
    await deleteOverlayThumbs(removed.map((v) => v.id));
    for (const v of removed) if (v.source.kind === 'legacy') await deleteGraphic(v.source.key).catch(() => undefined);
  }

  async addVariation(assetId: string, file: File): Promise<boolean> {
    this.set({ busy: `Checking ${file.name}` });
    const inspected = await inspectOverlayFile(file);
    if (!inspected.ok) { this.set({ busy: null }); this.host.notify(`${file.name}: ${inspected.error}`, 'error'); return false; }
    const asset = this.asset(assetId);
    if (!asset || asset.variations.length >= MAX_ASSET_VARIATIONS) { this.set({ busy: null }); this.host.notify(`An asset holds ${MAX_ASSET_VARIATIONS} variations.`, 'warn'); return false; }
    // New bytes and the record that refers to them are written in one edit: a tidy-up cannot come between them.
    const added = await this.edit(async () => {
      try {
        const variation = variationFrom(inspected.info, baseName(file.name), file.name, await this.keep(inspected.info.blob));
        await this.thumbnail(variation.id, inspected.info);
        if (!(await this.rewrite(assetId, (a) => ({ ...a, variations: [...a.variations, variation] })))) return false;
        await this.changed();
        return true;
      } catch (error) {
        this.host.notify(`${file.name}: ${this.failure(error)}`, 'error');
        return false;
      }
    });
    this.set({ busy: null });
    return added;
  }

  /**
   * Gives a variation new bytes — a replacement, or a relink of a missing file — keeping its place, its name and
   * every overlay that shows it. The picture on screen stays until the new one is ready.
   */
  async replace(assetId: string, variationId: string, input: { file: File } | { folderPath: string }): Promise<boolean> {
    const file = 'file' in input ? input.file : await this.host.folder().fileAtPath(input.folderPath);
    if (!file) { this.host.notify('That file is not in the linked show folder.', 'error'); return false; }
    this.set({ busy: `Checking ${file.name}` });
    const inspected = await inspectOverlayFile(file);
    if (!inspected.ok) { this.set({ busy: null }); this.host.notify(`${file.name}: ${inspected.error}`, 'error'); return false; }
    const before = this.asset(assetId)?.variations.find((v) => v.id === variationId);
    if (!before) { this.set({ busy: null }); return false; }
    const replaced = await this.edit(async () => {
      try {
        const source: AssetSource = 'folderPath' in input ? { kind: 'folder', path: input.folderPath } : await this.keep(inspected.info.blob);
        const after = { ...variationFrom(inspected.info, before.label, file.name, source, variationId), addedAt: before.addedAt };
        await this.thumbnail(variationId, inspected.info);
        if (!(await this.rewrite(assetId, (a) => ({ ...a, variations: a.variations.map((v) => (v.id === variationId ? after : v)) })))) return false;
        // The old bytes go only now that nothing refers to them.
        await this.tidy();
        if (before.source.kind === 'legacy') await deleteGraphic(before.source.key).catch(() => undefined);
        await this.changed();
        return true;
      } catch (error) {
        this.host.notify(`${file.name}: ${this.failure(error)} The earlier picture is unchanged.`, 'error');
        return false;
      }
    });
    this.set({ busy: null, problems: replaced ? Object.fromEntries(Object.entries(this.snapshot.problems).filter(([key]) => key !== variationId)) : this.snapshot.problems });
    if (replaced) this.host.notify(before.fingerprint !== '' && before.fingerprint === inspected.info.fingerprint ? `Relinked “${before.label}”: it is the same file.` : `“${before.label}” now uses ${file.name}.`, 'info');
    return replaced;
  }

  async removeVariation(assetId: string, variationId: string): Promise<void> {
    const asset = this.asset(assetId);
    const variation = asset?.variations.find((v) => v.id === variationId);
    if (!asset || !variation) return;
    if (asset.variations.length === 1) return this.remove(assetId);
    await this.update(assetId, (a) => { const rest = a.variations.filter((v) => v.id !== variationId); return { ...a, variations: rest, activeId: a.activeId === variationId ? rest[0].id : a.activeId }; });
    await this.edit(async () => {
      this.host.rewriteLooks((items) => withoutAssetVariation(items, assetId, variationId));
      await this.rewriteConfigs((items) => withoutAssetVariation(items, assetId, variationId));
      await this.collect([variation]);
      await this.changed();
    });
  }

  /** Removes the asset and every overlay that shows it, in the live look, in presets and in saved configurations. */
  async remove(assetId: string): Promise<void> {
    await this.edit(async () => {
      const asset = (await listOverlayAssets()).find((a) => a.id === assetId);
      if (!asset) return;
      this.host.rewriteLooks((items) => withoutAsset(items, assetId));
      await this.rewriteConfigs((items) => withoutAsset(items, assetId));
      await deleteAssetRecord(assetId);
      await this.collect(asset.variations);
      await this.changed();
    });
  }

  private async rewriteConfigs(change: (items: OverlayItem[]) => OverlayItem[]): Promise<void> {
    const edited = (await listConfigs()).flatMap((c) => { const items = change(c.items); return JSON.stringify(items) === JSON.stringify(c.items) ? [] : [{ ...c, items, updatedAt: now() }]; });
    if (edited.length) await putConfigs(edited);
  }

  /** Reads every variation and records which cannot be shown, without putting anything on screen. */
  async check(onProgress?: (done: number, total: number) => void): Promise<number> {
    const all = this.snapshot.assets.flatMap((a) => a.variations);
    const problems: OverlayLibrarySnapshot['problems'] = {};
    for (const [index, variation] of all.entries()) {
      onProgress?.(index, all.length);
      const found = await readSource(variation, this.host.folder());
      if (!('blob' in found)) problems[variation.id] = { state: found.state, error: found.error };
      else if (variation.source.kind !== 'legacy' && variation.fingerprint && (await fingerprintBlob(found.blob)) !== variation.fingerprint) problems[variation.id] = { state: 'changed', error: 'The file’s contents differ from what was added.' };
    }
    onProgress?.(all.length, all.length);
    this.set({ problems });
    return Object.keys(problems).length;
  }

  /** Finds missing artwork in the show folder by size and contents, wherever it has been moved to. */
  async relinkFromFolder(): Promise<number> {
    await this.check();
    const missing = this.snapshot.assets.flatMap((a) => a.variations.filter((v) => this.snapshot.problems[v.id] && v.fingerprint).map((v) => ({ asset: a, variation: v })));
    const files = await this.folderFiles();
    let found = 0;
    for (const { asset, variation } of missing) {
      for (const candidate of files.filter((f) => f.size === variation.bytes)) {
        const file = await this.host.folder().fileAtPath(candidate.path);
        if (!file || (await fingerprintBlob(file)) !== variation.fingerprint) continue;
        await this.update(asset.id, (a) => ({ ...a, variations: a.variations.map((v) => (v.id === variation.id ? { ...v, source: { kind: 'folder', path: candidate.path }, fileName: candidate.path.split('/').pop()! } : v)) }));
        found += 1;
        break;
      }
    }
    await this.check();
    this.host.notify(missing.length ? `Relinked ${found} of ${missing.length} missing file${missing.length === 1 ? '' : 's'} from the show folder.` : 'No overlay artwork is missing.', found === missing.length ? 'info' : 'warn');
    return found;
  }

  // ------------------------------------------------------------------ saved configurations
  async saveConfig(name: string, items: readonly OverlayItem[], category = 'Other'): Promise<string | null> {
    return this.edit(async () => {
      const configs = await listConfigs();
      if (configs.length >= MAX_CONFIGS) { this.host.notify(`Up to ${MAX_CONFIGS} overlay configurations can be saved.`, 'warn'); return null; }
      const config = normalizeConfig({ id: id('oc'), name: uniqueName(name, configs.map((c) => c.name)), category, items: structuredClone(items), quickSlot: null, createdAt: now(), updatedAt: now() })!;
      await putConfigs([config]);
      await this.changed(false);
      return config.id;
    });
  }

  async updateConfig(configId: string, patch: Partial<Pick<OverlayConfig, 'name' | 'category' | 'items'>>): Promise<void> {
    await this.edit(async () => {
      const configs = await listConfigs();
      const current = configs.find((c) => c.id === configId);
      if (!current) return;
      const next = normalizeConfig({ ...current, ...patch, name: patch.name?.trim() ? uniqueName(patch.name, configs.filter((c) => c.id !== configId).map((c) => c.name)) : current.name, updatedAt: now() })!;
      await putConfigs([next]);
      await this.changed(false);
    });
  }

  async duplicateConfig(configId: string): Promise<string | null> {
    const source = this.config(configId);
    return source ? this.saveConfig(`${source.name} copy`, source.items, source.category) : null;
  }

  async deleteConfig(configId: string): Promise<void> {
    await this.edit(async () => { await deleteConfigRecord(configId); await this.changed(false); });
  }

  async setQuickSlot(configId: string, slot: number | null): Promise<void> {
    await this.edit(async () => { const changed = withQuickSlot(await listConfigs(), configId, slot); if (changed.length) await putConfigs(changed); await this.changed(false); });
  }

  // ------------------------------------------------------------------ bundles
  /** A file holding configurations, the artwork they use and (optionally) preset assignments. No full paths, ever. */
  async exportBundle(options: { configIds: readonly string[] | 'all'; includeFiles: boolean; includeAssignments: boolean }): Promise<{ ok: true; file: Blob; missing: string[] } | { ok: false; error: string }> {
    const configs = options.configIds === 'all' ? this.snapshot.configs : this.snapshot.configs.filter((c) => (options.configIds as readonly string[]).includes(c.id));
    const assignments = options.includeAssignments ? this.host.presetLooks() : {};
    const referenced = new Set([...configs.flatMap((c) => referencedAssets(c.items)), ...Object.values(assignments).flatMap((items) => referencedAssets(items))].map((r) => r.assetId));
    const chosen = options.configIds === 'all' ? this.snapshot.assets : this.snapshot.assets.filter((a) => referenced.has(a.id));
    const parts: Blob[] = [];
    const missing: string[] = [];
    let offset = 0;
    const assets: BundleAsset[] = [];
    for (const asset of chosen) {
      const variations: BundleAsset['variations'] = [];
      for (const variation of asset.variations) {
        if (!options.includeFiles || variation.source.kind === 'cloud') { variations.push(variation); continue; }
        this.set({ busy: `Adding ${variation.fileName}` });
        const found = await readSource(variation, this.host.folder());
        if (!('blob' in found)) { missing.push(`${asset.name} — ${variation.label}`); variations.push(variation); continue; }
        if (offset + found.blob.size > EMBED_LIMIT_BYTES) { this.set({ busy: null }); return { ok: false, error: 'The artwork is larger than one bundle can hold (600 MB). Export fewer configurations, or leave the files out and relink them on the other machine.' }; }
        variations.push({ ...variation, embedded: { offset, length: found.blob.size } });
        parts.push(found.blob);
        offset += found.blob.size;
      }
      assets.push({ ...asset, variations });
    }
    this.set({ busy: null });
    const manifest: BundleManifest = { kind: BUNDLE_KIND, schema: 1, exportedAt: now(), configs, assets, assignments };
    return { ok: true, file: encodeBundle(manifest, parts), missing };
  }

  async inspectBundle(file: Blob): Promise<{ ok: true; bundle: ParsedBundle; preview: BundlePreview } | { ok: false; error: string }> {
    const read = await readBundle(file);
    if (!read.ok) return read;
    const plan = planImport(read.bundle.manifest, this.snapshot.assets, this.snapshot.configs, id);
    return {
      ok: true, bundle: read.bundle,
      preview: {
        assets: plan.assets.length, reusedAssets: plan.reusedAssets, configs: plan.configs.length, reusedConfigs: plan.reusedConfigs, presets: Object.keys(plan.assignments).sort(),
        embeddedBytes: plan.assets.reduce((n, a) => n + a.variations.reduce((m, v) => m + (v.embedded?.length ?? 0), 0), 0),
        withoutFiles: plan.assets.flatMap((a) => a.variations.filter((v) => !v.embedded && v.source.kind !== 'cloud').map((v) => `${a.name} — ${v.label}`)),
        skipped: read.bundle.skipped,
      },
    };
  }

  /** Adds what the bundle holds. Every file inside is checked exactly as if it had been imported by hand. */
  async importBundle(file: Blob, bundle: ParsedBundle, applyAssignments: boolean): Promise<{ assets: number; configs: number; refused: string[] }> {
    const refused: string[] = [];
    const plan = planImport(bundle.manifest, this.snapshot.assets, this.snapshot.configs, id);
    let added = 0;
    for (const asset of plan.assets) {
      const variations: AssetVariation[] = [];
      const checked: { variation: AssetVariation; info: InspectedOverlay }[] = [];
      for (const { embedded, ...variation } of asset.variations) {
        if (!embedded) {
          // Without its bytes a copy cannot be shown until relinked: say so, rather than pointing at another machine's store.
          variations.push(variation.source.kind === 'copy' || variation.source.kind === 'legacy' ? { ...variation, source: { kind: 'copy', blobId: id('blob') } } : variation);
          continue;
        }
        this.set({ busy: `Checking ${variation.fileName}` });
        const slice = file.slice(bundle.dataStart + embedded.offset, bundle.dataStart + embedded.offset + embedded.length);
        const inspected = await inspectOverlayFile(slice);
        if (!inspected.ok) { refused.push(`${asset.name} — ${variation.label}: ${inspected.error}`); continue; }
        if (variation.fingerprint && inspected.info.fingerprint !== variation.fingerprint) { refused.push(`${asset.name} — ${variation.label}: the file inside the bundle is not the one it lists.`); continue; }
        checked.push({ variation, info: inspected.info });
        variations.push(variation);
      }
      await this.edit(async () => {
        // What a file is comes from the file itself, not from the bundle's description of it.
        for (const { variation, info } of checked) {
          const real = { ...variationFrom(info, variation.label, variation.fileName, await this.keep(info.blob), variation.id), addedAt: variation.addedAt };
          await this.thumbnail(real.id, info);
          variations[variations.indexOf(variation)] = real;
        }
        const clean = normalizeAsset({ ...asset, variations });
        if (clean) { await putAssets([clean]); added += 1; }
      });
    }
    await this.edit(async () => {
      const kept = new Set((await listOverlayAssets()).map((a) => a.id));
      const refusedIds = new Set(plan.assets.map((a) => a.id).filter((assetId) => !kept.has(assetId)));
      const without = (items: OverlayItem[]) => normalizeOverlays(items.filter((o) => !o.assetId || !refusedIds.has(o.assetId)));
      await putConfigs(plan.configs.map((c) => ({ ...c, items: without(c.items), updatedAt: now() })));
      await this.changed();
      if (applyAssignments) this.host.setPresetLooks(Object.fromEntries(Object.entries(plan.assignments).map(([presetId, items]) => [presetId, without(items)])));
    });
    this.set({ busy: null });
    return { assets: added, configs: plan.configs.length, refused };
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.thumbUrls.values()) URL.revokeObjectURL(entry.url);
    this.thumbUrls.clear();
  }
}

async function listArtworkFiles(directory: PermissionedDirectory): Promise<{ path: string; size: number }[]> {
  return (await listFiles(directory, '', 0, [], ARTWORK_FILE)).filter((f) => ARTWORK_FILE.test(f.path));
}
