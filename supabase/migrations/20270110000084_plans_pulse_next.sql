-- Migration 84: Plans as shared experiences (Phases 1–3 of the identity, experience and trust work).
--   * Five kinds of plan on the one events table (no second plans table).
--   * A lifecycle stage worked out from real data for each viewer (never a stored progress number).
--   * VYBE Pulse: decisions and votes, tasks, cost notes (planning only, no money moves), deadlines.
--   * VYBE NEXT: "what is worth doing next", ranked by rules from the member's own plans, invites and polls,
--     with expiry, dismiss and snooze, and a cap per kind. It needs no AI.
--   * feature_switches: an admin kill switch for each new area.
-- Additive only: no data is changed or removed. Reads go through RLS; every write goes through a checked function.

-- ---------------------------------------------------------------- switches
create table if not exists public.feature_switches (
  key text primary key check (key ~ '^[a-z_]{3,40}$'),
  enabled boolean not null default true,
  note text not null default '' check (char_length(note) <= 300),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.feature_switches enable row level security;
drop policy if exists feature_switches_read on public.feature_switches;
create policy feature_switches_read on public.feature_switches for select to authenticated using (true);
revoke all on public.feature_switches from anon, authenticated;
grant select on public.feature_switches to authenticated;
insert into public.feature_switches (key, note) values
  ('plans_pulse', 'Decisions, votes, tasks and cost notes on plans'),
  ('vybe_next', 'What is worth doing next')
on conflict (key) do nothing;

create or replace function public.feature_on(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select enabled from public.feature_switches where key = p_key), false)
$$;
create or replace function public.admin_set_feature(p_key text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.feature_switches set enabled = p_enabled, updated_by = auth.uid(), updated_at = now() where key = p_key;
  if not found then raise exception 'Unknown switch'; end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'feature.set', 'feature', null, jsonb_build_object('key', p_key, 'enabled', p_enabled));
end $$;
revoke execute on function public.feature_on(text), public.admin_set_feature(text, boolean) from public, anon;
grant execute on function public.feature_on(text), public.admin_set_feature(text, boolean) to authenticated;

-- ---------------------------------------------------------------- plan kinds
alter table public.events add column if not exists plan_kind text not null default 'experience';
alter table public.events drop constraint if exists events_plan_kind_check;
alter table public.events add constraint events_plan_kind_check
  check (plan_kind in ('spontaneous', 'experience', 'open_invite', 'mission', 'gathering'));
grant insert (plan_kind) on public.events to authenticated;
grant update (plan_kind) on public.events to authenticated;

