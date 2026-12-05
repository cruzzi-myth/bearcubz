// Atmosphere Studio logic: browsing, safe randomization, configuration files that cannot carry anything but numbers.
//   node tests/security/signalControlAtmosphere.test.mjs
import assert from 'node:assert/strict';
import * as atmos from '../../src/features/signal-control/fx/atmosphere.ts';
import { ALL_EFFECTS, effectById } from '../../src/features/signal-control/fx/registry.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const NAMES = ['Liquid Reality', 'Chrome Universe', 'Acid Trip', 'Underwater Reality', 'System Overloaded', 'Digital Possession', 'Neo Tokyo (filter)', 'Dark Fantasy', 'Thermal Vision', 'Prism Lens', 'Black Hole', 'Mythraxian Frequency'];

test('the twelve approved filters exist, in their own collection, and nothing else is in it', () => {
  assert.deepEqual(atmos.ATMOSPHERE_FILTERS.map((d) => d.name), NAMES);
  assert.ok(atmos.ATMOSPHERE_FILTERS.every((d) => d.collection === 'atmosphere'));
  assert.equal(ALL_EFFECTS.length, 21 + 10 + 10 + 12);
  assert.equal(new Set(ALL_EFFECTS.map((e) => e.id)).size, ALL_EFFECTS.length, 'ids are unique');
});

test('every filter has a category, intensity and at most the controls the design allows', () => {
  for (const d of atmos.ATMOSPHERE_FILTERS) {
    assert.ok(atmos.categoryOf(d.id), `${d.id} has a category`);
    assert.ok(d.params.length >= 4 && d.params.length <= 9, `${d.id}: ${d.params.length} controls`);
    assert.ok(d.hint.length > 40);
  }
});

test('the Mythraxian filter carries no lettering, symbol, house, face or emblem control and says so', () => {
  const d = effectById('at-mythraxian');
  assert.ok(/no symbols, lettering or faces/i.test(d.hint));
  for (const bad of ['text', 'glyph', 'symbol', 'letter', 'face', 'eye', 'emblem', 'crest', 'house', 'language']) assert.ok(!d.params.some((p) => p.id.toLowerCase().includes(bad)), bad);
});

test('search, category and favourites combine', () => {
  const none = new Set();
  const q = (over) => atmos.visibleFilters({ text: '', category: 'all', favoritesOnly: false, favorites: none, ...over }).map((d) => d.name);
  assert.equal(q({}).length, 12);
  assert.deepEqual(q({ text: 'rain' }), ['Neo Tokyo (filter)']);
  assert.deepEqual(q({ category: 'Experimental optical' }).sort(), ['Prism Lens', 'Thermal Vision']);
  assert.deepEqual(q({ favoritesOnly: true }), []);
  assert.deepEqual(q({ favoritesOnly: true, favorites: new Set(['at-acid', 'at-prism']), text: 'prism' }), ['Prism Lens']);
  assert.ok(atmos.usedCategories().every((c) => atmos.ATMOSPHERE_FILTERS.some((d) => atmos.categoryOf(d.id) === c)), 'a category with no filter is hidden');
});

test('randomizing stays in the middle of every range, uses only the filter’s own controls, and is repeatable with a fixed source', () => {
  for (const d of atmos.ATMOSPHERE_FILTERS) {
    for (const r of [() => 0, () => 0.5, () => 0.999999]) {
      const made = atmos.randomParams(d.id, r);
      assert.deepEqual(Object.keys(made).sort(), d.params.map((p) => p.id).sort());
      for (const p of d.params) if (p.type === 'float') {
        const share = (made[p.id] - p.min) / (p.max - p.min);
        // Whole-number controls with few steps (1 to 4 layers) round to a step, so they may sit on the nearest step to the middle range.
        const lo = p.step >= 1 ? 0 : 0.1; const hi = p.step >= 1 ? 1 : 0.9;
        assert.ok(share >= lo && share <= hi, `${d.id}.${p.id} at ${share}`);
        if (p.step >= 1 && p.max - p.min >= 8) assert.ok(share >= 0.1 && share <= 0.9, `${d.id}.${p.id} wide whole-number range at ${share}`);
      }
    }
  }
  assert.deepEqual(atmos.randomParams('at-acid', () => 0.3), atmos.randomParams('at-acid', () => 0.3));
  assert.equal(atmos.randomParams('ripple'), null, 'not an Atmosphere filter');
});

test('a configuration from outside is forced into range and cannot name another effect, extra settings or code', () => {
  const hostile = { id: 'at-prism', intensity: 9, mix: -4, speed: 'fast', params: { bend: 999, facets: 2.6, __proto__: { x: 1 }, evil: '<script>', size: 'x' } };
  const c = atmos.sanitizeConfig(hostile);
  const d = effectById('at-prism');
  assert.equal(c.intensity, 1); assert.equal(c.mix, 0); assert.equal(c.speed, 1);
  assert.deepEqual(Object.keys(c.params).sort(), d.params.map((p) => p.id).sort());
  assert.equal(c.params.bend, 1); assert.equal(c.params.facets, 3);
  assert.equal(c.params.size, d.params.find((p) => p.id === 'size').default);
  assert.equal(atmos.sanitizeConfig({ id: 'ripple' }), null, 'a core effect is not an Atmosphere filter');
  assert.equal(atmos.sanitizeConfig({ id: 'nope' }), null);
  assert.equal(atmos.sanitizeConfig('text'), null);
});

test('colours and choices are validated', () => {
  const t = atmos.sanitizeConfig({ id: 'at-thermal', params: { ramp: 'plasma' } });
  assert.equal(t.params.ramp, 'iron');
  assert.equal(atmos.sanitizeConfig({ id: 'at-thermal', params: { ramp: 'arctic' } }).params.ramp, 'arctic');
  const m = atmos.sanitizeConfig({ id: 'at-neotokyo', params: { neonA: 'red; background:url(x)', neonB: '#ABCDEF' } });
  assert.equal(m.params.neonA, effectById('at-neotokyo').params.find((p) => p.id === 'neonA').default);
  assert.equal(m.params.neonB, '#abcdef');
});

test('a configuration file round-trips, and a wrong or oversized file is refused with a plain message', () => {
  const start = atmos.startingConfig('at-liquid');
  const parsed = atmos.parseConfigFile(atmos.serializeConfig('Slow glass', start));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.name, 'Slow glass');
  assert.deepEqual(parsed.config, start);
  assert.equal(atmos.parseConfigFile('not json').ok, false);
  assert.equal(atmos.parseConfigFile(JSON.stringify({ kind: 'something.else' })).ok, false);
  assert.equal(atmos.parseConfigFile(JSON.stringify({ kind: atmos.CONFIG_KIND, config: { id: 'ripple' } })).ok, false);
  assert.equal(atmos.parseConfigFile('x'.repeat(atmos.MAX_CONFIG_FILE_BYTES + 1)).ok, false);
  assert.ok(atmos.parseConfigFile(JSON.stringify({ kind: atmos.CONFIG_KIND, name: 'n'.repeat(200), config: start })).name.length <= atmos.MAX_CONFIG_NAME);
});

console.log(`signal control atmosphere: ${passed} passed`);
