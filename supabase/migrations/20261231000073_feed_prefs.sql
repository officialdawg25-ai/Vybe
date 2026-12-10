-- Migration 73: the viewer's own content controls (Reels and Home).
--   hide_post       this post is not shown to me again
--   not_interested  this post is hidden and its creator is shown less (ranking reads it)
--   mute            nothing from this person in my Reels or Home feed; they are not told, nothing else changes
-- Each row belongs to one member and only they can read or change it. Nobody else can tell what someone hid or muted.
create table if not exists public.feed_prefs (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('hide_post', 'not_interested', 'mute')),
  target_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, target_id)
);
create index if not exists feed_prefs_user_idx on public.feed_prefs (user_id, created_at desc);
alter table public.feed_prefs enable row level security;
revoke all on public.feed_prefs from anon, authenticated;
grant select, insert, delete on public.feed_prefs to authenticated;
drop policy if exists feed_prefs_own_select on public.feed_prefs;
create policy feed_prefs_own_select on public.feed_prefs for select to authenticated using (user_id = auth.uid());
drop policy if exists feed_prefs_own_insert on public.feed_prefs;
create policy feed_prefs_own_insert on public.feed_prefs for insert to authenticated with check (user_id = auth.uid() and (kind <> 'mute' or target_id <> auth.uid()));
drop policy if exists feed_prefs_own_delete on public.feed_prefs;
create policy feed_prefs_own_delete on public.feed_prefs for delete to authenticated using (user_id = auth.uid());
