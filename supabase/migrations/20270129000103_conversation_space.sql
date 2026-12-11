-- 103: Conversation Space. Additive only: nothing is dropped and no existing row changes.
--  * posts.conversation_kind: the creator's own choice of what kind of conversation a post is (null = worked out on the device).
--  * conversation_invites: one invitation per person per post, with a real lifecycle (pending, accepted, declined, cancelled;
--    expired = pending past expires_at). discussion_invite keeps its signature and now records invitations, never invites a
--    person twice, and skips people who declined, already take part, cannot see the post or turned these invitations off.
--  * conversation_people: the inviter's friends with their real state and a truthful reason, for the invite sheet.
--  * Replies notify the person replied to (type comment_reply) through the existing notify(), which honours their settings.
-- Accepting an invitation grants nothing: who can see or comment is still decided by can_view_post and trg_comments_allowed.

alter table public.posts add column if not exists conversation_kind text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'posts_conversation_kind_check') then
    alter table public.posts add constraint posts_conversation_kind_check
      check (conversation_kind is null or conversation_kind in ('ideas', 'live', 'plans', 'community', 'business', 'general'));
  end if;
end $$;

create table if not exists public.conversation_invites (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  inviter uuid not null references public.profiles(id) on delete cascade,
  invitee uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  expires_at timestamptz not null default now() + interval '14 days',
  check (inviter <> invitee),
  unique (post_id, invitee)
);
create index if not exists conversation_invites_inviter_idx on public.conversation_invites (inviter, created_at desc);
create index if not exists conversation_invites_invitee_idx on public.conversation_invites (invitee, status);

alter table public.conversation_invites enable row level security;
revoke all on public.conversation_invites from anon;
revoke insert, update, delete on public.conversation_invites from authenticated;
grant select on public.conversation_invites to authenticated;
drop policy if exists conversation_invites_select on public.conversation_invites;
create policy conversation_invites_select on public.conversation_invites for select to authenticated
  using (inviter = (select auth.uid()) or invitee = (select auth.uid()));

-- Could this person see the post? The same rule discussion_invite has always used (Community and Space posts excluded).
create or replace function public.conversation_can_see(p_post uuid, u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.posts p where p.id = p_post and p.space_id is null
                   and p.moderation_state = 'published' and (p.release_at is null or p.release_at <= now())
                   and not public.is_blocked(u, p.author)
                   and (p.author = u or p.visibility = 'public' or (p.visibility = 'friends' and public.are_friends(u, p.author))));
$$;
revoke execute on function public.conversation_can_see(uuid, uuid) from public, anon, authenticated;

