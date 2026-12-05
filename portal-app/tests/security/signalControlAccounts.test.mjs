// Account separation of browser storage, the permission screen's rules, and what the permission migration promises.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assert, importCompiled, report } from './runner.mjs';

const root = new URL('../../src/features/signal-control/', import.meta.url).pathname;
const load = (file) => importCompiled(join(root, file));

const memory = (seed = {}) => {
  const data = { ...seed };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = String(v); } };
};

const scope = await load('lib/accountScope.ts');
let early = false;
try { scope.scopedName('signal-control'); } catch { early = true; }
assert('storage cannot be opened before an account is bound', early);
assert('something that is not an account id is not bound', scope.bindStorageAccount('') === false && scope.bindStorageAccount('a/b~c') === false);
const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
assert('binding names this page for one account', scope.bindStorageAccount(ME) === true && scope.scopedName('signal-control') === `signal-control~${ME}`);
assert('every name carries the account id: there is no shared or "first account" store', ['signal-control', 'signal-control-library', 'signal-control-overlays', 'signal-control-media', 'sc5.sets', 'bearcubz.signal-control.v5'].every((n) => scope.scopedName(n) === `${n}~${ME}`));
assert('binding the same account again is accepted', scope.bindStorageAccount(ME) === true);
assert('another account cannot be bound over it (the page reloads instead)', scope.bindStorageAccount(OTHER) === false && scope.scopedName('sc5.sets') === `sc5.sets~${ME}`);
assert('file choosers remember their folder per account, within Chrome’s 32-character limit', ['video', 'media'].every((k) => /^[a-zA-Z0-9_-]{1,32}$/.test(scope.pickerId(k)) && scope.pickerId(k).includes('0000000000004000')));

const cloud = await load('lib/cloudAccess.ts');
assert('cloud paths: an owner folder or the older administrators’ layout, nothing else', [`u/${ME}/presets/002/a.mp4`, 'presets/002/a.mp4'].every((v) => cloud.CLOUD_PATH.test(v)) && ['u/x/presets/002/a.mp4', `u/${ME}/a.mp4`, `u/${ME}/presets/002/../a.mp4`, `/u/${ME}/presets/002/a.mp4`, 'presets/2/a.mp4', 'https://x/presets/002/a.mp4', `v/${ME}/presets/002/a.mp4`].every((v) => !cloud.CLOUD_PATH.test(v)));
assert('uploads go into the uploader’s own folder', cloud.ownFolder(ME, '002') === `u/${ME}/presets/002` && cloud.presetOfPath(`u/${ME}/presets/016/a.webm`) === '016' && cloud.presetOfPath('nonsense') === null);
assert('a preset folder is matched exactly', cloud.inPresetFolder(`u/${OTHER}/presets/002/a.mp4`, '002') && cloud.inPresetFolder('presets/002/a.mp4', '002') && !cloud.inPresetFolder('presets/020/a.mp4', '002'));
const row = (owner_id, video_path, preset_id = '002') => ({ preset_id, owner_id, video_path, thumbnail_path: null });
const mine = row(ME, `u/${ME}/presets/002/mine.mp4`);
const theirs = row(OTHER, `u/${OTHER}/presets/002/theirs.mp4`);
const chosen = (rows, admin) => cloud.pickCloudRows(rows, ME, admin).map((r) => r.video_path);
assert('your own video wins over one shared with you, in either order', chosen([theirs, mine], false)[0] === mine.video_path && chosen([mine, theirs], false)[0] === mine.video_path);
assert('with nothing of your own, a shared video plays', chosen([theirs], false)[0] === theirs.video_path);
assert('an administrator’s preset never turns into another person’s file', chosen([theirs], true).length === 0 && chosen([theirs, mine], true)[0] === mine.video_path);
assert('an administrator’s gap is filled from the older administrators’ layout', chosen([row(OTHER, 'presets/002/old.mp4')], true)[0] === 'presets/002/old.mp4');
assert('one row per preset', cloud.pickCloudRows([mine, theirs, row(OTHER, null, '003')], ME, false).length === 2);

