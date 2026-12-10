-- Migration 76: Trust & Safety foundation (quarantine lifecycle, decisions, enforcement, appeals).
--
-- 1. STATE. posts.moderation_state and comments.moderation_state: pending → published | limited | removed. Every
--    existing row is 'published', so nothing already on VYBE changes. The state is set ONLY by the database: a trigger
--    ignores whatever a client sends on insert, and no client may update it (column grants do not include it; a guard
--    trigger reverts any change made outside the moderation functions).
--      pending   only the author (and staff) can see it ("Checking your post"); nothing is notified yet
--      published visible as before
--      limited   visible where it already was, but left out of Home, Reels, Discover and trending for everyone else
--      removed   only the author (with the reason, to appeal) and staff can see it; kept for appeals and evidence
--    New posts start 'pending' only when safety_settings.screen_new is on. It ships OFF: the scanner (Phase 2) must be
--    deployed and verified first, so switching this migration on can never strand posts.
-- 2. SOFT REMOVAL. staff_remove_content no longer deletes posts or comments; it marks them removed and records a decision.
-- 3. CASES. moderation_cases groups everything about one item (scan results, reports, decisions). moderation_signals keeps
--    each automated result; moderation_decisions is append-only (who decided what, and why).
-- 4. ENFORCEMENT. account_restrictions (warning / limit_posting / suspend, optionally until a date), enforced on post and
--    comment insert. 5. APPEALS. One appeal per decision; a different staff member's review is recorded.
-- 6. REPORTS open (or join) a case; enough distinct reporters in 24 hours limit the item until someone reviews it.
-- 7. SCAN QUEUE. moderation_queue holds pending items for the scanner Worker, which claims them with a lease
--    (mod_claim) and returns results (mod_verdict). Both need the Worker's key. A failed or unaffordable check leaves the
--    item pending (fail closed); after max_attempts it goes to a person.
--
-- Rollback (nothing destructive): drop the functions and tables created here, the columns moderation_state/moderated_at,
-- and restore can_view_post, comments_select, media_visible_many, staff_remove_content, trg_comment_notify, trg_post_tag
-- and trg_post_announce from migrations 61, 1, 59, 29, 1, 11 and 63.

-- ---------------------------------------------------------------- settings (staff only)
create table if not exists public.safety_settings (
  id boolean primary key default true check (id),
  screen_new boolean not null default false,
  legal_contact text not null default '' check (char_length(legal_contact) <= 200),
  report_limit integer not null default 3 check (report_limit between 2 and 50),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  text_block text[] not null default array['S1', 'S3', 'S4', 'S9', 'S10'],
  text_review text[] not null default array['S2', 'S5', 'S7', 'S11', 'S12'],
  media_block real not null default 0.85 check (media_block > 0 and media_block <= 1),
  media_review real not null default 0.5 check (media_review > 0 and media_review <= 1),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.safety_settings (id, legal_contact) values (true, 'Mashao Pervez McCoy Lebepe') on conflict (id) do nothing;
alter table public.safety_settings enable row level security;
revoke all on public.safety_settings from anon, authenticated;
grant select on public.safety_settings to authenticated;
drop policy if exists safety_settings_staff on public.safety_settings;
create policy safety_settings_staff on public.safety_settings for select to authenticated using (public.is_staff());

create or replace function public.safety_screen_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select screen_new from public.safety_settings), false);
$$;

-- ---------------------------------------------------------------- 1. state columns
alter table public.posts add column if not exists moderation_state text not null default 'published';
alter table public.posts add column if not exists moderated_at timestamptz;
alter table public.comments add column if not exists moderation_state text not null default 'published';
alter table public.comments add column if not exists moderated_at timestamptz;
do $$ begin
  alter table public.posts add constraint posts_moderation_state_check check (moderation_state in ('pending', 'published', 'limited', 'removed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.comments add constraint comments_moderation_state_check check (moderation_state in ('pending', 'published', 'limited', 'removed'));
exception when duplicate_object then null; end $$;
create index if not exists posts_unpublished_idx on public.posts (moderation_state, created_at) where moderation_state <> 'published';
create index if not exists comments_unpublished_idx on public.comments (moderation_state, created_at) where moderation_state <> 'published';

-- Only these functions may change a state; they set this flag for the length of their transaction.
create or replace function public.mod_allow() returns void
language sql volatile set search_path = '' as $$ select set_config('vybe.moderating', 'on', true); $$;
revoke execute on function public.mod_allow() from public, anon, authenticated;

-- ---------------------------------------------------------------- 4. restrictions (needed by the insert guard)
create table if not exists public.account_restrictions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('warning', 'limit_posting', 'suspend')),
  reason_code text not null check (reason_code ~ '^[a-z_]{3,40}$'),
  note text not null default '' check (char_length(note) <= 1000),
  case_id uuid,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  lifted_at timestamptz,
  lifted_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);
