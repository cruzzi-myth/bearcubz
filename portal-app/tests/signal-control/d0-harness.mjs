// Shared set-up for the Stage D.0 diagnostics: a fresh headless Chrome profile with the three show masters, the
// workstation and (optionally) the projector. It changes nothing in the application.
//   SC_SHOW_FOLDER, SC_LIBRARY, SC_WORK, SC_OVERLAY_FIXTURES, SC_BASE
import { mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (fn, timeout = 20_000, step = 200) => { const end = Date.now() + timeout; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
export const env = () => {
  const { SC_SHOW_FOLDER: folder, SC_LIBRARY: library, SC_WORK: work, SC_OVERLAY_FIXTURES: art } = process.env;
  if (!folder || !library || !work || !art) throw new Error('Set SC_SHOW_FOLDER, SC_LIBRARY, SC_WORK and SC_OVERLAY_FIXTURES.');
  mkdirSync(work, { recursive: true });
  return { folder, library, work, art };
};

export async function identities(work) {
  const manifestPath = join(work, 'd0-manifest.json');
  const ids = await createIdentities(manifestPath);
  return { ids, cleanup: async () => { const problems = await destroy(ids.manifest, manifestPath); console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed'); } };
}

/** The three show masters, by official preset number. */
export const MASTERS = { '001': 'LIQUID_MOTION/1129.mov', '002': 'SUBMERGED/SUBMERGED.mov', '016': 'NEO TOKYO/neotokyo.mov' };

/**
 * One browser. `initScripts` run in every window before the app. `debugPort` also opens a DevTools port on this Mac.
 * `media` is how the videos reach the app: 'linked' (the show folder, read where it is), 'copy' (imported, a copy kept
 * in this browser) or 'session' (added for this tab only). `short` adds a short clip to preset 003 the same way
 * (not possible for 'linked': the show folder is only read).
 */
export async function openShow({ ids, name, projectorWindow = true, artwork = [], initScripts = [], debugPort = false, media = 'linked', short = null, profileDir = null, keepProfile = false }) {
  const { folder, library, work } = env();
  // `profileDir` + `keepProfile` let a test close a session and reopen the SAME scratch profile (an upgrade test). Always a scratch folder.
  const profile = profileDir ?? join(work, `d0-profile-${name}-${ids.manifest.run}`);
  const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
  if (debugPort) args.push('--remote-debugging-port=0');
  const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, args });
  const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context);
  await scopedStorage(context);
  for (const script of initScripts) await context.addInitScript(script);
  const pageErrors = [];
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(`workstation: ${e.message}`));
  const show = { context, page, projector: null, profile, pageErrors };

  const chooseFolder = async (path) => {
    await page.evaluate(() => {
      window.__drop = null;
      const zone = document.createElement('div');
      zone.id = 'sc-drop';
      zone.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:200px;z-index:2147483647';
      zone.addEventListener('dragover', (e) => e.preventDefault());
      zone.addEventListener('drop', (e) => { e.preventDefault(); const wanted = [...e.dataTransfer.items].map((i) => i.getAsFileSystemHandle()); void Promise.all(wanted).then((h) => { window.__drop = h; }); });
      document.body.appendChild(zone);
    });
    const session = await context.newCDPSession(page);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await session.send('Input.dispatchDragEvent', { type, x: 100, y: 100, data: { items: [], files: [path], dragOperationsMask: 19 } });
    await session.detach();
    if (!(await until(() => page.evaluate(() => window.__drop?.[0]?.kind === 'directory'), 8000))) throw new Error('Chrome did not hand over the folder');
    await page.evaluate(() => { document.getElementById('sc-drop').remove(); const [handle] = window.__drop; window.showDirectoryPicker = async () => handle; });
  };
  const clearNotice = async () => { const b = page.getByTestId('notice').getByRole('button', { name: 'Dismiss' }); if (await b.count()) await b.first().click().catch(() => undefined); };
  show.nav = async (label) => { await clearNotice(); await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name: label, exact: true }).click(); };
  show.studio = async (tab) => { await clearNotice(); if (!page.url().endsWith('/signal-control/engine')) await show.nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId(`overlay-tab-${tab}`).click(); };
  const rows = () => page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li');
  show.removeAll = async () => { await show.studio('stack'); for (let n = await rows().count(); n > 0; n -= 1) { await rows().first().locator('.sc-fx__head button[aria-label$=" remove"]').click(); await sleep(350); } };
  show.addGenerator = async (id) => { await show.studio('generators'); await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click(); await sleep(250); };
  show.place = async (asset) => { await show.studio('assets'); await page.getByRole('button', { name: `Place ${asset} on the picture`, exact: true }).click(); await sleep(400); };
  show.take = async (preset) => { await show.nav('Performance'); await page.getByTestId(`card-${preset}`).click(); };
  show.close = async () => { await context.close().catch(() => undefined); if (!keepProfile) rmSync(profile, { recursive: true, force: true }); };
  /** The browser-level DevTools address (needs debugPort). */
  show.devtoolsUrl = async () => {
    const file = join(profile, 'DevToolsActivePort');
    await until(async () => existsSync(file), 10_000);
    const [port, path] = readFileSync(file, 'utf8').trim().split('\n');
    return `ws://127.0.0.1:${port}${path}`;
  };

  await page.goto(`${BASE}/signal-control/library`);
  await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
  await sleep(1500);
  const ready = async (id) => /Video ready/.test((await page.getByTestId(`library-status-${id}`).textContent()) ?? '');
  if (media === 'linked') {
    await chooseFolder(folder);
    await page.getByTestId('folder-link').click();
    await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000);
    await page.getByTestId('library-import').setInputFiles(library);
    await page.getByTestId('import-apply').click();
  } else if (media === 'none') {
    // a clean library: nothing linked, copied or chosen (a restore test brings everything in itself)
  } else {
    const picks = { ...Object.fromEntries(Object.entries(MASTERS).map(([id, file]) => [id, join(folder, file)])), ...(short ? { '003': short } : {}) };
    for (const [id, file] of Object.entries(picks)) {
      const row = page.getByTestId(`library-${id}`);
      if ((await row.getAttribute('data-open')) !== 'yes') await row.getByRole('button', { name: /^Manage / }).click();
      await page.getByTestId(`${media === 'copy' ? 'import' : 'add-session'}-${id}`).setInputFiles(file);
      if (!(await until(() => ready(id), 240_000, 500))) throw new Error(`Preset ${id} did not become ready as ${media} media: ${await page.getByTestId(`library-${id}`).innerText()}`.slice(0, 500));
    }
  }
  if (media !== 'none' && !(await until(async () => { for (const id of ['001', '002', '016']) if (!(await ready(id))) return false; return true; }, 120_000))) throw new Error('The three environments did not become ready');
  if (artwork.length) {
    await show.studio('assets');
    await page.getByTestId('overlay-lib-import').setInputFiles(artwork);
    await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === artwork.length, 90_000, 300);
  }
  await show.take('001');
  show.openProjector = async () => {
    await show.nav('Performance');
    const popup = context.waitForEvent('page', { timeout: 20_000 });
    await page.getByTestId('open-projector').click();
    show.projector = await popup;
    show.projector.on('pageerror', (e) => pageErrors.push(`projector: ${e.message}`));
    await show.projector.setViewportSize({ width: 1920, height: 1080 });
  };
  if (projectorWindow) await show.openProjector();
  await sleep(6000);
  return show;
}
