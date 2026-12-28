-- Undo update 131. Puts back the previous versions of the functions it changed and removes its triggers and tables.
-- Safe while VYBE is open; the app falls back by itself. The new indexes are harmless and stay. Run it only if update 131 causes a problem.
begin;
do $$ begin if exists (select 1 from public.notify_backlog) then perform public.notify_backlog_process(200); end if;
  if exists (select 1 from public.notify_backlog where attempts < 5) then raise exception 'Some notifications are still queued. Wait a minute and run this again.'; end if; end $$;
do $$ begin if exists (select 1 from pg_extension where extname = 'pg_cron') then perform cron.unschedule(jobname) from cron.job where jobname in ('vybe-notify-backlog', 'vybe-ticket-units');
  perform cron.schedule('vybe-domain-events', '* * * * *', 'select public.domain_events_process(500)'); end if; end $$;
CREATE OR REPLACE FUNCTION public.create_order(p_event uuid, p_items jsonb, p_provider text, p_idem text, p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid(); ev public.events; cfg public.platform_config; ord public.orders; pol public.fee_policies; snap jsonb;
  it jsonb; tt public.ticket_types; q integer; subtotal bigint := 0; total_units integer := 0; mine integer; link public.promoter_links;
  stream_units integer := 0; delivery bigint := 0; commission bigint; commission_vat bigint := 0;
begin
  if uid is null then raise exception 'Sign in to buy tickets' using errcode = '28000'; end if;
  if exists (select 1 from public.buyer_flags where user_id = uid) then raise exception 'Purchases are disabled for this account. Please contact support.'; end if;
  if public.purchases_restricted(uid) then raise exception 'Purchases are paused on this account while VYBE checks recent payment activity. Contact support if this is a mistake.'; end if;
  if p_provider is null or p_provider not in ('payfast','ozow') then raise exception 'Choose PayFast or Ozow'; end if;
  if p_idem is null or char_length(p_idem) < 8 then raise exception 'Missing idempotency key'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 10 then raise exception 'Choose at least one ticket'; end if;
  if (select count(distinct e->>'ticket_type_id') from jsonb_array_elements(p_items) e) <> jsonb_array_length(p_items) then raise exception 'Each ticket type can appear once per order'; end if;

  select * into ord from public.orders where buyer = uid and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', ord.id, 'status', ord.status, 'total_cents', ord.total_cents, 'fee_cents', ord.fee_cents, 'subtotal_cents', ord.subtotal_cents, 'expires_at', ord.expires_at); end if;

  select * into cfg from public.platform_config where id;
  select * into ev from public.events e where e.id = p_event;
  if not found or ev.status <> 'active' or not public.can_view_event(ev) then raise exception 'This event is not available'; end if;
  if coalesce(ev.ends_at, ev.starts_at + interval '6 hours') < now() then raise exception 'This event has ended'; end if;

  if (select count(*) from public.orders where buyer = uid and created_at > now() - interval '10 minutes') >= 6 then raise exception 'Too many attempts. Please wait a few minutes.'; end if;
  if (select count(*) from public.orders where buyer = uid and created_at > now() - interval '24 hours') >= 30 then raise exception 'Daily purchase limit reached.'; end if;
  if (select count(*) from public.orders where buyer = uid and status = 'pending' and expires_at > now()) >= 3 then raise exception 'Finish or cancel your pending orders first.'; end if;

  -- Lock ticket types in a fixed order (by id) so two orders for the same types can never deadlock.
  for it in select e from jsonb_array_elements(p_items) e order by e->>'ticket_type_id' loop
    q := (it->>'qty')::integer;
    select * into tt from public.ticket_types where id = (it->>'ticket_type_id')::uuid and event_id = p_event for update;
    if not found then raise exception 'Unknown ticket type'; end if;
    if tt.status <> 'active' then raise exception '% is not on sale', tt.name; end if;
    if tt.sales_start is not null and tt.sales_start > now() then raise exception '% is not on sale yet', tt.name; end if;
    if tt.sales_end is not null and tt.sales_end < now() then raise exception 'Sales for % have closed', tt.name; end if;
    if q is null or q < 1 or q > tt.max_per_order then raise exception 'You can buy 1 to % of %', tt.max_per_order, tt.name; end if;
    if public.ticket_units_taken(tt.id) + q > tt.quantity_total then raise exception '% is sold out', tt.name; end if;
    if tt.access_mode = 'stream' and not exists (select 1 from public.event_broadcasts b where b.event_id = p_event and b.status <> 'cancelled') then
      raise exception '% is for a broadcast that is no longer planned', tt.name;
    end if;
    subtotal := subtotal + tt.price_cents::bigint * q;
    total_units := total_units + q * tt.group_size;
    if tt.access_mode = 'stream' and tt.price_cents > 0 then stream_units := stream_units + q * tt.group_size; end if;
  end loop;
  if total_units > cfg.max_tickets_per_order then raise exception 'You can buy up to % tickets per order', cfg.max_tickets_per_order; end if;
  select count(*) into mine from public.tickets where owner = uid and event_id = p_event and status in ('valid','used');
  if mine + total_units > 20 then raise exception 'Ticket limit per person reached for this event'; end if;

  -- Paid sales need VYBE's review of the event; free tickets do not.
  if subtotal > 0 and cfg.require_sales_review and ev.sales_review <> 'approved' then
    raise exception 'Ticket sales for this event open once VYBE has reviewed it';
  end if;

  pol := public.fee_policy_for(p_event);
  if subtotal > 0 and pol.id is null then raise exception 'Ticket sales are not configured yet'; end if;
  snap := public.price_order(pol, subtotal, total_units, cfg.vat_registered, cfg.vat_rate_bps);
  if (snap->>'total_cents')::bigint > 0 and (snap->>'total_cents')::bigint < 500 then raise exception 'The minimum card/EFT payment is R5.00'; end if;

  -- Stream-only tickets: the broadcast delivery charge joins VYBE's commission (VAT-inclusive like the rest).
  if stream_units > 0 then
    delivery := stream_units::bigint * greatest(0, coalesce((cfg.broadcast_settings->>'delivery_fee_cents')::int, 0));
    commission := least(subtotal, (snap->>'commission_cents')::bigint + delivery);
    delivery := commission - (snap->>'commission_cents')::bigint;
    if cfg.vat_registered then
      commission_vat := div(commission::numeric * cfg.vat_rate_bps + div(10000 + cfg.vat_rate_bps, 2), 10000 + cfg.vat_rate_bps)::bigint;
    end if;
    snap := snap || jsonb_build_object('stream_units', stream_units, 'broadcast_delivery_cents', delivery,
              'broadcast_delivery_fee_cents', coalesce((cfg.broadcast_settings->>'delivery_fee_cents')::int, 0),
              'commission_cents', commission, 'commission_vat_cents', commission_vat, 'organizer_net_cents', subtotal - commission);
  end if;

  -- A promoter link counts only for its own event, while active, and never for the promoter's own purchase.
  if coalesce(btrim(p_ref), '') <> '' then
    select * into link from public.promoter_links where code = upper(btrim(p_ref)) and event_id = p_event and active;
    if found and link.promoter = uid then perform public.risk_signal('self_referral', 'user', uid, jsonb_build_object('link', link.id)); link := null; end if;
  end if;
  insert into public.orders (buyer, event_id, provider, subtotal_cents, fee_cents, fee_vat_cents, total_cents, idempotency_key, expires_at,
                             fee_policy_id, pricing, commission_cents, commission_vat_cents, organizer_net_cents, referral_link_id)
  values (uid, p_event, case when subtotal = 0 then 'free' else p_provider end, subtotal, (snap->>'buyer_fee_cents')::bigint, (snap->>'buyer_fee_vat_cents')::bigint,
          (snap->>'total_cents')::bigint, p_idem, now() + make_interval(mins => cfg.hold_minutes),
          pol.id, snap, (snap->>'commission_cents')::bigint, (snap->>'commission_vat_cents')::bigint, (snap->>'organizer_net_cents')::bigint, case when subtotal > 0 then link.id end)
  returning * into ord;
  for it in select * from jsonb_array_elements(p_items) loop
    insert into public.order_items (order_id, ticket_type_id, qty, unit_price_cents)
    select ord.id, t.id, (it->>'qty')::integer, t.price_cents from public.ticket_types t where t.id = (it->>'ticket_type_id')::uuid;
  end loop;

  if ord.total_cents = 0 then perform public.issue_tickets(ord.id, 'free', null); select * into ord from public.orders where id = ord.id; end if;
  return jsonb_build_object('id', ord.id, 'status', ord.status, 'total_cents', ord.total_cents, 'fee_cents', ord.fee_cents, 'subtotal_cents', ord.subtotal_cents, 'expires_at', ord.expires_at);
end $function$
;
CREATE OR REPLACE FUNCTION public.discover_events(p_q text DEFAULT NULL::text, p_group text DEFAULT NULL::text, p_categories text[] DEFAULT NULL::text[], p_format text DEFAULT NULL::text, p_free boolean DEFAULT NULL::boolean, p_from timestamp with time zone DEFAULT now(), p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_radius_km double precision DEFAULT NULL::double precision, p_followed boolean DEFAULT false, p_friends boolean DEFAULT false, p_saved boolean DEFAULT false, p_sort text DEFAULT 'soonest'::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r jsonb; me uuid := auth.uid(); q text := nullif(btrim(replace(replace(coalesce(p_q, ''), '%', ''), '_', '')), ''); rad double precision := least(coalesce(p_radius_km, 100), 500);
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  with base as (
    select e.*,
      case when p_lat is not null and e.lat is not null and e.lng is not null then
        6371 * 2 * asin(least(1, sqrt(power(sin(radians(e.lat - p_lat) / 2), 2) + cos(radians(p_lat)) * cos(radians(e.lat)) * power(sin(radians(e.lng - p_lng) / 2), 2)))) end as km
    from public.events e
    where e.status = 'active' and e.visibility = 'public'
      and coalesce(e.ends_at, e.starts_at + interval '4 hours') >= p_from and (p_to is null or e.starts_at <= p_to)
      and (p_group is null or e.category in (select slug from public.event_categories where group_key = p_group and active))
      and (p_categories is null or e.category = any (p_categories))
      and (p_format is null or (p_format = 'online' and e.format in ('online', 'hybrid')) or (p_format = 'in_person' and e.format in ('in_person', 'hybrid')))
      and (p_free is null or (p_free and coalesce(e.price_cents, 0) = 0 and not exists (select 1 from public.ticket_types t where t.event_id = e.id and t.status = 'active' and t.price_cents > 0))
                          or (not p_free and (coalesce(e.price_cents, 0) > 0 or exists (select 1 from public.ticket_types t where t.event_id = e.id and t.status = 'active' and t.price_cents > 0))))
      and public.can_view_event(e)
  ), located as (
    select * from base where p_lat is null or (km is not null and km <= rad) or (km is null and format = 'online')
  ), filtered as (
    select l.*,
      exists (select 1 from public.follows f where f.follower = me and ((f.target_type = 'profile' and f.target_id = l.host) or (f.target_type = 'organization' and f.target_id = l.organization_id))) as followed
    from located l
    where (q is null or l.title ilike '%' || q || '%' or l.venue ilike '%' || q || '%' or l.city ilike '%' || q || '%' or l.location ilike '%' || q || '%'
           or exists (select 1 from public.event_lineup a where a.event_id = l.id and a.name ilike '%' || q || '%')
           or exists (select 1 from public.profiles h where h.id = l.host and (h.display_name ilike '%' || q || '%' or h.username ilike '%' || q || '%'))
           or exists (select 1 from public.organizations o where o.id = l.organization_id and o.name ilike '%' || q || '%'))
      and (not p_saved or exists (select 1 from public.event_saves s where s.user_id = me and s.event_id = l.id))
  ), shaped as (
    select f.*, fr.n as friends_going, fr.avatars as friend_avatars from filtered f
    left join lateral (
      select count(*) as n, (array_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path)))[1:3] as avatars
      from public.event_rsvps r join public.profiles p on p.id = r.user_id
      where r.event_id = f.id and r.status = 'going' and r.user_id <> me and (r.visibility in ('public', 'friends')) and public.are_friends(me, r.user_id)
    ) fr on true
    where (not p_followed or f.followed) and (not p_friends or coalesce(fr.n, 0) > 0)
  ), page as (
    select * from shaped order by case when p_sort = 'nearest' then coalesce(km, 1e9) end, starts_at, id
    limit least(greatest(p_limit, 1), 40) offset greatest(p_offset, 0)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pg.id, 'title', pg.title, 'starts_at', pg.starts_at, 'ends_at', pg.ends_at, 'timezone', pg.timezone, 'city', pg.city, 'venue', pg.venue, 'location', pg.location,
    'cover_path', pg.cover_path, 'category', pg.category, 'category_label', (select c.label from public.event_categories c where c.slug = pg.category),
    'format', pg.format, 'lat', pg.lat, 'lng', pg.lng, 'distance_km', round(pg.km::numeric, 1), 'source', pg.source, 'source_name', pg.source_name,
    'price_from_cents', (select min(t.price_cents) from public.ticket_types t where t.event_id = pg.id and t.status = 'active'), 'price_cents', pg.price_cents, 'currency', pg.currency, 'has_tickets', exists (select 1 from public.ticket_types t where t.event_id = pg.id and t.status = 'active'),
    'going', (select count(*) from public.event_rsvps x where x.event_id = pg.id and x.status = 'going'),
    'friends_going', coalesce(pg.friends_going, 0), 'friend_avatars', coalesce(pg.friend_avatars, '{}'),
    'followed', pg.followed,
    'live', exists (select 1 from public.live_streams ls where ls.event_id = pg.id and ls.status = 'live' and ls.visibility = 'public'),
    'artists', (select coalesce(jsonb_agg(a.name order by a.sort), '[]') from (select name, sort from public.event_lineup where event_id = pg.id order by sort limit 3) a),
    'host', (select jsonb_build_object('id', h.id, 'username', h.username, 'display_name', h.display_name, 'avatar_path', h.avatar_path) from public.profiles h where h.id = pg.host),
    'org', (select jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug, 'verified', o.verified_at is not null) from public.organizations o where o.id = pg.organization_id)
  ) order by case when p_sort = 'nearest' then coalesce(pg.km, 1e9) end, pg.starts_at, pg.id), '[]'::jsonb) into r from page pg;
  return r;
