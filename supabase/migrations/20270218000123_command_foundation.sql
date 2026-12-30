-- Command centre, part 1: roles and permissions, protected audit records, configuration registry with versions,
-- targeted feature flags and two-person approval. Everything extends what exists: `staff` stays the record of
-- administrators and moderators, `audit_log` stays the audit trail, settings stay in the tables that already hold them.

-- ------------------------------------------------------------------ settings that had no table yet
create table if not exists public.app_settings (
  key text primary key check (key ~ '^[a-z_]+\.[a-z_0-9]+$'),
  value jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
insert into public.app_settings (key, value) values
  ('security.require_mfa', 'false'), ('security.reauth_hours', '0'), ('security.dual_approval', '"auto"'),
  ('security.grant_review_days', '90'),
  ('limits.posts_per_10min', '20'), ('limits.comments_per_5min', '30'), ('limits.messages_per_min', '60'),
  ('live.max_viewers', '2000'), ('finance.usd_zar_rate', '0'), ('support.reply_target_hours', '24'),
  ('comms.max_recipients', '50000')
on conflict (key) do nothing;

create or replace function public.setting_int(p_key text, p_default integer) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::numeric::integer from public.app_settings where key = p_key), p_default)
$$;
create or replace function public.setting_text(p_key text, p_default text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select value #>> '{}' from public.app_settings where key = p_key), p_default)
$$;
revoke all on function public.setting_int(text, integer), public.setting_text(text, text) from public, anon, authenticated;

-- ------------------------------------------------------------------ roles and permissions
create table if not exists public.admin_roles (key text primary key, name text not null, description text not null, sort integer not null default 0);
create table if not exists public.admin_permissions (key text primary key, area text not null, name text not null, sensitive boolean not null default false);
create table if not exists public.admin_role_permissions (
  role_key text not null references public.admin_roles(key) on delete cascade,
  permission_key text not null references public.admin_permissions(key) on delete cascade,
  primary key (role_key, permission_key));
create table if not exists public.admin_role_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role_key text not null references public.admin_roles(key),
  reason text not null default '' check (char_length(reason) <= 500),
  emergency boolean not null default false,
  granted_by uuid, granted_at timestamptz not null default now(), expires_at timestamptz,
  revoked_at timestamptz, revoked_by uuid);
create unique index if not exists admin_role_grants_live on public.admin_role_grants (user_id, role_key) where revoked_at is null;
alter table public.admin_roles enable row level security; alter table public.admin_permissions enable row level security;
alter table public.admin_role_permissions enable row level security; alter table public.admin_role_grants enable row level security;
revoke all on public.admin_roles, public.admin_permissions, public.admin_role_permissions, public.admin_role_grants from anon, authenticated;

insert into public.admin_permissions (key, area, name, sensitive) values
  ('overview.view', 'overview', 'See the executive overview', false),
  ('analytics.view', 'analytics', 'See platform analytics', false),
  ('users.view', 'users', 'Search and open accounts (contact details masked)', false),
  ('users.private', 'users', 'Reveal contact details and sign-in history', true),
  ('users.restrict', 'users', 'Warn, limit, suspend and reinstate accounts', true),
  ('users.recover', 'users', 'Start account recovery and end sessions', true),
  ('finance.view', 'finance', 'See revenue, orders, refunds and payouts', false),
  ('finance.manage', 'finance', 'Decide refunds, chargebacks, payouts and fees', true),
  ('costs.view', 'finance', 'See provider spend and budgets', false),
  ('costs.manage', 'finance', 'Record costs, prices and budgets', false),
  ('infra.view', 'infrastructure', 'See providers, health and usage', false),
  ('infra.manage', 'infrastructure', 'Change provider records and run checks', false),
  ('ai.view', 'ai', 'See AI usage', false),
  ('ai.manage', 'ai', 'Change AI switches, models and limits', true),
  ('events.view', 'events', 'See events, tickets and scanning', false),
  ('events.manage', 'events', 'Decide sales reviews and event risk', true),
  ('content.view', 'content', 'See moderation queues', false),
  ('content.manage', 'content', 'Moderate content', false),
  ('partners.view', 'partners', 'See artists, organisations and the marketplace', false),
  ('partners.manage', 'partners', 'Verify identities, resolve bookings, feature content', false),
  ('comms.view', 'comms', 'See campaigns and delivery', false),
  ('comms.manage', 'comms', 'Write templates and send campaigns', true),
  ('support.view', 'support', 'See support cases', false),
  ('support.manage', 'support', 'Answer and resolve support cases', false),
  ('security.view', 'security', 'See staff access and security events', false),
  ('security.manage', 'security', 'Grant and revoke staff roles', true),
  ('config.view', 'config', 'See configuration and flags', false),
  ('config.manage', 'config', 'Change configuration', true),
  ('flags.manage', 'config', 'Change feature flags', true),
  ('engineering.view', 'engineering', 'See system health', false),
  ('engineering.manage', 'engineering', 'Handle alerts and incidents', false),
  ('workforce.view', 'workforce', 'See the workforce register', false),
  ('workforce.manage', 'workforce', 'Edit the workforce register', false),
  ('reports.view', 'reports', 'Run reports', false),
  ('reports.export', 'reports', 'Export reports', true),
  ('audit.view', 'audit', 'Read the audit log', false),
  ('compliance.manage', 'audit', 'Change retention and legal holds', true),
  ('approvals.decide', 'security', 'Approve another administrator''s sensitive action', true)
on conflict (key) do update set area = excluded.area, name = excluded.name, sensitive = excluded.sensitive;

insert into public.admin_roles (key, name, description, sort) values
  ('super_admin', 'Super Administrator', 'Every permission. Kept in the staff table as "admin".', 1),
  ('executive', 'Executive Administrator', 'Sees every area and approves sensitive actions; changes little directly.', 2),
  ('finance', 'Finance Administrator', 'Revenue, payouts, refunds, provider costs and budgets.', 3),
  ('operations', 'Operations Administrator', 'Day-to-day running: accounts, events, partners, support, messages.', 4),
  ('infrastructure', 'Infrastructure Administrator', 'Providers, health, alerts, incidents, configuration and flags.', 5),
  ('ai_operations', 'AI Operations Administrator', 'AI switches, models, limits and spend.', 6),
  ('trust_safety', 'Trust and Safety Administrator', 'Moderation, reports, appeals and account restrictions. Kept in the staff table as "moderator".', 7),
  ('support', 'Customer Support Administrator', 'Support cases and account lookup.', 8),
  ('event_operations', 'Event Operations Administrator', 'Events, ticket sales reviews, scanning and event risk.', 9),
  ('analyst', 'Analyst', 'Analytics and reports, no personal details.', 10),
  ('auditor', 'Read-only Auditor', 'Reads every area and the audit log. Changes nothing.', 11),
  ('dispute_reviewer', 'Booking Dispute Reviewer', 'Independent reviewer of protected booking disputes. Kept in the staff table.', 12),
  ('emergency', 'Emergency access', 'Every permission except changing roles, for one hour. Tells every Super Administrator.', 13)
on conflict (key) do update set name = excluded.name, description = excluded.description, sort = excluded.sort;

insert into public.admin_role_permissions (role_key, permission_key)
select r.k, p.key from public.admin_permissions p join (values
  ('super_admin', '.*'), ('emergency', '^(?!security\.manage|approvals\.).*'),
  ('auditor', '\.view$'), ('executive', '(\.view$|^reports\.|^approvals\.)'),
  ('finance', '^(overview\.view|analytics\.view|finance\..*|costs\..*|reports\..*|events\.view|partners\.view)$'),
  ('operations', '^(overview\.view|analytics\.view|users\.(view|restrict|recover)|events\..*|partners\..*|content\.view|comms\..*|support\..*|reports\.view|workforce\.view)$'),
  ('infrastructure', '^(overview\.view|infra\..*|engineering\..*|config\..*|flags\..*|costs\.view|ai\.view)$'),
  ('ai_operations', '^(overview\.view|ai\..*|costs\.view|engineering\.view)$'),
  ('trust_safety', '^(content\..*|users\.view|support\.view)$'), ('dispute_reviewer', '^partners\.view$'),
  ('support', '^(users\.(view|recover)|support\..*)$'),
  ('event_operations', '^(overview\.view|events\..*|partners\.view|support\.view)$'),
  ('analyst', '^(overview\.view|analytics\.view|reports\.view)$')) r(k, re) on p.key ~ r.re
