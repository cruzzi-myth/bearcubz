// Cross-device synchronization foundation, against an in-memory remote. No network, no database.
//   node tests/security/signalControlSync.test.mjs
import assert from 'node:assert/strict';
import * as s from '../../src/features/signal-control/lib/sync.ts';

let passed = 0;
const test = async (name, work) => { await work(); passed += 1; console.log('PASS', name); };
const NOW = '2026-12-01T12:00:00Z';
const rec = async (accountId, id, payload, over = {}) => ({ accountId, id, kind: 'look', version: 1, updatedAt: NOW, deviceId: 'dev-aaaa1111', deleted: false, hash: await s.hashPayload(payload), payload, ...over });
const map = (...r) => new Map(r.map((x) => [x.id, x]));

await test('the payload hash ignores key order and notices any change', async () => {
  assert.equal(await s.hashPayload({ a: 1, b: { c: [1, 2], d: 'x' } }), await s.hashPayload({ b: { d: 'x', c: [1, 2] }, a: 1 }));
  assert.notEqual(await s.hashPayload({ a: 1 }), await s.hashPayload({ a: 2 }));
});

await test('what is not synchronised: media, big records, other accounts, unknown kinds, unsafe ids', async () => {
  const ok = await rec('acct-1', 'look-1', { name: 'Dark', fingerprint: 'f'.repeat(64) });
  assert.equal(s.checkRecord(ok, 'acct-1').ok, true);
  assert.equal(s.checkRecord(ok, 'acct-2').ok, false);
  assert.equal(s.checkRecord(await rec('acct-1', 'x', { image: 'data:image/png;base64,AAAA' }), 'acct-1').ok, false);
  assert.equal(s.checkRecord(await rec('acct-1', 'x', { u: 'blob:https://x/abc' }), 'acct-1').ok, false);
  assert.equal(s.checkRecord(await rec('acct-1', 'x', { big: 'x'.repeat(70_000) }), 'acct-1').ok, false);
  assert.equal(s.checkRecord(await rec('acct-1', 'x', {}, { kind: 'video' }), 'acct-1').ok, false);
  assert.equal(s.checkRecord(await rec('acct-1', '../../x', {}), 'acct-1').ok, false);
});

await test('three-way planning: a change on one side is pushed or pulled, no change is left alone', async () => {
  const a1 = await rec('acct-1', 'a', { v: 1 }); const a2 = await rec('acct-1', 'a', { v: 2 }, { version: 2 });
  const base = new Map([['a', { version: 1, hash: a1.hash }]]);
  assert.equal(s.plan(map(a1), map(a1), base).same, 1);
  assert.deepEqual(s.plan(map(a2), map(a1), base).push.map((r) => r.id), ['a'], 'I changed it');
  assert.deepEqual(s.plan(map(a1), map(a2), base).pull.map((r) => r.id), ['a'], 'they changed it');
  assert.deepEqual(s.plan(map(a1), map(), base).push.map((r) => r.id), ['a'], 'only here');
  assert.deepEqual(s.plan(map(), map(a1), new Map()).pull.map((r) => r.id), ['a'], 'only there');
});

await test('a change on both computers is a conflict that is shown, never decided silently', async () => {
  const a1 = await rec('acct-1', 'a', { v: 1 });
  const mine = await rec('acct-1', 'a', { v: 'mine' }, { version: 2, deviceId: 'dev-mine0001' });
  const theirs = await rec('acct-1', 'a', { v: 'theirs' }, { version: 2, deviceId: 'dev-theirs01' });
  const p = s.plan(map(mine), map(theirs), new Map([['a', { version: 1, hash: a1.hash }]]));
  assert.equal(p.conflicts.length, 1); assert.equal(p.conflicts[0].why, 'both-changed'); assert.equal(p.push.length + p.pull.length, 0);
  const gone = await rec('acct-1', 'a', null, { version: 3, deleted: true });
  assert.equal(s.plan(map(mine), map(gone), new Map([['a', { version: 1, hash: a1.hash }]])).conflicts[0].why, 'changed-here-deleted-there');
  assert.equal(s.plan(map(gone), map(theirs), new Map([['a', { version: 1, hash: a1.hash }]])).conflicts[0].why, 'deleted-here-changed-there');
});

await test('resolving: keep mine, keep theirs, or keep both (the other side becomes a new record, nothing is lost)', async () => {
  const mine = await rec('acct-1', 'a', { v: 'mine' }, { version: 2 });
  const theirs = await rec('acct-1', 'a', { v: 'theirs' }, { version: 4, deviceId: 'dev-theirs01' });
  const c = { id: 'a', kind: 'look', local: mine, remote: theirs, why: 'both-changed' };
  const a = await s.resolve(c, 'keep-mine', 'dev-mine0001', NOW);
  assert.deepEqual(a.winner.payload, { v: 'mine' }); assert.equal(a.winner.version, 5, 'the new version is ahead of both');
  assert.deepEqual((await s.resolve(c, 'keep-theirs', 'dev-mine0001', NOW)).winner.payload, { v: 'theirs' });
  const both = await s.resolve(c, 'keep-both', 'dev-mine0001', NOW);
  assert.deepEqual(both.winner.payload, { v: 'mine' }); assert.deepEqual(both.copy.payload, { v: 'theirs' });
  assert.notEqual(both.copy.id, 'a'); assert.equal(s.checkRecord(both.copy, 'acct-1').ok, true);
});

