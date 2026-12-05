// This machine's preset entries and video variations: where each file is, whether it can be played right now, and how
// to get it back when it cannot. It never writes to a file the operator picked, and never uploads anything.
import { activeVariation, isBlankEntry, matchByContent, type PresetEntry, type Variation, type VariationState, type Wanted } from '../lib/assetLibrary';
import { fingerprintBlob } from '../lib/mediaCheck';
import { VIDEO_EXTENSIONS } from '../lib/mediaManifest';
import { deleteEntry, deleteHandle, listEntries, listHandles, putEntry, putHandle } from './libraryStore';
import { deleteCopyIfUnused, readCopy } from './localStore';
import { cloudObjectExists } from './cloudStore';
import { listFiles, type LinkedFolder, type PermissionedDirectory } from './linkedStore';
import { isPictureVariation, type DerivedMedia } from './derivedMedia';

/** The parts of a file handle's permission API that TypeScript's DOM library does not have yet. */
export type PermissionedFile = FileSystemFileHandle & {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
};

const CHECK_CONCURRENCY = 8;

export class VariationLibrary {
  private folder: LinkedFolder;
  private derived: DerivedMedia | null;
  private entries = new Map<string, PresetEntry>();
  private handles = new Map<string, FileSystemFileHandle>();
  private sessionFiles = new Map<string, Blob>();
  private states = new Map<string, VariationState>();
  /** The projector window never converts: it plays what the workstation already made, or says it is not there. */
  canConvert = true;

  constructor(folder: LinkedFolder, derived: DerivedMedia | null = null) {
    this.folder = folder;
    this.derived = derived;
  }

  async load(): Promise<void> {
    const [entries, handles] = await Promise.all([listEntries(), listHandles()]);
    this.entries = new Map(entries.map((e) => [e.presetId, e]));
    this.handles = new Map(handles.map((h) => [h.id, h.handle]));
  }

  all(): PresetEntry[] {
    return [...this.entries.values()].sort((a, b) => a.presetId.localeCompare(b.presetId));
  }

  entry(presetId: string): PresetEntry | undefined {
    return this.entries.get(presetId);
  }

  active(presetId: string): Variation | null {
    return activeVariation(this.entries.get(presetId));
  }

  find(presetId: string, variationId: string): Variation | null {
    return this.entries.get(presetId)?.variations.find((v) => v.id === variationId) ?? null;
  }

  /** Persists first; memory changes only once the write has succeeded. */
  async save(entry: PresetEntry): Promise<void> {
    if (isBlankEntry(entry)) { await deleteEntry(entry.presetId); this.entries.delete(entry.presetId); }
    else { await putEntry(entry); this.entries.set(entry.presetId, entry); }
  }

  async attachHandle(variationId: string, handle: FileSystemFileHandle): Promise<void> {
    await putHandle(variationId, handle);
    this.handles.set(variationId, handle);
  }

  handle(variationId: string): FileSystemFileHandle | undefined {
    return this.handles.get(variationId);
  }

  attachSession(variationId: string, file: Blob): void {
    this.sessionFiles.set(variationId, file);
    this.states.set(variationId, 'ready');
  }

  /** Releases what only this variation used: its handle, its session file, and its browser copy if nobody shares it. */
  async release(variation: Variation): Promise<void> {
    this.sessionFiles.delete(variation.id);
    this.states.delete(variation.id);
    this.handles.delete(variation.id);
    await deleteHandle(variation.id).catch(() => undefined);
    if (variation.source.kind === 'copy') await deleteCopyIfUnused(variation.source.storageName);
    // The video made from a picture goes with the last variation that used the picture.
    if (this.derived && isPictureVariation(variation)) {
      const shared = [...this.entries.values()].some((e) => e.variations.some((v) => v.id !== variation.id && v.bytes === variation.bytes && v.fingerprint === variation.fingerprint));
      await this.derived.release({ bytes: variation.bytes, fingerprint: variation.fingerprint }, shared).catch(() => undefined);
    }
  }

  async remove(presetId: string): Promise<void> {
    const entry = this.entries.get(presetId);
    await deleteEntry(presetId);
    this.entries.delete(presetId);
    for (const variation of entry?.variations ?? []) await this.release(variation);
  }

  state(variationId: string): VariationState {
    return this.states.get(variationId) ?? 'unchecked';
  }

  forgetState(variationId: string): void {
    this.states.delete(variationId);
  }

