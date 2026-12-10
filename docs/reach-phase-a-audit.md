# VYBE entertainment, VYBE REACH, VYBE+ and Connect: Phase A audit and Phase B plan

Date: 2026-12-08. Base: `main` at 3461ca4 (Opportunities phase 1 merged and deployed). Supabase project in code: `ukgtcungmisthtmknxni`.
Hosting: Cloudflare Workers (not Pages). Status key: **VERIFIED** (evidence named) · **PARTIAL** · **INFERRED** · **MISSING** · **PROPOSED** · **BLOCKED**.

## 1. What exists today

### Entertainment
| Capability | Status | Evidence |
|---|---|---|
| Reels screen, full-height vertical video, one per screen, swipe/keys, sound switch, likes/comments/saves/shares as post records | **VERIFIED** | `src/pages/Reels.tsx`; `scripts/media-check.mjs` 150/150 |
| "For you" and "Friends" tabs on Reels | **PARTIAL** | Existed, but switching tabs threw away the list and place (one shared state). Fixed in Phase C (below). |
| "For you" personalisation | **MISSING** | `fetchPosts({reels:true})` orders by `created_at desc` (`src/lib/posts.ts`): newest public reels, no ranking. Interest ranking exists only for Home suggestions (`feed_suggestions`, migration 27). |
| Friends feed respects friendships, visibility, blocks | **VERIFIED** (server) | Authors = `friendIds()`; post rows still pass `posts` RLS (visibility, blocks). Restricted accounts: no such concept in the schema (**MISSING**). |
| VYBE STAGE: live now, one broadcast per screen, swipe between them | **VERIFIED** | `src/pages/StageLive.tsx`, LiveKit token gate (migrations 7, 24, 50) |
| Paid stages (passes), guests on stage, chat, reactions | **VERIFIED** | migrations 24, 50; `scripts/stage-check.mjs` |
| Live polls / questions | **PARTIAL** | UI over LiveKit data messages (`.lv-poll`); no stored poll records. |
| Scheduled broadcasts, premieres | **PARTIAL** | `live_streams.scheduled_for` and the Live "Coming up" list; no premiere (scheduled pre-recorded) type. |
| Adaptive video (Stream HLS), bounded preloading, data saver, offline shell and cached pictures | **VERIFIED** | `src/lib/stream.ts`, `src/lib/dataMode.ts`, `public/sw.js`; native-overhaul audit |

### Advertising (what VYBE REACH would build on)
| Capability | Status | Evidence |
|---|---|---|
| Sponsored posts ("Boost"): a member or an organisation pays to show a public post, labelled Sponsored | **VERIFIED** | migration 36, `src/lib/sponsor.ts` |
| Payment: fixed packages (3/7/14 days), priced in the database, paid through PayFast/Ozow, confirmed only by the verified notification, idempotent | **VERIFIED** | `boost_packages`, `sponsor_orders`, `fulfill_sponsor_order`; `supabase/functions/_shared/handlers/pay.ts` |
| Review: paid → in review → admin approves/rejects (refund owed recorded); sponsor pauses/stops | **VERIFIED** | migration 36 state machine |
| Delivery: placements `home` and `discover`; audience = city + interests; blocks; own ads excluded; per-viewer cap 3 impressions/day per boost; "hide this ad"; "why am I seeing this" | **VERIFIED** | `sponsored_feed`, `track_sponsored`, `hide_sponsored`, `sponsored_why` |
| Insertion: never first; after the 6th post, then every 8th; never back to back | **VERIFIED** | `adSlot()` in `src/lib/sponsor.ts` |
| Measurement: impressions, reach (first daily view), clicks (1/day/member) | **VERIFIED** | `sponsor_stats` |
| Billboards (house + sponsored slides) on Home/Discover | **VERIFIED** | `promo_slides`, `src/components/HomeBillboard.tsx` |
| Ads in Reels / Stage | **MISSING** | `sponsored_feed` only accepts `home`/`discover` |
| Advertiser accounts with members/permissions | **PARTIAL** | A boost belongs to a person or an organisation (`organization_id`, org roles). No separate advertiser entity, verification, policy acceptance or suspension. |
| Campaigns / ad groups / multiple creatives / objectives / budgets / bidding / pacing / auction | **MISSING** | One boost = one post, one flat package. Ordering is "least seen today, then random". |
| Cross-surface frequency cap per viewer | **PARTIAL** | Per boost per day only; 600 tracked events per viewer per day overall. |
| Conversions, CPM/CPC/CPA, ROAS | **MISSING** | Only impressions, reach and clicks. |
| Ad preferences / consent | **MISSING** | Targeting uses the member's declared interests and profile city only (no sensitive data, no messages), but there is no setting to turn personalised ads off. |

### Money and subscriptions
| Capability | Status | Evidence |
|---|---|---|
| PayFast + Ozow once-off checkout with verified notifications, five order kinds (ticket, badge, sponsor, booking, stage) | **VERIFIED** | `pay.ts`, `payfast-itn`, `ozow-notify` |
| Double-entry journal, ledger, refunds, chargebacks, payouts, reconciliation | **VERIFIED** | migrations 8, 28–30, 49, 57 |
| Recurring billing (auto-renewing subscriptions) | **MISSING** | `subscriptions` table (migration 3) has no writer; no PayFast subscription/tokenisation in `pay.ts`. |
| Plans with price and interval | **PARTIAL** | `plans` (migration 47): creator Pro/Studio exist but inactive and unpriced; no checkout. |
| VYBE Verified sold as a once-off period (extends `verified_until`) | **VERIFIED** | migration 11 + badge orders. Same pattern fits a prepaid VYBE+ period. |

