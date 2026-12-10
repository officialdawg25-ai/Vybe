-- Checkout for plans (update 96): the last things VYBE prices that had no way to pay.
--
-- Everything sold in VYBE already pays through one path (pay-start, then the PayFast ITN or Ozow notification, then a
-- fulfil_* function): tickets, VYBE Verified, post boosts, bookings and stage passes. This adds plans to that same
-- path, with no second payment system:
-- * Studio plans (plans.audience 'studio') → a studio_entitlements row (source 'order').
-- * Creator plans (plans.audience 'creator') → a subscriptions row (what creator_plan() reads).
-- * Community membership plans (community_plans) → a community_plan_members row (source 'payment'), and the plan's
--   Spaces through cx_plan_sync, exactly as a gift does. The owner's share is posted to the books and their payout
--   balance; VYBE keeps the community_plan commission (configured by an admin, at most 10%).
--
-- Nothing goes on sale here. A plan can be bought only when:
-- * Studio or creator: an admin has made it active with a price (as before: paid tiers are inactive until approved);
-- * community: VYBE approved it, an admin put it on sale (community_plan_set_on_sale, new, admin only), and a
--   community_plan commission rate exists. No rate is inserted here.
-- One payment buys one period (30, 90 or 365 days). Nothing renews by itself; buying again adds time on top.
-- The browser sends a plan id and a provider only; the server prices the order.
--
-- Additive. Rollback: drop the functions below and table plan_orders; drop column ledger_entries.plan_order_id;
-- restore commission_rates_product_check (47).

-- ---------------------------------------------------------------- commission product for community plans
alter table public.commission_rates drop constraint if exists commission_rates_product_check;
alter table public.commission_rates add constraint commission_rates_product_check
  check (product in ('music_sale', 'booking', 'stage_ticket', 'tip', 'community_plan'));

-- ---------------------------------------------------------------- orders
create table if not exists public.plan_orders (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.profiles(id) on delete restrict,
  plan_kind text not null check (plan_kind in ('studio', 'creator', 'community')),
  plan_id text references public.plans(id) on delete restrict,
  community_plan_id uuid references public.community_plans(id) on delete restrict,
  period_days integer not null check (period_days in (30, 90, 365)),
  total_cents bigint not null check (total_cents between 100 and 10000000),
  commission_bps integer not null default 0 check (commission_bps between 0 and 1000),
  commission_cents integer not null default 0, commission_vat_cents integer not null default 0,
  payee uuid references public.profiles(id) on delete restrict,
  payee_net_cents integer not null default 0,
  provider text not null check (provider in ('payfast', 'ozow')),
  provider_ref text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  ip_hash text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (buyer, idempotency_key),
  check ((plan_kind = 'community') = (community_plan_id is not null and plan_id is null and payee is not null))
);
create unique index if not exists plan_orders_ref_key on public.plan_orders (provider, provider_ref) where provider_ref is not null;
create index if not exists plan_orders_buyer_idx on public.plan_orders (buyer, created_at desc);
create index if not exists plan_orders_ip_idx on public.plan_orders (ip_hash, created_at) where ip_hash is not null;
alter table public.plan_orders enable row level security;
drop policy if exists plan_orders_read on public.plan_orders;
create policy plan_orders_read on public.plan_orders for select to authenticated using (buyer = (select auth.uid()) or public.is_admin());
revoke all on public.plan_orders from anon, authenticated;
grant select (id, buyer, plan_kind, plan_id, community_plan_id, period_days, total_cents, provider, status, expires_at, created_at, paid_at)
  on public.plan_orders to authenticated;

alter table public.ledger_entries add column if not exists plan_order_id uuid references public.plan_orders(id) on delete restrict;

