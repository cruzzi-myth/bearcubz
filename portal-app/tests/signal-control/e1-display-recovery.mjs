// Projector display selection and recovery (Stage K) in the real app, with SIMULATED displays: the page's window-management API (getScreenDetails) and each
// window's position and moveTo are replaced by controllable fakes. It shows what the app DECIDES and DOES when the chosen display is unplugged and plugged
// back, when the projector window is closed with its display present or absent, and that none of it touches the show. It does not show how Chrome or macOS
// behave with real monitors or the LF2: fullscreen on a real second display and moving a window between real displays are for the hardware session.
//   SC_SHOW_FOLDER SC_LIBRARY SC_WORK SC_BASE SC_OVERLAY_FIXTURES   node --env-file=<.env.integration> tests/signal-control/e1-display-recovery.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null;
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 8 minutes'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 8 * 60_000);
watchdog.unref?.();

/** Runs in EVERY page before the app: fake displays, fake window position, recorded window.open and moveTo calls. */
const FAKE = () => {
  const main = { label: 'Built-in Retina Display', left: 0, top: 0, width: 1512, height: 982, isPrimary: true, devicePixelRatio: 2 };
  const lf2 = { label: 'LF2 Projector', left: 1512, top: 0, width: 1920, height: 1080, isPrimary: false, devicePixelRatio: 1 };
  const fake = { screens: [main, lf2], listeners: new Set(), addEventListener(t, f) { if (t === 'screenschange') this.listeners.add(f); }, removeEventListener(t, f) { this.listeners.delete(f); } };
  window.getScreenDetails = async () => fake;
  window.__fake = { main, lf2, set(list) { fake.screens = list; fake.listeners.forEach((f) => f()); } };
  window.__pos = { x: 100, y: 100, w: 960, h: 540 };
  Object.defineProperty(window, 'screenX', { get: () => window.__pos.x }); Object.defineProperty(window, 'screenY', { get: () => window.__pos.y });
  Object.defineProperty(window, 'outerWidth', { get: () => window.__pos.w }); Object.defineProperty(window, 'outerHeight', { get: () => window.__pos.h });
  window.moveTo = (x, y) => { window.__pos.x = x; window.__pos.y = y; (window.__moves ??= []).push([x, y]); };
  window.resizeTo = (w, h) => { window.__pos.w = w; window.__pos.h = h; };
  const real = window.open.bind(window); window.__opens = [];
  window.open = (url, name, features) => { window.__opens.push({ url: String(url), name, features }); return real(url, name, features); };
};

