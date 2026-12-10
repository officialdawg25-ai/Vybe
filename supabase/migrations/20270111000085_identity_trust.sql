-- Migration 85: VYBE Identity and VYBE Trust (Phases 4–6 of the identity, experience and trust work).
--   * Personal World: one view of a member's interests, experiences, contributions, opportunities and credentials,
--     each section with its own audience (everyone / friends / only me), enforced here, never only in the app.
--   * Trust facts between two people ("you both went to 2 plans"). No trust score, rank or number about a person.
--   * Scoped verification: requests, link/reference evidence, staff review, credentials and a full event log.
--     Credentials are issued only by staff through these functions: the app can never issue one.
--     Personal ID checks need an identity provider, which is not connected, so that scope is refused.
--     No identity documents or biometrics are collected. Evidence is removed 90 days after a decision.
--   * Trust Passport: share one credential with one person, one plan's people or anyone holding a link; revocable, with expiry.
-- Additive only. The paid "VYBE Verified" tick (badge_orders, profiles.verified_until) is not changed.

insert into public.feature_switches (key, note) values
  ('identity_world', 'Personal World on profiles'),
  ('verification_centre', 'Requests for scoped verification'),
  ('trust_passport', 'Sharing credentials')
on conflict (key) do nothing;

-- ---------------------------------------------------------------- section audiences
create table if not exists public.profile_sections (
  user_id uuid not null references public.profiles(id) on delete cascade,
  section text not null check (section in ('interests', 'experiences', 'contributions', 'opportunities', 'credentials')),
  audience text not null check (audience in ('everyone', 'friends', 'only_me')),
  updated_at timestamptz not null default now(),
  primary key (user_id, section)
);
alter table public.profile_sections enable row level security;
drop policy if exists profile_sections_own on public.profile_sections;
create policy profile_sections_own on public.profile_sections for select to authenticated using (user_id = auth.uid());
revoke all on public.profile_sections from anon, authenticated;
grant select on public.profile_sections to authenticated;

-- Defaults: interests, contributions, opportunities and credentials for everyone; experiences (where you have been) for friends.
create or replace function public.section_audience(p_user uuid, p_section text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select audience from public.profile_sections where user_id = p_user and section = p_section),
    case p_section when 'experiences' then 'friends' else 'everyone' end)
$$;
create or replace function public.can_see_section(p_user uuid, p_section text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() = p_user or (
    not public.is_blocked(auth.uid(), p_user)
    and case public.section_audience(p_user, p_section)
      when 'everyone' then true
      when 'friends' then public.are_friends(auth.uid(), p_user)
      else false end
    -- members under 18 show sections to friends only, whatever they chose
    and (not public.is_minor(p_user) or public.are_friends(auth.uid(), p_user)))
$$;
create or replace function public.set_section_audience(p_section text, p_audience text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  insert into public.profile_sections (user_id, section, audience) values (auth.uid(), p_section, p_audience)
  on conflict (user_id, section) do update set audience = excluded.audience, updated_at = now();
end $$;

-- ---------------------------------------------------------------- verification
create table if not exists public.verification_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  scope text not null check (scope in ('account', 'professional', 'organisation', 'organiser', 'achievement', 'personal_id')),
  claim text not null check (char_length(btrim(claim)) between 3 and 200),
  organization_id uuid references public.organizations(id) on delete cascade,
  state text not null default 'submitted' check (state in ('submitted', 'in_review', 'more_info', 'approved', 'rejected', 'withdrawn', 'expired', 'revoked')),
  reviewer uuid references public.profiles(id) on delete set null,
  decision_note text not null default '' check (char_length(decision_note) <= 1000),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  purge_after timestamptz,
  created_at timestamptz not null default now(),
  check (scope <> 'organisation' or organization_id is not null)
);
create index if not exists verification_requests_user_idx on public.verification_requests (user_id, created_at desc);
create index if not exists verification_requests_queue_idx on public.verification_requests (state, submitted_at) where state in ('submitted', 'in_review');
create unique index if not exists verification_requests_open_once on public.verification_requests (user_id, scope, coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where state in ('submitted', 'in_review', 'more_info');

create table if not exists public.verification_evidence (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.verification_requests(id) on delete cascade,
  kind text not null check (kind in ('link', 'reference', 'note')),
  value text not null check (char_length(btrim(value)) between 3 and 500),
  created_at timestamptz not null default now(),
  check (kind <> 'link' or value ~* '^https://[^\s]+$')
);
create index if not exists verification_evidence_req_idx on public.verification_evidence (request_id);

create table if not exists public.verification_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.verification_requests(id) on delete cascade,
  actor uuid references public.profiles(id) on delete set null,
  step text not null check (step in ('submitted', 'evidence_added', 'review_started', 'more_info_requested', 'resubmitted', 'approved', 'rejected',
    'withdrawn', 'credential_issued', 'credential_shared', 'share_revoked', 'credential_expired', 'credential_revoked', 'evidence_purged')),
  note text not null default '' check (char_length(note) <= 1000),
  at timestamptz not null default now()
);
create index if not exists verification_events_req_idx on public.verification_events (request_id, at);

create table if not exists public.verification_credentials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  request_id uuid not null unique references public.verification_requests(id) on delete cascade,
  scope text not null,
  label text not null check (char_length(btrim(label)) between 3 and 80),
  organization_id uuid references public.organizations(id) on delete set null,
  issued_by uuid references public.profiles(id) on delete set null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoke_reason text not null default '' check (char_length(revoke_reason) <= 500),
  check (expires_at > issued_at)
);
create index if not exists verification_credentials_user_idx on public.verification_credentials (user_id) where revoked_at is null;

