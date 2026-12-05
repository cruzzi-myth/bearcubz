// Resolves "what can actually be played for preset N on this machine right now". If the operator made a variation
// active, it is that file and no other. Otherwise the automatic original: a session-only file, then the linked
// original, then a copy in this browser, then private cloud. Nothing is downloaded or decoded until a preset is used.
import { judgeVideo, type Verification } from '../lib/mediaCheck';
import type { Preset } from '../registry/registry';
import { listAssets, listCustom, listThumbs, putThumb, readMediaFile, removeMedia, saveMedia, type LocalAsset } from './localStore';
import { inspectVideo } from './probe';
import { listCloudAssets, signedUrl, type CloudAsset } from './cloudStore';
import { LinkedFolder, type FolderState, type LinkedEntry } from './linkedStore';
import { VariationLibrary } from './variationLibrary';
import { ConversionQueue } from './animationQueue';
import { DerivedMedia, isPictureName } from './derivedMedia';
import { fingerprintBlob } from '../lib/mediaCheck';
import { emptyEntry, type PresetEntry, type Variation, type VariationState } from '../lib/assetLibrary';
import { LinkLeases } from '../lib/linkLeases';
import type { KnownMaster, MediaManifest } from '../lib/mediaManifest';

export type Origin = 'linked' | 'local' | 'session' | 'cloud' | 'file';
export type Availability =
  | { kind: 'ready'; origin: Origin; verification: Verification; durationSec: number; width: number; height: number; notes: string[]; fileName?: string; path?: string; variationId?: string; label?: string }
  | { kind: 'missing'; reason: 'not-produced' | 'not-imported' | 'copy-lost' | 'needs-permission' | 'link-lost' | 'variation-missing' | 'variation-changed' | 'variation-permission' | 'variation-session'; variationId?: string; label?: string };

export type LibrarySnapshot = {
  loaded: boolean;
  availability: Record<string, Availability>;
  /** The automatic original of each preset, whether or not a variation is on air instead. */
  originals: Record<string, Availability>;
  entries: Record<string, PresetEntry>;
  variationStates: Record<string, VariationState>;
  /** Individually added files waiting for Chrome's permission after a restart. */
  filesNeedingPermission: number;
  thumbnails: Record<string, string>;
  cloudError: string | null;
  localError: string | null;
  folder: FolderState;
};

export const EMPTY_LIBRARY: LibrarySnapshot = { loaded: false, availability: {}, originals: {}, entries: {}, variationStates: {}, filesNeedingPermission: 0, thumbnails: {}, cloudError: null, localError: null, folder: { kind: 'none' } };

export type LinkSummary = { linked: string[]; artwork: number; problems: string[] };

/** What a preset's media is compared against: the runtime copy on record and the untouched master it came from. */
export const expectedFor = (preset: Preset) => (preset.video ? { ...preset.video, master: preset.video.source ? { bytes: preset.video.source.bytes, fingerprint: preset.video.source.fingerprint } : undefined } : null);

export class MediaLibrary {
  private local = new Map<string, LocalAsset>();
  private lost = new Set<string>();
  private session = new Map<string, { file: Blob; asset: LocalAsset }>();
  private cloud = new Map<string, CloudAsset>();
  private objectUrls = new Map<string, string>();
  /** Players take hold of the video links they use here; a replaced link is released only when none still does. */
  readonly links = new LinkLeases((url) => URL.revokeObjectURL(url), (work) => { setTimeout(work, 0); });
  private thumbUrls = new Map<string, { url: string; at: number; bytes: number }>();
  private cloudError: string | null = null;
  private localError: string | null = null;
  private loaded = false;
  private revisions = new Map<string, number>();
  readonly folder = new LinkedFolder();
  /** Animated and still pictures are converted to video here, one at a time, in a worker (see media/animationQueue.ts). */
  readonly conversions = new ConversionQueue();
  readonly derived = new DerivedMedia(this.conversions);
  readonly variations = new VariationLibrary(this.folder, this.derived);
  /** In the projector window: the variation the workstation says is on air ('' = the automatic original). */
  private followed = new Map<string, string>();
  /** Files the workstation handed to this (projector) window, tagged with the variation they belong to. */
  private adopted = new Map<string, { key: string; file: Blob }>();
  /** Files handed out for linked/session presets, so the projector window can be given the same file. */
  private handles = new Map<string, Blob>();

