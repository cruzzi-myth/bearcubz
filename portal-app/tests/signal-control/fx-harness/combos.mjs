// What realistic stacks cost at 1920×1080 over real footage: several effects together, each as its own pass, with every
// control at its starting value. Reported against a 30 fps and a 60 fps frame. The renderer's performance budget is what
// reacts on a slower machine; this says how much room THIS machine has.
//   node tests/signal-control/fx-harness/combos.mjs <work dir> <footage>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openHarness } from './open.mjs';

const [work, footage] = process.argv.slice(2);
if (!work || !footage) throw new Error('usage: combos.mjs <work dir> <footage>');
mkdirSync(work, { recursive: true });
const FX = resolve(import.meta.dirname, '../../../src/features/signal-control/fx');
const harness = await openHarness({ fxDir: FX, outDir: resolve(work, 'harness-build'), videos: [resolve(footage)] });
const run = (fn, arg) => harness.page.evaluate(fn, arg);
const STACKS = {
  'club look (5)': ['hue', 'bloom', 'grain', 'vignette', 'lq-refraction'],
  'liquid set (4)': ['lq-flow', 'lq-feedback', 'lq-viscous', 'vignette'],
  'corruption set (4)': ['cr-datamosh', 'cr-glitchfb', 'cr-chromatic', 'scanlines'],
  'atmosphere pair + bloom (3)': ['at-neotokyo', 'at-prism', 'bloom'],
  'dark fantasy + mist (4)': ['at-darkfantasy', 'lq-viscous', 'grain', 'vignette'],
  'mythraxian + glow (3)': ['at-mythraxian', 'bloom', 'vignette'],
  'eight heavy effects': ['lq-flow', 'lq-feedback', 'at-possession', 'at-darkfantasy', 'cr-fragment', 'at-mythraxian', 'bloom', 'feedback'],
  'all twelve Atmosphere filters at once': ['at-liquid', 'at-chrome', 'at-acid', 'at-underwater', 'at-overloaded', 'at-possession', 'at-neotokyo', 'at-darkfantasy', 'at-thermal', 'at-prism', 'at-blackhole', 'at-mythraxian'],
};
const out = {};
try {
  await run(() => window.fxHarness.fresh());
  await run(() => window.fxHarness.seek(0, 8));
  out.none = await run(() => window.fxHarness.time([]));
  for (const [name, ids] of Object.entries(STACKS)) {
    const t = await run((list) => window.fxHarness.time(list.map((id) => ({ id }))), ids);
    out[name] = { ...t, within30fps: t.medianMs < 33.3, halfFrame60: t.medianMs < 8.3, p95Within60fps: t.p95Ms < 16.7 };
    console.log(`${name.padEnd(40)} median ${String(t.medianMs).padStart(5)} ms · p95 ${String(t.p95Ms).padStart(5)} ms · 30 fps ${t.medianMs < 33.3 ? 'fits' : 'MISSES'} · 60 fps ${t.p95Ms < 16.7 ? 'fits' : 'misses'}`);
  }
  console.log('a frame with no effects:', JSON.stringify(out.none), '· page errors:', harness.errors.length);
} finally {
  await harness.close();
  writeFileSync(join(work, 'combos.json'), JSON.stringify(out, null, 1));
}
