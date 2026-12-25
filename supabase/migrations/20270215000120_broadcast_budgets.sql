-- Migration 120: money protections for event broadcasts.
--
-- VYBE pays for every minute a free viewer watches. Before this, free broadcasts were limited only by viewers at once, and
-- free replays not at all. Now:
--   * a monthly budget of free viewing minutes per organiser (the event's host) and one for the whole platform
--     (platform_config.broadcast_settings, admin-set; 0 switches free viewing off);
--   * the at-once limit also covers replays;
--   * alerts at 80 % and 100 % to the organiser and, for the platform budget, to admins.
-- Paid ticket holders and organisers are never limited. Viewers already watching finish their current link (45 minutes).
-- Rollback: restore broadcast_play_start and broadcast_settings_set from migration 119 and unschedule vybe-broadcast-budget.

alter table public.platform_config alter column broadcast_settings set default
  '{"delivery_fee_cents": 500, "free_viewer_cap": 100, "max_replay_days": 30, "max_per_event": 4, "free_minutes_organiser": 10000, "free_minutes_platform": 100000}'::jsonb;
update public.platform_config set broadcast_settings = '{"free_minutes_organiser": 10000, "free_minutes_platform": 100000}'::jsonb || broadcast_settings;

do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select array(select distinct x from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
                union select unnest(array['broadcast_budget', 'broadcast_budget_platform'])) s) into v;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

create index if not exists broadcast_sessions_free_idx on public.broadcast_sessions (started_at) where not paid;

-- Free minutes used this calendar month (UTC), by one host and by everyone.
create or replace function public.broadcast_budget(p_host uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'used', coalesce(sum(s.watched_s) filter (where e.host = p_host), 0) / 60,
    'limit', (select coalesce((broadcast_settings->>'free_minutes_organiser')::bigint, 10000) from public.platform_config where id),
    'platform_used', coalesce(sum(s.watched_s), 0) / 60,
    'platform_limit', (select coalesce((broadcast_settings->>'free_minutes_platform')::bigint, 100000) from public.platform_config where id))
  from public.broadcast_sessions s
  join public.event_broadcasts b on b.id = s.broadcast_id
  join public.events e on e.id = b.event_id
  where not s.paid and s.started_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;
revoke execute on function public.broadcast_budget(uuid) from public, anon, authenticated;

