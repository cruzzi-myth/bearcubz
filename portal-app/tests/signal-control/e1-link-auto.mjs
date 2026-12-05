// AUTOMATIC Link connection, end to end in the real app: a scratch launcher folder runs the REAL launcher server (tools/launcher/server.mjs) and the REAL
// supervisor (tools/link-helper/linksupervisor.mjs) with a FAKE bridge program that speaks the bridge's protocol on 127.0.0.1 and joins no Link session
// (so no real djay Pro session can be touched). Checks: the app connects with no typing, the token is never fixed, a helper that dies is restarted with NEW
// credentials and the app follows, only one bridge runs, nothing is exposed to another origin, and stopping the server stops the bridge.
//   SC_STAGED_SITE=<a staged package's site folder> SC_DEV_PORTAL=<dev build folder with index.html> SC_WORK ...   node --env-file=<.env.integration> tests/signal-control/e1-link-auto.mjs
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
const watchdog = setTimeout(async () => { console.log('FAIL did not finish within 6 minutes'); server?.kill('SIGKILL'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 6 * 60_000); watchdog.unref?.();
const bridges = () => { try { return execFileSync('pgrep', ['-f', `${L}/Link helper/bridge.mjs`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean); } catch { return []; } };
const hs = async (headers = {}) => { const r = await fetch(`${ORIGIN}/__link-handshake`, { headers }); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
try {
  server = spawn(process.execPath, ['server.mjs'], { cwd: L, env: { ...process.env, SC_LOCAL_PORT: String(PORT), SC_LINK_ORIGINS: CROSS ? `http://localhost:${PAGE_PORT}` : 'https://bearcubz.com' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await until(async () => { try { return (await hs()).body?.running === true; } catch { return false; } }, 15_000, 200);
  const first = (await hs()).body;
  check('the launcher server starts the helper by itself and offers port and token to the page', first?.installed && first?.running && first.port > 1024 && first.token?.length >= 30, `port ${first?.port}`);
  check('exactly one bridge process is running', bridges().length === 1, String(bridges().length));
  check('a request from another website (cross-site, or a foreign Origin) is refused the credentials', (await hs({ 'Sec-Fetch-Site': 'cross-site' })).status === 403 && (await hs({ Origin: 'http://evil.example' })).status === 403);
  const rebind = await new Promise((resolve) => { const r = spawn('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Host: evil.example', `http://127.0.0.1:${PORT}/__link-handshake`]); let o = ''; r.stdout.on('data', (d) => { o += d; }); r.on('close', () => resolve(o)); });
  check('a request naming another host (DNS rebinding) is refused', rebind === '403', rebind);
  if (CROSS) { pageServer = spawn(process.execPath, [join(HERE, 'pages-server.mjs'), process.env.SC_DEV_PORTAL, String(PAGE_PORT)], { stdio: 'ignore' }); await sleep(1500); }
  if (CROSS) {
    const pre = await fetch(`${ORIGIN}/__link-handshake`, { method: 'OPTIONS', headers: { Origin: `http://localhost:${PAGE_PORT}` } });
    check('the preflight from the allowed portal origin is answered, with the private-network permission', pre.status === 204 && pre.headers.get('access-control-allow-origin') === `http://localhost:${PAGE_PORT}` && pre.headers.get('access-control-allow-private-network') === 'true');
    const bad = await fetch(`${ORIGIN}/__link-handshake`, { headers: { Origin: 'https://evil.example' } });
    check('another website is refused (no permission headers at all)', bad.status === 403 && !bad.headers.get('access-control-allow-origin'));
    const prodlike = await fetch(`${ORIGIN}/__link-handshake`, { headers: { Origin: 'https://bearcubz.com.evil.example' } });
    check('a look-alike of the portal address is refused', prodlike.status === 403);
  }
  show = await openShow({ ids, name: 'e1-link-auto', projectorWindow: false });
  const { page } = show; if (CROSS) { await page.addInitScript((p) => { try { window.sessionStorage.setItem('sc5.launcher-port', p); } catch { /* */ } }, String(PORT)); await page.reload(); await sleep(1500); }
  await show.nav('Performance'); await page.getByTestId('media-tempo-sync-summary').click();
  check('the app connects to the helper with NO typing (port and token never entered)', await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 20_000, 300), await page.getByTestId('link-state').innerText());
  check('it says the launcher runs the helper', /started by the Signal Control launcher/.test(await page.getByTestId('link-launcher').innerText()));
  await page.getByLabel('Tempo source').selectOption('link');
  check('choosing Ableton Link makes the BPM follow (128)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 128) < 0.3, 8000, 200), await page.getByTestId('bpm-input').inputValue());
  // the helper dies: the launcher restarts it with NEW credentials and the app follows by itself
  const tokenBefore = (await hs()).body.token; const pidBefore = bridges()[0];
  process.kill(Number(pidBefore), 'SIGKILL');
  check('when the helper dies the app reports the loss', await until(async () => /connection lost/.test(await page.getByTestId('link-state').innerText()), 8000, 100), await page.getByTestId('link-state').innerText());
  const back = await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 40_000, 300);
  const after = (await hs()).body;
  check('the launcher restarted the helper with a NEW random token, and the app reconnected by itself', back && after.token !== tokenBefore && after.restarts >= 1, `restarts ${after?.restarts}`);
  check('still exactly one bridge process (no duplicates)', bridges().length === 1, String(bridges().length));
  await page.getByLabel('Tempo source').selectOption('link');
  check('Link can be chosen again and the BPM follows (128)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 128) < 0.3, 8000, 200));
  // Link (musical timing) and audio (frequency, amplitude, kicks) at the same time, independently: the SIMULATED test signal is not a real input
  await show.nav('Engine'); await page.getByTestId('engine-tab-audio').click(); await page.getByTestId('audio-studio-summary').click();
  await page.getByTestId('audio-test-select').selectOption('kick'); await page.getByTestId('audio-test-start').click();
  const peakAt = async () => Number(await page.getByTestId('audio-peak').evaluate((el) => getComputedStyle(el).getPropertyValue('--level')) || 0);
  check('audio runs (simulated) while Link is connected: the meters move', await until(async () => (await peakAt()) > 0.2, 12_000, 150), String(await peakAt()));
  await sleep(4000);
  await show.nav('Performance');
  check('Link stays the tempo source and the BPM stays 128: the audio estimate does not take over', (await page.getByLabel('Tempo source').inputValue()) === 'link' && Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 128) < 0.3, `${await page.getByLabel('Tempo source').inputValue()} ${await page.getByTestId('bpm-input').inputValue()}`);
  // the djay dialog
  await page.getByRole('button', { name: /djay Link/ }).click(); await sleep(400);
  const dj = (await page.getByTestId('djay-status').innerText()) + ' | ' + (await page.getByTestId('djay-helper').innerText()) + ' | ' + (await page.getByTestId('djay-bpm').innerText()) + ' | ' + (await page.getByTestId('djay-source').innerText());
  check('the djay Link dialog shows an active session, the helper, the live BPM and the tempo source', /Active Link session/.test(dj) && /running on this Mac/.test(dj) && /128\.00 BPM/.test(dj) && /following djay Pro/.test(dj), dj);
  await page.keyboard.press('Escape').catch(() => undefined);
  // Disconnect, then the app must not reconnect by itself
  await page.getByTestId('link-disconnect').click(); await sleep(6000);
  check('after Disconnect it does not reconnect by itself', /not connected/.test(await page.getByTestId('link-state').innerText()), await page.getByTestId('link-state').innerText());
  await page.getByTestId('link-auto-connect').click();
  check('"Connect automatically" brings it back', await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 15_000, 300));
  const errs = show.pageErrors.filter((e) => !/Failed to load resource|WebSocket connection to/i.test(e));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  // stopping the launcher stops the helper
  server.kill('SIGTERM'); const gone = await until(async () => bridges().length === 0, 8000, 200);
  check('stopping the launcher server stops the helper (nothing left running)', gone, String(bridges().length));
  check('no pid file is left behind', !existsSync(join(L, 'link-bridge.pid')));
} catch (error) { check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / ')); }
finally { try { pageServer?.kill('SIGKILL'); } catch { /* gone */ } try { server?.kill('SIGKILL'); } catch { /* gone */ } for (const p of bridges()) { try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ } } await show?.close().catch(() => undefined); await cleanup(); }
const failed = results.filter((r) => !r.ok); console.log(`\nautomatic Link connection: ${results.length - failed.length}/${results.length} passed`); process.exit(failed.length ? 1 : 0);
