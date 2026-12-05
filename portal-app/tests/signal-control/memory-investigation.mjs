// Stage C memory investigation. In testing, memory after removing overlays did not level off over eight rounds. This
// runs long enough to see whether it does, and adds and removes ONE KIND of overlay at a time, so growth can be traced
// to its source: built-in generators, overlay videos, or animated images.
//
//   node --env-file=<.env.integration> tests/signal-control/memory-investigation.mjs [total minutes, default 120]
//   SC_SHOW_FOLDER, SC_LIBRARY (the SC-002/SC-016 import file), SC_WORK, SC_OVERLAY_FIXTURES, SC_BASE
//
// Phases (shares of the total): baseline with no overlays; three churn blocks; rest with no overlays.
// Memory is read after a forced garbage collection in both windows. Headless Chrome on this Mac, fake audio input:
// not a projector, not djay Pro, and headless graphics memory need not match a visible window's.
// Also recorded: a 5 s timeline of memory, processor use (these Chrome processes, % of one core, from CPU time) and
// graphics use (WHOLE MAC, from ioreg, so other apps count); 5 s frame windows at each sample (frames the program video
// presented, frames dropped, redraws per second, longest redraw gap); and times to change environment and to add or
// remove an overlay, as seen on the projector (including the test's own clicks and about 50-100 ms of polling).
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const { SC_SHOW_FOLDER: FOLDER, SC_LIBRARY: LIBRARY, SC_WORK: WORK, SC_OVERLAY_FIXTURES: ART } = process.env;
if (!FOLDER || !LIBRARY || !WORK || !ART) throw new Error('Set SC_SHOW_FOLDER, SC_LIBRARY, SC_WORK and SC_OVERLAY_FIXTURES.');
const MINUTES = Number(process.argv[2] ?? 120);
const SHARE = { baseline: 0.1, generators: 0.25, videos: 0.25, animation: 0.25, rest: 0.15 };
mkdirSync(WORK, { recursive: true });
const RESULTS = join(WORK, 'memory-investigation.json');

const MASTERS = ['LIQUID_MOTION/1129.mov', 'SUBMERGED/SUBMERGED.mov', 'NEO TOKYO/neotokyo.mov'];
const sha256 = (path) => new Promise((resolve, reject) => { const hash = createHash('sha256'); createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject); });
const fingerprintAll = () => Promise.all(MASTERS.map(async (file) => ({ file, sha: await sha256(join(FOLDER, file)), mtime: statSync(join(FOLDER, file)).mtimeMs })));

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 20_000, step = 200) => { const end = Date.now() + timeout; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); } return null; };
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
/** Least-squares slope of y per step. */
const slope = (ys) => { const n = ys.length; if (n < 3) return null; const mx = (n - 1) / 2; const my = ys.reduce((a, b) => a + b, 0) / n; let top = 0; let bottom = 0; ys.forEach((y, x) => { top += (x - mx) * (y - my); bottom += (x - mx) ** 2; }); return Math.round((top / bottom) * 100) / 100; };

const ids = await createIdentities(join(WORK, 'memory-manifest.json'));
const profile = join(WORK, `memory-profile-${ids.manifest.run}`);
// Installed in every test window before the app runs: counts what a leak would leave behind. It changes no behaviour.
const COUNT_RESOURCES = () => {
  const live = new Set();
  const make = URL.createObjectURL.bind(URL);
  const drop = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object) => { const url = make(object); live.add(url); return url; };
  URL.revokeObjectURL = (url) => { live.delete(url); drop(url); };
  const made = { video: [], canvas: [] };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, options) {
    const element = create.call(this, tag, options);
    const kind = String(tag).toLowerCase();
    if (kind === 'video' || kind === 'canvas') made[kind].push(new WeakRef(element));
    return element;
  };
  window.__resources = () => {
    const alive = (list) => list.map((ref) => ref.deref()).filter(Boolean);
    const videos = alive(made.video);
    return {
      liveBlobUrls: live.size, videosAlive: videos.length,
      // A video that is out of the page but still holds a source can keep a decoder and its buffers.
      detachedVideosWithSource: videos.filter((v) => !v.isConnected && (v.getAttribute('src') || v.srcObject)).length,
      canvasesAlive: alive(made.canvas).length,
    };
  };
};
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
let context; let page; let projector;
const pageErrors = [];
const samples = [];
const cycles = [];
const started = Date.now();
const minute = () => Math.round((Date.now() - started) / 6000) / 10;

