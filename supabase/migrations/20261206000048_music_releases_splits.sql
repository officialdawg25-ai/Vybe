-- 48: VYBE MUSIC: creator-owned releases, tracks and royalty splits.
--
-- * music_releases: a single, EP or album owned by a creator (Creator HQ on). Draft until published; published releases
--   follow the same visibility choice as everything else (everyone / followers / only me) and never cross a block.
--   Artwork is the creator's own finished upload in the media bucket.
-- * music_release_tracks: ordered tracks with optional ISRC (checked format) and an explicit flag. Audio lives in
--   Cloudflare R2: audio_key is written only by the r2-media edge function after it has confirmed the object exists,
--   never by the browser.
-- * music_track_splits: who owns what share of each track, in basis points (10000 = 100%), with a role (primary artist,
--   featured, producer, songwriter, composer, label, other). Each party is a VYBE member and must accept their share.
--   Changing a track's splits resets every acceptance. A release can be published only when every track has audio,
--   its splits add up to exactly 100% and every party has accepted.
-- * The legacy admin music library (music_tracks) is untouched.
--
-- No money moves here: splits record ownership so later sales (VYBE CONNECT / sales, commission from migration 47)
-- can be divided on the server.
-- Additive. Rollback: drop the three tables and the functions music_set_splits, music_respond_split, music_publish_release,
-- music_unpublish_release, music_set_audio, music_track_access, music_swap_tracks, trg_music_release_guard, trg_music_track_guard; restore
-- notifications_type_check from migration 46 and media_select_visible from migration 45.

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published'));

