-- 100: VYBE Protected Booking, phases 2 and 3: the booking, its signed terms, and the money (PayFast), with a 10 % buyer fee.
--
-- THE MONEY MODEL (read this before anything else; it is deliberately modest):
--   PayFast collects every booking payment into VYBE's merchant account. That is custody by VYBE, not an independent escrow. The
--   database below therefore records, per booking, exactly how much of the client's money is HELD pending the service
--   (account booking_funds_held), how much is VYBE's 10 % buyer fee (booking_fee_revenue), and what is owed to the artist
--   (organizer_payable, the same payee ledger the ticket payouts use) or back to the client (refunds_payable). The app calls
--   this "payment held by VYBE", never "escrow". Whether this structure is lawful and what protection it gives is a legal question
--   (National Payment System Act, trust account, insolvency); the platform switch protected_booking_enabled stays OFF until you decide.
--
--   * The buyer (client) pays the artist's agreed fee PLUS platform_config.booking_buyer_fee_bps (default 1000 = 10 %). The artist
--     is owed the full agreed fee. The fee is split across the deposit and balance in proportion; amounts are fixed (in cents) at
--     the moment both parties sign and never recomputed.
--   * Terms are versioned, hashed and immutable. A change creates a new version both parties must sign again.
--   * Every state change is one function call that checks who may do it, and writes an append-only audit event.
--   * Nothing here releases money on one party's say-so. Release and refund go through settle_booking(), which only the booking's
--     own verified flows (migrations 45-46) and administrators can reach, and which must account for every held cent.
-- Additive. Rollback: drop the tables and functions below; restore the previous journal constraints and notification types.

