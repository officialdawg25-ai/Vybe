-- 50: VYBE STAGE: paid live stages. A creator sells passes to a live stream; only pass holders get into the room.
--
-- * live_streams gets access 'paid' with a price_cents (R10 to R5 000). Paid stages are created and re-priced only through
--   stage_create / stage_set_price (a trigger refuses direct changes to a paid stage's access or price), are not attached to
--   an event (events keep ticket-holder streams), and need a Creator HQ profile.
-- * stage_orders: the payment attempt, the same shape as booking_orders, so pay-start, payfast-itn and ozow-notify handle it.
--   The commission is fixed when the order is made, from commission_for(host, 'stage_ticket') (migration 47), and stored on
--   the order; the app never computes it. A pass is created ONLY by fulfill_stage_order, which the payment webhooks call
--   with the service role after verifying the provider's notification.
-- * live_streams.host_published_at: set by the LiveKit webhook when the host's camera or microphone first reaches the room.
-- * stage_passes: one per holder per stage. can_watch_stream (and so the LiveKit token) lets a holder in.
--     active → disputed (holder reports a problem before the money is released) → active (released) or refund_due
--     active → refund_due (the stage was cancelled or ended without the host ever broadcasting) → refunded (admin, with provider ref)
-- * Money: on payment one balanced journal entry (platform_cash / organizer_payable for the host / commission_revenue /
--   vat_payable) and one ledger_entries 'sale' row for the host's net, tagged with stage_pass_id. It becomes available for
--   payout only once the host broadcast, the stage ended, and the settlement hold after it passed with no open problem (or an admin
--   released it). payout_balance and payout_balance_for gain that term and are otherwise unchanged from migration 49.
--   Refunds are paid by an admin at the provider and recorded here, which reverses the entry. Chargebacks are not automated.
-- Additive. Rollback: drop the functions and triggers below, tables stage_passes and stage_orders, column
-- ledger_entries.stage_pass_id and live_streams.price_cents / host_published_at; restore the access check, can_watch_stream (migration 7),
-- live_token_gate (24), payout_balance / payout_balance_for (49) and notifications_type_check (49).

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update'));

-- ---------------------------------------------------------------- paid stages
alter table public.live_streams add column if not exists price_cents integer;
-- When the host's own camera or microphone first reached the room (LiveKit track_published webhook). A room can start
-- because a viewer joined early, so this, not started_at, is what proves a paid stage actually happened.
alter table public.live_streams add column if not exists host_published_at timestamptz;
alter table public.live_streams drop constraint if exists live_streams_access_check;
alter table public.live_streams add constraint live_streams_access_check check (access in ('open', 'ticket', 'paid'));
alter table public.live_streams drop constraint if exists live_ticket_needs_event;
alter table public.live_streams add constraint live_ticket_needs_event check (access <> 'ticket' or event_id is not null);
alter table public.live_streams drop constraint if exists live_paid_shape;
alter table public.live_streams add constraint live_paid_shape check (
  (access = 'paid' and event_id is null and price_cents between 1000 and 500000) or (access <> 'paid' and price_cents is null));

create or replace function public.trg_stage_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('vybe.stage_rpc', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    if new.access = 'paid' then raise exception 'Create paid stages from VYBE STAGE' using errcode = '42501'; end if;
  elsif (new.access is distinct from old.access or new.price_cents is distinct from old.price_cents) and (old.access = 'paid' or new.access = 'paid') then
    raise exception 'Change a paid stage from VYBE STAGE' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.trg_stage_guard() from public, anon, authenticated;
drop trigger if exists stage_guard on public.live_streams;
create trigger stage_guard before insert or update on public.live_streams for each row execute function public.trg_stage_guard();

-- ---------------------------------------------------------------- orders and passes
create table if not exists public.stage_orders (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.profiles(id) on delete restrict,
  stream_id uuid not null references public.live_streams(id) on delete restrict,
  total_cents bigint not null check (total_cents between 1000 and 500000),
  commission_bps integer not null check (commission_bps between 0 and 1000),
  commission_cents integer not null, commission_vat_cents integer not null, host_net_cents integer not null,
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
create unique index if not exists stage_orders_ref_key on public.stage_orders (provider, provider_ref) where provider_ref is not null;
create index if not exists stage_orders_buyer_idx on public.stage_orders (buyer, created_at desc);
create index if not exists stage_orders_stream_idx on public.stage_orders (stream_id);
create index if not exists stage_orders_ip_idx on public.stage_orders (ip_hash, created_at) where ip_hash is not null;
alter table public.stage_orders enable row level security;
drop policy if exists stage_orders_read on public.stage_orders;
create policy stage_orders_read on public.stage_orders for select to authenticated using (buyer = (select auth.uid()) or public.is_admin());
revoke all on public.stage_orders from anon, authenticated;
grant select (id, buyer, stream_id, total_cents, provider, status, expires_at, created_at, paid_at) on public.stage_orders to authenticated;

create table if not exists public.stage_passes (
  id uuid primary key default gen_random_uuid(),
  stream_id uuid not null references public.live_streams(id) on delete restrict,
  holder uuid not null references public.profiles(id) on delete restrict,
  order_id uuid not null unique references public.stage_orders(id) on delete restrict,
  price_cents integer not null,
  commission_bps integer not null, commission_cents integer not null, commission_vat_cents integer not null, host_net_cents integer not null,
  status text not null default 'active' check (status in ('active', 'disputed', 'refund_due', 'refunded')),
  sale_posted boolean not null default false,          -- this payment reached the journal as a sale for the host
  issue_note text not null default '' check (length(issue_note) <= 1000),
  released_at timestamptz,                             -- an admin released it after a reported problem
  refund_ref text, refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists stage_passes_one_live on public.stage_passes (stream_id, holder) where status in ('active', 'disputed');
create index if not exists stage_passes_holder_idx on public.stage_passes (holder, created_at desc);
create index if not exists stage_passes_open_idx on public.stage_passes (status) where status in ('disputed', 'refund_due');
alter table public.stage_passes enable row level security;
drop policy if exists stage_passes_read on public.stage_passes;
create policy stage_passes_read on public.stage_passes for select to authenticated
  using (holder = (select auth.uid()) or public.is_admin()
         or exists (select 1 from public.live_streams s where s.id = stream_id and s.host = (select auth.uid())));
revoke all on public.stage_passes from anon, authenticated;
grant select on public.stage_passes to authenticated;      -- every change goes through the functions below

alter table public.ledger_entries add column if not exists stage_pass_id uuid references public.stage_passes(id) on delete restrict;
create index if not exists ledger_stage_pass_idx on public.ledger_entries (stage_pass_id) where stage_pass_id is not null;

-- When a pass's money may be paid out to the host: the stage went live and ended, and the hold passed quietly (or an
-- admin released it after a reported problem).
create or replace function public.stage_settled(p public.stage_passes, s public.live_streams, hold_days integer) returns boolean
language sql stable set search_path = '' as $$
  select p.sale_posted and p.status = 'active'
     and (p.released_at is not null
          or (s.status = 'ended' and s.host_published_at is not null and coalesce(s.ended_at, now()) + make_interval(days => hold_days) <= now()));
$$;
revoke execute on function public.stage_settled(public.stage_passes, public.live_streams, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------- who can watch
-- Same as migration 7, plus: a paid stage admits its host, guests the host brought on, and people holding a pass.
create or replace function public.can_watch_stream(sid uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare s public.live_streams;
begin
  select * into s from public.live_streams where id = sid;
  if not found or s.status in ('ended','cancelled') then return false; end if;
  if s.host = auth.uid() then return true; end if;
  if public.is_blocked(auth.uid(), s.host) then return false; end if;
  if exists (select 1 from public.live_bans b where b.stream_id = sid and b.user_id = auth.uid()) then return false; end if;
  if not (s.visibility = 'public' or (s.visibility = 'friends' and public.are_friends(auth.uid(), s.host))) then return false; end if;
  if s.access = 'ticket' then
    return public.can_manage_event(s.event_id)
        or exists (select 1 from public.tickets t where t.event_id = s.event_id and t.owner = auth.uid() and t.status in ('valid','used'));
  end if;
  if s.access = 'paid' then
    return exists (select 1 from public.stage_passes p where p.stream_id = sid and p.holder = auth.uid() and p.status in ('active', 'disputed'))
        or exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid());
  end if;
  return true;
end $$;

-- Same as migration 24, with a message that points paid-stage viewers to the pass.
create or replace function public.live_token_gate(sid uuid, want_publish boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.live_streams; p public.profiles; recent integer; is_host boolean; is_guest boolean;
begin
  if auth.uid() is null then raise exception 'Sign in to watch' using errcode = '28000'; end if;
  select * into s from public.live_streams where id = sid;
  if not found then raise exception 'Stream not found'; end if;
  select * into p from public.profiles where id = auth.uid();
  is_host := s.host = auth.uid();
  if want_publish and not is_host then raise exception 'Only the host can broadcast'; end if;
  if want_publish and s.status not in ('scheduled','live') then raise exception 'This stream has ended'; end if;
  if not want_publish and not public.can_watch_stream(sid) then
    raise exception '%', case when s.access = 'ticket' and s.status in ('scheduled','live') then 'You need a ticket for this event to watch'
                              when s.access = 'paid' and s.status in ('scheduled','live') then 'You need a pass to watch this stage'
                              else 'This stream is not available' end;
  end if;
  is_guest := not is_host and s.status in ('scheduled','live')
    and exists (select 1 from public.live_guests g where g.stream_id = sid and g.user_id = auth.uid())
    and not exists (select 1 from public.live_bans b where b.stream_id = sid and b.user_id = auth.uid());
  select count(*) into recent from public.live_access_log where user_id = auth.uid() and created_at > now() - interval '1 minute';
  if recent >= 20 then raise exception 'Too many attempts. Please wait a moment.'; end if;
  insert into public.live_access_log (user_id, stream_id, role) values (auth.uid(), sid, case when want_publish then 'host' else 'viewer' end);
  delete from public.live_access_log where created_at < now() - interval '2 days' and id % 50 = 0;     -- cheap housekeeping
  return jsonb_build_object('room', s.room, 'title', s.title, 'status', s.status,
                            'role', case when want_publish then 'host' when is_guest then 'guest' else 'viewer' end,
                            'name', coalesce(nullif(p.display_name, ''), p.username), 'host', s.host, 'recording_consent', s.recording_consent);
end $$;

-- Service role only (LiveKit webhook): the host published a track in the stream's room.
create or replace function public.live_host_published(p_room text, p_identity text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.live_streams set host_published_at = now()
   where room = p_room and host::text = p_identity and host_published_at is null and status in ('scheduled', 'live');
end $$;
revoke execute on function public.live_host_published(text, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.live_host_published(text, text) to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------- host actions
create or replace function public.stage_create(p_title text, p_when timestamptz, p_visibility text, p_price_cents integer, p_consent boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); new_id uuid; t text := btrim(coalesce(p_title, ''));
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not exists (select 1 from public.creator_profiles where user_id = me) then raise exception 'Set up Creator HQ to sell stage passes' using errcode = '22023'; end if;
  if length(t) not between 2 and 120 then raise exception 'Give your stage a title' using errcode = '22023'; end if;
  if p_visibility not in ('public', 'friends') then raise exception 'Choose who can see it' using errcode = '22023'; end if;
  if p_price_cents is null or p_price_cents not between 1000 and 500000 then raise exception 'Set a pass price between R10 and R5 000' using errcode = '22023'; end if;
  if p_when is not null and (p_when < now() - interval '5 minutes' or p_when > now() + interval '1 year') then raise exception 'Pick a time within the next year' using errcode = '22023'; end if;
  if public.commission_for(me, 'stage_ticket') is null then raise exception 'Stage commission is not configured' using errcode = '22023'; end if;
  if (select count(*) from public.live_streams where host = me and access = 'paid' and status = 'scheduled') >= 10 then
    raise exception 'You have 10 paid stages waiting; run or cancel some first' using errcode = '22023';
  end if;
  perform set_config('vybe.stage_rpc', 'on', true);
  insert into public.live_streams (host, title, visibility, scheduled_for, recording_consent, access, price_cents)
  values (me, t, p_visibility, p_when, coalesce(p_consent, false), 'paid', p_price_cents) returning id into new_id;
  perform set_config('vybe.stage_rpc', 'off', true);
  return new_id;
end $$;
revoke execute on function public.stage_create(text, timestamptz, text, integer, boolean) from public, anon;
grant execute on function public.stage_create(text, timestamptz, text, integer, boolean) to authenticated;

-- The price can change only before anyone has paid for a pass.
create or replace function public.stage_set_price(p_stream uuid, p_price_cents integer) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.live_streams;
begin
  select * into s from public.live_streams where id = p_stream for update;
  if s.id is null or s.host is distinct from auth.uid() or s.access <> 'paid' then raise exception 'Stage not found' using errcode = '42501'; end if;
  if s.status <> 'scheduled' then raise exception 'The price can only change before the stage starts' using errcode = '22023'; end if;
  if exists (select 1 from public.stage_passes where stream_id = s.id) or exists (select 1 from public.stage_orders where stream_id = s.id and status in ('pending', 'paid')) then
    raise exception 'People are already buying passes; the price is fixed now' using errcode = '22023';
  end if;
  if p_price_cents is null or p_price_cents not between 1000 and 500000 then raise exception 'Set a pass price between R10 and R5 000' using errcode = '22023'; end if;
  perform set_config('vybe.stage_rpc', 'on', true);
  update public.live_streams set price_cents = p_price_cents where id = s.id;
  perform set_config('vybe.stage_rpc', 'off', true);
end $$;
revoke execute on function public.stage_set_price(uuid, integer) from public, anon;
grant execute on function public.stage_set_price(uuid, integer) to authenticated;

-- A paid stage that is cancelled, or ends without ever going live, owes every holder a full refund.
create or replace function public.trg_stage_unplayed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  if new.access = 'paid' and new.status in ('cancelled', 'ended') and old.status in ('scheduled', 'live') and new.host_published_at is null then
    update public.stage_orders set status = 'cancelled' where stream_id = new.id and status = 'pending';
    for r in update public.stage_passes set status = 'refund_due', updated_at = now()
              where stream_id = new.id and status in ('active', 'disputed') returning id, holder loop
      n := n + 1;
      perform public.notify(r.holder, 'stage_update', new.host, 'stage', new.id, 'st-cxl:' || r.id);
    end loop;
    if n > 0 then
      perform public.raise_exception_case('stage_refund_due', new.id::text, 'medium', jsonb_build_object('stream', new.id, 'passes', n));
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_stage_unplayed() from public, anon, authenticated;
drop trigger if exists stage_unplayed on public.live_streams;
create trigger stage_unplayed after update of status on public.live_streams for each row execute function public.trg_stage_unplayed();

-- ---------------------------------------------------------------- buying a pass
create or replace function public.create_stage_order(p_stream uuid, p_provider text, p_idem text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.live_streams; o public.stage_orders; cfg public.platform_config; recent integer; bps integer; comm integer; vat integer := 0;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_provider not in ('payfast', 'ozow') then raise exception 'Choose PayFast or Ozow' using errcode = '22023'; end if;
  select * into o from public.stage_orders where buyer = me and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'stream_id', o.stream_id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at); end if;
  select * into s from public.live_streams where id = p_stream;
  if s.id is null or s.access <> 'paid' then raise exception 'Stage not found' using errcode = '42501'; end if;
  if s.host = me then raise exception 'This is your own stage' using errcode = '22023'; end if;
  if s.status not in ('scheduled', 'live') then raise exception 'This stage is over' using errcode = '22023'; end if;
  if public.is_blocked(me, s.host) or exists (select 1 from public.live_bans b where b.stream_id = s.id and b.user_id = me)
     or not (s.visibility = 'public' or (s.visibility = 'friends' and public.are_friends(me, s.host))) then
    raise exception 'Stage not found' using errcode = '42501';
  end if;
  if exists (select 1 from public.stage_passes where stream_id = s.id and holder = me and status in ('active', 'disputed')) then
    raise exception 'You already have a pass for this stage' using errcode = '22023';
  end if;
  select count(*) into recent from public.stage_orders where buyer = me and created_at > now() - interval '1 hour';
  if recent >= 8 then raise exception 'Too many attempts. Please wait a while.' using errcode = '22023'; end if;
  bps := public.commission_for(s.host, 'stage_ticket');
  if bps is null then raise exception 'Stage commission is not configured' using errcode = '22023'; end if;
  select * into cfg from public.platform_config where id;
  comm := round(s.price_cents::numeric * bps / 10000)::integer;
  if cfg.vat_registered then vat := round(comm::numeric * cfg.vat_rate_bps / (10000 + cfg.vat_rate_bps))::integer; end if;
  update public.stage_orders set status = 'cancelled' where buyer = me and stream_id = s.id and status = 'pending';
  insert into public.stage_orders (buyer, stream_id, total_cents, commission_bps, commission_cents, commission_vat_cents, host_net_cents, provider, idempotency_key, expires_at)
  values (me, s.id, s.price_cents, bps, comm, vat, s.price_cents - comm, p_provider, p_idem, now() + interval '30 minutes') returning * into o;
  return jsonb_build_object('id', o.id, 'stream_id', s.id, 'status', o.status, 'total_cents', o.total_cents, 'expires_at', o.expires_at);
end $$;
revoke execute on function public.create_stage_order(uuid, text, text) from public, anon;
grant execute on function public.create_stage_order(uuid, text, text) to authenticated;

-- Service role only (payment webhooks, after verifying the provider's notification).
create or replace function public.fulfill_stage_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.stage_orders; s public.live_streams; pid uuid; ok boolean;
begin
  select * into o from public.stage_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'paid' then return; end if;
  if o.provider <> p_provider then raise exception 'Provider mismatch'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'Amount mismatch'; end if;
  update public.stage_orders set status = 'paid', provider_ref = p_ref, paid_at = now() where id = o.id;
  select * into s from public.live_streams where id = o.stream_id for update;
  ok := s.access = 'paid' and s.status in ('scheduled', 'live')
        and not exists (select 1 from public.stage_passes where stream_id = s.id and holder = o.buyer and status in ('active', 'disputed'));
  insert into public.stage_passes (stream_id, holder, order_id, price_cents, commission_bps, commission_cents, commission_vat_cents, host_net_cents, status, sale_posted)
  values (s.id, o.buyer, o.id, o.total_cents, o.commission_bps, o.commission_cents, o.commission_vat_cents, o.host_net_cents,
          case when ok then 'active' else 'refund_due' end, ok)
  returning id into pid;
  if ok then
    perform public.post_journal('sale', 'stage-sale:' || pid, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'organizer_payable', 'amount', -o.host_net_cents, 'user', s.host),
      jsonb_build_object('account', 'commission_revenue', 'amount', -(o.commission_cents - o.commission_vat_cents)),
      jsonb_build_object('account', 'vat_payable', 'amount', -o.commission_vat_cents)), 'Stage pass ' || pid);
    insert into public.ledger_entries (payee_user, stage_pass_id, kind, amount_cents, note)
    values (s.host, pid, 'sale', o.host_net_cents, 'Stage pass: ' || s.title || ' (after commission)');
    perform public.notify(o.buyer, 'stage_pass', null, 'stage', s.id, 'st-pass:' || pid);
  else
    -- Paid for a stage that is over (or a second pass): the money is owed back to the buyer.
    perform public.post_journal('adjustment', 'stage-late:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', -o.total_cents)), 'Late stage payment ' || o.id);
    perform public.raise_exception_case('stage_refund_due', 'pass:' || pid, 'high', jsonb_build_object('pass', pid, 'late_order', o.id, 'cents', o.total_cents));
    perform public.notify(o.buyer, 'stage_update', null, 'stage', s.id, 'st-late:' || pid);
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (null, 'stage.paid', 'stage_pass', pid, jsonb_build_object('order', o.id, 'cents', o.total_cents, 'late', not ok));
end $$;
revoke execute on function public.fulfill_stage_order(uuid, text, text, bigint) from public, anon, authenticated;

create or replace function public.close_stage_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('failed', 'cancelled', 'expired') then raise exception 'bad status'; end if;
  update public.stage_orders set status = p_status where id = p_order and status = 'pending';
end $$;
revoke execute on function public.close_stage_order(uuid, text) from public, anon, authenticated;

-- The holder reports a problem (the stage was not what was promised) before the host's money is released.
create or replace function public.stage_report_issue(p_pass uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p public.stage_passes; s public.live_streams; cfg public.platform_config;
begin
  select * into p from public.stage_passes where id = p_pass for update;
  if p.id is null or p.holder is distinct from me then raise exception 'Pass not found' using errcode = '42501'; end if;
  select * into s from public.live_streams where id = p.stream_id;
  select * into cfg from public.platform_config where id;
  if p.status <> 'active' or s.status not in ('live', 'ended') or public.stage_settled(p, s, cfg.settlement_hold_days) then
    raise exception 'Problems can be reported once the stage has started, until its money is released' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_note, ''))) < 10 then raise exception 'Describe the problem (at least a sentence)' using errcode = '22023'; end if;
  update public.stage_passes set status = 'disputed', issue_note = left(btrim(p_note), 1000), updated_at = now() where id = p.id;
  perform public.raise_exception_case('stage_issue', p.id::text, 'high', jsonb_build_object('pass', p.id, 'stream', s.id, 'cents', p.price_cents));
  perform public.notify(s.host, 'stage_update', me, 'stage', s.id, 'st-iss:' || p.id);
end $$;
revoke execute on function public.stage_report_issue(uuid, text) from public, anon;
grant execute on function public.stage_report_issue(uuid, text) to authenticated;

-- ---------------------------------------------------------------- admin
create or replace function public.admin_resolve_stage_pass(p_pass uuid, p_release boolean, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.stage_passes; s public.live_streams; note text := left(btrim(coalesce(p_note, '')), 500);
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(note) < 3 then raise exception 'Say how this was resolved' using errcode = '22023'; end if;
  select * into p from public.stage_passes where id = p_pass for update;
  if p.status is distinct from 'disputed' then raise exception 'This pass has no open problem' using errcode = '22023'; end if;
  select * into s from public.live_streams where id = p.stream_id;
  if p_release then
    update public.stage_passes set status = 'active', released_at = now(), updated_at = now() where id = p.id;
  else
    update public.stage_passes set status = 'refund_due', updated_at = now() where id = p.id;
    perform public.raise_exception_case('stage_refund_due', 'pass:' || p.id, 'medium', jsonb_build_object('pass', p.id, 'cents', p.price_cents));
  end if;
  update public.reconciliation_exceptions set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = left(note, 300)
   where kind = 'stage_issue' and ref_key = p.id::text and status = 'open';
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), case when p_release then 'stage.released' else 'stage.refund_due' end, 'stage_pass', p.id, jsonb_build_object('note', note));
  perform public.notify(p.holder, 'stage_update', null, 'stage', s.id, 'st-res-h:' || p.id || ':' || p_release);
  perform public.notify(s.host, 'stage_update', null, 'stage', s.id, 'st-res:' || p.id || ':' || p_release);
end $$;
revoke execute on function public.admin_resolve_stage_pass(uuid, boolean, text) from public, anon;
grant execute on function public.admin_resolve_stage_pass(uuid, boolean, text) to authenticated;

-- An admin has refunded the holder at the provider; record it and reverse what the host was owed.
create or replace function public.admin_mark_stage_refunded(p_pass uuid, p_ref text) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.stage_passes; s public.live_streams; ref text := left(btrim(coalesce(p_ref, '')), 120);
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(ref) < 4 then raise exception 'Enter the provider''s refund reference' using errcode = '22023'; end if;
  select * into p from public.stage_passes where id = p_pass for update;
  if p.status is distinct from 'refund_due' then raise exception 'No refund is due on this pass' using errcode = '22023'; end if;
  select * into s from public.live_streams where id = p.stream_id;
  if p.sale_posted then
    perform public.post_journal('refund', 'stage-refund:' || p.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', -p.price_cents),
      jsonb_build_object('account', 'organizer_payable', 'amount', p.host_net_cents, 'user', s.host),
      jsonb_build_object('account', 'commission_revenue', 'amount', p.commission_cents - p.commission_vat_cents),
      jsonb_build_object('account', 'vat_payable', 'amount', p.commission_vat_cents)), 'Stage pass refund ' || ref);
    insert into public.ledger_entries (payee_user, stage_pass_id, kind, amount_cents, note)
    values (s.host, p.id, 'refund', -p.host_net_cents, 'Stage pass refunded to the holder');
  else
    perform public.post_journal('refund', 'stage-late-refund:' || p.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', -p.price_cents),
      jsonb_build_object('account', 'refunds_payable', 'amount', p.price_cents)), 'Late stage payment refunded ' || ref);
  end if;
  update public.stage_passes set status = 'refunded', refunded_at = now(), refund_ref = ref, updated_at = now() where id = p.id;
  update public.reconciliation_exceptions set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = 'Refunded ' || ref
   where kind = 'stage_refund_due' and ref_key = 'pass:' || p.id and status = 'open';
  if not exists (select 1 from public.stage_passes where stream_id = s.id and status = 'refund_due') then
    update public.reconciliation_exceptions set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = 'All passes refunded'
     where kind = 'stage_refund_due' and ref_key = s.id::text and status = 'open';
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'stage.refunded', 'stage_pass', p.id, jsonb_build_object('ref', ref, 'cents', p.price_cents));
  perform public.notify(p.holder, 'stage_update', null, 'stage', s.id, 'st-ref:' || p.id);
