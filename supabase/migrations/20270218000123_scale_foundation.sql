-- Migration 123: scale foundation. Fixes measured on a local copy with 500,000 members, 1,000,000 posts and 100,000 events
-- (docs/engineering/01-scale-audit.md). No screen changes and no rule about who may see what changes:
--   A. ticket stock: a running count per ticket type instead of adding up every order while buyers queue on the row lock
--   B. suggestions: bounded candidates (people your friends know, followers, newest members) instead of ranking everyone
--   C. search: trigram indexes, with visibility checked inside the function (row security keeps ILIKE off an index)
--   D. "Worth doing next", My plans and My pulse start from the member's own plans instead of every upcoming plan
--   E. notifications: nobody past the first 5,000 recipients is dropped; the rest are queued and sent every minute
--   F. event queue: drains a backlog and clears old rows through an index
--   G. Discover's popular posts and discussions read a bounded recent window
--   H. Trending looks nearby first, and starts from today instead of from the oldest plan
-- Re-runnable. Index builds and the stock count briefly block writes to the tables involved.

create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  -- Looks for the old passage outside places that already read like the new one: a function may contain the new text elsewhere.
  if position(old in replace(d, new, '')) = 0 then
    if position(new in d) > 0 and (position(old in d) = 0 or position(old in new) > 0) then return; end if;      -- already applied
    raise exception 'patch: passage not found in %', fn;
  end if;
  execute replace(d, old, new);
end $$;

-- ================================================================ A. ticket stock
-- open_units = units on orders that are pending, paid or partly refunded. Kept by triggers, read by ticket_units_taken().
create table if not exists public.ticket_type_units (
  ticket_type_id uuid primary key references public.ticket_types(id) on delete cascade,
  open_units bigint not null default 0
);
alter table public.ticket_type_units enable row level security;
revoke all on public.ticket_type_units from public, anon, authenticated;

create index if not exists orders_pending_event_idx on public.orders (event_id, expires_at) where status = 'pending';
create index if not exists orders_pending_expiry_idx on public.orders (expires_at) where status = 'pending';
create index if not exists orders_pending_buyer_idx on public.orders (buyer) where status = 'pending';                 -- "finish your pending orders first"
create index if not exists orders_paid_event_idx on public.orders (event_id, paid_at) where status = 'paid';   -- sales-spike check on every payment

create or replace function public.ticket_order_open(p_status text) returns boolean
language sql immutable set search_path = '' as $$ select p_status in ('pending', 'paid', 'partially_refunded') $$;
revoke execute on function public.ticket_order_open(text) from public, anon, authenticated;

-- Statement-level, and rows are always touched in ticket-type order, so two transactions cannot wait on each other.
create or replace function public.trg_ticket_units_items() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.ticket_type_units as u (ticket_type_id, open_units)
    select n.ticket_type_id, sum(n.qty) from new_rows n join public.orders o on o.id = n.order_id
     where public.ticket_order_open(o.status) group by 1 order by 1
    on conflict (ticket_type_id) do update set open_units = u.open_units + excluded.open_units;
  elsif tg_op = 'DELETE' then
    insert into public.ticket_type_units as u (ticket_type_id, open_units)
    select n.ticket_type_id, -sum(n.qty) from old_rows n join public.orders o on o.id = n.order_id
     where public.ticket_order_open(o.status) group by 1 order by 1
    on conflict (ticket_type_id) do update set open_units = u.open_units + excluded.open_units;
  else
    insert into public.ticket_type_units as u (ticket_type_id, open_units)
    select x.tt, sum(x.d) from (
      select n.ticket_type_id as tt, n.qty as d, n.order_id from new_rows n union all select r.ticket_type_id, -r.qty, r.order_id from old_rows r) x
      join public.orders o on o.id = x.order_id
     where public.ticket_order_open(o.status) group by 1 having sum(x.d) <> 0 order by 1
    on conflict (ticket_type_id) do update set open_units = u.open_units + excluded.open_units;
  end if;
  return null;
end $$;

create or replace function public.trg_ticket_units_orders() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.ticket_type_units as u (ticket_type_id, open_units)
  select oi.ticket_type_id, sum(case when public.ticket_order_open(n.status) then oi.qty else -oi.qty end)
    from new_rows n join old_rows r on r.id = n.id join public.order_items oi on oi.order_id = n.id
   where public.ticket_order_open(n.status) <> public.ticket_order_open(r.status)
   group by 1 order by 1
  on conflict (ticket_type_id) do update set open_units = u.open_units + excluded.open_units;
  return null;
end $$;

