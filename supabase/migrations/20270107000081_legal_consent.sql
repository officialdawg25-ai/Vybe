-- Migration 81: legal documents and members' consent records.
-- One row per document version (terms, privacy, music library and player, ...). A member's acceptance is recorded by the
-- server (accept_legal) with the exact version and time; the app never writes consent rows itself. Additive only.

create table if not exists public.legal_documents (
  doc text not null check (doc ~ '^[a-z][a-z-]{1,30}$'),
  version text not null check (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  title text not null check (char_length(title) between 1 and 120),
  requires_consent boolean not null default false,       -- members must Agree and continue before using what it covers
  published_at timestamptz not null default now(),
  primary key (doc, version)
);
alter table public.legal_documents enable row level security;
drop policy if exists legal_documents_read on public.legal_documents;
create policy legal_documents_read on public.legal_documents for select to anon, authenticated using (true);
grant select on public.legal_documents to anon, authenticated;

create table if not exists public.user_consents (
  user_id uuid not null references auth.users(id) on delete cascade,
  doc text not null,
  version text not null,
  accepted_at timestamptz not null default now(),
  source text not null default 'app' check (source ~ '^[a-z][a-z0-9_-]{0,30}$'),   -- where: terms page, onboarding, music, player
  primary key (user_id, doc, version),
  foreign key (doc, version) references public.legal_documents(doc, version)
);
alter table public.user_consents enable row level security;
drop policy if exists user_consents_own on public.user_consents;
create policy user_consents_own on public.user_consents for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.user_consents from anon, authenticated;
grant select on public.user_consents to authenticated;

-- The current version of each document (the latest published).
create or replace view public.legal_current with (security_invoker = true) as
  select distinct on (doc) doc, version, title, requires_consent, published_at
  from public.legal_documents where published_at <= now()
  order by doc, published_at desc, version desc;
grant select on public.legal_current to anon, authenticated;

-- Which of the given documents (default: all that need consent) the caller has not accepted in their current version.
create or replace function public.legal_pending(p_docs text[] default null)
returns table (doc text, version text, title text)
language sql stable security invoker set search_path = public as $$
  select c.doc, c.version, c.title from public.legal_current c
  where (p_docs is null and c.requires_consent or c.doc = any(p_docs))
    and auth.uid() is not null
    and not exists (select 1 from public.user_consents u where u.user_id = auth.uid() and u.doc = c.doc and u.version = c.version)
  order by c.doc
$$;
grant execute on function public.legal_pending(text[]) to authenticated;

-- Records the caller's acceptance of the CURRENT version of each document (a stale version is refused, so a member can
-- never be recorded as accepting text they were not shown). Accepting the terms also fills profile_private.terms_accepted_at.
create or replace function public.accept_legal(p_docs text[], p_versions text[], p_source text default 'app')
returns int language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int := 0; i int; cur text;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_docs is null or p_versions is null or cardinality(p_docs) <> cardinality(p_versions) or cardinality(p_docs) not between 1 and 10 then
    raise exception 'Choose what you agree to' using errcode = '22023';
  end if;
  if p_source is null or p_source !~ '^[a-z][a-z0-9_-]{0,30}$' then p_source := 'app'; end if;
  for i in 1 .. cardinality(p_docs) loop
    select version into cur from public.legal_current where doc = p_docs[i];
    if cur is null then raise exception 'Unknown document %', p_docs[i] using errcode = '22023'; end if;
    if cur <> p_versions[i] then raise exception 'This document has been updated. Read the new version first.' using errcode = '22023'; end if;
    insert into public.user_consents (user_id, doc, version, source) values (uid, p_docs[i], cur, p_source)
      on conflict (user_id, doc, version) do nothing;
    n := n + 1;
    if p_docs[i] = 'terms' then
      insert into public.profile_private (user_id, terms_accepted_at) values (uid, now())
        on conflict (user_id) do update set terms_accepted_at = now();
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.accept_legal(text[], text[], text) from public, anon;
grant execute on function public.accept_legal(text[], text[], text) to authenticated;

-- Admins: how many members accepted each current version (counts only).
create or replace function public.legal_consent_counts()
returns table (doc text, version text, title text, accepted bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return query select c.doc, c.version, c.title, (select count(*) from public.user_consents u where u.doc = c.doc and u.version = c.version)
    from public.legal_current c order by c.doc;
end $$;
revoke all on function public.legal_consent_counts() from public, anon;
grant execute on function public.legal_consent_counts() to authenticated;

insert into public.legal_documents (doc, version, title, requires_consent, published_at) values
  ('terms', '2026-12-10', 'Terms of Service', true, '2026-12-10'),
  ('privacy', '2026-12-10', 'Privacy Policy', true, '2026-12-10'),
  ('guidelines', '2026-12-10', 'Community Guidelines', false, '2026-12-10'),
  ('music', '2026-12-10', 'Music Library and Player Terms', false, '2026-12-10'),
  ('copyright', '2026-12-10', 'Copyright and Takedown Policy', false, '2026-12-10'),
  ('child-safety', '2026-12-10', 'Child Safety Policy', false, '2026-12-10'),
  ('payments', '2026-12-10', 'Payments, Tickets and Refunds Policy', false, '2026-12-10'),
  ('cookies', '2026-12-10', 'Cookies and Device Storage Notice', false, '2026-12-10')
on conflict (doc, version) do nothing;
