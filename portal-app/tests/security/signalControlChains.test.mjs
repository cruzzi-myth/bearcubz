// Named chains: unique names, bundles of saved chains, and what a hostile or broken file cannot do.
//   node tests/security/signalControlChains.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const stageD = () => rack.setMaster(rack.addEffect(rack.duplicateEffect(rack.defaultRack(), 'ripple').rack, 'lq-flow').rack, 0.5);

test('a free name is kept, a taken one gets the next number, and the length limit holds', () => {
  assert.equal(rack.uniqueName('Night', []), 'Night');
  assert.equal(rack.uniqueName('Night', ['Night']), 'Night 2');
  assert.equal(rack.uniqueName('Night', ['Night', 'Night 2', 'Night 3']), 'Night 4');
  assert.equal(rack.uniqueName('   ', []), 'Chain');
  const long = 'x'.repeat(80);
  const made = rack.uniqueName(long, ['x'.repeat(60)]);
  assert.ok(made.length <= 60 && made.endsWith(' 2'));
});

test('a bundle round-trips every chain, including copies, Liquid effects and overall strength', () => {
  const chains = { 'Slow tide': stageD(), Plain: rack.defaultRack() };
  const parsed = rack.parseBundleFile(rack.serializeBundle(chains));
  assert.equal(parsed.ok, true);
  assert.deepEqual(Object.keys(parsed.chains), ['Slow tide', 'Plain']);
  assert.equal(JSON.stringify(parsed.chains['Slow tide']), JSON.stringify(chains['Slow tide']));
  assert.equal(JSON.stringify(parsed.chains.Plain), JSON.stringify(chains.Plain));
  assert.equal(parsed.chains['Slow tide'].master, 0.5);
});

test('a single-chain file is not a bundle, and a bundle is not a single chain', () => {
  const single = rack.serializeRack(rack.defaultRack(), 'One');
  assert.equal(rack.parseBundleFile(single).ok, false);
  assert.equal(rack.parseRackFile(rack.serializeBundle({ A: rack.defaultRack() })).ok, false);
});

test('broken, oversized and hostile bundles are refused or reduced to nothing harmful', () => {
  assert.equal(rack.parseBundleFile('not json').ok, false);
  assert.equal(rack.parseBundleFile(JSON.stringify({ kind: rack.BUNDLE_FILE_KIND, schema: 2, chains: {} })).ok, false);
  assert.equal(rack.parseBundleFile(JSON.stringify({ kind: rack.BUNDLE_FILE_KIND, schema: 1, chains: [] })).ok, false);
  assert.equal(rack.parseBundleFile('x'.repeat(rack.MAX_BUNDLE_FILE_BYTES + 1)).ok, false);
  const text = `{"kind":"${rack.BUNDLE_FILE_KIND}","schema":1,"chains":{"__proto__":{"effects":[]},"ok":{"effects":[{"id":"nonsense"},{"id":"ripple","enabled":true,"intensity":"loud"}]},"":{"effects":[]}}}`;
  const out = rack.parseBundleFile(text);
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.chains), ['ok']);
  assert.equal(Object.getPrototypeOf(out.chains), Object.prototype, 'nothing reached the prototype');
  assert.equal(out.chains.ok.effects.length, 21, 'a chain is rebuilt whole, with every core effect once');
  assert.ok(out.warnings.some((w) => /unknown effect/.test(w)));
});

test('at most 200 chains are read from one file, each name at most 60 characters', () => {
  const chains = {};
  for (let i = 0; i < 300; i += 1) chains[`${'n'.repeat(70)}${i}`] = { effects: [] };
  const out = rack.parseBundleFile(JSON.stringify({ kind: rack.BUNDLE_FILE_KIND, schema: 1, chains }));
  assert.equal(out.ok, true);
  assert.ok(Object.keys(out.chains).length <= 200);
  assert.ok(Object.keys(out.chains).every((n) => n.length <= 60));
});

console.log(`\n${passed} passed`);
