-- Signal Control Link installer distribution (administrator-only).
-- One PRIVATE bucket. No storage.objects policy is added for anon or authenticated users: nobody can list, read or write it through the
-- API with their own token. Only the signal-control-installer-link Edge Function (service role, after is_portal_admin()) issues a
-- 10-minute signed download URL for one named package. Uploads are done by the owner in the dashboard.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('signal-control-installers', 'signal-control-installers', false, 10485760, array['application/zip', 'text/plain'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
