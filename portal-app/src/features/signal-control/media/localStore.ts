// On-this-machine media: video bytes in the Origin Private File System (survives reloads, plays with no network),
// metadata and thumbnails in IndexedDB. Both are private to this browser profile on this origin. Nothing here is
// ever uploaded. Every function tolerates unavailable storage; callers fall back to session-only playback.
import { scopedName } from '../lib/accountScope';
import type { Verification } from '../lib/mediaCheck';
import { listEntries } from './libraryStore';

export type LocalAsset = {
  presetId: string;
  storageName: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  fingerprint: string;
  durationSec: number;
  width: number;
  height: number;
  verification: Verification;
  notes: string[];
  version: number;
  importedAt: string;
};

export type CustomPresetRecord = { presetId: string; name: string };

const DB_NAME = 'signal-control';
const DB_VERSION = 3;
const DIRECTORY = 'signal-control-media';
type StoreName = 'assets' | 'thumbs' | 'custom' | 'links' | 'graphics';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scopedName(DB_NAME), DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of ['assets', 'thumbs', 'custom', 'links', 'graphics']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: name === 'links' || name === 'graphics' ? 'key' : 'presetId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function tx<T>(store: StoreName, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = work(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const listAssets = () => tx<LocalAsset[]>('assets', 'readonly', (s) => s.getAll() as IDBRequest<LocalAsset[]>);
export const getAsset = (presetId: string) => tx<LocalAsset | undefined>('assets', 'readonly', (s) => s.get(presetId) as IDBRequest<LocalAsset | undefined>);
/** `at` changes whenever the picture changes, so the interface can keep one object URL per picture. */
export type ThumbRecord = { presetId: string; blob: Blob; at?: number };
export const listThumbs = () => tx<ThumbRecord[]>('thumbs', 'readonly', (s) => s.getAll() as IDBRequest<ThumbRecord[]>);
export const putThumb = (presetId: string, blob: Blob) => tx('thumbs', 'readwrite', (s) => s.put({ presetId, blob, at: Date.now() + Math.random() }));
export const deleteThumb = (presetId: string) => tx('thumbs', 'readwrite', (s) => s.delete(presetId));
export const listCustom = () => tx<CustomPresetRecord[]>('custom', 'readonly', (s) => s.getAll() as IDBRequest<CustomPresetRecord[]>);
export const putCustom = (record: CustomPresetRecord) => tx('custom', 'readwrite', (s) => s.put(record));
export const deleteCustom = (presetId: string) => tx('custom', 'readwrite', (s) => s.delete(presetId));

/** Imported overlay artwork and overlay video, kept as the original bytes in this browser. */
export type GraphicAsset = { key: string; name: string; mime: string; bytes: number; blob: Blob };
export const listGraphics = () => tx<GraphicAsset[]>('graphics', 'readonly', (s) => s.getAll() as IDBRequest<GraphicAsset[]>);
export const putGraphic = (asset: GraphicAsset) => tx('graphics', 'readwrite', (s) => s.put(asset));
export const deleteGraphic = (key: string) => tx('graphics', 'readwrite', (s) => s.delete(key));

export const getLink = <T>(key: string) => tx<T | undefined>('links', 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
export const putLink = (record: { key: string } & Record<string, unknown>) => tx('links', 'readwrite', (s) => s.put(record));
export const deleteLink = (key: string) => tx('links', 'readwrite', (s) => s.delete(key));

async function mediaDirectory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(scopedName(DIRECTORY), { create: true });
}

export async function readMediaFile(asset: LocalAsset): Promise<File | null> {
  try {
    const handle = await (await mediaDirectory()).getFileHandle(asset.storageName);
    const file = await handle.getFile();
    return file.size === asset.bytes ? file : null; // a truncated copy counts as missing
  } catch {
    return null;
  }
}

