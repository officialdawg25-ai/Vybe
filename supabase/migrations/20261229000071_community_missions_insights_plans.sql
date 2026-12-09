-- Migration 71: Communities Phase 5 (missions), Phase 6 (community insights) and Phase 8 (membership plans, not on sale).
--
-- Missions: goals a community sets for its members ("Post 3 times this week", "Enter the challenge"). Progress is
-- counted from what members really did in the community during the mission's dates, never typed in; a "custom"
-- mission is claimed by the member and confirmed by a moderator. Insights: real counts for the people who run the
-- community (no estimates, nothing invented). Plans: owners describe paid membership tiers and which Spaces they
-- unlock. Nothing is sold here: a plan needs VYBE approval, and even an approved plan stays "not on sale" until
-- checkout is connected with explicit approval. Owners can give a plan to someone for free (a gift), which is real
-- access enforced by the database through the Space membership VYBE already has. Additive only.

-- ---------------------------------------------------------------- Phase 5: missions
create table if not exists public.community_missions (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 3 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  kind text not null check (kind in ('posts', 'comments', 'event_going', 'challenge_entry', 'poll_votes', 'tasks_done', 'custom')),
  target integer not null default 1 check (target between 1 and 1000),
  badge text not null default '' check (char_length(badge) <= 40),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists community_missions_idx on public.community_missions (community_id, ends_at desc);

create table if not exists public.community_mission_claims (
  mission_id uuid not null references public.community_missions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  note text not null default '' check (char_length(note) <= 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (mission_id, user_id)
);

-- How far a member is with a mission: counted from their real activity in this community between its dates.
create or replace function public.cx_mission_progress(m public.community_missions, p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select least(m.target, case m.kind
    when 'posts' then (select count(*) from public.posts p where p.author = p_user and p.community_id = m.community_id and p.created_at between m.starts_at and m.ends_at)
    when 'comments' then (select count(*) from public.comments c join public.posts p on p.id = c.post_id
                           where c.author = p_user and p.community_id = m.community_id and c.created_at between m.starts_at and m.ends_at)
    when 'event_going' then (select count(*) from public.event_rsvps r join public.events e on e.id = r.event_id
                              where r.user_id = p_user and r.status = 'going' and e.community_id = m.community_id and e.status = 'active'
                                and e.starts_at between m.starts_at and m.ends_at)
    when 'challenge_entry' then (select count(*) from public.community_challenge_entries x join public.community_challenges ch on ch.id = x.challenge_id
                                  where x.user_id = p_user and ch.community_id = m.community_id and x.created_at between m.starts_at and m.ends_at)
    when 'poll_votes' then (select count(distinct v.poll_id) from public.community_poll_votes v join public.community_polls pl on pl.id = v.poll_id
                             where v.user_id = p_user and pl.community_id = m.community_id and v.created_at between m.starts_at and m.ends_at)
    when 'tasks_done' then (select count(*) from public.community_project_tasks t join public.community_projects pr on pr.id = t.project_id
                             where t.assignee = p_user and pr.community_id = m.community_id and t.done_at between m.starts_at and m.ends_at)
    else (select count(*) from public.community_mission_claims cl where cl.mission_id = m.id and cl.user_id = p_user and cl.status = 'approved')
  end)::integer $$;

create or replace function public.mission_create(p_community uuid, p_title text, p_kind text, p_target integer, p_ends_at timestamptz,
  p_description text default '', p_badge text default '', p_starts_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; s timestamptz := coalesce(p_starts_at, now());
begin
  if not (public.cx_can(p_community, 'host') or public.cx_can(p_community, 'moderate')) then raise exception 'Only hosts and moderators can set missions' using errcode = '42501'; end if;
  if p_ends_at is null or p_ends_at <= greatest(s, now()) or p_ends_at > s + interval '180 days' then raise exception 'A mission ends after it starts, within 180 days' using errcode = '22023'; end if;
  if (select count(*) from public.community_missions where community_id = p_community and archived_at is null and ends_at > now()) >= 20 then
    raise exception 'A community can run up to 20 missions at a time' using errcode = '22023'; end if;
  insert into public.community_missions (community_id, created_by, title, description, kind, target, badge, starts_at, ends_at)
    values (p_community, auth.uid(), btrim(p_title), coalesce(p_description, ''), p_kind, case when p_kind = 'custom' then 1 else coalesce(p_target, 1) end,
            left(btrim(coalesce(p_badge, '')), 40), s, p_ends_at)
    returning community_missions.id into v_id;
  perform public.community_log(p_community, 'mission.created', jsonb_build_object('mission', v_id, 'title', btrim(p_title)));
  return v_id;
end $$;

create or replace function public.mission_archive(p_mission uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.community_missions;
begin
  select * into m from public.community_missions where id = p_mission;
  if not found or not (m.created_by = auth.uid() or public.cx_can(m.community_id, 'moderate')) then raise exception 'Only whoever set it or a moderator can end a mission' using errcode = '42501'; end if;
  update public.community_missions set archived_at = coalesce(archived_at, now()) where id = p_mission;
  perform public.community_log(m.community_id, 'mission.archived', jsonb_build_object('mission', p_mission, 'title', m.title));
end $$;

create or replace function public.mission_claim(p_mission uuid, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare m public.community_missions;
begin
  select * into m from public.community_missions where id = p_mission;
  if not found or not public.cx_member(m.community_id) then raise exception 'Mission not found' using errcode = 'P0002'; end if;
  if m.kind <> 'custom' then raise exception 'This mission counts what you do automatically' using errcode = '22023'; end if;
  if m.archived_at is not null or now() not between m.starts_at and m.ends_at then raise exception 'This mission isn''t open' using errcode = '22023'; end if;
  insert into public.community_mission_claims (mission_id, user_id, note) values (p_mission, auth.uid(), left(coalesce(p_note, ''), 300))
    on conflict (mission_id, user_id) do update set note = excluded.note, status = 'pending', reviewed_by = null, created_at = now()
    where public.community_mission_claims.status = 'declined';
end $$;

create or replace function public.mission_review(p_mission uuid, p_user uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.community_missions;
begin
  select * into m from public.community_missions where id = p_mission;
  if not found or not (m.created_by = auth.uid() or public.cx_can(m.community_id, 'moderate')) then raise exception 'Only whoever set it or a moderator can confirm' using errcode = '42501'; end if;
  update public.community_mission_claims set status = case when p_approve then 'approved' else 'declined' end, reviewed_by = auth.uid()
   where mission_id = p_mission and user_id = p_user;
  if not found then raise exception 'No claim from that member' using errcode = 'P0002'; end if;
  perform public.community_log(m.community_id, case when p_approve then 'mission.confirmed' else 'mission.declined' end, jsonb_build_object('mission', p_mission, 'user', p_user));
end $$;

create or replace function public.community_missions_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then jsonb_build_object(
    'can_set', public.cx_can(p_community, 'host') or public.cx_can(p_community, 'moderate'),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', m.id, 'title', m.title, 'description', m.description, 'kind', m.kind, 'target', m.target, 'badge', m.badge,
        'starts_at', m.starts_at, 'ends_at', m.ends_at,
        'state', case when m.archived_at is not null then 'ended' when now() < m.starts_at then 'soon' when now() <= m.ends_at then 'open' else 'ended' end,
        'by', public.cx_person(m.created_by), 'can_manage', m.created_by = auth.uid() or public.cx_can(m.community_id, 'moderate'),
        'mine', public.cx_mission_progress(m, auth.uid()),
        'my_claim', (select c.status from public.community_mission_claims c where c.mission_id = m.id and c.user_id = auth.uid()),
        'completed', (select count(*) from public.community_members cm where cm.community_id = m.community_id and cm.status = 'active' and cm.role <> 'guest'
                        and public.cx_mission_progress(m, cm.user_id) >= m.target),
        'claims', case when m.kind = 'custom' and (m.created_by = auth.uid() or public.cx_can(m.community_id, 'moderate')) then
            coalesce((select jsonb_agg(jsonb_build_object('user', public.cx_person(c.user_id), 'note', c.note, 'created_at', c.created_at) order by c.created_at)
              from public.community_mission_claims c where c.mission_id = m.id and c.status = 'pending'), '[]') end)
      order by (m.archived_at is null and now() <= m.ends_at) desc, m.ends_at)
      from (select * from public.community_missions where community_id = p_community order by ends_at desc limit 40) m), '[]'),
    -- Badges the caller earned here (finished missions that had a badge).
    'my_badges', coalesce((select jsonb_agg(distinct m.badge) from public.community_missions m
        where m.community_id = p_community and m.badge <> '' and public.cx_mission_progress(m, auth.uid()) >= m.target), '[]')) end $$;

-- ---------------------------------------------------------------- Phase 6: community insights (real counts, staff only)
create or replace function public.community_insights(p_community uuid, p_days integer default 28) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d integer := least(greatest(coalesce(p_days, 28), 7), 90);
  since timestamptz := now() - make_interval(days => d);
  prev timestamptz := now() - make_interval(days => d * 2);
begin
  if not (public.cx_can(p_community, 'manage') or public.cx_can(p_community, 'moderate')) then return null; end if;
  return jsonb_build_object(
    'days', d,
    'members', (select count(*) from public.community_members where community_id = p_community and status = 'active'),
    'joined', (select count(*) from public.community_members where community_id = p_community and status = 'active' and created_at >= since),
    'left', (select count(*) from public.audit_log where entity_type = 'community' and entity_id = p_community and action = 'community.left' and created_at >= since),
    'pending', (select count(*) from public.community_members where community_id = p_community and status = 'pending'),
    'posts', (select count(*) from public.posts where community_id = p_community and created_at >= since),
    'posts_before', (select count(*) from public.posts where community_id = p_community and created_at >= prev and created_at < since),
    'comments', (select count(*) from public.comments c join public.posts p on p.id = c.post_id where p.community_id = p_community and c.created_at >= since),
    'reactions', (select count(*) from public.reactions r join public.posts p on p.id = r.post_id where p.community_id = p_community and r.created_at >= since),
    -- Active = posted, commented or reacted in the community during the period.
    'active', (select count(distinct u) from (
        select p.author u from public.posts p where p.community_id = p_community and p.created_at >= since
        union all select c.author from public.comments c join public.posts p on p.id = c.post_id where p.community_id = p_community and c.created_at >= since
        union all select r.user_id from public.reactions r join public.posts p on p.id = r.post_id where p.community_id = p_community and r.created_at >= since) a),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', g.day, 'posts', g.posts, 'comments', g.comments) order by g.day) from (
        select dd::date as day,
          (select count(*) from public.posts p where p.community_id = p_community and p.created_at >= dd and p.created_at < dd + interval '1 day') posts,
          (select count(*) from public.comments c join public.posts p on p.id = c.post_id where p.community_id = p_community and c.created_at >= dd and c.created_at < dd + interval '1 day') comments
        from generate_series(date_trunc('day', since), date_trunc('day', now()), interval '1 day') dd) g), '[]'),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('hour', h, 'posts', n) order by h) from (
        select extract(hour from p.created_at at time zone 'utc')::integer h, count(*) n from public.posts p
         where p.community_id = p_community and p.created_at >= since group by 1) x), '[]'),
    'top', coalesce((select jsonb_agg(public.cx_person(t.u) || jsonb_build_object('posts', t.posts, 'comments', t.comments) order by t.posts + t.comments desc) from (
        select u, sum(pp)::integer posts, sum(cc)::integer comments from (
          select p.author u, 1 pp, 0 cc from public.posts p where p.community_id = p_community and p.created_at >= since
          union all select c.author, 0, 1 from public.comments c join public.posts p on p.id = c.post_id where p.community_id = p_community and c.created_at >= since) z
        group by u order by sum(pp) + sum(cc) desc limit 5) t), '[]'),
    'spaces', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'posts', (select count(*) from public.posts p where p.space_id = s.id and p.created_at >= since))
        order by s.position) from public.community_spaces s where s.community_id = p_community and s.archived_at is null), '[]'),
    'events', jsonb_build_object(
        'upcoming', (select count(*) from public.events e where e.community_id = p_community and e.status = 'active' and e.starts_at > now()),
        'going', (select count(*) from public.event_rsvps r join public.events e on e.id = r.event_id where e.community_id = p_community and r.status = 'going' and r.updated_at >= since)),
    'together', jsonb_build_object(
        'poll_votes', (select count(*) from public.community_poll_votes v join public.community_polls pl on pl.id = v.poll_id where pl.community_id = p_community and v.created_at >= since),
        'challenge_entries', (select count(*) from public.community_challenge_entries x join public.community_challenges ch on ch.id = x.challenge_id where ch.community_id = p_community and x.created_at >= since),
        'tasks_done', (select count(*) from public.community_project_tasks t join public.community_projects pr on pr.id = t.project_id where pr.community_id = p_community and t.done_at >= since)));
