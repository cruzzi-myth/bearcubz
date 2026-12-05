// Going back to an earlier build must not lose Stage D chains (fx/legacy.ts).
//   node tests/security/signalControlRollback.test.mjs
import assert from 'node:assert/strict';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import * as legacy from '../../src/features/signal-control/fx/legacy.ts';
import { EFFECTS } from '../../src/features/signal-control/fx/registry.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const { keyOf } = rack;
const CORE = new Set(EFFECTS.map((e) => e.id));

/** What an earlier build does to a chain it reads and writes again: keeps the first copy of each core effect, only the old fields. */
function earlierBuildRewrites(r) {
  const seen = new Set();
  const effects = [];
  for (const e of r.effects) {
    if (!CORE.has(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    const { blend, trigger, uid, ...old } = e;
    effects.push(old);
  }
  return { schema: 1, effects };
}
const stageD = () => {
  let r = rack.defaultRack();
  r = rack.addEffect(r, 'lq-flow', { intensity: 0.7 }).rack;
  r = rack.duplicateEffect(r, 'ripple').rack;
  r = rack.patchEffect(r, 'bloom', { enabled: true, blend: 'screen', trigger: { mode: 'hold', attackMs: 300, releaseMs: 900, lengthMs: 500, everyBeats: 4 } });
  r = rack.addEffect(r, 'lq-chrome').rack;
  return rack.setMaster(r, 0.6);
};

test('a chain that uses nothing new has nothing to protect, and the earlier build reads it unchanged', () => {
  const plain = rack.defaultRack();
  assert.equal(legacy.hasExtras(plain), false);
  assert.ok(legacy.sameRack(legacy.legacyView(plain), plain));
  assert.equal(legacy.buildShadow({ fx: plain, saved: {}, profiles: {} }), null);
});

test('copies, collection effects, blend, activation and overall strength are each reported as something to protect', () => {
  const base = rack.defaultRack();
  assert.equal(legacy.hasExtras(rack.addEffect(base, 'lq-flow').rack), true);
  assert.equal(legacy.hasExtras(rack.duplicateEffect(base, 'ripple').rack), true);
  assert.equal(legacy.hasExtras(rack.patchEffect(base, 'bloom', { blend: 'add' })), true);
  assert.equal(legacy.hasExtras(rack.patchEffect(base, 'bloom', { trigger: { mode: 'timed', attackMs: 0, releaseMs: 0, lengthMs: 800, everyBeats: 4 } })), true);
  assert.equal(legacy.hasExtras(rack.setMaster(base, 0.5)), true);
});

test('the view an earlier build keeps matches an independent reading of its rules', () => {
  const r = stageD();
  assert.ok(legacy.sameRack(legacy.legacyView(r), earlierBuildRewrites(r)));
  assert.equal(legacy.legacyView(r).effects.length, EFFECTS.length);
});

test('the earlier build changed nothing it can see: the complete chain comes back exactly', () => {
  const r = stageD();
  const out = legacy.reconcile(r, earlierBuildRewrites(r));
  assert.equal(out.outcome, 'restored');
  assert.ok(legacy.sameRack(out.rack, r));
});

test('nothing to do when the stored chain is already complete', () => {
  const r = stageD();
  const out = legacy.reconcile(r, JSON.parse(JSON.stringify(r)));
  assert.equal(out.outcome, 'same');
  assert.ok(legacy.sameRack(out.rack, r));
});

test('a missing stored chain is brought back from the complete copy', () => {
  const r = stageD();
  const out = legacy.reconcile(r, null);
  assert.equal(out.outcome, 'restored');
  assert.ok(legacy.sameRack(out.rack, r));
});

test('changes made in the earlier build are kept, and what it could not hold is put back', () => {
  const r = stageD();
  const edited = earlierBuildRewrites(r);
  const ripple = edited.effects.find((e) => e.id === 'ripple');
  ripple.intensity = 0.31;
  edited.effects.find((e) => e.id === 'vignette').enabled = true;
  const out = legacy.reconcile(r, edited);
  assert.equal(out.outcome, 'merged');
  const by = (k) => out.rack.effects.find((e) => keyOf(e) === k);
  assert.equal(by('ripple').intensity, 0.31, 'the earlier build’s change is kept');
  assert.equal(by('vignette').enabled, true);
  for (const k of ['ripple~2', 'lq-flow', 'lq-chrome']) assert.ok(by(k), `${k} is back`);
  assert.equal(by('bloom').blend, 'screen');
  assert.equal(by('bloom').trigger.mode, 'hold');
  assert.equal(out.rack.master, 0.6);
});

test('a put-back effect returns to the place it held, after the effect that preceded it', () => {
  const r = stageD();
  const order = r.effects.map(keyOf);
  const edited = earlierBuildRewrites(r);
  edited.effects.find((e) => e.id === 'vignette').intensity = 0.2;
  const out = legacy.reconcile(r, edited);
  const after = out.rack.effects.map(keyOf);
  for (const k of ['ripple~2', 'lq-flow', 'lq-chrome']) assert.equal(after[after.indexOf(k) - 1], order[order.indexOf(k) - 1], `${k} follows the same effect`);
});

test('a reordering made in the earlier build is kept', () => {
  const r = stageD();
  const edited = earlierBuildRewrites(r);
  edited.effects.reverse();
  const out = legacy.reconcile(r, edited);
  assert.equal(out.outcome, 'merged');
  const core = out.rack.effects.filter((e) => !e.uid && CORE.has(e.id)).map(keyOf);
  assert.deepEqual(core, edited.effects.map((e) => e.id));
});

test('going back and forth repeatedly never loses anything', () => {
  let current = stageD();
  const complete = current;
  for (let i = 0; i < 4; i += 1) {
    const stored = earlierBuildRewrites(current);
    current = legacy.reconcile(complete, stored).rack;
  }
  assert.ok(legacy.sameRack(current, complete));
});

test('garbage in the stored chain or the copy cannot break reading', () => {
  assert.doesNotThrow(() => legacy.reconcile({ nonsense: true }, 'text'));
  assert.doesNotThrow(() => legacy.reconcile(null, null));
  assert.equal(legacy.parseShadow(null), null);
  assert.equal(legacy.parseShadow({ v: 99, fx: {} }), null);
  assert.equal(legacy.parseShadow('x'), null);
  assert.deepEqual(legacy.parseShadow({ v: 1, saved: [] }), { v: 1 });
});

test('the complete copies cover the live chain, each saved chain and each preset’s own chain, and only those that need it', () => {
  const r = stageD();
  const shadow = legacy.buildShadow({ fx: r, saved: { 'Night set': r, 'Plain': rack.defaultRack() }, profiles: { '001': r, '002': rack.defaultRack(), '003': undefined } });
  assert.ok(shadow.fx);
  assert.deepEqual(Object.keys(shadow.saved), ['Night set']);
  assert.deepEqual(Object.keys(shadow.profiles), ['001']);
  assert.equal(shadow.v, 1);
  assert.ok(legacy.sameRack(legacy.parseShadow(JSON.parse(JSON.stringify(shadow))).fx, r));
});

test('a copy is dropped once the chain no longer holds anything new', () => {
  const plain = rack.defaultRack();
  assert.equal(legacy.buildShadow({ fx: plain, saved: { a: plain }, profiles: { '001': plain } }), null);
});

console.log(`\n${passed} passed`);
