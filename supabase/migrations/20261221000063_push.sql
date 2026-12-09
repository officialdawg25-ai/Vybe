-- Migration 63: Android push notifications (Firebase Cloud Messaging) as one more delivery channel for public.notifications.
-- No second notification system: notify() / notify_many() still decide who is told what (preferences, blocks, dedupe).
-- A trigger copies each new notification into push_outbox when the person has an active device and has not switched push
-- off (profiles.notif_prefs.push = false). The push-send Edge Function claims rows with a worker key, the same way
-- email-send drains email_outbox, and sends through FCM HTTP v1 with a service account kept in Edge Function secrets.
-- Device tokens are readable only by their owner; nobody writes either table directly. Additive only.

-- ---------------------------------------------------------------- devices
create table if not exists public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  token text not null unique check (char_length(token) between 20 and 4096),
  platform text not null default 'android' check (platform in ('android', 'ios')),
  app_version text check (char_length(app_version) <= 40),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  disabled_at timestamptz
);
create index if not exists push_devices_user_idx on public.push_devices (user_id) where disabled_at is null;
alter table public.push_devices enable row level security;
revoke all on public.push_devices from anon, authenticated;
grant select (id, platform, app_version, created_at, last_seen_at, disabled_at) on public.push_devices to authenticated;
drop policy if exists push_devices_own on public.push_devices;
create policy push_devices_own on public.push_devices for select to authenticated using (user_id = (select auth.uid()));

-- Registers (or re-activates) this phone for the signed-in member. A token belongs to one installed app; when someone else
-- signs in on the same phone it moves to them, so the previous account stops receiving pushes there.
create or replace function public.push_register(p_token text, p_platform text default 'android', p_app_version text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_token is null or char_length(p_token) not between 20 and 4096 or p_token ~ '\s' then raise exception 'Invalid device token'; end if;
  if (select count(*) from public.push_devices where user_id = me and disabled_at is null and token <> p_token) >= 10 then
    update public.push_devices set disabled_at = now()
     where id = (select id from public.push_devices where user_id = me and disabled_at is null order by last_seen_at limit 1);
  end if;
  insert into public.push_devices (user_id, token, platform, app_version)
  values (me, p_token, coalesce(nullif(p_platform, ''), 'android'), left(p_app_version, 40))
  on conflict (token) do update set user_id = me, platform = excluded.platform, app_version = excluded.app_version,
    last_seen_at = now(), disabled_at = null;
end $$;

-- Signing out or switching push off: this phone stops receiving pushes for this member.
create or replace function public.push_unregister(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update public.push_devices set disabled_at = now() where token = p_token and user_id = auth.uid() and disabled_at is null;
end $$;

-- ---------------------------------------------------------------- outbox
create table if not exists public.push_outbox (
  id bigint generated always as identity primary key,
  notification_id uuid not null unique references public.notifications(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  actor_id uuid references public.profiles(id) on delete set null,
  entity_type text,
  entity_id uuid,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  last_error text check (char_length(last_error) <= 500),
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists push_outbox_pending_idx on public.push_outbox (created_at) where status in ('pending', 'sending');
create index if not exists push_outbox_user_idx on public.push_outbox (user_id);
create index if not exists push_outbox_actor_idx on public.push_outbox (actor_id);
alter table public.push_outbox enable row level security;
revoke all on public.push_outbox from anon, authenticated;
drop policy if exists push_outbox_admin_read on public.push_outbox;
create policy push_outbox_admin_read on public.push_outbox for select to authenticated using (public.is_admin());
grant select on public.push_outbox to authenticated;

create or replace function public.trg_push_outbox() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_devices d where d.user_id = new.user_id and d.disabled_at is null)
     and coalesce((select (p.notif_prefs ->> 'push')::boolean from public.profiles p where p.id = new.user_id), true) then
    insert into public.push_outbox (notification_id, user_id, type, actor_id, entity_type, entity_id)
    values (new.id, new.user_id, new.type, new.actor_id, new.entity_type, new.entity_id)
    on conflict (notification_id) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists push_outbox on public.notifications;
create trigger push_outbox after insert on public.notifications for each row execute function public.trg_push_outbox();
revoke execute on function public.trg_push_outbox() from public, anon, authenticated;

-- ---------------------------------------------------------------- worker
create schema if not exists vybe_private;
revoke all on schema vybe_private from public, anon, authenticated;
insert into vybe_private.workers (name, key) values ('push', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text)) on conflict (name) do nothing;
-- Same project as the email worker: point push at push-send once email has a URL (set by hand when email was set up).
update vybe_private.workers p set url = regexp_replace(e.url, '/email-send$', '/push-send')
  from vybe_private.workers e where p.name = 'push' and p.url is null and e.name = 'email' and e.url ~ '/email-send$';

create or replace function public.push_worker_ok(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select w.key = p_key from vybe_private.workers w where w.name = 'push'), false) and coalesce(char_length(p_key), 0) >= 32;
$$;

-- Claims up to p_limit pushes with only what the message needs: type, who did it (display name), where to open, and the
-- person's active device tokens. No message text, chat content or email address.
create or replace function public.push_worker_claim(p_key text, p_limit integer default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare out jsonb;
begin
  if not public.push_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.push_outbox set status = 'failed', last_error = coalesce(last_error, 'Gave up after 5 attempts')
   where status in ('pending', 'sending') and attempts >= 5;
  update public.push_outbox set status = 'skipped', last_error = 'Older than a day'
   where status = 'pending' and created_at < now() - interval '1 day';
  with picked as (
    select id from public.push_outbox
     where (status = 'pending' or (status = 'sending' and claimed_at < now() - interval '10 minutes')) and attempts < 5
     order by created_at limit least(greatest(coalesce(p_limit, 50), 1), 100) for update skip locked),
  claimed as (
    update public.push_outbox x set status = 'sending', attempts = x.attempts + 1, claimed_at = now()
      from picked where x.id = picked.id returning x.*)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'type', c.type, 'entity_type', c.entity_type, 'entity_id', c.entity_id,
      'actor', coalesce(nullif(a.display_name, ''), a.username),
      'tokens', coalesce((select jsonb_agg(d.token) from public.push_devices d where d.user_id = c.user_id and d.disabled_at is null), '[]'::jsonb))), '[]'::jsonb)
    into out
    from claimed c
    left join public.profiles a on a.id = c.actor_id;
  return out;
