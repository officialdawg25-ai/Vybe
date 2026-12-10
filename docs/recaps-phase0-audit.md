# VYBE Recaps: Phase 0 audit

Date: 2026-12-09. Scope: what VYBE already has that Recaps can build on, what is missing, and the architecture. Phase 0 changed nothing; phases 1–8 were then built on branch `claude/recaps-phase0-1796774407` (see §13 for what is built, measured and still blocked).

Status labels:
- **VERIFIED**: read in the repository (code or migration) in this phase.
- **PARTIAL**: exists but does not cover what Recaps needs.
- **INFERRED**: likely true, but not checked against production.
- **PROPOSED**: design for later phases; not built.
- **BLOCKED**: needs the owner or an outside party first.

## 1. Context corrections (brief vs. reality)

| Brief says | Actual | Status |
|---|---|---|
| Cloudflare Pages `vybeaccess.pages.dev` | The app is a static SPA on **Cloudflare Workers Assets**: Worker `vybe`, served at `vybe.officialdawg25.workers.dev` (`wrangler.jsonc`). The native apps load `/app` from that host. | VERIFIED |
| Supabase project `cywttshtpktsynfopznj` | The repo and deploy workflows target `ukgtcungmisthtmknxni`. The brief's ref does not appear anywhere in the repo. | VERIFIED (repo). The owner must confirm which project is live. |
| Branch `foundation/greenfield-v1` | That branch does not exist. Work lands on `main` through `claude/*` branches and PRs. | VERIFIED |
| "Recaps" exists | No recap tables, routes, or functions exist. The only match for "recap" is a label in `src/portals/OrgPortal.tsx`. | VERIFIED |

## 2. Existing building blocks

### Navigation
- **VERIFIED.** Bottom nav (`src/Shell.tsx`): Home, Discover, Watch (`/app/reels`, Clapperboard icon), Friends, Plans, Communities. The Stage item was removed in PR #47. Stage now lives in Watch as the "VYBE STAGE" tab, and `/app/stage` redirects there. The slot Stage used is free.
- **PROPOSED.** Recaps takes that slot at `/app/recaps`. The brief suggests the Clapperboard icon, which Watch already uses. Recommendation: Recaps gets **Clapperboard**, and Watch switches to **Play** (or `MonitorPlay`) so the two don't look alike.

### Events, tickets, and check-in (identity and participation sources)
- **VERIFIED.**
  - `events`: host, start and end times, timezone, `visibility` (public, friends, or invite), capacity, optional `community_id`.
  - `event_rsvps`: one row per (event, user), with status invited, going, maybe, or declined.
  - `is_invited()` is the security-definer helper.
- **VERIFIED.**
  - `tickets`: owner, a 20-character code, status valid, used, or void, and `used_at`.
  - `check_in_ticket(code)` handles single-use check-in (rewritten in migration 28).
  - `ticket_admissions` (migration 43) logs every scan, with direction in or out, gate, session, scanner, and override.
  - `ticket_scans` is used in operations.
- **Fit.** These already give Recaps the states it needs: **registered** (RSVP going or maybe), **invited** (RSVP invited), **ticket holder** (`tickets.status in (valid, used)`), and **checked in** (a `ticket_admissions` row with direction `in`, or `tickets.used_at`). Recaps should **derive** these by query, not copy them. Copies would drift.
- **PARTIAL.** Free events with no tickets have no QR check-in. For those events, "checked in" can only come from a host confirming attendance (see the participants table in §3).

### Memories (closest existing concept)
- **VERIFIED.** `memories` (migration 11) are 24-hour **stories**: photo, video, or text; visibility public or friends; an optional `highlight` flag. RLS goes through `can_view_memory()`.
- **Fit.** These are personal ephemeral stories with no link to an event. They are **not** the Recaps "memory archive". Recaps will not reuse or change this table. A user may later choose to post a recap highlight as a story.

