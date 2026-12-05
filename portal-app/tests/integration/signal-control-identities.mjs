// Disposable dev-project identities for Signal Control tests. Cleanup is MANIFEST-ONLY: destroy() deletes exactly the
// ids this module created in this run — never anything found by e-mail, title or pattern.
import { writeFileSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { assertSafeToRunIntegrationTests } from './_guard.mjs';

assertSafeToRunIntegrationTests();

export const supabaseUrl = process.env.SUPABASE_URL;
export const anonKey = process.env.SUPABASE_ANON_KEY;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
export const service = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, options);
export const anonymous = () => createClient(supabaseUrl, anonKey, options);

export const ROLES = ['admin', 'operator', 'revokedOperator', 'artist', 'outsider'];

const must = (result, what) => {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data;
};

export async function createIdentities(manifestPath) {
  const run = randomUUID().slice(0, 8);
  const password = `Sc5!${randomBytes(18).toString('base64url')}`;
  const manifest = { run, userIds: [], collaborationIds: [], assetPresetIds: [], objectPaths: [] };
  const record = () => { if (manifestPath) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2)); };
  const identities = {};
  try {
    for (const role of ROLES) {
      const email = `sc5-${role.toLowerCase()}-${run}+signal-portal-test@signal-portal-test.invalid`;
      const created = must(await service.auth.admin.createUser({ email, password, email_confirm: true }), `create ${role}`);
      manifest.userIds.push(created.user.id);
      record();
      const client = anonymous();
      const signedIn = must(await client.auth.signInWithPassword({ email, password }), `sign in ${role}`);
      identities[role] = { uid: created.user.id, email, client, session: signedIn.session };
    }
    must(await service.from('portal_admins').insert({ user_id: identities.admin.uid }), 'grant test admin');
    must(await service.from('signal_control_operators').insert([
      { user_id: identities.operator.uid, note: `test ${run}`, granted_by: identities.admin.uid },
      { user_id: identities.revokedOperator.uid, note: `test ${run}`, granted_by: identities.admin.uid, revoked_at: new Date().toISOString() },
    ]), 'authorize operators');
    const collaboration = must(await service.from('collaborations').insert({ title: `SC5 isolation test ${run}`, artist_display_name: 'Synthetic Artist', status: 'active', created_by: identities.admin.uid }).select('id').single(), 'create collaboration');
    manifest.collaborationIds.push(collaboration.id);
    record();
    must(await service.from('collaboration_members').insert({ collaboration_id: collaboration.id, user_id: identities.artist.uid, status: 'active', added_by: identities.admin.uid }), 'add artist');
  } catch (error) {
    await destroy(manifest, manifestPath);
    throw error;
  }
  return { identities, manifest, collaborationId: manifest.collaborationIds[0], password };
}

export async function destroy(manifest, manifestPath) {
  const problems = [];
  const note = (what, result) => { if (result.error) problems.push(`${what}: ${result.error.message}`); };
  if (manifest.objectPaths.length) note('objects', await service.storage.from('signal-control-media').remove(manifest.objectPaths));
  for (const id of manifest.assetPresetIds) note('asset row', await service.from('signal_control_assets').delete().eq('preset_id', id));
  for (const id of manifest.collaborationIds) {
    note('members', await service.from('collaboration_members').delete().eq('collaboration_id', id));
    note('collaboration', await service.from('collaborations').delete().eq('id', id));
  }
  for (const uid of manifest.userIds) {
    note('operator row', await service.from('signal_control_operators').delete().eq('user_id', uid));
  }
  for (const uid of manifest.userIds) {
    note('audit rows', await service.from('portal_admin_audit_log').delete().eq('admin_id', uid));
    note('admin row', await service.from('portal_admins').delete().eq('user_id', uid));
  }
  for (const uid of [...manifest.userIds].reverse()) note(`user ${uid.slice(0, 8)}`, await service.auth.admin.deleteUser(uid));
  if (!problems.length && manifestPath) rmSync(manifestPath, { force: true });
  return problems;
}