create table if not exists public.trust_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  credential_id uuid not null references public.verification_credentials(id) on delete cascade,
  audience text not null check (audience in ('person', 'plan', 'link')),
  target uuid,
  token text unique check (token is null or token ~ '^[a-f0-9]{32}$'),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  views integer not null default 0,
  created_at timestamptz not null default now(),
  check ((audience = 'link') = (token is not null)),
  check (audience = 'link' or target is not null)
);
create index if not exists trust_shares_user_idx on public.trust_shares (user_id, created_at desc);
create index if not exists trust_shares_target_idx on public.trust_shares (target) where revoked_at is null;

alter table public.verification_requests enable row level security;
alter table public.verification_evidence enable row level security;
alter table public.verification_events enable row level security;
alter table public.verification_credentials enable row level security;
alter table public.trust_shares enable row level security;
drop policy if exists vreq_read on public.verification_requests;
create policy vreq_read on public.verification_requests for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists vev_read on public.verification_evidence;
create policy vev_read on public.verification_evidence for select to authenticated
  using (exists (select 1 from public.verification_requests r where r.id = request_id and (r.user_id = auth.uid() or public.is_admin())));
drop policy if exists vevt_read on public.verification_events;
create policy vevt_read on public.verification_events for select to authenticated
  using (exists (select 1 from public.verification_requests r where r.id = request_id and (r.user_id = auth.uid() or public.is_admin())));
drop policy if exists vcred_read on public.verification_credentials;
create policy vcred_read on public.verification_credentials for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists tshare_read on public.trust_shares;
create policy tshare_read on public.trust_shares for select to authenticated using (user_id = auth.uid());
-- Supabase grants new tables to anon and authenticated by default; take that back so only the functions below write.
revoke all on public.verification_requests, public.verification_evidence, public.verification_events, public.verification_credentials, public.trust_shares from anon, authenticated;
grant select on public.verification_requests, public.verification_evidence, public.verification_events, public.verification_credentials, public.trust_shares to authenticated;
-- No insert/update/delete grants: only the functions below write these tables.

create or replace function public.vlog(p_request uuid, p_step text, p_note text default '') returns void
language sql security definer set search_path = '' as $$
  insert into public.verification_events (request_id, actor, step, note) values (p_request, auth.uid(), p_step, coalesce(p_note, ''))
$$;
revoke execute on function public.vlog(uuid, text, text) from public, anon, authenticated;

