// Builds the converter harness and opens it in headless Chrome. Files reach the page through a file chooser, so Chrome
// reads them from disk itself and nothing passes through the test connection. No network: every other request is refused.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';

export async function openGifHarness({ outDir }) {
  await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname,
    build: { outDir, emptyOutDir: true, minify: false, lib: { entry: join(import.meta.dirname, 'entry.ts'), formats: ['iife'], name: 'GifHarness', fileName: () => 'harness.js' } },
  });
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><input type="file" id="gif-file"><script src="/harness.js"></script>');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const files = new Map([['/', [join(outDir, 'index.html'), 'text/html']], ['/harness.js', [join(outDir, 'harness.js'), 'text/javascript']]]);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    // localhost is a secure context, which WebCodecs requires; the requests never leave the test.
    const file = url.hostname === 'localhost' ? files.get(url.pathname) : null;
    return file ? route.fulfill({ status: 200, contentType: file[1], body: readFileSync(file[0]) }) : route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto('http://localhost:8123/');
  const give = async (name, path) => { await page.setInputFiles('#gif-file', path); return page.evaluate((n) => window.gifHarness.keep(n), name); };
  return { page, errors, give, close: () => browser.close() };
}