on conflict do nothing;

create or replace function public.admin_claims() returns jsonb language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;
/** Session rules for staff: a second factor when the policy asks for one, and a recent enough sign-in. */
create or replace function public.admin_session_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select (public.setting_text('security.require_mfa', 'false') <> 'true' or coalesce(public.admin_claims() ->> 'aal', '') = 'aal2')   -- never null: callers write "if not is_admin()"
     and (public.setting_int('security.reauth_hours', 0) <= 0
          or coalesce((select max((a ->> 'timestamp')::numeric) from jsonb_array_elements(
                 case when jsonb_typeof(public.admin_claims() -> 'amr') = 'array' then public.admin_claims() -> 'amr' else '[]'::jsonb end) a
                where jsonb_typeof(a) = 'object'), 0)
             > extract(epoch from now()) - 3600 * public.setting_int('security.reauth_hours', 0))
$$;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and role = 'admin') and public.admin_session_ok()
$$;
create or replace function public.is_staff() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid()) and public.admin_session_ok()
$$;
/** The roles a person holds now. staff is the record for the first two; everything else is a grant. */
create or replace function public.admin_roles_of(p_user uuid) returns setof text
language sql stable security definer set search_path = '' as $$
  select case s.role when 'admin' then 'super_admin' when 'moderator' then 'trust_safety' else s.role end from public.staff s where s.user_id = p_user
  union
  select g.role_key from public.admin_role_grants g where g.user_id = p_user and g.revoked_at is null
     and (g.expires_at is null or g.expires_at > now()) and g.role_key not in ('super_admin', 'trust_safety')
$$;
create or replace function public.admin_user_can(p_user uuid, p_permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admin_role_permissions rp where rp.permission_key = p_permission
                  and rp.role_key in (select public.admin_roles_of(p_user)))
$$;
create or replace function public.admin_can(p_permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.admin_user_can(auth.uid(), p_permission) and public.admin_session_ok()
$$;
create or replace function public.admin_require(p_permission text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.admin_can(p_permission) then
    raise exception 'You don''t have permission for this (%).', p_permission using errcode = '42501';
  end if;
end $$;
create or replace function public.admin_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'roles', coalesce((select jsonb_agg(jsonb_build_object('key', r.key, 'name', r.name) order by r.sort) from public.admin_roles r where r.key in (select public.admin_roles_of(auth.uid()))), '[]'),
    'permissions', case when public.admin_session_ok() then coalesce((select jsonb_agg(distinct rp.permission_key) from public.admin_role_permissions rp where rp.role_key in (select public.admin_roles_of(auth.uid()))), '[]') else '[]' end,
    'staff', exists (select 1 from public.staff where user_id = auth.uid()),
    'session_ok', public.admin_session_ok(),
    'mfa_required', public.setting_text('security.require_mfa', 'false') = 'true',
    'reauth_hours', public.setting_int('security.reauth_hours', 0),
    'aal', coalesce(public.admin_claims() ->> 'aal', 'aal1'),
    'emergency_until', (select max(expires_at) from public.admin_role_grants where user_id = auth.uid() and role_key = 'emergency' and revoked_at is null and expires_at > now()))
$$;

/** Whether to show the way into the administration. Nothing else is decided by it. */
create or replace function public.has_admin_access() returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from public.admin_roles_of(auth.uid())) $$;
revoke all on function public.has_admin_access() from public, anon;
grant execute on function public.has_admin_access() to authenticated;

-- ------------------------------------------------------------------ audit records: more detail, and nobody edits them
alter table public.audit_log add column if not exists reason text, add column if not exists prev jsonb, add column if not exists next jsonb,
  add column if not exists permission text, add column if not exists approval_id uuid, add column if not exists session_id text, add column if not exists actor_role text;
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor, created_at desc);
create or replace function public.trg_audit_stamp() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.actor = auth.uid() then
    new.session_id := coalesce(new.session_id, public.admin_claims() ->> 'session_id');
    new.actor_role := coalesce(new.actor_role, (select string_agg(r, ', ') from public.admin_roles_of(new.actor) r));
  end if;
  return new;
end $$;
create or replace function public.trg_audit_protect() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Audit records cannot be changed or removed' using errcode = '42501';
end $$;
drop trigger if exists audit_stamp on public.audit_log;
create trigger audit_stamp before insert on public.audit_log for each row execute function public.trg_audit_stamp();
drop trigger if exists audit_protect on public.audit_log;
create trigger audit_protect before update or delete on public.audit_log for each row execute function public.trg_audit_protect();
drop trigger if exists audit_protect_all on public.audit_log;
create trigger audit_protect_all before truncate on public.audit_log for each statement execute function public.trg_audit_protect();
revoke insert, update, delete, truncate on public.audit_log from anon, authenticated;

create or replace function public.admin_audit(p_action text, p_type text, p_id uuid, p_detail jsonb default '{}', p_prev jsonb default null, p_next jsonb default null,
  p_reason text default null, p_permission text default null, p_approval uuid default null, p_actor uuid default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.audit_log (actor, action, entity_type, entity_id, detail, prev, next, reason, permission, approval_id)
  values (coalesce(p_actor, auth.uid()), p_action, p_type, p_id, coalesce(p_detail, '{}'), p_prev, p_next, left(p_reason, 1000), p_permission, p_approval)
$$;

create or replace function public.admin_audit_search(p_q text default null, p_actor uuid default null, p_from timestamptz default null, p_to timestamptz default null,
  p_before bigint default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('audit.view');
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select a.id, a.created_at, a.action, a.entity_type, a.entity_id, a.detail, a.prev, a.next, a.reason, a.permission, a.approval_id, a.session_id, a.actor_role, a.actor, p.username as actor_name
      from public.audit_log a left join public.profiles p on p.id = a.actor
     where (p_before is null or a.id < p_before) and (p_actor is null or a.actor = p_actor)
       and (p_from is null or a.created_at >= p_from) and (p_to is null or a.created_at < p_to)
       and (coalesce(btrim(p_q), '') = '' or a.action ilike '%' || btrim(p_q) || '%' or a.entity_type ilike btrim(p_q) || '%' or a.entity_id::text = btrim(p_q) or p.username ilike btrim(p_q) || '%')
     order by a.id desc limit least(greatest(p_limit, 1), 200)) x), '[]');
end $$;

-- ------------------------------------------------------------------ approvals (two people for sensitive actions)
create table if not exists public.admin_approvals (
  id uuid primary key default gen_random_uuid(),
  action text not null, permission text not null, target text not null default '', payload jsonb not null default '{}',
  reason text not null default '', status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired', 'cancelled', 'failed')),
  requested_by uuid not null, requested_at timestamptz not null default now(), expires_at timestamptz not null default now() + interval '48 hours',
  decided_by uuid, decided_at timestamptz, note text, result text);
create index if not exists admin_approvals_open on public.admin_approvals (requested_at) where status = 'pending';
alter table public.admin_approvals enable row level security;
revoke all on public.admin_approvals from anon, authenticated;

