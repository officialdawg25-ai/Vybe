-- Migration 98. Discovery-to-Action phases 2–6 (docs/discovery-to-action-phase0-audit.md). Additive only; nothing is deleted except
-- rows a person asks to reset. No payment, booking or messaging behaviour changes.
--
--  Phase 2  outcomes: a card someone opened (opened_at), and what they really did within 7 days of seeing it (RSVP,
--           paid ticket, follow, join, application, reaction/save/comment), worked out hourly from the real tables.
--           Admins see shown → opened → acted per surface, source and version (counts only).
--  Phase 3  one shared re-rank (fatigue, owner variety, a place for new things) applied in the app, with its own
--           version. rec_config decides who gets it: off, staff (the default) or everyone.
--  Phase 4  preference centre: personalise Home / Discover Trending on or off, forget one thing, reset everything.
--  Phase 5  VYBE NEXT "still thinking about it?" for plans someone opened from a recommendation and has not answered,
--           and "few tickets left" only from real inventory.
--  Phase 6  an experiment on the order of Home rails: a share of people (0 until an admin sets it) get version 2,
--           which favours rail kinds with better real action rates (an upper-confidence bandit over global counts).
--           Every rail exposure carries the probability it had of being placed there.

-- ================================================================ Phase 2: opens and outcomes
alter table public.rec_exposures add column if not exists opened_at timestamptz;

create table if not exists public.rec_outcomes (
  exposure_id bigint primary key references public.rec_exposures(id) on delete cascade,
  outcome text not null check (outcome in ('ticket', 'rsvp', 'follow', 'join', 'apply', 'engage', 'acted')),
  occurred_at timestamptz not null
);
alter table public.rec_outcomes enable row level security;
revoke all on public.rec_outcomes from anon, authenticated;

-- items: as in migration 96, plus o:true when the card was opened (tapped) and pr: the probability it had of being
-- placed where it was (0 < pr <= 1). An open also counts as seen.
create or replace function public.record_exposures(items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); k int; used int; e jsonb; ok int := 0; v int; learn boolean; why text[]; n int; pr real;
begin
  if me is null or jsonb_typeof(items) is distinct from 'array' then return 0; end if;
  k := least(jsonb_array_length(items), 100);
  if k = 0 then return 0; end if;
  insert into public.rec_exposure_quota as q (user_id, day, n) values (me, current_date, k)
    on conflict (user_id) do update set n = case when q.day = current_date then q.n + k else k end, day = current_date
    returning q.n into used;
  if used > 3000 then return 0; end if;
  learn := not exists (select 1 from public.feed_affinity where user_id = me and kind = 'off');

  for e in select value from jsonb_array_elements(items) limit 100 loop
    begin
      if jsonb_typeof(e->'v') = 'number' then
        select version into v from public.ranker_versions where ranker = e->>'rk' and version = (e->>'v')::int;
      else
        select max(version) into v from public.ranker_versions where ranker = e->>'rk';
      end if;
      if v is null then continue; end if;
      if (e->>'k') <> 'rail' and (e->>'i') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
      why := case when jsonb_typeof(e->'why') = 'array'
        then array(select x from jsonb_array_elements_text(e->'why') x where x ~ '^[a-z][a-z0-9_]{1,31}$' limit 4) else '{}' end;
      pr := case when jsonb_typeof(e->'pr') = 'number' and (e->>'pr')::numeric > 0 and (e->>'pr')::numeric <= 1 then (e->>'pr')::real end;
      if coalesce((e->>'o')::boolean, false) then
        insert into public.rec_exposures as x (user_id, request_id, surface, slot, position, item_kind, item_id, ranker, ranker_version, reasons, propensity, learning, opened_at)
          values (me, (e->>'r')::uuid, e->>'s', e->>'sl', (e->>'p')::int, e->>'k', e->>'i', e->>'rk', v, why, pr, learn, now())
          on conflict (user_id, request_id, item_kind, item_id) do update set opened_at = coalesce(x.opened_at, now());
      else
        insert into public.rec_exposures (user_id, request_id, surface, slot, position, item_kind, item_id, ranker, ranker_version, reasons, propensity, learning)
          values (me, (e->>'r')::uuid, e->>'s', e->>'sl', (e->>'p')::int, e->>'k', e->>'i', e->>'rk', v, why, pr, learn)
          on conflict (user_id, request_id, item_kind, item_id) do nothing;
      end if;
      get diagnostics n = row_count;
      ok := ok + n;
    exception when others then null;
    end;
  end loop;
  delete from public.rec_exposures where user_id = me and created_at < now() - interval '90 days';
  return ok;
