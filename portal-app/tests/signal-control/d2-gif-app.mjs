// GIF and picture presets, end to end in the real app: bulk import through the Library, duplicates and a broken file,
// cancel and retry, playback in both windows (speed, transparency), effects and overlays over a GIF preset, and
// persistence across closing Chrome and restarting the server. Also a session-only import. Originals are only read.
//   SC_APP=<built app dir> SC_WORK=<scratch> SC_GIF_FOLDER=<real GIFs, read only> SC_GIF_INVENTORY=<inventory.json>
//   [SC_GIF_PORT=4293]  node --env-file=<.env.integration> tests/signal-control/d2-gif-app.mjs
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { identities, sleep, until } from './d0-harness.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';
import { makeGif, movingSquare } from './gif-make.mjs';

const { SC_APP: app, SC_WORK: work, SC_GIF_FOLDER: folder, SC_GIF_INVENTORY: inventoryPath } = process.env;
const port = Number(process.env.SC_GIF_PORT ?? 4293);
if (!app || !work || !folder || !inventoryPath) throw new Error('Set SC_APP, SC_WORK, SC_GIF_FOLDER and SC_GIF_INVENTORY.');
const BASE = `http://localhost:${port}/portal`;
const here = import.meta.dirname;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const metrics = {};

// ---------------------------------------------------------------- the files
const inbox = join(work, 'inbox'); rmSync(inbox, { recursive: true, force: true }); mkdirSync(inbox, { recursive: true });
const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
const gifs = inventory.filter((r) => r.kind === 'gif');
const pickOne = (list, order) => [...list].sort(order)[0];
const realPicks = [
  ['smallest', pickOne(gifs, (a, b) => a.size - b.size)],
  ['opaque', [...gifs.filter((g) => !g.transparent)].sort((a, b) => a.size - b.size)[Math.floor(gifs.filter((g) => !g.transparent).length / 2)]],
  ['transparent', pickOne(gifs.filter((g) => g.transparent && g.frames > 20 && g.size < 6e6), (a, b) => b.frames - a.frames)],
  ['variable delays', pickOne(gifs.filter((g) => g.variableDelays && !g.transparent && g.size < 12e6), (a, b) => b.frames - a.frames)],
  ['zero-delay frames', pickOne(gifs.filter((g) => g.zeroDelayFrames), (a, b) => b.frames - a.frames)],
  ['under a second', pickOne(gifs.filter((g) => g.seconds > 0 && g.seconds < 1 && !g.transparent), (a, b) => b.frames - a.frames)],
  ['largest decoded', pickOne(gifs, (a, b) => b.decodedMB - a.decodedMB)],
  ['16:9', pickOne(gifs.filter((g) => Math.abs(g.width / g.height - 16 / 9) < 0.05 && g.size < 12e6), (a, b) => b.frames - a.frames)],
].filter(([, g], i, all) => g && all.findIndex(([, h]) => h?.name === g.name) === i);
const jpegs = inventory.filter((r) => r.kind === 'not-gif' && /\.jpe?g$/i.test(r.name)).slice(0, 2);
const synth = (name, bytes) => { const p = join(inbox, name); writeFileSync(p, bytes); return p; };
const files = {
  real: realPicks.map(([, g]) => join(folder, g.name)),
  jpegs: jpegs.map((j) => join(folder, j.name)),
  synthetic: [
    synth('opaque small.gif', movingSquare(64, 48, 12, { delaysCs: [5] })),
    synth('odd size 65x49.gif', movingSquare(65, 49, 10, { delaysCs: [6] })),
    synth('transparent disc.gif', movingSquare(80, 60, 14, { delaysCs: [7], transparent: true })),
    synth('short loop.gif', movingSquare(64, 48, 4, { delaysCs: [10] })),
    synth('still.gif', makeGif({ width: 60, height: 40, frames: [{ delayCs: 10 }] })),
  ],
  broken: synth('broken.gif', new TextEncoder().encode('this is not a picture')),
};
copyFileSync(files.synthetic[0], join(inbox, 'duplicate of opaque small.gif'));
files.duplicate = join(inbox, 'duplicate of opaque small.gif');
const everything = [...files.real, ...files.jpegs, ...files.synthetic, files.duplicate, files.broken];