end $function$
;
CREATE OR REPLACE FUNCTION public.discovery_surprise(p_limit integer DEFAULT 8)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select id from (
    select p.id, (select count(*) from public.reactions r where r.post_id = p.id) n
      from public.posts p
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
     order by n desc limit 60) best
   where n >= 3
   order by random()
   limit least(greatest(p_limit, 1), 12)
$function$
;
CREATE OR REPLACE FUNCTION public.domain_events_process(p_limit integer DEFAULT 200)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.domain_events; n integer := 0;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  for e in select * from public.domain_events where processed_at is null and attempts < 5 order by id limit least(greatest(p_limit, 1), 1000) for update skip locked loop
    begin
      perform public.domain_event_handle(e);
      update public.domain_events set processed_at = now(), attempts = attempts + 1, last_error = null where id = e.id;
      n := n + 1;
    exception when others then
      update public.domain_events set attempts = attempts + 1, last_error = left(sqlerrm, 300) where id = e.id;
    end;
  end loop;
  delete from public.domain_events where processed_at < now() - interval '30 days';
  return n;
end $function$
;
CREATE OR REPLACE FUNCTION public.event_scores(p_lat double precision, p_lng double precision, p_radius_km double precision)
 RETURNS TABLE(id uuid, title text, starts_at timestamp with time zone, timezone text, city text, venue text, cover_path text, going bigint, price_from_cents integer, hot boolean, popular numeric, trending numeric, momentum numeric, friends bigint, follows boolean, recommended numeric, why jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;
CREATE OR REPLACE FUNCTION public.feed_suggestions(p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me uuid := auth.uid(); mine text[]; lim integer := least(greatest(coalesce(p_limit, 10), 1), 20); ev jsonb; ar jsonb; pe jsonb; friends uuid[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select coalesce(interests, '{}') into mine from public.profiles where id = me;
  -- Worked out once instead of per row (measured: the per-row friend checks were most of the cost).
  select coalesce(array_agg(case when f.requester = me then f.addressee else f.requester end), '{}') into friends
    from public.friendships f where f.status = 'accepted' and (f.requester = me or f.addressee = me);

  -- ------------------------------------------------------------ events
  with interest_map(interest, slug) as (values
      ('Music', 'concerts'), ('Music', 'festivals'), ('Music', 'open-mic'), ('Nightlife', 'nightlife'), ('Nightlife', 'concerts'),
      ('Art', 'arts-culture'), ('Art', 'theatre'), ('Film', 'arts-culture'), ('Books', 'arts-culture'), ('Books', 'workshops'),
      ('Fashion', 'arts-culture'), ('Food', 'food'), ('Sport', 'sports'), ('Fitness', 'sports'), ('Outdoors', 'sports'), ('Outdoors', 'community'),
      ('Tech', 'workshops'), ('Tech', 'networking'), ('Wellness', 'workshops'), ('Volunteering', 'community'), ('Gaming', 'community'),
      ('Travel', 'festivals')),
  my_cats as (
    select e.category, count(*) as n from public.events e
    where e.category is not null and (
      e.id in (select r.event_id from public.event_rsvps r where r.user_id = me and r.status in ('going', 'maybe') and r.updated_at > now() - interval '180 days')
      or e.id in (select s.event_id from public.event_saves s where s.user_id = me and s.created_at > now() - interval '180 days'))
    group by e.category
  ),
  followed_orgs as (select o.id, lower(o.name) as lname from public.follows f join public.organizations o on o.id = f.target_id where f.follower = me and f.target_type = 'organization'),
  followed_people as (select f.target_id as id from public.follows f where f.follower = me and f.target_type = 'profile'),
  cand as (
    select e.*,
      case when p_lat is not null and e.lat is not null and e.lng is not null then
        6371 * 2 * asin(least(1, sqrt(power(sin(radians(e.lat - p_lat) / 2), 2) + cos(radians(p_lat)) * cos(radians(e.lat)) * power(sin(radians(e.lng - p_lng) / 2), 2)))) end as km
    from public.events e
    where e.status = 'active' and e.visibility = 'public'
      and e.starts_at between now() - interval '14 days' and now() + interval '60 days'   -- bounded, uses events_discover_idx
      and coalesce(e.ends_at, e.starts_at + interval '4 hours') >= now()
      and e.host is distinct from me
      and not exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me)
      and not exists (select 1 from public.event_saves s where s.event_id = e.id and s.user_id = me)
      and not exists (select 1 from public.suggestion_dismissals d where d.user_id = me and d.kind = 'event' and d.target_id = e.id)
      and (e.host is null or not public.is_blocked(me, e.host))
      and public.can_view_event(e)
  ),
  near as (select * from cand c where c.km is null or c.km <= 150 or c.format <> 'in_person'),
  -- RSVP counts for all candidates in one pass: everyone going, and friends going whose RSVP is visible to friends.
  counts as (
    select r.event_id, count(*) as going,
           count(*) filter (where r.user_id = any (friends) and r.visibility in ('public', 'friends')) as friends_going
    from public.event_rsvps r where r.status = 'going' and r.event_id in (select id from near) group by r.event_id
  ),
  lineup as (
    select distinct on (l.event_id) l.event_id, l.name from public.event_lineup l join followed_orgs fo on fo.lname = lower(l.name)
    where l.event_id in (select id from near) order by l.event_id, l.sort
  ),
  scored as (
    select c.*, coalesce(ct.friends_going, 0) as friends_going, fl.v as followed, la.name as lineup_followed, coalesce(mc.n, 0) as cat_n,
      exists (select 1 from interest_map im where im.slug = c.category and im.interest = any (mine)) as interest_hit,
      coalesce(ct.going, 0) as going,
      (4 * least(coalesce(ct.friends_going, 0), 3) + 3 * fl.v::int + 3 * (la.name is not null)::int + 2 * least(coalesce(mc.n, 0), 3) / 3.0
        + 1.5 * (exists (select 1 from interest_map im where im.slug = c.category and im.interest = any (mine)))::int
        + case when c.km is null then 0 else greatest(0, 2 * (1 - c.km / 150)) end
        + 0.5 * ln(1 + coalesce(ct.going, 0)) + case when c.starts_at < now() + interval '7 days' then 0.75 else 0 end) as score
    from near c
    left join counts ct on ct.event_id = c.id
    cross join lateral (select coalesce(c.host in (select id from followed_people), false) or coalesce(c.organization_id in (select id from followed_orgs), false) as v) fl
    left join lineup la on la.event_id = c.id
    left join my_cats mc on mc.category = c.category
  ),
  top as (select * from scored order by score desc, starts_at, id limit lim)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'title', t.title, 'starts_at', t.starts_at, 'timezone', t.timezone, 'city', t.city, 'venue', t.venue, 'cover_path', t.cover_path,
      'format', t.format, 'category_label', (select c.label from public.event_categories c where c.slug = t.category),
      'distance_km', round(t.km::numeric, 1), 'going', t.going, 'friends_going', t.friends_going,
      'reason', case
        when t.friends_going > 0 then jsonb_build_object('code', 'friends_going', 'n', t.friends_going)
        when t.lineup_followed is not null then jsonb_build_object('code', 'artist_you_follow', 'label', t.lineup_followed)
        when t.followed then jsonb_build_object('code', 'you_follow_host')
        when t.cat_n > 0 then jsonb_build_object('code', 'like_your_events', 'label', (select c.label from public.event_categories c where c.slug = t.category))
        when t.interest_hit then jsonb_build_object('code', 'your_interests', 'label', (select c.label from public.event_categories c where c.slug = t.category))
        when t.km is not null and t.km <= 25 then jsonb_build_object('code', 'near_you', 'km', round(t.km::numeric))
        when t.going >= 5 then jsonb_build_object('code', 'popular', 'n', t.going)
        else jsonb_build_object('code', 'upcoming') end
    ) order by t.score desc, t.starts_at, t.id), '[]'::jsonb) into ev from top t;

  -- ------------------------------------------------------------ artists (and creators)
  with my_events as (
    select e.id, e.title from public.events e
    where e.status = 'active' and coalesce(e.ends_at, e.starts_at + interval '4 hours') >= now()
      and (e.id in (select r.event_id from public.event_rsvps r where r.user_id = me and r.status in ('going', 'maybe'))
           or e.id in (select s.event_id from public.event_saves s where s.user_id = me))
  ),
  cand as (
    select o.* from public.organizations o
    where o.kind in ('artist', 'creator')
      and not exists (select 1 from public.follows f where f.follower = me and f.target_type = 'organization' and f.target_id = o.id)
      and not exists (select 1 from public.organization_members m where m.organization_id = o.id and m.user_id = me)
      and not exists (select 1 from public.suggestion_dismissals d where d.user_id = me and d.kind = 'org' and d.target_id = o.id)
  ),
  scored as (
    select c.*, pl.title as plays_at, lk.n as liked, ff.n as friends_follow, fo.n as followers, up.n as upcoming,
      (4 * (pl.title is not null)::int + 2.5 * least(lk.n, 3) / 3.0 + 2 * least(ff.n, 3) / 3.0
        + case when c.kind = 'artist' and 'Music' = any (mine) then 1 else 0 end
        + 0.5 * ln(1 + fo.n) + case when up.n > 0 then 1 else 0 end + case when c.verified_at is not null then 0.25 else 0 end) as score
    from cand c
    left join lateral (select me2.title from my_events me2 where exists (select 1 from public.event_lineup l where l.event_id = me2.id and lower(l.name) = lower(c.name))
                          or exists (select 1 from public.events e2 where e2.id = me2.id and e2.organization_id = c.id) limit 1) pl on true
    cross join lateral (select count(*) as n from public.reactions x join public.posts p on p.id = x.post_id
                          where x.user_id = me and p.organization_id = c.id and x.created_at > now() - interval '90 days') lk
    cross join lateral (select count(*) as n from public.follows f where f.target_type = 'organization' and f.target_id = c.id and f.follower = any (friends)) ff
    cross join lateral (select count(*) as n from public.follows f where f.target_type = 'organization' and f.target_id = c.id) fo
    cross join lateral (select count(*) as n from public.events e where e.organization_id = c.id and e.status = 'active' and e.visibility = 'public' and e.starts_at >= now()) up
  ),
  top as (select * from scored order by score desc, followers desc, created_at desc limit lim)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'slug', t.slug, 'kind', t.kind, 'avatar_path', t.avatar_path, 'verified', t.verified_at is not null,
      'followers', t.followers, 'upcoming', t.upcoming,
      'reason', case
        when t.plays_at is not null then jsonb_build_object('code', 'plays_your_event', 'label', t.plays_at)
        when t.liked > 0 then jsonb_build_object('code', 'you_liked_posts')
        when t.kind = 'artist' and 'Music' = any (mine) then jsonb_build_object('code', 'your_interests', 'label', 'Music')
        when t.upcoming > 0 then jsonb_build_object('code', 'upcoming_events', 'n', t.upcoming)
        when t.followers >= 5 then jsonb_build_object('code', 'many_followers', 'n', t.followers)
        else jsonb_build_object('code', 'new_on_vybe') end
    ) order by t.score desc, t.followers desc, t.created_at desc), '[]'::jsonb) into ar from top t;

  -- ------------------------------------------------------------ people
  select coalesce(jsonb_agg(x.j order by x.fb desc, x.mutual desc, x.shared desc, x.created_at desc), '[]'::jsonb) into pe from (
    select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'verified_until', p.verified_until,
             'reason', case when fm.v then jsonb_build_object('code', 'follows_you')
                            when mu.n > 0 then jsonb_build_object('code', 'mutual_friends', 'n', mu.n)
                            when cardinality(sh.arr) > 0 then jsonb_build_object('code', 'shared_interests', 'label', array_to_string(sh.arr[1:2], ' & '))
                            else jsonb_build_object('code', 'new_on_vybe') end) as j,
           fm.v as fb, mu.n as mutual, coalesce(cardinality(sh.arr), 0) as shared, p.created_at
    from public.profiles p
    cross join lateral (select exists (select 1 from public.follows f where f.follower = p.id and f.target_type = 'profile' and f.target_id = me) as v) fm
    cross join lateral (select count(*) as n from public.friendships a join public.friendships b
        on ((a.requester = me and a.addressee = case when b.requester = p.id then b.addressee else b.requester end) or (a.addressee = me and a.requester = case when b.requester = p.id then b.addressee else b.requester end))
       where a.status = 'accepted' and b.status = 'accepted' and (b.requester = p.id or b.addressee = p.id)) mu
    cross join lateral (select array(select i from unnest(p.interests) i where i = any (mine)) as arr) sh
    where p.id <> me and p.onboarded_at is not null and not public.is_blocked(me, p.id)
      and p.id <> all (friends)
      and not exists (select 1 from public.follows f where f.follower = me and f.target_type = 'profile' and f.target_id = p.id)
      and not exists (select 1 from public.suggestion_dismissals d where d.user_id = me and d.kind = 'profile' and d.target_id = p.id)
      and p.follow_policy = 'everyone'
    order by fm.v desc, mu.n desc, coalesce(cardinality(sh.arr), 0) desc, p.created_at desc
    limit lim
  ) x;

  return jsonb_build_object('events', ev, 'artists', ar, 'people', pe);