-- The caller's part in a plan: host (or someone who manages it), going, maybe, invited, or null.
create or replace function public.plan_role(p_event uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then null
    when public.can_manage_event(p_event) then 'host'
    else (select r.status from public.event_rsvps r where r.event_id = p_event and r.user_id = auth.uid() and r.status in ('going', 'maybe', 'invited'))
  end
$$;
-- May the caller add to and vote in this plan's Pulse?
create or replace function public.plan_can_pulse(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.plan_role(p_event) in ('host', 'going', 'maybe'), false)
    and exists (select 1 from public.events e where e.id = p_event and e.status in ('active', 'postponed'))
$$;

-- ---------------------------------------------------------------- Pulse tables
create table if not exists public.plan_decisions (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  question text not null check (char_length(btrim(question)) between 3 and 200),
  closes_at timestamptz,
  closed_at timestamptz,
  chosen_option uuid,
  created_at timestamptz not null default now()
);
create index if not exists plan_decisions_event_idx on public.plan_decisions (event_id, created_at);
create table if not exists public.plan_decision_options (
  id uuid primary key default gen_random_uuid(),
  decision_id uuid not null references public.plan_decisions(id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  sort integer not null default 0,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists plan_decision_options_idx on public.plan_decision_options (decision_id, sort);
create table if not exists public.plan_decision_votes (
  decision_id uuid not null references public.plan_decisions(id) on delete cascade,
  option_id uuid not null references public.plan_decision_options(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (decision_id, user_id)
);
create table if not exists public.plan_tasks (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 140),
  assignee uuid references public.profiles(id) on delete set null,
  due_at timestamptz,
  done_at timestamptz,
  done_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists plan_tasks_event_idx on public.plan_tasks (event_id, created_at);
create index if not exists plan_tasks_assignee_idx on public.plan_tasks (assignee) where done_at is null;
create table if not exists public.plan_costs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 2 and 120),
  amount_cents bigint not null check (amount_cents between 0 and 100000000),
  per text not null default 'total' check (per in ('total', 'person')),
  created_at timestamptz not null default now()
);
create index if not exists plan_costs_event_idx on public.plan_costs (event_id);

alter table public.plan_decisions enable row level security;
alter table public.plan_decision_options enable row level security;
alter table public.plan_decision_votes enable row level security;
alter table public.plan_tasks enable row level security;
alter table public.plan_costs enable row level security;
drop policy if exists plan_decisions_read on public.plan_decisions;
create policy plan_decisions_read on public.plan_decisions for select to authenticated using (public.plan_role(event_id) is not null);
drop policy if exists plan_decision_options_read on public.plan_decision_options;
create policy plan_decision_options_read on public.plan_decision_options for select to authenticated
  using (exists (select 1 from public.plan_decisions d where d.id = decision_id and public.plan_role(d.event_id) is not null));
drop policy if exists plan_decision_votes_read on public.plan_decision_votes;
create policy plan_decision_votes_read on public.plan_decision_votes for select to authenticated
  using (exists (select 1 from public.plan_decisions d where d.id = decision_id and public.plan_role(d.event_id) is not null));
drop policy if exists plan_tasks_read on public.plan_tasks;
create policy plan_tasks_read on public.plan_tasks for select to authenticated using (public.plan_role(event_id) is not null);
drop policy if exists plan_costs_read on public.plan_costs;
create policy plan_costs_read on public.plan_costs for select to authenticated using (public.plan_role(event_id) is not null);
-- Supabase grants new tables to anon and authenticated by default; take that back so only the functions below write.
revoke all on public.plan_decisions, public.plan_decision_options, public.plan_decision_votes, public.plan_tasks, public.plan_costs from anon, authenticated;
grant select on public.plan_decisions, public.plan_decision_options, public.plan_decision_votes, public.plan_tasks, public.plan_costs to authenticated;
-- No insert/update/delete grants: writes only through the functions below.

-- Notification type for plan activity (list restored from migration 80, plus the new types).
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
   'plan_decision', 'plan_task', 'verification_update'));

-- Everyone taking part in a plan (host and going/maybe), except the caller.
create or replace function public.plan_people(p_event uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct u), '{}') from (
    select e.host as u from public.events e where e.id = p_event
    union select r.user_id from public.event_rsvps r where r.event_id = p_event and r.status in ('going', 'maybe')
  ) x where u is distinct from auth.uid()
$$;
revoke execute on function public.plan_people(uuid) from public, anon, authenticated;

