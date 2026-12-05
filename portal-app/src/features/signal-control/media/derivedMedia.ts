// Playable videos made from animated and still pictures. The ORIGINAL file is never changed or replaced: it stays
// wherever the operator put it (the linked folder, a remembered file, a copy in browser storage, or this tab). What is
// made here is a second file, a cache that can always be rebuilt from the original.
//
//   - Persistent imports (a copy in browser storage, a remembered file, the linked folder): the video is kept in this
//     browser's private file storage and survives closing Chrome and restarting the local server.
//   - Session-only imports: the video is kept in memory for the tab, exactly like the original, and is gone with it.
//
// The records live in their OWN small database (not in the library's), so an earlier build still opens the library and
// simply ignores them. A record is found by the original's size and fingerprint, so the same picture is converted once
// however many presets use it.
import { scopedName } from '../lib/accountScope';
import { fingerprintBlob } from '../lib/mediaCheck';
import { IMAGE_EXTENSIONS } from '../lib/imageSniff';
import type { Converted } from './animationConvert';
import { ConversionFailure, type ConversionQueue } from './animationQueue';
import { verifyPlayable } from './verifyPlayable';
import { convertSettings, profileTag, type QualityProfile } from '../lib/mediaLimits';
import { deleteCopyIfUnused, readCopy, writeCopy } from './localStore';

export const DERIVED_VERSION = 1;
const DB_NAME = 'signal-control-derived';
const DB_VERSION = 1;