const processes = () => {
  const list = execFileSync('ps', ['-axo', 'rss=,command='], { encoding: 'utf8', maxBuffer: 32_000_000 }).split('\n').filter((l) => l.includes(`--user-data-dir=${profile}`));
  const out = { total: 0, renderer: 0, gpu: 0, other: 0, count: list.length };
  for (const line of list) {
    const mb = Number(line.trim().split(/\s+/)[0]) / 1024;
    const kind = line.includes('--type=gpu-process') ? 'gpu' : line.includes('--type=renderer') ? 'renderer' : 'other';
    out[kind] += mb; out.total += mb;
  }
  for (const key of ['total', 'renderer', 'gpu', 'other']) out[key] = Math.round(out[key]);
  return out;
};
const inside = async (target) => {
  const session = await context.newCDPSession(target);
  try {
    await session.send('HeapProfiler.collectGarbage');
    await session.send('Performance.enable');
    const { metrics } = await session.send('Performance.getMetrics');
    const read = (name) => metrics.find((m) => m.name === name)?.value ?? null;
    const dom = await target.evaluate(() => ({ videos: document.querySelectorAll('video').length, canvases: document.querySelectorAll('canvas').length, overlays: document.querySelectorAll('[data-overlay]').length, playing: [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].some((v) => !v.paused && v.currentTime > 0) }));
    const resources = await target.evaluate(() => window.__resources?.() ?? null);
    return { heapMB: Math.round(read('JSHeapUsedSize') / 1e6), nodes: read('Nodes'), documents: read('Documents'), listeners: read('JSEventListeners'), ...dom, ...resources };
  } finally {
    await session.detach();
  }
};
const timings = { switches: [], activations: [], removals: [] };
const timeline = [];
let currentPhase = 'setup';
const save = () => writeFileSync(RESULTS, JSON.stringify({ minutes: MINUTES, started: new Date(started).toISOString(), samples, cycles, timings, pageErrors }, null, 1));

