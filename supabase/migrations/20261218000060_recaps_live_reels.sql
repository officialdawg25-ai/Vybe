-- VYBE RECAPS: Live / Stage streams as a source, and sharing your own recap clip to Reels. Additive and re-runnable.
--
-- 1. An experience can come from a live stream (a free Live or a paid Stage; both are rows in live_streams).
--    Only the stream's host can start it, one experience per stream. Who "was there" is read live, never copied:
--      * people the host brought on stage (live_guests),
--      * Stage pass holders (stage_passes, active or disputed),
--      * anyone who joined the room while live_access_log still holds it (that log keeps about two days).
--    Nothing is recorded from the stream: VYBE has no recording pipeline. Contributors add their own clips, as for events.
-- 2. A contributor can post one of their own recap videos as a Reel. Consent to a recap covers the recap only, so nobody
--    can post someone else's clip. The reel is an ordinary post owned by the contributor (same file, same Stream video),
--    tagged with the asset it came from; deleting the reel or removing the clip from the recap does not affect the other.
--
-- Rollback (not destructive to other data): drop function public.experience_create_from_live(uuid, text, text),
-- public.recap_asset_to_reel(uuid, text, text), public.recap_my_reels(uuid), public.my_streams_for_recap();
-- alter table public.posts drop column recap_asset_id; alter table public.experiences drop column stream_id;
-- restore the source / via checks and experience_signals, experience_eligible, experience_card, experience_get from migration 59.

-- ---------------------------------------------------------------- live source
alter table public.experiences add column if not exists stream_id uuid references public.live_streams(id) on delete set null;
create unique index if not exists experiences_stream_uidx on public.experiences (stream_id) where stream_id is not null;
alter table public.experiences drop constraint if exists experiences_source_check;
alter table public.experiences add constraint experiences_source_check check (source in ('event', 'community', 'manual', 'live'));
alter table public.experiences drop constraint if exists experiences_stream_source;
alter table public.experiences add constraint experiences_stream_source check (source = 'live' or stream_id is null);

alter table public.experience_members drop constraint if exists experience_members_via_check;
alter table public.experience_members add constraint experience_members_via_check
  check (via in ('creator', 'rsvp', 'ticket', 'checkin', 'community', 'invite', 'request', 'manual', 'live'));

create index if not exists live_access_log_stream_user_idx on public.live_access_log (stream_id, user_id);

create or replace function public.experience_signals(p_experience uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'registered', exists (select 1 from public.event_rsvps r where r.event_id = x.event_id and r.user_id = p_user and r.status in ('going', 'maybe')),
    'invited', exists (select 1 from public.event_rsvps r where r.event_id = x.event_id and r.user_id = p_user and r.status = 'invited'),
    'ticket_holder', exists (select 1 from public.tickets t where t.event_id = x.event_id and t.owner = p_user and t.status in ('valid', 'used')),
    'checked_in', exists (select 1 from public.tickets t where t.event_id = x.event_id and t.owner = p_user and t.status <> 'void'
                            and (t.used_at is not null or exists (select 1 from public.ticket_admissions a where a.ticket_id = t.id and a.direction = 'in'))),
    'community_member', exists (select 1 from public.community_members c where c.community_id = x.community_id and c.user_id = p_user and c.status = 'active'),
    'watched', x.stream_id is not null and (
        exists (select 1 from public.live_guests g where g.stream_id = x.stream_id and g.user_id = p_user)
        or exists (select 1 from public.stage_passes p where p.stream_id = x.stream_id and p.holder = p_user and p.status in ('active', 'disputed'))
        or exists (select 1 from public.live_access_log l where l.stream_id = x.stream_id and l.user_id = p_user)))
  from public.experiences x where x.id = p_experience $$;
revoke execute on function public.experience_signals(uuid, uuid) from public, anon, authenticated;

create or replace function public.experience_eligible(p_experience uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when (s ->> 'checked_in')::boolean then 'checkin' when (s ->> 'ticket_holder')::boolean then 'ticket'
              when (s ->> 'watched')::boolean then 'live'
              when (s ->> 'registered')::boolean or (s ->> 'invited')::boolean then 'rsvp'
              when (s ->> 'community_member')::boolean then 'community' end
  from (select public.experience_signals(p_experience, auth.uid()) s) q $$;

-- Streams the caller hosted that could become a recap: started (or ended) in the last 60 days and not already used.
create or replace function public.my_streams_for_recap() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status, 'access', s.access,
      'started_at', s.started_at, 'ended_at', s.ended_at, 'scheduled_for', s.scheduled_for) order by coalesce(s.started_at, s.scheduled_for, s.created_at) desc), '[]')
  from (select * from public.live_streams s
        where s.host = auth.uid() and s.status in ('live', 'ended') and s.started_at > now() - interval '60 days'
          and not exists (select 1 from public.experiences x where x.stream_id = s.id)
        order by s.started_at desc limit 30) s $$;