create or replace function public.discussion_invite(p_post uuid, p_users uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare u uuid; n integer := 0; me uuid := auth.uid(); got uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if not exists (select 1 from public.posts p where p.id = p_post and not p.comments_off and public.can_view_post(p)) then raise exception 'This conversation is closed'; end if;
  if coalesce(array_length(p_users, 1), 0) > 20 then raise exception 'Invite up to 20 people at a time'; end if;
  if (select count(*) from public.conversation_invites where inviter = me and created_at > now() - interval '1 day') + coalesce(array_length(p_users, 1), 0) > 20 then
    raise exception 'That is enough invitations for today';
  end if;
  foreach u in array coalesce(p_users, '{}') loop
    continue when u = me or not public.are_friends(me, u) or public.is_blocked(me, u);
    continue when not public.conversation_can_see(p_post, u);
    continue when exists (select 1 from public.posts p where p.id = p_post and p.author = u);
    continue when exists (select 1 from public.comments c where c.post_id = p_post and c.author = u);
    continue when not coalesce((select (pr.notif_prefs ->> 'discussion_invite')::boolean from public.profiles pr where pr.id = u), true);
    got := null;
    insert into public.conversation_invites as ci (post_id, inviter, invitee)
      values (p_post, me, u)
      on conflict (post_id, invitee) do update
        set inviter = me, status = 'pending', created_at = now(), responded_at = null, expires_at = now() + interval '14 days'
        where ci.status = 'cancelled' or (ci.status = 'pending' and ci.expires_at <= now())
      returning id into got;
    continue when got is null;                                   -- already invited (and still open), accepted or declined
    perform public.notify(u, 'discussion_invite', me, 'post', p_post, 'discussion:' || p_post || ':' || u || ':' || got || ':' || extract(epoch from now())::bigint);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.discussion_invite(uuid, uuid[]) from public, anon;
grant execute on function public.discussion_invite(uuid, uuid[]) to authenticated;

-- My friends for this post's invite sheet: each with its real state and the strongest true reason to bring them in.
create or replace function public.conversation_people(p_post uuid, p_q text default null, p_limit integer default 50)
returns table (id uuid, username text, display_name text, avatar_path text, state text, invite_id uuid, reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare me uuid := auth.uid(); p public.posts;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into p from public.posts x where x.id = p_post;
  if not found or not public.can_view_post(p) then raise exception 'This conversation is not available' using errcode = '42501'; end if;
  return query
  with f as (
    select case when fr.requester = me then fr.addressee else fr.requester end as uid
      from public.friendships fr
     where fr.status = 'accepted' and (fr.requester = me or fr.addressee = me)
  ), c as (
    select pr.id, pr.username, pr.display_name, pr.avatar_path, pr.notif_prefs
      from f join public.profiles pr on pr.id = f.uid
     where not public.is_blocked(me, pr.id)
       and (p_q is null or btrim(p_q) = '' or pr.username ilike '%' || btrim(p_q) || '%' or pr.display_name ilike '%' || btrim(p_q) || '%')
     limit 500
  ), s as (
    select c.*,
      ci.id as inv_id, ci.inviter as inv_by, ci.status as inv_status, ci.expires_at as inv_exp,
      (c.id = p.author or exists (select 1 from public.comments k where k.post_id = p_post and k.author = c.id)) as taking_part,
      public.conversation_can_see(p_post, c.id) as can_see,
      (select count(*) from public.comments k join public.posts q on q.id = k.post_id
        where k.author = c.id and q.author = me and k.moderation_state = 'published' and k.created_at > now() - interval '90 days') as on_mine,
      (p.author <> me and exists (select 1 from public.follows fo where fo.follower = c.id and fo.target_type = 'profile' and fo.target_id = p.author)) as follows_author,
      (p.community_id is not null and exists (select 1 from public.community_members cm where cm.community_id = p.community_id and cm.user_id = c.id and cm.status = 'active')) as in_community
    from c left join public.conversation_invites ci on ci.post_id = p_post and ci.invitee = c.id
  )
  select s.id, s.username, s.display_name, s.avatar_path,
    case when s.taking_part then 'participating'
         when s.inv_status = 'pending' and s.inv_exp > now() then 'pending'
         when s.inv_status = 'accepted' then 'accepted'
         when s.inv_status = 'declined' then 'declined'
         when not s.can_see then 'cannot_see'
         when not coalesce((s.notif_prefs ->> 'discussion_invite')::boolean, true) then 'unavailable'
         when s.inv_status = 'pending' then 'expired'
         when s.inv_status = 'cancelled' then 'cancelled'
         else 'available' end,
    case when s.inv_by = me then s.inv_id end,
    case when s.taking_part then 'Already in this conversation'
         when s.in_community then 'Member of this community'
         when s.on_mine >= 3 then 'Often comments on your posts'
         when s.on_mine > 0 then 'Has commented on your posts'
         when s.follows_author then 'Follows the author'
         else 'Your friend' end
  from s
  order by (case when s.taking_part or not s.can_see then 1 else 0 end),
           (case when s.in_community then 3 else 0 end) + least(s.on_mine, 3) + (case when s.follows_author then 1 else 0 end) desc,
           coalesce(s.display_name, s.username)
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
end $$;
revoke execute on function public.conversation_people(uuid, text, integer) from public, anon;
grant execute on function public.conversation_people(uuid, text, integer) to authenticated;

-- The invited person answers. Accepting grants nothing; it records the answer for the person who invited them.
create or replace function public.conversation_invite_respond(p_invite uuid, p_accept boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare ci public.conversation_invites;
begin
  select * into ci from public.conversation_invites where id = p_invite and invitee = auth.uid() for update;
  if not found then raise exception 'This invitation is not yours' using errcode = '42501'; end if;
  if ci.status <> 'pending' then return ci.status; end if;
  if ci.expires_at <= now() then return 'expired'; end if;
  update public.conversation_invites set status = case when p_accept then 'accepted' else 'declined' end, responded_at = now() where id = p_invite;
  return case when p_accept then 'accepted' else 'declined' end;
end $$;
revoke execute on function public.conversation_invite_respond(uuid, boolean) from public, anon;
grant execute on function public.conversation_invite_respond(uuid, boolean) to authenticated;

-- The inviter takes an open invitation back; its unread notification goes with it.
create or replace function public.conversation_invite_cancel(p_invite uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare ci public.conversation_invites;
begin
  select * into ci from public.conversation_invites where id = p_invite and inviter = auth.uid() for update;
  if not found then raise exception 'You did not send this invitation' using errcode = '42501'; end if;
  if ci.status <> 'pending' or ci.expires_at <= now() then return case when ci.status = 'pending' then 'expired' else ci.status end; end if;
  update public.conversation_invites set status = 'cancelled', responded_at = now() where id = p_invite;
  delete from public.notifications n where n.user_id = ci.invitee and n.type = 'discussion_invite' and n.actor_id = ci.inviter
    and n.entity_id = ci.post_id and n.read_at is null;
  return 'cancelled';
end $$;
revoke execute on function public.conversation_invite_cancel(uuid) from public, anon;
grant execute on function public.conversation_invite_cancel(uuid) to authenticated;

-- Comments notify the post's author (as before) and now also the person a reply answers, unless one blocked the other.
create or replace function public.trg_comment_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare owner uuid; parent_author uuid;
begin
  if new.moderation_state <> 'published' then return new; end if;
  select author into owner from public.posts where id = new.post_id;
  perform public.notify(owner, 'comment', new.author, 'post', new.post_id, 'c:' || new.id);
  if new.parent_id is not null then
    select author into parent_author from public.comments where id = new.parent_id;
    if parent_author is not null and parent_author is distinct from owner and not public.is_blocked(parent_author, new.author) then
      perform public.notify(parent_author, 'comment_reply', new.author, 'post', new.post_id, 'r:' || new.id);
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.trg_comment_notify() from public, anon, authenticated;