### Media pipeline
- **VERIFIED.** `uploadMedia` sends **videos to Cloudflare Stream** (`stream_videos`: uid, status, HLS URL, MP4 flag, duration) and **images to R2** (`media_objects`: path is `<owner uuid>/<file>`; only jpeg, png, webp, or gif; sha256). Reads go through the `media-url` signer (batched, short-lived URLs), so private media is never served from a public URL.
- **VERIFIED.**
  - `media_assets` (migration 20) is the org and creator library: kind, mime, bytes, dimensions, duration, and `thumb_path`.
  - `media-process`, `media-move`, `r2-media`, and `stream-video` are Edge Functions.
  - The `vybe-media-move` cron runs every 5 minutes.
  - Media health telemetry was added in migration 56.
- **PARTIAL for Recaps.**
  - The path rule `<owner>/<file>` is per user. Recap contributions must stay owned by the contributor, because erasure and consent attach to that person. They are **referenced** from a recap; they are never copied into a shared folder.
  - Audio-only uploads and HEIC are not accepted image types.
  - The pipeline has no render or export step.

### Social graph
- **VERIFIED.** `friendships` (pending or accepted, `are_friends()`) and `community_members` (owner, admin, moderator, or member; active or pending) supply the Friends and Communities integration points.

### Notifications
- **VERIFIED.** `notifications` has a `type` check list, `dedupe_key`, and a unique (user, dedupe_key) constraint. That dedupe key is the hook for **batching**: one row per (recap, day, kind) is updated in place instead of inserting one row per upload.
- **BLOCKED.** Native push needs a Firebase project. This is still outstanding from earlier phases.

### Payments and plans
- **VERIFIED.**
  - Once-off checkout runs through PayFast and Ozow (`pay-start`, `payfast-itn`, `ozow-notify`). The ITN or notify callback is the only proof of payment.
  - Order kinds: ticket, badge, sponsor, booking, stage.
  - `plans` (migration 47) has id, name, description, audience, `price_cents`, active, sort, and features. It already holds `creator_free`, plus `creator_pro` and `creator_studio` (both inactive).
  - `subscriptions` exists, but **nothing writes to it**, and there is no recurring billing.
- **Owner decisions (recorded 2026-12-08):** store billing for VYBE+ inside the native apps; prepaid VYBE+ at 30 days for R39.99 or 365 days for R399.99; fixed-price REACH packages.
- **Implication for Studio tiers.** "R49/R99/R199 per month" can only be offered as **prepaid periods**, like VYBE+, until a recurring provider exists. Inside the native apps, these are digital goods, so **store billing applies** (BLOCKED on Play Console and App Store products). Web checkout must stay hidden in the native apps until then.

### Jobs, retention, and moderation
- **VERIFIED.**
  - `pg_cron` jobs: expire orders, release refunds, reconcile, email, `retention_apply`, seat holds, media-move.
  - `retention_policies` (migration 44) has `period`, `action` (delete, anonymise, or keep), and `approved`/`enforceable` flags. Nothing is deleted until a policy is approved.
- **VERIFIED.** `reports.entity_type` covers profile, post, comment, message, community, event, stream, event_review, and opportunity. Recaps would add `recap` and `recap_asset`.

### AI
- **VERIFIED.** No AI provider is wired in (no SDK calls or keys in the functions).
- **BLOCKED.** AI assist needs a provider key that the owner adds as a function secret.

## 3. Proposed data model (PROPOSED)

All tables have RLS on, with reads through invoker RPCs and writes through security-definer RPCs (the pattern used by Opportunities).