  /**
   * This machine's media only. Never waits for the network, so local video is usable at once even on bad venue Wi-Fi.
   * `checkVariations` is off in the projector, which only needs to know where the one on-air file is.
   */
  async refresh(options: { checkVariations?: boolean } = {}): Promise<void> {
    try {
      const assets = await listAssets();
      this.local = new Map(assets.map((a) => [a.presetId, a]));
      this.lost.clear();
      await Promise.all(assets.map(async (a) => { if (!(await readMediaFile(a))) this.lost.add(a.presetId); }));
      await this.refreshThumbs();
      await this.folder.load();
      this.localError = null;
    } catch {
      this.localError = 'Private browser storage is unavailable; imported video will last only until this tab closes.';
    }
    try {
      await this.variations.load();
      if (options.checkVariations !== false) {
        // Presets added by the earlier version are carried into the library. Only here, from a list just read from
        // storage and only in the workstation: an older copy of that list would bring deleted presets back.
        for (const old of await listCustom()) if (!this.variations.entry(old.presetId)) await this.variations.save({ ...emptyEntry(old.presetId, true), name: old.name });
        await this.variations.checkAll();
      }
    } catch {
      this.localError ??= 'The asset library could not be opened in this browser.';
    }
    this.loaded = true;
  }

  /** One object URL per picture, replaced only when the picture changes, so a large library does not flicker. */
  async refreshThumbs(): Promise<void> {
    const thumbs = await listThumbs();
    const next = new Map<string, { url: string; at: number; bytes: number }>();
    for (const thumb of thumbs) {
      const previous = this.thumbUrls.get(thumb.presetId);
      const at = thumb.at ?? 0;
      next.set(thumb.presetId, previous && previous.at === at && previous.bytes === thumb.blob.size ? previous : { url: URL.createObjectURL(thumb.blob), at, bytes: thumb.blob.size });
    }
    const kept = new Set([...next.values()].map((t) => t.url));
    for (const { url } of this.thumbUrls.values()) if (!kept.has(url)) URL.revokeObjectURL(url);
    this.thumbUrls = next;
  }

  /** The private cloud catalogue, fetched separately and added when (if) it answers. A failure keeps what was known. */
  async refreshCloud(): Promise<void> {
    const cloud = await listCloudAssets();
    if (cloud.ok) this.cloud = new Map(cloud.assets.map((a) => [a.preset_id, a]));
    this.cloudError = cloud.ok ? null : cloud.error;
  }

  availability(preset: Preset): Availability {
    const variation = this.variations.active(preset.id);
    if (!variation) return this.originalAvailability(preset);
    const state = this.variations.state(variation.id);
    const tag = { variationId: variation.id, label: variation.label };
    if (state === 'ready') {
      const origin: Origin = variation.source.kind === 'folder' ? 'linked' : variation.source.kind === 'copy' ? 'local' : variation.source.kind;
      return { kind: 'ready', origin, verification: variation.verification, durationSec: variation.durationSec, width: variation.width, height: variation.height, notes: variation.notes, fileName: variation.fileName, path: variation.source.kind === 'folder' ? variation.source.path : undefined, ...tag };
    }
    return { kind: 'missing', reason: state === 'needs-permission' ? 'variation-permission' : state === 'changed' ? 'variation-changed' : state === 'session-ended' ? 'variation-session' : 'variation-missing', ...tag };
  }

