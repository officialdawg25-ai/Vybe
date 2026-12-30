-- Command centre, part 2: who uses VYBE, measured, and account administration.
-- Days are South African days (Africa/Johannesburg) everywhere in reporting.

create or replace function public.sa_day(t timestamptz default now()) returns date language sql stable set search_path = '' as $$ select (t at time zone 'Africa/Johannesburg')::date $$;
create or replace function public.sa_start(d date) returns timestamptz language sql stable set search_path = '' as $$ select d::timestamp at time zone 'Africa/Johannesburg' $$;

-- ------------------------------------------------------------------ activity: one row per person per day, nothing about what they did
create table if not exists public.member_activity_days (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  first_at timestamptz not null, last_at timestamptz not null,
  platform text not null default 'unknown' check (platform in ('web', 'android', 'ios', 'unknown')),
  os text not null default 'unknown' check (os in ('android', 'ios', 'windows', 'macos', 'linux', 'other', 'unknown')),
  source text not null default 'recorded' check (source in ('recorded', 'derived')),
  primary key (user_id, day));
create index if not exists member_activity_day_idx on public.member_activity_days (day, user_id);
create index if not exists member_activity_last_idx on public.member_activity_days (last_at desc);
alter table public.member_activity_days enable row level security;
revoke all on public.member_activity_days from anon, authenticated;

create or replace function public.activity_ping(p_platform text default 'web', p_os text default 'unknown') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return; end if;
  insert into public.member_activity_days as m (user_id, day, first_at, last_at, platform, os)
  values (auth.uid(), public.sa_day(), now(), now(),
          case when p_platform in ('web', 'android', 'ios') then p_platform else 'unknown' end,
          case when p_os in ('android', 'ios', 'windows', 'macos', 'linux', 'other') then p_os else 'unknown' end)
  on conflict (user_id, day) do update set last_at = now(), platform = excluded.platform, os = excluded.os, source = 'recorded'
    where m.last_at < now() - interval '1 minute' or m.source = 'derived';
end $$;