create or replace function public.pulse_guard(p_event uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.feature_on('plans_pulse') then raise exception 'Planning together is switched off for now'; end if;
  if not public.plan_can_pulse(p_event) then raise exception 'Only people taking part in this plan can do that' using errcode = '42501'; end if;
end $$;
revoke execute on function public.pulse_guard(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- Pulse writes
create or replace function public.plan_decision_add(p_event uuid, p_question text, p_options text[], p_closes_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d uuid; o text; i integer := 0; n integer;
begin
  perform public.pulse_guard(p_event);
  select count(distinct lower(btrim(x))) into n from unnest(coalesce(p_options, '{}')) x where btrim(x) <> '';
  if n < 2 or n > 12 then raise exception 'A decision needs 2 to 12 different options'; end if;
  if p_closes_at is not null and (p_closes_at < now() + interval '10 minutes' or p_closes_at > now() + interval '180 days') then
    raise exception 'Pick a deadline between 10 minutes and 180 days from now';
  end if;
  if (select count(*) from public.plan_decisions where event_id = p_event and closed_at is null) >= 20 then raise exception 'This plan already has 20 open decisions'; end if;
  insert into public.plan_decisions (event_id, created_by, question, closes_at) values (p_event, auth.uid(), btrim(p_question), p_closes_at) returning id into d;
  for o in select y.v from (select distinct on (lower(btrim(x))) btrim(x) as v, ord from unnest(p_options) with ordinality t(x, ord)
             where btrim(x) <> '' order by lower(btrim(x)), ord) y order by y.ord loop
    i := i + 1;
    insert into public.plan_decision_options (decision_id, label, sort, created_by) values (d, o, i, auth.uid());
  end loop;
  perform public.notify(u, 'plan_decision', auth.uid(), 'event', p_event, 'pd:' || d) from unnest(public.plan_people(p_event)) u;
  return d;
end $$;

create or replace function public.plan_vote(p_decision uuid, p_option uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.plan_decisions;
begin
  select * into d from public.plan_decisions where id = p_decision;
  if not found then raise exception 'Decision not found'; end if;
  perform public.pulse_guard(d.event_id);
  if d.closed_at is not null or (d.closes_at is not null and d.closes_at <= now()) then raise exception 'This decision is closed'; end if;
  if p_option is null then delete from public.plan_decision_votes where decision_id = p_decision and user_id = auth.uid(); return; end if;
  if not exists (select 1 from public.plan_decision_options where id = p_option and decision_id = p_decision) then raise exception 'That option is not part of this decision'; end if;
  insert into public.plan_decision_votes (decision_id, option_id, user_id) values (p_decision, p_option, auth.uid())
  on conflict (decision_id, user_id) do update set option_id = excluded.option_id, created_at = now();
end $$;

-- Close a decision (its creator or the host). With no option given, the most-voted option wins; a tie stays undecided.
create or replace function public.plan_decision_close(p_decision uuid, p_option uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d public.plan_decisions; pick uuid; top bigint; ties integer;
begin
  select * into d from public.plan_decisions where id = p_decision for update;
  if not found then raise exception 'Decision not found'; end if;
  perform public.pulse_guard(d.event_id);
  if d.created_by <> auth.uid() and public.plan_role(d.event_id) <> 'host' then raise exception 'Only the host or whoever asked can close this' using errcode = '42501'; end if;
  if d.closed_at is not null then return d.chosen_option; end if;
  if p_option is not null then
    if not exists (select 1 from public.plan_decision_options where id = p_option and decision_id = p_decision) then raise exception 'That option is not part of this decision'; end if;
    pick := p_option;
  else
    select max(c) into top from (select count(*) c from public.plan_decision_votes where decision_id = p_decision group by option_id) x;
    select count(*) into ties from (select option_id from public.plan_decision_votes where decision_id = p_decision group by option_id having count(*) = top) x;
    if ties = 1 then select option_id into pick from public.plan_decision_votes where decision_id = p_decision group by option_id having count(*) = top; end if;
  end if;
  update public.plan_decisions set closed_at = now(), chosen_option = pick where id = p_decision;
  perform public.notify(u, 'plan_decision', auth.uid(), 'event', d.event_id, 'pdc:' || d.id) from unnest(public.plan_people(d.event_id)) u;
  return pick;
end $$;

create or replace function public.plan_task_add(p_event uuid, p_title text, p_due_at timestamptz default null, p_assignee uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t uuid;
begin
  perform public.pulse_guard(p_event);
  if p_assignee is not null and p_assignee <> auth.uid() and not (p_assignee = any(public.plan_people(p_event))) then
    raise exception 'You can only give a task to someone taking part';
  end if;
  if (select count(*) from public.plan_tasks where event_id = p_event) >= 60 then raise exception 'This plan already has 60 tasks'; end if;
  insert into public.plan_tasks (event_id, created_by, title, due_at, assignee) values (p_event, auth.uid(), btrim(p_title), p_due_at, p_assignee) returning id into t;
  if p_assignee is not null and p_assignee <> auth.uid() then perform public.notify(p_assignee, 'plan_task', auth.uid(), 'event', p_event, 'pt:' || t); end if;
  return t;
end $$;

-- claim, unclaim, done, undo, delete. Anyone taking part may claim an open task or tick it off;
-- only the assignee, the creator or the host may unclaim, undo or delete.
create or replace function public.plan_task_set(p_task uuid, p_action text) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.plan_tasks; own boolean;
begin
  select * into t from public.plan_tasks where id = p_task for update;
  if not found then raise exception 'Task not found'; end if;
  perform public.pulse_guard(t.event_id);
  own := auth.uid() in (t.assignee, t.created_by) or public.plan_role(t.event_id) = 'host';
  case p_action
    when 'claim' then
      if t.assignee is not null and t.assignee <> auth.uid() then raise exception 'Someone already has this'; end if;
      update public.plan_tasks set assignee = auth.uid() where id = p_task;
    when 'unclaim' then
      if not own then raise exception 'Not yours to change' using errcode = '42501'; end if;
      update public.plan_tasks set assignee = null where id = p_task;
    when 'done' then
      if t.assignee is not null and t.assignee <> auth.uid() and not own then raise exception 'This is someone else''s task' using errcode = '42501'; end if;
      update public.plan_tasks set done_at = now(), done_by = auth.uid() where id = p_task and done_at is null;
    when 'undo' then
      if not own and t.done_by is distinct from auth.uid() then raise exception 'Not yours to change' using errcode = '42501'; end if;
      update public.plan_tasks set done_at = null, done_by = null where id = p_task;
    when 'delete' then
      if not own then raise exception 'Not yours to change' using errcode = '42501'; end if;
      delete from public.plan_tasks where id = p_task;
    else raise exception 'Unknown action';
  end case;
end $$;

create or replace function public.plan_cost_add(p_event uuid, p_label text, p_amount_cents bigint, p_per text default 'total') returns uuid
language plpgsql security definer set search_path = '' as $$
declare c uuid;
begin
  perform public.pulse_guard(p_event);
  if (select count(*) from public.plan_costs where event_id = p_event) >= 40 then raise exception 'This plan already has 40 cost notes'; end if;
  insert into public.plan_costs (event_id, created_by, label, amount_cents, per) values (p_event, auth.uid(), btrim(p_label), p_amount_cents, coalesce(p_per, 'total')) returning id into c;
  return c;
end $$;
create or replace function public.plan_cost_delete(p_cost uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.plan_costs;
begin
  select * into c from public.plan_costs where id = p_cost;
  if not found then return; end if;
  perform public.pulse_guard(c.event_id);
  if c.created_by <> auth.uid() and public.plan_role(c.event_id) <> 'host' then raise exception 'Not yours to change' using errcode = '42501'; end if;
  delete from public.plan_costs where id = p_cost;
end $$;

-- ---------------------------------------------------------------- lifecycle
-- DISCOVER → INTEREST → COORDINATE → COMMIT → PREPARE → EXPERIENCE → REMEMBER → CONTINUE, for the caller, from real records only.
create or replace function public.plan_stage(p_event uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare e public.events; role text; fin timestamptz; rec text;
begin
  select * into e from public.events where id = p_event;
  if not found or not public.can_view_event(e) then return null; end if;
  if e.status = 'cancelled' then return 'cancelled'; end if;
  role := public.plan_role(p_event);
  fin := coalesce(e.ends_at, e.starts_at + interval '6 hours');
  if now() >= e.starts_at and now() < fin then return case when role in ('host', 'going') then 'experience' else 'discover' end; end if;
  if now() >= fin then
    if role not in ('host', 'going') or role is null then return 'discover'; end if;
    select x.state into rec from public.experiences x where x.event_id = p_event;
    return case when rec in ('published', 'preserved') then 'continue' else 'remember' end;
  end if;
  if role is null then return 'discover'; end if;
  if role in ('invited', 'maybe') then return 'interest'; end if;
  if exists (select 1 from public.plan_decisions d where d.event_id = p_event and d.closed_at is null and (d.closes_at is null or d.closes_at > now())) then return 'coordinate'; end if;
  if e.starts_at <= now() + interval '48 hours' then return 'prepare'; end if;
  return 'commit';
end $$;

-- Everything the Pulse screen needs, for people taking part (and invitees, read-only).
create or replace function public.plan_pulse(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare role text; going integer; total bigint; per_person bigint;
begin
  role := public.plan_role(p_event);
  if role is null then return jsonb_build_object('role', null, 'stage', public.plan_stage(p_event), 'enabled', public.feature_on('plans_pulse')); end if;
  select count(*) into going from public.event_rsvps where event_id = p_event and status = 'going';
  going := going + case when exists (select 1 from public.events e where e.id = p_event and not exists (
    select 1 from public.event_rsvps r where r.event_id = p_event and r.user_id = e.host and r.status = 'going')) then 1 else 0 end;
  select coalesce(sum(amount_cents) filter (where per = 'total'), 0), coalesce(sum(amount_cents) filter (where per = 'person'), 0)
    into total, per_person from public.plan_costs where event_id = p_event;
  return jsonb_build_object(
    'role', role, 'stage', public.plan_stage(p_event), 'enabled', public.feature_on('plans_pulse'),
    'can_edit', public.plan_can_pulse(p_event), 'going', going,
    'decisions', coalesce((select jsonb_agg(jsonb_build_object(
        'id', d.id, 'question', d.question, 'closes_at', d.closes_at, 'closed_at', d.closed_at, 'chosen', d.chosen_option,
        'mine', d.created_by = auth.uid(),
        'my_vote', (select v.option_id from public.plan_decision_votes v where v.decision_id = d.id and v.user_id = auth.uid()),
        'voters', (select count(*) from public.plan_decision_votes v where v.decision_id = d.id),
        'options', (select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label,
            'votes', (select count(*) from public.plan_decision_votes v where v.option_id = o.id)) order by o.sort)
          from public.plan_decision_options o where o.decision_id = d.id)
      ) order by (d.closed_at is not null), d.closes_at nulls last, d.created_at) from public.plan_decisions d where d.event_id = p_event), '[]'),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'title', t.title, 'due_at', t.due_at, 'done_at', t.done_at, 'mine', t.created_by = auth.uid(),
        'assignee', case when t.assignee is null then null else (select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path)
          from public.profiles p where p.id = t.assignee) end
      ) order by (t.done_at is not null), t.due_at nulls last, t.created_at) from public.plan_tasks t where t.event_id = p_event), '[]'),
    'costs', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label, 'amount_cents', c.amount_cents, 'per', c.per,
        'mine', c.created_by = auth.uid()) order by c.created_at) from public.plan_costs c where c.event_id = p_event), '[]'),
    'cost_total_cents', total, 'cost_per_person_cents', per_person,
    'estimate_each_cents', case when going > 0 then (total + going - 1) / going + per_person else null end
  );
