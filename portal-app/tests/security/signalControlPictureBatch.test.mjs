// The conversion queue and the bulk importer: one at a time, cancel, retry, duplicates, and never leaving junk behind.
//   node tests/security/signalControlPictureBatch.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** These modules import one another without file extensions, so they are bundled, as the library test does. */
async function bundle(relative) {
  const entry = new URL(`../../src/features/signal-control/${relative}`, import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), 'sc-batch-')), 'module.mjs');
  writeFileSync(out, execFileSync('npx', ['--yes', 'esbuild', entry, '--bundle', '--format=esm', '--platform=node'], { encoding: 'utf8' }));
  return import(pathToFileURL(out).href);
}
const { ConversionQueue, ConversionFailure } = await bundle('media/animationQueue.ts');
const { PictureBatch, presetNameFor, MAX_BATCH } = await bundle('engine/pictureBatch.ts');
const { fingerprintBlob } = await bundle('lib/mediaCheck.ts');

let passed = 0;
const test = async (name, work) => { await work(); passed += 1; console.log('PASS', name); };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const result = (label) => ({ blob: new Blob([label]), kind: 'gif', width: 8, height: 8, codedWidth: 8, codedHeight: 8, frames: 3, loopSec: 1, repeats: 2, durationSec: 2, sourceHadAlpha: false, hasAlpha: false, variableTiming: false, codec: 'vp09', timing: { totalMs: 1, decodeMs: 0, paintMs: 0, encodeWaitMs: 0, muxMs: 0, peakQueue: 0 } });

/** A worker that answers only when told to, so a test sees exactly what the queue has asked of it. */
function fakeWorker() {
  const worker = {
    sent: [], terminated: false, onmessage: null, onerror: null,
    postMessage(m) { worker.sent.push(m); if (m.type === 'capability') queueMicrotask(() => worker.onmessage?.({ data: { type: 'capability', capability: { ok: true, alpha: true, codec: 'vp9' } } })); },
    terminate() { worker.terminated = true; },
    reply(m) { worker.onmessage?.({ data: m }); },
    converting: () => worker.sent.filter((m) => m.type === 'convert'),
  };
  return worker;
}

await test('the queue converts one picture at a time, in order, however many are waiting', async () => {
  const workers = []; const queue = new ConversionQueue(() => { const w = fakeWorker(); workers.push(w); return w; });
  const jobs = ['a', 'b', 'c'].map((l) => queue.enqueue({ label: l, file: new Blob([l]) }));
  const w = workers[0];
  assert.equal(w.converting().length, 1, 'only the first is sent');
  assert.deepEqual(queue.snapshot().map((j) => j.status), ['converting', 'queued', 'queued']);
  w.reply({ type: 'progress', id: jobs[0].id, fraction: 0.5 });
  assert.equal(queue.snapshot()[0].fraction, 0.5);
  w.reply({ type: 'done', id: jobs[0].id, result: result('a') });
  assert.equal((await jobs[0].done).blob.size, 1);
  assert.equal(w.converting().length, 2, 'the next one starts only after the first is done');
  assert.equal(queue.snapshot()[0].status, 'done');
  assert.equal('blob' in queue.snapshot()[0].result, false, 'the kept record holds numbers, not the video');
  w.reply({ type: 'done', id: jobs[1].id, result: result('b') });
  w.reply({ type: 'done', id: jobs[2].id, result: result('c') });
  await Promise.all(jobs.map((j) => j.done));
  assert.equal(queue.busy, 0);
});