-- An order that is deleted gives its units back before its lines go (the lines' own trigger no longer finds the order).
create or replace function public.trg_ticket_units_order_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.ticket_order_open(old.status) then
    insert into public.ticket_type_units as u (ticket_type_id, open_units)
    select oi.ticket_type_id, -sum(oi.qty) from public.order_items oi where oi.order_id = old.id group by 1 order by 1
    on conflict (ticket_type_id) do update set open_units = u.open_units + excluded.open_units;
  end if;
  return old;
end $$;
revoke execute on function public.trg_ticket_units_items(), public.trg_ticket_units_orders(), public.trg_ticket_units_order_delete() from public, anon, authenticated;

-- No order can be written between the count and the triggers taking over.
lock table public.orders, public.order_items in share row exclusive mode;
delete from public.ticket_type_units;
insert into public.ticket_type_units (ticket_type_id, open_units)
select oi.ticket_type_id, sum(oi.qty) from public.order_items oi join public.orders o on o.id = oi.order_id
 where public.ticket_order_open(o.status) group by 1;

drop trigger if exists ticket_units_ins on public.order_items;
create trigger ticket_units_ins after insert on public.order_items referencing new table as new_rows for each statement execute function public.trg_ticket_units_items();
drop trigger if exists ticket_units_del on public.order_items;
create trigger ticket_units_del after delete on public.order_items referencing old table as old_rows for each statement execute function public.trg_ticket_units_items();
drop trigger if exists ticket_units_upd on public.order_items;
create trigger ticket_units_upd after update on public.order_items referencing old table as old_rows new table as new_rows for each statement execute function public.trg_ticket_units_items();
drop trigger if exists ticket_units_status on public.orders;
create trigger ticket_units_status after update on public.orders referencing old table as old_rows new table as new_rows for each statement execute function public.trg_ticket_units_orders();
drop trigger if exists ticket_units_gone on public.orders;
create trigger ticket_units_gone before delete on public.orders for each row execute function public.trg_ticket_units_order_delete();

-- The same answer as before: paid and partly refunded orders, plus pending ones whose hold has not lapsed.
create or replace function public.ticket_units_taken(tt uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((select u.open_units from public.ticket_type_units u where u.ticket_type_id = tt), 0)
       - coalesce((select sum(oi.qty) from public.orders o join public.order_items oi on oi.order_id = o.id
                    where o.event_id = (select t.event_id from public.ticket_types t where t.id = tt)
                      and o.status = 'pending' and o.expires_at <= now() and oi.ticket_type_id = tt), 0);
$$;

-- Order lines are written in ticket-type order, like the locks above them.
select pg_temp.patch('public.create_order(uuid, jsonb, text, text, text)',
  'for it in select * from jsonb_array_elements(p_items) loop',
  'for it in select e from jsonb_array_elements(p_items) e order by e->>''ticket_type_id'' loop');

-- Buyers still queue on the ticket type, but a payment being confirmed no longer does: writing its tickets takes a key-share lock
-- on the type, which FOR UPDATE refuses. That made confirmations wait behind buyers, and deadlock with them on mixed orders.
do $$
declare d text := pg_get_functiondef('public.create_order(uuid, jsonb, text, text, text)'::regprocedure); n text;
begin
  n := regexp_replace(d, '(from public\.ticket_types where id = \(it->>''ticket_type_id''\)::uuid and event_id = p_event) for update', '\1 for no key update');
  if n not like '%and event_id = p_event for no key update%' then raise exception 'create_order: stock lock not found'; end if;
  if n <> d then execute n; end if;
end $$;

-- The sales-spike rule only needs to know that its threshold was reached, not count every sale of a busy hour on each payment.
select pg_temp.patch('public.trg_risk_orders()',
  'select count(*) into n from public.orders where event_id = new.event_id and status = ''paid'' and paid_at > now() - make_interval(mins => r.window_minutes);',
  'select count(*) into n from (select 1 from public.orders where event_id = new.event_id and status = ''paid'' and paid_at > now() - make_interval(mins => r.window_minutes) limit greatest(r.threshold, 1000)) busy;');

-- Safety net: recount types on sale for events that have not ended, correct any difference and record it.
create or replace function public.ticket_units_reconcile() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; have bigint; want bigint; fixed integer := 0;
begin
  for r in select t.id from public.ticket_types t join public.events e on e.id = t.event_id
            where coalesce(e.ends_at, e.starts_at + interval '6 hours') > now()
              and coalesce((select u.open_units from public.ticket_type_units u where u.ticket_type_id = t.id), 0)
                  <> (select coalesce(sum(oi.qty), 0) from public.order_items oi join public.orders o on o.id = oi.order_id
                       where oi.ticket_type_id = t.id and public.ticket_order_open(o.status))
            order by t.id loop
    perform 1 from public.ticket_types where id = r.id for no key update;      -- stops new orders for this type
    insert into public.ticket_type_units (ticket_type_id) values (r.id) on conflict do nothing;
    select open_units into have from public.ticket_type_units where ticket_type_id = r.id for update;
    select coalesce(sum(oi.qty), 0) into want from public.order_items oi join public.orders o on o.id = oi.order_id
     where oi.ticket_type_id = r.id and public.ticket_order_open(o.status);
    if have <> want then
      update public.ticket_type_units set open_units = want where ticket_type_id = r.id;
      insert into public.audit_log (actor, action, entity_type, entity_id, detail)
      values (null, 'ticket_units.corrected', 'ticket_type', r.id, jsonb_build_object('had', have, 'counted', want));
      fixed := fixed + 1;
    end if;
  end loop;
  return fixed;
end $$;
revoke execute on function public.ticket_units_reconcile() from public, anon, authenticated;

-- ================================================================ B. people suggestions
create index if not exists profiles_newest_idx on public.profiles (created_at desc);
create index if not exists follows_target_newest_idx on public.follows (target_type, target_id, created_at desc);

-- Who could be suggested to a member, with the number of friends in common. Bounded: 1,000 newest friends, their 500
-- best-connected friends, the 500 newest followers and the 1,000 newest members. Internal; callers apply their own rules.
create or replace function public.people_candidates(p_me uuid) returns table (id uuid, mutual bigint, follows_me boolean)
language sql stable security definer set search_path = '' as $$
  with mine as materialized (
    select case when f.requester = p_me then f.addressee else f.requester end as fr from public.friendships f
     where f.status = 'accepted' and (f.requester = p_me or f.addressee = p_me) order by f.created_at desc limit 1000
  ), known as materialized (
    select z.pid, count(distinct z.fr) as n from (
      select g.addressee as pid, m.fr from mine m join public.friendships g on g.requester = m.fr and g.status = 'accepted'
      union all
      select g.requester, m.fr from mine m join public.friendships g on g.addressee = m.fr and g.status = 'accepted') z
     where z.pid <> p_me group by z.pid
  ), fans as materialized (
    select f.follower as pid from public.follows f where f.target_type = 'profile' and f.target_id = p_me order by f.created_at desc limit 500
  ), pool as (
    (select k.pid from known k order by k.n desc, k.pid limit 500)
    union select f.pid from fans f
    union (select p.id from public.profiles p order by p.created_at desc limit 1000)
  )
  select x.pid, coalesce(k.n, 0), exists (select 1 from fans f where f.pid = x.pid)
    from pool x left join known k on k.pid = x.pid where x.pid <> p_me
$$;
revoke execute on function public.people_candidates(uuid) from public, anon, authenticated;

create or replace function public.people_suggestions(p_limit integer default 40) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); r jsonb; mine text[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select interests into mine from public.profiles where id = me;
  select coalesce(jsonb_agg(x.j order by x.fb desc, x.mutual desc, x.shared desc, x.created_at desc), '[]'::jsonb) into r from (
    select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'verified_until', p.verified_until,
             'follows_me', c.follows_me, 'friend', public.are_friends(me, p.id), 'mutual', c.mutual, 'shared', to_jsonb(sh.arr)) as j,
           c.follows_me as fb, c.mutual, coalesce(cardinality(sh.arr), 0) as shared, p.created_at
    from public.people_candidates(me) c
    join public.profiles p on p.id = c.id
    cross join lateral (select array(select i from unnest(p.interests) i where i = any (coalesce(mine, '{}'))) as arr) sh
    where not public.is_blocked(me, p.id)
      and not exists (select 1 from public.follows f where f.follower = me and f.target_type = 'profile' and f.target_id = p.id)
      and (p.follow_policy = 'everyone' or public.are_friends(me, p.id))
    order by c.follows_me desc, c.mutual desc, coalesce(cardinality(sh.arr), 0) desc, p.created_at desc
    limit least(greatest(p_limit, 1), 100)
  ) x;
  return r;
end $$;

-- Home's suggestions: the same people pool, and events from a bounded pool (soonest nearby, plus anything from a host you
-- follow or that a friend is going to, so those are never crowded out).
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  'pe jsonb; friends uuid[];', 'pe jsonb; friends uuid[]; pool uuid[];');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  '  -- ------------------------------------------------------------ events
  with interest_map',
  '  select coalesce(array_agg(z.id), ''{}'') into pool from (
    (select e.id from public.events e
      where e.status = ''active'' and e.visibility = ''public'' and e.starts_at between now() - interval ''14 days'' and now() + interval ''60 days''
        and coalesce(e.ends_at, e.starts_at + interval ''4 hours'') >= now()
        and (p_lat is null or p_lng is null or e.lat is null or e.lng is null or e.format <> ''in_person''
             or (e.lat between p_lat - 1.4 and p_lat + 1.4 and e.lng between p_lng - 1.4 / greatest(0.1, cos(radians(p_lat))) and p_lng + 1.4 / greatest(0.1, cos(radians(p_lat)))))
      order by e.starts_at limit 600)
    union
    (select e.id from public.follows f join public.events e on (f.target_type = ''profile'' and e.host = f.target_id)
      where f.follower = me and f.target_type = ''profile'' and e.status = ''active'' and e.starts_at between now() - interval ''14 days'' and now() + interval ''60 days'' order by e.starts_at limit 200)
    union
    (select e.id from public.follows f join public.events e on e.organization_id = f.target_id
      where f.follower = me and f.target_type = ''organization'' and e.status = ''active'' and e.starts_at between now() - interval ''14 days'' and now() + interval ''60 days'' order by e.starts_at limit 200)
    union
    (select e.id from public.event_rsvps r join public.events e on e.id = r.event_id
      where r.user_id = any (friends) and r.status = ''going'' and e.status = ''active'' and e.starts_at between now() - interval ''14 days'' and now() + interval ''60 days'' order by e.starts_at limit 200)
  ) z;

  -- ------------------------------------------------------------ events
  with interest_map');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  '    where e.status = ''active'' and e.visibility = ''public''
      and e.starts_at between now() - interval ''14 days''',
  '    where e.id = any (pool) and e.status = ''active'' and e.visibility = ''public''
      and e.starts_at between now() - interval ''14 days''');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  '    from public.profiles p
    cross join lateral (select exists (select 1 from public.follows f where f.follower = p.id and f.target_type = ''profile'' and f.target_id = me) as v) fm
    cross join lateral (select count(*) as n from public.friendships a join public.friendships b
        on ((a.requester = me and a.addressee = case when b.requester = p.id then b.addressee else b.requester end) or (a.addressee = me and a.requester = case when b.requester = p.id then b.addressee else b.requester end))
       where a.status = ''accepted'' and b.status = ''accepted'' and (b.requester = p.id or b.addressee = p.id)) mu',
  '    from public.people_candidates(me) pc
    join public.profiles p on p.id = pc.id
    cross join lateral (select pc.follows_me as v) fm
    cross join lateral (select pc.mutual as n) mu');

