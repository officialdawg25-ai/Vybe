-- Migration 75: views, learning from what each person taps, and privacy-conscious screen analytics.
--
-- 1. VIEWS. post_views holds one row per post, viewer and day (a person counts once a day however often they replay),
--    only for posts that person may see, never for their own. Raw rows live 90 days (each write prunes the writer's old
--    rows); post_view_totals keeps the running totals so nothing is lost. Nobody reads rows directly: creators get
--    totals for their own posts from post_insights().
-- 2. LEARNING. feed_affinity is what VYBE learned about one member: which Home rails they open or hide, and which
--    creators they watch to the end or skip. Scores decay (half-life 21 days) and are capped. Members can read, clear or
--    switch it off (kind 'off'); the server stops learning when it is off. Only they can see it.
-- 3. SCREEN ANALYTICS. ui_counts are per-day totals per screen and action: no user id, no device, no content id.
--    Writes share the existing client_metric_quota (300 per member per day).

-- ---------------------------------------------------------------- 1. views
create table if not exists public.post_views (
  post_id uuid not null references public.posts(id) on delete cascade,
  viewer uuid not null references public.profiles(id) on delete cascade,
  day date not null default current_date,
  ms integer not null default 0 check (ms >= 0 and ms <= 3600000),
  completed boolean not null default false,
  primary key (post_id, viewer, day)
);
create index if not exists post_views_viewer_idx on public.post_views (viewer, day);
alter table public.post_views enable row level security;
revoke all on public.post_views from anon, authenticated;

create table if not exists public.post_view_totals (
  post_id uuid primary key references public.posts(id) on delete cascade,
  views bigint not null default 0,          -- person-days
  completes bigint not null default 0,
  watch_ms bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.post_view_totals enable row level security;
revoke all on public.post_view_totals from anon, authenticated;

-- ---------------------------------------------------------------- 2. learning
create table if not exists public.feed_affinity (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('rail', 'creator', 'off')),
  key text not null check (char_length(key) between 1 and 64),
  score real not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, key)
);
alter table public.feed_affinity enable row level security;
revoke all on public.feed_affinity from anon, authenticated;
grant select, delete on public.feed_affinity to authenticated;
drop policy if exists feed_affinity_own_select on public.feed_affinity;
create policy feed_affinity_own_select on public.feed_affinity for select to authenticated using (user_id = auth.uid());
drop policy if exists feed_affinity_own_delete on public.feed_affinity;
create policy feed_affinity_own_delete on public.feed_affinity for delete to authenticated using (user_id = auth.uid());

-- the score as of now: decayed from when it was last written
create or replace function public.affinity_now(s real, at timestamptz) returns real
language sql immutable set search_path = '' as $$
  select (s * power(0.5, extract(epoch from (now() - at)) / (21 * 86400)))::real $$;

-- ---------------------------------------------------------------- 3. screen analytics
create table if not exists public.ui_counts (
  day date not null default current_date,
  screen text not null check (screen in ('home', 'reels', 'discover', 'recaps', 'friends', 'trending', 'opportunities', 'communities', 'profile')),
  action text not null check (action ~ '^[a-z][a-z0-9_]{1,47}$'),
  n bigint not null default 0,
  primary key (day, screen, action)
);
alter table public.ui_counts enable row level security;
revoke all on public.ui_counts from anon, authenticated;

