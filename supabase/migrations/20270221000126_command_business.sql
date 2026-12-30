-- Command centre, part 4: support cases, workforce register, campaigns, operating lists, search, saved views and reports.

-- ------------------------------------------------------------------ support
create sequence if not exists public.support_ref_seq;
create table if not exists public.support_cases (
  id uuid primary key default gen_random_uuid(), ref text not null unique default ('CS-' || lpad(nextval('public.support_ref_seq')::text, 5, '0')),
  user_id uuid references public.profiles(id) on delete set null, subject text not null check (char_length(subject) between 1 and 200),
  category text not null default 'other' check (category in ('account', 'payment', 'ticket', 'event', 'booking', 'shop', 'content', 'technical', 'other')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')), status text not null default 'open' check (status in ('open', 'waiting', 'resolved')),
  assignee uuid references auth.users(id) on delete set null, source text not null default 'app' check (source in ('app', 'staff')), report_id uuid unique references public.app_problem_reports(id) on delete set null, order_id uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), first_reply_at timestamptz, resolved_at timestamptz, resolution text);
create index if not exists support_cases_open on public.support_cases (created_at) where status <> 'resolved';
create index if not exists support_cases_user on public.support_cases (user_id, created_at desc);
create index if not exists support_cases_created on public.support_cases (created_at desc);
create index if not exists support_cases_assignee on public.support_cases (assignee) where status <> 'resolved';
create table if not exists public.support_messages (id bigint generated always as identity primary key, case_id uuid not null references public.support_cases(id) on delete cascade, author uuid, from_staff boolean not null, internal boolean not null default false,
  body text not null check (char_length(body) between 1 and 4000), at timestamptz not null default now());
create index if not exists support_messages_idx on public.support_messages (case_id, at);

create or replace function public.trg_report_to_case() returns trigger language plpgsql security definer set search_path = '' as $$
declare c uuid;
begin
  insert into public.support_cases (user_id, subject, category, report_id, created_at) values (new.author, left(split_part(btrim(new.body), E'\n', 1), 120), case new.kind when 'problem' then 'technical' else 'other' end, new.id, new.created_at)
    on conflict (report_id) do nothing returning id into c;
  if c is not null then insert into public.support_messages (case_id, author, from_staff, body, at) values (c, new.author, false, left(new.body, 4000), new.created_at); end if;
  return null;
end $$;
drop trigger if exists report_to_case on public.app_problem_reports;
create trigger report_to_case after insert on public.app_problem_reports for each row execute function public.trg_report_to_case();
-- Reports nobody has handled yet become open cases.
with n as (insert into public.support_cases (user_id, subject, category, report_id, created_at) select author, left(split_part(btrim(body), E'\n', 1), 120), case kind when 'problem' then 'technical' else 'other' end, id, created_at from public.app_problem_reports
    where handled_at is null and char_length(btrim(body)) > 0 order by created_at on conflict (report_id) do nothing returning id, report_id)
insert into public.support_messages (case_id, author, from_staff, body, at) select n.id, r.author, false, left(r.body, 4000), r.created_at from n join public.app_problem_reports r on r.id = n.report_id;

create or replace function public.my_support_cases() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'ref', c.ref, 'subject', c.subject, 'status', c.status, 'created_at', c.created_at, 'updated_at', c.updated_at,
     'messages', (select jsonb_agg(jsonb_build_object('id', m.id, 'staff', m.from_staff, 'body', m.body, 'at', m.at) order by m.at) from public.support_messages m where m.case_id = c.id and not m.internal)) order by c.updated_at desc), '[]')
    from (select * from public.support_cases where user_id = auth.uid() order by updated_at desc limit 50) c
$$;
create or replace function public.my_support_reply(p_case uuid, p_body text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.support_cases where id = p_case and user_id = auth.uid()) then raise exception 'No such request' using errcode = 'P0002'; end if;
  if char_length(btrim(coalesce(p_body, ''))) < 1 then raise exception 'Write a message' using errcode = '22023'; end if;
  if (select count(*) from public.support_messages where author = auth.uid() and at > now() - interval '10 minutes') >= 10 then raise exception 'rate limit exceeded'; end if;
  insert into public.support_messages (case_id, author, from_staff, body) values (p_case, auth.uid(), false, left(btrim(p_body), 4000));
  update public.support_cases set status = 'open', updated_at = now(), resolved_at = null, resolution = null where id = p_case;
end $$;
create or replace function public.admin_case(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('support.view');
  return (select to_jsonb(c) || jsonb_build_object('username', p.username, 'name', p.display_name, 'assignee_name', a.username, 'diagnostics', (select diagnostics from public.app_problem_reports r where r.id = c.report_id),
     'overdue', c.status = 'open' and c.first_reply_at is null and c.created_at < now() - make_interval(hours => public.setting_int('support.reply_target_hours', 24)),
     'messages', (select jsonb_agg(jsonb_build_object('id', m.id, 'staff', m.from_staff, 'internal', m.internal, 'body', m.body, 'at', m.at, 'by', q.username) order by m.at) from public.support_messages m left join public.profiles q on q.id = m.author where m.case_id = c.id),
     'other_cases', (select count(*) from public.support_cases o where o.user_id = c.user_id and o.id <> c.id),
     'agents', (select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'username', y.username)), '[]') from (select user_id from public.staff union select user_id from public.admin_role_grants where revoked_at is null) x join public.profiles y on y.id = x.user_id where public.admin_user_can(x.user_id, 'support.manage')))
    from public.support_cases c left join public.profiles p on p.id = c.user_id left join public.profiles a on a.id = c.assignee where c.id = p_id);
end $$;
create or replace function public.admin_case_open(p_username text, p_subject text, p_category text, p_body text) returns uuid language plpgsql security definer set search_path = '' as $$
declare u uuid; c uuid;
begin
  perform public.admin_require('support.manage');
  if nullif(btrim(p_username), '') is not null then select id into u from public.profiles where username = lower(ltrim(btrim(p_username), '@')); if u is null then raise exception 'No account has that username' using errcode = 'P0002'; end if; end if;
  insert into public.support_cases (user_id, subject, category, source, assignee) values (u, btrim(p_subject), p_category, 'staff', auth.uid()) returning id into c;
  insert into public.support_messages (case_id, author, from_staff, internal, body) values (c, auth.uid(), true, true, btrim(p_body));
  perform public.admin_audit('case.open', 'support_case', c, '{}', null, null, null, 'support.manage');
  return c;
