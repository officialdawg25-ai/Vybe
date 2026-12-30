-- Command centre, part 3: providers, measured usage, actual and estimated spend, budgets, health checks, alerts and incidents.
-- Actual spend is only what a provider billed (invoice, billing API or gateway report). Anything worked out from usage is an estimate and says so.
-- No key or secret is stored here: only the NAMES of the secrets an integration needs.

create table if not exists public.providers (
  key text primary key, name text not null, family text not null, category text not null, purpose text not null, environment text not null default 'production',
  billing_model text not null, currency text not null default 'USD' check (currency in ('USD', 'ZAR')), billing_cycle text not null default 'monthly',
  plan text, plans text[] not null default '{}', secrets text[] not null default '{}', depends_on text[] not null default '{}',
  usage_api text not null check (usage_api in ('connected', 'needs_token', 'none', 'unknown')), billing_api text not null check (billing_api in ('connected', 'needs_token', 'none', 'unknown')),
  usage_note text not null default '', billing_note text not null default '', docs_url text, owner uuid, note text not null default '' check (char_length(note) <= 1000), active boolean not null default true, sort integer not null default 0,
  last_sync_at timestamptz, last_ok_at timestamptz, last_error text, failures integer not null default 0, retry_after timestamptz);
create table if not exists public.provider_usage_days (
  provider text not null references public.providers(key) on delete cascade, metric text not null, day date not null, qty numeric not null, unit text not null,
  source text not null check (source in ('measured', 'provider_api')), updated_at timestamptz not null default now(), primary key (provider, metric, day, source));
create table if not exists public.provider_costs (
  id uuid primary key default gen_random_uuid(), provider text not null references public.providers(key), service text not null default '', period_start date not null, period_end date not null check (period_end >= period_start),
  amount numeric(14, 4) not null, currency text not null check (currency in ('USD', 'ZAR')), kind text not null check (kind in ('invoice', 'billing_api', 'gateway')), reference text not null default '', note text not null default '',
  created_by uuid, created_at timestamptz not null default now(), voided_at timestamptz, voided_by uuid, void_reason text);
create unique index if not exists provider_costs_auto on public.provider_costs (provider, service, period_start, kind) where kind <> 'invoice';
create unique index if not exists provider_costs_invoice on public.provider_costs (provider, reference, service) where kind = 'invoice' and voided_at is null;
create index if not exists provider_costs_period on public.provider_costs (period_start, provider);
create table if not exists public.provider_prices (
  id bigint generated always as identity primary key, provider text not null references public.providers(key), plan text not null default 'standard', metric text not null, label text not null,
  usd numeric not null, per numeric not null default 1, free_month numeric not null default 0, combine text not null default 'sum' check (combine in ('sum', 'max', 'avg', 'flat')),
  source_url text not null, verified_on date not null, unique (provider, plan, metric));
create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(), scope text not null unique, monthly_amount numeric(14, 2) not null check (monthly_amount > 0), currency text not null check (currency in ('USD', 'ZAR')),
  thresholds integer[] not null default '{50,75,90,100}', updated_by uuid, updated_at timestamptz not null default now());
create table if not exists public.health_checks (
  key text primary key, provider text references public.providers(key), name text not null, area text not null, method text not null, status text not null default 'unknown' check (status in ('up', 'degraded', 'down', 'unknown')),
  latency_ms integer, detail text not null default '', checked_at timestamptz, since timestamptz, last_failure_at timestamptz, last_failure text);
create table if not exists public.health_history (key text not null references public.health_checks(key) on delete cascade, at timestamptz not null default now(), status text not null, latency_ms integer, primary key (key, at));
create table if not exists public.alert_rules (
  key text primary key, name text not null, area text not null, description text not null, threshold numeric not null, unit text not null default '', window_minutes integer not null default 60 check (window_minutes between 5 and 44640),
  severity text not null check (severity in ('info', 'warning', 'high', 'critical')), owner_role text not null references public.admin_roles(key), enabled boolean not null default true,
  escalate_minutes integer not null default 60 check (escalate_minutes between 0 and 10080), auto_action text check (auto_action in ('pause_ai')), auto_allowed text, sql text not null, last_value numeric, last_run_at timestamptz, last_error text, updated_by uuid);
create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(), rule_key text references public.alert_rules(key) on delete set null, dedupe text not null, severity text not null, title text not null, detail text not null default '', owner_role text not null,
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')), value numeric, opened_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  ack_by uuid, ack_at timestamptz, escalated_at timestamptz, resolved_at timestamptz, resolved_by uuid, resolution text, auto_done text);
create unique index if not exists alerts_live on public.alerts (dedupe) where status <> 'resolved';
create index if not exists alerts_opened on public.alerts (opened_at desc);
create table if not exists public.incidents (
  id uuid primary key default gen_random_uuid(), ref text not null unique, title text not null check (char_length(title) between 3 and 200), severity integer not null check (severity between 1 and 4),
  status text not null default 'investigating' check (status in ('investigating', 'identified', 'monitoring', 'resolved')), services text[] not null default '{}', owner uuid, alert_id uuid references public.alerts(id) on delete set null,
  started_at timestamptz not null default now(), resolved_at timestamptz, created_by uuid);
create table if not exists public.incident_updates (id bigint generated always as identity primary key, incident_id uuid not null references public.incidents(id) on delete cascade, status text not null, note text not null check (char_length(note) between 1 and 4000), author uuid, at timestamptz not null default now());
create index if not exists incident_updates_idx on public.incident_updates (incident_id, at);
create sequence if not exists public.incident_ref_seq;
create table if not exists public.release_log (id bigint generated always as identity primary key, kind text not null check (kind in ('deployment', 'database', 'maintenance')), ref text not null default '', title text not null check (char_length(title) between 3 and 300), at timestamptz not null default now(), ends_at timestamptz, by_user uuid);
-- Live rooms: only sessions in progress are kept per person; finished ones become minutes per room, event and organisation.
create table if not exists public.live_participants (room text not null, sid text not null, identity text, joined_at timestamptz not null, primary key (room, sid));
create table if not exists public.live_usage_days (day date not null, kind text not null check (kind in ('live', 'event', 'space', 'call', 'other')), ref text not null, event_id uuid, organization_id uuid, minutes numeric not null default 0, joins integer not null default 0, primary key (day, kind, ref));
create index if not exists live_usage_event on public.live_usage_days (event_id) where event_id is not null;
create index if not exists live_usage_org on public.live_usage_days (organization_id) where organization_id is not null;

do $$ declare t text; begin
  foreach t in array array['providers','provider_usage_days','provider_costs','provider_prices','budgets','health_checks','health_history','alert_rules','alerts','incidents','incident_updates','release_log','live_participants','live_usage_days'] loop
    execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
revoke all on sequence public.incident_ref_seq from anon, authenticated;

