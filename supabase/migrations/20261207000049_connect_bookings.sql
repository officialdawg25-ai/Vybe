-- 49: VYBE CONNECT: book a creator inside the app, paid through the existing payment pipeline and ledger.
--
-- * booking_services: what a creator offers (title, duration, a fixed price or "price on request"). Shown on their creator
--   page; managed in Creator HQ → Bookings. Bookings are offered only when the creator's page lists "bookings" under
--   open to.
-- * bookings: one request from a member to a creator.
--     requested → (creator accepts with a price) awaiting_payment → (verified payment notification) confirmed
--       → completed (the client confirms, or the hold period after the booking ends passes without a reported problem)
--     requested / awaiting_payment → declined or cancelled; confirmed → cancelled (refund due) or disputed (admin decides)
--   The price is what the client pays; there is no hidden buyer fee. When the creator accepts, the server freezes VYBE's
--   commission from commission_for(creator, 'booking') (migration 47) and stores the split; the app only shows it.
-- * booking_orders: the payment attempt, the same shape as badge_orders / sponsor_orders, so pay-start, payfast-itn and
--   ozow-notify handle it. A booking is confirmed ONLY by fulfill_booking_order, which the payment webhooks call with the
--   service role after verifying the provider's notification. A success screen in the app confirms nothing.
-- * Money: on payment one balanced journal entry (platform_cash / organizer_payable for the creator / commission_revenue /
--   vat_payable) and one ledger_entries 'sale' row for the creator's net, tagged with booking_id. That money becomes
--   available for payout only once the booking is completed, or the settlement hold (platform_config.settlement_hold_days)
--   after it ends has passed with no open problem; payout_balance and payout_balance_for are extended for that and are
--   otherwise unchanged. Refunds are paid by an admin at the provider and recorded here (admin_mark_booking_refunded),
--   which reverses the entry. Card chargebacks on bookings are not automated yet (admins use adjustments).
-- Additive. Rollback: drop the functions below, tables booking_orders, bookings, booking_services; drop column
-- ledger_entries.booking_id; restore payout_balance / payout_balance_for from migration 28 and notifications_type_check from 48.

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update'));

-- ---------------------------------------------------------------- services
create table if not exists public.booking_services (
  id uuid primary key default gen_random_uuid(),
  creator uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  title text not null check (length(btrim(title)) between 3 and 80),
  description text not null default '' check (length(description) <= 1000),
  duration_minutes integer not null check (duration_minutes between 15 and 1440),
  price_cents integer check (price_cents is null or price_cents between 5000 and 10000000),   -- null = price on request
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists booking_services_creator_idx on public.booking_services (creator, active, sort);
alter table public.booking_services enable row level security;
drop policy if exists booking_services_read on public.booking_services;
create policy booking_services_read on public.booking_services for select to authenticated
  using (creator = (select auth.uid()) or (active and public.creator_page_visible(creator)));
drop policy if exists booking_services_own on public.booking_services;
create policy booking_services_own on public.booking_services for all to authenticated
  using (creator = (select auth.uid())) with check (creator = (select auth.uid()));
revoke all on public.booking_services from anon, authenticated;
grant select, delete on public.booking_services to authenticated;
grant insert (creator, title, description, duration_minutes, price_cents, active, sort),
      update (title, description, duration_minutes, price_cents, active, sort) on public.booking_services to authenticated;

-- ---------------------------------------------------------------- bookings
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  client uuid not null references public.profiles(id) on delete restrict,
  creator uuid not null references public.profiles(id) on delete restrict,
  service_id uuid references public.booking_services(id) on delete set null,
  title text not null check (length(btrim(title)) between 3 and 80),
  starts_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 15 and 1440),
  location text not null default '' check (length(location) <= 200),
  message text not null default '' check (length(message) <= 2000),
  status text not null default 'requested' check (status in ('requested', 'awaiting_payment', 'confirmed', 'completed', 'declined', 'cancelled', 'disputed')),
  price_cents integer check (price_cents is null or price_cents between 5000 and 10000000),
  commission_bps integer check (commission_bps between 0 and 1000),
  commission_cents integer, commission_vat_cents integer, creator_net_cents integer,
  creator_note text not null default '' check (length(creator_note) <= 1000),
  accepted_at timestamptz, paid_at timestamptz, completed_at timestamptz, cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id) on delete set null,
  cancel_reason text not null default '' check (length(cancel_reason) <= 500),
  issue_note text not null default '' check (length(issue_note) <= 1000),
  sale_posted boolean not null default false,       -- a payment for this booking reached the journal as a creator sale
  refund_due_cents integer not null default 0 check (refund_due_cents >= 0),
  refunded_at timestamptz, refund_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (client <> creator),
  check (status not in ('awaiting_payment', 'confirmed', 'completed', 'disputed') or (price_cents is not null and creator_net_cents is not null))
);
create index if not exists bookings_client_idx on public.bookings (client, created_at desc);
create index if not exists bookings_creator_idx on public.bookings (creator, starts_at);
create index if not exists bookings_service_idx on public.bookings (service_id);
create index if not exists bookings_cancelled_by_idx on public.bookings (cancelled_by);
create index if not exists bookings_open_idx on public.bookings (status) where status in ('disputed', 'confirmed') or refund_due_cents > 0;
alter table public.bookings enable row level security;
drop policy if exists bookings_read on public.bookings;
create policy bookings_read on public.bookings for select to authenticated
  using (client = (select auth.uid()) or creator = (select auth.uid()) or public.is_admin());
