// FX Rack management: reordering, removal, clearing and the Active/Inactive view, as pure functions.
//   node tests/security/signalControlRackManage.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import { effectById, COLLECTION_EFFECTS } from '../../src/features/signal-control/fx/registry.ts';
import { parseView, DEFAULT_VIEW, matches } from '../../src/features/signal-control/fx/view.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const keys = (r) => r.effects.map(rack.keyOf);
const sample = () => {
  let r = rack.defaultRack();
  r = rack.addEffect(r, 'lq-flow').rack;
  r = rack.addEffect(r, 'lq-feedback').rack;
  r = rack.duplicateEffect(r, 'lq-flow').rack;
  return r;
};

test('moveRelative puts one effect before or after another and leaves everything else in order', () => {
  const r = sample();
  const k = keys(r);
  const moved = rack.moveRelative(r, k[0], k[3], 'after');
  assert.deepEqual(keys(moved), [...k.slice(1, 4), k[0], ...k.slice(4)]);
  assert.deepEqual(keys(rack.moveRelative(moved, k[0], k[1], 'before')), [k[0], ...k.slice(1, 4), ...k.slice(4)]);
  assert.equal(rack.moveRelative(r, k[1], k[1], 'before'), r, 'onto itself changes nothing');
  assert.equal(rack.moveRelative(r, 'nope', k[1], 'before'), r);
});

test('moving within a section passes only the neighbour in that section: the other section keeps its places', () => {
  let r = rack.disableAll(rack.defaultRack());
  r = rack.patchEffect(r, rack.keyOf(r.effects[0]), { enabled: true });
  r = rack.patchEffect(r, rack.keyOf(r.effects[2]), { enabled: true });
  r = rack.patchEffect(r, rack.keyOf(r.effects[4]), { enabled: true });
  const on = r.effects.filter((e) => e.enabled).map(rack.keyOf);
  const off = r.effects.filter((e) => !e.enabled).map(rack.keyOf);
  const moved = rack.moveAmong(r, on[2], -1, (e) => e.enabled);
  assert.deepEqual(moved.effects.filter((e) => e.enabled).map(rack.keyOf), [on[0], on[2], on[1]]);
  assert.deepEqual(moved.effects.filter((e) => !e.enabled).map(rack.keyOf), off, 'the inactive ones are in the order they were');
  assert.equal(rack.moveAmong(r, on[0], -1, (e) => e.enabled), r, 'the first of its section cannot go earlier');
});

test('the Active/Inactive view is a view: the same effects, none lost, none reordered in the rack', () => {
  const r = sample();
  const before = JSON.stringify(r);
  const { active, inactive } = rack.sections(r);
  assert.equal(active.length + inactive.length, r.effects.length);
  assert.equal(JSON.stringify(r), before, 'building the view does not touch the chain');
  assert.ok(active.every((e) => e.enabled) && inactive.every((e) => !e.enabled));
  // Within a section, relative processing order is the chain's order.
  const index = (e) => r.effects.indexOf(e);
  assert.ok(active.every((e, i) => i === 0 || index(active[i - 1]) < index(e)));
  assert.ok(inactive.every((e, i) => i === 0 || index(inactive[i - 1]) < index(e)));
});

test('disable all switches everything off and changes nothing else', () => {
  const r = sample();
  const off = rack.disableAll(r);
  assert.ok(off.effects.every((e) => !e.enabled));
  assert.deepEqual(keys(off), keys(r));
  assert.equal(JSON.stringify(off.effects.map((e) => e.params)), JSON.stringify(r.effects.map((e) => e.params)));
  assert.equal(rack.disableAll(off), off, 'nothing to do: the very same chain comes back');
});

test('removing disabled added effects removes only switched-off copies and collection effects, never a built-in', () => {
  let r = sample();
  const coreKeys = keys(rack.defaultRack());
  r = rack.disableAll(r);
  r = rack.patchEffect(r, 'lq-flow~2', { enabled: true });
  assert.equal(rack.removableDisabled(r).length, 2, 'lq-flow and lq-feedback are off and removable');
  const out = rack.removeDisabledAdded(r);
  assert.deepEqual(keys(out).filter((k) => !coreKeys.includes(k)), ['lq-flow~2'], 'the one still switched on stays');
  assert.ok(coreKeys.every((k) => keys(out).includes(k)), 'every built-in effect is still in the chain');
});

test('clear chain keeps the built-in effects (switched off, settings kept) and removes everything added', () => {
  let r = sample();
  r = rack.patchEffect(r, 'ripple', { intensity: 0.31 });
  const cleared = rack.clearChain(r);
  assert.ok(cleared.effects.every((e) => !e.enabled));
  assert.deepEqual(keys(cleared), keys(rack.defaultRack()));
  assert.equal(cleared.effects.find((e) => e.id === 'ripple').intensity, 0.31);
});

test('removing an instance never makes an effect unavailable: every registry effect can still be added back', () => {
  let r = sample();
  r = rack.clearChain(r);
  for (const d of COLLECTION_EFFECTS) assert.equal(rack.canAdd(r, d.id), true, `${d.id} can be added again`);
  assert.ok(effectById('lq-flow'));
});

test('a built-in effect cannot be removed from the chain, only switched off', () => {
  const r = rack.defaultRack();
  for (const e of r.effects) assert.equal(rack.canRemove(e), false);
  assert.equal(rack.removeEffect(r, rack.keyOf(r.effects[0])), r);
});

test('move to either end', () => {
  const r = sample();
  const k = keys(r);
  assert.equal(keys(rack.moveToEdge(r, k[2], 'start'))[0], k[2]);
  assert.equal(keys(rack.moveToEdge(r, k[2], 'end')).at(-1), k[2]);
  assert.equal(keys(rack.moveToEdge(r, k[2], 'start')).length, k.length);
});

test('the saved layout is read defensively', () => {
  assert.deepEqual(parseView(null), DEFAULT_VIEW);
  assert.deepEqual(parseView({ grouped: 'yes', activeOpen: false, collection: 7 }), { ...DEFAULT_VIEW, activeOpen: false });
  assert.equal(parseView({ collection: 'liquid' }).collection, 'liquid');
  assert.equal(parseView({ collection: 'x'.repeat(200) }).collection, 'all');
});

test('search matches name, group, hint and collection label, ignoring case', () => {
  assert.equal(matches('Flowing displacement', ['Liquid Dynamics'], 'LIQUID'), true);
  assert.equal(matches('Flowing displacement', ['Liquid Dynamics'], 'corrupt'), false);
  assert.equal(matches('x', [], '   '), true);
});

console.log(`signal control rack management: ${passed} passed`);
