-- Migration 114 (update 122): the organisation workspace's next step, all additive.
--  1. Publications: drafts carry photos or a video, can be scheduled, and each published one reports its own performance.
--  2. Availability: time slots with a capacity on services and reservations; orders and requests are tied to a slot.
--  3. Behaviour: when and how people arrive, returning visitors, the path from visit to order, and shared interests,
--     only as totals and only once at least five people are counted.

-- ---------------------------------------------------------------- 1. publications
alter table public.org_drafts add column if not exists media jsonb not null default '[]'::jsonb;
alter table public.org_drafts add column if not exists publish_at timestamptz;
alter table public.org_drafts add column if not exists scheduled_by uuid references public.profiles(id) on delete set null;
alter table public.org_drafts add column if not exists publish_error text;
alter table public.org_drafts drop constraint if exists org_drafts_status_check;
alter table public.org_drafts add constraint org_drafts_status_check check (status in ('draft','pending','scheduled','published','archived'));
alter table public.org_drafts drop constraint if exists org_drafts_body_check;
alter table public.org_drafts add constraint org_drafts_body_check
  check (char_length(body) <= 5000 and (btrim(body) <> '' or (jsonb_typeof(media) = 'array' and media <> '[]'::jsonb)));
create index if not exists org_drafts_due_idx on public.org_drafts (publish_at) where status = 'scheduled';
grant insert (media), update (media) on public.org_drafts to authenticated;

-- A draft's files are the writer's own finished uploads; a scheduled one changes only with publishing access.
create or replace function public.trg_org_draft_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m jsonb; n int;
begin
  if tg_op = 'UPDATE' and new.status <> 'scheduled' then new.publish_at := null; new.scheduled_by := null; end if;
  if tg_op = 'UPDATE' and new.media is not distinct from old.media then return new; end if;
  if jsonb_typeof(new.media) <> 'array' then raise exception 'Unreadable attachments'; end if;
  n := jsonb_array_length(new.media);
  if n > 10 then raise exception 'Up to 10 photos, or one video'; end if;
  for m in select * from jsonb_array_elements(new.media) loop
    if coalesce(m->>'type', '') not in ('image','video') or coalesce(m->>'path', '') not like new.author::text || '/%' then
      raise exception 'Only the writer can attach their own photos and videos' using errcode = '23514';
    end if;
    if m->>'type' = 'video' and n > 1 then raise exception 'A video goes on its own'; end if;
    if not public.media_uploaded(m->>'path') then raise exception 'The photo or video has not finished uploading' using errcode = '23514'; end if;
  end loop;
  return new;
end $$;
drop trigger if exists org_draft_guard on public.org_drafts;
create trigger org_draft_guard before insert or update on public.org_drafts for each row execute function public.trg_org_draft_guard();
revoke execute on function public.trg_org_draft_guard() from public, anon, authenticated;

-- A scheduled publication is changed or removed only with publishing access. This lives in the policies, not the trigger,
-- so the scheduler can publish it whoever happens to have the page open.
drop policy if exists drafts_update on public.org_drafts;
create policy drafts_update on public.org_drafts for update to authenticated
  using (status <> 'published' and ((author = (select auth.uid()) and status <> 'scheduled') or public.org_can(organization_id, 'publish')))
  with check ((status in ('draft','pending','archived') or (status = 'scheduled' and public.org_can(organization_id, 'publish'))) and public.org_can(organization_id, 'content'));
drop policy if exists drafts_delete on public.org_drafts;
create policy drafts_delete on public.org_drafts for delete to authenticated
  using ((author = (select auth.uid()) and status <> 'scheduled') or public.org_can(organization_id, 'publish'));

create or replace function public.org_member_can(p_org uuid, p_user uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when m.role in ('owner','admin') then true
                when m.permissions is null then p_perm in ('content','publish','media','events','audience')
                else p_perm = any(m.permissions) end
      from public.organization_members m
     where m.organization_id = p_org and m.user_id = p_user and m.status = 'active'), false);
$$;
revoke execute on function public.org_member_can(uuid, uuid, text) from public, anon, authenticated;

