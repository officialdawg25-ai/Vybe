-- Migration 116 (update 124): show sellers and VYBE exactly what was sold, what VYBE kept and what is theirs.
--
-- Nothing about how money is split changes here. Every sale already has its VYBE fee worked out on the server when the
-- order is made (orders / bookings / stage_passes / plan_orders .commission_cents), and the seller's ledger entry is
-- posted AFTER that fee (see issue_tickets: "Ticket sales (after commission)"). The Finance screen labelled that
-- after-fee sum "Total sales", which read as if no fee had been taken. These two read-only functions give the screens
-- the full picture:
--  * payout_earnings(org): for a seller (you, or an organisation you can see finance for) — what buyers paid, VYBE's
--    fee, the seller's share, tickets sold, per product and per event. Same access rule as payout_balance.
--  * admin_revenue_by_source(from, to): for VYBE admins — what VYBE kept (commission and buyer fees, ex VAT) per
--    product, from the double-entry journal.
--
-- Additive and read-only. Rollback: drop function public.payout_earnings(uuid), public.admin_revenue_by_source(timestamptz, timestamptz).

create or replace function public.payout_earnings(p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := case when p_org is null then auth.uid() end; r jsonb;
begin
  if not public.can_view_finance(p_org, u) then raise exception 'forbidden' using errcode = '42501'; end if;
  with s as (
    select l.amount_cents::bigint as net, l.event_id, l.order_id,
           case when l.order_id is not null then 'tickets' when l.booking_id is not null then 'bookings' when l.stage_pass_id is not null then 'stage'
                when l.plan_order_id is not null then 'plans' when l.shop_order_id is not null then 'shop' else 'other' end as src,
           coalesce(case when l.order_id is not null then o.commission_cents when l.booking_id is not null then b.commission_cents
                         when l.stage_pass_id is not null then sp.commission_cents when l.plan_order_id is not null then po.commission_cents end, 0)::bigint as fee,
           nullif(o.pricing->>'commission_bps', '')::int as bps,
           case when l.order_id is not null then (select count(*) from public.tickets t where t.order_id = l.order_id) else 0 end as tix
      from public.ledger_entries l
      left join public.orders o on o.id = l.order_id
      left join public.bookings b on b.id = l.booking_id
      left join public.stage_passes sp on sp.id = l.stage_pass_id
      left join public.plan_orders po on po.id = l.plan_order_id
     where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u),
  by_src as (
    select src, count(*) as sales, sum(net + fee) as gross, sum(fee) as fee, sum(net) as net from s group by src),
  by_ev as (
    select s.event_id, max(e.title) as title, count(*) as orders, sum(s.net + s.fee) as gross, sum(s.fee) as fee, sum(s.net) as net,
           max(s.bps) as max_bps, min(s.bps) as min_bps, sum(s.tix) as tickets
      from s join public.events e on e.id = s.event_id where s.src = 'tickets' group by s.event_id)
  select jsonb_build_object(
    'gross_cents', coalesce((select sum(gross) from by_src), 0),
    'fee_cents', coalesce((select sum(fee) from by_src), 0),
    'net_cents', coalesce((select sum(net) from by_src), 0),
    'tickets_sold', coalesce((select sum(tickets) from by_ev), 0),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('source', src, 'sales', sales, 'gross_cents', gross, 'fee_cents', fee, 'net_cents', net) order by gross desc) from by_src), '[]'::jsonb),
    'by_event', coalesce((select jsonb_agg(jsonb_build_object('event_id', event_id, 'title', title, 'orders', orders, 'tickets', tickets, 'gross_cents', gross,
                                                              'fee_cents', fee, 'net_cents', net, 'min_bps', min_bps, 'max_bps', max_bps) order by gross desc) from by_ev), '[]'::jsonb)
  ) into r;
  return r;
end $$;
revoke execute on function public.payout_earnings(uuid) from public, anon;
grant execute on function public.payout_earnings(uuid) to authenticated;

create or replace function public.admin_revenue_by_source(p_from timestamptz default now() - interval '30 days', p_to timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  with x as (
    select case when e.idempotency_key ~ '^(booking|bk)' then 'bookings' when e.idempotency_key ~ '^stage' then 'stage'
                when e.idempotency_key ~ '^plan' then 'plans' when e.idempotency_key ~ '^shop' then 'shop'
                when e.idempotency_key ~ '^(sale|refund|oversold):' then 'tickets' else 'other' end as src,
           e.id, e.kind, l.account, l.amount_cents
      from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
     where e.created_at >= p_from and e.created_at < p_to),
  g as (
    select src,
           count(distinct id) filter (where kind = 'sale') as sales,
           coalesce(sum(amount_cents) filter (where account = 'platform_cash' and kind = 'sale'), 0) as collected,
           -coalesce(sum(amount_cents) filter (where account = 'commission_revenue'), 0) as commission,
           -coalesce(sum(amount_cents) filter (where account = 'buyer_fee_revenue'), 0) as buyer_fees,
           -coalesce(sum(amount_cents) filter (where account = 'organizer_payable'), 0) as to_sellers
      from x group by src)
  select coalesce(jsonb_agg(jsonb_build_object('source', src, 'sales', sales, 'collected_cents', collected, 'commission_cents', commission,
                                               'buyer_fee_cents', buyer_fees, 'kept_cents', commission + buyer_fees, 'to_sellers_cents', to_sellers)
                            order by commission + buyer_fees desc), '[]'::jsonb) into r
    from g where sales > 0 or commission <> 0 or buyer_fees <> 0;
  return r;
end $$;
revoke execute on function public.admin_revenue_by_source(timestamptz, timestamptz) from public, anon;
grant execute on function public.admin_revenue_by_source(timestamptz, timestamptz) to authenticated;
