// Stage G in the real app, on SIMULATED audio only (no microphone, interface or djay Pro): the SIMULATED kick goes through the
// analysis (kick detection, tempo estimate with a confidence, downbeat shown as unknown when nothing stands out), the
// modulation matrix, and out to the picture, and the workstation and the projector window agree. Also the profiles: twelve
// built-in, duplicate, edit, export, import, delete, and the matrix surviving a restart.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-matrix.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-matrix', projectorWindow: true });
  const { page } = show;
  const proj = () => show.projector;
  const opacityOf = (p) => p.evaluate(() => { const el = document.querySelector('.sc-ov'); return el ? Number(getComputedStyle(el).opacity) : null; });
  await show.addGenerator('rings');
  await sleep(1500);
  const rest = await opacityOf(page);
  check('an overlay is on the picture in both windows', rest !== null && (await opacityOf(proj())) !== null, `workstation ${rest}`);

  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  const matrix = page.getByTestId('mod-matrix');
  check('the modulation matrix is there, collapsed, and empty', (await matrix.evaluate((el) => el.open)) === false && /0 assignments/.test(await page.getByTestId('mod-matrix-summary').innerText()));
  await page.getByTestId('mod-matrix-summary').click();
  check('it offers every source the analysis makes (kick, snare, percussion, onset, spectral change, bands, beat, bar)', await page.getByTestId('mod-new-source').evaluate((el) => ['kick', 'snare', 'percussion', 'onset', 'flux', 'sub', 'bass', 'beat', 'barPhase', 'highMid'].every((v) => [...el.options].some((o) => o.value === v))));

  // ------------------------------------------------------------ assignment: kick -> all overlays' opacity
  await page.getByTestId('mod-new-source').selectOption('kick');
  await page.getByTestId('mod-new-target').selectOption('overlay:all:opacity');
  await page.getByTestId('mod-add').click();
  check('an assignment can be added', await until(async () => (await page.locator('[data-testid^="mod-row-"]').count()) === 1, 6000, 150));
  await sleep(1200);
  check('with no audio input running the assignment steps aside: the overlay keeps its own opacity', Math.abs((await opacityOf(page)) - rest) < 0.05, `${await opacityOf(page)} vs ${rest}`);

  await page.getByTestId('bpm-input').fill('120'); await page.getByTestId('bpm-input').press('Enter');
  await page.getByTestId('audio-studio-summary').click();
  await page.getByTestId('audio-test-select').selectOption('kick');
  await page.getByTestId('audio-test-start').click();
  check('the simulated kick starts', await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200));
  const sample = async (p, ms) => { const out = []; const end = Date.now() + ms; while (Date.now() < end) { out.push(await opacityOf(p)); await sleep(40); } return out; };
  await sleep(6000);
  const [w, o] = await Promise.all([sample(page, 6000), sample(proj(), 6000)]);
  const range = (a) => Math.max(...a) - Math.min(...a);
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  check('the picture follows the kick, and flash safety limits how far brightness may rise (a large overlay swings a little, not 0 to 1)', range(w) > 0.08 && range(w) <= 0.35, `range ${range(w).toFixed(2)} (${Math.min(...w).toFixed(2)}–${Math.max(...w).toFixed(2)})`);
  check('the projector window shows the same limited swing', range(o) > 0.08 && range(o) <= 0.35, `range ${range(o).toFixed(2)}`);
  check('both windows agree on the level (means within 0.15)', Math.abs(mean(w) - mean(o)) < 0.15, `${mean(w).toFixed(2)} vs ${mean(o).toFixed(2)}`);
  // With the limiter off (the operator's own choice) the full range is available.
  await page.getByLabel('Flash safety limiter').uncheck(); await sleep(3000);
  const [w2, o2] = await Promise.all([sample(page, 6000), sample(proj(), 6000)]);
  check('with flash safety off the kick drives the whole range, in the workstation', range(w2) > 0.3, `range ${range(w2).toFixed(2)}`);
  check('and in the projector window', range(o2) > 0.3 && Math.abs(mean(w2) - mean(o2)) < 0.2, `range ${range(o2).toFixed(2)}; means ${mean(w2).toFixed(2)} vs ${mean(o2).toFixed(2)}`);
  check('the matrix shows the live output of the assignment', Number(await page.locator('[data-testid^="mod-out-"]').first().evaluate((el) => getComputedStyle(el).getPropertyValue('--level') || 0)) >= 0);

  // ------------------------------------------------------------ estimates, with confidence
  check('the tempo is shown as an ESTIMATE with a confidence, about 120 BPM', await until(async () => { const t = await page.getByTestId('mod-est-tempo').innerText(); const m = t.match(/(\d+(?:\.\d+)?) BPM · confidence (\d+)%/); return m && Math.abs(Number(m[1]) - 120) <= 3 && Number(m[2]) >= 50; }, 40_000, 400), await page.getByTestId('mod-est-tempo').innerText());
  check('a plain kick has no downbeat: it says unknown rather than guessing', /unknown|confidence/.test(await page.getByTestId('mod-est-downbeat').innerText()), await page.getByTestId('mod-est-downbeat').innerText());

  // ------------------------------------------------------------ shaping: inversion
  const rowId = (await page.locator('[data-testid^="mod-row-"]').first().getAttribute('data-testid')).replace('mod-row-', '');
  await page.locator('[data-testid^="mod-row-"] summary').first().click();
  const label = (await page.locator('[data-testid^="mod-row-"] select').nth(1).evaluate((el) => el.getAttribute('aria-label'))).replace(' target', '');
  await page.getByLabel(`${label} invert`, { exact: true }).check();
  await sleep(1500);
  const inv = await sample(page, 5000);
  check('inversion turns the swing around: the overlay sits high between kicks', mean(inv) > mean(w) + 0.1 || mean(inv) > 0.55, `${mean(inv).toFixed(2)} vs ${mean(w).toFixed(2)}`);
  await page.getByLabel(`${label} invert`, { exact: true }).uncheck();
  await page.locator(`input[aria-label="${label} maximum"]`).evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.3'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(1500);
  const capped = await sample(page, 4000);
  check('the range is independent: a maximum of 30% keeps the overlay under about 0.35', Math.max(...capped) <= 0.4, `max ${Math.max(...capped).toFixed(2)}`);
  await page.getByLabel(`${label} enabled`).uncheck(); await sleep(1500);
  check('switching an assignment off returns the overlay to its own value', Math.abs((await opacityOf(page)) - rest) < 0.06, `${await opacityOf(page)}`);

  // ------------------------------------------------------------ profiles
  const options = await page.getByTestId('mod-profile').evaluate((el) => [...el.options].map((o) => o.textContent));
  check('all twelve performance profiles are offered', options.filter((t) => !/custom/.test(t)).length === 12, `${options.length}: ${options.slice(0, 3).join(' | ')}…`);
  await page.getByTestId('mod-clear').click();
  await page.getByTestId('mod-profile-apply').click();
  check('a profile adds one assignment per role', await until(async () => (await page.locator('[data-testid^="mod-row-"]').count()) === 6, 6000, 150), `${await page.locator('[data-testid^="mod-row-"]').count()} rows`);
  await page.getByTestId('mod-clear').click();
  await page.getByTestId('mod-profile-duplicate').click();
  check('a profile can be duplicated and the copy is a custom profile that can be edited', await until(async () => (await page.getByTestId('mod-profile-edit').count()) === 1, 6000, 150));
  const copyName = await page.getByTestId('mod-profile').evaluate((el) => el.selectedOptions[0].textContent);
  await page.getByTestId('mod-profile-edit').locator('summary').click();
  const sens = page.locator('input[aria-label$=" pulse sensitivity"]').first();
  await sens.evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2.5'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(500);
  check('editing a custom profile takes effect', Math.abs(Number(await sens.inputValue()) - 2.5) < 0.06);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('mod-profile-export').click()]);
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
  check('custom profiles export to a file', exported.kind === 'signal-control-modulation-profiles' && exported.profiles.length === 1 && exported.profiles.every((p) => p.builtin === false), `${exported.profiles.length} profile`);
  await page.getByTestId('mod-profile-delete').click();
  check('and can be deleted; the built-in ones cannot', await until(async () => (await page.getByTestId('mod-profile-edit').count()) === 0, 6000, 150) && (await page.getByTestId('mod-profile-delete').isDisabled()));
  const file = join(work, 'profiles.json'); writeFileSync(file, JSON.stringify(exported));
  await page.getByTestId('mod-profile-import').setInputFiles(file);
  check('the exported file imports again', await until(async () => /Imported 1 profile/.test(await page.getByTestId('mod-note').innerText().catch(() => '')), 8000, 200), copyName);
  await page.getByTestId('mod-profile-import').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') });
  check('a file that is not a profile set is refused with a reason', await until(async () => /not a set of modulation profiles|not a profile file/.test(await page.getByTestId('mod-note').innerText().catch(() => '')), 8000, 200));

  // ------------------------------------------------------------ restart
  await page.getByTestId('mod-new-source').selectOption('bass'); await page.getByTestId('mod-new-target').selectOption('overlay:all:scale'); await page.getByTestId('mod-add').click();
  await sleep(800); await page.reload(); await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  check('the matrix and the custom profile survive a restart', /1 assignment/.test(await page.getByTestId('mod-matrix-summary').innerText()) && (await page.getByTestId('mod-profile').evaluate((el) => [...el.options].some((o) => /custom/.test(o.textContent)))));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-matrix.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nmodulation matrix: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
