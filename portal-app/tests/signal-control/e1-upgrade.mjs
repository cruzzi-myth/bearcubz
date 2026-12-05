// UPGRADE PRESERVATION, forward, back and forward again. A scratch browser profile is filled on the OLD staged build (default: Stage E RC2, which
// is what the owner has installed), then the SAME profile is opened, in turn, on the NEW staged build (default: Stage G RC1), on the OLD build
// again (a rollback), and on the NEW build once more, always at the SAME address (browser storage belongs to an address). After each step
// everything stored is listed and compared: every localStorage entry (every field of every value), every IndexedDB database with the keys of
// every record and a digest of every stored picture, every file in the browser's private file system with a SHA-256 of its bytes, and what the
// screens show. Data made on the NEW build must survive going back and forth. The profile is a throw-away folder; the owner's own browser,
// address (localhost:4477) and files are never opened or read.
//   SC_BASE=http://localhost:4299/portal SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-upgrade.mjs
//   optional: SC_OLD_SITE, SC_NEW_SITE (a staged build's site/portal folder)
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';
import { movingSquare } from './gif-make.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';

const BASE = process.env.SC_BASE ?? '';
if (!/^http:\/\/localhost:\d+\/portal$/.test(BASE) || /:4477\b/.test(BASE)) throw new Error('Set SC_BASE to a scratch address such as http://localhost:4299/portal (never 4477, the owner’s installation).');
const PORT = new URL(BASE).port;
const BUILDS = join(homedir(), 'Documents', 'SignalControl_Rehearsal_Builds');
const OLD = process.env.SC_OLD_SITE ?? join(BUILDS, 'stage-e-rc2', 'site', 'portal');
const NEW = process.env.SC_NEW_SITE ?? join(BUILDS, 'stage-g-rc1', 'site', 'portal');
const SERVER = join(dirname(fileURLToPath(import.meta.url)), 'pages-server.mjs');

const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
const profileDir = join(work, `upgrade-profile-${ids.manifest.run}`);
let server = null; let show = null; let live = null;
const serve = async (dir) => {
  server?.kill(); await sleep(500);
  server = spawn('node', [SERVER, dir, PORT], { stdio: 'ignore' });
  for (let i = 0; i < 40; i += 1) { try { const r = await fetch(`${BASE}/`); if (r.status < 500) return; } catch { /* not yet */ } await sleep(250); }
  throw new Error(`The scratch server for ${dir} did not start.`);
};
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 30 minutes'); server?.kill(); await show?.close().catch(() => undefined); await live?.context.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 1_800_000);
watchdog.unref?.();

