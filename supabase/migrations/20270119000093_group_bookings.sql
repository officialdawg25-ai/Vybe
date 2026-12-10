-- Migration 93: the remaining network phases, approved by the owner.
--
--   Group bookings (split pay). While a booking waits for payment, the person who booked it may invite friends to cover
--   part of the price. Each share is at least R50; at most 10 shares. An invitee pays NOTHING until they accept their
--   share, and then only through the normal booking checkout, for exactly their own share. Nobody is ever charged for
--   someone else, and nothing is charged automatically.
--     * create_booking_order: the person who booked pays what is left after the shares; an invitee who accepted pays
--       their share. Without shares nothing changes (the person who booked pays the full price, as before).
--     * fulfill_booking_order: a payment that does not complete the price is held. It is recorded as money owed back
--       (platform_cash / refunds_payable) until the last payment arrives. The last payment confirms the booking and
--       posts the same sale entry as before, with the held money moved out of refunds_payable.
--     * If a booking with held payments is cancelled, declined or runs out of time (1 hour before it starts), everything
--       paid becomes a refund due, through the existing admin refund path (admin_mark_booking_refunded), and each payer
--       is told. admin_booking_payments lists who paid what so each payment is refunded at its provider.
--     NOT built: deposits (paying part now and the rest later). They need a written rule for what happens to a deposit
--     when the balance is never paid, which is a consumer-protection question for the owner and a lawyer.
--   Event outbox: ticket orders and tickets now also write events (order.paid, ticket.used, …).
--   Looking for, by meaning: "intent" and "plan" join what the existing, admin-started embedding batch embeds. An hourly
--   sweep suggests new public plans and open opportunities whose meaning is close to a live intent (same daily cap and
--   dedupe as the word match). Suggestions only.
--   Participation: scanned tickets count as plans attended.
-- Additive. Switch: group_bookings.

insert into public.feature_switches (key, note) values
  ('group_bookings', 'Invite friends to pay their own share of a booking')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- shares
create table if not exists public.booking_shares (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  member uuid not null references public.profiles(id) on delete cascade,
  cents integer not null check (cents between 5000 and 10000000),
  status text not null default 'invited' check (status in ('invited', 'accepted', 'declined', 'paid', 'removed')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  paid_at timestamptz,
  unique (booking_id, member)
);
create index if not exists booking_shares_member_idx on public.booking_shares (member, created_at desc);
alter table public.booking_shares enable row level security;
revoke all on public.booking_shares from anon, authenticated;
grant select on public.booking_shares to authenticated;
drop policy if exists booking_shares_read on public.booking_shares;
create policy booking_shares_read on public.booking_shares for select to authenticated
  using (member = (select auth.uid()) or exists (select 1 from public.bookings b where b.id = booking_id and (select auth.uid()) in (b.client, b.creator)) or public.is_admin());

alter table public.booking_orders add column if not exists share_id uuid references public.booking_shares(id) on delete restrict;
alter table public.booking_orders add column if not exists held boolean not null default false;  -- paid before the booking was fully paid
grant select (share_id) on public.booking_orders to authenticated;

-- Invitees can open the booking they were asked to share (read only; every change still goes through the functions).
create or replace function public.booking_share_member(p_booking uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.booking_shares s where s.booking_id = p_booking and s.member = auth.uid() and s.status in ('invited', 'accepted', 'paid')) $$;
revoke execute on function public.booking_share_member(uuid) from public, anon;
grant execute on function public.booking_share_member(uuid) to authenticated;
drop policy if exists bookings_read_share on public.bookings;
create policy bookings_read_share on public.bookings for select to authenticated using (public.booking_share_member(id));

-- What is still owed by the person who booked, and what has been paid so far.
create or replace function public.booking_money(p_booking uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'price', b.price_cents,
    'paid', coalesce((select sum(o.total_cents) from public.booking_orders o where o.booking_id = b.id and o.status = 'paid'), 0),
    'shares', coalesce((select sum(s.cents) from public.booking_shares s where s.booking_id = b.id and s.status in ('invited', 'accepted', 'paid')), 0),
    'client_paid', coalesce((select sum(o.total_cents) from public.booking_orders o where o.booking_id = b.id and o.status = 'paid' and o.share_id is null), 0))
  from public.bookings b where b.id = p_booking $$;
revoke execute on function public.booking_money(uuid) from public, anon, authenticated;

create or replace function public.booking_split_view(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; m jsonb;
begin
  select * into b from public.bookings where id = p_booking;
  if b.id is null or not (me in (b.client, b.creator) or public.booking_share_member(b.id) or public.is_admin()) then return null; end if;
  m := public.booking_money(b.id);
  return m || jsonb_build_object(
    'enabled', public.feature_on('group_bookings'),
    'client_due', greatest(coalesce(b.price_cents, 0) - (m->>'shares')::bigint - (m->>'client_paid')::bigint, 0),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'member', s.member, 'username', p.username, 'name', coalesce(nullif(p.display_name, ''), p.username),
                        'avatar_path', p.avatar_path, 'cents', s.cents, 'status', s.status) order by s.created_at)
                      from public.booking_shares s join public.profiles p on p.id = s.member
                     where s.booking_id = b.id and s.status <> 'removed' and (me in (b.client, b.creator) or s.member = me or public.is_admin())), '[]'));
