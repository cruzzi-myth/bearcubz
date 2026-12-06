import { corsHeaders, json } from '../_shared/cors.ts';
import { requiredEnv, createAdminClient } from '../_shared/clients.ts';
import { requireAdmin } from '../_shared/requireAdmin.ts';

/**
 * Signal Control Link installer: a 10-minute signed download URL for ONE versioned package in the private
 * signal-control-installers bucket, for portal administrators only (is_portal_admin(), asked as the caller).
 * The trusted SHA-256 is NOT returned here: the website carries it in its own build, so a tampered bucket
 * object fails the operator's checksum step. Every link issued is recorded in the admin audit log.
 */
const BUCKET = 'signal-control-installers';
const TTL_SECONDS = 10 * 60;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const env = requiredEnv();
  if (!env) return json({ error: 'SERVER_CONFIG' }, 500);
  const admin = await requireAdmin(env.supabaseUrl, request.headers.get('Authorization'));
  if (!admin) return json({ error: 'NOT_AUTHORIZED' }, 403);

  let body: { version?: unknown };
  try { body = await request.json(); } catch { return json({ error: 'INVALID_JSON' }, 400); }
  if (typeof body.version !== 'string' || !VERSION.test(body.version)) return json({ error: 'INVALID_VERSION' }, 400);
  const file = `SignalControlLink-${body.version}-macos-arm64.zip`;

  const adminClient = createAdminClient(env.supabaseUrl, env.serviceKey);
  const signed = await adminClient.storage.from(BUCKET).createSignedUrl(file, TTL_SECONDS);
  if (signed.error || !signed.data) return json({ error: 'NOT_FOUND' }, 404);

  await adminClient.from('portal_admin_audit_log').insert({
    admin_id: admin.uid, action: 'signal_control_installer_link', target_table: null, target_id: null,
    details: { file, expiresInSeconds: TTL_SECONDS },
  });
  return json({ url: signed.data.signedUrl, file, expiresInSeconds: TTL_SECONDS });
});
