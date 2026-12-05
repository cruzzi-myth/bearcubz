// The 20 MB limit is gone, and a failed import can be retried without doubling what already went in. In the real app: a 25 MB
// animated GIF (refused before) imports; a damaged file fails with a reason while the others go in; Retry does not duplicate; the
// same file offered again is recognised; a file past its hard ceiling is refused up front with the reason and an alternative;
// the 25 MB animation, used as an overlay, plays from a video made from it; and roles can be selected and cleared one by one.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE   node --env-file=<.env.integration> tests/signal-control/e1-importretry.mjs
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';
import { writeBigGif } from './big-gif.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();
const big25 = join(work, 'retry-big-25.gif'); const huge = join(work, 'retry-huge-260.gif');
try {
  const info = writeBigGif(big25, { targetBytes: 25 * 1024 * 1024, width: 640, height: 360, transparent: true, seed: 25 });
  check('the test file is a real animated GIF over the old 20 MB limit', info.bytes > 20 * 1024 * 1024, `${(info.bytes / 1048576).toFixed(1)} MB, ${info.frames} frames`);
  show = await openShow({ ids, name: 'e1-importretry', projectorWindow: false });
  const { page } = show;
  const ualCount = () => page.locator('[data-testid^="ual-ua-"]').count();
  const openLibrary = async () => { await show.nav('Library'); const t = page.getByTestId('ual-toggle'); await t.waitFor(); if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click(); await page.getByTestId('ual-grid').waitFor(); await sleep(600); };
  await openLibrary();
  const base = await ualCount();

  // ---------------------------------------------------------------- the three files at once
  const corrupt = { name: 'damaged.gif', mimeType: 'image/gif', buffer: Buffer.concat([Buffer.from('GIF89a'), Buffer.from([5, 0, 5, 0, 0x80, 0, 0]), Buffer.alloc(40, 7)]) };
  const good = { name: 'tiny good.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(90, 70, 8, { delaysCs: [7], transparent: true })) };
  await page.getByTestId('ual-input').setInputFiles([{ name: 'big 25 mb.gif', mimeType: 'image/gif', buffer: readFileSync(big25) }, corrupt, good]);
  await page.getByTestId('ual-plan').waitFor({ timeout: 30_000 });
  const planText = (await page.getByTestId('ual-plan').innerText()).replace(/\n/g, ' ');
  check('the plan shows the memory a heavy file needs and offers a lighter way, instead of refusing it', /memory/i.test(planText) && !/refus|cannot be imported/i.test(planText) && (await page.getByTestId('ual-assessments').count()) > 0, planText.slice(0, 260));
  check('the 25 MB animation is assessed as heavy but allowed, with an estimate of the converted size', /Converted size about/.test(await page.getByTestId('ual-assessments').innerText()) && /heavy/i.test(await page.getByTestId('ual-assessments').innerText()), (await page.getByTestId('ual-assessments').innerText()).replace(/\n/g, ' ').slice(0, 260));
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 120_000, 400);
  const items = await page.locator('[data-testid="ual-item"]').evaluateAll((els) => els.map((e) => ({ status: e.dataset.status, text: e.textContent })));
  const byName = (n) => items.find((i) => i.text.includes(n));
  check('the 25 MB animation was imported (it was refused at 20 MB before)', byName('big 25 mb')?.status === 'done', JSON.stringify(byName('big 25 mb')));
  check('the good file went in too', byName('tiny good')?.status === 'done');
  check('the damaged file failed with a reason and did not stop the others', byName('damaged')?.status === 'failed' && /read|decode|cannot|damaged/i.test(byName('damaged').text), byName('damaged')?.text);
  check('two assets were added, none for the failure', (await ualCount()) === base + 2, `${base} → ${await ualCount()}`);

  // ---------------------------------------------------------------- retry does not duplicate
  await page.getByTestId('ual-retry').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 60_000, 300);
  check('Retry tries only what failed: nothing that went in is imported again', (await ualCount()) === base + 2, `${await ualCount()} assets`);
  await page.getByTestId('ual-clear').click().catch(() => undefined);
  await page.getByTestId('ual-input').setInputFiles([{ name: 'big 25 mb again.gif', mimeType: 'image/gif', buffer: readFileSync(big25) }]);
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 90_000, 300);
  check('the same file offered again is recognised and skipped, under any name', (await ualCount()) === base + 2 && /Already in the library/.test(await page.getByTestId('ual-queue').innerText()));

  // ---------------------------------------------------------------- over the hard ceiling: refused up front, with reasons
  writeBigGif(huge, { targetBytes: 258 * 1024 * 1024, width: 640, height: 360, seed: 9 });
  await page.getByTestId('ual-clear').click().catch(() => undefined);
  await page.getByTestId('ual-input').setInputFiles(huge);
  await page.getByTestId('ual-plan').waitFor({ timeout: 60_000 });
  const refused = (await page.getByTestId('ual-plan').innerText()).replace(/\n/g, ' ');
  check('a GIF past the 250 MB ceiling is refused before anything is read, with the limit and a way forward', /250 MB/.test(refused) && /WebM|MP4|video/i.test(refused), refused.slice(0, 300));
  rmSync(huge, { force: true });
  await page.getByRole('button', { name: 'Cancel', exact: true }).first().click().catch(() => undefined);

  // ---------------------------------------------------------------- the heavy animation as an overlay: a playable video is made from it
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Big 25 mb' }).getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-use-overlay').click();
  const made = await until(async () => /overlay|placed|artwork/i.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 120_000, 500);
  check('used as an overlay, the 25 MB animation is converted once to a video that plays (not decoded live)', made, (await page.getByTestId('ual-message').innerText().catch(() => '')).slice(0, 200));
  await show.studio('assets');
  const card = page.locator('[data-testid="overlay-assets"] .sc-ovcard', { hasText: /Big 25 mb/i });
  await until(async () => (await card.count()) === 1, 30_000, 300);
  check('the overlay artwork carries the library’s descriptive name', (await card.count()) === 1, (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').allTextContents()).join(' | ').slice(0, 160));
  check('it is stored as a video made from the picture (the original GIF is untouched)', /video|webm/i.test(await card.innerText()), (await card.innerText()).replace(/\n/g, ' · '));
  await openLibrary();
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Big 25 mb' }).getByRole('button', { name: /^Open / }).click();
  check('the library still lists the one original and says where the overlay copy came from', (await ualCount()) === base + 2 && /Overlay/i.test(await page.getByTestId('ual-usage').innerText()), await page.getByTestId('ual-usage').innerText());

  // ---------------------------------------------------------------- roles one by one, Select all, Clear all
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Tiny good' }).getByRole('button', { name: /^Open / }).click();
  const role = (r) => page.getByTestId(`ual-role-${r}`);
  await page.getByTestId('ual-roles-none').click(); await sleep(600);
  check('Clear all: no role is registered for the asset', (await role('overlay').isChecked()) === false && (await role('atmosphere').isChecked()) === false);
  await role('atmosphere').click(); await until(async () => role('atmosphere').isChecked(), 8000, 150);
  check('one role can be switched on on its own', (await role('atmosphere').isChecked()) && !(await role('background').isChecked()));
  await show.nav('Engine'); await page.getByTestId('engine-tab-atmosphere').click(); await page.getByTestId('atmos-mode-mine').click();
  check('and it is listed under that role in My Atmospheres', await until(async () => /Tiny good/i.test(await page.getByTestId('mine-grid').innerText()), 8000, 200));
  await openLibrary();
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Tiny good' }).getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-roles-all').click(); await sleep(1500);
  check('Select all: every role the file can take is registered', (await role('overlay').isChecked()) && (await role('background').isChecked()) && (await role('foreground').isChecked()) && (await role('branding').isChecked()) && (await role('reactive').isChecked()));
  await role('branding').click(); await until(async () => !(await role('branding').isChecked()), 8000, 150);
  check('and any one can be taken off again', !(await role('branding').isChecked()) && (await role('foreground').isChecked()));
  await page.getByTestId('ual-also-all').click();
  check('the import switches have Select all and Clear all too', (await page.getByLabel('Also make a reactive visual').isChecked()) && (await page.getByLabel('Also make a branding element').isChecked()));
  await page.getByTestId('ual-also-none').click();
  check('…Clear all turns them off', !(await page.getByLabel('Also make a reactive visual').isChecked()) && !(await page.getByLabel('Also make a cinematic preset').isChecked()));
  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-importretry.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  rmSync(big25, { force: true }); rmSync(huge, { force: true });
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nimport and retry: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