end $$;
create or replace function public.admin_case_act(p_id uuid, p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare c public.support_cases; b text := btrim(coalesce(p ->> 'body', '')); internal_ boolean := coalesce((p ->> 'internal')::boolean, false); st text := p ->> 'status'; a uuid; m bigint;
begin
  perform public.admin_require('support.manage');
  select * into c from public.support_cases where id = p_id for update;
  if not found then raise exception 'No such case' using errcode = 'P0002'; end if;
  if b <> '' then
    insert into public.support_messages (case_id, author, from_staff, internal, body) values (p_id, auth.uid(), true, internal_, left(b, 4000)) returning id into m;
    if not internal_ then
      update public.support_cases set first_reply_at = coalesce(first_reply_at, now()), status = case when status = 'open' then 'waiting' else status end where id = p_id;
      if c.user_id is not null then insert into public.notifications (user_id, type, entity_type, entity_id, dedupe_key) values (c.user_id, 'support_reply', 'support', p_id, 'support:' || m) on conflict (user_id, dedupe_key) do nothing; end if;
    end if;
  end if;
  if p ? 'assignee' then
    a := nullif(p ->> 'assignee', '')::uuid;
    if a is not null and not public.admin_user_can(a, 'support.manage') then raise exception 'That person can''t handle support cases' using errcode = '22023'; end if;
    update public.support_cases set assignee = a where id = p_id;
  end if;
  if p ? 'priority' then update public.support_cases set priority = p ->> 'priority' where id = p_id; end if;
  if p ? 'category' then update public.support_cases set category = p ->> 'category' where id = p_id; end if;
  if st = 'resolved' then
    if char_length(btrim(coalesce(p ->> 'resolution', ''))) < 3 then raise exception 'Say how it was resolved' using errcode = '22023'; end if;
    update public.support_cases set status = 'resolved', resolved_at = now(), resolution = left(btrim(p ->> 'resolution'), 1000) where id = p_id;
    update public.app_problem_reports set handled_at = now(), handled_by = auth.uid() where id = c.report_id and handled_at is null;
  elsif st in ('open', 'waiting') then update public.support_cases set status = st, resolved_at = null, resolution = null where id = p_id;
  elsif st is not null then raise exception 'Unknown status' using errcode = '22023'; end if;
  update public.support_cases set updated_at = now() where id = p_id;
  perform public.admin_audit('case.update', 'support_case', p_id, (p - 'body') || jsonb_build_object('replied', b <> '' and not internal_), jsonb_build_object('status', c.status, 'priority', c.priority, 'assignee', c.assignee), null, null, 'support.manage');
end $$;

-- ------------------------------------------------------------------ workforce: people who work on VYBE, kept apart from member accounts
create table if not exists public.workforce_people (
  id uuid primary key default gen_random_uuid(), full_name text not null check (char_length(full_name) between 2 and 120), kind text not null check (kind in ('employee', 'contractor', 'volunteer')),
  department text not null default '', team text not null default '', job_title text not null default '', responsibilities text not null default '' check (char_length(responsibilities) <= 2000), work_email text, manager_id uuid references public.workforce_people(id) on delete set null,
  account_id uuid unique references auth.users(id) on delete set null, start_date date, end_date date, active boolean not null default true, created_by uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), check (end_date is null or start_date is null or end_date >= start_date));
create index if not exists workforce_manager on public.workforce_people (manager_id);
create table if not exists public.workforce_items (id uuid primary key default gen_random_uuid(), person_id uuid not null references public.workforce_people(id) on delete cascade, kind text not null check (kind in ('assignment', 'note')), body text not null check (char_length(body) between 1 and 2000),
  due date, done_at timestamptz, author uuid, at timestamptz not null default now());
create index if not exists workforce_items_person on public.workforce_items (person_id, at desc);
create or replace function public.admin_workforce() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('workforce.view');
  return coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object('manager', m.full_name, 'username', p.username, 'roles', case when w.account_id is not null then (select coalesce(jsonb_agg(r.name), '[]') from public.admin_roles r where r.key in (select public.admin_roles_of(w.account_id))) end,
     'reviews', (select coalesce(jsonb_agg(jsonb_build_object('at', v.created_at, 'outcome', v.outcome, 'note', v.note) order by v.created_at desc), '[]') from public.admin_access_reviews v where v.user_id = w.account_id),
     'items', (select coalesce(jsonb_agg(to_jsonb(i) || jsonb_build_object('by', q.username) order by i.at desc), '[]') from public.workforce_items i left join public.profiles q on q.id = i.author where i.person_id = w.id)) order by w.active desc, w.full_name)
    from public.workforce_people w left join public.workforce_people m on m.id = w.manager_id left join public.profiles p on p.id = w.account_id), '[]');