-- Before today nobody recorded visits. These rows are people who demonstrably did something that day: a lower bound, marked "derived".
do $$ declare q text; begin
  foreach q in array array[
    'select author, created_at from public.posts', 'select author, created_at from public.comments', 'select sender, created_at from public.messages',
    'select user_id, created_at from public.reactions', 'select follower, created_at from public.follows', 'select buyer, created_at from public.orders',
    'select id, created_at from public.profiles', 'select viewer, public.sa_start(day) + interval ''12 hours'' from public.post_views',
    'select user_id, started_at from public.broadcast_sessions', 'select caller, created_at from public.calls'] loop
    begin
      execute format('insert into public.member_activity_days (user_id, day, first_at, last_at, source)
        select x.u, public.sa_day(x.t), min(x.t), max(x.t), ''derived'' from (%s) x(u, t) join auth.users a on a.id = x.u
         where x.t > now() - interval ''400 days'' and public.sa_day(x.t) < public.sa_day() group by 1, 2 on conflict do nothing', q);
    exception when undefined_table or undefined_column then null; end;
  end loop;
end $$;
insert into public.app_settings (key, value) values ('metrics.recording_since', to_jsonb(public.sa_day()::text)) on conflict (key) do nothing;

create index if not exists profiles_created_idx on public.profiles (created_at desc, id);
create index if not exists orders_paid_idx on public.orders (paid_at) where paid_at is not null;
create index if not exists orders_created_idx on public.orders (created_at desc);
create index if not exists messages_created_idx on public.messages (created_at);
create index if not exists tickets_created_idx on public.tickets (created_at);
create index if not exists ticket_scans_created_idx on public.ticket_scans (created_at desc);
create index if not exists reports_created_idx on public.reports (created_at desc);
create index if not exists refunds_created_idx on public.refunds (created_at desc);
create index if not exists account_restrictions_live_idx on public.account_restrictions (user_id) where lifted_at is null;

-- ------------------------------------------------------------------ metric definitions and daily values
-- kind: flow = counted per day and added up; level = the state when it was measured.
create table if not exists public.metric_definitions (
  key text primary key, area text not null, name text not null, definition text not null, source text not null, method text not null,
  unit text not null default 'count' check (unit in ('count', 'zar_cents', 'percent', 'ms')), kind text not null check (kind in ('flow', 'level')),
  permission text not null references public.admin_permissions(key), sql text not null, sort integer not null default 0);
create table if not exists public.metric_days (
  key text not null references public.metric_definitions(key) on delete cascade, day date not null, value numeric, error text, computed_at timestamptz not null default now(), primary key (key, day));
alter table public.metric_definitions enable row level security; alter table public.metric_days enable row level security;
revoke all on public.metric_definitions, public.metric_days from anon, authenticated;

-- All paid orders of every kind, in one shape. Members can't read it.
create or replace view public.all_orders with (security_invoker = true) as
  select 'tickets'::text kind, id, buyer, status, provider, total_cents::bigint total_cents, created_at, paid_at from public.orders
  union all select 'shop', id, buyer, status, provider, total_cents, created_at, paid_at from public.shop_orders
  union all select 'creator bookings', id, buyer, status, provider, total_cents, created_at, paid_at from public.booking_orders
  union all select 'artist bookings', id, buyer, status, provider, total_cents, created_at, paid_at from public.artist_booking_orders
  union all select 'stage passes', id, buyer, status, provider, total_cents, created_at, paid_at from public.stage_orders
  union all select 'plans', id, buyer, status, provider, total_cents, created_at, paid_at from public.plan_orders
  union all select 'verification', id, buyer, status, provider, total_cents, created_at, paid_at from public.badge_orders
  union all select 'sponsored posts', id, buyer, status, provider, total_cents, created_at, paid_at from public.sponsor_orders;
revoke all on public.all_orders from anon, authenticated;

-- $1 = start, $2 = end (timestamps), $3 = the day.
insert into public.metric_definitions (key, area, name, definition, source, method, unit, kind, permission, sql, sort) values
  ('users_total', 'users', 'Registered people', 'Accounts that exist now. Deleted accounts are not counted.', 'profiles', 'Count of all rows', 'count', 'level', 'overview.view', 'select count(*) from public.profiles', 1),
  ('users_new', 'users', 'New registrations', 'Accounts created in the period that still exist.', 'profiles.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.profiles where created_at >= $1 and created_at < $2', 2),
  ('dau', 'users', 'Daily active people', 'Different signed-in people who opened VYBE that day.', 'member_activity_days', 'Distinct people with an activity row that day', 'count', 'level', 'overview.view', 'select count(*) from public.member_activity_days where day = $3', 3),
  ('wau', 'users', 'Weekly active people', 'Different people who opened VYBE in the 7 days ending that day.', 'member_activity_days', 'Distinct people over 7 days', 'count', 'level', 'overview.view', 'select count(distinct user_id) from public.member_activity_days where day > $3 - 7 and day <= $3', 4),
  ('mau', 'users', 'Monthly active people', 'Different people who opened VYBE in the 30 days ending that day.', 'member_activity_days', 'Distinct people over 30 days', 'count', 'level', 'overview.view', 'select count(distinct user_id) from public.member_activity_days where day > $3 - 30 and day <= $3', 5),
  ('users_returning', 'users', 'Returning people', 'People active that day whose account is older than that day.', 'member_activity_days, profiles', 'Distinct active people created before the day', 'count', 'level', 'overview.view', 'select count(*) from public.member_activity_days m join public.profiles p on p.id = m.user_id where m.day = $3 and p.created_at < $1', 6),
  ('users_verified', 'users', 'Verified people', 'Accounts whose verification has not expired.', 'profiles.verified_until', 'Count where the date is in the future', 'count', 'level', 'overview.view', 'select count(*) from public.profiles where verified_until > now()', 7),
  ('users_restricted', 'users', 'Suspended or limited', 'Accounts with a suspension or posting limit in force.', 'account_restrictions', 'Distinct people with a live restriction, warnings excluded', 'count', 'level', 'overview.view', 'select count(distinct user_id) from public.account_restrictions where kind <> ''warning'' and lifted_at is null and starts_at <= now() and (ends_at is null or ends_at > now())', 8),
  ('posts_new', 'platform', 'Posts', 'Posts created, including reels and community posts.', 'posts.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.posts where created_at >= $1 and created_at < $2', 10),
  ('posts_media', 'platform', 'Posts with media', 'Posts created with a picture or video.', 'posts.media_path', 'Count where media is attached', 'count', 'flow', 'overview.view', 'select count(*) from public.posts where media_path is not null and created_at >= $1 and created_at < $2', 11),
  ('comments_new', 'platform', 'Comments', 'Comments and replies created.', 'comments.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.comments where created_at >= $1 and created_at < $2', 12),
  ('messages_new', 'platform', 'Messages', 'Messages sent. Only the number is read, never the content.', 'messages.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.messages where created_at >= $1 and created_at < $2', 13),
  ('reports_new', 'platform', 'Reports received', 'Reports members made about content or people.', 'reports.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.reports where created_at >= $1 and created_at < $2', 14),
  ('communities_total', 'platform', 'Communities', 'Communities that exist now.', 'communities', 'Count of all rows', 'count', 'level', 'overview.view', 'select count(*) from public.communities', 15),
  ('orgs_total', 'platform', 'Organisations', 'Organisations that exist now, artists excluded.', 'organizations', 'Count where kind is not artist', 'count', 'level', 'overview.view', 'select count(*) from public.organizations where kind <> ''artist''', 16),
  ('artists_total', 'platform', 'Artists', 'Artist pages that exist now.', 'organizations', 'Count where kind is artist', 'count', 'level', 'overview.view', 'select count(*) from public.organizations where kind = ''artist''', 17),
  ('listings_live', 'platform', 'Shop listings', 'Listings that are published now.', 'org_listings.status', 'Count where published', 'count', 'level', 'overview.view', 'select count(*) from public.org_listings where status = ''published'' and removed_at is null', 18),
  ('collabs_new', 'platform', 'Collaboration applications', 'Applications to opportunities.', 'opportunity_applications', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.opportunity_applications where created_at >= $1 and created_at < $2', 19),
  ('lives_started', 'platform', 'Live rooms started', 'Live rooms that went live.', 'live_streams.started_at', 'Count by start time', 'count', 'flow', 'overview.view', 'select count(*) from public.live_streams where started_at >= $1 and started_at < $2', 20),
  ('events_new', 'events', 'Events created', 'Events created, drafts included.', 'events.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.events where created_at >= $1 and created_at < $2', 30),
  ('events_upcoming', 'events', 'Upcoming events', 'Active events that start later than now.', 'events', 'Count where active and in the future', 'count', 'level', 'overview.view', 'select count(*) from public.events where status = ''active'' and starts_at > now()', 31),
  ('events_live', 'events', 'Events on now', 'Active events between their start and end. Without an end time, 6 hours is assumed.', 'events', 'Count where now is between start and end', 'count', 'level', 'overview.view', 'select count(*) from public.events where status = ''active'' and starts_at <= now() and coalesce(ends_at, starts_at + interval ''6 hours'') > now()', 32),
  ('tickets_sold', 'events', 'Tickets issued', 'Tickets issued, free tickets included. Later refunds are not taken off.', 'tickets.created_at', 'Count by creation time', 'count', 'flow', 'overview.view', 'select count(*) from public.tickets where created_at >= $1 and created_at < $2', 33),
  ('scans_total', 'events', 'Ticket scans', 'Codes scanned at doors, refused ones included.', 'ticket_scans', 'Count by time', 'count', 'flow', 'overview.view', 'select count(*) from public.ticket_scans where created_at >= $1 and created_at < $2', 34),
  ('scans_refused', 'events', 'Scans refused', 'Scans that did not let someone in.', 'ticket_scans.result', 'Count where the result is not ok, exit, override, provisional or manual admit', 'count', 'flow', 'overview.view', 'select count(*) from public.ticket_scans where created_at >= $1 and created_at < $2 and result not in (''ok'', ''exit'', ''override'', ''provisional'', ''manual_admit'')', 35),
  ('gmv', 'finance', 'Gross sales', 'Everything buyers paid, before refunds and before sellers are paid.', 'orders, shop, bookings, stage, plans, verification and sponsored post orders', 'Sum of totals of orders by payment time', 'zar_cents', 'flow', 'finance.view', 'select coalesce(sum(total_cents), 0) from public.all_orders where paid_at >= $1 and paid_at < $2', 40),
  ('orders_paid', 'finance', 'Paid orders', 'Orders of any kind that were paid, free tickets excluded.', 'the same order tables', 'Count by payment time where the total is above zero', 'count', 'flow', 'finance.view', 'select count(*) from public.all_orders where paid_at >= $1 and paid_at < $2 and total_cents > 0', 41),
  ('revenue', 'finance', 'VYBE revenue', 'What VYBE keeps, without VAT: commission and buyer fees, less reversals, plus verification and sponsored posts.', 'journal_lines, badge_orders, sponsor_orders', 'Commission and buyer fee accounts by posting time, plus paid verification and sponsored post totals', 'zar_cents', 'flow', 'finance.view', 'select coalesce((select -sum(l.amount_cents) from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where l.account in (''commission_revenue'', ''buyer_fee_revenue'') and e.created_at >= $1 and e.created_at < $2), 0) + coalesce((select sum(total_cents) from public.badge_orders where paid_at >= $1 and paid_at < $2), 0) + coalesce((select sum(total_cents) from public.sponsor_orders where paid_at >= $1 and paid_at < $2), 0)', 42),
  ('commission', 'finance', 'Commission', 'Commission taken from sellers, without VAT, less reversals.', 'journal_lines', 'Commission account by posting time', 'zar_cents', 'flow', 'finance.view', 'select coalesce(-sum(l.amount_cents), 0) from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where l.account = ''commission_revenue'' and e.created_at >= $1 and e.created_at < $2', 43),
  ('ticket_sales', 'finance', 'Ticket sales', 'What buyers paid for tickets.', 'orders', 'Sum of totals by payment time', 'zar_cents', 'flow', 'finance.view', 'select coalesce(sum(total_cents), 0) from public.orders where paid_at >= $1 and paid_at < $2', 44),
  ('shop_sales', 'finance', 'Shop sales', 'What buyers paid in shops.', 'shop_orders', 'Sum of totals by payment time', 'zar_cents', 'flow', 'finance.view', 'select coalesce(sum(total_cents), 0) from public.shop_orders where paid_at >= $1 and paid_at < $2', 45),
  ('refunds', 'finance', 'Ticket refunds paid', 'Ticket refunds that completed.', 'refunds.processed_at', 'Sum of ticket and fee amounts where succeeded', 'zar_cents', 'flow', 'finance.view', 'select coalesce(sum(ticket_amount_cents + fee_amount_cents), 0) from public.refunds where status = ''succeeded'' and processed_at >= $1 and processed_at < $2', 46),
  ('payments_failed', 'finance', 'Failed payments', 'Orders whose payment failed. Orders people simply left are not counted.', 'the same order tables', 'Count of failed orders by creation time', 'count', 'flow', 'finance.view', 'select count(*) from public.all_orders where status = ''failed'' and created_at >= $1 and created_at < $2', 47),
  ('gateway_fees', 'finance', 'Payment gateway fees', 'Fees the gateway reported per payment. Payments without a reported fee are missing from this number.', 'payment_notifications.fee_cents', 'Sum by first notice, fulfilled payments only', 'zar_cents', 'flow', 'finance.view', 'select coalesce(sum(fee_cents), 0) from public.payment_notifications where outcome = ''fulfilled'' and first_seen_at >= $1 and first_seen_at < $2', 48),
  ('owed_sellers', 'finance', 'Owed to sellers', 'Money held for organisers, artists and shops that has not been paid out.', 'journal_lines', 'Balance of the seller payable account now', 'zar_cents', 'level', 'finance.view', 'select coalesce(-sum(amount_cents), 0) from public.journal_lines where account = ''organizer_payable''', 49),
  ('payouts_waiting', 'finance', 'Payouts waiting', 'Payouts asked for or approved and not yet paid.', 'payouts', 'Sum of open payouts now', 'zar_cents', 'level', 'finance.view', 'select coalesce(sum(amount_cents), 0) from public.payouts where status in (''requested'', ''approved'')', 50)
on conflict (key) do update set area = excluded.area, name = excluded.name, definition = excluded.definition, source = excluded.source, method = excluded.method, unit = excluded.unit,
  kind = excluded.kind, permission = excluded.permission, sql = excluded.sql, sort = excluded.sort;

/** Measures one day. A metric that fails keeps its error and doesn't stop the others. Levels are only true "now", so past days keep what was measured then. */
create or replace function public.metrics_compute(p_day date, p_keys text[] default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare d record; v numeric; e text; n integer := 0; a timestamptz := public.sa_start(p_day); b timestamptz := public.sa_start(p_day + 1);
begin
  for d in select * from public.metric_definitions where (p_keys is null or key = any (p_keys))
     and (kind = 'flow' or p_day = public.sa_day() or key in ('dau', 'wau', 'mau', 'users_returning')) order by sort loop
    v := null; e := null;
    begin execute d.sql into v using a, b, p_day; exception when others then e := left(sqlerrm, 300); end;
    insert into public.metric_days (key, day, value, error, computed_at) values (d.key, p_day, v, e, clock_timestamp())
      on conflict (key, day) do update set value = coalesce(excluded.value, public.metric_days.value), error = excluded.error, computed_at = case when excluded.error is null then excluded.computed_at else public.metric_days.computed_at end;
    n := n + 1;
  end loop;
  return n;
end $$;
/** Today every few minutes; yesterday once more after midnight; and any missing earlier day. */
create or replace function public.metrics_tick() returns integer language plpgsql security definer set search_path = '' as $$
declare d date; n integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('vybe.metrics')) then return 0; end if;
  n := public.metrics_compute(public.sa_day());
  if not exists (select 1 from public.metric_days where key = 'users_new' and day = public.sa_day() - 1 and computed_at >= public.sa_start(public.sa_day())) then
    n := n + public.metrics_compute(public.sa_day() - 1);
  end if;
  for d in select x::date from generate_series(greatest(public.sa_day((select min(created_at) from public.profiles)), public.sa_day() - 400), public.sa_day() - 2, interval '1 day') x
            where not exists (select 1 from public.metric_days m where m.key = 'users_new' and m.day = x::date) order by 1 desc limit 40 loop
    n := n + public.metrics_compute(d);
  end loop;
  return n;
end $$;

/** Everything a page needs about its numbers: the value, the one before it, the daily line and where it comes from. */
create or replace function public.admin_metrics(p_from date, p_to date, p_area text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare span integer := p_to - p_from + 1; newest timestamptz;
begin
  if not (public.admin_can('overview.view') or public.admin_can('analytics.view') or public.admin_can('finance.view')) then perform public.admin_require('overview.view'); end if;
  if span not between 1 and 400 then raise exception 'Choose from 1 to 400 days' using errcode = '22023'; end if;
  select max(computed_at) into newest from public.metric_days where day = public.sa_day();
  -- The scheduler keeps the figures fresh. Only a small VYBE counts them while a page waits; a large one shows the last ones with their time.
  if (newest is null or newest < now() - interval '10 minutes') and (select reltuples from pg_class where oid = 'public.profiles'::regclass) < 200000 then perform public.metrics_tick(); end if;
  return jsonb_build_object('from', p_from, 'to', p_to, 'recording_since', public.setting_text('metrics.recording_since', null), 'metrics', coalesce((
    select jsonb_agg(jsonb_build_object('key', d.key, 'area', d.area, 'name', d.name, 'definition', d.definition, 'source', d.source, 'method', d.method, 'unit', d.unit, 'kind', d.kind,
      'value', case d.kind when 'flow' then f.total else lv.value end, 'previous', case when d.kind = 'flow' then case when pf.days = span then pf.total end else pl.value end,
      'days_measured', f.days, 'error', case d.kind when 'flow' then f.err else lv.error end, 'updated_at', case d.kind when 'flow' then f.at else lv.computed_at end,
      'series', f.series) order by d.sort)
    from public.metric_definitions d
    left join lateral (select sum(value) total, count(value) days, max(error) err, max(computed_at) at, jsonb_agg(jsonb_build_array(day, value) order by day) series from public.metric_days where key = d.key and day between p_from and p_to) f on true
    left join lateral (select sum(value) total, count(value) days from public.metric_days where key = d.key and day between p_from - span and p_from - 1) pf on true
    left join lateral (select value, error, computed_at from public.metric_days where key = d.key and day between p_from and p_to order by day desc limit 1) lv on true
    left join lateral (select value from public.metric_days where key = d.key and day = p_from - 1) pl on true
    where public.admin_can(d.permission) and (p_area is null or d.area = p_area)), '[]'));
end $$;

create or replace function public.admin_live_now() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('overview.view');
  return jsonb_build_object('at', now(), 'window_minutes', 10,
    'active_now', (select count(distinct user_id) from public.member_activity_days where last_at > now() - interval '10 minutes'),
    'live_rooms', (select count(*) from public.live_streams where status = 'live'), 'broadcasts', (select count(*) from public.event_broadcasts where status = 'live'),
    'calls', (select count(*) from public.calls where status = 'active' and created_at > now() - interval '6 hours'));
end $$;

/** Who uses VYBE: place, device and whether people come back. Groups under 5 people are not named. */
create or replace function public.admin_audience(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.admin_can('overview.view') then perform public.admin_require('analytics.view'); end if;
  return jsonb_build_object(
    'active', (select count(distinct user_id) from public.member_activity_days where day between p_from and p_to),
    'countries', coalesce((select jsonb_agg(jsonb_build_object('label', x.c, 'n', x.n) order by x.n desc) from (select distinct case when count(*) >= 5 then c else 'Under 5 people' end c, sum(count(*)) over (partition by case when count(*) >= 5 then c else 'Under 5 people' end) n
        from (select coalesce(nullif(btrim(country), ''), 'Not given') c from public.profiles) q group by c) x where x.n is not null), '[]'),
    'platforms', coalesce((select jsonb_agg(jsonb_build_object('label', platform, 'n', n) order by n desc) from (select platform, count(distinct user_id) n from public.member_activity_days where day between p_from and p_to and source = 'recorded' group by 1) x), '[]'),
    'systems', coalesce((select jsonb_agg(jsonb_build_object('label', os, 'n', n) order by n desc) from (select os, count(distinct user_id) n from public.member_activity_days where day between p_from and p_to and source = 'recorded' group by 1) x), '[]'),
    'retention', coalesce((select jsonb_agg(to_jsonb(x) order by x.week desc) from (
       select date_trunc('week', public.sa_day(p.created_at))::date as week, count(*) as joined,
         count(*) filter (where exists (select 1 from public.member_activity_days m where m.user_id = p.id and m.day between public.sa_day(p.created_at) + 1 and public.sa_day(p.created_at) + 7)) as week1,
         count(*) filter (where exists (select 1 from public.member_activity_days m where m.user_id = p.id and m.day between public.sa_day(p.created_at) + 22 and public.sa_day(p.created_at) + 30)) as week4,
         max(public.sa_day(p.created_at)) + 7 < public.sa_day() as week1_done, max(public.sa_day(p.created_at)) + 30 < public.sa_day() as week4_done
         from public.profiles p where p.created_at > now() - interval '84 days' group by 1) x), '[]'));
end $$;

-- ------------------------------------------------------------------ people
create or replace function public.mask_email(p text) returns text language sql immutable set search_path = '' as $$
  select case when p is null or position('@' in p) = 0 then null else left(p, 1) || '•••@' || split_part(p, '@', 2) end
$$;
create or replace function public.admin_users(p_q text default null, p_filter text default 'all', p_before timestamptz default null, p_before_id uuid default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare q text := lower(ltrim(btrim(coalesce(p_q, '')), '@')); esc text := replace(replace(replace(lower(ltrim(btrim(coalesce(p_q, '')), '@')), '\', '\\'), '%', '\%'), '_', '\_');
  mail uuid; uid uuid; private boolean := public.admin_can('users.private');
begin
  perform public.admin_require('users.view');
  -- An address only finds someone when it is complete, and only for people who may see addresses.
  if q ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then uid := q::uuid; end if;   -- compared as an id, so every way of searching can use an index
  if private and q like '%_@_%' then select id into mail from auth.users where lower(email) = q; end if;
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select p.id, p.username, p.display_name, p.avatar_path, p.created_at, p.country, p.verified_until > now() as verified, public.restriction_now(p.id) as restriction,
           (select max(last_at) from public.member_activity_days m where m.user_id = p.id) as last_active, exists (select 1 from public.admin_roles_of(p.id)) as staff
      from public.profiles p
     where (q = '' or p.id = mail or p.id = uid or lower(p.username) like esc || '%' or lower(p.display_name) like esc || '%')
       and (p_before is null or (p.created_at, p.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff')))
       and case coalesce(p_filter, 'all') when 'verified' then p.verified_until > now()
             when 'restricted' then exists (select 1 from public.account_restrictions r where r.user_id = p.id and r.kind <> 'warning' and r.lifted_at is null and (r.ends_at is null or r.ends_at > now()))
             when 'staff' then exists (select 1 from public.admin_roles_of(p.id)) when 'creators' then exists (select 1 from public.creator_profiles c where c.user_id = p.id)
             when 'flagged' then exists (select 1 from public.buyer_flags f where f.user_id = p.id) or exists (select 1 from public.risk_cases rc where rc.subject_type = 'user' and rc.subject_id = p.id and rc.status in ('open', 'monitoring'))
             else true end
     order by p.created_at desc, p.id desc limit least(greatest(p_limit, 1), 100)) x), '[]');
end $$;
create index if not exists profiles_display_prefix on public.profiles (lower(display_name) text_pattern_ops);

create or replace function public.admin_user(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare p public.profiles; money boolean := public.admin_can('finance.view');
begin
  perform public.admin_require('users.view');
  select * into p from public.profiles where id = p_id;
  if not found then raise exception 'No such account' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'bio', p.bio, 'country', p.country, 'created_at', p.created_at, 'onboarded_at', p.onboarded_at,
    'verified_until', p.verified_until, 'restriction', public.restriction_now(p.id), 'email_masked', (select public.mask_email(email) from auth.users where id = p.id),
    'roles', coalesce((select jsonb_agg(r) from public.admin_roles_of(p.id) r), '[]'),
    'activity', (select jsonb_build_object('last', max(last_at), 'days30', count(*) filter (where day > public.sa_day() - 30), 'recorded', bool_or(source = 'recorded'),
        'platform', (select platform || ' · ' || os from public.member_activity_days where user_id = p.id and source = 'recorded' order by day desc limit 1)) from public.member_activity_days where user_id = p.id),
    'counts', jsonb_build_object('posts', (select count(*) from public.posts where author = p.id), 'comments', (select count(*) from public.comments where author = p.id),
      'followers', (select count(*) from public.follows where target_type = 'user' and target_id = p.id), 'tickets', (select count(*) from public.tickets where owner = p.id),
      'events_hosted', (select count(*) from public.events where host = p.id), 'reports_made', (select count(*) from public.reports where reporter = p.id),
      'reports_about', (select count(*) from public.reports r where (r.entity_type = 'profile' and r.entity_id = p.id) or (r.entity_type = 'post' and r.entity_id in (select id from public.posts where author = p.id)))),
    'restrictions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'reason_code', r.reason_code, 'note', r.note, 'starts_at', r.starts_at, 'ends_at', r.ends_at, 'lifted_at', r.lifted_at, 'automatic', r.created_by is null,
        'by', (select username from public.profiles where id = r.created_by)) order by r.created_at desc) from public.account_restrictions r where r.user_id = p.id), '[]'),
    'organisations', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'kind', o.kind, 'role', m.role, 'status', m.status)) from public.organization_members m join public.organizations o on o.id = m.organization_id where m.user_id = p.id), '[]'),
    'verification', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'scope', v.scope, 'state', v.state, 'at', v.submitted_at) order by v.created_at desc) from public.verification_requests v where v.user_id = p.id), '[]'),
    'risk', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'at', c.created_at)) from public.risk_cases c where c.subject_type = 'user' and c.subject_id = p.id), '[]'),
    'buyer_flag', (select reason from public.buyer_flags where user_id = p.id),
    'orders', case when money then coalesce((select jsonb_agg(to_jsonb(x)) from (select kind, id, status, provider, total_cents, created_at, paid_at from public.all_orders where buyer = p.id order by created_at desc limit 50) x), '[]') end);
