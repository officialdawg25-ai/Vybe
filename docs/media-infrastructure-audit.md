# VYBE media infrastructure: audit, target architecture and status

Labels: **VERIFIED** (seen in code, the production database or a test run), **PARTIAL** (some of it built), **INFERRED**
(follows from the code but not observed in production), **PROPOSED** (designed here, not built), **BLOCKED** (needs an action
by the owner; the action is named).

## 0. Which production

| Item | Finding | Label |
|---|---|---|
| Database | Supabase project `ukgtcungmisthtmknxni` (`src/lib/supabase.ts` `DEFAULT_URL`, the db-update workflow, the owner's earlier confirmation). | VERIFIED |
| Frontend | Cloudflare Worker `vybe` (vybe.officialdawg25.workers.dev), deployed by Workers Builds on every push to `main`. | VERIFIED |
| Brief's values | The brief names `vybeaccess.pages.dev` and project `cywttshtpktsynfopznj`. Neither appears anywhere in the repository or its workflows. All work targets the verified production above. **The owner should confirm whether those are stale names or a second deployment.** | BLOCKED (confirmation) |

## 1. Current media map (Phase 0)

```
 Browser / Android app (Capacitor)
   │  supabase-js (anon key + user JWT)                         │ fetch (user JWT)
   ▼                                                            ▼
 Supabase Storage ─────────────────────────────┐      Edge functions (Deno)
   media        (private, 250 MB bucket cap,    │        r2-media ── SigV4 presign ──► Cloudflare R2 (music tracks only)
                 images/video/audio; <uid>/<uuid>.ext)        media-process (smaller video copy, poster)
   attachments  (private, chat files)           │        livekit-* ─────────────────► LiveKit (live stages)
   brand        (public: hero, promos, tiles)   │        pay-start / payfast-itn / ozow-notify / refund-process
   brand-draft  (private, admin drafts)         │
   │ read access: policy media_select_visible   │
   │   (exists() over posts, post_media, comments, profiles, events, communities, memories, messages,
   │    organizations, media_assets — evaluated under the caller's row security)
   ▼
 createSignedUrl(s), TTL 1 h (src/lib/media.ts)  →  every view is a Supabase egress byte
```

| Finding | Label |
|---|---|
| All member media (posts, reels, avatars, covers, memories, community and event art) is in the private `media` bucket and is read through 1-hour signed URLs. | VERIFIED |
| Signed URLs change on every signing, so the browser HTTP cache cannot be reused across sessions or re-signs; repeated views are repeated egress. Uploads already set `cache-control: 31536000`, which only helps within one URL's life. | VERIFIED (code) |
| Image uploads are re-encoded client-side to WebP at most 2048 px; a smaller display copy (`display_path`) exists for photos; videos get a smaller copy and a poster from `media-process`. | VERIFIED |
| Limits enforced by the app: images 25 MB, videos 50 MB, songs 50 MB, chat files 200 MB; the `media` bucket itself allows 250 MB (raised for long voice notes, migration 12), so the app's limits are the effective ones; uploads over the resumable threshold use TUS. | VERIFIED |
| R2 is used only for music releases (presigned PUT/GET from the `r2-media` function; R2 credentials are function secrets, never in the app). | VERIFIED |
| Cloudflare Stream is not used by the app yet. The owner has since added `CLOUDFLARE_STREAM_API_TOKEN` as a Supabase function secret (seen in the dashboard, 4 Dec 2026); no code reads it yet and it has not been tested against the Stream API. | PARTIAL (secret present, untested) |
| Secret `CLOUDFLARE_R2_ENDPOINT` has the same SHA-256 digest as `CLOUDFLARE_ACCOUNT_ID`, so it holds the account ID rather than an endpoint URL. No code reads it (`r2-media` builds `<account>.r2.cloudflarestorage.com` from `CLOUDFLARE_ACCOUNT_ID`), so nothing is broken; it can be left or corrected. | VERIFIED (digest comparison) |
| Usage and cost baseline (Supabase egress/storage, R2 operations) could not be read: the Supabase and Cloudflare connectors in this session are not connected (proxy 403 / tools unavailable). No numbers are quoted here because none were measured. | BLOCKED (owner: connect the Supabase and Cloudflare connectors, or export the usage pages) |
| Deleting a music draft leaves its R2 objects behind (no orphan cleanup yet). | VERIFIED (known gap) |

## 2. Reliability defects found and fixed in this change

### Photo viewer could not be closed (Phase 5)
* **Root cause 1, VERIFIED by a failing browser test:** the viewer is a React portal. React still bubbles events from a portal to
  the component that rendered it, so a tap on × also reached the post's own tap handler, which re-opened the viewer 330 ms
  later. To a member this looks exactly like "the X doesn't work". Fixed: the viewer stops pointer and click events at its root.
* **Root cause 2, VERIFIED:** opening the viewer added no history entry, so the Android back button and the browser's back
  button navigated the page underneath instead of closing the photo. Fixed with `src/lib/backClose.ts`: opening adds one
  history entry at the same address; any back (browser, Android button via `history.back()`, gesture) closes the viewer and
  nothing else; ×, Escape and swipe-down go back one entry, so no entry is left behind. The page underneath never navigates,
  so its scroll position and state are untouched. No timeouts are involved; a remount (React StrictMode) re-uses the entry.
* Tests: `scripts/media-check.mjs` 4b, browser Back, `history.back()` (what the Android button calls), ×, Escape, reopening, and
  scroll position and URL unchanged after each, all on the Home feed.

### Covers fell back to gradients (Phase 7)
* **Root cause, VERIFIED by code:** `useReadyImage` keyed readiness by URL. A re-sign (every hour, or after an error) gives a
  new URL, so a loaded cover dropped back to its placeholder until the new URL downloaded; a single failed load returned
  `false` for good, leaving the placeholder permanently.
* **Fix:** `useArtwork(path)` in `src/lib/imgCache.ts`. Readiness follows the file: the last picture that loaded keeps painting
  while a renewed URL loads; a failed load is re-signed and retried (1.5 s, 5 s, 15 s), and again on reconnect or return to the
  foreground. The placeholder only shows while nothing has loaded yet. Applied to: plan cards, Discover event posters, map
  cards, live list, organisation rail, Home billboard, memory rail, community list and community page, feed suggestion tiles.
* Tests: `media-check` 4d (a cover whose first request fails like an expired link is re-signed and shown; the initial is removed).

### Reels framing (Phase 6)
* **Finding, VERIFIED:** every reel used `object-fit: cover`, so a landscape or square video was cropped to a vertical slice.
  It was not stretched (cover never distorts), but most of the picture was lost.
* **Fix:** `src/lib/reelFit.ts`: portrait video within 30% of the screen's shape fills it (9:16 on a 9:19.5 phone); anything
  else (landscape, square, 3:4) is shown whole on black. Re-measured on rotation and resize.
* Already in place and re-verified by the existing suite (111 checks): one active video at a time, play/pause on visibility and
  backgrounding, shared mute, buffering indicator, "taking longer" hint with Retry, error state with Retry, expired-link
  recovery, preloading limited to the current reel plus at most one neighbour, quality switching that keeps the moment.

## 3. Target architecture (Phases 1–4): PROPOSED, needs approval before any production change

Principles: Supabase stays the control plane (identity, row security, the single record of what exists and who may see it);
R2 holds the bytes; nothing private becomes public; no second storage or identity system.

1. **One location record.** A `media_objects` table (`id, owner, bucket ('supabase'|'r2'), key, kind, bytes, content_type,
   sha256, created_at, migrated_at`). Existing `*_path` columns keep working; a path that has a row with `bucket='r2'` is
   served from R2. This is how both stores coexist during migration and how rollback works (delete the row → Supabase again).
2. **Private R2 bucket, short-lived but stable GET URLs.** A `media-url` edge function takes up to 100 paths, checks each with
   a security-invoker SQL function equivalent to `media_select_visible` (run as the caller, so the same rules decide), and
   returns presigned R2 GET URLs whose signing time is rounded to the hour and valid for 2 hours. The same object gets the same
   URL for an hour across every session, so the browser and Cloudflare cache can reuse it, and R2 has no egress fee.
   A public bucket is **not** proposed for member content.
3. **Keys.** `u/{owner}/{kind}/{uuid}.{ext}` (kind: post, reel, avatar, cover, memory, community, event, org). Ownership and
   kind live in the key for lifecycle rules and audits; visibility stays in the database, never in the key. The brief's
   `posts/{post_id}/…` layout is not used because a file is uploaded before its post exists and can be shared by records.
4. **Uploads.** New uploads get a presigned PUT (single part up to 50 MB; multipart for larger video) from `r2-media`, after
   the server checks type, size and quota. The client still re-encodes images first. Secrets stay in function secrets.
5. **Video: BUILT (migration 51, function `stream-video`). New post and reel videos never touch Supabase Storage.**
   * Upload: the app asks `stream-video` for a one-time Cloudflare upload URL (`upload-url`; size and an hourly limit checked
     on the server, the Cloudflare token never leaves the server), the phone posts the file straight to Cloudflare, and
     `confirm` checks with Stream that the file really arrived. Only then does the database accept the path
     `<owner>/stream-<stream id>` in a post (`media_uploaded()`), and only for its uploader. A dropped connection starts
     again with a fresh URL. The poster is Stream's own thumbnail (`….jpg`); for reels, the frame the member picked.
     No poster, smaller copy or still is uploaded to Supabase for these videos.
   * Playback: adaptive HLS (hls.js, or native HLS on Apple devices) with signed URLs; Data saver caps it at 480p. Stream
     requires signed URLs for these videos; tokens are RS256 JWTs signed with VYBE's own Stream signing key (created once
     through the API, kept in a service-only table), valid to the end of the next hour, so a video's URL is the same for
     everyone for an hour (cacheable). While Stream is still preparing a fresh upload, the post shows "Processing video…"
     and checks again every 12 s. If HLS fails, the player uses Stream's MP4 rendition.
   * Everywhere else a stored file used to be signed (memories made from a reel, posters, any `<video src>`), `lib/media`
     signs stream paths through `stream-video sign`, which returns the MP4 or poster.
   * Visibility: before any URL is signed, `media_visible_many()` checks each path **with the viewer's own row
     security**, using the same rule as the storage policy `media_select_visible`, so a Stream video is visible exactly
     when the same file in storage would be.
   * Older videos already in Supabase Storage keep playing from there, and are moved onto Stream copies by Admin →
     Performance → Video streaming (server to server). Their stored originals are **not** deleted (separate approval).
   * Clean-up: Stream uploads that never ended up in a post (abandoned drafts) and copies whose post was deleted are removed
     by "Remove orphaned copies" after a day.
   * Since migration 52, **every** new video in the app goes to Stream the same way (chat videos and video notes, comment
     videos, memories, the motion avatar, event videos, portfolio and media-library uploads): `uploadMedia` sends videos to
     Stream for every caller.
