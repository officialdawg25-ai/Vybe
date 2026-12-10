-- 59: VYBE RECAPS. One experience, different perspectives, one shared story.
--
-- * experiences: one row per real-world experience, with a permanent id and a short public code. An experience comes from
--   an event (at most one per event), a community, or is made by hand (a private gathering). Experiences never share
--   anything: every recap, asset, vote and version below hangs off exactly one experience.
-- * experience_members: who is in it and how they got there (event RSVP, ticket, QR check-in, community, invite, request,
--   or as its creator), their role (creator > producer > contributor > viewer), status, and when they agreed to contribute.
--   Registered / ticket holder / checked in are never copied here: experience_signals() reads them live from
--   event_rsvps, tickets and ticket_admissions, so they can't drift.
-- * Lifecycle on experiences.state: upcoming → happening → collecting (moved by time, recaps_tick) → production (the
--   creator starts the edit) → published (recap_publish) → preserved (frozen). Only server functions change it.
-- * recaps (one per experience for now), recap_chapters (with optional Story Director prompts), recap_assets (a
--   reference to the contributor's own upload, never a copy: the file stays theirs), recap_votes and recap_suggestions
--   (creative contention: the creator decides; nothing applies itself), recap_versions (immutable published snapshots)
--   and recap_jobs (idempotent work records with measured units; cost is only stored when a provider reports one).
-- * Modes: live (contributions appear straight away; the creator can hide them), async and contention (the creator
--   accepts each one; contention adds votes and suggestions).
-- * A contributor can remove their own media at any time, including from published versions. Removed media is no longer
--   signed for anyone, and is no longer "in use", so the normal storage cleanup can delete the original.
-- * Studio tiers are rows in plans (audience 'studio') with their limits as data. Only the free Participant tier is
--   active; the paid tiers stay inactive until the owner approves them. studio_entitlements records who has which tier
--   and is written only by admins (grants) for now; payments will write it when a purchase path is approved.
-- * Notifications are batched with dedupe keys (one per recap per hour for uploads).
-- * reports may point at a recap or a recap asset; admins can hide an experience or an asset.
--
-- Additive. Rollback: unschedule vybe-recaps-tick; drop the recap_* and experience_* functions, tables recap_jobs,
-- recap_versions, recap_suggestions, recap_votes, recap_assets, recap_chapters, recaps, experience_members, experiences,
-- studio_entitlements; delete from plans where audience = 'studio'; drop plans.limits; restore plans_shape (47),
-- notifications_type_check (50), reports_entity_type_check (58), media_visible_many (51) and media_in_use (53).

-- ---------------------------------------------------------------- shared constraints
alter table public.reports drop constraint if exists reports_entity_type_check;
alter table public.reports add constraint reports_entity_type_check
  check (entity_type in ('profile', 'post', 'comment', 'message', 'community', 'event', 'stream', 'event_review', 'opportunity', 'recap', 'recap_asset'));

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published'));

-- ---------------------------------------------------------------- Studio tiers (configurable rows, not code)
alter table public.plans add column if not exists limits jsonb not null default '{}';
alter table public.plans drop constraint if exists plans_shape;
alter table public.plans add constraint plans_shape check (
  audience in ('creator', 'organization', 'studio') and currency = 'ZAR' and billing_interval in ('month', 'year')
  and (price_cents is null or price_cents between 0 and 10000000) and length(name) <= 60 and length(description) <= 500
  and (not active or price_cents is not null) and jsonb_typeof(limits) = 'object');

-- Limits: active_experiences (ones you create that aren't preserved), assets_per_recap, members_per_experience,
-- ai_credits (per 30 days). Prices from the brief; paid tiers are inactive until the owner approves selling them.
insert into public.plans (id, name, description, audience, price_cents, active, sort, features, limits) values
  ('studio_participant', 'Participant', 'Join experiences, contribute, view and keep every recap you are part of. Start your own small recaps.', 'studio', 0, true, 10,
     '{recaps}', '{"active_experiences": 2, "assets_per_recap": 300, "members_per_experience": 50, "ai_credits": 0}'),
  ('studio_starter', 'Starter', 'More recaps and bigger crews.', 'studio', 4900, false, 20,
     '{recaps}', '{"active_experiences": 5, "assets_per_recap": 1000, "members_per_experience": 150, "ai_credits": 50}'),
  ('studio_plus', 'Plus', 'For people who recap often.', 'studio', 9900, false, 30,
     '{recaps}', '{"active_experiences": 15, "assets_per_recap": 3000, "members_per_experience": 500, "ai_credits": 200}'),
  ('studio_pro', 'Pro', 'For creators and small organisers.', 'studio', 19900, false, 40,
     '{recaps}', '{"active_experiences": 50, "assets_per_recap": 10000, "members_per_experience": 1000, "ai_credits": 1000}'),
  ('studio_organiser', 'Organiser', 'For venues, festivals and brands. Priced with you.', 'studio', null, false, 50,
     '{recaps}', '{"active_experiences": 500, "assets_per_recap": 50000, "members_per_experience": 20000, "ai_credits": 10000}')
on conflict (id) do nothing;

create table if not exists public.studio_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  plan_id text not null references public.plans(id),
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  source text not null check (source in ('grant', 'order', 'store')),
  source_ref text not null default '' check (length(source_ref) <= 200),
  note text not null default '' check (length(note) <= 300),
  granted_by uuid references public.profiles(id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists studio_entitlements_user_idx on public.studio_entitlements (user_id, ends_at desc);
alter table public.studio_entitlements enable row level security;
drop policy if exists studio_entitlements_read on public.studio_entitlements;
create policy studio_entitlements_read on public.studio_entitlements for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());
revoke all on public.studio_entitlements from anon, authenticated;
grant select on public.studio_entitlements to authenticated;

-- The plan that applies to a person now: their best current entitlement, else the free Participant tier.
create or replace function public.studio_plan_for(p_user uuid) returns public.plans
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select p from public.studio_entitlements e join public.plans p on p.id = e.plan_id
      where e.user_id = p_user and e.revoked_at is null and now() >= e.starts_at and now() < e.ends_at and p.audience = 'studio'
      order by p.sort desc limit 1),
    (select p from public.plans p where p.id = 'studio_participant')) $$;
revoke execute on function public.studio_plan_for(uuid) from public, anon, authenticated;

