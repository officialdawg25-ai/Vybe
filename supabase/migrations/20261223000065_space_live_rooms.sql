-- Migration 65: live rooms inside community Spaces, on the existing LiveKit streams (no second live system).
-- A Space host starts a room with space_live_start(); it is an ordinary live_streams row tied to the Space. Only people who
-- can enter the Space can see it, get its token or be told it started; it never appears in public Live / Stage lists.
-- The host brings people up to speak with the existing guest controls. Rooms are never recorded, and the Space's
-- participant limit (if set) caps the LiveKit room. Additive only.

alter table public.live_streams add column if not exists space_id uuid references public.community_spaces(id) on delete set null;
create index if not exists live_streams_space_idx on public.live_streams (space_id, status) where space_id is not null;

-- Who may open a room in a Space: its admins, moderators and hosts, and community hosts and above who can enter it.
create or replace function public.can_host_space(p_space uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.space_role(s.id) in ('admin', 'moderator', 'host')
      or (public.space_role(s.id) is not null and public.community_role(s.community_id) in ('owner', 'admin', 'manager', 'host')), false)
  from public.community_spaces s where s.id = p_space and s.archived_at is null $$;
revoke execute on function public.can_host_space(uuid) from public, anon;
grant execute on function public.can_host_space(uuid) to authenticated;

-- Space rooms are made only through space_live_start, never moved to another Space, and never recorded.
create or replace function public.trg_space_live_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' and new.space_id is not null and coalesce(current_setting('vybe.space_live', true), '') <> 'on' then
    raise exception 'Start a Space room from the Space' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.space_id is distinct from old.space_id and coalesce(current_setting('vybe.space_live', true), '') <> 'on' then
    raise exception 'A room stays in its Space' using errcode = '42501';
  end if;
  if new.space_id is not null then new.recording_consent := false; end if;
  return new;
end $$;
revoke execute on function public.trg_space_live_guard() from public, anon, authenticated;
drop trigger if exists space_live_guard on public.live_streams;
create trigger space_live_guard before insert or update on public.live_streams for each row execute function public.trg_space_live_guard();

