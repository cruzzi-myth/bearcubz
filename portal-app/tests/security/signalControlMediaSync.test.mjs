// Tempo-synchronised media playback: the speed each mode asks for between 50 and 200 BPM, half and double time, every musical loop
// length, the reference tempo, limits, reverse, inheritance, smoothing through rapid tempo changes, phase trim and rationed seeking,
// and the flash-safety cap at every speed. Simulated: no media is played here.
//   node tests/security/signalControlMediaSync.test.mjs
import assert from 'node:assert/strict';
import * as s from '../../src/features/signal-control/lib/mediaSync.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const ctx = (over = {}) => ({ engineBpm: 120, anchorMs: 0, nowMs: 0, beatsPerBar: 4, hasTempo: true, durationSec: 2, manualRate: 1, audioLevel: null, flashSafety: false, kind: 'animation', ...over });
const cfg = (over = {}) => s.resolveSync([over]);

test('free running is the default and changes nothing: the existing speed stands at any tempo', () => {
  assert.equal(s.DEFAULT_SYNC.mode, 'free');
  for (const bpm of [50, 90, 128, 200]) { const r = s.targetRate(cfg(), ctx({ engineBpm: bpm, manualRate: 1.25 })); assert.equal(r.rate, 1.25); assert.equal(r.status, 'free'); }
});

test('BPM synchronised: engine BPM ÷ reference BPM, from 50 to 200 BPM, with the multiplier', () => {
  for (const [bpm, ref, want] of [[50, 100, 0.5], [100, 100, 1], [128, 64, 2], [200, 100, 2], [120, 96, 1.25]]) near(s.targetRate(cfg({ mode: 'bpm', refBpm: ref, minRate: 0.05, maxRate: 8 }), ctx({ engineBpm: bpm })).rate, want);
  near(s.targetRate(cfg({ mode: 'bpm', refBpm: 100, multiplier: 1.5 }), ctx({ engineBpm: 100 })).rate, 1.5);
});

test('an animation is not assumed to have a tempo: no reference, no sync, and it says why', () => {
  const r = s.targetRate(cfg({ mode: 'bpm', refBpm: 0 }), ctx({ manualRate: 1.1 }));
  assert.equal(r.status, 'needs-reference'); assert.equal(r.rate, 1.1); assert.match(r.note, /reference BPM/);
  assert.equal(s.targetRate(cfg({ mode: 'bpm', refBpm: 100 }), ctx({ hasTempo: false })).status, 'no-tempo');
});

test('half time and double time', () => {
  near(s.targetRate(cfg({ mode: 'bpm', refBpm: 120, timeScale: 0.5 }), ctx()).rate, 0.5);
  near(s.targetRate(cfg({ mode: 'bpm', refBpm: 120, timeScale: 2 }), ctx()).rate, 2);
  // loop modes: half time makes the same loop twice as long, so the media plays at half the speed
  const full = s.targetRate(cfg({ mode: 'bar', loop: 'bar' }), ctx({ durationSec: 4 })).rate;
  const half = s.targetRate(cfg({ mode: 'bar', loop: 'bar', timeScale: 0.5 }), ctx({ durationSec: 4 })).rate;
  near(half, full / 2);
});

test('every musical loop length: one pass of the animation lasts exactly that long', () => {
  const expectBeats = { q: 0.25, h: 0.5, 1: 1, 2: 2, 4: 4, bar: 4, '2bar': 8, '4bar': 16, '8bar': 32, '16bar': 64, '32bar': 128 };
  for (const bpm of [50, 100, 128, 174, 200]) for (const id of s.LOOP_IDS) {
    const mode = s.LOOP_LENGTHS.find((l) => l.id === id).group;
    const loopSec = (expectBeats[id] * 60) / bpm;
    const duration = loopSec * 1.3; // an animation 1.3× as long as the loop: inside the speed limits at every tempo
    const r = s.targetRate(cfg({ mode, loop: id, minRate: 0.05, maxRate: 8 }), ctx({ engineBpm: bpm, durationSec: duration }));
    near(r.loopSec, loopSec, 1e-9);
    // real time for one pass = duration / rate
    near(duration / Math.abs(r.rate), loopSec, 1e-6 * loopSec + 1e-9);
  }
  assert.equal(s.LOOP_LENGTHS.length, 11);
});

