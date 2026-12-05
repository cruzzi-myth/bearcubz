// Ableton Link in the real app, against the REAL helper and bridge and a SEPARATE Link participant standing in for djay Pro on the other
// computer (it is built from the same Link library, so it proves the plumbing and the timing, not djay Pro itself). The app connects to the
// bridge on 127.0.0.1 with the token the bridge printed, follows the tempo and the bar position, falls back to manual when Link goes quiet,
// and follows again when it returns. Nothing here involves the owner's browser, address or data.
//   SC_LINK_BIN=<folder with linkhelper and linkpeer> SC_BASE=http://localhost:4298/portal SC_SHOW_FOLDER SC_LIBRARY SC_WORK   node --env-file=<.env.integration> tests/signal-control/e1-link.mjs
import { spawn } from 'node:child_process';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const BIN = process.env.SC_LINK_BIN ?? '';
if (!BIN) throw new Error('Set SC_LINK_BIN to the folder holding linkhelper and linkpeer.');
const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'link-helper', 'bridge.mjs');
const ORIGIN = new URL(process.env.SC_BASE ?? 'http://localhost:4280/portal').origin;
const PORT = 47800 + Math.floor(Math.random() * 400);
const { work } = env();
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const { ids, cleanup } = await identities(work);
let show = null; const children = [];
const run = (cmd, args) => { const c = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] }); children.push(c); return c; };
const peerStart = (tempo) => { const p = run(join(BIN, 'linkpeer'), [String(tempo)]); p.say = (l) => p.stdin.write(`${l}\n`); return p; };
const watchdog = setTimeout(async () => { console.log('FAIL the test did not finish within 12 minutes'); for (const c of children) c.kill('SIGKILL'); await show?.close().catch(() => undefined); await cleanup().catch(() => undefined); process.exit(2); }, 720_000);
watchdog.unref?.();

