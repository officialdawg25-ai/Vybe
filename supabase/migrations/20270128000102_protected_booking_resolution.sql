-- 102: VYBE Protected Booking, phases 5-6: the Resolution Centre (disputes, rulings, appeals), deadlines, and fraud rules.
--
-- PRINCIPLES. Disputed money is only ever moved by a ruling of a person who is independent of the booking, after both sides had time
-- to answer, and not before an appeal window has closed. A missed deadline never releases money: silence opens a dispute, it does not
-- settle one. High-value bookings need a SECOND, different reviewer to agree. An appeal goes to reviewers who have not seen the case,
-- is allowed once, and its ruling is final. Every step is written to the append-only audit trail; every ruling states its reasoning.
-- Staffing: reviewers are accounts with the staff role dispute_reviewer (or admin). If there are not enough independent reviewers
-- the case waits (and an exception case is raised after five days); nothing is decided by default.
-- Additive. Rollback: drop the two trigger/column sets and functions listed below.

alter table public.platform_config add column if not exists booking_appeal_hours integer not null default 72 check (booking_appeal_hours between 1 and 336);

alter table public.booking_disputes add column if not exists assigned_to uuid references public.profiles(id) on delete set null;
alter table public.booking_disputes add column if not exists assigned_at timestamptz;
alter table public.booking_disputes add column if not exists appeal_count integer not null default 0 check (appeal_count between 0 and 1);
alter table public.booking_disputes add column if not exists ruling jsonb;
create index if not exists booking_disputes_assigned_idx on public.booking_disputes (assigned_to) where assigned_to is not null;

