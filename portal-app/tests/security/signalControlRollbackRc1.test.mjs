// Going back to Stage D release candidate 1 must not lose Signal Corruption effects from chains (RC1 does not know them).
//   node tests/security/signalControlRollbackRc1.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import * as legacy from '../../src/features/signal-control/fx/legacy.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const keys = (r) => r.effects.map(rack.keyOf);

let complete = rack.addEffect(rack.defaultRack(), 'lq-flow').rack;
complete = rack.addEffect(complete, 'cr-tearing').rack;
complete = rack.duplicateEffect(complete, 'lq-flow').rack;
complete = rack.addEffect(complete, 'cr-datamosh').rack;
complete = rack.setMaster(complete, 0.6);
/** What RC1 would write back: it keeps core and Liquid (every field) and drops the rest. */
const rewrittenByRc1 = (r) => legacy.viewFor(r, 'rc1');

test('RC1 keeps core and Liquid effects, copies and master level, and drops only Signal Corruption', () => {
  const view = legacy.viewFor(complete, 'rc1');
  assert.deepEqual(keys(view), keys(complete).filter((k) => !k.startsWith('cr-')));
  assert.equal(view.master, 0.6);
});

test('a chain with a Corruption effect needs a copy for RC1; one without does not', () => {
  assert.equal(legacy.hasExtras(complete, 'rc1'), true);
  assert.equal(legacy.hasExtras(rack.addEffect(rack.defaultRack(), 'lq-flow').rack, 'rc1'), false);
  assert.equal(legacy.buildShadow({ fx: rack.defaultRack(), saved: {}, profiles: {} }, 'rc1'), null);
  const shadow = legacy.buildShadow({ fx: complete, saved: { Night: complete }, profiles: { '002': complete } }, 'rc1');
  assert.ok(shadow.fx && shadow.saved.Night && shadow.profiles['002']);
});

test('RC1 rewrote the chain without changing anything it could see: the complete chain comes back as it was', () => {
  const out = legacy.reconcile(complete, rewrittenByRc1(complete), 'rc1');
  assert.equal(out.outcome, 'restored');
  assert.deepEqual(keys(out.rack), keys(complete));
});

test('RC1 changed a Liquid setting and switched an effect off: those changes are kept and the Corruption effects return', () => {
  let edited = rewrittenByRc1(complete);
  edited = rack.patchEffect(edited, 'lq-flow', { intensity: 0.22, enabled: false });
  const out = legacy.reconcile(complete, edited, 'rc1');
  assert.equal(out.outcome, 'merged');
  assert.equal(out.rack.effects.find((e) => rack.keyOf(e) === 'lq-flow').intensity, 0.22);
  assert.equal(out.rack.effects.find((e) => rack.keyOf(e) === 'lq-flow').enabled, false);
  assert.ok(keys(out.rack).includes('cr-tearing') && keys(out.rack).includes('cr-datamosh'));
});

test('an effect RC1 removed on purpose stays removed; one added in RC1 stays added', () => {
  let edited = rack.removeEffect(rewrittenByRc1(complete), 'lq-flow~2');
  edited = rack.addEffect(edited, 'lq-feedback').rack;
  const out = legacy.reconcile(complete, edited, 'rc1');
  assert.ok(!keys(out.rack).includes('lq-flow~2'));
  assert.ok(keys(out.rack).includes('lq-feedback'));
  assert.ok(keys(out.rack).includes('cr-tearing'));
});

test('a Corruption effect goes back after the effect that preceded it', () => {
  const out = legacy.reconcile(complete, rack.patchEffect(rewrittenByRc1(complete), 'ripple', { intensity: 0.1 }), 'rc1');
  const k = keys(out.rack);
  assert.equal(k.indexOf('cr-tearing'), k.indexOf(keys(complete)[keys(complete).indexOf('cr-tearing') - 1]) + 1);
});

test('the two levels are independent: restoring for Stage C does not need or disturb the RC1 copy', () => {
  assert.notEqual(legacy.SHADOW_KEYS.c, legacy.SHADOW_KEYS.rc1);
  assert.deepEqual([...legacy.LEVELS], ['c', 'rc1']);
  // Stage C rewrote the chain (core only); first the Stage C copy, then the RC1 copy bring everything back.
  const stageCRewrite = legacy.viewFor(complete, 'c');
  // The Stage C copy is whatever the last Stage D build could hold: here RC1's view (core and Liquid).
  const firstLevel = legacy.reconcile(legacy.viewFor(complete, 'rc1'), stageCRewrite, 'c');
  const second = legacy.reconcile(complete, firstLevel.rack, 'rc1');
  assert.deepEqual(keys(second.rack).sort(), keys(complete).sort());
});

console.log(`signal control rollback to RC1: ${passed} passed`);
