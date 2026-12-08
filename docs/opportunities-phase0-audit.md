# VYBE Opportunities: Phase 0 architecture audit

Date: 2026-12-08. Base: `main` at c4aff65. This document changes nothing. It is the audit the brief asks for before implementation.

Status key: **VERIFIED** (read in the code/migrations named) · **PARTIAL** (exists in part) · **INFERRED** (likely, not proven) ·
**PROPOSED** (designed here, not built) · **BLOCKED** (needs the owner).

## 0. Context in the brief vs the repository

| Brief says | Repository says | Status |
|---|---|---|
| Supabase project `cywttshtpktsynfopznj` | `ukgtcungmisthtmknxni` in `src/lib/supabase.ts` and every workflow; the brief's ref appears nowhere | **BLOCKED**: owner to confirm. Nothing will be pointed at another project. |
| Hosting on Cloudflare Pages | Cloudflare **Workers** (`wrangler`, `deploy.yml`, `vybe.officialdawg25.workers.dev`) | **VERIFIED**: plan uses Workers. |
| Branch `foundation/greenfield-v1` | Not on the remote | **VERIFIED**: work goes on `claude/opportunities-*` branches off `main`. |
| Main nav: Home, Discover, Friends, Plans, Communities, Opportunities, Profile | `src/Shell.tsx` NAV: Home, Discover, Reels, VYBE STAGE, Friends, Plans, Communities; Profile via the avatar menu | **Decided (owner, 2026-12-08):** Opportunities lives inside Discover, not in the main navigation. |

## 1. What already exists and will be extended (not duplicated)

| Capability the brief asks for | Existing system | Evidence | Status |
|---|---|---|---|
| Auth, profiles | Supabase Auth + `profiles`, `profile_details`, `profile_private` | core schema, migration 11 | **VERIFIED**: reuse |
| Organisations + team roles | `organizations`, `organization_members` (roles `owner`/`admin`/`editor`, `status`), `org_role(oid)` definer helper, Org Portal | migrations 3, 19, 20; `src/portals/OrgPortal.tsx` | **VERIFIED**: reuse. Brief's richer team roles (recruiter, finance, viewer) need a column, not a second org system. |
| Creator identity, disciplines, portfolio, credits | `creator_profiles`, `creator_disciplines`, `portfolio_items`, `career_credits` (Creator HQ) | migration 45 | **VERIFIED**: reuse as the seeker profile |
| Opportunities | `opportunities` table: org-only publisher, 6 kinds (gig, collaboration, casting, commission, job, open_call), compensation in words, deadline, open/closed; guard trigger, RLS | migration 46 | **PARTIAL**: becomes the canonical record; extend, don't replace |
| Applications | `opportunity_applications`: one per person, message + ≤6 portfolio items; states submitted/shortlisted/declined/accepted/withdrawn; `opportunity_apply/withdraw/review` RPCs; notifications both ways | migration 46 | **PARTIAL**: extend states and add screening answers |
| UI | `/app/industry` (Directory, Opportunities, My applications tabs), `OrgOpportunities` in the Org Portal | `src/pages/Industry.tsx`, `src/components/OrgOpportunities.tsx`, `src/lib/industry.ts` | **PARTIAL**: becomes Opportunities hub |
| Services marketplace | `booking_services` (title, duration, fixed price or on request) shown on the creator page | migration 49 | **PARTIAL**: Services tab reads these; adds categories/packages, not a new table family |
| Bookings, quotes, paid engagements | `bookings` (requested → awaiting_payment → confirmed → completed; declined/cancelled/disputed), price set on accept, commission frozen server-side, `booking_orders` through PayFast/Ozow ITN, journal + ledger, settlement hold, admin refunds; chargebacks (57) | migrations 49, 57 | **VERIFIED**: the only payment path for Opportunities |
| Commission / monetisation | `commission_for(user, product)` with creator plans (free/pro/studio) | migration 47 | **VERIFIED**: reuse; any opportunity fee is a new `product` value, not a new ledger |
| Messaging | `conversations`, `conversation_members`, `messages` (+ E2E chat keys) | core schema, 12, 54 | **VERIFIED**: engagement threads reuse it |
| Notifications | `notifications` + `notifications_type_check` (latest list in migration 50) | migration 50 | **VERIFIED**: add types, no new channel |
| Saves | `saves` is posts only | core schema | **PARTIAL**: needs `opportunity_saves` (or a generic save) |
| Reports / moderation | `reports` (entity types profile, post, comment, message, community, event, stream, event_review), `risk_cases`, `audit_log`, admin pages | core, 29 | **PARTIAL**: add `opportunity`/`service` entity types |
| Social distribution | `posts.organization_id` exists; no link from a post to an opportunity | migration 6 | **PROPOSED**: `posts.opportunity_id` so a share is a post pointing at the one canonical record |
| Media | R2 via `media-url` signer, Stream for video, `media_assets` | migrations 53, 55 | **VERIFIED**: reuse for briefs/attachments |
| Verification | `profiles.verified_until`, a **paid** "VYBE Verified" badge | migration 11 | **Risk**: see §3 |

