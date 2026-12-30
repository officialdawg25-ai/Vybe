# VYBE administration: system audit (Phase 1)

Date: 2026-12-30. Base commit: `75aa73c` (production `main`, database update 130).

**How this was established.** Every migration (122) was applied in order to a local Postgres (PGlite) and the resulting
schema was read back: 285 tables (all with row level security), 920 functions. The app, 21 edge functions, both Cloudflare
Workers, 12 GitHub workflows and existing audit documents were read. The live database was **not** read: the Supabase
connector available to this session belongs to a different project, and live reads go through `db-update.yml`.

| Label | Meaning |
| --- | --- |
| VERIFIED | Exists in the code or schema and was read there |
| PARTIAL | Exists, but does not cover what the brief asks |
| MISSING | Looked for and not found |
| INFERRED | Follows from what was read, but needs the live system to confirm |
| PROPOSED | To be built (see `admin-command-centre-architecture.md`) |

## 1. Application and infrastructure

| Item | State | Evidence |
| --- | --- | --- |
| React 18 / Vite 8 / TypeScript app, Capacitor Android and iOS shells | VERIFIED | `package.json`, `android/`, `ios/` |
| Cloudflare Worker `vybe`: static app, `/m/*` signed media from private R2, `/api/app/release` | VERIFIED | `worker/index.ts`, `wrangler.jsonc` |
| Cloudflare Worker `vybe-intelligence`: the only caller of Workers AI, every request reserved and settled in Postgres | VERIFIED | `workers/intelligence/` |
| Supabase: Postgres, Auth, Storage, Realtime, 21 edge functions, `pg_cron`, `pg_net` | VERIFIED | `supabase/` |
| Cloudflare R2 (`vybe-private-media`, `vybe-public-media`) and Stream (video, broadcasts) | VERIFIED | `_shared/handlers/{mediaurl,stream,broadcast}.ts` |
| LiveKit: live rooms, STAGE, calls, spaces; signed webhook received | VERIFIED | `_shared/handlers/live.ts` |
| Firebase Cloud Messaging (Android push) through an outbox | VERIFIED | `_shared/handlers/push.ts`, `push_outbox` |
| SMTP email through an outbox, with suppressions | VERIFIED | `email-send`, `email_outbox`, `email_suppressions` |
| Google Maps (Places, Routes, Static) with per-day ceilings | VERIFIED | `maps_gate`, `maps_usage_log`, `platform_config.maps_daily_caps` |
| PayFast and Ozow | VERIFIED | `_shared/payments.ts`, `payment_notifications` |
| Separate staging environment | MISSING | One Supabase project and one production Worker; branch previews fail to build |

## 2. Administration that already exists (kept and reused)

| Capability | State | Where |
| --- | --- | --- |
| Admin portal at `/admin`, 18 pages | VERIFIED | `src/portals/AdminPortal.tsx`, `src/pages/admin/` |
| Staff roles | PARTIAL | `staff.role` is `moderator`, `admin` or `dispute_reviewer`; no granular permissions, no expiry, no way to grant a role in the app |
| Server-side enforcement | VERIFIED | `is_admin()` / `is_staff()` inside about 150 functions and 100 policies |
| Audit log | PARTIAL | `audit_log`, written by 108 functions; no previous/new values, reason, session or role; nothing stops the database owner role from editing it |
| Feature switches (42) enforced by triggers | PARTIAL | `feature_switches`, `feature_on()`; global on/off only |
| Moderation cases, decisions, appeals, legal hold, automatic screening | VERIFIED | `moderation_*`, `mod_decide` |
| Account restrictions (warn, limit posting, suspend) | PARTIAL | Only from a moderation case; no user directory |
| Finance: double-entry journal, fee policies, refunds, chargebacks, payouts with dual control, reconciliation | VERIFIED | `journal_entries`, `fee_policies`, `finance_reconcile` |
| Ticket trust: sales review, evidence, risk rules, scan investigations | VERIFIED | `src/pages/admin/Trust.tsx` |
| AI budget: daily cap, reserve, per-feature and per-model switches, member limits | VERIFIED | `ai_settings`, `ai_features`, `ai_requests` |
| Client performance and media health samples | VERIFIED | `client_metrics`, `media_health` |
| Retention policies and runs | VERIFIED | `retention_policies`, `retention_apply` |
| Problem reports from members | PARTIAL | `app_problem_reports`; only "handled" or not, and the member never gets an answer |

## 3. What the brief needs and VYBE does not have

| Need | State | Finding |
| --- | --- | --- |
| DAU / WAU / MAU, active now, retention | **MISSING** | Nothing records that a person opened the app. `post_views` holds person + day but only for people who watched a post. `ui_counts` is anonymous. True counts can only start from the day recording starts |
| Device / operating system mix | MISSING | `client_metrics.device` is anonymous and sampled 1 in 4 |
| User search and profile for staff | MISSING | |
| Provider registry, spend, budgets | MISSING | No table holds a provider cost |
| Cloudflare billed cost | PROPOSED | Cloudflare has `GET /accounts/{id}/billable-usage` (returns `BilledCost`). Needs a token with billing read; none of the current function secrets is documented as having it |
| Supabase billed cost | MISSING | No public billing API was found in Supabase's documentation; invoices must be entered. Database and storage size can be measured from inside the database |
| LiveKit participant minutes | MISSING | Webhooks for joins and leaves arrive already but durations are not stored. They can be |
| AI spend per feature / model / member | PARTIAL | Neurons and tokens are stored per request; no money figure |
| Payment gateway fees | PARTIAL | `payment_notifications.fee_cents` when the gateway reports it |
| Configuration registry, versions, rollback | MISSING | Settings are spread over `platform_config`, `ai_settings`, `safety_settings`, `rec_config`; changes overwrite |
| Alerts, incidents, escalation | MISSING | One hard-wired alert (broadcast budget) |
| Service health checks | MISSING | |
| Support cases, workforce records, message campaigns | MISSING | |
| Error tracking / tracing service (Sentry or similar) | MISSING | Logs exist only in the Supabase and Cloudflare dashboards |
| MFA for staff | MISSING | Supabase Auth supports it; VYBE never asks for it |

## 4. Scheduled work (`pg_cron`, 21 jobs)

expire-orders, release-refunds, reconcile, email, retention, seat-holds, media-move, recaps-tick, push, ai-bank,
community-plans-expire, verification-housekeeping, domain-events, booking-shares, intents-semantic, rec-exposures-purge,
rec-outcomes, capsule-sweep, org-publish, location-purge, broadcast-purge / broadcast-budget. Registration swallows errors
(`exception when others then null`), so whether each one runs in production is INFERRED until read from `cron.job_run_details`.

## 5. Hard-coded values

| Decision | Values |
| --- | --- |
| **Become admin settings** (business policy, already in tables) | order hold, tickets per order, VAT, settlement hold, payout minimum and cooling-off, dual-control amount, refund window, sales review, rotating QR, booking fee and windows, shop checkout, Maps ceilings, broadcast budgets, AI caps, safety thresholds |
| **Become admin settings** (new) | posts per day, comments per hour, live viewers ceiling, support contact, currency rate for estimates, security policy, alert thresholds |
| **Stay in code** | upload size limits (enforced in three places that must agree, plus provider limits), signature lifetimes, retry and polling intervals, cache sizes, encryption parameters, state machines, commission arithmetic |

## 6. Risks found while auditing

1. Every administrator has every power, including bank-detail reveal and payouts.
2. If the only administrator loses access there is no in-app recovery; it needs the SQL editor.
3. `audit_log` can be edited by any function running as the database owner.
4. Failed scheduled jobs are silent.
