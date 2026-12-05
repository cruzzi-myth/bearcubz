// RC3 → RC2 → RC3 in ONE Chrome profile at ONE address: going back to the installed RC2 must not lose or break what RC3 made,
// and returning to RC3 must find it intact. Nothing is edited while RC2 is open (what editing in RC2 drops is a documented limit).
//   SC_RC3=<built RC3 portal dir>  SC_RC2=<the staged stage-d-rc2/site/portal>  SC_WORK=<scratch>
//   [SC_ROLLBACK_PORT=4291]  node --env-file=<.env.integration> tests/signal-control/e1-rollback-rc2.mjs
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { identities, sleep, until } from './d0-harness.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';
import { movingSquare } from './gif-make.mjs';

const { SC_RC3: rc3, SC_RC2: rc2, SC_WORK: work } = process.env;
const port = Number(process.env.SC_ROLLBACK_PORT ?? 4291);
if (!rc3 || !rc2 || !work) throw new Error('Set SC_RC3, SC_RC2 and SC_WORK.');
const BASE = `http://localhost:${port}/portal`;
const here = import.meta.dirname;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
async function serve(dir) {
  const child = spawn('node', [join(here, 'pages-server.mjs'), dir, String(port)], { stdio: 'ignore' });
  if (!(await until(async () => (await fetch(`${BASE}/signal-control`, { redirect: 'manual' }).catch(() => null))?.status > 0, 15_000, 200))) { child.kill(); throw new Error('the server did not start'); }
  return { stop: async () => { child.kill(); await sleep(600); } };
}
const { ids, cleanup } = await identities(work);
const profile = join(work, `rc3-rollback-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
async function visit(label, dir, steps) {
  const server = await serve(dir);
  const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1440, height: 900 } });
  try {
    await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
    await answerConfirms(context);
    await scopedStorage(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}/signal-control/library`);
    await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
    await page.addStyleTag({ content: '*, *::before, *::after { content-visibility: visible !important; contain-intrinsic-size: auto !important; }' });
    await sleep(1500);
    try { await steps({ page, context }); } catch (error) { console.log(`${label} stopped: ${error.message.split('\n').slice(0, 3).join(' / ')}`); throw error; }
    check(`${label}: no page errors`, errors.filter((m) => !/ResizeObserver/.test(m)).length === 0, errors.slice(0, 2).join(' | '));
  } finally { await context.close().catch(() => undefined); await server.stop(); }
}
const nav = (page, name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
const playing = (page) => page.evaluate(async () => { const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && x.videoWidth > 0); if (!v) return null; const t = v.currentTime; await new Promise((r) => setTimeout(r, 700)); return { w: v.videoWidth, moved: v.isConnected ? v.currentTime - t : -1 }; });
let presetId = '';
try {
  await visit('1 RC3 makes the library', rc3, async ({ page }) => {
    await page.getByTestId('ual-toggle').click();
    await page.getByTestId('ual-input').setInputFiles({ name: 'back_ring.gif', mimeType: 'image/gif', buffer: Buffer.from(movingSquare(96, 72, 12, { delaysCs: [8], transparent: true })) });
    await page.getByTestId('ual-start').click();
    await until(async () => /finished/.test(await page.getByTestId('ual-summary').innerText()), 30_000, 200);
    await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Back ring' }).getByRole('button', { name: /^Open / }).click();
    await page.getByTestId('ual-use-cinematic').click();
    await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('Preset'), 60_000, 400);
    await page.getByTestId('ual-use-background').click();
    await until(async () => (await page.getByTestId('ual-usage').innerText()).includes('(background)'), 15_000, 200);
    presetId = (await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')))).filter((id) => Number(id) > 16).at(-1);
    check('RC3 made a shared-media cinematic and a background overlay from one imported file', Boolean(presetId));
  });

  await visit('2 RC2 (the installed build) opens the same browser data', rc2, async ({ page }) => {
    const rows = await page.locator('[data-testid="library-list"] > li').count();
    check('RC2 still lists the cinematic RC3 made', (await page.getByTestId(`library-${presetId}`).count()) === 1, `${rows} presets`);
    await sleep(2500);
    const status = ((await page.getByTestId(`library-status-${presetId}`).innerText().catch(() => '')) ?? '').replace(/\n/g, ' ');
    check('and says it is ready: RC2 reads the shared stored file by its name', /ready/i.test(status), status);
    await nav(page, 'Performance');
    await page.getByTestId(`card-${presetId}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); });
    await sleep(5500);
    const m = await playing(page);
    check('RC2 plays it', m && m.moved > 0.2, JSON.stringify(m));
  });

  await visit('3 RC3 again', rc3, async ({ page }) => {
    await page.getByTestId('ual-grid').waitFor({ timeout: 20_000 }).catch(async () => { await page.getByTestId('ual-toggle').click(); await page.getByTestId('ual-grid').waitFor(); });
    check('the asset is still in the universal library with both uses', (await page.getByTestId('ual-grid').innerText()).includes('Back ring'));
    await page.locator('[data-testid^="ual-ua-"]', { hasText: 'Back ring' }).getByRole('button', { name: /^Open / }).click();
    const usage = await page.getByTestId('ual-usage').innerText();
    check('its uses are intact: the preset and the background overlay', /Preset 0\d\d/.test(usage) && /\(background\)/.test(usage), usage);
    await nav(page, 'Performance');
    await page.getByTestId(`card-${presetId}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); });
    await sleep(5500);
    const m = await playing(page);
    check('the cinematic plays again in RC3', m && m.moved > 0.2, JSON.stringify(m));
    const z = await page.evaluate(() => [...document.querySelectorAll('[data-overlay]')].map((e) => e.style.zIndex));
    check('the background overlay is still behind the cinematic (z-index 0)', z.includes('0'), JSON.stringify(z));
  });
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nRC3 → RC2 → RC3: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
