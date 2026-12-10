# VYBE Social Identity, Experience & Trust: Phase 0 audit

Date: 10 December 2026. Base: `main` at 2e05da9 (production site version 45529bce).

Labels: **VERIFIED** means I read the code or migration, or saw it in a production log. **PARTIAL** means it exists with a gap. **INFERRED** means it follows from the code, but I have not seen it in production. **PROPOSED** means new work. **BLOCKED** means it needs you, a provider or a lawyer.

## 1. What I inspected

- **Database:** all 83 migrations in `supabase/migrations`, which define 209 tables. I read the definitions of `events`, `event_rsvps`, `experiences`, `experience_members`, `plans`, `subscriptions`, `studio_entitlements`, `verification_plans`, `badge_orders`, `notifications` and `profiles`, plus the later `alter table` changes to `profiles` and `events`.
- **App:**
  - Routes in `src/App.tsx`.
  - `src/pages/Plans.tsx` and `PlanDetail.tsx`.
  - `src/pages/profile/*` (including `Verified.tsx`) and `src/pages/admin/Verification.tsx`.
- **Edge Functions:** the list in `supabase/functions`, plus `_shared/payments.ts` (PayFast and Ozow).
- **Production evidence (GitHub Actions logs, 10 Dec 2026):**
  - Updates 89–91 applied, with every check true.
  - Site deployed.
  - Functions deployed.
  - R2 CORS preflight returns `Access-Control-Allow-Origin` for the app.

**Not inspected:**
- Live row counts. The Supabase MCP connected to this session points at a different project, so I don't use it.
- The PayFast and Ozow merchant dashboards.
- Cloudflare billing.

## 2. What exists and can be reused

| Area | What is there | Status | Reuse |
|---|---|---|---|
| Plans | `/app/plans` with Discover / Mine / Hosting tabs and `/app/plans/:id`, all on the **one `events` table**. Events have visibility (public/friends/invite), capacity, community or organisation, category, format (in person or online), venue, geo and price. Tickets, seats and refunds sit on top of events. | VERIFIED | Plans stay on `events`. No second plans table. |
| Taking part | `event_rsvps` with statuses (going, maybe, invited and others), per-RSVP visibility, invites, and the `rsvp_notify` trigger | VERIFIED | This is INTEREST → COMMIT. |
| Experience memory | `experiences` + `experience_members` (Recaps), states upcoming → happening → collecting → production → published → preserved, with member consent | VERIFIED | This is EXPERIENCE → REMEMBER → CONTINUE. |
| Group decisions | Polls and votes exist for posts (`post_poll_*`) and communities (`community_polls`). Tasks exist for community projects (`community_project_tasks`). | VERIFIED, but **not on plans** | The same patterns work for plan decisions and tasks. |
| Identity | One `auth.users` plus `profiles` (public columns) and `profile_private` (owner only), with column grants. Also `creator_profiles`, `portfolio_items`, `organizations` and `organization_members`. | VERIFIED | One account. Nothing new for auth. |
| Privacy | `dm_policy`, `follow_policy`, `show_followers`, `share_activity`, close friends, blocks, "view as". Defaults for under-18s are enforced in the database (migration 79). | VERIFIED | Granular privacy builds on these. |
| Organisation verification | `organizations.verified_at`, set by staff only | VERIFIED | One scoped "organisation" check. |
| Lineup verification | `event_lineup.verified_at` | VERIFIED | The "organiser/performer" scope. |
| **"VYBE Verified" blue tick** | **Paid**: `verification_plans` → `badge_orders` → PayFast/Ozow → `fulfill_badge_order` sets `profiles.verified_until`. No identity is checked. Admins can also set it. | VERIFIED | **Conflict, see section 4.** |
| Payments | PayFast and Ozow (`pay-start`, `payfast-itn`, `ozow-notify`), plus `orders`, `ledger_entries`, double-entry journals, refunds, payouts and disputes. `PAYFAST_SANDBOX` switches to sandbox. | VERIFIED (code); whether it runs live or sandbox is INFERRED from secrets I can't read | Any future paid feature uses this ledger. No second payment system. |
| Subscriptions | `plans` (id + features), `subscriptions` (provider ref) and `studio_entitlements` (grant/order/store) | VERIFIED | Any premium tier reuses these. |
| Notifications | One `notifications` table with 50+ types, deduplication (`unique (user_id, dedupe_key)`), push via `push_outbox`, and `notif_prefs` | VERIFIED | VYBE NEXT reads from here. No second notification system. |
| Consent | `legal_documents`, `user_consents` and `accept_legal` (migration 81) | VERIFIED (update 89) | Trust Passport sharing consent goes through these. |
| Audit and moderation | `audit_log`, moderation cases and appeals, `account_restrictions` | VERIFIED | Verification decisions are logged here. |
| Analytics | `post_views`, `ui_counts` and `client_metrics` (quota-limited), all first-party | VERIFIED | Ethical analytics: counts only, no third-party trackers. |
| Settings switches | `platform_config`, `site_settings` and `safety_settings` | VERIFIED | Feature flags for each new phase. |
| AI | VYBE Intelligence Worker with a budget and ledger | VERIFIED | VYBE NEXT must work **without** it. AI only re-orders, and that is optional. |

