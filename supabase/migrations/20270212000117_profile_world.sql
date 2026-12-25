-- 116: counts that match their lists, profile likes, collaboration types, lifestyle moments, common-ground lists.
-- Additive. No rows are deleted or rewritten.

-- ---------------------------------------------------------------- 1. profile likes
create table if not exists public.profile_likes (
  user_id uuid not null references public.profiles(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, profile_id),
  check (user_id <> profile_id)
);
create index if not exists profile_likes_profile_idx on public.profile_likes (profile_id);
alter table public.profile_likes enable row level security;
drop policy if exists profile_likes_own on public.profile_likes;
create policy profile_likes_own on public.profile_likes for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists profile_likes_ins on public.profile_likes;
create policy profile_likes_ins on public.profile_likes for insert to authenticated
  with check (user_id = (select auth.uid()) and not public.is_blocked((select auth.uid()), profile_id));
drop policy if exists profile_likes_del on public.profile_likes;
create policy profile_likes_del on public.profile_likes for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.profile_likes from anon, authenticated;
grant select, insert, delete on public.profile_likes to authenticated;

-- ---------------------------------------------------------------- 2. counts and the lists behind them
-- "Following" counted organisation pages that the list did not show. Both now read the same rows, with the same people
-- left out (blocked either way).
create or replace function public.profile_stats(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); pol text; show_f boolean;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if me <> p_user and public.is_blocked(me, p_user) then return null; end if;
  select show_followers into pol from public.profiles where id = p_user;
  show_f := me = p_user or pol = 'public' or (pol = 'friends' and public.are_friends(me, p_user));
  return jsonb_build_object(
    'friends', (select count(*) from public.friendships f where f.status = 'accepted' and p_user in (f.requester, f.addressee)
                 and not public.is_blocked(me, case when f.requester = p_user then f.addressee else f.requester end)),
    'posts', (select count(*) from public.posts p where p.author = p_user and public.can_view_post(p)),
    'followers', case when show_f then (select count(*) from public.follows f where f.target_type = 'profile' and f.target_id = p_user and not public.is_blocked(me, f.follower)) end,
    'following', case when show_f then
        (select count(*) from public.follows f join public.profiles pr on pr.id = f.target_id where f.follower = p_user and f.target_type = 'profile' and not public.is_blocked(me, pr.id))
      + (select count(*) from public.follows f join public.organizations o on o.id = f.target_id where f.follower = p_user and f.target_type = 'organization') end,
    'likes', (select count(*) from public.profile_likes l where l.profile_id = p_user),
    'i_like', exists (select 1 from public.profile_likes l where l.profile_id = p_user and l.user_id = me),
    'i_follow', exists (select 1 from public.follows where follower = me and target_type = 'profile' and target_id = p_user),
    'follows_me', exists (select 1 from public.follows where follower = p_user and target_type = 'profile' and target_id = me));
end $$;

create or replace function public.profile_connections(p_user uuid, p_kind text, p_limit integer default 40, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); pol text;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_kind not in ('followers', 'following', 'friends') then raise exception 'kind must be followers, following or friends' using errcode = '22023'; end if;
  if me <> p_user and public.is_blocked(me, p_user) then return '[]'::jsonb; end if;
  select show_followers into pol from public.profiles where id = p_user;
  if not (me = p_user or pol = 'public' or (pol = 'friends' and public.are_friends(me, p_user))) then return null; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) - 'at' order by x.at desc, x.id)
    from (
      select * from (
        select pr.id, 'person'::text as kind, pr.username, pr.display_name, pr.avatar_path, pr.verified_until, c.at,
               exists (select 1 from public.follows m where m.follower = me and m.target_type = 'profile' and m.target_id = pr.id) as i_follow
        from (
          select f.follower as id, f.created_at as at from public.follows f where p_kind = 'followers' and f.target_type = 'profile' and f.target_id = p_user
          union all
          select f.target_id, f.created_at from public.follows f where p_kind = 'following' and f.target_type = 'profile' and f.follower = p_user
          union all
          select case when f.requester = p_user then f.addressee else f.requester end, coalesce(f.accepted_at, f.created_at)
            from public.friendships f where p_kind = 'friends' and f.status = 'accepted' and p_user in (f.requester, f.addressee)
        ) c join public.profiles pr on pr.id = c.id
        where pr.id = me or not public.is_blocked(me, pr.id)
        union all
        select o.id, 'page', o.slug, o.name, o.avatar_path, null, f.created_at,
               exists (select 1 from public.follows m where m.follower = me and m.target_type = 'organization' and m.target_id = o.id)
        from public.follows f join public.organizations o on o.id = f.target_id
        where p_kind = 'following' and f.follower = p_user and f.target_type = 'organization'
      ) u
      order by u.at desc, u.id
      limit least(greatest(coalesce(p_limit, 40), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
    ) x), '[]'::jsonb);
end $$;

