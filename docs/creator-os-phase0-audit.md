# VYBE Creator OS: Phase 0 audit and plan

Audited on 2026-12-04 against `main` at 66bcfbd.

Each finding carries one label:

| Label | Meaning |
|---|---|
| **VERIFIED** | Read in code or the live system |
| **PARTIAL** | Some of it exists |
| **INFERRED** | Deduced, not checked |
| **PROPOSED** | Not built yet |
| **BLOCKED** | Cannot be checked from this session |

## 1. Environment and identity of production

| Item | Finding | Label |
|---|---|---|
| Supabase project | `ukgtcungmisthtmknxni` is hard-coded as the default URL in `src/lib/supabase.ts`. It is also the target of all four deploy and DB workflows. The `cywttshtpktsynfopznj` ref from the brief appears nowhere in the repo. Workflow DB update run #18 succeeded against this ref with migrations 43 and 44, so this is the production database. | VERIFIED (repo + workflow) |
| Second project `cywttshtpktsynfopznj` | Cannot be inspected: the Supabase MCP connector needs re-authentication in this session. No code points at it, so it must not be treated as production unless you say otherwise. | BLOCKED |
| Frontend hosting | Cloudflare Worker `vybe` serves static assets (`wrangler.jsonc`). Workers Builds deploys it on every push to `main`. It is live at `vybe.officialdawg25.workers.dev`. | VERIFIED (earlier sessions) |
| `vybeaccess.pages.dev` | Not the production deployment. | VERIFIED |
| Schema state | 44 migrations, all applied in production. | VERIFIED |

## 2. What exists today

### Identity and auth

| Finding | Label |
|---|---|
| One identity: `auth.users` → `profiles`. Profiles hold username, display_name, bio, avatar, location, interests and dm_policy. | VERIFIED |
| `profile_details` holds about, city, work/education, links, contact and per-field visibility. | VERIFIED |
| Username sign-in is handled by an edge function. Staff roles live in `staff`. | VERIFIED |
| There is no creator-discipline concept. A creator is only `organizations.kind = 'creator'`, an org that someone owns. | VERIFIED |

### Social

The following exist and must be preserved:

- `posts`, comments and reactions
- `follows` and friendships, with `blocks` and `close_friends`
- communities and events
- conversations and messages (E2EE keys) and calls
- notifications and reports
- Discover tiles
- memories

Label: **VERIFIED**

### Organisations

| Finding | Label |
|---|---|
| `organizations` has kinds organizer, venue, business, creator and brand. Staff set `verified_at`. | VERIFIED |
| `organization_members` has the roles owner, admin and editor. | VERIFIED |
| Badge orders and `verification_plans` exist (VYBE Verified). | VERIFIED |

### Media

| Finding | Label |
|---|---|
| Storage buckets: `media`, `brand` and `attachments` (voice notes). | VERIFIED |
| `media_assets` tracks images and video through uploaded → processing → ready/failed. | VERIFIED |
| `media-process` validates uploads. The browser makes the thumbnails. | VERIFIED |
| There is no server transcoding. | VERIFIED |
| No Cloudflare R2 or Stream. | VERIFIED |

### Music

| Finding | Label |
|---|---|
| `music_tracks` is an admin-curated preview library (title, artist, artwork, preview, genre), and `saved_tracks` lets users save them. | VERIFIED |
| There is no creator ownership, no rights or splits, no ISRC, and no release concept. | VERIFIED |

### Live

| Finding | Label |
|---|---|
| `live_streams` and `live_guests` exist. | VERIFIED |
| `livekit-token` mints HS256 JWTs server-side with these grants: host can publish (6 h); guest can publish camera and mic only (2 h); viewer can subscribe only (2 h). | VERIFIED |
| `livekit-control` uses room-admin tokens with a 60 s TTL. `livekit-webhook` exists. | VERIFIED |
| Secrets stay in edge-function env. | VERIFIED |
| Real LiveKit connectivity has not been retested in this phase. | BLOCKED |

### Payments and ledger

| Finding | Label |
|---|---|
| PayFast (ITN with signature and timing-safe compare) and Ozow (notify) are server-side. `pay-start` creates provider sessions. | VERIFIED |
| Orders support the kinds ticket, badge and sponsor. | VERIFIED |
| Double-entry `journal_entries` / `journal_lines` exist, with accounts including `organizer_payable` (by `payee_user`). | VERIFIED |
| `fee_policies` stores commission and buyer-fee bps per platform, org or event, and is versioned. | VERIFIED |
| Supporting tables exist: `refunds`, `disputes`, `payout_accounts`, `payouts`, `reconciliation_exceptions` and `payment_notifications`. | VERIFIED |
| Legacy `ledger_entries` still exists alongside the journal. | VERIFIED |
| Frontend files mention fees (FinancePanel, SalesReview and others). They need a line-by-line review to confirm they only display server-computed values. | PARTIAL |