end $$;

-- ---------------------------------------------------------------- Phase 8: membership plans (described, approved, not on sale)
create table if not exists public.community_plans (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  description text not null default '' check (char_length(description) <= 1000),
  price_cents integer not null check (price_cents between 0 and 10000000),
  currency text not null default 'ZAR' check (currency ~ '^[A-Z]{3}$'),
  period_days integer not null default 30 check (period_days in (30, 90, 365)),
  benefits text[] not null default '{}' check (cardinality(benefits) <= 10),
  space_ids uuid[] not null default '{}' check (cardinality(space_ids) <= 20),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'declined', 'retired')),
  -- Set only when checkout is connected with explicit approval; no function here sets it.
  on_sale boolean not null default false,
  review_note text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists community_plans_idx on public.community_plans (community_id);

create table if not exists public.community_plan_members (
  plan_id uuid not null references public.community_plans(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  source text not null check (source in ('gift', 'payment')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  granted_by uuid references public.profiles(id) on delete set null,
  primary key (plan_id, user_id)
);

-- Space access for plan holders goes through space_members (restricted Spaces), so every existing check applies.
create or replace function public.cx_plan_sync(p_plan uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.community_plans; holds boolean;
begin
  select * into pl from public.community_plans where id = p_plan;
  if not found then return; end if;
  holds := exists (select 1 from public.community_plan_members pm where pm.plan_id = p_plan and pm.user_id = p_user and (pm.ends_at is null or pm.ends_at > now()))
           and exists (select 1 from public.community_members cm where cm.community_id = pl.community_id and cm.user_id = p_user and cm.status = 'active');
  if holds then
    insert into public.space_members (space_id, user_id, role, added_by)
      select s.id, p_user, 'member', null from public.community_spaces s where s.id = any (pl.space_ids) and s.community_id = pl.community_id
      on conflict (space_id, user_id) do nothing;
  else
    -- Only access that came from a plan (added_by null, plain member) is taken away, and only if no other plan still gives it.
    delete from public.space_members sm where sm.user_id = p_user and sm.space_id = any (pl.space_ids) and sm.added_by is null and sm.role = 'member'
      and not exists (select 1 from public.community_plan_members o join public.community_plans op on op.id = o.plan_id
                       where o.user_id = p_user and o.plan_id <> p_plan and sm.space_id = any (op.space_ids) and (o.ends_at is null or o.ends_at > now()));
  end if;
end $$;

create or replace function public.community_plan_save(p_community uuid, p_plan uuid, p_patch jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := p_plan; pl public.community_plans; spaces uuid[];
begin
  if not public.cx_can(p_community, 'billing') then raise exception 'Only the owner sets up membership plans' using errcode = '42501'; end if;
  spaces := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p_patch -> 'space_ids', '[]')) x), '{}');
  if exists (select 1 from unnest(spaces) sid where not exists (select 1 from public.community_spaces s where s.id = sid and s.community_id = p_community and s.access = 'restricted')) then
    raise exception 'Plans unlock this community''s restricted Spaces only' using errcode = '22023'; end if;
  if v_id is null then
    insert into public.community_plans (community_id, name, description, price_cents, currency, period_days, benefits, space_ids, created_by)
      values (p_community, btrim(p_patch ->> 'name'), coalesce(p_patch ->> 'description', ''), (p_patch ->> 'price_cents')::integer,
              coalesce(p_patch ->> 'currency', 'ZAR'), coalesce((p_patch ->> 'period_days')::integer, 30),
              coalesce((select array_agg(left(btrim(b), 80)) from jsonb_array_elements_text(coalesce(p_patch -> 'benefits', '[]')) b where btrim(b) <> ''), '{}'), spaces, auth.uid())
      returning community_plans.id into v_id;
    perform public.community_log(p_community, 'plan.created', jsonb_build_object('plan', v_id, 'name', btrim(p_patch ->> 'name')));
    return v_id;
  end if;
  select * into pl from public.community_plans where id = v_id and community_id = p_community;
  if not found then raise exception 'Plan not found' using errcode = 'P0002'; end if;
  -- A change to the price or what it gives goes back to VYBE for review.
  update public.community_plans set
    name = coalesce(nullif(btrim(p_patch ->> 'name'), ''), name),
    description = coalesce(p_patch ->> 'description', description),
    price_cents = coalesce((p_patch ->> 'price_cents')::integer, price_cents),
    period_days = coalesce((p_patch ->> 'period_days')::integer, period_days),
    benefits = case when p_patch ? 'benefits' then coalesce((select array_agg(left(btrim(b), 80)) from jsonb_array_elements_text(p_patch -> 'benefits') b where btrim(b) <> ''), '{}') else benefits end,
    space_ids = case when p_patch ? 'space_ids' then spaces else space_ids end,
    status = case when p_patch ->> 'status' = 'retired' then 'retired'
                  when p_patch ->> 'status' = 'submitted' and status in ('draft', 'declined', 'approved') then 'submitted'
                  when status = 'approved' and (p_patch ? 'price_cents' or p_patch ? 'space_ids' or p_patch ? 'period_days') then 'submitted'
                  else status end,
    on_sale = case when p_patch ->> 'status' = 'retired' then false else on_sale end,
    updated_at = now()
   where id = v_id;
  perform public.community_log(p_community, 'plan.updated', jsonb_build_object('plan', v_id, 'name', pl.name));
  return v_id;
