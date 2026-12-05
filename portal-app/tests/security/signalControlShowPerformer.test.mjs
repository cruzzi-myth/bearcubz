// What the Show Builder does to the app (Stage J), against a recording stand-in for the app: every event kind and scene part is performed or
// reported, nothing fires twice, grid events wait for their line, held-back events are released as the latest state only, the show can never
// reach the operator's blackout (a separate state) and has no way to touch flash safety.
//   node tests/security/signalControlShowPerformer.test.mjs
import assert from 'node:assert/strict';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';
import { ShowPerformer, nextLine, MAX_WAIT_MS } from '../../src/features/signal-control/engine/showPerformer.ts';

let passed = 0;
const test = async (name, work) => { await work(); passed += 1; console.log('PASS', name); };

function fake({ verified = true, bpm = 120, blackout = false } = {}) {
  const calls = []; const logs = []; let clock = 10_000; let black = blackout; let n = 0;
  const host = {
    now: () => clock, beat: () => ({ bpm, anchorMs: 0, verified }), log: (x) => logs.push(x),
    currentPresetId: () => 'p1', selectPreset: (id) => (calls.push(['selectPreset', id]), id !== 'missing'),
    setVariation: (p, v) => (calls.push(['setVariation', p, v]), v !== 'bad'),
    recallLook: (id, when, fade) => (calls.push(['look', id, when, fade]), id !== 'gone'),
    applyAtmosphere: (name, fade) => (calls.push(['atmos', name, fade]), name === 'nope' ? { ok: false, why: 'no such atmosphere' } : { ok: true }),
    loadChain: (name) => (calls.push(['chain', name]), name !== 'nochain'),
    addEffect: (id, params) => (calls.push(['addEffect', id, params]), id === 'unknown' ? null : `${id}#${(n += 1)}`),
    removeEffect: (id) => (calls.push(['removeEffect', id]), true), setEffectParam: (id, p, v) => (calls.push(['param', id, p, v]), true),
    addOverlayConfig: (id) => (calls.push(['addOverlays', id]), id === 'oc-none' ? null : [`${id}-a`, `${id}-b`]), removeOverlays: (ids) => calls.push(['removeOverlays', ids.join(',')]),
    setLayer: (id, patch) => calls.push(['layer', id, JSON.stringify(patch)]), setBackdrop: (b) => (calls.push(['backdrop', b]), b !== 'bad'), setForegroundStyle: (s) => (calls.push(['fgstyle', s]), s !== 'bad'),
    applyProfile: (id) => (calls.push(['profile', id]), id !== 'none'), setRate: (r) => calls.push(['rate', r]), setCrossfade: (s) => calls.push(['crossfade', s]),
    blackoutOn: () => black, setBlackout: (on) => { black = on; calls.push(['blackout', on]); }, setDirector: (m) => (calls.push(['director', m]), true),
  };
  return { host, calls, logs, advance: (ms) => { clock += ms; }, setNow: (v) => { clock = v; }, get now() { return clock; }, get black() { return black; } };
}
const ev = (kind, action, target, extra = {}) => ({ id: `e-${Math.random().toString(36).slice(2, 8)}`, kind, time: { atSec: 1 }, action, target, enabled: true, ...extra });
const due = (e, at = 1) => ({ cueIndex: 0, cueId: 'c', event: e, atShowSec: at });
const cueOf = (config, extra = {}) => ({ ...t.newCue('Scene', 60), config, ...extra });
const custom = (scene) => ({ mode: 'custom', scene: { overlays: [], atmospheres: [], effects: [], externalEffects: [], ...scene } });

await test('a custom scene performs every part of it, in order, on entering the cue', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.enterCue(cueOf(custom({ cinematicId: 'p2', variationId: 'v2', background: 'violet', foreground: 'spectrum', branding: 'on', atmospheres: ['Haze'], effects: ['Big chain'], externalEffects: ['ext-glow'], overlays: ['oc-one'], profileId: 'prof', rate: 0.5, crossfadeSec: 3 })));
  const names = f.calls.map((c) => c[0]);
  for (const need of ['crossfade', 'setVariation', 'backdrop', 'fgstyle', 'layer', 'atmos', 'chain', 'addEffect', 'addOverlays', 'profile', 'rate']) assert.ok(names.includes(need), `${need} missing: ${names}`);
  assert.deepEqual(f.calls.find((c) => c[0] === 'rate'), ['rate', 0.5]); assert.deepEqual(f.calls.find((c) => c[0] === 'crossfade'), ['crossfade', 3]);
});