end $$;

-- The member's own plans: upcoming, planning together (open decisions or tasks), or past.
create or replace function public.my_plans(p_tab text) returns setof public.events
language sql stable security definer set search_path = '' as $$
  select e.* from public.events e
  where (e.host = auth.uid() or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = auth.uid()
           and r.status = any(case when p_tab = 'together' then array['going', 'maybe'] else array['going'] end)))
    and (e.status <> 'draft' or e.host = auth.uid())
    and case p_tab
      when 'upcoming' then coalesce(e.ends_at, e.starts_at + interval '6 hours') >= now() and e.status in ('draft', 'active', 'postponed')
      when 'together' then coalesce(e.ends_at, e.starts_at + interval '6 hours') >= now() and e.status in ('active', 'postponed')
        and (exists (select 1 from public.plan_decisions d where d.event_id = e.id and d.closed_at is null)
          or exists (select 1 from public.plan_tasks t where t.event_id = e.id and t.done_at is null))
      when 'past' then coalesce(e.ends_at, e.starts_at + interval '6 hours') < now() and e.status in ('active', 'completed')
      else false end
  order by case when p_tab = 'past' then -extract(epoch from e.starts_at) else extract(epoch from e.starts_at) end
  limit 60
$$;

revoke execute on function public.plan_role(uuid), public.plan_can_pulse(uuid), public.plan_decision_add(uuid, text, text[], timestamptz),
  public.plan_vote(uuid, uuid), public.plan_decision_close(uuid, uuid), public.plan_task_add(uuid, text, timestamptz, uuid),
  public.plan_task_set(uuid, text), public.plan_cost_add(uuid, text, bigint, text), public.plan_cost_delete(uuid),
  public.plan_stage(uuid), public.plan_pulse(uuid), public.my_plans(text) from public, anon;