create index if not exists account_restrictions_user_idx on public.account_restrictions (user_id, created_at desc);
alter table public.account_restrictions enable row level security;
revoke all on public.account_restrictions from anon, authenticated;
grant select on public.account_restrictions to authenticated;
drop policy if exists account_restrictions_read on public.account_restrictions;
create policy account_restrictions_read on public.account_restrictions for select to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- The restriction in force for a member (suspend beats limit_posting); warnings never block.
create or replace function public.restriction_now(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select r.kind from public.account_restrictions r
   where r.user_id = p_user and r.kind <> 'warning' and r.lifted_at is null and r.starts_at <= now() and (r.ends_at is null or r.ends_at > now())
   order by case r.kind when 'suspend' then 0 else 1 end limit 1;
$$;

-- ---------------------------------------------------------------- 7. scan queue (needed by the insert guard)
create table if not exists public.moderation_queue (
  entity_type text not null check (entity_type in ('post', 'comment')),
  entity_id uuid not null,
  attempts integer not null default 0,
  leased_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  primary key (entity_type, entity_id)
);
create index if not exists moderation_queue_next_idx on public.moderation_queue (created_at) where leased_until is null;
alter table public.moderation_queue enable row level security;
revoke all on public.moderation_queue from anon, authenticated;

-- Insert guard: the server decides the starting state, and restricted accounts can't post.
create or replace function public.trg_mod_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r text := public.restriction_now(new.author);
begin
  if r = 'suspend' then raise exception 'Your account is suspended, so you can''t post right now. See Settings › Account status.' using errcode = '42501'; end if;
  if r = 'limit_posting' and TG_TABLE_NAME = 'posts' then
    raise exception 'Posting is paused on your account for now. See Settings › Account status.' using errcode = '42501';
  end if;
  new.moderation_state := case when public.safety_screen_on() then 'pending' else 'published' end;
  new.moderated_at := null;
  return new;
end $$;
drop trigger if exists mod_insert on public.posts;
create trigger mod_insert before insert on public.posts for each row execute function public.trg_mod_insert();
drop trigger if exists mod_insert on public.comments;
create trigger mod_insert before insert on public.comments for each row execute function public.trg_mod_insert();

create or replace function public.trg_mod_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.moderation_state = 'pending' then
    insert into public.moderation_queue (entity_type, entity_id) values (case TG_TABLE_NAME when 'posts' then 'post' else 'comment' end, new.id)
      on conflict (entity_type, entity_id) do update set attempts = 0, leased_until = null, last_error = null, created_at = now();
  end if;
  return null;
end $$;
drop trigger if exists mod_enqueue on public.posts;
create trigger mod_enqueue after insert on public.posts for each row when (new.moderation_state = 'pending') execute function public.trg_mod_enqueue();
drop trigger if exists mod_requeue on public.posts;
create trigger mod_requeue after update on public.posts for each row when (new.moderation_state = 'pending' and old.moderation_state <> 'pending') execute function public.trg_mod_enqueue();
drop trigger if exists mod_enqueue on public.comments;
create trigger mod_enqueue after insert on public.comments for each row when (new.moderation_state = 'pending') execute function public.trg_mod_enqueue();
drop trigger if exists mod_requeue on public.comments;
create trigger mod_requeue after update on public.comments for each row when (new.moderation_state = 'pending' and old.moderation_state <> 'pending') execute function public.trg_mod_enqueue();

-- Update guard: state changes only inside moderation functions; an edit to something already checked is checked again.
create or replace function public.trg_mod_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('vybe.moderating', true), '') <> 'on' then
    new.moderation_state := old.moderation_state;
    new.moderated_at := old.moderated_at;
    if old.moderation_state = 'removed' and new.body is distinct from old.body then
      raise exception 'This was removed. You can appeal from Settings › Account status.' using errcode = '42501';
    end if;
    if public.safety_screen_on() and old.moderation_state in ('published', 'limited') and new.body is distinct from old.body then
      new.moderation_state := 'pending';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists mod_update on public.posts;
create trigger mod_update before update on public.posts for each row execute function public.trg_mod_update();
drop trigger if exists mod_update on public.comments;
create trigger mod_update before update on public.comments for each row execute function public.trg_mod_update();

-- ---------------------------------------------------------------- visibility
create or replace function public.can_view_post(p public.posts) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.author = auth.uid() or public.is_staff() or (
    p.moderation_state in ('published', 'limited') and
    not public.is_blocked(auth.uid(), p.author) and (
      case when p.space_id is not null then public.space_role(p.space_id) is not null
      else p.visibility = 'public'
        or (p.visibility = 'friends' and public.are_friends(auth.uid(), p.author))
        or (p.visibility = 'community' and public.is_community_member(p.community_id)) end));
$$;

drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id)
         and (moderation_state in ('published', 'limited') or author = auth.uid() or public.is_staff()));

-- Media of something waiting or removed is only signed for its author (their own folder) and staff.
create or replace function public.media_visible_many(p_paths text[])
returns setof text
language sql stable security invoker set search_path = '' as $$
  select x from unnest(p_paths[1:100]) x
   where (storage.foldername(x))[1] = (select auth.uid())::text
      or exists (select 1 from public.posts p where (p.media_path = x or p.music_path = x) and (p.moderation_state in ('published', 'limited') or public.is_staff()))
      or exists (select 1 from public.post_media pm join public.posts p on p.id = pm.post_id
                  where (pm.path = x or pm.poster_path = x or pm.display_path = x) and (p.moderation_state in ('published', 'limited') or public.is_staff()))
      or exists (select 1 from public.comments c where (c.audio_path = x or c.video_path = x) and (c.moderation_state in ('published', 'limited') or public.is_staff()))
      or exists (select 1 from public.profiles pr where pr.avatar_path = x or pr.cover_path = x or pr.avatar_motion_path = x)
      or exists (select 1 from public.events e where e.cover_path = x or e.hero_video_path = x)
      or exists (select 1 from public.event_lineup l where l.image_path = x)
      or exists (select 1 from public.communities c where c.cover_path = x or c.avatar_path = x)
      or exists (select 1 from public.memories m where m.media_path = x or m.music_path = x)
      or exists (select 1 from public.memory_replies r where r.audio_path = x)
      or exists (select 1 from public.messages m where m.media_path = x or m.audio_path = x)
      or exists (select 1 from public.organizations o where o.avatar_path = x or o.cover_path = x)
      or exists (select 1 from public.media_assets a where a.organization_id is not null and (a.path = x or a.thumb_path = x))
      or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = x)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = x)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = x)
      or exists (select 1 from public.recap_assets ra where (ra.media_path = x or ra.media_path || '.jpg' = x) and ra.status <> 'removed');
$$;

-- ---------------------------------------------------------------- notifications wait for publishing
create or replace function public.trg_comment_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare owner uuid;
begin
  if new.moderation_state <> 'published' then return new; end if;
  select author into owner from public.posts where id = new.post_id;
  perform public.notify(owner, 'comment', new.author, 'post', new.post_id, 'c:' || new.id);
  return new;
end $$;

