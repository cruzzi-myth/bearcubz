// Private cloud media: the `signal-control-media` bucket plus the signal_control_assets table. Both are protected by
// row-level security. A person reads their own library and single files shared with them; no permission level reads
// anyone else's. Only portal administrators write. There are no public
// URLs — playback uses short-lived signed URLs, which Supabase serves with HTTP byte ranges.
import { supabase } from '../../../services/supabaseClient';
import { inPresetFolder, ownFolder, pickCloudRows, presetOfPath } from '../lib/cloudAccess';

export const BUCKET = 'signal-control-media';
/** A database that has not had the per-account library change: the cloud stays closed rather than guessing who owns what. */
const NOT_UPDATED = 'The private cloud library in this database has not been updated for separate libraries yet, so it stays closed. Local media works normally.';
const unavailable = (error: { code?: string } | null) => (error?.code === '42703' || error?.code === 'PGRST202' ? NOT_UPDATED : 'Private cloud library unavailable.');
export const SIGNED_URL_SECONDS = 6 * 60 * 60;
/** Supabase Free plan global object limit. Larger masters must stay local until the project's plan/limit is raised. */
export const CLOUD_OBJECT_LIMIT_BYTES = 50_000_000;

export type CloudAsset = {
  preset_id: string;
  owner_id: string;
  version: number;
  video_path: string | null;
  thumbnail_path: string | null;
  bytes: number | null;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  fingerprint: string | null;
};

export async function listCloudAssets(): Promise<{ ok: true; assets: CloudAsset[] } | { ok: false; error: string }> {
  const [{ data: auth }, { data, error }] = await Promise.all([
    supabase.auth.getSession(),
    supabase.from('signal_control_assets').select('preset_id, owner_id, version, video_path, thumbnail_path, bytes, duration_sec, width, height, fingerprint').abortSignal(AbortSignal.timeout(8000)),
  ]);
  const userId = auth.session?.user.id;
  if (error || !userId) return { ok: false, error: unavailable(error) };
  const admin = await supabase.rpc('is_portal_admin').abortSignal(AbortSignal.timeout(8000));
  if (admin.error) return { ok: false, error: 'Private cloud library unavailable.' };
  return { ok: true, assets: pickCloudRows((data ?? []) as CloudAsset[], userId, admin.data === true) };
}

export async function signedUrl(path: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
  return error ? null : data.signedUrl;
}

const extensionFor = (type: string) => ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[type] ?? null;

export type CloudObject = { path: string; bytes: number; mimeType: string; updatedAt: string; own: boolean };

/**
 * Video objects in the private bucket that this person may read: their own library and files shared with them. The
 * database function applies the same rule as the storage policy.
 */
export const listCloudVideos = (presetId: string) => listCloudObjects(presetId, /\.(mp4|webm)$/i);

/** The same listing for any file type the private bucket holds (overlay artwork can be a picture). */
export async function listCloudObjects(presetId: string, types: RegExp): Promise<{ ok: true; objects: CloudObject[] } | { ok: false; error: string }> {
  if (!/^\d{3}$/.test(presetId)) return { ok: false, error: 'A cloud folder is a three-digit preset number.' };
  const { data, error } = await supabase.rpc('signal_control_visible_media').abortSignal(AbortSignal.timeout(8000));
  if (error) return { ok: false, error: unavailable(error) };
  const objects = ((data ?? []) as { path: string; bytes: number; mime_type: string; updated_at: string | null; own: boolean }[])
    .filter((o) => inPresetFolder(o.path, presetId) && types.test(o.path))
    .map((o) => ({ path: o.path, bytes: Number(o.bytes ?? 0), mimeType: String(o.mime_type ?? ''), updatedAt: o.updated_at ?? '', own: o.own === true }));
  return { ok: true, objects };
}

/** Can this person still read this object? null = could not ask (offline or refused). */
export async function cloudObjectExists(path: string): Promise<boolean | null> {
  const listed = await listCloudVideos(presetOfPath(path) ?? '');
  return listed.ok ? listed.objects.some((o) => o.path === path) : null;
}

export type UploadResult = { ok: true; version: number } | { ok: false; error: string };

/** Administrator-only (enforced by RLS). A replacement is a new object and a new version; the old object is kept for rollback. */
export async function uploadCloudAsset(
  presetId: string,
  file: Blob,
  kind: 'video' | 'thumbnail',
  meta: { durationSec?: number; width?: number; height?: number; fingerprint?: string },
): Promise<UploadResult> {
  const extension = extensionFor(file.type);
  if (!extension) return { ok: false, error: `Unsupported file type (${file.type || 'unknown'}).` };
  if (file.size > CLOUD_OBJECT_LIMIT_BYTES) return { ok: false, error: `This file is ${(file.size / 1e6).toFixed(0)} MB. Cloud storage accepts at most ${CLOUD_OBJECT_LIMIT_BYTES / 1e6} MB per file on the current plan — keep it as local media.` };
  const userId = (await supabase.auth.getSession()).data.session?.user.id;
  if (!userId) return { ok: false, error: 'Sign in again to upload.' };
  const current = await supabase.from('signal_control_assets').select('version').eq('owner_id', userId).eq('preset_id', presetId).maybeSingle();
  if (current.error) return { ok: false, error: unavailable(current.error) };
  const version = (current.data?.version ?? 0) + 1;
  const path = `${ownFolder(userId, presetId)}/${kind}-v${version}-${Date.now()}.${extension}`;
  const uploaded = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, cacheControl: '31536000', upsert: false });
  if (uploaded.error) return { ok: false, error: 'Upload was refused. Only portal administrators can add cloud media.' };
  const row = kind === 'video'
    ? { video_path: path, bytes: file.size, duration_sec: meta.durationSec ?? null, width: meta.width ?? null, height: meta.height ?? null, fingerprint: meta.fingerprint ?? null }
    : { thumbnail_path: path };
  const saved = await supabase.from('signal_control_assets').upsert({ owner_id: userId, preset_id: presetId, version, updated_at: new Date().toISOString(), ...row }, { onConflict: 'owner_id,preset_id' });
  if (saved.error) {
    await supabase.storage.from(BUCKET).remove([path]);
    return { ok: false, error: 'The upload could not be recorded.' };
  }
  return { ok: true, version };
}