insert into public.providers (key, name, family, category, purpose, billing_model, currency, plans, plan, secrets, depends_on, usage_api, billing_api, usage_note, billing_note, docs_url, sort) values
  ('cloudflare_workers', 'Cloudflare Workers', 'Cloudflare', 'Compute', 'Serves the app, media links and the AI worker', 'Plan plus use', 'USD', '{free,paid}', null, '{CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_BILLING_TOKEN}', '{}', 'needs_token', 'needs_token', 'Requests come from Cloudflare''s analytics API.', 'Cloudflare''s billable usage API gives the billed cost once a token with billing read is added.', 'https://developers.cloudflare.com/workers/platform/pricing/', 1),
  ('cloudflare_r2', 'Cloudflare R2', 'Cloudflare', 'Storage', 'Private and public media files', 'Use', 'USD', '{standard}', 'standard', '{R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY,CLOUDFLARE_BILLING_TOKEN}', '{cloudflare_workers}', 'needs_token', 'needs_token', 'Stored size is also measured from VYBE''s own file records. Class A and B operations need the token.', 'Through Cloudflare''s billable usage API.', 'https://developers.cloudflare.com/r2/pricing/', 2),
  ('cloudflare_stream', 'Cloudflare Stream', 'Cloudflare', 'Video', 'Video encoding, playback and event broadcasts', 'Use', 'USD', '{standard}', 'standard', '{CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_STREAM_API_TOKEN,CLOUDFLARE_BILLING_TOKEN}', '{cloudflare_workers}', 'needs_token', 'needs_token', 'Stored minutes and broadcast viewing are measured by VYBE. Viewing of ordinary videos is only known to Cloudflare.', 'Through Cloudflare''s billable usage API.', 'https://developers.cloudflare.com/stream/pricing/', 3),
  ('cloudflare_ai', 'Cloudflare Workers AI', 'Cloudflare', 'AI', 'Every VYBE Intelligence feature and the safety check', 'Use, 10,000 free Neurons a day', 'USD', '{standard}', 'standard', '{}', '{cloudflare_workers,supabase}', 'connected', 'needs_token', 'VYBE records the Neurons of every request itself.', 'Through Cloudflare''s billable usage API.', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 4),
  ('supabase', 'Supabase', 'Supabase', 'Database', 'Database, sign-in, storage, realtime and edge functions', 'Plan plus use', 'USD', '{free,pro}', null, '{SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY}', '{}', 'none', 'none', 'Database size, stored files and monthly people are measured inside the database. Egress, cached egress, function calls and realtime messages are only shown in Supabase''s own dashboard.', 'No public billing API was found in Supabase''s documentation. Enter invoices.', 'https://supabase.com/docs/guides/platform/billing-on-supabase', 5),
  ('livekit', 'LiveKit', 'LiveKit', 'Live', 'Live rooms, Stage, Spaces and calls', 'Plan plus participant minutes', 'USD', '{build,ship,scale}', null, '{LIVEKIT_URL,LIVEKIT_API_KEY,LIVEKIT_API_SECRET}', '{supabase}', 'connected', 'unknown', 'VYBE adds up participant minutes from LiveKit''s signed join and leave messages.', 'No billing API was confirmed. Enter invoices.', 'https://livekit.io/pricing', 6),
  ('firebase', 'Firebase Cloud Messaging', 'Google', 'Notifications', 'Android push', 'Free', 'USD', '{standard}', 'standard', '{FCM_SERVICE_ACCOUNT_JSON}', '{supabase}', 'connected', 'none', 'VYBE records every push it sends.', 'FCM has no charge.', 'https://firebase.google.com/pricing', 7),
  ('google_maps', 'Google Maps Platform', 'Google', 'Maps', 'Place search, routes and map pictures', 'Use, with free monthly calls', 'USD', '{}', null, '{GOOGLE_MAPS_SERVER_KEY}', '{supabase}', 'connected', 'needs_token', 'VYBE counts every call before making it.', 'Google Cloud billing export needs a billing account set-up. Enter invoices until then.', 'https://developers.google.com/maps/billing-and-pricing/pricing', 8),
  ('smtp', 'Email (SMTP)', 'Email', 'Notifications', 'Ticket, refund and account emails', 'Depends on the mail provider', 'ZAR', '{}', null, '{SMTP_HOST,SMTP_USER,SMTP_PASS}', '{supabase}', 'connected', 'none', 'VYBE records every email it sends.', 'Enter invoices.', null, 9),
  ('payfast', 'PayFast', 'Payments', 'Payments', 'Card and EFT payments, refunds', 'Fee per payment', 'ZAR', '{}', null, '{PAYFAST_MERCHANT_ID,PAYFAST_MERCHANT_KEY,PAYFAST_PASSPHRASE}', '{supabase}', 'connected', 'connected', 'Payments are recorded as they are confirmed.', 'PayFast reports its fee with each payment. Those fees are the actual cost.', 'https://payfast.io/fees/', 10),
  ('ozow', 'Ozow', 'Payments', 'Payments', 'Instant EFT payments', 'Fee per payment', 'ZAR', '{}', null, '{OZOW_SITE_CODE,OZOW_PRIVATE_KEY,OZOW_API_KEY}', '{supabase}', 'connected', 'none', 'Payments are recorded as they are confirmed.', 'Ozow does not report its fee with the payment. Enter invoices.', null, 11)
on conflict (key) do update set name = excluded.name, family = excluded.family, category = excluded.category, purpose = excluded.purpose, billing_model = excluded.billing_model, plans = excluded.plans, secrets = excluded.secrets,
  depends_on = excluded.depends_on, usage_note = excluded.usage_note, billing_note = excluded.billing_note, docs_url = excluded.docs_url, sort = excluded.sort;

