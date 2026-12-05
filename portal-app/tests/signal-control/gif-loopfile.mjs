// Loop-plays video files as they are (no conversion), several fresh players each: does Chrome loop THIS file cleanly?
//   node tests/signal-control/gif-loopfile.mjs <work dir> <seconds> <video file> [<video file> …]
import { resolve } from 'node:path';
import { openGifHarness } from './gif-harness/open.mjs';

const [work, seconds, ...files] = process.argv.slice(2);
const harness = await openGifHarness({ outDir: resolve(work, 'harness-build') });
const { page, give } = harness;
let n = 0;
for (const file of files) {
  const label = `v${n += 1}`;
  const bytes = await give(label, file);
  await page.evaluate((l) => window.gifHarness.adopt(l), label);
  const trials = [];
  for (let i = 0; i < 5; i += 1) trials.push(await page.evaluate(([l, s]) => window.gifHarness.loopTest(l, s), [label, Number(seconds)]));
  const bad = trials.filter((t) => !t.ok);
  console.log(`${file.split('/').pop().padEnd(34)} ${Math.round(bytes / 1024)} KB · ${trials.length - bad.length}/${trials.length} looped for ${seconds} s cleanly · loops ${trials.map((t) => t.loops).join('/')}${bad.length ? ` · ${bad[0].error}` : ''}`);
  await page.evaluate((l) => window.gifHarness.release(l), label);
}
await harness.close();
process.exit(0);