end $$;
revoke execute on function public.booking_split_view(uuid) from public, anon;
grant execute on function public.booking_split_view(uuid) to authenticated;

-- The person who booked invites friends, each for a fixed share. Only while the booking waits for payment.
create or replace function public.booking_share_invite(p_booking uuid, p_member uuid, p_cents integer) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; m jsonb; sid uuid; left_after bigint;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('group_bookings') then raise exception 'This is switched off for now.'; end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null or b.client is distinct from me then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.status <> 'awaiting_payment' then raise exception 'You can split a booking once it is accepted and before it is paid' using errcode = '22023'; end if;
  if p_member = me or p_member = b.creator then raise exception 'Choose a friend to share with' using errcode = '22023'; end if;
  if not public.are_friends(me, p_member) or public.is_blocked(me, p_member) then raise exception 'You can only share with friends' using errcode = '22023'; end if;
  if p_cents is null or p_cents < 5000 then raise exception 'Each share must be at least R50' using errcode = '22023'; end if;
  if (select count(*) from public.booking_shares where booking_id = b.id and status in ('invited', 'accepted', 'paid')) >= 10 then
    raise exception 'Up to 10 people can share one booking' using errcode = '22023';
  end if;
  m := public.booking_money(b.id);
  left_after := b.price_cents - (m->>'shares')::bigint - (m->>'client_paid')::bigint - p_cents;
  if left_after < 0 or (left_after > 0 and left_after < 5000) then
    raise exception 'That share is too big: what is left for you must be nothing or at least R50' using errcode = '22023';
  end if;
  insert into public.booking_shares (booking_id, member, cents) values (b.id, p_member, p_cents)
  on conflict (booking_id, member) do update set cents = excluded.cents, status = 'invited', responded_at = null, created_at = now()
    where public.booking_shares.status in ('declined', 'removed')
  returning id into sid;
  if sid is null then raise exception 'They are already sharing this booking' using errcode = '22023'; end if;
  perform public.notify(p_member, 'booking_share', me, 'booking', b.id, 'bk-share:' || sid);
  return sid;
end $$;
revoke execute on function public.booking_share_invite(uuid, uuid, integer) from public, anon;
grant execute on function public.booking_share_invite(uuid, uuid, integer) to authenticated;

