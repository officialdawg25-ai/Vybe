-- Media health (monitoring): how often uploads, video playback and media links succeed or fail on real devices, so an
-- outage (R2, Stream, the media-url function, a bad release) shows up on Admin → Performance instead of in complaints.
--
--  * Counters only: per day, what happened (upload a picture, play a video…), ok or failed, a coarse reason, connection
--    type and device class. Never an id, path, URL, name or content. Every signed-in session reports (not sampled), at
--    most 300 events a day per member; the app adds up repeats before sending.
--  * Kept 90 days. Read only by admins, through media_health_summary.
-- Rollback: drop function public.record_media_health(jsonb), public.media_health_summary(integer);
--           drop table public.media_health, public.media_health_quota.

create table if not exists public.media_health (
  day     date not null default current_date,
  event   text not null check (event in ('upload_picture', 'upload_sound', 'upload_file', 'upload_video', 'play_video', 'sign_media')),
  outcome text not null check (outcome in ('ok', 'fail')),
  reason  text not null check (reason in ('none', 'network', 'rejected', 'server', 'offline', 'playback', 'slow', 'other')),
  net     text not null check (net in ('4g', '3g', '2g', 'slow-2g', 'unknown')),
  device  text not null check (device in ('phone', 'tablet', 'desktop')),
  n       integer not null default 0 check (n >= 0),
  primary key (day, event, outcome, reason, net, device)
);
alter table public.media_health enable row level security;
revoke all on public.media_health from anon, authenticated;

create table if not exists public.media_health_quota (
  user_id uuid primary key references auth.users(id) on delete cascade,
  day date not null,
  n integer not null
);
alter table public.media_health_quota enable row level security;
revoke all on public.media_health_quota from anon, authenticated;

-- events: [{e, o, r, c, d, n}] (at most 30 entries; n is how many times it happened, 1–50).
create or replace function public.record_media_health(events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare total integer; used integer; k integer;
begin
  if auth.uid() is null or jsonb_typeof(events) is distinct from 'array' then return 0; end if;
  create temporary table if not exists _mh (event text, outcome text, reason text, net text, device text, n integer) on commit drop;
  delete from _mh;
  insert into _mh
  select x->>'e', x->>'o', coalesce(x->>'r', 'none'), x->>'c', x->>'d', (x->>'n')::integer
    from (select value as x from jsonb_array_elements(events) limit 30) s
   where jsonb_typeof(x->'n') = 'number' and (x->>'n') ~ '^[0-9]{1,2}$' and (x->>'n')::integer between 1 and 50
     and x->>'e' in ('upload_picture', 'upload_sound', 'upload_file', 'upload_video', 'play_video', 'sign_media')
     and x->>'o' in ('ok', 'fail')
     and coalesce(x->>'r', 'none') in ('none', 'network', 'rejected', 'server', 'offline', 'playback', 'slow', 'other')
     and x->>'c' in ('4g', '3g', '2g', 'slow-2g', 'unknown')
     and x->>'d' in ('phone', 'tablet', 'desktop');
  select coalesce(sum(n), 0) into total from _mh;
  if total = 0 then return 0; end if;
  insert into public.media_health_quota as q (user_id, day, n) values (auth.uid(), current_date, total)
    on conflict (user_id) do update set n = case when q.day = current_date then q.n + total else total end, day = current_date
    returning n into used;
  if used > 300 then return 0; end if;
  insert into public.media_health as h (event, outcome, reason, net, device, n)
  select event, outcome, case when outcome = 'ok' then 'none' else reason end, net, device, sum(n) from _mh group by 1, 2, 3, 4, 5
  on conflict (day, event, outcome, reason, net, device) do update set n = h.n + excluded.n;
  get diagnostics k = row_count;
  if random() < 0.01 then delete from public.media_health where day < current_date - 90; end if;   -- retention
  return total;
end $$;

-- For admins: per event, how many succeeded and failed over the last `days` days, the failure rate, and the reasons.
create or replace function public.media_health_summary(days integer default 7)
returns table (event text, ok bigint, failed bigint, fail_rate real, reasons jsonb, by_net jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    with w as (select * from public.media_health h where h.day > current_date - greatest(1, least(days, 90)))
    select e.event,
           coalesce((select sum(n) from w where w.event = e.event and w.outcome = 'ok'), 0)::bigint,
           coalesce((select sum(n) from w where w.event = e.event and w.outcome = 'fail'), 0)::bigint,
           (coalesce((select sum(n) from w where w.event = e.event and w.outcome = 'fail'), 0)::real
             / nullif((select sum(n) from w where w.event = e.event), 0))::real,
           coalesce((select jsonb_object_agg(reason, c) from (select reason, sum(n) c from w where w.event = e.event and w.outcome = 'fail' group by reason) r), '{}'::jsonb),
           coalesce((select jsonb_object_agg(net, rate) from (
             select net, round((sum(n) filter (where outcome = 'fail'))::numeric / nullif(sum(n), 0), 3) rate from w where w.event = e.event group by net) b where rate is not null), '{}'::jsonb)
      from (select distinct w.event from w) e
     order by 1;
end $$;

revoke execute on function public.record_media_health(jsonb), public.media_health_summary(integer) from public, anon;
grant execute on function public.record_media_health(jsonb), public.media_health_summary(integer) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on public.media_health to service_role;
  end if;
end $$;