  private async locate(variation: Variation): Promise<{ state: VariationState; file: File | Blob | null }> {
    const source = variation.source;
    const sized = (file: File | null): { state: VariationState; file: File | null } => (!file ? { state: 'missing', file: null } : file.size !== variation.bytes ? { state: 'changed', file: null } : { state: 'ready', file });
    // Signed when played. A full re-check asks the bucket, and that answer is kept until the next one.
    if (source.kind === 'cloud') return { state: this.states.get(variation.id) === 'missing' ? 'missing' : 'ready', file: null };
    if (source.kind === 'session') {
      const file = this.sessionFiles.get(variation.id) ?? null;
      return file ? { state: 'ready', file } : { state: 'session-ended', file: null };
    }
    if (source.kind === 'copy') return sized(await readCopy(source.storageName));
    if (source.kind === 'folder') {
      if (this.folder.state.kind === 'needs-permission') return { state: 'needs-permission', file: null };
      return sized(this.folder.state.kind === 'ready' ? await this.folder.fileAtPath(source.path) : null);
    }
    const handle = this.handles.get(variation.id) as PermissionedFile | undefined;
    if (!handle) return { state: 'missing', file: null };
    try {
      // Querying never prompts. Chrome only asks the operator when requestPermission runs from a click.
      const permission = (await handle.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (permission !== 'granted') return { state: 'needs-permission', file: null };
      return sized(await handle.getFile());
    } catch {
      return { state: 'missing', file: null };
    }
  }

  /** `deep` also compares the fingerprint (reads 2 MB), which catches a different file of exactly the same size. */
  async check(variation: Variation, deep = false): Promise<VariationState> {
    if (deep && variation.source.kind === 'cloud') {
      const exists = await cloudObjectExists(variation.source.path);
      if (exists !== null) this.states.set(variation.id, exists ? 'ready' : 'missing');
    }
    const found = await this.locate(variation);
    let state = found.state;
    if (deep && state === 'ready' && found.file && variation.fingerprint) {
      try { if ((await fingerprintBlob(found.file)) !== variation.fingerprint) state = 'changed'; } catch { state = 'missing'; }
    }
    this.states.set(variation.id, state);
    return state;
  }

  async checkAll(deep = false, onProgress?: (done: number, total: number) => void): Promise<void> {
    const queue = this.all().flatMap((e) => e.variations);
    const total = queue.length;
    let done = 0;
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        await this.check(item, deep);
        done += 1;
        onProgress?.(done, total);
      }
    };
    await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
  }

  /**
   * The file to play, only if the original is the one on record. Never substitutes another. For a picture (GIF, WebP,
   * PNG, JPEG) the file to play is the video made from it: found in this browser's storage or the tab's memory, or made
   * now if it is missing and this window may convert. The original is only read.
   */
  async file(variation: Variation): Promise<File | Blob | null> {
    const found = await this.locate(variation);
    this.states.set(variation.id, found.state);
    if (!found.file || !this.derived || !isPictureVariation(variation)) return found.file;
    const have = await this.derived.find(found.file, variation.fingerprint);
    if (have) return have.blob;
    if (!this.canConvert) return null;
    try {
      return (await this.derived.ensure(found.file, variation.fingerprint, { label: variation.fileName || variation.label, persist: variation.source.kind !== 'session' })).blob;
    } catch { return null; }
  }

  /** The video made from a picture variation, if there is one, without making it. For checks and the library screen. */
  async derivedFor(variation: Variation) {
    if (!this.derived || !isPictureVariation(variation)) return null;
    const found = await this.locate(variation);
    return found.file ? this.derived.find(found.file, variation.fingerprint) : null;
  }

  /** Individually picked files that need a click before Chrome will read them again (the folder is handled apart). */
  needingPermission(): Variation[] {
    return this.all().flatMap((e) => e.variations).filter((v) => v.source.kind === 'file' && this.states.get(v.id) === 'needs-permission');
  }

  /**
   * Must run from a click. Chrome may allow only one permission prompt per click, so this asks for as many as Chrome
   * lets it and reports how many are left.
   */
  async reconnectFiles(): Promise<{ granted: number; remaining: number; refused: boolean }> {
    let granted = 0;
    let refused = false;
    for (const variation of this.needingPermission()) {
      const handle = this.handles.get(variation.id) as PermissionedFile | undefined;
      let answer: PermissionState | null = null;
      try { answer = handle ? (await handle.requestPermission?.({ mode: 'read' })) ?? 'granted' : null; } catch { break; } // no click left to spend
      if (answer !== 'granted') { refused = true; break; }
      if ((await this.check(variation)) === 'ready') granted += 1;
    }
    return { granted, remaining: this.needingPermission().length, refused };
  }

  broken(): { presetId: string; variation: Variation }[] {
    return this.all().flatMap((e) => e.variations.map((variation) => ({ presetId: e.presetId, variation })))
      .filter(({ variation }) => ['missing', 'changed', 'session-ended'].includes(this.state(variation.id)));
  }

  /**
   * Looks through a folder the operator chose for the missing files, by exact size and fingerprint. A match inside the
   * linked folder is remembered by relative path; otherwise the file's own handle is kept.
   */
  async relinkFrom(root: PermissionedDirectory): Promise<{ relinked: { presetId: string; id: string }[]; stillMissing: number }> {
    const broken = this.broken();
    if (!broken.length) return { relinked: [], stillMissing: 0 };
    const files = (await listFiles(root)).filter((f) => VIDEO_EXTENSIONS.test(f.path));
    const handleAt = async (path: string): Promise<FileSystemFileHandle> => {
      const parts = path.split('/');
      let folder: FileSystemDirectoryHandle = root;
      for (const part of parts.slice(0, -1)) folder = await folder.getDirectoryHandle(part);
      return folder.getFileHandle(parts[parts.length - 1]);
    };
    const wanted: Wanted[] = broken.map(({ variation }) => ({ key: variation.id, bytes: variation.bytes, fingerprint: variation.fingerprint }));
    const matches = await matchByContent(wanted, files, async (path) => { try { return await fingerprintBlob(await (await handleAt(path)).getFile()); } catch { return null; } });
    const relinked: { presetId: string; id: string }[] = [];
    for (const { presetId, variation } of broken) {
      const path = matches[variation.id];
      if (!path) continue;
      const handle = await handleAt(path);
      const inLinked = await this.folder.relativePath(handle);
      const entry = this.entries.get(presetId)!;
      const source: Variation['source'] = inLinked ? { kind: 'folder', path: inLinked } : { kind: 'file' };
      if (!inLinked) await this.attachHandle(variation.id, handle);
      const previous = variation.source;
      await this.save({ ...entry, variations: entry.variations.map((v) => (v.id === variation.id ? { ...v, source, fileName: path.split('/').pop()! } : v)) });
      if (previous.kind === 'copy') await deleteCopyIfUnused(previous.storageName);
      this.sessionFiles.delete(variation.id);
      await this.check(this.find(presetId, variation.id)!);
      relinked.push({ presetId, id: variation.id });
    }
    return { relinked, stillMissing: broken.length - relinked.length };
  }
}