test('a loop outside the chosen mode falls back to that mode’s own default', () => {
  assert.equal(s.targetRate(cfg({ mode: 'phrase', loop: 'q' }), ctx()).loop, '8bar');
  assert.equal(s.targetRate(cfg({ mode: 'bar', loop: '8bar' }), ctx()).loop, 'bar');
  assert.equal(s.targetRate(cfg({ mode: 'beat', loop: '4' }), ctx()).loop, '4');
});

test('a loop mode needs the length of the animation, and says so', () => {
  const r = s.targetRate(cfg({ mode: 'bar' }), ctx({ durationSec: 0, manualRate: 0.9 }));
  assert.equal(r.status, 'needs-duration'); assert.equal(r.rate, 0.9);
});

test('minimum and maximum speed, and the report that it was limited', () => {
  const r = s.targetRate(cfg({ mode: 'bpm', refBpm: 50, minRate: 0.5, maxRate: 3 }), ctx({ engineBpm: 200 }));
  assert.equal(r.rate, 3); assert.equal(r.status, 'limited'); assert.match(r.note, /Limited/);
  assert.equal(s.targetRate(cfg({ mode: 'bpm', refBpm: 200, minRate: 0.5, maxRate: 3 }), ctx({ engineBpm: 50 })).rate, 0.5);
  assert.equal(s.resolveSync([{ minRate: 5, maxRate: 2 }]).minRate, 2, 'a minimum above the maximum is brought down');
});

test('flash protection at every speed: with flash safety on, nothing plays faster than 2×', () => {
  for (const mode of ['bpm', 'bar', 'beat', 'phrase', 'hybrid', 'manual']) {
    const c = cfg({ mode, refBpm: 40, loop: mode === 'phrase' ? '8bar' : mode === 'bar' ? 'bar' : '1', maxRate: 8, multiplier: 8, minRate: 0.05 });
    const safe = s.targetRate(c, ctx({ engineBpm: 200, flashSafety: true, durationSec: 30 }));
    const open = s.targetRate(c, ctx({ engineBpm: 200, flashSafety: false, durationSec: 30 }));
    assert.ok(Math.abs(safe.rate) <= s.SAFE_MAX_RATE + 1e-9, `${mode} safe ${safe.rate}`);
    assert.ok(Math.abs(open.rate) >= Math.abs(safe.rate), `${mode} open ${open.rate}`);
  }
  assert.ok(Math.abs(s.targetRate(cfg({ mode: 'free' }), ctx({ manualRate: 5, flashSafety: true })).rate) <= s.SAFE_MAX_RATE, 'even a free-running manual speed is capped');
});

test('reverse plays backwards for animations and generators, and is refused for video', () => {
  assert.ok(s.targetRate(cfg({ mode: 'bpm', refBpm: 120, reverse: true }), ctx()).rate < 0);
  const video = s.targetRate(cfg({ mode: 'bpm', refBpm: 120, reverse: true }), ctx({ kind: 'video' }));
  assert.ok(video.rate > 0); assert.match(video.note, /Reverse is not available for video/);
  assert.equal(s.reverseSupported('video'), false); assert.equal(s.reverseSupported('animation'), true);
});

test('audio-reactive speed follows the level around the manual speed; no audio means the manual speed', () => {
  const loud = s.targetRate(cfg({ mode: 'audio', audioDepth: 0.5, maxRate: 4 }), ctx({ audioLevel: 1 })).rate;
  const quiet = s.targetRate(cfg({ mode: 'audio', audioDepth: 0.5, minRate: 0.1 }), ctx({ audioLevel: 0 })).rate;
  assert.ok(loud > 1.2 && quiet < 0.8);
  const none = s.targetRate(cfg({ mode: 'audio' }), ctx({ audioLevel: null })); assert.equal(none.rate, 1);
});

