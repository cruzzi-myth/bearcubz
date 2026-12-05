// Everything the Library tab does to the visual library. It changes records and tells the show controller what changed;
// it never stops the program output, and it never modifies, moves or uploads a video file.
import {
  DEFAULT_LOOP, MAX_CATEGORY, MAX_PRESETS, MAX_VARIATIONS, activeVariation, checkNewPresetId, reorderAdded, copyPresetName, emptyEntry, moveVariation, newVariationId, nextPresetId, normalizeLoop,
  parseLibraryFile, serializeLibrary, variationThumbKey, withoutVariation, MAX_LABEL, MAX_NAME, baseName,
  type LibraryFile, type LoopSetting, type PresetEntry, type Variation,
} from '../lib/assetLibrary';
import { fingerprintBlob, judgeVideo } from '../lib/mediaCheck';
import { MIME_OF } from '../lib/imageSniff';
import { copyCeiling } from '../lib/mediaLimits';
import { isPictureName } from '../media/derivedMedia';
import { PICKER_EXTENSIONS } from '../lib/mediaManifest';
import type { PresetProfile } from '../lib/presetProfile';
import { deleteCustom, deleteThumb, listThumbs, putCustom, putThumb, storageEstimate, writeCopy, type ThumbRecord } from '../media/localStore';
import { deleteMeta, getMeta, putMeta, replaceEntries } from '../media/libraryStore';
import { expectedFor, type MediaLibrary } from '../media/mediaLibrary';
import { inspectVideo, probeUrl } from '../media/probe';
import { signedUrl, type CloudObject } from '../media/cloudStore';
import { captureFromUrl } from '../media/frameCapture';
import type { PermissionedDirectory } from '../media/linkedStore';
import { officialName, type Preset } from '../registry/registry';
import { CATALOG } from '../registry/catalog';

/** What the asset manager needs from the show controller. */
export type AssetHost = {
  library: MediaLibrary;
  presets(): Preset[];
  programPresetId(): string | null;
  profiles(): Record<string, PresetProfile>;
  setProfile(presetId: string, profile: PresetProfile | null): void;
  restoreProfiles(raw: Record<string, unknown>, replaceAll: boolean): void;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
  /** Re-publishes the library and brings the program in line (a changed on-air video crossfades in). */
  changed(presetId?: string): Promise<void>;
  /** Applies a loop change to the live preset without reloading its video. */
  applyLoop(presetId: string): void;
  focus(presetId: string): void;
  progress(value: { presetId: string; fraction: number } | null): void;
};

export type AddMode = 'reference' | 'copy' | 'session';
/** `poolName`: the file is already in the shared media pool, so the variation points at it and nothing is copied again. */
export type Pick = { file: File; handle?: FileSystemFileHandle; poolName?: string; /** The name the variation is listed under; without it the file's own name (without its extension). */ label?: string };
export type ImportPreview = { adds: number; replaces: number; removes: number; variations: number; artwork: number; skipped: string[] };
type UndoRecord = { at: string; entries: PresetEntry[]; profiles: Record<string, PresetProfile>; thumbs: { key: string; blob: Blob | null }[] };

const HIGH_WATER = 'highWater';
const UNDO = 'undo';
const ACCEPTED_NAME = PICKER_EXTENSIONS;

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});
const dataUrlToBlob = (url: string): Blob => {
  const [head, body] = url.split(',');
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: /data:([^;]+)/.exec(head)![1] });
};

