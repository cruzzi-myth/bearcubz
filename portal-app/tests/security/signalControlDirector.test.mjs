// The Intelligent Visual Director's core on SYNTHETIC energy timelines (no music is involved): it tells steady, build, drop and
// breakdown apart, never invents a drop in a steady or noisy track, says "unknown" with no input, makes at most one suggestion at
// a time within the operator's preferences, and stands down for a manual action.
//   node tests/security/signalControlDirector.test.mjs
import assert from 'node:assert/strict';
import * as d from '../../src/features/signal-control/lib/director.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const STEP = 250;

/** Plays segments {sec, at(t01) → {loud,bass,kicks,flux}} and returns what the director said at every step. */
function play(segments, { noise = 0, seed = 1 } = {}) {
  const s = d.newDirector(); const out = []; let t = 1000; let r = seed;
  const rand = () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 2 ** 32 - 0.5; };
  for (const seg of segments) {
    const n = Math.round((seg.sec * 1000) / STEP);
    for (let i = 0; i < n; i += 1) {
      const v = seg.at(i / n);
      const res = d.stepDirector(s, { nowMs: t, loudness: Math.max(0, v.loud + rand() * noise), bass: Math.max(0, v.bass + rand() * noise), kickPerSec: Math.max(0, v.kicks + rand() * noise * 4), flux: Math.max(0, (v.flux ?? 0.1) + rand() * noise * 0.5), hasInput: true });
      out.push({ t, name: seg.name, ...res });
      t += STEP;
    }
  }
  return { s, out, end: t };
}
const steady = (sec) => ({ name: 'steady', sec, at: () => ({ loud: 0.5, bass: 0.5, kicks: 2, flux: 0.1 }) });
const build = (sec) => ({ name: 'build', sec, at: (x) => ({ loud: 0.3 + 0.5 * x, bass: 0.35, kicks: 1.2, flux: 0.1 + 0.2 * x }) });
const breakdown = (sec) => ({ name: 'breakdown', sec, at: () => ({ loud: 0.28, bass: 0.1, kicks: 0, flux: 0.06 }) });
const drop = (sec) => ({ name: 'drop', sec, at: () => ({ loud: 0.9, bass: 0.9, kicks: 2.2, flux: 0.12 }) });
const sections = (out, name) => out.filter((o) => o.name === name).map((o) => o.section);

test('with no audio input the answer is unknown, with the reason', () => {
  const s = d.newDirector(); const r = d.stepDirector(s, { nowMs: 1000, loudness: 0, bass: 0, kickPerSec: 0, flux: 0, hasInput: false });
  assert.equal(r.section, 'unknown'); assert.equal(r.confidence, 0); assert.match(r.reasons[0], /no audio input/);
});

test('it listens first: nothing is claimed in the first seconds', () => {
  const { out } = play([steady(4)]);
  assert.ok(out.every((o) => o.confidence === 0), 'no confidence before enough music has been heard');
});

test('a steady track is steady with a reason and a confidence, and never a drop or a breakdown, even with noise', () => {
  for (const noise of [0, 0.06]) {
    const { out } = play([steady(150)], { noise, seed: 7 });
    const late = out.filter((o) => o.t > 15_000);
    assert.ok(late.every((o) => o.section === 'steady'), `noise ${noise}: ${[...new Set(late.map((o) => o.section))]}`);
    assert.ok(late.at(-1).confidence >= 0.5 && late.at(-1).reasons.length > 0);
  }
});

test('a build is recognised while the loudness climbs', () => {
  const { out } = play([steady(30), build(14)]);
  const during = sections(out, 'build');
  assert.ok(during.filter((x) => x === 'build').length >= 8, `${during.filter((x) => x === 'build').length} build readings of ${during.length}`);
  assert.ok(!during.includes('drop'));
});

test('a breakdown is recognised after the kick stops, and a drop after the jump, which then settles back to steady', () => {
  const { out } = play([steady(30), build(12), breakdown(8), drop(14), steady(20)]);
  assert.ok(sections(out, 'breakdown').includes('breakdown'), 'breakdown seen');
  const dropReadings = out.filter((o) => o.name === 'drop');
  const firstDrop = dropReadings.find((o) => o.section === 'drop');
  assert.ok(firstDrop && firstDrop.t - dropReadings[0].t <= 3000, `drop seen within 3 s of the jump (${firstDrop ? firstDrop.t - dropReadings[0].t : 'never'} ms)`);
  assert.ok(firstDrop.confidence >= 0.55, `${firstDrop.confidence}`);
  const after = out.filter((o) => o.name === 'steady' && o.t > dropReadings.at(-1).t + 12_000);
  assert.ok(after.length && after.every((o) => o.section === 'steady'), 'settles back to steady');
});

test('a track with no kick never shows a drop (it cannot know), only builds and steady readings', () => {
  const { out } = play([{ name: 'a', sec: 30, at: () => ({ loud: 0.4, bass: 0.3, kicks: 0, flux: 0.1 }) }, { name: 'b', sec: 12, at: () => ({ loud: 0.9, bass: 0.9, kicks: 0, flux: 0.1 }) }]);
  assert.ok(!out.some((o) => o.section === 'drop'));
});

