# VYBE — Life is better together.

Discover what moves you. Find your people. Make it happen.

A social experience platform: discovery feed, friends, plans (events + RSVPs), communities, messaging and notifications.

## Stack

| Concern | Choice |
| --- | --- |
| UI | React 18 + TypeScript + Vite, React Router (route-level code splitting), Lucide icons, Inter |
| Backend | Supabase: Postgres + Row Level Security, Auth, Realtime, Storage |
| Hosting | Cloudflare Workers static assets (`wrangler.jsonc`, SPA fallback) |

There is no custom API server: the browser talks to Supabase with the **anon** key, and **Row Level Security is the
security boundary**. Route guards in the UI are UX only.

## Setup

```bash
npm install
cp .env.example .env     # add VITE_SUPABASE_PUBLISHABLE_KEY (or legacy VITE_SUPABASE_ANON_KEY); never a secret/service-role key
npm run dev
```

Without those variables the app builds and renders, and shows a "not connected" notice instead of making requests.

### Database

Apply `supabase/migrations/*.sql` in order (SQL editor or `supabase db push`). `20261019000004_brand_hero.sql` (also `supabase/manual/18-F-brand-hero.sql`) adds the admin-managed authentication hero and must be applied for Brand & Experience to work; until it is, sign-in shows the built-in default hero. If the SQL editor chokes on large pastes, run the small
pieces in `supabase/sql-chunks/` one at a time instead (same content, 01 → 23; every statement is re-runnable;
regenerate with `node scripts/split-sql.mjs`). `SQL_SOURCE=chunks npm test` runs the database suite against the chunks. They are additive (no drops), but
**back up first and review before running against a database that already holds data**: this repository was empty
when they were written and the existing project's schema could not be inspected.

Then in Supabase Auth settings:

- Set Site URL to your production origin (currently `https://vybe.officialdawg25.workers.dev`) and add `<origin>/signin`
  and `<origin>/reset` (or `<origin>/*`) to Redirect URLs. Remove stale entries for old hosts.
  Confirmation and reset emails use `window.location.origin`, so they follow whichever origin served the page.
- Grant staff access only via SQL:
  `insert into public.staff (user_id, role) values ('<uuid>', 'moderator');` (moderation) or `'admin'` (moderation **and** Brand & Experience).
  Clients cannot read or write `staff`.

### Deploy

```bash
npm run deploy    # build + wrangler deploy -> existing "vybe" Worker (requires CLOUDFLARE_API_TOKEN)
```

Cloudflare Workers Builds (git integration): Build command `npm run build`, Deploy command `npx wrangler deploy`,
and set `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` under **Build variables** (Vite inlines them at build time).


## Architecture

- **One social graph**: `friendships` (pending → accepted); blocks in `blocks`. Visibility helpers
  (`can_view_post`, `can_view_event`, `are_friends`, `is_blocked`, `community_role`) are `SECURITY DEFINER` with an
  empty `search_path`, and are the only place visibility rules live.
- **Posts**: `public | friends | community`; cursor pagination on `created_at`; counts via aggregate embeds (no stored counters).
- **Plans**: UTC instant + IANA zone; capacity enforced in a trigger with a row lock; invite-only plans are invisible until invited.
  Prices and ticket links are informational. **VYBE does not process payments.**
- **Communities**: public/private; roles owner/admin/moderator/member; join requests. Private community content is member-only
  (name and description are listed so people can request to join).
- **Messaging**: conversations are created only through the `start_dm` / `start_group` RPCs (block and DM-policy checks);
  idempotent sends via `client_id`; Realtime plus refetch on reconnect. Not end-to-end encrypted.
- **Notifications**: written only by triggers, deduplicated by `(user_id, dedupe_key)`; clients may only set `read_at`.
- **Media**: private `media` bucket; objects are readable only by their owner or when a visible post/profile/event/community
  references the path; MIME and size limits enforced by the bucket; signed URLs in the client.
- **Safety**: reports (`submitted → reviewing → actioned/dismissed/escalated`), staff-only review with an automatic audit log,
  insert throttles on posts/comments/messages, account-deletion RPC, data export.
