-- Home feed innovations, phases 6-7 (master prompt Part H), built on the one canonical posts table:
--   * Reaction Spectrum   more ways to react (the same reactions table; one reaction per person per post, as before)
--   * Polls in posts      poll, VYBE Choose (the audience picks what happens next), prediction and quiz. The question and
--                         options are part of the post row, saved in the same insert and checked with its text, and can
--                         never be edited afterwards (no changing the options once people voted)
--   * Ripple              a post inspired by another (visible chain; the original's author can turn ripples off)
--   * Follow-through      updates attached to your own original post; people who follow it are told when one is out
--   * Time Capsule        a post that opens on a date: only its author sees it until then
--   * Safety-aware        every one of these is checked like any post (each ripple and update on its own: an approved
--                         original never approves what is built on it), notifications wait for publishing, and nothing
--                         waiting, removed or unopened appears to anyone else
-- Additive: existing posts and reactions are unchanged.

-- ---------------------------------------------------------------- reactions
alter table public.reactions drop constraint if exists reactions_kind_check;
alter table public.reactions add constraint reactions_kind_check check (kind in
  ('like', 'love', 'laugh', 'wow', 'inspired', 'relatable', 'respect', 'curious', 'support', 'mind_blown', 'made_my_day'));

-- ---------------------------------------------------------------- new post columns
alter table public.posts add column if not exists poll jsonb;
alter table public.posts add column if not exists ripple_of uuid references public.posts(id) on delete set null;
alter table public.posts add column if not exists allow_ripples boolean not null default true;
alter table public.posts add column if not exists follow_up_of uuid references public.posts(id) on delete cascade;
alter table public.posts add column if not exists release_at timestamptz;
create index if not exists posts_ripple_of_idx on public.posts (ripple_of) where ripple_of is not null;
create index if not exists posts_follow_up_idx on public.posts (follow_up_of, created_at) where follow_up_of is not null;
create unique index if not exists posts_one_ripple_each on public.posts (author, ripple_of) where ripple_of is not null;
grant update (allow_ripples) on public.posts to authenticated;

-- Shape of a poll: {kind, question, options[2..6], closes_at}. Checked on insert; never changed afterwards.
create or replace function public.poll_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and p->>'kind' in ('poll', 'choose', 'prediction', 'quiz')
    and char_length(btrim(coalesce(p->>'question', ''))) between 3 and 200
    and jsonb_typeof(p->'options') = 'array' and jsonb_array_length(p->'options') between 2 and 6
    and not exists (select 1 from jsonb_array_elements(p->'options') o where jsonb_typeof(o) <> 'string' or char_length(btrim(o #>> '{}')) not between 1 and 80)
    and (p->>'closes_at') is not null
    and (select count(*) from jsonb_object_keys(p)) = 4)
$$;
-- A post that is only a poll still has something to say.
alter table public.posts drop constraint if exists posts_has_meaningful_content;
alter table public.posts add constraint posts_has_meaningful_content check (public.meaningful_text(body) or media_path is not null or poll is not null);
alter table public.posts drop constraint if exists posts_poll_ok;
alter table public.posts add constraint posts_poll_ok check (public.poll_ok(poll)) not valid;

-- Rules for the links, checked as the person posting.
create or replace function public.trg_post_links() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.posts;
begin
  if tg_op = 'UPDATE' then
    if new.poll is distinct from old.poll or new.ripple_of is distinct from old.ripple_of or new.follow_up_of is distinct from old.follow_up_of
       or new.release_at is distinct from old.release_at then
      -- ripple_of may be cleared by "on delete set null" when the original goes; nothing else changes after posting
      if not (new.ripple_of is null and old.ripple_of is not null and new.poll is not distinct from old.poll
              and new.follow_up_of is not distinct from old.follow_up_of and new.release_at is not distinct from old.release_at) then
        raise exception 'A poll, ripple, update or opening date can''t be changed after posting' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;
  if new.ripple_of is not null and new.follow_up_of is not null then raise exception 'A post is either a ripple or an update, not both' using errcode = '22023'; end if;
  if new.poll is not null then
    if (new.poll->>'closes_at')::timestamptz not between now() + interval '5 minutes' and now() + interval '30 days' then
      raise exception 'A poll runs for between 5 minutes and 30 days' using errcode = '22023';
    end if;
  end if;
  if new.release_at is not null then
    if new.release_at not between now() + interval '1 hour' and now() + interval '5 years' then
      raise exception 'A time capsule opens between an hour and five years from now' using errcode = '22023';
    end if;
    if new.poll is not null then raise exception 'A time capsule can''t hold a poll' using errcode = '22023'; end if;
  end if;
  if new.ripple_of is not null then
    select * into o from public.posts where id = new.ripple_of;
    if not found or not public.can_view_post(o) or o.moderation_state <> 'published' or o.release_at > now() then
      raise exception 'That post isn''t available to ripple' using errcode = '42501';
    end if;
    if o.author = new.author then raise exception 'Post an update to your own post instead' using errcode = '22023'; end if;
    if not o.allow_ripples then raise exception 'Its author has turned ripples off' using errcode = '42501'; end if;
  end if;
  if new.follow_up_of is not null then
    select * into o from public.posts where id = new.follow_up_of;
    if not found or o.author <> new.author then raise exception 'You can only post updates to your own posts' using errcode = '42501'; end if;
    if o.moderation_state = 'removed' then raise exception 'That post was removed' using errcode = '42501'; end if;
    if o.follow_up_of is not null then new.follow_up_of := o.follow_up_of; end if;       -- always attach to the original
    if (select count(*) from public.posts where follow_up_of = new.follow_up_of) >= 30 then
      raise exception 'A post can have 30 updates at most' using errcode = '22023';
    end if;
    select visibility, community_id, space_id into new.visibility, new.community_id, new.space_id   -- updates reach who the original reached
      from public.posts where id = new.follow_up_of;
  end if;
  return new;
end $$;
revoke execute on function public.trg_post_links() from public, anon, authenticated;
drop trigger if exists post_links on public.posts;
create trigger post_links before insert or update on public.posts for each row execute function public.trg_post_links();

-- ---------------------------------------------------------------- visibility: a time capsule is its author's until it opens
create or replace function public.can_view_post(p public.posts) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.author = auth.uid() or public.is_staff() or (
    p.moderation_state in ('published', 'limited') and
    (p.release_at is null or p.release_at <= now()) and
    not public.is_blocked(auth.uid(), p.author) and (
      case when p.space_id is not null then public.space_role(p.space_id) is not null
      else p.visibility = 'public'
        or (p.visibility = 'friends' and public.are_friends(auth.uid(), p.author))
        or (p.visibility = 'community' and public.is_community_member(p.community_id)) end));
$$;

-- ---------------------------------------------------------------- polls: answers, votes
create table if not exists public.post_poll_answers (                 -- a quiz's answer, a prediction's outcome: never selectable
  post_id uuid primary key references public.posts(id) on delete cascade,
  answer_idx integer not null check (answer_idx between 0 and 5),
  set_at timestamptz not null default now()
);
alter table public.post_poll_answers enable row level security;
revoke all on public.post_poll_answers from anon, authenticated;

create table if not exists public.post_poll_votes (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  option_idx integer not null check (option_idx between 0 and 5),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.post_poll_votes enable row level security;
revoke all on public.post_poll_votes from anon, authenticated;     -- votes are counted, never listed

-- A quiz needs its answer before anyone can play; a prediction gets its outcome after it closes.
create or replace function public.post_poll_answer(p_post uuid, p_answer integer) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  select * into p from public.posts where id = p_post;
  if not found or p.author <> auth.uid() or p.poll is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_answer < 0 or p_answer >= jsonb_array_length(p.poll->'options') then raise exception 'Pick one of the options' using errcode = '22023'; end if;
  if p.poll->>'kind' = 'quiz' then
    if exists (select 1 from public.post_poll_votes where post_id = p_post) then raise exception 'People have already played' using errcode = '42501'; end if;
  elsif p.poll->>'kind' = 'prediction' then
    if (p.poll->>'closes_at')::timestamptz > now() then raise exception 'Set the outcome once the prediction closes' using errcode = '22023'; end if;
  else
    raise exception 'Only quizzes and predictions have an answer' using errcode = '22023';
  end if;
  insert into public.post_poll_answers (post_id, answer_idx) values (p_post, p_answer)
    on conflict (post_id) do update set answer_idx = excluded.answer_idx, set_at = now()
    where (select p2.poll->>'kind' from public.posts p2 where p2.id = p_post) = 'quiz';
  if p.poll->>'kind' = 'prediction' then                                   -- tell everyone who predicted
    perform public.notify(v.user_id, 'post_update', p.author, 'post', p_post, 'pred:' || p_post || ':' || v.user_id)
      from public.post_poll_votes v where v.post_id = p_post;
  end if;
end $$;

-- One vote per account, no changing it, not on your own poll, not while restricted, only while open and visible.
-- Voting in a VYBE Choose follows the post, so you hear when the next episode is out.
create or replace function public.post_poll_vote(p_post uuid, p_option integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.posts;
begin
  select * into p from public.posts where id = p_post;
  if not found or p.poll is null or not public.can_view_post(p) or p.moderation_state <> 'published' then raise exception 'Not found' using errcode = 'P0002'; end if;
  if p.author = auth.uid() then raise exception 'You can''t vote on your own post' using errcode = '42501'; end if;
  if public.restriction_now(auth.uid()) is not null then raise exception 'Your account can''t vote right now' using errcode = '42501'; end if;
  if (p.poll->>'closes_at')::timestamptz <= now() then raise exception 'Voting has closed' using errcode = '22023'; end if;
  if p_option < 0 or p_option >= jsonb_array_length(p.poll->'options') then raise exception 'Pick one of the options' using errcode = '22023'; end if;
  if p.poll->>'kind' = 'quiz' and not exists (select 1 from public.post_poll_answers where post_id = p_post) then raise exception 'This quiz isn''t ready yet' using errcode = '22023'; end if;
  insert into public.post_poll_votes (post_id, user_id, option_idx) values (p_post, auth.uid(), p_option);
  if p.poll->>'kind' = 'choose' then
    insert into public.post_follows (post_id, user_id) values (p_post, auth.uid()) on conflict do nothing;
  end if;
  return public.post_extras(array[p_post])->(p_post::text);
exception when unique_violation then raise exception 'You''ve already voted' using errcode = '23505';
end $$;

-- ---------------------------------------------------------------- following a post's story
create table if not exists public.post_follows (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
create index if not exists post_follows_user_idx on public.post_follows (user_id);
alter table public.post_follows enable row level security;
revoke all on public.post_follows from anon, authenticated;
grant select, insert, delete on public.post_follows to authenticated;
drop policy if exists post_follows_own on public.post_follows;
create policy post_follows_own on public.post_follows for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.posts p where p.id = post_id and p.follow_up_of is null and public.can_view_post(p)));

-- ---------------------------------------------------------------- notifications, only once published
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message', 'moderation', 'account_status', 'appeal_update', 'post_ripple', 'post_update'));

create or replace function public.trg_post_links_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.posts;
begin
  if new.moderation_state <> 'published' or (tg_op = 'UPDATE' and old.moderation_state = 'published') then return new; end if;
  if new.release_at is not null and new.release_at > now() then return new; end if;     -- a capsule says nothing before it opens
  if new.ripple_of is not null then
    select * into o from public.posts where id = new.ripple_of;
    if found and o.author <> new.author and not public.is_blocked(o.author, new.author) then
      perform public.notify(o.author, 'post_ripple', new.author, 'post', new.id, 'ripple:' || new.id);
    end if;
  end if;
  if new.follow_up_of is not null then
    perform public.notify(f.user_id, 'post_update', new.author, 'post', new.id, 'upd:' || new.id || ':' || f.user_id)
       from public.post_follows f
      where f.post_id = new.follow_up_of and f.user_id <> new.author and not public.is_blocked(f.user_id, new.author);
  end if;
  return new;
end $$;
revoke execute on function public.trg_post_links_notify() from public, anon, authenticated;
drop trigger if exists post_links_notify on public.posts;
create trigger post_links_notify after insert or update of moderation_state on public.posts
  for each row when (new.ripple_of is not null or new.follow_up_of is not null) execute function public.trg_post_links_notify();

-- ---------------------------------------------------------------- everything a card needs, for the posts the caller may see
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
    'release_at', case when p.release_at > now() then p.release_at end
  ))), '{}')
  from public.posts p where p.id = any (p_ids[1:60]) and public.can_view_post(p)
