-- Migration 111: chat drafts and typing, platform sounds, and a creator page people can trust.
--
--   1. Uploads now live on R2 ('<user>/r2-<id>.<ext>') and videos on Stream ('<user>/stream-<id>'), but the release
--      artwork, portfolio and brand logo rules still only allowed the old Storage names, so those saves failed.
--   2. message_drafts: an unsent message is kept for its author until they send or clear it. End-to-end encrypted chats
--      never come here; their drafts stay on the device.
--   3. Typing: members of a conversation may broadcast on its private 'typing:<id>' topic.
--   4. app_sounds: administrators replace, quieten or switch off the app's interface sounds.
--   5. Creator page: richer portfolio entries, career highlights, recommendations written by other members, and a
--      summary of verifiable trust signals.
-- Nothing here deletes data. Re-runnable.

-- ------------------------------------------------------------------------------------------- 1. upload path rules
alter table public.music_releases drop constraint if exists music_releases_artwork_path_check;
alter table public.music_releases add constraint music_releases_artwork_path_check
  check (artwork_path is null or artwork_path ~ '^[0-9a-f-]{36}/(r2-)?[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif|gif)$');

alter table public.creator_brand_kits drop constraint if exists creator_brand_kits_logo_path_check;
alter table public.creator_brand_kits add constraint creator_brand_kits_logo_path_check
  check (logo_path is null or logo_path ~ '^[0-9a-f-]{36}/(r2-)?[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif|gif)$');

alter table public.portfolio_items drop constraint if exists portfolio_items_media_path_check;
alter table public.portfolio_items add constraint portfolio_items_media_path_check
  check (media_path is null or media_path ~ '^[0-9a-f-]{36}/((r2-)?[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif|gif|mp4|webm|mov)|stream-[0-9a-f]{32})$');
alter table public.portfolio_items drop constraint if exists portfolio_media_kind;
alter table public.portfolio_items add constraint portfolio_media_kind check (media_path is null
  or (kind = 'image' and media_path ~ '\.(jpg|jpeg|png|webp|avif|gif)$')
  or (kind = 'video' and media_path ~ '(\.(mp4|webm|mov)|/stream-[0-9a-f]{32})$'));

-- ------------------------------------------------------------------------------------------- 2. message drafts
create table if not exists public.message_drafts (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  body text not null check (length(body) between 1 and 4000),
  updated_at timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
alter table public.message_drafts enable row level security;
drop policy if exists message_drafts_own on public.message_drafts;
create policy message_drafts_own on public.message_drafts for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.conversation_members m where m.conversation_id = message_drafts.conversation_id and m.user_id = (select auth.uid())));
revoke all on public.message_drafts from anon, authenticated;
grant select, delete on public.message_drafts to authenticated;
grant insert (user_id, conversation_id, body, updated_at), update (user_id, conversation_id, body, updated_at) on public.message_drafts to authenticated;

-- ------------------------------------------------------------------------------------------- 3. typing
do $$ begin
  if to_regclass('realtime.messages') is null then return; end if;
  execute 'drop policy if exists vybe_typing_listen on realtime.messages';
  execute $p$ create policy vybe_typing_listen on realtime.messages for select to authenticated using (
    realtime.messages.extension = 'broadcast' and exists (select 1 from public.conversation_members m
      where m.user_id = (select auth.uid()) and 'typing:' || m.conversation_id::text = (select realtime.topic()))) $p$;
  execute 'drop policy if exists vybe_typing_send on realtime.messages';
  execute $p$ create policy vybe_typing_send on realtime.messages for insert to authenticated with check (
    realtime.messages.extension = 'broadcast' and exists (select 1 from public.conversation_members m
      where m.user_id = (select auth.uid()) and 'typing:' || m.conversation_id::text = (select realtime.topic()))) $p$;
end $$;

