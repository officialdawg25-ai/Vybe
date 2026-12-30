# VYBE administration: how it is built

Read with [the audit](admin-command-centre-audit.md) (what existed) and [the test report](admin-command-centre-test-report.md) (what is proven).

## The rule behind every decision

One Supabase project, one sign-in, one database. The administration adds functions and tables beside what exists. It has no
second login, no copy of members, and no second ledger. The browser never decides anything: every screen calls a database
function, and that function checks the caller's permission before it does anything.

```
Browser (/admin)  ──signed-in RPC──►  Postgres functions: admin_can(permission) → work → audit_log
                  ──admin-ops──────►  Edge function: asks Postgres "may this person?" → provider APIs
pg_cron ──every few minutes────────►  Postgres: figures, usage, alerts, campaigns
        ──pg_net + worker key──────►  admin-ops: health checks, Cloudflare usage and billing
LiveKit ──signed webhook───────────►  livekit-webhook → participant minutes
```

## Roles and permissions

38 permissions in 13 roles. `staff` stays the record for Super Administrator (`admin`), Trust and Safety (`moderator`) and
Booking Dispute Reviewer; every other role is a row in `admin_role_grants` with a reason, a giver and an optional end date.

- Existing admin functions that used `is_admin()` now ask for one permission each. A Super Administrator has all of them, so nothing they could do before is lost.
- **Two people.** Changing roles, sensitive settings and mass messages wait for a second administrator. The setting `security.dual_approval` starts as `auto`: it applies as soon as a second person is able to approve. With one administrator, actions go straight through, and the record says so.
- **Second factor.** `security.require_mfa` starts off, so that nobody is locked out. Turn it on after every administrator has added an authenticator app (Security → Your sign-in).
- **Emergency access** lasts one hour, needs a written reason, tells every Super Administrator, and can never change roles.

## Data model (database updates 131 to 135)

| Update | Migration | Tables | Main functions |
| --- | --- | --- | --- |
| 131 | `20270218000123_command_foundation` | `app_settings`, `admin_roles`, `admin_permissions`, `admin_role_permissions`, `admin_role_grants`, `admin_approvals`, `config_registry`, `config_versions`, `beta_testers`, `admin_actions`, `admin_access_reviews` | `admin_can`, `admin_me`, `admin_do`, `admin_config*`, `admin_flag*`, `my_features_off`, `admin_audit_search`, `admin_emergency_*` |
| 132 | `20270219000124_command_people_metrics` | `member_activity_days`, `metric_definitions`, `metric_days` | `metrics_tick`, `admin_metrics`, `admin_users`, `admin_user*` |
| 133 | `20270220000125_command_providers_health` | `providers`, `provider_usage_days`, `provider_costs`, `provider_prices`, `budgets`, `health_checks`, `health_history`, `alert_rules`, `alerts`, `incidents`, `incident_updates`, `release_log`, `live_participants`, `live_usage_days` | `usage_collect`, `provider_sync_*`, `admin_spend`, `admin_live_usage`, `alerts_tick`, `admin_incident*` |
| 134 | `20270221000126_command_business` | `support_cases`, `support_messages`, `workforce_people`, `workforce_items`, `message_templates`, `message_campaigns`, `credential_register`, `admin_saved_views`, `report_definitions` | `admin_list`, `admin_case*`, `my_support_*`, `admin_campaign_*`, `campaigns_tick`, `admin_report`, `admin_search` |

Every table has row level security and no direct access from the browser. Existing tables that gained columns: `audit_log`
(role, reason, before, after, session) and `feature_switches` (share of people, groups).

**The audit record** can be added to and read. A trigger refuses updates, deletes and truncation, including from the server.
The owner of the database project could still remove the trigger in the SQL editor; no design inside one database prevents that.

## Figures

Each figure has one row in `metric_definitions`: what it means, its source tables, its method and its SQL. A figure per day is
stored in `metric_days`, so a page reads stored rows, never raw tables. Rules:

- Days are South African days. The overview therefore says "Today", not "24h".
- A day nobody measured is shown as "No data". It is never shown as zero.
- DAU, WAU and MAU count different people who had the app open in the last 1, 7 and 30 days. **Recording starts when update 132 is applied.** WAU is complete after 7 days and MAU after 30; the screen says since when.
- If one figure fails, it shows its own error and the others still appear.