5b. **Pictures: BUILT (migration 52, function `media-url`).**
   * New pictures (post photos and their smaller copies, avatars, covers, logos, event and community art, memories,
     portfolio, library, stills) go from the phone straight to the private R2 bucket: a 15-minute signed PUT URL from
     `media-url`, then `confirm`, which reads the real size and first bytes from R2 (it must be the picture type it claims)
     before recording it in `media_objects`. Only then does the database accept the path `<owner>/r2-<id>.<ext>`.
   * The bucket needs a CORS rule so browsers may PUT from the app. `media-url` adds VYBE's rule to the bucket's existing
     rules (never replacing them) the first time it runs. If R2 cannot be used from a browser at all (not configured, or
     the rule could not be added), pictures fall back to Supabase Storage so posting never breaks; the copy job then
     moves them. **INFERRED until the first real upload is seen on R2.**
   * Delivery: every member file is signed through `media-url sign` (one batched call per screen): R2 URLs and Stream
     MP4/poster URLs signed for the hour (the same URL for everyone, so caches work), Supabase signed URLs for anything not
     moved yet, all after `media_visible_many` with the viewer's own row security. If the function cannot be reached the
     app signs stored files through storage directly, as before.
   * Unused direct uploads (picked then replaced, a form left unsaved) are removed at once (`discard`), and the daily
     sweep (Admin → Performance → Remove unused uploads) catches the rest. Copies of stored files are never swept.
