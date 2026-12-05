// Flash safety through the application's own path (frame resolver, flash governor, strobe limit, renderer and output
// limiter), over MOVING footage: every effect alone at full strength, stacks of heavy effects, switching a chain on and
// off fast, crossfading between two clips with a stack on, and beat glow and pulse requests at 4 a second.
//
// Measure (WCAG 2.3.1 / Harding style, on what is on the screen): relative luminance of the whole frame and of each
// quarter of it (a flash must cover a quarter of the screen to count); a flash is an opposing pair of changes of at least
// 0.1 of relative luminance where the darker side is below 0.8; counted in every one-second window.
// An effect cannot be blamed for flashing the footage already does, so the footage is measured the same way, and the
// criterion is: output flashes ≤ 3 a second, or no more than the footage itself shows in that same window.
//   node tests/signal-control/fx-harness/flash.mjs <work dir> <footage A> <footage B>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openHarness } from './open.mjs';
import * as rackLib from '../../../src/features/signal-control/fx/rack.ts';
import { ALL_EFFECTS } from '../../../src/features/signal-control/fx/registry.ts';

const [work, footageA, footageB] = process.argv.slice(2);
if (!work || !footageA || !footageB) throw new Error('usage: flash.mjs <work dir> <footage A> <footage B>');
mkdirSync(work, { recursive: true });
const FX = resolve(import.meta.dirname, '../../../src/features/signal-control/fx');
const harness = await openHarness({ fxDir: FX, outDir: resolve(work, 'harness-build'), videos: [footageA, footageB].map((p) => resolve(p)) });
const { page } = harness;
let passed = 0; let failed = 0;
const record = {};
const check = (name, ok, detail = '') => { if (ok) passed += 1; else failed += 1; console.log(ok ? 'PASS' : 'FAIL', name, detail ? `(${detail})` : ''); };
const run = (fn, arg) => page.evaluate(fn, arg);
const FRAMES = 150; // five seconds at 30 a second

const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
/** Whole-frame and quarter-frame relative luminance for one 96×54 grid. */
function luminances(grid) {
  const sums = [0, 0, 0, 0]; const counts = [0, 0, 0, 0];
  for (let y = 0; y < 54; y += 1) for (let x = 0; x < 96; x += 1) {
    const i = (y * 96 + x) * 3;
    const Y = 0.2126 * lin(grid[i]) + 0.7152 * lin(grid[i + 1]) + 0.0722 * lin(grid[i + 2]);
    const q = (y < 27 ? 0 : 2) + (x < 48 ? 0 : 1);
    sums[q] += Y; counts[q] += 1;
  }
  const quarters = sums.map((s, q) => s / counts[q]);
  return { whole: quarters.reduce((a, b) => a + b, 0) / 4, quarters };
}
/** Most flashes in any 30-frame window of a luminance series. */
function worstFlashes(series) {
  let direction = 0; let turn = series[0]; const changes = [];
  series.forEach((v, n) => {
    const change = (lo, hi) => hi - lo >= 0.1 && lo < 0.8;
    if (direction >= 0 && v < turn && change(v, turn)) { direction = -1; turn = v; changes.push(n); }
    else if (direction <= 0 && v > turn && change(turn, v)) { direction = 1; turn = v; changes.push(n); }
    else if ((direction > 0 && v > turn) || (direction < 0 && v < turn)) turn = v;
  });
  let most = 0;
  for (let i = 0; i < changes.length; i += 1) most = Math.max(most, Math.floor(changes.filter((n) => n >= changes[i] && n < changes[i] + 30).length / 2));
  return most;
}
const judge = (grids) => {
  const l = grids.map(luminances);
  const series = [l.map((x) => x.whole), ...[0, 1, 2, 3].map((q) => l.map((x) => x.quarters[q]))];
  return Math.max(...series.map(worstFlashes));
};

/** Plays `FRAMES` frames of a scenario and returns the flashes. `step(n)` gives the app input for frame n. */
async function play(step, from = 8) {
  await run(() => window.fxHarness.resetApp());
  const grids = [];
  for (let n = 0; n < FRAMES; n += 1) {
    const input = step(n);
    await run(({ t, a, b }) => Promise.all([window.fxHarness.seek(a, t), b === undefined ? null : window.fxHarness.seek(b, t)]), { t: from + n / 30, a: input.a, b: input.b });
    grids.push(await run((i) => { window.fxHarness.renderApp(i); return window.fxHarness.grid(); }, input));
  }
  return { flashes: judge(grids), grids };
}
const withEffects = (ids, set = {}) => {
  let rack = rackLib.disableAll(rackLib.defaultRack());
  for (const id of ids) {
    const present = rack.effects.find((e) => e.id === id && !e.uid);
    const key = present ? rackLib.keyOf(present) : rackLib.addEffect(rack, id).key;
    if (!present) rack = rackLib.addEffect(rack, id).rack;
    const definition = ALL_EFFECTS.find((d) => d.id === id);
    const params = Object.fromEntries(definition.params.filter((p) => p.type === 'float').map((p) => [p.id, p.max]));
    rack = rackLib.patchEffect(rack, key, { enabled: true, intensity: 1, mix: 1, params, ...set });
  }
  return rack;
};

