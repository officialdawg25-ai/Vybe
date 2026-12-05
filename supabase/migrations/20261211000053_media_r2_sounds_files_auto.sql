-- Sounds and chat files on Cloudflare R2 too, and the copy job on a switch (media infrastructure, after migration 52).
--
--  * Voice notes (comments, chats, memory replies) and songs from a member's device now go straight to R2 like pictures
--    ('<owner>/r2-<id>.<ext>', key 'media/<path>'), and chat files (plain or end-to-end encrypted) too (key
--    'attachments/<path>'). media_objects says which bucket a record belongs to.
--  * The copy job also copies existing sounds and chat files to R2 (each file keeps its path; nothing is deleted from
--    Supabase Storage, and a file without a record is still served from there).
--  * Automatic copying: an admin switch. While it is on, the database calls the media-move function every 5 minutes, which
--    copies the next batch of pictures, sounds, files and videos. Off by default.
-- Rollback: turn the switch off; delete a media_objects row and that file is served from Supabase Storage again.

alter table public.media_objects add column if not exists bucket text not null default 'media';
alter table public.media_objects drop constraint if exists media_objects_bucket_check;
alter table public.media_objects add constraint media_objects_bucket_check check (bucket in ('media', 'attachments'));
alter table public.media_objects drop constraint if exists media_objects_content_type_check;
alter table public.media_objects add constraint media_objects_content_type_check check (
  content_type ~ '^[a-z]+/[A-Za-z0-9.+-]{1,100}$'
  and (bucket = 'attachments' or content_type ~ '^(image/(jpeg|png|webp|gif)|audio/(mpeg|mp4|x-m4a|aac|wav|x-wav|ogg|opus|flac|webm))$'));

-- Only media-bucket records count for posts, comments, profiles and the rest (a chat file can never stand in for them).
create or replace function public.media_uploaded(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p is null
      or exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = p)
      or exists (select 1 from public.stream_videos s where s.media_path = p and s.status in ('queued', 'ready') and p like s.owner::text || '/stream-%')
      or exists (select 1 from public.media_objects m where m.path = p and m.bucket = 'media' and p like m.owner::text || '/%');
$$;
revoke execute on function public.media_uploaded(text) from public, anon, authenticated;

-- In use now also covers chat files.
create or replace function public.media_in_use(x text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.posts p where p.media_path = x or p.music_path = x)
      or exists (select 1 from public.post_media pm where pm.path = x or pm.poster_path = x or pm.display_path = x)
      or exists (select 1 from public.comments c where c.audio_path = x or c.video_path = x)
      or exists (select 1 from public.profiles pr where pr.avatar_path = x or pr.cover_path = x or pr.avatar_motion_path = x)
      or exists (select 1 from public.events e where e.cover_path = x or e.hero_video_path = x)
      or exists (select 1 from public.event_lineup l where l.image_path = x)
      or exists (select 1 from public.communities c where c.cover_path = x or c.avatar_path = x)
      or exists (select 1 from public.memories m where m.media_path = x or m.music_path = x)
      or exists (select 1 from public.memory_replies r where r.audio_path = x)
      or exists (select 1 from public.messages m where m.media_path = x or m.audio_path = x or m.file_path = x)
      or exists (select 1 from public.organizations o where o.avatar_path = x or o.cover_path = x)
      or exists (select 1 from public.media_assets a where a.path = x or a.thumb_path = x)
      or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = x)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = x)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = x);
$$;
revoke execute on function public.media_in_use(text) from public, anon, authenticated;

-- Whether the signed-in member may open a chat file: their own, or one sent in a conversation they belong to (the same rule
-- as the attachments bucket). The media-url function asks this as the member before signing an R2 link.
create or replace function public.attachment_visible(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$', false) and auth.uid() is not null and (
    split_part(p, '/', 1) = auth.uid()::text
    or exists (select 1 from public.messages m where m.file_path = p and public.is_conversation_member(m.conversation_id)));