end $$;
create or replace function public.admin_workforce_save(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare i uuid := coalesce(p_id, gen_random_uuid()); acc uuid; was public.workforce_people;
begin
  perform public.admin_require('workforce.manage');
  if nullif(btrim(p ->> 'username'), '') is not null then select id into acc from public.profiles where username = lower(ltrim(btrim(p ->> 'username'), '@')); if acc is null then raise exception 'No account has that username' using errcode = 'P0002'; end if; end if;
  if nullif(p ->> 'manager_id', '')::uuid = i then raise exception 'Someone can''t manage themselves' using errcode = '22023'; end if;
  select * into was from public.workforce_people where id = i;
  insert into public.workforce_people (id, full_name, kind, department, team, job_title, responsibilities, work_email, manager_id, account_id, start_date, end_date, active, created_by)
  values (i, btrim(p ->> 'full_name'), p ->> 'kind', coalesce(p ->> 'department', ''), coalesce(p ->> 'team', ''), coalesce(p ->> 'job_title', ''), coalesce(p ->> 'responsibilities', ''), nullif(btrim(p ->> 'work_email'), ''), nullif(p ->> 'manager_id', '')::uuid, acc, nullif(p ->> 'start_date', '')::date, nullif(p ->> 'end_date', '')::date, coalesce((p ->> 'active')::boolean, true), auth.uid())
  on conflict (id) do update set full_name = excluded.full_name, kind = excluded.kind, department = excluded.department, team = excluded.team, job_title = excluded.job_title, responsibilities = excluded.responsibilities, work_email = excluded.work_email, manager_id = excluded.manager_id,
    account_id = excluded.account_id, start_date = excluded.start_date, end_date = excluded.end_date, active = excluded.active, updated_at = now();
  perform public.admin_audit(case when was.id is null then 'workforce.add' else 'workforce.update' end, 'workforce', i, '{}', to_jsonb(was), p, null, 'workforce.manage');
  return i;
exception when unique_violation then raise exception 'That account already belongs to someone else in the register' using errcode = '22023';
end $$;
create or replace function public.admin_workforce_item(p_person uuid, p_kind text, p_body text, p_due date, p_done uuid default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('workforce.manage');
  if p_done is not null then update public.workforce_items set done_at = case when done_at is null then now() end where id = p_done and kind = 'assignment';
  else insert into public.workforce_items (person_id, kind, body, due, author) values (p_person, p_kind, btrim(p_body), p_due, auth.uid()); end if;
  perform public.admin_audit('workforce.item', 'workforce', p_person, jsonb_build_object('kind', p_kind, 'done', p_done), null, null, null, 'workforce.manage');
end $$;

-- ------------------------------------------------------------------ messages to members
create table if not exists public.message_templates (key text primary key check (key ~ '^[a-z0-9_]{3,40}$'), name text not null check (char_length(name) between 2 and 100), title text not null check (char_length(title) between 2 and 80), body text not null check (char_length(body) between 2 and 1000), link text, updated_by uuid, updated_at timestamptz not null default now());
create table if not exists public.message_campaigns (
  id uuid primary key default gen_random_uuid(), name text not null check (char_length(name) between 2 and 100), kind text not null check (kind in ('service', 'news')), title text not null check (char_length(title) between 2 and 80), body text not null check (char_length(body) between 2 and 1000),
  link text check (link is null or link ~ '^/(app|org)(/|$|\?)'), channels text[] not null check (channels <@ array['in_app', 'push', 'email'] and 'in_app' = any (channels)), audience jsonb not null default '{"kind":"all"}',
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled')), send_at timestamptz, last_user uuid, queued integer not null default 0, created_by uuid, created_at timestamptz not null default now(), started_at timestamptz, finished_at timestamptz);
create index if not exists message_campaigns_due on public.message_campaigns (send_at) where status in ('scheduled', 'sending');
create index if not exists notifications_campaign on public.notifications (entity_id) where type = 'announcement';
alter table public.message_templates enable row level security; alter table public.message_campaigns enable row level security;

create or replace function public.campaign_reaches(a jsonb, p_kind text, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select public.restriction_now(p_user) is distinct from 'suspend'
     and (p_kind = 'service' or coalesce((select (notif_prefs ->> 'announcement')::boolean from public.profiles where id = p_user), true))
     and case a ->> 'kind' when 'all' then true when 'verified' then exists (select 1 from public.profiles where id = p_user and verified_until > now())
       when 'creators' then exists (select 1 from public.creator_profiles where user_id = p_user) when 'organisers' then exists (select 1 from public.organization_members where user_id = p_user and status = 'active')
       when 'country' then exists (select 1 from public.profiles where id = p_user and lower(country) = lower(a ->> 'country'))
       when 'active' then exists (select 1 from public.member_activity_days where user_id = p_user and day > public.sa_day() - 30) when 'quiet' then not exists (select 1 from public.member_activity_days where user_id = p_user and day > public.sa_day() - 30)
       when 'staff' then exists (select 1 from public.admin_roles_of(p_user)) else false end
$$;
create or replace function public.admin_campaign_save(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare i uuid;
begin
  perform public.admin_require('comms.manage');
  if p_id is null then
    insert into public.message_campaigns (name, kind, title, body, link, channels, audience, created_by) values (btrim(p ->> 'name'), p ->> 'kind', btrim(p ->> 'title'), btrim(p ->> 'body'), nullif(btrim(p ->> 'link'), ''), array(select jsonb_array_elements_text(p -> 'channels')), p -> 'audience', auth.uid()) returning id into i;
  else
    update public.message_campaigns set name = btrim(p ->> 'name'), kind = p ->> 'kind', title = btrim(p ->> 'title'), body = btrim(p ->> 'body'), link = nullif(btrim(p ->> 'link'), ''), channels = array(select jsonb_array_elements_text(p -> 'channels')), audience = p -> 'audience' where id = p_id and status = 'draft' returning id into i;
    if i is null then raise exception 'Only a draft can be changed' using errcode = '22023'; end if;
  end if;
  perform public.admin_audit('campaign.save', 'campaign', i, p, null, null, null, 'comms.manage');
  return i;
end $$;
create or replace function public.admin_campaign_audience(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.message_campaigns;
begin
  perform public.admin_require('comms.view');
  select * into c from public.message_campaigns where id = p_id;
  return (select jsonb_build_object('people', count(*), 'with_push', count(*) filter (where 'push' = any (c.channels) and exists (select 1 from public.push_devices d where d.user_id = p.id and public.push_device_live(d))),
    'with_email', count(*) filter (where 'email' = any (c.channels) and (p.notif_prefs ->> 'news_email')::boolean), 'opted_out', (select count(*) from public.profiles where c.kind = 'news' and (notif_prefs ->> 'announcement')::boolean = false)) from public.profiles p where public.campaign_reaches(c.audience, c.kind, p.id));
end $$;
create or replace function public.admin_campaign_test(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('comms.manage');
  insert into public.notifications (user_id, type, entity_type, entity_id, dedupe_key) select auth.uid(), 'announcement', 'campaign', id, 'campaign-test:' || id || ':' || extract(epoch from clock_timestamp())::bigint from public.message_campaigns where id = p_id;
end $$;
insert into public.admin_actions values ('campaign.send', 'comms.manage', 'Send a message to members') on conflict (action) do update set permission = excluded.permission, name = excluded.name;
create or replace function public.act_campaign_send(p jsonb, p_reason text, p_actor uuid, p_approval uuid) returns text language plpgsql security definer set search_path = '' as $$
declare c public.message_campaigns; n integer; t timestamptz := coalesce(nullif(p ->> 'send_at', '')::timestamptz, now());
begin
  select * into c from public.message_campaigns where id = (p ->> 'campaign_id')::uuid for update;
  if not found or c.status <> 'draft' then raise exception 'Only a draft can be sent' using errcode = '22023'; end if;
  -- An approval covers exactly what was asked for: changing the draft afterwards voids it.
  if p ? 'digest' and p ->> 'digest' is distinct from md5(c.title || c.body || coalesce(c.link, '') || c.kind || c.audience::text || c.channels::text) then raise exception 'The message changed after approval was asked for. Ask again.' using errcode = '22023'; end if;
  select count(*) into n from public.profiles pr where public.campaign_reaches(c.audience, c.kind, pr.id);
  if n = 0 then raise exception 'Nobody matches this audience' using errcode = '22023'; end if;
  if n > public.setting_int('comms.max_recipients', 50000) then raise exception 'This reaches % people, more than the limit of %', n, public.setting_int('comms.max_recipients', 50000) using errcode = '22023'; end if;
  update public.message_campaigns set status = 'scheduled', send_at = t where id = c.id;
  perform public.admin_audit('campaign.send', 'campaign', c.id, jsonb_build_object('people', n, 'send_at', t), null, null, p_reason, 'comms.manage', p_approval, p_actor);
  return 'It will reach about ' || n || ' people';
end $$;
create or replace function public.admin_campaign_send(p_id uuid, p_send_at timestamptz, p_reason text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.message_campaigns;
begin
  select * into c from public.message_campaigns where id = p_id;
  if not found or c.status <> 'draft' then raise exception 'Only a draft can be sent' using errcode = '22023'; end if;
  return public.admin_do('campaign.send', jsonb_build_object('campaign_id', p_id, 'send_at', p_send_at, 'label', c.name, 'digest', md5(c.title || c.body || coalesce(c.link, '') || c.kind || c.audience::text || c.channels::text)), p_reason);
end $$;
create or replace function public.admin_campaign_cancel(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('comms.manage');
  update public.message_campaigns set status = 'cancelled', finished_at = now() where id = p_id and status in ('draft', 'scheduled', 'sending');
  if not found then raise exception 'It was already sent or cancelled' using errcode = '22023'; end if;
  perform public.admin_audit('campaign.cancel', 'campaign', p_id, '{}', null, null, null, 'comms.manage');
end $$;
/** 2,000 people a minute, in order of id, so a restart carries on where it stopped and nobody gets it twice. */
create or replace function public.campaigns_tick() returns integer language plpgsql security definer set search_path = '' as $$
declare c public.message_campaigns; n integer; k integer; last_ uuid; total integer := 0;
begin
  for c in select * from public.message_campaigns where (status = 'scheduled' and send_at <= now()) or status = 'sending' order by send_at limit 3 for update skip locked loop
    select count(*), (array_agg(id order by id desc))[1] into n, last_ from (select id from public.profiles where c.last_user is null or id > c.last_user order by id limit 2000) x;
    insert into public.notifications (user_id, type, entity_type, entity_id, dedupe_key) select p.id, 'announcement', 'campaign', c.id, 'campaign:' || c.id
      from (select id from public.profiles where c.last_user is null or id > c.last_user order by id limit 2000) p where public.campaign_reaches(c.audience, c.kind, p.id) on conflict (user_id, dedupe_key) do nothing;
    get diagnostics k = row_count; total := total + k;
    update public.message_campaigns set status = case when n < 2000 then 'sent' else 'sending' end, started_at = coalesce(started_at, now()), finished_at = case when n < 2000 then now() end, last_user = coalesce(last_, last_user), queued = queued + k where id = c.id;
  end loop;
  return total;
end $$;
create or replace function public.admin_comms() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('comms.view');
  return jsonb_build_object('templates', coalesce((select jsonb_agg(to_jsonb(t) order by t.name) from public.message_templates t), '[]'),
    'campaigns', coalesce((select jsonb_agg(to_jsonb(c) - 'last_user' || jsonb_build_object('by', p.username, 'read', s.read, 'push', s.push, 'email', s.email)) from (select * from public.message_campaigns order by created_at desc limit 50) c left join public.profiles p on p.id = c.created_by
        left join lateral (select (select count(*) from public.notifications n where n.type = 'announcement' and n.entity_id = c.id and n.read_at is not null) as read,
          (select jsonb_object_agg(status, k) from (select o.status, count(*) k from public.push_outbox o join public.notifications n on n.id = o.notification_id where n.type = 'announcement' and n.entity_id = c.id group by 1) x) as push,
          (select jsonb_object_agg(status, k) from (select o.status, count(*) k from public.email_outbox o join public.notifications n on n.id = o.notification_id where n.type = 'announcement' and n.entity_id = c.id group by 1) x) as email) s on c.status in ('sending', 'sent')), '[]'),
    'delivery', (select jsonb_agg(to_jsonb(x) order by x.channel, x.status) from (select 'push' channel, status, count(*) n, count(*) filter (where created_at > now() - interval '1 day') as last_day from public.push_outbox where created_at > now() - interval '30 days' group by 2
        union all select 'email', status, count(*), count(*) filter (where created_at > now() - interval '1 day') from public.email_outbox where created_at > now() - interval '30 days' group by 2) x),
    'failures', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from (select 'push' channel, type, last_error error, created_at at from public.push_outbox where status = 'failed' order by created_at desc limit 20) a union all select * from (select 'email', type, last_error, created_at from public.email_outbox where status in ('failed', 'bounced') order by created_at desc limit 20) b) x), '[]'),
    'phones', (select count(*) from public.push_devices d where public.push_device_live(d)), 'suppressed', (select count(*) from public.email_suppressions));
end $$;
create or replace function public.admin_template_save(p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare was public.message_templates;
begin
  perform public.admin_require('comms.manage');
  select * into was from public.message_templates where key = p ->> 'key';
  insert into public.message_templates (key, name, title, body, link, updated_by) values (p ->> 'key', btrim(p ->> 'name'), btrim(p ->> 'title'), btrim(p ->> 'body'), nullif(btrim(p ->> 'link'), ''), auth.uid())
    on conflict (key) do update set name = excluded.name, title = excluded.title, body = excluded.body, link = excluded.link, updated_by = excluded.updated_by, updated_at = now();
  perform public.admin_audit('template.save', 'template', null, jsonb_build_object('key', p ->> 'key'), to_jsonb(was), p, null, 'comms.manage');
end $$;
/** What an announcement in my notifications says. {{name}} becomes my name. */
create or replace function public.my_announcements() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', c.id, 'title', replace(c.title, '{{name}}', coalesce(nullif(p.display_name, ''), p.username)), 'body', replace(c.body, '{{name}}', coalesce(nullif(p.display_name, ''), p.username)), 'link', c.link)), '[]')
    from (select entity_id from public.notifications where user_id = auth.uid() and type = 'announcement' order by created_at desc limit 50) n join public.message_campaigns c on c.id = n.entity_id join public.profiles p on p.id = auth.uid()
$$;
-- Push and email for announcements only where the campaign asks for it; email also needs the person's own yes (POPIA).
create or replace function public.announcement_channel(p_campaign uuid, p_channel text) returns boolean language sql stable security definer set search_path = '' as $$ select coalesce((select p_channel = any (channels) from public.message_campaigns where id = p_campaign), false) $$;
do $$ declare d text; begin
  d := pg_get_functiondef('public.trg_push_outbox()'::regprocedure);
  if d not like '%announcement_channel%' then
    if position('if exists (select 1 from public.push_devices' in d) = 0 then raise exception 'trg_push_outbox has changed; update migration 126'; end if;
    execute replace(d, 'if exists (select 1 from public.push_devices', 'if (new.type <> ''announcement'' or public.announcement_channel(new.entity_id, ''push'')) and exists (select 1 from public.push_devices');
  end if;
  d := pg_get_functiondef('public.trg_email_outbox()'::regprocedure);
  if d not like '%announcement_channel%' then
    if position('if new.type in (''ticket_order''' in d) = 0 then raise exception 'trg_email_outbox has changed; update migration 126'; end if;
    execute replace(d, 'if new.type in (''ticket_order''', 'if (new.type = ''announcement'' and public.announcement_channel(new.entity_id, ''email'') and (select (notif_prefs ->> ''news_email'')::boolean from public.profiles where id = new.user_id)) or new.type in (''ticket_order''');
  end if;
  d := pg_get_functiondef('public.email_worker_claim(text,integer)'::regprocedure);
  if d not like '%message_campaigns%' then
    if position('''review_status'', ev.sales_review)' in d) = 0 then raise exception 'email_worker_claim has changed; update migration 126'; end if;
    execute replace(d, '''review_status'', ev.sales_review)', '''review_status'', ev.sales_review, ''news'', case when c.type = ''announcement'' then (select jsonb_build_object(''title'', mc.title, ''body'', mc.body, ''link'', mc.link, ''kind'', mc.kind) from public.message_campaigns mc where mc.id = c.entity_id) end)');
  end if;
end $$;

-- ------------------------------------------------------------------ keys and passwords: when each was last changed. Names and dates only, never a value.
create table if not exists public.credential_register (name text primary key check (name ~ '^[A-Z][A-Z0-9_]{2,60}$'), provider text references public.providers(key) on delete set null, rotated_on date, rotate_days integer not null default 180 check (rotate_days between 7 and 1095),
  note text not null default '' check (char_length(note) <= 300), updated_by uuid, updated_at timestamptz not null default now());
insert into public.credential_register (name, provider) select distinct on (s) s, p.key from public.providers p, unnest(p.secrets) s where s !~ '(URL|HOST|ACCOUNT_ID|SITE_CODE|MERCHANT_ID)$' order by s, p.sort on conflict (name) do nothing;
create or replace function public.admin_credentials() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('security.view');
  return (select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'provider', p.name, 'rotated_on', c.rotated_on, 'rotate_days', c.rotate_days, 'due_on', c.rotated_on + c.rotate_days, 'state', case when c.rotated_on is null then 'unknown' when c.rotated_on + c.rotate_days < public.sa_day() then 'overdue' when c.rotated_on + c.rotate_days < public.sa_day() + 14 then 'soon' else 'ok' end,
     'note', c.note, 'by', q.username) order by c.rotated_on + c.rotate_days nulls first, c.name), '[]') from public.credential_register c left join public.providers p on p.key = c.provider left join public.profiles q on q.id = c.updated_by);
end $$;
create or replace function public.admin_credential_set(p_name text, p_rotated_on date, p_days integer, p_note text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('security.manage');
  if p_rotated_on > public.sa_day() then raise exception 'That date is in the future' using errcode = '22023'; end if;
  update public.credential_register set rotated_on = p_rotated_on, rotate_days = coalesce(p_days, rotate_days), note = coalesce(left(p_note, 300), note), updated_by = auth.uid(), updated_at = now() where name = p_name;
  if not found then raise exception 'Unknown key name' using errcode = '22023'; end if;
  perform public.admin_audit('credential.rotated', 'credential', null, jsonb_build_object('name', p_name, 'on', p_rotated_on, 'every_days', p_days), null, null, p_note, 'security.manage');
end $$;

-- ------------------------------------------------------------------ operating lists: one reader for every record table
/** Each kind has its permission. Rows come newest first; p_before is the last row's time. */
create or replace function public.admin_list(p_kind text, p_q text default '', p_filter text default 'all', p_before timestamptz default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare q text; perm text; lim integer := least(greatest(p_limit, 1), 200); out jsonb; like_ text := '%' || replace(replace(replace(btrim(coalesce(p_q, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'; f text := coalesce(nullif(p_filter, ''), 'all');
begin
  perm := case when p_kind in ('events', 'complaints', 'scans', 'scanners') then 'events.view' when p_kind in ('orders', 'refunds', 'payouts') then 'finance.view'
    when p_kind in ('organisations', 'artists', 'listings', 'shop_orders', 'bookings', 'artist_bookings', 'opportunities', 'live', 'claims') then 'partners.view' when p_kind in ('communities', 'reports', 'cases', 'appeals', 'decisions') then 'content.view' when p_kind = 'support' then 'support.view' end;
  if perm is null then raise exception 'Unknown list' using errcode = '22023'; end if;
  perform public.admin_require(perm);
  q := case p_kind
    when 'events' then $q$ select e.id, e.created_at at, e.title, p.username host, o.name organisation, e.city, e.starts_at, e.status, e.sales_review,
        case when e.status = 'active' and e.starts_at <= now() and coalesce(e.ends_at, e.starts_at + interval '6 hours') > now() then 'on now' when e.status = 'active' and e.starts_at > now() then 'upcoming' when e.status = 'active' then 'ended' else e.status end state,
        (select count(*) from public.tickets t where t.event_id = e.id and t.status in ('valid', 'used')) tickets, (select coalesce(sum(quantity_total), 0) from public.ticket_types tt where tt.event_id = e.id) capacity
      from public.events e left join public.profiles p on p.id = e.host left join public.organizations o on o.id = e.organization_id
      where ($1 = '%%' or e.title ilike $1 or e.id::text = btrim($1, '%')) and ($4 is null or e.created_at < $4) and case $2 when 'all' then true when 'on now' then e.status = 'active' and e.starts_at <= now() and coalesce(e.ends_at, e.starts_at + interval '6 hours') > now() when 'upcoming' then e.status = 'active' and e.starts_at > now()
        when 'ended' then e.status = 'completed' or (e.status = 'active' and coalesce(e.ends_at, e.starts_at + interval '6 hours') <= now()) when 'review' then e.sales_review in ('submitted', 'under_review') else e.status = $2 end order by e.created_at desc limit $3 $q$
    when 'complaints' then $q$ select c.id, c.created_at at, c.subject title, e.title event, e.id event_id, p.username author, c.status, c.replied_at from public.event_complaints c join public.events e on e.id = c.event_id left join public.profiles p on p.id = c.author where ($1 = '%%' or c.subject ilike $1 or e.title ilike $1) and ($2 = 'all' or c.status = $2) and ($4 is null or c.created_at < $4) order by c.created_at desc limit $3 $q$
    when 'scans' then $q$ select s.id, s.created_at at, e.title event, e.id event_id, s.result, s.mode, p.username scanner, g.name gate, t.ref ticket from public.ticket_scans s left join public.events e on e.id = s.event_id left join public.profiles p on p.id = s.scanner left join public.event_gates g on g.id = s.gate_id left join public.tickets t on t.id = s.ticket_id
      where ($1 = '%%' or e.title ilike $1 or t.ref ilike $1) and ($4 is null or s.created_at < $4) and case $2 when 'all' then true when 'refused' then s.result not in ('ok', 'exit', 'override', 'provisional', 'manual_admit') else s.result = $2 end order by s.created_at desc limit $3 $q$
    when 'scanners' then $q$ select s.id, s.started_at at, s.device_label title, e.title event, e.id event_id, p.username scanner, g.name gate, s.last_seen_at, case when s.revoked_at is not null then 'revoked' when s.ended_at is not null then 'ended' else 'active' end status from public.scan_sessions s join public.events e on e.id = s.event_id left join public.profiles p on p.id = s.scanner left join public.event_gates g on g.id = s.gate_id
      where ($1 = '%%' or e.title ilike $1 or s.device_label ilike $1) and ($4 is null or s.started_at < $4) and case $2 when 'all' then true when 'active' then s.ended_at is null and s.revoked_at is null else true end order by s.started_at desc limit $3 $q$
    when 'orders' then $q$ select o.id, o.created_at at, o.kind, p.username buyer, o.status, o.provider, o.total_cents, o.paid_at from public.all_orders o left join public.profiles p on p.id = o.buyer where ($1 = '%%' or o.id::text ilike $1 or p.username ilike $1) and ($2 = 'all' or o.status = $2) and ($4 is null or o.created_at < $4) order by o.created_at desc limit $3 $q$
    when 'refunds' then $q$ select r.id, r.created_at at, e.title event, p.username buyer, r.kind, r.status, r.ticket_amount_cents + r.fee_amount_cents total_cents, r.reason, r.error from public.refunds r join public.orders o on o.id = r.order_id left join public.events e on e.id = o.event_id left join public.profiles p on p.id = o.buyer where ($1 = '%%' or e.title ilike $1 or p.username ilike $1) and ($2 = 'all' or r.status = $2) and ($4 is null or r.created_at < $4) order by r.created_at desc limit $3 $q$
    when 'payouts' then $q$ select y.id, y.created_at at, coalesce(o.name, p.username) payee, y.status, y.amount_cents total_cents, y.paid_at, y.note from public.payouts y left join public.organizations o on o.id = y.organization_id left join public.profiles p on p.id = y.user_id where ($1 = '%%' or o.name ilike $1 or p.username ilike $1) and ($2 = 'all' or y.status = $2) and ($4 is null or y.created_at < $4) order by y.created_at desc limit $3 $q$
    when 'organisations' then $q$ select o.id, o.created_at at, o.name, o.slug, o.kind, o.verified_at, (select count(*) from public.organization_members m where m.organization_id = o.id and m.status = 'active') members, (select count(*) from public.events e where e.organization_id = o.id) events, (select count(*) from public.follows f where f.target_type like 'org%' and f.target_id = o.id) followers from public.organizations o where o.kind <> 'artist' and ($1 = '%%' or o.name ilike $1 or o.slug ilike $1) and case $2 when 'all' then true when 'verified' then o.verified_at is not null when 'unverified' then o.verified_at is null else o.kind = $2 end and ($4 is null or o.created_at < $4) order by o.created_at desc limit $3 $q$
    when 'artists' then $q$ select o.id, o.created_at at, o.name, o.slug, o.identity_review review, o.verified_at, (select count(*) from public.artist_bookings b where b.artist_org = o.id) bookings, (select count(*) from public.follows f where f.target_type like 'org%' and f.target_id = o.id) followers from public.organizations o where o.kind = 'artist' and ($1 = '%%' or o.name ilike $1 or o.slug ilike $1) and case $2 when 'all' then true when 'verified' then o.verified_at is not null else o.verified_at is null end and ($4 is null or o.created_at < $4) order by o.created_at desc limit $3 $q$
    when 'listings' then $q$ select l.id, l.created_at at, l.title, o.name organisation, l.kind, l.status, l.price_cents total_cents, l.stock, (select count(*) from public.shop_orders s where s.listing_id = l.id and s.paid_at is not null) sold, l.removed_at from public.org_listings l join public.organizations o on o.id = l.organization_id where ($1 = '%%' or l.title ilike $1 or o.name ilike $1) and case $2 when 'all' then true when 'removed' then l.removed_at is not null else l.status = $2 end and ($4 is null or l.created_at < $4) order by l.created_at desc limit $3 $q$
    when 'shop_orders' then $q$ select s.id, s.created_at at, s.title, o.name organisation, p.username buyer, s.status, s.fulfilment, s.qty, s.total_cents, s.refund_requested_at from public.shop_orders s join public.organizations o on o.id = s.organization_id left join public.profiles p on p.id = s.buyer where ($1 = '%%' or s.title ilike $1 or o.name ilike $1 or p.username ilike $1) and case $2 when 'all' then true when 'refund asked' then s.refund_requested_at is not null and s.status = 'paid' else s.status = $2 end and ($4 is null or s.created_at < $4) order by s.created_at desc limit $3 $q$
    when 'bookings' then $q$ select b.id, b.created_at at, b.title, c.username creator, p.username client, b.status, b.starts_at, b.price_cents::bigint total_cents from public.bookings b left join public.profiles c on c.id = b.creator left join public.profiles p on p.id = b.client where ($1 = '%%' or b.title ilike $1 or c.username ilike $1 or p.username ilike $1) and ($2 = 'all' or b.status = $2) and ($4 is null or b.created_at < $4) order by b.created_at desc limit $3 $q$
    when 'artist_bookings' then $q$ select b.id, b.created_at at, b.title, o.name artist, p.username client, b.status, b.starts_at, b.fee_cents total_cents, b.held_cents from public.artist_bookings b join public.organizations o on o.id = b.artist_org left join public.profiles p on p.id = b.client where ($1 = '%%' or b.title ilike $1 or o.name ilike $1) and ($2 = 'all' or b.status = $2) and ($4 is null or b.created_at < $4) order by b.created_at desc limit $3 $q$
    when 'opportunities' then $q$ select x.id, x.created_at at, x.title, o.name organisation, x.kind, x.status, x.deadline, (select count(*) from public.opportunity_applications a where a.opportunity_id = x.id) applications from public.opportunities x left join public.organizations o on o.id = x.organization_id where ($1 = '%%' or x.title ilike $1 or o.name ilike $1) and ($2 = 'all' or x.status = $2) and ($4 is null or x.created_at < $4) order by x.created_at desc limit $3 $q$
    when 'claims' then $q$ select c.id, c.created_at at, c.claimed_name title, c.identity_type kind, p.username claimant, o.name organisation, c.status, c.review_reason from public.identity_claims c left join public.profiles p on p.id = c.claimant left join public.organizations o on o.id = c.organization_id where ($1 = '%%' or c.claimed_name ilike $1) and ($2 = 'all' or c.status = $2) and ($4 is null or c.created_at < $4) order by c.created_at desc limit $3 $q$
    when 'live' then $q$ select s.id, s.created_at at, s.title, p.username host, s.status, s.access, s.surface, s.started_at, s.ended_at, s.viewers_peak, (select round(sum(u.minutes)) from public.live_usage_days u where u.ref = s.id::text) minutes from public.live_streams s left join public.profiles p on p.id = s.host where ($1 = '%%' or s.title ilike $1 or p.username ilike $1) and ($2 = 'all' or s.status = $2) and ($4 is null or s.created_at < $4) order by s.created_at desc limit $3 $q$
    when 'communities' then $q$ select c.id, c.created_at at, c.name, c.visibility, p.username owner, (select count(*) from public.community_members m where m.community_id = c.id and m.status = 'active') members, (select count(*) from public.posts x where x.community_id = c.id) posts, (select count(*) from public.reports r where r.entity_type = 'community' and r.entity_id = c.id) reports from public.communities c left join public.profiles p on p.id = c.created_by where ($1 = '%%' or c.name ilike $1) and ($2 = 'all' or c.visibility = $2) and ($4 is null or c.created_at < $4) order by c.created_at desc limit $3 $q$
    when 'reports' then $q$ select r.id, r.created_at at, r.entity_type kind, r.entity_id, r.reason, p.username reporter, r.status, t.label, t.priority from public.reports r left join public.profiles p on p.id = r.reporter left join public.report_triage t on t.report_id = r.id where ($1 = '%%' or r.reason ilike $1) and case $2 when 'all' then true when 'waiting' then r.status in ('submitted', 'reviewing', 'escalated') when 'copyright' then r.reason ilike '%copyright%' or t.label ilike '%copyright%' when 'impersonation' then r.reason ilike '%impersonat%' or t.label ilike '%impersonat%' when 'fraud' then r.reason ~* 'fraud|scam' or t.label ~* 'fraud|scam' else r.entity_type = $2 or r.status = $2 end and ($4 is null or r.created_at < $4) order by r.created_at desc limit $3 $q$
    when 'cases' then $q$ select c.id, c.created_at at, c.entity_type kind, c.entity_id, c.reason, p.username subject, c.status, c.priority, c.reports, c.legal_hold from public.moderation_cases c left join public.profiles p on p.id = c.subject_user where ($1 = '%%' or c.reason ilike $1 or p.username ilike $1) and case $2 when 'all' then true when 'legal hold' then c.legal_hold else c.status = $2 end and ($4 is null or c.created_at < $4) order by c.created_at desc limit $3 $q$
    when 'appeals' then $q$ select a.id, a.created_at at, p.username, a.body, a.status, a.response, q.username reviewer, a.reviewed_at from public.moderation_appeals a left join public.profiles p on p.id = a.user_id left join public.profiles q on q.id = a.reviewer where ($1 = '%%' or p.username ilike $1) and ($2 = 'all' or a.status = $2) and ($4 is null or a.created_at < $4) order by a.created_at desc limit $3 $q$
    when 'decisions' then $q$ select d.id, d.created_at at, d.action, d.reason_code, d.entity_type kind, p.username subject, coalesce(a.username, 'Automatic') decided_by, d.note from public.moderation_decisions d left join public.profiles p on p.id = d.subject_user left join public.profiles a on a.id = d.actor where ($1 = '%%' or p.username ilike $1 or a.username ilike $1) and ($2 = 'all' or d.action = $2) and ($4 is null or d.created_at < $4) order by d.created_at desc limit $3 $q$
    when 'support' then $q$ select c.id, c.created_at at, c.ref, c.subject, p.username, c.category, c.priority, c.status, a.username assignee, c.first_reply_at, c.updated_at, c.status = 'open' and c.first_reply_at is null and c.created_at < now() - make_interval(hours => public.setting_int('support.reply_target_hours', 24)) overdue from public.support_cases c left join public.profiles p on p.id = c.user_id left join public.profiles a on a.id = c.assignee
      where ($1 = '%%' or c.ref ilike $1 or c.subject ilike $1 or p.username ilike $1) and case $2 when 'all' then true when 'mine' then c.assignee = auth.uid() and c.status <> 'resolved' when 'unassigned' then c.assignee is null and c.status <> 'resolved' when 'overdue' then c.status = 'open' and c.first_reply_at is null and c.created_at < now() - make_interval(hours => public.setting_int('support.reply_target_hours', 24)) else c.status = $2 end and ($4 is null or c.created_at < $4) order by c.created_at desc limit $3 $q$ end;
  execute 'select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from (' || q || ') x' into out using like_, f, lim, p_before;
  return out;
end $$;

create or replace function public.admin_event(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare e public.events;
begin
  perform public.admin_require('events.view');
  select * into e from public.events where id = p_id;
  if not found then raise exception 'No such event' using errcode = 'P0002'; end if;
  return jsonb_build_object('event', to_jsonb(e) - 'online_url', 'host', (select username from public.profiles where id = e.host), 'organisation', (select name from public.organizations where id = e.organization_id),
    'types', coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'where', case t.access_mode when 'stream' then 'Online' when 'venue' then 'At the venue' else 'Venue and online' end, 'price_cents', t.price_cents, 'total', t.quantity_total, 'status', t.status,
        'sold', (select count(*) from public.tickets k where k.ticket_type_id = t.id and k.status in ('valid', 'used')), 'used', (select count(*) from public.tickets k where k.ticket_type_id = t.id and k.status = 'used'), 'refunded', (select count(*) from public.tickets k where k.ticket_type_id = t.id and k.status in ('refunded', 'void'))) order by t.sort) from public.ticket_types t where t.event_id = p_id), '[]'),
    'money', case when public.admin_can('finance.view') then (select jsonb_build_object('orders', count(*), 'collected', coalesce(sum(total_cents), 0), 'refunded', coalesce(sum(refunded_cents), 0), 'commission', coalesce(sum(commission_cents), 0), 'buyer_fees', coalesce(sum(fee_cents), 0), 'gateway', coalesce(sum(processing_fee_cents), 0), 'to_organiser', coalesce(sum(organizer_net_cents), 0)) from public.orders where event_id = p_id and status in ('paid', 'partially_refunded', 'refunded', 'disputed')) end,
    'refunds', (select coalesce(jsonb_object_agg(status, n), '{}') from (select r.status, count(*) n from public.refunds r join public.orders o on o.id = r.order_id where o.event_id = p_id group by 1) x),
    'disputes', (select count(*) from public.disputes d join public.orders o on o.id = d.order_id where o.event_id = p_id and d.status = 'open'),
    'scans', (select coalesce(jsonb_object_agg(result, n), '{}') from (select result, count(*) n from public.ticket_scans where event_id = p_id group by 1) x),
    'inside', (select count(*) from public.tickets where event_id = p_id and inside),
    'devices', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'label', s.device_label, 'scanner', p.username, 'started', s.started_at, 'last', s.last_seen_at, 'ended', s.ended_at, 'revoked', s.revoked_at) order by s.started_at desc) from public.scan_sessions s left join public.profiles p on p.id = s.scanner where s.event_id = p_id), '[]'),
    'risk', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'rule', c.rule_key, 'status', c.status, 'at', c.created_at)) from public.risk_cases c where c.subject_type = 'event' and c.subject_id = p_id), '[]'),
    'complaints', (select count(*) from public.event_complaints where event_id = p_id and status in ('open', 'escalated')),
    'live_minutes', (select sum(minutes) from public.live_usage_days where event_id = p_id), 'broadcast', (select jsonb_build_object('status', b.status, 'viewer_minutes', b.viewer_seconds / 60, 'peak', b.peak_viewers) from public.event_broadcasts b where b.event_id = p_id limit 1));
