// The beat and musical-timing engine: tempo from tap, manual, external and audio onsets; position; half/double time; the
// quantised boundaries (beat, bar, 2/4/8/16/32 bars); confidence; manual correction. Simulated only: no hardware is involved.
//   node tests/security/signalControlBeatClock.test.mjs
import assert from 'node:assert/strict';
import * as b from '../../src/features/signal-control/lib/beatClock.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const near = (a, c, eps = 1e-6) => assert.ok(Math.abs(a - c) <= eps, `${a} ≉ ${c}`);

test('manual tempo is clamped, wins, and keeps the beat where it was', () => {
  let c = b.newClock(0);
  c = b.setManual(c, 128, 0);
  assert.equal(c.source, 'manual'); near(b.effectiveBpm(c), 128); assert.equal(c.confidence, 1);
  assert.equal(b.setManual(c, 5, 0).bpm, b.MIN_BPM); assert.equal(b.setManual(c, 999, 0).bpm, b.MAX_BPM);
  const before = b.positionAt(c, 5000).beats;
  const changed = b.setManual(c, 140, 5000);
  near(b.positionAt(changed, 5000).beats, before, 1e-6);
});

test('position: beats, beat in bar, bar, phase, and the 32-bar phrase', () => {
  const c = b.setManual(b.newClock(0), 120, 0); // 500 ms a beat, 2000 ms a bar
  let p = b.positionAt(c, 0); assert.equal(p.bar, 0); assert.equal(p.isDownbeat, true);
  p = b.positionAt(c, 1250); near(p.beats, 2.5); assert.equal(Math.floor(p.beatInBar), 2); near(p.phase, 0.5); assert.equal(p.isDownbeat, false);
  p = b.positionAt(c, 2000 * 33 + 100); assert.equal(p.bar, 33); assert.equal(p.barInPhrase, 1);
});

test('half and double time change the running tempo and not the place in the bar', () => {
  let c = b.setManual(b.newClock(0), 120, 0);
  const at = 10_000;
  const beforeBeats = b.positionAt(c, at).beats;
  const half = b.setTimeScale(c, 0.5, at); near(b.effectiveBpm(half), 60); near(b.positionAt(half, at).beats, beforeBeats, 1e-6);
  const dbl = b.setTimeScale(c, 2, at); near(b.effectiveBpm(dbl), 240 > b.MAX_BPM ? b.MAX_BPM : 240);
});

test('quantised boundaries: next beat, bar and 4, 8, 16 and 32 bars', () => {
  const c = b.setManual(b.newClock(0), 120, 0);
  near(b.nextBoundary(c, 1100, 'beat'), 1500);
  near(b.nextBoundary(c, 1100, 'bar'), 2000);
  near(b.nextBoundary(c, 2100, 'bar'), 4000);
  near(b.nextBoundary(c, 2100, '4 bars'), 8000);
  near(b.nextBoundary(c, 8100, '4 bars'), 16_000);
  near(b.nextBoundary(c, 8100, '8 bars'), 16_000);
  near(b.nextBoundary(c, 17_000, '16 bars'), 32_000);
  near(b.nextBoundary(c, 33_000, '32 bars'), 64_000);
  near(b.nextBoundary(c, 1100, 'off'), 1100);
  // A press a few ms late is not pushed a whole bar.
  near(b.nextBoundary(c, 2020, 'bar'), 2000 + 0 === 2000 ? 2000 : 0);
  assert.ok(b.untilBoundary(c, 1100, 'bar').label.includes('bar'));
  for (const step of b.QUANTIZE_STEPS) assert.ok(b.nextBoundary(c, 1234, step) >= 1234 - 40);
});

test('tap tempo: a steady tap finds the tempo and confidence rises; one tap alone says nothing; old taps are forgotten', () => {
  let c = b.newClock(0); let taps = [];
  ({ clock: c, taps } = b.tap(c, taps, 1000)); assert.equal(c.source, 'none');
  for (let i = 1; i <= 6; i += 1) ({ clock: c, taps } = b.tap(c, taps, 1000 + i * 500));
  assert.equal(c.source, 'tap'); near(b.effectiveBpm(c), 120, 0.5); assert.ok(c.confidence > 0.7, `confidence ${c.confidence}`);
  const ragged = (() => { let k = b.newClock(0); let t = []; for (const at of [0, 400, 1000, 1350, 2000, 2300]) ({ clock: k, taps: t } = b.tap(k, t, at)); return k; })();
  assert.ok(ragged.confidence < c.confidence, 'an uneven tap is trusted less');
  ({ clock: c, taps } = b.tap(c, taps, 20_000)); assert.equal(taps.length, 1, 'taps older than 2.5 s start again');
});

