# Media incident, 10–11 December 2026: root cause, evidence, recovery

**Status update (2026-12-11, ~07:45 UTC):** the fixed media Worker is **deployed** (commit `4555660` on `main`, *Deploy to
Cloudflare* run 48736207440; the live Worker code was read back and uses `MEDIA.head`). The existing `MEDIA_CDN_KEY` is
unchanged and still matches on both sides, so the edge links the app already issues are served by the fixed code.
Step 1 (*Media edge key* `off`) failed with Supabase HTTP 401 and changed nothing. Step 3 (`on`) was deliberately
**not** run: it sets the Worker key before the Supabase key, so another 401 would leave the two keys out of step.
Live playback on web and Android has not yet been checked from this session (no network access to the app).
Supabase egress clean-up: commit `71a95c5` (migration 105 / update 113 plus function changes) is on `main` and **not yet
live**. Deploy Edge Functions first, then apply update 113.

**Status update (2026-12-11, ~08:00 UTC): egress migration live (all VERIFIED).**
- *Deploy Edge Functions* run 48738862427 failed: the repository secret `SUPABASE_ACCESS_TOKEN` is now refused by Supabase
  ("Invalid access token"; it worked at 06:01 UTC). `media-move` was therefore deployed from `main` through the Supabase
  connector (version 15, `verify_jwt` off as before); all 8 deployed files were read back and are byte-identical to `main`.
  `media-url`, `stream-video`, `media-scan` and `brand-media` were not redeployed: their changes only matter for copying,
  which `media-move` does. They pick the change up on the next successful *Deploy Edge Functions* run.
- Update 113 applied (`media_videos_to_r2`); its three checks are true.
- The 07:55 automatic run copied 12 files: the 9 stored videos (30.7 MB; 7 MP4 including the two 480p copies, 2 WebM; each
  size-checked with SHA-256 recorded) and the 3 brand PNGs. Supabase Storage now holds no file in use without an R2 copy:
  media 118/118, chat attachments 4/4, brand 31/31; copy failures 0. `media-url` serves these videos from R2 through the
  media edge (Stream is checked first and has no copies). Only `brand-draft` (admin-only drafts, 3 of 4 not copied) remains.
- The 42 unreferenced leftover files (122 MB: 27 MP3, 5 audio WebM, 4 video WebM, 1 MP4, 4 WebP, 1 PNG) were **deleted** at
  the owner's request, through the Storage API: re-verified immediately before (not `media_in_use`, no R2 record, no mention
  in any text/JSON column of `public`), removed by a single-use function limited to those 42 paths with a one-time key,
  called once from the database; 42 removed, 0 kept; the function is retired (answers 410, requires a JWT).
- Cloudflare Stream is **still refused**. A read-only check from the edge runtime with the token now in Supabase secrets:
  `user/tokens/verify` → 200, status *active*; `accounts/<id>/stream` → **403, code 10002 "Authorization Failure"**. The
  account id is right (R2 on the same id works). So the token is valid but not authorised for Stream on VYBE's account: its
  *Account Resources* must include VYBE's account (not "All accounts" of another member, nor a different account), with
  *Stream: Edit*; and Stream must be enabled on that account. Videos play from R2 meanwhile; the back-fill (12 videos, fetched
  from R2, not Supabase) starts by itself on the next 5-minute run once Stream accepts the token.
- Anti-pause: `.github/workflows/supabase-keepalive.yml` (twice daily) queries every project the access token can see (new
  projects included), restores paused ones, and fails loudly on a 402 restriction or a refused token. It needs a working
  `SUPABASE_ACCESS_TOKEN`. It cannot lift a quota restriction: only usage under the limit or a paid plan does.

Labels: VERIFIED (seen directly), PARTIAL, INFERRED (follows from verified facts, not seen directly), NOT FOUND, BLOCKED.

## A. Executive summary

Since **21:50 UTC on 10 December**, every member picture, sound and video stored in Cloudflare R2 has failed to load in
the web app and the Android app. Members see "This video couldn't be played", blank pictures and silent voice notes.

**Root cause (VERIFIED):** the media edge Worker (`worker/index.ts`, served at `/m/*`) read each object's size and type
with `MEDIA.get(key, { range: { offset: 0, length: 0 } })`. R2 refuses a zero-length range:

```
get: The requested range is not satisfiable (10039)
```

The Worker caught that exception and answered **HTTP 502 for every request**: plain GET, ranged GET (video seeking)
and HEAD. Reproduced in the real Workers runtime (workerd, `wrangler dev --local`) with the exact deployed code, a
valid signature and an existing object.

**Why it reached production unnoticed (VERIFIED):** the `media-cdn-key` workflow switches `media-url` to edge links only
after `/m/_probe` answers 204. But `_probe` returned *before* touching R2, so it passed. The smoke test only checks that
unsigned or forged links are refused (403), which also passed. The unit tests used a fake R2 that accepted a zero-length
range. Nothing tested a real signed read.

**Trigger timeline (VERIFIED from GitHub Actions and the database):**

| UTC, 10 Dec | Event |
|---|---|
| 07:10–16:00 | Automatic copy to R2 fails every 5 minutes (R2 not usable yet); the same 20 pictures are downloaded from Supabase about 107 times each |
| ~16:00 | R2 starts working (commit `22c949a`); 147 objects recorded in `media_objects` by 21:17 |
| 16:00–21:50 | R2 media served by direct presigned R2 links: **working** |
| 21:47 | Commit `722dcda` "Media edge" merged |
| 21:46, 21:47 | `media-cdn-key` runs fail (nothing changed) |
| **21:50** | `media-cdn-key` run 48655811736 succeeds: probe 204, Supabase secret `MEDIA_CDN_KEY` set. **From here `media-url` hands out `/m/…` links, and they all answer 502.** |
| 22:34 | Site and functions redeployed (secrets kept) |

Affected categories: everything resolved through `media-url` `sign` that has an R2 record (`media_objects`, bucket
`media`). That is post images, post videos uploaded on 10 December, reels, profile pictures and covers, community,
event and organisation images, voice notes, comment audio and video, memories and recap assets. Not affected: chat
files (`file` action, direct R2 link), brand media (`brand-media`, direct R2 link), verification evidence, and the 6
older videos still served from Supabase Storage.

## B. Root-cause findings

| # | Investigation | Finding | Status |
|---|---|---|---|
| 1 | R2 bucket configuration | `vybe-private-media` exists (WEUR), and the deployed Worker binds it as `MEDIA` (deployed code is identical to `worker/index.ts`). The objects arrived: uploads were confirmed by reading the first bytes back from R2, and copies by size. The failure is the Worker's **read call**, not the bucket. | VERIFIED (cause: Worker read) |
| 2 | Domains | One hostname, `vybe.officialdawg25.workers.dev`, for the app, `/m/*` and the Android app (`capacitor.config.ts` loads `${APP_URL}/app`). There is no custom domain or second media domain. `CDN_BASE` defaults to the same host. | VERIFIED (not the cause) |
| 3 | Cloudflare Stream | `stream_videos` has **0 rows**. Function logs show `stream direct_upload refused: 403 … code 10002 Authorization Failure` (25×, last 21:16 UTC 10 Dec). The Stream API token lacks Stream permission or is invalid. Videos fall back to R2 (commit `01b6704`), so Stream is not what broke playback; Stream holds no VYBE videos. The back-fill retries 5 stored videos every 5 minutes and fails each time. | VERIFIED (separate fault) |
| 4 | Premature replacement of Supabase URLs | No database URL was rewritten: tables store **paths**, and `media-url` decides the source at request time. Every one of the 160 Supabase `media` objects is still in Storage (copy-only; nothing deleted). | VERIFIED (not the cause) |
| 5 | URL mapping | One resolver (`media-url` `sign`): Stream when a ready Stream copy exists, else R2 when recorded in `media_objects`, else Supabase Storage. The mapping was correct; the R2 branch pointed at the broken edge. | VERIFIED |
| 6 | CORS / authorisation | `/m/*` is same-origin for web and Android, so CORS doesn't apply, and no `crossOrigin` attribute is used. `cross-origin-resource-policy: same-site` is harmless on the same origin. Signatures validated (the probe gave 204 in production; the forged-link check gives 403). | VERIFIED (not the cause) |
| 7 | Signed URLs / `MEDIA_CDN_KEY` | The workflow targets `ukgtcungmisthtmknxni`, which is the production project (below). The key was installed in both places at 21:50 with a matching probe. The smoke test's 403 (not 404) shows the Worker has the key. Expiry 1–2 h, at most 6 h, re-signed by the app before expiry. | VERIFIED (key fine) |
| 8 | Database references | Reconciliation below: no corruption, no null-outs, no wrong-row updates. 1 dangling reel poster (bug fixed in code). | VERIFIED |

