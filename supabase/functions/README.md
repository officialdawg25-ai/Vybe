# Edge Functions

All server-side work (payments, refunds, live streaming, payout accounts) runs as Supabase Edge Functions so every secret lives
in one place: **Dashboard → Edge Functions → Secrets** (or `supabase secrets set NAME=value`). Logic is in `_shared/` (plain
TypeScript, unit-tested in Node); each `*/index.ts` is a three-line Deno entry point.

| Function | Who calls it | JWT | Purpose |
| --- | --- | --- | --- |
| `pay-start` | signed-in buyer | yes | signed PayFast / Ozow checkout for the buyer's pending order |
| `payfast-itn` | PayFast | **no** (signature) | verifies the notification and fulfils the order |
| `ozow-notify` | Ozow | **no** (hash) | same for Ozow |
| `refund-process` | buyer / organizer / admin | yes | pushes an *approved* refund to the gateway (PayFast cards) or flags it for manual completion |
| `livekit-token` | signed-in viewer / host | yes | asks the database whether the caller may watch/broadcast, then mints a LiveKit token |
| `livekit-control` | stream host | yes | end the stream, remove a viewer |
| `livekit-webhook` | LiveKit | **no** (signed JWT) | room started/finished, viewer counts |
| `maps` | signed-in members | yes | Google Places search, route estimates and static map previews; rate-limited per member in Postgres (`maps_gate`) |
| `chat-recovery` | signed-in member | yes | opt-in VYBE-assisted recovery of a chat key: enable/disable, request (password + waiting period), complete |
| `payout-account` | org owner/admin, admin | yes | stores bank details AES-256-GCM-encrypted; admin-only audited reveal |
| `r2-media` | signed-in member | yes | VYBE MUSIC audio in Cloudflare R2: signed upload URL (owner of a draft), server check + record, signed play URL (whoever may see the release) |
| `push-send` | pg_cron (push worker key) | **no** (worker key) | Android push for new notifications through Firebase Cloud Messaging HTTP v1 (migration 63); switches off tokens FCM reports as gone |

## Secrets

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically. You set:

```
APP_ORIGIN=https://vybe.officialdawg25.workers.dev
LIVEKIT_URL=wss://<project>.livekit.cloud     LIVEKIT_API_KEY=...     LIVEKIT_API_SECRET=...
PAYFAST_MERCHANT_ID=...  PAYFAST_MERCHANT_KEY=...  PAYFAST_PASSPHRASE=...   PAYFAST_SANDBOX=1
OZOW_SITE_CODE=...  OZOW_PRIVATE_KEY=...  OZOW_API_KEY=... (optional)  OZOW_IS_TEST=1
PAYOUT_ENC_KEY=<base64 of 32 random bytes>    # openssl rand -base64 32  — back it up: losing it makes stored bank details unreadable
LIVE_MAX_VIEWERS=2000 (optional)
CHAT_ESCROW_SECRET=<32+ random characters>   # seals members' opt-in recovery copies; losing it makes them unrecoverable, leaking it (with the DB) exposes them
RECOVERY_DELAY_HOURS=72 (optional)
GOOGLE_MAPS_SERVER_KEY=...    # server-only; see "Google Maps" below
CLOUDFLARE_ACCOUNT_ID=...  R2_ACCESS_KEY_ID=...  R2_SECRET_ACCESS_KEY=...  R2_BUCKET=...   # see "Cloudflare R2" below
FCM_SERVICE_ACCOUNT_JSON=<the whole service-account key file>   # Android push; see docs/fcm-audit.md §4. Never commit or paste it anywhere else
FCM_PROJECT_ID=vybe-2be39 (optional; read from the key)
```

## Cloudflare R2 (VYBE MUSIC audio)

1. Cloudflare dashboard → **R2** → create a bucket (e.g. `vybe-media`). Keep it **private** (no public access, no r2.dev URL): every read is a 1-hour signed URL.
2. R2 → **Manage R2 API Tokens** → create a token with **Object Read & Write**, limited to that bucket. Cloudflare shows an **Access Key ID** and a **Secret Access Key** once: those two values are what VYBE needs (not the token value itself). Your **Account ID** is on the R2 overview page.
3. The bucket → Settings → **CORS policy**, so the app can upload and play directly:
   ```json
   [{ "AllowedOrigins": ["https://vybe.officialdawg25.workers.dev", "https://localhost", "capacitor://localhost"],
      "AllowedMethods": ["GET", "PUT", "HEAD"], "AllowedHeaders": ["content-type", "range"], "ExposeHeaders": ["content-length", "content-range"], "MaxAgeSeconds": 3600 }]
   ```
4. Supabase → Edge Functions → Secrets → add `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`. Never put them in GitHub or the app.
5. Deploy functions (Actions → "Deploy Edge Functions"). Until the four secrets exist, uploading says "Music file storage is not set up yet." and nothing else breaks.

Cloudflare Stream (video) is not wired yet; it will use its own `CLOUDFLARE_STREAM_API_TOKEN` (Stream: Edit) secret in the same place.

## VYBE Verified payments

No extra secrets: badge orders (`badge_orders`) use the same `pay-start`, `payfast-itn` and `ozow-notify` functions as tickets. The functions look the reference up in
`orders`, then `badge_orders`, and call `fulfill_badge_order` / `close_badge_order` instead of the ticket RPCs. Buyers return to `/app/profile/settings/verified?order=…`.

## Google Maps

One server-side key, `GOOGLE_MAPS_SERVER_KEY`, used only by the `maps` function. It is never sent to the browser, logged, stored in a table or echoed in an error.

1. Google Cloud console → create/choose a project with billing enabled → **APIs & Services → Library**, enable: **Places API (New)** (venue search + details), **Routes API** (travel time/distance), **Maps Static API** (map previews).
2. **Credentials → Create API key**. Restrict it: *API restrictions* = those three APIs only. *Application restrictions*: Supabase Edge Functions have no fixed IP, so leave it unrestricted by application but keep the API restriction, set **quotas** per API (e.g. a daily cap) and a **budget alert**.
3. Supabase → Edge Functions → Secrets → add `GOOGLE_MAPS_SERVER_KEY`. Deploy `maps` (`supabase functions deploy maps`). No app rebuild is needed: Admin → Discover → "Re-check" shows when it is live.
4. Without the key everything keeps working: event pages show the address and a plain "Open in Google Maps" link, map view says it is unavailable, venue search is hidden, and no distances or routes are ever invented.

Directions buttons use a normal `https://www.google.com/maps/dir/?api=1&destination=…` link, which needs no key and opens the Google Maps app on Android.

## Provider dashboards

* LiveKit → Settings → Webhooks → `https://<ref>.supabase.co/functions/v1/livekit-webhook`
* PayFast / Ozow notify URLs are sent with every payment; Ozow's site settings should also list `…/functions/v1/ozow-notify`.

## Deploy

`supabase functions deploy --project-ref <ref>` (uses `supabase/config.toml`, which turns JWT checks off for the three webhooks only).

## Check your credentials

`node --experimental-strip-types scripts/sandbox-check.mjs payfast|livekit|ozow`