revoke all on public.bookings from anon, authenticated;
grant select on public.bookings to authenticated;      -- every change goes through the functions below

create table if not exists public.booking_orders (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.profiles(id) on delete restrict,
  booking_id uuid not null references public.bookings(id) on delete restrict,
  total_cents bigint not null check (total_cents >= 5000),
  provider text not null check (provider in ('payfast', 'ozow')),
  provider_ref text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  ip_hash text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (buyer, idempotency_key)
);
create unique index if not exists booking_orders_ref_key on public.booking_orders (provider, provider_ref) where provider_ref is not null;
create index if not exists booking_orders_buyer_idx on public.booking_orders (buyer, created_at desc);
create index if not exists booking_orders_booking_idx on public.booking_orders (booking_id);
create index if not exists booking_orders_ip_idx on public.booking_orders (ip_hash, created_at) where ip_hash is not null;
alter table public.booking_orders enable row level security;
drop policy if exists booking_orders_read on public.booking_orders;
create policy booking_orders_read on public.booking_orders for select to authenticated using (buyer = (select auth.uid()) or public.is_admin());
revoke all on public.booking_orders from anon, authenticated;
grant select (id, buyer, booking_id, total_cents, provider, status, expires_at, created_at, paid_at) on public.booking_orders to authenticated;

alter table public.ledger_entries add column if not exists booking_id uuid references public.bookings(id) on delete restrict;
create index if not exists ledger_booking_idx on public.ledger_entries (booking_id) where booking_id is not null;

-- When the creator's money from a booking may be paid out: completed, or the hold after the booking ended passed quietly.
create or replace function public.booking_settled(b public.bookings, hold_days integer) returns boolean
language sql stable set search_path = '' as $$
  select b.status = 'completed'
      or (b.status = 'confirmed' and b.starts_at + make_interval(mins => b.duration_minutes) + make_interval(days => hold_days) <= now());