-- The one place a draft becomes a post. The writer is the author while they are on the team (their files, their words).
create or replace function public.org_draft_post(d public.org_drafts, p_actor uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare pid uuid; who uuid; n int := jsonb_array_length(d.media);
begin
  if exists (select 1 from public.organization_members where organization_id = d.organization_id and user_id = d.author and status = 'active') then who := d.author;
  elsif n = 0 then who := p_actor;
  else raise exception 'The writer has left the team, so their photos can’t be published';
  end if;
  insert into public.posts (author, body, visibility, organization_id, media_path, media_type)
  values (who, d.body, 'public', d.organization_id, d.media->0->>'path', d.media->0->>'type') returning id into pid;
  if n > 1 then
    insert into public.post_media (post_id, sort, path, type)
    select pid, (x.ord - 1)::int, x.m->>'path', x.m->>'type' from jsonb_array_elements(d.media) with ordinality as x(m, ord);
  end if;
  update public.org_drafts set status = 'published', post_id = pid, publish_error = null, updated_at = now() where id = d.id;
  return pid;
end $$;
revoke execute on function public.org_draft_post(public.org_drafts, uuid) from public, anon, authenticated;

create or replace function public.publish_org_draft(p_draft uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d public.org_drafts;
begin
  select * into d from public.org_drafts where id = p_draft for update;
  if not found or not public.org_can(d.organization_id, 'publish') then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.status = 'published' then return d.post_id; end if;
  return public.org_draft_post(d, auth.uid());
end $$;

create or replace function public.schedule_org_draft(p_draft uuid, p_at timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.org_drafts;
begin
  select * into d from public.org_drafts where id = p_draft for update;
  if not found or not public.org_can(d.organization_id, 'publish') then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.status = 'published' then raise exception 'Already published'; end if;
  if p_at is null then
    update public.org_drafts set status = 'draft', updated_at = now() where id = d.id;
  else
    if p_at < now() + interval '1 minute' or p_at > now() + interval '180 days' then raise exception 'Choose a time between a few minutes and six months from now'; end if;
    update public.org_drafts set status = 'scheduled', publish_at = p_at, scheduled_by = auth.uid(), publish_error = null, updated_at = now() where id = d.id;
  end if;
end $$;
revoke execute on function public.schedule_org_draft(uuid, timestamptz) from public, anon;
grant execute on function public.schedule_org_draft(uuid, timestamptz) to authenticated;

-- Publishes what is due. A failure is written on the draft (never retried silently) and whoever scheduled it must still
-- have publishing access.
create or replace function public.publish_due_drafts(p_org uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare d public.org_drafts; done int := 0;
begin
  for d in select * from public.org_drafts where status = 'scheduled' and publish_at <= now() and (p_org is null or organization_id = p_org)
            order by publish_at limit 50 for update skip locked loop
    begin
      if not public.org_member_can(d.organization_id, d.scheduled_by, 'publish') then raise exception 'Whoever scheduled this can no longer publish'; end if;
      perform public.org_draft_post(d, d.scheduled_by);
      done := done + 1;
    exception when others then
      update public.org_drafts set status = 'draft', publish_at = null, publish_error = left(sqlerrm, 300), updated_at = now() where id = d.id;
    end;
  end loop;
  return done;
end $$;
revoke execute on function public.publish_due_drafts(uuid) from public, anon, authenticated;

create or replace function public.publish_due_org_drafts(p_org uuid) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  if public.org_role(p_org) is null then raise exception 'forbidden' using errcode = '42501'; end if;
  return public.publish_due_drafts(p_org);
end $$;
revoke execute on function public.publish_due_org_drafts(uuid) from public, anon;
grant execute on function public.publish_due_org_drafts(uuid) to authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-org-publish', '*/5 * * * *', 'select public.publish_due_drafts()');
  end if;
end $$;

create or replace function public.org_publications(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.org_can(p_org, 'content') or public.org_can(p_org, 'publish') or public.org_can(p_org, 'insights')) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x.at desc) from (
    select p.id, left(p.body, 120) as body, p.created_at as at,
           (p.media_path is not null) as has_media,
           coalesce(t.views, 0) as views, coalesce(t.completes, 0) as completes,
           (select count(*) from public.reactions r where r.post_id = p.id) as reactions,
           (select count(*) from public.comments c where c.post_id = p.id) as comments
      from public.posts p left join public.post_view_totals t on t.post_id = p.id
     where p.organization_id = p_org order by p.created_at desc limit 20) x), '[]'::jsonb);
end $$;
revoke execute on function public.org_publications(uuid) from public, anon;
grant execute on function public.org_publications(uuid) to authenticated;

-- A draft's pictures are visible to the team that reviews it, and are not cleared away as unused.
create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;
select pg_temp.patch('public.media_visible_many(text[])',
  'or exists (select 1 from public.org_listings ol where x = any(ol.images))',
  'or exists (select 1 from public.org_listings ol where x = any(ol.images))
      or exists (select 1 from public.org_drafts od where od.media @> jsonb_build_array(jsonb_build_object(''path'', x))
                  and (public.org_can(od.organization_id, ''content'') or public.org_can(od.organization_id, ''publish'')))');
select pg_temp.patch('public.media_in_use(text)',
  'or exists (select 1 from public.org_listing_files lf where lf.path = x)',
  'or exists (select 1 from public.org_listing_files lf where lf.path = x)
      or exists (select 1 from public.org_drafts od where od.status <> ''archived'' and od.media @> jsonb_build_array(jsonb_build_object(''path'', x)))');

-- ---------------------------------------------------------------- 2. availability
create table if not exists public.org_slots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  listing_id uuid not null references public.org_listings(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  capacity integer not null default 1 check (capacity between 1 and 500),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (listing_id, starts_at)
);
create index if not exists org_slots_upcoming_idx on public.org_slots (organization_id, starts_at);
alter table public.org_slots enable row level security;
revoke all on public.org_slots from anon, authenticated;
grant select on public.org_slots to authenticated;
drop policy if exists slots_read on public.org_slots;
create policy slots_read on public.org_slots for select to authenticated
  using (public.org_role(organization_id) is not null or exists (select 1 from public.org_listings l where l.id = listing_id));
alter table public.shop_orders add column if not exists slot_id uuid references public.org_slots(id) on delete set null;
alter table public.org_enquiries add column if not exists slot_id uuid references public.org_slots(id) on delete set null;
grant select (slot_id) on public.shop_orders to authenticated;
create index if not exists shop_orders_slot_idx on public.shop_orders (slot_id) where slot_id is not null;
create index if not exists org_enquiries_slot_idx on public.org_enquiries (slot_id) where slot_id is not null;

-- Places taken: paid or still-held orders, plus requests the team has confirmed.
create or replace function public.slot_taken(p_slot uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select (select coalesce(sum(qty), 0) from public.shop_orders where slot_id = p_slot and (status = 'paid' or (status = 'pending' and expires_at > now())))
       + (select count(*) from public.org_enquiries where slot_id = p_slot and status = 'confirmed');
$$;
revoke execute on function public.slot_taken(uuid) from public, anon, authenticated;

create or replace function public.listing_slots(p_listing uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x.starts_at), '[]'::jsonb) from (
    select s.id, s.starts_at, s.ends_at, s.capacity, greatest(s.capacity - public.slot_taken(s.id), 0) as left
      from public.org_slots s join public.org_listings l on l.id = s.listing_id
     where s.listing_id = p_listing and s.starts_at > now()
       and ((l.status = 'published' and l.removed_at is null) or public.org_role(l.organization_id) is not null)
     order by s.starts_at limit 200) x;
$$;
revoke execute on function public.listing_slots(uuid) from public, anon;
grant execute on function public.listing_slots(uuid) to authenticated;

create or replace function public.add_org_slots(p_listing uuid, p_starts timestamptz, p_minutes integer, p_capacity integer, p_weeks integer default 1) returns integer
language plpgsql security definer set search_path = '' as $$
declare l public.org_listings; i int; added int := 0;
begin
  select * into l from public.org_listings where id = p_listing;
  if not found or not public.org_can(l.organization_id, 'commerce') then raise exception 'forbidden' using errcode = '42501'; end if;
  if l.kind not in ('service','reservation') then raise exception 'Times are for services and reservations'; end if;
  if p_starts is null or p_starts <= now() or p_starts > now() + interval '365 days' then raise exception 'Choose a time in the coming year'; end if;
  if p_minutes is null or p_minutes not between 15 and 1440 then raise exception 'Choose 15 minutes to 24 hours'; end if;
  if p_capacity is null or p_capacity not between 1 and 500 then raise exception 'Choose 1 to 500 places'; end if;
  if p_weeks is null or p_weeks not between 1 and 26 then raise exception 'Repeat for up to 26 weeks'; end if;
  if (select count(*) from public.org_slots where listing_id = l.id and starts_at > now()) + p_weeks > 200 then raise exception 'That is more times than one listing can hold'; end if;
  for i in 0 .. p_weeks - 1 loop
    insert into public.org_slots (organization_id, listing_id, starts_at, ends_at, capacity)
    values (l.organization_id, l.id, p_starts + make_interval(weeks => i), p_starts + make_interval(weeks => i, mins => p_minutes), p_capacity)
    on conflict (listing_id, starts_at) do nothing;
    if found then added := added + 1; end if;
  end loop;
  return added;
end $$;
revoke execute on function public.add_org_slots(uuid, timestamptz, integer, integer, integer) from public, anon;
grant execute on function public.add_org_slots(uuid, timestamptz, integer, integer, integer) to authenticated;

create or replace function public.remove_org_slot(p_slot uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.org_slots;
begin
  select * into s from public.org_slots where id = p_slot for update;
  if not found or not public.org_can(s.organization_id, 'commerce') then raise exception 'forbidden' using errcode = '42501'; end if;
  if public.slot_taken(s.id) > 0 then raise exception 'Someone has booked this time. Sort it out with them first.'; end if;
  delete from public.org_slots where id = s.id;
end $$;
revoke execute on function public.remove_org_slot(uuid) from public, anon;
grant execute on function public.remove_org_slot(uuid) to authenticated;

create or replace function public.org_calendar(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.org_can(p_org, 'commerce') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x.starts_at) from (
    select s.id, s.starts_at, s.ends_at, s.capacity, l.title,
           coalesce((select jsonb_agg(w) from (
             select p.username as who, 'order' as kind from public.shop_orders o join public.profiles p on p.id = o.buyer where o.slot_id = s.id and o.status = 'paid'
             union all
             select p.username, case when e.status = 'confirmed' then 'confirmed' else 'request' end from public.org_enquiries e join public.profiles p on p.id = e.from_user
              where e.slot_id = s.id and e.status in ('open','answered','confirmed')) w), '[]'::jsonb) as people
      from public.org_slots s join public.org_listings l on l.id = s.listing_id
     where s.organization_id = p_org and s.starts_at > now() - interval '1 day' order by s.starts_at limit 200) x), '[]'::jsonb);
end $$;
revoke execute on function public.org_calendar(uuid) from public, anon;
grant execute on function public.org_calendar(uuid) to authenticated;

drop function if exists public.create_shop_order(uuid, integer, text, text, jsonb);
create or replace function public.create_shop_order(p_listing uuid, p_qty integer, p_provider text, p_idem text, p_contact jsonb default '{}', p_slot uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); l public.org_listings; cfg public.platform_config; o public.shop_orders;
        sub bigint; fee bigint := 0; vat bigint := 0; c jsonb; s public.org_slots;
begin
  if uid is null then raise exception 'Sign in to order' using errcode = '28000'; end if;
  if p_idem is null or char_length(p_idem) < 8 then raise exception 'Missing idempotency key'; end if;
  select * into o from public.shop_orders where buyer = uid and idempotency_key = p_idem;
  if found then return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents); end if;
  if exists (select 1 from public.buyer_flags where user_id = uid) then raise exception 'Purchases are disabled for this account. Please contact support.'; end if;
  select * into cfg from public.platform_config where id;
  select * into l from public.org_listings where id = p_listing for update;
  if not found or l.status <> 'published' or l.removed_at is not null then raise exception 'This is not available'; end if;
  if l.price_cents is null then raise exception 'Ask the seller about this one'; end if;
  if public.org_role(l.organization_id) is not null then raise exception 'You can’t order from your own organisation'; end if;
  if p_qty is null or p_qty not between 1 and 20 then raise exception 'Choose 1 to 20'; end if;
  if l.kind in ('digital','service','reservation') and p_qty <> 1 then raise exception 'One at a time for this item'; end if;
  if l.stock is not null and public.shop_units_taken(l.id) + p_qty > l.stock then raise exception 'Sold out'; end if;
  if p_slot is not null then
    select * into s from public.org_slots where id = p_slot and listing_id = l.id for update;
    if not found or s.starts_at <= now() then raise exception 'That time is no longer available'; end if;
    if p_qty <> 1 then raise exception 'One booking at a time'; end if;
    if public.slot_taken(s.id) >= s.capacity then raise exception 'That time is full'; end if;
  elsif exists (select 1 from public.org_slots where listing_id = l.id and starts_at > now()) then
    raise exception 'Choose a time';
  end if;
  if (select count(*) from public.shop_orders where buyer = uid and created_at > now() - interval '10 minutes') >= 6 then raise exception 'Too many attempts. Please wait a few minutes.'; end if;
  if (select count(*) from public.shop_orders where buyer = uid and status = 'pending' and expires_at > now()) >= 3 then raise exception 'Finish or cancel your pending orders first.'; end if;
  c := jsonb_strip_nulls(jsonb_build_object('name', left(btrim(coalesce(p_contact->>'name', '')), 80), 'phone', left(btrim(coalesce(p_contact->>'phone', '')), 30),
        'address', left(btrim(coalesce(p_contact->>'address', '')), 300), 'note', left(btrim(coalesce(p_contact->>'note', '')), 500)));
  if l.kind in ('physical','artwork') and (coalesce(c->>'name', '') = '' or coalesce(c->>'address', '') = '') then raise exception 'Add your name and where it should go'; end if;
  sub := l.price_cents::bigint * p_qty;
  if sub > 0 then
    if not cfg.shop_checkout_enabled then raise exception 'Buying isn’t open yet. Send an enquiry instead.'; end if;
    if p_provider is null or p_provider not in ('payfast','ozow') then raise exception 'Choose PayFast or Ozow'; end if;
    fee := ceil(sub * cfg.fee_bps / 10000.0)::bigint + cfg.fee_fixed_cents;
    if cfg.vat_registered then vat := round(fee * cfg.vat_rate_bps / (10000.0 + cfg.vat_rate_bps))::bigint; end if;
  end if;
  insert into public.shop_orders (buyer, organization_id, listing_id, title, kind, qty, unit_price_cents, subtotal_cents, fee_cents, fee_vat_cents, total_cents, provider, contact, idempotency_key, expires_at, slot_id)
  values (uid, l.organization_id, l.id, l.title, l.kind, p_qty, l.price_cents, sub, fee, vat, sub + fee, case when sub = 0 then 'free' else p_provider end, c, p_idem,
          now() + make_interval(mins => cfg.hold_minutes), s.id)
  returning * into o;
  if o.total_cents = 0 then perform public.shop_paid(o.id, 'free', null); select * into o from public.shop_orders where id = o.id; end if;
  return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents);
