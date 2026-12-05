// The show timeline model (Stage J core): editing, timing queries for a transport, scrub state, files, pre-flight. Pure; no media is touched.
//   node tests/security/signalControlShowTimeline.test.mjs
import assert from 'node:assert/strict';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const mk = () => {
  let s = t.newShow('Test set');
  for (const [name, dur] of [['Intro', 30], ['Build', 60], ['Peak', 120]]) s = t.addCue(s, t.newCue(name, dur));
  const [a, b, c] = s.cues;
  s = t.addEvent(s, a.id, { kind: 'overlay', time: { atSec: 5 }, action: 'enter', target: 'ov-logo', enabled: true });
  s = t.addEvent(s, a.id, { kind: 'overlay', time: { atSec: 20 }, action: 'exit', target: 'ov-logo', enabled: true });
  s = t.addEvent(s, b.id, { kind: 'fx', time: { atSec: 10 }, action: 'fade', target: 'fx-bloom', value: 0.8, fadeSec: 4, enabled: true });
  s = t.addEvent(s, c.id, { kind: 'blackout', time: { atSec: 119 }, action: 'on', target: 'all', enabled: true });
  return s;
};

test('a show is built from cues and timed events; durations and starts add up', () => {
  const s = mk();
  assert.equal(t.showDuration(s), 210); assert.deepEqual(t.cueStarts(s), [0, 30, 90]);
  assert.equal(s.cues[0].events.length, 2); assert.ok(s.cues[0].events[0].time.atSec <= s.cues[0].events[1].time.atSec);
});

test('locate says which cue is playing, how far in, and how long remains (the last cue holds at its end)', () => {
  const s = mk();
  assert.deepEqual([t.locate(s, 0).index, t.locate(s, 29.9).index, t.locate(s, 30).index, t.locate(s, 95).index], [0, 0, 1, 2]);
  assert.equal(t.locate(s, 45).intoSec, 15); assert.equal(t.locate(s, 45).remainingSec, 45);
  assert.equal(t.locate(s, 9999).index, 2); assert.equal(t.locate(s, 9999).remainingSec, 0);
  assert.equal(t.locate(t.newShow(), 5), null);
});

test('eventsBetween fires each event exactly once across consecutive ticks and nothing on a jump', () => {
  const s = mk(); const fired = [];
  for (let from = 0; from < 210; from += 7) fired.push(...t.eventsBetween(s, from, from + 7).map((e) => e.event.target + '@' + e.atShowSec));
  assert.deepEqual(fired, ['ov-logo@5', 'ov-logo@20', 'fx-bloom@40', 'all@209']);
  assert.deepEqual(t.eventsBetween(s, 50, 50), []); assert.deepEqual(t.eventsBetween(s, 60, 50), []);
});

test('a disabled event never fires', () => {
  let s = mk(); const id = s.cues[0].events[0].id;
  s = { ...s, cues: s.cues.map((c, i) => (i === 0 ? { ...c, events: c.events.map((e) => (e.id === id ? { ...e, enabled: false } : e)) } : c)) };
  assert.equal(t.eventsBetween(s, 0, 30).length, 1);
});

test('scrubbing: the state at a moment is what the events up to it left on (so a jump can put the right things on screen)', () => {
  const s = mk();
  assert.deepEqual(t.stateAt(s, 4).active, {});
  assert.deepEqual(Object.keys(t.stateAt(s, 10).active), ['overlay:ov-logo']);
  assert.deepEqual(t.stateAt(s, 25).active, {}, 'the overlay left at 20 s');
  assert.equal(t.stateAt(s, 45).active['fx:fx-bloom'], 0.8); assert.equal(t.stateAt(s, 45).cueIndex, 1);
});

test('editing: reorder, duplicate (new ids, same events), remove, change duration (events are clamped, never lost silently past the end)', () => {
  let s = mk(); const [a, b] = s.cues;
  s = t.moveCue(s, b.id, 0); assert.equal(s.cues[0].name, 'Build'); assert.equal(t.showDuration(s), 210);
  s = t.duplicateCue(s, a.id); const copy = s.cues.find((c) => c.name === 'Intro copy');
  assert.ok(copy && copy.id !== a.id && copy.events.length === 2 && copy.events.every((e, i) => e.id !== a.events[i].id));
  s = t.setCueDuration(s, a.id, 10);
  assert.equal(s.cues.find((c) => c.id === a.id).durationSec, 10); assert.ok(s.cues.find((c) => c.id === a.id).events.every((e) => e.time.atSec <= 10), 'events are clamped to the new end');
  s = t.removeCue(s, a.id); assert.ok(!s.cues.some((c) => c.id === a.id));
});

test('the three cue configurations normalise, and hostile input is cleaned', () => {
  assert.deepEqual(t.normalizeConfig(null), { mode: 'inherit' });
  assert.deepEqual(t.normalizeConfig({ mode: 'look', lookId: 'cfg-1' }), { mode: 'look', lookId: 'cfg-1' });
  assert.deepEqual(t.normalizeConfig({ mode: 'look', lookId: '<script>' }), { mode: 'inherit' });
  const custom = t.normalizeConfig({ mode: 'custom', scene: { cinematicId: '002', overlays: ['a', '<b>', 5], atmospheres: ['at-liquid'], externalEffects: ['x-1'], branding: 'ov-logo' } });
  assert.equal(custom.mode, 'custom'); assert.deepEqual(custom.scene.overlays, ['a']); assert.equal(custom.scene.branding, 'ov-logo');
  const cue = t.normalizeCue({ id: 'c1', name: '<b>x</b>', durationSec: -5, events: [{ id: 'e1', kind: 'nonsense', action: 'enter', target: 'x', time: { atSec: 1 } }, { id: 'e2', kind: 'fx', action: 'fade', target: 'y', value: 7, time: { atSec: 9999 } }] });
  assert.ok(cue.durationSec >= 1); assert.ok(!/[<>]/.test(cue.name)); assert.equal(cue.events.length, 1); assert.equal(cue.events[0].value, 1);
});