end $$;

-- Reports one push: sent / pending (retry) / failed / skipped, and switches off tokens FCM said are gone.
create or replace function public.push_worker_done(p_key text, p_id bigint, p_status text, p_error text default null, p_dead_tokens text[] default '{}') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.push_worker_ok(p_key) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('sent', 'pending', 'failed', 'skipped') then raise exception 'bad status'; end if;
  update public.push_outbox set status = p_status, last_error = left(p_error, 500), sent_at = case when p_status = 'sent' then now() end
   where id = p_id and status = 'sending';
  if coalesce(cardinality(p_dead_tokens), 0) > 0 then
    update public.push_devices set disabled_at = now()
     where disabled_at is null and token = any (p_dead_tokens)
       and user_id = (select user_id from public.push_outbox where id = p_id);
  end if;
end $$;

-- Every minute while something is waiting, if pg_cron and pg_net are available and the worker URL is set.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('vybe-push', '* * * * *', $job$
      select net.http_post(url := w.url, body := '{}'::jsonb,
                           headers := jsonb_build_object('Authorization', 'Bearer ' || w.key, 'Content-Type', 'application/json'))
        from vybe_private.workers w
       where w.name = 'push' and w.url is not null
         and exists (select 1 from public.push_outbox where status in ('pending', 'sending') and attempts < 5)
    $job$);
  end if;
exception when others then null;
end $$;

-- ---------------------------------------------------------------- grants
revoke execute on function public.push_worker_ok(text), public.push_worker_claim(text, integer),
  public.push_worker_done(text, bigint, text, text, text[]) from public, anon, authenticated;
revoke execute on function public.push_register(text, text, text), public.push_unregister(text) from public, anon;
grant execute on function public.push_register(text, text, text), public.push_unregister(text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.push_worker_claim(text, integer), public.push_worker_done(text, bigint, text, text, text[]) to service_role;
  end if;
end $$;
