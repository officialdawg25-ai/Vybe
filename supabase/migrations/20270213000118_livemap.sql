-- Migration 118 (update 126): Google Maps cost guard, and the LiveMap privacy foundations.
--
-- 1. Maps cost guard. The `maps` Edge Function already rate-limits each member (40 a minute, maps_gate). This adds a
--    platform-wide DAILY ceiling per operation, so a busy day (or abuse spread over many accounts) cannot run past
--    Google's free monthly allowance by surprise. Defaults are each SKU's free monthly cap / 31, rounded down, as Google
--    recommends; admins can change them (maps_set_caps). Over the ceiling, map calls answer "try again tomorrow" and the
--    app falls back to plain addresses, as it already does when maps are off.
-- 2. Trusted circle: a MUTUAL, opt-in relationship between two friends (one invites, the other accepts). It is a
--    permission on top of the existing friendship, not a second social graph: it only counts while the two are friends
--    and neither has blocked the other (in_circle). An ordinary friend never becomes a location recipient by default.
-- 3. Event meeting points: organiser-set places (Main stage, VIP, Food court, Entrance, Parking...), useful even when GPS
--    is poor indoors. Visible to anyone who can see the event.
-- 4. Event presence: a member's self-declared "On my way / I'm here / Left" plus a chosen meeting point. It is what they
--    say, never inferred from GPS, an RSVP or a ticket, and is shown only to trusted-circle members who have themselves
--    said they're going to the same event.
-- 5. Location shares: off by default; started explicitly; one-time snapshot or temporary live; chosen recipients from
--    the trusted circle only; always expire (max 8 hours); stop at once on revoke (coordinates wiped); blocked users and
--    people who left the circle lose access immediately; coordinates of ended shares are wiped by location_purge and the
--    rows deleted after 7 days. Organisers get no access to anyone's coordinates.
--
-- Additive only: new tables, functions, one column and one index; maps_gate is replaced with the same behaviour plus the
-- daily ceiling. Rollback: restore maps_gate from 20261023000010_discover.sql and drop the new objects.

-- ------------------------------------------------------------------ 1. maps cost guard
alter table public.platform_config add column if not exists maps_daily_caps jsonb not null
  default '{"autocomplete": 322, "place": 322, "route": 322, "static": 322}'::jsonb;
create index if not exists maps_usage_op_idx on public.maps_usage_log (op, created_at desc);

create or replace function public.maps_gate(p_op text) returns void
language plpgsql security definer set search_path = '' as $$
declare recent integer; cap integer; used integer; v_op text := left(coalesce(p_op, ''), 20);
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select count(*) into recent from public.maps_usage_log where user_id = auth.uid() and created_at > now() - interval '1 minute';
  if recent >= 40 then raise exception 'Too many map requests. Please wait a moment.'; end if;
  select (c.maps_daily_caps ->> v_op)::integer into cap from public.platform_config c where c.id;
  if cap is not null then
    select count(*) into used from public.maps_usage_log l
      where l.op = v_op and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
    if used >= cap then raise exception 'Maps have reached today''s limit. Addresses still work; try again tomorrow.'; end if;
  end if;
  insert into public.maps_usage_log (user_id, op) values (auth.uid(), v_op);
  delete from public.maps_usage_log where created_at < now() - interval '2 days' and id % 50 = 0;
end $$;

