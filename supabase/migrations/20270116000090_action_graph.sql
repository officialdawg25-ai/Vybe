-- Migration 90: the connected foundation (Phases 1–3 of the Opportunity & Experience Network blueprint).
--
--   * action_links: "this relates to that, because…" between records that already exist (a plan shared in a chat, a
--     booking requested from a chat, a booking that came from an opportunity). Polymorphic, no copy of any record.
--     A link is visible only when the reader can already see BOTH ends under those tables' own RLS: the check runs as
--     the reader (entity_visible is security invoker), so no policy is bypassed. People write links directly, under
--     RLS, only between things they can see; a chat link needs the writer to be in the chat.
--   * domain_events: a transactional outbox. Triggers on bookings, applications, opportunities and plans write one
--     event in the same transaction as the change; a scheduled consumer (domain_events_process) handles them in order,
--     once each. It adds no notifications of its own here (existing ones keep working); later handlers plug into
--     domain_event_handle(). Nobody but the server and admins (counts only) can read it.
--   * search_all: one search across people, plans, communities, opportunities and services, run as the caller so every
--     table's RLS applies, with an action for each result. Keyword ranking; no AI is called.
--   * feature switches for each area, so an admin can turn any of it off without a deploy.
-- Additive only.

insert into public.feature_switches (key, note) values
  ('action_graph', 'Links between plans, bookings, opportunities, services and chats'),
  ('chat_actions', 'Share a plan, request a booking or share an opportunity from a chat'),
  ('unified_search', 'One search across people, plans, communities, opportunities and services')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- visibility, as the caller
