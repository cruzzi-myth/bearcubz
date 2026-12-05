// The asset manager's logic: preset numbers and names, variations, loop settings, finding moved files, and the library
// manifest (what it will and will not accept). Runs without a browser.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, report } from './runner.mjs';

/** These modules import one another, so they are bundled (the shared runner only transpiles single files). */
async function bundle(relative) {
  const entry = new URL(`../../src/features/signal-control/${relative}`, import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), 'sc-lib-')), 'module.mjs');
  writeFileSync(out, execFileSync('npx', ['--yes', 'esbuild', entry, '--bundle', '--format=esm'], { encoding: 'utf8' }));
  return import(pathToFileURL(out).href);
}
const L = await bundle('lib/assetLibrary.ts');
const loopPlan = await bundle('lib/loopPlan.ts');

const print = 'a'.repeat(64);
const variation = (over = {}) => ({ id: 'v-aaaaaaaa-1111', label: 'Night take', source: { kind: 'file' }, fileName: 'night.mov', mimeType: 'video/quicktime', bytes: 1000, fingerprint: print, durationSec: 60, width: 1920, height: 1080, verification: 'operator', notes: [], loop: { mode: 'default', overlapSec: 1.5 }, addedAt: '2026-11-30T00:00:00Z', ...over });
const entry = (over = {}) => ({ presetId: '017', custom: true, name: 'Added', variations: [], activeId: null, loop: { mode: 'default', overlapSec: 1.5 }, ...over });

// ---- preset numbers and names
assert('the first added preset follows the sixteen official ones', L.nextPresetId(Array.from({ length: 16 }, (_, i) => String(i + 1).padStart(3, '0')), 0) === '017');
assert('a deleted preset’s number is not handed out again', L.nextPresetId(['001', '015', '016'], 21) === '022');
assert('numbering stops at 999 instead of inventing a four-digit number', L.nextPresetId(['999'], 0) === null && L.nextPresetId(['001'], 999) === null);
assert('duplicates get readable, unique names', L.copyPresetName('Submerged', []) === 'Submerged copy' && L.copyPresetName('Submerged', ['submerged copy']) === 'Submerged copy 2' && L.copyPresetName('Submerged copy 2', ['Submerged copy', 'Submerged copy 2']) === 'Submerged copy 3');
assert('a long name still fits the limit with its suffix', L.copyPresetName('x'.repeat(40), []).length === 40 && L.copyPresetName('x'.repeat(40), []).endsWith(' copy'));
assert('an official preset with nothing changed needs no stored record', L.isBlankEntry(L.emptyEntry('003')) && !L.isBlankEntry({ ...L.emptyEntry('003'), name: 'Mine' }) && !L.isBlankEntry(L.emptyEntry('017', true)));

// ---- variations
const three = entry({ variations: [variation(), variation({ id: 'v-bbbbbbbb-2222', label: 'B' }), variation({ id: 'v-cccccccc-3333', label: 'C' })], activeId: 'v-bbbbbbbb-2222' });
assert('variations can be reordered, and not past either end', L.moveVariation(three, 'v-cccccccc-3333', -1).variations.map((v) => v.label).join() === 'Night take,C,B' && L.moveVariation(three, 'v-aaaaaaaa-1111', -1) === three && L.moveVariation(three, 'v-cccccccc-3333', 1) === three);
assert('reordering never changes which one is on air', L.moveVariation(three, 'v-bbbbbbbb-2222', 1).activeId === 'v-bbbbbbbb-2222');
assert('removing the on-air variation returns to the original; it never picks another by itself', L.withoutVariation(three, 'v-bbbbbbbb-2222').activeId === null && L.withoutVariation(three, 'v-aaaaaaaa-1111').activeId === 'v-bbbbbbbb-2222');

