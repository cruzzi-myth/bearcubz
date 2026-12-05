// Network audio, the logic (Stage L prototype): jitter, loss, reordering and duplicates measured from simulated packet streams; the playout buffer sized
// from what was measured; concealment counted; clipping and stereo balance read from sample blocks; and the USB-primary / network-secondary switching with
// fallback, return, and no flapping. Everything is simulated with a seeded generator, so the numbers are exact and repeatable. It says nothing about a real network.
//   node tests/security/signalControlNetworkAudio.test.mjs
import assert from 'node:assert/strict';
import * as n from '../../src/features/signal-control/lib/networkAudio.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
/** A stream of `count` packets 10 ms apart with a base delay, uniform jitter, a loss rate, optional bursts, and arrival ordering. */
function stream({ count = 1000, interval = 10, base = 20, jitter = 0, loss = 0, burst = null, seed = 1, spike = null } = {}) {
  const r = rng(seed); const out = [];
  for (let i = 0; i < count; i += 1) {
    if (burst && i >= burst[0] && i < burst[0] + burst[1]) continue; if (r() < loss) continue;
    const extra = (spike && i >= spike[0] && i < spike[0] + spike[1] ? spike[2] : 0) + r() * jitter;
    out.push({ seq: i, sentMs: i * interval, arrivedMs: i * interval + base + extra });
  }
  return out.sort((a, b) => a.arrivedMs - b.arrivedMs);
}

test('a clean stream has no loss, no reordering, and almost no jitter', () => {
  const s = n.analyze(stream()); assert.equal(s.lost, 0); assert.equal(s.reordered, 0); assert.equal(s.duplicates, 0); assert.ok(s.jitterMs < 0.01); assert.equal(s.received, 1000);
});

test('loss is counted from the gaps in the sequence, and a burst loss is seen as one gap', () => {
  const s = n.analyze(stream({ loss: 0.05, seed: 7 })); assert.ok(s.lossPct > 3 && s.lossPct < 7, `${s.lossPct}`); assert.equal(s.lost, s.expected - s.received);
  const b = n.analyze(stream({ burst: [400, 25] })); assert.equal(b.lost, 25); assert.ok(b.maxGapMs >= 250, `${b.maxGapMs}`);
});

test('jitter follows how much the delay varies (RFC 3550): more variation reads as more jitter, in the right range', () => {
  const lo = n.analyze(stream({ jitter: 2, seed: 3 })).jitterMs; const hi = n.analyze(stream({ jitter: 30, seed: 3 })).jitterMs;
  assert.ok(lo < hi / 4, `${lo} vs ${hi}`); assert.ok(hi > 4 && hi < 16, `uniform 0–30 ms jitter reads about 30/3 = 10: ${hi}`);
});

test('reordered and duplicated packets are recognised and do not count as loss', () => {
  const p = stream({ count: 200, jitter: 25, seed: 11 }); const s = n.analyze([...p, p[10], p[20]]);
  assert.ok(s.reordered > 0); assert.equal(s.duplicates, 2); assert.equal(s.lost, 0);
});

test('the playout delay grows with measured jitter, within a floor and a ceiling', () => {
  const d = (j) => n.playoutDelay(n.analyze(stream({ jitter: j, seed: 5 })));
  assert.ok(d(0) === n.DEFAULT_BUFFER.minMs + 0 || d(0) <= 30, `${d(0)}`); assert.ok(d(5) < d(20) && d(20) < d(60), `${d(5)} ${d(20)} ${d(60)}`);
  assert.equal(n.playoutDelay({ jitterMs: 500, maxTransitSpreadMs: 900 }), n.DEFAULT_BUFFER.maxMs); assert.equal(n.playoutDelay({ jitterMs: 0, maxTransitSpreadMs: 0 }, { ...n.DEFAULT_BUFFER, marginMs: 0 }), n.DEFAULT_BUFFER.minMs);
});

test('with the delay sized from the measured jitter, a jittery stream plays with almost no concealment; with a delay too small it does not', () => {
  for (const j of [5, 20, 40]) {
    const p = stream({ jitter: j, seed: 9 }); const st = n.analyze(p); const sized = n.playout(p, 10, n.playoutDelay(st)); const tiny = n.playout(p, 10, 2);
    assert.ok(sized.concealedPct < 2, `jitter ${j}: sized ${sized.concealedPct.toFixed(2)}% (delay ${sized.delayMs})`); assert.ok(tiny.concealedPct > sized.concealedPct, `tiny ${tiny.concealedPct.toFixed(1)}%`);
  }
});

test('packet loss is concealed, counted, and the longest run is reported; latency is transit plus delay', () => {
  const p = stream({ burst: [300, 8], base: 20, jitter: 0 }); const r = n.playout(p, 10, 30);
  assert.equal(r.concealed, 8); assert.equal(r.underruns, 8); assert.equal(r.late, 0); assert.equal(r.latencyMs, 50);
  const lossy = n.playout(stream({ loss: 0.1, seed: 4, base: 15 }), 10, 20); assert.ok(lossy.concealedPct > 6 && lossy.concealedPct < 14, `${lossy.concealedPct}`);
});