end $$;

create or replace function public.admin_user_timeline(p_id uuid, p_before timestamptz default null) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('users.view');
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc) from (select * from (
      select created_at at, 'account' kind, 'Joined VYBE' text, null::text ref from public.profiles where id = p_id
      union all (select created_at, 'content', case when is_reel then 'Posted a reel' else 'Posted' end || ' (' || visibility || ')', id::text from public.posts where author = p_id and (p_before is null or created_at < p_before) order by created_at desc limit 50)
      union all (select created_at, 'event', 'Created an event: ' || title, id::text from public.events where host = p_id and (p_before is null or created_at < p_before) order by created_at desc limit 50)
      union all (select created_at, 'ticket', 'Got a ticket: ' || coalesce((select title from public.events e where e.id = t.event_id), 'event'), id::text from public.tickets t where owner = p_id and (p_before is null or created_at < p_before) order by created_at desc limit 50)
      union all (select created_at, 'order', 'Order (' || kind || '): ' || status, id::text from public.all_orders where public.admin_can('finance.view') and buyer = p_id and (p_before is null or created_at < p_before) order by created_at desc limit 50)
      union all (select created_at, 'safety', 'Report received: ' || reason, id::text from public.reports where entity_type = 'profile' and entity_id = p_id and (p_before is null or created_at < p_before) order by created_at desc limit 50)
      union all (select created_at, 'safety', case kind when 'suspend' then 'Suspended' when 'limit_posting' then 'Posting limited' else 'Warned' end || ': ' || replace(reason_code, '_', ' '), id::text from public.account_restrictions where user_id = p_id)
      union all (select lifted_at, 'safety', 'Restriction lifted', id::text from public.account_restrictions where user_id = p_id and lifted_at is not null)
      union all (select submitted_at, 'verification', 'Asked for verification: ' || state, id::text from public.verification_requests where user_id = p_id and submitted_at is not null)
      union all (select created_at, 'admin', 'Administration: ' || action, id::text from public.audit_log where entity_id = p_id and public.admin_can('audit.view') and (p_before is null or created_at < p_before) order by created_at desc limit 50)
    ) e where p_before is null or e.at < p_before order by e.at desc limit 50) x), '[]');
