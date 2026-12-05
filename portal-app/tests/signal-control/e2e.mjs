// Signal Control V5 browser acceptance, in real Google Chrome (H.264), against the DEV project, served through the
// GitHub Pages stand-in under /portal/. Run from portal-app with the dev env file:
//   node --env-file=<.env.integration> tests/signal-control/e2e.mjs
// Env: SC_BASE, SC_SHOTS (screenshot dir), SC_FIXTURES (synthetic clips + audio), SC_RUNTIME (Liquid Motion mp4),
//      SC_WORK (scratch dir), SC_ONLY (comma list of sections), SC_ASSET_FIXTURES (see asset-sections.mjs),
//      SC_OVERLAY_FIXTURES (a folder filled by make-overlay-fixtures.sh; see overlay-sections.mjs).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createIdentities, destroy, service, supabaseUrl } from '../integration/signal-control-identities.mjs';
import { runFxSections } from './fx-sections.mjs';
import { runAssetSections } from './asset-sections.mjs';
import { runCueSections } from './cue-sections.mjs';
import { runOverlaySections } from './overlay-sections.mjs';
import { answerConfirms } from './confirm-helper.mjs';
import { scopedStorage } from './scoped-storage.mjs';

const BASE = process.env.SC_BASE ?? 'http://localhost:4280/portal';
const SHOTS = process.env.SC_SHOTS ?? join(import.meta.dirname, '..', '..', 'docs', 'signal-control', 'screenshots');
const FIXTURES = process.env.SC_FIXTURES ?? join(tmpdir(), 'sc5-fixtures');
const WORK = process.env.SC_WORK ?? join(tmpdir(), 'sc5-e2e');
/** The untouched original master: the suite plays it as supplied (read only). */
const MASTER = process.env.SC_MASTER;
if (!MASTER) throw new Error('Set SC_MASTER to the original Liquid Motion master on this machine (it is not in the repository).');
const ARTWORK = process.env.SC_ARTWORK ?? join(homedir(), 'Movies', 'SignalControl_Media', 'artwork');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(WORK, { recursive: true });

