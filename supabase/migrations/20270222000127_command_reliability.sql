-- Command centre, part 5: error tracking, the last 24 hours, a live setup checklist, and two repairs found by looking at
-- production: scheduled calls that gave up after 5 seconds, and a slow answer when someone may not open a file.

-- ------------------------------------------------------------------ repair: refused files answered slowly
-- "media_path || '.jpg' = x" can't use an index and isn't leakproof, so every recap photo went through its permission check
-- before the path was compared. Comparing the plain column lets the index choose the row first. The rule itself is unchanged.
do $$ declare d text := pg_get_functiondef('public.media_visible_many(text[])'::regprocedure); n text; begin
  -- Only this line of the function as it is now: later migrations added files to it, and all of that stays.
  n := replace(d, $q$or exists (select 1 from public.recap_assets ra where (ra.media_path = x or ra.media_path || '.jpg' = x) and ra.status <> 'removed')$q$,
    $q$or exists (select 1 from public.recap_assets ra where ra.media_path = x and ra.status <> 'removed')
      or (right(x, 4) = '.jpg' and exists (select 1 from public.recap_assets ra where ra.media_path = left(x, -4) and ra.status <> 'removed'))$q$);
  if n = d and position('left(x, -4)' in d) = 0 then raise exception 'media_visible_many is not as expected; nothing was changed'; end if;
  if n <> d then execute n; end if;
end $$;

-- ------------------------------------------------------------------ repair: scheduled calls that give up too soon
-- The answer was thrown away after 5 seconds, so a failure could not be told from a slow success.
do $$ declare j record; c text; begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    for j in execute $q$ select jobname, schedule, command from cron.job where jobname in ('vybe-media-move', 'vybe-email', 'vybe-push') $q$ loop
      c := regexp_replace(j.command, ',\s*timeout_milliseconds := \d+', '');
      c := replace(c, 'body := ''{}''::jsonb,', 'body := ''{}''::jsonb, timeout_milliseconds := 60000,');
      if c <> j.command then perform cron.schedule(j.jobname, j.schedule, c); end if;
    end loop;
  end if;
exception when others then raise warning 'Schedules left as they were: %', sqlerrm; end $$;

-- ------------------------------------------------------------------ error tracking
-- One row per kind of error, never per person: no user, address, id, message text or link is kept.
create table if not exists public.app_errors (
  fingerprint text primary key, source text not null check (source in ('app', 'function')), place text not null, message text not null, stack text not null default '',
  status text not null default 'open' check (status in ('open', 'resolved', 'ignored')), total bigint not null default 1,
  first_at timestamptz not null default now(), last_at timestamptz not null default now(), first_release text not null default '', last_release text not null default '',
  note text not null default '' check (char_length(note) <= 1000), changed_by uuid, changed_at timestamptz, fixed_after text);
create index if not exists app_errors_seen on public.app_errors (status, last_at desc);
create table if not exists public.app_error_days (fingerprint text not null references public.app_errors(fingerprint) on delete cascade, day date not null, n integer not null default 1, primary key (fingerprint, day));
create table if not exists public.app_error_senders (user_id uuid primary key references auth.users(id) on delete cascade, hour timestamptz not null, n integer not null default 0);

/** Takes out anything that could point to a person or hold a secret. */
create or replace function public.error_clean(p text, p_max integer) returns text language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''),
    '[[:alnum:]._%+-]+@[[:alnum:].-]+', '<email>', 'g'),
    '(eyJ|sb_|sk_|sbp_|Bearer\s+)[[:alnum:]._~+/=-]+', '<secret>', 'g'),
    '\?[^\s)''"]*', '', 'g'),
    '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', '<id>', 'g'),
    '\+?\d[\d ()-]{7,}\d', '<number>', 'g'),
    '[^[:print:]\n]', '', 'g')), p_max)
