// Each window's own supply of overlay artwork. It reads only what the look on air and the next cue refer to, checks
// the contents every time it reads them, keeps the previous picture on screen until a replacement is ready, and
// releases what nothing needs. Nothing is ever substituted: a file that cannot be read is reported as such.
import { fingerprintBlob } from '../lib/mediaCheck';
import { variationFor, type AssetVariation, type OverlayAsset } from '../lib/overlayAssets';
import { getBlob, listOverlayAssets } from './overlayStore';
import { listGraphics } from './localStore';
import { isPoolBlobId, resolvePoolBlobId } from './pool';
import { signedUrl } from './cloudStore';
import { verifyArtwork } from './overlayImport';
import type { LinkedFolder } from './linkedStore';

export type ArtworkState = 'loading' | 'ready' | 'missing' | 'needs-permission' | 'changed' | 'invalid' | 'offline';
export const ARTWORK_STATE_LABEL: Record<ArtworkState, string> = {
  loading: 'Loading', ready: 'Ready', missing: 'Missing: relink it in the overlay library', 'needs-permission': 'Press “Reconnect local media”',
  changed: 'The file has changed since it was added: relink to accept it', invalid: 'Refused: the file did not pass the checks', offline: 'Cloud artwork is not reachable',
};

export type Artwork = { state: ArtworkState; url: string | null; blob: Blob | null; variation: AssetVariation | null; error: string };
type Slot = { key: string; state: ArtworkState; url: string | null; blob: Blob | null; error: string; unusedSinceMs: number | null };
export type ArtworkRef = { assetId: string; variationId: string };

const RELEASE_AFTER_MS = 10_000;
const RETRY_AFTER_MS = 5000;
const CLOUD_LIMIT_BYTES = 60_000_000;
const keyOf = (v: AssetVariation) => `${v.id}|${v.fingerprint}|${JSON.stringify(v.source)}`;

export async function readSource(variation: AssetVariation, folder: LinkedFolder | null): Promise<{ blob: Blob } | { state: ArtworkState; error: string }> {
  const source = variation.source;
  if (source.kind === 'copy') {
    // A pooled file is shared with cinematics and other roles: it is read from the shared pool, not from this store.
    const blob = isPoolBlobId(source.blobId) ? await resolvePoolBlobId(source.blobId).catch(() => null) : await getBlob(source.blobId).catch(() => null);
    return blob ? { blob } : { state: 'missing', error: 'The copy kept in this browser is gone.' };
  }
  if (source.kind === 'legacy') {
    const found = (await listGraphics().catch(() => [])).find((g) => g.key === source.key);
    return found ? { blob: found.blob } : { state: 'missing', error: 'The stored artwork is gone.' };
  }
  if (source.kind === 'folder') {
    if (folder?.state.kind === 'needs-permission') return { state: 'needs-permission', error: 'Chrome needs you to confirm access to the show folder.' };
    const file = await folder?.fileAtPath(source.path);
    return file ? { blob: file } : { state: 'missing', error: `“${source.path}” is not in the linked show folder.` };
  }
  try {
    const url = await signedUrl(source.path);
    if (!url) return { state: 'offline', error: 'Private cloud storage did not give access.' };
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok || Number(response.headers.get('content-length') ?? 0) > CLOUD_LIMIT_BYTES) return { state: 'offline', error: 'The cloud object could not be read.' };
    return { blob: await response.blob() };
  } catch {
    return { state: 'offline', error: 'Private cloud storage is not reachable.' };
  }
}

export class OverlayMedia {
  assets: OverlayAsset[] = [];
  private slots = new Map<string, Slot>();
  private current = new Map<string, string>(); // variation id -> the slot key shown for it
  private wanted: ArtworkRef[] = [];
  private offered = new Map<string, Blob>();
  private failedAt = new Map<string, number>();
  private disposed = false;
  private folder: () => LinkedFolder | null;
  private changed: () => void;
  private loads = 0;

  constructor(folder: () => LinkedFolder | null, changed: () => void) {
    this.folder = folder;
    this.changed = changed;
  }

  /** Reads the library again. Pictures whose variation did not change stay exactly as they are. */
  async reload(): Promise<void> {
    const load = ++this.loads;
    const assets = await listOverlayAssets().catch(() => null);
    if (this.disposed || load !== this.loads || !assets) return;
    this.assets = assets;
    this.failedAt.clear();
    this.need(this.wanted);
    this.changed();
  }

  setAssets(assets: OverlayAsset[]): void {
    this.assets = assets;
    this.need(this.wanted);
    this.changed();
  }

