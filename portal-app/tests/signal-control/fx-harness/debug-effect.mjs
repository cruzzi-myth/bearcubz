// One effect, played over footage: what does it do, frame by frame, and does the renderer report a problem?
//   node tests/signal-control/fx-harness/debug-effect.mjs <work> <test card> <footage> <effect id> [values json]
import { resolve } from 'node:path';
import { openHarness, difference } from './open.mjs';

const [work, card, footage, id, valuesJson] = process.argv.slice(2);
const FX = resolve(import.meta.dirname, '../../../src/features/signal-control/fx');
const h = await openHarness({ fxDir: FX, outDir: resolve(work, 'harness-build'), videos: [resolve(card), resolve(footage)] });
const run = (fn, arg) => h.page.evaluate(fn, arg);
const values = valuesJson ? JSON.parse(valuesJson) : {};
await run(() => window.fxHarness.fresh());
for (const source of [1]) {
  await run(({ source }) => window.fxHarness.seek(source, 8), { source });
  const plain = (await run(({ source }) => { window.fxHarness.render([], {}, source); return window.fxHarness.grid(); }, { source }));
  const times = Array.from({ length: 24 }, (_, n) => 8 + n / 30);
  const cleanGrids = [];
  for (const time of times) {
    await run(({ source, time }) => window.fxHarness.seek(source, time), { source, time });
    cleanGrids.push(await run(({ source }) => { window.fxHarness.render([], { keepState: true }, source); return window.fxHarness.grid(); }, { source }));
  }
  for (let n = 0; n < times.length; n += 1) {
    await run(({ source, time }) => window.fxHarness.seek(source, time), { source, time: times[n] });
    const r = await run(({ id, values, n, source }) => { const out = window.fxHarness.render([{ id, values }], { keepState: n > 0, phaseStep: 1 / 30 }, source); return { drawn: out.drawn, passes: out.passesRun, failed: out.failed, grid: window.fxHarness.grid() }; }, { id, values, n, source });
    const moved = n > 0 ? difference(cleanGrids[n], cleanGrids[n - 1]) : { mean: 0 };
    console.log(`frame ${n}: drawn ${r.drawn} passes ${r.passes} failed ${JSON.stringify(r.failed)} effect vs clean ${JSON.stringify(difference(r.grid, cleanGrids[n]))} source moved ${JSON.stringify(moved)}`);
  }
  void plain;
}
console.log('page errors', JSON.stringify(h.errors.slice(0, 3)));
await h.close();
void difference;
process.exit(0);
