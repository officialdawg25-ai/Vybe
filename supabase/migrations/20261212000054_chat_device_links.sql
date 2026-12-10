-- Automatic secure chat across devices (WhatsApp-style): a new phone or browser asks to join, one of the member's devices that
-- already holds the chat key approves it, and the key travels sealed for the new device only. No passphrase to type.
-- Additive and re-runnable. The server only relays sealed bytes: it cannot open them.

-- ---------------------------------------------------------------- audit actions for linking
alter table public.chat_key_events drop constraint if exists chat_key_events_action_check;
alter table public.chat_key_events add constraint chat_key_events_action_check check (action in
  ('create', 'rotate', 'recovery_key', 'passphrase', 'escrow_on', 'escrow_off', 'recovery_requested', 'recovery_cancelled', 'recovery_completed',
   'recovery_failed', 'device_link_requested', 'device_linked', 'device_link_denied'));

-- ---------------------------------------------------------------- link requests (short-lived, owner-only)
create table if not exists public.chat_device_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  device_key text not null check (device_key ~ '^[A-Za-z0-9+/]{80,200}=*$'),
  label text not null check (char_length(label) between 1 and 80),
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  payload text check (payload is null or char_length(payload) between 40 and 4000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes'
);
create index if not exists chat_device_links_user_idx on public.chat_device_links (user_id, created_at desc);
alter table public.chat_device_links enable row level security;
drop policy if exists chat_device_links_own on public.chat_device_links;
create policy chat_device_links_own on public.chat_device_links for select to authenticated using (user_id = auth.uid());
revoke all on public.chat_device_links from anon, authenticated;
grant select on public.chat_device_links to authenticated;

-- A new device asks to join. Only when the account already has a chat key (otherwise the device simply creates one).
create or replace function public.chat_link_request(p_device_key text, p_label text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); recent integer; nid uuid;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_device_key is null or p_device_key !~ '^[A-Za-z0-9+/]{80,200}=*$' then raise exception 'Invalid device key'; end if;
  if not exists (select 1 from public.chat_keys where user_id = me) then raise exception 'Secure chat is not set up on this account yet'; end if;
  delete from public.chat_device_links where user_id = me and (expires_at < now() or status <> 'pending');
  select count(*) into recent from public.chat_key_events where user_id = me and action = 'device_link_requested' and created_at > now() - interval '1 hour';
  if recent >= 10 then raise exception 'Too many new-device requests. Please wait a while.'; end if;
  insert into public.chat_device_links (user_id, device_key, label)
    values (me, p_device_key, left(coalesce(nullif(btrim(p_label), ''), 'New device'), 80)) returning id into nid;
  insert into public.chat_key_events (user_id, action, detail) values (me, 'device_link_requested', jsonb_build_object('label', left(coalesce(p_label, ''), 80)));
  perform public.notify(me, 'security', null, 'profile', me, 'dl:' || nid);
  return nid;
end $$;

-- One of the member's devices answers: the sealed key (approve) or null (deny). Pending and unexpired requests only.
create or replace function public.chat_link_answer(p_id uuid, p_payload text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if p_payload is not null and (char_length(p_payload) < 40 or char_length(p_payload) > 4000) then raise exception 'Invalid payload'; end if;
  update public.chat_device_links set status = case when p_payload is null then 'denied' else 'approved' end, payload = p_payload,
    expires_at = least(expires_at, now() + interval '5 minutes')
    where id = p_id and user_id = me and status = 'pending' and expires_at > now();
  if not found then raise exception 'This request has expired or was already answered'; end if;
  insert into public.chat_key_events (user_id, action) values (me, case when p_payload is null then 'device_link_denied' else 'device_linked' end);
end $$;

-- The new device collects its answer once; the row is removed as it is read.
create or replace function public.chat_link_take(p_id uuid) returns table (status text, payload text)
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); r record;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select l.status, l.payload, l.expires_at into r from public.chat_device_links l where l.id = p_id and l.user_id = me;
  if not found then status := 'expired'; payload := null; return next; return; end if;
  if r.status = 'pending' then
    status := case when r.expires_at < now() then 'expired' else 'pending' end; payload := null; return next; return;
  end if;
  delete from public.chat_device_links where id = p_id;
  status := r.status; payload := r.payload; return next;
end $$;

revoke execute on function public.chat_link_request(text, text), public.chat_link_answer(uuid, text), public.chat_link_take(uuid) from public, anon;
grant execute on function public.chat_link_request(text, text), public.chat_link_answer(uuid, text), public.chat_link_take(uuid) to authenticated;

-- Devices that can approve hear about new requests at once.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_device_links') then
    alter publication supabase_realtime add table public.chat_device_links;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.chat_device_links to service_role;
  end if;
end $$;
