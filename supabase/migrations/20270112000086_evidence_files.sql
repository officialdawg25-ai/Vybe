-- Migration 86: verification evidence files, in the private R2 bucket only.
--
-- A member asking VYBE to check something (migration 85) can now attach a document or picture (PDF, JPG, PNG or WebP,
-- up to 10 MB) as evidence. The file goes to the private bucket under 'evidence/<member>/r2-<id>.<ext>' through the
-- media-url function: never the public bucket, never a public URL. Only the member who added it and VYBE staff can open
-- it, through a 10-minute link the function signs after evidence_visible() says yes.
-- Retention: evidence rows are deleted 90 days after a decision, and at once on withdrawal (verification_housekeeping,
-- migration 85). From that moment the file can no longer be opened (no row, no link), and the next storage sweep deletes
-- it from R2 (media_in_use no longer counts it). Personal ID documents are still refused: no identity provider is connected.

alter table public.media_objects drop constraint if exists media_objects_bucket_check;
alter table public.media_objects add constraint media_objects_bucket_check check (bucket in ('media', 'attachments', 'evidence'));
alter table public.media_objects drop constraint if exists media_objects_content_type_check;
alter table public.media_objects add constraint media_objects_content_type_check check (
  content_type ~ '^[a-z]+/[A-Za-z0-9.+-]{1,100}$'
  and (bucket = 'attachments'
    or (bucket = 'evidence' and content_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp'))
    or (bucket = 'media' and content_type ~ '^(image/(jpeg|png|webp|gif)|audio/(mpeg|mp4|x-m4a|aac|wav|x-wav|ogg|opus|flac|webm))$')));

alter table public.verification_evidence drop constraint if exists verification_evidence_kind_check;
alter table public.verification_evidence add constraint verification_evidence_kind_check check (kind in ('link', 'reference', 'note', 'file'));
alter table public.verification_evidence drop constraint if exists verification_evidence_file_path;
alter table public.verification_evidence add constraint verification_evidence_file_path
  check (kind <> 'file' or value ~ '^[0-9a-f-]{36}/r2-[0-9a-f-]{36}\.(pdf|jpg|png|webp)$');

-- A file can only be evidence on the uploader's own request, and only once the upload was checked and recorded in the
-- evidence bucket (media-url 'confirm').
create or replace function public.verification_evidence_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'file' then
    if split_part(new.value, '/', 1) <> (select r.user_id::text from public.verification_requests r where r.id = new.request_id) then
      raise exception 'Only your own uploads can be evidence' using errcode = '42501';
    end if;
    if not exists (select 1 from public.media_objects m where m.path = new.value and m.bucket = 'evidence') then
      raise exception 'That file has not finished uploading';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.verification_evidence_guard() from public, anon, authenticated;
drop trigger if exists verification_evidence_guard on public.verification_evidence;
create trigger verification_evidence_guard before insert or update on public.verification_evidence
  for each row execute function public.verification_evidence_guard();

-- Who may open an evidence file: the member whose request it is on, or VYBE staff.
create or replace function public.evidence_visible(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.verification_evidence e join public.verification_requests r on r.id = e.request_id
     where e.kind = 'file' and e.value = p and (r.user_id = auth.uid() or public.is_admin()));
$$;
revoke execute on function public.evidence_visible(text) from public, anon;
grant execute on function public.evidence_visible(text) to authenticated;

-- Evidence files count as in use only while their evidence row exists; after the purge the sweep removes them.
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
      or exists (select 1 from public.recap_assets ra where ra.media_path = x and ra.status <> 'removed')
      or exists (select 1 from public.verification_evidence ve where ve.kind = 'file' and ve.value = x);
$$;
revoke execute on function public.media_in_use(text) from public, anon, authenticated;

-- Unused evidence uploads (never attached, or purged) are swept straight away rather than after a day.
create or replace function public.r2_orphans(p_limit integer default 50)
returns table (path text, bucket text)
language sql stable security definer set search_path = '' as $$
  select m.path, m.bucket from public.media_objects m
   where m.source = 'upload' and not public.media_in_use(m.path)
     and (m.created_at < now() - interval '1 day' or (m.bucket = 'evidence' and m.created_at < now() - interval '2 hours'))
   order by (m.bucket = 'evidence') desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke execute on function public.r2_orphans(integer) from public, anon, authenticated;
