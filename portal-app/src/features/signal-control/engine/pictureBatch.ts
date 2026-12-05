// Bulk import of pictures and videos as presets: one preset per file, named after the file, converted one at a time.
// It uses the library's own create / add / delete, so every rule there still holds: a preset number is never reused,
// nothing existing is overwritten, and the original files are only read. It never converts two pictures at once.
import { MAX_CATEGORY, MAX_NAME, baseName } from '../lib/assetLibrary.ts';
import { fingerprintBlob } from '../lib/mediaCheck.ts';
import { PICKER_EXTENSIONS } from '../lib/mediaManifest.ts';
import type { AddMode, Pick } from './assetManager';
import type { MediaLibrary } from '../media/mediaLibrary';
import { isPictureName } from '../media/derivedMedia.ts';

export type BatchStatus = 'waiting' | 'working' | 'done' | 'skipped' | 'failed' | 'cancelled';
export type BatchItem = { key: number; name: string; bytes: number; status: BatchStatus; fraction: number; presetId: string | null; note: string | null };
export type BatchState = { running: boolean; mode: AddMode; category: string; items: readonly BatchItem[]; startedAt: number | null; finishedAt: number | null; cancelling: boolean };
type Outcome = { status: BatchStatus; presetId: string | null; note: string | null };

/** What the batch needs from the asset manager. */
export type BatchHost = {
  library: MediaLibrary;
  create(name: string, options: { category?: string; silent?: boolean }): Promise<string | null>;
  addFiles(presetId: string, picks: readonly Pick[], mode: AddMode): Promise<{ added: number; problems: string[] }>;
  delete(presetId: string): Promise<boolean>;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
  /** What this browser's storage holds and may hold, if it can say. */
  storage?(): Promise<{ usedBytes: number; quotaBytes: number } | null>;
};

/** Converted video measured on real GIFs: median 1.3× the GIF, a few up to 6×. Planning uses 1.5×, plus the originals when they are copied. */
export const DERIVED_FACTOR = 1.5;
const gigabytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

const EMPTY: BatchState = { running: false, mode: 'reference', category: 'Animations', items: [], startedAt: null, finishedAt: null, cancelling: false };
/** A bulk import is bounded: this many files in one go. */
export const MAX_BATCH = 1000;

/** The file's name as a preset name: no extension, tidy spacing, at most MAX_NAME characters. */
export function presetNameFor(fileName: string): string {
  const stem = baseName(fileName).replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim();
  return (stem || 'Untitled').slice(0, MAX_NAME);
}

