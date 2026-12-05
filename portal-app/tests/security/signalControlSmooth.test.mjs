// Smooth switching, slider easing and an audio link's own attack and release.
//   node tests/security/signalControlSmooth.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import * as legacy from '../../src/features/signal-control/fx/legacy.ts';
import { newResolveMemory, resolveFrame, shapeSignal, smoothingToMs, SOFT_TRIGGER, SLIDER_EASE_MS } from '../../src/features/signal-control/fx/resolve.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const input = (r, over = {}) => ({ rack: r, bypass: false, strobeArmed: false, flashSafety: true, audioDepth: 1, levels: null, playing: true, bpm: 120, beatAnchorMs: 0, palette: [], wantGlow: 0, wantPulse: 0, nowMs: 1000, ...over });
const only = (changes) => { let r = rack.defaultRack(); for (const e of r.effects) r = rack.patchEffect(r, rack.keyOf(e), { enabled: false }); return changes(r); };
const mixOf = (frame, id) => frame.passes.find((p) => p.id === id)?.mix ?? 0;
const near = (a, b, e) => Math.abs(a - b) <= e;

test('an effect that is already on when the chain first appears is simply on, not fading in', () => {
  const r = only((x) => rack.patchEffect(x, 'mirror', { enabled: true }));
  assert.equal(mixOf(resolveFrame(input(r), newResolveMemory()), 'mirror'), 1);
});

test('switching an effect on later eases it in over the short default, and off again over its release', () => {
  const off = only((x) => x);
  const on = rack.patchEffect(off, 'mirror', { enabled: true });
  const memory = newResolveMemory();
  resolveFrame(input(off, { nowMs: 1000 }), memory);
  const rising = [];
  for (let t = 1033; t <= 1330; t += 33) rising.push(mixOf(resolveFrame(input(on, { nowMs: t }), memory), 'mirror'));
  assert.ok(rising[0] > 0 && rising[0] < 0.5, `first step is partway (${rising[0]})`);
  assert.ok(rising.every((v, i) => i === 0 || v >= rising[i - 1]), 'only rises');
  assert.equal(rising.at(-1), 1);
  assert.ok(rising.findIndex((v) => v === 1) * 33 >= SOFT_TRIGGER.attackMs - 40, 'takes about the attack time');
  const falling = [];
  for (let t = 1363; t <= 1700; t += 33) falling.push(mixOf(resolveFrame(input(off, { nowMs: t }), memory), 'mirror'));
  assert.ok(falling[0] < 1 && falling[0] > 0.5, `first fall step is small (${falling[0]})`);
  assert.equal(falling.at(-1), 0);
});

test('an effect with its own attack and release keeps them, not the default', () => {
  const off = only((x) => rack.patchEffect(x, 'mirror', { trigger: { mode: 'toggle', attackMs: 1000, releaseMs: 0, lengthMs: 500, everyBeats: 4 } }));
  const on = rack.patchEffect(off, 'mirror', { enabled: true });
  const memory = newResolveMemory();
  resolveFrame(input(off, { nowMs: 1000 }), memory);
  assert.ok(near(mixOf(resolveFrame(input(on, { nowMs: 1100 }), memory), 'mirror'), 0.1, 0.01));
  assert.equal(mixOf(resolveFrame(input(off, { nowMs: 1133 }), memory), 'mirror'), 0, 'release 0 is instant');
});

test('emergency bypass is still immediate and clears the hand-set values', () => {
  const on = only((x) => rack.patchEffect(x, 'mirror', { enabled: true }));
  const memory = newResolveMemory();
  resolveFrame(input(on, { nowMs: 1000 }), memory);
  assert.equal(resolveFrame(input(on, { nowMs: 1033, bypass: true }), memory).passes.length, 0);
  assert.equal(memory.gains.size, 0);
});

test('a slider moves toward its new value instead of jumping, and arrives', () => {
  const a = only((x) => rack.patchEffect(x, 'wave', { enabled: true, intensity: 0.2 }));
  const b = rack.patchEffect(a, 'wave', { intensity: 0.9 });
  const memory = newResolveMemory();
  assert.equal(resolveFrame(input(a, { nowMs: 1000 }), memory).passes[0].intensity, 0.2, 'first sight snaps');
  const steps = [];
  for (let t = 1033; t <= 1033 + 33 * 30; t += 33) steps.push(resolveFrame(input(b, { nowMs: t }), memory).passes[0].intensity);
  assert.ok(steps[0] > 0.2 && steps[0] < 0.9, `first frame is between (${steps[0]})`);
  assert.ok(steps.every((v, i) => i === 0 || v >= steps[i - 1]), 'never overshoots or wobbles');
  assert.ok(steps.every((v) => v <= 0.9));
  assert.equal(steps.at(-1), 0.9);
});

