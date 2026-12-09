-- Migration 64: pushes go out the moment a notification is queued, not on the next cron minute.
-- One statement-level trigger on push_outbox asks pg_net to call push-send once per inserting statement (a fan-out of
-- thousands of rows is still one call). pg_net sends after the transaction commits, so the rows are there to claim.
-- The every-minute vybe-push job stays as the backstop for retries and anything a call missed. Additive only.
create or replace function public.trg_push_kick() returns trigger
language plpgsql security definer set search_path = '' as $$
declare w_url text; w_key text;
begin
  select url, key into w_url, w_key from vybe_private.workers where name = 'push' and url is not null;
  if w_url is null or not exists (select 1 from pg_extension where extname = 'pg_net') then return null; end if;
  execute 'select net.http_post(url := $1, body := ''{}''::jsonb, headers := $2)'
    using w_url, jsonb_build_object('Authorization', 'Bearer ' || w_key, 'Content-Type', 'application/json');
  return null;
exception when others then return null;   -- never let delivery plumbing block a notification
end $$;
drop trigger if exists push_kick on public.push_outbox;
create trigger push_kick after insert on public.push_outbox for each statement execute function public.trg_push_kick();
revoke execute on function public.trg_push_kick() from public, anon, authenticated;
