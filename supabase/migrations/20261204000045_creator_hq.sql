-- 45: Creator HQ foundation: one creator identity on top of the existing profile, with disciplines, a brand kit,
-- a portfolio and a career centre.
--
-- * creator_disciplines: the staff-curated list of disciplines (music, visual, film, performance, writing, design...).
-- * creator_profiles: turning Creator HQ on for a profile (1:1 with profiles; no second identity). Headline, about,
--   what the creator is open to, and who can see the creator page (everyone / followers / only me).
-- * creator_profile_disciplines: many disciplines per person, one marked primary.
-- * creator_brand_kits: Brand Studio: palette (hex), heading/body fonts from a fixed list, logo (own upload), tagline,
--   tone words.
-- * portfolio_items: a curated showcase of photos/videos (own uploads), own posts, or https links, each with its own
--   visibility, ordered by the creator.
-- * career_credits: credited work. A credit can name an organisation on VYBE; only that organisation's owner or an
--   admin can confirm it (career_credit_confirm). Editing what was confirmed clears the confirmation.
-- * career_goals: private to their owner.
--
-- Everything follows the profile rules already in place: nothing across a block, sign-in needed to read, and the
-- creator's own choice of who can see it. Media go through the existing media bucket; the media read rule is extended
-- so a visible portfolio photo or brand logo can be shown, using the same row rules as the tables themselves.
-- No money, no statistics and no made-up content: the only seed data is the discipline list.
--
-- Additive. Rollback: drop the seven tables, the functions creator_visible, creator_set_disciplines,
-- career_credit_confirm, trg_creator_media_guard, trg_career_credit_reset, and re-run media_select_visible from
-- migration 40.

-- ---------------------------------------------------------------- disciplines
create table if not exists public.creator_disciplines (
  slug text primary key check (slug ~ '^[a-z][a-z0-9-]{1,39}$'),
  label text not null check (length(label) between 2 and 60),
  category text not null check (category in ('music', 'visual', 'film', 'performance', 'writing', 'design', 'fashion', 'digital', 'culinary', 'other')),
  sort integer not null default 0,
  active boolean not null default true
);
alter table public.creator_disciplines enable row level security;
drop policy if exists creator_disciplines_read on public.creator_disciplines;
create policy creator_disciplines_read on public.creator_disciplines for select to authenticated using (true);
drop policy if exists creator_disciplines_staff on public.creator_disciplines;
create policy creator_disciplines_staff on public.creator_disciplines for all to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));
revoke all on public.creator_disciplines from anon, authenticated;
grant select, insert, update, delete on public.creator_disciplines to authenticated;

insert into public.creator_disciplines (slug, label, category, sort) values
  ('musician', 'Musician', 'music', 10), ('singer', 'Singer', 'music', 11), ('rapper', 'Rapper', 'music', 12),
  ('producer', 'Music producer', 'music', 13), ('dj', 'DJ', 'music', 14), ('songwriter', 'Songwriter', 'music', 15),
  ('sound-engineer', 'Sound engineer', 'music', 16),
  ('photographer', 'Photographer', 'visual', 20), ('visual-artist', 'Visual artist', 'visual', 21), ('illustrator', 'Illustrator', 'visual', 22),
  ('filmmaker', 'Filmmaker', 'film', 30), ('videographer', 'Videographer', 'film', 31), ('editor', 'Video editor', 'film', 32),
  ('actor', 'Actor', 'performance', 40), ('dancer', 'Dancer', 'performance', 41), ('comedian', 'Comedian', 'performance', 42),
  ('host', 'Host / MC', 'performance', 43), ('poet', 'Poet', 'writing', 50), ('writer', 'Writer', 'writing', 51),
  ('graphic-designer', 'Graphic designer', 'design', 60), ('fashion-designer', 'Fashion designer', 'fashion', 70),
  ('stylist', 'Stylist', 'fashion', 71), ('model', 'Model', 'fashion', 72), ('makeup-artist', 'Make-up artist', 'fashion', 73),
  ('content-creator', 'Content creator', 'digital', 80), ('podcaster', 'Podcaster', 'digital', 81), ('chef', 'Chef', 'culinary', 90)