/** "auto": a second person is needed as soon as a second person who could approve exists. */
create or replace function public.admin_dual_needed(p_permission text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case public.setting_text('security.dual_approval', 'auto') when 'off' then false when 'on' then true else exists (
    select 1 from (select user_id from public.staff union select user_id from public.admin_role_grants where revoked_at is null) u
     where u.user_id is distinct from auth.uid() and public.admin_user_can(u.user_id, 'approvals.decide') and public.admin_user_can(u.user_id, p_permission)) end
$$;

-- ------------------------------------------------------------------ configuration registry
create table if not exists public.config_registry (
  key text primary key, category text not null, label text not null, description text not null,
  type text not null check (type in ('int', 'number', 'bool', 'text', 'enum')),
  min numeric, max numeric, options text[], unit text,
  source text not null check (source in ('app_settings', 'platform_config', 'ai_settings', 'safety_settings', 'rec_config')),
  field text not null,                       -- column, or column.key inside a json column; the setting key for app_settings
  permission text not null default 'config.manage' references public.admin_permissions(key),
  sensitive boolean not null default false, sort integer not null default 0);
create table if not exists public.config_versions (
  id bigint generated always as identity primary key,
  key text not null, version integer not null, prev jsonb, next jsonb, reason text, actor uuid, approval_id uuid, restored_from bigint,
  created_at timestamptz not null default now(), unique (key, version));
alter table public.config_registry enable row level security; alter table public.config_versions enable row level security;
revoke all on public.config_registry, public.config_versions from anon, authenticated;
drop trigger if exists config_versions_protect on public.config_versions;
create trigger config_versions_protect before update or delete on public.config_versions for each row execute function public.trg_audit_protect();

insert into public.config_registry (key, category, label, description, type, min, max, options, unit, source, field, permission, sensitive, sort) values
  ('orders.hold_minutes', 'events', 'Order hold', 'How long tickets stay reserved while someone pays.', 'int', 5, 60, null, 'minutes', 'platform_config', 'hold_minutes', 'config.manage', false, 1),
  ('orders.max_tickets', 'events', 'Tickets per order', 'The most tickets one order can hold.', 'int', 1, 100, null, 'tickets', 'platform_config', 'max_tickets_per_order', 'config.manage', false, 2),
  ('orders.seat_hold_minutes', 'events', 'Seat hold', 'How long a chosen seat stays reserved.', 'int', 2, 60, null, 'minutes', 'platform_config', 'seat_hold_minutes', 'config.manage', false, 3),
  ('orders.require_sales_review', 'events', 'Review before paid sales', 'Paid events need approval before tickets go on sale.', 'bool', null, null, null, null, 'platform_config', 'require_sales_review', 'config.manage', true, 4),
  ('tickets.rotating_qr', 'events', 'Rotating ticket codes', 'Only short-lived codes are accepted at the door.', 'bool', null, null, null, null, 'platform_config', 'require_rotating_qr', 'config.manage', true, 5),
  ('orders.refund_hours', 'events', 'Refund window', 'Buyers can ask for a refund until this long before the event.', 'int', 0, 720, null, 'hours', 'platform_config', 'buyer_refund_hours', 'config.manage', true, 6),
  ('broadcast.delivery_fee_cents', 'events', 'Broadcast delivery charge', 'Taken from the organiser per paid online ticket.', 'int', 0, 5000, null, 'cents', 'platform_config', 'broadcast_settings.delivery_fee_cents', 'config.manage', true, 7),
  ('broadcast.free_viewer_cap', 'events', 'Free viewers at once', 'Per free broadcast. Ticket holders are never limited.', 'int', 0, 100000, null, 'viewers', 'platform_config', 'broadcast_settings.free_viewer_cap', 'config.manage', false, 8),
  ('broadcast.free_minutes_platform', 'events', 'Free viewing a month, all of VYBE', 'The most free broadcast viewing VYBE pays for.', 'int', 0, 100000000, null, 'minutes', 'platform_config', 'broadcast_settings.free_minutes_platform', 'config.manage', true, 9),
  ('broadcast.free_minutes_organiser', 'events', 'Free viewing a month, per organiser', 'Free broadcast viewing one organiser can use.', 'int', 0, 10000000, null, 'minutes', 'platform_config', 'broadcast_settings.free_minutes_organiser', 'config.manage', false, 10),
  ('broadcast.max_replay_days', 'events', 'Longest replay', 'How long a broadcast can stay available.', 'int', 0, 30, null, 'days', 'platform_config', 'broadcast_settings.max_replay_days', 'config.manage', false, 11),
  ('money.settlement_hold_days', 'platform', 'Settlement hold', 'Days after an event before its money can be paid out.', 'int', 0, 60, null, 'days', 'platform_config', 'settlement_hold_days', 'finance.manage', true, 20),
  ('money.payout_min_cents', 'platform', 'Smallest payout', 'Payout requests below this are refused.', 'int', 0, 10000000, null, 'cents', 'platform_config', 'payout_min_cents', 'finance.manage', false, 21),
  ('money.payout_dual_cents', 'platform', 'Two-person payout amount', 'Payouts from this amount need two administrators.', 'int', 0, 1000000000, null, 'cents', 'platform_config', 'payout_dual_control_cents', 'finance.manage', true, 22),
  ('money.payout_cooloff_hours', 'platform', 'New bank details wait', 'Time before new bank details can receive money.', 'int', 0, 720, null, 'hours', 'platform_config', 'payout_account_cooloff_hours', 'finance.manage', true, 23),
  ('money.usd_zar_rate', 'platform', 'Rand per US dollar, for estimates', 'Used only to show dollar estimates in rand. 0 means not set.', 'number', 0, 100, null, 'ZAR', 'app_settings', 'finance.usd_zar_rate', 'finance.manage', false, 24),
  ('shop.checkout', 'marketplace', 'Shop checkout', 'Organisations can take paid shop orders.', 'bool', null, null, null, null, 'platform_config', 'shop_checkout_enabled', 'config.manage', true, 30),
  ('bookings.protected', 'marketplace', 'Protected bookings', 'Artist bookings hold the money until delivery.', 'bool', null, null, null, null, 'platform_config', 'protected_booking_enabled', 'config.manage', true, 31),
  ('bookings.buyer_fee_bps', 'marketplace', 'Artist booking fee', 'Added for the client. 100 = 1%.', 'int', 0, 3000, null, 'basis points', 'platform_config', 'booking_buyer_fee_bps', 'finance.manage', true, 32),
  ('bookings.release_hours', 'marketplace', 'Booking release wait', 'Hours after confirmation before the artist is paid.', 'int', 0, 720, null, 'hours', 'platform_config', 'booking_release_hold_hours', 'finance.manage', true, 33),
  ('limits.posts', 'content', 'Posts per 10 minutes', 'Per person. More are refused.', 'int', 1, 500, null, 'posts', 'app_settings', 'limits.posts_per_10min', 'config.manage', false, 40),
  ('limits.comments', 'content', 'Comments per 5 minutes', 'Per person. More are refused.', 'int', 1, 500, null, 'comments', 'app_settings', 'limits.comments_per_5min', 'config.manage', false, 41),
  ('limits.messages', 'content', 'Messages per minute', 'Per person. More are refused.', 'int', 5, 600, null, 'messages', 'app_settings', 'limits.messages_per_min', 'config.manage', false, 42),
  ('safety.screen_new', 'content', 'Check before publishing', 'New posts and comments wait for the automatic check.', 'bool', null, null, null, null, 'safety_settings', 'screen_new', 'config.manage', true, 43),
  ('safety.media_block', 'content', 'Block score', 'Pictures scoring at or above this are removed.', 'number', 0.5, 1, null, 'score', 'safety_settings', 'media_block', 'config.manage', true, 44),
  ('safety.media_review', 'content', 'Review score', 'Pictures scoring at or above this go to a person.', 'number', 0.1, 1, null, 'score', 'safety_settings', 'media_review', 'config.manage', false, 45),
  ('discovery.rerank', 'discovery', 'Feed ranking', 'How recommended posts are re-ordered.', 'enum', null, null, null, null, 'rec_config', 'rerank', 'config.manage', false, 50),
  ('discovery.explore', 'discovery', 'Exploration share', 'Share of places given to posts still being learned about.', 'int', 0, 50, null, '%', 'rec_config', 'bandit_share', 'config.manage', false, 51),
  ('live.max_viewers', 'social', 'Viewers per live room', 'A new room refuses more people than this. LiveKit bills every connected minute.', 'int', 10, 10000, null, 'people', 'app_settings', 'live.max_viewers', 'config.manage', false, 60),
  ('ai.enabled', 'ai', 'VYBE Intelligence', 'All AI features.', 'bool', null, null, null, null, 'ai_settings', 'enabled', 'ai.manage', false, 70),
  ('ai.daily_cap', 'ai', 'Neurons a day for members', 'With the reserve this cannot pass the 10,000 free Neurons.', 'int', 0, 10000, null, 'Neurons', 'ai_settings', 'daily_cap', 'ai.manage', false, 71),
  ('ai.reserve', 'ai', 'Neurons kept for safety work', 'Report triage and matching.', 'int', 0, 10000, null, 'Neurons', 'ai_settings', 'reserve', 'ai.manage', false, 72),
  ('ai.per_minute', 'ai', 'AI requests a minute', 'Per member.', 'int', 1, 60, null, 'requests', 'ai_settings', 'per_minute', 'ai.manage', false, 73),
  ('ai.free_daily', 'ai', 'AI credits a day', 'Per member.', 'int', 0, 10000, null, 'credits', 'ai_settings', 'free_daily', 'ai.manage', false, 74),
  ('maps.autocomplete', 'infrastructure', 'Place searches a day', 'Google Maps daily ceiling.', 'int', 0, 100000, null, 'calls', 'platform_config', 'maps_daily_caps.autocomplete', 'config.manage', false, 80),
  ('maps.place', 'infrastructure', 'Place details a day', 'Google Maps daily ceiling.', 'int', 0, 100000, null, 'calls', 'platform_config', 'maps_daily_caps.place', 'config.manage', false, 81),
  ('maps.route', 'infrastructure', 'Routes a day', 'Google Maps daily ceiling.', 'int', 0, 100000, null, 'calls', 'platform_config', 'maps_daily_caps.route', 'config.manage', false, 82),
  ('maps.static', 'infrastructure', 'Map pictures a day', 'Google Maps daily ceiling.', 'int', 0, 100000, null, 'calls', 'platform_config', 'maps_daily_caps.static', 'config.manage', false, 83),
  ('security.require_mfa', 'user', 'Second factor for staff', 'Staff need an authenticator code. Turn it on from a session that already used one.', 'bool', null, null, null, null, 'app_settings', 'security.require_mfa', 'security.manage', true, 90),
  ('security.reauth_hours', 'user', 'Staff sign-in lasts', 'Hours before staff must sign in again. 0 = no limit.', 'int', 0, 720, null, 'hours', 'app_settings', 'security.reauth_hours', 'security.manage', true, 91),
  ('security.dual_approval', 'user', 'Two-person approval', 'auto: needed as soon as a second person can approve.', 'enum', null, null, '{auto,on,off}', null, 'app_settings', 'security.dual_approval', 'security.manage', true, 92),
  ('security.grant_review_days', 'user', 'Access review every', 'Staff access older than this without a review is flagged.', 'int', 7, 730, null, 'days', 'app_settings', 'security.grant_review_days', 'security.manage', false, 93),
  ('support.reply_target_hours', 'user', 'Support reply target', 'Cases without a reply after this are overdue.', 'int', 1, 336, null, 'hours', 'app_settings', 'support.reply_target_hours', 'support.manage', false, 94),
  ('comms.max_recipients', 'user', 'Largest campaign', 'A campaign reaching more people is refused.', 'int', 1, 10000000, null, 'people', 'app_settings', 'comms.max_recipients', 'comms.manage', true, 95)
on conflict (key) do update set category = excluded.category, label = excluded.label, description = excluded.description, type = excluded.type, min = excluded.min, max = excluded.max,
  unit = excluded.unit, source = excluded.source, field = excluded.field, permission = excluded.permission, sensitive = excluded.sensitive, sort = excluded.sort,
  options = coalesce(excluded.options, public.config_registry.options);
-- The ranking choices are whatever the table itself allows.
update public.config_registry set options = coalesce((select array_agg(m[1]) from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') m
  where c.conrelid = 'public.rec_config'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) like '%rerank%'), '{off}') where key = 'discovery.rerank';

