// For one file and one encoder setting: which frame times can a fresh player seek to, and where does decoding fail? The
// converted file is written out for ffmpeg to inspect.
//   node tests/signal-control/gif-seekscan.mjs <work dir> <file> ['{"keyInterval":1}']
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, file, tuningJson] = process.argv.slice(2);
const tuning = tuningJson ? JSON.parse(tuningJson) : undefined;
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
console.log(`${file.split('/').pop()} ${Math.round((await give('f', file)) / 1024)} KB, tuning ${JSON.stringify(tuning ?? 'default')}`);
const out = await page.evaluate(([t]) => window.gifHarness.convert('f', t ? { tuning: t } : {}), [tuning ?? null]);
if (out.error) { console.log('conversion failed', out.error); process.exit(1); }
console.log(`${out.codedWidth}×${out.codedHeight}, ${out.frames} frames, loop ${out.loopSec}s ×${out.repeats}, ${Math.round(out.outputBytes / 1024)} KB, codec ${out.codec}`);
const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(window.__url_f)).arrayBuffer())));
writeFileSync(resolve(work, 'seekscan-out.webm'), Buffer.from(bytes));
const step = Math.max(1, Math.floor(out.frames / 24));
const times = Array.from({ length: Math.min(out.frames, 24) }, (_, i) => ((i * step + 0.5) * (out.loopSec / out.frames)));
for (const [label, reuse, pause] of [['a fresh player each time, back to back', false, 0], ['the same again (repeatable?)', false, 0], ['a fresh player each time, 400 ms apart', false, 400], ['one player reused for every seek', true, 0]]) {
  const scan = await page.evaluate(([n, t, r, p]) => window.gifHarness.seekScan(n, t, r, p), ['f', times, reuse, pause]);
  console.log(`${label}: ${scan.filter((s) => !s.ok).length} of ${scan.length} failed — ${scan.map((s) => `${s.t}${s.ok ? '' : '✗'}`).join(' ')}`);
}
await harness.close();
process.exit(0);
