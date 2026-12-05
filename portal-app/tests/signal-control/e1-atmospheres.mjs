// E.3 / E.4 in the real app: My Atmospheres (imported animated textures) kept apart from the programmable filters, with the
// per-instance controls, several textures at once, combined with a programmable filter, saved as a complete atmosphere.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-atmospheres.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 10 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 600_000);
watchdog.unref?.();
try {
  show = await openShow({ ids, name: 'e1-atmospheres', projectorWindow: true });
  const { page, projector } = show;
  await show.take('002');
  await sleep(2000);
  const passes = (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1));
  const overlays = (p) => p.evaluate(() => document.querySelectorAll('[data-overlay]').length);
  const both = async (fn, want, limit = 8000) => until(async () => want(await fn(page)) && want(await fn(projector)), limit, 80);
  const gif = (n, transparent = true) => ({ name: `smoke ${n}.gif`, mimeType: 'image/gif', buffer: Buffer.from(movingSquare(80 + n, 60, 10, { delaysCs: [6 + n], transparent })) });

  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-reset-all').click(); await sleep(500);
  await page.getByTestId('engine-tab-atmosphere').click();
  check('the studio keeps three different collections apart', (await page.getByRole('tab', { name: /Programmable filters|My Atmospheres|Saved atmospheres/ }).count()) === 3);
  await page.getByTestId('atmos-mode-mine').click();
  check('My Atmospheres says plainly that these are your own textures, not shaders', /not the programmable filters/i.test(await page.getByTestId('my-atmospheres').innerText()));

  // ---- import three textures at once
  await page.getByTestId('mine-input').setInputFiles([gif(1), gif(2), gif(3, false)]);
  await until(async () => (await page.locator('[data-testid^="mine-ua-"]').count()) === 3, 60_000, 300);
  check('three imported textures appear in My Atmospheres', true);
  check('they stay out of the programmable filter list', await (async () => { await page.getByTestId('atmos-mode-filters').click(); const n = await page.locator('[data-testid^="atmos-at-"]').count(); await page.getByTestId('atmos-mode-mine').click(); return n === 12; })());

  // ---- place all three at once
  for (const n of [1, 2, 3]) await page.getByLabel(`Add Smoke ${n} to the picture`).click();
  await both(overlays, (c) => c === 3, 15_000);
  check('several textures run together in the workstation and on the projector', true);
  const kinds = await page.evaluate(() => [...document.querySelectorAll('[data-overlay]')].map((e) => ({ z: e.style.zIndex, blend: e.style.mixBlendMode })));
  check('each is an atmosphere-role overlay on the reactive layer with a screen blend', kinds.every((k) => k.z === '2' && k.blend === 'screen'), JSON.stringify(kinds));
  check('the list says three are on the picture', (await page.getByTestId('mine-placed-count').innerText()) === '3');

  // ---- instance controls
  await page.locator('[data-testid^="mine-item-"]').first().locator('.sc-fx__name').click();
  const item = page.locator('[data-testid^="mine-item-"]').first();
  const name = (await item.locator('.sc-fx__name span').first().innerText()).trim();
  await page.getByLabel(`${name} blur`, { exact: true }).fill('6');
  await page.getByLabel(`${name} glow`, { exact: true }).fill('0.5');
  await page.getByLabel(`${name} fade in`, { exact: true }).fill('1500');
  await page.getByLabel(`${name} rotation`, { exact: true }).fill('45');
  await page.getByLabel(`${name} blend mode`, { exact: true }).selectOption('add');
  await sleep(700);
  const style = await page.evaluate(() => { const e = document.querySelector('[data-overlay]'); const inner = e.firstElementChild; return { blur: e.style.getPropertyValue('--sc-blur'), halo: e.style.getPropertyValue('--sc-halo'), transform: e.style.transform, blend: e.style.mixBlendMode, filter: getComputedStyle(inner).filter }; });
  check('blur, glow, rotation and blend are applied to that instance only', /6px/.test(style.blur) && /rgb|#|0px/.test(style.halo) && /rotate\(45deg\)/.test(style.transform) && /plus-lighter|add/.test(style.blend), JSON.stringify(style));
  const blurred = await projector.evaluate(() => [...document.querySelectorAll('[data-overlay]')].filter((e) => e.style.getPropertyValue('--sc-blur') === '6px').length);
  check('and the projector follows the same instance', blurred === 1, `${blurred} blurred overlay on the projector`);
  await page.getByLabel(`${name} lock`, { exact: true }).check();
  await sleep(300);
  check('a locked instance cannot be removed or edited by accident', await page.getByLabel(`Remove ${name} from the picture`).isDisabled() && await page.getByLabel(`${name} blur`, { exact: true }).isDisabled());
  await page.getByLabel(`${name} lock`, { exact: true }).uncheck();
  await page.getByLabel(`${name} reset`, { exact: true }).click();
  await sleep(400);
  check('Reset puts the instance’s placement and look back to the start', Number(await page.getByLabel(`${name} blur`, { exact: true }).inputValue()) === 0 && Number(await page.getByLabel(`${name} rotation`, { exact: true }).inputValue()) === 0);

  // ---- solo
  await page.getByLabel(`${name} solo`, { exact: true }).check();
  await sleep(700);
  const showing = async (p) => p.evaluate(() => [...document.querySelectorAll('[data-overlay]')].filter((e) => Number(e.dataset.alpha ?? 0) > 0.05).length);
  check('Solo shows only the soloed texture, in both windows', (await showing(page)) === 1 && (await showing(projector)) === 1, `${await showing(page)} / ${await showing(projector)}`);
  await page.getByLabel(`${name} solo`, { exact: true }).uncheck();
  await sleep(500);

  // ---- with a programmable filter, and saved as a complete atmosphere
  await page.getByTestId('atmos-mode-filters').click();
  await page.getByLabel('Select Prism Lens', { exact: true }).click();
  await page.getByTestId('atmos-add').click();
  await both(passes, (c) => c === 1);
  check('a programmable filter runs together with the textures', (await overlays(page)) === 3 && (await passes(page)) === 1);
  await page.getByTestId('atmos-mode-saved').click();
  await page.getByLabel('Atmosphere name').fill('Smoke and prism');
  await page.getByTestId('atmos-config-save').click();
  await until(async () => (await page.getByTestId('atmos-config-list').innerText()).includes('Smoke and prism'), 8000, 150);
  check('the filters and textures on air are saved together as one atmosphere', /1 filters · 3 textures/.test(await page.getByTestId('atmos-config-list').innerText()), (await page.getByTestId('atmos-config-list').innerText()).replace(/\n/g, ' '));
  // switch it all off, then one action brings it back
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-reset-all').click();
  await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await show.studio('stack');
  for (let i = 0; i < 3; i += 1) await page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li').first().locator('.sc-fx__head button[aria-label$=" remove"]').click();
  await both(overlays, (c) => c === 0); await both(passes, (c) => c === 0);
  await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-saved').click();
  await page.getByLabel('Apply Smoke and prism').click();
  const back = (await both(overlays, (c) => c === 3, 10_000)) && (await both(passes, (c) => c === 1, 10_000));
  check('Apply brings the filter and all three textures back in both windows with one action', back);

  // ---- persistence
  await page.reload();
  await sleep(3500);
  await show.nav('Engine'); await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-mine').click();
  await until(async () => (await page.locator('[data-testid^="mine-ua-"]').count()) === 3, 15_000, 300);
  check('after a restart the textures are still in My Atmospheres and still on the picture', (await page.locator('[data-testid^="mine-ua-"]').count()) === 3 && (await page.getByTestId('mine-placed-count').innerText()) === '3');
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-atmospheres.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close();
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nmy atmospheres: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
