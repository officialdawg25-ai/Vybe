# VYBE push notifications (Firebase Cloud Messaging) — audit and plan

Date: 2026-12-09. Labels: **VERIFIED** (read in the repo or seen in a run log), **INFERRED** (follows from what was read,
not checked against the live system), **PROPOSED** (not built).

## 1. What exists today

| Item | Status | Evidence |
| --- | --- | --- |
| The app is **Capacitor 8** (React + Vite in a native shell), not Expo / React Native | VERIFIED | `package.json`: `@capacitor/android` 8.6.3, `@capacitor/core` 8.6.3; `capacitor.config.ts` appId `com.vybe.app` |
| `expo-notifications` | VERIFIED: **not installed**, and it can't be: it needs an Expo / React Native app | no `expo` in `package.json` or `package-lock.json` |
| Any push plugin (`@capacitor/push-notifications`, Firebase JS SDK) | VERIFIED: none installed | `package.json` dependencies |
| Google services Gradle plugin | VERIFIED: on the classpath (4.4.4); applied only when `android/app/google-services.json` exists | `android/build.gradle`, end of `android/app/build.gradle` |
| `google-services.json` in builds | VERIFIED: written by CI from the `GOOGLE_SERVICES_JSON` secret (PR 52); git-ignored because the repo is public | `.github/workflows/android.yml`; `android/app/.gitignore` |
| `POST_NOTIFICATIONS` permission (Android 13+) | VERIFIED: missing | `android/app/src/main/AndroidManifest.xml` asks only for INTERNET, CAMERA, RECORD_AUDIO and MODIFY_AUDIO_SETTINGS |
| In-app notifications | VERIFIED: table `public.notifications` with RLS, unique on `(user_id, dedupe_key)`; rows written only by the security-definer `notify()` / `notify_many()`, which honour `profiles.notif_prefs` per type and blocks | migrations 01, 03, 10 |
| Live delivery in the open app | VERIFIED: Supabase Realtime channel `notif:<uid>` | `src/Shell.tsx:49` |
| Off-app delivery channel | VERIFIED: **email only**. An `after insert on notifications` trigger fills `email_outbox`; pg_cron + pg_net call the `email-send` Edge Function every minute while rows wait; the worker claims a batch with a key held in `vybe_private.workers` (`email_worker_claim` / `email_worker_done`, 5 attempts, `skip locked`) | migration 30, `supabase/functions/email-send`, `_shared/handlers/email.ts` |
| Web Push | VERIFIED: none. `public/sw.js` is an offline cache with no `push` handler | `grep push public/sw.js` = 0 |
| Device-token table or registration flow | VERIFIED: **none exists**, and none is planned anywhere in the repo or docs | no `device_token`, `fcm` or `push_subscription` in `src/` or migrations |
| Where server secrets live | VERIFIED: Supabase → Edge Functions → Secrets (LiveKit, PayFast, Ozow, R2, SMTP, …); deployed by the manual "Deploy Edge Functions" workflow | `supabase/functions/README.md`, `.github/workflows/deploy-functions.yml` |
| Whether pg_cron / pg_net are enabled on the live project and the email worker URL is set | **Not verified.** The migration enables them only if the extensions are available. One read-only query settles it (step 0 below) | — |

## 2. Decision: use Supabase Edge Functions, the same way the email outbox works

Supabase Edge Functions are the right backend for sending FCM. No second notification system:

- The events and recipients are already in `public.notifications`, and `notify()` already applies preferences, blocks and
  dedupe. Push becomes one more delivery channel for the same rows, exactly like email.
- The outbox, worker key, cron and claim/done pattern is already proven by `email-send`. Push reuses it instead of adding
  a queue, Firebase Functions, or a Cloudflare Worker with a second copy of the service-account key.
- The service-account key then sits in the one place all other server secrets already live, never in the app, Cloudflare
  or GitHub.
- FCM HTTP v1 needs an OAuth token signed with the service account's RS256 private key. Deno's WebCrypto can do this
  (`crypto.subtle.importKey('pkcs8', …, RSASSA-PKCS1-v1_5)`), so no Firebase Admin SDK or Node runtime is needed.

## 3. Exact names (PROPOSED)

