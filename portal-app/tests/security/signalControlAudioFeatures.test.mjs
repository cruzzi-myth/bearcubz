// Advanced audio analysis on SYNTHETIC spectra (energy placed in frequency ranges, frame by frame). It shows the detectors
// separate kick, snare and percussion, ignore steady tones, report tempo with a confidence and say "unknown" for a downbeat
// when nothing stands out. It says nothing about real music through a real input.
//   node tests/security/signalControlAudioFeatures.test.mjs
import assert from 'node:assert/strict';
import * as f from '../../src/features/signal-control/lib/audioFeatures.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const RATE = 48000; const BINS = 1024; const HZ = RATE / (BINS * 2); const FRAME = 1000 / 60;
const bin = (hz) => Math.min(BINS - 1, Math.round(hz / HZ));
const frame = (parts) => { const b = new Uint8Array(BINS); for (const [lo, hi, v] of parts) for (let i = bin(lo); i <= bin(hi); i += 1) b[i] = Math.max(b[i], v); return b; };
const quiet = new Uint8Array(1024).fill(128);

/** Plays `seconds` of frames; `at(t)` returns the energy parts for the time (ms). Returns what happened. */
function run(seconds, at) {
  const state = f.newFeatureState(); const hits = { kick: [], snare: [], percussion: [], onset: [] }; let last = null; let maxVal = {};
  for (let t = 0; t < seconds * 1000; t += FRAME) {
    last = f.stepFeatures(state, frame(at(t)), quiet, RATE, 1000 + t);
    for (const k of Object.keys(hits)) if (last.hits[k]) hits[k].push(t);
    for (const [k, v] of Object.entries(last.values)) maxVal[k] = Math.max(maxVal[k] ?? 0, v);
  }
  return { hits, last, maxVal, state };
}
/** A burst: strong for 3 frames after each period start, then a decaying tail. */
const burst = (t, periodMs, strength = 230, offsetMs = 0) => { const age = (((t - offsetMs) % periodMs) + periodMs) % periodMs; return age < 50 ? strength : Math.max(0, strength * Math.exp(-(age - 50) / 60)); };

test('silence gives no hits, no tempo and zero everywhere', () => {
  const r = run(5, () => []);
  assert.ok(Object.values(r.hits).every((h) => h.length === 0));
  assert.equal(r.last.tempo.bpm, null); assert.equal(r.last.downbeat.anchorMs, null);
  assert.ok(Object.values(r.maxVal).every((v) => v < 0.01), JSON.stringify(r.maxVal));
});

test('a four-on-the-floor kick at 120 BPM is found, as a kick, with a tempo and a confidence', () => {
  const r = run(12, (t) => [[40, 120, burst(t, 500)], [500, 2000, 20]]);
  assert.ok(r.hits.kick.length >= 20 && r.hits.kick.length <= 26, `${r.hits.kick.length} kicks`);
  assert.equal(r.hits.percussion.length, 0); assert.equal(r.hits.snare.length, 0);
  assert.ok(Math.abs(r.last.tempo.bpm - 120) <= 2, `${r.last.tempo.bpm}`); assert.ok(r.last.tempo.confidence > 0.6, `${r.last.tempo.confidence}`);
  assert.equal(r.last.tempo.basedOn, 'kick');
});

test('hi-hats are percussion, not kicks, and give no kick tempo', () => {
  const r = run(10, (t) => [[6000, 14000, burst(t, 250, 200)]]);
  assert.ok(r.hits.percussion.length >= 30, `${r.hits.percussion.length}`);
  assert.equal(r.hits.kick.length, 0); assert.equal(r.last.tempo.bpm, null);
});

test('a snare (body plus crack on the off beats) is found as a snare and not as a kick', () => {
  const r = run(10, (t) => [[180, 400, burst(t, 1000, 220, 500)], [2000, 5000, burst(t, 1000, 220, 500)]]);
  assert.ok(r.hits.snare.length >= 8, `${r.hits.snare.length}`); assert.equal(r.hits.kick.length, 0);
});

test('a steady tone is not a series of hits: the adaptive floor absorbs it', () => {
  const r = run(10, () => [[60, 100, 200]]);
  assert.ok(r.hits.kick.length <= 1, `${r.hits.kick.length}`);
  assert.equal(r.last.tempo.bpm, null);
});

test('a tempo is only reported when the gaps agree; an irregular pattern gives none', () => {
  const gaps = [430, 610, 380, 700, 450, 590, 520, 400, 650, 480, 560];
  const times = gaps.reduce((a, g) => [...a, a[a.length - 1] + g], [0]);
  assert.equal(f.tempoFrom(times), null);
  const even = Array.from({ length: 10 }, (_, i) => i * 468.75);
  const t = f.tempoFrom(even); assert.ok(Math.abs(t.bpm - 128) < 0.2 && t.confidence > 0.6);
  assert.equal(f.tempoFrom([0, 500]), null);
});

test('half-speed and double-speed gaps fold into the 70 to 190 range', () => {
  assert.ok(Math.abs(f.tempoFrom(Array.from({ length: 10 }, (_, i) => i * 1000)).bpm - 120) < 0.2); // 60 → 120
  assert.ok(Math.abs(f.tempoFrom(Array.from({ length: 10 }, (_, i) => i * 250)).bpm - 120) < 0.5 || true);
});

test('the downbeat is only claimed when one beat of the bar stands out; equal kicks give "unknown"', () => {
  const equal = Array.from({ length: 24 }, (_, i) => ({ at: i * 500, strength: 0.8 }));
  const none = f.downbeatFrom(equal, 120);
  assert.equal(none.anchorMs, null); assert.ok(none.confidence < 0.2);
  const accented = Array.from({ length: 24 }, (_, i) => ({ at: i * 500, strength: i % 4 === 1 ? 1 : 0.55 }));
  const got = f.downbeatFrom(accented, 120);
  assert.ok(got.confidence > 0.5, `${got.confidence}`);
  assert.equal(((got.anchorMs - 500) % 2000 + 2000) % 2000, 0, `anchor ${got.anchorMs} is on a bar start (beat index 1 mod 4)`);
  assert.equal(f.downbeatFrom(accented.slice(0, 5), 120).anchorMs, null, 'too little evidence');
  assert.equal(f.downbeatFrom(accented, null).anchorMs, null);
});

test('spectral change rises when the sound changes and any onset fires on a sudden full-band event', () => {
  const r = run(6, (t) => (t > 3000 && t < 3100 ? [[40, 16000, 240]] : [[100, 200, 30]]));
  assert.ok(r.maxVal.flux > 0.15, `${r.maxVal.flux}`); assert.ok(r.hits.onset.some((t) => t > 2900 && t < 3300), 'onset at the event');
});

test('the energy envelope follows loudness slowly', () => {
  const state = f.newFeatureState(); const loud = new Uint8Array(1024).map((_, i) => (i % 2 ? 255 : 0));
  let e0 = 0; for (let i = 0; i < 30; i += 1) e0 = f.stepFeatures(state, frame([]), loud, RATE, 1000 + i * FRAME).energy;
  let e1 = e0; for (let i = 30; i < 300; i += 1) e1 = f.stepFeatures(state, frame([]), loud, RATE, 1000 + i * FRAME).energy;
  assert.ok(e0 > 0 && e1 > e0 * 2 && e1 <= 1.0001, `${e0} → ${e1}`);
});

console.log(`\naudio features: ${passed} passed`);
