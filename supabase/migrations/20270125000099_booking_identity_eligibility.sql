-- 99: VYBE Protected Booking, phase 1: who may be booked (identity, representatives, eligibility). No money moves here.
--
--  * protected_identities  names VYBE protects (an artist, public figure, company, brand...). Created by an administrator when
--                          an identity claim is approved. Look-alikes of a protected name are flagged for review, never silently
--                          banned: shared personal names stay possible, they just need evidence before they can take bookings.
--  * identity_claims       "this is me / I represent them", with a note and an optional file. A reviewer decides; nobody reviews
--                          their own claim.
--  * artist_representatives delegated authority (artist, manager, agent) for an organisation, always from an approved claim.
--  * artist_booking_profiles what an artist offers (services, minimum fee, lead time, deposit, cancellation policy).
--  * booking_eligibility   append-only history of live eligibility decisions. booking_eligibility_for() re-checks EVERYTHING each
--                          time it is called; assert_booking_allowed() is called by every booking function (later migrations).
--  * organizations.identity_review: set to 'pending' automatically when a new or renamed organisation's name looks like a
--                          protected one; eligibility fails until an administrator clears it.
-- Settings: platform_config.protected_booking_enabled (off), booking_buyer_fee_bps (1000 = the buyer pays 10 % on top).
-- Additive. Rollback: drop the objects below and the three columns.

alter table public.platform_config add column if not exists protected_booking_enabled boolean not null default false;
alter table public.platform_config add column if not exists booking_buyer_fee_bps integer not null default 1000 check (booking_buyer_fee_bps between 0 and 3000);
alter table public.organizations add column if not exists identity_review text not null default 'clear' check (identity_review in ('clear', 'pending', 'cleared'));

