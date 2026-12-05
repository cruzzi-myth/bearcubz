// The overlay library's own database: asset records, the artwork copies kept in this browser, saved overlay
// configurations and thumbnails. It is deliberately SEPARATE from both the V5 database and the video library, so an
// earlier build can still open its own data on the same web address.
import { scopedName } from '../lib/accountScope';
import { normalizeAsset, normalizeConfig, sortAssets, type OverlayAsset, type OverlayConfig } from '../lib/overlayAssets';

const DB_NAME = 'signal-control-overlays';
const DB_VERSION = 1;
type StoreName = 'assets' | 'blobs' | 'configs' | 'thumbs';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scopedName(DB_NAME), DB_VERSION);
    request.onupgradeneeded = () => {
      for (const name of ['assets', 'blobs', 'configs', 'thumbs']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'id' });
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

export async function listOverlayAssets(): Promise<OverlayAsset[]> {
  const rows = await tx<unknown[]>(['assets'], 'readonly', (s) => s('assets').getAll());
  return sortAssets(rows.map(normalizeAsset).filter((a): a is OverlayAsset => a !== null));
}
export const putAssets = (assets: readonly OverlayAsset[]) => tx(['assets'], 'readwrite', (s) => { for (const a of assets) s('assets').put(a); });
export const deleteAssetRecord = (id: string) => tx(['assets'], 'readwrite', (s) => { s('assets').delete(id); });

export async function listConfigs(): Promise<OverlayConfig[]> {
  const rows = await tx<unknown[]>(['configs'], 'readonly', (s) => s('configs').getAll());
  return rows.map(normalizeConfig).filter((c): c is OverlayConfig => c !== null).sort((a, b) => a.name.localeCompare(b.name));
}
export const putConfigs = (configs: readonly OverlayConfig[]) => tx(['configs'], 'readwrite', (s) => { for (const c of configs) s('configs').put(c); });
export const deleteConfigRecord = (id: string) => tx(['configs'], 'readwrite', (s) => { s('configs').delete(id); });

export const putBlob = (id: string, blob: Blob) => tx(['blobs'], 'readwrite', (s) => { s('blobs').put({ id, blob }); });
export const getBlob = async (id: string): Promise<Blob | null> => (await tx<{ id: string; blob: Blob } | undefined>(['blobs'], 'readonly', (s) => s('blobs').get(id) as IDBRequest<{ id: string; blob: Blob } | undefined>))?.blob ?? null;
export const deleteBlobs = (ids: readonly string[]) => tx(['blobs'], 'readwrite', (s) => { for (const id of ids) s('blobs').delete(id); });
export const listBlobIds = () => tx<IDBValidKey[]>(['blobs'], 'readonly', (s) => s('blobs').getAllKeys()).then((keys) => keys.map(String));

/** Thumbnails are keyed by variation id. `at` changes with the picture, so one object URL is kept per picture. */
export type OverlayThumb = { id: string; blob: Blob; at: number };
export const listOverlayThumbs = () => tx<OverlayThumb[]>(['thumbs'], 'readonly', (s) => s('thumbs').getAll() as IDBRequest<OverlayThumb[]>);
export const putOverlayThumb = (id: string, blob: Blob) => tx(['thumbs'], 'readwrite', (s) => { s('thumbs').put({ id, blob, at: Date.now() + Math.random() }); });
export const deleteOverlayThumbs = (ids: readonly string[]) => tx(['thumbs'], 'readwrite', (s) => { for (const id of ids) s('thumbs').delete(id); });