test('the easing takes the same time at any frame rate', () => {
  const a = only((x) => rack.patchEffect(x, 'wave', { enabled: true, intensity: 0 }));
  const b = rack.patchEffect(a, 'wave', { intensity: 1 });
  const at200 = (frameMs) => {
    const memory = newResolveMemory();
    resolveFrame(input(a, { nowMs: 1000 }), memory);
    let v = 0;
    for (let t = frameMs; t <= 200; t += frameMs) v = resolveFrame(input(b, { nowMs: 1000 + t }), memory).passes[0].intensity;
    return v;
  };
  const expected = 1 - Math.exp(-200 / SLIDER_EASE_MS);
  for (const ms of [8, 16, 33, 50]) assert.ok(near(at200(ms), expected, 0.03), `${ms} ms frames: ${at200(ms).toFixed(3)} vs ${expected.toFixed(3)}`);
});

test('switching off and on again starts from the sliders, not from an old eased value', () => {
  const a = only((x) => rack.patchEffect(x, 'wave', { enabled: true, intensity: 0.2 }));
  const memory = newResolveMemory();
  resolveFrame(input(a, { nowMs: 1000 }), memory);
  const off = rack.patchEffect(a, 'wave', { enabled: false });
  for (let t = 1033; t < 1500; t += 33) resolveFrame(input(off, { nowMs: t }), memory);
  const back = rack.patchEffect(a, 'wave', { intensity: 0.7 });
  const frame = resolveFrame(input(back, { nowMs: 1600 }), memory);
  assert.equal(frame.passes[0].intensity, 0.7);
});

test('an audio link with no attack or release behaves exactly as before', () => {
  const mod = { sensitivity: 1.3, smoothing: 0.4 };
  for (const [prev, raw, dt] of [[0, 1, 33], [0.8, 0.1, 16], [0.5, 0.5, 100], [0.2, 0.9, 0]]) {
    const keep = Math.pow(0.4, Math.min(200, dt) / 33);
    assert.equal(shapeSignal(prev, raw, mod, dt), prev * keep + Math.min(1, raw * 1.3) * (1 - keep));
  }
});

test('a link’s own attack and release rise and fall at their own speeds', () => {
  const quickUp = { sensitivity: 1, smoothing: 0.9, attackMs: 20, releaseMs: 800 };
  let v = 0;
  for (let i = 0; i < 4; i += 1) v = shapeSignal(v, 1, quickUp, 33);
  assert.ok(v > 0.9, `rises fast (${v})`);
  let w = v;
  for (let i = 0; i < 4; i += 1) w = shapeSignal(w, 0, quickUp, 33);
  assert.ok(w > 0.6, `falls slowly (${w})`);
  assert.equal(shapeSignal(0.3, 1, { sensitivity: 1, smoothing: 0.5, attackMs: 0 }, 33), 1, 'an attack of 0 is instant');
  const half = { sensitivity: 1, smoothing: 0.7, attackMs: 100 };
  assert.ok(near(shapeSignal(1, 0, half, 33), Math.pow(0.7, 1), 1e-9), 'the side with no time of its own follows smoothing');
  assert.ok(near(smoothingToMs(Math.exp(-1)), 33, 1e-9));
  assert.equal(smoothingToMs(0), 0);
});

test('an audio link’s attack and release are saved, bounded, and ignored when not numbers', () => {
  let r = rack.defaultRack();
  const mods = [rack.assignment('intensity', 'bass', 0, 1, { attackMs: 50, releaseMs: 900 })];
  r = rack.patchEffect(r, 'ripple', { mods });
  const m = r.effects.find((e) => e.id === 'ripple').mods[0];
  assert.equal(m.attackMs, 50);
  assert.equal(m.releaseMs, 900);
  const wild = rack.normalizeRack({ ...r, effects: r.effects.map((e) => (e.id === 'ripple' ? { ...e, mods: [{ ...mods[0], attackMs: 1e9, releaseMs: 'x' }] } : e)) }).rack;
  const w = wild.effects.find((e) => e.id === 'ripple').mods[0];
  assert.equal(w.attackMs, 5000);
  assert.equal('releaseMs' in w, false);
  const plain = rack.defaultRack();
  assert.equal(JSON.stringify(rack.normalizeRack(JSON.parse(JSON.stringify(plain))).rack), JSON.stringify(plain), 'chains without them are saved exactly as before');
});

test('an earlier build would lose a link’s attack and release, so the safety copy covers them', () => {
  const r = rack.patchEffect(rack.defaultRack(), 'ripple', { mods: [rack.assignment('intensity', 'bass', 0, 1, { attackMs: 50 })] });
  assert.equal(legacy.hasExtras(r), true);
  const view = legacy.legacyView(r).effects.find((e) => e.id === 'ripple').mods[0];
  assert.equal('attackMs' in view, false);
  const out = legacy.reconcile(r, legacy.legacyView(r));
  assert.equal(out.outcome, 'restored');
  assert.equal(out.rack.effects.find((e) => e.id === 'ripple').mods[0].attackMs, 50);
});

console.log(`\n${passed} passed`);