test('a sudden delay spike makes late packets concealed once, and the stream recovers after it', () => {
  const r = n.playout(stream({ spike: [500, 20, 120] }), 10, 40); assert.ok(r.late >= 10 && r.late <= 40, `${r.late}`); assert.ok(r.concealedPct < 6);
});

test('round-trip based one-way delay is half the round trip, never negative', () => { assert.equal(n.oneWayFromRoundTrip(1000, 1040), 20); assert.equal(n.oneWayFromRoundTrip(1000, 990), 0); });

test('level, clipping and stereo balance are read from sample blocks', () => {
  const sine = Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000)); const l = n.level(sine);
  assert.ok(Math.abs(l.peak - 0.5) < 0.01 && Math.abs(l.rms - 0.3536) < 0.01 && l.clipped === 0); assert.equal(n.isClipping(sine), false);
  const hot = sine.map((v) => Math.max(-1, Math.min(1, v * 4))); assert.ok(n.level(hot).clipped > 100); assert.equal(n.isClipping(hot), true);
  assert.equal(n.isClipping([0, 1, 0, 1, 0, 1]), false, 'isolated peaks at the rail are not clipping (needs a run)');
  const inter = []; for (let i = 0; i < 2000; i += 1) { inter.push(0.8 * Math.sin(i / 7), 0.1 * Math.sin(i / 7)); } const st = n.splitStereo(inter); assert.ok(st.balance < -0.6, `left heavy: ${st.balance}`);
  assert.equal(n.level([]).rms, 0);
});

const feed = (prefs, timeline, endSec, chosen = 'usb') => {
  let st = n.newInputState(chosen); const changes = []; let h = {}; let i = 0;
  for (let t = 0; t <= endSec; t += 0.25) { while (i < timeline.length && timeline[i][0] <= t) { h = { ...h, ...timeline[i][1] }; i += 1; } const r = n.stepInput(prefs, st, h, t * 1000); st = r.state; if (r.changed) changes.push([t, st.current]); }
  return { changes, st };
};
const near = (got, want) => { assert.equal(got.length, want.length, JSON.stringify(got)); got.forEach(([t, s], i) => { assert.equal(s, want[i][1], JSON.stringify(got)); assert.ok(Math.abs(t - want[i][0]) <= 0.75, `${t} vs ${want[i][0]} ${JSON.stringify(got)}`); }); };

test('USB stays the input while it is live, even when the network is also live (the primary wins)', () => {
  const { changes, st } = feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: true, network: true }]], 60); assert.equal(st.current, 'usb'); assert.deepEqual(changes, []);
});

test('USB lost: after the grace period the network is used if it is live and steady, and USB returns when it is back and steady', () => {
  near(feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: true, network: true }], [10, { usb: false }], [30, { usb: true }]], 50).changes, [[13, 'network'], [33, 'usb']]);
});

test('USB lost with no network: no input (never a dead one), and USB is taken up again when it returns', () => {
  near(feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: true }], [10, { usb: false }], [30, { usb: true }]], 50).changes, [[13, 'none'], [33, 'usb']]);
});

test('network chosen and lost: USB takes over if live; with fallback off it goes to no input instead', () => {
  near(feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: true, network: true }], [10, { network: false }]], 30, 'network').changes, [[13, 'usb']]);
  near(feed({ ...n.DEFAULT_INPUT_PREFS, fallback: false }, [[0, { usb: true, network: true }], [10, { network: false }]], 30, 'network').changes, [[13, 'none']]);
});

test('a flapping network never takes over from a quiet USB for more than it stays steady, and a dropout inside the grace period changes nothing', () => {
  const tl = []; for (let t = 0; t < 60; t += 2) tl.push([t, { network: Math.round(t / 2) % 2 === 0 }]);
  const flap = feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: false }], ...tl], 60); assert.ok(flap.changes.filter(([, s]) => s === 'network').length === 0, JSON.stringify(flap.changes));
  assert.deepEqual(feed(n.DEFAULT_INPUT_PREFS, [[0, { usb: true }], [10, { usb: false }], [11.5, { usb: true }]], 30).changes, []);
});

test('an input that stops delivering is never kept longer than the grace period, for any order of failures', () => {
  let st = n.newInputState('usb'); let worst = 0; let since = null; const h = {};
  for (let t = 0; t < 200; t += 0.25) {
    h.usb = t < 20 || (t > 60 && t < 80) || t > 150; h.network = t > 10 && t < 70 || (t > 100 && t < 140);
    st = n.stepInput(n.DEFAULT_INPUT_PREFS, st, h, t * 1000).state; const ok = st.current !== 'none' && h[st.current];
    if (st.current !== 'none' && !ok) { since ??= t; worst = Math.max(worst, t - since); } else since = null;
  }
  assert.ok(worst <= 3.25, `${worst}`);
});

console.log(`\nnetwork audio logic: ${passed} passed`);
