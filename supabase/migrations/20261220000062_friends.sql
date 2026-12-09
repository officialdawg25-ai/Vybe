-- Migration 62: VYBE Friends — request limits, a quiet decline cooldown, and server-side lists for Circle, Connections and
-- Discover. Additive and re-runnable. See docs/friends-phase0-audit.md.
--
-- 1. friendships.accepted_at: when a friendship started (backfilled from created_at for existing friends).
-- 2. Requests are checked on insert by a trigger, so every client is covered: at most 40 requests in 24 hours per person, and a
--    request the other person declined cannot be sent again for 30 days. Declining is recorded quietly (the requester is not
--    told; they see the same "can't send right now" as for the daily limit).
-- 3. Read functions, each bounded (at most 50 rows a call), all respecting blocks:
--      friends_overview()                         counts and your circle (close friends first, then newest friends)
--      friends_list(q, after_name, after_id, n)   your friends, searched and paged by name
--      friend_requests(dir, before, n)            received or sent requests, with mutual friends, a shared community, interests
--      friend_suggestions(n)                      friends of friends, people in your communities, shared interests, with reasons
--                                                 (and when they joined, so a newcomer can be called new)
--
-- Rollback: drop function public.friends_overview(), public.friends_list(text, text, uuid, integer),
--   public.friend_requests(text, timestamptz, integer), public.friend_suggestions(integer), public.friend_person(uuid);
--   drop trigger friendship_request_guard, friendship_decline_log, friendship_accepted_at on public.friendships;
--   drop function public.trg_friendship_request_guard(), public.trg_friendship_decline_log(), public.trg_friendship_accepted_at();
--   drop table public.friend_declines, public.friend_request_log; alter table public.friendships drop column accepted_at.

alter table public.friendships add column if not exists accepted_at timestamptz;
update public.friendships set accepted_at = created_at where status = 'accepted' and accepted_at is null;
create index if not exists friendships_requester_created_idx on public.friendships (requester, created_at desc);

-- Private bookkeeping: nobody reads these directly.
create table if not exists public.friend_declines (
  requester uuid not null references public.profiles(id) on delete cascade,
  addressee uuid not null references public.profiles(id) on delete cascade,
  declined_at timestamptz not null default now(),
  primary key (requester, addressee)
);
alter table public.friend_declines enable row level security;
revoke all on public.friend_declines from anon, authenticated;

create table if not exists public.friend_request_log (
  requester uuid not null references public.profiles(id) on delete cascade,
  at timestamptz not null default now()
);
create index if not exists friend_request_log_idx on public.friend_request_log (requester, at desc);
alter table public.friend_request_log enable row level security;
revoke all on public.friend_request_log from anon, authenticated;

create or replace function public.trg_friendship_request_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then return new; end if;                       -- server-side inserts (admin tools, tests) are not limited
  if (select count(*) from public.friend_request_log where requester = me and at > now() - interval '24 hours') >= 40
     or exists (select 1 from public.friend_declines d where d.requester = new.requester and d.addressee = new.addressee
                and d.declined_at > now() - interval '30 days') then
    raise exception 'You can''t send a friend request to this person right now.' using errcode = '42501';
  end if;
  delete from public.friend_request_log where requester = me and at < now() - interval '2 days';
  insert into public.friend_request_log (requester) values (me);
  return new;
end $$;
drop trigger if exists friendship_request_guard on public.friendships;
create trigger friendship_request_guard before insert on public.friendships
  for each row execute function public.trg_friendship_request_guard();

create or replace function public.trg_friendship_decline_log() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'pending' and auth.uid() = old.addressee then
    insert into public.friend_declines (requester, addressee) values (old.requester, old.addressee)
    on conflict (requester, addressee) do update set declined_at = now();
  end if;
  return old;
end $$;
drop trigger if exists friendship_decline_log on public.friendships;
create trigger friendship_decline_log after delete on public.friendships
  for each row execute function public.trg_friendship_decline_log();

create or replace function public.trg_friendship_accepted_at() returns trigger
language plpgsql as $$
begin
  if new.status = 'accepted' and old.status is distinct from 'accepted' then new.accepted_at := now(); end if;
  return new;
end $$;
drop trigger if exists friendship_accepted_at on public.friendships;
create trigger friendship_accepted_at before update of status on public.friendships
  for each row execute function public.trg_friendship_accepted_at();