$$;
create or replace function public.error_put(p_source text, p_place text, p_message text, p_stack text, p_release text) returns void language plpgsql security definer set search_path = '' as $$
declare m text := public.error_clean(p_message, 300); s text := public.error_clean(p_stack, 2000); pl text := left(regexp_replace(public.error_clean(p_place, 80), '[^a-zA-Z0-9/_<>-]', '', 'g'), 80); rel text := left(regexp_replace(coalesce(p_release, ''), '[^a-zA-Z0-9._-]', '', 'g'), 60); f text;
begin
  if m = '' then return; end if;
  f := md5(p_source || '|' || pl || '|' || regexp_replace(m, '\d+', '#', 'g'));
  -- A flood of invented errors can't fill the table.
  if not exists (select 1 from public.app_errors where fingerprint = f) and (select count(*) from public.app_errors where first_at > now() - interval '1 day') >= 300 then return; end if;
  insert into public.app_errors as e (fingerprint, source, place, message, stack, first_release, last_release) values (f, p_source, pl, m, s, rel, rel)
    on conflict (fingerprint) do update set total = e.total + 1, last_at = now(), last_release = excluded.last_release, stack = case when e.stack = '' then excluded.stack else e.stack end,
      -- Seen again in a release after the one it was fixed in: it is open again. Old copies of the app don't reopen it.
      status = case when e.status = 'resolved' and excluded.last_release <> coalesce(e.fixed_after, '') then 'open' else e.status end;
  insert into public.app_error_days as d (fingerprint, day) values (f, public.sa_day()) on conflict (fingerprint, day) do update set n = d.n + 1;
end $$;
/** Called by the app when something breaks on a screen. Signed-in people only, 20 an hour each; more is quietly dropped. */
create or replace function public.report_app_error(p_place text, p_message text, p_stack text default '', p_release text default '') returns void language plpgsql security definer set search_path = '' as $$
declare k integer;
begin
  if auth.uid() is null then return; end if;
  insert into public.app_error_senders as s (user_id, hour, n) values (auth.uid(), date_trunc('hour', now()), 1)
    on conflict (user_id) do update set n = case when s.hour = excluded.hour then s.n + 1 else 1 end, hour = excluded.hour returning n into k;
  if k <= 20 then perform public.error_put('app', p_place, p_message, p_stack, p_release); end if;
end $$;
/** Called by the edge functions with the service key. */
create or replace function public.report_function_error(p_name text, p_message text, p_stack text default '') returns void language sql security definer set search_path = '' as $$
  select public.error_put('function', p_name, p_message, p_stack, '')
$$;
create or replace function public.admin_errors(p_status text default 'open') returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.admin_require('engineering.view');
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select e.*, coalesce((select n from public.app_error_days d where d.fingerprint = e.fingerprint and d.day = public.sa_day()), 0) today,
      coalesce((select sum(n) from public.app_error_days d where d.fingerprint = e.fingerprint and d.day > public.sa_day() - 7), 0) week, (select username from public.profiles where id = e.changed_by) changed_by_name
      from public.app_errors e where p_status = 'all' or e.status = p_status order by e.last_at desc limit 200) x), '[]');
end $$;
create or replace function public.admin_error_set(p_fingerprint text, p_status text, p_note text default '') returns void language plpgsql security definer set search_path = '' as $$
declare e public.app_errors;
begin
  perform public.admin_require('engineering.manage');
  if p_status is null or p_status not in ('open', 'resolved', 'ignored') then raise exception 'Choose open, resolved or ignored' using errcode = '22023'; end if;
  select * into e from public.app_errors where fingerprint = p_fingerprint for update;
  if not found then raise exception 'No such error' using errcode = 'P0002'; end if;
  update public.app_errors set status = p_status, note = left(coalesce(p_note, ''), 1000), changed_by = auth.uid(), changed_at = now(), fixed_after = case when p_status = 'resolved' then last_release end where fingerprint = p_fingerprint;
  perform public.admin_audit('error.' || p_status, 'app_error', null, jsonb_build_object('error', e.message, 'place', e.place), jsonb_build_object('status', e.status), jsonb_build_object('status', p_status), nullif(p_note, ''), 'engineering.manage');
end $$;
create or replace function public.errors_purge() returns void language sql security definer set search_path = '' as $$
  delete from public.app_error_days where day < public.sa_day() - 90;
  delete from public.app_errors where last_at < now() - interval '180 days';
  delete from public.app_error_senders where hour < now() - interval '1 day';
