-- Chargebacks on VYBE CONNECT bookings and VYBE STAGE passes (after migrations 49 and 50), on the EXISTING disputes table
-- and journal, the same way ticket chargebacks work (migration 28). No new ledger.
--
-- Neither PayFast nor Ozow notifies VYBE of chargebacks, so an admin records one when the provider says so:
--   open  (admin_open_payment_dispute)  the creator's money from that booking or pass is held (not available for payout)
--         until it is resolved; a stage pass stops admitting its holder.
--   won   (admin_resolve_payment_dispute)  nothing changes for the creator; the pass admits its holder again.
--   lost  the creator bears up to their net from that sale (organizer_payable), VYBE absorbs the rest (chargeback_losses),
--         the money leaves platform_cash; a ledger 'chargeback' row reduces the creator's balance (it may offset later
--         earnings); a risk signal is raised on the creator and the buyer is flagged, as for tickets. A lost chargeback
--         cannot be reversed here: the outcome is the provider's.
-- A booking or pass already refunded cannot be charged back here (the money was already returned).
-- Additive. Rollback: restore booking_settled / stage_settled from 49 / 50, trg_risk_disputes / trg_referral_chargeback
-- from 29; drop the two admin functions; delete disputes rows with booking_id or stage_pass_id; drop those columns.

alter table public.disputes alter column order_id drop not null;
alter table public.disputes add column if not exists booking_id uuid references public.bookings(id) on delete restrict;
alter table public.disputes add column if not exists stage_pass_id uuid references public.stage_passes(id) on delete restrict;
alter table public.disputes drop constraint if exists disputes_one_subject;
alter table public.disputes add constraint disputes_one_subject check (num_nonnulls(order_id, booking_id, stage_pass_id) = 1);
create unique index if not exists disputes_one_open_booking on public.disputes (booking_id) where status = 'open' and booking_id is not null;
create unique index if not exists disputes_one_open_pass on public.disputes (stage_pass_id) where status = 'open' and stage_pass_id is not null;

alter table public.stage_passes drop constraint if exists stage_passes_status_check;
alter table public.stage_passes add constraint stage_passes_status_check check (status in ('active', 'disputed', 'refund_due', 'refunded', 'charged_back'));

-- Held while a chargeback is open. A pass that lost a chargeback still counts its sale (the loss is its own ledger row).
create or replace function public.booking_settled(b public.bookings, hold_days integer) returns boolean
language sql stable set search_path = '' as $$
  select (b.status = 'completed'
          or (b.status = 'confirmed' and b.starts_at + make_interval(mins => b.duration_minutes) + make_interval(days => hold_days) <= now()))
     and not exists (select 1 from public.disputes d where d.booking_id = b.id and d.status = 'open');
$$;
create or replace function public.stage_settled(p public.stage_passes, s public.live_streams, hold_days integer) returns boolean
language sql stable set search_path = '' as $$
  select p.sale_posted
     and (p.status = 'active' or (p.status = 'charged_back' and exists (select 1 from public.disputes d where d.stage_pass_id = p.id and d.status = 'lost')))
     and not exists (select 1 from public.disputes d where d.stage_pass_id = p.id and d.status = 'open')
     and (p.released_at is not null
          or (s.status = 'ended' and s.host_published_at is not null and coalesce(s.ended_at, now()) + make_interval(days => hold_days) <= now()));
$$;
revoke execute on function public.booking_settled(public.bookings, integer), public.stage_settled(public.stage_passes, public.live_streams, integer) from public, anon, authenticated;

-- The ticket triggers on disputes only apply to ticket orders.
create or replace function public.trg_referral_chargeback() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.order_id is not null and new.status = 'lost' and old.status <> 'lost' then perform public.reverse_referral(new.order_id, 1, 1, 'referral-chargeback:' || new.id); end if;
  return null;
