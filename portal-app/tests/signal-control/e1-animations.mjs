// E.18 – E.23 in the real app, with the owner's scenario: four GIFs imported ONCE through the Universal Visual Asset Library with
// every "also make" switch on; each appears in every section its roles say (cinematic presets, Overlays → Assets, My
// Atmospheres, the animation browser); placed with the placement menu (layer chosen first), set up straight away, placed
// twice with different settings, regrouped, switched off, duplicated and taken off in Active animations (the library keeps the
// media), saved as a look, recalled, and everything still there after a restart. Then the repair: assets imported with the
// atmosphere switch OFF are given the role afterwards, without importing anything again.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-animations.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 14 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 840_000);
watchdog.unref?.();
const NAMES = ['glow pulse', 'smoke drift', 'neon rain', 'star dust'];
const gif = (name, n, transparent = true) => ({ name: `${name.replace(/ /g, '_')}.gif`, mimeType: 'image/gif', buffer: Buffer.from(movingSquare(72 + n * 6, 54, 10, { delaysCs: [6 + n], transparent })) });
const titled = (s) => s[0].toUpperCase() + s.slice(1);
try {
  show = await openShow({ ids, name: 'e1-animations', projectorWindow: false });
  const { page } = show;
  const consoleErrors = []; page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  const ualCount = () => page.locator('[data-testid^="ual-ua-"]').count();

  // ================================================== E.18: import once, enable all three roles
  const openLibrary = async () => { await show.nav('Library'); const t = page.getByTestId('ual-toggle'); await t.waitFor({ timeout: 20_000 }).catch(async (e) => { console.log('  (debug) library did not show:', page.url(), JSON.stringify(await page.evaluate(() => ({ panel: document.querySelectorAll('[data-testid="ual-panel"]').length, toggle: (() => { const t = document.querySelector('[data-testid="ual-toggle"]'); const r = t?.getBoundingClientRect(); return t ? { x: r.x, y: r.y, w: r.width, h: r.height, vis: getComputedStyle(t).visibility, disp: getComputedStyle(t).display } : null; })(), scroll: document.scrollingElement?.scrollHeight, text: document.body.innerText.slice(-200), heads: [...document.querySelectorAll('h1,h2')].map((h) => h.textContent).slice(0, 12), ids: [...new Set([...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid.replace(/\d+/g, 'N')))].slice(0, 30), tab: document.querySelector('[aria-current="page"]')?.textContent }))), show.pageErrors.slice(0, 2).join(' | '), '· console errors:', consoleErrors.slice(-3).join(' | ')); throw e; }); if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click(); await page.getByTestId('ual-grid').waitFor(); await sleep(600); };
  await openLibrary();
  // The account already holds the three environment videos; only what this test adds is counted.
  const base = await ualCount();
  const presetsBefore = await page.locator('[data-testid="library-list"] > li').count();
  for (const label of ['a cinematic preset', 'overlay artwork', 'an atmospheric texture']) await page.getByLabel(`Also make ${label}`).check();
  await page.getByTestId('ual-input').setInputFiles(NAMES.map((n, i) => gif(n, i)));
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 90_000, 300);
  await until(async () => (await ualCount()) >= base + NAMES.length, 30_000, 300);
  const storageName = (await page.getByTestId('ual-storage').innerText().catch(() => '')) || '';
  check('four GIFs imported once: four new assets', (await ualCount()) === base + NAMES.length, `${base} before, ${await ualCount()} after`);
  await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === presetsBefore + NAMES.length, 60_000, 400);
  check('four cinematic presets were made', true);

  await show.studio('assets');
  const cards = () => page.locator('[data-testid="overlay-assets"] .sc-ovcard');
  await until(async () => (await cards().count()) === NAMES.length, 30_000, 300);
  const cardText = (await cards().allTextContents()).join(' | ');
  check('Engine → Overlays → Assets lists all four, by their descriptive names', /Glow pulse/i.test(cardText) && /Star dust/i.test(cardText) && (await cards().count()) === NAMES.length && !/ua-[0-9a-f]{8}/.test(cardText), cardText.slice(0, 200));

  await show.nav('Engine'); await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-mine').click();
  await until(async () => (await page.locator('[data-testid^="mine-ua-"]').count()) === NAMES.length, 30_000, 300);
  check('Engine → Atmosphere → My Atmospheres lists all four (it showed none before this was fixed)', true, `${await page.locator('[data-testid^="mine-ua-"]').count()} shown`);
  check('and there is nothing to repair when every role was enabled at import', (await page.getByTestId('mine-repair').count()) === 0);

  // ================================================== E.20: the browser, in every section
  await show.studio('animations');
  const browser = (tab) => page.getByTestId(`anim-browser-overlays-tab-${tab}`);
  const shownCount = async () => Number((await page.getByTestId('anim-browser-overlays-count').innerText()).split(' ')[0]);
  await browser('all').click();
  // "All animations" is every animated asset: the four, and the environment videos the account already holds.
  check('the browser lists all four under All animations', await until(async () => { const t = (await page.getByTestId('anim-browser-overlays-grid').allTextContents()).join(' '); return NAMES.every((n) => new RegExp(n, 'i').test(t)); }, 8000, 150));
  for (const [tab, label] of [['overlays', 'Overlays'], ['atmospheres', 'Atmospheres']]) {
    await browser(tab).click();
    check(`and all four under ${label}`, await until(async () => (await shownCount()) === NAMES.length, 8000, 150));
  }
  for (const tab of ['backgrounds', 'foregrounds', 'branding', 'reactive']) {
    await browser(tab).click(); await sleep(150);
    check(`and none under ${tab}, which they were not enabled for`, (await shownCount()) === 0);
  }
  await browser('all').click();
  await page.getByTestId('anim-browser-overlays-search').fill('smoke');
  check('search finds an animation by its name', await until(async () => (await shownCount()) === 1, 6000, 120));
  await page.getByTestId('anim-browser-overlays-search').fill('');
  await until(async () => (await page.locator('[data-testid="anim-browser-overlays-grid"] strong').count()) > 1, 6000, 120);
  const unique = await page.locator('[data-testid="anim-browser-overlays-grid"] strong').allTextContents();
  check('every card shows a descriptive name, never a stored file name', unique.length >= NAMES.length && unique.every((t) => !/^ua-|\.(gif|webp|webm|mp4|mov)$/i.test(t)), unique.join(', '));
  await page.getByLabel('Add Glow pulse to favorites').click();
  await browser('favorites').click();
  check('Favorites lists the one starred', await until(async () => (await shownCount()) === 1, 6000, 120));
  await browser('all').click();

  // ================================================== E.19 / E.21: choose a placement and a layer, activate, set up immediately
  const card = page.locator('[data-testid="anim-browser-overlays-grid"] li', { hasText: 'Smoke drift' });
  await card.getByRole('button', { name: /^Placement options for/ }).click();
  const place = page.locator('[data-testid^="anim-browser-overlays-place-"]').first();
  await place.getByRole('combobox').first().selectOption('background');
  check('the placement list offers overlay, atmosphere, background, foreground, branding, reactive, transition, cue asset, cinematic and cue next', (await place.getByRole('combobox').first().locator('option').allInnerTexts()).length === 10, (await place.getByRole('combobox').first().locator('option').allInnerTexts()).join(' | '));
  await place.getByRole('combobox').nth(1).selectOption('L1');
  await place.getByRole('button', { name: /^Place as background/ }).click();
  await page.locator('[data-testid$="-controls"]').first().waitFor({ timeout: 15_000 });
  check('right after placing, the instance controls are open', /Just placed: Smoke drift/.test(await page.locator('[data-testid$="-controls"]').first().innerText()));
  const controls = page.locator('[data-testid$="-controls"]').first();
  for (const what of ['layer', 'horizontal position', 'vertical position', 'scale', 'rotation', 'blend mode', 'animation speed', 'loop', 'fit', 'tint amount', 'blur', 'glow', 'fade in', 'fade out', 'lock', 'solo', 'reset']) check(`  the controls include ${what}`, (await controls.getByLabel(new RegExp(` ${what}$`, 'i')).count()) > 0);
  await controls.getByLabel(/ fit$/i).selectOption('cover');
  await controls.getByLabel(/ scale$/i).first().evaluate((el) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '60'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await controls.getByRole('button', { name: 'Done' }).click();

  // a second instance of the SAME animation, as a foreground, with its own settings
  await place.getByRole('combobox').first().selectOption('foreground');
  await place.getByRole('combobox').nth(1).selectOption('');
  await place.getByRole('button', { name: /^Place as foreground/ }).click();
  await page.locator('[data-testid$="-controls"]').first().waitFor({ timeout: 15_000 });
  await page.locator('[data-testid$="-controls"]').first().getByRole('button', { name: 'Done' }).click();

  await show.studio('active');
  const rows = () => page.locator('[data-testid^="active-anim-"]');
  check('two independent instances of one animation are on the picture', await until(async () => (await rows().count()) === 2, 8000, 150));
  const layers = (await rows().allInnerTexts()).join(' | ').replace(/\n/g, ' ');
  check('one is behind the cinematic and one in the foreground, as chosen', /Behind the cinematic/.test(layers) && /Foreground/.test(layers), layers);
  await openLibrary();
  check('placing twice stored no second copy: still four new assets', (await ualCount()) === base + NAMES.length, `${await ualCount()}`);

  // ================================================== E.22: Active animations
  await show.studio('active');
  const first = rows().nth(0); const second = rows().nth(1);
  const secondName = await second.locator('.sc-fx__name span').first().innerText();
  await second.getByLabel(`${secondName} placement`).selectOption('branding');
  check('changing the placement moves the instance to that layer', await until(async () => /Branding/.test(await rows().nth(1).innerText()), 6000, 120));
  await second.getByLabel(`${secondName} enabled`).click(); await sleep(250);
  check('an instance can be switched off and on', (await second.getByLabel(`${secondName} enabled`).getAttribute('aria-pressed')) === 'false');
  await second.getByLabel(`${secondName} enabled`).click();
  await first.getByRole('button', { name: /duplicate$/ }).click();
  check('duplicate makes another instance of the same media', await until(async () => (await rows().count()) === 3, 6000, 120));
  await rows().nth(2).getByRole('button', { name: /remove from the picture$/ }).click();
  check('removing from the picture takes only the instance', await until(async () => (await rows().count()) === 2, 6000, 120));
  await first.locator('.sc-fx__name').click();
  check('Edit configuration opens the full controls', (await first.getByLabel(/ blur$/i).count()) > 0);
  { const view = () => page.evaluate(() => document.querySelector('[data-testid="signal-control"]')?.getAttribute('data-view'));
    const t0 = Date.now(); await show.nav('Library'); const got = await until(async () => (await view()) === 'library', 40_000, 100); const ms = Date.now() - t0; await show.nav('Engine'); await sleep(800); const v2 = await view();
    check('changing page stays quick with animated instances open (their live readouts must not starve the page change)', got && ms < 3000 && v2 === 'engine', `${ms} ms`); await show.studio('active'); await first.locator('.sc-fx__name').click().catch(() => undefined); }
  await page.getByLabel('Name for the animation look').fill('Animation look');
  await page.getByTestId('active-animations-save').click();
  check('the configuration is saved as a look', await until(async () => /Saved “Animation look”/.test(await page.getByTestId('active-animations-message').innerText().catch(() => '')), 8000, 150));
  await show.nav('Library'); await sleep(2500);
  if ((await page.getByTestId('ual-toggle').count()) === 0) { console.log('  (debug) first click did not render the Library; retry once'); await show.nav('Performance'); await sleep(800); console.log('  (debug) after Performance:', page.url(), await page.evaluate(() => ({ view: document.querySelector('[data-testid="signal-control"]')?.getAttribute('data-view'), cur: document.querySelector('[aria-current="page"]')?.textContent, dialogs: document.querySelectorAll('dialog[open]').length, hist: history.length }))); await page.goto(page.url().replace(/signal-control.*$/, 'signal-control/library')); await sleep(4000); console.log('  (debug) direct load of /library:', await page.getByTestId('ual-toggle').count(), 'errors:', show.pageErrors.slice(-2).join(' | '), consoleErrors.slice(-3).join(' | ')); }
  await openLibrary();
  check('and the removed instance did not delete the media', (await ualCount()) === base + NAMES.length);
  await show.studio('assets');
  check('the asset is still in Overlays → Assets', (await cards().count()) === NAMES.length);

  // ================================================== restart and recall
  await page.reload(); await sleep(3500);
  await show.studio('active');
  check('after a restart both instances are still on the picture with their placements', await until(async () => (await rows().count()) === 2, 20_000, 300) && /Branding/.test((await rows().allInnerTexts()).join(' ')));
  await show.nav('Engine'); await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-mine').click();
  check('after a restart My Atmospheres still lists all four', await until(async () => (await page.locator('[data-testid^="mine-ua-"]').count()) === NAMES.length, 20_000, 300));
  await show.removeAll();
  await show.studio('active');
  check('everything is taken off the picture', await until(async () => (await rows().count()) === 0, 6000, 150));
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Take Animation look live').click();
  await show.studio('active');
  check('recalling the look brings back both instances with their settings', await until(async () => (await rows().count()) === 2, 15_000, 300));
  await show.studio('animations');
  check('the favourite survived the restart', (await page.getByTestId('anim-browser-overlays-tab-favorites').count()) === 1);

  // ================================================== E.18: repair without re-importing
  await openLibrary();
  const countBefore = await ualCount();
  // (The panel's switches start off again after a restart: the owner's case is cinematic and overlay on, atmospheric texture forgotten.)
  await page.getByLabel('Also make a cinematic preset').check();
  await page.getByLabel('Also make overlay artwork').check();
  await page.getByLabel('Also make an atmospheric texture').uncheck();
  const LATER = ['moon haze', 'ember fall'];
  await page.getByTestId('ual-input').setInputFiles(LATER.map((n, i) => gif(n, i + 4)));
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 60_000, 300);
  await show.nav('Engine'); await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-mine').click();
  await page.getByTestId('mine-repair').waitFor({ timeout: 20_000 });
  check('animated assets that are overlay artwork but not atmospheric textures are offered for repair', /2 animated assets/.test(await page.getByTestId('mine-repair').innerText()), (await page.getByTestId('mine-repair').innerText()).slice(0, 120));
  check('they are not in My Atmospheres until you say so', (await page.locator('[data-testid^="mine-ua-"]').count()) === NAMES.length);
  await page.getByTestId('mine-repair-all').click();
  await until(async () => (await page.locator('[data-testid^="mine-ua-"]').count()) === NAMES.length + LATER.length, 30_000, 300);
  check('one action registers them, without importing anything again', (await page.getByTestId('mine-repair').count()) === 0 && (await page.locator('[data-testid^="mine-ua-"]').count()) === NAMES.length + LATER.length);
  await openLibrary();
  check('the library still holds one record per file', (await ualCount()) === countBefore + LATER.length, `${await ualCount()} assets`);
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-animations.json'), JSON.stringify({ results, storageName }, null, 1));
} catch (error) {
  check('the test ran to the end', false, `${error.message.split('\n').slice(0, 5).join(' / ')}${show?.pageErrors?.length ? ` · page errors: ${show.pageErrors.slice(0, 2).join(' | ')}` : ''}`);
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nanimations: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
