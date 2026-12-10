-- Migration 80: the rest of Home, on the one posts table, the one comments table and inside the safety gate.
-- Additive and re-runnable.
--
-- 1. Ask for ideas (Living Feed). A post can ask for ideas: ideas are ordinary comments marked is_idea, so each one is
--    checked like any comment and only published ones count. Votes are the existing comment likes. The author picks one;
--    the idea's author, everyone who added an idea and everyone following the post is told once.
-- 2. Goals (Collective Milestones). A post can set a goal (ideas, votes, ripples or reactions). The count is always
--    computed from real records: distinct people, published items only, the author never counts. Reaching it is recorded
--    once (post_milestones primary key) and announced once.
-- 3. Collaborators. The author invites up to 5 friends. Accepted collaborators are shown on the post and can add photos;
--    each photo sends the post back to its check (trg_mod_media). Anyone can leave; the author can remove anyone; what
--    a collaborator added leaves with them.
-- 4. Friends' activity. A post can show which friends reacted, added an idea or rippled it, only for posts the reader
--    can already see. Members choose this in Settings (profiles.share_activity). Members under 18 never appear.
-- 5. Something different (Unexpected Discovery). A few published public posts from outside the reader's circle,
--    communities and recent interests, from accounts with no open safety case, never limited or pending, never minors.
--
-- Rollback: drop function discovery_surprise, post_friend_activity, post_choose_idea, post_ideas, post_collab_*,
-- post_goal_count, post_goal_check and their triggers; drop table post_milestones, post_collaborators; drop the new
-- columns; restore post_extras, post_media policies and notifications_type_check from migrations 78 / 35.

-- ---------------------------------------------------------------- columns
alter table public.posts add column if not exists ask_ideas boolean not null default false;
alter table public.posts add column if not exists ideas_closed_at timestamptz;
alter table public.posts add column if not exists chosen_idea uuid references public.comments(id) on delete set null;
alter table public.posts add column if not exists goal jsonb;
alter table public.comments add column if not exists is_idea boolean not null default false;
alter table public.profiles add column if not exists share_activity boolean not null default true;
create index if not exists comments_ideas_idx on public.comments (post_id) where is_idea;
grant update (share_activity) on public.profiles to authenticated;

create or replace function public.goal_ok(g jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select g is null or (jsonb_typeof(g) = 'object' and g->>'metric' in ('ideas', 'votes', 'ripples', 'reactions')
    and jsonb_typeof(g->'target') = 'number' and (g->>'target')::numeric = trunc((g->>'target')::numeric)
    and (g->>'target')::numeric between 3 and 100000
    and (select count(*) from jsonb_object_keys(g)) = 2)
$$;
alter table public.posts drop constraint if exists posts_goal_ok;
alter table public.posts add constraint posts_goal_ok check (public.goal_ok(goal)) not valid;

-- What is fixed at posting: asking for ideas and the goal. The outcome is set only by post_choose_idea.
create or replace function public.trg_post_ideas() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.chosen_idea is not null or new.ideas_closed_at is not null then
      raise exception 'An idea is chosen after posting' using errcode = '42501';
    end if;
    if new.goal is not null then
      if new.goal->>'metric' = 'votes' and new.poll is null then raise exception 'A votes goal needs a poll' using errcode = '22023'; end if;
      if new.goal->>'metric' = 'ideas' and not new.ask_ideas then raise exception 'An ideas goal needs the post to ask for ideas' using errcode = '22023'; end if;
      if new.goal->>'metric' = 'ripples' and not new.allow_ripples then raise exception 'A ripples goal needs ripples on' using errcode = '22023'; end if;
    end if;
    if new.ask_ideas and (new.release_at is not null) then raise exception 'A time capsule can''t ask for ideas' using errcode = '22023'; end if;
    return new;
  end if;
  if (new.ask_ideas is distinct from old.ask_ideas or new.goal is distinct from old.goal
      or new.chosen_idea is distinct from old.chosen_idea or new.ideas_closed_at is distinct from old.ideas_closed_at)
     and coalesce(current_setting('vybe.choosing', true), '') <> 'on'
     and not (new.chosen_idea is null and old.chosen_idea is not null and new.ask_ideas = old.ask_ideas
              and new.goal is not distinct from old.goal and new.ideas_closed_at is not distinct from old.ideas_closed_at) then
    -- (the last case: "on delete set null" when the chosen idea's comment is deleted)
    raise exception 'Asking for ideas and a goal are set when posting' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.trg_post_ideas() from public, anon, authenticated;
drop trigger if exists post_ideas on public.posts;
create trigger post_ideas before insert or update on public.posts for each row execute function public.trg_post_ideas();

-- An idea is a top-level comment on a post that asks for ideas while they are open; it can't be switched later.
create or replace function public.trg_comment_idea() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  if tg_op = 'UPDATE' then
    if new.is_idea is distinct from old.is_idea then raise exception 'An idea stays an idea' using errcode = '42501'; end if;
    return new;
  end if;
  if not new.is_idea then return new; end if;
  select * into p from public.posts where id = new.post_id;
  if not found or not p.ask_ideas then raise exception 'This post isn''t asking for ideas' using errcode = '22023'; end if;
  if p.ideas_closed_at is not null then raise exception 'Ideas are closed: one was chosen' using errcode = '22023'; end if;
  if new.parent_id is not null then raise exception 'An idea can''t be a reply' using errcode = '22023'; end if;
  if (select count(*) from public.comments c where c.post_id = new.post_id and c.author = new.author and c.is_idea) >= 3 then
    raise exception 'You can add 3 ideas to a post' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.trg_comment_idea() from public, anon, authenticated;
drop trigger if exists comment_idea on public.comments;
create trigger comment_idea before insert or update on public.comments for each row execute function public.trg_comment_idea();

-- ---------------------------------------------------------------- notifications
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message', 'moderation', 'account_status', 'appeal_update', 'post_ripple', 'post_update',
   'idea_chosen', 'post_outcome', 'post_milestone', 'collab_invite', 'collab_accepted'));