$$;
revoke execute on function public.post_extras(uuid[]) from public, anon;
grant execute on function public.post_extras(uuid[]), public.post_poll_vote(uuid, integer), public.post_poll_answer(uuid, integer) to authenticated;
revoke execute on function public.post_poll_vote(uuid, integer), public.post_poll_answer(uuid, integer) from public, anon;

-- Ripples of a post and the updates to it, newest first (each one visible to the caller only).
create or replace function public.post_chain(p_post uuid, p_kind text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.posts c
   where ((p_kind = 'ripples' and c.ripple_of = p_post) or (p_kind = 'updates' and c.follow_up_of = p_post))
     and public.can_view_post(c) and (c.moderation_state = 'published' or c.author = auth.uid())
   order by case when p_kind = 'updates' then extract(epoch from c.created_at) else -extract(epoch from c.created_at) end
   limit 50
$$;
revoke execute on function public.post_chain(uuid, text) from public, anon;
grant execute on function public.post_chain(uuid, text) to authenticated;

-- ---------------------------------------------------------------- the scanner reads the whole text of a post
-- The body plus a poll's question and options: everything people will read.
create or replace function public.mod_post_text(p uuid) returns text
language sql stable security definer set search_path = '' as $$
  select btrim(concat_ws(E'\n', nullif(btrim(po.body), ''),
    case when po.poll is not null then concat('Poll: ', po.poll->>'question', E'\nOptions: ',
      (select string_agg(o #>> '{}', ' | ') from jsonb_array_elements(po.poll->'options') o)) end))
  from public.posts po where po.id = p
$$;
revoke execute on function public.mod_post_text(uuid) from public, anon, authenticated;

-- Claiming and counting use that whole text (a post that is only a poll still has text to check).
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
      'text', case l.entity_type when 'post' then left(public.mod_post_text(l.entity_id), 4000)
                                 else (select left(c.body, 2000) from public.comments c where c.id = l.entity_id) end,
      'media', case l.entity_type
        when 'post' then public.mod_post_media(l.entity_id)
        else (select coalesce(jsonb_agg(v.x), '[]') from public.comments c,
                lateral (values (case when c.audio_path is not null then jsonb_build_object('path', c.audio_path, 'type', 'audio') end),
                                (case when c.video_path is not null then jsonb_build_object('path', c.video_path, 'type', 'video') end)) v(x)
               where c.id = l.entity_id and v.x is not null) end)), '[]')
    into out from leased l;
  return jsonb_build_object('items', out, 'text_block', to_jsonb(cfg.text_block), 'text_review', to_jsonb(cfg.text_review),
    'media_block', cfg.media_block, 'media_review', cfg.media_review);
end $$;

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
      select coalesce(public.mod_post_text(p.id), '') <> '', jsonb_array_length(public.mod_post_media(p.id))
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

-- ---------------------------------------------------------------- the community digest reads only what members can already see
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
          select p.body, p.created_at from public.posts p where p.community_id = c.id and p.moderation_state = 'published' and (p.release_at is null or p.release_at <= now())
             and p.created_at > now() - interval '7 days' and btrim(p.body) <> ''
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
