-- Migration 107 (update 115): the rest of the conversation work.
--  * @mentions: a published comment that names @username notifies that person (type comment_mention) through the existing
--    notify(), which honours their settings, only if they can see the post and neither has blocked the other. At most
--    10 people per comment. Nothing is sent for a comment still being checked: it goes out when the check publishes it.
--  * Fix: with the safety check on (as it is), comments start as pending, so the reply notification from update 111 never
--    went out (mod_on_publish only told the post's author). Replies and mentions now go out from both places.
--  * Answers: the post's author can mark up to 3 comments as an answer (comment_set_flag 'answer'). Members can't set it.
--  * Pictures and GIFs in comments (comments.image_path): the file must be in the writer's own folder, and it is checked
--    by the same automatic safety check as a post's photos before anyone else sees the comment (a GIF, which the check
--    cannot read, waits for a person, as on posts). Readable through media_visible_many like a comment's voice note.
--  * Realtime for comments: the open conversation hears about new comments. Row-level security decides what each
--    member is sent, exactly as for a query.
-- Functions that exist are changed in place (only the named lines), so nothing else in them is replaced.

alter table public.comments add column if not exists image_path text;
alter table public.comments add column if not exists answered_at timestamptz;
grant insert (image_path) on public.comments to authenticated;
-- A comment may be only a picture (as it may be only a voice or video note); the picture must be in the writer's folder.
alter table public.comments drop constraint if exists comments_body_or_audio;
alter table public.comments add constraint comments_body_or_audio
  check (char_length(body) <= 2000 and (char_length(body) >= 1 or audio_path is not null or video_path is not null or image_path is not null));
alter table public.comments drop constraint if exists comments_image_valid;
alter table public.comments add constraint comments_image_valid check (image_path is null or image_path like author::text || '/%');

-- Change one passage of an existing function, and fail loudly if the passage is not there.
create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;                       -- already done
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;

