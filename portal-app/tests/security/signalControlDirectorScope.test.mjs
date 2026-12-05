// The Director's wider choices (Stage I): variations, backgrounds, foregrounds, overlays, atmospheres, native and external effects, looks and
// transitions; only assets that are eligible; a minimum scene duration; visual families so unrelated directions are never combined just because
// they are available; locks, exclusions, repetition prevention and a different order of consideration for each part of a track.
//   node tests/security/signalControlDirectorScope.test.mjs
import assert from 'node:assert/strict';
import * as d from '../../src/features/signal-control/lib/director.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const prefs = (over = {}, allowed = {}) => d.normalizePreferences({ minSecondsBetween: 4, minSceneSeconds: 0, minConfidence: 0.3, ...over, allowed });
const go = (s, p, section, t, ctx, order) => d.suggest(s, section, 0.9, true, ['x'], p, t, order, ctx);

test('every kind the Director can choose is accepted from the operator’s lists, and nothing is on by default', () => {
  const n = d.normalizePreferences(null);
  for (const k of d.ACTION_KINDS) assert.deepEqual(n.allowed.drop[k], [], k);
  assert.deepEqual(d.ACTION_KINDS, ['look', 'cinematic', 'variation', 'background', 'foreground', 'overlay', 'atmosphere', 'effects', 'external', 'transition']);
  assert.equal(go(d.newDirector(), n, 'drop', 100_000), null, 'nothing allowed: nothing chosen');
});

test('each new kind can be chosen when allowed for that section, and carries its kind and id', () => {
  for (const [kind, id] of [['variation', '003/v2'], ['background', 'violet'], ['foreground', 'ring'], ['overlay', 'oc-aaaa-1'], ['external', 'ext-glow'], ['transition', 'slow']]) {
    const p = prefs({}, { breakdown: { [kind]: [id] } }); const sg = go(d.newDirector(), p, 'breakdown', 100_000);
    assert.deepEqual([sg?.kind, sg?.id], [kind, id], kind);
  }
});

test('the order of consideration follows the music: a drop looks to a scene or strong layer first, a breakdown to atmosphere and a slow fade', () => {
  const all = (id) => Object.fromEntries(d.ACTION_KINDS.map((k) => [k, [`${k}-${id}`]]));
  const p = prefs({}, { drop: all('a'), breakdown: all('a'), build: all('a'), steady: all('a') });
  assert.equal(go(d.newDirector(), p, 'drop', 100_000).kind, 'look'); assert.equal(go(d.newDirector(), p, 'breakdown', 100_000).kind, 'atmosphere');
  assert.equal(go(d.newDirector(), p, 'build', 100_000).kind, 'effects'); assert.equal(go(d.newDirector(), p, 'steady', 100_000).kind, 'look');
  assert.ok(['drop', 'build', 'breakdown', 'steady'].every((s) => d.kindOrderFor(s).length === d.ACTION_KINDS.length && new Set(d.kindOrderFor(s)).size === d.ACTION_KINDS.length), 'every order covers every kind exactly once');
});

test('only eligible assets are chosen: a missing or unplayable one is skipped for the next, and if none is eligible nothing is chosen', () => {
  const p = prefs({}, { drop: { overlay: ['oc-gone', 'oc-here'], cinematic: ['999'] } });
  const sg = go(d.newDirector(), p, 'drop', 100_000, { eligible: (k, id) => id !== 'oc-gone' && id !== '999' });
  assert.deepEqual([sg.kind, sg.id], ['overlay', 'oc-here']);
  assert.equal(go(d.newDirector(), p, 'drop', 100_000, { eligible: () => false }), null);
});

test('the minimum scene duration holds back scene changes (cinematic, variation, look) but not layers', () => {
  const p = prefs({ minSceneSeconds: 90 }, { drop: { look: ['big'], cinematic: ['003'], variation: ['003/a'], overlay: ['oc-a-1'], effects: ['Chain'] } });
  const s = d.newDirector(); d.noteAction(s, { kind: 'look', id: 'big' }, 100_000);
  const t = 100_000 + 30_000; // past the general gap for a drop, inside the scene gap
  const sg = go(s, p, 'drop', t); assert.ok(sg && !d.SCENE_KINDS.includes(sg.kind), `${sg?.kind}: a layer, not a scene`);
  assert.equal(go(s, prefs({ minSceneSeconds: 90 }, { drop: { look: ['big'], cinematic: ['003'], variation: ['003/a'] } }), 'drop', t), null, 'only scene kinds allowed, so nothing');
  assert.ok(go(s, prefs({ minSceneSeconds: 90 }, { drop: { cinematic: ['003'] } }), 'drop', 100_000 + 91_000), 'after the scene gap a scene may change');
});

