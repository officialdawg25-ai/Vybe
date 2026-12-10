# VYBE Protected Booking: implementation specification for Claude Code

Status labels used throughout: **VERIFIED** (read in this repository), **PROPOSED** (design for you to approve), **BLOCKED** (needs a decision, a contract or a licence that no code can supply), **OPEN QUESTION**.
Nothing in this document is built. No money moves, no table exists, and no provider is integrated for it.

---

## 0. Read this first: what this can and cannot promise

The vision is right and I would build it. Three limits shape everything below, and the product copy must respect them.

1. **VYBE cannot hold booking money today.** PayFast and Ozow settle every payment into **VYBE's own merchant account** (VERIFIED: `docs/settlement-and-legal-review.md` §1). Neither is an escrow. Holding a client's R15,000 until a service is proven means VYBE (or a partner) is holding third-party funds. Under South African law that is a regulated activity or needs a regulated partner (National Payment System Act 78 of 1998 and the SARB directives on third-party payment providers; trust-account and insolvency questions). This is **BLOCKED on a legal and provider decision**. The marketing words "escrow" and "protected funds" must not appear until it is made.
2. **A platform cannot establish truth, only evidence.** GPS shows a phone was near a venue, a QR scan shows two authenticated accounts agreed, a hash shows a file was not altered. None shows a DJ actually played for 90 minutes. The product must say "evidence-backed record", never "proof".
3. **Two parties can collude, and silence is not consent.** Design for it (section 8), do not claim to prevent it.

Everything else (contracts, ledger, check-in, dual confirmation, dispute workflow, eligibility, name protection) is buildable on what VYBE already has.

---

## 1. Audit: what already exists and will be reused (VERIFIED)

| Need | What exists | Where |
| --- | --- | --- |
| Stack | React 18 + Vite + TypeScript, Supabase Postgres + RLS + Edge Functions (Deno), Cloudflare Worker serving the static app | `package.json`, `wrangler.jsonc` |
| **Cloudflare is not storage** | The Worker only serves `./dist`. There is **no R2 bucket**. Private files live in the Supabase `media` bucket under per-user folders and are read through signed URLs | `wrangler.jsonc`, `supabase/migrations/…0002_storage.sql`, `src/lib/media.ts`. The earlier idea of "R2 private evidence storage" is a new infrastructure decision, not an existing capability. Prefer Supabase Storage with a dedicated private `booking-evidence` bucket first |
| Accounts and roles | Supabase Auth, `profiles`, `staff` (moderator/admin), `is_admin()`, organisation roles owner/admin/editor | `…0001_core_schema.sql`, `…0019_org_portal.sql` |
| Artists | An artist is an `organizations` row with `kind = 'artist'` (kinds: organizer, venue, business, creator, brand, artist); `profiles.verified_until` and `organizations.verified` drive badges | `…0010_discover.sql` |
| Verified badge | Paid VYBE Verified (`badge_orders`, `verification_plans`) | `…0013`/`Verified.tsx` |
| Payments | `orders`, `order_items`, `provider_events`, `payment_notifications`, `refunds`, `disputes` (chargeback record), PayFast + Ozow checkout via `pay-start`, signed ITN webhooks `payfast-itn` and `ozow-notify` with amount, signature and server-to-server checks and idempotency | `supabase/functions`, `_shared/payments.ts`, `_shared/handlers/pay.ts` |
| Order kinds | `ticket`, `badge`, `sponsor`; settlement RPCs are service-role only (`fulfil_*`, `close_*`) | `payments.ts`, `…0036_sponsored_posts.sql` |
| Double-entry ledger | `journal_entries`, `journal_lines` (balanced at commit, append-only, idempotent via `post_journal`), `reconciliation_exceptions`, `raise_exception_case` | `…0028_tickets_trust_ledger.sql` |
| Payout controls | `payouts`, `payout_accounts` with bank-change cool-off, requester ≠ approver, dual control above a limit, hold periods, failed-payout handling | `…0028`, `payout-account` function, `docs/settlement-and-legal-review.md` |
| Evidence workflow | `event_evidence` (submitter, status pending/approved/rejected/expired, reviewer, reason, file path, RLS), `event_sales_decisions` (decision log), no self-review rule | `…0028` |
| Risk | `risk_cases`, `risk_rules`, `buyer_flags` | `…0029` |
| Audit | `audit_log` (actor, action, entity, jsonb detail) | `…0001` |
| QR and one-time redemption | Atomic `admit_ticket`, `ticket_scans` log, throttling, and the signed rotating token `VYBE2:<id>:<30 s window>:<sig>` with a DB-only secret (`qr_secret`, `qr_sig`) | `…0028`, `…0037_rotating_ticket_qr.sql`, `src/components/tickets/` |
| Notifications and email | `notifications` with dedupe keys, `email_outbox` drained by `email-send` | `…0027`, `…0029/30` |
| Admin portal | Admin screens for Finance, Trust, Verification, Sponsorship | `src/pages/admin/` |
| Migration process | Numbered migrations + generated `supabase/manual/update-NN/run-me.sql` with guard and a check table that must be all `true`; GitHub Action "Apply database update"; PGlite RLS suite `tests/db/rls.test.ts` | `scripts/sql-updates.mjs`, `.github/workflows/db-update.yml` |
| Tests | Vitest (593 passing), PGlite DB tests, mocked-backend Playwright checks with axe | `tests/`, `scripts/round*-check.mjs` |

