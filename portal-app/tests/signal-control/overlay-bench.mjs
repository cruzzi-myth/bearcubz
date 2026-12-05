// Stage C performance: the three approved cinematic masters as environments, overlay load added in steps, with the
// next cue preloaded and the projector open. Measures memory, processor, GPU, video delivery, drawing rate and
// changes between environments with overlays. The show folder is the real one, handed to Chrome as a real directory
// handle, and only read. Headless Chrome on this Mac: not figures for a physical projector or for djay Pro alongside.
//   SC_SHOW_FOLDER, SC_LIBRARY (the SC-002/SC-016 import file), SC_WORK, SC_SHOTS, SC_OVERLAY_FIXTURES, SC_FIXTURES, SC_BASE
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const { SC_SHOW_FOLDER: FOLDER, SC_LIBRARY: LIBRARY, SC_WORK: WORK, SC_SHOTS: SHOTS, SC_OVERLAY_FIXTURES: ART, SC_FIXTURES: FIXTURES } = process.env;
if (!FOLDER || !LIBRARY || !WORK || !SHOTS || !ART || !FIXTURES) throw new Error('Set SC_SHOW_FOLDER, SC_LIBRARY, SC_WORK, SC_SHOTS, SC_OVERLAY_FIXTURES and SC_FIXTURES.');
const SECONDS = Number(process.env.SC_SECONDS ?? 40);
mkdirSync(SHOTS, { recursive: true });
mkdirSync(WORK, { recursive: true });

const MASTERS = ['LIQUID_MOTION/1129.mov', 'SUBMERGED/SUBMERGED.mov', 'NEO TOKYO/neotokyo.mov'];
const sha256 = (path) => new Promise((resolve, reject) => { const hash = createHash('sha256'); createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject); });
const fingerprintAll = () => Promise.all(MASTERS.map(async (file) => { const path = join(FOLDER, file); return { file, sha: await sha256(path), size: statSync(path).size, mtime: statSync(path).mtimeMs }; }));

let passed = 0; let failed = 0;
const results = []; const measures = {};
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 20_000, step = 150) => { const end = Date.now() + timeout; let value; while (Date.now() < end) { value = await fn().catch(() => null); if (value) return value; await sleep(step); } return value; };
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };

const ids = await createIdentities(join(WORK, 'bench-manifest.json'));
const profile = join(WORK, `overlay-bench-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
let context; let page; let projector;
const pageErrors = [];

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

let shots = 0;
const shot = async (target, name) => { shots += 1; await sleep(500); await target.screenshot({ path: join(SHOTS, `env-${String(shots).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 86 }); };
const clearNotice = async () => { const b = page.getByTestId('notice').getByRole('button', { name: 'Dismiss' }); if (await b.count()) await b.first().click().catch(() => undefined); };
const nav = async (name) => { await clearNotice(); await page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click(); };
const studio = async (tab) => { await clearNotice(); if (!page.url().endsWith('/signal-control/engine')) await nav('Engine'); await page.getByTestId('engine-tab-overlays').click(); await page.getByTestId(`overlay-tab-${tab}`).click(); };
const rows = () => page.locator('[data-testid="overlay-panel"] ol.sc-fx__list > li');
const removeAll = async () => { await studio('stack'); for (let n = await rows().count(); n > 0; n -= 1) await rows().first().locator('.sc-fx__head button[aria-label$=" remove"]').click(); };
const limit = async (label, value) => { await studio('stack'); const panel = page.locator('.sc-ovlimits'); if ((await panel.getAttribute('open')) === null) await panel.locator('summary').click(); await page.getByLabel(label, { exact: true }).selectOption(value); };
const addGenerator = async (id) => { await studio('generators'); await page.getByTestId(`generator-${id}`).getByRole('button', { name: /^Add / }).click(); await sleep(250); };
const place = async (name) => { await studio('assets'); await page.getByRole('button', { name: `Place ${name} on the picture`, exact: true }).click(); await sleep(400); };
const openRow = async (name) => { const button = page.locator('[data-testid="overlay-panel"] .sc-fx__name', { has: page.locator(`span:text-is("${name}")`) }).first(); if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click(); };
const set = (label, value) => page.locator(`input[type="range"][aria-label="${label}"]`).first().fill(String(value));

