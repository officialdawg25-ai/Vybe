# VYBE Velocity — engineering report (pass 1)

Date: 2026-12-10 · Branch: `ccr-12c834ed-5asm8k` · Status: implemented and lab-measured; **not deployed** (no PR or deploy was requested for this work).

Labels used throughout: **VERIFIED** (read in code, queried, or measured here) · **PARTIAL** · **INFERRED** · **PROPOSED** (designed, not built) · **BLOCKED** (needs access or a decision this session does not have).

This one document covers the 21 deliverables the brief lists, in the order: audit → bottlenecks → architecture → plan → what was built → evidence → risks/security → proposed/blocked → rollback. Where a deliverable is not applicable, it says why rather than producing an empty document.

---

## 1. Phase 0 audit (what exists today)

### 1.1 Stack — VERIFIED
| Layer | What it actually is |
|---|---|
| Client | React 18 + TypeScript, Vite 8 (rolldown), React Router 6. A web app / PWA. |
| Android / iOS | Capacitor shell loading `/app` from the Worker. **Not Expo / React Native** — the brief's Expo assumptions (Expo Image, MMKV, react-native-video, etc.) do not apply; the equivalents below are browser APIs. |
| Hosting | Cloudflare Worker `vybe` (static assets + SPA fallback), deployed by Workers Builds on push to `main`. |
| Backend | Supabase project in **eu-west-2 (London)**, Postgres 17, RLS, edge functions. Every serial round trip from South Africa costs ~150–250 ms of network alone, before server time. |
| Pictures | Private Cloudflare R2 bucket. Read through **presigned S3 URLs** on `<account>.r2.cloudflarestorage.com`, issued by the `media-url` function (access-checked), signed from the start of the hour, valid 2 h. **No CDN edge caching, no server-side resizing.** Upload-time display copies (≤1080 px) exist (`display_path`). |
| Video | Cloudflare Stream: adaptive HLS via hls.js (lazy, 177 KB gz) with MP4 fallback. |
| Live / calls | LiveKit (lazy, 147 KB gz). |

### 1.2 Delivery, cache and offline machinery that already exists — VERIFIED
| Concern | Existing module | Notes |
|---|---|---|
| Signing | `lib/media.ts` | Batched, in-flight de-dupe, memory cache, `primeSignedUrls`, last-URL map in localStorage for offline. |
| Image decode/preload | `lib/imgCache.ts` | `preload`/decode, `useArtwork`. |
| Feed snapshots | `lib/feedCache.ts` | Home feed persisted for offline/instant reopen. |
| Adaptive policy | `lib/dataMode.ts` | Modes auto/high/saver/device → `resolvePolicy`. Auto relied only on `navigator.connection` (absent on Safari/iPhone, capped at "4g" in Chrome). |
| Video | `lib/stream.ts`, `lib/videoQuality.ts` | HLS, `primeStream` batching, next-reel prefetch. |
| Recovery | `lib/mediaRecovery.ts`, `lib/mediaHealth.ts` | `media_health` table (empty in production at time of audit). |
| Service worker | `public/sw.js` | Shell network-first; `/assets` cache-first; pictures cache-first keyed by path (no query), max 400 entries / 8 MB each; **no video caching**; cleared on sign-out. |
| Offline actions | `lib/offlineStore.ts`, `lib/offline.ts` | Encrypted IndexedDB, durable queue for **door scans** (with server reconciliation). |
| Field metrics | `lib/metrics.ts`, `lib/fieldMetrics.ts` | 25 % of sessions → `client_metrics` via `record_client_metrics`; metric names constrained by a CHECK. |

**Conclusion of the audit:** VYBE already has most of the "Velocity Engine" pieces (layered cache: memory → localStorage/IndexedDB → service worker → origin; preloading; adaptive policy; durable queue; field telemetry). The right move is to strengthen and connect them, not to build a parallel system (rules 2, 3, 4).

### 1.3 Real field baseline — VERIFIED (production `client_metrics`, read-only; samples are small, 3–10 per group)
| Metric | Route / network | p50 | n |
|---|---|---|---|
| first_post | home, 4g phone | 15 231 ms (p75 19 408) | 4 |
| first_post | home, 3g phone | 25 435 ms | small |
| LCP / FCP / TTFB | home, 4g | 6 684 / 2 872 / 1 059 ms | small |
| INP | home, 4g | 416 ms | small |
| reel_start | reels, 4g | 2 868 ms | 6 |
| reel_stall_ms | reels, 4g / 3g | 1 251 / 6 102 ms | small |
| CLS | home | 0.0 (p95 0.4) | small |

