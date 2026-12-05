// The REAL bridge program, started with a stand-in for the helper (/bin/cat, so no Link session is ever joined): it accepts exact origins (the launcher's own address and
// the permanent portal) and refuses everything else, prints one ready line with a random token each launch, and binds 127.0.0.1 only.
//   node tests/signal-control/link-bridge-origins.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
const HERE = dirname(fileURLToPath(import.meta.url)); const TOOLS = join(HERE, '..', '..', 'tools');
const dir = mkdtempSync(join(tmpdir(), 'sc-bridge-')); copyFileSync(join(TOOLS, 'signal-link', 'linkProtocol.mjs'), join(dir, 'linkProtocol.mjs'));
writeFileSync(join(dir, 'bridge.mjs'), readFileSync(join(TOOLS, 'link-helper', 'bridge.mjs'), 'utf8').replace("'../signal-link/linkProtocol.mjs'", "'./linkProtocol.mjs'"));
let pass = 0; let fail = 0; const check = (n, ok, d = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ` (${d})` : ''}`); };
const run = (origins, port) => new Promise((resolve) => {
  const c = spawn(process.execPath, [join(dir, 'bridge.mjs'), '--helper', '/bin/cat', ...origins.flatMap((o) => ['--origin', o]), '--port', String(port)], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; let err = ''; let done = false; const end = (r) => { if (!done) { done = true; resolve({ ...r, c }); } };
  c.stdout.on('data', (d) => { out += d; const i = out.indexOf('\n'); if (i >= 0) { try { end({ ready: JSON.parse(out.slice(0, i)) }); } catch { /* wait */ } } });
  c.stderr.on('data', (d) => { err += d; }); c.on('exit', (code) => end({ exit: code, err }));
  setTimeout(() => end({ timeout: true, err }), 5000);
});
const base = 48200 + Math.floor(Math.random() * 300);
const a = await run(['http://localhost:4477', 'https://bearcubz.com'], base);
check('the portal origin and the launcher origin are accepted, one ready line with a token', a.ready?.kind === 'ready' && a.ready.token.length >= 30 && a.ready.origins.includes('https://bearcubz.com'), JSON.stringify(a.ready?.origins));
const lan = await new Promise((r) => { const s = net.connect({ port: base, host: '127.0.0.1' }); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
check('it listens on 127.0.0.1', lan);
const a2 = await run(['http://localhost:4477', 'https://bearcubz.com'], base + 1);
check('every launch has a different random token', a.ready && a2.ready && a.ready.token !== a2.ready.token);
for (const c of [a.c, a2.c]) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
for (const [bad, why] of [['https://bearcubz.com/path', 'a path'], ['http://bearcubz.com', 'plain http on a real host'], ['https://*.bearcubz.com', 'a wildcard'], ['https://bearcubz.com:8443', 'a port on https'], ['http://192.168.1.5:4477', 'a LAN address']]) {
  const r = await run([bad], base + 2); check(`refused: ${why} (${bad})`, r.exit === 2 && /Refusing origin/.test(r.err ?? ''), `${r.exit ?? 'ran'}`); try { r.c.kill('SIGKILL'); } catch { /* gone */ }
}
console.log(`\nlink bridge origins: ${pass}/${pass + fail} passed`); process.exit(fail ? 1 : 0);
