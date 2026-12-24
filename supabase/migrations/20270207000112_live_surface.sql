-- Migration 112: casual lives and STAGE shows.
--
-- The host says which one they are starting: a casual live appears on Home, a STAGE show in Reels > STAGE. Paid streams
-- are always STAGE shows (the app reads access = 'paid' as STAGE, so existing rows need no rewrite). Who may watch is
-- unchanged: visibility and row level security decide that. Nothing here changes or deletes data. Re-runnable.
alter table public.live_streams add column if not exists surface text not null default 'home';
alter table public.live_streams drop constraint if exists live_streams_surface_check;
alter table public.live_streams add constraint live_streams_surface_check check (surface in ('home', 'stage'));
grant insert (surface) on public.live_streams to authenticated;