end $function$
;
CREATE OR REPLACE FUNCTION public.my_plans(p_tab text)
 RETURNS SETOF events
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
CREATE OR REPLACE FUNCTION public.my_pulse()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('my_pulse') then return null; end if;
  return jsonb_build_object(
    'needs_you', coalesce((select jsonb_agg(x order by x->>'at') from (
        select jsonb_build_object('kind', 'booking_request', 'id', b.id, 'title', b.title, 'who', coalesce(nullif(p.display_name, ''), p.username), 'at', b.starts_at) x
          from public.bookings b join public.profiles p on p.id = b.client where b.creator = me and b.status = 'requested'
        union all
        select jsonb_build_object('kind', 'booking_pay', 'id', b.id, 'title', b.title, 'who', coalesce(nullif(p.display_name, ''), p.username), 'at', b.starts_at)
          from public.bookings b join public.profiles p on p.id = b.creator where b.client = me and b.status = 'awaiting_payment'
        union all
        select jsonb_build_object('kind', 'applications', 'id', o.id, 'title', o.title, 'count', count(*), 'at', min(a.created_at))
          from public.opportunities o join public.opportunity_applications a on a.opportunity_id = o.id
         where a.status = 'submitted' and public.opportunity_manager(o.id)
         group by o.id, o.title
        limit 30) s), '[]'),
    'coming_up', coalesce((select jsonb_agg(x order by x->>'at') from (
        select jsonb_build_object('kind', 'plan', 'id', ev.id, 'title', ev.title, 'at', ev.starts_at, 'place', concat_ws(', ', ev.venue, ev.city)) x
          from public.events ev
         where ev.status = 'active' and ev.starts_at between now() and now() + interval '14 days'
           and (ev.host = me or exists (select 1 from public.event_rsvps r where r.event_id = ev.id and r.user_id = me and r.status = 'going'))
        union all
        select jsonb_build_object('kind', 'booking', 'id', b.id, 'title', b.title, 'at', b.starts_at, 'place', b.location)
          from public.bookings b where (b.client = me or b.creator = me) and b.status = 'confirmed' and b.starts_at between now() and now() + interval '14 days'
        limit 30) s), '[]'),
    'updates', coalesce((select jsonb_agg(x order by x->>'at' desc) from (
        select jsonb_build_object('kind', 'application', 'id', o.id, 'title', o.title, 'status', a.status, 'at', a.updated_at) x
          from public.opportunity_applications a join public.opportunities o on o.id = a.opportunity_id
         where a.applicant = me and a.status <> 'submitted' and a.updated_at > now() - interval '7 days'
        limit 20) s), '[]'));