**Project reference:** `src/lib/supabase.ts`, `.env.production`, every workflow, the Intelligence Worker, and the only
Supabase project this account can reach all use **`ukgtcungmisthtmknxni`** ("Vybe", eu-west-2).
`cywttshtpktsynfopznj` appears nowhere in the repository or the account, so it is not the cause. The workflow's target
is correct. VERIFIED.

**Supabase quota (separate risk, VERIFIED):** cached egress is 4.60 / 5 GB with the grace period over, so Supabase may
answer 402 if the quota is exceeded before 19 Dec. The logs show where it went on 10 Dec: brand promo videos
(32 MB each) served from Supabase about 2.3 GB, plus the copy loop. Both stopped after 16:00 UTC, when the files were
on R2. Since then, Storage GETs are a few signed video reads an hour.

## C. Media preservation

| Store | Contents | State |
|---|---|---|
| Supabase Storage `media` | 160 objects, 241 MB | All present; nothing deleted |
| Supabase Storage `brand` / `brand-draft` / `attachments` | 31 (151 MB) / 4 (34 MB) / 4 (0.7 MB) | All present |
| R2 `vybe-private-media` | 147 recorded objects: 109 copies + 34 direct uploads (media), 4 attachments; brand objects recorded in `brand_objects` | Recorded after a size check. **Object listing is BLOCKED** (the available Cloudflare tool cannot list objects). |
| Cloudflare Stream | 0 videos | Nothing to lose; token refused |

R2-only files (direct uploads since 16:00 UTC 10 Dec, 34 objects) have no Supabase copy by design. They are intact as
far as can be checked (confirmed at upload), but they are unreachable until the edge is fixed or turned off.

## D. Reference reconciliation (all media columns in `public`)

| Reference | Total | In Supabase | In R2 | In Stream | Nowhere |
|---|---|---|---|---|---|
| posts.media_path | 14 | 9 | 11 | 0 | 0 |
| post_media.path | 16 | 10 | 13 | 0 | 0 |
| post_media.display_path | 12 | 9 | 10 | 0 | 0 |
| post_media.poster_path | 4 | 3 | 3 | 0 | **1** |
| profiles avatar / cover | 7 / 5 | 7 / 5 | 7 / 5 | 0 | 0 |
| memories.media_path | 16 | 12 | 11 | 0 | **3** |
| comments audio / video | 2 / 1 | 0 / 0 | 2 / 1 | 0 | 0 |
| messages media / audio | 2 / 2 | 2 / 2 | 0 / 2 | 0 | 0 |
| events cover, orgs avatar | 7, 3 | 7, 3 | 7, 3 | 0 | 0 |

