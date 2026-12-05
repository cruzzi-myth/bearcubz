// The shared atmosphere application service (pure part): applying a configuration to the FX Rack, easing in and out, and refusing a filter
// this version does not have. The Atmosphere Studio and the Intelligent Visual Director both use it.
//   node tests/security/signalControlAtmosphereService.test.mjs
import assert from 'node:assert/strict';
import * as a from '../../src/features/signal-control/fx/atmosphere.ts';
import * as r from '../../src/features/signal-control/fx/rack.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const [f1, f2] = a.ATMOSPHERE_FILTERS;
const config = (def, over = {}) => ({ ...a.startingConfig(def.id), ...over });
const base = () => r.defaultRack();

test('there are atmosphere filters to work with, and a configuration names one that exists', () => {
  assert.ok(a.ATMOSPHERE_FILTERS.length >= 2);
  assert.equal(a.atmosphereAvailable(config(f1)), true);
  assert.equal(a.atmosphereAvailable({ ...config(f1), id: 'no-such-filter' }), false);
});

test('applying adds the filter once and then only updates it (no duplicates), leaving every other effect alone', () => {
  const start = base(); const others = start.effects.length;
  const once = a.applyConfigToRack(start, config(f1, { intensity: 0.4 }));
  assert.equal(once.effects.length, others + 1);
  const twice = a.applyConfigToRack(once, config(f1, { intensity: 0.9 }));
  assert.equal(twice.effects.length, others + 1);
  assert.equal(twice.effects.find((e) => e.id === f1.id).intensity, 0.9);
  assert.equal(start.effects.length, others, 'the original rack is not changed');
});

test('several atmosphere layers can be on at once, and the service lists them', () => {
  let rack = a.applyConfigToRack(base(), config(f1)); rack = a.applyConfigToRack(rack, config(f2));
  assert.equal(a.atmosphereKeys(rack).length, 2);
});

test('an easing change rises smoothly to the saved strength and ends exactly on it', () => {
  const racks = a.transitionRacks(base(), config(f1, { intensity: 0.8 }), 8, false);
  assert.equal(racks.length, 8);
  const values = racks.map((x) => x.effects.find((e) => e.id === f1.id).intensity);
  for (let i = 1; i < values.length; i += 1) assert.ok(values[i] >= values[i - 1] - 1e-9, 'never falls on the way up');
  assert.ok(Math.abs(values.at(-1) - 0.8) < 1e-9);
  assert.ok(values[0] < values.at(-1), 'it does not jump at the first step');
});

test('an exclusive change fades the other atmosphere filters out and removes them on the last step only', () => {
  const start = a.applyConfigToRack(base(), config(f2, { intensity: 0.7 }));
  const racks = a.transitionRacks(start, config(f1, { intensity: 0.6 }), 6, true);
  const out = racks.map((x) => x.effects.find((e) => e.id === f2.id)?.intensity ?? null);
  for (let i = 0; i < out.length - 1; i += 1) assert.ok(out[i] !== null && out[i] < 0.7 + 1e-9 && (i === 0 || out[i] <= out[i - 1] + 1e-9));
  assert.equal(out.at(-1), null, 'gone at the end');
  assert.ok(racks.at(-1).effects.some((e) => e.id === f1.id));
});

test('a change that is not exclusive leaves the other atmosphere layers where they were', () => {
  const start = a.applyConfigToRack(base(), config(f2, { intensity: 0.7 }));
  const racks = a.transitionRacks(start, config(f1), 4, false);
  assert.equal(racks.at(-1).effects.find((e) => e.id === f2.id).intensity, 0.7);
});

console.log(`\natmosphere service: ${passed} passed`);