$$;
insert into public.alert_rules (key, name, area, description, threshold, unit, window_minutes, severity, owner_role, escalate_minutes, auto_allowed, sql) values
  ('app_errors_new', 'New kinds of app errors', 'engineering', 'Kinds of errors first seen in the window, usually after a release.', 5, 'kinds', 60, 'high', 'infrastructure', 120, null, 'select count(*) from public.app_errors where source = ''app'' and status = ''open'' and first_at > now() - $1'),
  ('function_errors', 'A server function crashed', 'engineering', 'Edge functions that crashed in the window.', 1, 'kinds', 60, 'high', 'infrastructure', 60, null, 'select count(*) from public.app_errors where source = ''function'' and status = ''open'' and last_at > now() - $1')
on conflict (key) do update set name = excluded.name, area = excluded.area, description = excluded.description, unit = excluded.unit, sql = excluded.sql, auto_allowed = excluded.auto_allowed;

-- ------------------------------------------------------------------ figures at a large size
-- Measured with a million people: the two "different people over a period" figures took most of the time. Above
-- 200,000 people today's are counted once an hour, not every 10 minutes; the screen shows when each figure was measured.
do $$ declare d text := pg_get_functiondef('public.metrics_compute(date, text[])'::regprocedure); n text; begin
  n := replace(d, 'or key in (''dau'', ''wau'', ''mau'', ''users_returning'')) order by sort loop', 'or key in (''dau'', ''wau'', ''mau'', ''users_returning''))
     and not (p_keys is null and key in (''wau'', ''mau'') and p_day = public.sa_day() and (select reltuples from pg_class where oid = ''public.profiles''::regclass) > 200000
       and exists (select 1 from public.metric_days m where m.key = metric_definitions.key and m.day = p_day and m.error is null and m.computed_at > now() - interval ''55 minutes'')) order by sort loop');
  if n = d and position('55 minutes' in d) = 0 then raise exception 'metrics_compute is not as expected'; end if;
  if n <> d then execute n; end if;
end $$;

-- ------------------------------------------------------------------ the last 24 hours
create table if not exists public.metric_rolling (key text primary key references public.metric_definitions(key) on delete cascade, value numeric, previous numeric, error text, computed_at timestamptz not null default now());
create or replace function public.metrics_rolling() returns integer language plpgsql security definer set search_path = '' as $$
declare d record; v numeric; o numeric; e text; n integer := 0; t timestamptz := now();
begin
  for d in select * from public.metric_definitions where kind = 'flow' or key = 'dau' order by sort loop
    v := null; o := null; e := null;
    begin
      if d.key = 'dau' then select count(distinct user_id) into v from public.member_activity_days where day >= public.sa_day() - 1 and last_at > t - interval '24 hours' and source = 'recorded';
      else execute d.sql into v using t - interval '24 hours', t, public.sa_day(); execute d.sql into o using t - interval '48 hours', t - interval '24 hours', public.sa_day(); end if;
    exception when others then e := left(sqlerrm, 300); end;
    insert into public.metric_rolling as r (key, value, previous, error, computed_at) values (d.key, v, o, e, clock_timestamp())
      on conflict (key) do update set value = case when excluded.error is null then excluded.value else r.value end, previous = case when excluded.error is null then excluded.previous else r.previous end,
        error = excluded.error, computed_at = case when excluded.error is null then excluded.computed_at else r.computed_at end;
    n := n + 1;
  end loop;
  return n;
end $$;
/** The same figures as admin_metrics, with the last 24 hours in place of a calendar day. States (such as totals) are as they are now. */
create or replace function public.admin_metrics_24h(p_area text default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  r := public.admin_metrics(public.sa_day() - 1, public.sa_day(), p_area);   -- checks the permission and leaves out what the person may not see
  return r || jsonb_build_object('rolling', true, 'metrics', coalesce((select jsonb_agg(case when w.key is null then case when m ->> 'kind' = 'flow' then m || '{"value": null, "previous": null}' else m end
      else m || jsonb_build_object('value', w.value, 'previous', w.previous, 'error', w.error, 'updated_at', w.computed_at) end order by o)
    from jsonb_array_elements(r -> 'metrics') with ordinality x(m, o) left join public.metric_rolling w on w.key = m ->> 'key'), '[]'));
end $$;

-- ------------------------------------------------------------------ what is still to be set up, read live
create or replace function public.admin_readiness() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare o jsonb := '[]'; ok boolean; n integer; s text;
begin
  perform public.admin_require('overview.view');
  o := o || jsonb_build_object('key', 'admins', 'name', 'A second full administrator', 'ok', (select count(*) >= 2 from public.staff where role = 'admin'),
    'why', 'Two people are needed before sensitive changes can be approved by someone else, and so that one lost phone does not lock everyone out.', 'to', '/admin/security');
  o := o || jsonb_build_object('key', 'authenticator', 'name', 'Every full administrator has an authenticator app', 'ok',
    not exists (select 1 from public.staff st where st.role = 'admin' and not exists (select 1 from auth.mfa_factors f where f.user_id = st.user_id and f.status = 'verified')), 'why', 'Without it, a stolen password is enough to open the administration.', 'to', '/admin/security?tab=mine');
  o := o || jsonb_build_object('key', 'require_mfa', 'name', 'The second sign-in step is required', 'ok', public.setting_text('security.require_mfa', 'false') = 'true', 'why', 'Turn it on after every administrator has an authenticator app.', 'to', '/admin/config?q=second');
  o := o || jsonb_build_object('key', 'cloudflare', 'name', 'Cloudflare usage and billing connected', 'ok', exists (select 1 from public.providers where key = 'cloudflare_workers' and last_ok_at > now() - interval '2 days'),
    'why', 'Needs CLOUDFLARE_BILLING_TOKEN in the Supabase function secrets.', 'to', '/admin/providers');
  select string_agg(p.name, ', ' order by p.name) into s from public.providers p where p.key in ('supabase', 'livekit', 'google_maps', 'smtp', 'firebase')
     and not exists (select 1 from public.provider_costs c where c.provider = p.key and c.voided_at is null and c.period_end >= (date_trunc('month', public.sa_day()) - interval '1 month')::date);
  o := o || jsonb_build_object('key', 'bills', 'name', 'Last month''s bills entered', 'ok', s is null, 'why', coalesce('No bill yet for ' || s || '. Enter 0 if nothing was charged.', ''), 'to', '/admin/money?tab=bills');
  o := o || jsonb_build_object('key', 'budget', 'name', 'A monthly budget', 'ok', exists (select 1 from public.budgets), 'why', 'Spending alerts need a budget to compare with.', 'to', '/admin/money?tab=spend');
  begin
    execute $q$ select count(*) from cron.job where active and jobname in ('vybe-metrics', 'vybe-ops', 'vybe-ops-health', 'vybe-ops-providers', 'vybe-campaigns', 'vybe-errors-purge') $q$ into n; ok := n = 6;
  exception when others then ok := false; end;
  o := o || jsonb_build_object('key', 'jobs', 'name', 'Background jobs are registered', 'ok', ok, 'why', 'Figures, checks and alerts stop without them.', 'to', '/admin/engineering?tab=jobs');
  o := o || jsonb_build_object('key', 'checks', 'name', 'Health checks answered in the last 15 minutes', 'ok', exists (select 1 from public.health_checks where key = 'auth' and checked_at > now() - interval '15 minutes'), 'why', 'The admin-ops function is not being reached.', 'to', '/admin/engineering');
  return jsonb_build_object('items', o, 'done', (select count(*) from jsonb_array_elements(o) x where (x ->> 'ok')::boolean), 'total', jsonb_array_length(o));
end $$;

do $$ declare t text; f record; begin
  foreach t in array array['app_errors','app_error_days','app_error_senders','metric_rolling'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('error_clean','error_put','report_app_error','report_function_error','admin_errors','admin_error_set','errors_purge','metrics_rolling','admin_metrics_24h','admin_readiness') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'admin\_%' or f.proname = 'report_app_error' then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname = 'report_function_error' and exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
select public.metrics_rolling();
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-metrics-24h', '4-59/10 * * * *', 'select public.metrics_rolling()');
    perform cron.schedule('vybe-errors-purge', '45 2 * * *', 'select public.errors_purge()');
  end if;
exception when others then raise warning 'Scheduling failed: %', sqlerrm; end $$;