end $$;

create or replace function public.admin_top(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a timestamptz := public.sa_start(p_from); b timestamptz := public.sa_start(p_to + 1);
begin
  if not public.admin_can('overview.view') then perform public.admin_require('analytics.view'); end if;
  return jsonb_build_object(
    'events', coalesce((select jsonb_agg(to_jsonb(x)) from (select e.id, e.title name, count(*) n from public.tickets t join public.events e on e.id = t.event_id where t.created_at >= a and t.created_at < b and t.status in ('valid', 'used') group by 1, 2 order by 3 desc limit 10) x), '[]'),
    'organisations', coalesce((select jsonb_agg(to_jsonb(x)) from (select o.id, o.name, count(*) n from public.tickets t join public.events e on e.id = t.event_id join public.organizations o on o.id = e.organization_id where t.created_at >= a and t.created_at < b and t.status in ('valid', 'used') group by 1, 2 order by 3 desc limit 10) x), '[]'),
    'artists', coalesce((select jsonb_agg(to_jsonb(x)) from (select o.id, o.name, count(*) n from public.follows f join public.organizations o on o.id = f.target_id and o.kind = 'artist' where f.created_at >= a and f.created_at < b group by 1, 2 order by 3 desc limit 10) x), '[]'),
    'screens', coalesce((select jsonb_agg(to_jsonb(x)) from (select screen name, sum(n) n from public.ui_counts where day between p_from and p_to group by 1 order by 2 desc limit 15) x), '[]'),
    'quiet_screens', coalesce((select jsonb_agg(to_jsonb(x)) from (select screen name, sum(n) n from public.ui_counts where day between p_from and p_to group by 1 order by 2 limit 10) x), '[]'));
end $$;

/** One box for everything; each group only for people allowed to see it. */
create or replace function public.admin_search(p_q text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text := btrim(coalesce(p_q, '')); l text; pre text; uid uuid; r jsonb := '[]';
begin
  if not exists (select 1 from public.admin_roles_of(auth.uid())) or not public.admin_session_ok() then perform public.admin_require('overview.view'); end if;
  if char_length(q) < 2 then return r; end if;
  if q ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then uid := q::uuid; end if;
  l := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%'; pre := lower(ltrim(substr(l, 2), '@'));
  if public.admin_can('users.view') then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', 'People', 'title', '@' || username, 'sub', display_name, 'to', '/admin/people/' || id)) from (select * from public.profiles where lower(username) like pre or lower(display_name) like pre or id = uid limit 6) x), '[]'); end if;
  if public.admin_can('events.view') then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', 'Events', 'title', title, 'sub', to_char(starts_at, 'DD Mon YYYY'), 'to', '/admin/events/' || id)) from (select * from public.events where title ilike l or id = uid order by created_at desc limit 6) x), '[]')
     || coalesce((select jsonb_agg(jsonb_build_object('group', 'Tickets', 'title', ref, 'sub', status, 'to', '/admin/events/' || event_id)) from (select * from public.tickets where ref = upper(q) limit 3) x), '[]'); end if;
  if public.admin_can('partners.view') then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', case kind when 'artist' then 'Artists' else 'Organisations' end, 'title', name, 'sub', kind, 'to', '/admin/partners?tab=' || case kind when 'artist' then 'artists' else 'organisations' end || '&q=' || name)) from (select * from public.organizations where name ilike l order by created_at desc limit 6) x), '[]'); end if;
  if public.admin_can('support.view') then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', 'Support', 'title', ref || ' ' || subject, 'sub', status, 'to', '/admin/support/' || id)) from (select * from public.support_cases where ref ilike l or subject ilike l order by created_at desc limit 5) x), '[]'); end if;
  if public.admin_can('finance.view') and q ~* '^[0-9a-f-]{8,36}$' then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', 'Orders', 'title', kind || ' ' || upper(left(id::text, 8)), 'sub', status, 'to', '/admin/money?tab=orders&q=' || id)) from (select * from public.all_orders where id::text like lower(q) || '%' limit 5) x), '[]'); end if;
  if public.admin_can('config.view') then r := r || coalesce((select jsonb_agg(jsonb_build_object('group', 'Settings', 'title', label, 'sub', description, 'to', '/admin/config?q=' || label)) from (select * from public.config_registry where label ilike l or key ilike l order by sort limit 6) x), '[]'); end if;
  return r;
end $$;

create table if not exists public.admin_saved_views (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, page text not null check (page ~ '^/admin[a-z/-]*$'), name text not null check (char_length(name) between 1 and 60), query text not null default '' check (char_length(query) <= 500), created_at timestamptz not null default now(), unique (user_id, page, name));
create or replace function public.admin_views(p_page text) returns jsonb language sql stable security definer set search_path = '' as $$ select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'query', query) order by name), '[]') from public.admin_saved_views where user_id = auth.uid() and page = p_page $$;
create or replace function public.admin_view_save(p_page text, p_name text, p_query text, p_remove uuid default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admin_roles_of(auth.uid())) then raise exception 'You don''t have permission for this.' using errcode = '42501'; end if;
  if p_remove is not null then delete from public.admin_saved_views where id = p_remove and user_id = auth.uid(); return; end if;
  insert into public.admin_saved_views (user_id, page, name, query) values (auth.uid(), p_page, btrim(p_name), coalesce(p_query, '')) on conflict (user_id, page, name) do update set query = excluded.query;
