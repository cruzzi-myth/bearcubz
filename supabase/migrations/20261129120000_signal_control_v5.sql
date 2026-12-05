-- ============================================================
-- SIGNAL CONTROL V5 — authorization and private visual media.
--
-- Who may use Signal Control: active portal administrators (the owner) and rows an owner adds to
-- signal_control_operators. Collaboration membership grants NOTHING here, and being an operator grants
-- nothing in any collaboration table, bucket or function.
--
-- Additive only: no existing table, policy, function or bucket is altered.
--
-- Authorize a performance operator (owner, SQL editor — there is deliberately no client write path):
--   insert into public.signal_control_operators (user_id, note, granted_by)
--   values ('<operator auth uid>', 'VJ for Liquid Hour', '<your admin uid>');
-- Revoke:
--   update public.signal_control_operators set revoked_at = now() where user_id = '<operator auth uid>';
--
-- Rollback:
--   drop policy signal_control_media_read on storage.objects;
--   drop policy signal_control_media_admin_insert on storage.objects;
--   drop policy signal_control_media_admin_update on storage.objects;
--   drop policy signal_control_media_admin_delete on storage.objects;
--   drop table public.signal_control_assets;
--   drop function public.has_signal_control_access();
--   drop table public.signal_control_operators;
--   -- then empty and delete the 'signal-control-media' bucket in the dashboard.
-- ============================================================

create table public.signal_control_operators (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text null check (note is null or char_length(note) <= 200),
  granted_by uuid null references auth.users(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz null
);
alter table public.signal_control_operators enable row level security;
-- No client role may read or write this table; it is consulted only through the function below.
revoke all on table public.signal_control_operators from anon, authenticated;

-- Takes no argument on purpose: a caller can only ever ask about themselves.
create function public.has_signal_control_access()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select auth.uid() is not null and (
    public.is_portal_admin(auth.uid())
    or exists (
      select 1 from public.signal_control_operators o
      where o.user_id = auth.uid() and o.revoked_at is null
    )
  );
$$;
revoke all on function public.has_signal_control_access() from public, anon;
grant execute on function public.has_signal_control_access() to authenticated;

create table public.signal_control_assets (
  preset_id text primary key check (preset_id ~ '^[0-9]{3}$'),
  version integer not null default 1 check (version >= 1),
  video_path text null check (video_path is null or video_path ~ '^presets/[0-9]{3}/[A-Za-z0-9._-]+$'),
  thumbnail_path text null check (thumbnail_path is null or thumbnail_path ~ '^presets/[0-9]{3}/[A-Za-z0-9._-]+$'),
  bytes bigint null check (bytes is null or bytes > 0),
  duration_sec numeric null check (duration_sec is null or duration_sec > 0),
  width integer null check (width is null or width > 0),
  height integer null check (height is null or height > 0),
  fingerprint text null check (fingerprint is null or fingerprint ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);
alter table public.signal_control_assets enable row level security;
revoke all on table public.signal_control_assets from anon, authenticated;
grant select, insert, update, delete on table public.signal_control_assets to authenticated;

create policy signal_control_assets_read on public.signal_control_assets
  for select to authenticated using (public.has_signal_control_access());
create policy signal_control_assets_admin_insert on public.signal_control_assets
  for insert to authenticated with check (public.is_portal_admin());
create policy signal_control_assets_admin_update on public.signal_control_assets
  for update to authenticated using (public.is_portal_admin()) with check (public.is_portal_admin());
create policy signal_control_assets_admin_delete on public.signal_control_assets
  for delete to authenticated using (public.is_portal_admin());

-- Private bucket. No per-bucket size limit is set here, so the project's global object limit applies
-- (50 MB on the Free plan).
insert into storage.buckets (id, name, public, allowed_mime_types)
values ('signal-control-media', 'signal-control-media', false,
        array['video/mp4', 'video/webm', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy signal_control_media_read on storage.objects
  for select to authenticated
  using (bucket_id = 'signal-control-media' and public.has_signal_control_access());
create policy signal_control_media_admin_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'signal-control-media' and public.is_portal_admin());
create policy signal_control_media_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'signal-control-media' and public.is_portal_admin())
  with check (bucket_id = 'signal-control-media' and public.is_portal_admin());
create policy signal_control_media_admin_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'signal-control-media' and public.is_portal_admin());