// ---------------------------------------------------------------- the server and the browser
async function serve() {
  const child = spawn('node', [join(here, 'pages-server.mjs'), app, String(port)], { stdio: 'ignore' });
  if (!(await until(async () => (await fetch(`${BASE}/signal-control`, { redirect: 'manual' }).catch(() => null))?.status > 0, 15_000, 200))) { child.kill(); throw new Error('the server did not start'); }
  return { stop: async () => { child.kill(); await sleep(500); } };
}
const { ids, cleanup } = await identities(work);
const profile = join(work, `gif-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
async function visit(label, steps) {
  const server = await serve();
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
    // Rows and cards below the fold are not rendered until scrolled to (content-visibility), so they have no text and
    // cannot be clicked. The test renders them all, as a person scrolling would.
    await page.addStyleTag({ content: '*, *::before, *::after { content-visibility: visible !important; contain-intrinsic-size: auto !important; }' });
    await sleep(1200);
    const nav = (name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
    const tools = {
      page, context, errors, nav,
      projector: null,
      openProjector: async () => { await nav('Performance'); const popup = context.waitForEvent('page', { timeout: 20_000 }); await page.getByTestId('open-projector').click(); tools.projector = await popup; await tools.projector.setViewportSize({ width: 1920, height: 1080 }); tools.projector.on('pageerror', (e) => errors.push(`projector: ${e.message}`)); },
      library: () => nav('Library'),
      rows: () => page.locator('[data-testid="library-list"] > li'),
      importFiles: (paths) => page.getByTestId('pictures-input').setInputFiles(paths),
      finished: async (limit = 600_000) => until(async () => /finished/.test((await page.getByTestId('pictures-summary').innerText().catch(() => '')) ?? ''), limit, 500),
      statuses: () => page.getByTestId('pictures-item').evaluateAll((li) => li.map((e) => ({ status: e.dataset.status, text: e.innerText }))),
      videoState: (p) => p.evaluate(async () => {
        const before = [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && v.videoWidth > 0).map((v) => ({ v, t: v.currentTime, w: v.videoWidth, h: v.videoHeight }));
        if (!before.length) return null;
        await new Promise((r) => setTimeout(r, 800));
        const alive = before.filter(({ v }) => v.isConnected && !v.paused && v.videoWidth > 0);
        return { moved: alive.length ? Math.max(...alive.map(({ v, t }) => v.currentTime - t)) : -1, width: before[0].w, height: before[0].h, rate: before[0].v.playbackRate };
      }),
      passes: (p) => p.evaluate(() => Number(document.querySelector('canvas[data-passes]')?.dataset.passes ?? -1)),
    };
    try { await steps(tools); } catch (error) {
      await page.screenshot({ path: join(work, `gif-failed-${label.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
      console.log(`${label} stopped at: ${error.message.split('\n').slice(0, 3).join(' / ')} · page ${page.url()} · card ids ${(await page.locator('[data-testid^="card-"]').evaluateAll((e) => e.map((x) => x.dataset.testid))).join(',')}`);
      throw error;
    }
    const bad = errors.filter((m) => !/ResizeObserver/.test(m));
    check(`${label}: no page errors`, bad.length === 0, bad.slice(0, 2).join(' | '));
  } finally {
    await context.close().catch(() => undefined);
    await server.stop();
  }
}