insert into public.provider_prices (provider, plan, metric, label, usd, per, free_month, combine, source_url, verified_on) values
  ('cloudflare_workers', 'paid', 'plan', 'Workers Paid plan', 5, 1, 0, 'flat', 'https://developers.cloudflare.com/workers/platform/pricing/', '2026-12-30'),
  ('cloudflare_workers', 'free', 'plan', 'Free plan', 0, 1, 0, 'flat', 'https://developers.cloudflare.com/workers/platform/pricing/', '2026-12-30'),
  ('cloudflare_r2', 'standard', 'storage_gb', 'Stored files', 0.015, 1, 10, 'avg', 'https://developers.cloudflare.com/r2/pricing/', '2026-12-30'),
  ('cloudflare_r2', 'standard', 'class_a', 'Writes and lists', 4.5, 1000000, 1000000, 'sum', 'https://developers.cloudflare.com/r2/pricing/', '2026-12-30'),
  ('cloudflare_r2', 'standard', 'class_b', 'Reads', 0.36, 1000000, 10000000, 'sum', 'https://developers.cloudflare.com/r2/pricing/', '2026-12-30'),
  ('cloudflare_stream', 'standard', 'minutes_stored', 'Stored video', 5, 1000, 0, 'max', 'https://developers.cloudflare.com/stream/pricing/', '2026-12-30'),
  ('cloudflare_stream', 'standard', 'minutes_delivered', 'Viewed video', 1, 1000, 0, 'sum', 'https://developers.cloudflare.com/stream/pricing/', '2026-12-30'),
  ('cloudflare_ai', 'standard', 'neurons_paid', 'Neurons above the free 10,000 a day', 0.011, 1000, 0, 'sum', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', '2026-12-30'),
  ('supabase', 'free', 'plan', 'Free plan', 0, 1, 0, 'flat', 'https://supabase.com/pricing', '2026-12-30'),
  ('supabase', 'pro', 'plan', 'Pro plan', 25, 1, 0, 'flat', 'https://supabase.com/pricing', '2026-12-30'),
  ('supabase', 'pro', 'database_gb', 'Database disk', 0.125, 1, 8, 'max', 'https://supabase.com/pricing', '2026-12-30'),
  ('supabase', 'pro', 'storage_gb', 'Stored files', 0.0213, 1, 100, 'avg', 'https://supabase.com/pricing', '2026-12-30'),
  ('supabase', 'pro', 'monthly_people', 'Monthly people', 0.00325, 1, 100000, 'max', 'https://supabase.com/pricing', '2026-12-30'),
  ('livekit', 'build', 'plan', 'Build plan', 0, 1, 0, 'flat', 'https://livekit.io/pricing', '2026-12-30'),
  ('livekit', 'ship', 'plan', 'Ship plan', 50, 1, 0, 'flat', 'https://livekit.io/pricing', '2026-12-30'),
  ('livekit', 'ship', 'participant_minutes', 'Participant minutes', 0.0005, 1, 150000, 'sum', 'https://livekit.io/pricing', '2026-12-30'),
  ('livekit', 'scale', 'plan', 'Scale plan', 500, 1, 0, 'flat', 'https://livekit.io/pricing', '2026-12-30'),
  ('livekit', 'scale', 'participant_minutes', 'Participant minutes', 0.0004, 1, 1500000, 'sum', 'https://livekit.io/pricing', '2026-12-30'),
  ('firebase', 'standard', 'push_sent', 'Push messages', 0, 1, 0, 'sum', 'https://firebase.google.com/pricing', '2026-12-30')
on conflict (provider, plan, metric) do nothing;

-- ------------------------------------------------------------------ LiveKit minutes
create or replace function public.live_participant_event(p_room text, p_event text, p_sid text, p_identity text, p_at timestamptz default now()) returns void
language plpgsql security definer set search_path = '' as $$
declare r record; k text; ref_ text; ev uuid; org uuid; s public.live_streams; t timestamptz := least(coalesce(p_at, now()), now());
begin
  if p_event = 'participant_joined' then
    insert into public.live_participants (room, sid, identity, joined_at) values (p_room, p_sid, p_identity, t) on conflict do nothing; return;
  end if;
  if p_event not in ('participant_left', 'room_finished') then return; end if;
  select * into s from public.live_streams where room = p_room;
  if found then k := case when s.space_id is not null then 'space' when s.event_id is not null then 'event' else 'live' end; ref_ := s.id::text; ev := s.event_id;
    org := coalesce(s.organization_id, (select organization_id from public.events where id = s.event_id));
  elsif p_room like 'call-%' or exists (select 1 from public.calls where room = p_room) then k := 'call'; ref_ := 'calls';       -- calls are never listed one by one
  else k := 'other'; ref_ := 'other'; end if;
  for r in delete from public.live_participants where room = p_room and (p_event = 'room_finished' or sid = p_sid) returning * loop
    insert into public.live_usage_days as u (day, kind, ref, event_id, organization_id, minutes, joins)
    values (public.sa_day(r.joined_at), k, ref_, ev, org, least(greatest(extract(epoch from t - r.joined_at), 0), 86400) / 60.0, 1)
    on conflict (day, kind, ref) do update set minutes = u.minutes + excluded.minutes, joins = u.joins + 1;
  end loop;
end $$;

-- ------------------------------------------------------------------ measuring use from VYBE's own records
create or replace function public.usage_put(p_provider text, p_metric text, p_day date, p_qty numeric, p_unit text, p_source text default 'measured') returns void language sql security definer set search_path = '' as $$
  insert into public.provider_usage_days (provider, metric, day, qty, unit, source) select p_provider, p_metric, p_day, p_qty, p_unit, p_source where p_qty is not null
  on conflict (provider, metric, day, source) do update set qty = excluded.qty, unit = excluded.unit, updated_at = now()
$$;
create or replace function public.usage_collect(p_day date default null) returns text language plpgsql security definer set search_path = '' as $$
declare d date := coalesce(p_day, public.sa_day()); a timestamptz := public.sa_start(d); b timestamptz := public.sa_start(d + 1); errs text := ''; m date := date_trunc('month', d)::date; n numeric; p text;
begin
  begin
    perform public.usage_put('cloudflare_stream', 'minutes_delivered', d, (select coalesce(sum(watched_s), 0) / 60.0 from public.broadcast_sessions where started_at >= a and started_at < b), 'minutes');
    perform public.usage_put('livekit', 'participant_minutes', d, (select coalesce(sum(minutes), 0) from public.live_usage_days where day = d), 'minutes');
    perform public.usage_put('cloudflare_ai', 'neurons', d, (select coalesce(sum(used), 0) from public.ai_budget_days where day = d), 'Neurons');
    perform public.usage_put('cloudflare_ai', 'neurons_paid', d, (select coalesce(sum(greatest(used - 10000, 0)), 0) from public.ai_budget_days where day = d), 'Neurons');
    perform public.usage_put('cloudflare_ai', 'requests', d, (select coalesce(sum(requests), 0) from public.ai_budget_days where day = d), 'requests');
    perform public.usage_put('firebase', 'push_sent', d, (select count(*) from public.push_outbox where status = 'sent' and sent_at >= a and sent_at < b), 'messages');
    perform public.usage_put('smtp', 'email_sent', d, (select count(*) from public.email_outbox where status = 'sent' and sent_at >= a and sent_at < b), 'emails');
    -- The call log is trimmed after two days, so an older day is never overwritten with less.
    if d >= public.sa_day() - 1 then perform public.usage_put('google_maps', 'calls', d, (select count(*) from public.maps_usage_log where created_at >= a and created_at < b), 'calls'); end if;
    foreach p in array array['payfast', 'ozow'] loop
      perform public.usage_put(p, 'payments', d, (select count(*) from public.payment_notifications where provider = p and outcome = 'fulfilled' and first_seen_at >= a and first_seen_at < b), 'payments');
    end loop;
  exception when others then errs := errs || sqlerrm || '; '; end;
  if d = public.sa_day() then
    begin
      perform public.usage_put('cloudflare_stream', 'minutes_stored', d, (select coalesce(sum(duration_s), 0) / 60.0 from public.stream_videos where status = 'ready'), 'minutes');
      perform public.usage_put('cloudflare_r2', 'storage_gb', d, (select coalesce(sum(bytes), 0) / 1e9 from public.media_objects), 'GB');
      perform public.usage_put('supabase', 'database_gb', d, pg_database_size(current_database()) / 1e9, 'GB');
      perform public.usage_put('supabase', 'storage_gb', d, (select coalesce(sum((metadata ->> 'size')::numeric), 0) / 1e9 from storage.objects), 'GB');
      perform public.usage_put('supabase', 'monthly_people', d, (select value from public.metric_days where key = 'mau' and day = d), 'people');
    exception when others then errs := errs || sqlerrm || '; '; end;
  end if;
  -- What the gateway says it charged is an actual cost.
  begin
    select sum(fee_cents) / 100.0 into n from public.payment_notifications where provider = 'payfast' and outcome = 'fulfilled' and fee_cents is not null and first_seen_at >= public.sa_start(m) and first_seen_at < public.sa_start((m + interval '1 month')::date);
    if n is not null then
      insert into public.provider_costs (provider, service, period_start, period_end, amount, currency, kind, reference) values ('payfast', 'Payment fees', m, (m + interval '1 month')::date - 1, n, 'ZAR', 'gateway', 'Fees reported with each payment')
      on conflict (provider, service, period_start, kind) where kind <> 'invoice' do update set amount = excluded.amount;
    end if;
  exception when others then errs := errs || sqlerrm || '; '; end;
  update public.providers set last_sync_at = now(), last_ok_at = case when errs = '' then now() else last_ok_at end where usage_api = 'connected';
  return nullif(errs, '');
end $$;

/** The edge function stores what a provider's own API answered. Five failures in a row pause the calls for an hour. */
create or replace function public.provider_sync_store(p_provider text, p_ok boolean, p_error text, p_usage jsonb default '[]', p_costs jsonb default '[]') returns void
language plpgsql security definer set search_path = '' as $$
declare x jsonb;
begin
  if not p_ok then
    update public.providers set last_sync_at = now(), last_error = left(p_error, 300), failures = failures + 1, retry_after = case when failures + 1 >= 5 then now() + interval '1 hour' end where key = p_provider; return;
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_usage, '[]')) loop
    perform public.usage_put(p_provider, x ->> 'metric', (x ->> 'day')::date, (x ->> 'qty')::numeric, x ->> 'unit', 'provider_api');
  end loop;
  for x in select * from jsonb_array_elements(coalesce(p_costs, '[]')) loop
    insert into public.provider_costs (provider, service, period_start, period_end, amount, currency, kind, reference)
    values (p_provider, x ->> 'service', (x ->> 'from')::date, (x ->> 'to')::date, (x ->> 'amount')::numeric, x ->> 'currency', 'billing_api', 'Provider billing API')
    on conflict (provider, service, period_start, kind) where kind <> 'invoice' do update set amount = excluded.amount, period_end = excluded.period_end;
  end loop;
  update public.providers set last_sync_at = now(), last_ok_at = now(), last_error = null, failures = 0, retry_after = null,
    usage_api = case when jsonb_array_length(coalesce(p_usage, '[]')) > 0 then 'connected' else usage_api end, billing_api = case when p_costs is not null and jsonb_typeof(p_costs) = 'array' and jsonb_array_length(p_costs) > 0 then 'connected' else billing_api end where key = p_provider;
end $$;
create or replace function public.provider_sync_due() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(key), '[]') from public.providers where active and (retry_after is null or retry_after < now())
$$;