const stage = (target) => target.evaluate(() => {
  const all = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
  const top = all.find((v) => v.style.zIndex === '2');
  return { players: all.filter((v) => v.getAttribute('src')).length, top: top ? { d: top.duration, t: top.currentTime, paused: top.paused } : null };
});
const near = (a, b) => Math.abs(a - b) < 0.5;
const onAir = (target, duration, timeout = 40_000) => until(async () => { const s = await stage(target); return s.top && near(s.top.d, duration) && !s.top.paused; }, timeout);
const overlays = (target) => target.evaluate(() => [...document.querySelectorAll('.sc-program__frame [data-overlay], .sc-output__frame [data-overlay]')].map((e) => ({ kind: e.dataset.kind, generator: e.dataset.generator ?? '', state: e.dataset.state, opacity: Number(e.style.opacity), video: e.querySelector('video') ? !e.querySelector('video').paused : null, canvas: e.querySelector('canvas') ? `${e.querySelector('canvas').width}x${e.querySelector('canvas').height}` : null })));
/** How many effect passes the projector is drawing, used to time an effect from the click to the projector. */
const passesNow = () => projector.evaluate(() => Number(document.querySelector('[data-testid="fx-canvas"]')?.dataset.passes ?? 0));
const cue = (id) =>page.getByTestId(`card-${id}`).click({ modifiers: ['Shift'] });
const chipState = (id, state, timeout = 30_000) => until(() => page.evaluate(([i, s]) => { const el = document.querySelector('[data-testid="next-cue"]'); return el?.dataset.preset === i && el.dataset.state === s; }, [id, state]), timeout, 100);

