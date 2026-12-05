// Complete visual configurations and performance banks: capture, validation, recall planning, safety, files.
//   node tests/security/signalControlVisualConfig.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import * as g from '../../src/features/signal-control/lib/graphics.ts';
import * as v from '../../src/features/signal-control/lib/visualConfig.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const FP = (n) => String(n).padStart(64, 'b');

let chain = rack.disableAll(rack.defaultRack());
chain = rack.addEffect(chain, 'lq-flow').rack;
chain = rack.addEffect(chain, 'at-prism').rack;
chain = rack.addEffect(chain, 'at-thermal').rack;
const img = (id, over = {}) => g.normalizeOverlay(g.newOverlay('image', id, { assetId: 'gfx-aaaa0001', name: 'Ring', ...over }));
const overlays = [img('ov-aaaa0001', { role: 'atmosphere', layer: 'L3' }), img('ov-aaaa0002', { assetId: 'gfx-aaaa0002', name: 'Logo', role: 'branding', layer: 'L5' }), g.normalizeOverlay(g.newOverlay('atmosphere', 'ov-aaaa0003', { name: 'Haze' }))];
const input = () => ({
  presetId: '017', fingerprint: FP(1), fx: chain, overlays, artwork: { 'gfx-aaaa0001': { fingerprint: FP(2), name: 'Ring' }, 'gfx-aaaa0002': { fingerprint: FP(3), name: 'Logo' } },
  layers: [{ id: 'L1', visible: true, opacity: 1, blend: 'normal' }, { id: 'L4', visible: true, opacity: 0.7, blend: 'add' }], rate: 1.25, loop: true, loopOverlapSec: 2,
  transitionType: 'crossfade', transitionSec: 3, intensity: 0.8, reactive: { sensitivity: 1.5, smoothing: 0.4, intensity: 0.7 }, bpm: 128, beatSync: true,
});
const NOW = '2026-12-01T12:00:00Z';

test('a full configuration holds the whole visual environment', () => {
  const c = v.capture(input(), 'full', 'Dark Signal', 'vc-test0001', NOW);
  assert.equal(c.cinematic.presetId, '017'); assert.equal(c.cinematic.fingerprint, FP(1));
  assert.equal(c.fx.effects.length, chain.effects.length);
  assert.equal(c.overlays.length, 3);
  assert.deepEqual(Object.keys(c.artwork).sort(), ['gfx-aaaa0001', 'gfx-aaaa0002']);
  assert.equal(c.layers.length, 2); assert.equal(c.playback.rate, 1.25); assert.equal(c.transition.durationSec, 3);
  assert.equal(c.intensity, 0.8); assert.equal(c.reactive.sensitivity, 1.5); assert.deepEqual(c.tempo, { bpm: 128, beatSync: true });
});

test('NOTHING that protects the show is captured: no flash safety, strobe arming, bypass, blackout or budget', () => {
  const text = JSON.stringify(v.capture(input(), 'full', 'x', 'vc-test0001', NOW)).toLowerCase();
  for (const word of ['flashsafety', 'strobearmed', 'bypass', 'blackout', 'budget', 'targetfps']) assert.ok(!text.includes(word), word);
  const plan = v.planRecall(v.capture(input(), 'full', 'x', 'vc-test0001', NOW), { fx: chain, overlays }, () => undefined, () => '017');
  const kinds = plan.steps.map((s) => s.kind);
  for (const kind of kinds) assert.ok(['cinematic', 'fx', 'overlays', 'layers', 'playback', 'intensity', 'reactive', 'tempo'].includes(kind), kind);
});

test('an atmosphere configuration holds only the atmosphere filters and atmosphere overlays', () => {
  const c = v.capture(input(), 'atmosphere', 'Slow fog', 'vc-test0002', NOW);
  assert.equal(c.scope, 'atmosphere');
  assert.deepEqual(c.fx.effects.map((e) => e.id).sort(), ['at-prism', 'at-thermal']);
  assert.deepEqual(c.overlays.map((o) => o.id).sort(), ['ov-aaaa0001', 'ov-aaaa0003']);
  assert.deepEqual(Object.keys(c.artwork), ['gfx-aaaa0001'], 'only the artwork those overlays use');
  assert.equal(c.cinematic, null); assert.equal(c.layers, null); assert.equal(c.playback, null); assert.equal(c.intensity, null);
});

test('recalling an atmosphere replaces the current atmosphere and leaves the rest of the chain and the other overlays alone', () => {
  const saved = v.capture(input(), 'atmosphere', 'Slow fog', 'vc-test0002', NOW);
  let current = rack.addEffect(rack.disableAll(rack.defaultRack()), 'lq-feedback').rack;
  current = rack.addEffect(current, 'at-acid').rack;
  const plan = v.planRecall(saved, { fx: current, overlays: [img('ov-bbbb0001', { name: 'Mine', assetId: 'gfx-aaaa0009' }), img('ov-bbbb0002', { role: 'atmosphere' })] }, (fp) => (fp === FP(2) ? 'gfx-local0001' : undefined), () => null);
  const fx = plan.steps.find((s) => s.kind === 'fx').rack.effects.map((e) => e.id);
  assert.ok(fx.includes('lq-feedback') && fx.includes('at-prism') && fx.includes('at-thermal') && !fx.includes('at-acid'));
  const items = plan.steps.find((s) => s.kind === 'overlays').items;
  assert.ok(items.some((o) => o.id === 'ov-bbbb0001'), 'an overlay that is not an atmosphere stays');
  assert.ok(!items.some((o) => o.id === 'ov-bbbb0002'), 'the previous atmosphere texture is replaced');
  assert.ok(items.some((o) => o.assetId === 'gfx-local0001'), 'the new texture points at this computer’s copy of the file');
  assert.equal(plan.steps.some((s) => ['cinematic', 'layers', 'playback', 'tempo'].includes(s.kind)), false);
});