test('families keep creative directions apart: an overlay from another family is not chosen over the scene on air', () => {
  const fam = { families: { Liquid: ['cinematic:001', 'overlay:oc-water-1', 'atmosphere:Haze'], Neon: ['cinematic:016', 'overlay:oc-grid-1', 'atmosphere:Rain'] } };
  const p = prefs(fam, { drop: { overlay: ['oc-grid-1', 'oc-water-1'] }, breakdown: { atmosphere: ['Rain', 'Haze'] } });
  const onLiquid = ['cinematic:001'];
  assert.equal(go(d.newDirector(), p, 'drop', 100_000, { onAir: onLiquid }).id, 'oc-water-1', 'on a Liquid scene only the Liquid overlay is eligible');
  assert.equal(go(d.newDirector(), p, 'breakdown', 100_000, { onAir: onLiquid }).id, 'Haze');
  assert.equal(go(d.newDirector(), p, 'drop', 100_000, { onAir: ['cinematic:016'] }).id, 'oc-grid-1', 'on a Neon scene the Neon one');
  assert.equal(go(d.newDirector(), prefs(fam, { drop: { overlay: ['oc-grid-1'] } }), 'drop', 100_000, { onAir: onLiquid }), null, 'when nothing belongs with the scene, it does nothing rather than mix');
});

test('neutral things (in no family) combine with anything; a scene in no family imposes no constraint; a new scene is not judged against the old one', () => {
  const fam = { families: { Liquid: ['cinematic:001', 'overlay:oc-water-1'] } };
  assert.ok(go(d.newDirector(), prefs(fam, { drop: { overlay: ['oc-plain'] } }), 'drop', 100_000, { onAir: ['cinematic:001'] }), 'neutral overlay on a Liquid scene');
  assert.ok(go(d.newDirector(), prefs(fam, { drop: { overlay: ['oc-water-1'] } }), 'drop', 100_000, { onAir: ['cinematic:777'] }), 'the scene on air is in no family');
  assert.ok(go(d.newDirector(), prefs({ families: { Neon: ['cinematic:016'], Liquid: ['cinematic:001'] } }, { drop: { cinematic: ['016'] } }), 'drop', 100_000, { onAir: ['cinematic:001'] }), 'switching scene is allowed');
  assert.equal(d.coherent({ A: ['overlay:x'], B: ['cinematic:2'] }, 'overlay', 'x', ['cinematic:2']), false);
});

test('after the Director picks a scene, the layers it adds later are judged against that scene (and its earlier layers are forgotten)', () => {
  const fam = { families: { Liquid: ['cinematic:001', 'overlay:oc-water-1'], Neon: ['cinematic:016', 'overlay:oc-grid-1'] } };
  const p = prefs(fam, { drop: { overlay: ['oc-grid-1', 'oc-water-1'] } });
  const s = d.newDirector(); d.noteAction(s, { kind: 'cinematic', id: '001' }, 0); d.noteAction(s, { kind: 'overlay', id: 'oc-water-1' }, 1000);
  assert.deepEqual(s.onAir, { cinematic: '001', overlay: 'oc-water-1' });
  const sg = go(s, p, 'drop', 120_000); assert.equal(sg.kind, 'overlay'); assert.equal(sg.id, 'oc-water-1', 'only the Liquid overlay fits the Liquid scene the Director chose');
  d.noteAction(s, { kind: 'cinematic', id: '016' }, 130_000); assert.deepEqual(s.onAir, { cinematic: '016' }, 'a new scene clears the old layers');
});

test('locks, exclusions and repetition still apply to the new kinds', () => {
  const allowed = { drop: { overlay: ['oc-a-1', 'oc-b-1'], external: ['ext-a', 'ext-b'] } };
  assert.equal(go(d.newDirector(), prefs({ locked: ['overlay', 'external'] }, allowed), 'drop', 100_000), null, 'locked kinds are never touched');
  assert.equal(go(d.newDirector(), prefs({ excluded: ['overlay:oc-a-1'] }, { drop: { overlay: ['oc-a-1', 'oc-b-1'] } }), 'drop', 100_000).id, 'oc-b-1', 'an excluded overlay is never chosen');
  assert.equal(go(d.newDirector(), prefs({ excluded: ['external:ext-a'] }, allowed), 'drop', 100_000).id, 'ext-b', 'an excluded external effect is never chosen');
  const p = prefs({ repeatWindow: 2 }, { drop: { overlay: ['oc-a-1', 'oc-b-1'] } }); const s = d.newDirector();
  const a = go(s, p, 'drop', 100_000); d.noteAction(s, a, 100_000); const b = go(s, p, 'drop', 110_000);
  assert.notEqual(a.id, b.id, 'not the same overlay twice in a row'); d.noteAction(s, b, 110_000);
  assert.equal(go(s, p, 'drop', 120_000).id, a.id, 'then it rotates');
});

test('hostile or oversized preferences are cleaned (families, ids, kinds)', () => {
  const n = d.normalizePreferences({ families: { '<b>x</b>': ['overlay:ok', 'nonsense', 'bogus:thing', 5, 'overlay:ok'], '': ['look:a'], ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, ['look:a']])) }, excluded: ['overlay:z', 'bad:z'], minSceneSeconds: 99999 });
  assert.ok(Object.keys(n.families).length <= 12); assert.deepEqual(n.families['bx/b'] ?? n.families['bx/b'.trim()] ?? Object.values(n.families)[0], ['overlay:ok']); assert.ok(!('' in n.families));
  assert.deepEqual(n.excluded, ['overlay:z']); assert.equal(n.minSceneSeconds, 900);
});

console.log(`\ndirector scope: ${passed} passed`);
