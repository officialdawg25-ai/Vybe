-- 58: VYBE OPPORTUNITIES foundation, on top of VYBE INDUSTRY (migration 46). One canonical record per opportunity.
--
-- * opportunities can now be posted by a person as well as by an organisation: organization_id null means the person in
--   created_by publishes it. Organisation posts still need an owner or admin; any owner or admin can now edit them (before,
--   only the admin who created one could). created_by is always the caller on insert.
-- * New fields: category (A–J of the brief), subcategory, work_mode (onsite / remote / hybrid; the old `remote` flag is
--   kept in sync), budget range in minor units with a currency (default ZAR, any ISO code allowed), country, openings,
--   requirements, when the work starts, visibility (public, or unlisted = only people with the link), and a lifecycle:
--   draft → open ⇄ paused → closed / filled → (re)open, and archived (final). published_at / updated_at are kept by the server.
--   Budgets are informational: VYBE does not take payment on an opportunity here. Paid work goes through bookings (49).
-- * Anyone signed in can apply; Creator HQ is no longer required (portfolio items stay optional and must be your own,
--   not "only me"). You can't apply to your own opportunity, to one that isn't open, or across a block.
-- * opportunity_saves: a person's saved opportunities (private to them).
-- * opportunity_manager(id), opp_json(row), opportunities_explore(...), opportunity_get(id), my_opportunities(): reads
--   that run as the caller, so every row rule above still holds; blocked publishers are left out.
-- * reports may now point at an opportunity.
--
-- Additive. Rollback: drop function public.opportunities_explore, public.opportunity_get, public.my_opportunities,
-- public.opp_json, public.opportunity_manager; drop table public.opportunity_saves; drop the new columns; restore
-- organization_id not null (only if no personal rows exist), the status/kind checks, the policies, opportunity_apply,
-- opportunity_review, portfolio_shared_with_me, trg_opportunity_guard and the applicant foreign key from migration 46,
-- and reports_entity_type_check from migration 29.

-- ---------------------------------------------------------------- reports can point at an opportunity
alter table public.reports drop constraint if exists reports_entity_type_check;
alter table public.reports add constraint reports_entity_type_check
  check (entity_type in ('profile', 'post', 'comment', 'message', 'community', 'event', 'stream', 'event_review', 'opportunity'));

-- ---------------------------------------------------------------- columns
alter table public.opportunities alter column organization_id drop not null;
alter table public.opportunities add column if not exists category text;
alter table public.opportunities add column if not exists subcategory text not null default '';
alter table public.opportunities add column if not exists work_mode text not null default 'onsite';
alter table public.opportunities add column if not exists budget_min_cents bigint;
alter table public.opportunities add column if not exists budget_max_cents bigint;
alter table public.opportunities add column if not exists currency text not null default 'ZAR';
alter table public.opportunities add column if not exists country_code text;
alter table public.opportunities add column if not exists openings integer not null default 1;
alter table public.opportunities add column if not exists requirements text not null default '';
alter table public.opportunities add column if not exists starts_at timestamptz;
alter table public.opportunities add column if not exists visibility text not null default 'public';
alter table public.opportunities add column if not exists published_at timestamptz;
alter table public.opportunities add column if not exists updated_at timestamptz not null default now();

alter table public.opportunities drop constraint if exists opportunities_kind_check;
alter table public.opportunities add constraint opportunities_kind_check check (kind in
  ('gig', 'collaboration', 'casting', 'commission', 'job', 'open_call', 'partnership', 'volunteer', 'grant', 'program', 'trial'));
alter table public.opportunities drop constraint if exists opportunities_status_check;
alter table public.opportunities add constraint opportunities_status_check check (status in ('draft', 'open', 'paused', 'closed', 'filled', 'archived'));
alter table public.opportunities drop constraint if exists opportunities_v58_fields;
alter table public.opportunities add constraint opportunities_v58_fields check (
  (category is null or category in ('performance', 'brand', 'collaboration', 'jobs', 'events', 'funding', 'mentorship', 'community', 'casting', 'sports'))
  and length(subcategory) <= 60
  and work_mode in ('onsite', 'remote', 'hybrid')
  and (budget_min_cents is null or budget_min_cents between 0 and 100000000000)
  and (budget_max_cents is null or budget_max_cents between 0 and 100000000000)
  and (budget_min_cents is null or budget_max_cents is null or budget_max_cents >= budget_min_cents)
  and (compensation <> 'unpaid' or (budget_min_cents is null and budget_max_cents is null))
  and currency ~ '^[A-Z]{3}$'
  and (country_code is null or country_code ~ '^[A-Z]{2}$')
  and openings between 1 and 500
  and length(requirements) <= 2000
  and visibility in ('public', 'unlisted'));

