-- VYBE Intelligence, Phase 1: the Neuron budget, per-member allowance with rollover, an append-only usage ledger,
-- the model and feature registry, and kill switches. No user-facing AI is switched on by this file on its own:
-- requests only flow once the vybe-intelligence Worker is deployed with the "ai" worker key.
--
-- Money: none. Neurons are Cloudflare's usage unit (10,000 free per account per day). Nothing here charges anyone,
-- and nothing here is a payment ledger; credit packs stay off until prices are approved.
--
-- How a request is accounted:
--   1. The Worker calls ai_reserve(key, feature, idem) AS THE MEMBER (their JWT + the worker key). It checks every
--      switch, the platform's daily cap and the member's allowance, and holds the feature's worst-case Neurons.
--   2. The Worker runs the model, then calls ai_settle(key, request, tokens_in, tokens_out, ok) with the token counts
--      the model reported. The hold is released and the real Neurons are charged (today's allowance first, then
--      saved credit). A failed call with no tokens costs nothing.
--   3. Holds older than 5 minutes are released automatically on the next reserve.
--
-- Conserving unused credit: what a member does not use from their daily allowance is saved, up to
-- rollover_max_days × free_daily (default 3 days' worth). Saved credit never lets VYBE as a whole exceed its cap.

-- ---------------------------------------------------------------- settings (one row)
create table if not exists public.ai_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  daily_cap integer not null default 7000 check (daily_cap between 0 and 1000000),
  reserve integer not null default 3000 check (reserve between 0 and 1000000),
  free_daily integer not null default 100 check (free_daily between 0 and 100000),
  rollover_max_days integer not null default 3 check (rollover_max_days between 0 and 30),
  per_minute integer not null default 6 check (per_minute between 1 and 120),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.ai_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------- models (Neurons per million tokens, from Cloudflare's price list)
create table if not exists public.ai_models (
  id text primary key,
  cf_name text not null,
  kind text not null check (kind in ('text', 'embedding')),
  neurons_in_per_m integer not null check (neurons_in_per_m >= 0),
  neurons_out_per_m integer not null default 0 check (neurons_out_per_m >= 0),
  zero_retention boolean not null default false,
  enabled boolean not null default true,
  note text
);
insert into public.ai_models (id, cf_name, kind, neurons_in_per_m, neurons_out_per_m, zero_retention, enabled, note) values
  ('glm-4.7-flash', '@cf/zai-org/glm-4.7-flash', 'text', 5500, 36400, true, true, 'Free plan; multilingual'),
  ('granite-4.0-h-micro', '@cf/ibm-granite/granite-4.0-h-micro', 'text', 1542, 10158, false, false, 'Cheapest text model; check retention before enabling'),
  ('gemma-4-26b-a4b-it', '@cf/google/gemma-4-26b-a4b-it', 'text', 9091, 27273, false, false, 'Check retention before enabling'),
  ('bge-m3', '@cf/baai/bge-m3', 'embedding', 1075, 0, false, false, 'Embeddings for Discover (Phase 4)')
on conflict (id) do nothing;

-- ---------------------------------------------------------------- features
create table if not exists public.ai_features (
  key text primary key,
  label text not null,
  model text not null references public.ai_models (id),
  max_in_tokens integer not null check (max_in_tokens between 1 and 100000),
  max_out_tokens integer not null check (max_out_tokens between 0 and 8000),
  pool text not null default 'member' check (pool in ('member', 'system')),
  enabled boolean not null default false
);
insert into public.ai_features (key, label, model, max_in_tokens, max_out_tokens, pool, enabled) values
  ('expression', 'Writing help', 'glm-4.7-flash', 700, 400, 'member', true)
on conflict (key) do nothing;

-- Worst-case Neurons a request to this feature can cost; this is what gets held.
create or replace function public.ai_ceiling(p_feature text) returns integer
language sql stable security definer set search_path = '' as $$
  select ceil((f.max_in_tokens::numeric * m.neurons_in_per_m + f.max_out_tokens::numeric * m.neurons_out_per_m) / 1000000)::integer
    from public.ai_features f join public.ai_models m on m.id = f.model where f.key = p_feature;
$$;

-- ---------------------------------------------------------------- per-member overrides (admin)
create table if not exists public.ai_member_limits (
  user_id uuid primary key references auth.users (id) on delete cascade,
  blocked boolean not null default false,
  free_daily integer check (free_daily between 0 and 100000),
  note text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- ---------------------------------------------------------------- platform budget per UTC day
create table if not exists public.ai_budget_days (
  day date primary key,
  used integer not null default 0,
  held integer not null default 0,
  requests integer not null default 0,
  refused integer not null default 0
);

-- ---------------------------------------------------------------- member wallet (today + saved)
create table if not exists public.ai_wallets (
  user_id uuid primary key references auth.users (id) on delete cascade,
  day date not null,
  daily_used integer not null default 0,
  saved integer not null default 0 check (saved >= 0),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- requests and the append-only ledger
create table if not exists public.ai_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  feature text not null references public.ai_features (key),
  model text not null references public.ai_models (id),
  idem_key text not null check (char_length(idem_key) between 8 and 80),
  status text not null default 'held' check (status in ('held', 'settled', 'released')),
  held integer not null,
  neurons integer,
  tokens_in integer,
  tokens_out integer,
  error text,
  day date not null default (now() at time zone 'utc')::date,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique (user_id, idem_key)
);
create index if not exists ai_requests_held_idx on public.ai_requests (created_at) where status = 'held';
create index if not exists ai_requests_user_idx on public.ai_requests (user_id, created_at desc);

create table if not exists public.ai_ledger (
  id bigint generated always as identity primary key,
  request_id uuid references public.ai_requests (id) on delete set null,
  user_id uuid,
  kind text not null check (kind in ('hold', 'charge', 'release', 'rollover', 'admin')),
  neurons integer not null,
  from_daily integer not null default 0,
  from_saved integer not null default 0,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists ai_ledger_user_idx on public.ai_ledger (user_id, created_at desc);

create or replace function public.trg_ai_ledger_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The AI ledger is append-only' using errcode = '42501';
end $$;
drop trigger if exists ai_ledger_append_only on public.ai_ledger;
create trigger ai_ledger_append_only before update or delete on public.ai_ledger
  for each row execute function public.trg_ai_ledger_append_only();

-- ---------------------------------------------------------------- RLS: members read their own; admins read all; nobody writes directly
alter table public.ai_settings enable row level security;
alter table public.ai_models enable row level security;
alter table public.ai_features enable row level security;
alter table public.ai_member_limits enable row level security;
alter table public.ai_budget_days enable row level security;
alter table public.ai_wallets enable row level security;
alter table public.ai_requests enable row level security;
alter table public.ai_ledger enable row level security;

revoke all on public.ai_settings, public.ai_models, public.ai_features, public.ai_member_limits, public.ai_budget_days,
  public.ai_wallets, public.ai_requests, public.ai_ledger from anon, authenticated;
grant select on public.ai_settings, public.ai_models, public.ai_features, public.ai_member_limits, public.ai_budget_days,
  public.ai_wallets, public.ai_requests, public.ai_ledger to authenticated;

drop policy if exists ai_settings_admin on public.ai_settings;
create policy ai_settings_admin on public.ai_settings for select to authenticated using (public.is_admin());
drop policy if exists ai_models_read on public.ai_models;
create policy ai_models_read on public.ai_models for select to authenticated using (true);
drop policy if exists ai_features_read on public.ai_features;
create policy ai_features_read on public.ai_features for select to authenticated using (true);
drop policy if exists ai_member_limits_read on public.ai_member_limits;
create policy ai_member_limits_read on public.ai_member_limits for select to authenticated using (public.is_admin());
drop policy if exists ai_budget_days_admin on public.ai_budget_days;
create policy ai_budget_days_admin on public.ai_budget_days for select to authenticated using (public.is_admin());
drop policy if exists ai_wallets_own on public.ai_wallets;
create policy ai_wallets_own on public.ai_wallets for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists ai_requests_own on public.ai_requests;
create policy ai_requests_own on public.ai_requests for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists ai_ledger_own on public.ai_ledger;
create policy ai_ledger_own on public.ai_ledger for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- ---------------------------------------------------------------- worker key
create schema if not exists vybe_private;
revoke all on schema vybe_private from public, anon, authenticated;
insert into vybe_private.workers (name, key) values ('ai', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
  on conflict (name) do nothing;

create or replace function public.ai_worker_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(char_length(p_key), 0) >= 32
     and coalesce((select w.key = p_key from vybe_private.workers w where w.name = 'ai'), false);
$$;

-- ---------------------------------------------------------------- internals
-- The member's daily allowance (override or platform default).
create or replace function public.ai_free_daily(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select l.free_daily from public.ai_member_limits l where l.user_id = p_user),
                  (select s.free_daily from public.ai_settings s));
$$;

-- Bring the member's wallet to today: unused allowance from the last active day, plus whole days with no use, is saved
-- (capped). Returns the locked wallet row.
create or replace function public.ai_wallet_today(p_user uuid) returns public.ai_wallets
language plpgsql security definer set search_path = '' as $$
declare
  w public.ai_wallets;
  today date := (now() at time zone 'utc')::date;
  daily integer := public.ai_free_daily(p_user);
  cap integer := daily * (select s.rollover_max_days from public.ai_settings s);
  v_add integer;
  v_before integer;
begin
  insert into public.ai_wallets (user_id, day) values (p_user, today) on conflict (user_id) do nothing;
  select * into w from public.ai_wallets where user_id = p_user for update;
  if w.day < today then
    v_add := greatest(0, daily - w.daily_used) + least(30, today - w.day - 1) * daily;
    v_before := w.saved;
    update public.ai_wallets set saved = least(cap, greatest(saved, 0) + v_add), daily_used = 0, day = today, updated_at = now()
      where user_id = p_user returning * into w;
    if w.saved <> v_before then
      insert into public.ai_ledger (user_id, kind, neurons, from_saved, detail)
        values (p_user, 'rollover', w.saved - v_before, w.saved - v_before, jsonb_build_object('from_day', today - 1, 'cap', cap));
    end if;
  end if;
  return w;
end $$;

-- Release holds older than five minutes (a Worker that died mid-request).
create or replace function public.ai_release_stale() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select id, user_id, held, day from public.ai_requests
            where status = 'held' and created_at < now() - interval '5 minutes' order by created_at limit 50 for update skip locked loop
    update public.ai_requests set status = 'released', error = coalesce(error, 'timed out'), settled_at = now() where id = r.id;
    update public.ai_budget_days set held = greatest(0, held - r.held) where day = r.day;
    insert into public.ai_ledger (request_id, user_id, kind, neurons, detail) values (r.id, r.user_id, 'release', -r.held, '{"reason":"stale"}');
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- the Worker's two calls (run as the member)
create or replace function public.ai_reserve(p_key text, p_feature text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s public.ai_settings;
  f public.ai_features;
  m public.ai_models;
  w public.ai_wallets;
  b public.ai_budget_days;
  today date := (now() at time zone 'utc')::date;
  v_hold integer;
  limit_total integer;
  held_mine integer;
  daily integer;
  existing public.ai_requests;
  rid uuid;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if coalesce(char_length(p_idem), 0) not between 8 and 80 then raise exception 'A request id is needed' using errcode = '22023'; end if;

  select * into existing from public.ai_requests where user_id = me and idem_key = p_idem;
  if found then
    return jsonb_build_object('ok', existing.status = 'held', 'request_id', existing.id, 'reason', case when existing.status = 'held' then null else 'duplicate' end);
  end if;

  perform public.ai_release_stale();

  select * into s from public.ai_settings;
  select * into f from public.ai_features where key = p_feature;
  if not found then raise exception 'Unknown feature' using errcode = '22023'; end if;
  select * into m from public.ai_models where id = f.model;
  if not s.enabled or not f.enabled or not m.enabled then
    return jsonb_build_object('ok', false, 'reason', 'off');
  end if;
  if exists (select 1 from public.ai_member_limits l where l.user_id = me and l.blocked) then
    return jsonb_build_object('ok', false, 'reason', 'blocked');
  end if;
  if (select count(*) from public.ai_requests r where r.user_id = me and r.created_at > now() - interval '1 minute') >= s.per_minute then
    return jsonb_build_object('ok', false, 'reason', 'slow_down');
  end if;

  v_hold := public.ai_ceiling(p_feature);
  limit_total := s.daily_cap + case when f.pool = 'system' then s.reserve else 0 end;

  insert into public.ai_budget_days (day) values (today) on conflict (day) do nothing;
  select * into b from public.ai_budget_days where day = today for update;
  if b.used + b.held + v_hold > limit_total then
    update public.ai_budget_days set refused = refused + 1 where day = today;
    return jsonb_build_object('ok', false, 'reason', 'resting');
  end if;

  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  select coalesce(sum(r.held), 0) into held_mine from public.ai_requests r where r.user_id = me and r.status = 'held';
  if f.pool = 'member' and greatest(0, daily - w.daily_used) + w.saved - held_mine < v_hold then
    return jsonb_build_object('ok', false, 'reason', 'allowance',
      'available', greatest(0, greatest(0, daily - w.daily_used) + w.saved - held_mine));
  end if;

  insert into public.ai_requests (user_id, feature, model, idem_key, held, day)
    values (me, f.key, m.id, p_idem, v_hold, today) returning id into rid;
  update public.ai_budget_days set held = held + v_hold, requests = requests + 1 where day = today;
  insert into public.ai_ledger (request_id, user_id, kind, neurons, detail)
    values (rid, me, 'hold', v_hold, jsonb_build_object('feature', f.key, 'model', m.id));

  return jsonb_build_object('ok', true, 'request_id', rid, 'model', m.cf_name, 'max_in_tokens', f.max_in_tokens,
    'max_out_tokens', f.max_out_tokens, 'held', v_hold);
end $$;

create or replace function public.ai_settle(p_key text, p_request uuid, p_tokens_in integer, p_tokens_out integer,
  p_ok boolean, p_error text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  r public.ai_requests;
  m public.ai_models;
  w public.ai_wallets;
  cost integer;
  daily integer;
  d integer;
  sv integer;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into r from public.ai_requests where id = p_request and user_id = me for update;
  if not found then raise exception 'Unknown request' using errcode = 'P0002'; end if;
  if r.status <> 'held' then return jsonb_build_object('ok', true, 'neurons', coalesce(r.neurons, 0), 'already', true); end if;

  select * into m from public.ai_models where id = r.model;
  cost := ceil((greatest(coalesce(p_tokens_in, 0), 0)::numeric * m.neurons_in_per_m
              + greatest(coalesce(p_tokens_out, 0), 0)::numeric * m.neurons_out_per_m) / 1000000)::integer;

  update public.ai_budget_days set held = greatest(0, held - r.held), used = used + cost where day = r.day;

  if cost = 0 then
    update public.ai_requests set status = 'released', neurons = 0, tokens_in = p_tokens_in, tokens_out = p_tokens_out,
      error = left(p_error, 300), settled_at = now() where id = r.id;
    insert into public.ai_ledger (request_id, user_id, kind, neurons, detail)
      values (r.id, me, 'release', -r.held, jsonb_build_object('ok', p_ok));
    return jsonb_build_object('ok', true, 'neurons', 0);
  end if;

  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  d := least(cost, greatest(0, daily - w.daily_used));
  sv := least(cost - d, w.saved);
  update public.ai_wallets set daily_used = daily_used + d + (cost - d - sv), saved = saved - sv, updated_at = now() where user_id = me;
  update public.ai_requests set status = 'settled', neurons = cost, tokens_in = p_tokens_in, tokens_out = p_tokens_out,
    error = case when p_ok then null else left(p_error, 300) end, settled_at = now() where id = r.id;
  insert into public.ai_ledger (request_id, user_id, kind, neurons, from_daily, from_saved, detail)
    values (r.id, me, 'charge', cost, cost - sv, sv, jsonb_build_object('held', r.held, 'tokens_in', p_tokens_in, 'tokens_out', p_tokens_out, 'ok', p_ok));
  return jsonb_build_object('ok', true, 'neurons', cost);
end $$;

-- ---------------------------------------------------------------- what members see
create or replace function public.ai_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s public.ai_settings;
  w public.ai_wallets;
  b public.ai_budget_days;
  daily integer;
  held_mine integer;
  today date := (now() at time zone 'utc')::date;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into s from public.ai_settings;
  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  select coalesce(sum(r.held), 0) into held_mine from public.ai_requests r where r.user_id = me and r.status = 'held';
  select * into b from public.ai_budget_days where day = today;
  return jsonb_build_object(
    'enabled', s.enabled and not exists (select 1 from public.ai_member_limits l where l.user_id = me and l.blocked),
    'features', coalesce((select jsonb_object_agg(f.key, jsonb_build_object('enabled', f.enabled and m.enabled, 'cost', public.ai_ceiling(f.key)))
                            from public.ai_features f join public.ai_models m on m.id = f.model where f.pool = 'member'), '{}'),
    'daily', daily,
    'used_today', w.daily_used,
    'saved', w.saved,
    'saved_cap', daily * s.rollover_max_days,
    'available', greatest(0, greatest(0, daily - w.daily_used) + w.saved - held_mine),
    'resting', coalesce(b.used + b.held, 0) >= s.daily_cap,
    'resets_at', (today + 1)::timestamp at time zone 'utc');
end $$;

-- ---------------------------------------------------------------- admin
create or replace function public.ai_admin_overview() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'utc')::date;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'settings', (select to_jsonb(s) - 'id' from public.ai_settings s),
    'today', coalesce((select to_jsonb(b) from public.ai_budget_days b where b.day = today), jsonb_build_object('day', today, 'used', 0, 'held', 0, 'requests', 0, 'refused', 0)),
    'days', coalesce((select jsonb_agg(to_jsonb(b) order by b.day desc) from (select * from public.ai_budget_days where day > today - 14) b), '[]'),
    'features', coalesce((select jsonb_agg(jsonb_build_object('key', f.key, 'label', f.label, 'model', f.model, 'enabled', f.enabled, 'pool', f.pool,
        'ceiling', public.ai_ceiling(f.key),
        'today_requests', (select count(*) from public.ai_requests r where r.feature = f.key and r.day = today),
        'today_neurons', (select coalesce(sum(r.neurons), 0) from public.ai_requests r where r.feature = f.key and r.day = today),
        'avg_neurons', (select round(avg(r.neurons), 1) from public.ai_requests r where r.feature = f.key and r.status = 'settled' and r.created_at > now() - interval '7 days'))
        order by f.key) from public.ai_features f), '[]'),
    'models', coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from public.ai_models m), '[]'),
    'members_today', (select count(distinct r.user_id) from public.ai_requests r where r.day = today),
    'blocked', (select count(*) from public.ai_member_limits l where l.blocked),
    'failures', coalesce((select jsonb_agg(jsonb_build_object('feature', r.feature, 'error', r.error, 'at', r.settled_at) order by r.settled_at desc)
        from (select * from public.ai_requests where error is not null order by settled_at desc nulls last limit 10) r), '[]'));
end $$;

create or replace function public.ai_admin_set(p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  update public.ai_settings set
    enabled = coalesce((p_patch ->> 'enabled')::boolean, enabled),
    daily_cap = coalesce((p_patch ->> 'daily_cap')::integer, daily_cap),
    reserve = coalesce((p_patch ->> 'reserve')::integer, reserve),
    free_daily = coalesce((p_patch ->> 'free_daily')::integer, free_daily),
    rollover_max_days = coalesce((p_patch ->> 'rollover_max_days')::integer, rollover_max_days),
    per_minute = coalesce((p_patch ->> 'per_minute')::integer, per_minute),
    updated_at = now(), updated_by = auth.uid();
  if (select s.daily_cap + s.reserve from public.ai_settings s) > 10000 then
    raise exception 'Cap plus reserve can''t exceed the 10,000 free Neurons a day (no paid use is approved)' using errcode = '22023';
  end if;
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'ai.settings', 'ai', p_patch);
end $$;

create or replace function public.ai_admin_switch(p_kind text, p_id text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  if p_kind = 'feature' then
    update public.ai_features set enabled = p_enabled where key = p_id;
  elsif p_kind = 'model' then
    update public.ai_models set enabled = p_enabled where id = p_id;
  else raise exception 'Unknown switch' using errcode = '22023'; end if;
  if not found then raise exception 'Not found' using errcode = 'P0002'; end if;
  insert into public.audit_log (actor, action, entity_type, detail)
    values (auth.uid(), 'ai.switch', 'ai', jsonb_build_object('kind', p_kind, 'id', p_id, 'enabled', p_enabled));
end $$;

create or replace function public.ai_admin_member(p_user uuid, p_blocked boolean, p_free_daily integer default null, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  insert into public.ai_member_limits (user_id, blocked, free_daily, note, updated_by)
    values (p_user, p_blocked, p_free_daily, left(p_note, 300), auth.uid())
    on conflict (user_id) do update set blocked = excluded.blocked, free_daily = excluded.free_daily, note = excluded.note,
      updated_at = now(), updated_by = auth.uid();
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
    values (auth.uid(), 'ai.member', 'profile', p_user, jsonb_build_object('blocked', p_blocked, 'free_daily', p_free_daily));
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on function public.ai_ceiling(text), public.ai_worker_ok(text), public.ai_free_daily(uuid),
  public.ai_wallet_today(uuid), public.ai_release_stale(), public.trg_ai_ledger_append_only() from public, anon, authenticated;
revoke execute on function public.ai_reserve(text, text, text), public.ai_settle(text, uuid, integer, integer, boolean, text),
  public.ai_status(), public.ai_admin_overview(), public.ai_admin_set(jsonb), public.ai_admin_switch(text, text, boolean),
  public.ai_admin_member(uuid, boolean, integer, text) from public, anon;
-- The reserve/settle pair is callable by signed-in members, but only with the Worker's key, which no app ships.
grant execute on function public.ai_reserve(text, text, text), public.ai_settle(text, uuid, integer, integer, boolean, text),
  public.ai_status(), public.ai_admin_overview(), public.ai_admin_set(jsonb), public.ai_admin_switch(text, text, boolean),
  public.ai_admin_member(uuid, boolean, integer, text) to authenticated;
