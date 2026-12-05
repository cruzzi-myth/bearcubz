// Processing-cost estimates: every effect has a measured cost, and the chain total and warnings follow from them.
//   node tests/security/signalControlCosts.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import { ALL_EFFECTS } from '../../src/features/signal-control/fx/registry.ts';
import { MEASURED_MS, BASE_MS, UNMEASURED_MS, chainCost, costClass, costOf } from '../../src/features/signal-control/fx/costs.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };

test('every registered effect has a measured cost (none falls back to the assumed one)', () => {
  const missing = ALL_EFFECTS.filter((e) => !(e.id in MEASURED_MS)).map((e) => e.id);
  assert.deepEqual(missing, []);
  assert.equal(Object.keys(MEASURED_MS).length, ALL_EFFECTS.length, 'no stale entries either');
});

test('an unknown effect is assumed heavy rather than free', () => {
  assert.equal(costOf('not-an-effect'), UNMEASURED_MS);
  assert.equal(costClass(UNMEASURED_MS), 'heavy');
});

test('an empty chain costs nothing and warns of nothing', () => {
  const none = chainCost(rack.disableAll(rack.defaultRack()), 33.3);
  assert.deepEqual({ enabled: none.enabled, level: none.level, heaviest: none.heaviest }, { enabled: 0, level: 'ok', heaviest: null });
});

test('the total is the base pass plus each active effect, and switched-off effects do not count', () => {
  let r = rack.disableAll(rack.defaultRack());
  r = rack.addEffect(r, 'lq-flow').rack;
  r = rack.addEffect(r, 'lq-feedback').rack;
  const c = chainCost(r, 33.3);
  assert.equal(c.enabled, 2);
  assert.equal(c.ms, Math.round((BASE_MS + MEASURED_MS['lq-flow'] + MEASURED_MS['lq-feedback']) * 10) / 10);
  assert.equal(c.heaviest.id, 'lq-flow');
  const off = chainCost(rack.patchEffect(r, 'lq-flow', { enabled: false }), 33.3);
  assert.equal(off.enabled, 1);
  assert.equal(off.heaviest.id, 'lq-feedback');
});

test('warnings begin above half and above three quarters of the frame', () => {
  let r = rack.disableAll(rack.defaultRack());
  r = rack.addEffect(r, 'lq-flow').rack;
  assert.equal(chainCost(r, 33.3).level, 'ok');
  assert.equal(chainCost(r, 12).level, 'caution', '6.5 ms of 12');
  assert.equal(chainCost(r, 8).level, 'high', '6.5 ms of 8');
});

test('the classes: light under 1 ms, moderate under 2.5, heavy above', () => {
  assert.equal(costClass(0.3), 'light'); assert.equal(costClass(1.4), 'moderate'); assert.equal(costClass(5.5), 'heavy');
});

console.log(`signal control costs: ${passed} passed`);