create table if not exists public.dispute_reviews (
  id bigint generated always as identity primary key,
  dispute_id uuid not null references public.booking_disputes(id) on delete restrict,
  reviewer uuid not null references public.profiles(id) on delete restrict,
  stage text not null check (stage in ('first', 'second', 'appeal', 'appeal_second')),
  outcome text not null check (outcome in ('artist_paid', 'client_refunded', 'split', 'rejected')),
  artist_cents bigint not null default 0 check (artist_cents >= 0),
  refund_cents bigint not null default 0 check (refund_cents >= 0),
  fee_refund_cents bigint not null default 0 check (fee_refund_cents >= 0),
  reasoning text not null check (char_length(reasoning) between 30 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists dispute_reviews_dispute_idx on public.dispute_reviews (dispute_id, id);
create index if not exists dispute_reviews_reviewer_idx on public.dispute_reviews (reviewer);
drop trigger if exists dispute_reviews_immutable on public.dispute_reviews;
create trigger dispute_reviews_immutable before update or delete on public.dispute_reviews for each row execute function public.trg_booking_immutable();
alter table public.dispute_reviews enable row level security;
drop policy if exists dispute_reviews_read on public.dispute_reviews;
create policy dispute_reviews_read on public.dispute_reviews for select to authenticated
  using (exists (select 1 from public.booking_disputes d where d.id = dispute_id and public.can_read_booking_record(d.booking_id)));
revoke all on public.dispute_reviews from anon, authenticated;
grant select on public.dispute_reviews to authenticated;

-- ------------------------------------------------------------------------------------------------------------- reviewers
-- A reviewer must have no stake in the booking: not the client, not on the artist's side (member or representative), not a witness
-- or the person who invited one.
create or replace function public.reviewer_has_conflict(p_booking uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.artist_bookings b where b.id = p_booking and (b.client = p_user
           or exists (select 1 from public.organization_members m where m.organization_id = b.artist_org and m.user_id = p_user)
           or exists (select 1 from public.artist_representatives r where r.organization_id = b.artist_org and r.user_id = p_user)))
      or exists (select 1 from public.booking_witnesses w where w.booking_id = p_booking and (w.user_id = p_user or w.invited_by = p_user));
$$;
revoke execute on function public.reviewer_has_conflict(uuid, uuid) from public, anon, authenticated;

create or replace function public.claim_dispute(p_dispute uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes;
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into d from public.booking_disputes where id = p_dispute for update;
  if not found then raise exception 'Dispute not found'; end if;
  if d.status not in ('open', 'appealed') or d.assigned_to is not null then raise exception 'This dispute is not waiting for a reviewer'; end if;
  if public.reviewer_has_conflict(d.booking_id, auth.uid()) then raise exception 'You are connected to this booking and cannot review it'; end if;
  if exists (select 1 from public.dispute_reviews r where r.dispute_id = d.id and r.reviewer = auth.uid()) then raise exception 'You already reviewed an earlier stage of this dispute'; end if;
  update public.booking_disputes set status = 'in_review', assigned_to = auth.uid(), assigned_at = now() where id = d.id;
  perform public.booking_log(d.booking_id, 'dispute_claimed', jsonb_build_object('dispute', d.id, 'stage', case when d.appeal_count > 0 then 'appeal' else 'first' end));
  perform public.booking_notify(d.booking_id, 'artist_booking_dispute', 'bk-claim:' || d.id || ':' || d.appeal_count);
end $$;

-- The reviewer proposes how the held money is divided. Everything held must be accounted for. High-value bookings then wait for a
-- second reviewer; otherwise the ruling stands and the appeal window starts.
create or replace function public.propose_ruling(p_dispute uuid, p_artist_cents bigint, p_refund_cents bigint, p_fee_refund_cents bigint, p_reasoning text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes; b public.artist_bookings; cfg public.platform_config; v_outcome text; v_stage text; both_heard boolean; needs_second boolean; rl jsonb;
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into d from public.booking_disputes where id = p_dispute for update;
  if not found then raise exception 'Dispute not found'; end if;
  if d.status <> 'in_review' or d.assigned_to is distinct from auth.uid() then raise exception 'This dispute is not assigned to you'; end if;
  if d.ruling is not null then raise exception 'A ruling is already waiting for a second reviewer'; end if;
  select * into b from public.artist_bookings where id = d.booking_id for update;
  select * into cfg from public.platform_config where id;
  if public.reviewer_has_conflict(d.booking_id, auth.uid()) then raise exception 'You are connected to this booking and cannot review it'; end if;
  if char_length(btrim(coalesce(p_reasoning, ''))) < 30 then raise exception 'Give your reasoning (at least a couple of sentences). Both sides will read it.'; end if;
  if p_artist_cents < 0 or p_refund_cents < 0 or p_fee_refund_cents < 0 then raise exception 'Amounts cannot be negative'; end if;
  if p_artist_cents + p_refund_cents <> b.held_cents then raise exception 'The ruling must divide exactly what is held (% cents)', b.held_cents; end if;
  if p_fee_refund_cents > b.held_fee_cents then raise exception 'The booking fee refund cannot exceed the fee paid (% cents)', b.held_fee_cents; end if;
  -- both sides must have been heard, or the response window must have passed
  select (exists (select 1 from public.dispute_statements s where s.dispute_id = d.id and s.party = 'artist')
          and exists (select 1 from public.dispute_statements s where s.dispute_id = d.id and s.party = 'client')) into both_heard;
  if d.appeal_count = 0 and not both_heard and now() < coalesce(d.response_due_at, now()) then raise exception 'Both sides have until the response deadline to answer'; end if;
  v_outcome := case when p_refund_cents = 0 then 'artist_paid' when p_artist_cents = 0 then 'client_refunded' else 'split' end;
  v_stage := case when d.appeal_count > 0 then 'appeal' else 'first' end;
  insert into public.dispute_reviews (dispute_id, reviewer, stage, outcome, artist_cents, refund_cents, fee_refund_cents, reasoning)
  values (d.id, auth.uid(), v_stage, v_outcome, p_artist_cents, p_refund_cents, p_fee_refund_cents, left(btrim(p_reasoning), 4000));
  needs_second := b.fee_cents >= cfg.booking_high_value_cents;
  rl := jsonb_build_object('artist_cents', p_artist_cents, 'refund_cents', p_refund_cents, 'fee_refund_cents', p_fee_refund_cents, 'outcome', v_outcome,
                               'reasoning', left(btrim(p_reasoning), 4000), 'proposed_by', auth.uid(), 'needs_second', needs_second);
  if needs_second then
    update public.booking_disputes set ruling = rl where id = d.id;
    perform public.booking_log(d.booking_id, 'ruling_proposed', jsonb_build_object('dispute', d.id, 'needs_second_reviewer', true));
  else
    update public.booking_disputes set ruling = rl, status = 'ruled', ruled_at = now(),
           appeal_until = case when d.appeal_count > 0 then now() else now() + make_interval(hours => cfg.booking_appeal_hours) end where id = d.id;
    perform public.booking_log(d.booking_id, 'ruled', jsonb_build_object('dispute', d.id, 'outcome', v_outcome, 'stage', v_stage));
    perform public.booking_notify(d.booking_id, 'artist_booking_dispute', 'bk-rule:' || d.id || ':' || d.appeal_count);
  end if;
  return rl;
end $$;

-- A second, different, unconnected reviewer agrees (the ruling stands) or disagrees (the case returns to the queue).
create or replace function public.confirm_ruling(p_dispute uuid, p_agree boolean, p_reasoning text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes; cfg public.platform_config; r jsonb; stage text;
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into d from public.booking_disputes where id = p_dispute for update;
  if not found then raise exception 'Dispute not found'; end if;
  if d.status <> 'in_review' or d.ruling is null or not coalesce((d.ruling->>'needs_second')::boolean, false) then raise exception 'This dispute is not waiting for a second reviewer'; end if;
  if public.reviewer_has_conflict(d.booking_id, auth.uid()) then raise exception 'You are connected to this booking and cannot review it'; end if;
  if exists (select 1 from public.dispute_reviews x where x.dispute_id = d.id and x.reviewer = auth.uid()) then raise exception 'A different reviewer must confirm this ruling'; end if;
  if char_length(btrim(coalesce(p_reasoning, ''))) < 30 then raise exception 'Give your reasoning (at least a couple of sentences)'; end if;
  select * into cfg from public.platform_config where id;
  r := d.ruling;
  stage := case when d.appeal_count > 0 then 'appeal_second' else 'second' end;
  if p_agree then
    insert into public.dispute_reviews (dispute_id, reviewer, stage, outcome, artist_cents, refund_cents, fee_refund_cents, reasoning)
    values (d.id, auth.uid(), stage, r->>'outcome', (r->>'artist_cents')::bigint, (r->>'refund_cents')::bigint, (r->>'fee_refund_cents')::bigint, left(btrim(p_reasoning), 4000));
    update public.booking_disputes set status = 'ruled', ruled_at = now(),
           ruling = r || jsonb_build_object('confirmed_by', auth.uid()),
           appeal_until = case when d.appeal_count > 0 then now() else now() + make_interval(hours => cfg.booking_appeal_hours) end where id = d.id;
    perform public.booking_log(d.booking_id, 'ruled', jsonb_build_object('dispute', d.id, 'outcome', r->>'outcome', 'stage', stage));
    perform public.booking_notify(d.booking_id, 'artist_booking_dispute', 'bk-rule:' || d.id || ':' || d.appeal_count);
  else
    insert into public.dispute_reviews (dispute_id, reviewer, stage, outcome, reasoning) values (d.id, auth.uid(), stage, 'rejected', left(btrim(p_reasoning), 4000));
    update public.booking_disputes set status = case when d.appeal_count > 0 then 'appealed' else 'open' end, assigned_to = null, assigned_at = null, ruling = null where id = d.id;
    perform public.booking_log(d.booking_id, 'ruling_rejected_by_second_reviewer', jsonb_build_object('dispute', d.id));
  end if;
end $$;

-- One appeal, by either party, inside the window. It goes to reviewers who have not touched the case; the appeal ruling is final.
create or replace function public.appeal_dispute(p_dispute uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes; who text;
begin
  select * into d from public.booking_disputes where id = p_dispute for update;
  if not found then raise exception 'Dispute not found'; end if;
  who := public.booking_party(d.booking_id);
  if who is null then raise exception 'Dispute not found'; end if;
  if d.status <> 'ruled' or d.appeal_count >= 1 or d.appeal_until is null or d.appeal_until <= now() then raise exception 'This ruling can no longer be appealed'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 20 then raise exception 'Explain why the ruling should be looked at again'; end if;
  insert into public.dispute_statements (dispute_id, author, party, body) values (d.id, auth.uid(), who, left('APPEAL: ' || btrim(p_reason), 4000));
  update public.booking_disputes set status = 'appealed', appeal_count = 1, assigned_to = null, assigned_at = null, ruling = null, appeal_until = null where id = d.id;
  perform public.booking_log(d.booking_id, 'dispute_appealed', jsonb_build_object('dispute', d.id, 'by', who));
  perform public.booking_notify(d.booking_id, 'artist_booking_dispute', 'bk-appeal:' || d.id);
end $$;

-- Moves the money once the appeal window has closed. Internal; the sweep and reviewers reach it.
create or replace function public.execute_ruling_internal(p_dispute uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes; b public.artist_bookings; r jsonb;
begin
  select * into d from public.booking_disputes where id = p_dispute for update;
  if not found or d.status <> 'ruled' or d.appeal_until is null or d.appeal_until > now() or d.ruling is null then return false; end if;
  select * into b from public.artist_bookings where id = d.booking_id for update;
  r := d.ruling;
  if (r->>'artist_cents')::bigint + (r->>'refund_cents')::bigint <> b.held_cents or (r->>'fee_refund_cents')::bigint > b.held_fee_cents then
    perform public.raise_exception_case('booking_ruling_mismatch', d.id::text, 'high', jsonb_build_object('booking', b.id, 'held_cents', b.held_cents));
    return false;
  end if;
  perform public.settle_booking(b.id, (r->>'artist_cents')::bigint, (r->>'refund_cents')::bigint, (r->>'fee_refund_cents')::bigint, 'dispute_ruling',
                                left('Ruling: ' || (r->>'reasoning'), 900), (r->>'proposed_by')::uuid);
  update public.booking_disputes set status = 'executed', executed_at = now() where id = d.id;
  perform public.booking_log(b.id, 'ruling_executed', jsonb_build_object('dispute', d.id, 'outcome', r->>'outcome'));
  return true;
end $$;
revoke execute on function public.execute_ruling_internal(uuid) from public, anon, authenticated;

create or replace function public.execute_ruling(p_dispute uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  return public.execute_ruling_internal(p_dispute);
end $$;

-- ----------------------------------------------------------------------------------------------------------------- risk
insert into public.risk_rules (key, description, threshold, window_minutes, action) values
  ('booking_repeat_pair', 'The same client and artist account agreed several bookings within the window (possible circular or laundered payments).', 3, 43200, 'MONITOR'),
  ('booking_new_accounts', 'A booking worth R5,000 or more between a client account and an artist account that are both younger than 14 days.', 1, 20160, 'REQUIRE_MANUAL_REVIEW'),
  ('booking_no_checkin', 'Both sides confirmed a booking that has no arrival check-in.', 1, 0, 'MONITOR'),
  ('booking_payment_defaults', 'A client let several accepted bookings lapse or default on payment within the window.', 2, 129600, 'REQUIRE_ADDITIONAL_VERIFICATION')
on conflict (key) do nothing;

create or replace function public.scan_booking_risk(p_booking uuid, p_to text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; r public.risk_rules; n integer; young boolean;
begin
  select * into b from public.artist_bookings where id = p_booking;
  if not found then return; end if;
  if p_to = 'accepted' then
    select * into r from public.risk_rules where key = 'booking_repeat_pair';
    if found and r.enabled then
      select count(*) into n from public.artist_bookings x where x.client = b.client and x.artist_org = b.artist_org
        and x.status not in ('requested', 'countered', 'declined', 'withdrawn', 'expired') and x.created_at > now() - make_interval(mins => r.window_minutes);
      if n >= r.threshold then perform public.risk_signal('booking_repeat_pair', 'user', b.client, jsonb_build_object('booking', b.id, 'artist_org', b.artist_org, 'count', n)); end if;
    end if;
    select * into r from public.risk_rules where key = 'booking_new_accounts';
    if found and r.enabled and b.fee_cents >= 500000 then
      select exists (select 1 from public.profiles p where p.id = b.client and p.created_at > now() - make_interval(mins => r.window_minutes))
         and exists (select 1 from public.organizations o where o.id = b.artist_org and o.created_at > now() - make_interval(mins => r.window_minutes)) into young;
      if young then perform public.risk_signal('booking_new_accounts', 'user', b.client, jsonb_build_object('booking', b.id, 'fee_cents', b.fee_cents)); end if;
    end if;
  elsif p_to = 'confirmed' then
    if not exists (select 1 from public.booking_checkins c where c.booking_id = b.id) then
      perform public.risk_signal('booking_no_checkin', 'organization', b.artist_org, jsonb_build_object('booking', b.id));
    end if;
  elsif p_to in ('payment_default', 'expired') then
    select * into r from public.risk_rules where key = 'booking_payment_defaults';
    if found and r.enabled then
      select count(distinct e.booking_id) into n from public.booking_audit_events e join public.artist_bookings x on x.id = e.booking_id
       where x.client = b.client and e.kind in ('payment_default', 'deposit_expired') and e.created_at > now() - make_interval(mins => r.window_minutes);
      if n >= r.threshold then perform public.risk_signal('booking_payment_defaults', 'user', b.client, jsonb_build_object('booking', b.id, 'count', n)); end if;
    end if;
  end if;
end $$;
revoke execute on function public.scan_booking_risk(uuid, text) from public, anon, authenticated;

create or replace function public.trg_booking_risk() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status then perform public.scan_booking_risk(new.id, new.status); end if;
  return new;
end $$;
drop trigger if exists bookings_risk on public.artist_bookings;
create trigger bookings_risk after update of status on public.artist_bookings for each row execute function public.trg_booking_risk();

-- ------------------------------------------------------------------------------------------------------------- deadlines
-- Applies every deadline that has passed for ONE booking. Safe to call at any time and any number of times. Money moves only on
-- the paths that are already safe: refunds under the signed cancellation schedule, release of a both-confirmed booking after its
-- hold, and execution of a ruling after its appeal window. Silence never releases funds: it opens a dispute.
create or replace function public.touch_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; d public.booking_disputes; al public.booking_payment_allocations; pct integer; refund bigint; fee_refund bigint; days numeric; art_decl boolean; cli_decl boolean; st text;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then return null; end if;

  -- 1. unanswered requests lapse (nothing is held yet)
  if b.status in ('requested', 'countered') and (b.starts_at < now() + interval '1 day' or b.updated_at < now() - interval '7 days') then
    perform public.booking_log(b.id, 'request_expired', '{}'::jsonb);
    update public.artist_bookings set status = 'expired', updated_at = now() where id = b.id;
    perform public.booking_notify(b.id, 'artist_booking_update', 'bk-exp');
    return 'expired';
  end if;

  -- 2. the deposit was not paid in time (nothing is held yet; a payment that still arrives is refunded by fulfill_artist_booking_order)
  if b.status = 'accepted' then
    if exists (select 1 from public.booking_payment_allocations a where a.booking_id = b.id and a.kind = 'deposit' and a.status = 'pending' and a.due_at < now()) then
      update public.artist_booking_orders set status = 'cancelled' where booking_id = b.id and status = 'pending';
      update public.booking_payment_allocations set status = 'void' where booking_id = b.id and status = 'pending';
      perform public.booking_log(b.id, 'deposit_expired', '{}'::jsonb);
      update public.artist_bookings set status = 'expired', updated_at = now() where id = b.id;
      perform public.booking_notify(b.id, 'artist_booking_update', 'bk-dep-exp');
      return 'expired';
    end if;
    if exists (select 1 from public.booking_payment_allocations a where a.booking_id = b.id and a.kind = 'deposit' and a.status = 'pending' and a.due_at < now() + interval '12 hours') then
      perform public.booking_notify(b.id, 'artist_booking_payment', 'bk-rem-dep');
    end if;
  end if;

  -- 3. the balance was not paid in time: the client's own cancellation schedule applies to what is held
  if b.status = 'deposit_secured' then
    if exists (select 1 from public.booking_payment_allocations a where a.booking_id = b.id and a.kind = 'balance' and a.status = 'pending' and a.due_at < now()) then
      update public.artist_booking_orders set status = 'cancelled' where booking_id = b.id and status = 'pending';
      update public.booking_payment_allocations set status = 'void' where booking_id = b.id and status = 'pending';
      perform public.booking_log(b.id, 'payment_default', jsonb_build_object('held_cents', b.held_cents));
      days := greatest(0, extract(epoch from (b.starts_at - now())) / 86400.0);
      pct := public.cancellation_refund_pct(b.cancellation_policy, days);
      if b.held_cents > 0 then
        refund := case when pct >= 100 then b.held_cents else round(b.held_cents * pct / 100.0) end;
        fee_refund := case when pct >= 100 then b.held_fee_cents else round(b.held_fee_cents * pct / 100.0) end;
        perform public.settle_booking(b.id, b.held_cents - refund, refund, fee_refund, 'payment_default', 'The balance was not paid by its due date; the cancellation schedule applies.', null);
      end if;
      update public.artist_bookings set status = 'payment_default', updated_at = now() where id = b.id;
      perform public.booking_notify(b.id, 'artist_booking_update', 'bk-default');
      return 'payment_default';
    end if;
    if exists (select 1 from public.booking_payment_allocations a where a.booking_id = b.id and a.kind = 'balance' and a.status = 'pending' and a.due_at < now() + interval '24 hours') then
      perform public.booking_notify(b.id, 'artist_booking_payment', 'bk-rem-bal');
    end if;
  end if;

  -- 4. fully paid, but nobody confirmed the artist's arrival within two hours of the start
  if b.status = 'fully_secured' and now() > b.starts_at + interval '2 hours' and not exists (select 1 from public.booking_checkins c where c.booking_id = b.id) then
    perform public.open_dispute_internal(b.id, null, 'artist_no_show', 'No arrival check-in was recorded within two hours of the start time.');
    return 'disputed';
  end if;

  -- 5. in service: missed completion/confirmation is logged; prolonged silence opens a dispute (it never releases money)
  if b.status in ('in_service', 'awaiting_confirmation') then
    select exists (select 1 from public.booking_verifications v where v.booking_id = b.id and v.party = 'artist') into art_decl;
    select exists (select 1 from public.booking_verifications v where v.booking_id = b.id and v.party = 'client') into cli_decl;
    if now() > b.ends_at + interval '2 hours' and not art_decl and not exists (select 1 from public.booking_audit_events e where e.booking_id = b.id and e.kind = 'artist_completion_overdue') then
      perform public.booking_log(b.id, 'artist_completion_overdue', '{}'::jsonb);
      perform public.booking_notify(b.id, 'artist_booking_update', 'bk-art-over');
    end if;
    if now() > b.ends_at + interval '24 hours' and art_decl and not cli_decl and not exists (select 1 from public.booking_audit_events e where e.booking_id = b.id and e.kind = 'client_confirmation_overdue') then
      perform public.booking_log(b.id, 'client_confirmation_overdue', '{}'::jsonb);
      perform public.booking_notify(b.id, 'artist_booking_update', 'bk-cli-over');
    end if;
    if now() > b.ends_at + interval '72 hours' then
      perform public.open_dispute_internal(b.id, null, 'no_response', 'One or both sides did not confirm the outcome within 72 hours of the end time. The money stays held until a reviewer decides.');
      return 'disputed';
    end if;
  end if;

  -- 6. both sides confirmed and the hold has passed
  if b.status = 'confirmed' and b.release_eligible_at is not null and b.release_eligible_at <= now() then
    if public.release_confirmed_booking(b.id) then return 'settled'; end if;
  end if;

  -- 7. disputes: execute a ruling after its appeal window; flag cases that wait too long for a reviewer
  select * into d from public.booking_disputes where booking_id = b.id and status in ('open', 'in_review', 'ruled', 'appealed') limit 1;
  if found then
    if d.status = 'ruled' and d.appeal_until is not null and d.appeal_until <= now() then
      perform public.execute_ruling_internal(d.id);
    elsif ((d.status = 'open' and d.opened_at < now() - interval '5 days') or (d.status = 'appealed' and d.opened_at < now() - interval '5 days' and d.assigned_to is null))
          and not exists (select 1 from public.reconciliation_exceptions x where x.kind = 'booking_dispute_unassigned' and x.ref_key = d.id::text) then
      perform public.raise_exception_case('booking_dispute_unassigned', d.id::text, 'high', jsonb_build_object('booking', b.id, 'opened_at', d.opened_at));
    end if;
  end if;
  select status into st from public.artist_bookings where id = b.id;
  return st;
end $$;
revoke execute on function public.touch_booking(uuid) from public, anon, authenticated;

-- The scheduled sweep: runs every deadline for every live booking. Errors are isolated per booking and raised as exception cases.
create or replace function public.sweep_bookings() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; after_status text; seen integer := 0; changed integer := 0; failed integer := 0;
begin
  for r in select id, status from public.artist_bookings
            where status in ('requested', 'countered', 'accepted', 'deposit_secured', 'fully_secured', 'in_service', 'awaiting_confirmation', 'confirmed', 'disputed')
            order by updated_at limit 500 loop
    seen := seen + 1;
    begin
      after_status := public.touch_booking(r.id);
      if after_status is distinct from r.status then changed := changed + 1; end if;
    exception when others then
      failed := failed + 1;
      if not exists (select 1 from public.reconciliation_exceptions x where x.kind = 'booking_sweep_error' and x.ref_key = r.id::text) then
        perform public.raise_exception_case('booking_sweep_error', r.id::text, 'medium', jsonb_build_object('error', left(sqlerrm, 300)));
      end if;
    end;
  end loop;
  return jsonb_build_object('checked', seen, 'changed', changed, 'errors', failed, 'at', now());
end $$;
revoke execute on function public.sweep_bookings() from public, anon, authenticated;

create or replace function public.admin_sweep_bookings() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return public.sweep_bookings();
end $$;

-- Opening a booking applies its own deadlines first, so a person never sees a stale state while the schedule is between runs.
create or replace function public.refresh_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_read_booking_record(p_booking) then raise exception 'Booking not found'; end if;
  return public.touch_booking(p_booking);
end $$;

revoke execute on function public.claim_dispute(uuid), public.propose_ruling(uuid, bigint, bigint, bigint, text), public.confirm_ruling(uuid, boolean, text), public.appeal_dispute(uuid, text),
  public.execute_ruling(uuid), public.admin_sweep_bookings(), public.refresh_booking(uuid) from public, anon;
grant execute on function public.claim_dispute(uuid), public.propose_ruling(uuid, bigint, bigint, bigint, text), public.confirm_ruling(uuid, boolean, text), public.appeal_dispute(uuid, text),
  public.execute_ruling(uuid), public.admin_sweep_bookings(), public.refresh_booking(uuid) to authenticated;

-- ------------------------------------------------------------------------------------------------------ platform settings
-- The switch and the numbers behind it, for administrators (audited). The switch stays OFF until the owner decides the legal
-- questions in docs/protected-booking-spec.md.
create or replace function public.admin_booking_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.platform_config;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into c from public.platform_config where id;
  return jsonb_build_object('enabled', c.protected_booking_enabled, 'buyer_fee_bps', c.booking_buyer_fee_bps, 'release_hold_hours', c.booking_release_hold_hours,
                            'high_value_cents', c.booking_high_value_cents, 'appeal_hours', c.booking_appeal_hours);
end $$;
create or replace function public.admin_set_booking_config(p_enabled boolean, p_buyer_fee_bps integer, p_release_hold_hours integer, p_high_value_cents bigint, p_appeal_hours integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_buyer_fee_bps not between 0 and 3000 then raise exception 'The booking fee must be between 0 and 30 percent'; end if;
  if p_release_hold_hours not between 0 and 336 then raise exception 'The release hold must be between 0 and 336 hours'; end if;
  if p_appeal_hours not between 1 and 336 then raise exception 'The appeal window must be between 1 and 336 hours'; end if;
  if p_high_value_cents < 0 then raise exception 'Enter an amount'; end if;
  update public.platform_config set protected_booking_enabled = coalesce(p_enabled, false), booking_buyer_fee_bps = p_buyer_fee_bps, booking_release_hold_hours = p_release_hold_hours,
         booking_high_value_cents = p_high_value_cents, booking_appeal_hours = p_appeal_hours where id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'booking.config', 'platform', null,
    jsonb_build_object('enabled', p_enabled, 'buyer_fee_bps', p_buyer_fee_bps, 'release_hold_hours', p_release_hold_hours, 'high_value_cents', p_high_value_cents, 'appeal_hours', p_appeal_hours));
end $$;

-- Administrators read identity-claim documents (private bucket; claimants upload to their own folder).
drop policy if exists booking_evidence_select on storage.objects;
create policy booking_evidence_select on storage.objects for select to authenticated
  using (bucket_id = 'booking-evidence' and ((storage.foldername(name))[1] = (select auth.uid())::text
         or exists (select 1 from public.booking_evidence e where e.file_path = name and public.can_read_booking_record(e.booking_id))
         or (public.is_admin() and exists (select 1 from public.identity_claims c where c.file_path = name))));

revoke execute on function public.admin_booking_config(), public.admin_set_booking_config(boolean, integer, integer, bigint, integer) from public, anon;
grant execute on function public.admin_booking_config(), public.admin_set_booking_config(boolean, integer, integer, bigint, integer) to authenticated;

-- ----------------------------------------------------------------------------------------- what a reviewer sees
-- Reviewers are not parties, so they cannot read bookings directly. These two functions give them exactly what a ruling needs
-- (the signed terms, the money held, the timeline, the frozen record) and nothing about the people beyond their names.
create or replace function public.dispute_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg public.platform_config;
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config where id;
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'booking_id', d.booking_id, 'kind', d.kind, 'status', d.status, 'opened_at', d.opened_at, 'response_due_at', d.response_due_at,
      'appeal_until', d.appeal_until, 'appeal_count', d.appeal_count, 'assigned_to', d.assigned_to, 'title', b.title, 'fee_cents', b.fee_cents, 'held_cents', b.held_cents,
      'high_value', b.fee_cents >= cfg.booking_high_value_cents, 'conflict', public.reviewer_has_conflict(b.id, auth.uid()),
      'needs_second', coalesce((d.ruling->>'needs_second')::boolean, false) and d.status = 'in_review',
      'reviewed_by_me', exists (select 1 from public.dispute_reviews r where r.dispute_id = d.id and r.reviewer = auth.uid())) order by d.opened_at)
    from public.booking_disputes d join public.artist_bookings b on b.id = d.booking_id where d.status in ('open', 'in_review', 'ruled', 'appealed')), '[]'::jsonb);
end $$;

create or replace function public.dispute_case(p_dispute uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d public.booking_disputes; b public.artist_bookings; t public.booking_terms;
begin
  if not public.is_dispute_reviewer() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into d from public.booking_disputes where id = p_dispute;
  if not found then raise exception 'Dispute not found'; end if;
  if public.reviewer_has_conflict(d.booking_id, auth.uid()) then raise exception 'You are connected to this booking and cannot review it'; end if;
  select * into b from public.artist_bookings where id = d.booking_id;
  select * into t from public.booking_terms where booking_id = b.id and version = b.version;
  return jsonb_build_object(
    'booking', jsonb_build_object('id', b.id, 'title', b.title, 'venue', b.venue, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'fee_cents', b.fee_cents, 'held_cents', b.held_cents,
      'held_fee_cents', b.held_fee_cents, 'status', b.status, 'policy', b.cancellation_policy, 'artist', (select o.name from public.organizations o where o.id = b.artist_org),
      'client', (select coalesce(nullif(p.display_name, ''), p.username) from public.profiles p where p.id = b.client)),
    'terms', jsonb_build_object('version', t.version, 'body', t.body, 'sha256', t.sha256),
    'signatures', coalesce((select jsonb_agg(jsonb_build_object('role', s.role, 'signed_at', s.signed_at)) from public.booking_signatures s where s.booking_id = b.id and s.version = b.version), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'at', e.created_at) order by e.id) from public.booking_audit_events e where e.booking_id = b.id), '[]'::jsonb),
    'frozen', d.frozen);
end $$;
revoke execute on function public.dispute_queue(), public.dispute_case(uuid) from public, anon;
grant execute on function public.dispute_queue(), public.dispute_case(uuid) to authenticated;
