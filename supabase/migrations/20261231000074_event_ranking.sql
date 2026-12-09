-- Migration 74: one explainable event ranking, shared by Home, Discover and the Home billboard.
--
-- Replaces the body of trending_events (same arguments, same fields, plus "why" and "scores") and adds event_rails,
-- which returns the same candidates split five ways: popular, trending, momentum, friends and recommended.
-- Nothing is invented: every number is a count of real RSVPs, ticket buyers, friendships or follows.
--
-- Anti-manipulation, applied before anything is counted:
--   * people, not rows: one RSVP per person (the table's key) and ticket BUYERS, not tickets, so one account buying
--     fifty tickets counts once;
--   * new accounts (younger than min_account_days) are not counted at all;
--   * the host and members of the hosting organisation are not counted for their own event;
--   * growth is damped (square root and logarithm), and "Trending" needs at least min_unique different people this week;
--   * a host the viewer muted or blocked (either way) never appears.
--
-- Weights live in site_settings under 'event_ranking' (admin only, every value clamped), with defaults below.

alter table public.site_settings drop constraint if exists site_settings_key_check;
alter table public.site_settings add constraint site_settings_key_check check (key in ('auth_hero', 'home_hero', 'event_ranking'));

create or replace function public.event_ranking_settings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('going', 1, 'tickets', 2, 'recent_going', 2, 'recent_tickets', 3, 'friends', 4, 'follows', 3,
                            'soon', 2, 'distance', 1, 'min_unique', 3, 'min_account_days', 3)
         || coalesce((select published from public.site_settings where key = 'event_ranking'), '{}'::jsonb);
$$;

create or replace function public.save_event_ranking_settings(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  v := '{}'::jsonb;
  -- every weight is a number from 0 to 10; the two thresholds are whole numbers in a sensible range
  select jsonb_object_agg(k, least(10, greatest(0, coalesce((p->>k)::numeric, (public.event_ranking_settings()->>k)::numeric)))) into v
    from unnest(array['going', 'tickets', 'recent_going', 'recent_tickets', 'friends', 'follows', 'soon', 'distance']) k;
  v := v || jsonb_build_object(
    'min_unique', least(50, greatest(1, coalesce((p->>'min_unique')::int, 3))),
    'min_account_days', least(60, greatest(0, coalesce((p->>'min_account_days')::int, 3))));
  insert into public.site_settings (key, published, published_by, published_at, updated_by, updated_at) values ('event_ranking', v, auth.uid(), now(), auth.uid(), now())
  on conflict (key) do update set published = excluded.published, published_by = excluded.published_by, published_at = excluded.published_at, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'event_ranking.settings', 'site_settings', v);
  return v;
end $$;

-- The scored candidates for the signed-in viewer. Internal: only the two functions below call it.
create or replace function public.event_scores(p_lat double precision, p_lng double precision, p_radius_km double precision)
returns table (id uuid, title text, starts_at timestamptz, timezone text, city text, venue text, cover_path text, going bigint, price_from_cents integer,
               hot boolean, popular numeric, trending numeric, momentum numeric, friends bigint, follows boolean, recommended numeric, why jsonb)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me uuid := auth.uid();
  s jsonb := public.event_ranking_settings();
  age interval := make_interval(days => (s->>'min_account_days')::int);
  min_u int := (s->>'min_unique')::int;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  return query
  with cand as (
    select e.id, e.title, e.starts_at, e.timezone, e.city, e.venue, e.cover_path, e.host, e.organization_id,
      case when p_lat is null or e.lat is null or e.lng is null then null
           else 6371 * 2 * asin(least(1, sqrt(power(sin(radians(e.lat - p_lat) / 2), 2) + cos(radians(p_lat)) * cos(radians(e.lat)) * power(sin(radians(e.lng - p_lng) / 2), 2)))) end as km
    from public.events e
    where e.status = 'active' and e.visibility = 'public' and e.host <> me
      and coalesce(e.ends_at, e.starts_at + interval '4 hours') >= now() and e.starts_at <= now() + interval '120 days'
      and public.can_view_event(e)
      and not public.is_blocked(me, e.host)
      and not exists (select 1 from public.feed_prefs f where f.user_id = me and f.kind = 'mute' and f.target_id = e.host)
    order by e.starts_at
    limit 400
  ), near as (
    select c.* from cand c where p_lat is null or (c.km is not null and c.km <= least(coalesce(p_radius_km, 100), 500))
  ), counted as (
    -- "q" = qualifying people: old enough accounts, not the host, not the hosting organisation's own members
    select n.*,
      (select count(*) from public.event_rsvps x where x.event_id = n.id and x.status = 'going') as going_all,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = 'going' and x.user_id <> n.host and pr.created_at < now() - age
          and not exists (select 1 from public.organization_members om where om.organization_id = n.organization_id and om.user_id = x.user_id)) as going_q,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = 'going' and x.updated_at > now() - interval '7 days' and x.user_id <> n.host and pr.created_at < now() - age
          and not exists (select 1 from public.organization_members om where om.organization_id = n.organization_id and om.user_id = x.user_id)) as going7,
      (select count(*) from public.event_rsvps x join public.profiles pr on pr.id = x.user_id
        where x.event_id = n.id and x.status = 'going' and x.updated_at <= now() - interval '7 days' and x.updated_at > now() - interval '21 days'
          and x.user_id <> n.host and pr.created_at < now() - age) as going_prev,
      (select count(distinct o.buyer) from public.orders o join public.profiles pr on pr.id = o.buyer
        where o.event_id = n.id and o.status in ('paid', 'partially_refunded') and o.buyer <> n.host and pr.created_at < now() - age) as buyers_q,
      (select count(distinct o.buyer) from public.orders o join public.profiles pr on pr.id = o.buyer
        where o.event_id = n.id and o.status in ('paid', 'partially_refunded') and o.paid_at > now() - interval '7 days' and o.buyer <> n.host and pr.created_at < now() - age) as buyers7,
      (select count(*) from public.event_rsvps x where x.event_id = n.id and x.status = 'going' and x.user_id <> me and public.are_friends(me, x.user_id)
          and not public.is_blocked(me, x.user_id)) as friends_going,
      exists (select 1 from public.follows f where f.follower = me and ((f.target_type = 'profile' and f.target_id = n.host)
          or (f.target_type = 'organization' and f.target_id = n.organization_id))) as follows_host,
      (select min(t.price_cents) from public.ticket_types t where t.event_id = n.id and t.status = 'active') as price_from
    from near n
  ), scored as (
    select c.*,
      (c.going7 + c.buyers7) >= min_u as is_hot,
      ((s->>'going')::numeric * ln(1 + c.going_q) + (s->>'tickets')::numeric * ln(1 + c.buyers_q))::numeric(10,3) as s_popular,
      ((s->>'recent_going')::numeric * sqrt(c.going7) + (s->>'recent_tickets')::numeric * sqrt(c.buyers7))::numeric(10,3) as s_trending,
      (case when (c.going7 + c.buyers7) >= min_u then (c.going7 + c.buyers7)::numeric / greatest(1, c.going_prev / 2.0) else 0 end)::numeric(10,3) as s_momentum,
      c.starts_at <= now() + interval '14 days' as is_soon
    from counted c
  )
  select x.id, x.title, x.starts_at, x.timezone, x.city, x.venue, x.cover_path, x.going_all, x.price_from, x.is_hot,
    x.s_popular, x.s_trending, x.s_momentum, x.friends_going, x.follows_host,
    (x.s_trending + 0.5 * x.s_popular + (s->>'friends')::numeric * ln(1 + x.friends_going) + case when x.follows_host then (s->>'follows')::numeric else 0 end
      + case when x.is_soon then (s->>'soon')::numeric else 0 end - (s->>'distance')::numeric * coalesce(x.km, 0) / 50)::numeric(10,3),
    -- the reasons, strongest first, so a card can say why it is there
    (select coalesce(jsonb_agg(r), '[]'::jsonb) from (
      select jsonb_build_object('code', 'friends_going', 'n', x.friends_going) r where x.friends_going > 0
      union all select jsonb_build_object('code', 'follows_host') where x.follows_host
      union all select jsonb_build_object('code', 'trending', 'n', x.going7 + x.buyers7) where x.is_hot
      union all select jsonb_build_object('code', 'popular', 'n', x.going_q + x.buyers_q) where x.going_q + x.buyers_q >= min_u
      union all select jsonb_build_object('code', 'near', 'km', round(x.km)) where x.km is not null and x.km <= 25
      union all select jsonb_build_object('code', 'soon') where x.is_soon) z)
  from scored x;
