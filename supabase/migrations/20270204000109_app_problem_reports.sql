-- Migration 109 (update 117): "Report a problem" and "Ask for help" from the App Centre reach VYBE's staff.
--  * app_problem_reports: what the member wrote, optionally the non-sensitive app details they agreed to attach (app and
--    Android version, update channel, the last update check's result, an error reference). Never tokens or private data:
--    the app only sends the fields listed in the diagnostics check below, each a short string.
--  * A member can send reports and read their own; only staff (is_staff) read everyone's and mark them handled.
--  * At most 10 reports an hour per member.
-- New table only: nothing that exists is changed. Rollback: drop table public.app_problem_reports cascade.

-- Only these short, non-sensitive fields may be attached (checked by the database, not only by the app).
create or replace function public.app_diagnostics_ok(d jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(d) = 'object' and octet_length(d::text) <= 2000
     and not exists (select 1 from jsonb_each(d) e
                      where e.key not in ('app_version', 'app_build', 'native_shell', 'web_build', 'platform', 'os_version', 'channel', 'last_check', 'last_check_at', 'error_ref', 'screen', 'network')
                         or jsonb_typeof(e.value) not in ('string', 'number', 'null')
                         or octet_length(e.value::text) > 200)
$$;

create table if not exists public.app_problem_reports (
  id uuid primary key default gen_random_uuid(),
  author uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  kind text not null default 'problem' check (kind in ('problem', 'question')),
  body text not null check (char_length(btrim(body)) between 5 and 2000),
  diagnostics jsonb check (diagnostics is null or public.app_diagnostics_ok(diagnostics)),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid references public.profiles(id) on delete set null
);
create index if not exists app_problem_reports_open_idx on public.app_problem_reports (created_at desc) where handled_at is null;
create index if not exists app_problem_reports_author_idx on public.app_problem_reports (author, created_at desc);
alter table public.app_problem_reports enable row level security;

drop policy if exists app_problem_reports_read on public.app_problem_reports;
create policy app_problem_reports_read on public.app_problem_reports for select to authenticated
  using (author = (select auth.uid()) or public.is_staff());
drop policy if exists app_problem_reports_ins on public.app_problem_reports;
create policy app_problem_reports_ins on public.app_problem_reports for insert to authenticated
  with check (author = (select auth.uid()) and handled_at is null and handled_by is null);
drop policy if exists app_problem_reports_staff on public.app_problem_reports;
create policy app_problem_reports_staff on public.app_problem_reports for update to authenticated
  using (public.is_staff()) with check (public.is_staff());

revoke all on public.app_problem_reports from anon, authenticated;
grant select on public.app_problem_reports to authenticated;
grant insert (kind, body, diagnostics) on public.app_problem_reports to authenticated;
grant update (handled_at, handled_by) on public.app_problem_reports to authenticated;

create or replace function public.trg_app_problem_reports_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.app_problem_reports where author = new.author and created_at > now() - interval '1 hour') >= 10 then
    raise exception 'Slow down a little.' using errcode = 'P0001';
  end if;
  new.handled_at := null; new.handled_by := null; new.created_at := now();
  return new;
end $$;
drop trigger if exists app_problem_reports_guard on public.app_problem_reports;
create trigger app_problem_reports_guard before insert on public.app_problem_reports for each row execute function public.trg_app_problem_reports_guard();
