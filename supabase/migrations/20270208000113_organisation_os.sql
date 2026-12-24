-- Migration 113: the organisation workspace and storefront. Additive and re-runnable; no existing row is rewritten.
--
-- 1. Permissions: a member with role 'editor' may be given a narrower (or wider) list. NULL keeps what editors always had
--    (publications, media, events). Enforced here with restrictive policies, so the screen can never grant more.
-- 2. Profile: category, the capabilities a page uses, and its opening tab.
-- 3. Commerce: listings (physical, digital, artwork, services, reservations), private digital files, collections, orders.
--    Card checkout for listings is OFF until staff switch it on (platform_config.shop_checkout_enabled). Free items work.
--    An organisation's share becomes payable only after the order is completed and the usual holding days have passed.
-- 4. Customers: enquiries and reservation requests. Approvals: publication drafts.
-- 5. Insights: page and listing views (one per person per day) and aggregates from records that already exist.

-- ---------------------------------------------------------------- 1. permissions
alter table public.organization_members add column if not exists permissions text[];
alter table public.organization_members drop constraint if exists om_permissions_known;
alter table public.organization_members add constraint om_permissions_known
  check (permissions is null or permissions <@ array['content','publish','media','events','commerce','finance','audience','insights']);

create or replace function public.org_can(p_org uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when m.role in ('owner','admin') then true
                when m.permissions is null then p_perm in ('content','publish','media','events','audience')
                else p_perm = any(m.permissions) end
      from public.organization_members m
     where m.organization_id = p_org and m.user_id = auth.uid() and m.status = 'active'), false);
$$;
revoke execute on function public.org_can(uuid, text) from public;
grant execute on function public.org_can(uuid, text) to anon, authenticated;

create or replace function public.set_org_member_permissions(p_org uuid, p_user uuid, p_permissions text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.org_role(p_org), '') not in ('owner','admin') then raise exception 'Only an owner or admin can change access' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'You can’t change your own access' using errcode = '42501'; end if;
  update public.organization_members set permissions = p_permissions where organization_id = p_org and user_id = p_user and role = 'editor';
  if not found then raise exception 'Only editors have adjustable access' using errcode = 'P0002'; end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'org.access_changed', 'organization', p_org, jsonb_build_object('organization_id', p_org, 'user_id', p_user, 'permissions', to_jsonb(p_permissions)));
end $$;
revoke execute on function public.set_org_member_permissions(uuid, uuid, text[]) from public, anon;
grant execute on function public.set_org_member_permissions(uuid, uuid, text[]) to authenticated;

drop policy if exists posts_org_perm_ins on public.posts;
create policy posts_org_perm_ins on public.posts as restrictive for insert to authenticated
  with check (organization_id is null or public.org_can(organization_id, 'publish'));
drop policy if exists events_org_perm_ins on public.events;
create policy events_org_perm_ins on public.events as restrictive for insert to authenticated
  with check (organization_id is null or public.org_can(organization_id, 'events'));
drop policy if exists events_org_perm_upd on public.events;
create policy events_org_perm_upd on public.events as restrictive for update to authenticated
  using (organization_id is null or host = (select auth.uid()) or public.org_can(organization_id, 'events'))
  with check (organization_id is null or host = (select auth.uid()) or public.org_can(organization_id, 'events'));
drop policy if exists media_assets_org_perm on public.media_assets;
create policy media_assets_org_perm on public.media_assets as restrictive for insert to authenticated
  with check (organization_id is null or public.org_can(organization_id, 'media') or public.org_can(organization_id, 'commerce'));
create or replace function public.can_manage_event(eid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.events e where e.id = eid
    and (e.host = auth.uid() or (e.organization_id is not null and public.org_can(e.organization_id, 'events'))));
$$;

-- ---------------------------------------------------------------- 2. profile
alter table public.organizations add column if not exists category text;
alter table public.organizations add column if not exists capabilities text[];
alter table public.organizations add column if not exists primary_tab text;
alter table public.organizations drop constraint if exists organizations_category_len;
alter table public.organizations add constraint organizations_category_len check (category is null or char_length(category) <= 60);
alter table public.organizations drop constraint if exists organizations_capabilities_known;
alter table public.organizations add constraint organizations_capabilities_known
  check (capabilities is null or capabilities <@ array['products','digital','services','reservations','events']);
alter table public.organizations drop constraint if exists organizations_primary_tab_known;
alter table public.organizations add constraint organizations_primary_tab_known check (primary_tab is null or primary_tab in ('world','content','showcase','events'));
grant update (category, capabilities, primary_tab) on public.organizations to authenticated;

-- ---------------------------------------------------------------- 3. commerce
create table if not exists public.org_listings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('physical','digital','artwork','service','reservation')),
  title text not null check (char_length(btrim(title)) between 2 and 120),
  description text not null default '' check (char_length(description) <= 3000),
  price_cents integer check (price_cents is null or price_cents = 0 or price_cents between 500 and 10000000),
  images text[] not null default '{}' check (cardinality(images) <= 8),
  stock integer check (stock is null or stock between 0 and 100000),
  delivery_note text not null default '' check (char_length(delivery_note) <= 500),
  status text not null default 'draft' check (status in ('draft','pending','published','archived')),
  featured boolean not null default false,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  removed_at timestamptz
);
create index if not exists org_listings_org_idx on public.org_listings (organization_id, status);
create index if not exists org_listings_published_idx on public.org_listings (published_at desc) where status = 'published' and removed_at is null;

