// Serves this folder's frozen copy of Signal Control to this Mac only, the way the live site serves it (a deep link
// is answered by the site's 404.html, which hands it to the app).
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { startLink } from './linksupervisor.mjs';

const HERE = import.meta.dirname;
const ROOT = join(HERE, 'site');
const PORT = Number(process.env.SC_LOCAL_PORT ?? 4477);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };

// The read-only Ableton Link helper, when it is installed in the folder "Link helper": started with this server, stopped with it.
// Websites allowed to ask this launcher for the Link credentials: this launcher's own address and the permanent Signal Portal. Exact origins only (no wildcards).
const PRODUCTION_ORIGINS = (process.env.SC_LINK_ORIGINS ?? 'https://bearcubz.com').split(',').map((o) => o.trim()).filter(Boolean);
const link = startLink({ dir: HERE, origin: `http://localhost:${PORT}`, extraOrigins: PRODUCTION_ORIGINS, log: (m) => console.log(m) });
const stopLink = () => { link.stop(); setTimeout(() => process.exit(0), 200).unref(); };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stopLink);

const server = createServer((request, response) => {
  // Only requests addressed to this Mac by name: another website cannot reach in by pointing its own name here.
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host ?? '')) { response.writeHead(403); response.end(); return; }
  let path;
  try { path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); } catch { response.writeHead(400); response.end(); return; }
  if (path === '/__signal-control-local') { response.writeHead(200, { 'Content-Type': 'text/plain' }); response.end('signal-control-local'); return; }
  if (path === '/__link-handshake') {
    // The page asks for the CURRENT port and token of the Link bridge. Only an allowed website may read the answer, and the browser enforces that:
    // no CORS permission is given to any other origin, and the Host check above stops DNS rebinding. A foreign Origin is refused outright.
    const site = request.headers['sec-fetch-site']; const origin = request.headers.origin;
    const own = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
    const allowed = origin === undefined ? (site === undefined || site === 'same-origin') : own.includes(origin) || PRODUCTION_ORIGINS.includes(origin);
    if (!allowed || (request.method !== 'GET' && request.method !== 'OPTIONS')) { response.writeHead(403); response.end(); return; }
    const cors = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '60' } : {};
    if (request.method === 'OPTIONS') { response.writeHead(204, cors); response.end(); return; }
    const h = link.handshake();
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors });
    response.end(JSON.stringify({ installed: link.state.available, running: link.state.running, restarts: link.state.restarts, error: link.state.lastError, ...(h ?? {}) }));
    return;
  }
  let file = join(ROOT, normalize(path));
  if (file !== ROOT && !file.startsWith(ROOT + sep)) { response.writeHead(403); response.end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (!path.endsWith('/')) { response.writeHead(301, { Location: `${path}/` }); response.end(); return; }
    file = join(file, 'index.html');
  }
  if (!existsSync(file)) {
    response.writeHead(404, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
    response.end(readFileSync(join(ROOT, '404.html')));
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(response);
});
server.listen(PORT, '127.0.0.1', () => console.log(`Signal Control is at http://localhost:${PORT}/portal/signal-control`));