create or replace function public.config_row(p_source text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if p_source = 'app_settings' then return (select jsonb_object_agg(key, value) from public.app_settings); end if;
  if p_source not in ('platform_config', 'ai_settings', 'safety_settings', 'rec_config') then return null; end if;
  execute format('select to_jsonb(t) from public.%I t limit 1', p_source) into r;
  return r;
end $$;
create or replace function public.config_pick(p_row jsonb, p_source text, p_field text) returns jsonb language sql immutable set search_path = '' as $$
  select case when p_source = 'app_settings' then p_row -> p_field else p_row #> string_to_array(p_field, '.') end
$$;

/** Every change to a registered setting becomes a version, whichever screen or function made it. */
create or replace function public.trg_config_version() returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.config_registry; o jsonb; n jsonb; was jsonb; now_ jsonb;
begin
  if tg_table_name = 'app_settings' then
    o := case when tg_op = 'UPDATE' then jsonb_build_object(old.key, old.value) end; n := jsonb_build_object(new.key, new.value);
  else o := to_jsonb(old); n := to_jsonb(new); end if;
  for r in select * from public.config_registry where source = tg_table_name loop
    now_ := public.config_pick(n, r.source, r.field); was := public.config_pick(o, r.source, r.field);
    if now_ is null or now_ is not distinct from was then continue; end if;
    -- The older settings screens write the same columns, so the two-person rule is enforced here, not on a screen.
    if r.sensitive and auth.uid() is not null and coalesce(current_setting('vybe.config_approval', true), '') = '' and public.admin_dual_needed(r.permission) then
      raise exception '% needs a second administrator. Change it under Administration > Configuration.', r.label using errcode = '42501';
    end if;
    insert into public.config_versions (key, version, prev, next, reason, actor, approval_id, restored_from)
    values (r.key, coalesce((select max(version) from public.config_versions where key = r.key), 0) + 1, was, now_,
            coalesce(nullif(current_setting('vybe.config_reason', true), ''), 'Changed from another screen'),
            coalesce(nullif(current_setting('vybe.config_actor', true), '')::uuid, auth.uid()),
            nullif(current_setting('vybe.config_approval', true), '')::uuid, nullif(current_setting('vybe.config_restored', true), '')::bigint);
  end loop;
  return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['app_settings', 'platform_config', 'ai_settings', 'safety_settings', 'rec_config'] loop
    execute format('drop trigger if exists config_version on public.%I', t);
    execute format('create trigger config_version after %s on public.%I for each row execute function public.trg_config_version()', case t when 'app_settings' then 'insert or update' else 'update' end, t);
  end loop;
end $$;
-- Version 1 of everything: the value when versioning began.
insert into public.config_versions (key, version, prev, next, reason)
select r.key, 1, null, public.config_pick(public.config_row(r.source), r.source, r.field), 'Value when versioning began'
  from public.config_registry r
 where not exists (select 1 from public.config_versions v where v.key = r.key) and public.config_pick(public.config_row(r.source), r.source, r.field) is not null;

create or replace function public.config_problem(r public.config_registry, p_value jsonb) returns text language plpgsql immutable set search_path = '' as $$
declare n numeric;
begin
  if r.type in ('int', 'number') then
    if jsonb_typeof(p_value) is distinct from 'number' then return r.label || ' must be a number'; end if;
    n := (p_value #>> '{}')::numeric;
    if r.type = 'int' and n <> floor(n) then return r.label || ' must be a whole number'; end if;
    if n < r.min or n > r.max then return format('%s must be from %s to %s', r.label, r.min, r.max); end if;
  elsif r.type = 'bool' then
    if jsonb_typeof(p_value) is distinct from 'boolean' then return r.label || ' must be on or off'; end if;
  elsif r.type = 'enum' then
    if jsonb_typeof(p_value) is distinct from 'string' or not (p_value #>> '{}') = any (coalesce(r.options, '{}')) then return r.label || ' must be one of: ' || array_to_string(r.options, ', '); end if;
  elsif jsonb_typeof(p_value) is distinct from 'string' or char_length(p_value #>> '{}') > 500 then return r.label || ' must be text up to 500 characters';
  end if;
  return null;
end $$;

create or replace function public.config_apply(p_key text, p_value jsonb, p_reason text, p_actor uuid, p_approval uuid, p_restored bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.config_registry; col text; sub text; was jsonb; n integer;
begin
  select * into r from public.config_registry where key = p_key;
  if not found then raise exception 'Unknown setting'; end if;
  if public.config_problem(r, p_value) is not null then raise exception '%', public.config_problem(r, p_value) using errcode = '22023'; end if;
  was := public.config_pick(public.config_row(r.source), r.source, r.field);
  if was is not distinct from p_value then raise exception 'It already has that value' using errcode = '22023'; end if;
  -- Nobody can lock every administrator out: the second factor is only switched on by someone who has just used one.
  if p_key = 'security.require_mfa' and p_value = 'true' and public.admin_claims() ->> 'aal' is distinct from 'aal2' then
    raise exception 'Set up your own second factor and sign in with it first' using errcode = '22023';
  end if;
  perform set_config('vybe.config_reason', coalesce(p_reason, ''), true), set_config('vybe.config_actor', coalesce(p_actor::text, ''), true),
          set_config('vybe.config_approval', coalesce(p_approval::text, ''), true), set_config('vybe.config_restored', coalesce(p_restored::text, ''), true);
  if r.source = 'app_settings' then
    insert into public.app_settings (key, value, updated_by) values (r.field, p_value, p_actor)
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
  else
    col := split_part(r.field, '.', 1); sub := nullif(split_part(r.field, '.', 2), '');
    if sub is null then
      execute format('update public.%1$I t set %2$I = (jsonb_populate_record(t, jsonb_build_object(%2$L, $1))).%2$I', r.source, col) using p_value;
    else
      execute format('update public.%1$I t set %2$I = coalesce(t.%2$I, ''{}''::jsonb) || jsonb_build_object(%3$L, $1)', r.source, col, sub) using p_value;
    end if;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'The setting could not be saved'; end if;
    if r.source = 'ai_settings' and (select daily_cap + reserve from public.ai_settings) > 10000 then
      raise exception 'Cap plus reserve can''t exceed the 10,000 free Neurons a day (no paid use is approved)' using errcode = '22023'; end if;
    if r.source = 'safety_settings' and (select media_review > media_block from public.safety_settings) then
      raise exception 'The review score can''t be above the block score' using errcode = '22023'; end if;
  end if;
  perform set_config('vybe.config_reason', '', true), set_config('vybe.config_actor', '', true), set_config('vybe.config_approval', '', true), set_config('vybe.config_restored', '', true);
  perform public.admin_audit('config.set', 'config', null, jsonb_build_object('key', p_key), was, p_value, p_reason, r.permission, p_approval, p_actor);
end $$;

create or replace function public.admin_config() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('config.view');
  return (select jsonb_agg(jsonb_build_object('key', r.key, 'category', r.category, 'label', r.label, 'description', r.description, 'type', r.type, 'min', r.min, 'max', r.max,
      'options', r.options, 'unit', r.unit, 'sensitive', r.sensitive, 'editable', public.admin_can(r.permission), 'needs_approval', r.sensitive and public.admin_dual_needed(r.permission),
      'value', public.config_pick(s.j, r.source, r.field), 'version', v.version, 'changed_at', v.created_at, 'changed_by', p.username) order by r.sort)
    from public.config_registry r
    join lateral (select public.config_row(r.source) j) s on true
    left join lateral (select * from public.config_versions x where x.key = r.key order by version desc limit 1) v on true
    left join public.profiles p on p.id = v.actor);
end $$;
create or replace function public.admin_config_history(p_key text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('config.view');
  return coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'version', v.version, 'prev', v.prev, 'value', v.next, 'reason', v.reason, 'at', v.created_at, 'by', p.username, 'restored_from', v.restored_from, 'approval', v.approval_id) order by v.version desc)
    from (select * from public.config_versions where key = p_key order by version desc limit 100) v left join public.profiles p on p.id = v.actor), '[]');
end $$;

-- ------------------------------------------------------------------ feature flags: who, and how many
alter table public.feature_switches add column if not exists rollout_pct integer not null default 100 check (rollout_pct between 0 and 100),
  add column if not exists audience text[] not null default '{}', add column if not exists reason text;
create table if not exists public.beta_testers (user_id uuid primary key references public.profiles(id) on delete cascade, added_by uuid, added_at timestamptz not null default now());
alter table public.beta_testers enable row level security;
revoke all on public.beta_testers from anon, authenticated;

/** On for: everyone in the audience, plus the rollout share of everyone else (the same people every time). */
create or replace function public.flag_applies(p_key text, p_pct integer, p_audience text[], p_user uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user is null or p_pct >= 100 then return true; end if;
  if 'staff' = any (p_audience) and exists (select 1 from public.admin_roles_of(p_user)) then return true; end if;
  if 'beta' = any (p_audience) and exists (select 1 from public.beta_testers where user_id = p_user) then return true; end if;
  if 'verified' = any (p_audience) and exists (select 1 from public.profiles where id = p_user and verified_until > now()) then return true; end if;
  if 'creators' = any (p_audience) and exists (select 1 from public.creator_profiles where user_id = p_user) then return true; end if;
  if 'organisations' = any (p_audience) and exists (select 1 from public.organization_members where user_id = p_user and status = 'active') then return true; end if;
  return (('x' || substr(md5(p_key || ':' || p_user::text), 1, 8))::bit(32)::bigint % 100) < p_pct;
end $$;
create or replace function public.feature_on(p_key text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select enabled and public.flag_applies(key, rollout_pct, audience, auth.uid()) from public.feature_switches where key = p_key), false)
$$;
/** The switches that are off for the person asking (what the app hides). */
create or replace function public.my_features_off() returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(key), '{}') from public.feature_switches where not (enabled and public.flag_applies(key, rollout_pct, audience, auth.uid()))
$$;
create or replace function public.admin_flag_set(p_key text, p_enabled boolean, p_pct integer, p_audience text[], p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare was public.feature_switches;
begin
  perform public.admin_require('flags.manage');
  if coalesce(btrim(p_reason), '') = '' then raise exception 'Say why' using errcode = '22023'; end if;
  if not coalesce(p_audience, '{}') <@ array['staff', 'beta', 'verified', 'creators', 'organisations'] then raise exception 'Unknown audience' using errcode = '22023'; end if;
  if p_pct is null or p_pct not between 0 and 100 then raise exception 'The share must be from 0 to 100' using errcode = '22023'; end if;
  select * into was from public.feature_switches where key = p_key for update;
  if not found then raise exception 'Unknown switch'; end if;
  update public.feature_switches set enabled = p_enabled, rollout_pct = p_pct, audience = coalesce(p_audience, '{}'), reason = left(p_reason, 500), updated_by = auth.uid(), updated_at = now() where key = p_key;
  perform public.admin_audit('flag.set', 'feature', null, jsonb_build_object('key', p_key), jsonb_build_object('enabled', was.enabled, 'share', was.rollout_pct, 'audience', was.audience),
    jsonb_build_object('enabled', p_enabled, 'share', p_pct, 'audience', coalesce(p_audience, '{}')), p_reason, 'flags.manage');
end $$;
create or replace function public.admin_beta_set(p_username text, p_on boolean) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  perform public.admin_require('flags.manage');
  select id into u from public.profiles where username = lower(ltrim(btrim(p_username), '@'));
  if u is null then raise exception 'No account has that username' using errcode = 'P0002'; end if;
  if p_on then insert into public.beta_testers (user_id, added_by) values (u, auth.uid()) on conflict do nothing; else delete from public.beta_testers where user_id = u; end if;
  perform public.admin_audit(case when p_on then 'beta.add' else 'beta.remove' end, 'profile', u, '{}', null, null, null, 'flags.manage');
end $$;
create or replace function public.admin_flags() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('config.view');
  return jsonb_build_object('flags', (select jsonb_agg(jsonb_build_object('key', f.key, 'enabled', f.enabled, 'share', f.rollout_pct, 'audience', f.audience, 'reason', f.reason, 'note', f.note, 'at', f.updated_at, 'by', p.username) order by f.key)
      from public.feature_switches f left join public.profiles p on p.id = f.updated_by),
    'beta', coalesce((select jsonb_agg(jsonb_build_object('username', p.username, 'at', b.added_at) order by b.added_at desc) from public.beta_testers b join public.profiles p on p.id = b.user_id), '[]'));
end $$;

-- ------------------------------------------------------------------ limits that were fixed numbers
create or replace function public.trg_throttle() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n integer; lim integer := tg_argv[0]::integer; win interval := tg_argv[1]::interval; col text := tg_argv[2];
begin
  lim := case tg_table_name when 'posts' then public.setting_int('limits.posts_per_10min', lim)
                            when 'comments' then public.setting_int('limits.comments_per_5min', lim)
                            when 'messages' then public.setting_int('limits.messages_per_min', lim) else lim end;
  execute format('select count(*) from %I.%I where %I = $1 and created_at > now() - $2', tg_table_schema, tg_table_name, col)
    into n using (to_jsonb(new)->>col)::uuid, win;
  if n >= lim then raise exception 'rate limit exceeded' using errcode = 'P0001'; end if;
  return new;
end $$;
do $$ declare d text; begin
  d := pg_get_functiondef('public.live_token_gate(uuid,boolean)'::regprocedure);
  if d not like '%max_viewers%' then
    if position($q$'limit', lim)$q$ in d) = 0 then raise exception 'live_token_gate has changed; update migration 123'; end if;
    execute replace(d, $q$'limit', lim)$q$, $q$'limit', lim, 'max_viewers', public.setting_int('live.max_viewers', 2000))$q$);
  end if;
