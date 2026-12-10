-- Media off Supabase Storage (media infrastructure, phases 2–4).
--
--  * Photos and pictures go to the private Cloudflare R2 bucket. New uploads go there directly from the phone (a
--    15-minute signed PUT from the media-url edge function, which then checks the file); their path is
--    '<owner>/r2-<id>.<ext>'. Existing pictures are COPIED to R2 under their existing path by an admin job, which checks
--    size and SHA-256 before recording the copy. The R2 object key is always 'media/' || path.
--  * Every video goes to Cloudflare Stream (migration 51): new ones directly, existing ones copied server to server by the
--    same admin job (any video the app uses, not only posts).
--  * One record per path says where its bytes are served from (media_objects; stream_videos for video). A path without a
--    record is served from Supabase Storage as before. Rollback: delete a record and that file is served from Supabase
--    again. Nothing here or in the job deletes anything from Supabase Storage.
--
-- Nothing here is readable or writable by app users; the edge function uses it with the service role after checking
-- visibility with the caller's own row security (media_visible_many, migration 51).

create table if not exists public.media_objects (
  path         text primary key check (char_length(path) between 3 and 300 and path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'),
  owner        uuid not null,
  bytes        bigint not null check (bytes > 0),
  content_type text not null check (content_type ~ '^image/(jpeg|png|webp|gif)$'),
  sha256       text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  source       text not null check (source in ('upload', 'copy')),
  created_at   timestamptz not null default now()
);
create index if not exists media_objects_owner_idx on public.media_objects (owner);
create index if not exists media_objects_upload_idx on public.media_objects (created_at) where source = 'upload';
alter table public.media_objects enable row level security;
revoke all on public.media_objects from anon, authenticated;

-- Files the copy job could not move (damaged, missing, a type Stream or R2 refuses): skipped so the job moves on, kept
-- for the admin page. Deleting a row makes the job try that file again.
create table if not exists public.media_copy_failures (
  path   text not null,
  target text not null check (target in ('r2', 'stream')),
  error  text not null check (char_length(error) <= 500),
  at     timestamptz not null default now(),
  primary key (path, target)
);
alter table public.media_copy_failures enable row level security;
revoke all on public.media_copy_failures from anon, authenticated;

-- A direct R2 upload counts as uploaded once the function has checked it (it has a record).
create or replace function public.media_uploaded(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p is null
      or exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = p)
      or exists (select 1 from public.stream_videos s where s.media_path = p and s.status in ('queued', 'ready') and p like s.owner::text || '/stream-%')
      or exists (select 1 from public.media_objects m where m.path = p and p like m.owner::text || '/%');
$$;
revoke execute on function public.media_uploaded(text) from public, anon, authenticated;

-- A profile clip may be a video uploaded straight to Stream (confirmed, the member's own); the app checks its length
-- and 8 MB size before uploading. A stored clip keeps migration 38's check.
create or replace function public.trg_profiles_motion_ok() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.avatar_motion_path is null then return new; end if;
  if tg_op = 'UPDATE' and new.avatar_motion_path is not distinct from old.avatar_motion_path then return new; end if;
  if new.avatar_motion_path not like new.id::text || '/%' then
    raise exception 'A profile clip must be your own upload' using errcode = '23514';
  end if;
  if exists (select 1 from public.stream_videos s where s.media_path = new.avatar_motion_path and s.owner = new.id and s.status in ('queued', 'ready')) then
    return new;
  end if;
  if not exists (select 1 from storage.objects o
                 where o.bucket_id = 'media' and o.name = new.avatar_motion_path
                   and coalesce(o.metadata ->> 'mimetype', '') in ('video/mp4', 'video/webm')
                   and coalesce((o.metadata ->> 'size')::bigint, 0) <= 8 * 1024 * 1024) then
    raise exception 'The clip has not finished uploading, or is not an MP4/WebM file of 8 MB or less' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.trg_profiles_motion_ok() from public, anon, authenticated;

-- An event's hero video may be a Stream upload.
alter table public.events drop constraint if exists events_hero_video_kind;
alter table public.events add constraint events_hero_video_kind
  check (hero_video_path is null or hero_video_path ~ '^[0-9a-f-]{36}/([0-9a-f-]{36}\.(mp4|webm|mov)|stream-[0-9a-f]{32})$');

-- Whether any record in the app still uses this file (the same columns media_visible_many checks).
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
      or exists (select 1 from public.messages m where m.media_path = x or m.audio_path = x)
      or exists (select 1 from public.organizations o where o.avatar_path = x or o.cover_path = x)
      or exists (select 1 from public.media_assets a where a.path = x or a.thumb_path = x)
      or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = x)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = x)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = x);