  originalAvailability(preset: Preset): Availability {
    // Order: a file chosen for this tab, then the linked original, then the copy in browser storage, then cloud.
    const linked = this.session.has(preset.id) ? null : this.folder.entry(preset.id);
    if (linked) return { kind: 'ready', origin: 'linked', verification: linked.verification, durationSec: linked.durationSec, width: linked.width, height: linked.height, notes: linked.notes, fileName: linked.fileName, path: linked.path };
    const local = this.local.get(preset.id);
    const stored = local && !this.lost.has(preset.id) ? local : null;
    const asset = this.session.get(preset.id)?.asset ?? stored;
    if (asset) {
      return { kind: 'ready', origin: this.session.has(preset.id) ? 'session' : 'local', verification: asset.verification, durationSec: asset.durationSec, width: asset.width, height: asset.height, notes: asset.notes, fileName: asset.fileName };
    }
    const cloud = this.cloud.get(preset.id);
    if (cloud?.video_path && cloud.duration_sec) {
      const verified = preset.video !== null && cloud.fingerprint === preset.video.fingerprint;
      return { kind: 'ready', origin: 'cloud', verification: verified ? 'verified' : 'operator', durationSec: Number(cloud.duration_sec), width: cloud.width ?? 0, height: cloud.height ?? 0, notes: [] };
    }
    return { kind: 'missing', reason: this.folder.problem(preset.id) ?? (local ? 'copy-lost' : preset.video ? 'not-imported' : 'not-produced') };
  }

  snapshot(presets: readonly Preset[]): LibrarySnapshot {
    const entries = this.variations.all();
    return {
      loaded: this.loaded,
      availability: Object.fromEntries(presets.map((p) => [p.id, this.availability(p)])),
      originals: Object.fromEntries(presets.map((p) => [p.id, this.originalAvailability(p)])),
      entries: Object.fromEntries(entries.map((e) => [e.presetId, e])),
      variationStates: Object.fromEntries(entries.flatMap((e) => e.variations.map((v) => [v.id, this.variations.state(v.id)]))),
      filesNeedingPermission: this.variations.needingPermission().length,
      thumbnails: Object.fromEntries([...this.thumbUrls].map(([id, t]) => [id, t.url])),
      cloudError: this.cloudError,
      localError: this.localError,
      folder: this.folder.state,
    };
  }

  revision(presetId: string): number {
    return this.revisions.get(presetId) ?? 0;
  }

  /** An address for previewing the automatic original, even while a variation is on air. Revoke it when `local`. */
  async originalUrl(preset: Preset): Promise<{ url: string; local: boolean } | null> {
    const found = this.originalAvailability(preset);
    if (found.kind !== 'ready') return null;
    const stored = this.local.get(preset.id);
    const blob = this.session.get(preset.id)?.file ?? (await this.folder.file(preset.id)) ?? (stored ? await readMediaFile(stored) : null);
    if (blob) return { url: URL.createObjectURL(blob), local: true };
    const cloud = this.cloud.get(preset.id);
    const url = cloud?.video_path ? await signedUrl(cloud.video_path) : null;
    return url ? { url, local: false } : null;
  }

  /** Which media this preset plays: a variation id, or '' for the automatic original. */
  mediaKey(presetId: string): string {
    return this.followed.get(presetId) ?? this.variations.entry(presetId)?.activeId ?? '';
  }

  /**
   * The automatic original described as a variation, so that a duplicated preset keeps playing it. Nothing is copied:
   * the new variation refers to the same linked file, browser copy or cloud object.
   */
  /** The official masters (and any media) copied into this browser, for a backup: their records, and the file of one. */
  localAssets(): LocalAsset[] { return [...this.local.values()]; }
  async localFile(presetId: string): Promise<File | null> { const a = this.local.get(presetId); return a ? readMediaFile(a).catch(() => null) : null; }
  /**
   * Puts a master back as this browser's copy WITHOUT probing it again (a converted picture is a video with no duration in its header, which a probe
   * would refuse). Its identity is checked against the fingerprint the backup recorded; the recorded duration, size and notes are kept.
   */
  async restoreLocal(presetId: string, file: File, meta: { fileName: string; mimeType: string; fingerprint: string; durationSec: number; width: number; height: number; verification: Verification; notes: string[] }): Promise<boolean> {
    if ((await fingerprintBlob(file)) !== meta.fingerprint) return false;
    try {
      const saved = await saveMedia(file, { presetId, fileName: meta.fileName.slice(0, 120), mimeType: meta.mimeType || file.type, bytes: file.size, fingerprint: meta.fingerprint, durationSec: meta.durationSec, width: meta.width, height: meta.height, verification: meta.verification, notes: [...meta.notes, 'Restored from a backup.'], version: (this.local.get(presetId)?.version ?? 0) + 1, importedAt: new Date().toISOString() });
      this.local.set(presetId, saved); this.lost.delete(presetId); this.bump(presetId); return true;
    } catch { return false; }
  }
  hasLocal(presetId: string): boolean { return this.local.has(presetId) && !this.lost.has(presetId); }