end $$;
revoke all on function public.record_exposures(jsonb) from public, anon;
grant execute on function public.record_exposures(jsonb) to authenticated;

-- What each seen card led to within 7 days of being seen (the strongest real action, first one wins). A rail "acted"
-- when anything in it did. Only actions after the card was seen count. Runs hourly; admins can run it now.
create or replace function public.rec_outcomes_refresh(p_days int default 8) returns integer
language plpgsql security definer set search_path = '' as $$
declare n int := 0; m int; since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 8), 1), 90));
begin
  with cand as (
    select x.id, x.user_id, x.item_kind, x.item_id::uuid as item, x.created_at as seen, x.created_at + interval '7 days' as until
      from public.rec_exposures x
     where x.created_at > since and x.item_kind <> 'rail'
       and not exists (select 1 from public.rec_outcomes o where o.exposure_id = x.id)
  ), hits as (
    select c.id, 'ticket' as outcome, min(o.paid_at) as at, 1 as rank from cand c
      join public.orders o on o.event_id = c.item and o.buyer = c.user_id and o.status = 'paid' and o.paid_at > c.seen and o.paid_at <= c.until
     where c.item_kind = 'event' group by c.id
    union all
    select c.id, 'rsvp', min(r.updated_at), 2 from cand c
      join public.event_rsvps r on r.event_id = c.item and r.user_id = c.user_id and r.status in ('going', 'maybe') and r.updated_at > c.seen and r.updated_at <= c.until
     where c.item_kind = 'event' group by c.id
    union all
    select c.id, 'follow', min(f.created_at), 3 from cand c
      join public.follows f on f.follower = c.user_id and f.target_id = c.item and f.created_at > c.seen and f.created_at <= c.until
       and f.target_type = case c.item_kind when 'profile' then 'profile' else 'organization' end
     where c.item_kind in ('profile', 'org') group by c.id
    union all
    select c.id, 'join', min(m.created_at), 3 from cand c
      join public.community_members m on m.community_id = c.item and m.user_id = c.user_id and m.created_at > c.seen and m.created_at <= c.until
     where c.item_kind = 'community' group by c.id
    union all
    select c.id, 'apply', min(a.created_at), 3 from cand c
      join public.opportunity_applications a on a.opportunity_id = c.item and a.applicant = c.user_id and a.created_at > c.seen and a.created_at <= c.until
     where c.item_kind = 'opportunity' group by c.id
    union all
    select c.id, 'engage', min(t.at), 4 from cand c
      join (select post_id, user_id, created_at as at from public.reactions
            union all select post_id, user_id, created_at from public.saves
            union all select post_id, author, created_at from public.comments) t
        on t.post_id = c.item and t.user_id = c.user_id and t.at > c.seen and t.at <= c.until
     where c.item_kind = 'post' group by c.id
  ), best as (
    select distinct on (id) id, outcome, at from hits where at is not null order by id, rank, at
  )
  insert into public.rec_outcomes (exposure_id, outcome, occurred_at) select id, outcome, at from best
  on conflict (exposure_id) do nothing;
  get diagnostics n = row_count;

  insert into public.rec_outcomes (exposure_id, outcome, occurred_at)
  select r.id, 'acted', min(o.occurred_at)
    from public.rec_exposures r
    join public.rec_exposures x on x.user_id = r.user_id and x.request_id = r.request_id and x.item_kind <> 'rail'
    join public.rec_outcomes o on o.exposure_id = x.id
   where r.item_kind = 'rail' and r.created_at > since
     and not exists (select 1 from public.rec_outcomes z where z.exposure_id = r.id)
   group by r.id
  on conflict (exposure_id) do nothing;
  get diagnostics m = row_count;
  return n + m;
end $$;
revoke all on function public.rec_outcomes_refresh(int) from public, anon, authenticated;

create or replace function public.admin_rec_outcomes_refresh() returns integer
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return public.rec_outcomes_refresh(8);
end $$;
revoke all on function public.admin_rec_outcomes_refresh() from public, anon;
grant execute on function public.admin_rec_outcomes_refresh() to authenticated;

-- Admin: shown → opened → acted per surface, area, source and version. Counts of real rows only, no people named.
create or replace function public.rec_performance(p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(row_to_json(t) order by t.surface, t.shown desc) from (
    select x.surface, x.slot, x.ranker, x.ranker_version,
           count(*) as shown, count(distinct x.user_id) as people,
           count(x.opened_at) as opened, count(o.exposure_id) as acted,
           coalesce(jsonb_object_agg(o.outcome, 1) filter (where o.outcome is not null), '{}'::jsonb) as kinds
      from public.rec_exposures x left join public.rec_outcomes o on o.exposure_id = x.id
     where x.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 14), 1), 90))
     group by 1, 2, 3, 4) t), '[]'::jsonb);
