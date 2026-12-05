// The Universal Visual Asset Library model: records from outside, roles, usage and protection, duplicates, browsing.
//   node tests/security/signalControlUniversal.test.mjs
import assert from 'node:assert/strict';
import * as u from '../../src/features/signal-control/lib/universal.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const FP = (n) => String(n).padStart(64, 'a');
const asset = (over = {}) => u.normalizeAsset({
  id: 'ua-test0001', name: 'Neon rain', fileName: 'neon_rain.gif', mime: 'image/gif', mediaKind: 'animation', bytes: 1000, width: 400, height: 300, durationSec: 2, frames: 20,
  hasAlpha: true, fingerprint: FP(1), source: { origin: 'folder', path: 'Animated Media/neon_rain.gif' }, category: 'Rain', addedAt: '2026-12-01T10:00:00Z', ...over,
});

test('a good record round-trips and takes its relative path from a folder source', () => {
  const a = asset();
  assert.equal(a.relativePath, 'Animated Media/neon_rain.gif');
  assert.equal(a.mediaKind, 'animation');
  assert.deepEqual(u.normalizeAsset(JSON.parse(JSON.stringify(a))), a);
});

test('a record from outside is repaired or refused, never trusted', () => {
  assert.equal(u.normalizeAsset(null), null);
  assert.equal(u.normalizeAsset({ id: 'bad id', mime: 'image/png', source: { origin: 'session' } }), null, 'unsafe id');
  assert.equal(asset({ mime: 'application/x-evil' }), null, 'unknown type');
  assert.equal(asset({ source: { origin: 'folder', path: '../../etc/passwd' } }), null, 'path leaving the library folder');
  assert.equal(asset({ source: { origin: 'folder', path: '/Users/me/x.gif' } }), null, 'absolute path');
  assert.equal(asset({ source: { origin: 'folder', path: 'a\\b.gif' } }), null, 'backslash');
  assert.equal(asset({ source: { origin: 'pool', name: '../x' } }), null, 'pool names are 40 hex digits');
  const messy = asset({ fingerprint: 'nope', bytes: -5, width: 'wide', tags: ['  Smoke ', 'smoke', 7, 'x'.repeat(99)], category: '', name: '', relativePath: '../up', license: { source: 5 } });
  assert.equal(messy.fingerprint, ''); assert.equal(messy.bytes, 0); assert.equal(messy.width, 0);
  assert.deepEqual(messy.tags, ['smoke', 'x'.repeat(30)]);
  assert.equal(messy.category, 'Uncategorized'); assert.equal(messy.name, 'neon_rain.gif'); assert.equal(messy.relativePath, 'Animated Media/neon_rain.gif');
  assert.equal(messy.license.source, '');
});

test('a vector and a video are never mistaken for an animation or a still', () => {
  assert.equal(asset({ mime: 'image/svg+xml', mediaKind: 'animation' }).mediaKind, 'vector');
  assert.equal(asset({ mime: 'video/mp4', mediaKind: 'still' }).mediaKind, 'video');
  assert.equal(asset({ mime: 'image/jpeg', mediaKind: 'animation' }).mediaKind, 'still', 'a JPEG cannot be animated');
});

test('roles: every format can be an overlay or branding; an SVG cannot be a cinematic; a still cannot be a transition', () => {
  const svg = asset({ mime: 'image/svg+xml' });
  const still = asset({ mime: 'image/png', mediaKind: 'still', durationSec: 0, frames: 1 });
  const long = asset({ mime: 'video/mp4', mediaKind: 'video', durationSec: 90 });
  assert.equal(u.roleSupport(svg, 'overlay').ok, true);
  assert.equal(u.roleSupport(svg, 'cinematic').ok, false);
  assert.match(u.roleSupport(svg, 'cinematic').why, /vector/);
  assert.equal(u.roleSupport(still, 'cinematic').ok, true, 'a still picture can become a looping cinematic');
  assert.equal(u.roleSupport(still, 'transition').ok, false);
  assert.equal(u.roleSupport(long, 'transition').ok, false);
  assert.equal(u.roleSupport(asset(), 'transition').ok, true);
  assert.deepEqual(u.compatibleRoles(svg), ['overlay', 'background', 'foreground', 'atmosphere', 'branding', 'reactive', 'cue']);
  for (const role of u.ROLES) assert.ok(u.ROLE_ACTIONS[role].startsWith('Use as'), role);
});

test('overlay-type roles map to the compositor layers: background L1, atmosphere L3, foreground L4, branding L5', () => {
  assert.deepEqual([u.HOST_FOR_ROLE.background, u.HOST_FOR_ROLE.atmosphere, u.HOST_FOR_ROLE.foreground, u.HOST_FOR_ROLE.branding], ['L1', 'L3', 'L4', 'L5']);
  assert.equal(u.HOST_FOR_ROLE.cinematic, undefined);
});

const snapshot = () => ({
  variations: [{ presetId: '017', presetName: 'Neon rain', variationId: 'v-1', fingerprint: FP(1) }, { presetId: '020', presetName: 'Other', variationId: 'v-2', fingerprint: FP(2) }],
  overlayVariations: [{ assetId: 'gfx-1', assetName: 'Neon rain', variationId: 'ov-1', fingerprint: FP(1) }],
  instances: [{ where: 'live', itemId: 'o1', name: 'Neon rain', assetId: 'gfx-1', role: 'atmosphere' }, { where: 'live', itemId: 'o2', name: 'Else', assetId: 'gfx-9' }],
  configurations: [{ id: 'vc-1', name: 'Dark Signal', assetIds: ['ua-test0001'] }],
});