## 3. What is missing

| Brief | Missing | Label |
|---|---|---|
| Five experience types (Spontaneous VYBE, Experience, Open Invite, Mission, Community Gathering) | `events` has no `kind`. The UI treats every plan as an event. | PROPOSED: add `events.plan_kind`, default `experience` so existing plans are unchanged |
| Lifecycle DISCOVER → CONTINUE | Recaps hold the later stages. Nothing ties a plan's stage together. | PROPOSED: work the stage out from real data (RSVPs, time, recap state). Never store a progress number. |
| VYBE Pulse (decisions, votes, tasks, budget, deadlines) | No plan-level decisions, tasks or shared budget | PROPOSED: `plan_decisions` + `plan_decision_votes`, `plan_tasks`, `plan_costs` (planning notes only, **no money moves**), all with RLS "plan members only" |
| New Plans home (Discover / Upcoming / Planning Together / Your Experiences) | Tabs today are Discover / Mine / Hosting | PROPOSED: rebuild `Plans.tsx` on the same queries plus the Pulse tables |
| Identity dimensions, contextual profile actions, Personal World | Pieces exist (creator profile, portfolio, communities, experiences). There is no single "identity" view or per-section privacy. | PROPOSED: a server function `profile_world(uid)` that returns only what the viewer may see, plus per-section visibility settings |
| Scoped verification (personal ID, account authenticity, professional, organisation, organiser, achievement) and the 19-step lifecycle | Only the organisation timestamp, lineup timestamp and the paid tick | PROPOSED: `verification_requests` (scope, state machine), `verification_evidence` (private bucket, owner + reviewer only, retention limit), `verification_credentials` (written **only** by reviewer or provider functions), and a Verification Centre |
| Trust Passport (selective, revocable sharing) | Nothing | PROPOSED: `trust_shares` (credential, audience, expiry, revoked_at) with an audit trail |
| Trust Graph without public scores | Nothing (by design) | PROPOSED: only facts such as "you share 3 plans with Thandi" or "verified organiser". No score, rank or number about a person. |
| VYBE NEXT | Nothing | PROPOSED: server function `vybe_next()` that ranks with rules (deadline nearness, your commitments, open decisions waiting on you). Expiry, dedupe through `dedupe_key`, dismiss and snooze tables, a frequency cap, deep links. No AI needed. |

## 4. Conflicts and decisions that need you

1. **The paid "VYBE Verified" tick.** Today anyone can buy the blue tick, and no identity is checked. The new brief says verification must be scoped and evidence-based. Under the Consumer Protection Act, calling a paid badge "Verified" next to real identity checks risks misleading members. Options:
   - (a) rename the paid badge, for example "VYBE Plus" or "Supporter", keeping existing buyers' days;
   - (b) stop selling it and honour the time already bought;
   - (c) keep it and show next to it "Paid badge, identity not checked".

   This is a live paid product, so **I will not change it without your choice.**
2. **ID and biometric verification provider.** None is connected. Personal-ID verification stays **BLOCKED** until you choose a provider and sign its data-processing agreement. Candidates for South Africa include Smile ID, VerifyNow and Onfido. POPIA §26–27 treats biometrics as special personal information, and a lawyer needs to sign off. I will build the provider interface with a "manual review" provider only.
3. **Monetisation (R99–R199 tiers).** Not built. The payment audit above shows one ledger already exists. Prices, tiers and turning anything on need your explicit approval.
4. **Evidence storage.** Evidence goes in the existing **private** R2 bucket under a separate `verification/` prefix. Only the member and reviewers can read it, through short-lived signed URLs. It is never placed in the public bucket. It is deleted after a decision plus a retention period, and I propose 90 days. Please confirm the retention period.

## 5. South African legal points to review (not legal advice)

