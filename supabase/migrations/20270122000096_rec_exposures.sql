-- Discovery-to-Action Phase 1 (docs/discovery-to-action-phase0-audit.md): record what recommendations were shown.
-- Additive only. Nothing here changes what any feed, rail or ranking returns.
--
--  ranker_versions  the rules each recommendation source used, numbered. Event ranking gets a new version every time an
--                   admin saves its weights, so every exposure says which weights produced it.
--  rec_exposures    one row per item a person actually saw on screen (at least half visible): where, in which position,
--                   from which source and version, and the reason codes the card showed. Kept 90 days.
--  record_exposures the only write path: signed-in people only, batched, rate limited, every field checked.
--
-- Nothing is inferred about anyone. No location, text or device data is stored. The person can read their own rows.

-- ---------------------------------------------------------------- ranker versions
create table if not exists public.ranker_versions (
  ranker text not null check (ranker ~ '^[a-z][a-z0-9_]{1,39}$'),
  version int not null check (version >= 1),
  weights jsonb not null default '{}'::jsonb,
  note text check (char_length(note) <= 300),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (ranker, version)
);
alter table public.ranker_versions enable row level security;
revoke all on public.ranker_versions from anon, authenticated;
grant select on public.ranker_versions to authenticated;
drop policy if exists ranker_versions_admin_read on public.ranker_versions;
create policy ranker_versions_admin_read on public.ranker_versions for select to authenticated using (public.is_admin());