| Kind | Name |
| --- | --- |
| Edge Function (sender, called only by pg_cron with the worker key; `verify_jwt = false`, checks the key itself like `email-send`) | `push-send` |
| Shared logic (unit-tested in Node) | `supabase/functions/_shared/handlers/push.ts`, `_shared/fcm.ts` (JWT → access token, cached about 55 minutes) |
| Edge Function secret: the whole service-account JSON | `FCM_SERVICE_ACCOUNT_JSON` |
| Edge Function secret (optional; defaults to the JSON's `project_id`) | `FCM_PROJECT_ID` = `vybe-2be39` |
| Table: one row per installed app, owner-only RLS, `unique(token)` | `public.push_devices (id, user_id, token, platform 'android', app_version, created_at, last_seen_at, disabled_at)` |
| Outbox | `public.push_outbox` (same shape and lifecycle as `email_outbox`), filled by an `after insert on notifications` trigger, but only for users who have an active device |
| RPCs for the app (security definer) | `push_register(p_token text, p_app_version text)`, `push_unregister(p_token text)` |
| RPCs for the worker (service role plus worker key) | `push_worker_claim(p_key, p_limit)`, `push_worker_done(p_key, p_id, p_status, p_error, p_drop_token boolean)` |
| Worker row | `vybe_private.workers` name `push` (url plus a 32+ character key, as for `email`) |
| Cron job | `vybe-push`, every minute, only while rows wait |
| Preference | `profiles.notif_prefs.push` = false switches push off without touching in-app or email |
| Native plugin | `@capacitor/push-notifications` (official Capacitor plugin; uses FCM on Android through `google-services.json`) |
| Manifest | `android.permission.POST_NOTIFICATIONS` |

The message carries only a title, a short body and the route to open (for example `/app/notifications`). No message
text, chat content or e-mail address goes into the payload. Chats are end-to-end encrypted, so a chat push says
"New message" and nothing more. An FCM `UNREGISTERED` or `INVALID_ARGUMENT` response sets `disabled_at` on that token.

## 4. Storing the Firebase service-account key safely

1. **Do not** paste the JSON into chat, an issue, a commit, a GitHub secret, Cloudflare, or the app. Only the Supabase Edge
   Function needs it.
2. Supabase dashboard → project **ukgtcungmisthtmknxni** → **Edge Functions → Secrets → Add new secret**.
   Name `FCM_SERVICE_ACCOUNT_JSON`; value: the entire contents of the downloaded file. Save. Or, from your own computer:
   `supabase secrets set --project-ref ukgtcungmisthtmknxni FCM_SERVICE_ACCOUNT_JSON="$(cat path/to/key.json)"`
3. Then delete the downloaded file from Downloads, cloud-sync folders and chat apps. If you need a copy, keep it in a password manager.
4. Google Cloud console → IAM → Service accounts: the Admin SDK account (`firebase-adminsdk-…@vybe-2be39`) has broad
   rights by default. For sending only, create a dedicated account with the single role **Firebase Cloud Messaging API
   Admin** (`roles/firebasecloudmessaging.admin`), make its key, and use that one instead. Delete the Admin SDK key if
   nothing else uses it.
5. If the key was ever shared anywhere else, revoke it in the same screen and make a new one.
6. The code never logs the key, the access token or device tokens. Errors record only the FCM error code.

Separately, the Android API key in `google-services.json` is public by design (it ships inside the APK). Restrict it in
Google Cloud → APIs & Services → Credentials to Android apps (`com.vybe.app` plus your signing SHA-1) and to the
Firebase APIs it needs.

## 5. Implementation plan (PROPOSED; nothing below is deployed yet)

0. **Read-only check of the live database** (via the database update workflow, `select` only): are pg_cron and pg_net
   installed, does the `vybe-email` job exist, does `vybe_private.workers` have an `email` URL? If cron isn't available,
   push will have the same limitation as email, and the plan becomes calling `push-send` from a Database Webhook instead.
1. **Migration 63 → update 67** (additive only): `push_devices`, `push_outbox`, the trigger, register/unregister RPCs,
   worker RPCs, the `push` worker row with a random key, cron job `vybe-push`. RLS on, no direct writes. PGlite tests in
   `tests/db/rls.test.ts`: a user can only see and register their own devices; a token moves to the new owner when re-registered;
   the outbox is invisible to members; the `push` pref and blocks suppress rows.
2. **Edge Function `push-send`** + `_shared/fcm.ts`: claim → sign JWT → `POST
   https://fcm.googleapis.com/v1/projects/vybe-2be39/messages:send` per device → done/disable. Unit tests with a fake
   fetch and a throwaway RSA key generated in the test (no real credential in the repo).
3. **App**: add `@capacitor/push-notifications`, the manifest permission, a Settings switch "Push notifications"
   (asks for permission only when the member turns it on), register the token through `push_register`, unregister on
   sign-out, open the route when a notification is tapped. On the web nothing changes.
4. **native-shell.json** shell number bumped, so installed apps are told to update (a new plugin needs a new APK).
5. **Tests**: `npm test`, typecheck, DB tests, Android CI build with the secret present.

## 6. Verification plan

| Step | Pass condition |
| --- | --- |
| Android CI with `GOOGLE_SERVICES_JSON` set | build log shows "Firebase config written" and the APK builds |
| Update 67 | every check in its table is `true` |
| "Deploy Edge Functions" (needs your approval) | `push-send` listed as active |
| Without the secret | `push-send` returns 503 "not configured" and marks nothing as sent |
| Real phone, APK installed, Settings → Push on | Android permission prompt shown; one `push_devices` row for that member |
| A second account sends a friend request | Push arrives within about 1 minute; tapping it opens Notifications; `push_outbox` row = `sent` |
| Push switched off in Settings | the next friend request creates the in-app notification but no push row |
| App uninstalled, another event | FCM returns UNREGISTERED and the device row gets `disabled_at` |
| Logs | Edge Function logs contain no token, key or message body |

## 7. Approvals needed from you

- Adding `FCM_SERVICE_ACCOUNT_JSON` in Supabase (only you can; step 4).
- Adding the `GOOGLE_SERVICES_JSON` GitHub secret.
- Applying update 67 to the live database and running "Deploy Edge Functions".
- Testing on a real Android phone (an emulator can't confirm FCM delivery end to end here).
