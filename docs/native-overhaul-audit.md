# Native app overhaul: audit, root causes and status

Date: 2026-12-07. Branch: `claude/native-overhaul-1796662856` (from `main` at 5847c2d). Nothing here is merged or deployed yet.

Status key: **VERIFIED** (changed and proven by tests/checks named here) · **PARTIAL** (done in part, the rest named) ·
**BLOCKED** (needs something only the owner can provide) · **PROPOSED** (designed, not built).

## 1. Architecture facts (audit)

| Fact | Evidence | Consequence |
|---|---|---|
| The Android/iOS app is a Capacitor shell that loads the live site at `${APP_URL}/app` | `capacitor.config.ts` (`server.url`, `errorPath: offline.html`) | Every "native screen" fix is a web-app fix and ships with the site deploy; no APK rebuild needed for them. A truly native UI rewrite is out of scope of a safe change and is not proposed here. |
| Production Supabase project is `ukgtcungmisthtmknxni` | `src/lib/supabase.ts`, all workflows | The brief's `cywttshtpktsynfopznj` is referenced nowhere. Nothing was switched. **Owner to confirm.** |
| Media: pictures on R2 via the universal signer, videos on Cloudflare Stream (HLS) with the stored file as fallback; brand media via `brand-media` | `supabase/functions/_shared/handlers/mediaurl.ts`, `src/lib/stream.ts` | No new media system was added; fixes reuse these paths. |
| Paid live access is server-authoritative | `can_watch_stream` / `live_token_gate` (migration 50) decide the LiveKit token; passes are created only by `fulfill_stage_order` from a verified gateway notification | The client never grants access. Confirmed correct; not changed. |

## 2. Reported issues: root cause, fix, verification

| Issue | Root cause (with evidence) | Fix | Status | How to reproduce / verify |
|---|---|---|---|---|
| Image viewer opens to a blank screen | `MediaViewer` rendered only the full-size original with no loading state; the screen stayed black until it downloaded, and stayed on a spinner forever if signing ran out of retries. The cached feed copy was never reused. | Shows the feed's display copy at once, swaps in the original once decoded, spinner while nothing is visible, error + Try again on failure or after 20 s. | **VERIFIED** | `scripts/media-check.mjs` §4, §9: preview first then original (slow original delayed 4 s), missing file → message + Try again; 150/150 pass. |
| Tapping a post video goes to Reels / shows blank | `PostCard.openVideo` navigated to `/app/videos`, the Reels-style swiper (first video only). | New `PostVideoViewer`: opens in place over the feed, native controls (play/pause/seek/volume/full screen), HLS when ready, from the tapped moment, pauses in background, Back keeps the feed position, all of the post's videos. Reels keep Reels. `/app/videos` route left intact. | **VERIFIED** | `media-check.mjs` §2, §f, §9: in place (URL unchanged, no `.reel`), controls, resumes at tapped time (2.53 → 2.88 s), Back keeps scroll (1935 → 1935), broken file → message. |
| Splash shows only the standalone V | The app opens at `/app`; the animated entrance only ran on `/`, so the app showed the native splash (`android/.../splash.png`, the lone V) and then cut to the feed. | On the app shell, the entrance plays on each cold start at `/app` (short for returning users, once per session, never on deep links), continuing the native V into the wordmark. | **VERIFIED** (logic) / device check pending | `tests/unit/brand.test.ts` (app-shell rules). Needs one look on a device after deploy. |
| Can't end a live | `end_my_stream` raises "Nothing to end" when the stream is already `ended` (e.g. LiveKit's `room_finished` webhook got there first, or a repeat tap); the function returned 400 and the client only showed a toast, never disconnecting. | Server: ending is idempotent (already over ⇒ success, room still deleted). Client: busy "Ending…" button; if the server cannot confirm, offer to leave anyway. | **VERIFIED** | `tests/unit/functions.test.ts` "ending is idempotent". Production: 7 streams, none stuck live, 1 ended by host, 6 by LiveKit (update 60). |
| Paid users can't access Live Stage | Server path checked end to end and is consistent (RLS, token gate, ITN branch). Production data (update 60): exactly **one** stage order ever, still `pending`, **no payment notification for it ever arrived**, 0 passes. So no payment was ever confirmed to the server. Ruled out: `payment_notifications.order_kind` (stage rows get `null`, which the check allows; the call is best effort). | Fan page: after ~1 min of confirming, a Check again button, the order reference, and a warning not to pay twice. No access is granted without a verified notification (unchanged). | **PARTIAL** | Remaining question needs read-only production data (whether *any* gateway notification ever reaches `payfast-itn`/`ozow-notify`): prepared as update 61, **not run** (see §4). |
| Billboard media | Production: one live slide, a video, file present in storage, not yet on R2 (served via the public-storage fallback, bucket `brand` is public). Client had no failure handling, so a failed file left a dark box. | Explicit muted autoplay; video failure → poster; picture failure → hidden, gradient and copy remain. | **VERIFIED** (client) | `scripts/billboard-check.mjs`: real video plays muted; 404 video → poster; 404 picture → copy remains. Delivery of the real file not checkable from this sandbox (host blocked). |
| Feed refresh | Refresh only on logo tap; no pull-to-refresh and no refresh after time away. Pagination checked: cursor-based, generation-guarded, prefetched; no defect found. | Pull down at the top (touch only) or return after ≥ 5 min ⇒ background re-check without blanking. | **VERIFIED** | `tests/unit/pullRefresh.test.ts`; `media-check.mjs` §10 (short pull ignored, full pull = 1 server read, no spinner). |

