# VYBE × Google Maps Platform — Phase 0 audit and implementation

Date: 2026-12-25. Repository `officialdawg25-ai/Vybe`, `main` at `662e5bd`. Nothing was changed in Google Cloud, Supabase,
Cloudflare or the app while making this audit. No credential value was read or printed; secret *names* only.

Labels: **VERIFIED** inspected and confirmed · **PARTIAL** some evidence · **INFERRED** plausible, not confirmed ·
**PROPOSED** recommendation · **BLOCKED** needs access or approval.

## The three questions

**1. Which Supabase project serves production?** `ukgtcungmisthtmknxni` — **VERIFIED**.
It is the URL in `src/lib/supabase.ts` and `.env.production`, the `PROJECT_REF` of every deploy and database workflow,
and the project that today's database update (run 51746198962) and log read (run 51747598291) ran against.
`cywttshtpktsynfopznj` appears only in earlier audit documents, each noting that nothing in the repository uses it.
Whether that project still exists is **BLOCKED**: the Supabase connector in this session is signed in to a different
account (it lists one project, "Learnora") and cannot see either VYBE reference.

**2. Does VYBE already have a Google Maps integration or credentials?** Yes — **VERIFIED**.
- An authenticated gateway, the `maps` Edge Function, is deployed (listed as live in deploy run 51746318817).
- The server secret `GOOGLE_MAPS_SERVER_KEY` exists in the production project's Edge Function secrets. Its *name* is
  verified; whether the key is valid, which project it belongs to and how it is restricted is **BLOCKED** (no Google
  Cloud access).
- The browser secret `GOOGLE_MAPS_BROWSER_KEY` does **not** exist. So the interactive Google map is off, and Discover's
  map shows VYBE's own drawn plan of the area instead (by design).
- The `maps` function received no calls in the last 24 hours.

**3. Minimum-cost configuration for Android, web and a first LiveMap.**
- **Android:** the app is a Capacitor WebView that loads the live website (`capacitor.config.ts`). It renders maps
  through the Maps JavaScript API like the web does. **No Android Maps key and no Maps SDK for Android are needed**
  (**VERIFIED** — no native map code exists).
- **Web and Android, one browser key:** Maps JavaScript API only, restricted to the site's address.
- **Server, the existing key:** Places API (New), Routes API and Maps Static API — the three the existing function
  calls. Geocoding is not used (place details already return coordinates), so it should stay off.
- **Daily quota per SKU:** the free monthly cap ÷ 31, rounded down, as Google recommends.

## Deliverable 1 — Infrastructure audit