$$;
revoke execute on function public.media_in_use(text) from public, anon, authenticated;

-- Stored pictures the app uses that have no R2 copy yet, oldest first (the admin copy job works through these).
create or replace function public.r2_copy_pending()
returns table (path text, owner uuid, content_type text)
language sql stable security definer set search_path = '' as $$
  select o.name, ((storage.foldername(o.name))[1])::uuid,
         coalesce(nullif(o.metadata->>'mimetype', ''), case lower(substring(o.name from '\.([A-Za-z0-9]+)$')) when 'png' then 'image/png' when 'gif' then 'image/gif' when 'webp' then 'image/webp' else 'image/jpeg' end)
    from storage.objects o
   where o.bucket_id = 'media'
     and o.name ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'
     and (o.metadata->>'mimetype' in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
          or (coalesce(o.metadata->>'mimetype', '') = '' and o.name ~* '\.(jpe?g|png|webp|gif)$'))
     and not exists (select 1 from public.media_objects m where m.path = o.name)
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'r2')
     and public.media_in_use(o.name);
$$;
create or replace function public.r2_copy_candidates(p_limit integer default 20)
returns table (path text, owner uuid, content_type text)
language sql stable security definer set search_path = '' as $$
  select * from public.r2_copy_pending() c order by c.path limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.r2_copy_pending(), public.r2_copy_candidates(integer) from public, anon, authenticated;

-- Videos to copy to Stream: every stored video the app uses (posts, reels, chat, comments, memories, avatars, events,
-- portfolio, library), not only posts as in migration 51.
create or replace function public.stream_copy_pending()
returns table (media_path text, owner uuid)
language sql stable security definer set search_path = '' as $$
  select o.name, ((storage.foldername(o.name))[1])::uuid
    from storage.objects o
   where o.bucket_id = 'media'
     and o.name ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'
     and (o.metadata->>'mimetype' like 'video/%' or (coalesce(o.metadata->>'mimetype', '') = '' and o.name ~* '\.(mp4|mov|webm|m4v)$'))
     and not exists (select 1 from public.stream_videos s where s.media_path = o.name)
     and not exists (select 1 from public.post_media pm where pm.display_path = o.name)        -- smaller copies: Stream sizes itself
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'stream')
     and public.media_in_use(o.name);
$$;
create or replace function public.stream_backfill_candidates(p_limit integer default 20)
returns table (media_path text, owner uuid)
language sql stable security definer set search_path = '' as $$
  select * from public.stream_copy_pending() c order by c.media_path limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.stream_copy_pending(), public.stream_backfill_candidates(integer) from public, anon, authenticated;

-- Direct R2 uploads that never ended up in use (an abandoned draft), after a day. Copies of stored files are never
-- listed: their original is still in Supabase Storage and nothing is deleted from there.
create or replace function public.r2_orphans(p_limit integer default 50)
returns table (path text)
language sql stable security definer set search_path = '' as $$
  select m.path from public.media_objects m
   where m.source = 'upload' and m.created_at < now() - interval '1 day' and not public.media_in_use(m.path)
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.r2_orphans(integer) from public, anon, authenticated;

-- Stream videos no longer in use anywhere (replaces migration 51's list, which named each table itself).
create or replace function public.stream_orphans(p_limit integer default 50)
returns table (media_path text, uid text)
language sql stable security definer set search_path = '' as $$
  select s.media_path, s.uid from public.stream_videos s
   where s.created_at < now() - interval '1 day' and not public.media_in_use(s.media_path)
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.stream_orphans(integer) from public, anon, authenticated;

-- Progress for the admin page: how much is still served from Supabase Storage.
create or replace function public.media_move_progress()
returns table (kind text, moved bigint, remaining bigint, failed bigint)
language sql stable security definer set search_path = '' as $$
  select 'pictures', (select count(*) from public.media_objects where source = 'copy'), (select count(*) from public.r2_copy_pending()),
         (select count(*) from public.media_copy_failures where target = 'r2')
  union all
  select 'videos', (select count(*) from public.stream_videos where media_path not like '%/stream-%'), (select count(*) from public.stream_copy_pending()),
         (select count(*) from public.media_copy_failures where target = 'stream');
$$;
revoke execute on function public.media_move_progress() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.media_objects, public.media_copy_failures to service_role;
    grant execute on function public.r2_copy_pending(), public.stream_copy_pending(), public.r2_copy_candidates(integer), public.stream_backfill_candidates(integer), public.r2_orphans(integer),
      public.stream_orphans(integer), public.media_move_progress(), public.media_in_use(text) to service_role;
  end if;
end $$;