create or replace function public.studio_limit(p_user uuid, p_key text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(((public.studio_plan_for(p_user)).limits ->> p_key)::integer, 0) $$;
revoke execute on function public.studio_limit(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- experiences
create table if not exists public.experiences (
  id uuid primary key default gen_random_uuid(),
  short_code text not null unique check (short_code ~ '^[a-z0-9]{10}$'),
  source text not null check (source in ('event', 'community', 'manual')),
  event_id uuid unique references public.events(id) on delete set null,
  community_id uuid references public.communities(id) on delete set null,
  owner uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  visibility text not null default 'participants' check (visibility in ('private', 'participants', 'public')),
  state text not null default 'upcoming' check (state in ('upcoming', 'happening', 'collecting', 'production', 'published', 'preserved')),
  state_changed_at timestamptz not null default now(),
  hidden_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at <= starts_at + interval '31 days'),
  check (source = 'event' or event_id is null)   -- an event experience keeps going if its event is later deleted
);
create index if not exists experiences_owner_idx on public.experiences (owner, created_at desc);
create index if not exists experiences_state_idx on public.experiences (state, starts_at);
create index if not exists experiences_community_idx on public.experiences (community_id) where community_id is not null;
create index if not exists experiences_public_idx on public.experiences (state_changed_at desc) where visibility = 'public' and hidden_at is null;

create table if not exists public.experience_members (
  experience_id uuid not null references public.experiences(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'contributor' check (role in ('creator', 'producer', 'contributor', 'viewer')),
  via text not null check (via in ('creator', 'rsvp', 'ticket', 'checkin', 'community', 'invite', 'request', 'manual')),
  status text not null check (status in ('invited', 'requested', 'active', 'removed', 'left')),
  consent_at timestamptz,
  invited_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (experience_id, user_id)
);
create index if not exists experience_members_user_idx on public.experience_members (user_id, status);
create index if not exists experience_members_dir_idx on public.experience_members (experience_id, status, created_at);

-- Who the caller is in an experience (active members only), and whether they may run it.
create or replace function public.experience_role(p_experience uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.experience_members m where m.experience_id = p_experience and m.user_id = auth.uid() and m.status = 'active' $$;

create or replace function public.experience_manager(p_experience uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.experience_role(p_experience) in ('creator', 'producer'), false) $$;

-- Live participation signals for a person in an experience. Read from the event and community tables every time.
create or replace function public.experience_signals(p_experience uuid, p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'registered', exists (select 1 from public.event_rsvps r where r.event_id = x.event_id and r.user_id = p_user and r.status in ('going', 'maybe')),
    'invited', exists (select 1 from public.event_rsvps r where r.event_id = x.event_id and r.user_id = p_user and r.status = 'invited'),
    'ticket_holder', exists (select 1 from public.tickets t where t.event_id = x.event_id and t.owner = p_user and t.status in ('valid', 'used')),
    'checked_in', exists (select 1 from public.tickets t where t.event_id = x.event_id and t.owner = p_user and t.status <> 'void'
                            and (t.used_at is not null or exists (select 1 from public.ticket_admissions a where a.ticket_id = t.id and a.direction = 'in'))),
    'community_member', exists (select 1 from public.community_members c where c.community_id = x.community_id and c.user_id = p_user and c.status = 'active'))
  from public.experiences x where x.id = p_experience $$;
revoke execute on function public.experience_signals(uuid, uuid) from public, anon, authenticated;

-- Whether the caller may join without asking (attended, registered, holds a ticket, or belongs to the community).
create or replace function public.experience_eligible(p_experience uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when (s ->> 'checked_in')::boolean then 'checkin' when (s ->> 'ticket_holder')::boolean then 'ticket'
              when (s ->> 'registered')::boolean or (s ->> 'invited')::boolean then 'rsvp'
              when (s ->> 'community_member')::boolean then 'community' end
  from (select public.experience_signals(p_experience, auth.uid()) s) q $$;

create or replace function public.experience_can_see(p_experience uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select public.is_admin()
      or (x.hidden_at is null and (x.visibility = 'public' or x.owner = auth.uid()
          or exists (select 1 from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid() and m.status in ('active', 'invited', 'requested'))
          or (x.visibility = 'participants' and public.experience_eligible(x.id) is not null)))
      or (x.hidden_at is not null and x.owner = auth.uid())
    from public.experiences x where x.id = p_experience), false) $$;

revoke execute on function public.experience_role(uuid), public.experience_manager(uuid), public.experience_eligible(uuid), public.experience_can_see(uuid) from public, anon;
grant execute on function public.experience_role(uuid), public.experience_manager(uuid), public.experience_eligible(uuid), public.experience_can_see(uuid) to authenticated;

alter table public.experiences enable row level security;
drop policy if exists experiences_read on public.experiences;
create policy experiences_read on public.experiences for select to authenticated using (public.experience_can_see(id));
revoke all on public.experiences from anon, authenticated;
grant select on public.experiences to authenticated;

alter table public.experience_members enable row level security;
drop policy if exists experience_members_read on public.experience_members;
create policy experience_members_read on public.experience_members for select to authenticated using (
  user_id = (select auth.uid()) or public.experience_manager(experience_id)
  or (status = 'active' and public.experience_role(experience_id) is not null and not public.is_blocked((select auth.uid()), user_id)));
revoke all on public.experience_members from anon, authenticated;
grant select on public.experience_members to authenticated;

-- ---------------------------------------------------------------- recaps, chapters, assets
create table if not exists public.recaps (
  id uuid primary key default gen_random_uuid(),
  experience_id uuid not null unique references public.experiences(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 120),
  mode text not null default 'async' check (mode in ('live', 'async', 'contention')),
  story_note text not null default '' check (char_length(story_note) <= 1000),
  cover_path text check (cover_path is null or char_length(cover_path) <= 300),
  published_version integer,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.recap_chapters (
  id uuid primary key default gen_random_uuid(),
  recap_id uuid not null references public.recaps(id) on delete cascade,
  position integer not null check (position between 0 and 999),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  prompt text not null default '' check (char_length(prompt) <= 200),
  opens_at timestamptz,
  closes_at timestamptz,
  created_at timestamptz not null default now(),
  check (closes_at is null or opens_at is null or closes_at > opens_at)
);
create index if not exists recap_chapters_recap_idx on public.recap_chapters (recap_id, position);

create table if not exists public.recap_assets (
  id uuid primary key default gen_random_uuid(),
  recap_id uuid not null references public.recaps(id) on delete cascade,
  contributor uuid not null references public.profiles(id) on delete cascade,
  media_path text not null check (char_length(media_path) between 3 and 300),
  kind text not null check (kind in ('image', 'video')),
  captured_at timestamptz not null default now(),
  chapter_id uuid references public.recap_chapters(id) on delete set null,
  caption text not null default '' check (char_length(caption) <= 300),
  status text not null default 'submitted' check (status in ('submitted', 'accepted', 'hidden', 'removed')),
  position integer check (position is null or position between 0 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (recap_id, media_path),
  check (media_path like contributor::text || '/%')
);
create index if not exists recap_assets_timeline_idx on public.recap_assets (recap_id, status, captured_at, id);
create index if not exists recap_assets_contributor_idx on public.recap_assets (contributor);
create index if not exists recap_assets_path_idx on public.recap_assets (media_path);

create table if not exists public.recap_votes (
  asset_id uuid not null references public.recap_assets(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  value smallint not null check (value in (-1, 1)),
  created_at timestamptz not null default now(),
  primary key (asset_id, user_id)
);

create table if not exists public.recap_suggestions (
  id uuid primary key default gen_random_uuid(),
  recap_id uuid not null references public.recaps(id) on delete cascade,
  author uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('include', 'exclude', 'cover', 'chapter', 'note')),
  asset_id uuid references public.recap_assets(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 500),
  status text not null default 'open' check (status in ('open', 'applied', 'dismissed')),
  decided_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists recap_suggestions_recap_idx on public.recap_suggestions (recap_id, status, created_at desc);

create table if not exists public.recap_versions (
  id uuid primary key default gen_random_uuid(),
  recap_id uuid not null references public.recaps(id) on delete cascade,
  version integer not null check (version >= 1),
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  chapters jsonb not null default '[]' check (jsonb_typeof(chapters) = 'array'),
  cover_path text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (recap_id, version)
);

create table if not exists public.recap_jobs (
  id bigint generated always as identity primary key,
  recap_id uuid references public.recaps(id) on delete cascade,
  kind text not null check (kind in ('arrange', 'publish', 'ai_tags', 'export')),
  idempotency_key text not null unique check (char_length(idempotency_key) <= 200),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'skipped')),
  attempts integer not null default 0,
  units jsonb not null default '{}',            -- measured work (assets, seconds, tokens): never estimated
  cost_cents bigint check (cost_cents is null or cost_cents >= 0),   -- only from a provider-reported figure
  result jsonb not null default '{}',
  error text check (error is null or char_length(error) <= 500),
  requested_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists recap_jobs_recap_idx on public.recap_jobs (recap_id, created_at desc);
create index if not exists recap_jobs_failed_idx on public.recap_jobs (created_at desc) where status = 'failed';

create or replace function public.recap_experience(p_recap uuid) returns uuid
language sql stable security definer set search_path = '' as $$ select experience_id from public.recaps where id = p_recap $$;
revoke execute on function public.recap_experience(uuid) from public, anon;
grant execute on function public.recap_experience(uuid) to authenticated;

-- A published recap is visible to members, and to everyone signed in when the experience is public.
create or replace function public.recap_can_view(p_recap uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select public.experience_can_see(r.experience_id) from public.recaps r where r.id = p_recap), false) $$;
revoke execute on function public.recap_can_view(uuid) from public, anon;
grant execute on function public.recap_can_view(uuid) to authenticated;

alter table public.recaps enable row level security;
drop policy if exists recaps_read on public.recaps;
create policy recaps_read on public.recaps for select to authenticated using (public.experience_can_see(experience_id));
alter table public.recap_chapters enable row level security;
drop policy if exists recap_chapters_read on public.recap_chapters;
create policy recap_chapters_read on public.recap_chapters for select to authenticated using (public.recap_can_view(recap_id));

-- Assets: the contributor sees their own (unless removed by them it stays theirs anyway), managers see everything not
-- removed, members see accepted ones, and anyone who can see a published public recap sees its accepted assets.
alter table public.recap_assets enable row level security;
drop policy if exists recap_assets_read on public.recap_assets;
create policy recap_assets_read on public.recap_assets for select to authenticated using (
  contributor = (select auth.uid())
  or (status <> 'removed' and public.experience_manager(public.recap_experience(recap_id)))
  or (status = 'accepted' and public.experience_role(public.recap_experience(recap_id)) is not null)
  or (status = 'accepted' and exists (select 1 from public.recaps r join public.experiences x on x.id = r.experience_id
        where r.id = recap_id and r.published_version is not null and x.visibility = 'public' and x.hidden_at is null)));

alter table public.recap_votes enable row level security;
drop policy if exists recap_votes_read on public.recap_votes;
create policy recap_votes_read on public.recap_votes for select to authenticated
  using (exists (select 1 from public.recap_assets a where a.id = asset_id));
alter table public.recap_suggestions enable row level security;
drop policy if exists recap_suggestions_read on public.recap_suggestions;
create policy recap_suggestions_read on public.recap_suggestions for select to authenticated
  using (author = (select auth.uid()) or public.experience_manager(public.recap_experience(recap_id)));
alter table public.recap_versions enable row level security;
drop policy if exists recap_versions_read on public.recap_versions;
create policy recap_versions_read on public.recap_versions for select to authenticated using (public.recap_can_view(recap_id));
alter table public.recap_jobs enable row level security;
drop policy if exists recap_jobs_read on public.recap_jobs;
create policy recap_jobs_read on public.recap_jobs for select to authenticated
  using (public.is_admin() or public.experience_manager(public.recap_experience(recap_id)));

revoke all on public.recaps, public.recap_chapters, public.recap_assets, public.recap_votes, public.recap_suggestions, public.recap_versions, public.recap_jobs from anon, authenticated;
grant select on public.recaps, public.recap_chapters, public.recap_assets, public.recap_votes, public.recap_suggestions, public.recap_versions, public.recap_jobs to authenticated;

-- ---------------------------------------------------------------- media: recap members may open recap media; it counts as in use
create or replace function public.media_visible_many(p_paths text[])
returns setof text
language sql stable security invoker set search_path = '' as $$
  select x from unnest(p_paths[1:100]) x
   where (storage.foldername(x))[1] = (select auth.uid())::text
      or exists (select 1 from public.posts p where p.media_path = x or p.music_path = x)
      or exists (select 1 from public.post_media pm where pm.path = x or pm.poster_path = x or pm.display_path = x)
      or exists (select 1 from public.comments c where c.audio_path = x or c.video_path = x)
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
revoke execute on function public.media_visible_many(text[]) from public, anon;
grant execute on function public.media_visible_many(text[]) to authenticated;

create or replace function public.media_in_use(x text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.posts p where p.media_path = x or p.music_path = x)
      or exists (select 1 from public.post_media pm where pm.path = x or pm.poster_path = x or pm.display_path = x)
      or exists (select 1 from public.comments c where c.audio_path = x or c.video_path = x)
      or exists (select 1 from public.profiles pr where pr.avatar_path = x or pr.cover_path = x or pr.avatar_motion_path = x)
      or exists (select 1 from public.events e where e.cover_path = x or e.hero_video_path = x)
      or exists (select 1 from public.event_lineup l where l.image_path = x)
      or exists (select 1 from public.communities c where c.cover_path = x or c.avatar_path = x)
      or exists (select 1 from public.memories m where m.media_path = x or m.music_path = x)
      or exists (select 1 from public.memory_replies r where r.audio_path = x)
      or exists (select 1 from public.messages m where m.media_path = x or m.audio_path = x or m.file_path = x)
      or exists (select 1 from public.organizations o where o.avatar_path = x or o.cover_path = x)
      or exists (select 1 from public.media_assets a where a.path = x or a.thumb_path = x)
      or exists (select 1 from public.event_evidence ev where ev.file_path = x)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = x)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = x)
      or exists (select 1 from public.music_releases mr where mr.artwork_path = x)
      or exists (select 1 from public.recap_assets ra where ra.media_path = x and ra.status <> 'removed');
$$;
revoke execute on function public.media_in_use(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- notifications (batched by dedupe key)
create or replace function public.recap_notify(p_user uuid, p_type text, p_actor uuid, p_experience uuid, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null or p_user = p_actor then return; end if;
  insert into public.notifications (user_id, type, actor_id, entity_type, entity_id, dedupe_key)
  values (p_user, p_type, p_actor, 'experience', p_experience, p_key)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke execute on function public.recap_notify(uuid, text, uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- create and manage experiences
create or replace function public.experience_create(p_source text, p_event uuid default null, p_community uuid default null,
  p_title text default null, p_description text default '', p_starts timestamptz default null, p_ends timestamptz default null,
  p_visibility text default 'participants', p_mode text default 'async') returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); e public.events; v_id uuid; v_code text; v_title text := btrim(coalesce(p_title, '')); v_start timestamptz := p_starts; v_end timestamptz := p_ends;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_source not in ('event', 'community', 'manual') then raise exception 'Unknown kind of experience' using errcode = '22023'; end if;
  if p_mode not in ('live', 'async', 'contention') then raise exception 'Unknown collaboration mode' using errcode = '22023'; end if;
  if (select count(*) from public.experiences x where x.owner = me and x.state <> 'preserved') >= public.studio_limit(me, 'active_experiences') then
    raise exception 'You have reached the number of open recaps on your plan. Preserve one you have finished, or change plan.' using errcode = '53400';
  end if;
  if p_source = 'event' then
    select * into e from public.events where id = p_event;
    if e.id is null or not public.can_manage_event(e.id) then raise exception 'Only the event''s organisers can start its experience' using errcode = '42501'; end if;
    if exists (select 1 from public.experiences x where x.event_id = e.id) then raise exception 'This event already has an experience' using errcode = '23505'; end if;
    if v_title = '' then v_title := e.title; end if;
    v_start := coalesce(v_start, e.starts_at);
    v_end := coalesce(v_end, e.ends_at, e.starts_at + interval '6 hours');
  elsif p_source = 'community' then
    if p_community is null or coalesce(public.community_role(p_community), '') not in ('owner', 'admin', 'moderator') then
      raise exception 'Only the community''s owners, admins and moderators can start a community experience' using errcode = '42501';
    end if;
  end if;
  if char_length(v_title) < 2 then raise exception 'Give it a name' using errcode = '22023'; end if;
  if v_start is null or v_end is null or v_end <= v_start then raise exception 'Set when it starts and ends' using errcode = '22023'; end if;
  loop
    v_code := substr(md5(random()::text || clock_timestamp()::text), 1, 10);
    exit when not exists (select 1 from public.experiences where short_code = v_code);
  end loop;
  insert into public.experiences (short_code, source, event_id, community_id, owner, title, description, starts_at, ends_at, visibility, state)
  values (v_code, p_source, case when p_source = 'event' then e.id end, case when p_source = 'community' then p_community else e.community_id end,
          me, v_title, coalesce(p_description, ''), v_start, v_end, coalesce(p_visibility, 'participants'),
          case when now() >= v_end then 'collecting' when now() >= v_start then 'happening' else 'upcoming' end)
  returning id into v_id;
  insert into public.experience_members (experience_id, user_id, role, via, status, consent_at) values (v_id, me, 'creator', 'creator', 'active', now());
  insert into public.recaps (experience_id, title, mode) values (v_id, v_title, p_mode);
  return v_id;
end $$;

create or replace function public.experience_update(p_experience uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.experiences;
begin
  select * into x from public.experiences where id = p_experience;
  if x.id is null or coalesce(public.experience_role(x.id), '') <> 'creator' then raise exception 'Only the creator can change this' using errcode = '42501'; end if;
  if x.state = 'preserved' then raise exception 'This experience is preserved and can''t change' using errcode = '22023'; end if;
  update public.experiences set
    title = coalesce(nullif(btrim(p_patch ->> 'title'), ''), title),
    description = coalesce(p_patch ->> 'description', description),
    visibility = coalesce(p_patch ->> 'visibility', visibility),
    starts_at = case when x.state = 'upcoming' then coalesce((p_patch ->> 'starts_at')::timestamptz, starts_at) else starts_at end,
    ends_at = case when x.state in ('upcoming', 'happening') then coalesce((p_patch ->> 'ends_at')::timestamptz, ends_at) else ends_at end,
    updated_at = now()
  where id = x.id;
end $$;

-- Join: attendees and community members join straight away (with consent to contribute); anyone else who can see it asks.
create or replace function public.experience_join(p_experience uuid, p_consent boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); x public.experiences; m public.experience_members; v_via text; v_status text; mgr uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into x from public.experiences where id = p_experience;
  if x.id is null or not public.experience_can_see(x.id) or x.hidden_at is not null then raise exception 'This experience isn''t available' using errcode = '42501'; end if;
  if public.is_blocked(me, x.owner) then raise exception 'This experience isn''t available' using errcode = '42501'; end if;
  if x.state = 'preserved' then raise exception 'This experience is preserved' using errcode = '22023'; end if;
  select * into m from public.experience_members where experience_id = x.id and user_id = me;
  if m.status = 'active' then return 'active'; end if;
  if m.status = 'removed' then raise exception 'The creator removed you from this experience' using errcode = '42501'; end if;
  if m.status = 'invited' then
    if not coalesce(p_consent, false) and m.role <> 'viewer' then raise exception 'Agree to share your photos and videos with this experience first' using errcode = '22023'; end if;
    update public.experience_members set status = 'active', consent_at = case when p_consent then now() end, updated_at = now() where experience_id = x.id and user_id = me;
    perform public.recap_notify(x.owner, 'recap_joined', me, x.id, 'recap-join:' || x.id || ':' || me);
    return 'active';
  end if;
  if (select count(*) from public.experience_members where experience_id = x.id and status = 'active') >= public.studio_limit(x.owner, 'members_per_experience') then
    raise exception 'This experience is full' using errcode = '53400';
  end if;
  v_via := public.experience_eligible(x.id);
  if v_via is not null then
    if not coalesce(p_consent, false) then raise exception 'Agree to share your photos and videos with this experience first' using errcode = '22023'; end if;
    v_status := 'active';
  else
    v_via := 'request'; v_status := 'requested';
  end if;
  insert into public.experience_members (experience_id, user_id, role, via, status, consent_at)
  values (x.id, me, 'contributor', v_via, v_status, case when p_consent then now() end)
  on conflict (experience_id, user_id) do update set status = excluded.status, via = excluded.via, consent_at = excluded.consent_at, updated_at = now();
  if v_status = 'requested' then
    for mgr in select user_id from public.experience_members where experience_id = x.id and status = 'active' and role in ('creator', 'producer') loop
      perform public.recap_notify(mgr, 'recap_request', me, x.id, 'recap-req:' || x.id || ':' || me || ':' || to_char(now(), 'YYYYMMDD'));
    end loop;
  end if;
  return v_status;
end $$;

create or replace function public.experience_invite(p_experience uuid, p_user uuid, p_role text default 'contributor') returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); x public.experiences;
begin
  select * into x from public.experiences where id = p_experience;
  if x.id is null or not public.experience_manager(x.id) then raise exception 'Only the creator and producers can invite' using errcode = '42501'; end if;
  if p_role not in ('producer', 'contributor', 'viewer') then raise exception 'Unknown role' using errcode = '22023'; end if;
  if p_role = 'producer' and public.experience_role(x.id) <> 'creator' then raise exception 'Only the creator can add producers' using errcode = '42501'; end if;
  if x.state = 'preserved' then raise exception 'This experience is preserved' using errcode = '22023'; end if;
  if public.is_blocked(me, p_user) then raise exception 'You can''t invite this person' using errcode = '42501'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Unknown person' using errcode = '22023'; end if;
  insert into public.experience_members (experience_id, user_id, role, via, status, invited_by)
  values (x.id, p_user, p_role, 'invite', 'invited', me)
  on conflict (experience_id, user_id) do update set status = 'invited', role = excluded.role, invited_by = me, updated_at = now()
    where public.experience_members.status in ('left', 'requested');
  perform public.recap_notify(p_user, 'recap_invite', me, x.id, 'recap-inv:' || x.id || ':' || p_user);
end $$;

create or replace function public.experience_decide(p_experience uuid, p_user uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.experience_manager(p_experience) then raise exception 'Only the creator and producers can decide' using errcode = '42501'; end if;
  update public.experience_members set status = case when p_approve then 'active' else 'removed' end, updated_at = now()
   where experience_id = p_experience and user_id = p_user and status = 'requested';
  if not found then raise exception 'There is no request from this person' using errcode = '22023'; end if;
  if p_approve then perform public.recap_notify(p_user, 'recap_joined', auth.uid(), p_experience, 'recap-ok:' || p_experience || ':' || p_user); end if;
end $$;

-- Requests approved by a manager have no consent yet: the member gives it the first time they contribute.
create or replace function public.experience_consent(p_experience uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.experience_members set consent_at = now(), updated_at = now()
   where experience_id = p_experience and user_id = auth.uid() and status = 'active' and consent_at is null;
end $$;

create or replace function public.experience_set_role(p_experience uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(public.experience_role(p_experience), '') <> 'creator' then raise exception 'Only the creator can change roles' using errcode = '42501'; end if;
  if p_role not in ('producer', 'contributor', 'viewer', 'removed') then raise exception 'Unknown role' using errcode = '22023'; end if;
  if p_user = auth.uid() then raise exception 'The creator stays the creator' using errcode = '22023'; end if;
  update public.experience_members set
    role = case when p_role = 'removed' then role else p_role end,
    status = case when p_role = 'removed' then 'removed' else status end, updated_at = now()
   where experience_id = p_experience and user_id = p_user and role <> 'creator';
  if not found then raise exception 'This person isn''t a member' using errcode = '22023'; end if;
end $$;

create or replace function public.experience_leave(p_experience uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.experience_role(p_experience) = 'creator' then raise exception 'The creator can''t leave their own experience' using errcode = '22023'; end if;
  update public.experience_members set status = 'left', updated_at = now()
   where experience_id = p_experience and user_id = auth.uid() and status in ('active', 'invited', 'requested');
end $$;

-- Manual lifecycle steps. Time moves upcoming → happening → collecting (recaps_tick); publishing is recap_publish.
create or replace function public.experience_set_state(p_experience uuid, p_state text) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.experiences;
begin
  select * into x from public.experiences where id = p_experience for update;
  if x.id is null or not public.experience_manager(x.id) then raise exception 'Only the creator and producers can do this' using errcode = '42501'; end if;
  if not ((x.state in ('happening', 'collecting') and p_state = 'production')
       or (x.state = 'production' and p_state = 'collecting')
       or (x.state = 'published' and p_state in ('production', 'preserved'))) then
    raise exception 'This experience can''t move from % to %', x.state, p_state using errcode = '22023';
  end if;
  if p_state = 'preserved' and public.experience_role(x.id) <> 'creator' then raise exception 'Only the creator can preserve' using errcode = '42501'; end if;
  update public.experiences set state = p_state, state_changed_at = now(), updated_at = now() where id = x.id;
end $$;

-- Time-based steps; safe to run any time (every 5 minutes by cron).
create or replace function public.recaps_tick() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer := 0; k integer;
begin
  update public.experiences set state = 'happening', state_changed_at = now() where state = 'upcoming' and starts_at <= now() and ends_at > now();
  get diagnostics k = row_count; n := n + k;
  update public.experiences set state = 'collecting', state_changed_at = now() where state in ('upcoming', 'happening') and ends_at <= now();
  get diagnostics k = row_count; n := n + k;
  return n;
end $$;
revoke execute on function public.recaps_tick() from public, anon, authenticated;

-- ---------------------------------------------------------------- contributions
create or replace function public.recap_add_asset(p_recap uuid, p_media_path text, p_kind text, p_captured_at timestamptz default null,
  p_caption text default '', p_chapter uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); r public.recaps; x public.experiences; m public.experience_members; v_id uuid; mgr uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into r from public.recaps where id = p_recap;
  select * into x from public.experiences where id = r.experience_id;
  select * into m from public.experience_members where experience_id = x.id and user_id = me and status = 'active';
  if r.id is null or m.user_id is null or m.role = 'viewer' then raise exception 'Only contributors can add to this recap' using errcode = '42501'; end if;
  if m.consent_at is null then raise exception 'Agree to share your photos and videos with this experience first' using errcode = '22023'; end if;
  if x.hidden_at is not null then raise exception 'This experience isn''t available' using errcode = '42501'; end if;
  if x.state not in ('happening', 'collecting') and not (x.state = 'production' and m.role in ('creator', 'producer')) then
    raise exception 'This recap isn''t collecting right now' using errcode = '22023';
  end if;
  if p_kind not in ('image', 'video') then raise exception 'Only photos and videos' using errcode = '22023'; end if;
  if p_media_path is null or p_media_path not like me::text || '/%' or not public.media_uploaded(p_media_path) then
    raise exception 'Upload the file first' using errcode = '22023';
  end if;
  if p_chapter is not null and not exists (select 1 from public.recap_chapters c where c.id = p_chapter and c.recap_id = r.id) then
    raise exception 'Unknown chapter' using errcode = '22023';
  end if;
  if (select count(*) from public.recap_assets a where a.recap_id = r.id and a.status <> 'removed') >= public.studio_limit(x.owner, 'assets_per_recap') then
    raise exception 'This recap is full' using errcode = '53400';
  end if;
  insert into public.recap_assets (recap_id, contributor, media_path, kind, captured_at, caption, chapter_id, status)
  values (r.id, me, p_media_path, p_kind,
          least(greatest(coalesce(p_captured_at, now()), x.starts_at - interval '1 day'), now()),
          left(coalesce(p_caption, ''), 300), p_chapter,
          case when r.mode = 'live' or m.role in ('creator', 'producer') then 'accepted' else 'submitted' end)
  on conflict (recap_id, media_path) do update set status = case when public.recap_assets.status = 'removed' then excluded.status else public.recap_assets.status end, updated_at = now()
  returning id into v_id;
  -- One "new contributions" notice per manager per recap per hour, however many uploads arrive.
  for mgr in select user_id from public.experience_members where experience_id = x.id and status = 'active' and role in ('creator', 'producer') loop
    perform public.recap_notify(mgr, 'recap_activity', me, x.id, 'recap-up:' || r.id || ':' || to_char(now(), 'YYYYMMDDHH24'));
  end loop;
  return v_id;
end $$;

-- Your media, your call: remove it from the recap and every published version, at any time.
create or replace function public.recap_remove_my_asset(p_asset uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.recap_assets set status = 'removed', updated_at = now() where id = p_asset and contributor = auth.uid();
  if not found then raise exception 'Only the person who added this can remove it' using errcode = '42501'; end if;
  delete from public.recap_votes where asset_id = p_asset;
  update public.recaps set cover_path = null where cover_path = (select media_path from public.recap_assets where id = p_asset);
end $$;

-- Curate: accept, hide, put back for review, move to a chapter, set its place, edit the caption.
create or replace function public.recap_curate(p_asset uuid, p_status text default null, p_chapter uuid default null, p_clear_chapter boolean default false,
  p_position integer default null, p_caption text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.recap_assets; x public.experiences;
begin
  select * into a from public.recap_assets where id = p_asset;
  if a.id is null or a.status = 'removed' or not public.experience_manager(public.recap_experience(a.recap_id)) then
    raise exception 'Only the creator and producers can arrange this recap' using errcode = '42501';
  end if;
  select * into x from public.experiences where id = public.recap_experience(a.recap_id);
  if x.state = 'preserved' then raise exception 'This experience is preserved' using errcode = '22023'; end if;
  if p_status is not null and p_status not in ('submitted', 'accepted', 'hidden') then raise exception 'Unknown status' using errcode = '22023'; end if;
  if p_chapter is not null and not exists (select 1 from public.recap_chapters c where c.id = p_chapter and c.recap_id = a.recap_id) then
    raise exception 'Unknown chapter' using errcode = '22023';
  end if;
  update public.recap_assets set
    status = coalesce(p_status, status),
    chapter_id = case when p_clear_chapter then null else coalesce(p_chapter, chapter_id) end,
    position = coalesce(p_position, position),
    caption = coalesce(left(p_caption, 300), caption),
    updated_at = now()
  where id = a.id;
end $$;

create or replace function public.recap_update(p_recap uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.recaps; v_cover text := p_patch ->> 'cover_path';
begin
  select * into r from public.recaps where id = p_recap;
  if r.id is null or not public.experience_manager(r.experience_id) then raise exception 'Only the creator and producers can change this recap' using errcode = '42501'; end if;
  if (select state from public.experiences where id = r.experience_id) = 'preserved' then raise exception 'This experience is preserved' using errcode = '22023'; end if;
  if p_patch ? 'mode' and public.experience_role(r.experience_id) <> 'creator' then raise exception 'Only the creator can change how people collaborate' using errcode = '42501'; end if;
  if v_cover is not null and not exists (select 1 from public.recap_assets a where a.recap_id = r.id and a.media_path = v_cover and a.status = 'accepted') then
    raise exception 'Pick the cover from accepted photos and videos' using errcode = '22023';
  end if;
  update public.recaps set
    title = coalesce(nullif(btrim(p_patch ->> 'title'), ''), title),
    mode = coalesce(p_patch ->> 'mode', mode),
    story_note = coalesce(p_patch ->> 'story_note', story_note),
    cover_path = case when p_patch ? 'cover_path' then v_cover else cover_path end,
    updated_at = now()
  where id = r.id;
end $$;

-- Story Director: chapters with optional prompts. Pass p_id to edit; p_delete to remove (its assets keep no chapter).
create or replace function public.recap_chapter_save(p_recap uuid, p_id uuid default null, p_title text default null, p_prompt text default '',
  p_position integer default null, p_opens timestamptz default null, p_closes timestamptz default null, p_delete boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid := p_id;
begin
  if not public.experience_manager(public.recap_experience(p_recap)) then raise exception 'Only the creator and producers can edit chapters' using errcode = '42501'; end if;
  if p_id is not null and not exists (select 1 from public.recap_chapters where id = p_id and recap_id = p_recap) then raise exception 'Unknown chapter' using errcode = '22023'; end if;
  if p_delete then delete from public.recap_chapters where id = p_id; return p_id; end if;
  if p_id is null then
    if (select count(*) from public.recap_chapters where recap_id = p_recap) >= 30 then raise exception 'Up to 30 chapters' using errcode = '22023'; end if;
    insert into public.recap_chapters (recap_id, position, title, prompt, opens_at, closes_at)
    values (p_recap, coalesce(p_position, (select coalesce(max(position) + 1, 0) from public.recap_chapters where recap_id = p_recap)),
            btrim(p_title), coalesce(p_prompt, ''), p_opens, p_closes)
    returning id into v_id;
  else
    update public.recap_chapters set title = coalesce(nullif(btrim(p_title), ''), title), prompt = coalesce(p_prompt, prompt),
      position = coalesce(p_position, position), opens_at = p_opens, closes_at = p_closes where id = p_id;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------- creative contention
create or replace function public.recap_vote(p_asset uuid, p_value integer) returns void
language plpgsql security definer set search_path = '' as $$
declare a public.recap_assets; r public.recaps;
begin
  select * into a from public.recap_assets where id = p_asset;
  select * into r from public.recaps where id = a.recap_id;
  if a.id is null or a.status = 'removed' or coalesce(public.experience_role(r.experience_id), 'viewer') = 'viewer' then
    raise exception 'Only contributors can vote' using errcode = '42501';
  end if;
  if r.mode <> 'contention' then raise exception 'Voting is off for this recap' using errcode = '22023'; end if;
  if p_value = 0 then delete from public.recap_votes where asset_id = a.id and user_id = auth.uid(); return; end if;
  if p_value not in (-1, 1) then raise exception 'Vote up or down' using errcode = '22023'; end if;
  insert into public.recap_votes (asset_id, user_id, value) values (a.id, auth.uid(), p_value)
  on conflict (asset_id, user_id) do update set value = excluded.value, created_at = now();
end $$;

create or replace function public.recap_suggest(p_recap uuid, p_kind text, p_asset uuid default null, p_body text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare r public.recaps; v_id uuid;
begin
  select * into r from public.recaps where id = p_recap;
  if r.id is null or coalesce(public.experience_role(r.experience_id), 'viewer') = 'viewer' then raise exception 'Only contributors can suggest' using errcode = '42501'; end if;
  if r.mode <> 'contention' then raise exception 'Suggestions are off for this recap' using errcode = '22023'; end if;
  if p_asset is not null and not exists (select 1 from public.recap_assets a where a.id = p_asset and a.recap_id = r.id and a.status <> 'removed') then
    raise exception 'Unknown photo or video' using errcode = '22023';
  end if;
  if (select count(*) from public.recap_suggestions s where s.recap_id = r.id and s.author = auth.uid() and s.status = 'open') >= 20 then
    raise exception 'You have 20 open suggestions; wait for the creator to look at them' using errcode = '53400';
  end if;
  insert into public.recap_suggestions (recap_id, author, kind, asset_id, body) values (r.id, auth.uid(), p_kind, p_asset, left(btrim(coalesce(p_body, '')), 500))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.recap_suggestion_decide(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.recap_suggestions;
begin
  select * into s from public.recap_suggestions where id = p_id;
  if s.id is null or not public.experience_manager(public.recap_experience(s.recap_id)) then raise exception 'Only the creator and producers decide' using errcode = '42501'; end if;
  if p_status not in ('applied', 'dismissed') then raise exception 'Unknown decision' using errcode = '22023'; end if;
  update public.recap_suggestions set status = p_status, decided_by = auth.uid(), decided_at = now() where id = s.id;
end $$;

-- ---------------------------------------------------------------- assistance and production
-- Arrange by time (no AI): places accepted assets in capture order within each chapter. Recorded as a job with its
-- measured size. Running it twice on the same set does the same thing.
create or replace function public.recap_auto_arrange(p_recap uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.experience_manager(public.recap_experience(p_recap)) then raise exception 'Only the creator and producers can arrange this recap' using errcode = '42501'; end if;
  with o as (select a.id, (row_number() over (partition by a.chapter_id order by a.captured_at, a.created_at, a.id) - 1) * 10 pos
               from public.recap_assets a where a.recap_id = p_recap and a.status = 'accepted')
  update public.recap_assets a set position = o.pos, updated_at = now() from o where a.id = o.id;
  get diagnostics n = row_count;
  insert into public.recap_jobs (recap_id, kind, idempotency_key, status, attempts, units, requested_by)
  values (p_recap, 'arrange', 'arrange:' || p_recap || ':' || md5(coalesce((select string_agg(id::text, ',' order by id) from public.recap_assets where recap_id = p_recap and status = 'accepted'), '')),
          'done', 1, jsonb_build_object('assets', n), auth.uid())
  on conflict (idempotency_key) do update set attempts = public.recap_jobs.attempts + 1, updated_at = now();
  return n;
end $$;

-- The published order: chapters by position, then each asset's place, then capture time.
create or replace function public.recap_edit_list(p_recap uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('asset_id', a.id, 'media_path', a.media_path, 'kind', a.kind, 'chapter_id', a.chapter_id,
           'caption', a.caption, 'contributor', a.contributor, 'captured_at', a.captured_at)
         order by coalesce(c.position, 1000), a.position nulls last, a.captured_at, a.id), '[]')
  from public.recap_assets a left join public.recap_chapters c on c.id = a.chapter_id
  where a.recap_id = p_recap and a.status = 'accepted' $$;
revoke execute on function public.recap_edit_list(uuid) from public, anon, authenticated;

-- Publish a new version from the accepted assets. Idempotent: publishing the same edit again returns the same version.
create or replace function public.recap_publish(p_recap uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare r public.recaps; x public.experiences; v_items jsonb; v_key text; v_job public.recap_jobs; v_version integer; mem uuid;
begin
  select * into r from public.recaps where id = p_recap for update;
  if r.id is null or not public.experience_manager(r.experience_id) then raise exception 'Only the creator and producers can publish' using errcode = '42501'; end if;
  select * into x from public.experiences where id = r.experience_id;
  if x.state <> 'production' then raise exception 'Start production before publishing' using errcode = '22023'; end if;
  if x.hidden_at is not null then raise exception 'This experience isn''t available' using errcode = '42501'; end if;
  v_items := public.recap_edit_list(r.id);
  if jsonb_array_length(v_items) = 0 then raise exception 'Accept at least one photo or video first' using errcode = '22023'; end if;
  v_key := 'publish:' || r.id || ':' || md5(v_items::text || coalesce(r.cover_path, '') || r.title);
  select * into v_job from public.recap_jobs where idempotency_key = v_key;
  if v_job.id is not null and v_job.status = 'done' then
    v_version := (v_job.result ->> 'version')::integer;
  else
    v_version := coalesce((select max(version) from public.recap_versions where recap_id = r.id), 0) + 1;
    insert into public.recap_versions (recap_id, version, items, chapters, cover_path, created_by)
    values (r.id, v_version, v_items,
            coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'position', c.position) order by c.position) from public.recap_chapters c where c.recap_id = r.id), '[]'),
            coalesce(r.cover_path, v_items -> 0 ->> 'media_path'), auth.uid());
    insert into public.recap_jobs (recap_id, kind, idempotency_key, status, attempts, units, result, requested_by)
    values (r.id, 'publish', v_key, 'done', 1,
            jsonb_build_object('assets', jsonb_array_length(v_items), 'contributors', (select count(distinct e ->> 'contributor') from jsonb_array_elements(v_items) e)),
            jsonb_build_object('version', v_version), auth.uid())
    on conflict (idempotency_key) do update set status = 'done', result = excluded.result, attempts = public.recap_jobs.attempts + 1, updated_at = now();
  end if;
  update public.recaps set published_version = v_version, published_at = now(), updated_at = now() where id = r.id;
  update public.experiences set state = 'published', state_changed_at = now(), updated_at = now() where id = x.id;
  for mem in select user_id from public.experience_members where experience_id = x.id and status = 'active' loop
    perform public.recap_notify(mem, 'recap_published', auth.uid(), x.id, 'recap-pub:' || r.id || ':' || v_version);
  end loop;
  return v_version;
end $$;

-- ---------------------------------------------------------------- reads (run as the caller; the row rules above apply)
create or replace function public.recap_person(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_path', p.avatar_path)
  from public.profiles p where p.id = p_user $$;
revoke execute on function public.recap_person(uuid) from public, anon;
grant execute on function public.recap_person(uuid) to authenticated;

-- Active member count and the first three names, for anyone who can see the experience (blocked people left out).
create or replace function public.experience_people(p_experience uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.experience_can_see(p_experience) then jsonb_build_object(
    'count', (select count(*) from public.experience_members m where m.experience_id = p_experience and m.status = 'active'),
    'preview', coalesce((select jsonb_agg(public.recap_person(t.user_id) order by t.o) from (
        select m.user_id, row_number() over (order by (m.role = 'creator') desc, m.created_at) o from public.experience_members m
        where m.experience_id = p_experience and m.status = 'active' and not public.is_blocked(auth.uid(), m.user_id)
        order by (m.role = 'creator') desc, m.created_at limit 3) t), '[]'))
  else jsonb_build_object('count', 0, 'preview', '[]'::jsonb) end $$;
revoke execute on function public.experience_people(uuid) from public, anon;
grant execute on function public.experience_people(uuid) to authenticated;

-- Card summary of an experience: the first three contributor names the caller may see, and the total ("Alex · Sam · Jordan · +97").
create or replace function public.experience_card(x public.experiences) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', x.id, 'short_code', x.short_code, 'source', x.source, 'event_id', x.event_id, 'community_id', x.community_id,
    'title', x.title, 'description', x.description, 'starts_at', x.starts_at, 'ends_at', x.ends_at, 'visibility', x.visibility,
    'state', x.state, 'state_changed_at', x.state_changed_at, 'hidden', x.hidden_at is not null,
    'owner', public.recap_person(x.owner),
    'my_role', public.experience_role(x.id),
    'my_status', (select m.status from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid()),
    'recap', (select jsonb_build_object('id', r.id, 'title', r.title, 'mode', r.mode, 'cover_path', r.cover_path,
                'published_version', r.published_version, 'published_at', r.published_at) from public.recaps r where r.experience_id = x.id),
    'contributors', (public.experience_people(x.id) -> 'count'),
    'preview', (public.experience_people(x.id) -> 'preview')) $$;
revoke execute on function public.experience_card(public.experiences) from public, anon;
grant execute on function public.experience_card(public.experiences) to authenticated;

-- The Recaps tab: yours, ones you can join (events you went to / are going to, your communities), and public recaps.
create or replace function public.recaps_home() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'mine', coalesce((select jsonb_agg(public.experience_card(t.r) order by t.sort_at desc) from (
        select x as r, x.starts_at sort_at from public.experiences x join public.experience_members m on m.experience_id = x.id
        where m.user_id = auth.uid() and m.status in ('active', 'invited', 'requested') order by x.starts_at desc limit 60) t), '[]'),
    'suggested', coalesce((select jsonb_agg(public.experience_card(t.r) order by t.sort_at desc) from (
        select x as r, x.starts_at sort_at from public.experiences x
        where x.hidden_at is null and x.state <> 'preserved' and x.visibility <> 'private'
          and not exists (select 1 from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid())
          and public.experience_eligible(x.id) is not null
          and x.starts_at > now() - interval '60 days'
        order by x.starts_at desc limit 20) t), '[]'),
    'public', coalesce((select jsonb_agg(public.experience_card(t.r) order by t.sort_at desc) from (
        select x as r, x.state_changed_at sort_at from public.experiences x join public.recaps r on r.experience_id = x.id
        where x.visibility = 'public' and x.hidden_at is null and r.published_version is not null and not public.is_blocked(auth.uid(), x.owner)
        order by x.state_changed_at desc limit 20) t), '[]'))
  where auth.uid() is not null $$;
revoke execute on function public.recaps_home() from public, anon;
grant execute on function public.recaps_home() to authenticated;

-- The caller's own signals (a wrapper so the read above never exposes anyone else's).
create or replace function public.experience_signals_me(p_experience uuid) returns jsonb
language sql stable security definer set search_path = '' as $$ select public.experience_signals(p_experience, auth.uid()) $$;
revoke execute on function public.experience_signals_me(uuid) from public, anon;
grant execute on function public.experience_signals_me(uuid) to authenticated;

create or replace function public.experience_limits(p_experience uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', (public.studio_plan_for(x.owner)).name, 'limits', (public.studio_plan_for(x.owner)).limits,
    'members', (select count(*) from public.experience_members m where m.experience_id = x.id and m.status = 'active'),
    'assets', (select count(*) from public.recap_assets a join public.recaps r on r.id = a.recap_id where r.experience_id = x.id and a.status <> 'removed'))
  from public.experiences x where x.id = p_experience and public.experience_manager(x.id) $$;
revoke execute on function public.experience_limits(uuid) from public, anon;
grant execute on function public.experience_limits(uuid) to authenticated;

-- One experience by id or short code: the card plus chapters, my signals and what I may do.
create or replace function public.experience_get(p_key text) returns jsonb
language sql stable set search_path = '' as $$
  select public.experience_card(x) || jsonb_build_object(
    'eligible_via', public.experience_eligible(x.id),
    'signals', case when auth.uid() is not null then (
        select jsonb_build_object('registered', (s ->> 'registered')::boolean, 'ticket_holder', (s ->> 'ticket_holder')::boolean,
                                  'checked_in', (s ->> 'checked_in')::boolean, 'community_member', (s ->> 'community_member')::boolean)
        from (select public.experience_signals_me(x.id) s) q) end,
    'consented', (select m.consent_at is not null from public.experience_members m where m.experience_id = x.id and m.user_id = auth.uid()),
    'can_manage', public.experience_manager(x.id),
    'chapters', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'position', c.position, 'title', c.title, 'prompt', c.prompt,
                  'opens_at', c.opens_at, 'closes_at', c.closes_at) order by c.position) from public.recap_chapters c join public.recaps r on r.id = c.recap_id where r.experience_id = x.id), '[]'),
    'story_note', (select r.story_note from public.recaps r where r.experience_id = x.id),
    'counts', (select jsonb_build_object(
        'accepted', count(*) filter (where a.status = 'accepted'), 'submitted', count(*) filter (where a.status = 'submitted'),
        'mine', count(*) filter (where a.contributor = auth.uid() and a.status <> 'removed'))
      from public.recap_assets a join public.recaps r on r.id = a.recap_id where r.experience_id = x.id),
    'requests', case when public.experience_manager(x.id) then (select count(*) from public.experience_members m where m.experience_id = x.id and m.status = 'requested') end,
    'limits', case when public.experience_manager(x.id) then public.experience_limits(x.id) end)
  from public.experiences x
  where (x.id::text = p_key or x.short_code = lower(p_key)) and not public.is_blocked(auth.uid(), x.owner) $$;

revoke execute on function public.experience_get(text) from public, anon;
grant execute on function public.experience_get(text) to authenticated;

-- The multi-perspective timeline, oldest first by capture time, paged by (captured_at, id).
create or replace function public.recap_timeline(p_recap uuid, p_status text default null, p_after_at timestamptz default null,
  p_after_id uuid default null, p_limit integer default 60, p_contributor uuid default null) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'media_path', a.media_path, 'kind', a.kind, 'captured_at', a.captured_at,
      'chapter_id', a.chapter_id, 'caption', a.caption, 'status', a.status, 'position', a.position, 'mine', a.contributor = auth.uid(),
      'contributor', public.recap_person(a.contributor),
      'score', (select coalesce(sum(v.value), 0) from public.recap_votes v where v.asset_id = a.id),
      'my_vote', (select v.value from public.recap_votes v where v.asset_id = a.id and v.user_id = auth.uid()))
    order by a.captured_at, a.id), '[]')
  from (select a.* from public.recap_assets a
        where a.recap_id = p_recap and a.status <> 'removed'
          and (p_status is null or a.status = p_status)
          and (p_contributor is null or a.contributor = p_contributor)
          and not public.is_blocked(auth.uid(), a.contributor)
          and (p_after_at is null or (a.captured_at, a.id) > (p_after_at, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
        order by a.captured_at, a.id limit least(greatest(coalesce(p_limit, 60), 1), 200)) a $$;
revoke execute on function public.recap_timeline(uuid, text, timestamptz, uuid, integer, uuid) from public, anon;
grant execute on function public.recap_timeline(uuid, text, timestamptz, uuid, integer, uuid) to authenticated;

-- Contributor directory, paged by (name, id): handles thousands of contributors without loading them all.
create or replace function public.experience_contributors(p_experience uuid, p_after_name text default null, p_after_id uuid default null,
  p_limit integer default 50, p_status text default 'active') returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('user', public.recap_person(t.user_id), 'role', t.role, 'via', t.via, 'status', t.status,
      'sort_name', t.sort_name, 'assets', (select count(*) from public.recap_assets a join public.recaps r on r.id = a.recap_id
                                          where r.experience_id = p_experience and a.contributor = t.user_id and a.status = 'accepted'))
    order by t.sort_name, t.user_id), '[]')
  from (select m.user_id, m.role, m.via, m.status, lower(coalesce(nullif(p.display_name, ''), p.username, '')) sort_name
        from public.experience_members m join public.profiles p on p.id = m.user_id
        where m.experience_id = p_experience and m.status = coalesce(p_status, 'active')
          and public.experience_can_see(p_experience)
          and (coalesce(p_status, 'active') = 'active' or public.experience_manager(p_experience))
          and not public.is_blocked(auth.uid(), m.user_id)
          and (p_after_name is null or (lower(coalesce(nullif(p.display_name, ''), p.username, '')), m.user_id) > (p_after_name, coalesce(p_after_id, '00000000-0000-0000-0000-000000000000'::uuid)))
        order by 5, m.user_id limit least(greatest(coalesce(p_limit, 50), 1), 200)) t $$;
revoke execute on function public.experience_contributors(uuid, text, uuid, integer, text) from public, anon;
grant execute on function public.experience_contributors(uuid, text, uuid, integer, text) to authenticated;

-- A published version, minus anything its contributor has since removed or the creator hid.
create or replace function public.recap_version_get(p_recap uuid, p_version integer default null) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('recap_id', v.recap_id, 'version', v.version, 'created_at', v.created_at, 'chapters', v.chapters,
    'cover_path', case when exists (select 1 from public.recap_assets a where a.recap_id = v.recap_id and a.media_path = v.cover_path and a.status = 'accepted') then v.cover_path end,
    'items', coalesce((select jsonb_agg(e.item || jsonb_build_object('contributor', public.recap_person((e.item ->> 'contributor')::uuid)) order by e.ord)
        from jsonb_array_elements(v.items) with ordinality e(item, ord)
        join public.recap_assets a on a.id = (e.item ->> 'asset_id')::uuid and a.status = 'accepted'
        where not public.is_blocked(auth.uid(), a.contributor)), '[]'),
    'versions', (select jsonb_agg(w.version order by w.version desc) from public.recap_versions w where w.recap_id = v.recap_id))
  from public.recap_versions v join public.recaps r on r.id = v.recap_id
  where v.recap_id = p_recap and v.version = coalesce(p_version, r.published_version) $$;
revoke execute on function public.recap_version_get(uuid, integer) from public, anon;
grant execute on function public.recap_version_get(uuid, integer) to authenticated;

create or replace function public.recap_suggestions_list(p_recap uuid, p_status text default 'open') returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'asset_id', s.asset_id, 'body', s.body, 'status', s.status,
      'created_at', s.created_at, 'author', public.recap_person(s.author),
      'asset_path', (select a.media_path from public.recap_assets a where a.id = s.asset_id and a.status <> 'removed')) order by s.created_at desc), '[]')
  from public.recap_suggestions s where s.recap_id = p_recap and (p_status is null or s.status = p_status) $$;
