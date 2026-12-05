#!/usr/bin/env node
// Signal Control Link bridge: lets the browser READ what the Link helper sees, and nothing else.
//
//   node bridge.mjs --helper <path to linkhelper> --origin http://localhost:4477 [--port 47218] [--quantum 4]
//
// - Listens on 127.0.0.1 ONLY (never on the network), on one port, with a random token created at every launch.
// - A browser must present that token AND come from an origin you listed with --origin (a page on any other address is refused), and the Host
//   header must name this machine (a defence against DNS rebinding).
// - It is read-only: it forwards the helper's timing lines to connected pages and ignores anything a page sends. It cannot change the Link
//   session, the DJ's tempo or playback, and it reads no files, microphone, clipboard or screen.
// - It does not start at login and has no background mode. It ends (and ends the helper) on Control-C, SIGTERM, or when its own standard
//   input closes, and the helper ends if this process dies.
// No dependencies: only Node's own modules.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { LINK_MULTICAST_ADDRESS, LINK_PORT, parseLinkPacket } from '../signal-link/linkProtocol.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const all = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const helperPath = opt('--helper');
const origins = new Set(all('--origin'));
const port = Number(opt('--port', '47218'));
const quantum = opt('--quantum', '4');
if (!helperPath || !origins.size) { console.error('usage: node bridge.mjs --helper <linkhelper> --origin <http://localhost:4477> [--origin …] [--port 47218] [--quantum 4]'); process.exit(2); }
for (const o of origins) if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}$/.test(o) && !/^https:\/\/([a-z0-9-]+\.)+[a-z]{2,}$/.test(o)) { console.error(`Refusing origin “${o}”: only http://localhost:PORT, http://127.0.0.1:PORT or an exact https://host origin are allowed.`); process.exit(2); }
if (!Number.isInteger(port) || port < 1024 || port > 65535) { console.error('The port must be between 1024 and 65535.'); process.exit(2); }

const token = randomBytes(24).toString('base64url');
const MAX_CLIENTS = 4;
const clients = new Set();
let last = null; let helperAlive = false; let lastLineAt = 0; let helper = null; let closing = false;

const same = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const frame = (text) => { const body = Buffer.from(text); const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]); return Buffer.concat([head, body]); };
const send = (socket, text) => { if (!socket.destroyed && socket.writable) socket.write(frame(text)); };
// ---- DO NO HARM: the helper stays OUTSIDE Link until another participant is seen, and leaves when it is alone again. A participant that sat
// in Link by itself would found a session, and a program that joined later (the DJ's) would adopt that session's tempo: the helper must never be able
// to do that. Other participants are noticed by LISTENING to Link's discovery announcements (nothing is sent by this part).
const seenAt = new Map(); // node id -> time last announced
let policy = 'waiting'; let joinedAt = 0; let zeroSince = 0; let leftAt = 0; let discovery = 'starting';
const othersSeen = () => { const now = Date.now(); let n = 0; for (const [id, e] of seenAt) { if (now - e.t > 8000) seenAt.delete(id); else n += 1; } return n; };
/** The tempo the other participant itself announces: the helper starts with the same value, so even a tie between sessions could not change it. */
const observedTempo = () => { let best = null; for (const e of seenAt.values()) if (e.bpm && (!best || e.t > best.t)) best = e; return best ? best.bpm : null; };
const tell = (line) => { try { helper?.stdin.write(`${line}\n`); } catch { /* the helper is gone */ } };
function listenForParticipants() {
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (e) => { discovery = `unavailable: ${e.code ?? e.message}`; });
  socket.on('message', (message) => { const p = parseLinkPacket(message); if (!p) return; if (p.type === 'byebye') seenAt.delete(p.nodeId); else seenAt.set(p.nodeId, { t: Date.now(), bpm: p.timeline?.bpm ?? seenAt.get(p.nodeId)?.bpm ?? null }); });
  socket.bind(LINK_PORT, () => {
    let joined = 0; for (const i of Object.values(networkInterfaces()).flat()) if (i && i.family === 'IPv4') { try { socket.addMembership(LINK_MULTICAST_ADDRESS, i.address); joined += 1; } catch { /* no multicast on it */ } }
    discovery = joined ? 'listening' : 'unavailable: no network interface with multicast';
  });
  socket.unref?.(); return socket;
}
function policyTick() {
  const now = Date.now();
  if (policy === 'waiting') {
    if (othersSeen() > 0 && now - leftAt > 5000 && helperAlive) { const bpm = observedTempo(); tell(bpm ? `join ${bpm}` : 'join'); policy = 'joined'; joinedAt = now; zeroSince = 0; }
  } else if (last) {
    const peers = JSON.parse(last).peers ?? 0;
    if (peers > 0) zeroSince = 0; else if (!zeroSince) zeroSince = now;
    // Nobody else is in the session any more (after a grace period for them to show up): leave, so no session of our own lingers.
    if (now - joinedAt > 8000 && zeroSince && now - zeroSince > 3000) { tell('leave'); policy = 'waiting'; leftAt = now; seenAt.clear(); }
  }
}
const status = () => JSON.stringify({ v: 1, kind: 'status', helper: helperAlive ? 'running' : 'stopped', policy, discovery, clients: clients.size, lastLineAgeMs: lastLineAt ? Date.now() - lastLineAt : null });

