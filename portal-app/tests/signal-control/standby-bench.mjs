// The three approved cinematic masters, registered through the Library interface, then next-cue preloading measured
// with the workstation and projector open: player counts, memory, processor, GPU, frame delivery, switch times.
// The show folder is the real one, handed to Chrome as a real directory handle (dropped on the page; the chooser window
// cannot be automated). It is only read. Headless Chrome on this Mac: these are not figures for a physical projector.
//   SC_SHOW_FOLDER, SC_WORK, SC_SHOTS, SC_LIBRARY_OUT (where to save the importable library file), SC_ARTWORK, SC_BASE
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const { SC_SHOW_FOLDER: FOLDER, SC_WORK: WORK, SC_SHOTS: SHOTS, SC_LIBRARY_OUT: LIBRARY_OUT } = process.env;
if (!FOLDER || !WORK || !SHOTS || !LIBRARY_OUT) throw new Error('Set SC_SHOW_FOLDER, SC_WORK, SC_SHOTS and SC_LIBRARY_OUT.');
const ARTWORK = process.env.SC_ARTWORK ?? join(homedir(), 'Movies', 'SignalControl_Media', 'artwork');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(WORK, { recursive: true });

const MASTERS = [
  { id: '001', file: 'LIQUID_MOTION/1129.mov' },
  { id: '002', file: 'SUBMERGED/SUBMERGED.mov' },
  { id: '016', file: 'NEO TOKYO/neotokyo.mov' },
];
const sha256 = (path) => new Promise((resolve, reject) => { const hash = createHash('sha256'); createReadStream(path).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex'))).on('error', reject); });
const fingerprintAll = async () => Promise.all(MASTERS.map(async (m) => { const path = join(FOLDER, m.file); return { file: m.file, sha: await sha256(path), size: statSync(path).size, mtime: statSync(path).mtimeMs }; }));

let passed = 0; let failed = 0;
const results = []; const measures = {};
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 20_000, step = 150) => { const end = Date.now() + timeout; let value; while (Date.now() < end) { value = await fn().catch(() => null); if (value) return value; await sleep(step); } return value; };
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };

const ids = await createIdentities(join(WORK, 'bench-manifest.json'));
const profile = join(WORK, `bench-profile-${ids.manifest.run}`);
const KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
let context; let page; let projector;
const pageErrors = [];

const launch = async (dir) => {
  context = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, acceptDownloads: true });
  await scopedStorage(context);
  await context.addInitScript(([k, v]) => { try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* blank page */ } }, [KEY, JSON.stringify(ids.identities.admin.session)]);
  await answerConfirms(context);
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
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

