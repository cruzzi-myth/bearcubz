// The Ableton Link helper and its browser bridge, tested against a SEPARATE Link participant (the test fixture `linkpeer`, standing in for djay
// Pro on the other computer). Node only: no browser, no owner data, no network beyond Link's own local-network traffic. What it proves:
// real tempo and beat phase from another process, peer discovery, disconnection and reconnection, a tempo change, a bridge that is
// local-only, token-protected, origin-checked and read-only, a clean shutdown, and recovery when the helper dies. It does NOT prove anything
// about djay Pro, a second computer, Wi-Fi or Ethernet: the fixture shares the Link library with the helper and runs on this Mac.
//   SC_LINK_BIN=<folder with linkhelper and linkpeer>   node tests/signal-control/link-helper-test.mjs
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = process.env.SC_LINK_BIN ?? '';
if (!BIN) throw new Error('Set SC_LINK_BIN to the folder holding linkhelper and linkpeer (see tools/link-helper/build.sh).');
// By default the PACKAGED bridge beside the built helper (the folder the owner would receive), so the package itself is what is tested.
const BRIDGE = process.env.SC_LINK_BRIDGE ?? join(BIN, 'bridge.mjs');
const PORT = 47218 + Math.floor(Math.random() * 500);
const ORIGIN = 'http://localhost:4299';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 10_000, step = 100) => { const end = Date.now() + timeout; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; };

const children = [];
const run = (cmd, args, opts = {}) => { const c = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], ...opts }); children.push(c); return c; };
const peerStart = (tempo) => { const p = run(join(BIN, 'linkpeer'), [String(tempo)]); p.say = (line) => p.stdin.write(`${line}\n`); return p; };
const peerStop = async (p) => { try { p.say('quit'); } catch { /* gone */ } await sleep(300); try { p.kill('SIGKILL'); } catch { /* gone */ } };