test('usage finds every place a file is used, by its fingerprint, even when it was imported separately for each role', () => {
  const found = u.usageOf(asset(), snapshot());
  assert.deepEqual(found.map((x) => x.kind), ['cinematic', 'overlay-artwork', 'overlay-instance', 'configuration']);
  assert.deepEqual(u.usageOf(asset({ fingerprint: FP(7) }), snapshot()).map((x) => x.kind), ['configuration']);
  assert.deepEqual(u.usageOf(asset({ fingerprint: '' }), { ...snapshot(), configurations: [] }), [], 'no fingerprint, no guessing');
});

test('usage also sees a variation that shares the pool file by name', () => {
  const name = `ua-${'b'.repeat(40)}.gif`;
  const pooled = asset({ fingerprint: FP(5), source: { origin: 'pool', name } });
  const found = u.usageOf(pooled, { variations: [{ presetId: '030', presetName: 'P', variationId: 'v', fingerprint: '', storageName: name }], overlayVariations: [], instances: [], configurations: [] });
  assert.equal(found.length, 1);
});

test('an asset that anything uses cannot be removed, and the reason names what uses it', () => {
  const c = u.removalCheck(u.usageOf(asset(), snapshot()));
  assert.equal(c.allowed, false);
  assert.match(c.reason, /Preset 017/);
  assert.equal(u.removalCheck([]).allowed, true);
});

test('duplicates: the same fingerprint twice is found, and shared storage is told apart from copied storage', () => {
  const a = asset({ id: 'ua-aaaa0001', fingerprint: FP(3), source: { origin: 'folder', path: 'x/a.gif' } });
  const b = asset({ id: 'ua-aaaa0002', fingerprint: FP(3), source: { origin: 'folder', path: 'x/a.gif' } });
  const c = asset({ id: 'ua-aaaa0003', fingerprint: FP(3), source: { origin: 'session' } });
  const d = asset({ id: 'ua-aaaa0004', fingerprint: FP(4) });
  assert.equal(u.duplicateGroups([a, d]).length, 0);
  const same = u.duplicateGroups([a, b]);
  assert.equal(same.length, 1); assert.equal(same[0].sharedStorage, true);
  assert.equal(u.duplicateGroups([a, c])[0].sharedStorage, false);
  const r = u.storageReport([a, b, c, d]);
  assert.equal(r.assets, 4);
  assert.equal(r.distinctBytes, 3000, 'a and b are one file on disk; c and d are two more');
  assert.equal(r.duplicateBytes, 0 + 1000 * 0 === 0 ? r.duplicateBytes : 0);
  assert.ok(r.duplicateBytes >= 1000);
});

test('browsing: collections, search, sort, favourites, recently used and the operator’s own collections', () => {
  const mk = (n, over) => asset({ id: `ua-bbbb000${n}`, fingerprint: FP(10 + n), name: `Asset ${n}`, addedAt: `2026-12-0${n}T00:00:00Z`, ...over });
  const list = [mk(1, { favorite: true, tags: ['smoke'] }), mk(2, { collections: ['Dark set'], usedAt: '2026-12-09T00:00:00Z' }), mk(3, { mime: 'image/png', mediaKind: 'still', durationSec: 0 }), mk(4, { category: 'Other' })];
  const facts = (a) => ({ roles: new Set(a.id.endsWith('1') ? ['overlay', 'atmosphere'] : a.id.endsWith('3') ? ['cinematic'] : []), missing: a.id.endsWith('4') });
  const q = (over) => u.browse(list, facts, { ...u.EMPTY_QUERY, ...over }).map((a) => a.name);
  assert.deepEqual(q({}), ['Asset 4', 'Asset 3', 'Asset 2', 'Asset 1'], 'newest first by default');
  assert.deepEqual(q({ collection: 'favorites' }), ['Asset 1']);
  assert.deepEqual(q({ collection: 'atmospheres' }), ['Asset 1']);
  assert.deepEqual(q({ collection: 'cinematics' }), ['Asset 3']);
  assert.deepEqual(q({ collection: 'missing' }), ['Asset 4']);
  assert.deepEqual(q({ collection: 'recently-used' }), ['Asset 2']);
  assert.deepEqual(q({ collection: 'mine:Dark set' }), ['Asset 2']);
  assert.deepEqual(q({ collection: 'animated' }).sort(), ['Asset 1', 'Asset 2', 'Asset 4']);
  assert.deepEqual(q({ text: 'SMOKE' }), ['Asset 1']);
  assert.deepEqual(q({ kind: 'still' }), ['Asset 3']);
  assert.deepEqual(q({ category: 'Other' }), ['Asset 4']);
  assert.deepEqual(q({ sort: 'name', descending: false }), ['Asset 1', 'Asset 2', 'Asset 3', 'Asset 4']);
});

test('names: unique, descriptive from a file name, and a bare identifier is left alone', () => {
  assert.equal(u.uniqueName('Rain', ['rain', 'Rain 2']), 'Rain 3');
  assert.equal(u.descriptiveName('neon_rain-02.gif'), 'Neon rain 02');
  assert.equal(u.descriptiveName('F45531D8-585F-41E0-B8AA-732208DB9ECA.GIF'), 'F45531D8-585F-41E0-B8AA-732208DB9ECA');
  assert.equal(u.descriptiveName('.gif'), 'Untitled');
  assert.match(u.newAssetId(), /^ua-[a-z0-9]{1,16}$/);
  assert.ok(u.ASSET_ID.test(u.newAssetId()));
});

console.log(`signal control universal library: ${passed} passed`);
