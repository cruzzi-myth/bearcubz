// Latency compensation for audio-reactive visuals (Stage G): readings are held back by the set number of milliseconds, never predicted, the delay is bounded,
// the buffer stays small, readings are copied so a later change to the source cannot alter what was stored, and a kick appears in the output exactly that many
// milliseconds after it went in. Simulated readings only.
//   node tests/security/signalControlAudioDelay.test.mjs
import assert from 'node:assert/strict';
import { LevelDelay, MAX_VISUAL_DELAY_MS } from '../../src/features/signal-control/lib/audioDelay.ts';
import { SILENT_LEVELS } from '../../src/features/signal-control/lib/analysis.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const lv = (bass, beat = 0) => ({ ...SILENT_LEVELS, bass, beat, spectrum: SILENT_LEVELS.spectrum.slice(), waveform: SILENT_LEVELS.waveform.slice() });

test('with no delay the latest reading is returned at once', () => { const d = new LevelDelay(); d.push(0, lv(0.2)); d.push(33, lv(0.7)); assert.equal(d.read(33, 0).bass, 0.7); assert.equal(d.read(33, -50).bass, 0.7); });

test('with a delay, the reading that was current that long ago is returned; nothing until that long has passed', () => {
  const d = new LevelDelay(); for (let t = 0; t <= 1000; t += 33) d.push(t, lv(t / 1000));
  assert.equal(d.read(33, 200), null, 'the first 200 ms are waited out, not invented'); const r = d.read(1000, 200); assert.ok(Math.abs(r.bass - 0.8) < 0.04, `${r.bass}`);
});

test('a kick comes out exactly the delay later, at any delay, and no earlier', () => {
  for (const delay of [0, 40, 120, 250, 400]) {
    const d = new LevelDelay(); let seenAt = null;
    for (let t = 0; t <= 1500; t += 10) { d.push(t, lv(0.1, t === 500 ? 1 : 0)); const out = d.read(t, delay); if (out && out.beat === 1 && seenAt === null) seenAt = t; }
    assert.equal(seenAt, 500 + delay, `delay ${delay}`);
  }
});

test('the delay is bounded, and the buffer stays small however long it runs', () => {
  const d = new LevelDelay(); for (let t = 0; t < 600_000; t += 33) d.push(t, lv(0.5)); assert.ok(d.size < 30, `${d.size}`);
  const r = d.read(599_999, 99_999); assert.ok(r, 'an enormous delay is held to the maximum'); const old = new LevelDelay(); old.push(0, lv(0.9)); old.push(500, lv(0.1)); assert.equal(old.read(500, 9999).bass, 0.9, `limited to ${MAX_VISUAL_DELAY_MS} ms`);
});

test('stored readings are copies: changing the source afterwards does not change what is delayed', () => {
  const d = new LevelDelay(); const src = lv(0.3); d.push(0, src); src.bass = 0.99; src.spectrum[0] = 1; d.push(100, lv(0.4));
  const r = d.read(100, 100); assert.equal(r.bass, 0.3); assert.equal(r.spectrum[0], 0);
});

test('when readings stop, the last stays (silence is for the caller to decide), and clear empties it', () => {
  const d = new LevelDelay(); d.push(0, lv(0.5)); assert.equal(d.read(5000, 0).bass, 0.5); d.clear(); assert.equal(d.read(5000, 0), null); assert.equal(d.size, 0);
});

console.log(`\naudio delay: ${passed} passed`);