### Gaps (VERIFIED absent)
No booking, contract, signature, protected-name, representative-delegation, service-evidence, dual-confirmation, milestone-settlement or Resolution Centre tables or screens. No e-signature provider (DocuSign etc. is not integrated). No fund-holding or conditional-settlement provider. No `pg_cron` guarantee in production (the tickets report records it was not installed), so **deadlines must not depend on cron alone** (see §6.4).

### Unknowns that block parts of this plan
- Which settlement provider VYBE will use (PayFast split payments? Ozow disbursements? Stitch, Peach, Paystack?). Capabilities are **not verified here**; ask each in writing using the checklist already in `docs/settlement-and-legal-review.md` §2.
- Whether PayFast/Ozow secrets are live or sandbox in production (cannot be read from here).
- The legal opinion on fund-holding (§0.1) and on electronic-signature level (ECTA 25 of 2002) for booking contracts.

---

## 2. Principles (binding on every phase)

1. **Extend, never replace.** Reuse orders, `pay-start`, the ITN webhooks, the journal, payouts, `audit_log`, notifications and the admin portal. No parallel auth, no second payment stack, no fabricated transactions.
2. **Money logic lives in the database and in service-role Edge Functions**, never in the browser. A cached "eligible" flag in the UI is never permission (RLS and RPCs re-check every time).
3. **Append-only evidence.** Corrections add rows; nothing is edited or deleted. Contract versions are immutable.
4. **No unilateral release.** A single party's declaration, or a passed deadline, never releases disputed money.
5. **Silence is recorded, not decided.** A missed response is a logged fact that feeds a pre-agreed default procedure, never proof either way.
6. **Honest labels.** Every evidence item is tagged `verified_by_provider`, `verified_by_both_parties`, `self_reported`, or `disputed`. A hash is described as "file unchanged since upload".
7. **Fail closed, idempotent, reconcilable.** Duplicate webhooks, retries and interrupted calls must not double-post or double-pay.
8. **Ship in phases; each phase is independently valuable, tested and reversible** (additive migrations, rollback notes, update-NN package).

---

## 3. Phase plan

Each phase ends with: migration + `update-NN` package, DB/RLS tests, unit tests, a mocked-backend browser check with axe, a rollback note, and an honest report (VERIFIED / PARTIALLY VERIFIED / BLOCKED). Do not start a phase before the previous one is merged and its update applied.

### Phase 1: Identity and booking eligibility (no money)
**Goal.** Only a verified, authorised account can be booked, and the "Book This Artist" call to action is decided by the server.

