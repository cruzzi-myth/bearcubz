// The shared media pool: one file in this browser's private storage per distinct piece of media, named by its content
// (`ua-<40 hex of the fingerprint>.<ext>`), used by every role that needs the bytes. Cinematic variations reference the
// file by name (the same `copy` source they always had); overlay artwork references it by an id derived from the name
// (`blob-pool-<hash>`, which has the same shape as any overlay copy id, so an earlier build shows it as "missing" rather
// than failing). A file leaves the pool only when no variation, no overlay and no library record names it.
import { listCopyNames, readCopy, registerCopyUser, writeCopy, removeCopyNow } from './localStore';
import { isPoolName } from '../lib/universal';

const EXT_OF: Record<string, string> = { 'image/gif': 'gif', 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
export const extensionOf = (mime: string): string => EXT_OF[mime] ?? 'bin';
export const poolNameFor = (fingerprint: string, mime: string): string => `ua-${fingerprint.slice(0, 40)}.${extensionOf(mime)}`;

const hex = (buffer: ArrayBuffer): string => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
async function sha256Text(text: string): Promise<string> { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }

/** The id an overlay asset uses for a pooled file. Same alphabet and length rules as every overlay copy id. */
export const poolBlobId = async (poolName: string): Promise<string> => `blob-pool-${(await sha256Text(poolName)).slice(0, 40)}`;
export const isPoolBlobId = (blobId: string): boolean => /^blob-pool-[0-9a-f]{40}$/.test(blobId);

let idCache: { size: number; map: Map<string, string> } | null = null;
/** The pool file an overlay id stands for, or null. The directory is listed once and remembered until it changes size. */
export async function resolvePoolBlobId(blobId: string): Promise<File | null> {
  if (!isPoolBlobId(blobId)) return null;
  // Any file in the private media directory can be shared (a cinematic's own copy as well as a pool file), so every name is considered.
  const names = await listCopyNames();
  if (!idCache || idCache.size !== names.length) {
    const map = new Map<string, string>();
    for (const name of names) map.set(await poolBlobId(name), name);
    idCache = { size: names.length, map };
  }
  const name = idCache.map.get(blobId);
  return name ? readCopy(name) : null;
}

/**
 * Puts a file in the pool unless the identical one is already there. Returns the pool name and whether it was already
 * there (so no bytes were written). A copy that fails halfway leaves nothing behind.
 */
export async function putInPool(file: Blob, fingerprint: string, mime: string, onProgress?: (fraction: number) => void): Promise<{ name: string; reused: boolean }> {
  const name = poolNameFor(fingerprint, mime);
  const existing = await readCopy(name);
  if (existing && existing.size === file.size) return { name, reused: true };
  await writeCopy(file, name, onProgress);
  idCache = null;
  return { name, reused: false };
}

export async function readPool(name: string): Promise<File | null> { return isPoolName(name) ? readCopy(name) : null; }

/** Gives a just-written pool file back (an import that was cancelled before anything used it). */
export async function discardFresh(name: string): Promise<void> { if (isPoolName(name)) { await removeCopyNow(name); idCache = null; } }

export { registerCopyUser };