`first_post` on native cold starts is INFERRED to include the splash screen time, so it overstates what the web lab measures. The sample is too small to set targets from; it is enough to say startup is the problem, not scrolling.

### 1.4 Lab baseline — VERIFIED (`scripts/velocity-lab.mjs`, `main` build, CPU 4× throttle, 600 ms simulated API time)
See §6 for the full before/after table. Key observations on `main`:
- **Startup is a serial chain:** `getSession` → `my_profile` → (spinner until it answers) → `ConsentGate` waits for `legal_pending` → Home renders → only then pictures are signed. Each arrow is a London round trip.
- **Warm reopen still waited for signing** even when every picture was already in the service-worker cache (0 KB downloaded, yet first picture 2.8 s).
- `chat_keys` was fetched up to 8× concurrently at startup (duplicate requests).
- **Scrolling is already good:** 100 % of feed pictures were ready on arrival on 4g, slow and 2g. A new scroll preloader is therefore **not** justified by evidence and was not built (rule 24).

### 1.5 Bundle — VERIFIED
Entry critical path ≈ 248 KB gz (global CSS 59.6 KB, supabase-js 55 KB, app 44 KB …). hls.js and LiveKit are already lazy. Minor: the prerendered landing CSS (8 KB gz) is linked on every route — PROPOSED to scope to `/`.

---

## 2. Highest-impact bottlenecks (ranked by evidence)
1. **Serial startup round trips** (profile → consent → feed → signing). Dominant on every profile. ✅ addressed.
2. **Warm start re-signs cached pictures** before showing them. ✅ addressed.
3. **Auto data mode blind on iPhone/Safari and mislabelled "4g" links** (no measured signal). ✅ addressed.
4. **No CDN in front of R2** — every picture is a cross-ocean origin fetch from R2's endpoint. PROPOSED (needs owner authorisation; §8).
5. **Reels stall on 3g** (field 6.1 s). Partly addressed (measured bandwidth now feeds policy/live). Offline/edge video caching PROPOSED.
6. Duplicate `chat_keys` reads. ✅ addressed.

## 3. Architecture — one shared engine built on existing modules
```
             ┌──────────── lib/velocity/network.ts (NEW: measured network class) ────────────┐
             │  Resource Timing of requests the app already makes + hls.js bandwidth estimate │
             │  → EWMA throughput, low-percentile RTT → excellent / moderate / weak / offline  │
             └───────────────┬───────────────────────────────┬────────────────────────────────┘
                             ▼                               ▼
              lib/dataMode.resolvePolicy             lib/liveQuality.chooseProfile
     (autoplay, page prefetch margin, saver, …)        (live/call video profile)
                             ▼
  Startup:  AuthProvider ──parallel──► my_profile │ legal_pending (prefetch) │ first feed page → prime signing + stream
  Caches:   memory (media.ts) → localStorage last-URL+expiry (media.ts) → service worker (sw.js) → R2/Stream origin
```
Resource classification (who may cache what):
| Class | Examples | Cache policy |
|---|---|---|
| Public, immutable | `/assets/*` hashed JS/CSS | SW cache-first, long `Cache-Control` (existing). |
| Public brand | brand media | Public, via `brand-media` 302 (existing). |
| Private, access-checked | post pictures, avatars, chat media | **Only** on the member's device (memory, SW, localStorage URL map), reached only after `media-url` checked access; never shared/CDN-public. |
| Private, never preloaded | call media, microphone/camera | Not prefetched; permissions only on user action (unchanged). |
| Transactional | payments, bookings, tickets, attendance | Never treated as done offline (unchanged; only door scans queue, and they reconcile with the server). |