const server = createServer((req, res) => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Signal Control Link bridge: WebSocket only.\n'); });
server.on('upgrade', (req, socket) => {
  const refuse = (code, why) => { socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
  try {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const host = String(req.headers.host ?? '');
    if (req.method !== 'GET' || url.pathname !== '/link') return refuse(404, 'Not Found');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(403, 'Forbidden'); // DNS rebinding
    if (!origins.has(String(req.headers.origin ?? ''))) return refuse(403, 'Forbidden');
    if (!same(url.searchParams.get('token') ?? '', token)) return refuse(401, 'Unauthorized');
    const key = req.headers['sec-websocket-key']; if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13') return refuse(400, 'Bad Request');
    if (clients.size >= MAX_CLIENTS) return refuse(503, 'Service Unavailable');
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    clients.add(socket); send(socket, status()); if (last) send(socket, last);
    socket.on('data', (chunk) => {
      // Read-only: a ping gets a pong, a close is honoured, everything else a page might send is ignored.
      const op = chunk[0] & 0x0f;
      if (op === 0x8) { socket.end(Buffer.from([0x88, 0x00])); } else if (op === 0x9) { socket.write(Buffer.from([0x8a, 0x00])); }
    });
    const gone = () => clients.delete(socket); socket.on('close', gone); socket.on('error', gone);
  } catch { refuse(400, 'Bad Request'); }
});

function startHelper() {
  helper = spawn(helperPath, ['--quantum', quantum], { stdio: ['pipe', 'pipe', 'inherit'] });
  helperAlive = true; policy = 'waiting'; leftAt = Date.now() - 5000; last = null; let buffer = '';
  helper.stdout.on('data', (d) => {
    buffer += d.toString();
    let i; while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      try { const j = JSON.parse(line); if (j && j.v === 1) { last = JSON.stringify({ ...j, kind: 'timing', policy, discovery }); lastLineAt = Date.now(); for (const c of clients) send(c, last); } } catch { /* a malformed line is dropped */ }
    }
  });
  helper.on('exit', () => { helperAlive = false; if (!closing) { for (const c of clients) send(c, status()); setTimeout(() => { if (!closing) startHelper(); }, 2000); } });
}
setInterval(() => { for (const c of clients) send(c, status()); }, 2000).unref();

function shutdown() { if (closing) return; closing = true; for (const c of clients) c.destroy(); server.close(); try { helper?.kill('SIGTERM'); } catch { /* gone */ } setTimeout(() => process.exit(0), 300).unref(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
process.stdin.on('end', shutdown); process.stdin.resume(); // the program that started this one has gone: end too

server.listen(port, '127.0.0.1', () => {
  startHelper(); listenForParticipants(); setInterval(policyTick, 500).unref();
  // One machine-readable line first (a launcher or a test reads it), then the human instructions.
  console.log(JSON.stringify({ kind: 'ready', port, token, origins: [...origins] }));
  console.error(`Signal Control Link bridge is running on 127.0.0.1:${port} (this Mac only). Token for this launch: ${token}`);
  console.error(`In Signal Control: Engine → Sync → Ableton Link, enter port ${port} and this token (the launcher normally does this for you). Press Control-C to stop.`);
});
