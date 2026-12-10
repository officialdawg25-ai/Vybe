-- Migration 95: voice and video calls in group chats, and screen sharing in any call.
--
--   Group calls reuse public.calls (the same table, rooms, token function and LiveKit project as one-to-one calls). A group
--   call is a row with is_group = true and no callee; who is in it lives in public.call_participants. Starting a call joins
--   you and rings every other member of the group chat (people you have blocked, or who blocked you, are not rung). Anyone
--   in the group can join while the call is on, up to 8 people on video or 16 on voice (LiveKit enforces the same cap on
--   the room). The call ends when the last person leaves, or when LiveKit reports the room finished.
--   Group calls are NOT end-to-end encrypted: they use LiveKit's normal transport encryption. One-to-one calls keep their
--   existing optional end-to-end encryption unchanged.
--   Screen sharing needs no database change (call tokens already allow publishing a screen); it is live only and nothing
--   is recorded or stored.
-- Additive: one new table, two new columns, callee may now be empty for group rows only. Switch: group_calls.

insert into public.feature_switches (key, note) values
  ('group_calls', 'Voice and video calls in group chats')
on conflict (key) do nothing;

alter table public.calls add column if not exists is_group boolean not null default false;
alter table public.calls add column if not exists max_participants integer check (max_participants is null or max_participants between 2 and 16);
alter table public.calls alter column callee drop not null;
alter table public.calls drop constraint if exists calls_callee_shape;
alter table public.calls add constraint calls_callee_shape check ((is_group and callee is null) or (not is_group and callee is not null));
create index if not exists calls_group_live_idx on public.calls (conversation_id, created_at desc) where is_group and status = 'active';

