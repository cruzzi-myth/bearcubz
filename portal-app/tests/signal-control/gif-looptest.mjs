// Does the converted video play, looping, the way the show plays it? Several fresh players per encoding, a few seconds each.
//   node tests/signal-control/gif-looptest.mjs <work dir> <seconds> <file> [<file> …]
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, seconds, ...files] = process.argv.slice(2);
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
const ENCODINGS = [['default (key frame every 60)', undefined], ['key frame every frame', { keyInterval: 1 }], ['key frame every 10', { keyInterval: 10 }]];
let n = 0;
for (const file of files) {
  const label = `f${n += 1}`;
  console.log(`\n== ${file.split('/').pop()} (${Math.round((await give(label, file)) / 1024)} KB)`);
  for (const [name, tuning] of ENCODINGS) {
    const out = await page.evaluate(([l, t]) => window.gifHarness.convert(l, t ? { tuning: t } : {}), [label, tuning ?? null]);
    if (out.error) { console.log(`  ${name}: conversion failed ${out.error.message}`); continue; }
    const trials = [];
    for (let i = 0; i < 5; i += 1) trials.push(await page.evaluate(([l, s]) => window.gifHarness.loopTest(l, s), [label, Number(seconds)]));
    const bad = trials.filter((t) => !t.ok);
    console.log(`  ${name.padEnd(30)} ${Math.round(out.outputBytes / 1024)} KB · ${trials.length - bad.length}/${trials.length} played ${seconds} s looping without an error · dropped frames ${trials.map((t) => t.dropped).join('/')} · loops ${trials.map((t) => t.loops).join('/')}${bad.length ? ` · FIRST ERROR: ${bad[0].error}` : ''}`);
  }
  await page.evaluate((l) => window.gifHarness.release(l), label);
}
console.log('\npage errors:', JSON.stringify(harness.errors.slice(0, 3)));
await harness.close();
process.exit(0);
