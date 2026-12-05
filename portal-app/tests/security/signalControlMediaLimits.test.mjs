// Media limits, assessment, quality profiles and frame planning: one table for every import entry point.
//   node tests/security/signalControlMediaLimits.test.mjs
import assert from 'node:assert/strict';
import * as m from '../../src/features/signal-control/lib/mediaLimits.ts';
import * as u from '../../src/features/signal-control/lib/universal.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const MB = 1024 * 1024; const GB = 1024 * MB;
const env = (over = {}) => ({ freeBytes: 20 * GB, deviceMemoryGB: 8, canConvert: true, canEncodeAlpha: true, ...over });
const facts = (over = {}) => ({ mime: 'image/gif', bytes: 30 * MB, animated: true, width: 640, height: 360, frames: 100, durationSec: 4, hasAlpha: false, ...over });

test('the size ceilings are the ones the owner set', () => {
  assert.equal(m.SIZE_LIMITS.still, 50 * MB);
  assert.equal(m.SIZE_LIMITS['animated-gif'], 250 * MB);
  assert.equal(m.SIZE_LIMITS['animated-webp'], 250 * MB);
  assert.equal(m.SIZE_LIMITS.webm, 2 * GB);
  assert.equal(m.SIZE_LIMITS.mp4, 5 * GB);
  assert.equal(m.classify('video/quicktime', false), 'mp4');
  assert.equal(m.classify('image/webp', true), 'animated-webp');
  assert.equal(m.classify('image/webp', false), 'still');
  assert.equal(m.classify('application/pdf', false), null);
  for (const c of Object.keys(m.SIZE_LIMITS)) assert.ok(m.LIMIT_REASON[c].length > 20, `${c} has a reason`);
});

test('a file over its ceiling is refused with the reason and an alternative; a file under is not', () => {
  const over = m.assess(facts({ bytes: 260 * MB }), env());
  assert.equal(over.severity, 'refused');
  assert.match(over.reason, /260 MB/); assert.match(over.reason, /250 MB/);
  assert.ok(over.alternatives.some((a) => a.id === 'use-webm'));
  const video = m.assess(facts({ mime: 'video/mp4', animated: false, bytes: 6 * GB }), env());
  assert.equal(video.severity, 'refused');
  assert.ok(video.alternatives.some((a) => a.id === 'link-folder'), 'a huge video can be linked instead');
  assert.notEqual(m.assess(facts({ bytes: 250 * MB }), env()).severity, 'refused');
  assert.notEqual(m.assess(facts({ mime: 'video/mp4', animated: false, bytes: 5 * GB }), env()).severity, 'refused');
});

test('a linked video has no size limit', () => {
  const linked = m.assess(facts({ mime: 'video/mp4', animated: false, bytes: 40 * GB, linked: true }), env({ freeBytes: 1 * GB }));
  assert.notEqual(linked.severity, 'refused');
});

test('a heavy but compatible file is warned about and offered optimisation, never refused', () => {
  const a = m.assess(facts({ bytes: 200 * MB, frames: 600, width: 1920, height: 1080 }), env());
  assert.ok(['heavy', 'very-heavy'].includes(a.severity));
  assert.ok(a.warnings.length > 0);
  assert.ok(a.alternatives.some((x) => x.id === 'convert-balanced'));
  assert.ok(a.decodedBytes > 1 * GB, 'the decoded size explains why a whole-file decode was refused before');
});

test('storage and memory shortfalls are named', () => {
  const tight = m.assess(facts({ bytes: 200 * MB }), env({ freeBytes: 100 * MB }));
  assert.ok(tight.warnings.some((w) => /free/i.test(w)));
  assert.ok(tight.alternatives.some((x) => x.id === 'link-folder'));
  const small = m.assess(facts({ bytes: 200 * MB, width: 1920, height: 1080 }), env({ deviceMemoryGB: 0.5 }));
  assert.ok(small.warnings.some((w) => /peak/i.test(w)));
});

test('no converter means a plain warning and a way out, not a silent failure', () => {
  const a = m.assess(facts(), env({ canConvert: false }));
  assert.ok(a.warnings.some((w) => /cannot convert/i.test(w)));
  assert.ok(a.alternatives.some((x) => x.id === 'use-webm'));
});

test('transparency that cannot be encoded is called out', () => {
  const a = m.assess(facts({ hasAlpha: true }), env({ canEncodeAlpha: false }));
  assert.ok(a.warnings.some((w) => /transparen/i.test(w)));
});

test('profiles: the five exist, Original keeps the file, Custom is clamped', () => {
  assert.deepEqual([...m.PROFILE_IDS], ['original', 'high', 'balanced', 'performance', 'custom']);
  assert.equal(m.profileFor('original').keepOriginal, true);
  assert.equal(m.profileFor('balanced').maxSide, 1920);
  assert.equal(m.profileFor('performance').maxFps, 30);
  const wild = m.profileFor('custom', { maxSide: 999999, maxFps: -3, quantizer: 500, keepAlpha: false });
  assert.equal(wild.maxSide, 4096); assert.equal(wild.maxFps, 5); assert.equal(wild.quantizer, 63); assert.equal(wild.keepAlpha, false);
  assert.equal(m.profileFor('custom', undefined).maxSide, 1920);
  assert.equal(m.convertSettings(m.profileFor('original')).maxSide, 4096);
  assert.notEqual(m.profileTag(m.profileFor('balanced')), m.profileTag(m.profileFor('performance')));
});