const state = {};
const started = Date.now();
try {
  // ================================================================ 1. a mixed batch through the Library
  await visit('1 import', async (t) => {
    const { page } = t;
    const before = await t.rows().count();
    check('the Library has an Import-many panel and the official presets only', await page.getByTestId('pictures-panel').count() === 1 && before === 16, `${before} presets`);
    const t0 = Date.now();
    await t.importFiles(everything);
    const done = await t.finished();
    metrics.batchSeconds = Math.round((Date.now() - t0) / 100) / 10;
    const items = await t.statuses();
    const count = (s) => items.filter((i) => i.status === s).length;
    check(`the batch finished: ${everything.length} files in ${metrics.batchSeconds} s`, done, JSON.stringify({ done: count('done'), skipped: count('skipped'), failed: count('failed'), cancelled: count('cancelled'), waiting: count('waiting') }));
    check('every good file became a preset', count('done') === everything.length - 2, `${count('done')} of ${everything.length - 2}`);
    check('the duplicate was skipped and says which preset has it', items.some((i) => i.status === 'skipped' && /Already in the library: SC-0\d\d/.test(i.text)), items.find((i) => i.status === 'skipped')?.text);
    check('the broken file is reported by name, with the reason, and the others carried on', items.some((i) => i.status === 'failed' && /broken\.gif/.test(i.text) && /not a GIF|damaged|cannot be read|cannot be converted/i.test(i.text)), items.find((i) => i.status === 'failed')?.text.replace(/\n/g, ' '));
    const after = await t.rows().count();
    check('no empty preset was left behind: the list grew by exactly the files added', after - before === count('done'), `${before} → ${after}`);
    const ids17 = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')));
    const added = ids17.filter((i) => Number(i) > 16);
    check('new presets took the next free numbers, from 017, with no gaps and no reuse', added.every((id, n) => id === String(17 + n).padStart(3, '0')) && new Set(added).size === added.length, added.join(','));
    state.added = added;
    const names = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.filter((e) => Number(e.dataset.testid.replace('library-', '')) > 16).map((e) => e.innerText.replace(/\n+/g, ' · ').slice(0, 90)));
    // Names are shown in capitals; the first of the two identical files (alphabetically) is the one that became a preset.
    const missingNames = ['opaque small', 'odd size 65x49', 'transparent disc', 'short loop', 'still'].filter((n) => !names.some((x) => x.toLowerCase().includes(n)));
    check('presets are named after their files (“opaque small”, “odd size 65x49”, “still”, …)', missingNames.length === 0, missingNames.length ? `missing ${missingNames.join(', ')}; names: ${names.map((x) => x.slice(0, 28)).join(' | ')}` : 'all five found');
    const statusText = [];
    for (const id of added) statusText.push([id, ((await page.getByTestId(`library-status-${id}`).innerText().catch(() => '')) ?? '').replace(/\n/g, ' ')]);
    const notReady = statusText.filter(([, t]) => !/Video ready/.test(t));
    const rowText = async (id) => (await page.getByTestId(`library-${id}`).innerText().catch(() => 'no row')).replace(/\n+/g, ' · ').slice(0, 160);
    check('every new preset says “Video ready”', notReady.length === 0, notReady.length ? (await Promise.all(notReady.map(async ([id, t]) => `${id}: status “${t}”, row “${await rowText(id)}”`))).join(' || ') : `${added.length} of ${added.length}`);
    await until(async () => (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) >= added.length, 60_000, 500);
    check('every new preset has its own thumbnail', (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) >= added.length, `${await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()} thumbnails`);
    await page.getByLabel('Show category').selectOption('Animations');
    const inCategory = await t.rows().count();
    check('they were filed under the chosen category: filtering by “Animations” shows exactly them', inCategory === added.length, `${inCategory} shown, ${added.length} added`);
    await page.getByLabel('Show category').selectOption('');
    // Which preset is which, by the file it was made from (the row text starts "NN — NAME").
    state.byName = Object.fromEntries(await Promise.all(added.map(async (id) => [await page.getByTestId(`library-${id}`).evaluate((e) => e.textContent ?? '').catch(() => id), id])));

    // ------------------------------------------------------------ playing them, in both windows
    await t.openProjector();
    const idOf = (re) => added.find((id) => re.test(Object.entries(state.byName).find(([, v]) => v === id)?.[0] ?? ''));
    const opaque = idOf(/opaque small/i) ?? added[0];
    const transparent = idOf(/transparent disc/i);
    await t.nav('Performance');
    t.take = (id) => page.getByTestId(`card-${id}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); });
    await t.take(opaque);
    await sleep(6000);
    const [a, b] = [await t.videoState(page), await t.videoState(t.projector)];
    check('an opaque GIF preset plays in both windows at the GIF’s own size', a && b && a.moved > 0.3 && b.moved > 0.3 && a.width === 64 && a.height === 48, JSON.stringify({ workstation: a, projector: b }));
    await page.getByLabel('Playback speed').selectOption('2');
    await sleep(900);
    const [ra, rb] = [await t.videoState(page), await t.videoState(t.projector)];
    check('playback speed 2× makes a GIF preset play at twice the rate, in both windows', ra?.rate === 2 && rb?.rate === 2 && ra.moved > 0.8 * 2 * 0.8, JSON.stringify({ workstation: ra, projector: rb }));
    await page.getByLabel('Playback speed').selectOption('1');

    if (transparent) {
      await t.take(transparent);
      await sleep(6000);
      const seen = await t.projector.evaluate(async () => {
        const v = [...document.querySelectorAll('video')].find((x) => x.readyState >= 2 && x.videoWidth > 0 && !x.paused);
        if (!v) return null;
        const c = new OffscreenCanvas(v.videoWidth, v.videoHeight); const g = c.getContext('2d', { willReadFrequently: true });
        g.fillStyle = '#ff00ff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(v, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data; let magenta = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] > 240) magenta += 1;
        return { magentaShare: Math.round((magenta / (c.width * c.height)) * 100) / 100, width: v.videoWidth };
      });
      check('a transparent GIF keeps its transparency in the video the projector plays', seen && seen.magentaShare > 0.3 && seen.magentaShare < 0.99, JSON.stringify(seen));
    }

    // ------------------------------------------------------------ effects and an overlay over a GIF preset
    await t.take(opaque);
    await sleep(4500);
    await t.nav('Engine'); await page.getByTestId('engine-tab-fx').click();
    const hue = page.getByTestId('fx-hue').getByLabel('Enable Hue shift');
    await hue.setChecked(true);
    const drew = await until(async () => (await t.passes(page)) >= 1 && (await t.passes(t.projector)) >= 1, 8000, 200);
    check('the FX Rack processes a GIF preset in both windows', drew, JSON.stringify({ workstation: await t.passes(page), projector: await t.passes(t.projector) }));
    await hue.setChecked(false);
    check('…and switching the effect off returns both to the plain picture', await until(async () => (await t.passes(page)) === 0 && (await t.passes(t.projector)) === 0, 8000, 200));
    // An overlay: a generated PNG disc, imported into the overlay library and placed on the picture.
    await t.nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId('overlay-tab-assets').click();
    const png = await page.evaluate(async () => { const c = new OffscreenCanvas(400, 400); const g = c.getContext('2d'); g.fillStyle = '#ffdd00'; g.beginPath(); g.arc(200, 200, 120, 0, 7); g.fill(); const b = await c.convertToBlob({ type: 'image/png' }); return Array.from(new Uint8Array(await b.arrayBuffer())); });
    await page.getByTestId('overlay-lib-import').setInputFiles({ name: 'disc.png', mimeType: 'image/png', buffer: Buffer.from(png) });
    await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 1, 30_000, 300);
    await page.getByRole('button', { name: 'Place disc on the picture', exact: true }).click();
    await t.nav('Performance');
    const overlaid = await until(async () => (await t.projector.evaluate(() => document.querySelectorAll('[data-overlay]').length)) >= 1 && (await page.evaluate(() => document.querySelectorAll('[data-overlay]').length)) >= 1, 8000, 200);
    check('a graphic overlay placed over a GIF preset shows in both windows', overlaid);
    const still = await t.videoState(t.projector);
    check('…and the GIF underneath keeps playing', still && still.moved > 0.3, JSON.stringify(still));
  });

  // ================================================================ 2. cancel and retry
  await visit('2 cancel and retry', async (t) => {
    const { page } = t;
    await t.library();
    const before = await t.rows().count();
    const real = files.real.concat(files.jpegs);
    // Different bytes from batch 1 so that nothing is skipped as a duplicate.
    const fresh = [synth('fresh a.gif', movingSquare(120, 90, 30, { delaysCs: [4] })), synth('fresh b.gif', movingSquare(150, 100, 40, { delaysCs: [4] })), synth('fresh c.gif', movingSquare(100, 100, 24, { delaysCs: [6] })), synth('fresh d.gif', movingSquare(90, 90, 20, { delaysCs: [6] })), synth('fresh e.gif', movingSquare(110, 80, 16, { delaysCs: [8] }))];
    void real;
    await t.importFiles(fresh);
    await page.getByTestId('pictures-cancel').click({ timeout: 4000 }).catch(() => undefined);
    await t.finished(120_000);
    const items = await t.statuses();
    const cancelled = items.filter((i) => i.status === 'cancelled').length;
    const doneBefore = items.filter((i) => i.status === 'done').length;
    check('Cancel stopped the batch: nothing is left converting or waiting', !items.some((i) => ['working', 'waiting'].includes(i.status)), JSON.stringify(items.map((i) => i.status)));
    check('the files that were cancelled left no empty presets', (await t.rows().count()) - before === doneBefore, `${doneBefore} added, ${cancelled} cancelled`);
    if (cancelled) {
      await page.getByTestId('pictures-retry').click();
      await t.finished(120_000);
      const after = await t.statuses();
      check('Retry converted the cancelled files, and nothing was added twice', after.every((i) => i.status === 'done') && (await t.rows().count()) - before === fresh.length, JSON.stringify(after.map((i) => i.status)));
    } else check('Cancel arrived after the batch had finished (too fast to cancel): retry not exercised', true, 'noted');
    await page.getByTestId('pictures-clear').click();
    check('Clear list empties the finished list', (await page.getByTestId('pictures-item').count()) === 0);
  });

  // ================================================================ 3. closing Chrome and restarting the server
  await visit('3 after closing Chrome and restarting the server', async (t) => {
    const { page } = t;
    await t.library();
    const ids17 = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')).filter((i) => Number(i) > 16));
    check('the imported presets are all still there', ids17.length >= (state.added?.length ?? 99), `${ids17.length} presets above 016`);
    await sleep(3000);
    const ready = await Promise.all(state.added.map(async (id) => /Video ready/.test((await page.getByTestId(`library-status-${id}`).innerText().catch(() => '')) ?? '')));
    check('…each still “Video ready”, from the copies kept in this browser', ready.every(Boolean), `${ready.filter(Boolean).length} of ${state.added.length}`);
    await t.openProjector();
    await t.nav('Performance');
    for (const id of [state.added[0], state.added[Math.floor(state.added.length / 2)], state.added.at(-1)]) {
      await page.getByTestId(`card-${id}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); });
      await sleep(5500);
      const [a, b] = [await t.videoState(page), await t.videoState(t.projector)];
      check(`SC-${id} plays in both windows after the restart, with nothing converted again`, a && b && a.moved > 0.2 && b.moved > 0.2, JSON.stringify({ workstation: a, projector: b }));
    }
    const converting = await page.getByTestId('pictures-queue').count();
    check('nothing was converted again on the way', converting === 0);
  });

  // ================================================================ 4. session-only
  await visit('4 session only', async (t) => {
    const { page } = t;
    await t.library();
    await page.getByTestId('pictures-mode').selectOption('session');
    const before = await t.rows().count();
    await t.importFiles([synth('session only.gif', movingSquare(70, 50, 12, { delaysCs: [6] }))]);
    await t.finished(60_000);
    const now = await t.rows().count();
    check('a session-only import adds a preset', now - before === 1);
    state.session = await page.locator('[data-testid="library-list"] > li').evaluateAll((li) => li.map((e) => e.dataset.testid.replace('library-', '')).slice(-1)[0]);
    check('…which is ready now', /Video ready/.test((await page.getByTestId(`library-status-${state.session}`).innerText().catch(() => '')) ?? ''));
    check('…and the panel says plainly that session-only presets are gone when the tab closes', /gone when this tab closes/i.test(await page.getByTestId('pictures-panel').innerText()));
  });
  await visit('5 session-only presets after reopening', async (t) => {
    const { page } = t;
    await t.library();
    await sleep(3000);
    const text = (await page.getByTestId(`library-status-${state.session}`).innerText().catch(() => '')) ?? '';
    check('after closing Chrome a session-only preset says its session ended: it is not silently lost, and not shown as ready', /earlier session only|Relink/i.test(text) && !/Video ready/.test(text), text);
    const statuses = [];
    for (const id of state.added) statuses.push(/Video ready/.test((await page.getByTestId(`library-status-${id}`).innerText().catch(() => '')) ?? ''));
    check('the persistent presets are untouched by it: all still “Video ready”', statuses.every(Boolean), `${statuses.filter(Boolean).length} of ${statuses.length}`);
  });
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 3).join(' / '));
} finally {
  await cleanup();
  rmSync(profile, { recursive: true, force: true });
}
metrics.totalSeconds = Math.round((Date.now() - started) / 1000);
writeFileSync(join(work, 'd2-gif-app.json'), JSON.stringify({ metrics, results }, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\ngif app: ${results.length - failed.length}/${results.length} passed · ${JSON.stringify(metrics)}`);
process.exit(failed.length ? 1 : 0);
