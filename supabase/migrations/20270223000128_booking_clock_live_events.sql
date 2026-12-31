-- The booking deadlines sweep runs inside the database, and a broadcast nobody closed leaves Discover.
--
-- 1. sweep_bookings() was only started by a GitHub workflow. GitHub ran its half-hourly schedule every four to eight hours,
--    and not at all once the access token it needs was refused (from 2026-12-30). pg_cron needs no token and keeps time.
-- 2. discover_live listed every stream marked live, however long ago its event finished, so a broadcast that never got its
--    "ended" message kept a past event in Discover. It is left out 12 hours after both its start and its event's end.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-booking-sweep', '*/10 * * * *', 'select public.sweep_bookings()');
  end if;
end $$;

create or replace function public.discover_live(p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select coalesce(jsonb_agg(x.j order by x.live desc, x.at), '[]'::jsonb) into r from (
    select jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status, 'access', s.access, 'scheduled_for', s.scheduled_for, 'started_at', s.started_at,
        'viewers', case when s.status = 'live' then s.viewers_peak end,
        'can_watch', public.can_watch_stream(s.id),
        'host', (select coalesce(nullif(p.display_name, ''), p.username) from public.profiles p where p.id = s.host),
        'org', (select o.name from public.organizations o where o.id = s.organization_id),
        'event', jsonb_build_object('id', e.id, 'title', e.title, 'city', e.city, 'venue', e.venue, 'cover_path', e.cover_path, 'starts_at', e.starts_at, 'timezone', e.timezone, 'format', e.format)) as j,
      (s.status = 'live') as live, coalesce(s.started_at, s.scheduled_for, s.created_at) as at
    from public.live_streams s join public.events e on e.id = s.event_id
    where s.status in ('live', 'scheduled') and s.event_id is not null
      and ((s.status = 'live' and (coalesce(s.started_at, s.created_at) > now() - interval '12 hours' or coalesce(e.ends_at, e.starts_at + interval '4 hours') > now() - interval '12 hours'))
           or s.status = 'scheduled' and coalesce(s.scheduled_for, e.starts_at) between now() - interval '2 hours' and now() + interval '7 days')
      and e.status = 'active' and s.visibility = 'public' and public.can_view_event(e) and not public.is_blocked(me, s.host)
      and not exists (select 1 from public.live_bans b where b.stream_id = s.id and b.user_id = me)
    order by (s.status = 'live') desc, coalesce(s.started_at, s.scheduled_for, s.created_at)
    limit least(greatest(p_limit, 1), 40)
  ) x;
  return r;
end $$;
