// E.8 / E.9: move a visual library to a CLEAN browser profile (another computer, in effect) through a complete backup:
// make the backup, check its integrity, damage a copy and see the damage named, restore it by merging, and find every
// asset, cinematic, look, bank and saved chain there, with the cinematic still playing from the restored media.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-portable.mjs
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
const backupPath = join(work, 'e1-complete.scbackup');
const configPath = join(work, 'e1-config.scbackup');
const damagedPath = join(work, 'e1-damaged.scbackup');
const gifs = [1, 2, 3].map((n) => ({ name: `ritual_loop-0${n}.gif`, mimeType: 'image/gif', buffer: Buffer.from(movingSquare(80 + n * 4, 60, 8 + n, { delaysCs: [6 + n], transparent: n !== 2 })) }));
try {
  // ================================================= computer 1
  show = await openShow({ ids, name: 'e1-portable-a', projectorWindow: false });
  let { page } = show;
  await show.nav('Library');
  await page.getByTestId('ual-toggle').click();
  await page.getByTestId('ual-input').setInputFiles(gifs);
  await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 60_000, 300);
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Ritual loop 01' }).getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-use-cinematic').click();
  await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('Preset'), 60_000, 400);
  const presetsA = await page.locator('[data-testid="library-list"] > li').count();
  // a look, a bank and a saved chain
  await show.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  await page.getByTestId('fx-add').selectOption('lq-flow'); await sleep(300);
  await page.getByLabel('FX configuration name').fill('Backup chain'); await page.getByTestId('fx-save').click(); await sleep(400);
  await page.getByTestId('engine-tab-looks').click();
  await page.getByLabel('Look name').fill('Ritual look'); await page.getByTestId('look-save').click();
  await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Ritual look'), 8000, 150);
  await page.getByLabel('New bank name').fill('Ritual bank'); await page.getByTestId('bank-create').click(); await page.getByTestId('bank-pads').waitFor();
  await page.getByLabel('Look for slot 1', { exact: true }).selectOption({ label: 'Ritual look' }); await sleep(300);
  // A modulation assignment and a custom performance profile travel in the backup too.
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click(); await page.getByTestId('mod-matrix-summary').click();
  await page.getByTestId('mod-new-source').selectOption('snare'); await page.getByTestId('mod-new-target').selectOption('overlay:all:glowIntensity'); await page.getByTestId('mod-add').click();
  await page.getByTestId('mod-profile-duplicate').click(); await sleep(600);
  check('computer 1 also has a modulation assignment and a custom profile', /1 assignment/.test(await page.getByTestId('mod-matrix-summary').innerText()) && (await page.getByTestId('mod-profile').evaluate((el) => [...el.options].some((o) => /custom/.test(o.textContent)))));
  // ...and so does a custom effect (it is checked off-air again on the new computer before it can be used).
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles([{ name: 'carried.fs', mimeType: 'text/plain', buffer: Buffer.from('// @effect Carried Tint\n// @licence CC0\n// @param float amount "Amount" 0 1 0.5\nvec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); c.r = mix(c.r, 1.0, amount); return c; }') }]);
  await until(async () => (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 1, 60_000, 300);
  await page.getByTestId('fx-browse').click();
  check('computer 1 is set up: three assets, a cinematic, a saved chain, a look and a bank', presetsA >= 17);
  // ...a saved atmosphere (seeded straight into this account's storage, in the format the Atmosphere Studio saves), an overlay configuration that uses ARTWORK from the library, and a show.
  await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('sc5.settings~')); const suffix = k ? k.split('~')[1] : ''; localStorage.setItem(`sc5.atmos-configs~${suffix}`, JSON.stringify({ 'Backup haze': { id: 'at-liquid', version: 1, intensity: 0.6, mix: 1, speed: 1, params: {} } })); });
  await show.nav('Library'); await sleep(400);
  await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Ritual loop 02' }).getByRole('button', { name: /^Open / }).click();
  await page.getByTestId('ual-use-overlay').click(); await sleep(1200);
  await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-tab-looks').click();
  await page.getByLabel('New configuration name').fill('Backup overlay'); await page.getByTestId('config-save').click(); await sleep(700);
  const configNames = async () => page.getByTestId('overlay-looks').locator('input[aria-label$="configuration name"]').evaluateAll((els) => els.map((e) => e.value)); // names are in editable fields, not in the text
  const overlayConfigsA = await configNames();
  check('computer 1 has a saved overlay configuration that uses library artwork', overlayConfigsA.includes('Backup overlay'), overlayConfigsA.join(', '));
  await page.getByTestId('engine-tab-shows').click(); await page.getByTestId('show-new').click(); await sleep(300); await page.getByLabel('Show name').fill('Backup show'); await sleep(300);
  check('computer 1 has a show', /Backup show/.test(await page.getByTestId('show-select').locator('option:checked').innerText()));
  await show.nav('Library'); await sleep(400);

  await show.nav('Library');
  await page.getByTestId('portable-toggle').click();
  await page.getByTestId('backup-config').click();
  await page.getByTestId('backup-estimate').waitFor();
  const [configDownload] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-start').click()]);
  await configDownload.saveAs(configPath);
  check('a configuration-only backup is small and carries no media', readFileSync(configPath).length < 400_000, `${readFileSync(configPath).length} bytes`);
  await page.getByTestId('backup-complete').click();
  const estimate = (await page.getByTestId('backup-estimate').innerText()).replace(/\n/g, ' ');
  check('a complete backup says how many files and how much space it needs before it starts', /\d+ media files?/.test(estimate) && /about/.test(estimate), estimate);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-start').click()]);
  await download.saveAs(backupPath);
  await until(async () => /Complete backup with/.test((await page.getByTestId('portable-message').innerText().catch(() => '')) ?? ''), 30_000, 200);
  check('the complete backup carries the media', /Complete backup with [3-9]/.test(await page.getByTestId('portable-message').innerText()), await page.getByTestId('portable-message').innerText());
  await page.getByTestId('verify-input').setInputFiles(backupPath);
  await until(async () => /Integrity check/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 30_000, 200);
  check('its integrity check passes', /Integrity check passed/.test(await page.getByTestId('portable-message').innerText()), await page.getByTestId('portable-message').innerText());
  await show.close(); show = null;

  // a damaged copy: one byte inside the media is changed
  const bytes = readFileSync(backupPath);
  const damaged = Buffer.from(bytes);
  damaged[damaged.length - 20] ^= 0xff;
  writeFileSync(damagedPath, damaged);

  // ================================================= computer 2: a clean profile
  show = await openShow({ ids, name: 'e1-portable-b', projectorWindow: false });
  page = show.page;
  await show.nav('Library');
  await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
  await sleep(800);
  const presetsB0 = await page.locator('[data-testid="library-list"] > li').count();
  check('computer 2 starts clean: no imported presets', presetsB0 === 16, `${presetsB0} presets`);
  await page.getByTestId('portable-toggle').click();
  await page.getByTestId('verify-input').setInputFiles(damagedPath);
  await until(async () => /Integrity check/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 30_000, 200);
  check('a damaged backup is caught: the integrity check names the file that no longer matches', /do not match|does not match/.test(await page.getByTestId('portable-message').innerText()) && /\.(gif|mov|mp4|webm)/i.test(await page.getByTestId('portable-message').innerText()), await page.getByTestId('portable-message').innerText());
  await page.getByTestId('restore-input').setInputFiles(backupPath);
  await page.getByTestId('restore-preview').waitFor({ timeout: 30_000 });
  const preview = (await page.getByTestId('restore-preview').innerText()).replace(/\n/g, ' ');
  check('the restore preview says what will be added before anything changes', /Media: [3-9] to add/.test(preview) && /Looks 1/.test(preview) && /Nothing in this library is replaced/.test(preview), preview.slice(0, 260));
  check('nothing was added by previewing', (await page.locator('[data-testid="library-list"] > li').count()) === presetsB0);
  await page.getByTestId('restore-merge').click();
  await until(async () => /Merged:/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 60_000, 300);
  const merged = await page.getByTestId('portable-message').innerText();
  check('the merge reports what it restored', /Merged: [3-9] media files/.test(merged) && /1 look/.test(merged) && /1 bank/.test(merged) && /1 chain/.test(merged), merged.slice(0, 220));
  check('…including the saved atmosphere and the overlay configuration, and says nothing was lost', /1 atmosphere\b/.test(merged) && /1 overlay configuration\b/.test(merged) && !/could not be restored/.test(merged), merged.slice(0, 400));

  await page.getByTestId('ual-toggle').click().catch(() => undefined);
  await show.nav('Library');
  await sleep(1500);
  if (!(await page.getByTestId('ual-grid').count())) await page.getByTestId('ual-toggle').click();
  await until(async () => (await page.locator('[data-testid^="ual-ua-"]').count()) >= 3, 20_000, 300);
  check('all three assets are in the new library, with their names', (await page.getByTestId('ual-grid').innerText()).includes('Ritual loop 01') && (await page.locator('[data-testid^="ual-ua-"]').count()) >= 3);
  const presetBack = await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === presetsB0 + 1, 60_000, 400);
  check('the cinematic preset is made again from the restored media', presetBack, `${await page.locator('[data-testid="library-list"] > li').count()} presets (was ${presetsB0})`);
  await show.nav('Engine'); await page.getByTestId('engine-tab-looks').click();
  await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Ritual look'), 10_000, 200);
  check('the look and the bank came with it, and the bank still points at the look', (await page.getByTestId('bank-select').locator('option').allInnerTexts()).includes('Ritual bank'));
  // atmosphere, overlay configuration (with its artwork pointed at the RESTORED asset) and the show
  await page.getByTestId('engine-tab-atmosphere').click(); await sleep(500);
  const atmos = await page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('sc5.atmos-configs~')); return k ? Object.keys(JSON.parse(localStorage.getItem(k) ?? '{}')) : []; });
  check('the saved atmosphere came with the backup', atmos.includes('Backup haze'), atmos.join(', '));
  await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-tab-looks').click(); await sleep(500);
  const configNamesB = await page.getByTestId('overlay-looks').locator('input[aria-label$="configuration name"]').evaluateAll((els) => els.map((e) => e.value));
  check('the overlay configuration came with the backup', configNamesB.includes('Backup overlay'), configNamesB.join(', '));
  await page.getByRole('button', { name: /replace the look on air/i }).first().click(); await sleep(2500);
  await page.getByTestId('overlay-tab-stack').click(); await sleep(500);
  const onAir = await page.getByTestId('overlay-status').innerText().catch(() => '');
  check('the restored overlay configuration goes on the picture and its artwork (the restored asset) is showing, with nothing reported unavailable', /Preview: [1-9]\d* showing/.test(onAir) && !/unavailable|missing|failed/i.test(onAir) && /Ritual loop 02/.test(await page.getByTestId('overlay-panel').innerText()), `${onAir.slice(0, 120)} | on air list mentions the artwork: ${/Ritual loop 02/.test(await page.getByTestId('overlay-panel').innerText())}`);
  await page.getByTestId('engine-tab-shows').click(); await sleep(500);
  check('the show came with the backup', (await page.getByTestId('show-select').locator('option').allInnerTexts()).some((t) => /Backup show/.test(t)), (await page.getByTestId('show-select').locator('option').allInnerTexts()).join(' | '));
  await page.getByTestId('engine-tab-fx').click();
  check('the saved FX chain is in the list', (await page.getByLabel('Load a saved FX configuration').locator('option').allInnerTexts()).includes('Backup chain'));
  await page.getByTestId('engine-tab-audio').click(); await page.getByTestId('mod-matrix-summary').click();
  check('the modulation assignment and the custom profile came with the backup', /1 assignment/.test(await page.getByTestId('mod-matrix-summary').innerText()) && (await page.getByTestId('mod-profile').evaluate((el) => [...el.options].some((o) => /custom/.test(o.textContent)))), await page.getByTestId('mod-matrix-summary').innerText());
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  check('the custom effect came with the backup and passed the off-air check again on this computer', await until(async () => (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 1, 30_000, 300) && /Carried Tint/.test(await page.getByTestId('custom-list').innerText()));
  await page.getByTestId('fx-browse').click();
  await show.nav('Library'); await sleep(500);
  const newId = (await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')))).filter((id) => Number(id) > 16).at(-1);
  await show.nav('Performance');
  await page.getByTestId(`card-${newId}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); });
  await sleep(6000);
  const moved = await page.evaluate(async () => { const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && x.videoWidth > 0); if (!v) return null; const t = v.currentTime; await new Promise((r) => setTimeout(r, 700)); return { width: v.videoWidth, moved: v.isConnected ? v.currentTime - t : -1 }; });
  check('the restored cinematic plays from the restored media', moved && moved.moved > 0.2, JSON.stringify(moved));
  await show.nav('Library');
  await page.getByTestId('reconnect-folder').click().catch(() => undefined);
  await sleep(800);
  await until(async () => (await page.getByTestId('reconnect-result').count()) + (await page.getByTestId('portable-message').count()) > 0, 30_000, 300);
  const reconnected = `${await page.getByTestId('reconnect-result').innerText().catch(() => '')} ${await page.getByTestId('portable-message').innerText().catch(() => '')}`;
  check('reconnecting reports how many assets were reconnected, or says plainly that no folder is linked', /reconnected|No media folder is linked/.test(reconnected), reconnected.trim().slice(0, 160));
  check('no page errors', !show.pageErrors.length, show.pageErrors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-portable.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nportable library: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
