// Runs both Signal Control migrations, as written, in a throwaway local PostgreSQL and exercises their rules as the
// signed-out and signed-in database roles. Nothing here touches any Supabase project.
//
//   node tests/local-db/signal-control-permissions.mjs <empty work dir>
//
// Supabase's own parts (auth.users, auth.uid(), storage, the roles) and the five portal tables the migrations read are
// small stand-ins below. So this proves the migrations' SQL and rules, not Supabase's platform behaviour: the real
// storage service is exercised by tests/integration/signal-control-isolation.mjs on the development project.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const work = process.argv[2];
if (!work) throw new Error('usage: signal-control-permissions.mjs <work dir>');
mkdirSync(work, { recursive: true });
const data = join(work, 'pgdata');
const socket = mkdtempSync('/private/tmp/claude-501/scpg-'); // a Unix socket path must be short
const migrations = new URL('../../../supabase/migrations/', import.meta.url).pathname;
const first = readFileSync(join(migrations, '20261129120000_signal_control_v5.sql'), 'utf8');
const second = readFileSync(join(migrations, '20261130180000_signal_control_permissions.sql'), 'utf8');

const run = (cmd, args, input) => execFileSync(cmd, args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const psql = (sql) => run('psql', ['-h', socket, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qtA', '-f', '-'], sql).trim();

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log('PASS', name); }
  else { failed += 1; console.log('FAIL', name, detail); }
};

const NAMES = ['admin', 'artistA', 'artistB', 'operator', 'ungranted', 'outsider'];
const ID = Object.fromEntries(NAMES.map((n, i) => [n, `00000000-0000-4000-8000-00000000000${i + 1}`]));
const uid = (who) => ID[who];

/** One statement as a client role. Returns {ok, out} and never leaves the session in that role. */
function as(who, sql) {
  const role = who === null ? 'anon' : 'authenticated';
  try { return { ok: true, out: psql(`set request.jwt.claim.sub = '${who ? uid(who) : ''}';\nset role ${role};\n${sql};`) }; }
  catch (error) { return { ok: false, out: String(error.stderr ?? error.message) }; }
}
const value = (who, sql) => { const r = as(who, sql); return r.ok ? r.out : `ERROR ${r.out}`; };
const refused = (who, sql, pattern) => { const r = as(who, sql); return !r.ok && pattern.test(r.out); };
const can = (who) => value(who, 'select public.has_signal_control_access()') === 't';

// A short label for each file, so a result reads as "who can see what".
const FILES = {
  legacy: 'presets/001/admin-legacy.mp4',
  adm: `u/${ID.admin}/presets/002/admin-private.mp4`,
  a: `u/${ID.artistA}/presets/002/a-private.mp4`,
  b: `u/${ID.artistB}/presets/002/b-private.mp4`,
  op: `u/${ID.operator}/presets/002/op-private.mp4`,
};
const labels = (out) => out.split('\n').filter(Boolean).map((p) => Object.entries(FILES).find(([, path]) => path === p)?.[0] ?? p).sort().join(' ');
const objects = (who) => labels(value(who, "select name from storage.objects where bucket_id = 'signal-control-media'"));
const rows = (who) => labels(value(who, 'select video_path from public.signal_control_assets'));
const listed = (who) => labels(value(who, 'select path from public.signal_control_visible_media()'));
const everything = (who) => `${objects(who)} | ${rows(who)} | ${listed(who)}`;
const sees = (who, expected) => everything(who) === `${expected} | ${expected} | ${expected}`;
const objectId = (label) => psql(`select id from storage.objects where name = '${FILES[label]}'`);
const level = (target, value_, by = 'admin') => as(by, `select public.signal_control_admin_set('${uid(target)}', '${value_}')`);
const share = (label, target, allow = true, by = 'admin') => as(by, `select public.signal_control_admin_share('${objectId(label)}', '${uid(target)}', ${allow})`);
const fingerprint = () => psql(`select md5((select coalesce(string_agg(o::text, ',' order by o.id), '') from storage.objects o) || (select coalesce(string_agg(r::text, ',' order by r.owner_id, r.preset_id), '') from public.signal_control_assets r))`);

const STAND_INS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb, updated_at timestamptz default now(), unique (bucket_id, name));
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert, update, delete on storage.objects to anon, authenticated;
grant usage on schema public to anon, authenticated;
-- As on Supabase: whatever is created in public is open to every client role unless a migration closes it. Without
-- this, a missing "revoke" would pass here and fail in the real project.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create table public.portal_admins (user_id uuid primary key references auth.users(id), granted_by uuid, granted_at timestamptz default now(), revoked_at timestamptz);
create table public.artist_profiles (user_id uuid primary key references auth.users(id), display_name text not null, email text not null);
create table public.collaboration_members (collaboration_id uuid not null, user_id uuid not null references auth.users(id), status text not null default 'active', primary key (collaboration_id, user_id));
create table public.portal_admin_audit_log (id uuid primary key default gen_random_uuid(), admin_id uuid not null references auth.users(id), action text not null, target_table text, target_id uuid, details jsonb, created_at timestamptz default now());
revoke all on public.portal_admins, public.artist_profiles, public.collaboration_members, public.portal_admin_audit_log from anon, authenticated;
create function public.is_portal_admin(check_uid uuid default auth.uid()) returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from public.portal_admins where user_id = check_uid and revoked_at is null); $$;
revoke all on function public.is_portal_admin(uuid) from public;
grant execute on function public.is_portal_admin(uuid) to authenticated;
`;

const put = (path) => `insert into storage.objects (bucket_id, name, metadata) values ('signal-control-media', '${path}', '{"size": 10, "mimetype": "video/mp4"}')`;
const COLLAB = '11111111-1111-4111-8111-111111111111';
const rollbackOf = (sql) => sql.split('-- Rollback')[1].split('-- ====')[0].split('\n').filter((l) => l.startsWith('--   ')).map((l) => l.slice(5)).join('\n');
let started = false;
try {
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
  run('pg_ctl', ['-D', data, '-w', '-l', join(work, 'postgres.log'), '-o', `-k ${socket} -c listen_addresses=''`, 'start']);
  started = true;
  psql(STAND_INS);
  psql(NAMES.map((n) => `insert into auth.users values ('${ID[n]}', '${n.toLowerCase()}@test.invalid');`).join('\n'));
  psql(`insert into public.portal_admins (user_id) values ('${ID.admin}');
        insert into public.artist_profiles values ('${ID.artistA}', 'Artist A', 'artista@test.invalid');
        insert into public.collaboration_members (collaboration_id, user_id) values ('${COLLAB}', '${ID.artistA}'), ('${COLLAB}', '${ID.artistB}'), ('${COLLAB}', '${ID.ungranted}');`);

  // ---------- the state before: only the first migration ----------
  psql(first);
  psql(`insert into public.signal_control_operators (user_id, note) values ('${ID.operator}', 'granted before the second migration');
        insert into public.signal_control_assets (preset_id, video_path) values ('001', '${FILES.legacy}');
        ${put(FILES.legacy)};`);
  check('BEFORE the second migration, an operator can read the administrator’s cloud library (the gap)', objects('operator') === 'legacy' && rows('operator') === 'legacy', `${objects('operator')} | ${rows('operator')}`);

  psql(second);
  check('both migrations apply cleanly, in order', true);
  check('an existing library row is given to the administrator', psql("select owner_id from public.signal_control_assets where preset_id = '001'") === ID.admin);
  check('AFTER it, the same operator reads none of that library', can('operator') && sees('operator', ''), everything('operator'));

  // Everyone's private files. The same preset number in four libraries.
  for (const label of ['adm', 'a', 'b', 'op']) psql(put(FILES[label]));
  psql([['admin', 'adm'], ['artistA', 'a'], ['artistB', 'b'], ['operator', 'op']].map(([who, label]) => `insert into public.signal_control_assets (owner_id, preset_id, video_path) values ('${ID[who]}', '002', '${FILES[label]}');`).join('\n'));
  check('four libraries can each hold the same preset number', psql("select count(*) from public.signal_control_assets where preset_id = '002'") === '4');
  check('even a privileged write cannot make one person’s row name another person’s folder', (() => { try { psql(`insert into public.signal_control_assets (owner_id, preset_id, video_path) values ('${ID.artistA}', '003', '${FILES.b}')`); return false; } catch (e) { return /violates check constraint/.test(String(e.stderr)); } })());

  // ---------- permission levels ----------
  check('before any grant, artists see nothing and cannot enter', !can('artistA') && sees('artistA', '') && sees('artistB', ''));
  check('owner grants two authorized artists', level('artistA', 'artist').ok && level('artistB', 'artist').ok && can('artistA') && can('artistB'));
  check('administrator: reads every library', can('admin') && sees('admin', 'a adm b legacy op'), everything('admin'));
  check('artist A: reads only artist A’s own library', sees('artistA', 'a'), everything('artistA'));
  check('artist B: reads only artist B’s own library', sees('artistB', 'b'), everything('artistB'));
  check('visual operator: reads only the operator’s own library', sees('operator', 'op'), everything('operator'));
  check('artist without a grant: nothing', !can('ungranted') && sees('ungranted', ''));
  check('restricted account: nothing', !can('outsider') && sees('outsider', ''));
  check('asking the rule directly about another person’s file answers no', value('artistA', `select public.signal_control_can_read('${objectId('b')}', '${FILES.b}')`) === 'f' && value('artistA', `select public.signal_control_can_read('${objectId('adm')}', '${FILES.adm}')`) === 'f' && value('artistA', `select public.signal_control_path_shared('${FILES.adm}')`) === 'f');

  // ---------- nobody but an administrator writes anything ----------
  const before = fingerprint();
  for (const who of ['artistA', 'operator', 'ungranted', 'outsider']) {
    const others = ['adm', 'b', 'legacy'];
    const inserts = [put(`u/${ID.admin}/presets/002/planted-${who}.mp4`), put(`u/${ID[who]}/presets/002/own-${who}.mp4`), put(`presets/001/planted-${who}.mp4`),
      `insert into public.signal_control_assets (owner_id, preset_id) values ('${ID.admin}', '009')`, `insert into public.signal_control_assets (owner_id, preset_id) values ('${ID[who]}', '009')`];
    const allRefused = inserts.every((sql) => refused(who, sql, /row-level security/));
    for (const label of others) {
      as(who, `update storage.objects set name = '${FILES[label]}.stolen' where name = '${FILES[label]}'`);
      as(who, `update storage.objects set metadata = '{}' where name = '${FILES[label]}'`);
      as(who, `delete from storage.objects where name = '${FILES[label]}'`);
      as(who, `update public.signal_control_assets set video_path = null, version = 99 where video_path = '${FILES[label]}'`);
      as(who, `delete from public.signal_control_assets where video_path = '${FILES[label]}'`);
    }
    as(who, `update public.signal_control_assets set owner_id = '${ID[who]}'`);
    as(who, "delete from public.signal_control_assets");
    as(who, "delete from storage.objects where bucket_id = 'signal-control-media'");
    check(`${who}: cannot add, change, rename, take over or delete any file or library row`, allRefused && fingerprint() === before);
    check(`${who}: every administration function refuses`, ['select * from public.signal_control_admin_list()', "select * from public.signal_control_admin_find('admin@test.invalid')", 'select * from public.signal_control_admin_media()',
      `select public.signal_control_admin_set('${ID[who]}', 'operator')`, `select public.signal_control_admin_share('${objectId('adm')}', '${ID[who]}', true)`].every((sql) => refused(who, sql, /NOT_ADMIN/)));
    check(`${who}: cannot read or write the permission or share tables directly`, ['select * from public.signal_control_operators', 'select * from public.signal_control_shares', 'update public.signal_control_operators set level = \'operator\'',
      `insert into public.signal_control_operators (user_id) values ('${ID[who]}')`, `insert into public.signal_control_shares (object_id, shared_with) values ('${objectId('adm')}', '${ID[who]}')`, 'delete from public.signal_control_shares'].every((sql) => refused(who, sql, /permission denied/)));
  }
  check('signed out: reads nothing', objects(null) === '' && refused(null, 'select * from public.signal_control_assets', /permission denied/));
  check('signed out: cannot call any Signal Control function', ['has_signal_control_access()', 'signal_control_visible_media()', `signal_control_can_read('${objectId('adm')}', 'x')`, `signal_control_path_shared('x')`, 'signal_control_admin_list()', 'signal_control_admin_media()', "signal_control_admin_find('a')", `signal_control_admin_set('${ID.outsider}', 'operator')`, `signal_control_admin_share('${objectId('adm')}', '${ID.outsider}', true)`].every((f) => refused(null, `select public.${f}`, /permission denied/)));

  // ---------- explicit sharing ----------
  check('owner shares ONE file with artist A', share('adm', 'artistA').ok);
  check('artist A now reads that file as well as their own, and nothing else', sees('artistA', 'a adm'), everything('artistA'));
  check('nobody else gains anything from that share', sees('artistB', 'b') && sees('operator', 'op') && sees('ungranted', ''));
  const shared = fingerprint();
  as('artistA', `delete from storage.objects where name = '${FILES.adm}'`);
  as('artistA', `update storage.objects set metadata = '{}' where name = '${FILES.adm}'`);
  as('artistA', `update public.signal_control_assets set version = 99 where video_path = '${FILES.adm}'`);
  check('a shared file is read-only for the person it is shared with', fingerprint() === shared);
  check('who a file is shared with cannot pass it on', refused('artistA', `select public.signal_control_admin_share('${objectId('adm')}', '${ID.artistB}', true)`, /NOT_ADMIN/));
  check('sharing twice is harmless', share('adm', 'artistA').ok && psql('select count(*) from public.signal_control_shares') === '1');
  check('unsharing removes it at once', share('adm', 'artistA', false).ok && sees('artistA', 'a'));
  check('one artist’s file can be shared with another, and only that one file', share('b', 'artistA').ok && sees('artistA', 'a b') && sees('artistB', 'b'));
  share('b', 'artistA', false);
  check('a file cannot be shared with someone who has no access', /NO_ACCESS/.test(share('adm', 'outsider').out) && /NO_ACCESS/.test(share('adm', 'ungranted').out) && sees('outsider', ''));
  check('sharing refuses unknown files, unknown accounts and administrators', refused('admin', `select public.signal_control_admin_share('22222222-2222-4222-8222-222222222222', '${ID.artistA}', true)`, /NO_SUCH_FILE/) && refused('admin', `select public.signal_control_admin_share('${objectId('adm')}', '22222222-2222-4222-8222-222222222222', true)`, /NO_SUCH_ACCOUNT/) && /OWNER_IS_FIXED/.test(share('adm', 'admin').out));
  // A row naming two files: sharing one of them must not reveal the row, or the other file's name.
  const THUMB = `u/${ID.admin}/presets/002/admin-private-thumb.jpg`;
  psql(`${put(THUMB)}; update public.signal_control_assets set thumbnail_path = '${THUMB}' where owner_id = '${ID.admin}' and preset_id = '002';`);
  share('adm', 'artistA');
  check('sharing only one of a row’s two files gives that file, but neither the row nor the other file’s name', objects('artistA') === 'a adm' && rows('artistA') === 'a' && value('artistA', 'select count(*) from public.signal_control_assets where thumbnail_path is not null') === '0' && !value('artistA', 'select path from public.signal_control_visible_media()').includes('thumb'));
  as('admin', `select public.signal_control_admin_share('${psql(`select id from storage.objects where name = '${THUMB}'`)}', '${ID.artistA}', true)`);
  check('sharing both reveals the row', value('artistA', `select count(*) from public.signal_control_assets where thumbnail_path = '${THUMB}'`) === '1');
  psql(`update public.signal_control_assets set thumbnail_path = null where owner_id = '${ID.admin}'; delete from public.signal_control_shares s using storage.objects o where o.id = s.object_id and o.name = '${THUMB}'; delete from storage.objects where name = '${THUMB}';`);

  share('adm', 'artistA');
  psql(`delete from storage.objects where name = '${FILES.adm}'; ${put(FILES.adm)};`);
  check('a new file uploaded under a shared file’s old name is NOT shared', sees('artistA', 'a'), everything('artistA'));

  share('adm', 'artistA');
  psql(`update public.collaboration_members set status = 'revoked' where user_id = '${ID.artistA}';`);
  check('an artist removed from every collaboration loses own and shared files at once', !can('artistA') && sees('artistA', ''), everything('artistA'));
  check('the list shows that grant as paused', value('admin', `select level || ',' || suspended from public.signal_control_admin_list() where user_id = '${ID.artistA}'`) === 'artist,true');
  psql(`update public.collaboration_members set status = 'active' where user_id = '${ID.artistA}';`);
  check('restoring the collaboration restores it', sees('artistA', 'a adm'));
  check('restricting removes access and deletes that person’s shares', level('artistA', 'restricted').ok && !can('artistA') && sees('artistA', '') && psql(`select count(*) from public.signal_control_shares where shared_with = '${ID.artistA}'`) === '0');
  check('granting again starts with nothing shared', level('artistA', 'operator').ok && sees('artistA', 'a'), everything('artistA'));

  // ---------- administrator tools ----------
  check('"authorized artist" is refused for someone with no active collaboration', /NOT_AN_ARTIST/.test(level('outsider', 'artist').out) && !can('outsider'));
  check('an administrator’s access cannot be edited; "owner" cannot be granted', /OWNER_IS_FIXED/.test(level('admin', 'restricted').out) && /BAD_LEVEL/.test(level('outsider', 'owner').out) && /BAD_LEVEL/.test(level('outsider', 'admin').out) && can('admin') && !can('outsider'));
  check('find: exact address only, ignoring case and spaces', value('admin', "select count(*) from public.signal_control_admin_find('  OUTSIDER@test.invalid ')") === '1' && value('admin', "select count(*) from public.signal_control_admin_find('%@test.invalid')") === '0');
  check('media list: every file with its library owner', value('admin', 'select count(*) from public.signal_control_admin_media()') === '5' && value('admin', `select owner_email from public.signal_control_admin_media() where path = '${FILES.a}'`) === 'artista@test.invalid' && value('admin', `select coalesce(owner_email, 'administrators') from public.signal_control_admin_media() where path = '${FILES.legacy}'`) === 'administrators');
  check('an administrator can still add, change and delete in any library', as('admin', put(`u/${ID.artistB}/presets/005/by-admin.mp4`)).ok && as('admin', `delete from storage.objects where name = 'u/${ID.artistB}/presets/005/by-admin.mp4'`).ok && psql("select count(*) from storage.objects where name like '%by-admin%'") === '0');
  const audit = psql(`select string_agg(distinct action, ',' order by action) || ' ' || bool_and(admin_id = '${ID.admin}')::text || ' ' || count(*) filter (where target_id is null or details is null) from public.portal_admin_audit_log`);
  console.log('     audit log returned:', audit);
  check('every grant, share and unshare is in the portal audit log, by the administrator, with who and what', audit === 'signal_control_permission,signal_control_share,signal_control_unshare true 0', audit);
  check('a revoked administrator loses owner powers at once', (() => { psql(`update public.portal_admins set revoked_at = now() where user_id = '${ID.admin}';`); const gone = !can('admin') && sees('admin', '') && refused('admin', 'select * from public.signal_control_admin_list()', /NOT_ADMIN/); psql(`update public.portal_admins set revoked_at = null where user_id = '${ID.admin}';`); return gone; })());

  // ---------- rollback, as written ----------
  share('adm', 'artistB');
  const kept = fingerprint();
  psql(rollbackOf(second));
  check('the written rollback runs', true);
  check('rollback fails closed: no non-administrator keeps any access', ['artistA', 'artistB', 'operator', 'ungranted', 'outsider'].every((who) => !can(who) && objects(who) === '' && rows(who) === ''));
  check('rollback keeps the administrator working and deletes no file or library row', can('admin') && objects('admin') === 'a adm b legacy op' && fingerprint() === kept);
  psql(rollbackOf(first));
  check('the first migration’s rollback then removes Signal Control’s tables and functions', psql("select count(*) from pg_proc where proname like '%signal_control%'") === '0' && psql("select count(*) from pg_tables where tablename like 'signal_control%'") === '0' && psql("select count(*) from pg_policies where policyname like 'signal_control%'") === '0');
} catch (error) {
  failed += 1;
  console.log('FAIL stopped:', String(error.stderr ?? error.message).slice(0, 700));
} finally {
  if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  rmSync(data, { recursive: true, force: true });
  rmSync(socket, { recursive: true, force: true });
  console.log('temporary database stopped and deleted');
}
console.log(`\nsignal-control-permissions (local PostgreSQL): ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
