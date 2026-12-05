// The MIDI mapping core: parsing, Learn, faders and knobs with pickup, endless encoders, buttons (toggle, held, fired once), critical
// controls that need a deliberate gesture, ports (a message from an unchosen port is ignored), profiles. Simulated bytes only: no
// MIDI device and no djay Pro controller is involved.
//   node tests/security/signalControlMidiMap.test.mjs
import assert from 'node:assert/strict';
import * as m from '../../src/features/signal-control/lib/midiMap.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const PORT = 'Test Controller'; const OTHER = 'djay Pro Controller';
const bind = (over = {}) => m.normalizeBinding({ id: 'mb-test-0001', label: 'x', port: PORT, channel: 0, kind: 'cc', number: 7, mode: 'absolute', target: 'overlay:ov-aaaa-0001:opacity', min: 0, max: 1, pickup: false, ...over });
const ev = (data, port = PORT) => m.parseMidi(port, data);

test('raw bytes: control change, notes on and off, pitch bend; clock and system messages are not channel messages', () => {
  assert.deepEqual(ev([0xb0, 7, 100]), { port: PORT, channel: 0, kind: 'cc', number: 7, value: 100, on: true });
  assert.equal(ev([0x93, 60, 90]).on, true); assert.equal(ev([0x93, 60, 90]).channel, 3);
  assert.equal(ev([0x93, 60, 0]).on, false, 'a note-on with velocity 0 is a note-off');
  assert.equal(ev([0x83, 60, 64]).on, false);
  assert.equal(ev([0xe1, 0x00, 0x40]).value, 8192);
  for (const bytes of [[0xf8], [0xfa], [0xf0, 1, 2, 0xf7], [0xb0], []]) assert.equal(ev(bytes), null);
});

test('a fader or knob maps onto the target range, can be inverted, and is bound to its port, channel and number', () => {
  const b = bind({ min: 0.2, max: 0.8 });
  const memory = m.newMapMemory();
  const at = (value, over = {}) => m.interpret([b], { ...ev([0xb0, 7, value]), ...over }, memory, 0);
  assert.equal(at(0)[0].value, 0.2); assert.ok(Math.abs(at(127)[0].value - 0.8) < 1e-9);
  assert.ok(Math.abs(m.interpret([bind({ invert: true })], ev([0xb0, 7, 127]), memory, 0)[0].value) < 1e-9);
  assert.equal(at(64, { number: 8 }).length, 0, 'another control is not this one');
  assert.equal(at(64, { channel: 5 }).length, 0, 'another channel is not this one');
  assert.equal(m.interpret([b], ev([0xb0, 7, 64], OTHER), memory, 0).length, 0, 'a message from a port that is not chosen is ignored (djay Pro’s own controller keeps its own job)');
  assert.equal(m.interpret([bind({ enabled: false })], ev([0xb0, 7, 64]), memory, 0).length, 0);
});

test('pickup: a fader that is out of step with the screen does nothing until it crosses the value, so nothing jumps', () => {
  const b = bind({ pickup: true }); const memory = m.newMapMemory();
  const send = (v) => m.interpret([b], ev([0xb0, 7, v]), memory, 0, () => 0.5);
  assert.equal(send(10).length, 0); assert.equal(send(30).length, 0);
  const crossed = send(70); assert.equal(crossed.length, 1, 'it passed 0.5 and takes over');
  assert.equal(send(100).length, 1, 'and keeps following afterwards');
  assert.equal(m.interpret([bind({ pickup: true })], ev([0xb0, 7, 64]), m.newMapMemory(), 0, () => 0.5).length, 1, 'a control that lands on the value takes over at once');
});