const yieldToScreen = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export class PictureBatch {
  private readonly host: BatchHost;
  private current: BatchState = EMPTY;
  private picks = new Map<number, Pick>();
  private nextKey = 1;
  private listeners = new Set<() => void>();
  private loop: Promise<void> | null = null;
  private unsubscribeQueue: (() => void) | null = null;

  constructor(host: BatchHost) { this.host = host; }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  /** Stable between changes, for useSyncExternalStore. */
  snapshot = (): BatchState => this.current;
  private set(patch: Partial<BatchState>): void { this.current = { ...this.current, ...patch }; this.listeners.forEach((l) => l()); }
  private update(key: number, patch: Partial<BatchItem>): void { this.set({ items: this.current.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) }); }

  /** Adds files to the batch and starts it if it is not already running. Files are taken in name order. */
  start(picks: readonly Pick[], options: { mode: AddMode; category?: string }): { added: number; refused: number } {
    const sorted = [...picks].sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
    const room = Math.max(0, MAX_BATCH - this.current.items.filter((i) => i.status === 'waiting' || i.status === 'working').length);
    const taken = sorted.slice(0, room);
    const items: BatchItem[] = taken.map((pick) => {
      const key = this.nextKey++;
      this.picks.set(key, pick);
      const ok = PICKER_EXTENSIONS.test(pick.file.name);
      return { key, name: pick.file.name, bytes: pick.file.size, status: ok ? 'waiting' : 'failed', fraction: 0, presetId: null, note: ok ? null : 'Not a video or picture type that can be added (MP4, MOV, WebM, GIF, WebP, PNG, JPEG).' };
    });
    // A new batch starts a fresh list; one added while another runs joins it.
    const carried = this.current.running ? this.current.items : this.current.items.filter((i) => i.status === 'waiting' || i.status === 'working');
    this.set({ items: [...carried, ...items], mode: options.mode, category: (options.category ?? this.current.category).trim().slice(0, MAX_CATEGORY), startedAt: this.current.running ? this.current.startedAt : Date.now(), finishedAt: null, cancelling: false });
    if (!this.loop) this.loop = this.run().finally(() => { this.loop = null; });
    return { added: taken.length, refused: sorted.length - taken.length };
  }

  /** Stops the file being converted, and every file not yet started. */
  cancel(): void {
    if (!this.current.running) return;
    this.set({ cancelling: true });
    this.host.library.conversions.cancelAll();
  }

  /** Puts failed and cancelled files back in line, as they were picked. */
  retryUnfinished(): number {
    const again = this.current.items.filter((i) => (i.status === 'failed' || i.status === 'cancelled') && this.picks.has(i.key));
    if (!again.length) return 0;
    this.set({ items: this.current.items.map((i) => (again.includes(i) ? { ...i, status: 'waiting', fraction: 0, note: null } : i)), finishedAt: null, cancelling: false });
    if (!this.loop) this.loop = this.run().finally(() => { this.loop = null; });
    return again.length;
  }

  clearFinished(): void {
    if (this.current.running) return;
    const keep = this.current.items.filter((i) => i.status === 'waiting' || i.status === 'working');
    for (const i of this.current.items) if (!keep.includes(i)) this.picks.delete(i.key);
    this.set({ items: keep, startedAt: null, finishedAt: null });
  }

  /** Everything already in the library, by size and fingerprint: a file that is there is skipped, not added twice. */
  private known(): Map<string, { presetId: string; name: string }> {
    const found = new Map<string, { presetId: string; name: string }>();
    for (const entry of this.host.library.variations.all()) {
      for (const v of entry.variations) if (v.fingerprint) found.set(`${v.bytes}:${v.fingerprint}`, { presetId: entry.presetId, name: entry.name ?? entry.presetId });
    }
    return found;
  }

  private async run(): Promise<void> {
    this.set({ running: true, cancelling: false });
    // The job being converted on the queue is the file being worked on: its share of the work moves the bar.
    this.unsubscribeQueue = this.host.library.conversions.subscribe(() => {
      const working = this.current.items.find((i) => i.status === 'working');
      const job = this.host.library.conversions.snapshot().find((j) => j.status === 'converting');
      if (working && job) this.update(working.key, { fraction: job.fraction });
    });
    let added = 0; let skipped = 0; let failed = 0;
    try {
      // Before anything is converted: will it fit? A session-only import keeps everything in memory, not on disk.
      const space = this.current.mode === 'session' ? null : await this.host.storage?.().catch(() => null);
      if (space) {
        const waiting = this.current.items.filter((i) => i.status === 'waiting');
        const need = waiting.reduce((n, i) => n + i.bytes * (DERIVED_FACTOR + (this.current.mode === 'copy' ? 1 : 0)), 0);
        const free = Math.max(0, space.quotaBytes - space.usedBytes);
        if (need > free * 0.9) {
          this.set({ items: this.current.items.map((i) => (i.status === 'waiting' ? { ...i, status: 'failed', note: `Not enough browser storage: this import needs about ${gigabytes(need)} and about ${gigabytes(free)} is free. Import fewer files at a time, or choose “Originals stay where they are”.` } : i)) });
          this.host.notify(`Nothing was imported: it needs about ${gigabytes(need)} and about ${gigabytes(free)} of browser storage is free.`, 'error');
          return;
        }
        if (need > free * 0.5) this.host.notify(`This import will use about ${gigabytes(need)} of the ${gigabytes(free)} of browser storage that is free.`, 'warn');
      }
      for (let next = this.current.items.find((i) => i.status === 'waiting'); next; next = this.current.items.find((i) => i.status === 'waiting')) {
        if (this.current.cancelling) { this.set({ items: this.current.items.map((i) => (i.status === 'waiting' ? { ...i, status: 'cancelled', note: 'Cancelled before it started.' } : i)) }); break; }
        const pick = this.picks.get(next.key);
        if (!pick) { this.update(next.key, { status: 'failed', note: 'The file is no longer available.' }); continue; }
        this.update(next.key, { status: 'working', fraction: 0 });
        const result = await this.one(pick);
        this.update(next.key, { ...result, fraction: result.status === 'done' ? 1 : 0 });
        if (result.status === 'done') added += 1; else if (result.status === 'skipped') skipped += 1; else if (result.status === 'failed') failed += 1;
        await yieldToScreen();
      }
    } finally {
      this.unsubscribeQueue?.();
      this.unsubscribeQueue = null;
      this.set({ running: false, finishedAt: Date.now(), cancelling: false });
      const parts = [`${added} preset${added === 1 ? '' : 's'} added`];
      if (skipped) parts.push(`${skipped} already in the library`);
      if (failed) parts.push(`${failed} could not be added`);
      this.host.notify(`Import finished: ${parts.join(', ')}.`, failed ? 'warn' : 'info');
    }
  }

  private async one(pick: Pick): Promise<Outcome> {
    try {
      const fingerprint = await fingerprintBlob(pick.file);
      const same = this.known().get(`${pick.file.size}:${fingerprint}`);
      if (same) return { status: 'skipped', presetId: same.presetId, note: `Already in the library: SC-${same.presetId}.` };
      // A picture is converted BEFORE a preset is made for it, so that a file that cannot be converted never takes a
      // preset number. The converted video is kept, so adding it to the new preset then needs no second conversion.
      if (isPictureName(pick.file.name)) {
        try { await this.host.library.derived.ensure(pick.file, fingerprint, { label: pick.file.name, persist: this.current.mode !== 'session' }); } catch (error) {
          const why = error instanceof Error ? error.message : 'It could not be converted.';
          return { status: /^cancelled\.?$/i.test(why) || this.current.cancelling ? 'cancelled' : 'failed', presetId: null, note: `“${pick.file.name}”: ${why}` };
        }
      }
      const presetId = await this.host.create(presetNameFor(pick.file.name), { category: this.current.category || undefined, silent: true });
      if (!presetId) return { status: 'failed', presetId: null, note: 'A preset could not be created (the library may be full).' };
      const { added, problems } = await this.host.addFiles(presetId, [pick], this.current.mode);
      if (!added) {
        // Nothing was added to it, so the empty preset is taken away again rather than left behind.
        await this.host.delete(presetId).catch(() => false);
        const why = problems[0] ?? 'It could not be added.';
        return { status: /cancelled/i.test(why) || this.current.cancelling ? 'cancelled' : 'failed', presetId: null, note: why };
      }
      return { status: 'done', presetId, note: null };
    } catch (error) {
      return { status: 'failed', presetId: null, note: error instanceof Error ? error.message : 'Something went wrong with this file.' };
    }
  }
}