-- ------------------------------------------------------------------------------------------------ ledger accounts and kinds
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.journal_lines'::regclass and conname = 'journal_lines_account_known';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m union select unnest(array['platform_cash', 'organizer_payable', 'promoter_payable', 'refunds_payable', 'buyer_fee_revenue', 'commission_revenue', 'vat_payable', 'chargeback_losses', 'adjustments', 'processing_expense', 'booking_funds_held', 'booking_fee_revenue'])) s;
  execute 'alter table public.journal_lines drop constraint if exists journal_lines_account_known';
  execute format('alter table public.journal_lines add constraint journal_lines_account_known check (account in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.journal_entries'::regclass and conname = 'journal_entries_kind_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m union select unnest(array['sale', 'refund', 'oversold_hold', 'chargeback', 'payout', 'adjustment', 'processing_fee', 'artist_booking_payment', 'booking_release', 'booking_refund'])) s;
  execute 'alter table public.journal_entries drop constraint if exists journal_entries_kind_check';
  execute format('alter table public.journal_entries add constraint journal_entries_kind_check check (kind in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- --------------------------------------------------------------------------------------------------------------- tables
create table if not exists public.artist_bookings (
  id uuid primary key default gen_random_uuid(),
  artist_org uuid not null references public.organizations(id) on delete restrict,
  client uuid not null references public.profiles(id) on delete restrict,
  title text not null check (char_length(title) between 3 and 120),
  venue text not null default '' check (char_length(venue) <= 200),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  fee_cents bigint not null check (fee_cents between 10000 and 100000000),          -- the artist's agreed fee (R100 minimum)
  buyer_fee_bps integer not null default 1000 check (buyer_fee_bps between 0 and 3000),
  deposit_bps integer not null default 3333 check (deposit_bps between 1000 and 10000),
  cancellation_policy text not null check (cancellation_policy in ('flexible', 'moderate', 'strict')),
  balance_due_at timestamptz,
  status text not null default 'requested' check (status in
    ('requested', 'countered', 'accepted', 'deposit_secured', 'fully_secured', 'in_service', 'awaiting_confirmation', 'confirmed', 'disputed',
     'settled', 'refunded', 'partially_settled', 'declined', 'withdrawn', 'expired', 'cancelled_by_client', 'cancelled_by_artist', 'payment_default')),
  version integer not null default 1,                  -- the current terms version
  held_cents bigint not null default 0 check (held_cents >= 0),                -- artist-fee part of secured payments not yet released or refunded
  held_fee_cents bigint not null default 0 check (held_fee_cents >= 0),        -- the buyer-fee part of the same payments
  refund_due_cents bigint not null default 0 check (refund_due_cents >= 0),
  refunded_at timestamptz,
  refund_ref text check (refund_ref is null or char_length(refund_ref) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at <= starts_at + interval '24 hours')
);
create index if not exists artist_bookings_artist_idx on public.artist_bookings (artist_org, created_at desc);
create index if not exists artist_bookings_client_idx on public.artist_bookings (client, created_at desc);
create index if not exists artist_bookings_status_idx on public.artist_bookings (status, starts_at);

create table if not exists public.booking_terms (
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  version integer not null,
  proposed_by uuid not null references public.profiles(id) on delete restrict,
  terms jsonb not null,
  body text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (booking_id, version)
);
create index if not exists booking_terms_proposer_idx on public.booking_terms (proposed_by);

create table if not exists public.booking_signatures (
  booking_id uuid not null,
  version integer not null,
  role text not null check (role in ('client', 'artist')),
  signer uuid not null references public.profiles(id) on delete restrict,
  terms_sha256 text not null,
  signed_at timestamptz not null default now(),
  method text not null default 'account_confirmation',
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  primary key (booking_id, version, role),
  foreign key (booking_id, version) references public.booking_terms (booking_id, version) on delete cascade
);
create index if not exists booking_signatures_signer_idx on public.booking_signatures (signer);

create table if not exists public.booking_audit_events (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  actor uuid,
  kind text not null check (char_length(kind) between 3 and 60),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists booking_audit_booking_idx on public.booking_audit_events (booking_id, id);

create table if not exists public.booking_payment_allocations (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  kind text not null check (kind in ('deposit', 'balance')),
  amount_cents bigint not null check (amount_cents > 0),         -- the artist-fee part
  fee_cents bigint not null check (fee_cents >= 0),              -- the buyer fee on this part
  total_cents bigint not null check (total_cents > 0),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'secured', 'released', 'refund_due', 'refunded', 'void')),
  secured_at timestamptz,
  created_at timestamptz not null default now(),
  unique (booking_id, kind),
  check (total_cents = amount_cents + fee_cents)
);

create table if not exists public.artist_booking_orders (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.profiles(id) on delete restrict,
  booking_id uuid not null references public.artist_bookings(id) on delete restrict,
  allocation_id uuid not null references public.booking_payment_allocations(id) on delete restrict,
  total_cents bigint not null check (total_cents > 0),
  provider text not null check (provider = 'payfast'),
  provider_ref text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  ip_hash text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (buyer, idempotency_key)
);
create unique index if not exists artist_booking_orders_ref_key on public.artist_booking_orders (provider, provider_ref) where provider_ref is not null;
create index if not exists artist_booking_orders_booking_idx on public.artist_booking_orders (booking_id);
create index if not exists artist_booking_orders_alloc_idx on public.artist_booking_orders (allocation_id);
create index if not exists artist_booking_orders_ip_idx on public.artist_booking_orders (ip_hash, created_at) where ip_hash is not null;

create table if not exists public.booking_settlements (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.artist_bookings(id) on delete restrict,
  artist_cents bigint not null default 0 check (artist_cents >= 0),
  refund_cents bigint not null default 0 check (refund_cents >= 0),
  fee_refund_cents bigint not null default 0 check (fee_refund_cents >= 0),
  basis text not null check (basis in ('both_confirmed', 'cancellation', 'payment_default', 'dispute_ruling', 'admin')),
  decided_by uuid references public.profiles(id) on delete set null,
  note text not null default '' check (char_length(note) <= 1000),
  created_at timestamptz not null default now()
);
create index if not exists booking_settlements_booking_idx on public.booking_settlements (booking_id);
create index if not exists booking_settlements_decider_idx on public.booking_settlements (decided_by) where decided_by is not null;

-- Contract versions, signatures and the audit trail are append-only: no update, no delete, ever (even by the table owner's
-- ordinary statements; a rollback of the whole migration is the only way back).
create or replace function public.trg_booking_immutable() returns trigger language plpgsql set search_path = '' as $$
begin raise exception '% is append-only', tg_table_name; end $$;
drop trigger if exists booking_terms_immutable on public.booking_terms;
create trigger booking_terms_immutable before update or delete on public.booking_terms for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_signatures_immutable on public.booking_signatures;
create trigger booking_signatures_immutable before update or delete on public.booking_signatures for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_audit_immutable on public.booking_audit_events;
create trigger booking_audit_immutable before update or delete on public.booking_audit_events for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_settlements_immutable on public.booking_settlements;
create trigger booking_settlements_immutable before update or delete on public.booking_settlements for each row execute function public.trg_booking_immutable();

-- ----------------------------------------------------------------------------------------------------- who is who
-- Acts for the artist: owners and admins of the page, or an approved representative (artist, manager, agent).
create or replace function public.can_act_for_artist(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organization_members m where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner', 'admin'))
      or exists (select 1 from public.artist_representatives r where r.organization_id = p_org and r.user_id = auth.uid() and r.status = 'active');
$$;
create or replace function public.booking_party(p_booking uuid) returns text    -- 'client', 'artist' or null
language sql stable security definer set search_path = '' as $$
  select case when b.client = auth.uid() then 'client' when public.can_act_for_artist(b.artist_org) then 'artist' end from public.artist_bookings b where b.id = p_booking;
$$;

alter table public.artist_bookings enable row level security;
alter table public.booking_terms enable row level security;
alter table public.booking_signatures enable row level security;
alter table public.booking_audit_events enable row level security;
alter table public.booking_payment_allocations enable row level security;
alter table public.artist_booking_orders enable row level security;
alter table public.booking_settlements enable row level security;
create or replace function public.can_see_booking(p_booking uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.artist_bookings b where b.id = p_booking and (b.client = auth.uid() or public.can_act_for_artist(b.artist_org)
                  or exists (select 1 from public.organization_members m where m.organization_id = b.artist_org and m.user_id = auth.uid() and m.status = 'active')))
      or public.is_admin();
$$;
drop policy if exists bookings_read on public.artist_bookings;
create policy bookings_read on public.artist_bookings for select to authenticated using (public.can_see_booking(id));
drop policy if exists booking_terms_read on public.booking_terms;
create policy booking_terms_read on public.booking_terms for select to authenticated using (public.can_see_booking(booking_id));
drop policy if exists booking_signatures_read on public.booking_signatures;
create policy booking_signatures_read on public.booking_signatures for select to authenticated using (public.can_see_booking(booking_id));
drop policy if exists booking_audit_read on public.booking_audit_events;
create policy booking_audit_read on public.booking_audit_events for select to authenticated using (public.can_see_booking(booking_id));
drop policy if exists booking_alloc_read on public.booking_payment_allocations;
create policy booking_alloc_read on public.booking_payment_allocations for select to authenticated using (public.can_see_booking(booking_id));
drop policy if exists booking_orders_read on public.artist_booking_orders;
create policy booking_orders_read on public.artist_booking_orders for select to authenticated using (buyer = (select auth.uid()) or public.is_admin());
drop policy if exists booking_settlements_read on public.booking_settlements;
create policy booking_settlements_read on public.booking_settlements for select to authenticated using (public.can_see_booking(booking_id));
revoke all on public.artist_bookings, public.booking_terms, public.booking_signatures, public.booking_audit_events, public.booking_payment_allocations, public.artist_booking_orders, public.booking_settlements from anon, authenticated;
grant select on public.artist_bookings, public.booking_terms, public.booking_signatures, public.booking_audit_events, public.booking_payment_allocations, public.artist_booking_orders, public.booking_settlements to authenticated;

-- ---------------------------------------------------------------------------------------------------------- helpers
create or replace function public.booking_log(p_booking uuid, p_kind text, p_detail jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.booking_audit_events (booking_id, actor, kind, detail) values (p_booking, auth.uid(), p_kind, coalesce(p_detail, '{}'::jsonb));
$$;
revoke execute on function public.booking_log(uuid, text, jsonb) from public, anon, authenticated;

-- Tell the other side (and the artist's managers) that something happened. De-duplicated per booking, event and person.
create or replace function public.booking_notify(p_booking uuid, p_type text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; u uuid;
begin
  select * into b from public.artist_bookings where id = p_booking;
  if not found then return; end if;
  for u in select b.client union select m.user_id from public.organization_members m where m.organization_id = b.artist_org and m.status = 'active' and m.role in ('owner', 'admin')
           union select r.user_id from public.artist_representatives r where r.organization_id = b.artist_org and r.status = 'active' loop
    perform public.notify(u, p_type, auth.uid(), 'artist_booking', p_booking, p_key || ':' || u);
  end loop;
end $$;
revoke execute on function public.booking_notify(uuid, text, text) from public, anon, authenticated;

-- What each cancellation policy gives back to the CLIENT, by how far ahead of the start they cancel. A TEMPLATE for the signed
-- terms, to be reviewed by an attorney (Consumer Protection Act s17: reasonable deposits and cancellation charges). If the ARTIST
-- cancels, the client gets everything back, fee included.
create or replace function public.cancellation_refund_pct(p_policy text, p_days_before numeric) returns integer
language sql immutable set search_path = '' as $$
  select case p_policy
    when 'flexible' then case when p_days_before >= 14 then 100 when p_days_before >= 7 then 50 else 0 end
    when 'moderate' then case when p_days_before >= 30 then 100 when p_days_before >= 14 then 50 else 0 end
    else case when p_days_before >= 60 then 50 else 0 end end;
$$;

create or replace function public.render_booking_terms(b public.artist_bookings, p_notes text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare o public.organizations; cl public.profiles; dep bigint; bal bigint; fee_total bigint; tiers text;
begin
  select * into o from public.organizations where id = b.artist_org;
  select * into cl from public.profiles where id = b.client;
  dep := round(b.fee_cents * b.deposit_bps / 10000.0); bal := b.fee_cents - dep;
  fee_total := round(b.fee_cents * b.buyer_fee_bps / 10000.0);
  tiers := case b.cancellation_policy
    when 'flexible' then 'Client cancels 14 or more days before the start: the full amount paid is refunded. 7 to 13 days: half of the agreed fee paid is refunded. Under 7 days: no refund of the agreed fee.'
    when 'moderate' then 'Client cancels 30 or more days before the start: the full amount paid is refunded. 14 to 29 days: half of the agreed fee paid is refunded. Under 14 days: no refund of the agreed fee.'
    else 'Client cancels 60 or more days before the start: half of the agreed fee paid is refunded. Under 60 days: no refund of the agreed fee.' end;
  return 'ARTIST BOOKING AGREEMENT' || E'\n\n' ||
    'Artist: ' || o.name || ' (booked through VYBE)' || E'\n' || 'Client: ' || coalesce(nullif(cl.display_name, ''), cl.username) || ' (@' || cl.username || ')' || E'\n' ||
    'Service: ' || b.title || E'\n' || 'Venue: ' || coalesce(nullif(b.venue, ''), 'to be confirmed') || E'\n' ||
    'Start: ' || to_char(b.starts_at at time zone 'Africa/Johannesburg', 'YYYY-MM-DD HH24:MI') || ' SAST; end: ' || to_char(b.ends_at at time zone 'Africa/Johannesburg', 'YYYY-MM-DD HH24:MI') || ' SAST' || E'\n\n' ||
    '1. Agreed fee: R' || to_char(b.fee_cents / 100.0, 'FM999G999G990D00') || ' payable to the artist. The client also pays VYBE a booking fee of R' || to_char(fee_total / 100.0, 'FM999G999G990D00') || ' (' || (b.buyer_fee_bps / 100.0)::text || ' % of the agreed fee).' || E'\n' ||
    '2. Deposit: R' || to_char(dep / 100.0, 'FM999G999G990D00') || ' (plus its share of the booking fee) is due when this agreement is accepted. Balance: R' || to_char(bal / 100.0, 'FM999G999G990D00') || ' (plus its share of the booking fee) is due before the start; if it is not paid by then the booking is in payment default and the cancellation terms below apply as a client cancellation.' || E'\n' ||
    '3. Payments are collected by VYBE through PayFast and held by VYBE until the service has been delivered and confirmed, or a dispute or cancellation is settled under these terms. VYBE does not release money because one party says so.' || E'\n' ||
    '4. Delivery: the artist checks in at the venue and the organiser confirms it in VYBE; both parties then confirm whether the service was delivered. Disagreements go to VYBE''s dispute process, with the evidence recorded for this booking.' || E'\n' ||
    '5. Cancellation by the artist: the client is refunded everything paid, including the booking fee. ' || tiers || ' The booking fee is returned in the same proportion as the agreed fee.' || E'\n' ||
    '6. These terms may only be changed by a new version that both parties sign. This text and its signatures cannot be edited.' || E'\n' ||
    coalesce(E'\nNotes: ' || nullif(btrim(p_notes), ''), '');
end $$;
revoke execute on function public.render_booking_terms(public.artist_bookings, text) from public, anon, authenticated;

-- A new, immutable terms version (hashed) from the booking's current fields; the proposer signs it.
create or replace function public.write_booking_terms(b public.artist_bookings, p_proposer uuid, p_role text, p_notes text) returns void
language plpgsql security definer set search_path = '' as $$
declare body text := public.render_booking_terms(b, p_notes); h text;
begin
  h := encode(sha256(convert_to(body, 'utf8')), 'hex');
  insert into public.booking_terms (booking_id, version, proposed_by, terms, body, sha256)
  values (b.id, b.version, p_proposer, jsonb_build_object('artist_org', b.artist_org, 'client', b.client, 'title', b.title, 'venue', b.venue, 'starts_at', b.starts_at, 'ends_at', b.ends_at,
          'fee_cents', b.fee_cents, 'buyer_fee_bps', b.buyer_fee_bps, 'deposit_bps', b.deposit_bps, 'cancellation_policy', b.cancellation_policy, 'notes', nullif(btrim(coalesce(p_notes, '')), '')), body, h);
  insert into public.booking_signatures (booking_id, version, role, signer, terms_sha256) values (b.id, b.version, p_role, p_proposer, h);
end $$;
revoke execute on function public.write_booking_terms(public.artist_bookings, uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------- requesting
create or replace function public.create_booking(p_org uuid, p_title text, p_venue text, p_starts timestamptz, p_ends timestamptz, p_fee_cents bigint, p_notes text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); bp public.artist_booking_profiles; cfg public.platform_config; b public.artist_bookings; recent integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  perform public.assert_booking_allowed(p_org);
  if public.can_act_for_artist(p_org) then raise exception 'You cannot book your own page'; end if;
  select * into bp from public.artist_booking_profiles where organization_id = p_org;
  select * into cfg from public.platform_config where id;
  if p_starts is null or p_ends is null or p_ends <= p_starts then raise exception 'Enter when the service starts and ends'; end if;
  if p_ends > p_starts + interval '24 hours' then raise exception 'A booking can be at most 24 hours long'; end if;
  if p_starts < now() + make_interval(days => bp.lead_time_days) then raise exception 'This artist needs at least % days'' notice', bp.lead_time_days; end if;
  if p_fee_cents is null or p_fee_cents < greatest(bp.min_fee_cents, 10000) then raise exception 'The agreed fee must be at least R%', to_char(greatest(bp.min_fee_cents, 10000) / 100.0, 'FM999G999G990D00'); end if;
  if char_length(btrim(coalesce(p_title, ''))) < 3 then raise exception 'Say what you are booking the artist for'; end if;
  select count(*) into recent from public.artist_bookings where client = me and created_at > now() - interval '1 hour';
  if recent >= 5 then raise exception 'Too many booking requests. Please wait a while.'; end if;
  insert into public.artist_bookings (artist_org, client, title, venue, starts_at, ends_at, fee_cents, buyer_fee_bps, deposit_bps, cancellation_policy)
  values (p_org, me, btrim(p_title), left(btrim(coalesce(p_venue, '')), 200), p_starts, p_ends, p_fee_cents, cfg.booking_buyer_fee_bps, bp.deposit_bps, bp.cancellation_policy) returning * into b;
  perform public.write_booking_terms(b, me, 'client', p_notes);
  perform public.booking_log(b.id, 'requested', jsonb_build_object('fee_cents', b.fee_cents, 'version', 1));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-req');
  return b.id;
end $$;

-- Either side proposes a change to a booking that is not yet accepted; the proposer signs, the other side must sign too.
create or replace function public.propose_booking_terms(p_booking uuid, p_title text, p_venue text, p_starts timestamptz, p_ends timestamptz, p_fee_cents bigint, p_notes text) returns integer
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text; bp public.artist_booking_profiles;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status not in ('requested', 'countered') then raise exception 'Terms can only be changed before the booking is accepted'; end if;
  perform public.assert_booking_allowed(b.artist_org);
  select * into bp from public.artist_booking_profiles where organization_id = b.artist_org;
  if p_ends <= p_starts or p_ends > p_starts + interval '24 hours' then raise exception 'Check the start and end'; end if;
  if p_starts < now() + make_interval(days => bp.lead_time_days) then raise exception 'This artist needs at least % days'' notice', bp.lead_time_days; end if;
  if p_fee_cents < greatest(bp.min_fee_cents, 10000) then raise exception 'The agreed fee is below this artist''s minimum'; end if;
  update public.artist_bookings set title = coalesce(nullif(btrim(p_title), ''), title), venue = left(btrim(coalesce(p_venue, venue)), 200), starts_at = p_starts, ends_at = p_ends, fee_cents = p_fee_cents,
         version = version + 1, status = case when who = 'artist' then 'countered' else 'requested' end, updated_at = now() where id = b.id returning * into b;
  perform public.write_booking_terms(b, auth.uid(), who, p_notes);
  perform public.booking_log(b.id, 'terms_proposed', jsonb_build_object('by', who, 'version', b.version, 'fee_cents', b.fee_cents));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-prop:' || b.version);
  return b.version;
end $$;

-- The deposit and balance amounts, fixed in cents at acceptance (the 10 % is split in proportion, so the parts add up exactly).
create or replace function public.accept_booking_terms(p_booking uuid, p_version integer) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text; t public.booking_terms; have text[]; dep bigint; fee_total bigint; dep_fee bigint; due_dep timestamptz; due_bal timestamptz;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status not in ('requested', 'countered') then raise exception 'This booking is not waiting for a signature'; end if;
  if p_version <> b.version then raise exception 'These terms were replaced by a newer version. Read and sign the latest.'; end if;
  perform public.assert_booking_allowed(b.artist_org);
  select * into t from public.booking_terms where booking_id = b.id and version = b.version;
  select array_agg(role) into have from public.booking_signatures where booking_id = b.id and version = b.version;
  if who = any(coalesce(have, '{}')) then raise exception 'You have already signed this version'; end if;
  if b.starts_at < now() + interval '1 day' then raise exception 'It is too close to the start to accept this booking'; end if;
  insert into public.booking_signatures (booking_id, version, role, signer, terms_sha256) values (b.id, b.version, who, auth.uid(), t.sha256);
  -- both signed: money is now due
  dep := round(b.fee_cents * b.deposit_bps / 10000.0);
  fee_total := round(b.fee_cents * b.buyer_fee_bps / 10000.0);
  dep_fee := round(fee_total * dep::numeric / b.fee_cents);
  due_dep := now() + interval '48 hours';
  due_bal := case when b.starts_at - now() > interval '8 days' then b.starts_at - interval '7 days' else b.starts_at - interval '1 day' end;
  if due_bal <= due_dep and dep < b.fee_cents then due_bal := due_dep + interval '12 hours'; end if;
  insert into public.booking_payment_allocations (booking_id, kind, amount_cents, fee_cents, total_cents, due_at)
  values (b.id, 'deposit', dep, dep_fee, dep + dep_fee, due_dep);
  if dep < b.fee_cents then
    insert into public.booking_payment_allocations (booking_id, kind, amount_cents, fee_cents, total_cents, due_at)
    values (b.id, 'balance', b.fee_cents - dep, fee_total - dep_fee, (b.fee_cents - dep) + (fee_total - dep_fee), due_bal);
  end if;
  update public.artist_bookings set status = 'accepted', balance_due_at = due_bal, updated_at = now() where id = b.id;
  perform public.booking_log(b.id, 'accepted', jsonb_build_object('version', b.version, 'by', who, 'sha256', t.sha256));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-acc');
end $$;

create or replace function public.decline_booking(p_booking uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status not in ('requested', 'countered') then raise exception 'Only a booking that is not yet accepted can be declined or withdrawn'; end if;
  update public.artist_bookings set status = case when who = 'artist' then 'declined' else 'withdrawn' end, updated_at = now() where id = b.id;
  perform public.booking_log(b.id, case when who = 'artist' then 'declined' else 'withdrawn' end, jsonb_build_object('reason', left(coalesce(p_reason, ''), 300)));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-end');
end $$;

-- ---------------------------------------------------------------------------------------------------------- paying (PayFast)
create or replace function public.create_artist_booking_order(p_booking uuid, p_kind text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b public.artist_bookings; a public.booking_payment_allocations; o public.artist_booking_orders; recent integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into o from public.artist_booking_orders where buyer = me and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at); end if;
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found or b.client <> me then raise exception 'Booking not found'; end if;
  if p_kind not in ('deposit', 'balance') then raise exception 'Choose deposit or balance'; end if;
  if b.status not in ('accepted', 'deposit_secured') then raise exception 'This booking is not waiting for a payment'; end if;
  perform public.assert_booking_allowed(b.artist_org);
  select * into a from public.booking_payment_allocations where booking_id = b.id and kind = p_kind;
  if not found or a.status <> 'pending' then raise exception 'That payment is not due'; end if;
  if p_kind = 'balance' and not exists (select 1 from public.booking_payment_allocations where booking_id = b.id and kind = 'deposit' and status = 'secured') then raise exception 'Pay the deposit first'; end if;
  if a.due_at < now() - interval '1 day' and p_kind = 'deposit' then raise exception 'The deposit deadline has passed. Ask the artist to re-send the booking.'; end if;
  select count(*) into recent from public.artist_booking_orders where buyer = me and created_at > now() - interval '1 hour';
  if recent >= 8 then raise exception 'Too many attempts. Please wait a while.'; end if;
  update public.artist_booking_orders set status = 'expired' where allocation_id = a.id and status = 'pending' and expires_at <= now();
  if exists (select 1 from public.artist_booking_orders where allocation_id = a.id and status = 'pending') then raise exception 'A payment for this is already in progress. Finish it or wait for it to expire.'; end if;
  insert into public.artist_booking_orders (buyer, booking_id, allocation_id, total_cents, provider, idempotency_key, expires_at)
  values (me, b.id, a.id, a.total_cents, 'payfast', p_idem, now() + interval '30 minutes') returning * into o;
  perform public.booking_log(b.id, 'payment_started', jsonb_build_object('kind', p_kind, 'order', o.id, 'total_cents', a.total_cents));
  return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at);
end $$;

-- Money confirmed by PayFast (service role only; amount, signature and server-to-server checks happen in the Edge Function).
create or replace function public.fulfill_artist_booking_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.artist_booking_orders; a public.booking_payment_allocations; b public.artist_bookings; open_alloc integer;
begin
  select * into o from public.artist_booking_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'paid' then return; end if;
  if o.provider <> p_provider then raise exception 'Provider mismatch'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'Amount mismatch'; end if;
  select * into a from public.booking_payment_allocations where id = o.allocation_id for update;
  select * into b from public.artist_bookings where id = o.booking_id for update;
  update public.artist_booking_orders set status = 'paid', provider_ref = p_ref, paid_at = now() where id = o.id;
  -- Always book the cash. If the booking can no longer use it (cancelled, expired...), it is owed straight back.
  perform public.post_journal('artist_booking_payment', 'bkpay:' || o.id, '{}'::jsonb, jsonb_build_array(
    jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
    jsonb_build_object('account', 'booking_funds_held', 'amount', -a.amount_cents),
    jsonb_build_object('account', 'booking_fee_revenue', 'amount', -a.fee_cents)), 'Booking payment ' || a.kind);
  if a.status = 'pending' and b.status in ('accepted', 'deposit_secured') then
    update public.booking_payment_allocations set status = 'secured', secured_at = now() where id = a.id;
    update public.artist_bookings set held_cents = held_cents + a.amount_cents, held_fee_cents = held_fee_cents + a.fee_cents, updated_at = now(),
           status = case when a.kind = 'balance' or not exists (select 1 from public.booking_payment_allocations x where x.booking_id = b.id and x.kind = 'balance') then 'fully_secured' else 'deposit_secured' end
     where id = b.id;
    perform public.booking_log(b.id, 'payment_secured', jsonb_build_object('kind', a.kind, 'order', o.id, 'total_cents', o.total_cents));
    perform public.booking_notify(b.id, 'artist_booking_payment', 'bk-paid:' || o.id);
  else
    update public.booking_payment_allocations set status = 'refund_due' where id = a.id and status = 'pending';
    update public.artist_bookings set refund_due_cents = refund_due_cents + o.total_cents, updated_at = now() where id = b.id;
    perform public.post_journal('booking_refund', 'bklate:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'booking_funds_held', 'amount', a.amount_cents), jsonb_build_object('account', 'booking_fee_revenue', 'amount', a.fee_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Paid after the booking could no longer use it; refund owed');
    perform public.raise_exception_case('booking_paid_late', o.id::text, 'high', jsonb_build_object('booking', b.id, 'status', b.status, 'total_cents', o.total_cents));
    perform public.booking_log(b.id, 'payment_late_refund_due', jsonb_build_object('order', o.id, 'total_cents', o.total_cents));
  end if;
end $$;
create or replace function public.close_artist_booking_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('failed', 'cancelled', 'expired') then raise exception 'bad status'; end if;
  update public.artist_booking_orders set status = p_status where id = p_order and status = 'pending';
end $$;
revoke execute on function public.fulfill_artist_booking_order(uuid, text, text, bigint), public.close_artist_booking_order(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------- settlement core
-- Moves the held money: artist_cents to the artist (their payable, which the existing payout process pays out), refund_cents back to
-- the client (refunds_payable, until an administrator records the PayFast refund), fee_refund_cents of the 10 % fee back too.
-- It must account for EVERY held cent. Internal: only the verified flows and administrators reach it.
create or replace function public.settle_booking(p_booking uuid, p_artist bigint, p_refund bigint, p_fee_refund bigint, p_basis text, p_note text, p_by uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; lines jsonb := '[]'::jsonb; final text;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  if b.held_cents <= 0 then raise exception 'Nothing is held for this booking'; end if;
  if p_artist < 0 or p_refund < 0 or p_fee_refund < 0 then raise exception 'Amounts cannot be negative'; end if;
  if p_artist + p_refund <> b.held_cents then raise exception 'The settlement must account for all % cents held (got %)', b.held_cents, p_artist + p_refund; end if;
  if p_fee_refund > b.held_fee_cents then raise exception 'Cannot refund more of the booking fee than was paid'; end if;
  if p_artist > 0 then
    lines := lines || jsonb_build_array(jsonb_build_object('account', 'booking_funds_held', 'amount', p_artist), jsonb_build_object('account', 'organizer_payable', 'amount', -p_artist, 'org', b.artist_org));
    insert into public.ledger_entries (organization_id, kind, amount_cents, note) values (b.artist_org, 'adjustment', p_artist, left('Booking released: ' || b.title, 300));
  end if;
  if p_refund > 0 then lines := lines || jsonb_build_array(jsonb_build_object('account', 'booking_funds_held', 'amount', p_refund), jsonb_build_object('account', 'refunds_payable', 'amount', -p_refund)); end if;
  if p_fee_refund > 0 then lines := lines || jsonb_build_array(jsonb_build_object('account', 'booking_fee_revenue', 'amount', p_fee_refund), jsonb_build_object('account', 'refunds_payable', 'amount', -p_fee_refund)); end if;
  perform public.post_journal('booking_release', 'bkset:' || gen_random_uuid(), '{}'::jsonb, lines, left('Booking settlement (' || p_basis || ')', 300));
  insert into public.booking_settlements (booking_id, artist_cents, refund_cents, fee_refund_cents, basis, decided_by, note) values (b.id, p_artist, p_refund, p_fee_refund, p_basis, p_by, left(coalesce(p_note, ''), 1000));
  update public.booking_payment_allocations set status = case when p_refund > 0 and p_artist = 0 then 'refund_due' else 'released' end where booking_id = b.id and status = 'secured';
  final := case when p_refund = 0 then 'settled' when p_artist = 0 then 'refunded' else 'partially_settled' end;
  update public.artist_bookings set held_cents = 0, held_fee_cents = 0, refund_due_cents = refund_due_cents + p_refund + p_fee_refund, status = final, updated_at = now() where id = b.id;
  perform public.booking_log(b.id, 'settled', jsonb_build_object('artist_cents', p_artist, 'refund_cents', p_refund, 'fee_refund_cents', p_fee_refund, 'basis', p_basis, 'by', p_by));
  perform public.booking_notify(b.id, 'artist_booking_payment', 'bk-set');
end $$;
revoke execute on function public.settle_booking(uuid, bigint, bigint, bigint, text, text, uuid) from public, anon, authenticated;

-- An administrator records that the refund was actually paid back through PayFast (the same manual step as boosts today).
create or replace function public.admin_mark_artist_booking_refunded(p_booking uuid, p_ref text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if nullif(btrim(coalesce(p_ref, '')), '') is null then raise exception 'Enter PayFast''s refund reference'; end if;
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found or b.refund_due_cents <= 0 or b.refunded_at is not null then raise exception 'Nothing to refund on this booking'; end if;
  perform public.post_journal('booking_refund', 'bkref:' || b.id, '{}'::jsonb, jsonb_build_array(
    jsonb_build_object('account', 'refunds_payable', 'amount', b.refund_due_cents), jsonb_build_object('account', 'platform_cash', 'amount', -b.refund_due_cents)), 'Booking refund paid via PayFast');
  update public.artist_bookings set refunded_at = now(), refund_ref = left(btrim(p_ref), 120), updated_at = now() where id = b.id;
  update public.booking_payment_allocations set status = 'refunded' where booking_id = b.id and status = 'refund_due';
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'booking.refunded', 'booking', b.id, jsonb_build_object('ref', left(btrim(p_ref), 120), 'cents', b.refund_due_cents));
  perform public.booking_log(b.id, 'refund_paid', jsonb_build_object('ref', left(btrim(p_ref), 120), 'cents', b.refund_due_cents));
end $$;

-- ---------------------------------------------------------------------------------------------------------- cancelling
-- Before the service starts. The artist cancelling returns everything, fee included. The client cancelling follows the signed
-- policy: the refunded share of the agreed fee, the booking fee in the same share, the rest to the artist.
create or replace function public.cancel_booking(p_booking uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text; pct integer; refund bigint; fee_refund bigint; days numeric;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status in ('requested', 'countered') then perform public.decline_booking(p_booking, p_reason); return jsonb_build_object('refund_cents', 0); end if;
  if b.status not in ('accepted', 'deposit_secured', 'fully_secured') then raise exception 'This booking cannot be cancelled now'; end if;
  if b.starts_at <= now() then raise exception 'The service window has started; use the service confirmation or dispute process'; end if;
  update public.artist_booking_orders set status = 'cancelled' where booking_id = b.id and status = 'pending';
  update public.booking_payment_allocations set status = 'void' where booking_id = b.id and status = 'pending';
  if who = 'artist' then pct := 100; else days := extract(epoch from (b.starts_at - now())) / 86400.0; pct := public.cancellation_refund_pct(b.cancellation_policy, days); end if;
  if b.held_cents > 0 then
    refund := case when pct >= 100 then b.held_cents else round(b.held_cents * pct / 100.0) end;
    fee_refund := case when pct >= 100 then b.held_fee_cents else round(b.held_fee_cents * pct / 100.0) end;
    perform public.settle_booking(b.id, b.held_cents - refund, refund, fee_refund, 'cancellation', 'Cancelled by the ' || who || '. ' || left(coalesce(p_reason, ''), 300), auth.uid());
  end if;
  update public.artist_bookings set status = case when who = 'artist' then 'cancelled_by_artist' else 'cancelled_by_client' end, updated_at = now() where id = b.id;
  perform public.booking_log(b.id, 'cancelled', jsonb_build_object('by', who, 'refund_pct', pct, 'reason', left(coalesce(p_reason, ''), 300)));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-cancel');
  return jsonb_build_object('refund_pct', pct, 'refund_cents', coalesce(refund, 0), 'fee_refund_cents', coalesce(fee_refund, 0));
end $$;

-- ----------------------------------------------------------------------------------------------------------- grants
revoke execute on function public.can_act_for_artist(uuid), public.booking_party(uuid), public.can_see_booking(uuid), public.cancellation_refund_pct(text, numeric) from public, anon;
grant execute on function public.can_act_for_artist(uuid), public.booking_party(uuid), public.can_see_booking(uuid), public.cancellation_refund_pct(text, numeric) to authenticated;
revoke execute on function public.create_booking(uuid, text, text, timestamptz, timestamptz, bigint, text), public.propose_booking_terms(uuid, text, text, timestamptz, timestamptz, bigint, text),
  public.accept_booking_terms(uuid, integer), public.decline_booking(uuid, text), public.create_artist_booking_order(uuid, text, text), public.cancel_booking(uuid, text),
  public.admin_mark_artist_booking_refunded(uuid, text) from public, anon;
grant execute on function public.create_booking(uuid, text, text, timestamptz, timestamptz, bigint, text), public.propose_booking_terms(uuid, text, text, timestamptz, timestamptz, bigint, text),
  public.accept_booking_terms(uuid, integer), public.decline_booking(uuid, text), public.create_artist_booking_order(uuid, text, text), public.cancel_booking(uuid, text),
  public.admin_mark_artist_booking_refunded(uuid, text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.fulfill_artist_booking_order(uuid, text, text, bigint), public.close_artist_booking_order(uuid, text) to service_role;
  end if;
end $$;

-- Reconciliation for bookings: every secured payment has its journal entry, and what is held equals what the allocations say.
create or replace function public.booking_reconcile() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  for r in select o.id from public.artist_booking_orders o where o.status = 'paid' and not exists (select 1 from public.journal_entries j where j.idempotency_key = 'bkpay:' || o.id) loop
    perform public.raise_exception_case('booking_missing_journal', r.id::text, 'high', '{}'::jsonb); n := n + 1;
  end loop;
  for r in select b.id, b.held_cents, coalesce(sum(a.amount_cents) filter (where a.status = 'secured'), 0) as secured from public.artist_bookings b left join public.booking_payment_allocations a on a.booking_id = b.id
            group by b.id having b.held_cents <> coalesce(sum(a.amount_cents) filter (where a.status = 'secured'), 0) loop
    perform public.raise_exception_case('booking_held_mismatch', r.id::text, 'critical', jsonb_build_object('held', r.held_cents, 'secured', r.secured)); n := n + 1;
  end loop;
  return jsonb_build_object('raised', n);
end $$;
revoke execute on function public.booking_reconcile() from public, anon;
grant execute on function public.booking_reconcile() to authenticated;
