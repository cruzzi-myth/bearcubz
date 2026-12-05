// Runs the real portal-admin-send-invitation handler with a stand-in database and auth service: nothing leaves
// this computer and no mail is sent. Checks who may see the recipient list and who may be mailed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, report } from './runner.mjs';

// The handler and its pure helpers are compiled as they are. Only the database client and the administrator
// check are replaced by stand-ins.
const functions = new URL('../../../supabase/functions/', import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), 'sp-handler-'));
mkdirSync(join(work, '_shared'));
mkdirSync(join(work, 'fn'));
function compile(source, target) {
  const js = execFileSync('npx', ['--yes', 'esbuild', join(functions, source), '--bundle=false', '--format=esm'], { encoding: 'utf8' });
  writeFileSync(join(work, target), js.replace(/(from\s+["'][^"']+)\.ts(["'])/g, '$1.mjs$2'));
}
compile('portal-admin-send-invitation/index.ts', 'fn/index.mjs');
for (const name of ['cors', 'invitationValidation', 'invitationPolicy']) compile(`_shared/${name}.ts`, `_shared/${name}.mjs`);
writeFileSync(join(work, '_shared', 'clients.mjs'), `export const requiredEnv = () => ({ supabaseUrl: globalThis.__url, serviceKey: 'stub' });
export const createAdminClient = () => globalThis.__fake.db;
`);
writeFileSync(join(work, '_shared', 'requireAdmin.mjs'), `export const requireAdmin = async (_url, header) => (header === 'Bearer admin' ? { uid: 'admin-uid' } : null);
`);

const env = {};
let handler;
globalThis.Deno = { env: { get: (name) => env[name] }, serve: (fn) => { handler = fn; } };