on conflict (slug) do nothing;

-- ---------------------------------------------------------------- creator profile
create table if not exists public.creator_profiles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  headline text not null default '' check (length(headline) <= 120),
  about text not null default '' check (length(about) <= 2000),
  open_to text[] not null default '{}' check (open_to <@ array['bookings', 'collaborations', 'commissions', 'teaching']::text[]),
  visibility text not null default 'public' check (visibility in ('public', 'followers', 'private')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.creator_profiles enable row level security;

-- Who may see a creator's things: the owner; otherwise nobody across a block, then by the creator's choice.
create or replace function public.creator_visible(p_owner uuid, p_visibility text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    auth.uid() = p_owner or (
      not public.is_blocked(auth.uid(), p_owner) and (
        p_visibility = 'public'
        or (p_visibility = 'followers' and exists (select 1 from public.follows f
              where f.follower = auth.uid() and f.target_type = 'profile' and f.target_id = p_owner))
      )
    )
  );
$$;
revoke execute on function public.creator_visible(uuid, text) from public, anon;
grant execute on function public.creator_visible(uuid, text) to authenticated;

-- The creator page's own setting, used by disciplines, brand kit and credits.
create or replace function public.creator_page_visible(p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.creator_profiles c where c.user_id = p_owner and public.creator_visible(c.user_id, c.visibility));
$$;
revoke execute on function public.creator_page_visible(uuid) from public, anon;
grant execute on function public.creator_page_visible(uuid) to authenticated;

drop policy if exists creator_profiles_read on public.creator_profiles;
create policy creator_profiles_read on public.creator_profiles for select to authenticated
  using (public.creator_visible(user_id, visibility));
drop policy if exists creator_profiles_own on public.creator_profiles;
create policy creator_profiles_own on public.creator_profiles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.creator_profiles from anon, authenticated;
grant select, delete on public.creator_profiles to authenticated;
grant insert (user_id, headline, about, open_to, visibility), update (headline, about, open_to, visibility) on public.creator_profiles to authenticated;

-- ---------------------------------------------------------------- disciplines per creator
create table if not exists public.creator_profile_disciplines (
  user_id uuid not null references public.creator_profiles(user_id) on delete cascade,
  discipline text not null references public.creator_disciplines(slug),
  is_primary boolean not null default false,
  since_year integer check (since_year is null or since_year between 1900 and 2100),
  primary key (user_id, discipline)
);
create unique index if not exists creator_one_primary on public.creator_profile_disciplines (user_id) where is_primary;
create index if not exists creator_profile_disciplines_discipline_idx on public.creator_profile_disciplines (discipline);
alter table public.creator_profile_disciplines enable row level security;
drop policy if exists creator_disc_read on public.creator_profile_disciplines;
create policy creator_disc_read on public.creator_profile_disciplines for select to authenticated using (public.creator_page_visible(user_id));
revoke all on public.creator_profile_disciplines from anon, authenticated;
grant select on public.creator_profile_disciplines to authenticated;   -- written only through creator_set_disciplines

-- Replace the creator's disciplines in one go: [{discipline, since_year}], first one primary unless one says so.
create or replace function public.creator_set_disciplines(p_items jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); n integer; prim integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not exists (select 1 from public.creator_profiles where user_id = me) then raise exception 'Turn on Creator HQ first' using errcode = '42501'; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Expected a list' using errcode = '22023'; end if;
  n := jsonb_array_length(p_items);
  if n > 8 then raise exception 'Choose up to 8 disciplines' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) e where not exists (
      select 1 from public.creator_disciplines d where d.slug = e->>'discipline' and d.active)) then
    raise exception 'Unknown discipline' using errcode = '22023';
  end if;
  select count(*) into prim from jsonb_array_elements(p_items) e where (e->>'is_primary')::boolean is true;
  if prim > 1 then raise exception 'Only one primary discipline' using errcode = '22023'; end if;
  delete from public.creator_profile_disciplines where user_id = me;
  insert into public.creator_profile_disciplines (user_id, discipline, is_primary, since_year)
  select me, e->>'discipline',
         case when prim = 1 then coalesce((e->>'is_primary')::boolean, false) else ord = 1 end,
         nullif(e->>'since_year', '')::integer
  from jsonb_array_elements(p_items) with ordinality as x(e, ord)
  on conflict (user_id, discipline) do nothing;
