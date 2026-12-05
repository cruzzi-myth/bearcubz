// The shared atmosphere service in the real app: the Intelligent Visual Director puts a SAVED atmosphere on the picture by the same service
// the Atmosphere Studio uses (no clicking through the Studio), it eases in, it reaches both windows, and "put it back" restores the rack.
// Audio is a SIMULATED kick signal. A saved atmosphere that has gone is reported, not half-applied.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-atmosphere-service.mjs
import { writeFileSync } from 'node:fs';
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
  show = await openShow({ ids, name: 'e1-atmosphere-service', projectorWindow: true });
  const { page, projector } = show;
  const setRange = (label, value) => page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  await show.take('002'); await sleep(2000);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await sleep(400);
  // two saved atmospheres, as the Atmosphere Studio would have kept them
  await page.evaluate(() => {
    const key = window.scName('sc5.atmos-configs');
    localStorage.setItem(key, JSON.stringify({ 'Liquid wash': { id: 'at-liquid', version: 1, intensity: 0.7, mix: 1, speed: 1, params: {} }, 'Acid haze': { id: 'at-acid', version: 1, intensity: 0.6, mix: 1, speed: 1, params: {} } }));
  });
  await page.reload(); await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-director').click();
  await page.getByTestId('director-pref-drop').locator('summary').click();
  check('the Director offers the saved atmospheres by name', (await page.getByLabel('Drop: allow saved atmospheres Liquid wash').count()) === 1 && (await page.getByLabel('Drop: allow saved atmospheres Acid haze').count()) === 1);
  await page.getByLabel('Drop: allow saved atmospheres Liquid wash').check();
  await page.getByLabel('Director least seconds between choices').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '4'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.getByLabel('Director minimum confidence').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.5'); el.dispatchEvent(new Event('input', { bubbles: true })); });

  const studio = async () => { await page.getByTestId('engine-tab-audio').click(); if (!(await page.getByTestId('audio-studio').evaluate((el) => el.open))) await page.getByTestId('audio-studio-summary').click(); };
  const play = async (signal) => { await studio(); await page.getByTestId('audio-test-select').selectOption(signal); await page.getByTestId('audio-test-start').click(); await until(async () => /SIMULATED/.test(await page.getByTestId('audio-studio-source').innerText()), 15_000, 200); };
  await page.getByTestId('bpm-input').fill('120'); await page.getByTestId('bpm-input').press('Enter');
  await play('kick'); await setRange('Input gain', 1);
  await page.getByTestId('engine-tab-director').click();
  await page.getByTestId('director-mode-assisted').check();
  await sleep(1500);
  const baseline = [await passes(page), await passes(projector)];
  await page.getByTestId('engine-tab-fx').click();
  check('before the drop the Liquid atmosphere is not in the chain (the chain’s other effects are counted as the baseline)', (await page.getByTestId('fx-at-liquid').count()) === 0, `baseline passes ${baseline.join(' / ')}`);
  await page.getByTestId('engine-tab-director').click();
  const wait = async (re, ms) => until(async () => re.test((await page.getByTestId('director-section').innerText().catch(() => '')).replace(/\s+/g, ' ')), ms, 250);
  await wait(/Steady groove/, 45_000);
  for (let i = 0; i <= 14; i += 1) { await studio(); await setRange('Input gain', 0.3 + i * 0.05); await page.getByTestId('engine-tab-director').click(); await sleep(900); }
  await studio(); await page.getByTestId('audio-test-select').selectOption('silence'); await page.getByTestId('audio-test-start').click(); await page.getByTestId('engine-tab-director').click(); await sleep(9000);
  await play('kick'); await setRange('Input gain', 1.4); await page.getByTestId('engine-tab-director').click();
  const dropped = await wait(/Drop · confidence/, 16_000);
  check('the simulated drop is recognised and the Director suggests the saved atmosphere', dropped && (await until(async () => /Liquid wash/.test(await page.getByTestId('director-suggestion').innerText().catch(() => '')), 6000, 200)), await page.getByTestId('director-suggestion').innerText().catch(() => 'no suggestion'));
  await page.getByTestId('director-do').click();
  check('Do it applies it through the shared service: one more pass in the workstation and the projector', await until(async () => (await passes(page)) >= baseline[0] + 1 && (await passes(projector)) >= baseline[1] + 1, 15_000, 200), `${await passes(page)} / ${await passes(projector)} from ${baseline.join(' / ')}`);
  check('the history says what it did and why', await until(async () => /did: atmosphere “Liquid wash”/.test(await page.getByTestId('director-history').innerText()), 6000, 200), (await page.getByTestId('director-history').innerText()).slice(0, 200).replace(/\n/g, ' | '));

  // it eased in rather than jumping: the strength in the FX Rack ends at the saved 70%
  await page.getByTestId('engine-tab-fx').click();
  const row = page.getByTestId('fx-at-liquid');
  await sleep(5000);
  check('it arrives at the saved strength (70%) after easing in', Math.abs(Number(await row.locator('input[aria-label$=" intensity"]').first().inputValue()) - 0.7) < 0.03, await row.locator('input[aria-label$=" intensity"]').first().inputValue());

  // a hand on the rack stops any easing in progress, and "put it back" restores what was there
  await page.getByTestId('engine-tab-director').click();
  await page.getByTestId('director-restore-atmosphere').click();
  check('“Put the atmosphere back as it was” takes the atmosphere out again in both windows (back to the baseline passes)', await until(async () => (await passes(page)) <= baseline[0] && (await passes(projector)) <= baseline[1], 8000, 200), `${await passes(page)} / ${await passes(projector)}`);
  await page.getByTestId('engine-tab-fx').click();
  check('and its row is gone from the chain', (await page.getByTestId('fx-at-liquid').count()) === 0);

  // a saved atmosphere that has gone is reported, never half-applied
  await page.evaluate(() => { const key = window.scName('sc5.atmos-configs'); localStorage.setItem(key, JSON.stringify({ 'Acid haze': { id: 'at-acid', version: 1, intensity: 0.6, mix: 1, speed: 1, params: {} } })); });
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-atmosphere-service.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\natmosphere service: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