- Nowhere (memories, 3): expired stories (Oct–Nov) whose files were removed by the normal expiry. By design, not loss.
- Nowhere (poster, 1): a reel posted 10 Dec whose upload fell back to R2. `ReelCreate` still named a Stream poster
  (`<path>.jpg`) that can never exist. The video itself is in R2. The row is harmless (the poster just doesn't show) and
  is left unchanged. The code that wrote it is fixed.
- No duplicates, malformed paths, truncated values or wrong media types were found.
- 6 video posts: 3 from 10 Dec are R2-only (broken by the edge); 3 older ones are in Supabase only (not copied to R2
  or Stream) and are still served from Supabase.

## E. Recovery changes (branch `ccr-0a663e9e-zf5o1s`)

| File | Change |
|---|---|
| `worker/index.ts` | Metadata read uses `MEDIA.head(key)` (the documented call) instead of a zero-length ranged `get`. `/m/_probe` now also calls `MEDIA.head`, so a failing bucket read answers 502, not 204. The exception behind a 502 is logged (message only, never the key or signature). |
| `tests/unit/media-edge.test.ts` | The fake R2 now throws on a zero-length range, as real R2 does, and has `head()`. New test: a probe with a broken bucket must not answer 204. The old Worker **fails 4 tests** against the new fake; the fixed one passes. |
| `src/pages/ReelCreate.tsx` | A reel whose upload fell back to R2 gets no poster path instead of a Stream poster path that never exists. |

Not changed: no database rows, secrets, buckets, objects or Stream settings. Nothing was deployed.

**Production steps awaiting approval, in order:**

1. **Immediate mitigation, no deploy (seconds, fully reversible):** run the *Media edge key* workflow with action `off`.
   It deletes only the Supabase secret `MEDIA_CDN_KEY`, so `media-url` returns to direct presigned R2 links, which
   worked from 16:00 to 21:50 UTC on 10 Dec. No Supabase egress impact (R2 serves the bytes). Signed edge links already
   held by apps fail until the app re-signs them; the player re-signs once on error, so most recover on their own, and
   Retry or reopening the app covers the rest.
2. Merge this branch to `main` and deploy the Worker (*Deploy to Cloudflare*).
3. Run *Media edge key* with `on`. The new probe now proves the bucket read before the function switches over.
   (This installs a new key by design; the old one was never used successfully.)

**Rollback:** step 1: run the workflow with `on` (after step 2). Step 2: redeploy the previous commit (the old Worker
is only used when the key is installed). Step 3: run the workflow with `off`.

## F. Test results

| Test | Result |
|---|---|
| Deployed Worker code under workerd, signed link, real R2 object | **502** on GET / ranged GET / HEAD; logged error `range is not satisfiable (10039)`; probe 204 (reproduces the outage) |
| Fixed Worker under workerd, same object | GET 200, `bytes=0-` 206, `bytes=100-199` 206 (100 bytes), HEAD 200, bytes identical to the stored object, forged link 403 |
| Unit suite | 74 files, 1,301 tests passed; typecheck and production build pass |
| Old Worker against the strengthened tests | 4 failures (the regression is now caught) |

**Not tested (BLOCKED):** this session's network cannot reach `vybe.officialdawg25.workers.dev` or
`ukgtcungmisthtmknxni.supabase.co`, and has no device. So there are no live requests against production, no Android
or browser playback of real posts, and no upload test. Production evidence comes from Supabase logs, the database,
the deployed Worker code and GitHub Actions. `media_health` (the app's own counters) is empty, so there is no field
data either. **Recovery may only be declared after** real posts are checked on the web app and the Android app once
step 1 or step 3 is done: a 10 Dec video post, a reel, a profile picture and a voice note.

## G. Production status (now, before approval)

| | Status |
|---|---|
| Images, audio, videos, reels recorded in R2 | **Broken** (edge 502) |
| Older media only in Supabase (3 videos, expired stories) | Working (signed Supabase URLs) |
| Brand media, chat files | Working by design (direct R2), not live-tested |
| Private media | Secure: every link is still signed and access-checked (`media_visible_many`); nothing was made public |
| New uploads | Pictures, sounds and videos reach R2 (last 21:17 UTC 10 Dec); they are then unviewable via the edge. Stream uploads are refused (token) and fall back to R2. |

## H. Remaining risks

1. Supabase cached egress at 92% with the grace period over: if exceeded, Storage and API may answer 402. Keep large
   media off Supabase; consider upgrading before 19 Dec.
2. Cloudflare Stream token refused (403): no adaptive streaming, and the back-fill retries 5 videos every 5 minutes.
   Fix the token (Stream: Edit permission) or turn the back-fill off.
3. 3 older videos exist only in Supabase (not in R2 or Stream). They work, but they cost egress.
4. No production check exercises a real signed media read. A smoke test with a signed request to a known object
   needs the key in GitHub, which is a security trade-off for the owner to decide.
5. The app's `media_health` counters are empty in production, so field failures are invisible. Worth checking why.

## I. Next steps

Urgent: steps 1–3 above, then the live verification in F. Fix the Stream token. Watch Supabase egress until 19 Dec.

Later: a signed synthetic check of one real object every few hours; alerting on 5xx from `/m/*` (Workers
observability is on, and the Worker now logs the error); find out why `media_health` records nothing; copy the
remaining Supabase-only videos to R2.