end $$;

-- ------------------------------------------------------------------ reports
create table if not exists public.report_definitions (key text primary key, name text not null, description text not null, permission text not null references public.admin_permissions(key), metrics text[], sql text, source text not null, sort integer not null default 0);
insert into public.report_definitions (key, name, description, permission, metrics, sql, source, sort) values
  ('growth', 'People and growth', 'Registrations and active people per day.', 'analytics.view', '{users_total,users_new,dau,wau,mau,users_returning,users_verified,users_restricted}', null, 'Daily measurements', 1),
  ('retention', 'Retention', 'Of the people who joined each week, how many came back in the first week and in the fourth.', 'analytics.view', null, 'select x->>''week'' as week_joined, (x->>''joined'')::int as joined, case when (x->>''week1_done'')::boolean then (x->>''week1'')::int end as back_in_week_1, case when (x->>''week4_done'')::boolean then (x->>''week4'')::int end as back_in_week_4 from jsonb_array_elements(public.admin_audience($1, $2) -> ''retention'') x', 'Activity days', 2),
  ('engagement', 'Engagement and content', 'What people made per day.', 'analytics.view', '{posts_new,posts_media,comments_new,messages_new,lives_started,collabs_new,reports_new}', null, 'Daily measurements', 3),
  ('events', 'Events and scanning', 'Events, tickets and door scans per day.', 'events.view', '{events_new,tickets_sold,scans_total,scans_refused}', null, 'Daily measurements', 4),
  ('ticketing', 'Ticketing by event', 'Tickets, money and refunds for events that start in the period.', 'finance.view', null, 'select e.title as event, o.name as organisation, public.sa_day(e.starts_at) as day, (select count(*) from public.tickets t where t.event_id = e.id and t.status in (''valid'',''used'')) as tickets, (select count(*) from public.tickets t where t.event_id = e.id and t.status = ''used'') as checked_in, coalesce(sum(r.total_cents), 0) / 100.0 as collected_zar, coalesce(sum(r.refunded_cents), 0) / 100.0 as refunded_zar, coalesce(sum(r.commission_cents + r.fee_cents), 0) / 100.0 as fees_zar, coalesce(sum(r.organizer_net_cents), 0) / 100.0 as organiser_zar from public.events e left join public.organizations o on o.id = e.organization_id left join public.orders r on r.event_id = e.id and r.status in (''paid'',''partially_refunded'',''refunded'',''disputed'') where e.starts_at >= public.sa_start($1) and e.starts_at < public.sa_start($2 + 1) group by e.id, o.name order by e.starts_at limit 5000', 'Events and orders', 5),
  ('marketplace', 'Marketplace', 'Paid shop orders by organisation.', 'finance.view', null, 'select o.name as organisation, count(*) as orders, sum(s.total_cents) / 100.0 as collected_zar, count(*) filter (where s.status = ''refunded'') as refunded, count(*) filter (where s.completed_at is not null) as completed from public.shop_orders s join public.organizations o on o.id = s.organization_id where s.paid_at >= public.sa_start($1) and s.paid_at < public.sa_start($2 + 1) group by o.id order by 3 desc limit 5000', 'Shop orders', 6),
  ('artists', 'Artists', 'Bookings and new followers per artist.', 'partners.view', null, 'select o.name as artist, o.verified_at is not null as verified, (select count(*) from public.artist_bookings b where b.artist_org = o.id and b.created_at >= public.sa_start($1) and b.created_at < public.sa_start($2 + 1)) as bookings, (select count(*) from public.follows f where f.target_id = o.id and f.created_at >= public.sa_start($1) and f.created_at < public.sa_start($2 + 1)) as new_followers from public.organizations o where o.kind = ''artist'' order by 3 desc, 4 desc limit 5000', 'Artist pages, bookings, follows', 7),
  ('organisations', 'Organisations', 'Events and tickets per organisation.', 'partners.view', null, 'select o.name as organisation, o.kind, o.verified_at is not null as verified, count(distinct e.id) as events, count(t.id) filter (where t.status in (''valid'',''used'')) as tickets from public.organizations o left join public.events e on e.organization_id = o.id and e.starts_at >= public.sa_start($1) and e.starts_at < public.sa_start($2 + 1) left join public.tickets t on t.event_id = e.id where o.kind <> ''artist'' group by o.id order by 5 desc, 4 desc limit 5000', 'Organisations, events, tickets', 8),
  ('ai', 'AI use', 'Requests and Neurons per day, feature and model. The dollar figure is an estimate at list price.', 'ai.view', null, 'select r.day, r.feature, r.model, count(*) as requests, count(*) filter (where r.error is not null) as failed, sum(r.tokens_in) as tokens_in, sum(r.tokens_out) as tokens_out, sum(r.neurons) as neurons, round(sum(r.neurons) * 0.011 / 1000, 4) as estimated_usd from public.ai_requests r where r.day between $1 and $2 group by 1, 2, 3 order by 1, 2 limit 5000', 'Every AI request', 9),
  ('infrastructure', 'Provider spend', 'Billed and estimated cost per provider and month. Never added together.', 'costs.view', null, 'select to_char(m, ''YYYY-MM'') as month, p.name as provider, (x.pm ->> ''actual'')::numeric as billed, case when x.pm ->> ''actual'' is not null then p.currency end as billed_currency, (x.pm ->> ''estimate'')::numeric as estimated_usd from generate_series(date_trunc(''month'', $1), $2, interval ''1 month'') m cross join public.providers p cross join lateral (select public.provider_month(p.key, m::date) pm) x order by 1, p.sort', 'Invoices, billing APIs, measured use', 10),
  ('financial', 'Financial', 'Sales, revenue, refunds and fees per day, in rand.', 'finance.view', '{gmv,orders_paid,revenue,commission,ticket_sales,shop_sales,refunds,payments_failed,gateway_fees}', null, 'Daily measurements', 11),
  ('support', 'Support', 'Cases by day and category, with the average time to a first reply.', 'support.view', null, 'select public.sa_day(created_at) as day, category, count(*) as cases, count(*) filter (where status = ''resolved'') as resolved, round(avg(extract(epoch from first_reply_at - created_at) / 3600)::numeric, 1) as hours_to_first_reply from public.support_cases where created_at >= public.sa_start($1) and created_at < public.sa_start($2 + 1) group by 1, 2 order by 1 limit 5000', 'Support cases', 12),
  ('security', 'Security and administration', 'What administrators did, per person and action.', 'audit.view', null, 'select p.username as administrator, a.action, count(*) as times, max(a.created_at) as last_time from public.audit_log a left join public.profiles p on p.id = a.actor where a.created_at >= public.sa_start($1) and a.created_at < public.sa_start($2 + 1) group by 1, 2 order by 3 desc limit 5000', 'Audit log', 13)