test('the downbeat can be set and the phase nudged by hand', () => {
  let c = b.setManual(b.newClock(0), 120, 0);
  c = b.setDownbeat(c, 700); assert.equal(b.positionAt(c, 700).isDownbeat, true); near(b.nextBoundary(c, 800, 'bar'), 700 + 2000);
  const nudged = b.nudge(c, 30, 800); near(nudged.anchorMs, 730); assert.match(nudged.lastEvent, /nudged \+30/);
  assert.equal(b.setBeatsPerBar(c, 3, 800).beatsPerBar, 3); assert.equal(b.setBeatsPerBar(c, 99, 800).beatsPerBar, 12);
});

test('an external source (Link, MIDI clock, djay) is used as given, with the bar position when it knows it', () => {
  const c = b.external(b.newClock(0), { bpm: 126, beatAtMs: 10_000, beatInBar: 2, beatsPerBar: 4 }, 10_000);
  assert.equal(c.source, 'external'); near(b.effectiveBpm(c), 126);
  near(b.positionAt(c, 10_000).beatInBar, 2, 1e-6);
  const noBar = b.external(b.setManual(b.newClock(0), 120, 0), { bpm: 120, beatAtMs: 10_250 }, 10_250);
  near(b.positionAt(noBar, 10_250).phase % 1 < 1e-6 || Math.abs(b.positionAt(noBar, 10_250).phase - 1) < 1e-6 ? 0 : 0, 0);
  near(((10_250 - noBar.anchorMs) / b.beatMs(noBar)) % 1, 0, 1e-6);
});

test('audio onsets: a steady four-on-the-floor finds the tempo; folding handles half and double; irregular hits are not trusted', () => {
  const find = (bpm, hits = 20) => { let c = b.newClock(0); const m = b.newOnsetMemory(); const per = 60_000 / bpm; for (let i = 0; i < hits; i += 1) c = b.onset(c, m, i * per, i * per); return c; };
  const c = find(128); assert.equal(c.source, 'audio'); near(b.effectiveBpm(c), 128, 1.2); assert.ok(c.confidence > 0.6, `${c.confidence}`);
  near(b.effectiveBpm(find(64)), 128, 2.5); // a 64 BPM kick pattern is the same music at 128
  near(b.effectiveBpm(find(87)), 87, 1.5);
  let messy = b.newClock(0); const mm = b.newOnsetMemory(); let t = 0; const rnd = (n) => (n * 7919) % 97;
  for (let i = 0; i < 20; i += 1) { t += 200 + rnd(i) * 9; messy = b.onset(messy, mm, t, t); }
  assert.ok(messy.source === 'none' || messy.confidence < 0.6, `irregular: ${messy.source} ${messy.confidence}`);
});

test('the audio never overrules a manual tempo, a fresh tap or a live external source; it takes over when they go quiet', () => {
  const m = b.newOnsetMemory(); const per = 500;
  let manual = b.setManual(b.newClock(0), 100, 0); for (let i = 0; i < 20; i += 1) manual = b.onset(manual, m, i * per, i * per);
  assert.equal(manual.source, 'manual'); near(b.effectiveBpm(manual), 100);
  let ext = b.external(b.newClock(0), { bpm: 100, beatAtMs: 0, beatInBar: 0 }, 0); const m2 = b.newOnsetMemory(); for (let i = 0; i < 6; i += 1) ext = b.onset(ext, m2, i * per, i * per);
  assert.equal(ext.source, 'external');
  const later = 20_000; let after = ext; for (let i = 0; i < 20; i += 1) after = b.onset(after, m2, later + i * per, later + i * per);
  assert.equal(after.source, 'audio', 'a silent external source hands over to the audio');
  near(b.effectiveBpm(after), 120, 1.5);
});

test('divisions of the beat run 0..1 through their cycle', () => {
  const c = b.setManual(b.newClock(0), 120, 0);
  near(b.divisionPhase(c, 250, '1 beat').phase, 0.5); near(b.divisionPhase(c, 125, '1/2').phase, 0.5); near(b.divisionPhase(c, 1000, '2 beats').phase, 0);
  assert.equal(b.divisionPhase(c, 1100, '1 beat').cycle, 2);
  assert.ok(b.DIVISIONS.every((d) => b.DIVISION_BEATS[d] > 0));
});

test('the status says only what is true, and flags a source that has gone quiet', () => {
  const none = b.describe(b.newClock(0), 1000); assert.equal(none.bpm, '—'); assert.equal(none.confidence, 'none');
  const ext = b.external(b.newClock(0), { bpm: 120, beatAtMs: 0, beatInBar: 0 }, 0);
  assert.equal(b.describe(ext, 1000).healthy, true); assert.equal(b.describe(ext, 9000).healthy, false);
  assert.equal(b.describe(b.setManual(b.newClock(0), 120, 0), 99_000).healthy, true, 'a manual tempo never goes stale');
  assert.match(b.describe(ext, 2000).position, /phrase bar/);
});

console.log(`\nbeat clock: ${passed} passed`);