-- ---------------------------------------------------------------- choosing an idea
create or replace function public.post_choose_idea(p_post uuid, p_comment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts; c public.comments;
begin
  select * into p from public.posts where id = p_post for update;
  if not found or p.author <> auth.uid() then raise exception 'Only the author chooses an idea' using errcode = '42501'; end if;
  if not p.ask_ideas then raise exception 'This post isn''t asking for ideas' using errcode = '22023'; end if;
  if p.ideas_closed_at is not null then raise exception 'An idea was already chosen' using errcode = '22023'; end if;
  if p.moderation_state <> 'published' then raise exception 'The post has to be published first' using errcode = '22023'; end if;
  select * into c from public.comments where id = p_comment and post_id = p_post and is_idea;
  if not found or c.moderation_state <> 'published' then raise exception 'That idea isn''t available' using errcode = '22023'; end if;
  perform set_config('vybe.choosing', 'on', true);
  update public.posts set chosen_idea = p_comment, ideas_closed_at = now() where id = p_post;
  perform set_config('vybe.choosing', '', true);
  if c.author <> p.author then
    perform public.notify(c.author, 'idea_chosen', p.author, 'post', p_post, 'idea:' || p_post);
  end if;
  -- Everyone who added an idea and everyone following the post, once each (the chosen idea's author already knows).
  perform public.notify(u.uid, 'post_outcome', p.author, 'post', p_post, 'outcome:' || p_post || ':' || u.uid)
    from (select distinct x.author uid from public.comments x where x.post_id = p_post and x.is_idea and x.moderation_state = 'published'
          union select f.user_id from public.post_follows f where f.post_id = p_post) u
   where u.uid <> p.author and u.uid <> c.author and not public.is_blocked(u.uid, p.author);
end $$;
revoke execute on function public.post_choose_idea(uuid, uuid) from public, anon;
grant execute on function public.post_choose_idea(uuid, uuid) to authenticated;

-- Ideas on a post the caller can see, most votes first (published ones; your own pending ones too, marked).
create or replace function public.post_ideas(p_post uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'votes', c.votes, 'mine_voted', c.mine_voted,
           'pending', c.moderation_state <> 'published', 'chosen', c.id = p.chosen_idea,
           'author', jsonb_build_object('id', a.id, 'username', a.username, 'display_name', a.display_name, 'avatar_path', a.avatar_path))
         order by c.id = p.chosen_idea desc, c.votes desc, c.created_at), '[]'::jsonb)
    from public.posts p
    join lateral (select x.*, (select count(*) from public.comment_reactions r where r.comment_id = x.id and r.user_id <> x.author) votes,
                         exists (select 1 from public.comment_reactions r where r.comment_id = x.id and r.user_id = auth.uid()) mine_voted
                    from public.comments x
                   where x.post_id = p.id and x.is_idea and (x.moderation_state = 'published' or x.author = auth.uid())
                     and not public.is_blocked(auth.uid(), x.author)
                   limit 100) c on true
    join public.profiles a on a.id = c.author
   where p.id = p_post and p.ask_ideas and public.can_view_post(p)