-- The invitee says yes or no. Saying yes is what allows them to pay; nothing is charged here.
create or replace function public.booking_share_respond(p_share uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.booking_shares; b public.bookings;
begin
  select * into s from public.booking_shares where id = p_share for update;
  if s.id is null or s.member is distinct from me then raise exception 'Not found' using errcode = '42501'; end if;
  select * into b from public.bookings where id = s.booking_id;
  if p_accept then
    if s.status <> 'invited' then raise exception 'This share has already been answered' using errcode = '22023'; end if;
    if b.status <> 'awaiting_payment' then raise exception 'This booking is no longer waiting for payment' using errcode = '22023'; end if;
    update public.booking_shares set status = 'accepted', responded_at = now() where id = s.id;
  else
    if s.status not in ('invited', 'accepted') then raise exception 'This share can no longer be declined' using errcode = '22023'; end if;
    update public.booking_shares set status = 'declined', responded_at = now() where id = s.id;
    update public.booking_orders set status = 'cancelled' where share_id = s.id and status = 'pending';
  end if;
  perform public.notify(b.client, 'booking_share', me, 'booking', b.id, 'bk-share-r:' || s.id || ':' || p_accept);
end $$;
revoke execute on function public.booking_share_respond(uuid, boolean) from public, anon;
grant execute on function public.booking_share_respond(uuid, boolean) to authenticated;

-- The person who booked takes back a share nobody has paid yet.
create or replace function public.booking_share_remove(p_share uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.booking_shares; b public.bookings;
begin
  select * into s from public.booking_shares where id = p_share for update;
  select * into b from public.bookings where id = s.booking_id;
  if s.id is null or b.client is distinct from me then raise exception 'Not found' using errcode = '42501'; end if;
  if s.status = 'paid' then raise exception 'This share is already paid' using errcode = '22023'; end if;
  update public.booking_shares set status = 'removed', responded_at = now() where id = s.id;
  update public.booking_orders set status = 'cancelled' where share_id = s.id and status = 'pending';
end $$;
revoke execute on function public.booking_share_remove(uuid) from public, anon;
grant execute on function public.booking_share_remove(uuid) to authenticated;

-- ---------------------------------------------------------------- payment (same signatures as migration 49)
create or replace function public.create_booking_order(p_booking uuid, p_provider text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.bookings; o public.booking_orders; recent integer; s public.booking_shares; m jsonb; due bigint;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_provider not in ('payfast', 'ozow') then raise exception 'Choose PayFast or Ozow' using errcode = '22023'; end if;
  select * into o from public.booking_orders where buyer = me and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'booking_id', o.booking_id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at); end if;
  select * into b from public.bookings where id = p_booking for update;
  if b.id is null then raise exception 'Booking not found' using errcode = '42501'; end if;
  if b.client is distinct from me then
    select * into s from public.booking_shares where booking_id = b.id and member = me;
    if s.id is null then raise exception 'Booking not found' using errcode = '42501'; end if;
    if s.status = 'paid' then raise exception 'Your share is already paid' using errcode = '22023'; end if;
    if s.status <> 'accepted' then raise exception 'Accept your share first' using errcode = '22023'; end if;
  end if;
  if b.status <> 'awaiting_payment' then raise exception 'This booking is not waiting for payment' using errcode = '22023'; end if;
  if b.starts_at < now() + interval '1 hour' then raise exception 'This booking is too soon to pay for; ask the creator to arrange a new time' using errcode = '22023'; end if;
  select count(*) into recent from public.booking_orders where buyer = me and created_at > now() - interval '1 hour';
  if recent >= 8 then raise exception 'Too many attempts. Please wait a while.' using errcode = '22023'; end if;
  if s.id is not null then
    due := s.cents;
  else
    m := public.booking_money(b.id);
    due := b.price_cents - (m->>'shares')::bigint - (m->>'client_paid')::bigint;
    if due <= 0 then raise exception 'Your part is covered by the shares; nothing for you to pay' using errcode = '22023'; end if;
  end if;
  update public.booking_orders set status = 'cancelled' where booking_id = b.id and buyer = me and status = 'pending';
  insert into public.booking_orders (buyer, booking_id, total_cents, provider, idempotency_key, expires_at, share_id)
  values (me, b.id, due, p_provider, p_idem, now() + interval '30 minutes', s.id) returning * into o;
  return jsonb_build_object('id', o.id, 'booking_id', b.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at);
end $$;
revoke execute on function public.create_booking_order(uuid, text, text) from public, anon;
grant execute on function public.create_booking_order(uuid, text, text) to authenticated;

-- Service role only (payment webhooks, after verifying the provider's notification).
create or replace function public.fulfill_booking_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.booking_orders; b public.bookings; v_paid bigint; v_held bigint;
begin
  select * into o from public.booking_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'paid' then return; end if;
  if o.provider <> p_provider then raise exception 'Provider mismatch'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'Amount mismatch'; end if;
  select * into b from public.bookings where id = o.booking_id for update;
  update public.booking_orders set status = 'paid', provider_ref = p_ref, paid_at = now() where id = o.id;
  -- Earlier payments on this booking that are being held, and everything paid now.
  select coalesce(sum(total_cents) filter (where held), 0), coalesce(sum(total_cents), 0) into v_held, v_paid
    from public.booking_orders where booking_id = b.id and status = 'paid' and (held or id = o.id);
  if b.status = 'awaiting_payment' and not b.sale_posted and v_paid = b.price_cents then
    update public.bookings set status = 'confirmed', paid_at = now(), sale_posted = true, updated_at = now() where id = b.id;
    update public.booking_orders set held = false where booking_id = b.id and held;
    if o.share_id is not null then update public.booking_shares set status = 'paid', paid_at = now() where id = o.share_id; end if;
    perform public.post_journal('sale', 'booking-sale:' || b.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', v_held),
      jsonb_build_object('account', 'organizer_payable', 'amount', -b.creator_net_cents, 'user', b.creator),
      jsonb_build_object('account', 'commission_revenue', 'amount', -(b.commission_cents - b.commission_vat_cents)),
      jsonb_build_object('account', 'vat_payable', 'amount', -b.commission_vat_cents)), 'Booking ' || b.id);
    insert into public.ledger_entries (payee_user, booking_id, kind, amount_cents, note)
    values (b.creator, b.id, 'sale', b.creator_net_cents, 'Booking: ' || b.title || ' (after commission)');
    perform public.notify(b.client, 'booking_update', null, 'booking', b.id, 'bk-paid-c:' || b.id);
    perform public.notify(b.creator, 'booking_update', null, 'booking', b.id, 'bk-paid:' || b.id);
    perform public.notify(s.member, 'booking_update', null, 'booking', b.id, 'bk-paid-s:' || b.id)
       from public.booking_shares s where s.booking_id = b.id and s.status = 'paid' and s.member <> b.client;
  elsif b.status = 'awaiting_payment' and not b.sale_posted and v_paid < b.price_cents then
    -- Part of a split booking: held, and owed back until the rest is paid.
    update public.booking_orders set held = true where id = o.id;
    if o.share_id is not null then update public.booking_shares set status = 'paid', paid_at = now() where id = o.share_id; end if;
    perform public.post_journal('adjustment', 'booking-held:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Booking share held ' || o.id);
    perform public.notify(b.client, 'booking_update', null, 'booking', b.id, 'bk-part:' || o.id);
  else
    -- Money for a booking that was cancelled, already paid, or paid more than once in the meantime: owed back.
    perform public.post_journal('adjustment', 'booking-late:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Late booking payment ' || o.id);
    update public.bookings set refund_due_cents = refund_due_cents + o.total_cents::integer, updated_at = now() where id = b.id;
    perform public.raise_exception_case('booking_refund_due', b.id::text, 'high', jsonb_build_object('booking', b.id, 'late_order', o.id, 'cents', o.total_cents));
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (null, 'booking.paid', 'booking', b.id, jsonb_build_object('order', o.id, 'cents', o.total_cents, 'share', o.share_id, 'late', b.status <> 'awaiting_payment'));
end $$;
revoke execute on function public.fulfill_booking_order(uuid, text, text, bigint) from public, anon, authenticated;

-- A booking that ends before it was fully paid: what was held becomes a refund due (admin_mark_booking_refunded pays it
-- out of refunds_payable, where it already sits), and the people who paid are told.
create or replace function public.trg_booking_release_held() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_held bigint;
begin
  if old.status = 'awaiting_payment' and new.status in ('cancelled', 'declined') and not new.sale_posted then
    select coalesce(sum(total_cents), 0) into v_held from public.booking_orders where booking_id = new.id and status = 'paid' and held;
    if v_held > 0 then
      update public.booking_orders set held = false where booking_id = new.id and held;
      new.refund_due_cents := new.refund_due_cents + v_held::integer;
      perform public.raise_exception_case('booking_refund_due', new.id::text, 'high', jsonb_build_object('booking', new.id, 'cents', v_held, 'split', true));
      perform public.notify(o.buyer, 'booking_update', null, 'booking', new.id, 'bk-split-refund:' || new.id || ':' || o.buyer)
        from (select distinct buyer from public.booking_orders where booking_id = new.id and status = 'paid') o;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_booking_release_held() from public, anon, authenticated;
drop trigger if exists booking_release_held on public.bookings;
create trigger booking_release_held before update of status on public.bookings for each row execute function public.trg_booking_release_held();

-- Split bookings still short an hour before they start are cancelled (and refunded as above).
create or replace function public.booking_shares_expire() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.bookings b set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Not fully paid in time', updated_at = now()
   where b.status = 'awaiting_payment' and b.starts_at < now() + interval '1 hour'
     and exists (select 1 from public.booking_shares s where s.booking_id = b.id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.booking_shares_expire() from public, anon, authenticated;

-- Who paid what on a booking, so an admin can refund each payment at its provider.
create or replace function public.admin_booking_payments(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('order', o.id, 'buyer', o.buyer, 'username', p.username, 'cents', o.total_cents,
           'provider', o.provider, 'provider_ref', o.provider_ref, 'paid_at', o.paid_at, 'share', o.share_id) order by o.paid_at)
    from public.booking_orders o join public.profiles p on p.id = o.buyer where o.booking_id = p_booking and o.status = 'paid'), '[]');
end $$;
revoke execute on function public.admin_booking_payments(uuid) from public, anon;
grant execute on function public.admin_booking_payments(uuid) to authenticated;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message', 'moderation', 'account_status', 'appeal_update', 'post_ripple', 'post_update',
   'idea_chosen', 'post_outcome', 'post_milestone', 'collab_invite', 'collab_accepted',
   'plan_decision', 'plan_task', 'verification_update', 'discussion_invite', 'intent_match', 'booking_share'));