-- The person who is paid for a community's plans: its owner.
create or replace function public.community_payee(p_community uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce((select m.user_id from public.community_members m where m.community_id = p_community and m.role = 'owner' and m.status = 'active'
                    order by m.created_at limit 1),
                  (select c.created_by from public.communities c where c.id = p_community)) $$;
revoke execute on function public.community_payee(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- what can be bought (for the checkout screen)
create or replace function public.plan_offer(p_kind text, p_plan text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); p public.plans; cp public.community_plans; c public.communities; bps integer; why text;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_kind in ('studio', 'creator') then
    select * into p from public.plans where id = p_plan and audience = p_kind;
    if not found then raise exception 'Plan not found' using errcode = '22023'; end if;
    why := case when not p.active or coalesce(p.price_cents, 0) <= 0 then 'This plan isn’t on sale yet.' end;
    return jsonb_build_object('kind', p_kind, 'id', p.id, 'name', p.name, 'description', p.description, 'price_cents', p.price_cents,
      'currency', p.currency, 'period_days', case when p.billing_interval = 'year' then 365 else 30 end, 'on_sale', why is null, 'reason', why);
  elsif p_kind = 'community' then
    select * into cp from public.community_plans where id = public.try_uuid(p_plan);
    if not found then raise exception 'Plan not found' using errcode = '22023'; end if;
    select * into c from public.communities where id = cp.community_id;
    bps := public.commission_for(public.community_payee(c.id), 'community_plan');
    why := case
      when cp.status <> 'approved' or not cp.on_sale or cp.price_cents <= 0 then 'This plan isn’t on sale yet.'
      when bps is null then 'This plan isn’t on sale yet.'
      when not exists (select 1 from public.community_members m where m.community_id = c.id and m.user_id = me and m.status = 'active') then 'Join the community first.'
      when public.is_blocked(me, public.community_payee(c.id)) then 'This plan isn’t available to you.'
    end;
    return jsonb_build_object('kind', 'community', 'id', cp.id, 'name', cp.name, 'description', cp.description, 'price_cents', cp.price_cents,
      'currency', cp.currency, 'period_days', cp.period_days, 'benefits', cp.benefits, 'community', jsonb_build_object('id', c.id, 'name', c.name),
      'on_sale', why is null, 'reason', why);
  end if;
  raise exception 'Unknown kind of plan' using errcode = '22023';
end $$;
revoke execute on function public.plan_offer(text, text) from public, anon;
grant execute on function public.plan_offer(text, text) to authenticated;

-- try_uuid: a text that may not be a uuid (a plan id from a link), without raising.
create or replace function public.try_uuid(p text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin return p::uuid; exception when others then return null; end $$;

-- ---------------------------------------------------------------- buying
create or replace function public.create_plan_order(p_kind text, p_plan text, p_provider text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); offer jsonb; o public.plan_orders; cfg public.platform_config; recent integer;
        bps integer := 0; comm integer := 0; vat integer := 0; payee uuid; price bigint; days integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_provider not in ('payfast', 'ozow') then raise exception 'Choose PayFast or Ozow' using errcode = '22023'; end if;
  select * into o from public.plan_orders where buyer = me and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at); end if;
  offer := public.plan_offer(p_kind, p_plan);
  if not (offer->>'on_sale')::boolean then raise exception '%', offer->>'reason' using errcode = '22023'; end if;
  select count(*) into recent from public.plan_orders where buyer = me and created_at > now() - interval '1 hour';
  if recent >= 8 then raise exception 'Too many attempts. Please wait a while.' using errcode = '22023'; end if;
  price := (offer->>'price_cents')::bigint; days := (offer->>'period_days')::integer;
  if p_kind = 'community' then
    payee := public.community_payee((offer->'community'->>'id')::uuid);
    if payee = me then raise exception 'This is your own community' using errcode = '22023'; end if;
    bps := public.commission_for(payee, 'community_plan');
    select * into cfg from public.platform_config where id;
    comm := round(price::numeric * bps / 10000)::integer;
    if cfg.vat_registered then vat := round(comm::numeric * cfg.vat_rate_bps / (10000 + cfg.vat_rate_bps))::integer; end if;
  end if;
  update public.plan_orders set status = 'cancelled' where buyer = me and status = 'pending'
    and plan_kind = p_kind and coalesce(plan_id, community_plan_id::text) = (offer->>'id');
  insert into public.plan_orders (buyer, plan_kind, plan_id, community_plan_id, period_days, total_cents, commission_bps, commission_cents,
                                  commission_vat_cents, payee, payee_net_cents, provider, idempotency_key, expires_at)
  values (me, p_kind, case when p_kind <> 'community' then offer->>'id' end, case when p_kind = 'community' then (offer->>'id')::uuid end,
          days, price, bps, comm, vat, payee, case when payee is not null then price - comm else 0 end, p_provider, p_idem, now() + interval '30 minutes')
  returning * into o;
  return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at);
end $$;
revoke execute on function public.create_plan_order(text, text, text, text) from public, anon;
grant execute on function public.create_plan_order(text, text, text, text) to authenticated;

-- Service role only (payment notifications, after the provider's notification is verified).
create or replace function public.fulfill_plan_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.plan_orders; cp public.community_plans; ok boolean := true; starts timestamptz;
begin
  select * into o from public.plan_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'paid' then return; end if;
  if o.provider <> p_provider then raise exception 'Provider mismatch'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'Amount mismatch'; end if;
  update public.plan_orders set status = 'paid', provider_ref = p_ref, paid_at = now() where id = o.id;

  if o.plan_kind = 'studio' then
    -- Time is added on top of what is left of the same plan.
    select greatest(now(), coalesce(max(e.ends_at), now())) into starts from public.studio_entitlements e
      where e.user_id = o.buyer and e.plan_id = o.plan_id and e.revoked_at is null;
    insert into public.studio_entitlements (user_id, plan_id, starts_at, ends_at, source, source_ref, note)
    values (o.buyer, o.plan_id, starts, starts + make_interval(days => o.period_days), 'order', o.id::text, 'Paid with ' || o.provider);
  elsif o.plan_kind = 'creator' then
    select greatest(now(), coalesce(max(s.current_period_end), now())) into starts from public.subscriptions s
      where s.user_id = o.buyer and s.plan_id = o.plan_id and s.status in ('active', 'trialing');
    insert into public.subscriptions (user_id, plan_id, status, provider, provider_ref, current_period_end)
    values (o.buyer, o.plan_id, 'active', o.provider, 'plan-order:' || o.id, starts + make_interval(days => o.period_days));
  else
    select * into cp from public.community_plans where id = o.community_plan_id for update;
    ok := cp.status = 'approved' and exists (select 1 from public.community_members m where m.community_id = cp.community_id and m.user_id = o.buyer and m.status = 'active');
    if ok then
      insert into public.community_plan_members (plan_id, user_id, source, starts_at, ends_at)
      values (cp.id, o.buyer, 'payment', now(), now() + make_interval(days => o.period_days))
      on conflict (plan_id, user_id) do update set source = 'payment',
        ends_at = greatest(now(), coalesce(public.community_plan_members.ends_at, now())) + make_interval(days => o.period_days);
      perform public.cx_plan_sync(cp.id, o.buyer);
      perform public.post_journal('sale', 'plan-sale:' || o.id, '{}'::jsonb, jsonb_build_array(
        jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
        jsonb_build_object('account', 'organizer_payable', 'amount', -o.payee_net_cents, 'user', o.payee),
        jsonb_build_object('account', 'commission_revenue', 'amount', -(o.commission_cents - o.commission_vat_cents)),
        jsonb_build_object('account', 'vat_payable', 'amount', -o.commission_vat_cents)), 'Community plan ' || o.id);
      insert into public.ledger_entries (payee_user, plan_order_id, kind, amount_cents, note)
      values (o.payee, o.id, 'sale', o.payee_net_cents, 'Community plan: ' || cp.name || ' (after commission)');
      perform public.community_log(cp.community_id, 'plan.paid', jsonb_build_object('plan', cp.id, 'user', o.buyer, 'days', o.period_days));
    else
      -- Paid for a plan that was withdrawn (or after leaving the community): the money is owed back to the buyer.
      perform public.post_journal('adjustment', 'plan-late:' || o.id, '{}'::jsonb, jsonb_build_array(
        jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
        jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Late plan payment ' || o.id);
      perform public.raise_exception_case('plan_refund_due', 'plan-order:' || o.id, 'high', jsonb_build_object('order', o.id, 'cents', o.total_cents));
    end if;
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (null, 'plan.paid', 'plan_order', o.id, jsonb_build_object('kind', o.plan_kind, 'plan', coalesce(o.plan_id, o.community_plan_id::text), 'cents', o.total_cents, 'granted', ok));
end $$;
revoke execute on function public.fulfill_plan_order(uuid, text, text, bigint) from public, anon, authenticated;

create or replace function public.close_plan_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('failed', 'cancelled', 'expired') then raise exception 'bad status'; end if;
  update public.plan_orders set status = p_status where id = p_order and status = 'pending';
end $$;
revoke execute on function public.close_plan_order(uuid, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.fulfill_plan_order(uuid, text, text, bigint), public.close_plan_order(uuid, text) to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------- putting an approved community plan on sale (admins only)
create or replace function public.community_plan_set_on_sale(p_plan uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare pl public.community_plans;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  select * into pl from public.community_plans where id = p_plan for update;
  if not found then raise exception 'Plan not found' using errcode = '22023'; end if;
  if p_on and pl.status <> 'approved' then raise exception 'Only approved plans go on sale' using errcode = '22023'; end if;
  update public.community_plans set on_sale = p_on, updated_at = now() where id = p_plan;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
    values (auth.uid(), case when p_on then 'community_plan.on_sale' else 'community_plan.off_sale' end, 'community', pl.community_id, jsonb_build_object('plan', p_plan));
end $$;
revoke execute on function public.community_plan_set_on_sale(uuid, boolean) from public, anon;
grant execute on function public.community_plan_set_on_sale(uuid, boolean) to authenticated;

-- An edited plan goes back for review and off sale (owners cannot change the price of something on sale unseen).
create or replace function public.trg_community_plan_off_sale() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status <> 'approved' then new.on_sale := false; end if;
  return new;
end $$;
drop trigger if exists community_plan_off_sale on public.community_plans;
create trigger community_plan_off_sale before update on public.community_plans for each row execute function public.trg_community_plan_off_sale();

-- Approved community plans, for the admin who decides what goes on sale.
create or replace function public.community_plans_for_sale() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description,
      'price_cents', p.price_cents, 'currency', p.currency, 'period_days', p.period_days, 'benefits', p.benefits, 'updated_at', p.updated_at,
      'on_sale', p.on_sale, 'community', jsonb_build_object('id', c.id, 'name', c.name)) order by p.on_sale desc, p.updated_at desc)
    from public.community_plans p join public.communities c on c.id = p.community_id where p.status = 'approved'), '[]') end $$;
revoke execute on function public.community_plans_for_sale() from public, anon;
grant execute on function public.community_plans_for_sale() to authenticated;