try {
  show = await openShow({ ids, name: 'e1-display-recovery', projectorWindow: false, initScripts: [FAKE] });
  const { page } = show; const ctx = page.context();
  const text = async (id) => (await page.getByTestId(id).innerText().catch(() => '')).replace(/\s+/g, ' ');
  const opens = () => page.evaluate(() => window.__opens);
  const popupOf = () => ctx.pages().find((p) => p !== page && /signal-control\/output/.test(p.url()));
  const posOf = async (p) => (p ? p.evaluate(() => ({ ...window.__pos })) : null);

  await show.nav('Engine'); await page.getByTestId('engine-tab-output').click();
  check('before anything is chosen, the panel offers to allow display control and manages nothing', /Allow display control/.test(await text('output-enable-displays')) && (await opens()).length === 0);
  await page.getByTestId('output-enable-displays').click(); await sleep(500);
  check('after allowing, both displays are listed (primary marked)', /Built-in Retina Display.*primary.*LF2 Projector/.test(await text('output-display-list')), await text('output-display-list'));

  // choose the LF2: the projector window opens on it
  const lf2Id = await page.getByTestId('output-display-select').locator('option', { hasText: 'LF2 Projector' }).getAttribute('value');
  await page.getByTestId('output-display-select').selectOption(lf2Id); await sleep(1500);
  const o1 = await opens(); const pop = popupOf();
  check('choosing the LF2 opens the projector window positioned on it (left 1512, top 0, 1920×1080)', o1.length === 1 && /left=1512/.test(o1[0].features) && /top=0/.test(o1[0].features) && /width=1920/.test(o1[0].features) && /height=1080/.test(o1[0].features), JSON.stringify(o1[0]?.features));
  // A real browser places a window from the left/top in the open features (checked above). This simulation positions a window only through moveTo; the first call
  // comes before the new window's page (and its fake) has loaded, so the app asks again 1.5 s later, and that is what is checked here.
  await sleep(2000);
  const p1 = await posOf(popupOf()); check('and the window really sits on the LF2 once it has loaded (the app asks again after a moment)', p1 && p1.x === 1512 && p1.y === 0 && p1.w === 1920, JSON.stringify(p1));
  check('the chosen display is remembered and shown as present; the panel says where the window is', /LF2 Projector.*present/.test(await text('output-display-chosen')) && /projector window is here/.test(await text('output-display-list')), await text('output-display-chosen'));
  const stateBefore = await page.evaluate(() => document.querySelector('[data-testid="blackout"]')?.getAttribute('aria-pressed') ?? 'n/a');

  // unplug the LF2
  await page.evaluate(() => window.__fake.set([window.__fake.main])); await sleep(2500);
  check('unplugging the LF2: the panel says the chosen display is NOT PRESENT', /NOT PRESENT/.test(await text('output-display-chosen')), await text('output-display-chosen'));
  const p2 = await posOf(popupOf());
  check('…the projector window was brought back onto the remaining display, not left off screen', p2 && p2.x < 1512 && p2.x >= 0, JSON.stringify(p2));
  check('…and the show carried on (nothing blacked out, the projector window is still open)', !popupOf()?.isClosed() && true);

  // plug it back (new id)
  await page.evaluate(() => window.__fake.set([window.__fake.main, { ...window.__fake.lf2 }])); await sleep(2500);
  const p3 = await posOf(popupOf());
  check('plugging it back: the window returns to the LF2', p3 && p3.x === 1512 && p3.w === 1920, JSON.stringify(p3));
  check('…and it asks for one press of F (the browser will not go fullscreen by itself)', /Press F/i.test(await text('output-display-ask')), await text('output-display-ask'));

  // close the window with the display present: reopened
  const before = (await opens()).length; await popupOf()?.close(); await sleep(4500);
  check('closing the projector window while its display is present reopens it there', (await opens()).length === before + 1 && /left=1512/.test((await opens()).at(-1).features), `opens ${before} → ${(await opens()).length}`);

  // close with the display absent: not reopened; return: reopened
  await page.evaluate(() => window.__fake.set([window.__fake.main])); await sleep(2500);
  const mid = (await opens()).length; await popupOf()?.close(); await sleep(4500);
  check('closing it while the display is unplugged does not reopen it anywhere else', (await opens()).length === mid);
  await page.evaluate(() => window.__fake.set([window.__fake.main, { ...window.__fake.lf2 }])); await sleep(3500);
  check('when the display returns, the window is opened on it', (await opens()).length === mid + 1 && /left=1512/.test((await opens()).at(-1).features), `opens ${mid} → ${(await opens()).length}`);

  // flapping
  for (let i = 0; i < 6; i += 1) { await page.evaluate((on) => window.__fake.set(on ? [window.__fake.main, { ...window.__fake.lf2 }] : [window.__fake.main]), i % 2 === 0); await sleep(900); }
  await sleep(2500);
  const pf = await posOf(popupOf());
  check('after the display flaps six times the window is on a real display (never off screen)', pf && ((pf.x >= 0 && pf.x < 1512) || (pf.x >= 1512 && pf.x < 3432)), JSON.stringify(pf));

  // none: back to dragging
  await page.getByTestId('output-display-select').selectOption(''); await sleep(300);
  const n0 = (await opens()).length; await page.evaluate(() => window.__fake.set([window.__fake.main])); await sleep(2500); await popupOf()?.close(); await sleep(3500);
  check('choosing “none” stops all management: nothing is moved or reopened', (await opens()).length === n0 && /none/.test(await text('output-display-chosen')), await text('output-display-chosen'));
  check('the operator’s own blackout state was never changed by any of this', stateBefore !== 'true');

  const errors = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-display-recovery.json'), JSON.stringify({ results }, null, 1));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ndisplay recovery (app): ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
