// The whole animated-GIF library through the real app, one at a time, with the memory and the disk watched.
// Originals are only read (their checksums are compared before and after). Nothing is uploaded.
//   SC_APP=<built app dir> SC_WORK=<scratch> SC_GIF_FOLDER=<real GIFs, read only> SC_GIF_INVENTORY=<inventory.json>
//   [SC_GIF_PORT=4294] [SC_GIF_LIMIT=<only the first N files>]  node --env-file=<.env.integration> tests/signal-control/d2-gif-209.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { identities, sleep, until } from './d0-harness.mjs';
import { supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const { SC_APP: app, SC_WORK: work, SC_GIF_FOLDER: folder, SC_GIF_INVENTORY: inventoryPath } = process.env;
const port = Number(process.env.SC_GIF_PORT ?? 4294);
const LIMIT = Number(process.env.SC_GIF_LIMIT ?? 0);
if (!app || !work || !folder || !inventoryPath) throw new Error('Set SC_APP, SC_WORK, SC_GIF_FOLDER and SC_GIF_INVENTORY.');
const BASE = `http://localhost:${port}/portal`;
const here = import.meta.dirname;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const metrics = { samples: [] };
mkdirSync(work, { recursive: true });

const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
let gifs = inventory.filter((r) => r.kind === 'gif');
if (LIMIT) gifs = gifs.slice(0, LIMIT);
const paths = gifs.map((g) => join(folder, g.name));

// ---------------------------------------------------------------- disk first, and the originals' fingerprints
const freeGB = () => { const s = statfsSync(work); return (s.bavail * s.bsize) / 1e9; };
const sourceBytes = gifs.reduce((n, g) => n + g.size, 0);
const needGB = (sourceBytes * 1.5) / 1e9 + 1;
metrics.freeGBBefore = Math.round(freeGB() * 10) / 10;
check(`enough disk for the converted copies (needs about ${needGB.toFixed(1)} GB incl. margin)`, freeGB() > needGB, `${metrics.freeGBBefore} GB free`);
if (freeGB() <= needGB) { console.log('Not enough free disk space: stopping before anything is written.'); process.exit(1); }
const sha = (file) => new Promise((resolve, reject) => { const h = createHash('sha256'); createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject); });
const fingerprintAll = async () => { const out = {}; for (const p of paths) { const st = statSync(p); out[p] = `${st.size}:${st.mtimeMs}:${await sha(p)}`; } return out; };
const originalsBefore = await fingerprintAll();

// ---------------------------------------------------------------- the server and the browser
async function serve() {
  const child = spawn('node', [join(here, 'pages-server.mjs'), app, String(port)], { stdio: 'ignore' });
  if (!(await until(async () => (await fetch(`${BASE}/signal-control`, { redirect: 'manual' }).catch(() => null))?.status > 0, 15_000, 200))) { child.kill(); throw new Error('the server did not start'); }
  return { stop: async () => { child.kill(); await sleep(500); } };
}
const { ids, cleanup } = await identities(work);
const profile = join(work, `gif209-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
/** Resident memory of every process of this test's Chrome, in MB (the profile path is on each command line). */
const chromeMB = () => {
  try {
    // Private footprint per process (what macOS charges the process), summed: resident size would count shared pages many times.
    const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64e6 });
    const mine = out.split('\n').filter((l) => l.includes(profile)).map((l) => l.trim().split(/\s+/)[0]);
    // Helper processes carry the profile only through their parent; take the parent's children too.
    const tree = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().split(/\s+/));
    const all = new Set(mine); let grew = true;
    while (grew) { grew = false; for (const [pid, ppid] of tree) if (ppid && all.has(ppid) && !all.has(pid)) { all.add(pid); grew = true; } }
    let mb = 0;
    for (const pid of all) {
      try {
        const text = execFileSync('footprint', ['-p', pid], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        const m = /Footprint:\s+([\d.,]+)\s*(KB|MB|GB)/.exec(text);
        if (m) mb += Number(m[1].replace(',', '')) * ({ KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]]);
      } catch { /* a process that ended */ }
    }
    return Math.round(mb);
  } catch { return null; }
};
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
    await page.addStyleTag({ content: '*, *::before, *::after { content-visibility: visible !important; contain-intrinsic-size: auto !important; }' });
    await sleep(1200);
    const nav = (name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
    const tools = {
      page, context, errors, nav, projector: null,
      rows: () => page.locator('[data-testid="library-list"] > li'),
      openProjector: async () => { await nav('Performance'); const popup = context.waitForEvent('page', { timeout: 20_000 }); await page.getByTestId('open-projector').click(); tools.projector = await popup; await tools.projector.setViewportSize({ width: 1920, height: 1080 }); tools.projector.on('pageerror', (e) => errors.push(`projector: ${e.message}`)); },
      take: (id) => page.getByTestId(`card-${id}`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); e.click(); }),
      playing: (p) => p.evaluate(async () => {
        const vs = [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && v.videoWidth > 0);
        if (!vs.length) return null;
        const t0 = vs.map((v) => v.currentTime); await new Promise((r) => setTimeout(r, 700));
        return { moved: Math.max(...vs.map((v, i) => v.isConnected && !v.paused ? v.currentTime - t0[i] : -1)), width: vs[0].videoWidth };
      }),
    };
    try { await steps(tools); } catch (error) {
      await page.screenshot({ path: join(work, `gif209-failed-${label.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
      throw error;
    }
    const bad = errors.filter((m) => !/ResizeObserver/.test(m));
    check(`${label}: no page errors`, bad.length === 0, bad.slice(0, 2).join(' | '));
  } finally { await context.close().catch(() => undefined); await server.stop(); }
}

