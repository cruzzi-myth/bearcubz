// The preset library as it grows: official numbers, numbers the operator chooses, order, categories, finding presets,
// and what happens to a library saved before Neo Tokyo became official.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, report } from './runner.mjs';

/** These modules import one another, so they are bundled (the shared runner only transpiles single files). */
async function bundle(relative) {
  const entry = new URL(`../../src/features/signal-control/${relative}`, import.meta.url).pathname;
  const out = join(mkdtempSync(join(tmpdir(), 'sc-presets-')), 'module.mjs');
  writeFileSync(out, execFileSync('npx', ['--yes', 'esbuild', entry, '--bundle', '--format=esm'], { encoding: 'utf8' }));
  return import(pathToFileURL(out).href);
}
const L = await bundle('lib/assetLibrary.ts');
const F = await bundle('lib/presetFilter.ts');
const { CATALOG, officialRecord } = await bundle('registry/catalog.ts');
const official = CATALOG.map((p) => p.id);

assert('official numbers are 001–016; 017 upward is free', officialRecord('016').name === 'Neo Tokyo' && officialRecord('001').master === null && officialRecord('017') === null);

// ---- choosing a number
const ask = (requested, existing = official, highWater = 16) => L.checkNewPresetId(requested, existing, highWater);
assert('SC-017 can be chosen', ask('17').ok && ask('17').id === '017' && ask('017').reused === false);
assert('any free number up to 999 can be chosen: there is no fixed preset limit', ask('250').ok && ask('999').ok && L.MAX_PRESETS === 999);
assert('official numbers are refused', ['1', '015', '016'].every((n) => !ask(n).ok && /official/.test(ask(n).error)));
assert('a number in use is refused', !ask('017', [...official, '017']).ok);
assert('nonsense is refused', ['', '0', '000', '1000', '-3', '1.5', 'abc'].every((n) => !ask(n).ok));
assert('a number a deleted preset had is allowed, and flagged', ask('018', official, 20).ok && ask('018', official, 20).reused === true);

// ---- order of added presets
const places = L.reorderAdded(['017', '018', '019'], '019', -1, 17);
assert('moving a preset up swaps it with its neighbour', places['019'] === 18 && places['018'] === 19 && places['017'] === 17);
assert('moving past either end changes nothing', L.reorderAdded(['017'], '017', -1, 17) === null && L.reorderAdded(['017', '018'], '018', 1, 17) === null && L.reorderAdded(['017'], '999', 1, 17) === null);

// ---- records
const base = { variations: [], activeId: null, loop: { mode: 'default', overlapSec: 1.5 } };
const added = L.normalizeEntry({ ...base, presetId: '017', custom: true, name: 'Night Drive', category: '  Club  ', order: 18 });
assert('category and order are kept', added.category === 'Club' && added.order === 18);
assert('a bad order or category is dropped', ['x', -1, 0, 2.5, 1000].every((order) => L.normalizeEntry({ ...base, presetId: '017', custom: true, order }).order === undefined) && L.normalizeEntry({ ...base, presetId: '017', custom: true, category: 5 }).category === undefined);
assert('an official preset can be categorised but never reordered', L.normalizeEntry({ ...base, presetId: '003', category: 'Peak', order: 40 }).order === undefined && !L.isBlankEntry(L.normalizeEntry({ ...base, presetId: '003', category: 'Peak' })));
const png = 'data:image/png;base64,iVBORw0KGgo=';
const restored = L.parseLibraryFile(L.serializeLibrary([added], {}, { '017': png }, '2026-11-30T00:00:00Z'));
assert('number, name, category, order and thumbnail survive export and restore', restored.ok && restored.file.presets[0].presetId === '017' && restored.file.presets[0].name === 'Night Drive' && restored.file.presets[0].category === 'Club' && restored.file.presets[0].order === 18 && restored.file.artwork['017'] === png);
assert('a library of 200 added presets restores whole', (() => { const many = Array.from({ length: 200 }, (_, i) => L.normalizeEntry({ ...base, presetId: String(17 + i).padStart(3, '0'), custom: true, name: `Preset ${i}` })); const back = L.parseLibraryFile(L.serializeLibrary(many, {}, {}, '')); return back.ok && back.file.presets.length === 200 && back.skipped.length === 0; })());

// ---- a library saved when Neo Tokyo was an added preset
const MASTER = officialRecord('016').master.fingerprint;
const squadron = (over = {}) => ({ id: 'v-bbf74e52-6a54', label: 'SQUADRON', source: { kind: 'folder', path: 'NEO TOKYO/neotokyo.mov' }, fileName: 'neotokyo.mov', bytes: 66112372, fingerprint: MASTER, durationSec: 44.1, width: 1934, height: 1080, verification: 'operator', ...over });
const old = (variations, activeId = variations[0]?.id ?? null) => L.normalizeEntry({ ...base, presetId: '016', custom: true, name: 'Neo Tokyo', variations, activeId });
const folded = old([squadron()]);
assert('it becomes the official preset: not "added", official name, nothing lost', folded.custom === false && folded.name === undefined);
assert('its show-folder SQUADRON becomes variation 001, listed once', folded.variations.length === 0 && folded.activeId === null);
assert('a copy the operator made is kept, and stays in use', old([squadron({ source: { kind: 'copy', storageName: 'copy-1.mov' } })]).variations.length === 1);
assert('a different video, or the same one under another name, is kept', old([squadron({ fingerprint: 'a'.repeat(64) })]).variations.length === 1 && old([squadron({ label: 'ALT CUT' })]).variations.length === 1);
const two = old([squadron(), squadron({ id: 'v-second-000001', label: 'RAIN', fingerprint: 'b'.repeat(64) })], 'v-second-000001');
assert('other variations and the one in use are untouched', two.variations.length === 1 && two.activeId === 'v-second-000001');
assert('a different name someone gave 016 is kept as their rename', L.normalizeEntry({ ...base, presetId: '016', custom: true, name: 'My Own' }).name === 'My Own');

// ---- finding presets as the library grows
const list = [
  { id: '016', name: 'Neo Tokyo', custom: false, category: '' },
  { id: '017', name: 'Night Drive', custom: true, category: 'Club' },
  { id: '018', name: 'Dawn', custom: true, category: 'Ambient' },
];
const groupOf = (p) => (p.id === '016' ? 'ready' : p.id === '017' ? 'awaiting' : 'attention');
const find = (query = '', show = 'all', category = '') => F.filterPresets(list, query, show, category, groupOf).map((p) => p.id).join();
assert('search by name, number or SC code', find('tokyo') === '016' && find('17') === '017' && find('sc-018') === '018' && find('club') === '017');
assert('filter by media state and by "added by me"', find('', 'ready') === '016' && find('', 'awaiting') === '017' && find('', 'attention') === '018' && find('', 'added') === '017,018');
assert('filter by category, combined with search', find('', 'all', 'Club') === '017' && find('dawn', 'all', 'Club') === '');
assert('categories are listed once, in order', F.categoriesOf([...list, { category: 'Club' }]).join() === 'Ambient,Club');
assert('three hundred presets are all findable', F.filterPresets(Array.from({ length: 300 }, (_, i) => ({ id: String(i + 1).padStart(3, '0'), name: `P${i + 1}`, custom: i >= 16, category: '' })), '', 'all', '', () => 'ready').length === 300);
report('signalControlPresets');
