// The universal modulation core: shaping (threshold, attack, release, smoothing, delay, inversion, curve, hold, beat division,
// randomisation, stability), the matrix (several assignments per parameter), safety limits, and the twelve profiles with
// create / duplicate / edit / export / import. Simulated signals only: no audio hardware.
//   node tests/security/signalControlModulation.test.mjs
import assert from 'node:assert/strict';
import * as m from '../../src/features/signal-control/lib/modulation.ts';
import * as b from '../../src/features/signal-control/lib/beatClock.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const run = (p, signal, seconds, { step = 16, clock, seed = 0 } = {}) => {
  const state = m.newShapeState(); const out = [];
  for (let t = 0; t <= seconds * 1000; t += step) out.push(m.shapeStep(state, typeof signal === 'function' ? signal(t) : signal, { ...m.DEFAULT_SHAPING, ...p }, t, step, clock, seed));
  return out;
};
const at = (out, ms, step = 16) => out[Math.round(ms / step)];

test('every source the owner listed exists: six bands, three drum hits, loudness, RMS, peak, change and onsets', () => {
  for (const id of ['sub', 'bass', 'lowMid', 'mid', 'highMid', 'high', 'kick', 'snare', 'percussion', 'loudness', 'rms', 'peak', 'flux', 'onset', 'beat', 'manual']) assert.ok(m.SOURCE_IDS.includes(id), id);
});