end $$;
revoke all on function public.rec_performance(int) from public, anon;
grant execute on function public.rec_performance(int) to authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-rec-outcomes', '17 * * * *', 'select public.rec_outcomes_refresh(8)');
  end if;
exception when others then null;
end $$;

-- ================================================================ Phase 3 + 6: who gets what
create table if not exists public.rec_config (
  id boolean primary key default true check (id),
  rerank text not null default 'staff' check (rerank in ('off', 'staff', 'all')),
  bandit_share int not null default 0 check (bandit_share between 0 and 50),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.rec_config (id) values (true) on conflict (id) do nothing;
alter table public.rec_config enable row level security;
revoke all on public.rec_config from anon, authenticated;

insert into public.ranker_versions (ranker, version, weights, note) values
  ('rerank', 1, '{"fatigue_views":3,"fatigue_days":7,"owner_run":1,"owner_lookahead":3,"fresh_hours":72,"fresh_slot":2}'::jsonb,
   'Shared re-rank: cards seen 3+ times in 7 days without being opened go last; the same owner never twice in a row when another fits within 3 places; one thing from the last 72 hours gets a place in the first three'),
  ('home_rails', 2, '{"weights":{"reels":3,"trending":3,"people":2,"plans":2,"recaps":2,"memories":2},"default_weight":1,"learned":"feed_affinity rail scores","bandit":{"kind":"ucb1","days":14,"min_shown":20,"clamp":[0.5,2]}}'::jsonb,
   'Version 1 times a multiplier from each rail kind''s real action rate across everyone (upper confidence bound), for people in the experiment')
on conflict (ranker, version) do nothing;

create or replace function public.admin_rec_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  return (select jsonb_build_object('rerank', rerank, 'bandit_share', bandit_share, 'updated_at', updated_at) from public.rec_config);
end $$;
create or replace function public.admin_set_rec_config(p_rerank text, p_bandit_share int) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_rerank not in ('off', 'staff', 'all') then raise exception 'Unknown re-rank setting'; end if;
  update public.rec_config set rerank = p_rerank, bandit_share = least(50, greatest(0, coalesce(p_bandit_share, 0))), updated_by = auth.uid(), updated_at = now();
  insert into public.audit_log (actor, action, entity_type, detail)
    values (auth.uid(), 'rec.config', 'rec_config', jsonb_build_object('rerank', p_rerank, 'bandit_share', p_bandit_share));
  return public.admin_rec_config();
end $$;
revoke all on function public.admin_rec_config(), public.admin_set_rec_config(text, int) from public, anon;
grant execute on function public.admin_rec_config(), public.admin_set_rec_config(text, int) to authenticated;

-- ================================================================ Phase 4: personalisation per surface
create table if not exists public.rec_settings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  personal_home boolean not null default true,
  personal_discover boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.rec_settings enable row level security;
revoke all on public.rec_settings from anon, authenticated;

create or replace function public.set_rec_personal(p_surface text, p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_surface not in ('home', 'discover') then raise exception 'Unknown surface'; end if;
  insert into public.rec_settings (user_id, personal_home, personal_discover)
    values (me, case when p_surface = 'home' then p_on else true end, case when p_surface = 'discover' then p_on else true end)
  on conflict (user_id) do update set
    personal_home = case when p_surface = 'home' then p_on else public.rec_settings.personal_home end,
    personal_discover = case when p_surface = 'discover' then p_on else public.rec_settings.personal_discover end,
    updated_at = now();
end $$;

-- Forget one learned thing (a rail kind or a creator), leaving the rest.
create or replace function public.forget_affinity(p_kind text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_kind not in ('rail', 'creator') then raise exception 'Unknown kind'; end if;
  delete from public.feed_affinity where user_id = auth.uid() and kind = p_kind and key = p_key;
end $$;

-- Reset everything recommendations know about me: learned rails and creators, "not for me" on suggestions, hidden
-- VYBE NEXT items, and the record of what I was shown. Hide, mute, block and the learning switch itself stay.
create or replace function public.reset_my_recommendations() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); a int; d int; n int; x int;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  delete from public.feed_affinity where user_id = me and kind <> 'off'; get diagnostics a = row_count;
  delete from public.suggestion_dismissals where user_id = me; get diagnostics d = row_count;
  delete from public.next_dismissals where user_id = me; get diagnostics n = row_count;
  delete from public.rec_exposures where user_id = me; get diagnostics x = row_count;
  return jsonb_build_object('learned', a, 'dismissed', d, 'next', n, 'seen', x);
end $$;
revoke all on function public.set_rec_personal(text, boolean), public.forget_affinity(text, text), public.reset_my_recommendations() from public, anon;
grant execute on function public.set_rec_personal(text, boolean), public.forget_affinity(text, text), public.reset_my_recommendations() to authenticated;

-- ================================================================ one call for the app
-- Global action rates per Home rail kind (no people), for the bandit. Kinds with too few shows are left out.
create or replace function public.rec_rail_stats(p_days int default 14) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(item_id, jsonb_build_object('shown', shown, 'acted', acted)), '{}'::jsonb) from (
    select x.item_id, count(*) as shown, count(*) filter (where x.opened_at is not null or o.exposure_id is not null) as acted
      from public.rec_exposures x left join public.rec_outcomes o on o.exposure_id = x.id
     where x.item_kind = 'rail' and x.surface = 'home' and x.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 14), 1), 90))
     group by x.item_id having count(*) >= 20) t