Tables (PROPOSED):
- `protected_identities` (id, canonical_name, normalised_name, aliases text[], identity_type {individual_artist, public_figure, manager, company, brand, institution, government}, owner_org uuid null, owner_profile uuid null, status {active, pending, released}, created_at). Unique on normalised name per type.
- `identity_claims` (id, claimant uuid, protected_identity uuid null, claimed_name, type, evidence_note, file_path, status {pending, approved, rejected, expired}, reviewed_by, reviewed_at, review_reason). Same shape and no-self-review rule as `event_evidence`.
- `artist_representatives` (org_id, user_id, role {artist, manager, agent}, delegated_by, evidence_claim uuid, status, valid_from, valid_to). A delegation is itself an approved claim.
- `artist_booking_profiles` (org_id pk, services jsonb, min_fee_cents, currency, lead_time_days, cancellation_policy_id, booking_enabled bool default false, updated_at).
- `booking_eligibility` (org_id, checks jsonb, decision {eligible, incomplete, restricted}, reasons text[], decided_at). **Append-only history**; current decision = latest row.

Functions (PROPOSED, `security definer`, `search_path = ''`):
- `normalise_name(text)`: lowercase, strip diacritics, map confusable Unicode (Cyrillic/Greek look-alikes), collapse separators and leetspeak digits; deterministic and unit-tested.
- `name_conflicts(p_name, p_type)`: exact and trigram-similar matches (use `pg_trgm`; check it is installed first), plus "official / real / management / agency / booking" decorations; returns reasons, never auto-bans.
- `booking_eligibility_for(p_org)`: runs the mandatory checks **live**: identity verified (VYBE-verified or approved identity claim), professional profile complete, cancellation policy configured, payout beneficiary verified (`payout_accounts` verified and past cool-off), no active restriction or open `risk_cases`, protected-payment integration enabled (a platform flag, false until Phase 3 is real).
- `assert_booking_allowed(p_org)`: raises unless eligible; **called by every booking RPC** (initiate, accept, amend, pay).

UI: artist profile CTA states exactly as proposed (Book This Artist / Complete Booking Setup / Verify Your Identity / Booking Unavailable / Booking Restricted), rendered from the RPC result at request time. Admin screen "Identity claims" next to Verification.

Name protection (the "Samsung Official" case): registration/rename and org creation call `name_conflicts`. A conflict **does not block silently**: it sets the account to "pending identity review", withholds the verified badge and all booking eligibility, and asks for evidence. Common personal names must not be reserved: protection applies to claimed identities, not to dictionary names.

Exit criteria: eligibility cannot be bypassed from the client (RLS tests), look-alike names are flagged (property tests over the normaliser), no self-approval.

### Phase 2: Booking agreement and contract engine (no money yet)
Tables: `bookings` (id, artist_org, client_profile, client_org null, event_id null, status, service_window tstzrange, venue, fee_cents, currency, created_at), `booking_terms` (immutable versions: rendered text, structured terms jsonb {deposit, milestones, deadlines, cancellation schedule, service spec incl. duration and milestones}, sha256), `booking_signatures` (booking, terms_version, signer, signed_at, method, ip, user_agent, signature_evidence jsonb), `booking_audit_events` (append-only, bigint identity, booking, actor, kind, detail jsonb, created_at; no UPDATE/DELETE grants, enforced and tested).

State machine (enforced in one RPC `booking_transition(booking, to, reason)`; illegal transitions raise): `requested → countered → accepted → deposit_due → deposit_secured → balance_due → fully_secured → in_service_window → delivered_unconfirmed → confirmed | disputed → settled | refunded | partially_settled`, plus `payment_default`, `cancelled_by_client`, `cancelled_by_artist`. Every transition writes `booking_audit_events` and a notification.

Contract rules: terms are hashed; an amendment creates a new version and **both parties must re-sign** before it applies; a signed version can never be edited. Signature level: start with an ECTA "electronic signature" (authenticated account + explicit act + recorded evidence). Whether an *advanced* electronic signature is needed for bookings above a value is a **legal question** (BLOCKED on counsel); if required, integrate an accredited provider rather than rolling our own.

Cancellation terms must respect the Consumer Protection Act s17 (reasonable deposit and cancellation charge for advance bookings): ship a conservative **default template** plus the schedule fields, and flag it for attorney review. Do not present templates as legal advice.

### Phase 3: Protected payments (BLOCKED until §0.1 is decided)
Do the parts that are safe now; gate the fund-holding behind the provider decision.