-- Accepting again later (after unfriending and re-requesting) also starts a new date; inserts made already-accepted (server) keep created_at.
create or replace function public.trg_friendship_accepted_at_ins() returns trigger
language plpgsql as $$
begin
  if new.status = 'accepted' and new.accepted_at is null then new.accepted_at := coalesce(new.created_at, now()); end if;
  return new;
end $$;
drop trigger if exists friendship_accepted_at_ins on public.friendships;
create trigger friendship_accepted_at_ins before insert on public.friendships
  for each row execute function public.trg_friendship_accepted_at_ins();

-- The public face of a person, as every Friends list shows it.
create or replace function public.friend_person(p uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', x.id, 'username', x.username, 'display_name', x.display_name, 'avatar_path', x.avatar_path,
                            'verified_until', x.verified_until)
  from public.profiles x where x.id = p $$;
revoke execute on function public.friend_person(uuid) from public, anon, authenticated;

create or replace function public.friends_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  return jsonb_build_object(
    'friends', (select count(*) from public.friendships f where f.status = 'accepted' and (f.requester = me or f.addressee = me)
                and not public.is_blocked(me, case when f.requester = me then f.addressee else f.requester end)),
    'received', (select count(*) from public.friendships f where f.status = 'pending' and f.addressee = me and not public.is_blocked(me, f.requester)),
    'sent', (select count(*) from public.friendships f where f.status = 'pending' and f.requester = me),
    'close', (select count(*) from public.close_friends c where c.owner = me and public.are_friends(me, c.friend)),
    'circle', coalesce((
      select jsonb_agg(public.friend_person(y.other) || jsonb_build_object('close', y.close, 'since', y.since) order by y.close desc, y.since desc)
      from (
        select case when f.requester = me then f.addressee else f.requester end as other, coalesce(f.accepted_at, f.created_at) as since,
               exists (select 1 from public.close_friends c where c.owner = me and c.friend = case when f.requester = me then f.addressee else f.requester end) as close
        from public.friendships f
        where f.status = 'accepted' and (f.requester = me or f.addressee = me)
          and not public.is_blocked(me, case when f.requester = me then f.addressee else f.requester end)
        order by 3 desc, 2 desc
        limit 6
      ) y), '[]'::jsonb));
end $$;

create or replace function public.friends_list(p_q text default null, p_after_name text default null, p_after_id uuid default null, p_limit integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); lim integer := least(greatest(coalesce(p_limit, 30), 1), 50); q text := nullif(btrim(coalesce(p_q, '')), '');
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  return coalesce((
    select jsonb_agg(public.friend_person(y.other) || jsonb_build_object('close', y.close, 'since', y.since, 'sort_name', y.sort_name) order by y.sort_name, y.other)
    from (
      select z.other, z.since, z.sort_name, exists (select 1 from public.close_friends c where c.owner = me and c.friend = z.other) as close
      from (
        select case when f.requester = me then f.addressee else f.requester end as other, coalesce(f.accepted_at, f.created_at) as since
        from public.friendships f where f.status = 'accepted' and (f.requester = me or f.addressee = me)
      ) fr
      cross join lateral (select fr.other, fr.since, lower(coalesce(nullif(p.display_name, ''), p.username)) as sort_name, p.username, p.display_name
                          from public.profiles p where p.id = fr.other) z
      where not public.is_blocked(me, z.other)
        and (q is null or z.username ilike '%' || q || '%' or z.display_name ilike '%' || q || '%')
        and (p_after_name is null or (z.sort_name, z.other) > (p_after_name, p_after_id))
      order by z.sort_name, z.other
      limit lim
    ) y), '[]'::jsonb);
end $$;

