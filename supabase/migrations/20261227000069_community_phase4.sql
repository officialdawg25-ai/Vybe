-- Migration 69: Communities Phase 4 — polls, challenges, projects, resources, showcase and a community calendar.
--
-- Everything belongs to one community and is visible only to its members (not guests). Nobody writes these tables
-- directly: every change goes through a function that checks the caller's community role, and creations, deletions,
-- winners and showcase changes are written to the community's activity log. Reads are functions too, so poll voters
-- stay anonymous (only counts and your own choice are returned). Challenge entries and showcase items are existing
-- community posts, so comments, reactions, reports and moderation are the ones VYBE already has. Additive only.

-- ---------------------------------------------------------------- helpers
create or replace function public.cx_member(p_community uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.community_role(p_community) not in ('guest'), false) $$;

create or replace function public.cx_can(p_community uuid, p_what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.cx_member(p_community) and coalesce((public.community_perms(p_community) ->> p_what)::boolean, false) $$;

create or replace function public.cx_person(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path)
    from public.profiles a where a.id = p_user $$;

-- ---------------------------------------------------------------- polls
create table if not exists public.community_polls (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  question text not null check (char_length(btrim(question)) between 3 and 200),
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 10),
  multi boolean not null default false,
  closes_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists community_polls_idx on public.community_polls (community_id, created_at desc);

create table if not exists public.community_poll_votes (
  poll_id uuid not null references public.community_polls(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  option_idx integer not null check (option_idx between 0 and 9),
  created_at timestamptz not null default now(),
  primary key (poll_id, user_id, option_idx)
);

create or replace function public.poll_create(p_community uuid, p_question text, p_options text[], p_multi boolean default false,
  p_closes_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare opts text[]; v_id uuid;
begin
  if not public.cx_can(p_community, 'post') then raise exception 'Only members who can post here can start a poll' using errcode = '42501'; end if;
  select array_agg(left(btrim(o), 80)) into opts from unnest(p_options) o where btrim(o) <> '';
  if coalesce(cardinality(opts), 0) not between 2 and 10 then raise exception 'A poll needs 2 to 10 options' using errcode = '22023'; end if;
  if (select count(distinct lower(o)) from unnest(opts) o) <> cardinality(opts) then raise exception 'Options must be different' using errcode = '22023'; end if;
  if p_closes_at is not null and (p_closes_at < now() + interval '5 minutes' or p_closes_at > now() + interval '90 days') then
    raise exception 'A poll closes between 5 minutes and 90 days from now' using errcode = '22023'; end if;
  insert into public.community_polls (community_id, created_by, question, options, multi, closes_at)
    values (p_community, auth.uid(), btrim(p_question), to_jsonb(opts), coalesce(p_multi, false), p_closes_at) returning community_polls.id into v_id;
  perform public.community_log(p_community, 'poll.created', jsonb_build_object('poll', v_id));
  return v_id;
end $$;

create or replace function public.poll_vote(p_poll uuid, p_options integer[]) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.community_polls;
begin
  select * into p from public.community_polls where id = p_poll;
  if not found or not public.cx_member(p.community_id) then raise exception 'Poll not found' using errcode = 'P0002'; end if;
  if p.closed_at is not null or (p.closes_at is not null and p.closes_at <= now()) then raise exception 'This poll has closed' using errcode = '22023'; end if;
  if exists (select 1 from unnest(coalesce(p_options, '{}')) o where o < 0 or o >= jsonb_array_length(p.options)) then raise exception 'Not an option' using errcode = '22023'; end if;
  if not p.multi and cardinality(coalesce(p_options, '{}')) > 1 then raise exception 'Choose one option' using errcode = '22023'; end if;
  delete from public.community_poll_votes where poll_id = p_poll and user_id = auth.uid();
  insert into public.community_poll_votes (poll_id, user_id, option_idx)
    select p_poll, auth.uid(), o from (select distinct unnest(coalesce(p_options, '{}')) o) x;
end $$;

create or replace function public.poll_close(p_poll uuid, p_delete boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.community_polls;
begin
  select * into p from public.community_polls where id = p_poll;
  if not found or not (p.created_by = auth.uid() or public.cx_can(p.community_id, 'moderate')) then raise exception 'Only the person who started it or a moderator can do that' using errcode = '42501'; end if;
  if p_delete then delete from public.community_polls where id = p_poll;
  else update public.community_polls set closed_at = coalesce(closed_at, now()) where id = p_poll; end if;
  perform public.community_log(p.community_id, case when p_delete then 'poll.deleted' else 'poll.closed' end, jsonb_build_object('poll', p_poll, 'question', p.question));
end $$;

create or replace function public.cx_poll_json(p public.community_polls) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'question', p.question, 'options', p.options, 'multi', p.multi, 'closes_at', p.closes_at,
    'closed', p.closed_at is not null or (p.closes_at is not null and p.closes_at <= now()), 'created_at', p.created_at,
    'by', public.cx_person(p.created_by), 'mine', p.created_by = auth.uid(),
    'counts', (select jsonb_agg(coalesce((select count(*) from public.community_poll_votes v where v.poll_id = p.id and v.option_idx = i), 0) order by i)
                 from generate_series(0, jsonb_array_length(p.options) - 1) i),
    'voters', (select count(distinct v.user_id) from public.community_poll_votes v where v.poll_id = p.id),
    'my_votes', coalesce((select jsonb_agg(v.option_idx order by v.option_idx) from public.community_poll_votes v where v.poll_id = p.id and v.user_id = auth.uid()), '[]')) $$;

create or replace function public.community_polls_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then coalesce((select jsonb_agg(public.cx_poll_json(p) order by p.created_at desc)
    from (select * from public.community_polls where community_id = p_community order by created_at desc limit 50) p), '[]') end $$;

-- ---------------------------------------------------------------- challenges (entries are community posts)
create table if not exists public.community_challenges (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 3 and 100),
  description text not null default '' check (char_length(description) <= 2000),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists community_challenges_idx on public.community_challenges (community_id, ends_at desc);

create table if not exists public.community_challenge_entries (
  challenge_id uuid not null references public.community_challenges(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  winner boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (challenge_id, post_id),
  unique (challenge_id, user_id)
);
create index if not exists community_challenge_entries_post_idx on public.community_challenge_entries (post_id);

create or replace function public.challenge_create(p_community uuid, p_title text, p_description text, p_starts_at timestamptz, p_ends_at timestamptz) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; s timestamptz := coalesce(p_starts_at, now());
begin
  if not (public.cx_can(p_community, 'host') or public.cx_can(p_community, 'moderate')) then raise exception 'Only hosts and moderators can set a challenge' using errcode = '42501'; end if;
  if p_ends_at is null or p_ends_at <= greatest(s, now()) or p_ends_at > s + interval '180 days' then raise exception 'A challenge ends after it starts, within 180 days' using errcode = '22023'; end if;
  insert into public.community_challenges (community_id, created_by, title, description, starts_at, ends_at)
    values (p_community, auth.uid(), btrim(p_title), coalesce(p_description, ''), s, p_ends_at) returning community_challenges.id into v_id;
  perform public.community_log(p_community, 'challenge.created', jsonb_build_object('challenge', v_id, 'title', btrim(p_title)));
  return v_id;
end $$;

create or replace function public.challenge_enter(p_challenge uuid, p_post uuid, p_enter boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare ch public.community_challenges; po public.posts;
begin
  select * into ch from public.community_challenges where id = p_challenge;
  if not found or not public.cx_member(ch.community_id) then raise exception 'Challenge not found' using errcode = 'P0002'; end if;
  if not p_enter then delete from public.community_challenge_entries where challenge_id = p_challenge and user_id = auth.uid() and not winner; return; end if;
  if now() < ch.starts_at or now() > ch.ends_at then raise exception 'This challenge isn''t open for entries' using errcode = '22023'; end if;
  select * into po from public.posts where id = p_post;
  if not found or po.author <> auth.uid() or po.community_id is distinct from ch.community_id then
    raise exception 'Enter with one of your own posts in this community' using errcode = '22023'; end if;
  insert into public.community_challenge_entries (challenge_id, post_id, user_id) values (p_challenge, p_post, auth.uid())
    on conflict (challenge_id, user_id) do update set post_id = excluded.post_id, created_at = now()
    where not public.community_challenge_entries.winner;
end $$;

create or replace function public.challenge_winner(p_challenge uuid, p_post uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare ch public.community_challenges;
begin
  select * into ch from public.community_challenges where id = p_challenge;
  if not found or not (ch.created_by = auth.uid() or public.cx_can(ch.community_id, 'manage')) then raise exception 'Only the challenge host or an admin can pick winners' using errcode = '42501'; end if;
  update public.community_challenge_entries set winner = p_on where challenge_id = p_challenge and post_id = p_post;
  if not found then raise exception 'Not an entry' using errcode = 'P0002'; end if;
  perform public.community_log(ch.community_id, case when p_on then 'challenge.winner' else 'challenge.winner_removed' end, jsonb_build_object('challenge', p_challenge, 'post', p_post));
end $$;

create or replace function public.challenge_delete(p_challenge uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare ch public.community_challenges;
begin
  select * into ch from public.community_challenges where id = p_challenge;
  if not found or not (ch.created_by = auth.uid() or public.cx_can(ch.community_id, 'moderate')) then raise exception 'Only the challenge host or a moderator can remove it' using errcode = '42501'; end if;
  delete from public.community_challenges where id = p_challenge;
  perform public.community_log(ch.community_id, 'challenge.deleted', jsonb_build_object('challenge', p_challenge, 'title', ch.title));
end $$;

create or replace function public.community_challenges_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then coalesce((select jsonb_agg(jsonb_build_object(
      'id', ch.id, 'title', ch.title, 'description', ch.description, 'starts_at', ch.starts_at, 'ends_at', ch.ends_at,
      'state', case when now() < ch.starts_at then 'soon' when now() <= ch.ends_at then 'open' else 'ended' end,
      'by', public.cx_person(ch.created_by), 'can_judge', ch.created_by = auth.uid() or public.cx_can(ch.community_id, 'manage'),
      'can_delete', ch.created_by = auth.uid() or public.cx_can(ch.community_id, 'moderate'),
      'entries', (select count(*) from public.community_challenge_entries e where e.challenge_id = ch.id),
      'my_entry', (select e.post_id from public.community_challenge_entries e where e.challenge_id = ch.id and e.user_id = auth.uid()),
      'list', coalesce((select jsonb_agg(jsonb_build_object('post_id', e.post_id, 'winner', e.winner, 'by', public.cx_person(e.user_id),
                 'body', left(po.body, 160)) order by e.winner desc, e.created_at)
               from public.community_challenge_entries e join public.posts po on po.id = e.post_id
               where e.challenge_id = ch.id and public.can_view_post(po)), '[]'))
      order by (now() <= ch.ends_at) desc, ch.ends_at)
    from (select * from public.community_challenges where community_id = p_community order by ends_at desc limit 30) ch), '[]') end $$;

-- ---------------------------------------------------------------- projects
create table if not exists public.community_projects (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 3 and 100),
  description text not null default '' check (char_length(description) <= 2000),
  status text not null default 'planning' check (status in ('planning', 'active', 'done')),
  due_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists community_projects_idx on public.community_projects (community_id, created_at desc);

create table if not exists public.community_project_members (
  project_id uuid not null references public.community_projects(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  lead boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table if not exists public.community_project_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.community_projects(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  assignee uuid references public.profiles(id) on delete set null,
  due_at timestamptz,
  done_at timestamptz,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists community_project_tasks_idx on public.community_project_tasks (project_id, created_at);

create or replace function public.cx_project_role(p_project uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when pm.lead then 'lead' else 'member' end from public.community_project_members pm
   join public.community_projects p on p.id = pm.project_id
   where pm.project_id = p_project and pm.user_id = auth.uid() and public.cx_member(p.community_id) $$;

create or replace function public.project_create(p_community uuid, p_title text, p_description text default '', p_due_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.cx_can(p_community, 'post') then raise exception 'Only members who can post here can start a project' using errcode = '42501'; end if;
  insert into public.community_projects (community_id, created_by, title, description, due_at)
    values (p_community, auth.uid(), btrim(p_title), coalesce(p_description, ''), p_due_at) returning community_projects.id into v_id;
  insert into public.community_project_members (project_id, user_id, lead) values (v_id, auth.uid(), true);
  perform public.community_log(p_community, 'project.created', jsonb_build_object('project', v_id, 'title', btrim(p_title)));
  return v_id;
end $$;

create or replace function public.project_join(p_project uuid, p_join boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.community_projects;
begin
  select * into p from public.community_projects where id = p_project;
  if not found or not public.cx_member(p.community_id) then raise exception 'Project not found' using errcode = 'P0002'; end if;
  if p_join then insert into public.community_project_members (project_id, user_id) values (p_project, auth.uid()) on conflict do nothing;
  else
    if public.cx_project_role(p_project) = 'lead' and (select count(*) from public.community_project_members where project_id = p_project and lead) = 1 then
      raise exception 'Make someone else a lead before you leave' using errcode = '22023'; end if;
    delete from public.community_project_members where project_id = p_project and user_id = auth.uid();
    update public.community_project_tasks set assignee = null where project_id = p_project and assignee = auth.uid() and done_at is null;
  end if;
end $$;

create or replace function public.project_update(p_project uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.community_projects;
begin
  select * into p from public.community_projects where id = p_project;
  if not found or not (public.cx_project_role(p_project) = 'lead' or public.cx_can(p.community_id, 'moderate')) then raise exception 'Only a project lead or a moderator can change it' using errcode = '42501'; end if;
  update public.community_projects set
    title = coalesce(nullif(btrim(p_patch ->> 'title'), ''), title),
    description = coalesce(p_patch ->> 'description', description),
    status = coalesce(p_patch ->> 'status', status),
    due_at = case when p_patch ? 'due_at' then (p_patch ->> 'due_at')::timestamptz else due_at end
   where id = p_project;
  if p_patch ? 'lead' then
    if not exists (select 1 from public.community_project_members where project_id = p_project and user_id = (p_patch ->> 'lead')::uuid) then
      raise exception 'Leads must be in the project' using errcode = '22023'; end if;
    update public.community_project_members set lead = true where project_id = p_project and user_id = (p_patch ->> 'lead')::uuid;
  end if;
  if p_patch ->> 'delete' = 'true' then
    delete from public.community_projects where id = p_project;
    perform public.community_log(p.community_id, 'project.deleted', jsonb_build_object('project', p_project, 'title', p.title));
  end if;
end $$;

create or replace function public.task_save(p_project uuid, p_id uuid default null, p_title text default null, p_assignee uuid default null,
  p_due_at timestamptz default null, p_done boolean default null, p_delete boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare t public.community_project_tasks; pr text := public.cx_project_role(p_project); cid uuid; v_id uuid;
begin
  select p.community_id into cid from public.community_projects p where p.id = p_project;
  if pr is null and not public.cx_can(cid, 'moderate') then raise exception 'Join the project first' using errcode = '42501'; end if;
  if p_assignee is not null and not exists (select 1 from public.community_project_members where project_id = p_project and user_id = p_assignee) then
    raise exception 'Tasks go to people in the project' using errcode = '22023'; end if;
  if p_id is null then
    insert into public.community_project_tasks (project_id, title, assignee, due_at, created_by)
      values (p_project, btrim(p_title), p_assignee, p_due_at, auth.uid()) returning community_project_tasks.id into v_id;
    return v_id;
  end if;
  select * into t from public.community_project_tasks x where x.id = p_id and x.project_id = p_project;
  if not found or cid is null then raise exception 'Task not found' using errcode = 'P0002'; end if;
  if p_delete then
    if not (t.created_by = auth.uid() or pr = 'lead' or public.cx_can(cid, 'moderate')) then raise exception 'Only whoever added it or a lead can remove a task' using errcode = '42501'; end if;
    delete from public.community_project_tasks where id = p_id; return p_id;
  end if;
  update public.community_project_tasks set
    title = coalesce(nullif(btrim(p_title), ''), title), assignee = coalesce(p_assignee, assignee), due_at = coalesce(p_due_at, due_at),
    done_at = case when p_done is null then done_at when p_done then coalesce(done_at, now()) else null end
   where id = p_id;
  return p_id;
end $$;

create or replace function public.community_projects_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'title', p.title, 'description', p.description, 'status', p.status, 'due_at', p.due_at, 'created_at', p.created_at,
      'my_role', public.cx_project_role(p.id), 'can_edit', public.cx_project_role(p.id) = 'lead' or public.cx_can(p.community_id, 'moderate'),
      'people', coalesce((select jsonb_agg(public.cx_person(m.user_id) || jsonb_build_object('lead', m.lead) order by m.lead desc, m.joined_at)
                 from public.community_project_members m where m.project_id = p.id), '[]'),
      'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'due_at', t.due_at, 'done', t.done_at is not null,
                 'assignee', case when t.assignee is not null then public.cx_person(t.assignee) end, 'mine', t.created_by = auth.uid()) order by t.done_at nulls first, t.created_at)
                 from public.community_project_tasks t where t.project_id = p.id), '[]'))
      order by (p.status = 'done'), p.created_at desc)
    from (select * from public.community_projects where community_id = p_community order by created_at desc limit 50) p), '[]') end $$;

-- ---------------------------------------------------------------- resources library
create table if not exists public.community_resources (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  added_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 120),
  description text not null default '' check (char_length(description) <= 500),
  url text check (url is null or (url ~ '^https://' and char_length(url) <= 1000)),
  category text not null default 'General' check (char_length(category) between 1 and 40),
  pinned_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists community_resources_idx on public.community_resources (community_id, pinned_at desc nulls last, created_at desc);

create or replace function public.resource_save(p_community uuid, p_title text, p_url text, p_category text default 'General', p_description text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not (public.community_rank(public.community_role(p_community)) >= public.community_rank('contributor')) then
    raise exception 'Contributors and above can add resources' using errcode = '42501'; end if;
  if p_url is null or p_url !~ '^https://[^\s/$.?#][^\s]*$' then raise exception 'Use a full https:// link' using errcode = '22023'; end if;
  insert into public.community_resources (community_id, added_by, title, url, category, description)
    values (p_community, auth.uid(), btrim(p_title), p_url, coalesce(nullif(btrim(p_category), ''), 'General'), coalesce(p_description, ''))
    returning community_resources.id into v_id;
  perform public.community_log(p_community, 'resource.added', jsonb_build_object('resource', v_id, 'title', btrim(p_title)));
  return v_id;
end $$;

create or replace function public.resource_change(p_resource uuid, p_pin boolean default null, p_delete boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.community_resources;
begin
  select * into r from public.community_resources where id = p_resource;
  if not found then raise exception 'Resource not found' using errcode = 'P0002'; end if;
  if p_delete then
    if not (r.added_by = auth.uid() or public.cx_can(r.community_id, 'moderate')) then raise exception 'Only whoever added it or a moderator can remove it' using errcode = '42501'; end if;
    delete from public.community_resources where id = p_resource;
    perform public.community_log(r.community_id, 'resource.removed', jsonb_build_object('title', r.title));
  elsif p_pin is not null then
    if not public.cx_can(r.community_id, 'moderate') then raise exception 'Moderators pin resources' using errcode = '42501'; end if;
    update public.community_resources set pinned_at = case when p_pin then now() end where id = p_resource;
  end if;
end $$;

create or replace function public.community_resources_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then jsonb_build_object(
    'can_add', public.community_rank(public.community_role(p_community)) >= public.community_rank('contributor'),
    'can_pin', public.cx_can(p_community, 'moderate'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'description', r.description, 'url', r.url,
        'category', r.category, 'pinned', r.pinned_at is not null, 'created_at', r.created_at, 'by', public.cx_person(r.added_by),
        'can_remove', r.added_by = auth.uid() or public.cx_can(r.community_id, 'moderate')) order by r.pinned_at desc nulls last, r.category, r.created_at desc)
      from (select * from public.community_resources where community_id = p_community order by pinned_at desc nulls last, created_at desc limit 200) r), '[]')) end $$;

-- ---------------------------------------------------------------- showcase (moderators feature members' posts)
create table if not exists public.community_showcase (
  community_id uuid not null references public.communities(id) on delete cascade,
  post_id uuid not null references public.posts(id) on delete cascade,
  featured_by uuid not null references public.profiles(id) on delete cascade,
  note text not null default '' check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (community_id, post_id)
);

create or replace function public.showcase_set(p_post uuid, p_on boolean, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare po public.posts;
begin
  select * into po from public.posts where id = p_post;
  if not found or po.community_id is null then raise exception 'Only community posts can be showcased' using errcode = '22023'; end if;
  if not public.cx_can(po.community_id, 'moderate') then raise exception 'Moderators choose the showcase' using errcode = '42501'; end if;
  if p_on then
    insert into public.community_showcase (community_id, post_id, featured_by, note) values (po.community_id, p_post, auth.uid(), left(coalesce(p_note, ''), 200))
      on conflict (community_id, post_id) do update set note = excluded.note;
  else delete from public.community_showcase where community_id = po.community_id and post_id = p_post; end if;
  perform public.community_log(po.community_id, case when p_on then 'showcase.added' else 'showcase.removed' end, jsonb_build_object('post', p_post));
end $$;

create or replace function public.community_showcase_list(p_community uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) then jsonb_build_object(
    'can_curate', public.cx_can(p_community, 'moderate'),
    'items', coalesce((select jsonb_agg(jsonb_build_object('post_id', s.post_id, 'note', s.note, 'created_at', s.created_at) order by s.created_at desc)
      from public.community_showcase s join public.posts po on po.id = s.post_id
      where s.community_id = p_community and public.can_view_post(po)), '[]')) end $$;

-- ---------------------------------------------------------------- calendar
create or replace function public.community_calendar(p_community uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.cx_member(p_community) and p_to > p_from and p_to - p_from <= interval '93 days' then coalesce((select jsonb_agg(q.x order by q.at) from (
      select jsonb_build_object('kind', 'event', 'id', e.id, 'title', e.title, 'at', e.starts_at, 'place', e.location) x, e.starts_at at
        from public.events e where e.community_id = p_community and e.status = 'active' and e.starts_at >= p_from and e.starts_at < p_to and public.can_view_event(e)
      union all
      select jsonb_build_object('kind', 'challenge_start', 'id', c.id, 'title', c.title, 'at', c.starts_at), c.starts_at
        from public.community_challenges c where c.community_id = p_community and c.starts_at >= p_from and c.starts_at < p_to and c.starts_at > c.created_at + interval '1 minute'
      union all
      select jsonb_build_object('kind', 'challenge_end', 'id', c.id, 'title', c.title, 'at', c.ends_at), c.ends_at
        from public.community_challenges c where c.community_id = p_community and c.ends_at >= p_from and c.ends_at < p_to
      union all
      select jsonb_build_object('kind', 'poll_closes', 'id', p.id, 'title', p.question, 'at', p.closes_at), p.closes_at
        from public.community_polls p where p.community_id = p_community and p.closed_at is null and p.closes_at >= p_from and p.closes_at < p_to
      union all
      select jsonb_build_object('kind', 'project_due', 'id', p.id, 'title', p.title, 'at', p.due_at), p.due_at
        from public.community_projects p where p.community_id = p_community and p.status <> 'done' and p.due_at >= p_from and p.due_at < p_to
      union all
      select jsonb_build_object('kind', 'task_due', 'id', t.id, 'title', t.title, 'at', t.due_at, 'project', pr.title), t.due_at
        from public.community_project_tasks t join public.community_projects pr on pr.id = t.project_id
        where pr.community_id = p_community and t.done_at is null and t.assignee = auth.uid() and t.due_at >= p_from and t.due_at < p_to
      limit 500) q), '[]') end $$;

-- ---------------------------------------------------------------- lock down
alter table public.community_polls enable row level security;
alter table public.community_poll_votes enable row level security;
alter table public.community_challenges enable row level security;
alter table public.community_challenge_entries enable row level security;
alter table public.community_projects enable row level security;
alter table public.community_project_members enable row level security;
alter table public.community_project_tasks enable row level security;
alter table public.community_resources enable row level security;
alter table public.community_showcase enable row level security;
revoke all on public.community_polls, public.community_poll_votes, public.community_challenges, public.community_challenge_entries,
  public.community_projects, public.community_project_members, public.community_project_tasks, public.community_resources,
  public.community_showcase from anon, authenticated;

revoke execute on function public.cx_member(uuid), public.cx_can(uuid, text), public.cx_person(uuid), public.cx_poll_json(public.community_polls),
  public.cx_project_role(uuid) from public, anon, authenticated;
revoke execute on function
  public.poll_create(uuid, text, text[], boolean, timestamptz), public.poll_vote(uuid, integer[]), public.poll_close(uuid, boolean), public.community_polls_list(uuid),
  public.challenge_create(uuid, text, text, timestamptz, timestamptz), public.challenge_enter(uuid, uuid, boolean), public.challenge_winner(uuid, uuid, boolean),
  public.challenge_delete(uuid), public.community_challenges_list(uuid),
  public.project_create(uuid, text, text, timestamptz), public.project_join(uuid, boolean), public.project_update(uuid, jsonb),
  public.task_save(uuid, uuid, text, uuid, timestamptz, boolean, boolean), public.community_projects_list(uuid),
  public.resource_save(uuid, text, text, text, text), public.resource_change(uuid, boolean, boolean), public.community_resources_list(uuid),
  public.showcase_set(uuid, boolean, text), public.community_showcase_list(uuid), public.community_calendar(uuid, timestamptz, timestamptz)
  from public, anon;
grant execute on function
  public.poll_create(uuid, text, text[], boolean, timestamptz), public.poll_vote(uuid, integer[]), public.poll_close(uuid, boolean), public.community_polls_list(uuid),
  public.challenge_create(uuid, text, text, timestamptz, timestamptz), public.challenge_enter(uuid, uuid, boolean), public.challenge_winner(uuid, uuid, boolean),
  public.challenge_delete(uuid), public.community_challenges_list(uuid),
  public.project_create(uuid, text, text, timestamptz), public.project_join(uuid, boolean), public.project_update(uuid, jsonb),
  public.task_save(uuid, uuid, text, uuid, timestamptz, boolean, boolean), public.community_projects_list(uuid),
  public.resource_save(uuid, text, text, text, text), public.resource_change(uuid, boolean, boolean), public.community_resources_list(uuid),
  public.showcase_set(uuid, boolean, text), public.community_showcase_list(uuid), public.community_calendar(uuid, timestamptz, timestamptz)
  to authenticated;