end $$;

-- VYBE staff review a plan (price, wording, what it unlocks). Approval does not put it on sale.
create or replace function public.community_plan_review(p_plan uuid, p_approve boolean, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.community_plans;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  select * into pl from public.community_plans where id = p_plan;
  if not found or pl.status <> 'submitted' then raise exception 'Only submitted plans are reviewed' using errcode = '22023'; end if;
  update public.community_plans set status = case when p_approve then 'approved' else 'declined' end, review_note = p_note, reviewed_by = auth.uid(), updated_at = now() where id = p_plan;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
    values (auth.uid(), case when p_approve then 'community_plan.approved' else 'community_plan.declined' end, 'community', pl.community_id, jsonb_build_object('plan', p_plan, 'note', p_note));
end $$;

create or replace function public.community_plans_review_queue() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description,
      'price_cents', p.price_cents, 'currency', p.currency, 'period_days', p.period_days, 'benefits', p.benefits, 'updated_at', p.updated_at,
      'community', jsonb_build_object('id', c.id, 'name', c.name)) order by p.updated_at)
    from public.community_plans p join public.communities c on c.id = p.community_id where p.status = 'submitted'), '[]') end $$;

-- Owners give a plan to someone for free (for a set time or until taken back). Paid holders come only from checkout.
create or replace function public.community_plan_gift(p_plan uuid, p_user uuid, p_days integer default null) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.community_plans;
begin
  select * into pl from public.community_plans where id = p_plan;
  if not found or not public.cx_can(pl.community_id, 'billing') then raise exception 'Only the owner gives plans' using errcode = '42501'; end if;
  if pl.status = 'retired' then raise exception 'That plan is retired' using errcode = '22023'; end if;
  if not exists (select 1 from public.community_members where community_id = pl.community_id and user_id = p_user and status = 'active' and role <> 'guest') then
    raise exception 'Plans go to members of the community' using errcode = '22023'; end if;
  if p_days is not null and p_days not between 1 and 365 then raise exception 'A gift lasts 1 to 365 days' using errcode = '22023'; end if;
  insert into public.community_plan_members (plan_id, user_id, source, ends_at, granted_by)
    values (p_plan, p_user, 'gift', case when p_days is not null then now() + make_interval(days => p_days) end, auth.uid())
    on conflict (plan_id, user_id) do update set source = 'gift', starts_at = now(), ends_at = excluded.ends_at, granted_by = excluded.granted_by
    where public.community_plan_members.source = 'gift';
  perform public.cx_plan_sync(p_plan, p_user);
  perform public.community_log(pl.community_id, 'plan.gifted', jsonb_build_object('plan', p_plan, 'user', p_user, 'days', p_days));
  perform public.notify(p_user, 'community_join', auth.uid(), 'community', pl.community_id, 'plan:' || p_plan || ':' || p_user);
