# VYBE Creative Economy: Legal, IP, Financial and Platform Liability Framework — Phase 0 Audit

**Date:** 2026-12-21 · **Phase:** 0 (discovery and audit) · **Production changes made:** none.

This audit was prepared by an engineering assistant. It is **not legal advice** and **not a legal opinion**. It does not certify compliance. Statutes are named so that South African counsel can check them; whether each one applies, and how, is marked **REQUIRES LEGAL REVIEW**.

**Labels:** VERIFIED (read in this repository's code, migrations or workflows) · PARTIALLY VERIFIED · INFERRED · PROPOSED · BLOCKED · REQUIRES LEGAL REVIEW.

---

## 0. What this audit could and could not see

| Source | Result | Status |
|---|---|---|
| Repository `officialdawg25-ai/Vybe`: code, 109 migrations, Edge Functions, workflows, the drafts in `docs/legal/` | Read | VERIFIED |
| **Live database** (how many real orders, bookings, payouts, acceptances and minors exist) | A read-only `legal` mode was added to `db-update.yml` (counts and states only). On 2026-12-21 the Supabase Management API answered **"Invalid access token"** for every query. The same token worked on 2026-12-16. The GitHub secret `SUPABASE_ACCESS_TOKEN` has expired or been revoked. | **BLOCKED**: the owner must renew the token, then the mode can be re-run |
| Current South African legislation, regulations and commencement status | The official sites (gov.za, the Information Regulator, SARB) are not reachable from this session. The statutes below are cited from general knowledge, **not** checked against current gazettes. | **REQUIRES LEGAL REVIEW** of every citation and commencement date |
| Payment-provider contracts (PayFast, Ozow), the merchant account holder, and the insurance position | Not in the repository | BLOCKED (owner) |
| Who legally operates VYBE | See §2.1 | **BLOCKED: critical** |

### 0.1 Corrections to the brief's "known context"

| Brief says | Repository shows | Status |
|---|---|---|
| Supabase project `cywttshtpktsynfopznj` | Every workflow and `src/lib/supabase.ts` use **`ukgtcungmisthtmknxni`**. The brief's reference appears nowhere. Earlier audits raised the same question (`docs/opportunities-phase0-audit.md`). | VERIFIED. **The owner must confirm.** Nothing is pointed at another project. |
| Cloudflare Pages `vybeaccess.pages.dev` | A Cloudflare **Worker** `vybe` (static assets plus the `/m/*` media edge), with R2 bucket `vybe-private-media` (`wrangler.jsonc`). Pages is not used. | VERIFIED |
| Cloudflare Stream migration | Videos moved to R2 (migration 105). `stream-video` still exists for older items. | VERIFIED |
| PayFast and Ozow | Both are integrated. Signed notifications (`payfast-itn`, `ozow-notify`) are checked for amount, signature and (PayFast) a server-to-server confirmation, and are idempotent. | VERIFIED |

---

## 1. What already exists and should be reused (not duplicated)

| Directive area | What exists | Status |
|---|---|---|
| Authentication | Supabase Auth only, plus `profiles` and `profile_private` (birth date, private) | VERIFIED. Do not add a second system. |
| Roles | `staff.role` ∈ moderator, admin, dispute_reviewer. Organisation roles owner/admin/editor. | VERIFIED. Coarse: one "admin" role reaches finance, safety and data. |
| Legal documents and acceptance | `legal_documents` (doc, version, title, requires_consent, published_at); `user_consents` (user, doc, version, accepted_at, source); a gate (`legal_pending` / `accept_legal`) that asks members to agree before using the app | VERIFIED. **No approval status, reviewer, effective date or audience** on documents. Acceptance has no IP or technical evidence. Acceptances are **deleted when an account is deleted** (on delete cascade). |
| Legal drafts | `docs/legal/`: terms, privacy, cookies, copyright/takedown, music, payments/refunds, child safety. All are marked "DRAFT for legal review: version 2026-12-10". | VERIFIED. They are **published to members**, with placeholders still in them (§2.1). |
| Payments | `orders`, `order_items`, `payment_notifications`, `provider_events`, `refunds`, `disputes` (chargebacks), `invoices` | VERIFIED |
| Ledger | `journal_entries` / `journal_lines`: double-entry, balanced at commit, **append-only** (updates raise an error), idempotent posting, `reconciliation_exceptions` | VERIFIED. Matches the directive's "immutable ledger". |
| Payouts | `payouts`, `payout_accounts` (72-hour cool-off after a bank change). The person who requests a payout cannot approve it. Two different admins are needed above R5,000. Hold periods apply. | VERIFIED. "Paid" is a person typing a bank reference, not a provider confirmation. |
| Protected Booking | `artist_bookings`, versioned and hashed `booking_terms`, `booking_signatures`, check-in, milestones, `booking_evidence` (private bucket, hashed), `disputes`/`dispute_reviews`, append-only `booking_audit_events`. Money is labelled "Payment held by VYBE", **never "escrow"** (`src/lib/booking.ts`). | VERIFIED in code. The platform switch `protected_booking_enabled` **defaults OFF** (migration 100). Its live value is BLOCKED (token). |
| Music | `music_releases`, `music_release_tracks` (ISRC, UPC), `music_track_splits` (primary artist, featured, producer, songwriter, composer, label, with shares accepted or declined by each party), the VYBE library (`music_tracks`) and music terms | VERIFIED. **No ownership or rights declaration** before a track is published. Composition and sound recording are not separated. |
| Creators | `creator_profiles`, `creator_disciplines`, `portfolio_items`, `artist_representatives`, `opportunities`, creator booking services and fees | VERIFIED |
| Verification | `verification_requests` (account, professional, organisation, organiser, achievement, personal ID), credentials, evidence, events. Paid "VYBE Verified" tick, with the stated limit "does **not** confirm who you are". | VERIFIED |
| Moderation and appeals | Reports, a moderation queue, cases, decisions, signals, appeals reviewed by a different person, account restrictions, automatic media screening, the child-safety pipeline | VERIFIED |
| Retention | `retention_policies` (purpose, basis, period, action, `approved`, `approval_reference`, `enforceable`, version history), retention runs | VERIFIED. Approval is a recorded field. Live values BLOCKED. |
| Legal holds | `legal_holds` (event, ticket, order or user scope, reason, placed and released by) | VERIFIED. **Account deletion does not check it** (§2.6). |
| Audit | `audit_log` (actor, action, entity, detail). Staff can read it; members cannot change it. | PARTIALLY VERIFIED. Not tamper-evident: no hash chain, and the database owner can edit it. Any staff member, including a moderator, can read all of it. |
| Data subject rights | Settings → Export my data (made in the browser: profile, own posts, saves, hosted plans). Delete account (`delete_my_account` deletes the auth user). | PARTIALLY VERIFIED: the export is incomplete (§2.6) |
| Under-18 members | `is_minor()` from the self-declared birth date. Only friends can message or follow them, they get no sensitive content and they aren't recommended to others (migration 79). | VERIFIED. **Not applied to commerce** (§2.5). |

**Conclusion:** most of the infrastructure the directive asks for already exists: the ledger, payout controls, versioned terms, the evidence trail, appeals, retention and legal holds. Phase 2 should **extend** these tables. It must not build parallel ones.

---

## 2. Critical and high findings (evidence first)

### 2.1 CRITICAL: no identified contracting party (launch blocker for all commerce)
`docs/legal/terms.md` §1.2 and `docs/legal/privacy.md` §1.1 still say **"[legal name of the operating entity, registration number, registered address]"**. The Information Officer is "[name, to be designated and registered with the Information Regulator]". The takedown contact is "[copyright contact email]". These drafts are **live**: members are asked to "Agree and continue" to them.
- **Effect:** members accept a contract whose other party isn't named. POPIA requires a responsible party and an Information Officer. ECTA s75 needs a designated agent. CPA disclosures need a supplier identity. **REQUIRES LEGAL REVIEW.**
- **Needed from the owner:** whether VYBE is operated by a registered company or by a natural person. Not invented here.

### 2.2 CRITICAL: VYBE holds third-party money (tickets now; bookings if switched on)
`docs/settlement-and-legal-review.md` §1 (VERIFIED in code): ticket money settles into **VYBE's merchant account**. VYBE owes the organiser (`organizer_payable`) and pays out later, by a manual bank transfer. Protected Booking would hold client money until the service is confirmed (migration 100 says plainly: "custody by VYBE, not an independent escrow").
- This is the "pooled customer funds / informal trust account" pattern that the directive (§4.7, §10) says must not be introduced without legal and regulatory clearance. Questions for counsel: the National Payment System Act 78 of 1998 and the SARB directive on payments to third persons; a trust or separate account; insolvency; FICA. **REQUIRES LEGAL REVIEW.**
- The wording is already careful: "Payment held by VYBE", never "escrow". The legal structure, however, is unresolved.
- **Live exposure is unknown:** whether any real ticket money is held, or whether bookings are on, is BLOCKED (token).
- **Proposed direction (Phase 1/2):** move to provider split settlement or provider payouts to verified beneficiaries. Keep `protected_booking_enabled` OFF until counsel and the provider approve.

### 2.3 HIGH: the published takedown route doesn't exist
`docs/legal/copyright.md` §2 tells people to use **Report → "It's my work (copyright)"**. `src/components/Report.tsx` offers spam, harassment, hate, violence, sexual, child safety, self-harm, impersonation and other. **There is no copyright option**, and no structured notice capture for the s77 particulars (identity, signature, the right claimed, location, the remedy wanted, good-faith and truth statements). The email is a placeholder.
- Effect: a published policy describes a process members cannot use, and an ECTA s77 notice cannot be properly received. The Chapter XI liability limits may also depend on membership of a recognised industry representative body (ECTA s71–72) and a designated agent (s75). Membership is not evidenced anywhere. **REQUIRES LEGAL REVIEW.**

### 2.4 HIGH: music and creative uploads have no ownership declaration
Releases and tracks can be uploaded and published with no record of who created the work, who owns the composition or sound recording, samples, third-party material or AI use (`src/pages/Release.tsx`, migrations for `music_*`). Splits record *shares*, not *rights*, and a split is not a licence. No licence records exist between creators and customers. Nothing in the code issues licences. Good: nothing claims to either.

### 2.5 HIGH: minors are not excluded from commerce
`is_minor()` is used only for safety (messaging, following, sensitive content, recommendations). Bookings, payout accounts, creator services, opportunities and selling don't check it. The terms allow members from 13 with guardian consent, but there is no guardian process and no verified age. A minor's capacity to contract, the processing of children's information (POPIA s34–35) and payouts to minors all **REQUIRE LEGAL REVIEW**. Until then, restricting commerce for minors is the conservative default (PROPOSED).

### 2.6 HIGH: account deletion vs evidence and retention
- `delete_my_account()` deletes the auth user directly. It does not check `legal_holds`, open disputes, pending payouts or open bookings.
- Financial rows use `on delete restrict`, so deleting a member who has orders **fails with a database error**, and the request is not honoured or explained.
- `user_consents` and `reports` use `on delete cascade`, so the **evidence of what someone accepted, and the reports they made, disappear** with the account.
- The export leaves out messages, comments, orders, tickets, bookings, consents and verification records.
- PROPOSED: a server-side data-subject-request workflow with an anonymise-or-keep decision per category, using `retention_policies`, legal hold checks and a complete export.

### 2.7 MEDIUM: other gaps
| # | Finding | Status |
|---|---|---|
| a | Legal documents have no approval status, reviewer, effective date, audience or superseded link. "DRAFT" lives only in the markdown text. | VERIFIED gap |
| b | Acceptance evidence is the user, version, time and source. No IP or user-agent. That is proportionate, but counsel should confirm it is enough for high-value agreements. Booking terms are hashed and signed (stronger). | REQUIRES LEGAL REVIEW |
| c | One `admin` role reaches finance, moderation, verification and personal data, so separation of duties is limited (except payouts and dispute reviewers). | VERIFIED |
| d | Any staff member can read the whole `audit_log`, which holds financial and personal details | VERIFIED |
| e | No PAIA manual in `docs/legal/` | VERIFIED gap; REQUIRES LEGAL REVIEW whether one is needed |
| f | No processing register, operator agreements (POPIA s21), breach procedure (s22) or cross-border transfer basis (s72). Supabase, Cloudflare, Firebase and the payment providers process data, possibly outside South Africa. | VERIFIED gap |
| g | Paid "VYBE Verified" tick: the page says it does not confirm identity, but viewers see a tick on profiles. "Removed … without refund" may be an unfair term under the CPA. | REQUIRES LEGAL REVIEW |
| h | Payout "paid" is typed by an admin. There is no provider confirmation (§2.2). Ozow refunds and chargebacks are manual. | VERIFIED |
| i | The GitHub secret `SUPABASE_ACCESS_TOKEN` is invalid. This likely also blocks `deploy-functions.yml` and database updates. | VERIFIED 2026-12-21 |

---

## 3. Who is who today (activity-by-activity, as built)

| Activity | Seller / grantor | Buyer | Who collects money | Who refunds | What VYBE promises today | Legal positioning risk |
|---|---|---|---|---|---|---|
| Event tickets | Organiser (named on the ticket, `payments.md` §2.1) | Member | **VYBE's merchant account** | Organiser obligation; processed by VYBE | Ticket issued only after a verified payment | CPA supplier identity; custody of organiser funds (§2.2) |
| VYBE Verified, boosts, Studio plans | **VYBE** (its own service) | Member | VYBE | VYBE | Time-limited tick, reach | CPA as supplier; refund terms (§2.7g) |
| Creator booking (Protected Booking) | Artist (independent) | Client | VYBE, held | VYBE via `settle_booking` | "Payment held by VYBE", an evidence record (not proof) | Custody; possible agency; disputes; switch OFF |
| Music upload and library | Uploader (rights unverified); library under VYBE's licences | Listeners (stream only) | n/a | n/a | Personal streaming inside VYBE | Copyright and performers' rights; no declaration (§2.4) |
| Portfolio and creative posts | Creator | n/a | n/a | n/a | Hosting | ECTA hosting and takedown (§2.3) |
| Opportunities and applications | Organisation | Creator (applicant) | n/a | n/a | Listing | Misleading opportunities; employment classification |
| **Beat licences, commissions, art sales, licensing** | — | — | — | — | **Not built** | Phase 2+, after Phase 1 gates |

---

## 4. Risk register (Phase 0 view; probability and impact are first estimates)

| ID | Risk | Category | Inherent | Existing controls | Proposed control | Residual (if done) | Owner | Legal review | Status |
|---|---|---|---|---|---|---|---|---|---|
| R1 | No named contracting entity or Information Officer | Governance | **CRITICAL** | Drafts flagged DRAFT | Owner confirms the entity; fill the placeholders; register the IO | Low | Owner | Yes | BLOCKED |
| R2 | Holding organiser and booking funds without a cleared structure | Payments / NPS Act | **CRITICAL** | Ledger, holds, dual control, "never escrow" wording, bookings OFF | Provider split settlement or payouts; counsel opinion; keep bookings OFF | Medium | Owner + counsel | Yes | BLOCKED |
| R3 | Takedown process described but not operable; no designated agent | ECTA / copyright | HIGH | Moderation pipeline, appeals | Copyright report type with s77 fields, case numbers, agent details page, repeat-infringer rule, evidence hold | Medium | Eng + owner | Yes | PROPOSED |
| R4 | Unlicensed music or art uploaded and monetised | Copyright | HIGH | Moderation, splits | Ownership declaration (versioned), rights metadata, block commerce without one | Medium | Eng | Yes | PROPOSED |
| R5 | Minors transacting or receiving payouts | Capacity / POPIA s34–35 | HIGH | Safety protections for minors | Block commerce and payouts for `is_minor()` and unknown age; guardian process only after review | Low | Eng | Yes | PROPOSED |
| R6 | Deletion destroys acceptance and report evidence; fails for buyers; ignores holds | POPIA / evidence | HIGH | FK restrict on money tables | DSR workflow with retention categories and hold checks; keep evidence de-identified | Low | Eng | Yes | PROPOSED |
| R7 | Admin over-privilege; audit log readable by all staff and not tamper-evident | Security / POPIA s19 | MEDIUM | RLS, dual control for payouts | Granular roles (finance, safety, privacy, legal); hash-chained audit; access logging | Low | Eng | No | PROPOSED |
| R8 | No operator agreements or cross-border basis | POPIA s21, s72 | MEDIUM | — | Processor register; review providers' DPAs | Medium | Owner + counsel | Yes | PROPOSED |
| R9 | Paid tick read as identity verification | CPA / misleading | MEDIUM | Disclosure on the purchase page | Label on profile ("Subscriber tick") or tie the tick to verification; review the refund term | Low | Owner | Yes | PROPOSED |
| R10 | Payout confirmed by a person, not the provider | Fraud / finance | MEDIUM | Dual control, cool-off | Provider payout API with signed webhooks | Low | Eng (after R2) | No | BLOCKED on R2 |
| R11 | Policies in force with no approval record | Governance | MEDIUM | DRAFT banners | Approval status, reviewer and effective date on `legal_documents` | Low | Eng + counsel | Yes | PROPOSED |
| R12 | Operations token expired; deploys and audits blocked | Operations | MEDIUM | — | Renew `SUPABASE_ACCESS_TOKEN`; add an expiry reminder | Low | Owner | No | BLOCKED |
| R13 | No PAIA manual | PAIA | MEDIUM | — | Draft a manual for counsel | Low | Owner + counsel | Yes | PROPOSED |
| R14 | No insurance verified | Corporate | MEDIUM | — | Quotes: cyber, professional indemnity, technology errors and omissions, public liability | — | Owner | No | BLOCKED |
| R15 | Copyright Act amendments, performers' rights and AI works uncertain | Copyright | MEDIUM | — | Counsel confirms the current law and commencement | — | Counsel | Yes | REQUIRES LEGAL REVIEW |

---

## 5. Proposed architecture (for approval; nothing built)

Every item extends what exists. No second authentication, wallet, payment system or order store.

1. **Legal documents 2.0:** add `status` (draft / approved / superseded), `effective_at`, `audience`, `jurisdiction`, `reviewed_by_name`, `approval_reference` and `supersedes` to `legal_documents`. Members only ever see approved versions as binding, and drafts carry their banner. `user_consents` stops cascading on deletion (de-identify instead). Add an optional `evidence` json (user agent, and the IP hash only if counsel says it is proportionate).
2. **Rights & Trust:**
   - `ownership_declarations`: versioned and append-only; tied to a release, track, portfolio item or listing; records the answers in §7.1 with a timestamp. Shown as "declared by the creator", never as proof.
   - `rights_records`: composition and sound recording kept separate; contributors reuse `music_track_splits`.
   - `creator_licences`: grantor = the creator or rights holder (never VYBE); licensee; work; scope (personal or commercial, exclusive or not, duration, territory, media, sync, reproduction); the document hash; both acceptances. Assignments are a separate type that needs explicit, separate acceptance and legal review.
3. **ECTA takedown:** `takedown_notices` with the s77 fields, case number, received timestamp, evidence (private bucket), decision log and counter-notice. It links to the existing `moderation_cases`, `moderation_decisions` and `legal_holds`. A public "Report an infringement" page shows the designated agent's details once known. Repeat-infringer counts drive the existing account restrictions. Nothing is auto-accepted or auto-restored.
4. **Minors in commerce:** one server function `can_transact(uid)` (age known, 18 or older, not restricted) checked by every money path: orders for paid items, bookings, payout accounts, listings.
5. **Data subject requests:** a `privacy_requests` table (access, correction, deletion, objection) with deadlines, a complete server-side export, deletion that respects `legal_holds`, open disputes and the retention categories, and de-identification of financial and evidence rows instead of failing.
6. **Admin governance:** roles `finance`, `safety`, `privacy`, `legal`, `dispute_reviewer` and `support`, alongside `admin`. Reading personal or financial details writes an access record. Hash-chained `audit_log` (each row stores the hash of the previous one).
7. **Payments:** no new wallet. A decision document comparing (A) the creator as merchant through the provider, (B) provider marketplace payouts, (C) provider split settlement, (D) the current custody model. Recommended starting point: whichever of B or C a provider confirms in writing; D only with counsel's sign-off. Bookings stay OFF.

---

## 6. Decisions and inputs needed from the owner before Phase 1

1. **The operating legal entity:** name, registration number, registered address, VAT status. Or confirm that none exists yet.
2. **The Information Officer**, and whether VYBE is registered with the Information Regulator.
3. **The designated copyright/takedown agent:** name and contact details for publication.
4. **The Supabase project:** confirm `ukgtcungmisthtmknxni` is the canonical project (the brief names `cywttshtpktsynfopznj`).
5. **Renew `SUPABASE_ACCESS_TOKEN`** in GitHub (Settings → Secrets → Actions), so the live counts in §0 can be read and deploys work.
6. **Whether real ticket money has been collected and is held now**, and with which PayFast or Ozow account holder.
7. **Counsel:** who will review (technology and commercial, IP, POPIA, payments, consumer protection).
8. **Whether to restrict commerce for under-18 and unknown-age members now.** This is a conservative change, and it would affect any minors who currently sell or book.

---

## 7. Phase 1 plan (after §6 answers)

1. A legal applicability matrix, a marketplace positioning memo and a legal review checklist, built on the drafts in `docs/legal/` (which already exist and must not be rewritten from scratch). Every document stays **DRAFT — NOT LEGALLY APPROVED** until counsel approves it.
2. A payment architecture decision document and provider questionnaire (extends `docs/settlement-and-legal-review.md`).
3. Creator agreement templates (beats non-exclusive and exclusive, commissions, bookings, collaborations, licences, assignments), modular and consistent with §5.
4. A processing register, retention schedule, breach procedure and PAIA manual draft.
5. Then Phase 2 schemas and RLS designs for §5, reviewed for duplication before any migration.

**No commercial functionality is activated in Phases 0–1.** The `protected_booking_enabled` switch stays OFF.
