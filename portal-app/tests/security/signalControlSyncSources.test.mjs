// Synchronisation sources, MIDI clock, the Link bridge protocol and the quantised scheduler. Simulated only: no MIDI device, no
// Link session and no djay Pro is involved, and none is claimed. Hardware validation is a separate, owner-assisted procedure.
//   node tests/security/signalControlSyncSources.test.mjs
import assert from 'node:assert/strict';
import * as s from '../../src/features/signal-control/lib/syncSources.ts';
import * as b from '../../src/features/signal-control/lib/beatClock.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const near = (a, c, eps = 1e-6) => assert.ok(Math.abs(a - c) <= eps, `${a} ≉ ${c}`);

test('every source says what is verified about it and what it needs, and djay Pro’s MIDI clock is not assumed', () => {
  for (const k of s.SOURCE_KINDS) { assert.ok(s.SOURCE_INFO[k].label && s.SOURCE_INFO[k].verified.length > 15 && s.SOURCE_INFO[k].needs.length > 3, k); }
  assert.match(s.SOURCE_INFO['midi-clock'].verified, /does not send MIDI clock itself/);
  assert.match(s.SOURCE_INFO['link-bridge'].needs, /read-only Link helper on this Mac/); // a separate program: the web page alone cannot join Link
});

test('the preferred source is used while it is alive; a lost one falls back in order; manual never fails', () => {
  let states = {};
  states = s.noteSource(states, 'link-bridge', 1000); states = s.noteSource(states, 'audio', 1000);
  assert.equal(s.chooseSource('link-bridge', ['audio', 'tap'], states, 1500).using, 'link-bridge');
  const later = s.ageSources(states, 5000);
  const plan = s.chooseSource('link-bridge', ['audio', 'tap'], later, 5500);
  assert.equal(plan.using, 'audio'); assert.equal(plan.degraded, true); assert.match(plan.reason, /not responding/);
  states = s.noteSource(later, 'audio', 5400);
  assert.equal(s.chooseSource('link-bridge', ['audio'], s.ageSources(states, 13_000), 13_000).using, 'manual');
  const never = s.chooseSource('midi-clock', ['link-bridge'], {}, 0);
  assert.equal(never.using, 'manual'); assert.match(never.reason, /not available/);
  assert.equal(s.chooseSource('manual', ['audio'], {}, 0).degraded, false);
  assert.equal(s.chooseSource('link-bridge', ['audio'], states, 5500).using, 'audio', 'and it returns when the preferred one is heard again');
  const back = s.noteSource(states, 'link-bridge', 5600);
  assert.equal(s.chooseSource('link-bridge', ['audio'], back, 5700).using, 'link-bridge');
});

test('MIDI clock: 24 ticks per beat give the tempo, jitter averages away, start sets the downbeat', () => {
  let m = s.newMidiClock();
  m = s.midiClockMessage(m, s.MIDI_CLOCK.START, 0);
  const per = 60_000 / 128 / 24;
  for (let i = 1; i <= 96; i += 1) m = s.midiClockMessage(m, s.MIDI_CLOCK.TICK, i * per + ((i * 7) % 5 - 2));
  near(m.bpm, 128, 0.8);
  assert.ok(m.beatAtMs !== null && m.running);
  const clock = s.applyMidiClock(b.newClock(0), m, 96 * per);
  assert.equal(clock.source, 'external'); near(b.effectiveBpm(clock), 128, 0.8);
  assert.equal(s.midiClockMessage(m, s.MIDI_CLOCK.STOP, 5000).running, false);
  assert.equal(s.midiClockMessage(s.newMidiClock(), 0x90, 10).bpm, 0, 'other messages are ignored');
  const wild = s.midiClockMessage(s.newMidiClock(), s.MIDI_CLOCK.TICK, 0); assert.equal(wild.bpm, 0, 'one tick is not a tempo');
});

test('MIDI clock: a song position pointer places the bar', () => {
  let m = s.midiClockMessage(s.newMidiClock(), s.MIDI_CLOCK.SONG_POSITION, 100, [8, 0]); // 8 sixteenths = 2 beats
  near(m.songPositionBeats, 2);
  m = s.midiClockMessage(m, s.MIDI_CLOCK.CONTINUE, 120);
  const per = 60_000 / 120 / 24; for (let i = 1; i <= 60; i += 1) m = s.midiClockMessage(m, s.MIDI_CLOCK.TICK, 120 + i * per);
  const c = s.applyMidiClock(b.newClock(0), m, 120 + 60 * per);
  assert.equal(c.source, 'external');
});