// Nothing in Signal Control may open account data under a bare name.
const files = [];
const walk = (dir) => { for (const name of readdirSync(dir)) { const full = join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (/\.tsx?$/.test(name)) files.push(full); } };
walk(root);
const bare = [];
for (const file of files) {
  if (/accountScope|AccountStorage/.test(file)) continue;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (/indexedDB\.(open|deleteDatabase)\(|new BroadcastChannel\(|localStorage\.(get|set|remove)Item\(|getDirectoryHandle\(DIRECTORY/.test(line) && !line.includes('scopedName(')) bare.push(`${file.slice(root.length)}: ${line.trim().slice(0, 80)}`);
  }
}
assert('every database, settings key, private folder and window channel is named for the account', bare.length === 0, bare.join(' | '));
const routes = readFileSync(join(root, 'routes.tsx'), 'utf8');
assert('workstation and projector are both bound to the account, inside the access gate', /<RequireSignalControl>\s*<AccountStorage><Workstation \/><\/AccountStorage>/.test(routes) && /<RequireSignalControl surface="projector">\s*<AccountStorage><OutputPage \/><\/AccountStorage>/.test(routes));

const p = await load('lib/permissions.ts');
const rows = p.parsePermissionRows([
  { user_id: 'a', email: 'a@x.invalid', display_name: null, level: 'owner', is_artist: false, suspended: false, shared_files: 0 },
  { user_id: 'b', email: 'b@x.invalid', display_name: 'Bee', level: 'superuser', is_artist: true, shared_files: '2' },
  { user_id: 'c', email: 'c@x.invalid', level: 'artist', is_artist: true, suspended: false },
  { user_id: 'd', email: 'd@x.invalid', level: 'artist', is_artist: false, suspended: true },
  { user_id: 'e', email: 'e@x.invalid', level: 'operator' },
  { nonsense: true },
]);
assert('an unknown level is read as restricted', rows.length === 5 && rows[1].level === 'restricted' && rows[1].sharedFiles === 2);
assert('a missing display name falls back to the address', rows[0].name === 'a@x.invalid');
assert('not a list => nothing', p.parsePermissionRows({ user_id: 'a' }).length === 0 && p.parseSharedMedia(null).length === 0);
assert('an owner’s level cannot be edited', p.choosableLevels({ level: 'owner', isArtist: false }).length === 0);
assert('"authorized artist" is offered only to artists', p.choosableLevels({ level: 'restricted', isArtist: true }).includes('artist') && !p.choosableLevels({ level: 'restricted', isArtist: false }).includes('artist'));
assert('"owner" can never be chosen', ['restricted', 'artist', 'operator'].every((level) => !p.choosableLevels({ level, isArtist: true }).includes('owner')));
const media = p.parseSharedMedia([{ object_id: 'o1', path: `u/${ME}/presets/002/a.mp4`, bytes: 5, owner_email: null, shared_with: ['c', 7] }, { path: 'x' }]);
assert('shared files are read strictly', media.length === 1 && media[0].sharedWith.length === 1 && media[0].ownerEmail === null);
assert('only people with working access who lack the file can be picked', p.shareTargets(rows, media[0]).map((r) => r.userId).join() === 'e');
assert('an owner’s id is not shown in a file name', p.readablePath(media[0].path) === 'presets/002/a.mp4');
assert('missing functions are told apart from other failures', p.permissionsMissing({ code: 'PGRST202' }) && !p.permissionsMissing({ code: '42501', message: 'NOT_ADMIN' }));
assert('server refusals are explained without echoing server text', !p.permissionError('duplicate key violates constraint secret_idx').includes('secret_idx'));

const sql = readFileSync(new URL('../../../supabase/migrations/20261130180000_signal_control_permissions.sql', import.meta.url).pathname, 'utf8').replace(/^--.*$/gm, '');
const admin = sql.match(/create function public\.signal_control_admin_\w+[\s\S]*?\$\$;/g) ?? [];
assert('every administration function checks the caller is an administrator', admin.length === 5 && admin.every((f) => /auth\.uid\(\) is null or not public\.is_portal_admin\(auth\.uid\(\)\)/.test(f) && /security definer/.test(f) && /set search_path = public/.test(f)));
const created = [...sql.matchAll(/create function public\.(\w+)/g)].map((m) => m[1]);
assert('no new function is callable signed out', created.length === 8 && created.every((n) => new RegExp(`revoke all on function public\\.${n}\\([^)]*\\) from public, anon;`).test(sql)), created.join());
assert('every definer function pins its search path', (sql.match(/security definer/g) ?? []).length === (sql.match(/set search_path = public/g) ?? []).length);
assert('media is read by ownership or explicit share, never by access level alone', /create policy signal_control_media_read on storage\.objects[\s\S]{0,160}public\.signal_control_can_read\(id, name\)\);/.test(sql) && !/signal_control_media_read on storage\.objects[\s\S]{0,200}and public\.has_signal_control_access\(\)\);/.test(sql));
assert('no client role can touch the share table', /alter table public\.signal_control_shares enable row level security;\s*revoke all on table public\.signal_control_shares from anon, authenticated;/.test(sql) && !/grant [a-z, ]+ on table public\.signal_control_shares/.test(sql));
assert('no write rule is added or widened', !/for (insert|update|delete|all) to/.test(sql));
assert('the migration creates no account and sends nothing', !/insert into auth\.|invit|pg_net|net\.http/i.test(sql));
report('signalControlAccounts');
