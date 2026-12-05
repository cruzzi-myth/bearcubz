// Preset library, artist self-service and permission management, demonstrated in a VISIBLE Google Chrome against the
// running local copy and the DEV project. Like access-demo.mjs, `press` only clicks what a person could click, and files
// are chosen through the chooser that the visible control opens. Needs migrations 20261129120000 and 20261130180000.
//
//   node --env-file=<path>/.env.integration tests/signal-control/library-demo.mjs <screenshot dir> <work dir>
//   SC_NEO (neotokyo.mov, only read), SC_DEMO_VIDEO (video for SC-017, only read), SC_SMALL_VIDEO (a tiny clip),
//   SC_NEO_THUMB (016.jpg), SC_BASE (default http://localhost:4477/portal), SC_HEADLESS=1.
//   SC_WITHOUT_MIGRATION=1: for a database without 20261130180000. The permission screen and cloud sharing are then
//   reported as NOT RUN, and the artist is granted by a temporary row that is removed afterwards.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createIdentities, destroy, service } from '../integration/signal-control-identities.mjs';

// No default: a test must never be pointed at the owner's own installation (localhost:4477) by accident. Give a scratch address.
if (!process.env.SC_BASE || /:4477\b/.test(process.env.SC_BASE)) throw new Error('Set SC_BASE to a scratch server (not localhost:4477, the owner’s installation).');
const BASE = process.env.SC_BASE;
const [SHOTS, WORK] = process.argv.slice(2);
if (!SHOTS || !WORK) throw new Error('usage: library-demo.mjs <screenshot dir> <work dir>');
const { SC_NEO: NEO, SC_DEMO_VIDEO: VIDEO, SC_SMALL_VIDEO: SMALL, SC_NEO_THUMB: NEO_THUMB } = process.env;
if (!NEO || !VIDEO || !SMALL || !NEO_THUMB) throw new Error('Set SC_NEO, SC_DEMO_VIDEO, SC_SMALL_VIDEO and SC_NEO_THUMB');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(WORK, { recursive: true });
const headless = process.env.SC_HEADLESS === '1';
const migrated = process.env.SC_WITHOUT_MIGRATION !== '1';
const notRun = (what) => console.log('NOT RUN', what);

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log('PASS', name); }
  else { failed += 1; console.log('FAIL', name, String(detail).slice(0, 400)); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => false);
    if (v) return v;
    if (Date.now() > end) return false;
    await sleep(200);
  }
};
const profiles = new Set();
let live = null;
async function open(profile) {
  const dir = join(WORK, `profile-${profile}`);
  if (!profiles.has(dir)) { rmSync(dir, { recursive: true, force: true }); profiles.add(dir); }
  const context = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless, acceptDownloads: true, viewport: headless ? { width: 1920, height: 930 } : null, args: ['--start-maximized'] });
  const page = context.pages()[0] ?? (await context.newPage());
  live = { context, page };
  return live;
}
async function press(page, locator, name, { scrollList = false } = {}) {
  await locator.waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(500);
  if (scrollList) await locator.scrollIntoViewIfNeeded(); // only for items inside a scrolling list
  const at = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return { x, y, inside: r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5, uncovered: top === el || el.contains(top) };
  });
  if (!at.inside || !at.uncovered) throw new Error(`${name} cannot be pressed by a person: ${JSON.stringify(at)}`);
  await page.mouse.click(at.x, at.y);
}
/** Presses the visible control that opens a file chooser, then answers the chooser. */
async function choose(page, control, files, name) {
  const chooser = page.waitForEvent('filechooser', { timeout: 20_000 });
  await press(page, control, name, { scrollList: true });
  await (await chooser).setFiles(files);
}
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const noticeClose = async (page) => { const close = page.locator('.sc-notice button').first(); if (await close.count()) await close.click().catch(() => undefined); };
const tab = (page, name) => press(page, page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }), `${name} tab`);
const workstation = (page) => until(async () => (await page.getByTestId('signal-control').count()) === 1, 40_000);
const openRow = async (page, id) => {
  const row = page.getByTestId(`library-${id}`);
  await row.waitFor();
  if ((await row.getAttribute('data-open')) !== 'yes') await press(page, row.getByRole('button', { name: /^Manage / }), `manage ${id}`, { scrollList: true });
  return row;
};
const statusOf = (page, id) => page.getByTestId(`library-status-${id}`).innerText();
const ready = (page, id) => until(async () => /Video ready/.test(await statusOf(page, id)), 180_000);
const hasArt = (page, id) => until(async () => page.getByTestId(`card-${id}`).locator('img').first().evaluate((i) => i.complete && i.naturalWidth > 100), 60_000);
const cardText = (page, id) => page.getByTestId(`card-${id}`).innerText();
const showCard = async (page, id) => { await page.getByTestId(`card-${id}`).scrollIntoViewIfNeeded(); await sleep(500); };
const savedSets = async (page) => {
  await page.getByTestId('set-load').waitFor({ timeout: 30_000 });
  await sleep(500);
  return page.getByTestId('set-load').locator('option').allInnerTexts();
};
const presetOptions = (page) => page.getByLabel('Visual preset').first().locator('option').allInnerTexts();
const addPreset = async (page, name, { number, category } = {}, shotName) => {
  await press(page, page.getByTestId('add-preset'), '+ Add preset');
  await page.getByLabel('New preset name').fill(name);
  await until(async () => /^\d{1,3}$/.test(await page.getByLabel('New preset number').inputValue()));
  if (number) await page.getByLabel('New preset number').fill(number);
  if (category) await page.getByLabel('New preset category').fill(category);
  const suggested = await page.getByLabel('New preset number').inputValue();
  await sleep(600);
  if (shotName) await shot(page, shotName);
  await press(page, page.getByTestId('create-preset'), 'Create preset');
  await page.getByTestId(`library-${suggested.padStart(3, '0')}`).waitFor();
  return suggested.padStart(3, '0');
};

