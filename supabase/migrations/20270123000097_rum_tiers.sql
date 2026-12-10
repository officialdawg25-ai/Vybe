-- Migration 97: real-user monitoring by network tier (Phase 2).
--
-- Field performance samples (migration 25) now carry the measured network tier of the device when the sample was taken
-- (excellent / good / moderate / poor / critical / offline / unknown, from the app's own measurement, lib/velocity/network),
-- and two more feed timings are accepted: the first page and each next page of a feed. Admins get percentiles per tier.
-- Additive only: one nullable column, a wider list of accepted names, the same insert function with one more field, and a
-- new admin summary. Existing rows and the existing summary are untouched. Still numbers and coarse buckets only.

alter table public.client_metrics add column if not exists tier text;
alter table public.client_metrics drop constraint if exists client_metrics_tier_check;
alter table public.client_metrics add constraint client_metrics_tier_check
  check (tier is null or tier in ('excellent', 'good', 'moderate', 'poor', 'critical', 'offline', 'unknown'));

alter table public.client_metrics drop constraint if exists client_metrics_name_check;
alter table public.client_metrics add constraint client_metrics_name_check
  check (name in ('lcp', 'fcp', 'cls', 'inp', 'ttfb', 'first_post', 'reel_start', 'reel_stall_ms', 'live_first_frame', 'live_reconnect', 'feed_first_page', 'feed_next_page'));

create or replace function public.record_client_metrics(samples jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare k integer; used integer;
begin
  if auth.uid() is null or jsonb_typeof(samples) is distinct from 'array' then return 0; end if;
  k := least(jsonb_array_length(samples), 30);
  if k = 0 then return 0; end if;
  insert into public.client_metric_quota as q (user_id, day, n) values (auth.uid(), current_date, k)
    on conflict (user_id) do update set n = case when q.day = current_date then q.n + k else k end, day = current_date
    returning n into used;
  if used > 300 then return 0; end if;
  insert into public.client_metrics (name, value, route, net, mode, device, tier)
  select e->>'n', (e->'v')::numeric::real, e->>'r', e->>'c', e->>'m', e->>'d',
         case when e->>'t' in ('excellent', 'good', 'moderate', 'poor', 'critical', 'offline', 'unknown') then e->>'t' end
  from (select value as e from jsonb_array_elements(samples) limit 30) s
  where (case when jsonb_typeof(e->'v') = 'number' then (e->'v')::numeric end) >= 0           -- never casts a non-number
    and (case when jsonb_typeof(e->'v') = 'number' then (e->'v')::numeric end) < 600000
    and e->>'n' in ('lcp', 'fcp', 'cls', 'inp', 'ttfb', 'first_post', 'reel_start', 'reel_stall_ms', 'live_first_frame', 'live_reconnect', 'feed_first_page', 'feed_next_page')
    and e->>'r' in ('home', 'discover', 'reels', 'live', 'profile', 'other')
    and e->>'c' in ('4g', '3g', '2g', 'slow-2g', 'unknown')
    and e->>'m' in ('auto', 'high', 'saver', 'device')
    and e->>'d' in ('phone', 'tablet', 'desktop');
  get diagnostics k = row_count;
  if random() < 0.02 then delete from public.client_metrics where created_at < now() - interval '30 days'; end if;   -- retention
  return k;
end $$;
revoke execute on function public.record_client_metrics(jsonb) from public, anon;
grant execute on function public.record_client_metrics(jsonb) to authenticated;

-- Admins: median / p75 / p95 per metric, screen and measured network tier (samples sent before this update show as 'unknown').
create or replace function public.client_metrics_by_tier(days integer default 7)
returns table(name text, route text, tier text, n bigint, p50 real, p75 real, p95 real)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select m.name, m.route, coalesce(m.tier, 'unknown'), count(*),
           percentile_cont(0.5) within group (order by m.value)::real,
           percentile_cont(0.75) within group (order by m.value)::real,
           percentile_cont(0.95) within group (order by m.value)::real
    from public.client_metrics m
    where m.created_at > now() - make_interval(days => greatest(1, least(days, 30)))
    group by 1, 2, 3
    order by 1, 2, 3;
end $$;
revoke execute on function public.client_metrics_by_tier(integer) from public, anon;
grant execute on function public.client_metrics_by_tier(integer) to authenticated;