test('files: a show survives a round trip; wrong, newer or oversize files are refused with a reason', () => {
  const s = mk(); const back = t.parseShowFile(t.serializeShow(s));
  assert.ok(back.ok); assert.equal(back.show.name, s.name); assert.equal(t.showDuration(back.show), 210); assert.equal(back.show.cues[1].events[0].value, 0.8);
  assert.ok(!t.parseShowFile('{}').ok); assert.match(t.parseShowFile('nope').error, /not a show/);
  assert.match(t.parseShowFile(JSON.stringify({ kind: t.SHOW_FILE_KIND, version: 99, show: s })).error, /newer/);
  assert.match(t.parseShowFile('x'.repeat(5_000_000)).error, /too large/);
});

test('rehearsal pre-flight names what is missing, what is late, and what needs a timing source nobody verified', () => {
  let s = mk();
  s = t.updateCue(s, s.cues[1].id, { config: { mode: 'custom', scene: { ...t.emptyScene(), cinematicId: '099', overlays: ['ov-missing'], externalEffects: ['x-gone'] } } });
  s = t.updateCue(s, s.cues[0].id, { config: { mode: 'look', lookId: 'cfg-nope' } });
  s = t.addEvent(s, s.cues[2].id, { kind: 'atmosphere', time: { atSec: 3, grid: { unit: 'bar', count: 4 } }, action: 'enter', target: 'Ghost', enabled: true });
  const have = { cinematics: new Set(['002']), variations: new Set(), looks: new Set(), overlays: new Set(['ov-logo']), atmospheres: new Set(['Liquid wash']), effects: new Set(), profiles: new Set(), timingVerified: false };
  const problems = t.preflight(s, have);
  const text = problems.map((p) => p.message).join(' | ');
  assert.match(text, /cinematic “099”/); assert.match(text, /overlay “ov-missing”/); assert.match(text, /effect “x-gone”/); assert.match(text, /saved look “cfg-nope”/); assert.match(text, /atmosphere “Ghost”/);
  assert.match(text, /no verified timing source/);
  assert.ok(problems.some((p) => p.severity === 'warning') && problems.some((p) => p.severity === 'error'));
  const ok = t.preflight(t.addCue(t.newShow('Empty ok'), t.newCue('A', 30)), { ...have, timingVerified: true });
  assert.deepEqual(ok, []);
  assert.equal(t.preflight(t.newShow(), have)[0].message, 'The show has no cues.');
});

test('long shows are fine: a 120-minute show of 120 one-minute cues locates and queries quickly', () => {
  let s = t.newShow('Long'); for (let i = 0; i < 120; i += 1) { s = t.addCue(s, t.newCue(`Cue ${i}`, 60)); s = t.addEvent(s, s.cues[i].id, { kind: 'overlay', time: { atSec: 30 }, action: 'enter', target: `ov-${i}`, enabled: true }); }
  assert.equal(t.showDuration(s), 7200);
  const t0 = performance.now(); let n = 0; for (let tick = 0; tick < 7200; tick += 0.5) n += t.eventsBetween(s, tick, tick + 0.5).length;
  assert.equal(n, 120); assert.ok(performance.now() - t0 < 3000, `${(performance.now() - t0).toFixed(0)} ms for 14,400 ticks`);
  assert.equal(t.locate(s, 7199).index, 119);
});

test('after a restore a show is pointed at the restored cinematic and variations (cue, custom scene and variation events); unknown ids are left as they were', () => {
  let s = t.newShow('Restore me'); s = t.addCue(s, t.newCue('One', 30)); s = t.addCue(s, t.newCue('Two', 30));
  s = t.updateCue(s, s.cues[0].id, { presetId: '017', variationId: 'v-old-a' });
  s = t.updateCue(s, s.cues[1].id, { config: { mode: 'custom', scene: { cinematicId: '017', variationId: 'v-old-b', overlays: [], atmospheres: [], effects: [] } } });
  s = t.addEvent(s, s.cues[0].id, { kind: 'variation', time: { atSec: 5 }, action: 'set', target: '017/v-old-b', enabled: true });
  s = t.addEvent(s, s.cues[0].id, { kind: 'variation', time: { atSec: 9 }, action: 'set', target: 'v-old-a', enabled: true });
  s = t.addEvent(s, s.cues[0].id, { kind: 'variation', time: { atSec: 12 }, action: 'set', target: 'v-never-restored', enabled: true });
  const out = t.remapShow(s, { presets: new Map([['017', '020']]), variations: new Map([['v-old-a', 'v-new-a'], ['v-old-b', 'v-new-b']]) });
  assert.equal(out.cues[0].presetId, '020'); assert.equal(out.cues[0].variationId, 'v-new-a');
  assert.equal(out.cues[1].config.scene.cinematicId, '020'); assert.equal(out.cues[1].config.scene.variationId, 'v-new-b');
  assert.deepEqual(out.cues[0].events.map((e) => e.target), ['020/v-new-b', 'v-new-a', 'v-never-restored']);
  assert.equal(s.cues[0].presetId, '017', 'the original is not changed');
});

console.log(`\nshow timeline: ${passed} passed`);