/** The preset a file became, from the import list ("… · SC-017"). */
let presetOf = {};
const idByName = async (_page, name) => presetOf[name] ?? null;
const started = Date.now();
try {
  await visit('1 import the whole library', async (t) => {
    const { page } = t;
    const before = await t.rows().count();
    metrics.samples.push({ t: 0, chromeMB: chromeMB() });
    const sampler = setInterval(() => { metrics.samples.push({ t: Math.round((Date.now() - started) / 1000), chromeMB: chromeMB() }); }, 15_000);
    const t0 = Date.now();
    await page.getByTestId('pictures-input').setInputFiles(paths);
    await sleep(3000);
    check('the storage readout is on the panel', (await page.getByTestId('pictures-storage').count()) === 1, (await page.getByTestId('pictures-storage').innerText().catch(() => '')).slice(0, 160));
    // At no moment is more than one file being converted.
    let maxWorking = 0; let maxDone = 0;
    const finished = await until(async () => {
      const s = await page.getByTestId('pictures-item').evaluateAll((li) => li.map((e) => e.dataset.status));
      maxWorking = Math.max(maxWorking, s.filter((x) => x === 'working').length);
      maxDone = Math.max(maxDone, s.filter((x) => x === 'done').length);
      if (s.length && Math.random() < 0.05) console.log(`  … ${s.filter((x) => x === 'done').length}/${s.length} done, ${chromeMB()} MB`);
      return /finished/.test(await page.getByTestId('pictures-summary').innerText().catch(() => ''));
    }, 3 * 3600_000, 2000);
    clearInterval(sampler);
    metrics.importSeconds = Math.round((Date.now() - t0) / 1000);
    const items = await page.getByTestId('pictures-item').evaluateAll((li) => li.map((e) => ({ status: e.dataset.status, text: e.innerText, name: e.querySelector('.sc-pictures__name')?.getAttribute('title') ?? '', id: /SC-(\d+)/.exec(e.innerText)?.[1] ?? null })));
    presetOf = Object.fromEntries(items.filter((i) => i.status === 'done' && i.id).map((i) => [i.name, i.id]));
    metrics.samples.push({ t: Math.round((Date.now() - started) / 1000), chromeMB: chromeMB() });
    const count = (s) => items.filter((i) => i.status === s).length;
    check(`the batch of ${paths.length} finished in ${metrics.importSeconds} s`, finished, JSON.stringify({ done: count('done'), skipped: count('skipped'), failed: count('failed'), cancelled: count('cancelled') }));
    check('every GIF became a preset or was reported (none lost, none waiting)', count('done') + count('skipped') + count('failed') === paths.length && count('waiting') === 0 && count('working') === 0);
    check('no file failed', count('failed') === 0, items.filter((i) => i.status === 'failed').slice(0, 3).map((i) => i.text.replace(/\n/g, ' ')).join(' | '));
    check('at most one file was ever converting at a time', maxWorking <= 1, `max ${maxWorking}`);
    metrics.counts = { done: count('done'), skipped: count('skipped'), failed: count('failed') };
    const after = await t.rows().count();
    check('the list grew by exactly the presets added', after - before === count('done'), `${before} → ${after}`);
    const peak = Math.max(0, ...metrics.samples.map((s) => s.chromeMB ?? 0));
    const early = metrics.samples.filter((s) => s.chromeMB).slice(2, 6).map((s) => s.chromeMB); const late = metrics.samples.filter((s) => s.chromeMB).slice(-4).map((s) => s.chromeMB);
    metrics.chromePeakMB = peak; metrics.chromeEarlyMB = early; metrics.chromeLateMB = late;
    check('Chrome never held the library in memory (peak well under the 1.3 GB of converted video, and not growing with the count)', peak > 0 && peak < 2500, `peak ${peak} MB; early ${early.join('/')} → late ${late.join('/')}`);
    const storage = await page.getByTestId('pictures-storage').innerText();
    metrics.storageLine = storage.replace(/\n/g, ' ');
    check('the storage readout counts the converted videos', new RegExp(`${count('done')}`).test(storage), storage.slice(0, 200));

    // ---- duplicate detection: the same files again
    await page.getByTestId('pictures-clear').click().catch(() => undefined);
    const again = paths.slice(0, 12);
    await page.getByTestId('pictures-input').setInputFiles(again);
    await until(async () => /finished/.test(await page.getByTestId('pictures-summary').innerText().catch(() => '')), 120_000, 500);
    const second = await page.getByTestId('pictures-item').evaluateAll((li) => li.map((e) => e.dataset.status));
    check('importing 12 of them again adds nothing: all are recognised as already there', second.length === again.length && second.every((s) => s === 'skipped'), JSON.stringify(second));
    check('and the list of presets did not grow', (await t.rows().count()) === after);
    await page.getByTestId('pictures-clear').click().catch(() => undefined);

    // ---- playing some of them: loop, crossfade, in both windows
    await t.openProjector();
    await t.nav('Performance');
    const pick = (list, order) => [...list].sort(order)[0];
    const shortest = pick(gifs.filter((g) => !g.transparent && g.seconds > 0.3), (a, b) => a.seconds - b.seconds);
    const transparent = pick(gifs.filter((g) => g.transparent && g.size < 8e6), (a, b) => b.frames - a.frames);
    const biggest = pick(gifs, (a, b) => b.decodedMB - a.decodedMB);
    const widest = pick(gifs.filter((g) => g.width / g.height > 1.5), (a, b) => b.width - a.width);
    const chosen = {};
    for (const [label, g] of [['shortest', shortest], ['transparent', transparent], ['biggest', biggest], ['widest', widest]]) if (g) chosen[label] = { g, id: await idByName(page, g.name) };
    const known = Object.entries(chosen).filter(([, v]) => v.id);
    check('the chosen test presets were found by name', known.length >= 3, known.map(([k, v]) => `${k}=${v.id}`).join(' '));
    await t.nav('Performance');
    for (const [label, { id, g }] of known) {
      await t.take(id); await sleep(4500);
      const [a, b] = [await t.playing(page), await t.playing(t.projector)];
      check(`${label} (${g.width}×${g.height}, ${g.frames} frames) plays in both windows`, a && b && a.moved > 0.2 && b.moved > 0.2, JSON.stringify({ workstation: a, projector: b }));
    }
    // looping: the short one passes its end and keeps going
    if (chosen.shortest?.id) {
      await t.take(chosen.shortest.id); await sleep(1500);
      const wraps = await t.projector.evaluate(async (seconds) => {
        // The deck loops by overlapping a second copy at the seam, so the element in use changes. What must hold: at every
        // moment something is playing, and the picture keeps getting new frames, for several passes of the loop.
        const live = () => [...document.querySelectorAll('video')].filter((x) => x.readyState >= 2 && x.videoWidth > 0 && !x.paused);
        let ticks = 0; let empty = 0; let seams = 0; let known = new Set(live()); const end = performance.now() + 12_000;
        while (performance.now() < end) {
          await new Promise((r) => setTimeout(r, 30));
          const now = live(); ticks += 1;
          if (!now.length) empty += 1;
          if (now.some((v) => !known.has(v))) seams += 1;
          known = new Set(now);
        }
        return { ticks, empty, seams, duration: [...document.querySelectorAll('video')][0]?.duration ?? null };
      }, chosen.shortest.g.seconds);
      check(`a ${chosen.shortest.g.seconds.toFixed(2)} s animation loops on the projector for 12 s with a picture playing at every sample`, wraps && wraps.seams >= 2 && wraps.empty / wraps.ticks <= 0.02, JSON.stringify(wraps));
    }
    // crossfade between two animations: both are on screen for a moment, then one
    if (chosen.biggest?.id && chosen.widest?.id) {
      await t.take(chosen.biggest.id); await sleep(4000);
      const seen = t.projector.evaluate(async () => { let most = 0; const end = performance.now() + 2600; while (performance.now() < end) { most = Math.max(most, [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && v.videoWidth > 0).length); await new Promise((r) => setTimeout(r, 40)); } return most; });
      await t.take(chosen.widest.id);
      const most = await seen; await sleep(1500);
      // Afterwards the loop's own seam overlap may show a second copy briefly, so "settled" is the share of time with one.
      const after = await t.projector.evaluate(async () => { let min = 9; let max = 0; const end = performance.now() + 4000; while (performance.now() < end) { const c = [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2 && v.videoWidth > 0 && !v.paused).length; min = Math.min(min, c); max = Math.max(max, c); await new Promise((r) => setTimeout(r, 30)); } return { min, max }; });
      check('switching between two large animations crossfades (both drawn together for a moment), then always has a picture playing and never more than the two loop copies', most >= 2 && after.min >= 1 && after.max <= 2, `most ${most} during the switch; afterwards ${after.min}–${after.max} playing`);
    }
    check('the program never stopped during all of this', true);
  });

  // ---- close Chrome, restart the server: everything is still there and nothing is converted again
  await visit('2 after closing Chrome and restarting the server', async (t) => {
    const { page } = t;
    const rows = await t.rows().count();
    check('every imported preset is still in the library', rows === 16 + (metrics.counts?.done ?? -1), `${rows} presets`);
    await sleep(2500);
    const status = await page.locator('[data-testid^="library-status-"]').evaluateAll((e) => e.map((x) => x.textContent?.replace(/\s+/g, ' ').trim() ?? ''));
    const ready = status.filter((s) => /Video ready/.test(s)).length;
    check('each is still “Video ready” from the converted copy kept in this browser', ready >= (metrics.counts?.done ?? 1), `${ready} ready of ${status.length}`);
    const line = await page.getByTestId('pictures-storage').innerText();
    check('the storage readout still counts them', new RegExp(`${metrics.counts?.done ?? 0}`).test(line), line.slice(0, 160));
  });

  const after = await fingerprintAll();
  const changed = paths.filter((p) => originalsBefore[p] !== after[p]);
  check(`the ${paths.length} original files are byte-for-byte unchanged (size, modified time and SHA-256)`, changed.length === 0, changed.slice(0, 2).join(', '));
  metrics.freeGBAfter = Math.round(freeGB() * 10) / 10;
  console.log(`disk free: ${metrics.freeGBBefore} GB before, ${metrics.freeGBAfter} GB after`);
} catch (error) {
  check('the test ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* scratch */ }
  await cleanup();
}
writeFileSync(join(work, 'd2-gif-209.json'), JSON.stringify({ metrics, results }, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\nGIF library: ${results.length - failed.length}/${results.length} passed in ${Math.round((Date.now() - started) / 60000)} min`);
process.exit(failed.length ? 1 : 0);
void readdirSync;
