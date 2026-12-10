-- Migration 72: VYBE Intelligence Phases 3–7 on the same budget, ledger and Worker as Phase 2.
--
--   3 Recap Director       suggests a title, story note and chapter names from a recap's own captions (owner/producer only)
--   4 Discover matching    bge-m3 embeddings of public text (bios, interests, community and opportunity descriptions),
--                          run in batches by an admin and paid from the VYBE credit bank; matching falls back to the rules
--   5 Community assistant  drafts rules, a welcome post or a weekly digest for the people who run a community
--   6 Opportunity helper   structures a brief for the poster; drafts a cover note for an applicant
--     Report triage        a label and priority for moderators; it never hides, removes or bans anything
--   7 Artist assistant     drafts a press bio or release notes from the artist's own notes
--
-- The Worker fetches context through the functions below WITH THE MEMBER'S OWN SESSION plus its key, so it can only
-- ever read what that member is already allowed to see. Nothing here is written by the model except triage labels
-- and embeddings, and both go through key-checked functions. Additive only.

insert into public.ai_features (key, label, model, max_in_tokens, max_out_tokens, pool, enabled) values
  ('recap_director', 'Recap Director', 'glm-4.7-flash', 1500, 400, 'member', true),
  ('community_assist', 'Community assistant', 'glm-4.7-flash', 1500, 600, 'member', true),
  ('opportunity_assist', 'Opportunity helper', 'glm-4.7-flash', 1000, 500, 'member', true),
  ('artist_assist', 'Artist assistant', 'glm-4.7-flash', 800, 500, 'member', true),
  ('report_triage', 'Report triage', 'glm-4.7-flash', 600, 60, 'system', true),
  ('discover_embed', 'Discover matching', 'bge-m3', 8000, 0, 'system', true)
on conflict (key) do nothing;
-- bge-m3 keeps no data (embeddings only); turn the model on for the matching feature.
update public.ai_models set enabled = true where id = 'bge-m3' and not enabled;