test('the suggested intensity ranks drop above steady above the start of a build above a breakdown, inside the operator’s limits', () => {
  const p = d.normalizePreferences({ intensityMin: 0.2, intensityMax: 0.8 });
  const v = (sec, since = 0) => d.suggestedIntensity(sec, since, p);
  assert.ok(v('drop') > v('steady') && v('steady') > v('build', 0) && v('build', 0) > v('breakdown'));
  assert.ok(v('build', 30_000) > v('build', 0), 'a build climbs the longer it runs');
  for (const sec of d.SECTIONS) assert.ok(v(sec) >= 0.2 && v(sec) <= 0.8);
});

test('preferences are cleaned: ids, limits, defaults', () => {
  const p = d.normalizePreferences({ allowed: { drop: { look: ['a', '<script>', 5, 'ok_1'] } }, intensityMax: 7, intensityMin: 9, minConfidence: 0 });
  assert.deepEqual(p.allowed.drop.look, ['a', 'ok_1']);
  assert.equal(p.intensityMax, 1); assert.ok(p.intensityMin <= p.intensityMax); assert.equal(p.minConfidence, 0.3);
  assert.deepEqual(d.normalizePreferences(null).allowed.steady, Object.fromEntries(d.ACTION_KINDS.map((k) => [k, []])), 'every kind the director can choose starts empty (nothing is allowed until the operator ticks it)');
});

test('it suggests only what the operator allowed, rotates through the list, waits between choices and stands down for a manual action', () => {
  const p = d.normalizePreferences({ allowed: { drop: { look: ['big', 'bigger'] }, breakdown: { atmosphere: ['haze'] } }, minSecondsBetween: 20, minSceneSeconds: 0 }); // (the scene gap has its own test below)
  const s = d.newDirector();
  assert.equal(d.suggest(s, 'steady', 0.9, true, ['x'], p, 100_000), null, 'nothing allowed for steady: nothing suggested');
  assert.equal(d.suggest(s, 'drop', 0.4, true, ['x'], p, 100_000), null, 'not confident enough');
  assert.equal(d.suggest(s, 'drop', 0.9, false, ['x'], p, 100_000), null, 'only when the section has just changed');
  const first = d.suggest(s, 'drop', 0.9, true, ['kick is back'], p, 100_000);
  assert.deepEqual([first.kind, first.id, first.when], ['look', 'big', 'bar']); assert.match(first.why, /kick/);
  d.noteAction(s, first, 100_000);
  assert.equal(d.suggest(s, 'drop', 0.9, true, ['x'], p, 101_000), null, 'too soon after the last choice');
  const second = d.suggest(s, 'drop', 0.9, true, ['x'], p, 110_000);
  assert.equal(second.id, 'bigger', 'it does not repeat the last one while another is allowed');
  d.noteAction(s, second, 110_000);
  d.pauseDirector(s, 120_000, 60);
  assert.equal(d.suggest(s, 'breakdown', 0.9, true, ['x'], p, 150_000), null, 'paused after a manual action');
  assert.equal(d.suggest(s, 'breakdown', 0.9, true, ['x'], p, 190_000).kind, 'atmosphere', 'and it resumes afterwards');
});

test('a manual lock keeps the director off that kind of thing, an exclusion removes one choice, and the repetition window is honoured', () => {
  const allowed = { drop: { look: ['a', 'b'], effects: ['chain'] } };
  const s = d.newDirector();
  const locked = d.normalizePreferences({ allowed, minSecondsBetween: 4, locked: ['look'] });
  assert.deepEqual(locked.locked, ['look']);
  assert.equal(d.suggest(s, 'drop', 0.9, true, ['x'], locked, 100_000).kind, 'effects', 'looks are locked, so it falls through to the next allowed kind');
  const both = d.normalizePreferences({ allowed, minSecondsBetween: 4, locked: ['look', 'effects'] });
  assert.equal(d.suggest(d.newDirector(), 'drop', 0.9, true, ['x'], both, 100_000), null, 'everything allowed is locked: it does nothing');
  const excl = d.normalizePreferences({ allowed, minSecondsBetween: 4, excluded: ['look:a', 'bad', 'look:<x>'] });
  assert.deepEqual(excl.excluded, ['look:a']);
  assert.equal(d.suggest(d.newDirector(), 'drop', 0.9, true, ['x'], excl, 100_000).id, 'b', 'look a is never chosen');
  // repetition: with a window of 1 it alternates; with 0 it may repeat the first choice
  const alt = d.normalizePreferences({ allowed, minSecondsBetween: 4, repeatWindow: 1 }); const t = d.newDirector();
  const first = d.suggest(t, 'drop', 0.9, true, ['x'], alt, 100_000); d.noteAction(t, first, 100_000);
  assert.notEqual(d.suggest(t, 'drop', 0.9, true, ['x'], alt, 200_000).id, first.id);
  const rep = d.normalizePreferences({ allowed: { drop: { look: ['a', 'b'] } }, minSecondsBetween: 4, repeatWindow: 0 }); const u = d.newDirector();
  const f2 = d.suggest(u, 'drop', 0.9, true, ['x'], rep, 100_000); d.noteAction(u, f2, 100_000);
  assert.equal(d.suggest(u, 'drop', 0.9, true, ['x'], rep, 200_000).id, f2.id, 'with no window it may repeat');
  assert.deepEqual(d.normalizePreferences({ locked: ['look', 'nonsense'] }).locked, ['look']);
});

console.log(`\ndirector: ${passed} passed`);