await test('a waiting picture can be cancelled and never reaches the worker; the running one is stopped between frames', async () => {
  const w = fakeWorker(); const queue = new ConversionQueue(() => w);
  const a = queue.enqueue({ label: 'a', file: new Blob(['a']) }); const b = queue.enqueue({ label: 'b', file: new Blob(['b']) });
  const aFailed = a.done.catch((e) => e);
  const bFailed = b.done.catch((e) => e);
  queue.cancel(b.id);
  assert.equal((await bFailed).code, 'cancelled');
  assert.equal(queue.snapshot().find((j) => j.id === b.id).status, 'cancelled');
  queue.cancel(a.id);
  assert.deepEqual(w.sent.at(-1), { type: 'cancel', id: a.id });
  w.reply({ type: 'error', id: a.id, code: 'cancelled', message: 'Cancelled.' });
  assert.equal((await aFailed).code, 'cancelled');
  assert.equal(w.converting().length, 1, 'b was never sent');
});

await test('a failed or cancelled picture can be tried again as a new job', async () => {
  const w = fakeWorker(); const queue = new ConversionQueue(() => w);
  const a = queue.enqueue({ label: 'a', file: new Blob(['a']) });
  const caught = a.done.catch((e) => e);
  w.reply({ type: 'error', id: a.id, code: 'unreadable', message: 'damaged' });
  const error = await caught;
  assert.ok(error instanceof ConversionFailure && error.code === 'unreadable');
  assert.deepEqual(queue.snapshot()[0].error, { code: 'unreadable', message: 'damaged' });
  const again = queue.retry(a.id);
  assert.ok(again && again.id !== a.id);
  assert.equal(w.converting().length, 2);
  assert.equal(queue.retry(again.id), null, 'a job that is still running is not retried');
});

await test('if the worker dies, that job fails and the next starts in a fresh worker', async () => {
  const workers = []; const queue = new ConversionQueue(() => { const w = fakeWorker(); workers.push(w); return w; });
  const a = queue.enqueue({ label: 'a', file: new Blob(['a']) }); const b = queue.enqueue({ label: 'b', file: new Blob(['b']) });
  const caught = a.done.catch((e) => e);
  workers[0].onerror?.({ message: 'out of memory' });
  assert.match((await caught).message, /out of memory/);
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2, 'a new worker took over');
  assert.equal(workers[1].converting().length, 1);
  workers[1].reply({ type: 'done', id: b.id, result: result('b') });
  assert.equal((await b.done).codec, 'vp09');
});

await test('the capability question is asked once and the answer remembered', async () => {
  const w = fakeWorker(); const queue = new ConversionQueue(() => w);
  assert.equal((await queue.capability()).ok, true);
  assert.equal((await queue.capability()).ok, true);
  assert.equal(w.sent.filter((m) => m.type === 'capability').length, 1);
  queue.dispose();
  assert.equal(w.terminated, true);
});

await test('a preset is named after its file: no extension, tidy spacing, at most 40 characters', () => {
  assert.equal(presetNameFor('Neon  Rain.gif'), 'Neon Rain');
  assert.equal(presetNameFor('folder/sub/Slow Tide.GIF'), 'Slow Tide');
  assert.equal(presetNameFor('.gif'), 'Untitled');
  assert.equal(presetNameFor(`${'x'.repeat(80)}.gif`).length, 40);
});

// ---------------------------------------------------------------- the bulk importer, with a fake library
function fakeHost({ known = [], failing = [], slow = 0 } = {}) {
  const log = { created: [], deleted: [], added: [], notices: [], running: 0, peak: 0 };
  const conversions = { subscribe: () => () => {}, snapshot: () => [], cancelAll: () => { log.cancelAll = true; } };
  let next = 17;
  const entries = known.map(([bytes, fingerprint, presetId]) => ({ presetId, name: `Known ${presetId}`, variations: [{ bytes, fingerprint }] }));
  // The conversion happens before a preset is made, so a bad file is refused here.
  const derived = { ensure: async (file) => { log.converted ??= []; log.converted.push(file.name); if (failing.some((f) => file.name.includes(f))) throw new Error('This picture is damaged.'); return {}; } };
  const host = {
    library: { conversions, derived, variations: { all: () => entries } },
    async create(name, options) { const id = String(next++).padStart(3, '0'); log.created.push({ id, name, options }); return id; },
    async addFiles(id, picks, mode) {
      log.running += 1; log.peak = Math.max(log.peak, log.running);
      await tick(slow);
      log.running -= 1;
      const name = picks[0].file.name;
      if (failing.some((f) => name.includes(f))) return { added: 0, problems: [`“${name}” could not be added. This picture is damaged.`] };
      log.added.push({ id, name, mode });
      return { added: 1, problems: [] };
    },
    async delete(id) { log.deleted.push(id); return true; },
    notify(text, kind) { log.notices.push({ text, kind }); },
  };
  return { host, log };
}
const pick = (name, size = 10) => ({ file: new File([new Uint8Array(size).fill(name.length)], name) });
const finished = async (batch) => { while (batch.snapshot().running) await tick(2); await tick(2); };