- **Organizations**: separate identity from members; consent-based membership (invite → accept); owner/admin/editor roles;
  events can be hosted as an organization. `verified_at` is settable only with the service role.
- **Entitlements (no payments)**: `plans`, `subscriptions` and a webhook-idempotency ledger exist, but are writable only by a
  server using the service role after verifying a provider webhook. `has_feature()` is the server-side check for gated features.
  **No payment provider is integrated.**
- **Live**: streams can be scheduled, listed and reported. Going live/watching needs a token-minting server for the provider
  (LiveKit) which is **not** part of this repo; `src/lib/streaming.ts` is the adapter boundary. Clients cannot set a stream to `live`.
- **Moderation**: `/app/admin` for staff only. Staff see only the reported item through an audited RPC
  (`staff_report_context`) and can remove content through `staff_remove_content`; there is no blanket table access.
- **i18n-ready**: message catalogue in `src/lib/i18n.ts`, `Intl` formatting for dates, money and time zones.

## Brand, entrance and navigation

- **Wordmark**: `src/brand/logoPaths.ts` holds vector paths *traced from the supplied wordmark raster* (`scripts/trace-logo.py`);
  `src/brand/Logo.tsx` renders them (`Wordmark`, `VMark`; tones `brand` | `light` | `dark`). The official purple is the `--logo` token.
  This is a faithful trace, **not the designer's original vector**. Replace `logoPaths.ts` if an official SVG is supplied.
- **Entrance animation** (`src/brand/Splash.tsx`, CSS in `styles.css`): V is drawn → slides left → Y‑B‑E slide in and are drawn →
  one soft pulse → fade. It overlays the app (nothing waits on it), plays only on `/`, once per session (short on later visits,
  skipped for returning signed-in users), has no Skip button (Esc still ends it) and falls back to a static wordmark under `prefers-reduced-motion`.
- **Authentication hero**: stored in `site_settings` (`auth_hero`: `draft` + `published`). Admins edit it under
  *Admin portal (/admin) → Brand & Experience* (upload image/video → preview desktop/mobile → save draft → publish). Uploads go to the private
  `brand-draft` bucket; publishing copies them to the public-read `brand` bucket and the `publish_auth_hero()` RPC refuses unless
  the files are there, so a failed publish never replaces the last good hero. All writes are admin-only RPCs; signed-out visitors can
  only call `get_auth_hero()`, which returns the published copy. The same hero feeds the sign-in/registration pages and the landing hero.
- **Home vs Discover**: `/app` is **Home** (you, your accepted friends and your communities only: `src/lib/feeds.ts#homeFilter`, saved posts, your plans).
  `/app/discover` is **Discover** (public plans, public communities you haven't joined, people you aren't connected to, public posts
  from outside your circle; ranked by shared interests or recency, never by invented popularity). Both read under RLS.

## Instagram-style posts, profiles and chat

- **Post card** (`PostCard.tsx`, `PostMedia.tsx`): header with avatar, verified tick, music subline, Follow and menu; full-bleed media at its
  original proportions (swipe carousel with counter/dots, double-tap to like, videos autoplay muted in view); like / comment / share counts and
  bookmark; the caption is written **below** the media, then comment count and date.
- **Original quality**: `uploadMedia` sends the file you picked untouched (no resize or re-encode; 25 MB images / 50 MB videos).
  Only avatars and covers are cropped, at high output sizes.
- **Profile** (`ProfilePage.tsx`): top bar with @handle, story ring avatar (real memories), posts / followers / following, bio, link,
  “Followed by …”, wide Follow / Follow back + Message (or Edit profile + Share profile), highlights, icon tabs, and a media grid with like counts.
- **People** (`/app/people`): suggestions from `people_suggestions()` (Follow back, mutuals, shared interests); a shared follow store keeps buttons in sync.
- **Messages**: inbox with search and “Accounts to follow”; chat with profile intro and photo / video / voice attachments
  (`messages.media_*`, RLS-checked in migration 11). Calls are not implemented, so there are no call buttons.

