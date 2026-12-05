// Audio Input Studio maths: gain, noise gate, clipping and the SIMULATED test signal. No device is involved.
//   node tests/security/signalControlAudioInput.test.mjs
import assert from 'node:assert/strict';
import * as a from '../../src/features/signal-control/lib/audioInput.ts';
import { SILENT_LEVELS } from '../../src/features/signal-control/lib/analysis.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const levels = (level, extra = {}) => ({ ...SILENT_LEVELS, level, bass: level, beat: 1, detectedBpm: 120, ...extra });

test('settings are clamped and bad input falls back to the defaults', () => {
  assert.deepEqual(a.normalizeAudioInput(null), a.DEFAULT_AUDIO_INPUT);
  assert.deepEqual(a.normalizeAudioInput({ gain: 99, gate: -1 }), { gain: 4, gate: 0, visualDelayMs: 0 });
  assert.equal(a.normalizeAudioInput({ visualDelayMs: 9999 }).visualDelayMs, 400, 'the visual delay is held to 400 ms'); assert.equal(a.normalizeAudioInput({ visualDelayMs: -5 }).visualDelayMs, 0); assert.equal(a.normalizeAudioInput({ visualDelayMs: 'x' }).visualDelayMs, 0);
  assert.deepEqual(a.normalizeAudioInput({ gain: 'x', gate: NaN }), a.DEFAULT_AUDIO_INPUT);
  assert.equal(a.gainLabel(1), '0.0 dB'); assert.equal(a.gainLabel(2), '6.0 dB');
});

test('peak and clipping come from full-scale samples only', () => {
  assert.equal(a.peakOf(new Uint8Array([128, 128, 128])), 0);
  assert.ok(a.peakOf(new Uint8Array([128, 255, 10])) > 0.99);
  assert.equal(a.isClipping(0.97), false); assert.equal(a.isClipping(0.99), true);
});

test('the clip indicator stays lit for a moment and counts separate clips', () => {
  const s = a.newClipState();
  assert.equal(a.stepClip(s, 0.3, 0).lit, false);
  assert.equal(a.stepClip(s, 1, 1000).lit, true);
  assert.equal(a.stepClip(s, 1, 1050).count, 1); // the same burst
  assert.equal(a.stepClip(s, 0.2, 2000).lit, true);
  assert.equal(a.stepClip(s, 0.2, 3000).lit, false);
  assert.equal(a.stepClip(s, 1, 4000).count, 2);
});

test('a gate of 0 passes everything; a gate silences quiet input, keeps loud input, and does not chatter', () => {
  const st = a.newGateState();
  assert.equal(a.applyGate(levels(0.05), 0, st).level, 0.05);
  const g = a.newGateState();
  const quiet = a.applyGate(levels(0.1), 0.2, g);
  assert.equal(quiet.level, 0); assert.equal(quiet.beat, 0); assert.equal(quiet.detectedBpm, null);
  assert.ok(quiet.spectrum.every((v) => v === 0));
  assert.equal(a.applyGate(levels(0.3), 0.2, g).level, 0.3); // opens
  assert.equal(a.applyGate(levels(0.18), 0.2, g).level, 0.18); // stays open just under the threshold (hysteresis)
  assert.equal(a.applyGate(levels(0.1), 0.2, g).level, 0); // closes well below
});

test('the test signals have the shape they claim: kicks on the beat, silence is silent, the sweep moves', () => {
  const bpm = 120; const beat = 0.5;
  assert.equal(a.testSample('silence', 1.23, bpm), 0);
  const peakNear = (t) => { let m = 0; for (let i = 0; i < 400; i += 1) m = Math.max(m, Math.abs(a.testSample('kick', t + i / 48000, bpm))); return m; };
  assert.ok(peakNear(beat * 3) > 0.2, 'a kick sounds on the beat');
  assert.ok(peakNear(beat * 3 + 0.35) < 0.05, 'and has died away before the next');
  assert.ok(a.kickPitch(0) > a.kickPitch(200), 'the pitch falls');
  assert.equal(a.beatMs(120), 500); assert.equal(a.beatMs(5), 2000);
  assert.ok(a.TEST_SIGNALS.every((t) => a.isTestSignal(t.id)) && !a.isTestSignal('mic'));
  let peak = 0; for (let t = 0; t < 4; t += 0.01) peak = Math.max(peak, Math.abs(a.testSample('house', t, bpm)));
  assert.ok(peak <= 1.2, 'house stays near full scale, never wildly over');
});

console.log(`\naudio input: ${passed} passed`);