// ---- loop settings
const context = { presetOverlapSec: 1.5, presetNative: false, operatorLoop: true };
assert('the default loop is whatever the preset prescribes', JSON.stringify(L.effectiveLoop({ mode: 'default', overlapSec: 4 }, context)) === JSON.stringify({ loop: true, overlapSec: 1.5, nativeLoop: false }));
assert('a variation can have its own overlap or a straight cut', L.effectiveLoop({ mode: 'crossfade', overlapSec: 3 }, context).overlapSec === 3 && L.effectiveLoop({ mode: 'native', overlapSec: 3 }, context).nativeLoop === true);
assert('“play once” wins over the loop switch; the switch still stops the others looping', L.effectiveLoop({ mode: 'once', overlapSec: 1 }, context).loop === false && L.effectiveLoop({ mode: 'default', overlapSec: 1 }, { ...context, operatorLoop: false }).loop === false);
assert('an overlap longer than a third of the clip is shortened by the player, not rejected', loopPlan.effectiveOverlap(6, 10) === 2);
assert('loop values from outside are clamped', L.normalizeLoop({ mode: 'sideways', overlapSec: 99 }).mode === 'default' && L.normalizeLoop({ mode: 'crossfade', overlapSec: 99 }).overlapSec === 10 && L.normalizeLoop({ mode: 'crossfade', overlapSec: -4 }).overlapSec === 0);

// ---- what a stored or imported record may contain
const bad = (source) => L.normalizeVariation(variation({ source })) === null;
assert('a folder source must be a relative path to a video inside the folder', bad({ kind: 'folder', path: '../outside.mp4' }) && bad({ kind: 'folder', path: '/Users/someone/a.mp4' }) && bad({ kind: 'folder', path: 'file:///a.mp4' }) && bad({ kind: 'folder', path: 'notes.txt' }) && !bad({ kind: 'folder', path: 'loops/a.mov' }));
assert('a cloud source can only name a video in the private bucket layout', bad({ kind: 'cloud', path: 'https://example.com/a.mp4' }) && bad({ kind: 'cloud', path: 'presets/016/../../a.mp4' }) && bad({ kind: 'cloud', path: 'other/016/a.mp4' }) && bad({ kind: 'cloud', path: 'presets/016/a.exe' }) && !bad({ kind: 'cloud', path: 'presets/016/video-v1.mp4' }));
assert('a copy name cannot reach outside private storage', bad({ kind: 'copy', storageName: '../x' }) && bad({ kind: 'copy', storageName: 'a/b' }) && !bad({ kind: 'copy', storageName: 'v-abc.media' }));
assert('unknown source kinds and bad ids are dropped', bad({ kind: 'url', path: 'https://example.com' }) && L.normalizeVariation(variation({ id: '../../x' })) === null);
assert('a file name never keeps a path', L.normalizeVariation(variation({ fileName: '/Users/someone/Movies/secret.mov' })).fileName === 'secret.mov' && L.normalizeVariation(variation({ fileName: 'C:\\Users\\x\\a.mp4' })).fileName === 'a.mp4');
assert('a preset keeps at most 30 variations, without repeats', L.normalizeEntry(entry({ variations: Array.from({ length: 50 }, (_, i) => variation({ id: `v-${String(i).padStart(8, '0')}` })) })).variations.length === 30 && L.normalizeEntry(entry({ variations: [variation(), variation()] })).variations.length === 1);
assert('an active id that matches nothing is cleared', L.normalizeEntry(entry({ activeId: 'v-nothing-here' })).activeId === null);
assert('preset numbers outside 001–999 are refused', L.normalizeEntry(entry({ presetId: '000' })) === null && L.normalizeEntry(entry({ presetId: '16' })) === null && L.normalizeEntry(entry({ presetId: '1000' })) === null);