function fakeBackend() {
  const calls = { tables: [], inserts: [], mailed: [], users: [] };
  const query = (table) => {
    const q = { op: 'select', row: null };
    const result = () => {
      if (table === 'collaborations') return { data: { id: 'x' } };
      if (table === 'artist_invitations' && q.op === 'insert') return { data: { id: 'invite-1' } };
      if (table === 'collaboration_assets') return { data: fake.assets };
      return { data: null };
    };
    const chain = new Proxy({}, {
      get(_t, name) {
        if (name === 'then') return (ok, no) => Promise.resolve(result()).then(ok, no);
        if (name === 'maybeSingle' || name === 'single') return async () => result();
        if (name === 'insert') return (row) => { q.op = 'insert'; calls.inserts.push([table, row]); return chain; };
        if (name === 'update') return () => { q.op = 'update'; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  const fake = {
    calls, assets: [],
    db: {
      from: (table) => { calls.tables.push(table); return query(table); },
      auth: {
        admin: { createUser: async ({ email }) => { calls.users.push(email); return { error: null }; } },
        signInWithOtp: async ({ email }) => { calls.mailed.push(email); return { error: null }; },
      },
    },
  };
  return fake;
}

await import(pathToFileURL(join(work, 'fn', 'index.mjs')).href);

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SECRET = JSON.stringify([
  { key: 'artist-a', email: 'artist-a@example.com', collaborationId: A, artistName: 'Artist A', collaborationTitle: 'PROJECT A' },
  { key: 'artist-b', email: 'artist-b@example.com', collaborationId: B, artistName: 'Artist B', collaborationTitle: 'PROJECT B', supersededProposalSha256: 'a'.repeat(64) },
]);

const PRODUCTION = 'https://drsidtagxezznqviupsr.supabase.co';
const DEVELOPMENT = 'https://gcbonlvbgyhsgfayvlvz.supabase.co';

async function call(body, { auth = 'Bearer admin', secret = SECRET, policyOff, assets, url = PRODUCTION } = {}) {
  // `null` means "not set". (`undefined` would silently pick the default above.)
  env.PORTAL_INVITATION_ALLOWLIST = secret ?? undefined;
  env.PORTAL_INVITATION_POLICY_DISABLED = policyOff;
  globalThis.__url = url;
  const fake = fakeBackend();
  if (assets) fake.assets = assets;
  globalThis.__fake = fake;
  const response = await handler(new Request('http://stub/fn', { method: 'POST', headers: auth ? { Authorization: auth } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text), calls: fake.calls };
}
const untouched = (r) => r.calls.tables.length === 0 && r.calls.mailed.length === 0 && r.calls.users.length === 0;

// Who may see the list.
for (const [name, auth] of [['signed out', null], ['signed in, not an administrator', 'Bearer artist']]) {
  const r = await call({ op: 'recipients' }, { auth });
  assert(`${name}: the recipient list is refused and carries no personal data`, r.status === 403 && !r.text.includes('@') && !r.text.includes('Artist') && untouched(r));
  const s = await call({ recipientKey: 'artist-a' }, { auth });
  assert(`${name}: sending is refused before any data access`, s.status === 403 && untouched(s));
}
const listed = await call({ op: 'recipients' });
assert('an administrator gets the list', listed.status === 200 && listed.body.recipients.length === 2 && untouched(listed));

// Fails closed.
for (const [name, secret] of [['missing', null], ['malformed', '{oops'], ['empty', '[]']]) {
  const list = await call({ op: 'recipients' }, { secret });
  const send = await call({ recipientKey: 'artist-a' }, { secret });
  const old = await call({ email: 'artist-a@example.com', collaborationId: A }, { secret });
  assert(`secret ${name}: nothing is listed and nothing is sent`, [list, send, old].every((r) => r.status === 503 && r.body.error === 'ALLOWLIST_NOT_CONFIGURED' && untouched(r)));
}

// Who may be mailed.
const byKey = await call({ recipientKey: 'artist-a' });
assert('a listed key mails exactly that recipient', byKey.status === 200 && byKey.body.delivery === 'sent' && byKey.calls.mailed.join() === 'artist-a@example.com');
assert('the reply to a send carries no address', !byKey.text.includes('@'));
const unknown = await call({ recipientKey: 'nobody' });
assert('an unknown key is refused', unknown.status === 403 && unknown.body.error === 'RECIPIENT_NOT_AUTHORIZED' && untouched(unknown));
const smuggled = await call({ recipientKey: 'artist-a', email: 'attacker@example.com', collaborationId: B });
assert('an address or project sent alongside a key is ignored', smuggled.calls.mailed.join() === 'artist-a@example.com');
const oldShape = await call({ email: ' Artist-A@Example.com', collaborationId: A });
assert('the published page’s request form still works for a listed pair', oldShape.status === 200 && oldShape.calls.mailed.join() === 'artist-a@example.com');
for (const [name, body] of [['an unlisted address', { email: 'someone@example.com', collaborationId: A }], ['a listed address on the wrong project', { email: 'artist-a@example.com', collaborationId: B }]]) {
  const r = await call(body);
  assert(`${name} is refused`, r.status === 403 && untouched(r));
}

// The proposal condition still holds by either route.
const row = (o) => ({ asset_type: 'proposal_pdf', is_active: true, upload_status: 'ready', security_status: 'clean', security_review_status: 'approved', file_sha256: 'b'.repeat(64), ...o });
const blocked = await call({ recipientKey: 'artist-b' }, { assets: [row({ file_sha256: 'a'.repeat(64) })] });
assert('gated recipient: refused while the old proposal is active', blocked.status === 409 && blocked.body.error === 'REVISED_PROPOSAL_NOT_READY' && blocked.calls.mailed.length === 0);
const ready = await call({ recipientKey: 'artist-b' }, { assets: [row()] });
assert('gated recipient: sent once a clean, approved revision replaces it', ready.status === 200 && ready.calls.mailed.join() === 'artist-b@example.com');

// The test-only bypass: switched ON in every case below.
const unlisted = { email: 'someone@example.com', collaborationId: A };
for (const [name, url] of [
  ['production', PRODUCTION],
  ['an unrecognised project', 'https://abcdefghijklmnopqrst.supabase.co'],
  ['a look-alike host', 'https://gcbonlvbgyhsgfayvlvz.supabase.co.attacker.example'],
  ['the development name hidden in a path', 'https://drsidtagxezznqviupsr.supabase.co/gcbonlvbgyhsgfayvlvz.supabase.co'],
  ['an unreadable address', 'not a url'],
]) {
  const r = await call(unlisted, { policyOff: 'true', url });
  const bare = await call(unlisted, { policyOff: 'true', url, secret: null });
  assert(`bypass is ignored on ${name}: an unlisted address is refused, with or without the list`, r.status === 403 && bare.status === 503 && untouched(r) && untouched(bare));
}
for (const [name, url] of [['the development project', DEVELOPMENT], ['a local stack', 'http://127.0.0.1:54321']]) {
  const r = await call(unlisted, { policyOff: 'true', url });
  assert(`bypass works on ${name} (test identities only)`, r.status === 200 && r.calls.mailed.join() === 'someone@example.com');
}
for (const value of [undefined, 'false', 'TRUE', '1']) {
  const r = await call(unlisted, { policyOff: value, url: DEVELOPMENT });
  assert(`on development the bypass needs exactly "true" (${String(value)} does not enable it)`, r.status === 403 && untouched(r));
}

// Input handling.
for (const [name, body, expected] of [['a null body', 'null', 'INVALID_JSON'], ['unreadable JSON', '{', 'INVALID_JSON'], ['an unknown operation', { op: 'dump' }, 'INVALID_INPUT'], ['an empty request', {}, 'INVALID_INPUT']]) {
  const r = await call(body);
  assert(`${name} is rejected`, r.status === 400 && r.body.error === expected && untouched(r));
}

report('sendInvitationHandler');
