// The asset manager's own database: preset entries, the read-only file handles for videos kept where they are, and a
// little bookkeeping. It is deliberately SEPARATE from the V5 'signal-control' database, so a V5 build can still open
// its own data on the same web address after this one has run.
import { scopedName } from '../lib/accountScope';
import { normalizeEntry, type PresetEntry } from '../lib/assetLibrary';

const DB_NAME = 'signal-control-library';
const DB_VERSION = 1;
type StoreName = 'entries' | 'handles' | 'meta';
const KEYS: Record<StoreName, string> = { entries: 'presetId', handles: 'id', meta: 'key' };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scopedName(DB_NAME), DB_VERSION);
    request.onupgradeneeded = () => {
      for (const [name, keyPath] of Object.entries(KEYS)) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function tx<T>(stores: StoreName[], mode: IDBTransactionMode, work: (store: (name: StoreName) => IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      const request = work((name) => transaction.objectStore(name));
      transaction.oncomplete = () => resolve((request ? request.result : undefined) as T);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function listEntries(): Promise<PresetEntry[]> {
  const rows = await tx<unknown[]>(['entries'], 'readonly', (s) => s('entries').getAll());
  return rows.map(normalizeEntry).filter((e): e is PresetEntry => e !== null);
}
export const putEntry = (entry: PresetEntry) => tx(['entries'], 'readwrite', (s) => { s('entries').put(entry); });
export const deleteEntry = (presetId: string) => tx(['entries'], 'readwrite', (s) => { s('entries').delete(presetId); });
/** All or nothing: used by import and undo, so a failure cannot leave half a library. */
export const replaceEntries = (entries: readonly PresetEntry[]) => tx(['entries'], 'readwrite', (s) => { s('entries').clear(); for (const e of entries) s('entries').put(e); });

export type HandleRecord = { id: string; handle: FileSystemFileHandle };
export const listHandles = () => tx<HandleRecord[]>(['handles'], 'readonly', (s) => s('handles').getAll() as IDBRequest<HandleRecord[]>);
export const putHandle = (id: string, handle: FileSystemFileHandle) => tx(['handles'], 'readwrite', (s) => { s('handles').put({ id, handle }); });
export const deleteHandle = (id: string) => tx(['handles'], 'readwrite', (s) => { s('handles').delete(id); });

export const getMeta = async <T>(key: string): Promise<T | undefined> => (await tx<{ key: string; value: T } | undefined>(['meta'], 'readonly', (s) => s('meta').get(key) as IDBRequest<{ key: string; value: T } | undefined>))?.value;
export const putMeta = (key: string, value: unknown) => tx(['meta'], 'readwrite', (s) => { s('meta').put({ key, value }); });
export const deleteMeta = (key: string) => tx(['meta'], 'readwrite', (s) => { s('meta').delete(key); });