end $$;
revoke execute on function public.creator_set_disciplines(jsonb) from public, anon;
grant execute on function public.creator_set_disciplines(jsonb) to authenticated;

-- ---------------------------------------------------------------- Brand Studio
create table if not exists public.creator_brand_kits (
  user_id uuid primary key references public.creator_profiles(user_id) on delete cascade,
  palette text[] not null default '{}' check (cardinality(palette) <= 6 and array_to_string(palette, ',') ~ '^(#[0-9a-f]{6}(,#[0-9a-f]{6})*)?$'),
  heading_font text not null default 'system' check (heading_font in ('system', 'serif', 'grotesk', 'mono', 'display', 'rounded')),
  body_font text not null default 'system' check (body_font in ('system', 'serif', 'grotesk', 'mono', 'display', 'rounded')),
  logo_path text check (logo_path is null or logo_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif)$'),
  tagline text not null default '' check (length(tagline) <= 140),
  tone text[] not null default '{}' check (cardinality(tone) <= 5 and array_to_string(tone, ',') ~ '^([a-z][a-z -]{1,23}(,[a-z][a-z -]{1,23})*)?$'),
  updated_at timestamptz not null default now()
);
alter table public.creator_brand_kits enable row level security;
drop policy if exists brand_kit_read on public.creator_brand_kits;
create policy brand_kit_read on public.creator_brand_kits for select to authenticated using (public.creator_page_visible(user_id));
drop policy if exists brand_kit_own on public.creator_brand_kits;
create policy brand_kit_own on public.creator_brand_kits for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.creator_brand_kits from anon, authenticated;
grant select, delete on public.creator_brand_kits to authenticated;
grant insert (user_id, palette, heading_font, body_font, logo_path, tagline, tone),
      update (palette, heading_font, body_font, logo_path, tagline, tone) on public.creator_brand_kits to authenticated;

-- ---------------------------------------------------------------- portfolio
create table if not exists public.portfolio_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  kind text not null check (kind in ('image', 'video', 'post', 'link')),
  media_path text check (media_path is null or media_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png|webp|avif|mp4|webm|mov)$'),
  post_id uuid references public.posts(id) on delete cascade,
  url text check (url is null or (url ~ '^https://[^\s/$.?#][^\s]*$' and length(url) <= 500)),
  title text not null check (length(btrim(title)) between 1 and 120),
  description text not null default '' check (length(description) <= 1000),
  discipline text references public.creator_disciplines(slug),
  sort integer not null default 0,
  visibility text not null default 'public' check (visibility in ('public', 'followers', 'private')),
  created_at timestamptz not null default now(),
  constraint portfolio_one_source check (
    (kind in ('image', 'video') and media_path is not null and post_id is null and url is null)
    or (kind = 'post' and post_id is not null and media_path is null and url is null)
    or (kind = 'link' and url is not null and media_path is null and post_id is null)),
  constraint portfolio_media_kind check (media_path is null
    or (kind = 'image' and media_path ~ '\.(jpg|jpeg|png|webp|avif)$') or (kind = 'video' and media_path ~ '\.(mp4|webm|mov)$'))
);
create index if not exists portfolio_items_user_idx on public.portfolio_items (user_id, sort, created_at);
create index if not exists portfolio_items_post_idx on public.portfolio_items (post_id);
create index if not exists portfolio_items_media_idx on public.portfolio_items (media_path);
create index if not exists portfolio_items_discipline_idx on public.portfolio_items (discipline);
alter table public.portfolio_items enable row level security;
drop policy if exists portfolio_read on public.portfolio_items;
create policy portfolio_read on public.portfolio_items for select to authenticated
  using (public.creator_visible(user_id, visibility) and public.creator_page_visible(user_id));