$$;
revoke execute on function public.attachment_visible(text) from public, anon;
grant execute on function public.attachment_visible(text) to authenticated;

-- What the copy job still has to move to R2: pictures and sounds in the media bucket, and chat files, that something uses
-- and that have no R2 record or recorded failure yet.
drop function if exists public.r2_copy_candidates(integer);
drop function if exists public.r2_copy_pending();
create function public.r2_copy_pending()
returns table (bucket text, path text, owner uuid, content_type text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, o.name, ((storage.foldername(o.name))[1])::uuid,
         coalesce(nullif(o.metadata->>'mimetype', ''),
           case lower(substring(o.name from '\.([A-Za-z0-9]+)$'))
             when 'png' then 'image/png' when 'gif' then 'image/gif' when 'webp' then 'image/webp' when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg'
             when 'mp3' then 'audio/mpeg' when 'm4a' then 'audio/x-m4a' when 'aac' then 'audio/aac' when 'wav' then 'audio/wav' when 'ogg' then 'audio/ogg'
             when 'opus' then 'audio/opus' when 'flac' then 'audio/flac' when 'weba' then 'audio/webm'
             else 'application/octet-stream' end),
         coalesce((o.metadata->>'size')::bigint, 0)
    from storage.objects o
   where o.bucket_id in ('media', 'attachments')
     and o.name ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'
     and (o.bucket_id = 'attachments'
          or o.metadata->>'mimetype' in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
          or o.metadata->>'mimetype' ~ '^audio/'
          or (coalesce(o.metadata->>'mimetype', '') = '' and o.name ~* '\.(jpe?g|png|webp|gif|mp3|m4a|aac|wav|ogg|opus|flac|weba)$'))
     and not exists (select 1 from public.media_objects m where m.path = o.name)
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'r2')
     and case when o.bucket_id = 'attachments' then exists (select 1 from public.messages m where m.file_path = o.name) else public.media_in_use(o.name) end;
$$;
create function public.r2_copy_candidates(p_limit integer default 20)
returns table (bucket text, path text, owner uuid, content_type text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select * from public.r2_copy_pending() c order by c.bytes, c.path limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.r2_copy_pending(), public.r2_copy_candidates(integer) from public, anon, authenticated;

-- Direct uploads never used, after a day (now with the bucket, so the function deletes the right key).
drop function if exists public.r2_orphans(integer);
create function public.r2_orphans(p_limit integer default 50)
returns table (path text, bucket text)
language sql stable security definer set search_path = '' as $$
  select m.path, m.bucket from public.media_objects m
   where m.source = 'upload' and m.created_at < now() - interval '1 day' and not public.media_in_use(m.path)
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.r2_orphans(integer) from public, anon, authenticated;

-- Progress for the admin page: pictures, sounds, chat files and videos.
drop function if exists public.media_move_progress();
create function public.media_move_progress()
returns table (kind text, moved bigint, remaining bigint, failed bigint)
language sql stable security definer set search_path = '' as $$
  with pending as (select * from public.r2_copy_pending()),
       moved as (select * from public.media_objects where source = 'copy'),
       fails as (select f.path from public.media_copy_failures f where f.target = 'r2')
  select 'pictures', (select count(*) from moved where bucket = 'media' and content_type like 'image/%'),
         (select count(*) from pending where bucket = 'media' and content_type like 'image/%'),
         (select count(*) from fails where path ~* '\.(jpe?g|png|webp|gif)$')
  union all
  select 'sounds', (select count(*) from moved where bucket = 'media' and content_type like 'audio/%'),
         (select count(*) from pending where bucket = 'media' and content_type not like 'image/%'),
         (select count(*) from fails where path ~* '\.(mp3|m4a|aac|wav|ogg|opus|flac|weba|webm)$' and not exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = fails.path))
  union all
  select 'files', (select count(*) from moved where bucket = 'attachments'),
         (select count(*) from pending where bucket = 'attachments'),
         (select count(*) from fails where exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = fails.path))
  union all
  select 'videos', (select count(*) from public.stream_videos where media_path not like '%/stream-%'), (select count(*) from public.stream_copy_pending()),
         (select count(*) from public.media_copy_failures where target = 'stream');