end $function$
;
CREATE OR REPLACE FUNCTION public.notify_many(recipients uuid[], t text, pref text, actor uuid, etype text, eid uuid, dkey text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare n integer;
begin
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  select distinct p.id, t, actor, etype, eid, dkey
  from public.profiles p
  where p.id = any (recipients) and p.id is distinct from actor
    and coalesce((p.notif_prefs ->> pref)::boolean, true)
    and (actor is null or not public.is_blocked(p.id, actor))
  limit 5000
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics n = row_count;
  return n;
end $function$
;
CREATE OR REPLACE FUNCTION public.people_suggestions(p_limit integer DEFAULT 40)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me uuid := auth.uid(); r jsonb; mine text[];
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select interests into mine from public.profiles where id = me;
  select coalesce(jsonb_agg(x.j order by x.fb desc, x.mutual desc, x.shared desc, x.created_at desc), '[]'::jsonb) into r from (
    select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'verified_until', p.verified_until,
             'follows_me', fm.v, 'friend', public.are_friends(me, p.id), 'mutual', mu.n, 'shared', to_jsonb(sh.arr)) as j,
           fm.v as fb, mu.n as mutual, coalesce(cardinality(sh.arr), 0) as shared, p.created_at
    from public.profiles p
    cross join lateral (select exists (select 1 from public.follows f where f.follower = p.id and f.target_type = 'profile' and f.target_id = me) as v) fm
    cross join lateral (select count(*) as n from public.friendships a join public.friendships b
        on ((a.requester = me and a.addressee = case when b.requester = p.id then b.addressee else b.requester end) or (a.addressee = me and a.requester = case when b.requester = p.id then b.addressee else b.requester end))
       where a.status = 'accepted' and b.status = 'accepted' and (b.requester = p.id or b.addressee = p.id)) mu
    cross join lateral (select array(select i from unnest(p.interests) i where i = any (coalesce(mine, '{}'))) as arr) sh
    where p.id <> me and not public.is_blocked(me, p.id)
      and not exists (select 1 from public.follows f where f.follower = me and f.target_type = 'profile' and f.target_id = p.id)
      and (p.follow_policy = 'everyone' or public.are_friends(me, p.id))
    order by fm.v desc, mu.n desc, coalesce(cardinality(sh.arr), 0) desc, p.created_at desc
    limit least(greatest(p_limit, 1), 100)
  ) x;
  return r;