## Money spent

Two figures that are never added together:

| Kind | Where it comes from |
| --- | --- |
| **Billed** | A provider's billing API, or an invoice entered by a person with its reference |
| **Estimated** | Measured usage × a list price in `provider_prices`, always labelled as an estimate |

| Provider | Usage | Billed cost |
| --- | --- | --- |
| Cloudflare Workers, R2, Stream | Cloudflare analytics API, needs a token | Cloudflare billable-usage API, needs the same token |
| Cloudflare Workers AI | Measured by VYBE per request, feature, model and member | Same |
| LiveKit | Participant minutes measured by VYBE from LiveKit's signed webhooks | Enter invoices |
| Supabase | Database and storage size, read inside the database | Enter invoices: no public billing API was found |
| Google Maps, Firebase, SMTP | Counted by VYBE | Enter invoices |
| PayFast, Ozow | Orders and the fee, when the gateway reports it | Same |

Cloudflare usage days are UTC, because that is how Cloudflare counts. All other days are South African.

## Settings and switches

44 settings are registered with a type, limits and a permission. Business values stay in the tables the app already reads
(`platform_config`, `ai_settings` and so on), so there is still one source of truth. A trigger on those tables records every
change as a version, even one made from an older screen. Going back creates a new version; history is never rewritten.

Upload limits, signature lifetimes, retry intervals and encryption parameters deliberately stay in code.

Switches can be on for everyone, a share of people, or groups such as beta testers. A person's share comes from a hash of
their id and the switch, so it is stable. The database refuses the action as well as the app hiding it.

## Alerts

13 rules plus budgets run every five minutes. One problem opens one alert. Alerts can be taken, resolved, and they escalate if nobody
takes them. The only automatic action allowed is pausing AI, and it is off until a person turns it on. Nothing automatic can move money or change accounts.

## When something fails

| Failure | What happens |
| --- | --- |
| A provider API is down | Its last known figures stay, with the error and its age; retries slow down; other providers are not affected |
| No provider token | "Needs a token", never zero and never an error |
| The figures job stops | Stored figures stay visible with their time; a health check reports the job |
| Database updates not applied yet | `/admin` shows the previous administration with a notice; the member app works as before |

## Errors

`src/lib/errorReport.ts` listens on every screen; `guard()` in `supabase/functions/_shared/http.ts` wraps the server functions. Both write to
`app_errors`: one row per kind of error, with the screen, the code position and the release. The database removes addresses, ids, numbers,
links' parameters and keys before saving, and never stores who it was. A person can send 20 an hour, and 300 new kinds are kept a day. An
error marked as fixed opens again if a newer release still has it. Kept for 180 days after it was last seen.

## Not built, and why

- **A staging project.** The workflows are ready; the project costs money and needs the owner. Create it in Supabase, save its project ref as the repository variable `STAGING_PROJECT_REF`, run "Apply database update" with environment `staging` and updates `new-project`, then "Deploy Edge Functions" with environment `staging`. With no project set, both stop; they never fall back to production. Settings belong to the database they are in, so staging has its own.
- **Tracing one request across services.** Errors are collected (below), but Supabase and Cloudflare logs stay in their dashboards.
- **Billing for Supabase, LiveKit, Google and Firebase by API.** Entered as invoices.
- **Passwords and keys.** The key register holds names and dates only. The keys themselves stay in the provider dashboards.

## Putting it live

Order matters only a little; each step tolerates the others being absent.

1. Apply updates `131 132 133 134 135` (131 to 134 were applied on 2026-12-30) (GitHub → Actions → "Apply database update"). Each is all-or-nothing and ends with a table that must be all true.
2. Deploy the functions (GitHub → Actions → "Deploy Edge Functions"). Name them to leave out `orion-status`, which is deployed by hand.
3. Merge, which releases the web app.
4. Optional, for Cloudflare billing: a token with **Billing: Read** and **Account Analytics: Read**, saved in Supabase → Edge Functions → Secrets as `CLOUDFLARE_BILLING_TOKEN`, next to `CLOUDFLARE_ACCOUNT_ID`.
5. Open `/admin`. Check the numbers against known facts, add a second administrator, then require the second factor.

**Going back.** Releasing the previous web version is enough to restore the old screens; the updates only add. The old admin
functions keep their names and keep working for administrators.
