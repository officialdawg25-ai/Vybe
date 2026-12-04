-- 46: VYBE INDUSTRY: the industry network on top of Creator HQ (migration 45).
--
-- * organizations.industry_roles: what an organisation does in the industry (label, management, promoter, venue,
--   agency, brand, publisher, studio, media, festival). Owners and admins set it.
-- * industry_directory(...): creators whose creator page the viewer may see, filtered by discipline, city, what they
--   are open to and a name/headline search. It goes through creator_visible, so blocks and "followers / only me" hold.
-- * opportunities: gigs, collaborations, castings, commissions, jobs and open calls posted by an organisation (owner or
--   admin). Compensation is described in words by the poster; VYBE does not calculate or hold any money here.
-- * opportunity_applications: a creator (with Creator HQ on) applies once per opportunity with a message and up to six
--   of their own portfolio items. The applicant can withdraw; the organisation's owners and admins shortlist, decline or
--   accept through opportunity_review. Both sides are notified.
-- * career_credit_confirm now also tells the creator when a credit is confirmed.
--
-- Additive. Rollback: drop table public.opportunity_applications, public.opportunities; drop function
-- public.industry_directory, public.opportunity_apply, public.opportunity_review, public.opportunity_withdraw,
-- public.trg_opportunity_guard, opportunity_org, applied_to, portfolio_shared_with_me; drop policy portfolio_read_applied; alter table public.organizations drop column industry_roles; restore
-- notifications_type_check and career_credit_confirm from migrations 36 and 45.

-- ---------------------------------------------------------------- notification types
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed'));

-- ---------------------------------------------------------------- organisation industry roles
alter table public.organizations add column if not exists industry_roles text[] not null default '{}';
alter table public.organizations drop constraint if exists organizations_industry_roles;
alter table public.organizations add constraint organizations_industry_roles check (industry_roles <@ array['label', 'management', 'promoter', 'venue', 'agency', 'brand', 'publisher', 'studio', 'media', 'festival']::text[]);
grant update (industry_roles) on public.organizations to authenticated;

-- ---------------------------------------------------------------- directory
create or replace function public.industry_directory(p_discipline text default null, p_city text default null, p_open_to text default null,
  p_q text default null, p_limit integer default 30, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); q text := nullif(btrim(coalesce(p_q, '')), ''); city text := nullif(btrim(coalesce(p_city, '')), '');
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  return coalesce((
    select jsonb_agg(x.j order by x.at desc)
    from (
      select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path,
               'verified_until', p.verified_until, 'location', p.location, 'headline', c.headline, 'open_to', c.open_to,
               'disciplines', coalesce((select jsonb_agg(d.discipline order by d.is_primary desc, d.discipline) from public.creator_profile_disciplines d where d.user_id = c.user_id), '[]'::jsonb)) as j,
             c.updated_at as at
      from public.creator_profiles c
      join public.profiles p on p.id = c.user_id
      where c.user_id <> me
        and public.creator_visible(c.user_id, c.visibility)
        and (p_discipline is null or exists (select 1 from public.creator_profile_disciplines d where d.user_id = c.user_id and d.discipline = p_discipline))
        and (p_open_to is null or p_open_to = any (c.open_to))
        and (city is null or p.location ilike '%' || replace(replace(city, '%', ''), '_', '') || '%')
        and (q is null or p.display_name ilike '%' || replace(replace(q, '%', ''), '_', '') || '%' or p.username ilike '%' || replace(replace(q, '%', ''), '_', '') || '%'
             or c.headline ilike '%' || replace(replace(q, '%', ''), '_', '') || '%')
      order by c.updated_at desc
      limit least(greatest(coalesce(p_limit, 30), 1), 60) offset greatest(coalesce(p_offset, 0), 0)
    ) x), '[]'::jsonb);
end $$;
revoke execute on function public.industry_directory(text, text, text, text, integer, integer) from public, anon;
grant execute on function public.industry_directory(text, text, text, text, integer, integer) to authenticated;

