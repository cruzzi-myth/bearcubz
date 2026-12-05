// Can a SECURE (https) page on a public-looking name reach the local Link launcher and bridge? Chrome is told that bearcubz.test means this Mac (port 443 → 8443) and
// to accept a self-signed certificate, so the page has a real https origin (https://bearcubz.test) and a secure context. The REAL launcher server and supervisor run in a
// scratch folder with a FAKE bridge (it joins no Link session). Checks the browser rules that differ from http://localhost: mixed content (http and ws to 127.0.0.1 from https),
// the cross-origin handshake with the private-network preflight, and that another https origin is refused. LIMIT: the page is still served from 127.0.0.1, so Chrome's Local
// Network Access rules for a page served from a PUBLIC address (a permission prompt) are not exercised here; only the real production site can show that.
//   SC_CERT_DIR=<folder with cert.pem and key.pem> node tests/signal-control/link-https-origin.mjs
import { spawn } from 'node:child_process';
import https from 'node:https';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
const HERE = dirname(fileURLToPath(import.meta.url)); const TOOLS = join(HERE, '..', '..', 'tools'); const CERT = process.env.SC_CERT_DIR;
let pass = 0; let fail = 0; const check = (n, ok, d = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ` (${d})` : ''}`); };
const LPORT = 4560 + Math.floor(Math.random() * 30);
const L = mkdtempSync(join(tmpdir(), 'sc-https-')); mkdirSync(join(L, 'Link helper')); mkdirSync(join(L, 'site', 'portal'), { recursive: true });
writeFileSync(join(L, 'site', 'portal', 'index.html'), '<!doctype html><title>x</title>'); writeFileSync(join(L, 'site', '404.html'), 'nf');
cpSync(join(TOOLS, 'launcher', 'server.mjs'), join(L, 'server.mjs')); cpSync(join(TOOLS, 'link-helper', 'linksupervisor.mjs'), join(L, 'linksupervisor.mjs'));
writeFileSync(join(L, 'Link helper', 'linkhelper'), '#!/bin/sh\n');
writeFileSync(join(L, 'Link helper', 'bridge.mjs'), `
import http from 'node:http'; import { createHash, randomBytes } from 'node:crypto';
const a = process.argv.slice(2); const port = Number(a[a.indexOf('--port') + 1]); const origins = a.flatMap((x, i) => (x === '--origin' ? [a[i + 1]] : [])); const token = randomBytes(24).toString('base64url');
const frame = (t) => { const b = Buffer.from(t); return Buffer.concat([Buffer.from([0x81, b.length < 126 ? b.length : 126, ...(b.length < 126 ? [] : [b.length >> 8, b.length & 255])]), b]); };
const s = http.createServer((q, r) => { r.writeHead(404); r.end(); });
s.on('upgrade', (req, sock) => { const u = new URL(req.url, 'http://x'); if (u.searchParams.get('token') !== token || !origins.includes(req.headers.origin)) { sock.write('HTTP/1.1 403 Forbidden\\r\\n\\r\\n'); sock.destroy(); return; }
  const k = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + k + '\\r\\n\\r\\n'); sock.on('error', () => {}); sock.on('data', () => {});
  const t = setInterval(() => { try { sock.write(frame(JSON.stringify({ kind: 'timing', tempo: 124, beat: 9, phase: 1.5, quantum: 4, peers: 1, enabled: true }))); } catch { clearInterval(t); } }, 50); sock.on('close', () => clearInterval(t)); });
s.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ kind: 'ready', port, token, origins })));
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
`);
const server = spawn(process.execPath, ['server.mjs'], { cwd: L, env: { ...process.env, SC_LOCAL_PORT: String(LPORT), SC_LINK_ORIGINS: 'https://bearcubz.test' }, stdio: 'ignore' });
const probe = (lport) => `<!doctype html><meta charset=utf-8><title>probe</title><script>
window.result = (async () => { const r = { secure: window.isSecureContext, origin: location.origin };
  try { const h = await fetch('http://127.0.0.1:${lport}/__link-handshake', { cache: 'no-store' }); r.status = h.status; const j = h.ok ? await h.json() : null; r.running = j && j.running;
    if (j && j.token) { r.ws = await new Promise((res) => { const w = new WebSocket('ws://127.0.0.1:' + j.port + '/link?token=' + encodeURIComponent(j.token)); const t = setTimeout(() => res('timeout'), 6000);
      w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.kind === 'timing') { clearTimeout(t); res('timing ' + m.tempo); w.close(); } }; w.onerror = () => { clearTimeout(t); res('error'); }; }); } }
  catch (e) { r.error = String(e); } return r; })();
</script>`;
const site = https.createServer({ cert: readFileSync(join(CERT, 'cert.pem')), key: readFileSync(join(CERT, 'key.pem')) }, (q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(probe(LPORT)); });
await new Promise((r) => site.listen(8443, '127.0.0.1', r));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--host-resolver-rules=MAP bearcubz.test:443 127.0.0.1:8443, MAP evil.test:443 127.0.0.1:8443'] });
try {
  for (let i = 0; i < 60; i += 1) { try { const h = await fetch(`http://127.0.0.1:${LPORT}/__link-handshake`); if (h.ok && (await h.json()).running) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage(); await page.goto('https://bearcubz.test/portal/signal-control'); const r = await page.evaluate(() => window.result);
  check('the page is a secure context on https://bearcubz.test', r.secure === true && r.origin === 'https://bearcubz.test', JSON.stringify(r));
  check('from https, the handshake to http://127.0.0.1 is allowed by the browser (no mixed-content block) and answered for the allowed origin', r.status === 200 && r.running === true, JSON.stringify(r));
  check('from https, the WebSocket to ws://127.0.0.1 opens and live timing arrives (124 BPM)', r.ws === 'timing 124', JSON.stringify(r));
  const p2 = await ctx.newPage(); await p2.goto('https://evil.test/portal/signal-control'); const r2 = await p2.evaluate(() => window.result);
  check('another https origin cannot read the credentials (refused; the browser hides the answer)', r2.status !== 200 && !r2.ws, JSON.stringify(r2));
} catch (e) { check('ran to the end', false, String(e).slice(0, 200)); }
finally { await browser.close(); site.close(); server.kill('SIGTERM'); }
console.log(`\nhttps origin to local helper: ${pass}/${pass + fail} passed`); process.exit(fail ? 1 : 0);