end $function$
;
CREATE OR REPLACE FUNCTION public.public_discussions(p_limit integer DEFAULT 20, p_offset integer DEFAULT 0, p_q text DEFAULT NULL::text, p_days integer DEFAULT 7)
 RETURNS TABLE(post_id uuid, author_id uuid, username text, display_name text, avatar_path text, excerpt text, has_media boolean, posted_at timestamp with time zone, people integer, comments integer, friends_in integer, last_activity timestamp with time zone, snippet text, snippet_by text, snippet_highlighted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  u uuid := auth.uid();
  q text := nullif(btrim(coalesce(p_q, '')), '');
  pat text;
  since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30));
begin
  if u is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if q is not null then
    q := left(q, 80);
    pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
  with active as (
    select c.post_id as pid,
           count(distinct c.author)::integer as ppl,
           count(*)::integer as n,
           max(c.created_at) as last_at,
           count(distinct c.author) filter (where c.author <> u and public.are_friends(u, c.author))::integer as fr
    from public.comments c
    where c.created_at >= since and c.moderation_state = 'published' and c.hidden_at is null
    group by c.post_id
    having count(distinct c.author) >= 2
  ),
  visible as (
    select p.*, a.ppl, a.n, a.last_at, a.fr
    from active a join public.posts p on p.id = a.pid
    where p.visibility = 'public' and p.space_id is null and p.moderation_state = 'published' and p.archived_at is null
      and (p.release_at is null or p.release_at <= now())
      and p.discussion_discoverable
      and not public.is_blocked(u, p.author)
      and (pat is null or p.body ilike pat or exists (
        select 1 from public.comments m where m.post_id = p.id and m.moderation_state = 'published'
          and m.hidden_at is null and m.body ilike pat))
  )
  select v.id, v.author, pr.username, pr.display_name, pr.avatar_path,
         left(v.body, 280), v.media_path is not null, v.created_at,
         case when v.hide_counts then null else v.ppl end,
         case when v.hide_counts then null else v.n end,
         v.fr, v.last_at,
         s.body, s.by_name, s.hl
  from visible v
  join public.profiles pr on pr.id = v.author
  left join lateral (
    select left(c.body, 200) as body, coalesce(nullif(cp.display_name, ''), cp.username) as by_name,
           c.highlighted_at is not null as hl
    from public.comments c join public.profiles cp on cp.id = c.author
    where c.post_id = v.id and c.moderation_state = 'published' and c.hidden_at is null
      and not public.is_blocked(u, c.author)
    order by (c.highlighted_at is not null) desc, c.created_at desc
    limit 1
  ) s on true
  order by ((v.ppl * 3 + v.n + v.fr * 4)::numeric
            / power(extract(epoch from (now() - v.last_at)) / 3600 + 2, 1.2)) desc, v.last_at desc, v.id
  limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0);