## Accounts per tab, chat files, calls, voice notes, device songs

- **Different accounts in different tabs** (`src/lib/slot.ts`): every tab has an account slot with its own session storage key, so two
  accounts can be signed in side by side. *Account menu → Use another account in a new tab* opens `/signin?account=new`. The first slot
  keeps Supabase's default key, so existing sessions are untouched; a brand-new tab opens as the account used last on that device.
- **Chat**: the camera button opens an in-app camera (photo or video; falls back to the phone's camera picker); **+** attaches any file
  (private `attachments` bucket, up to 200 MB, programs and scripts refused by name in both the app and storage policy); header buttons start
  **voice or video calls** (1:1). The chat icon shows the unread count (`unread_messages()`, polled with jitter — not a realtime
  subscription per user, which would not scale).
- **Calls** run over LiveKit. `start_call` / `respond_call` / `end_call` / `call_token_gate` live in Postgres; the existing `livekit-token`
  function mints a two-person token for `{call_id}`; the callee hears the ring through a Realtime subscription filtered to their own rows.
  Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` as Edge Function secrets (same ones live streams use). Without them the call
  screen says calls are not set up.
- **Voice notes have no time limit** (comments, chat, memory replies): speech-tuned microphone (mono 48 kHz, echo cancel, noise
  suppression, auto gain), Opus ~96 kbps, pause/resume, seek bar and 1×/1.5×/2× playback. The only ceiling is the file size your storage
  accepts (a note stops itself at 48 MB, about 70 minutes); raise Supabase → Storage → Settings → upload limit for longer ones.
- **Songs from the device**: Discover music and the post composer can attach an audio file (MP3, M4A, AAC, WAV, OGG, FLAC, OPUS ≤ 50 MB)
  stored in the member's media folder (`posts.music_path`) and playable from the post card. Members are asked to share only music they hold
  the rights to.
- **Avatars never get stuck on letters**: signed URLs retry with backoff, re-sign before they expire, re-sign on a failed load and on
  focus/online; the initial is only a placeholder underneath the picture.
- **Creating things is step by step** (`components/Wizard.tsx`): plans/events and communities are phased flows with a review step; long
  lists (topics, filters, interests) sit in collapsible sections (`components/Collapse.tsx`).

### About "millions online at once"

No app code can promise that by itself; it comes from the platform plan plus code that avoids per-user work. The front end is static files on
Cloudflare (scales horizontally). Supabase limits are set by the plan: database compute and connections, **Realtime concurrent
connections and messages per second**, and storage egress. This app keeps those low (no table-wide realtime listeners; inbox/call
subscriptions are filtered to the member's own rows; counts are capped; feeds use keyset pagination), but you must size the Supabase plan
(and add read replicas / a connection pooler) for the traffic you expect, and load-test before a large launch.

## Secure chat (end-to-end encrypted)

One-to-one chats are end-to-end encrypted: text, photos, videos, files and voice notes are encrypted in the browser, and the server only stores
ciphertext, public keys and a passphrase-encrypted key backup. VYBE (and anyone with database access) cannot read them.

- **Keys** (`src/lib/e2ee.ts`, WebCrypto only): an ECDH P-256 identity per member. The private key lives in this device's IndexedDB as a
  **non-extractable** key. The conversation key is `HKDF(ECDH(my private, their public))` bound to the conversation and both user ids;
  messages are AES-256-GCM with a fresh IV and the conversation + sender authenticated (AAD), so ciphertext cannot be moved or re-attributed.
  Attachments get a fresh random key each; that key travels inside the encrypted message. Tests: `tests/unit/e2ee.test.ts`.
- **Backups**: the private key is uploaded only encrypted — (1) with the member's chat passphrase (PBKDF2-SHA-256, 600 000 rounds → AES-GCM)
  and (2) with a one-time **recovery key** (160 random bits, shown once, never stored in readable form). Either restores history on a new
  phone; changing the passphrase or the recovery key needs the current passphrase.
- **Forgotten both?** Strict mode: start over (new keys; older messages stay locked). Opt-in **VYBE-assisted recovery**
  (`chat-recovery` Edge Function, secret `CHAT_ESCROW_SECRET`): a sealed copy of the key lives in a table no browser role can read; release
  needs the account password again, a **72-hour waiting period** (`RECOVERY_DELAY_HOURS`), and can be cancelled from any device
  (“This wasn't me”); every step is logged in the member's *Chat security* page and raises an in-app alert; five wrong passwords lock the
  endpoint for an hour and requests are capped at 3 a month; the stored key is checked against the member's published key before it is
  sealed and again before it is released. **Trade-off, stated plainly:** anyone who obtains both the database and `CHAT_ESCROW_SECRET` could
  open an opted-in member's key, so those members have recoverable — not strictly end-to-end — chats. It is off by default.
- **Hardening**: keys change only through audited, rate-limited functions (`publish_chat_key`, `update_chat_backups`) that alert the owner;
  re-keying wipes the old escrow copy and cancels any recovery in progress; the server refuses plain messages in encrypted groups and plain
  attachments in encrypted messages; production pages ship a Content-Security-Policy and other security headers (`public/_headers`, verified by
  `scripts/csp-check.mjs`).
- **Groups are end-to-end encrypted** (`src/lib/groupKeys.ts`): each group has a random key per *epoch*, delivered to every member sealed for
  their own public key (`conversation_keys`); any member who holds it hands it to newcomers, and a bad copy can be dropped and redelivered.
  New groups start encrypted when the creator has secure chat on; existing groups can be upgraded by any member. Members without secure chat
  see the group as “waiting for the key”. Group messages bind the epoch and sender into the authenticated data. Limit: any member holding the
  key could technically forge another member's name in the ciphertext envelope (the server's row-level security stops this through the app,
  but not a compromised server) — per-member signing is a possible later step. No member-removal UI exists yet; when it does, it must start a
  new epoch so removed members get no future keys.
- **Tables** (migration 13): `chat_keys` (public key; readable by the owner and people they share a conversation with),
  `chat_key_backups` (owner only), `messages.e2ee` (body must be `e2ee1.…` ciphertext). Encrypted attachments live in the private
  `attachments` bucket as `.enc` blobs with no readable name, type or key.
- **Security codes**: each thread shows a code both people can compare; a contact's key change is flagged and sending pauses until the member
  reviews it. A malicious server could substitute a key before the first message, so verifying the code is what rules that out.
- **Calls** are end-to-end encrypted with LiveKit's frame encryption (key derived from the same identities, per call) when both people have
  secure chat on and the browser supports insertable streams; otherwise they are encrypted in transit only, and the call screen shows which.
- **Not hidden**: who talks to whom, when, message sizes, attachment sizes. If the other person has not turned secure chat on, a one-to-one
  chat goes the ordinary way and says so.
- **Moderation**: encrypted messages cannot be read by staff, so reports can only include what the reporter chooses to share.

## Onboarding, events, tickets, themes, sounds, voice notes

- **Migrations 5 and 6** (`supabase/manual/run-in-order-2/`) add voice-note comments, onboarding data (`profile_private` for birth date and
  consent; city-level location on profiles), `events.city/lat/lng/venue/address`, `events_near()`, lineups, organization (page) posts,
  and ticketing (`ticket_types`, `orders`, `tickets`, `create_order`, `fulfill_order`, `check_in_ticket`, `transfer_ticket`). The app degrades
  gracefully (no crash) until they are applied.
- **Server logic = Supabase Edge Functions** (`supabase/functions/`, see its README for secrets, webhooks and deploy). Payments (PayFast / Ozow),
  refunds, LiveKit tokens and webhooks, and encrypted payout accounts all live there; the Cloudflare Worker serves static assets only.
  **Migrations 7 and 8** (`supabase/manual/run-in-order-3/`) add live-stream access rules and the finance layer.
- **Live streaming (LiveKit)**: `/app/live/:id` watches, `/app/live/:id/host` broadcasts. Access (public / friends / ticket holders / bans / blocks) is
  decided in Postgres (`live_token_gate`, run as the viewer), the token is minted by `livekit-token`, stream state is driven by LiveKit's signed webhook.
  Chat and hearts use LiveKit data messages (not stored). Recording/replay and moderation beyond remove-viewer are not built.
- **Money**: append-only ledger, VAT-aware receipts/tax invoices, refunds (self-service window, organizer approval, whole-event cancellation),
  admin-recorded chargebacks (neither gateway sends them), settlement hold, payout requests with admin approval and an audit trail.
  PayFast card refunds go through PayFast's API; EFT and Ozow refunds are completed by an admin. **Payout transfers themselves are made by a person** (EFT)
  and then recorded; there is no bank-payment integration. Have an accountant review the VAT treatment before enabling it.
- **Home billboard** (the screen between the header and the composer): trending plans near the member play first (formula in `trending_events()`:
  3 × tickets sold + 2 × new "going" in the last 7 days + 0.5 × total going + 5 if within 14 days; padded with the soonest plans so it is never empty),
  interleaved with admin-managed **sponsored slides** (`/admin/promos`: image/video, link, dates, city, priority, status, per-slide views and clicks).
  Sized from the viewport, pauses on hover/touch and for reduced motion, plays a soft stinger per slide (members can mute it; video audio starts only after
  a tap). Views/clicks are counted once per member per day. **Migration 9** (`supabase/manual/run-in-order-4/`) adds it; without it Home simply hides the billboard.
- **Create post, memories, music, profiles, VYBE Verified** (migration 11 = `supabase/manual/run-in-order-6/`):
  - **Create post** (`/app/create`, full screen): text, up to 10 photos/videos (gallery, camera, record a video), feeling or activity, place (cities; venues
    when maps are on), a song and up to 10 tagged friends. Stored in dedicated columns/tables (`posts.feeling/place_*/music_*`, `post_media`, `post_tags`);
    tagged people are notified and can remove the tag. Posts render galleries (swipeable viewer), "feeling · place · with …" and a song card.
  - **Memories** (24-hour, public or friends): stacked rail on Home — Share a memory, Discover music (artist suggestions fade in sequence), Plans near you,
    My tickets, then people with live memories. Each card has its own route (`/app/memories/new`, `/app/music`, `/app/discover?mode=events`, `/app/tickets`,
    `/app/memories/:author`). Viewer: progress bars, tap/hold/swipe, replies by text or voice note (private to the owner, respecting their message
    setting), six reactions; owners see views, reactions and replies, can highlight or delete. Archive and highlights live in profile settings.
  - **Music library** is curated by admins (`/admin/music`) — VYBE does not scrape or stream a licensed catalogue. Members can also type "song – artist" with an optional https link.
  - **Profiles**: cover photo, handle, counts (followers/following obey the owner's setting), Share a memory / Edit profile, All · Photos · Shots, a Details card and
    Interests. **Edit profile** covers about, personal details, work, education, hobbies, interests, travel, links and contact — each section with its own
    audience (public / friends / only me), enforced by `get_profile_details()`. **Profile settings**: follow settings, highlights, archive, view as, manage posts,
    review tags, privacy center, VYBE Verified, share profile.
  - **VYBE Verified** is a *paid, time-limited badge* (not identity verification): the browser sends a plan id, the server prices it (`verification_plans`,
    editable in `/admin/verification`; seeded R49/month and R499/year are placeholders), pays through the existing PayFast/Ozow functions and only the signed
    payment webhook (`fulfill_badge_order`) extends `profiles.verified_until`. Renewing adds time. Admins can grant/remove. No automatic renewal or refunds are built;
    have an accountant review VAT and the terms before charging real money.
- **Discover** (`/app/discover`, migration 10 = `supabase/manual/run-in-order-5/`): *Explore:* For you · Concerts & shows · Events · Artists & venues ·
  Communities · Live events, with All locations / a chosen place / Near me. Everything is server-filtered and paginated by `discover_events()` (public,
  active, upcoming, `can_view_event()`-gated; ordered by time or distance, never by engagement), `discover_orgs()` (ordered by "has something coming up",
  not follower count) and `discover_live()` (only broadcasts attached to a visible event; a scheduled stream is never labelled LIVE; individual live streams
  stay on Home/Live). Categories are admin-editable (`/admin/discover`). **Follow** artists/venues/organisers (organisations) and people via `follows`;
  communities are followed by joining. **Interested** = RSVP `maybe`, **Going** = `going`, **Saved** = `event_saves` (three different things; none is a ticket).
  Each RSVP has its own visibility (friends by default / everyone / only me and the host) enforced by RLS and by `event_social()`.
  Publishing a public event notifies followers (and members of its community) once; cancellations/material changes notify attendees once; an event
  broadcast going live notifies attendees/followers (ticket holders only for ticketed streams). All through one `notify_many()` with dedupe keys and the
  member's `notif_prefs`. Event pages have an artwork hero, a guide card, calendar download (.ics), directions, and (with the key) a map and travel times.
  Draft/Publish for events; online/hybrid events keep their link private to people going.
  **Not built / honest limits:** no external event provider is integrated (their terms, licensing and attribution have to be checked per provider first;
  the schema reserves `source`/`source_name`/`source_url`, writable by servers only); fan-out is capped at 5000 recipients inline and should move to a queue
  for larger audiences; search is `ILIKE` over a filtered, paginated set (add `pg_trgm`/FTS when volume needs it); no verification workflow beyond staff-set
  `verified_at`; push/email delivery is not implemented (in-app notifications only).
- **Home** (`/app`) = everything you may see (RLS decides), with Friends / Pages / Plans / Saved tabs. **Discover** (`/app/discover`) =
  plans near a place you choose (`events_near`), plus communities and people beyond your circle.
- **Themes**: System / Light / Dark (`src/lib/theme.ts`, applied before first paint). **Sounds**: synthesised with Web Audio
  (`src/lib/sounds.ts`), off switch in Settings. **Voice notes**: MediaRecorder, hard 60 s cap, stored in the private `media` bucket.
- **Photos**: avatars are cropped in-browser (`ImageCropper`), big photos are shrunk before upload, and feeds sign all image URLs in
  one batch.
- **Logo**: `public/brand/*.svg` are generated from the same traced paths as `src/brand/logoPaths.ts` (≈98 % overlap with the supplied PNG).

## Tests

Also: `scripts/features-check.mjs` (theme, sounds, voice notes, cropper, onboarding, sign-in splash, many tabs, ticket checkout hand-off).

Browser checks (run against the mocked build described below): `scripts/ui-smoke.mjs` (every route + axe), `scripts/splash-check.mjs`
(scrubs and screenshots every animation stage), `scripts/hero-check.mjs`, `scripts/admin-hero-check.mjs`, `scripts/nav-check.mjs`.


```bash
npm run typecheck
npm test          # unit tests + RLS tests (embedded Postgres via PGlite, multiple identities)
npm run build
```

UI smoke test (mocked Supabase API, rendering only; it never touches a real backend):

```bash
VITE_SUPABASE_URL=https://mock.supabase.test VITE_SUPABASE_PUBLISHABLE_KEY=mock npx vite build --outDir dist-mock
npx vite preview --outDir dist-mock --port 4174 &
CHROMIUM_PATH=/path/to/chromium node scripts/ui-smoke.mjs   # visits every authenticated route at 375px and 1280px, runs axe
```

`tests/db/rls.test.ts` runs both migrations against PGlite with Supabase-style stubs (`auth.uid()`, roles, storage)
and checks allowed and forbidden operations across three users and a staff user. It validates the policies as written;
it is not a substitute for testing against a real Supabase project.

## Not implemented / not verified

Stream recording/replay, automatic bank payouts, notification/message dropdown panels (the full pages are used), a product-preview section on the landing page (no real screenshots are bundled), the original vector logo file, a real-backend test of hero publishing, Going live and watching streams (needs a provider token server), payments/billing provider integration, typing indicators,
push/email notifications, video transcoding, user suspension, organization member-management UI (invites exist in the schema;
only create/accept/decline is in the UI), and end-to-end tests against a live backend.