-- ------------------------------------------------------------------ spend
create or replace function public.to_zar(p_amount numeric, p_currency text) returns numeric language sql stable security definer set search_path = '' as $$
  select case when p_currency = 'ZAR' then p_amount else p_amount * nullif((select (value #>> '{}')::numeric from public.app_settings where key = 'finance.usd_zar_rate'), 0) end
$$;
/** One month of one provider: what it billed, and separately what the measured use should cost at list prices. */
create or replace function public.provider_month(p_provider text, p_month date) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m date := date_trunc('month', p_month)::date; e date := (date_trunc('month', p_month) + interval '1 month')::date; pr public.providers; act numeric; api_n integer; lines jsonb; est numeric; missing integer;
begin
  select * into pr from public.providers where key = p_provider;
  -- An invoice replaces the billing API's running figure for the same month.
  select sum(amount), count(*) into act, api_n from public.provider_costs c where c.provider = p_provider and voided_at is null and period_start >= m and period_start < e
     and (kind <> 'billing_api' or not exists (select 1 from public.provider_costs i where i.provider = p_provider and i.kind = 'invoice' and i.voided_at is null and i.period_start >= m and i.period_start < e));
  with u as (select metric, day, coalesce(max(qty) filter (where source = 'provider_api'), max(qty)) qty, max(unit) unit from public.provider_usage_days where provider = p_provider and day >= m and day < e group by 1, 2),
  t as (select p.metric, p.label, p.usd, p.per, p.free_month, p.combine, p.source_url, p.verified_on, (select max(unit) from u where u.metric = p.metric) unit,
      case p.combine when 'flat' then 1 when 'sum' then (select sum(qty) from u where u.metric = p.metric) when 'max' then (select max(qty) from u where u.metric = p.metric) else (select avg(qty) from u where u.metric = p.metric) end qty
      from public.provider_prices p where p.provider = p_provider and p.plan = pr.plan)
  select jsonb_agg(jsonb_build_object('metric', metric, 'label', label, 'qty', round(qty, 3), 'unit', unit, 'free', free_month, 'usd', usd, 'per', per, 'cost', case when qty is not null then round(greatest(qty - free_month, 0) * usd / per, 4) end, 'source_url', source_url, 'verified_on', verified_on)),
         sum(case when qty is not null then greatest(qty - free_month, 0) * usd / per end), count(*) filter (where qty is null) into lines, est, missing from t;
  -- Nothing was measured that month: no estimate, rather than a zero.
  if not exists (select 1 from public.provider_usage_days where provider = p_provider and day >= m and day < e) then est := null; end if;
  return jsonb_build_object('month', m, 'actual', round(act, 2), 'actual_currency', pr.currency, 'estimate', round(est, 2), 'estimate_lines', coalesce(lines, '[]'), 'estimate_incomplete', missing,
    'estimate_reason', case when pr.plan is null and cardinality(pr.plans) > 0 then 'Choose the plan you are on to get an estimate' when lines is null then 'No list price is set, so only invoices count' end);
end $$;
create or replace function public.admin_providers(p_month date default null) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m date := date_trunc('month', coalesce(p_month, public.sa_day()))::date;
begin
  if not (public.admin_can('infra.view') or public.admin_can('costs.view')) then perform public.admin_require('infra.view'); end if;
  return (select jsonb_agg(to_jsonb(p) || jsonb_build_object('owner_name', o.username, 'money', case when public.admin_can('costs.view') then public.provider_month(p.key, m) end,
      'budget', case when public.admin_can('costs.view') then (select to_jsonb(b) from public.budgets b where b.scope = p.key) end,
      'health', (select jsonb_agg(jsonb_build_object('name', h.name, 'status', h.status, 'checked_at', h.checked_at, 'detail', h.detail, 'latency_ms', h.latency_ms)) from public.health_checks h where h.provider = p.key),
      'last_failure', (select max(last_failure_at) from public.health_checks h where h.provider = p.key),
      'usage', coalesce((select jsonb_agg(jsonb_build_object('metric', u.metric, 'unit', u.unit, 'source', u.source, 'today', u.today, 'month', u.total, 'last', u.last, 'updated_at', u.at)) from (
          select metric, source, max(unit) unit, sum(qty) total, max(qty) filter (where day = public.sa_day()) today, (array_agg(qty order by day desc))[1] last, max(updated_at) at
            from public.provider_usage_days where provider = p.key and day >= m and day < m + interval '1 month' group by 1, 2) u), '[]')) order by p.sort)
    from public.providers p left join public.profiles o on o.id = p.owner);
end $$;
/** Months of spend, the forecast for this one and what it comes to per person, order and live minute. */
create or replace function public.admin_spend(p_months integer default 6) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare this date := date_trunc('month', public.sa_day())::date; days_in integer := extract(day from (date_trunc('month', public.sa_day()) + interval '1 month - 1 day')); gone integer := extract(day from public.sa_day());
begin
  perform public.admin_require('costs.view');
  return jsonb_build_object('rate', public.to_zar(1, 'USD'), 'day', gone, 'days', days_in,
    'months', (select jsonb_agg(jsonb_build_object('month', x.m, 'actual_zar', x.act, 'actual_unconverted', x.unconv, 'estimate_usd', x.est, 'providers', x.ps) order by x.m) from (
       select g::date m, sum(public.to_zar((pm ->> 'actual')::numeric, p.currency)) act, count(*) filter (where pm ->> 'actual' is not null and public.to_zar(1, p.currency) is null) unconv, sum((pm ->> 'estimate')::numeric) est,
              jsonb_agg(jsonb_build_object('key', p.key, 'name', p.name, 'family', p.family, 'actual', pm -> 'actual', 'currency', p.currency, 'estimate', pm -> 'estimate') order by p.sort) ps
         from generate_series(this - make_interval(months => least(greatest(p_months, 1), 24) - 1), this, interval '1 month') g cross join public.providers p cross join lateral (select public.provider_month(p.key, g::date) pm) q group by g) x),
    'forecast', (select jsonb_agg(jsonb_build_object('key', p.key, 'estimate_usd', (select sum(case when price.combine in ('sum') then greatest(coalesce(q.v, 0) / gone * days_in - price.free_month, 0) when price.combine = 'flat' then 1 else greatest(coalesce(q.v, 0) - price.free_month, 0) end * price.usd / price.per * case when price.combine = 'flat' or q.v is not null then 1 end)
          from public.provider_prices price left join lateral (select case price.combine when 'sum' then sum(d.qty) when 'max' then max(d.qty) else avg(d.qty) end v from (select day, coalesce(max(qty) filter (where source = 'provider_api'), max(qty)) qty from public.provider_usage_days where provider = p.key and metric = price.metric and day >= this group by day) d) q on true
         where price.provider = p.key and price.plan = p.plan))) from public.providers p where p.plan is not null),
    'units', jsonb_build_object('mau', (select value from public.metric_days where key = 'mau' and day = public.sa_day()), 'orders', (select sum(value) from public.metric_days where key = 'orders_paid' and day >= this),
       'events', (select count(*) from public.events where starts_at >= public.sa_start(this) and starts_at < now() and status in ('active', 'completed')), 'live_minutes', (select sum(minutes) from public.live_usage_days where day >= this), 'live_rooms', (select count(distinct ref) from public.live_usage_days where day >= this and kind in ('live', 'event', 'space'))),
    'costs', coalesce((select jsonb_agg(to_jsonb(c) || jsonb_build_object('by', pr.username)) from (select * from public.provider_costs order by period_start desc, created_at desc limit 100) c left join public.profiles pr on pr.id = c.created_by), '[]'),
    'budgets', coalesce((select jsonb_agg(to_jsonb(b)) from public.budgets b), '[]'));
end $$;
create or replace function public.admin_cost_add(p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare i uuid; a numeric := (p ->> 'amount')::numeric; f date := (p ->> 'from')::date; t date := (p ->> 'to')::date;
begin
  perform public.admin_require('costs.manage');
  if a is null or a < 0 or a > 100000000 then raise exception 'Enter the billed amount' using errcode = '22023'; end if;
  if f is null or t is null or t < f or t - f > 400 then raise exception 'Enter the period the invoice covers' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p ->> 'reference', ''))) < 2 then raise exception 'Enter the invoice number' using errcode = '22023'; end if;
  insert into public.provider_costs (provider, service, period_start, period_end, amount, currency, kind, reference, note, created_by)
  select key, left(coalesce(p ->> 'service', ''), 100), f, t, a, currency, 'invoice', left(btrim(p ->> 'reference'), 100), left(coalesce(p ->> 'note', ''), 500), auth.uid() from public.providers where key = p ->> 'provider' returning id into i;
  if i is null then raise exception 'Unknown provider' using errcode = '22023'; end if;
  perform public.admin_audit('cost.add', 'provider_cost', i, p, null, to_jsonb(a), p ->> 'note', 'costs.manage');
  return i;
exception when unique_violation then raise exception 'That invoice is already recorded' using errcode = '22023';
end $$;
create or replace function public.admin_cost_void(p_id uuid, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare c public.provider_costs;
begin
  perform public.admin_require('costs.manage');
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why' using errcode = '22023'; end if;
  update public.provider_costs set voided_at = now(), voided_by = auth.uid(), void_reason = left(p_reason, 500) where id = p_id and voided_at is null and kind = 'invoice' returning * into c;
  if c.id is null then raise exception 'Only a recorded invoice can be cancelled' using errcode = '22023'; end if;
  perform public.admin_audit('cost.void', 'provider_cost', p_id, '{}', to_jsonb(c.amount), null, p_reason, 'costs.manage');
end $$;
create or replace function public.admin_budget_set(p_scope text, p_amount numeric, p_currency text, p_thresholds integer[]) returns void language plpgsql security definer set search_path = '' as $$
declare was public.budgets;
begin
  perform public.admin_require('costs.manage');
  if p_scope <> 'all' and not exists (select 1 from public.providers where key = p_scope) then raise exception 'Unknown provider' using errcode = '22023'; end if;
  select * into was from public.budgets where scope = p_scope;
  if p_amount is null then delete from public.budgets where scope = p_scope;
  else
    if cardinality(p_thresholds) not between 1 and 8 or exists (select 1 from unnest(p_thresholds) x where x is null or x not between 1 and 300) then raise exception 'Alert points must be from 1 to 300%%' using errcode = '22023'; end if;
    insert into public.budgets (scope, monthly_amount, currency, thresholds, updated_by) values (p_scope, p_amount, p_currency, (select array_agg(distinct x order by x) from unnest(p_thresholds) x), auth.uid())
    on conflict (scope) do update set monthly_amount = excluded.monthly_amount, currency = excluded.currency, thresholds = excluded.thresholds, updated_by = excluded.updated_by, updated_at = now();
  end if;
  perform public.admin_audit('budget.set', 'budget', null, jsonb_build_object('scope', p_scope), to_jsonb(was.monthly_amount), to_jsonb(p_amount), null, 'costs.manage');
end $$;
create or replace function public.admin_provider_set(p_key text, p_plan text, p_owner text, p_note text, p_active boolean) returns void language plpgsql security definer set search_path = '' as $$
declare was public.providers; o uuid;
begin
  perform public.admin_require('infra.manage');
  select * into was from public.providers where key = p_key for update;
  if not found then raise exception 'Unknown provider' using errcode = '22023'; end if;
  if nullif(p_plan, '') is not null and not p_plan = any (was.plans) then raise exception 'Unknown plan' using errcode = '22023'; end if;
  if nullif(btrim(p_owner), '') is not null then select id into o from public.profiles where username = lower(ltrim(btrim(p_owner), '@')); if o is null then raise exception 'No account has that username' using errcode = 'P0002'; end if; end if;
  update public.providers set plan = nullif(p_plan, ''), owner = o, note = coalesce(p_note, ''), active = coalesce(p_active, true) where key = p_key;
  perform public.admin_audit('provider.set', 'provider', null, jsonb_build_object('key', p_key), jsonb_build_object('plan', was.plan, 'owner', was.owner, 'active', was.active), jsonb_build_object('plan', p_plan, 'owner', o, 'active', p_active), p_note, 'infra.manage');
end $$;
/** AI use by feature, model and person. Money is the list value of the Neurons; the free daily allowance is not taken off. */
create or replace function public.admin_ai_usage(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare usd numeric := (select p.usd / p.per from public.provider_prices p where p.provider = 'cloudflare_ai' and p.metric = 'neurons_paid' and p.plan = 'standard');
begin
  perform public.admin_require('ai.view');
  return jsonb_build_object('usd_per_neuron', usd,
    'features', coalesce((select jsonb_agg(to_jsonb(x) order by x.neurons desc) from (select f.key, f.label, f.model, m.cf_name as model_name, f.enabled, count(r.id) requests, count(r.id) filter (where r.status = 'settled' and r.error is null) succeeded, count(r.id) filter (where r.error is not null) failed,
        coalesce(sum(r.neurons), 0) neurons, coalesce(sum(r.tokens_in), 0) tokens_in, coalesce(sum(r.tokens_out), 0) tokens_out, round(avg(extract(epoch from r.settled_at - r.created_at) * 1000) filter (where r.status = 'settled')) avg_ms, max(r.created_at) last_run
        from public.ai_features f left join public.ai_models m on m.id = f.model left join public.ai_requests r on r.feature = f.key and r.day between p_from and p_to group by f.key, f.label, f.model, m.cf_name, f.enabled) x), '[]'),
    'models', coalesce((select jsonb_agg(to_jsonb(x) order by x.neurons desc) from (select r.model, count(*) requests, sum(r.neurons) neurons, sum(r.tokens_in) tokens_in, sum(r.tokens_out) tokens_out from public.ai_requests r where r.day between p_from and p_to group by 1) x), '[]'),
    'people', case when public.admin_can('users.view') then coalesce((select jsonb_agg(to_jsonb(x) order by x.neurons desc) from (select r.user_id, p.username, count(*) requests, sum(r.neurons) neurons from public.ai_requests r join public.profiles p on p.id = r.user_id where r.day between p_from and p_to group by 1, 2 order by 4 desc limit 20) x), '[]') end,
    'recent', coalesce((select jsonb_agg(to_jsonb(x)) from (select id, feature, model, status, neurons, tokens_in, tokens_out, error, created_at, round(extract(epoch from settled_at - created_at) * 1000) ms from public.ai_requests order by created_at desc limit 50) x), '[]'),
    'days', coalesce((select jsonb_agg(to_jsonb(b) order by b.day) from public.ai_budget_days b where b.day between p_from and p_to), '[]'));
end $$;
create or replace function public.admin_live_usage(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.admin_can('infra.view') then perform public.admin_require('costs.view'); end if;
  return jsonb_build_object('minutes', (select coalesce(sum(minutes), 0) from public.live_usage_days where day between p_from and p_to), 'first_day', (select min(day) from public.live_usage_days), 'in_progress', (select count(*) from public.live_participants),
    'days', coalesce((select jsonb_agg(jsonb_build_array(day, round(m, 1)) order by day) from (select day, sum(minutes) m from public.live_usage_days where day between p_from and p_to group by 1) x), '[]'),
    'kinds', coalesce((select jsonb_agg(to_jsonb(x) order by x.minutes desc) from (select kind, round(sum(minutes), 1) minutes, sum(joins) joins from public.live_usage_days where day between p_from and p_to group by 1) x), '[]'),
    'events', coalesce((select jsonb_agg(to_jsonb(x)) from (select u.event_id, e.title, round(sum(u.minutes), 1) minutes, sum(u.joins) joins from public.live_usage_days u join public.events e on e.id = u.event_id where u.day between p_from and p_to group by 1, 2 order by 3 desc limit 50) x), '[]'),
    'organisations', coalesce((select jsonb_agg(to_jsonb(x)) from (select u.organization_id, o.name, round(sum(u.minutes), 1) minutes, sum(u.joins) joins from public.live_usage_days u join public.organizations o on o.id = u.organization_id where u.day between p_from and p_to group by 1, 2 order by 3 desc limit 50) x), '[]'));
end $$;

-- ------------------------------------------------------------------ health
insert into public.health_checks (key, provider, name, area, method) values
  ('database', 'supabase', 'Database', 'Platform', 'A query from the database scheduler'), ('auth', 'supabase', 'Sign-in', 'Platform', 'Supabase Auth health address, every 5 minutes'),
  ('storage', 'supabase', 'File storage', 'Platform', 'Supabase Storage status address, every 5 minutes'), ('app', 'cloudflare_workers', 'VYBE app', 'Platform', 'Opens the live app, every 5 minutes'),
  ('r2', 'cloudflare_r2', 'Media files', 'Media', 'Share of picture and file problems reported by phones today'), ('stream', 'cloudflare_stream', 'Video', 'Media', 'Share of videos that failed to encode in a day'),
  ('livekit', 'livekit', 'Live rooms', 'Live', 'Asks LiveKit to list rooms, every 5 minutes'), ('ai', 'cloudflare_ai', 'VYBE Intelligence', 'AI', 'Share of AI requests that failed in an hour'),
  ('push', 'firebase', 'Push', 'Messages', 'Push queue: waiting and failed'), ('email', 'smtp', 'Email', 'Messages', 'Email queue: waiting and failed'),
  ('maps', 'google_maps', 'Maps', 'Platform', 'Not checked: a test call would be billed'), ('payfast', 'payfast', 'PayFast', 'Payments', 'Payment notices that could not be processed in a day'), ('ozow', 'ozow', 'Ozow', 'Payments', 'Payment notices that could not be processed in a day'),
  ('jobs', 'supabase', 'Scheduled jobs', 'Background', 'Failed runs in the last hour'), ('events_queue', 'supabase', 'Background events', 'Background', 'Events waiting or given up'), ('moderation_queue', 'cloudflare_ai', 'Safety check queue', 'Background', 'Items waiting for the automatic check')
on conflict (key) do update set provider = excluded.provider, name = excluded.name, area = excluded.area, method = excluded.method;
create or replace function public.health_put(p_key text, p_status text, p_detail text, p_latency integer default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('up', 'degraded', 'down', 'unknown') then raise exception 'Unknown status'; end if;
  update public.health_checks set since = case when status is distinct from p_status then now() else coalesce(since, now()) end, status = p_status, detail = left(coalesce(p_detail, ''), 300), latency_ms = p_latency, checked_at = now(),
    last_failure_at = case when p_status in ('down', 'degraded') then now() else last_failure_at end, last_failure = case when p_status in ('down', 'degraded') then left(p_detail, 300) else last_failure end where key = p_key;
  if found then insert into public.health_history (key, status, latency_ms) values (p_key, p_status, p_latency) on conflict do nothing; end if;
end $$;
create or replace function public.health_collect() returns void language plpgsql security definer set search_path = '' as $$
declare a bigint; b bigint; t timestamptz; t0 timestamptz := clock_timestamp(); s text;
begin
  perform 1 from public.profiles limit 1;
  perform public.health_put('database', 'up', pg_size_pretty(pg_database_size(current_database())), greatest(1, extract(milliseconds from clock_timestamp() - t0)::integer));
  begin select coalesce(sum(n), 0), coalesce(sum(n) filter (where outcome = 'fail'), 0) into a, b from public.media_health where day = current_date and event in ('sign_media', 'upload_picture', 'upload_file', 'upload_sound');
    perform public.health_put('r2', case when a < 20 then 'unknown' when b > a * 0.25 then 'down' when b > a * 0.05 then 'degraded' else 'up' end, case when a < 20 then 'Too few samples today (' || a || ')' else b || ' of ' || a || ' failed today' end); exception when others then perform public.health_put('r2', 'unknown', sqlerrm); end;
  begin select count(*), count(*) filter (where status = 'error') into a, b from public.stream_videos where created_at > now() - interval '1 day';
    perform public.health_put('stream', case when a = 0 then 'unknown' when b > a * 0.5 then 'down' when b > 0 then 'degraded' else 'up' end, case when a = 0 then 'No videos in a day' else b || ' of ' || a || ' failed in a day' end); exception when others then perform public.health_put('stream', 'unknown', sqlerrm); end;
  begin select count(*), count(*) filter (where error is not null) into a, b from public.ai_requests where created_at > now() - interval '1 hour';
    perform public.health_put('ai', case when a = 0 then 'unknown' when b > a * 0.5 and a >= 5 then 'down' when b > a * 0.1 then 'degraded' else 'up' end, case when a = 0 then 'No requests in an hour' else b || ' of ' || a || ' failed in an hour' end); exception when others then perform public.health_put('ai', 'unknown', sqlerrm); end;
  foreach s in array array['push', 'email'] loop
    begin execute format('select count(*) filter (where status in (''pending'', ''sending'')), count(*) filter (where status = ''failed'' and created_at > now() - interval ''1 day''), min(created_at) filter (where status = ''pending'') from public.%I', s || '_outbox') into a, b, t;
      perform public.health_put(s, case when t < now() - interval '30 minutes' then 'down' when b > 0 or t < now() - interval '10 minutes' then 'degraded' else 'up' end, a || ' waiting, ' || b || ' failed in a day'); exception when others then perform public.health_put(s, 'unknown', sqlerrm); end;
  end loop;
  foreach s in array array['payfast', 'ozow'] loop
    begin select count(*), count(*) filter (where outcome in ('error', 'amount_mismatch', 'not_confirmed', 'unknown_order')) into a, b from public.payment_notifications where provider = s and last_seen_at > now() - interval '1 day';
      perform public.health_put(s, case when a = 0 then 'unknown' when b = a then 'down' when b > 0 then 'degraded' else 'up' end, case when a = 0 then 'No payment notices in a day' else b || ' of ' || a || ' could not be processed' end); exception when others then perform public.health_put(s, 'unknown', sqlerrm); end;
  end loop;
  begin select count(*) filter (where attempts < 5), count(*) filter (where attempts >= 5), min(created_at) filter (where attempts < 5) into a, b, t from public.domain_events where processed_at is null;
    perform public.health_put('events_queue', case when t < now() - interval '1 hour' then 'down' when b > 0 then 'degraded' else 'up' end, a || ' waiting, ' || b || ' given up'); exception when others then perform public.health_put('events_queue', 'unknown', sqlerrm); end;
  begin select count(*), min(created_at) into a, t from public.moderation_queue;
    perform public.health_put('moderation_queue', case when t < now() - interval '6 hours' then 'degraded' else 'up' end, a || ' waiting'); exception when others then perform public.health_put('moderation_queue', 'unknown', sqlerrm); end;
  if to_regclass('cron.job_run_details') is not null then
    begin execute 'select count(*), count(*) filter (where status = ''failed'') from cron.job_run_details where start_time > now() - interval ''1 hour''' into a, b;
      perform public.health_put('jobs', case when a = 0 then 'down' when b > a * 0.2 then 'down' when b > 0 then 'degraded' else 'up' end, b || ' of ' || a || ' runs failed in an hour'); exception when others then perform public.health_put('jobs', 'unknown', sqlerrm); end;
  end if;
  -- A check that stopped reporting is unknown, not healthy.
  update public.health_checks set status = 'unknown', detail = 'No answer from the checker since ' || to_char(checked_at at time zone 'Africa/Johannesburg', 'DD Mon HH24:MI'), since = now()
   where key in ('auth', 'storage', 'app', 'livekit') and status <> 'unknown' and checked_at < now() - interval '30 minutes';
  delete from public.health_history where at < now() - interval '90 days';
end $$;
create or replace function public.admin_health() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare jobs jsonb; conns jsonb;
begin
  if not public.admin_can('engineering.view') then perform public.admin_require('overview.view'); end if;
  if to_regclass('cron.job_run_details') is not null then
    begin execute 'select coalesce(jsonb_agg(to_jsonb(x) order by x.jobname), ''[]'') from (select j.jobname, j.schedule, j.active, r.status, r.start_time, left(case when r.status = ''failed'' then r.return_message end, 300) as error, (select count(*) from cron.job_run_details f where f.jobid = j.jobid and f.status = ''failed'' and f.start_time > now() - interval ''1 day'') as failed_day
        from cron.job j left join lateral (select * from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1) r on true) x' into jobs; exception when others then jobs := null; end;
  end if;
  begin select jsonb_build_object('used', count(*), 'max', current_setting('max_connections')::int, 'active', count(*) filter (where state = 'active')) into conns from pg_stat_activity where datname = current_database(); exception when others then conns := null; end;
  return jsonb_build_object('at', now(), 'checks', (select jsonb_agg(to_jsonb(h) || jsonb_build_object('uptime', (select round(100.0 * count(*) filter (where x.status = 'up') / nullif(count(*) filter (where x.status <> 'unknown'), 0), 2) from public.health_history x where x.key = h.key and x.at > now() - interval '30 days')) order by h.area, h.name) from public.health_checks h),
    'jobs', jobs, 'connections', conns, 'database_bytes', pg_database_size(current_database()),
    'cache_hit', (select round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) from pg_stat_database where datname = current_database()),
    'biggest', (select jsonb_agg(to_jsonb(x)) from (select c.relname as name, pg_total_relation_size(c.oid) as bytes, c.reltuples::bigint as about_rows from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' order by 2 desc limit 12) x),
    'releases', coalesce((select jsonb_agg(to_jsonb(r) || jsonb_build_object('by', p.username)) from (select * from public.release_log order by at desc limit 50) r left join public.profiles p on p.id = r.by_user), '[]'));
end $$;

-- ------------------------------------------------------------------ alerts
-- $1 = the window as an interval. Each query returns one number; the alert opens when it reaches the threshold.
insert into public.alert_rules (key, name, area, description, threshold, unit, window_minutes, severity, owner_role, escalate_minutes, auto_allowed, sql) values
  ('service_down', 'A service is down', 'engineering', 'Health checks that report "down" right now.', 1, 'services', 5, 'critical', 'infrastructure', 15, null, 'select count(*) from public.health_checks where status = ''down'' and checked_at > now() - greatest($1, interval ''30 minutes'')'),
  ('jobs_failing', 'Scheduled jobs are failing', 'engineering', 'Background checks for scheduled jobs that are not healthy.', 1, 'checks', 60, 'high', 'infrastructure', 60, null, 'select count(*) from public.health_checks where key in (''jobs'', ''events_queue'') and status in (''down'', ''degraded'') and checked_at > now() - $1'),
  ('push_failures', 'Push messages are failing', 'engineering', 'Push messages given up in the window.', 20, 'messages', 60, 'warning', 'infrastructure', 240, null, 'select count(*) from public.push_outbox where status = ''failed'' and created_at > now() - $1'),
  ('email_failures', 'Emails are failing', 'engineering', 'Emails given up or bounced in the window.', 5, 'emails', 60, 'high', 'infrastructure', 120, null, 'select count(*) from public.email_outbox where status in (''failed'', ''bounced'') and created_at > now() - $1'),
  ('payments_failing', 'Payments are failing', 'finance', 'Failed orders of any kind in the window.', 5, 'orders', 60, 'high', 'finance', 60, null, 'select count(*) from public.all_orders where status = ''failed'' and created_at > now() - $1'),
  ('payment_notices', 'Payment notices can''t be matched', 'finance', 'Notices with a wrong amount, an unknown order or an error.', 1, 'notices', 1440, 'critical', 'finance', 60, null, 'select count(*) from public.payment_notifications where outcome in (''amount_mismatch'', ''unknown_order'', ''error'') and last_seen_at > now() - $1'),
  ('recon_open', 'Reconciliation differences', 'finance', 'Differences between orders and the ledger that nobody has resolved.', 1, 'cases', 1440, 'high', 'finance', 1440, null, 'select count(*) from public.reconciliation_exceptions where status = ''open'''),
  ('ai_failures', 'AI requests keep failing', 'ai', 'Failed AI requests in the window: a sign of a retry loop.', 50, 'requests', 60, 'high', 'ai_operations', 60, 'pause_ai', 'select count(*) from public.ai_requests where error is not null and created_at > now() - $1'),
  ('ai_daily', 'AI allowance nearly used', 'ai', 'Share of today''s member Neurons already used.', 90, '%', 60, 'warning', 'ai_operations', 0, 'pause_ai', 'select coalesce((select 100.0 * b.used / nullif(s.daily_cap, 0) from public.ai_budget_days b, public.ai_settings s where b.day = (now() at time zone ''utc'')::date), 0)'),
  ('reports_spike', 'Many reports', 'content', 'Reports received in the window.', 25, 'reports', 60, 'high', 'trust_safety', 120, null, 'select count(*) from public.reports where created_at > now() - $1'),
  ('signups_spike', 'Unusual number of registrations', 'security', 'New accounts in the window.', 200, 'accounts', 60, 'warning', 'operations', 240, null, 'select count(*) from public.profiles where created_at > now() - $1'),
  ('scan_abuse', 'Many refused tickets at the door', 'events', 'The most refused scans at one event in the window.', 30, 'scans', 60, 'high', 'event_operations', 30, null, 'select coalesce(max(n), 0) from (select count(*) n from public.ticket_scans where result in (''invalid'', ''wrong_event'', ''already_used'', ''void'') and created_at > now() - $1 group by event_id) x'),
  ('database_size', 'Database is getting full', 'engineering', 'Database size against the 8 GB included in the Supabase Pro plan.', 80, '%', 1440, 'warning', 'infrastructure', 0, null, 'select 100.0 * pg_database_size(current_database()) / 8e9')
on conflict (key) do update set name = excluded.name, area = excluded.area, description = excluded.description, unit = excluded.unit, sql = excluded.sql, auto_allowed = excluded.auto_allowed;

create or replace function public.alert_tell(p_alert uuid, p_role text, p_tag text) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  for u in select distinct x.user_id from (select user_id from public.staff union select user_id from public.admin_role_grants where revoked_at is null) x
            where exists (select 1 from public.admin_roles_of(x.user_id) r where r in (p_role, 'super_admin')) loop
    perform public.notify(u, 'admin_alert', null, 'admin', p_alert, 'alert:' || p_alert || ':' || p_tag);
  end loop;
end $$;
create or replace function public.alert_raise(p_rule text, p_dedupe text, p_severity text, p_title text, p_detail text, p_role text, p_value numeric) returns uuid language plpgsql security definer set search_path = '' as $$
declare i uuid;
begin
  update public.alerts set last_seen_at = now(), value = p_value, detail = p_detail where dedupe = p_dedupe and status <> 'resolved' returning id into i;
  if i is not null then return null; end if;
  insert into public.alerts (rule_key, dedupe, severity, title, detail, owner_role, value) values (p_rule, p_dedupe, p_severity, p_title, p_detail, p_role, p_value) returning id into i;
  if p_severity <> 'info' then perform public.alert_tell(i, p_role, 'open'); end if;
  return i;
end $$;
create or replace function public.alerts_tick() returns integer language plpgsql security definer set search_path = '' as $$
declare r public.alert_rules; v numeric; i uuid; n integer := 0; b public.budgets; m date := date_trunc('month', public.sa_day())::date; spent numeric; basis text; pct numeric; th integer; nm text; pm jsonb; x record;
begin
  if not pg_try_advisory_xact_lock(hashtext('vybe.alerts')) then return 0; end if;
  for r in select * from public.alert_rules where enabled loop
    begin
      execute r.sql into v using make_interval(mins => r.window_minutes);
      update public.alert_rules set last_value = v, last_run_at = now(), last_error = null where key = r.key;
      if v >= r.threshold then
        i := public.alert_raise(r.key, 'rule:' || r.key, r.severity, r.name, format('%s %s (alert at %s)', round(v, 1), r.unit, r.threshold), r.owner_role, v);
        if i is not null then
          n := n + 1;
          -- The only automatic step: pausing optional AI features. Money, accounts and tickets always wait for a person.
          if r.auto_action = 'pause_ai' and r.auto_allowed = 'pause_ai' and (select enabled from public.ai_settings) then
            perform set_config('vybe.config_reason', 'Paused automatically by the alert "' || r.name || '"', true);
            update public.ai_settings set enabled = false; perform set_config('vybe.config_reason', '', true);
            update public.alerts set auto_done = 'VYBE Intelligence was switched off' where id = i;
            perform public.admin_audit('alert.auto', 'alert', i, jsonb_build_object('action', 'pause_ai', 'rule', r.key));
          end if;
        end if;
      else
        update public.alerts set status = 'resolved', resolved_at = now(), resolution = 'Back to normal' where dedupe = 'rule:' || r.key and status <> 'resolved';
      end if;
    exception when others then update public.alert_rules set last_error = left(sqlerrm, 300), last_run_at = now() where key = r.key; end;
  end loop;
  for b in select * from public.budgets loop
    spent := null; basis := 'billed';
    begin
      if b.scope = 'all' then
        -- Each provider counts once: billed if known, otherwise estimated.
        select sum(case b.currency when 'ZAR' then public.to_zar(z.a, z.c) else z.a / case when z.c = 'ZAR' then nullif(public.to_zar(1, 'USD'), 0) else 1 end end), case when bool_or(z.est) then 'partly estimated' else 'billed' end into spent, basis
          from (select coalesce((q.pm ->> 'actual')::numeric, (q.pm ->> 'estimate')::numeric) a, case when q.pm ->> 'actual' is not null then p.currency else 'USD' end c, q.pm ->> 'actual' is null est from public.providers p cross join lateral (select public.provider_month(p.key, m) pm) q) z where z.a is not null;
        nm := 'All providers';
      else
        pm := public.provider_month(b.scope, m); select name into nm from public.providers where key = b.scope;
        spent := (pm ->> 'actual')::numeric;
        if spent is null then basis := 'estimated'; spent := (pm ->> 'estimate')::numeric; if b.currency = 'ZAR' then spent := public.to_zar(spent, 'USD'); end if;
        elsif b.currency <> pm ->> 'actual_currency' then spent := case b.currency when 'ZAR' then public.to_zar(spent, 'USD') else spent / nullif(public.to_zar(1, 'USD'), 0) end; end if;
      end if;
      if spent is null then continue; end if;
      pct := 100 * spent / b.monthly_amount;
      select max(t) into th from unnest(b.thresholds) t where t <= pct;
      if th is not null and not exists (select 1 from public.alerts where dedupe = format('budget:%s:%s:%s', b.scope, m, th)) then
        perform public.alert_raise(null, format('budget:%s:%s:%s', b.scope, m, th), case when th >= 100 then 'critical' when th >= 90 then 'high' when th >= 75 then 'warning' else 'info' end,
          format('%s: %s%% of the monthly budget', nm, round(pct)), format('%s %s of %s %s (%s)', b.currency, round(spent, 2), b.currency, b.monthly_amount, basis), 'finance', pct); n := n + 1;
      end if;
    exception when others then raise warning 'Budget %: %', b.scope, sqlerrm; end;
  end loop;
  -- Nobody has picked it up: everyone with full access is told once.
  for x in select a.id from public.alerts a left join public.alert_rules ar on ar.key = a.rule_key where a.status = 'open' and a.escalated_at is null and a.severity in ('high', 'critical')
            and coalesce(ar.escalate_minutes, 240) > 0 and a.opened_at < now() - make_interval(mins => coalesce(ar.escalate_minutes, 240)) loop
    update public.alerts set escalated_at = now() where id = x.id; perform public.alert_tell(x.id, 'executive', 'escalated');
  end loop;
  return n;
end $$;
create or replace function public.admin_alerts(p_status text default 'live') returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.admin_can('engineering.view') then perform public.admin_require('overview.view'); end if;
  return jsonb_build_object('alerts', coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object('ack_name', p.username, 'resolved_name', q.username, 'owner_name', r.name)) from (select * from public.alerts where case p_status when 'live' then status <> 'resolved' when 'resolved' then status = 'resolved' else true end order by status = 'resolved', opened_at desc limit 200) a
      left join public.profiles p on p.id = a.ack_by left join public.profiles q on q.id = a.resolved_by left join public.admin_roles r on r.key = a.owner_role), '[]'),
    'rules', (select jsonb_agg(to_jsonb(r) - 'sql' order by r.area, r.name) from public.alert_rules r));
end $$;
create or replace function public.admin_alert_act(p_id uuid, p_action text, p_note text) returns void language plpgsql security definer set search_path = '' as $$
declare a public.alerts;
begin
  select * into a from public.alerts where id = p_id for update;
  if not found then raise exception 'No such alert' using errcode = 'P0002'; end if;
  -- The team that owns the alert can handle it too, not only engineering.
  if not (public.admin_session_ok() and exists (select 1 from public.admin_roles_of(auth.uid()) r where r = a.owner_role)) then perform public.admin_require('engineering.manage'); end if;
  if a.status = 'resolved' then raise exception 'This alert is already resolved' using errcode = '22023'; end if;
  if p_action = 'acknowledge' then update public.alerts set status = 'acknowledged', ack_by = auth.uid(), ack_at = now() where id = p_id;
  elsif p_action = 'resolve' then
    if char_length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'Say how it was resolved' using errcode = '22023'; end if;
    update public.alerts set status = 'resolved', resolved_by = auth.uid(), resolved_at = now(), resolution = left(p_note, 1000) where id = p_id;
  else raise exception 'Unknown action' using errcode = '22023'; end if;
  perform public.admin_audit('alert.' || p_action, 'alert', p_id, jsonb_build_object('title', a.title), null, null, p_note);
end $$;
create or replace function public.admin_alert_rule_set(p_key text, p jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare was public.alert_rules;
begin
  perform public.admin_require('engineering.manage');
  select * into was from public.alert_rules where key = p_key for update;
  if not found then raise exception 'Unknown rule' using errcode = '22023'; end if;
  if nullif(p ->> 'auto_action', '') is not null then
    if p ->> 'auto_action' is distinct from was.auto_allowed then raise exception 'This alert can''t act on its own' using errcode = '22023'; end if;
    perform public.admin_require('ai.manage');
  end if;
  update public.alert_rules set threshold = coalesce((p ->> 'threshold')::numeric, threshold), window_minutes = coalesce((p ->> 'window_minutes')::integer, window_minutes), severity = coalesce(p ->> 'severity', severity), owner_role = coalesce(p ->> 'owner_role', owner_role),
    enabled = coalesce((p ->> 'enabled')::boolean, enabled), escalate_minutes = coalesce((p ->> 'escalate_minutes')::integer, escalate_minutes), auto_action = case when p ? 'auto_action' then nullif(p ->> 'auto_action', '') else auto_action end, updated_by = auth.uid() where key = p_key;
  perform public.admin_audit('alert.rule', 'alert_rule', null, jsonb_build_object('key', p_key), to_jsonb(was) - 'sql', p, null, 'engineering.manage');
end $$;
create or replace function public.admin_incidents() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.admin_can('engineering.view') then perform public.admin_require('overview.view'); end if;
  return coalesce((select jsonb_agg(to_jsonb(i) || jsonb_build_object('owner_name', p.username, 'updates', (select jsonb_agg(jsonb_build_object('at', u.at, 'status', u.status, 'note', u.note, 'by', q.username) order by u.at desc) from public.incident_updates u left join public.profiles q on q.id = u.author where u.incident_id = i.id)))
    from (select * from public.incidents order by (status = 'resolved'), started_at desc limit 100) i left join public.profiles p on p.id = i.owner), '[]');
end $$;
create or replace function public.admin_incident_save(p_id uuid, p jsonb) returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.incidents; st text := coalesce(p ->> 'status', 'investigating');
begin
  perform public.admin_require('engineering.manage');
  if char_length(btrim(coalesce(p ->> 'note', ''))) < 3 then raise exception 'Write an update' using errcode = '22023'; end if;
  if p_id is null then
    insert into public.incidents (ref, title, severity, status, services, owner, alert_id, created_by) values ('INC-' || lpad(nextval('public.incident_ref_seq')::text, 4, '0'), btrim(p ->> 'title'), (p ->> 'severity')::integer, st,
      coalesce(array(select jsonb_array_elements_text(p -> 'services')), '{}'), auth.uid(), nullif(p ->> 'alert_id', '')::uuid, auth.uid()) returning * into i;
  else
    update public.incidents set status = st, severity = coalesce((p ->> 'severity')::integer, severity), resolved_at = case when st = 'resolved' then coalesce(resolved_at, now()) end where id = p_id returning * into i;
    if i.id is null then raise exception 'No such incident' using errcode = 'P0002'; end if;
  end if;
  insert into public.incident_updates (incident_id, status, note, author) values (i.id, st, left(btrim(p ->> 'note'), 4000), auth.uid());
  perform public.admin_audit(case when p_id is null then 'incident.open' else 'incident.update' end, 'incident', i.id, jsonb_build_object('ref', i.ref, 'status', st), null, null, p ->> 'note', 'engineering.manage');
  return i.id;
end $$;
create or replace function public.admin_release_add(p_kind text, p_ref text, p_title text, p_at timestamptz, p_ends timestamptz) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.admin_require('engineering.manage');
  insert into public.release_log (kind, ref, title, at, ends_at, by_user) values (p_kind, left(coalesce(p_ref, ''), 100), btrim(p_title), coalesce(p_at, now()), p_ends, auth.uid());
  perform public.admin_audit('release.add', 'release', null, jsonb_build_object('kind', p_kind, 'title', p_title), null, null, null, 'engineering.manage');
end $$;

-- ------------------------------------------------------------------ the checker (edge function admin-ops)
insert into vybe_private.workers (name, key) values ('ops', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text)) on conflict (name) do nothing;
update vybe_private.workers p set url = regexp_replace(e.url, '/email-send$', '/admin-ops') from vybe_private.workers e where p.name = 'ops' and p.url is null and e.name = 'email' and e.url ~ '/email-send$';
create or replace function public.ops_worker_ok(p_key text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select w.key = p_key from vybe_private.workers w where w.name = 'ops'), false) and coalesce(char_length(p_key), 0) >= 32
$$;
create or replace function public.ops_call(p_task text) returns void language plpgsql security definer set search_path = '' as $$
declare u text; k text;
begin
  select url, key into u, k from vybe_private.workers where name = 'ops' and url is not null;
  if u is null or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 30000)' using u, jsonb_build_object('task', p_task), jsonb_build_object('Authorization', 'Bearer ' || k, 'Content-Type', 'application/json');
