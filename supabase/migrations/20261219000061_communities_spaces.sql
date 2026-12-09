-- VYBE Communities, phases 1–2: roles, membership through the database, Spaces, discussions. Additive and re-runnable.
--
-- 1. Eight roles (owner, admin, manager, moderator, host, contributor, member, guest), with statuses active, pending,
--    invited and banned. Membership is no longer written straight to the table: join, request, approve, invite, change a
--    role, remove, ban, leave, transfer ownership and staff recovery all go through functions with an explicit
--    hierarchy, and each one writes audit_log. This closes the hole where a moderator could demote or remove an admin
--    (migration 1's cm_manage / cm_leave_or_remove policies).
-- 2. Spaces: separate places inside a community (live, discussion, collaboration, learning, event or project), open to
--    every member or restricted to the people added. Per-space roles (admin, moderator, host, contributor, member):
--    authority in one Space gives nothing in another. Creating a Space creates no live room or any other resource.
-- 3. Discussions reuse posts, comments, reactions and reports: posts.space_id, plus announcements and pins. Posts in a
--    Space are visible only to people with access to that Space (can_view_post gains that clause). Unread state is one
--    row per person per Space, written only when the Space is opened.
-- 4. Reads for the new screens (explore with server-side counts, my communities, activities, community home, member
--    directory with keyset paging, space page, audit trail).
--
-- Rollback (not destructive to other data): drop the functions created here; drop table space_reads, space_members,
-- community_spaces (after: alter table posts drop column space_id, announcement, pinned_at); restore migration 1's
-- community_members policies/grants and checks, can_view_post, posts_delete, the member_notify trigger, and migration
-- 59's notifications_type_check.

-- ---------------------------------------------------------------- roles and statuses
alter table public.community_members drop constraint if exists community_members_role_check;
alter table public.community_members add constraint community_members_role_check
  check (role in ('owner', 'admin', 'manager', 'moderator', 'host', 'contributor', 'member', 'guest'));
alter table public.community_members drop constraint if exists community_members_status_check;
alter table public.community_members add constraint community_members_status_check check (status in ('active', 'pending', 'invited', 'banned'));
alter table public.community_members add column if not exists invited_by uuid references public.profiles(id) on delete set null;
alter table public.community_members add column if not exists updated_at timestamptz not null default now();
alter table public.community_members add column if not exists notify text not null default 'all' check (notify in ('all', 'highlights', 'mute'));
create index if not exists community_members_dir_idx on public.community_members (community_id, status, role);
create unique index if not exists community_members_one_owner on public.community_members (community_id) where role = 'owner';
create index if not exists audit_log_entity_idx on public.audit_log (entity_type, entity_id, created_at desc);

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement'));

-- Rank decides who may act on whom: you act only on people ranked below you, and never give a role above your own.
create or replace function public.community_rank(r text) returns integer
language sql immutable set search_path = '' as $$
  select case r when 'owner' then 100 when 'admin' then 80 when 'manager' then 60 when 'moderator' then 50 when 'host' then 40
                when 'contributor' then 30 when 'member' then 20 when 'guest' then 10 else 0 end $$;

-- Guests are in the community only for the Spaces they were added to.
create or replace function public.is_community_member(cid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.community_role(cid) <> 'guest', false) $$;

-- What the caller may do in a community (the app shows controls from this; every write checks again).
create or replace function public.community_perms(cid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'role', r, 'manage', r in ('owner', 'admin'), 'roles', r in ('owner', 'admin'), 'billing', r = 'owner',
    'moderate', r in ('owner', 'admin', 'moderator'), 'invite', r in ('owner', 'admin', 'manager', 'moderator'),
    'host', r in ('owner', 'admin', 'manager', 'host'),
    'post', r is not null and r <> 'guest' and (c.post_policy = 'members' or r in ('owner', 'admin', 'moderator')),
    'announce', r in ('owner', 'admin', 'moderator'))
  from public.communities c, lateral (select coalesce(public.community_role(c.id), '') r) x where c.id = cid $$;

revoke execute on function public.community_perms(uuid) from public, anon;
grant execute on function public.community_perms(uuid) to authenticated;

-- Members are listed to members (and, for public communities, to everyone); requests, invites and bans to moderators.
drop policy if exists cm_select on public.community_members;
create policy cm_select on public.community_members for select to authenticated using (
  user_id = (select auth.uid())
  or (status = 'active' and (public.is_community_member(community_id) or public.community_is_public(community_id)))
  or public.can_moderate_community(community_id));
drop policy if exists cm_join on public.community_members;
drop policy if exists cm_manage on public.community_members;
drop policy if exists cm_leave_or_remove on public.community_members;
revoke insert, update, delete on public.community_members from authenticated, anon;
drop trigger if exists member_notify on public.community_members;   -- the functions below notify instead

create or replace function public.community_log(p_community uuid, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), p_action, 'community', p_community, coalesce(p_detail, '{}')) $$;
revoke execute on function public.community_log(uuid, text, jsonb) from public, anon, authenticated;