end $function$
;
CREATE OR REPLACE FUNCTION public.search_all(p_q text, p_limit integer DEFAULT 30)
 RETURNS TABLE(kind text, id uuid, title text, subtitle text, image_path text, url_key text, action text, score real)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  q text := left(btrim(coalesce(p_q, '')), 60);
  pat text; pre text; word text; n integer := least(greatest(coalesce(p_limit, 30), 1), 60);
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if char_length(q) < 2 then return; end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  pat := '%' || q || '%'; pre := q || '%'; word := '% ' || q || '%';
  return query
  select * from (
    select 'person'::text, p.id, coalesce(nullif(p.display_name, ''), p.username), '@' || p.username, p.avatar_path, p.username, 'open'::text,
           (case when p.username ilike pre or p.display_name ilike pre then 3 when p.display_name ilike word then 2 else 1 end)::real
      from public.profiles p
     where (p.username ilike pat or p.display_name ilike pat) and not public.is_blocked(auth.uid(), p.id)
     limit n
  ) a
  union all
  select * from (
    select 'plan'::text, e.id, e.title, concat_ws(' · ', to_char(e.starts_at at time zone e.timezone, 'Dy DD Mon HH24:MI'), e.venue, e.city), e.cover_path, null::text, 'open'::text,
           ((case when e.title ilike pre then 3 when e.title ilike word then 2 when e.title ilike pat then 1.5 else 0.6 end)
             + case when e.starts_at < now() + interval '14 days' then 0.4 else 0 end)::real
      from public.events e
     where e.status = 'active' and e.starts_at > now() - interval '6 hours'
       and (e.title ilike pat or e.city ilike pat or e.venue ilike pat or e.description ilike pat)
     order by e.starts_at limit n
  ) b
  union all
  select * from (
    select 'community'::text, c.id, c.name, left(c.description, 90), null::text, null::text, 'open'::text,
           (case when c.name ilike pre then 3 when c.name ilike word then 2 when c.name ilike pat then 1.5 else 0.6 end)::real
      from public.communities c
     where c.name ilike pat or c.description ilike pat
     limit n
  ) c
  union all
  select * from (
    select 'opportunity'::text, o.id, o.title, concat_ws(' · ', o.category, nullif(o.city, ''), case when o.work_mode = 'remote' then 'Remote' end), null::text, null::text, 'apply'::text,
           (case when o.title ilike pre then 3 when o.title ilike word then 2 when o.title ilike pat then 1.5 else 0.6 end)::real
      from public.opportunities o
     where o.status = 'open' and o.visibility = 'public' and (o.deadline is null or o.deadline > now())
       and (o.title ilike pat or o.description ilike pat or o.city ilike pat)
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
     where s.active and (s.title ilike pat or s.description ilike pat) and not public.is_blocked(auth.uid(), s.creator)
     limit n
  ) e
  order by 8 desc, 1, 3
  limit n;
