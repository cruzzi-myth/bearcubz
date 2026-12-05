// One file through the converter with the progress watched from outside, to see where a slow or stuck one stops.
//   node tests/signal-control/gif-debug.mjs <work dir> <file>
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, file] = process.argv.slice(2);
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
const size = await give('f', file);
console.log(`file ${Math.round(size / 1024)} KB`);
const started = Date.now();
const done = page.evaluate(() => window.gifHarness.convert('f')).then((r) => ({ r }));
let last = -1;
for (;;) {
  const winner = await Promise.race([done, new Promise((r) => setTimeout(() => r(null), 1000))]);
  if (winner) { console.log(`finished in ${Date.now() - started} ms:`, JSON.stringify(winner.r).slice(0, 600)); break; }
  const p = await page.evaluate(() => window.__progress);
  if (p !== last) { console.log(`  ${((Date.now() - started) / 1000).toFixed(1)} s  progress ${(p * 100).toFixed(1)}%`); last = p; }
  if (Date.now() - started > 90_000) { console.log('GIVING UP after 90 s at', last); break; }
}
// The converted file itself, kept for outside tools (ffprobe, ffmpeg) to judge.
const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(window.__url_f)).arrayBuffer())));
(await import('node:fs')).writeFileSync(resolve(work, 'debug-out.webm'), Buffer.from(bytes));
console.log(`wrote ${resolve(work, 'debug-out.webm')} (${bytes.length} bytes)`);
const compare = page.evaluate(() => window.gifHarness.fidelity('f')).then((r) => ({ r }), (e) => ({ r: { error: String(e) } }));
const watch = await Promise.race([compare, new Promise((r) => setTimeout(() => r(null), 60_000))]);
console.log(watch ? `comparison: ${JSON.stringify(watch.r).slice(0, 700)}` : 'COMPARISON DID NOT FINISH IN 60 s');
console.log('page errors:', JSON.stringify(harness.errors.slice(0, 3)));
await harness.close();
process.exit(0);