create or replace function public.verification_request(p_scope text, p_claim text, p_evidence jsonb default '[]', p_org uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r uuid; ev jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not public.feature_on('verification_centre') then raise exception 'Verification requests are switched off for now'; end if;
  if p_scope = 'personal_id' then raise exception 'Identity document checks need an identity provider, which VYBE has not connected yet. Nothing was collected.'; end if;
  if public.is_minor(auth.uid()) and p_scope in ('professional', 'organisation', 'organiser') then raise exception 'This check is for members 18 and older'; end if;
  if p_scope = 'organisation' and coalesce(public.org_role(p_org), '') not in ('owner', 'admin') then raise exception 'Only an owner or admin can ask to verify an organisation' using errcode = '42501'; end if;
  if jsonb_typeof(coalesce(p_evidence, '[]')) <> 'array' or jsonb_array_length(coalesce(p_evidence, '[]')) > 10 then raise exception 'Add up to 10 pieces of evidence'; end if;
  if (select count(*) from public.verification_requests where user_id = auth.uid() and submitted_at > now() - interval '1 day') >= 5 then raise exception 'Too many requests today. Try again tomorrow.'; end if;
  insert into public.verification_requests (user_id, scope, claim, organization_id) values (auth.uid(), p_scope, btrim(p_claim), case when p_scope = 'organisation' then p_org end) returning id into r;
  perform public.vlog(r, 'submitted');
  for ev in select * from jsonb_array_elements(coalesce(p_evidence, '[]')) loop
    insert into public.verification_evidence (request_id, kind, value) values (r, ev->>'kind', btrim(ev->>'value'));
  end loop;
  if jsonb_array_length(coalesce(p_evidence, '[]')) > 0 then perform public.vlog(r, 'evidence_added', jsonb_array_length(p_evidence) || ' item(s)'); end if;
  return r;
exception when unique_violation then raise exception 'You already have an open request for this';
end $$;

-- Add evidence while a request is open or more information was asked for; resubmits it.
create or replace function public.verification_add_evidence(p_request uuid, p_kind text, p_value text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.verification_requests;
begin
  select * into r from public.verification_requests where id = p_request and user_id = auth.uid() for update;
  if not found then raise exception 'Request not found'; end if;
  if r.state not in ('submitted', 'more_info') then raise exception 'This request is not open for evidence'; end if;
  if (select count(*) from public.verification_evidence where request_id = p_request) >= 10 then raise exception 'Up to 10 pieces of evidence'; end if;
  insert into public.verification_evidence (request_id, kind, value) values (p_request, p_kind, btrim(p_value));
  perform public.vlog(p_request, 'evidence_added');
  if r.state = 'more_info' then update public.verification_requests set state = 'submitted', submitted_at = now() where id = p_request; perform public.vlog(p_request, 'resubmitted'); end if;
end $$;

create or replace function public.verification_withdraw(p_request uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.verification_requests set state = 'withdrawn', decided_at = now(), purge_after = now()
  where id = p_request and user_id = auth.uid() and state in ('submitted', 'in_review', 'more_info');
  if not found then raise exception 'Nothing to withdraw'; end if;
  delete from public.verification_evidence where request_id = p_request;
  perform public.vlog(p_request, 'withdrawn');
end $$;

-- Staff: the queue, oldest first, with evidence.
create or replace function public.admin_verification_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', r.id, 'scope', r.scope, 'claim', r.claim, 'state', r.state, 'submitted_at', r.submitted_at,
    'user', (select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path, 'joined', p.created_at) from public.profiles p where p.id = r.user_id),
    'organization', (select jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug) from public.organizations o where o.id = r.organization_id),
    'evidence', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'value', e.value) order by e.created_at) from public.verification_evidence e where e.request_id = r.id), '[]')
  ) order by r.submitted_at) from public.verification_requests r where r.state in ('submitted', 'in_review')), '[]');
end $$;