## 2. Missing capabilities (gap list)

| Gap | Phase | Status |
|---|---|---|
| Individuals (not only organisations) publishing; brief's categories A–J; location/remote/hybrid; budget range in minor units + currency (ZAR default, not hard-coded); visibility; slots/openings; draft → published → paused → closed → filled → archived lifecycle | 1 | **PROPOSED** |
| Screening questions, required materials, per-opportunity answers | 2 | **PROPOSED** |
| Extended pipeline: viewed, in review, interview, offer, hired (with today's states kept compatible) + status history table | 2 | **PROPOSED** |
| Saved opportunities, alerts by category/discipline/city | 1–2 | **PROPOSED** |
| Engagement workspace (milestones, files, thread) after accept, built on `bookings` + a conversation | 4 | **PROPOSED** |
| Offers/quotes/agreements: an offer row that, when accepted, creates a `bookings` row in `awaiting_payment`, so payment uses the existing pipeline unchanged | 4–5 | **PROPOSED** |
| Opportunity → post share, public share page (signed-out view, OG tags) | 1 / 8 | **PROPOSED**: the app is a client-rendered SPA on Workers; real SEO needs the Worker to render meta tags for `/o/:slug` |
| For You ranking (disciplines, city, open_to, history) | 6 | **PROPOSED**: SQL ranking first, no ML service |
| Org team roles for hiring (recruiter / viewer) | 7 | **PROPOSED**: extend `organization_members.role` check |
| Admin queue for opportunities, scam signals (off-platform payment asks, fees to apply) | 7 | **PROPOSED** |

## 3. Security and trust risks found

1. **Paid badge vs verification.** `verified_until` is set by buying "VYBE Verified". **Decided (owner, 2026-12-08):** no separate trust mark; Opportunities shows the same marks as the rest of VYBE (the VYBE Verified tick on people, the admin-set "Verified by VYBE" mark on organisations), with their existing labels. Nothing on Opportunities describes the tick as an identity or business check.
2. **Applying requires Creator HQ.** `opportunity_apply` rejects people without `creator_profiles`. Fine for creative gigs; for volunteering/jobs the seeker may not be a "creator". Proposal: allow any member, keep portfolio optional.
3. **Opportunity read policy** lets every signed-in user read every open opportunity. Correct for a marketplace, but new private/invite-only visibility must go into this policy, not only the UI.
4. **No payment on Opportunities today.** "Compensation" is text. Any paid flow must go through `bookings` → `booking_orders` → verified ITN → `fulfill_booking_order`. No escrow is claimed; the existing settlement hold is a payout delay, not escrow, and is labelled that way.
5. **Scam surface.** Publishers asking applicants for fees or off-platform payment: needs report types and an admin queue before wide launch.
6. **POPIA.** Applications carry personal data visible to org owners/admins. Retention for withdrawn/declined applications should use the existing `retention_policies` system. Not a compliance claim; needs legal review.

## 4. Dependencies and blockers

| Item | Status |
|---|---|
| Supabase ref confirmation | **BLOCKED** (owner) |
| Database migrations reach production only through "Apply database update" (`db-update.yml`), which the owner runs; this session's direct SQL access is refused | **BLOCKED** for applying; migrations can be written and tested locally (PGlite tests in `tests/db/rls.test.ts`) |
| Nav change (8th icon or replacing one) | Decision needed |
| Verification wording | Decision needed |

## 5. Implementation plan (each phase is one PR, merged/deployed only with approval)

- **Phase 1, foundation (migration 58, additive).** Extend `opportunities`: `publisher_user` (individual publishers, with `organization_id` becoming nullable and a check that exactly one publisher type is set), `category` (A–J) + `subcategory`, `work_mode` (onsite/remote/hybrid, with `remote` kept in sync), `budget_min_cents`/`budget_max_cents`/`currency` (default `ZAR`), `openings`, `visibility`, `slug`, lifecycle `status` (old `open`/`closed` stay valid). Add `opportunity_saves`. Extend reports and notification types. RLS + PGlite tests for every rule. UI: `/app/opportunities` hub with Explore, Publish (7-step), Saved, My Opportunities; `/app/industry` redirects there with the Directory kept as a tab. Nav entry per the decision above.
- **Phase 2, applications.** Screening questions/answers, extended states + `opportunity_application_events` history, publisher pipeline board, applicant timeline. Seekers without Creator HQ.
- **Phase 3, services.** Services tab over `booking_services` (category, packages), search.
- **Phase 4, engagements.** Accepting an application can create an offer → on acceptance a `bookings` row (existing state machine), with a conversation for the thread.
- **Phase 5, commerce.** Payment only through the existing booking pipeline; `commission_for` product for opportunities if the owner wants one. No escrow.
- **Phase 6, intelligence.** For You ranking in SQL; alerts.
- **Phase 7, trust and admin.** Org team hiring roles, admin queue, separate verification layer, scam signals.
- **Phase 8, hardening.** Public share pages with Worker-rendered meta tags, load tests on the RPCs, accessibility pass, retention rules.

Every phase: typecheck, unit tests, PGlite RLS tests, browser check against the mocked backend; nothing reported as working before its flow is exercised end to end.

## 6. Phase 1 status (branch `claude/opportunities-1796741028`)

| Item | Status | Evidence |
|---|---|---|
| Migration 58 `20261216000058_opportunities.sql` (packaged as `supabase/manual/update-62`): personal publishers, categories A–J, kinds, work mode, budget range + currency, country, openings, requirements, start date, visibility, lifecycle, `opportunity_saves`, explore/get/mine reads, apply without Creator HQ, personal publishers review, reports on opportunities, any org admin can edit | **VERIFIED** (test database) | `tests/db/rls.test.ts` "migration 58" (8 tests) + packaged update; full suite 452/452. Also fixes a 46 defect: a second admin could not edit another admin's post. |
| Not yet in production | **BLOCKED** (owner) | Runs only through "Apply database update" → update 62, after merge. Until then the new screens show an error state on production. |
| Discover → Opportunities hub (`/app/discover/opportunities`): Explore (search, category, where, city, paid only, paging), Publish (7 steps, draft or publish, as yourself or an organisation you manage, edit), Applications, My opportunities (status actions, applicants, share), Saved, People (the old Industry directory) | **VERIFIED** (browser, mocked backend) | `scripts/opportunities-check.mjs` 29/29; phone width, no sideways scroll, no page errors |
| Discover entry: shortcut under the filters + band of newest opportunities; main navigation unchanged | **VERIFIED** | same check: nav links unchanged, Discover stays active |
| Shareable link `/app/discover/opportunities/:id` with save, share, report, apply | **VERIFIED** (signed-in) | same check. Signed-out pages with search-engine tags: **PROPOSED** (phase 8). |
| `/app/industry` links redirect to the matching tab; notifications open the opportunity | **VERIFIED** | same check; `src/pages/Notifications.tsx` |
| Unit tests: categories/kinds match the database, money formatting, step checks | **VERIFIED** | `tests/unit/opportunities.test.ts`; 376/376 |
| Org Portal keeps its quick form (now links to the full publisher) | Existing | `src/components/OrgOpportunities.tsx` |
| Sharing as a feed post pointing at the record, For You ranking, screening questions, engagement workspaces, offers through bookings | **PROPOSED** (phases 2–6) | |
