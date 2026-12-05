// Long-run reliability test in a REAL, headed Google Chrome (background throttling and occlusion handling as a user
// gets them), playing the untouched original master from where it lives, with a separate projector window, a stack of
// effects and overlays, and scripted disturbances. It samples both windows, memory, CPU and GPU every 30 s.
//   node --env-file=<.env.integration> tests/signal-control/soak.mjs [minutes]     (env as for e2e.mjs)
// SC_DJAY=1 also launches djay Pro and brings it to the front for part of the run (and quits it only if it started it).
// The audio input is Chrome's fake capture device playing a test file: this is NOT a real djay audio feed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentities, destroy, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { launchRealChrome, processTotals, setFiles, setWindow } from './real-chrome.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const WORK = process.env.SC_WORK ?? join(tmpdir(), 'sc5-soak');
const FIXTURES = process.env.SC_FIXTURES ?? join(tmpdir(), 'sc5-fixtures');
const MASTER = process.env.SC_MASTER;
if (!MASTER) throw new Error('Set SC_MASTER to the original Liquid Motion master on this machine (it is not in the repository).');
const minutes = Number(process.argv[2] ?? 120);
const withDjay = process.env.SC_DJAY === '1';
mkdirSync(WORK, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const samples = [];
const events = [];
const seams = [];
const pageErrors = [];
const started = { at: 0 };
const minute = () => +((Date.now() - started.at) / 60000).toFixed(2);
const note = (what, detail = {}) => { events.push({ minute: started.at ? minute() : 0, what, ...detail }); console.log(`m${started.at ? minute() : 0} EVENT ${what} ${Object.keys(detail).length ? JSON.stringify(detail) : ''}`); };
const until = async (fn, timeout = 15_000, step = 200) => { const end = Date.now() + timeout; let v; while (Date.now() < end) { v = await fn().catch(() => false); if (v) return v; await sleep(step); } return v; };

const shell = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { return ''; } };
const gpuPercent = () => { const found = /"Device Utilization %"=(\d+)/.exec(shell('ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])); return found ? Number(found[1]) : null; };
const djayProcesses = () => shell('ps', ['-axo', 'pid=,rss=,%cpu=,command=']).split('\n').filter((l) => /\/djay[^/]*\.app\/Contents\/MacOS\//i.test(l)).map((l) => { const [pid, rss, cpu] = l.trim().split(/\s+/); return { pid: Number(pid), rssMB: Math.round(rss / 1024), cpu: Number(cpu) }; });
const djayApp = () => shell('ls', ['/Applications']).split('\n').find((n) => /^djay.*\.app$/i.test(n)) ?? null;

const ids = await createIdentities(join(WORK, 'soak-manifest.json'));
const profile = join(WORK, `soak-profile-${ids.manifest.run}`);
let chrome = null;
let launchedDjay = false;
let summary = null;

/** Frame timing from the browser's own video-frame metadata, and every-animation-frame intervals. */
const watch = (page) => page.evaluate(() => {
  const host = document.querySelector('.sc-deck');
  const stats = { frames: 0, maxGapMs: 0, over100: 0, last: null, rafs: 0, gapLog: [], anyLast: null, anyMaxGapMs: 0, anyOver100: 0, anyGapLog: [] };
  window.__soak = stats;
  // The gap log used to read visibility when the gap ENDED, i.e. after the window was shown again. Record when it was hidden.
  stats.hiddenSince = document.visibilityState === 'hidden' ? [{ from: Date.now(), to: null }] : [];
  document.addEventListener('visibilitychange', () => { const open = stats.hiddenSince[stats.hiddenSince.length - 1]; if (document.visibilityState === 'hidden') stats.hiddenSince.push({ from: Date.now(), to: null }); else if (open && open.to === null) open.to = Date.now(); });
  const hooked = new WeakSet();
  const hook = (v) => {
    if (hooked.has(v)) return;
    hooked.add(v);
    const tick = (_, meta) => {
      // The picture the audience sees is the video(s) with any opacity, not only the one on top: during a loop handover or crossfade the old one keeps presenting while the new one starts.
      // Count the gap between ANY visible video's consecutive presented frames, beside the top-only figure below.
      if (Number(getComputedStyle(v).opacity) > 0.01) {
        const ta = meta.expectedDisplayTime;
        if (stats.anyLast !== null && ta > stats.anyLast) { const g = ta - stats.anyLast; stats.anyMaxGapMs = Math.max(stats.anyMaxGapMs, g); if (g > 100) { stats.anyOver100 += 1; if (stats.anyGapLog.length < 400) stats.anyGapLog.push({ at: Date.now(), ms: Math.round(g), videoTime: +meta.mediaTime.toFixed(1) }); } }
        if (stats.anyLast === null || ta > stats.anyLast) stats.anyLast = ta;
      }
      // Only the picture on top counts: during a dissolve two videos present frames.
      if (v.style.zIndex === '2') {
        const t = meta.expectedDisplayTime;
        if (stats.last !== null && t > stats.last) {
          const gap = t - stats.last;
          stats.maxGapMs = Math.max(stats.maxGapMs, gap);
          if (gap > 100) { stats.over100 += 1; if (stats.gapLog.length < 400) stats.gapLog.push({ at: Date.now(), ms: Math.round(gap), videoTime: +meta.mediaTime.toFixed(1), visible: !stats.hiddenSince.some((h) => h.to === null ? true : h.to >= Date.now() - gap) && document.visibilityState === 'visible', hiddenDuringGap: stats.hiddenSince.some((h) => (h.to ?? Date.now()) >= Date.now() - gap) }); }
        }
        stats.last = t;
        stats.frames += 1;
      }
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  };
  new MutationObserver(() => host.querySelectorAll('video').forEach(hook)).observe(host, { childList: true, subtree: true });
  host.querySelectorAll('video').forEach(hook);
  const raf = () => { stats.rafs += 1; requestAnimationFrame(raf); };
  requestAnimationFrame(raf);
});

const pageState = (page) => page.evaluate(() => {
  const videos = [...document.querySelectorAll('.sc-deck video')];
  const top = videos.find((v) => v.style.zIndex === '2');
  const q = top?.getVideoPlaybackQuality();
  const fx = document.querySelector('[data-testid="fx-canvas"]')?.dataset ?? {};
  return {
    at: Date.now(), visible: document.visibilityState === 'visible', time: top?.currentTime ?? null, paused: top?.paused ?? null, width: top?.videoWidth ?? null,
    videoElements: document.querySelectorAll('.sc-deck video').length, dropped: q?.droppedVideoFrames ?? null, total: q?.totalVideoFrames ?? null,
    frames: window.__soak?.frames ?? 0, rafs: window.__soak?.rafs ?? 0, maxGapMs: Math.round(window.__soak?.maxGapMs ?? 0), over100: window.__soak?.over100 ?? 0, anyMaxGapMs: Math.round(window.__soak?.anyMaxGapMs ?? 0), anyOver100: window.__soak?.anyOver100 ?? 0,
    fxActive: fx.active === 'on', fxPasses: Number(fx.passes ?? 0), fxLevel: Number(fx.level ?? 0), fxExternal: fx.external === 'yes', fxFrameMs: Number(fx.frameMs || 0), fxFailed: fx.failed ?? '', fxLosses: Number(fx.losses ?? 0),
    domNodes: document.getElementsByTagName('*').length,
    // The blackout state itself (not inferred from effects or dropped frames): effective, the operator's, and the show's scheduled one.
    blackout: document.querySelector('[data-testid="program-stage"]')?.dataset.blackout ?? 'n/a', blackoutOperator: document.querySelector('[data-testid="program-stage"]')?.dataset.blackoutOperator ?? 'n/a', blackoutShow: document.querySelector('[data-testid="program-stage"]')?.dataset.blackoutShow ?? 'n/a',
  };
});

async function heap(session) {
  await session.send('HeapProfiler.collectGarbage');
  const { metrics } = await session.send('Performance.getMetrics');
  return +(metrics.find((m) => m.name === 'JSHeapUsedSize').value / 1e6).toFixed(1);
}

/** The loop boundary as the PROJECTOR composites it: luminance every animation frame while the pass changes over. */
const seamProbe = (page) => page.evaluate(() => new Promise((resolve) => {
  const canvas = new OffscreenCanvas(96, 54);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const fx = document.querySelector('[data-testid="fx-canvas"]');
  const lumas = []; let wrapped = false; let previous = null; let maxElements = 0; const startedAt = performance.now();
  // A second, independent measurement: the frames the effect canvas actually presents (not a read inside a frame).
  const second = new OffscreenCanvas(96, 54).getContext('2d', { willReadFrequently: true });
  const mirror = document.createElement('video'); mirror.muted = true; mirror.style.cssText = 'position:fixed;left:0;top:0;width:96px;height:54px;opacity:0.01;z-index:99';
  mirror.srcObject = fx.captureStream(); document.body.appendChild(mirror); void mirror.play();
  const presented = []; let done = false;
  const onFrame = () => {
    if (done) return;
    if (fx.dataset.active === 'on') { second.fillStyle = '#000'; second.fillRect(0, 0, 96, 54); second.drawImage(mirror, 0, 0, 96, 54); const p = second.getImageData(0, 0, 96, 54).data; let s = 0; for (let i = 0; i < p.length; i += 4) s += 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]; presented.push(s / (p.length / 4)); }
    mirror.requestVideoFrameCallback(onFrame);
  };
  mirror.requestVideoFrameCallback(onFrame);
  const darkReads = [];
  const tick = () => {
    const videos = [...document.querySelectorAll('.sc-deck video')].sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
    maxElements = Math.max(maxElements, videos.length);
    g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, 96, 54);
    if (fx.dataset.active === 'on') g.drawImage(fx, 0, 0, 96, 54);
    else for (const v of videos) { const a = Number(getComputedStyle(v).opacity); if (a > 0 && v.readyState >= 2) { g.globalAlpha = a; g.drawImage(v, 0, 0, 96, 54); } }
    const d = g.getImageData(0, 0, 96, 54).data;
    let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    lumas.push(sum / (d.length / 4));
    if (lumas.at(-1) < 8 && darkReads.length < 6) darkReads.push({ index: lumas.length - 1, ms: Math.round(performance.now() - startedAt), effectCanvas: fx.dataset.active, passes: fx.dataset.passes });
    const t = videos.at(-1)?.currentTime ?? 0;
    if (previous !== null && t < previous - 100) wrapped = true;
    previous = t;
    if (performance.now() - startedAt < 11_000) requestAnimationFrame(tick);
    else { done = true; mirror.srcObject.getTracks().forEach((track) => track.stop()); mirror.pause(); mirror.srcObject = null; mirror.remove(); const shown = presented.slice(3); const mean = lumas.reduce((a, b) => a + b, 0) / lumas.length; resolve({ darkReads, darkReadCount: lumas.filter((v) => v < 8).length, presentedFrames: shown.length, presentedMin: shown.length ? +Math.min(...shown).toFixed(1) : null, presentedBlack: shown.filter((v) => v < 8).length, wrapped, samples: lumas.length, minLuma: +Math.min(...lumas).toFixed(1), meanLuma: +mean.toFixed(1), maxElements, largestStep: +Math.max(...lumas.slice(1).map((v, i) => Math.abs(v - lumas[i]))).toFixed(1), fx: fx.dataset.active === 'on' }); }
  };
  requestAnimationFrame(tick);
}));

try {
  // The audio service sandbox would stop Chrome reading the test sound file (the capture would be silent). It is
  // switched off in this throw-away test profile only.
  chrome = await launchRealChrome({ profile, port: 9341, extraArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(FIXTURES, 'audio-bands.wav')}`, '--disable-features=AudioServiceSandbox,CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows'] });
  // (The last two keep Chrome from treating a window covered by the owner's OWN programs as hidden and freezing it, which stopped an earlier run's projector after five minutes. They mean this run does
  //  not measure how a covered window is throttled; the deliberate minimised phase still does, because a minimised window really is hidden.)
  const { context } = chrome;
  await context.addInitScript(([k, v]) => {
    try { if (!sessionStorage.getItem('sc-seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('sc-seeded', '1'); } } catch { /* about:blank */ }
    const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    if (original) { window.__streams = []; navigator.mediaDevices.getUserMedia = async (c) => { const s = await original(c); window.__streams.push(s); return s; }; }
  }, [`sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`, JSON.stringify(ids.identities.admin.session)]);
  const host = await context.newPage();
  for (const other of context.pages()) if (other !== host) await other.close().catch(() => undefined);
  host.on('dialog', (d) => void d.accept().catch(() => undefined));
  host.on('pageerror', (e) => pageErrors.push(`workstation: ${e.message}`));
  await host.goto(`${BASE}/signal-control/library`);
  await host.getByTestId('library-status-001').waitFor({ timeout: 60_000 });
  const nav = (name) => host.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
  const tab = async (id) => { await nav('Engine'); await host.getByTestId(`engine-tab-${id}`).click(); };
  const setRange = (label, value) => host.locator(`input[type="range"][aria-label="${label}"]`).first().fill(String(value));

  // The ORIGINAL master, read from where it is (no copy, no conversion).
  await setFiles(host, '[data-testid="play-file-001"]', [MASTER]);
  if (!await until(async () => /Video ready .* chosen file, this session only/.test(await host.getByTestId('library-status-001').innerText()), 60_000)) throw new Error('the original master did not load');
  await host.getByTestId('library-002').getByRole('button', { name: /^Manage / }).click();
  await setFiles(host, '[data-testid="import-002"]', [join(FIXTURES, 'test-clip-a.mp4')]);
  await until(async () => /Video ready/.test(await host.getByTestId('library-status-002').innerText()), 60_000);
  await nav('Performance');
  await host.getByTestId('card-001').click();

  // A deliberately heavy but realistic look: ten effects, audio-linked, plus four overlays.
  await tab('fx');
  const NAMES = { ripple: 'Liquid ripple', freqcolor: 'Frequency colour', exposure: 'Exposure pulse', rgbsplit: 'RGB separation', hue: 'Hue shift', bloom: 'Bloom', scanlines: 'Scanlines', grain: 'Film grain', vignette: 'Vignette', particles: 'Particle field' };
  for (const [id, name] of Object.entries(NAMES)) {
    await host.getByTestId(`fx-${id}`).getByLabel(`Enable ${name}`).setChecked(true);
    if (!['ripple', 'freqcolor', 'exposure'].includes(id)) await setRange(`${name} intensity`, 0.45);
  }
  if (process.env.SC_PERF_SET) { // SC_PERF_SET='{"maxHeight":720,"targetFps":30,"auto":true}': the EXISTING performance budget controls, set before the windows are arranged
    const set = JSON.parse(process.env.SC_PERF_SET);
    if (set.maxHeight) await host.getByLabel('Maximum effect resolution').selectOption(String(set.maxHeight));
    if (set.targetFps) await host.getByLabel('Frame rate target').selectOption(String(set.targetFps));
    if (set.auto !== undefined) await host.getByLabel('Reduce effect quality automatically').setChecked(Boolean(set.auto));
    if (set.previewHeight) await host.getByLabel('Workstation preview resolution').selectOption(String(set.previewHeight));
    note('performance budget set for this trial', set);
  }
  await tab('overlays');
  for (const kind of ['text', 'hud', 'atmosphere', 'shape']) await host.getByTestId(`overlay-add-${kind}`).click();
  await tab('audio');
  await host.getByTestId('audio-start').click();
  await until(async () => /LISTENING/.test(await host.getByTestId('audio-state').innerText()), 15_000);
  await tab('diagnostics');
  await host.getByTestId('log-start').click();
  await nav('Performance');

  const popup = context.waitForEvent('page', { timeout: 30_000 });
  await host.getByTestId('open-projector').click();
  const out = await popup;
  out.on('pageerror', (e) => pageErrors.push(`projector: ${e.message}`));
  if (!await until(async () => (await pageState(out)).width === 1934, 60_000)) throw new Error('the projector did not show the master');
  const screen = await host.evaluate(() => ({ w: window.screen.availWidth, h: window.screen.availHeight, dpr: window.devicePixelRatio }));
  // One display only: side by side stands in for "workstation here, projector there".
  const half = Math.floor(screen.w / 2);
  const layout = async () => { await host.bringToFront().catch(() => undefined); await out.bringToFront().catch(() => undefined); await setWindow(host, { windowState: 'normal' }); await setWindow(host, { left: 0, top: 0, width: half, height: screen.h }); await setWindow(out, { left: half, top: 0, width: screen.w - half, height: screen.h }); };
  await layout();
  await sleep(6000);
  await watch(host);
  await watch(out);
  const sessions = { host: await context.newCDPSession(host), out: await context.newCDPSession(out) };
  for (const s of Object.values(sessions)) await s.send('Performance.enable');
  const allTen = await until(async () => (await pageState(out)).fxPasses === 10, 45_000, 500);
  started.at = Date.now();
  note('run started', { screen, minutes, djayRequested: withDjay, audio: 'Chrome fake capture device (test file)', audioDrivesTheLinkedEffects: Boolean(allTen), master: 'original 1129.mov via Play from file' });

  /** Is this window really being throttled as a hidden one? A 10 ms timer tells. */
  const timerRate = (page) => page.evaluate(() => new Promise((resolve) => { let n = 0; const id = setInterval(() => { n += 1; }, 10); setTimeout(() => { clearInterval(id); resolve(+(n / 4).toFixed(1)); }, 4000); }));

  // ---------------- the schedule, as fractions of the run so that short trials exercise everything too
  const phases = [
    { from: 0, name: 'both windows visible, side by side', enter: layout },
    { from: 0.15, name: 'workstation minimised, projector visible', enter: async () => { await setWindow(host, { windowState: 'minimized' }); await sleep(3000); note('throttle check', { workstationTimerHz: await timerRate(host), projectorTimerHz: await timerRate(out), workstationVisible: (await pageState(host)).visible, projectorVisible: (await pageState(out)).visible }); } },
    { from: 0.40, name: 'projector fullscreen (workstation covered)', enter: async () => { await layout(); await setWindow(out, { windowState: 'fullscreen' }); await sleep(4000); note('throttle check', { workstationTimerHz: await timerRate(host), projectorTimerHz: await timerRate(out), workstationVisible: (await pageState(host)).visible, projectorVisible: (await pageState(out)).visible }); } },
    ...(withDjay ? [{ from: 0.60, name: 'djay Pro launched and in the foreground', enter: async () => {
      await setWindow(out, { windowState: 'normal' }).catch(() => undefined); await layout();
      const app = djayApp();
      if (!app) { note('djay not installed: phase runs without it'); return; }
      if (!djayProcesses().length) launchedDjay = true;
      shell('open', ['-a', `/Applications/${app}`]);
      await sleep(25_000);
      note('djay state', { app, running: djayProcesses().length > 0, launchedByThisTest: launchedDjay, workstationVisible: (await pageState(host)).visible, projectorVisible: (await pageState(out)).visible });
    } }] : []),
    { from: 0.85, name: 'both windows visible again', enter: async () => { await layout(); await host.bringToFront(); } },
  ];

  const disturbances = {
    async switching() {
      for (const id of ['002', '001', '002', '001', '002', '001']) { await host.evaluate((x) => document.querySelector(`[data-testid="rail-${x}"]`)?.click(), id); await sleep(7000); }
      const s = await pageState(out);
      note('media switching: six crossfades', { projectorWidth: s.width, projectorPlaying: !s.paused, videoElements: s.videoElements });
    },
    async bypass() {
      await host.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click());
      const off = await until(async () => !(await pageState(out)).fxActive, 5000, 100);
      await sleep(8000);
      await host.evaluate(() => document.querySelector('[data-testid="fx-quick-bypass"]')?.click());
      const on = await until(async () => (await pageState(out)).fxActive, 8000, 100);
      note('global bypass and restore', { projectorWentPlain: Boolean(off), projectorEffectsReturned: Boolean(on) });
    },
    async blackout() {
      await host.evaluate(() => document.querySelector('[data-testid="blackout"]')?.click());
      const dark = await until(async () => (await out.evaluate(() => document.querySelector('[data-testid="program-stage"]').dataset.blackout)) === 'on', 5000, 100);
      await sleep(5000);
      await host.evaluate(() => document.querySelector('[data-testid="blackout"]')?.click());
      const restored = await until(async () => (await out.evaluate(() => document.querySelector('[data-testid="program-stage"]').dataset.blackout)) === 'off', 5000, 100);
      note('emergency blackout and restore', { projectorBlacked: Boolean(dark), restored: Boolean(restored) });
    },
    async audio() {
      const before = (await pageState(out)).time;
      if (!(await host.evaluate(() => Boolean(window.__streams?.length)))) { await tab('audio'); await host.getByTestId('audio-start').click().catch(() => undefined); await sleep(3000); } // after a page restart no input is open yet
      await host.evaluate(() => window.__streams?.at(-1)?.getAudioTracks()[0].dispatchEvent(new Event('ended')));
      await sleep(12_000);
      const streams = await host.evaluate(() => ({ count: window.__streams?.length ?? 0, live: window.__streams?.at(-1)?.getAudioTracks()[0]?.readyState ?? 'none' }));
      note('audio input interrupted (simulated) and recovered', { newStreamOpened: streams.count > 1 && streams.live === 'live', projectorKeptPlaying: (await pageState(out)).time !== before });
    },
    async network() {
      const set = async (offline) => { for (const s of Object.values(sessions)) await s.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => undefined); };
      await context.setOffline(true).catch(() => undefined); await set(true);
      const a = await pageState(out);
      await sleep(90_000);
      const b = await pageState(out);
      const reallyOffline = await host.evaluate(() => !navigator.onLine);
      await context.setOffline(false).catch(() => undefined); await set(false);
      note('network interruption, 90 s', { browserReportedOffline: reallyOffline, projectorPlaying: !b.paused, projectorFramesDuring: b.frames - a.frames });
    },
    // ---- SC_RC=1 only: the release-candidate additions (a real-time show, a restart with recovery, the Director). SC_DEMO_SHOW is the show file to import.
    async showStart() {
      await tab('shows');
      await host.getByTestId('show-import').setInputFiles(process.env.SC_DEMO_SHOW);
      await until(async () => (await host.getByTestId('show-name').count()) > 0, 10_000, 200);
      await host.getByTestId('show-mode-hybrid').check(); await host.getByTestId('show-loop-show').check(); await host.getByTestId('show-start').click(); await sleep(3000);
      note('show started (Hybrid, looping)', { state: await host.getByTestId('show-state').innerText(), cue: await host.getByTestId('show-cue').innerText(), problems: await host.getByTestId('show-checks').innerText().then((t) => t.slice(0, 160)).catch(() => '') });
      await nav('Performance');
    },
    async recovery() {
      // A restart of the workstation page while the show runs: the show must come back PAUSED at its saved position and start nothing by itself.
      await tab('shows'); const before = await host.getByTestId('show-elapsed').innerText().catch(() => ''); await sleep(6000); // the position is saved every five seconds
      await host.goto(`${BASE}/signal-control/library`); await host.getByTestId('library-status-001').waitFor({ timeout: 60_000 });
      await watch(host); // the page was reloaded: the frame instrumentation is gone and is put back; the workstation's frame counts and gap log therefore start again from this reload (the projector's are unbroken)
      if ((await host.getByTestId('library-001').getAttribute('data-open')) !== 'yes') await host.getByTestId('library-001').getByRole('button', { name: /^Manage / }).click();
      await setFiles(host, '[data-testid="play-file-001"]', [MASTER]); await until(async () => /Video ready .* chosen file, this session only/.test(await host.getByTestId('library-status-001').innerText()), 60_000);
      await nav('Performance'); await host.evaluate(() => document.querySelector('[data-testid="card-001"]')?.click()); // the card never counts as 'stable' (it animates), so a real click would wait for ever
      await tab('shows'); const offered = await host.getByTestId('show-recovery').count(); const stateAtOffer = await host.getByTestId('show-state').innerText().catch(() => '');
      if (offered) { await host.getByTestId('show-recover').click(); await sleep(1500); }
      const paused = await host.getByTestId('show-state').innerText().catch(() => ''); await host.getByTestId('show-start').click().catch(() => undefined); await sleep(2500);
      const running = await host.getByTestId('show-state').innerText().catch(() => '');
      await tab('audio'); await host.getByTestId('audio-start').click().catch(() => undefined);
      note('restart of the workstation page and recovery', { elapsedBefore: before, recoveryOffered: offered === 1, showWasNotRunningAtOffer: /stopped/.test(stateAtOffer), pausedAfterRecover: /paused/.test(paused), runningAgain: /playing/.test(running) });
      await nav('Performance');
    },
    async directorOn() {
      // Stop the show (it owns the picture while it plays), then let the Director act on its own for the rest of the run, with one saved chain it may choose.
      await tab('shows'); await host.getByTestId('show-stop').click().catch(() => undefined); await sleep(1500);
      await tab('fx'); await host.getByLabel('FX configuration name').fill('Soak chain'); await host.getByTestId('fx-save').click(); await sleep(500);
      await tab('director');
      for (const section of ['steady', 'build', 'drop', 'breakdown']) {
        await host.getByTestId(`director-pref-${section}`).locator('summary').click();
        await host.locator(`[data-testid="director-pref-${section}"] input[aria-label$="allow fx chains Soak chain"]`).check().catch(() => undefined);
      }
      await host.getByLabel('Director least seconds between choices').evaluate((el) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '8'); el.dispatchEvent(new Event('input', { bubbles: true })); });
      await host.getByTestId('director-mode-automatic').check(); note('Director switched on (automatic) with one allowed chain; the show is stopped');
      await nav('Performance');
    },
    async rcReport() {
      await tab('director'); const history = await host.getByTestId('director-history').locator('li').allInnerTexts().catch(() => []); const acted = history.filter((t) => /did:/.test(t)).length;
      note('Director report', { decisionsRecorded: history.filter((t) => !/Nothing yet/.test(t)).length, actions: acted, lastEntries: history.slice(0, 3) });
      await tab('shows'); const log = await host.getByTestId('show-log').innerText().catch(() => '');
      note('show report', { notAppliedLines: (log.match(/not applied/g) ?? []).length, logHead: log.replace(/\s+/g, ' ').slice(0, 300) }); await nav('Performance');
    },
  };
  // Disturbances in two rounds, clear of the phase changes; the stretches between them let the master loop.
  const timeline = [[0.07, 'switching'], [0.22, 'audio'], [0.27, 'bypass'], [0.31, 'blackout'], [0.35, 'network'], [0.47, 'switching'], [0.52, 'bypass'], [0.66, 'audio'], [0.70, 'blackout'], [0.74, 'switching'], [0.88, 'network'], [0.93, 'bypass']];
  // The release-candidate run: the show starts first and keeps going (it loops), is restarted over mid-way, and hands over to the Director for the last quarter.
  if (process.env.SC_RC === '1') { if (!process.env.SC_DEMO_SHOW) throw new Error('SC_RC=1 needs SC_DEMO_SHOW (the show file to import).'); timeline.push([0.02, 'showStart'], [0.58, 'recovery'], [0.76, 'directorOn'], [0.97, 'rcReport']); timeline.sort((a, b) => a[0] - b[0]); }

  // SC_PERF=1: a workload comparison, not a reliability run: one steady phase (both windows visible), no disturbances; SC_PERF_SET='{"maxHeight":720,"targetFps":30}' sets the existing performance budget first.
  if (process.env.SC_PERF === '1') { phases.splice(1); const keep = process.env.SC_PERF_SHOW === '1' ? timeline.filter((x) => x[1] === 'showStart') : []; timeline.length = 0; timeline.push(...keep); } // SC_PERF_SHOW=1 (with SC_RC=1): the demo show keeps running, a heavier and more realistic load
  const end = started.at + minutes * 60_000;
  let phaseIndex = -1;
  let nextSample = 0;
  let lastSeamAt = 0;
  let lastRaiseAt = 0;
  let raised = 0;
  let unresponsive = 0;
  let previous = null;
  while (Date.now() < end) {
    const fraction = (Date.now() - started.at) / (end - started.at);
    while (phaseIndex + 1 < phases.length && fraction >= phases[phaseIndex + 1].from) {
      phaseIndex += 1;
      note(`phase: ${phases[phaseIndex].name}`);
      await phases[phaseIndex].enter().catch((e) => note('phase setup failed', { error: e.message.split('\n')[0] }));
    }
    if (timeline.length && fraction >= timeline[0][0]) {
      const [, name] = timeline.shift();
      await disturbances[name]().catch((e) => note(`${name} failed`, { error: e.message.split('\n').slice(0, 6).join(' / ').slice(0, 500) }));
    }
    if (Date.now() >= nextSample) {
      nextSample = Date.now() + 30_000;
      // Nothing in this loop may wait for ever on a window that has stopped answering: each reading has 25 seconds, and a window that does not answer is recorded as such.
      const within = (p, what) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve({ __unresponsive: what }), 25_000))]);
      let [h, o] = await Promise.all([within(pageState(host), 'workstation'), within(pageState(out), 'projector')]);
      if (h.__unresponsive || o.__unresponsive) { unresponsive += 1; note('a window did not answer within 25 s (frozen or hung)', { which: [h.__unresponsive, o.__unresponsive].filter(Boolean), times: unresponsive }); if (unresponsive >= 6) throw new Error('a window has not answered six times in a row: the run is stopped rather than left hanging'); await sleep(5000); continue; }
      unresponsive = 0;
      // A projector window covered by another program (this is the owner's own desktop) is not being measured as a projector: raise it, at most once in five minutes, and say so in the record.
      if (!o.visible && phases[phaseIndex]?.name !== 'projector fullscreen (workstation covered)' && Date.now() - lastRaiseAt > 5 * 60_000) {
        lastRaiseAt = Date.now(); raised += 1; await out.bringToFront().catch(() => undefined); await sleep(1500); o = await pageState(out);
        note('the projector window was not visible (covered by another window); brought to the front', { times: raised, visibleNow: o.visible });
      }
      const status = await host.getByTestId('system-status').innerText().catch(() => '');
      const drift = /drift (-?[0-9]+) ms/.exec(status)?.[1];
      const djay = djayProcesses();
      const fps = (now, was, key) => (was ? +(((now[key] - was[key]) / ((now.at - was.at) / 1000))).toFixed(1) : null);
      const sample = {
        minute: minute(), phase: phases[phaseIndex]?.name, ...processTotals(profile), gpuPercent: gpuPercent(),
        djayRssMB: djay.length ? djay.reduce((a, d) => a + d.rssMB, 0) : null, djayCpuPercent: djay.length ? Math.round(djay.reduce((a, d) => a + d.cpu, 0)) : null,
        hostHeapMB: await within(heap(sessions.host), 'workstation heap').then((v) => (v && typeof v === 'object' && v.__unresponsive ? null : v)), outHeapMB: await within(heap(sessions.out), 'projector heap').then((v) => (v && typeof v === 'object' && v.__unresponsive ? null : v)),
        host: h, output: o, outputVideoFps: fps(o, previous?.o, 'frames'), outputRafFps: fps(o, previous?.o, 'rafs'), hostRafFps: fps(h, previous?.h, 'rafs'),
        driftMs: drift === undefined ? null : Number(drift), linked: /Projector linked/.test(status),
      };
      previous = { h, o };
      samples.push(sample);
      console.log(`m${sample.minute} blk ${sample.output?.blackout ?? 'n/a'}/op ${sample.output?.blackoutOperator ?? 'n/a'}/show ${sample.output?.blackoutShow ?? 'n/a'} rss ${sample.rssMB} cpu ${sample.cpuPercent}% gpu ${sample.gpuPercent}% heap ${sample.hostHeapMB}/${sample.outHeapMB} vis ${+h.visible}/${+o.visible} outFps v${sample.outputVideoFps} r${sample.outputRafFps} fx ${o.fxPasses}@${o.fxLevel}${o.fxExternal ? 'x' : ''} gap ${o.maxGapMs} >100 ${o.over100} drop ${o.dropped}/${o.total} drift ${sample.driftMs} link ${+sample.linked} t ${o.time?.toFixed(0)}`);
      writeFileSync(join(WORK, 'soak-samples.json'), JSON.stringify({ samples, events, seams }, null, 1));
    }
    const state = await Promise.race([pageState(out), new Promise((resolve) => setTimeout(() => resolve({ width: 0, time: 0 }), 25_000))]); // never wait for ever on a window that has stopped answering
    // Watch loop boundaries on the projector whenever one is coming.
    if (state.width === 1934 && state.time > 286 && state.time < 290 && Date.now() - lastSeamAt > 60_000) {
      lastSeamAt = Date.now();
      const seam = await seamProbe(out).catch(() => null);
      if (seam?.wrapped) { seams.push({ minute: minute(), phase: phases[phaseIndex]?.name, ...seam }); note('loop boundary on the projector', seam); }
    }
    await sleep(2500);
  }

  const gapLog = { host: await host.evaluate(() => window.__soak?.gapLog ?? []).catch(() => []), output: await out.evaluate(() => window.__soak?.gapLog ?? []).catch(() => []), hostAny: await host.evaluate(() => window.__soak?.anyGapLog ?? []).catch(() => []), outputAny: await out.evaluate(() => window.__soak?.anyGapLog ?? []).catch(() => []) };
  const stats = await Promise.all([pageState(host), pageState(out)]);
  const first = samples.slice(1, 6);
  const last = samples.slice(-5);
  const mean = (list, key) => { const v = list.map((s) => s[key]).filter((x) => x !== null && x !== undefined); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : null; };
  const spread = (list, pick) => { const v = list.map(pick).filter((x) => x !== null && x !== undefined).sort((a, b) => a - b); return v.length ? { median: v[Math.floor(v.length / 2)], p95: v[Math.floor(v.length * 0.95)], max: v.at(-1) } : null; };
  const byPhase = Object.fromEntries([...new Set(samples.map((s) => s.phase))].map((name) => { const list = samples.filter((s) => s.phase === name); return [name, { samples: list.length, projectorVisible: list.filter((s) => s.output.visible).length, workstationVisible: list.filter((s) => s.host.visible).length, outputVideoFps: spread(list, (s) => s.outputVideoFps), outputRafFps: spread(list, (s) => s.outputRafFps), gpuPercent: mean(list, 'gpuPercent'), chromeCpuPercent: mean(list, 'cpuPercent'), chromeRssMB: mean(list, 'rssMB'), djayRssMB: mean(list, 'djayRssMB'), djayCpuPercent: mean(list, 'djayCpuPercent'), worstFxStep: Math.max(...list.map((s) => s.output.fxLevel)), driftAbsMs: spread(list, (s) => (s.driftMs === null ? null : Math.abs(s.driftMs))) }]; }));
  summary = {
    minutes: minute(), samples: samples.length,
    projectorAlwaysPlayingInSamples: samples.every((s) => s.output.paused === false), alwaysLinked: samples.every((s) => s.linked),
    projector: { anyVisibleVideoMaxGapMs: stats[1].anyMaxGapMs, anyVisibleVideoGapsOver100ms: stats[1].anyOver100, videoFramesPresented: stats[1].frames, maxGapMs: stats[1].maxGapMs, gapsOver100ms: stats[1].over100, gapsOver100msWhileVisible: gapLog.output.filter((g) => g.visible).length, lastElementDropped: stats[1].dropped, lastElementTotal: stats[1].total, gpuContextLosses: stats[1].fxLosses, failedEffects: stats[1].fxFailed },
    workstation: { videoFramesPresented: stats[0].frames, maxGapMs: stats[0].maxGapMs, gapsOver100ms: stats[0].over100, gapsOver100msWhileVisible: gapLog.host.filter((g) => g.visible).length },
    maxVideoElements: Math.max(...samples.map((s) => Math.max(s.host.videoElements, s.output.videoElements))),
    memory: { chromeRssMB: { start: mean(first, 'rssMB'), end: mean(last, 'rssMB'), max: Math.max(...samples.map((s) => s.rssMB)) }, workstationHeapMB: { start: mean(first, 'hostHeapMB'), end: mean(last, 'hostHeapMB') }, projectorHeapMB: { start: mean(first, 'outHeapMB'), end: mean(last, 'outHeapMB') } },
    gpuPercentWholeSystem: spread(samples, (s) => s.gpuPercent),
    driftAbsMs: spread(samples, (s) => (s.driftMs === null ? null : Math.abs(s.driftMs))),
    loopBoundariesMeasured: seams.length, seams, byPhase, pageErrors,
    events,
  };
  writeFileSync(join(WORK, 'soak-gaps.json'), JSON.stringify(gapLog, null, 1));
} finally {
  if (launchedDjay) for (const p of djayProcesses()) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* already gone */ } }
  await chrome?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'soak-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
writeFileSync(join(WORK, 'soak-summary.json'), JSON.stringify(summary, null, 2));
console.log(`SOAK ${JSON.stringify(summary)}`);