-- ---------------------------------------------------------------- releases
create table if not exists public.music_releases (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  kind text not null check (kind in ('single', 'ep', 'album')),
  title text not null check (length(btrim(title)) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  genre text not null default '' check (length(genre) <= 40),
  release_date date,
  artwork_path text check (artwork_path is null or artwork_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif)$'),
  upc text check (upc is null or upc ~ '^[0-9]{12,13}$'),
  visibility text not null default 'public' check (visibility in ('public', 'followers', 'private')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists music_releases_owner_idx on public.music_releases (owner, created_at desc);
create index if not exists music_releases_published_idx on public.music_releases (status, published_at desc);
create index if not exists music_releases_artwork_idx on public.music_releases (artwork_path);
alter table public.music_releases enable row level security;

create table if not exists public.music_release_tracks (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.music_releases(id) on delete cascade,
  position integer not null check (position between 1 and 50),
  title text not null check (length(btrim(title)) between 1 and 120),
  isrc text check (isrc is null or isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  explicit boolean not null default false,
  duration_ms integer check (duration_ms is null or duration_ms between 1000 and 3600000),
  audio_key text check (audio_key is null or audio_key ~ '^music/[0-9a-f-]{36}/[0-9a-f-]{36}\.(mp3|m4a|aac|wav|flac|ogg)$'),
  audio_mime text check (audio_mime is null or audio_mime in ('audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/flac', 'audio/ogg')),
  audio_bytes bigint check (audio_bytes is null or audio_bytes between 1 and 524288000),
  has_audio boolean generated always as (audio_key is not null) stored,   -- what the app reads; the R2 key stays server-side
  created_at timestamptz not null default now(),
  unique (release_id, position) deferrable initially deferred
);
create index if not exists music_release_tracks_release_idx on public.music_release_tracks (release_id, position);
alter table public.music_release_tracks enable row level security;

create table if not exists public.music_track_splits (
  track_id uuid not null references public.music_release_tracks(id) on delete cascade,
  party uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('primary_artist', 'featured', 'producer', 'songwriter', 'composer', 'label', 'other')),
  share_bps integer not null check (share_bps between 1 and 10000),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  responded_at timestamptz,
  primary key (track_id, party)
);
create index if not exists music_track_splits_party_idx on public.music_track_splits (party, status);
alter table public.music_track_splits enable row level security;

-- ---------------------------------------------------------------- who can see what
-- Owner, and every party named on a split, always see the release; others only once published and visible to them.
create or replace function public.music_release_visible(p_release uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.music_releases r where r.id = p_release and (
    r.owner = auth.uid()
    or exists (select 1 from public.music_release_tracks t join public.music_track_splits s on s.track_id = t.id where t.release_id = r.id and s.party = auth.uid())
    or (r.status = 'published' and public.creator_visible(r.owner, r.visibility))));
$$;
revoke execute on function public.music_release_visible(uuid) from public, anon;
grant execute on function public.music_release_visible(uuid) to authenticated;

create or replace function public.music_release_owner(p_release uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select owner from public.music_releases where id = p_release $$;
create or replace function public.music_track_release(p_track uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select release_id from public.music_release_tracks where id = p_track $$;
revoke execute on function public.music_release_owner(uuid), public.music_track_release(uuid) from public, anon;
grant execute on function public.music_release_owner(uuid), public.music_track_release(uuid) to authenticated;

drop policy if exists music_releases_read on public.music_releases;
create policy music_releases_read on public.music_releases for select to authenticated using (public.music_release_visible(id));
drop policy if exists music_releases_own on public.music_releases;
create policy music_releases_own on public.music_releases for all to authenticated
  using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
revoke all on public.music_releases from anon, authenticated;
grant select, delete on public.music_releases to authenticated;
grant insert (owner, kind, title, description, genre, release_date, artwork_path, upc, visibility),
      update (kind, title, description, genre, release_date, artwork_path, upc, visibility) on public.music_releases to authenticated;

drop policy if exists music_tracks_read on public.music_release_tracks;
create policy music_tracks_read on public.music_release_tracks for select to authenticated using (public.music_release_visible(release_id));
drop policy if exists music_tracks_own on public.music_release_tracks;
create policy music_tracks_own on public.music_release_tracks for all to authenticated
  using (public.music_release_owner(release_id) = (select auth.uid())) with check (public.music_release_owner(release_id) = (select auth.uid()));
revoke all on public.music_release_tracks from anon, authenticated;
grant select (id, release_id, position, title, isrc, explicit, duration_ms, has_audio, created_at), delete on public.music_release_tracks to authenticated;
grant insert (release_id, position, title, isrc, explicit), update (position, title, isrc, explicit) on public.music_release_tracks to authenticated;

drop policy if exists music_splits_read on public.music_track_splits;
create policy music_splits_read on public.music_track_splits for select to authenticated
  using (public.music_release_visible(public.music_track_release(track_id)));
revoke all on public.music_track_splits from anon, authenticated;
grant select on public.music_track_splits to authenticated;   -- written only through music_set_splits / music_respond_split

-- ---------------------------------------------------------------- guards
-- Published releases are locked: unpublish first to change them (keeps what fans and collaborators saw consistent).
create or replace function public.trg_music_release_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.status = 'published' and new.status = 'published' and auth.uid() is not null
     and (to_jsonb(new) - 'visibility' - 'updated_at') is distinct from (to_jsonb(old) - 'visibility' - 'updated_at') then
    raise exception 'Unpublish the release to change it' using errcode = '42501';
  end if;
  if new.artwork_path is not null and (tg_op = 'INSERT' or new.artwork_path is distinct from old.artwork_path)
     and (new.artwork_path not like new.owner::text || '/%' or not public.media_uploaded(new.artwork_path)) then
    raise exception 'Upload the artwork yourself first' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.trg_music_release_guard() from public, anon, authenticated;
drop trigger if exists music_release_guard on public.music_releases;
create trigger music_release_guard before insert or update on public.music_releases for each row execute function public.trg_music_release_guard();

create or replace function public.trg_music_track_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare st text;
begin
  select status into st from public.music_releases where id = coalesce(new.release_id, old.release_id);
  if st = 'published' and auth.uid() is not null then raise exception 'Unpublish the release to change its tracks' using errcode = '42501'; end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.release_id <> old.release_id then raise exception 'Tracks cannot move between releases' using errcode = '42501'; end if;
  return new;
end $$;
revoke execute on function public.trg_music_track_guard() from public, anon, authenticated;
drop trigger if exists music_track_guard on public.music_release_tracks;
create trigger music_track_guard before insert or update or delete on public.music_release_tracks for each row execute function public.trg_music_track_guard();

-- Swap two tracks of the same release in one statement (positions are unique, checked at commit). Runs as the caller,
-- so the owner rule and the published lock apply.
create or replace function public.music_swap_tracks(p_a uuid, p_b uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare pa integer; pb integer; ra uuid; rb uuid;
begin
  select position, release_id into pa, ra from public.music_release_tracks where id = p_a;
  select position, release_id into pb, rb from public.music_release_tracks where id = p_b;
  if ra is null or rb is null or ra <> rb then raise exception 'Tracks not found on the same release' using errcode = '22023'; end if;
  update public.music_release_tracks set position = case when id = p_a then pb else pa end where id in (p_a, p_b);
  if not found then raise exception 'Only the owner can reorder tracks' using errcode = '42501'; end if;
end $$;
revoke execute on function public.music_swap_tracks(uuid, uuid) from public, anon;
grant execute on function public.music_swap_tracks(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- splits
-- Replace a track's splits: [{party, role, share_bps}], must total exactly 10000. The owner's own share is accepted
-- automatically; everyone else is asked.
create or replace function public.music_set_splits(p_track uuid, p_splits jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); rel public.music_releases; total integer; p record;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select r.* into rel from public.music_releases r join public.music_release_tracks t on t.release_id = r.id where t.id = p_track;
  if rel.id is null or rel.owner <> me then raise exception 'Only the release owner can set splits' using errcode = '42501'; end if;
  if rel.status = 'published' then raise exception 'Unpublish the release to change splits' using errcode = '42501'; end if;
  if jsonb_typeof(p_splits) <> 'array' or jsonb_array_length(p_splits) = 0 or jsonb_array_length(p_splits) > 20 then
    raise exception 'Add between 1 and 20 people' using errcode = '22023';
  end if;
  select sum((e->>'share_bps')::integer) into total from jsonb_array_elements(p_splits) e;
  if total is distinct from 10000 then
    raise exception '%', 'Splits must add up to exactly 100% (they add up to ' || rtrim(to_char(coalesce(total, 0) / 100.0, 'FM99990.99'), '.') || '%)' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_splits) e where (e->>'share_bps')::integer < 1) then raise exception 'Every share must be more than 0%%' using errcode = '22023'; end if;
  if (select count(distinct e->>'party') from jsonb_array_elements(p_splits) e) <> jsonb_array_length(p_splits) then raise exception 'Each person once per track' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_splits) e where not exists (select 1 from public.profiles pr where pr.id = (e->>'party')::uuid)
             or ((e->>'party')::uuid <> me and public.is_blocked(me, (e->>'party')::uuid))) then
    raise exception 'Unknown person on the split' using errcode = '22023';
  end if;
  delete from public.music_track_splits where track_id = p_track;
  insert into public.music_track_splits (track_id, party, role, share_bps, status, responded_at)
  select p_track, (e->>'party')::uuid, e->>'role', (e->>'share_bps')::integer,
         case when (e->>'party')::uuid = me then 'accepted' else 'pending' end, case when (e->>'party')::uuid = me then now() end
  from jsonb_array_elements(p_splits) e;
  for p in select party from public.music_track_splits where track_id = p_track and party <> me loop
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (p.party, 'split_invite', me, 'music_release', rel.id, 'split:' || p_track || ':' || extract(epoch from now())::bigint)
    on conflict (user_id, dedupe_key) do nothing;
  end loop;
end $$;
revoke execute on function public.music_set_splits(uuid, jsonb) from public, anon;
grant execute on function public.music_set_splits(uuid, jsonb) to authenticated;

create or replace function public.music_respond_split(p_track uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); rel public.music_releases;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select r.* into rel from public.music_releases r join public.music_release_tracks t on t.release_id = r.id where t.id = p_track;
  if rel.status = 'published' then raise exception 'This release is already published' using errcode = '22023'; end if;
  update public.music_track_splits set status = case when p_accept then 'accepted' else 'declined' end, responded_at = now()
   where track_id = p_track and party = me;
  if not found then raise exception 'You are not on this split' using errcode = '42501'; end if;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  values (rel.owner, 'split_response', me, 'music_release', rel.id, 'split-resp:' || p_track || ':' || me || ':' || extract(epoch from now())::bigint)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke execute on function public.music_respond_split(uuid, boolean) from public, anon;
grant execute on function public.music_respond_split(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- publishing
create or replace function public.music_publish_release(p_release uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); rel public.music_releases; bad text; p record;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into rel from public.music_releases where id = p_release;
  if rel.id is null or rel.owner <> me then raise exception 'Only the owner can publish' using errcode = '42501'; end if;
  if rel.status = 'published' then return; end if;
  if not exists (select 1 from public.music_release_tracks where release_id = p_release) then raise exception 'Add at least one track' using errcode = '22023'; end if;
  select t.title into bad from public.music_release_tracks t where t.release_id = p_release and t.audio_key is null order by t.position limit 1;
  if bad is not null then raise exception 'Upload the audio for “%”', bad using errcode = '22023'; end if;
  select t.title into bad from public.music_release_tracks t where t.release_id = p_release
    and coalesce((select sum(s.share_bps) from public.music_track_splits s where s.track_id = t.id), 0) <> 10000 order by t.position limit 1;
  if bad is not null then raise exception 'Splits for “%” must add up to 100%%', bad using errcode = '22023'; end if;
  select t.title into bad from public.music_release_tracks t join public.music_track_splits s on s.track_id = t.id
    where t.release_id = p_release and s.status <> 'accepted' order by t.position limit 1;
  if bad is not null then raise exception 'Everyone on “%” must accept their split first', bad using errcode = '22023'; end if;
  update public.music_releases set status = 'published', published_at = now(), release_date = coalesce(release_date, current_date) where id = p_release;
  for p in select distinct s.party from public.music_release_tracks t join public.music_track_splits s on s.track_id = t.id where t.release_id = p_release and s.party <> me loop
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (p.party, 'release_published', me, 'music_release', p_release, 'rel-pub:' || p_release) on conflict (user_id, dedupe_key) do nothing;
  end loop;
end $$;
revoke execute on function public.music_publish_release(uuid) from public, anon;
grant execute on function public.music_publish_release(uuid) to authenticated;

create or replace function public.music_unpublish_release(p_release uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.music_releases set status = 'draft' where id = p_release and owner = auth.uid() and status = 'published';
  if not found then raise exception 'Nothing to unpublish' using errcode = '22023'; end if;
end $$;
revoke execute on function public.music_unpublish_release(uuid) from public, anon;
grant execute on function public.music_unpublish_release(uuid) to authenticated;

-- ---------------------------------------------------------------- audio (called by the r2-media edge function)
-- Only the service role (edge function, after it has checked the object in R2) records a track's audio.
create or replace function public.music_set_audio(p_track uuid, p_key text, p_mime text, p_bytes bigint, p_duration_ms integer default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.music_release_tracks t set audio_key = p_key, audio_mime = p_mime, audio_bytes = p_bytes, duration_ms = coalesce(p_duration_ms, t.duration_ms)
   where t.id = p_track and p_key like 'music/' || public.music_release_owner(t.release_id)::text || '/%';
  if not found then raise exception 'Track not found or key not the owner''s' using errcode = '22023'; end if;
end $$;
revoke execute on function public.music_set_audio(uuid, text, text, bigint, integer) from public, anon, authenticated;

-- For the edge function: may the caller play / upload this track? (Runs as the caller, so the read rules apply.)
create or replace function public.music_track_access(p_track uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('can_play', public.music_release_visible(t.release_id) and t.audio_key is not null,
                            'can_upload', public.music_release_owner(t.release_id) = auth.uid()
                                          and (select status from public.music_releases where id = t.release_id) = 'draft',
                            'owner', public.music_release_owner(t.release_id), 'audio_key', case when public.music_release_visible(t.release_id) then t.audio_key end)
  from public.music_release_tracks t where t.id = p_track;
$$;
revoke execute on function public.music_track_access(uuid) from public, anon;
grant execute on function public.music_track_access(uuid) to authenticated;

-- ---------------------------------------------------------------- media read rule: migration 45's plus release artwork
drop policy if exists media_select_visible on storage.objects;
create policy media_select_visible on storage.objects for select to authenticated
  using (
    bucket_id = 'media' and (
      (storage.foldername(objects.name))[1] = (select auth.uid())::text
      or exists (select 1 from public.posts p where p.media_path = objects.name or p.music_path = objects.name)
      or exists (select 1 from public.post_media pm where pm.path = objects.name or pm.poster_path = objects.name or pm.display_path = objects.name)
      or exists (select 1 from public.comments c where c.audio_path = objects.name or c.video_path = objects.name)
      or exists (select 1 from public.profiles pr where pr.avatar_path = objects.name or pr.cover_path = objects.name or pr.avatar_motion_path = objects.name)
      or exists (select 1 from public.events e where e.cover_path = objects.name or e.hero_video_path = objects.name)
      or exists (select 1 from public.event_lineup l where l.image_path = objects.name)
      or exists (select 1 from public.communities c where c.cover_path = objects.name or c.avatar_path = objects.name)
      or exists (select 1 from public.memories m where m.media_path = objects.name or m.music_path = objects.name)
      or exists (select 1 from public.memory_replies r where r.audio_path = objects.name)
      or exists (select 1 from public.messages m where m.media_path = objects.name or m.audio_path = objects.name)
      or exists (select 1 from public.organizations o where o.avatar_path = objects.name or o.cover_path = objects.name)
      or exists (select 1 from public.media_assets a where a.organization_id is not null and (a.path = objects.name or a.thumb_path = objects.name))
      or exists (select 1 from public.event_evidence ev where ev.file_path = objects.name)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = objects.name)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = objects.name)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = objects.name)
    )
  );
