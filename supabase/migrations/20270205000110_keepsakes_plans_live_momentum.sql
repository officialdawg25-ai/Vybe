-- Migration 110: keepsakes, a fairer free Studio plan, and live momentum.
--
--   1. Studio plans: the free Participant plan gives a real taste (2 open recaps, 100 photos and videos, 25 people each)
--      instead of most of what a paid plan gives. Existing recaps keep the room they were created with (limit_floor), so
--      nobody loses space they already had. Limits stay data: Admin → Recaps can change them.
--   2. Time capsules can be set up to ten years ahead, and their author is told when one opens (capsule_opened).
--   3. Live momentum: viewers who join and hearts they send are counted on the server; when a personal live takes off,
--      friends and followers who are not watching yet are told once (live_trending), with a cooldown per person.
-- Nothing here deletes data. Re-runnable.

-- ------------------------------------------------------------------------------------------------ 1. Studio limits
alter table public.experiences add column if not exists limit_floor jsonb not null default '{}';
alter table public.experiences drop constraint if exists experiences_limit_floor_shape;
alter table public.experiences add constraint experiences_limit_floor_shape check (jsonb_typeof(limit_floor) = 'object');

-- Recaps that exist before the change keep at least the old free room (300 photos and videos, 50 people).
update public.experiences set limit_floor = '{"assets_per_recap": 300, "members_per_experience": 50}'::jsonb
 where limit_floor = '{}'::jsonb and created_at < now();

update public.plans set limits = limits || '{"active_experiences": 2, "assets_per_recap": 100, "members_per_experience": 25}'::jsonb,
       description = 'Join, contribute to, watch and keep every recap you are part of, free. Run 2 recaps of your own with up to 25 people and 100 photos and videos each.'
 where id = 'studio_participant' and (limits ->> 'assets_per_recap')::integer = 300 and (limits ->> 'members_per_experience')::integer = 50;

-- The room one recap has: its owner's plan, or what it was created with if that is more.
create or replace function public.experience_limit(p_experience uuid, p_key text) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(public.studio_limit(x.owner, p_key), coalesce((x.limit_floor ->> p_key)::integer, 0))
    from public.experiences x where x.id = p_experience $$;
revoke execute on function public.experience_limit(uuid, text) from public, anon, authenticated;

create or replace function public.experience_limits(p_experience uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', (public.studio_plan_for(x.owner)).name,
    'limits', (public.studio_plan_for(x.owner)).limits || jsonb_build_object(
       'assets_per_recap', public.experience_limit(x.id, 'assets_per_recap'),
       'members_per_experience', public.experience_limit(x.id, 'members_per_experience')),
    'members', (select count(*) from public.experience_members m where m.experience_id = x.id and m.status = 'active'),
    'assets', (select count(*) from public.recap_assets a join public.recaps r on r.id = a.recap_id where r.experience_id = x.id and a.status <> 'removed'))
  from public.experiences x where x.id = p_experience and public.experience_manager(x.id) $$;
revoke execute on function public.experience_limits(uuid) from public, anon;
grant execute on function public.experience_limits(uuid) to authenticated;

-- experience_join and recap_add_asset check the recap's own room instead of only its owner's plan. The functions are
-- re-created from their current definitions with that one call swapped, so nothing else about them changes.
do $$
declare f text; d text;
begin
  foreach f in array array['experience_join', 'recap_add_asset'] loop
    for d in select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = f loop
      if position('public.studio_limit(x.owner, ''members_per_experience'')' in d) > 0 or position('public.studio_limit(x.owner, ''assets_per_recap'')' in d) > 0 then
        d := replace(d, 'public.studio_limit(x.owner, ''members_per_experience'')', 'public.experience_limit(x.id, ''members_per_experience'')');
        d := replace(d, 'public.studio_limit(x.owner, ''assets_per_recap'')', 'public.experience_limit(x.id, ''assets_per_recap'')');
        execute d;
      end if;
    end loop;
  end loop;
end $$;

-- The free plan's limit messages point at the way out.
do $$
declare d text;
begin
  for d in select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('experience_join', 'recap_add_asset') loop
    d := replace(d, '''This experience is full''', '''This recap is full. Its creator can make room with a bigger Studio plan.''');
    d := replace(d, '''This recap is full''', '''This recap has no room for more photos and videos. Its creator can make room with a bigger Studio plan.''');
    execute d;
  end loop;