-- Kind → category for rows written before this migration (and by clients that don't send a category yet).
create or replace function public.opportunity_default_category(p_kind text) returns text
language sql immutable set search_path = '' as $$
  select case p_kind when 'gig' then 'performance' when 'collaboration' then 'collaboration' when 'casting' then 'casting'
    when 'commission' then 'jobs' when 'job' then 'jobs' when 'open_call' then 'events' when 'partnership' then 'brand'
    when 'volunteer' then 'community' when 'grant' then 'funding' when 'program' then 'mentorship' when 'trial' then 'sports' else 'jobs' end $$;

-- ---------------------------------------------------------------- guard
create or replace function public.trg_opportunity_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); old_remote boolean; old_mode text;
begin
  if tg_op = 'INSERT' and me is not null then new.created_by := me; end if;
  if me is not null then
    if new.organization_id is not null then
      if coalesce(public.org_role(new.organization_id), '') not in ('owner', 'admin') then
        raise exception 'Only the organisation''s owners and admins can post opportunities' using errcode = '42501';
      end if;
    elsif new.created_by is distinct from me then
      raise exception 'Only the person who posted this opportunity can change it' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and old.status = 'archived' then raise exception 'Archived opportunities can''t be changed' using errcode = '22023'; end if;
  end if;
  if exists (select 1 from unnest(new.disciplines) s where not exists (select 1 from public.creator_disciplines d where d.slug = s)) then
    raise exception 'Unknown discipline' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' and new.status not in ('draft', 'open') then raise exception 'New opportunities start as a draft or open' using errcode = '22023'; end if;
  if tg_op = 'UPDATE' and new.status = 'draft' and old.status <> 'draft' then raise exception 'A published opportunity can''t go back to draft' using errcode = '22023'; end if;
  if new.deadline is not null and new.deadline < now() and new.status = 'open' and (tg_op = 'INSERT' or old.status <> 'open' or new.deadline is distinct from old.deadline) then
    raise exception 'The deadline is in the past' using errcode = '22023';
  end if;
  if new.category is null then new.category := public.opportunity_default_category(new.kind); end if;
  -- work_mode and the older `remote` flag: whichever one the writer changed wins, then they agree.
  old_remote := case when tg_op = 'INSERT' then false else old.remote end;
  old_mode := case when tg_op = 'INSERT' then 'onsite' else old.work_mode end;
  if new.remote is distinct from old_remote and new.work_mode is not distinct from old_mode then
    new.work_mode := case when not new.remote then 'onsite' when btrim(new.city) <> '' then 'hybrid' else 'remote' end;
  end if;
  new.remote := new.work_mode <> 'onsite';
  if new.status = 'open' and new.published_at is null then new.published_at := now(); end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end $$;
revoke execute on function public.trg_opportunity_guard() from public, anon, authenticated;

-- Older rows get a category, a work mode and a publish time (the guard above allows this: it runs without a caller).
update public.opportunities set category = public.opportunity_default_category(kind) where category is null;
update public.opportunities set work_mode = case when btrim(city) <> '' then 'hybrid' else 'remote' end where remote and work_mode = 'onsite';
update public.opportunities set published_at = created_at where published_at is null and status <> 'draft';
alter table public.opportunities alter column category set not null;
create index if not exists opportunities_explore_idx on public.opportunities (category, published_at desc) where status = 'open';

-- ---------------------------------------------------------------- who manages an opportunity
create or replace function public.opportunity_manager(p_opportunity uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.opportunities o where o.id = p_opportunity
                 and ((o.organization_id is null and o.created_by = auth.uid()) or public.org_role(o.organization_id) in ('owner', 'admin'))) $$;
revoke execute on function public.opportunity_manager(uuid) from public, anon;
grant execute on function public.opportunity_manager(uuid) to authenticated;

drop policy if exists opportunities_write on public.opportunities;
create policy opportunities_write on public.opportunities for all to authenticated
  using ((organization_id is null and created_by = (select auth.uid())) or public.org_role(organization_id) in ('owner', 'admin'))
  with check ((organization_id is null and created_by = (select auth.uid())) or public.org_role(organization_id) in ('owner', 'admin'));
drop policy if exists opportunities_read on public.opportunities;
create policy opportunities_read on public.opportunities for select to authenticated
  using (status = 'open' or (organization_id is null and created_by = (select auth.uid())) or public.org_role(organization_id) is not null or public.applied_to(id));