## 4. Phased plan with acceptance criteria
| Phase | Scope | Acceptance | Status |
|---|---|---|---|
| 0 | Audit, baseline, lab harness | Field + lab baseline recorded | ✅ done |
| 1 | Startup chain: parallel consent, no profile block for onboarded accounts, first page primes signing/stream, coalesce `chat_keys` | Lab cold first-post ↓ on all profiles, no behaviour change, tests pass | ✅ done (§6) |
| 2 | Warm start: persist signed-URL expiry | Warm first picture ↓; expired/invalidated URLs never reused online | ✅ done (§6) |
| 3 | Network intelligence feeding policy and live quality | Unit-tested classifier; explicit modes still win; no extra traffic | ✅ done |
| 4 | Offline Reels from previously watched content (SW video cache with Range support, byte budget) | Plays only cached reels offline; budget enforced; cleared on sign-out | PROPOSED |
| 5 | CDN/custom domain for R2 + resized variants | Private objects remain private (signed, `Cache-Control: private`), edge hit ratio measured | PROPOSED / BLOCKED (authorisation) |
| 6 | Field telemetry for the new signals (net class, warm-start hit) | Needs a migration for new metric names | PROPOSED (DB change) |
| 7 | Gradual rollout + field comparison | `first_post` p50/p75 from `client_metrics` before vs after | Pending deploy |

