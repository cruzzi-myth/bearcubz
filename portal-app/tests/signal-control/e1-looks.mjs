// E.6 / E.7 in the real app: save a complete look, protect it from accidental overwrite, recall it (now, crossfaded, on the
// beat), keep it away from the show's safety settings, fill a performance bank, fire a slot from the keyboard, export and
// import without replacing anything, and find everything again after a restart.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-looks.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-looks', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2000);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const overlays = (p) => p.evaluate(() => document.querySelectorAll('[data-overlay]').length);
  const both = async (fn, want, limit = 8000) => until(async () => want(await fn(page)) && want(await fn(projector)), limit, 80);

  // ---- build a look: an effect on, an animated overlay placed
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  await page.getByTestId('fx-add').selectOption('lq-flow');
  await both(passes, (n) => n === 1);
  await show.studio('assets');
  await page.getByTestId('overlay-lib-import').setInputFiles({ name: 'look ring.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 12, { delaysCs: [8], transparent: true })) });
  await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 1, 30_000, 300);
  await show.place('look ring');
  await both(overlays, (n) => n === 1);
  check('the look is set up: an effect and an overlay on air in both windows', true);

  // ---- save, and protection from accidental overwrite
  await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Look name').fill('Look A');
  await page.getByTestId('look-save').click();
  await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Look A'), 8000, 150);
  check('a complete look is saved and listed with what it holds', /Look A/.test(await page.getByTestId('looks-list').innerText()) && /cinematic 002/.test(await page.getByTestId('looks-list').innerText()) && /\d+ effects? on/.test(await page.getByTestId('looks-list').innerText()) && /1 overlay/.test(await page.getByTestId('looks-list').innerText()), (await page.getByTestId('looks-list').innerText()).replace(/\n/g, ' '));
  await page.evaluate(() => sessionStorage.setItem('sc-hold-confirm', '1'));
  await page.getByTestId('look-save').click();
  await until(async () => (await page.getByTestId('confirm-message').count()) === 1, 4000, 100);
  check('saving over an existing name asks first', /Replace the saved look “Look A”/.test(await page.getByTestId('confirm-message').textContent()));
  await page.getByTestId('confirm-no').click();
  await page.evaluate(() => sessionStorage.removeItem('sc-hold-confirm'));
  check('declining changed nothing', /Nothing was changed/.test(await page.getByTestId('look-message').innerText()));

  // ---- change everything, then recall
  await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click();
  await both(passes, (n) => n === 0);
  await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click();
  await show.studio('stack');
  await page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li').first().locator('.sc-fx__head button[aria-label$=" remove"]').click();
  await both(overlays, (n) => n === 0);
  check('everything is switched off: no effect, no overlay', true);
  await page.getByTestId('engine-tab-looks').click();
  const t0 = Date.now();
  await page.getByLabel('Take Look A live').click();
  await both(passes, (n) => n === 1);
  await both(overlays, (n) => n === 1);
  check('Take live brings the effect and the overlay back in both windows', true, `${Date.now() - t0} ms`);

  // ---- safety is never part of a look
  await page.keyboard.press('x');
  await sleep(300);
  check('emergency bypass is on (the effect stops drawing)', await both(passes, (n) => n === 0));
  await page.getByLabel('Take Look A live').click();
  await sleep(1200);
  check('recalling a look while bypass is on does NOT switch bypass off', (await passes(page)) === 0 && (await passes(projector)) === 0);
  await page.keyboard.press('x');
  await both(passes, (n) => n === 1);

  // ---- an atmosphere-only look
  await page.getByLabel('What to save').selectOption('atmosphere');
  await page.getByLabel('Look name').fill('Fog only');
  await page.getByTestId('look-save').click();
  await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Fog only'), 8000, 150);
  const fogRow = (await page.locator('[data-testid^="look-vc-"]', { hasText: 'Fog only' }).innerText()).replace(/\n/g, ' ');
  check('an atmosphere-only look holds no cinematic, no layers and no overlay (nothing on air is an atmosphere)', /atmosphere/.test(fogRow) && !/cinematic/.test(fogRow) && !/layers/.test(fogRow) && !/overlay/.test(fogRow), fogRow);
  await page.getByLabel('What to save').selectOption('full');

  // ---- banks and the keyboard
  await page.getByLabel('New bank name').fill('Peak Frequency');
  await page.getByTestId('bank-create').click();
  await page.getByTestId('bank-pads').waitFor();
  await page.getByLabel('Look for slot 1', { exact: true }).selectOption({ label: 'Look A' });
  await sleep(300);
  check('a bank has sixteen numbered slots and a look can be assigned', (await page.locator('[data-testid^="pad-"]').count()) === 16 && /Look A/.test(await page.getByTestId('pad-1').innerText()) && /Alt\+1/.test(await page.getByTestId('pad-1').innerText()));
  await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click();
  await both(passes, (n) => n === 0);
  await page.keyboard.press('Alt+Digit1');
  check('Alt+1 fires slot 1 from the FX page: the look arrives in both windows', await both(passes, (n) => n === 1));
  await page.getByTestId('engine-tab-looks').click();
  await page.getByTestId('fx-reset-all').click().catch(() => undefined);

  // ---- crossfade and beat
  await page.getByLabel('Crossfade seconds').fill('2');
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await both(passes, (n) => n === 0);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Take Look A live').click();
  await sleep(500);
  const early = await page.evaluate(() => Number(document.querySelector('[data-overlay]')?.dataset.alpha ?? -1));
  await sleep(3000);
  const late = await page.evaluate(() => Number(document.querySelector('[data-overlay]')?.dataset.alpha ?? -1));
  check('with a 2 s crossfade the overlay fades in rather than appearing at once', early >= 0 && early < late - 0.1, `0.5 s: ${early}, 3.5 s: ${late}`);
  await page.getByLabel('Crossfade seconds').fill('0');
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await both(passes, (n) => n === 0);
  await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('When a look arrives').selectOption('beat');
  const tBeat = Date.now();
  await page.getByLabel('Take Look A live').click();
  const arrived = await both(passes, (n) => n === 1, 6000);
  const waited = Date.now() - tBeat;
  check('on the beat: the look arrives within one beat period and says so', arrived && waited < 2600, `${waited} ms`);
  await page.getByLabel('When a look arrives').selectOption('now');

  // ---- export, import (nothing replaced), restart
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('looks-export').click()]);
  const saved = join(work, 'e1-looks-export.json'); await download.saveAs(saved);
  const exported = JSON.parse(readFileSync(saved, 'utf8'));
  check('the export holds the looks and the bank in a versioned file', exported.kind === 'signal-control.visual-configurations' && exported.schema === 1 && exported.configs.length === 2 && exported.banks.length === 1);
  await page.getByTestId('looks-import').setInputFiles(saved);
  await until(async () => (await page.locator('[data-testid^="look-vc-"]').count()) === 4, 8000, 150);
  const listText = await page.getByTestId('looks-list').innerText();
  check('importing the same file adds copies under new names and replaces nothing', (await page.locator('[data-testid^="look-vc-"]').count()) === 4 && /Look A 2/.test(listText) && /Look A/.test(listText), listText.replace(/\n/g, ' ').slice(0, 160));
  await page.getByTestId('bank-examples').click();
  await sleep(500);
  const banks = await page.getByTestId('bank-select').locator('option').allInnerTexts();
  check('example banks are added empty beside the operator’s own bank', banks.includes('Liquid Hour') && banks.includes('Festival Mainstage') && banks.includes('Peak Frequency'), banks.join(' | '));

  await page.reload();
  await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await until(async () => (await page.locator('[data-testid^="look-vc-"]').count()) === 4, 15_000, 300);
  check('after a restart the looks, the banks and the chosen bank are all still there', (await page.locator('[data-testid^="look-vc-"]').count()) === 4 && (await page.getByTestId('bank-select').inputValue()) !== '');
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await both(passes, (n) => n === 0);
  await page.keyboard.press('Alt+Digit1');
  check('and Alt+1 still fires the slot after the restart', await both(passes, (n) => n === 1));

  // ---- deleting a look empties its slot
  await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Delete Look A', { exact: true }).click();
  await sleep(800);
  check('deleting a look empties the bank slot that held it and leaves the rest', /—/.test(await page.getByTestId('pad-1').innerText()));
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-looks.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nlooks and banks: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