-- Security INVOKER on purpose: each lookup runs under the caller's own RLS on that table.
create or replace function public.entity_visible(p_kind text, p_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case p_kind
    when 'post' then exists (select 1 from public.posts where id = p_id)
    when 'plan' then exists (select 1 from public.events where id = p_id)
    when 'booking' then exists (select 1 from public.bookings where id = p_id)
    when 'opportunity' then exists (select 1 from public.opportunities where id = p_id)
    when 'community' then exists (select 1 from public.communities where id = p_id)
    when 'profile' then exists (select 1 from public.profiles where id = p_id)
    when 'conversation' then exists (select 1 from public.conversations where id = p_id)
    when 'service' then exists (select 1 from public.booking_services where id = p_id and active)
    else false end
$$;
revoke execute on function public.entity_visible(text, uuid) from public, anon;
grant execute on function public.entity_visible(text, uuid) to authenticated;

-- ---------------------------------------------------------------- action links
create table if not exists public.action_links (
  id uuid primary key default gen_random_uuid(),
  source_kind text not null check (source_kind in ('post', 'plan', 'booking', 'opportunity', 'community', 'profile', 'conversation', 'service')),
  source_id uuid not null,
  target_kind text not null check (target_kind in ('post', 'plan', 'booking', 'opportunity', 'community', 'profile', 'conversation', 'service')),
  target_id uuid not null,
  relation text not null check (relation in ('shared', 'requested', 'came_from')),
  created_by uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (not (source_kind = target_kind and source_id = target_id)),
  unique (source_kind, source_id, target_kind, target_id, relation)
);
create index if not exists action_links_source_idx on public.action_links (source_kind, source_id, created_at desc);
create index if not exists action_links_target_idx on public.action_links (target_kind, target_id);
create index if not exists action_links_creator_idx on public.action_links (created_by, created_at desc);
alter table public.action_links enable row level security;
revoke all on public.action_links from anon, authenticated;
grant select, delete on public.action_links to authenticated;
grant insert (source_kind, source_id, target_kind, target_id, relation) on public.action_links to authenticated;

drop policy if exists action_links_read on public.action_links;
create policy action_links_read on public.action_links for select to authenticated
  using (public.feature_on('action_graph') and not public.is_blocked((select auth.uid()), created_by)
         and public.entity_visible(source_kind, source_id) and public.entity_visible(target_kind, target_id));
drop policy if exists action_links_write on public.action_links;
create policy action_links_write on public.action_links for insert to authenticated
  with check (created_by = (select auth.uid()) and public.feature_on('action_graph')
              and public.entity_visible(source_kind, source_id) and public.entity_visible(target_kind, target_id));
drop policy if exists action_links_remove on public.action_links;
create policy action_links_remove on public.action_links for delete to authenticated using (created_by = (select auth.uid()));

-- created_by is always the writer, and nobody floods links.
create or replace function public.trg_action_links_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
    if (select count(*) from public.action_links where created_by = auth.uid() and created_at > now() - interval '1 hour') >= 120 then
      raise exception 'Too many links in an hour. Try again later.' using errcode = '54000';
    end if;
  end if;
  new.created_at := now();
  return new;
end $$;
revoke execute on function public.trg_action_links_guard() from public, anon, authenticated;
drop trigger if exists action_links_guard on public.action_links;
create trigger action_links_guard before insert on public.action_links for each row execute function public.trg_action_links_guard();

-- What is linked from one record, with each target's title and live state, read as the caller (so RLS applies).
create or replace function public.linked_items(p_kind text, p_id uuid)
returns table (link_id uuid, kind text, id uuid, relation text, title text, subtitle text, state text, starts_at timestamptz,
               created_by uuid, created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select l.id, l.target_kind, l.target_id, l.relation,
         coalesce(e.title, b.title, o.title, s.title, c.name, pr.display_name, pr.username, left(p.body, 80)),
         case l.target_kind
           when 'plan' then concat_ws(' · ', e.venue, e.city)
           when 'booking' then b.duration_minutes || ' min'
           when 'opportunity' then concat_ws(' · ', o.category, nullif(o.city, ''))
           when 'service' then case when s.price_cents is null then 'Price on request' else 'From R' || to_char(s.price_cents / 100.0, 'FM999G999D00') end
           when 'profile' then '@' || pr.username
           else null end,
         coalesce(e.status, b.status, o.status, case when s.id is not null then case when s.active then 'active' else 'inactive' end end),
         coalesce(e.starts_at, b.starts_at, o.starts_at),
         l.created_by, l.created_at
  from public.action_links l
  left join public.events e on l.target_kind = 'plan' and e.id = l.target_id
  left join public.bookings b on l.target_kind = 'booking' and b.id = l.target_id
  left join public.opportunities o on l.target_kind = 'opportunity' and o.id = l.target_id
  left join public.booking_services s on l.target_kind = 'service' and s.id = l.target_id
  left join public.communities c on l.target_kind = 'community' and c.id = l.target_id
  left join public.profiles pr on l.target_kind = 'profile' and pr.id = l.target_id
  left join public.posts p on l.target_kind = 'post' and p.id = l.target_id
  where l.source_kind = p_kind and l.source_id = p_id
  order by l.created_at desc
  limit 50
$$;
revoke execute on function public.linked_items(text, uuid) from public, anon;
grant execute on function public.linked_items(text, uuid) to authenticated;

-- ---------------------------------------------------------------- chat actions
-- Request a booking from a one-to-one chat: the existing booking_request does the work (its own checks, notification
-- and pricing rules); this only records where it came from. Nothing is charged: the creator accepts first.
create or replace function public.chat_request_booking(p_conversation uuid, p_service uuid, p_starts_at timestamptz,
                                                       p_duration integer, p_location text, p_message text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); peer uuid; b uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('chat_actions') then raise exception 'This is switched off for now.'; end if;
  if not public.is_conversation_member(p_conversation) then raise exception 'You are not in this chat' using errcode = '42501'; end if;
  if (select is_group from public.conversations where id = p_conversation) then raise exception 'Bookings are requested from a one-to-one chat'; end if;
  select user_id into peer from public.conversation_members where conversation_id = p_conversation and user_id <> me limit 1;
  if peer is null then raise exception 'Nobody else is in this chat'; end if;
  b := public.booking_request(peer, p_service, p_starts_at, p_duration, p_location, p_message);
  insert into public.action_links (source_kind, source_id, target_kind, target_id, relation, created_by)
  values ('conversation', p_conversation, 'booking', b, 'requested', me) on conflict do nothing;
  return b;
end $$;
revoke execute on function public.chat_request_booking(uuid, uuid, timestamptz, integer, text, text) from public, anon;
grant execute on function public.chat_request_booking(uuid, uuid, timestamptz, integer, text, text) to authenticated;

-- ---------------------------------------------------------------- unified search (as the caller)
create or replace function public.search_all(p_q text, p_limit integer default 30)
returns table (kind text, id uuid, title text, subtitle text, image_path text, url_key text, action text, score real)
language plpgsql stable security invoker set search_path = '' as $$
declare
  q text := left(btrim(coalesce(p_q, '')), 60);
  pat text; pre text; word text; n integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if char_length(q) < 2 then return; end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || q || '%'; pre := q || '%'; word := '% ' || q || '%';
  return query
  select * from (
    select 'person'::text, p.id, coalesce(nullif(p.display_name, ''), p.username), '@' || p.username, p.avatar_path, p.username, 'open'::text,
           (case when p.username ilike pre or p.display_name ilike pre then 3 when p.display_name ilike word then 2 else 1 end)::real
      from public.profiles p
     where (p.username ilike pat or p.display_name ilike pat) and not public.is_blocked(auth.uid(), p.id)
     limit n
  ) a
  union all
  select * from (
    select 'plan'::text, e.id, e.title, concat_ws(' · ', to_char(e.starts_at at time zone e.timezone, 'Dy DD Mon HH24:MI'), e.venue, e.city), e.cover_path, null::text, 'open'::text,
           ((case when e.title ilike pre then 3 when e.title ilike word then 2 when e.title ilike pat then 1.5 else 0.6 end)
             + case when e.starts_at < now() + interval '14 days' then 0.4 else 0 end)::real
      from public.events e
     where e.status = 'active' and e.starts_at > now() - interval '6 hours'
       and (e.title ilike pat or e.city ilike pat or e.venue ilike pat or e.description ilike pat)
     order by e.starts_at limit n
  ) b
  union all
  select * from (
    select 'community'::text, c.id, c.name, left(c.description, 90), null::text, null::text, 'open'::text,
           (case when c.name ilike pre then 3 when c.name ilike word then 2 when c.name ilike pat then 1.5 else 0.6 end)::real
      from public.communities c
     where c.name ilike pat or c.description ilike pat
     limit n
  ) c
  union all
  select * from (
    select 'opportunity'::text, o.id, o.title, concat_ws(' · ', o.category, nullif(o.city, ''), case when o.work_mode = 'remote' then 'Remote' end), null::text, null::text, 'apply'::text,
           (case when o.title ilike pre then 3 when o.title ilike word then 2 when o.title ilike pat then 1.5 else 0.6 end)::real
      from public.opportunities o
     where o.status = 'open' and o.visibility = 'public' and (o.deadline is null or o.deadline > now())
       and (o.title ilike pat or o.description ilike pat or o.city ilike pat)
     limit n
  ) d
  union all
  select * from (
    select 'service'::text, s.id, s.title,
           concat_ws(' · ', coalesce(nullif(pr.display_name, ''), pr.username), s.duration_minutes || ' min',
                     case when s.price_cents is null then 'Price on request' else 'From R' || to_char(s.price_cents / 100.0, 'FM999G999D00') end),
           pr.avatar_path, pr.username, 'book'::text,
           (case when s.title ilike pre then 3 when s.title ilike word then 2 when s.title ilike pat then 1.5 else 0.6 end)::real
      from public.booking_services s join public.profiles pr on pr.id = s.creator
     where s.active and (s.title ilike pat or s.description ilike pat) and not public.is_blocked(auth.uid(), s.creator)
     limit n
  ) e
  order by 8 desc, 1, 3
  limit n;
end $$;
revoke execute on function public.search_all(text, integer) from public, anon;
grant execute on function public.search_all(text, integer) to authenticated;

-- ---------------------------------------------------------------- transactional outbox
create table if not exists public.domain_events (
  id bigint generated always as identity primary key,
  kind text not null check (kind ~ '^[a-z_]+\.[a-z_]+$'),
  subject_kind text not null,
  subject_id uuid not null,
  actor uuid,
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  last_error text
);
create index if not exists domain_events_pending_idx on public.domain_events (id) where processed_at is null;
create index if not exists domain_events_subject_idx on public.domain_events (subject_kind, subject_id);
alter table public.domain_events enable row level security;
revoke all on public.domain_events from anon, authenticated;

create or replace function public.trg_domain_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text := TG_ARGV[0]; st text; old_st text; d jsonb := '{}';
begin
  st := to_jsonb(new) ->> 'status';
  if TG_OP = 'UPDATE' then
    old_st := to_jsonb(old) ->> 'status';
    if st is not distinct from old_st then return new; end if;
  end if;
  if k = 'booking' then d := jsonb_build_object('client', new.client, 'creator', new.creator, 'from', old_st);
  elsif k = 'application' then d := jsonb_build_object('opportunity', new.opportunity_id, 'applicant', new.applicant, 'from', old_st);
  elsif k = 'opportunity' then d := jsonb_build_object('created_by', new.created_by, 'from', old_st);
  elsif k = 'plan' then d := jsonb_build_object('host', new.host, 'from', old_st);
  end if;
  insert into public.domain_events (kind, subject_kind, subject_id, actor, data)
  values (k || '.' || coalesce(st, 'created'), k, new.id, auth.uid(), d);
  return new;
end $$;
revoke execute on function public.trg_domain_event() from public, anon, authenticated;
drop trigger if exists domain_event on public.bookings;
create trigger domain_event after insert or update of status on public.bookings for each row execute function public.trg_domain_event('booking');
drop trigger if exists domain_event on public.opportunity_applications;
create trigger domain_event after insert or update of status on public.opportunity_applications for each row execute function public.trg_domain_event('application');
drop trigger if exists domain_event on public.opportunities;
create trigger domain_event after insert or update of status on public.opportunities for each row execute function public.trg_domain_event('opportunity');
drop trigger if exists domain_event on public.events;
create trigger domain_event after insert or update of status on public.events for each row execute function public.trg_domain_event('plan');

-- The consumer's handler. Empty for now: handlers are added by later migrations (one per event kind).
create or replace function public.domain_event_handle(e public.domain_events) returns void
language plpgsql security definer set search_path = '' as $$
begin
  return;
end $$;
revoke execute on function public.domain_event_handle(public.domain_events) from public, anon, authenticated;

-- Handles pending events in order, each once; a failing handler is retried up to 5 times, then left for an admin.
create or replace function public.domain_events_process(p_limit integer default 200) returns integer
language plpgsql security definer set search_path = '' as $$
declare e public.domain_events; n integer := 0;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  for e in select * from public.domain_events where processed_at is null and attempts < 5 order by id limit least(greatest(p_limit, 1), 1000) for update skip locked loop
    begin
      perform public.domain_event_handle(e);
      update public.domain_events set processed_at = now(), attempts = attempts + 1, last_error = null where id = e.id;
      n := n + 1;
    exception when others then
      update public.domain_events set attempts = attempts + 1, last_error = left(sqlerrm, 300) where id = e.id;
    end;
  end loop;
  delete from public.domain_events where processed_at < now() - interval '30 days';
  return n;
end $$;
revoke execute on function public.domain_events_process(integer) from public, anon, authenticated;

-- Admins see counts, never contents.
create or replace function public.admin_domain_events() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'pending', (select count(*) from public.domain_events where processed_at is null and attempts < 5),
    'failed', (select count(*) from public.domain_events where processed_at is null and attempts >= 5),
    'oldest_pending', (select min(created_at) from public.domain_events where processed_at is null),
    'last_day', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from public.domain_events where created_at > now() - interval '1 day' group by kind) x));
end $$;
revoke execute on function public.admin_domain_events() from public, anon;
grant execute on function public.admin_domain_events() to authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-domain-events', '* * * * *', $job$ select public.domain_events_process(500) $job$);
  end if;
end $$;

-- ---------------------------------------------------------------- measurement
-- Screen counters (migration 75) also count taps on Search and Messages actions, so the new actions can be measured.
alter table public.ui_counts drop constraint if exists ui_counts_screen_check;
alter table public.ui_counts add constraint ui_counts_screen_check
  check (screen in ('home', 'reels', 'discover', 'recaps', 'friends', 'trending', 'opportunities', 'communities', 'profile', 'search', 'messages'));
