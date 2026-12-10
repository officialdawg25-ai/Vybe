-- Migration 91: Phases 4–6 of the Opportunity & Experience Network blueprint, on the foundation of migration 90.
--
--   Phase 4  Opportunities → bookings: when a publisher accepts an applicant who takes bookings, they can request a booking
--            with them in one step. It goes through the existing booking_request (same checks; nothing is charged until
--            the creator accepts and the client pays) and is linked back to the opportunity (action_links, came_from).
--   Phase 5  Availability: a creator may set weekly hours. When set, a request must fall inside them and may not overlap a
--            booking that is accepted or paid. Others see free slots only, never what is booked.
--            NOT built, on purpose: deposits and split payments for group bookings. They change how money moves and need
--            the owner's approval first; nobody is ever charged for someone else.
--   Phase 6  "Looking for": a member saves what they are looking for (private to them, expires, deletable). The event
--            outbox matches new public plans and open public opportunities against it and sends the member a
--            notification: a suggestion only, nothing is booked, sent or bought.
--            My Pulse: one read of what needs you and what is coming up across plans, bookings and applications.
--            Participation on Passport: counts of what someone actually took part in, shown to the audience they choose
--            (friends by default; under-18s friends only), never as a score.
-- Additive only.

insert into public.feature_switches (key, note) values
  ('opportunity_booking', 'Book an accepted applicant straight from an opportunity'),
  ('availability', 'Weekly booking hours for creators'),
  ('intents', 'Looking for: private alerts when a matching plan or opportunity appears'),
  ('my_pulse', 'What needs you and what is coming up, across plans, bookings and applications'),
  ('participation', 'Participation facts on Passport')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- Phase 4: opportunity → booking
create or replace function public.opportunity_book_applicant(p_application uuid, p_starts_at timestamptz, p_duration integer,
                                                             p_location text, p_message text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); a public.opportunity_applications; o public.opportunities; b uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('opportunity_booking') then raise exception 'This is switched off for now.'; end if;
  select * into a from public.opportunity_applications where id = p_application;
  if not found then raise exception 'Application not found'; end if;
  select * into o from public.opportunities where id = a.opportunity_id;
  if not public.opportunity_manager(o.id) then
    raise exception 'Only the people who run this opportunity can do this' using errcode = '42501';
  end if;
  if a.status <> 'accepted' then raise exception 'Accept the application first'; end if;
  b := public.booking_request(a.applicant, null, p_starts_at, p_duration, p_location, p_message);
  insert into public.action_links (source_kind, source_id, target_kind, target_id, relation, created_by)
  values ('opportunity', o.id, 'booking', b, 'came_from', me) on conflict do nothing;
  return b;
end $$;
revoke execute on function public.opportunity_book_applicant(uuid, timestamptz, integer, text, text) from public, anon;
grant execute on function public.opportunity_book_applicant(uuid, timestamptz, integer, text, text) to authenticated;

-- ---------------------------------------------------------------- Phase 5: availability
create table if not exists public.booking_availability (
  id uuid primary key default gen_random_uuid(),
  creator uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),           -- 0 = Sunday
  start_min smallint not null check (start_min between 0 and 1425),
  end_min smallint not null check (end_min between 15 and 1440),
  timezone text not null default 'Africa/Johannesburg' check (char_length(timezone) between 3 and 64),
  created_at timestamptz not null default now(),
  check (end_min > start_min)
);
create index if not exists booking_availability_creator_idx on public.booking_availability (creator, weekday);
alter table public.booking_availability enable row level security;
revoke all on public.booking_availability from anon, authenticated;
grant select, delete on public.booking_availability to authenticated;
grant insert (weekday, start_min, end_min, timezone) on public.booking_availability to authenticated;
drop policy if exists booking_availability_own on public.booking_availability;
create policy booking_availability_own on public.booking_availability for all to authenticated
  using (creator = (select auth.uid())) with check (creator = (select auth.uid()) and public.feature_on('availability'));
create or replace function public.trg_booking_availability() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown time zone' using errcode = '22023';
  end if;
  if (select count(*) from public.booking_availability where creator = new.creator) >= 42 then
    raise exception 'That is enough booking hours. Remove some first.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.trg_booking_availability() from public, anon, authenticated;