create table if not exists public.call_participants (
  call_id uuid not null references public.calls(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'invited' check (status in ('invited', 'joined', 'declined', 'left', 'missed')),
  invited_at timestamptz not null default now(),
  joined_at timestamptz,
  left_at timestamptz,
  primary key (call_id, user_id)
);
create index if not exists call_participants_user_idx on public.call_participants (user_id, invited_at desc);
alter table public.call_participants enable row level security;

-- Am I in this group call's chat? (definer: reads calls and conversation_members without recursing through policies)
create or replace function public.call_group_member(p_call uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.calls c join public.conversation_members m on m.conversation_id = c.conversation_id
                 where c.id = p_call and c.is_group and m.user_id = auth.uid())
$$;
revoke execute on function public.call_group_member(uuid) from public, anon;
grant execute on function public.call_group_member(uuid) to authenticated;

drop policy if exists call_participants_read on public.call_participants;
create policy call_participants_read on public.call_participants for select to authenticated
  using (user_id = auth.uid() or public.call_group_member(call_id));
revoke all on public.call_participants from anon, authenticated;
grant select on public.call_participants to authenticated;

-- Members of a group chat can see that chat's group calls (to join one that is on). One-to-one calls stay private to the two people.
drop policy if exists calls_read_group on public.calls;
create policy calls_read_group on public.calls for select to authenticated
  using (is_group and public.is_conversation_member(conversation_id));

-- Ends a group call once nobody is left in it; whoever was still only invited is marked missed.
create or replace function public.call_group_close_if_empty(p_call uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.call_participants where call_id = p_call and status = 'joined') then return; end if;
  update public.calls set status = 'ended', ended_at = now() where id = p_call and is_group and status = 'active';
  update public.call_participants set status = 'missed' where call_id = p_call and status = 'invited';
end $$;
revoke execute on function public.call_group_close_if_empty(uuid) from public, anon, authenticated;

create or replace function public.start_group_call(p_conversation uuid, p_kind text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.calls; recent integer; cap integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  if not public.feature_on('group_calls') then raise exception 'Group calls are switched off for now.'; end if;
  if p_kind not in ('audio', 'video') then raise exception 'Choose a voice or video call'; end if;
  if not public.is_conversation_member(p_conversation) then raise exception 'You are not in this conversation'; end if;
  if not exists (select 1 from public.conversations where id = p_conversation and is_group) then raise exception 'Use a normal call for one-to-one chats'; end if;
  -- A call left open by a crashed phone stops counting after 6 hours.
  update public.calls set status = 'ended', ended_at = now() where conversation_id = p_conversation and is_group and status = 'active' and created_at < now() - interval '6 hours';
  select * into c from public.calls where conversation_id = p_conversation and is_group and status = 'active' order by created_at desc limit 1;
  if found then
    perform public.call_join(c.id);
    return jsonb_build_object('id', c.id, 'room', c.room, 'kind', c.kind, 'is_group', true, 'max_participants', c.max_participants, 'existing', true);
  end if;
  select count(*) into recent from public.calls where caller = me and created_at > now() - interval '1 minute';
  if recent >= 6 then raise exception 'Too many calls. Please wait a moment.'; end if;
  cap := case when p_kind = 'video' then 8 else 16 end;
  insert into public.calls (conversation_id, caller, callee, kind, status, answered_at, is_group, max_participants)
    values (p_conversation, me, null, p_kind, 'active', now(), true, cap) returning * into c;
  insert into public.call_participants (call_id, user_id, status, joined_at) values (c.id, me, 'joined', now());
  insert into public.call_participants (call_id, user_id)
    select c.id, m.user_id from public.conversation_members m
    where m.conversation_id = p_conversation and m.user_id <> me and not public.is_blocked(me, m.user_id)
    on conflict do nothing;
  return jsonb_build_object('id', c.id, 'room', c.room, 'kind', c.kind, 'is_group', true, 'max_participants', cap, 'existing', false);
end $$;

create or replace function public.call_join(p_call uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.calls; n integer;
begin
  if me is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into c from public.calls where id = p_call and is_group for update;
  if not found or not public.is_conversation_member(c.conversation_id) then raise exception 'Call not found'; end if;
  if c.status <> 'active' or c.created_at < now() - interval '6 hours' then raise exception 'This call has ended'; end if;
  if exists (select 1 from public.call_participants where call_id = p_call and user_id = me and status = 'joined') then return; end if;
  if exists (select 1 from public.conversation_members m where m.conversation_id = c.conversation_id and m.user_id <> me and public.is_blocked(me, m.user_id)
             and exists (select 1 from public.call_participants p where p.call_id = p_call and p.user_id = m.user_id and p.status = 'joined')) then
    raise exception 'Someone you blocked, or who blocked you, is on this call';
  end if;
  select count(*) into n from public.call_participants where call_id = p_call and status = 'joined';
  if n >= coalesce(c.max_participants, 8) then raise exception 'This call is full'; end if;
  insert into public.call_participants (call_id, user_id, status, joined_at) values (p_call, me, 'joined', now())
    on conflict (call_id, user_id) do update set status = 'joined', joined_at = now(), left_at = null;
end $$;

create or replace function public.call_decline(p_call uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.call_participants set status = 'declined' where call_id = p_call and user_id = auth.uid() and status = 'invited';
end $$;

create or replace function public.call_leave(p_call uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.call_participants set status = 'left', left_at = now() where call_id = p_call and user_id = auth.uid() and status = 'joined';
  perform public.call_group_close_if_empty(p_call);
end $$;

-- LiveKit says the room is empty and closed: the group call is over.
create or replace function public.call_room_finished(p_room text) returns void
language plpgsql security definer set search_path = '' as $$
declare id_ uuid;
begin
  select id into id_ from public.calls where room = p_room and is_group and status = 'active';
  if id_ is null then return; end if;
  update public.call_participants set status = 'left', left_at = now() where call_id = id_ and status = 'joined';
  perform public.call_group_close_if_empty(id_);
end $$;
revoke execute on function public.call_room_finished(text) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.call_room_finished(text) to service_role; end if;
end $$;

-- Ending a group call from the old "end call" path only means leaving it; one-to-one behaviour is unchanged.
create or replace function public.end_call(p_call uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.calls;
begin
  if exists (select 1 from public.calls where id = p_call and is_group) then perform public.call_leave(p_call); return; end if;
  select * into c from public.calls where id = p_call and (caller = auth.uid() or callee = auth.uid()) for update;
  if not found then raise exception 'Call not found'; end if;
  if c.status = 'ringing' then
    update public.calls set status = case when c.caller = auth.uid() then 'cancelled' else 'declined' end, ended_at = now() where id = c.id;
  elsif c.status = 'active' then
    update public.calls set status = 'ended', ended_at = now() where id = c.id;
  end if;
end $$;

-- The token function asks this before minting a LiveKit token. One-to-one rules are unchanged; in a group call only people
-- who have joined (through call_join) get a token, while the call is on.
create or replace function public.call_token_gate(p_call uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.calls; p public.profiles;
begin
  if auth.uid() is null then raise exception 'Sign in' using errcode = '28000'; end if;
  select * into c from public.calls where id = p_call;
  if found and c.is_group then
    if not exists (select 1 from public.call_participants where call_id = c.id and user_id = auth.uid() and status = 'joined') then raise exception 'Join the call first'; end if;
    if c.status <> 'active' or c.created_at < now() - interval '6 hours' then raise exception 'This call has ended'; end if;
    select * into p from public.profiles where id = auth.uid();
    return jsonb_build_object('room', c.room, 'kind', c.kind, 'name', coalesce(nullif(p.display_name, ''), p.username), 'role', 'member',
                              'is_group', true, 'max_participants', coalesce(c.max_participants, 8));
  end if;
  if not found or not (c.caller = auth.uid() or c.callee = auth.uid()) then raise exception 'Call not found'; end if;
  if c.status = 'ringing' and c.created_at < now() - interval '60 seconds' then raise exception 'This call has ended'; end if;
  if c.status not in ('ringing', 'active') then raise exception 'This call has ended'; end if;
  if c.status = 'ringing' and c.callee = auth.uid() then raise exception 'Answer the call first'; end if;
  select * into p from public.profiles where id = auth.uid();
  return jsonb_build_object('room', c.room, 'kind', c.kind, 'name', coalesce(nullif(p.display_name, ''), p.username),
                            'role', case when c.caller = auth.uid() then 'caller' else 'callee' end);
end $$;

revoke execute on function public.start_group_call(uuid, text), public.call_join(uuid), public.call_decline(uuid), public.call_leave(uuid),
  public.end_call(uuid), public.call_token_gate(uuid) from public, anon;
grant execute on function public.start_group_call(uuid, text), public.call_join(uuid), public.call_decline(uuid), public.call_leave(uuid),
  public.end_call(uuid), public.call_token_gate(uuid) to authenticated;

-- Realtime delivery of group-call invitations. Skipped where the publication does not exist.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'call_participants') then
    alter publication supabase_realtime add table public.call_participants;
  end if;
end $$;