-- What each source does today, recorded as version 1. home_rails mirrors RAIL_WEIGHTS in src/components/FeedSuggestions.tsx
-- (a unit test keeps the two equal: changing the client's weights needs a new version here).
insert into public.ranker_versions (ranker, version, weights, note) values
  ('home_rails', 1, '{"weights":{"reels":3,"trending":3,"people":2,"plans":2,"recaps":2,"memories":2},"default_weight":1,"rails_per_visit":6,"first_after_post":4,"every_posts":8,"learned":"feed_affinity rail scores"}'::jsonb,
   'Weighted random order of Home rails, nudged by what the member opened or hid (migration 75)'),
  ('feed_suggestions', 1, '{}'::jsonb, 'People, plans and artists ranked by shared interests, mutual friends and place (migration 27)'),
  ('event_ranking', 1, public.event_ranking_settings(), 'Explainable event ranking (migration 74); weights as saved when this was recorded'),
  ('discovery_surprise', 1, '{}'::jsonb, 'Public posts from outside the reader''s circle (migration 80)'),
  ('recency', 1, '{}'::jsonb, 'Newest first, no personal ranking'),
  ('shuffle', 1, '{}'::jsonb, 'Random order of an unranked list'),
  ('schedule', 1, '{}'::jsonb, 'Soonest first')
on conflict (ranker, version) do nothing;

-- A new event_ranking version whenever the saved weights change (only when they actually differ from the latest).
create or replace function public.trg_event_ranking_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cur jsonb; nxt int;
begin
  if new.key <> 'event_ranking' then return new; end if;
  select weights, version + 1 into cur, nxt from public.ranker_versions where ranker = 'event_ranking' order by version desc limit 1;
  if cur is not distinct from public.event_ranking_settings() then return new; end if;
  insert into public.ranker_versions (ranker, version, weights, note, created_by)
    values ('event_ranking', coalesce(nxt, 1), public.event_ranking_settings(), 'Weights saved by an admin', auth.uid())
    on conflict (ranker, version) do nothing;
  return new;
end $$;
revoke all on function public.trg_event_ranking_version() from public, anon, authenticated;
drop trigger if exists event_ranking_version on public.site_settings;
create trigger event_ranking_version after insert or update of published on public.site_settings
  for each row execute function public.trg_event_ranking_version();

-- ---------------------------------------------------------------- exposures
create table if not exists public.rec_exposures (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  request_id uuid not null,
  surface text not null check (surface in ('home', 'discover')),
  slot text not null check (slot ~ '^[a-z][a-z0-9_]{1,31}$'),
  position int not null check (position between 0 and 199),
  item_kind text not null check (item_kind in ('rail', 'profile', 'org', 'event', 'post', 'community', 'live', 'recap', 'opportunity')),
  item_id text not null check (item_id ~ '^[a-z0-9_-]{1,64}$'),
  ranker text not null,
  ranker_version int not null,
  reasons text[] not null default '{}' check (cardinality(reasons) <= 4),
  propensity real check (propensity > 0 and propensity <= 1),
  learning boolean not null,
  created_at timestamptz not null default now(),
  foreign key (ranker, ranker_version) references public.ranker_versions(ranker, version),
  unique (user_id, request_id, item_kind, item_id)
);
create index if not exists rec_exposures_user_time on public.rec_exposures (user_id, created_at);
create index if not exists rec_exposures_time on public.rec_exposures (created_at);
create index if not exists rec_exposures_item on public.rec_exposures (item_kind, item_id, created_at);
alter table public.rec_exposures enable row level security;
revoke all on public.rec_exposures from anon, authenticated;
grant select on public.rec_exposures to authenticated;
drop policy if exists rec_exposures_own on public.rec_exposures;
create policy rec_exposures_own on public.rec_exposures for select to authenticated using (user_id = auth.uid());

create table if not exists public.rec_exposure_quota (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  day date not null default current_date,
  n int not null default 0
);
alter table public.rec_exposure_quota enable row level security;
revoke all on public.rec_exposure_quota from anon, authenticated;

-- items: [{r: request uuid, s: surface, sl: slot, p: position, k: item kind, i: item id, rk: ranker, v?: version, why?: [codes]}]
-- Returns how many rows were stored. Bad items are skipped, never the batch. Version defaults to the ranker's latest.
create or replace function public.record_exposures(items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); k int; used int; e jsonb; ok int := 0; v int; learn boolean; why text[]; n int;
begin
  if me is null or jsonb_typeof(items) is distinct from 'array' then return 0; end if;
  k := least(jsonb_array_length(items), 100);
  if k = 0 then return 0; end if;
  insert into public.rec_exposure_quota as q (user_id, day, n) values (me, current_date, k)
    on conflict (user_id) do update set n = case when q.day = current_date then q.n + k else k end, day = current_date
    returning q.n into used;
  if used > 3000 then return 0; end if;
  learn := not exists (select 1 from public.feed_affinity where user_id = me and kind = 'off');

  for e in select value from jsonb_array_elements(items) limit 100 loop
    begin
      if jsonb_typeof(e->'v') = 'number' then
        select version into v from public.ranker_versions where ranker = e->>'rk' and version = (e->>'v')::int;
      else
        select max(version) into v from public.ranker_versions where ranker = e->>'rk';
      end if;
      if v is null then continue; end if;
      if (e->>'k') <> 'rail' and (e->>'i') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
      why := case when jsonb_typeof(e->'why') = 'array'
        then array(select x from jsonb_array_elements_text(e->'why') x where x ~ '^[a-z][a-z0-9_]{1,31}$' limit 4) else '{}' end;
      insert into public.rec_exposures (user_id, request_id, surface, slot, position, item_kind, item_id, ranker, ranker_version, reasons, learning)
        values (me, (e->>'r')::uuid, e->>'s', e->>'sl', (e->>'p')::int, e->>'k', e->>'i', e->>'rk', v, why, learn)
        on conflict (user_id, request_id, item_kind, item_id) do nothing;
      get diagnostics n = row_count;
      ok := ok + n;
    exception when others then null;
    end;
  end loop;
  delete from public.rec_exposures where user_id = me and created_at < now() - interval '90 days';
  return ok;
end $$;
revoke all on function public.record_exposures(jsonb) from public, anon;
grant execute on function public.record_exposures(jsonb) to authenticated;

-- Admin: what was shown, per day, surface, source and version (counts only, no people).
create or replace function public.rec_exposure_summary(p_days int default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(row_to_json(t) order by t.day desc, t.shown desc) from (
    select (created_at at time zone 'utc')::date as day, surface, ranker, ranker_version, count(*) as shown, count(distinct user_id) as people
      from public.rec_exposures where created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90))
     group by 1, 2, 3, 4) t), '[]'::jsonb);
end $$;
revoke all on function public.rec_exposure_summary(int) from public, anon;
grant execute on function public.rec_exposure_summary(int) to authenticated;

-- People who stop visiting are trimmed too: a daily purge of anything older than 90 days.
create or replace function public.rec_exposures_purge() returns integer
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.rec_exposures where created_at < now() - interval '90 days';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.rec_exposures_purge() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-rec-exposures-purge', '23 2 * * *', 'select public.rec_exposures_purge()');
  end if;
exception when others then null;
end $$;