-- Staff decision. Approving issues a credential (the only way one is ever created).
create or replace function public.admin_verification_decide(p_request uuid, p_decision text, p_note text default '', p_label text default null, p_valid_days integer default 365) returns uuid
language plpgsql security definer set search_path = '' as $$
declare r public.verification_requests; c uuid;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into r from public.verification_requests where id = p_request for update;
  if not found then raise exception 'Request not found'; end if;
  if r.user_id = auth.uid() then raise exception 'You cannot review your own request' using errcode = '42501'; end if;
  if r.state not in ('submitted', 'in_review', 'more_info') then raise exception 'This request is already decided'; end if;
  case p_decision
    when 'review' then
      update public.verification_requests set state = 'in_review', reviewer = auth.uid() where id = p_request;
      perform public.vlog(p_request, 'review_started');
    when 'more_info' then
      if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Say what else is needed'; end if;
      update public.verification_requests set state = 'more_info', reviewer = auth.uid(), decision_note = btrim(p_note) where id = p_request;
      perform public.vlog(p_request, 'more_info_requested', p_note);
    when 'reject' then
      if char_length(btrim(coalesce(p_note, ''))) < 5 then raise exception 'Give the member a reason'; end if;
      update public.verification_requests set state = 'rejected', reviewer = auth.uid(), decision_note = btrim(p_note), decided_at = now(), purge_after = now() + interval '90 days' where id = p_request;
      perform public.vlog(p_request, 'rejected', p_note);
    when 'approve' then
      if p_valid_days is null or p_valid_days < 30 or p_valid_days > 1095 then raise exception 'A credential lasts 30 days to 3 years'; end if;
      update public.verification_requests set state = 'approved', reviewer = auth.uid(), decision_note = coalesce(btrim(p_note), ''), decided_at = now(), purge_after = now() + interval '90 days' where id = p_request;
      perform public.vlog(p_request, 'approved', p_note);
      insert into public.verification_credentials (user_id, request_id, scope, label, organization_id, issued_by, expires_at)
      values (r.user_id, r.id, r.scope, coalesce(nullif(btrim(p_label), ''), case r.scope
          when 'account' then 'Authentic account' when 'professional' then 'Verified professional' when 'organisation' then 'Verified organisation'
          when 'organiser' then 'Verified organiser' when 'achievement' then 'Verified achievement' else 'Verified' end),
        r.organization_id, auth.uid(), now() + make_interval(days => p_valid_days))
      returning id into c;
      perform public.vlog(p_request, 'credential_issued');
    else raise exception 'Unknown decision';
  end case;
  if p_decision <> 'review' then perform public.notify(r.user_id, 'verification_update', null, 'verification', r.id, 'vr:' || r.id || ':' || p_decision || ':' || extract(epoch from now())::bigint); end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'verification.' || p_decision, 'verification', r.id, jsonb_build_object('scope', r.scope));
  return c;
end $$;

create or replace function public.admin_credential_revoke(p_credential uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.verification_credentials;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Give a reason'; end if;
  update public.verification_credentials set revoked_at = now(), revoke_reason = btrim(p_reason) where id = p_credential and revoked_at is null returning * into c;
  if not found then raise exception 'Credential not found or already revoked'; end if;
  update public.verification_requests set state = 'revoked' where id = c.request_id;
  update public.trust_shares set revoked_at = now() where credential_id = c.id and revoked_at is null;
  perform public.vlog(c.request_id, 'credential_revoked', p_reason);
  perform public.notify(c.user_id, 'verification_update', null, 'verification', c.request_id, 'vrr:' || c.id);
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'verification.revoke', 'verification', c.request_id, jsonb_build_object('credential', c.id));
end $$;

-- Housekeeping: expire credentials and remove evidence after the retention period. Runs from pg_cron when available,
-- and on every queue view, so it does not depend on cron.
create or replace function public.verification_housekeeping() returns void
language plpgsql security definer set search_path = '' as $$
declare x record;
begin
  for x in update public.verification_requests r set state = 'expired' from public.verification_credentials c
    where c.request_id = r.id and r.state = 'approved' and c.revoked_at is null and c.expires_at < now() returning r.id loop
    insert into public.verification_events (request_id, step) values (x.id, 'credential_expired');
  end loop;
  for x in select r.id from public.verification_requests r where r.purge_after < now() and exists (select 1 from public.verification_evidence e where e.request_id = r.id) loop
    delete from public.verification_evidence where request_id = x.id;
    insert into public.verification_events (request_id, step) values (x.id, 'evidence_purged');
  end loop;