export type DerivedRecord = {
  key: string; storageName: string; bytes: number; version: number; convertedAt: string;
  kind: string; width: number; height: number; codedWidth: number; codedHeight: number;
  frames: number; loopSec: number; durationSec: number; repeats: number;
  hasAlpha: boolean; sourceHadAlpha: boolean; variableTiming: boolean; codec: string;
};
/** Without a profile the key is the one earlier builds wrote, so existing videos are found as before. */
export const derivedKey = (originalBytes: number, fingerprint: string, tag?: string): string => `${originalBytes}:${fingerprint}${tag ? `:${tag}` : ''}`;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scopedName(DB_NAME), DB_VERSION);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('derived')) request.result.createObjectStore('derived', { keyPath: 'key' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('derived', mode);
      const request = work(transaction.objectStore('derived'));
      transaction.oncomplete = () => resolve((request ? request.result : undefined) as T);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
export const getDerived = (key: string) => tx<DerivedRecord | undefined>('readonly', (s) => s.get(key) as IDBRequest<DerivedRecord | undefined>);
export const listDerived = () => tx<DerivedRecord[]>('readonly', (s) => s.getAll() as IDBRequest<DerivedRecord[]>);
const putDerived = (record: DerivedRecord) => tx('readwrite', (s) => { s.put(record); });
const deleteDerived = (key: string) => tx('readwrite', (s) => { s.delete(key); });

const recordOf = (key: string, storageName: string, bytes: number, c: Omit<Converted, 'blob'>): DerivedRecord => ({
  key, storageName, bytes, version: DERIVED_VERSION, convertedAt: new Date().toISOString(), kind: c.kind, width: c.width, height: c.height, codedWidth: c.codedWidth, codedHeight: c.codedHeight,
  frames: c.frames, loopSec: c.loopSec, durationSec: c.durationSec, repeats: c.repeats, hasAlpha: c.hasAlpha, sourceHadAlpha: c.sourceHadAlpha, variableTiming: c.variableTiming, codec: c.codec,
});

/** True for a file whose name says it is a picture, not a video. The bytes are checked again when it is converted. */
export const isPictureName = (name: string): boolean => IMAGE_EXTENSIONS.test(name);
export const isPictureVariation = (v: { mimeType?: string; fileName?: string }): boolean => (v.mimeType ? v.mimeType.startsWith('image/') : false) || (v.fileName ? IMAGE_EXTENSIONS.test(v.fileName) : false);

export type EnsureOptions = {
  label: string;
  /** Kept in browser storage when true; kept in memory only when false (session-only imports). */
  persist: boolean;
  onProgress?: (fraction: number) => void;
};
export type Ready = { blob: Blob; record: Omit<DerivedRecord, 'storageName'> & { storageName: string }; reused: boolean };

export class DerivedMedia {
  private readonly queue: ConversionQueue;
  private readonly inFlight = new Map<string, Promise<Ready>>();
  private readonly session = new Map<string, { blob: Blob; record: DerivedRecord }>();

  constructor(queue: ConversionQueue) { this.queue = queue; }

  /**
   * The quality profile applied to pictures converted from now on (null = the default conversion earlier builds used). Videos
   * already made keep the profile they were made with; the same original converted under another profile is a separate video.
   */
  private profile: QualityProfile | null = null;
  setProfile(profile: QualityProfile | null): void { this.profile = profile; }
  get currentProfile(): QualityProfile | null { return this.profile; }
  private tag(): string | undefined { return this.profile ? profileTag(this.profile) : undefined; }

  /**
   * Converts one picture through the queue and returns the result, keeping nothing. Progress is 0..1.
   * The result is played back before it is accepted. If the browser cannot play and seek it, it is made again with every
   * frame as a key frame (a larger file that always plays); if that fails too, the conversion is refused.
   */
  async convertOnly(file: Blob, label: string, onProgress?: (fraction: number) => void): Promise<Converted & { fallback?: 'all-key-frames' }> {
    const run = async (tuning?: { keyInterval: number }) => {
      const profile = this.profile ? convertSettings(this.profile) : undefined;
      const options = { ...(tuning ? { tuning } : {}), ...(profile ? { profile } : {}) };
      const { id, done } = this.queue.enqueue({ label, file, ...(Object.keys(options).length ? { options } : {}) });
      const stop = onProgress ? this.queue.subscribe(() => { const job = this.queue.snapshot().find((j) => j.id === id); if (job) onProgress(job.fraction); }) : null;
      try { return await done; } finally { stop?.(); }
    };
    const first = await run();
    if (await verifyPlayable(first.blob, first.durationSec)) return first;
    const again = await run({ keyInterval: 1 });
    if (await verifyPlayable(again.blob, again.durationSec)) return { ...again, fallback: 'all-key-frames' };
    throw new ConversionFailure('failed', 'This browser could not play the video made from the picture, even in its safest form. Nothing was added. Add a ready-made MP4 or WebM instead.');
  }

  /** Looks for an existing video for this original; nothing is converted. */
  async find(original: Blob, fingerprint: string): Promise<Ready | null> {
    const key = derivedKey(original.size, fingerprint, this.tag());
    const held = this.session.get(key);
    if (held) return { blob: held.blob, record: held.record, reused: true };
    const read = async (record: DerivedRecord | undefined): Promise<Ready | null> => {
      if (!record || record.version !== DERIVED_VERSION) return null;
      const file = await readCopy(record.storageName);
      return file && file.size === record.bytes ? { blob: file, record, reused: true } : null;
    };
    const exact = await read(await getDerived(key).catch(() => undefined));
    if (exact) return exact;
    // A window that has chosen a profile wants that profile's video (or makes it); only one with no choice looks further.
    if (this.profile !== null) return null;
    // Another window (the projector) does not know which quality profile the operator chose: it plays whichever video was made
    // for this original, the untagged one first, otherwise the most recent. It never converts again just because the tag differs.
    const prefix = derivedKey(original.size, fingerprint);
    const sameOriginal = (k: string) => k === prefix || k.startsWith(`${prefix}:`);
    for (const [k, v] of this.session) if (sameOriginal(k)) return { blob: v.blob, record: v.record, reused: true };
    const all = (await listDerived().catch(() => [] as DerivedRecord[])).filter((r) => sameOriginal(r.key)).sort((a, b) => (a.key === prefix ? -1 : b.key === prefix ? 1 : b.convertedAt.localeCompare(a.convertedAt)));
    for (const record of all) { const found = await read(record); if (found) return found; }
    return null;
  }

  /**
   * The playable video for an original: reused if it exists, otherwise converted now. The same picture asked for twice at
   * once is converted once.
   */
  async ensure(original: Blob, fingerprint: string, options: EnsureOptions): Promise<Ready> {
    const key = derivedKey(original.size, fingerprint, this.tag());
    const waiting = this.inFlight.get(key);
    if (waiting) return waiting;
    const work = (async (): Promise<Ready> => {
      const have = await this.find(original, fingerprint);
      if (have) return have;
      const converted = await this.convertOnly(original, options.label, options.onProgress);
      const storageName = `derived-${key.replace(/[^0-9a-z]/gi, '-')}.webm`;
      const { blob, ...numbers } = converted;
      const record = recordOf(key, options.persist ? storageName : '', blob.size, numbers);
      if (options.persist) {
        await writeCopy(blob, storageName);
        await putDerived(record);
      } else this.session.set(key, { blob, record });
      return { blob, record, reused: false };
    })().finally(() => { this.inFlight.delete(key); });
    this.inFlight.set(key, work);
    return work;
  }

  /** Forgets the video made for an original once nothing uses it. `stillUsed` says whether another variation does. */
  async release(original: { bytes: number; fingerprint: string }, stillUsed: boolean): Promise<void> {
    if (stillUsed) return;
    // Every profile's video of this original goes with it (keys are "<bytes>:<fingerprint>" with an optional ":<profile>").
    const prefix = derivedKey(original.bytes, original.fingerprint);
    for (const key of [...this.session.keys()]) if (key === prefix || key.startsWith(`${prefix}:`)) this.session.delete(key);
    const records = (await listDerived().catch(() => [] as DerivedRecord[])).filter((r) => r.key === prefix || r.key.startsWith(`${prefix}:`));
    for (const record of records) {
      await deleteDerived(record.key).catch(() => undefined);
      if (record.storageName) await deleteCopyIfUnused(record.storageName).catch(() => undefined);
    }
  }

  /** Fingerprint of an original, for callers that have only the file. */
  fingerprint(file: Blob): Promise<string> { return fingerprintBlob(file); }
}