-- ---------------------------------------------------------------- context the Worker may read (as the member)
create or replace function public.ai_ctx(p_key text, p_task text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_task = 'recap' then
    if not public.experience_manager(p_id) then return null; end if;
    select jsonb_build_object('title', x.title, 'description', x.description, 'starts_at', x.starts_at, 'ends_at', x.ends_at, 'source', x.source,
      'chapters', coalesce((select jsonb_agg(ch.title order by ch.position) from public.recap_chapters ch join public.recaps rc on rc.id = ch.recap_id where rc.experience_id = x.id), '[]'),
      'captions', coalesce((select jsonb_agg(left(a.caption, 200) order by a.captured_at) from (
          select a.caption, a.captured_at from public.recap_assets a join public.recaps rc on rc.id = a.recap_id
           where rc.experience_id = x.id and a.status = 'accepted' and btrim(a.caption) <> '' order by a.captured_at limit 60) a), '[]'),
      'items', (select count(*) from public.recap_assets a join public.recaps rc on rc.id = a.recap_id where rc.experience_id = x.id and a.status = 'accepted'))
      into r from public.experiences x where x.id = p_id;
  elsif p_task = 'community' then
    if not (public.cx_can(p_id, 'manage') or public.cx_can(p_id, 'announce')) then return null; end if;
    select jsonb_build_object('name', c.name, 'description', c.description, 'topics', to_jsonb(c.topics), 'rules', c.rules,
      'week', coalesce((select jsonb_agg(left(p.body, 200) order by p.created_at desc) from (
          select p.body, p.created_at from public.posts p where p.community_id = c.id and p.created_at > now() - interval '7 days' and btrim(p.body) <> ''
           order by p.created_at desc limit 20) p), '[]'),
      'events', coalesce((select jsonb_agg(jsonb_build_object('title', e.title, 'starts_at', e.starts_at) order by e.starts_at) from public.events e
          where e.community_id = c.id and e.status = 'active' and e.starts_at between now() and now() + interval '14 days'), '[]'))
      into r from public.communities c where c.id = p_id;
  elsif p_task = 'opportunity' then
    select jsonb_build_object('title', o.title, 'kind', o.kind, 'description', left(o.description, 1500), 'disciplines', to_jsonb(o.disciplines), 'city', o.city, 'remote', o.remote)
      into r from public.opportunities o where o.id = p_id and o.status = 'open';
  elsif p_task = 'report' then
    if not public.is_staff() then return null; end if;
    select jsonb_build_object('reason', rp.reason, 'type', rp.entity_type, 'text', left(coalesce(
        case rp.entity_type
          when 'post' then (select body from public.posts where id = rp.entity_id)
          when 'comment' then (select body from public.comments where id = rp.entity_id)
          when 'profile' then (select display_name || ' — ' || coalesce(bio, '') from public.profiles where id = rp.entity_id)
          when 'event' then (select title || ' — ' || description from public.events where id = rp.entity_id)
          when 'community' then (select name || ' — ' || description from public.communities where id = rp.entity_id)
        end, ''), 1200))
      into r from public.reports rp where rp.id = p_id;
  else
    raise exception 'Unknown task' using errcode = '22023';
  end if;
  return r;
end $$;

-- ---------------------------------------------------------------- report triage (labels only; moderators decide)
create table if not exists public.report_triage (
  report_id uuid primary key references public.reports(id) on delete cascade,
  label text not null check (label in ('spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'scam', 'other', 'not_violating')),
  priority text not null check (priority in ('low', 'normal', 'high')),
  request_id uuid references public.ai_requests(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.report_triage enable row level security;
revoke all on public.report_triage from anon, authenticated;
drop policy if exists report_triage_staff on public.report_triage;
create policy report_triage_staff on public.report_triage for select to authenticated using (public.is_staff());
grant select on public.report_triage to authenticated;

create or replace function public.ai_triage_save(p_key text, p_report uuid, p_label text, p_priority text, p_request uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.ai_worker_ok(p_key) or not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.report_triage (report_id, label, priority, request_id) values (p_report, p_label, p_priority, p_request)
    on conflict (report_id) do update set label = excluded.label, priority = excluded.priority, request_id = excluded.request_id, created_at = now();
end $$;

-- ---------------------------------------------------------------- Discover matching (embeddings)
create table if not exists public.ai_embeddings (
  kind text not null check (kind in ('profile', 'community', 'opportunity')),
  id uuid not null,
  vec real[] not null,
  hash text not null,
  updated_at timestamptz not null default now(),
  primary key (kind, id)
);
alter table public.ai_embeddings enable row level security;
revoke all on public.ai_embeddings from anon, authenticated;

-- What gets embedded: public descriptive text only (no posts, chats or private fields).
create or replace function public.ai_embed_source() returns table (kind text, id uuid, body text)
language sql stable security definer set search_path = '' as $$
  select 'profile', p.id, left(concat_ws('. ', nullif(p.display_name, ''), nullif(p.bio, ''), nullif(array_to_string(p.interests, ', '), '')), 800)
    from public.profiles p where coalesce(btrim(p.bio), '') <> '' or cardinality(coalesce(p.interests, '{}')) > 0
  union all
  select 'community', c.id, left(concat_ws('. ', c.name, nullif(c.description, ''), nullif(array_to_string(c.topics, ', '), '')), 800)
    from public.communities c where c.visibility = 'public'
  union all
  select 'opportunity', o.id, left(concat_ws('. ', o.title, o.kind, nullif(array_to_string(o.disciplines, ', '), ''), nullif(o.description, ''), nullif(o.city, '')), 800)
    from public.opportunities o where o.status = 'open' $$;

create or replace function public.ai_embed_pending(p_key text, p_limit integer default 16) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.ai_worker_ok(p_key) and public.is_admin() then jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('kind', s.kind, 'id', s.id, 'text', s.body, 'hash', md5(s.body))) from (
        select s.* from public.ai_embed_source() s left join public.ai_embeddings e on e.kind = s.kind and e.id = s.id
         where e.hash is distinct from md5(s.body) order by s.kind, s.id limit least(greatest(coalesce(p_limit, 16), 1), 32)) s), '[]'),
    'left', (select count(*) from public.ai_embed_source() s left join public.ai_embeddings e on e.kind = s.kind and e.id = s.id where e.hash is distinct from md5(s.body)),
    'done', (select count(*) from public.ai_embeddings)) end $$;

create or replace function public.ai_embed_store(p_key text, p_items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.ai_worker_ok(p_key) or not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.ai_embeddings (kind, id, vec, hash)
    select i ->> 'kind', (i ->> 'id')::uuid, (select array_agg(v::real order by o) from jsonb_array_elements_text(i -> 'vec') with ordinality t(v, o)), i ->> 'hash'
      from jsonb_array_elements(p_items) i where jsonb_array_length(i -> 'vec') between 64 and 4096
    on conflict (kind, id) do update set vec = excluded.vec, hash = excluded.hash, updated_at = now();
  get diagnostics n = row_count;
  -- Rows for things that are gone or no longer public are dropped.
  delete from public.ai_embeddings e where not exists (select 1 from public.ai_embed_source() s where s.kind = e.kind and s.id = e.id);
  return n;
end $$;

create or replace function public.ai_cosine(a real[], b real[]) returns double precision
language sql immutable parallel safe set search_path = '' as $$
  select case when coalesce(sqrt(sum(x * x)) * sqrt(sum(y * y)), 0) = 0 then 0 else sum(x * y) / (sqrt(sum(x * x)) * sqrt(sum(y * y))) end
    from unnest(a, b) as t(x, y) $$;

-- Matches for the signed-in member, from their own profile's embedding. Null means "no embedding yet": use the rules.
create or replace function public.discover_matches(p_kind text, p_limit integer default 12) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); v real[];
begin
  if me is null then return null; end if;
  select vec into v from public.ai_embeddings where kind = 'profile' and id = me;
  if v is null then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'score', round(m.score::numeric, 3)) order by m.score desc) from (
    select e.id, public.ai_cosine(v, e.vec) score from public.ai_embeddings e
     where e.kind = p_kind and not (e.kind = 'profile' and e.id = me)
       and (e.kind <> 'community' or not exists (select 1 from public.community_members cm where cm.community_id = e.id and cm.user_id = me))
       and (e.kind <> 'profile' or not exists (select 1 from public.blocks b where (b.blocker = me and b.blocked = e.id) or (b.blocker = e.id and b.blocked = me)))
       and (e.kind <> 'profile' or not exists (select 1 from public.follows f where f.follower = me and f.target_type = 'profile' and f.target_id = e.id))
     order by 2 desc limit least(greatest(coalesce(p_limit, 12), 1), 30)) m where m.score > 0.35), '[]');
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on function public.ai_ctx(text, text, uuid), public.ai_triage_save(text, uuid, text, text, uuid), public.ai_embed_pending(text, integer),
  public.ai_embed_store(text, jsonb), public.discover_matches(text, integer), public.ai_embed_source(), public.ai_cosine(real[], real[]) from public, anon;
revoke execute on function public.ai_embed_source() from authenticated;
grant execute on function public.ai_ctx(text, text, uuid), public.ai_triage_save(text, uuid, text, text, uuid), public.ai_embed_pending(text, integer),
  public.ai_embed_store(text, jsonb), public.discover_matches(text, integer) to authenticated;
