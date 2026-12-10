-- 47: Commercial model: creator subscriptions + transparent transaction commissions, configured by admins.
--
-- * plans gets a name, description, audience, price, billing interval, active flag and order. Three creator plans are
--   added: Free (always on, price 0), Pro and Studio. Pro and Studio have NO price and are not active until an admin
--   sets a price and switches them on: VYBE does not invent prices.
-- * commission_rates: what VYBE keeps from a creator's own sales, per plan and per product (music sale, booking, stage
--   ticket, tip). Versioned like fee_policies: rows are immutable, a change creates a new version and retires the old,
--   and every change carries a note in the audit log. A hard ceiling of 10% (1000 basis points) is in the table itself,
--   so no admin action can charge creators more than that.
--   Starting rates (owner direction: fair, 5–10%): Free 10% on sales, bookings and stage tickets; Pro 7.5%; Studio 5%;
--   tips 5% on every plan.
-- * creator_plan(user) and commission_for(user, product): the server-side source of truth. The app never computes
--   what VYBE keeps; it shows what these return.
-- * commercial_terms(): the public price list (active plans with their current rates), readable signed out.
-- * admin_set_plan / admin_set_commission: admin-only, audited.
--
-- Event ticketing keeps its own fee_policies (migration 28/30); this does not change them.
-- Additive. Rollback: drop table public.commission_rates; drop the functions above; delete from public.plans where
-- audience = 'creator'; alter table public.plans drop the added columns.

-- ---------------------------------------------------------------- plans
alter table public.plans add column if not exists name text not null default '';
alter table public.plans add column if not exists description text not null default '';
-- Existing plans (organisation subscriptions) stay out of creator pricing; creator plans are inserted explicitly below.
alter table public.plans add column if not exists audience text not null default 'organization';
alter table public.plans add column if not exists price_cents integer;
alter table public.plans add column if not exists currency text not null default 'ZAR';
alter table public.plans add column if not exists billing_interval text not null default 'month';
alter table public.plans add column if not exists active boolean not null default false;
alter table public.plans add column if not exists sort integer not null default 0;
alter table public.plans add column if not exists updated_at timestamptz not null default now();
alter table public.plans drop constraint if exists plans_shape;
alter table public.plans add constraint plans_shape check (
  audience in ('creator', 'organization') and currency = 'ZAR' and billing_interval in ('month', 'year')
  and (price_cents is null or price_cents between 0 and 10000000) and length(name) <= 60 and length(description) <= 500
  and (not active or price_cents is not null));

insert into public.plans (id, name, description, audience, price_cents, active, sort, features) values
  ('creator_free', 'Free', 'Everything in Creator HQ. VYBE keeps a small share of what you sell.', 'creator', 0, true, 10, '{creator_hq,portfolio,industry}'),
  ('creator_pro', 'Pro', 'Lower commission on everything you sell.', 'creator', null, false, 20, '{creator_hq,portfolio,industry,lower_commission}'),
  ('creator_studio', 'Studio', 'The lowest commission, for creators who sell a lot.', 'creator', null, false, 30, '{creator_hq,portfolio,industry,lowest_commission}')
on conflict (id) do nothing;

-- Price lists can be read signed out (the pricing page); subscriptions stay private.
drop policy if exists plans_select on public.plans;
create policy plans_select on public.plans for select to anon, authenticated using (true);
grant select on public.plans to anon;

-- ---------------------------------------------------------------- commission rates
create table if not exists public.commission_rates (
  id uuid primary key default gen_random_uuid(),
  plan_id text not null references public.plans(id) on delete restrict,
  product text not null check (product in ('music_sale', 'booking', 'stage_ticket', 'tip')),
  commission_bps integer not null check (commission_bps between 0 and 1000),   -- never more than 10%
  effective_from timestamptz not null default now(),
  retired_at timestamptz,
  note text not null default '' check (length(note) <= 500),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists commission_rates_one_live on public.commission_rates (plan_id, product) where retired_at is null;
create index if not exists commission_rates_plan_idx on public.commission_rates (plan_id, product, effective_from desc);
create index if not exists commission_rates_created_by_idx on public.commission_rates (created_by);
alter table public.commission_rates enable row level security;
drop policy if exists commission_rates_read on public.commission_rates;
create policy commission_rates_read on public.commission_rates for select to anon, authenticated using (true);
revoke all on public.commission_rates from anon, authenticated;
grant select on public.commission_rates to anon, authenticated;

create or replace function public.trg_commission_rate_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Commission rates cannot be deleted; set a new rate instead'; end if;
  if (to_jsonb(new) - 'retired_at') is distinct from (to_jsonb(old) - 'retired_at') then raise exception 'Commission rates are immutable; set a new rate instead'; end if;
  if old.retired_at is not null then raise exception 'This rate is already retired'; end if;
  return new;
end $$;
revoke execute on function public.trg_commission_rate_immutable() from public, anon, authenticated;
drop trigger if exists commission_rate_immutable on public.commission_rates;
create trigger commission_rate_immutable before update or delete on public.commission_rates for each row execute function public.trg_commission_rate_immutable();

insert into public.commission_rates (plan_id, product, commission_bps, note)
select p, prod, bps, 'Launch rates (owner direction: fair, 5–10%)'
from (values ('creator_free', 'music_sale', 1000), ('creator_free', 'booking', 1000), ('creator_free', 'stage_ticket', 1000), ('creator_free', 'tip', 500),
             ('creator_pro', 'music_sale', 750), ('creator_pro', 'booking', 750), ('creator_pro', 'stage_ticket', 750), ('creator_pro', 'tip', 500),
             ('creator_studio', 'music_sale', 500), ('creator_studio', 'booking', 500), ('creator_studio', 'stage_ticket', 500), ('creator_studio', 'tip', 500)) v(p, prod, bps)
where not exists (select 1 from public.commission_rates c where c.plan_id = v.p and c.product = v.prod);

-- ---------------------------------------------------------------- resolution (server is the source of truth)
create or replace function public.creator_plan(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select s.plan_id from public.subscriptions s join public.plans pl on pl.id = s.plan_id
    where s.user_id = p_user and pl.audience = 'creator' and s.status in ('active', 'trialing')
      and (s.current_period_end is null or s.current_period_end > now())
    order by pl.sort desc limit 1), 'creator_free');
