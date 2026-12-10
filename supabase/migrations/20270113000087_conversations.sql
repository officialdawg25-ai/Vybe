-- Migration 87: richer conversations under posts, on the existing comments table (no second comments system).
--
-- Already there: text, voice-note and video-note replies, comment reactions, replies, moderation of every comment,
-- the author's "comments off". Added here:
--   * Threads: a reply to a reply stays in its thread (depth is shown by the app, up to three levels).
--   * Highlighted contributions: the post's author can highlight up to 3 comments; they show first, marked.
--   * Hidden comments: the post's author can hide a comment from everyone else (its writer and the author still see it);
--     nothing is deleted, and it can be shown again.
--   * Who can comment: everyone, followers or friends (the author always can), alongside "comments off".
--   * Discussion invitations: invite a friend into a post's conversation (a notification; they must be able to see the post).
-- Every new comment still goes through the existing moderation (moderation_state) and the comments_off trigger.

alter table public.comments add column if not exists highlighted_at timestamptz;
alter table public.comments add column if not exists hidden_at timestamptz;
create index if not exists comments_highlighted_idx on public.comments (post_id) where highlighted_at is not null;

alter table public.posts add column if not exists comment_audience text not null default 'everyone';
alter table public.posts drop constraint if exists posts_comment_audience_check;
alter table public.posts add constraint posts_comment_audience_check check (comment_audience in ('everyone', 'followers', 'friends'));
grant insert (comment_audience) on public.posts to authenticated;
grant update (comment_audience) on public.posts to authenticated;

-- Comments are allowed when they are on, and the writer is in the audience the author chose.
create or replace function public.trg_comments_allowed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  select * into p from public.posts where id = new.post_id;
  if not found then return new; end if;
  if p.comments_off then raise exception 'Comments are turned off for this post' using errcode = '42501'; end if;
  if new.author <> p.author and p.comment_audience = 'friends' and not public.are_friends(new.author, p.author) then
    raise exception 'Only friends of the author can comment on this post' using errcode = '42501';
  end if;
  if new.author <> p.author and p.comment_audience = 'followers'
     and not exists (select 1 from public.follows f where f.follower = new.author and f.target_type = 'profile' and f.target_id = p.author)
     and not public.are_friends(new.author, p.author) then
    raise exception 'Only people who follow the author can comment on this post' using errcode = '42501';
  end if;
  if new.parent_id is not null and not exists (select 1 from public.comments c where c.id = new.parent_id and c.post_id = new.post_id) then
    raise exception 'That reply belongs to another post';
  end if;
  -- Writers cannot highlight or hide their own comments.
  new.highlighted_at := null; new.hidden_at := null;
  return new;
end $$;
revoke execute on function public.trg_comments_allowed() from public, anon, authenticated;

-- Writers edit only their text; highlight and hide belong to the post's author, through the functions below.
create or replace function public.trg_comments_keep_flags() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('vybe.comment_flags', true), '') <> 'on' then
    new.highlighted_at := old.highlighted_at; new.hidden_at := old.hidden_at;
  end if;
  return new;
end $$;
revoke execute on function public.trg_comments_keep_flags() from public, anon, authenticated;
drop trigger if exists comments_keep_flags on public.comments;
create trigger comments_keep_flags before update on public.comments for each row execute function public.trg_comments_keep_flags();

-- A hidden comment is seen only by its writer, the post's author and staff.
drop policy if exists comments_not_hidden on public.comments;
create policy comments_not_hidden on public.comments as restrictive for select to authenticated
  using (hidden_at is null or author = auth.uid() or public.is_staff()
         or exists (select 1 from public.posts p where p.id = post_id and p.author = auth.uid()));

create or replace function public.comment_set_flag(p_comment uuid, p_flag text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.comments;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_flag not in ('highlight', 'hide') then raise exception 'Unknown action'; end if;
  select * into c from public.comments where id = p_comment;
  if not found or not exists (select 1 from public.posts p where p.id = c.post_id and p.author = auth.uid()) then
    raise exception 'Only the post''s author can do this' using errcode = '42501';
  end if;
  if p_flag = 'highlight' and p_on and c.highlighted_at is null
     and (select count(*) from public.comments x where x.post_id = c.post_id and x.highlighted_at is not null) >= 3 then
    raise exception 'You can highlight up to 3 comments';
  end if;
  if p_flag = 'highlight' and p_on and c.moderation_state not in ('published', 'limited') then
    raise exception 'Only published comments can be highlighted';
  end if;
  perform set_config('vybe.comment_flags', 'on', true);
  if p_flag = 'highlight' then
    update public.comments set highlighted_at = case when p_on then coalesce(highlighted_at, now()) end, hidden_at = case when p_on then null else hidden_at end where id = p_comment;
  else
    update public.comments set hidden_at = case when p_on then coalesce(hidden_at, now()) end, highlighted_at = case when p_on then null else highlighted_at end where id = p_comment;
  end if;
  perform set_config('vybe.comment_flags', '', true);
end $$;
revoke execute on function public.comment_set_flag(uuid, text, boolean) from public, anon;
grant execute on function public.comment_set_flag(uuid, text, boolean) to authenticated;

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
   'idea_chosen', 'post_outcome', 'post_milestone', 'collab_invite', 'collab_accepted',
   'plan_decision', 'plan_task', 'verification_update', 'discussion_invite'));

-- Invite friends into a post's conversation. Only friends, only people who can see the post, at most 20 a day.
create or replace function public.discussion_invite(p_post uuid, p_users uuid[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare u uuid; n integer := 0; vis boolean;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not exists (select 1 from public.posts p where p.id = p_post and not p.comments_off and public.can_view_post(p)) then raise exception 'This conversation is closed'; end if;
  if coalesce(array_length(p_users, 1), 0) > 20 then raise exception 'Invite up to 20 people at a time'; end if;
  if (select count(*) from public.notifications where actor_id = auth.uid() and type = 'discussion_invite' and created_at > now() - interval '1 day') + coalesce(array_length(p_users, 1), 0) > 20 then
    raise exception 'That is enough invitations for today';
  end if;
  foreach u in array coalesce(p_users, '{}') loop
    continue when u = auth.uid() or not public.are_friends(auth.uid(), u) or public.is_blocked(auth.uid(), u);
    -- Would they see the post? Public posts, friends-only posts when they are the author's friend, or their own.
    -- (Community and Space posts are not invitable this way.)
    vis := exists (select 1 from public.posts p where p.id = p_post and p.space_id is null
                     and p.moderation_state = 'published' and (p.release_at is null or p.release_at <= now())
                     and not public.is_blocked(u, p.author)
                     and (p.author = u or p.visibility = 'public' or (p.visibility = 'friends' and public.are_friends(u, p.author))));
    continue when not vis;
    perform public.notify(u, 'discussion_invite', auth.uid(), 'post', p_post, 'discussion:' || p_post || ':' || u);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.discussion_invite(uuid, uuid[]) from public, anon;
grant execute on function public.discussion_invite(uuid, uuid[]) to authenticated;
