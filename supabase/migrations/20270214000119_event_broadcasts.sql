-- Migration 119: hybrid tickets and event broadcasting (Cloudflare Stream live inputs).
--
-- 1. Ticket types say what they include: 'hybrid' (venue entry and the event's broadcast; every existing ticket type, so
--    nothing that was sold changes), 'venue' (entry only) or 'stream' (the broadcast only, never venue entry). The mode is
--    fixed once a ticket of the type exists. Gate scanners refuse stream-only tickets (a trigger on ticket_admissions, so
--    no scanning path, override included, can admit one). Ticket-holder LiveKit streams (migration 7) stop admitting
--    venue-only tickets.
-- 2. event_broadcasts: an event's broadcasts (up to 4: main stage, second stage, ...). Organisers create them; the video
--    itself comes from any real encoder (OBS, vMix, Wirecast, Larix on a phone, ATEM, hardware encoders) over RTMPS or
--    SRT into a Cloudflare Stream live input that the `broadcast` Edge Function creates. The input id is never readable by
--    members; the stream key is never stored (the function reads it from Cloudflare for managers only).
-- 3. Viewing: broadcast_play_start decides on the server who may watch (event managers; holders of a hybrid or stream-only
--    ticket for a ticket broadcast; any member who may see the event for a public one, blocked people excluded), records a
--    viewer session, limits devices to the tickets held, and caps free viewers (platform setting). The Edge Function then
--    signs a short-lived Cloudflare playback token. Heartbeats keep the session alive and measure watch time.
-- 4. Recordings: replay for the days the organiser chose (0 to max_replay_days), to the same people.
-- 5. Pricing: buyers pay the ticket price only. Each stream-only ticket carries a broadcast delivery charge
--    (platform_config.broadcast_settings.delivery_fee_cents, R5 at launch) added to VYBE's commission on the order, which
--    covers Cloudflare's delivery for a typical event. Hybrid and venue tickets pay the usual commission only.
-- 6. The Event Broadcast Terms (docs/legal/broadcasts.md, DRAFT for legal review) must be accepted by an organiser before
--    creating a broadcast, and are shown at checkout for tickets that include the stream.
-- Additive. Rollback: drop the new tables and functions, ticket_types.access_mode and the trigger on ticket_admissions,
-- platform_config.broadcast_settings, and restore can_watch_stream (65) and create_order (29).

-- ------------------------------------------------------------------ settings
alter table public.platform_config add column if not exists broadcast_settings jsonb not null
  default '{"delivery_fee_cents": 500, "free_viewer_cap": 100, "max_replay_days": 30, "max_per_event": 4}'::jsonb;

-- ------------------------------------------------------------------ notification kind
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
    union select unnest(array['broadcast_live'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ------------------------------------------------------------------ 1. hybrid ticket types
alter table public.ticket_types add column if not exists access_mode text not null default 'hybrid';
alter table public.ticket_types drop constraint if exists ticket_types_access_mode_check;
alter table public.ticket_types add constraint ticket_types_access_mode_check check (access_mode in ('hybrid', 'venue', 'stream'));
alter table public.ticket_types drop constraint if exists ticket_types_stream_unseated;
alter table public.ticket_types add constraint ticket_types_stream_unseated check (access_mode <> 'stream' or seating = 'none');
grant insert (access_mode) on public.ticket_types to authenticated;
grant update (access_mode) on public.ticket_types to authenticated;

-- What a ticket includes cannot change under people who bought it; a stream-only type needs a broadcast to watch.
create or replace function public.trg_ticket_access_mode() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.access_mode is distinct from old.access_mode
     and exists (select 1 from public.tickets t where t.ticket_type_id = old.id) then
    raise exception 'Tickets of this type are already sold, so what it includes can no longer change' using errcode = '42501';
  end if;
  if new.access_mode = 'stream' and (tg_op = 'INSERT' or old.access_mode is distinct from 'stream')
     and not exists (select 1 from public.event_broadcasts b where b.event_id = new.event_id and b.status <> 'cancelled') then
    raise exception 'Set up the broadcast first (Broadcast tab), then add stream-only tickets' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.trg_ticket_access_mode() from public, anon, authenticated;

-- A stream-only ticket never opens a gate, whichever scanner, gate or override is used.
create or replace function public.trg_admission_not_stream() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.direction = 'in' and exists (select 1 from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
                                      where t.id = new.ticket_id and tt.access_mode = 'stream') then
    raise exception 'STREAM-ONLY TICKET — NO VENUE ENTRY. This ticket is for the online broadcast.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.trg_admission_not_stream() from public, anon, authenticated;
drop trigger if exists admission_not_stream on public.ticket_admissions;
create trigger admission_not_stream before insert on public.ticket_admissions for each row execute function public.trg_admission_not_stream();

-- Ticket-holder LiveKit streams: unchanged except that venue-only tickets no longer open them.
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
        or exists (select 1 from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
                   where t.event_id = s.event_id and t.owner = auth.uid() and t.status in ('valid','used') and tt.access_mode <> 'venue');
  end if;
  if s.access = 'paid' then
    return exists (select 1 from public.stage_passes p where p.stream_id = sid and p.holder = auth.uid() and p.status in ('active', 'disputed'))
        or exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid());
  end if;
  return true;
end $$;

-- ------------------------------------------------------------------ 2. broadcasts
create table if not exists public.event_broadcasts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 80),
  access text not null default 'tickets' check (access in ('tickets', 'public')),
  status text not null default 'setup' check (status in ('setup', 'ready', 'live', 'interrupted', 'ended', 'cancelled')),
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  record boolean not null default true,
  replay_days integer not null default 7 check (replay_days between 0 and 30),
  cf_input_id text check (cf_input_id is null or cf_input_id ~ '^[0-9a-f]{32}$'),   -- never readable by members
  input_created_at timestamptz,
  went_live_at timestamptz,          -- the first time Cloudflare reported the encoder connected
  last_live_at timestamptz,
  ended_at timestamptz,
  state_checked_at timestamptz,
  peak_viewers integer not null default 0,
  viewer_seconds bigint not null default 0,
  terms_version text not null,       -- the Event Broadcast Terms version the creator accepted
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (scheduled_end is null or scheduled_start is null or scheduled_end > scheduled_start)
);
create index if not exists event_broadcasts_event_idx on public.event_broadcasts (event_id, created_at);
create index if not exists event_broadcasts_live_idx on public.event_broadcasts (status) where status in ('ready', 'live', 'interrupted');
alter table public.event_broadcasts enable row level security;
drop policy if exists event_broadcasts_read on public.event_broadcasts;
create policy event_broadcasts_read on public.event_broadcasts for select to authenticated using (public.can_view_event_id(event_id));
revoke all on public.event_broadcasts from anon, authenticated;
grant select (id, event_id, title, access, status, scheduled_start, scheduled_end, record, replay_days, went_live_at, last_live_at, ended_at,
              peak_viewers, created_at, updated_at) on public.event_broadcasts to authenticated;