// ---- finding moved files again
const reads = [];
const prints = { 'moved/night.mov': print, 'other/same-size.mov': 'b'.repeat(64), 'dup/night copy.mov': print };
const matches = await L.matchByContent(
  [{ key: 'one', bytes: 1000, fingerprint: print }, { key: 'two', bytes: 1000, fingerprint: 'c'.repeat(64) }, { key: 'cloudish', bytes: 1000, fingerprint: '' }],
  [{ path: 'wrong-size.mov', size: 999 }, { path: 'other/same-size.mov', size: 1000 }, { path: 'moved/night.mov', size: 1000 }, { path: 'dup/night copy.mov', size: 1000 }],
  async (path) => { reads.push(path); return prints[path] ?? null; },
);
assert('a moved file is found by size and fingerprint, whatever its name or folder', matches.one === 'moved/night.mov');
assert('a same-sized different file is never accepted, and nothing is matched without a fingerprint', !matches.two && !matches.cloudish);
assert('only same-sized files are read, each at most once', !reads.includes('wrong-size.mov') && new Set(reads).size === reads.length);

// ---- the library manifest
const library = [entry({ variations: [variation({ source: { kind: 'folder', path: 'loops/night.mov' } })], activeId: 'v-aaaaaaaa-1111' }), { ...L.emptyEntry('003'), name: 'My Hyperdrive' }];
const png = 'data:image/png;base64,iVBORw0KGgo=';
const text = L.serializeLibrary(library, { '016': { intensity: 0.4 } }, { '016': png, 'var-v-aaaaaaaa-1111': png }, '2026-11-30T00:00:00Z');
const back = L.parseLibraryFile(text);
assert('a library survives export and import unchanged', back.ok && back.skipped.length === 0 && back.file.presets.length === 2 && back.file.presets[0].presetId === '003' && back.file.presets[1].activeId === 'v-aaaaaaaa-1111' && back.file.presets[1].variations[0].source.path === 'loops/night.mov' && back.file.looks['016'].intensity === 0.4 && Object.keys(back.file.artwork).length === 2);
assert('the manifest holds no absolute path and no file handle', !/\/Users\/|"handle"|blob:|file:\/\//.test(text));
const hostile = JSON.parse(text);
hostile.presets.push({ presetId: '018', custom: true, name: 'x', variations: [variation({ source: { kind: 'folder', path: '../../etc/passwd.mp4' } })] }, { presetId: 'abc' }, { presetId: '018', custom: true });
hostile.artwork = { '017': 'data:image/svg+xml;base64,PHN2Zz4=', '../x': png, '018': 'https://example.com/a.png' };
const filtered = L.parseLibraryFile(JSON.stringify(hostile));
assert('unsafe variations, bad numbers and repeats are skipped and reported', filtered.ok && filtered.file.presets.length === 3 && filtered.file.presets.find((p) => p.presetId === '018').variations.length === 0 && filtered.skipped.length >= 3);
assert('only small JPEG, PNG or WebP artwork under a safe key is accepted', filtered.ok && Object.keys(filtered.file.artwork).length === 0);
const refused = (value) => L.parseLibraryFile(value).ok === false;
assert('other files, newer versions, oversized libraries and non-JSON are refused', refused('not json') && refused('{"kind":"signal-control.fx-rack","schema":1}') && refused(JSON.stringify({ ...JSON.parse(text), schema: 2 })) && refused(JSON.stringify({ ...JSON.parse(text), presets: Array(1000).fill(entry()) })));
const hundred = Array.from({ length: 120 }, (_, i) => entry({ presetId: String(i + 16).padStart(3, '0'), name: `Preset ${i + 16}`, variations: [variation({ id: `v-${String(i).padStart(8, '0')}` }), variation({ id: `v-b${String(i).padStart(8, '0')}` })] }));
const big = L.parseLibraryFile(L.serializeLibrary(hundred, {}, {}, 'now'));
assert('120 added presets with two videos each round-trip intact', big.ok && big.file.presets.length === 120 && big.file.presets.every((p) => p.variations.length === 2));

report('signalControlLibrary');