$$;
revoke execute on function public.creator_plan(uuid) from public, anon, authenticated;

create or replace function public.commission_for(p_user uuid, p_product text, p_at timestamptz default now()) returns integer
language sql stable security definer set search_path = '' as $$
  select c.commission_bps from public.commission_rates c
  where c.plan_id = public.creator_plan(p_user) and c.product = p_product
    and c.effective_from <= p_at and (c.retired_at is null or c.retired_at > p_at)
  order by c.effective_from desc limit 1;
$$;
revoke execute on function public.commission_for(uuid, text, timestamptz) from public, anon, authenticated;

-- The public price list.
create or replace function public.commercial_terms() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'price_cents', p.price_cents,
           'currency', p.currency, 'billing_interval', p.billing_interval, 'active', p.active,
           'rates', (select coalesce(jsonb_object_agg(c.product, c.commission_bps), '{}'::jsonb) from public.commission_rates c
                     where c.plan_id = p.id and c.retired_at is null and c.effective_from <= now())) order by p.sort), '[]'::jsonb)
  from public.plans p where p.audience = 'creator' and (p.active or public.is_admin());
$$;
revoke execute on function public.commercial_terms() from public;
grant execute on function public.commercial_terms() to anon, authenticated;

-- What the signed-in creator is on now, and what VYBE keeps from each kind of sale.
create or replace function public.my_commercial_terms() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); pl text;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  pl := public.creator_plan(me);
  return jsonb_build_object('plan', pl, 'rates', jsonb_build_object(
    'music_sale', public.commission_for(me, 'music_sale'), 'booking', public.commission_for(me, 'booking'),
    'stage_ticket', public.commission_for(me, 'stage_ticket'), 'tip', public.commission_for(me, 'tip')));
end $$;
revoke execute on function public.my_commercial_terms() from public, anon;
grant execute on function public.my_commercial_terms() to authenticated;

-- ---------------------------------------------------------------- admin
create or replace function public.admin_set_plan(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_id text := p->>'id'; price integer := nullif(p->>'price_cents', '')::integer;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.plans where plans.id = v_id and audience = 'creator') then raise exception 'Unknown plan' using errcode = '22023'; end if;
  if v_id = 'creator_free' and (coalesce(price, 0) <> 0 or (p ? 'active' and not (p->>'active')::boolean)) then
    raise exception 'The Free plan stays free and available' using errcode = '22023';
  end if;
  update public.plans set
    name = coalesce(nullif(btrim(p->>'name'), ''), name),
    description = coalesce(p->>'description', description),
    price_cents = case when p ? 'price_cents' then price else price_cents end,
    billing_interval = coalesce(p->>'billing_interval', billing_interval),
    active = coalesce((p->>'active')::boolean, active),
    updated_at = now()
  where plans.id = v_id;
  insert into public.audit_log (actor, action, entity_type, detail) values (auth.uid(), 'plan.updated', 'plan', p);
end $$;
revoke execute on function public.admin_set_plan(jsonb) from public, anon;
grant execute on function public.admin_set_plan(jsonb) to authenticated;

create or replace function public.admin_set_commission(p_plan text, p_product text, p_bps integer, p_note text, p_from timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare new_id uuid; starts timestamptz := coalesce(p_from, now());
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_bps is null or p_bps < 0 or p_bps > 1000 then raise exception 'Commission must be between 0%% and 10%%' using errcode = '22023'; end if;
  if btrim(coalesce(p_note, '')) = '' then raise exception 'Say why the rate is changing (note)' using errcode = '22023'; end if;
  if starts < now() - interval '1 minute' then raise exception 'New rates cannot start in the past' using errcode = '22023'; end if;
  if not exists (select 1 from public.plans where id = p_plan and audience = 'creator') then raise exception 'Unknown plan' using errcode = '22023'; end if;
  update public.commission_rates set retired_at = starts where plan_id = p_plan and product = p_product and retired_at is null;
  insert into public.commission_rates (plan_id, product, commission_bps, effective_from, note, created_by)
  values (p_plan, p_product, p_bps, starts, left(btrim(p_note), 500), auth.uid()) returning id into new_id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'commission.set', 'commission_rate', new_id, jsonb_build_object('plan', p_plan, 'product', p_product, 'bps', p_bps, 'note', p_note));
  return new_id;
end $$;
revoke execute on function public.admin_set_commission(text, text, integer, text, timestamptz) from public, anon;
grant execute on function public.admin_set_commission(text, text, integer, text, timestamptz) to authenticated;
