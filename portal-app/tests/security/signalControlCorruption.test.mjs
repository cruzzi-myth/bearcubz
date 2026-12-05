// D.3 Signal Corruption: what is registered, how it is built, and the rules every shader must keep.
//   node tests/security/signalControlCorruption.test.mjs
import assert from 'node:assert/strict';
import { COLLECTION_EFFECTS, effectById, instanceLimit } from '../../src/features/signal-control/fx/registry.ts';
import { COLLECTION_SHADERS } from '../../src/features/signal-control/fx/shaders.ts';
import { CORRUPTION_SOURCES } from '../../src/features/signal-control/fx/collections/corruption.glsl.ts';
import { programsFor } from '../../src/features/signal-control/fx/pipeline.ts';
import * as rack from '../../src/features/signal-control/fx/rack.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const corruption = COLLECTION_EFFECTS.filter((e) => e.collection === 'corruption');
const IDS = ['cr-interference', 'cr-industrial', 'cr-chromatic', 'cr-fragment', 'cr-temporal', 'cr-possession', 'cr-datamosh', 'cr-tearing', 'cr-glitchfb', 'cr-overload'];

test('all ten Signal Corruption effects are registered, in the order the operator was given', () => {
  assert.deepEqual(corruption.map((e) => e.id), IDS);
  assert.ok(corruption.every((e) => e.name && e.hint.length > 40));
});

test('each has between three and six settings, defaults inside their ranges, and no duplicate names', () => {
  for (const d of corruption) {
    assert.ok(d.params.length >= 3 && d.params.length <= 6, `${d.id} has ${d.params.length}`);
    assert.equal(new Set(d.params.map((p) => p.id)).size, d.params.length, d.id);
    for (const p of d.params) if (p.type === 'float') assert.ok(p.default >= p.min && p.default <= p.max && p.min < p.max, `${d.id}.${p.id}`);
  }
});

test('memory: only what each effect needs, and the ring only for temporal distortion', () => {
  const mem = (id) => effectById(id).memory ?? [];
  assert.deepEqual(mem('cr-temporal'), ['ring']);
  assert.deepEqual(mem('cr-datamosh'), ['output', 'input', 'motion']);
  assert.deepEqual(mem('cr-possession'), ['input']);
  assert.deepEqual(mem('cr-tearing'), ['input']);
  assert.deepEqual(mem('cr-glitchfb'), ['output']);
  for (const id of ['cr-interference', 'cr-industrial', 'cr-chromatic', 'cr-fragment', 'cr-overload']) assert.deepEqual(mem(id), [], id);
});

test('the controlled overload shares the flash limiter and is held to one copy; the heavy ones can be paused under load', () => {
  assert.equal(effectById('cr-overload').brightens, true);
  assert.equal(instanceLimit(effectById('cr-overload')), 1);
  for (const id of ['cr-temporal', 'cr-datamosh', 'cr-glitchfb']) assert.equal(effectById(id).optional, true, id);
});

test('every effect has a compiled-shader source and needs no program beyond its own, the motion pair or the blur', () => {
  for (const id of IDS) {
    assert.ok(COLLECTION_SHADERS[id].includes(`// fx:${id}`), id);
    const extra = programsFor(id).filter((p) => p !== id);
    assert.ok(extra.every((p) => ['motion-luma', 'motion', 'blur'].includes(p)), `${id}: ${extra}`);
  }
  assert.deepEqual(programsFor('cr-datamosh'), ['cr-datamosh', 'motion-luma', 'motion']);
});

test('no shader uses a word GLSL reserves, and every loop has a fixed bound', () => {
  const reserved = /\b(half|input|output|active|fixed|long|short|filter|sample|common|partition|inline|public|static|extern|union|enum|class|template|this|goto|packed|volatile|superp|unsigned)\b/;
  for (const id of IDS) {
    const { top, body } = CORRUPTION_SOURCES[id];
    const code = `${top}\n${body}`.replace(/\/\/.*$/gm, '');
    assert.ok(!reserved.test(code), `${id} uses a reserved word: ${code.match(reserved)?.[0]}`);
    assert.ok(!/\bwhile\b|\bdo\s*\{|for\s*\(\s*;/.test(code), id);
    for (const m of code.matchAll(/for\s*\(\s*int\s+\w+\s*=\s*[-\d]+\s*;\s*\w+\s*(<=|<)\s*(\d+)\s*;/g)) assert.ok(Number(m[2]) <= 12, `${id}: a loop to ${m[2]}`);
    assert.equal((code.match(/\{/g) ?? []).length, (code.match(/\}/g) ?? []).length, `${id}: unbalanced braces`);
    assert.ok(/return\s/.test(body), id);
  }
});

test('only temporal distortion reads the ring, and only the datamosh reads the movement estimate', () => {
  for (const id of IDS) {
    const { top, body } = CORRUPTION_SOURCES[id];
    const code = `${top}${body}`;
    assert.equal(/ringFrame/.test(code), id === 'cr-temporal', id);
    assert.equal(/uMotion/.test(code), id === 'cr-datamosh', id);
  }
});

test('nothing in the collection can lift the picture above its own brightness by a gain, bloom or additive flash', () => {
  for (const id of IDS) {
    const { body } = CORRUPTION_SOURCES[id];
    assert.ok(!/pow\(\s*2\.0\s*,/.test(body), `${id}: exposure gain`);
    assert.ok(!/\*=\s*(1\.[1-9]|[2-9])/.test(body), `${id}: a brightening multiply`);
  }
});

test('a chain with a Corruption effect saves, reloads and is protected from an earlier build', async () => {
  let r = rack.defaultRack();
  for (const id of IDS.slice(0, 5)) r = rack.addEffect(r, id).rack;
  const again = rack.normalizeRack(JSON.parse(JSON.stringify(r))).rack;
  assert.equal(JSON.stringify(again), JSON.stringify(r));
  const legacy = await import('../../src/features/signal-control/fx/legacy.ts');
  assert.equal(legacy.hasExtras(r), true);
  assert.equal(legacy.legacyView(r).effects.length, 21);
});

console.log(`\n${passed} passed`);