test('on another computer the artwork is found by its file fingerprint, and what is missing is named, not guessed', () => {
  const c = v.capture(input(), 'full', 'Dark Signal', 'vc-test0001', NOW);
  const plan = v.planRecall(c, { fx: chain, overlays: [] }, (fp) => (fp === FP(2) ? 'gfx-otherpc01' : undefined), () => null);
  const items = plan.steps.find((s) => s.kind === 'overlays').items;
  assert.ok(items.some((o) => o.assetId === 'gfx-otherpc01'));
  assert.deepEqual(plan.missing, ['Logo']);
  assert.equal(plan.cinematicMissing, true, 'the cinematic is reported missing rather than replaced by another');
  assert.equal(plan.steps.some((s) => s.kind === 'cinematic'), false);
});

test('a configuration from outside is repaired, and one from a newer version is refused', () => {
  const c = v.capture(input(), 'full', 'x', 'vc-test0001', NOW);
  const messy = v.normalizeConfig({ ...c, intensity: 7, playback: { rate: 99, loop: 'yes', loopOverlapSec: -4 }, layers: [{ id: 'L9' }, { id: 'L2', opacity: 4, blend: 'evil' }], transition: { type: 'explode', durationSec: 500 }, name: '  ', artwork: { bad: { fingerprint: 'x' } } });
  assert.equal(messy.intensity, 1); assert.equal(messy.playback.rate, 2); assert.equal(messy.playback.loopOverlapSec, 0);
  assert.deepEqual(messy.layers, [{ id: 'L2', visible: true, opacity: 1, blend: 'normal' }]);
  assert.deepEqual(messy.transition, { type: 'crossfade', durationSec: 20 });
  assert.equal(messy.name, 'Untitled'); assert.deepEqual(messy.artwork, {});
  assert.equal(v.normalizeConfig({ ...c, schema: 99 }), null);
  assert.equal(v.normalizeConfig({ ...c, id: 'bad' }), null);
  assert.equal(v.normalizeConfig(null), null);
});

test('banks: sixteen numbered slots, assign, move, prune, and the keys that fire them', () => {
  let b = v.newBank('pb-test0001', 'Liquid Hour', NOW);
  assert.equal(b.slots.length, 16);
  b = v.assignSlot(b, 0, 'vc-test0001', NOW); b = v.assignSlot(b, 3, 'vc-test0002', NOW);
  assert.deepEqual([b.slots[0], b.slots[3]], ['vc-test0001', 'vc-test0002']);
  b = v.moveSlot(b, 0, 5, NOW);
  assert.deepEqual([b.slots[0], b.slots[5]], [null, 'vc-test0001']);
  assert.equal(v.assignSlot(b, 99, 'vc-x', NOW), b);
  assert.deepEqual(v.pruneBank(b, (id) => id === 'vc-test0002').slots.filter(Boolean), ['vc-test0002']);
  assert.deepEqual([v.slotKey(0), v.slotKey(8), v.slotKey(9), v.slotKey(10)], ['Alt+1', 'Alt+9', 'Alt+0', null]);
  assert.deepEqual([v.slotForKey('Digit1'), v.slotForKey('Digit0'), v.slotForKey('KeyA')], [0, 9, null]);
  assert.equal(v.normalizeBank({ id: 'pb-test0001', slots: ['vc-test0001', 'junk', 5], labels: ['a'.repeat(99)] }).slots[1], null);
  assert.equal(v.EXAMPLE_BANKS.length, 8);
});

test('a file round-trips; a wrong or hostile one is refused with a plain message', () => {
  const c = v.capture(input(), 'full', 'Dark Signal', 'vc-test0001', NOW);
  const b = v.assignSlot(v.newBank('pb-test0001', 'Bank', NOW), 2, c.id, NOW);
  const parsed = v.parseFile(v.serialize([c], [b]));
  assert.equal(parsed.ok, true); assert.equal(parsed.configs.length, 1); assert.equal(parsed.banks[0].slots[2], c.id);
  assert.equal(v.parseFile('nope').ok, false);
  assert.equal(v.parseFile(JSON.stringify({ kind: 'other' })).ok, false);
  assert.equal(v.parseFile(JSON.stringify({ kind: v.VC_KIND, schema: 9 })).ok, false);
  assert.equal(v.parseFile('x'.repeat(v.MAX_FILE_BYTES + 1)).ok, false);
  assert.equal(v.parseFile(JSON.stringify({ kind: v.VC_KIND, schema: 1, configs: [{ id: 'junk' }, c], banks: [{}] })).skipped, 2);
});

test('names stay unique', () => {
  assert.equal(v.uniqueName('Dark Signal', ['dark signal']), 'Dark Signal 2');
  assert.ok(v.CONFIG_ID.test(v.newConfigId()) && v.BANK_ID.test(v.newBankId()));
});

console.log(`signal control visual configurations: ${passed} passed`);
