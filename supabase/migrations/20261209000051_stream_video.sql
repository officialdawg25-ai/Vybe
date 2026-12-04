-- Cloudflare Stream delivery for post and reel videos (media infrastructure, phases 1–4).
--
-- New post and reel videos go from the phone straight to Cloudflare Stream (a one-time direct upload URL from the
-- stream-video edge function); nothing is stored in Supabase Storage for them. Their path in posts / post_media is
-- '<owner>/stream-<stream id>', so every existing ownership rule still applies, and media_uploaded() accepts it once the
-- function has confirmed the upload arrived. Videos uploaded before this keep their stored file and can be copied to
-- Stream (server to server); for those, the stored file stays the original and the fallback. Playback is adaptive HLS
-- with signed URLs (the Stream videos require them).
--
-- Nothing here is readable or writable by app users: only the edge function (service role) uses these tables, after
-- checking with the caller's own row security that they may see the post the video belongs to.

create table if not exists public.stream_videos (
  media_path  text primary key check (char_length(media_path) between 3 and 300),
  uid         text not null unique check (uid ~ '^[0-9a-f]{32}$'),
  owner       uuid not null references auth.users (id) on delete cascade,
  status      text not null default 'queued' check (status in ('uploading', 'queued', 'ready', 'error')),
  hls_url     text check (hls_url is null or hls_url ~ '^https://[a-z0-9.-]+/'),
  mp4_ready   boolean not null default false,       -- Stream's MP4 rendition exists (plain <video src> anywhere in the app)
  width       integer check (width is null or width between 1 and 10000),
  height      integer check (height is null or height between 1 and 10000),
  duration_s  numeric check (duration_s is null or duration_s >= 0),
  error       text check (error is null or char_length(error) <= 500),
  created_at  timestamptz not null default now(),
  checked_at  timestamptz not null default now(),
  ready_at    timestamptz
);
create index if not exists stream_videos_owner_idx on public.stream_videos (owner);
create index if not exists stream_videos_queued_idx on public.stream_videos (checked_at) where status = 'queued';

-- A direct upload counts as uploaded once the edge function has confirmed Stream received it (status queued or ready).
create or replace function public.media_uploaded(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p is null
      or exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = p)
      or exists (select 1 from public.stream_videos s where s.media_path = p and s.status in ('queued', 'ready') and p like s.owner::text || '/stream-%');
$$;
revoke execute on function public.media_uploaded(text) from public, anon, authenticated;

-- The key VYBE signs playback tokens with (created once through the Stream API by the edge function). Service only.
create table if not exists public.stream_signing_key (
  id         boolean primary key default true check (id),
  key_id     text not null check (char_length(key_id) between 8 and 64),
  jwk        text not null,
  created_at timestamptz not null default now()
);

alter table public.stream_videos enable row level security;
alter table public.stream_signing_key enable row level security;
revoke all on public.stream_videos, public.stream_signing_key from anon, authenticated;

-- Videos in posts that have no Stream copy yet, oldest first: the admin backfill copies these in batches.
create or replace function public.stream_backfill_candidates(p_limit integer default 20)
returns table (media_path text, owner uuid)
language sql stable security definer set search_path = '' as $$
  select pm.path, p.author
    from public.post_media pm join public.posts p on p.id = pm.post_id
   where pm.type = 'video' and not exists (select 1 from public.stream_videos s where s.media_path = pm.path)
   order by p.created_at
   limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
revoke execute on function public.stream_backfill_candidates(integer) from public, anon, authenticated;

-- A Stream copy is only useful while its post exists: when a video's post_media row goes, so does the record (the
-- edge function deletes the Stream video itself the next time it sees an orphan; see stream-video "cleanup").
create or replace function public.stream_orphans(p_limit integer default 50)
returns table (media_path text, uid text)
language sql stable security definer set search_path = '' as $$
  select s.media_path, s.uid from public.stream_videos s
   where not exists (select 1 from public.post_media pm where pm.path = s.media_path)
     and not exists (select 1 from public.posts p where p.media_path = s.media_path)
     and not exists (select 1 from public.comments c where c.video_path = s.media_path)
     and not exists (select 1 from public.profiles pr where pr.avatar_motion_path = s.media_path)
     and not exists (select 1 from public.events e where e.hero_video_path = s.media_path)
     and not exists (select 1 from public.memories m where m.media_path = s.media_path)
     and not exists (select 1 from public.messages m where m.media_path = s.media_path)
     and not exists (select 1 from public.media_assets a where a.path = s.media_path)
     and not exists (select 1 from public.portfolio_items pi where pi.media_path = s.media_path)
     and s.created_at < now() - interval '1 day'
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.stream_orphans(integer) from public, anon, authenticated;

-- Which of these files the CALLER may see. The same rule as the storage policy media_select_visible (migration 48),
-- evaluated with the caller's own row security (security invoker), so a Stream video or its poster is visible exactly
-- when the same file in storage would be. Keep the two in step when either changes.
create or replace function public.media_visible_many(p_paths text[])
returns setof text
language sql stable security invoker set search_path = '' as $$
  select x from unnest(p_paths[1:100]) x
   where (storage.foldername(x))[1] = (select auth.uid())::text
      or exists (select 1 from public.posts p where p.media_path = x or p.music_path = x)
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
      or exists (select 1 from public.media_assets a where a.organization_id is not null and (a.path = x or a.thumb_path = x))
      or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = x)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = x)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = x);
$$;
revoke execute on function public.media_visible_many(text[]) from public, anon;
grant execute on function public.media_visible_many(text[]) to authenticated;

-- The edge function's role (exists on Supabase; not in local test databases).
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.stream_videos, public.stream_signing_key to service_role;
    grant execute on function public.stream_backfill_candidates(integer), public.stream_orphans(integer) to service_role;
  end if;
end $$;
