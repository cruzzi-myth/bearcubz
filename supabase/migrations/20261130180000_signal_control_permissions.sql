-- ============================================================
-- SIGNAL CONTROL V5 — permission levels, private libraries and explicit sharing.
--
-- Levels (who may open the workstation):
--   owner       an active portal administrator. Full administrative access. Fixed by portal_admins.
--   operator    an authorized visual operator.
--   artist      an authorized artist: only while an active member of a collaboration.
--   restricted  everyone else (no row, or a revoked one). No access.
--
-- Private cloud media (who may read which file):
--   * every object belongs to one library: u/<owner id>/presets/NNN/file. Objects at the older presets/NNN/file layout
--     belong to the administrators' library.
--   * a person reads their own library, plus single objects an administrator has explicitly shared with them,
--     and only while they have workstation access. Administrators read everything.
--   * NO level, by itself, reads anyone else's library.
--   * writing stays as in 20261129120000: portal administrators only. Artists have no upload path here, so no
--     user-submitted file can arrive without the portal's scanning pipeline.
--
-- Builds on 20261129120000. Changes only Signal Control objects (its two tables, its functions and its storage
-- read policy). It writes to the existing portal_admin_audit_log. No other portal table, policy, function or bucket
-- is altered. Sends no e-mail and creates no account.
--
-- Rollback. It FAILS CLOSED: every non-administrator grant is revoked first, so returning to the older, wider read
-- rules exposes nothing to anyone but administrators. It deletes no media and no library rows.
--   update public.signal_control_operators set revoked_at = now() where revoked_at is null;
--   drop policy signal_control_assets_read on public.signal_control_assets;
--   create policy signal_control_assets_read on public.signal_control_assets
--     for select to authenticated using (public.has_signal_control_access());
--   drop policy signal_control_media_read on storage.objects;
--   create policy signal_control_media_read on storage.objects
--     for select to authenticated using (bucket_id = 'signal-control-media' and public.has_signal_control_access());
--   drop function public.signal_control_admin_share(uuid, uuid, boolean);
--   drop function public.signal_control_admin_media();
--   drop function public.signal_control_admin_set(uuid, text);
--   drop function public.signal_control_admin_find(text);
--   drop function public.signal_control_admin_list();
--   drop function public.signal_control_visible_media();
--   drop function public.signal_control_path_shared(text);
--   drop function public.signal_control_can_read(uuid, text);
--   drop table public.signal_control_shares;
--   create or replace function public.has_signal_control_access() returns boolean
--     language sql security definer set search_path = public stable as $$
--       select auth.uid() is not null and (public.is_portal_admin(auth.uid())
--         or exists (select 1 from public.signal_control_operators o where o.user_id = auth.uid() and o.revoked_at is null)); $$;
--   alter table public.signal_control_operators drop column level, drop column updated_at;
--   -- The library table keeps owner_id and its (owner_id, preset_id) key: harmless to the older rules. To remove
--   -- Signal Control completely, now run the rollback at the top of 20261129120000.
-- ============================================================

-- ---------- permission level ----------
alter table public.signal_control_operators
  add column level text not null default 'operator' check (level in ('operator', 'artist')),
  add column updated_at timestamptz not null default now();

-- Same name and grants as before, so every existing caller keeps working.
create or replace function public.has_signal_control_access()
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
        and (o.level = 'operator'
             or exists (select 1 from public.collaboration_members m where m.user_id = o.user_id and m.status = 'active'))
    )
  );
$$;

-- ---------- ownership of the cloud library ----------
alter table public.signal_control_assets add column owner_id uuid references auth.users(id) on delete cascade;
-- Anything already there was put there by an administrator. With rows but no administrator, the next line fails and
-- the whole migration is abandoned rather than guessing an owner.
update public.signal_control_assets
  set owner_id = (select a.user_id from public.portal_admins a where a.revoked_at is null order by a.granted_at, a.user_id limit 1);