### External platforms (Connect)
| Capability | Status | Evidence |
|---|---|---|
| Links to external profiles; share sheet | **VERIFIED** | organisation `links`, creator portfolio links, `navigator.share` |
| OAuth to Instagram / Facebook / TikTok / YouTube / WhatsApp Business, publishing or analytics | **MISSING** / **BLOCKED** | Needs developer apps, review and keys from each provider (owner). |

### AI campaign assistant
**BLOCKED**: no language-model key or server function exists. Would run in an edge function with the key as a secret, suggest only, never publish or spend.

## 2. Phase C: done on this branch

| Change | Status | Evidence |
|---|---|---|
| VYBE STAGE removed from the bottom bar; it is now the third tab of the Watch screen (For you · Friends · VYBE STAGE). Bar: Home, Discover, Watch, Friends, Plans, Communities (Communities and Opportunities kept where they were). | **VERIFIED** | `scripts/watch-check.mjs` 15/15 |
| Old `/app/stage` links open Watch on the Stage tab; paid stages (`/app/stage/:id`) unchanged | **VERIFIED** | same; `scripts/stage-check.mjs` passes |
| Each feed keeps its own list and place; coming back does not reload; only the visible feed plays; the tab is in the address | **VERIFIED** | same (scroll 1568 → 1568, hidden feed paused) |
| The live room connects only while the Stage tab is open and closes when you leave; returns to the broadcast you were on | **VERIFIED** | same (token requested only on the Stage tab; room gone after switching) |
| Fixed: a screen inside another one closing brought the top bar back for its parent (`useChromeless` is now counted) | **VERIFIED** | same |
| No regressions | **VERIFIED** | `media-check.mjs` 150/150, unit 376/376, typecheck clean |
| For you ranking by interests/locality/new creators | **PROPOSED** (Phase C2) | a `reels_for_you` read in SQL, reusing `feed_suggestions`' signals |

## 3. Phase B plan (extends what exists; nothing parallel)

1. **REACH accounts (D1).** An advertiser is the existing person or organisation (organisation roles already give permissions). Add `advertiser_profiles` (policy accepted at/version, status active/suspended, appeal note) keyed to that owner. Verification reuses organisations' admin-set `verified_at`; nothing new is sold as verification.
2. **Campaigns (D2).** Generalise `sponsored_posts` into campaign → creatives: objective, placements (home, discover, reels, local, community), audience (country/province/city, language, age band from the date of birth already held, declared interests), schedule, frequency cap. Existing boosts become single-creative campaigns; the review state machine is reused.
3. **Delivery (D3).** One server read for all surfaces: eligibility (status, schedule, budget left, placement, audience, blocks, hides, VYBE+), a cross-surface per-viewer cap, then selection. Insertion settings (first slot, spacing) move to `platform_config` so admins can tune them. Friends: off by default; Stage: never inside a broadcast.
4. **Billing (E1).** Keep the verified once-off checkout. Option A (works now): flat packages, as today. Option B: a prepaid campaign budget paid up front, spent per 1,000 impressions at a server-set rate, with the unspent part refunded. Never charged twice, never above what was paid.
5. **Measurement (E2).** Add video starts/views, CTA clicks by destination, and conversions only where VYBE itself records them (ticket orders, bookings, RSVPs, community joins, follows). No purchase is reported from a click.
6. **VYBE+ (F1).** A new order kind sold through the existing checkout. Proposed v1: prepaid 30 days (R39.99) or 365 days (R399.99), prices in `plans`, entitlement = `plus_until`, delivery skips VYBE-inserted ads while it is in the future. Nothing to cancel (no auto-renew); auto-renew is **BLOCKED** on PayFast recurring billing being enabled on the merchant account.
7. **Connect (F2).** Keep links and sharing; each OAuth integration only after its provider app exists.

## 4. Blockers and decisions for the owner

1. **App-store billing.** VYBE+ is a digital subscription. Inside the iOS app Apple requires in-app purchase for that; Google Play has similar rules. The Android/iOS apps load the website, so a web checkout button inside them is a store-policy risk (this already applies to VYBE Verified and boosts). Options: hide those purchase buttons inside the native apps (buy on the web), or add store billing. Needs legal and commercial review. **BLOCKED**
2. **Ad billing model:** keep flat packages (A), or prepaid budget with per-impression spend (B)? Recommendation: A in D, B in E.
3. **VYBE+ v1 as prepaid periods without auto-renew:** yes/no. Prices R39.99 / R399.99 as starting values, editable by admins.
4. **Provider apps** for Meta, TikTok, Google (YouTube) and a model key for the AI assistant. **BLOCKED**
5. **Production database changes** still go through "Apply database update" (update 62 for Opportunities is pending).

## Owner decisions (2026-12-08)

- VYBE+ inside the native apps: **store billing** (Google Play / App Store). BLOCKED until the owner creates the store products; web checkout stays hidden in the native apps until then.
- VYBE+ pricing: **prepaid, no auto-renew**. 30 days for R39.99, or 365 days for R399.99.
- REACH: **fixed-price packages** for now (no auction or bidding).