end $$;
revoke execute on function public.verification_housekeeping() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-verification-housekeeping', '17 3 * * *', 'select public.verification_housekeeping()');
  end if;
exception when others then null;
end $$;

-- Valid credentials (not revoked, not expired).
create or replace function public.credential_valid(c public.verification_credentials) returns boolean
language sql stable set search_path = '' as $$ select c.revoked_at is null and c.expires_at > now() $$;

-- Is this credential shared with the caller through the Passport?
create or replace function public.credential_shared_with_me(p_credential uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.trust_shares s where s.credential_id = p_credential and s.revoked_at is null and s.expires_at > now()
    and ((s.audience = 'person' and s.target = auth.uid())
      or (s.audience = 'plan' and (exists (select 1 from public.event_rsvps r where r.event_id = s.target and r.user_id = auth.uid() and r.status in ('going', 'maybe', 'invited'))
        or exists (select 1 from public.events e where e.id = s.target and e.host = auth.uid())))))
$$;

create or replace function public.my_verification() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'enabled', public.feature_on('verification_centre'), 'passport', public.feature_on('trust_passport'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'scope', r.scope, 'claim', r.claim, 'state', r.state, 'note', r.decision_note,
        'submitted_at', r.submitted_at, 'decided_at', r.decided_at, 'purge_after', r.purge_after,
        'evidence', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'value', e.value) order by e.created_at) from public.verification_evidence e where e.request_id = r.id), '[]'),
        'history', coalesce((select jsonb_agg(jsonb_build_object('step', v.step, 'at', v.at) order by v.at) from public.verification_events v where v.request_id = r.id), '[]')
      ) order by r.created_at desc) from public.verification_requests r where r.user_id = auth.uid()), '[]'),
    'credentials', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'scope', c.scope, 'label', c.label, 'issued_at', c.issued_at, 'expires_at', c.expires_at,
        'revoked', c.revoked_at is not null, 'valid', public.credential_valid(c))
      order by c.issued_at desc) from public.verification_credentials c where c.user_id = auth.uid()), '[]'),
    'shares', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'credential_id', s.credential_id, 'audience', s.audience, 'token', s.token, 'expires_at', s.expires_at,
        'revoked', s.revoked_at is not null, 'views', s.views,
        'target_name', case s.audience when 'person' then (select coalesce(p.display_name, p.username) from public.profiles p where p.id = s.target)
          when 'plan' then (select e.title from public.events e where e.id = s.target) end)
      order by s.created_at desc) from public.trust_shares s where s.user_id = auth.uid()), '[]'))
$$;