end $$;
revoke execute on function public.admin_mark_stage_refunded(uuid, text) from public, anon;
grant execute on function public.admin_mark_stage_refunded(uuid, text) to authenticated;

-- ---------------------------------------------------------------- payouts: stage money joins the existing balance
-- Same as migration 49, plus: a pass's ledger rows count as settled once stage_settled() says so, and are kept out of the
-- ticket-only "reductions" term so a refunded, never-settled pass nets to zero.
create or replace function public.payout_balance(p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg public.platform_config; u uuid := case when p_org is null then auth.uid() end;
        gross bigint; settled bigint; booked bigint; staged bigint; reductions bigint; reductions_t bigint; paid bigint; pending bigint; disputed bigint; committed bigint;
begin
  if not public.can_view_finance(p_org, u) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config where id;
  select coalesce(sum(l.amount_cents), 0) into gross from public.ledger_entries l where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(l.amount_cents), 0) into settled from public.ledger_entries l join public.events e on e.id = l.event_id
   where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u
     and e.status <> 'cancelled' and coalesce(e.ends_at, e.starts_at + interval '6 hours') + make_interval(days => cfg.settlement_hold_days) <= now();
  select coalesce(sum(l.amount_cents), 0) into booked from public.ledger_entries l join public.bookings b on b.id = l.booking_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from u and public.booking_settled(b, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into staged from public.ledger_entries l join public.stage_passes sp on sp.id = l.stage_pass_id join public.live_streams s on s.id = sp.stream_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from u and public.stage_settled(sp, s, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into reductions from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(l.amount_cents), 0) into reductions_t from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.booking_id is null and l.stage_pass_id is null and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(-l.amount_cents), 0) into paid from public.ledger_entries l where l.kind = 'payout' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from u;
  select coalesce(sum(p.amount_cents), 0) into pending from public.payouts p where p.status in ('requested','approved') and p.organization_id is not distinct from p_org and p.user_id is not distinct from u;
  select coalesce(sum(d.amount_cents), 0) into disputed from public.disputes d join public.orders o on o.id = d.order_id join public.events e on e.id = o.event_id
   where d.status = 'open' and e.organization_id is not distinct from p_org and (p_org is not null or e.host = u);
  select coalesce(sum((public.refund_split(o, r.ticket_amount_cents, 0)->>'organizer')::bigint), 0) into committed
    from public.refunds r join public.orders o on o.id = r.order_id join public.events e on e.id = o.event_id
   where r.kind <> 'oversold' and r.status in ('requested','approved','processing','manual_required')
     and e.organization_id is not distinct from p_org and (p_org is not null or (e.organization_id is null and e.host = u));
  return jsonb_build_object('gross_sales_cents', gross, 'settled_sales_cents', settled + booked + staged, 'refunds_and_chargebacks_cents', -reductions, 'paid_out_cents', paid,
    'pending_payout_cents', pending, 'open_disputes_cents', disputed, 'committed_refunds_cents', committed, 'balance_cents', gross + reductions - paid,
    'available_cents', greatest(0, settled + booked + staged + reductions_t - paid - pending - disputed - committed), 'min_payout_cents', cfg.payout_min_cents, 'hold_days', cfg.settlement_hold_days);
