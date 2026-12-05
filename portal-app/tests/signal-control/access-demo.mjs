// Interactive access demonstration in a VISIBLE Google Chrome, against the running local copy and the DEV project.
//
// Rule: this script may only click what a person could click. `press` refuses unless the whole control is inside the
// window and is the top element at its centre, then clicks with the mouse at that point. It never uses an automated
// click that scrolls a hidden button into view (that is how a below-the-fold sign-in button once passed testing).
//
//   node --env-file=<path>/.env.integration tests/signal-control/access-demo.mjs <screenshot dir> <work dir>
//   SC_BASE (default http://localhost:4477/portal), SC_HEADLESS=1 to run without a window.
//   SC_DEMO_VIDEO (required): a cinematic video to import. It is only read.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createIdentities, destroy, service } from '../integration/signal-control-identities.mjs';

// No default: a test must never be pointed at the owner's own installation (localhost:4477) by accident. Give a scratch address.
if (!process.env.SC_BASE || /:4477\b/.test(process.env.SC_BASE)) throw new Error('Set SC_BASE to a scratch server (not localhost:4477, the owner’s installation).');
const BASE = process.env.SC_BASE;
const [SHOTS, WORK] = process.argv.slice(2);
if (!SHOTS || !WORK) throw new Error('usage: access-demo.mjs <screenshot dir> <work dir>');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(WORK, { recursive: true });
const headless = process.env.SC_HEADLESS === '1';
const VIDEO = process.env.SC_DEMO_VIDEO;
if (!VIDEO) throw new Error('Set SC_DEMO_VIDEO to a cinematic video file');

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log('PASS', name); }
  else { failed += 1; console.log('FAIL', name, detail); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => false);
    if (v) return v;
    if (Date.now() > end) return false;
    await sleep(150);
  }
};

const network = [];
const profiles = [];
async function open(profile) {
  const dir = join(WORK, `profile-${profile}`);
  if (!profiles.includes(dir)) { rmSync(dir, { recursive: true, force: true }); profiles.push(dir); }
  const context = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless, viewport: headless ? { width: 1920, height: 898 } : null, args: ['--start-maximized'] });
  context.on('response', (r) => { const u = new URL(r.url()); if (u.hostname.endsWith('.supabase.co') && r.request().method() !== 'OPTIONS') network.push({ profile, path: u.pathname, status: r.status() }); });
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page };
}

async function press(page, locator, name, { scrollList = false } = {}) {
  await locator.waitFor({ state: 'visible', timeout: 20_000 });
  if (scrollList) await locator.scrollIntoViewIfNeeded(); // only for items inside a scrolling list
  await sleep(700); // let the page's entrance fade finish
  const at = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.x + r.width / 2;
    const y = r.y + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return { x, y, inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, uncovered: top === el || el.contains(top), window: `${innerWidth}x${innerHeight}`, scrolled: scrollY };
  });
  check(`${name}: on screen and uncovered (window ${at.window}, scrolled ${at.scrolled}px)`, at.inside && at.uncovered, JSON.stringify(at));
  if (!at.inside || !at.uncovered) throw new Error(`${name} cannot be pressed by a person`);
  await page.mouse.click(at.x, at.y);
}

const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const workstation = (page) => until(async () => (await page.getByTestId('signal-control').count()) === 1);
const absent = async (page) => (await page.getByTestId('signal-control').count()) === 0;
const trimmed = (path) => path.replace(/\/$/, ''); // the entrance is served as both /portal and /portal/
const pathIs = (page, path) => until(async () => trimmed(new URL(page.url()).pathname) === trimmed(new URL(`${BASE}${path}`).pathname));

const { identities, manifest } = await createIdentities(join(WORK, 'access-demo-manifest.json'));
const linkFor = async (role) => {
  const made = await service.auth.admin.generateLink({ type: 'magiclink', email: identities[role].email });
  if (made.error) throw new Error(`link: ${made.error.message}`);
  return `${BASE}/?token_hash=${made.data.properties.hashed_token}&type=magiclink`;
};
const signInWithLink = async (page, link, who) => {
  await page.goto(link);
  await press(page, page.getByTestId('confirm-sign-in-link-button'), `${who}: Continue to Signal Portal`);
};