alter table public.signal_control_assets alter column owner_id set not null;
alter table public.signal_control_assets alter column owner_id set default auth.uid();
alter table public.signal_control_assets drop constraint signal_control_assets_pkey;
alter table public.signal_control_assets add constraint signal_control_assets_pkey primary key (owner_id, preset_id);

-- A row may name the administrators' older layout, or a file inside its own owner's folder. Never someone else's.
alter table public.signal_control_assets drop constraint signal_control_assets_video_path_check;
alter table public.signal_control_assets drop constraint signal_control_assets_thumbnail_path_check;
alter table public.signal_control_assets add constraint signal_control_assets_video_path_check check (
  video_path is null or video_path ~ '^presets/[0-9]{3}/[A-Za-z0-9._-]+$'
  or (video_path ~ '^u/[0-9a-f-]{36}/presets/[0-9]{3}/[A-Za-z0-9._-]+$' and split_part(video_path, '/', 2) = owner_id::text));
alter table public.signal_control_assets add constraint signal_control_assets_thumbnail_path_check check (
  thumbnail_path is null or thumbnail_path ~ '^presets/[0-9]{3}/[A-Za-z0-9._-]+$'
  or (thumbnail_path ~ '^u/[0-9a-f-]{36}/presets/[0-9]{3}/[A-Za-z0-9._-]+$' and split_part(thumbnail_path, '/', 2) = owner_id::text));

-- ---------- explicit sharing, one file at a time ----------
-- Keyed by the storage object's id, not its path: a later file uploaded under the same name is a new object and is
-- not shared by an old entry.
create table public.signal_control_shares (
  object_id uuid not null,
  shared_with uuid not null references auth.users(id) on delete cascade,
  shared_by uuid null references auth.users(id) on delete set null,
  shared_at timestamptz not null default now(),
  primary key (object_id, shared_with)
);
alter table public.signal_control_shares enable row level security;
-- No client role may read or write this table; it is consulted only through the functions below.
revoke all on table public.signal_control_shares from anon, authenticated;

