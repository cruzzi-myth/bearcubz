// The table of what a MIDI control may operate: every target is accepted by the mapping core, continuous ones reach the
// modulation matrix by a path that exists, emergency ones are the guarded ones.
//   node tests/security/signalControlMidiTargets.test.mjs
import assert from 'node:assert/strict';
import * as t from '../../src/features/signal-control/lib/midiTargets.ts';
import * as m from '../../src/features/signal-control/lib/midiMap.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };

test('every target is a valid mapping target, ids are unique, groups are the four the operator sees', () => {
  const ids = t.MIDI_TARGETS.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const x of t.MIDI_TARGETS) assert.ok(m.armLearn(x.id, x.label, 'absolute', ['p']).armed, `${x.id} is accepted by Learn`);
  assert.deepEqual([...new Set(t.MIDI_TARGETS.map((x) => x.group))].sort(), ['Cinematics', 'Emergency', 'Parameters', 'Performance']);
});

test('the owner’s list is covered: FX intensity, overlay opacity, atmosphere, playback speed, reactive, banks, cue, blackout, bypass, cinematics', () => {
  for (const id of ['fx:all-intensity', 'overlay:opacity', 'atmos:intensity', 'overlay:speed', 'sync:cinematic-speed', 'fx:reactive', 'bank:pad-1', 'bank:pad-8', 'action:next-cue', 'action:blackout', 'action:bypass', 'action:take-002']) assert.ok(t.midiTarget(id), id);
});

test('continuous targets map onto matrix targets the pipelines read; buttons have none', () => {
  assert.equal(t.matrixTargetOf('overlay:opacity'), 'overlay:all:opacity');
  assert.equal(t.matrixTargetOf('atmos:intensity'), 'atmos:all:intensity');
  assert.equal(t.matrixTargetOf('sync:cinematic-speed'), 'global:cinematic:speed');
  assert.equal(t.matrixTargetOf('fx:reactive'), null);
  assert.equal(t.matrixTargetOf('action:blackout'), null);
  for (const x of t.MIDI_TARGETS.filter((y) => y.kind === 'continuous' && y.id !== 'fx:reactive')) assert.ok(t.matrixTargetOf(x.id), `${x.id} reaches the matrix`);
});

test('emergency controls are the ones the mapping core guards', () => {
  for (const x of t.MIDI_TARGETS.filter((y) => y.group === 'Emergency')) assert.ok(m.CRITICAL_ACTIONS.has(x.id), x.id);
  assert.ok(!m.CRITICAL_ACTIONS.has('action:next-cue'));
});

test('port names are cleaned for display', () => {
  assert.equal(t.portLabel('Pad\u0000 Controller'), 'Pad Controller'); assert.equal(t.portLabel(''), 'MIDI port'); assert.equal(t.portLabel('x'.repeat(100)).length, 60);
});

console.log(`\nmidi targets: ${passed} passed`);