test('hybrid: the tempo sets the speed and the audio only adds a little', () => {
  const quiet = s.targetRate(cfg({ mode: 'hybrid', refBpm: 120 }), ctx({ audioLevel: 0 })).rate;
  const loud = s.targetRate(cfg({ mode: 'hybrid', refBpm: 120 }), ctx({ audioLevel: 1 })).rate;
  assert.ok(loud > quiet && loud / quiet < 1.4 && Math.abs((loud + quiet) / 2 - 1) < 0.01);
  const bar = s.targetRate(cfg({ mode: 'hybrid', loop: 'bar' }), ctx({ durationSec: 2, audioLevel: 0.5 }));
  near(bar.rate, 1); // 2 s animation over a 2 s bar
});

test('inheritance: global, preset, variation and instance; a level that says nothing inherits; the narrowest wins', () => {
  const global = { mode: 'bpm', refBpm: 100, multiplier: 1 };
  const preset = { refBpm: 120 };
  const variation = undefined;
  const instance = { multiplier: 2 };
  const r = s.resolveSync([global, preset, variation, instance]);
  assert.equal(r.mode, 'bpm'); assert.equal(r.refBpm, 120); assert.equal(r.multiplier, 2);
  assert.equal(s.resolveSync([global, { mode: 'free' }]).mode, 'free', 'an instance can switch it off');
  const chain = [{ name: 'global', level: global }, { name: 'preset', level: preset }, { name: 'variation', level: variation }, { name: 'instance', level: instance }];
  assert.equal(s.originOf('refBpm', chain), 'preset'); assert.equal(s.originOf('multiplier', chain), 'instance'); assert.equal(s.originOf('mode', chain), 'global'); assert.equal(s.originOf('loop', chain), 'default');
});

test('settings from outside are cleaned; nothing unknown survives; an empty level is nothing', () => {
  assert.equal(s.normalizeSyncLevel(null), undefined); assert.equal(s.normalizeSyncLevel({}), undefined); assert.equal(s.normalizeSyncLevel({ evil: 1 }), undefined);
  const l = s.normalizeSyncLevel({ mode: 'bpm', refBpm: 9999, multiplier: 99, minRate: 0, maxRate: 99, timeScale: 3, smoothing: 5, loop: 'forever', audioDepth: -1, reverse: 'yes', downbeat: true, extra: 'x' });
  assert.equal(l.mode, 'bpm'); assert.ok(l.refBpm <= s.SYNC_LIMITS.refBpm[1]); assert.equal(l.multiplier, 8); assert.equal(l.minRate, 0.05); assert.equal(l.maxRate, 8); assert.equal(l.timeScale, undefined); assert.equal(l.smoothing, 0.95);
  assert.equal(l.loop, undefined); assert.equal(l.audioDepth, 0); assert.equal(l.reverse, undefined); assert.equal(l.downbeat, true); assert.equal(l.extra, undefined);
  assert.equal(s.normalizeSyncLevel({ mode: 'nope' }), undefined);
  assert.equal(s.normalizeSyncLevel({ refBpm: 0 }).refBpm, 0, 'zero clears the reference');
});

test('rapid tempo changes: the speed eases and never jumps faster than the limit', () => {
  // The tempo jumps 60 → 180 → 90 → 200 once a second, for 12 seconds at 30 Hz.
  const tempos = [60, 180, 90, 200];
  let rate = 0.5; let worst = 0; let last = rate;
  for (let t = 0; t < 12_000; t += 33) {
    const bpm = tempos[Math.floor(t / 1000) % 4];
    const wanted = s.targetRate(cfg({ mode: 'bpm', refBpm: 120, smoothing: 0.7 }), ctx({ engineBpm: bpm })).rate;
    rate = s.stepRate(rate, wanted, 33, 0.7);
    worst = Math.max(worst, Math.abs(rate - last) / 0.033); last = rate;
  }
  assert.ok(worst <= 4 + 1e-6, `fastest change ${worst.toFixed(2)} per second`);
  // With no smoothing it follows at once (up to the cap); with a lot it is slower to arrive.
  assert.ok(Math.abs(s.stepRate(1, 1.05, 33, 0) - 1.05) < 1e-9, 'a small change is followed at once');
  near(s.stepRate(1, 3, 33, 0), 1 + 4 * 0.033, 1e-9); // a big one is still capped per second
  const quick = s.stepRate(1, 2, 100, 0.1); const slow = s.stepRate(1, 2, 100, 0.9);
  assert.ok(quick > slow && slow > 1);
  assert.equal(s.stepRate(Number.NaN, 1.3, 33, 0.5), 1.3);
});