on conflict (key) do update set name = excluded.name, description = excluded.description, permission = excluded.permission, metrics = excluded.metrics, sql = excluded.sql, source = excluded.source, sort = excluded.sort;
create or replace function public.admin_report(p_key text, p_from date, p_to date, p_export boolean default false) returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.report_definitions; raw json; rows_ jsonb; cols text; q text;
begin
  select * into d from public.report_definitions where key = p_key;
  if not found then raise exception 'Unknown report' using errcode = '22023'; end if;
  perform public.admin_require('reports.view'); perform public.admin_require(d.permission);
  if p_export then perform public.admin_require('reports.export'); end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'Choose from 1 to 400 days' using errcode = '22023'; end if;
  if d.metrics is not null then
    select string_agg(format('max(v.value) filter (where v.key = %L)%s as %I', m.key, case m.unit when 'zar_cents' then ' / 100.0' else '' end, case m.unit when 'zar_cents' then m.key || '_zar' else m.key end), ', ' order by o) into cols from unnest(d.metrics) with ordinality x(k, o) join public.metric_definitions m on m.key = x.k;
    q := format('select x::date as day, %s from generate_series($1, $2, interval ''1 day'') x left join public.metric_days v on v.day = x::date and v.key = any (%L::text[]) group by 1 order by 1', cols, d.metrics);
  else q := d.sql; end if;
  execute 'select coalesce(json_agg(row_to_json(x)), ''[]'') from (' || q || ') x' into raw using p_from, p_to;
  rows_ := raw::jsonb;
  if p_export then perform public.admin_audit('report.export', 'report', null, jsonb_build_object('report', p_key, 'from', p_from, 'to', p_to, 'rows', jsonb_array_length(rows_)), null, null, null, 'reports.export'); end if;
  return jsonb_build_object('key', d.key, 'name', d.name, 'description', d.description, 'source', d.source, 'made_at', now(), 'rows', rows_,
    'columns', (select coalesce(jsonb_agg(k), '[]') from json_object_keys(raw -> 0) k),   -- in the order the report asks for them
    'empty_days', case when d.metrics is not null then (select count(*) from jsonb_array_elements(rows_) r where (select count(*) from jsonb_each(r) e where e.key <> 'day' and e.value <> 'null') = 0) end);