create table if not exists public.org_listing_files (
  id uuid primary key default gen_random_uuid(),
  listing_id uuid not null references public.org_listings(id) on delete cascade,
  path text not null check (path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'),
  name text not null check (char_length(name) between 1 and 200),
  bytes bigint not null default 0 check (bytes >= 0),
  created_at timestamptz not null default now(),
  unique (listing_id, path)
);

create table if not exists public.org_collections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 80),
  description text not null default '' check (char_length(description) <= 500),
  status text not null default 'draft' check (status in ('draft','published','archived')),
  created_at timestamptz not null default now()
);
create index if not exists org_collections_org_idx on public.org_collections (organization_id);
create table if not exists public.org_collection_items (
  collection_id uuid not null references public.org_collections(id) on delete cascade,
  listing_id uuid not null references public.org_listings(id) on delete cascade,
  position integer not null default 0,
  primary key (collection_id, listing_id)
);

-- Pictures must be the uploader's own upload, or a file from this organisation's library; publishing needs 'publish'.
create or replace function public.listing_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); p text;
begin
  new.updated_at := now();
  if me is not null then
    foreach p in array new.images loop
      if tg_op = 'UPDATE' and p = any(old.images) then continue; end if;
      if p not like me::text || '/%' and not exists (select 1 from public.media_assets a where a.organization_id = new.organization_id and a.path = p) then
        raise exception 'Upload the picture yourself, or pick it from your media library' using errcode = '42501';
      end if;
    end loop;
    if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') and not public.org_can(new.organization_id, 'publish') then
      raise exception 'Someone with publishing access has to approve this' using errcode = '42501';
    end if;
  end if;
  if new.status = 'published' and new.published_at is null then new.published_at := now(); end if;
  return new;
end $$;
drop trigger if exists listing_guard on public.org_listings;
create trigger listing_guard before insert or update on public.org_listings for each row execute function public.listing_guard();

-- A file sold to buyers must be one the person adding it uploaded: never somebody else's chat file.
create or replace function public.listing_file_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.path not like auth.uid()::text || '/%' then
    raise exception 'Upload the file yourself first' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists listing_file_guard on public.org_listing_files;
create trigger listing_file_guard before insert or update on public.org_listing_files for each row execute function public.listing_file_guard();

alter table public.platform_config add column if not exists shop_checkout_enabled boolean not null default false;