Safe now (extends existing code):
- New order kind `booking` in `_shared/payments.ts`, a `booking_orders`/allocation table (`booking_payment_allocations`: booking, milestone, amount_cents, due_at, status {pending, secured, refunded, released}, order_id) and `fulfil_booking_payment` / `close_booking_payment` RPCs that are **service-role only**, mirroring `fulfil_sponsor_order`. Amount, signature and server-to-server verification reuse the existing ITN path; settlement is idempotent on the provider reference.
- Ledger postings through the existing `post_journal`: cash received → **booking funds held (liability)**; on release → organiser/artist payable; commission → revenue; refunds reverse proportionally (copy `refund_split` semantics). Add reconciliation checks to `finance_reconcile()`.
- Payment default: `booking_deadlines` + a callable `sweep_bookings()` RPC (see §6.4).

Gated on the provider/legal decision:
- Where the money physically sits. Options to put to the attorney and provider, in this order of preference: (a) a regulated partner that offers **split/conditional settlement or escrow-style holding** and whose API VYBE instructs; (b) VYBE holds funds in a ring-fenced account under a counsel-approved structure; (c) no custody: VYBE records and enforces rules but the provider settles each leg on instruction. Until one is chosen, the app may run the whole flow in **"records only" mode** with the free-text clearly saying funds are not yet held by VYBE. The UI must not display "Funds secured" in that mode.
- A settlement adapter (prepare → provider call with idempotency key → signed webhook/status poll → settled/failed/reconciliation_required), exactly as `settlement-and-legal-review.md` already describes.

Settlement instruction is a **database object** `booking_settlements` (booking, allocation, decision {release_to_artist, refund_client, split, hold}, amounts, basis {both_confirmed, evidence_review, dispute_ruling, default_procedure}, decided_by, reviewer_notes, provider_ref, status). Only an Edge Function with the service role executes it, only after `assert_settlement_allowed` passes (no open fraud case, no chargeback, no unresolved dispute on that allocation).

### Phase 4: Service verification (Dual-Party protocol)
Reuse the ticketing pattern for check-in; do not invent a new QR scheme.

- `booking_checkins` (booking, role {artist, organiser}, challenge_id, issued_at, expires_at, confirmed_at, confirmed_by, method {qr, code}, device_hint, geo jsonb null): the artist's app asks for a short-lived **signed challenge** (same construction as `qr_sig`: nested SHA-256 with a DB-only secret, ~60 s window, bound to booking id and role); the organiser's authenticated account scans or enters it; the RPC records both confirmations atomically, once. Replay and cross-booking use are rejected (tests mirror `admit_ticket`).
- `booking_milestones` (booking, kind {arrival, start, end, planned_break, custom}, expected_at, recorded_at, recorded_by, source).
- `booking_evidence` (booking, kind, submitted_by, role, file_path, sha256, size, mime, captured_at null, note, verification {provider, both_parties, self_reported, disputed}, created_at). Files go to a **private Supabase bucket** with the author's folder rule plus booking-participant read via RLS (same pattern as `media_select_visible`); short-lived signed download URLs; hash computed server-side after upload.
- `booking_verifications` (booking, party {artist, client, witness}, declaration {delivered, partially_delivered, not_delivered, needs_evidence}, detail, declared_at). One row per party per round; a new declaration is a new row.
- Witness: an optional designated account or one-time link (token stored hashed, expiry, single use, audit event).
- Duration and milestone comparison is a **pure function** `delivery_assessment(booking)` returning `{agreed, recorded, gaps[]}`: it informs reviewers; it never decides.
- Location data is optional, consent-gated, stored coarsely, and subject to POPIA retention rules. State clearly in the UI that it shows device proximity only.

The "system assessment" shown to users is a **status, not a verdict**: `both_confirm` (eligible for settlement checks), `conflict` (money is held), `incomplete` (awaiting a party or evidence).