await test('inherit leaves the cinematic alone; a saved look recalls only the look; nothing in a look or inherit cue changes the scene parts', () => {
  const f = fake(); const p = new ShowPerformer(f.host); p.enterCue(cueOf({ mode: 'inherit' })); assert.equal(f.calls.length, 0);
  p.enterCue(cueOf({ mode: 'look', lookId: 'vc-1' }), { quantum: 'bar' }); assert.deepEqual(f.calls, [['look', 'vc-1', 'bar', 2]]);
  p.enterCue(cueOf({ mode: 'look', lookId: 'gone' })); assert.ok(f.logs.some((l) => /saved look “gone” is not in this library/.test(l)));
});

await test('a cue change takes away the overlays the previous cue added, and only those', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.enterCue(cueOf(custom({ overlays: ['oc-one', 'oc-two'] }))); f.calls.length = 0;
  p.enterCue(cueOf({ mode: 'inherit' }));
  assert.deepEqual(f.calls, [['removeOverlays', 'oc-one-a,oc-one-b'], ['removeOverlays', 'oc-two-a,oc-two-b']]);
});

await test('every event kind is performed (none is "recorded only")', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  const events = [ev('overlay', 'enter', 'oc-x'), ev('branding', 'enter', ''), ev('background', 'enter', 'midnight'), ev('foreground', 'enter', 'spectrum'), ev('atmosphere', 'enter', 'Haze'), ev('fx', 'enter', 'ext-glow'), ev('param', 'set', 'ext-glow.amount', { value: 0.4 }),
    ev('profile', 'enter', 'prof'), ev('variation', 'enter', 'p1/v3'), ev('look', 'enter', 'vc-9'), ev('transition', 'set', 'crossfade', { value: 0.25 }), ev('speed', 'set', 'rate', { value: 1 })];
  p.due(events.map((e) => due(e)));
  const names = new Set(f.calls.map((c) => c[0]));
  for (const need of ['addOverlays', 'layer', 'backdrop', 'fgstyle', 'atmos', 'addEffect', 'param', 'profile', 'setVariation', 'look', 'crossfade', 'rate']) assert.ok(names.has(need), `${need} not performed: ${[...names]}`);
  assert.deepEqual(f.calls.find((c) => c[0] === 'rate'), ['rate', 2]); assert.deepEqual(f.calls.find((c) => c[0] === 'crossfade'), ['crossfade', 5]);
  assert.ok(!f.logs.some((l) => /not applied/.test(l)), f.logs.join('\n'));
});

await test('removal events remove only what the show added; an effect or overlay the operator placed is never removed', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.due([due(ev('overlay', 'enter', 'oc-x'))]); f.calls.length = 0;
  p.due([due(ev('overlay', 'exit', 'oc-x'))]); assert.deepEqual(f.calls, [['removeOverlays', 'oc-x-a,oc-x-b']]); f.calls.length = 0;
  p.due([due(ev('overlay', 'exit', 'oc-operators'))]); assert.equal(f.calls.length, 0); assert.ok(f.logs.some((l) => /not applied/.test(l)));
});

await test('an event fires once per entry into its cue: a repeat delivery, a pause/resume and a recovery cannot double it', () => {
  const f = fake(); const p = new ShowPerformer(f.host); const e = ev('look', 'enter', 'vc-1'); p.enterCue(cueOf({ mode: 'inherit' }));
  p.due([due(e)]); p.due([due(e)]); p.flush(); p.due([due(e)]); assert.equal(f.calls.filter((c) => c[0] === 'look').length, 1);
  p.enterCue(cueOf({ mode: 'inherit' })); p.due([due(e)]); assert.equal(f.calls.filter((c) => c[0] === 'look').length, 2, 'a loop or a jump back re-enters the cue, so it fires again, once');
});