end $$;
create or replace function public.trg_risk_disputes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.orders; pay record; creator uuid;
begin
  if new.status <> 'lost' or old.status = 'lost' then return null; end if;
  if new.order_id is not null then
    select * into o from public.orders where id = new.order_id;
    select * into pay from public.event_payee(o.event_id);
    perform public.risk_signal('chargeback_lost', case when pay.org is not null then 'organization' else 'user' end, coalesce(pay.org, pay.usr), jsonb_build_object('order', o.id, 'dispute', new.id, 'amount_cents', new.amount_cents));
  else
    creator := coalesce((select b.creator from public.bookings b where b.id = new.booking_id),
                        (select s.host from public.stage_passes p join public.live_streams s on s.id = p.stream_id where p.id = new.stage_pass_id));
    perform public.risk_signal('chargeback_lost', 'user', creator, jsonb_build_object('booking', new.booking_id, 'stage_pass', new.stage_pass_id, 'dispute', new.id, 'amount_cents', new.amount_cents));
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- admin: record a chargeback the provider reported
create or replace function public.admin_open_payment_dispute(p_kind text, p_ref uuid, p_amount bigint, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.bookings; p public.stage_passes; paid bigint; nid uuid; reason text := left(btrim(coalesce(p_reason, '')), 500);
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind = 'booking' then
    select * into b from public.bookings where id = p_ref for update;
    if b.id is null or not b.sale_posted then raise exception 'Only a paid booking can be charged back' using errcode = '22023'; end if;
    if b.refunded_at is not null then raise exception 'This booking was already refunded' using errcode = '22023'; end if;
    paid := b.price_cents;
  elsif p_kind = 'stage_pass' then
    select * into p from public.stage_passes where id = p_ref for update;
    if p.id is null or not p.sale_posted then raise exception 'Only a paid stage pass can be charged back' using errcode = '22023'; end if;
    if p.status in ('refunded', 'refund_due', 'charged_back') then raise exception 'This pass was already refunded or charged back' using errcode = '22023'; end if;
    paid := p.price_cents;
  else
    raise exception 'Choose a booking or a stage pass' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > paid then raise exception 'The amount must be between R0.01 and what was paid' using errcode = '22023'; end if;
  if exists (select 1 from public.disputes d where d.status = 'open' and (d.booking_id = b.id or d.stage_pass_id = p.id)) then
    raise exception 'A chargeback is already open on this payment' using errcode = '22023';
  end if;
  insert into public.disputes (booking_id, stage_pass_id, amount_cents, reason, opened_by)
  values (b.id, p.id, p_amount, reason, auth.uid()) returning id into nid;
  if p.id is not null then update public.stage_passes set status = 'charged_back', updated_at = now() where id = p.id; end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'dispute.opened', p_kind, p_ref, jsonb_build_object('dispute', nid, 'cents', p_amount));
  return nid;
end $$;

create or replace function public.admin_resolve_payment_dispute(p_dispute uuid, p_outcome text, p_evidence text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare d public.disputes; b public.bookings; p public.stage_passes; creator uuid; buyer uuid; net bigint; creator_part bigint;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_outcome not in ('won', 'lost') then raise exception 'Outcome must be won or lost' using errcode = '22023'; end if;
  select * into d from public.disputes where id = p_dispute for update;
  if not found or d.status <> 'open' then raise exception 'This chargeback is not open' using errcode = '22023'; end if;
  if d.order_id is not null then raise exception 'Use the ticket chargeback action for ticket orders' using errcode = '22023'; end if;
  if d.booking_id is not null then
    select * into b from public.bookings where id = d.booking_id for update;
    creator := b.creator; buyer := b.client; net := b.creator_net_cents;
  else
    select * into p from public.stage_passes where id = d.stage_pass_id for update;
    select s.host into creator from public.live_streams s where s.id = p.stream_id;
    buyer := p.holder; net := p.host_net_cents;
  end if;
  update public.disputes set status = p_outcome, evidence = left(coalesce(nullif(p_evidence, ''), evidence), 4000), resolved_at = now() where id = d.id;
  if p_outcome = 'won' then
    if p.id is not null then update public.stage_passes set status = 'active', updated_at = now() where id = p.id; end if;
  else
    creator_part := least(d.amount_cents, greatest(0, net));
    if creator_part > 0 then
      insert into public.ledger_entries (payee_user, dispute_id, kind, amount_cents, note)
      values (creator, d.id, 'chargeback', -creator_part, case when b.id is not null then 'Chargeback lost on a booking' else 'Chargeback lost on a stage pass' end);
    end if;
    perform public.post_journal('chargeback', 'chargeback:' || d.id, jsonb_build_object('booking', d.booking_id, 'stage_pass', d.stage_pass_id, 'dispute', d.id), jsonb_build_array(
      jsonb_build_object('account', 'organizer_payable', 'amount', creator_part, 'user', creator),
      jsonb_build_object('account', 'chargeback_losses', 'amount', d.amount_cents - creator_part),
      jsonb_build_object('account', 'platform_cash', 'amount', -d.amount_cents)), 'Chargeback lost');
    insert into public.buyer_flags (user_id, reason) values (buyer, 'Lost chargeback on ' || case when b.id is not null then 'booking ' || b.id else 'stage pass ' || p.id end) on conflict do nothing;
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'dispute.' || p_outcome, 'dispute', d.id, jsonb_build_object('booking', d.booking_id, 'stage_pass', d.stage_pass_id));
end $$;

revoke execute on function public.admin_open_payment_dispute(text, uuid, bigint, text), public.admin_resolve_payment_dispute(uuid, text, text) from public, anon;
grant execute on function public.admin_open_payment_dispute(text, uuid, bigint, text), public.admin_resolve_payment_dispute(uuid, text, text) to authenticated;