-- May the CALLER read this object of the private bucket?
create function public.signal_control_can_read(p_object_id uuid, p_name text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select auth.uid() is not null and (
    public.is_portal_admin(auth.uid())
    or (public.has_signal_control_access() and (
      (split_part(p_name, '/', 1) = 'u' and split_part(p_name, '/', 2) = auth.uid()::text)
      or exists (select 1 from public.signal_control_shares s where s.object_id = p_object_id and s.shared_with = auth.uid())
    ))
  );
$$;
revoke all on function public.signal_control_can_read(uuid, text) from public, anon;
grant execute on function public.signal_control_can_read(uuid, text) to authenticated;

-- Is the file at this path shared with the CALLER? Used to show them the library row that names it.
create function public.signal_control_path_shared(p_name text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select auth.uid() is not null and public.has_signal_control_access() and exists (
    select 1 from storage.objects o
    join public.signal_control_shares s on s.object_id = o.id and s.shared_with = auth.uid()
    where o.bucket_id = 'signal-control-media' and o.name = p_name);
$$;
revoke all on function public.signal_control_path_shared(text) from public, anon;
grant execute on function public.signal_control_path_shared(text) to authenticated;

-- Someone else's row is visible only when EVERY file it names is shared with the caller, so a row never reveals the
-- name of a file they were not given.
drop policy signal_control_assets_read on public.signal_control_assets;
create policy signal_control_assets_read on public.signal_control_assets
  for select to authenticated using (
    public.is_portal_admin()
    or (public.has_signal_control_access() and (
      owner_id = auth.uid()
      or ((video_path is not null or thumbnail_path is not null)
          and (video_path is null or public.signal_control_path_shared(video_path))
          and (thumbnail_path is null or public.signal_control_path_shared(thumbnail_path)))))
  );

drop policy signal_control_media_read on storage.objects;
create policy signal_control_media_read on storage.objects
  for select to authenticated
  using (bucket_id = 'signal-control-media' and public.signal_control_can_read(id, name));

-- Every file of the private bucket the CALLER may read, whoever's library it is in.
create function public.signal_control_visible_media()
returns table (object_id uuid, path text, bytes bigint, mime_type text, updated_at timestamptz, own boolean)
language sql
security definer
set search_path = public
stable
as $$
  select o.id, o.name,
         case when o.metadata ->> 'size' ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint else 0 end,
         coalesce(o.metadata ->> 'mimetype', ''), o.updated_at,
         split_part(o.name, '/', 1) = 'u' and split_part(o.name, '/', 2) = auth.uid()::text
  from storage.objects o
  where o.bucket_id = 'signal-control-media' and public.signal_control_can_read(o.id, o.name)
  order by o.name;
$$;
revoke all on function public.signal_control_visible_media() from public, anon;
grant execute on function public.signal_control_visible_media() to authenticated;

-- ---------- administrator management: each function refuses anyone who is not an active portal administrator ----------

-- Administrators, people with a grant, and active artists (who can be granted access).
create function public.signal_control_admin_list()
returns table (user_id uuid, email text, display_name text, level text, is_artist boolean, suspended boolean, shared_files bigint)
language plpgsql
security definer
set search_path = public
stable
as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.is_portal_admin(auth.uid()) then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  return query
    with people as (
      select a.user_id as id from public.portal_admins a where a.revoked_at is null
      union select o.user_id from public.signal_control_operators o where o.revoked_at is null
      union select m.user_id from public.collaboration_members m where m.status = 'active'
    ), facts as (
      select p.id,
             public.is_portal_admin(p.id) as owner,
             exists (select 1 from public.collaboration_members m where m.user_id = p.id and m.status = 'active') as artist
      from people p
    )
    select f.id,
           u.email::text,
           ap.display_name,
           case when f.owner then 'owner' else coalesce(o.level, 'restricted') end,
           f.artist,
           (not f.owner) and coalesce(o.level = 'artist', false) and not f.artist,
           (select count(*) from public.signal_control_shares s join storage.objects so on so.id = s.object_id and so.bucket_id = 'signal-control-media' where s.shared_with = f.id)
    from facts f
    join auth.users u on u.id = f.id
    left join public.artist_profiles ap on ap.user_id = f.id
    left join public.signal_control_operators o on o.user_id = f.id and o.revoked_at is null
    order by f.owner desc, (o.user_id is not null) desc, lower(coalesce(ap.display_name, u.email::text));
end;
$$;
revoke all on function public.signal_control_admin_list() from public, anon;
grant execute on function public.signal_control_admin_list() to authenticated;

-- An EXISTING account by its exact address, for a visual operator who is not an artist. Never creates or invites.
create function public.signal_control_admin_find(lookup_email text)
returns table (user_id uuid, email text)
language plpgsql
security definer
set search_path = public
stable
as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.is_portal_admin(auth.uid()) then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  return query
    select u.id, u.email::text from auth.users u where lower(u.email) = lower(trim(lookup_email)) limit 1;
end;
$$;
revoke all on function public.signal_control_admin_find(text) from public, anon;
grant execute on function public.signal_control_admin_find(text) to authenticated;

create function public.signal_control_admin_set(target_user uuid, new_level text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_portal_admin(auth.uid()) then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  if new_level is null or new_level not in ('operator', 'artist', 'restricted') then
    raise exception 'BAD_LEVEL';
  end if;
  if not exists (select 1 from auth.users u where u.id = target_user) then
    raise exception 'NO_SUCH_ACCOUNT';
  end if;
  if public.is_portal_admin(target_user) then
    raise exception 'OWNER_IS_FIXED';
  end if;
  if new_level = 'artist' and not exists (select 1 from public.collaboration_members m where m.user_id = target_user and m.status = 'active') then
    raise exception 'NOT_AN_ARTIST';
  end if;

  if new_level = 'restricted' then
    update public.signal_control_operators set revoked_at = now(), updated_at = now() where user_id = target_user and revoked_at is null;
    -- Removing access also ends every share, so granting again later starts with nothing shared.
    delete from public.signal_control_shares s where s.shared_with = target_user;
  else
    insert into public.signal_control_operators (user_id, level, granted_by)
    values (target_user, new_level, auth.uid())
    on conflict (user_id) do update
      set level = excluded.level, granted_by = excluded.granted_by, granted_at = now(), revoked_at = null, updated_at = now();
  end if;

  insert into public.portal_admin_audit_log (admin_id, action, target_table, target_id, details)
  values (auth.uid(), 'signal_control_permission', 'signal_control_operators', target_user, jsonb_build_object('level', new_level));
end;
$$;
revoke all on function public.signal_control_admin_set(uuid, text) from public, anon;
grant execute on function public.signal_control_admin_set(uuid, text) to authenticated;

-- Every file in the private bucket, whose library it is in, and who it is shared with.
create function public.signal_control_admin_media()
returns table (object_id uuid, path text, bytes bigint, owner_email text, shared_with uuid[])
language plpgsql
security definer
set search_path = public
stable
as $$
#variable_conflict use_column
begin
  if auth.uid() is null or not public.is_portal_admin(auth.uid()) then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  return query
    select o.id, o.name,
           case when o.metadata ->> 'size' ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint else 0 end,
           (select u.email::text from auth.users u where split_part(o.name, '/', 1) = 'u' and u.id::text = split_part(o.name, '/', 2)),
           coalesce((select array_agg(s.shared_with order by s.shared_with) from public.signal_control_shares s where s.object_id = o.id), '{}'::uuid[])
    from storage.objects o
    where o.bucket_id = 'signal-control-media'
    order by o.name;
end;
$$;
revoke all on function public.signal_control_admin_media() from public, anon;
grant execute on function public.signal_control_admin_media() to authenticated;

create function public.signal_control_admin_share(p_object_id uuid, target_user uuid, allow boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  object_name text;
begin
  if auth.uid() is null or not public.is_portal_admin(auth.uid()) then
    raise exception 'NOT_ADMIN' using errcode = '42501';
  end if;
  select o.name into object_name from storage.objects o where o.id = p_object_id and o.bucket_id = 'signal-control-media';
  if object_name is null then
    raise exception 'NO_SUCH_FILE';
  end if;
  if not exists (select 1 from auth.users u where u.id = target_user) then
    raise exception 'NO_SUCH_ACCOUNT';
  end if;
  if allow is null then
    raise exception 'BAD_REQUEST';
  end if;
  if allow then
    if public.is_portal_admin(target_user) then
      raise exception 'OWNER_IS_FIXED';
    end if;
    if not exists (select 1 from public.signal_control_operators o where o.user_id = target_user and o.revoked_at is null) then
      raise exception 'NO_ACCESS';
    end if;
    insert into public.signal_control_shares (object_id, shared_with, shared_by) values (p_object_id, target_user, auth.uid())
    on conflict (object_id, shared_with) do nothing;
  else
    delete from public.signal_control_shares s where s.object_id = p_object_id and s.shared_with = target_user;
  end if;

  insert into public.portal_admin_audit_log (admin_id, action, target_table, target_id, details)
  values (auth.uid(), case when allow then 'signal_control_share' else 'signal_control_unshare' end, 'signal_control_shares', target_user,
          jsonb_build_object('object_id', p_object_id, 'path', object_name));
end;
$$;
revoke all on function public.signal_control_admin_share(uuid, uuid, boolean) from public, anon;
grant execute on function public.signal_control_admin_share(uuid, uuid, boolean) to authenticated;