let shots = 0;
const shot = async (target, name) => { shots += 1; await sleep(400); await target.screenshot({ path: join(SHOTS, `${String(shots).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 86 }); };
const nav = (name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
const library = async () => { await page.goto(`${BASE}/signal-control/library`); await page.getByTestId('library-001').waitFor({ timeout: 60_000 }); await sleep(1500); };
const row = (id) => page.getByTestId(`library-${id}`);
const open = async (id) => { await row(id).waitFor(); if ((await row(id).getAttribute('data-open')) !== 'yes') await row(id).getByRole('button', { name: /^Manage / }).click(); return row(id); };
const statusOf = async (id) => (await page.getByTestId(`library-status-${id}`).textContent()) ?? '';
const numberOf = (name) => page.evaluate((wanted) => [...document.querySelectorAll('[data-testid="library-list"] > li')].find((r) => r.querySelector('h3')?.textContent.replace(/added here$/, '').endsWith(`— ${wanted}`))?.dataset.testid.slice(8) ?? null, name);
const addFromFolder = async (id, name, path) => {
  const list = (await open(id)).getByLabel(`Add a video from the linked folder to ${name}`);
  await list.focus();
  await until(async () => (await list.locator('option').count()) >= 4);
  await list.selectOption(path);
  await until(async () => (await row(id).getByTestId('variation').count()) === 1, 60_000);
};
const relabel = async (id, label) => { const input = row(id).getByTestId('variation').first().locator('.sc-var__label'); await input.fill(label); await input.press('Enter'); await sleep(800); };

/** Every video element of a program stage: which one is on top, and how many hold a source. */
const stage = (target) => target.evaluate(() => {
  const all = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
  const top = all.find((v) => v.style.zIndex === '2');
  return { players: all.filter((v) => v.getAttribute('src')).length, top: top ? { d: top.duration, t: top.currentTime, w: top.videoWidth, h: top.videoHeight, paused: top.paused, opacity: Number(getComputedStyle(top).opacity) } : null };
});
const near = (a, b) => Math.abs(a - b) < 0.5;
const onAir = (target, duration, timeout = 40_000) => until(async () => { const s = await stage(target); return s.top && near(s.top.d, duration) && !s.top.paused; }, timeout);
const chip = () => page.evaluate(() => { const el = document.querySelector('[data-testid="next-cue"]'); return el ? { state: el.dataset.state, preset: el.dataset.preset, preview: el.dataset.preview, projector: el.dataset.projector, source: el.dataset.source, title: el.title } : null; });
const cue = async (id) => { await page.getByTestId(`card-${id}`).click({ modifiers: ['Shift'] }); };
const chipState = (id, state, timeout = 30_000) => until(async () => { const c = await chip(); return c && c.preset === id && c.state === state; }, timeout, 100);

/** Watches the frames the top video presents, and how smoothly the window draws. */
const armFrames = (target) => target.evaluate(() => {
  window.__bench?.stop();
  const b = { shown: 0, span: 0, long: 0, worst: 0, drawn: 0, drawWorst: 0, start: performance.now(), quality: new Map() };
  let stopped = false; let last = -1; let lastShown = -1; let watching = null; let lastDraw = performance.now();
  const onFrame = (video) => (now, meta) => {
    if (stopped || video !== watching) return;
    // This callback runs at most once per redraw, so frames are counted from Chrome's own running total.
    if (last >= 0) { const gap = meta.expectedDisplayTime - last; if (gap > b.worst) b.worst = gap; if (gap > 100) b.long += 1; b.shown += meta.presentedFrames - lastShown; b.span += gap; }
    last = meta.expectedDisplayTime; lastShown = meta.presentedFrames;
    video.requestVideoFrameCallback(onFrame(video));
  };
  const loop = (now) => {
    if (stopped) return;
    b.drawn += 1; b.drawWorst = Math.max(b.drawWorst, now - lastDraw); lastDraw = now;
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
      return { framesShownPerSec: b.span ? Math.round((b.shown / b.span) * 10000) / 10 : null, worstCallbackGapMs: Math.round(b.worst), callbackGapsOver100: b.long, drawFps: Math.round(b.drawn / seconds), worstDrawGapMs: Math.round(b.drawWorst), decodedFrames: total, droppedFrames: dropped };
    },
  };
});
const readFrames = (target) => target.evaluate(() => window.__bench.read());

/** Memory and processor of every process of this Chrome, whole-Mac GPU use, and the macOS video decoder service. */
const resources = () => {
  const rows = execFileSync('ps', ['-axo', 'rss=,%cpu=,command='], { encoding: 'utf8', maxBuffer: 20_000_000 }).split('\n');
  const mine = rows.filter((r) => r.includes(`--user-data-dir=${profile}`)).map((r) => r.trim().split(/\s+/));
  const decoder = rows.filter((r) => /VTDecoderXPCService/.test(r)).map((r) => r.trim().split(/\s+/));
  let gpu = null;
  try { gpu = Number(/"Device Utilization %"=(\d+)/.exec(execFileSync('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], { encoding: 'utf8' }))?.[1] ?? NaN); } catch { /* not available */ }
  const sum = (list, at) => list.reduce((n, p) => n + Number(p[at]), 0);
  return { chromeMB: Math.round(sum(mine, 0) / 1024), chromeCpu: Math.round(sum(mine, 1)), decoderCpu: Math.round(sum(decoder, 1)), gpu };
};
/** Samples for a while; returns typical and peak figures, plus the most players seen in each window. */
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
  return {
    seconds: Math.round(ms / 1000), mostPlayers: players,
    chromeMB: { median: median(pick('chromeMB')), max: Math.max(...pick('chromeMB')) }, chromeCpu: { median: median(pick('chromeCpu')), max: Math.max(...pick('chromeCpu')) },
    decoderCpu: { median: median(pick('decoderCpu')) }, gpu: pick('gpu').length ? { median: median(pick('gpu')), max: Math.max(...pick('gpu')) } : null,
    workstation: await readFrames(page), projector: await readFrames(projector),
  };
};

/** Presses Take (or clicks the card) and times until the new video is visibly on top in each window. */
const timedSwitch = async (duration, act) => {
  const seen = (target) => target.evaluate((d) => new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 30_000);
    const poll = () => {
      const top = [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].find((v) => v.style.zIndex === '2');
      if (top && Math.abs(top.duration - d) < 0.5 && Number(getComputedStyle(top).opacity) > 0.01) { clearTimeout(timeout); resolve(Date.now()); } else requestAnimationFrame(poll);
    };
    poll();
  }), duration);
  /** Picture brightness as composited, every frame through the change: a black frame would show as a collapse. */
  const watch = (target) => target.evaluate(() => new Promise((resolve) => {
    const g = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true });
    const values = []; const start = performance.now();
    const tick = () => {
      g.fillStyle = '#000'; g.fillRect(0, 0, 32, 18); g.globalAlpha = 1;
      for (const v of [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].sort((x, y) => Number(x.style.zIndex || 0) - Number(y.style.zIndex || 0))) {
        const alpha = Number(getComputedStyle(v).opacity); if (alpha > 0 && v.readyState >= 2) { g.globalAlpha = alpha; g.drawImage(v, 0, 0, 32, 18); }
      }
      g.globalAlpha = 1;
      const d = g.getImageData(0, 0, 32, 18).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      values.push(sum / (d.length / 4));
      if (performance.now() - start < 6000) requestAnimationFrame(tick); else resolve({ samples: values.length, darkest: Math.round(Math.min(...values) * 10) / 10 });
    };
    requestAnimationFrame(tick);
  }));
  const waits = [seen(page), seen(projector)];
  const light = watch(projector);
  await sleep(150);
  const at = Date.now();
  await act();
  const [a, b] = await Promise.all(waits);
  return { workstationMs: a === null ? null : a - at, projectorMs: b === null ? null : b - at, darkest: (await light).darkest };
};

const setMode = async (value) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel('Next-cue preloading').selectOption(value);
  await page.locator('.sc-dialog').getByRole('button', { name: 'Close', exact: true }).click();
};

try {
  const before = await fingerprintAll();
  measures.masters = before.map((m) => ({ file: m.file, bytes: m.size, sha256: m.sha }));
  await launch(profile);

  // ============================================================ B.2: registration through the Library, nothing typed into code
  await library();
  if (existsSync(join(ARTWORK, '001.jpg'))) {
    await page.getByTestId('artwork-files').setInputFiles(readdirSync(ARTWORK).filter((n) => /^\d{3}\.jpg$/.test(n)).map((n) => join(ARTWORK, n)));
    await until(async () => (await page.locator('[data-testid="library-list"] .sc-lib__thumb img').count()) >= 15);
  }
  await chooseFolder(FOLDER);
  await page.getByTestId('folder-link').click();
  await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000);
  check('one linked show folder; SC-001 Liquid Motion is recognised in it as the verified master', await until(async () => /Video ready · verified master · original file in the linked folder/.test(await statusOf('001')), 60_000), await statusOf('001'));
  await addFromFolder('002', 'Submerged', 'SUBMERGED/SUBMERGED.mov');
  await relabel('002', 'SUBMERGED');
  check('SC-002 Submerged gets its video from the show folder', /Video ready · “SUBMERGED” · operator-supplied · original file in the linked folder/.test(await statusOf('002')), await statusOf('002'));
  await page.getByTestId('add-preset').click();
  await page.getByLabel('New preset name').fill('Neo Tokyo');
  await page.getByTestId('create-preset').click();
  const neo = await until(() => numberOf('Neo Tokyo'));
  await addFromFolder(neo, 'Neo Tokyo', 'NEO TOKYO/neotokyo.mov');
  await relabel(neo, 'SQUADRON');
  check('SC-016 Neo Tokyo is created as preset 016, with the variation SQUADRON; the original fifteen keep their numbers', neo === '016' && /Video ready · “SQUADRON”/.test(await statusOf('016')) && (await page.locator('[data-testid="library-list"] > li').count()) === 16, `${neo}: ${await statusOf(neo)}`);
  await until(async () => (await row('016').locator('[data-testid="variation"] .sc-var__thumb img').count()) === 1, 60_000);
  await row('016').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shot(page, 'registered-neo-tokyo-squadron');
  await (await open('002')).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shot(page, 'registered-submerged');

  // an importable library file with ONLY the two registrations, so a merge touches no other preset
  const download = page.waitForEvent('download');
  await page.getByTestId('library-export').click();
  const exported = join(WORK, 'full-library.json');
  await (await download).saveAs(exported);
  const full = JSON.parse(readFileSync(exported, 'utf8'));
  const keep = full.presets.filter((p) => p.presetId === '002' || p.presetId === '016');
  const art = Object.fromEntries(Object.entries(full.artwork).filter(([k]) => k === '002' || k === '016' || keep.some((p) => p.variations.some((v) => k === `var-${v.id}`))));
  mkdirSync(dirname(LIBRARY_OUT), { recursive: true });
  writeFileSync(LIBRARY_OUT, `${JSON.stringify({ ...full, presets: keep, looks: {}, artwork: art }, null, 1)}\n`);
  check('an importable library file is saved holding only SC-002 and SC-016, by relative path', keep.length === 2 && keep.every((p) => p.variations[0].source.kind === 'folder') && !/\/Users\//.test(readFileSync(LIBRARY_OUT, 'utf8')), keep.map((p) => `${p.presetId}: ${p.variations[0].source.path}`).join(' · '));

  // prove the file works the way the operator will use it: a new, empty profile; link the folder; import the file
  await context.close();
  const second = join(WORK, `bench-second-${ids.manifest.run}`);
  await launch(second);
  await library();
  await chooseFolder(FOLDER);
  await page.getByTestId('folder-link').click();
  await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000);
  await page.getByTestId('library-import').setInputFiles(LIBRARY_OUT);
  await page.getByTestId('import-apply').click();
  check('in a fresh Chrome profile: link the show folder, import that file, and all three presets are ready', await until(async () => /Video ready/.test(await statusOf('001')) && /“SUBMERGED”/.test(await statusOf('002')) && /Video ready · “SQUADRON”/.test(await statusOf('016')), 60_000), `${await statusOf('002')} | ${await statusOf('016').catch(() => '')}`);
  await context.close();
  rmSync(second, { recursive: true, force: true });
  await launch(profile);
  await library();
  const permission = await page.evaluate(() => new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control')); r.onsuccess = () => { const get = r.result.transaction('links').objectStore('links').get('folder'); get.onsuccess = async () => { r.result.close(); resolve(await get.result.handle.queryPermission({ mode: 'read' })); }; }; }));
  measures.folderPermissionAfterRestart = permission;
  if (permission !== 'granted') { await chooseFolder(FOLDER); await page.getByTestId('folder-link').click(); await until(async () => /Linked: “/.test(await page.getByTestId('folder-state').innerText()), 90_000); }
  check('after restarting Chrome the registrations are intact (the folder was confirmed again where Chrome asked)', await until(async () => /Video ready/.test(await statusOf('016')) && /Video ready/.test(await statusOf('001')), 60_000), `Chrome reported “${permission}”`);

  const durations = {};
  for (const id of ['001', '002', '016']) durations[id] = Number((await page.evaluate((i) => new Promise((resolve) => { const r = indexedDB.open(window.scName('signal-control-library')); r.onsuccess = () => { const get = r.result.transaction('entries').objectStore('entries').get(i); get.onsuccess = () => { r.result.close(); resolve(get.result?.variations?.[0]?.durationSec ?? 0); }; }; }), id)) || 294.433333);
  measures.durations = durations;
  const decoding = await page.evaluate(() => navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType: 'video/mp4; codecs="avc1.640032"', width: 1934, height: 1080, bitrate: 12_100_000, framerate: 30 } }));
  measures.decodingInfo = { supported: decoding.supported, smooth: decoding.smooth, powerEfficient: decoding.powerEfficient };

  // ============================================================ resources by player limit, workstation + projector
  await nav('Performance');
  await page.getByTestId('card-001').click();
  await onAir(page, durations['001']);
  const popup = context.waitForEvent('page', { timeout: 20_000 });
  await page.getByTestId('open-projector').click();
  projector = await popup;
  await projector.setViewportSize({ width: 1920, height: 1080 });
  await onAir(projector, durations['001']);
  await sleep(8000);
  measures.resources = {};
  for (const mode of ['off', 'two', 'three']) {
    await setMode(mode);
    await nav('Performance');
    if ((await chip())?.preset !== '016') await cue('016');
    const expectReady = mode === 'off' ? 'off' : 'ready';
    check(`[${mode}] the cued preset shows “${expectReady}” for the preview and the projector`, await chipState('016', expectReady, 30_000), JSON.stringify(await chip()));
    if (mode === 'three') await shot(page, 'cue-ready');
    await page.locator('input[aria-label="Playback position"]').fill('40');
    await sleep(6000);
    const steady = await measureFor(40_000);
    // through the master's loop crossfade with the next cue held: the busiest moment
    await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(durations['001'] - 12)));
    await sleep(1500);
    const loop = await measureFor(18_000);
    const afterLoop = await until(async () => { const s = await stage(projector); return s.top && s.top.t < 40 && !s.top.paused; }, 20_000);
    const readyAgain = await chipState('016', expectReady, 30_000);
    measures.resources[mode] = { steady, loop };
    const expected = mode === 'off' ? 2 : mode === 'two' ? 2 : 3;
    check(`[${mode}] never more than ${expected} players in either window`, Math.max(steady.mostPlayers.workstation, steady.mostPlayers.projector, loop.mostPlayers.workstation, loop.mostPlayers.projector) <= expected, JSON.stringify({ steady: steady.mostPlayers, loop: loop.mostPlayers }));
    check(`[${mode}] the master loops through with no frame gap over 100 ms on the projector`, afterLoop && loop.projector.callbackGapsOver100 === 0, JSON.stringify(loop.projector));
    check(`[${mode}] after the loop the cue is “${expectReady}” again`, readyAgain, JSON.stringify(await chip()));
  }

  // releasing: clear the cue and watch players and memory go back
  await setMode('three');
  await nav('Performance');
  if (!(await chip())) await cue('016');
  await chipState('016', 'ready');
  await sleep(4000);
  const held = { ...resources(), players: [(await stage(page)).players, (await stage(projector)).players] };
  await page.getByTestId('next-clear').click();
  const released = await until(async () => (await stage(page)).players === 1 && (await stage(projector)).players === 1, 10_000);
  await sleep(6000);
  const freed = { ...resources(), players: [(await stage(page)).players, (await stage(projector)).players] };
  measures.release = { held, freed };
  check('clearing the cue releases its player in both windows', released && (await chip()) === null, JSON.stringify(measures.release));

  // ============================================================ switch times: preloaded against loading on demand
  const order = ['002', '016', '001', '002', '016', '001'];
  measures.switches = {};
  for (const mode of ['off', 'two', 'three']) {
    await setMode(mode);
    await nav('Performance');
    if (!near((await stage(page)).top.d, durations['001'])) { await page.getByTestId('card-001').click(); await onAir(projector, durations['001']); await sleep(6000); }
    const list = [];
    for (const id of order) {
      await cue(id);
      await chipState(id, mode === 'off' ? 'off' : 'ready', 30_000);
      await sleep(1200);
      const timing = await timedSwitch(durations[id], () => page.getByTestId('next-take').click());
      await sleep(1000);
      const deck = await projector.evaluate(() => [...document.querySelectorAll('.sc-stage .sc-deck__videos video')].length);
      const how = { workstation: await page.getByTestId('program-status').getAttribute('data-last-switch'), projector: await projector.getByTestId('sc-output').getAttribute('data-last-switch') };
      list.push({ id, ...timing, projectorElementsAfter: deck, how });
    }
    measures.switches[mode] = { list, medianProjectorMs: median(list.map((x) => x.projectorMs).filter((v) => v !== null)), maxProjectorMs: Math.max(...list.map((x) => x.projectorMs ?? 99999)), darkest: Math.min(...list.map((x) => x.darkest)) };
    const prepared = list.filter((x) => x.how.workstation?.startsWith('preloaded') && x.how.projector?.startsWith('preloaded')).length;
    measures.switches[mode].usedPrepared = prepared;
    check(`[${mode}] ${mode === 'off' ? 'nothing was prepared in advance' : 'all six changes used the prepared player in both windows'}`, prepared === (mode === 'off' ? 0 : 6), `${prepared} of 6; ${list.map((x) => x.how.projector?.split(' ').slice(0, 2).join(' ')).join(', ')}`);
    check(`[${mode}] six changes between the three masters all reach the projector, with no black frame`, list.every((x) => x.projectorMs !== null && x.workstationMs !== null) && measures.switches[mode].darkest > 6, `projector median ${measures.switches[mode].medianProjectorMs} ms, slowest ${measures.switches[mode].maxProjectorMs} ms, darkest picture ${measures.switches[mode].darkest}`);
  }

  // three players with a busy effects chain, the heaviest case this rig can make
  await nav('Engine');
  await page.getByTestId('engine-tab-fx').click();
  for (const [fx, name] of [['rgbsplit', 'RGB separation'], ['hue', 'Hue shift'], ['bloom', 'Bloom'], ['scanlines', 'Scanlines'], ['vignette', 'Vignette'], ['feedback', 'Feedback trails']]) {
    await page.getByTestId(`fx-${fx}`).getByLabel(`Enable ${name}`).setChecked(true);
    await page.locator(`input[aria-label="${name} intensity"]`).first().fill('0.45');
  }
  await setMode('three');
  await nav('Performance');
  if (!near((await stage(page)).top.d, durations['001'])) { await page.getByTestId('card-001').click(); await onAir(projector, durations['001']); }
  await cue('002');
  await chipState('002', 'ready');
  await page.locator('input[aria-label="Playback position"]').fill(String(Math.floor(durations['001'] - 14)));
  await sleep(1500);
  measures.heaviest = await measureFor(22_000);
  const fxState = await projector.getByTestId('fx-canvas').evaluate((c) => ({ active: c.dataset.active, passes: Number(c.dataset.passes), level: Number(c.dataset.level), losses: Number(c.dataset.losses) }));
  measures.heaviest.projectorFx = fxState;
  check('three players, two windows and six effects through a loop: no GPU reset, and the projector video keeps up', fxState.losses === 0 && measures.heaviest.projector.callbackGapsOver100 === 0, JSON.stringify({ projector: measures.heaviest.projector, fx: fxState }));

  const after = await fingerprintAll();
  check('all three masters are byte for byte unchanged', after.every((a, i) => a.sha === before[i].sha && a.size === before[i].size && a.mtime === before[i].mtime), after.map((a) => `${a.file.split('/').pop()} ${a.sha.slice(0, 12)}…`).join(' · '));
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (error) {
  check('the measurement ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
  await page?.screenshot({ path: join(SHOTS, 'failure.jpg'), type: 'jpeg' }).catch(() => undefined);
} finally {
  await context?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'bench-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
writeFileSync(join(WORK, 'bench-results.json'), JSON.stringify({ passed, failed, measures, results, pageErrors }, null, 2));
console.log(`signal-control standby bench: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
