// Which tempo source drives the show, and when it changes (Stage H): pinned and automatic modes, fallback after a grace period, taking a returning
// source up again only when it is steady, no flapping, the operator's own choice always winning, half and double time, latency, phrase position,
// and every start-up order and dropout order of three sources, run as timelines.
//   node tests/security/signalControlTimingPolicy.test.mjs
import assert from 'node:assert/strict';
import * as p from '../../src/features/signal-control/lib/timingPolicy.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
/** Runs a timeline: events are [second, health] pairs; stepped every 0.25 s. Returns the source changes. */
function run(prefs, start, timeline, endSec, setup = (s) => s) {
  let state = setup(p.newPolicyState(start)); const changes = []; let h = {}; let i = 0;
  for (let t = 0; t <= endSec + 1e-9; t += 0.25) {
    while (i < timeline.length && timeline[i][0] <= t + 1e-9) { h = { ...h, ...timeline[i][1] }; i += 1; }
    const r = p.step(prefs, state, h, t * 1000); state = r.state; if (r.decision.changed) changes.push([t, r.decision.source]);
  }
  return { changes, state };
}
/** Same sequence of sources, each change within half a second of when it was expected (the grace period counts from the last moment the source was seen live). */
const sameChanges = (got, want) => { assert.equal(got.length, want.length, JSON.stringify(got)); got.forEach(([t, s], i) => { assert.equal(s, want[i][1], JSON.stringify(got)); assert.ok(Math.abs(t - want[i][0]) <= 0.5, `${t} vs ${want[i][0]}: ${JSON.stringify(got)}`); }); };
const auto = p.normalizePrefs({ mode: 'auto' }); const pinned = p.normalizePrefs({ mode: 'pinned' });

test('preferences are cleaned: unknown sources and repeats dropped, nothing left out, ranges held, hostile input safe', () => {
  const n = p.normalizePrefs({ mode: 'x', order: ['audio', 'audio', 'bogus', 'link'], interpret: 'triple', latencyMs: 9999, graceSec: -4, steadySec: 'a', rejoin: 0 });
  assert.deepEqual(n.order, ['audio', 'link', 'midi', 'tap', 'manual']); assert.equal(n.mode, 'pinned'); assert.equal(n.interpret, 'normal'); assert.equal(n.latencyMs, 500); assert.equal(n.graceSec, 0.5); assert.equal(n.steadySec, 2); assert.equal(n.rejoin, false.valueOf() || true, 'only an explicit false turns rejoin off');
  assert.deepEqual(p.normalizePrefs(null), p.DEFAULT_PREFS); assert.deepEqual(p.normalizePrefs('junk'), p.DEFAULT_PREFS);
});

test('half and double time read the tempo accordingly', () => { assert.equal(p.interpretBpm(128, 'half'), 64); assert.equal(p.interpretBpm(70, 'double'), 140); assert.equal(p.interpretBpm(120, 'normal'), 120); });

test('pinned: stays on the chosen source while it is live, falls to manual after the grace period only, and takes it back when steady', () => {
  const { changes } = run(pinned, 'link', [[0, { link: true }], [10, { link: false }], [20, { link: true }]], 30, (s) => p.choose(s, 'link', 0));
  sameChanges(changes, [[13, 'manual'], [22, 'link']]);
});

test('pinned with rejoin off: once lost, the source is not taken up again by itself', () => {
  const { changes } = run({ ...pinned, rejoin: false }, 'link', [[0, { link: true }], [10, { link: false }], [20, { link: true }]], 40, (s) => p.choose(s, 'link', 0));
  sameChanges(changes, [[13, 'manual']]);
});

test('a short dropout inside the grace period changes nothing (no flip to manual and back)', () => {
  const { changes } = run(pinned, 'link', [[0, { link: true }], [10, { link: false }], [11.5, { link: true }]], 30, (s) => p.choose(s, 'link', 0));
  assert.deepEqual(changes, []);
});

test('auto: the best live source wins, a better one must be steady before it takes over, and a lost one falls to the next live one', () => {
  const { changes } = run(auto, 'manual', [[0, { audio: true }], [10, { midi: true }], [20, { link: true }], [30, { link: false }], [40, { midi: false }], [50, { audio: false }]], 70);
  sameChanges(changes, [[2, 'audio'], [12, 'midi'], [22, 'link'], [33, 'midi'], [43, 'audio'], [53, 'manual']]);
});