-- ---------------------------------------------------------------- opportunities
create table if not exists public.opportunities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  kind text not null check (kind in ('gig', 'collaboration', 'casting', 'commission', 'job', 'open_call')),
  title text not null check (length(btrim(title)) between 3 and 120),
  description text not null check (length(btrim(description)) between 10 and 4000),
  disciplines text[] not null default '{}' check (cardinality(disciplines) <= 8),
  city text not null default '' check (length(city) <= 80),
  remote boolean not null default false,
  compensation text not null check (compensation in ('paid', 'unpaid', 'revenue_share', 'negotiable')),
  compensation_note text not null default '' check (length(compensation_note) <= 200),
  deadline timestamptz,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now()
);
create index if not exists opportunities_org_idx on public.opportunities (organization_id, created_at desc);
create index if not exists opportunities_open_idx on public.opportunities (status, created_at desc);
create index if not exists opportunities_created_by_idx on public.opportunities (created_by);
alter table public.opportunities enable row level security;

-- Disciplines must come from the list; only owners and admins post or change; the author is the caller.
create or replace function public.trg_opportunity_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and coalesce(public.org_role(new.organization_id), '') not in ('owner', 'admin') then
    raise exception 'Only the organisation''s owners and admins can post opportunities' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(new.disciplines) s where not exists (select 1 from public.creator_disciplines d where d.slug = s)) then
    raise exception 'Unknown discipline' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' and new.deadline is not null and new.deadline < now() then
    raise exception 'The deadline is in the past' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.trg_opportunity_guard() from public, anon, authenticated;
drop trigger if exists opportunity_guard on public.opportunities;
create trigger opportunity_guard before insert or update on public.opportunities for each row execute function public.trg_opportunity_guard();

drop policy if exists opportunities_write on public.opportunities;
create policy opportunities_write on public.opportunities for all to authenticated
  using (public.org_role(organization_id) in ('owner', 'admin')) with check (public.org_role(organization_id) in ('owner', 'admin') and created_by = (select auth.uid()));
revoke all on public.opportunities from anon, authenticated;
grant select, delete on public.opportunities to authenticated;
grant insert (organization_id, created_by, kind, title, description, disciplines, city, remote, compensation, compensation_note, deadline),
      update (kind, title, description, disciplines, city, remote, compensation, compensation_note, deadline, status) on public.opportunities to authenticated;