end $function$
;
CREATE OR REPLACE FUNCTION public.ticket_units_taken(tt uuid)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(sum(oi.qty), 0) from public.order_items oi join public.orders o on o.id = oi.order_id
  where oi.ticket_type_id = tt and (o.status in ('paid','partially_refunded') or (o.status = 'pending' and o.expires_at > now()));
$function$
;
CREATE OR REPLACE FUNCTION public.trg_risk_orders()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ev public.events; r public.risk_rules; n integer;
begin
  if new.status is not distinct from old.status then return null; end if;
  if new.status = 'paid' and new.total_cents > 0 then
    select * into ev from public.events where id = new.event_id;
    if new.buyer = ev.host or (ev.organization_id is not null and exists (select 1 from public.organization_members m where m.organization_id = ev.organization_id and m.user_id = new.buyer and m.status = 'active')) then
      perform public.risk_signal('organiser_self_purchase', 'event', new.event_id, jsonb_build_object('order', new.id, 'total_cents', new.total_cents));
    end if;
    select * into r from public.risk_rules where key = 'event_sales_spike';
    if r.enabled then
      select count(*) into n from public.orders where event_id = new.event_id and status = 'paid' and paid_at > now() - make_interval(mins => r.window_minutes);
      if n >= r.threshold then perform public.risk_signal('event_sales_spike', 'event', new.event_id, jsonb_build_object('paid_orders', n, 'window_minutes', r.window_minutes)); end if;
    end if;
  elsif new.status = 'failed' and old.status = 'pending' then
    select * into r from public.risk_rules where key = 'buyer_failed_payments';
    if r.enabled then
      select count(*) into n from public.orders where buyer = new.buyer and status = 'failed' and created_at > now() - make_interval(mins => r.window_minutes);
      if n >= r.threshold then perform public.risk_signal('buyer_failed_payments', 'user', new.buyer, jsonb_build_object('failed_payments', n, 'window_minutes', r.window_minutes)); end if;
    end if;
  end if;
  return null;