### Phase 5: Resolution Centre
- `booking_disputes` (booking, raised_by, allocation null, reason, claimed_outcome, status {open, awaiting_response, in_review, ruled, appealed, closed}, deadlines jsonb, opened_at), `dispute_statements`, `dispute_reviews` (reviewer, outcome, reasoning, amounts, conflict_check bool), and an append-only link to evidence items. Evidence is **frozen** (snapshot of ids + hashes) when a dispute opens.
- Human reviewer role (new `staff` role `dispute_reviewer`), with the existing **no self-review** pattern extended to "no financial or relationship interest" (reviewer cannot be a party, representative, or the account's referrer; checked in the RPC). High-value disputes require two reviewers (reuse the payout dual-control idea).
- Partial settlement and **disputed-amount isolation**: a dispute attaches to specific allocations, so undisputed milestones can proceed where the contract and the provider allow.
- Appeal: one escalation to a different reviewer/panel. Chargebacks stay in the existing `disputes` table; a booking dispute and a provider chargeback are linked but independent, and the ruling must account for both.
- **No AI judge.** AI may assist reviewers (summarising evidence, flagging inconsistencies) in a later phase, never decide or execute settlement.

### Phase 6: Fraud and collusion intelligence
Extend `risk_cases`/`risk_rules` with booking rules: both parties newly created or same device/payment instrument; same people repeatedly booking each other; fee far below market; instant "confirmed" with no check-in; chargeback after confirmation; identity-claim reuse. Output is a case for a human, not an automatic penalty. Add monitoring and alerts for payment discrepancies via `finance_reconcile()`.

---

## 4. Deadlines and silence (specified behaviour)

Per booking, stored in `booking_deadlines` (kind, due_at, status {pending, met, missed, waived}) and copied from the signed terms (defaults below are proposals, not legal deadlines):

| Action | Default |
| --- | --- |
| Balance paid | By the agreed date (default 7 days before) |
| Artist submits completion | Within 2 h after the service window |
| Client confirms or disputes | Within 24 h |
| Counter-response | 48 h |
| Supporting evidence | 72 h |
| Review | By complexity; high-value needs a human |

If a party is silent: send reminders, record `missed`, evaluate independent evidence, follow the **pre-agreed default procedure in the signed terms**. A deadline passing **never** auto-releases or auto-refunds contested money. Uncontested money (both confirmed, no flags) may become eligible for release after the review window, executed by the settlement function, not by a timer alone.

## 5. Settlement matrix (PROPOSED, to be confirmed by counsel)

| Situation | Outcome path |
| --- | --- |
| Both confirm, no open case or chargeback | Release per milestone terms after the agreed hold |
| Client pays nothing by balance deadline | `payment_default`; artist released from the booking; deposit treated per signed cancellation schedule |
| Artist cancels | Per cancellation terms: refund / reschedule / replacement / review |
| One confirms, one disputes | Hold the disputed allocation; open dispute; evidence frozen |
| Partial delivery | Compare terms vs recorded milestones; reviewer may split |
| Silence | Reminders → record → default procedure; never a verdict |
| Collusion suspected | Risk case; hold; human review |

## 6. Technical architecture decisions

1. **Where logic lives.** State transitions, eligibility, challenge signing and settlement instructions are SQL RPCs (`security definer`, `set search_path = ''`, execute granted narrowly). Provider calls live in Edge Functions using the service role. The client never computes money.
2. **RLS.** Participants (artist org members with role, the client, designated witness) read their own booking and evidence; reviewers read via a role-checked RPC; nobody can update or delete evidence, audit events, signatures or contract versions (no grants, plus tests).
3. **Idempotency.** Every payment and settlement RPC takes a provider reference or idempotency key with a unique index; webhooks are recorded in `provider_events` first.
4. **Time-based work without cron.** Production lacked `pg_cron`. Implement `sweep_bookings()` (reminders, default flags, deadline `missed` marking), call it from (a) an authenticated scheduled GitHub Action or Cloudflare Cron Trigger hitting a service-role Edge Function, and (b) lazily whenever a booking is opened or acted on. Never rely on a single scheduler.
5. **Storage.** Dedicated private bucket `booking-evidence`, size and MIME limits, hash after upload, signed URLs of minutes, retention policy table.
6. **Rollout safety.** Feature flag in `platform_config` (`protected_booking_enabled`, default false); "records only" mode per §3 Phase 3 until custody is real; additive migrations only; each ships with a rollback note.
7. **Observability.** Audit events for every transition, reconciliation exceptions surfaced in the admin Finance screen, alert on any allocation without a matching journal posting.

## 7. Compliance and legal workstream (runs in parallel, owner: you)

- **NPS Act / SARB:** fund-holding and conditional settlement model, trust account, insolvency protection, third-party payment provider status. Obtain a written opinion **before Phase 3 goes beyond records-only**.
- **ECTA 25 of 2002:** which signature level the booking contracts require; accredited advanced signature for higher values if needed.
- **Consumer Protection Act s17:** reasonable deposit and cancellation charge; review the default template.
- **POPIA:** lawful basis, minimisation and retention for identity documents, location, photos/recordings, witness data; an information-officer sign-off; breach procedure.
- **Terms and policies:** booking terms, dispute procedure, reviewer conduct code, appeal route.
- **Tax:** VAT treatment of commission and any held-fund interest (accountant).

## 8. Threat model (design checklist)

| Attack | Mitigation | Residual risk |
| --- | --- | --- |
| Client pays, falsely denies delivery | Dual check-in, milestones, organiser/witness confirmation, frozen evidence, human review | Collusion between client and organiser |
| Artist collects, falsely claims delivery | Same, plus client declaration and no unilateral release | Fabricated evidence if client is silent and uncorroborated: stays under review |
| Tamper with terms or evidence | Immutable versions, hashes, append-only tables, audit events | Hash proves file unchanged, not truthful |
| Replay of check-in QR | Short-lived signed challenge bound to booking and role, single use | Screen sharing between colluders |
| Impersonation of a known artist | Protected identity registry, claims with evidence, withheld eligibility | Determined forgery of documents: human review |
| Account takeover | Existing auth plus step-up on payout/bank changes (reuse the 72 h cool-off) | Device compromise |
| Duplicate webhook / race | Idempotency keys, row locks, atomic transitions | None known; tested with concurrency script like the tickets one |
| Reviewer conflict of interest | Party and relationship exclusion, dual review for high value | Undisclosed relationships |

## 9. Testing standard

- DB/RLS tests (PGlite suite): every table's grants, append-only enforcement, eligibility bypass attempts, illegal transitions, settlement blocked by open dispute, no self-review, hash and signature immutability.
- Property tests for `normalise_name` and the challenge window maths.
- Concurrency script (real PostgreSQL, like the tickets 12-race script): double payment webhook, double settlement, double check-in.
- Mocked-backend browser checks with axe for each new screen; provider sandbox end-to-end before any live money.
- A written report per phase using the VERIFIED / PARTIALLY VERIFIED / BLOCKED labels, as the tickets report does.

## 10. First actions for Claude Code (start here)

1. Re-read this file and the migrations it cites; confirm table names against the live schema before writing SQL.
2. Phase 1 only: migration 43 (identity + eligibility), `update-43` package, tests, admin Identity-claims screen, artist CTA states, name-conflict checks on org/profile creation. No money.
3. Open the legal and provider questions in §7 and `docs/settlement-and-legal-review.md` §2 in parallel; do not start Phase 3's fund-holding work until you have written answers.
4. Report honestly at the end of each phase, including what could not be verified.

## 11. Decisions I need from you

1. **Custody model** (§3 Phase 3): partner with escrow/split settlement, ring-fenced VYBE account, or records-only for now?
2. **Which provider(s)** to approach first for the capabilities checklist.
3. **Booking commission** (extend the 5 % organiser terms, or separate fee policy for bookings?) and who pays the provider fee.
4. **Default cancellation and deposit template**, subject to attorney review.
5. **Evidence storage**: Supabase private bucket (recommended, exists today) versus introducing Cloudflare R2.
6. **Who staffs the Resolution Centre** at launch (it needs real people with response-time commitments).

## 12. Implementation status (written after the build; updated as phases land)

Decisions taken from your instruction: the **client pays an extra 10 %** booking fee on top of the artist's agreed fee (the artist receives the full agreed fee; the rate is `platform_config.booking_buyer_fee_bps`, snapshotted into each booking's signed terms), **Supabase** is the backend and evidence store, **PayFast** is the only payment provider. The master switch `protected_booking_enabled` is **OFF**. Nothing is live to members until you turn it on in Admin → Bookings → Settings.