drop policy if exists portfolio_own on public.portfolio_items;
create policy portfolio_own on public.portfolio_items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.portfolio_items from anon, authenticated;
grant select, delete on public.portfolio_items to authenticated;
grant insert (user_id, kind, media_path, post_id, url, title, description, discipline, sort, visibility),
      update (title, description, discipline, sort, visibility) on public.portfolio_items to authenticated;

-- Portfolio media and brand logos must be the creator's own finished upload; a portfolio post must be their own post.
create or replace function public.trg_creator_media_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare p text;
begin
  if tg_table_name = 'portfolio_items' then
    p := new.media_path;
    if new.post_id is not null and not exists (select 1 from public.posts x where x.id = new.post_id and x.author = new.user_id) then
      raise exception 'Only your own posts can go in your portfolio' using errcode = '42501';
    end if;
  else
    if tg_op = 'UPDATE' and new.logo_path is not distinct from old.logo_path then return new; end if;
    p := new.logo_path;
  end if;
  if p is not null and (p not like new.user_id::text || '/%' or not public.media_uploaded(p)) then
    raise exception 'Upload the picture or video yourself first' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.trg_creator_media_guard() from public, anon, authenticated;
drop trigger if exists creator_media_guard on public.portfolio_items;
create trigger creator_media_guard before insert on public.portfolio_items for each row execute function public.trg_creator_media_guard();
drop trigger if exists creator_media_guard on public.creator_brand_kits;
create trigger creator_media_guard before insert or update on public.creator_brand_kits for each row execute function public.trg_creator_media_guard();

-- ---------------------------------------------------------------- career centre
create table if not exists public.career_credits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 140),
  role text not null check (length(btrim(role)) between 1 and 80),
  organisation_name text not null default '' check (length(organisation_name) <= 120),
  organization_id uuid references public.organizations(id) on delete set null,
  year integer check (year is null or year between 1900 and 2100),
  url text check (url is null or (url ~ '^https://[^\s/$.?#][^\s]*$' and length(url) <= 500)),
  confirmed_at timestamptz,
  confirmed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists career_credits_user_idx on public.career_credits (user_id, year desc nulls last);
create index if not exists career_credits_org_idx on public.career_credits (organization_id);
create index if not exists career_credits_confirmed_by_idx on public.career_credits (confirmed_by);
alter table public.career_credits enable row level security;
drop policy if exists career_credits_read on public.career_credits;
create policy career_credits_read on public.career_credits for select to authenticated
  using (public.creator_page_visible(user_id)
         or (organization_id is not null and public.org_role(organization_id) in ('owner', 'admin')));
drop policy if exists career_credits_own on public.career_credits;
create policy career_credits_own on public.career_credits for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.career_credits from anon, authenticated;
grant select, delete on public.career_credits to authenticated;
grant insert (user_id, title, role, organisation_name, organization_id, year, url),
      update (title, role, organisation_name, organization_id, year, url) on public.career_credits to authenticated;

-- Changing what was confirmed takes the confirmation away.
create or replace function public.trg_career_credit_reset() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.confirmed_at := null; new.confirmed_by := null; return new; end if;
  if (new.title, new.role, new.organization_id, new.year) is distinct from (old.title, old.role, old.organization_id, old.year)
     and new.confirmed_at is not distinct from old.confirmed_at then
    new.confirmed_at := null; new.confirmed_by := null;
  end if;
  return new;
end $$;
revoke execute on function public.trg_career_credit_reset() from public, anon, authenticated;
drop trigger if exists career_credit_reset on public.career_credits;
create trigger career_credit_reset before insert or update on public.career_credits for each row execute function public.trg_career_credit_reset();