end $function$
;
CREATE OR REPLACE FUNCTION public.vybe_next(p_limit integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as (select auth.uid() as id),
  items as (
    select 'vote:' || d.id as key, 'vote' as kind, d.question as title, e.title as context,
      '/app/plans/' || e.id || '#pulse' as href, coalesce(d.closes_at, e.starts_at) as at, 0 as weight
    from public.plan_decisions d join public.events e on e.id = d.event_id, me
    where d.closed_at is null and (d.closes_at is null or d.closes_at > now()) and e.starts_at > now() and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status in ('going', 'maybe')))
      and not exists (select 1 from public.plan_decision_votes v where v.decision_id = d.id and v.user_id = me.id)
    union all
    select 'task:' || t.id, 'task', t.title, e.title, '/app/plans/' || e.id || '#pulse', coalesce(t.due_at, e.starts_at), 1
    from public.plan_tasks t join public.events e on e.id = t.event_id, me
    where t.assignee = me.id and t.done_at is null and e.status in ('active', 'postponed') and coalesce(t.due_at, e.starts_at) > now() - interval '1 day'
    union all
    select 'prepare:' || e.id, 'prepare', e.title, null, '/app/plans/' || e.id, e.starts_at, 2
    from public.events e, me
    where e.starts_at > now() and e.starts_at <= now() + interval '48 hours' and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status = 'going'))
    union all
    select 'invite:' || e.id, 'invite', e.title, (select coalesce(p.display_name, p.username) from public.profiles p where p.id = e.host),
      '/app/plans/' || e.id, e.starts_at, 3
    from public.event_rsvps r join public.events e on e.id = r.event_id, me
    where r.user_id = me.id and r.status = 'invited' and e.starts_at > now() and e.status in ('active', 'postponed') and not public.is_blocked(me.id, e.host)
    union all
    select 'poll:' || p.id, 'poll', p.question, c.name, '/app/communities/' || c.id || '?tab=together&part=polls', p.closes_at, 4
    from public.community_polls p join public.communities c on c.id = p.community_id
      join public.community_members m on m.community_id = c.id, me
    where m.user_id = me.id and m.status = 'active' and p.closed_at is null and p.closes_at > now() and p.closes_at <= now() + interval '3 days'
      and not exists (select 1 from public.community_poll_votes v where v.poll_id = p.id and v.user_id = me.id)
    union all
    select 'recap:' || x.id, 'recap', x.title, null, '/app/recaps/' || x.short_code, x.ends_at, 5
    from public.experience_members em join public.experiences x on x.id = em.experience_id, me
    where em.user_id = me.id and em.status = 'invited' and x.hidden_at is null and x.state in ('upcoming', 'happening', 'collecting')
    union all
    select 'continue:' || e.id, 'continue', e.title,
      case when public.event_few_left(e.id) then 'Few tickets left' else null end,
      '/app/plans/' || e.id, e.starts_at, 6
    from public.events e, me
    where e.id in (select x.item_id::uuid from public.rec_exposures x
                    where x.user_id = me.id and x.item_kind = 'event' and x.opened_at > now() - interval '14 days')
      and e.starts_at > now() and e.status = 'active' and e.host is distinct from me.id and public.can_view_event_id(e.id)
      and not exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id)
      and not exists (select 1 from public.orders o where o.event_id = e.id and o.buyer = me.id and o.status in ('paid', 'pending'))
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
    order by kind = 'continue', at nulls last, weight), '[]')
  from (select * from ranked where nth <= 2 order by kind = 'continue', at nulls last, weight limit greatest(1, least(coalesce(p_limit, 5), 10))) z
$function$
;
drop trigger if exists ticket_units_ins on public.order_items;
drop trigger if exists ticket_units_del on public.order_items;
drop trigger if exists ticket_units_upd on public.order_items;
drop trigger if exists ticket_units_status on public.orders;
drop trigger if exists ticket_units_gone on public.orders;
drop function if exists public.notify_backlog_process(integer), public.people_candidates(uuid), public.search_ids(text,text,integer), public.search_patterns(text), public.ticket_order_open(text), public.ticket_units_reconcile(), public.trg_ticket_units_items(), public.trg_ticket_units_order_delete(), public.trg_ticket_units_orders();
drop table if exists public.ticket_type_units, public.notify_backlog;
commit;