| Area | Finding | Status |
|---|---|---|
| Repository / branch | `officialdawg25-ai/Vybe`, production branch `main`. No `foundation/greenfield-v1` branch exists on the remote. | VERIFIED |
| Web hosting | Cloudflare **Workers** (not Pages): worker `vybe`, `https://vybe.officialdawg25.workers.dev`, built by Workers Builds on push to `main` (`wrangler.jsonc`). `vybeaccess.pages.dev` appears only in old documents. | VERIFIED |
| Android app ID | `com.vybe.app` (`capacitor.config.ts`, `android/app/build.gradle`). | VERIFIED |
| Android signing | Release-signed in CI from the `ANDROID_KEYSTORE_*` secrets (android run 51746031025). Fingerprints are only needed if a native Android key is ever made, and none is needed now. | VERIFIED |
| Maps gateway | `supabase/functions/_shared/handlers/maps.ts`. Operations: `status`, `autocomplete` (Places New), `place` (Place Details, field-masked), `route` (Routes `computeRoutes`), `static` (Maps Static, image bytes returned so the key never reaches a URL the browser sees). | VERIFIED |
| Gateway security | Supabase sign-in required (401 otherwise). Per-member limit of 40 requests a minute in Postgres (`maps_gate`, logged to `maps_usage_log`, pruned after 2 days). Every parameter validated; Google errors reduced to `maps_denied` / `maps_error`; 503 `maps_unavailable` without a key; shared CORS. | VERIFIED |
| Client | `src/lib/maps.ts`. Google's script loads only when a map opens, with a 15 s timeout. The browser key is served at run time by `status` (no rebuild needed to add or rotate it). Place search is debounced 350 ms (`pickers.tsx`, `PlanForm.tsx`). Without maps, every screen falls back to plain addresses and "Open in Google Maps" links. | VERIFIED |
| Health check | Admin → Discover shows whether the maps function reports a key, with Re-check. | VERIFIED |
| CSP | `public/_headers` allows scripts from `maps.googleapis.com` / `maps.gstatic.com` and connections to `maps.googleapis.com`. | VERIFIED |
| Credential leaks | No Google key in source or git history except (a) `android/app/google-services.json`, the Firebase Android config, whose key ships in every APK by design, and (b) a fake test value (`AIzaSyBrowserKey…`) in `scripts/round4-check.mjs`. The server key is read only through `Deno.env` and is never in client code. I could not download the live bundle from this session (the network policy blocks the site), so the bundle check is from source. | VERIFIED (source); PARTIAL (live bundle) |
| Firebase key restriction | Should be restricted to the Android app and Firebase APIs only. If it is unrestricted and its project has Maps APIs enabled, it could be billed for Maps. | BLOCKED |
| Location data in the database | `events.lat/lng` with `events_near(...)`; `profiles.lat/lng` hold a city centre, never a street address; `event_zones` (admission zones: general, VIP, lounge…); `blocks`; `close_friends`, which is **one-directional**, not a mutual Trusted Circle. No location-sharing, meeting-point or live-location tables exist. | VERIFIED |
| Google Cloud project, billing, enabled APIs, key restrictions, usage | `gcloud` has no signed-in account here, and nothing in the repository names the Google Cloud project. | BLOCKED |

## Deliverable 2 — Dependency map

```
VYBE web  ─┐                         ┌─ Places API (New): autocomplete, details
           ├─(Supabase session)→ maps Edge Function ──(GOOGLE_MAPS_SERVER_KEY)─┼─ Routes API: computeRoutes
Android    │   (WebView of web)      │  maps_gate rate limit (Postgres)       └─ Maps Static API
(WebView) ─┘                         └─ status → GOOGLE_MAPS_BROWSER_KEY (public, unset)
     └──(browser key, loaded only when a map opens)──→ Maps JavaScript API
Supabase stays the source of truth: events (+lat/lng), tickets, RSVPs, friendships, close friends, blocks, zones.
```

## Deliverable 3 — Credential register (names only)

| Credential | Purpose | Should be restricted to | Stored in | Status |
|---|---|---|---|---|
| `GOOGLE_MAPS_SERVER_KEY` | Places, Routes, Static, called by the server | API restriction: Places API (New), Routes API, Maps Static API. Application restriction: none is reliable, because Supabase Edge Functions have no stable egress IP. Protection comes from the key never leaving the server, the API restriction and quotas. | Supabase Edge Function secrets (prod) | Exists — VERIFIED; validity and restrictions — BLOCKED |
| `GOOGLE_MAPS_BROWSER_KEY` | Interactive map in web and the Android WebView | Websites: `https://vybe.officialdawg25.workers.dev/*` (plus `http://localhost:5173/*` only if wanted for development). API: Maps JavaScript API only. | Supabase Edge Function secrets, served by `status` | Not set — VERIFIED |
| Firebase Android key (`google-services.json`) | Firebase / push | Android app `com.vybe.app` + Firebase APIs | In the APK by design | Restriction — BLOCKED |
| Android Maps key | — | Not needed (WebView app) | — | Not applicable |

Names: the brief proposes `GOOGLE_MAPS_SERVER_API_KEY`, `VITE_GOOGLE_MAPS_API_KEY` and `VYBE_ANDROID_MAPS_KEY`. The working
system already uses `GOOGLE_MAPS_SERVER_KEY` and `GOOGLE_MAPS_BROWSER_KEY`. **PROPOSED: keep the existing names.**
Renaming would create a second, duplicate set. A `VITE_` build variable would also bake the key into every build,
whereas serving it at run time lets it be rotated without a rebuild.

## Deliverable 4 — Billing and cost protection