| Phase | What was built | Where | Verified how |
|---|---|---|---|
| 1 Identity and eligibility | Protected-name registry, look-alike detection, claims (admin review, no self-review), delegated representatives, eligibility checks with plain reasons, the Book button states | migration 43 / update 43; Org dashboard → Bookings; Admin → Bookings → Name claims | PGlite DB tests (11) |
| 2 Booking and signed terms | Request, counter, version history, hashed immutable terms, signatures, audit trail, decline/withdraw | migration 44 / update 44; `/app/book/:slug`, `/app/bookings/:id` | PGlite DB tests (16), browser checks (axe) |
| 3 Payments | Deposit and balance allocations (fee split in proportion), PayFast orders via the existing `pay-start` and `payfast-itn`, exact-amount confirmation, ledger accounts, late-payment refund, cancellation refunds under the signed policy, refund recording | migration 44; `pay` handler; Admin → Bookings → Refunds | DB tests, unit tests of the handler, mocked browser flow. **Not verified against real PayFast** |
| 4 Service verification | 60-second signed check-in code confirmed by the other account, milestones, declarations from both sides, optional witness, hashed evidence in a private bucket, automatic dispute on disagreement or a risk flag | migration 45 / update 45; "The day" panel | DB tests (10), browser checks |
| 5 Resolution Centre | Case queue, conflict-of-interest exclusion, rulings that divide exactly what is held, reasoning shown to both sides, second reviewer from a configurable value, one appeal to unseen reviewers, execution only after the appeal window | migration 46 / update 46; Admin → Resolution Centre | DB tests (9), browser checks |
| 6 Deadlines and fraud | Scheduled sweep (every 30 min), lazy refresh when a booking is opened, reminders, lapse of unanswered requests and unpaid deposits, balance default under the cancellation schedule, artist no-show and silence open disputes (never release), release after hold, ruling execution; four fraud rules into the existing risk cases | migration 46; `.github/workflows/booking-deadlines` (`booking-sweep.yml`) | DB tests incl. idempotent re-runs |