test('threshold: below it nothing, above it the rest of the range is stretched to fill 0..1', () => {
  const quiet = run({ threshold: 0.5, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.4, 0.3);
  assert.equal(Math.max(...quiet), 0);
  const loud = run({ threshold: 0.5, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 1, 0.5);
  assert.ok(Math.abs(loud.at(-1) - 1) < 1e-6);
  const mid = run({ threshold: 0.5, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.75, 0.5);
  assert.ok(Math.abs(mid.at(-1) - 0.5) < 1e-6, `${mid.at(-1)}`);
});

test('sensitivity scales the signal and is clamped to the range', () => {
  const half = run({ sensitivity: 2, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.3, 0.3).at(-1);
  assert.ok(Math.abs(half - 0.6) < 1e-6);
  assert.equal(run({ sensitivity: 4, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.9, 0.3).at(-1), 1);
});

test('attack and release set how fast it rises and falls', () => {
  const pulse = (t) => (t < 500 ? 1 : 0);
  const fast = run({ attackMs: 5, releaseMs: 50, smoothing: 0, maxSlew: 20 }, pulse, 1.2);
  const slow = run({ attackMs: 5, releaseMs: 600, smoothing: 0, maxSlew: 20 }, pulse, 1.2);
  assert.ok(at(fast, 700) < 0.1 && at(slow, 700) > 0.6, `fast ${at(fast, 700)} slow ${at(slow, 700)}`);
  const lazyUp = run({ attackMs: 400, releaseMs: 50, smoothing: 0, maxSlew: 20 }, 1, 1);
  assert.ok(at(lazyUp, 100) < 0.3 && at(lazyUp, 900) > 0.8);
});

test('hold keeps a peak before it may fall', () => {
  const pulse = (t) => (t < 100 ? 1 : 0);
  const held = run({ attackMs: 0, releaseMs: 0, smoothing: 0, holdMs: 400, maxSlew: 20 }, pulse, 1);
  const free = run({ attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, pulse, 1);
  assert.ok(at(held, 350) > 0.9 && at(free, 350) < 0.05 && at(held, 700) < 0.05);
});

test('delay shifts the movement later by that long', () => {
  const step = (t) => (t >= 200 ? 1 : 0);
  const out = run({ delayMs: 300, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, step, 1);
  assert.ok(at(out, 400) < 0.05 && at(out, 600) > 0.9, `${at(out, 400)} ${at(out, 600)}`);
});

test('inversion, curves and the output range', () => {
  const base = { attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 };
  assert.ok(Math.abs(run({ ...base, invert: true }, 0.25, 0.3).at(-1) - 0.75) < 1e-6);
  assert.ok(run({ ...base, curve: 'ease-in' }, 0.5, 0.3).at(-1) < 0.3);
  assert.ok(run({ ...base, curve: 'ease-out' }, 0.5, 0.3).at(-1) > 0.7);
  assert.equal(run({ ...base, curve: 'steps' }, 0.6, 0.3).at(-1), 0.5);
  for (const c of m.CURVES) { assert.equal(m.applyCurve(c, 0), 0, c); assert.ok(Math.abs(m.applyCurve(c, 1) - (c === 'steps' ? 1 : 1)) < 1e-9, c); }
  const ranged = run({ ...base, min: 0.2, max: 0.7 }, 1, 0.3).at(-1); assert.ok(Math.abs(ranged - 0.7) < 1e-6);
  assert.ok(Math.abs(run({ ...base, min: 0.2, max: 0.7 }, 0, 0.3).at(-1) - 0.2) < 1e-6);
  const swapped = m.normalizeShaping({ min: 0.9, max: 0.1 }); assert.ok(swapped.min <= swapped.max);
});

test('a division of the beat samples the value once and holds it until the next division', () => {
  const clock = b.setManual(b.newClock(0), 120, 0); // a beat is 500 ms
  const ramp = (t) => Math.min(1, t / 2000);
  const stepped = run({ division: '1 beat', attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, ramp, 2, { clock });
  assert.equal(at(stepped, 520), at(stepped, 980), 'constant within a beat');
  assert.notEqual(at(stepped, 480), at(stepped, 1020));
});

test('randomise is a steady wobble, repeatable, and never a flicker', () => {
  const a = run({ randomize: 0.4, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.5, 3, { seed: 3 });
  const again = run({ randomize: 0.4, attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20 }, 0.5, 3, { seed: 3 });
  assert.deepEqual(a, again);
  let biggest = 0; for (let i = 1; i < a.length; i += 1) biggest = Math.max(biggest, Math.abs(a[i] - a[i - 1]));
  assert.ok(biggest < 0.03, `largest frame-to-frame jump ${biggest}`);
  assert.ok(Math.max(...a) - Math.min(...a) > 0.05, 'it does wobble');
});

test('stability: whatever the settings, the output cannot jump faster than maxSlew', () => {
  const nasty = { attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 2 };
  const out = run(nasty, (t) => (Math.floor(t / 33) % 2 ? 1 : 0), 1.5, { step: 16 });
  let biggest = 0; for (let i = 1; i < out.length; i += 1) biggest = Math.max(biggest, Math.abs(out[i] - out[i - 1]));
  assert.ok(biggest <= 2 * 0.016 + 1e-9, `jump ${biggest}`);
});

test('a missing source eases to the minimum and does not throw', () => {
  const out = run({ attackMs: 0, releaseMs: 200, min: 0.1 }, null, 1);
  assert.ok(out.at(-1) >= 0.1 - 1e-9 && out.at(-1) < 0.2);
});

test('settings from outside are clamped', () => {
  const s = m.normalizeShaping({ sensitivity: 99, threshold: 5, attackMs: -3, releaseMs: 1e9, smoothing: 7, delayMs: 5000, curve: 'evil', division: 'forever', maxSlew: 0 });
  assert.equal(s.sensitivity, 4); assert.equal(s.threshold, 0.95); assert.equal(s.attackMs, 0); assert.equal(s.releaseMs, 5000); assert.equal(s.smoothing, 0.95); assert.equal(s.delayMs, 1000); assert.equal(s.curve, 'linear'); assert.equal(s.division, 'off'); assert.equal(s.maxSlew, 0.5);
});

const assign = (id, source, target, over = {}) => m.normalizeAssignment({ id, label: id, source, target, shaping: { attackMs: 0, releaseMs: 0, smoothing: 0, maxSlew: 20, ...over.shaping }, combine: over.combine ?? 'add', enabled: over.enabled ?? true });
const tick = (list, sources, memory, ms) => m.evaluateMatrix(list, sources, memory, ms, 16);
const settle = (list, sources, memory = m.newMatrixMemory()) => { let r; for (let t = 0; t < 400; t += 16) r = tick(list, sources, memory, t); return r; };

test('the matrix: any source to any parameter, several assignments on one parameter, four ways to combine', () => {
  const sources = { kick: 0.6, bass: 0.3, high: 0.9 };
  const target = 'overlay:ov-aaaa-0001:opacity';
  const add = settle([assign('mod-aaaa-01', 'kick', target), assign('mod-aaaa-02', 'bass', target)], sources);
  assert.ok(Math.abs(add[target].value - 0.9) < 1e-6 && add[target].contributions === 2);
  const max = settle([assign('mod-aaaa-01', 'kick', target, { combine: 'max' }), assign('mod-aaaa-02', 'bass', target, { combine: 'max' })], sources);
  assert.ok(Math.abs(max[target].value - 0.6) < 1e-6);
  const avg = settle([assign('mod-aaaa-01', 'kick', target, { combine: 'average' }), assign('mod-aaaa-02', 'bass', target, { combine: 'average' })], sources);
  assert.ok(Math.abs(avg[target].value - 0.45) < 1e-6);
  const mul = settle([assign('mod-aaaa-01', 'kick', target, { combine: 'multiply' }), assign('mod-aaaa-02', 'bass', target, { combine: 'multiply' })], sources);
  assert.ok(Math.abs(mul[target].value - 0.18) < 1e-6);
  const two = settle([assign('mod-aaaa-01', 'kick', 'fx:lq-flow:intensity'), assign('mod-aaaa-02', 'high', 'overlay:ov-aaaa-0001:glow')], sources);
  assert.equal(Object.keys(two).length, 2);
  assert.ok(Math.abs(two['fx:lq-flow:intensity'].value - 0.6) < 1e-6);
});

test('a disabled assignment contributes nothing and a lost source does not stop the others', () => {
  const sources = { kick: 0.8 };
  const r = settle([assign('mod-aaaa-01', 'kick', 'fx:a:x'), assign('mod-aaaa-02', 'bass', 'fx:b:y'), assign('mod-aaaa-03', 'kick', 'fx:c:z', { enabled: false })], sources);
  assert.ok(Math.abs(r['fx:a:x'].value - 0.8) < 1e-6); assert.equal(r['fx:b:y'].value, 0); assert.equal(r['fx:c:z'], undefined);
});

test('the beat and the position in the bar come from the clock', () => {
  const clock = b.setManual(b.newClock(0), 120, 0);
  const mem = m.newMatrixMemory();
  const onBeat = m.evaluateMatrix([assign('mod-aaaa-01', 'beat', 'fx:a:x')], {}, mem, 10, 16, clock)['fx:a:x'].value;
  const offBeat = m.evaluateMatrix([assign('mod-aaaa-01', 'beat', 'fx:a:x')], {}, mem, 450, 16, clock)['fx:a:x'].value;
  assert.ok(onBeat > offBeat);
  assert.ok(m.beatPulse(clock, 0) > 0.9 && m.beatPulse(clock, 300) === 0 && m.beatPulse(b.newClock(0), 0) === 0);
});

test('assignments from outside are cleaned: bad ids, targets and sources are refused', () => {
  assert.equal(m.normalizeAssignment({ id: 'x', source: 'kick', target: 'fx:a:x' }), null);
  assert.equal(m.normalizeAssignment({ id: 'mod-aaaa-01', source: 'nonsense', target: 'fx:a:x' }), null);
  assert.equal(m.normalizeAssignment({ id: 'mod-aaaa-01', source: 'kick', target: 'javascript:alert(1)//' }), null);
  assert.equal(m.normalizeAssignments([assign('mod-aaaa-01', 'kick', 'fx:a:x'), assign('mod-aaaa-01', 'bass', 'fx:a:x'), 5, null]).length, 1);
});

test('safety: every kind of parameter has a speed limit, tighter with flash safety on; blackout and bypass zero everything', () => {
  for (const kind of m.PARAMETER_KINDS) assert.ok(m.SAFE_SLEW[kind].safe < m.SAFE_SLEW[kind].open, kind);
  const safe = m.safeStep('brightness', 0, 1, 100, true); const open = m.safeStep('brightness', 0, 1, 100, false);
  assert.ok(safe < open && safe <= m.SAFE_SLEW.brightness.safe * 0.1 + 1e-9);
  assert.equal(m.safeStep('brightness', 0.5, 1, 100, false, true), 0);
  assert.equal(m.safeStep('brightness', 0.5, 1, 100, false, false, true), 0);
  assert.ok(m.safeStep('colour', 0.5, 0.5, 100, true) === 0.5);
  // A long pause between frames cannot be used to jump: the step is capped at a quarter second.
  assert.ok(m.safeStep('brightness', 0, 1, 60_000, true) <= m.SAFE_SLEW.brightness.safe * 0.25 + 1e-9);
});

test('twelve profiles, each with six roles, and each configures movement differently', () => {
  const names = ['Liquid / Experimental Bass', 'Melodic Future Bass', 'Festival Trap', 'Dark Hip-Hop', 'Experimental DnB', 'Liquid DnB', 'Tech House', 'Traditional House', 'Bass House', 'Trance', 'Dark Techno', 'Ambient / Cinematic'];
  assert.deepEqual(m.BUILTIN_PROFILES.map((p) => p.name), names);
  for (const p of m.BUILTIN_PROFILES) { assert.ok(p.builtin && p.description.length > 20); for (const role of m.PROFILE_ROLES) assert.ok(p.slots[role] && m.SOURCE_IDS.includes(p.slots[role].source), `${p.id} ${role}`); assert.deepEqual(m.normalizeProfile(p, true).slots, p.slots, `${p.id} survives its own validation`); }
  const signatures = new Set(m.BUILTIN_PROFILES.map((p) => JSON.stringify(Object.values(p.slots).map((s) => [s.source, s.shaping.attackMs, s.shaping.releaseMs]))));
  assert.equal(signatures.size, 12, 'no two profiles are the same');
  assert.ok(m.BUILTIN_PROFILES.find((p) => p.id === 'ambient-cinematic').slots.pulse.shaping.releaseMs > m.BUILTIN_PROFILES.find((p) => p.id === 'festival-trap').slots.pulse.shaping.releaseMs * 5, 'ambient is slow, trap is snappy');
});

test('a profile turns into assignments for the targets the operator chooses, and does not touch the look', () => {
  const p = m.BUILTIN_PROFILES.find((x) => x.id === 'festival-trap');
  const list = m.assignmentsFor(p, { pulse: 'overlay:ov-aaaa-0001:opacity', glow: 'overlay:ov-aaaa-0001:glowIntensity', edge: 'not a target' });
  assert.equal(list.length, 2);
  assert.ok(list.every((a) => a.source && a.enabled && /^mod-/.test(a.id)));
  assert.equal(new Set(list.map((a) => a.id)).size, 2);
  assert.ok(!JSON.stringify(list).match(/palette|colour scheme|effect/i), 'a profile carries movement only');
});

test('custom profiles: duplicate, edit, export and import; a built-in one is never changed or exported', () => {
  const base = m.BUILTIN_PROFILES[0];
  const copy = m.duplicateProfile(base, 'My bass set', m.BUILTIN_PROFILES.map((p) => p.id));
  assert.equal(copy.builtin, false); assert.notEqual(copy.id, base.id); assert.equal(copy.name, 'My bass set');
  copy.slots.pulse.shaping.releaseMs = 123; assert.notEqual(base.slots.pulse.shaping.releaseMs, 123, 'the copy is separate');
  const again = m.duplicateProfile(base, 'My bass set', [...m.BUILTIN_PROFILES.map((p) => p.id), copy.id]); assert.notEqual(again.id, copy.id);
  const file = m.exportProfiles([...m.BUILTIN_PROFILES, copy]);
  assert.equal(JSON.parse(file).profiles.length, 1, 'only custom profiles are exported');
  const back = m.importProfiles(file, m.BUILTIN_PROFILES.map((p) => p.id));
  assert.ok(back.ok && back.profiles.length === 1 && back.profiles[0].slots.pulse.shaping.releaseMs === 123 && back.profiles[0].builtin === false);
  const clash = m.importProfiles(file, [...m.BUILTIN_PROFILES.map((p) => p.id), copy.id]);
  assert.ok(clash.ok && clash.profiles[0].id !== copy.id, 'an id that is taken is renamed, nothing replaced');
  assert.equal(m.importProfiles('not json', []).ok, false);
  assert.equal(m.importProfiles(JSON.stringify({ kind: 'other', version: 1, profiles: [] }), []).ok, false);
  assert.equal(m.importProfiles(JSON.stringify({ kind: 'signal-control-modulation-profiles', version: 99, profiles: [] }), []).ok, false);
  const hostile = m.importProfiles(JSON.stringify({ kind: 'signal-control-modulation-profiles', version: 1, profiles: [{ id: 'x', name: 'bad' }, { id: 'custom-ok-profile', name: 'ok', slots: { pulse: { source: 'kick', shaping: { sensitivity: 9999 } } } }] }), []);
  assert.ok(hostile.ok && hostile.skipped === 1 && hostile.profiles[0].slots.pulse.shaping.sensitivity === 4);
});

console.log(`\nmodulation: ${passed} passed`);