/** Streams `file` into private browser storage under `storageName`. A failed copy leaves nothing behind. */
export async function writeCopy(file: Blob, storageName: string, onProgress?: (fraction: number) => void): Promise<void> {
  await navigator.storage.persist?.().catch(() => false);
  const directory = await mediaDirectory();
  const handle = await directory.getFileHandle(storageName, { create: true });
  const writable = await handle.createWritable();
  try {
    let written = 0;
    const meter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        written += chunk.byteLength;
        onProgress?.(file.size ? written / file.size : 1);
        controller.enqueue(chunk);
      },
    });
    await file.stream().pipeThrough(meter).pipeTo(writable);
  } catch (error) {
    await directory.removeEntry(storageName).catch(() => undefined);
    throw error;
  }
}

export async function readCopy(storageName: string): Promise<File | null> {
  try { return await (await (await mediaDirectory()).getFileHandle(storageName)).getFile(); } catch { return null; }
}

/**
 * Other parts of Signal Control that may keep a stored copy in use (overlay artwork and the universal library share files
 * from the same directory). Each answers "is this name still used by you?"; if any says yes, or fails to answer, the file stays.
 */
const copyUsers = new Set<(storageName: string) => Promise<boolean>>();
export const registerCopyUser = (user: (storageName: string) => Promise<boolean>): (() => void) => { copyUsers.add(user); return () => { copyUsers.delete(user); }; };

/** Every file name in the private media directory (the shared pool lives here too). */
export async function listCopyNames(): Promise<string[]> {
  const names: string[] = [];
  try { for await (const [name] of (await mediaDirectory() as unknown as { entries(): AsyncIterable<[string, unknown]> }).entries()) names.push(name); } catch { /* none */ }
  return names;
}

/** Deletes a stored copy only when nothing refers to it any more: duplicated presets share one copy on disk. */
export async function deleteCopyIfUnused(storageName: string): Promise<void> {
  if (!storageName) return;
  const [assets, entries] = await Promise.all([listAssets(), listEntries().catch(() => null)]);
  if (!entries) return; // cannot tell, so keep the file
  const used = assets.some((a) => a.storageName === storageName) || entries.some((e) => e.variations.some((v) => v.source.kind === 'copy' && v.source.storageName === storageName));
  if (used) return;
  for (const user of copyUsers) {
    try { if (await user(storageName)) return; } catch { return; } // cannot tell, so keep the file
  }
  await (await mediaDirectory()).removeEntry(storageName).catch(() => undefined);
}

/** Removes a stored copy no matter who used it. Only for a copy that was just written and then abandoned. */
export async function removeCopyNow(storageName: string): Promise<void> {
  await (await mediaDirectory()).removeEntry(storageName).catch(() => undefined);
}

/**
 * Copies `file` into private browser storage and records it. The previous copy for this preset is removed only after
 * the new one is complete, so a failed or interrupted replacement leaves the old media working.
 */
export async function saveMedia(file: Blob, record: Omit<LocalAsset, 'storageName'>, onProgress?: (fraction: number) => void): Promise<LocalAsset> {
  const previous = await getAsset(record.presetId);
  const storageName = `${record.presetId}-${Date.now()}.media`;
  await writeCopy(file, storageName, onProgress);
  const saved: LocalAsset = { ...record, storageName };
  await tx('assets', 'readwrite', (s) => s.put(saved));
  if (previous) await deleteCopyIfUnused(previous.storageName);
  return saved;
}

export async function removeMedia(presetId: string): Promise<void> {
  const existing = await getAsset(presetId);
  await tx('assets', 'readwrite', (s) => s.delete(presetId));
  if (existing) await deleteCopyIfUnused(existing.storageName);
}

export async function storageEstimate(): Promise<{ usedBytes: number; quotaBytes: number; persisted: boolean } | null> {
  try {
    const estimate = await navigator.storage.estimate();
    const persisted = (await navigator.storage.persisted?.()) ?? false;
    return { usedBytes: estimate.usage ?? 0, quotaBytes: estimate.quota ?? 0, persisted };
  } catch {
    return null;
  }
}