end $$;
create or replace function public.ops_tick() returns void language plpgsql security definer set search_path = '' as $$
begin
  begin perform public.usage_collect(); if extract(hour from now() at time zone 'Africa/Johannesburg') < 2 then perform public.usage_collect(public.sa_day() - 1); end if; exception when others then raise warning 'usage: %', sqlerrm; end;
  delete from public.live_participants where joined_at < now() - interval '24 hours';   -- a lost "left" message is never billed as minutes
  begin perform public.health_collect(); exception when others then raise warning 'health: %', sqlerrm; end;
  begin perform public.alerts_tick(); exception when others then raise warning 'alerts: %', sqlerrm; end;
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('live_participant_event','usage_put','usage_collect','provider_sync_store','provider_sync_due','to_zar','provider_month','admin_providers','admin_spend','admin_cost_add','admin_cost_void','admin_budget_set','admin_provider_set','admin_ai_usage','admin_live_usage',
     'health_put','health_collect','admin_health','alert_tell','alert_raise','alerts_tick','admin_alerts','admin_alert_act','admin_alert_rule_set','admin_incidents','admin_incident_save','admin_release_add','ops_worker_ok','ops_call','ops_tick') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname like 'admin\_%' then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.proname in ('live_participant_event','provider_sync_store','provider_sync_due','health_put','ops_worker_ok','ops_tick') and exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function %s to service_role', f.sig); end if;
  end loop;
end $$;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('vybe-ops', '*/5 * * * *', 'select public.ops_tick()');
    perform cron.schedule('vybe-ops-health', '2-59/5 * * * *', 'select public.ops_call(''health'')');
    perform cron.schedule('vybe-ops-providers', '17 */6 * * *', 'select public.ops_call(''providers'')');
    perform cron.schedule('vybe-cron-log-trim', '50 2 * * *', 'delete from cron.job_run_details where start_time < now() - interval ''14 days''');
  end if;
exception when others then raise warning 'Scheduling failed: %', sqlerrm; end $$;
select public.ops_tick();
