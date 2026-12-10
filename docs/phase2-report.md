# VYBE — Phase 2 performance report

Date: 2026-12-10 · Shipped in PR #89 (merge `c40df57`), database update 105 applied to production.
Labels: **VERIFIED** (tested, queried or built here) · **PARTIALLY VERIFIED** · **INFERRED** · **PROPOSED** (not built) · **BLOCKED**.

## What was built
| Brief phase | What exists now | Status |
|---|---|---|
| 1 Audit | Pass 1 audit (docs/velocity-report.md) still holds; this pass built on it. | VERIFIED |
| 2 Baseline (median/p75/p95, cold vs warm) | Lab before/after in velocity-report §6 (medians). Field p50/p75/p95 per metric, screen and now **network tier** in Admin → Performance. Field tiers start filling now. | PARTIALLY VERIFIED (field data pending) |
| 3 Progressive feed | Text renders first, pictures pick up signed URLs as the batch answers (pass 1); first page prefetched at start-up. | VERIFIED (pass 1) |
| 4 Predictive prefetch | Next feed page by scroll margin (existing). **New:** code of the 4 screens this member opens most is fetched once idle (screen names counted on the device only). | VERIFIED by unit tests; benefit INFERRED (removes one chunk download on first open) |
| 5 Multi-layer cache | Memory → localStorage URL map → service worker → origin (pass 1). | VERIFIED (pass 1) |
| 6 Image variants | Phone-sized WebP display copies (existing). AVIF and CDN resizing not built. | PROPOSED (needs a CDN/Images decision) |
| 7 Adaptive video | **New:** hls.js start quality, buffer and first bandwidth guess follow the tier; Poor/Critical cap 360p, Moderate/saver 480p, cap lifts once bandwidth is measured. | VERIFIED by unit tests; stall reduction INFERRED until field `reel_stall_ms` by tier is read |
| 8 Network intelligence | **New:** five tiers Excellent / Good / Moderate / Poor / Critical (+ offline/unknown) from measured RTT and throughput. | VERIFIED (unit tests) |
| 9 Background sync | Publisher with running / failed / done states and retry; offline door-scan queue with server reconciliation (existing). Offline queue for posts/comments not built. | PARTIALLY VERIFIED |
| 10 Apply across areas | Tier feeds video, prefetch and metrics; policy (saver, autoplay, page margin) already used across feed, reels, live. | PARTIALLY VERIFIED |
| 11 Real-user monitoring | Samples carry the tier; feed first/next page timings now recorded; `client_metrics_by_tier` (admins only). | VERIFIED (migration checks true in production; 93 existing rows kept) |
| 12 Targets | Proposed targets (p75, phone): first_post ≤ 3 s on Good, ≤ 6 s on Poor; reel_start ≤ 1.5 s Good; INP ≤ 200 ms. To be confirmed against field data. | PROPOSED |
| 13 Regression tests | `npm run check:budget` (start-up download ≤ 270 KB gz, measured 246.7 KB; each file ≤ 200 KB gz) and a **Checks** workflow on every pull request (types, unit tests, headers, build, budget) — passed on its first run. | VERIFIED |
| 14 Security and cost | No secrets client-side; prefetch loads only public app code, never media or member data; tier metric is a coarse bucket; no new public caching of private content; no infrastructure or billing change. | VERIFIED (review) |
| 15 Implement and verify | 67 test files / 1183 tests passed; production web build and Android APK built. | VERIFIED |

## Round 2 (owner approved the CDN; PRs #91–#96)
| Item | What exists now | Status |
|---|---|---|
| CDN for members' media | `worker/index.ts` on `/m/*`: HMAC-signed links (issued by `media-url` only after its access check, ≤ 2 h), read from `vybe-private-media` via an R2 binding, cached at the Cloudflare edge and reachable only through the signature check; byte ranges; only upload-accepted types, `nosniff` + sandbox CSP. Key installed by the *Media edge key* workflow (Worker secret → probe 204 → function secret); `off` reverts to direct R2 links. | VERIFIED (unit tests; live probe 204; live smoke test refuses unsigned and forged links) |
| App start without landing page | The worker serves `/app*` without the prerendered landing markup and stylesheet: HTML 101.2 KB (18.0 KB gz) → 4.1 KB (1.4 KB gz), one render-blocking 7.8 KB gz stylesheet fewer. | VERIFIED (live: /app page 4 210 bytes, / 103 747 bytes) |
| Background sync (posts, reels, memories) | Offline: waits and sends when back online. Dropped connection: retried by itself twice (3 s, 10 s). Other failures: Retry / Discard. | VERIFIED (unit tests) |
| Production smoke test | *Smoke test* workflow, by hand and every 6 hours. | VERIFIED (first run: all checks ok) |
| Edge hit ratio and field speed-up of the CDN | Responses carry `x-vybe-cache: hit/miss`; field `first_post` by tier will show the effect. | INFERRED until field data accumulates |

## Not done
- **BLOCKED:** resized AVIF variants through Cloudflare Images transformations — they only run on a custom domain (a Cloudflare zone); the app is on `workers.dev`. Phone-sized WebP display copies remain. Possible once a custom domain is added.
- **PROPOSED:** offline Reels. Most reels play from Cloudflare Stream as HLS (many small segments on another host), so a useful offline cache needs a byte budget, segment selection and clean-up design; not built to avoid an unbounded or half-working cache.
- **BLOCKED:** real low-end device testing and load testing against production (no device or staging in this session).
