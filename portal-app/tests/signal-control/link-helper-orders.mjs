// The Ableton Link helper under every start-up order and rough treatment (Stage H), against a SEPARATE Link participant (`linkpeer`, standing in for djay
// Pro): the other participant first, both at once, two competing sessions with different tempos, a participant that dies without saying goodbye, rapid tempo
// changes, a browser page that comes and goes, and the helper being killed and restarted over and over. The protection being tested in every scenario is the same:
// THE OTHER PARTICIPANT'S TEMPO IS NEVER CHANGED BY THE HELPER. It does not test djay Pro, a second computer, Wi-Fi or Ethernet.
//   SC_LINK_BIN=<folder with linkhelper, linkpeer and bridge.mjs>   node tests/signal-control/link-helper-orders.mjs
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import { join } from 'node:path';

const BIN = process.env.SC_LINK_BIN ?? '';
if (!BIN) throw new Error('Set SC_LINK_BIN to the folder holding linkhelper, linkpeer and bridge.mjs (see tools/link-helper/build.sh).');
const BRIDGE = process.env.SC_LINK_BRIDGE ?? join(BIN, 'bridge.mjs');
const ORIGIN = 'http://localhost:4299';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 10_000, step = 100) => { const end = Date.now() + timeout; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(step); } return null; };
const children = [];
const run = (cmd, args) => { const c = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }); children.push(c); return c; };
let nextPort = 48100 + Math.floor(Math.random() * 300);

/** A participant standing in for the DJ software. `status()` asks it what tempo and how many peers IT sees. */
function peerStart(tempo) {
  const p = run(join(BIN, 'linkpeer'), [String(tempo)]); p.log = ''; p.stdout.on('data', (d) => { p.log += d; }); p.say = (line) => { try { p.stdin.write(`${line}\n`); } catch { /* gone */ } };
  p.status = async () => { const before = p.log.length; p.say('status'); await sleep(450); const m = [...p.log.slice(before).matchAll(/status tempo ([\d.]+) peers (\d+)/g)].at(-1); return m ? { tempo: Number(m[1]), peers: Number(m[2]) } : null; };
  return p;
}
const peerKill = async (p, how = 'SIGKILL') => { try { p.kill(how); } catch { /* gone */ } await sleep(300); };
const peerQuit = async (p) => { try { p.say('quit'); } catch { /* gone */ } await sleep(300); try { p.kill('SIGKILL'); } catch { /* gone */ } };

function connect(port, token) {
  return new Promise((resolve) => {
    const out = { status: 0, messages: [], socket: null };
    const socket = net.connect(port, '127.0.0.1'); out.socket = socket; let buffer = Buffer.alloc(0); let upgraded = false;
    socket.on('error', (e) => { out.error = e.code ?? e.message; resolve(out); }); socket.on('close', () => resolve(out));
    socket.on('connect', () => socket.write([`GET /link?token=${encodeURIComponent(token)} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Origin: ${ORIGIN}`, 'Upgrade: websocket', 'Connection: Upgrade', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''].join('\r\n')));
    socket.on('data', (d) => {
      buffer = Buffer.concat([buffer, d]);
      if (!upgraded) { const end = buffer.indexOf('\r\n\r\n'); if (end < 0) return; out.status = Number(/^HTTP\/1\.1 (\d+)/.exec(buffer.toString('latin1', 0, end))?.[1] ?? 0); buffer = buffer.subarray(end + 4); upgraded = out.status === 101; resolve(out); if (!upgraded) return; }
      while (buffer.length >= 2) { let len = buffer[1] & 0x7f; let off = 2; if (len === 126) { if (buffer.length < 4) break; len = buffer.readUInt16BE(2); off = 4; } if (buffer.length < off + len) break; if ((buffer[0] & 0x0f) === 1) { try { out.messages.push(JSON.parse(buffer.toString('utf8', off, off + len))); } catch { /* not JSON */ } } buffer = buffer.subarray(off + len); }
    });
    out.latest = (kind) => [...out.messages].reverse().find((m) => m.kind === kind);
    out.tempos = () => new Set(out.messages.filter((m) => m.kind === 'timing' && m.peers > 0).map((m) => Math.round(m.tempo * 10) / 10));
  });
}
/** Starts the bridge (which starts the helper) and opens one page connection to it. */
async function bridgeUp() {
  const port = nextPort++; const bridge = run('node', [BRIDGE, '--helper', join(BIN, 'linkhelper'), '--origin', ORIGIN, '--port', String(port)]);
  const ready = await new Promise((resolve) => { let b = ''; bridge.stdout.on('data', (d) => { b += d; const i = b.indexOf('\n'); if (i >= 0) { try { resolve(JSON.parse(b.slice(0, i))); } catch { resolve(null); } } }); setTimeout(() => resolve(null), 15_000); });
  if (!ready?.token) throw new Error('the bridge did not start');
  const page = await connect(port, ready.token); return { bridge, port, token: ready.token, page };
}
const shut = async (b) => { b.page.socket?.destroy(); b.bridge.kill('SIGTERM'); await sleep(600); };
const timing = (b) => b.page.latest('timing');
const near = (a, b, tol = 0.15) => Math.abs(a - b) < tol;