-- The named organisation's owner or an admin confirms (or withdraws) a credit.
create or replace function public.career_credit_confirm(p_credit uuid, p_confirm boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); org uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select organization_id into org from public.career_credits where id = p_credit;
  if org is null or coalesce(public.org_role(org), '') not in ('owner', 'admin') then
    raise exception 'Only the organisation named on this credit can confirm it' using errcode = '42501';
  end if;
  update public.career_credits
     set confirmed_at = case when p_confirm then now() end, confirmed_by = case when p_confirm then me end
   where id = p_credit;
end $$;
revoke execute on function public.career_credit_confirm(uuid, boolean) from public, anon;
grant execute on function public.career_credit_confirm(uuid, boolean) to authenticated;

create table if not exists public.career_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.creator_profiles(user_id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 140),
  target_date date,
  status text not null default 'open' check (status in ('open', 'done', 'dropped')),
  created_at timestamptz not null default now()
);
create index if not exists career_goals_user_idx on public.career_goals (user_id, status);
alter table public.career_goals enable row level security;
drop policy if exists career_goals_own on public.career_goals;
create policy career_goals_own on public.career_goals for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.career_goals from anon, authenticated;
grant select, delete on public.career_goals to authenticated;
grant insert (user_id, title, target_date, status), update (title, target_date, status) on public.career_goals to authenticated;

-- ---------------------------------------------------------------- touch updated_at
create or replace function public.trg_creator_touch() returns trigger
language plpgsql set search_path = '' as $$ begin new.updated_at := now(); return new; end $$;
revoke execute on function public.trg_creator_touch() from public, anon, authenticated;
drop trigger if exists creator_touch on public.creator_profiles;
create trigger creator_touch before update on public.creator_profiles for each row execute function public.trg_creator_touch();
drop trigger if exists creator_touch on public.creator_brand_kits;
create trigger creator_touch before update on public.creator_brand_kits for each row execute function public.trg_creator_touch();

-- ---------------------------------------------------------------- media read rule: migration 40's plus portfolio and logos
drop policy if exists media_select_visible on storage.objects;
create policy media_select_visible on storage.objects for select to authenticated
  using (
    bucket_id = 'media' and (
      (storage.foldername(objects.name))[1] = (select auth.uid())::text
      or exists (select 1 from public.posts p where p.media_path = objects.name or p.music_path = objects.name)
      or exists (select 1 from public.post_media pm where pm.path = objects.name or pm.poster_path = objects.name or pm.display_path = objects.name)
      or exists (select 1 from public.comments c where c.audio_path = objects.name or c.video_path = objects.name)
      or exists (select 1 from public.profiles pr where pr.avatar_path = objects.name or pr.cover_path = objects.name or pr.avatar_motion_path = objects.name)
      or exists (select 1 from public.events e where e.cover_path = objects.name or e.hero_video_path = objects.name)
      or exists (select 1 from public.event_lineup l where l.image_path = objects.name)
      or exists (select 1 from public.communities c where c.cover_path = objects.name or c.avatar_path = objects.name)
      or exists (select 1 from public.memories m where m.media_path = objects.name or m.music_path = objects.name)
      or exists (select 1 from public.memory_replies r where r.audio_path = objects.name)
      or exists (select 1 from public.messages m where m.media_path = objects.name or m.audio_path = objects.name)
      or exists (select 1 from public.organizations o where o.avatar_path = objects.name or o.cover_path = objects.name)
      or exists (select 1 from public.media_assets a where a.organization_id is not null and (a.path = objects.name or a.thumb_path = objects.name))
      or exists (select 1 from public.event_evidence ev where ev.file_path = objects.name)
      or exists (select 1 from public.portfolio_items pi where pi.media_path = objects.name)
      or exists (select 1 from public.creator_brand_kits bk where bk.logo_path = objects.name)
    )
  );