create or replace function public.trg_post_tag() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  select count(*) into n from public.post_tags where post_id = new.post_id;
  if n >= 10 then raise exception 'You can tag up to 10 people'; end if;
  if (select moderation_state from public.posts where id = new.post_id) = 'published' then
    perform public.notify(new.user_id, 'post_tag', (select author from public.posts where id = new.post_id), 'post', new.post_id, 'tag:' || new.post_id || ':' || new.user_id);
  end if;
  return new;
end $$;

drop trigger if exists post_announce on public.posts;
create trigger post_announce after insert on public.posts for each row when (new.announcement and new.moderation_state = 'published')
  execute function public.trg_post_announce();

-- What publishing a waiting item sends (the same notifications it would have sent at once).
create or replace function public.mod_on_publish(p_type text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts; c public.comments; t record;
begin
  if p_type = 'post' then
    select * into p from public.posts where id = p_id;
    for t in select user_id from public.post_tags where post_id = p_id loop
      perform public.notify(t.user_id, 'post_tag', p.author, 'post', p_id, 'tag:' || p_id || ':' || t.user_id);
    end loop;
    if p.announcement then
      perform public.notify(m.user_id, 'community_announcement', p.author, 'post', p.id, 'cann:' || p.id || ':' || m.user_id)
         from public.community_members m
        where m.community_id = p.community_id and m.status = 'active' and m.notify <> 'mute' and m.user_id <> p.author
          and (p.space_id is not null or m.role <> 'guest')
          and (p.space_id is null or exists (select 1 from public.community_spaces s where s.id = p.space_id and (s.access = 'open' or m.role in ('owner', 'admin')
               or exists (select 1 from public.space_members sm where sm.space_id = s.id and sm.user_id = m.user_id))));
    end if;
  else
    select * into c from public.comments where id = p_id;
    perform public.notify((select author from public.posts where id = c.post_id), 'comment', c.author, 'post', c.post_id, 'c:' || c.id);
  end if;
end $$;
revoke execute on function public.mod_on_publish(text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- 3. cases, signals, decisions
create table if not exists public.moderation_cases (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null check (entity_type in ('post', 'comment', 'profile', 'message', 'community', 'event', 'stream', 'event_review', 'opportunity', 'recap', 'recap_asset')),
  entity_id uuid not null,
  subject_user uuid references public.profiles(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'closed')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'critical')),
  reason text not null default 'report' check (reason in ('scan_flag', 'scan_failed', 'report', 'appeal', 'staff')),
  legal_hold boolean not null default false,       -- evidence kept for the legal contact; nothing is purged while set
  reports integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index if not exists moderation_cases_open_key on public.moderation_cases (entity_type, entity_id) where status = 'open';
create index if not exists moderation_cases_queue_idx on public.moderation_cases (status, priority, created_at);

create table if not exists public.moderation_signals (
  id bigint generated always as identity primary key,
  entity_type text not null check (entity_type in ('post', 'comment')),
  entity_id uuid not null,
  source text not null check (source in ('text', 'image', 'video', 'audio')),
  model text not null check (char_length(model) <= 80),
  verdict text not null check (verdict in ('safe', 'review', 'block', 'error')),
  categories text[] not null default '{}',
  scores jsonb not null default '{}',
  neurons integer not null default 0 check (neurons >= 0),
  created_at timestamptz not null default now()
);
create index if not exists moderation_signals_entity_idx on public.moderation_signals (entity_type, entity_id, created_at desc);

create table if not exists public.moderation_decisions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid references public.moderation_cases(id) on delete set null,
  entity_type text not null,
  entity_id uuid not null,
  subject_user uuid references public.profiles(id) on delete set null,
  actor uuid references auth.users(id) on delete set null,          -- null = the automatic check
  action text not null check (action in ('publish', 'limit', 'remove', 'restore', 'dismiss', 'escalate', 'warn', 'limit_posting', 'suspend', 'lift')),
  reason_code text not null check (reason_code ~ '^[a-z_]{3,40}$'),
  note text not null default '' check (char_length(note) <= 1000),
  created_at timestamptz not null default now()
);
create index if not exists moderation_decisions_subject_idx on public.moderation_decisions (subject_user, created_at desc);
create index if not exists moderation_decisions_entity_idx on public.moderation_decisions (entity_type, entity_id, created_at desc);
create or replace function public.trg_mod_decisions_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if TG_OP = 'UPDATE' and new.case_id is null and old.case_id is not null and (new.id, new.action, new.reason_code, new.note, new.actor) = (old.id, old.action, old.reason_code, old.note, old.actor) then
    return new;   -- only the case link may clear (when a case row is deleted)
  end if;
  raise exception 'Moderation decisions are append-only' using errcode = '42501';
end $$;
drop trigger if exists mod_decisions_append_only on public.moderation_decisions;
create trigger mod_decisions_append_only before update or delete on public.moderation_decisions
  for each row execute function public.trg_mod_decisions_append_only();

create table if not exists public.moderation_appeals (
  id uuid primary key default gen_random_uuid(),
  decision_id uuid not null unique references public.moderation_decisions(id),
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 10 and 1000),
  status text not null default 'open' check (status in ('open', 'upheld', 'overturned')),
  response text not null default '' check (char_length(response) <= 1000),
  reviewer uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);
create index if not exists moderation_appeals_open_idx on public.moderation_appeals (status, created_at);

alter table public.moderation_cases enable row level security;
alter table public.moderation_signals enable row level security;
alter table public.moderation_decisions enable row level security;
alter table public.moderation_appeals enable row level security;
revoke all on public.moderation_cases, public.moderation_signals, public.moderation_decisions, public.moderation_appeals from anon, authenticated;
grant select on public.moderation_cases, public.moderation_signals, public.moderation_decisions, public.moderation_appeals to authenticated;
drop policy if exists moderation_cases_staff on public.moderation_cases;
create policy moderation_cases_staff on public.moderation_cases for select to authenticated using (public.is_staff());
drop policy if exists moderation_signals_staff on public.moderation_signals;
create policy moderation_signals_staff on public.moderation_signals for select to authenticated using (public.is_staff());
drop policy if exists moderation_decisions_read on public.moderation_decisions;
create policy moderation_decisions_read on public.moderation_decisions for select to authenticated using (subject_user = auth.uid() or public.is_staff());
drop policy if exists moderation_appeals_read on public.moderation_appeals;
create policy moderation_appeals_read on public.moderation_appeals for select to authenticated using (user_id = auth.uid() or public.is_staff());

