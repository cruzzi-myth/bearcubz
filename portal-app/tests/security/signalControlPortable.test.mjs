// The portable library: manifest, backup and restore, integrity checks, and reconnecting a folder or drive.
//   node tests/security/signalControlPortable.test.mjs
import assert from 'node:assert/strict';
import * as p from '../../src/features/signal-control/lib/portable.ts';
import * as u from '../../src/features/signal-control/lib/universal.ts';
import * as v from '../../src/features/signal-control/lib/visualConfig.ts';

let passed = 0;
const test = async (name, work) => { await work(); passed += 1; console.log('PASS', name); };
const FP = (n) => String(n).padStart(64, 'c');
const NOW = '2026-12-01T12:00:00Z';
const asset = (n, over = {}) => u.normalizeAsset({ id: `ua-aaaa000${n}`, name: `Asset ${n}`, fileName: `asset${n}.gif`, mime: 'image/gif', mediaKind: 'animation', bytes: 100 * n, width: 10, height: 10, durationSec: 1, frames: 5, fingerprint: FP(n), source: { origin: 'folder', path: `Animated Media/asset${n}.gif` }, category: 'Test', addedAt: NOW, ...over });
const manifest = () => {
  const m = p.newManifest({ now: NOW, device: 'Studio Mac' });
  m.assets = [asset(1), asset(2), asset(3)];
  m.presets = [{ presetId: '017', name: 'Neon', category: 'Animations', variations: [{ fingerprint: FP(1), label: 'Original', fileName: 'asset1.gif', relativePath: 'Animated Media/asset1.gif', bytes: 100, mime: 'image/gif', active: true }] }];
  m.looks = [v.capture({ presetId: '017', fingerprint: FP(1), fx: { schema: 1, effects: [] }, overlays: [], artwork: {}, layers: [], rate: 1, loop: true, loopOverlapSec: 1, transitionType: 'crossfade', transitionSec: 1, intensity: 0.5, reactive: { sensitivity: 1, smoothing: 0.5, intensity: 0.5 }, bpm: 120, beatSync: false }, 'full', 'Dark Signal', 'vc-test0001', NOW)];
  m.banks = [v.assignSlot(v.newBank('pb-test0001', 'Peak', NOW), 0, 'vc-test0001', NOW)];
  m.fx = { global: null, saved: { 'My chain': { schema: 1, effects: [] } } };
  return m;
};

await test('a manifest round-trips, keeps relative paths and refuses anything that leaves the library folder', async () => {
  const back = p.normalizeManifest(JSON.parse(p.serializeManifest(manifest())));
  assert.equal(back.ok, true);
  assert.equal(back.manifest.assets.length, 3); assert.equal(back.manifest.looks.length, 1); assert.equal(back.manifest.banks[0].slots[0], 'vc-test0001');
  assert.equal(back.manifest.assets[0].relativePath, 'Animated Media/asset1.gif');
  const hostile = JSON.parse(p.serializeManifest(manifest()));
  hostile.assets[0].source = { origin: 'folder', path: '../../etc/passwd' };
  hostile.presets[0].variations[0].relativePath = '/Users/me/secret.gif';
  const cleaned = p.normalizeManifest(hostile);
  assert.equal(cleaned.manifest.assets.length, 2, 'the record with a path outside the folder is dropped');
  assert.equal(cleaned.manifest.presets[0].variations[0].relativePath, '', 'an absolute path is not kept');
  assert.ok(cleaned.skipped.length >= 1);
});

await test('a manifest from a newer version, or not a manifest at all, is refused with a plain message', async () => {
  assert.equal(p.normalizeManifest({ kind: p.PORTABLE_KIND, schema: 99 }).ok, false);
  assert.equal(p.normalizeManifest({ kind: 'other' }).ok, false);
  assert.equal(p.normalizeManifest(null).ok, false);
});

await test('the content digest is stable, tells one changed byte apart, and works in steps for a large file', async () => {
  const a = new Blob([new Uint8Array(20_000_000).fill(7)]);
  const b = new Uint8Array(20_000_000).fill(7); b[12_345_678] = 8;
  const da = await p.contentDigest(a);
  assert.equal(da, await p.contentDigest(a));
  assert.notEqual(da, await p.contentDigest(new Blob([b])));
  assert.notEqual(await p.contentDigest(new Blob([new Uint8Array(5)])), await p.contentDigest(new Blob([new Uint8Array(6)])));
  assert.match(da, /^[0-9a-f]{64}$/);
});