From Google's current documentation (checked 2026-12-25; confirm on the SKU table before setting quotas):
- **Free caps per SKU:** since 1 March 2025 the old USD 200 monthly credit is replaced by a free monthly cap for each
  SKU. Essentials SKUs get 10,000 free events a month, Pro 5,000, Enterprise 1,000. Caps count across every project on
  the billing account and reset on the 1st of the month.
- **Billing still required:** beyond the caps, usage is charged pay-as-you-go. An active billing account with a payment
  method is needed for production keys. Local currency, tax and exchange charges may apply.
- **Budgets only alert:** a budget sends alerts at 50 %, 90 % and 100 % but **does not stop spending**. Daily quotas are
  what actually stop requests: set each to the free cap ÷ 31.
- **Maps Demo Key (no billing):** 100 requests a day per supported API (Maps JavaScript, Places New, Routes
  computeRoutes, Geocoding…). It needs a personal Google account (not Workspace), and is for prototyping only, not
  production.

What VYBE's code calls, and the likely tier (**INFERRED**, verify on the SKU table):

| Call | Likely SKU / tier | Why |
|---|---|---|
| Interactive map (JS API, no map ID) | Dynamic Maps, Essentials | one charge per map load |
| `autocomplete` | Places Autocomplete Requests | **no session token is sent**, so each debounced request is billed separately instead of one session |
| `place` (fields: id, displayName, formattedAddress, location, addressComponents) | Place Details Essentials or Pro | `displayName` may move it to Pro |
| `route` (`TRAFFIC_AWARE` when driving) | Compute Routes Pro | traffic-aware routing is a higher tier than basic routing |
| `static` | Static Maps, Essentials | one charge per image (cached 24 h in the browser) |

**PROPOSED cost controls (each needs approval):**
1. A budget with alerts at 50/90/100 %.
2. Daily quotas per API at free cap ÷ 31.
3. Session tokens for autocomplete followed by details.
4. Drop `displayName` from the field mask if it is Pro.
5. `TRAFFIC_UNAWARE` routing unless live traffic is wanted.
6. A server-side **platform-wide daily ceiling per operation** in `maps_gate` (today the only limit is per member per
   minute). It would stop runaway use even if Google's quotas were set too high.
7. Cache resolved venue coordinates on the event row — already done for events, since `lat/lng` are saved when an event
   is created.

## Deliverable 5 — Supabase integration

The gateway already meets the brief's list:
- sign-in required, with no trust in client-supplied ids;
- input validation and response shaping;
- rate limit, CORS and safe errors;
- the key never logged or returned.

**Gaps (PROPOSED):**
- No explicit upstream timeout on `fetch` to Google.
- No platform-wide daily ceiling.
- No structured usage counter per operation for the admin view (`maps_usage_log` has the raw rows, so this is one query).
- Unit tests exist (`tests/unit/maps.test.ts`), including unauthenticated rejection.

## Deliverable 6 — Android and web configuration

Web and Android share one origin, `https://vybe.officialdawg25.workers.dev`; the WebView loads `/app` from it, so one
website-restricted browser key covers both. No native manifest key is needed.

## LiveMap readiness (privacy)

**VERIFIED:** event markers can come from real events (`events_near`); event zones exist; blocks exist.

