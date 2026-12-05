// Stage D.0: playback scenarios, run the same way on the unchanged and the corrected build. Every video element in both
// windows is watched continuously (the earlier test watched only the element on top when each 5 s window began).
//   picture gap  — no new frame from any element that makes up at least 30% of the visible picture, over 100 ms;
//   media error  — an error event from a video element that still had a source;
//   revoked live — a temporary file link released while a video element in that window still pointed at it.
//   node --env-file=<.env.integration> tests/signal-control/d0-pauses.mjs [linked,copy,session]
//   SC_SHORT_CLIP: a short video for the short-loop scenario (copy and session only). SC_ONLY_SCENARIOS: a comma list.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, identities, openShow, sleep, until } from './d0-harness.mjs';

const { work } = env();
const MODES = (process.argv[2] ?? 'linked').split(',');
const SHORT = process.env.SC_SHORT_CLIP ?? null;

const RECORDER = () => {
  const log = []; let pictureGaps = []; let mediaErrors = []; let revokedLive = [];
  let nextId = 0; let lastPicture = -1; let pictureFrames = 0; let elements = 0; let longestGap = 0;
  const stamp = () => Math.round(performance.timeOrigin + performance.now());
  const note = (entry) => { log.push({ at: stamp(), ...entry }); if (log.length > 300) log.shift(); };
  const deck = () => [...document.querySelectorAll('.sc-stage .sc-deck__videos video')];
  const live = new Set();
  const make = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object) => { const url = make(object); live.add(url); return url; };
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (url) => {
    const inUse = [...document.querySelectorAll('video')].filter((v) => v.getAttribute('src') === url).length;
    if (inUse) { revokedLive.push({ at: stamp(), inUse }); note({ what: 'revoked-live', inUse }); }
    live.delete(url);
    revoke(url);
  };
  /** How much of the visible picture an element makes up: the top one by its opacity, the one beneath by the rest. */
  const weight = (video) => {
    if (!video.isConnected || !video.getAttribute('src')) return 0;
    const top = deck().find((v) => v.style.zIndex === '2' && v.getAttribute('src'));
    const over = top ? Number(getComputedStyle(top).opacity) : 0;
    if (video === top) return over;
    return Number(getComputedStyle(video).opacity) > 0.5 ? 1 - over : 0;
  };
  const hooked = new WeakSet();
  const hook = (video) => {
    if (hooked.has(video)) return;
    hooked.add(video);
    const id = ++nextId; elements += 1;
    const state = () => ({ id, t: Math.round(video.currentTime * 100) / 100, d: Math.round((video.duration || 0) * 10) / 10, z: video.style.zIndex });
    for (const name of ['loadeddata', 'ended', 'error']) video.addEventListener(name, () => {
      note({ what: name, ...state() });
      if (name === 'error' && video.getAttribute('src')) mediaErrors.push({ at: stamp(), code: video.error?.code ?? null, message: String(video.error?.message ?? '').slice(0, 120), ...state() });
    });
    const onFrame = (_now, meta) => {
      if (weight(video) >= 0.3) {
        const shown = meta.expectedDisplayTime;
        if (lastPicture >= 0) {
          const gap = shown - lastPicture;
          if (gap > longestGap) longestGap = gap;
          if (gap > 100) pictureGaps.push({ at: stamp(), gapMs: Math.round(gap), ...state(), before: log.slice(-6) });
        }
        if (shown > lastPicture) lastPicture = shown;
        pictureFrames += 1;
      }
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  };
  new MutationObserver(() => deck().forEach(hook)).observe(document, { childList: true, subtree: true });
  window.__d0 = {
    reset() { pictureGaps = []; mediaErrors = []; revokedLive = []; lastPicture = -1; pictureFrames = 0; elements = 0; longestGap = 0; },
    /** After a deliberate seek or reopen: the jump itself must not be counted as a pause. */
    skip() { lastPicture = -1; },
    read() {
      return {
        pictureGaps, mediaErrors, revokedLive, liveLinks: live.size, pictureFrames, newElements: elements, longestGapMs: Math.round(longestGap),
        elementsNow: document.querySelectorAll('.sc-stage .sc-deck__videos video').length,
        playing: deck().some((v) => !v.paused && v.currentTime > 0), visibility: document.visibilityState,
      };
    },
  };
};

const GENERATORS = ['particles', 'rings', 'spectrum', 'grid', 'trails', 'radial'];