/** Everything the browser has stored for this address, in a form that can be compared. Pictures and files are compared by content digest. */
const census = (page) => page.evaluate(async () => {
  const hex = async (buf) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  const local = {}; for (const k of Object.keys(localStorage)) if (!/^sb-.*-auth-token$/.test(k)) local[k] = localStorage.getItem(k);
  const describe = async (v) => (v instanceof Blob ? `blob:${v.size}:${await hex(await v.arrayBuffer())}` : v instanceof ArrayBuffer ? `buffer:${await hex(v)}` : v && typeof v === 'object' ? Object.fromEntries(await Promise.all(Object.entries(v).map(async ([a, b]) => [a, await describe(b)]))) : v);
  const idb = {};
  for (const info of (await indexedDB.databases?.()) ?? []) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(info.name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const stores = {};
    for (const name of [...db.objectStoreNames]) {
      const st = db.transaction(name, 'readonly').objectStore(name);
      const keys = await new Promise((res) => { const r = st.getAllKeys(); r.onsuccess = () => res(r.result.map(String).sort()); r.onerror = () => res([]); });
      const pairs = await new Promise((res) => { const out = []; const r = st.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return res(out); out.push([String(c.key), c.value]); c.continue(); }; r.onerror = () => res(out); });
      const digests = {}; for (const [k, v] of pairs) digests[k] = JSON.stringify(await describe(v)).length + ':' + JSON.stringify(await describe(v)).slice(0, 4000);
      stores[name] = { count: keys.length, keys, digests };
    }
    db.close(); idb[info.name] = { version: info.version, stores };
  }
  const opfs = {};
  const walk = async (dir, prefix) => { for await (const [name, handle] of dir.entries()) { if (handle.kind === 'file') { const f = await handle.getFile(); opfs[`${prefix}${name}`] = `${f.size}:${await hex(await f.arrayBuffer())}`; } else await walk(handle, `${prefix}${name}/`); } };
  try { await walk(await navigator.storage.getDirectory(), ''); } catch { /* no file system */ }
  return { local, idb, opfs };
});
/** What the screens say. */
const screens = async (page, nav) => {
  const out = {};
  await nav('Library'); await sleep(1500);
  out.presets = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => (e.querySelector('strong, h3, .sc-lib__name')?.textContent ?? e.textContent).replace(/\s+/g, ' ').trim().slice(0, 60)));
  out.variations = (await page.locator('[data-testid="library-list"] > li').allTextContents()).map((t) => /(\d+) variations?/.exec(t)?.[0] ?? '').filter(Boolean).sort(); // "2 variations" on the preset that got a second file
  out.row017 = ((await page.getByTestId('library-017').textContent().catch(() => '(no row)')) ?? '').replace(/\s+/g, ' ').slice(-90); // kept for diagnosis only
  out.reconnect = (await page.getByTestId('reconnect-banner').count()) > 0 ? 'asks to reconnect local media' : 'no banner';
  out.status001 = (await page.getByTestId('library-status-001').textContent().catch(() => '') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const toggle = page.getByTestId('ual-toggle'); if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click(); await page.getByTestId('ual-grid').waitFor(); await sleep(800);
  out.assets = (await page.locator('[data-testid^="ual-ua-"]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 60)).sort();
  await nav('Engine'); await page.getByTestId('engine-tab-looks').click(); await sleep(600);
  out.looks = (await page.getByTestId('looks-list').innerText()).replace(/\s+/g, ' ');
  out.banks = await page.getByTestId('bank-select').locator('option').allInnerTexts();
  await page.getByTestId('engine-tab-fx').click(); await sleep(500);
  out.chains = await page.getByLabel('Load a saved FX configuration').locator('option').allInnerTexts();
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click(); await sleep(500);
  out.custom = (await page.getByTestId('custom-list').innerText()).replace(/\s+/g, ' ').slice(0, 1500);
  await page.getByTestId('fx-browse').click();
  await page.getByTestId('engine-tab-atmosphere').click(); await sleep(400); await page.getByTestId('atmos-mode-mine').click(); await sleep(500);
  out.atmospheres = (await page.getByTestId('mine-grid').innerText().catch(() => '')).replace(/\s+/g, ' ');
  await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-tab-looks').click(); await sleep(500);
  out.overlayLooks = (await page.locator('.sc-ovconfig').evaluateAll((els) => els.map((e) => e.dataset.name))).sort();
  await nav('Sets'); await sleep(700);
  out.set = { name: await page.getByLabel('Set name').inputValue(), summary: (await page.getByTestId('set-summary').innerText()).replace(/\s+/g, ' ') };
  return out;
};
/** `old` must be inside `now`: every field kept (extra fields are fine), arrays at least as long. */
const kept = (old, now, path = '$', bad = []) => {
  if (old === null || typeof old !== 'object') { if (old !== now) bad.push(`${path}: ${JSON.stringify(old)?.slice(0, 40)} → ${JSON.stringify(now)?.slice(0, 40)}`); return bad; }
  if (now === null || typeof now !== 'object') { bad.push(`${path}: lost`); return bad; }
  if (Array.isArray(old)) { if (!Array.isArray(now) || now.length < old.length) bad.push(`${path}: shorter`); else old.forEach((v, i) => kept(v, now[i], `${path}[${i}]`, bad)); return bad; }
  for (const k of Object.keys(old)) { if (!(k in now)) bad.push(`${path}.${k}: missing`); else kept(old[k], now[k], `${path}.${k}`, bad); }
  return bad;
};
/** Everything in `a` is still in `b`: storage entries (every field), database records (key and unchanged content), files (same bytes). */
const compare = (label, a, b) => {
  const lost = Object.keys(a.local).filter((k) => !(k in b.local));
  check(`${label}: no saved setting was dropped`, lost.length === 0, lost.join(', '));
  const changed = []; for (const k of Object.keys(a.local)) if (k in b.local && a.local[k] !== b.local[k]) { let o; let n; try { o = JSON.parse(a.local[k]); n = JSON.parse(b.local[k]); } catch { changed.push(`${k}: not JSON and changed`); continue; } const bad = kept(o, n); if (bad.length) changed.push(`${k}: ${bad.slice(0, 2).join('; ')}`); }
  check(`${label}: entries that were rewritten kept every field they had`, changed.length === 0, changed.join(' | '));
  const db = []; for (const [name, d] of Object.entries(a.idb)) { const n = b.idb[name]; if (!n) { db.push(`${name}: database gone`); continue; } if (n.version < d.version) db.push(`${name}: version went back ${d.version} → ${n.version}`); for (const [store, s] of Object.entries(d.stores)) { const m = n.stores[store]; if (!m) { db.push(`${name}/${store}: store gone`); continue; } const missing = s.keys.filter((k) => !m.keys.includes(k)); if (missing.length) db.push(`${name}/${store}: ${missing.length} records missing`); const altered = s.keys.filter((k) => m.keys.includes(k) && s.digests[k] !== m.digests[k]); if (altered.length) db.push(`${name}/${store}: ${altered.length} records changed (${altered.slice(0, 2).join(', ')})`); } }
  check(`${label}: every database, store and record is there, unchanged, and no version went backwards`, db.length === 0, db.join(' | '));
  const files = Object.entries(a.opfs).filter(([f, d]) => b.opfs[f] !== d).map(([f]) => f);
  check(`${label}: every stored media file is there with the same bytes (SHA-256)`, files.length === 0, files.slice(0, 3).join(', '));
};
const same = (label, a, b) => {
  check(`${label}: the Library shows the same presets and names`, a.presets.every((p) => b.presets.includes(p)) && b.presets.length >= a.presets.length, `${a.presets.length} → ${b.presets.length}`);
  check(`${label}: the same universal assets, saved looks, banks, chains, atmospheres and overlay looks are listed`, JSON.stringify(a.assets) === JSON.stringify(b.assets) && a.banks.every((x) => b.banks.includes(x)) && a.chains.every((x) => b.chains.includes(x)) && a.atmospheres === b.atmospheres && a.overlayLooks.every((x) => b.overlayLooks.includes(x)) && ['Owner look', 'Owner look 2'].every((n) => b.looks.includes(n)), `${b.assets.length} assets, ${b.overlayLooks.length} overlay looks`);
  check(`${label}: the external GLSL effect is listed as passed`, /Upgrade Tint/i.test(b.custom) && /passed off-air/i.test(b.custom), b.custom.slice(0, 120));
  check(`${label}: the cue set is complete (name, cues, length)`, a.set.name === b.set.name && a.set.summary === b.set.summary, b.set.summary);
  check(`${label}: the linked-folder state is reported plainly (ready, or asks to reconnect)`, /Video ready|reconnect/i.test(`${b.status001} ${b.reconnect}`), `${b.status001} | ${b.reconnect}`);
};
const GLSL = `// @effect Upgrade Tint
// @description A warm tint used to check upgrades
// @author Test
// @licence CC0
// @param float amount "Amount" 0 1 0.6
vec4 mainEffect(vec2 uv) { vec4 c = fxSrc(uv); c.r = mix(c.r, 1.0, amount * 0.5); return c; }
`;
/** Opens the scratch profile on one build, at the same address. */
async function session(site) {
  await serve(site);
  const context = await chromium.launchPersistentContext(profileDir, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context); await scopedStorage(context);
  const errors = []; const page = await context.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  const nav = async (label) => { await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: label, exact: true }).click(); };
  await page.goto(`${BASE}/signal-control/library`); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(5000);
  return { context, page, nav, errors };
}