-- ---------------------------------------------------------------- internals
create or replace function public.mod_subject(p_type text, p_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select case p_type
    when 'post' then (select author from public.posts where id = p_id)
    when 'comment' then (select author from public.comments where id = p_id)
    when 'profile' then p_id
    when 'message' then (select sender from public.messages where id = p_id)
    when 'community' then (select created_by from public.communities where id = p_id)
    when 'event' then (select host from public.events where id = p_id)
    else null end;
$$;

-- The open case for an item, created if there isn't one.
create or replace function public.mod_case(p_type text, p_id uuid, p_reason text, p_priority text default 'normal') returns uuid
language plpgsql security definer set search_path = '' as $$
declare cid uuid;
begin
  select id into cid from public.moderation_cases where entity_type = p_type and entity_id = p_id and status = 'open';
  if cid is null then
    insert into public.moderation_cases (entity_type, entity_id, subject_user, reason, priority)
      values (p_type, p_id, public.mod_subject(p_type, p_id), p_reason, p_priority)
      on conflict (entity_type, entity_id) where status = 'open' do nothing returning id into cid;
    if cid is null then select id into cid from public.moderation_cases where entity_type = p_type and entity_id = p_id and status = 'open'; end if;
  else
    update public.moderation_cases set updated_at = now(),
      priority = case when array_position(array['low', 'normal', 'high', 'critical'], p_priority) > array_position(array['low', 'normal', 'high', 'critical'], priority) then p_priority else priority end
     where id = cid;
  end if;
  return cid;
end $$;

-- Apply a state to a post or comment and record why. Returns the decision id.
create or replace function public.mod_apply(p_type text, p_id uuid, p_action text, p_reason text, p_note text, p_case uuid, p_actor uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare st text; prev text; did uuid; who uuid := public.mod_subject(p_type, p_id);
begin
  st := case p_action when 'publish' then 'published' when 'restore' then 'published' when 'limit' then 'limited' when 'remove' then 'removed' end;
  if st is not null and p_type in ('post', 'comment') then
    perform public.mod_allow();
    if p_type = 'post' then
      select moderation_state into prev from public.posts where id = p_id for update;
      update public.posts set moderation_state = st, moderated_at = now() where id = p_id;
    else
      select moderation_state into prev from public.comments where id = p_id for update;
      update public.comments set moderation_state = st, moderated_at = now() where id = p_id;
    end if;
    delete from public.moderation_queue where entity_type = p_type and entity_id = p_id;
    if st = 'published' and prev = 'pending' then perform public.mod_on_publish(p_type, p_id); end if;
  end if;
  insert into public.moderation_decisions (case_id, entity_type, entity_id, subject_user, actor, action, reason_code, note)
    values (p_case, p_type, p_id, who, p_actor, p_action, p_reason, left(coalesce(p_note, ''), 1000)) returning id into did;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
    values (p_actor, 'moderation.' || p_action, p_type, p_id, jsonb_build_object('reason', p_reason, 'case', p_case, 'decision', did));
  -- The member hears about anything that takes their content down or limits it (not about routine publishing).
  if p_action in ('remove', 'limit', 'restore') and who is not null then
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
      values (who, 'moderation', null, p_type, p_id, 'mod:' || did) on conflict (user_id, dedupe_key) do nothing;
  end if;
  return did;
end $$;
revoke execute on function public.mod_subject(text, uuid), public.mod_case(text, uuid, text, text),
  public.mod_apply(text, uuid, text, text, text, uuid, uuid) from public, anon, authenticated;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message', 'moderation', 'account_status', 'appeal_update'));

-- ---------------------------------------------------------------- 2. soft removal from the reports screen
create or replace function public.staff_remove_content(rid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.reports; cid uuid;
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into r from public.reports where id = rid;
  if not found then raise exception 'report not found'; end if;
  case r.entity_type
    when 'post', 'comment' then
      cid := public.mod_case(r.entity_type, r.entity_id, 'report');
      perform public.mod_apply(r.entity_type, r.entity_id, 'remove', 'reported', 'Removed from a report', cid, auth.uid());
      update public.moderation_cases set status = 'closed', closed_at = now(), updated_at = now() where id = cid;
    when 'event' then update public.events set status = 'cancelled' where id = r.entity_id;
    when 'community' then delete from public.communities where id = r.entity_id;
    when 'stream' then update public.live_streams set status = 'cancelled' where id = r.entity_id and status = 'scheduled';
    when 'message' then update public.messages set body = 'Message removed', deleted_at = now() where id = r.entity_id;
    when 'event_review' then update public.event_reviews set status = 'hidden', moderation_note = 'Removed after a report' where id = r.entity_id;
    else raise exception 'this content type cannot be removed from here';
  end case;
  update public.reports set status = 'actioned' where id = rid;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'content.removed', r.entity_type, r.entity_id, jsonb_build_object('report', rid, 'soft', r.entity_type in ('post', 'comment')));
end $$;

-- ---------------------------------------------------------------- 6. reports open cases
create or replace function public.trg_report_case() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cid uuid; n integer; lim integer := (select report_limit from public.safety_settings); st text;
begin
  cid := public.mod_case(new.entity_type, new.entity_id, 'report');
  select count(distinct reporter) into n from public.reports
   where entity_type = new.entity_type and entity_id = new.entity_id and created_at > now() - interval '24 hours' and status in ('submitted', 'reviewing', 'escalated');
  update public.moderation_cases set reports = reports + 1, priority = case when n >= lim and priority in ('low', 'normal') then 'high' else priority end where id = cid;
  if n >= coalesce(lim, 3) and new.entity_type in ('post', 'comment') then
    st := case new.entity_type when 'post' then (select moderation_state from public.posts where id = new.entity_id)
                               else (select moderation_state from public.comments where id = new.entity_id) end;
    if st = 'published' then
      perform public.mod_apply(new.entity_type, new.entity_id, 'limit', 'many_reports', n || ' people reported this in 24 hours; limited until reviewed', cid, null);
    end if;
  end if;
  return null;
end $$;
drop trigger if exists report_case on public.reports;
create trigger report_case after insert on public.reports for each row execute function public.trg_report_case();

-- ---------------------------------------------------------------- staff: the moderation centre
create or replace function public.mod_queue(p_tab text default 'open', p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_tab = 'appeals' then
    return coalesce((select jsonb_agg(x order by x->>'created_at') from (
      select jsonb_build_object('appeal', a.id, 'body', a.body, 'created_at', a.created_at, 'decision', d.id, 'action', d.action, 'reason', d.reason_code,
        'note', d.note, 'decided_at', d.created_at, 'decided_by_me', d.actor = auth.uid(), 'entity_type', d.entity_type, 'entity_id', d.entity_id,
        'user', jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name),
        'content', public.mod_content(d.entity_type, d.entity_id)) as x
        from public.moderation_appeals a join public.moderation_decisions d on d.id = a.decision_id join public.profiles p on p.id = a.user_id
       where a.status = 'open' order by a.created_at limit least(greatest(p_limit, 1), 100)) q), '[]');
  end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object('id', c.id, 'entity_type', c.entity_type, 'entity_id', c.entity_id, 'status', c.status, 'priority', c.priority,
      'reason', c.reason, 'reports', c.reports, 'legal_hold', c.legal_hold, 'created_at', c.created_at,
      'user', (select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name,
               'restriction', public.restriction_now(p.id),
               'past', (select count(*) from public.moderation_decisions d where d.subject_user = p.id and d.action in ('remove', 'limit', 'warn', 'limit_posting', 'suspend')))
               from public.profiles p where p.id = c.subject_user),
      'content', public.mod_content(c.entity_type, c.entity_id),
      'signals', coalesce((select jsonb_agg(jsonb_build_object('source', s.source, 'model', s.model, 'verdict', s.verdict, 'categories', s.categories, 'at', s.created_at) order by s.created_at desc)
                  from public.moderation_signals s where s.entity_type = c.entity_type and s.entity_id = c.entity_id), '[]'),
      'report_reasons', coalesce((select jsonb_agg(r.reason order by r.created_at desc) from (select reason, created_at from public.reports r
                  where r.entity_type = c.entity_type and r.entity_id = c.entity_id order by created_at desc limit 5) r), '[]'),
      'history', coalesce((select jsonb_agg(jsonb_build_object('action', d.action, 'reason', d.reason_code, 'note', d.note, 'auto', d.actor is null, 'at', d.created_at) order by d.created_at desc)
                  from public.moderation_decisions d where d.entity_type = c.entity_type and d.entity_id = c.entity_id), '[]')) as x
      from public.moderation_cases c
     where (p_tab = 'open' and c.status = 'open') or (p_tab = 'closed' and c.status = 'closed') or (p_tab = 'held' and c.legal_hold)
     order by case c.priority when 'critical' then 0 when 'high' then 1 when 'normal' then 2 else 3 end, c.created_at
     limit least(greatest(p_limit, 1), 100)) q), '[]');