-- ================================================================ C. search
-- pg_trgm makes "contains" searches use an index. Where the extension is not offered, search still works, only slower.
create schema if not exists extensions;
do $$
declare s text; t text[];
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm') then
    if not exists (select 1 from pg_available_extensions where name = 'pg_trgm') then return; end if;
    create extension pg_trgm with schema extensions;
  end if;
  select n.nspname into s from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm';
  foreach t slice 1 in array array[
    ['profiles_name_trgm', 'profiles', 'username', 'display_name', ''],
    ['posts_body_trgm', 'posts', 'body', '', ''],
    ['events_text_trgm', 'events', 'title', 'venue', 'city'],
    ['events_more_trgm', 'events', 'location', 'description', ''],
    ['communities_text_trgm', 'communities', 'name', 'description', ''],
    ['organizations_name_trgm', 'organizations', 'name', '', ''],
    ['event_lineup_name_trgm', 'event_lineup', 'name', '', ''],
    ['opportunities_text_trgm', 'opportunities', 'title', 'description', 'city'],
    ['booking_services_text_trgm', 'booking_services', 'title', 'description', '']] loop
    execute format('create index if not exists %I on public.%I using gin (%s)', t[1], t[2],
      (select string_agg(format('%I %I.gin_trgm_ops', c, s), ', ') from unnest(t[3:5]) c where c <> ''));
  end loop;
