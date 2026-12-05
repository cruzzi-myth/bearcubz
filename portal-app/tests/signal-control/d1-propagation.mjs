// Does a change in the workstation reach the projector, and how fast? Overlay and effect: switched off and on, and removed,
// repeatedly, with the time each window takes to follow measured in milliseconds. Run once on a quiet Mac and once under
// deliberate CPU load (SC_LOAD=4) to see whether a slow reaction, rather than a missing one, is what a flaky check saw.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE [SC_LOAD=<processes>] [SC_ROUNDS=8]
//   node --env-file=<.env.integration> tests/signal-control/d1-propagation.mjs
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const ROUNDS = Number(process.env.SC_ROUNDS ?? 8);
const LOAD = Number(process.env.SC_LOAD ?? 0);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const stats = (list) => { const s = [...list].sort((a, b) => a - b); return list.length ? { n: list.length, median: s[Math.floor(s.length / 2)], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1) } : null; };

const stressors = Array.from({ length: LOAD }, () => spawn('node', ['-e', 'for(;;){}'], { stdio: 'ignore' }));
const { ids, cleanup } = await identities(work);
let show = null;
const measured = {};
try {
  show = await openShow({ ids, name: 'propagation', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2500);

  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const overlays = (p) => p.evaluate(() => document.querySelectorAll('[data-overlay]').length);
  /** Runs `act`, then watches both windows until `want` is true of each, returning how long each took (null: never within the limit). */
  async function follow(label, act, read, want, limitMs = 6000) {
    const start = Date.now();
    await act();
    const seen = { workstation: null, projector: null };
    while (Date.now() - start < limitMs && (seen.workstation === null || seen.projector === null)) {
      if (seen.workstation === null && want(await read(page))) seen.workstation = Date.now() - start;
      if (seen.projector === null && want(await read(projector))) seen.projector = Date.now() - start;
      await sleep(12);
    }
    (measured[label] ??= { workstation: [], projector: [], missed: 0 });
    for (const side of ['workstation', 'projector']) { if (seen[side] === null) measured[label].missed += 1; else measured[label][side].push(seen[side]); }
    return seen;
  }

  // ---------------------------------------------------------------- an overlay: hidden, shown, removed
  await show.studio('assets');
  const png = await page.evaluate(async () => { const c = new OffscreenCanvas(400, 400); const g = c.getContext('2d'); g.fillStyle = '#ffdd00'; g.beginPath(); g.arc(200, 200, 120, 0, 7); g.fill(); const b = await c.convertToBlob({ type: 'image/png' }); return Array.from(new Uint8Array(await b.arrayBuffer())); });
  await page.getByTestId('overlay-lib-import').setInputFiles({ name: 'disc.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 1, 30_000, 300);
  await show.place('disc');
  await show.nav('Performance');
  const reached = await follow('overlay appears', async () => undefined, overlays, (n) => n >= 1, 8000);
  check('an overlay placed on the picture appears in both windows', reached.workstation !== null && reached.projector !== null, JSON.stringify(reached));
  await show.studio('stack');
  for (let n = 0; n < ROUNDS; n += 1) {
    const toggle = () => page.getByLabel('disc visible').click();
    await follow('overlay hidden', toggle, overlays, (c) => c === 0);
    await follow('overlay shown', toggle, overlays, (c) => c >= 1);
  }
  await follow('overlay removed', () => page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li').first().locator('.sc-fx__head button[aria-label$=" remove"]').click(), overlays, (c) => c === 0);

  // ---------------------------------------------------------------- an effect: switched off and on, copied, removed
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  const hue = page.getByTestId('fx-hue').getByLabel('Enable Hue shift');
  await hue.setChecked(false);
  await sleep(800);
  for (let n = 0; n < ROUNDS; n += 1) {
    await follow('effect switched on', () => hue.setChecked(true), passes, (c) => c >= 1);
    await follow('effect switched off', () => hue.setChecked(false), passes, (c) => c === 0);
  }
  const addable = await page.getByTestId('fx-add').locator('option').count();
  if (addable > 1) {
    for (let n = 0; n < Math.min(ROUNDS, 4); n += 1) {
      await follow('added effect draws', () => page.getByTestId('fx-add').selectOption('lq-flow'), passes, (c) => c >= 1);
      await follow('added effect removed', () => page.getByRole('button', { name: 'Remove Flowing displacement from the chain' }).click(), passes, (c) => c === 0);
    }
  }
  await follow('emergency bypass', () => page.getByTestId('fx-bypass').click(), passes, (c) => c === 0);
  await page.getByTestId('fx-bypass').click();

  // ---------------------------------------------------------------- report
  const summary = {};
  for (const [label, m] of Object.entries(measured)) {
    summary[label] = { workstation: stats(m.workstation), projector: stats(m.projector), missed: m.missed };
    console.log(`${label.padEnd(24)} workstation ${JSON.stringify(summary[label].workstation)} · projector ${JSON.stringify(summary[label].projector)} · not followed within the limit: ${m.missed}`);
  }
  const worst = Math.max(...Object.values(measured).flatMap((m) => [...m.workstation, ...m.projector]));
  const missed = Object.values(measured).reduce((n, m) => n + m.missed, 0);
  check('every change reached both windows', missed === 0, `${missed} missed`);
  check(`the slowest window followed within ${LOAD ? 3000 : 1500} ms`, worst <= (LOAD ? 3000 : 1500), `${worst} ms`);
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, `d1-propagation${LOAD ? `-load${LOAD}` : ''}.json`), JSON.stringify({ load: LOAD, rounds: ROUNDS, summary, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  for (const s of stressors) s.kill();
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\npropagation: ${results.length - failed.length}/${results.length} passed${LOAD ? ` under load (${LOAD} busy processes)` : ''}`);
process.exit(failed.length ? 1 : 0);
