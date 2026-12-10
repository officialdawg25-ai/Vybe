-- Migration 68: the VYBE credit bank.
--
-- Each UTC day the account has 10,000 free Neurons (members' cap + reserve). Whatever nobody used that day is deposited
-- into VYBE's bank, up to bank_max. The bank then funds:
--   * VYBE's own features (features in the "system" pool, e.g. Discover and Recaps work, as they are built), and
--   * members' Studio plan AI credits (plans.limits.ai_credits per 30 days, sold through the existing Studio plans and
--     checkout; 1 credit = neurons_per_credit Neurons). A member's free daily help is used first; plan credits after.
--
-- IMPORTANT, and shown on the admin page: Cloudflare does not carry unused Neurons over. The bank is VYBE's own
-- accounting of capacity it did not use; it does not add capacity. Anything paid from the bank still has to fit inside
-- that day's free 10,000 (members' cap + reserve), so banked credit can never cause paid Cloudflare usage.
-- Nothing here charges anyone: Studio plans stay as they are (paid ones off until switched on in Admin → Recaps).

alter table public.ai_settings add column if not exists bank_max integer not null default 100000 check (bank_max between 0 and 10000000);
alter table public.ai_settings add column if not exists neurons_per_credit integer not null default 10 check (neurons_per_credit between 1 and 10000);

create table if not exists public.ai_bank_state (
  id boolean primary key default true check (id),
  closed_through date not null
);
-- Nothing is banked for days before the bank existed.
insert into public.ai_bank_state (id, closed_through) values (true, (now() at time zone 'utc')::date - 1) on conflict (id) do nothing;

create table if not exists public.ai_bank_ledger (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('deposit', 'withdraw', 'adjust')),
  neurons integer not null,
  day date not null,
  feature text,
  user_id uuid,
  request_id uuid,
  note text check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
create unique index if not exists ai_bank_deposit_day on public.ai_bank_ledger (day) where kind = 'deposit';
create index if not exists ai_bank_ledger_day_idx on public.ai_bank_ledger (day desc);
drop trigger if exists ai_bank_append_only on public.ai_bank_ledger;
create trigger ai_bank_append_only before update or delete on public.ai_bank_ledger
  for each row execute function public.trg_ai_ledger_append_only();

alter table public.ai_requests add column if not exists funded text not null default 'allowance' check (funded in ('allowance', 'plan', 'bank'));
alter table public.ai_ledger add column if not exists from_bank integer not null default 0;
create index if not exists ai_requests_plan_idx on public.ai_requests (user_id, created_at) where funded = 'plan';

alter table public.ai_bank_state enable row level security;
alter table public.ai_bank_ledger enable row level security;
revoke all on public.ai_bank_state, public.ai_bank_ledger from anon, authenticated;
grant select on public.ai_bank_ledger to authenticated;
drop policy if exists ai_bank_ledger_admin on public.ai_bank_ledger;
create policy ai_bank_ledger_admin on public.ai_bank_ledger for select to authenticated using (public.is_admin());

create or replace function public.ai_bank_balance() returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(neurons), 0)::integer from public.ai_bank_ledger
$$;

-- Neurons currently held by bank-funded requests in progress.
create or replace function public.ai_bank_held() returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(held), 0)::integer from public.ai_requests where status = 'held' and funded in ('plan', 'bank')
$$;

-- Deposits each finished day's unused Neurons (at most 60 days at a time). Safe to call often.
create or replace function public.ai_bank_close() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  st public.ai_bank_state;
  s public.ai_settings;
  today date := (now() at time zone 'utc')::date;
  d date;
  unused integer;
  room integer;
  n integer := 0;
begin
  select * into st from public.ai_bank_state for update skip locked;
  if not found or st.closed_through >= today - 1 then return 0; end if;
  select * into s from public.ai_settings;
  d := greatest(st.closed_through + 1, today - 60);
  while d <= today - 1 loop
    unused := greatest(0, s.daily_cap + s.reserve - coalesce((select b.used from public.ai_budget_days b where b.day = d), 0));
    room := greatest(0, s.bank_max - public.ai_bank_balance());
    if least(unused, room) > 0 then
      insert into public.ai_bank_ledger (kind, neurons, day, note) values ('deposit', least(unused, room), d,
        case when unused > room then 'bank full' end) on conflict do nothing;
      n := n + 1;
    end if;
    d := d + 1;
  end loop;
  update public.ai_bank_state set closed_through = today - 1;
  return n;