| Law | Point |
|---|---|
| **POPIA** | Purpose limitation: collect evidence only for the scope asked for. Special personal information (biometrics, §26): needs explicit consent and a lawful basis. Section 72 if a provider processes outside South Africa. Children (§34–35): no ID verification for under-18s without a guardian. |
| **PAIA** | Update the PAIA manual to list the verification records. |
| **CPA** | Paid badges must not mislead (see 4.1). Clear pricing and cancellation for any subscription. |
| **ECTA** | Electronic agreement records (already kept in `user_consents`). Cooling-off for online purchases (§44). |

## 6. Plan (each phase reversible, behind a switch, tested; nothing published to production without your approval)

| Phase | Scope | Database |
|---|---|---|
| 1 | Plan kinds plus a lifecycle stage worked out from real data; new Plans home (Discover / Upcoming / Planning Together / Your Experiences) | migration 84: `events.plan_kind`, `plan_stage()` |
| 2 | VYBE Pulse: decisions and votes, tasks, cost notes, deadlines; notifications through the existing system | migration 85 |
| 3 | VYBE NEXT, rule-based, with dismiss, snooze and caps | migration 86 |
| 4 | Identity: Personal World view, contextual actions, per-section privacy | migration 87 |
| 5 | Trust: verification requests, evidence, credentials, Verification Centre, admin review, indicators, Passport. Provider interface with **manual review only**; external providers BLOCKED. | migration 88 |
| 6 | Trust Graph facts (no scores), design pass, analytics counts, full checks | migration 89 |

What I will not do:
- create a second auth, profile, posts, notifications or payments system;
- issue credentials from the browser;
- show public trust scores;
- collect ID documents "just in case";
- turn on paid features.

## 7. Build status (phases 1–6)

Built on the existing tables: `events` stays the single plans table, `profiles` the single profile, `notifications` the single inbox, `audit_log` the single staff record. Every new table has RLS on, and members have no direct write grants; every change goes through a checked server function. Each phase has a switch in `feature_switches` that staff can turn off from Admin → Verification.

| Phase | What shipped | Database | Switch |
|---|---|---|---|
| 1. Plans home | Kind of plan (spontaneous, experience, open invite, mission, gathering) as the first step of a plan; Plans tabs Discover / Your upcoming / Planning together / Your experiences | migration 84 (update 92) | — |
| 2. VYBE Pulse | On a plan: lifecycle trail, group questions with votes, jobs people can claim, shared costs with an each-person estimate; only host, going and maybe see it | migration 84 | `plans_pulse` |
| 3. VYBE NEXT | “What’s next” on Home and Plans: votes waiting, jobs, plans to prepare, invites, memories to make; “Not now” snoozes or hides | migration 84 | `vybe_next` |
| 4. Personal World | A World tab on profiles: what VYBE checked, interests, experiences, contributions, open opportunities, what you share with them as plain facts; the owner chooses Everyone / Friends / Only me per section; blocked people see nothing; under-18s are friends-only | migration 85 (update 93) | `identity_world` |
| 5. Verification Centre | Members ask VYBE to check one thing (account, professional, organisation, organiser, achievement) with links, references or notes; staff review, ask for more, decline or approve with a validity; every step is logged and the member is notified | migration 85 | `verification_centre` |
| 6. Trust Passport | A member shares a valid credential with one person or a private link (1–90 days) and can stop it at any time; revoking a credential stops its shares | migration 85 | `trust_passport` |

The lifecycle Pulse shows (`plan_stage`), worked out per viewer from data the plan already has: discover → interest → coordinate → commit → prepare → experience → remember → continue (or cancelled).

### Choices taken because the decisions in section 4 were not answered
- **Paid “VYBE Verified” tick:** left as it is. The Verification Centre states plainly that it is bought separately and does not check identity.
- **Personal ID:** not offered. No identity provider is connected, so the server refuses the request and VYBE collects no ID documents or biometrics.
- **Evidence:** links (https only), references and notes; no file uploads. Evidence is deleted 90 days after a decision and immediately on withdrawal (`verification_housekeeping`, daily when pg_cron is available).
- **Monetisation:** none built.
- **No trust score:** shared facts only (friends, mutual friends, plans and communities in common).

### Still needed
- Legal review of the verification wording and retention (POPIA) before promoting it.
- A decision on the paid tick and an identity provider if personal ID checks are wanted.

### Tests
- DB (PGlite): migration 84 and 85 suites in `tests/db/rls.test.ts`, packaged updates 92 and 93.
- Unit: `tests/unit/plans.test.ts`, `tests/unit/verify.test.ts`.
- Browser: `scripts/plans-check.mjs`, `scripts/trust-check.mjs`.
