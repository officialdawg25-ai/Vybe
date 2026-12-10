-- Migration 79: screening can use banked credits; uploaded songs are checked; protections for members under 18.
--
-- 1. Banked credits for screening (OFF until an admin switches it on).
--    The bank records free capacity VYBE did not use; Cloudflare does not carry that capacity over. So screening past
--    the free 10,000 Neurons a day is real extra usage: Cloudflare bills it on the Workers Paid plan and refuses it on
--    the free plan (refused checks are retried, then go to a person; nothing publishes unchecked). The switch therefore
--    ships off, has a daily ceiling, and every Neuron past the free allowance is withdrawn from the bank ledger.
-- 2. Songs members upload with a post (posts.music_path) are checked: lyrics are transcribed and read like text.
-- 3. Members under 18 (by the birth date they gave):
--    * only friends can message them or follow them, and they are never suggested to people who aren't their friends;
--    * they don't see posts that are allowed but limited (sensitive);
--    * their profiles are not used for Discover recommendations.
--    A self-declared birth date is not proof of age; this is the conservative baseline until age assurance is chosen.
-- Additive: no data is deleted.

-- ---------------------------------------------------------------- 1. banked credits for screening
alter table public.safety_settings add column if not exists bank_overflow boolean not null default false;
alter table public.safety_settings add column if not exists bank_overflow_max integer not null default 20000
  check (bank_overflow_max between 0 and 1000000);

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
    bank_overflow = coalesce((p->>'bank_overflow')::boolean, bank_overflow),
    bank_overflow_max = coalesce((p->>'bank_overflow_max')::integer, bank_overflow_max),
    updated_by = auth.uid(), updated_at = now();
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'safety.settings', 'safety', null, p);
end $$;

-- What screening has drawn from the bank, for the admin page.
create or replace function public.safety_bank() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_staff() then jsonb_build_object(
    'balance', public.ai_bank_balance() - public.ai_bank_held(),
    'today', coalesce((select -sum(neurons) from public.ai_bank_ledger where feature = 'screening' and day = (now() at time zone 'utc')::date), 0),
    'last_30_days', coalesce((select -sum(neurons) from public.ai_bank_ledger where feature = 'screening' and day > (now() at time zone 'utc')::date - 30), 0),
    'free_daily', (select daily_cap + reserve from public.ai_settings)) end
$$;
revoke execute on function public.safety_bank() from public, anon;
grant execute on function public.safety_bank() to authenticated;

-- ---------------------------------------------------------------- 2. songs are part of what a post shows
create or replace function public.mod_post_media(p uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('path', x.path, 'type', x.type) order by x.path), '[]') from (
    select distinct on (y.path) y.path, y.type from (
      select po.media_path as path, po.media_type as type from public.posts po where po.id = p and po.media_path is not null
      union all select m.path, m.type from public.post_media m where m.post_id = p
      union all select m.display_path, m.type from public.post_media m where m.post_id = p and m.display_path is not null
      union all select m.poster_path, 'image' from public.post_media m where m.post_id = p and m.poster_path is not null and m.poster_path <> m.path || '.jpg'
      union all select po.music_path, 'song' from public.posts po where po.id = p and po.music_path is not null
    ) y order by y.path, y.type) x
$$;
revoke execute on function public.mod_post_media(uuid) from public, anon, authenticated;

