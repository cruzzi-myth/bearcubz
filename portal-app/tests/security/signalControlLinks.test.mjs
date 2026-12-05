// Temporary file links are released only when the library has retired them AND no player holds them; and recovery
// treats the start of a clip as a real position. node tests/security/signalControlLinks.test.mjs
import assert from 'node:assert/strict';
import { LinkLeases } from '../../src/features/signal-control/lib/linkLeases.ts';
import { resumePosition } from '../../src/features/signal-control/lib/loopPlan.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const make = () => {
  const revoked = []; const queue = [];
  const leases = new LinkLeases((u) => revoked.push(u), (work) => queue.push(work));
  return { leases, revoked, run: () => { while (queue.length) queue.shift()(); } };
};

test('a retired link that a player holds is not released, however long it is', () => {
  const { leases, revoked, run } = make();
  leases.hold('blob:a'); leases.retire('blob:a'); run(); run();
  assert.deepEqual(revoked, []);
  assert.deepEqual(leases.counts(), { held: 1, retiredButHeld: 1, awaitingRelease: 0 });
});
test('it is released once, when the last holder lets go', () => {
  const { leases, revoked, run } = make();
  leases.hold('blob:a'); leases.hold('blob:a'); leases.retire('blob:a');
  leases.drop('blob:a'); run(); assert.deepEqual(revoked, []);
  leases.drop('blob:a'); run(); assert.deepEqual(revoked, ['blob:a']);
  leases.drop('blob:a'); leases.retire('blob:z'); run();
  assert.deepEqual(revoked, ['blob:a', 'blob:z']);
  assert.deepEqual(leases.counts(), { held: 0, retiredButHeld: 0, awaitingRelease: 0 });
});
test('a link nobody holds is released right after the current task, not after a delay', () => {
  const { leases, revoked, run } = make();
  leases.retire('blob:a'); assert.deepEqual(revoked, []);
  run(); assert.deepEqual(revoked, ['blob:a']);
});
test('a player that takes the link in the same turn as it was retired keeps it', () => {
  const { leases, revoked, run } = make();
  leases.retire('blob:a'); leases.hold('blob:a'); run();
  assert.deepEqual(revoked, []);
  leases.drop('blob:a'); run(); assert.deepEqual(revoked, ['blob:a']);
});
test('a link still handed out by the library is never released by players letting go', () => {
  const { leases, revoked, run } = make();
  leases.hold('blob:a'); leases.drop('blob:a'); run();
  assert.deepEqual(revoked, []);
});
test('addresses that are not local links are left alone', () => {
  const { leases, revoked, run } = make();
  leases.hold('https://example.invalid/v.mp4'); leases.retire('https://example.invalid/v.mp4'); run();
  assert.deepEqual(revoked, []);
});
test('closing the window releases what was retired, even if held', () => {
  const { leases, revoked } = make();
  leases.hold('blob:a'); leases.retire('blob:a'); leases.releaseAll();
  assert.deepEqual(revoked, ['blob:a']);
});

test('recovery: the start of a clip is a position, not a missing value', () => {
  assert.equal(resumePosition({ currentTime: 0, readyState: 1, lastSeen: 44.08, durationSec: 44.1, looping: true }), 0);
});
test('recovery: an element that was reset says nothing about where it was, so the last seen position is used', () => {
  assert.equal(resumePosition({ currentTime: 0, readyState: 0, lastSeen: 3.6, durationSec: 12, looping: true }), 3.6);
});
test('recovery: a position in mid-clip is kept', () => {
  assert.equal(resumePosition({ currentTime: 17.25, readyState: 2, lastSeen: 17, durationSec: 44.1, looping: true }), 17.25);
});
test('recovery: a looping clip never resumes at its end', () => {
  assert.equal(resumePosition({ currentTime: 44.08, readyState: 1, lastSeen: 44.08, durationSec: 44.1, looping: true }), 0);
  assert.equal(resumePosition({ currentTime: 0, readyState: 0, lastSeen: 44.08, durationSec: 44.1, looping: true }), 0);
});
test('recovery: a clip that does not loop may resume near its end', () => {
  assert.equal(resumePosition({ currentTime: 11.95, readyState: 2, lastSeen: 11.9, durationSec: 12, looping: false }), 11.95);
});
test('recovery: unknown or impossible values start from the beginning', () => {
  assert.equal(resumePosition({ currentTime: Number.NaN, readyState: 2, lastSeen: -1, durationSec: Number.NaN, looping: true }), 0);
});
console.log(`${passed} passed, 0 failed`);