revoke execute on function public.my_streams_for_recap() from public, anon;
grant execute on function public.my_streams_for_recap() to authenticated;

create or replace function public.experience_create_from_live(p_stream uuid, p_visibility text default 'participants', p_mode text default 'async') returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.live_streams; v_id uuid; v_code text; v_start timestamptz; v_end timestamptz;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_mode not in ('live', 'async', 'contention') then raise exception 'Unknown collaboration mode' using errcode = '22023'; end if;
  if coalesce(p_visibility, '') not in ('private', 'participants', 'public') then raise exception 'Unknown visibility' using errcode = '22023'; end if;
  select * into s from public.live_streams where id = p_stream;
  if s.id is null or s.host <> me then raise exception 'Only the host can make a recap of this stream' using errcode = '42501'; end if;
  if s.status not in ('live', 'ended') or s.started_at is null then raise exception 'Go live first: a recap starts from a stream that has happened' using errcode = '22023'; end if;
  if exists (select 1 from public.experiences x where x.stream_id = s.id) then raise exception 'This stream already has a recap' using errcode = '23505'; end if;
  if (select count(*) from public.experiences x where x.owner = me and x.state <> 'preserved') >= public.studio_limit(me, 'active_experiences') then
    raise exception 'You have reached the number of open recaps on your plan. Preserve one you have finished, or change plan.' using errcode = '53400';
  end if;
  v_start := s.started_at;
  v_end := greatest(coalesce(s.ended_at, now()), v_start + interval '1 hour');
  if v_end > v_start + interval '31 days' then v_end := v_start + interval '31 days'; end if;
  loop
    v_code := substr(md5(random()::text || clock_timestamp()::text), 1, 10);
    exit when not exists (select 1 from public.experiences where short_code = v_code);
  end loop;
  insert into public.experiences (short_code, source, stream_id, owner, title, description, starts_at, ends_at, visibility, state)
  values (v_code, 'live', s.id, me, s.title, '', v_start, v_end, p_visibility,
          case when now() >= v_end then 'collecting' else 'happening' end)
  returning id into v_id;
  insert into public.experience_members (experience_id, user_id, role, via, status, consent_at) values (v_id, me, 'creator', 'creator', 'active', now());
  insert into public.recaps (experience_id, title, mode) values (v_id, s.title, p_mode);
  return v_id;
end $$;
revoke execute on function public.experience_create_from_live(uuid, text, text) from public, anon;
grant execute on function public.experience_create_from_live(uuid, text, text) to authenticated;

-- The recap of a stream, for its Live page (only if the caller may see it).
create or replace function public.experience_for_stream(p_stream uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', x.id, 'short_code', x.short_code, 'state', x.state, 'my_status',
      (select m.status from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid()))
  from public.experiences x where x.stream_id = p_stream and x.hidden_at is null $$;   -- experiences RLS decides who sees it
revoke execute on function public.experience_for_stream(uuid) from public, anon;
grant execute on function public.experience_for_stream(uuid) to authenticated;

create or replace function public.experience_card(x public.experiences) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', x.id, 'short_code', x.short_code, 'source', x.source, 'event_id', x.event_id, 'community_id', x.community_id,
    'stream_id', x.stream_id,
    'title', x.title, 'description', x.description, 'starts_at', x.starts_at, 'ends_at', x.ends_at, 'visibility', x.visibility,
    'state', x.state, 'state_changed_at', x.state_changed_at, 'hidden', x.hidden_at is not null,
    'owner', public.recap_person(x.owner),
    'my_role', public.experience_role(x.id),
    'my_status', (select m.status from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid()),
    'recap', (select jsonb_build_object('id', r.id, 'title', r.title, 'mode', r.mode, 'cover_path', r.cover_path,
                'published_version', r.published_version, 'published_at', r.published_at) from public.recaps r where r.experience_id = x.id),
    'contributors', (public.experience_people(x.id) -> 'count'),
    'preview', (public.experience_people(x.id) -> 'preview')) $$;