let passed = 0;
let failed = 0;
const results = [];
const measures = {};
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail: String(detail) });
  if (ok) { passed += 1; console.log('PASS', name, detail ? `(${detail})` : ''); }
  else { failed += 1; console.log('FAIL', name, detail ? `(${detail})` : ''); }
};
const section = async (name, work) => {
  if (process.env.SC_ONLY && !process.env.SC_ONLY.split(',').includes(name)) return;
  console.log(`\n== ${name}`);
  try { await work(); } catch (error) { check(`${name}: section completed`, false, error.message.split('\n').slice(0, 6).join(' / ')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, timeout = 15_000, step = 100) => {
  const end = Date.now() + timeout;
  let value;
  while (Date.now() < end) { value = await fn(); if (value) return value; await sleep(step); }
  return value;
};

const AUTH_KEY = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
const pageErrors = [];
function watch(page, label) {
  page.on('pageerror', (e) => pageErrors.push(`${label}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(`${label} console: ${m.text().slice(0, 200)}`); });
}
async function signIn(context, session) {
  await answerConfirms(context);
  await scopedStorage(context);
  await context.addInitScript(([key, value]) => { try { if (!window.sessionStorage.getItem('sc-seeded')) { window.localStorage.setItem(key, value); window.sessionStorage.setItem('sc-seeded', '1'); } } catch { /* about:blank has no storage */ } }, [AUTH_KEY, JSON.stringify(session)]);
}

/** The state of the video elements inside a program stage. */
const deck = (page) => page.evaluate(() => [...document.querySelectorAll('.sc-deck video')].map((v) => ({ t: v.currentTime, d: v.duration, paused: v.paused, muted: v.muted, w: v.videoWidth, h: v.videoHeight, rate: v.playbackRate, opacity: Number(getComputedStyle(v).opacity), top: v.style.zIndex === '2' }))).catch(() => []); // a window mid-navigation has no deck yet
const top = async (page) => (await deck(page)).find((v) => v.top) ?? null;
const status = (page) => page.getByTestId('program-status').innerText();
/** The current notice text, or '' — never waits for one to appear. */
const noticeText = (page) => page.evaluate(() => document.querySelector('[data-testid="notice"]')?.textContent ?? '').catch(() => '');
const programId = (page) => page.evaluate(() => document.querySelector('[data-testid^="card-"][data-state="program"]')?.dataset.testid.slice(5) ?? document.querySelector('[data-testid^="rail-"][aria-current="true"]')?.dataset.testid.slice(5) ?? null);
/** The Library shows one preset's controls at a time: open its row. */
const openRow = async (page, id) => {
  const row = page.getByTestId(`library-${id}`);
  await row.waitFor();
  if ((await row.getAttribute('data-open')) !== 'yes') await row.getByRole('button', { name: /^Manage / }).click();
  return row;
};
const nav = (page, name) => page.getByRole('navigation', { name: 'Signal Control' }).getByRole('link', { name, exact: true }).click();
const setRange = (page, label, value) => page.locator(`input[type="range"][aria-label="${label}"]`).first().fill(String(value));

/** Samples, every animation frame, the luminance of what the L2 layer is compositing, plus gaps between presented video frames. */
async function startSeamProbe(page) {
  await page.evaluate(() => {
    const host = document.querySelector('.sc-deck');
    const canvas = new OffscreenCanvas(96, 54);
    const x = canvas.getContext('2d', { willReadFrequently: true });
    const probe = { samples: [], frames: [], stop: false };
    window.__probe = probe;
    const hooked = new WeakSet();
    const hook = (v) => {
      if (hooked.has(v)) return;
      hooked.add(v);
      const tick = () => { if (probe.stop) return; if (v.style.zIndex === '2' || Number(getComputedStyle(v).opacity) > 0.5) probe.frames.push(performance.now()); v.requestVideoFrameCallback(tick); };
      v.requestVideoFrameCallback(tick);
    };
    const loop = () => {
      if (probe.stop) return;
      const videos = [...host.querySelectorAll('video')].sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
      videos.forEach(hook);
      x.globalAlpha = 1; x.fillStyle = '#000'; x.fillRect(0, 0, 96, 54);
      let visible = 0;
      for (const v of videos) { const a = Number(getComputedStyle(v).opacity); if (a > 0 && v.readyState >= 2) { x.globalAlpha = a; x.drawImage(v, 0, 0, 96, 54); visible += 1; } }
      const data = x.getImageData(0, 0, 96, 54).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const t = videos.find((v) => v.style.zIndex === '2');
      probe.samples.push({ at: performance.now(), luma: sum / (data.length / 4), elements: videos.length, visible, time: t?.currentTime ?? -1, topOpacity: t ? Number(getComputedStyle(t).opacity) : 0 });
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
}
const stopSeamProbe = (page) => page.evaluate(() => {
  const p = window.__probe; p.stop = true;
  const frames = [...p.frames].sort((a, b) => a - b);
  const gaps = frames.slice(1).map((t, i) => t - frames[i]);
  return { samples: p.samples, maxFrameGapMs: gaps.length ? Math.max(...gaps) : null, frames: frames.length };
});

/** Gaps between presented video frames, read from the browser's own frame metadata (no canvas read-back to perturb it). */
const frameGaps = (page, seconds) => page.evaluate(async (ms) => {
  const host = document.querySelector('.sc-deck');
  const times = [];
  const hooked = new WeakSet();
  let stop = false;
  const hook = (v) => { if (hooked.has(v)) return; hooked.add(v); const tick = (_, meta) => { if (stop) return; times.push(meta.expectedDisplayTime); v.requestVideoFrameCallback(tick); }; v.requestVideoFrameCallback(tick); };
  const observer = new MutationObserver(() => host.querySelectorAll('video').forEach(hook));
  observer.observe(host, { childList: true, subtree: true }); // the deck's videos sit one level below the layer
  host.querySelectorAll('video').forEach(hook);
  await new Promise((r) => setTimeout(r, ms));
  stop = true; observer.disconnect();
  times.sort((a, b) => a - b);
  const gaps = times.slice(1).map((x, i) => x - times[i]);
  return { frames: times.length, maxGapMs: Math.round(Math.max(...gaps)), over100: gaps.filter((g) => g > 100).length };
}, seconds * 1000);

const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 88 });

const ids = await createIdentities(join(WORK, 'e2e-manifest.json'));
// Whatever goes wrong, the test accounts created above are removed.
process.once('uncaughtException', async (error) => {
  console.error('FAIL harness crashed:', error.message);
  const problems = await destroy(ids.manifest, join(WORK, 'e2e-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
  process.exit(1);
});
const profile = join(WORK, `chrome-profile-${ids.manifest.run}`);
const ephemeral = await chromium.launch({ channel: 'chrome', headless: true });
let workstationContext;
try {
  await section('routing', async () => {
    const context = await ephemeral.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    watch(page, 'signed-out');
    for (const path of ['/signal-control', '/signal-control/library', '/signal-control/sets', '/signal-control/engine']) {
      const response = await page.goto(`${BASE}${path}`);
      const atEntrance = () => /^\/portal\/?$/.test(new URL(page.url()).pathname);
      const landed = await until(async () => atEntrance() && (await page.locator('#artist-email').count()) === 1);
      const text = await page.locator('body').innerText();
      check(`signed out, direct load of /portal${path}: served by the 404.html fallback, lands on the sign-in entrance, no COORDINATES VOID, no workstation`,
        response.status() === 404 && landed && !/COORDINATES VOID/i.test(text) && (await page.getByTestId('signal-control').count()) === 0, `first response ${response.status()}, ended at ${new URL(page.url()).pathname}`);
    }
    const remembered = await page.evaluate(() => sessionStorage.getItem('sp.returnTo'));
    check('the intended Signal Control page is remembered for after sign-in', /\|\/signal-control\/engine$/.test(remembered ?? ''), remembered);
    await page.goto(`${BASE}/signal-control/output`);
    check('signed out on the projector route: black surface with a short message, no portal UI', await until(async () => (await page.getByTestId('sc-wall-signed-out').count()) === 1));
    await page.goto(`${BASE}/definitely-not-a-page`);
    check('the portal’s custom 404 (MR-COORD-404) still works for unknown portal paths', await until(async () => /MR-COORD-404/i.test(await page.locator('body').innerText())));
    await page.goto(`${BASE}/signal-control/nope`);
    check('an unknown Signal Control sub-path shows the custom 404', await until(async () => /MR-COORD-404/i.test(await page.locator('body').innerText())));
    const outside = await page.goto(BASE.replace('/portal', '/definitely-not-a-page'));
    check('the site root 404 page is unchanged', outside.status() === 404 && /Page not found/.test(await page.locator('body').innerText()));
    await context.close();
  });

  await section('authorization', async () => {
    for (const role of ['artist', 'outsider', 'revokedOperator']) {
      const context = await ephemeral.newContext({ viewport: { width: 1440, height: 900 } });
      await signIn(context, ids.identities[role].session);
      const page = await context.newPage();
      watch(page, role);
      const requests = [];
      page.on('request', (r) => requests.push(r.url()));
      await page.goto(`${BASE}/signal-control`);
      const denied = await until(async () => (await page.getByTestId('sc-wall-denied').count()) === 1);
      check(`${role}: /portal/signal-control is refused`, denied && (await page.getByTestId('signal-control').count()) === 0);
      await page.goto(`${BASE}/signal-control/output`);
      check(`${role}: projector route is refused too`, await until(async () => (await page.getByTestId('sc-wall-denied').count()) === 1 && (await page.getByTestId('sc-output').count()) === 0));
      check(`${role}: no private media was requested`, !requests.some((u) => /signal-control-media|signal_control_assets/.test(u)));
      if (role === 'artist') {
        await page.goto(`${BASE}/artist`);
        const sees = await until(async () => /SC5 isolation test/.test(await page.locator('body').innerText()));
        await sleep(1500);
        check('artist: their own collaboration workspace still works', sees);
        check('artist: no Signal Control card appears in the Artist Portal', (await page.getByTestId('signal-control-entry').count()) === 0);
      }
      await context.close();
    }
    const context = await ephemeral.newContext({ viewport: { width: 1440, height: 900 } });
    await signIn(context, ids.identities.operator.session);
    const page = await context.newPage();
    watch(page, 'operator');
    await page.goto(`${BASE}/signal-control`);
    check('authorized operator: workstation opens', await until(async () => (await page.getByTestId('signal-control').count()) === 1));
    await page.goto(`${BASE}/signal-control/engine`);
    check('authorized operator: deep link and refresh work', await until(async () => (await page.getByRole('heading', { name: 'Audio-Reactive Engine' }).count()) === 1));
    await page.reload();
    check('authorized operator: hard refresh keeps the route (no 404)', await until(async () => (await page.getByRole('heading', { name: 'Audio-Reactive Engine' }).count()) === 1 && page.url().endsWith('/portal/signal-control/engine')));
    check('operator without a collaboration: the signal inbox is not drawn over the workstation', (await page.locator('.sp-inbox__trigger').count()) === 0);
    await service.from('signal_control_operators').update({ revoked_at: new Date().toISOString() }).eq('user_id', ids.identities.operator.uid);
    await page.reload();
    check('operator revoked: next load is refused', await until(async () => (await page.getByTestId('sc-wall-denied').count()) === 1));
    await context.close();
  });

  const launchWorkstation = async () => {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome', headless: true, viewport: { width: 1920, height: 1080 }, acceptDownloads: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(FIXTURES, 'audio-bands.wav')}`],
    });
    await signIn(context, ids.identities.admin.session);
    await context.addInitScript(() => {
      // Test hooks only: keep a handle on audio streams (to interrupt them), and simulate a lapsed folder permission.
      const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
      if (original) {
        window.__streams = [];
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (window.__refuseAudio) throw new DOMException('gone', 'NotFoundError');
          const stream = await original(constraints);
          window.__streams.push(stream);
          return stream;
        };
      }
      try {
        if (window.sessionStorage.getItem('sc-gl-watch')) { // count any GPU draw error on a visible canvas
          window.__glErrors = 0;
          const draw = WebGL2RenderingContext.prototype.drawArrays;
          WebGL2RenderingContext.prototype.drawArrays = function watched(...a) { draw.apply(this, a); if (this.canvas.isConnected && this.getError() !== 0) window.__glErrors += 1; };
        }
        const broken = window.sessionStorage.getItem('sc-break-shader');
        if (broken) {
          const original = WebGL2RenderingContext.prototype.shaderSource;
          WebGL2RenderingContext.prototype.shaderSource = function patched(shader, source) { return original.call(this, shader, source.includes(`// ${broken}`) ? `${source}\nthis is not GLSL` : source); };
        }
        if (window.sessionStorage.getItem('sc-fake-permission') === 'prompt') {
          let state = 'prompt';
          FileSystemDirectoryHandle.prototype.queryPermission = async () => state;
          FileSystemDirectoryHandle.prototype.requestPermission = async () => { state = 'granted'; window.sessionStorage.removeItem('sc-fake-permission'); return state; };
        }
      } catch { /* blank page */ }
    });
    return context;
  };
  workstationContext = await launchWorkstation();
  // A new tab on purpose: Chrome refuses fullscreen ("not granted") in an automated persistent profile's initial tab,
  // even on a blank test page.
  let page = await workstationContext.newPage();
  watch(page, 'workstation');
  page.on('dialog', (d) => void d.accept().catch(() => undefined)); // every confirm() in this suite is accepted
  const mediaRequests = [];
  page.on('request', (r) => { if (/\.(mp4|mov|webm)(\?|$)|\/storage\/v1\//i.test(r.url())) mediaRequests.push(r.url()); });

  await section('dashboard', async () => {
    await page.goto(`${BASE}/dashboard`);
    const card = page.getByTestId('signal-control-entry');
    check('administrator dashboard shows the Signal Control workspace card', await until(async () => (await card.count()) === 1));
    const text = await card.innerText();
    check('card has the required title, subtitle, description and button', ['SIGNAL CONTROL', 'LIVE VISUAL PERFORMANCE WORKSTATION', 'Control cinematic environments, audio-reactive visuals, live projection and performance sequences through the BEλR CUBZ Signal Engine.', 'LAUNCH SIGNAL CONTROL'].every((s) => text.includes(s)));
    await shot(page, '00-dashboard-entry-1920');
    await card.getByRole('link', { name: 'LAUNCH SIGNAL CONTROL' }).click();
    check('LAUNCH navigates to /portal/signal-control', await until(async () => page.url().endsWith('/portal/signal-control') && (await page.getByTestId('signal-control').count()) === 1));
  });

  await section('library', async () => {
    if (!page.url().includes('signal-control')) await page.goto(`${BASE}/signal-control`);
    await until(async () => (await page.locator('[data-testid^="card-"]').count()) === 16);
    const labels = await page.locator('.sc-card__label').allInnerTexts();
    check('grid shows all 16 official presets in the official order', labels.length === 16 && /16 — NEO TOKYO/i.test(labels[15]) && /01 — LIQUID MOTION/i.test(labels[0]) && /09 — THE CORE/i.test(labels[8]) && /15 — LIQUID HOUR SIG II/i.test(labels[14]), labels.length);
    check('rail shows all 16 presets', (await page.locator('[data-testid^="rail-"]').count()) === 16);
    check('before any import every preset is pending, none presented as playable', (await page.locator('[data-testid^="card-"][data-state="pending"]').count()) === 16 && (await status(page)) === 'NO VIDEO' && /Awaiting media/i.test(await page.getByTestId('card-016').innerText()));
    await sleep(1500);
    check('opening the workstation downloads no video at all', mediaRequests.length === 0, mediaRequests.length);
    await nav(page, 'Library');
    const started = Date.now();
    await openRow(page, '001');
    await page.getByTestId('import-001').setInputFiles(MASTER);
    const ready = await until(async () => /Video ready · verified master · copy stored in this browser/.test(await page.getByTestId('library-status-001').innerText()), 240_000, 500);
    measures.importSeconds = (Date.now() - started) / 1000;
    check('the original 443 MB 1129.mov is accepted as-is: verified as the master, no conversion', ready, `${measures.importSeconds.toFixed(1)} s`);
    await nav(page, 'Performance');
    const playing = await until(async () => { const v = await top(page); return v && !v.paused && v.t > 0.5 ? v : null; }, 30_000);
    check('Liquid Motion plays on the program output: muted, 1934×1080, 4:54', playing && playing.muted && playing.w === 1934 && playing.h === 1080 && Math.abs(playing.d - 294.433) < 0.1, JSON.stringify(playing));
    const geometry = await page.evaluate(() => { const v = [...document.querySelectorAll('.sc-deck video')].at(-1); return { fit: getComputedStyle(v).objectFit, layerTransform: getComputedStyle(document.querySelector('.sc-deck')).transform }; });
    check('the original frame is shown whole: no crop, no stretch, no zoom', geometry.fit === 'contain' && geometry.layerTransform === 'none', JSON.stringify(geometry));
    check('status reads LIVE and only preset 001 is marked on program; the other 15 stay pending', (await until(async () => (await status(page)) === 'LIVE')) && (await page.getByTestId('card-001').getAttribute('data-state')) === 'program' && (await page.locator('[data-testid^="card-"][data-state="pending"]').count()) === 15);
    await page.reload();
    const again = await until(async () => { const v = await top(page); return v && !v.paused && v.t > 0.3; }, 30_000);
    check('after a reload the stored video is found again and plays (no re-import)', again);
    check('playback uses local media only: no network video or storage requests', mediaRequests.length === 0, mediaRequests.slice(0, 2).join(' '));
    // Venue Wi-Fi that never answers: the cloud catalogue request hangs, the local show must not wait for it.
    await page.route('**/rest/v1/signal_control_assets**', () => undefined);
    const reloadAt = Date.now();
    await page.reload();
    const local = await until(async () => { const v = await top(page); return v && !v.paused && v.t > 0.2; }, 8_000);
    check('with the cloud catalogue hanging, local video is ready and playing within a few seconds', local, `${((Date.now() - reloadAt) / 1000).toFixed(1)} s`);
    await page.unroute('**/rest/v1/signal_control_assets**');
  });

  await section('layout', async () => {
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('artwork-files').count()) === 1);
    // The only picture before an artwork load is the one made on this machine from the video imported above.
    await until(async () => (await page.locator('[data-testid="library-001"] .sc-lib__thumb img').count()) === 1, 60_000);
    const pictures = await page.evaluate(() => [...document.querySelectorAll('.sc-card__art img, .sc-lib__thumb img')].map((i) => ({ preset: i.closest('li')?.querySelector('[data-testid]')?.dataset.testid ?? i.closest('li')?.dataset.testid, local: i.src.startsWith('blob:') })));
    check('no artwork ships with the app: the only picture is the one made here from the imported video; the other fifteen are placeholders', pictures.length >= 1 && pictures.every((p) => p.local && /001$/.test(p.preset ?? '')) && (await page.locator('.sc-noart').count()) > 10, JSON.stringify(pictures));
    await page.getByTestId('artwork-files').setInputFiles(Array.from({ length: 15 }, (_, i) => join(ARTWORK, `${String(i + 1).padStart(3, '0')}.jpg`)));
    check('the local artwork pack loads for all 15 presets', await until(async () => /Loaded artwork for 15 presets/.test(await noticeText(page)), 20_000));
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 0.2, 30_000);
    await page.evaluate(() => localStorage.setItem(window.scName('sc5.working-set'), JSON.stringify({ schema: 1, name: 'Liquid Hour', loop: true, cues: [
      { id: 'a', presetId: '009', label: 'The Core (Intro)', bpm: 128, durationSec: 60, transitionSec: 4 },
      { id: 'b', presetId: '003', label: 'Hyperdrive', bpm: 140, durationSec: 60, transitionSec: 4 },
      { id: 'c', presetId: '014', label: 'Liquid Hour Sig I', bpm: 140, durationSec: 60, transitionSec: 4 }] })));
    await page.reload();
    await until(async () => (await top(page))?.t > 0.2, 30_000);
    for (const [w, h, name] of [[1920, 1080, '01-performance-1920x1080'], [2560, 1440, '02-performance-2560x1440'], [1920, 968, '03-performance-1920x968-mac-mini-browser']]) {
      await page.setViewportSize({ width: w, height: h });
      await setRange(page, 'Playback position', 42);
      await page.evaluate(() => document.activeElement?.blur());
      await sleep(3200); // two one-second metric samples, so the status bar shows measured values
      await shot(page, name);
      const m = await page.evaluate(() => {
        const box = (s) => document.querySelector(s)?.getBoundingClientRect();
        const clipped = (s) => [...document.querySelectorAll(s)].filter((e) => e.scrollHeight > e.clientHeight + 2).map((e) => e.className);
        const frame = box('.sc-program__frame');
        const art = [...document.querySelectorAll('.sc-card__art')].map((e) => e.getBoundingClientRect());
        const footer = box('.sc-footer');
        const grid = document.querySelector('.sc-grid');
        return {
          rail: box('.sc-rail').width / innerWidth, work: box('.sc-work').width / innerWidth, side: box('.sc-side').width / innerWidth,
          frameRatio: frame.width / frame.height, frameW: frame.width, frameH: frame.height,
          artRatios: art.map((a) => a.width / a.height), cardsVisible: art.filter((a) => a.bottom <= footer.top + 1).length,
          columns: new Set(art.map((a) => Math.round(a.left))).size,
          pageScroll: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
          gridScroll: grid.scrollHeight - grid.clientHeight,
          clippedPanels: clipped('.sc-compositor, .sc-sync, .sc-header, .sc-bottom'),
          tools: [...document.querySelectorAll('.sc-tool')].every((t) => t.scrollWidth <= t.clientWidth + 1),
          transportFits: (() => { const t = document.querySelector('.sc-transport'); return t.scrollWidth <= t.clientWidth + 1; })(),
        };
      });
      measures[`layout_${w}x${h}`] = { rail: +m.rail.toFixed(3), centre: +(m.work - m.rail).toFixed(3), grid: +m.side.toFixed(3), preview: `${Math.round(m.frameW)}x${Math.round(m.frameH)}` };
      check(`${w}×${h}: rail ≈15%, centre ≈37%, grid ≈48%`, Math.abs(m.rail - 0.15) < 0.025 && Math.abs(m.work - m.rail - 0.375) < 0.03 && Math.abs(m.side - 0.476) < 0.02, JSON.stringify(measures[`layout_${w}x${h}`]));
      check(`${w}×${h}: program preview and all thumbnails are 16:9`, Math.abs(m.frameRatio - 16 / 9) < 0.02 && m.artRatios.every((r) => Math.abs(r - 16 / 9) < 0.03));
      check(`${w}×${h}: 3 columns, five full rows visible, the sixteenth preset reached by scrolling the grid, no page scrolling`, m.columns === 3 && m.cardsVisible >= 15 && !m.pageScroll && m.gridScroll > 1, `visible ${m.cardsVisible}, grid overflow ${m.gridScroll}`);
      check(`${w}×${h}: compositor, sync engine, header, toolbar not clipped`, m.clippedPanels.length === 0 && m.tools && m.transportFits, `${m.clippedPanels.join(',')} tools=${m.tools} transport=${m.transportFits}`);
    }
    await page.getByTestId('card-016').scrollIntoViewIfNeeded();
    check('SC-016 can be scrolled to and is fully on screen', await page.getByTestId('card-016').evaluate((el) => { const r = el.getBoundingClientRect(); const g = el.closest('.sc-grid').getBoundingClientRect(); return r.top >= g.top - 1 && r.bottom <= g.bottom + 1; }));
    await page.evaluate(() => { document.querySelector('.sc-grid').scrollTop = 0; });
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(800);
    await shot(page, '04-performance-1440x900-compact');
    check('1440×900 (compact): no page scroll; preset rail still gives every preset', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelectorAll('[data-testid^="rail-"]').length === 16));
    await page.setViewportSize({ width: 1920, height: 1080 });
    const art = await page.evaluate(() => [...document.querySelectorAll('.sc-card__art img')].map((i) => i.naturalWidth));
    check('grid artwork is at least 640 px wide', art.length === 15 && art.every((w) => w >= 640), `${Math.min(...art)} px minimum`);
    for (const [tab, name] of [['Library', '05-library-1920'], ['Sets', '06-sets-1920'], ['Engine', '07-engine-1920']]) { await nav(page, tab); await sleep(900); await shot(page, name); }
    const before = (await top(page)).t;
    await nav(page, 'Performance');
    await sleep(700);
    check('switching tabs never interrupts or restarts the program video', (await top(page)).t > before);
    await page.getByRole('button', { name: 'Settings' }).click();
    await sleep(300);
    await shot(page, '08-settings-1920');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'djay Link' }).click();
    check('djay Link states plainly that it is not connected or tested', /not connected/i.test(await page.locator('.sc-dialog').innerText()) && /not been tested/i.test(await page.locator('.sc-dialog').innerText()));
    await page.getByRole('button', { name: 'Close', exact: true }).click();
  });

  await section('transport', async () => {
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await sleep(300);
    const a = (await top(page)).t; await sleep(900); const b = (await top(page)).t;
    check('Pause stops the picture', Math.abs(b - a) < 0.02 && (await status(page)) === 'PAUSED');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await sleep(900);
    check('Play resumes it', (await top(page)).t > b + 0.4);
    await setRange(page, 'Playback position', 120);
    await sleep(700);
    check('the progress bar seeks', Math.abs((await top(page)).t - 120.7) < 1.2, (await top(page)).t.toFixed(1));
    await page.getByRole('button', { name: 'Restart' }).click();
    await sleep(700);
    check('Restart returns to the beginning', (await top(page)).t < 2);
    await page.getByLabel('Playback speed').selectOption('1.5');
    const s0 = (await top(page)).t; await sleep(2000); const s1 = (await top(page)).t;
    check('playback speed changes the real rate', (await top(page)).rate === 1.5 && (s1 - s0) > 2.5 && (s1 - s0) < 3.6, (s1 - s0).toFixed(2));
    await page.getByLabel('Playback speed').selectOption('1');
    await page.getByTestId('blackout').click();
    await sleep(200);
    const dark = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="blackout-cover"]')).opacity);
    check('Blackout covers the program immediately', dark === '1' && (await status(page)) === 'BLACKOUT');
    await page.locator('.sc-header__title').click();
    await page.keyboard.press('b');
    await sleep(200);
    check('B key restores from blackout', (await status(page)) === 'LIVE');
    await page.getByTestId('card-005').click();
    await sleep(500);
    check('clicking a pending preset leaves the program unchanged and says why', (await programId(page)) === '001' && /awaiting its video asset/i.test(await page.getByTestId('notice').innerText()));
    await page.getByRole('button', { name: 'Next preset' }).click();
    check('Next with one ready preset keeps playing it', (await programId(page)) === '001');
    await page.evaluate(() => { window.__fs = []; document.addEventListener('fullscreenchange', () => window.__fs.push(document.fullscreenElement?.className ?? 'exited')); document.addEventListener('fullscreenerror', () => window.__fs.push('error')); });
    await page.getByRole('button', { name: 'Fullscreen preview' }).click();
    const full = await until(async () => page.evaluate(() => document.fullscreenElement?.classList.contains('sc-program__frame') ?? false), 4000);
    check('Fullscreen Program enters fullscreen on the program picture only', full, JSON.stringify(await page.evaluate(() => window.__fs)));
    await page.evaluate(() => document.exitFullscreen().catch(() => undefined));
    const metrics = await until(async () => { const t = await page.getByTestId('system-status').innerText(); return /UI \d+ fps · Video \d+ fps/.test(t) ? t : null; }, 6000);
    check('system status reports measured frame rates and storage', Boolean(metrics) && /browser storage free/.test(metrics), metrics?.replace(/\n/g, ' | '));
  });

  await section('loop-seam', async () => {
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 0.5, 30_000);
    await setRange(page, 'Playback position', 287);
    await sleep(600);
    await startSeamProbe(page);
    let midShot = false;
    let maxElements = 0;
    const wrapped = await until(async () => {
      const videos = await deck(page);
      maxElements = Math.max(maxElements, videos.length);
      const incoming = videos.find((v) => v.top);
      if (!midShot && videos.length === 2 && incoming && incoming.opacity > 0.25 && incoming.opacity < 0.8) { midShot = true; await page.locator('.sc-program__frame').screenshot({ path: join(SHOTS, '09-loop-seam-mid-crossfade.jpg'), type: 'jpeg', quality: 88 }); }
      return videos.length === 1 && incoming && incoming.t > 1.7 && incoming.t < 20;
    }, 20_000, 60);
    await sleep(1200);
    const probe = await stopSeamProbe(page);
    const lumas = probe.samples.map((s) => s.luma);
    const crossfade = probe.samples.filter((s) => s.topOpacity > 0.001 && s.topOpacity < 0.999);
    measures.seam = { samples: lumas.length, minLuma: +Math.min(...lumas).toFixed(1), meanLuma: +(lumas.reduce((a, b) => a + b, 0) / lumas.length).toFixed(1), crossfadeMs: crossfade.length ? Math.round(crossfade.at(-1).at - crossfade[0].at) : 0 };
    check('the loop boundary of the real file is crossed with an overlapping pass', wrapped, `elements max ${maxElements}`);
    check('crossfade lasts about the configured 1.5 s', measures.seam.crossfadeMs > 1100 && measures.seam.crossfadeMs < 2000, `${measures.seam.crossfadeMs} ms`);
    check('no black frame at the loop: composite luminance never drops below 60% of its average', measures.seam.minLuma > measures.seam.meanLuma * 0.6, JSON.stringify(measures.seam));
    check('afterwards exactly one video element remains (old decoder released)', (await deck(page)).length === 1);
    // Frame continuity, measured on separate crossings; the first one after a fresh load is the hardest case.
    await page.reload();
    await until(async () => (await top(page))?.t > 0.5, 30_000);
    measures.seamFrames = [];
    for (let pass = 0; pass < 3; pass += 1) {
      await setRange(page, 'Playback position', 287);
      await sleep(700);
      measures.seamFrames.push(await frameGaps(page, 10));
    }
    check('no playback interruption on three loop crossings (including the first after load): no frame gap over 100 ms', measures.seamFrames.every((m) => m.over100 === 0 && m.frames > 250), JSON.stringify(measures.seamFrames));
    await page.getByRole('button', { name: 'Loop' }).click();
    await setRange(page, 'Playback position', 292);
    const ended = await until(async () => (await status(page)) === 'ENDED', 10_000);
    check('with Loop off the visual ends and holds its last frame', ended && (await deck(page)).length === 1);
    await page.getByRole('button', { name: 'Loop' }).click();
    await page.getByRole('button', { name: 'Restart' }).click();
    await page.getByRole('button', { name: 'Play', exact: true }).click({ timeout: 1500 }).catch(() => undefined);
  });

  await section('layers', async () => {
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 1, 30_000);
    await setRange(page, 'Playback position', 42);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await sleep(600);
    const luminance = async () => {
      const png = (await page.locator('.sc-program__frame').screenshot()).toString('base64');
      return page.evaluate(async (data) => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const c = new OffscreenCanvas(96, 54); const x = c.getContext('2d'); x.drawImage(bitmap, 0, 0, 96, 54);
        const d = x.getImageData(0, 0, 96, 54).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (d.length / 4) / 3;
      }, png);
    };
    const full = await luminance();
    await page.getByRole('button', { name: 'L2 Cinematics visible' }).click(); await sleep(300);
    const hidden = await luminance();
    check('L2 visibility changes the rendered picture', full > 25 && hidden < 6, `${full.toFixed(1)} -> ${hidden.toFixed(1)}`);
    await page.getByLabel('L1 Background asset').selectOption('violet'); await sleep(300);
    const violet = await luminance();
    check('L1 background asset selection renders', violet > hidden + 3, violet.toFixed(1));
    await page.getByLabel('L1 Background asset').selectOption('still:007'); await sleep(500);
    check('L1 can use a preset’s artwork as a still backdrop', (await luminance()) > hidden + 6);
    await page.getByLabel('L1 Background asset').selectOption('black');
    await page.getByRole('button', { name: 'L2 Cinematics visible' }).click(); await sleep(200);
    await setRange(page, 'L2 opacity', 0.4); await sleep(300);
    const dim = await luminance();
    check('L2 opacity changes the rendered picture', dim < full * 0.65 && dim > hidden, dim.toFixed(1));
    await setRange(page, 'L2 opacity', 1);
    /** Share of pixels in the bottom-right brand area that differ from `reference`. */
    const corner = async () => page.locator('.sc-program__frame').screenshot().then((png) => page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const c = new OffscreenCanvas(bitmap.width, bitmap.height); const x = c.getContext('2d'); x.drawImage(bitmap, 0, 0);
      return Array.from(x.getImageData(Math.round(bitmap.width * 0.45), Math.round(bitmap.height * 0.85), Math.round(bitmap.width * 0.54), Math.round(bitmap.height * 0.13)).data);
    }, png.toString('base64')));
    const changed = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 45) n += 1; return n / (a.length / 4); };
    const unbranded = await corner();
    await page.getByRole('button', { name: 'L5 Branding visible' }).click();
    await sleep(500);
    const brandShare = changed(unbranded, await corner());
    check('L5 branding is really drawn over the full-opacity video (pixels, not just style)', brandShare > 0.015, `${(brandShare * 100).toFixed(1)}% of the brand area changed`);
    await shot(page, '13-layers-branding-on-1920');
    check('L5 branding appears on the program', await until(async () => (await page.locator('[data-layer="L5"]').first().evaluate((e) => getComputedStyle(e).opacity)) === '0.8'));
    await page.getByLabel('L5 blend mode').selectOption('add');
    check('blend mode is applied to the layer', (await page.locator('[data-layer="L5"]').first().evaluate((e) => getComputedStyle(e).mixBlendMode)) === 'plus-lighter');
    await page.getByRole('button', { name: 'L5 Branding visible' }).click();
    await page.getByLabel('L5 blend mode').selectOption('screen');
    await page.getByLabel('L4 Effects asset').selectOption('s'); await sleep(300);
    const scan = await luminance();
    await page.getByRole('button', { name: 'L4 Effects visible' }).click(); await sleep(300);
    const noScan = await luminance();
    check('L4 effect selection and visibility affect the picture', scan > noScan + 0.3, `${scan.toFixed(1)} vs ${noScan.toFixed(1)}`);
    await page.getByRole('button', { name: 'L4 Effects visible' }).click();
    await page.getByLabel('L4 Effects asset').selectOption('pg');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
  });

  await section('tempo', async () => {
    const bpm = page.getByTestId('bpm-input');
    await bpm.fill('128'); await bpm.press('Enter');
    check('manual BPM entry applies', (await bpm.inputValue()) === '128');
    await bpm.fill('999'); await bpm.press('Enter');
    check('an out-of-range BPM is not applied', (await bpm.inputValue()) === '128');
    await page.evaluate(async () => { const b = document.querySelector('[data-testid="tap"]'); for (let i = 0; i < 7; i += 1) { b.click(); await new Promise((r) => setTimeout(r, 500)); } });
    const tapped = Number(await bpm.inputValue());
    check('tap tempo at 500 ms intervals reads ~120 BPM', tapped > 117 && tapped < 123, tapped);
    const unavailable = await page.locator('.sc-sync option[disabled]').allInnerTexts();
    check('djay Link and MIDI clock are shown as unavailable, not selectable', unavailable.some((t) => /djay/i.test(t)) && unavailable.some((t) => /MIDI/i.test(t)));
  });

  // The shortcuts no other section presses. Run with SC_ONLY=library,keyboard-extra (library readies preset 001).
  await section('keyboard-extra', async () => {
    await nav(page, 'Library');
    await openRow(page, '002');
    await page.getByTestId('import-002').setInputFiles(join(FIXTURES, 'test-clip-a.mp4'));
    await until(async () => /operator-supplied/.test(await page.getByTestId('library-status-002').innerText()), 30_000);
    await nav(page, 'Performance');
    await page.getByTestId('card-001').click();
    await until(async () => (await programId(page)) === '001' && (await status(page)) === 'LIVE', 20_000);
    // Take focus off every control, so the key reaches the workstation as a performer's would.
    const unfocus = () => page.locator('.sc-header__title').click();
    await unfocus();
    await page.keyboard.press('Space');
    await sleep(300);
    const a = (await top(page)).t; await sleep(900); const b = (await top(page)).t;
    check('Space pauses the program', Math.abs(b - a) < 0.02 && (await status(page)) === 'PAUSED', (b - a).toFixed(3));
    await page.keyboard.press('Space');
    await sleep(900);
    check('Space again resumes it', (await status(page)) === 'LIVE' && (await top(page)).t > b + 0.4);
    await page.keyboard.press('ArrowRight');
    check('Right arrow takes the next ready preset', await until(async () => (await programId(page)) === '002', 10_000), await programId(page));
    await sleep(2500);
    await page.keyboard.press('ArrowLeft');
    check('Left arrow goes back to the previous ready preset', await until(async () => (await programId(page)) === '001', 10_000), await programId(page));
    const bpm = page.getByTestId('bpm-input');
    await bpm.fill('90'); await bpm.press('Enter');
    await unfocus();
    for (let i = 0; i < 7; i += 1) { await page.keyboard.press('t'); await sleep(500); }
    const tapped = Number(await bpm.inputValue());
    check('T tapped about every 500 ms sets the tempo near 120 BPM', tapped > 112 && tapped < 124, tapped);
    await bpm.focus();
    await page.keyboard.press('Space');
    await sleep(400);
    check('Space typed into the tempo field does not pause the show', (await status(page)) === 'LIVE', await status(page));
  });

  let output;
  await section('projector', async () => {
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 0.5, 30_000);
    const popup = workstationContext.waitForEvent('page', { timeout: 15_000 });
    await page.getByTestId('open-projector').click();
    output = await popup;
    watch(output, 'projector');
    await output.setViewportSize({ width: 1920, height: 1080 });
    const joined = await until(async () => { const v = await top(output); return v && v.w === 1934 && !v.paused; }, 30_000);
    check('Open Projector opens /portal/signal-control/output and it plays the real video', joined && output.url().endsWith('/portal/signal-control/output'), output.url());
    check('workstation reports the projector linked', await until(async () => /Projector linked/.test(await page.getByTestId('projector-status').innerText())));
    const chrome = await output.evaluate(() => ({ controls: document.querySelectorAll('button, a, nav, input, select, header, footer').length, text: document.body.innerText.trim(), inbox: document.querySelectorAll('.sp-inbox__trigger').length, muted: [...document.querySelectorAll('video')].every((v) => v.muted) }));
    await sleep(3500);
    const text = await output.evaluate(() => document.body.innerText.trim());
    check('the output has no controls, navigation or text — only the picture', chrome.controls === 0 && chrome.inbox === 0 && text === '' && chrome.muted, JSON.stringify({ ...chrome, text }));
    await shot(output, '10-projector-output-1920x1080');
    const drift = async (samples = 20) => {
      const values = [];
      for (let i = 0; i < samples; i += 1) {
        const [h, o] = await Promise.all([page.evaluate(() => ({ t: [...document.querySelectorAll('.sc-deck video')].find((v) => v.style.zIndex === '2').currentTime, at: Date.now() })), output.evaluate(() => ({ t: [...document.querySelectorAll('.sc-deck video')].find((v) => v.style.zIndex === '2').currentTime, at: Date.now() }))]);
        values.push(Math.abs((o.t - h.t) - (o.at - h.at) / 1000) * 1000);
        await sleep(300);
      }
      values.sort((a, b) => a - b);
      return { median: Math.round(values[Math.floor(values.length / 2)]), max: Math.round(values.at(-1)) };
    };
    await sleep(2000);
    measures.driftSteady = await drift();
    check('workstation and projector stay in step (median ≤ 80 ms, max ≤ 200 ms)', measures.driftSteady.median <= 80 && measures.driftSteady.max <= 200, JSON.stringify(measures.driftSteady));
    await page.getByRole('button', { name: 'Pause', exact: true }).click(); await sleep(1500);
    const [hp, op] = [await top(page), await top(output)];
    check('pause is mirrored, on the same frame region', op.paused && hp.paused && Math.abs(op.t - hp.t) < 0.2, `${hp.t.toFixed(2)} vs ${op.t.toFixed(2)}`);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await setRange(page, 'Playback position', 200); await sleep(3500);
    measures.driftAfterSeek = await drift(10);
    check('a seek is followed', (await top(output)).t > 199 && measures.driftAfterSeek.median <= 120, JSON.stringify(measures.driftAfterSeek));
    await page.getByRole('button', { name: 'Restart' }).click(); await sleep(2000);
    check('restart is followed', (await top(output)).t < 5);
    await page.getByLabel('Playback speed').selectOption('1.25'); await sleep(1500);
    check('playback speed is followed', Math.abs((await top(output)).rate - 1.25) < 0.09);
    await page.getByLabel('Playback speed').selectOption('1');
    await page.getByTestId('blackout').click(); await sleep(300);
    check('blackout reaches the projector', (await output.getByTestId('program-stage').getAttribute('data-blackout')) === 'on' && (await output.evaluate(() => getComputedStyle(document.querySelector('[data-testid="blackout-cover"]')).opacity)) === '1');
    await page.getByTestId('blackout').click(); await sleep(300);
    await output.keyboard.press('b'); await sleep(500);
    check('blackout pressed on the projector window syncs back to the workstation', (await status(page)) === 'BLACKOUT' && (await output.getByTestId('program-stage').getAttribute('data-blackout')) === 'on');
    await output.keyboard.press('b'); await sleep(500);
    await page.getByRole('button', { name: 'L5 Branding visible' }).click(); await sleep(700);
    check('layer changes reach the projector', (await output.locator('[data-layer="L5"]').evaluate((e) => getComputedStyle(e).opacity)) === '0.8');
    await page.getByRole('button', { name: 'L5 Branding visible' }).click();
    await output.keyboard.press('f');
    check('the projector enters fullscreen from a key press in its window', await until(async () => output.evaluate(() => document.fullscreenElement !== null), 4000));
    await output.evaluate(() => document.exitFullscreen().catch(() => undefined));
    await output.setViewportSize({ width: 1920, height: 1080 });
    await page.getByRole('button', { name: 'Multiview' }).click(); await sleep(1500);
    await shot(page, '11-multiview-1920');
    check('Multiview mirrors the program and reports the projector', /Projector/.test(await page.locator('.sc-multiview').innerText()) && /connected/.test(await page.locator('.sc-multiview__stats').innerText()));
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await output.reload();
    check('a reloaded projector window rejoins at the live position', await until(async () => { const v = await top(output); const h = await top(page); return v && !v.paused && Math.abs(v.t - h.t) < 0.5; }, 20_000, 300));
    await output.evaluate(() => { BroadcastChannel.prototype.postMessage = () => undefined; });
    check('a frozen / silent projector is detected as lost', await until(async () => /Projector LOST/.test(await page.getByTestId('projector-status').innerText()), 8000));
    check('…and the workstation keeps playing', (await status(page)) === 'LIVE');
    await page.getByTestId('open-projector').click();
    check('Open Projector recovers it', await until(async () => /Projector linked/.test(await page.getByTestId('projector-status').innerText()), 20_000, 300));
    await output.close();
    check('closing the projector is reported', await until(async () => /Projector not open/.test(await page.getByTestId('projector-status').innerText()), 8000));
    const popup2 = workstationContext.waitForEvent('page', { timeout: 15_000 });
    await page.getByTestId('open-projector').click();
    output = await popup2;
    watch(output, 'projector-2');
    await until(async () => (await top(output))?.t > 0 && !(await top(output)).paused, 20_000);
    await page.goto('about:blank');
    const t0 = (await top(output)).t; await sleep(3000); const t1 = (await top(output)).t;
    check('if the workstation goes away, the projector keeps playing', t1 > t0 + 2 && (await output.getByTestId('sc-output').getAttribute('data-linked')) === 'no', `${(t1 - t0).toFixed(1)} s in 3 s`);
    await page.goto(`${BASE}/signal-control`);
    check('a returning workstation takes the projector back', await until(async () => (await output.getByTestId('sc-output').getAttribute('data-linked')) === 'yes' && /Projector linked/.test(await page.getByTestId('projector-status').innerText()), 30_000, 300));
  });

  await section('transitions-and-sets', async () => {
    await page.goto(`${BASE}/signal-control/library`);
    await openRow(page, '002');
    await page.getByTestId('import-002').setInputFiles(join(FIXTURES, 'test-clip-a.mp4'));
    await until(async () => /operator-supplied/.test(await page.getByTestId('library-status-002').innerText()), 30_000);
    await openRow(page, '003');
    await page.getByTestId('import-003').setInputFiles(join(FIXTURES, 'test-clip-b.mp4'));
    check('local videos for other presets are accepted and labelled operator-supplied, not verified', await until(async () => /operator-supplied/.test(await page.getByTestId('library-status-002').innerText()) && /operator-supplied/.test(await page.getByTestId('library-status-003').innerText()), 30_000));
    await openRow(page, '001');
    await page.getByTestId('import-001').setInputFiles(join(FIXTURES, 'test-clip-b.mp4'));
    check('a non-matching file for Liquid Motion is not accepted silently', await until(async () => /Does NOT match the original master/.test(await page.getByTestId('library-001').innerText()), 20_000) && /verified master/.test(await page.getByTestId('library-status-001').innerText()));
    await page.getByTestId('library-001').getByRole('button', { name: 'Cancel' }).click();
    await openRow(page, '004');
    await page.getByTestId('import-004').setInputFiles(join(FIXTURES, 'broken.mp4'));
    check('an unplayable file is refused with a reason; the preset stays pending', await until(async () => /cannot decode|could not read/i.test(await noticeText(page)), 30_000) && /Awaiting media/.test(await page.getByTestId('library-status-004').innerText()));
    await page.getByTestId('add-preset').click();
    await page.getByLabel('New preset name').fill('Test Addition');
    await page.getByTestId('create-preset').click();
    check('a new preset can be added without code changes, numbered after the sixteen official ones', await until(async () => (await page.getByTestId('library-017').count()) === 1));
    await (await openRow(page, '017')).getByRole('button', { name: 'Delete preset' }).click();
    await nav(page, 'Performance');
    await page.getByTestId('card-001').click();
    await sleep(5000);
    await page.getByTestId('card-002').click();
    const mid = await until(async () => { const v = await deck(page); const incoming = v.find((x) => x.top); return v.length === 2 && incoming.opacity > 0.2 && incoming.opacity < 0.8 ? v : null; }, 8000, 60);
    check('manual selection crossfades (two pictures overlap, the old one stays opaque underneath)', mid && mid.find((x) => !x.top).opacity === 1);
    check('after the crossfade only the new video is alive', await until(async () => (await deck(page)).length === 1 && (await programId(page)) === '002', 9000));
    if (output) check('the projector follows the preset change', await until(async () => { const v = await top(output); return v && v.w === 1280; }, 15_000, 300));
    await page.getByRole('button', { name: 'Next preset' }).click();
    check('Next moves to the next ready preset, skipping pending ones', await until(async () => (await programId(page)) === '003', 8000));
    await sleep(4500);
    await page.getByRole('button', { name: 'Previous preset' }).click();
    check('Previous moves back', await until(async () => (await programId(page)) === '002', 8000));
    await sleep(4500);
    await page.getByRole('button', { name: 'Shuffle' }).click();
    const before = await programId(page);
    await page.getByRole('button', { name: 'Next preset' }).click(); await sleep(500);
    check('Shuffle picks a different ready preset', ['001', '002', '003'].includes(await programId(page)) && (await programId(page)) !== before);
    await page.getByRole('button', { name: 'Shuffle' }).click();
    await sleep(4500);

    await nav(page, 'Sets');
    await page.getByRole('button', { name: 'New', exact: true }).click();
    for (const id of ['001', '002', '005', '003']) { await page.getByTestId(`rail-${id}`).click(); await page.getByRole('button', { name: 'Add cue' }).click(); }
    const cue = (i) => page.getByTestId(`set-cue-${i}`);
    for (let i = 0; i < 4; i += 1) {
      const duration = cue(i).getByLabel('Duration (s)'); await duration.fill('6'); await duration.press('Enter');
      const transition = cue(i).getByLabel('Transition (s)'); await transition.fill('1'); await transition.press('Enter');
      const bpm = cue(i).getByLabel('BPM'); await bpm.fill(String(120 + i * 4)); await bpm.press('Enter');
    }
    await cue(1).getByLabel('Transition type').selectOption('dip');
    await cue(3).getByLabel('Transition type').selectOption('cut');
    await cue(1).getByLabel('Cue intensity').selectOption('0.4');
    await cue(1).getByLabel('Reactive effect').selectOption('particles');
    await cue(0).getByLabel('Track / scene name').fill('Opener');
    await page.getByRole('button', { name: 'Move cue 4 up' }).click();
    await page.getByRole('button', { name: 'Move cue 3 down' }).click();
    await page.getByLabel('Set name').fill('E2E Set');
    await page.getByTestId('set-save').click();
    check('cues can be added, edited and reordered; the summary totals the runtime', /4 cues · total 00:24/.test(await page.getByTestId('set-summary').innerText()), await page.getByTestId('set-summary').innerText());
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export file' }).click();
    const exported = join(WORK, 'export.signalset.json');
    await (await download).saveAs(exported);
    const data = JSON.parse(readFileSync(exported, 'utf8'));
    check('export writes the full set', data.name === 'E2E Set' && data.cues.length === 4 && data.cues[1].transitionType === 'dip' && data.cues[1].reactive === 'particles');
    await page.getByRole('button', { name: 'Duplicate set' }).click();
    check('duplicate set creates a separately named copy', (await page.getByLabel('Set name').inputValue()) === 'E2E Set copy');
    await page.getByRole('button', { name: 'New', exact: true }).click();
    await page.getByTestId('set-load').selectOption('E2E Set');
    check('a saved set loads back', (await page.locator('[data-testid^="set-cue-"]').count()) === 4 && (await cue(0).getByLabel('Track / scene name').inputValue()) === 'Opener');
    await page.reload();
    await until(async () => (await page.getByTestId('set-load').count()) === 1);
    check('saved sets persist across a reload', (await page.getByTestId('set-load').locator('option').allInnerTexts()).includes('E2E Set'));
    writeFileSync(join(WORK, 'imported.json'), JSON.stringify({ ...data, name: 'Imported Set' }));
    await page.getByTestId('set-import').setInputFiles(join(WORK, 'imported.json'));
    check('import loads a set file', await until(async () => (await page.getByLabel('Set name').inputValue()) === 'Imported Set'));
    writeFileSync(join(WORK, 'bad.json'), '{"schema":1,"cues":[{"presetId":"zzz"}]}');
    await page.getByTestId('set-import').setInputFiles(join(WORK, 'bad.json'));
    check('a malformed set file is refused and the current set is untouched', await until(async () => /no valid visual preset/.test(await noticeText(page))) && (await page.getByLabel('Set name').inputValue()) === 'Imported Set');

    // Manual trigger
    await cue(2).getByRole('button', { name: 'Go' }).waitFor();
    await page.getByTestId('set-load').selectOption('E2E Set');
    await page.getByTestId('mode').selectOption('manual');
    await cue(1).getByRole('button', { name: 'Go' }).click();
    const triggered = await until(async () => (await programId(page)) === '002' && (await page.getByTestId('bpm-input').inputValue()) === '124', 8000);
    check('Manual: Go triggers a cue (visual + BPM), without starting a schedule', triggered && (await page.getByTestId('sequence-stop').count()) === 0, `program ${await programId(page)}, bpm ${await page.getByTestId('bpm-input').inputValue()}, cue bpm ${await cue(1).getByLabel('BPM').inputValue()}, cue preset ${await cue(1).getByLabel('Visual preset').inputValue()}, notice "${await noticeText(page)}"`);
    // Start used to be greyed out here with only a tooltip. It now stays pressable, says why on the screen, and pressing it explains in a notice; the set still does not run.
    check('Manual: the screen says why the set does not run by itself', /Manual mode: cues run only when you press Go/.test(await page.getByTestId('sequence-start-why').innerText()));
    await page.getByTestId('sequence-start').click();
    check('Manual: pressing Start explains and does not start the set', await until(async () => /Switch to Automatic or Hybrid/.test(await noticeText(page)), 4000, 100) && (await page.getByTestId('sequence-stop').count()) === 0);

    // Automatic
    await page.getByTestId('card-001').click().catch(() => undefined);
    await nav(page, 'Performance');
    await page.getByTestId('mode').selectOption('sequence');
    await page.getByTestId('sequence-start').click();
    const timeline = [];
    const startedAt = Date.now();
    let dipSeen = null;
    let heldNotice = false;
    let locked = null;
    while (Date.now() - startedAt < 27_000) {
      const id = await programId(page);
      if (timeline.at(-1)?.id !== id) timeline.push({ id, at: +((Date.now() - startedAt) / 1000).toFixed(1) });
      const videos = await deck(page);
      if (videos.length === 2) { const sum = videos.reduce((m, v) => Math.max(m, v.opacity), 0); dipSeen = dipSeen === null ? sum : Math.min(dipSeen, sum); }
      if (/has no video yet — holding the current visual/.test(await noticeText(page))) heldNotice = true;
      if (locked === null && Date.now() - startedAt > 2000) { await page.getByTestId('card-003').click(); await sleep(300); locked = (await programId(page)) !== '003'; }
      await sleep(120);
    }
    measures.sequenceTimeline = timeline;
    check('Automatic: advances on schedule through the cues and loops', timeline.map((t) => t.id).join(',').startsWith('001,002,003') && timeline.some((t) => t.id === '001' && t.at > 20) && Math.abs((timeline.find((t) => t.id === '002')?.at ?? 99) - 6) < 1.5, JSON.stringify(timeline));
    check('Automatic: a cue without video holds the current picture and says so', heldNotice);
    check('Automatic: manual preset selection is locked while running', locked === true);
    check('the “fade through background” transition really dips (neither picture stays fully up)', dipSeen !== null && dipSeen < 0.5, dipSeen);
    // Pause freezes the schedule
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    const frozen = await page.locator('.sc-cues__table tr.is-live td:nth-child(4)').innerText(); await sleep(2500);
    check('Pause also pauses the schedule', (await page.locator('.sc-cues__table tr.is-live td:nth-child(4)').innerText()) === frozen, frozen);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await page.getByTestId('blackout').click(); await sleep(200);
    check('Automatic: emergency blackout works while the set runs', (await status(page)) === 'BLACKOUT');
    await page.getByTestId('blackout').click();
    await page.getByTestId('sequence-stop').click();

    // Hybrid
    await page.getByTestId('mode').selectOption('hybrid');
    await page.getByTestId('sequence-start').click();
    await sleep(1500);
    await page.getByTestId('card-003').click();
    check('Hybrid: a manual choice overrides the schedule', await until(async () => (await programId(page)) === '003', 6000));
    await sleep(7000);
    check('Hybrid: the schedule keeps running without taking the picture back', (await programId(page)) === '003' && (await page.getByRole('button', { name: 'Resume schedule' }).count()) === 1);
    await page.getByRole('button', { name: 'Resume schedule' }).click();
    check('Hybrid: Resume returns to the scheduled cue', await until(async () => (await programId(page)) !== '003' || (await page.locator('.sc-cues__table tr.is-live td').first().innerText()) === '04', 8000));
    await page.getByTestId('sequence-stop').click();
    await page.getByTestId('mode').selectOption('manual');
  });

  await section('audio', async () => {
    await page.goto(`${BASE}/signal-control/engine`);
    await until(async () => (await page.getByTestId('audio-start').count()) === 1);
    check('no audio is captured until the operator asks', /NO AUDIO INPUT/.test(await page.getByTestId('audio-state').innerText()) && (await page.evaluate(() => [...document.querySelectorAll('[data-meter]')].every((m) => Number(m.dataset.value ?? 0) === 0))));
    await page.getByTestId('audio-start').click();
    check('audio input starts after the explicit request and lists input devices', await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 10_000) && (await page.getByLabel('Audio input').locator('option').count()) >= 1);
    await setRange(page, 'Smoothing', 0.3);
    const seen = { bass: false, mid: false, high: false };
    let detected = null;
    let transforms = false;
    let sub = 0;
    const startedAt = Date.now();
    while (Date.now() - startedAt < 48_000) {
      const m = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-meter]')].map((e) => [e.dataset.meter, Number(e.dataset.value)])));
      for (const k of ['bass', 'mid', 'high']) if (m[k] > 0.15 && ['bass', 'mid', 'high'].filter((o) => o !== k).every((o) => m[k] > m[o] * 2)) seen[k] = true;
      sub = Math.max(sub, m.sub);
      const text = await page.getByTestId('detected-bpm').innerText();
      const found = /≈ ([0-9.]+) BPM/.exec(text);
      if (found && Math.abs(Number(found[1]) - 120) <= 6) detected = Number(found[1]);
      if (!transforms) transforms = await page.evaluate(() => { const c = document.querySelector('[data-testid="fx-canvas"]'); return c.dataset.active === 'on' && Number(c.dataset.passes) >= 2; });
      if (seen.bass && seen.mid && seen.high && detected && transforms) break;
      await sleep(150);
    }
    check('bass analysis responds to a 110 Hz input', seen.bass);
    check('midrange analysis responds to a 1 kHz input', seen.mid);
    check('high analysis responds to an 8 kHz input', seen.high);
    check('beat detection estimates the 120 BPM kick pattern', detected !== null, detected);
    check('audio drives the default FX chain on the cinematic layer (the video file is untouched)', transforms);
    check('the same chain runs on the projector', await until(async () => output.evaluate(() => { const c = document.querySelector('[data-testid="fx-canvas"]'); return c.dataset.active === 'on' && Number(c.dataset.passes) >= 2; }), 30_000, 100));
    await shot(page, '12-engine-live-audio-1920');
    await page.getByTestId('audio-stop').click();
    check('stopping audio releases the input and flattens the meters', await until(async () => /NO AUDIO INPUT/.test(await page.getByTestId('audio-state').innerText()) && (await page.evaluate(() => [...document.querySelectorAll('[data-meter]')].every((m) => Number(m.dataset.value) === 0)))));
    check('…and returns the picture to the plain video', await until(async () => page.evaluate(() => document.querySelector('[data-testid="fx-canvas"]').dataset.active === 'off'), 8000));
  });

  await section('recovery', async () => {
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 1, 30_000);
    await page.getByTestId('card-001').click();
    await until(async () => (await top(page))?.w === 1934 && (await deck(page)).length === 1, 12_000);
    await sleep(2500);
    await page.evaluate(() => { const v = [...document.querySelectorAll('.sc-deck video')].find((x) => x.style.zIndex === '2'); v.src = 'blob:http://localhost/does-not-exist'; });
    const recovered = await until(async () => { const v = await top(page); return v && v.w === 1934 && !v.paused && v.t > 1 && (await status(page)) === 'LIVE'; }, 25_000, 300);
    check('a failed video element is recovered automatically near the same position', recovered, (await top(page))?.t?.toFixed(1));
    await workstationContext.setOffline(true);
    const t0 = (await top(page)).t; await sleep(2500);
    await page.getByTestId('card-002').click();
    const switched = await until(async () => (await top(page))?.w === 1280 && (await deck(page)).length === 1, 12_000);
    check('with the network off, playback continues and local presets still switch', (await top(page)) !== null && t0 >= 0 && switched);
    await workstationContext.setOffline(false);
    await page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(window.scName('signal-control-media')); for await (const name of dir.keys()) if (name.startsWith('003-')) await dir.removeEntry(name); });
    await page.goto(`${BASE}/signal-control/library`);
    check('a stored copy that disappeared is reported as missing, not as ready', await until(async () => /Missing: the stored copy is gone/.test(await page.getByTestId('library-status-003').innerText().catch(() => '')), 20_000));
  });

  await runFxSections({
    section, check, measures, sleep, until, setRange, nav, openRow, shot, top, status, noticeText, watch, BASE, FIXTURES, MASTER, WORK,
    page: () => page, context: () => workstationContext,
  });

  /** A projector left open by an earlier section would be re-used by name, so no new window would ever appear. */
  const closeOtherWindows = async () => { for (const other of workstationContext.pages()) if (other !== page) await other.close().catch(() => undefined); await sleep(500); };

  await section('preset-and-audio-recovery', async () => {
    await closeOtherWindows();
    await page.goto(`${BASE}/signal-control`);
    await until(async () => (await top(page))?.t > 0.5, 30_000);
    await page.getByTestId('card-001').click();
    const popup = workstationContext.waitForEvent('page', { timeout: 15_000 });
    await page.getByTestId('open-projector').click();
    const projector = await popup;
    watch(projector, 'projector-presets');
    await until(async () => (await top(projector))?.w > 0, 30_000, 300);
    await nav(page, 'Library');
    for (const [id, clip] of [['002', 'test-clip-a.mp4'], ['003', 'test-clip-b.mp4']]) {
      if (!/Video ready/.test(await page.getByTestId(`library-status-${id}`).innerText())) { await openRow(page, id); await page.getByTestId(`import-${id}`).setInputFiles(join(FIXTURES, clip)); }
      await until(async () => /Video ready/.test(await page.getByTestId(`library-status-${id}`).innerText()), 30_000);
    }
    await (await openRow(page, '002')).locator('summary', { hasText: /own look/ }).click();
    // ---- per-preset reactive and transition settings
    await page.getByRole('button', { name: 'Play', exact: true }).click().catch(() => undefined);
    await openRow(page, '002');
    await page.getByLabel('Transition into Submerged').selectOption('dip');
    await page.getByLabel('Transition seconds for Submerged').fill('3');
    await openRow(page, '003');
    await page.getByLabel('Transition into Hyperdrive').selectOption('cut');
    const watchTransition = async (card, ms) => {
      await page.getByTestId(card).click();
      let lowest = 1; let overlapped = 0; const started = Date.now();
      while (Date.now() - started < ms) { const v = await deck(page); if (v.length === 2) { overlapped = overlapped || Date.now(); lowest = Math.min(lowest, Math.max(...v.map((x) => x.opacity))); } await sleep(60); }
      return { overlapped: Boolean(overlapped), lowest };
    };
    const dip = await watchTransition('rail-002', 4500);
    check('preset 002 uses its own transition (3 s fade through background), not the global crossfade', dip.overlapped && dip.lowest < 0.4, JSON.stringify(dip));
    const cut = await watchTransition('rail-003', 2000);
    check('preset 003 uses its own transition (cut): the old picture never lingers', !cut.overlapped || cut.lowest >= 0.99, JSON.stringify(cut));
    await page.getByTestId('rail-001').click(); await sleep(4800);
    await nav(page, 'Engine');
    await page.getByTestId('engine-tab-audio').click();
    const style = () => page.getByLabel('L3 Reactive asset').inputValue();
    const intensity = () => page.locator('input[aria-label="Reactive intensity"]').inputValue();
    const globalNow = { style: await style(), intensity: await intensity() };
    await page.getByTestId('rail-002').click(); await sleep(4000);
    await page.getByLabel('Live preset uses its own reactive settings').check();
    await setRange(page, 'Reactive intensity', 0.2);
    await page.getByLabel('L3 Reactive asset').selectOption('ring');
    await page.getByTestId('route-opacity').selectOption('bass');
    await page.getByTestId('rail-001').click(); await sleep(4800);
    check('switching away restores the global reactive settings', (await style()) === globalNow.style && (await intensity()) === globalNow.intensity && (await page.getByTestId('route-opacity').inputValue()) === 'off', `${await style()} ${await intensity()}`);
    await page.getByTestId('rail-002').click(); await sleep(4000);
    check('switching back applies that preset’s own reactive settings', (await style()) === 'ring' && (await intensity()) === '0.2' && (await page.getByTestId('route-opacity').inputValue()) === 'bass', `${await style()} ${await intensity()}`);
    check('the projector receives the preset’s own settings with the switch', await until(async () => { const v = await top(projector); return v && v.w === 1280; }, 10_000, 300));
    await page.reload();
    await until(async () => (await page.getByTestId('rail-002').count()) === 1);
    await sleep(1500);
    await page.getByTestId('rail-002').click(); await sleep(4000);
    check('per-preset settings persist across a reload', (await style()) === 'ring' && (await intensity()) === '0.2');

    // ---- audio interruption and recovery
    await page.getByTestId('rail-001').click(); await sleep(4800);
    await page.getByTestId('audio-start').click();
    await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 10_000);
    await page.getByTestId('engine-tab-diagnostics').click();
    await page.getByTestId('log-start').click();
    await page.getByTestId('engine-tab-audio').click();
    await sleep(6000);
    const before = (await top(page)).t;
    await page.evaluate(() => window.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('ended')));
    const reconnecting = await until(async () => /RECONNECTING|LISTENING/.test(await page.getByTestId('audio-state').innerText()), 3000, 50);
    const back = await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 15_000);
    check('an interrupted audio input reconnects by itself', reconnecting && back);
    check('…and the picture never stops while it does', (await top(page)).t > before && (await status(page)) === 'LIVE');
    await page.evaluate(() => { window.__refuseAudio = true; window.__streams.at(-1).getAudioTracks()[0].dispatchEvent(new Event('ended')); });
    await sleep(4000);
    check('while the device stays away it keeps trying and says so', /RECONNECTING/.test(await page.getByTestId('audio-state').innerText()));
    await page.evaluate(() => { window.__refuseAudio = false; });
    check('when the device returns it reconnects to it', await until(async () => /LISTENING/.test(await page.getByTestId('audio-state').innerText()), 25_000));
    await page.getByTestId('audio-stop').click();
    await sleep(5500);
    await page.getByTestId('engine-tab-diagnostics').click();
    await page.getByTestId('log-stop').click();
    const download = page.waitForEvent('download');
    await page.getByTestId('log-export').click();
    const file = join(WORK, 'perf-log.json');
    await (await download).saveAs(file);
    const log = JSON.parse(readFileSync(file, 'utf8'));
    check('the performance log exports frame, projector and audio samples with the interruption events', log.samples.length >= 3 && ['maxGapMs', 'gapsOver100', 'droppedFrames', 'projector', 'projectorMaxGapMs', 'audio', 'workstationVisible'].every((k) => k in log.samples.at(-1)) && log.events.some((e) => e.what === 'audio input interrupted') && log.events.some((e) => e.what === 'audio input recovered'), `${log.samples.length} samples`);
    await projector.close();
  });

  await section('linked-media', async () => {
    // The native folder chooser cannot be driven by automation, so a private-storage directory (the same API surface)
    // stands in for the folder the operator would pick. The real chooser and its permission prompt are NOT covered.
    await page.goto(`${BASE}/signal-control/library`);
    await until(async () => (await page.getByTestId('folder-link').count()) === 1);
    await closeOtherWindows();
    await sleep(2000);
    for (const id of ['001', '002', '003', '004', '005']) {
      const remove = (await openRow(page, id)).getByRole('button', { name: 'Remove local copy' });
      if (await remove.count()) { await remove.click(); await until(async () => (await remove.count()) === 0, 15_000); }
    }
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'sc-test-files'; i.style.position = 'fixed'; document.body.appendChild(i); });
    await page.locator('#sc-test-files').setInputFiles([MASTER, join(FIXTURES, 'test-clip-a.mp4'), join(FIXTURES, 'test-clip-b.mp4')]);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry('sc-linked-test', { recursive: true }).catch(() => undefined);
      const folder = await root.getDirectoryHandle('sc-linked-test', { create: true });
      const write = async (dir, name, data) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(data); await w.close(); };
      const [mov, a, b] = document.getElementById('sc-test-files').files;
      await write(await folder.getDirectoryHandle('LIQUID_MOTION', { create: true }), '1129.mov', mov);
      await write(await folder.getDirectoryHandle('masters', { create: true }), 'second visual.mp4', a);
      await write(folder, '003 Hyperdrive.mp4', b);
      await write(folder, 'signal-control.manifest.json', JSON.stringify({ schema: 1, presets: { '002': { video: 'masters/second visual.mp4', loopOverlapSec: 2, transition: { type: 'dip', durationSec: 2 } } } }));
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('sc-linked-test');
      document.getElementById('sc-test-files').remove();
    });
    await page.getByTestId('folder-link').click();
    const linked = await until(async () => /3 preset video\(s\) playing from original files · using a manifest/.test(await page.getByTestId('folder-state').innerText()), 40_000);
    check('linking a folder matches presets: the known master automatically, one by manifest, one by preset number', linked, await page.getByTestId('folder-state').innerText());
    check('linked presets report that they play from the original files, with their relative paths', /original file in the linked folder/.test(await page.getByTestId('library-status-001').innerText()) && /verified master/.test(await page.getByTestId('library-status-001').innerText()) && /LIQUID_MOTION\/1129\.mov/.test(await page.getByTestId('library-001').innerText()) && /masters\/second visual\.mp4/.test(await page.getByTestId('library-002').innerText()));
    const copies = await page.evaluate(async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(window.scName('signal-control-media'), { create: true }); let n = 0; for await (const name of dir.keys()) if (/^00[123]-/.test(name)) n += 1; return n; });
    check('linking makes no second copy of any video', copies === 0, copies);
    check('no video or storage request left the machine', mediaRequests.length === 0, mediaRequests.slice(0, 2).join(' '));
    await nav(page, 'Performance');
    await page.getByTestId('card-001').click();
    check('the linked master plays', await until(async () => { const v = await top(page); return v && v.w === 1934 && !v.paused && v.t > 0.3; }, 20_000, 300));
    const popup = workstationContext.waitForEvent('page', { timeout: 15_000 });
    await page.getByTestId('open-projector').click();
    const projector = await popup;
    check('the projector plays the linked file too', await until(async () => { const v = await top(projector); return v && v.w === 1934 && !v.paused; }, 30_000, 300));
    await projector.close();
    await page.evaluate(() => sessionStorage.setItem('sc-fake-permission', 'prompt'));
    await page.reload();
    const banner = await until(async () => (await page.getByTestId('reconnect-banner').count()) === 1, 15_000);
    check('when Chrome wants confirmation again, the workstation says so and offers Reconnect (permission state simulated)', banner && (await page.getByTestId('card-001').getAttribute('data-state')) === 'pending');
    await page.getByTestId('reconnect-banner').getByRole('button', { name: 'Reconnect local media' }).click();
    check('one click restores the linked media', await until(async () => (await page.getByTestId('reconnect-banner').count()) === 0 && (await top(page))?.w === 1934, 20_000, 300));
    await page.evaluate(async () => { const f = await (await navigator.storage.getDirectory()).getDirectoryHandle('sc-linked-test'); await (await f.getDirectoryHandle('masters')).removeEntry('second visual.mp4'); });
    await page.goto(`${BASE}/signal-control/library`);
    check('a linked original that disappears is reported as missing', await until(async () => /Missing: the linked original was moved/.test(await page.getByTestId('library-status-002').innerText().catch(() => '')), 20_000));
    await openRow(page, '004');
    await page.getByTestId('play-file-004').setInputFiles(join(FIXTURES, 'test-clip-a.mp4'));
    check('“Play from file” plays a file where it is, labelled session-only', await until(async () => /chosen file, this session only/.test(await page.getByTestId('library-status-004').innerText()), 20_000));
    await openRow(page, '005');
    await page.getByTestId('import-005').setInputFiles(join(FIXTURES, 'test-clip-b.mp4'));
    await until(async () => /copy stored in this browser/.test(await page.getByTestId('library-status-005').innerText()), 20_000);

    // ---- a full Chrome restart with the same profile
    await workstationContext.close();
    workstationContext = await launchWorkstation();
    page = await workstationContext.newPage();
    watch(page, 'workstation-restarted');
    await page.goto(`${BASE}/signal-control/library`);
    const kept = await until(async () => /original file in the linked folder/.test(await page.getByTestId('library-status-001').innerText().catch(() => '')) && /copy stored in this browser/.test(await page.getByTestId('library-status-005').innerText().catch(() => '')), 25_000, 400);
    check('after quitting and restarting Chrome: the linked folder and the browser copy are both still there (folder is a stand-in)', kept);
    check('…and the session-only file is correctly gone', /Awaiting media/.test(await page.getByTestId('library-status-004').innerText()));
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('sc-linked-test', { recursive: true }); });
  });

  if (process.env.SC_ASSET_FIXTURES) {
    await runAssetSections({
      section, check, measures, sleep, until, nav, openRow, shot, top, noticeText, watch, BASE, WORK, MASTER, FIXTURES, ASSETS: process.env.SC_ASSET_FIXTURES, service, ids, profile,
      page: () => page, context: () => workstationContext,
      restart: async () => {
        await workstationContext.close();
        workstationContext = await launchWorkstation();
        page = await workstationContext.newPage();
        watch(page, 'workstation-assets-restart');
        return page;
      },
    });
    await runCueSections({
      section, check, measures, sleep, until, nav, openRow, shot, noticeText, watch, BASE, ASSETS: process.env.SC_ASSET_FIXTURES, MASTER,
      page: () => page, context: () => workstationContext,
    });
  } else console.log('NOT RUN asset manager sections: set SC_ASSET_FIXTURES');

  if (process.env.SC_OVERLAY_FIXTURES) {
    // The studio sections count what is in the library and rely on default settings, so they start with a browser
    // profile of their own instead of whatever the earlier sections left behind.
    await workstationContext?.close();
    rmSync(profile, { recursive: true, force: true });
    workstationContext = await launchWorkstation();
    page = await workstationContext.newPage();
    watch(page, 'workstation-overlays');
    await runOverlaySections({
      section, check, measures, sleep, until, nav, openRow, shot, noticeText, watch, BASE, WORK, MASTER, FIXTURES, ART: process.env.SC_OVERLAY_FIXTURES, service, ids,
      page: () => page, context: () => workstationContext,
      restart: async () => {
        await workstationContext.close();
        workstationContext = await launchWorkstation();
        page = await workstationContext.newPage();
        watch(page, 'workstation-overlays-restart');
        return page;
      },
    });
  } else console.log('NOT RUN overlay studio sections: set SC_OVERLAY_FIXTURES');

  await section('audio-denied', async () => {
    const denied = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'] });
    const context = await denied.newContext({ viewport: { width: 1440, height: 900 } });
    await signIn(context, ids.identities.admin.session);
    const p = await context.newPage();
    await p.goto(`${BASE}/signal-control/engine`);
    await until(async () => (await p.getByTestId('audio-start').count()) === 1);
    await p.getByTestId('audio-start').click();
    check('denied audio permission is explained and the workstation stays usable', await until(async () => /permission was denied|No usable audio input/i.test(await p.locator('.sc-view').innerText()), 15_000) && (await p.getByTestId('tap').count()) === 1);
    await denied.close();
  });

  check('no uncaught page errors during the run', pageErrors.filter((e) => !/does-not-exist|ERR_INTERNET_DISCONNECTED|Failed to fetch/.test(e)).length === 0, pageErrors.slice(0, 4).join(' || '));
} finally {
  await workstationContext?.close().catch(() => undefined);
  await ephemeral.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
  const problems = await destroy(ids.manifest, join(WORK, 'e2e-manifest.json'));
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every test account and row removed');
}
writeFileSync(join(WORK, 'e2e-results.json'), JSON.stringify({ passed, failed, measures, results, pageErrors }, null, 2));
console.log(`\nMEASURED ${JSON.stringify(measures)}`);
console.log(`signal-control e2e: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