drop trigger if exists booking_availability_guard on public.booking_availability;
create trigger booking_availability_guard before insert on public.booking_availability for each row execute function public.trg_booking_availability();

-- Is this time inside the creator's hours (when they set any, and p_hours) and free of accepted or paid bookings?
create or replace function public.booking_time_ok(p_creator uuid, p_start timestamptz, p_minutes integer, p_ignore uuid default null, p_hours boolean default true)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare w record; ok boolean := false; has boolean := false; ls timestamp; sm integer;
begin
  if p_hours and public.feature_on('availability') then
    for w in select * from public.booking_availability where creator = p_creator loop
      has := true;
      ls := p_start at time zone w.timezone;
      sm := extract(hour from ls)::integer * 60 + extract(minute from ls)::integer;
      if extract(dow from ls)::integer = w.weekday and sm >= w.start_min and sm + p_minutes <= w.end_min then ok := true; end if;
    end loop;
    if has and not ok then return 'That time is outside their booking hours. Pick one of the open times.'; end if;
  end if;
  if exists (select 1 from public.bookings b where b.creator = p_creator and b.status in ('awaiting_payment', 'confirmed')
             and (p_ignore is null or b.id <> p_ignore)
             and tstzrange(b.starts_at, b.starts_at + make_interval(mins => b.duration_minutes)) && tstzrange(p_start, p_start + make_interval(mins => p_minutes))) then
    return 'That time is already booked. Pick another time.';
  end if;
  return null;
end $$;
revoke execute on function public.booking_time_ok(uuid, timestamptz, integer, uuid, boolean) from public, anon, authenticated;

-- New requests: inside the hours and free. Accepting a request: still free (the creator may accept outside their hours).
create or replace function public.trg_booking_time() returns trigger
language plpgsql security definer set search_path = '' as $$
declare why text;
begin
  if not public.feature_on('availability') then return new; end if;
  if TG_OP = 'INSERT' then
    why := public.booking_time_ok(new.creator, new.starts_at, new.duration_minutes, new.id, true);
  elsif new.status = 'awaiting_payment' and old.status = 'requested' then
    why := public.booking_time_ok(new.creator, new.starts_at, new.duration_minutes, new.id, false);
  end if;
  if why is not null then raise exception '%', why using errcode = '22023'; end if;
  return new;
end $$;
revoke execute on function public.trg_booking_time() from public, anon, authenticated;
drop trigger if exists booking_time on public.bookings;
create trigger booking_time before insert or update of status on public.bookings for each row execute function public.trg_booking_time();

-- Free slots only (never who booked what), for anyone who can see the creator's page.
create or replace function public.creator_open_slots(p_creator uuid, p_minutes integer default 60, p_days integer default 14)
returns table (starts_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare w record; d date; s integer; t timestamptz; mins integer := least(greatest(coalesce(p_minutes, 60), 15), 1440);
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('availability') or not public.creator_page_visible(p_creator) or public.is_blocked(auth.uid(), p_creator) then return; end if;
  for w in select * from public.booking_availability where creator = p_creator order by weekday, start_min loop
    for d in select g::date from generate_series((now() at time zone w.timezone)::date, (now() at time zone w.timezone)::date + least(greatest(coalesce(p_days, 14), 1), 60), interval '1 day') g loop
      continue when extract(dow from d) <> w.weekday;
      s := w.start_min;
      while s + mins <= w.end_min loop
        t := (d + make_interval(mins => s)) at time zone w.timezone;
        if t >= now() + interval '2 hours' and public.booking_time_ok(p_creator, t, mins, null, true) is null then
          starts_at := t; return next;
        end if;
        s := s + 30;
      end loop;
    end loop;
  end loop;
end $$;
revoke execute on function public.creator_open_slots(uuid, integer, integer) from public, anon;
grant execute on function public.creator_open_slots(uuid, integer, integer) to authenticated;

-- ---------------------------------------------------------------- Phase 6: looking for
create table if not exists public.intents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  what text not null check (char_length(btrim(what)) between 3 and 120),
  city text check (city is null or char_length(city) <= 80),
  kinds text[] not null default '{plan,opportunity}' check (kinds <@ array['plan', 'opportunity'] and cardinality(kinds) >= 1),
  expires_at timestamptz not null default now() + interval '30 days',
  created_at timestamptz not null default now(),
  last_matched_at timestamptz,
  matches integer not null default 0
);
create index if not exists intents_user_idx on public.intents (user_id, created_at desc);
create index if not exists intents_live_idx on public.intents (expires_at);
alter table public.intents enable row level security;
revoke all on public.intents from anon, authenticated;
grant select, delete on public.intents to authenticated;
drop policy if exists intents_own on public.intents;
create policy intents_own on public.intents for all to authenticated using (user_id = (select auth.uid()));