revoke execute on function public.recap_suggestions_list(uuid, text) from public, anon;
grant execute on function public.recap_suggestions_list(uuid, text) to authenticated;

-- My Studio plan, limits and usage.
create or replace function public.my_studio() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plan', jsonb_build_object('id', p.id, 'name', p.name, 'limits', p.limits),
    'until', (select max(e.ends_at) from public.studio_entitlements e where e.user_id = auth.uid() and e.plan_id = p.id and e.revoked_at is null and now() < e.ends_at),
    'active_experiences', (select count(*) from public.experiences x where x.owner = auth.uid() and x.state <> 'preserved'),
    'tiers', (select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'price_cents', t.price_cents,
                'active', t.active, 'limits', t.limits) order by t.sort) from public.plans t where t.audience = 'studio'))
  from (select (public.studio_plan_for(auth.uid())).*) p where auth.uid() is not null $$;
revoke execute on function public.my_studio() from public, anon;
grant execute on function public.my_studio() to authenticated;

-- ---------------------------------------------------------------- admin
create or replace function public.recaps_admin_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'experiences_by_state', coalesce((select jsonb_object_agg(state, n) from (select state, count(*) n from public.experiences group by state) s), '{}'),
    'experiences_by_source', coalesce((select jsonb_object_agg(source, n) from (select source, count(*) n from public.experiences group by source) s), '{}'),
    'hidden', (select count(*) from public.experiences where hidden_at is not null),
    'members_active', (select count(*) from public.experience_members where status = 'active'),
    'assets_by_status', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from public.recap_assets group by status) s), '{}'),
    'versions', (select count(*) from public.recap_versions),
    'jobs_by_status', coalesce((select jsonb_object_agg(kind || ':' || status, n) from (select kind, status, count(*) n from public.recap_jobs group by kind, status) s), '{}'),
    'job_cost_cents_reported', (select sum(cost_cents) from public.recap_jobs where cost_cents is not null),
    'entitlements_current', coalesce((select jsonb_object_agg(plan_id || ':' || source, n) from (
        select plan_id, source, count(*) n from public.studio_entitlements where revoked_at is null and now() between starts_at and ends_at group by plan_id, source) s), '{}'),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'short_code', x.short_code, 'title', x.title, 'state', x.state, 'source', x.source,
        'visibility', x.visibility, 'hidden', x.hidden_at is not null, 'created_at', x.created_at, 'owner', public.recap_person(x.owner),
        'members', (select count(*) from public.experience_members m where m.experience_id = x.id and m.status = 'active'),
        'assets', (select count(*) from public.recap_assets a join public.recaps r on r.id = a.recap_id where r.experience_id = x.id and a.status <> 'removed'),
        'reports', (select count(*) from public.reports rp where rp.entity_type = 'recap' and rp.entity_id = x.id))
      order by x.created_at desc) from (select * from public.experiences order by created_at desc limit 50) x), '[]'),
    'failed_jobs', coalesce((select jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'recap_id', j.recap_id, 'error', j.error, 'at', j.updated_at) order by j.id desc)
      from (select * from public.recap_jobs where status = 'failed' order by id desc limit 20) j), '[]'));
