-- Trust & Safety phase 2: the scanner checks every file a post shows, and reads nothing else.

-- Every file a post shows: its media, the gallery, the smaller display copies and the posters the member uploaded
-- (a Stream video's poster is Stream's own frame of that video, so it is not a separate file). Songs are not included.
create or replace function public.mod_post_media(p uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('path', x.path, 'type', x.type) order by x.path), '[]') from (
    select distinct on (y.path) y.path, y.type from (
      select po.media_path as path, po.media_type as type from public.posts po where po.id = p and po.media_path is not null
      union all select m.path, m.type from public.post_media m where m.post_id = p
      union all select m.display_path, m.type from public.post_media m where m.post_id = p and m.display_path is not null
      union all select m.poster_path, 'image' from public.post_media m where m.post_id = p and m.poster_path is not null and m.poster_path <> m.path || '.jpg'
    ) y order by y.path, y.type) x
$$;
revoke execute on function public.mod_post_media(uuid) from public, anon, authenticated;

-- A file added to (or swapped into) a post that is already out goes back to its check first; a removed post takes none.
create or replace function public.trg_mod_media() returns trigger
language plpgsql security definer set search_path = '' as $$
declare st text;
begin
  select moderation_state into st from public.posts where id = new.post_id;
  if st = 'removed' and coalesce(current_setting('vybe.moderating', true), '') <> 'on' then
    raise exception 'This was removed. You can appeal from Settings › Account status.' using errcode = '42501';
  end if;
  if st in ('published', 'limited') and public.safety_screen_on() then
    perform public.mod_allow();
    update public.posts set moderation_state = 'pending', moderated_at = now() where id = new.post_id;
    perform set_config('vybe.moderating', '', true);
  end if;
  return new;
end $$;
revoke execute on function public.trg_mod_media() from public, anon, authenticated;
drop trigger if exists mod_media on public.post_media;
create trigger mod_media after insert or update of path, display_path, poster_path on public.post_media
  for each row execute function public.trg_mod_media();

-- What to check: the same list for claiming and for counting (a verdict that misses a file is never a pass).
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
      select coalesce(btrim(p.body), '') <> '', jsonb_array_length(public.mod_post_media(p.id))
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

-- The scanner may read the media of the items it is checking, and nothing else.
-- media-scan (an edge function with the service key) asks this before signing any URL for the Worker. The worker key
-- alone is not enough: the path must belong to a post or comment that is in the moderation queue AND currently leased
-- (claimed by mod_claim in the last two minutes). A leaked key therefore exposes only what is being checked right now.
create or replace function public.mod_scan_paths(p_key text, p_paths text[]) returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((
    select array_agg(distinct x.p) from unnest(coalesce(p_paths, '{}')) as x(p)
     where exists (
       select 1 from public.moderation_queue q
        where q.leased_until > now() and q.leased_until < now() + interval '10 minutes'   -- leased, not parked for a person
          and ((q.entity_type = 'post' and exists (select 1 from jsonb_array_elements(public.mod_post_media(q.entity_id)) e where e->>'path' = x.p))
            or (q.entity_type = 'comment' and exists (select 1 from public.comments c where c.id = q.entity_id and x.p in (c.audio_path, c.video_path)))))
  ), '{}');
end $$;
revoke execute on function public.mod_scan_paths(text, text[]) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.mod_scan_paths(text, text[]) to service_role;
  end if;
end $$;