test('scaling keeps the aspect ratio, never enlarges, and makes sizes even', () => {
  assert.deepEqual(m.targetSize(3840, 2160, { maxSide: 1920 }), { width: 1920, height: 1080, scaled: true });
  assert.deepEqual(m.targetSize(640, 360, { maxSide: 1920 }), { width: 640, height: 360, scaled: false });
  assert.deepEqual(m.targetSize(641, 361, { maxSide: 0 }), { width: 642, height: 362, scaled: false });
  const s = m.targetSize(1921, 1081, { maxSide: 1280 });
  assert.ok(s.width % 2 === 0 && s.height % 2 === 0 && Math.abs(1921 / 1081 - s.width / s.height) < 0.01);
});

test('a frame-rate ceiling drops frames but keeps the animation as long as it was', () => {
  const delays = Array(50).fill(20); // 50 fps, one second
  const keep = m.frameKeepPlan(delays, 30);
  const kept = keep.filter(Boolean).length;
  assert.ok(kept >= 25 && kept <= 32, `kept ${kept}`);
  assert.equal(keep[0], true);
  assert.equal(m.frameKeepPlan(delays, 0).every(Boolean), true);
  assert.equal(m.frameKeepPlan(Array(10).fill(100), 30).every(Boolean), true, 'a slow animation loses nothing');
});

test('the output-size estimate follows the source, shrinks with the profile, and is a range', () => {
  const f = { bytes: 100 * MB, width: 1920, height: 1080, frames: 300, durationSec: 12, hasAlpha: false };
  const balanced = m.estimateOutputBytes(f, m.profileFor('balanced'));
  const performance = m.estimateOutputBytes(f, m.profileFor('performance'));
  assert.ok(balanced.low > 0 && balanced.high > balanced.low);
  assert.ok(performance.high < balanced.high, 'Performance is smaller than Balanced');
  assert.equal(m.estimateOutputBytes(f, m.profileFor('original')).high, f.bytes, 'Original keeps the size');
  const alpha = m.estimateOutputBytes({ ...f, hasAlpha: true }, m.profileFor('balanced'));
  assert.ok(alpha.high > balanced.high, 'transparency costs a little more');
});

test('which animations play from a video: many frames, large, or a big file', () => {
  const heavy = (o) => m.needsPlaybackCopy({ animated: true, frames: 100, width: 640, height: 360, bytes: 1 * MB, ...o });
  assert.equal(heavy({}), false);
  assert.equal(heavy({ frames: 601 }), true);
  assert.equal(heavy({ width: 2049 }), true);
  assert.equal(heavy({ bytes: 21 * MB }), true);
  assert.equal(heavy({ animated: false, frames: 5000 }), false);
});

test('roles: reactive exists, is a picture role, and every role has a placement label', () => {
  assert.ok(u.ROLES.includes('reactive'));
  assert.equal(u.HOST_FOR_ROLE.reactive, 'L3');
  for (const role of u.ROLES) { assert.ok(u.ROLE_ACTIONS[role]); assert.ok(u.PLACE_ACTIONS[role]); assert.ok(u.ROLE_LABELS[role]); }
});

test('roles persist on a record and are cleaned when read back', () => {
  const base = { id: 'ua-roles0001', name: 'Rain', fileName: 'rain.gif', mime: 'image/gif', mediaKind: 'animation', bytes: 10, width: 4, height: 4, durationSec: 1, frames: 3, hasAlpha: true, fingerprint: 'b'.repeat(64), source: { origin: 'pool', name: `ua-${'b'.repeat(40)}.gif` }, addedAt: '2026-12-01T10:00:00Z' };
  const a = u.normalizeAsset({ ...base, roles: ['atmosphere', 'overlay', 'nonsense', 'atmosphere'] });
  assert.deepEqual(a.roles, ['atmosphere', 'overlay']);
  assert.deepEqual(u.normalizeAsset(base).roles, [], 'an older record without roles still loads');
  const used = u.rolesOf(a, new Set(['cinematic']));
  assert.deepEqual([...used].sort(), ['atmosphere', 'cinematic', 'overlay']);
});

test('a playback video is recognised as the same media for usage', () => {
  const base = { id: 'ua-play0001', name: 'Big', fileName: 'big.gif', mime: 'image/gif', mediaKind: 'animation', bytes: 10, width: 4, height: 4, durationSec: 1, frames: 3, hasAlpha: true, fingerprint: 'c'.repeat(64), source: { origin: 'pool', name: `ua-${'c'.repeat(40)}.gif` }, addedAt: '2026-12-01T10:00:00Z' };
  const a = u.normalizeAsset({ ...base, playback: { fingerprint: 'd'.repeat(64), poolName: `ua-${'d'.repeat(40)}.webm`, bytes: 5, profile: 'balanced', width: 4, height: 4, hasAlpha: true } });
  assert.equal(a.playback.profile, 'balanced');
  assert.equal(u.normalizeAsset({ ...base, playback: { fingerprint: 'nope', poolName: '../x' } }).playback, undefined, 'a bad playback record is dropped');
  const snap = { variations: [], overlayVariations: [{ assetId: 'ov1', assetName: 'Big', variationId: 'v1', fingerprint: 'd'.repeat(64) }], instances: [{ assetId: 'ov1', name: 'Big', role: 'atmosphere', where: 'now' }], configurations: [] };
  assert.equal(u.usageOf(a, snap).length, 2, 'the overlay artwork made from the playback video counts as a use of the picture');
});

console.log(`\nmedia limits: ${passed} passed`);