create or replace function public.experience_get(p_key text) returns jsonb
language sql stable set search_path = '' as $$
  select public.experience_card(x) || jsonb_build_object(
    'eligible_via', public.experience_eligible(x.id),
    'signals', case when auth.uid() is not null then (
        select jsonb_build_object('registered', (s ->> 'registered')::boolean, 'ticket_holder', (s ->> 'ticket_holder')::boolean,
                                  'checked_in', (s ->> 'checked_in')::boolean, 'community_member', (s ->> 'community_member')::boolean,
                                  'watched', (s ->> 'watched')::boolean)
        from (select public.experience_signals_me(x.id) s) q) end,
    'consented', (select m.consent_at is not null from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid()),
    'can_manage', public.experience_manager(x.id),
    'chapters', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'position', c.position, 'title', c.title, 'prompt', c.prompt,
                  'opens_at', c.opens_at, 'closes_at', c.closes_at) order by c.position) from public.recap_chapters c join public.recaps r on r.id = c.recap_id where r.experience_id = x.id), '[]'),
    'story_note', (select r.story_note from public.recaps r where r.experience_id = x.id),
    'counts', (select jsonb_build_object(
        'accepted', count(*) filter (where a.status = 'accepted'), 'submitted', count(*) filter (where a.status = 'submitted'),
        'mine', count(*) filter (where a.contributor = auth.uid() and a.status <> 'removed'))
      from public.recap_assets a join public.recaps r on r.id = a.recap_id where r.experience_id = x.id),
    'requests', case when public.experience_manager(x.id) then (select count(*) from public.experience_members m where m.experience_id = x.id and m.status = 'requested') end,
    'limits', case when public.experience_manager(x.id) then public.experience_limits(x.id) end)
  from public.experiences x
  where (x.id::text = p_key or x.short_code = lower(p_key)) and not public.is_blocked(auth.uid(), x.owner) $$;

-- ---------------------------------------------------------------- your clip to Reels
alter table public.posts add column if not exists recap_asset_id uuid references public.recap_assets(id) on delete set null;
create unique index if not exists posts_recap_asset_uidx on public.posts (recap_asset_id) where recap_asset_id is not null;

-- posts take direct inserts, so the link is checked on every row: it must be the author's own clip, the same file.
create or replace function public.trg_post_recap_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.recap_asset_id is not null and not exists (select 1 from public.recap_assets a
      where a.id = new.recap_asset_id and a.contributor = new.author and a.media_path = new.media_path and a.kind = 'video') then
    raise exception 'That clip isn''t yours to share' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.trg_post_recap_link() from public, anon, authenticated;
drop trigger if exists post_recap_link on public.posts;
create trigger post_recap_link before insert or update of recap_asset_id on public.posts for each row execute function public.trg_post_recap_link();

create or replace function public.recap_asset_to_reel(p_asset uuid, p_caption text default '', p_visibility text default 'public') returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); a public.recap_assets; v_post uuid; v_body text := btrim(coalesce(p_caption, ''));
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if coalesce(p_visibility, '') not in ('public', 'friends') then raise exception 'Choose who can see the reel' using errcode = '22023'; end if;
  if char_length(v_body) > 2000 then raise exception 'That caption is too long' using errcode = '22023'; end if;
  select * into a from public.recap_assets where id = p_asset;
  if a.id is null or a.contributor <> me then raise exception 'You can only share your own clips' using errcode = '42501'; end if;
  if a.status = 'removed' then raise exception 'You removed this clip' using errcode = '22023'; end if;
  if a.kind <> 'video' then raise exception 'Only videos can become reels' using errcode = '22023'; end if;
  if a.media_path !~ '^[0-9a-f-]{36}/stream-[0-9a-f]{32}$' then raise exception 'This video can''t be shared as a reel' using errcode = '22023'; end if;
  if exists (select 1 from public.posts p where p.recap_asset_id = a.id) then raise exception 'You already shared this clip as a reel' using errcode = '23505'; end if;
  if (select count(*) from public.posts p where p.author = me and p.recap_asset_id is not null and p.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many reels at once. Try again later.' using errcode = '53400';
  end if;
  insert into public.posts (author, body, media_path, media_type, visibility, is_reel, recap_asset_id)
  values (me, coalesce(nullif(v_body, ''), a.caption), a.media_path, 'video', p_visibility, true, a.id)
  returning id into v_post;
  insert into public.post_media (post_id, sort, path, type, poster_path) values (v_post, 0, a.media_path, 'video', a.media_path || '.jpg');
  return v_post;
end $$;
revoke execute on function public.recap_asset_to_reel(uuid, text, text) from public, anon;
grant execute on function public.recap_asset_to_reel(uuid, text, text) to authenticated;

-- Which of the caller's clips in a recap are already reels (asset id → post id).
create or replace function public.recap_my_reels(p_recap uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.recap_asset_id, p.id), '{}')
  from public.posts p join public.recap_assets a on a.id = p.recap_asset_id
  where a.recap_id = p_recap and p.author = auth.uid() $$;
revoke execute on function public.recap_my_reels(uuid) from public, anon;
grant execute on function public.recap_my_reels(uuid) to authenticated;