-- ---------------------------------------------------------------- outbox: ticket orders and tickets
create or replace function public.trg_domain_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text := TG_ARGV[0]; st text; old_st text; d jsonb := '{}';
begin
  st := to_jsonb(new) ->> 'status';
  if TG_OP = 'UPDATE' then
    old_st := to_jsonb(old) ->> 'status';
    if st is not distinct from old_st then return new; end if;
  end if;
  if k = 'booking' then d := jsonb_build_object('client', new.client, 'creator', new.creator, 'from', old_st);
  elsif k = 'application' then d := jsonb_build_object('opportunity', new.opportunity_id, 'applicant', new.applicant, 'from', old_st);
  elsif k = 'opportunity' then d := jsonb_build_object('created_by', new.created_by, 'from', old_st);
  elsif k = 'plan' then d := jsonb_build_object('host', new.host, 'from', old_st);
  elsif k = 'order' then d := jsonb_build_object('buyer', new.buyer, 'event', new.event_id, 'from', old_st);
  elsif k = 'ticket' then d := jsonb_build_object('owner', new.owner, 'event', new.event_id, 'from', old_st);
  end if;
  insert into public.domain_events (kind, subject_kind, subject_id, actor, data)
  values (k || '.' || coalesce(st, 'created'), k, new.id, auth.uid(), d);
  return new;
