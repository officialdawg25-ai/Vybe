# VYBE media infrastructure and platform hardening: final engineering report

Labels: **VERIFIED** means seen in code, the production database, a workflow log or a test run. **PARTIAL** means part of it is built.
**INFERRED** means it follows from the code but was not observed in production. **PROPOSED** means designed but not built.
**BLOCKED** means it needs an action by the owner, and the action is named.

This report covers the whole media mandate (phases 0–13) and the follow-up requests: automatic app updates, chat encryption,
and the UI fixes. Its companion, `docs/media-infrastructure-audit.md`, has the detailed Phase 0 audit and design notes.

---

## A. Infrastructure audit

### What existed before (VERIFIED, from the code and the production schema at the start of the work)

* **Member media.** Posts, reels, avatars, covers, memories, community and event art, voice notes, songs and chat files sat in
  private Supabase Storage buckets: `media` and `attachments`. Every view used a one-hour Supabase signed URL, which changed
  on every signing.
* **Admin brand creatives.** Hero, promos, category tiles and admin music sat in the public `brand` bucket. Drafts were in the
  private `brand-draft` bucket.
* **Video.** Videos were stored as files in Supabase, with a smaller copy and a poster made by `media-process`. Nothing was
  adaptive.

### What already used Cloudflare (VERIFIED)

* Cloudflare Workers served the web app (`vybe` Worker, deployed by Workers Builds from `main`).
* R2 held music releases only, through the `r2-media` function.
* The `CLOUDFLARE_STREAM_API_TOKEN` secret was present but nothing used it.

### What still used Supabase Storage, and why it cost egress (VERIFIED from the code; usage was not measured)

* Every byte of every view came out of Supabase Storage.
* Signed URLs changed on every signing, so neither browser caches nor CDN caches could reuse them across sessions. Each
  repeat view was a fresh egress byte.
* Videos were downloaded whole, at one quality, whatever the connection.
* Public brand images were served from Supabase's public bucket on every Home and Discover load.

### Usage baseline: BLOCKED

The Supabase and Cloudflare usage pages could not be read from this session; the connectors were unavailable. No usage
figures appear anywhere in this report, because none were measured.

---

## B. Architecture changes

### Media architecture (VERIFIED in code and tests; deployed to production with PRs #41, #42 and #43)

```
 Phone / browser ──(1) ask for upload URL──► media-url / stream-video (edge functions: size, type and quota checks; secrets stay here)
        │                                          │
        ├──(2) PUT bytes straight to ─────────────►│ R2 private bucket "vybe" (pictures, sounds, chat files)
        ├──(2) POST bytes straight to ────────────►│ Cloudflare Stream (all videos)
        └──(3) confirm ───────────────────────────►│ server reads what arrived (size, first bytes) → media_objects / stream_videos
 Viewing:  one batched "sign" call per screen → media_visible_many() with the viewer's own row security → hour-stable URLs
 Brand:    /functions/v1/brand-media/<path> → 302 to an hour-stable R2 URL (or the Supabase public file until it is copied)
```

**Storage locations**

| Content | New uploads | Existing files |
|---|---|---|
| Photos, avatars, covers, memories, event and community art | R2 private bucket, key `media/<owner>/r2-<id>.<ext>` | Copied by the copy job; originals kept |
| Videos (posts, reels, chat, video notes, comments, memories, event) | Cloudflare Stream, path `<owner>/stream-<id>` | Copied to Stream; originals kept |
| Voice notes, songs | R2 `media/…` | Copied; originals kept |
| Chat files (including encrypted attachments) | R2 `attachments/…`, 10-minute links for conversation members only | Copied; originals kept |
| Brand creatives (hero, promos, tiles, admin music) | Uploaded to Supabase `brand` by the admin as before, then copied to R2 by the copy job | **New in this round** (migration 55) |

**Delivery paths**