// ---- timeline: memory, processor and graphics every 5 s, also between the checkpoints
const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { encoding: 'utf8', maxBuffer: 32_000_000 }, (error, out) => resolve(error ? '' : out)));
const cpuSeconds = (text) => text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
let lastTick = null; let ticking = false; let sampler = null;
const tick = async () => {
  if (ticking) return;
  ticking = true;
  try {
    const [list, graphics] = await Promise.all([run('ps', ['-axo', 'pid=,rss=,time=,command=']), run('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])]);
    const now = Date.now(); const times = new Map(); let rss = 0;
    for (const line of list.split('\n')) {
      if (!line.includes(`--user-data-dir=${profile}`)) continue;
      const [pid, kb, time] = line.trim().split(/\s+/);
      rss += Number(kb) / 1024; times.set(pid, cpuSeconds(time));
    }
    if (!times.size) { lastTick = null; return; }
    let cpuPct = null;
    if (lastTick) { let used = 0; for (const [pid, t] of times) if (lastTick.times.has(pid)) used += Math.max(0, t - lastTick.times.get(pid)); cpuPct = Math.round((used / ((now - lastTick.now) / 1000)) * 100); }
    lastTick = { now, times };
    const gpu = /"Device Utilization %"=(\d+)/.exec(graphics);
    timeline.push({ minute: minute(), phase: currentPhase, rssMB: Math.round(rss), cpuPct, gpuPctWholeMac: gpu ? Number(gpu[1]) : null });
    writeFileSync(join(WORK, 'timeline.json'), JSON.stringify(timeline));
  } finally {
    ticking = false;
  }
};

// ---- a 5 s window of what a window actually drew
const frames = (target) => target.evaluate((ms) => new Promise((resolve) => {
  const all = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
  const video = all.find((v) => v.style.zIndex === '2') ?? all.find((v) => !v.paused) ?? null;
  const quality = () => (video ? video.getVideoPlaybackQuality() : null);
  const q0 = quality(); const source = video?.currentSrc; let first = null; let last = null; let worstVideo = 0; let done = false;
  const onFrame = (_now, meta) => {
    if (done) return;
    if (last) { const gap = (meta.expectedDisplayTime - last.at) / Math.max(1, meta.presentedFrames - last.n); worstVideo = Math.max(worstVideo, gap); }
    last = { at: meta.expectedDisplayTime, n: meta.presentedFrames }; first ??= last;
    video.requestVideoFrameCallback(onFrame);
  };
  video?.requestVideoFrameCallback(onFrame);
  let drawn = 0; let worstDraw = 0; let previous = performance.now(); const began = previous;
  const loop = (now) => { if (done) return; drawn += 1; worstDraw = Math.max(worstDraw, now - previous); previous = now; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  setTimeout(() => {
    done = true;
    const q1 = quality(); const span = first && last ? last.at - first.at : 0;
    // A player that took a new file during the window starts its counters again: those counts are not comparable.
    const counted = Boolean(q0 && q1) && video.currentSrc === source && q1.totalVideoFrames >= q0.totalVideoFrames && q1.droppedVideoFrames >= q0.droppedVideoFrames;
    resolve({ videoFps: span > 0 && last.n >= first.n ? Math.round(((last.n - first.n) / span) * 10000) / 10 : null, worstVideoFrameMs: Math.round(worstVideo), decoded: counted ? q1.totalVideoFrames - q0.totalVideoFrames : null, dropped: counted ? q1.droppedVideoFrames - q0.droppedVideoFrames : null, drawFps: Math.round(drawn / ((performance.now() - began) / 1000)), worstDrawGapMs: Math.round(worstDraw) });
  }, ms);
}), 5000);

const sample = async (phase, what) => {
  const [hostFrames, outFrames] = await Promise.all([frames(page), frames(projector)]);
  const [host, out] = [await inside(page), await inside(projector)];
  await sleep(1500); // let freed memory leave the process figures
  host.frames = hostFrames; out.frames = outFrames;
  const entry = { minute: minute(), phase, what, mb: processes(), host, out };
  samples.push(entry);
  save();
  console.log(`m${entry.minute} ${phase} ${what}: total ${entry.mb.total} MB (renderer ${entry.mb.renderer}, gpu ${entry.mb.gpu}) · heap ${host.heapMB}/${out.heapMB} MB · nodes ${host.nodes}/${out.nodes} · videos ${host.videos}/${out.videos} · blob links ${host.liveBlobUrls}/${out.liveBlobUrls} · detached videos holding a source ${host.detachedVideosWithSource}/${out.detachedVideosWithSource} · playing ${host.playing}/${out.playing} · projector video ${outFrames.videoFps}/s, dropped ${outFrames.dropped}/${outFrames.decoded}, redraw ${outFrames.drawFps}/s (workstation ${hostFrames.drawFps}/s)`);
  return entry;
};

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
const nav = async (name) => { await clearNotice(); await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click(); };
const studio = async (tab) => { await clearNotice(); if (!page.url().endsWith('/signal-control/engine')) await nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId(`overlay-tab-${tab}`).click(); };
const rows = () => page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li');
const onProjector = () => projector.evaluate(() => document.querySelectorAll('[data-overlay]').length);
/** Runs an action and times how long the projector takes to show its effect. */
const timed = async (list, what, action, reached) => {
  const before = await onProjector(); const began = Date.now();
  await action();
  const seen = await until(async () => reached(await onProjector(), before), 8000, 50);
  list.push({ minute: minute(), phase: currentPhase, what, ms: seen ? Date.now() - began : null });
};
const removeAll = async () => { await studio('stack'); for (let n = await rows().count(); n > 0; n -= 1) await timed(timings.removals, 'overlay removed', () => rows().first().locator('.sc-fx__head button[aria-label$=" remove"]').click(), (now, before) => now < before); };
const limit = async (label, value) => { await studio('stack'); const panel = page.locator('.sc-ovlimits'); if ((await panel.getAttribute('open')) === null) await panel.locator('summary').click(); await page.getByLabel(label).selectOption(value); };
const addGenerator = async (id) => { await studio('generators'); await timed(timings.activations, `generator ${id}`, () => page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click(), (now, before) => now > before); await sleep(250); };
const place = async (name) => { await studio('assets'); await timed(timings.activations, `artwork ${name}`, () => page.getByRole('button', { name: `Place ${name} on the picture`, exact: true }).click(), (now, before) => now > before); await sleep(400); };

const BUILD = {
  generators: async () => { for (const id of ['particles', 'rings', 'spectrum', 'grid', 'trails', 'radial']) await addGenerator(id); },
  videos: async () => { for (const name of ['big-overlay', 'alpha-disc']) await place(name); },
  animation: async () => { await place('long-animation'); },
};
const ORDER = ['001', '002', '016'];
let at = 0;
const topSource = () => projector.evaluate(() => { const v = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((e) => e.style.zIndex === '2'); return v && !v.paused && v.currentTime > 0 && Number(getComputedStyle(v).opacity) > 0.01 ? v.currentSrc : null; });
const nextEnvironment = async () => {
  await nav('Performance'); at = (at + 1) % ORDER.length;
  const previous = await topSource().catch(() => null);
  const began = Date.now();
  await page.getByTestId(`card-${ORDER[at]}`).click();
  const seen = await until(async () => { const now = await topSource(); return now && now !== previous; }, 12_000, 100);
  timings.switches.push({ minute: minute(), phase: currentPhase, to: ORDER[at], ms: seen ? Date.now() - began : null });
  await sleep(Math.max(0, 6000 - (Date.now() - began)));
};

try {
  const before = await fingerprintAll();
  const graphicsBefore = [];
  for (let i = 0; i < 6; i += 1) { const g = /"Device Utilization %"=(\d+)/.exec(await run('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])); if (g) graphicsBefore.push(Number(g[1])); await sleep(1000); }
  console.log(`graphics use before the test browser opened (whole Mac): median ${median(graphicsBefore)}%`);
  context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  sampler = setInterval(() => void tick(), 5000);
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context);
  await scopedStorage(context);
  await context.addInitScript(COUNT_RESOURCES);
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(`workstation: ${e.message}`));
  await page.goto(`${BASE}/signal-control/library`);
  await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
  await sleep(1500);
  await chooseFolder(FOLDER);
  await page.getByTestId('folder-link').click();
  await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000);
  await page.getByTestId('library-import').setInputFiles(LIBRARY);
  await page.getByTestId('import-apply').click();
  const ready = await until(async () => { for (const id of ORDER) if (!/Video ready/.test((await page.getByTestId(`library-status-${id}`).textContent()) ?? '')) return false; return true; }, 120_000);
  check('Liquid Motion, Submerged and Neo Tokyo are ready from the show folder', ready);
  await nav('Performance');
  await page.getByTestId('card-001').click();
  const popup = context.waitForEvent('page', { timeout: 20_000 });
  await page.getByTestId('open-projector').click();
  projector = await popup;
  projector.on('pageerror', (e) => pageErrors.push(`projector: ${e.message}`));
  await projector.setViewportSize({ width: 1920, height: 1080 });
  await sleep(8000);
  const badge = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 800; c.height = 800; const g = c.getContext('2d'); g.strokeStyle = '#d946ef'; g.lineWidth = 26; g.strokeRect(120, 120, 560, 560); return c.toDataURL('image/png').split(',')[1]; });
  writeFileSync(join(WORK, 'mark.png'), Buffer.from(badge, 'base64'));
  await studio('assets');
  await page.getByTestId('overlay-lib-import').setInputFiles([join(WORK, 'mark.png'), join(ART, 'big-overlay.webm'), join(ART, 'alpha-disc.webm'), join(ART, 'long-animation.apng')]);
  await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 4, 90_000, 300);
  await nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  await page.getByTestId('audio-start').click();
  await limit('Overlay generator limit', '8');
  await limit('Overlay video limit', '2');

  const holds = { videoElementsMax: 0, leftAfterRemoval: 0, stalled: 0 };
  const quietPhase = async (phase, share) => {
    currentPhase = phase;
    const end = Date.now() + share * MINUTES * 60_000;
    let n = 0;
    while (Date.now() < end) {
      await nextEnvironment();
      await sleep(Math.min(40_000, Math.max(1000, end - Date.now())));
      const s = await sample(phase, `quiet ${++n}`);
      if (!s.out.playing) holds.stalled += 1;
    }
  };
  const churn = async (phase, share) => {
    currentPhase = phase;
    const end = Date.now() + share * MINUTES * 60_000;
    let round = 0;
    while (Date.now() < end) {
      round += 1;
      await BUILD[phase]();
      await nav('Performance');
      await sleep(25_000);
      await nextEnvironment();
      await sleep(15_000);
      const loaded = await sample(phase, `round ${round} with overlays`);
      if (!loaded.out.playing) holds.stalled += 1;
      await removeAll();
      await nav('Performance');
      await sleep(15_000);
      const cleared = await sample(phase, `round ${round} removed`);
      holds.leftAfterRemoval = Math.max(holds.leftAfterRemoval, cleared.host.overlays + cleared.out.overlays);
      holds.videoElementsMax = Math.max(holds.videoElementsMax, cleared.host.videos, cleared.out.videos);
      cycles.push({ phase, round, withMB: loaded.mb.total, removedMB: cleared.mb.total, removedRendererMB: cleared.mb.renderer, removedGpuMB: cleared.mb.gpu, heapHostMB: cleared.host.heapMB, heapOutMB: cleared.out.heapMB, nodesHost: cleared.host.nodes, videosHost: cleared.host.videos, videosOut: cleared.out.videos });
      save();
    }
  };

  await quietPhase('baseline', SHARE.baseline);
  await churn('generators', SHARE.generators);
  await churn('videos', SHARE.videos);
  await churn('animation', SHARE.animation);
  await quietPhase('rest', SHARE.rest);

  const summary = {};
  for (const phase of Object.keys(SHARE)) {
    const quiet = samples.filter((s) => s.phase === phase && (phase === 'baseline' || phase === 'rest' || s.what.endsWith('removed')));
    const totals = quiet.map((s) => s.mb.total);
    const later = totals.slice(Math.floor(totals.length / 2));
    summary[phase] = {
      points: totals.length, firstMB: totals[0] ?? null, lastMB: totals.at(-1) ?? null, earlyMedianMB: median(totals.slice(0, 3)), lateMedianMB: median(totals.slice(-3)),
      slopeMBPerStep: slope(totals), secondHalfSlopeMBPerStep: slope(later),
      rendererSlope: slope(quiet.map((s) => s.mb.renderer)), gpuSlope: slope(quiet.map((s) => s.mb.gpu)),
      heapHostSlopeMB: slope(quiet.map((s) => s.host.heapMB)), nodesHostSlope: slope(quiet.map((s) => s.host.nodes)),
      blobUrlSlope: { workstation: slope(quiet.map((s) => s.host.liveBlobUrls)), projector: slope(quiet.map((s) => s.out.liveBlobUrls)) },
      detachedVideosWithSourceMax: Math.max(0, ...quiet.map((s) => Math.max(s.host.detachedVideosWithSource, s.out.detachedVideosWithSource))),
      videosAliveSlope: { workstation: slope(quiet.map((s) => s.host.videosAlive)), projector: slope(quiet.map((s) => s.out.videosAlive)) },
    };
  }
  console.log('SUMMARY', JSON.stringify(summary, null, 1));
  const spread = (list) => { const s = list.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? { n: s.length, min: s[0], median: median(s), p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1) } : null; };
  const perPhase = (key) => Object.fromEntries(Object.keys(SHARE).map((phase) => [phase, spread(timeline.filter((t) => t.phase === phase).map((t) => t[key]))]));
  const windows = (side, key) => spread(samples.map((s) => s[side].frames?.[key]));
  const performanceSummary = {
    memoryMB: { firstCheckpoint: samples[0]?.mb.total ?? null, finalCheckpoint: samples.at(-1)?.mb.total ?? null, peakOfFiveSecondTimeline: timeline.length ? Math.max(...timeline.map((t) => t.rssMB)) : null, byPhase: perPhase('rssMB') },
    cpuPercentOfOneCore: perPhase('cpuPct'), gpuPercentWholeMac: perPhase('gpuPctWholeMac'), gpuWholeMacBeforeBrowser: median(graphicsBefore),
    projector: Object.fromEntries(['videoFps', 'worstVideoFrameMs', 'drawFps', 'worstDrawGapMs'].map((k) => [k, windows('out', k)])),
    workstation: Object.fromEntries(['videoFps', 'worstVideoFrameMs', 'drawFps', 'worstDrawGapMs'].map((k) => [k, windows('host', k)])),
    droppedFrames: Object.fromEntries(['out', 'host'].map((side) => [side, { dropped: samples.reduce((n, s) => n + (s[side].frames?.dropped ?? 0), 0), decoded: samples.reduce((n, s) => n + (s[side].frames?.decoded ?? 0), 0), measuredSeconds: samples.filter((s) => s[side].frames?.decoded != null).length * 5, windowsNotCounted: samples.filter((s) => s[side].frames?.decoded == null).length }])),
    timingsMs: Object.fromEntries(Object.entries(timings).map(([k, list]) => [k, { ...spread(list.map((x) => x.ms)), notSeen: list.filter((x) => x.ms === null).length }])),
  };
  console.log('PERFORMANCE', JSON.stringify(performanceSummary));
  writeFileSync(join(WORK, 'memory-summary.json'), JSON.stringify({ minutes: MINUTES, ranMinutes: minute(), summary, holds, performance: performanceSummary }, null, 1));
  check('every environment change and overlay add or removal reached the projector', Object.values(timings).every((list) => list.every((x) => x.ms !== null)), JSON.stringify(Object.fromEntries(Object.entries(timings).map(([k, l]) => [k, l.filter((x) => x.ms === null).length]))));
  check('removing overlays always cleared them from both windows', holds.leftAfterRemoval === 0, holds.leftAfterRemoval);
  check('the projector was playing at every measurement', holds.stalled === 0, holds.stalled);
  check('no window ever kept more than four video elements after removal', holds.videoElementsMax <= 4, holds.videoElementsMax);
  const after = await fingerprintAll();
  // Cleanup after removing overlays and changing environments: counts must level off, not climb with every round.
  const churned = Object.keys(summary).filter((phase) => !['baseline', 'rest'].includes(phase) && summary[phase].points >= 3);
  check('temporary file links do not climb as overlays come and go (under half a link per round)', churned.every((phase) => Object.values(summary[phase].blobUrlSlope).every((v) => v === null || v < 0.5)), JSON.stringify(churned.map((phase) => [phase, summary[phase].blobUrlSlope])));
  check('video elements do not accumulate (under half an element per round)', churned.every((phase) => Object.values(summary[phase].videosAliveSlope).every((v) => v === null || v < 0.5)), JSON.stringify(churned.map((phase) => [phase, summary[phase].videosAliveSlope])));
  check('no removed video keeps holding its source (at most one in passing)', Object.values(summary).every((v) => v.detachedVideosWithSourceMax <= 1), JSON.stringify(Object.entries(summary).map(([phase, v]) => [phase, v.detachedVideosWithSourceMax])));
  check('all three masters are unchanged', after.every((a, i) => a.sha === before[i].sha && a.mtime === before[i].mtime));
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  check('the investigation ran its full length', minute() >= MINUTES * 0.97, `${minute()} of ${MINUTES} min`);
} catch (error) {
  check('the investigation ran to the end', false, error.message.split('\n').slice(0, 4).join(' / '));
} finally {
  clearInterval(sampler);
  save();
  await context?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'memory-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
console.log(`\nmemory-investigation: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