$$;
revoke execute on function public.post_ideas(uuid) from public, anon;
grant execute on function public.post_ideas(uuid) to authenticated;

-- ---------------------------------------------------------------- goals: counted from real records, recorded once
create table if not exists public.post_milestones (
  post_id uuid primary key references public.posts(id) on delete cascade,
  metric text not null,
  target integer not null,
  reached_at timestamptz not null default now()
);
alter table public.post_milestones enable row level security;
revoke all on public.post_milestones from anon, authenticated;     -- read through post_extras only

create or replace function public.post_goal_count(p_post uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case p.goal->>'metric'
    when 'ideas' then (select count(distinct c.author) from public.comments c where c.post_id = p.id and c.is_idea and c.moderation_state = 'published' and c.author <> p.author)
    when 'votes' then (select count(*) from public.post_poll_votes v where v.post_id = p.id and v.user_id <> p.author)
    when 'ripples' then (select count(distinct r.author) from public.posts r where r.ripple_of = p.id and r.moderation_state = 'published' and r.author <> p.author)
    when 'reactions' then (select count(*) from public.reactions r where r.post_id = p.id and r.user_id <> p.author)
  end::integer
  from public.posts p where p.id = p_post and p.goal is not null
$$;
revoke execute on function public.post_goal_count(uuid) from public, anon, authenticated;

create or replace function public.post_goal_check(p_post uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts; n integer; added integer;
begin
  select * into p from public.posts where id = p_post;
  if not found or p.goal is null or p.moderation_state <> 'published' then return; end if;
  if exists (select 1 from public.post_milestones where post_id = p_post) then return; end if;
  n := public.post_goal_count(p_post);
  if n < (p.goal->>'target')::integer then return; end if;
  insert into public.post_milestones (post_id, metric, target) values (p_post, p.goal->>'metric', (p.goal->>'target')::integer)
    on conflict (post_id) do nothing;
  get diagnostics added = row_count;
  if added = 0 then return; end if;                                -- someone else got there in the same moment
  perform public.notify(p.author, 'post_milestone', null, 'post', p_post, 'goal:' || p_post || ':' || p.author);
  perform public.notify(f.user_id, 'post_milestone', p.author, 'post', p_post, 'goal:' || p_post || ':' || f.user_id)
    from public.post_follows f where f.post_id = p_post and f.user_id <> p.author and not public.is_blocked(f.user_id, p.author);
end $$;
revoke execute on function public.post_goal_check(uuid) from public, anon, authenticated;

create or replace function public.trg_goal_progress() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name in ('reactions', 'post_poll_votes') then
    perform public.post_goal_check(new.post_id);
  elsif tg_table_name = 'comments' then
    if new.is_idea and new.moderation_state = 'published' then perform public.post_goal_check(new.post_id); end if;
  elsif tg_table_name = 'posts' and new.moderation_state = 'published' then
    if new.ripple_of is not null then perform public.post_goal_check(new.ripple_of); end if;
    if new.goal is not null then perform public.post_goal_check(new.id); end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_goal_progress() from public, anon, authenticated;
drop trigger if exists goal_progress on public.reactions;
create trigger goal_progress after insert on public.reactions for each row execute function public.trg_goal_progress();
drop trigger if exists goal_progress on public.post_poll_votes;
create trigger goal_progress after insert on public.post_poll_votes for each row execute function public.trg_goal_progress();
drop trigger if exists goal_progress on public.comments;
create trigger goal_progress after insert or update of moderation_state on public.comments
  for each row when (new.is_idea) execute function public.trg_goal_progress();
drop trigger if exists goal_progress on public.posts;
create trigger goal_progress after insert or update of moderation_state on public.posts
  for each row when (new.ripple_of is not null or new.goal is not null) execute function public.trg_goal_progress();

-- ---------------------------------------------------------------- collaborators
create table if not exists public.post_collaborators (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'invited' check (status in ('invited', 'accepted')),
  invited_at timestamptz not null default now(),
  responded_at timestamptz,
  primary key (post_id, user_id)
);
create index if not exists post_collaborators_user_idx on public.post_collaborators (user_id);
alter table public.post_collaborators enable row level security;
revoke all on public.post_collaborators from anon, authenticated;
grant select on public.post_collaborators to authenticated;
drop policy if exists post_collaborators_read on public.post_collaborators;
create policy post_collaborators_read on public.post_collaborators for select to authenticated using (
  user_id = (select auth.uid()) or exists (select 1 from public.posts p where p.id = post_id and p.author = (select auth.uid()))
  or (status = 'accepted' and exists (select 1 from public.posts p where p.id = post_id)));

create or replace function public.post_collab_invite(p_post uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  select * into p from public.posts where id = p_post;
  if not found or p.author <> auth.uid() then raise exception 'Only the author invites collaborators' using errcode = '42501'; end if;
  if p.moderation_state = 'removed' then raise exception 'That post was removed' using errcode = '42501'; end if;
  if p.is_reel or p.space_id is not null then raise exception 'Reels and space posts can''t have collaborators' using errcode = '22023'; end if;
  if p_user = p.author then raise exception 'You''re already the author' using errcode = '22023'; end if;
  if not public.are_friends(p.author, p_user) or public.is_blocked(p.author, p_user) then
    raise exception 'You can invite friends only' using errcode = '42501';
  end if;
  if (select count(*) from public.post_collaborators where post_id = p_post) >= 5 then
    raise exception 'A post can have 5 collaborators' using errcode = '22023';
  end if;
  insert into public.post_collaborators (post_id, user_id) values (p_post, p_user) on conflict do nothing;
  if found then perform public.notify(p_user, 'collab_invite', p.author, 'post', p_post, 'collab:' || p_post || ':' || p_user); end if;
end $$;

create or replace function public.post_collab_respond(p_post uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare a uuid;
begin
  select author into a from public.posts where id = p_post;
  if p_accept then
    update public.post_collaborators set status = 'accepted', responded_at = now()
     where post_id = p_post and user_id = auth.uid() and status = 'invited';
    if not found then raise exception 'There is no invitation to accept' using errcode = '22023'; end if;
    perform public.notify(a, 'collab_accepted', auth.uid(), 'post', p_post, 'collab_ok:' || p_post || ':' || auth.uid());
  else
    perform public.post_collab_leave(p_post);
  end if;
end $$;

-- Leaving (or declining): the collaborator's own photos leave with them.
create or replace function public.post_collab_leave(p_post uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.post_media where post_id = p_post and path like auth.uid()::text || '/%'
    and exists (select 1 from public.posts p where p.id = p_post and p.author <> auth.uid());
  delete from public.post_collaborators where post_id = p_post and user_id = auth.uid();
end $$;

-- The author can remove anyone; what they added goes with them.
create or replace function public.post_collab_remove(p_post uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.posts where id = p_post and author = auth.uid()) then
    raise exception 'Only the author removes collaborators' using errcode = '42501';
  end if;
  if p_user = auth.uid() then return; end if;
  delete from public.post_media where post_id = p_post and path like p_user::text || '/%';
  delete from public.post_collaborators where post_id = p_post and user_id = p_user;
end $$;
revoke execute on function public.post_collab_invite(uuid, uuid), public.post_collab_respond(uuid, boolean), public.post_collab_leave(uuid), public.post_collab_remove(uuid, uuid) from public, anon;
grant execute on function public.post_collab_invite(uuid, uuid), public.post_collab_respond(uuid, boolean), public.post_collab_leave(uuid), public.post_collab_remove(uuid, uuid) to authenticated;

-- Accepted collaborators add photos under their own folder; the author adds anything as before. Deleting: the author
-- any row, a collaborator only their own.
drop policy if exists post_media_ins on public.post_media;
create policy post_media_ins on public.post_media for insert to authenticated
  with check ((exists (select 1 from public.posts p where p.id = post_id and p.author = (select auth.uid()))
               or (type = 'image' and exists (select 1 from public.post_collaborators c join public.posts p on p.id = c.post_id
                                              where c.post_id = post_media.post_id and c.user_id = (select auth.uid()) and c.status = 'accepted'
                                                and p.moderation_state <> 'removed')))
              and path like (select auth.uid())::text || '/%'
              and (poster_path is null or poster_path like (select auth.uid())::text || '/%')
              and (display_path is null or (display_path like (select auth.uid())::text || '/%' and display_path <> path)));
drop policy if exists post_media_del on public.post_media;
create policy post_media_del on public.post_media for delete to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id and p.author = (select auth.uid()))
         or (path like (select auth.uid())::text || '/%'
             and exists (select 1 from public.post_collaborators c where c.post_id = post_media.post_id and c.user_id = (select auth.uid()))));

-- ---------------------------------------------------------------- friends' visible activity
-- Up to 3 friends who reacted, added a published idea or published a ripple, on a post the reader can see. Only friends
-- who share activity, never members under 18, never anyone blocked either way, never the author.
create or replace function public.post_friend_activity(p_post uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with p as (select * from public.posts where id = p_post),
  acts as (
    select r.user_id uid, 'reacted' did, r.created_at at from public.reactions r, p where r.post_id = p.id
    union all select c.author, 'idea', c.created_at from public.comments c, p where c.post_id = p.id and c.is_idea and c.moderation_state = 'published'
    union all select x.author, 'rippled', x.created_at from public.posts x, p where x.ripple_of = p.id and x.moderation_state = 'published' and public.can_view_post(x)
  ),
  pick as (
    select distinct on (a.uid) a.uid, a.did, a.at from acts a, p
     where a.uid <> auth.uid() and a.uid <> p.author and public.are_friends(auth.uid(), a.uid)
     order by a.uid, case a.did when 'rippled' then 0 when 'idea' then 1 else 2 end, a.at desc
  ),
  ok as (
    select k.did, k.at, f.id, f.username, f.display_name, f.avatar_path from pick k join public.profiles f on f.id = k.uid
     where f.share_activity and not public.is_minor(f.id) and not public.is_blocked(auth.uid(), f.id)
  )
  select case when exists (select 1 from ok) then jsonb_build_object(
    'people', (select jsonb_agg(jsonb_build_object('id', o.id, 'username', o.username, 'display_name', o.display_name, 'avatar_path', o.avatar_path, 'did', o.did) order by o.at desc)
                 from (select * from ok order by at desc limit 3) o),
    'total', (select count(*) from ok)) end
$$;
revoke execute on function public.post_friend_activity(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- one card, everything it needs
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
    'friends', case when p.author <> auth.uid() then public.post_friend_activity(p.id) end
  ))), '{}')
  from public.posts p where p.id = any (p_ids[1:60]) and public.can_view_post(p)
$$;
revoke execute on function public.post_extras(uuid[]) from public, anon;
grant execute on function public.post_extras(uuid[]) to authenticated;

-- ---------------------------------------------------------------- something different
-- Published public posts from the last 3 weeks, outside the reader's circle (friends, people and pages they follow),
-- outside their communities, not hidden or muted, from accounts that are not minors, not restricted and have no open
-- safety case, with at least 3 reactions from distinct people. A random few of the best, so it changes each visit.
create or replace function public.discovery_surprise(p_limit integer default 8) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from (
    select p.id, (select count(*) from public.reactions r where r.post_id = p.id) n
      from public.posts p
     where p.visibility = 'public' and p.moderation_state = 'published' and not p.is_reel
       and p.space_id is null and p.community_id is null and p.release_at is null
       and p.created_at > now() - interval '21 days'
       and p.author <> auth.uid()
       and not public.are_friends(auth.uid(), p.author)
       and not exists (select 1 from public.follows f where f.follower = auth.uid() and f.target_type = 'profile' and f.target_id = p.author)
       and (p.organization_id is null or not exists (select 1 from public.follows f where f.follower = auth.uid() and f.target_type = 'organization' and f.target_id = p.organization_id))
       and not exists (select 1 from public.feed_prefs fp where fp.user_id = auth.uid() and fp.target_id in (p.id, p.author))
       and not exists (select 1 from public.reactions r where r.post_id = p.id and r.user_id = auth.uid())
       and not public.is_blocked(auth.uid(), p.author)
       and not public.is_minor(p.author)
       and public.restriction_now(p.author) is null
       and not exists (select 1 from public.moderation_cases mc where mc.status = 'open' and (mc.entity_id = p.id or mc.subject_user = p.author))
       and public.can_view_post(p)
     order by n desc limit 60) best
   where n >= 3
   order by random()
   limit least(greatest(p_limit, 1), 12)
$$;
revoke execute on function public.discovery_surprise(integer) from public, anon;
grant execute on function public.discovery_surprise(integer) to authenticated;
