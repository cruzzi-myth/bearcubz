// CINEMATIC VARIATIONS through the operator screen, with real media files (two real MP4 clips and a GIF): attach several to a cinematic made from a
// real file, count them, list them, play each on the projector, switch, rename, reload, restart the browser, back up and restore to a clean profile,
// and use them from Show Builder cues. (The Director's choice of a variation is a separate test: e1-director-kinds.mjs.)
//   SC_BASE SC_SHOW_FOLDER SC_LIBRARY SC_FIXTURES SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-variations.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { movingSquare } from './gif-make.mjs';

const { work } = env();
const FIX = process.env.SC_FIXTURES;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 15 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 900_000);
watchdog.unref?.();
const rowText = async (page, id) => ((await page.getByTestId(`library-${id}`).textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ');
const countOf = async (page, id) => Number(/(\d+) variations?/.exec(await rowText(page, id))?.[1] ?? 0);
const files = [
  { name: 'clip_alpha.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-a.mp4')) },
  { name: 'clip_beta.mp4', mimeType: 'video/mp4', buffer: readFileSync(join(FIX, 'test-clip-b.mp4')) },
  { name: 'loop_gamma.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 10, { delaysCs: [8] })) },
];
/** The variations of a preset in order (id, state, label, on air), read from the open Manage panel. */
const manage = async (page, id) => {
  const row = page.getByTestId(`library-${id}`);
  if ((await row.getAttribute('data-open')) !== 'yes') await row.getByRole('button', { name: /^Manage / }).click();
  await row.locator('[data-testid="variation"]').first().waitFor({ timeout: 15_000 });
  return row.locator('[data-testid="variation"]').evaluateAll((li) => li.map((e) => ({ id: e.dataset.variation, state: e.dataset.state, onAir: e.classList.contains('is-on-air'), label: e.querySelector('input.sc-var__label')?.value ?? '' })));
};
/** What the projector is actually playing: the videos that are running (duration, size). */
const playing = async (projector) => {
  await sleep(2500);
  return projector.evaluate(() => [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && !v.paused && v.duration < 60).map((v) => {
    const c = document.createElement('canvas'); c.width = 8; c.height = 4; const g = c.getContext('2d'); g.drawImage(v, 0, 0, 8, 4);
    const px = g.getImageData(0, 0, 8, 4).data; const avg = [0, 1, 2].map((k) => { let n = 0; for (let i = k; i < px.length; i += 4) n += px[i]; return Math.round(n / 32 / 16); });
    return { d: Math.round(v.duration * 10) / 10, w: v.videoWidth, h: v.videoHeight, t: Math.round(v.currentTime * 10) / 10, colour: avg.join('.'), bytes: v.currentSrc.length };
  }));
};
/** Make the i-th variation the one the preset plays, then send the preset to the projector. */
const useNth = async (page, id, i) => {
  const row = page.getByTestId(`library-${id}`);
  await row.locator('[data-testid="variation"]').nth(i).getByRole('button', { name: 'Use', exact: true }).click().catch(() => undefined); await sleep(300);
  await row.getByRole('button', { name: /^Send to program/ }).click().catch(() => undefined);
};
let made = '';
try {
  const profileDir = join(work, 'var-profile');
  show = await openShow({ ids, name: 'e1-variations', projectorWindow: true, profileDir, keepProfile: true });
  let { page, projector } = show;
  await show.nav('Library'); await page.getByTestId('ual-toggle').click(); await page.getByTestId('ual-input').setInputFiles(files); await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 120_000, 300);
  const open = async (name) => page.locator('[data-testid^="ual-ua-"]', { hasText: name }).getByRole('button', { name: /^Open / }).click();
  await open('clip alpha'); await page.getByTestId('ual-use-cinematic').click();
  await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('Preset'), 60_000, 400);
  made = /preset (\d{3})/i.exec(await page.getByTestId('ual-usage').innerText())?.[1] ?? '';
  check('a cinematic is made from a real MP4', /^\d{3}$/.test(made) && (await countOf(page, made)) === 1, `preset ${made}`);
  const said = [];
  for (const n of ['clip beta', 'loop gamma']) {
    await open(n); await page.getByLabel('Preset that gets the variation').selectOption(made); await page.getByTestId('ual-use-variation').click();
    await until(async () => /Added as a variation/.test(await page.getByTestId('ual-message').innerText().catch(() => '')), 30_000, 300);
    await until(async () => (await countOf(page, made)) === said.length + 2, 20_000, 300);
    said.push(await countOf(page, made));
  }
  check('attaching two more files through the screen: the row counts 2 then 3 variations', said.join(',') === '2,3', said.join(','));
  await open('clip beta'); await page.getByLabel('Preset that gets the variation').selectOption(made); await page.getByTestId('ual-use-variation').click(); await sleep(2500);
  check('the same file attached again is not counted twice', (await countOf(page, made)) === 3, await page.getByTestId('ual-message').innerText().catch(() => ''));
  await page.getByTestId('ual-toggle').click().catch(() => undefined);

  // ---- every variation is listed and can be played; the projector really shows a different file each time
  await show.nav('Library');
  let list = await manage(page, made);
  check('the Manage list shows all three variations, none broken', list.length === 3 && list.every((v) => !['missing', 'broken', 'needs-permission'].includes(v.state)), JSON.stringify(list.map((v) => [v.label, v.state])));
  const shown = [];
  for (let i = 0; i < 3; i += 1) {
    await useNth(page, made, i); await sleep(500);
    list = await manage(page, made);
    shown.push({ onAir: list.map((v) => (v.onAir ? 1 : 0)).join(''), vids: await playing(projector) });
  }
  console.log('  on air and playing, variation by variation:', JSON.stringify(shown));
  check('each variation in turn goes on air, exactly one at a time', shown.map((s) => s.onAir).join(',') === '100,010,001', shown.map((s) => s.onAir).join(' > '));
  const sigs = shown.map((s) => JSON.stringify(s.vids.map((v) => [v.d, v.w, v.h, v.colour])));
  check('the projector plays a DIFFERENT file for each variation (length and size differ) and it is running', new Set(sigs).size === 3 && shown.every((s) => s.vids.length >= 1), sigs.join(' | '));
  await useNth(page, made, 0); await sleep(400);
  const back = (await manage(page, made)).map((v) => (v.onAir ? 1 : 0)).join('');
  check('switching back to the first variation works', back === '100', back);

  // ---- rename
  const label2 = page.getByLabel('Label of variation 2');
  await label2.fill('Beta take'); await label2.press('Enter'); await label2.blur(); await sleep(600);
  list = await manage(page, made);
  check('a variation can be renamed', list[1].label === 'Beta take', list.map((v) => v.label).join(' | '));

  // ---- reload, then restart the browser
  const before = { labels: list.map((v) => v.label), active: list.map((v) => (v.onAir ? 1 : 0)).join('') };
  await page.reload(); await sleep(4000); await show.nav('Library'); await sleep(1500);
  list = await manage(page, made);
  check('after a reload: same count, names and active variation', (await countOf(page, made)) === 3 && list.map((v) => v.label).join('|') === before.labels.join('|') && list.map((v) => (v.onAir ? 1 : 0)).join('') === before.active, `${await countOf(page, made)} ${list.map((v) => v.label)}`);
  await show.close(); show = null;
  show = await openShow({ ids, name: 'e1-variations', projectorWindow: true, profileDir, keepProfile: true });
  ({ page, projector } = show);
  await show.nav('Library'); await page.getByTestId(`library-${made}`).waitFor({ timeout: 60_000 }); await sleep(2000);
  list = await manage(page, made);
  check('after restarting the browser: same count and names, no file missing', (await countOf(page, made)) === 3 && list.map((v) => v.label).join('|') === before.labels.join('|') && list.every((v) => !['missing', 'broken', 'needs-permission'].includes(v.state)), `${await countOf(page, made)} ${JSON.stringify(list.map((v) => v.state))}`);
  const sigsAfter = [];
  for (let i = 0; i < 3; i += 1) { await useNth(page, made, i); await sleep(400); sigsAfter.push(JSON.stringify((await playing(projector)).map((v) => [v.d, v.w, v.h, v.colour]))); }
  check('after the restart each variation still plays its own file', new Set(sigsAfter).size === 3, sigsAfter.join(' | '));

  // ---- Show Builder: two cues of the SAME cinematic with different variations
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click(); await page.getByTestId('show-new').click(); await sleep(400);
  await page.getByTestId('cue-add').click(); await sleep(400);
  const nCues = await page.locator('[data-testid^="show-block-"]').count();
  const picked = [];
  for (let i = 0; i < Math.min(nCues, 2); i += 1) {
    await page.getByTestId(`show-block-${i}`).click(); await sleep(300);
    await page.getByTestId('cue-preset').selectOption(made); await sleep(300);
    const sel = page.getByTestId('cue-variation');
    const opts = await sel.locator('option').evaluateAll((o) => o.map((x) => ({ v: x.value, t: x.textContent })));
    await sel.selectOption(opts[i === 0 ? 2 : 3]?.v ?? opts[opts.length - 1].v); await sleep(300);
    picked.push({ options: opts.map((o) => o.t), chose: await sel.inputValue() });
  }
  console.log('  Show Builder variation selector:', JSON.stringify(picked[0]?.options));
  check('the Show Builder cue selector lists every variation (and "its active variation")', picked.length === 2 && picked[0].options.length === 4 && picked[0].options.includes('Beta take'), JSON.stringify(picked[0]?.options));
  check('two cues of the same cinematic hold two different variations', picked.length === 2 && picked[0].chose && picked[1].chose && picked[0].chose !== picked[1].chose, picked.map((p) => p.chose).join(' / '));
  const wanted = picked.map((p) => p.chose);
  await page.getByTestId('show-start').click(); await sleep(2500);
  const first = await playing(projector);
  check('starting the show plays the FIRST cue’s variation on the projector (the second clip, “Beta take”)', first.some((v) => v.d === 12 && v.w === 1280 && v.colour === '7.7.8') && !first.some((v) => v.w === 96), JSON.stringify(first.map((v) => [v.d, v.w, v.colour])));
  await page.getByTestId('show-next').click(); await sleep(1500);
  const second = await playing(projector);
  check('the next cue plays the SECOND cue’s variation (the picture “Loop gamma”)', second.some((v) => v.w === 96 && v.h === 72), JSON.stringify(second.map((v) => [v.d, v.w, v.colour])));
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click(); await page.getByTestId('show-stop').click().catch(() => undefined); await sleep(500);
  await page.getByLabel('Show name').fill('Variation show'); await sleep(400);

  // ---- portable backup, restored into a clean profile
  await show.nav('Library'); await page.getByTestId('portable-toggle').click(); await page.getByTestId('backup-complete').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-start').click()]);
  const backupPath = join(work, 'variations.scbackup'); await download.saveAs(backupPath);
  await until(async () => /Complete backup with/.test((await page.getByTestId('portable-message').innerText().catch(() => '')) ?? ''), 60_000, 300);
  check('a complete backup of the cinematic and its variations is made', /Complete backup with/.test(await page.getByTestId('portable-message').innerText()), (await page.getByTestId('portable-message').innerText()).slice(0, 120));
  await show.close(); show = null;
  show = await openShow({ ids, name: 'e1-variations-b', projectorWindow: true });
  ({ page, projector } = show);
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(800);
  const presetsB0 = await page.locator('[data-testid="library-list"] > li').count();
  await page.getByTestId('portable-toggle').click(); await page.getByTestId('restore-input').setInputFiles(backupPath); await page.getByTestId('restore-preview').waitFor({ timeout: 30_000 });
  await page.getByTestId('restore-merge').click();
  await until(async () => /Merged:/.test(await page.getByTestId('portable-message').innerText().catch(() => '')), 90_000, 300);
  const restored = await until(async () => (await page.locator('[data-testid="library-list"] > li').count()) === presetsB0 + 1, 90_000, 400);
  const newId = restored ? (await page.locator('[data-testid="library-list"] > li').last().getAttribute('data-testid')).replace('library-', '') : '';
  console.log('  restored:', (await page.getByTestId('portable-message').innerText()).replace(/\s+/g, ' ').slice(0, 220), '| new preset', newId);
  await sleep(2500);
  check('on a clean profile the restore brings back the cinematic with ALL THREE variations', restored && (await countOf(page, newId)) === 3, `${newId}: ${(await rowText(page, newId)).slice(-40)}`);
  list = restored ? await manage(page, newId) : [];
  check('…with the renamed label and every file ready', list.length === 3 && list.some((v) => v.label === 'Beta take') && list.every((v) => !['missing', 'broken'].includes(v.state)), JSON.stringify(list.map((v) => [v.label, v.state])));
  const sig2 = [];
  for (let i = 0; i < 3 && restored; i += 1) { await useNth(page, newId, i); sig2.push(JSON.stringify((await playing(projector)).map((v) => [v.d, v.w, v.h, v.colour]))); }
  check('…and each restored variation plays a different file on the projector', new Set(sig2).size === 3, sig2.join(' | '));
  await show.nav('Engine'); await page.getByTestId('engine-tab-shows').click(); await sleep(500);
  const shows = await page.getByTestId('show-select').locator('option').allInnerTexts();
  check('the show with the variation cues came back with the backup', shows.some((t) => /Variation show/.test(t)), shows.join(' | '));
  if (shows.some((t) => /Variation show/.test(t))) {
    await page.getByTestId('show-select').selectOption({ label: shows.find((t) => /Variation show/.test(t)) }); await sleep(500);
    const sels = [];
    for (let i = 0; i < 2; i += 1) { await page.getByTestId(`show-block-${i}`).click(); await sleep(300); sels.push(await page.getByTestId('cue-variation').evaluate((e) => e.options[e.selectedIndex]?.textContent ?? '')); }
    check('its cues still name two different variations, by name, in the restored library', sels.length >= 2 && sels[0] && sels[1] && sels[0] !== sels[1], JSON.stringify(sels));
  }
} catch (error) { check('the test ran to the end', false, error.message); } finally {
  await show?.close().catch(() => undefined); await cleanup().catch(() => undefined);
}
const failed = results.filter((r) => !r.ok);
console.log(`\nvariations: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