end $$;

-- ------------------------------------------------------------------ existing admin functions: the permission each needs
-- Super administrators keep everything. Anything not listed stays super-administrator only.
do $$ declare m record; f record; d text; begin
  for m in select * from (values
    ('finance.view', '{admin_finance_summary,admin_revenue_by_source,admin_ticket_finance,admin_get_config,admin_booking_config,admin_booking_payments,commercial_terms,preview_pricing}'::text[]),
    ('finance.manage', '{admin_complete_refund,decide_refund,admin_create_fee_policy,admin_decide_payout,admin_mark_payout_paid,admin_mark_payout_failed,admin_mark_artist_booking_refunded,admin_mark_booking_refunded,admin_mark_sponsor_refunded,admin_mark_stage_refunded,admin_open_payment_dispute,admin_resolve_payment_dispute,admin_resolve_exception,admin_set_commission,admin_set_payout_account_status,admin_refund_shop_order,finance_reconcile,open_dispute,resolve_dispute,admin_add_adjustment}'),
    ('events.manage', '{admin_review_event_sales,admin_decide_evidence,admin_decide_risk_case,admin_close_complaint,admin_set_lineup_status,admin_set_risk_rule,admin_verify_organiser}'),
    ('partners.manage', '{admin_verification_decide,admin_verification_queue,admin_set_verified,admin_decide_identity_claim,admin_credential_revoke,admin_set_identity_review,admin_review_sponsorship,admin_sponsorship_queue,community_plan_review,community_plans_review_queue}'),
    ('ai.view', '{ai_admin_overview,ai_admin_bank}'), ('ai.manage', '{ai_admin_set,ai_admin_switch,ai_admin_member,ai_admin_bank_cap}'),
    ('engineering.view', '{client_metrics_summary,client_metrics_by_tier,media_health_summary,maps_usage_today,broadcast_usage_admin,admin_domain_events}'),
    ('analytics.view', '{ui_counts_summary,rec_exposure_summary,rec_performance,admin_rec_config}'),
    ('users.view', '{admin_suspensions}'), ('comms.manage', '{admin_email_suppress}'), ('flags.manage', '{admin_set_feature}'), ('audit.view', '{legal_consent_counts}'),
    ('compliance.manage', '{admin_set_retention_policy,admin_legal_hold,retention_apply}'),
    ('config.manage', '{maps_set_caps,safety_settings_set,broadcast_settings_set,admin_set_rec_config}')) x(perm, fns)
  loop
    for f in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.proname = any (m.fns) and p.prosrc like '%public.is_admin()%' loop
      d := pg_get_functiondef(f.oid);
      execute replace(d, 'public.is_admin()', format('public.admin_can(%L)', m.perm));
    end loop;
  end loop;