end $$;

create or replace function public.payout_balance_for(p_org uuid, p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg public.platform_config; settled bigint; booked bigint; staged bigint; reductions_t bigint; paid bigint; pending bigint; disputed bigint; committed bigint;
begin
  select * into cfg from public.platform_config where id;
  select coalesce(sum(l.amount_cents), 0) into settled from public.ledger_entries l join public.events e on e.id = l.event_id
   where l.kind = 'sale' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user
     and e.status <> 'cancelled' and coalesce(e.ends_at, e.starts_at + interval '6 hours') + make_interval(days => cfg.settlement_hold_days) <= now();
  select coalesce(sum(l.amount_cents), 0) into booked from public.ledger_entries l join public.bookings b on b.id = l.booking_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user and public.booking_settled(b, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into staged from public.ledger_entries l join public.stage_passes sp on sp.id = l.stage_pass_id join public.live_streams s on s.id = sp.stream_id
   where l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user and public.stage_settled(sp, s, cfg.settlement_hold_days);
  select coalesce(sum(l.amount_cents), 0) into reductions_t from public.ledger_entries l where l.kind in ('refund','chargeback','adjustment') and l.booking_id is null and l.stage_pass_id is null and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user;
  select coalesce(sum(-l.amount_cents), 0) into paid from public.ledger_entries l where l.kind = 'payout' and l.organization_id is not distinct from p_org and l.payee_user is not distinct from p_user;
  select coalesce(sum(p.amount_cents), 0) into pending from public.payouts p where p.status in ('requested','approved') and p.organization_id is not distinct from p_org and p.user_id is not distinct from p_user;
  select coalesce(sum(d.amount_cents), 0) into disputed from public.disputes d join public.orders o on o.id = d.order_id join public.events e on e.id = o.event_id
   where d.status = 'open' and e.organization_id is not distinct from p_org and (p_org is not null or e.host = p_user);
  select coalesce(sum((public.refund_split(o, r.ticket_amount_cents, 0)->>'organizer')::bigint), 0) into committed
    from public.refunds r join public.orders o on o.id = r.order_id join public.events e on e.id = o.event_id
   where r.kind <> 'oversold' and r.status in ('requested','approved','processing','manual_required')
     and e.organization_id is not distinct from p_org and (p_org is not null or (e.organization_id is null and e.host = p_user));
  return jsonb_build_object('available_cents', settled + booked + staged + reductions_t - paid - pending - disputed - committed, 'settled_sales_cents', settled + booked + staged, 'paid_out_cents', paid,
                            'pending_payout_cents', pending, 'open_disputes_cents', disputed, 'committed_refunds_cents', committed);
end $$;