end $$;
revoke execute on function public.create_shop_order(uuid, integer, text, text, jsonb, uuid) from public, anon;
grant execute on function public.create_shop_order(uuid, integer, text, text, jsonb, uuid) to authenticated;

drop function if exists public.submit_enquiry(uuid, text, uuid, timestamptz);
create or replace function public.submit_enquiry(p_org uuid, p_message text, p_listing uuid default null, p_preferred timestamptz default null, p_slot uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); eid uuid; s public.org_slots;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if char_length(btrim(coalesce(p_message, ''))) not between 1 and 1000 then raise exception 'Write a message (up to 1000 characters)'; end if;
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'That page is not available'; end if;
  if public.org_role(p_org) is not null then raise exception 'This is your own organisation'; end if;
  if p_listing is not null and not exists (select 1 from public.org_listings where id = p_listing and organization_id = p_org and status = 'published' and removed_at is null) then raise exception 'This is not available'; end if;
  if p_slot is not null then
    select * into s from public.org_slots where id = p_slot and listing_id = p_listing and organization_id = p_org;
    if not found or s.starts_at <= now() or public.slot_taken(s.id) >= s.capacity then raise exception 'That time is no longer available'; end if;
    p_preferred := s.starts_at;
  end if;
  if p_preferred is not null and p_preferred < now() then raise exception 'Choose a time that is still to come'; end if;
  if (select count(*) from public.org_enquiries where from_user = uid and created_at > now() - interval '1 day') >= 10 then raise exception 'You’ve sent a lot of messages today. Try again tomorrow.'; end if;
  insert into public.org_enquiries (organization_id, listing_id, from_user, message, preferred_at, slot_id) values (p_org, p_listing, uid, btrim(p_message), p_preferred, s.id) returning id into eid;
  perform public.notify_org(p_org, 'enquiries', 'org_enquiry', uid, 'organization', p_org, 'en:' || eid, true);
  return eid;