create table if not exists public.shop_orders (
  id uuid primary key default gen_random_uuid(),
  buyer uuid not null references public.profiles(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  listing_id uuid not null references public.org_listings(id) on delete restrict,
  title text not null,
  kind text not null,
  qty integer not null check (qty between 1 and 20),
  unit_price_cents integer not null,
  subtotal_cents bigint not null,
  fee_cents bigint not null default 0,
  fee_vat_cents bigint not null default 0,
  total_cents bigint not null,
  provider text,
  provider_ref text,
  status text not null default 'pending' check (status in ('pending','paid','failed','cancelled','expired','refunded')),
  fulfilment text not null default 'new' check (fulfilment in ('new','confirmed','shipped','delivered','completed')),
  contact jsonb not null default '{}'::jsonb check (pg_column_size(contact) < 2048),
  ip_hash text,
  idempotency_key text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  delivered_at timestamptz,
  completed_at timestamptz,
  refund_requested_at timestamptz,
  refund_reason text check (refund_reason is null or char_length(refund_reason) <= 500),
  unique (buyer, idempotency_key)
);
create index if not exists shop_orders_org_idx on public.shop_orders (organization_id, created_at desc);
create index if not exists shop_orders_buyer_idx on public.shop_orders (buyer, created_at desc);
create index if not exists shop_orders_listing_idx on public.shop_orders (listing_id);
alter table public.ledger_entries add column if not exists shop_order_id uuid references public.shop_orders(id) on delete restrict;
create index if not exists ledger_shop_order_idx on public.ledger_entries (shop_order_id) where shop_order_id is not null;

alter table public.org_listings enable row level security;
alter table public.org_listing_files enable row level security;
alter table public.org_collections enable row level security;
alter table public.org_collection_items enable row level security;
alter table public.shop_orders enable row level security;

drop policy if exists listings_read on public.org_listings;
create policy listings_read on public.org_listings for select to authenticated
  using ((status = 'published' and removed_at is null) or public.org_role(organization_id) is not null
         or exists (select 1 from public.shop_orders o where o.listing_id = org_listings.id and o.buyer = (select auth.uid())));
drop policy if exists listings_insert on public.org_listings;
create policy listings_insert on public.org_listings for insert to authenticated
  with check (public.org_can(organization_id, 'commerce') and created_by = (select auth.uid()) and removed_at is null);
drop policy if exists listings_update on public.org_listings;
create policy listings_update on public.org_listings for update to authenticated
  using (public.org_can(organization_id, 'commerce') or public.org_can(organization_id, 'publish'))
  with check (public.org_can(organization_id, 'commerce') or public.org_can(organization_id, 'publish'));
drop policy if exists listings_delete on public.org_listings;
create policy listings_delete on public.org_listings for delete to authenticated using (public.org_can(organization_id, 'commerce'));

drop policy if exists listing_files_read on public.org_listing_files;
create policy listing_files_read on public.org_listing_files for select to authenticated
  using (exists (select 1 from public.org_listings l where l.id = listing_id and public.org_can(l.organization_id, 'commerce'))
         or exists (select 1 from public.shop_orders o where o.listing_id = org_listing_files.listing_id and o.buyer = (select auth.uid()) and o.status = 'paid'));
drop policy if exists listing_files_write on public.org_listing_files;
create policy listing_files_write on public.org_listing_files for insert to authenticated
  with check (exists (select 1 from public.org_listings l where l.id = listing_id and public.org_can(l.organization_id, 'commerce')));
drop policy if exists listing_files_delete on public.org_listing_files;
create policy listing_files_delete on public.org_listing_files for delete to authenticated
  using (exists (select 1 from public.org_listings l where l.id = listing_id and public.org_can(l.organization_id, 'commerce')));

drop policy if exists collections_read on public.org_collections;
create policy collections_read on public.org_collections for select to authenticated
  using (status = 'published' or public.org_role(organization_id) is not null);
drop policy if exists collections_write on public.org_collections;
create policy collections_write on public.org_collections for all to authenticated
  using (public.org_can(organization_id, 'commerce')) with check (public.org_can(organization_id, 'commerce'));
drop policy if exists collection_items_read on public.org_collection_items;
create policy collection_items_read on public.org_collection_items for select to authenticated
  using (exists (select 1 from public.org_collections c where c.id = collection_id));
drop policy if exists collection_items_write on public.org_collection_items;
create policy collection_items_write on public.org_collection_items for all to authenticated
  using (exists (select 1 from public.org_collections c where c.id = collection_id and public.org_can(c.organization_id, 'commerce')))
  with check (exists (select 1 from public.org_collections c join public.org_listings l on l.id = listing_id and l.organization_id = c.organization_id
                       where c.id = collection_id and public.org_can(c.organization_id, 'commerce')));

-- Orders: the buyer and the organisation's commerce team. Money and state change only through the functions below.
drop policy if exists shop_orders_read on public.shop_orders;
create policy shop_orders_read on public.shop_orders for select to authenticated
  using (buyer = (select auth.uid()) or public.org_can(organization_id, 'commerce') or public.is_admin());

revoke all on public.org_listings, public.org_listing_files, public.org_collections, public.org_collection_items, public.shop_orders from anon, authenticated;
grant select on public.org_listings, public.org_listing_files, public.org_collections, public.org_collection_items to authenticated;
grant insert (organization_id, kind, title, description, price_cents, images, stock, delivery_note, status, featured, created_by) on public.org_listings to authenticated;
grant update (kind, title, description, price_cents, images, stock, delivery_note, status, featured) on public.org_listings to authenticated;
grant delete on public.org_listings, public.org_listing_files, public.org_collections, public.org_collection_items to authenticated;
grant insert (listing_id, path, name, bytes) on public.org_listing_files to authenticated;
grant insert (organization_id, title, description, status) on public.org_collections to authenticated;
grant update (title, description, status) on public.org_collections to authenticated;
grant insert (collection_id, listing_id, position), update (position) on public.org_collection_items to authenticated;
-- ip_hash is for abuse limits only and is never readable by members.
grant select (id, buyer, organization_id, listing_id, title, kind, qty, unit_price_cents, subtotal_cents, fee_cents, fee_vat_cents, total_cents, provider, status, fulfilment, contact, idempotency_key, expires_at, created_at, paid_at, delivered_at, completed_at, refund_requested_at, refund_reason) on public.shop_orders to authenticated;

create or replace function public.shop_units_taken(p_listing uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(qty), 0) from public.shop_orders where listing_id = p_listing and (status = 'paid' or (status = 'pending' and expires_at > now()));
$$;
revoke execute on function public.shop_units_taken(uuid) from public, anon;
grant execute on function public.shop_units_taken(uuid) to authenticated;

create or replace function public.shop_state() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('checkout', c.shop_checkout_enabled, 'fee_bps', c.fee_bps, 'fee_fixed_cents', c.fee_fixed_cents) from public.platform_config c where c.id;
$$;
grant execute on function public.shop_state() to authenticated;

create or replace function public.admin_set_shop_checkout(p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.platform_config set shop_checkout_enabled = coalesce(p_enabled, false) where id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'config.shop_checkout', 'config', null, jsonb_build_object('enabled', coalesce(p_enabled, false)));
end $$;
revoke execute on function public.admin_set_shop_checkout(boolean) from public, anon;
grant execute on function public.admin_set_shop_checkout(boolean) to authenticated;

create or replace function public.shop_paid(p_order uuid, p_provider text, p_ref text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order for update;
  if not found then raise exception 'order not found'; end if;
  if o.status in ('paid','refunded') then return; end if;
  if o.status not in ('pending','expired','cancelled','failed') then raise exception 'order is %', o.status; end if;
  update public.shop_orders set status = 'paid', provider = p_provider, provider_ref = p_ref, paid_at = now() where id = o.id;
  if o.total_cents > 0 then
    insert into public.ledger_entries (organization_id, shop_order_id, kind, amount_cents, note) values (o.organization_id, o.id, 'sale', o.subtotal_cents, 'Shop sale: ' || o.title);
    perform public.post_journal('sale', 'shop-sale:' || o.id, '{}'::jsonb, jsonb_build_array(
      jsonb_build_object('account', 'platform_cash', 'amount', o.total_cents),
      jsonb_build_object('account', 'organizer_payable', 'amount', -o.subtotal_cents, 'org', o.organization_id),
      jsonb_build_object('account', 'buyer_fee_revenue', 'amount', -(o.fee_cents - o.fee_vat_cents)),
      jsonb_build_object('account', 'vat_payable', 'amount', -o.fee_vat_cents)), 'Shop order ' || o.id);
  end if;
  perform public.notify_org(o.organization_id, 'orders', 'org_order', o.buyer, 'organization', o.organization_id, 'so:' || o.id, true);
end $$;
revoke execute on function public.shop_paid(uuid, text, text) from public, anon, authenticated;

create or replace function public.create_shop_order(p_listing uuid, p_qty integer, p_provider text, p_idem text, p_contact jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); l public.org_listings; cfg public.platform_config; o public.shop_orders;
        sub bigint; fee bigint := 0; vat bigint := 0; c jsonb;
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
  insert into public.shop_orders (buyer, organization_id, listing_id, title, kind, qty, unit_price_cents, subtotal_cents, fee_cents, fee_vat_cents, total_cents, provider, contact, idempotency_key, expires_at)
  values (uid, l.organization_id, l.id, l.title, l.kind, p_qty, l.price_cents, sub, fee, vat, sub + fee, case when sub = 0 then 'free' else p_provider end, c, p_idem,
          now() + make_interval(mins => cfg.hold_minutes))
  returning * into o;
  if o.total_cents = 0 then perform public.shop_paid(o.id, 'free', null); select * into o from public.shop_orders where id = o.id; end if;
  return jsonb_build_object('id', o.id, 'status', o.status, 'total_cents', o.total_cents);
end $$;
revoke execute on function public.create_shop_order(uuid, integer, text, text, jsonb) from public, anon;
grant execute on function public.create_shop_order(uuid, integer, text, text, jsonb) to authenticated;

-- Payment notification handlers (service role only).
create or replace function public.fulfill_shop_order(p_order uuid, p_provider text, p_ref text, p_amount_cents bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order;
  if not found then raise exception 'order not found'; end if;
  if o.total_cents <> p_amount_cents then raise exception 'amount mismatch'; end if;
  if o.provider is distinct from p_provider then raise exception 'provider mismatch'; end if;
  perform public.shop_paid(p_order, p_provider, p_ref);
end $$;
create or replace function public.close_shop_order(p_order uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('failed','cancelled','expired') then raise exception 'bad status'; end if;
  update public.shop_orders set status = p_status where id = p_order and status = 'pending';
end $$;
revoke execute on function public.fulfill_shop_order(uuid, text, text, bigint), public.close_shop_order(uuid, text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.fulfill_shop_order(uuid, text, text, bigint), public.close_shop_order(uuid, text) to service_role;
  end if;
end $$;

-- The seller moves an order forward; the buyer confirms it arrived.
create or replace function public.shop_set_fulfilment(p_order uuid, p_state text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order for update;
  if not found or not public.org_can(o.organization_id, 'commerce') then raise exception 'forbidden' using errcode = '42501'; end if;
  if o.status <> 'paid' then raise exception 'Only paid orders can move forward'; end if;
  if p_state not in ('confirmed','shipped','delivered') then raise exception 'Unknown step'; end if;
  if array_position(array['new','confirmed','shipped','delivered','completed'], p_state) <= array_position(array['new','confirmed','shipped','delivered','completed'], o.fulfilment) then
    raise exception 'The order is already past that step';
  end if;
  update public.shop_orders set fulfilment = p_state, delivered_at = case when p_state = 'delivered' then now() else delivered_at end where id = o.id;
  perform public.notify(o.buyer, 'shop_update', null, 'organization', o.organization_id, 'su:' || o.id || ':' || p_state);
end $$;
create or replace function public.shop_confirm_received(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.shop_orders set fulfilment = 'completed', completed_at = now(), delivered_at = coalesce(delivered_at, now())
   where id = p_order and buyer = auth.uid() and status = 'paid' and fulfilment <> 'completed' and refund_requested_at is null;
  if not found then raise exception 'This order can’t be confirmed'; end if;
end $$;
create or replace function public.shop_request_refund(p_order uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.shop_orders;
begin
  select * into o from public.shop_orders where id = p_order for update;
  -- The buyer asks; or the seller says they cannot fulfil it.
  if not found or not (o.buyer = auth.uid() or public.org_can(o.organization_id, 'commerce')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if o.status <> 'paid' or o.total_cents = 0 then raise exception 'There is nothing to refund on this order'; end if;
  if o.buyer = auth.uid() and o.fulfilment = 'completed' then raise exception 'You confirmed this order arrived. Contact support if something is wrong.'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 4 then raise exception 'Say why'; end if;
  update public.shop_orders set refund_requested_at = coalesce(refund_requested_at, now()), refund_reason = left(btrim(p_reason), 500) where id = o.id;
  perform public.raise_exception_case('shop_refund_requested', 'shop:' || o.id, 'medium', jsonb_build_object('shop_order', o.id, 'cents', o.total_cents));
end $$;
-- Staff: after returning the money through the payment provider, record it.
create or replace function public.admin_refund_shop_order(p_order uuid, p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.shop_orders;
begin
  if not public.is_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_reference, ''))) < 4 then raise exception 'Enter the refund reference'; end if;
  select * into o from public.shop_orders where id = p_order for update;
  if not found or o.status <> 'paid' or o.total_cents = 0 then raise exception 'Only a paid order can be refunded'; end if;
  update public.shop_orders set status = 'refunded' where id = o.id;
  insert into public.ledger_entries (organization_id, shop_order_id, kind, amount_cents, note) values (o.organization_id, o.id, 'refund', -o.subtotal_cents, 'Shop refund ' || left(btrim(p_reference), 120));
  perform public.post_journal('refund', 'shop-refund:' || o.id, '{}'::jsonb, jsonb_build_array(
    jsonb_build_object('account', 'platform_cash', 'amount', -o.total_cents),
    jsonb_build_object('account', 'organizer_payable', 'amount', o.subtotal_cents, 'org', o.organization_id),
    jsonb_build_object('account', 'buyer_fee_revenue', 'amount', o.fee_cents - o.fee_vat_cents),
    jsonb_build_object('account', 'vat_payable', 'amount', o.fee_vat_cents)), 'Shop refund ' || o.id);
  perform public.notify(o.buyer, 'shop_update', null, 'organization', o.organization_id, 'su:' || o.id || ':refunded');
end $$;
revoke execute on function public.shop_set_fulfilment(uuid, text), public.shop_confirm_received(uuid), public.shop_request_refund(uuid, text), public.admin_refund_shop_order(uuid, text) from public, anon;
grant execute on function public.shop_set_fulfilment(uuid, text), public.shop_confirm_received(uuid), public.shop_request_refund(uuid, text), public.admin_refund_shop_order(uuid, text) to authenticated;

-- Shop money that is payable: completed (or delivered and unchallenged) orders past the holding days, plus refunded ones
-- (their sale and refund cancel out).
create or replace function public.shop_settled_cents(p_org uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(l.amount_cents), 0)::bigint
    from public.ledger_entries l join public.shop_orders o on o.id = l.shop_order_id, public.platform_config c
   where c.id and p_org is not null and l.organization_id = p_org and l.kind in ('sale','refund')
     and (o.status = 'refunded'
          or (o.refund_requested_at is null
              and coalesce(o.completed_at, o.delivered_at + interval '7 days') + make_interval(days => c.settlement_hold_days) <= now()));
$$;
revoke execute on function public.shop_settled_cents(uuid) from public, anon, authenticated;

create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;                       -- already done
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;
do $$
declare fn text;
begin
  foreach fn in array array['public.payout_balance(uuid)', 'public.payout_balance_for(uuid,uuid)'] loop
    perform pg_temp.patch(fn::regprocedure, 'and l.booking_id is null and l.stage_pass_id is null and', 'and l.booking_id is null and l.stage_pass_id is null and l.shop_order_id is null and');
    perform pg_temp.patch(fn::regprocedure, 'settled + booked + staged + reductions_t', 'settled + booked + staged + public.shop_settled_cents(p_org) + reductions_t');
  end loop;
end $$;

-- ---------------------------------------------------------------- media: who may open pictures and sold files
select pg_temp.patch('public.media_visible_many(text[])',
  'or exists (select 1 from public.event_lineup l where l.image_path = x)',
  'or exists (select 1 from public.event_lineup l where l.image_path = x)
      or exists (select 1 from public.org_listings ol where x = any(ol.images))');
select pg_temp.patch('public.media_in_use(text)',
  'or exists (select 1 from public.event_lineup l where l.image_path = x)',
  'or exists (select 1 from public.event_lineup l where l.image_path = x)
      or exists (select 1 from public.org_listings ol where x = any(ol.images))
      or exists (select 1 from public.org_listing_files lf where lf.path = x)');
-- Listings can be reported like anything else; staff take one down from the existing reports screen.
do $$
declare t text; c text; d text;
begin
  foreach t in array array['reports', 'moderation_cases'] loop
    select conname, pg_get_constraintdef(oid) into c, d from pg_constraint
     where conrelid = ('public.' || t)::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%entity_type%' limit 1;
    if c is not null and position('''listing''' in d) = 0 then
      execute format('alter table public.%I drop constraint %I', t, c);
      execute format('alter table public.%I add constraint %I %s', t, c, replace(d, 'ARRAY[', 'ARRAY[''listing''::text, '));
    end if;
  end loop;
end $$;
select pg_temp.patch('public.mod_subject(text,uuid)', 'else null end;', 'when ''listing'' then (select created_by from public.org_listings where id = p_id)
    else null end;');
select pg_temp.patch('public.mod_content(text,uuid)', 'else jsonb_build_object(''text'', null)', 'when ''listing'' then (select jsonb_build_object(''text'', l.title || '' — '' || l.description, ''media'',
       coalesce((select jsonb_agg(jsonb_build_object(''path'', i, ''type'', ''image'')) from unnest(l.images) i), ''[]'')) from public.org_listings l where l.id = p_id)
    else jsonb_build_object(''text'', null)');
select pg_temp.patch('public.staff_remove_content(uuid)', 'else raise exception ''this content type cannot be removed from here'';', 'when ''listing'' then update public.org_listings set removed_at = now() where id = r.entity_id;
    else raise exception ''this content type cannot be removed from here'';');

-- Owners and admins can switch the two new kinds of organisation news off.
select pg_temp.patch('public.set_org_notif_prefs(uuid,jsonb)', '(''members'', ''rsvps'', ''follows'', ''campaigns'')', '(''members'', ''rsvps'', ''follows'', ''campaigns'', ''orders'', ''enquiries'')');

drop policy if exists media_select_listings on storage.objects;
create policy media_select_listings on storage.objects for select to authenticated
  using (bucket_id = 'media' and exists (select 1 from public.org_listings ol where objects.name = any(ol.images)));
create or replace function public.attachment_visible(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$', false) and auth.uid() is not null and (
    split_part(p, '/', 1) = auth.uid()::text
    or exists (select 1 from public.messages m where m.file_path = p and public.is_conversation_member(m.conversation_id))
    or exists (select 1 from public.org_listing_files f join public.org_listings l on l.id = f.listing_id
                where f.path = p and (public.org_can(l.organization_id, 'commerce')
                  or exists (select 1 from public.shop_orders o where o.listing_id = l.id and o.buyer = auth.uid() and o.status = 'paid'))));
$$;

-- ---------------------------------------------------------------- 4. enquiries and drafts
create table if not exists public.org_enquiries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  listing_id uuid references public.org_listings(id) on delete set null,
  from_user uuid not null references public.profiles(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 1000),
  preferred_at timestamptz,
  status text not null default 'open' check (status in ('open','answered','confirmed','declined','closed')),
  reply text check (reply is null or char_length(reply) <= 1000),
  replied_by uuid references public.profiles(id) on delete set null,
  replied_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists org_enquiries_org_idx on public.org_enquiries (organization_id, created_at desc);
create index if not exists org_enquiries_from_idx on public.org_enquiries (from_user, created_at desc);
create table if not exists public.org_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  author uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  status text not null default 'draft' check (status in ('draft','pending','published','archived')),
  post_id uuid references public.posts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists org_drafts_org_idx on public.org_drafts (organization_id, updated_at desc);
alter table public.org_enquiries enable row level security;
alter table public.org_drafts enable row level security;
drop policy if exists enquiries_read on public.org_enquiries;
create policy enquiries_read on public.org_enquiries for select to authenticated
  using (from_user = (select auth.uid()) or public.org_can(organization_id, 'audience') or public.org_can(organization_id, 'commerce'));
drop policy if exists drafts_read on public.org_drafts;
create policy drafts_read on public.org_drafts for select to authenticated using (public.org_can(organization_id, 'content') or public.org_can(organization_id, 'publish'));
drop policy if exists drafts_insert on public.org_drafts;
create policy drafts_insert on public.org_drafts for insert to authenticated
  with check (author = (select auth.uid()) and status in ('draft','pending') and public.org_can(organization_id, 'content'));
drop policy if exists drafts_update on public.org_drafts;
create policy drafts_update on public.org_drafts for update to authenticated
  using (status <> 'published' and (author = (select auth.uid()) or public.org_can(organization_id, 'publish')))
  with check (status in ('draft','pending','archived') and public.org_can(organization_id, 'content'));
drop policy if exists drafts_delete on public.org_drafts;
create policy drafts_delete on public.org_drafts for delete to authenticated using (author = (select auth.uid()) or public.org_can(organization_id, 'publish'));
revoke all on public.org_enquiries, public.org_drafts from anon, authenticated;
grant select on public.org_enquiries, public.org_drafts to authenticated;
grant insert (organization_id, author, body, status), update (body, status), delete on public.org_drafts to authenticated;

create or replace function public.publish_org_draft(p_draft uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d public.org_drafts; pid uuid;
begin
  select * into d from public.org_drafts where id = p_draft for update;
  if not found or not public.org_can(d.organization_id, 'publish') then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.status = 'published' then return d.post_id; end if;
  insert into public.posts (author, body, visibility, organization_id) values (auth.uid(), d.body, 'public', d.organization_id) returning id into pid;
  update public.org_drafts set status = 'published', post_id = pid, updated_at = now() where id = d.id;
  return pid;
end $$;
revoke execute on function public.publish_org_draft(uuid) from public, anon;
grant execute on function public.publish_org_draft(uuid) to authenticated;

create or replace function public.submit_enquiry(p_org uuid, p_message text, p_listing uuid default null, p_preferred timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); eid uuid;
begin
  if uid is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  if char_length(btrim(coalesce(p_message, ''))) not between 1 and 1000 then raise exception 'Write a message (up to 1000 characters)'; end if;
  if not exists (select 1 from public.organizations where id = p_org) then raise exception 'That page is not available'; end if;
  if public.org_role(p_org) is not null then raise exception 'This is your own organisation'; end if;
  if p_listing is not null and not exists (select 1 from public.org_listings where id = p_listing and organization_id = p_org and status = 'published' and removed_at is null) then raise exception 'This is not available'; end if;
  if p_preferred is not null and p_preferred < now() then raise exception 'Choose a time that is still to come'; end if;
  if (select count(*) from public.org_enquiries where from_user = uid and created_at > now() - interval '1 day') >= 10 then raise exception 'You’ve sent a lot of messages today. Try again tomorrow.'; end if;
  insert into public.org_enquiries (organization_id, listing_id, from_user, message, preferred_at) values (p_org, p_listing, uid, btrim(p_message), p_preferred) returning id into eid;
  perform public.notify_org(p_org, 'enquiries', 'org_enquiry', uid, 'organization', p_org, 'en:' || eid, true);
  return eid;
end $$;
create or replace function public.answer_enquiry(p_id uuid, p_reply text, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.org_enquiries;
begin
  select * into e from public.org_enquiries where id = p_id for update;
  if not found or not (public.org_can(e.organization_id, 'audience') or public.org_can(e.organization_id, 'commerce')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('answered','confirmed','declined','closed') then raise exception 'Unknown status'; end if;
  update public.org_enquiries set reply = coalesce(nullif(left(btrim(coalesce(p_reply, '')), 1000), ''), reply), status = p_status, replied_by = auth.uid(), replied_at = now() where id = e.id;
  perform public.notify(e.from_user, 'enquiry_reply', null, 'organization', e.organization_id, 'er:' || e.id || ':' || p_status);
end $$;
revoke execute on function public.submit_enquiry(uuid, text, uuid, timestamptz), public.answer_enquiry(uuid, text, text) from public, anon;
grant execute on function public.submit_enquiry(uuid, text, uuid, timestamptz), public.answer_enquiry(uuid, text, text) to authenticated;

do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m
    union select unnest(array['org_order','org_enquiry','shop_update','enquiry_reply'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;

-- ---------------------------------------------------------------- 5. views and insights
create table if not exists public.org_views (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  listing_id uuid references public.org_listings(id) on delete cascade,
  viewer uuid not null references public.profiles(id) on delete cascade,
  day date not null default current_date
);
create unique index if not exists org_views_once on public.org_views (organization_id, coalesce(listing_id, '00000000-0000-0000-0000-000000000000'::uuid), viewer, day);
create index if not exists org_views_day_idx on public.org_views (organization_id, day);
alter table public.org_views enable row level security;
revoke all on public.org_views from anon, authenticated;   -- only counted, never listed

create or replace function public.record_org_view(p_org uuid, p_listing uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.org_role(p_org) is not null then return; end if;
  if p_listing is not null and not exists (select 1 from public.org_listings where id = p_listing and organization_id = p_org) then return; end if;
  insert into public.org_views (organization_id, listing_id, viewer) values (p_org, p_listing, auth.uid()) on conflict do nothing;
exception when foreign_key_violation then null;
end $$;
revoke execute on function public.record_org_view(uuid, uuid) from public, anon;
grant execute on function public.record_org_view(uuid, uuid) to authenticated;

create or replace function public.org_insights(p_org uuid, p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz; r jsonb;
begin
  if not public.org_can(p_org, 'insights') then raise exception 'You don’t have access to insights' using errcode = '42501'; end if;
  since := now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365));
  r := jsonb_build_object(
    'page_views', (select count(*) from public.org_views v where v.organization_id = p_org and v.listing_id is null and v.day >= since::date),
    'listing_views', (select count(*) from public.org_views v where v.organization_id = p_org and v.listing_id is not null and v.day >= since::date),
    'followers', (select count(*) from public.follows f where f.target_type = 'organization' and f.target_id = p_org),
    'new_followers', (select count(*) from public.follows f where f.target_type = 'organization' and f.target_id = p_org and f.created_at >= since),
    'posts', (select count(*) from public.posts p where p.organization_id = p_org and p.created_at >= since),
    'reactions', (select count(*) from public.reactions x join public.posts p on p.id = x.post_id where p.organization_id = p_org and x.created_at >= since),
    'comments', (select count(*) from public.comments x join public.posts p on p.id = x.post_id where p.organization_id = p_org and x.created_at >= since),
    'enquiries', (select count(*) from public.org_enquiries e where e.organization_id = p_org and e.created_at >= since),
    'orders', (select count(*) from public.shop_orders o where o.organization_id = p_org and o.status = 'paid' and o.paid_at >= since),
    'rsvps', (select count(*) from public.event_rsvps x join public.events e on e.id = x.event_id where e.organization_id = p_org and x.status = 'going' and x.updated_at >= since),
    'listings_live', (select count(*) from public.org_listings l where l.organization_id = p_org and l.status = 'published' and l.removed_at is null),
    'top_listings', coalesce((select jsonb_agg(t) from (
        select l.id, l.title,
               (select count(*) from public.org_views v where v.listing_id = l.id and v.day >= since::date) as views,
               (select count(*) from public.org_enquiries e where e.listing_id = l.id and e.created_at >= since) as enquiries,
               (select coalesce(sum(o.qty), 0) from public.shop_orders o where o.listing_id = l.id and o.status = 'paid' and o.paid_at >= since) as sold
          from public.org_listings l where l.organization_id = p_org and l.status = 'published'
         order by 3 desc, 5 desc, 4 desc limit 5) t), '[]'::jsonb));
  if public.org_can(p_org, 'finance') then
    r := r || jsonb_build_object('sales_cents', (select coalesce(sum(o.subtotal_cents), 0) from public.shop_orders o where o.organization_id = p_org and o.status = 'paid' and o.paid_at >= since));
  end if;
  return r;
end $$;
revoke execute on function public.org_insights(uuid, integer) from public, anon;
grant execute on function public.org_insights(uuid, integer) to authenticated;

-- What needs someone, only for what the caller may act on.
create or replace function public.org_attention(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb := '{}'::jsonb;
begin
  if public.org_role(p_org) is null then raise exception 'Only members can see this' using errcode = '42501'; end if;
  if public.org_can(p_org, 'commerce') then
    r := r || jsonb_build_object(
      'orders_new', (select count(*) from public.shop_orders where organization_id = p_org and status = 'paid' and fulfilment = 'new' and refund_requested_at is null),
      'refunds_asked', (select count(*) from public.shop_orders where organization_id = p_org and status = 'paid' and refund_requested_at is not null),
      'listings_incomplete', (select count(*) from public.org_listings where organization_id = p_org and status = 'published' and (cardinality(images) = 0 or description = '')),
      'sold_out', (select count(*) from public.org_listings l where l.organization_id = p_org and l.status = 'published' and l.stock is not null and public.shop_units_taken(l.id) >= l.stock));
  end if;
  if public.org_can(p_org, 'publish') then
    r := r || jsonb_build_object(
      'drafts_pending', (select count(*) from public.org_drafts where organization_id = p_org and status = 'pending'),
      'listings_pending', (select count(*) from public.org_listings where organization_id = p_org and status = 'pending'));
  end if;
  if public.org_can(p_org, 'audience') or public.org_can(p_org, 'commerce') then
    r := r || jsonb_build_object('enquiries_open', (select count(*) from public.org_enquiries where organization_id = p_org and status = 'open'));
  end if;
  if public.org_can(p_org, 'events') then
    r := r || jsonb_build_object('events_incomplete', (select count(*) from public.events where organization_id = p_org and status = 'active' and starts_at >= now()
                                  and (cover_path is null or (format <> 'online' and coalesce(venue, '') = ''))));
  end if;
  return r;
end $$;
revoke execute on function public.org_attention(uuid) from public, anon;
grant execute on function public.org_attention(uuid) to authenticated;

create or replace function public.org_recent(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if public.org_role(p_org) is null then raise exception 'Only members can see this' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(x order by x.at desc), '[]'::jsonb) into r from (
    (select 'order' as kind, o.paid_at as at, o.title as what, p.username as who from public.shop_orders o join public.profiles p on p.id = o.buyer
      where o.organization_id = p_org and o.status = 'paid' and public.org_can(p_org, 'commerce') order by o.paid_at desc limit 8)
    union all
    (select 'enquiry', e.created_at, left(e.message, 80), p.username from public.org_enquiries e join public.profiles p on p.id = e.from_user
      where e.organization_id = p_org and (public.org_can(p_org, 'audience') or public.org_can(p_org, 'commerce')) order by e.created_at desc limit 8)
    union all
    (select 'follower', f.created_at, null, p.username from public.follows f join public.profiles p on p.id = f.follower
      where f.target_type = 'organization' and f.target_id = p_org and public.org_can(p_org, 'audience') order by f.created_at desc limit 8)
    union all
    (select 'rsvp', x.updated_at, e.title, p.username from public.event_rsvps x join public.events e on e.id = x.event_id join public.profiles p on p.id = x.user_id
      where e.organization_id = p_org and x.status = 'going' and public.org_can(p_org, 'events') order by x.updated_at desc limit 8)
    order by 2 desc limit 15) x;
  return r;
end $$;
revoke execute on function public.org_recent(uuid) from public, anon;
grant execute on function public.org_recent(uuid) to authenticated;