-- Tell the people who run a community (owner and admins; moderators too for join requests).
create or replace function public.community_notify_staff(p_community uuid, p_type text, p_actor uuid, p_key text, p_with_mods boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select m.user_id from public.community_members m where m.community_id = p_community and m.status = 'active'
             and (m.role in ('owner', 'admin') or (p_with_mods and m.role = 'moderator')) limit 20 loop
    perform public.notify(u, p_type, p_actor, 'community', p_community, p_key || ':' || u);
  end loop;
end $$;
revoke execute on function public.community_notify_staff(uuid, text, uuid, text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------- membership
create or replace function public.community_join(p_community uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.communities; m public.community_members;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into c from public.communities where id = p_community;
  if c.id is null or public.is_blocked(me, c.created_by) then raise exception 'This community isn''t available' using errcode = '42501'; end if;
  select * into m from public.community_members where community_id = c.id and user_id = me;
  if m.status = 'active' then return 'active'; end if;
  if m.status = 'pending' then return 'pending'; end if;
  if m.status = 'banned' then raise exception 'You can''t join this community' using errcode = '42501'; end if;
  if m.status = 'invited' then
    update public.community_members set status = 'active', updated_at = now() where community_id = c.id and user_id = me;
    perform public.community_notify_staff(c.id, 'community_join', me, 'cj:' || c.id || ':' || me);
    perform public.community_log(c.id, 'community.invite_accepted', jsonb_build_object('user', me, 'role', m.role));
    return 'active';
  end if;
  if c.visibility = 'public' then
    insert into public.community_members (community_id, user_id, role, status) values (c.id, me, 'member', 'active');
    perform public.community_notify_staff(c.id, 'community_join', me, 'cj:' || c.id || ':' || me);
    return 'active';
  end if;
  insert into public.community_members (community_id, user_id, role, status) values (c.id, me, 'member', 'pending');
  perform public.community_notify_staff(c.id, 'community_request', me, 'cr:' || c.id || ':' || me || ':' || to_char(now(), 'YYYYMMDD'), true);
  return 'pending';
end $$;

create or replace function public.community_leave(p_community uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); m public.community_members;
begin
  select * into m from public.community_members where community_id = p_community and user_id = me;
  if m.user_id is null then return; end if;
  if m.role = 'owner' then raise exception 'Hand the community to an admin before you leave' using errcode = '22023'; end if;
  if m.status = 'banned' then raise exception 'You were removed from this community' using errcode = '42501'; end if;
  delete from public.space_members s using public.community_spaces sp where sp.id = s.space_id and sp.community_id = p_community and s.user_id = me;
  delete from public.community_members where community_id = p_community and user_id = me;
  if m.status = 'active' then perform public.community_log(p_community, 'community.left', jsonb_build_object('user', me, 'role', m.role)); end if;
end $$;

create or replace function public.community_decide(p_community uuid, p_user uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.community_members;
begin
  if not public.can_moderate_community(p_community) then raise exception 'Only owners, admins and moderators decide requests' using errcode = '42501'; end if;
  select * into m from public.community_members where community_id = p_community and user_id = p_user;
  if m.status is distinct from 'pending' then raise exception 'There is no request to decide' using errcode = '22023'; end if;
  if p_approve then
    update public.community_members set status = 'active', updated_at = now() where community_id = p_community and user_id = p_user;
    perform public.notify(p_user, 'community_approved', auth.uid(), 'community', p_community, 'ca:' || p_community || ':' || p_user);
  else
    delete from public.community_members where community_id = p_community and user_id = p_user;
  end if;
  perform public.community_log(p_community, case when p_approve then 'community.request_approved' else 'community.request_declined' end, jsonb_build_object('user', p_user));
end $$;

create or replace function public.community_invite(p_community uuid, p_user uuid, p_role text default 'member') returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); mine text := public.community_role(p_community); m public.community_members;
begin
  if coalesce(mine, '') not in ('owner', 'admin', 'manager', 'moderator') then raise exception 'You can''t invite people to this community' using errcode = '42501'; end if;
  if p_role not in ('admin', 'manager', 'moderator', 'host', 'contributor', 'member', 'guest') then raise exception 'Unknown role' using errcode = '22023'; end if;
  if p_role not in ('member', 'guest') and mine not in ('owner', 'admin') then raise exception 'Only owners and admins invite people into a role' using errcode = '42501'; end if;
  if public.community_rank(p_role) >= public.community_rank(mine) then raise exception 'You can''t give a role equal to or above your own' using errcode = '42501'; end if;
  if p_user = me or public.is_blocked(me, p_user) then raise exception 'You can''t invite this person' using errcode = '42501'; end if;
  select * into m from public.community_members where community_id = p_community and user_id = p_user;
  if m.status = 'active' then raise exception 'Already a member' using errcode = '23505'; end if;
  if m.status = 'banned' then raise exception 'This person was removed from the community. Lift the ban first.' using errcode = '22023'; end if;
  insert into public.community_members (community_id, user_id, role, status, invited_by) values (p_community, p_user, p_role, 'invited', me)
  on conflict (community_id, user_id) do update set role = excluded.role, status = 'invited', invited_by = me, updated_at = now();
  perform public.notify(p_user, 'community_invite', me, 'community', p_community, 'ci:' || p_community || ':' || p_user || ':' || to_char(now(), 'YYYYMMDD'));
  perform public.community_log(p_community, 'community.invited', jsonb_build_object('user', p_user, 'role', p_role));
end $$;

create or replace function public.community_set_role(p_community uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare mine text := public.community_role(p_community); m public.community_members;
begin
  if coalesce(mine, '') not in ('owner', 'admin') then raise exception 'Only owners and admins change roles' using errcode = '42501'; end if;
  if p_role not in ('admin', 'manager', 'moderator', 'host', 'contributor', 'member', 'guest') then raise exception 'Unknown role' using errcode = '22023'; end if;
  select * into m from public.community_members where community_id = p_community and user_id = p_user;
  if m.status is distinct from 'active' then raise exception 'Only active members have a role to change' using errcode = '22023'; end if;
  if public.community_rank(m.role) >= public.community_rank(mine) or public.community_rank(p_role) >= public.community_rank(mine) then
    raise exception 'You can only change the roles of people below you, to roles below your own' using errcode = '42501';
  end if;
  if m.role = p_role then return; end if;
  update public.community_members set role = p_role, updated_at = now() where community_id = p_community and user_id = p_user;
  perform public.notify(p_user, 'community_role', auth.uid(), 'community', p_community, 'crole:' || p_community || ':' || p_user || ':' || p_role);
  perform public.community_log(p_community, 'community.role_changed', jsonb_build_object('user', p_user, 'from', m.role, 'to', p_role));
end $$;

create or replace function public.community_remove(p_community uuid, p_user uuid, p_ban boolean default false, p_reason text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare mine text := public.community_role(p_community); m public.community_members;
begin
  if coalesce(mine, '') not in ('owner', 'admin', 'moderator') then raise exception 'Only owners, admins and moderators remove members' using errcode = '42501'; end if;
  select * into m from public.community_members where community_id = p_community and user_id = p_user;
  if m.user_id is null then raise exception 'Not in this community' using errcode = '22023'; end if;
  if m.user_id = auth.uid() then raise exception 'Use Leave to leave' using errcode = '22023'; end if;
  if public.community_rank(m.role) >= public.community_rank(mine) then raise exception 'You can only remove people ranked below you' using errcode = '42501'; end if;
  delete from public.space_members s using public.community_spaces sp where sp.id = s.space_id and sp.community_id = p_community and s.user_id = p_user;
  if p_ban then
    update public.community_members set status = 'banned', role = 'member', updated_at = now() where community_id = p_community and user_id = p_user;
  else
    delete from public.community_members where community_id = p_community and user_id = p_user;
  end if;
  perform public.community_log(p_community, case when p_ban then 'community.banned' else 'community.removed' end,
    jsonb_build_object('user', p_user, 'role', m.role, 'status', m.status, 'reason', left(coalesce(p_reason, ''), 500)));
end $$;

create or replace function public.community_unban(p_community uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.community_role(p_community), '') not in ('owner', 'admin') then raise exception 'Only owners and admins lift bans' using errcode = '42501'; end if;
  delete from public.community_members where community_id = p_community and user_id = p_user and status = 'banned';
  if found then perform public.community_log(p_community, 'community.unbanned', jsonb_build_object('user', p_user)); end if;
end $$;

-- The owner hands the community to an active admin and becomes an admin.
create or replace function public.community_transfer(p_community uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if not exists (select 1 from public.community_members where community_id = p_community and user_id = me and role = 'owner' and status = 'active') then
    raise exception 'Only the owner can hand over the community' using errcode = '42501';
  end if;
  if not exists (select 1 from public.community_members where community_id = p_community and user_id = p_user and role = 'admin' and status = 'active') then
    raise exception 'Make them an admin first: ownership goes to an active admin' using errcode = '22023';
  end if;
  update public.community_members set role = 'admin', updated_at = now() where community_id = p_community and user_id = me;
  update public.community_members set role = 'owner', updated_at = now() where community_id = p_community and user_id = p_user;
  update public.communities set created_by = p_user where id = p_community;
  perform public.notify(p_user, 'community_role', me, 'community', p_community, 'crole:' || p_community || ':' || p_user || ':owner');
  perform public.community_log(p_community, 'community.ownership_transferred', jsonb_build_object('from', me, 'to', p_user));
end $$;

-- VYBE staff recovery when an owner is gone: an active member becomes owner (the old owner, if any, becomes admin).
create or replace function public.community_recover(p_community uuid, p_user uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare old uuid;
begin
  if not public.is_admin() then raise exception 'VYBE staff only' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Say why (at least 10 characters)' using errcode = '22023'; end if;
  if not exists (select 1 from public.community_members where community_id = p_community and user_id = p_user and status = 'active') then
    raise exception 'The new owner must be an active member' using errcode = '22023';
  end if;
  select user_id into old from public.community_members where community_id = p_community and role = 'owner';
  update public.community_members set role = 'admin', updated_at = now() where community_id = p_community and role = 'owner';
  update public.community_members set role = 'owner', updated_at = now() where community_id = p_community and user_id = p_user;
  update public.communities set created_by = p_user where id = p_community;
  perform public.community_log(p_community, 'community.ownership_recovered', jsonb_build_object('from', old, 'to', p_user, 'reason', left(p_reason, 500)));
end $$;

create or replace function public.community_set_notify(p_community uuid, p_level text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_level not in ('all', 'highlights', 'mute') then raise exception 'Choose all, highlights or mute' using errcode = '22023'; end if;
  update public.community_members set notify = p_level, updated_at = now() where community_id = p_community and user_id = auth.uid() and status = 'active';
  if not found then raise exception 'Join first' using errcode = '22023'; end if;
end $$;

revoke execute on function public.community_join(uuid), public.community_leave(uuid), public.community_decide(uuid, uuid, boolean),
  public.community_invite(uuid, uuid, text), public.community_set_role(uuid, uuid, text), public.community_remove(uuid, uuid, boolean, text),
  public.community_unban(uuid, uuid), public.community_transfer(uuid, uuid), public.community_recover(uuid, uuid, text),
  public.community_set_notify(uuid, text) from public, anon;
grant execute on function public.community_join(uuid), public.community_leave(uuid), public.community_decide(uuid, uuid, boolean),
  public.community_invite(uuid, uuid, text), public.community_set_role(uuid, uuid, text), public.community_remove(uuid, uuid, boolean, text),
  public.community_unban(uuid, uuid), public.community_transfer(uuid, uuid), public.community_recover(uuid, uuid, text),
  public.community_set_notify(uuid, text) to authenticated;

-- ---------------------------------------------------------------- spaces
create table if not exists public.community_spaces (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  description text not null default '' check (char_length(description) <= 500),
  purpose text not null default '' check (char_length(purpose) <= 300),
  kind text not null check (kind in ('live', 'discussion', 'collaboration', 'learning', 'event', 'project')),
  access text not null default 'open' check (access in ('open', 'restricted')),
  position integer not null default 0 check (position between 0 and 1000),
  participant_limit integer check (participant_limit is null or participant_limit between 2 and 500),
  created_by uuid references public.profiles(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists community_spaces_name_uidx on public.community_spaces (community_id, lower(btrim(name)));
create index if not exists community_spaces_list_idx on public.community_spaces (community_id, archived_at, position);

create table if not exists public.space_members (
  space_id uuid not null references public.community_spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('admin', 'moderator', 'host', 'contributor', 'member')),
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index if not exists space_members_user_idx on public.space_members (user_id);

create table if not exists public.space_reads (
  space_id uuid not null references public.community_spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (space_id, user_id)
);

-- The caller's role in a Space: community owners and admins run every Space; otherwise the role they were given there;
-- otherwise, in an open Space, community members (not guests) are members. Archived Spaces stay readable.
create or replace function public.space_role(p_space uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when x.c_role in ('owner', 'admin') then 'admin'
              when x.c_role is not null and sm.role is not null then sm.role
              when s.access = 'open' and x.c_role is not null and x.c_role <> 'guest' then 'member' end
  from public.community_spaces s
  cross join lateral (select public.community_role(s.community_id) c_role) x
  left join public.space_members sm on sm.space_id = s.id and sm.user_id = auth.uid()
  where s.id = p_space $$;
revoke execute on function public.space_role(uuid) from public, anon;
grant execute on function public.space_role(uuid) to authenticated;

alter table public.community_spaces enable row level security;
drop policy if exists community_spaces_read on public.community_spaces;
create policy community_spaces_read on public.community_spaces for select to authenticated using (
  public.space_role(id) is not null
  or (access = 'open' and archived_at is null and (public.community_is_public(community_id) or public.is_community_member(community_id))));
revoke all on public.community_spaces from anon, authenticated;
grant select on public.community_spaces to authenticated;

alter table public.space_members enable row level security;
drop policy if exists space_members_read on public.space_members;
create policy space_members_read on public.space_members for select to authenticated using (user_id = (select auth.uid()) or public.space_role(space_id) is not null);
revoke all on public.space_members from anon, authenticated;
grant select on public.space_members to authenticated;

alter table public.space_reads enable row level security;
drop policy if exists space_reads_own on public.space_reads;
create policy space_reads_own on public.space_reads for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.space_reads from anon, authenticated;
grant select on public.space_reads to authenticated;

create or replace function public.space_create(p_community uuid, p_name text, p_kind text, p_description text default '', p_purpose text default '',
  p_access text default 'open', p_limit integer default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if coalesce(public.community_role(p_community), '') not in ('owner', 'admin') then raise exception 'Only owners and admins create Spaces' using errcode = '42501'; end if;
  -- Free-tier cap, until community plans (phase 8) make it a plan limit.
  if (select count(*) from public.community_spaces where community_id = p_community and archived_at is null) >= 30 then
    raise exception 'A community can have 30 open Spaces. Archive one first.' using errcode = '53400';
  end if;
  if exists (select 1 from public.community_spaces where community_id = p_community and lower(btrim(name)) = lower(btrim(p_name))) then
    raise exception 'There is already a Space with that name' using errcode = '23505';
  end if;
  insert into public.community_spaces (community_id, name, kind, description, purpose, access, participant_limit, created_by, position)
  values (p_community, btrim(p_name), p_kind, coalesce(p_description, ''), coalesce(p_purpose, ''), coalesce(p_access, 'open'), p_limit, auth.uid(),
          coalesce((select max(position) + 1 from public.community_spaces where community_id = p_community), 0))
  returning id into v_id;
  perform public.community_log(p_community, 'space.created', jsonb_build_object('space', v_id, 'name', btrim(p_name), 'kind', p_kind, 'access', p_access));
  return v_id;
end $$;

create or replace function public.space_update(p_space uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces;
begin
  select * into s from public.community_spaces where id = p_space;
  if s.id is null or public.space_role(s.id) is distinct from 'admin' then raise exception 'Only this Space''s admins change it' using errcode = '42501'; end if;
  if p_patch ? 'access' and coalesce(public.community_role(s.community_id), '') not in ('owner', 'admin') then
    raise exception 'Only community owners and admins change who can enter a Space' using errcode = '42501';
  end if;
  update public.community_spaces set
    name = coalesce(nullif(btrim(p_patch ->> 'name'), ''), name),
    description = coalesce(p_patch ->> 'description', description),
    purpose = coalesce(p_patch ->> 'purpose', purpose),
    kind = coalesce(p_patch ->> 'kind', kind),
    access = coalesce(p_patch ->> 'access', access),
    position = coalesce((p_patch ->> 'position')::integer, position),
    participant_limit = case when p_patch ? 'participant_limit' then (p_patch ->> 'participant_limit')::integer else participant_limit end,
    updated_at = now()
  where id = s.id;
  perform public.community_log(s.community_id, 'space.updated', jsonb_build_object('space', s.id, 'patch', p_patch));
end $$;

create or replace function public.space_archive(p_space uuid, p_archived boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces;
begin
  select * into s from public.community_spaces where id = p_space;
  if s.id is null or public.space_role(s.id) is distinct from 'admin' then raise exception 'Only this Space''s admins archive it' using errcode = '42501'; end if;
  if not p_archived and (select count(*) from public.community_spaces where community_id = s.community_id and archived_at is null) >= 30 then
    raise exception 'A community can have 30 open Spaces. Archive another one first.' using errcode = '53400';
  end if;
  update public.community_spaces set archived_at = case when p_archived then coalesce(archived_at, now()) end, updated_at = now() where id = s.id;
  perform public.community_log(s.community_id, case when p_archived then 'space.archived' else 'space.restored' end, jsonb_build_object('space', s.id, 'name', s.name));
end $$;

-- Deleting is for empty Spaces only; a Space with posts is archived (its discussions are kept).
create or replace function public.space_delete(p_space uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces; n integer;
begin
  select * into s from public.community_spaces where id = p_space;
  if s.id is null or coalesce(public.community_role(s.community_id), '') not in ('owner', 'admin') then raise exception 'Only owners and admins delete Spaces' using errcode = '42501'; end if;
  select count(*) into n from public.posts where space_id = s.id;
  if n > 0 then raise exception 'This Space has % posts. Archive it instead to keep them.', n using errcode = '22023'; end if;
  delete from public.community_spaces where id = s.id;
  perform public.community_log(s.community_id, 'space.deleted', jsonb_build_object('space', s.id, 'name', s.name));
end $$;

-- Give someone a role in one Space (or take it away with null). Space admins assign below admin; only community owners
-- and admins make Space admins (this is how a manager is put in charge of particular Spaces).
create or replace function public.space_set_member(p_space uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces; cr text;
begin
  select * into s from public.community_spaces where id = p_space;
  if s.id is null or public.space_role(s.id) is distinct from 'admin' then raise exception 'Only this Space''s admins choose its people' using errcode = '42501'; end if;
  if p_role is not null and p_role not in ('admin', 'moderator', 'host', 'contributor', 'member') then raise exception 'Unknown role' using errcode = '22023'; end if;
  if p_role = 'admin' and coalesce(public.community_role(s.community_id), '') not in ('owner', 'admin') then
    raise exception 'Only community owners and admins make Space admins' using errcode = '42501';
  end if;
  select m.role into cr from public.community_members m where m.community_id = s.community_id and m.user_id = p_user and m.status = 'active';
  if cr is null then raise exception 'They need to be in the community first' using errcode = '22023'; end if;
  if cr in ('owner', 'admin') then raise exception 'Community owners and admins already run every Space' using errcode = '22023'; end if;
  if p_role is null then
    delete from public.space_members where space_id = s.id and user_id = p_user;
  else
    insert into public.space_members (space_id, user_id, role, added_by) values (s.id, p_user, p_role, auth.uid())
    on conflict (space_id, user_id) do update set role = excluded.role, added_by = excluded.added_by;
  end if;
  perform public.community_log(s.community_id, 'space.member_set', jsonb_build_object('space', s.id, 'user', p_user, 'role', p_role));
end $$;

create or replace function public.space_mark_read(p_space uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.space_role(p_space) is null then return; end if;
  insert into public.space_reads (space_id, user_id, last_read_at) values (p_space, auth.uid(), now())
  on conflict (space_id, user_id) do update set last_read_at = now();
end $$;

revoke execute on function public.space_create(uuid, text, text, text, text, text, integer), public.space_update(uuid, jsonb), public.space_archive(uuid, boolean),
  public.space_delete(uuid), public.space_set_member(uuid, uuid, text), public.space_mark_read(uuid) from public, anon;
grant execute on function public.space_create(uuid, text, text, text, text, text, integer), public.space_update(uuid, jsonb), public.space_archive(uuid, boolean),
  public.space_delete(uuid), public.space_set_member(uuid, uuid, text), public.space_mark_read(uuid) to authenticated;

-- ---------------------------------------------------------------- discussions on posts
alter table public.posts add column if not exists space_id uuid references public.community_spaces(id) on delete restrict;
alter table public.posts add column if not exists announcement boolean not null default false;
alter table public.posts add column if not exists pinned_at timestamptz;
create index if not exists posts_space_idx on public.posts (space_id, created_at desc, id desc) where space_id is not null;
create index if not exists posts_announcement_idx on public.posts (community_id, created_at desc) where announcement;

create or replace function public.trg_post_space() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.community_spaces; r text;
begin
  if tg_op = 'UPDATE' then
    if old.space_id is not null then new.visibility := old.visibility; end if;     -- a Space post never becomes public
    return new;
  end if;
  if coalesce(current_setting('vybe.pin_rpc', true), '') <> 'on' then new.pinned_at := null; end if;
  if new.space_id is not null then
    select * into s from public.community_spaces where id = new.space_id;
    if s.id is null then raise exception 'That Space doesn''t exist' using errcode = '22023'; end if;
    if s.archived_at is not null then raise exception 'This Space is archived' using errcode = '22023'; end if;
    r := public.space_role(s.id);
    if r is null then raise exception 'You''re not in this Space' using errcode = '42501'; end if;
    new.community_id := s.community_id;
    new.visibility := 'community';
    -- the community's "only admins post" setting applies in its Spaces too (Space admins and moderators may post)
    if exists (select 1 from public.communities c where c.id = s.community_id and c.post_policy = 'admins')
       and r not in ('admin', 'moderator') and not public.can_moderate_community(s.community_id) then
      raise exception 'Only this community''s admins can post here' using errcode = '42501';
    end if;
  end if;
  if new.announcement then
    if new.community_id is null then raise exception 'Announcements belong to a community' using errcode = '22023'; end if;
    if not ((new.space_id is null and public.can_moderate_community(new.community_id)) or (new.space_id is not null and r in ('admin', 'moderator'))) then
      raise exception 'Only admins and moderators post announcements' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_post_space() from public, anon, authenticated;
drop trigger if exists post_space on public.posts;
create trigger post_space before insert or update of visibility on public.posts for each row execute function public.trg_post_space();

-- Announcements reach members who haven't muted the community (at most 2000 per announcement; the rest see it in the app).
create or replace function public.trg_post_announce() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select m.user_id from public.community_members m
           where m.community_id = new.community_id and m.status = 'active' and m.notify <> 'mute' and m.user_id <> new.author
             and (new.space_id is null or exists (select 1 from public.community_spaces s where s.id = new.space_id and (s.access = 'open' or m.role in ('owner', 'admin')
                  or exists (select 1 from public.space_members sm where sm.space_id = s.id and sm.user_id = m.user_id))))
             and (new.space_id is not null or m.role <> 'guest')
           order by m.created_at desc limit 2000 loop
    perform public.notify(u, 'community_announcement', new.author, 'post', new.id, 'cann:' || new.id || ':' || u);
  end loop;
  return new;
end $$;
revoke execute on function public.trg_post_announce() from public, anon, authenticated;
drop trigger if exists post_announce on public.posts;
create trigger post_announce after insert on public.posts for each row when (new.announcement) execute function public.trg_post_announce();

create or replace function public.can_view_post(p public.posts) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.author = auth.uid() or (
    not public.is_blocked(auth.uid(), p.author) and (
      case when p.space_id is not null then public.space_role(p.space_id) is not null
      else p.visibility = 'public'
        or (p.visibility = 'friends' and public.are_friends(auth.uid(), p.author))
        or (p.visibility = 'community' and public.is_community_member(p.community_id)) end));
$$;

drop policy if exists posts_delete on public.posts;
create policy posts_delete on public.posts for delete to authenticated using (
  author = auth.uid()
  or (community_id is not null and public.can_moderate_community(community_id))
  or (space_id is not null and public.space_role(space_id) in ('admin', 'moderator')));

create or replace function public.post_pin(p_post uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  select * into p from public.posts where id = p_post;
  if p.id is null or p.community_id is null then raise exception 'Only community posts can be pinned' using errcode = '22023'; end if;
  if not ((p.space_id is null and public.can_moderate_community(p.community_id)) or (p.space_id is not null and public.space_role(p.space_id) in ('admin', 'moderator'))) then
    raise exception 'Only admins and moderators pin posts' using errcode = '42501';
  end if;
  if p_on and (select count(*) from public.posts where community_id = p.community_id and space_id is not distinct from p.space_id and pinned_at is not null) >= 5 then
    raise exception 'Up to 5 pinned posts. Unpin one first.' using errcode = '53400';
  end if;
  update public.posts set pinned_at = case when p_on then now() end where id = p.id;
  perform public.community_log(p.community_id, case when p_on then 'post.pinned' else 'post.unpinned' end, jsonb_build_object('post', p.id, 'space', p.space_id));
end $$;
revoke execute on function public.post_pin(uuid, boolean) from public, anon;
grant execute on function public.post_pin(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------- reads
create or replace function public.community_card(c public.communities) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'cover_path', c.cover_path, 'avatar_path', c.avatar_path,
    'topics', c.topics, 'visibility', c.visibility, 'created_at', c.created_at,
    'organization', (select jsonb_build_object('name', o.name, 'slug', o.slug, 'verified', o.verified_at is not null) from public.organizations o where o.id = c.organization_id),
    'members', (select count(*) from public.community_members m where m.community_id = c.id and m.status = 'active' and m.role <> 'guest'),
    'posts_14d', (select count(*) from public.posts p where p.community_id = c.id and p.space_id is null and p.created_at > now() - interval '14 days'
                    and (c.visibility = 'public' or public.is_community_member(c.id))),
    'upcoming_events', (select count(*) from public.events e where e.community_id = c.id and e.starts_at > now() and e.status = 'active'),
    'my_status', (select m.status from public.community_members m where m.community_id = c.id and m.user_id = auth.uid()),
    'my_role', public.community_role(c.id)) $$;
revoke execute on function public.community_card(public.communities) from public, anon;
grant execute on function public.community_card(public.communities) to authenticated;

-- Explore: public communities (and private ones by name only), filtered by text and topic, ranked by real activity,
-- newest or size. Counts are computed here, never in the browser.
create or replace function public.communities_explore(p_q text default null, p_topic text default null, p_sort text default 'active',
  p_limit integer default 30, p_offset integer default 0) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(t.card order by t.o1 desc, t.o2 desc), '[]') from (
    select public.community_card(c) card,
      case p_sort when 'new' then extract(epoch from c.created_at)
                  when 'members' then (select count(*) from public.community_members m where m.community_id = c.id and m.status = 'active')
                  else (select count(*) from public.posts p where p.community_id = c.id and p.created_at > now() - interval '14 days') end o1,
      extract(epoch from c.created_at) o2
    from public.communities c
    where not public.is_blocked(auth.uid(), c.created_by)
      and (p_q is null or c.name ilike '%' || replace(replace(p_q, '%', ''), '_', '') || '%' or c.description ilike '%' || replace(replace(p_q, '%', ''), '_', '') || '%')
      and (p_topic is null or p_topic = any (c.topics))
    order by 2 desc, 3 desc
    limit least(greatest(coalesce(p_limit, 30), 1), 60) offset greatest(coalesce(p_offset, 0), 0)) t $$;
revoke execute on function public.communities_explore(text, text, text, integer, integer) from public, anon;
grant execute on function public.communities_explore(text, text, text, integer, integer) to authenticated;

-- Unread posts in the Spaces the caller can enter (capped at 99 per Space).
create or replace function public.space_unread(p_space uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select count(*)::integer from (select 1 from public.posts p
    where p.space_id = p_space and p.author <> auth.uid()
      and p.created_at > coalesce((select r.last_read_at from public.space_reads r where r.space_id = p_space and r.user_id = auth.uid()),
                                  (select m.created_at from public.community_members m join public.community_spaces s on s.community_id = m.community_id
                                    where s.id = p_space and m.user_id = auth.uid()), now())
      and public.space_role(p_space) is not null
    limit 99) q $$;
revoke execute on function public.space_unread(uuid) from public, anon;
grant execute on function public.space_unread(uuid) to authenticated;

create or replace function public.space_card(s public.community_spaces) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'community_id', s.community_id, 'name', s.name, 'description', s.description, 'purpose', s.purpose,
    'kind', s.kind, 'access', s.access, 'position', s.position, 'participant_limit', s.participant_limit, 'archived', s.archived_at is not null,
    'my_role', public.space_role(s.id),
    'unread', case when public.space_role(s.id) is not null then public.space_unread(s.id) else 0 end,
    'last_post_at', case when public.space_role(s.id) is not null then (select max(p.created_at) from public.posts p where p.space_id = s.id) end,
    'people', case when s.access = 'restricted' then (select count(*) from public.space_members sm where sm.space_id = s.id) end) $$;
revoke execute on function public.space_card(public.community_spaces) from public, anon;
grant execute on function public.space_card(public.community_spaces) to authenticated;

create or replace function public.my_communities() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(t.card order by t.sort_at desc), '[]') from (
    select public.community_card(c) || jsonb_build_object(
        'notify', m.notify,
        'unread', (select coalesce(sum((sc ->> 'unread')::integer), 0) from (select public.space_card(s) sc from public.community_spaces s
                    where s.community_id = c.id and s.archived_at is null) q where sc ->> 'my_role' is not null),
        'next_event', (select jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at) from public.events e
                        where e.community_id = c.id and e.starts_at > now() and e.status = 'active' order by e.starts_at limit 1),
        'announcement', (select jsonb_build_object('id', p.id, 'body', left(p.body, 160), 'created_at', p.created_at) from public.posts p
                          where p.community_id = c.id and p.announcement and p.created_at > now() - interval '14 days' and public.can_view_post(p)
                          order by p.created_at desc limit 1)) card,
      coalesce((select max(p.created_at) from public.posts p where p.community_id = c.id), m.created_at) sort_at
    from public.community_members m join public.communities c on c.id = m.community_id
    where m.user_id = auth.uid() and m.status in ('active', 'pending', 'invited')
    limit 200) t $$;
revoke execute on function public.my_communities() from public, anon;
grant execute on function public.my_communities() to authenticated;

-- Activities across the caller's communities: upcoming events (with their RSVP), recaps collecting or published, invites.
create or replace function public.community_activities() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at, 'location', e.location,
        'community', jsonb_build_object('id', c.id, 'name', c.name),
        'my_rsvp', (select r.status from public.event_rsvps r where r.event_id = e.id and r.user_id = auth.uid())) order by e.starts_at)
      from (select e.* from public.events e join public.community_members m on m.community_id = e.community_id and m.user_id = auth.uid() and m.status = 'active' and m.role <> 'guest'
            where e.starts_at > now() - interval '3 hours' and e.starts_at < now() + interval '60 days' and e.status = 'active' and public.can_view_event(e)
            order by e.starts_at limit 50) e join public.communities c on c.id = e.community_id), '[]'),
    'recaps', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'short_code', x.short_code, 'title', x.title, 'state', x.state, 'community', jsonb_build_object('id', c.id, 'name', c.name)))
      from (select x.* from public.experiences x join public.community_members m on m.community_id = x.community_id and m.user_id = auth.uid() and m.status = 'active'
            where x.hidden_at is null and x.state in ('happening', 'collecting', 'published') and public.experience_can_see(x.id)
            order by x.state_changed_at desc limit 20) x join public.communities c on c.id = x.community_id), '[]'),
    'invites', coalesce((select jsonb_agg(public.community_card(c) || jsonb_build_object('invited_role', m.role)) from public.community_members m join public.communities c on c.id = m.community_id
      where m.user_id = auth.uid() and m.status = 'invited'), '[]'))
  where auth.uid() is not null $$;
revoke execute on function public.community_activities() from public, anon;
grant execute on function public.community_activities() to authenticated;

create or replace function public.community_home(p_community uuid) returns jsonb
language sql stable set search_path = '' as $$
  select public.community_card(c) || jsonb_build_object(
    'rules', c.rules, 'post_policy', c.post_policy, 'organization_id', c.organization_id,
    'perms', public.community_perms(c.id),
    'notify', (select m.notify from public.community_members m where m.community_id = c.id and m.user_id = auth.uid() and m.status = 'active'),
    'spaces', coalesce((select jsonb_agg(public.space_card(s) order by s.position, s.created_at) from public.community_spaces s
                         where s.community_id = c.id and s.archived_at is null), '[]'),
    'archived_spaces', case when public.community_role(c.id) in ('owner', 'admin') then (select count(*) from public.community_spaces s where s.community_id = c.id and s.archived_at is not null) end,
    'announcements', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
        select jsonb_build_object('id', p.id, 'body', left(p.body, 400), 'created_at', p.created_at, 'space_id', p.space_id,
                                  'author', jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path)) j, p.created_at
        from public.posts p join public.profiles a on a.id = p.author
        where p.community_id = c.id and p.announcement and public.can_view_post(p) order by p.created_at desc limit 3) x), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at, 'location', e.location) order by e.starts_at)
        from (select * from public.events e where e.community_id = c.id and e.starts_at > now() - interval '3 hours' and e.status = 'active' and public.can_view_event(e)
              order by e.starts_at limit 5) e), '[]'),
    'recaps', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'short_code', x.short_code, 'title', x.title, 'state', x.state) order by x.starts_at desc)
        from (select * from public.experiences x where x.community_id = c.id and x.hidden_at is null and public.experience_can_see(x.id) order by x.starts_at desc limit 6) x), '[]'),
    'requests', case when public.can_moderate_community(c.id) then (select count(*) from public.community_members m where m.community_id = c.id and m.status = 'pending') end,
    'preview', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path))
        from (select a.id, a.username, a.display_name, a.avatar_path from public.community_members m join public.profiles a on a.id = m.user_id
              where m.community_id = c.id and m.status = 'active' and m.role <> 'guest' and not public.is_blocked(auth.uid(), m.user_id)
              order by (m.role = 'owner') desc, m.created_at desc limit 6) a), '[]'))
  from public.communities c where c.id = p_community and not public.is_blocked(auth.uid(), c.created_by) $$;