try {
  mkdirSync(profileDir, { recursive: true });
  // ================================================ A: fill the profile on the OLD build
  await serve(OLD);
  show = await openShow({ ids, name: 'upgrade', projectorWindow: false, profileDir, keepProfile: true });
  let { page } = show; let nav = show.nav;
  const gifs = [1, 2, 3, 4].map((n) => ({ name: `owner_loop-0${n}.gif`, mimeType: 'image/gif', buffer: Buffer.from(movingSquare(90 + n * 4, 64, 8 + n, { delaysCs: [6 + n], transparent: n !== 2 })) }));
  await nav('Library'); await page.getByTestId('ual-toggle').click(); await page.getByTestId('ual-input').setInputFiles(gifs); await page.getByTestId('ual-start').click();
  await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 90_000, 300);
  const open = async (name) => page.locator('[data-testid^="ual-ua-"]', { hasText: name }).getByRole('button', { name: /^Open / }).click();
  await open('Owner loop 01'); await page.getByTestId('ual-use-cinematic').click(); await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('Preset'), 60_000, 400);
  // a second real file attached as a VARIATION of that cinematic, through the screen (the preset that gets it is chosen in the list, by its name)
  await open('Owner loop 04');
  const target = await page.getByLabel('Preset that gets the variation').evaluate((el) => { const o = [...el.options].find((x) => /Owner loop 01/.test(x.textContent)) ?? el.options[1]; return o?.value ?? ''; });
  await page.getByLabel('Preset that gets the variation').selectOption(target); await page.getByTestId('ual-use-variation').click(); await sleep(2000);
  const variationSaid = await page.getByTestId('ual-message').innerText().catch(() => '(no message)'); console.log('  variation attach said:', JSON.stringify({ target, said: variationSaid.replace(/\s+/g, ' ').slice(0, 160) }));
  await open('Owner loop 03'); await page.getByTestId('ual-use-overlay').click(); await sleep(1500);
  await open('Owner loop 02'); await page.getByTestId('ual-roles-none').click(); await sleep(500); await page.getByTestId('ual-role-atmosphere').click(); await sleep(1200);
  await nav('Engine'); await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-add').selectOption('lq-flow'); await sleep(300);
  await page.getByLabel('FX configuration name').fill('Owner chain'); await page.getByTestId('fx-save').click(); await sleep(400);
  await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles([{ name: 'upgrade-tint.fs', mimeType: 'text/plain', buffer: Buffer.from(GLSL) }]);
  await until(async () => (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 1, 60_000, 300); await page.getByTestId('fx-browse').click();
  await page.getByTestId('engine-tab-looks').click();
  for (const n of ['Owner look', 'Owner look 2']) { await page.getByLabel('Look name').fill(n); await page.getByTestId('look-save').click(); await until(async () => (await page.getByTestId('looks-list').innerText()).includes(n), 8000, 150); }
  await page.getByLabel('New bank name').fill('Owner bank'); await page.getByTestId('bank-create').click(); await page.getByTestId('bank-pads').waitFor();
  await page.getByLabel('Look for slot 1', { exact: true }).selectOption({ label: 'Owner look' }); await page.getByLabel('Look for slot 2', { exact: true }).selectOption({ label: 'Owner look 2' }).catch(() => undefined); await sleep(400);
  await show.addGenerator('rings'); await sleep(400);
  await show.studio('looks'); await page.getByLabel('New configuration name').fill('Owner overlay look'); await page.getByTestId('config-save').click(); await sleep(700);
  // stored in the formats this build writes: a saved atmosphere, saved border and edge configurations, tempo-sync settings for a preset
  await page.evaluate(() => {
    const set = (name, value) => localStorage.setItem(window.scName(name), JSON.stringify(value));
    set('sc5.atmos-configs', { 'Owner haze': { id: 'at-liquid', version: 1, intensity: 0.6, mix: 1, speed: 1, params: {} } });
    set('sc5.edge-border-configs', [{ id: 'eb-owner01', kind: 'border', name: 'Owner neon', border: { enabled: true, style: 'neon', thickness: 6, color: '#38e1ff', opacity: 0.9, glow: true } }, { id: 'eb-owner02', kind: 'edge', name: 'Owner soft', edge: { enabled: true, shape: 'rounded', feather: 24, curve: 'smooth' } }]);
    set('sc5.sync-presets', { '002': { mode: 'bar', refBpm: 120, multiplier: 1 } });
  });
  await nav('Sets'); await page.getByLabel('Set name').fill('Owner set');
  for (let i = 0; i < 4; i += 1) await page.getByRole('button', { name: 'Add cue' }).click();
  await page.getByTestId('set-save').click(); await sleep(800);
  const beforeScreens = await screens(page, nav); console.log('  library row 017 as the old build shows it:', beforeScreens.row017);
  const A = await census(page);
  console.log('  stored on the old build:', JSON.stringify({ localKeys: Object.keys(A.local).length, databases: Object.fromEntries(Object.entries(A.idb).map(([k, v]) => [k.replace(/~.*/, ''), Object.fromEntries(Object.entries(v.stores).map(([s, x]) => [s, x.count]))])), mediaFiles: Object.keys(A.opfs).length }));
  check('a preset really has a SECOND file as a variation, made through the screen (the library lists “2 variations”)', beforeScreens.variations.some((v) => /^2 variations/.test(v)), JSON.stringify(beforeScreens.variations));
  check('the old build’s profile holds a real library: assets, a cinematic from a GIF, an overlay and an overlay look, an atmosphere role, a chain, an imported GLSL effect, two looks and a bank, a four-cue set, border, edge, atmosphere and tempo-sync settings', beforeScreens.assets.length >= 3 && beforeScreens.presets.length >= 17 && /Owner look 2/.test(beforeScreens.looks) && beforeScreens.chains.includes('Owner chain') && beforeScreens.overlayLooks.includes('Owner overlay look') && /Upgrade Tint/i.test(beforeScreens.custom) && /4 cues/.test(beforeScreens.set.summary) && Object.keys(A.opfs).length >= 3 && 'sc5.edge-border-configs' in Object.fromEntries(Object.keys(A.local).map((k) => [k.replace(/~.*/, ''), 1])), JSON.stringify({ assets: beforeScreens.assets.length, presets: beforeScreens.presets.length, overlayLooks: beforeScreens.overlayLooks, set: beforeScreens.set.summary, files: Object.keys(A.opfs).length }));
  await show.close(); show = null;

  // ================================================ B: forward to the NEW build, then make new data there
  live = await session(NEW); ({ page, nav } = live);
  const B = await census(page); const Bscreens = await screens(page, nav);
  compare('forward upgrade', A, B); same('forward upgrade', beforeScreens, Bscreens);
  check('forward upgrade: the new build opened the old data without page errors', live.errors.length === 0, live.errors.slice(0, 2).join(' | '));
  await nav('Engine'); await page.getByTestId('engine-tab-looks').click(); await page.getByLabel('Look name').fill('Made on the new build'); await page.getByTestId('look-save').click();
  await until(async () => (await page.getByTestId('looks-list').innerText()).includes('Made on the new build'), 8000, 150);
  await page.getByTestId('engine-tab-fx').click(); await page.getByTestId('fx-browse').click(); await page.getByTestId('fxb-tab-custom').click();
  await page.getByTestId('custom-input').setInputFiles([{ name: 'made-later.fs', mimeType: 'text/plain', buffer: Buffer.from(GLSL.replace('Upgrade Tint', 'Made Later Tint').replace('0.5', '0.4')) }]);
  await until(async () => (await page.locator('[data-testid^="custom-x-"][data-status="tested"]').count()) === 2, 60_000, 300); await page.getByTestId('fx-browse').click();
  await page.getByTestId('engine-tab-audio').click(); await page.getByTestId('mod-matrix-summary').click(); await page.getByTestId('mod-new-source').selectOption('bass'); await page.getByTestId('mod-new-target').selectOption('overlay:all:scale'); await page.getByTestId('mod-add').click(); await sleep(800);
  // things only the cumulative build can make: a show (with a timed event), a visual delay, an automatic tempo-source preference
  await page.getByTestId('engine-tab-shows').click(); await page.getByTestId('show-new').click(); await sleep(300); await page.getByLabel('Show name').fill('Made on the new build show');
  await page.getByTestId('event-add-blackout').click(); await sleep(300);
  await page.getByTestId('engine-tab-audio').click(); await page.locator('input[type="range"][aria-label="Hold the visuals behind the audio"]').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '120'); el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(400);
  await page.getByTestId('media-tempo-sync-summary').click().catch(() => undefined); await page.getByTestId('timing-mode').selectOption('auto').catch(() => undefined); await sleep(500);
  await nav('Sets'); await page.getByLabel('Set name').fill('Owner set'); await sleep(300);
  const B2 = await census(page); const B2screens = await screens(page, nav);
  check('new data made after the upgrade is stored (a look, a second imported GLSL effect, a matrix assignment)', /Made on the new build/.test(B2screens.looks) && /Made Later Tint/i.test(B2screens.custom) && Object.keys(B2.local).some((k) => /modulation-matrix/.test(k)), `${B2screens.custom.slice(0, 80)}`);
  await live.context.close(); live = null;

  // ================================================ C: roll BACK to the OLD build on the same profile
  live = await session(OLD); ({ page, nav } = live);
  const C = await census(page); const Cscreens = await screens(page, nav);
  compare('rollback', B2, C); same('rollback', beforeScreens, Cscreens);
  check('rollback: the old build opens the data the new build touched without page errors', live.errors.length === 0, live.errors.slice(0, 2).join(' | '));
  console.log('  (information) after the rollback the old build lists the look made on the new build:', /Made on the new build/.test(Cscreens.looks), '| the starter effect:', /Made Later Tint/i.test(Cscreens.custom));
  await live.context.close(); live = null;

  // ================================================ D: forward again
  live = await session(NEW); ({ page, nav } = live);
  const D = await census(page); const Dscreens = await screens(page, nav);
  compare('forward again', C, D); same('forward again', beforeScreens, Dscreens);
  check('forward again: what was made on the new build is still there after the round trip', /Made on the new build/.test(Dscreens.looks) && /Made Later Tint/i.test(Dscreens.custom) && Object.keys(D.local).some((k) => /modulation-matrix/.test(k)));
  check('forward again: the show, the visual delay and the timing preference made on the new build are stored, and the show is listed', ['sc5.shows', 'sc5.timing', 'sc5.audio-input'].every((k) => Object.keys(D.local).some((x) => x.startsWith(k))) && /"mode":"auto"/.test(Object.entries(D.local).find(([k]) => k.startsWith('sc5.timing'))?.[1] ?? '') && /"visualDelayMs":120/.test(Object.entries(D.local).find(([k]) => k.startsWith('sc5.audio-input'))?.[1] ?? ''), Object.keys(D.local).filter((k) => /shows|timing|audio-input/.test(k)).join(', '));
  await nav('Engine'); await page.getByTestId('engine-tab-shows').click(); await sleep(600);
  check('forward again: the show made on the new build is in the Shows list', (await page.getByTestId('show-select').locator('option').allInnerTexts()).some((t) => /Made on the new build show/.test(t)));
  check('forward again: the library still lists the preset with 2 variations', Dscreens.variations.some((v) => /^2 variations/.test(v)), JSON.stringify(Dscreens.variations));
  check('forward again: no page errors', live.errors.length === 0, live.errors.slice(0, 2).join(' | '));
  writeFileSync(join(work, 'e1-upgrade.json'), JSON.stringify({ results, screens: { beforeScreens, Bscreens, Cscreens, Dscreens } }, null, 1));
  await live.context.close(); live = null;
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  server?.kill();
  await show?.close().catch(() => undefined);
  await live?.context.close().catch(() => undefined);
  rmSync(profileDir, { recursive: true, force: true });
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nupgrade preservation: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