## 5. What was implemented (this pass)
| Change | Files | Why |
|---|---|---|
| Consent check prefetched in parallel with the profile; `ConsentGate` takes the prefetched answer (15 s, single use, same uid only) | `lib/legal.ts`, `components/ConsentGate.tsx`, `auth/AuthProvider.tsx` | Removes one serial round trip from every app open. |
| Onboarded accounts open without waiting for `my_profile` (device hint `vybe:onboarded:<uid>`, set only from the server's answer, cleared on sign-out). Same path the app already used offline. | `auth/AuthProvider.tsx` | Removes the spinner round trip. Onboarding redirect still applies when the profile arrives. |
| First feed page prefetch now also primes picture signing and Stream lookup | `lib/posts.ts`, `lib/feedCache.ts` (`videoPaths` shared), `components/Feed.tsx` | Signing starts with the data, not after Home renders. |
| Signed-URL expiry persisted (`[url, exp]`); warm opens reuse a still-valid URL (≥60 s left); `invalidateSigned` demotes it to offline-only | `lib/media.ts` | Warm reopen shows cached pictures without a signing round trip. |
| `chat_keys` reads coalesced (in-flight only, nothing cached after the answer) | `lib/chatKeys.ts` | Up to 8 duplicate startup requests → 1. |
| Network intelligence (measured class) → `resolvePolicy`, `chooseProfile`, hls.js bandwidth feed | `lib/velocity/network.ts` (new), `lib/dataMode.ts`, `lib/liveQuality.ts`, `lib/stream.ts`, `main.tsx` | Auto mode adapts on iPhone/Safari and on congested "4g". No extra requests: uses timings of requests already made. Exposed for inspection as `window.__vybeNet()`. |
| Lab harness | `scripts/velocity-lab.mjs` (new), `scripts/perf-check.mjs` (`DUPES=1`) | Repeatable before/after measurement with real (locally served) pictures under throttling. |
| Tests | `tests/unit/velocity.test.ts` (new, 13 tests) | Classifier, sampling, Resource Timing parsing, policy/live integration. |

Thresholds (`LIMITS` in `network.ts`): weak < 0.8 Mbps or RTT > 1.5 s; excellent ≥ 5 Mbps and RTT ≤ 600 ms; at least 3 RTT / 2 throughput samples before trusting measurement. These are **starting points**, not tuned on field data (rule 6) — §8 says how to tune them.

## 6. Evidence

### 6.1 Automated checks — VERIFIED
- `npm run typecheck`: pass.
- `npx vitest run`: **62 files, 1113 tests passed** (baseline before this work: 60 files, 1091).
- `npm run check:headers`: pass.
- `npm run build`: pass.

### 6.2 Lab before/after — VERIFIED (method: `scripts/velocity-lab.mjs`, mocked Supabase with +600 ms server time, real JPEGs over a throttled local server, CPU 4×, 3 runs each, medians)
| Profile | Measure | `main` (before) | this branch (after) | Change |
|---|---|---|---|---|
| 4g (9 Mbps, 80 ms) | cold first post | 2561 ms | 1788 ms | −773 ms (−30 %) |
| | cold first picture | 3370 ms | 2259 ms | −1111 ms (−33 %) |
| | warm first post | 1861 ms | 1209 ms | −652 ms (−35 %) |
| | warm first picture | 3274 ms | 1475 ms | −1799 ms (−55 %) |
| slow (1.6 Mbps, 150 ms) | cold first post | 3706 ms | 2964 ms | −742 ms (−20 %) |
| | cold first picture | 4443 ms | 3403 ms | −1040 ms (−23 %) |
| | warm first post | 1769 ms | 1028 ms | −741 ms (−42 %) |
| | warm first picture | 3001 ms | 1249 ms | −1752 ms (−58 %) |
| 2g (0.4 Mbps, 400 ms) | cold first post | 7918 ms | 7422 ms | −496 ms (−6 %) |
| | cold first picture | 8669 ms | 7893 ms | −776 ms (−9 %) |
| | warm first post | 1648 ms | 1034 ms | −614 ms (−37 %) |
| | warm first picture | 2667 ms | 1271 ms | −1396 ms (−52 %) |
| all | API calls (cold) / duplicates | 44–45 / 4 | 43 / 3 | −1 to −2 / −1 |
| all | picture bytes, cold | 1118 KB | 1114 KB | no extra data |
| all | scroll: pictures ready on arrival | 100 % | 100 % | unchanged |

First paint is unchanged cold (it is bound by the JS bundle, which this pass did not change; on 2g the bundle download dominates, which is why the cold 2g gain is small). Cost: no extra bytes downloaded, one fewer request; the new module adds ~1 KB gz to the entry bundle (INFERRED from source size).

Caveats: lab, not field. The mock removes server variance; real London latency adds to every saved round trip, so absolute savings in the field are INFERRED to be at least as large as in the lab, but this must be confirmed from `client_metrics` after deployment (Phase 7).

## 7. Risks and security assessment
| Risk | Assessment |
|---|---|
| Consent bypass via prefetch | None: `ConsentGate` still blocks until it has an answer; the prefetched answer is for the same uid, ≤15 s old, single use, and filters documents accepted in this session. |
| Rendering without profile | Only for accounts the server already said were onboarded on this device; nothing in the app redirects on a missing profile except onboarding (checked). Profile-dependent screens already show a spinner until it arrives. |
| Persisted signed URLs | Valid ≤2 h (same as in memory); access was checked when signed; invalidation demotes them to offline-only; cleared on sign-out. **Pre-existing:** the last-URL map is shared by account slots on one device — not made worse, noted for follow-up. |
| RLS / privacy | No database, RLS, bucket or function changes. No private content gets a public cache policy. No new data leaves the device (the network class is local only). |
| Data use | No extra downloads were added. Measured weak links now make Auto *save* data (saver behaviour). |
| Explicit user choices | High / Saver / Device modes are unaffected by measurement (tested). |
| POPIA | No new personal data collected or sent. |

## 8. Proposed and blocked
- **PROPOSED — Offline Reels** (previously watched only): SW video cache with HTTP Range support, a byte budget (e.g. tied to `navigator.storage.estimate()`), Wi-Fi/non-saver only, cleared on sign-out. Needs design of Stream HLS segment caching; never implies fetching new content offline.
- **PROPOSED / BLOCKED — CDN for R2** (custom domain + Worker signing or Cloudflare Images resizing). Changes production infrastructure/billing → needs owner authorisation (rule 17). Private objects must stay signed with `Cache-Control: private`.
- **PROPOSED — Field metrics for new signals** (`net_class`, warm-start hit): needs a migration to extend the `client_metrics` name CHECK. Not applied (no DB changes without approval).
- **PROPOSED — Consent stale-while-revalidate** (open immediately on the last known "nothing pending"): product/legal decision for the owner.
- **PROPOSED — Tune `LIMITS`** once the net-class metric exists: compare class vs `first_post`/`reel_stall_ms`.
- **PROPOSED — Scope landing CSS** to `/` only (8 KB gz on every app route).
- **BLOCKED — Load/stress testing against production:** not run (brief forbids uncontrolled tests against production; no staging was available).
- **BLOCKED — Real low-end Android device testing:** no device attached to this session; CPU-throttled emulation only.
- **BLOCKED — Verifying the live site:** the production host is not reachable from this session's network (proxy 403).
- **N/A — Expo/React Native items:** the app is Capacitor + web; browser equivalents used.

## 9. Rollout and rollback
- Ship via the normal `main` → Workers Builds path. Each change is independent and small; revert any single commit to roll back.
- Runtime kill switches without a deploy: users can force a data mode (Settings); clearing `vybe:onboarded:*` restores the old wait-for-profile startup.
- After deploy, compare `client_metrics` `first_post`/`lcp` p50/p75 for home on 4g/3g over ≥7 days against §1.3.