-- ---------------------------------------------------------------- one write path for all three
-- events: [{t:'view', p:uuid, ms:int, c:bool} | {t:'learn', k:'rail'|'creator', key:text, d:number} | {t:'ui', s:screen, a:action}]
create or replace function public.record_engagement(events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); k int; used int; e jsonb; pid uuid; ms int; done boolean; p public.posts; ok int := 0; inserted boolean; d real; prev public.post_views;
begin
  if me is null or jsonb_typeof(events) is distinct from 'array' then return 0; end if;
  k := least(jsonb_array_length(events), 50);
  if k = 0 then return 0; end if;
  insert into public.client_metric_quota as q (user_id, day, n) values (me, current_date, k)
    on conflict (user_id) do update set n = case when q.day = current_date then q.n + k else k end, day = current_date
    returning n into used;
  if used > 600 then return 0; end if;

  for e in select value from jsonb_array_elements(events) limit 50 loop
    begin
      if e->>'t' = 'view' then
        pid := (e->>'p')::uuid;
        ms := least(greatest(coalesce(case when jsonb_typeof(e->'ms') = 'number' then (e->>'ms')::numeric end, 0), 0), 3600000)::int;
        done := coalesce((e->>'c')::boolean, false);
        if ms < 1000 and not done then continue; end if;                   -- a glance is not a view
        select * into p from public.posts where id = pid;
        if not found or p.author = me or not public.can_view_post(p) then continue; end if;
        select * into prev from public.post_views where post_id = pid and viewer = me and day = current_date;
        inserted := not found;
        insert into public.post_views as v (post_id, viewer, ms, completed) values (pid, me, ms, done)
          on conflict (post_id, viewer, day) do update set ms = greatest(v.ms, excluded.ms), completed = v.completed or excluded.completed;
        insert into public.post_view_totals as t (post_id, views, completes, watch_ms) values (pid, 1, done::int, ms)
          on conflict (post_id) do update set
            views = t.views + inserted::int,
            completes = t.completes + (done and not coalesce(prev.completed, false))::int,
            watch_ms = t.watch_ms + greatest(0, ms - coalesce(prev.ms, 0)),
            updated_at = now();
        ok := ok + 1;
      elsif e->>'t' = 'learn' then
        if exists (select 1 from public.feed_affinity where user_id = me and kind = 'off') then continue; end if;
        if e->>'k' not in ('rail', 'creator') or coalesce(e->>'key', '') !~ '^[a-z0-9_-]{1,64}$' then continue; end if;
        d := least(greatest(coalesce(case when jsonb_typeof(e->'d') = 'number' then (e->>'d')::numeric end, 0), -3), 3)::real;
        if d = 0 then continue; end if;
        insert into public.feed_affinity as f (user_id, kind, key, score) values (me, e->>'k', e->>'key', d)
          on conflict (user_id, kind, key) do update set score = least(20, greatest(-10, public.affinity_now(f.score, f.updated_at) + excluded.score)), updated_at = now();
        ok := ok + 1;
      elsif e->>'t' = 'ui' then
        insert into public.ui_counts as u (screen, action, n) values (e->>'s', e->>'a', 1)
          on conflict (day, screen, action) do update set n = u.n + 1;
        ok := ok + 1;
      end if;
    exception when others then null;                                     -- one bad event never drops the batch
    end;
  end loop;
  -- 90 days of raw views per person; the totals stay
  delete from public.post_views where viewer = me and day < current_date - 90;
  return ok;
end $$;

-- the creator's own numbers; null for anyone else
create or replace function public.post_insights(p_post uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('views', coalesce(t.views, 0), 'completes', coalesce(t.completes, 0), 'watch_ms', coalesce(t.watch_ms, 0),
    'viewers_7d', (select count(distinct v.viewer) from public.post_views v where v.post_id = p.id and v.day > current_date - 7))
  from public.posts p left join public.post_view_totals t on t.post_id = p.id
  where p.id = p_post and p.author = auth.uid() $$;

-- what VYBE learned about me, decayed to now, strongest first
create or replace function public.my_feed_affinity() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'off', exists (select 1 from public.feed_affinity where user_id = auth.uid() and kind = 'off'),
    'rails', coalesce((select jsonb_object_agg(key, round(public.affinity_now(score, updated_at)::numeric, 2)) from public.feed_affinity where user_id = auth.uid() and kind = 'rail'), '{}'),
    'creators', coalesce((select jsonb_agg(jsonb_build_object('id', f.key, 'score', round(public.affinity_now(f.score, f.updated_at)::numeric, 2), 'username', pr.username, 'display_name', pr.display_name)
        order by public.affinity_now(f.score, f.updated_at) desc)
      from public.feed_affinity f left join public.profiles pr on pr.id::text = f.key
      where f.user_id = auth.uid() and f.kind = 'creator' and abs(public.affinity_now(f.score, f.updated_at)) >= 0.25), '[]'))
  where auth.uid() is not null $$;

-- switch learning off (also forgets) or back on
create or replace function public.set_feed_learning(p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_on then delete from public.feed_affinity where user_id = auth.uid() and kind = 'off';
  else
    delete from public.feed_affinity where user_id = auth.uid();
    insert into public.feed_affinity (user_id, kind, key, score) values (auth.uid(), 'off', 'all', 0) on conflict do nothing;
  end if;
  return p_on;
end $$;

-- admin: screen totals for the last n days
create or replace function public.ui_counts_summary(p_days integer default 14) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('screen', screen, 'action', action, 'n', n) order by screen, n desc)
    from (select screen, action, sum(n)::bigint n from public.ui_counts where day > current_date - least(greatest(p_days, 1), 90) group by screen, action) s), '[]');
end $$;

revoke execute on function public.record_engagement(jsonb), public.post_insights(uuid), public.my_feed_affinity(), public.set_feed_learning(boolean), public.ui_counts_summary(integer) from public, anon;
grant execute on function public.record_engagement(jsonb), public.post_insights(uuid), public.my_feed_affinity(), public.set_feed_learning(boolean), public.ui_counts_summary(integer) to authenticated;