-- ---------------------------------------------------------------- applications
create table if not exists public.opportunity_applications (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  applicant uuid not null references public.creator_profiles(user_id) on delete cascade,
  message text not null check (length(btrim(message)) between 10 and 2000),
  portfolio_items uuid[] not null default '{}' check (cardinality(portfolio_items) <= 6),
  status text not null default 'submitted' check (status in ('submitted', 'shortlisted', 'declined', 'accepted', 'withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (opportunity_id, applicant)
);
create index if not exists opportunity_applications_applicant_idx on public.opportunity_applications (applicant, created_at desc);
alter table public.opportunity_applications enable row level security;
-- Row-security helpers (definer, so the two tables' rules don't look each other up recursively).
create or replace function public.opportunity_org(p_opportunity uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select organization_id from public.opportunities where id = p_opportunity $$;
create or replace function public.applied_to(p_opportunity uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.opportunity_applications a where a.opportunity_id = p_opportunity and a.applicant = auth.uid()) $$;
create or replace function public.portfolio_shared_with_me(p_item uuid, p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.opportunity_applications a join public.opportunities o on o.id = a.opportunity_id
                 where a.applicant = p_owner and p_item = any (a.portfolio_items) and a.status <> 'withdrawn'
                   and public.org_role(o.organization_id) in ('owner', 'admin')) $$;
revoke execute on function public.opportunity_org(uuid), public.applied_to(uuid), public.portfolio_shared_with_me(uuid, uuid) from public, anon;
grant execute on function public.opportunity_org(uuid), public.applied_to(uuid), public.portfolio_shared_with_me(uuid, uuid) to authenticated;

drop policy if exists applications_read on public.opportunity_applications;
create policy applications_read on public.opportunity_applications for select to authenticated
  using (applicant = (select auth.uid())
         or public.org_role(public.opportunity_org(opportunity_id)) in ('owner', 'admin'));
drop policy if exists opportunities_read on public.opportunities;
create policy opportunities_read on public.opportunities for select to authenticated
  using (status = 'open' or public.org_role(organization_id) is not null or public.applied_to(id));
revoke all on public.opportunity_applications from anon, authenticated;
grant select on public.opportunity_applications to authenticated;   -- written only through the functions below

-- An organisation reviewing an application may see the portfolio items attached to it, even ones the creator keeps to
-- followers (never "only me").
drop policy if exists portfolio_read_applied on public.portfolio_items;
create policy portfolio_read_applied on public.portfolio_items for select to authenticated
  using (visibility <> 'private' and public.portfolio_shared_with_me(id, user_id));

create or replace function public.opportunity_apply(p_opportunity uuid, p_message text, p_items uuid[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o public.opportunities; v_id uuid; m uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not exists (select 1 from public.creator_profiles where user_id = me) then raise exception 'Turn on Creator HQ to apply' using errcode = '42501'; end if;
  select * into o from public.opportunities where opportunities.id = p_opportunity;
  if o.id is null or o.status <> 'open' or (o.deadline is not null and o.deadline < now()) then raise exception 'This opportunity is closed' using errcode = '22023'; end if;
  if public.org_role(o.organization_id) is not null then raise exception 'You can''t apply to your own organisation' using errcode = '42501'; end if;
  if exists (select 1 from public.organization_members om where om.organization_id = o.organization_id and om.status = 'active' and public.is_blocked(me, om.user_id)) then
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
  for m in select om.user_id from public.organization_members om where om.organization_id = o.organization_id and om.status = 'active' and om.role in ('owner', 'admin') loop
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (m, 'opportunity_application', me, 'opportunity', o.id, 'opp-app:' || v_id) on conflict (user_id, dedupe_key) do nothing;
  end loop;
  return v_id;
end $$;
revoke execute on function public.opportunity_apply(uuid, text, uuid[]) from public, anon;
grant execute on function public.opportunity_apply(uuid, text, uuid[]) to authenticated;

create or replace function public.opportunity_withdraw(p_application uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.opportunity_applications set status = 'withdrawn', updated_at = now()
   where id = p_application and applicant = auth.uid() and status in ('submitted', 'shortlisted');
  if not found then raise exception 'Nothing to withdraw' using errcode = '22023'; end if;
end $$;
revoke execute on function public.opportunity_withdraw(uuid) from public, anon;
grant execute on function public.opportunity_withdraw(uuid) to authenticated;

create or replace function public.opportunity_review(p_application uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.opportunity_applications; org uuid;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_status not in ('shortlisted', 'declined', 'accepted') then raise exception 'Unknown decision' using errcode = '22023'; end if;
  select * into a from public.opportunity_applications where id = p_application;
  select organization_id into org from public.opportunities where id = a.opportunity_id;
  if a.id is null or coalesce(public.org_role(org), '') not in ('owner', 'admin') then raise exception 'Only the organisation''s owners and admins can review' using errcode = '42501'; end if;
  if a.status = 'withdrawn' then raise exception 'The creator withdrew this application' using errcode = '22023'; end if;
  update public.opportunity_applications set status = p_status, updated_at = now() where id = p_application;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  values (a.applicant, 'application_update', auth.uid(), 'opportunity', a.opportunity_id, 'opp-review:' || a.id || ':' || p_status)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke execute on function public.opportunity_review(uuid, text) from public, anon;
grant execute on function public.opportunity_review(uuid, text) to authenticated;

-- ---------------------------------------------------------------- credit confirmation notifies the creator
create or replace function public.career_credit_confirm(p_credit uuid, p_confirm boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); org uuid; owner uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select organization_id, user_id into org, owner from public.career_credits where id = p_credit;
  if org is null or coalesce(public.org_role(org), '') not in ('owner', 'admin') then
    raise exception 'Only the organisation named on this credit can confirm it' using errcode = '42501';
  end if;
  update public.career_credits
     set confirmed_at = case when p_confirm then now() end, confirmed_by = case when p_confirm then me end
   where id = p_credit;
  if p_confirm then
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (owner, 'credit_confirmed', me, 'organization', org, 'credit:' || p_credit) on conflict (user_id, dedupe_key) do nothing;
  end if;
end $$;
revoke execute on function public.career_credit_confirm(uuid, boolean) from public, anon;
grant execute on function public.career_credit_confirm(uuid, boolean) to authenticated;
