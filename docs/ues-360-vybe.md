# VYBE — UES-360 engineering report

Starting commit: `d3936c1` (`main`). Work branch: `claude/laughing-carson-hv08ds`. Date: 2026-12-21.
Every result below comes from a command run in this session. Nothing was measured on a physical phone, and the live Supabase project (`ukgtcungmisthtmknxni`) is not reachable from this session.

## Baseline (measured)
- Clean install, typecheck and build: pass.
- Unit tests: 82 files, 1,376 tests, all pass.
- Startup size: critical path 262.5 KB gzipped, against a 270 KB budget.
- `npm audit --omit=dev`: 1 high and 1 moderate, both `react-router(-dom)` 6.x (open redirect and ReDoS). The fix is the major-version upgrade to 7.x, which is **NEEDS APPROVAL** (a migration across every route).

## Audit summary
I checked against code and tests and found no P0:
- The fulfil/close RPCs are revoked from clients (PGlite tests).
- PayFast and Ozow webhooks verify the signature, merchant and amount.
- Checkout uses idempotency keys and never takes a price from the browser.
- All tables have RLS, and SECURITY DEFINER functions pin `search_path`.
- There are no secrets in client code.
- Realtime channels, hls.js and LiveKit are all cleaned up on unmount.

## Device memory: the "other apps get closed" report
When one app takes too much memory, Android closes background apps to free it. What I checked in the installed app:
- **Native layer:** checked, no leak found.
  - `AndroidManifest.xml` has no `largeHeap`, no foreground or boot services and no wake locks.
  - `AppUpdatePlugin` streams downloads in 64 KB pieces.
  - `VoiceNotePlugin` releases the recorder in `stop` and on destroy.
- **Web layer (the app shows the live site, so these reach installed apps without a reinstall):**

| ID | Sev | Problem (evidence at d3936c1) | Fix | Status |
|---|---|---|---|---|
| V-08 | P2 | Each hls.js player could buffer up to 60 MB (`maxBufferSize` default), with the time limit able to grow to 600 s. Reels keep the current reel and its neighbours mounted. The constrained-device flag in `dataMode.ts` was never passed in. | `velocity/video.ts`: 30 MB per player, 12 MB on constrained devices (≤2 GB RAM or ≤2 cores), `maxMaxBufferLength` 30 s, and a shorter back buffer on constrained devices. `stream.ts` passes `currentPolicy().lowEnd`. | VERIFIED (unit tests) |
| V-06 | P2 | `secureChat.ts` kept every decrypted chat file as a blob URL for the whole session, so the whole file stayed in memory. | The cache keeps the 32 most recently opened files and releases the rest. A released file is downloaded again if reopened. | VERIFIED (unit test) |

The effect on a real 2–3 GB phone has **not** been measured here. That needs the device test in "Still open".

## Evidence
- `npx tsc --noEmit`: pass.
- `npm test`: 83 files, 1,379 tests, all pass (3 new).
- `npm run build`: pass.
- `check:budget`: 262.5 KB, unchanged.

## Still open (PROPOSED, or BLOCKED by approval)
- **V-01, P1:** no request timeouts on the Supabase client or the functions client.
- **V-02, P2:** reel, composer and event posts can be created twice on retry. The fix is `client_key`, the same pattern `CreatePost.tsx` uses.
- **V-03, P1:** the `tests/db` RLS suite is not run on pull requests.
- **V-04/V-05, P2:** the feed has no windowing, and part of its render loop is O(n²).
- **V-10, P2:** the Home billboard video autoplays even with data saver on.
- **V-12, P2:** there is no crash telemetry.
- **V-14, P2:** `allowBackup="true"`. Changing it needs a new APK.
- **V-15, P2:** `is_blocked` can be used to probe who has blocked whom. Fixing it needs a migration.
- **react-router 7:** the upgrade needs approval.
- **Real-device run:** install on a 2–3 GB Android phone, scroll Reels and a media chat for 10 minutes, and watch `adb shell dumpsys meminfo com.vybe.app` alongside whether background apps survive.

Full audit with file:line evidence: produced in this session's working notes and summarised here.

## Rollback
Revert this commit. Nothing changed in the database, native code or infrastructure.

## Second pass (2026-12-21)

| Item | Change | Evidence |
|---|---|---|
| react-router advisories | `react-router-dom` 6.30 → 7.18; `StaticRouter` now imported from the main package | build, 1,385 tests, browser route smoke (8 routes, 0 page errors) |
| V-01 request deadlines | `src/lib/timeoutFetch.ts`: `/rest/v1` 30 s, `/functions/v1` 60 s; `media-process`, `refund-process`, `payout-account`, storage and auth have no deadline; nothing is retried | `tests/unit/timeoutFetch.test.ts` |
| V-02 duplicate reels | `ReelCreate` inserts with `client_key` and reuses the post on 23505; video row not added twice | same pattern as `CreatePost` |
| V-03 CI | `checks.yml` runs `tests/db` (745 RLS/privilege cases, ~25 s) | local run |
| V-05 feed CPU | the per-row `Set` and `order.includes` are computed once per render | unit tests |
| V-07 chat previews | send previews are released on failure and when the chat closes | — |
| V-10 billboard | no autoplaying video in data saver, on a weak link or with reduced motion (poster, or first frame only) | — |
| V-11 live lists | live-stream list reloads debounced (1.5 s) | — |
| V-14 backup | `allowBackup="false"`; native shell 8 (new APK) | `native-shell.mjs` check |
| V-16 LiveKit | webhook tokens without `exp` are refused | test fails before, passes after |
| V-17 Ozow | live payments require Ozow's own confirmation; no API key or no answer (10 s) → 503 so Ozow retries; never fulfilled unconfirmed | test fails before, passes after |
| V-18 refunds | PayFast refund call times out at 20 s; the admin is told the refund may already have been made | — |

Not deployed by this pass: the edge-function changes (V-16, V-17, V-18) reach production only when **Deploy Edge Functions** is run by hand. Before running it, confirm `OZOW_API_KEY` is set in the VYBE Supabase function secrets if live Ozow payments are in use; without it, live Ozow payments now wait (503, retried by Ozow) instead of settling unconfirmed. The VYBE Supabase project is not reachable from this session, so this could not be checked.

Not changed: V-04 step 1 (`content-visibility` on feed cards would make the post menu's fixed-position sheets position relative to the card); V-15 (`is_blocked`, needs a DB migration on an unreachable project); the remaining `tar` advisory is in the Capacitor CLI (build time only, not in the app).