$$;
revoke execute on function public.booking_settled(public.bookings, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------- client and creator actions
create or replace function public.booking_request(p_creator uuid, p_service uuid, p_starts_at timestamptz, p_duration integer,
  p_location text, p_message text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.booking_services; c public.creator_profiles; title text; dur integer := p_duration; new_id uuid; recent integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_creator = me then raise exception 'You cannot book yourself' using errcode = '22023'; end if;
  select * into c from public.creator_profiles where user_id = p_creator;
  if c.user_id is null or not public.creator_page_visible(p_creator) or not ('bookings' = any (c.open_to)) then
    raise exception 'This creator is not taking bookings' using errcode = '22023';
  end if;
  if public.is_blocked(me, p_creator) then raise exception 'This creator is not taking bookings' using errcode = '22023'; end if;
  if p_service is not null then
    select * into s from public.booking_services where id = p_service and creator = p_creator and active;
    if s.id is null then raise exception 'That service is not available' using errcode = '22023'; end if;
    title := s.title; dur := s.duration_minutes;
  else
    title := 'Custom booking';
  end if;
  if dur is null or dur not between 15 and 1440 then raise exception 'Choose how long you need (15 minutes to 24 hours)' using errcode = '22023'; end if;
  if p_starts_at is null or p_starts_at < now() + interval '2 hours' or p_starts_at > now() + interval '1 year' then
    raise exception 'Pick a time at least 2 hours from now and within a year' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_message, ''))) < 10 then raise exception 'Tell the creator what you need (at least a sentence)' using errcode = '22023'; end if;
  select count(*) into recent from public.bookings where client = me and created_at > now() - interval '1 day';
  if recent >= 10 then raise exception 'Too many requests today. Please try again tomorrow.' using errcode = '22023'; end if;
  if exists (select 1 from public.bookings where client = me and creator = p_creator and status = 'requested') then
    raise exception 'You already have a request waiting with this creator' using errcode = '22023';
  end if;
  insert into public.bookings (client, creator, service_id, title, starts_at, duration_minutes, location, message, price_cents)
  values (me, p_creator, s.id, title, p_starts_at, dur, left(btrim(coalesce(p_location, '')), 200), left(btrim(p_message), 2000), s.price_cents)
  returning id into new_id;
  perform public.notify(p_creator, 'booking_request', me, 'booking', new_id, 'bk-req:' || new_id);
  return new_id;
end $$;
revoke execute on function public.booking_request(uuid, uuid, timestamptz, integer, text, text) from public, anon;
grant execute on function public.booking_request(uuid, uuid, timestamptz, integer, text, text) to authenticated;