test('endless encoders in the three common encodings move the value by steps, either way', () => {
  const memory = m.newMapMemory();
  const tick = (mode, value) => m.interpret([bind({ mode, step: 0.02 })], ev([0xb0, 7, value]), memory, 0)[0];
  assert.ok(Math.abs(tick('relative-twos', 1).delta - 0.02) < 1e-9); assert.ok(Math.abs(tick('relative-twos', 127).delta + 0.02) < 1e-9);
  assert.ok(Math.abs(tick('relative-offset', 65).delta - 0.02) < 1e-9); assert.ok(Math.abs(tick('relative-offset', 62).delta + 0.04) < 1e-9);
  assert.ok(Math.abs(tick('relative-sign', 3).delta - 0.06) < 1e-9); assert.ok(Math.abs(tick('relative-sign', 0x40 | 2).delta + 0.04) < 1e-9);
  assert.equal(m.interpret([bind({ mode: 'relative-offset' })], ev([0xb0, 7, 64]), memory, 0).length, 0, 'no movement, no action');
});

test('buttons: toggle flips on each press, held reports down and up, trigger fires once; a release does not fire', () => {
  const memory = m.newMapMemory();
  const note = (mode, down) => m.interpret([bind({ kind: 'note', number: 60, mode, target: 'look:vc-aaaa-0001' })], ev(down ? [0x90, 60, 100] : [0x80, 60, 0]), memory, 0);
  assert.deepEqual(note('toggle', true), [{ type: 'toggle', target: 'look:vc-aaaa-0001' }]); assert.deepEqual(note('toggle', false), []);
  assert.deepEqual(note('trigger', true), [{ type: 'fire', target: 'look:vc-aaaa-0001' }]); assert.deepEqual(note('trigger', false), []);
  assert.deepEqual(note('momentary', true), [{ type: 'hold', target: 'look:vc-aaaa-0001', down: true }]); assert.deepEqual(note('momentary', false), [{ type: 'hold', target: 'look:vc-aaaa-0001', down: false }]);
});

test('performance banks: a pad fires a bank slot by name, once per press', () => {
  const b = bind({ kind: 'note', number: 36, mode: 'trigger', target: 'bank:slot-3' });
  assert.deepEqual(m.interpret([b], ev([0x99, 36, 110]), m.newMapMemory(), 0).length, 0, 'a different channel does not fire it');
  const memory = m.newMapMemory();
  assert.deepEqual(m.interpret([b], ev([0x90, 36, 110]), memory, 0), [{ type: 'fire', target: 'bank:slot-3' }]);
});

test('critical controls (blackout, bypass, flash safety) need a deliberate gesture: a brush does nothing, a hold or a second press does it', () => {
  const memory = m.newMapMemory(); const b = bind({ kind: 'note', number: 1, mode: 'trigger', target: 'action:blackout' });
  const press = (t, down = true) => m.interpret([b], ev(down ? [0x90, 1, 100] : [0x80, 1, 0]), memory, t);
  assert.deepEqual(press(0), [{ type: 'guarded', target: 'action:blackout', need: 'second press' }], 'one quick press only arms it');
  assert.deepEqual(press(150, false), [{ type: 'guarded', target: 'action:blackout', need: 'hold' }], 'released too soon: nothing fired');
  assert.deepEqual(press(10_000), [{ type: 'guarded', target: 'action:blackout', need: 'second press' }]);
  assert.deepEqual(press(10_900, false), [{ type: 'fire', target: 'action:blackout' }], 'held for a moment: it fires');
  assert.deepEqual(press(20_000), [{ type: 'guarded', target: 'action:blackout', need: 'second press' }]);
  assert.deepEqual(press(20_100, false), [{ type: 'guarded', target: 'action:blackout', need: 'hold' }]);
  assert.deepEqual(press(21_500), [{ type: 'fire', target: 'action:blackout' }], 'a second press within a few seconds fires it');
  assert.deepEqual(press(40_000), [{ type: 'guarded', target: 'action:blackout', need: 'second press' }], 'and a stale press does not carry over');
  const hold = m.interpret([bind({ kind: 'note', number: 2, mode: 'momentary', target: 'action:blackout' })], ev([0x90, 2, 100]), m.newMapMemory(), 0);
  assert.equal(hold[0].type, 'hold', 'a momentary blackout is a deliberate hold already');
  for (const t of ['action:blackout', 'action:bypass', 'action:flash-safety', 'action:panic']) assert.ok(m.CRITICAL_ACTIONS.has(t));
});

