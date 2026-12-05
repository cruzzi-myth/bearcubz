// The in-app starter pack (Engine → FX Rack → Browse → Custom Effects → Starter pack): ten original effects, animated previews before
// installing, install one, several or all, duplicate detection, restore original, remove one, version tracking, and nothing ever added
// to the projector by installing.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-starterpack.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'starter-effects');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 600_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-starterpack', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002'); await sleep(2500);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const openBrowser = async () => { await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); if (!(await page.getByTestId('fx-browser').isVisible().catch(() => false))) await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browser').waitFor(); await page.getByTestId('fxb-tab-custom').click(); };
  const summary = () => page.getByTestId('starter-pack-summary').innerText();
  const pack = () => page.getByTestId('starter-pack');
  await page.getByTestId('engine-tab-fx').click().catch(() => undefined);
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click(); await sleep(400);
  await openBrowser();

  check('the starter pack is part of the Custom Effects browser, collapsed, version 1, none installed', (await pack().evaluate((el) => el.open)) === false && /version 1 · 0 of 10 installed/.test(await summary()), await summary());
  await page.getByTestId('starter-pack-summary').click();
  check('it says plainly that installing adds nothing to the picture', /Nothing is added to the picture or the projector until you add it/.test(await page.getByTestId('starter-pack-note').innerText()));
  check('ten effects are listed with a description, a performance class and their parameter count', (await page.locator('[data-testid^="starter-state-"]').count()) === 10 && /Light/.test(await page.getByTestId('starter-perf-scanlines').innerText()) && /adjustable parameter/.test(await page.getByTestId('starter-perf-scanlines').innerText()) && /Audio: its strength and wet\/dry follow the music/.test(await page.getByTestId('starter-scanlines').innerText()));

  // animated preview before installing
  await page.getByTestId('starter-preview-edge-glow').click();
  const canvas = page.getByTestId('starter-preview-canvas'); await canvas.waitFor();
  const shots = []; for (let i = 0; i < 4; i += 1) { shots.push((await canvas.screenshot()).toString('base64')); await sleep(450); }
  check('an effect can be previewed, animated, before it is installed', new Set(shots).size >= 3 && (await page.locator('[data-testid^="custom-x-"]').count()) === 0, `${new Set(shots).size} different pictures`);
  await page.getByTestId('starter-preview-edge-glow').click();

  // install some, by selection
  await page.getByLabel('Select Starter Mosaic').check(); await page.getByLabel('Select Starter Posterize').check();
  check('selected effects can be installed together', /Install selected \(2\)/.test(await page.getByTestId('starter-install-selected').innerText()));
  await page.getByTestId('starter-install-selected').click();
  check('two installed, and the summary and the list say so', await until(async () => /2 of 10 installed/.test(await summary()) && (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 2, 30_000, 300), await summary());
  check('the installed ones show their measured time at 1080p', /ms at 1080p/.test(await page.getByTestId('starter-perf-mosaic').innerText()), await page.getByTestId('starter-perf-mosaic').innerText());

  // duplicate detection: the same file imported by hand first
  await page.getByTestId('custom-input').setInputFiles([{ name: 'my-scanlines.fs', mimeType: 'text/plain', buffer: readFileSync(join(DIR, 'scanlines.fs')) }]);
  await until(async () => (await page.locator('[data-testid^="custom-x-"]').count()) === 3, 30_000, 300);
  await page.getByTestId('starter-install-scanlines').click();
  await sleep(800);
  const dup = { message: await page.getByTestId('starter-message').innerText().catch(() => ''), rows: await page.locator('[data-testid^="custom-x-"]').count(), state: await page.getByTestId('starter-state-scanlines').innerText().catch(() => '') };
  check('installing an effect that was already imported by hand does not add it twice; it is marked as the starter one', /already in the library/.test(dup.message) && dup.rows === 3 && /^installed/i.test(dup.state), JSON.stringify(dup));

  // all
  await page.getByTestId('starter-install-all').click();
  check('Install all adds the rest, skips what is there, and every one passes the off-air check', await until(async () => /10 of 10 installed/.test(await summary()) && (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 10, 90_000, 400), `${await summary()} | ${await page.getByTestId('starter-message').innerText().catch(() => '')}`);
  check('installing put nothing on the picture: no effect pass in either window', (await passes(page)) === 0 && (await passes(projector)) === 0, `${await passes(page)} / ${await passes(projector)}`);

  // use one, restore it, remove another
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  await page.locator('[data-testid="fx-browser"] [data-testid^="fxb-x-"]', { hasText: 'Starter Posterize' }).getByRole('button', { name: /^Add Starter Posterize/ }).click();
  check('an installed effect joins the chain only when the operator adds it', await until(async () => (await passes(page)) === 1 && (await passes(projector)) === 1, 12_000, 150));
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('starter-pack-summary').click().catch(() => undefined);
  if (!(await pack().evaluate((el) => el.open))) await page.getByTestId('starter-pack-summary').click();
  await page.getByTestId('starter-restore-posterize').click();
  check('Restore original works while a chain is using the effect, and the chain keeps it', await until(async () => /restored to the original/.test(await page.getByTestId('starter-message').innerText().catch(() => '')), 8000, 200) && (await passes(page)) === 1 && (await passes(projector)) === 1);
  await page.getByTestId('starter-remove-mosaic').click();
  check('one effect can be removed on its own; the others and the chain stay', await until(async () => /9 of 10 installed/.test(await summary()) && (await passes(page)) === 1, 15_000, 300), await summary());

  // version tracking and persistence
  await page.evaluate(() => { const key = Object.keys(localStorage).find((k) => /sc5\.custom-effects/.test(k)); const list = JSON.parse(localStorage.getItem(key)); const r = list.find((x) => x.starter?.key === 'duotone'); r.starter.version = 0; localStorage.setItem(key, JSON.stringify(list)); });
  await page.reload(); await sleep(4000);
  await openBrowser();
  await page.getByTestId('starter-pack-summary').click();
  check('after a restart nine are still installed, and one installed from an older pack version is offered an update', /9 of 10 installed/.test(await summary()) && /update available \(installed v0\)/i.test(await page.getByTestId('starter-state-duotone').innerText()) && /Update/.test(await page.getByTestId('starter-restore-duotone').innerText()), await page.getByTestId('starter-state-duotone').innerText());
  await page.getByTestId('starter-restore-duotone').click();
  check('Update brings it to the current version', await until(async () => /installed \(v1\)/i.test(await page.getByTestId('starter-state-duotone').innerText()), 8000, 200));
  check('a removed effect can be installed again', await (async () => { await page.getByTestId('starter-install-mosaic').click(); return until(async () => /10 of 10 installed/.test(await summary()), 15_000, 300); })());
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-starterpack.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nstarter pack: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