$$;
revoke execute on function public.media_move_progress() from public, anon, authenticated;

-- ---------------------------------------------------------------- automatic copying (admin switch)
create table if not exists public.media_move_auto (
  id          boolean primary key default true check (id),
  enabled     boolean not null default false,
  changed_by  uuid,
  changed_at  timestamptz,
  last_run_at timestamptz,
  last_result text check (last_result is null or char_length(last_result) <= 500)
);
insert into public.media_move_auto (id) values (true) on conflict (id) do nothing;
alter table public.media_move_auto enable row level security;
revoke all on public.media_move_auto from anon, authenticated;

create schema if not exists vybe_private;
create table if not exists vybe_private.workers (name text primary key, key text not null check (char_length(key) >= 32), url text);
insert into vybe_private.workers (name, key) values ('media-move', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text)) on conflict (name) do nothing;

-- The switch (the media-url function calls this after checking the caller is an admin, passing its own media-move URL).
create or replace function public.media_auto_set(p_on boolean, p_by uuid, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_url is not null and p_url !~ '^https://[a-z0-9.-]+/functions/v1/media-move$' then raise exception 'bad worker url' using errcode = '22023'; end if;
  update public.media_move_auto set enabled = coalesce(p_on, false), changed_by = p_by, changed_at = now() where id;
  if p_url is not null then update vybe_private.workers set url = p_url where name = 'media-move'; end if;
end $$;
create or replace function public.media_auto_state() returns table (enabled boolean, changed_at timestamptz, last_run_at timestamptz, last_result text)
language sql stable security definer set search_path = '' as $$
  select a.enabled, a.changed_at, a.last_run_at, a.last_result from public.media_move_auto a where a.id;
$$;
create or replace function public.media_worker_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select w.key = p_key from vybe_private.workers w where w.name = 'media-move'), false)
     and coalesce(char_length(p_key), 0) >= 32
     and coalesce((select a.enabled from public.media_move_auto a where a.id), false);
$$;
create or replace function public.media_auto_ran(p_result text) returns void
language sql security definer set search_path = '' as $$
  update public.media_move_auto set last_run_at = now(), last_result = left(p_result, 500) where id;
$$;
revoke execute on function public.media_auto_set(boolean, uuid, text), public.media_auto_state(), public.media_worker_ok(text), public.media_auto_ran(text) from public, anon, authenticated;

-- Every 5 minutes while the switch is on (and the function's address is known), if pg_cron and pg_net are available.
do $$ begin
  begin create extension if not exists pg_net with schema extensions; exception when others then null; end;
  begin create extension if not exists pg_cron; exception when others then null; end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('vybe-media-move', '*/5 * * * *', $job$
      select net.http_post(url := w.url, body := '{}'::jsonb,
                           headers := jsonb_build_object('Authorization', 'Bearer ' || w.key, 'Content-Type', 'application/json'),
                           timeout_milliseconds := 5000)
        from vybe_private.workers w join public.media_move_auto a on a.id
       where w.name = 'media-move' and w.url is not null and a.enabled
    $job$);
  end if;
exception when others then null;
end $$;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.media_objects, public.media_copy_failures to service_role;
    grant select, update on public.media_move_auto to service_role;
    grant execute on function public.r2_copy_pending(), public.r2_copy_candidates(integer), public.r2_orphans(integer), public.media_move_progress(),
      public.media_in_use(text), public.media_auto_set(boolean, uuid, text), public.media_auto_state(), public.media_worker_ok(text), public.media_auto_ran(text) to service_role;
  end if;
end $$;
