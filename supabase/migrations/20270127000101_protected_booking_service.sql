-- 101: VYBE Protected Booking, phase 4 (service verification) and the dispute records the verification feeds.
--
-- WHAT THIS ESTABLISHES, AND WHAT IT DOES NOT. It builds an evidence-backed record of what happened on the day: two authenticated
-- accounts agreed that the artist checked in; each side declared whether the service was delivered; milestones and files were
-- recorded with who submitted them and a hash. It does NOT prove that a performance took place (a QR scan shows two accounts agreed;
-- a phone location shows proximity; a file hash shows the file is unchanged, not that it is true). The state machine never lets one
-- party's declaration, or a missed deadline, release disputed money:
--     both declare "delivered", nothing flagged   ->  confirmed, then released after a hold (release_confirmed_booking)
--     anything else                               ->  a dispute is opened automatically and the money stays held
-- Layers: (1) booking-specific signed check-in challenge (60 s, replay-proof, confirmed by the OTHER account); (2) milestones the
-- artist records and the client independently records; (3) the planned vs recorded duration; (4) the client's declaration;
-- (5) an optional designated witness; (6) both parties' final acknowledgement; and the evidence files in a private bucket.
-- Additive. Rollback: drop the tables, functions, bucket policies and columns below.

alter table public.platform_config add column if not exists booking_release_hold_hours integer not null default 24 check (booking_release_hold_hours between 0 and 336);
alter table public.platform_config add column if not exists booking_high_value_cents bigint not null default 5000000 check (booking_high_value_cents >= 0);   -- R50,000: two reviewers
alter table public.artist_bookings add column if not exists release_eligible_at timestamptz;
alter table public.artist_bookings add column if not exists confirmed_at timestamptz;
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.staff'::regclass and conname = 'staff_role_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m union select unnest(array['moderator', 'admin', 'dispute_reviewer'])) s;
  execute 'alter table public.staff drop constraint if exists staff_role_check';
  execute format('alter table public.staff add constraint staff_role_check check (role in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ----------------------------------------------------------------------------------------------------- private evidence bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('booking-evidence', 'booking-evidence', false, 26214400,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'text/plain'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.booking_witnesses (
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  invited_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (booking_id, user_id)
);
create index if not exists booking_witnesses_user_idx on public.booking_witnesses (user_id);
create index if not exists booking_witnesses_inviter_idx on public.booking_witnesses (invited_by);

create table if not exists public.booking_checkins (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.artist_bookings(id) on delete cascade,      -- one arrival check-in per booking
  artist_user uuid not null references public.profiles(id) on delete restrict,
  confirmed_by uuid not null references public.profiles(id) on delete restrict,
  window_no bigint not null,
  confirmed_at timestamptz not null default now(),
  method text not null default 'qr' check (method in ('qr', 'code')),
  geo_hint text check (geo_hint is null or char_length(geo_hint) <= 60),               -- optional, coarse, consent-based (proximity only)
  check (artist_user <> confirmed_by)
);
create index if not exists booking_checkins_artist_idx on public.booking_checkins (artist_user);
create index if not exists booking_checkins_confirmer_idx on public.booking_checkins (confirmed_by);

create table if not exists public.booking_milestones (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  kind text not null check (kind in ('arrival', 'start', 'end')),
  role text not null check (role in ('artist', 'client')),
  recorded_by uuid not null references public.profiles(id) on delete restrict,
  at timestamptz not null default now(),
  unique (booking_id, kind, role)
);
create index if not exists booking_milestones_recorder_idx on public.booking_milestones (recorded_by);

create table if not exists public.booking_evidence (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  kind text not null check (kind in ('photo', 'video', 'audio', 'document', 'message', 'witness_note', 'other')),
  submitted_by uuid not null references public.profiles(id) on delete restrict,
  role text not null check (role in ('artist', 'client', 'witness')),
  file_path text check (file_path is null or char_length(file_path) <= 200),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint check (size_bytes is null or size_bytes between 1 and 26214400),
  mime text check (mime is null or char_length(mime) <= 80),
  note text not null default '' check (char_length(note) <= 2000),
  captured_at timestamptz,
  verification text not null default 'self_reported' check (verification in ('self_reported', 'both_parties', 'provider')),
  created_at timestamptz not null default now(),
  check (file_path is not null or note <> '')
);
create index if not exists booking_evidence_booking_idx on public.booking_evidence (booking_id, created_at);
create index if not exists booking_evidence_submitter_idx on public.booking_evidence (submitted_by);

