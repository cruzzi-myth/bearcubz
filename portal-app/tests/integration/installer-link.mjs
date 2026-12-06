// Signal Control Link installer distribution, against the DEVELOPMENT project only.
// Puts the package in the private bucket (service role, as the owner would in the dashboard), then checks: only a portal administrator gets a
// signed URL; it is valid for 10 minutes, for the one versioned file; what it downloads matches the trusted SHA-256; nobody (not even the
// administrator with their own token) can list, read or write the bucket directly; there is no public URL; a tampered link fails; every link is
// audited. Removes the test accounts and the uploaded package afterwards.
//   SC_PACKAGE=<zip> SC_PACKAGE_SHA256=<hex> SC_WORK=<dir> node --env-file=<.env.integration> tests/integration/installer-link.mjs
import { readFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { createIdentities, destroy, service, supabaseUrl, anonKey, anonymous } from './signal-control-identities.mjs';

if (!/gcbonlvbgyhsgfayvlvz/.test(supabaseUrl ?? '')) { console.log('Refusing: this test runs against the development project only.'); process.exit(2); }
const BUCKET = 'signal-control-installers'; const ZIP = process.env.SC_PACKAGE; const SHA = process.env.SC_PACKAGE_SHA256; const FILE = basename(ZIP);
const VERSION = FILE.match(/SignalControlLink-(\d+\.\d+\.\d+)-macos-arm64\.zip$/)[1];
const results = []; const check = (name, ok, detail = '') => { results.push({ ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); };
const fn = `${supabaseUrl}/functions/v1/signal-control-installer-link`;
const call = async (token, body = { version: VERSION }) => { const r = await fetch(fn, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: anonKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch { /* none */ } return { status: r.status, body: j }; };
const work = process.env.SC_WORK; mkdirSync(work, { recursive: true }); const manifestPath = join(work, 'installer-manifest.json');
let ids = null;
try {
  const bucket = await service.storage.getBucket(BUCKET);
  check('the bucket exists and is private, 10 MB limit, zip/text only', bucket.data && bucket.data.public === false && bucket.data.file_size_limit === 10485760 && JSON.stringify(bucket.data.allowed_mime_types) === JSON.stringify(['application/zip', 'text/plain']), JSON.stringify(bucket.data && { public: bucket.data.public, limit: bucket.data.file_size_limit }));
  const bytes = readFileSync(ZIP); check('the local package matches the trusted SHA-256', createHash('sha256').update(bytes).digest('hex') === SHA);
  const up = await service.storage.from(BUCKET).upload(FILE, bytes, { contentType: 'application/zip', upsert: true }); check('package uploaded (service role, as the owner would)', !up.error, up.error?.message);
  ids = (await createIdentities(manifestPath)); const I = ids.identities;
  const t = (role) => I[role].session.access_token;
  // who may get a link
  const none = await call(null); check('no sign-in: refused', none.status === 401 || none.status === 403, String(none.status));
  const anonOnly = await call(anonKey); check('anonymous key only: refused', anonOnly.status === 401 || anonOnly.status === 403, String(anonOnly.status));
  for (const role of ['operator', 'revokedOperator', 'artist', 'outsider']) { const r = await call(t(role)); check(`${role}: refused with 403 and no URL`, r.status === 403 && !r.body?.url, String(r.status)); }
  const ok = await call(t('admin'));
  check('administrator: a signed URL for exactly the requested file, valid 600 s', ok.status === 200 && ok.body?.file === FILE && ok.body?.expiresInSeconds === 600 && /\/storage\/v1\/object\/sign\/signal-control-installers\//.test(ok.body?.url ?? ''), `${ok.status} ${ok.body?.file}`);
  const exp = (() => { try { const tok = new URL(ok.body.url).searchParams.get('token'); const p = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()); return p.exp - p.iat; } catch { return null; } })();
  check('the signed token itself expires after 600 s', exp === 600, String(exp));
  const dl = await fetch(ok.body.url); const got = Buffer.from(await dl.arrayBuffer());
  check('the download matches the trusted SHA-256', dl.status === 200 && createHash('sha256').update(got).digest('hex') === SHA, `${dl.status} ${got.length} bytes`);
  const bad = new URL(ok.body.url); bad.searchParams.set('token', bad.searchParams.get('token').slice(0, -4) + 'AAAA');
  check('a tampered link is refused', (await fetch(bad)).status >= 400);
  const badV = await call(t('admin'), { version: '../secret' }); check('administrator, invalid version: 400', badV.status === 400, String(badV.status));
  const noFile = await call(t('admin'), { version: '9.9.9' }); check('administrator, version not in the bucket: 404', noFile.status === 404, String(noFile.status));
  // nobody reads the bucket directly
  const pub = await fetch(`${supabaseUrl}/storage/v1/object/public/${BUCKET}/${FILE}`); check('no public URL', pub.status >= 400, String(pub.status));
  for (const role of ['admin', 'operator', 'artist']) {
    const c = I[role].client;
    const list = await c.storage.from(BUCKET).list(); const get = await c.storage.from(BUCKET).download(FILE); const put = await c.storage.from(BUCKET).upload(`x-${role}.txt`, new Blob(['x'], { type: 'text/plain' }));
    check(`${role} with their own token cannot list, read or write the bucket`, (list.data ?? []).length === 0 && get.error && put.error);
  }
  const a = anonymous(); const al = await a.storage.from(BUCKET).list(); const ag = await a.storage.from(BUCKET).download(FILE);
  check('anonymous cannot list or read the bucket', (al.data ?? []).length === 0 && ag.error);
  const audit = await service.from('portal_admin_audit_log').select('action, details').eq('admin_id', I.admin.uid).eq('action', 'signal_control_installer_link');
  check('each issued link is in the admin audit log', (audit.data ?? []).length >= 1 && audit.data[0].details?.file === FILE, String(audit.data?.length));
} catch (e) { check('the test ran to the end', false, String(e.message ?? e).slice(0, 200)); }
finally {
  if (ids) await destroy(ids.manifest, manifestPath).catch((e) => console.log('cleanup problem', e.message));
  if (process.env.SC_KEEP_PACKAGE !== '1') { const rm = await service.storage.from(BUCKET).remove([FILE]); console.log(rm.error ? `cleanup problem: ${rm.error.message}` : 'cleanup: uploaded package removed'); }
}
const failed = results.filter((r) => !r.ok).length; console.log(`\nInstaller distribution: ${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