6. **Moving existing media: BUILT.** Admin → Performance → Media storage: "Copy pictures to R2" copies every stored picture
   the app uses (size and SHA-256 checked, recorded in `media_objects`); "Copy videos to Stream" copies every stored video
   the app uses, not only posts. Files that cannot be moved (damaged, missing) are set aside in `media_copy_failures` and
   counted. Nothing is deleted from Supabase Storage. Rollback per file: delete its `media_objects` / `stream_videos` row.
   Voice notes, songs and chat file attachments are not part of this move and stay in Supabase Storage.
6a. **(Original proposal, kept for reference.) Migration (Phase 4).** An idempotent admin job copies objects Supabase → R2 in batches, verifies size and SHA-256, writes
   the `media_objects` row, and never deletes. Rollback is deleting rows. Deleting Supabase originals is a separate step that
   needs explicit production approval after verification.
7. **Cost controls.** Orphan sweep (objects with no referencing row after 7 days), R2 lifecycle for abandoned multipart
   uploads, per-user storage quota, and a weekly usage snapshot per bucket.

## 4. Payments (Phase 8): audit

| Finding | Label |
|---|---|
| Ticket refunds split by the order's own terms (`refund_split`): commission returned in proportion; the buyer service fee is not refunded on a buyer request (`fee_amount_cents = 0`); a refund can never exceed what was paid (`refund_finish` raises a critical exception case). | VERIFIED |
| Ticket chargebacks: lost disputes are journalled to `chargeback_losses`, raise a risk signal on the organiser and reverse promoter shares. | VERIFIED |
| Bookings and stage passes: refunds are recorded by an admin after refunding at the provider. Chargebacks are recorded by an admin in Admin → Finance → Chargebacks (migration 57, on the existing `disputes` table and journal): money held while open; on a loss the creator bears up to their net, VYBE the rest, buyer flagged. The gateways send no chargeback notifications, so recording stays manual. | VERIFIED in tests; on branch `claude/production-complete`, not deployed |
| Stage passes and bookings promise a full refund when the stage is cancelled or never happens. The buyer paid no separate fee, so the full price is refunded; the provider's own fee on the original payment is not returned by PayFast/Ozow and is absorbed by VYBE. The wording is accurate to the buyer; the cost is VYBE's. The owner should decide whether that remains VYBE's cost. | VERIFIED / decision |
| No screen promises that a chargeback can be reversed. | VERIFIED |

