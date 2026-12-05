// A local stand-in for GitHub Pages: static files from the repository root, the portal build mounted at /portal/,
// and — like Pages — the ROOT 404.html (status 404) for every path that is not a file.
//   node tests/signal-control/pages-server.mjs <portal build dir> [port]
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const portalDir = resolve(process.argv[2] ?? '../portal');
const port = Number(process.argv[3] ?? 4280);
const root = resolve(import.meta.dirname, '..', '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.mp4': 'video/mp4', '.pdf': 'application/pdf' };

function resolveFile(urlPath) {
  const [base, rest] = urlPath.startsWith('/portal/') ? [portalDir, urlPath.slice('/portal'.length)] : [root, urlPath];
  const candidate = join(base, normalize(rest));
  if (!candidate.startsWith(base)) return null;
  if (!existsSync(candidate)) return null;
  if (statSync(candidate).isDirectory()) {
    const index = join(candidate, 'index.html');
    return existsSync(index) ? { file: index, directory: true } : null;
  }
  return { file: candidate, directory: false };
}

createServer((request, response) => {
  const url = new URL(request.url, `http://localhost:${port}`);
  const path = decodeURIComponent(url.pathname);
  const found = resolveFile(path);
  if (found?.directory && !path.endsWith('/')) {
    response.writeHead(301, { Location: `${path}/${url.search}` });
    response.end();
    return;
  }
  if (!found) {
    response.writeHead(404, { 'Content-Type': TYPES['.html'] });
    response.end(readFileSync(join(root, '404.html')));
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(found.file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(found.file).pipe(response);
}).listen(port, '127.0.0.1', () => console.log(`pages stand-in on http://localhost:${port}/portal/ (portal build: ${portalDir})`));
