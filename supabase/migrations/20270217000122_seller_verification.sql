-- Migration 122: stronger seller verification for paid tickets.
--
-- Selling paid tickets now needs two things the server checks, not one free-text note:
--   * organiser details (legal name, phone, proof document), saved once per member or organisation and reused;
--   * a venue booking for THIS event (venue, a contact, their phone, a booking reference, a proof document).
-- VYBE reviewers see warning flags (a document or reference already used elsewhere, the same venue and day claimed by
-- another organiser). Changing the venue or date of an approved event pauses new sales until it is reviewed again.
-- Rollback: restore submit_event_for_sales_review from migration 28 and drop triggers organiser_must_be_verified,
-- sales_recheck.

create table if not exists public.organiser_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('individual', 'business')),
  legal_name text not null check (char_length(legal_name) between 3 and 120),
  registration_number text not null default '' check (char_length(registration_number) <= 60),
  phone text not null check (phone ~ '^[0-9+][0-9]{8,15}$'),
  file_path text not null check (char_length(file_path) <= 200),
  uploaded_by uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  review_reason text not null default '' check (char_length(review_reason) <= 500),
  reviewed_by uuid references public.profiles(id) on delete set null,
  verified_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((user_id is null) <> (organization_id is null)),
  check (kind <> 'business' or btrim(registration_number) <> ''),
  check (file_path like uploaded_by::text || '/%')
);
create unique index if not exists organiser_credentials_user on public.organiser_credentials (user_id) where user_id is not null;
create unique index if not exists organiser_credentials_org on public.organiser_credentials (organization_id) where organization_id is not null;

create table if not exists public.event_venue_proofs (
  event_id uuid primary key references public.events(id) on delete cascade,
  venue_name text not null check (char_length(venue_name) between 2 and 120),
  contact_name text not null check (char_length(contact_name) between 3 and 120),
  contact_phone text not null check (contact_phone ~ '^[0-9+][0-9]{8,15}$'),
  booking_ref text not null check (char_length(booking_ref) between 3 and 80),
  file_path text not null check (char_length(file_path) <= 200),
  file_sha text not null default '' check (char_length(file_sha) <= 64),
  submitted_by uuid not null references public.profiles(id) on delete cascade,
  updated_at timestamptz not null default now()
);

-- Read and written only through the functions below.
alter table public.organiser_credentials enable row level security;
alter table public.event_venue_proofs enable row level security;
revoke all on public.organiser_credentials, public.event_venue_proofs from anon, authenticated;

-- The credential that covers an event: the organisation's when it has one, otherwise the host's own. Verified ones last a year.
create or replace function public.event_credential(p_event uuid) returns public.organiser_credentials
language sql stable security definer set search_path = '' as $$
  select c.* from public.organiser_credentials c join public.events e on e.id = p_event
   where c.organization_id = e.organization_id or (e.organization_id is null and c.user_id = e.host) limit 1;
$$;
revoke execute on function public.event_credential(uuid) from public, anon, authenticated;

