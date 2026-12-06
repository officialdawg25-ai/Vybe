-- Brand media on Cloudflare R2 (after migrations 52 and 53): the hero, billboard and promo creatives, Discover tile covers
-- and the admin music catalogue (artwork and previews), all from the public `brand` bucket.
--
--  * Uploads are unchanged (admins and campaign owners still upload to the `brand` bucket, so every existing upload rule and
--    check keeps working). The copy job then copies each file to R2 under 'brand/<path>' and records it here.
--  * The app asks the public brand-media function for a brand file; it redirects to the R2 copy when there is one and the
--    original still exists, otherwise to the Supabase public address exactly as before.
--  * Nothing is deleted from Supabase Storage. A file removed there stops being served (its R2 copy is cleared by the
--    admin clean-up).
-- Rollback: delete rows from brand_objects and those files are served from Supabase Storage again.

create table if not exists public.brand_objects (
  path         text primary key check (path ~ '^(hero|promo|music|discover)/(o-[0-9a-f-]{36}/)?[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm|mp3|m4a|ogg)$'),
  bytes        bigint not null check (bytes > 0),
  content_type text not null check (content_type ~ '^(image/(jpeg|png|webp)|video/(mp4|webm)|audio/(mpeg|mp4|x-m4a|ogg))$'),
  sha256       text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  copied_at    timestamptz not null default now()
);
alter table public.brand_objects enable row level security;
revoke all on public.brand_objects from anon, authenticated;

-- Served from R2 only while the original is still in the bucket (a creative an admin removed is not served from anywhere).
create or replace function public.brand_on_r2(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.brand_objects b join storage.objects o on o.bucket_id = 'brand' and o.name = b.path where b.path = p);
$$;

-- Brand files still to copy: in the bucket, of a type the app serves, without an R2 record or a recorded failure.
create or replace function public.brand_copy_pending()
returns table (path text, content_type text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select o.name,
         coalesce(nullif(o.metadata->>'mimetype', ''),
           case lower(substring(o.name from '\.([a-z0-9]+)$'))
             when 'jpg' then 'image/jpeg' when 'png' then 'image/png' when 'webp' then 'image/webp' when 'mp4' then 'video/mp4'
             when 'webm' then 'video/webm' when 'mp3' then 'audio/mpeg' when 'm4a' then 'audio/x-m4a' when 'ogg' then 'audio/ogg' end),
         coalesce((o.metadata->>'size')::bigint, 0)
    from storage.objects o
   where o.bucket_id = 'brand'
     and o.name ~ '^(hero|promo|music|discover)/(o-[0-9a-f-]{36}/)?[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm|mp3|m4a|ogg)$'
     and not exists (select 1 from public.brand_objects b where b.path = o.name)
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'r2');
$$;
create or replace function public.brand_copy_candidates(p_limit integer default 20)
returns table (path text, content_type text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select * from public.brand_copy_pending() c order by c.bytes, c.path limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

-- R2 copies whose original was removed from the bucket (an admin replaced or deleted a creative): cleared by the clean-up.
create or replace function public.brand_orphans(p_limit integer default 50)
returns table (path text)
language sql stable security definer set search_path = '' as $$
  select b.path from public.brand_objects b
   where not exists (select 1 from storage.objects o where o.bucket_id = 'brand' and o.name = b.path)
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- Progress for the admin page now includes brand media.
drop function if exists public.media_move_progress();
create function public.media_move_progress()
returns table (kind text, moved bigint, remaining bigint, failed bigint)
language sql stable security definer set search_path = '' as $$
  with pending as (select * from public.r2_copy_pending()),
       moved as (select * from public.media_objects where source = 'copy'),
       fails as (select f.path from public.media_copy_failures f where f.target = 'r2')
  select 'pictures', (select count(*) from moved where bucket = 'media' and content_type like 'image/%'),
         (select count(*) from pending where bucket = 'media' and content_type like 'image/%'),
         (select count(*) from fails where path ~* '^[0-9a-f-]{36}/.*\.(jpe?g|png|webp|gif)$')
  union all
  select 'sounds', (select count(*) from moved where bucket = 'media' and content_type like 'audio/%'),
         (select count(*) from pending where bucket = 'media' and content_type not like 'image/%'),
         (select count(*) from fails where path ~* '^[0-9a-f-]{36}/.*\.(mp3|m4a|aac|wav|ogg|opus|flac|weba|webm)$' and not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = fails.path))
  union all
  select 'files', (select count(*) from moved where bucket = 'attachments'),
         (select count(*) from pending where bucket = 'attachments'),
         (select count(*) from fails where exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = fails.path))
  union all
  select 'brand', (select count(*) from public.brand_objects), (select count(*) from public.brand_copy_pending()),
         (select count(*) from fails where path ~ '^(hero|promo|music|discover)/')
  union all
  select 'videos', (select count(*) from public.stream_videos where media_path not like '%/stream-%'), (select count(*) from public.stream_copy_pending()),
         (select count(*) from public.media_copy_failures where target = 'stream');
$$;

revoke execute on function public.brand_on_r2(text), public.brand_copy_pending(), public.brand_copy_candidates(integer), public.brand_orphans(integer),
  public.media_move_progress() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.brand_objects to service_role;
    grant execute on function public.brand_on_r2(text), public.brand_copy_pending(), public.brand_copy_candidates(integer), public.brand_orphans(integer),
      public.media_move_progress() to service_role;
  end if;
end $$;
