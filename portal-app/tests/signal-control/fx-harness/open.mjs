// Builds the harness against one source tree and opens it in headless Chrome. Nothing is served over the network:
// the page and the test videos are handed to Chrome by the test itself, and every other request is refused.
//   openHarness({ fxDir, outDir, videos: [absolute paths] })
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';

export async function openHarness({ fxDir, outDir, videos }) {
  await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname,
    resolve: { alias: { '@fx': fxDir } },
    build: { outDir, emptyOutDir: true, minify: false, lib: { entry: join(import.meta.dirname, 'entry.ts'), formats: ['iife'], name: 'FxHarness', fileName: () => 'harness.js' } },
  });
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><script src="/harness.js"></script>');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const files = new Map([['/', [join(outDir, 'index.html'), 'text/html']], ['/harness.js', [join(outDir, 'harness.js'), 'text/javascript']]]);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const file = url.host === 'fx.test' ? files.get(url.pathname) : null;
    return file ? route.fulfill({ status: 200, contentType: file[1], body: readFileSync(file[0]) }) : route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://fx.test/');
  // The videos are handed over through a file chooser, as the application receives them: Chrome reads them from disk
  // itself (cinematic masters are far too large to pass through the test connection), and can seek in them freely.
  await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'fx-file'; input.style.cssText = 'position:fixed;left:-999px'; document.documentElement.appendChild(input); });
  for (const path of videos) {
    await page.setInputFiles('#fx-file', path);
    await page.evaluate(async () => { const input = document.getElementById('fx-file'); await window.fxHarness.load(URL.createObjectURL(input.files[0])); });
  }
  return { page, errors, close: () => browser.close() };
}

/** Mean and largest absolute difference between two RGB grids, in 0–255 units. */
export function difference(a, b) {
  let total = 0; let worst = 0;
  for (let i = 0; i < a.length; i += 1) { const d = Math.abs(a[i] - b[i]); total += d; if (d > worst) worst = d; }
  return { mean: Math.round((total / a.length) * 100) / 100, worst: Math.round(worst * 10) / 10 };
}