grant insert (organization_id, created_by, kind, title, description, disciplines, city, remote, compensation, compensation_note, deadline,
              category, subcategory, work_mode, budget_min_cents, budget_max_cents, currency, country_code, openings, requirements, starts_at, visibility, status),
      update (kind, title, description, disciplines, city, remote, compensation, compensation_note, deadline, status,
              category, subcategory, work_mode, budget_min_cents, budget_max_cents, currency, country_code, openings, requirements, starts_at, visibility)
   on public.opportunities to authenticated;

-- ---------------------------------------------------------------- applications: anyone signed in, personal publishers review
alter table public.opportunity_applications drop constraint if exists opportunity_applications_applicant_fkey;
alter table public.opportunity_applications add constraint opportunity_applications_applicant_fkey foreign key (applicant) references public.profiles(id) on delete cascade;

drop policy if exists applications_read on public.opportunity_applications;
create policy applications_read on public.opportunity_applications for select to authenticated
  using (applicant = (select auth.uid()) or public.opportunity_manager(opportunity_id));

create or replace function public.portfolio_shared_with_me(p_item uuid, p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.opportunity_applications a
                 where a.applicant = p_owner and p_item = any (a.portfolio_items) and a.status <> 'withdrawn'
                   and public.opportunity_manager(a.opportunity_id)) $$;

create or replace function public.opportunity_apply(p_opportunity uuid, p_message text, p_items uuid[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o public.opportunities; v_id uuid; m uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into o from public.opportunities where opportunities.id = p_opportunity;
  if o.id is null or o.status <> 'open' or (o.deadline is not null and o.deadline < now()) then raise exception 'This opportunity is closed' using errcode = '22023'; end if;
  if public.opportunity_manager(o.id) or (o.organization_id is not null and public.org_role(o.organization_id) is not null) then
    raise exception 'You can''t apply to your own opportunity' using errcode = '42501';
  end if;
  if public.is_blocked(me, o.created_by)
     or exists (select 1 from public.organization_members om where om.organization_id = o.organization_id and om.status = 'active' and public.is_blocked(me, om.user_id)) then
    raise exception 'This opportunity is not available' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(coalesce(p_items, '{}')) x where not exists (select 1 from public.portfolio_items pi where pi.id = x and pi.user_id = me and pi.visibility <> 'private')) then
    raise exception 'Attach your own portfolio items (not ones set to only you)' using errcode = '42501';
  end if;
  insert into public.opportunity_applications (opportunity_id, applicant, message, portfolio_items)
  values (p_opportunity, me, btrim(p_message), coalesce(p_items, '{}'))
  on conflict (opportunity_id, applicant) do update set message = excluded.message, portfolio_items = excluded.portfolio_items, status = 'submitted', updated_at = now()
    where public.opportunity_applications.status = 'withdrawn'
  returning opportunity_applications.id into v_id;
  if v_id is null then raise exception 'You already applied' using errcode = '23505'; end if;
  for m in select o.created_by where o.organization_id is null
           union select om.user_id from public.organization_members om where om.organization_id = o.organization_id and om.status = 'active' and om.role in ('owner', 'admin') loop
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (m, 'opportunity_application', me, 'opportunity', o.id, 'opp-app:' || v_id) on conflict (user_id, dedupe_key) do nothing;
  end loop;
  return v_id;
end $$;
revoke execute on function public.opportunity_apply(uuid, text, uuid[]) from public, anon;
grant execute on function public.opportunity_apply(uuid, text, uuid[]) to authenticated;

create or replace function public.opportunity_review(p_application uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.opportunity_applications;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_status not in ('shortlisted', 'declined', 'accepted') then raise exception 'Unknown decision' using errcode = '22023'; end if;
  select * into a from public.opportunity_applications where id = p_application;
  if a.id is null or not public.opportunity_manager(a.opportunity_id) then raise exception 'Only the people who manage this opportunity can review' using errcode = '42501'; end if;
  if a.status = 'withdrawn' then raise exception 'The applicant withdrew this application' using errcode = '22023'; end if;
  update public.opportunity_applications set status = p_status, updated_at = now() where id = p_application;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  values (a.applicant, 'application_update', auth.uid(), 'opportunity', a.opportunity_id, 'opp-review:' || a.id || ':' || p_status)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke execute on function public.opportunity_review(uuid, text) from public, anon;
grant execute on function public.opportunity_review(uuid, text) to authenticated;

-- ---------------------------------------------------------------- saved opportunities
create table if not exists public.opportunity_saves (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, opportunity_id)
);
create index if not exists opportunity_saves_opp_idx on public.opportunity_saves (opportunity_id);
alter table public.opportunity_saves enable row level security;
drop policy if exists opportunity_saves_own on public.opportunity_saves;
create policy opportunity_saves_own on public.opportunity_saves for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.opportunities o where o.id = opportunity_id));   -- only ones you can see
revoke all on public.opportunity_saves from anon, authenticated;
grant select, delete on public.opportunity_saves to authenticated;
grant insert (opportunity_id, user_id) on public.opportunity_saves to authenticated;