  originalAsVariation(preset: Preset): { variation: Omit<Variation, 'id' | 'loop' | 'addedAt' | 'label'>; session?: Blob } | null {
    const found = this.originalAvailability(preset);
    if (found.kind !== 'ready') return null;
    const common = { verification: found.verification, durationSec: found.durationSec, width: found.width, height: found.height, notes: found.notes };
    const session = this.session.get(preset.id);
    if (session) return { variation: { ...common, source: { kind: 'session' }, fileName: session.asset.fileName, mimeType: session.asset.mimeType, bytes: session.asset.bytes, fingerprint: session.asset.fingerprint }, session: session.file };
    const linked = this.folder.entry(preset.id);
    if (linked) return { variation: { ...common, source: { kind: 'folder', path: linked.path }, fileName: linked.fileName, mimeType: '', bytes: linked.bytes, fingerprint: linked.fingerprint } };
    const stored = this.local.get(preset.id);
    if (stored && !this.lost.has(preset.id)) return { variation: { ...common, source: { kind: 'copy', storageName: stored.storageName }, fileName: stored.fileName, mimeType: stored.mimeType, bytes: stored.bytes, fingerprint: stored.fingerprint } };
    const cloud = this.cloud.get(preset.id);
    return cloud?.video_path ? { variation: { ...common, source: { kind: 'cloud', path: cloud.video_path }, fileName: cloud.video_path.split('/').pop()!, mimeType: '', bytes: Number(cloud.bytes ?? 0), fingerprint: '' } } : null;
  }

  /** Projector side: play exactly what the workstation says is on air. */
  follow(presetId: string, variationId: string): void {
    this.followed.set(presetId, variationId);
  }

  private cacheKey(presetId: string): string {
    return `${presetId}|${this.mediaKey(presetId)}`;
  }

  /** A playable URL, or null. `forceFresh` re-reads storage / re-signs (used by playback error recovery). */
  async urlFor(presetId: string, forceFresh = false): Promise<string | null> {
    const cacheKey = this.cacheKey(presetId);
    const cached = this.objectUrls.get(cacheKey);
    if (cached && !forceFresh) return cached;
    const key = this.mediaKey(presetId);
    const adopted = this.adopted.get(presetId);
    let blob: Blob | null = adopted && adopted.key === key ? adopted.file : null;
    if (!blob && key) {
      const variation = this.variations.find(presetId, key);
      if (!variation) return null; // never substitute a different video for the one asked for
      if (variation.source.kind === 'cloud') return signedUrl(variation.source.path);
      blob = await this.variations.file(variation);
      if (!blob) return null;
    }
    if (!blob) {
      const session = this.session.get(presetId);
      const stored = this.local.get(presetId);
      blob = session?.file ?? (await this.folder.file(presetId)) ?? (stored ? await readMediaFile(stored) : null);
    }
    if (blob) {
      this.handles.set(cacheKey, blob);
      if (cached) this.links.retire(cached); // released once no player uses it
      const url = URL.createObjectURL(blob);
      this.objectUrls.set(cacheKey, url);
      return url;
    }
    const cloud = this.cloud.get(presetId);
    return cloud?.video_path ? signedUrl(cloud.video_path) : null;
  }