const { identities, manifest } = await createIdentities(join(WORK, 'library-demo-manifest.json'));
const linkFor = async (role) => {
  const made = await service.auth.admin.generateLink({ type: 'magiclink', email: identities[role].email });
  if (made.error) throw new Error(`link: ${made.error.message}`);
  return `${BASE}/?token_hash=${made.data.properties.hashed_token}&type=magiclink`;
};
const signIn = async (page, role) => {
  await page.goto(await linkFor(role));
  await press(page, page.getByTestId('confirm-sign-in-link-button'), `${role}: Continue to Signal Portal`);
  await until(async () => /\/(dashboard|artist|signal-control)$/.test(new URL(page.url()).pathname), 40_000);
};
const enterWorkstation = async (page) => {
  await press(page, page.getByTestId('signal-control-nav'), 'SIGNAL CONTROL in the top navigation');
  return workstation(page);
};
const leaveAndSignOut = async (page) => {
  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'Return to Signal Portal');
  await press(page, page.getByRole('button', { name: 'Sign Out' }).first(), 'Sign Out');
  await sleep(2500);
};

try {
  // =====================================================================================================
  // 1. The administrator's preset library
  // =====================================================================================================
  let { page } = await open('main');
  await signIn(page, 'admin');
  check('administrator enters Signal Control from the top navigation', await enterWorkstation(page));
  await sleep(2000);
  check('the library has the 16 official presets, and no added ones', (await page.locator('[data-testid^="card-"]').count()) === 16 && (await page.locator('[data-testid^="rail-"]').count()) === 16);
  await showCard(page, '016');
  check('before its video is linked, SC-016 is shown as awaiting media, not hidden', /NEO TOKYO/i.test(await cardText(page, '016')) && /awaiting media/i.test(await cardText(page, '016')));
  await shot(page, '01a-sc016-awaiting-media');

  await tab(page, 'Library');
  await choose(page, page.locator('label.sc-file', { hasText: 'Load artwork' }), [NEO_THUMB], 'Load artwork (the approved SC-016 thumbnail)');
  await noticeClose(page);
  const row16 = await openRow(page, '016');
  check('SC-016’s first video is listed as "Variation 001 · SQUADRON"', /Variation 001 · SQUADRON/.test(await row16.innerText()));
  await choose(page, row16.locator('label.sc-file', { hasText: 'Copy into browser' }), NEO, 'SC-016: Copy into browser (approved Neo Tokyo)');
  check('the approved Neo Tokyo file is recognised as SC-016’s verified master', (await ready(page, '016')) && /verified master/.test(await statusOf(page, '016')), await statusOf(page, '016'));
  await noticeClose(page);
  await tab(page, 'Performance');
  await showCard(page, '016');
  check('SC-016 appears in Performance with its approved thumbnail and video', (await hasArt(page, '016')) && !/awaiting media/i.test(await cardText(page, '016')));
  await press(page, page.getByTestId('card-016'), 'SC-016 card', { scrollList: true });
  await sleep(4000);
  await shot(page, '1-sc016-in-performance');

  await tab(page, 'Library');
  await page.getByTestId('add-preset').waitFor();
  check('the + ADD PRESET button is visible without scrolling', await page.getByTestId('add-preset').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && /add preset/i.test(el.innerText); }));
  const layout = await page.evaluate(() => {
    const button = document.querySelector('[data-testid="add-preset"]');
    const title = document.getElementById('sc-lib-h');
    const b = button.getBoundingClientRect(); const t = title.getBoundingClientRect(); const bar = button.parentElement.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(title); const words = range.getBoundingClientRect();
    return { overlaps: b.left < words.right && b.right > words.left && b.top < words.bottom && b.bottom > words.top, share: b.width / bar.width, rightGap: bar.right - b.right, titleLeftOfButton: t.left < b.left,
      pinnedRows: [...document.querySelectorAll('[data-testid="library-list"] *')].filter((el) => getComputedStyle(el).position === 'sticky').length };
  });
  check('+ Add preset sits beside the "Asset Library" heading: no overlap, not stretched, and no preset row is pinned', !layout.overlaps && layout.share < 0.35 && layout.rightGap < 30 && layout.titleLeftOfButton && layout.pinnedRows === 0, JSON.stringify(layout));
  await noticeClose(page);
  await shot(page, '2-add-preset-button');
  const id17 = await addPreset(page, 'Acceptance Demo 17', { category: 'Demo' }, '3-creating-sc017');
  check('SC-017 is created through the interface', id17 === '017');

  const row17 = await openRow(page, '017');
  await choose(page, row17.locator('label.sc-file', { hasText: 'Add as browser copies' }), VIDEO, 'SC-017: add a video');
  check('the video is imported', await until(async () => (await row17.getByTestId('variation').count()) === 1, 180_000));
  check('a thumbnail is generated from it', await until(async () => (await row17.locator('[data-testid="variation"] .sc-var__thumb img').count()) === 1, 90_000));
  const use = row17.getByTestId('variation').getByRole('button', { name: 'Use', exact: true });
  if (await use.count()) await press(page, use, 'Use this video', { scrollList: true });
  check('SC-017 is ready to play', await ready(page, '017'), await statusOf(page, '017'));
  await noticeClose(page);
  await row17.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await sleep(700);
  await shot(page, '4-sc017-video-and-thumbnail');

  await tab(page, 'Performance');
  await showCard(page, '017');
  check('SC-017 appears in Performance with its thumbnail', (await hasArt(page, '017')) && (await page.locator('[data-testid^="card-"]').count()) === 17);
  await press(page, page.getByTestId('card-017'), 'SC-017 card', { scrollList: true });
  await sleep(4000);
  await shot(page, '5-sc017-in-performance');

  await tab(page, 'Sets');
  await press(page, page.getByRole('button', { name: /Add cue/ }), 'Add cue');
  const options = await presetOptions(page);
  check('SC-017 is offered by the Show and Set Builder', options.some((o) => /Acceptance Demo 17/.test(o)) && options.length === 17, options.slice(-2).join(' | '));
  await page.getByLabel('Visual preset').first().selectOption('017');
  await page.getByLabel('Set name').fill('Administrator Set');
  await press(page, page.getByTestId('set-save'), 'Save set');
  await sleep(800);
  await shot(page, '5b-sc017-in-set-builder');

  await page.reload();
  await workstation(page);
  await tab(page, 'Performance');
  await showCard(page, '017');
  check('SC-017 survives a page refresh', /ACCEPTANCE DEMO 17/i.test(await cardText(page, '017')) && (await hasArt(page, '017')));

  await live.context.close(); // Chrome quits
  ({ page } = await open('main'));
  await page.goto(`${BASE}/signal-control`);
  check('after Chrome is closed and opened again, the session and workstation return', await workstation(page));
  await sleep(2500);
  await showCard(page, '017');
  check('SC-017 is still there with its name and thumbnail', /ACCEPTANCE DEMO 17/i.test(await cardText(page, '017')) && (await hasArt(page, '017')));
  await press(page, page.getByTestId('card-017'), 'SC-017 after restart', { scrollList: true });
  await sleep(4000);
  await shot(page, '6-sc017-after-chrome-restart');
  await tab(page, 'Library');
  await openRow(page, '017');
  check('its browser copy plays after the restart without any permission step', await ready(page, '017'), await statusOf(page, '017'));
  await openRow(page, '016');
  check('SC-016 is still the verified master after the restart', (await ready(page, '016')) && /verified master/.test(await statusOf(page, '016')), await statusOf(page, '016'));

  // ---------- numbers, order, categories, duplicate, delete ----------
  await press(page, page.getByTestId('add-preset'), '+ Add preset');
  await page.getByLabel('New preset name').fill('Refused');
  await sleep(800);
  await page.getByLabel('New preset number').fill('16');
  check('an official number cannot be taken', await until(async () => /official/.test(await page.getByTestId('new-preset-check').innerText()) && (await page.getByTestId('create-preset').isDisabled())));
  await page.getByLabel('New preset number').fill('17');
  check('a number in use cannot be taken', await until(async () => /already in use/.test(await page.getByTestId('new-preset-check').innerText()) && (await page.getByTestId('create-preset').isDisabled())));
  await press(page, page.getByRole('button', { name: 'Cancel' }), 'Cancel');
  const id42 = await addPreset(page, 'Acceptance Demo 42', { number: '42' });
  check('a chosen free number (SC-042) is accepted: no fixed preset limit', id42 === '042');
  const railOrder = () => page.locator('[data-testid^="rail-"]').evaluateAll((els) => els.slice(16).map((e) => e.dataset.testid.slice(5)).join());
  await openRow(page, '042');
  await press(page, page.getByTestId('move-up-042'), 'Move up', { scrollList: true });
  check('added presets can be reordered', await until(async () => (await railOrder()) === '042,017'), await railOrder());
  await press(page, page.getByTestId('library-042').getByRole('button', { name: 'Duplicate preset' }), 'Duplicate preset', { scrollList: true });
  check('a preset can be duplicated', await until(async () => (await page.locator('[data-testid^="rail-"]').count()) === 19), await railOrder());
  const copyId = (await railOrder()).split(',').find((id) => id !== '042' && id !== '017');
  await openRow(page, copyId);
  await press(page, page.getByTestId(`library-${copyId}`).getByRole('button', { name: 'Delete preset' }), 'Delete preset', { scrollList: true });
  await press(page, page.getByTestId('confirm-yes'), 'confirm delete');
  check('an added preset can be deleted', await until(async () => (await page.locator('[data-testid^="rail-"]').count()) === 18));
  await tab(page, 'Performance');
  await page.getByLabel('Grid category').selectOption('Demo');
  check('the Performance grid filters by category', await until(async () => (await page.locator('[data-testid^="card-"]').count()) === 1));
  await page.getByLabel('Grid category').selectOption('');
  await page.getByLabel('Find a preset').fill('tokyo');
  check('and searches by name', await until(async () => (await page.locator('[data-testid^="card-"]').count()) === 1 && (await page.getByTestId('card-016').count()) === 1));
  await page.getByLabel('Find a preset').fill('');
  await page.getByLabel('Show in grid').selectOption('added');
  await sleep(600);
  await shot(page, '5c-added-presets-filter');
  await page.getByLabel('Show in grid').selectOption('all');

  // ---------- export, then restore into a Chrome that has never seen this library ----------
  await tab(page, 'Library');
  const download = page.waitForEvent('download');
  await press(page, page.getByTestId('library-export'), 'Export library');
  const exported = join(WORK, 'library-export.json');
  await (await download).saveAs(exported);
  await live.context.close();
  ({ page } = await open('fresh'));
  await signIn(page, 'admin');
  await enterWorkstation(page);
  await tab(page, 'Library');
  check('a different browser starts with only the 16 official presets', (await page.locator('[data-testid^="rail-"]').count()) === 16);
  await choose(page, page.getByRole('button', { name: 'Import library…' }), exported, 'Import library…');
  await press(page, page.getByTestId('import-apply'), 'apply import');
  check('export and restore bring back the added presets, in their order', await until(async () => (await railOrder()) === '042,017', 30_000), await railOrder());
  await tab(page, 'Performance');
  await showCard(page, '017');
  check('restored SC-017 keeps its name, category and thumbnail, and shows that its video is not on this browser', /ACCEPTANCE DEMO 17/i.test(await cardText(page, '017')) && (await hasArt(page, '017')) && /missing media|awaiting media/i.test(await cardText(page, '017')), await cardText(page, '017'));
  await shot(page, '6b-restored-in-another-browser');
  await live.context.close();

  // =====================================================================================================
  // 2. Permission management (Command Center)
  // =====================================================================================================
  let commandCenter; let fileRow; let personRow; let message;
  if (migrated) {
  const clip = readFileSync(SMALL);
  const shared = `u/${identities.admin.uid}/presets/002/shared-demo-${manifest.run}.mp4`;
  const kept = `u/${identities.admin.uid}/presets/002/private-demo-${manifest.run}.mp4`;
  for (const path of [shared, kept]) {
    manifest.objectPaths.push(path);
    const put = await service.storage.from('signal-control-media').upload(path, clip, { contentType: 'video/mp4' });
    if (put.error) throw new Error(`seed: ${put.error.message}`);
  }
  ({ page } = await open('main'));
  await page.goto(`${BASE}/signal-control`);
  await workstation(page);
  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'Return to Signal Portal');
  commandCenter = async () => {
    await press(page, page.getByRole('link', { name: 'Command Center' }), 'Command Center');
    await press(page, page.getByRole('navigation', { name: 'Administrator sections' }).getByRole('button', { name: 'Signal Control' }), 'Signal Control tab');
    await page.getByTestId('signal-control-permissions').waitFor();
    await until(async () => (await page.getByTestId(`permission-${identities.artist.uid}`).count()) === 1);
  };
  await commandCenter();
  personRow = (role) => page.getByTestId(`permission-${identities[role].uid}`);
  message = () => page.getByTestId('permission-message').innerText();
  check('before any grant the artist is "Restricted"', (await personRow('artist').getByRole('combobox').inputValue()) === 'restricted');
  await personRow('artist').scrollIntoViewIfNeeded();
  await shot(page, 'P1-permissions-before');
  await personRow('artist').getByRole('combobox').selectOption('artist');
  await press(page, personRow('artist').getByRole('button', { name: 'Save' }), 'Save artist level', { scrollList: true });
  check('the administrator makes them an authorized artist', await until(async () => /Authorized artist\. Saved/.test(await message()) && (await personRow('artist').getByRole('combobox').inputValue()) === 'artist'));
  const email = page.getByLabel('Add a visual operator who already has an account');
  await email.fill('nobody@signal-portal-test.invalid');
  await press(page, page.getByRole('button', { name: 'Find account' }), 'Find account', { scrollList: true });
  check('an unknown address creates and sends nothing', await until(async () => /Nothing was created or sent/.test(await message())));
  await email.fill(identities.outsider.email);
  await press(page, page.getByRole('button', { name: 'Find account' }), 'Find account', { scrollList: true });
  await press(page, page.getByRole('button', { name: 'Grant visual operator access' }), 'Grant visual operator', { scrollList: true });
  check('the administrator grants a visual operator', await until(async () => /Authorized visual operator\. Saved/.test(await message())));
  await personRow('outsider').scrollIntoViewIfNeeded();
  await shot(page, 'P2-permissions-after-granting');
  fileRow = (name) => page.locator('[data-testid^="media-"]', { hasText: name });
  await fileRow(`shared-demo-${manifest.run}`).getByRole('combobox').selectOption(identities.artist.uid);
  await press(page, fileRow(`shared-demo-${manifest.run}`).getByRole('button', { name: 'Share', exact: true }), 'Share one file', { scrollList: true });
  check('the administrator shares one private file with the artist', await until(async () => /is now shared with/.test(await message())));
  await fileRow(`shared-demo-${manifest.run}`).scrollIntoViewIfNeeded();
  await sleep(600);
  await shot(page, 'P3-sharing-one-file');
  await press(page, page.getByRole('link', { name: 'Dashboard' }), 'Dashboard', { scrollList: true });
  await press(page, page.getByRole('button', { name: 'Sign Out' }).first(), 'administrator signs out');
  await sleep(2500);

  } else {
    notRun('permission management screen and file sharing: they need migration 20261130180000');
    const grant = await service.from('signal_control_operators').insert({ user_id: identities.artist.uid, note: `test ${manifest.run}`, granted_by: identities.admin.uid });
    if (grant.error) throw new Error(`temporary grant: ${grant.error.message}`);
    ({ page } = await open('main'));
    await page.goto(`${BASE}/signal-control`);
    await workstation(page);
    await leaveAndSignOut(page);
  }

  // =====================================================================================================
  // 3. The authorized artist, in the SAME browser as the administrator
  // =====================================================================================================
  await signIn(page, 'artist');
  check('the authorized artist enters Signal Control from the top navigation', await enterWorkstation(page));
  await sleep(2000);
  await tab(page, 'Library');
  check('the artist sees none of the administrator’s added presets', (await page.locator('[data-testid^="rail-"]').count()) === 16 && !(await page.locator('body').innerText()).includes('Acceptance Demo'));
  await openRow(page, '016');
  await sleep(2000);
  check('SC-016 shows the artist no video: the administrator’s copy is not theirs', !/Video ready/.test(await statusOf(page, '016')), await statusOf(page, '016'));
  const own = await addPreset(page, 'Artist Own Preset', { category: 'Mine' });
  check('self-service: the artist creates their own SC-017', own === '017');
  const ownRow = await openRow(page, own);
  await choose(page, ownRow.locator('label.sc-file', { hasText: 'Add as browser copies' }), SMALL, 'artist adds local media');
  check('self-service: the artist imports their own video, with a thumbnail', await until(async () => (await ownRow.locator('[data-testid="variation"] .sc-var__thumb img').count()) === 1, 90_000));
  await noticeClose(page);

  if (migrated) {
  await press(page, ownRow.getByRole('button', { name: 'Register cloud video…' }), 'Register cloud video…', { scrollList: true });
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Cloud folder preset number').fill('002');
  await press(page, dialog.getByRole('button', { name: 'List videos' }), 'List videos');
  await until(async () => (await dialog.locator('.sc-cloud li').count()) > 0, 20_000);
  const cloud = await dialog.locator('.sc-cloud li').allInnerTexts();
  check('the artist is offered exactly the one shared cloud file, not the private one', cloud.length === 1 && cloud[0].includes(`shared-demo-${manifest.run}`) && !cloud.join().includes('private-demo'), cloud.join(' | '));
  await shot(page, 'P4-artist-sees-only-the-shared-file');
  await press(page, dialog.getByRole('button', { name: 'Close' }), 'close dialog');

  } else notRun('the artist’s view of the private cloud library: it needs migration 20261130180000');

  await tab(page, 'Engine');
  await press(page, page.getByRole('tab', { name: 'Overlays' }).or(page.getByRole('button', { name: 'Overlays', exact: true })).first(), 'Engine: Overlays');
  await press(page, page.getByRole('tab', { name: 'Generators' }).or(page.getByRole('button', { name: 'Generators', exact: true })).first(), 'Generators');
  await press(page, page.getByRole('button', { name: 'Add Particles to the picture' }).or(page.getByRole('button', { name: /^Add .* to the picture$/ })).first(), 'add an overlay generator', { scrollList: true });
  await sleep(800);
  await press(page, page.getByRole('tab', { name: 'FX Rack' }).or(page.getByRole('button', { name: 'FX Rack', exact: true })).first(), 'Engine: FX Rack');
  const effect = page.locator('[data-testid="fx-rack"] .sc-fx__row:not(.is-on) input[type="checkbox"]').first();
  const effectName = await effect.getAttribute('aria-label');
  await press(page, effect, `self-service effect (${effectName})`, { scrollList: true });
  await tab(page, 'Sets');
  await press(page, page.getByRole('button', { name: /Add cue/ }), 'Add cue');
  await page.getByLabel('Set name').fill('Artist Set');
  await press(page, page.getByTestId('set-save'), 'Save set');
  await sleep(800);
  await page.reload();
  await workstation(page);
  await tab(page, 'Sets');
  const saved = await savedSets(page);
  check('self-service: the artist’s performance set persists, and the administrator’s set is not offered', saved.includes('Artist Set') && !saved.includes('Administrator Set'), saved.join(' | '));
  await tab(page, 'Engine');
  await press(page, page.getByRole('tab', { name: 'FX Rack' }).or(page.getByRole('button', { name: 'FX Rack', exact: true })).first(), 'Engine: FX Rack');
  check('self-service: the artist’s effect setting persists', await until(async () => page.getByLabel(effectName).isChecked()));
  const overlayCount = await page.locator('.sc-compositor__head').innerText();
  check('self-service: the artist’s overlay persists', /OVL [1-9]/.test(overlayCount), overlayCount);
  await tab(page, 'Library');
  await shot(page, 'P5-artist-own-library');
  await leaveAndSignOut(page);

  await signIn(page, 'admin');
  await enterWorkstation(page);
  await tab(page, 'Sets');
  const mine = await savedSets(page);
  const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('sc5.sets~')).map((k) => `${k.slice(-4)}:${Object.keys(JSON.parse(localStorage.getItem(k) ?? '{}')).join('+')}`));
  console.log('     saved sets in this browser, by account (id ending):', stored.join('  '), '| offered to the administrator:', mine.join(' / '));
  check('the administrator’s own sets are intact, without the artist’s', mine.includes('Administrator Set') && !mine.includes('Artist Set'), mine.join(' | '));
  await tab(page, 'Library');
  check('the administrator’s presets are intact, without the artist’s', (await railOrderOf(page)) === '042,017' && !(await page.locator('body').innerText()).includes('Artist Own Preset'));
  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'Return to Signal Portal');

  if (migrated) {
  await commandCenter();
  await press(page, fileRow(`shared-demo-${manifest.run}`).getByRole('button', { name: /^Stop sharing/ }), 'remove the share', { scrollList: true });
  check('the administrator removes the share', await until(async () => /is no longer shared with/.test(await message())));
  await personRow('outsider').getByRole('combobox').selectOption('restricted');
  await press(page, personRow('outsider').getByRole('button', { name: 'Save' }), 'restrict the operator', { scrollList: true });
  check('the administrator removes the operator’s access', await until(async () => /Restricted \(no access\)\. Saved/.test(await message())));
  await shot(page, 'P6-share-and-access-removed');
  }
  await live.context.close();
  live = null;
} catch (error) {
  failed += 1;
  console.log('FAIL the demonstration stopped:', error.message.split('\n').slice(0, 3).join(' '));
  if (live) await shot(live.page, '99-where-it-stopped').catch(() => undefined);
} finally {
  await live?.context.close().catch(() => undefined);
  for (const dir of profiles) rmSync(dir, { recursive: true, force: true });
  const problems = await destroy(manifest, join(WORK, 'library-demo-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every created user, row and object removed');
  if (problems.length) process.exitCode = 1;
}
console.log(`\nlibrary-demo (${headless ? 'headless' : 'visible Chrome'}): ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;

function railOrderOf(page) {
  return page.locator('[data-testid^="rail-"]').evaluateAll((els) => els.slice(16).map((e) => e.dataset.testid.slice(5)).join());
}