end $$;

-- "Contains" for three letters or more. One or two letters match the start of a word: they match nearly everything
-- otherwise, and no index can help. The text is escaped, so % and _ are ordinary characters.
create or replace function public.search_patterns(p_q text) returns text[]
language sql immutable set search_path = '' as $$
  select case when char_length(q) >= 3 then array['%' || e || '%'] else array[e || '%', '% ' || e || '%'] end
    from (select q, replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') as e from (select left(btrim(coalesce(p_q, '')), 60) as q) a) b
$$;
revoke execute on function public.search_patterns(text) from public, anon, authenticated;

-- Ids of people, posts or plans that match and that the caller may see, best first. The checks are the tables' own read
-- rules (profiles_select, posts_select, events_select), applied here because an index cannot be used behind row security.
create or replace function public.search_ids(p_kind text, p_q text, p_limit integer default 25) returns setof uuid
language plpgsql stable security definer set search_path = '' set plan_cache_mode = 'force_custom_plan' as $$
declare me uuid := auth.uid(); q text := lower(left(btrim(coalesce(p_q, '')), 60)); pats text[] := public.search_patterns(p_q);
        n integer := least(greatest(coalesce(p_limit, 25), 1), 60); esc text; circle uuid[]; comms uuid[];
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if char_length(q) < 2 then return; end if;
  esc := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  if p_kind = 'person' then
    return query
    select x.id from (
      -- usernames that start with the text, exact match first, so a common first name never hides the person typed in full
      (select p.id, 0 as r, row_number() over (order by lower(p.username) using operator(pg_catalog.~<~)) as k from (
         select p1.id, p1.username from public.profiles p1 where lower(p1.username) like esc || '%' and (p1.id = me or not public.is_blocked(me, p1.id))
          order by lower(p1.username) using operator(pg_catalog.~<~) limit n) p)
      union all
      (select p.id, 1, row_number() over () from (
         select p2.id from public.profiles p2 where (p2.username ilike any (pats) or p2.display_name ilike any (pats)) and (p2.id = me or not public.is_blocked(me, p2.id)) limit n) p)
    ) x group by x.id order by min(x.r), min(x.k) limit n;
    return;
  end if;
  select coalesce(array_agg(case when f.requester = me then f.addressee else f.requester end), '{}') || me into circle
    from public.friendships f where f.status = 'accepted' and (f.requester = me or f.addressee = me);
  select coalesce(array_agg(m.community_id), '{}') into comms from public.community_members m where m.user_id = me and m.status = 'active';
  if p_kind = 'post' then
    return query
    select x.id from (
      (select p.* from public.posts p where p.body ilike any (pats) and p.visibility = 'public' order by p.created_at desc limit 200)
      union all
      (select p.* from public.posts p where p.body ilike any (pats) and p.visibility <> 'public' and (p.author = any (circle) or p.community_id = any (comms))
        order by p.created_at desc limit 200)
    ) x where public.can_view_post((select p from public.posts p where p.id = x.id)) order by x.created_at desc, x.id limit n;
  elsif p_kind = 'plan' then
    return query
    select x.id from (
      (select e.id, e.starts_at from public.events e where e.status = 'active' and e.visibility = 'public'
          and (e.title ilike any (pats) or e.location ilike any (pats) or e.city ilike any (pats) or e.venue ilike any (pats) or e.description ilike any (pats))
          and e.starts_at > now() - interval '6 hours' order by e.starts_at limit 300)
      union all
      (select e.id, e.starts_at from public.events e where e.status = 'active' and e.visibility <> 'public'
          and (e.host = any (circle) or e.community_id = any (comms) or e.id in (select r.event_id from public.event_rsvps r where r.user_id = me)
               or e.organization_id in (select m.organization_id from public.organization_members m where m.user_id = me and m.status = 'active'))
          and (e.title ilike any (pats) or e.location ilike any (pats) or e.city ilike any (pats) or e.venue ilike any (pats) or e.description ilike any (pats))
          and e.starts_at > now() - interval '6 hours' order by e.starts_at limit 300)
    ) x where public.can_view_event_id(x.id) order by x.starts_at, x.id limit n;
  else raise exception 'Unknown search' using errcode = '22023';
  end if;
end $$;
revoke execute on function public.search_ids(text, text, integer) from public, anon;
grant execute on function public.search_ids(text, text, integer) to authenticated;

create or replace function public.search_all(p_q text, p_limit integer default 30)
returns table (kind text, id uuid, title text, subtitle text, image_path text, url_key text, action text, score real)
language plpgsql stable security definer set search_path = '' set plan_cache_mode = 'force_custom_plan' as $$
declare
  me uuid := auth.uid(); q text := left(btrim(coalesce(p_q, '')), 60); pats text[] := public.search_patterns(p_q);
  pat text; pre text; word text; n integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if char_length(q) < 2 then return; end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || q || '%'; pre := q || '%'; word := '% ' || q || '%';
  return query
  select * from (
    select 'person'::text, p.id, coalesce(nullif(p.display_name, ''), p.username), '@' || p.username, p.avatar_path, p.username, 'open'::text,
           (case when p.username ilike pre or p.display_name ilike pre then 3 when p.display_name ilike word then 2 else 1 end)::real
      from public.search_ids('person', p_q, n) s join public.profiles p on p.id = s
  ) a
  union all
  select * from (
    select 'plan'::text, e.id, e.title, concat_ws(' · ', to_char(e.starts_at at time zone e.timezone, 'Dy DD Mon HH24:MI'), e.venue, e.city), e.cover_path, null::text, 'open'::text,
           ((case when e.title ilike pre then 3 when e.title ilike word then 2 when e.title ilike pat then 1.5 else 0.6 end)
             + case when e.starts_at < now() + interval '14 days' then 0.4 else 0 end)::real
      from public.search_ids('plan', p_q, n) s join public.events e on e.id = s
  ) b
  union all
  select * from (
    select 'community'::text, c.id, c.name, left(c.description, 90), null::text, null::text, 'open'::text,
           (case when c.name ilike pre then 3 when c.name ilike word then 2 when c.name ilike pat then 1.5 else 0.6 end)::real
      from public.communities c
     where c.name ilike any (pats) or c.description ilike any (pats)
     limit n
  ) c
  union all
  select * from (
    select 'opportunity'::text, o.id, o.title, concat_ws(' · ', o.category, nullif(o.city, ''), case when o.work_mode = 'remote' then 'Remote' end), null::text, null::text, 'apply'::text,
           (case when o.title ilike pre then 3 when o.title ilike word then 2 when o.title ilike pat then 1.5 else 0.6 end)::real
      from public.opportunities o
     where o.status = 'open' and o.visibility = 'public' and (o.deadline is null or o.deadline > now())
       and (o.title ilike any (pats) or o.description ilike any (pats) or o.city ilike any (pats))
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
     where s.active and (s.creator = me or public.creator_page_visible(s.creator))      -- booking_services_read
       and (s.title ilike any (pats) or s.description ilike any (pats)) and not public.is_blocked(me, s.creator)
     limit n
  ) e
  order by 8 desc, 1, 3
  limit n;
end $$;
revoke execute on function public.search_all(text, integer) from public, anon;
grant execute on function public.search_all(text, integer) to authenticated;

-- Discover: find the matching plans first, then apply the same filters to those only.
do $$
declare f regprocedure; d text;
begin
  select p.oid::regprocedure into strict f from pg_proc p where p.proname = 'discover_events' and p.pronamespace = 'public'::regnamespace;
  d := pg_get_functiondef(f);
  if position('hits as materialized' in d) > 0 then return; end if;
  if position('  with base as (' in d) = 0 or position('    where e.status = ''active'' and e.visibility = ''public''' in d) = 0
     or position('    where (q is null or l.title ilike' in d) = 0 or position('      and (not p_saved' in d) = 0 then
    raise exception 'patch: passage not found in %', f;
  end if;
  d := replace(d, '  with base as (', '  with hits as materialized (
    select e.id from public.events e where q is not null and (e.title ilike any (pats) or e.venue ilike any (pats) or e.city ilike any (pats) or e.location ilike any (pats))
    union select a.event_id from public.event_lineup a where q is not null and a.name ilike any (pats)
    union select e.id from public.profiles h join public.events e on e.host = h.id where q is not null and (h.display_name ilike any (pats) or h.username ilike any (pats))
    union select e.id from public.organizations o join public.events e on e.organization_id = o.id where q is not null and o.name ilike any (pats)
  ), base as (');
  d := replace(d, '    where e.status = ''active'' and e.visibility = ''public''', '    where (q is null or e.id in (select hits.id from hits)) and e.status = ''active'' and e.visibility = ''public''');
  -- The old per-row text filter is what "hits" now answers.
  d := regexp_replace(d, '    where \(q is null or l\.title ilike.*?      and \(not p_saved', '    where (not p_saved');
  d := replace(d, 'declare r jsonb;', 'declare pats text[] := public.search_patterns(replace(replace(p_q, ''%'', ''''), ''_'', '''')); r jsonb;');
  execute d;
  execute format('alter function %s set plan_cache_mode = ''force_custom_plan''', f);
end $$;

-- ================================================================ D. my own plans first
create or replace function public.my_plans(p_tab text) returns setof public.events
language sql stable security definer set search_path = '' as $$
  select e.* from public.events e
  where e.id in (select h.id from public.events h where h.host = auth.uid()
                 union select r.event_id from public.event_rsvps r where r.user_id = auth.uid()
                   and r.status = any (case when p_tab = 'together' then array['going', 'maybe'] else array['going'] end))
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

select pg_temp.patch('public.vybe_next(integer)',
  '  items as (
    select ''vote:''',
  '  mine as materialized (
    select ev.id from public.events ev, me where ev.host = me.id
    union select r.event_id from public.event_rsvps r, me where r.user_id = me.id and r.status in (''going'', ''maybe'')
  ),
  opened as materialized (
    select distinct x.item_id::uuid as id from public.rec_exposures x, me
     where x.user_id = me.id and x.item_kind = ''event'' and x.opened_at > now() - interval ''14 days''
  ),
  items as (
    select ''vote:''');
select pg_temp.patch('public.vybe_next(integer)',
  '    where d.closed_at is null and (d.closes_at is null',
  '    where d.event_id in (select mine.id from mine) and d.closed_at is null and (d.closes_at is null');
select pg_temp.patch('public.vybe_next(integer)',
  '    where e.starts_at > now() and e.starts_at <= now() + interval ''48 hours''',
  '    where e.id in (select mine.id from mine) and e.starts_at > now() and e.starts_at <= now() + interval ''48 hours''');
-- "offset 0" keeps the visibility check on the handful of plans the member opened, never on every upcoming plan.
select pg_temp.patch('public.vybe_next(integer)',
  '    from public.events e, me
    where e.id in (select x.item_id::uuid from public.rec_exposures x
                    where x.user_id = me.id and x.item_kind = ''event'' and x.opened_at > now() - interval ''14 days'')
      and e.starts_at > now()',
  '    from opened op cross join lateral (select ev.* from public.events ev where ev.id = op.id offset 0) e, me
    where e.starts_at > now()');

select pg_temp.patch('public.my_pulse()',
  '         where ev.status = ''active'' and ev.starts_at between now() and now() + interval ''14 days''',
  '         where ev.id in (select h.id from public.events h where h.host = me union select r2.event_id from public.event_rsvps r2 where r2.user_id = me and r2.status = ''going'')
           and ev.status = ''active'' and ev.starts_at between now() and now() + interval ''14 days''');
select pg_temp.patch('public.my_pulse()',
  '         where a.status = ''submitted'' and public.opportunity_manager(o.id)',
  '         where (o.created_by = me or o.organization_id in (select m.organization_id from public.organization_members m where m.user_id = me and m.status = ''active''))
           and a.status = ''submitted'' and public.opportunity_manager(o.id)');

-- ================================================================ E. notifications past 5,000 people
create table if not exists public.notify_backlog (
  id bigint generated always as identity primary key,
  recipients uuid[] not null, type text not null, pref text not null, actor uuid, entity_type text, entity_id uuid, dedupe_key text not null,
  attempts integer not null default 0, last_error text, created_at timestamptz not null default now()
);
alter table public.notify_backlog enable row level security;
revoke all on public.notify_backlog from public, anon, authenticated;

create or replace function public.notify_many(recipients uuid[], t text, pref text, actor uuid, etype text, eid uuid, dkey text) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer; ids uuid[] := recipients;
begin
  -- The first 5,000 are told now; the rest are queued in groups of 5,000 (notify_backlog_process, every minute).
  -- dedupe_key makes a repeated group harmless.
  if cardinality(ids) > 5000 then
    ids := array(select distinct x from unnest(recipients) x where x is not null);
    insert into public.notify_backlog (recipients, type, pref, actor, entity_type, entity_id, dedupe_key)
    select ids[s + 1 : s + 5000], t, notify_many.pref, notify_many.actor, etype, eid, dkey from generate_series(5000, cardinality(ids) - 1, 5000) s;
    ids := ids[1:5000];
  end if;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  select distinct p.id, t, notify_many.actor, etype, eid, dkey
  from public.profiles p
  where p.id = any (ids) and p.id is distinct from notify_many.actor
    and coalesce((p.notif_prefs ->> notify_many.pref)::boolean, true)
    and (notify_many.actor is null or not public.is_blocked(p.id, notify_many.actor))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- A group that fails five times stays in the table with its error, for a person to look at.
create or replace function public.notify_backlog_process(p_limit integer default 40) returns integer
language plpgsql security definer set search_path = '' as $$
declare b public.notify_backlog; n integer := 0; started timestamptz := clock_timestamp();
begin
  for b in select * from public.notify_backlog where attempts < 5 order by id limit least(greatest(p_limit, 1), 200) for update skip locked loop
    begin
      perform public.notify_many(b.recipients, b.type, b.pref, b.actor, b.entity_type, b.entity_id, b.dedupe_key);
      delete from public.notify_backlog where id = b.id;
      n := n + 1;
    exception when others then
      update public.notify_backlog set attempts = attempts + 1, last_error = left(sqlerrm, 300) where id = b.id;
    end;
    exit when clock_timestamp() > started + interval '40 seconds';
  end loop;
  return n;
end $$;
revoke execute on function public.notify_backlog_process(integer) from public, anon, authenticated;

-- ================================================================ F. event queue
create index if not exists domain_events_done_idx on public.domain_events (processed_at) where processed_at is not null;
create or replace function public.domain_events_process(p_limit integer default 200) returns integer
language plpgsql security definer set search_path = '' as $$
declare e public.domain_events; n integer := 0; started timestamptz := clock_timestamp();
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  for e in select * from public.domain_events where processed_at is null and attempts < 5 order by id limit least(greatest(p_limit, 1), 20000) for update skip locked loop
    begin
      perform public.domain_event_handle(e);
      update public.domain_events set processed_at = now(), attempts = attempts + 1, last_error = null where id = e.id;
      n := n + 1;
    exception when others then
      update public.domain_events set attempts = attempts + 1, last_error = left(sqlerrm, 300) where id = e.id;
    end;
    exit when clock_timestamp() > started + interval '40 seconds';      -- the next minute carries on
  end loop;
  delete from public.domain_events where id in (select d.id from public.domain_events d where d.processed_at < now() - interval '30 days' order by d.processed_at limit 20000);
  return n;
end $$;

-- ================================================================ G. Discover's popular posts and discussions
-- Both added up their whole window (21 days of posts, 7 days of comments) on every visit. They now read the newest 20,000
-- reactions and the newest 50,000 comments: the same answer until VYBE is busier than that, and then what is popular now.
create index if not exists reactions_newest_idx on public.reactions (created_at desc);

create or replace function public.discovery_surprise(p_limit integer default 8) returns setof uuid
language sql stable security definer set search_path = '' as $$
  with hot as materialized (
    select x.post_id, count(*) as n from (select r.post_id from public.reactions r order by r.created_at desc limit 20000) x group by 1 having count(*) >= 3
  )
  select id from (
    select p.id
      from hot h join public.posts p on p.id = h.post_id
     where p.visibility = 'public' and p.moderation_state = 'published' and not p.is_reel
       and p.space_id is null and p.community_id is null and p.release_at is null
       and p.created_at > now() - interval '21 days'
       and p.author <> auth.uid()
       and not public.are_friends(auth.uid(), p.author)
       and not exists (select 1 from public.follows f where f.follower = auth.uid() and f.target_type = 'profile' and f.target_id = p.author)
       and (p.organization_id is null or not exists (select 1 from public.follows f where f.follower = auth.uid() and f.target_type = 'organization' and f.target_id = p.organization_id))
       and not exists (select 1 from public.feed_prefs fp where fp.user_id = auth.uid() and fp.target_id in (p.id, p.author))
       and not exists (select 1 from public.reactions r where r.post_id = p.id and r.user_id = auth.uid())
       and not public.is_blocked(auth.uid(), p.author)
       and not public.is_minor(p.author)
       and public.restriction_now(p.author) is null
       and not exists (select 1 from public.moderation_cases mc where mc.status = 'open' and (mc.entity_id = p.id or mc.subject_user = p.author))
       and public.can_view_post(p)
     order by h.n desc limit 60) best
   order by random()
   limit least(greatest(p_limit, 1), 12)
$$;

select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  '  since timestamptz :=', '  friends uuid[]; since timestamptz :=');
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  '  return query
  with active as (', '  select coalesce(array_agg(case when f.requester = u then f.addressee else f.requester end), ''{}'') into friends
    from public.friendships f where f.status = ''accepted'' and (f.requester = u or f.addressee = u);
  return query
  with active as (');
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  'filter (where c.author <> u and public.are_friends(u, c.author))', 'filter (where c.author = any (friends))');
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  '    from public.comments c
    where c.created_at >= since and c.moderation_state = ''published'' and c.hidden_at is null
    group by c.post_id',
  '    from (select k.post_id, k.author, k.created_at from public.comments k
           where k.created_at >= since and k.moderation_state = ''published'' and k.hidden_at is null order by k.created_at desc limit 50000) c
    group by c.post_id');
-- Rank first; look up the shown comment only for the discussions on the page.
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  '          and m.hidden_at is null and m.body ilike pat))
  )', '          and m.hidden_at is null and m.body ilike pat))
    order by ((a.ppl * 3 + a.n + a.fr * 4)::numeric / power(extract(epoch from (now() - a.last_at)) / 3600 + 2, 1.2)) desc, a.last_at desc, p.id
    limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0)
  )');
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)',
  '  limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0);
end', ';      -- the page was cut above
end');

-- ================================================================ H. Trending: nearby first
-- event_scores took the 400 soonest plans in the whole country and only then kept the nearby ones, so a member saw fewer
-- local plans the more VYBE listed elsewhere. It also read every past plan to reach today's. It now picks nearby plans
-- first, from today on, plus plans longer than a day that are still running.
create index if not exists events_long_idx on public.events (ends_at) where ends_at - starts_at > interval '1 day';
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)',
  '  min_u int := (s->>''min_unique'')::int;',
  '  min_u int := (s->>''min_unique'')::int; blocked uuid[]; friends uuid[];
  dlat double precision := least(coalesce(p_radius_km, 100), 500) / 110; dlng double precision := least(coalesce(p_radius_km, 100), 500) / 110 / greatest(0.1, cos(radians(p_lat)));');
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)',
  '  return query
  with cand as (',
  '  select coalesce(array_agg(case when b.blocker = me then b.blocked else b.blocker end), ''{}'') into blocked from public.blocks b where b.blocker = me or b.blocked = me;
  select coalesce(array_agg(case when f.requester = me then f.addressee else f.requester end), ''{}'') into friends from public.friendships f where f.status = ''accepted'' and (f.requester = me or f.addressee = me);
  return query
  with soon as materialized (
    (select e.id from public.events e where e.status = ''active'' and e.visibility = ''public'' and e.starts_at between now() - interval ''1 day'' and now() + interval ''120 days''
        and (p_lat is null or (e.lat between p_lat - dlat and p_lat + dlat and e.lng between p_lng - dlng and p_lng + dlng)) order by e.starts_at limit 1000)
    union
    (select e.id from public.events e where e.ends_at - e.starts_at > interval ''1 day'' and e.ends_at >= now() and e.starts_at <= now() and e.status = ''active'' and e.visibility = ''public''
        and (p_lat is null or (e.lat between p_lat - dlat and p_lat + dlat and e.lng between p_lng - dlng and p_lng + dlng)) order by e.starts_at desc limit 400)
  ), cand as (');
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)',
  '    where e.status = ''active'' and e.visibility = ''public'' and e.host <> me',
  '    where e.id in (select soon.id from soon) and e.status = ''active'' and e.visibility = ''public'' and e.host <> me');
-- A public plan outside a community is visible to everyone who is not blocked, so only community plans need the full check.
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)',
  '      and public.can_view_event(e)
      and not public.is_blocked(me, e.host)',
  '      and e.host <> all (blocked) and (e.community_id is null or public.can_view_event(e))');
-- The six counts per plan become one pass over the replies and one over the orders of the plans being ranked.
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)', '  ), counted as (
', '  ), rsvps as (
    -- every count in one pass over the replies to these plans
    select x.event_id, count(*) as going_all,
      count(*) filter (where v.ok and not v.team) as going_q,
      count(*) filter (where v.ok and not v.team and x.updated_at > now() - interval ''7 days'') as going7,
      count(*) filter (where v.ok and x.updated_at <= now() - interval ''7 days'' and x.updated_at > now() - interval ''21 days'') as going_prev,
      count(*) filter (where x.user_id = any (friends) and x.user_id <> all (blocked)) as friends_going
    from near n join public.event_rsvps x on x.event_id = n.id and x.status = ''going''
    left join public.profiles pr on pr.id = x.user_id
    left join public.organization_members om on om.organization_id = n.organization_id and om.user_id = x.user_id
    cross join lateral (select coalesce(x.user_id <> n.host and pr.created_at < now() - age, false) as ok, om.user_id is not null as team) v
    group by x.event_id
  ), sales as (
    select o.event_id, count(distinct o.buyer) as buyers_q, count(distinct o.buyer) filter (where o.paid_at > now() - interval ''7 days'') as buyers7
    from near n join public.orders o on o.event_id = n.id and o.status in (''paid'', ''partially_refunded'') and o.buyer <> n.host
    join public.profiles pr on pr.id = o.buyer and pr.created_at < now() - age
    group by o.event_id
  ), counted as (
');
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)', '    select n.*,
      (select count(*) from public.event_rsvps x where x.event_id = n.id and x.status = ''going'') as going_all,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = ''going'' and x.user_id <> n.host and pr.created_at < now() - age
          and not exists (select 1 from public.organization_members om where om.organization_id = n.organization_id and om.user_id = x.user_id)) as going_q,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = ''going'' and x.updated_at > now() - interval ''7 days'' and x.user_id <> n.host and pr.created_at < now() - age
          and not exists (select 1 from public.organization_members om where om.organization_id = n.organization_id and om.user_id = x.user_id)) as going7,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = ''going'' and x.updated_at <= now() - interval ''7 days'' and x.updated_at > now() - interval ''21 days''
          and x.user_id <> n.host and pr.created_at < now() - age) as going_prev,
      (select count(distinct o.buyer) from public.orders o join public.profiles pr on pr.id = o.buyer
        where o.event_id = n.id and o.status in (''paid'', ''partially_refunded'') and o.buyer <> n.host and pr.created_at < now() - age) as buyers_q,
      (select count(distinct o.buyer) from public.orders o join public.profiles pr on pr.id = o.buyer
        where o.event_id = n.id and o.status in (''paid'', ''partially_refunded'') and o.paid_at > now() - interval ''7 days'' and o.buyer <> n.host and pr.created_at < now() - age) as buyers7,
      (select count(*) from public.event_rsvps x where x.event_id = n.id and x.status = ''going'' and x.user_id <> me and public.are_friends(me, x.user_id)
          and not public.is_blocked(me, x.user_id)) as friends_going,
', '    select n.*, coalesce(g.going_all, 0) as going_all, coalesce(g.going_q, 0) as going_q, coalesce(g.going7, 0) as going7, coalesce(g.going_prev, 0) as going_prev,
      coalesce(b.buyers_q, 0) as buyers_q, coalesce(b.buyers7, 0) as buyers7, coalesce(g.friends_going, 0) as friends_going,
');
select pg_temp.patch('public.event_scores(double precision, double precision, double precision)', '    from near n
  ), scored as (', '    from near n left join rsvps g on g.event_id = n.id left join sales b on b.event_id = n.id
  ), scored as (');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  'friends uuid[]; pool uuid[];', 'friends uuid[]; pool uuid[]; blocked uuid[];');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  '  select coalesce(array_agg(z.id), ''{}'') into pool from (',
  '  select coalesce(array_agg(case when b.blocker = me then b.blocked else b.blocker end), ''{}'') into blocked from public.blocks b where b.blocker = me or b.blocked = me;
  select coalesce(array_agg(z.id), ''{}'') into pool from (');
select pg_temp.patch('public.feed_suggestions(double precision, double precision, integer)',
  '      and (e.host is null or not public.is_blocked(me, e.host))
      and public.can_view_event(e)
  ),',
  '      and e.host <> all (blocked) and (e.community_id is null or public.can_view_event(e))
  ),');

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-domain-events', '* * * * *', 'select public.domain_events_process(20000)');
    perform cron.schedule('vybe-notify-backlog', '* * * * *', 'select public.notify_backlog_process(40)');
    perform cron.schedule('vybe-expire-orders', '* * * * *', 'select public.expire_orders()');
    perform cron.schedule('vybe-ticket-units', '37 3 * * *', 'select public.ticket_units_reconcile()');
  end if;
end $$;