end $$;
revoke execute on function public.trg_domain_event() from public, anon, authenticated;
drop trigger if exists domain_event on public.orders;
create trigger domain_event after insert or update of status on public.orders for each row execute function public.trg_domain_event('order');
drop trigger if exists domain_event on public.tickets;
create trigger domain_event after insert or update of status on public.tickets for each row execute function public.trg_domain_event('ticket');

-- ---------------------------------------------------------------- looking for, by meaning
alter table public.ai_embeddings drop constraint if exists ai_embeddings_kind_check;
alter table public.ai_embeddings add constraint ai_embeddings_kind_check check (kind in ('profile', 'community', 'opportunity', 'intent', 'plan'));
create or replace function public.ai_embed_source() returns table (kind text, id uuid, body text)
language sql stable security definer set search_path = '' as $$
  select 'profile', p.id, left(concat_ws('. ', nullif(p.display_name, ''), nullif(p.bio, ''), nullif(array_to_string(p.interests, ', '), '')), 800)
    from public.profiles p where coalesce(btrim(p.bio), '') <> '' or cardinality(coalesce(p.interests, '{}')) > 0
  union all
  select 'community', c.id, left(concat_ws('. ', c.name, nullif(c.description, ''), nullif(array_to_string(c.topics, ', '), '')), 800)
    from public.communities c where c.visibility = 'public'
  union all
  select 'opportunity', o.id, left(concat_ws('. ', o.title, o.kind, nullif(array_to_string(o.disciplines, ', '), ''), nullif(o.description, ''), nullif(o.city, '')), 800)
    from public.opportunities o where o.status = 'open'
  union all
  -- live "looking for" alerts (private: only ever compared with public things, never shown to anyone else)
  select 'intent', t.id, left(t.what, 120) from public.intents t where t.expires_at > now() and public.feature_on('intents')
  union all
  select 'plan', e.id, left(concat_ws('. ', e.title, nullif(e.description, ''), nullif(e.venue, ''), nullif(e.city, '')), 800)
    from public.events e where e.visibility = 'public' and e.status = 'active' and e.starts_at > now() $$;