end $$;
create or replace function public.is_dispute_reviewer() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role in ('dispute_reviewer', 'admin')) and public.admin_session_ok()
$$;

-- Rows the narrower roles need to read. Extra policies only add readers; the existing ones are untouched.
do $$ declare m record; t text; begin
  for m in select * from (values
    ('finance.view', '{orders,refunds,disputes,payouts,payment_notifications,journal_entries,journal_lines,reconciliation_exceptions,badge_orders,sponsor_orders,stage_orders,plan_orders,booking_orders,artist_booking_orders,shop_orders,fee_policies}'::text[]),
    ('ai.view', '{ai_requests,ai_settings,ai_budget_days,ai_bank_ledger,ai_member_limits}'), ('events.view', '{event_evidence,event_complaints,risk_cases,risk_rules,event_sales_decisions}'),
    ('comms.view', '{email_outbox,email_suppressions,push_outbox}'), ('audit.view', '{audit_log,retention_policies,retention_policy_history,retention_runs,legal_holds}'),
    ('content.view', '{moderation_cases,moderation_decisions,moderation_appeals,moderation_signals,reports}'), ('partners.view', '{verification_requests}')) x(perm, tables)
  loop
    foreach t in array m.tables loop
      if to_regclass('public.' || t) is null then continue; end if;
      execute format('drop policy if exists %I on public.%I', t || '_role_read', t);
      execute format('create policy %I on public.%I for select to authenticated using ((select public.admin_can(%L)))', t || '_role_read', t, m.perm);
    end loop;
  end loop;
end $$;
-- The audit log was readable by every moderator. It now needs audit.view.
drop policy if exists audit_staff_select on public.audit_log;

-- ------------------------------------------------------------------ actions that may need two people
create table if not exists public.admin_actions (action text primary key, permission text references public.admin_permissions(key), name text not null);
alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from anon, authenticated;
insert into public.admin_actions values ('config.set', null, 'Change a setting'), ('config.restore', null, 'Restore an earlier setting'),
  ('role.grant', 'security.manage', 'Give someone a role'), ('role.revoke', 'security.manage', 'Take a role away')
on conflict (action) do update set permission = excluded.permission, name = excluded.name;

-- act_<name>(payload, reason, requester, approval) does the work; act_check_<name>(payload) refuses bad input before anyone is asked.
create or replace function public.act_config_set(p jsonb, p_reason text, p_actor uuid, p_approval uuid) returns text language plpgsql security definer set search_path = '' as $$
begin
  perform public.config_apply(p ->> 'key', p -> 'value', p_reason, p_actor, p_approval, null);
  return 'Saved';
end $$;
create or replace function public.act_config_restore(p jsonb, p_reason text, p_actor uuid, p_approval uuid) returns text language plpgsql security definer set search_path = '' as $$
declare v public.config_versions;
begin
  select * into v from public.config_versions where id = (p ->> 'version_id')::bigint and key = p ->> 'key';
  if not found then raise exception 'That version doesn''t exist'; end if;
  perform public.config_apply(v.key, v.next, p_reason, p_actor, p_approval, v.id);
  return 'Restored version ' || v.version;
end $$;
create or replace function public.act_role_grant(p jsonb, p_reason text, p_actor uuid, p_approval uuid) returns text language plpgsql security definer set search_path = '' as $$
declare u uuid := (p ->> 'user_id')::uuid; r text := p ->> 'role'; days integer := (p ->> 'days')::integer; legacy text;
begin
  if u = p_actor then raise exception 'You can''t change your own access' using errcode = '42501'; end if;
  if r = 'emergency' or not exists (select 1 from public.admin_roles where key = r) then raise exception 'Unknown role' using errcode = '22023'; end if;
  if not exists (select 1 from auth.users where id = u) then raise exception 'No such account' using errcode = 'P0002'; end if;
  legacy := case r when 'super_admin' then 'admin' when 'trust_safety' then 'moderator' when 'dispute_reviewer' then r end;
  if legacy is not null and days is not null then raise exception 'This role can''t have an end date. Take it away when it is no longer needed.' using errcode = '22023'; end if;
  if legacy is not null then
    if exists (select 1 from public.staff where user_id = u and role <> legacy) then raise exception 'They already hold another core role. Take that away first.' using errcode = '22023'; end if;
    insert into public.staff (user_id, role) values (u, legacy) on conflict (user_id) do nothing;
  end if;
  update public.admin_role_grants set revoked_at = now(), revoked_by = p_actor where user_id = u and role_key = r and revoked_at is null;
  insert into public.admin_role_grants (user_id, role_key, reason, granted_by, expires_at) values (u, r, coalesce(p_reason, ''), p_actor, now() + make_interval(days => days));
  perform public.admin_audit('role.grant', 'profile', u, jsonb_build_object('role', r, 'days', days), null, to_jsonb(r), p_reason, 'security.manage', p_approval, p_actor);
  return 'Role given';