end $$;
create or replace function public.admin_reports() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('reports.view');
  return (select coalesce(jsonb_agg(jsonb_build_object('key', key, 'name', name, 'description', description) order by sort), '[]') from public.report_definitions where public.admin_can(permission));
end $$;

do $$ declare t text; f record; begin
  foreach t in array array['support_cases','support_messages','workforce_people','workforce_items','message_templates','message_campaigns','admin_saved_views','report_definitions','credential_register'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
  revoke all on sequence public.support_ref_seq from anon, authenticated;
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('admin_credentials','admin_credential_set','trg_report_to_case','my_support_cases','my_support_reply','admin_case','admin_case_open','admin_case_act','admin_workforce','admin_workforce_save','admin_workforce_item','campaign_reaches','admin_campaign_save','admin_campaign_audience','admin_campaign_test','act_campaign_send','admin_campaign_send',
     'admin_campaign_cancel','campaigns_tick','admin_comms','admin_template_save','my_announcements','announcement_channel','admin_list','admin_event','admin_top','admin_search','admin_views','admin_view_save','admin_report','admin_reports') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'admin\_%' or f.proname like 'my\_%' then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then perform cron.schedule('vybe-campaigns', '* * * * *', 'select public.campaigns_tick()'); end if;
exception when others then raise warning 'Scheduling failed: %', sqlerrm; end $$;