create or replace function public.intent_save(p_what text, p_city text default null, p_kinds text[] default '{plan,opportunity}', p_days integer default 30) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); id uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('intents') then raise exception 'This is switched off for now.'; end if;
  if (select count(*) from public.intents where user_id = me and expires_at > now()) >= 10 then
    raise exception 'You can keep up to 10 at a time. Remove one first.';
  end if;
  insert into public.intents (user_id, what, city, kinds, expires_at)
  values (me, btrim(p_what), nullif(btrim(coalesce(p_city, '')), ''), coalesce(p_kinds, '{plan,opportunity}'),
          now() + make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90)))
  returning intents.id into id;
  return id;
end $$;
revoke execute on function public.intent_save(text, text, text[], integer) from public, anon;
grant execute on function public.intent_save(text, text, text[], integer) to authenticated;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message', 'moderation', 'account_status', 'appeal_update', 'post_ripple', 'post_update',
   'idea_chosen', 'post_outcome', 'post_milestone', 'collab_invite', 'collab_accepted',
   'plan_decision', 'plan_task', 'verification_update', 'discussion_invite', 'intent_match'));

-- Words of three letters or more in the intent must all appear in the text.
create or replace function public.intent_matches_text(p_what text, p_text text) returns boolean
language sql immutable set search_path = '' as $$
  select exists (select 1 from regexp_split_to_table(lower(p_what), '[^[:alnum:]]+') w where char_length(w) >= 3)
     and not exists (select 1 from regexp_split_to_table(lower(p_what), '[^[:alnum:]]+') w where char_length(w) >= 3 and position(w in lower(p_text)) = 0)
$$;

-- The outbox consumer's handler (replaces the empty one from migration 90).
create or replace function public.domain_event_handle(e public.domain_events) returns void
language plpgsql security definer set search_path = '' as $$
declare kind text; owner uuid; body text; place text; etype text; i record;
begin
  if not public.feature_on('intents') then return; end if;
  if e.kind = 'plan.active' then
    select 'plan', ev.host, concat_ws(' ', ev.title, ev.description, ev.venue, ev.city), coalesce(ev.city, ''), 'event'
      into kind, owner, body, place, etype
      from public.events ev where ev.id = e.subject_id and ev.visibility = 'public' and ev.status = 'active' and ev.starts_at > now();
  elsif e.kind = 'opportunity.open' then
    select 'opportunity', o.created_by, concat_ws(' ', o.title, o.description, o.city), coalesce(o.city, ''), 'opportunity'
      into kind, owner, body, place, etype
      from public.opportunities o where o.id = e.subject_id and o.status = 'open' and o.visibility = 'public';
  else
    return;
  end if;
  if kind is null then return; end if;
  for i in select * from public.intents t
           where t.expires_at > now() and kind = any (t.kinds) and t.user_id <> owner and not public.is_blocked(t.user_id, owner)
             and (t.city is null or place ilike t.city)
             and public.intent_matches_text(t.what, body)
             and (t.last_matched_at is null or t.last_matched_at < now() - interval '1 day' or t.matches < 3)
           limit 500 loop
    perform public.notify(i.user_id, 'intent_match', owner, etype, e.subject_id, 'intent:' || i.id || ':' || e.subject_id);
    update public.intents set matches = case when last_matched_at < now() - interval '1 day' then 1 else matches + 1 end, last_matched_at = now() where id = i.id;
  end loop;
end $$;
revoke execute on function public.domain_event_handle(public.domain_events) from public, anon, authenticated;