-- ---------------------------------------------------------------- Trust Passport
create or replace function public.passport_share(p_credential uuid, p_audience text, p_target uuid default null, p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.verification_credentials; tok text; sid uuid;
begin
  if not public.feature_on('trust_passport') then raise exception 'Sharing credentials is switched off for now'; end if;
  select * into c from public.verification_credentials where id = p_credential and user_id = auth.uid();
  if not found or not public.credential_valid(c) then raise exception 'Only a valid credential of yours can be shared'; end if;
  if p_days is null or p_days < 1 or p_days > 365 then raise exception 'Share for 1 to 365 days'; end if;
  if p_audience = 'person' and (p_target is null or p_target = auth.uid() or public.is_blocked(auth.uid(), p_target) or not exists (select 1 from public.profiles where id = p_target)) then
    raise exception 'Choose someone to share with';
  end if;
  if p_audience = 'plan' and coalesce(public.plan_role(p_target), '') not in ('host', 'going', 'maybe') then raise exception 'You can share with a plan you are taking part in'; end if;
  if (select count(*) from public.trust_shares where user_id = auth.uid() and revoked_at is null and expires_at > now()) >= 50 then raise exception 'Up to 50 active shares'; end if;
  if p_audience = 'link' then tok := md5(gen_random_uuid()::text || clock_timestamp()::text); end if;
  insert into public.trust_shares (user_id, credential_id, audience, target, token, expires_at)
  values (auth.uid(), c.id, p_audience, case when p_audience = 'link' then null else p_target end, tok, now() + make_interval(days => p_days)) returning id into sid;
  perform public.vlog(c.request_id, 'credential_shared', p_audience);
  return jsonb_build_object('id', sid, 'token', tok);
end $$;

create or replace function public.passport_revoke(p_share uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.trust_shares;
begin
  update public.trust_shares set revoked_at = now() where id = p_share and user_id = auth.uid() and revoked_at is null returning * into s;
  if not found then raise exception 'Nothing to stop sharing'; end if;
  perform public.vlog((select request_id from public.verification_credentials where id = s.credential_id), 'share_revoked', s.audience);
end $$;

-- Anyone signed in with the link sees the credential, who holds it and whether it is valid now. Nothing else.
create or replace function public.passport_view(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.trust_shares; c public.verification_credentials; p public.profiles;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into s from public.trust_shares where token = p_token;
  if not found or s.revoked_at is not null or s.expires_at < now() then return jsonb_build_object('valid', false, 'reason', 'This link was stopped or has expired.'); end if;
  select * into c from public.verification_credentials where id = s.credential_id;
  select * into p from public.profiles where id = s.user_id;
  update public.trust_shares set views = views + 1 where id = s.id;
  return jsonb_build_object('valid', public.credential_valid(c), 'reason', case when public.credential_valid(c) then null else 'This credential is no longer valid.' end,
    'label', c.label, 'scope', c.scope, 'issued_at', c.issued_at, 'expires_at', c.expires_at, 'shared_until', s.expires_at,
    'holder', jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path));
end $$;

-- ---------------------------------------------------------------- Personal World
create or replace function public.profile_world(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); mine boolean; res jsonb;
begin
  if me is null or not exists (select 1 from public.profiles where id = p_user) then return null; end if;
  if public.is_blocked(me, p_user) then return null; end if;
  if not public.feature_on('identity_world') then return jsonb_build_object('enabled', false); end if;
  mine := me = p_user;
  res := jsonb_build_object('enabled', true, 'mine', mine,
    'audiences', case when mine then jsonb_build_object(
      'interests', public.section_audience(p_user, 'interests'), 'experiences', public.section_audience(p_user, 'experiences'),
      'contributions', public.section_audience(p_user, 'contributions'), 'opportunities', public.section_audience(p_user, 'opportunities'),
      'credentials', public.section_audience(p_user, 'credentials')) end);
  -- Credentials: valid ones, if the section is visible to the caller or a credential was shared with them.
  res := res || jsonb_build_object('credentials', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'scope', c.scope, 'label', c.label, 'issued_at', c.issued_at, 'expires_at', c.expires_at,
      'shared', not public.can_see_section(p_user, 'credentials')) order by c.issued_at)
    from public.verification_credentials c where c.user_id = p_user and public.credential_valid(c)
      and (public.can_see_section(p_user, 'credentials') or public.credential_shared_with_me(c.id))), '[]'));
  if public.can_see_section(p_user, 'interests') then
    res := res || jsonb_build_object('interests', (select to_jsonb(p.interests) from public.profiles p where p.id = p_user));
  end if;
  if public.can_see_section(p_user, 'experiences') then
    res := res || jsonb_build_object('experiences', coalesce((select jsonb_agg(x order by x->>'starts_at' desc) from (
      select jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at, 'city', e.city, 'plan_kind', e.plan_kind, 'cover_path', e.cover_path,
        'recap', (select xp.short_code from public.experiences xp where xp.event_id = e.id and xp.state in ('published', 'preserved') and xp.visibility = 'public' and xp.hidden_at is null)) as x
      from public.events e
      where coalesce(e.ends_at, e.starts_at + interval '6 hours') < now() and e.status in ('active', 'completed') and public.can_view_event(e)
        and (e.host = p_user or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = p_user and r.status = 'going'
          and (mine or r.visibility = 'public' or (r.visibility = 'friends' and public.are_friends(me, p_user)))))
      order by e.starts_at desc limit 12) z), '[]'));
  end if;
  if public.can_see_section(p_user, 'contributions') then
    res := res || jsonb_build_object('contributions', jsonb_build_object(
      'plans_hosted', (select count(*) from public.events e where e.host = p_user and e.status in ('active', 'completed') and e.visibility = 'public'),
      'communities', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'role', m.role) order by c.name)
        from public.community_members m join public.communities c on c.id = m.community_id
        where m.user_id = p_user and m.status = 'active' and (public.community_is_public(c.id) or public.is_community_member(c.id))), '[]'),
      'memories_made', (select count(*) from public.experiences x where x.owner = p_user and x.state in ('published', 'preserved') and x.visibility = 'public' and x.hidden_at is null)));
  end if;
  if public.can_see_section(p_user, 'opportunities') then
    res := res || jsonb_build_object('opportunities', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'kind', o.kind) order by o.created_at desc)
      from (select * from public.opportunities o where o.created_by = p_user and o.status = 'open' order by o.created_at desc limit 6) o), '[]'));
  end if;
  -- Facts the two of you share. Counts of real shared records only; never a score.
  if not mine then
    res := res || jsonb_build_object('shared', jsonb_build_object(
      'friends', public.are_friends(me, p_user),
      'mutual_friends', (select count(*) from (
          select case when f.requester = me then f.addressee else f.requester end as u from public.friendships f
          where f.status = 'accepted' and me in (f.requester, f.addressee)
          intersect
          select case when f.requester = p_user then f.addressee else f.requester end from public.friendships f
          where f.status = 'accepted' and p_user in (f.requester, f.addressee)) m),
      'communities', (select count(*) from public.community_members a join public.community_members b on b.community_id = a.community_id
        where a.user_id = me and b.user_id = p_user and a.status = 'active' and b.status = 'active'),
      'plans', (select count(distinct e.id) from public.events e
        where (e.host = me or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me and r.status = 'going'))
          and (e.host = p_user or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = p_user and r.status = 'going'))
          and coalesce(e.ends_at, e.starts_at + interval '6 hours') < now())));
    -- What you can do together, from what they have open.
    res := res || jsonb_build_object('can', jsonb_build_object(
      'book', exists (select 1 from public.booking_services b where b.creator = p_user and b.active),
      'plans', (select count(*) from public.events e where e.host = p_user and e.starts_at > now() and e.status = 'active' and public.can_view_event(e)),
      'opportunities', exists (select 1 from public.opportunities o where o.created_by = p_user and o.status = 'open')));
  end if;
  return res;
end $$;

revoke execute on function public.section_audience(uuid, text), public.can_see_section(uuid, text), public.set_section_audience(text, text),
  public.verification_request(text, text, jsonb, uuid), public.verification_add_evidence(uuid, text, text), public.verification_withdraw(uuid),
  public.admin_verification_queue(), public.admin_verification_decide(uuid, text, text, text, integer), public.admin_credential_revoke(uuid, text),
  public.credential_shared_with_me(uuid), public.my_verification(), public.passport_share(uuid, text, uuid, integer), public.passport_revoke(uuid),
  public.passport_view(text), public.profile_world(uuid) from public, anon;
grant execute on function public.section_audience(uuid, text), public.can_see_section(uuid, text), public.set_section_audience(text, text),
  public.verification_request(text, text, jsonb, uuid), public.verification_add_evidence(uuid, text, text), public.verification_withdraw(uuid),
  public.admin_verification_queue(), public.admin_verification_decide(uuid, text, text, text, integer), public.admin_credential_revoke(uuid, text),
  public.credential_shared_with_me(uuid), public.my_verification(), public.passport_share(uuid, text, uuid, integer), public.passport_revoke(uuid),
  public.passport_view(text), public.profile_world(uuid) to authenticated;
