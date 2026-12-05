// Browser storage for the Universal Visual Asset Library. A database of its own (never one of the existing ones, whose
// versions are not bumped), so that going back to an earlier build leaves it untouched and unread.
//   assets   the records (lib/universal.ts)
//   thumbs   one small still per asset, made on this machine
//   docs     small JSON documents by key: custom collections, visual configurations, performance banks, backup log
import { scopedName } from '../lib/accountScope';
import { normalizeAsset, type UniversalAsset } from '../lib/universal';

const DB_NAME = 'signal-control-ual';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scopedName(DB_NAME), DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, work: (get: (name: string) => IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      const request = work((name) => transaction.objectStore(name));
      transaction.oncomplete = () => resolve((request ? request.result : undefined) as T);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export async function listUniversal(): Promise<UniversalAsset[]> {
  const rows = await tx<unknown[]>(['assets'], 'readonly', (s) => s('assets').getAll());
  return rows.map(normalizeAsset).filter((a): a is UniversalAsset => a !== null);
}
export const putUniversal = (assets: readonly UniversalAsset[]) => tx(['assets'], 'readwrite', (s) => { for (const a of assets) s('assets').put(a); });
export const deleteUniversal = (ids: readonly string[]) => tx(['assets', 'thumbs'], 'readwrite', (s) => { for (const id of ids) { s('assets').delete(id); s('thumbs').delete(id); } });

export type UniversalThumb = { id: string; blob: Blob; at: number };
export const listUniversalThumbs = () => tx<UniversalThumb[]>(['thumbs'], 'readonly', (s) => s('thumbs').getAll() as IDBRequest<UniversalThumb[]>);
export const putUniversalThumb = (id: string, blob: Blob) => tx(['thumbs'], 'readwrite', (s) => { s('thumbs').put({ id, blob, at: Date.now() + Math.random() }); });

export async function getDoc<T>(key: string): Promise<T | null> {
  const row = await tx<{ key: string; value: T } | undefined>(['docs'], 'readonly', (s) => s('docs').get(key) as IDBRequest<{ key: string; value: T } | undefined>);
  return row?.value ?? null;
}
export const putDoc = (key: string, value: unknown) => tx(['docs'], 'readwrite', (s) => { s('docs').put({ key, value }); });