end $$;

-- What a moderator needs to judge an item (no private data beyond the item itself).
create or replace function public.mod_content(p_type text, p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case p_type
    when 'post' then (select jsonb_build_object('text', p.body, 'state', p.moderation_state, 'media_path', p.media_path, 'media_type', p.media_type,
       'media', coalesce((select jsonb_agg(jsonb_build_object('path', m.path, 'type', m.type) order by m.sort) from public.post_media m where m.post_id = p.id), '[]'),
       'visibility', p.visibility, 'is_reel', p.is_reel, 'created_at', p.created_at) from public.posts p where p.id = p_id)
    when 'comment' then (select jsonb_build_object('text', c.body, 'state', c.moderation_state, 'post_id', c.post_id, 'audio_path', c.audio_path,
       'video_path', c.video_path, 'created_at', c.created_at) from public.comments c where c.id = p_id)
    when 'profile' then (select jsonb_build_object('text', coalesce(pr.display_name, '') || ' — ' || coalesce(pr.bio, ''), 'avatar_path', pr.avatar_path) from public.profiles pr where pr.id = p_id)
    else jsonb_build_object('text', null)
  end;
$$;
revoke execute on function public.mod_content(text, uuid) from public, anon, authenticated;

-- One decision on a case. Actions on the item: publish, limit, remove, restore, dismiss (leave as is), escalate.
-- Optional account action: warn, limit_posting or suspend for p_days (null = until lifted). Closes the case unless escalated.
create or replace function public.mod_decide(p_case uuid, p_action text, p_reason text, p_note text default '',
  p_account text default null, p_days integer default null, p_hold boolean default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.moderation_cases; did uuid; rid uuid;
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_action not in ('publish', 'limit', 'remove', 'restore', 'dismiss', 'escalate') then raise exception 'Unknown action' using errcode = '22023'; end if;
  if p_account is not null and p_account not in ('warn', 'limit_posting', 'suspend') then raise exception 'Unknown account action' using errcode = '22023'; end if;
  if p_account = 'suspend' and not public.is_admin() then raise exception 'Only admins suspend accounts' using errcode = '42501'; end if;
  if p_reason !~ '^[a-z_]{3,40}$' then raise exception 'Choose a reason' using errcode = '22023'; end if;
  if p_action in ('remove', 'limit') and coalesce(btrim(p_note), '') = '' then raise exception 'Write a short note the member will see' using errcode = '22023'; end if;
  select * into c from public.moderation_cases where id = p_case for update;
  if not found then raise exception 'Case not found' using errcode = 'P0002'; end if;
  if c.status <> 'open' then raise exception 'This case is already closed' using errcode = '22023'; end if;
  if p_action in ('publish', 'limit', 'remove', 'restore') and c.entity_type not in ('post', 'comment') then
    raise exception 'Use the reports screen for this kind of item' using errcode = '22023';
  end if;
  did := public.mod_apply(c.entity_type, c.entity_id, p_action, p_reason, p_note, c.id, auth.uid());
  if p_account is not null and c.subject_user is not null then
    insert into public.account_restrictions (user_id, kind, reason_code, note, case_id, ends_at, created_by)
      values (c.subject_user, case p_account when 'warn' then 'warning' else p_account end, p_reason, left(coalesce(p_note, ''), 1000), c.id,
              case when p_days is not null and p_days > 0 then now() + make_interval(days => least(p_days, 3650)) end, auth.uid()) returning id into rid;
    insert into public.moderation_decisions (case_id, entity_type, entity_id, subject_user, actor, action, reason_code, note)
      values (c.id, 'profile', c.subject_user, c.subject_user, auth.uid(), p_account, p_reason, left(coalesce(p_note, ''), 1000));
    insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
      values (c.subject_user, 'account_status', null, 'profile', c.subject_user, 'acct:' || rid) on conflict (user_id, dedupe_key) do nothing;
  end if;
  update public.moderation_cases set legal_hold = coalesce(p_hold, legal_hold), updated_at = now(),
    status = case when p_action = 'escalate' then 'open' else 'closed' end,
    priority = case when p_action = 'escalate' then 'high' else priority end,
    closed_at = case when p_action = 'escalate' then null else now() end
   where id = c.id;
  -- Reports about this item are settled with the case.
  if p_action <> 'escalate' then
    update public.reports set status = case when p_action in ('remove', 'limit') then 'actioned' else 'dismissed' end
     where entity_type = c.entity_type and entity_id = c.entity_id and status in ('submitted', 'reviewing', 'escalated');
  end if;
  return jsonb_build_object('decision', did, 'restriction', rid);
end $$;

-- Open a case by hand (for anything a moderator spots).
create or replace function public.mod_open(p_type text, p_id uuid, p_note text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  return public.mod_case(p_type, p_id, 'staff');
end $$;

create or replace function public.mod_lift(p_restriction uuid, p_note text default '') returns void
language plpgsql security definer set search_path = '' as $$
declare r public.account_restrictions;
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.account_restrictions set lifted_at = now(), lifted_by = auth.uid() where id = p_restriction and lifted_at is null returning * into r;
  if r.id is null then raise exception 'Nothing to lift' using errcode = 'P0002'; end if;
  insert into public.moderation_decisions (case_id, entity_type, entity_id, subject_user, actor, action, reason_code, note)
    values (r.case_id, 'profile', r.user_id, r.user_id, auth.uid(), 'lift', r.reason_code, left(coalesce(p_note, ''), 1000));
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (r.user_id, 'account_status', null, 'profile', r.user_id, 'lift:' || r.id) on conflict (user_id, dedupe_key) do nothing;
end $$;

create or replace function public.safety_settings_set(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.safety_settings set
    screen_new = coalesce((p->>'screen_new')::boolean, screen_new),
    legal_contact = coalesce(left(p->>'legal_contact', 200), legal_contact),
    report_limit = coalesce((p->>'report_limit')::integer, report_limit),
    max_attempts = coalesce((p->>'max_attempts')::integer, max_attempts),
    media_block = coalesce((p->>'media_block')::real, media_block),
    media_review = coalesce((p->>'media_review')::real, media_review),
    updated_by = auth.uid(), updated_at = now();
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'safety.settings', 'safety', null, p);
end $$;

-- ---------------------------------------------------------------- members: status and appeals
create or replace function public.my_safety() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'restriction', public.restriction_now(auth.uid()),
    'restrictions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'reason', r.reason_code, 'note', r.note, 'ends_at', r.ends_at,
        'lifted', r.lifted_at is not null, 'at', r.created_at) order by r.created_at desc)
        from (select * from public.account_restrictions where user_id = auth.uid() order by created_at desc limit 20) r), '[]'),
    'items', coalesce((select jsonb_agg(x order by (x->>'at') desc) from (
        select jsonb_build_object('decision', d.id, 'entity_type', d.entity_type, 'entity_id', d.entity_id, 'action', d.action, 'reason', d.reason_code,
          'note', d.note, 'auto', d.actor is null, 'at', d.created_at,
          'excerpt', left(coalesce(case d.entity_type when 'post' then (select body from public.posts where id = d.entity_id)
                                                      when 'comment' then (select body from public.comments where id = d.entity_id) end, ''), 140),
          'state', case d.entity_type when 'post' then (select moderation_state from public.posts where id = d.entity_id)
                                       when 'comment' then (select moderation_state from public.comments where id = d.entity_id) end,
          'appeal', (select jsonb_build_object('status', a.status, 'response', a.response, 'at', a.created_at) from public.moderation_appeals a where a.decision_id = d.id),
          'can_appeal', d.action in ('remove', 'limit', 'warn', 'limit_posting', 'suspend') and d.created_at > now() - interval '30 days'
                        and not exists (select 1 from public.moderation_appeals a where a.decision_id = d.id)
                        and not exists (select 1 from public.moderation_decisions l where l.entity_type = d.entity_type and l.entity_id = d.entity_id and l.created_at > d.created_at)) as x
          from public.moderation_decisions d
         where d.subject_user = auth.uid() and d.action in ('remove', 'limit', 'restore', 'warn', 'limit_posting', 'suspend', 'lift')
         order by d.created_at desc limit 30) q), '[]'),
    'pending', (select count(*) from public.posts where author = auth.uid() and moderation_state = 'pending'));
