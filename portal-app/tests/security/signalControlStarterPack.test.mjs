// The built-in starter pack: ten effects, their text identical to the files the integration test imports, each valid under the importer's
// own checks (so the in-app Install can never offer something the importer would refuse), unique names, licence and author declared.
//   node tests/security/signalControlStarterPack.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pack from '../../src/features/signal-control/fx/starterPack.ts';
import { parseCustomEffect } from '../../src/features/signal-control/fx/customSource.ts';

let passed = 0;
const test = (name, work) => { work(); passed += 1; console.log('PASS', name); };
const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'signal-control', 'starter-effects');

test('the pack has ten effects with unique keys and files, and a version number', () => {
  assert.equal(pack.STARTER_EFFECTS.length, 10);
  assert.equal(new Set(pack.STARTER_EFFECTS.map((s) => s.key)).size, 10);
  assert.equal(new Set(pack.STARTER_EFFECTS.map((s) => s.file)).size, 10);
  assert.ok(Number.isInteger(pack.STARTER_PACK_VERSION) && pack.STARTER_PACK_VERSION >= 1);
  for (const s of pack.STARTER_EFFECTS) assert.match(s.key, /^[a-z0-9-]{1,30}$/);
});

test('every effect is exactly the file the integration test imports (no drift)', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.fs')).sort();
  assert.deepEqual(files, pack.STARTER_EFFECTS.map((s) => s.file).sort());
  for (const s of pack.STARTER_EFFECTS) assert.equal(readFileSync(join(DIR, s.file), 'utf8'), s.source, s.file);
});

test('every effect passes the importer: valid, named, described, licensed CC0, with parameters, no warnings that refuse it', () => {
  const names = new Set(); const ids = new Set();
  for (const s of pack.STARTER_EFFECTS) {
    const r = parseCustomEffect(s.source, s.file);
    assert.ok(r.ok, `${s.file}: ${r.ok ? '' : r.errors.join('; ')}`);
    assert.match(r.spec.name, /^Starter /); assert.ok(r.spec.description.length > 10);
    assert.equal(r.spec.license.licence, 'CC0'); assert.match(r.spec.license.author, /Signal Control/);
    assert.ok(r.spec.params.length >= 1);
    names.add(r.spec.name); ids.add(r.spec.id);
  }
  assert.equal(names.size, 10); assert.equal(ids.size, 10, 'ten different effect ids (so duplicates are detected by content)');
});

console.log(`\nstarter pack: ${passed} passed`);