### Other platform pieces

| Finding | Label |
|---|---|
| Email: `email_outbox` plus `email-send`. | VERIFIED |
| Risk: `risk_*`. | VERIFIED |
| Ads: boosts, sponsored placements and promoter referrals. | VERIFIED |
| Subscriptions: `plans` and `subscriptions` (user or org). | VERIFIED |

### Not present

These are absent from the repo:

- Sentry or any error tracker
- Expo or React Native
- any AI provider (OpenAI, Anthropic, etc.)
- any vector store

Label: **VERIFIED absent**

## 3. Gaps against the Creator OS brief

| Brief area | State | Main gap |
|---|---|---|
| Universal creator identity and disciplines | Missing | Nothing maps a person to "musician + photographer + DJ". |
| Brand Studio | Partial | Org branding (`brand` bucket) exists. There is no personal creator brand kit. |
| Portfolio | Missing | Posts and media exist, but nothing lets a creator curate a showcase. |
| Career centre | Missing | No goals, credits, collaborations or opportunities. |
| Intelligence (AI) | Missing | No provider, key or budget. |
| Music rights and splits | Missing | The library is admin-only. |
| Stage | Partial | LiveKit is live-capable. Ticketed or paid stages are not wired to orders. |
| Connect (bookings) | Missing | No availability, quotes or bookings. Orders and journal could carry the payment. |
| Monetisation and wallet | Partial | The ledger and payouts exist. There is no creator wallet view over `organizer_payable` for individuals. |
| Fanbase and industry | Partial | Follows exist. There are no fan tiers or industry directory. |
| Growth Index | Missing | Needs the Phase 1 data first. |

## 4. Target architecture: principles

1. **One identity.** A creator is a `profiles` row with zero or more disciplines. No `artists` or `creators` table duplicates a person.
2. **Org stays optional.** It is used for labels, collectives and brands. Creator HQ works without it.
3. **One money system.** Every creator payment is an `orders` row, posted to the existing `journal_*` and paid out by `payouts`. Fees come only from `fee_policies` via server functions. The client only displays results.
4. **Reuse media.** Portfolio items reference `media_assets`, posts or external links. There is no new upload pipeline.
5. **RLS on every new table.** Writes go through owner checks or security-definer RPCs. Visibility follows the `profile_details.visibility` pattern.

## 5. Phase 1 database change plan: Creator HQ foundation (BUILT: migration 45)

The plan is additive only: new tables, no changes or drops to existing columns.

| Table | Purpose | Key columns | RLS |
|---|---|---|---|
| `creator_disciplines` | Reference list of disciplines, staff-curated | slug pk, label, category (music, visual, film, performance, writing, design…), sort | Read: all. Write: staff. |
| `creator_profiles` | Creator HQ switch for a profile, 1:1 with `profiles` | user_id pk → profiles, headline, primary_discipline, open_to (bookings, collabs, commissions), visibility, created_at | Read: public if visibility = public. Write: owner. |
| `creator_profile_disciplines` | Many disciplines per person | user_id, discipline slug, years, is_primary; pk (user_id, slug) | Same as above |
| `creator_brand_kits` | Brand Studio | user_id pk, palette jsonb (validated hex), fonts, logo_asset → `media_assets`, tagline, tone words | Read: public. Write: owner. |
| `portfolio_items` | Curated showcase | id, user_id, kind (media, post, link, track), media_asset_id / post_id / url (check that exactly one is set), title, description, discipline, sort, visibility | Read: public/followers/private. Write: owner. |
| `career_credits` | Career centre: credited work | id, user_id, title, role, organisation, year, url, verified_by_org (null until confirmed) | Owner writes. Public reads. Only the org can confirm. |
| `career_goals` | Private goals | id, user_id, title, target_date, status | Owner only |

Seed data: the discipline reference list only. No fake creators, portfolios or numbers.

The plan includes PGlite RLS tests for each table: owner, stranger, blocked user and staff.

Frontend for Phase 1:

- a `/app/hq` route with Overview, Brand Studio, Portfolio and Career tabs
- an opt-in "Become a creator" flow from settings
- a public portfolio section on `/app/u/:username`

The new UI shows real data only, with empty states. It has no buttons for features that are not built yet.

## 6. Product decisions (owner, 2026-12-04) and build order