await test('a complete backup carries the media after the manifest, and reads back exactly', async () => {
  const media = [new Blob(['alpha bytes']), new Blob(['beta bytes longer'])];
  const m = manifest();
  m.digests = { [FP(1)]: await p.contentDigest(media[0]), [FP(2)]: await p.contentDigest(media[1]) };
  const blob = p.encodeBackup(m, 'complete', [{ fingerprint: FP(1), fileName: 'asset1.gif', blob: media[0] }, { fingerprint: FP(2), fileName: 'asset2.gif', blob: media[1] }]);
  const read = await p.readBackup(blob);
  assert.equal(read.ok, true); assert.equal(read.backup.kind, 'complete'); assert.equal(read.backup.files.length, 2);
  const f2 = read.backup.files[1];
  assert.equal(await blob.slice(read.backup.dataStart + f2.offset, read.backup.dataStart + f2.offset + f2.length).text(), 'beta bytes longer');
  const ok = await p.verifyBackup(blob, read.backup);
  assert.deepEqual({ checked: ok.checked, bad: ok.bad }, { checked: 2, bad: [] });
});

await test('integrity: a damaged byte in a carried file is found by name; a cut-short backup is reported, not trusted', async () => {
  const good = new Blob(['alpha bytes']);
  const m = manifest(); m.digests = { [FP(1)]: await p.contentDigest(good) };
  const damaged = new Blob(['alpha byteZ']);
  const blob = p.encodeBackup(m, 'complete', [{ fingerprint: FP(1), fileName: 'asset1.gif', blob: damaged }]);
  const read = await p.readBackup(blob);
  const verdict = await p.verifyBackup(blob, read.backup);
  assert.deepEqual(verdict.bad, ['asset1.gif']);
  const cut = blob.slice(0, blob.size - 4);
  const readCut = await p.readBackup(cut);
  assert.equal(readCut.ok, true); assert.equal(readCut.backup.files.length, 0); assert.ok(readCut.backup.skipped.some((s) => /cut short/.test(s)));
  assert.equal((await p.readBackup(new Blob(['not a backup']))).ok, false);
  assert.equal((await p.readBackup(blob.slice(0, 20))).ok, false);
});

await test('verification can be cancelled between files', async () => {
  const files = [new Blob(['a']), new Blob(['b']), new Blob(['c'])];
  const m = manifest(); m.digests = { [FP(1)]: await p.contentDigest(files[0]), [FP(2)]: await p.contentDigest(files[1]), [FP(3)]: await p.contentDigest(files[2]) };
  const blob = p.encodeBackup(m, 'complete', files.map((b, i) => ({ fingerprint: FP(i + 1), fileName: `f${i}`, blob: b })));
  const read = await p.readBackup(blob);
  let calls = 0;
  const out = await p.verifyBackup(blob, read.backup, undefined, () => ++calls > 1);
  assert.equal(out.cancelled, true); assert.equal(out.checked, 1);
});

await test('a configuration-only backup carries no media, and the estimate says what a complete one needs', async () => {
  const m = manifest();
  const config = await p.readBackup(p.encodeBackup(m, 'configuration', []));
  assert.equal(config.backup.kind, 'configuration'); assert.equal(config.backup.files.length, 0);
  const media = [{ fingerprint: FP(1), bytes: 1000 }, { fingerprint: FP(1), bytes: 1000 }, { fingerprint: FP(2), bytes: 5000 }];
  const est = p.backupEstimate(m, media, 6200);
  assert.equal(est.files, 2); assert.equal(est.bytes, 6000); assert.equal(est.enough, false, 'media plus the contents list plus a 5% margin does not fit in 6200 bytes');
  assert.equal(p.backupEstimate(m, media, 10_000_000).enough, true);
  assert.equal(p.backupEstimate(m, media, null).enough, null);
});

await test('restore preview: nothing is replaced; clashes are renamed and known files are not added again', async () => {
  const m = manifest(); m.digests = {};
  const blob = p.encodeBackup(m, 'complete', [{ fingerprint: FP(2), fileName: 'asset2.gif', blob: new Blob(['x']) }]);
  const read = await p.readBackup(blob);
  const here = { assetFingerprints: new Set([FP(1)]), lookNames: new Set(['dark signal']), bankNames: new Set(), chainNames: new Set(['my chain']), presetFingerprints: new Set([FP(1)]) };
  const pre = p.previewRestore(read.backup, here);
  assert.deepEqual(pre.assets, { added: 1, same: 1, withoutMedia: 1 }, 'asset 2 comes with its file, asset 1 is already here, asset 3 has no media in this backup');
  assert.equal(pre.looks.renamed, 1); assert.equal(pre.banks.renamed, 0); assert.equal(pre.savedChains.renamed, 1);
  assert.equal(pre.presets.sameMedia, 1); assert.equal(pre.mediaBytes, 1);
  assert.deepEqual(pre.conflicts, ['look “Dark Signal”']);
});

