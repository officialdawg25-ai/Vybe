-- 105: Stored videos go to R2 too, and Stream is back-filled from R2 (media incident 2026-12-11). No media file or media
--      reference is deleted or rewritten; only 3 stale copy-failure records are cleared (last statement).
--  * Until now the automatic copy (media-move) took pictures, sounds and chat files to R2, and left stored videos for
--    Cloudflare Stream. Stream has refused VYBE's token, so every stored video (and its 480p copy) was still played from
--    Supabase Storage, costing Supabase egress on every view. Videos in use are now copied to R2 as well (same key,
--    'media/<path>', size checked, SHA-256 recorded), after which media-url serves them from R2 through the media edge.
--    A ready Stream copy still wins when there is one (media-url checks Stream first).
--  * Rollback: re-create migration 53's r2_copy_pending (pictures, sounds, files only). Copies already made stay and keep working.
create or replace function public.r2_copy_pending()
returns table (bucket text, path text, owner uuid, content_type text, bytes bigint)
language sql stable security definer set search_path = '' as $$
  select o.bucket_id, o.name, ((storage.foldername(o.name))[1])::uuid,
         coalesce(nullif(o.metadata->>'mimetype', ''),
           case lower(substring(o.name from '\.([A-Za-z0-9]+)$'))
             when 'png' then 'image/png' when 'gif' then 'image/gif' when 'webp' then 'image/webp' when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg'
             when 'mp3' then 'audio/mpeg' when 'm4a' then 'audio/x-m4a' when 'aac' then 'audio/aac' when 'wav' then 'audio/wav' when 'ogg' then 'audio/ogg'
             when 'opus' then 'audio/opus' when 'flac' then 'audio/flac' when 'weba' then 'audio/webm'
             when 'mp4' then 'video/mp4' when 'm4v' then 'video/mp4' when 'mov' then 'video/quicktime' when 'webm' then 'video/webm'
             else 'application/octet-stream' end),
         coalesce((o.metadata->>'size')::bigint, 0)
    from storage.objects o
   where o.bucket_id in ('media', 'attachments')
     and o.name ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'
     and (o.bucket_id = 'attachments'
          or o.metadata->>'mimetype' in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
          or o.metadata->>'mimetype' ~ '^audio/'
          or o.metadata->>'mimetype' in ('video/mp4', 'video/quicktime', 'video/webm')
          or (coalesce(o.metadata->>'mimetype', '') = '' and o.name ~* '\.(jpe?g|png|webp|gif|mp3|m4a|aac|wav|ogg|opus|flac|weba|mp4|m4v|mov|webm)$'))
     and not exists (select 1 from public.media_objects m where m.path = o.name)
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'r2')
     and case when o.bucket_id = 'attachments' then exists (select 1 from public.messages m where m.file_path = o.name) else public.media_in_use(o.name) end;
$$;
revoke execute on function public.r2_copy_pending() from public, anon, authenticated;

-- Cloudflare Stream back-fill: also the videos that exist only in R2 (uploaded straight to R2 when Stream refused them),
-- so Stream ends up holding every video in use. The copy is fetched by Stream from R2 (stream.ts sourceUrl), not from
-- Supabase Storage. Same rules as before: in use, no Stream row yet, not a smaller copy, no recorded Stream failure.
create or replace function public.stream_copy_pending()
returns table (media_path text, owner uuid)
language sql stable security definer set search_path = '' as $$
  select o.name, ((storage.foldername(o.name))[1])::uuid
    from storage.objects o
   where o.bucket_id = 'media'
     and o.name ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,200}$'
     and (o.metadata->>'mimetype' like 'video/%' or (coalesce(o.metadata->>'mimetype', '') = '' and o.name ~* '\.(mp4|mov|webm|m4v)$'))
     and not exists (select 1 from public.stream_videos s where s.media_path = o.name)
     and not exists (select 1 from public.post_media pm where pm.display_path = o.name)
     and not exists (select 1 from public.media_copy_failures f where f.path = o.name and f.target = 'stream')
     and public.media_in_use(o.name)
  union
  select m.path, m.owner
    from public.media_objects m
   where m.bucket = 'media' and m.content_type like 'video/%' and m.owner is not null
     and not exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = m.path)   -- listed above
     and not exists (select 1 from public.stream_videos s where s.media_path = m.path)
     and not exists (select 1 from public.post_media pm where pm.display_path = m.path)
     and not exists (select 1 from public.media_copy_failures f where f.path = m.path and f.target = 'stream')
     and public.media_in_use(m.path);
$$;
revoke execute on function public.stream_copy_pending() from public, anon, authenticated;

-- Brand pictures set aside only because their bytes are another picture type than their name (a JPEG named .png): the copy
-- now keeps them under their real type, so their old failure is cleared and the next run copies them. Only those rows.
delete from public.media_copy_failures
 where target = 'r2' and error = 'The stored file is not the type its name says.'
   and path ~ '^(hero|promo|music|discover)/(o-[0-9a-f-]{36}/)?[0-9a-f-]{36}\.(jpg|png|webp)$';