| Decision | Direction | How it maps onto what exists |
|---|---|---|
| Central product | Creator HQ | Migration 45: one identity on `profiles`, disciplines, brand kit, portfolio, credits |
| Public ecosystem | VYBE Discover | Existing Discover stays; creators and releases become new Discover sources |
| Music ecosystem | VYBE MUSIC | Creator-owned releases and tracks, split sheets in basis points that must total 10000, collaborators accept their share; audio on R2 |
| Signature experience | VYBE STAGE | Existing `live_streams` + LiveKit; ticketed and paid stages sold as `orders`, admission through the existing ticket rules |
| Commercial engine | VYBE CONNECT | Availability, quote and booking; payment is an `orders` row through PayFast/Ozow, posted to the existing journal; funds are released only after a verified provider notification and completion |
| Intelligence layer | VYBE INTELLIGENCE | Edge-function-only model calls with per-user quotas and spend caps; no keys in the app |
| Industry network | VYBE INDUSTRY | Directory over creator pages, organisation industry roles, opportunities and applications |
| Backend | Existing Supabase | Project `ukgtcungmisthtmknxni`; no second database, auth or ledger |
| Media | Cloudflare R2 and Stream | New uploads move to R2 (files) and Stream (video), signed from edge functions; Supabase Storage keeps existing objects |
| Interactive live | LiveKit | Unchanged; token grants stay server-side |
| Mobile | Shared Android/iOS | Capacitor wrapper of the one responsive web app (`android/`, `ios/`), built in GitHub Actions |
| Commercial model | Subscriptions + transparent commissions | Existing `plans`/`subscriptions` and versioned `fee_policies`; every price screen shows the fee policy by name and the split, computed on the server |

| # | Phase | Needs from the owner | State |
|---|---|---|---|
| 1 | Creator HQ foundation | — | Live (migration 45) |
| 1b | Shared Android/iOS app | Apple Developer account for iPhones | Android release-signed APK built in CI; iOS Simulator build passes |
| 2 | VYBE INDUSTRY | — | Live (migration 46): directory, industry roles, opportunities, applications |
| 3 | Commercial model: creator subscriptions and the published fee page | Set Pro/Studio prices in Admin → Finance → Creator plans | Built (migration 47): Free 10% / Pro 7.5% / Studio 5% on sales, bookings and stage tickets, tips 5%; hard 10% ceiling; versioned, audited, admin-editable. Paid-plan checkout not built |
| 4 | Media on Cloudflare R2 and Stream | R2 secrets in Supabase (see supabase/functions/README.md); Stream token later | R2 audio built (`r2-media`, SigV4 tested against AWS's reference); not live until the secrets are set. Stream not started |
| 5 | VYBE MUSIC | R2 secrets for audio | Built (migration 48): releases, tracks, ISRC/UPC, royalty splits that must total 100% and be accepted by every party, publish/unpublish, release page, profile Music section. Known gap: deleting a draft leaves its audio files in R2 |
| 6 | VYBE CONNECT | Phase 3 rates; apply update 49 | Built (migration 49): services, booking requests, creator accept with price, in-app PayFast/Ozow payment through the existing pay-start/ITN flow, commission and VAT frozen at accept from `commission_for`, journal `booking-sale`, funds counted toward payout only after completion or the settlement hold, disputes and refunds handled by admin with a provider reference. Book button on the creator's profile. Not automated: card chargebacks on bookings (admin records them); no availability calendar |
| 7 | VYBE STAGE | Phases 3 and 6; apply update 50 | Built (migration 50): paid live stages on the existing `live_streams` and LiveKit. A creator sets a pass price (R10 to R5 000) in Creator HQ → Stage. Fans buy a pass in the app through the existing pay-start / PayFast / Ozow flow; only the verified provider notification creates a pass, and only pass holders get a LiveKit token. Commission comes from `commission_for(host, 'stage_ticket')`, frozen per order; journal `stage-sale`. The money counts toward payout only after the host's camera or mic actually reached the room (LiveKit `track_published`), the stage ended, and the hold passed. A stage that is cancelled, or ends without the host broadcasting, owes every holder a full refund. Holders can report problems; admins resolve them and record refunds. Not automated: card chargebacks; replays |
| 8 | VYBE INTELLIGENCE | AI provider account, API key and a monthly spend cap | Blocked on credentials |
| 9 | Growth Index | Data from phases 1–7 | Later |

## 7. Blockers and decisions needed

| Item | Label |
|---|---|
| Supabase MCP and Cloudflare MCP need re-authentication to re-verify live state from this session. Workflow-based migration still works. | BLOCKED |
| `cywttshtpktsynfopznj` is not production; `ukgtcungmisthtmknxni` stays canonical (confirmed by the owner, 2026-12-04). | Resolved |
| AI provider and spend limit for Phase 7. | Decision |
| Phase 1 production migration approved by the owner on 2026-12-04. | Resolved |
