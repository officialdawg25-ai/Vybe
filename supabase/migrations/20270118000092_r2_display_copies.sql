-- Migration 92: photo posts were refused after pictures moved to Cloudflare R2.
--
-- Since migrations 51–52 the app uploads every picture, including the phone-sized display copy of a photo, to R2; the
-- media-url function records each confirmed upload in media_objects. media_uploaded() (the main file of a post) was
-- taught about media_objects then, but two other checks still looked only in Supabase Storage (storage.objects):
--   * post_media.display_path   → every photo post with a display copy failed ("The smaller copy has not finished
--                                  uploading"), the post was rolled back and the app showed "Couldn't share your post".
--   * profiles.avatar_motion_path → a moving profile picture stored in R2 would be refused the same way.
-- Both now also accept the member's own confirmed R2 upload of the right type (and, for the clip, size). Supabase Storage
-- files are still accepted as before. Only the two trigger functions change: no table, row or permission changes.

create or replace function public.trg_post_media_display_ok()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.display_path is null then return new; end if;
  if tg_op = 'UPDATE' and new.display_path is not distinct from old.display_path then return new; end if;
  if exists (select 1 from storage.objects o
             where o.bucket_id = 'media' and o.name = new.display_path
               and coalesce(o.metadata ->> 'mimetype', '') like (case when new.type = 'video' then 'video/%' else 'image/%' end)) then
    return new;
  end if;
  if exists (select 1 from public.media_objects m
             where m.path = new.display_path and m.bucket = 'media' and new.display_path like m.owner::text || '/%'
               and m.content_type like (case when new.type = 'video' then 'video/%' else 'image/%' end)) then
    return new;
  end if;
  raise exception 'The smaller copy has not finished uploading, or is not a % file', new.type using errcode = '23514';
end $$;

create or replace function public.trg_profiles_motion_ok()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.avatar_motion_path is null then return new; end if;
  if tg_op = 'UPDATE' and new.avatar_motion_path is not distinct from old.avatar_motion_path then return new; end if;
  if new.avatar_motion_path not like new.id::text || '/%' then
    raise exception 'A profile clip must be your own upload' using errcode = '23514';
  end if;
  if exists (select 1 from public.stream_videos s where s.media_path = new.avatar_motion_path and s.owner = new.id and s.status in ('queued', 'ready')) then
    return new;
  end if;
  if exists (select 1 from storage.objects o
             where o.bucket_id = 'media' and o.name = new.avatar_motion_path
               and coalesce(o.metadata ->> 'mimetype', '') in ('video/mp4', 'video/webm')
               and coalesce((o.metadata ->> 'size')::bigint, 0) <= 8 * 1024 * 1024) then
    return new;
  end if;
  if exists (select 1 from public.media_objects m
             where m.path = new.avatar_motion_path and m.bucket = 'media' and m.owner = new.id
               and m.content_type in ('video/mp4', 'video/webm') and m.bytes <= 8 * 1024 * 1024) then
    return new;
  end if;
  raise exception 'The clip has not finished uploading, or is not an MP4/WebM file of 8 MB or less' using errcode = '23514';
end $$;

revoke execute on function public.trg_post_media_display_ok() from public, anon, authenticated;
revoke execute on function public.trg_profiles_motion_ok() from public, anon, authenticated;