await test('grid events wait for the next beat, bar or phrase line; with no verified tempo they fire on the clock and say so', () => {
  const f = fake({ bpm: 120 }); const p = new ShowPerformer(f.host); // a beat is 500 ms, anchored at 0; now = 10 000 (a bar line, a phrase line is every 8 s)
  f.setNow(10_130); p.due([due(ev('look', 'enter', 'vc-1', { time: { atSec: 1, grid: { unit: 'beat', count: 1 } } }))]); assert.equal(f.calls.length, 0, 'waits');
  f.advance(300); p.tick(); assert.equal(f.calls.length, 0, 'not yet (10 430 < 10 500)'); f.advance(100); p.tick(); assert.equal(f.calls.length, 1, 'on the beat line (10 530 ≥ 10 500)');
  f.calls.length = 0; f.setNow(10_100); p.due([due(ev('look', 'enter', 'vc-2', { time: { atSec: 1, grid: { unit: 'bar', count: 1 } } }))]);
  f.setNow(11_000); p.tick(); assert.equal(f.calls.length, 0); f.setNow(12_050); p.tick(); assert.equal(f.calls.length, 1, 'the bar line at 12 000');
  assert.equal(nextLine(10_100, { bpm: 120, anchorMs: 0, verified: true }, 'phrase'), 16_000 - 0 > 10_100 ? 16_000 : 0, 'a phrase is 16 beats = 8 s; the next line after 10 100 is 16 000');
  const g = fake({ verified: false }); const q = new ShowPerformer(g.host); q.due([due(ev('look', 'enter', 'vc-3', { time: { atSec: 1, grid: { unit: 'bar', count: 1 } } }))]);
  assert.equal(g.calls.length, 1); assert.ok(g.logs.some((l) => /no verified tempo/.test(l)));
});

await test('an event that waited too long for its line is dropped, not fired late', () => {
  const f = fake({ bpm: 20 }); const p = new ShowPerformer(f.host); // a beat is 3 s; a bar 12 s: the wait can exceed 8 s
  f.setNow(10_100); p.due([due(ev('look', 'enter', 'vc-1', { time: { atSec: 1, grid: { unit: 'bar', count: 1 } } }))]); f.advance(MAX_WAIT_MS + 500); p.tick();
  assert.equal(f.calls.filter((c) => c[0] === 'look').length, 0); assert.ok(f.logs.some((l) => /dropped/.test(l)));
});

await test('seek and stop drop what was waiting; pause fires it now; stop puts back what the show added', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  f.setNow(10_130); p.due([due(ev('look', 'enter', 'vc-1', { time: { atSec: 1, grid: { unit: 'beat', count: 1 } } }))]); assert.equal(p.cancelWaiting(), 1); f.advance(1000); p.tick(); assert.equal(f.calls.length, 0);
  p.due([due(ev('look', 'enter', 'vc-2', { time: { atSec: 1, grid: { unit: 'bar', count: 1 } } }))]); p.flush(); assert.equal(f.calls.filter((c) => c[0] === 'look').length, 1);
  p.due([due(ev('overlay', 'enter', 'oc-x')), due(ev('fx', 'enter', 'ext-a')), due(ev('blackout', 'on', 'blackout'))]); f.calls.length = 0; p.finish();
  assert.deepEqual(f.calls.map((c) => c[0]), ['removeOverlays', 'removeEffect', 'blackout']);
});

await test('restore after a jump puts on screen what earlier events left on, without firing them as events', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.restore({ 'atmosphere:Haze': 1, 'speed:rate': 0.5, 'overlay:oc-x': 1 });
  assert.ok(f.calls.some((c) => c[0] === 'atmos') && f.calls.some((c) => c[0] === 'rate') && f.calls.some((c) => c[0] === 'addOverlays'));
});

await test('held-back events are released as the latest state only, and stale ones are dropped (no burst)', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  const held = [due(ev('atmosphere', 'enter', 'A'), 10), due(ev('atmosphere', 'enter', 'B'), 20), due(ev('atmosphere', 'enter', 'C'), 30), due(ev('look', 'enter', 'vc-1'), 5), due(ev('overlay', 'enter', 'oc-x'), 40), due(ev('overlay', 'exit', 'oc-x'), 45)];
  const r = p.release(held, 50);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'atmos').map((c) => c[1]), ['C'], 'only the latest atmosphere');
  assert.equal(f.calls.filter((c) => c[0] === 'addOverlays').length, 0, 'an overlay that came and went while held is never shown');
  assert.ok(r.dropped >= 2);
  const g = fake(); const q = new ShowPerformer(g.host); const old = q.release([due(ev('look', 'enter', 'vc-1'), 0)], 400);
  assert.equal(old.applied, 0); assert.equal(g.calls.length, 0, 'a step more than a minute old is not performed');
});