end $$;

create or replace function public.trending_events(p_lat double precision default null, p_lng double precision default null, p_radius_km double precision default 100, p_limit integer default 8) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'starts_at', t.starts_at, 'timezone', t.timezone, 'city', t.city, 'venue', t.venue,
      'cover_path', t.cover_path, 'going', t.going, 'price_from_cents', t.price_from_cents, 'trending', t.hot, 'score', t.trending, 'why', t.why) order by t.hot desc, t.trending desc, t.popular desc, t.starts_at), '[]'::jsonb)
  from (select * from public.event_scores(p_lat, p_lng, p_radius_km) order by hot desc, trending desc, popular desc, starts_at limit least(greatest(p_limit, 1), 20)) t;
$$;

-- The same candidates, five ways. A list is empty rather than padded when nothing qualifies.
create or replace function public.event_rails(p_lat double precision default null, p_lng double precision default null, p_radius_km double precision default 100, p_limit integer default 10) returns jsonb
language sql stable security definer set search_path = '' as $$
  with sc as materialized (select * from public.event_scores(p_lat, p_lng, p_radius_km)),
  lim as (select least(greatest(coalesce(p_limit, 10), 1), 20) as n)
  select jsonb_build_object(
    'popular',     (select coalesce(jsonb_agg(to_jsonb(t) order by t.popular desc, t.starts_at), '[]') from (select * from sc where popular > 0 order by popular desc, starts_at limit (select n from lim)) t),
    'trending',    (select coalesce(jsonb_agg(to_jsonb(t) order by t.trending desc, t.starts_at), '[]') from (select * from sc where hot order by trending desc, starts_at limit (select n from lim)) t),
    'momentum',    (select coalesce(jsonb_agg(to_jsonb(t) order by t.momentum desc, t.starts_at), '[]') from (select * from sc where momentum > 1 order by momentum desc, starts_at limit (select n from lim)) t),
    'friends',     (select coalesce(jsonb_agg(to_jsonb(t) order by t.friends desc, t.starts_at), '[]') from (select * from sc where friends > 0 order by friends desc, starts_at limit (select n from lim)) t),
    'recommended', (select coalesce(jsonb_agg(to_jsonb(t) order by t.recommended desc, t.starts_at), '[]') from (select * from sc order by recommended desc, starts_at limit (select n from lim)) t));
$$;

revoke execute on function public.event_scores(double precision, double precision, double precision) from public, anon, authenticated;
revoke execute on function public.event_ranking_settings(), public.save_event_ranking_settings(jsonb), public.event_rails(double precision, double precision, double precision, integer) from public, anon;
grant execute on function public.event_ranking_settings(), public.save_event_ranking_settings(jsonb), public.event_rails(double precision, double precision, double precision, integer) to authenticated;
