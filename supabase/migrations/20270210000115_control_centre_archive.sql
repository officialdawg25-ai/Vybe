-- 115: feature control centre, automatic-suspension switch, archiving published posts.
-- Additive. No rows are deleted or rewritten. Every switch starts ON except auto_suspend.

-- ---------------------------------------------------------------- 1. switches
insert into public.feature_switches (key, enabled, note) values
  ('posting', true, 'New posts'),
  ('reels', true, 'New reels and the Reels screen'),
  ('comments', true, 'New comments'),
  ('memories', true, 'Memories (stories)'),
  ('recaps', true, 'Recaps'),
  ('messaging', true, 'Sending messages'),
  ('group_chats', true, 'Starting group chats'),
  ('calls', true, 'Voice and video calls'),
  ('friend_requests', true, 'Friend requests'),
  ('communities', true, 'Creating and joining communities'),
  ('events', true, 'Creating plans and events'),
  ('live', true, 'Going live on Home'),
  ('stage_live', true, 'Going live on STAGE'),
  ('music', true, 'Releasing music'),
  ('ticket_sales', true, 'Buying and claiming tickets'),
  ('paid_stage', true, 'Paid STAGE passes'),
  ('shop', true, 'Organisation shop orders'),
  ('creator_bookings', true, 'Booking a creator'),
  ('artist_bookings', true, 'Booking an artist'),
  ('paid_plans', true, 'Paid subscriptions and plans'),
  ('paid_badges', true, 'Paid verification badges'),
  ('boost', true, 'Paid promotion of posts'),
  ('promoters', true, 'Promoter commission links'),
  ('payouts', true, 'Adding payout accounts'),
  ('opportunities', true, 'Posting and applying for opportunities'),
  ('new_organisations', true, 'Creating organisations'),
  ('ai_tools', true, 'AI writing and assistant tools'),
  ('auto_suspend', false, 'Suspend an account automatically, before a person has looked')
on conflict (key) do nothing;

-- One guard for every switch. It only stops people: scheduled jobs and payment confirmations have no signed-in user,
-- so money already in flight still settles. Because it is a trigger, it also covers every function that writes these tables.
create or replace function public.trg_feature_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and not public.feature_on(tg_argv[0]) then
    raise exception 'This is switched off on VYBE right now.' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.trg_feature_guard() from public, anon, authenticated;

do $$
declare g record;
begin
  for g in select * from (values
    ('posting', 'posts', ''), ('reels', 'posts', 'new.is_reel'),
    ('comments', 'comments', ''), ('memories', 'memories', ''), ('recaps', 'recaps', ''),
    ('messaging', 'messages', ''), ('group_chats', 'conversations', 'new.is_group'), ('calls', 'calls', ''),
    ('friend_requests', 'friendships', ''),
    ('communities', 'communities', ''), ('communities', 'community_members', ''),
    ('events', 'events', ''),
    ('live', 'live_streams', 'new.surface = ''home'''), ('stage_live', 'live_streams', 'new.surface = ''stage'''),
    ('music', 'music_releases', ''),
    ('ticket_sales', 'orders', ''), ('paid_stage', 'stage_orders', ''), ('shop', 'shop_orders', ''),
    ('creator_bookings', 'bookings', ''), ('artist_bookings', 'artist_bookings', ''),
    ('paid_plans', 'plan_orders', ''), ('paid_badges', 'badge_orders', ''),
    ('boost', 'sponsor_orders', ''), ('boost', 'sponsored_posts', ''),
    ('promoters', 'promoter_links', ''), ('payouts', 'payout_accounts', ''),
    ('opportunities', 'opportunities', ''), ('opportunities', 'opportunity_applications', ''),
    ('new_organisations', 'organizations', ''),
    ('ai_tools', 'ai_requests', '')
  ) v(key, tbl, cond) loop
    execute format('drop trigger if exists %I on public.%I', 'zz_switch_' || g.key, g.tbl);
    execute format('create trigger %I before insert on public.%I for each row %s execute function public.trg_feature_guard(%L)',
      'zz_switch_' || g.key, g.tbl, case when g.cond = '' then '' else 'when (' || g.cond || ')' end, g.key);
  end loop;
end $$;

-- A scheduled stream cannot be started while its kind of live is off.
drop trigger if exists zz_switch_live_start on public.live_streams;
create trigger zz_switch_live_start before update of status on public.live_streams for each row
  when (new.status = 'live' and old.status <> 'live' and new.surface = 'home') execute function public.trg_feature_guard('live');
