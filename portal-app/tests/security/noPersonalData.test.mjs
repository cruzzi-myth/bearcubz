// This repository is PUBLIC. Fails if an address at a personal mail provider appears in the Signal Portal's
// source, server code, tests or documents. Prints file names and line numbers only, never the address.
//   node tests/security/noPersonalData.test.mjs                 source
//   node tests/security/noPersonalData.test.mjs <build folder>  also a built bundle, before publishing it
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { assert, report } from './runner.mjs';

const PERSONAL = /[A-Za-z0-9._%+-]+@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx)\.(com|me|ch|net|co\.uk)\b/i;
const root = resolve(new URL('../../..', import.meta.url).pathname);
const extra = process.argv.slice(2).map((p) => resolve(p));
const folders = [join(root, 'portal-app', 'src'), join(root, 'portal-app', 'tests'), join(root, 'portal-app', 'docs'), join(root, 'supabase'), ...extra];
const SKIP = new Set(['node_modules', '.git', 'dist', 'screenshots', '.temp', 'private']);
const TEXT = /\.(ts|tsx|js|mjs|cjs|json|jsonc|md|sql|html|css|toml|yml|yaml|txt|sh|example)$/i;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.env')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (TEXT.test(name) && !name.startsWith('pdf.worker')) yield full;
  }
}

let scanned = 0;
const hits = [];
for (const folder of folders) {
  if (!existsSync(folder)) { assert(`folder exists: ${folder}`, false); continue; }
  for (const file of walk(folder)) {
    scanned += 1;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (PERSONAL.test(line)) hits.push(`${relative(root, file)}:${i + 1}`); });
  }
}
for (const hit of hits) console.log('  personal address at', hit);
assert('files were scanned', scanned > 20);
assert(`no personal-provider address (${scanned} files)`, hits.length === 0);
report('noPersonalData');