-- The creator accepts (with a price; a fixed-price service keeps its price) or declines. Accepting freezes the commission.
create or replace function public.booking_respond(p_booking uuid, p_accept boolean, p_price_cents integer, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; cfg public.platform_config; price integer; bps integer; comm integer; vat integer := 0;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.creator is distinct from me then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.status <> 'requested' then raise exception 'This request has already been answered' using errcode = '22023'; end if;
  if not p_accept then
    update public.bookings set status = 'declined', creator_note = left(btrim(coalesce(p_note, '')), 1000), updated_at = now() where id = b.id;
    perform public.notify(b.client, 'booking_update', me, 'booking', b.id, 'bk-dec:' || b.id);
    return;
  end if;
  if b.starts_at < now() + interval '1 hour' then raise exception 'This booking is too soon to accept' using errcode = '22023'; end if;
  price := coalesce(b.price_cents, p_price_cents);
  if price is null or price not between 5000 and 10000000 then raise exception 'Set a price between R50 and R100 000' using errcode = '22023'; end if;
  bps := public.commission_for(me, 'booking');
  if bps is null then raise exception 'Booking commission is not configured' using errcode = '22023'; end if;
  select * into cfg from public.platform_config where id;
  comm := round(price::numeric * bps / 10000)::integer;
  if cfg.vat_registered then vat := round(comm::numeric * cfg.vat_rate_bps / (10000 + cfg.vat_rate_bps))::integer; end if;
  update public.bookings set status = 'awaiting_payment', price_cents = price, commission_bps = bps, commission_cents = comm, commission_vat_cents = vat,
         creator_net_cents = price - comm, creator_note = left(btrim(coalesce(p_note, '')), 1000), accepted_at = now(), updated_at = now()
   where id = b.id;
  perform public.notify(b.client, 'booking_update', me, 'booking', b.id, 'bk-acc:' || b.id);
end $$;
revoke execute on function public.booking_respond(uuid, boolean, integer, text) from public, anon;
grant execute on function public.booking_respond(uuid, boolean, integer, text) to authenticated;

-- Before payment either side may cancel. After payment: the creator cancelling refunds the client in full; the client may
-- cancel up to 48 hours before the start for a full refund, later only by reporting a problem.
create or replace function public.booking_cancel(p_booking uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; reason text := left(btrim(coalesce(p_reason, '')), 500);
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or me not in (b.client, b.creator) then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.status in ('requested', 'awaiting_payment') then
    update public.bookings set status = 'cancelled', cancelled_at = now(), cancelled_by = me, cancel_reason = reason, updated_at = now() where id = b.id;
    update public.booking_orders set status = 'cancelled' where booking_id = b.id and status = 'pending';
  elsif b.status = 'confirmed' then
    if length(reason) < 5 then raise exception 'Say why you are cancelling' using errcode = '22023'; end if;
    if me = b.client and b.starts_at < now() + interval '48 hours' then
      raise exception 'Less than 48 hours to go: report a problem instead and VYBE will help' using errcode = '22023';
    end if;
    update public.bookings set status = 'cancelled', cancelled_at = now(), cancelled_by = me, cancel_reason = reason,
           refund_due_cents = b.price_cents, updated_at = now() where id = b.id;
    perform public.raise_exception_case('booking_refund_due', b.id::text, 'medium', jsonb_build_object('booking', b.id, 'cents', b.price_cents, 'cancelled_by', case when me = b.client then 'client' else 'creator' end));
  else
    raise exception 'This booking can no longer be cancelled' using errcode = '22023';
  end if;
  perform public.notify(case when me = b.client then b.creator else b.client end, 'booking_update', me, 'booking', b.id, 'bk-can:' || b.id);
end $$;
revoke execute on function public.booking_cancel(uuid, text) from public, anon;
grant execute on function public.booking_cancel(uuid, text) to authenticated;

create or replace function public.booking_complete(p_booking uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.client is distinct from me then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.status <> 'confirmed' then raise exception 'Only a confirmed booking can be marked done' using errcode = '22023'; end if;
  if b.starts_at > now() then raise exception 'The booking has not started yet' using errcode = '22023'; end if;
  update public.bookings set status = 'completed', completed_at = now(), updated_at = now() where id = b.id;
  perform public.notify(b.creator, 'booking_update', me, 'booking', b.id, 'bk-done:' || b.id);
end $$;
revoke execute on function public.booking_complete(uuid) from public, anon;
grant execute on function public.booking_complete(uuid) to authenticated;

-- The client reports a problem with a paid booking before its money is released; the creator's payout waits for an admin.
create or replace function public.booking_report_issue(p_booking uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; cfg public.platform_config;
begin
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.client is distinct from me then raise exception 'Booking not found' using errcode = '42501'; end if;
  select * into cfg from public.platform_config where id;
  if b.status <> 'confirmed' or public.booking_settled(b, cfg.settlement_hold_days) then
    raise exception 'Problems can be reported on a paid booking until its payment is released' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'Describe the problem (at least a sentence)' using errcode = '22023'; end if;
  update public.bookings set status = 'disputed', issue_note = left(btrim(p_note), 1000), updated_at = now() where id = b.id;
  perform public.raise_exception_case('booking_issue', b.id::text, 'high', jsonb_build_object('booking', b.id, 'cents', b.price_cents));
  perform public.notify(b.creator, 'booking_update', me, 'booking', b.id, 'bk-iss:' || b.id);
end $$;
revoke execute on function public.booking_report_issue(uuid, text) from public, anon;
grant execute on function public.booking_report_issue(uuid, text) to authenticated;

-- ---------------------------------------------------------------- payment
create or replace function public.create_booking_order(p_booking uuid, p_provider text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; o public.booking_orders; recent integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_provider not in ('payfast', 'ozow') then raise exception 'Choose PayFast or Ozow' using errcode = '22023'; end if;
  select * into o from public.booking_orders where buyer = me and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'booking_id', o.booking_id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at); end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.client is distinct from me then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.status <> 'awaiting_payment' then raise exception 'This booking is not waiting for payment' using errcode = '22023'; end if;
  if b.starts_at < now() + interval '1 hour' then raise exception 'This booking is too soon to pay for; ask the creator to arrange a new time' using errcode = '22023'; end if;
  select count(*) into recent from public.booking_orders where buyer = me and created_at > now() - interval '1 hour';
  if recent >= 8 then raise exception 'Too many attempts. Please wait a while.' using errcode = '22023'; end if;
  update public.booking_orders set status = 'cancelled' where booking_id = b.id and status = 'pending';
  insert into public.booking_orders (buyer, booking_id, total_cents, provider, idempotency_key, expires_at)
  values (me, b.id, b.price_cents, p_provider, p_idem, now() + interval '30 minutes') returning * into o;
  return jsonb_build_object('id', o.id, 'booking_id', b.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at);
end $$;
revoke execute on function public.create_booking_order(uuid, text, text) from public, anon;
grant execute on function public.create_booking_order(uuid, text, text) to authenticated;

-- Service role only (payment webhooks, after verifying the provider's notification).
create or replace function public.fulfill_booking_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.booking_orders; b public.bookings;
begin
  select * into o from public.booking_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'paid' then return; end if;
  if o.provider <> p_provider then raise exception 'Provider mismatch'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'Amount mismatch'; end if;
  update public.booking_orders set status = 'paid', provider_ref = p_ref, paid_at = now() where id = o.id;
  select * into b from public.bookings where id = o.booking_id for update;
  if b.status = 'awaiting_payment' and not b.sale_posted and o.total_cents = b.price_cents then
    update public.bookings set status = 'confirmed', paid_at = now(), sale_posted = true, updated_at = now() where id = b.id;
    perform public.post_journal('sale', 'booking-sale:' || b.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', b.price_cents),
      jsonb_build_object('account', 'organizer_payable', 'amount', -b.creator_net_cents, 'user', b.creator),
      jsonb_build_object('account', 'commission_revenue', 'amount', -(b.commission_cents - b.commission_vat_cents)),
      jsonb_build_object('account', 'vat_payable', 'amount', -b.commission_vat_cents)), 'Booking ' || b.id);
    insert into public.ledger_entries (payee_user, booking_id, kind, amount_cents, note)
    values (b.creator, b.id, 'sale', b.creator_net_cents, 'Booking: ' || b.title || ' (after commission)');
    perform public.notify(b.client, 'booking_update', null, 'booking', b.id, 'bk-paid-c:' || b.id);
    perform public.notify(b.creator, 'booking_update', null, 'booking', b.id, 'bk-paid:' || b.id);
  else
    -- Money for a booking that was cancelled (or already paid) in the meantime: it is owed back to the client.
    perform public.post_journal('adjustment', 'booking-late:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Late booking payment ' || o.id);
    update public.bookings set refund_due_cents = refund_due_cents + o.total_cents::integer, updated_at = now() where id = b.id;
    perform public.raise_exception_case('booking_refund_due', b.id::text, 'high', jsonb_build_object('booking', b.id, 'late_order', o.id, 'cents', o.total_cents));
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (null, 'booking.paid', 'booking', b.id, jsonb_build_object('order', o.id, 'cents', o.total_cents, 'late', b.status <> 'awaiting_payment'));
end $$;
revoke execute on function public.fulfill_booking_order(uuid, text, text, bigint) from public, anon, authenticated;

create or replace function public.close_booking_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('failed', 'cancelled', 'expired') then raise exception 'bad status'; end if;
  update public.booking_orders set status = p_status where id = p_order and status = 'pending';
end $$;
revoke execute on function public.close_booking_order(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- admin
create or replace function public.admin_resolve_booking(p_booking uuid, p_release boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.bookings; note text := left(btrim(coalesce(p_note, '')), 500);
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(note) < 3 then raise exception 'Say how this was resolved' using errcode = '22023'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.status <> 'disputed' then raise exception 'This booking has no open problem' using errcode = '22023'; end if;
  if p_release then
    update public.bookings set status = 'completed', completed_at = now(), updated_at = now() where id = b.id;
  else
    update public.bookings set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = note, refund_due_cents = b.price_cents, updated_at = now() where id = b.id;
    perform public.raise_exception_case('booking_refund_due', b.id::text, 'medium', jsonb_build_object('booking', b.id, 'cents', b.price_cents));
  end if;
  update public.reconciliation_exceptions set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = left(note, 300)
   where kind = 'booking_issue' and ref_key = b.id::text and status = 'open';
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), case when p_release then 'booking.released' else 'booking.refund_due' end, 'booking', b.id, jsonb_build_object('note', note));
  perform public.notify(b.client, 'booking_update', null, 'booking', b.id, 'bk-res-c:' || b.id || ':' || p_release);
  perform public.notify(b.creator, 'booking_update', null, 'booking', b.id, 'bk-res:' || b.id || ':' || p_release);
end $$;
revoke execute on function public.admin_resolve_booking(uuid, boolean, text) from public, anon;
grant execute on function public.admin_resolve_booking(uuid, boolean, text) to authenticated;

-- An admin has refunded the client at the provider; record it and reverse what the creator was owed.
create or replace function public.admin_mark_booking_refunded(p_booking uuid, p_ref text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.bookings; ref text := left(btrim(coalesce(p_ref, '')), 120); late integer;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(ref) < 4 then raise exception 'Enter the provider''s refund reference' using errcode = '22023'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.refund_due_cents <= 0 or b.refunded_at is not null then raise exception 'No refund is due on this booking' using errcode = '22023'; end if;
  late := b.refund_due_cents - case when b.sale_posted and b.status = 'cancelled' then b.price_cents else 0 end;
  if b.sale_posted and b.status = 'cancelled' then
    perform public.post_journal('refund', 'booking-refund:' || b.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', -b.price_cents),
      jsonb_build_object('account', 'organizer_payable', 'amount', b.creator_net_cents, 'user', b.creator),
      jsonb_build_object('account', 'commission_revenue', 'amount', b.commission_cents - b.commission_vat_cents),
      jsonb_build_object('account', 'vat_payable', 'amount', b.commission_vat_cents)), 'Booking refund ' || ref);
    insert into public.ledger_entries (payee_user, booking_id, kind, amount_cents, note)
    values (b.creator, b.id, 'refund', -b.creator_net_cents, 'Booking refunded to the client');
  end if;
  if late > 0 then
    perform public.post_journal('refund', 'booking-late-refund:' || b.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', -late),
      jsonb_build_object('account', 'refunds_payable', 'amount', late)), 'Late booking payment refunded ' || ref);
  end if;
  update public.bookings set refunded_at = now(), refund_ref = ref, updated_at = now() where id = b.id;
  update public.reconciliation_exceptions set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = 'Refunded ' || ref
   where kind = 'booking_refund_due' and ref_key = b.id::text and status = 'open';
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'booking.refunded', 'booking', b.id, jsonb_build_object('ref', ref, 'cents', b.refund_due_cents));
  perform public.notify(b.client, 'booking_update', null, 'booking', b.id, 'bk-ref:' || b.id);
end $$;
revoke execute on function public.admin_mark_booking_refunded(uuid, text) from public, anon;
grant execute on function public.admin_mark_booking_refunded(uuid, text) to authenticated;

-- ---------------------------------------------------------------- payouts: booking money joins the existing balance
-- Same as migration 28, plus: a booking's ledger rows (sale and any refund) count as settled once booking_settled() says
-- so, and are kept out of the ticket-only "reductions" term so a refunded, never-settled booking nets to zero.
create or replace function public.payout_balance(p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg public.platform_config; u uuid := case when p_org is null then auth.uid() end;
        gross bigint; settled bigint; booked bigint; reductions bigint; reductions_t bigint; paid bigint; pending bigint; disputed bigint; committed bigint;
begin
  if not public.can_view_finance(p_org, u) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config where id;
  select coalesce(sum(l.amount_cents), 0) into gross from public.ledger_entries l where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(l.amount_cents), 0) into settled from public.ledger_entries l join public.events e on e.id = l.event_id
   where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u
     and e.status <> 'cancelled' and coalesce(e.ends_at, e.starts_at + interval '6 hours') + make_interval(days => cfg.settlement_hold_days) <= now();
  select coalesce(sum(l.amount_cents), 0) into booked from public.ledger_entries l join public.bookings b on b.id = l.booking_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from u and public.booking_settled(b, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into reductions from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(l.amount_cents), 0) into reductions_t from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.booking_id is null and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(-l.amount_cents), 0) into paid from public.ledger_entries l where l.kind = 'payout' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(p.amount_cents), 0) into pending from public.payouts p where p.status in ('requested','approved') and p.organization_id is not distinct from p_org and p.user_id is not distinct from u;
  select coalesce(sum(d.amount_cents), 0) into disputed from public.disputes d join public.orders o on o.id = d.order_id join public.events e on e.id = o.event_id
   where d.status = 'open' and e.organization_id is not distinct from p_org and (p_org is not null or e.host = u);
  select coalesce(sum((public.refund_split(o, r.ticket_amount_cents, 0)->>'organizer')::bigint), 0) into committed
    from public.refunds r join public.orders o on o.id = r.order_id join public.events e on e.id = o.event_id
   where r.kind <> 'oversold' and r.status in ('requested','approved','processing','manual_required')
     and e.organization_id is not distinct from p_org and (p_org is not null or (e.organization_id is null and e.host = u));
  return jsonb_build_object('gross_sales_cents', gross, 'settled_sales_cents', settled + booked, 'refunds_and_chargebacks_cents', -reductions, 'paid_out_cents', paid,
    'pending_payout_cents', pending, 'open_disputes_cents', disputed, 'committed_refunds_cents', committed, 'balance_cents', gross + reductions - paid,
    'available_cents', greatest(0, settled + booked + reductions_t - paid - pending - disputed - committed), 'min_payout_cents', cfg.payout_min_cents, 'hold_days', cfg.settlement_hold_days);