end $$;

create or replace function public.community_plan_revoke(p_plan uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.community_plans;
begin
  select * into pl from public.community_plans where id = p_plan;
  if not found or not public.cx_can(pl.community_id, 'billing') then raise exception 'Only the owner takes plans back' using errcode = '42501'; end if;
  delete from public.community_plan_members where plan_id = p_plan and user_id = p_user and source = 'gift';
  if not found then raise exception 'Only gifted plans can be taken back here' using errcode = '22023'; end if;
  perform public.cx_plan_sync(p_plan, p_user);
  perform public.community_log(pl.community_id, 'plan.revoked', jsonb_build_object('plan', p_plan, 'user', p_user));
end $$;

-- Hourly: time-limited plans that ended lose the Spaces they unlocked.
create or replace function public.community_plans_expire() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in delete from public.community_plan_members where ends_at is not null and ends_at <= now() returning plan_id, user_id loop
    perform public.cx_plan_sync(r.plan_id, r.user_id); n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.community_plans_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) or public.community_is_public(p_community) then jsonb_build_object(
    'can_edit', public.cx_can(p_community, 'billing'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'price_cents', p.price_cents,
        'currency', p.currency, 'period_days', p.period_days, 'benefits', p.benefits, 'status', p.status, 'on_sale', p.on_sale,
        'review_note', case when public.cx_can(p_community, 'billing') then p.review_note end,
        'spaces', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name)) from public.community_spaces s where s.id = any (p.space_ids)), '[]'),
        'mine', (select jsonb_build_object('source', m.source, 'ends_at', m.ends_at) from public.community_plan_members m
                  where m.plan_id = p.id and m.user_id = auth.uid() and (m.ends_at is null or m.ends_at > now())),
        'holders', case when public.cx_can(p_community, 'billing') then coalesce((select jsonb_agg(public.cx_person(m.user_id) || jsonb_build_object('source', m.source, 'ends_at', m.ends_at))
                  from public.community_plan_members m where m.plan_id = p.id), '[]') end)
      order by p.price_cents)
      from public.community_plans p where p.community_id = p_community
        and (p.status = 'approved' or public.cx_can(p_community, 'billing'))), '[]')) end $$;