**Missing (PROPOSED, needs schema approval):**
- a **mutual** Trusted Circle (today's close friends is one-way);
- event-specific attendance visibility;
- location-sharing sessions (off by default, chosen recipients, expiry, revocation, foreground only);
- meeting points (`event_zones` are admission zones and could be extended or paired with them);
- retention and cleanup for coordinates.

"Going" must never be shown as physical presence, and a ticket only as the ticketing tables verify it.

## Deliverable 7 — Tests run for this audit

- Repository-wide search for Maps identifiers and `AIza`-shaped keys (results above).
- Production Edge Function secret names and the last 24 h of function calls, via the read-only `logs` mode of
  `db-update.yml` (run 51747598291).
- Deployed function list (deploy run 51746318817).
- `gcloud auth list`: no credentialed account.
- Supabase connector: wrong account.
- No API was called with any key.

## Deliverable 8 — Deployment and rollback

| Change | Deploys through | Needs an app release? | Rollback |
|---|---|---|---|
| Adding `GOOGLE_MAPS_BROWSER_KEY` | Supabase secrets only | No | Delete the secret, and the map falls back to VYBE's plan |
| Server key changes | Supabase secrets | No | — |
| Code changes | PR → `main` → Workers Builds; `deploy-functions.yml` for the function | No | Revert the PR |
| Key rotation | Create the new key → set the secret → Admin → Discover Re-check → delete the old key | No | Keep the old key until the new one works |

## Exact next actions for the owner

1. **Google Cloud project:** in Google Cloud Console, find the project that owns `GOOGLE_MAPS_SERVER_KEY`. Confirm
   billing is on, Places API (New), Routes API and Maps Static API are enabled, and the key's API restriction lists only
   those three. Or give this session read access (a `gcloud` sign-in, or a read-only service account) so I can verify it.
2. **Firebase key:** in the Firebase project, check that the Android key is restricted to `com.vybe.app` and Firebase APIs.
3. **Approve a cost guard:** a budget with alerts and daily quotas (free cap ÷ 31). Budgets alone do not stop spending.
4. **Turn on the interactive map:** create a browser key restricted to `https://vybe.officialdawg25.workers.dev/*` and
   the Maps JavaScript API, and add it as the Edge Function secret `GOOGLE_MAPS_BROWSER_KEY`. No code change or deploy
   is needed.
5. **Approve the code-side savings:** autocomplete session tokens, field mask, routing preference, platform-wide daily
   ceiling, upstream timeout.
6. **LiveMap privacy design (Trusted Circle, location sessions, meeting points):** approve it as a separate phase with
   schema changes.

Sources: [pricing overview](https://developers.google.com/maps/billing-and-pricing/overview),
[March 2025 changes](https://developers.google.com/maps/billing-and-pricing/march-2025),
[manage costs](https://developers.google.com/maps/billing-and-pricing/manage-costs),
[Maps Demo Key](https://developers.google.com/maps/demo-key).

---

## Implementation (approved by the owner on 2026-12-25)

Built on the existing systems only: the `maps` Edge Function, `maps_gate`, friendships, blocks, event RSVPs, tickets,
`notify()` and push. No new Google keys, projects, functions or secret names. Migration 118 = database update 126.

| Phase | What changed | Files | Status |
|---|---|---|---|
| Cost controls | Autocomplete and place details share a Google session token. Place details use Essentials fields only (the name comes from the tapped suggestion). Routes are traffic-unaware (Essentials). Google gets 8 seconds (504 `maps_timeout`). `maps_gate` adds a platform-wide daily ceiling per operation (`platform_config.maps_daily_caps`, default 322 = 10,000 / 31). Admin → Discover shows today's calls and edits the limits. | `supabase/functions/_shared/handlers/maps.ts`, `src/lib/maps.ts`, `src/pages/admin/Discover.tsx`, migration 118 | Built and tested; live once update 126 is applied and `maps` is redeployed |
| Trusted circle | `trusted_circle`: mutual, invite and accept, friends only, max 50. `in_circle()` re-checks the friendship and blocks on every use. Leaving ends every share between the two. | migration 118, `src/pages/Find.tsx` (`/app/find`) | Built and tested |
| Meeting points | `event_meeting_points` (10 kinds, directions, optional pin). Organisers write them (RLS `can_manage_event`); anyone who can see the event reads them. Max 30. | migration 118, `MeetingPointsEditor` (console → Settings), `CircleCard` | Built and tested |
| Presence | `event_presence`: the member's own "on my way / here / left" and meeting point. It needs their own RSVP or ticket. It is shown only to circle members who are attending too (and not if their RSVP is private). | migration 118, `CircleCard` | Built and tested |
| Location sharing | `location_shares` and `location_share_recipients`. Off by default; chosen circle members only (max 20); once or live; 5 min to 8 h; max 5 running. Stop wipes the coordinates at once. `location_purge` (pg_cron, every 10 min) wipes expired coordinates and deletes rows after 7 days. Recipients read only through `location_shared_with_me` / `event_circle`. Direct table writes are revoked. Organisers have no access. | migration 118, `src/lib/livemap.ts`, `ShareLocationSheet`, `LiveShareBar` | Built and tested |
| Live updates | Only while VYBE is on screen (paused when hidden), at most every 15 s unless the person moved more than 25 m. The server keeps at most one update every 5 s. A bar on every screen shows the share, its end time and Stop. Sign-out stops it. The device keeps only share ids and end times. | `LiveShareBar`, `src/lib/liveShareHost.tsx`, `src/lib/session.ts` | Built and tested |
| Android | Added `ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION` (foreground only; no `ACCESS_BACKGROUND_LOCATION`). Capacitor's WebView asks at the moment of use. This also makes "Use my location" work in the APK, which never declared the permission. Native shell bumped to 9. | `AndroidManifest.xml`, `native-shell.json` | Needs the new APK |
| Notifications | New kinds `circle_invite`, `circle_accepted`, `location_shared`, through the existing `notify()` and push wording. The signed-out push line names no one. | migration 118, `src/lib/notifView.ts`, `push.ts` | Built |

**Not built (PROPOSED):**
- Marker clustering on the Discover map (not needed at current event volumes).
- An interactive in-app map of friends: it needs `GOOGLE_MAPS_BROWSER_KEY`. Today a shared location opens Google Maps by link, which costs nothing.
- Routes from a friend's location: avoided on purpose, because it is a paid call per view.

**Tests:**
- `tests/db/livemap.test.ts` (16 PGlite scenarios): daily ceiling; mutual circle; non-friends refused; presence gated by RSVP; circle-only visibility; the host sees nothing; stop wipes coordinates; expiry and purge; a block or leaving cuts access at once; anon refused; the update's 5 checks are true.
- `tests/unit/maps.test.ts` (session token, field mask, no traffic-aware routing, timeout) and `tests/unit/livemap.test.ts` (freshness labels).
- `scripts/livemap-check.mjs`: 36 browser checks, including axe, "no location read until Share is tapped", and "no coordinates stored on the device".

---

## Re-check against the full brief (2026-12-25, after `main` 60c48ea)

This section supersedes the statements above where they differ.

**Now true in production**
- `GOOGLE_MAPS_BROWSER_KEY` exists (name seen in the secrets; its restrictions cannot be checked from here).
- **Google refuses the server key:** the `maps` log shows `403 PERMISSION_DENIED: The caller does not have permission` for
  place search. No Google-backed map feature can be called verified until this is fixed in Google Cloud.

**Gaps found and closed in code (on the working branch until the owner approves a release)**
| Brief section | Gap | Now |
|---|---|---|
| §13 Web: invalid key is a controlled error | A refused browser key left Google's grey box | `gm_authFailure` hands over to VYBE's plan view |
| §10 cluster markers | Overlapping pins | Grouped with a count; a tap zooms in or walks through the plans |
| §7, §12 repeated Routes requests, deduplication | Same route or map picture paid again | Kept in memory (route 5 min, picture 30 min); identical requests in flight are shared |
| §9, §12 weak or lost signal | Meeting points vanished offline | Last copy kept on the device (venue information only) |
| §13 verify each integration | Admin only saw that a key was saved | Admin → Discover → "Test Google now" makes one real request per service |

**Deliberately different from the brief**
- No native Maps SDK for Android, Android key or `VITE_` key: the Android app is the website in a WebView. Secret names
  stay `GOOGLE_MAPS_SERVER_KEY` and `GOOGLE_MAPS_BROWSER_KEY`.
- Geocoding API is not used, so it should stay disabled.
- Coordinates are wiped when a share ends, so "last shared location" lasts only as long as the share.

**Still open**
- Owner, in Google Cloud: billing, enabled APIs, both keys' restrictions, budget alerts, daily quotas.
- Venues are stored on each event; there are no separate venue records or venue pages (needs a schema change).
- Real-device Android checks (map, location permission allowed and denied, low-end phone, weak network) with the new APK.
- Live verification of place search, routes, map pictures and the interactive map, after Google accepts the key.