-- ------------------------------------------------------------------------------------------- 4. platform sounds
-- One row per sound the administrator has changed; no row means the built-in sound. A custom clip is a short data: URL
-- (interface sounds are tiny), so no storage bucket or function is involved. Sounds are not personal data.
create table if not exists public.app_sounds (
  name text primary key check (name in ('like', 'unlike', 'comment', 'send', 'message', 'share', 'notify', 'record', 'stop', 'success', 'trend', 'spotlight', 'ring', 'ringback')),
  enabled boolean not null default true,
  preset text check (preset is null or preset in ('like', 'unlike', 'comment', 'send', 'message', 'share', 'notify', 'record', 'stop', 'success', 'trend', 'spotlight', 'ring', 'ringback')),
  data text check (data is null or (length(data) <= 420000 and data ~ '^data:audio/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+=*$')),
  volume smallint not null default 100 check (volume between 0 and 100),
  updated_at timestamptz not null default now()
);
alter table public.app_sounds enable row level security;
drop policy if exists app_sounds_read on public.app_sounds;
create policy app_sounds_read on public.app_sounds for select to anon, authenticated using (true);
drop policy if exists app_sounds_admin on public.app_sounds;
create policy app_sounds_admin on public.app_sounds for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.app_sounds from anon, authenticated;
grant select on public.app_sounds to anon, authenticated;
grant insert, update, delete on public.app_sounds to authenticated;   -- row security: administrators only

-- ------------------------------------------------------------------------------------------- 5a. portfolio details
alter table public.portfolio_items add column if not exists role text not null default '' check (length(role) <= 80);
alter table public.portfolio_items add column if not exists client text not null default '' check (length(client) <= 120);
alter table public.portfolio_items add column if not exists year integer check (year is null or year between 1900 and 2100);
alter table public.portfolio_items add column if not exists tags text[] not null default '{}' check (cardinality(tags) <= 8 and length(array_to_string(tags, ',')) <= 200);
alter table public.portfolio_items add column if not exists featured boolean not null default false;
grant insert (role, client, year, tags, featured), update (role, client, year, tags, featured) on public.portfolio_items to authenticated;

-- ------------------------------------------------------------------------------------------- 5b. career highlights
create table if not exists public.creator_highlights (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  kind text not null check (kind in ('experience', 'education', 'certification', 'award', 'press', 'skill')),
  title text not null check (length(btrim(title)) between 1 and 140),
  organisation text not null default '' check (length(organisation) <= 120),
  year_from integer check (year_from is null or year_from between 1900 and 2100),
  year_to integer check (year_to is null or (year_to between 1900 and 2100 and (year_from is null or year_to >= year_from))),
  description text not null default '' check (length(description) <= 600),
  url text check (url is null or (url ~ '^https://[^\s/$.?#][^\s]*$' and length(url) <= 500)),
  visibility text not null default 'public' check (visibility in ('public', 'followers', 'private')),
  created_at timestamptz not null default now()
);
create index if not exists creator_highlights_user_idx on public.creator_highlights (user_id, kind, year_from desc);
alter table public.creator_highlights enable row level security;
drop policy if exists highlights_read on public.creator_highlights;
create policy highlights_read on public.creator_highlights for select to authenticated
  using (public.creator_visible(user_id, visibility) and public.creator_page_visible(user_id));
drop policy if exists highlights_own on public.creator_highlights;
create policy highlights_own on public.creator_highlights for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.creator_highlights from anon, authenticated;
grant select, delete on public.creator_highlights to authenticated;
grant insert (user_id, kind, title, organisation, year_from, year_to, description, url, visibility),
      update (kind, title, organisation, year_from, year_to, description, url, visibility) on public.creator_highlights to authenticated;