* **Member media.** `media-url sign` batches up to 100 paths per call. It checks each path with `media_visible_many()`
  (the same rule as the storage policy, under the viewer's own row security). It then returns presigned R2 GET URLs. Their
  signing time is rounded to the hour and they are valid for 2 hours, so the same object has the same URL for everyone for
  an hour. Browser caches can reuse them, and R2 charges no egress.
* **Video.** Videos play as adaptive HLS: hls.js, or native HLS on Apple devices. The URLs carry RS256 tokens signed with
  VYBE's own Stream key and are valid to the end of the next hour. Data saver caps playback at 480p. If HLS fails, the player
  falls back to Stream's MP4.
* **Brand media.** This was BLOCKED before. It is now built without making any bucket public:
  * `brand-media` is a public edge function (`verify_jwt = false`) that only answers brand paths matching
    `^(hero|promo|music|discover)/…`. Anything else gets a 404.
  * It replies with a 302 to an hour-bucketed presigned R2 URL (`Cache-Control` set to the URL's remaining life minus one
    hour), or to the Supabase public file until that file has been copied.
  * The R2 bucket stays private. Only files the admin published as public brand media are reachable.

**CDN and cache configuration**

* Every upload gets a new key, so an object never changes. Its address is stable for an hour (hour-bucketed signing), so the
  browser and the Android WebView can reuse a response across screens and sessions within that hour.
* R2 objects are stored without their own `Cache-Control` metadata. Adding `public, max-age=…, immutable` at upload would let
  caches keep them longer. This is **PROPOSED**: the header would have to be part of the signed PUT, which changes the upload
  contract.
* No public R2 custom domain was added. A public domain would make private member content guessable-by-key, so it was not
  made the default (mandate rule).

**Video transcoding**

* Cloudflare Stream transcodes every upload into its standard ladder; the app needs no configuration for this.
* A one-time upload URL is limited by size and by an hourly per-member limit on the server.
* While Stream is still processing a fresh upload, the post shows "Processing video…" and checks again every 12 s.

**App updates without reinstalling (requested in the latest message): BUILT**

1. **Web changes reach installed apps by themselves.**
   * The Android app is a Capacitor shell that loads the live site, so every deploy reaches it on the next page load.
   * A page kept open checks `/version.json` (written by every build) at these moments:
     * when it comes back to the front;
     * when the app resumes;
     * **when the device comes back online**;
     * 15 seconds after start;
     * every 30 minutes.
   * If a different build is deployed, the page reloads at a moment that loses nothing. That is immediately while browsing.
     When the member is typing, recording, in a call or live, it waits until they leave that screen.
2. **Stale code recovers.**
   * A tab left open across a deploy can no longer load code files that the new deploy removed.
   * When that happens (`vite:preloadError`), the app loads the new build instead. This happens at most once a minute, so a
     real outage cannot cause a reload loop.
3. **Native-layer changes are the only case that needs an install.**
   * `native-shell.json` holds the native layer's version, and the APK is named `0.<shell>.<build>`.
   * An installed app whose shell is older than the deployed one shows a banner with the install link.
   * Download → "Check for updates" shows the installed and newest versions.
   * Web-only deploys never ask anyone to reinstall.
4. **Limitation (VERIFIED).** APKs built before PR #40 do not contain this check. Their owners need to reinstall once, and
   every later update is automatic. Suggested action for the owner: an admin billboard linking to `/download`.

---

## C. Financial impact

| Item | Status |
|---|---|
| Previous measured usage | **BLOCKED.** No usage figures could be read (see A). |
| New measured usage | **BLOCKED.** Same reason. Measure it once the deploy has run for a week: Supabase → Usage (Storage egress), Cloudflare → R2 (Class A/B operations, storage) and Stream (minutes stored and delivered). |
| Actual cost change | Not measurable from this session. None is claimed. |

**What changed in principle (INFERRED from the architecture, not measured)**

* New media views no longer produce Supabase Storage egress. R2 does not charge egress, and Stream bills by minutes stored
  and delivered.
* Hour-stable URLs mean repeat views within the hour are served from the device's cache and cost nothing.
* Adaptive video sends a phone on a weak connection a smaller rendition instead of the whole file.

**Remaining cost risks**

1. Originals stay in Supabase until the owner approves a cleanup (mandate rule 7), so Supabase storage does not fall yet.
2. Stream is billed per minute stored. Long videos dominate that cost. Each one-time upload URL caps the video's length: the
   clip's length plus 10 s when the app knows it, otherwise 15 minutes, and never more than 1 hour.
3. Supabase egress continues for files not yet copied. **Copy automatically** was turned on in production on
   6 Dec 2026 (update 58). Each 5-minute run copies up to 15 files to R2 and sends 5 videos to Stream, so a large backlog
   takes a while to clear. Progress is shown in Admin → Performance → Media storage.
4. The `brand-media` function counts as one function call per brand image. The 302 lets the browser cache the target for up
   to an hour.

**Projected scenarios**

None are given. The rules forbid figures that were not measured, and there is no measured baseline to project from. Use the
measurement steps in the table above.

---

## D. UX corrections

| Item | Fix | Evidence |
|---|---|---|
| Image viewer would not close | Events from the portal no longer reach the post, and a history entry is added, so Back, ×, Escape and swipe all close it without moving the page underneath. | `media-check` 4b, VERIFIED |
| Reels presentation | `lib/reelFit`: portrait video fills the screen; landscape, square and 3:4 are shown whole on black. Never stretched, never cropped to a slice. | `media-check`, VERIFIED |
| Event images | `useArtwork` keeps the last loaded picture while a renewed URL loads, re-signs failed loads, and retries on reconnect. Placeholders show only before the first load. | `media-check` 4d, VERIFIED |
| Community images | Same mechanism (community list, community page) | `media-check`, `round18-check`, VERIFIED |
| Plans images | Same mechanism (plan cards, Discover posters, map cards). Plan poster artwork is signed through `media-url`. | `round18-check` "the plan with artwork shows it on the poster", VERIFIED |
| Gradients as permanent fallbacks | Removed as permanent substitutes; shown only while loading or for genuinely missing art (mandate rule 10). | VERIFIED in code |

---

## E. Financial transaction controls

| Control | Status |
|---|---|
| **Refund treatment** | **Tickets:** refunds split by the order's own terms (`refund_split`). Commission is returned in proportion. The buyer service fee is not refunded on a buyer's own request. A refund can never exceed what was paid. **Bookings and stage passes:** refunds are recorded by an admin after refunding at the provider. VERIFIED (existing, unchanged). |
| **Provider fee handling** | PayFast and Ozow do not return their fee on refunds, and no screen promises otherwise. A cancelled stage or booking refunds the full price paid (the buyer paid no separate fee), and VYBE absorbs the provider fee. **Owner decision outstanding:** whether VYBE keeps carrying that cost. |
| **Chargebacks: tickets** | Lost disputes are journalled to `chargeback_losses`, raise a risk signal on the organiser, and reverse promoter shares. VERIFIED (existing). |
| **Chargebacks: bookings and stage passes** | **New (migration 57). It extends the existing `disputes` table and journal; there is no second ledger.** Details below. |
| **Reconciliation** | Every movement is a balanced journal entry (`post_journal`), with idempotency keys (`chargeback:<id>`). Payout eligibility is computed on the server (`booking_settled` / `stage_settled`). The client never calculates earnings. VERIFIED. |

**Booking and stage-pass chargebacks (migration 57)**

* **Recording one.** PayFast and Ozow send no chargeback notifications, so an admin records the chargeback in
  Admin → Finance → Chargebacks: choose Booking or Stage pass, the reference, the amount and the reason.
* **While it is open:**
  * the creator's money from that sale is held and cannot be paid out;
  * a stage pass stops admitting its holder.
* **Won:** nothing changes for the creator, and the pass admits its holder again.
* **Lost:**
  * the creator bears up to their net from that sale (`organizer_payable`), and VYBE absorbs the rest
    (`chargeback_losses`);
  * the money leaves `platform_cash`, and a ledger row reduces the creator's balance;
  * the buyer is flagged and a risk signal is raised;
  * the screen states plainly that **a lost chargeback cannot be reversed here** (mandate rule 12).
* **Already refunded:** a sale that was already refunded cannot be charged back.
* **Tests:** DB tests and Admin browser check `round7-check` §7. VERIFIED.

---

## F. Security

**Permissions**

* Every new function checks the caller on the server:
  * `media-url` actions need a signed-in member, and admin actions need `is_admin()`;
  * `brand-media` is public by design and answers only brand paths.
* New tables are not readable by members:
  * `brand_objects` (RLS on, no grants to `anon` or `authenticated`);
  * `media_health`, which members can only write through `record_media_health` (capped) and only admins can read.

**Token handling**

* The R2 secret key, Cloudflare API and Stream tokens, the Stream signing key and the Supabase service-role key live only in
  function secrets or service-only tables. **None is in browser code.** VERIFIED with `scripts/csp-check.mjs` and a grep of
  the built bundle for key names.
* Upload URLs expire within 15 minutes (R2) or are one-time (Stream). View URLs expire within 2 hours.

**RLS**

* Visibility is decided in one place: `media_visible_many()`, under the viewer's own row security, mirrors the storage
  policy.
* New SQL functions are `security definer` with `search_path = ''`. Admin RPCs re-check `is_admin()`. Grants are explicit.
* Covered by `tests/db/rls.test.ts`.

**Chat encryption**

* Encryption is automatic, WhatsApp-style (migration 54). Keys are created on the device.
* Optional recovery is protected by the account password and a waiting period.
* The server never holds readable message content.

**POPIA considerations**

* **Media-health telemetry** sends only counts and coarse buckets: the event, the outcome, the reason, the network type
  (`4g`, `wifi` and so on) and the device class. It sends no paths, URLs, IDs, IP addresses or content (checked in
  `media-check` 3a). It is kept for 90 days and is admin-only.
* **Originals** remain in Supabase until the owner approves deleting them. A deletion request must then cover both stores.
  Orphaned R2 and Stream objects are removed by Admin → Performance → "Remove unused uploads" / "Remove orphaned copies".
  That clean-up is a **manual** admin action, not scheduled.
* **Account deletion (VERIFIED in code; a gap remains).** `delete_my_account` deletes the account, and its posts, messages
  and other rows go with it. Once those rows are gone, that member's files are no longer in use:
  * direct R2 uploads and Stream videos are removed by the clean-up actions above after a day (`r2_orphans`,
    `stream_orphans` are filtered by `media_in_use`);
  * **copies of older files and the originals in Supabase Storage are not removed automatically.** That predates this work,
    because Storage objects have never been deleted with an account.
  * For a POPIA erasure request today, an admin must also remove that member's folder from Storage. **PROPOSED:** a
    scheduled clean-up and an erasure job covering Storage originals. Both need the owner's approval because they delete
    data.

**Remaining risks**

* The R2 bucket's CORS rule is added by `media-url` on first use; this is INFERRED until the first real upload is seen.
* Brand paths are guessable by design: they are public creatives.

---

## G. Verification

### Tests passed (this branch, run in this session)

| Suite | Result |
|---|---|
| Typecheck (`tsc -b`) | passed (exit 0) |
| Unit + database tests (`vitest`, PGlite with every migration including 54–57 and packaged updates 54–57) | **803/803 passed**, 43 files |
| `media-check` (media reliability, viewer, reels, covers, uploads, media health) | 132/132 passed |
| Secret scan of the built bundle (service-role, R2, Cloudflare, Stream, PayFast, Ozow key names) | 0 matches |
| `features-check` | 47/47 passed |
| `social-check` (posts, memories, chat, encryption, uploads) | 241/241 passed |
| `round4-check`, `round7-check`, `round8-check`, `round18-check`, `billboard-check` | round4 53/53 · round7 19/19 · round8 28/28 · round18 15/15 · billboard 38/38, all passed |
| `nav-check` 31/31, `csp-check` 7/7 | passed |

Browser checks run against the production build with a mocked backend (`mock.supabase.test`). They prove the app's
behaviour, not the production services.

### Checks that were failing on `main` before this work and are now fixed

`round4`, `round8`, `billboard`, `features`, `social` and `round18` had been failing since earlier redesigns:
* uploads moved to R2 and Stream;
* the WhatsApp-style song picker;
* background publishing;
* the Memory studio;
* Instagram-style frames;
* the redesigned ticket bar.

Each failure was traced to an intentional change, and the check was updated to assert the current behaviour. No check was
skipped or deleted. One real layout defect was found and fixed: on short landscape screens the Home billboard could exceed
40% of the height.

### Tests failed

None in the final run on this branch. One real regression surfaced while bringing `social-check` up to date: library records for videos uploaded to Stream had lost their frame size and length. It was fixed in this branch (`lib/library` `videoInfo`, metadata only, nothing extra uploaded) and is now covered by the check.

### Outstanding issues and known limitations

1. **Deployed.** Everything in this report is in production (see H).
2. **Copy automatically is on** (update 58). It was confirmed running in production by the read-only update 59 (run 47649223741, 12:26 UTC): the 5-minute job had run in the last 15 minutes, R2 and Stream were both set up, and the last run had no errors. Each run copies up to 15 files and sends 5 videos, so the backlog clears over time. Originals stay in Supabase.
3. **Originals are not deleted** from Supabase (by design, pending approval).
4. **Booking and stage-pass chargebacks are recorded by hand,** because the gateways send no notifications.
5. **APKs from before PR #40** need one reinstall.
6. **Reels were not tested on a physical device** from this session.
7. **No usage or cost measurements** (see C).
8. **The live site was not loaded from this session.** The session's network blocks `workers.dev` and direct calls to
   Supabase, so the release is evidenced by the workflow and Workers Builds records in H, not by page loads.
9. **Branch preview builds on Cloudflare fail** (this branch, and earlier the PR #42 branch). The production builds from
   `main` succeed. The preview log could not be read from this session. The production build command and
   `wrangler deploy --dry-run` both pass locally.

---

## H. Deployment

**Status: DEPLOYED to production on 6 December 2026**, with the owner's go-ahead, in the order below.

| Step | Evidence | Result |
|---|---|---|
| 1. Database updates 54, 55, 56, 57 (from `claude/production-complete`) | "Apply database update" run 47647891645 | Success. Every check row is true for all four. |
| 2. Edge functions | "Deploy edge functions" run 47647937539 | Success. `brand-media` (new, version 1) and `media-url` (version 2) ACTIVE, with every other function redeployed. |
| 3. PR #43 merged to `main` | Merge commit `95f2f43` | Merged. |
| 4. Web app | Workers Builds on `95f2f43`, build `a726c5b3-da10-48df-895f-1aaff5434278` | Success. Worker `vybe` version `81e15b2f-cbff-4d61-b4fa-04e394ac90cc`. |
| 5. Android app | "Android app" run 47648117960 (run 26) | Success. Release `android-latest`: **VYBE Android 0.1.26** (`vybe.apk`, 4,439,957 bytes). The download was checked from this session (HTTP 206). |
| 6. iOS app | "iOS app" run 47648117976 | Success (simulator build). |
| 7. Copy automatically on | Update 58, "Apply database update" run 47648609308 | Success. Copying is on, the database knows the copy function's address, and the 5-minute job is scheduled. |
| 8. Copying confirmed running | Update 59 (read-only) | Success (run 47649223741). The job had run in the last 15 minutes, with R2 and Stream set up and no errors. Run update 59 again any time to re-check. |

| Item | Value |
|---|---|
| Production URL | The `vybe` Worker (vybe.officialdawg25.workers.dev) |
| Android download (always the newest) | https://github.com/officialdawg25-ai/Vybe/releases/download/android-latest/vybe.apk |
| Commits | `0c88d85` automatic secure chat and UI polish (migration 54) · `278edbf` app self-update · `3ee27ac` brand media on R2, media health, booking and stage chargebacks (migrations 55–57) · `5a7c7b6` chargeback browser check · `5fe6bc1`, `1f6a212`, `c85c29a`, `a83b946` older browser checks brought up to date, billboard fix, video library metadata fix, report · `95f2f43` merge of PR #43 |
| Build result | `npm run build` (typecheck and `vite build`) succeeds. Workers Builds on `main` succeeded. |
| Native layer | Shell version 1 is unchanged, so installed apps were **not** asked to reinstall. They pick up the new web code by themselves. Only apps installed before PR #40 need the APK above once. |

**Still to check by eye on the live site** (this session cannot load it):
* Home brand images load through `/functions/v1/brand-media/…`;
* Admin → Performance shows the media-health panel, the brand row and Copy automatically on;
* Admin → Finance → Chargebacks offers Booking and Stage pass.
