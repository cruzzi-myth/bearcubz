// START LINK HELPER and connecting without Retry, in the real app, cross-origin like the permanent portal (page and launcher on different local
// ports). The REAL launcher server and supervisor run a FAKE bridge (joins no Link session, so no real djay Pro session is touched).
// Checks: with no helper the page says so and offers Start Link Helper; a helper started AFTER the page opened is found and connected with no
// Retry; Start Link Helper asks for the one fixed address signalcontrol://start (nothing else, no data), keeps the page where it is, and connects as
// soon as the helper answers; with no helper at all it reports that the helper did not start; the library is untouched throughout.
//   SC_STAGED_SITE=<site> SC_DEV_PORTAL=<dev build> SC_BASE=http://localhost:<page port>/portal SC_LAUNCHER_PORT=<launcher port> SC_WORK ...
//   node --env-file=<.env.integration> tests/signal-control/e1-link-start.mjs
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)); const TOOLS = join(HERE, '..', '..', 'tools');
const { work } = env(); const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const PAGE_PORT = Number(new URL(process.env.SC_BASE).port); const PORT = Number(process.env.SC_LAUNCHER_PORT ?? PAGE_PORT); const ORIGIN = `http://localhost:${PORT}`; const CROSS = PORT !== PAGE_PORT; // CROSS: the page comes from ANOTHER origin than the launcher, as the permanent portal will // SC_BASE=http://localhost:<free port, not 4477>/portal
const { ids, cleanup } = await identities(work);
const L = join(work, 'launcher'); rmSync(L, { recursive: true, force: true }); mkdirSync(join(L, 'Link helper'), { recursive: true });
cpSync(process.env.SC_STAGED_SITE, join(L, 'site'), { recursive: true }); rmSync(join(L, 'site', 'portal'), { recursive: true, force: true }); cpSync(process.env.SC_DEV_PORTAL, join(L, 'site', 'portal'), { recursive: true });
cpSync(join(TOOLS, 'launcher', 'server.mjs'), join(L, 'server.mjs')); cpSync(join(TOOLS, 'link-helper', 'linksupervisor.mjs'), join(L, 'linksupervisor.mjs'));
writeFileSync(join(L, 'Link helper', 'linkhelper'), '#!/bin/sh\n'); // present, never run: the fake bridge stands in
writeFileSync(join(L, 'Link helper', 'bridge.mjs'), `
import http from 'node:http'; import { createHash, randomBytes } from 'node:crypto';
const a = process.argv.slice(2); const port = Number(a[a.indexOf('--port') + 1]); const origins = a.flatMap((x, i) => (x === '--origin' ? [a[i + 1]] : [])); const origin = origins[0]; const token = randomBytes(24).toString('base64url');
const frame = (t) => { const b = Buffer.from(t); return Buffer.concat([Buffer.from([0x81, b.length < 126 ? b.length : 126, ...(b.length < 126 ? [] : [b.length >> 8, b.length & 255])]), b]); };
const socks = new Set(); const s = http.createServer((q, r) => { r.writeHead(404); r.end(); });
s.on('upgrade', (req, sock) => { const u = new URL(req.url, 'http://x'); if (u.searchParams.get('token') !== token || !origins.includes(req.headers.origin)) { sock.write('HTTP/1.1 403 Forbidden\\r\\n\\r\\n'); sock.destroy(); return; }
  const k = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + k + '\\r\\n\\r\\n'); socks.add(sock); sock.on('close', () => socks.delete(sock)); sock.on('error', () => {}); sock.on('data', () => {}); });
const t0 = Date.now(); setInterval(() => { const beat = ((Date.now() - t0) / 60000) * 128; const m = JSON.stringify({ kind: 'timing', v: 1, enabled: true, tempo: 128, beat, phase: beat % 4, quantum: 4, peers: 1, playing: false, micros: 0, policy: 'joined', discovery: 'listening' }); for (const x of socks) { try { x.write(frame(m)); } catch {} } }, 50).unref();
s.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ kind: 'ready', port, token, origins: [origin] })));
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
`);
let server = null; let show = null; let pageServer = null;
const watchdog = setTimeout(async () => { console.log('FAIL did not finish within 8 minutes'); server?.kill('SIGKILL'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 8 * 60_000); watchdog.unref?.();
const bridges = () => { try { return execFileSync('pgrep', ['-f', `${L}/Link helper/bridge.mjs`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); } catch { return []; } };
const hs = async (headers = {}) => { const r = await fetch(`${ORIGIN}/__link-handshake`, { headers }); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
const startServer = () => spawn(process.execPath, ['server.mjs'], { cwd: L, env: { ...process.env, SC_LOCAL_PORT: String(PORT), SC_LINK_ORIGINS: `http://localhost:${PAGE_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
const stopServer = async () => { server?.kill('SIGTERM'); server = null; await until(async () => bridges().length === 0, 8000, 200); };
try {
  if (!CROSS) throw new Error('run with SC_LAUNCHER_PORT different from the page port');
  pageServer = spawn(process.execPath, [join(HERE, 'pages-server.mjs'), process.env.SC_DEV_PORTAL, String(PAGE_PORT)], { stdio: 'ignore' }); await sleep(1500);
  show = await openShow({ ids, name: 'e1-link-start', projectorWindow: false });
  const { page } = show;
  const asked = []; await page.route(/^signalcontrol:/, (route) => { asked.push(route.request().url()); return route.abort(); }).catch(() => undefined);
  page.on('request', (r) => { if (r.url().startsWith('signalcontrol:')) asked.push(r.url()); });
  await page.addInitScript((p) => { try { window.sessionStorage.setItem('sc5.launcher-port', p); } catch { /* */ } }, String(PORT)); await page.reload(); await sleep(2000);
  await show.nav('Library'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  const lib0 = ((await page.getByTestId('media-health').textContent()) ?? '').replace(/\s+/g, ' ').replace(/Re-check.*$/, '').trim();
  await show.nav('Performance'); await page.getByTestId('media-tempo-sync-summary').click();
  const text = async () => (await page.getByTestId('link-launcher').innerText()).replace(/\s+/g, ' ');
  const state = async () => page.getByTestId('link-state').innerText();
  check('with no helper running it says so and offers Start Link Helper (no localhost wording)', await until(async () => /not running on this Mac/.test(await text()), 15_000, 300) && await page.getByTestId('link-start-helper').isVisible() && !/not served by the Signal Control launcher/.test(await text()), await text());
  // 1. helper started AFTER the page opened: found within the page's own watch (every 5 s), no Retry pressed
  server = startServer(); const t1 = Date.now();
  check('a helper started after the page opened is found and connected with no Retry', await until(async () => /in a Link session with 1 other/.test(await state()), 20_000, 300), `${Math.round((Date.now() - t1) / 1000)} s`);
  check('Start Link Helper is hidden while connected', !(await page.getByTestId('link-start-helper').isVisible().catch(() => false)));
  // 2. Start Link Helper with the helper starting a moment later (as the companion app does). From here on clicks are dispatched in the page:
  // Chromium's own "open external application" prompt for signalcontrol:// (shown to the operator in real Chrome) holds back real mouse input in automation.
  await page.getByTestId('link-disconnect').click(); await stopServer(); await sleep(1500);
  const url0 = page.url();
  await page.getByTestId('link-start-helper').dispatchEvent('click'); await sleep(500);
  check('Start Link Helper asks for exactly signalcontrol://start and nothing else', asked.length >= 1 && asked.every((u) => /^signalcontrol:\/\/start\/?$/.test(u)), JSON.stringify(asked));
  check('the page stays where it is (no navigation away from the workstation)', page.url() === url0, page.url());
  check('it says it is starting the helper', /Starting the Link helper/.test(await text()), await text());
  await sleep(2500); server = startServer(); const t2 = Date.now();
  check('it connects by itself as soon as the helper answers (no Retry)', await until(async () => /in a Link session with 1 other/.test(await state()), 10_000, 200), `${Math.round((Date.now() - t2) / 1000)} s`);
  check('exactly one bridge is running', bridges().length === 1, String(bridges().length));
  // 3. Start Link Helper with nothing installed/answering: after the one-minute watch it reports the helper did not start
  await page.getByTestId('link-disconnect').dispatchEvent('click'); await stopServer(); await sleep(1500);
  await page.getByTestId('link-start-helper').dispatchEvent('click');
  check('with no helper at all it reports that the helper did not answer, with install guidance', await until(async () => /did not answer/.test(await text()) && /Signal Control Link/.test(await text()), 75_000, 1000), `${await text()} | state: ${await state()}`);
  check('Start Link Helper is still offered afterwards', await page.getByTestId('link-start-helper').isVisible());
  // library untouched
  await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: 'Library', exact: true }).dispatchEvent('click'); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500);
  const lib1 = ((await page.getByTestId('media-health').textContent()) ?? '').replace(/\s+/g, ' ').replace(/Re-check.*$/, '').trim();
  check('the library summary is unchanged', lib0 === lib1, `${lib0} → ${lib1}`);
  const errs = show.pageErrors.filter((e) => !/Failed to load resource|WebSocket connection to|signalcontrol/i.test(e));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); }
finally { try { pageServer?.kill('SIGKILL'); } catch { /* gone */ } try { server?.kill('SIGKILL'); } catch { /* gone */ } for (const p of bridges()) { try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ } } await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); clearTimeout(watchdog); }
const failed = results.filter((r) => !r.ok); console.log(`\nStart Link Helper: ${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