-- Restream destinations (YouTube, Facebook, any RTMP(S) server). The key goes to Cloudflare only; VYBE keeps the host.
create table if not exists public.broadcast_outputs (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references public.event_broadcasts(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 40),
  url_host text not null check (char_length(url_host) between 3 and 200),
  cf_output_id text not null check (cf_output_id ~ '^[0-9a-f]{32}$'),
  enabled boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists broadcast_outputs_idx on public.broadcast_outputs (broadcast_id);
alter table public.broadcast_outputs enable row level security;
drop policy if exists broadcast_outputs_read on public.broadcast_outputs;
create policy broadcast_outputs_read on public.broadcast_outputs for select to authenticated
  using (exists (select 1 from public.event_broadcasts b where b.id = broadcast_id and public.can_manage_event(b.event_id)));
revoke all on public.broadcast_outputs from anon, authenticated;
grant select (id, broadcast_id, label, url_host, enabled, created_at) on public.broadcast_outputs to authenticated;

-- Recordings Cloudflare made of a broadcast (one per continuous connection).
create table if not exists public.broadcast_recordings (
  broadcast_id uuid not null references public.event_broadcasts(id) on delete cascade,
  video_uid text not null check (video_uid ~ '^[0-9a-f]{32}$'),
  duration_s integer,
  ready boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (broadcast_id, video_uid)
);
alter table public.broadcast_recordings enable row level security;
revoke all on public.broadcast_recordings from anon, authenticated;     -- read through broadcast_play_start / event_broadcasts_for

-- One row per device watching. Members never read or write it directly.
create table if not exists public.broadcast_sessions (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references public.event_broadcasts(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,         -- cleared after 90 days (only totals stay)
  device text check (char_length(device) between 8 and 64),
  replay boolean not null default false,
  paid boolean not null default false,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  watched_s integer not null default 0,
  ended_at timestamptz
);
create index if not exists broadcast_sessions_active_idx on public.broadcast_sessions (broadcast_id, last_seen) where ended_at is null;
create index if not exists broadcast_sessions_user_idx on public.broadcast_sessions (user_id, started_at desc);
alter table public.broadcast_sessions enable row level security;
revoke all on public.broadcast_sessions from anon, authenticated;

create or replace function public.trg_broadcast_touch() returns trigger
language plpgsql set search_path = '' as $$ begin new.updated_at := now(); return new; end $$;
revoke execute on function public.trg_broadcast_touch() from public, anon, authenticated;
drop trigger if exists broadcast_touch on public.event_broadcasts;
create trigger broadcast_touch before update on public.event_broadcasts for each row execute function public.trg_broadcast_touch();

drop trigger if exists ticket_access_mode on public.ticket_types;
create trigger ticket_access_mode before insert or update of access_mode on public.ticket_types for each row execute function public.trg_ticket_access_mode();

-- ------------------------------------------------------------------ who may watch
-- 'manager' | 'paid' | 'free' | null for the caller. 'paid' = holds a paid hybrid or stream-only ticket to the event.
create or replace function public.broadcast_entitlement(p_broadcast uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare b public.event_broadcasts; ev public.events; me uuid := auth.uid(); paid boolean; any_ticket boolean;
begin
  if me is null then return null; end if;
  select * into b from public.event_broadcasts where id = p_broadcast;
  if not found or b.status = 'cancelled' then return null; end if;
  select * into ev from public.events where id = b.event_id;
  if public.can_manage_event(b.event_id) then return 'manager'; end if;
  if ev.status = 'cancelled' or public.is_blocked(me, ev.host) or not public.can_view_event(ev) then return null; end if;
  select bool_or(tt.price_cents > 0), count(*) > 0 into paid, any_ticket
    from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
   where t.event_id = b.event_id and t.owner = me and t.status in ('valid', 'used') and tt.access_mode in ('hybrid', 'stream');
  if any_ticket then return case when paid then 'paid' else 'free' end; end if;
  if b.access = 'public' then return 'free'; end if;
  return null;
end $$;
revoke execute on function public.broadcast_entitlement(uuid) from public, anon;
grant execute on function public.broadcast_entitlement(uuid) to authenticated;

-- How many devices the caller may watch on at once: one per stream ticket held (a group ticket counts its people).
create or replace function public.broadcast_devices(p_event uuid, p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(1, least(10, coalesce(sum(tt.group_size), 0)::int))
    from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
   where t.event_id = p_event and t.owner = p_user and t.status in ('valid', 'used') and tt.access_mode in ('hybrid', 'stream');
$$;
revoke execute on function public.broadcast_devices(uuid, uuid) from public, anon, authenticated;

-- ------------------------------------------------------------------ organiser actions
create or replace function public.broadcast_terms_version() returns text
language sql stable security definer set search_path = '' as $$
  select version from public.legal_current where doc = 'broadcasts';
$$;
grant execute on function public.broadcast_terms_version() to authenticated;

create or replace function public.broadcast_create(p_event uuid, p_title text, p_access text default 'tickets',
  p_start timestamptz default null, p_end timestamptz default null, p_record boolean default true, p_replay_days integer default 7) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); ev public.events; cfg jsonb; v text; new_id uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if not public.can_manage_event(p_event) then raise exception 'Only the event’s organisers can set up a broadcast' using errcode = '42501'; end if;
  select * into ev from public.events where id = p_event;
  if ev.status = 'cancelled' then raise exception 'This event is cancelled'; end if;
  if coalesce(ev.ends_at, ev.starts_at + interval '6 hours') < now() then raise exception 'This event has ended'; end if;
  select broadcast_settings into cfg from public.platform_config where id;
  if (select count(*) from public.event_broadcasts where event_id = p_event and status <> 'cancelled') >= coalesce((cfg->>'max_per_event')::int, 4) then
    raise exception 'An event can have up to % broadcasts', coalesce((cfg->>'max_per_event')::int, 4);
  end if;
  v := public.broadcast_terms_version();
  if v is null or not exists (select 1 from public.user_consents u where u.user_id = me and u.doc = 'broadcasts' and u.version = v) then
    raise exception 'Agree to the Event Broadcast Terms first' using errcode = '42501';
  end if;
  if coalesce(p_access, '') not in ('tickets', 'public') then raise exception 'Choose who can watch'; end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 2 and 80 then raise exception 'Give the broadcast a name (2 to 80 characters)'; end if;
  if p_replay_days is null or p_replay_days < 0 or p_replay_days > least(30, coalesce((cfg->>'max_replay_days')::int, 30)) then
    raise exception 'Replay can be kept for 0 to % days', least(30, coalesce((cfg->>'max_replay_days')::int, 30));
  end if;
  insert into public.event_broadcasts (event_id, title, access, scheduled_start, scheduled_end, record, replay_days, terms_version, created_by)
  values (p_event, btrim(p_title), p_access, coalesce(p_start, ev.starts_at), coalesce(p_end, ev.ends_at), coalesce(p_record, true),
          case when coalesce(p_record, true) then p_replay_days else 0 end, v, me)
  returning event_broadcasts.id into new_id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (me, 'broadcast.created', 'event', p_event, jsonb_build_object('broadcast', new_id, 'access', p_access, 'terms', v));
  return new_id;
end $$;

create or replace function public.broadcast_update(p_broadcast uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.event_broadcasts; cfg jsonb; rd integer;
begin
  select * into b from public.event_broadcasts where id = p_broadcast for update;
  if not found or not public.can_manage_event(b.event_id) then raise exception 'Broadcast not found' using errcode = '42501'; end if;
  if b.status in ('ended', 'cancelled') then raise exception 'This broadcast is over'; end if;
  select broadcast_settings into cfg from public.platform_config where id;
  if p_patch ? 'title' and char_length(btrim(coalesce(p_patch->>'title', ''))) not between 2 and 80 then raise exception 'Give the broadcast a name (2 to 80 characters)'; end if;
  if p_patch ? 'access' and coalesce(p_patch->>'access', '') not in ('tickets', 'public') then raise exception 'Choose who can watch'; end if;
  if p_patch ? 'record' and b.went_live_at is not null and (p_patch->>'record')::boolean is distinct from b.record then
    raise exception 'Recording can only be changed before the broadcast first goes live';
  end if;
  rd := coalesce((p_patch->>'replay_days')::int, b.replay_days);
  if rd < 0 or rd > least(30, coalesce((cfg->>'max_replay_days')::int, 30)) then raise exception 'Replay can be kept for 0 to % days', least(30, coalesce((cfg->>'max_replay_days')::int, 30)); end if;
  update public.event_broadcasts set
    title = coalesce(btrim(p_patch->>'title'), title),
    access = coalesce(p_patch->>'access', access),
    scheduled_start = case when p_patch ? 'scheduled_start' then (p_patch->>'scheduled_start')::timestamptz else scheduled_start end,
    scheduled_end = case when p_patch ? 'scheduled_end' then (p_patch->>'scheduled_end')::timestamptz else scheduled_end end,
    record = coalesce((p_patch->>'record')::boolean, record),
    replay_days = case when coalesce((p_patch->>'record')::boolean, record) then rd else 0 end
  where id = p_broadcast;
end $$;

-- Cancelling: refused once stream-only tickets are sold (those buyers paid for this broadcast; VYBE support handles it).
create or replace function public.broadcast_cancel(p_broadcast uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.event_broadcasts; ev public.events;
begin
  select * into b from public.event_broadcasts where id = p_broadcast for update;
  if not found or not public.can_manage_event(b.event_id) then raise exception 'Broadcast not found' using errcode = '42501'; end if;
  if b.status in ('live', 'interrupted') then raise exception 'End the broadcast first'; end if;
  if b.status = 'cancelled' then return; end if;
  select * into ev from public.events where id = b.event_id;
  if ev.status <> 'cancelled' and b.went_live_at is null
     and (select count(*) from public.event_broadcasts x where x.event_id = b.event_id and x.status <> 'cancelled') = 1
     and exists (select 1 from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
                 where t.event_id = b.event_id and tt.access_mode = 'stream' and t.status in ('valid', 'used')) then
    raise exception 'Stream-only tickets are sold for this broadcast. Contact VYBE support to cancel it, so those buyers are refunded.';
  end if;
  update public.event_broadcasts set status = 'cancelled' where id = p_broadcast;
  update public.broadcast_sessions set ended_at = now() where broadcast_id = p_broadcast and ended_at is null;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'broadcast.cancelled', 'event', b.event_id, jsonb_build_object('broadcast', p_broadcast));
end $$;

-- ------------------------------------------------------------------ service actions (the broadcast Edge Function only)
create or replace function public.broadcast_input_of(p_broadcast uuid) returns text
language sql stable security definer set search_path = '' as $$ select cf_input_id from public.event_broadcasts where id = p_broadcast $$;
revoke execute on function public.broadcast_input_of(uuid) from public, anon, authenticated;

create or replace function public.broadcast_attach_input(p_broadcast uuid, p_input text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_input is not null and p_input !~ '^[0-9a-f]{32}$' then raise exception 'bad input id'; end if;
  update public.event_broadcasts set cf_input_id = p_input, input_created_at = case when p_input is null then null else now() end,
         status = case when p_input is null then 'setup' when status = 'setup' then 'ready' else status end
   where id = p_broadcast and status not in ('ended', 'cancelled');
end $$;
revoke execute on function public.broadcast_attach_input(uuid, text) from public, anon, authenticated;

-- What Cloudflare reports: connected or not. The first connection tells the people who can watch.
create or replace function public.broadcast_set_state(p_broadcast uuid, p_connected boolean, p_end boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare b public.event_broadcasts; first boolean; ev public.events; r record;
begin
  select * into b from public.event_broadcasts where id = p_broadcast for update;
  if not found or b.status in ('ended', 'cancelled') then return coalesce(b.status, 'missing'); end if;
  if p_end then
    update public.event_broadcasts set status = 'ended', ended_at = now(), state_checked_at = now() where id = p_broadcast;
    update public.broadcast_sessions set ended_at = now() where broadcast_id = p_broadcast and ended_at is null and not replay;
    return 'ended';
  end if;
  first := p_connected and b.went_live_at is null;
  update public.event_broadcasts set
    status = case when p_connected then 'live' when b.status = 'live' then 'interrupted' when b.status = 'setup' then 'setup' else b.status end,
    went_live_at = coalesce(went_live_at, case when p_connected then now() end),
    last_live_at = case when p_connected then now() else last_live_at end,
    state_checked_at = now()
  where id = p_broadcast;
  if first then
    select * into ev from public.events where id = b.event_id;
    for r in select distinct t.owner as uid from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
              where t.event_id = b.event_id and t.status in ('valid', 'used') and tt.access_mode in ('hybrid', 'stream')
             union select rs.user_id from public.event_rsvps rs where b.access = 'public' and rs.event_id = b.event_id and rs.status = 'going'
             limit 20000 loop
      if r.uid is distinct from ev.host and not public.is_blocked(r.uid, ev.host) then
        perform public.notify(r.uid, 'broadcast_live', ev.host, 'event', b.event_id, 'bl:' || b.id);
      end if;
    end loop;
  end if;
  return case when p_connected then 'live' else (select status from public.event_broadcasts where id = p_broadcast) end;
end $$;
revoke execute on function public.broadcast_set_state(uuid, boolean, boolean) from public, anon, authenticated;

create or replace function public.broadcast_add_recording(p_broadcast uuid, p_video text, p_duration integer, p_ready boolean) returns void
language sql security definer set search_path = '' as $$
  insert into public.broadcast_recordings (broadcast_id, video_uid, duration_s, ready) values (p_broadcast, p_video, p_duration, p_ready)
  on conflict (broadcast_id, video_uid) do update set duration_s = excluded.duration_s, ready = excluded.ready;
$$;
revoke execute on function public.broadcast_add_recording(uuid, text, integer, boolean) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.broadcast_input_of(uuid), public.broadcast_attach_input(uuid, text),
      public.broadcast_set_state(uuid, boolean, boolean), public.broadcast_add_recording(uuid, text, integer, boolean) to service_role;
  end if;
end $$;

-- ------------------------------------------------------------------ viewing
-- Starts a viewer session. Returns what the Edge Function needs to sign playback: the input (live) or recording (replay).
create or replace function public.broadcast_play_start(p_broadcast uuid, p_device text, p_replay boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.event_broadcasts; ent text; cfg jsonb; cap integer; allowed integer; sid uuid; vids jsonb; free_now integer;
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
    -- Free viewers (free tickets and public broadcasts) share a limit; paying viewers are never turned away.
    select broadcast_settings into cfg from public.platform_config where id;
    cap := coalesce((cfg->>'free_viewer_cap')::int, 100);
    if ent = 'free' then
      select count(distinct user_id) into free_now from public.broadcast_sessions
       where broadcast_id = p_broadcast and ended_at is null and not paid and last_seen > now() - interval '75 seconds' and user_id <> me;
      if free_now >= cap then raise exception 'This free broadcast is full right now (% viewers). Try again in a few minutes.', cap; end if;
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

-- Every ~30 s while playing. 'ok', 'replaced' (watching on another device), 'ended' or 'revoked' (no longer entitled).
create or replace function public.broadcast_heartbeat(p_session uuid, p_watched integer default 30) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.broadcast_sessions; b public.event_broadcasts; inc integer; now_viewers integer;
begin
  select * into s from public.broadcast_sessions where id = p_session and user_id = auth.uid() for update;
  if not found then return 'revoked'; end if;
  if s.ended_at is not null then return 'replaced'; end if;
  select * into b from public.event_broadcasts where id = s.broadcast_id;
  if b.status = 'cancelled' or (not s.replay and b.status = 'ended') then update public.broadcast_sessions set ended_at = now() where id = s.id; return 'ended'; end if;
  if public.broadcast_entitlement(s.broadcast_id) is null then update public.broadcast_sessions set ended_at = now() where id = s.id; return 'revoked'; end if;
  inc := least(greatest(coalesce(p_watched, 0), 0), greatest(1, extract(epoch from now() - s.last_seen)::int + 5), 120);
  update public.broadcast_sessions set last_seen = now(), watched_s = watched_s + inc where id = s.id;
  if not s.replay then
    select count(distinct user_id) into now_viewers from public.broadcast_sessions
     where broadcast_id = s.broadcast_id and ended_at is null and not replay and last_seen > now() - interval '75 seconds';
    update public.event_broadcasts set viewer_seconds = viewer_seconds + inc, peak_viewers = greatest(peak_viewers, now_viewers) where id = s.broadcast_id;
  else
    update public.event_broadcasts set viewer_seconds = viewer_seconds + inc where id = s.broadcast_id;
  end if;
  return 'ok';
end $$;
revoke execute on function public.broadcast_heartbeat(uuid, integer) from public, anon;
grant execute on function public.broadcast_heartbeat(uuid, integer) to authenticated;

create or replace function public.broadcast_stop(p_session uuid) returns void
language sql security definer set search_path = '' as $$
  update public.broadcast_sessions set ended_at = now() where id = p_session and user_id = auth.uid() and ended_at is null;
$$;
revoke execute on function public.broadcast_stop(uuid) from public, anon;
grant execute on function public.broadcast_stop(uuid) to authenticated;

-- The event page: each broadcast with what the caller can do with it.
create or replace function public.event_broadcasts_for(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); out jsonb;
begin
  if me is null or not public.can_view_event_id(p_event) then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'title', b.title, 'access', b.access, 'status', b.status, 'scheduled_start', b.scheduled_start, 'scheduled_end', b.scheduled_end,
      'went_live_at', b.went_live_at, 'ended_at', b.ended_at, 'record', b.record, 'replay_days', b.replay_days,
      'replay', b.status = 'ended' and b.replay_days > 0 and b.ended_at + make_interval(days => b.replay_days) > now()
                and exists (select 1 from public.broadcast_recordings r where r.broadcast_id = b.id and r.ready),
      'replay_until', case when b.ended_at is not null and b.replay_days > 0 then b.ended_at + make_interval(days => b.replay_days) end,
      'entitlement', public.broadcast_entitlement(b.id)) order by b.created_at), '[]'::jsonb) into out
    from public.event_broadcasts b where b.event_id = p_event and b.status <> 'cancelled';
  return out;
end $$;
revoke execute on function public.event_broadcasts_for(uuid) from public, anon;
grant execute on function public.event_broadcasts_for(uuid) to authenticated;

-- The control room's numbers (managers).
create or replace function public.broadcast_dashboard(p_broadcast uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.event_broadcasts; cfg jsonb;
begin
  select * into b from public.event_broadcasts where id = p_broadcast;
  if not found or not public.can_manage_event(b.event_id) then raise exception 'Broadcast not found' using errcode = '42501'; end if;
  select broadcast_settings into cfg from public.platform_config where id;
  return jsonb_build_object(
    'watching', (select count(distinct user_id) from public.broadcast_sessions where broadcast_id = b.id and ended_at is null and not replay and last_seen > now() - interval '75 seconds'),
    'peak', b.peak_viewers, 'viewer_minutes', b.viewer_seconds / 60,
    'replay_views', (select count(*) from public.broadcast_sessions where broadcast_id = b.id and replay),
    'has_input', b.cf_input_id is not null, 'state_checked_at', b.state_checked_at,
    'tickets', (select coalesce(jsonb_object_agg(m, n), '{}'::jsonb) from (
        select tt.access_mode m, sum(tt.group_size)::int n from public.tickets t join public.ticket_types tt on tt.id = t.ticket_type_id
         where t.event_id = b.event_id and t.status in ('valid', 'used') group by tt.access_mode) x),
    'free_viewer_cap', coalesce((cfg->>'free_viewer_cap')::int, 100),
    'delivery_fee_cents', coalesce((cfg->>'delivery_fee_cents')::int, 500),
    'recordings', (select count(*) from public.broadcast_recordings where broadcast_id = b.id and ready));
end $$;
revoke execute on function public.broadcast_dashboard(uuid) from public, anon;
grant execute on function public.broadcast_dashboard(uuid) to authenticated;

-- ------------------------------------------------------------------ admin
create or replace function public.broadcast_settings_get() returns jsonb
language sql stable security definer set search_path = '' as $$ select broadcast_settings from public.platform_config where id $$;
grant execute on function public.broadcast_settings_get() to authenticated;

create or replace function public.broadcast_settings_set(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare k text; cur jsonb; lim jsonb := '{"delivery_fee_cents": [0, 5000], "free_viewer_cap": [0, 100000], "max_replay_days": [0, 30], "max_per_event": [1, 10]}';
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

-- What broadcasting cost and earned, by month (admins). Delivery charges are those recorded on paid orders.
create or replace function public.broadcast_usage_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'months', (select coalesce(jsonb_agg(x order by x->>'month' desc), '[]'::jsonb) from (
       select jsonb_build_object('month', to_char(date_trunc('month', s.started_at), 'YYYY-MM'), 'viewer_minutes', sum(s.watched_s) / 60,
                                 'viewers', count(distinct s.user_id), 'broadcasts', count(distinct s.broadcast_id)) x
         from public.broadcast_sessions s where s.started_at > now() - interval '6 months' group by date_trunc('month', s.started_at)) m),
    'delivery_charges', (select coalesce(jsonb_agg(x order by x->>'month' desc), '[]'::jsonb) from (
       select jsonb_build_object('month', to_char(date_trunc('month', o.paid_at), 'YYYY-MM'), 'cents', sum((o.pricing->>'broadcast_delivery_cents')::bigint),
                                 'tickets', sum((o.pricing->>'stream_units')::int)) x
         from public.orders o where o.paid_at > now() - interval '6 months' and o.status in ('paid', 'partially_refunded')
          and coalesce((o.pricing->>'broadcast_delivery_cents')::bigint, 0) > 0 group by date_trunc('month', o.paid_at)) m),
    'live_now', (select count(*) from public.event_broadcasts where status = 'live'),
    'settings', (select broadcast_settings from public.platform_config where id));
end $$;
revoke execute on function public.broadcast_usage_admin() from public, anon;
grant execute on function public.broadcast_usage_admin() to authenticated;

-- ------------------------------------------------------------------ housekeeping
create or replace function public.broadcast_purge() returns void
language sql security definer set search_path = '' as $$
  update public.broadcast_sessions set ended_at = last_seen where ended_at is null and last_seen < now() - interval '10 minutes';
  -- After 90 days a session no longer says who watched or on which device; the anonymous rows keep monthly usage totals.
  update public.broadcast_sessions set user_id = null, device = null where user_id is not null and started_at < now() - interval '90 days';
  delete from public.broadcast_sessions where started_at < now() - interval '400 days';
$$;
revoke execute on function public.broadcast_purge() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.broadcast_purge() to service_role; end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-broadcast-purge', '*/15 * * * *', 'select public.broadcast_purge()');
  end if;
exception when others then null;
end $$;

revoke execute on function public.broadcast_create(uuid, text, text, timestamptz, timestamptz, boolean, integer), public.broadcast_update(uuid, jsonb),
  public.broadcast_cancel(uuid), public.broadcast_dashboard(uuid) from public, anon;
grant execute on function public.broadcast_create(uuid, text, text, timestamptz, timestamptz, boolean, integer), public.broadcast_update(uuid, jsonb),
  public.broadcast_cancel(uuid) to authenticated;

-- ------------------------------------------------------------------ the terms
insert into public.legal_documents (doc, version, title, requires_consent, published_at)
values ('broadcasts', '2026-12-25', 'Event Broadcast Terms', false, '2026-12-25')
on conflict (doc, version) do nothing;

-- ------------------------------------------------------------------ 5. checkout: the broadcast delivery charge
-- create_order as in migration 29, plus: each stream-only ticket on a paid order adds the delivery charge to VYBE's
-- commission (never more than the subtotal), with the VAT part worked out the same way. Buyers pay the ticket price only.
create or replace function public.create_order(p_event uuid, p_items jsonb, p_provider text, p_idem text, p_ref text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid(); ev public.events; cfg public.platform_config; ord public.orders; pol public.fee_policies; snap jsonb;
  it jsonb; tt public.ticket_types; q integer; subtotal bigint := 0; total_units integer := 0; mine integer; link public.promoter_links;
  stream_units integer := 0; delivery bigint := 0; commission bigint; commission_vat bigint := 0;
begin
  if uid is null then raise exception 'Sign in to buy tickets' using errcode = '28000'; end if;
  if exists (select 1 from public.buyer_flags where user_id = uid) then raise exception 'Purchases are disabled for this account. Please contact support.'; end if;
  if public.purchases_restricted(uid) then raise exception 'Purchases are paused on this account while VYBE checks recent payment activity. Contact support if this is a mistake.'; end if;
  if p_provider is null or p_provider not in ('payfast','ozow') then raise exception 'Choose PayFast or Ozow'; end if;
  if p_idem is null or char_length(p_idem) < 8 then raise exception 'Missing idempotency key'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 10 then raise exception 'Choose at least one ticket'; end if;
  if (select count(distinct e->>'ticket_type_id') from jsonb_array_elements(p_items) e) <> jsonb_array_length(p_items) then raise exception 'Each ticket type can appear once per order'; end if;

  select * into ord from public.orders where buyer = uid and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', ord.id, 'status', ord.status, 'total_cents', ord.total_cents, 'fee_cents', ord.fee_cents, 'subtotal_cents', ord.subtotal_cents, 'expires_at', ord.expires_at); end if;

  select * into cfg from public.platform_config where id;
  select * into ev from public.events e where e.id = p_event;
  if not found or ev.status <> 'active' or not public.can_view_event(ev) then raise exception 'This event is not available'; end if;
  if coalesce(ev.ends_at, ev.starts_at + interval '6 hours') < now() then raise exception 'This event has ended'; end if;

  if (select count(*) from public.orders where buyer = uid and created_at > now() - interval '10 minutes') >= 6 then raise exception 'Too many attempts. Please wait a few minutes.'; end if;
  if (select count(*) from public.orders where buyer = uid and created_at > now() - interval '24 hours') >= 30 then raise exception 'Daily purchase limit reached.'; end if;
  if (select count(*) from public.orders where buyer = uid and status = 'pending' and expires_at > now()) >= 3 then raise exception 'Finish or cancel your pending orders first.'; end if;

  -- Lock ticket types in a fixed order (by id) so two orders for the same types can never deadlock.
  for it in select e from jsonb_array_elements(p_items) e order by e->>'ticket_type_id' loop
    q := (it->>'qty')::integer;
    select * into tt from public.ticket_types where id = (it->>'ticket_type_id')::uuid and event_id = p_event for update;
    if not found then raise exception 'Unknown ticket type'; end if;
    if tt.status <> 'active' then raise exception '% is not on sale', tt.name; end if;
    if tt.sales_start is not null and tt.sales_start > now() then raise exception '% is not on sale yet', tt.name; end if;
    if tt.sales_end is not null and tt.sales_end < now() then raise exception 'Sales for % have closed', tt.name; end if;
    if q is null or q < 1 or q > tt.max_per_order then raise exception 'You can buy 1 to % of %', tt.max_per_order, tt.name; end if;
    if public.ticket_units_taken(tt.id) + q > tt.quantity_total then raise exception '% is sold out', tt.name; end if;
    if tt.access_mode = 'stream' and not exists (select 1 from public.event_broadcasts b where b.event_id = p_event and b.status <> 'cancelled') then
      raise exception '% is for a broadcast that is no longer planned', tt.name;
    end if;
    subtotal := subtotal + tt.price_cents::bigint * q;
    total_units := total_units + q * tt.group_size;
    if tt.access_mode = 'stream' and tt.price_cents > 0 then stream_units := stream_units + q * tt.group_size; end if;
  end loop;
  if total_units > cfg.max_tickets_per_order then raise exception 'You can buy up to % tickets per order', cfg.max_tickets_per_order; end if;
  select count(*) into mine from public.tickets where owner = uid and event_id = p_event and status in ('valid','used');
  if mine + total_units > 20 then raise exception 'Ticket limit per person reached for this event'; end if;

  -- Paid sales need VYBE's review of the event; free tickets do not.
  if subtotal > 0 and cfg.require_sales_review and ev.sales_review <> 'approved' then
    raise exception 'Ticket sales for this event open once VYBE has reviewed it';
  end if;

  pol := public.fee_policy_for(p_event);
  if subtotal > 0 and pol.id is null then raise exception 'Ticket sales are not configured yet'; end if;
  snap := public.price_order(pol, subtotal, total_units, cfg.vat_registered, cfg.vat_rate_bps);
  if (snap->>'total_cents')::bigint > 0 and (snap->>'total_cents')::bigint < 500 then raise exception 'The minimum card/EFT payment is R5.00'; end if;

  -- Stream-only tickets: the broadcast delivery charge joins VYBE's commission (VAT-inclusive like the rest).
  if stream_units > 0 then
    delivery := stream_units::bigint * greatest(0, coalesce((cfg.broadcast_settings->>'delivery_fee_cents')::int, 0));
    commission := least(subtotal, (snap->>'commission_cents')::bigint + delivery);
    delivery := commission - (snap->>'commission_cents')::bigint;
    if cfg.vat_registered then
      commission_vat := div(commission::numeric * cfg.vat_rate_bps + div(10000 + cfg.vat_rate_bps, 2), 10000 + cfg.vat_rate_bps)::bigint;
    end if;
    snap := snap || jsonb_build_object('stream_units', stream_units, 'broadcast_delivery_cents', delivery,
              'broadcast_delivery_fee_cents', coalesce((cfg.broadcast_settings->>'delivery_fee_cents')::int, 0),
              'commission_cents', commission, 'commission_vat_cents', commission_vat, 'organizer_net_cents', subtotal - commission);
  end if;

  -- A promoter link counts only for its own event, while active, and never for the promoter's own purchase.
  if coalesce(btrim(p_ref), '') <> '' then
    select * into link from public.promoter_links where code = upper(btrim(p_ref)) and event_id = p_event and active;
    if found and link.promoter = uid then perform public.risk_signal('self_referral', 'user', uid, jsonb_build_object('link', link.id)); link := null; end if;
  end if;
  insert into public.orders (buyer, event_id, provider, subtotal_cents, fee_cents, fee_vat_cents, total_cents, idempotency_key, expires_at,
                             fee_policy_id, pricing, commission_cents, commission_vat_cents, organizer_net_cents, referral_link_id)
  values (uid, p_event, case when subtotal = 0 then 'free' else p_provider end, subtotal, (snap->>'buyer_fee_cents')::bigint, (snap->>'buyer_fee_vat_cents')::bigint,
          (snap->>'total_cents')::bigint, p_idem, now() + make_interval(mins => cfg.hold_minutes),
          pol.id, snap, (snap->>'commission_cents')::bigint, (snap->>'commission_vat_cents')::bigint, (snap->>'organizer_net_cents')::bigint, case when subtotal > 0 then link.id end)
  returning * into ord;
  for it in select * from jsonb_array_elements(p_items) loop
    insert into public.order_items (order_id, ticket_type_id, qty, unit_price_cents)
    select ord.id, t.id, (it->>'qty')::integer, t.price_cents from public.ticket_types t where t.id = (it->>'ticket_type_id')::uuid;
  end loop;

  if ord.total_cents = 0 then perform public.issue_tickets(ord.id, 'free', null); select * into ord from public.orders where id = ord.id; end if;
  return jsonb_build_object('id', ord.id, 'status', ord.status, 'total_cents', ord.total_cents, 'fee_cents', ord.fee_cents, 'subtotal_cents', ord.subtotal_cents, 'expires_at', ord.expires_at);
end $$;