end $$;

create or replace function public.payout_balance_for(p_org uuid, p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg public.platform_config; settled bigint; booked bigint; reductions_t bigint; paid bigint; pending bigint; disputed bigint; committed bigint;
begin
  select * into cfg from public.platform_config where id;
  select coalesce(sum(l.amount_cents), 0) into settled from public.ledger_entries l join public.events e on e.id = l.event_id
   where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user
     and e.status <> 'cancelled' and coalesce(e.ends_at, e.starts_at + interval '6 hours') + make_interval(days => cfg.settlement_hold_days) <= now();
  select coalesce(sum(l.amount_cents), 0) into booked from public.ledger_entries l join public.bookings b on b.id = l.booking_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user and public.booking_settled(b, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into reductions_t from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.booking_id is null and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user;
  select coalesce(sum(-l.amount_cents), 0) into paid from public.ledger_entries l where l.kind = 'payout' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user;
  select coalesce(sum(p.amount_cents), 0) into pending from public.payouts p where p.status in ('requested','approved') and p.organization_id is not distinct from p_org and p.user_id is not distinct from p_user;
  select coalesce(sum(d.amount_cents), 0) into disputed from public.disputes d join public.orders o on o.id = d.order_id join public.events e on e.id = o.event_id
   where d.status = 'open' and e.organization_id is not distinct from p_org and (p_org is not null or e.host = p_user);
  select coalesce(sum((public.refund_split(o, r.ticket_amount_cents, 0)->>'organizer')::bigint), 0) into committed
    from public.refunds r join public.orders o on o.id = r.order_id join public.events e on e.id = o.event_id
   where r.kind <> 'oversold' and r.status in ('requested','approved','processing','manual_required')
     and e.organization_id is not distinct from p_org and (p_org is not null or (e.organization_id is null and e.host = p_user));
  return jsonb_build_object('available_cents', settled + booked + reductions_t - paid - pending - disputed - committed, 'settled_sales_cents', settled + booked, 'paid_out_cents', paid,
                            'pending_payout_cents', pending, 'open_disputes_cents', disputed, 'committed_refunds_cents', committed);
end $$;