  /**
   * The file itself where the projector may not be able to read it on its own (session-only files, linked originals
   * and files picked one by one), so that it needs no permission prompt of its own.
   */
  sessionFile(presetId: string): Blob | null {
    const key = this.mediaKey(presetId);
    const handed = this.handles.get(this.cacheKey(presetId)) ?? null;
    if (key) {
      const kind = this.variations.find(presetId, key)?.source.kind;
      return kind === 'session' || kind === 'file' || kind === 'folder' ? handed : null;
    }
    return this.session.get(presetId)?.file ?? (this.folder.entry(presetId) ? handed : null);
  }

  /** Used by the projector window to accept a file sent by the workstation. */
  adoptSessionFile(presetId: string, file: Blob, key: string): void {
    this.adopted.set(presetId, { key, file });
    this.forgetUrls(presetId);
  }

  /** Drops cached addresses for a preset. Each is released once no player uses it. */
  private forgetUrls(presetId: string): void {
    for (const [cacheKey, url] of this.objectUrls) {
      if (!cacheKey.startsWith(`${presetId}|`)) continue;
      this.objectUrls.delete(cacheKey);
      this.links.retire(url);
    }
    for (const cacheKey of this.handles.keys()) if (cacheKey.startsWith(`${presetId}|`)) this.handles.delete(cacheKey);
  }

  /** Call after anything that changes what a preset plays, so both windows load it afresh. */
  bump(presetId: string): void {
    this.revisions.set(presetId, this.revision(presetId) + 1);
    this.forgetUrls(presetId);
  }

  /**
   * Links a folder of original masters. Each candidate is checked with the real decoder; a preset that has a known
   * master only links to a file that IS that master (or its runtime copy), unless the manifest names the file.
   */
  async linkFolder(presets: readonly Preset[], importedManifest: MediaManifest | null = null): Promise<LinkSummary | null> {
    const handle = await this.folder.choose();
    if (!handle) return null;
    const known: KnownMaster[] = presets.filter((p) => p.video).map((p) => ({ id: p.id, sizes: [p.video!.bytes, ...(p.video!.source ? [p.video!.source.bytes] : [])] }));
    const scan = await this.folder.scan(handle, known, presets.map((p) => p.id), importedManifest);
    const entries: Record<string, LinkedEntry> = {};
    const problems: string[] = scan.manifestError ? [scan.manifestError] : [];
    for (const candidate of scan.videos) {
      const preset = presets.find((p) => p.id === candidate.presetId)!;
      const named = scan.manifest?.presets[preset.id]?.video;
      for (const path of candidate.paths) {
        const file = await this.folder.read(handle, path);
        if (!file) { problems.push(`${preset.name}: “${path}” was not found.`); continue; }
        let probed;
        try { probed = await inspectVideo(file); } catch { problems.push(`${preset.name}: this browser cannot play “${path}”.`); continue; }
        const verdict = judgeVideo(probed, expectedFor(preset));
        if (!verdict.ok) { problems.push(`${preset.name}: ${verdict.error}`); continue; }
        if (preset.video && verdict.verification !== 'verified' && !named) continue;
        entries[preset.id] = { path, fileName: file.name, bytes: probed.bytes, fingerprint: probed.fingerprint, durationSec: probed.durationSec, width: probed.width, height: probed.height, verification: verdict.verification, notes: verdict.notes };
        if (verdict.verification === 'verified' && verdict.matched === 'master') break; // prefer the untouched master
      }
    }
    let artwork = 0;
    for (const [presetId, path] of Object.entries(scan.artwork)) {
      const file = await this.folder.read(handle, path);
      if (file && file.size < 5_000_000) { await putThumb(presetId, file).then(() => { artwork += 1; }).catch(() => undefined); }
    }
    await this.folder.save(handle, entries, scan.manifest);
    for (const id of Object.keys(entries)) this.bump(id);
    await this.refresh();
    return { linked: Object.keys(entries), artwork, problems };
  }

  async unlinkFolder(): Promise<void> {
    const ids = new Set([...this.objectUrls.keys(), ...this.handles.keys()].map((k) => k.split('|')[0]));
    await this.folder.unlink();
    for (const id of ids) this.bump(id);
  }