create or replace function public.maps_usage_today() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'caps', (select maps_daily_caps from public.platform_config where id),
    'used', coalesce((select jsonb_object_agg(op, n) from (select op, count(*) n from public.maps_usage_log
      where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc' group by op) s), '{}'::jsonb),
    'week', coalesce((select jsonb_object_agg(op, n) from (select op, count(*) n from public.maps_usage_log
      where created_at >= now() - interval '2 days' group by op) s), '{}'::jsonb));
end $$;

create or replace function public.maps_set_caps(p_caps jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; v jsonb; clean jsonb := '{}'::jsonb;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_caps) is distinct from 'object' then raise exception 'Give a limit for each map operation.'; end if;
  for k, v in select * from jsonb_each(p_caps) loop
    if k not in ('autocomplete', 'place', 'route', 'static') then raise exception 'Unknown map operation %', k; end if;
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 100000 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
      raise exception 'Each daily limit must be a whole number from 0 to 100000.';
    end if;
    clean := clean || jsonb_build_object(k, (v #>> '{}')::integer);
  end loop;
  update public.platform_config set maps_daily_caps = maps_daily_caps || clean where id;
  return (select maps_daily_caps from public.platform_config where id);
end $$;
revoke execute on function public.maps_usage_today(), public.maps_set_caps(jsonb) from public, anon;
grant execute on function public.maps_usage_today(), public.maps_set_caps(jsonb) to authenticated;

-- ------------------------------------------------------------------ notification kinds
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
    union select unnest(array['circle_invite', 'circle_accepted', 'location_shared'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ------------------------------------------------------------------ 2. trusted circle
create table if not exists public.trusted_circle (
  a uuid not null references public.profiles(id) on delete cascade,
  b uuid not null references public.profiles(id) on delete cascade,
  invited_by uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (a, b),
  check (a < b),
  check (invited_by = a or invited_by = b)
);
create index if not exists trusted_circle_b_idx on public.trusted_circle (b);
alter table public.trusted_circle enable row level security;
drop policy if exists trusted_circle_select on public.trusted_circle;
create policy trusted_circle_select on public.trusted_circle for select to authenticated using (auth.uid() = a or auth.uid() = b);
-- No write policies: invitations, answers and leaving go through the functions below.

create or replace function public.in_circle(x uuid, y uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select x is not null and y is not null and x <> y
    and exists (select 1 from public.trusted_circle t where t.a = least(x, y) and t.b = greatest(x, y) and t.status = 'accepted')
    and public.are_friends(x, y) and not public.is_blocked(x, y);
$$;

create or replace function public.circle_invite(p_friend uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); r public.trusted_circle; n integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_friend is null or p_friend = me then raise exception 'Choose a friend.'; end if;
  if not public.are_friends(me, p_friend) or public.is_blocked(me, p_friend) then raise exception 'You can only add friends to your trusted circle.'; end if;
  select * into r from public.trusted_circle where a = least(me, p_friend) and b = greatest(me, p_friend);
  if found then
    if r.status = 'accepted' then return 'accepted'; end if;
    if r.invited_by = me then return 'pending'; end if;
    -- they had already invited me: inviting back is accepting
    update public.trusted_circle set status = 'accepted', accepted_at = now() where a = r.a and b = r.b;
    perform public.notify(p_friend, 'circle_accepted', me, 'profile', me, 'ca:' || me);
    return 'accepted';
  end if;
  select count(*) into n from public.trusted_circle where a = me or b = me;
  if n >= 50 then raise exception 'Your trusted circle is full (50 people). Remove someone first.'; end if;
  insert into public.trusted_circle (a, b, invited_by) values (least(me, p_friend), greatest(me, p_friend), me);
  perform public.notify(p_friend, 'circle_invite', me, 'profile', me, 'ci:' || me || ':' || (extract(epoch from now())::bigint / 86400));
  return 'pending';
end $$;

create or replace function public.circle_respond(p_other uuid, p_accept boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); r public.trusted_circle;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into r from public.trusted_circle where a = least(me, p_other) and b = greatest(me, p_other);
  if not found or r.status <> 'pending' or r.invited_by = me then raise exception 'There is no invitation to answer.'; end if;
  if not coalesce(p_accept, false) then
    delete from public.trusted_circle where a = r.a and b = r.b;
    return 'declined';
  end if;
  if not public.are_friends(me, p_other) or public.is_blocked(me, p_other) then raise exception 'You can only add friends to your trusted circle.'; end if;
  update public.trusted_circle set status = 'accepted', accepted_at = now() where a = r.a and b = r.b;
  perform public.notify(p_other, 'circle_accepted', me, 'profile', me, 'ca:' || me);
  return 'accepted';
end $$;

-- Leaving (or cancelling an invitation) also ends every location share between the two, at once.
create or replace function public.circle_leave(p_other uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  delete from public.trusted_circle where a = least(me, p_other) and b = greatest(me, p_other);
  delete from public.location_share_recipients r using public.location_shares s
    where r.share_id = s.id and ((s.owner = me and r.user_id = p_other) or (s.owner = p_other and r.user_id = me));
end $$;

create or replace function public.my_circle() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path,
      'state', case when t.status = 'accepted' then 'member' when t.invited_by = auth.uid() then 'sent' else 'received' end,
      'since', coalesce(t.accepted_at, t.created_at))
    order by (t.status = 'accepted') desc, coalesce(p.display_name, p.username)), '[]'::jsonb)
  from public.trusted_circle t
  join public.profiles p on p.id = case when t.a = auth.uid() then t.b else t.a end
  where (t.a = auth.uid() or t.b = auth.uid())
    and public.are_friends(t.a, t.b) and not public.is_blocked(t.a, t.b);
$$;

-- ------------------------------------------------------------------ 3. meeting points
create table if not exists public.event_meeting_points (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  kind text not null default 'other' check (kind in ('main_stage', 'vip', 'food', 'entrance', 'exit', 'parking', 'toilets', 'first_aid', 'bar', 'other')),
  details text check (details is null or char_length(details) <= 200),
  lat double precision check (lat is null or lat between -90 and 90),
  lng double precision check (lng is null or lng between -180 and 180),
  sort integer not null default 0,
  created_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check ((lat is null) = (lng is null))
);
create index if not exists event_meeting_points_event_idx on public.event_meeting_points (event_id, sort);
alter table public.event_meeting_points enable row level security;
drop policy if exists emp_select on public.event_meeting_points;
create policy emp_select on public.event_meeting_points for select to authenticated using (public.can_view_event_id(event_id));
drop policy if exists emp_insert on public.event_meeting_points;
create policy emp_insert on public.event_meeting_points for insert to authenticated with check (public.can_manage_event(event_id));
drop policy if exists emp_update on public.event_meeting_points;
create policy emp_update on public.event_meeting_points for update to authenticated using (public.can_manage_event(event_id)) with check (public.can_manage_event(event_id));
drop policy if exists emp_delete on public.event_meeting_points;
create policy emp_delete on public.event_meeting_points for delete to authenticated using (public.can_manage_event(event_id));

create or replace function public.emp_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.event_meeting_points where event_id = new.event_id) >= 30 then
    raise exception 'An event can have up to 30 meeting points.';
  end if;
  return new;
end $$;
drop trigger if exists emp_limit on public.event_meeting_points;
create trigger emp_limit before insert on public.event_meeting_points for each row execute function public.emp_limit();

-- ------------------------------------------------------------------ 4. event presence (self-declared)
create table if not exists public.event_presence (
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text check (status is null or status in ('on_my_way', 'arrived', 'left')),
  meeting_point_id uuid references public.event_meeting_points(id) on delete set null,
  note text check (note is null or char_length(note) <= 80),
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
alter table public.event_presence enable row level security;
drop policy if exists event_presence_self on public.event_presence;
create policy event_presence_self on public.event_presence for select to authenticated using (user_id = auth.uid());

create or replace function public.attending(p_event uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.event_rsvps where event_id = p_event and user_id = p_user and status in ('going', 'maybe'))
      or exists (select 1 from public.tickets where event_id = p_event and owner = p_user and status in ('valid', 'used'));
$$;
revoke execute on function public.attending(uuid, uuid) from public, anon, authenticated;

create or replace function public.presence_set(p_event uuid, p_status text, p_meeting_point uuid default null, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not public.can_view_event_id(p_event) then raise exception 'Event not found.'; end if;
  if not public.attending(p_event, me) then raise exception 'Say you''re going first.'; end if;
  if p_status is not null and p_status not in ('on_my_way', 'arrived', 'left') then raise exception 'Unknown status.'; end if;
  if p_meeting_point is not null and not exists (select 1 from public.event_meeting_points where id = p_meeting_point and event_id = p_event) then
    raise exception 'That meeting point is not part of this event.';
  end if;
  if p_status is null and p_meeting_point is null and nullif(btrim(coalesce(p_note, '')), '') is null then
    delete from public.event_presence where event_id = p_event and user_id = me;
    return;
  end if;
  insert into public.event_presence (event_id, user_id, status, meeting_point_id, note, updated_at)
  values (p_event, me, p_status, p_meeting_point, nullif(left(btrim(coalesce(p_note, '')), 80), ''), now())
  on conflict (event_id, user_id) do update set status = excluded.status, meeting_point_id = excluded.meeting_point_id, note = excluded.note, updated_at = now();
end $$;

-- ------------------------------------------------------------------ 5. location shares
create table if not exists public.location_shares (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references public.profiles(id) on delete cascade,
  event_id uuid references public.events(id) on delete set null,
  mode text not null check (mode in ('once', 'live')),
  lat double precision check (lat is null or lat between -90 and 90),
  lng double precision check (lng is null or lng between -180 and 180),
  accuracy_m integer check (accuracy_m is null or accuracy_m between 0 and 100000),
  captured_at timestamptz,
  meeting_point_id uuid references public.event_meeting_points(id) on delete set null,
  note text check (note is null or char_length(note) <= 80),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  check ((lat is null) = (lng is null)),
  check (expires_at <= created_at + interval '8 hours 1 minute')
);
create index if not exists location_shares_owner_idx on public.location_shares (owner, expires_at desc);
create index if not exists location_shares_expiry_idx on public.location_shares (expires_at) where lat is not null;
create table if not exists public.location_share_recipients (
  share_id uuid not null references public.location_shares(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  primary key (share_id, user_id)
);
create index if not exists location_share_recipients_user_idx on public.location_share_recipients (user_id);
alter table public.location_shares enable row level security;
alter table public.location_share_recipients enable row level security;
drop policy if exists location_shares_owner on public.location_shares;
create policy location_shares_owner on public.location_shares for select to authenticated using (owner = auth.uid());
drop policy if exists lsr_select on public.location_share_recipients;
create policy lsr_select on public.location_share_recipients for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.location_shares s where s.id = share_id and s.owner = auth.uid()));
-- Recipients never read location_shares directly: location_shared_with_me checks the circle, blocks and expiry each time.

create or replace function public.location_purge() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.location_shares set lat = null, lng = null, accuracy_m = null
    where lat is not null and (ended_at is not null or expires_at <= now());
  get diagnostics n = row_count;
  delete from public.location_shares where coalesce(ended_at, expires_at) < now() - interval '7 days';
  delete from public.event_presence where updated_at < now() - interval '3 days';
  return n;
end $$;
revoke execute on function public.location_purge() from public, anon, authenticated;

create or replace function public.location_share_start(p_mode text, p_recipients uuid[], p_minutes integer, p_lat double precision, p_lng double precision,
  p_accuracy integer default null, p_event uuid default null, p_meeting_point uuid default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); sid uuid; r uuid; people uuid[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  perform public.location_purge();
  if p_mode not in ('once', 'live') then raise exception 'Choose once or live.'; end if;
  if p_minutes is null or p_minutes < 5 or p_minutes > 480 then raise exception 'Choose how long, from 5 minutes to 8 hours.'; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Your location could not be read.'; end if;
  select array_agg(distinct x) into people from unnest(coalesce(p_recipients, '{}')) x where x is not null and x <> me;
  if coalesce(array_length(people, 1), 0) = 0 then raise exception 'Choose who can see it.'; end if;
  if array_length(people, 1) > 20 then raise exception 'Share with up to 20 people at a time.'; end if;
  foreach r in array people loop
    if not public.in_circle(me, r) then raise exception 'Only people in your trusted circle can see your location.'; end if;
  end loop;
  if p_event is not null and not public.can_view_event_id(p_event) then raise exception 'Event not found.'; end if;
  if p_meeting_point is not null and (p_event is null or not exists (select 1 from public.event_meeting_points where id = p_meeting_point and event_id = p_event)) then
    raise exception 'That meeting point is not part of this event.';
  end if;
  if (select count(*) from public.location_shares where owner = me and ended_at is null and expires_at > now()) >= 5 then
    raise exception 'You already have 5 shares running. Stop one first.';
  end if;
  insert into public.location_shares (owner, event_id, mode, lat, lng, accuracy_m, captured_at, meeting_point_id, note, expires_at)
  values (me, p_event, p_mode, round(p_lat::numeric, 6)::double precision, round(p_lng::numeric, 6)::double precision,
    case when p_accuracy is null then null else least(greatest(p_accuracy, 0), 100000) end, now(), p_meeting_point,
    nullif(left(btrim(coalesce(p_note, '')), 80), ''), now() + make_interval(mins => p_minutes))
  returning id into sid;
  insert into public.location_share_recipients (share_id, user_id) select sid, unnest(people);
  foreach r in array people loop
    perform public.notify(r, 'location_shared', me, 'location_share', sid, 'ls:' || sid);
  end loop;
  return sid;
end $$;

-- Live updates from the sharer's open screen. Returns false (and changes nothing) once the share has ended or expired,
-- so the app stops sending; at most one update every 5 seconds is kept.
create or replace function public.location_share_update(p_share uuid, p_lat double precision, p_lng double precision, p_accuracy integer default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s public.location_shares;
begin
  select * into s from public.location_shares where id = p_share and owner = auth.uid();
  if not found or s.mode <> 'live' or s.ended_at is not null or s.expires_at <= now() then return false; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Your location could not be read.'; end if;
  if s.captured_at > now() - interval '5 seconds' then return true; end if;
  update public.location_shares set lat = round(p_lat::numeric, 6)::double precision, lng = round(p_lng::numeric, 6)::double precision,
    accuracy_m = case when p_accuracy is null then null else least(greatest(p_accuracy, 0), 100000) end, captured_at = now()
    where id = p_share;
  return true;
end $$;

create or replace function public.location_share_stop(p_share uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  update public.location_shares set ended_at = now(), lat = null, lng = null, accuracy_m = null
    where owner = auth.uid() and ended_at is null and (p_share is null or id = p_share);
  get diagnostics n = row_count;
  return n;
end $$;

-- A recipient can stop receiving someone's share.
create or replace function public.location_share_hide(p_share uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.location_share_recipients where share_id = p_share and user_id = auth.uid();
$$;

create or replace function public.location_shares_mine() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'mode', s.mode, 'event_id', s.event_id, 'event_title', e.title, 'expires_at', s.expires_at, 'captured_at', s.captured_at,
      'meeting_point', mp.name, 'note', s.note,
      'recipients', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path))
        from public.location_share_recipients r join public.profiles p on p.id = r.user_id where r.share_id = s.id), '[]'::jsonb))
    order by s.created_at desc), '[]'::jsonb)
  from public.location_shares s
  left join public.events e on e.id = s.event_id
  left join public.event_meeting_points mp on mp.id = s.meeting_point_id
  where s.owner = auth.uid() and s.ended_at is null and s.expires_at > now();
$$;

create or replace function public.location_shared_with_me(p_event uuid default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'mode', s.mode, 'lat', s.lat, 'lng', s.lng, 'accuracy_m', s.accuracy_m, 'captured_at', s.captured_at,
      'expires_at', s.expires_at, 'note', s.note, 'event_id', s.event_id, 'event_title', e.title,
      'meeting_point', case when mp.id is null then null else jsonb_build_object('id', mp.id, 'name', mp.name, 'kind', mp.kind, 'details', mp.details, 'lat', mp.lat, 'lng', mp.lng) end,
      'owner', jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path))
    order by s.captured_at desc), '[]'::jsonb)
  from public.location_share_recipients r
  join public.location_shares s on s.id = r.share_id
  join public.profiles p on p.id = s.owner
  left join public.events e on e.id = s.event_id
  left join public.event_meeting_points mp on mp.id = s.meeting_point_id
  where r.user_id = auth.uid() and s.ended_at is null and s.expires_at > now() and s.lat is not null
    and public.in_circle(s.owner, auth.uid())
    and (p_event is null or s.event_id = p_event);
