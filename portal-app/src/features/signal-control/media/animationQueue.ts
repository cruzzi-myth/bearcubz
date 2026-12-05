// The conversion queue. One animated picture is converted at a time, in a worker, so that the workstation and the
// projector stay responsive however many pictures are waiting. Jobs can be cancelled and tried again. The worker is let go
// when the queue has been empty for a while, which returns everything it held.
import type { Capability, Converted, ConvertErrorCode, ConvertOptions } from './animationConvert';
import type { FromWorker, ToWorker } from './animationConvert.worker';

export type JobStatus = 'queued' | 'converting' | 'done' | 'failed' | 'cancelled';
export type ConversionJob = {
  id: number; label: string; status: JobStatus; fraction: number;
  error: { code: ConvertErrorCode; message: string } | null;
  /** The numbers only. The video itself goes to whoever asked, and is not kept here. */
  result: Omit<Converted, 'blob'> | null;
  queuedAt: number; startedAt: number | null; finishedAt: number | null;
};
export type ConvertRequest = { label: string; file: Blob; options?: Pick<ConvertOptions, 'stillSeconds' | 'minSeconds' | 'tuning' | 'profile'> };

export class ConversionFailure extends Error {
  readonly code: ConvertErrorCode;
  constructor(code: ConvertErrorCode, message: string) { super(message); this.name = 'ConversionFailure'; this.code = code; }
}

type Entry = { job: ConversionJob; request: ConvertRequest; resolve: (r: Converted) => void; reject: (e: ConversionFailure) => void };
type WorkerLike = { postMessage(m: ToWorker): void; terminate(): void; onmessage: ((e: MessageEvent<FromWorker>) => void) | null; onerror: ((e: ErrorEvent) => void) | null };

export const IDLE_RELEASE_MS = 20_000;
/** Finished and failed jobs kept for the screen. */
const KEEP_FINISHED = 400;

export class ConversionQueue {
  private jobs: Entry[] = [];
  private running: Entry | null = null;
  private worker: WorkerLike | null = null;
  private nextId = 1;
  private listeners = new Set<() => void>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private capabilityWaiters: ((c: Capability) => void)[] = [];
  private cached: Capability | null = null;
  private snapshotCache: ConversionJob[] = [];