create or replace function public.friend_requests(p_dir text default 'received', p_before timestamptz default null, p_limit integer default 30)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); lim integer := least(greatest(coalesce(p_limit, 30), 1), 50); mine uuid[]; my_interests text[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_dir not in ('received', 'sent') then raise exception 'Direction must be received or sent' using errcode = '22023'; end if;
  select coalesce(array_agg(case when f.requester = me then f.addressee else f.requester end), '{}') into mine
    from public.friendships f where f.status = 'accepted' and (f.requester = me or f.addressee = me);
  select coalesce(interests, '{}') into my_interests from public.profiles where id = me;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', y.id, 'created_at', y.created_at, 'person', public.friend_person(y.other), 'mutual', y.mutual,
                                        'community', y.community, 'shared', to_jsonb(y.shared)) order by y.created_at desc)
    from (
      select r.id, r.created_at, r.other,
        (select count(*) from public.friendships g where g.status = 'accepted'
           and ((g.requester = r.other and g.addressee = any (mine)) or (g.addressee = r.other and g.requester = any (mine)))) as mutual,
        (select jsonb_build_object('id', c.id, 'name', c.name) from public.community_members a
           join public.community_members b on b.community_id = a.community_id and b.user_id = r.other and b.status = 'active'
           join public.communities c on c.id = a.community_id
          where a.user_id = me and a.status = 'active' order by c.name limit 1) as community,
        array(select i from unnest(coalesce(p.interests, '{}')) i where i = any (my_interests) limit 3) as shared
      from (
        select f.id, f.created_at, case when p_dir = 'received' then f.requester else f.addressee end as other
        from public.friendships f
        where f.status = 'pending' and ((p_dir = 'received' and f.addressee = me) or (p_dir = 'sent' and f.requester = me))
          and (p_before is null or f.created_at < p_before)
        order by f.created_at desc
        limit lim
      ) r
      join public.profiles p on p.id = r.other
      where not public.is_blocked(me, r.other)
    ) y), '[]'::jsonb);
end $$;

create or replace function public.friend_suggestions(p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); lim integer := least(greatest(coalesce(p_limit, 20), 1), 30); mine uuid[]; my_interests text[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  -- Bounded inputs: your 500 newest friends and your 20 most recent communities.
  select coalesce(array_agg(o), '{}') into mine from (
    select case when f.requester = me then f.addressee else f.requester end as o from public.friendships f
    where f.status = 'accepted' and (f.requester = me or f.addressee = me) order by coalesce(f.accepted_at, f.created_at) desc limit 500) z;
  select coalesce(interests, '{}') into my_interests from public.profiles where id = me;
  return coalesce((
    select jsonb_agg(public.friend_person(s.pid) || jsonb_build_object('mutual', s.mutual, 'community', s.community, 'shared', to_jsonb(s.shared), 'joined', s.joined)
                     order by s.score desc, s.pid)
    from (
      select c.pid, p.created_at as joined, max(c.mutual) as mutual, (array_agg(c.community) filter (where c.community is not null))[1] as community,
             array(select i from unnest(coalesce(p.interests, '{}')) i where i = any (my_interests) limit 3) as shared,
             max(c.mutual) * 10 + (case when bool_or(c.community is not null) then 5 else 0 end)
               + coalesce(cardinality(array(select i from unnest(coalesce(p.interests, '{}')) i where i = any (my_interests))), 0) * 2 as score
      from (
        -- friends of your friends
        select case when g.requester = fr then g.addressee else g.requester end as pid, count(distinct fr) as mutual, null::jsonb as community
          from unnest(mine) fr join public.friendships g on g.status = 'accepted' and (g.requester = fr or g.addressee = fr)
          group by 1
        union all
        -- people active in your communities
        select b.user_id, 0, jsonb_build_object('id', cm.id, 'name', cm.name)
          from (select a.community_id from public.community_members a where a.user_id = me and a.status = 'active' order by a.created_at desc limit 20) a
          join public.community_members b on b.community_id = a.community_id and b.status = 'active' and b.role <> 'guest'
          join public.communities cm on cm.id = a.community_id
        union all
        -- shared interests (newest members first)
        select x.pid, 0, null from (select p2.id as pid from public.profiles p2 where p2.interests && my_interests and cardinality(my_interests) > 0
                                     order by p2.created_at desc limit 200) x
      ) c
      join public.profiles p on p.id = c.pid
      where c.pid <> me
        and not public.is_blocked(me, c.pid)
        and not exists (select 1 from public.friendships f where (f.requester = me and f.addressee = c.pid) or (f.requester = c.pid and f.addressee = me))
        and not exists (select 1 from public.suggestion_dismissals d where d.user_id = me and d.kind = 'profile' and d.target_id = c.pid)
        and not exists (select 1 from public.friend_declines d where ((d.requester = me and d.addressee = c.pid) or (d.requester = c.pid and d.addressee = me))
                        and d.declined_at > now() - interval '30 days')
      group by c.pid, p.interests, p.created_at
      order by score desc, c.pid
      limit lim
    ) s), '[]'::jsonb);
end $$;

revoke execute on function public.friends_overview(), public.friends_list(text, text, uuid, integer),
  public.friend_requests(text, timestamptz, integer), public.friend_suggestions(integer) from public, anon;
grant execute on function public.friends_overview(), public.friends_list(text, text, uuid, integer),
  public.friend_requests(text, timestamptz, integer), public.friend_suggestions(integer) to authenticated;