end $$;

-- Plan credits a member has left in the last 30 days, in Neurons.
create or replace function public.ai_plan_left(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select greatest(0,
    public.studio_limit(p_user, 'ai_credits') * (select s.neurons_per_credit from public.ai_settings s)
    - coalesce((select sum(coalesce(r.neurons, r.held)) from public.ai_requests r
                 where r.user_id = p_user and r.funded = 'plan' and r.status in ('held', 'settled')
                   and r.created_at > now() - interval '30 days'), 0))::integer
$$;

-- ---------------------------------------------------------------- reserve, now with plan and bank funding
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
  free_left integer;
  bank_left integer;
  v_funded text;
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
  perform public.ai_bank_close();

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
  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  select coalesce(sum(r.held), 0) into held_mine from public.ai_requests r where r.user_id = me and r.status = 'held' and r.funded = 'allowance';
  free_left := greatest(0, greatest(0, daily - w.daily_used) + w.saved - held_mine);
  bank_left := public.ai_bank_balance() - public.ai_bank_held();

  if f.pool = 'system' then
    if bank_left < v_hold then return jsonb_build_object('ok', false, 'reason', 'bank_empty'); end if;
    v_funded := 'bank';
  elsif free_left >= v_hold then
    v_funded := 'allowance';
  elsif public.ai_plan_left(me) >= v_hold and bank_left >= v_hold then
    v_funded := 'plan';
  else
    return jsonb_build_object('ok', false, 'reason', 'allowance', 'available', free_left);
  end if;

  -- Free help stops at the members' cap; bank-funded work may also use the reserve. Never more than the free 10,000.
  limit_total := s.daily_cap + case when v_funded = 'allowance' then 0 else s.reserve end;
  insert into public.ai_budget_days (day) values (today) on conflict (day) do nothing;
  select * into b from public.ai_budget_days where day = today for update;
  if b.used + b.held + v_hold > limit_total then
    update public.ai_budget_days set refused = refused + 1 where day = today;
    return jsonb_build_object('ok', false, 'reason', 'resting');
  end if;

  insert into public.ai_requests (user_id, feature, model, idem_key, held, day, funded)
    values (me, f.key, m.id, p_idem, v_hold, today, v_funded) returning id into rid;
  update public.ai_budget_days set held = held + v_hold, requests = requests + 1 where day = today;
  insert into public.ai_ledger (request_id, user_id, kind, neurons, detail)
    values (rid, me, 'hold', v_hold, jsonb_build_object('feature', f.key, 'model', m.id, 'funded', v_funded));

  return jsonb_build_object('ok', true, 'request_id', rid, 'model', m.cf_name, 'max_in_tokens', f.max_in_tokens,
    'max_out_tokens', f.max_out_tokens, 'held', v_hold, 'funded', v_funded);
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

  update public.ai_requests set status = 'settled', neurons = cost, tokens_in = p_tokens_in, tokens_out = p_tokens_out,
    error = case when p_ok then null else left(p_error, 300) end, settled_at = now() where id = r.id;

  if r.funded in ('plan', 'bank') then
    insert into public.ai_bank_ledger (kind, neurons, day, feature, user_id, request_id)
      values ('withdraw', -cost, r.day, r.feature, case when r.funded = 'plan' then me end, r.id);
    insert into public.ai_ledger (request_id, user_id, kind, neurons, from_bank, detail)
      values (r.id, me, 'charge', cost, cost, jsonb_build_object('held', r.held, 'tokens_in', p_tokens_in, 'tokens_out', p_tokens_out, 'ok', p_ok, 'funded', r.funded));
    return jsonb_build_object('ok', true, 'neurons', cost);
  end if;

  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  d := least(cost, greatest(0, daily - w.daily_used));
  sv := least(cost - d, w.saved);
  update public.ai_wallets set daily_used = daily_used + d + (cost - d - sv), saved = saved - sv, updated_at = now() where user_id = me;
  insert into public.ai_ledger (request_id, user_id, kind, neurons, from_daily, from_saved, detail)
    values (r.id, me, 'charge', cost, cost - sv, sv, jsonb_build_object('held', r.held, 'tokens_in', p_tokens_in, 'tokens_out', p_tokens_out, 'ok', p_ok));
  return jsonb_build_object('ok', true, 'neurons', cost);
end $$;

-- Stale holds: unchanged behaviour (bank-funded holds simply stop counting as held once released).

-- ---------------------------------------------------------------- what members see (adds plan credits)
create or replace function public.ai_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s public.ai_settings;
  w public.ai_wallets;
  b public.ai_budget_days;
  daily integer;
  held_mine integer;
  plan_left integer;
  today date := (now() at time zone 'utc')::date;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  perform public.ai_bank_close();
  select * into s from public.ai_settings;
  w := public.ai_wallet_today(me);
  daily := public.ai_free_daily(me);
  select coalesce(sum(r.held), 0) into held_mine from public.ai_requests r where r.user_id = me and r.status = 'held' and r.funded = 'allowance';
  plan_left := public.ai_plan_left(me);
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
    'plan_credits', jsonb_build_object('per_30_days', public.studio_limit(me, 'ai_credits'),
                                       'left', plan_left / s.neurons_per_credit, 'neurons_left', plan_left,
                                       'neurons_per_credit', s.neurons_per_credit),
    'resting', coalesce(b.used + b.held, 0) >= s.daily_cap,
    'resets_at', (today + 1)::timestamp at time zone 'utc');
