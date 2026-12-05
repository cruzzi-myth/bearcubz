// Pixel references for the effects: what each draws from a fixed picture.
//   node tests/signal-control/fx-harness/references.mjs record <fx dir> <work dir> <references.json> <test card video>
//   node tests/signal-control/fx-harness/references.mjs compare <fx dir> <work dir> <references.json> <test card video>
// References are recorded from the accepted Stage C source and compared against the working source. They are tied to
// this Mac's GPU and Chrome: on other hardware, record again from the accepted source first.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { openHarness, difference } from './open.mjs';

const [mode, fxDir, work, file, card] = process.argv.slice(2);
if (!['record', 'compare'].includes(mode) || !card) throw new Error('usage: references.mjs record|compare <fx dir> <work dir> <references.json> <test card video>');
mkdirSync(work, { recursive: true });
const CORE = ['ripple', 'displace', 'wave', 'kaleidoscope', 'mirror', 'zoom', 'pixelate', 'rgbsplit', 'glitch', 'hue', 'saturation', 'freqcolor', 'duotone', 'feedback', 'bloom', 'particles', 'scanlines', 'grain', 'vignette', 'exposure', 'strobe'];
/** A case is a chain plus how many frames to draw. History effects need several. */
const CASES = [
  ...CORE.map((id) => ({ name: id, chain: [{ id }], frames: id === 'feedback' ? 8 : 1 })),
  ...CORE.map((id) => ({ name: `${id} half`, chain: [{ id, intensity: 0.5, mix: 0.6 }], frames: id === 'feedback' ? 8 : 1 })),
  { name: 'chain of four', chain: [{ id: 'ripple' }, { id: 'rgbsplit' }, { id: 'bloom' }, { id: 'scanlines' }], frames: 1 },
  { name: 'guarded exposure', chain: [{ id: 'exposure' }], frames: 6, guard: true },
  { name: 'plain', chain: [], frames: 1 },
];

const harness = await openHarness({ fxDir: resolve(fxDir), outDir: resolve(work, 'harness-build'), videos: [resolve(card)] });
const drawn = {};
let failedToDraw = 0;
try {
  await harness.page.evaluate(() => window.fxHarness.seek(0, 0.5));
  for (const c of CASES) {
    const out = await harness.page.evaluate(({ chain, frames, guard }) => {
      const result = window.fxHarness.render(chain, { frames, guard });
      return { drawn: result.drawn, passes: result.passesRun, failed: result.failed, grid: window.fxHarness.grid() };
    }, c);
    if (!out.drawn || Object.keys(out.failed).length || out.passes !== c.chain.length) { failedToDraw += 1; console.log('FAIL did not draw as asked:', c.name, JSON.stringify({ drawn: out.drawn, passes: out.passes, failed: out.failed })); }
    drawn[c.name] = out.grid;
  }
  const gpu = await harness.page.evaluate(() => window.fxHarness.gpu());
  if (mode === 'record') {
    // Recorded twice, so that a reference that does not repeat is noticed now.
    let unstable = 0;
    for (const c of CASES) {
      const again = await harness.page.evaluate(({ chain, frames, guard }) => { window.fxHarness.render(chain, { frames, guard }); return window.fxHarness.grid(); }, c);
      const d = difference(drawn[c.name], again);
      if (d.mean > 0.3 || d.worst > 3) { unstable += 1; console.log('FAIL does not repeat:', c.name, JSON.stringify(d)); }
    }
    writeFileSync(file, JSON.stringify({ gpu, cases: drawn }));
    console.log(`recorded ${CASES.length} references on ${gpu.renderer} · parallel compile ${gpu.parallelCompile} · timer queries ${gpu.timerQuery} · float targets ${gpu.floatTargets}`);
    console.log(`${CASES.length - unstable - failedToDraw} references repeat, ${unstable} do not, ${failedToDraw} did not draw`);
    // A reference must show the effect doing something, or the comparison would prove nothing.
    const flat = CORE.filter((id) => difference(drawn[id], drawn.plain).mean < 0.2);
    console.log(`effects whose reference is the plain picture: ${flat.length ? flat.join(', ') : 'none'}`);
    if (unstable || failedToDraw) process.exitCode = 1;
  } else {
    const reference = JSON.parse(readFileSync(file, 'utf8'));
    let passed = 0; let failed = 0; let largest = { mean: 0, worst: 0 };
    for (const c of CASES) {
      const d = difference(drawn[c.name], reference.cases[c.name]);
      if (d.mean > largest.mean) largest = { ...d, name: c.name };
      if (d.mean <= 0.3 && d.worst <= 3) passed += 1; else { failed += 1; console.log('FAIL differs from the Stage C reference:', c.name, JSON.stringify(d)); }
    }
    console.log(`pixel references: ${passed} match, ${failed} differ, ${failedToDraw} did not draw · largest difference ${JSON.stringify(largest)}`);
    if (failed || failedToDraw) process.exitCode = 1;
  }
  if (harness.errors.length) { console.log('page errors:', harness.errors.slice(0, 3)); process.exitCode = 1; }
} finally {
  await harness.close();
}