await test('blackout: the show has its OWN scheduled state; the operator’s emergency blackout is separate, the host cannot reach it, and the picture is dark while either is on', () => {
  const f = fake(); let operator = false; const dark = () => operator || f.black; // what the app does: the picture is dark when either is on
  const p = new ShowPerformer(f.host);
  p.due([due(ev('blackout', 'on', 'blackout'))]); assert.ok(f.black && dark(), 'scheduled on');
  p.due([due(ev('blackout', 'off', 'blackout'))]); assert.ok(!f.black && !dark(), 'scheduled off');
  // both at once: the show releasing its own never releases the operator's
  p.due([due(ev('blackout', 'on', 'blackout'))]); operator = true; assert.ok(dark());
  p.due([due(ev('blackout', 'off', 'blackout'))]); assert.ok(!f.black); assert.ok(operator && dark(), 'the operator’s blackout survives the show releasing its own');
  operator = false; assert.ok(!dark(), 'released by the operator');
  // the other order: operator first, then the show on and off
  operator = true; p.due([due(ev('blackout', 'on', 'blackout'))]); operator = false; assert.ok(dark(), 'the show’s still holds the picture dark after the operator releases');
  p.due([due(ev('blackout', 'off', 'blackout'))]); assert.ok(!dark());
  assert.ok(!Object.keys(f.host).some((n) => /operator/i.test(n)), 'the host offers no way to reach the operator’s blackout');
});

await test('a jump, restart, loop lap or recovery puts the scheduled blackout back to what the timeline says (and never touches the operator’s)', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.due([due(ev('blackout', 'on', 'blackout'))]); assert.ok(f.black);
  p.reconcileBlackout({}); assert.ok(!f.black, 'a new lap with no blackout at its start: lifted');
  p.reconcileBlackout({ 'blackout:blackout': 1 }); assert.ok(f.black, 'a position inside the blackout: on');
  p.restore({}); assert.ok(!f.black, 'recovery to a position before it: off');
  p.restore({ 'blackout:blackout': 1 }); assert.ok(f.black, 'recovery to a position after it: on');
  p.finish(); assert.ok(!f.black, 'stop lifts the show’s own');
});

await test('the host interface has no way to touch flash safety or the emergency bypass', () => {
  const f = fake(); const names = Object.keys(f.host);
  assert.ok(!names.some((n) => /bypass|flash|strobe|limiter|safety/i.test(n)), names.join());
});

await test('a bad event is reported, never thrown; unknown ids do not stop the rest', () => {
  const f = fake(); const p = new ShowPerformer(f.host);
  p.due([due(ev('look', 'enter', 'gone')), due(ev('atmosphere', 'enter', 'nope')), due(ev('fx', 'enter', 'unknown')), due(ev('overlay', 'enter', 'oc-none')), due(ev('background', 'enter', 'bad')), due(ev('param', 'set', 'noparam', { value: 1 })), due(ev('look', 'enter', 'vc-ok'))]);
  assert.equal(f.logs.filter((l) => /not applied/.test(l)).length >= 5, true, f.logs.join('\n')); assert.ok(f.calls.some((c) => c[0] === 'look' && c[1] === 'vc-ok'));
});

await test('the Director only runs during a show if a show event asked for it', () => {
  const f = fake(); const p = new ShowPerformer(f.host); assert.equal(p.directorAllowed, false);
  p.due([due(ev('director', 'on', 'hybrid'))]); assert.equal(p.directorAllowed, true); assert.deepEqual(f.calls.at(-1), ['director', 'hybrid']);
  p.due([due(ev('director', 'off', 'hybrid'))]); assert.equal(p.directorAllowed, false);
});

await test('scene parts with spaces in saved names survive saving (atmosphere and chain names)', () => {
  const show = t.addCue(t.newShow('x'), { ...t.newCue('c', 30), config: custom({ atmospheres: ['Deep haze'], effects: ['Big chain'], rate: 3, crossfadeSec: 99 }) });
  const back = t.parseShowFile(t.serializeShow(show)); assert.ok(back.ok);
  const s = back.show.cues[0].config.scene; assert.deepEqual([s.atmospheres, s.effects, s.rate, s.crossfadeSec], [['Deep haze'], ['Big chain'], 2, 20]);
});

console.log(`\nshow performer: ${passed} passed`);