$$;

-- Find my circle at one event: trusted-circle members who have THEMSELVES said they're going (or hold a ticket), shown
-- only to a viewer who has also said so. It reports what each person declared (status, meeting point) and, separately,
-- any location they chose to share with this viewer. Going is never presented as being there.
create or replace function public.event_circle(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not public.can_view_event_id(p_event) then raise exception 'Event not found.'; end if;
  if not public.attending(p_event, me) then
    return jsonb_build_object('attending', false, 'circle', (select count(*) from public.trusted_circle t where (t.a = me or t.b = me) and t.status = 'accepted'), 'people', '[]'::jsonb,
      'me', null);
  end if;
  return jsonb_build_object('attending', true,
    'circle', (select count(*) from public.trusted_circle t where (t.a = me or t.b = me) and t.status = 'accepted'),
    'me', (select jsonb_build_object('status', ep.status, 'meeting_point_id', ep.meeting_point_id, 'note', ep.note, 'updated_at', ep.updated_at)
           from public.event_presence ep where ep.event_id = p_event and ep.user_id = me),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path,
        'rsvp', (select status from public.event_rsvps where event_id = p_event and user_id = p.id),
        'status', ep.status, 'note', ep.note, 'updated_at', ep.updated_at,
        'meeting_point', case when mp.id is null then null else jsonb_build_object('id', mp.id, 'name', mp.name, 'kind', mp.kind, 'details', mp.details, 'lat', mp.lat, 'lng', mp.lng) end,
        'share', (select jsonb_build_object('id', s.id, 'mode', s.mode, 'lat', s.lat, 'lng', s.lng, 'accuracy_m', s.accuracy_m, 'captured_at', s.captured_at, 'expires_at', s.expires_at)
                  from public.location_shares s join public.location_share_recipients r on r.share_id = s.id and r.user_id = me
                  where s.owner = p.id and s.ended_at is null and s.expires_at > now() and s.lat is not null order by s.captured_at desc limit 1))
      order by (ep.status = 'arrived') desc nulls last, coalesce(p.display_name, p.username))
      from public.trusted_circle t
      join public.profiles p on p.id = case when t.a = me then t.b else t.a end
      left join public.event_presence ep on ep.event_id = p_event and ep.user_id = p.id
      left join public.event_meeting_points mp on mp.id = ep.meeting_point_id
      where (t.a = me or t.b = me) and public.in_circle(t.a, t.b) and public.attending(p_event, p.id)
        and coalesce((select visibility from public.event_rsvps where event_id = p_event and user_id = p.id), 'friends') <> 'private'), '[]'::jsonb));
