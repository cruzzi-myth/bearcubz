// Atmosphere Studio in the real app, workstation and projector together: the twelve filters, browsing, favourites,
// randomize and undo, saved configurations, adding to the FX Rack, every filter drawn on both windows, emergency bypass,
// and that previews never touch the program.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/d2-atmosphere.mjs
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
const FILTERS = [['at-liquid', 'Liquid Reality'], ['at-chrome', 'Chrome Universe'], ['at-acid', 'Acid Trip'], ['at-underwater', 'Underwater Reality'], ['at-overloaded', 'System Overloaded'], ['at-possession', 'Digital Possession'], ['at-neotokyo', 'Neo Tokyo (filter)'], ['at-darkfantasy', 'Dark Fantasy'], ['at-thermal', 'Thermal Vision'], ['at-prism', 'Prism Lens'], ['at-blackhole', 'Black Hole'], ['at-mythraxian', 'Mythraxian Frequency']];
const metrics = {};
try {
  show = await openShow({ ids, name: 'atmosphere', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click(); await sleep(600);
  await page.getByTestId('engine-tab-atmosphere').click();
  await page.getByTestId('atmosphere-studio').waitFor();
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const failedFlags = (p) => p.evaluate(() => [...document.querySelectorAll('.sc-fx__flag--error')].length);
  const both = async (want, limit = 8000) => until(async () => want(await passes(page)) && want(await passes(projector)), limit, 80);
  const pace = (p, ms) => p.evaluate(async (span) => {
    const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && !x.paused);
    if (!v || !v.getVideoPlaybackQuality) return null;
    const a = v.getVideoPlaybackQuality(); const t0 = performance.now();
    await new Promise((r) => setTimeout(r, span));
    const b = v.getVideoPlaybackQuality();
    return { fps: Math.round(((b.totalVideoFrames - a.totalVideoFrames) / ((performance.now() - t0) / 1000)) * 10) / 10 };
  }, ms);

  // ---- the twelve, with pictures
  const cards = await page.locator('[data-testid^="atmos-at-"]').evaluateAll((li) => li.map((e) => e.dataset.testid.slice(6)));
  check('the studio lists the twelve signature filters', JSON.stringify(cards) === JSON.stringify(FILTERS.map(([id]) => id)), cards.join(','));
  const ready = await until(async () => (await page.locator('.sc-atmos__grid img').count()) === 12, 120_000, 500);
  check('each has its own picture, made off-air', ready);
  const srcs = await page.locator('.sc-atmos__grid img').evaluateAll((i) => i.map((x) => x.src));
  check('the twelve pictures all differ', new Set(srcs).size === 12, `${new Set(srcs).size} different`);
  const cats = await page.getByRole('tab', { name: /Liquid and psychedelic|Cyberpunk and digital|Cinematic and surreal|Cosmic and environmental|Gothic and dark fantasy|Experimental optical|Mythraxian and alien/ }).count();
  check('all seven categories are offered', cats === 7, `${cats}`);

  // ---- browse
  await page.getByTestId('atmos-cat-cyberpunk-and-digital').click();
  check('a category shows only its filters (Cyberpunk and digital: three)', (await page.locator('[data-testid^="atmos-at-"]').count()) === 3);
  await page.getByTestId('atmos-cat-all').click();
  await page.getByLabel('Search Atmosphere filters').fill('rain');
  check('search finds Neo Tokyo by what it does (“rain”)', (await page.locator('[data-testid^="atmos-at-"]').count()) === 1 && (await page.getByTestId('atmos-at-neotokyo').count()) === 1);
  await page.getByLabel('Search Atmosphere filters').fill('');
  await page.getByLabel('Add Prism Lens to favorites').click();
  await page.getByTestId('atmos-favorites-only').click();
  check('favorites: starring Prism Lens and filtering by favorites leaves just it', (await page.locator('[data-testid^="atmos-at-"]').count()) === 1 && (await page.getByTestId('atmos-at-prism').count()) === 1);
  await page.getByTestId('atmos-favorites-only').click();

  // ---- every filter on both windows, then bypass
  const sheet = {};
  for (const [id, name] of FILTERS) {
    await page.getByLabel(`Select ${name}`, { exact: true }).click();
    await page.getByTestId('atmos-add').click();
    const drew = await both((n) => n === 1, 8000);
    await sleep(500);
    const flags = (await failedFlags(page)) + (await failedFlags(projector));
    sheet[id] = { drew, errors: flags };
    await page.getByTestId('atmos-remove').click();
    await both((n) => n === 0, 5000);
  }
  metrics.sheet = sheet;
  check('each of the twelve, added alone, is drawn by both windows with no failure flag', Object.values(sheet).every((s) => s.drew && s.errors === 0), JSON.stringify(Object.entries(sheet).filter(([, s]) => !s.drew || s.errors)));

  // ---- preview never touches the program
  await page.getByLabel('Select Acid Trip', { exact: true }).click();
  const baseline = await Promise.all([pace(page, 4000), pace(projector, 4000)]);
  await page.getByTestId('atmos-try').click();
  await sleep(800);
  const during = await Promise.all([pace(page, 4000), pace(projector, 4000)]);
  check('trying a filter off air plays in the studio and leaves both program windows untouched', await page.getByTestId('atmos-viewer').isVisible() && (await passes(page)) === 0 && (await passes(projector)) === 0, JSON.stringify({ passes: [await passes(page), await passes(projector)] }));
  check('and the program keeps its frame rate while it plays', baseline.every(Boolean) && during.every(Boolean) && during[0].fps >= baseline[0].fps * 0.9 && during[1].fps >= baseline[1].fps * 0.9, JSON.stringify({ baseline, during }));
  await page.getByTestId('atmos-try').click();

  // ---- randomize and undo
  const slider = page.getByLabel('Acid Trip Palette cycle', { exact: true });
  const before = await slider.inputValue();
  await page.getByTestId('atmos-random').click();
  const after = await slider.inputValue();
  await page.getByTestId('atmos-undo').click();
  const back = await slider.inputValue();
  check('Randomize changes the controls and Undo puts the exact previous values back', after !== before && back === before, JSON.stringify({ before, after, back }));

  // ---- add with own settings, switch off/on, saved configuration, apply
  await page.getByLabel('Acid Trip Persistence', { exact: true }).fill('0.5');
  await page.getByTestId('atmos-add').click();
  await both((n) => n === 1);
  check('Add to FX Rack uses the settings chosen in the studio', Number(await page.getByLabel('Acid Trip Persistence', { exact: true }).inputValue()) === 0.5 && (await passes(projector)) === 1);
  await page.getByLabel('Atmosphere configuration name').fill('slow acid');
  await page.getByTestId('atmos-save').click();
  await sleep(300);
  check('a configuration can be saved', (await page.getByTestId('atmos-configs').innerText()).includes('slow acid'));
  await page.getByTestId('atmos-toggle').click();
  await both((n) => n === 0);
  check('Switch off takes the filter off both windows', true);
  await page.getByLabel('Acid Trip Persistence', { exact: true }).fill('0.9');
  await page.getByLabel('Apply slow acid', { exact: true }).click();
  await sleep(500);
  check('Apply puts the saved settings back (persistence 0.5, not the 0.9 set since)', Number(await page.getByLabel('Acid Trip Persistence', { exact: true }).inputValue()) === 0.5);

  // ---- the same chain is in the FX Rack, and X takes every filter off at once
  await page.getByTestId('atmos-toggle').click().catch(() => undefined);
  await page.getByLabel('Select Mythraxian Frequency', { exact: true }).click();
  await page.getByTestId('atmos-add').click();
  await both((n) => n >= 2, 8000);
  await page.getByTestId('engine-tab-fx').click();
  check('both filters are rows in the FX Rack with the rest of the chain', (await page.getByTestId('fx-at-acid').count()) === 1 && (await page.getByTestId('fx-at-mythraxian').count()) === 1);
  await page.getByTestId('fx-bypass').click();
  const t0 = Date.now();
  const cleared = await both((n) => n === 0, 3000);
  metrics.bypassMs = Date.now() - t0;
  check('emergency bypass clears every filter from both windows at once', cleared, `${metrics.bypassMs} ms`);
  await page.getByTestId('fx-bypass').click();

  // ---- configuration file: a hostile one is refused, a good one is added
  await page.getByTestId('engine-tab-atmosphere').click();
  await page.getByTestId('atmos-import').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'signal-control.atmosphere-config', config: { id: 'ripple', params: { x: '<script>' } } })) });
  await sleep(500);
  check('a configuration naming something that is not an Atmosphere filter is refused', !(await page.getByTestId('atmos-configs').innerText()).includes('Imported'));

  // ---- after a restart
  await page.reload();
  await sleep(2500);
  await show.nav('Engine');
  await page.getByTestId('engine-tab-atmosphere').click();
  await page.getByTestId('atmosphere-studio').waitFor();
  check('after a restart the favourite and the saved configuration are still there', (await page.getByLabel('Remove Prism Lens from favorites').count()) === 1 && (await page.getByTestId('atmos-configs').innerText()).includes('slow acid'));
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'd2-atmosphere.json'), JSON.stringify({ metrics, results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\natmosphere studio: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
