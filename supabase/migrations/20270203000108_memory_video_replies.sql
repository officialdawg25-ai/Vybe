-- Migration 108 (update 116): video notes as replies to a memory, and replies readable only by the two people involved.
--  * memory_replies.video_path / video_ms: a reply can be a written message, a voice note or a video note. The file must be
--    in the writer's own folder, like a voice note. Additive only: existing replies and older apps are unaffected.
--  * Tightened: a memory reply's voice or video note is readable only by the person who sent it (their own folder, already
--    allowed) and the memory's owner. Before, anyone who had the file's path could get a link to a reply's voice note.
--    Nobody else ever showed these files (only the owner's activity sheet lists replies), so nothing that works stops.
-- Functions that exist are changed in place (only the named lines), so nothing else in them is replaced.
-- Rollback: alter table public.memory_replies drop column video_path, drop column video_ms (after removing video replies),
-- restore the two constraints below to their audio-only form and the media_visible_many line to
-- "or exists (select 1 from public.memory_replies r where r.audio_path = x)".

alter table public.memory_replies add column if not exists video_path text;
alter table public.memory_replies add column if not exists video_ms integer;
grant insert (video_path, video_ms) on public.memory_replies to authenticated;

alter table public.memory_replies drop constraint if exists memory_replies_check;
alter table public.memory_replies drop constraint if exists memory_replies_has_content;
alter table public.memory_replies add constraint memory_replies_has_content
  check (btrim(body) <> '' or audio_path is not null or video_path is not null);
alter table public.memory_replies drop constraint if exists memory_replies_video_valid;
alter table public.memory_replies add constraint memory_replies_video_valid
  check ((video_path is null) = (video_ms is null)
     and (video_ms is null or video_ms between 500 and 180000)
     and (video_path is null or video_path like author::text || '/%'));

create or replace function pg_temp.patch(fn regprocedure, old text, new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(fn);
begin
  if position(new in d) > 0 then return; end if;                       -- already done
  if position(old in d) = 0 then raise exception 'patch: passage not found in %', fn; end if;
  execute replace(d, old, new);
end $$;

select pg_temp.patch('public.media_visible_many(text[])',
  'or exists (select 1 from public.memory_replies r where r.audio_path = x)',
  'or exists (select 1 from public.memory_replies r join public.memories mm on mm.id = r.memory_id
                  where (r.audio_path = x or r.video_path = x) and mm.author = (select auth.uid()))');
-- A video reply's file counts as in use (so storage clean-up never removes it).
select pg_temp.patch('public.media_in_use(text)',
  'or exists (select 1 from public.memory_replies r where r.audio_path = x)',
  'or exists (select 1 from public.memory_replies r where r.audio_path = x or r.video_path = x)');