create or replace function public.seller_checks(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.organiser_credentials; v public.event_venue_proofs; ev public.events; flags text[] := '{}';
begin
  if not (public.is_admin() or public.can_manage_event(p_event)) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into ev from public.events where id = p_event;
  c := public.event_credential(p_event);
  select * into v from public.event_venue_proofs where event_id = p_event;
  -- Warnings are for VYBE's reviewers only: telling an organiser which check fired would help someone get round it.
  if public.is_admin() and v.event_id is not null then
    if v.file_sha <> '' and exists (select 1 from public.event_venue_proofs o join public.events e on e.id = o.event_id
        where o.event_id <> p_event and o.file_sha = v.file_sha and e.host <> ev.host) then flags := flags || 'This venue document was also used by another organiser'::text; end if;
    if exists (select 1 from public.event_venue_proofs o join public.events e on e.id = o.event_id
        where o.event_id <> p_event and lower(o.booking_ref) = lower(v.booking_ref) and e.host <> ev.host) then flags := flags || 'Another organiser gave the same booking reference'::text; end if;
    if exists (select 1 from public.event_venue_proofs o join public.events e on e.id = o.event_id
        where o.event_id <> p_event and lower(o.venue_name) = lower(v.venue_name) and e.host <> ev.host and e.status = 'active'
          and e.starts_at::date = ev.starts_at::date) then flags := flags || 'Another organiser claims this venue on the same day'::text; end if;
    if exists (select 1 from public.organiser_credentials o where o.phone = v.contact_phone) then flags := flags || 'The venue contact’s number belongs to an organiser'::text; end if;
  end if;
  return jsonb_build_object(
    'credential', case when c.id is null then null else jsonb_build_object('id', c.id, 'kind', c.kind, 'legal_name', c.legal_name,
      'registration_number', c.registration_number, 'phone', c.phone, 'file_path', c.file_path, 'review_reason', c.review_reason,
      'status', case when c.status = 'verified' and c.verified_at < now() - interval '1 year' then 'expired' else c.status end) end,
    'venue', case when v.event_id is null then null else jsonb_build_object('venue_name', v.venue_name, 'contact_name', v.contact_name,
      'contact_phone', v.contact_phone, 'booking_ref', v.booking_ref, 'file_path', v.file_path) end,
    'flags', to_jsonb(flags));
end $$;
revoke execute on function public.seller_checks(uuid) from public, anon;
grant execute on function public.seller_checks(uuid) to authenticated;

create or replace function public.clean_phone(p text) returns text language sql immutable set search_path = '' as $$
  select regexp_replace(coalesce(p, ''), '[^0-9+]', '', 'g');
$$;

create or replace function public.save_organiser_credentials(p_event uuid, p_kind text, p_legal_name text, p_registration text, p_phone text, p_file_path text) returns void
language plpgsql security definer set search_path = '' as $$
declare ev public.events; c public.organiser_credentials; ph text := public.clean_phone(p_phone); path text := nullif(p_file_path, '');
begin
  if not public.can_manage_event(p_event) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into ev from public.events where id = p_event;
  if ev.organization_id is null and ev.host <> auth.uid() then raise exception 'Only the host saves their own details'; end if;
  c := public.event_credential(p_event);
  path := coalesce(path, c.file_path);
  if path is null then raise exception 'Attach a proof document'; end if;
  if path is distinct from c.file_path and path not like auth.uid()::text || '/%' then raise exception 'That file is not yours'; end if;
  if char_length(btrim(coalesce(p_legal_name, ''))) < 3 then raise exception 'Give the full legal name'; end if;
  if ph !~ '^[0-9+][0-9]{8,15}$' then raise exception 'Give a phone number VYBE can call'; end if;
  if p_kind = 'business' and btrim(coalesce(p_registration, '')) = '' then raise exception 'Give the business registration number'; end if;
  if c.id is null then
    insert into public.organiser_credentials (user_id, organization_id, kind, legal_name, registration_number, phone, file_path, uploaded_by)
    values (case when ev.organization_id is null then ev.host end, ev.organization_id, p_kind, btrim(p_legal_name), left(btrim(coalesce(p_registration, '')), 60), ph, path, auth.uid());
  else
    -- any change is checked again
    update public.organiser_credentials set kind = p_kind, legal_name = btrim(p_legal_name), registration_number = left(btrim(coalesce(p_registration, '')), 60),
           phone = ph, file_path = path, uploaded_by = case when path = c.file_path then uploaded_by else auth.uid() end,
           status = 'pending', review_reason = '', verified_at = null, updated_at = now()
     where id = c.id;
    -- New details after approval: upcoming events stop selling until VYBE has checked them (sold tickets stay valid).
    if btrim(p_legal_name) is distinct from c.legal_name or ph is distinct from c.phone or path is distinct from c.file_path or p_kind is distinct from c.kind then
      with again as (
        update public.events e set sales_review = 'submitted', sales_review_note = 'The organiser’s details changed, so VYBE checks them before selling more tickets.'
         where e.sales_review = 'approved' and e.starts_at > now()
           and (e.organization_id = c.organization_id or (e.organization_id is null and e.host = c.user_id))
        returning e.id),
      logged as (
        insert into public.event_sales_decisions (event_id, from_status, to_status, actor, reason) select id, 'approved', 'submitted', auth.uid(), 'Organiser details changed' from again)
      -- the new document travels with each of those events, so reviewers can open it
      insert into public.event_evidence (event_id, kind, note, file_path, submitted_by)
      select id, case when p_kind = 'business' then 'business_registration' else 'organiser_identity' end, left('Seller check: ' || btrim(p_legal_name), 1000), path,
             case when path = c.file_path then c.uploaded_by else auth.uid() end from again;
    end if;
  end if;
end $$;
revoke execute on function public.save_organiser_credentials(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.save_organiser_credentials(uuid, text, text, text, text, text) to authenticated;

create or replace function public.save_venue_proof(p_event uuid, p_venue text, p_contact text, p_phone text, p_reference text, p_file_path text, p_file_sha text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare ev public.events; c public.organiser_credentials; old public.event_venue_proofs; ph text := public.clean_phone(p_phone); path text := nullif(p_file_path, '');
begin
  if not public.can_manage_event(p_event) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into ev from public.events where id = p_event;
  if ev.sales_review in ('submitted', 'under_review', 'approved', 'suspended') then raise exception 'These details are locked while VYBE’s decision stands'; end if;
  c := public.event_credential(p_event);
  select * into old from public.event_venue_proofs where event_id = p_event;
  path := coalesce(path, old.file_path);
  if path is null then raise exception 'Attach the venue’s confirmation'; end if;
  if path is distinct from old.file_path and path not like auth.uid()::text || '/%' then raise exception 'That file is not yours'; end if;
  if char_length(btrim(coalesce(p_venue, ''))) < 2 or char_length(btrim(coalesce(p_contact, ''))) < 3 then raise exception 'Give the venue and the person who confirmed your booking'; end if;
  if ph !~ '^[0-9+][0-9]{8,15}$' then raise exception 'Give the venue contact’s phone number'; end if;
  if c.id is not null and (ph = c.phone or lower(btrim(p_contact)) = lower(c.legal_name)) then raise exception 'The venue contact must be someone other than you'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) < 3 then raise exception 'Give the booking reference or invoice number'; end if;
  insert into public.event_venue_proofs (event_id, venue_name, contact_name, contact_phone, booking_ref, file_path, file_sha, submitted_by)
  values (p_event, btrim(p_venue), btrim(p_contact), ph, left(btrim(p_reference), 80), path, left(coalesce(p_file_sha, ''), 64), auth.uid())
  on conflict (event_id) do update set venue_name = excluded.venue_name, contact_name = excluded.contact_name, contact_phone = excluded.contact_phone,
    booking_ref = excluded.booking_ref, file_path = excluded.file_path,
    file_sha = case when excluded.file_path = public.event_venue_proofs.file_path then public.event_venue_proofs.file_sha else excluded.file_sha end,
    submitted_by = case when excluded.file_path = public.event_venue_proofs.file_path then public.event_venue_proofs.submitted_by else excluded.submitted_by end, updated_at = now();
end $$;
revoke execute on function public.save_venue_proof(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.save_venue_proof(uuid, text, text, text, text, text, text) to authenticated;

create or replace function public.submit_event_for_sales_review(p_event uuid, p_note text default '') returns text
language plpgsql security definer set search_path = '' as $$
declare ev public.events; c public.organiser_credentials; v public.event_venue_proofs;
begin
  if not public.can_manage_event(p_event) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into ev from public.events where id = p_event for update;
  if ev.sales_review not in ('not_submitted', 'rejected') then raise exception 'This event is already %', replace(ev.sales_review, '_', ' '); end if;
  if ev.status <> 'active' then raise exception 'Only active events can open ticket sales'; end if;
  c := public.event_credential(p_event);
  if c.id is null or c.status = 'rejected' or (c.status = 'verified' and c.verified_at < now() - interval '1 year') then
    raise exception 'Add your organiser details before submitting';
  end if;
  select * into v from public.event_venue_proofs where event_id = p_event;
  if v.event_id is null then raise exception 'Add this event’s venue booking before submitting'; end if;
  -- the documents travel with the event, so reviewers (and only they and the managers) can open them
  delete from public.event_evidence where event_id = p_event and status = 'pending' and note like 'Seller check:%';
  insert into public.event_evidence (event_id, kind, note, file_path, submitted_by) values
    (p_event, case when c.kind = 'business' then 'business_registration' else 'organiser_identity' end, left('Seller check: ' || c.legal_name, 1000), c.file_path, c.uploaded_by),
    (p_event, 'venue_authorisation', left('Seller check: ' || v.venue_name || ', ref ' || v.booking_ref, 1000), v.file_path, v.submitted_by);
  update public.events set sales_review = 'submitted', sales_review_note = left(coalesce(p_note, ''), 1000) where id = p_event;
  insert into public.event_sales_decisions (event_id, from_status, to_status, actor, reason) values (p_event, ev.sales_review, 'submitted', auth.uid(), left(coalesce(p_note, ''), 1000));
  return 'submitted';
end $$;

create or replace function public.admin_verify_organiser(p_id uuid, p_status text, p_reason text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare c public.organiser_credentials;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('verified', 'rejected') then raise exception 'bad status'; end if;
  select * into c from public.organiser_credentials where id = p_id for update;
  if not found then raise exception 'Not found'; end if;
  if c.user_id = auth.uid() or (c.organization_id is not null and public.org_role(c.organization_id) is not null) then
    raise exception 'You cannot verify yourself or your organisation' using errcode = '42501';
  end if;
  if p_status = 'rejected' and btrim(coalesce(p_reason, '')) = '' then raise exception 'Give a reason the organiser can act on'; end if;
  update public.organiser_credentials set status = p_status, review_reason = left(coalesce(p_reason, ''), 500), reviewed_by = auth.uid(),
         verified_at = case when p_status = 'verified' then now() end where id = p_id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'organiser.' || p_status, 'organiser_credentials', p_id, jsonb_build_object('reason', p_reason));
end $$;
revoke execute on function public.admin_verify_organiser(uuid, text, text) from public, anon;
grant execute on function public.admin_verify_organiser(uuid, text, text) to authenticated;

-- An event is approved only once its organiser is verified.
create or replace function public.trg_organiser_must_be_verified() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c public.organiser_credentials;
begin
  if new.sales_review = 'approved' and old.sales_review in ('submitted', 'under_review') then
    c := public.event_credential(new.id);
    if c.id is null or c.status <> 'verified' or c.verified_at < now() - interval '1 year' then
      raise exception 'Verify the organiser’s details before approving sales';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_organiser_must_be_verified() from public, anon, authenticated;
drop trigger if exists organiser_must_be_verified on public.events;
create trigger organiser_must_be_verified before update of sales_review on public.events
  for each row execute function public.trg_organiser_must_be_verified();

-- A new venue or day on an approved event goes back to review (tickets already sold stay valid).
create or replace function public.trg_sales_recheck() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.sales_review = 'approved' and new.sales_review = 'approved' and not public.is_admin()
     and (new.venue is distinct from old.venue or new.address is distinct from old.address or new.starts_at::date is distinct from old.starts_at::date) then
    new.sales_review := 'submitted';
    new.sales_review_note := 'The venue or date changed, so VYBE checks it again before selling more tickets.';
    delete from public.event_venue_proofs where event_id = new.id and lower(venue_name) is distinct from lower(coalesce(new.venue, venue_name));
    insert into public.event_sales_decisions (event_id, from_status, to_status, actor, reason) values (new.id, 'approved', 'submitted', auth.uid(), new.sales_review_note);
  end if;
  return new;
end $$;
revoke execute on function public.trg_sales_recheck() from public, anon, authenticated;
drop trigger if exists sales_recheck on public.events;
create trigger sales_recheck before update of venue, address, starts_at on public.events
  for each row execute function public.trg_sales_recheck();

-- The documents are not cleared away as unused. Later updates patch media_in_use, so this adds to it rather than replacing it.
create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;
select pg_temp.patch('public.media_in_use(text)',
  'or exists (select 1 from public.event_evidence ev where ev.file_path = x)',
  'or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.organiser_credentials oc where oc.file_path = x)
      or exists (select 1 from public.event_venue_proofs vp where vp.file_path = x)');
