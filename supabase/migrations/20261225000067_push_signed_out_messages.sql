-- Migration 67: pushes reach a phone after its member signs out, and new chat messages are pushed.
--
-- Signed out: signing out no longer switches the phone's push off. It marks the device signed out, and from then on that
-- phone only gets a private line with no names in it ("You have a new message on VYBE", "Someone you follow is live").
-- Tapping it opens VYBE at sign-in. Signing in again (as anyone) makes it a normal device for that person. A phone that
-- stays signed out for 30 days stops getting pushes. Turning push off in Settings still switches it off completely.
--
-- Messages: a new message notifies the other people in the conversation once until they next read it (not once per
-- message), unless they muted the conversation or switched message notifications off. Chat text is never read here:
-- the notification carries only who sent it and which conversation. These rows feed push only; the Notifications
-- screen leaves them out (the Messages tab already shows unread chats). Additive only.

alter table public.push_devices add column if not exists signed_out_at timestamptz;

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
    last_seen_at = now(), disabled_at = null, signed_out_at = null;
end $$;

-- Signing out: keep private pushes coming to this phone.
create or replace function public.push_sign_out(p_token text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update public.push_devices set signed_out_at = now(), last_seen_at = now()
   where token = p_token and user_id = auth.uid() and disabled_at is null;
end $$;

-- Devices that count for delivery: active, and if signed out, for at most 30 days.
create or replace function public.push_device_live(d public.push_devices) returns boolean
language sql stable set search_path = '' as $$
  select d.disabled_at is null and (d.signed_out_at is null or d.signed_out_at > now() - interval '30 days')
$$;

create or replace function public.trg_push_outbox() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.push_devices d where d.user_id = new.user_id and public.push_device_live(d))
     and coalesce((select (p.notif_prefs ->> 'push')::boolean from public.profiles p where p.id = new.user_id), true) then
    insert into public.push_outbox (notification_id, user_id, type, actor_id, entity_type, entity_id)
    values (new.id, new.user_id, new.type, new.actor_id, new.entity_type, new.entity_id)
    on conflict (notification_id) do nothing;
  end if;
  return null;
end $$;

-- Claim now splits tokens: "tokens" (signed in: full line) and "private_tokens" (signed out: no names).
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
      'tokens', coalesce((select jsonb_agg(d.token) from public.push_devices d
                           where d.user_id = c.user_id and d.disabled_at is null and d.signed_out_at is null), '[]'::jsonb),
      'private_tokens', coalesce((select jsonb_agg(d.token) from public.push_devices d
                           where d.user_id = c.user_id and public.push_device_live(d) and d.signed_out_at is not null), '[]'::jsonb))), '[]'::jsonb)
    into out
    from claimed c
    left join public.profiles a on a.id = c.actor_id;
  return out;
end $$;

-- ---------------------------------------------------------------- chat messages
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in
  ('friend_request', 'friend_accepted', 'reaction', 'comment', 'event_invite', 'rsvp', 'community_join', 'new_event', 'event_update', 'event_cancelled', 'live_started',
   'post_tag', 'memory_reaction', 'memory_reply', 'verified', 'security', 'campaign', 'org_member', 'org_rsvp', 'org_follow',
   'ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback', 'sponsorship',
   'opportunity_application', 'application_update', 'credit_confirmed', 'split_invite', 'split_response', 'release_published',
   'booking_request', 'booking_update', 'stage_pass', 'stage_update',
   'recap_invite', 'recap_request', 'recap_joined', 'recap_activity', 'recap_published',
   'community_invite', 'community_request', 'community_approved', 'community_role', 'community_announcement',
   'message'));

create or replace function public.trg_message_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare m record;
begin
  for m in select cm.user_id, cm.last_read_at from public.conversation_members cm
            where cm.conversation_id = new.conversation_id and cm.user_id <> new.sender and not cm.muted loop
    perform public.notify(m.user_id, 'message', new.sender, 'message', new.conversation_id,
                          'msg:' || new.conversation_id || ':' || floor(extract(epoch from m.last_read_at))::bigint);
  end loop;
  return null;
exception when others then return null;   -- a notification problem must never stop a message being sent
end $$;
drop trigger if exists message_notify on public.messages;
create trigger message_notify after insert on public.messages for each row execute function public.trg_message_notify();

revoke execute on function public.trg_message_notify(), public.push_device_live(public.push_devices) from public, anon, authenticated;
revoke execute on function public.push_sign_out(text) from public, anon;
grant execute on function public.push_sign_out(text) to authenticated;
