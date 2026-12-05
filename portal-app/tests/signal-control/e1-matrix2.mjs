// The modulation matrix beyond overlays, with no audio needed (the bar position is a timing source): the cinematic's playback
// speed follows an assignment in BOTH windows, within 0.5× to 1.5×; effect targets are offered for the rack; switching it off
// returns the cinematic to its own speed. SIMULATED/timing only; no audio hardware is involved.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-matrix2.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 480_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-matrix2', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const rateOf = (win) => win.evaluate(() => { const v = [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && x.videoWidth > 0).sort((p, q) => q.videoWidth - p.videoWidth)[0]; return v ? v.playbackRate : null; });
  const sample = async (win, ms) => { const out = []; const end = Date.now() + ms; while (Date.now() < end) { const r = await rateOf(win); if (r !== null) out.push(r); await sleep(120); } return out; };
  const range = (a) => Math.max(...a) - Math.min(...a);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  check('the cinematic plays at its own speed to begin with', Math.abs((await rateOf(page)) - 1) < 0.03 && Math.abs((await rateOf(projector)) - 1) < 0.03);

  await page.getByTestId('bpm-input').fill('60'); await page.getByTestId('bpm-input').press('Enter'); // one bar = 4 s
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  await page.getByTestId('mod-matrix-summary').click();
  const targets = await page.getByTestId('mod-new-target').evaluate((el) => [...el.options].map((o) => o.value));
  check('the targets include the cinematic speed and effects (all effects, and each effect in the chain)', targets.includes('global:cinematic:speed') && targets.includes('fx:all:intensity') && targets.includes('fx:all:mix') && targets.some((t) => /^fx:(?!all)[a-z0-9.-]+:intensity$/.test(t)), `${targets.filter((t) => t.startsWith('fx:')).length} fx targets`);
  await page.getByTestId('mod-new-source').selectOption('barPhase');
  await page.getByTestId('mod-new-target').selectOption('global:cinematic:speed');
  await page.getByTestId('mod-add').click();
  await sleep(1500);
  const [w, p] = await Promise.all([sample(page, 8000), sample(projector, 8000)]);
  check('the cinematic speed follows the bar in the workstation (a swing of at least 0.4×, inside 0.5× to 1.5×)', range(w) >= 0.4 && Math.min(...w) >= 0.45 && Math.max(...w) <= 1.55, `${Math.min(...w).toFixed(2)}–${Math.max(...w).toFixed(2)}×`);
  check('and in the projector window', range(p) >= 0.3 && Math.min(...p) >= 0.45 && Math.max(...p) <= 1.55, `${Math.min(...p).toFixed(2)}–${Math.max(...p).toFixed(2)}×`);
  check('the average stays near normal speed', Math.abs(mean(w) - 1) < 0.2, mean(w).toFixed(2));

  await page.locator('[data-testid^="mod-row-"] input[type="checkbox"]').first().uncheck();
  await sleep(2500);
  check('switching the assignment off returns the cinematic to its own speed in both windows', Math.abs((await rateOf(page)) - 1) < 0.03 && Math.abs((await rateOf(projector)) - 1) < 0.03, `${await rateOf(page)} / ${await rateOf(projector)}`);

  await page.getByTestId('mod-new-source').selectOption('barPhase');
  await page.getByTestId('mod-new-target').selectOption('fx:all:mix');
  await page.getByTestId('mod-add').click();
  await sleep(3000);
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('an effect assignment runs in both windows without errors', errors.length === 0 && (await projector.evaluate(() => true)), errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-matrix2.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nmatrix beyond overlays: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