await test('every file becomes a preset, in name order, one at a time, with the chosen category and mode', async () => {
  const { host, log } = fakeHost({ slow: 5 });
  const batch = new PictureBatch(host);
  batch.start([pick('b10.gif'), pick('b2.gif'), pick('a.gif'), pick('b1.gif')], { mode: 'copy', category: 'Animations' });
  await finished(batch);
  assert.deepEqual(log.created.map((c) => c.name), ['a', 'b1', 'b2', 'b10'], 'numeric-aware name order');
  assert.deepEqual(log.created.map((c) => c.id), ['017', '018', '019', '020'], 'each takes the next free number');
  assert.ok(log.created.every((c) => c.options.silent === true && c.options.category === 'Animations'));
  assert.equal(log.peak, 1, 'never two at once');
  assert.ok(log.added.every((a) => a.mode === 'copy'));
  assert.deepEqual(batch.snapshot().items.map((i) => i.status), ['done', 'done', 'done', 'done']);
  assert.match(log.notices.at(-1).text, /4 presets added/);
});

await test('a file already in the library is skipped and says where it is', async () => {
  const same = pick('copy.gif', 10);
  // Fingerprint is the library's (size + first and last MiB): the batch computes it the same way.
  const fp = await fingerprintBlob(same.file);
  const { host, log } = fakeHost({ known: [[10, fp, '004']] });
  const batch = new PictureBatch(host);
  batch.start([same, pick('fresh.gif', 11)], { mode: 'reference' });
  await finished(batch);
  const [a, b] = batch.snapshot().items;
  assert.equal(a.status, 'skipped'); assert.match(a.note, /SC-004/); assert.equal(a.presetId, '004');
  assert.equal(b.status, 'done');
  assert.equal(log.created.length, 1, 'no preset was made for the duplicate');
});

await test('a file that cannot be converted never takes a preset number, is reported by name, and the rest carry on', async () => {
  const { host, log } = fakeHost({ failing: ['broken'] });
  const batch = new PictureBatch(host);
  batch.start([pick('a.gif'), pick('broken.gif'), pick('c.gif')], { mode: 'copy' });
  await finished(batch);
  assert.deepEqual(batch.snapshot().items.map((i) => i.status), ['done', 'failed', 'done']);
  assert.match(batch.snapshot().items[1].note, /broken\.gif.*damaged/);
  assert.deepEqual(log.created.map((c) => c.id), ['017', '018'], 'no number was used up by the bad file, so there is no gap');
  assert.deepEqual(log.deleted, [], 'nothing had to be cleaned up');
  assert.deepEqual(log.converted, ['a.gif', 'broken.gif', 'c.gif'], 'each picture was converted before its preset was made');
  assert.match(log.notices.at(-1).text, /2 presets added, 1 could not be added/);
  assert.equal(log.notices.at(-1).kind, 'warn');
});

await test('a file of the wrong type is refused at once with the reason, and is never converted', async () => {
  const { host, log } = fakeHost();
  const batch = new PictureBatch(host);
  batch.start([pick('notes.txt'), pick('a.gif')], { mode: 'copy' });
  await finished(batch);
  assert.equal(batch.snapshot().items.find((i) => i.name === 'notes.txt').status, 'failed');
  assert.match(batch.snapshot().items.find((i) => i.name === 'notes.txt').note, /GIF, WebP, PNG, JPEG/);
  assert.equal(log.created.length, 1);
});