revoke execute on function public.community_home(uuid) from public, anon;
grant execute on function public.community_home(uuid) to authenticated;

-- Member directory, A–Z by name, keyset paged. Requests, invites and bans only for moderators (row security decides).
create or replace function public.community_member_list(p_community uuid, p_status text default 'active', p_role text default null,
  p_after_name text default null, p_after_id uuid default null, p_limit integer default 50) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('user', jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path),
      'role', m.role, 'status', m.status, 'joined_at', m.created_at, 'sort_name', lower(coalesce(nullif(a.display_name, ''), a.username)))
      order by lower(coalesce(nullif(a.display_name, ''), a.username)), a.id), '[]')
  from (select m.* from public.community_members m join public.profiles a on a.id = m.user_id
        where m.community_id = p_community and m.status = coalesce(p_status, 'active') and (p_role is null or m.role = p_role)
          and not public.is_blocked(auth.uid(), m.user_id)
          and (p_after_name is null or (lower(coalesce(nullif(a.display_name, ''), a.username)), a.id) > (p_after_name, p_after_id))
        order by lower(coalesce(nullif(a.display_name, ''), a.username)), a.id
        limit least(greatest(coalesce(p_limit, 50), 1), 100)) m
  join public.profiles a on a.id = m.user_id $$;