| Concept | Table | Key points |
|---|---|---|
| Experience | `experiences` | `id uuid` is the permanent Experience ID; `short_code` is a unique public slug. `source` is event, community, or manual. At most one experience per event (`unique(event_id)`). Other columns: `title`, `starts_at`/`ends_at`, `visibility` (private, participants, or public), `state` (upcoming, happening, collecting, production, published, preserved), `owner`. Separate experiences never share assets. |
| Participant | `experience_members` | (experience, user), `role` (creator, producer, contributor, viewer), `via` (rsvp, ticket, checkin, invite, request, manual), `status` (invited, requested, active, removed, left), and `consent_at`. Derived states (registered, ticket holder, checked in) are computed live by a view and never stored. |
| Recap | `recaps` | Belongs to one experience, which may have several recaps: the official one plus personal cuts. Columns: `owner`, `kind` (official or personal), `mode` (live, async, or contention), `status`, `cover_asset`, and `published_version`. |
| Chapter | `recap_chapters` | Ordered, with an optional Story Director `prompt`, `opens_at`/`closes_at`. |
| Media asset | `recap_assets` | A **reference** to the contributor's own `media_objects` path or `stream_videos` uid, never a copy. Columns: contributor, `captured_at` (from metadata or upload time), `chapter_id`, `status` (submitted, accepted, hidden, or removed_by_owner), and `include` (the creator's decision). |
| Contention | `recap_votes`, `recap_suggestions` | Votes and suggestions on assets or chapter order. The creator applies them; nothing is applied automatically. |
| Production | `recap_jobs` | `idempotency_key unique` and `kind` (thumbs, transcode, ai_tags, assemble, or export). Status runs queued → running → done or failed, with an attempt count. Also `cost_units` and a nullable `cost_cents` that is **only filled from a provider-reported number**. |
| Version | `recap_versions` | An immutable published snapshot: the ordered asset list and render outputs. "Preserved" means frozen and still viewable. |
| Contributor directory | `recap_contributors_page(recap, cursor, limit)` RPC | Keyset pagination. The card label "Alex · Sam · Jordan · +97" comes from `count(*)` plus the first three names allowed by the viewer's friend and privacy rules. |
| Entitlements | rows in `plans` (`audience = 'studio'`) + `entitlements` | Studio tiers are **rows** (price, limits as `jsonb`: storage GB, AI credits, export quality, collaborators). No prices in code. `entitlements` (user or org, plan, `starts_at`, `ends_at`, `source` order/store/grant) is written only by the payment callback or a store-receipt check. |

Lifecycle `state` changes come only from server functions or cron, so the UI shows the real backend state:
- **Upcoming → Happening** at `starts_at`.
- **Happening → Collecting** at `ends_at`.
- **Collecting → Production** when the creator starts production.
- **Production → Published** on approval.
- **Published → Preserved** after the retention period or on the creator's choice.

## 4. Media lifecycle (PROPOSED)

1. A contributor uploads through the existing `uploadMedia`. Originals go to R2 (images) or Stream (video), under the contributor's own path.
2. `recap_add_asset` records a reference and enqueues one idempotent `thumbs` job. The job is keyed by asset id, so a retry does nothing twice.
3. Uploads never trigger a full render. Assembly runs only when the creator presses Produce (and in at most one live draft preview, rate-limited).
4. The edit is stored as an ordered asset list (an EDL). The "recap" plays as a playlist of existing HLS and images. A single exported MP4 is an **optional** paid export.
5. On removal or account erasure, the reference is hidden in every recap and every version, and the original follows the existing media deletion path. Published versions show "removed by contributor".
6. Retention: drafts and unaccepted submissions get a `retention_policies` row (category `recap_drafts`), which is enforced only after owner approval.

## 5. Permission model (PROPOSED)

| Action | Who |
|---|---|
| See an experience exists | Visibility public, or a member, or the event host |
| Contribute | Active member with role contributor or above, and recorded consent |
| Accept, hide, or reorder assets; set chapters; produce; publish | Creator and producers |
| Vote or suggest (contention mode) | Contributors |
| View a published recap | Per recap visibility: participants only by default, or public |
| Remove own contribution | Always the contributor, even after publishing (memories are never held hostage) |
| Moderate | Admins, through `reports` |

- Private media is served only through `media-url` signed URLs, after a membership check in the signer.
- Edge caching is limited to public, published versions. Cache keys include the version id, and private assets never get cacheable URLs.

## 6. Cost control (PROPOSED)

- **Tiered AI.** First cheap metadata (EXIF time, duration, Stream thumbnails); then optional AI tagging and ordering; human approval always.
- **Quotas.** Each AI and export job is checked against the entitlement before it is queued.
- **Telemetry.** `recap_jobs` records units such as seconds transcoded, tokens, or bytes. `cost_cents` is filled only from provider usage figures and is never estimated in the UI.
- **Batching.** Notifications use the existing `dedupe_key`. Thumbnail jobs are debounced by cron, not queued per request.
- **Storage.** Originals are kept once per contributor, recaps hold references, and there are no duplicate copies.