create table if not exists public.booking_verifications (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.artist_bookings(id) on delete cascade,
  party text not null check (party in ('artist', 'client', 'witness')),
  declarant uuid not null references public.profiles(id) on delete restrict,
  declaration text not null check (declaration in ('delivered', 'partially_delivered', 'not_delivered', 'needs_evidence')),
  detail text not null default '' check (char_length(detail) <= 2000),
  declared_at timestamptz not null default now()
);
create index if not exists booking_verifications_booking_idx on public.booking_verifications (booking_id, id);
create index if not exists booking_verifications_declarant_idx on public.booking_verifications (declarant);

create table if not exists public.booking_disputes (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.artist_bookings(id) on delete restrict,
  raised_by uuid references public.profiles(id) on delete set null,                 -- null: opened by the system
  kind text not null check (kind in ('conflict', 'no_response', 'artist_no_show', 'non_delivery_claim', 'delivery_claim', 'payment', 'other')),
  reason text not null default '' check (char_length(reason) <= 2000),
  status text not null default 'open' check (status in ('open', 'in_review', 'ruled', 'appealed', 'executed', 'closed')),
  frozen jsonb not null default '{}'::jsonb,                                         -- snapshot of the evidence ids/hashes, milestones and declarations at the moment of opening
  response_due_at timestamptz,
  evidence_due_at timestamptz,
  opened_at timestamptz not null default now(),
  ruled_at timestamptz,
  appeal_until timestamptz,
  executed_at timestamptz
);
create unique index if not exists booking_disputes_open_key on public.booking_disputes (booking_id) where status in ('open', 'in_review', 'ruled', 'appealed');
create index if not exists booking_disputes_raiser_idx on public.booking_disputes (raised_by) where raised_by is not null;
create index if not exists booking_disputes_status_idx on public.booking_disputes (status, opened_at);