drop trigger if exists zz_switch_stage_start on public.live_streams;
create trigger zz_switch_stage_start before update of status on public.live_streams for each row
  when (new.status = 'live' and old.status <> 'live' and new.surface = 'stage') execute function public.trg_feature_guard('stage_live');

-- ---------------------------------------------------------------- 2. rewrite helpers
create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;

-- ---------------------------------------------------------------- 3. automatic suspension
-- The automatic check still removes the content at once, puts it on legal hold and raises a critical case.
-- With auto_suspend off, the account is only suspended when a person decides to.
select pg_temp.patch('public.mod_verdict(text, jsonb)',
  'if who is not null and public.restriction_now(who) is distinct from ''suspend'' then',
  'if who is not null and public.feature_on(''auto_suspend'') and public.restriction_now(who) is distinct from ''suspend'' then');

-- Suspensions in force, for the control centre.
create or replace function public.admin_suspensions() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x.since desc) from (
    select r.id, r.user_id, p.username, p.display_name, r.reason_code, r.note, r.created_at as since, r.ends_at,
           (r.created_by is null) as automatic
      from public.account_restrictions r join public.profiles p on p.id = r.user_id
     where r.kind = 'suspend' and r.lifted_at is null and (r.ends_at is null or r.ends_at > now())
     order by r.created_at desc limit 200) x), '[]'::jsonb);
end $$;
revoke execute on function public.admin_suspensions() from public, anon;
grant execute on function public.admin_suspensions() to authenticated;

-- ---------------------------------------------------------------- 4. archived posts
alter table public.posts add column if not exists archived_at timestamptz;

-- An archived post is out of sight everywhere, its author included (they see it in Archive). Staff can still open one that was reported.
create or replace function public.can_view_post(p public.posts) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p.archived_at is not null then
    public.is_staff() and exists (select 1 from public.moderation_cases mc where mc.entity_type = 'post' and mc.entity_id = p.id)
  else
    p.author = auth.uid() or public.is_staff() or (
      (p.moderation_state = 'published' or (p.moderation_state = 'limited' and not public.is_minor(auth.uid()))) and
      (p.release_at is null or p.release_at <= now()) and
      not public.is_blocked(auth.uid(), p.author) and (
        case when p.space_id is not null then public.space_role(p.space_id) is not null
        else p.visibility = 'public'
          or (p.visibility = 'friends' and public.are_friends(auth.uid(), p.author))
          or (p.visibility = 'community' and public.is_community_member(p.community_id)) end))
  end
$$;

-- The lists that read posts without that rule.
select pg_temp.patch('public.public_discussions(integer, integer, text, integer)', 'and p.moderation_state = ''published''', 'and p.moderation_state = ''published'' and p.archived_at is null');
select pg_temp.patch('public.conversation_can_see(uuid, uuid)', 'and p.moderation_state = ''published''', 'and p.moderation_state = ''published'' and p.archived_at is null');
select pg_temp.patch('public.sponsored_feed(text, integer)', 'and p.community_id is null', 'and p.community_id is null and p.archived_at is null');
select pg_temp.patch('public.org_publications(uuid)', 'where p.organization_id = p_org order by', 'where p.organization_id = p_org and p.archived_at is null order by');

create or replace function public.post_archive(p_post uuid, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare po public.posts;
begin
  select * into po from public.posts where id = p_post for update;
  if po.id is null or auth.uid() is null
     or not (po.author = auth.uid() or (po.organization_id is not null and public.org_can(po.organization_id, 'publish'))) then
    raise exception 'Post not found' using errcode = 'P0002';
  end if;
  update public.posts set archived_at = case when p_on then coalesce(archived_at, now()) end where id = p_post;
end $$;
revoke execute on function public.post_archive(uuid, boolean) from public, anon;
grant execute on function public.post_archive(uuid, boolean) to authenticated;

create or replace function public.my_archived_posts() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.archived_at desc), '[]'::jsonb) from (
    select p.id, left(p.body, 140) as body, p.media_path, p.media_type, p.created_at, p.archived_at, o.name as organisation
      from public.posts p left join public.organizations o on o.id = p.organization_id
     where p.archived_at is not null
       and (p.author = auth.uid() or (p.organization_id is not null and public.org_can(p.organization_id, 'publish')))
     order by p.archived_at desc limit 200) x
$$;
revoke execute on function public.my_archived_posts() from public, anon;
grant execute on function public.my_archived_posts() to authenticated;