-- What organisers see for their event, and admins (no event) for the platform.
create or replace function public.broadcast_free_budget(p_event uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b jsonb;
begin
  if p_event is null then
    if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
    b := public.broadcast_budget(null);
    return jsonb_build_object('platform_used', b->'platform_used', 'platform_limit', b->'platform_limit');
  end if;
  if not public.can_manage_event(p_event) then raise exception 'Only the event’s organisers can see this' using errcode = '42501'; end if;
  b := public.broadcast_budget((select host from public.events where id = p_event));
  return jsonb_build_object('used', b->'used', 'limit', b->'limit',
    'platform_out', (b->>'platform_used')::bigint >= (b->>'platform_limit')::bigint);
end $$;
revoke execute on function public.broadcast_free_budget(uuid) from public, anon;
grant execute on function public.broadcast_free_budget(uuid) to authenticated;

-- One alert per month at each level (80 %, 100 %).
create or replace function public.broadcast_budget_alerts() returns void
language plpgsql security definer set search_path = '' as $$
declare r record; b jsonb; lvl integer; month text := to_char(now() at time zone 'utc', 'YYYYMM');
begin
  for r in select e.host, (array_agg(e.id order by s.started_at desc))[1] as event_id
             from public.broadcast_sessions s join public.event_broadcasts x on x.id = s.broadcast_id join public.events e on e.id = x.event_id
            where not s.paid and s.started_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
            group by e.host loop
    b := public.broadcast_budget(r.host);
    lvl := case when (b->>'used')::bigint >= (b->>'limit')::bigint then 100 when (b->>'used')::bigint * 5 >= (b->>'limit')::bigint * 4 then 80 end;
    if lvl is not null and (b->>'limit')::bigint > 0 then
      perform public.notify(r.host, 'broadcast_budget', null, 'event', r.event_id, 'bb:' || month || ':' || lvl);
    end if;
  end loop;
  b := public.broadcast_budget(null);
  lvl := case when (b->>'platform_used')::bigint >= (b->>'platform_limit')::bigint then 100 when (b->>'platform_used')::bigint * 5 >= (b->>'platform_limit')::bigint * 4 then 80 end;
  if lvl is not null and (b->>'platform_limit')::bigint > 0 then
    for r in select user_id from public.staff where role = 'admin' loop
      perform public.notify(r.user_id, 'broadcast_budget_platform', null, 'platform', null, 'bbp:' || month || ':' || lvl);
    end loop;
  end if;
end $$;
revoke execute on function public.broadcast_budget_alerts() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.broadcast_budget_alerts() to service_role; end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-broadcast-budget', '*/15 * * * *', 'select public.broadcast_budget_alerts()');
  end if;
exception when others then null;
end $$;

create or replace function public.broadcast_play_start(p_broadcast uuid, p_device text, p_replay boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare budget jsonb; me uuid := auth.uid(); b public.event_broadcasts; ent text; cfg jsonb; cap integer; allowed integer; sid uuid; vids jsonb; free_now integer;
begin
  if me is null then raise exception 'Sign in to watch' using errcode = '28000'; end if;
  if p_device is null or char_length(p_device) not between 8 and 64 then raise exception 'bad device'; end if;
  select * into b from public.event_broadcasts where id = p_broadcast;
  if not found then raise exception 'Broadcast not found'; end if;
  ent := public.broadcast_entitlement(p_broadcast);
  if ent is null then raise exception 'You need a ticket that includes the broadcast to watch' using errcode = '42501'; end if;
  if (select count(*) from public.broadcast_sessions where user_id = me and started_at > now() - interval '1 hour') >= 40 then
    raise exception 'Too many tries. Wait a few minutes.';
  end if;
  if coalesce(p_replay, false) then
    if b.status <> 'ended' or b.replay_days = 0 or b.ended_at + make_interval(days => b.replay_days) < now() then
      raise exception 'There is no replay for this broadcast';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('uid', r.video_uid, 'duration_s', r.duration_s) order by r.created_at), '[]'::jsonb) into vids
      from public.broadcast_recordings r where r.broadcast_id = p_broadcast and r.ready;
    if jsonb_array_length(vids) = 0 then raise exception 'The replay is still being prepared'; end if;
  else
    if b.status not in ('live', 'interrupted') and ent <> 'manager' then
      raise exception '%', case when b.status in ('setup', 'ready') then 'The broadcast hasn’t started yet' else 'The broadcast is over' end;
    end if;
    if b.cf_input_id is null then raise exception 'The broadcast hasn’t started yet'; end if;
  end if;
  -- Free viewers (free tickets and public broadcasts), live or replay: a limit at once, and a monthly budget of minutes
  -- because VYBE pays their delivery. Paying viewers and organisers are never turned away.
  if ent = 'free' then
    select broadcast_settings into cfg from public.platform_config where id;
    cap := coalesce((cfg->>'free_viewer_cap')::int, 100);
    select count(distinct user_id) into free_now from public.broadcast_sessions
     where broadcast_id = p_broadcast and ended_at is null and not paid and last_seen > now() - interval '75 seconds' and user_id <> me;
    if free_now >= cap then raise exception 'This free broadcast is full right now (% viewers). Try again in a few minutes.', cap; end if;
    budget := public.broadcast_budget((select e.host from public.events e where e.id = b.event_id));
    if (budget->>'used')::bigint >= (budget->>'limit')::bigint or (budget->>'platform_used')::bigint >= (budget->>'platform_limit')::bigint then
      raise exception 'Free viewing is used up for this month. A paid ticket that includes the broadcast still plays.';
    end if;
  end if;
  -- A device that starts again (new playback URL, reload) replaces its own earlier session.
  update public.broadcast_sessions set ended_at = now() where broadcast_id = p_broadcast and user_id = me and device = p_device and ended_at is null;
  insert into public.broadcast_sessions (broadcast_id, user_id, device, replay, paid)
  values (p_broadcast, me, p_device, coalesce(p_replay, false), ent in ('paid', 'manager'))
  returning id into sid;
  -- The same account on more devices than it has tickets: the oldest stops.
  allowed := case when ent = 'manager' then 5 else public.broadcast_devices(b.event_id, me) end;
  update public.broadcast_sessions set ended_at = now()
   where id in (select id from public.broadcast_sessions where broadcast_id = p_broadcast and user_id = me and ended_at is null and id <> sid
                 order by last_seen desc offset greatest(allowed - 1, 0));
  update public.broadcast_sessions set ended_at = now()                -- and devices silent for over two minutes no longer count
   where broadcast_id = p_broadcast and user_id = me and ended_at is null and id <> sid and last_seen < now() - interval '2 minutes';
  return jsonb_build_object('session', sid, 'entitlement', ent, 'input', case when coalesce(p_replay, false) then null else b.cf_input_id end,
                            'recordings', case when coalesce(p_replay, false) then vids end, 'status', b.status, 'title', b.title,
                            'replay_until', case when b.ended_at is not null and b.replay_days > 0 then b.ended_at + make_interval(days => b.replay_days) end);
end $$;
revoke execute on function public.broadcast_play_start(uuid, text, boolean) from public, anon;
grant execute on function public.broadcast_play_start(uuid, text, boolean) to authenticated;

create or replace function public.broadcast_settings_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; cur jsonb; lim jsonb := '{"delivery_fee_cents": [0, 5000], "free_viewer_cap": [0, 100000], "max_replay_days": [0, 30], "max_per_event": [1, 10], "free_minutes_organiser": [0, 10000000], "free_minutes_platform": [0, 100000000]}';
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'Settings must be an object'; end if;
  for k in select jsonb_object_keys(p) loop
    if not lim ? k then raise exception 'Unknown setting %', k; end if;
    if jsonb_typeof(p->k) <> 'number' or (p->>k)::numeric <> floor((p->>k)::numeric)
       or (p->>k)::int < (lim->k->>0)::int or (p->>k)::int > (lim->k->>1)::int then
      raise exception '% must be a whole number from % to %', k, lim->k->>0, lim->k->>1;
    end if;
  end loop;
  update public.platform_config set broadcast_settings = broadcast_settings || p where id returning broadcast_settings into cur;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'broadcast.settings', 'platform', null, p);
  return cur;
end $$;
revoke execute on function public.broadcast_settings_set(jsonb) from public, anon;
grant execute on function public.broadcast_settings_set(jsonb) to authenticated;