end $$;

/** Contact details and sign-ins: a separate permission, a reason, and an audit record each time. */
create or replace function public.admin_user_private(p_id uuid, p_reason text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u jsonb; s jsonb := null;
begin
  perform public.admin_require('users.private');
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Say why you need this person''s details' using errcode = '22023'; end if;
  select to_jsonb(a) into u from auth.users a where a.id = p_id;
  if u is null then raise exception 'No such account' using errcode = 'P0002'; end if;
  if to_regclass('auth.sessions') is not null then
    begin
      execute 'select coalesce(jsonb_agg(jsonb_build_object(''started'', created_at, ''last'', coalesce(refreshed_at::timestamptz, updated_at, created_at), ''agent'', left(user_agent, 200), ''second_factor'', aal::text = ''aal2'') order by created_at desc), ''[]'') from auth.sessions where user_id = $1' into s using p_id;
    exception when others then s := null; end;
  end if;
  perform public.admin_audit('user.private_view', 'profile', p_id, '{}', null, null, p_reason, 'users.private');
  return jsonb_build_object('email', u ->> 'email', 'phone', nullif(u ->> 'phone', ''), 'email_confirmed_at', u ->> 'email_confirmed_at', 'last_sign_in_at', u ->> 'last_sign_in_at', 'providers', u #> '{raw_app_meta_data,providers}', 'sessions', s);
end $$;

create or replace function public.admin_user_restrict(p_id uuid, p_kind text, p_days integer, p_reason_code text, p_note text) returns uuid language plpgsql security definer set search_path = '' as $$
declare rid uuid;
begin
  perform public.admin_require('users.restrict');
  if p_id = auth.uid() then raise exception 'You can''t restrict yourself' using errcode = '22023'; end if;
  if exists (select 1 from public.admin_roles_of(p_id)) then raise exception 'This person is staff. Take their access away first.' using errcode = '42501'; end if;
  if p_kind not in ('warning', 'limit_posting', 'suspend') then raise exception 'Unknown restriction' using errcode = '22023'; end if;
  if p_days is not null and p_days not between 1 and 3650 then raise exception 'Choose from 1 to 3650 days' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Say why' using errcode = '22023'; end if;
  if p_kind <> 'warning' and exists (select 1 from public.account_restrictions where user_id = p_id and kind = p_kind and lifted_at is null and (ends_at is null or ends_at > now())) then raise exception 'This restriction is already in force' using errcode = '22023'; end if;
  insert into public.account_restrictions (user_id, kind, reason_code, note, ends_at, created_by) values (p_id, p_kind, p_reason_code, left(btrim(p_note), 1000), now() + make_interval(days => p_days), auth.uid()) returning id into rid;
  insert into public.moderation_decisions (entity_type, entity_id, subject_user, actor, action, reason_code, note)
    values ('profile', p_id, p_id, auth.uid(), case p_kind when 'warning' then 'warn' else p_kind end, p_reason_code, left(btrim(p_note), 1000));
  insert into public.notifications (user_id, type, entity_type, entity_id, dedupe_key) values (p_id, 'account_status', 'profile', p_id, 'restrict:' || rid) on conflict (user_id, dedupe_key) do nothing;
  perform public.admin_audit('user.' || p_kind, 'profile', p_id, jsonb_build_object('restriction', rid, 'days', p_days, 'reason_code', p_reason_code), null, null, p_note, 'users.restrict');
  return rid;
end $$;
create or replace function public.admin_user_reinstate(p_restriction uuid, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare r public.account_restrictions;
begin
  perform public.admin_require('users.restrict');
  if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say why' using errcode = '22023'; end if;
  update public.account_restrictions set lifted_at = now(), lifted_by = auth.uid() where id = p_restriction and lifted_at is null returning * into r;
  if r.id is null then raise exception 'Nothing to lift' using errcode = 'P0002'; end if;
  insert into public.moderation_decisions (case_id, entity_type, entity_id, subject_user, actor, action, reason_code, note) values (r.case_id, 'profile', r.user_id, r.user_id, auth.uid(), 'lift', r.reason_code, left(btrim(p_note), 1000));
  insert into public.notifications (user_id, type, entity_type, entity_id, dedupe_key) values (r.user_id, 'account_status', 'profile', r.user_id, 'lift:' || r.id) on conflict (user_id, dedupe_key) do nothing;
  perform public.admin_audit('user.reinstate', 'profile', r.user_id, jsonb_build_object('restriction', r.id, 'kind', r.kind), null, null, p_note, 'users.restrict');
end $$;
create or replace function public.admin_user_end_sessions(p_id uuid, p_reason text) returns integer language plpgsql security definer set search_path = '' as $$
declare n integer := 0;
begin
  perform public.admin_require('users.recover');
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why' using errcode = '22023'; end if;
  if p_id <> auth.uid() and exists (select 1 from public.admin_roles_of(p_id)) and not public.admin_can('security.manage') then raise exception 'Only a Super Administrator can sign staff out' using errcode = '42501'; end if;
  if to_regclass('auth.sessions') is null then raise exception 'Sign-in sessions aren''t available here'; end if;
  execute 'delete from auth.sessions where user_id = $1' using p_id;
  get diagnostics n = row_count;
  perform public.admin_audit('user.end_sessions', 'profile', p_id, jsonb_build_object('sessions', n), null, null, p_reason, 'users.recover');
  return n;
end $$;
/** Checks and records a recovery; the edge function then has Supabase Auth email the person. The address never reaches the browser. */
create or replace function public.admin_recovery_begin(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('users.recover');
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why' using errcode = '22023'; end if;
  if exists (select 1 from public.admin_roles_of(p_id)) and not public.admin_can('security.manage') then raise exception 'Only a Super Administrator can recover a staff account' using errcode = '42501'; end if;
  if (select count(*) from public.audit_log where entity_id = p_id and action = 'user.recovery' and created_at > now() - interval '1 hour') >= 3 then raise exception 'Three recovery emails were already sent this hour' using errcode = '22023'; end if;
  perform public.admin_audit('user.recovery', 'profile', p_id, '{}', null, null, p_reason, 'users.recover');
end $$;
create or replace function public.recovery_address(p_id uuid) returns text language sql stable security definer set search_path = '' as $$ select email from auth.users where id = p_id $$;

/** Personal activity days are kept 400 days; the daily totals stay. */
create or replace function public.activity_purge() returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  delete from public.member_activity_days where day < public.sa_day() - 400;
  get diagnostics n = row_count; return n;
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('sa_day','sa_start','activity_ping','metrics_compute','metrics_tick','admin_metrics','admin_live_now','admin_audience','mask_email','admin_users','admin_user','admin_user_timeline','admin_user_private','admin_user_restrict',
     'admin_user_reinstate','admin_user_end_sessions','admin_recovery_begin','recovery_address','activity_purge') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('activity_ping','admin_metrics','admin_live_now','admin_audience','admin_users','admin_user','admin_user_timeline','admin_user_private','admin_user_restrict','admin_user_reinstate','admin_user_end_sessions','admin_recovery_begin') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.recovery_address(uuid) to service_role; end if;
end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-metrics', '*/10 * * * *', 'select public.metrics_tick()');
    perform cron.schedule('vybe-activity-purge', '40 2 * * *', 'select public.activity_purge()');
  end if;
exception when others then raise warning 'Scheduling failed: %', sqlerrm; end $$;
select public.metrics_tick();