end $$;

create or replace function public.experience_moderate(p_experience uuid, p_hide boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  update public.experiences set hidden_at = case when p_hide then now() end, updated_at = now() where id = p_experience;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), case when p_hide then 'recaps.hide' else 'recaps.unhide' end, 'experience', p_experience, '{}'::jsonb);
end $$;

create or replace function public.recap_asset_moderate(p_asset uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  update public.recap_assets set status = 'hidden', updated_at = now() where id = p_asset and status <> 'removed';
  insert into public.audit_log (actor, action, entity_type, entity_id, detail) values (auth.uid(), 'recaps.hide_asset', 'recap_asset', p_asset, '{}'::jsonb);
end $$;

create or replace function public.studio_grant(p_user uuid, p_plan text, p_days integer, p_note text default '') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  if not exists (select 1 from public.plans where id = p_plan and audience = 'studio') then raise exception 'Unknown Studio plan' using errcode = '22023'; end if;
  if p_days not between 1 and 3660 then raise exception 'Between 1 and 3660 days' using errcode = '22023'; end if;
  insert into public.studio_entitlements (user_id, plan_id, ends_at, source, note, granted_by)
  values (p_user, p_plan, now() + make_interval(days => p_days), 'grant', left(coalesce(p_note, ''), 300), auth.uid()) returning id into v_id;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'studio.grant', 'profile', p_user, jsonb_build_object('plan', p_plan, 'days', p_days));
  return v_id;