  /** The other window's copy of a file this one may not be allowed to read. Checked like any other. */
  offer(variationId: string, blob: Blob): void {
    this.offered.set(variationId, blob);
    const variation = this.find(variationId);
    if (!variation) return;
    const key = keyOf(variation);
    if (this.slots.get(key)?.state !== 'ready') { this.drop(key); this.need(this.wanted); }
  }

  private find(variationId: string): AssetVariation | null {
    for (const asset of this.assets) { const v = asset.variations.find((x) => x.id === variationId); if (v) return v; }
    return null;
  }

  /** Everything that should be readable now (on air, fading out, and next). Call whenever that set may have changed. */
  need(refs: readonly ArtworkRef[], nowMs = Date.now()): void {
    if (this.disposed) return;
    this.wanted = [...refs];
    const used = new Set<string>();
    for (const ref of refs) {
      const variation = variationFor(this.assets.find((a) => a.id === ref.assetId), ref.variationId || undefined);
      if (!variation) continue;
      const key = keyOf(variation);
      used.add(key);
      const slot = this.slots.get(key);
      if (!slot) void this.load(key, variation);
      else {
        slot.unusedSinceMs = null;
        if (slot.state !== 'ready' && slot.state !== 'loading' && nowMs - (this.failedAt.get(key) ?? 0) > RETRY_AFTER_MS) void this.load(key, variation);
      }
    }
    // The picture being replaced stays until its successor is ready.
    for (const [variationId, key] of this.current) {
      const variation = this.find(variationId);
      if (variation && used.has(keyOf(variation)) && this.slots.get(keyOf(variation))?.state !== 'ready') used.add(key);
    }
    for (const [key, slot] of this.slots) {
      if (used.has(key)) continue;
      slot.unusedSinceMs ??= nowMs;
      if (nowMs - slot.unusedSinceMs > RELEASE_AFTER_MS) this.drop(key);
    }
  }

  private drop(key: string): void {
    const slot = this.slots.get(key);
    if (slot?.url) URL.revokeObjectURL(slot.url);
    this.slots.delete(key);
    for (const [id, shown] of this.current) if (shown === key) this.current.delete(id);
  }

  private async load(key: string, variation: AssetVariation): Promise<void> {
    const slot: Slot = { key, state: 'loading', url: null, blob: null, error: '', unusedSinceMs: null };
    this.slots.set(key, slot);
    const settle = (patch: Partial<Slot>) => {
      if (this.disposed || this.slots.get(key) !== slot) return;
      Object.assign(slot, patch);
      if (slot.state === 'ready') this.current.set(variation.id, key); else this.failedAt.set(key, Date.now());
      this.changed();
    };
    try {
      let found = await readSource(variation, this.folder());
      const offered = this.offered.get(variation.id);
      if (!('blob' in found) && offered) found = { blob: offered };
      if (!('blob' in found)) { settle({ state: found.state, error: found.error }); return; }
      const checked = await verifyArtwork(found.blob);
      if (!checked.ok) { settle({ state: 'invalid', error: checked.error }); return; }
      if (variation.source.kind !== 'legacy' && variation.fingerprint && (await fingerprintBlob(found.blob)) !== variation.fingerprint) { settle({ state: 'changed', error: 'The file’s contents differ from what was added.' }); return; }
      const url = URL.createObjectURL(checked.blob);
      if (variation.kind === 'image') { const image = new Image(); image.src = url; await image.decode().catch(() => undefined); }
      if (this.disposed || this.slots.get(key) !== slot) { URL.revokeObjectURL(url); return; }
      settle({ state: 'ready', url, blob: checked.blob });
    } catch {
      settle({ state: 'missing', error: 'The artwork could not be read.' });
    }
  }

  artwork(assetId: string | undefined, variationId?: string): Artwork {
    const variation = variationFor(this.assets.find((a) => a.id === assetId), variationId || undefined);
    if (!variation) return { state: 'missing', url: null, blob: null, variation: null, error: 'This artwork is not in the library on this machine.' };
    const slot = this.slots.get(keyOf(variation));
    if (slot?.state === 'ready') return { state: 'ready', url: slot.url, blob: slot.blob, variation, error: '' };
    const previous = this.slots.get(this.current.get(variation.id) ?? '');
    if (previous?.state === 'ready' && (!slot || slot.state === 'loading')) return { state: 'ready', url: previous.url, blob: previous.blob, variation, error: '' };
    return { state: slot?.state ?? 'loading', url: null, blob: null, variation, error: slot?.error ?? '' };
  }

  get openCount(): number {
    return this.slots.size;
  }

  dispose(): void {
    this.disposed = true;
    for (const key of [...this.slots.keys()]) this.drop(key);
    this.offered.clear();
  }
}