revoke execute on function public.ai_embed_source() from public, anon, authenticated;

-- Hourly: new public plans and open public opportunities close in meaning to a live intent, created in the last day.
create or replace function public.intents_semantic_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare i record; m record; n integer := 0;
begin
  if not public.feature_on('intents') then return 0; end if;
  for i in select t.*, e.vec from public.intents t join public.ai_embeddings e on e.kind = 'intent' and e.id = t.id
           where t.expires_at > now() and (t.last_matched_at is null or t.last_matched_at < now() - interval '1 day' or t.matches < 3) loop
    for m in
      select x.kind, x.id, x.owner, x.etype from (
        select 'plan' kind, ev.id, ev.host owner, 'event' etype, ev.city place, ae.vec from public.events ev join public.ai_embeddings ae on ae.kind = 'plan' and ae.id = ev.id
         where ev.created_at > now() - interval '1 day' and ev.visibility = 'public' and ev.status = 'active' and ev.starts_at > now()
        union all
        select 'opportunity', o.id, o.created_by, 'opportunity', o.city, ae.vec from public.opportunities o join public.ai_embeddings ae on ae.kind = 'opportunity' and ae.id = o.id
         where o.created_at > now() - interval '1 day' and o.status = 'open' and o.visibility = 'public') x
      where x.kind = any (i.kinds) and x.owner <> i.user_id and not public.is_blocked(i.user_id, x.owner)
        and (i.city is null or x.place ilike i.city) and public.ai_cosine(i.vec, x.vec) > 0.6
        and not exists (select 1 from public.notifications nn where nn.user_id = i.user_id and nn.type = 'intent_match' and nn.entity_id = x.id)
      order by public.ai_cosine(i.vec, x.vec) desc limit 3 loop
      perform public.notify(i.user_id, 'intent_match', m.owner, m.etype, m.id, 'intent:' || i.id || ':' || m.id);
      update public.intents set matches = case when last_matched_at < now() - interval '1 day' then 1 else matches + 1 end, last_matched_at = now() where id = i.id;
      n := n + 1;
    end loop;
  end loop;
  return n;
end $$;
revoke execute on function public.intents_semantic_sweep() from public, anon, authenticated;

-- ---------------------------------------------------------------- participation: scanned tickets
create or replace function public.participation_facts(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('participation') or not public.can_see_section(p_user, 'participation') then return null; end if;
  return jsonb_build_object(
    'plans_attended', (select count(distinct ev.id) from public.events ev
                        where ev.status = 'active' and ev.starts_at < now() and ev.host <> p_user
                          and (exists (select 1 from public.event_rsvps r where r.event_id = ev.id and r.user_id = p_user and r.status = 'going')
                               or exists (select 1 from public.tickets t where t.event_id = ev.id and t.owner = p_user and (t.status = 'used' or t.entries > 0)))),
    'plans_hosted', (select count(*) from public.events ev where ev.host = p_user and ev.status = 'active' and ev.starts_at < now()),
    'bookings_delivered', (select count(*) from public.bookings b where b.creator = p_user and b.status = 'completed'),
    'bookings_made', (select count(*) from public.bookings b where b.client = p_user and b.status = 'completed'),
    'opportunities_won', (select count(*) from public.opportunity_applications a where a.applicant = p_user and a.status = 'accepted'),
    'audience', public.section_audience(p_user, 'participation'));
end $$;
revoke execute on function public.participation_facts(uuid) from public, anon;
grant execute on function public.participation_facts(uuid) to authenticated;

-- ---------------------------------------------------------------- schedules
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('vybe-booking-shares', 'vybe-intents-semantic');
    perform cron.schedule('vybe-booking-shares', '*/10 * * * *', 'select public.booking_shares_expire()');
    perform cron.schedule('vybe-intents-semantic', '17 * * * *', 'select public.intents_semantic_sweep()');
  end if;
end $$;
