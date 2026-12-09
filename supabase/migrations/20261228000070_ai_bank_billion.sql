-- Migration 70: the VYBE credit bank holds up to one billion credits.
--
-- The bank stays capped (never unlimited) but the cap can now go as high as 1,000,000,000 credits
-- (= 1,000,000,000 x neurons_per_credit Neurons), which no longer fits a 32-bit integer. So the bank's
-- amounts become bigint, and the default cap is raised to the full billion credits. Nothing is deleted
-- and no existing ledger row changes value. Spending rules are unchanged: work paid from the bank still
-- has to fit inside each day's free 10,000 Neurons.

alter table public.ai_settings drop constraint if exists ai_settings_bank_max_check;
alter table public.ai_settings alter column bank_max type bigint;
alter table public.ai_settings drop constraint if exists ai_settings_bank_max_billion;
alter table public.ai_settings add constraint ai_settings_bank_max_billion
  check (bank_max between 0 and 1000000000::bigint * neurons_per_credit);
alter table public.ai_settings alter column bank_max set default 10000000000;
-- Raise a cap still at the old 100,000 default to the billion credits; an admin's own other choice is kept.
update public.ai_settings set bank_max = 1000000000::bigint * neurons_per_credit where bank_max = 100000;

alter table public.ai_bank_ledger alter column neurons type bigint;

drop function if exists public.ai_bank_balance();
create function public.ai_bank_balance() returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(neurons), 0)::bigint from public.ai_bank_ledger
$$;
drop function if exists public.ai_bank_held();
create function public.ai_bank_held() returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(held), 0)::bigint from public.ai_requests where status = 'held' and funded in ('plan', 'bank')
$$;
revoke execute on function public.ai_bank_balance(), public.ai_bank_held() from public, anon, authenticated;

create or replace function public.ai_bank_close() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  st public.ai_bank_state;
  s public.ai_settings;
  today date := (now() at time zone 'utc')::date;
  d date;
  unused bigint;
  room bigint;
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
  bank_left bigint;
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
    bank_max = coalesce((p_patch ->> 'bank_max')::bigint, bank_max),
    neurons_per_credit = coalesce((p_patch ->> 'neurons_per_credit')::integer, neurons_per_credit),
    updated_at = now(), updated_by = auth.uid();
  if (select s.daily_cap + s.reserve from public.ai_settings s) > 10000 then
    raise exception 'Cap plus reserve can''t exceed the 10,000 free Neurons a day (no paid use is approved)' using errcode = '22023';
  end if;
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'ai.settings', 'ai', p_patch);
end $$;

-- Admins set the cap in credits too (bank_max_credits), up to one billion.
create or replace function public.ai_admin_bank_cap(p_credits bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare npc integer;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  if p_credits is null or p_credits < 0 or p_credits > 1000000000 then raise exception 'The bank holds between 0 and 1,000,000,000 credits' using errcode = '22023'; end if;
  select neurons_per_credit into npc from public.ai_settings;
  update public.ai_settings set bank_max = p_credits * npc, updated_at = now(), updated_by = auth.uid();
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'ai.bank_cap', 'ai', jsonb_build_object('credits', p_credits));
  return jsonb_build_object('credits', p_credits, 'neurons', p_credits * npc);
end $$;
revoke execute on function public.ai_admin_bank_cap(bigint) from public, anon;
grant execute on function public.ai_admin_bank_cap(bigint) to authenticated;