$$;

create or replace function public.mod_appeal(p_decision uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d public.moderation_decisions; aid uuid; cid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into d from public.moderation_decisions where id = p_decision;
  if not found or d.subject_user is distinct from auth.uid() then raise exception 'Decision not found' using errcode = 'P0002'; end if;
  if d.action not in ('remove', 'limit', 'warn', 'limit_posting', 'suspend') then raise exception 'This can''t be appealed' using errcode = '22023'; end if;
  if d.created_at < now() - interval '30 days' then raise exception 'Appeals are open for 30 days after a decision' using errcode = '22023'; end if;
  if coalesce(char_length(btrim(p_body)), 0) < 10 then raise exception 'Tell us a little more (at least 10 characters)' using errcode = '22023'; end if;
  insert into public.moderation_appeals (decision_id, user_id, body) values (d.id, auth.uid(), left(btrim(p_body), 1000)) returning id into aid;
  cid := public.mod_case(d.entity_type, d.entity_id, 'appeal');
  return aid;
exception when unique_violation then raise exception 'You already appealed this decision' using errcode = '23505';
end $$;

-- A different staff member reviews an appeal. Overturning restores the item or lifts the account action.
create or replace function public.mod_appeal_decide(p_appeal uuid, p_overturn boolean, p_response text) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.moderation_appeals; d public.moderation_decisions; cid uuid; r uuid;
begin
  if not public.is_staff() then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_response), '') = '' then raise exception 'Write a reply the member will see' using errcode = '22023'; end if;
  select * into a from public.moderation_appeals where id = p_appeal for update;
  if not found or a.status <> 'open' then raise exception 'Appeal not open' using errcode = 'P0002'; end if;
  select * into d from public.moderation_decisions where id = a.decision_id;
  if d.actor = auth.uid() and not public.is_admin() then raise exception 'Someone other than the person who decided must review this' using errcode = '42501'; end if;
  update public.moderation_appeals set status = case when p_overturn then 'overturned' else 'upheld' end, response = left(btrim(p_response), 1000),
    reviewer = auth.uid(), reviewed_at = now() where id = a.id;
  cid := public.mod_case(d.entity_type, d.entity_id, 'appeal');
  if p_overturn then
    if d.action in ('remove', 'limit') then
      perform public.mod_apply(d.entity_type, d.entity_id, 'restore', 'appeal_upheld', p_response, cid, auth.uid());
    else
      for r in select id from public.account_restrictions where case_id = d.case_id and user_id = d.subject_user and lifted_at is null loop
        perform public.mod_lift(r, 'Appeal: ' || p_response);
      end loop;
    end if;
  end if;
  update public.moderation_cases set status = 'closed', closed_at = now(), updated_at = now() where id = cid;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
    values (a.user_id, 'appeal_update', null, d.entity_type, d.entity_id, 'appeal:' || a.id) on conflict (user_id, dedupe_key) do nothing;