create or replace function public.mod_claim(p_key text, p_item uuid default null, p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.ai_settings; b public.ai_budget_days; today date := (now() at time zone 'utc')::date; cfg public.safety_settings; out jsonb;
begin
  if not public.ai_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into s from public.ai_settings;
  select * into cfg from public.safety_settings;
  insert into public.ai_budget_days (day) values (today) on conflict (day) do nothing;
  select * into b from public.ai_budget_days where day = today;
  if not s.enabled then return jsonb_build_object('items', '[]'::jsonb, 'reason', 'off'); end if;
  -- Past the free 10,000 a day, screening may carry on with banked credits, but only when an admin switched that on,
  -- only up to the overflow ceiling they set, and only while the bank holds enough.
  if b.used + b.held + 40 * greatest(p_limit, 1) > s.daily_cap + s.reserve
     and not (cfg.bank_overflow
              and b.used + b.held + 40 * greatest(p_limit, 1) <= s.daily_cap + s.reserve + cfg.bank_overflow_max
              and public.ai_bank_balance() - public.ai_bank_held() >= 40 * greatest(p_limit, 1)) then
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
  today date := (now() at time zone 'utc')::date; cfg public.safety_settings; who uuid; st text; before_used integer; lim integer; over integer;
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
    -- Whatever this pushed past the free 10,000 came out of the bank: recorded there, so the bank never double-counts.
    select b.used into before_used from public.ai_budget_days b where b.day = today;
    lim := (select s.daily_cap + s.reserve from public.ai_settings s);
    over := greatest(0, coalesce(before_used, 0) + cost - lim) - greatest(0, coalesce(before_used, 0) - lim);
    if over > 0 then
      insert into public.ai_bank_ledger (kind, neurons, day, feature, note) values ('withdraw', -over, today, 'screening', 'past the free daily Neurons');
    end if;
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

-- ---------------------------------------------------------------- 3. members under 18
create or replace function public.is_minor(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select pp.birth_date > (current_date - interval '18 years')::date from public.profile_private pp where pp.user_id = p_user), false)
$$;
revoke execute on function public.is_minor(uuid) from public, anon;
grant execute on function public.is_minor(uuid) to authenticated;

-- Their messaging and follow settings stay at friends-only, whatever the client sends.
create or replace function public.trg_minor_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.is_minor(new.id) then
    new.dm_policy := 'friends';
    new.follow_policy := 'friends';
  end if;
  return new;
end $$;
revoke execute on function public.trg_minor_profile() from public, anon, authenticated;
drop trigger if exists minor_profile on public.profiles;
create trigger minor_profile before insert or update of dm_policy, follow_policy on public.profiles
  for each row execute function public.trg_minor_profile();

-- A birth date that makes someone under 18 applies the protections at once.
create or replace function public.trg_minor_birth() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.birth_date is not null and new.birth_date > (current_date - interval '18 years')::date then
    update public.profiles set dm_policy = 'friends', follow_policy = 'friends'
     where id = new.user_id and (dm_policy <> 'friends' or follow_policy <> 'friends');
  end if;
  return new;
end $$;
revoke execute on function public.trg_minor_birth() from public, anon, authenticated;
drop trigger if exists minor_birth on public.profile_private;
create trigger minor_birth after insert or update of birth_date on public.profile_private
  for each row execute function public.trg_minor_birth();

-- Members already under 18 today.
update public.profiles p set dm_policy = 'friends', follow_policy = 'friends'
  from public.profile_private pp
 where pp.user_id = p.id and pp.birth_date > (current_date - interval '18 years')::date
   and (p.dm_policy <> 'friends' or p.follow_policy <> 'friends');

-- Allowed-but-limited (sensitive) posts are not shown to members under 18.
create or replace function public.can_view_post(p public.posts) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.author = auth.uid() or public.is_staff() or (
    (p.moderation_state = 'published' or (p.moderation_state = 'limited' and not public.is_minor(auth.uid()))) and
    (p.release_at is null or p.release_at <= now()) and
    not public.is_blocked(auth.uid(), p.author) and (
      case when p.space_id is not null then public.space_role(p.space_id) is not null
      else p.visibility = 'public'
        or (p.visibility = 'friends' and public.are_friends(auth.uid(), p.author))
        or (p.visibility = 'community' and public.is_community_member(p.community_id)) end));
$$;

-- Profiles of members under 18 are not used to recommend them in Discover.
create or replace function public.ai_embed_source() returns table (kind text, id uuid, body text)
language sql stable security definer set search_path = '' as $$
  select 'profile', p.id, left(concat_ws('. ', nullif(p.display_name, ''), nullif(p.bio, ''), nullif(array_to_string(p.interests, ', '), '')), 800)
    from public.profiles p where (coalesce(btrim(p.bio), '') <> '' or cardinality(coalesce(p.interests, '{}')) > 0) and not public.is_minor(p.id)
  union all
  select 'community', c.id, left(concat_ws('. ', c.name, nullif(c.description, ''), nullif(array_to_string(c.topics, ', '), '')), 800)
    from public.communities c where c.visibility = 'public'
  union all
  select 'opportunity', o.id, left(concat_ws('. ', o.title, o.kind, nullif(array_to_string(o.disciplines, ', '), ''), nullif(o.description, ''), nullif(o.city, '')), 800)
    from public.opportunities o where o.status = 'open' $$;