/** A bare second reader on the bridge, to know what Link itself says at a given moment (the truth the page is compared with). */
const truth = (token) => new Promise((resolve) => {
  const out = { latest: null }; const s = net.connect(PORT, '127.0.0.1'); let buf = Buffer.alloc(0); let up = false;
  s.on('connect', () => s.write([`GET /link?token=${token} HTTP/1.1`, `Host: 127.0.0.1:${PORT}`, `Origin: ${ORIGIN}`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
  s.on('data', (d) => { buf = Buffer.concat([buf, d]); if (!up) { const e = buf.indexOf('\r\n\r\n'); if (e < 0) return; buf = buf.subarray(e + 4); up = true; resolve(out); }
    while (buf.length >= 2) { let len = buf[1] & 0x7f; let off = 2; if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; } if (buf.length < off + len) break; try { const m = JSON.parse(buf.toString('utf8', off, off + len)); if (m.kind === 'timing') out.latest = { ...m, readAt: Date.now() }; } catch { /* status */ } buf = buf.subarray(off + len); } });
  out.close = () => s.destroy();
});

try {
  const bridge = run('node', [BRIDGE, '--helper', join(BIN, 'linkhelper'), '--origin', ORIGIN, '--port', String(PORT)]);
  const ready = await new Promise((resolve) => { let b = ''; bridge.stdout.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { try { resolve(JSON.parse(b.slice(0, i))); } catch { resolve(null); } } }); setTimeout(() => resolve(null), 8000); });
  const token = ready?.token; check('the bridge is running with a token', Boolean(token));
  show = await openShow({ ids, name: 'e1-link', projectorWindow: false });
  const { page } = show;
  await show.nav('Performance'); await page.getByTestId('media-tempo-sync-summary').click();
  check('before connecting, Ableton Link is offered but cannot be chosen as the tempo source', (await page.getByLabel('Tempo source').locator('option[value="link"]').isDisabled()) && /not connected/.test(await page.getByTestId('link-state').innerText()));

  // a wrong token is refused with a plain reason
  await page.getByTestId('link-advanced').locator('summary').click(); await page.getByTestId('link-port').fill(String(PORT)); await page.getByTestId('link-token').fill('x'.repeat(30)); await page.getByTestId('link-connect').click();
  check('a wrong token is refused, with a reason', await until(async () => /refused/i.test(await page.getByTestId('link-state').innerText()) && /did not accept/.test(await page.getByTestId('link-error').innerText().catch(() => '')), 8000, 200), await page.getByTestId('link-error').innerText().catch(() => ''));
  await page.getByTestId('link-token').fill(token); await page.getByTestId('link-connect').click();
  check('the right port and token connect', await until(async () => /waiting for a Link session|in a Link session/.test(await page.getByTestId('link-state').innerText()), 10_000, 200), await page.getByTestId('link-state').innerText());
  check('with nobody else on Link, the app says so and Link stays unchosen (the helper has not founded a session)', /waiting for a Link session/.test(await page.getByTestId('link-state').innerText()) && (await page.getByLabel('Tempo source').locator('option[value="link"]').isEnabled()));

  // another participant starts, AFTER the helper
  const peer = peerStart(138); let peerLog = ''; peer.stdout.on('data', (d) => { peerLog += d; });
  check('when the other participant appears the app shows the Link session and its tempo, 138 BPM', await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()) && /^138\./.test(await page.getByTestId('link-reading').innerText()), 25_000, 250), `${await page.getByTestId('link-state').innerText()} | ${await page.getByTestId('link-reading').innerText()}`);
  await page.getByLabel('Tempo source').selectOption('link');
  check('choosing Ableton Link makes the BPM follow Link (138)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 138) < 0.3, 8000, 200), await page.getByTestId('bpm-input').inputValue());
  peer.say('status'); await sleep(400);
  check('and the other participant has kept its own tempo (138)', /status tempo 138\.0000/.test(peerLog), peerLog.trim().split('\n').pop());

  // bar position: the app's position in the bar against Link's own, sampled several times
  const t = await truth(token); await sleep(800);
  const errors = [];
  for (let i = 0; i < 8; i += 1) {
    const text = await page.getByTestId('tempo-position').innerText(); const m = /beat (\d) of 4 · (\d+)%/.exec(text); const readAt = Date.now();
    if (m && t.latest) { const mine = Number(m[1]) - 1 + Number(m[2]) / 100; const link = (t.latest.phase + ((readAt - t.latest.readAt) * t.latest.tempo) / 60_000) % 4; let e = mine - link; e = ((e + 6) % 4) - 2; errors.push(Math.abs(e)); }
    await sleep(350);
  }
  errors.sort((a, b) => a - b);
  check('the position in the bar matches Link’s (median difference under 0.35 beat, which is about 150 ms and includes the polling of this test)', errors.length >= 6 && errors[Math.floor(errors.length / 2)] < 0.35, errors.map((e) => e.toFixed(2)).join(' '));
  t.close();

  // tempo change
  peer.say('tempo 124');
  check('a tempo change on the other participant moves the app’s BPM (124) within 5 s', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 124) < 0.3, 5000, 200), await page.getByTestId('bpm-input').inputValue());

  // loss and recovery
  peer.say('quit'); await sleep(300); peer.kill('SIGKILL');
  check('when Link goes quiet the tempo holds and the source returns to manual within 25 s, with a notice', await until(async () => (await page.getByLabel('Tempo source').inputValue()) === 'manual', 25_000, 300) && Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 124) < 1, `${await page.getByLabel('Tempo source').inputValue()} ${await page.getByTestId('bpm-input').inputValue()}`);
  check('the app reports the helper has left Link and is waiting again', await until(async () => /waiting for a Link session/.test(await page.getByTestId('link-state').innerText()), 20_000, 300), await page.getByTestId('link-state').innerText());
  const peer2 = peerStart(100); let log2 = ''; peer2.stdout.on('data', (d) => { log2 += d; });
  await until(async () => /in a Link session with 1 other/.test(await page.getByTestId('link-state').innerText()), 30_000, 300);
  await page.getByLabel('Tempo source').selectOption('link');
  check('when Link returns it can be chosen again and the BPM follows the new tempo (100)', await until(async () => Math.abs(Number(await page.getByTestId('bpm-input').inputValue()) - 100) < 0.3, 8000, 200), await page.getByTestId('bpm-input').inputValue());
  peer2.say('status'); await sleep(400);
  check('the returning participant again kept its own tempo (100)', /status tempo 100\.0000/.test(log2), log2.trim().split('\n').pop());
  await page.getByTestId('link-disconnect').click();
  check('Disconnect ends it: the source is manual and the state is not connected', (await page.getByLabel('Tempo source').inputValue()) === 'manual' && /not connected/.test(await page.getByTestId('link-state').innerText()));
  const errs = show.pageErrors.filter((e) => !/Failed to load resource/i.test(e));
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 5).join(' / '));
} finally {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  await show?.close().catch(() => undefined);
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nAbleton Link in the app: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