-- Opens a room in a Space (one at a time). A room that was opened but never started is let go after 30 minutes.
create or replace function public.space_live_start(p_space uuid, p_title text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces; v_id uuid; v_title text := btrim(coalesce(p_title, ''));
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into s from public.community_spaces where id = p_space;
  if not found or not public.can_host_space(p_space) then raise exception 'Only this Space''s hosts can start a room' using errcode = '42501'; end if;
  if char_length(v_title) < 2 then v_title := left(s.name || ' live', 120); end if;
  update public.live_streams set status = 'cancelled', ended_reason = 'not started'
   where space_id = p_space and status = 'scheduled' and started_at is null and created_at < now() - interval '30 minutes';
  select id into v_id from public.live_streams where space_id = p_space and status in ('scheduled', 'live') order by created_at desc limit 1;
  if v_id is not null then
    if (select host from public.live_streams where id = v_id) = auth.uid() then return v_id; end if;
    raise exception 'A room is already open in this Space. Join it instead.' using errcode = '23505';
  end if;
  perform set_config('vybe.space_live', 'on', true);
  insert into public.live_streams (host, title, visibility, access, space_id, recording_consent)
  values (auth.uid(), left(v_title, 120), 'public', 'open', p_space, false) returning id into v_id;
  perform set_config('vybe.space_live', '', true);
  perform public.community_log(s.community_id, 'space.live_started', jsonb_build_object('space', p_space, 'stream', v_id));
  return v_id;
end $$;
revoke execute on function public.space_live_start(uuid, text) from public, anon;
grant execute on function public.space_live_start(uuid, text) to authenticated;

-- Reading streams: a Space room only for people who can enter that Space.
drop policy if exists live_select on public.live_streams;
create policy live_select on public.live_streams for select to authenticated
  using (host = (select auth.uid())
    or (space_id is not null and public.space_role(space_id) is not null and not public.is_blocked((select auth.uid()), host))
    or (space_id is null and not public.is_blocked((select auth.uid()), host)
        and (visibility = 'public' or (visibility = 'friends' and public.are_friends((select auth.uid()), host)))));

create or replace function public.can_watch_stream(sid uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare s public.live_streams;
begin
  select * into s from public.live_streams where id = sid;
  if not found or s.status in ('ended','cancelled') then return false; end if;
  if s.host = auth.uid() then return true; end if;
  if public.is_blocked(auth.uid(), s.host) then return false; end if;
  if exists (select 1 from public.live_bans b where b.stream_id = sid and b.user_id = auth.uid()) then return false; end if;
  if s.space_id is not null then return public.space_role(s.space_id) is not null; end if;
  if not (s.visibility = 'public' or (s.visibility = 'friends' and public.are_friends(auth.uid(), s.host))) then return false; end if;
  if s.access = 'ticket' then
    return public.can_manage_event(s.event_id)
        or exists (select 1 from public.tickets t where t.event_id = s.event_id and t.owner = auth.uid() and t.status in ('valid','used'));
  end if;
  if s.access = 'paid' then
    return exists (select 1 from public.stage_passes p where p.stream_id = sid and p.holder = auth.uid() and p.status in ('active', 'disputed'))
        or exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid());
  end if;
  return true;
end $$;

-- Same gate as before, plus the Space's participant limit for the LiveKit room and a clear message for Space rooms.
create or replace function public.live_token_gate(sid uuid, want_publish boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.live_streams; p public.profiles; recent integer; is_host boolean; is_guest boolean; lim integer;
begin
  if auth.uid() is null then raise exception 'Sign in to watch' using errcode = '28000'; end if;
  select * into s from public.live_streams where id = sid;
  if not found then raise exception 'Stream not found'; end if;
  select * into p from public.profiles where id = auth.uid();
  is_host := s.host = auth.uid();
  if want_publish and not is_host then raise exception 'Only the host can broadcast'; end if;
  if want_publish and s.status not in ('scheduled','live') then raise exception 'This stream has ended'; end if;
  if want_publish and s.space_id is not null and not public.can_host_space(s.space_id) then raise exception 'You can no longer host in this Space'; end if;
  if not want_publish and not public.can_watch_stream(sid) then
    raise exception '%', case when s.space_id is not null and s.status in ('scheduled','live') then 'Only people in this Space can join its room'
                              when s.access = 'ticket' and s.status in ('scheduled','live') then 'You need a ticket for this event to watch'
                              when s.access = 'paid' and s.status in ('scheduled','live') then 'You need a pass to watch this stage'
                              else 'This stream is not available' end;
  end if;
  is_guest := not is_host and s.status in ('scheduled','live')
    and exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid())
    and not exists (select 1 from public.live_bans b where b.stream_id = sid and b.user_id = auth.uid());
  select count(*) into recent from public.live_access_log where user_id = auth.uid() and created_at > now() - interval '1 minute';
  if recent >= 20 then raise exception 'Too many attempts. Please wait a moment.'; end if;
  insert into public.live_access_log (user_id, stream_id, role) values (auth.uid(), sid, case when want_publish then 'host' else 'viewer' end);
  delete from public.live_access_log where created_at < now() - interval '2 days' and id % 50 = 0;     -- cheap housekeeping
  if s.space_id is not null then select participant_limit into lim from public.community_spaces where id = s.space_id; end if;
  return jsonb_build_object('room', s.room, 'title', s.title, 'status', s.status,
                            'role', case when want_publish then 'host' when is_guest then 'guest' else 'viewer' end,
                            'name', coalesce(nullif(p.display_name, ''), p.username), 'host', s.host, 'recording_consent', s.recording_consent,
                            'space_id', s.space_id, 'limit', lim);
end $$;

-- When a Space room starts, the people who can enter the Space are told (not the host's friends and followers);
-- members who muted the community are not. Everything else as before.
create or replace function public.notify_live_started(sid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.live_streams; e public.events; who uuid[]; sp public.community_spaces;
begin
  select * into s from public.live_streams where id = sid;
  if not found then return; end if;
  if s.space_id is not null then
    select * into sp from public.community_spaces where id = s.space_id;
    if not found or sp.archived_at is not null then return; end if;
    select coalesce(array_agg(m.user_id), '{}') into who from public.community_members m
     where m.community_id = sp.community_id and m.status = 'active' and m.role <> 'guest' and m.notify <> 'mute'
       and (sp.access = 'open' or m.role in ('owner', 'admin')
            or exists (select 1 from public.space_members sm where sm.space_id = sp.id and sm.user_id = m.user_id));
    perform public.notify_many(who, 'live_started', 'live_started', s.host, 'live', s.id, 'live:' || s.id);
    return;
  end if;
  if s.event_id is null then
    -- Someone going live themselves (or as their page): their friends, and for public streams their followers too.
    select coalesce(array_agg(distinct x), '{}') into who from (
      select case when f.requester = s.host then f.addressee else f.requester end as x
        from public.friendships f where f.status = 'accepted' and (f.requester = s.host or f.addressee = s.host)
      union
      select fo.follower from public.follows fo where s.visibility = 'public' and fo.target_type = 'profile' and fo.target_id = s.host
      union
      select fo.follower from public.follows fo where s.visibility = 'public' and s.organization_id is not null and fo.target_type = 'organization' and fo.target_id = s.organization_id
    ) t;
    perform public.notify_many(who, 'live_started', 'live_started', s.host, 'live', s.id, 'live:' || s.id);
    return;
  end if;
  if s.visibility <> 'public' then return; end if;
  select * into e from public.events where id = s.event_id;
  if not found or e.status <> 'active' then return; end if;
  if s.access = 'ticket' then
    select coalesce(array_agg(distinct owner), '{}') into who from public.tickets where event_id = e.id and status in ('valid', 'used');
  else
    who := public.event_attendees(e.id) || public.event_followers(e);
  end if;
  perform public.notify_many(who, 'live_started', 'live_started', s.host, 'live', s.id, 'live:' || s.id);
end $$;
revoke execute on function public.notify_live_started(uuid) from public, anon, authenticated;

-- Space cards (lists and the Space screen) say when a room is open and whether the caller may start one.
create or replace function public.space_card(s public.community_spaces) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'community_id', s.community_id, 'name', s.name, 'description', s.description, 'purpose', s.purpose,
    'kind', s.kind, 'access', s.access, 'position', s.position, 'participant_limit', s.participant_limit, 'archived', s.archived_at is not null,
    'my_role', public.space_role(s.id),
    'unread', case when public.space_role(s.id) is not null then public.space_unread(s.id) else 0 end,
    'last_post_at', case when public.space_role(s.id) is not null then (select max(p.created_at) from public.posts p where p.space_id = s.id) end,
    'people', case when s.access = 'restricted' then (select count(*) from public.space_members sm where sm.space_id = s.id) end,
    'can_host', public.can_host_space(s.id),
    'live', case when public.space_role(s.id) is not null then (
      select jsonb_build_object('id', l.id, 'title', l.title, 'status', l.status, 'started_at', l.started_at,
               'host', jsonb_build_object('id', h.id, 'username', h.username, 'display_name', h.display_name, 'avatar_path', h.avatar_path))
        from public.live_streams l join public.profiles h on h.id = l.host
       where l.space_id = s.id and (l.status = 'live' or (l.status = 'scheduled' and l.created_at > now() - interval '30 minutes'))
       order by l.created_at desc limit 1) end) $$;
revoke execute on function public.space_card(public.community_spaces) from public, anon;
grant execute on function public.space_card(public.community_spaces) to authenticated;