try {
  // ============ A: the other participant is ALREADY there when the helper starts
  { const peer = peerStart(128); await sleep(2500); const b = await bridgeUp();
    const joined = await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled && timing(b), 30_000, 150);
    check('A. other participant first, helper second: the helper finds it and joins within 30 s', Boolean(joined), JSON.stringify(joined ?? timing(b)));
    await sleep(1500); const s = await peer.status();
    check('A. …it follows the other participant’s tempo (128) and the other participant KEEPS 128', joined && near(timing(b).tempo, 128) && s && near(s.tempo, 128), `helper ${timing(b)?.tempo}, participant ${JSON.stringify(s)}`);
    await shut(b); await peerQuit(peer); }

  // ============ B: both start at the same instant
  { const peer = peerStart(124); const b = await bridgeUp();
    const joined = await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled && timing(b), 35_000, 150);
    check('B. both at once: they find each other within 35 s', Boolean(joined), JSON.stringify(joined ?? timing(b)));
    await sleep(1500); const s = await peer.status();
    check('B. …tempo 124 on both sides, the participant unchanged', joined && near(timing(b).tempo, 124) && s && near(s.tempo, 124), `helper ${timing(b)?.tempo}, participant ${JSON.stringify(s)}`);
    await shut(b); await peerQuit(peer); }

  // ============ C: two competing sessions with different tempos
  { const p1 = peerStart(120); await sleep(1500); const b = await bridgeUp(); await until(() => timing(b)?.peers >= 1, 30_000, 150);
    const p2 = peerStart(150); await sleep(15_000);
    const s1 = await p1.status(); const s2 = await p2.status(); const t = timing(b)?.tempo;
    check('C. a second participant with another tempo (120 vs 150) joins: all three end up on ONE tempo', s1 && s2 && near(s1.tempo, s2.tempo, 0.2) && near(t, s1.tempo, 0.3), `p1 ${JSON.stringify(s1)} p2 ${JSON.stringify(s2)} helper ${t}`);
    check('C. …and it is one of THEIR tempos (120 or 150): the helper did not invent one', [120, 150].some((x) => near(t, x, 0.3)), `helper ${t}`);
    const tempos = [...b.page.tempos()]; check('C. …in the whole run the helper only ever reported 120 or 150 (never a tempo of its own)', tempos.every((x) => [120, 150].some((y) => near(x, y, 0.3)) ) , tempos.join(', '));
    await shut(b); await peerQuit(p1); await peerQuit(p2); }

  // ============ D: the other participant DIES (no goodbye), then a new one appears with another tempo
  { const peer = peerStart(133); await sleep(1500); const b = await bridgeUp(); await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled, 30_000, 150);
    await peerKill(peer, 'SIGKILL');
    const gone = await until(() => timing(b)?.peers === 0, 40_000, 250);
    check('D. a participant killed without a goodbye is noticed (peer count falls to 0) within 40 s', Boolean(gone), `peers ${timing(b)?.peers}`);
    const left = await until(() => timing(b)?.enabled === false && timing(b)?.policy === 'waiting', 30_000, 250);
    check('D. …and the helper leaves Link again (it will not be adopted by the next program)', Boolean(left), JSON.stringify(timing(b)));
    const peer2 = peerStart(110); const again = await until(() => timing(b)?.peers >= 1 && near(timing(b).tempo, 110, 0.2), 35_000, 200);
    check('D. a new participant at 110 BPM is found and followed (not the stale 133)', Boolean(again), `helper ${timing(b)?.tempo}`);
    await sleep(1000); const s = await peer2.status(); check('D. …and it keeps its own 110', s && near(s.tempo, 110), JSON.stringify(s));
    await shut(b); await peerQuit(peer2); }

  // ============ E: rapid tempo changes on the other participant
  { const peer = peerStart(100); await sleep(1500); const b = await bridgeUp(); await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled, 30_000, 150);
    for (const x of [160, 90, 128, 75, 140]) { peer.say(`tempo ${x}`); await sleep(350); }
    const settled = await until(() => near(timing(b)?.tempo ?? 0, 140, 0.15), 5000, 100);
    check('E. five tempo changes in under two seconds (160, 90, 128, 75, 140): the helper ends on the last one (140) within 5 s', Boolean(settled), `${timing(b)?.tempo}`);
    const s = await peer.status(); check('E. …and the participant itself is on 140 (nothing pulled it anywhere else)', s && near(s.tempo, 140), JSON.stringify(s));
    await shut(b); await peerQuit(peer); }

  // ============ F: a browser page that closes and comes back while Link runs
  { const peer = peerStart(122); await sleep(1500); const b = await bridgeUp(); await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled, 30_000, 150);
    b.page.socket.destroy(); await sleep(1200); const again = await connect(b.port, b.token);
    const quick = await until(() => again.latest('timing')?.peers >= 1 && near(again.latest('timing').tempo, 122), 3000, 100);
    check('F. a page that reconnects gets the current tempo and the peers within 3 s (the helper kept running)', Boolean(quick), JSON.stringify(again.latest('timing')));
    again.socket.destroy(); await shut(b); await peerQuit(peer); }

  // ============ G: the helper is killed and restarted again and again while the other participant plays
  { const peer = peerStart(133); await sleep(1500); const b = await bridgeUp(); await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled, 30_000, 150);
    let allKept = true; const seen = [];
    for (let i = 0; i < 3; i += 1) {
      const pid = execFileSync('pgrep', ['-P', String(b.bridge.pid)], { encoding: 'utf8' }).trim().split('\n')[0];
      execFileSync('kill', ['-9', pid]);
      await until(() => { try { const p = execFileSync('pgrep', ['-P', String(b.bridge.pid)], { encoding: 'utf8' }).trim().split('\n')[0]; return p && p !== pid; } catch { return false; } }, 12_000, 200);
      await until(() => timing(b)?.peers >= 1 && timing(b)?.enabled && near(timing(b).tempo, 133, 0.2), 35_000, 250);
      const s = await peer.status(); seen.push(s?.tempo); if (!s || !near(s.tempo, 133, 0.05)) allKept = false;
    }
    check('G. the helper killed and restarted three times: the other participant’s tempo stays 133 every time (a helper joining and leaving never moves it)', allKept, seen.join(', '));
    await shut(b); await peerQuit(peer); }
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  for (const c of children) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { execFileSync('pkill', ['-x', 'linkhelper']); } catch { /* none */ } try { execFileSync('pkill', ['-x', 'linkpeer']); } catch { /* none */ }
}
const failed = results.filter((r) => !r.ok);
console.log(`\nLink start-up orders and rough treatment: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