-- ------------------------------------------------------------------------------------------- 5c. recommendations
create table if not exists public.creator_recommendations (
  id uuid primary key default gen_random_uuid(),
  subject uuid not null references public.creator_profiles(user_id) on delete cascade,
  author uuid not null references public.profiles(id) on delete cascade,
  relationship text not null default '' check (length(relationship) <= 80),
  body text not null default '' check (length(body) <= 1000),
  status text not null default 'requested' check (status in ('requested', 'pending', 'published', 'hidden')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (subject, author),
  check (subject <> author)
);
create index if not exists creator_recommendations_author_idx on public.creator_recommendations (author, status);
alter table public.creator_recommendations enable row level security;
drop policy if exists recommendations_read on public.creator_recommendations;
create policy recommendations_read on public.creator_recommendations for select to authenticated using (
  subject = (select auth.uid()) or author = (select auth.uid())
  or (status = 'published' and public.creator_page_visible(subject) and not public.is_blocked((select auth.uid()), author)));
drop policy if exists recommendations_delete on public.creator_recommendations;
create policy recommendations_delete on public.creator_recommendations for delete to authenticated
  using (subject = (select auth.uid()) or author = (select auth.uid()));
revoke all on public.creator_recommendations from anon, authenticated;
grant select, delete on public.creator_recommendations to authenticated;   -- written only through the functions below

do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
    union select unnest(array['recommendation_request', 'recommendation_received'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- A creator asks a friend, or a client with a completed booking, for a recommendation.
create or replace function public.recommendation_request(p_author uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not exists (select 1 from public.creator_profiles where user_id = me) then raise exception 'Turn on Creator HQ first' using errcode = '42501'; end if;
  if p_author = me or public.is_blocked(me, p_author) or not (public.are_friends(me, p_author)
      or exists (select 1 from public.bookings b where b.creator = me and b.client = p_author and b.status = 'completed')) then
    raise exception 'Ask a friend, or a client whose booking is complete' using errcode = '42501';
  end if;
  insert into public.creator_recommendations (subject, author) values (me, p_author) on conflict (subject, author) do nothing;
  if found then
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (p_author, 'recommendation_request', me, 'profile', me, 'rec-ask:' || me) on conflict (user_id, dedupe_key) do nothing;
  end if;
end $$;
revoke execute on function public.recommendation_request(uuid) from public, anon;
grant execute on function public.recommendation_request(uuid) to authenticated;

-- The author writes (or rewrites) it. It is shown only after the creator chooses to publish this wording.
create or replace function public.recommendation_write(p_subject uuid, p_relationship text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); asked boolean;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if length(btrim(coalesce(p_body, ''))) < 20 then raise exception 'Write at least a couple of sentences' using errcode = '22023'; end if;
  asked := exists (select 1 from public.creator_recommendations where subject = p_subject and author = me);
  if p_subject = me or public.is_blocked(me, p_subject) or not exists (select 1 from public.creator_profiles where user_id = p_subject)
     or not (asked or public.are_friends(me, p_subject)
       or exists (select 1 from public.bookings b where b.creator = p_subject and b.client = me and b.status = 'completed')) then
    raise exception 'Friends and past clients can recommend a creator' using errcode = '42501';
  end if;
  insert into public.creator_recommendations (subject, author, relationship, body, status)
  values (p_subject, me, left(btrim(coalesce(p_relationship, '')), 80), left(btrim(p_body), 1000), 'pending')
  on conflict (subject, author) do update set relationship = excluded.relationship, body = excluded.body, status = 'pending', updated_at = now();
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  values (p_subject, 'recommendation_received', me, 'profile', p_subject, 'rec-new:' || me || ':' || extract(epoch from now())::bigint)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke execute on function public.recommendation_write(uuid, text, text) from public, anon;
grant execute on function public.recommendation_write(uuid, text, text) to authenticated;

create or replace function public.recommendation_decide(p_id uuid, p_publish boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.creator_recommendations set status = case when p_publish then 'published' else 'hidden' end, updated_at = now()
   where id = p_id and subject = auth.uid() and status <> 'requested';
  if not found then raise exception 'Nothing to publish' using errcode = '22023'; end if;
end $$;
revoke execute on function public.recommendation_decide(uuid, boolean) from public, anon;
grant execute on function public.recommendation_decide(uuid, boolean) to authenticated;

-- ------------------------------------------------------------------------------------------- 5d. trust signals
-- Counts only, computed by the server from records the creator cannot type in themselves.
create or replace function public.creator_trust(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when p_user = auth.uid() or public.creator_page_visible(p_user) then jsonb_build_object(
    'member_since', (select created_at from public.profiles where id = p_user),
    'completed_bookings', (select count(*) from public.bookings where creator = p_user and status = 'completed'),
    'confirmed_credits', (select count(*) from public.career_credits where user_id = p_user and confirmed_at is not null),
    'published_releases', (select count(*) from public.music_releases where owner = p_user and status = 'published' and visibility = 'public'),
    'recommendations', (select count(*) from public.creator_recommendations where subject = p_user and status = 'published'),
    'stages_held', (select count(*) from public.live_streams where host = p_user and status = 'ended' and access = 'paid' and started_at is not null)
  ) end;
$$;
revoke execute on function public.creator_trust(uuid) from public, anon;
grant execute on function public.creator_trust(uuid) to authenticated;