/** A minimal WebSocket client over a raw socket, so any header can be sent (a browser would add its own Origin and Host). */
function connect({ token = null, origin = ORIGIN, host = `127.0.0.1:${PORT}`, path = '/link', address = '127.0.0.1' } = {}) {
  return new Promise((resolve) => {
    const out = { status: 0, messages: [], socket: null, closed: false };
    const socket = net.connect(PORT, address); out.socket = socket;
    let buffer = Buffer.alloc(0); let upgraded = false;
    socket.on('error', (e) => { out.error = e.code ?? e.message; resolve(out); });
    socket.on('close', () => { out.closed = true; resolve(out); });
    socket.on('connect', () => socket.write([`GET ${path}${token !== null ? `?token=${encodeURIComponent(token)}` : ''} HTTP/1.1`, `Host: ${host}`, ...(origin ? [`Origin: ${origin}`] : []), 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
    socket.on('data', (d) => {
      buffer = Buffer.concat([buffer, d]);
      if (!upgraded) { const end = buffer.indexOf('\r\n\r\n'); if (end < 0) return; out.status = Number(/^HTTP\/1\.1 (\d+)/.exec(buffer.toString('latin1', 0, end))?.[1] ?? 0); buffer = buffer.subarray(end + 4); upgraded = out.status === 101; if (!upgraded) return resolve(out); resolve(out); }
      while (buffer.length >= 2) { let len = buffer[1] & 0x7f; let off = 2; if (len === 126) { if (buffer.length < 4) break; len = buffer.readUInt16BE(2); off = 4; } if (buffer.length < off + len) break; if ((buffer[0] & 0x0f) === 1) { try { out.messages.push(JSON.parse(buffer.toString('utf8', off, off + len))); } catch { /* not JSON */ } } buffer = buffer.subarray(off + len); }
    });
    out.send = (text) => { const body = Buffer.from(text); const mask = Buffer.from([1, 2, 3, 4]); const head = Buffer.from([0x81, 0x80 | body.length]); socket.write(Buffer.concat([head, mask, Buffer.from(body.map((b, i) => b ^ mask[i % 4]))])); };
    out.latest = (kind) => [...out.messages].reverse().find((m) => m.kind === kind);
  });
}

let bridge = null; let token = null;
try {
  // ---------------------------------------------------------------- start: a separate Link participant, then the bridge (which starts the helper)
  // The bridge and helper start FIRST, with nobody else on Link: the helper must stay outside Link (it must not found a session of its own).
  bridge = run('node', [BRIDGE, '--helper', join(BIN, 'linkhelper'), '--origin', ORIGIN, '--port', String(PORT)]);
  const ready = await new Promise((resolve) => { let b = ''; bridge.stdout.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { try { resolve(JSON.parse(b.slice(0, i))); } catch { resolve(null); } } }); setTimeout(() => resolve(null), 8000); });
  token = ready?.token;
  check('the bridge starts and reports its port and a random token', ready?.kind === 'ready' && ready.port === PORT && typeof token === 'string' && token.length >= 30);

  // ---------------------------------------------------------------- local only, token, origin, host
  const lsof = execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(bridge.pid)], { encoding: 'utf8' });
  check('it listens on 127.0.0.1 only', new RegExp(`127\\.0\\.0\\.1:${PORT}\\b`).test(lsof) && !/\*:\d+|0\.0\.0\.0/.test(lsof), lsof.split('\n').slice(1).join(' ').replace(/\s+/g, ' ').slice(0, 100));
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  const viaLan = lan ? await connect({ address: lan, token }) : { error: 'no network interface to try' };
  check('another computer on the network could not connect (the address on the local network is refused)', Boolean(viaLan.error) || viaLan.status !== 101, `${lan ?? 'no LAN address'}: ${viaLan.error ?? viaLan.status}`);
  const bad = {
    'no token': await connect({ token: null }), 'a wrong token': await connect({ token: `${token}x` }), 'a page from another address': await connect({ token, origin: 'http://localhost:9999' }),
    'a request with no origin': await connect({ token, origin: null }), 'a web page pretending to be another host (DNS rebinding)': await connect({ token, host: 'attacker.example:80' }), 'the wrong path': await connect({ token, path: '/other' }),
  };
  for (const [what, c] of Object.entries(bad)) check(`refused: ${what}`, c.status >= 400 && c.status !== 101, `HTTP ${c.status}`);
  const good = await connect({ token });
  check('a page with the token from the allowed address is accepted (HTTP 101)', good.status === 101);

  // ---------------------------------------------------------------- real tempo and beat phase from the other participant
  await sleep(7000);
  const alone = good.latest('timing');
  check('alone, the helper stays OUTSIDE Link: not enabled, no peers, waiting (so it can never found a session or set anyone’s tempo)', alone && alone.enabled === false && alone.peers === 0 && alone.policy === 'waiting' && good.latest('status')?.discovery === 'listening', JSON.stringify(alone) + ' ' + good.latest('status')?.discovery);
  // Now another participant (a stand-in for the DJ laptop) starts, AFTER the helper: it must keep its own tempo.
  const peer = peerStart(132); let peerLog = ''; peer.stdout.on('data', (d) => { peerLog += d; });
  const seen = await until(() => good.latest('timing')?.peers >= 1 && good.latest('timing'), 20_000, 100);
  check('when another participant appears the helper notices it (by listening) and joins its session, within 20 s', Boolean(seen) && seen.enabled === true && seen.policy === 'joined', JSON.stringify(seen ?? good.latest('timing')));
  await sleep(1500); peer.say('status'); await sleep(500);
  check('and the other participant KEEPS its own tempo (132): the helper did not change it', /status tempo 132\.0000 peers 1/.test(peerLog), peerLog.trim().split('\n').pop());
  check('the helper reports that tempo, 132 BPM', Math.abs((good.latest('timing')?.tempo ?? 0) - 132) < 0.05, `${good.latest('timing')?.tempo}`);
  const a = good.latest('timing'); await sleep(2000); const b = good.latest('timing');
  const expected = (132 / 60) * ((b.micros - a.micros) / 1e6);
  check('the beat position advances at exactly that tempo (beats between two readings 2 s apart)', Math.abs((b.beat - a.beat) - expected) < 0.02, `${(b.beat - a.beat).toFixed(4)} vs ${expected.toFixed(4)}`);
  check('the beat phase stays inside the bar (0 to 4) and is the beat modulo 4', b.phase >= 0 && b.phase < 4 && Math.abs(((b.beat % 4) + 4) % 4 - b.phase) < 0.01, `${b.phase} / ${b.beat}`);
  const interval = (() => { const t = good.messages.filter((m) => m.kind === 'timing'); return (t.at(-1).micros - t.at(-21).micros) / 20000; })();
  check('readings arrive about every 50 ms', interval > 40 && interval < 70, `${interval.toFixed(1)} ms`);

  // ---------------------------------------------------------------- tempo change, disconnection, reconnection
  peer.say('tempo 140');
  check('a tempo change on the other participant reaches the browser (140 BPM) within 5 s', Boolean(await until(() => Math.abs((good.latest('timing')?.tempo ?? 0) - 140) < 0.1, 5000, 100)), `${good.latest('timing')?.tempo}`);
  await peerStop(peer);
  check('when the other participant disappears the peer count falls to 0 (so Signal Control can fall back)', Boolean(await until(() => good.latest('timing')?.peers === 0, 20_000, 200)), `peers ${good.latest('timing')?.peers}`);
  check('and the helper LEAVES Link again within 20 s (nothing of its own is left behind to be adopted by the next program)', Boolean(await until(() => good.latest('timing')?.enabled === false && good.latest('timing')?.policy === 'waiting', 20_000, 200)), JSON.stringify(good.latest('timing')));
  await sleep(2000);
  const peer2 = peerStart(126); let peer2Log = ''; peer2.stdout.on('data', (d) => { peer2Log += d; });
  check('when one comes back the helper finds it again, joins, and follows ITS tempo (126 BPM), not the stale 140 it had before', Boolean(await until(() => good.latest('timing')?.peers >= 1 && Math.abs(good.latest('timing').tempo - 126) < 0.1, 25_000, 200)), JSON.stringify(good.latest('timing')));
  await sleep(1000); peer2.say('status'); await sleep(500);
  check('and again the returning participant keeps its own tempo (126)', /status tempo 126\.0000 peers 1/.test(peer2Log), peer2Log.trim().split('\n').pop());

  // ---------------------------------------------------------------- read-only: nothing a page sends changes anything
  const before = good.latest('timing').tempo;
  good.send('{"set":"tempo","value":60}'); good.send('tempo 60'); good.socket.write(Buffer.from([0x82, 0x82, 1, 2, 3, 4, 5 ^ 1, 6 ^ 2])); await sleep(1500);
  const afterPage = good.latest('timing');
  check('messages sent by a page are ignored: the Link tempo is unchanged and the connection is not abused', Math.abs(afterPage.tempo - before) < 0.1 && afterPage.peers >= 1, `${before} → ${afterPage.tempo}`);
  const uid = execFileSync('ps', ['-o', 'uid=', '-p', String(bridge.pid)], { encoding: 'utf8' }).trim();
  const helperPid = execFileSync('pgrep', ['-P', String(bridge.pid)], { encoding: 'utf8' }).trim().split('\n')[0];
  check('it runs as the ordinary user, not as an administrator', uid !== '0' && execFileSync('ps', ['-o', 'uid=', '-p', helperPid], { encoding: 'utf8' }).trim() !== '0', `uid ${uid}`);
  let helperPorts = ''; try { helperPorts = execFileSync('lsof', ['-nP', '-a', '-p', helperPid, '-iTCP'], { encoding: 'utf8' }).trim(); } catch { /* lsof exits 1 when there is nothing to list */ }
  check('the helper itself opens no TCP port (only Link’s own UDP on the local network)', helperPorts === '', helperPorts.slice(0, 80));

  // ---------------------------------------------------------------- the limit on pages, recovery when the helper dies, clean shutdown
  const extra = []; for (let i = 0; i < 4; i += 1) extra.push(await connect({ token }));
  check('at most four pages can listen at once; a fifth is turned away (HTTP 503)', extra.filter((c) => c.status === 101).length === 3 && extra.some((c) => c.status === 503), extra.map((c) => c.status).join(','));
  for (const c of extra) c.socket.destroy();
  execFileSync('kill', ['-9', helperPid]);
  const childPid = () => { try { return execFileSync('pgrep', ['-P', String(bridge.pid)], { encoding: 'utf8' }).trim().split('\n')[0] || null; } catch { return null; } };
  check('if the helper dies the bridge starts a new one within 10 s, which waits outside Link and then joins again', Boolean(await until(() => { const p = childPid(); return p && p !== helperPid; }, 10_000, 200)) && Boolean(await until(() => good.latest('timing')?.peers >= 1 && good.latest('timing')?.enabled === true, 25_000, 300)), JSON.stringify(good.latest('timing')));
  bridge.kill('SIGTERM');
  check('stopping the bridge stops the helper and closes the port (clean shutdown)', Boolean(await until(() => { try { execFileSync('pgrep', ['-x', 'linkhelper']); return null; } catch { return true; } }, 5000, 200)) && Boolean(await until(async () => (await connect({ token })).error === 'ECONNREFUSED', 3000, 200)));
  await peerStop(peer2);
  // closing the bridge's standard input ends it too (the launcher window closing)
  const b2 = run('node', [BRIDGE, '--helper', join(BIN, 'linkhelper'), '--origin', ORIGIN, '--port', String(PORT + 1)]); await sleep(1500); b2.stdin.end();
  check('closing the launcher’s input also ends the bridge and the helper', Boolean(await until(() => b2.exitCode !== null, 4000, 100)) && Boolean(await until(() => { try { execFileSync('pgrep', ['-x', 'linkhelper']); return null; } catch { return true; } }, 3000, 200)));
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { execFileSync('pkill', ['-x', 'linkhelper']); } catch { /* none */ } try { execFileSync('pkill', ['-x', 'linkpeer']); } catch { /* none */ }
}
const failed = results.filter((r) => !r.ok);
console.log(`\nLink helper and bridge: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