revoke execute on function public.community_member_list(uuid, text, text, text, uuid, integer) from public, anon;
grant execute on function public.community_member_list(uuid, text, text, text, uuid, integer) to authenticated;

create or replace function public.space_get(p_space uuid) returns jsonb
language sql stable set search_path = '' as $$
  select public.space_card(s) || jsonb_build_object(
    'community', jsonb_build_object('id', c.id, 'name', c.name, 'avatar_path', c.avatar_path),
    'community_role', public.community_role(c.id),
    'can_post', s.archived_at is null and public.space_role(s.id) is not null and public.community_role(c.id) <> 'guest'
                and (c.post_policy = 'members' or public.space_role(s.id) in ('admin', 'moderator') or public.can_moderate_community(c.id)),
    'can_moderate', public.space_role(s.id) in ('admin', 'moderator'),
    'members', coalesce((select jsonb_agg(jsonb_build_object('user', jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path),
        'role', sm.role) order by sm.role, a.display_name) from public.space_members sm join public.profiles a on a.id = sm.user_id
        where sm.space_id = s.id and public.space_role(s.id) is not null), '[]'),
    'pinned', coalesce((select jsonb_agg(p.id order by p.pinned_at desc) from public.posts p where p.space_id = s.id and p.pinned_at is not null), '[]'))
  from public.community_spaces s join public.communities c on c.id = s.community_id
  where s.id = p_space and public.space_role(s.id) is not null $$;
revoke execute on function public.space_get(uuid) from public, anon;
grant execute on function public.space_get(uuid) to authenticated;

-- Audit trail for owners and admins, newest first, paged by id.
create or replace function public.community_audit(p_community uuid, p_before bigint default null, p_limit integer default 50) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'detail', l.detail, 'created_at', l.created_at,
      'actor', (select jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name) from public.profiles a where a.id = l.actor),
      'subject', (select jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name) from public.profiles a
                  where a.id::text = coalesce(l.detail ->> 'user', l.detail ->> 'to'))) order by l.id desc), '[]')
  from (select * from public.audit_log l where l.entity_type = 'community' and l.entity_id = p_community and (p_before is null or l.id < p_before)
        order by l.id desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) l
  where public.community_role(p_community) in ('owner', 'admin') $$;
revoke execute on function public.community_audit(uuid, bigint, integer) from public, anon;
grant execute on function public.community_audit(uuid, bigint, integer) to authenticated;