$$;

-- Everything the app needs to recommend for me, in one round trip.
create or replace function public.my_rec_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.rec_config; s public.rec_settings; staff boolean; rr boolean; variant text;
begin
  if me is null then return null; end if;
  select * into c from public.rec_config where id;
  select * into s from public.rec_settings where user_id = me;
  staff := exists (select 1 from public.staff where user_id = me);
  rr := coalesce(c.rerank, 'staff') = 'all' or (coalesce(c.rerank, 'staff') = 'staff' and staff);
  variant := case when coalesce(c.bandit_share, 0) > 0 and abs(hashtext(me::text || ':home_rails_bandit')) % 100 < c.bandit_share then 'bandit' else 'control' end;
  return jsonb_build_object(
    'rerank', rr,
    'variant', variant,
    'personal_home', coalesce(s.personal_home, true),
    'personal_discover', coalesce(s.personal_discover, true),
    -- seen in 3+ separate views over 7 days and never opened or acted on
    'fatigue', case when rr then coalesce((
      select jsonb_agg(k) from (
        select x.item_kind || ':' || x.item_id as k from public.rec_exposures x
         where x.user_id = me and x.item_kind <> 'rail' and x.created_at > now() - interval '7 days'
         group by x.item_kind, x.item_id
        having count(distinct x.request_id) >= 3 and count(x.opened_at) = 0
           and not exists (select 1 from public.rec_exposures y join public.rec_outcomes o on o.exposure_id = y.id
                            where y.user_id = me and y.item_kind = x.item_kind and y.item_id = x.item_id)
         limit 300) f), '[]'::jsonb) else '[]'::jsonb end,
    'rail_stats', case when variant = 'bandit' then public.rec_rail_stats(14) else null end);
end $$;
revoke all on function public.rec_rail_stats(int), public.my_rec_config() from public, anon;
grant execute on function public.my_rec_config() to authenticated;
revoke all on function public.rec_rail_stats(int) from authenticated;

-- ================================================================ Phase 5: real stock, and "still thinking about it?"
-- True when an on-sale ticket type has a few left: at most 10 units or 10% of what was for sale, and at least one.
create or replace function public.event_few_left(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.ticket_types tt
     where tt.event_id = p_event and tt.status = 'active'
       and (tt.sales_start is null or tt.sales_start <= now()) and (tt.sales_end is null or tt.sales_end > now())
       and tt.quantity_total - public.ticket_units_taken(tt.id) between 1 and greatest(10, ceil(tt.quantity_total * 0.1)))
$$;
-- For a list of plans on screen: the ones the viewer may see that have few tickets left.
create or replace function public.events_few_left(p_events uuid[]) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(e), '{}') from unnest(coalesce(p_events[1:40], '{}')) e
   where public.can_view_event_id(e) and public.event_few_left(e)
$$;
revoke all on function public.event_few_left(uuid) from public, anon, authenticated;
revoke all on function public.events_few_left(uuid[]) from public, anon;
grant execute on function public.events_few_left(uuid[]) to authenticated;