const wanted = (n, over = {}) => ({ assetId: `ua-aaaa000${n}`, name: `Asset ${n}`, fingerprint: FP(n), relativePath: `Animated Media/asset${n}.gif`, fileName: `asset${n}.gif`, bytes: 100 * n, ...over });
const contents = { 'Animated Media/asset1.gif': FP(1), 'New Layout/anim/asset2.gif': FP(2), 'New Layout/renamed-three.gif': FP(3), 'Animated Media/asset4.gif': FP(99) };
const fingerprintOf = async (path) => contents[path] ?? null;

await test('reconnecting a folder: same path, a moved folder and a renamed file are all found by what they are', async () => {
  const found = [{ path: 'Animated Media/asset1.gif', size: 100 }, { path: 'New Layout/anim/asset2.gif', size: 200 }, { path: 'New Layout/renamed-three.gif', size: 300 }];
  const r = await p.reconnect([wanted(1), wanted(2), wanted(3)], found, { fingerprintOf });
  assert.deepEqual(r.matched.map((m) => [m.assetId, m.how, m.path]), [['ua-aaaa0001', 'path', 'Animated Media/asset1.gif'], ['ua-aaaa0002', 'fingerprint', 'New Layout/anim/asset2.gif'], ['ua-aaaa0003', 'fingerprint', 'New Layout/renamed-three.gif']]);
  assert.equal(p.reconnectionSummary(r, 3), '3 of 3 reconnected.');
});

await test('reconnecting: a changed file, a missing file, duplicates and ambiguity are each reported, never guessed', async () => {
  const found = [{ path: 'Animated Media/asset4.gif', size: 400 }, { path: 'Copy A/five.gif', size: 500 }, { path: 'Copy B/five.gif', size: 500 }, { path: 'Other/six-a.gif', size: 600 }, { path: 'Other/six-b.gif', size: 600 }];
  const c = { 'Animated Media/asset4.gif': FP(99), 'Copy A/five.gif': FP(5), 'Copy B/five.gif': FP(5), 'Other/six-a.gif': FP(6), 'Other/six-b.gif': FP(6) };
  const r = await p.reconnect([wanted(4), wanted(5, { relativePath: '', fileName: 'five.gif' }), wanted(6, { relativePath: '', fileName: 'asset6.gif' }), wanted(7)], found, { fingerprintOf: async (path) => c[path] ?? null });
  assert.deepEqual(r.changed.map((x) => x.assetId), ['ua-aaaa0004'], 'same path, different content');
  assert.equal(r.matched.find((m) => m.assetId === 'ua-aaaa0005').path, 'Copy A/five.gif', 'identical content in two places: the one whose name matches is used');
  assert.equal(r.ambiguous.length, 1, 'two identical files and no name to choose by');
  assert.deepEqual(r.missing, ['Asset 7']);
  assert.equal(r.duplicates.length, 2);
  assert.deepEqual([...r.unresolved].sort(), ['ua-aaaa0004', 'ua-aaaa0006']);
  assert.match(p.reconnectionSummary(r, 4), /missing/);
});

await test('reconnecting uses the folder’s own manifest, and does not read files whose size cannot match', async () => {
  const reads = [];
  const found = [{ path: 'Somewhere/x.gif', size: 100 }, { path: 'Elsewhere/big.gif', size: 99_999 }];
  const r = await p.reconnect([wanted(1, { relativePath: 'Gone/asset1.gif' })], found, { manifestPaths: { 'ua-aaaa0001': 'Somewhere/x.gif' }, fingerprintOf: async (path) => { reads.push(path); return FP(1); } });
  assert.equal(r.matched[0].how, 'manifest');
  assert.deepEqual(reads, [], 'the manifest settled it without reading a file');
  const r2 = await p.reconnect([wanted(2, { relativePath: '' })], found, { fingerprintOf: async (path) => { reads.push(path); return null; } });
  assert.deepEqual(reads, [], 'no file has the size, so none is read');
  assert.equal(r2.missing.length, 1);
});

await test('the proposed folder layout names the thirteen folders and the manifest location', async () => {
  assert.equal(p.LIBRARY_FOLDERS.length, 13);
  assert.ok(p.LIBRARY_FOLDERS.includes('Atmospheric Textures') && p.LIBRARY_FOLDERS.includes('Performance Banks'));
  assert.ok(u.safeRelative(p.MANIFEST_FILE));
});

console.log(`signal control portable library: ${passed} passed`);