/** Each scenario starts from a preset on air and reports what both windows showed. Times are in seconds. */
const SCENARIOS = {
  'neo-tokyo-loops': async (t) => { await t.takeFresh('016'); await t.watch(100); },
  'submerged-loops': async (t) => { await t.takeFresh('002'); await t.watch(135); },
  // A 4:54 master: the link problem needs 30 s on air first, then the loop is brought near with the position slider.
  'liquid-motion-long': async (t) => {
    await t.takeFresh('001'); await t.watch(40);
    await t.show.page.getByLabel('Playback position').fill('276'); await sleep(1500); await t.skip();
    await t.watch(40);
  },
  'short-clip': async (t) => { await t.takeFresh('003'); await t.watch(75); },
  'overlays-on-and-off': async (t) => {
    await t.takeFresh('016');
    for (let round = 0; round < 3; round += 1) {
      for (const id of GENERATORS) await t.show.addGenerator(id);
      await t.show.nav('Performance'); await sleep(14_000 + round * 6000);
      await t.show.removeAll(); await t.show.nav('Performance'); await sleep(10_000);
    }
    await t.watch(15);
  },
  'rapid-switching-then-hold': async (t) => {
    await t.takeFresh('016');
    const order = ['001', '002', '016'];
    for (let n = 0; n < 15; n += 1) { await t.show.take(order[n % 3]); await sleep(3500); }
    await t.watch(100);
  },
  'preloaded-take': async (t) => {
    await t.takeFresh('016'); await t.watch(8);
    await t.show.nav('Performance');
    await t.show.page.getByTestId('card-002').click({ modifiers: ['Shift'] });
    const cued = await until(async () => t.show.page.evaluate(() => { const el = document.querySelector('[data-testid="next-cue"]'); return el?.dataset.preset === '002' && el.dataset.state === 'ready'; }), 30_000);
    await sleep(2000);
    await t.show.page.getByTestId('next-take').click();
    await sleep(3000);
    t.extra.cueReady = Boolean(cued);
    t.extra.usedPrepared = (await t.show.projector.getByTestId('sc-output').getAttribute('data-last-switch'))?.startsWith('preloaded') ?? false;
    await t.watch(85);
  },
  'projector-reopened': async (t) => {
    await t.takeFresh('016'); await t.watch(10);
    await t.show.projector.close(); await sleep(4000);
    await t.show.openProjector(); await sleep(6000);
    await t.show.projector.evaluate(() => window.__d0.reset());
    await t.watch(95);
  },
};
const PLAN = {
  linked: ['neo-tokyo-loops', 'submerged-loops', 'liquid-motion-long', 'overlays-on-and-off', 'rapid-switching-then-hold', 'preloaded-take', 'projector-reopened'],
  copy: ['neo-tokyo-loops', 'submerged-loops', 'liquid-motion-long', 'short-clip', 'rapid-switching-then-hold', 'preloaded-take', 'projector-reopened'],
  session: ['neo-tokyo-loops', 'short-clip', 'rapid-switching-then-hold', 'preloaded-take', 'projector-reopened'],
};

const { ids, cleanup } = await identities(work);
const results = [];
const save = () => writeFileSync(join(work, `d0-pauses-${MODES.join('-')}.json`), JSON.stringify(results, null, 1));
let show = null;
try {
  for (const mode of MODES) {
    show = await openShow({ ids, name: `pauses-${mode}`, media: mode, short: mode === 'linked' ? null : SHORT, initScripts: [RECORDER] });
    for (const scenario of PLAN[mode]) {
      if (process.env.SC_ONLY_SCENARIOS && !process.env.SC_ONLY_SCENARIOS.split(',').includes(scenario)) continue;
      if (scenario === 'short-clip' && !SHORT) { console.log(`${mode} short-clip: NOT RUN (set SC_SHORT_CLIP)`); continue; }
      const entry = { mode, scenario };
      const started = Date.now();
      const both = () => [show.page, show.projector];
      const tool = {
        show, extra: {},
        // A different preset first, so that every scenario begins with a real change to its own preset.
        takeFresh: async (preset) => { await show.take(preset === '002' ? '016' : '002'); await sleep(3000); await show.take(preset); await sleep(1500); for (const w of both()) await w.evaluate(() => window.__d0.reset()); },
        watch: async (seconds) => { await sleep(seconds * 1000); },
        skip: async () => { for (const w of both()) await w.evaluate(() => window.__d0.skip()); },
      };
      try {
        await SCENARIOS[scenario](tool);
        entry.extra = tool.extra;
        entry.workstation = await show.page.evaluate(() => window.__d0.read());
        entry.projector = await show.projector.evaluate(() => window.__d0.read());
        entry.seconds = Math.round((Date.now() - started) / 1000);
        for (const win of ['projector', 'workstation']) {
          const r = entry[win];
          const worst = r.pictureGaps.length ? Math.max(...r.pictureGaps.map((g) => g.gapMs)) : 0;
          const over250 = r.pictureGaps.filter((g) => g.gapMs >= 250).length;
          console.log(`${mode.padEnd(7)} ${scenario.padEnd(26)} ${win.padEnd(11)} gaps>100ms ${String(r.pictureGaps.length).padStart(2)} (>=250ms ${over250}, worst ${worst} ms) · media errors ${r.mediaErrors.length} · revoked live ${r.revokedLive.length} · frames ${r.pictureFrames} · new videos ${r.newElements} · live links ${r.liveLinks} · playing ${r.playing}${Object.keys(tool.extra).length && win === 'projector' ? ` · ${JSON.stringify(tool.extra)}` : ''}`);
        }
      } catch (error) {
        entry.failed = error.message.split('\n').slice(0, 4).join(' / ');
        console.log(`${mode} ${scenario}: SCENARIO DID NOT COMPLETE: ${entry.failed}`);
        process.exitCode = 1;
      }
      results.push(entry); save();
    }
    console.log(`${mode}: page errors ${show.pageErrors.length} ${show.pageErrors.slice(0, 3).join(' | ')}`);
    await show.close(); show = null;
  }
} catch (error) {
  console.log('FAILED', error.message.split('\n').slice(0, 5).join(' / '));
  process.exitCode = 1;
} finally {
  await show?.close();
  await cleanup();
  save();
}
process.exit(process.exitCode ?? 0);
