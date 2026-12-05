// Runs one conversion at a time away from the page, so that neither window waits for it. The page sends the file (the
// browser shares it, it is not copied) and gets progress and the finished video back.
import { ConvertError, conversionCapability, convertAnimation, type Capability, type Converted, type ConvertErrorCode, type ConvertOptions } from './animationConvert';

export type ToWorker =
  | { type: 'capability' }
  | { type: 'convert'; id: number; file: Blob; options?: Pick<ConvertOptions, 'stillSeconds' | 'minSeconds' | 'tuning' | 'profile'> }
  | { type: 'cancel'; id: number };
export type FromWorker =
  | { type: 'capability'; capability: Capability }
  | { type: 'progress'; id: number; fraction: number }
  | { type: 'done'; id: number; result: Converted }
  | { type: 'error'; id: number; code: ConvertErrorCode; message: string };

const cancelled = new Set<number>();
const post = (message: FromWorker) => (self as unknown as { postMessage(m: FromWorker): void }).postMessage(message);

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'cancel') { cancelled.add(message.id); return; }
  if (message.type === 'capability') { void conversionCapability().then((capability) => post({ type: 'capability', capability })); return; }
  const { id, file, options } = message;
  let last = 0;
  void convertAnimation(file, {
    ...options,
    cancelled: () => cancelled.has(id),
    // Not more often than a few times a second: the page only needs a bar to move.
    onProgress: (fraction) => { const now = performance.now(); if (fraction >= 1 || now - last > 150) { last = now; post({ type: 'progress', id, fraction }); } },
  }).then((result) => post({ type: 'done', id, result }))
    .catch((error: unknown) => post({ type: 'error', id, code: error instanceof ConvertError ? error.code : 'failed', message: error instanceof Error ? error.message : 'The conversion failed.' }))
    .finally(() => cancelled.delete(id));
};