-- ----------------------------------------------------------------------------------------------------------- name tools
-- Lower case, no accents, look-alike letters (Cyrillic / Greek) and common digit swaps mapped to Latin, separators removed.
create or replace function public.normalise_name(t text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(translate(lower(coalesce(t, '')), 'àáâãäåāăąçćčďéèêëēėęěìíîïīįłñńňòóôõöøōőŕřśšşťùúûüūůűųýÿžźżаеорсухкмтвніјѕαορνυτικε0134578$@!|', 'aaaaaaaaacccdeeeeeeeeiiiiiilnnnoooooooorrssstuuuuuuuuyyzzzaeopcyxkmtbhijsaopvutikeoleastbsail'), '[^a-z0-9]+', '', 'g');
$$;

-- Words that make a name look official without being the identity itself.
create or replace function public.strip_decor(t text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(regexp_replace(public.normalise_name(t),
    '^(theofficial|therealone|therealdeal|thereal|officialaccount|official|real)', ''),
    '(officialaccount|officialpage|official|ofc|management|mgmt|agency|bookings|booking|worldwide|fanpage|fans)$', '');
$$;

-- Edit distance (small strings only: names are at most 80 characters).
create or replace function public.edit_distance(a text, b text) returns integer
language plpgsql immutable set search_path = '' as $$
declare la int := char_length(a); lb int := char_length(b); prev int[]; cur int[]; i int; j int; cost int;
begin
  if la = 0 then return lb; end if;
  if lb = 0 then return la; end if;
  if abs(la - lb) > 3 then return abs(la - lb); end if;
  prev := array(select generate_series(0, lb));
  for i in 1..la loop
    cur := array[i];
    for j in 1..lb loop
      cost := case when substr(a, i, 1) = substr(b, j, 1) then 0 else 1 end;
      cur[j + 1] := least(prev[j + 1] + 1, cur[j] + 1, prev[j] + cost);
    end loop;
    prev := cur;
  end loop;
  return prev[lb + 1];
end $$;

create table if not exists public.protected_identities (
  id uuid primary key default gen_random_uuid(),
  canonical_name text not null check (char_length(canonical_name) between 2 and 80),
  normalised_name text not null,
  stripped_name text not null,
  aliases text[] not null default '{}' check (cardinality(aliases) <= 12),
  identity_type text not null check (identity_type in ('individual_artist', 'public_figure', 'manager', 'company', 'brand', 'institution', 'government')),
  owner_org uuid references public.organizations(id) on delete set null,
  owner_profile uuid references public.profiles(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'released')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists protected_identities_norm_idx on public.protected_identities (normalised_name) where status = 'active';
create index if not exists protected_identities_strip_idx on public.protected_identities (stripped_name) where status = 'active';
create index if not exists protected_identities_org_idx on public.protected_identities (owner_org) where owner_org is not null;
create index if not exists protected_identities_profile_idx on public.protected_identities (owner_profile) where owner_profile is not null;
create index if not exists protected_identities_creator_idx on public.protected_identities (created_by) where created_by is not null;

create table if not exists public.identity_claims (
  id uuid primary key default gen_random_uuid(),
  claimant uuid not null references public.profiles(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  claimed_name text not null check (char_length(claimed_name) between 2 and 80),
  identity_type text not null check (identity_type in ('individual_artist', 'public_figure', 'manager', 'company', 'brand', 'institution', 'government')),
  protected_identity uuid references public.protected_identities(id) on delete set null,
  evidence_note text not null default '' check (char_length(evidence_note) <= 2000),
  file_path text check (file_path is null or char_length(file_path) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  review_reason text not null default '' check (char_length(review_reason) <= 500),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists identity_claims_claimant_idx on public.identity_claims (claimant, created_at desc);
create index if not exists identity_claims_org_idx on public.identity_claims (organization_id) where organization_id is not null;
create index if not exists identity_claims_status_idx on public.identity_claims (status, created_at);
create index if not exists identity_claims_identity_idx on public.identity_claims (protected_identity) where protected_identity is not null;
create index if not exists identity_claims_reviewer_idx on public.identity_claims (reviewed_by) where reviewed_by is not null;

create table if not exists public.artist_representatives (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('artist', 'manager', 'agent')),
  claim_id uuid references public.identity_claims(id) on delete set null,
  delegated_by uuid references public.profiles(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'revoked')),
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index if not exists artist_reps_user_idx on public.artist_representatives (user_id);
create index if not exists artist_reps_claim_idx on public.artist_representatives (claim_id) where claim_id is not null;
create index if not exists artist_reps_delegator_idx on public.artist_representatives (delegated_by) where delegated_by is not null;

create table if not exists public.artist_booking_profiles (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  services text[] not null default '{}' check (cardinality(services) <= 12),
  min_fee_cents bigint not null default 0 check (min_fee_cents >= 0 and min_fee_cents <= 100000000),
  lead_time_days integer not null default 7 check (lead_time_days between 0 and 365),
  deposit_bps integer not null default 3333 check (deposit_bps between 1000 and 10000),
  cancellation_policy text check (cancellation_policy is null or cancellation_policy in ('flexible', 'moderate', 'strict')),
  booking_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.booking_eligibility (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  decision text not null check (decision in ('eligible', 'incomplete', 'verify_identity', 'restricted', 'unavailable')),
  reasons text[] not null default '{}',
  checks jsonb not null default '{}'::jsonb,
  decided_at timestamptz not null default now()
);
create index if not exists booking_eligibility_org_idx on public.booking_eligibility (organization_id, decided_at desc);

alter table public.protected_identities enable row level security;
alter table public.identity_claims enable row level security;
alter table public.artist_representatives enable row level security;
alter table public.artist_booking_profiles enable row level security;
alter table public.booking_eligibility enable row level security;
drop policy if exists protected_identities_admin on public.protected_identities;
create policy protected_identities_admin on public.protected_identities for select to authenticated using (public.is_admin());
drop policy if exists identity_claims_read on public.identity_claims;
create policy identity_claims_read on public.identity_claims for select to authenticated
  using (claimant = (select auth.uid()) or public.is_admin() or (organization_id is not null and public.org_role(organization_id) in ('owner', 'admin')));
drop policy if exists artist_reps_read on public.artist_representatives;
create policy artist_reps_read on public.artist_representatives for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin() or public.org_role(organization_id) in ('owner', 'admin'));
drop policy if exists booking_profiles_read on public.artist_booking_profiles;
create policy booking_profiles_read on public.artist_booking_profiles for select to authenticated using (true);
drop policy if exists booking_eligibility_read on public.booking_eligibility;
create policy booking_eligibility_read on public.booking_eligibility for select to authenticated using (public.is_admin() or public.org_role(organization_id) in ('owner', 'admin'));
revoke all on public.protected_identities, public.identity_claims, public.artist_representatives, public.artist_booking_profiles, public.booking_eligibility from anon, authenticated;
grant select on public.protected_identities, public.identity_claims, public.artist_representatives, public.artist_booking_profiles, public.booking_eligibility to authenticated;

do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m union select unnest(array['friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started', 'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow', 'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship', 'artist_booking_update', 'artist_booking_payment', 'artist_booking_dispute', 'identity_claim'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ------------------------------------------------------------------------------------------------------- name conflicts
-- Look-alikes of protected names, for the claimant to see and a reviewer to judge. Matches: same normalised name, same name
-- once decorations (official, management...) are stripped, an alias, or one edit away on names of 6+ characters.
-- Identities the caller already owns or has an approved claim to are not conflicts.
create or replace function public.name_conflicts(p_name text, p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare n text := public.normalise_name(p_name); s text := public.strip_decor(p_name); out jsonb;
begin
  if char_length(n) < 3 then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.canonical_name, 'type', i.identity_type,
           'reason', case when i.normalised_name = n then 'same_name' when i.stripped_name = s and char_length(s) >= 3 then 'same_name_with_decoration'
                          when exists (select 1 from unnest(i.aliases) a where public.normalise_name(a) = n) then 'alias' else 'look_alike' end)), '[]'::jsonb) into out
    from public.protected_identities i
   where i.status = 'active'
     and (p_org is null or i.owner_org is distinct from p_org)
     and not exists (select 1 from public.identity_claims c where c.status = 'approved' and c.protected_identity = i.id and (c.organization_id = p_org or c.claimant = auth.uid()))
     and (i.normalised_name = n
          or (char_length(s) >= 3 and i.stripped_name = s)
          or exists (select 1 from unnest(i.aliases) a where public.normalise_name(a) = n)
          or (char_length(n) >= 6 and char_length(i.normalised_name) >= 6 and public.edit_distance(i.normalised_name, n) <= 1)
          or (char_length(s) >= 6 and char_length(i.stripped_name) >= 6 and public.edit_distance(i.stripped_name, s) <= 1));
  return out;
end $$;

-- An organisation whose name looks like a protected identity goes to identity review: it works as before, but cannot take bookings.
create or replace function public.trg_org_identity_review() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.name is not distinct from old.name then return new; end if;
  if jsonb_array_length(public.name_conflicts(new.name, new.id)) > 0 then new.identity_review := 'pending'; end if;
  return new;
end $$;
drop trigger if exists organizations_identity_review on public.organizations;
create trigger organizations_identity_review before insert or update of name on public.organizations for each row execute function public.trg_org_identity_review();
revoke execute on function public.trg_org_identity_review() from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------------------- eligibility
-- The answer is computed fresh every time from the database; nothing the browser caches is ever permission.
create or replace function public.booking_eligibility_for(p_org uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations; bp public.artist_booking_profiles; cfg public.platform_config;
  reasons text[] := '{}'; chk jsonb := '{}'::jsonb; dec text; ident boolean; payout boolean; restricted boolean;
begin
  select * into o from public.organizations where id = p_org;
  if not found then return jsonb_build_object('decision', 'unavailable', 'reasons', jsonb_build_array('not_found'), 'checks', '{}'::jsonb); end if;
  select * into cfg from public.platform_config where id;
  select * into bp from public.artist_booking_profiles where organization_id = p_org;

  chk := chk || jsonb_build_object('platform_enabled', coalesce(cfg.protected_booking_enabled, false));
  chk := chk || jsonb_build_object('kind_ok', o.kind in ('artist', 'creator'));
  ident := o.identity_review <> 'pending' and (o.verified_at is not null or exists (
            select 1 from public.protected_identities i where i.owner_org = p_org and i.status = 'active')
          or exists (select 1 from public.identity_claims c where c.organization_id = p_org and c.status = 'approved'));
  chk := chk || jsonb_build_object('identity_verified', ident, 'identity_review_clear', o.identity_review <> 'pending');
  chk := chk || jsonb_build_object('profile_complete', found and bp.organization_id is not null and cardinality(bp.services) > 0 and bp.min_fee_cents > 0);
  chk := chk || jsonb_build_object('cancellation_policy_set', bp.cancellation_policy is not null);
  select exists (select 1 from public.payout_accounts pa where pa.organization_id = p_org and pa.status = 'verified') into payout;
  chk := chk || jsonb_build_object('payout_beneficiary_verified', payout);
  select exists (select 1 from public.risk_cases r where r.subject_type = 'organization' and r.subject_id = p_org and r.status in ('open', 'monitoring', 'appealed') and r.action in ('RESTRICT_ACCOUNT', 'ESCALATE_TO_TRUST_TEAM'))
    into restricted;
  chk := chk || jsonb_build_object('no_restriction', not restricted);
  chk := chk || jsonb_build_object('booking_switched_on', coalesce(bp.booking_enabled, false));

  if not (chk->>'platform_enabled')::boolean or not (chk->>'kind_ok')::boolean then dec := 'unavailable'; reasons := reasons || (case when not (chk->>'platform_enabled')::boolean then 'platform_off' else 'wrong_kind' end);
  elsif restricted then dec := 'restricted'; reasons := reasons || 'restricted'::text;
  elsif not ident then dec := 'verify_identity'; reasons := reasons || (case when o.identity_review = 'pending' then 'identity_review_pending' else 'identity_not_verified' end);
  else
    if not (chk->>'profile_complete')::boolean then reasons := reasons || 'profile_incomplete'::text; end if;
    if not (chk->>'cancellation_policy_set')::boolean then reasons := reasons || 'cancellation_policy_missing'::text; end if;
    if not payout then reasons := reasons || 'payout_beneficiary_not_verified'::text; end if;
    if not (chk->>'booking_switched_on')::boolean then reasons := reasons || 'booking_not_switched_on'::text; end if;
    dec := case when cardinality(reasons) = 0 then 'eligible' else 'incomplete' end;
  end if;
  return jsonb_build_object('decision', dec, 'reasons', to_jsonb(reasons), 'checks', chk);
end $$;
revoke execute on function public.booking_eligibility_for(uuid) from public, anon, authenticated;     -- internal; callers use the two below and the booking functions

-- Used by every booking function: raises unless the artist can take a booking right now.
create or replace function public.assert_booking_allowed(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r jsonb := public.booking_eligibility_for(p_org);
begin
  if r->>'decision' <> 'eligible' then raise exception 'This artist cannot take bookings right now (%).', r->>'decision' using errcode = '42501'; end if;
end $$;
revoke execute on function public.assert_booking_allowed(uuid) from public, anon, authenticated;

-- What the profile screen needs: the call to action for anyone, the reasons only for the artist's own managers.
create or replace function public.booking_status(p_org uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb; mine boolean; bp public.artist_booking_profiles;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  r := public.booking_eligibility_for(p_org);
  mine := public.org_role(p_org) in ('owner', 'admin') or public.is_admin();
  select * into bp from public.artist_booking_profiles where organization_id = p_org;
  if mine and (select count(*) from public.booking_eligibility where organization_id = p_org and decision = r->>'decision' and decided_at > now() - interval '1 hour') = 0 then
    insert into public.booking_eligibility (organization_id, decision, reasons, checks) values (p_org, r->>'decision', array(select jsonb_array_elements_text(r->'reasons')), r->'checks');
  end if;
  return jsonb_build_object('decision', r->>'decision',
    'cta', case r->>'decision' when 'eligible' then 'book' when 'incomplete' then (case when mine then 'complete_setup' else 'unavailable' end)
                               when 'verify_identity' then (case when mine then 'verify_identity' else 'unavailable' end)
                               when 'restricted' then 'restricted' else 'unavailable' end,
    'reasons', case when mine then r->'reasons' else '[]'::jsonb end, 'checks', case when mine then r->'checks' else '{}'::jsonb end,
    'min_fee_cents', case when r->>'decision' = 'eligible' then bp.min_fee_cents end, 'lead_time_days', bp.lead_time_days, 'services', coalesce(to_jsonb(bp.services), '[]'::jsonb),
    'deposit_bps', bp.deposit_bps, 'cancellation_policy', bp.cancellation_policy, 'buyer_fee_bps', (select booking_buyer_fee_bps from public.platform_config where id));
end $$;

-- ---------------------------------------------------------------------------------------------------------- the artist's setup
create or replace function public.save_booking_profile(p_org uuid, p_services text[], p_min_fee_cents bigint, p_lead_days integer, p_deposit_bps integer, p_policy text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare svc text[];
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if coalesce(public.org_role(p_org), '') not in ('owner', 'admin') then raise exception 'Only the artist''s owners and admins can change booking settings' using errcode = '42501'; end if;
  if p_policy is not null and p_policy not in ('flexible', 'moderate', 'strict') then raise exception 'Choose a cancellation policy'; end if;
  select coalesce(array_agg(x), '{}') into svc from (select distinct left(btrim(s), 40) x from unnest(coalesce(p_services, '{}')) s where btrim(s) <> '' limit 12) q;
  insert into public.artist_booking_profiles (organization_id, services, min_fee_cents, lead_time_days, deposit_bps, cancellation_policy, booking_enabled, updated_at)
  values (p_org, svc, greatest(0, coalesce(p_min_fee_cents, 0)), coalesce(p_lead_days, 7), coalesce(p_deposit_bps, 3333), p_policy, coalesce(p_enabled, false), now())
  on conflict (organization_id) do update set services = excluded.services, min_fee_cents = excluded.min_fee_cents, lead_time_days = excluded.lead_time_days,
    deposit_bps = excluded.deposit_bps, cancellation_policy = excluded.cancellation_policy, booking_enabled = excluded.booking_enabled, updated_at = now();
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'booking.profile_saved', 'organization', p_org, jsonb_build_object('enabled', p_enabled));
end $$;

-- ------------------------------------------------------------------------------------------------------- identity claims
create or replace function public.submit_identity_claim(p_org uuid, p_name text, p_type text, p_note text, p_file text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); cid uuid; hit jsonb; nm text := btrim(coalesce(p_name, ''));
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_org is not null and coalesce(public.org_role(p_org), '') not in ('owner', 'admin') then raise exception 'Only the owners and admins of that page can claim for it' using errcode = '42501'; end if;
  if char_length(nm) not between 2 and 80 then raise exception 'Enter the name you are claiming'; end if;
  if p_file is not null and p_file not like me::text || '/%' then raise exception 'The file must be your own upload'; end if;
  if (select count(*) from public.identity_claims where claimant = me and created_at > now() - interval '1 day') >= 5 then raise exception 'Too many claims today. Please wait.'; end if;
  hit := public.name_conflicts(nm, p_org);
  insert into public.identity_claims (claimant, organization_id, claimed_name, identity_type, protected_identity, evidence_note, file_path)
  values (me, p_org, nm, p_type, nullif(hit->0->>'id', '')::uuid, left(coalesce(p_note, ''), 2000), p_file) returning id into cid;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (me, 'identity.claim_submitted', 'identity_claim', cid, jsonb_build_object('name', nm, 'conflicts', jsonb_array_length(hit)));
  return cid;
end $$;

-- A reviewer approves or rejects. Never your own claim. Approving creates the protected identity (or joins an existing one),
-- clears the organisation's identity review and, for a manager or agent, records the delegation.
create or replace function public.admin_decide_identity_claim(p_claim uuid, p_approve boolean, p_reason text, p_role text default 'artist') returns void
language plpgsql security definer set search_path = '' as $$
declare c public.identity_claims; pid uuid; reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into c from public.identity_claims where id = p_claim for update;
  if not found then raise exception 'Claim not found'; end if;
  if c.status <> 'pending' then raise exception 'This claim was already decided'; end if;
  if c.claimant = auth.uid() then raise exception 'You cannot review your own claim' using errcode = '42501'; end if;
  if reason is null or char_length(reason) < 3 then raise exception 'Say why'; end if;
  if p_approve then
    pid := c.protected_identity;
    if pid is not null and exists (select 1 from public.protected_identities where id = pid and (owner_org is not null or owner_profile is not null)
                                    and owner_org is distinct from c.organization_id and owner_profile is distinct from c.claimant) and p_role not in ('manager', 'agent') then
      raise exception 'That identity already belongs to someone else. Approve as a manager or agent only with the owner''s delegation, or reject.';
    end if;
    if pid is null then
      insert into public.protected_identities (canonical_name, normalised_name, stripped_name, identity_type, owner_org, owner_profile, created_by)
      values (c.claimed_name, public.normalise_name(c.claimed_name), public.strip_decor(c.claimed_name), c.identity_type, c.organization_id, case when c.organization_id is null then c.claimant end, auth.uid())
      returning id into pid;
    elsif p_role not in ('manager', 'agent') then
      update public.protected_identities set owner_org = coalesce(c.organization_id, owner_org), owner_profile = case when c.organization_id is null then c.claimant else owner_profile end where id = pid;
    end if;
    -- Pages that already carry a look-alike of this newly protected name go to identity review (the owner's own pages do not).
    update public.organizations o set identity_review = 'pending'
     where o.identity_review = 'clear' and o.id is distinct from c.organization_id
       and not exists (select 1 from public.artist_representatives r where r.organization_id = o.id and r.user_id = c.claimant)
       and (public.normalise_name(o.name) = public.normalise_name(c.claimed_name)
            or (char_length(public.strip_decor(c.claimed_name)) >= 3 and public.strip_decor(o.name) = public.strip_decor(c.claimed_name))
            or (char_length(public.normalise_name(c.claimed_name)) >= 6 and public.edit_distance(public.normalise_name(o.name), public.normalise_name(c.claimed_name)) <= 1)
            or (char_length(public.strip_decor(c.claimed_name)) >= 6 and public.edit_distance(public.strip_decor(o.name), public.strip_decor(c.claimed_name)) <= 1));
    update public.identity_claims set status = 'approved', protected_identity = pid, review_reason = left(reason, 500), reviewed_by = auth.uid(), reviewed_at = now() where id = c.id;
    if c.organization_id is not null then
      update public.organizations set identity_review = case when identity_review = 'pending' then 'cleared' else identity_review end where id = c.organization_id;
      insert into public.artist_representatives (organization_id, user_id, role, claim_id, delegated_by)
      values (c.organization_id, c.claimant, case when p_role in ('manager', 'agent') then p_role else 'artist' end, c.id, auth.uid())
      on conflict (organization_id, user_id) do update set role = excluded.role, claim_id = excluded.claim_id, status = 'active';
    end if;
  else
    update public.identity_claims set status = 'rejected', review_reason = left(reason, 500), reviewed_by = auth.uid(), reviewed_at = now() where id = c.id;
  end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), case when p_approve then 'identity.claim_approved' else 'identity.claim_rejected' end, 'identity_claim', c.id, jsonb_build_object('reason', reason));
  perform public.notify(c.claimant, 'identity_claim', null, 'identity_claim', c.id, 'idc:' || c.id);
end $$;

-- Administrators can also clear or flag an organisation's name review directly (e.g. a common name that is simply someone else).
create or replace function public.admin_set_identity_review(p_org uuid, p_state text, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_state not in ('clear', 'pending', 'cleared') then raise exception 'bad state'; end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'Say why'; end if;
  update public.organizations set identity_review = p_state where id = p_org;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'identity.review_set', 'organization', p_org, jsonb_build_object('state', p_state, 'reason', left(p_reason, 300)));
end $$;

revoke execute on function public.normalise_name(text), public.strip_decor(text), public.edit_distance(text, text), public.name_conflicts(text, uuid) from public, anon;
grant execute on function public.normalise_name(text), public.strip_decor(text), public.edit_distance(text, text), public.name_conflicts(text, uuid) to authenticated;
revoke execute on function public.booking_status(uuid), public.save_booking_profile(uuid, text[], bigint, integer, integer, text, boolean), public.submit_identity_claim(uuid, text, text, text, text),
  public.admin_decide_identity_claim(uuid, boolean, text, text), public.admin_set_identity_review(uuid, text, text) from public, anon;
grant execute on function public.booking_status(uuid), public.save_booking_profile(uuid, text[], bigint, integer, integer, text, boolean), public.submit_identity_claim(uuid, text, text, text, text),
  public.admin_decide_identity_claim(uuid, boolean, text, text), public.admin_set_identity_review(uuid, text, text) to authenticated;