const armFrames = (target) => target.evaluate(() => {
  window.__bench?.stop();
  const b = { shown: 0, span: 0, long: 0, worst: 0, drawn: 0, drawWorst: 0, slow: 0, start: performance.now(), quality: new Map() };
  let stopped = false; let last = -1; let lastShown = -1; let watching = null; let lastDraw = performance.now();
  const onFrame = (video) => (now, meta) => {
    if (stopped || video !== watching) return;
    // This callback runs at most once per redraw, so frames are counted from Chrome's own running total, and a late
    // callback is shared among the frames presented since the last one.
    if (last >= 0) { const gap = (meta.expectedDisplayTime - last) / Math.max(1, meta.presentedFrames - lastShown); if (gap > b.worst) b.worst = gap; if (gap > 100) b.long += 1; b.shown += meta.presentedFrames - lastShown; b.span += meta.expectedDisplayTime - last; }
    last = meta.expectedDisplayTime; lastShown = meta.presentedFrames;
    video.requestVideoFrameCallback(onFrame(video));
  };
  const loop = (now) => {
    if (stopped) return;
    const gap = now - lastDraw; lastDraw = now;
    b.drawn += 1; b.drawWorst = Math.max(b.drawWorst, gap); if (gap > 50) b.slow += 1;
    const all = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
    for (const v of all) { const q = v.getVideoPlaybackQuality(); b.quality.set(v, { total: q.totalVideoFrames, dropped: q.droppedVideoFrames, from: b.quality.get(v)?.from ?? { total: q.totalVideoFrames, dropped: q.droppedVideoFrames } }); }
    const top = all.find((v) => v.style.zIndex === '2');
    if (top && top !== watching) { watching = top; last = -1; top.requestVideoFrameCallback(onFrame(top)); }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  window.__bench = {
    stop() { stopped = true; },
    read() {
      let total = 0; let dropped = 0;
      for (const q of b.quality.values()) { total += q.total - q.from.total; dropped += q.dropped - q.from.dropped; }
      const seconds = (performance.now() - b.start) / 1000;
      return { framesShownPerSec: b.span ? Math.round((b.shown / b.span) * 10000) / 10 : null, worstVideoFrameMs: Math.round(b.worst), videoFramesOver100: b.long, drawFps: Math.round(b.drawn / seconds), worstDrawGapMs: Math.round(b.drawWorst), drawGapsOver50: b.slow, decodedFrames: total, droppedFrames: dropped };
    },
  };
});
const readFrames = (target) => target.evaluate(() => window.__bench.read());
const resources = () => {
  const list = execFileSync('ps', ['-axo', 'rss=,%cpu=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 }).split('\n').filter((r) => r.includes(`--user-data-dir=${profile}`)).map((r) => r.trim().split(/\s+/));
  let gpu = null;
  try { gpu = Number(/"Device Utilization %"=(\d+)/.exec(execFileSync('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], { encoding: 'utf8' }))?.[1] ?? NaN); } catch { /* not available */ }
  return { chromeMB: Math.round(list.reduce((n, p) => n + Number(p[0]), 0) / 1024), chromeCpu: Math.round(list.reduce((n, p) => n + Number(p[1]), 0)), gpu };
};
const measureFor = async (ms) => {
  await armFrames(page); await armFrames(projector);
  const samples = []; const players = { workstation: 0, projector: 0 };
  const end = Date.now() + ms;
  let tick = 0;
  while (Date.now() < end) {
    const [a, b] = await Promise.all([stage(page), stage(projector)]);
    players.workstation = Math.max(players.workstation, a.players); players.projector = Math.max(players.projector, b.players);
    if (tick % 8 === 0) samples.push(resources());
    tick += 1;
    await sleep(150);
  }
  const pick = (k) => samples.map((s) => s[k]).filter((v) => Number.isFinite(v));
  const budget = async (target) => Number(await target.getByTestId('fx-canvas').first().getAttribute('data-level'));
  return {
    seconds: Math.round(ms / 1000), mostPlayers: players,
    chromeMB: { median: median(pick('chromeMB')), max: Math.max(...pick('chromeMB')) }, chromeCpu: { median: median(pick('chromeCpu')), max: Math.max(...pick('chromeCpu')) },
    gpu: pick('gpu').length ? { median: median(pick('gpu')), max: Math.max(...pick('gpu')) } : null,
    budgetStep: { workstation: await budget(page), projector: await budget(projector) },
    workstation: await readFrames(page), projector: await readFrames(projector),
  };
};

/** Takes the cued preset and records the composited picture and overlay opacities on the projector through the change. */
const takeAndWatch = async (duration) => {
  const watching = projector.evaluate((d) => new Promise((resolve) => {
    const g = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
    let darkest = 999; let worst = 0; let both = 0; const start = performance.now(); let last = start; let arrived = null;
    const tick = (now) => {
      worst = Math.max(worst, now - last); last = now;
      const videos = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].sort((x, y) => Number(x.style.zIndex || 0) - Number(y.style.zIndex || 0));
      g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, 32, 18);
      for (const v of videos) { const a = Number(getComputedStyle(v).opacity); if (a > 0 && v.readyState >= 2) { g.globalAlpha = a; g.drawImage(v, 0, 0, 32, 18); } }
      const data = g.getImageData(0, 0, 32, 18).data; let sum = 0; for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      darkest = Math.min(darkest, sum / (data.length / 4));
      const top = videos.find((v) => v.style.zIndex === '2');
      if (arrived === null && top && Math.abs(top.duration - d) < 0.5 && Number(getComputedStyle(top).opacity) > 0.01) arrived = Math.round(now - start);
      both = Math.max(both, [...document.querySelectorAll('[data-overlay]')].filter((e) => { const o = Number(e.style.opacity); return o > 0.03; }).length);
      if (now - start < 6500) requestAnimationFrame(tick); else resolve({ darkest: Math.round(darkest * 10) / 10, worstDrawGapMs: Math.round(worst), mostOverlaysAtOnce: both, arrivedAfterMs: arrived });
    };
    requestAnimationFrame(tick);
  }), duration);
  await sleep(200);
  await page.getByTestId('next-take').click();
  const result = await watching;
  return { ...result, usedPrepared: (await projector.getByTestId('sc-output').getAttribute('data-last-switch'))?.startsWith('preloaded') ?? false };
};

try {
  const before = await fingerprintAll();
  context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, acceptDownloads: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(FIXTURES, 'audio-bands.wav')}`] });
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context);
  await scopedStorage(context);
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`${BASE}/signal-control/library`);
  await page.getByTestId('library-001').waitFor({ timeout: 60_000 });
  await sleep(1500);
  await chooseFolder(FOLDER);
  await page.getByTestId('folder-link').click();
  await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000);
  await page.getByTestId('library-import').setInputFiles(LIBRARY);
  await page.getByTestId('import-apply').click();
  const ready = await until(async () => { for (const id of ['001', '002', '016']) if (!/Video ready/.test((await page.getByTestId(`library-status-${id}`).textContent()) ?? '')) return false; return true; }, 90_000, 500);
  check('Liquid Motion, Submerged and Neo Tokyo are ready from the show folder', ready);
  const durations = { '001': 294.433333, '002': 0, '016': 0 };
  for (const id of ['001', '002', '016']) durations[id] = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(FOLDER, MASTERS[['001', '002', '016'].indexOf(id)])], { encoding: 'utf8' }));
  measures.durations = durations;

  await nav('Performance');
  await page.getByTestId('card-001').click();
  await onAir(page, durations['001']);
  const popup = context.waitForEvent('page', { timeout: 20_000 });
  await page.getByTestId('open-projector').click();
  projector = await popup;
  projector.on('pageerror', (e) => pageErrors.push(e.message));
  await projector.setViewportSize({ width: 1920, height: 1080 });
  await onAir(projector, durations['001']);
  await page.getByLabel('L4 opacity').fill('1');

  // artwork for the load steps
  const badge = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 800; c.height = 800; const g = c.getContext('2d'); g.strokeStyle = '#d946ef'; g.lineWidth = 26; g.beginPath(); g.moveTo(400, 90); g.lineTo(720, 660); g.lineTo(80, 660); g.closePath(); g.stroke(); g.fillStyle = 'rgba(0,191,255,0.35)'; g.beginPath(); g.moveTo(400, 300); g.lineTo(560, 580); g.lineTo(240, 580); g.closePath(); g.fill(); return c.toDataURL('image/png').split(',')[1]; });
  writeFileSync(join(WORK, 'mark.png'), Buffer.from(badge, 'base64'));
  await studio('assets');
  await page.getByTestId('overlay-lib-import').setInputFiles([join(WORK, 'mark.png'), join(ART, 'big-overlay.webm'), join(ART, 'alpha-disc.webm'), join(ART, 'long-animation.apng')]);
  await until(async () => (await page.locator('[data-testid="overlay-assets"] .sc-ovcard').count()) === 4, 90_000, 300);
  await nav('Engine'); await page.getByTestId('engine-tab-audio').click();
  await page.getByTestId('audio-start').click();
  await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 15_000);
  await limit('Overlay generator limit', '8');

  // ============================================================ load steps on Liquid Motion, next cue held (three players)
  const steps = [
    ['no-overlays', 'No overlays', async () => {}],
    ['branding', 'Mark and typography', async () => { await place('mark'); await openRow('mark').catch(() => undefined); await addGenerator('typography'); }],
    ['three-generators', '+ particles, rings, linear spectrum', async () => { for (const id of ['particles', 'rings', 'spectrum']) await addGenerator(id); }],
    ['six-generators', '+ grid, energy trails, circular spectrum (7 generators)', async () => { for (const id of ['grid', 'trails', 'radial']) await addGenerator(id); }],
    ['plus-video', '+ 720p overlay video, transparent video, 640×360 animation', async () => { await limit('Overlay video limit', '2'); for (const name of ['big-overlay', 'alpha-disc', 'long-animation']) await place(name); await studio('stack'); await openRow('big-overlay'); await set('big-overlay scale', 30); await set('big-overlay horizontal position', 18); await set('big-overlay vertical position', 22); }],
    ['plus-effects', '+ six video effects', async () => { await nav('Engine'); await page.getByTestId('engine-tab-fx').click(); for (const [fx, name] of [['rgbsplit', 'RGB separation'], ['hue', 'Hue shift'], ['bloom', 'Bloom'], ['scanlines', 'Scanlines'], ['vignette', 'Vignette'], ['feedback', 'Feedback trails']]) { const was = await passesNow(); const began = Date.now(); await page.getByTestId(`fx-${fx}`).getByLabel(`Enable ${name}`).setChecked(true); const seen = await until(async () => (await passesNow()) !== was, 4000, 16); (measures.effectActivation ??= []).push({ effect: fx, ms: seen ? Date.now() - began : null, passesBefore: was, passesAfter: await passesNow() }); await page.locator(`input[aria-label="${name} intensity"]`).first().fill('0.45'); } }],
  ];
  measures.steps = {};
  for (const [id, label, build] of steps) {
    await build();
    await nav('Performance');
    if ((await page.getByTestId('next-cue').count()) === 0) await cue('016');
    await chipState('016', 'ready', 30_000);
    await page.locator('input[aria-label="Playback position"]').fill('40');
    await sleep(7000);
    const steady = await measureFor(SECONDS * 1000);
    const drawnNow = await overlays(projector);
    await studio('stack');
    const status = await page.getByTestId('overlay-status').innerText();
    steady.overlaysOnProjector = drawnNow;
    steady.workstationStatus = status;
    measures.steps[id] = { label, ...steady };
    console.log(`  ${label}: memory ${steady.chromeMB.median} MB (peak ${steady.chromeMB.max}), CPU ${steady.chromeCpu.median}% (peak ${steady.chromeCpu.max}), GPU ${steady.gpu?.median ?? 'n/a'}%, projector video ${steady.projector.framesShownPerSec}/s, drawing ${steady.projector.drawFps}/s, worst ${steady.projector.worstDrawGapMs} ms, dropped ${steady.projector.droppedFrames}, budget step ${steady.budgetStep.workstation}/${steady.budgetStep.projector} | ${status}`);
    check(`[${label}] the projector’s video keeps up: no video frame held over 100 ms, at most 1% dropped`, steady.projector.videoFramesOver100 === 0 && steady.projector.droppedFrames <= Math.max(2, steady.projector.decodedFrames * 0.01), JSON.stringify(steady.projector));
    check(`[${label}] never more than three program players in a window`, steady.mostPlayers.workstation <= 3 && steady.mostPlayers.projector <= 3, JSON.stringify(steady.mostPlayers));
  }
  // the program video's own loop crossfade under the heaviest load, with the next cue held: the busiest moment
  await nav('Performance');
  await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(durations['001'] - 12)));
  await sleep(1500);
  measures.loopUnderLoad = await measureFor(18_000);
  check('through the master’s loop under the heaviest load: three players at most, and no video frame held over 100 ms on the projector', measures.loopUnderLoad.mostPlayers.projector <= 3 && measures.loopUnderLoad.mostPlayers.workstation <= 3 && measures.loopUnderLoad.projector.videoFramesOver100 === 0, JSON.stringify({ players: measures.loopUnderLoad.mostPlayers, projector: measures.loopUnderLoad.projector, memory: measures.loopUnderLoad.chromeMB }));

  const heaviest = measures.steps['plus-effects'].overlaysOnProjector;
  check('under the heaviest load every overlay within the limits is drawing; the third overlay video is held back', heaviest.filter((o) => o.kind === 'video').length === 2 && heaviest.filter((o) => o.kind === 'video').every((o) => o.video === true) && heaviest.filter((o) => o.kind === 'generator').length === 7 && heaviest.every((o) => o.state === 'ready'), JSON.stringify(heaviest.map((o) => `${o.generator || o.kind}:${o.canvas ?? o.video}`)));
  await nav('Engine'); await page.getByTestId('engine-tab-fx').click();
  for (const [fx, name] of [['rgbsplit', 'RGB separation'], ['hue', 'Hue shift'], ['bloom', 'Bloom'], ['scanlines', 'Scanlines'], ['vignette', 'Vignette'], ['feedback', 'Feedback trails']]) await page.getByTestId(`fx-${fx}`).getByLabel(`Enable ${name}`).setChecked(false);

  // releasing
  const loaded = resources();
  await removeAll();
  await sleep(14_000);
  const released = resources();
  measures.release = { loadedMB: loaded.chromeMB, afterRemovingMB: released.chromeMB, overlaysLeft: (await overlays(projector)).length };
  check('removing every overlay releases their elements in both windows', measures.release.overlaysLeft === 0 && (await overlays(page)).length === 0, JSON.stringify(measures.release));
  // Does memory keep growing as heavy overlays come and go, as it would through a long show?
  measures.cycles = [];
  for (let round = 1; round <= 8; round += 1) {
    for (const name of ['big-overlay', 'alpha-disc', 'long-animation']) await place(name);
    await nav('Performance');
    await sleep(6000);
    const withThem = resources().chromeMB;
    await removeAll();
    await sleep(13_000);
    measures.cycles.push({ round, withOverlaysMB: withThem, afterRemovingMB: resources().chromeMB });
  }
  const after_ = measures.cycles.map((c) => c.afterRemovingMB);
  const growth = median(after_.slice(-3)) - median(after_.slice(1, 4));
  console.log(`  cycles (with / after): ${measures.cycles.map((c) => `${c.withOverlaysMB}/${c.afterRemovingMB}`).join('  ')}`);
  check('adding and removing the two overlay videos and the animation eight times does not keep growing memory (under 150 MB between early and late rounds)', growth < 150, `growth ${growth} MB`);

  // ============================================================ one look per environment, then changes between them
  const looks = {
    '001': ['Liquid chrome', async () => { await addGenerator('trails'); await addGenerator('particles'); await addGenerator('typography'); await studio('stack'); await openRow('Text and typography'); await set('Text and typography vertical position', 82); await set('Text and typography scale', 52); }],
    '002': ['Deep water', async () => { await addGenerator('particles'); await addGenerator('rings'); await addGenerator('waveform'); await studio('stack'); await openRow('Audio waveform'); await set('Audio waveform vertical position', 78); }],
    '016': ['Squadron HUD', async () => { await addGenerator('grid'); await addGenerator('scan'); await addGenerator('radial'); await place('mark'); await studio('stack'); await openRow('mark'); await set('mark scale', 12); await set('mark horizontal position', 90); await set('mark vertical position', 16); }],
  };
  for (const [id, [name, build]] of Object.entries(looks)) {
    await removeAll();
    await build();
    await studio('looks');
    await page.getByLabel('New configuration name').fill(name);
    await page.getByTestId('config-save').click();
    await page.locator(`.sc-ovconfig[data-name="${name}"]`).waitFor();
    await sleep(500);
  }
  // Assigned only after all three are built: while a preset with its own overlays is live, editing changes those.
  await removeAll();
  await studio('looks');
  for (const [id, [name]] of Object.entries(looks)) {
    await page.getByLabel(`${name} preset to assign to`, { exact: true }).selectOption(id);
    await page.getByRole('button', { name: `${name} assign`, exact: true }).click();
    await sleep(800);
  }
  const perLook = { '001': 3, '002': 3, '016': 4 };
  const assigned = {};
  for (const id of Object.keys(looks)) assigned[id] = /(\d+) overlay/.exec(await page.getByTestId(`assignment-${id}`).innerText())?.[1];
  check('each environment has its own overlay look', Object.entries(perLook).every(([id, n]) => Number(assigned[id]) === n), JSON.stringify(assigned));
  const names = { '001': 'liquid-motion', '002': 'submerged', '016': 'neo-tokyo' };
  await nav('Performance');
  if (!near((await stage(page)).top.d, durations['001'])) { await page.getByTestId('card-001').click(); await onAir(projector, durations['001']); }
  else { await page.getByTestId('card-002').click(); await onAir(projector, durations['002']); await sleep(5000); await page.getByTestId('card-001').click(); await onAir(projector, durations['001']); }
  await sleep(8000);
  await shot(projector, 'projector-liquid-motion-overlays');
  await shot(page, 'workstation-liquid-motion-overlays');
  measures.changes = [];
  let from = '001';
  for (const id of ['002', '016', '001', '002', '016', '001']) {
    const together = perLook[from] + perLook[id];
    from = id;
    await cue(id);
    const isReady = await chipState(id, 'ready', 30_000);
    await until(async () => (await projector.getByTestId('sc-output').getAttribute('data-next-artwork')) !== 'loading', 20_000);
    await sleep(1500);
    const change = await takeAndWatch(durations[id]);
    measures.changes.push({ to: id, cueReady: Boolean(isReady), expectedTogether: together, ...change });
    await sleep(3000);
    if (measures.changes.length <= 3 && id !== '001') await shot(projector, `projector-${names[id]}-overlays`);
  }
  check('six changes between the three environments with their overlays: cue ready, prepared video used', measures.changes.every((c) => c.cueReady && c.usedPrepared && c.arrivedAfterMs !== null), JSON.stringify(measures.changes.map((c) => [c.to, c.cueReady, c.usedPrepared, c.arrivedAfterMs])));
  check('…with no black frame and no stall over 150 ms on the projector', measures.changes.every((c) => c.darkest > 5 && c.worstDrawGapMs < 150), JSON.stringify(measures.changes.map((c) => [c.to, c.darkest, c.worstDrawGapMs])));
  check('…and every overlay of both presets is present together during each crossfade', measures.changes.every((c) => c.mostOverlaysAtOnce === c.expectedTogether), JSON.stringify(measures.changes.map((c) => [c.mostOverlaysAtOnce, c.expectedTogether])));

  const after = await fingerprintAll();
  check('all three masters are byte for byte unchanged', after.every((a, i) => a.sha === before[i].sha && a.size === before[i].size && a.mtime === before[i].mtime), after.map((a) => `${a.file.split('/').pop()} ${a.sha.slice(0, 12)}…`).join(' · '));
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (error) {
  check('the measurement ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
  await page?.screenshot({ path: join(SHOTS, 'bench-failure.jpg'), type: 'jpeg' }).catch(() => undefined);
} finally {
  await context?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'bench-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
writeFileSync(join(WORK, 'overlay-bench-results.json'), JSON.stringify({ passed, failed, measures, results, pageErrors }, null, 2));
console.log(`signal-control overlay bench: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
