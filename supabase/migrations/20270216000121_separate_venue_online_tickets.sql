-- Migration 121: venue tickets and online tickets, kept separate. No more hybrid tickets.
--
-- A hybrid ticket (door entry and the broadcast on one ticket) could be used twice at once: one person at the door while
-- someone else watched on the same account. From now on every ticket does one thing:
--   'venue'  : entry at the door. Never plays the event's broadcast.
--   'stream' : the event's broadcast on VYBE. Never opens a gate (unchanged: trg_admission_not_stream).
--
-- 1. New ticket types are venue tickets unless the organiser makes an online ticket. 'hybrid' can no longer be chosen for a
--    new type, or set on an existing one.
-- 2. Existing 'hybrid' types become 'venue', EXCEPT types with tickets already sold for an event that has a broadcast:
--    those buyers may have paid for "venue + broadcast", so their type keeps 'hybrid' and what they bought is honoured.
--    No sold ticket loses anything it was sold with.
-- 3. VYBE Live streams set to "plan ticket holders" (live_streams.access = 'ticket') open for any ticket to the plan again,
--    as they did before migration 119; otherwise converting types to 'venue' would lock those viewers out.
--
-- Additive and reversible: rollback = set the column default back to 'hybrid', restore trg_ticket_access_mode and
-- can_watch_stream from migration 119. Converted types can be found as access_mode = 'venue' with updated_at unchanged;
-- the counts are written to the update's log.

alter table public.ticket_types alter column access_mode set default 'venue';
comment on column public.ticket_types.access_mode is
  'venue = door entry only; stream = the event broadcast only, never door entry; hybrid = legacy only (sold before migration 121 for events with a broadcast), cannot be set';

-- 2. Convert, keeping only sold hybrid types at events that have a broadcast.
do $$
declare converted int; kept int;
begin
  alter table public.ticket_types disable trigger ticket_access_mode;   -- it refuses mode changes once tickets are sold
  update public.ticket_types tt set access_mode = 'venue'
   where tt.access_mode = 'hybrid'
     and not (exists (select 1 from public.tickets t where t.ticket_type_id = tt.id)
              and exists (select 1 from public.event_broadcasts b where b.event_id = tt.event_id and b.status <> 'cancelled'));
  get diagnostics converted = row_count;
  alter table public.ticket_types enable trigger ticket_access_mode;
  select count(*) into kept from public.ticket_types where access_mode = 'hybrid';
  raise notice 'separate tickets: % ticket types are now venue tickets; % sold hybrid types kept for events with a broadcast', converted, kept;
end $$;

-- 1. 'hybrid' can't be chosen any more. The rest of the rules are migration 119's.
create or replace function public.trg_ticket_access_mode() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.access_mode = 'hybrid' and (tg_op = 'INSERT' or old.access_mode is distinct from 'hybrid') then
    raise exception 'A ticket is either a venue ticket or an online ticket. Make one of each if you sell both.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.access_mode is distinct from old.access_mode
     and exists (select 1 from public.tickets t where t.ticket_type_id = old.id) then
    raise exception 'Tickets of this type are already sold, so what it includes can no longer change' using errcode = '42501';
  end if;
  if new.access_mode = 'stream' and (tg_op = 'INSERT' or old.access_mode is distinct from 'stream')
     and not exists (select 1 from public.event_broadcasts b where b.event_id = new.event_id and b.status <> 'cancelled') then
    raise exception 'Set up the broadcast first (Broadcast tab), then add online tickets' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.trg_ticket_access_mode() from public, anon, authenticated;

-- 3. VYBE Live "plan ticket holders" streams: any ticket to the plan, as before migration 119.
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
        or exists (select 1 from public.tickets t
                   where t.event_id = s.event_id and t.owner = auth.uid() and t.status in ('valid','used'));
  end if;
  if s.access = 'paid' then
    return exists (select 1 from public.stage_passes p where p.stream_id = sid and p.holder = auth.uid() and p.status in ('active', 'disputed'))
        or exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid());
  end if;
  return true;
end $$;
