-- Migration 94: videos stored in R2.
--
-- When Cloudflare Stream will not take an upload, the app stores the video in R2 (media-url kind 'video', checked on
-- arrival: MP4/MOV/WebM, 200 MB). media_objects' type rule for the media bucket only listed pictures and sounds, so the
-- record of every such video was refused ("Could not record the file") and the post failed. The rule now also allows
-- those three video types. Everything else in the rule is unchanged; no rows are touched.

alter table public.media_objects drop constraint if exists media_objects_content_type_check;
alter table public.media_objects add constraint media_objects_content_type_check check (
  content_type ~ '^[a-z]+/[A-Za-z0-9.+-]{1,100}$'
  and (
    bucket = 'attachments'
    or (bucket = 'evidence' and content_type = any (array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']))
    or (bucket = 'media' and content_type ~ '^(image/(jpeg|png|webp|gif)|audio/(mpeg|mp4|x-m4a|aac|wav|x-wav|ogg|opus|flac|webm)|video/(mp4|quicktime|webm))$')
  )
);