**Honest limits.** (1) VYBE collects into its own PayFast merchant account and holds the funds. That is **not** a bank escrow and the screens never say it is. Whether this needs a registered payment-services arrangement is still your legal decision (section 7). (2) A signature is a simple electronic acceptance (signed-in account, terms hash, time), not an advanced or qualified signature. (3) The check-in and declarations prove that two authenticated accounts agreed, not that a performance happened. (4) Witnesses can be named and their declarations are used by the server, but there is **no witness screen yet**. (5) Refunds are recorded by an administrator after paying them in PayFast; VYBE does not call PayFast's refund API. (6) Payout to the artist uses the existing payout flow (verified bank account, 72 h cool-off), not a new rail. (7) No staff are assigned to the Resolution Centre yet: give people the `dispute_reviewer` role and write the response-time promise before turning bookings on; with fewer than three independent reviewers some disputes cannot be reviewed independently (they wait and an exception case is raised after five days). (8) The sweep only runs once this workflow is on the default branch.

**To go live (your steps, in order).** Apply updates 43 to 46 (Actions → Apply database update, `43 44 45 46`); deploy Edge Functions (the `pay` handler changed); deploy to Cloudflare; run "Booking deadlines" once by hand; add dispute reviewers; settle section 7; test one real small payment end to end in PayFast sandbox then live; then turn the switch on.

### 12.x Coexistence with VYBE CONNECT bookings (added when merging main)

Main already ships a separate creator-booking system ("VYBE CONNECT": `bookings`, `booking_orders`, `/app/bookings`, no buyer fee). Protected Booking does not replace it. To keep both, Protected Booking objects carry an `artist_` prefix:

- tables `artist_bookings`, `artist_booking_orders`; functions `create_/fulfill_/close_artist_booking_order`, `admin_mark_artist_booking_refunded`;
- notification types `artist_booking_update`, `artist_booking_payment`, `artist_booking_dispute`; notification entity `artist_booking`;
- routes `/app/artist-bookings`, `/app/artist-bookings/:id`, `/app/book-artist/:slug`; PayFast order kind `artist_booking`;
- migrations 99-102 (updates 107-110). Constraint widenings (notification types, ledger accounts and kinds, staff roles) read the live constraint and add to it, so they cannot undo other migrations' values.