  /** Plays the chosen file directly from where it is, for this tab only. Nothing is copied. */
  async useFile(preset: Preset, file: File, options: { allowReplacement?: boolean } = {}) {
    return this.importFile(preset, file, { ...options, copy: false });
  }

  /** Validates, then copies into private storage. A non-matching file for a preset with a known master needs `allowReplacement`. */
  async importFile(preset: Preset, file: File, options: { allowReplacement?: boolean; copy?: boolean; onProgress?: (fraction: number) => void } = {}):
    Promise<{ ok: true; origin: 'local' | 'session'; verification: Verification; notes: string[] } | { ok: false; error: string; needsConfirmation?: boolean }> {
    let probed;
    // A GIF, WebP, PNG or JPEG is converted to a playable video first, here, in a worker. The file the operator picked is
    // only read. What is stored (or kept for this tab) is the converted video; the picture stays where it is.
    let stored: Blob = file;
    let storedType = file.type;
    let conversionNote: string | null = null;
    if (isPictureName(file.name)) {
      try {
        const converted = await this.convertPicture(file, options.onProgress);
        stored = converted.blob;
        storedType = 'video/webm';
        conversionNote = `Converted on this Mac from ${file.name.split('.').pop()?.toUpperCase()} (${converted.frames} frame${converted.frames === 1 ? '' : 's'}, ${converted.width}×${converted.height}${converted.hasAlpha ? ', transparency kept' : ''}). The original file was not changed.`;
        probed = { bytes: stored.size, fingerprint: await fingerprintBlob(stored), durationSec: converted.durationSec, width: converted.width, height: converted.height };
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Could not convert that picture.' }; }
    } else {
      try { probed = await inspectVideo(file); } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Could not read that file.' }; }
    }
    const verdict = judgeVideo(probed, expectedFor(preset));
    if (!verdict.ok) return verdict;
    if (preset.video && verdict.verification !== 'verified' && !options.allowReplacement) return { ok: false, needsConfirmation: true, error: verdict.notes[0] };
    const notes = conversionNote ? [...verdict.notes, conversionNote] : verdict.notes;
    const record = {
      presetId: preset.id, fileName: file.name.slice(0, 120), mimeType: storedType, bytes: stored.size, fingerprint: probed.fingerprint,
      durationSec: probed.durationSec, width: probed.width, height: probed.height, verification: verdict.verification, notes,
      version: (this.local.get(preset.id)?.version ?? 0) + 1, importedAt: new Date().toISOString(),
    };
    this.bump(preset.id);
    if (options.copy === false) {
      this.session.set(preset.id, { file: stored, asset: { ...record, storageName: '' } });
      return { ok: true, origin: 'session', verification: verdict.verification, notes };
    }
    try {
      const saved = await saveMedia(stored, record, options.onProgress);
      this.session.delete(preset.id);
      this.local.set(preset.id, saved);
      this.lost.delete(preset.id);
      return { ok: true, origin: 'local', verification: verdict.verification, notes: verdict.notes };
    } catch {
      // Quota exceeded or storage blocked: still playable for this session.
      this.session.set(preset.id, { file: stored, asset: { ...record, storageName: '' } });
      return { ok: true, origin: 'session', verification: verdict.verification, notes: [...notes, 'Could not store a copy (storage full or blocked) — available until this tab closes.'] };
    }
  }

  /** Converts one picture and waits. The queue runs one at a time; progress is the picture's own share of the work. */
  async convertPicture(file: Blob, onProgress?: (fraction: number) => void): Promise<Awaited<ReturnType<DerivedMedia['convertOnly']>>> {
    return this.derived.convertOnly(file, 'picture', onProgress);
  }

  async remove(presetId: string): Promise<void> {
    this.session.delete(presetId);
    this.local.delete(presetId);
    this.lost.delete(presetId);
    this.bump(presetId);
    await removeMedia(presetId).catch(() => undefined);
  }

  dispose(): void {
    this.conversions.dispose();
    for (const url of [...this.objectUrls.values(), ...[...this.thumbUrls.values()].map((t) => t.url)]) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    this.links.releaseAll();
    this.objectUrls.clear();
    this.thumbUrls.clear();
  }
}