end $$;
create or replace function public.act_role_revoke(p jsonb, p_reason text, p_actor uuid, p_approval uuid) returns text language plpgsql security definer set search_path = '' as $$
declare u uuid := (p ->> 'user_id')::uuid; r text := p ->> 'role'; n integer := 0; k integer;
begin
  if u = p_actor then raise exception 'You can''t change your own access' using errcode = '42501'; end if;
  perform 1 from public.staff where role = 'admin' for update;
  if r = 'super_admin' and (select count(*) from public.staff where role = 'admin' and user_id <> u) = 0 then raise exception 'VYBE must keep at least one Super Administrator' using errcode = '22023'; end if;
  delete from public.staff where user_id = u and role = case r when 'super_admin' then 'admin' when 'trust_safety' then 'moderator' else r end;
  get diagnostics n = row_count;
  update public.admin_role_grants set revoked_at = now(), revoked_by = p_actor where user_id = u and role_key = r and revoked_at is null;
  get diagnostics k = row_count;
  if n + k = 0 then raise exception 'They don''t hold that role' using errcode = '22023'; end if;
  perform public.admin_audit('role.revoke', 'profile', u, jsonb_build_object('role', r), to_jsonb(r), null, p_reason, 'security.manage', p_approval, p_actor);
  return 'Role removed';
end $$;

create or replace function public.admin_action_permission(p_action text, p jsonb) returns text language sql stable security definer set search_path = '' as $$
  select case when p_action in ('config.set', 'config.restore') then (select permission from public.config_registry where key = p ->> 'key')
              else (select permission from public.admin_actions where action = p_action) end
$$;
/** Does it now, or leaves it for a second administrator when the rules ask for one. */
create or replace function public.admin_do(p_action text, p_payload jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare perm text := public.admin_action_permission(p_action, p_payload); needs boolean; out text; aid uuid; r public.config_registry; v jsonb;
begin
  if perm is null then raise exception 'Unknown action' using errcode = '22023'; end if;
  perform public.admin_require(perm);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why' using errcode = '22023'; end if;
  if p_action in ('config.set', 'config.restore') then
    select * into r from public.config_registry where key = p_payload ->> 'key';
    needs := r.sensitive;
    v := case p_action when 'config.set' then p_payload -> 'value' else (select next from public.config_versions where id = (p_payload ->> 'version_id')::bigint and key = r.key) end;
    if public.config_problem(r, v) is not null then raise exception '%', public.config_problem(r, v) using errcode = '22023'; end if;
  else needs := true; end if;
  if needs and public.admin_dual_needed(perm) then
    insert into public.admin_approvals (action, permission, target, payload, reason, requested_by)
    values (p_action, perm, coalesce(p_payload ->> 'label', p_payload ->> 'key', p_payload ->> 'user_id', ''), p_payload, left(btrim(p_reason), 1000), auth.uid()) returning id into aid;
    perform public.admin_audit('approval.request', 'approval', aid, jsonb_build_object('action', p_action, 'payload', p_payload), null, null, p_reason, perm);
    return jsonb_build_object('done', false, 'approval', aid, 'message', 'Waiting for a second administrator to approve');
  end if;
  execute format('select public.%I($1, $2, $3, null)', 'act_' || replace(p_action, '.', '_')) into out using p_payload, btrim(p_reason), auth.uid();
  return jsonb_build_object('done', true, 'message', out);
end $$;
create or replace function public.admin_approval_decide(p_id uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a public.admin_approvals; out text;
begin
  perform public.admin_require('approvals.decide');
  select * into a from public.admin_approvals where id = p_id for update;
  if not found then raise exception 'No such request' using errcode = 'P0002'; end if;
  if a.status <> 'pending' then raise exception 'This was already decided' using errcode = '22023'; end if;
  if a.expires_at < now() then raise exception 'This request has expired. Ask for it again.' using errcode = '22023'; end if;
  if a.requested_by = auth.uid() then raise exception 'Someone else must approve what you asked for' using errcode = '42501'; end if;
  if not p_approve then
    update public.admin_approvals set status = 'rejected', decided_by = auth.uid(), decided_at = now(), note = left(p_note, 1000) where id = p_id;
    perform public.admin_audit('approval.reject', 'approval', p_id, jsonb_build_object('action', a.action), null, null, p_note, 'approvals.decide', p_id);
    return jsonb_build_object('done', false, 'message', 'Refused');
  end if;
  perform public.admin_require(a.permission);
  -- The person who asked must still be allowed to: access may have been taken away since.
  if not public.admin_user_can(a.requested_by, a.permission) then raise exception 'The person who asked no longer has permission for this' using errcode = '42501'; end if;
  execute format('select public.%I($1, $2, $3, $4)', 'act_' || replace(a.action, '.', '_')) into out using a.payload, a.reason, a.requested_by, p_id;
  update public.admin_approvals set status = 'approved', decided_by = auth.uid(), decided_at = now(), note = left(p_note, 1000), result = out where id = p_id;
  perform public.admin_audit('approval.approve', 'approval', p_id, jsonb_build_object('action', a.action, 'requested_by', a.requested_by), null, null, p_note, 'approvals.decide', p_id);
  return jsonb_build_object('done', true, 'message', out);
end $$;
create or replace function public.admin_approval_cancel(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.admin_approvals set status = 'cancelled', decided_at = now(), decided_by = auth.uid() where id = p_id and requested_by = auth.uid() and status = 'pending';
  if not found then raise exception 'Only the person who asked can cancel it, while it is waiting' using errcode = '42501'; end if;
  perform public.admin_audit('approval.cancel', 'approval', p_id);
end $$;
create or replace function public.admin_approvals_list() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.admin_can('approvals.decide') or public.admin_can('security.view') or public.admin_can('config.manage')) then perform public.admin_require('approvals.decide'); end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'action', a.action, 'name', x.name, 'target', a.target, 'payload', a.payload, 'reason', a.reason, 'note', a.note, 'result', a.result,
      'status', case when a.status = 'pending' and a.expires_at < now() then 'expired' else a.status end, 'at', a.requested_at, 'expires_at', a.expires_at, 'decided_at', a.decided_at,
      'by', p.username, 'decided_by', d.username, 'mine', a.requested_by = auth.uid(),
      'can_decide', a.status = 'pending' and a.expires_at > now() and a.requested_by <> auth.uid() and public.admin_can('approvals.decide') and public.admin_can(a.permission)) order by a.requested_at desc)
    from (select * from public.admin_approvals order by requested_at desc limit 200) a left join public.admin_actions x on x.action = a.action
    left join public.profiles p on p.id = a.requested_by left join public.profiles d on d.id = a.decided_by), '[]');
end $$;

