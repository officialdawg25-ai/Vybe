-- 104: Conversation highlights with VYBE Intelligence, and two fixes to update 111. Additive only.
--  * Fix: members could not save posts.conversation_kind (updates on posts are granted column by column). Granted now,
--    with posts.ai_summary_off: the author's switch for AI highlights on their post.
--  * Fix: editing a comment sent edited_at, which members may not write. The server now stamps edited_at itself when the
--    text changes, so the time is always the server's.
--  * conversation_highlights: a feature on the existing Intelligence budget (glm-4.7-flash, member pool). The Worker reads
--    the conversation with the member's OWN session through ai_ctx('conversation'): only a post they can see, only
--    published, unhidden comments, never from someone either side has blocked, and nothing at all when the author turned
--    highlights off. No names are given to the model; each comment is a reference the Worker maps back to its id.

alter table public.posts add column if not exists ai_summary_off boolean not null default false;
grant update (conversation_kind, ai_summary_off) on public.posts to authenticated;

create or replace function public.trg_comment_edited() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is distinct from old.body then new.edited_at := now(); else new.edited_at := old.edited_at; end if;
  return new;
end $$;
revoke execute on function public.trg_comment_edited() from public, anon, authenticated;
drop trigger if exists comments_edited on public.comments;
create trigger comments_edited before update on public.comments for each row execute function public.trg_comment_edited();

insert into public.ai_features (key, label, model, max_in_tokens, max_out_tokens, pool, enabled) values
  ('conversation_highlights', 'Conversation highlights', 'glm-4.7-flash', 2600, 450, 'member', true)
on conflict (key) do nothing;

-- ai_ctx as in update 72, with the 'conversation' branch added (the other branches are unchanged).
create or replace function public.ai_ctx(p_key text, p_task text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; pp public.posts;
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
  elsif p_task = 'conversation' then
    -- Only a post this member can see, whose author allows highlights; only what everyone can read in it.
    select * into pp from public.posts where id = p_id;
    if not found or not public.can_view_post(pp) or pp.ai_summary_off or pp.moderation_state <> 'published' then return null; end if;
    with c as (
      select k.id, k.parent_id, left(k.body, 220) as text, k.created_at,
             (select count(*) from public.comment_reactions x where x.comment_id = k.id) as rx
        from public.comments k
       where k.post_id = p_id and k.moderation_state = 'published' and k.hidden_at is null and btrim(k.body) <> ''
         and not public.is_blocked(auth.uid(), k.author)
       order by k.created_at desc limit 30
    ), n as (select c.*, row_number() over (order by c.created_at, c.id) as i from c)
    select case when count(*) < 5 then null else jsonb_build_object(
        'post', left(coalesce(pp.body, ''), 500),
        'comments', jsonb_agg(jsonb_build_object('ref', 'c' || n.i, 'reply_to', case when p.i is not null then 'c' || p.i end, 'text', n.text, 'reactions', n.rx) order by n.i),
        'ids', jsonb_agg(n.id order by n.i)) end
      into r from n left join n p on p.id = n.parent_id;
  else
    raise exception 'Unknown task' using errcode = '22023';
  end if;
  return r;
end $$;