create table if not exists public.dispute_statements (
  id bigint generated always as identity primary key,
  dispute_id uuid not null references public.booking_disputes(id) on delete cascade,
  author uuid not null references public.profiles(id) on delete restrict,
  party text not null check (party in ('artist', 'client', 'witness', 'reviewer')),
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists dispute_statements_dispute_idx on public.dispute_statements (dispute_id, id);
create index if not exists dispute_statements_author_idx on public.dispute_statements (author);

-- append-only: evidence, declarations, statements (settlements already are)
drop trigger if exists booking_evidence_immutable on public.booking_evidence;
create trigger booking_evidence_immutable before update or delete on public.booking_evidence for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_verifications_immutable on public.booking_verifications;
create trigger booking_verifications_immutable before update or delete on public.booking_verifications for each row execute function public.trg_booking_immutable();
drop trigger if exists dispute_statements_immutable on public.dispute_statements;
create trigger dispute_statements_immutable before update or delete on public.dispute_statements for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_milestones_immutable on public.booking_milestones;
create trigger booking_milestones_immutable before update or delete on public.booking_milestones for each row execute function public.trg_booking_immutable();
drop trigger if exists booking_checkins_immutable on public.booking_checkins;
create trigger booking_checkins_immutable before update or delete on public.booking_checkins for each row execute function public.trg_booking_immutable();

alter table public.booking_witnesses enable row level security;
alter table public.booking_checkins enable row level security;
alter table public.booking_milestones enable row level security;
alter table public.booking_evidence enable row level security;
alter table public.booking_verifications enable row level security;
alter table public.booking_disputes enable row level security;
alter table public.dispute_statements enable row level security;
-- Participants (client, the artist's side, a designated witness) and administrators / dispute reviewers read a booking's record.
create or replace function public.is_dispute_reviewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role in ('dispute_reviewer', 'admin'));
$$;
create or replace function public.can_read_booking_record(p_booking uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_see_booking(p_booking) or public.is_dispute_reviewer()
      or exists (select 1 from public.booking_witnesses w where w.booking_id = p_booking and w.user_id = auth.uid());
$$;
drop policy if exists booking_witnesses_read on public.booking_witnesses;
create policy booking_witnesses_read on public.booking_witnesses for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists booking_checkins_read on public.booking_checkins;
create policy booking_checkins_read on public.booking_checkins for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists booking_milestones_read on public.booking_milestones;
create policy booking_milestones_read on public.booking_milestones for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists booking_evidence_read on public.booking_evidence;
create policy booking_evidence_read on public.booking_evidence for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists booking_verifications_read on public.booking_verifications;
create policy booking_verifications_read on public.booking_verifications for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists booking_disputes_read on public.booking_disputes;
create policy booking_disputes_read on public.booking_disputes for select to authenticated using (public.can_read_booking_record(booking_id));
drop policy if exists dispute_statements_read on public.dispute_statements;
create policy dispute_statements_read on public.dispute_statements for select to authenticated
  using (exists (select 1 from public.booking_disputes d where d.id = dispute_id and public.can_read_booking_record(d.booking_id)));
revoke all on public.booking_witnesses, public.booking_checkins, public.booking_milestones, public.booking_evidence, public.booking_verifications, public.booking_disputes, public.dispute_statements from anon, authenticated;
grant select on public.booking_witnesses, public.booking_checkins, public.booking_milestones, public.booking_evidence, public.booking_verifications, public.booking_disputes, public.dispute_statements to authenticated;
-- booking files: members add to their own folder; participants and reviewers read what a booking's evidence row points to (or their own uploads).
drop policy if exists booking_evidence_insert on storage.objects;
create policy booking_evidence_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'booking-evidence' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists booking_evidence_select on storage.objects;
create policy booking_evidence_select on storage.objects for select to authenticated
  using (bucket_id = 'booking-evidence' and ((storage.foldername(name))[1] = (select auth.uid())::text
         or exists (select 1 from public.booking_evidence e where e.file_path = name and public.can_read_booking_record(e.booking_id))));

-- ------------------------------------------------------------------------------------------------------------- the check-in
-- A booking-specific challenge: 60-second window, signed with the database-only secret (qr_secret, migration 37), bound to the
-- booking and the artist's account. The organiser (the client) confirms it from their own account; a screenshot is useless after
-- about two minutes, a token for another booking or another artist is rejected, and only one arrival check-in exists per booking.
create or replace function public.bk_sig(p_booking uuid, p_artist uuid, p_win bigint) returns text
language sql stable security definer set search_path = '' as $$
  select substr(encode(sha256(convert_to((select secret from public.qr_secret) || ':bkci:' ||
         encode(sha256(convert_to((select secret from public.qr_secret) || ':' || p_booking::text || ':' || p_artist::text || ':' || p_win::text, 'utf8')), 'hex'), 'utf8')), 'hex'), 1, 20);
$$;
revoke execute on function public.bk_sig(uuid, uuid, bigint) from public, anon, authenticated;

create or replace function public.request_checkin_challenge(p_booking uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; w bigint := floor(extract(epoch from now()) / 60)::bigint;
begin
  select * into b from public.artist_bookings where id = p_booking;
  if not found or public.booking_party(p_booking) <> 'artist' then raise exception 'Booking not found'; end if;
  if b.status not in ('fully_secured', 'in_service') then raise exception 'Check-in opens once the booking is fully paid'; end if;
  if now() < b.starts_at - interval '3 hours' or now() > b.ends_at then raise exception 'Check-in is open from 3 hours before the start until the end of the booking'; end if;
  if exists (select 1 from public.booking_checkins where booking_id = p_booking) then raise exception 'You are already checked in'; end if;
  return jsonb_build_object('token', 'VYBEBK:' || b.id::text || ':' || auth.uid()::text || ':' || w::text || ':' || public.bk_sig(b.id, auth.uid(), w), 'expires_in', 60, 'window', w);
end $$;

create or replace function public.confirm_checkin(p_token text, p_geo text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare parts text[] := string_to_array(btrim(coalesce(p_token, '')), ':'); b public.artist_bookings; art uuid; win bigint; cur bigint := floor(extract(epoch from now()) / 60)::bigint;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if cardinality(parts) <> 5 or upper(parts[1]) <> 'VYBEBK' or parts[4] !~ '^[0-9]{1,12}$' or lower(parts[2]) !~ '^[0-9a-f-]{36}$' or lower(parts[3]) !~ '^[0-9a-f-]{36}$' then raise exception 'That is not a booking check-in code'; end if;
  art := lower(parts[3])::uuid; win := parts[4]::bigint;
  select * into b from public.artist_bookings where id = lower(parts[2])::uuid for update;
  if not found or b.client <> auth.uid() then raise exception 'Only the person who booked can confirm this check-in' using errcode = '42501'; end if;
  if public.bk_sig(b.id, art, win) <> lower(parts[5]) then raise exception 'That check-in code is not valid'; end if;
  if abs(cur - win) > 1 then raise exception 'That check-in code has expired. Ask the artist for a new one.'; end if;
  if b.status not in ('fully_secured', 'in_service') then raise exception 'This booking is not ready for check-in'; end if;
  if not exists (select 1 from public.organization_members m where m.organization_id = b.artist_org and m.user_id = art and m.status = 'active')
     and not exists (select 1 from public.artist_representatives r where r.organization_id = b.artist_org and r.user_id = art and r.status = 'active') then raise exception 'That code was not made by this artist''s team'; end if;
  if exists (select 1 from public.booking_checkins where booking_id = b.id) then raise exception 'The artist is already checked in'; end if;
  insert into public.booking_checkins (booking_id, artist_user, confirmed_by, window_no, method, geo_hint) values (b.id, art, auth.uid(), win, 'qr', left(p_geo, 60));
  insert into public.booking_milestones (booking_id, kind, role, recorded_by) values (b.id, 'arrival', 'artist', art), (b.id, 'arrival', 'client', auth.uid());
  update public.artist_bookings set status = 'in_service', updated_at = now() where id = b.id;
  perform public.booking_log(b.id, 'checked_in', jsonb_build_object('artist', art, 'window', win));
  perform public.booking_notify(b.id, 'artist_booking_update', 'bk-checkin');
  return jsonb_build_object('ok', true);
end $$;

-- Start and end of the performance, recorded by each side separately (the artist's record and the client's observation).
create or replace function public.record_milestone(p_booking uuid, p_kind text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if p_kind not in ('start', 'end') then raise exception 'Choose start or end'; end if;
  if b.status not in ('in_service', 'awaiting_confirmation') then raise exception 'The service has not begun (check in first)'; end if;
  if not exists (select 1 from public.booking_milestones where booking_id = b.id and kind = 'arrival' and role = 'artist') then raise exception 'The artist must check in first'; end if;
  if p_kind = 'end' and not exists (select 1 from public.booking_milestones where booking_id = b.id and kind = 'start' and role = who) then raise exception 'Record the start first'; end if;
  insert into public.booking_milestones (booking_id, kind, role, recorded_by) values (b.id, p_kind, who, auth.uid()) on conflict (booking_id, kind, role) do nothing;
  if p_kind = 'end' and who = 'artist' then update public.artist_bookings set status = 'awaiting_confirmation', updated_at = now() where id = b.id; end if;
  perform public.booking_log(b.id, 'milestone_' || p_kind, jsonb_build_object('by', who));
  if p_kind in ('start', 'end') and who = 'artist' then perform public.booking_notify(b.id, 'artist_booking_update', 'bk-ms-' || p_kind); end if;
end $$;

-- A designated independent witness (an account that is neither party): either side may add up to two; both can see who they are.
create or replace function public.add_booking_witness(p_booking uuid, p_username text) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; w uuid;
begin
  select * into b from public.artist_bookings where id = p_booking;
  if not found or public.booking_party(p_booking) is null then raise exception 'Booking not found'; end if;
  if b.status in ('settled', 'refunded', 'partially_settled', 'declined', 'withdrawn', 'expired', 'cancelled_by_client', 'cancelled_by_artist') then raise exception 'This booking is finished'; end if;
  select id into w from public.profiles where username = lower(btrim(p_username));
  if w is null then raise exception 'No one on VYBE has that username.'; end if;
  if w = b.client or exists (select 1 from public.organization_members m where m.organization_id = b.artist_org and m.user_id = w) or exists (select 1 from public.artist_representatives r where r.organization_id = b.artist_org and r.user_id = w) then raise exception 'A witness must be independent of both sides'; end if;
  if (select count(*) from public.booking_witnesses where booking_id = p_booking) >= 2 then raise exception 'A booking can have two witnesses'; end if;
  insert into public.booking_witnesses (booking_id, user_id, invited_by) values (p_booking, w, auth.uid()) on conflict do nothing;
  perform public.booking_log(p_booking, 'witness_added', jsonb_build_object('witness', w));
  perform public.notify(w, 'artist_booking_update', auth.uid(), 'artist_booking', p_booking, 'bk-wit:' || w);
end $$;

-- ---------------------------------------------------------------------------------------------------------------- evidence
create or replace function public.add_booking_evidence(p_booking uuid, p_kind text, p_file text, p_sha256 text, p_size bigint, p_mime text, p_note text, p_captured timestamptz) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text; eid uuid; meta jsonb; note text := btrim(coalesce(p_note, ''));
begin
  select * into b from public.artist_bookings where id = p_booking;
  if not found then raise exception 'Booking not found'; end if;
  who := coalesce(public.booking_party(p_booking), case when exists (select 1 from public.booking_witnesses w where w.booking_id = p_booking and w.user_id = auth.uid()) then 'witness' end);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status in ('requested', 'countered', 'declined', 'withdrawn', 'expired') then raise exception 'Evidence can be added once the booking is accepted'; end if;
  if (select count(*) from public.booking_evidence where booking_id = p_booking) >= 60 then raise exception 'This booking has the maximum amount of evidence'; end if;
  if p_file is not null then
    if p_file not like auth.uid()::text || '/' || p_booking::text || '/%' then raise exception 'Upload evidence to your own folder for this booking'; end if;
    select o.metadata into meta from storage.objects o where o.bucket_id = 'booking-evidence' and o.name = p_file;
    if not found then raise exception 'The file has not finished uploading'; end if;
    if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'A file needs its SHA-256 fingerprint'; end if;
    if meta ? 'size' and (meta->>'size')::bigint <> p_size then raise exception 'The file size does not match the upload'; end if;
  elsif note = '' then raise exception 'Add a file or a note';
  end if;
  insert into public.booking_evidence (booking_id, kind, submitted_by, role, file_path, sha256, size_bytes, mime, note, captured_at)
  values (p_booking, p_kind, auth.uid(), who, p_file, lower(p_sha256), p_size, left(p_mime, 80), left(note, 2000), p_captured) returning booking_evidence.id into eid;
  perform public.booking_log(p_booking, 'evidence_added', jsonb_build_object('evidence', eid, 'by', who, 'kind', p_kind));
  perform public.booking_notify(p_booking, 'artist_booking_update', 'bk-ev:' || eid);
  return eid;
end $$;

-- ---------------------------------------------------------------------------------------------------------------- assessment
-- A status, never a verdict: what agreed, what was recorded, where the record has gaps. Reviewers read this; it decides nothing.
create or replace function public.delivery_assessment(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.artist_bookings; agreed numeric; a_start timestamptz; a_end timestamptz; c_start timestamptz; c_end timestamptz; rec numeric; obs numeric; gaps text[] := '{}'; ci public.booking_checkins;
        ad text; cd text; wd text[]; n_ev integer; n_files integer;
begin
  if not public.can_read_booking_record(p_booking) then raise exception 'Booking not found'; end if;
  select * into b from public.artist_bookings where id = p_booking;
  agreed := extract(epoch from (b.ends_at - b.starts_at)) / 60.0;
  select * into ci from public.booking_checkins where booking_id = p_booking;
  select at into a_start from public.booking_milestones where booking_id = p_booking and kind = 'start' and role = 'artist';
  select at into a_end from public.booking_milestones where booking_id = p_booking and kind = 'end' and role = 'artist';
  select at into c_start from public.booking_milestones where booking_id = p_booking and kind = 'start' and role = 'client';
  select at into c_end from public.booking_milestones where booking_id = p_booking and kind = 'end' and role = 'client';
  rec := case when a_start is not null and a_end is not null then extract(epoch from (a_end - a_start)) / 60.0 end;
  obs := case when c_start is not null and c_end is not null then extract(epoch from (c_end - c_start)) / 60.0 end;
  if ci.id is null then gaps := gaps || 'no_arrival_confirmation'::text; end if;
  if ci.id is not null and ci.confirmed_at > b.starts_at + interval '30 minutes' then gaps := gaps || 'late_arrival'::text; end if;
  if rec is null then gaps := gaps || 'artist_did_not_record_start_and_end'::text; elsif rec < agreed * 0.8 then gaps := gaps || 'recorded_duration_shorter_than_agreed'::text; end if;
  if obs is not null and rec is not null and abs(obs - rec) > greatest(15, agreed * 0.2) then gaps := gaps || 'artist_and_client_durations_differ'::text; end if;
  select declaration into ad from public.booking_verifications where booking_id = p_booking and party = 'artist' order by id desc limit 1;
  select declaration into cd from public.booking_verifications where booking_id = p_booking and party = 'client' order by id desc limit 1;
  select array_agg(declaration order by id) into wd from (select distinct on (declarant) declaration, id from public.booking_verifications where booking_id = p_booking and party = 'witness' order by declarant, id desc) q;
  select count(*), count(file_path) into n_ev, n_files from public.booking_evidence where booking_id = p_booking;
  return jsonb_build_object('agreed_minutes', round(agreed), 'recorded_minutes', round(rec), 'client_observed_minutes', round(obs), 'checked_in', ci.id is not null, 'gaps', to_jsonb(gaps),
    'artist_declaration', ad, 'client_declaration', cd, 'witness_declarations', coalesce(to_jsonb(wd), '[]'::jsonb), 'evidence_items', n_ev, 'evidence_files', n_files,
    'status', case when ad = 'delivered' and cd = 'delivered' and not exists (select 1 from unnest(coalesce(wd, '{}')) x where x <> 'delivered') then 'both_confirm'
                   when ad is null or cd is null then 'incomplete' else 'conflict' end);
end $$;

-- Freezes what exists at the moment a dispute opens, so nothing can be argued to have been added or changed afterwards.
create or replace function public.freeze_booking_record(p_booking uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('frozen_at', now(),
    'evidence', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'sha256', e.sha256, 'by', e.role, 'at', e.created_at) order by e.created_at) from public.booking_evidence e where e.booking_id = p_booking), '[]'::jsonb),
    'milestones', coalesce((select jsonb_agg(jsonb_build_object('kind', m.kind, 'role', m.role, 'at', m.at) order by m.id) from public.booking_milestones m where m.booking_id = p_booking), '[]'::jsonb),
    'declarations', coalesce((select jsonb_agg(jsonb_build_object('party', v.party, 'declaration', v.declaration, 'at', v.declared_at) order by v.id) from public.booking_verifications v where v.booking_id = p_booking), '[]'::jsonb),
    'checkin', (select to_jsonb(c) - 'geo_hint' from public.booking_checkins c where c.booking_id = p_booking),
    'terms_sha256', (select t.sha256 from public.booking_terms t join public.artist_bookings b on b.id = t.booking_id and b.version = t.version where t.booking_id = p_booking));
$$;
revoke execute on function public.freeze_booking_record(uuid) from public, anon, authenticated;

-- Opens a dispute (once per booking at a time). Money stays held; the other side is told and given time to respond.
create or replace function public.open_dispute_internal(p_booking uuid, p_by uuid, p_kind text, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d uuid;
begin
  if exists (select 1 from public.booking_disputes where booking_id = p_booking and status in ('open', 'in_review', 'ruled', 'appealed')) then
    return (select id from public.booking_disputes where booking_id = p_booking and status in ('open', 'in_review', 'ruled', 'appealed') limit 1);
  end if;
  insert into public.booking_disputes (booking_id, raised_by, kind, reason, frozen, response_due_at, evidence_due_at)
  values (p_booking, p_by, p_kind, left(coalesce(p_reason, ''), 2000), public.freeze_booking_record(p_booking), now() + interval '48 hours', now() + interval '72 hours') returning id into d;
  update public.artist_bookings set status = 'disputed', updated_at = now() where id = p_booking and status not in ('settled', 'refunded', 'partially_settled');
  perform public.booking_log(p_booking, 'dispute_opened', jsonb_build_object('dispute', d, 'kind', p_kind, 'by', p_by));
  perform public.booking_notify(p_booking, 'artist_booking_dispute', 'bk-disp:' || d);
  return d;
end $$;
revoke execute on function public.open_dispute_internal(uuid, uuid, text, text) from public, anon, authenticated;

-- A party's declaration (artist, client or witness). Once both principals have declared, the outcome follows the table at the top.
create or replace function public.declare_delivery(p_booking uuid, p_declaration text, p_detail text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text; a jsonb; cfg public.platform_config; open_d boolean; flagged boolean;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := coalesce(public.booking_party(p_booking), case when exists (select 1 from public.booking_witnesses w where w.booking_id = p_booking and w.user_id = auth.uid()) then 'witness' end);
  if who is null then raise exception 'Booking not found'; end if;
  if p_declaration not in ('delivered', 'partially_delivered', 'not_delivered', 'needs_evidence') then raise exception 'Choose a declaration'; end if;
  if b.status not in ('in_service', 'awaiting_confirmation', 'confirmed', 'disputed') then raise exception 'The service has not taken place yet'; end if;
  if now() < b.starts_at then raise exception 'The service window has not started'; end if;
  if who = 'artist' and p_declaration = 'delivered' and not exists (select 1 from public.booking_milestones where booking_id = b.id and kind = 'end' and role = 'artist') then raise exception 'Record the end of the performance before declaring it delivered'; end if;
  if (select count(*) from public.booking_verifications where booking_id = p_booking and declarant = auth.uid()) >= 6 then raise exception 'Too many declarations on this booking'; end if;
  insert into public.booking_verifications (booking_id, party, declarant, declaration, detail) values (p_booking, who, auth.uid(), p_declaration, left(btrim(coalesce(p_detail, '')), 2000));
  perform public.booking_log(p_booking, 'declared_' || p_declaration, jsonb_build_object('by', who));
  a := public.delivery_assessment(p_booking);
  select exists (select 1 from public.booking_disputes where booking_id = p_booking and status in ('open', 'in_review', 'ruled', 'appealed')) into open_d;
  if who = 'witness' or open_d or b.status = 'disputed' then
    if who = 'witness' and a->>'status' = 'conflict' then perform public.open_dispute_internal(p_booking, null, 'conflict', 'A witness reported a different outcome.'); end if;
    return a;
  end if;
  if a->>'status' = 'both_confirm' then
    select * into cfg from public.platform_config where id;
    select exists (select 1 from public.risk_cases r where r.status in ('open', 'monitoring', 'appealed') and r.action <> 'MONITOR' and ((r.subject_type = 'organization' and r.subject_id = b.artist_org) or (r.subject_type = 'user' and r.subject_id in (b.client)))) into flagged;
    if flagged then
      perform public.open_dispute_internal(p_booking, null, 'other', 'Both sides confirmed delivery, but an open risk flag needs a person to look first.');
    else
      update public.artist_bookings set status = 'confirmed', confirmed_at = now(), release_eligible_at = now() + make_interval(hours => cfg.booking_release_hold_hours), updated_at = now() where id = b.id;
      perform public.booking_log(p_booking, 'confirmed_by_both', jsonb_build_object('release_after_hours', cfg.booking_release_hold_hours));
      perform public.booking_notify(p_booking, 'artist_booking_update', 'bk-confirm');
    end if;
  elsif a->>'status' = 'conflict' then
    perform public.open_dispute_internal(p_booking, auth.uid(), 'conflict', 'The two sides declared different outcomes.');
  end if;
  return public.delivery_assessment(p_booking);
end $$;

-- Either side can formally dispute at any point after the booking is accepted and before it is settled.
create or replace function public.raise_booking_dispute(p_booking uuid, p_kind text, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings; who text;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  who := public.booking_party(p_booking);
  if who is null then raise exception 'Booking not found'; end if;
  if b.status in ('requested', 'countered', 'declined', 'withdrawn', 'expired', 'settled', 'refunded', 'partially_settled', 'cancelled_by_client', 'cancelled_by_artist') then raise exception 'This booking cannot be disputed now'; end if;
  if b.held_cents <= 0 then raise exception 'There is no held payment to dispute'; end if;
  if p_kind not in ('artist_no_show', 'non_delivery_claim', 'delivery_claim', 'payment', 'other') then raise exception 'Choose what the dispute is about'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Describe the problem (at least a sentence)'; end if;
  return public.open_dispute_internal(p_booking, auth.uid(), p_kind, p_reason);
end $$;

create or replace function public.add_dispute_statement(p_dispute uuid, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.booking_disputes; who text;
begin
  select * into d from public.booking_disputes where id = p_dispute;
  if not found then raise exception 'Dispute not found'; end if;
  who := coalesce(public.booking_party(d.booking_id), case when exists (select 1 from public.booking_witnesses w where w.booking_id = d.booking_id and w.user_id = auth.uid()) then 'witness' end);
  if who is null then raise exception 'Dispute not found'; end if;
  if d.status not in ('open', 'in_review', 'appealed') then raise exception 'This dispute is closed to new statements'; end if;
  insert into public.dispute_statements (dispute_id, author, party, body) values (p_dispute, auth.uid(), who, left(btrim(p_body), 4000));
  perform public.booking_log(d.booking_id, 'dispute_statement', jsonb_build_object('by', who));
end $$;

-- After the hold, with nothing open against it, the confirmed booking's money goes to the artist. Callable by the parties,
-- administrators and the scheduled sweep; it refuses unless every condition holds, so calling it early or twice does nothing wrong.
create or replace function public.release_confirmed_booking(p_booking uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare b public.artist_bookings;
begin
  select * into b from public.artist_bookings where id = p_booking for update;
  if not found then return false; end if;
  if auth.uid() is not null and public.booking_party(p_booking) is null and not public.is_admin() then raise exception 'Booking not found'; end if;
  if b.status <> 'confirmed' or b.release_eligible_at is null or b.release_eligible_at > now() or b.held_cents <= 0 then return false; end if;
  if exists (select 1 from public.booking_disputes where booking_id = b.id and status in ('open', 'in_review', 'ruled', 'appealed')) then return false; end if;
  perform public.settle_booking(b.id, b.held_cents, 0, 0, 'both_confirmed', 'Both parties confirmed delivery; release after the hold.', null);
  return true;
end $$;

revoke execute on function public.bk_sig(uuid, uuid, bigint), public.open_dispute_internal(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.request_checkin_challenge(uuid), public.confirm_checkin(text, text), public.record_milestone(uuid, text), public.add_booking_witness(uuid, text),
  public.add_booking_evidence(uuid, text, text, text, bigint, text, text, timestamptz), public.delivery_assessment(uuid), public.declare_delivery(uuid, text, text),
  public.raise_booking_dispute(uuid, text, text), public.add_dispute_statement(uuid, text), public.release_confirmed_booking(uuid), public.is_dispute_reviewer(), public.can_read_booking_record(uuid) from public, anon;
grant execute on function public.request_checkin_challenge(uuid), public.confirm_checkin(text, text), public.record_milestone(uuid, text), public.add_booking_witness(uuid, text),
  public.add_booking_evidence(uuid, text, text, text, bigint, text, text, timestamptz), public.delivery_assessment(uuid), public.declare_delivery(uuid, text, text),
  public.raise_booking_dispute(uuid, text, text), public.add_dispute_statement(uuid, text), public.release_confirmed_booking(uuid), public.is_dispute_reviewer(), public.can_read_booking_record(uuid) to authenticated;