  private readonly makeWorker: () => WorkerLike;
  constructor(makeWorker?: () => WorkerLike) {
    this.makeWorker = makeWorker ?? (() => new Worker(new URL('./animationConvert.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike);
  }

  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed(): void { this.snapshotCache = this.jobs.map((e) => ({ ...e.job })); this.listeners.forEach((l) => l()); }
  /** Stable between changes, so that a screen can compare it by identity. */
  snapshot(): readonly ConversionJob[] { return this.snapshotCache; }

  /** Pictures waiting or being converted. */
  get busy(): number { return this.jobs.filter((e) => e.job.status === 'queued' || e.job.status === 'converting').length; }

  enqueue(request: ConvertRequest): { id: number; done: Promise<Converted> } {
    const job: ConversionJob = { id: this.nextId++, label: request.label, status: 'queued', fraction: 0, error: null, result: null, queuedAt: Date.now(), startedAt: null, finishedAt: null };
    let entry!: Entry;
    const done = new Promise<Converted>((resolve, reject) => { entry = { job, request, resolve, reject }; });
    this.jobs.push(entry);
    this.trim();
    this.changed();
    this.pump();
    return { id: job.id, done };
  }

  /** A queued job is dropped; the running one is stopped between frames. */
  cancel(id: number): void {
    const entry = this.jobs.find((e) => e.job.id === id);
    if (!entry) return;
    if (entry.job.status === 'queued') this.finish(entry, 'cancelled', new ConversionFailure('cancelled', 'Cancelled.'));
    else if (entry.job.status === 'converting') this.worker?.postMessage({ type: 'cancel', id });
  }

  cancelAll(): void { for (const e of [...this.jobs]) this.cancel(e.job.id); }

  /** The same request again, as a new job. */
  retry(id: number): { id: number; done: Promise<Converted> } | null {
    const entry = this.jobs.find((e) => e.job.id === id);
    return entry && (entry.job.status === 'failed' || entry.job.status === 'cancelled') ? this.enqueue(entry.request) : null;
  }

  forget(id: number): void {
    this.jobs = this.jobs.filter((e) => e.job.id !== id || e.job.status === 'queued' || e.job.status === 'converting');
    this.changed();
  }

  capability(): Promise<Capability> {
    if (this.cached) return Promise.resolve(this.cached);
    return new Promise((resolve) => {
      this.capabilityWaiters.push(resolve);
      this.ensureWorker().postMessage({ type: 'capability' });
    });
  }

  dispose(): void {
    this.cancelAll();
    this.release();
  }

  // ------------------------------------------------------------------ internals
  private ensureWorker(): WorkerLike {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.worker) return this.worker;
    const worker = this.makeWorker();
    worker.onmessage = (event) => this.onMessage(event.data);
    worker.onerror = (event) => this.onCrash(event.message || 'The converter stopped unexpectedly.');
    this.worker = worker;
    return worker;
  }

  private release(): void {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    this.worker?.terminate();
    this.worker = null;
  }

  private pump(): void {
    if (this.running) return;
    const next = this.jobs.find((e) => e.job.status === 'queued');
    if (!next) {
      if (this.worker && !this.idleTimer) this.idleTimer = setTimeout(() => { if (!this.running && !this.busy) this.release(); }, IDLE_RELEASE_MS);
      return;
    }
    this.running = next;
    next.job.status = 'converting';
    next.job.startedAt = Date.now();
    this.changed();
    this.ensureWorker().postMessage({ type: 'convert', id: next.job.id, file: next.request.file, options: next.request.options });
  }

  private onMessage(message: FromWorker): void {
    if (message.type === 'capability') {
      this.cached = message.capability;
      for (const resolve of this.capabilityWaiters.splice(0)) resolve(message.capability);
      return;
    }
    const entry = this.running;
    if (!entry || entry.job.id !== message.id) return;
    if (message.type === 'progress') { entry.job.fraction = message.fraction; this.changed(); return; }
    if (message.type === 'done') {
      const { blob, ...numbers } = message.result;
      entry.job.result = numbers;
      this.finish(entry, 'done', undefined, message.result);
      void blob;
      return;
    }
    this.finish(entry, message.code === 'cancelled' ? 'cancelled' : 'failed', new ConversionFailure(message.code, message.message));
  }

  /** The worker died (out of memory, a bug): the running job fails, a fresh worker takes the next. */
  private onCrash(message: string): void {
    this.release();
    const entry = this.running;
    if (entry) this.finish(entry, 'failed', new ConversionFailure('failed', `The converter stopped: ${message}`));
    for (const resolve of this.capabilityWaiters.splice(0)) resolve({ ok: false, reason: 'The converter could not start in this browser.' });
  }

  private finish(entry: Entry, status: JobStatus, failure?: ConversionFailure, full?: Converted): void {
    entry.job.status = status;
    entry.job.finishedAt = Date.now();
    if (status === 'done' && full) { entry.job.fraction = 1; entry.resolve(full); } else if (failure) { entry.job.error = { code: failure.code, message: failure.message }; entry.reject(failure); }
    if (this.running === entry) this.running = null;
    this.changed();
    this.pump();
  }

  private trim(): void {
    const finished = this.jobs.filter((e) => e.job.status === 'done' || e.job.status === 'failed' || e.job.status === 'cancelled');
    if (finished.length > KEEP_FINISHED) for (const e of finished.slice(0, finished.length - KEEP_FINISHED)) this.jobs = this.jobs.filter((x) => x !== e);
  }
}