await test('history keeps the last twenty versions, once each, in order', async () => {
  let h = [];
  for (let v = 1; v <= 30; v += 1) h = s.addHistory(h, await rec('acct-1', 'a', { v }, { version: v }));
  h = s.addHistory(h, await rec('acct-1', 'a', { v: 30 }, { version: 30 }));
  assert.equal(h.length, 20); assert.equal(h[0].version, 11); assert.equal(h.at(-1).version, 30);
});

await test('the status says what is going on in plain words, in a fixed order of importance', async () => {
  const base = { enabled: true, online: true, syncing: false, error: false, conflicts: 0, pending: 0 };
  assert.equal(s.statusOf({ ...base, enabled: false }).state, 'off');
  assert.match(s.statusOf({ ...base, enabled: false }).text, /stays on this computer/);
  assert.equal(s.statusOf({ ...base, error: true, conflicts: 2 }).state, 'error');
  assert.equal(s.statusOf({ ...base, conflicts: 2 }).state, 'conflicts');
  assert.equal(s.statusOf({ ...base, online: false, pending: 3 }).text, 'Offline: 3 changes will be sent when the connection returns.');
  assert.equal(s.statusOf(base).text, 'Up to date.');
});

await test('offline edits fold: several edits to one record send once, the last one', async () => {
  const q = [await rec('acct-1', 'a', { v: 1 }, { version: 2 }), await rec('acct-1', 'b', { v: 1 }), await rec('acct-1', 'a', { v: 3 }, { version: 4 })];
  const folded = s.foldQueue(q);
  assert.equal(folded.length, 2); assert.equal(folded.find((r) => r.id === 'a').version, 4);
});

await test('two computers, one account: a change made on one arrives on the other through the remote', async () => {
  const remote = new s.MockRemote();
  const a = await rec('acct-1', 'look-1', { name: 'Dark Signal' });
  assert.deepEqual((await remote.push('acct-1', [a])).accepted, ['look-1']);
  const onB = await remote.pull('acct-1');
  const p = s.plan(new Map(), onB, new Map());
  assert.equal(p.pull.length, 1); assert.deepEqual(p.pull[0].payload, { name: 'Dark Signal' });
  // B edits, A has not: a normal push and then a pull, no conflict.
  const edited = await rec('acct-1', 'look-1', { name: 'Dark Signal II' }, { version: 2, deviceId: 'dev-bbbb2222' });
  await remote.push('acct-1', [edited]);
  const p2 = s.plan(map(a), await remote.pull('acct-1'), new Map([['look-1', { version: 1, hash: a.hash }]]));
  assert.equal(p2.pull.length, 1); assert.equal(p2.conflicts.length, 0);
});

await test('account isolation: one artist can neither read nor overwrite another artist’s records, and cannot push as them', async () => {
  const remote = new s.MockRemote();
  const mine = await rec('acct-owner', 'private-look', { name: 'Owner’s private look' });
  await remote.push('acct-owner', [mine]);
  assert.equal((await remote.pull('acct-other')).size, 0, 'the other account sees nothing');
  const forged = await rec('acct-owner', 'private-look', { name: 'Overwritten' }, { version: 9 });
  const attempt = await remote.push('acct-other', [forged]);
  assert.deepEqual(attempt.accepted, []); assert.match(attempt.rejected[0].why, /another account/);
  assert.deepEqual([...(await remote.pull('acct-owner')).values()].map((r) => r.payload), [{ name: 'Owner’s private look' }], 'the owner’s record is untouched');
  assert.ok(remote.log.every((e) => e.accountId !== 'acct-other' || e.op !== 'push' || e.count === 0));
});

await test('the remote refuses an old version and a record that carries media', async () => {
  const remote = new s.MockRemote();
  await remote.push('acct-1', [await rec('acct-1', 'a', { v: 2 }, { version: 2 })]);
  assert.match((await remote.push('acct-1', [await rec('acct-1', 'a', { v: 1 }, { version: 1 })])).rejected[0].why, /newer version/);
  assert.match((await remote.push('acct-1', [await rec('acct-1', 'b', { file: 'data:video/mp4;base64,AAAA' })])).rejected[0].why, /embed a file/);
});

await test('devices are registered with a kind: workstations are independent, controllers and outputs are not', async () => {
  const remote = new s.MockRemote();
  const mk = (id, kind) => ({ deviceId: id, label: id, kind, registeredAt: NOW, lastSeenAt: NOW });
  await remote.register('acct-1', mk('dev-primary1', 'workstation')); await remote.register('acct-1', mk('dev-phone001', 'controller')); await remote.register('acct-1', mk('dev-primary1', 'workstation'));
  await remote.register('acct-2', mk('dev-other001', 'workstation'));
  assert.deepEqual(remote.devicesOf('acct-1').map((d) => d.kind).sort(), ['controller', 'workstation']);
  assert.equal(remote.devicesOf('acct-2').length, 1);
});

console.log(`signal control sync foundation: ${passed} passed`);