## 4b. Status after the R2 and Stream move (PRs #41, #42)

| Item | Status |
|---|---|
| New videos (posts, reels, chat, video notes, comments, memories) upload straight to Cloudflare Stream. | VERIFIED in tests; deployed with #41 |
| New pictures, voice notes, songs and chat files (including encrypted attachments) upload straight to R2 through short-lived signed URLs from `media-url`. No Supabase fallback remains for these. | VERIFIED in tests (unit, DB, browser mocks) |
| Chat files are private: `media-url` `file` signs a 10-minute R2 link only for the owner or a member of the conversation (`attachment_visible`). | VERIFIED in DB and unit tests |
| Existing pictures, sounds and files are copied to R2, videos to Stream, from Admin → Performance, by hand or with the **Copy automatically** switch (pg_cron every 5 minutes calling `media-move`, off by default). Originals stay in Supabase until the owner approves a cleanup. | VERIFIED in tests; production run depends on the deploy |
| Browser uploads to R2 depend on the bucket's CORS rule, which `media-url` sets itself. | INFERRED (music uploads from #36 already use it) |
| Admin brand creatives (hero, tiles, promos, campaign art, admin music) are delivered through the `brand-media` function: a 302 to an hour-stable presigned URL on the **private** R2 bucket once the copy job has moved the file (migration 55, `brand_objects`), else to the Supabase public file. No public bucket or custom domain was needed. Drafts (`brand-draft`) stay private in Supabase. | VERIFIED in tests; on branch `claude/production-complete`, not deployed |

## 5. What needs the owner

1. Confirm the production names (section 0).
2. Connect the Supabase and Cloudflare connectors (or share usage exports) so a measured cost baseline can be produced.
3. ~~Approve the R2 delivery design~~ (built and deployed in PRs #41 and #42). Approve deploying branch `claude/production-complete` (migrations 54–57, `brand-media`); see `docs/final-engineering-report.md` § H.
5. Turn on **Copy automatically** (Admin → Performance → Media storage) so existing files move to R2 and Stream.
4. Decide who carries provider fees on cancelled stages and bookings.