-- ---------------------------------------------------------------- lock down
alter table public.community_missions enable row level security;
alter table public.community_mission_claims enable row level security;
alter table public.community_plans enable row level security;
alter table public.community_plan_members enable row level security;
revoke all on public.community_missions, public.community_mission_claims, public.community_plans, public.community_plan_members from anon, authenticated;

revoke execute on function public.cx_mission_progress(public.community_missions, uuid), public.cx_plan_sync(uuid, uuid), public.community_plans_expire()
  from public, anon, authenticated;
revoke execute on function
  public.mission_create(uuid, text, text, integer, timestamptz, text, text, timestamptz), public.mission_archive(uuid), public.mission_claim(uuid, text),
  public.mission_review(uuid, uuid, boolean), public.community_missions_list(uuid), public.community_insights(uuid, integer),
  public.community_plan_save(uuid, uuid, jsonb), public.community_plan_review(uuid, boolean, text), public.community_plans_review_queue(),
  public.community_plan_gift(uuid, uuid, integer), public.community_plan_revoke(uuid, uuid), public.community_plans_list(uuid)
  from public, anon;
grant execute on function
  public.mission_create(uuid, text, text, integer, timestamptz, text, text, timestamptz), public.mission_archive(uuid), public.mission_claim(uuid, text),
  public.mission_review(uuid, uuid, boolean), public.community_missions_list(uuid), public.community_insights(uuid, integer),
  public.community_plan_save(uuid, uuid, jsonb), public.community_plan_review(uuid, boolean, text), public.community_plans_review_queue(),
  public.community_plan_gift(uuid, uuid, integer), public.community_plan_revoke(uuid, uuid), public.community_plans_list(uuid)
  to authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'vybe-community-plans-expire';
    perform cron.schedule('vybe-community-plans-expire', '17 * * * *', 'select public.community_plans_expire()');
  end if;
end $$;