end $$;

-- ------------------------------------------------------------------------------------- notification types (2 and 3)
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
    union select unnest(array['live_started', 'live_trending', 'capsule_opened'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ------------------------------------------------------------------------------------------------ 2. Time capsules
do $$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'trg_post_links';
  if d is not null and position('interval ''5 years''' in d) > 0 then
    d := replace(d, 'now() + interval ''5 years''', 'now() + interval ''10 years''');
    d := replace(d, 'between an hour and five years from now', 'between an hour and ten years from now');
    execute d;
  end if;
end $$;

alter table public.posts add column if not exists capsule_told_at timestamptz;
create index if not exists posts_capsule_due_idx on public.posts (release_at) where release_at is not null and capsule_told_at is null;

-- Tell authors their capsules have opened (at most 500 a run). Runs from pg_cron when available, and whenever the author
-- opens their notifications, so it does not depend on cron.
create or replace function public.capsule_sweep(p_user uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer := 0; r record;
begin
  for r in select id, author from public.posts
            where release_at is not null and release_at <= now() and capsule_told_at is null and moderation_state in ('published', 'limited')
              and (p_user is null or author = p_user)
            order by release_at limit 500 for update skip locked loop
    perform public.notify_many(array[r.author], 'capsule_opened', 'capsule_opened', null, 'post', r.id, 'capsule:' || r.id);
    update public.posts set capsule_told_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.capsule_sweep(uuid) from public, anon, authenticated;

create or replace function public.my_capsule_sweep() returns integer
language sql security definer set search_path = '' as $$ select case when auth.uid() is null then 0 else public.capsule_sweep(auth.uid()) end $$;
revoke execute on function public.my_capsule_sweep() from public, anon;
grant execute on function public.my_capsule_sweep() to authenticated;

-- Capsules that opened before this migration are marked as told, so nobody gets a burst of old news.
update public.posts set capsule_told_at = release_at where release_at is not null and release_at <= now() and capsule_told_at is null;

-- ------------------------------------------------------------------------------------------------ 3. Live momentum
create table if not exists public.live_watchers (
  stream_id uuid not null references public.live_streams(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  hearts integer not null default 0 check (hearts >= 0),
  last_heart_at timestamptz,
  primary key (stream_id, user_id)
);
create index if not exists live_watchers_user_idx on public.live_watchers (user_id);
alter table public.live_watchers enable row level security;
revoke all on public.live_watchers from anon, authenticated;   -- written and read only through the functions below

create table if not exists public.live_momentum (
  stream_id uuid primary key references public.live_streams(id) on delete cascade,
  hearts integer not null default 0 check (hearts >= 0),
  waves integer not null default 0 check (waves between 0 and 2),
  last_wave_at timestamptz
);
alter table public.live_momentum enable row level security;
revoke all on public.live_momentum from anon, authenticated;

-- Thresholds: a first wave once a live has 3 viewers or 25 hearts, a second at 20 viewers or 200 hearts.
-- A person gets at most one live_trending from other lives every 3 hours, and at most one per wave of a live.
create or replace function public.live_momentum_check(p_stream uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare s public.live_streams; m public.live_momentum; who uuid[]; next_wave integer; n integer;
begin
  select * into s from public.live_streams where id = p_stream;
  if not found or s.status <> 'live' or s.space_id is not null or s.event_id is not null then return 0; end if;
  if s.started_at is null or s.started_at > now() - interval '1 minute' then return 0; end if;
  insert into public.live_momentum (stream_id) values (p_stream) on conflict (stream_id) do nothing;
  select * into m from public.live_momentum where stream_id = p_stream for update;
  next_wave := m.waves + 1;
  if next_wave > 2 then return 0; end if;
  if m.last_wave_at is not null and m.last_wave_at > now() - interval '5 minutes' then return 0; end if;
  if not ((next_wave = 1 and (s.viewers_peak >= 3 or m.hearts >= 25)) or (next_wave = 2 and (s.viewers_peak >= 20 or m.hearts >= 200))) then return 0; end if;
  select coalesce(array_agg(distinct x), '{}') into who from (
    select case when f.requester = s.host then f.addressee else f.requester end as x
      from public.friendships f where f.status = 'accepted' and (f.requester = s.host or f.addressee = s.host)
    union
    select fo.follower from public.follows fo where s.visibility = 'public' and fo.target_type = 'profile' and fo.target_id = s.host
  ) t
  where not exists (select 1 from public.live_watchers w where w.stream_id = s.id and w.user_id = t.x)
    and not exists (select 1 from public.notifications nn where nn.user_id = t.x and nn.type = 'live_trending'
                     and nn.entity_id is distinct from s.id and nn.created_at > now() - interval '3 hours');
  n := public.notify_many(who, 'live_trending', 'live_started', s.host, 'live', s.id, 'live-hot' || next_wave || ':' || s.id);
  update public.live_momentum set waves = next_wave, last_wave_at = now() where stream_id = p_stream;
  return n;
end $$;
revoke execute on function public.live_momentum_check(uuid) from public, anon, authenticated;

-- A viewer opened the live (called by the app once the room connects). Needs the same right to watch as the token.
create or replace function public.live_watching(p_stream uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in to watch' using errcode = '28000'; end if;
  if not public.can_watch_stream(p_stream) then raise exception 'Not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.live_streams where id = p_stream and status = 'live' and host <> me) then return; end if;
  insert into public.live_watchers (stream_id, user_id) values (p_stream, me) on conflict do nothing;
end $$;
revoke execute on function public.live_watching(uuid) from public, anon;
grant execute on function public.live_watching(uuid) to authenticated;

-- Hearts a viewer sent since the last call (the app batches them). At most 30 a call and one call every 3 seconds per
-- viewer, so the count stays a fair signal however fast someone taps.
create or replace function public.live_hearts(p_stream uuid, p_count integer) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); k integer := least(greatest(coalesce(p_count, 0), 0), 30); ok boolean;
begin
  if me is null or k = 0 then return; end if;
  update public.live_watchers set hearts = hearts + k, last_heart_at = now()
   where stream_id = p_stream and user_id = me and (last_heart_at is null or last_heart_at < now() - interval '3 seconds')
     and exists (select 1 from public.live_streams s where s.id = p_stream and s.status = 'live')
  returning true into ok;
  if not coalesce(ok, false) then return; end if;
  insert into public.live_momentum (stream_id, hearts) values (p_stream, k)
    on conflict (stream_id) do update set hearts = public.live_momentum.hearts + excluded.hearts;
  perform public.live_momentum_check(p_stream);
end $$;
revoke execute on function public.live_hearts(uuid, integer) from public, anon;
grant execute on function public.live_hearts(uuid, integer) to authenticated;

-- The host's own view of how the live is going (never who sent hearts).
create or replace function public.live_momentum_get(p_stream uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('hearts', coalesce(m.hearts, 0), 'watched', (select count(*) from public.live_watchers w where w.stream_id = s.id),
                            'waves', coalesce(m.waves, 0))
    from public.live_streams s left join public.live_momentum m on m.stream_id = s.id
   where s.id = p_stream and s.host = auth.uid() $$;
revoke execute on function public.live_momentum_get(uuid) from public, anon;
grant execute on function public.live_momentum_get(uuid) to authenticated;

-- Viewer counts from the LiveKit webhook also feed momentum.
create or replace function public.live_apply_event(p_room text, p_event text, p_viewers integer default null) returns void
language plpgsql security definer set search_path = '' as $$
declare sid uuid;
begin
  if p_event = 'room_started' then
    update public.live_streams set status = 'live', started_at = coalesce(started_at, now()) where room = p_room and status = 'scheduled' returning id into sid;
    if sid is not null then perform public.notify_live_started(sid); end if;
  elsif p_event = 'room_finished' then
    update public.live_streams set status = 'ended', ended_at = coalesce(ended_at, now()), ended_reason = coalesce(ended_reason, 'room_finished') where room = p_room and status in ('scheduled', 'live');
  elsif p_event = 'viewers' and p_viewers is not null then
    update public.live_streams set viewers_peak = greatest(viewers_peak, p_viewers) where room = p_room returning id into sid;
    if sid is not null then perform public.live_momentum_check(sid); end if;
  end if;
end $$;
revoke execute on function public.live_apply_event(text, text, integer) from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.live_apply_event(text, text, integer), public.capsule_sweep(uuid) to service_role;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-capsule-sweep', '*/15 * * * *', 'select public.capsule_sweep()');
  end if;
exception when others then null;
end $$;