-- VYBE NEXT (migration 84) with one more kind, 'continue': a plan I opened from a recommendation in the last 14 days,
-- still ahead, that I have not answered or bought for. Lowest priority; dismiss and snooze work as for every item.
create or replace function public.vybe_next(p_limit integer default 5) returns jsonb
language sql stable security definer set search_path = '' as $$
  with me as (select auth.uid() as id),
  items as (
    select 'vote:' || d.id as key, 'vote' as kind, d.question as title, e.title as context,
      '/app/plans/' || e.id || '#pulse' as href, coalesce(d.closes_at, e.starts_at) as at, 0 as weight
    from public.plan_decisions d join public.events e on e.id = d.event_id, me
    where d.closed_at is null and (d.closes_at is null or d.closes_at > now()) and e.starts_at > now() and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status in ('going', 'maybe')))
      and not exists (select 1 from public.plan_decision_votes v where v.decision_id = d.id and v.user_id = me.id)
    union all
    select 'task:' || t.id, 'task', t.title, e.title, '/app/plans/' || e.id || '#pulse', coalesce(t.due_at, e.starts_at), 1
    from public.plan_tasks t join public.events e on e.id = t.event_id, me
    where t.assignee = me.id and t.done_at is null and e.status in ('active', 'postponed') and coalesce(t.due_at, e.starts_at) > now() - interval '1 day'
    union all
    select 'prepare:' || e.id, 'prepare', e.title, null, '/app/plans/' || e.id, e.starts_at, 2
    from public.events e, me
    where e.starts_at > now() and e.starts_at <= now() + interval '48 hours' and e.status in ('active', 'postponed')
      and (e.host = me.id or exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id and r.status = 'going'))
    union all
    select 'invite:' || e.id, 'invite', e.title, (select coalesce(p.display_name, p.username) from public.profiles p where p.id = e.host),
      '/app/plans/' || e.id, e.starts_at, 3
    from public.event_rsvps r join public.events e on e.id = r.event_id, me
    where r.user_id = me.id and r.status = 'invited' and e.starts_at > now() and e.status in ('active', 'postponed') and not public.is_blocked(me.id, e.host)
    union all
    select 'poll:' || p.id, 'poll', p.question, c.name, '/app/communities/' || c.id || '?tab=together&part=polls', p.closes_at, 4
    from public.community_polls p join public.communities c on c.id = p.community_id
      join public.community_members m on m.community_id = c.id, me
    where m.user_id = me.id and m.status = 'active' and p.closed_at is null and p.closes_at > now() and p.closes_at <= now() + interval '3 days'
      and not exists (select 1 from public.community_poll_votes v where v.poll_id = p.id and v.user_id = me.id)
    union all
    select 'recap:' || x.id, 'recap', x.title, null, '/app/recaps/' || x.short_code, x.ends_at, 5
    from public.experience_members em join public.experiences x on x.id = em.experience_id, me
    where em.user_id = me.id and em.status = 'invited' and x.hidden_at is null and x.state in ('upcoming', 'happening', 'collecting')
    union all
    select 'continue:' || e.id, 'continue', e.title,
      case when public.event_few_left(e.id) then 'Few tickets left' else null end,
      '/app/plans/' || e.id, e.starts_at, 6
    from public.events e, me
    where e.id in (select x.item_id::uuid from public.rec_exposures x
                    where x.user_id = me.id and x.item_kind = 'event' and x.opened_at > now() - interval '14 days')
      and e.starts_at > now() and e.status = 'active' and e.host is distinct from me.id and public.can_view_event_id(e.id)
      and not exists (select 1 from public.event_rsvps r where r.event_id = e.id and r.user_id = me.id)
      and not exists (select 1 from public.orders o where o.event_id = e.id and o.buyer = me.id and o.status in ('paid', 'pending'))
  ),
  live as (
    select i.* from items i, me
    where me.id is not null and public.feature_on('vybe_next')
      and not exists (select 1 from public.next_dismissals n where n.user_id = me.id and n.item_key = i.key and (n.until is null or n.until > now()))
  ),
  ranked as (
    select l.*, row_number() over (partition by l.kind order by l.at nulls last, l.key) as nth from (select distinct on (key) * from live order by key) l
  )
  select coalesce(jsonb_agg(jsonb_build_object('key', key, 'kind', kind, 'title', title, 'context', context, 'href', href, 'at', at)
    order by kind = 'continue', at nulls last, weight), '[]')
  from (select * from ranked where nth <= 2 order by kind = 'continue', at nulls last, weight limit greatest(1, least(coalesce(p_limit, 5), 10))) z
$$;
revoke execute on function public.vybe_next(integer) from public, anon;
grant execute on function public.vybe_next(integer) to authenticated;