await test('cancel stops the file being worked on and leaves the others waiting-as-cancelled; retry puts them back', async () => {
  const { host, log } = fakeHost({ slow: 30 });
  const batch = new PictureBatch(host);
  batch.start([pick('a.gif'), pick('b.gif'), pick('c.gif')], { mode: 'copy' });
  await tick(10);
  batch.cancel();
  assert.equal(log.cancelAll, true, 'the converter is told to stop');
  await finished(batch);
  const statuses = batch.snapshot().items.map((i) => i.status);
  assert.equal(statuses[0], 'done', 'a file already past conversion finishes');
  assert.deepEqual(statuses.slice(1), ['cancelled', 'cancelled']);
  assert.equal(batch.retryUnfinished(), 2);
  await finished(batch);
  assert.deepEqual(batch.snapshot().items.map((i) => i.status), ['done', 'done', 'done']);
  assert.deepEqual(log.created.map((c) => c.name), ['a', 'b', 'c'], 'nothing was made twice');
});

await test('an import that cannot fit in browser storage is refused before anything is converted; one that nearly fits warns', async () => {
  const big = fakeHost();
  big.host.storage = async () => ({ usedBytes: 900, quotaBytes: 1000 });
  const refused = new PictureBatch(big.host);
  refused.start([pick('a.gif', 400), pick('b.gif', 400)], { mode: 'copy' });
  await finished(refused);
  assert.ok(refused.snapshot().items.every((i) => i.status === 'failed' && /Not enough browser storage/.test(i.note)));
  assert.equal(big.log.created.length, 0, 'nothing was made or converted');
  assert.ok(big.log.notices.some((n) => n.kind === 'error' && /Nothing was imported/.test(n.text)));

  const near = fakeHost();
  near.host.storage = async () => ({ usedBytes: 0, quotaBytes: 1000 });
  const warned = new PictureBatch(near.host);
  warned.start([pick('a.gif', 100), pick('b.gif', 100)], { mode: 'reference' }); // 2 x 100 x 1.5 = 300 of 1000: no warning
  await finished(warned);
  assert.ok(!near.log.notices.some((n) => n.kind === 'warn' && /use about/.test(n.text)));
  const tight = fakeHost();
  tight.host.storage = async () => ({ usedBytes: 0, quotaBytes: 1000 });
  const b2 = new PictureBatch(tight.host);
  b2.start([pick('a.gif', 200), pick('b.gif', 200)], { mode: 'reference' }); // 600 of 1000: warns, still imports
  await finished(b2);
  assert.ok(tight.log.notices.some((n) => n.kind === 'warn' && /use about/.test(n.text)));
  assert.equal(b2.snapshot().items.filter((i) => i.status === 'done').length, 2);

  const session = fakeHost();
  session.host.storage = async () => ({ usedBytes: 999, quotaBytes: 1000 });
  const s = new PictureBatch(session.host);
  s.start([pick('a.gif', 400)], { mode: 'session' });
  await finished(s);
  assert.equal(s.snapshot().items[0].status, 'done', 'session-only imports use memory, not disk, so the disk check does not apply');
});

await test('a bulk import is bounded, and a finished list can be cleared', async () => {
  const { host } = fakeHost();
  const batch = new PictureBatch(host);
  const many = Array.from({ length: MAX_BATCH + 5 }, (_, i) => pick(`f${String(i).padStart(4, '0')}.gif`, 4));
  const out = batch.start(many, { mode: 'session' });
  assert.deepEqual(out, { added: MAX_BATCH, refused: 5 });
  batch.cancel();
  await finished(batch);
  batch.clearFinished();
  assert.equal(batch.snapshot().items.length, 0);
});

console.log(`\n${passed} passed`);
