// Runs the read-only Link bridge for the Signal Control launcher: starts it when the launcher's server starts, restarts it (with NEW random
// credentials) if it ends, never lets two run, and stops it with the server. It opens no port of its own: the server hands the current port and
// token to the page through a same-origin handshake. Nothing here is a service or a login item.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const commandOf = (pid) => { try { return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim(); } catch { return ''; } };

/** `dir` holds the "Link helper" folder (bridge.mjs, linkhelper); `origin` is the page's own origin (http://localhost:4477). */
export function startLink({ dir, origin, extraOrigins = [], node = process.execPath, log = () => undefined }) {
  const helperDir = join(dir, 'Link helper'); const bridge = join(helperDir, 'bridge.mjs'); const helper = join(helperDir, 'linkhelper'); const pidFile = join(dir, 'link-bridge.pid');
  const state = { available: existsSync(bridge) && existsSync(helper), running: false, port: null, token: null, restarts: 0, lastError: null };
  if (!state.available) return { state, handshake: () => null, stop: () => undefined };
  let child = null; let stopped = false; let timer = null; let attempt = 0;
  // A bridge left over from a launcher that died: stop it, but only if the process really is this bridge.
  try { if (existsSync(pidFile)) { const old = Number(readFileSync(pidFile, 'utf8')); if (old > 1 && commandOf(old).includes(bridge)) { process.kill(old, 'SIGTERM'); log(`stopped a leftover Link bridge (${old})`); } rmSync(pidFile, { force: true }); } } catch { /* nothing to clean */ }
  const launch = async () => {
    if (stopped || child) return;
    let port; try { port = await freePort(); } catch (e) { state.lastError = 'no free local port'; schedule(); return; }
    const c = spawn(node, [bridge, '--helper', helper, ...[origin, ...extraOrigins].flatMap((o) => ['--origin', o]), '--port', String(port)], { stdio: ['pipe', 'pipe', 'pipe'] });
    child = c; let buf = '';
    try { writeFileSync(pidFile, String(c.pid)); } catch { /* informational */ }
    c.stdout.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0 && !state.running) { try { const m = JSON.parse(buf.slice(0, i)); if (m.kind === 'ready') { state.running = true; state.port = m.port; state.token = m.token; state.lastError = null; attempt = 0; log(`Link bridge ready on 127.0.0.1:${m.port}`); } } catch { /* not the ready line */ } } });
    c.stderr.on('data', (d) => { state.lastError = String(d).trim().split('\n').pop().slice(0, 200); });
    c.on('exit', (code) => { if (child === c) child = null; state.running = false; state.port = null; state.token = null; try { rmSync(pidFile, { force: true }); } catch { /* gone */ } if (!stopped) { state.restarts += 1; log(`Link bridge ended (${code}); restarting`); schedule(); } });
  };
  const schedule = () => { if (stopped || timer) return; const wait = Math.min(10_000, 1000 * 2 ** Math.min(attempt, 4)); attempt += 1; timer = setTimeout(() => { timer = null; void launch(); }, wait); };
  void launch();
  return {
    state,
    /** What the page needs to connect right now, or null. */
    handshake: () => (state.running ? { port: state.port, token: state.token } : null),
    stop: () => { stopped = true; if (timer) clearTimeout(timer); try { child?.stdin.end(); child?.kill('SIGTERM'); } catch { /* gone */ } try { rmSync(pidFile, { force: true }); } catch { /* gone */ } },
  };
}
