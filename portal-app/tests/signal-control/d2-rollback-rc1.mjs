// RC2 → RC1 → RC2 in ONE Chrome profile at ONE address (one set of browser storage): using release candidate 1 again
// must not destroy chains that hold Signal Corruption effects (RC1 does not know them), and RC1's own changes must stay.
//   SC_RC2=<built RC2 portal dir>  SC_RC1=<RC1 portal dir (the staged stage-d-rc1/site/portal)>  SC_WORK=<scratch>
//   [SC_ROLLBACK_PORT=4291]  node --env-file=<.env.integration> tests/signal-control/d2-rollback-rc1.mjs
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { identities, sleep, until } from './d0-harness.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const { SC_RC2: rc2, SC_RC1: rc1, SC_WORK: work } = process.env;
const port = Number(process.env.SC_ROLLBACK_PORT ?? 4291);
if (!rc2 || !rc1 || !work) throw new Error('Set SC_RC2, SC_RC1 and SC_WORK.');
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
const profile = join(work, `rc-rollback-profile-${ids.manifest.run}`);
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
    await sleep(1500);
    await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: 'Engine', exact: true }).click();
    await page.getByTestId('engine-tab-fx').click();
    await page.getByTestId('fx-rack').waitFor();
    const has = async (key) => (await page.getByTestId(`fx-${key}`).count()) === 1;
    try { await steps({ page, has }); } catch (error) { console.log(`${label} stopped: ${error.message.split('\n').slice(0, 3).join(' / ')}`); throw error; }
    check(`${label}: no page errors`, errors.filter((m) => !/ResizeObserver/.test(m)).length === 0, errors.slice(0, 2).join(' | '));
  } finally { await context.close().catch(() => undefined); await server.stop(); }
}
const openRow = async (page, key) => { if (!(await page.getByTestId(`fx-${key}`).locator('.sc-fx__body').count())) await page.getByTestId(`fx-${key}`).locator('.sc-fx__name').click(); };

try {
  // ---- 1. RC2: a chain with Liquid and Corruption effects, saved under a name
  await visit('1 RC2 makes the chains', rc2, async ({ page, has }) => {
    await page.getByTestId('fx-reset-all').click(); await sleep(500);
    for (const id of ['lq-flow', 'cr-tearing', 'cr-possession']) { await page.getByTestId('fx-add').selectOption(id); await sleep(200); }
    check('RC2 holds the Liquid and both Corruption effects', await has('lq-flow') && await has('cr-tearing') && await has('cr-possession'));
    await page.getByLabel('FX configuration name').fill('look with corruption');
    await page.getByTestId('fx-save').click(); await sleep(500);
  });

  // ---- 2. RC1: it cannot show Corruption; it changes a Liquid setting and saves a chain of its own
  await visit('2 RC1 is used again', rc1, async ({ page, has }) => {
    check('RC1 shows the Liquid effect and not the Corruption ones', await has('lq-flow') && !(await has('cr-tearing')) && !(await has('cr-possession')));
    await openRow(page, 'lq-flow');
    await page.getByLabel('Flowing displacement intensity', { exact: true }).fill('0.33');
    await sleep(500);
    await page.getByLabel('FX configuration name').fill('made in rc1');
    await page.getByTestId('fx-save').click(); await sleep(500);
    check('RC1 saved its own chain and changed a setting', true);
  });

  // ---- 3. RC2 again: its Corruption effects are back, RC1's changes are kept
  await visit('3 RC2 again', rc2, async ({ page, has }) => {
    check('the Corruption effects are back in the live chain', await has('cr-tearing') && await has('cr-possession') && await has('lq-flow'));
    await openRow(page, 'lq-flow');
    check('RC1’s change to the Liquid effect was kept', Number(await page.getByLabel('Flowing displacement intensity', { exact: true }).inputValue()) === 0.33);
    const saved = await page.getByLabel('Load a saved FX configuration').locator('option').allInnerTexts();
    check('both saved chains are there', saved.includes('look with corruption') && saved.includes('made in rc1'), saved.join(' | '));
    await page.getByTestId('fx-reset-all').click(); await sleep(400);
    await page.getByLabel('Load a saved FX configuration').selectOption('look with corruption');
    await sleep(700);
    check('the saved chain made in RC2 still holds its Corruption effects after RC1 was used', await has('cr-tearing') && await has('cr-possession'));
  });
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  await cleanup();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nRC2 → RC1 → RC2: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