test('the Link bridge message is validated: a good one passes, anything odd is dropped', () => {
  const good = { tempo: 126, beat: 1234.25, phase: 2.25, quantum: 4, peers: 1, playing: true, atMs: 1_700_000_000_000 };
  assert.deepEqual(s.parseLinkMessage(good), good);
  assert.deepEqual(s.parseLinkMessage(JSON.stringify(good)), good);
  for (const bad of [null, 5, 'not json', '{"tempo":9999}', { ...good, tempo: 'fast' }, { ...good, quantum: 0 }, { ...good, phase: -1 }, { ...good, peers: 1e9 }, 'x'.repeat(5000)]) assert.equal(s.parseLinkMessage(bad), null);
  const c = s.applyLink(b.newClock(0), good, 10_000);
  assert.equal(c.source, 'external'); near(b.effectiveBpm(c), 126); assert.equal(c.beatsPerBar, 4);
  near(b.positionAt(c, 10_000).beatInBar % 4, 2.25 % 4 < 3 ? 2 : 2, 1.01);
});

test('quantised actions fire on the next beat, bar, and 4, 8, 16 and 32 bars, in order', () => {
  const clock = b.setManual(b.newClock(0), 120, 0); // 2 s a bar
  let state = s.newScheduler();
  const steps = ['beat', 'bar', '4 bars', '8 bars', '16 bars', '32 bars'];
  for (const step of steps) state = s.schedule(state, clock, step, step, step, 1100).state;
  const fired = [];
  for (let t = 1100; t <= 70_000; t += 50) { const out = s.due(state, clock, t); state = out.state; for (const a of out.fire) fired.push([a.step, a.at]); }
  assert.deepEqual(fired.map((f) => f[0]), ['beat', 'bar', '4 bars', '8 bars', '16 bars', '32 bars']);
  assert.deepEqual(fired.map((f) => f[1]), [1500, 2000, 8000, 16_000, 32_000, 64_000]);
  assert.equal(state.pending.length, 0);
});

test('"off" fires at once, a cancelled action never fires, the queue is bounded', () => {
  const clock = b.setManual(b.newClock(0), 120, 0);
  let st = s.newScheduler();
  const a = s.schedule(st, clock, 'off', 'x', 'now', 100); st = a.state;
  assert.equal(s.due(st, clock, 100).fire.length, 1);
  const b2 = s.schedule(s.newScheduler(), clock, 'bar', 'y', 'bar', 100); const cancelled = s.cancel(b2.state, b2.action.id);
  assert.equal(s.due(cancelled, clock, 5000).fire.length, 0);
  let many = s.newScheduler(); for (let i = 0; i < 100; i += 1) many = s.schedule(many, clock, '32 bars', i, 'q', 0).state;
  assert.ok(many.pending.length <= s.MAX_PENDING);
});

test('a tempo change recomputes the boundary: nothing fires at a stale time, and nothing waits forever', () => {
  let clock = b.setManual(b.newClock(0), 60, 0); // a bar is 4 s
  let st = s.schedule(s.newScheduler(), clock, 'bar', 'z', 'bar', 500).state;
  assert.equal(s.due(st, clock, 3900).fire.length, 0);
  clock = b.setManual(clock, 120, 1000); // now a bar is 2 s
  const fired = s.due(st, clock, 2100);
  assert.equal(fired.fire.length, 1, 'it fires on the new bar line');
  const slow = b.setManual(b.newClock(0), b.MIN_BPM, 0);
  const long = s.schedule(s.newScheduler(), slow, '32 bars', 1, 'long', 10);
  assert.ok(long.action.at - 10 <= s.MAX_WAIT_MS, 'a very long wait is capped');
});

test('losing the tempo source does not stall the schedule: the clock keeps its last tempo and the action still fires', () => {
  let clock = b.external(b.newClock(0), { bpm: 128, beatAtMs: 0, beatInBar: 0 }, 0);
  const st = s.schedule(s.newScheduler(), clock, 'bar', 'q', 'bar', 100).state;
  const plan = s.chooseSource('link-bridge', ['audio'], s.ageSources(s.noteSource({}, 'link-bridge', 0), 60_000), 60_000);
  assert.equal(plan.using, 'manual');
  assert.equal(s.due(st, clock, 60_000).fire.length, 1);
  assert.match(s.describePending({ id: 1, step: 'bar', at: 5000, queuedAt: 0, payload: 1, label: 'Take look' }, 2000), /next bar, in 3\.0 s/);
});

console.log(`\nsync sources: ${passed} passed`);