-- ---------------------------------------------------------------- reads (run as the caller: the row rules above apply)
create or replace function public.opp_json(o public.opportunities) returns jsonb
language sql stable set search_path = '' as $$
  select to_jsonb(o) || jsonb_build_object(
    'organization', (select jsonb_build_object('id', g.id, 'name', g.name, 'slug', g.slug, 'avatar_path', g.avatar_path, 'verified', g.verified_at is not null)
                       from public.organizations g where g.id = o.organization_id),
    'publisher', (select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'verified_until', p.verified_until)
                    from public.profiles p where p.id = o.created_by),
    'saved', exists (select 1 from public.opportunity_saves s where s.user_id = auth.uid() and s.opportunity_id = o.id),
    'my_application', (select jsonb_build_object('id', a.id, 'status', a.status) from public.opportunity_applications a where a.opportunity_id = o.id and a.applicant = auth.uid()),
    'can_manage', public.opportunity_manager(o.id),
    'application_counts', case when public.opportunity_manager(o.id) then coalesce((select jsonb_object_agg(status, n) from (
        select a.status, count(*) n from public.opportunity_applications a where a.opportunity_id = o.id and a.status <> 'withdrawn' group by a.status) c), '{}') end) $$;
revoke execute on function public.opp_json(public.opportunities) from public, anon;
grant execute on function public.opp_json(public.opportunities) to authenticated;

-- Explore: open, public, not past the deadline, newest first; or (p_saved) everything you saved that you can still see.
create or replace function public.opportunities_explore(p_category text default null, p_q text default null, p_city text default null,
  p_work_mode text default null, p_paid boolean default false, p_saved boolean default false, p_before timestamptz default null, p_limit integer default 30)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(public.opp_json(t.r) order by t.sort_at desc, (t.r).id), '[]') from (
    select o as r, coalesce(o.published_at, o.created_at) sort_at from public.opportunities o
    where auth.uid() is not null
      and (case when p_saved then exists (select 1 from public.opportunity_saves s where s.user_id = auth.uid() and s.opportunity_id = o.id)
                else o.status = 'open' and o.visibility = 'public' and (o.deadline is null or o.deadline > now()) end)
      and not public.is_blocked(auth.uid(), o.created_by)
      and (nullif(p_category, '') is null or o.category = p_category)
      and (nullif(p_work_mode, '') is null or o.work_mode = p_work_mode or (p_work_mode = 'remote' and o.work_mode = 'hybrid'))
      and (not p_paid or o.compensation in ('paid', 'revenue_share', 'negotiable'))
      and (nullif(btrim(coalesce(p_city, '')), '') is null or o.city ilike '%' || btrim(p_city) || '%')
      and (nullif(btrim(coalesce(p_q, '')), '') is null or o.title ilike '%' || btrim(p_q) || '%' or o.description ilike '%' || btrim(p_q) || '%' or o.subcategory ilike '%' || btrim(p_q) || '%')
      and (p_before is null or coalesce(o.published_at, o.created_at) < p_before)
    order by sort_at desc, o.id limit least(greatest(coalesce(p_limit, 30), 1), 50)) t $$;
revoke execute on function public.opportunities_explore(text, text, text, text, boolean, boolean, timestamptz, integer) from public, anon;
grant execute on function public.opportunities_explore(text, text, text, text, boolean, boolean, timestamptz, integer) to authenticated;

-- One opportunity (a shared link): null when you can't see it or its publisher and you block each other.
create or replace function public.opportunity_get(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select public.opp_json(o) from public.opportunities o where o.id = p_id and not public.is_blocked(auth.uid(), o.created_by) $$;
revoke execute on function public.opportunity_get(uuid) from public, anon;
grant execute on function public.opportunity_get(uuid) to authenticated;

-- Everything you manage: your own posts and those of organisations where you are an owner or admin.
create or replace function public.my_opportunities(p_archived boolean default false) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(public.opp_json(o) order by o.created_at desc), '[]') from public.opportunities o
  where public.opportunity_manager(o.id) and ((o.status = 'archived') = coalesce(p_archived, false)) $$;
revoke execute on function public.my_opportunities(boolean) from public, anon;
grant execute on function public.my_opportunities(boolean) to authenticated;