grant execute on function public.plan_role(uuid), public.plan_can_pulse(uuid), public.plan_decision_add(uuid, text, text[], timestamptz),
  public.plan_vote(uuid, uuid), public.plan_decision_close(uuid, uuid), public.plan_task_add(uuid, text, timestamptz, uuid),
  public.plan_task_set(uuid, text), public.plan_cost_add(uuid, text, bigint, text), public.plan_cost_delete(uuid),
  public.plan_stage(uuid), public.plan_pulse(uuid), public.my_plans(text) to authenticated;

-- ---------------------------------------------------------------- VYBE NEXT
create table if not exists public.next_dismissals (
  user_id uuid not null references public.profiles(id) on delete cascade,
  item_key text not null check (char_length(item_key) between 3 and 120),
  until timestamptz,                         -- null = dismissed for good; otherwise snoozed until then
  created_at timestamptz not null default now(),
  primary key (user_id, item_key)
);
alter table public.next_dismissals enable row level security;
drop policy if exists next_dismissals_own on public.next_dismissals;
create policy next_dismissals_own on public.next_dismissals for select to authenticated using (user_id = auth.uid());
revoke all on public.next_dismissals from anon, authenticated;
grant select on public.next_dismissals to authenticated;

create or replace function public.next_dismiss(p_key text, p_snooze_hours integer default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_snooze_hours is not null and (p_snooze_hours < 1 or p_snooze_hours > 24 * 14) then raise exception 'Snooze for 1 hour to 14 days'; end if;
  insert into public.next_dismissals (user_id, item_key, until)
  values (auth.uid(), p_key, case when p_snooze_hours is null then null else now() + make_interval(hours => p_snooze_hours) end)
  on conflict (user_id, item_key) do update set until = excluded.until, created_at = now();
  delete from public.next_dismissals where user_id = auth.uid() and until is not null and until < now() - interval '30 days';
end $$;

-- Ranked by rules: the sooner something closes or starts, the higher it ranks; at most two of a kind.
-- Each item expires on its own (a closed decision, a started plan, a past deadline drops out).
create or replace function public.vybe_next(p_limit integer default 5) returns jsonb
language sql stable security definer set search_path = '' as $$
  with me as (select auth.uid() as id),
  items as (
    -- a decision in one of my plans that is waiting on my vote
    select 'vote:' || d.id as key, 'vote' as kind, d.question as title, e.title as context,
      '/app/plans/' || e.id || '#pulse' as href, coalesce(d.closes_at, e.starts_at) as at, 0 as weight
    from public.plan_decisions d join public.events e on e.id = d.event_id, me
    where d.closed_at is null and (d.closes_at is null or d.closes_at > now()) and e.starts_at > now() and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status in ('going', 'maybe')))
      and not exists (select 1 from public.plan_decision_votes v where v.decision_id = d.id and v.user_id = me.id)
    union all
    -- a task I have taken on that is not done
    select 'task:' || t.id, 'task', t.title, e.title, '/app/plans/' || e.id || '#pulse', coalesce(t.due_at, e.starts_at), 1
    from public.plan_tasks t join public.events e on e.id = t.event_id, me
    where t.assignee = me.id and t.done_at is null and e.status in ('active', 'postponed') and coalesce(t.due_at, e.starts_at) > now() - interval '1 day'
    union all
    -- a plan I am going to that starts within 48 hours
    select 'prepare:' || e.id, 'prepare', e.title, null, '/app/plans/' || e.id, e.starts_at, 2
    from public.events e, me
    where e.starts_at > now() and e.starts_at <= now() + interval '48 hours' and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status = 'going'))
    union all
    -- an invitation I have not answered
    select 'invite:' || e.id, 'invite', e.title, (select coalesce(p.display_name, p.username) from public.profiles p where p.id = e.host),
      '/app/plans/' || e.id, e.starts_at, 3
    from public.event_rsvps r join public.events e on e.id = r.event_id, me
    where r.user_id = me.id and r.status = 'invited' and e.starts_at > now() and e.status in ('active', 'postponed') and not public.is_blocked(me.id, e.host)
    union all
    -- a community poll closing within 3 days that I have not voted in
    select 'poll:' || p.id, 'poll', p.question, c.name, '/app/communities/' || c.id || '?tab=together&part=polls', p.closes_at, 4
    from public.community_polls p join public.communities c on c.id = p.community_id
      join public.community_members m on m.community_id = c.id, me
    where m.user_id = me.id and m.status = 'active' and p.closed_at is null and p.closes_at > now() and p.closes_at <= now() + interval '3 days'
      and not exists (select 1 from public.community_poll_votes v where v.poll_id = p.id and v.user_id = me.id)
    union all
    -- a shared memory I was invited to add to
    select 'recap:' || x.id, 'recap', x.title, null, '/app/recaps/' || x.short_code, x.ends_at, 5
    from public.experience_members em join public.experiences x on x.id = em.experience_id, me
    where em.user_id = me.id and em.status = 'invited' and x.hidden_at is null and x.state in ('upcoming', 'happening', 'collecting')
  ),
  live as (
    select i.* from items i, me
    where me.id is not null and public.feature_on('vybe_next')
      and not exists (select 1 from public.next_dismissals n where n.user_id = me.id and n.item_key = i.key and (n.until is null or n.until > now()))
  ),
  ranked as (
    select l.*, row_number() over (partition by l.kind order by l.at nulls last, l.key) as nth from (select distinct on (key) * from live order by key) l
  )
  select coalesce(jsonb_agg(jsonb_build_object('key', key, 'kind', kind, 'title', title, 'context', context, 'href', href, 'at', at)
    order by at nulls last, weight), '[]')
  from (select * from ranked where nth <= 2 order by at nulls last, weight limit greatest(1, least(coalesce(p_limit, 5), 10))) z
$$;
revoke execute on function public.next_dismiss(text, integer), public.vybe_next(integer) from public, anon;
grant execute on function public.next_dismiss(text, integer), public.vybe_next(integer) to authenticated;
