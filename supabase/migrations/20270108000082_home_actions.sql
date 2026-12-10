-- Migration 82: the last Home phases, inside the one posts table and the safety gate.
--  * Actionable posts: a post can link to an open opportunity its author may publish for (their own, or their
--    organisation's as owner, admin or member); the card shows Apply / View with the real application state.
--  * Challenges in the feed: a post that is an entry in a community challenge says so, with the live entry count
--    (published entries only) and a link to join in.
--  * Feed intelligence: post_why explains, from real relationships only, why a post is in the reader's feed.
-- Additive only.

alter table public.posts add column if not exists opportunity_id uuid references public.opportunities(id) on delete set null;
create index if not exists posts_opportunity_idx on public.posts (opportunity_id) where opportunity_id is not null;
grant insert (opportunity_id) on public.posts to authenticated;

create or replace function public.trg_post_opportunity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.opportunities;
begin
  if new.opportunity_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.opportunity_id is not distinct from old.opportunity_id then return new; end if;
  select * into o from public.opportunities where id = new.opportunity_id;
  if o.id is null or o.status <> 'open' or o.visibility not in ('public', 'unlisted') then
    raise exception 'That opportunity is not open' using errcode = '22023';
  end if;
  if not ((o.organization_id is null and o.created_by = new.author)
          or exists (select 1 from public.organization_members m where m.organization_id = o.organization_id and m.user_id = new.author and m.status = 'active')) then
    raise exception 'You can only share opportunities you or your organisation published' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists post_opportunity on public.posts;
create trigger post_opportunity before insert or update of opportunity_id on public.posts for each row execute function public.trg_post_opportunity();

-- Why a post is in the reader's feed: only facts the reader could check themselves. Never who else saw or reacted.
create or replace function public.post_why(p_post uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p public.posts; me uuid := auth.uid(); out jsonb := '[]'::jsonb; n bigint;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into p from public.posts where id = p_post;
  if p.id is null or not public.can_view_post(p) then raise exception 'Post not found' using errcode = 'P0002'; end if;
  if p.author = me then return jsonb_build_array(jsonb_build_object('kind', 'yours')); end if;
  if public.are_friends(me, p.author) then out := out || jsonb_build_object('kind', 'friend'); end if;
  if exists (select 1 from public.follows f where f.follower = me and f.target_type = 'profile' and f.target_id = p.author) then
    out := out || jsonb_build_object('kind', 'following'); end if;
  if p.organization_id is not null and exists (select 1 from public.follows f where f.follower = me and f.target_type = 'organization' and f.target_id = p.organization_id) then
    out := out || jsonb_build_object('kind', 'following_org', 'name', (select name from public.organizations where id = p.organization_id)); end if;
  if p.community_id is not null and exists (select 1 from public.community_members m where m.community_id = p.community_id and m.user_id = me and m.status = 'active') then
    out := out || jsonb_build_object('kind', 'community', 'name', (select name from public.communities where id = p.community_id)); end if;
  if exists (select 1 from public.post_collaborators c where c.post_id = p.id and c.status = 'accepted' and public.are_friends(me, c.user_id)) then
    out := out || jsonb_build_object('kind', 'collaborator_friend'); end if;
  select count(*) into n from public.reactions r join public.posts q on q.id = r.post_id
   where r.user_id = me and q.author = p.author and r.created_at > now() - interval '60 days';
  if n >= 2 then out := out || jsonb_build_object('kind', 'you_react', 'count', n); end if;
  if exists (select 1 from public.profiles a, public.profiles b where a.id = me and b.id = p.author
             and coalesce(a.location, '') <> '' and lower(a.location) = lower(b.location)) then
    out := out || jsonb_build_object('kind', 'near'); end if;
  select count(*) into n from public.reactions r where r.post_id = p.id;
  if n >= 10 and p.created_at > now() - interval '3 days' then out := out || jsonb_build_object('kind', 'popular'); end if;
  if jsonb_array_length(out) = 0 then out := jsonb_build_array(jsonb_build_object('kind', 'discovery')); end if;
  return out;
end $$;
revoke all on function public.post_why(uuid) from public, anon;
grant execute on function public.post_why(uuid) to authenticated;

create or replace function public.post_extras(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(p.id::text, jsonb_strip_nulls(jsonb_build_object(
    'reactions', (select jsonb_object_agg(r.kind, r.n) from (select kind, count(*) n from public.reactions where post_id = p.id group by kind) r),
    'my_reaction', (select kind from public.reactions where post_id = p.id and user_id = auth.uid()),
    'poll', case when p.poll is not null then (
      with v as (select option_idx, count(*) n from public.post_poll_votes where post_id = p.id group by option_idx),
           me as (select option_idx from public.post_poll_votes where post_id = p.id and user_id = auth.uid()),
           ans as (select answer_idx from public.post_poll_answers where post_id = p.id)
      select jsonb_build_object('kind', p.poll->>'kind', 'question', p.poll->>'question', 'options', p.poll->'options', 'closes_at', p.poll->>'closes_at',
        'closed', (p.poll->>'closes_at')::timestamptz <= now(),
        'voters', (select coalesce(sum(n), 0) from v),
        'mine', (select option_idx from me),
        -- counts only once you've voted, it has closed, or it's yours: no herding
        'counts', case when exists (select 1 from me) or (p.poll->>'closes_at')::timestamptz <= now() or p.author = auth.uid()
          then (select jsonb_agg(coalesce((select n from v where v.option_idx = i), 0) order by i) from generate_series(0, jsonb_array_length(p.poll->'options') - 1) i) end,
        -- a quiz's answer after you've played (or it closed); a prediction's outcome once its author sets it
        'answer', case when p.author = auth.uid() or (p.poll->>'kind' = 'quiz' and (exists (select 1 from me) or (p.poll->>'closes_at')::timestamptz <= now()))
          or p.poll->>'kind' = 'prediction' then (select answer_idx from ans) end,
        'ready', p.poll->>'kind' <> 'quiz' or exists (select 1 from ans))) end,
    'ripple_of', case when p.ripple_of is not null then coalesce((
      select jsonb_build_object('id', o.id, 'username', a.username, 'display_name', a.display_name)
        from public.posts o join public.profiles a on a.id = o.author where o.id = p.ripple_of and public.can_view_post(o) and o.moderation_state = 'published'),
      jsonb_build_object('unavailable', true)) end,
    'ripples', nullif((select count(*) from public.posts r where r.ripple_of = p.id and r.moderation_state = 'published' and public.can_view_post(r)), 0),
    'allow_ripples', p.allow_ripples,
    'follow_up_of', case when p.follow_up_of is not null then (
      select jsonb_build_object('id', o.id, 'number', (select count(*) from public.posts u where u.follow_up_of = o.id and u.created_at <= p.created_at),
        'excerpt', left(o.body, 80), 'available', public.can_view_post(o))
        from public.posts o where o.id = p.follow_up_of) end,
    'updates', nullif((select count(*) from public.posts u where u.follow_up_of = p.id and u.moderation_state = 'published' and public.can_view_post(u)), 0),
    'following', case when p.follow_up_of is null then exists (select 1 from public.post_follows f where f.post_id = p.id and f.user_id = auth.uid()) end,
    'release_at', case when p.release_at > now() then p.release_at end,
    -- migration 80: ideas, a goal counted from real records, collaborators, and friends' visible activity
    'ideas', case when p.ask_ideas then jsonb_build_object(
      'open', p.ideas_closed_at is null,
      'count', (select count(*) from public.comments c where c.post_id = p.id and c.is_idea and c.moderation_state = 'published'),
      'chosen', p.chosen_idea) end,
    'goal', case when p.goal is not null then jsonb_build_object(
      'metric', p.goal->>'metric', 'target', (p.goal->>'target')::integer, 'count', public.post_goal_count(p.id),
      'reached_at', (select m.reached_at from public.post_milestones m where m.post_id = p.id)) end,
    'collaborators', (select jsonb_agg(jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name) order by c.responded_at)
      from public.post_collaborators c join public.profiles a on a.id = c.user_id
      where c.post_id = p.id and c.status = 'accepted' and not public.is_blocked(auth.uid(), c.user_id)),
    'my_collab', (select c.status from public.post_collaborators c where c.post_id = p.id and c.user_id = auth.uid()),
    'friends', case when p.author <> auth.uid() then public.post_friend_activity(p.id) end,
    -- migration 82: what the post lets you do (an opportunity it links to) and the challenge it is an entry in
    'opportunity', case when p.opportunity_id is not null then (
      select jsonb_build_object('id', o.id, 'title', o.title, 'kind', o.kind, 'org', g.name, 'deadline', o.deadline,
        'open', o.status = 'open' and (o.deadline is null or o.deadline > now()),
        'applied', exists (select 1 from public.opportunity_applications a where a.opportunity_id = o.id and a.applicant = auth.uid()))
        from public.opportunities o left join public.organizations g on g.id = o.organization_id
       where o.id = p.opportunity_id and o.visibility in ('public', 'unlisted')) end,
    'challenge', (select jsonb_build_object('id', c.id, 'title', c.title, 'community_id', c.community_id, 'ends_at', c.ends_at,
        'open', now() >= c.starts_at and now() < c.ends_at, 'winner', e.winner,
        'entries', (select count(*) from public.community_challenge_entries x join public.posts xp on xp.id = x.post_id
                     where x.challenge_id = c.id and xp.moderation_state = 'published'))
        from public.community_challenge_entries e join public.community_challenges c on c.id = e.challenge_id
       where e.post_id = p.id limit 1)
  ))), '{}')
  from public.posts p where p.id = any (p_ids[1:60]) and public.can_view_post(p)
$$;
revoke execute on function public.post_extras(uuid[]) from public, anon;
grant execute on function public.post_extras(uuid[]) to authenticated;