## 7. Studio tiers (PROPOSED)

The brief's prices are seeded as **inactive** `plans` rows:
- Participant (included)
- Starter (R49)
- Plus (R99)
- Pro (R199)
- Organiser (custom, by contact)

Activating any tier needs explicit owner approval. Each is sold as a prepaid 30-day period through existing checkout on the web. In the native apps, it is BLOCKED until store products exist. The free tier always lets people contribute, view, download their own originals, and keep published recaps.

## 8. Integrations (PROPOSED)

- **Events:** "Open experience" on event pages.
- **Communities:** a community experience.
- **Friends:** contributor names follow friend privacy.
- **Discover:** public published recaps.
- **Profiles:** a "Recaps" tab.
- **Live/Stage:** a broadcast can be attached as a source.
- **Reels:** "Share a clip to Reels" only through an explicit user action.

## 9. Scale tests (PROPOSED)

PGlite DB tests and a browser harness will seed 5, 100, 500, and 1,000 contributors on one recap. They will report the measured RPC times and payload sizes for the contributor directory, the timeline page, and the state changes. Only measured numbers will be reported.

## 10. Legal

POPIA: a recap processes other people's images. The plan includes per-contributor consent, the right to remove one's own media, private-by-default visibility, and no face recognition. This is **not** a compliance claim. A qualified reviewer must check it before launch (BLOCKED).

## 11. Deployment plan (phases)

| Phase | Content | Needs |
|---|---|---|
| 1 | Experience identity: `experiences`, `experience_members`, derived participation view, RPCs, Recaps nav slot (empty states only) | Approval; owner runs the DB update |
| 2 | Contribution: `recap_assets` by reference, upload from the existing pipeline, timeline | — |
| 3 | Studio: chapters, Story Director, accept/hide/reorder, contention votes | — |
| 4 | Lifecycle cron and batched notifications | Firebase for push (optional) |
| 5 | Production: EDL playback, versions, publish/preserve | — |
| 6 | Entitlements and Studio tiers (inactive rows; web prepaid) | Owner approval to activate; store products for native |
| 7 | AI assist (tiered, quota-checked) | AI provider key |
| 8 | Scale tests, admin tools, commercial reporting | — |

Each phase ships as one PR with DB, unit, and browser tests, plus a numbered manual DB update. The owner runs "Apply database update" before deploying.

## 12. Open owner actions

