// Stage D foundation: the registry, chains with several instances, blend modes, activation, and the resolver.
//   node tests/security/signalControlStageD.test.mjs
import assert from 'node:assert/strict';
import * as registry from '../../src/features/signal-control/fx/registry.ts';
import * as rack from '../../src/features/signal-control/fx/rack.ts';
import { newResolveMemory, resolveFrame, holdSafely, STALE_FRAME_MS } from '../../src/features/signal-control/fx/resolve.ts';
import { BLEND_MODES, blendChannel, blendIndex } from '../../src/features/signal-control/lib/blend.ts';
import { DEFAULT_TRIGGER, MIN_BEAT_GAP_MS, normalizeTrigger, safeBeatStep, stepGain, wantsOn } from '../../src/features/signal-control/lib/envelope.ts';
import { COLLECTION_SHADERS, SURFACE_SHADERS, EFFECT_SHADERS, MOTION_SHADER } from '../../src/features/signal-control/fx/shaders.ts';
import { programsFor } from '../../src/features/signal-control/fx/pipeline.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const { ALL_EFFECTS, COLLECTION_EFFECTS, EFFECTS, effectById, describeEffect, instanceLimit } = registry;
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;

// ---------------------------------------------------------------- registry
test('identifiers are unique, and the 21 core effects are unchanged in number', () => {
  assert.equal(new Set(ALL_EFFECTS.map((e) => e.id)).size, ALL_EFFECTS.length);
  assert.equal(EFFECTS.length, 21);
  assert.ok(EFFECTS.every((e) => e.collection === 'core'));
});
test('Liquid Dynamics registers its ten effects', () => {
  const liquid = COLLECTION_EFFECTS.filter((e) => e.collection === 'liquid').map((e) => e.id);
  assert.deepEqual(liquid, ['lq-refraction', 'lq-flow', 'lq-tension', 'lq-chrome', 'lq-turbulence', 'lq-underwater', 'lq-morph', 'lq-viscous', 'lq-feedback', 'lq-audiofluid']);
});
test('every effect has a complete standard record', () => {
  for (const d of ALL_EFFECTS) {
    const r = describeEffect(d);
    for (const key of ['id', 'name', 'description', 'collection', 'collectionLabel', 'category', 'shader', 'preview', 'performance']) assert.ok(r[key], `${d.id}.${key}`);
    assert.ok(['light', 'medium', 'heavy'].includes(r.performance));
    assert.ok(r.version >= 1 && r.safety.maxInstances >= 1 && Array.isArray(r.requires) && Array.isArray(r.params));
    for (const p of r.params) {
      if (p.type === 'float') assert.ok(p.min < p.max && p.default >= p.min && p.default <= p.max, `${d.id}.${p.id}`);
      if (p.type === 'choice') assert.ok(p.options.includes(p.default));
      if (p.type === 'color') assert.match(p.default, /^#[0-9a-f]{6}$/i);
    }
  }
});
test('effects that brighten or need arming are held to one instance', () => {
  for (const d of ALL_EFFECTS) assert.equal(instanceLimit(d) === 1, Boolean(d.brightens || d.needsArm), d.id);
});
test('every collection effect has a shader, a simulation where it asks for one, and only declared parameters', () => {
  for (const d of COLLECTION_EFFECTS) {
    const code = COLLECTION_SHADERS[d.id];
    assert.ok(code, d.id);
    assert.equal(Boolean(SURFACE_SHADERS[`${d.id}:sim`]), Boolean(d.memory?.includes('surface')), d.id);
    const declared = [...(code + (SURFACE_SHADERS[`${d.id}:sim`] ?? '')).matchAll(/uniform\s+\w+\s+p_(\w+);/g)].map((m) => m[1]);
    assert.ok(declared.every((n) => d.params.some((p) => p.id === n)), `${d.id} declares ${declared}`);
    // Settings the renderer itself consumes (named here on purpose, so a forgotten shader use is still caught).
    const usedByRenderer = { 'cr-temporal': ['span'] }[d.id] ?? [];
    for (const p of d.params.filter((x) => !usedByRenderer.includes(x.id))) assert.ok(new RegExp(`p_${p.id}\\b`).test(code.replace(new RegExp(`uniform\\s+\\w+\\s+p_${p.id};`, 'g'), '') + (SURFACE_SHADERS[`${d.id}:sim`] ?? '')), `${d.id}.${p.id} is never used`);
  }
  assert.deepEqual(Object.keys(COLLECTION_SHADERS).filter((id) => !effectById(id)), []);
});
test('no collection, simulation or motion shader has an unbounded loop', () => {
  for (const code of [...Object.values(COLLECTION_SHADERS), ...Object.values(SURFACE_SHADERS), ...Object.values(EFFECT_SHADERS), MOTION_SHADER]) assert.ok(!/\bwhile\b|\bdo\s*\{|for\s*\(\s*;/.test(code));
});
test('prewarming names every program an effect needs', () => {
  assert.deepEqual(programsFor('bloom'), ['bright', 'blur', 'bloom']);
  assert.deepEqual(programsFor('lq-viscous'), ['lq-viscous', 'motion-luma', 'motion']);
  assert.deepEqual(programsFor('lq-audiofluid'), ['lq-audiofluid', 'lq-audiofluid:sim']);
  assert.deepEqual(programsFor('lq-chrome'), ['lq-chrome', 'motion-luma', 'blur']);
  assert.deepEqual(programsFor('hue'), ['hue']);
});

// ---------------------------------------------------------------- chains
const base = rack.defaultRack();
test('a chain saved before Stage D loads and saves byte for byte the same', () => {
  const stored = JSON.stringify(base);
  const again = rack.normalizeRack(JSON.parse(stored));
  assert.equal(JSON.stringify(again.rack), stored);
  assert.deepEqual(again.warnings, []);
  const file = rack.serializeRack(base, 'x');
  assert.ok(!/"uid"|"blend"|"trigger"|"master"/.test(file));
});
test('defaults add no new fields, even when set explicitly', () => {
  const same = rack.patchEffect(base, 'ripple', { blend: 'normal', trigger: { ...DEFAULT_TRIGGER } });
  assert.equal(JSON.stringify(same), JSON.stringify(base));
  assert.equal(rack.setMaster(base, 1).master, undefined);
});
test('duplicating gives an independent copy right after the original', () => {
  const set = rack.patchEffect(base, 'ripple', { enabled: true, intensity: 0.8 });
  const { rack: two, key } = rack.duplicateEffect(set, 'ripple');
  assert.equal(key, 'ripple~2');
  const i = two.effects.findIndex((e) => rack.keyOf(e) === 'ripple');
  assert.equal(rack.keyOf(two.effects[i + 1]), 'ripple~2');
  const changed = rack.patchEffect(two, 'ripple~2', { intensity: 0.2, params: { scale: 2 } });
  const a = changed.effects.find((e) => rack.keyOf(e) === 'ripple');
  const b = changed.effects.find((e) => rack.keyOf(e) === 'ripple~2');
  assert.ok(a.intensity === 0.8 && b.intensity === 0.2 && a.params.scale === 1 && b.params.scale === 2);
});
test('copies stop at the limit; brightening effects cannot be copied', () => {
  let r = base;
  for (let n = 0; n < 3; n += 1) r = rack.duplicateEffect(r, 'hue').rack;
  assert.equal(r.effects.filter((e) => e.id === 'hue').length, 4);
  assert.equal(rack.duplicateEffect(r, 'hue').key, null);
  for (const id of ['strobe', 'exposure', 'bloom', 'particles']) assert.equal(rack.duplicateEffect(base, id).key, null, id);
});
test('a file cannot smuggle in a second strobe, foreign copy names or unknown effects', () => {
  const hostile = { effects: [...base.effects, { id: 'strobe', uid: 'strobe~2', enabled: true }, { id: 'hue', uid: 'ripple~2' }, { id: 'hue', uid: 'hue~99' }, { id: 'hue', uid: '__proto__' }, { id: 'nope' }] };
  const { rack: r, warnings } = rack.normalizeRack(hostile);
  assert.equal(r.effects.filter((e) => e.id === 'strobe').length, 1);
  assert.equal(r.effects.filter((e) => e.id === 'hue').length, 1);
  assert.equal(r.effects.length, base.effects.length);
  assert.ok(warnings.length >= 1);
});
test('collection effects are added when wanted, and only those and copies can be removed', () => {
  assert.ok(!base.effects.some((e) => e.id.startsWith('lq-')));
  const added = rack.addEffect(base, 'lq-flow');
  assert.equal(added.key, 'lq-flow');
  assert.equal(added.rack.effects.at(-1).enabled, true);
  assert.equal(rack.removeEffect(added.rack, 'lq-flow').effects.length, base.effects.length);
  assert.equal(rack.removeEffect(base, 'ripple').effects.length, base.effects.length);
  const twice = rack.addEffect(added.rack, 'lq-flow');
  assert.equal(twice.key, 'lq-flow~2');
  assert.equal(rack.removeEffect(twice.rack, 'lq-flow').effects.filter((e) => e.id === 'lq-flow').length, 1);
});
test('order, reset, blend, trigger and master survive a save and reload', () => {
  let r = rack.addEffect(base, 'lq-chrome', { blend: 'screen', trigger: { ...DEFAULT_TRIGGER, mode: 'hold', attackMs: 150, releaseMs: 400 } }).rack;
  r = rack.setMaster(rack.moveEffect(r, 'lq-chrome', -1), 0.5);
  const loaded = rack.parseRackFile(rack.serializeRack(r, 'look'));
  assert.ok(loaded.ok);
  assert.equal(JSON.stringify(loaded.rack), JSON.stringify(r));
  assert.equal(rack.resetEffect(r, 'lq-chrome').effects.find((e) => e.id === 'lq-chrome').blend, undefined);
});
test('bad blend, trigger and master values fall back safely', () => {
  const r = rack.normalizeRack({ effects: [{ id: 'hue', blend: 'url(x)', trigger: { mode: 'launch', attackMs: -5, releaseMs: 1e12, lengthMs: 'x', everyBeats: 3 } }], master: 'loud' }).rack;
  const hue = r.effects.find((e) => e.id === 'hue');
  assert.equal(hue.blend, undefined);
  assert.deepEqual(hue.trigger, { ...DEFAULT_TRIGGER, attackMs: 0, releaseMs: 10_000 });
  assert.equal(r.master, undefined);
});

// ---------------------------------------------------------------- blend and activation
test('blend formulas: known values', () => {
  assert.ok(near(blendChannel('screen', 0.5, 0.5), 0.75) && near(blendChannel('multiply', 0.5, 0.5), 0.25) && near(blendChannel('add', 0.8, 0.5), 1));
  assert.ok(near(blendChannel('overlay', 0.25, 0.8), 0.4) && near(blendChannel('overlay', 0.75, 0.2), 0.6) && near(blendChannel('hard-light', 0.8, 0.25), 0.4));
  assert.ok(near(blendChannel('difference', 0.2, 0.7), 0.5) && near(blendChannel('exclusion', 0.5, 0.5), 0.5) && near(blendChannel('lighten', 0.2, 0.7), 0.7) && near(blendChannel('darken', 0.2, 0.7), 0.2));
  assert.ok(near(blendChannel('soft-light', 0.4, 0.5), 0.4) && near(blendChannel('normal', 0.1, 0.9), 0.9));
});
test('every blend mode stays inside 0..1, and numbers follow the list', () => {
  for (const mode of BLEND_MODES) for (let b = 0; b <= 1.0001; b += 0.05) for (let s = 0; s <= 1.0001; s += 0.05) {
    const v = blendChannel(mode, b, s);
    assert.ok(v >= -1e-9 && v <= 1 + 1e-9, `${mode} ${b} ${s} → ${v}`);
  }
  assert.equal(blendIndex(undefined), 0); assert.equal(blendIndex('darken'), BLEND_MODES.length - 1);
});
const at = (over = {}) => ({ enabled: true, held: false, firedAtMs: null, nowMs: 10_000, playing: true, bpm: 120, beatAnchorMs: 0, ...over });
test('toggle, hold and timed activation', () => {
  assert.equal(wantsOn(undefined, at()), true);
  assert.equal(wantsOn(undefined, at({ enabled: false })), false);
  const hold = { ...DEFAULT_TRIGGER, mode: 'hold' };
  assert.equal(wantsOn(hold, at()), false); assert.equal(wantsOn(hold, at({ held: true })), true); assert.equal(wantsOn(hold, at({ held: true, enabled: false })), false);
  const timed = { ...DEFAULT_TRIGGER, mode: 'timed', lengthMs: 500 };
  assert.equal(wantsOn(timed, at()), false); assert.equal(wantsOn(timed, at({ firedAtMs: 9_600 })), true); assert.equal(wantsOn(timed, at({ firedAtMs: 9_500 })), false); assert.equal(wantsOn(timed, at({ firedAtMs: 10_100 })), false);
});
test('beat activation comes on at every Nth beat, never when paused', () => {
  const beat = { ...DEFAULT_TRIGGER, mode: 'beat', everyBeats: 4, lengthMs: 200 };
  assert.equal(wantsOn(beat, at({ nowMs: 4_000 })), true); // 120 BPM: every 2000 ms
  assert.equal(wantsOn(beat, at({ nowMs: 4_199 })), true);
  assert.equal(wantsOn(beat, at({ nowMs: 4_200 })), false);
  assert.equal(wantsOn(beat, at({ nowMs: 4_500 })), false);
  assert.equal(wantsOn(beat, at({ nowMs: 4_000, playing: false })), false);
});
test('beat launches are never more than three a second at any tempo', () => {
  for (let bpm = 20; bpm <= 400; bpm += 1) for (const n of [1, 2, 4, 8, 16]) assert.ok((60_000 / bpm) * safeBeatStep(bpm, n) >= MIN_BEAT_GAP_MS, `${bpm} ${n}`);
  const beat = { ...DEFAULT_TRIGGER, mode: 'beat', everyBeats: 1, lengthMs: 10_000 };
  let starts = 0; let was = false;
  for (let t = 0; t < 10_000; t += 5) { const on = wantsOn(beat, at({ nowMs: t, bpm: 300 })); if (on && !was) starts += 1; was = on; }
  assert.ok(starts <= 30, String(starts));
});
test('attack and release shape the strength; zero is instant', () => {
  const t = { ...DEFAULT_TRIGGER, attackMs: 100, releaseMs: 200 };
  assert.ok(near(stepGain(0, true, 50, t), 0.5) && near(stepGain(0.9, true, 50, t), 1) && near(stepGain(1, false, 50, t), 0.75) && near(stepGain(0.1, false, 50, t), 0));
  assert.equal(stepGain(0, true, 1, undefined), 1); assert.equal(stepGain(1, false, 1, undefined), 0);
  assert.equal(normalizeTrigger({ ...DEFAULT_TRIGGER }), undefined);
});

// ---------------------------------------------------------------- resolver
const input = (r, over = {}) => ({ rack: r, bypass: false, strobeArmed: false, flashSafety: true, audioDepth: 1, levels: null, playing: true, bpm: 120, beatAnchorMs: 0, palette: [], wantGlow: 0, wantPulse: 0, nowMs: 1000, ...over });
const only = (changes) => { let r = rack.defaultRack(); for (const e of r.effects) r = rack.patchEffect(r, rack.keyOf(e), { enabled: false }); return changes(r); };
test('two instances resolve separately, each with its own key, settings and clock', () => {
  const r = only((x) => { let y = rack.patchEffect(x, 'wave', { enabled: true, intensity: 0.5, speed: 1 }); y = rack.duplicateEffect(y, 'wave').rack; return rack.patchEffect(y, 'wave~2', { speed: 3, intensity: 0.25, blend: 'add' }); });
  const memory = newResolveMemory();
  resolveFrame(input(r, { nowMs: 1000 }), memory);
  const frame = resolveFrame(input(r, { nowMs: 1100 }), memory);
  const [a, b] = frame.passes;
  assert.equal(frame.passes.length, 2);
  assert.equal(a.key, undefined); assert.equal(b.key, 'wave~2');
  assert.ok(b.phase > a.phase * 2 && a.intensity === 0.5 && b.intensity === 0.25 && b.blend === blendIndex('add') && a.blend === undefined);
});
test('a hold button: nothing until held, fades in, fades out after release', () => {
  const r = only((x) => rack.patchEffect(x, 'mirror', { enabled: true, trigger: { ...DEFAULT_TRIGGER, mode: 'hold', attackMs: 200, releaseMs: 400 } }));
  const memory = newResolveMemory();
  const step = (nowMs, held) => resolveFrame(input(r, { nowMs, held: new Set(held ? ['mirror'] : []) }), memory).passes[0]?.mix ?? 0;
  assert.equal(step(1000, false), 0);
  const rising = [step(1050, true), step(1100, true), step(1150, true), step(1200, true), step(1250, true)];
  assert.deepEqual(rising.map((v) => Math.round(v * 100)), [25, 50, 75, 100, 100]);
  const falling = [step(1350, false), step(1450, false), step(1550, false), step(1650, false), step(1700, false)];
  assert.deepEqual(falling.map((v) => Math.round(v * 100)), [75, 50, 25, 0, 0]);
});
test('switching off releases over the release time', () => {
  const onRack = only((x) => rack.patchEffect(x, 'mirror', { enabled: true, trigger: { ...DEFAULT_TRIGGER, releaseMs: 200 } }));
  const memory = newResolveMemory();
  assert.equal(resolveFrame(input(onRack, { nowMs: 1000 }), memory).passes[0].mix, 1);
  const offRack = rack.patchEffect(onRack, 'mirror', { enabled: false });
  assert.ok(near(resolveFrame(input(offRack, { nowMs: 1100 }), memory).passes[0].mix, 0.5));
  assert.equal(resolveFrame(input(offRack, { nowMs: 1200 }), memory).passes.length, 0);
});
test('emergency bypass is immediate and nothing fades back in afterwards', () => {
  const r = only((x) => rack.patchEffect(x, 'mirror', { enabled: true, trigger: { ...DEFAULT_TRIGGER, mode: 'hold', releaseMs: 5000 } }));
  const memory = newResolveMemory();
  resolveFrame(input(r, { nowMs: 1000, held: new Set(['mirror']) }), memory);
  assert.equal(resolveFrame(input(r, { nowMs: 1033, bypass: true, held: new Set(['mirror']) }), memory).passes.length, 0);
  assert.equal(resolveFrame(input(r, { nowMs: 1066 }), memory).passes.length, 0);
  assert.equal(memory.gains.size, 0);
});
test('disarming the strobe stops it at once, whatever its release says', () => {
  const r = only((x) => rack.patchEffect(x, 'strobe', { enabled: true, trigger: { ...DEFAULT_TRIGGER, releaseMs: 5000 } }));
  const memory = newResolveMemory();
  resolveFrame(input(r, { nowMs: 1000, strobeArmed: true }), memory);
  assert.equal(resolveFrame(input(r, { nowMs: 1033, strobeArmed: false }), memory).passes.length, 0);
});
test('the master level scales every effect; warm lists what is switched on', () => {
  const r = only((x) => rack.setMaster(rack.addEffect(rack.patchEffect(x, 'hue', { enabled: true }), 'lq-flow', { trigger: { ...DEFAULT_TRIGGER, mode: 'hold' } }).rack, 0.25));
  const frame = resolveFrame(input(r), newResolveMemory());
  assert.deepEqual(frame.passes.map((p) => [p.id, p.mix]), [['hue', 0.25]]);
  assert.deepEqual(frame.warm, ['hue', 'lq-flow']);
});
test('two ripple instances keep separate rings, and a silent projector drops them', () => {
  const r = only((x) => rack.duplicateEffect(rack.patchEffect(x, 'ripple', { enabled: true, intensity: 0.5, mods: [] }), 'ripple').rack);
  const memory = newResolveMemory();
  const frame = resolveFrame(input(r), memory);
  assert.equal(frame.passes.length, 2);
  assert.equal(frame.passes[1].ringAge, 1);
  const held = holdSafely(frame, frame.atMs + STALE_FRAME_MS + 1);
  assert.ok(held.passes.every((p) => p.ringAge === undefined || p.ringAge === 1));
});
console.log(`${passed} passed, 0 failed`);