test('phase: the media should be where the downbeat says, a small trim closes the gap, and a seek is a last resort', () => {
  const c = ctx({ engineBpm: 120, durationSec: 2, nowMs: 5000 }); const set = cfg({ mode: 'bar', loop: 'bar', downbeat: true });
  const r = s.targetRate(set, c);
  // one bar is 2 s, the media is 2 s: desired position is the time into the bar
  near(s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1, 0, true).desiredSec, 1);
  const onTime = s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1, 0, true); near(onTime.trim, 0); assert.equal(onTime.seekTo, null);
  const late = s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 0.9, 0, true); assert.ok(late.trim > 0 && late.trim <= 0.06 && late.seekTo === null);
  const early = s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1.1, 0, true); assert.ok(early.trim < 0);
  const wrapped = s.phasePlan('bar', { ...c, nowMs: 1990 }, set, r.loopSec, 0.05, 0, true); assert.ok(Math.abs(wrapped.errorSec) < 0.1, 'across the loop point the gap is small, not nearly a whole loop');
  const far = s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1.6, -1e9, true); assert.ok(far.seekTo !== null);
  assert.equal(s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1.6, 900, true).seekTo, null, 'seeks are rationed to one every two seconds');
  assert.equal(s.phasePlan('bar', { ...c, nowMs: 1000 }, set, r.loopSec, 1.6, 0, false).seekTo, null, 'media that cannot seek is only trimmed');
});

test('over a minute of drift at 128 BPM the media stays on the beat using trim alone (no seeks)', () => {
  const set = cfg({ mode: 'bar', loop: 'bar', downbeat: true, minRate: 0.05, maxRate: 8 });
  const duration = 1.875; // exactly one bar at 128 BPM
  let media = 0.31; let seeks = 0; let maxErr = 0;
  for (let t = 0; t <= 60_000; t += 33) {
    const c = ctx({ engineBpm: 128, durationSec: duration, nowMs: t, anchorMs: 0 });
    const base = s.targetRate(set, c).rate;
    const plan = s.phasePlan('bar', c, set, 1.875, media, -1e9, true);
    if (plan.seekTo !== null) { media = plan.seekTo; seeks += 1; }
    media += (0.033 * base * (1 + plan.trim));
    if (t > 8000) maxErr = Math.max(maxErr, Math.abs(plan.errorSec));
  }
  assert.equal(seeks, 0, `${seeks} seeks`);
  assert.ok(maxErr < 0.02, `worst error after settling ${maxErr.toFixed(4)} s`);
});

test('the readout says what the operator needs: original and effective speed, reference, engine BPM, loop length, status', () => {
  const set = cfg({ mode: 'bar', loop: '2bar', timeScale: 0.5 });
  const c = ctx({ durationSec: 4, manualRate: 1 }); const r = s.targetRate(set, c);
  const out = s.readout(set, c, r, r.rate);
  assert.match(out.engineBpm, /half time/); assert.match(out.loop, /Two bars/); assert.equal(out.original, '1.00×'); assert.match(out.effective, /×/); assert.equal(out.reference, 'none set'); assert.match(out.status, /fits two bars/i);
  assert.equal(s.readout(cfg(), ctx({ hasTempo: false }), s.targetRate(cfg(), ctx()), 1).engineBpm, 'not set');
});

console.log(`\nmedia sync: ${passed} passed`);