let live = null;
try {
  // ---------- 1. the rehearsal-style account: allowed into Signal Control, in no artist workspace ----------
  live = await open('operator');
  let { page } = live;
  await page.goto(`${BASE}/signal-control`);
  check('signed out, the workstation address leads to the entrance and shows no workstation', (await pathIs(page, '/')) && (await absent(page)));
  await sleep(1000);
  await shot(page, '01-signed-out-entrance');

  const used = await linkFor('operator');
  await page.goto(used);
  const button = page.getByTestId('confirm-sign-in-link-button');
  await button.waitFor();
  await sleep(1200);
  await shot(page, '02-sign-in-confirmation');
  check('opening the link alone signs nobody in', !network.some((n) => n.path === '/auth/v1/verify'));
  check('the token is removed from the address bar', !page.url().includes('token_hash'));
  await press(page, button, 'operator: Continue to Signal Portal');
  check('one press leads straight to /portal/signal-control', await pathIs(page, '/signal-control'));
  check('the workstation is open', await workstation(page));
  await sleep(1500);
  await shot(page, '03-workstation-after-sign-in');
  check('the sign-in token was verified by the server (200)', network.some((n) => n.path === '/auth/v1/verify' && n.status === 200));
  check('the server answered the Signal Control permission check (200)', network.some((n) => n.path === '/rest/v1/rpc/has_signal_control_access' && n.status === 200));

  await page.reload();
  check('session persists across a reload', await workstation(page));
  const tab = await live.context.newPage();
  await tab.goto(`${BASE}/signal-control/library`);
  check('a second tab opens the Library directly', (await workstation(tab)) && tab.url().endsWith('/signal-control/library'));
  await tab.goto(`${BASE}/signal-control/output`);
  await sleep(3000);
  check('the projector address opens without a sign-in or restriction message', (await tab.locator('[data-testid^="sc-wall-"]').count()) === 0);

  await live.context.close();
  live = await open('operator');
  page = live.page;
  await page.goto(`${BASE}/signal-control`);
  check('session persists after Chrome is closed and opened again', await workstation(page));
  await shot(page, '04-after-browser-restart');

  await press(page, page.getByRole('link', { name: /Signal Portal/ }).first(), 'workstation: Signal Portal link');
  await press(page, page.getByTestId('signal-control-wall-link'), 'access-pending wall: Open Signal Control V5');
  check('the wall link returns to the workstation', await workstation(page));

  await page.goto(`${BASE}/`);
  await sleep(2500);
  await press(page, page.getByRole('button', { name: /^Access Portal/ }), 'entrance while signed in: Access Portal');
  check('Access Portal takes a signed-in operator to the workstation', (await pathIs(page, '/signal-control')) && (await workstation(page)));

  await page.goto(`${BASE}/artist`);
  await page.getByTestId('wall-access-pending').waitFor();
  await shot(page, '05-wall-with-signal-control-link');
  await press(page, page.getByRole('button', { name: 'Use a different email' }), 'sign out');
  await sleep(2000);
  await page.goto(`${BASE}/signal-control`);
  check('after sign-out the workstation is closed again', (await pathIs(page, '/')) && (await absent(page)));

  await signInWithLink(page, used, 'reused link');
  const refusal = page.locator('#artist-email-error');
  await refusal.waitFor();
  await sleep(500);
  const inView = await refusal.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  check('a used link is refused, with the reason visible without scrolling', inView && (await absent(page)));
  await shot(page, '06-used-link-refused');
  await live.context.close();

  // ---------- 2. the owner's journey: sign in, dashboard, top navigation, workstation, import, return ----------
  live = await open('admin');
  page = live.page;
  const verifications = () => network.filter((n) => n.profile === 'admin' && n.path === '/auth/v1/verify').length;
  const ready = (target) => until(async () => /Video ready/.test(await target.getByTestId('library-status-002').innerText()), 180_000);
  const tabLink = (target, name) => target.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true });
  const openLibraryRow = async (target, who) => {
    await press(target, tabLink(target, 'Library'), `${who}: Library tab`);
    const row = target.getByTestId('library-002');
    await row.waitFor();
    if ((await row.getAttribute('data-open')) !== 'yes') await press(target, row.getByRole('button', { name: /^Manage / }), `${who}: manage preset 002`, { scrollList: true });
    return row;
  };

  await signInWithLink(page, await linkFor('admin'), 'step 1, administrator signs in through Signal Portal');
  check('step 2: the administrator is on the authenticated dashboard', await pathIs(page, '/dashboard'));
  const navItem = page.getByTestId('signal-control-nav');
  const card = page.getByTestId('signal-control-entry');
  await navItem.waitFor();
  await card.waitFor();
  await sleep(1500);
  const text = await card.innerText();
  check('dashboard card reads SIGNAL CONTROL V5 / LIVE VISUAL PERFORMANCE WORKSTATION', text.includes('SIGNAL CONTROL V5') && text.includes('LIVE VISUAL PERFORMANCE WORKSTATION'), text);
  check('both the navigation item and the card lead to /portal/signal-control', (await navItem.getAttribute('href')) === '/portal/signal-control' && (await card.getByRole('link', { name: 'LAUNCH SIGNAL CONTROL' }).getAttribute('href')) === '/portal/signal-control');
  const items = await page.locator('.sp-chamber-nav__link').allInnerTexts();
  check('the existing navigation items are all still there', ['dashboard', 'listening chamber', 'transmission chamber', 'visual concept chamber', 'proposal chamber', 'signal control'].every((n, i) => (items[i] ?? '').toLowerCase() === n), items.join(' | '));
  await shot(page, '07-dashboard-with-signal-control-navigation');

  await press(page, navItem, 'step 3, SIGNAL CONTROL in the top navigation');
  check('step 4: the workstation opens', (await pathIs(page, '/signal-control')) && (await workstation(page)));
  check('step 4: no additional sign-in happened', verifications() === 1);
  await sleep(1500);
  await shot(page, '08-workstation-from-navigation');
  const crowded = await page.locator('.sc-bottom__tools .sc-tool').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > el.parentElement.getBoundingClientRect().right + 1).map((el) => el.textContent.trim()));
  check('the bottom toolbar still fits with "Return to Signal Portal"', crowded.length === 0, crowded.join(', '));
  for (const name of ['Sets', 'Engine', 'Performance']) await press(page, tabLink(page, name), `workstation: ${name} tab`);

  const row = await openLibraryRow(page, 'owner');
  const chooser = page.waitForEvent('filechooser');
  await press(page, row.locator('label.sc-file', { hasText: 'Copy into browser' }), 'step 5, Copy into browser', { scrollList: true });
  await (await chooser).setFiles(VIDEO);
  check('step 5: the cinematic video is imported and ready', await ready(page));
  await shot(page, '09-video-imported');
  const projector = await live.context.newPage();
  await projector.goto(`${BASE}/signal-control/output`);
  await sleep(2500);
  check('the projector opens in its own window, with no portal interface', (await projector.locator('[data-testid^="sc-wall-"]').count()) === 0 && (await projector.locator('.sp-chamber-nav, .sc-header, .sc-bottom').count()) === 0);
  await projector.close();

  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'step 6, Return to Signal Portal');
  check('step 6: back on the administrator dashboard', await pathIs(page, '/dashboard'));
  await press(page, page.getByRole('navigation', { name: 'Dashboard navigation' }).getByRole('link', { name: 'Artist Portal' }), 'step 6, Artist Portal');
  check('step 6: in the Artist Portal, still signed in', (await pathIs(page, '/artist')) && (await until(async () => (await page.getByRole('button', { name: 'Sign Out' }).count()) === 1)));
  await page.getByTestId('signal-control-nav').waitFor();
  await sleep(1500);
  await shot(page, '10-artist-portal-navigation');
  await press(page, page.getByTestId('signal-control-nav'), 'Artist Portal: SIGNAL CONTROL in the top navigation');
  await workstation(page);
  await openLibraryRow(page, 'owner, returning');
  check('the imported video is still there, with no further sign-in', (await ready(page)) && verifications() === 1);

  // ---------- the Command Center permission screen ----------
  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'back to the dashboard');
  await pathIs(page, '/dashboard');
  await press(page, page.getByRole('link', { name: 'Command Center' }), 'dashboard: Command Center');
  await press(page, page.getByRole('navigation', { name: 'Administrator sections' }).getByRole('button', { name: 'Signal Control' }), 'Command Center: Signal Control tab');
  await page.getByTestId('signal-control-permissions').waitFor();
  const notInstalled = await until(async () => (await page.getByTestId('permissions-not-installed').count()) === 1, 15_000);
  const installed = !notInstalled && (await page.locator('[data-testid^="permission-"] select').count()) > 0;
  check(`Command Center: permission screen reports the database truthfully (${notInstalled ? 'not installed here' : 'installed'})`, notInstalled || installed);
  await sleep(800);
  await shot(page, '11-command-center-signal-control');

  // ---------- an artist in the SAME browser must not see the administrator's library ----------
  await press(page, page.getByRole('button', { name: 'Sign Out' }).first(), 'owner signs out');
  await sleep(2500);
  const shared = await service.from('signal_control_operators').insert({ user_id: identities.artist.uid, note: `test ${manifest.run}`, granted_by: identities.admin.uid });
  if (shared.error) throw new Error(`grant: ${shared.error.message}`);
  await signInWithLink(page, await linkFor('artist'), 'same browser, authorized artist');
  await pathIs(page, '/artist');
  await press(page, page.getByTestId('signal-control-nav'), 'authorized artist: SIGNAL CONTROL');
  await workstation(page);
  await openLibraryRow(page, 'artist');
  await sleep(3000);
  const seen = await page.getByTestId('library-status-002').innerText();
  check('the artist does NOT see the administrator’s imported video', !/Video ready/.test(seen), seen);
  await shot(page, '12-artist-library-same-browser');
  await press(page, page.getByRole('link', { name: 'Return to Signal Portal' }), 'artist: Return to Signal Portal');
  check('the artist returns to the Artist Portal', await pathIs(page, '/artist'));
  await press(page, page.getByRole('button', { name: 'Sign Out' }), 'artist signs out');
  await sleep(2500);
  const unshared = await service.from('signal_control_operators').delete().eq('user_id', identities.artist.uid);
  if (unshared.error) throw new Error(`ungrant: ${unshared.error.message}`);
  await signInWithLink(page, await linkFor('admin'), 'administrator signs back in');
  await pathIs(page, '/dashboard');
  await press(page, page.getByTestId('signal-control-nav'), 'administrator: SIGNAL CONTROL');
  await workstation(page);
  await openLibraryRow(page, 'owner again');
  check('the administrator’s library is intact', await ready(page));
  await live.context.close();

  // ---------- 3. an artist: nothing until granted, and nothing again once revoked ----------
  live = await open('artist');
  page = live.page;
  await signInWithLink(page, await linkFor('artist'), 'artist');
  check('artist lands in the Artist Portal', await pathIs(page, '/artist'));
  await sleep(3500);
  check('artist without permission sees no Signal Control entry', (await page.getByTestId('signal-control-entry').count()) === 0);
  await page.goto(`${BASE}/signal-control`);
  await page.getByTestId('sc-wall-denied').waitFor();
  check('artist without permission is refused at the direct address', await absent(page));
  await shot(page, '08-artist-refused');

  const grant = await service.from('signal_control_operators').insert({ user_id: identities.artist.uid, note: `test ${manifest.run}`, granted_by: identities.admin.uid });
  if (grant.error) throw new Error(`grant: ${grant.error.message}`);
  await page.goto(`${BASE}/artist`);
  await page.getByTestId('signal-control-entry').waitFor();
  await sleep(1500);
  await shot(page, '09-artist-after-grant');
  await page.goto(`${BASE}/signal-control`);
  check('a granted artist opens the workstation', await workstation(page));

  const revoke = await service.from('signal_control_operators').update({ revoked_at: new Date().toISOString() }).eq('user_id', identities.artist.uid);
  if (revoke.error) throw new Error(`revoke: ${revoke.error.message}`);
  await page.reload();
  await page.getByTestId('sc-wall-denied').waitFor();
  check('revoking closes the workstation on the next load', await absent(page));
  await live.context.close();

  // ---------- 4. a restricted account ----------
  live = await open('outsider');
  page = live.page;
  await signInWithLink(page, await linkFor('outsider'), 'restricted account');
  await page.getByTestId('wall-access-pending').waitFor();
  await sleep(3000);
  check('restricted account gets no Signal Control link', (await page.getByTestId('signal-control-wall-link').count()) === 0);
  await page.goto(`${BASE}/signal-control`);
  await page.getByTestId('sc-wall-denied').waitFor();
  check('restricted account is refused at the direct address', await absent(page));
  await shot(page, '10-restricted-refused');
  await live.context.close();
  live = null;
} catch (error) {
  failed += 1;
  console.log('FAIL the demonstration stopped:', error.message.split('\n')[0]);
  if (live) await shot(live.page, '99-where-it-stopped').catch(() => undefined);
} finally {
  await live?.context.close().catch(() => undefined);
  for (const dir of profiles) rmSync(dir, { recursive: true, force: true });
  const problems = await destroy(manifest, join(WORK, 'access-demo-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every created user and row removed');
  if (problems.length) process.exitCode = 1;
}
console.log(`\naccess-demo (${headless ? 'headless' : 'visible Chrome'}): ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