end $$;

-- ---------------------------------------------------------------- 7. the scanner Worker
-- Claim up to p_limit waiting items (or one named item) for p_lease seconds. Returns what to check; nothing if the
-- day's AI budget can't cover it (the items simply stay pending).
create or replace function public.mod_claim(p_key text, p_item uuid default null, p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.ai_settings; b public.ai_budget_days; today date := (now() at time zone 'utc')::date; cfg public.safety_settings; out jsonb;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into s from public.ai_settings;
  select * into cfg from public.safety_settings;
  insert into public.ai_budget_days (day) values (today) on conflict (day) do nothing;
  select * into b from public.ai_budget_days where day = today;
  if not s.enabled or b.used + b.held + 40 * greatest(p_limit, 1) > s.daily_cap + s.reserve then
    update public.ai_budget_days set refused = refused + 1 where day = today;
    return jsonb_build_object('items', '[]'::jsonb, 'reason', 'budget');
  end if;
  with picked as (
    select q.entity_type, q.entity_id from public.moderation_queue q
     where (p_item is null or q.entity_id = p_item) and (q.leased_until is null or q.leased_until < now()) and q.attempts < cfg.max_attempts
     order by q.created_at limit least(greatest(p_limit, 1), 25) for update skip locked),
  leased as (
    update public.moderation_queue q set leased_until = now() + interval '2 minutes', attempts = q.attempts + 1
      from picked where q.entity_type = picked.entity_type and q.entity_id = picked.entity_id returning q.entity_type, q.entity_id, q.attempts)
  select coalesce(jsonb_agg(jsonb_build_object('type', l.entity_type, 'id', l.entity_id, 'attempt', l.attempts,
      'text', case l.entity_type when 'post' then (select left(p.body, 4000) from public.posts p where p.id = l.entity_id)
                                 else (select left(c.body, 2000) from public.comments c where c.id = l.entity_id) end,
      'media', case l.entity_type
        when 'post' then coalesce((select jsonb_agg(jsonb_build_object('path', m.path, 'type', m.type)) from public.post_media m where m.post_id = l.entity_id),
                          (select case when p.media_path is not null then jsonb_build_array(jsonb_build_object('path', p.media_path, 'type', p.media_type)) end from public.posts p where p.id = l.entity_id), '[]')
        else (select coalesce(jsonb_agg(v.x), '[]') from public.comments c,
                lateral (values (case when c.audio_path is not null then jsonb_build_object('path', c.audio_path, 'type', 'audio') end),
                                (case when c.video_path is not null then jsonb_build_object('path', c.video_path, 'type', 'video') end)) v(x)
               where c.id = l.entity_id and v.x is not null) end)), '[]')
    into out from leased l;
  return jsonb_build_object('items', out, 'text_block', to_jsonb(cfg.text_block), 'text_review', to_jsonb(cfg.text_review),
    'media_block', cfg.media_block, 'media_review', cfg.media_review);
end $$;

-- Results for claimed items: [{type, id, signals:[{source, model, verdict, categories, scores, neurons}], error}]
-- block → removed (+ case; child sexual exploitation is critical, held for the legal contact, and the account suspended
-- pending review); review → stays pending with a case for a person; all safe → published. An error leaves it pending.
create or replace function public.mod_verdict(p_key text, p_items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare it jsonb; sg jsonb; typ text; iid uuid; worst text; cats text[]; n integer := 0; cid uuid; cost integer; valid integer; vtext integer; vmedia integer; need_text boolean; need_media integer;
  today date := (now() at time zone 'utc')::date; cfg public.safety_settings; who uuid; st text;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.safety_settings;
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]')) loop
    typ := it->>'type'; iid := (it->>'id')::uuid;
    if typ not in ('post', 'comment') or not exists (select 1 from public.moderation_queue where entity_type = typ and entity_id = iid) then continue; end if;
    st := case typ when 'post' then (select moderation_state from public.posts where id = iid) else (select moderation_state from public.comments where id = iid) end;
    if st is null then delete from public.moderation_queue where entity_type = typ and entity_id = iid; continue; end if;
    worst := 'safe'; cats := '{}'; cost := 0; valid := 0; vtext := 0; vmedia := 0;
    -- What must have been checked: the text (if any) and every photo, video or voice clip.
    if typ = 'post' then
      select coalesce(btrim(p.body), '') <> '', greatest((select count(*) from public.post_media m where m.post_id = p.id)::integer, case when p.media_path is not null then 1 else 0 end)
        into need_text, need_media from public.posts p where p.id = iid;
    else
      select coalesce(btrim(c.body), '') <> '', (case when c.audio_path is not null then 1 else 0 end) + (case when c.video_path is not null then 1 else 0 end)
        into need_text, need_media from public.comments c where c.id = iid;
    end if;
    for sg in select * from jsonb_array_elements(coalesce(it->'signals', '[]')) loop
      if coalesce(sg->>'verdict', '') not in ('safe', 'review', 'block', 'error') or coalesce(sg->>'source', '') not in ('text', 'image', 'video', 'audio') then continue; end if;
      valid := valid + 1;
      if sg->>'verdict' <> 'error' then
        if sg->>'source' = 'text' then vtext := vtext + 1; else vmedia := vmedia + 1; end if;
      end if;
      insert into public.moderation_signals (entity_type, entity_id, source, model, verdict, categories, scores, neurons)
        values (typ, iid, sg->>'source', left(coalesce(sg->>'model', '?'), 80), sg->>'verdict',
                coalesce((select array_agg(left(x, 40)) from jsonb_array_elements_text(coalesce(sg->'categories', '[]')) x), '{}'),
                coalesce(sg->'scores', '{}'), greatest(0, coalesce((sg->>'neurons')::integer, 0)));
      cost := cost + greatest(0, coalesce((sg->>'neurons')::integer, 0));
      cats := cats || coalesce((select array_agg(left(x, 40)) from jsonb_array_elements_text(coalesce(sg->'categories', '[]')) x), '{}');
      worst := case when worst = 'block' or sg->>'verdict' = 'block' then 'block'
                    when worst = 'error' or sg->>'verdict' = 'error' then 'error'
                    when worst = 'review' or sg->>'verdict' = 'review' then 'review' else 'safe' end;
    end loop;
    -- No usable result, or the Worker reported an error: never a pass.
    if valid = 0 or it ? 'error' or (need_text and vtext = 0) or vmedia < coalesce(need_media, 0) then worst := case when worst = 'block' then 'block' else 'error' end; end if;
    update public.ai_budget_days set used = used + cost, requests = requests + 1 where day = today;
    n := n + 1;
    if st <> 'pending' then delete from public.moderation_queue where entity_type = typ and entity_id = iid; continue; end if;
    if worst = 'safe' then
      perform public.mod_apply(typ, iid, 'publish', 'check_passed', '', null, null);
    elsif worst = 'block' then
      cid := public.mod_case(typ, iid, 'scan_flag', case when 'child_sexual' = any(cats) or 'S4' = any(cats) then 'critical' else 'high' end);
      perform public.mod_apply(typ, iid, 'remove', case when 'child_sexual' = any(cats) or 'S4' = any(cats) then 'child_safety' else 'automatic_check' end,
        'Removed by the automatic check: ' || array_to_string(cats, ', '), cid, null);
      if 'child_sexual' = any(cats) or 'S4' = any(cats) then
        update public.moderation_cases set legal_hold = true where id = cid;
        who := public.mod_subject(typ, iid);
        if who is not null and public.restriction_now(who) is distinct from 'suspend' then
          insert into public.account_restrictions (user_id, kind, reason_code, note, case_id) values (who, 'suspend', 'child_safety', 'Suspended while a person reviews this', cid);
        end if;
      end if;
    elsif worst = 'review' then
      cid := public.mod_case(typ, iid, 'scan_flag', 'normal');
      update public.moderation_queue set leased_until = 'infinity' where entity_type = typ and entity_id = iid;   -- waits for a person
    else
      update public.moderation_queue set leased_until = now() + interval '1 minute' * power(2, least(attempts, 6)), last_error = left(coalesce(it->>'error', 'error'), 300)
       where entity_type = typ and entity_id = iid;
      if (select attempts from public.moderation_queue where entity_type = typ and entity_id = iid) >= cfg.max_attempts then
        perform public.mod_case(typ, iid, 'scan_failed', 'normal');
      end if;
    end if;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- privileges
revoke execute on function public.safety_screen_on(), public.restriction_now(uuid), public.trg_mod_insert(), public.trg_mod_enqueue(),
  public.trg_mod_update(), public.trg_report_case(), public.trg_mod_decisions_append_only() from public, anon, authenticated;
revoke execute on function public.mod_queue(text, integer), public.mod_decide(uuid, text, text, text, text, integer, boolean), public.mod_open(text, uuid, text),
  public.mod_lift(uuid, text), public.safety_settings_set(jsonb), public.my_safety(), public.mod_appeal(uuid, text),
  public.mod_appeal_decide(uuid, boolean, text), public.mod_claim(text, uuid, integer), public.mod_verdict(text, jsonb) from public, anon;
grant execute on function public.mod_queue(text, integer), public.mod_decide(uuid, text, text, text, text, integer, boolean), public.mod_open(text, uuid, text),
  public.mod_lift(uuid, text), public.safety_settings_set(jsonb), public.my_safety(), public.mod_appeal(uuid, text),
  public.mod_appeal_decide(uuid, boolean, text) to authenticated;
-- The scanner runs without a member session (a scheduled sweep) or with the author's: the Worker's key is what counts.
grant execute on function public.mod_claim(text, uuid, integer), public.mod_verdict(text, jsonb) to anon, authenticated;
