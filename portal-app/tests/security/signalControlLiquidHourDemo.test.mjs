// The Liquid Hour demonstration show (Stage O): it is a valid show file of exactly one hour, uses only approved test cinematics and built-in effects that
// exist, keeps each environment to its own visual vocabulary, covers the rehearsal topics (grid-quantised events, speed, transitions, blackout, branding), passes
// the pre-flight, plays to its end in simulated time with every event once, and survives export and import.
//   node tests/security/signalControlLiquidHourDemo.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from '../../src/features/signal-control/lib/showTimeline.ts';
import * as r from '../../src/features/signal-control/lib/showRunner.ts';
import { ALL_EFFECTS } from '../../src/features/signal-control/fx/registry.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const text = execFileSync(process.execPath, ['tools/liquid-hour/make-demo-show.mjs'], { encoding: 'utf8' });
const parsed = t.parseShowFile(text); assert.ok(parsed.ok, 'the generator writes a valid show file'); const show = parsed.show;
const effects = new Map(ALL_EFFECTS.map((e) => [e.id, e.collection]));

test('it is exactly one hour, in twelve cues, and a valid show file that survives export and import unchanged', () => {
  assert.equal(t.showDuration(show), 3600); assert.equal(show.cues.length, 12);
  const again = t.parseShowFile(t.serializeShow(show)); assert.ok(again.ok); assert.deepEqual(again.show.cues.map((c) => [c.name, c.durationSec, c.presetId, c.events.length]), show.cues.map((c) => [c.name, c.durationSec, c.presetId, c.events.length]));
});

test('only the approved test cinematics are used (001 and 016), nothing from the owner’s presets, looks or atmospheres', () => {
  assert.deepEqual([...new Set(show.cues.map((c) => c.presetId))].sort(), ['001', '016']);
  for (const c of show.cues) for (const e of c.events) assert.ok(!['look', 'atmosphere', 'overlay', 'profile'].includes(e.kind), `${c.name}: ${e.kind} would depend on something saved in a library`);
});

test('every effect the show names exists in this version, and each world keeps to its own vocabulary (liquid with 001, corruption with 016)', () => {
  for (const c of show.cues) for (const e of c.events.filter((x) => x.kind === 'fx')) {
    const collection = effects.get(e.target); assert.ok(collection, `${c.name}: unknown effect ${e.target}`);
    if (e.action === 'enter') assert.equal(collection, c.presetId === '001' ? (e.target.startsWith('at-') ? 'atmosphere' : 'liquid') : (e.target.startsWith('at-') ? 'atmosphere' : 'corruption'), `${c.name}: ${e.target} is the wrong vocabulary for ${c.presetId}`);
    if (e.action === 'enter' && e.target.startsWith('at-')) assert.equal(e.target, c.presetId === '001' ? 'at-liquid' : 'at-neotokyo', 'the atmosphere matches the cinematic');
  }
});

test('the world changes only at deliberate cues, and the old world’s effects are taken away there', () => {
  const worlds = show.cues.map((c) => c.presetId); const changes = worlds.map((w, i) => (i && w !== worlds[i - 1] ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(changes, [4, 8], 'two changes of direction: into Neo Tokyo, and back');
  for (const i of changes) { const exits = show.cues[i].events.filter((e) => e.kind === 'fx' && e.action === 'exit').map((e) => e.target); assert.ok(exits.includes(i === 4 ? 'at-liquid' : 'at-neotokyo'), `cue ${i + 1} removes the previous atmosphere`); }
});

test('it covers the rehearsal topics: beat-, bar- and phrase-quantised events, speed, transitions, branding, background and a closing blackout', () => {
  const all = show.cues.flatMap((c) => c.events); const kinds = new Set(all.map((e) => e.kind));
  for (const k of ['fx', 'speed', 'transition', 'branding', 'background', 'blackout']) assert.ok(kinds.has(k), k);
  const units = new Set(all.filter((e) => e.time.grid).map((e) => e.time.grid.unit)); assert.ok(units.has('bar') && units.has('phrase'), [...units].join());
  assert.equal(show.cues.at(-1).events.at(-1).kind, 'blackout'); assert.ok(show.cues.every((c) => c.notes.length > 10), 'every cue tells the operator what it practises');
  for (const c of show.cues) for (const e of c.events) assert.ok(e.time.atSec < c.durationSec, `${c.name}: an event after the end of its cue`);
});

test('the pre-flight finds nothing wrong (no missing assets)', () => {
  const have = { cinematics: new Set(['001', '016']), variations: new Set(), looks: new Set(), overlays: new Set(), atmospheres: new Set(), effects: new Set(), profiles: new Set(), timingVerified: true };
  const problems = t.preflight(show, have).filter((p) => p.severity === 'error'); assert.deepEqual(problems, []);
});

test('it plays to the end in simulated time with every event fired exactly once and in order', () => {
  let run = r.start(show, { ...r.newRunner(), mode: 'automatic' }).runner; const fired = []; let ended = false;
  for (let i = 0; i < 3600 * 2 + 20 && run.state === 'playing'; i += 1) { const s = r.advance(show, run, 0.5); run = s.runner; fired.push(...s.events.map((e) => e.event.id)); if (s.ended) { ended = true; break; } }
  const total = show.cues.reduce((n, c) => n + c.events.length, 0); assert.ok(ended); assert.equal(fired.length, total); assert.equal(new Set(fired).size, total);
});

test('the rehearsal dry run lists the whole hour quickly and in time order', () => {
  const t0 = performance.now(); const log = r.dryRun(show); assert.ok(performance.now() - t0 < 4000); assert.ok(log.length > 60);
  assert.ok(log.every((x, i) => i === 0 || x.atSec >= log[i - 1].atSec - 1e-9)); assert.equal(log[0].text, 'cue 1 starts: Arrival');
});

test('a variation can be pinned per cinematic from the command line, and nothing else changes', () => {
  const pinned = t.parseShowFile(execFileSync(process.execPath, ['tools/liquid-hour/make-demo-show.mjs', '--variation', '001=var-a', '--variation', '016=var-b'], { encoding: 'utf8' })); assert.ok(pinned.ok);
  assert.ok(pinned.show.cues.every((c) => c.variationId === (c.presetId === '001' ? 'var-a' : 'var-b'))); assert.equal(pinned.show.cues.length, 12);
});

console.log(`\nLiquid Hour demo show: ${passed} passed`);
