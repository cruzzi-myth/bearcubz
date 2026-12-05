// Link RECONNECTION in the real app (RC3), against a FAKE bridge that speaks the bridge's WebSocket protocol on 127.0.0.1 and joins no Link session,
// so it cannot disturb a real djay Pro session on the same network. It cuts the connection (a network blip) and checks: the loss is announced, the tempo
// source falls back to manual and holds the BPM, the app reconnects BY ITSELF when the path returns, Link can be chosen again, and Disconnect stops retrying.
// The real helper and bridge are covered by e1-link.mjs (needs a quiet network). Nothing here involves the owner's browser or data.
//   SC_BASE=http://localhost:<port>/portal SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-link-reconnect.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const ORIGIN = new URL(process.env.SC_BASE ?? 'http://localhost:4280/portal').origin;
const PORT = 47800 + Math.floor(Math.random() * 400);
const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);

let show = null; const children = [];
const run = (cmd, args) => { const c = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] }); children.push(c); return c; };
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 6 minutes'); for (const c of children) c.kill('SIGKILL'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 6 * 60_000);
watchdog.unref?.();
// A FAKE bridge that speaks the bridge's WebSocket protocol on 127.0.0.1 and nothing else: it joins no Link session and sends nothing on the network,
// so this test cannot touch a real djay Pro session on the same network. (The real helper and bridge are covered by e1-link.mjs, which needs a quiet network.)
const TOKEN = 'reconnect_test_token_0123456789'; let up = true; const socks = new Set(); let tempo = 126;
const frame = (txt) => { const b = Buffer.from(txt); const h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); return Buffer.concat([h, b]); };
const server = http.createServer((q, r) => { r.writeHead(404); r.end(); });
server.on('upgrade', (req, sock) => {
  const url = new URL(req.url, 'http://x');
  if (!up || url.searchParams.get('token') !== TOKEN || req.headers.origin !== ORIGIN) { sock.write('HTTP/1.1 403 Forbidden\r\n\r\n'); sock.destroy(); return; }
  const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
  socks.add(sock); sock.on('close', () => socks.delete(sock)); sock.on('error', () => undefined); sock.on('data', () => undefined);
  sock.write(frame(JSON.stringify({ kind: 'status', helper: 'running', policy: 'joined', discovery: 'listening' })));
});
const t0b = Date.now();
setInterval(() => { const beat = ((Date.now() - t0b) / 60000) * tempo; const m = JSON.stringify({ kind: 'timing', v: 1, enabled: true, tempo, beat, phase: beat % 4, quantum: 4, peers: 1, playing: false, micros: Date.now() * 1000, policy: 'joined', discovery: 'listening' }); for (const s of socks) { try { s.write(frame(m)); } catch { /* closing */ } } }, 50).unref();
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const cut = () => { up = false; for (const s of [...socks]) s.destroy(); };
try {
  const token = TOKEN; check('the fake bridge is listening on 127.0.0.1 only', true);
  show = await openShow({ ids, name: 'e1-link-reconnect', projectorWindow: false });
  const { page } = show;
  await show.nav('Performance'); await page.getByTestId('media-tempo-sync-summary').click();
  await page.getByTestId('link-advanced').locator('summary').click(); await page.getByTestId('link-port').fill(String(PORT)); await page.getByTestId('link-token').fill(token); await page.getByTestId('link-connect').click();
  check('connected and in a Link session (126)', await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 15_000, 200), await page.getByTestId('link-state').innerText());
  await page.getByLabel('Tempo source').selectOption('link');
  check('Link is the tempo source and the BPM follows (126)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 126) < 0.3, 8000, 200), await page.getByTestId('bpm-input').inputValue());
  // the djay dialog states the truth
  await page.getByRole('button', { name: /djay/i }).first().click().catch(() => undefined);
  const dj = await page.getByTestId('djay-status').innerText().catch(() => '');
  check('the djay Link dialog shows live status, not the old "not implemented" text', /Active Link session/.test(dj) && !/not implemented/.test(dj) && /126\.00 BPM/.test(await page.getByTestId('djay-bpm').innerText()), dj);
  await page.keyboard.press('Escape').catch(() => undefined);

  // 1. the connection is cut (a network blip), the bridge keeps running
  cut();
  check('on loss the app says the connection was lost and that it is reconnecting', await until(async () => /connection lost/.test(await page.getByTestId('link-state').innerText()) && /Reconnecting automatically/.test(await page.getByTestId('link-error').innerText().catch(() => '')), 6000, 100), `${await page.getByTestId('link-state').innerText()} / ${await page.getByTestId('link-error').innerText().catch(() => '')}`);
  check('while Link is gone the tempo source falls back to manual and the BPM holds', await until(async () => (await page.getByLabel('Tempo source').inputValue()) === 'manual', 20_000, 300) && Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 126) < 1, `${await page.getByLabel('Tempo source').inputValue()} ${await page.getByTestId('bpm-input').inputValue()}`);
  await sleep(4000); // several retries fail while the path is down
  check('it keeps trying without the operator pressing anything (still "lost", not "refused")', /connection lost/.test(await page.getByTestId('link-state').innerText()), await page.getByTestId('link-state').innerText());
  // 2. the path returns: it reconnects by itself
  up = true; const t0 = Date.now();
  check('when the path returns it reconnects BY ITSELF and sees the Link session again', await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 25_000, 200), `${Date.now() - t0} ms; ${await page.getByTestId('link-state').innerText()}`);
  await page.getByLabel('Tempo source').selectOption('link');
  check('Link can be chosen again at once and the BPM follows it (126)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 126) < 0.3, 8000, 200), await page.getByTestId('bpm-input').inputValue());
  // 3. Disconnect stops the retrying for good
  cut(); await until(async () => /connection lost/.test(await page.getByTestId('link-state').innerText()), 6000, 100);
  await page.getByTestId('link-disconnect').click(); up = true; await sleep(6000);
  check('after Disconnect it does NOT reconnect by itself', /not connected/.test(await page.getByTestId('link-state').innerText()), await page.getByTestId('link-state').innerText());
  const errs = show.pageErrors.filter((e) => !/Failed to load resource|WebSocket connection to/i.test(e));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / '));
} finally {
  server.close(); for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nLink reconnection: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