## 3. Other areas in the brief

| Area | Status | Notes |
|---|---|---|
| Push notifications (FCM, deep links) | **BLOCKED** | Nothing exists yet (no plugin, token table or sender). Needs a Firebase project: `android/app/google-services.json` (the Gradle build already applies the plugin when it is present) and an FCM service-account secret for the server. Then: token table + RLS, registration on sign-in, sender in the existing notifications path, deep-link routing. |
| Live Stage vs Go Live as separate experiences | Existing | Already separate routes (`/app/stage/:id` paid stage, `/app/live` free broadcasting); no defect found. |
| Viewer sees the end of a live | **PARTIAL** | Was: when the host ended, viewers saw "You’re disconnected" with a Reconnect that cannot work. Now: LiveKit's room-deleted reason shows "The host ended this stream" with Back to Live. Typechecked, but the real-LiveKit test (`scripts/live-e2e.mjs`) needs a local LiveKit server, and downloading one was not allowed here. |
| Offline-first | **VERIFIED** (browser) / device pending | Root cause: no service worker, the feed snapshot only in memory, and pictures re-downloaded whenever their URL was re-signed (hourly). Now: `public/sw.js` (app shell offline, hashed files cache-first, pictures cache-first keyed by path without the signature, at most 400, 8 MB cap, no videos); Home feed (30 posts), last-known picture addresses and the last billboard kept on the device, all wiped on sign-out; offline start no longer waits on the profile; a connection bar replaces raw fetch errors; the feed re-checks on reconnect. `scripts/offline-check.mjs` 13/13: offline cold start shows saved posts in 149 ms, plus the saved photo and billboard. Not built: an offline queue for actions (posting or commenting offline): **PROPOSED**. The Android WebView's service-worker behaviour still needs a device check. |
| Predictive preloading / multi-layer cache | **PARTIAL** | Layers: HTTP/CDN (hashed assets immutable), service-worker disk cache (new), in-memory decoded images (`lib/imgCache`), signed-URL cache with in-flight dedup and batching (`lib/media`), feed snapshot. Preloading stays bounded: batched signing per page, video players within ±2 screens, at most one neighbouring reel (checked in `media-check.mjs`). Not expanded (rule 12). |
| Network-adaptive / data saver | Existing | `lib/dataMode` policies already used by feed and viewers. |
| Observability | Existing | Media health telemetry (migration 56). Billboard failures now also warn once in the console. |
| On-device testing | **BLOCKED** | No device or emulator here. All checks run in Chromium at phone size against a mocked backend. |

## 4. Waiting on the owner

1. **Read-only production diagnostic, update 61** (`supabase/manual/update-61/run-me.sql`): counts of gateway notifications by provider and outcome, ticket orders by status, and the stage order/stream timeline. It returns aggregates only and changes nothing. It runs through "Apply database update". I did not run it because the session's database access was refused.
2. Confirm the Supabase project ref (`ukgtcungmisthtmknxni` in code vs `cywttshtpktsynfopznj` in the brief).
3. Firebase project for push (above).
4. Approval to open a PR, merge, and deploy the site and edge functions (`livekit-control` changed).