1. Confirm the live Supabase project (`ukgtcungmisthtmknxni` vs. the brief's `cywttshtpktsynfopznj`).
2. Run pending DB update 62 (Opportunities), and update 61 if it is still wanted.
3. Create Play Console and App Store products for VYBE+ (30d, 365d) and, later, Studio.
4. Set up Firebase for push; add an AI provider key when Phase 7 is approved.
5. Get a legal review of the Recaps consent and retention terms.

## 13. Implementation status (phases 1–8)

Built in migration 59 (`supabase/migrations/20261217000059_recaps.sql`, packaged as manual **update 63**, not yet run on production), `src/lib/recaps.ts`, `src/pages/Recaps.tsx`, `src/pages/admin/Recaps.tsx`, `src/components/EventRecap.tsx`.

| Phase | Status | What exists |
|---|---|---|
| 1 Experience identity | BUILT | `experiences` (permanent id + 10-character short code; at most one per event), `experience_members` (role, how they joined, status, consent time). Registered / ticket holder / checked in / community member are read live by `experience_signals()`, never copied. Recaps tab in the bottom navigation where Stage was (clapperboard; Watch now uses a play icon). |
| 2 Contribution | BUILT | `recap_assets` reference the contributor's own upload (existing R2 / Stream pipeline; the path must start with their id and the file must exist). Timeline paged by capture time. Recap media is signed only for people allowed to see it (`media_visible_many`) and counts as in use, so storage cleanup can't delete it (`media_in_use`). |
| 3 Studio | BUILT | Chapters with Story Director prompts, accept / hide / move / caption, cover from accepted media, roles (creator, producer, contributor, viewer), invites, join requests. Modes: live (appears at once), collect-then-curate, creative contention (votes and suggestions; the creator decides, nothing applies itself). |
| 4 Lifecycle and notifications | BUILT | `recaps_tick()` moves upcoming → happening → collecting by time (pg_cron every 5 minutes); production / published / preserved only by the creator or producers. In-app notifications batched by dedupe key (one "new contributions" notice per recap per hour per manager). Push: BLOCKED on Firebase. |
| 5 Production | BUILT | `recap_publish` makes an immutable, numbered version from accepted media in chapter order; publishing the same edit twice returns the same version (idempotency key). The player plays the version as a sequence of the existing images and HLS videos (no render on upload, no new video files). Removing your media takes it out of every version. |
| 6 Studio tiers | BUILT (paid tiers off) | Tiers are `plans` rows (`audience = 'studio'`) with limits as JSON: Participant (free, on), Starter R49, Plus R99, Pro R199, Organiser (priced on request), all paid tiers **off**. Limits enforced in the database (open recaps, items per recap, people per recap). `studio_entitlements` written only by admin grants for now. Purchase: BLOCKED — needs owner approval, a Studio order kind in the existing checkout for the web, and store products for the native apps. |
| 7 AI assist | BLOCKED (no provider key) | "Arrange by time" (no AI) is built and recorded as a job. `recap_jobs` has the kinds, measured units and a provider-reported cost column ready; the Studio says plainly that AI assist is not set up. |
| 8 Scale, admin, reporting | BUILT | Admin → Recaps: real totals by state, source, status, plans in force, jobs (provider cost shows "none" until a provider reports one), hide / unhide, edit tier prices and limits, grant a tier (all audited). Reports can point at a recap or a recap item. |

**Measured scale** (DB test, PGlite in-process — a single-process test database, not production, so treat as relative): milliseconds per call.

| Contributors | Directory page (50) | Next page | Experience card | Timeline page (60) | Publish | Read version |
|---|---|---|---|---|---|---|
| 5 | 1 | – | 3 | 3 | 3 | 2 |
| 100 | 5 | 4 | 7 | 7 | 13 | 7 |
| 500 | 12 | 14 | 27 | 24 | 57 | 33 |
| 1,000 | 20 | 20 | 39 | 29 | 109 | 63 |

**Tests:** 13 DB tests for migration 59 plus 1 for the packaged update (all 467 DB tests pass), 7 unit tests (`tests/unit/recaps.test.ts`), 47 browser checks (`scripts/recaps-check.mjs`). Full suite: 850 tests pass.

**Integrations:** event page ("Start a recap" for organisers, "Open / Watch the recap" for everyone who can see it), Discover shortcut to public recaps, notifications open the recap, Friends (invite friends), profile links from the people directory.

**Still needed from the owner:** run update 62, then update 63 ("Apply database update"); approve if and when paid Studio tiers go on sale; Play Console / App Store products; Firebase for push; an AI provider key for Phase 7; legal review of consent and retention wording.


## 14. Live / Stage as a source, and clips to Reels (migration 60, update 64)

- **VERIFIED (tests):** the host of a Live or Stage that has happened can make a recap of it ("A live or Stage you hosted" in New recap, "Make a recap" on the ended stream and on the Stage page). One recap per stream.
- **Who can join without asking** is read from the stream every time: people the host brought on stage, Stage pass holders, and anyone whose join is still in `live_access_log` (it keeps about two days, so after that viewers who were not guests or pass holders ask to join instead). They join as "Was at the live".
- **Nothing is recorded from the stream.** VYBE has no LiveKit recording (egress) set up; contributors add their own clips and photos. Recording needs approval (LiveKit egress and storage cost money) and consent prompts in the live room.
- **Share to Reels:** a contributor can post one of their own recap videos as a reel from their account, once per clip, choosing Everyone or Friends. Someone else's clip can never be posted (their consent covers the recap only); a database trigger checks this even for direct inserts. Removing the clip from the recap leaves the reel, and deleting the reel leaves the recap. Only Stream videos qualify, because the Reels player plays Stream.
- **Tests:** 6 DB tests for migration 60 plus 1 for update 64; 2 unit tests; 9 browser checks.
- **Owner action:** run update 64 after 62 and 63.