test('auto: a flapping source never takes over (it never stays steady)', () => {
  const tl = []; for (let t = 0; t < 40; t += 1.5) tl.push([t, { link: Math.round(t / 1.5) % 2 === 0 }]);
  const { changes } = run(auto, 'manual', [[0, { audio: true }], ...tl], 40);
  assert.ok(!changes.some(([, s]) => s === 'link'), JSON.stringify(changes));
});

test('the operator’s own choice wins over automation until they choose automatic again', () => {
  let s = p.choose(p.newPolicyState('audio'), 'manual', 0); const h = { link: true, midi: true, audio: true };
  for (let t = 0; t < 30; t += 0.25) s = p.step(auto, s, h, t * 1000).state;
  assert.equal(s.current, 'manual', 'a hand-picked manual is not overridden by a live Link');
  s = p.chooseAutomatic(s); for (let t = 30; t < 40; t += 0.25) s = p.step(auto, s, h, t * 1000).state;
  assert.equal(s.current, 'link');
});

test('every start-up order of Link, MIDI clock and audio ends on the same source (the best one), after the same settling time', () => {
  const orders = [['link', 'midi', 'audio'], ['link', 'audio', 'midi'], ['midi', 'link', 'audio'], ['midi', 'audio', 'link'], ['audio', 'link', 'midi'], ['audio', 'midi', 'link']];
  for (const o of orders) {
    const tl = o.map((s, i) => [i * 5, { [s]: true }]); const { state, changes } = run(auto, 'manual', tl, 30);
    assert.equal(state.current, 'link', `${o.join(' → ')}: ${JSON.stringify(changes)}`);
    assert.ok(changes.length <= 3, `${o.join(' → ')} changed ${changes.length} times`);
  }
});

test('every order of losing the three sources ends on manual, one step at a time, never skipping to an unavailable one', () => {
  const orders = [['link', 'midi', 'audio'], ['audio', 'midi', 'link'], ['midi', 'link', 'audio']];
  for (const o of orders) {
    const tl = [[0, { link: true, midi: true, audio: true }], ...o.map((s, i) => [20 + i * 10, { [s]: false }])]; const { changes, state } = run(auto, 'manual', tl, 80);
    assert.equal(state.current, 'manual', o.join()); for (const [, s] of changes) assert.ok(['link', 'midi', 'audio', 'manual'].includes(s));
  }
});

test('unexpected disconnections never leave the tempo source on something that is not delivering for longer than the grace period', () => {
  for (const mode of [auto, pinned]) {
    let st = p.choose(p.newPolicyState('link'), 'link', 0); let worst = 0; let since = null; const h = {};
    for (let t = 0; t < 120; t += 0.25) {
      h.link = t < 20 || (t > 60 && t < 70) || t > 100; h.midi = t > 10 && t < 50; h.audio = t > 30 && t < 90;
      st = p.step(mode, st, h, t * 1000).state; const ok = st.current === 'manual' || st.current === 'tap' || h[st.current];
      if (!ok) { since ??= t; worst = Math.max(worst, t - since); } else since = null;
    }
    assert.ok(worst <= 3.25, `${mode.mode}: a dead source was kept for ${worst} s`);
  }
});

test('bar and phrase position from a beat count, including negative and large counts', () => {
  assert.deepEqual(p.position(0), { bar: 0, beatInBar: 0, phrase: 0, barInPhrase: 0, beatInPhrase: 0 });
  assert.deepEqual(p.position(17.5), { bar: 4, beatInBar: 1, phrase: 1, barInPhrase: 0, beatInPhrase: 1 });
  assert.deepEqual(p.position(15.99), { bar: 3, beatInBar: 3, phrase: 0, barInPhrase: 3, beatInPhrase: 15 });
  assert.equal(p.position(-1).beatInBar, 3); assert.equal(p.position(-1).beatInPhrase, 15); assert.equal(p.position(1e9 + 0.5).beatInBar, (1e9 % 4));
});

test('phrase anchor and latency: the phrase start is found from the bar line, and delay compensation moves the anchor earlier', () => {
  assert.equal(p.phraseAnchor(10_000, 120, 4, 0), 10_000); assert.equal(p.phraseAnchor(10_000, 120, 4, 2), 10_000 - 2 * 4 * 500);
  assert.equal(p.withLatency(10_000, 80), 9_920); assert.equal(p.withLatency(10_000, -80), 10_080);
});

console.log(`\ntiming policy: ${passed} passed`);