end $$;

-- ---------------------------------------------------------------- admin
create or replace function public.ai_admin_bank() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  perform public.ai_bank_close();
  return jsonb_build_object(
    'balance', public.ai_bank_balance(),
    'held', public.ai_bank_held(),
    'max', (select bank_max from public.ai_settings),
    'neurons_per_credit', (select neurons_per_credit from public.ai_settings),
    'closed_through', (select closed_through from public.ai_bank_state),
    'days', coalesce((select jsonb_agg(x order by x.day desc) from (
        select l.day, (coalesce(sum(l.neurons) filter (where l.kind = 'deposit'), 0))::integer as deposited,
               (-coalesce(sum(l.neurons) filter (where l.kind = 'withdraw'), 0))::integer as spent,
               (-coalesce(sum(l.neurons) filter (where l.kind = 'withdraw' and l.user_id is not null), 0))::integer as spent_plans
          from public.ai_bank_ledger l where l.day > (now() at time zone 'utc')::date - 15 group by l.day) x), '[]'),
    'by_feature', coalesce((select jsonb_object_agg(coalesce(feature, '?'), n) from (
        select feature, (-sum(neurons))::integer n from public.ai_bank_ledger where kind = 'withdraw'
           and created_at > now() - interval '30 days' group by feature) y), '{}'));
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
    bank_max = coalesce((p_patch ->> 'bank_max')::integer, bank_max),
    neurons_per_credit = coalesce((p_patch ->> 'neurons_per_credit')::integer, neurons_per_credit),
    updated_at = now(), updated_by = auth.uid();
  if (select s.daily_cap + s.reserve from public.ai_settings s) > 10000 then
    raise exception 'Cap plus reserve can''t exceed the 10,000 free Neurons a day (no paid use is approved)' using errcode = '22023';
  end if;
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'ai.settings', 'ai', p_patch);
end $$;

-- A daily close as well (the bank also closes lazily on the next AI request).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-ai-bank', '7 0 * * *', 'select public.ai_bank_close()');
  end if;
exception when others then null;
end $$;

revoke execute on function public.ai_bank_balance(), public.ai_bank_held(), public.ai_bank_close(), public.ai_plan_left(uuid)
  from public, anon, authenticated;
revoke execute on function public.ai_admin_bank() from public, anon;
grant execute on function public.ai_admin_bank() to authenticated;