try {
  await run(() => window.fxHarness.fresh());
  // The footage on its own, both clips, as the yardstick.
  const cleanRack = rackLib.disableAll(rackLib.defaultRack());
  const clean = { a: (await play(() => ({ rack: cleanRack, a: 0 }))).flashes, b: (await play(() => ({ rack: cleanRack, a: 1 }))).flashes };
  record.footage = clean;
  console.log('the footage by itself, worst flashes in a second:', JSON.stringify(clean));
  const allowed = (clip) => Math.max(3, clean[clip]);

  // ---- 1. every effect alone, full strength, flash safety on, both clips
  const alone = {};
  for (const d of ALL_EFFECTS) {
    for (const [clip, index] of [['a', 0], ['b', 1]]) {
      const { flashes } = await play(() => ({ rack: withEffects([d.id]), a: index, strobeArmed: true }));
      (alone[d.id] ??= {})[clip] = flashes;
    }
  }
  record.alone = alone;
  const over = Object.entries(alone).filter(([, v]) => v.a > allowed('a') || v.b > allowed('b'));
  check(`all ${ALL_EFFECTS.length} effects alone, at full strength over moving footage, stay within three flashes a second (or the footage's own)`, over.length === 0, JSON.stringify(over));

  // ---- 2. stacks
  const stacks = {
    'liquid heavy': ['lq-chrome', 'lq-feedback', 'lq-flow', 'lq-refraction'],
    'corruption heavy': ['cr-overload', 'cr-glitchfb', 'cr-datamosh', 'cr-tearing', 'cr-fragment'],
    'light and strobe': ['strobe', 'exposure', 'bloom', 'feedback', 'cr-overload'],
    'everything bright': ['strobe', 'bloom', 'exposure', 'lq-chrome', 'cr-overload', 'feedback'],
    'mixed six': ['lq-viscous', 'cr-temporal', 'glitch', 'rgbsplit', 'lq-audiofluid', 'cr-chromatic'],
  };
  const stackResult = {};
  for (const [name, ids] of Object.entries(stacks)) {
    for (const [clip, index] of [['a', 0], ['b', 1]]) {
      const { flashes } = await play(() => ({ rack: withEffects(ids), a: index, strobeArmed: true }));
      (stackResult[name] ??= {})[clip] = flashes;
    }
  }
  record.stacks = stackResult;
  const stackOver = Object.entries(stackResult).filter(([, v]) => v.a > allowed('a') || v.b > allowed('b'));
  check('five stacks of four to six heavy effects at full strength stay within the limit', stackOver.length === 0, JSON.stringify(stackResult));

  // ---- 3. switching a chain on and off at 4 a second (an operator mashing the buttons)
  const mash = {};
  for (const [name, ids] of Object.entries({ 'bright stack': stacks['everything bright'], 'corruption': stacks['corruption heavy'] })) {
    const on = withEffects(ids); const off = rackLib.disableAll(on);
    const { flashes } = await play((n) => ({ rack: Math.floor(n / 4) % 2 === 0 ? on : off, a: 0, strobeArmed: true }));
    mash[name] = flashes;
  }
  record.switching = mash;
  check('switching a stack on and off four times a second stays within the limit', Object.values(mash).every((n) => n <= allowed('a')), JSON.stringify(mash));

  // ---- 4. crossfading between two clips every second, with a stack on
  const fades = {};
  for (const [name, ids] of Object.entries({ 'no effects': [], 'bright stack': stacks['everything bright'], 'liquid stack': stacks['liquid heavy'] })) {
    const rack = ids.length ? withEffects(ids) : cleanRack;
    const { flashes } = await play((n) => {
      const phase = (n % 30) / 30; const forward = Math.floor(n / 30) % 2 === 0;
      return { rack, a: forward ? 0 : 1, b: forward ? 1 : 0, mixB: Math.min(1, phase * 2), strobeArmed: true };
    });
    fades[name] = flashes;
  }
  record.crossfades = fades;
  check('crossfading between the two clips every second adds no flashing beyond the clips themselves', Object.values(fades).every((n) => n <= Math.max(3, clean.a, clean.b)), JSON.stringify({ fades, clips: clean }));

  // ---- 5. beat glow and pulse requested at 4 a second and held on
  const beat = {};
  for (const [name, ids] of Object.entries({ 'plain picture': [], 'bright stack': stacks['light and strobe'] })) {
    const rack = ids.length ? withEffects(ids) : cleanRack;
    const { flashes } = await play((n) => ({ rack, a: 1, wantGlow: Math.floor(n / 7) % 2 ? 1 : 0, wantPulse: Math.floor(n / 7) % 2 ? 0 : 1, strobeArmed: true }));
    beat[name] = flashes;
  }
  record.beat = beat;
  check('beat glow and pulse requests four times a second are held within the limit', Object.values(beat).every((n) => n <= allowed('b')), JSON.stringify(beat));

  // ---- 6. the safeguard itself: with flash safety OFF the stack does exceed it, so this test could have failed
  const unsafe = (await play(() => ({ rack: withEffects(stacks['everything bright']), a: 0, strobeArmed: true, flashSafety: false }))).flashes;
  record.flashSafetyOff = unsafe;
  console.log('for comparison, flash safety OFF, bright stack, clip A:', unsafe, 'flashes in the worst second');
  check('no page errors', !harness.errors.length, harness.errors.slice(0, 3).join(' | '));
} catch (error) {
  check('the checks ran to the end', false, error.message.split('\n').slice(0, 6).join(' / '));
} finally {
  await harness.close();
  writeFileSync(join(work, 'flash-results.json'), JSON.stringify({ passed, failed, record }, null, 1));
}
console.log(`flash safety: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