end $$;

-- Prices and limits are data: admins edit them. A paid tier can be listed (active) only with a price.
create or replace function public.studio_plan_update(p_plan text, p_price_cents integer, p_limits jsonb, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Admins only' using errcode = '42501'; end if;
  update public.plans set price_cents = p_price_cents, limits = coalesce(p_limits, limits), active = p_active, updated_at = now()
   where id = p_plan and audience = 'studio';
  if not found then raise exception 'Unknown Studio plan' using errcode = '22023'; end if;
  insert into public.audit_log (actor, action, entity_type, entity_id, detail)
  values (auth.uid(), 'studio.plan_update', 'plan', null, jsonb_build_object('plan', p_plan, 'price_cents', p_price_cents, 'active', p_active, 'limits', p_limits));
end $$;

-- ---------------------------------------------------------------- grants
do $$ declare f text; begin
  foreach f in array array[
    'public.experience_create(text, uuid, uuid, text, text, timestamptz, timestamptz, text, text)',
    'public.experience_update(uuid, jsonb)', 'public.experience_join(uuid, boolean)', 'public.experience_invite(uuid, uuid, text)',
    'public.experience_decide(uuid, uuid, boolean)', 'public.experience_consent(uuid)', 'public.experience_set_role(uuid, uuid, text)',
    'public.experience_leave(uuid)', 'public.experience_set_state(uuid, text)',
    'public.recap_add_asset(uuid, text, text, timestamptz, text, uuid)', 'public.recap_remove_my_asset(uuid)',
    'public.recap_curate(uuid, text, uuid, boolean, integer, text)', 'public.recap_update(uuid, jsonb)',
    'public.recap_chapter_save(uuid, uuid, text, text, integer, timestamptz, timestamptz, boolean)',
    'public.recap_vote(uuid, integer)', 'public.recap_suggest(uuid, text, uuid, text)', 'public.recap_suggestion_decide(uuid, text)',
    'public.recap_auto_arrange(uuid)', 'public.recap_publish(uuid)',
    'public.recaps_admin_overview()', 'public.experience_moderate(uuid, boolean)', 'public.recap_asset_moderate(uuid)',
    'public.studio_grant(uuid, text, integer, text)', 'public.studio_plan_update(text, integer, jsonb, boolean)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- Retention: documented, not enforced. Nothing is deleted until the owner approves a policy and code to apply it exists.
insert into public.retention_policies (category, description, purpose, basis, period, action, enforceable, approved)
values ('recap_unaccepted', 'Recap contributions that were never accepted, after the recap was published or preserved.',
        'Keep storage costs down without touching anything that is part of a published recap.', 'closed', interval '180 days', 'delete', false, false)
on conflict (category) do nothing;

-- Lifecycle by time, every 5 minutes.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-recaps-tick', '*/5 * * * *', 'select public.recaps_tick()');
  end if;
exception when others then null;
end $$;