test('Learn: arm one target, the next press from a chosen port binds it; other ports and releases never do', () => {
  let st = m.armLearn('overlay:ov-aaaa-0001:opacity', 'Overlay opacity', 'absolute', [PORT]);
  assert.ok(st.armed);
  let out = m.learn(st, ev([0xb0, 21, 90], OTHER)); assert.equal(out.binding, null); assert.ok(out.state.armed, 'still waiting');
  out = m.learn(st, ev([0x80, 60, 0])); assert.equal(out.binding, null, 'a release does not bind');
  out = m.learn(st, ev([0xb2, 21, 90]));
  assert.ok(out.binding); assert.deepEqual([out.binding.channel, out.binding.number, out.binding.kind, out.binding.port], [2, 21, 'cc', PORT]); assert.equal(out.state.armed, null);
  assert.equal(m.learn(m.idleLearn(), ev([0xb0, 1, 1])).binding, null, 'nothing binds unless armed');
  assert.equal(m.armLearn('javascript:alert(1)', 'x', 'absolute', [PORT]).armed, null, 'a bad target cannot be armed');
  const btn = m.learn(m.armLearn('look:vc-aaaa-0001', 'Look', 'absolute', [PORT]), ev([0x90, 40, 100]));
  assert.equal(btn.binding.mode, 'trigger', 'a button learned for a fader-style target becomes a trigger');
});

test('bindings from outside are cleaned: bad targets, ports and numbers are refused or clamped', () => {
  assert.equal(m.normalizeBinding({ id: 'x', port: PORT, target: 'fx:a:x' }), null);
  assert.equal(m.normalizeBinding({ id: 'mb-test-0002', port: '', target: 'fx:a:x' }), null);
  assert.equal(m.normalizeBinding({ id: 'mb-test-0003', port: PORT, target: 'rm -rf /' }), null);
  const clean = m.normalizeBinding({ id: 'mb-test-0004', port: PORT, target: 'fx:lq-flow:intensity', channel: 99, number: 999, min: 5, max: -5, mode: 'evil', step: 9 });
  assert.deepEqual([clean.channel, clean.number, clean.min, clean.max, clean.mode, clean.step], [15, 127, 0, 1, 'absolute', 0.01]);
  assert.equal(m.normalizeBindings([bind(), bind(), 5, null]).length, 1);
});

test('controller profiles export without a port and import onto the port you choose; a damaged file is refused', () => {
  const a = bind({ target: 'fx:lq-flow:intensity' }); const b = bind({ id: 'mb-test-0009', number: 8, target: 'bank:slot-1', kind: 'note', mode: 'trigger' });
  const file = m.exportProfile('My pad controller', [a, b, bind({ id: 'mb-test-0010', port: OTHER })], PORT);
  assert.equal(JSON.parse(file).bindings.length, 2); assert.ok(!file.includes(OTHER) && !file.includes(`"port"`));
  const back = m.importProfile(file, 'Another Name'); assert.ok(back.ok && back.bindings.length === 2 && back.bindings.every((x) => x.port === 'Another Name'));
  assert.notEqual(back.bindings[0].id, a.id, 'imported bindings get their own ids');
  assert.equal(m.importProfile('nope', PORT).ok, false); assert.equal(m.importProfile(JSON.stringify({ kind: 'x', version: 1, bindings: [] }), PORT).ok, false);
  assert.equal(m.importProfile(JSON.stringify({ kind: m.PROFILE_FILE, version: 9, bindings: [] }), PORT).ok, false);
});

test('two bindings on the same control are reported', () => {
  assert.deepEqual(m.conflicts([bind({ label: 'A' }), bind({ id: 'mb-test-0011', label: 'B' })]), [{ a: 'A', b: 'B' }]);
  assert.deepEqual(m.conflicts([bind(), bind({ id: 'mb-test-0012', number: 9 })]), []);
});

console.log(`\nmidi map: ${passed} passed`);