-- Writers can't mark their own comment as an answer; a picture must be their own upload.
select pg_temp.patch('public.trg_comments_allowed()',
  'new.highlighted_at := null; new.hidden_at := null;',
  'new.highlighted_at := null; new.hidden_at := null; new.answered_at := null;
  if new.image_path is not null and split_part(new.image_path, ''/'', 1) <> new.author::text then
    raise exception ''That picture isn''''t yours to post'' using errcode = ''42501'';
  end if;');
select pg_temp.patch('public.trg_comments_keep_flags()',
  'new.highlighted_at := old.highlighted_at; new.hidden_at := old.hidden_at;',
  'new.highlighted_at := old.highlighted_at; new.hidden_at := old.hidden_at; new.answered_at := old.answered_at;');

-- The picture can't be swapped after the check.
create or replace function public.trg_comments_keep_image() returns trigger language plpgsql set search_path = '' as $$
begin new.image_path := old.image_path; return new; end $$;
drop trigger if exists comments_keep_image on public.comments;
create trigger comments_keep_image before update on public.comments for each row execute function public.trg_comments_keep_image();

-- Answers.
create or replace function public.comment_set_flag(p_comment uuid, p_flag text, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.comments;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_flag not in ('highlight', 'hide', 'answer') then raise exception 'Unknown action'; end if;
  select * into c from public.comments where id = p_comment;
  if not found or not exists (select 1 from public.posts p where p.id = c.post_id and p.author = auth.uid()) then
    raise exception 'Only the post''s author can do this' using errcode = '42501';
  end if;
  if p_flag = 'highlight' and p_on and c.highlighted_at is null
     and (select count(*) from public.comments x where x.post_id = c.post_id and x.highlighted_at is not null) >= 3 then
    raise exception 'You can highlight up to 3 comments';
  end if;
  if p_flag = 'answer' and p_on and c.answered_at is null
     and (select count(*) from public.comments x where x.post_id = c.post_id and x.answered_at is not null) >= 3 then
    raise exception 'You can mark up to 3 answers';
  end if;
  if p_flag in ('highlight', 'answer') and p_on and c.moderation_state not in ('published', 'limited') then
    raise exception 'Only published comments can be marked';
  end if;
  perform set_config('vybe.comment_flags', 'on', true);
  if p_flag = 'highlight' then
    update public.comments set highlighted_at = case when p_on then coalesce(highlighted_at, now()) end, hidden_at = case when p_on then null else hidden_at end where id = p_comment;
  elsif p_flag = 'answer' then
    update public.comments set answered_at = case when p_on then coalesce(answered_at, now()) end, hidden_at = case when p_on then null else hidden_at end where id = p_comment;
  else
    update public.comments set hidden_at = case when p_on then coalesce(hidden_at, now()) end, highlighted_at = case when p_on then null else highlighted_at end,
      answered_at = case when p_on then null else answered_at end where id = p_comment;
  end if;
  perform set_config('vybe.comment_flags', '', true);
end $$;

-- Who a published comment tells, besides the post's author: the person replied to, and the people it mentions.
create or replace function public.comment_notify_people(p_comment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.comments; owner uuid; parent_author uuid; m record;
begin
  select * into c from public.comments where id = p_comment;
  if not found or c.moderation_state <> 'published' then return; end if;
  select author into owner from public.posts where id = c.post_id;
  if c.parent_id is not null then
    select author into parent_author from public.comments where id = c.parent_id;
    if parent_author is not null and parent_author is distinct from owner and not public.is_blocked(parent_author, c.author) then
      perform public.notify(parent_author, 'comment_reply', c.author, 'post', c.post_id, 'r:' || c.id);
    end if;
  end if;
  for m in
    select pr.id from public.profiles pr
     where lower(pr.username) in (select distinct lower(x[1]) from regexp_matches(coalesce(c.body, ''), '(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{2,30})', 'g') x limit 10)
       and pr.id <> c.author and pr.id is distinct from owner and pr.id is distinct from parent_author
       and public.conversation_can_see(c.post_id, pr.id) and not public.is_blocked(pr.id, c.author)
     limit 10
  loop
    perform public.notify(m.id, 'comment_mention', c.author, 'post', c.post_id, 'm:' || c.id || ':' || m.id);
  end loop;
end $$;
revoke all on function public.comment_notify_people(uuid) from public, anon, authenticated;

create or replace function public.trg_comment_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.moderation_state <> 'published' then return new; end if;
  perform public.notify((select author from public.posts where id = new.post_id), 'comment', new.author, 'post', new.post_id, 'c:' || new.id);
  perform public.comment_notify_people(new.id);
  return new;
end $$;

select pg_temp.patch('public.mod_on_publish(text,uuid)',
  'perform public.notify((select author from public.posts where id = c.post_id), ''comment'', c.author, ''post'', c.post_id, ''c:'' || c.id);',
  'perform public.notify((select author from public.posts where id = c.post_id), ''comment'', c.author, ''post'', c.post_id, ''c:'' || c.id);
    perform public.comment_notify_people(c.id);');

-- The safety check covers a comment's picture like a post's photo.
select pg_temp.patch('public.mod_claim(text,uuid,integer)',
  '(case when c.video_path is not null then jsonb_build_object(''path'', c.video_path, ''type'', ''video'') end))',
  '(case when c.video_path is not null then jsonb_build_object(''path'', c.video_path, ''type'', ''video'') end),
                                (case when c.image_path is not null then jsonb_build_object(''path'', c.image_path, ''type'', ''image'') end))');
select pg_temp.patch('public.mod_verdict(text,jsonb)',
  '(case when c.video_path is not null then 1 else 0 end)',
  '(case when c.video_path is not null then 1 else 0 end) + (case when c.image_path is not null then 1 else 0 end)');
select pg_temp.patch('public.mod_scan_paths(text,text[])',
  'x.p in (c.audio_path, c.video_path)',
  'x.p in (c.audio_path, c.video_path, c.image_path)');
select pg_temp.patch('public.media_visible_many(text[])',
  '(c.audio_path = x or c.video_path = x)',
  '(c.audio_path = x or c.video_path = x or c.image_path = x)');

-- Realtime: the open conversation hears about changes (each member only receives rows their policies let them read).
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'comments') then
    alter publication supabase_realtime add table public.comments;
  end if;
end $$;