-- ------------------------------------------------------------------ staff access register, reviews, emergency access
alter table public.notifications drop constraint if exists notifications_type_check;
do $$ declare types text[]; begin
  -- The list as it stood in update 130, plus three.
  types := array['account_status', 'appeal_update', 'application_update', 'artist_booking_dispute', 'artist_booking_payment', 'artist_booking_update', 'booking_request', 'booking_share', 'booking_update', 'broadcast_budget', 'broadcast_budget_platform', 'broadcast_live', 'campaign', 'capsule_opened', 'circle_accepted', 'circle_invite', 'collab_accepted', 'collab_invite', 'comment', 'comment_mention', 'comment_reply', 'community_announcement', 'community_approved', 'community_invite', 'community_join', 'community_request', 'community_role', 'credit_confirmed', 'discussion_invite', 'enquiry_reply', 'event_cancelled', 'event_feedback', 'event_invite', 'event_update', 'friend_accepted', 'friend_request', 'idea_chosen', 'identity_claim', 'intent_match', 'live_started', 'live_trending', 'location_shared', 'memory_reaction', 'memory_reply', 'message', 'moderation', 'new_event', 'opportunity_application', 'org_enquiry', 'org_follow', 'org_member', 'org_order', 'org_rsvp', 'payout_update', 'plan_decision', 'plan_task', 'post_milestone', 'post_outcome', 'post_ripple', 'post_tag', 'post_update', 'reaction', 'recap_activity', 'recap_invite', 'recap_joined', 'recap_published', 'recap_request', 'recommendation_received', 'recommendation_request', 'refund_update', 'release_published', 'rsvp', 'sales_review', 'security', 'shop_update', 'split_invite', 'split_response', 'sponsorship', 'stage_pass', 'stage_update', 'ticket_order', 'verification_update', 'verified', 'admin_alert', 'support_reply', 'announcement'];
  -- One quoted name per type: earlier updates read the list back in this form when they are run again.
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(types) x));
end $$;
create table if not exists public.admin_access_reviews (
  id bigint generated always as identity primary key, user_id uuid not null references auth.users(id) on delete cascade, reviewer uuid,
  outcome text not null check (outcome in ('keep', 'change')), note text not null default '' check (char_length(note) <= 1000), roles text[] not null default '{}', created_at timestamptz not null default now());
create index if not exists admin_access_reviews_user on public.admin_access_reviews (user_id, created_at desc);
alter table public.admin_access_reviews enable row level security;
revoke all on public.admin_access_reviews from anon, authenticated;

create or replace function public.admin_staff() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mfa uuid[] := '{}'; mfa_known boolean := to_regclass('auth.mfa_factors') is not null;
begin
  perform public.admin_require('security.view');
  if mfa_known then execute 'select coalesce(array_agg(distinct user_id), ''{}'') from auth.mfa_factors where status::text = ''verified''' into mfa; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', u.user_id, 'username', p.username, 'name', p.display_name, 'mfa', case when mfa_known then u.user_id = any (mfa) end,
      'roles', (select jsonb_agg(jsonb_build_object('key', r.key, 'name', r.name, 'expires_at', g.expires_at, 'reason', g.reason, 'granted_at', coalesce(g.granted_at, s.created_at), 'granted_by', gp.username) order by r.sort)
         from public.admin_roles r left join public.staff s on s.user_id = u.user_id and r.key in ('super_admin', 'trust_safety', 'dispute_reviewer')
         left join public.admin_role_grants g on g.user_id = u.user_id and g.role_key = r.key and g.revoked_at is null left join public.profiles gp on gp.id = g.granted_by
        where r.key in (select public.admin_roles_of(u.user_id))),
      'last_action', (select max(created_at) from public.audit_log a where a.actor = u.user_id),
      'last_review', rv.created_at, 'review_due', coalesce(rv.created_at, u.since) < now() - make_interval(days => public.setting_int('security.grant_review_days', 90))) order by u.since)
    from (select user_id, min(since) since from (select user_id, created_at since from public.staff union all
            select user_id, granted_at from public.admin_role_grants where revoked_at is null and (expires_at is null or expires_at > now())) a group by 1) u
    left join public.profiles p on p.id = u.user_id
    left join lateral (select created_at from public.admin_access_reviews where user_id = u.user_id order by created_at desc limit 1) rv on true), '[]');
end $$;
create or replace function public.admin_roles_matrix() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('security.view');
  return jsonb_build_object('roles', (select jsonb_agg(jsonb_build_object('key', r.key, 'name', r.name, 'description', r.description,
      'permissions', (select coalesce(jsonb_agg(permission_key), '[]') from public.admin_role_permissions where role_key = r.key)) order by r.sort) from public.admin_roles r),
    'permissions', (select jsonb_agg(to_jsonb(p) order by p.area, p.key) from public.admin_permissions p));
end $$;
create or replace function public.admin_access_review(p_user uuid, p_outcome text, p_note text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('security.manage');
  if p_user = auth.uid() then raise exception 'Someone else must review your access' using errcode = '42501'; end if;
  insert into public.admin_access_reviews (user_id, reviewer, outcome, note, roles) values (p_user, auth.uid(), p_outcome, coalesce(p_note, ''), array(select public.admin_roles_of(p_user)));
  perform public.admin_audit('access.review', 'profile', p_user, jsonb_build_object('outcome', p_outcome), null, null, p_note, 'security.manage');
end $$;
create or replace function public.admin_find_user(p_username text) returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.admin_can('security.manage') or public.admin_can('workforce.manage')) then perform public.admin_require('security.manage'); end if;
  return (select id from public.profiles where username = lower(ltrim(btrim(p_username), '@')));
end $$;
/** One hour of wide access for people who already run VYBE, when the usual administrator can't be reached. */
create or replace function public.admin_emergency_start(p_reason text) returns timestamptz language plpgsql security definer set search_path = '' as $$
declare until_ timestamptz := now() + interval '60 minutes'; a record;
begin
  if not public.admin_session_ok() or not exists (select 1 from public.admin_roles_of(auth.uid()) r where r in ('executive', 'operations', 'infrastructure')) then
    raise exception 'Only executive, operations and infrastructure administrators can use emergency access' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 15 then raise exception 'Describe the emergency (at least 15 characters)' using errcode = '22023'; end if;
  if (select count(*) from public.admin_role_grants where user_id = auth.uid() and role_key = 'emergency' and granted_at > now() - interval '24 hours') >= 3 then
    raise exception 'Emergency access was already used three times today' using errcode = '42501'; end if;
  update public.admin_role_grants set revoked_at = now(), revoked_by = auth.uid() where user_id = auth.uid() and role_key = 'emergency' and revoked_at is null;
  insert into public.admin_role_grants (user_id, role_key, reason, emergency, granted_by, expires_at) values (auth.uid(), 'emergency', left(btrim(p_reason), 500), true, auth.uid(), until_);
  perform public.admin_audit('emergency.start', 'profile', auth.uid(), jsonb_build_object('until', until_), null, null, p_reason);
  for a in select user_id from public.staff where role = 'admin' loop
    perform public.notify(a.user_id, 'admin_alert', auth.uid(), 'admin', null, 'emergency:' || auth.uid() || ':' || extract(epoch from until_)::bigint);
  end loop;
  return until_;
end $$;
create or replace function public.admin_emergency_end() returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.admin_role_grants set revoked_at = now(), revoked_by = auth.uid() where user_id = auth.uid() and role_key = 'emergency' and revoked_at is null;
  if found then perform public.admin_audit('emergency.end', 'profile', auth.uid()); end if;
end $$;

-- ------------------------------------------------------------------ who may call what
do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('admin_claims','admin_session_ok','admin_roles_of','admin_user_can','admin_can','admin_require','admin_me','admin_audit','admin_audit_search','admin_dual_needed','config_row','config_pick','config_problem','config_apply',
     'admin_config','admin_config_history','flag_applies','feature_on','my_features_off','admin_flag_set','admin_beta_set','admin_flags','act_config_set','act_config_restore','act_role_grant','act_role_revoke','admin_action_permission',
     'admin_do','admin_approval_decide','admin_approval_cancel','admin_approvals_list','admin_staff','admin_roles_matrix','admin_access_review','admin_find_user','admin_emergency_start','admin_emergency_end',
     'trg_audit_stamp','trg_audit_protect','trg_config_version','trg_throttle') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('admin_can','admin_me','admin_audit_search','admin_config','admin_config_history','my_features_off','feature_on','admin_flag_set','admin_beta_set','admin_flags','admin_do','admin_approval_decide','admin_approval_cancel',
      'admin_approvals_list','admin_staff','admin_roles_matrix','admin_access_review','admin_find_user','admin_emergency_start','admin_emergency_end','admin_session_ok') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;