-- What two people share, as lists that can be opened. Plans are only ones both took part in, so both already know them.
create or replace function public.common_ground(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if me = p_user or public.is_blocked(me, p_user) then return null; end if;
  return jsonb_build_object(
    'friends', public.are_friends(me, p_user),
    'mutual', coalesce((select jsonb_agg(jsonb_build_object('id', pr.id, 'username', pr.username, 'display_name', pr.display_name, 'avatar_path', pr.avatar_path) order by pr.username)
      from public.profiles pr where pr.id in (
        select case when f.requester = me then f.addressee else f.requester end from public.friendships f where f.status = 'accepted' and me in (f.requester, f.addressee)
        intersect
        select case when f.requester = p_user then f.addressee else f.requester end from public.friendships f where f.status = 'accepted' and p_user in (f.requester, f.addressee))
      and not public.is_blocked(me, pr.id)), '[]'::jsonb),
    'plans', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'starts_at', e.starts_at) order by e.starts_at desc)
      from public.events e
      where (e.host = me or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me and r.status = 'going'))
        and (e.host = p_user or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = p_user and r.status = 'going'))
        and coalesce(e.ends_at, e.starts_at + interval '6 hours') < now()), '[]'::jsonb));
end $$;
revoke execute on function public.common_ground(uuid) from public, anon;
grant execute on function public.common_ground(uuid) to authenticated;

-- ---------------------------------------------------------------- 3. collaborations
alter table public.creator_profiles add column if not exists collab_types text[] not null default '{}';
alter table public.creator_profiles drop constraint if exists creator_profiles_collab_types_check;
alter table public.creator_profiles add constraint creator_profiles_collab_types_check check (
  collab_types <@ array['editorial', 'campaign', 'music_feature', 'production', 'shoot', 'live_show', 'art_commission', 'content', 'styling', 'workshop']::text[]);
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant insert (collab_types), update (collab_types) on public.creator_profiles to authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------- 4. lifestyle moments
-- A moment is one of the person's own posts, placed in a part of their day. It stays a post: the same storage, the same
-- checks, the same reports, archive and delete. Capped so it cannot grow the storage bill without limit.
alter table public.posts add column if not exists lifestyle text;
alter table public.posts drop constraint if exists posts_lifestyle_check;
alter table public.posts add constraint posts_lifestyle_check check (lifestyle in ('morning', 'day', 'evening', 'night'));
create index if not exists posts_lifestyle_idx on public.posts (author) where lifestyle is not null;

create or replace function public.lifestyle_set(p_post uuid, p_part text) returns void
language plpgsql security definer set search_path = '' as $$
declare po public.posts; paths text[]; has_video boolean;
begin
  select * into po from public.posts where id = p_post for update;
  if po.id is null or po.author is distinct from auth.uid() then raise exception 'Post not found' using errcode = 'P0002'; end if;
  if p_part is null then update public.posts set lifestyle = null where id = p_post; return; end if;
  if po.visibility <> 'public' and po.visibility <> 'friends' then raise exception 'Only public or friends posts can be moments' using errcode = '22023'; end if;
  select array_agg(m.path), bool_or(m.type = 'video') into paths, has_video from public.post_media m where m.post_id = p_post;
  if paths is null and po.media_path is not null then paths := array[po.media_path]; has_video := po.media_type = 'video'; end if;
  if paths is null then raise exception 'A moment needs a picture or a video' using errcode = '22023'; end if;
  if po.lifestyle is null then
    if (select count(*) from public.posts where author = po.author and lifestyle is not null) >= 12 then
      raise exception 'You can show 12 moments. Take one out first.' using errcode = '22023'; end if;
    if has_video and (select count(*) from public.posts q where q.author = po.author and q.lifestyle is not null
        and (q.media_type = 'video' or exists (select 1 from public.post_media m where m.post_id = q.id and m.type = 'video'))) >= 4 then
      raise exception 'You can show 4 video moments. Take one out first.' using errcode = '22023'; end if;
    if has_video and exists (select 1 from public.media_objects o where o.path = any (paths) and o.content_type like 'video/%' and o.bytes > 20 * 1024 * 1024) then
      raise exception 'Keep a video moment short: 15 seconds, under 20 MB.' using errcode = '22023'; end if;
  end if;
  update public.posts set lifestyle = p_part where id = p_post;
end $$;
revoke execute on function public.lifestyle_set(uuid, text) from public, anon;
grant execute on function public.lifestyle_set(uuid, text) to authenticated;

-- ---------------------------------------------------------------- 5. the box ticked at checkout
-- What a member agreed to each time they set out to pay. Insert and read your own; nothing is changed or removed.
create table if not exists public.purchase_consents (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('ticket', 'booking', 'pass', 'plan', 'badge', 'boost', 'shop')),
  docs text[] not null check (cardinality(docs) between 1 and 6),
  created_at timestamptz not null default now()
);
create index if not exists purchase_consents_user_idx on public.purchase_consents (user_id, created_at desc);
alter table public.purchase_consents enable row level security;
drop policy if exists purchase_consents_own on public.purchase_consents;
create policy purchase_consents_own on public.purchase_consents for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists purchase_consents_ins on public.purchase_consents;
create policy purchase_consents_ins on public.purchase_consents for insert to authenticated with check (user_id = (select auth.uid()));
revoke all on public.purchase_consents from anon, authenticated;
grant select, insert on public.purchase_consents to authenticated;