-- ---------------------------------------------------------------- Phase 6: my Pulse
create or replace function public.my_pulse() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('my_pulse') then return null; end if;
  return jsonb_build_object(
    'needs_you', coalesce((select jsonb_agg(x order by x->>'at') from (
        select jsonb_build_object('kind', 'booking_request', 'id', b.id, 'title', b.title, 'who', coalesce(nullif(p.display_name, ''), p.username), 'at', b.starts_at) x
          from public.bookings b join public.profiles p on p.id = b.client where b.creator = me and b.status = 'requested'
        union all
        select jsonb_build_object('kind', 'booking_pay', 'id', b.id, 'title', b.title, 'who', coalesce(nullif(p.display_name, ''), p.username), 'at', b.starts_at)
          from public.bookings b join public.profiles p on p.id = b.creator where b.client = me and b.status = 'awaiting_payment'
        union all
        select jsonb_build_object('kind', 'applications', 'id', o.id, 'title', o.title, 'count', count(*), 'at', min(a.created_at))
          from public.opportunities o join public.opportunity_applications a on a.opportunity_id = o.id
         where a.status = 'submitted' and public.opportunity_manager(o.id)
         group by o.id, o.title
        limit 30) s), '[]'),
    'coming_up', coalesce((select jsonb_agg(x order by x->>'at') from (
        select jsonb_build_object('kind', 'plan', 'id', ev.id, 'title', ev.title, 'at', ev.starts_at, 'place', concat_ws(', ', ev.venue, ev.city)) x
          from public.events ev
         where ev.status = 'active' and ev.starts_at between now() and now() + interval '14 days'
           and (ev.host = me or exists (select 1 from public.event_rsvps r where r.event_id = ev.id and r.user_id = me and r.status = 'going'))
        union all
        select jsonb_build_object('kind', 'booking', 'id', b.id, 'title', b.title, 'at', b.starts_at, 'place', b.location)
          from public.bookings b where (b.client = me or b.creator = me) and b.status = 'confirmed' and b.starts_at between now() and now() + interval '14 days'
        limit 30) s), '[]'),
    'updates', coalesce((select jsonb_agg(x order by x->>'at' desc) from (
        select jsonb_build_object('kind', 'application', 'id', o.id, 'title', o.title, 'status', a.status, 'at', a.updated_at) x
          from public.opportunity_applications a join public.opportunities o on o.id = a.opportunity_id
         where a.applicant = me and a.status <> 'submitted' and a.updated_at > now() - interval '7 days'
        limit 20) s), '[]'));
end $$;
revoke execute on function public.my_pulse() from public, anon;
grant execute on function public.my_pulse() to authenticated;

-- ---------------------------------------------------------------- Phase 6: participation on Passport
alter table public.profile_sections drop constraint if exists profile_sections_section_check;
alter table public.profile_sections add constraint profile_sections_section_check
  check (section in ('interests', 'experiences', 'contributions', 'opportunities', 'credentials', 'participation'));
create or replace function public.section_audience(p_user uuid, p_section text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select audience from public.profile_sections where user_id = p_user and section = p_section),
    case p_section when 'experiences' then 'friends' when 'participation' then 'friends' else 'everyone' end)
$$;

-- Counts of real records only. Null when the viewer may not see this section.
create or replace function public.participation_facts(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('participation') or not public.can_see_section(p_user, 'participation') then return null; end if;
  return jsonb_build_object(
    'plans_attended', (select count(*) from public.event_rsvps r join public.events ev on ev.id = r.event_id
                        where r.user_id = p_user and r.status = 'going' and ev.status = 'active' and ev.starts_at < now() and ev.host <> p_user),
    'plans_hosted', (select count(*) from public.events ev where ev.host = p_user and ev.status = 'active' and ev.starts_at < now()),
    'bookings_delivered', (select count(*) from public.bookings b where b.creator = p_user and b.status = 'completed'),
    'bookings_made', (select count(*) from public.bookings b where b.client = p_user and b.status = 'completed'),
    'opportunities_won', (select count(*) from public.opportunity_applications a where a.applicant = p_user and a.status = 'accepted'),
    'audience', public.section_audience(p_user, 'participation'));
end $$;
revoke execute on function public.participation_facts(uuid) from public, anon;
grant execute on function public.participation_facts(uuid) to authenticated;