end $$;
create or replace function public.answer_enquiry(p_id uuid, p_reply text, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.org_enquiries; s public.org_slots;
begin
  select * into e from public.org_enquiries where id = p_id for update;
  if not found or not (public.org_can(e.organization_id, 'audience') or public.org_can(e.organization_id, 'commerce')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('answered','confirmed','declined','closed') then raise exception 'Unknown status'; end if;
  if p_status = 'confirmed' and e.status <> 'confirmed' and e.slot_id is not null then
    select * into s from public.org_slots where id = e.slot_id for update;
    if public.slot_taken(s.id) >= s.capacity then raise exception 'That time is already full'; end if;
  end if;
  update public.org_enquiries set reply = coalesce(nullif(left(btrim(coalesce(p_reply, '')), 1000), ''), reply), status = p_status, replied_by = auth.uid(), replied_at = now() where id = e.id;
  perform public.notify(e.from_user, 'enquiry_reply', null, 'organization', e.organization_id, 'er:' || e.id || ':' || p_status);
end $$;
revoke execute on function public.submit_enquiry(uuid, text, uuid, timestamptz, uuid) from public, anon;
grant execute on function public.submit_enquiry(uuid, text, uuid, timestamptz, uuid) to authenticated;

-- ---------------------------------------------------------------- 3. behaviour
alter table public.org_views add column if not exists seen_at timestamptz;
alter table public.org_views alter column seen_at set default now();
alter table public.org_views add column if not exists source text;

drop function if exists public.record_org_view(uuid, uuid);
create or replace function public.record_org_view(p_org uuid, p_listing uuid default null, p_source text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.org_role(p_org) is not null then return; end if;
  if p_listing is not null and not exists (select 1 from public.org_listings where id = p_listing and organization_id = p_org) then return; end if;
  insert into public.org_views (organization_id, listing_id, viewer, source) values (p_org, p_listing, auth.uid(), case when p_source in ('discover','link','app') then p_source end) on conflict do nothing;
exception when foreign_key_violation then null;
end $$;
revoke execute on function public.record_org_view(uuid, uuid, text) from public, anon;
grant execute on function public.record_org_view(uuid, uuid, text) to authenticated;

create or replace function public.org_behaviour(p_org uuid, p_days integer default 30, p_tz text default 'Africa/Johannesburg') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since date; n int; tz text := p_tz; r jsonb;
begin
  if not public.org_can(p_org, 'insights') then raise exception 'You don’t have access to insights' using errcode = '42501'; end if;
  since := current_date - least(greatest(coalesce(p_days, 30), 1), 365);
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = tz) then tz := 'Africa/Johannesburg'; end if;
  select count(distinct viewer) into n from public.org_views where organization_id = p_org and day >= since;
  if n < 5 then return jsonb_build_object('visitors', n, 'enough', false); end if;
  r := jsonb_build_object('visitors', n, 'enough', true,
    'returning', (select count(*) from (select viewer from public.org_views where organization_id = p_org and day >= since group by viewer having count(distinct day) > 1) x),
    'following', (select count(distinct v.viewer) from public.org_views v join public.follows f on f.follower = v.viewer and f.target_type = 'organization' and f.target_id = p_org
                   where v.organization_id = p_org and v.day >= since),
    'looked', (select count(distinct viewer) from public.org_views where organization_id = p_org and day >= since and listing_id is not null),
    'asked', (select count(distinct from_user) from public.org_enquiries where organization_id = p_org and created_at >= since),
    'bought', (select count(distinct buyer) from public.shop_orders where organization_id = p_org and status = 'paid' and paid_at >= since),
    'sources', coalesce((select jsonb_object_agg(source, c) from (select source, count(*) as c from public.org_views where organization_id = p_org and day >= since and source is not null group by source) x), '{}'::jsonb),
    'hours', (select jsonb_agg(coalesce(c, 0) order by h) from generate_series(0, 23) h left join (
        select extract(hour from seen_at at time zone tz)::int as hh, count(*) as c from public.org_views where organization_id = p_org and day >= since and seen_at is not null group by 1) x on x.hh = h),
    'weekdays', (select jsonb_agg(coalesce(c, 0) order by d) from generate_series(1, 7) d left join (
        select extract(isodow from seen_at at time zone tz)::int as dd, count(*) as c from public.org_views where organization_id = p_org and day >= since and seen_at is not null group by 1) x on x.dd = d),
    -- Shared interests only when at least five visitors have them, so nobody can be picked out.
    'interests', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'people', c) order by c desc, name) from (
        select i as name, count(*) as c from public.profiles p cross join lateral unnest(p.interests) i
         where p.id in (select viewer from public.org_views where organization_id = p_org and day >= since)
         group by i having count(*) >= 5 order by c desc limit 6) t), '[]'::jsonb));
  return r;
end $$;
revoke execute on function public.org_behaviour(uuid, integer, text) from public, anon;
grant execute on function public.org_behaviour(uuid, integer, text) to authenticated;