export class AssetManager {
  private host: AssetHost;
  /** Library edits run one after another: two quick clicks cannot overwrite each other's change. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(host: AssetHost) {
    this.host = host;
  }

  private get library() { return this.host.library; }
  private get variations() { return this.host.library.variations; }
  private preset(presetId: string) { return this.host.presets().find((p) => p.id === presetId); }
  private entryFor(presetId: string): PresetEntry {
    return this.variations.entry(presetId) ?? emptyEntry(presetId, Boolean(this.preset(presetId)?.custom));
  }

  private queued<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private failed<T>(result: Promise<T>, failure: string, fallback: T): Promise<T> {
    return result.catch((error: unknown) => {
      this.host.notify(`${failure}${error instanceof Error && error.message ? ` ${error.message}` : ''}`, 'error');
      return fallback;
    });
  }

  private run<T>(work: () => Promise<T>, failure: string, fallback: T): Promise<T> {
    return this.failed(this.queued(work), failure, fallback);
  }

  private async save(entry: PresetEntry): Promise<void> {
    // Ask Chrome not to evict this site's data when the disk runs low. It may decline; exporting is the real backup.
    void navigator.storage?.persist?.().catch(() => false);
    await this.variations.save(entry);
    // Added presets are also listed in the V5 store, so an older build still shows them.
    if (entry.custom) await putCustom({ presetId: entry.presetId, name: entry.name ?? `Custom ${entry.presetId}` }).catch(() => undefined);
  }

  private async reserveNumber(): Promise<string> {
    const highWater = (await getMeta<number>(HIGH_WATER)) ?? 0;
    const id = nextPresetId(this.host.presets().map((p) => p.id), highWater);
    if (!id) throw new Error(`The library is full (${MAX_PRESETS} presets).`);
    await putMeta(HIGH_WATER, Number(id));
    return id;
  }

  // ------------------------------------------------------------------ presets
  create(name: string, options: { id?: string; category?: string; /** Do not move the screen to the new preset (bulk imports). */ silent?: boolean } = {}): Promise<string | null> {
    return this.run(async () => {
      const trimmed = name.trim().slice(0, MAX_NAME);
      if (!trimmed) return null;
      let id: string;
      if (options.id?.trim()) {
        const highWater = (await getMeta<number>(HIGH_WATER)) ?? 0;
        const checked = checkNewPresetId(options.id, this.host.presets().map((p) => p.id), highWater);
        if (!checked.ok) { this.host.notify(checked.error, 'warn'); return null; }
        id = checked.id;
        await putMeta(HIGH_WATER, Math.max(highWater, Number(id)));
      } else id = await this.reserveNumber();
      // A chosen order would otherwise put the newcomer among older presets that were moved: it starts at the end.
      const moved = this.host.presets().filter((p) => p.custom).map((p) => this.variations.entry(p.id)?.order ?? 0);
      const order = moved.some((n) => n > 0) ? Math.min(MAX_PRESETS, Math.max(...moved) + 1) : undefined;
      await this.save({ ...emptyEntry(id, true), name: trimmed, category: options.category?.trim().slice(0, MAX_CATEGORY) || undefined, order });
      await this.host.changed();
      if (!options.silent) this.host.focus(id);
      return id;
    }, 'The preset could not be added.', null);
  }

  /** What the Add dialog suggests, and what it would say about a number the operator types. */
  async checkNumber(requested: string): Promise<ReturnType<typeof checkNewPresetId>> {
    return checkNewPresetId(requested, this.host.presets().map((p) => p.id), (await getMeta<number>(HIGH_WATER)) ?? 0);
  }

  async suggestedNumber(): Promise<string> {
    return nextPresetId(this.host.presets().map((p) => p.id), (await getMeta<number>(HIGH_WATER)) ?? 0) ?? '';
  }

  setCategory(presetId: string, category: string): Promise<void> {
    return this.run(async () => {
      if (!this.preset(presetId)) return;
      await this.save({ ...this.entryFor(presetId), category: category.trim().slice(0, MAX_CATEGORY) || undefined });
      await this.host.changed();
    }, 'The category could not be saved.', undefined);
  }

  /** Moves an added preset among the added ones. Official presets keep their numbers and places. */
  move(presetId: string, delta: -1 | 1): Promise<void> {
    return this.run(async () => {
      const added = this.host.presets().filter((p) => p.custom).map((p) => p.id);
      const places = reorderAdded(added, presetId, delta, CATALOG.length + 1);
      if (!places) return;
      for (const [id, order] of Object.entries(places)) await this.save({ ...this.entryFor(id), order });
      await this.host.changed();
    }, 'The order could not be saved.', undefined);
  }

  /** A frame from one of the library's links, holding the link while it is being read. */
  private async captureHeld(url: string): Promise<Blob | null> {
    this.library.links.hold(url);
    try { return await captureFromUrl(url).catch(() => null); } finally { this.library.links.drop(url); }
  }

  /** A picture for a preset that has none, taken from the video it now plays. Never replaces an existing one. */
  thumbnailIfMissing(presetId: string): Promise<void> {
    return this.failed((async () => {
      const preset = this.preset(presetId);
      if (!preset || (await listThumbs()).some((t) => t.presetId === presetId)) return;
      const url = await this.library.urlFor(presetId).catch(() => null);
      const blob = url ? await this.captureHeld(url) : null;
      if (!blob || (await listThumbs()).some((t) => t.presetId === presetId)) return;
      await putThumb(presetId, blob);
      await this.library.refreshThumbs();
      await this.host.changed();
    })(), 'A thumbnail could not be made.', undefined);
  }

  rename(presetId: string, name: string): Promise<boolean> {
    return this.run(async () => {
      const preset = this.preset(presetId);
      if (!preset) return false;
      const trimmed = name.trim().slice(0, MAX_NAME);
      if (!trimmed && preset.custom) { this.host.notify('A preset needs a name.', 'warn'); return false; }
      const entry = this.entryFor(presetId);
      await this.save({ ...entry, name: !trimmed || trimmed === officialName(presetId) ? undefined : trimmed });
      await this.host.changed();
      return true;
    }, 'The name could not be saved.', false);
  }

  /**
   * A new preset with the same name (plus "copy"), look, thumbnail and videos. Videos are referred to, not duplicated:
   * both presets play the same files.
   */
  duplicate(presetId: string): Promise<string | null> {
    return this.run(async () => {
      const preset = this.preset(presetId);
      if (!preset) return null;
      const source = this.entryFor(presetId);
      const id = await this.reserveNumber();
      const thumbs = new Map((await listThumbs()).map((t) => [t.presetId, t.blob]));
      const variations: Variation[] = [];
      const renamed = new Map<string, string>();
      let originalId: string | null = null;
      const original = this.library.originalAsVariation(preset);
      if (original) {
        // The loop the original was using travels with it.
        const prescribed: LoopSetting | null = preset.video ? { mode: preset.video.loop.mode, overlapSec: preset.loop.overlapSec } : null;
        const named = this.library.folder.manifestEntry(presetId)?.loopOverlapSec;
        const loop = source.loop.mode !== 'default' ? source.loop : named !== undefined ? { mode: 'crossfade' as const, overlapSec: named } : prescribed ?? { ...DEFAULT_LOOP };
        originalId = newVariationId();
        variations.push({ ...original.variation, id: originalId, label: 'Original', loop, addedAt: new Date().toISOString() });
        if (original.session) this.variations.attachSession(originalId, original.session);
      }
      for (const variation of source.variations.slice(0, MAX_VARIATIONS - variations.length)) {
        const copyId = newVariationId();
        renamed.set(variation.id, copyId);
        variations.push({ ...variation, id: copyId, addedAt: new Date().toISOString() });
        const handle = this.variations.handle(variation.id);
        if (handle) await this.variations.attachHandle(copyId, handle);
        if (variation.source.kind === 'session') {
          const file = await this.variations.file(variation);
          if (file) this.variations.attachSession(copyId, file);
        }
        const thumb = thumbs.get(variationThumbKey(variation.id));
        if (thumb) await putThumb(variationThumbKey(copyId), thumb);
      }
      const name = copyPresetName(preset.name, this.host.presets().map((p) => p.name));
      await this.save({
        presetId: id, custom: true, name, mood: preset.mood, palette: [...preset.palette], category: preset.category || undefined, variations,
        activeId: source.activeId ? renamed.get(source.activeId) ?? null : originalId, loop: { ...DEFAULT_LOOP },
      });
      const thumb = thumbs.get(presetId);
      if (thumb) await putThumb(id, thumb);
      const look = this.host.profiles()[presetId];
      if (look) this.host.setProfile(id, structuredClone(look));
      for (const v of variations) await this.variations.check(v);
      await this.host.changed();
      this.host.focus(id);
      this.host.notify(`${name} created as preset ${id}. It plays the same video files; nothing was copied.`, 'info');
      return id;
    }, 'The preset could not be duplicated.', null);
  }

  /** Only added presets can be deleted. Video files the operator picked or linked are never touched. */
  delete(presetId: string): Promise<boolean> {
    return this.run(async () => {
      if (!this.preset(presetId)?.custom) return false;
      if (this.host.programPresetId() === presetId) { this.host.notify('That preset is on the program output. Switch to another one, then delete it.', 'warn'); return false; }
      const entry = this.entryFor(presetId);
      await putMeta(HIGH_WATER, Math.max((await getMeta<number>(HIGH_WATER)) ?? 0, Number(presetId)));
      // The V5 record goes first, so that nothing reading the library part-way through can carry the preset back.
      await deleteCustom(presetId);
      await this.variations.remove(presetId);
      await this.library.remove(presetId);
      for (const key of [presetId, ...entry.variations.map((v) => variationThumbKey(v.id))]) await deleteThumb(key).catch(() => undefined);
      this.host.setProfile(presetId, null);
      await this.host.changed(presetId);
      return true;
    }, 'The preset could not be deleted.', false);
  }

  // ------------------------------------------------------------------ variations
  /**
   * Adds videos to a preset. 'reference' keeps each file where it is (a file inside the linked folder is remembered by
   * its path there); 'copy' stores a copy in this browser; 'session' lasts until the tab closes. Reading, copying and
   * making thumbnails happen outside the edit queue, so switching videos during a show never waits behind them.
   */
  async addFiles(presetId: string, picks: readonly Pick[], mode: AddMode): Promise<{ added: number; problems: string[]; ids: string[] }> {
    const preset = this.preset(presetId);
    if (!preset) return { added: 0, problems: ['Unknown preset.'], ids: [] };
    const problems: string[] = [];
    const addedIds: string[] = [];
    for (const pick of picks) {
      const problem = await this.addOne(preset, pick, mode).catch((error: unknown) => `“${baseName(pick.file.name)}” could not be added.${error instanceof Error ? ` ${error.message}` : ''}`);
      if (typeof problem === 'string') problems.push(problem); else addedIds.push(problem.id);
      // Shown one by one, so a long import is visible as it happens.
      if (typeof problem !== 'string') await this.host.changed(presetId);
    }
    this.report(preset.name, addedIds.length, problems);
    await this.makeThumbnails(presetId, addedIds).catch(() => undefined);
    return { added: addedIds.length, problems, ids: addedIds };
  }

  /** What is needed to add a picture as media: its identity (of the original) and the video that was made from it. */
  private async preparePicture(file: File, label: string, preset: Preset, mode: AddMode) {
    let fingerprint: string;
    try { fingerprint = await fingerprintBlob(file); } catch { return `“${label}”: the file could not be read.`; }
    const derived = this.library.derived;
    this.host.progress({ presetId: preset.id, fraction: 0 });
    try {
      const ready = (await derived.find(file, fingerprint)) ?? (await derived.ensure(file, fingerprint, { label, persist: mode !== 'session', onProgress: (fraction) => this.host.progress({ presetId: preset.id, fraction }) }));
      const r = ready.record;
      return {
        probed: { bytes: file.size, fingerprint, durationSec: r.durationSec, width: r.width, height: r.height },
        picture: { kind: r.kind, frames: r.frames, hasAlpha: r.hasAlpha, sourceHadAlpha: r.sourceHadAlpha, width: r.width, height: r.height, reused: ready.reused },
      };
    } catch (error) {
      return `“${label}”: ${error instanceof Error ? error.message : 'it could not be converted.'}`;
    } finally {
      this.host.progress(null);
    }
  }

  /** Returns the new variation's id, or why the file was not added. */
  private async addOne(preset: Preset, { file, handle, poolName, label: given }: Pick, mode: AddMode): Promise<{ id: string } | string> {
    const label = baseName(file.name) || 'video';
    if (!ACCEPTED_NAME.test(label)) return `“${label}”: only video (MP4, MOV, WebM) and pictures (GIF, WebP, PNG, JPEG) can be added.`;
    // The same ceilings as every other way in (mediaLimits.ts). A file kept where it is (linked, or session only) has none.
    const ceiling = mode === 'copy' && !poolName ? copyCeiling(file.name, file.type) : null;
    if (ceiling && file.size > ceiling.limit) return `“${label}”: this file is ${Math.round(file.size / 1048576).toLocaleString('en-US')} MB; a copy kept in the browser can be at most ${ceiling.label} for this kind of file. Add it without copying (linked from its folder) to play it from where it is.`;
    let probed;
    let picture: { kind: string; frames: number; hasAlpha: boolean; sourceHadAlpha: boolean; width: number; height: number; reused: boolean } | null = null;
    if (isPictureName(label)) {
      // Converted here, locally, one at a time. The picture is only read; the playable video is a separate, rebuildable file.
      const made = await this.preparePicture(file, label, preset, mode);
      if (typeof made === 'string') return made;
      probed = made.probed;
      picture = made.picture;
    } else {
      try { probed = await inspectVideo(file); } catch (error) { return `“${label}”: ${error instanceof Error ? error.message : 'this browser cannot play it.'}`; }
    }
    const verdict = judgeVideo(probed, expectedFor(preset));
    if (!verdict.ok) return `“${label}”: ${verdict.error}`;
    const refusal = (entry: PresetEntry) => (entry.variations.length >= MAX_VARIATIONS ? `“${label}”: a preset holds at most ${MAX_VARIATIONS} variations.`
      : entry.variations.some((v) => v.bytes === probed.bytes && v.fingerprint === probed.fingerprint) ? `“${label}” is already a variation of this preset.` : null);
    const early = refusal(this.entryFor(preset.id));
    if (early) return early;
    const id = newVariationId();
    let source: Variation['source'] = { kind: 'session' };
    const notes = verdict.verification === 'verified' ? verdict.notes : verdict.notes.filter((n) => !n.startsWith('Does NOT match'));
    if (picture) {
      notes.push(`${picture.kind.toUpperCase()} converted to video on this Mac${picture.reused ? ' (already done once)' : ''}: ${picture.frames} frame${picture.frames === 1 ? '' : 's'}, ${picture.width}×${picture.height}${picture.hasAlpha ? ', transparency kept' : ''}. The original file is unchanged${mode === 'session' ? '; both are kept for this session only' : ''}.`);
    }
    if (mode === 'copy' && poolName) {
      // Shared with the universal library and the overlays: the variation names the pooled file, nothing is written.
      source = { kind: 'copy', storageName: poolName };
    } else if (mode === 'copy') {
      const space = await storageEstimate();
      if (space && space.quotaBytes - space.usedBytes < file.size * 1.1) return `“${label}”: not enough browser storage for a copy. Add it without copying instead.`;
      const storageName = `${id}.media`;
      this.host.progress({ presetId: preset.id, fraction: 0 });
      let shown = 0;
      try {
        await writeCopy(file, storageName, (fraction) => { if (fraction - shown >= 0.02 || fraction === 1) { shown = fraction; this.host.progress({ presetId: preset.id, fraction }); } });
      } catch { return `“${label}”: the copy failed (storage full or blocked). Nothing was added.`; } finally { this.host.progress(null); }
      source = { kind: 'copy', storageName };
    }
    const variation: Variation = {
      id, label: (given?.trim() || label.replace(/\.[^.]+$/, '')).slice(0, MAX_LABEL) || 'Variation', source, fileName: label, mimeType: picture ? (MIME_OF[picture.kind as keyof typeof MIME_OF] ?? file.type) : file.type, bytes: probed.bytes, fingerprint: probed.fingerprint,
      durationSec: probed.durationSec, width: probed.width, height: probed.height, verification: verdict.verification, notes, loop: { ...DEFAULT_LOOP }, addedAt: new Date().toISOString(),
    };
    return this.queued(async () => {
      const entry = this.entryFor(preset.id);
      const late = refusal(entry);
      if (late || !this.preset(preset.id)) { await this.variations.release(variation); return late ?? `“${label}”: the preset no longer exists.`; }
      if (mode === 'reference' && handle) {
        const inLinked = await this.library.folder.relativePath(handle);
        if (inLinked) variation.source = { kind: 'folder', path: inLinked };
        else { await this.variations.attachHandle(id, handle); variation.source = { kind: 'file' }; }
      } else if (mode === 'reference') variation.notes = [...notes, 'This browser could not keep a reference to the file: it is available until the tab closes.'];
      if (variation.source.kind === 'session') this.variations.attachSession(id, file);
      // The first video of a preset that had nothing to play goes on air for that preset; otherwise the operator chooses.
      const first = !entry.variations.length && this.library.originalAvailability(preset).kind !== 'ready';
      await this.save({ ...entry, variations: [...entry.variations, variation], activeId: first ? id : entry.activeId });
      await this.variations.check(variation);
      return { id };
    });
  }

  private report(name: string, added: number, problems: string[]): void {
    const done = added ? `${name}: added ${added} variation${added === 1 ? '' : 's'}.` : '';
    if (done || problems.length) this.host.notify([done, ...problems.slice(0, 4), problems.length > 4 ? `…and ${problems.length - 4} more.` : ''].filter(Boolean).join(' '), problems.length ? 'warn' : 'info');
  }

  /** A video already inside the linked folder, chosen from its list. */
  addFromFolder(presetId: string, path: string): Promise<{ added: number; problems: string[] }> {
    return this.library.folder.fileAtPath(path).then((file) => {
      if (!file) { this.host.notify(`“${path}” was not found in the linked folder.`, 'error'); return { added: 0, problems: [] }; }
      return this.library.folder.handleAtPath(path).then((handle) => this.addFiles(presetId, [{ file, handle: handle ?? undefined }], 'reference'));
    });
  }

  /** Registers an object that is already in the private bucket. Nothing is uploaded or downloaded in full. */
  async addCloud(presetId: string, object: CloudObject): Promise<boolean> {
    let added: string | null = null;
    const ok = await this.run(async () => {
      const preset = this.preset(presetId);
      if (!preset) return false;
      const entry = this.entryFor(presetId);
      if (entry.variations.length >= MAX_VARIATIONS) { this.host.notify(`A preset holds at most ${MAX_VARIATIONS} variations.`, 'warn'); return false; }
      if (entry.variations.some((v) => v.source.kind === 'cloud' && v.source.path === object.path)) { this.host.notify('That cloud video is already a variation of this preset.', 'warn'); return false; }
      const url = await signedUrl(object.path);
      if (!url) { this.host.notify('Private storage did not give access to that video.', 'error'); return false; }
      const probed = await probeUrl(url);
      const id = newVariationId();
      const fileName = object.path.split('/').pop()!;
      const variation: Variation = {
        id, label: fileName.replace(/\.[^.]+$/, '').slice(0, MAX_LABEL), source: { kind: 'cloud', path: object.path }, fileName, mimeType: object.mimeType, bytes: object.bytes, fingerprint: '',
        durationSec: probed.durationSec, width: probed.width, height: probed.height, verification: 'operator', notes: ['Streams from private cloud storage: it needs the network. Keep a local file for live shows.'], loop: { ...DEFAULT_LOOP }, addedAt: new Date().toISOString(),
      };
      const first = !entry.variations.length && this.library.originalAvailability(preset).kind !== 'ready';
      await this.save({ ...entry, variations: [...entry.variations, variation], activeId: first ? id : entry.activeId });
      await this.variations.check(variation);
      await this.host.changed(presetId);
      added = id;
      this.report(preset.name, 1, []);
      return true;
    }, 'The cloud video could not be registered.', false);
    if (added) void this.makeThumbnails(presetId, [added]).catch(() => undefined);
    return ok;
  }

  /** Puts a variation (or, with null, the automatic original) on air for its preset. A missing one is refused. */
  activate(presetId: string, variationId: string | null): Promise<boolean> {
    return this.run(async () => {
      const preset = this.preset(presetId);
      if (!preset) return false;
      const entry = this.entryFor(presetId);
      if (variationId) {
        const variation = entry.variations.find((v) => v.id === variationId);
        if (!variation) return false;
        const state = await this.variations.check(variation);
        if (state !== 'ready') { await this.host.changed(); this.host.notify(`“${variation.label}” cannot be played right now, so nothing was changed.`, 'warn'); return false; }
      }
      await this.save({ ...entry, activeId: variationId });
      this.library.bump(presetId);
      await this.host.changed(presetId);
      return true;
    }, 'The variation could not be activated.', false);
  }

  reorder(presetId: string, variationId: string, delta: -1 | 1): Promise<void> {
    return this.run(async () => { await this.save(moveVariation(this.entryFor(presetId), variationId, delta)); await this.host.changed(); }, 'The order could not be saved.', undefined);
  }

  renameVariation(presetId: string, variationId: string, label: string): Promise<void> {
    return this.run(async () => {
      const trimmed = label.trim().slice(0, MAX_LABEL);
      if (!trimmed) return;
      const entry = this.entryFor(presetId);
      await this.save({ ...entry, variations: entry.variations.map((v) => (v.id === variationId ? { ...v, label: trimmed } : v)) });
      await this.host.changed();
    }, 'The label could not be saved.', undefined);
  }

  /** `variationId` null sets the loop of the automatic original. */
  setLoop(presetId: string, variationId: string | null, loop: LoopSetting): Promise<void> {
    return this.run(async () => {
      const entry = this.entryFor(presetId);
      const next = normalizeLoop(loop);
      await this.save(variationId ? { ...entry, variations: entry.variations.map((v) => (v.id === variationId ? { ...v, loop: next } : v)) } : { ...entry, loop: next });
      await this.host.changed();
      this.host.applyLoop(presetId);
    }, 'The loop setting could not be saved.', undefined);
  }

  removeVariation(presetId: string, variationId: string): Promise<void> {
    return this.run(async () => {
      const entry = this.entryFor(presetId);
      const variation = entry.variations.find((v) => v.id === variationId);
      if (!variation) return;
      const wasActive = activeVariation(entry)?.id === variationId;
      await this.save(withoutVariation(entry, variationId));
      await this.variations.release(variation);
      await deleteThumb(variationThumbKey(variationId)).catch(() => undefined);
      if (wasActive) this.library.bump(presetId);
      await this.host.changed(wasActive ? presetId : undefined);
    }, 'The variation could not be removed.', undefined);
  }

  // ------------------------------------------------------------------ missing media
  /** Points a variation at a file again. A different file is only accepted when the operator confirms it. */
  async relink(presetId: string, variationId: string, picked: Pick, accept = false): Promise<{ ok: boolean; needsConfirmation?: string }> {
    let replaced = false;
    const result = await this.run<{ ok: boolean; needsConfirmation?: string }>(async () => {
      const entry = this.entryFor(presetId);
      const variation = entry.variations.find((v) => v.id === variationId);
      const preset = this.preset(presetId);
      if (!variation || !preset) return { ok: false };
      let probed;
      let pictureMime: string | null = null;
      if (isPictureName(picked.file.name)) {
        // Replace Media with a GIF, WebP, PNG or JPEG: converted here, the file itself only read.
        const made = await this.preparePicture(picked.file, baseName(picked.file.name), preset, picked.handle ? 'reference' : 'session');
        if (typeof made === 'string') { this.host.notify(made, 'error'); return { ok: false }; }
        probed = made.probed;
        pictureMime = MIME_OF[made.picture.kind as keyof typeof MIME_OF] ?? null;
      } else {
        try { probed = await inspectVideo(picked.file); } catch (error) { this.host.notify(error instanceof Error ? error.message : 'That file cannot be played.', 'error'); return { ok: false }; }
      }
      const same = variation.fingerprint !== '' && probed.fingerprint === variation.fingerprint && probed.bytes === variation.bytes;
      if (!same && !accept) {
        const length = Math.abs(probed.durationSec - variation.durationSec) > 0.5 ? ` Length ${probed.durationSec.toFixed(1)} s, expected ${variation.durationSec.toFixed(1)} s.` : '';
        return { ok: false, needsConfirmation: `This is not the same file as “${variation.fileName}”.${length}` };
      }
      const verdict = judgeVideo(probed, expectedFor(preset));
      if (!verdict.ok) { this.host.notify(verdict.error, 'error'); return { ok: false }; }
      let source: Variation['source'] = { kind: 'session' };
      if (picked.handle) {
        const inLinked = await this.library.folder.relativePath(picked.handle);
        if (inLinked) source = { kind: 'folder', path: inLinked };
        else { await this.variations.attachHandle(variationId, picked.handle); source = { kind: 'file' }; }
      } else this.variations.attachSession(variationId, picked.file);
      replaced = !same;
      const notes = verdict.verification === 'verified' ? verdict.notes : verdict.notes.filter((n) => !n.startsWith('Does NOT match'));
      const next: Variation = { ...variation, source, fileName: baseName(picked.file.name), mimeType: pictureMime ?? picked.file.type, bytes: probed.bytes, fingerprint: probed.fingerprint, durationSec: probed.durationSec, width: probed.width, height: probed.height, verification: verdict.verification, notes };
      await this.save({ ...entry, variations: entry.variations.map((v) => (v.id === variationId ? next : v)) });
      if (variation.source.kind === 'copy') await this.variations.release({ ...variation, id: `${variation.id}-old` });
      await this.variations.check(next);
      if (entry.activeId === variationId) this.library.bump(presetId);
      await this.host.changed(entry.activeId === variationId ? presetId : undefined);
      this.host.notify(same ? `“${next.label}” is linked again.` : `“${next.label}” now plays ${next.fileName}.`, source.kind === 'session' ? 'warn' : 'info');
      return { ok: true };
    }, 'The file could not be relinked.', { ok: false });
    // A different file gets a new picture of its own; the preset's chosen thumbnail is left alone.
    if (result.ok && replaced) void this.makeThumbnails(presetId, [variationId]).catch(() => undefined);
    return result;
  }

  relinkFromFolder(folder: PermissionedDirectory): Promise<void> {
    return this.run(async () => {
      if (!this.variations.broken().length) { this.host.notify('No added video is missing.', 'info'); return; }
      const result = await this.variations.relinkFrom(folder);
      for (const { presetId, id } of result.relinked) if (this.variations.entry(presetId)?.activeId === id) this.library.bump(presetId);
      await this.host.changed();
      this.host.notify(`Relinked ${result.relinked.length} video${result.relinked.length === 1 ? '' : 's'} by size and fingerprint.${result.stillMissing ? ` ${result.stillMissing} still missing.` : ''}`, result.stillMissing ? 'warn' : 'info');
    }, 'That folder could not be searched.', undefined);
  }

  /** Asks Chrome again for individually added files. Must be called from a click. */
  async reconnectFiles(): Promise<void> {
    const waiting = new Set(this.variations.needingPermission().map((v) => v.id));
    const result = await this.variations.reconnectFiles();
    for (const preset of this.host.presets()) {
      const active = this.variations.active(preset.id);
      if (active && waiting.has(active.id) && this.variations.state(active.id) === 'ready') this.library.bump(preset.id);
    }
    await this.host.changed();
    if (result.remaining) this.host.notify(`${result.granted} file(s) reconnected, ${result.remaining} still need permission. ${result.refused ? 'Chrome did not grant access.' : 'Press Reconnect again: Chrome may allow one file per click. Linking the folder that holds them needs only one.'}`, 'warn');
    else if (result.granted) this.host.notify(`${result.granted} file(s) reconnected.`, 'info');
  }

  /** Verifies every added video against its recorded size and fingerprint. It reads only, so it does not hold up edits. */
  recheck(onProgress?: (done: number, total: number) => void): Promise<void> {
    return this.failed((async () => {
      await this.variations.checkAll(true, onProgress);
      await this.host.changed();
    })(), 'The check did not finish.', undefined);
  }

  // ------------------------------------------------------------------ thumbnails
  private async urlOf(variation: Variation): Promise<{ url: string; revoke: boolean } | null> {
    if (variation.source.kind === 'cloud') { const url = await signedUrl(variation.source.path); return url ? { url, revoke: false } : null; }
    const file = await this.variations.file(variation);
    return file ? { url: URL.createObjectURL(file), revoke: true } : null;
  }

  /** An address the preview can play: the named variation, or with null the automatic original. */
  async previewUrl(presetId: string, variationId: string | null): Promise<{ url: string; local: boolean } | null> {
    const preset = this.preset(presetId);
    if (!preset) return null;
    if (!variationId) return this.library.originalUrl(preset);
    const variation = this.variations.find(presetId, variationId);
    const found = variation ? await this.urlOf(variation) : null;
    return found ? { url: found.url, local: found.revoke } : null;
  }

  private async capture(variation: Variation): Promise<Blob | null> {
    const found = await this.urlOf(variation);
    if (!found) return null;
    try { return await captureFromUrl(found.url); } catch { return null; } finally { if (found.revoke) URL.revokeObjectURL(found.url); }
  }

  /** A frame for each new variation, and for the preset itself if it has no picture yet. A failure is not an error. */
  private async makeThumbnails(presetId: string, variationIds: readonly string[]): Promise<void> {
    const have = new Set((await listThumbs()).map((t) => t.presetId));
    for (const id of variationIds) {
      const variation = this.variations.find(presetId, id);
      const blob = variation ? await this.capture(variation) : null;
      if (!blob) continue;
      await putThumb(variationThumbKey(id), blob);
      if (!have.has(presetId)) { await putThumb(presetId, blob); have.add(presetId); }
    }
    await this.library.refreshThumbs();
    await this.host.changed();
  }

  /** A frame the operator chose in the preview. */
  setThumbnail(key: string, blob: Blob): Promise<void> {
    return this.run(async () => { await putThumb(key, blob); await this.library.refreshThumbs(); await this.host.changed(); }, 'The thumbnail could not be saved.', undefined);
  }

  /** Fills in artwork for every playable preset that has none, one at a time so playback is not starved of decoders. */
  generateMissingThumbnails(onProgress?: (done: number, total: number) => void): Promise<number> {
    return this.failed((async () => {
      const have = new Set((await listThumbs()).map((t) => t.presetId));
      const todo = this.host.presets().filter((p) => !have.has(p.id) && this.library.availability(p).kind === 'ready');
      let made = 0;
      for (const [index, preset] of todo.entries()) {
        const url = await this.library.urlFor(preset.id).catch(() => null);
        const blob = url ? await this.captureHeld(url) : null;
        if (blob) { await putThumb(preset.id, blob); made += 1; }
        onProgress?.(index + 1, todo.length);
      }
      await this.library.refreshThumbs();
      await this.host.changed();
      this.host.notify(todo.length ? `Made ${made} of ${todo.length} missing thumbnails from video frames.` : 'Every preset with video already has a thumbnail.', made < todo.length ? 'warn' : 'info');
      return made;
    })(), 'Thumbnails could not be made.', 0);
  }

  // ------------------------------------------------------------------ backup and restore
  /** The whole library: presets, names, variations, loop settings, looks and (optionally) thumbnails. No video. */
  async exportLibrary(includeArtwork: boolean): Promise<string> {
    const entries = new Map(this.variations.all().map((e) => [e.presetId, e]));
    for (const preset of this.host.presets()) if (!entries.has(preset.id)) entries.set(preset.id, emptyEntry(preset.id, preset.custom));
    const artwork: Record<string, string> = {};
    if (includeArtwork) {
      for (const thumb of await listThumbs()) {
        if (thumb.presetId !== 'brand-logo' && /^image\/(jpeg|png|webp)$/.test(thumb.blob.type) && thumb.blob.size <= 1_400_000) artwork[thumb.presetId] = await blobToDataUrl(thumb.blob);
      }
    }
    return serializeLibrary([...entries.values()], this.host.profiles(), artwork, new Date().toISOString());
  }

  /** What an import would do, without doing it. */
  inspectImport(text: string, mode: 'merge' | 'replace'): { ok: true; preview: ImportPreview; file: LibraryFile } | { ok: false; error: string } {
    const parsed = parseLibraryFile(text);
    if (!parsed.ok) return parsed;
    const existing = new Map(this.variations.all().map((e) => [e.presetId, e]));
    for (const p of this.host.presets()) if (p.custom && !existing.has(p.id)) existing.set(p.id, emptyEntry(p.id, true));
    const incoming = new Set(parsed.file.presets.map((e) => e.presetId));
    const blank = (e: PresetEntry) => !e.custom && !e.name && !e.category && !e.variations.length && e.loop.mode === 'default';
    return {
      ok: true, file: parsed.file,
      preview: {
        adds: parsed.file.presets.filter((e) => !existing.has(e.presetId) && !blank(e)).length,
        replaces: parsed.file.presets.filter((e) => existing.has(e.presetId)).length,
        removes: mode === 'replace' ? [...existing.keys()].filter((id) => !incoming.has(id)).length : 0,
        variations: parsed.file.presets.reduce((n, e) => n + e.variations.length, 0),
        artwork: Object.keys(parsed.file.artwork).length,
        skipped: parsed.skipped,
      },
    };
  }

  importLibrary(file: LibraryFile, mode: 'merge' | 'replace'): Promise<boolean> {
    return this.run(async () => {
      const before = this.variations.all();
      const thumbs = new Map((await listThumbs()).map((t: ThumbRecord) => [t.presetId, t.blob]));
      const older = await getMeta<UndoRecord>(UNDO);
      const record: UndoRecord = { at: new Date().toISOString(), entries: before, profiles: structuredClone(this.host.profiles()), thumbs: Object.keys(file.artwork).map((key) => ({ key, blob: thumbs.get(key) ?? null })) };
      await putMeta(UNDO, record);
      const merged = new Map(mode === 'merge' ? before.map((e) => [e.presetId, e]) : []);
      for (const entry of file.presets) merged.set(entry.presetId, entry);
      await this.writeAll([...merged.values()], before);
      for (const [key, data] of Object.entries(file.artwork)) await putThumb(key, dataUrlToBlob(data));
      this.host.restoreProfiles(file.looks, mode === 'replace');
      await this.reload(before);
      // Only now can the previous undo be forgotten, along with whatever only it still referred to.
      if (older) await this.discard(older.entries, [...before, ...merged.values()]);
      return true;
    }, 'The library could not be imported; check it with “Undo last import”.', false);
  }

  private async writeAll(entries: PresetEntry[], previous: PresetEntry[]): Promise<void> {
    const kept = entries.filter((e) => e.custom || e.name || e.mood || e.palette || e.category || e.variations.length || e.loop.mode !== 'default');
    await replaceEntries(kept);
    const customNow = new Set(kept.filter((e) => e.custom).map((e) => e.presetId));
    for (const old of previous) if (old.custom && !customNow.has(old.presetId)) await deleteCustom(old.presetId).catch(() => undefined);
    for (const entry of kept) if (entry.custom) await putCustom({ presetId: entry.presetId, name: entry.name ?? `Custom ${entry.presetId}` }).catch(() => undefined);
    const highest = Math.max((await getMeta<number>(HIGH_WATER)) ?? 0, ...kept.map((e) => Number(e.presetId)));
    await putMeta(HIGH_WATER, highest);
  }

  /** Frees handles and browser copies that nothing refers to any longer. */
  private async discard(candidates: PresetEntry[], stillUsed: PresetEntry[]): Promise<void> {
    const used = new Set(stillUsed.flatMap((e) => e.variations.map((v) => v.id)));
    for (const variation of candidates.flatMap((e) => e.variations)) if (!used.has(variation.id)) await this.variations.release(variation);
  }

  /** Reads the library again. Only presets whose video actually changed are reloaded, so an unchanged one keeps playing. */
  private async reload(previous: readonly PresetEntry[]): Promise<void> {
    const media = (entry: PresetEntry | undefined) => { const v = entry ? activeVariation(entry) : null; return v ? JSON.stringify([v.id, v.source, v.bytes, v.fingerprint]) : ''; };
    const before = new Map(previous.map((e) => [e.presetId, e]));
    await this.variations.load();
    await this.variations.checkAll();
    await this.library.refreshThumbs();
    for (const id of new Set([...before.keys(), ...this.variations.all().map((e) => e.presetId)])) if (media(before.get(id)) !== media(this.variations.entry(id))) this.library.bump(id);
    await this.host.changed();
    const live = this.host.programPresetId();
    if (live) this.host.applyLoop(live);
  }

  async lastImportAt(): Promise<string | null> {
    return (await getMeta<UndoRecord>(UNDO).catch(() => undefined))?.at ?? null;
  }

  undoImport(): Promise<boolean> {
    return this.run(async () => {
      const record = await getMeta<UndoRecord>(UNDO);
      if (!record) { this.host.notify('There is no import to undo.', 'info'); return false; }
      const current = this.variations.all();
      await this.writeAll(record.entries, current);
      for (const { key, blob } of record.thumbs) { if (blob) await putThumb(key, blob); else await deleteThumb(key); }
      this.host.restoreProfiles(record.profiles, true);
      await this.reload(current);
      await deleteMeta(UNDO);
      await this.discard(current, record.entries);
      this.host.notify('The library is back to how it was before the last import.', 'info');
      return true;
    }, 'The import could not be undone.', false);
  }
}
