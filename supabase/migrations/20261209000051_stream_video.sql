-- Cloudflare Stream delivery for post and reel videos (media infrastructure, phases 1–4).
--
-- Videos are still uploaded to the private `media` bucket exactly as before; that file stays the original and the
-- fallback. The stream-video edge function then asks Cloudflare Stream to copy it (server to server, so phones never
-- upload twice) and records the Stream video here. Playback uses adaptive HLS from Stream when the copy is ready, with
-- signed URLs (the Stream video requires them), and falls back to the original file otherwise.
--
-- Nothing here is readable or writable by app users: only the edge function (service role) uses these tables, after
-- checking with the caller's own row security that they may see the post the video belongs to.

create table if not exists public.stream_videos (
  media_path  text primary key check (char_length(media_path) between 3 and 300),
  uid         text not null unique check (uid ~ '^[0-9a-f]{32}$'),
  owner       uuid not null references auth.users (id) on delete cascade,
  status      text not null default 'queued' check (status in ('queued', 'ready', 'error')),
  hls_url     text check (hls_url is null or hls_url ~ '^https://[a-z0-9.-]+/'),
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
     and s.created_at < now() - interval '1 day'
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.stream_orphans(integer) from public, anon, authenticated;

-- The edge function's role (exists on Supabase; not in local test databases).
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.stream_videos, public.stream_signing_key to service_role;
    grant execute on function public.stream_backfill_candidates(integer), public.stream_orphans(integer) to service_role;
  end if;
end $$;