end $$;

-- Table access: members read only their own rows (RLS above); every write to circles, presence and locations goes
-- through the functions, so direct writes are revoked outright. Meeting points are written directly by organisers (RLS).
revoke all on public.trusted_circle, public.event_presence, public.location_shares, public.location_share_recipients from anon, authenticated;
grant select on public.trusted_circle, public.event_presence, public.location_shares, public.location_share_recipients to authenticated;
revoke all on public.event_meeting_points from anon;
grant select, insert, update, delete on public.event_meeting_points to authenticated;

revoke execute on function public.in_circle(uuid, uuid), public.circle_invite(uuid), public.circle_respond(uuid, boolean), public.circle_leave(uuid), public.my_circle(),
  public.presence_set(uuid, text, uuid, text), public.location_share_start(text, uuid[], integer, double precision, double precision, integer, uuid, uuid, text),
  public.location_share_update(uuid, double precision, double precision, integer), public.location_share_stop(uuid), public.location_share_hide(uuid),
  public.location_shares_mine(), public.location_shared_with_me(uuid), public.event_circle(uuid), public.emp_limit() from public, anon;
grant execute on function public.circle_invite(uuid), public.circle_respond(uuid, boolean), public.circle_leave(uuid), public.my_circle(),
  public.presence_set(uuid, text, uuid, text), public.location_share_start(text, uuid[], integer, double precision, double precision, integer, uuid, uuid, text),
  public.location_share_update(uuid, double precision, double precision, integer), public.location_share_stop(uuid), public.location_share_hide(uuid),
  public.location_shares_mine(), public.location_shared_with_me(uuid), public.event_circle(uuid) to authenticated;
revoke execute on function public.in_circle(uuid, uuid) from authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.location_purge() to service_role;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-location-purge', '*/10 * * * *', 'select public.location_purge()');
  end if;
exception when others then null;
end $$;
