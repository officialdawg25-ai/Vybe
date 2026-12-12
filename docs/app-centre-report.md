# VYBE App Centre: audit, architecture and delivery report

Labels: **VERIFIED** (checked in code, CI, GitHub or the live database), **PARTIALLY VERIFIED**, **INFERRED**, **PROPOSED** (not built), **BLOCKED**.

## Phase 0: audit findings

| # | Question | Finding | Label |
|---|---|---|---|
| 1 | App architecture | A Capacitor 8 Android shell (`com.vybe.app`) whose WebView loads the live site `https://vybe.officialdawg25.workers.dev/app` (`capacitor.config.ts`). It is not Expo, React Native, Cordova or a plain PWA. | VERIFIED |
| 2–6 | expo-updates, EAS Update, `eas.json`, runtimeVersion, channels | None of them exist, and none apply. The over-the-air path is already built in: every web deploy reaches installed apps the next time the page loads. | VERIFIED |
| 7 | Distribution | Direct APK from GitHub releases (`android-latest/vybe.apk`), built by `.github/workflows/android.yml`. There is no Google Play listing. | VERIFIED |
| 8 | Package id | `com.vybe.app` | VERIFIED |
| 9 | Versioning | `versionCode` = CI run number; `versionName` = `0.<shell>.<run>`, with shell taken from `native-shell.json`. The newest build is 0.2.143, release-signed. | VERIFIED |
| 10–12 | Existing update check and where "latest" came from | `src/lib/appUpdate.ts` compared the running web build with `/version.json` (silent reload). Separately, `nativeInfo()` compared the installed shell with the shell compiled into the web build. The About screen (`src/pages/Download.tsx`) set `'latest'` after **any** check. | VERIFIED |
| 13 | Terms, Privacy | `/terms` and `/privacy` are real routes (`Legal.tsx`). | VERIFIED |
| 14 | Sessions and storage | The Supabase session is in the WebView's localStorage, on the same origin across updates. An APK installed over the old one keeps app data when the signature matches (release-signed). | VERIFIED |
| 15 | Cloudflare | Worker `vybe` (static assets plus the `/m/*` media edge with the Cache API) and the R2 bucket `vybe-private-media`. Workers Builds deploys on push to main. | VERIFIED |
| 16 | Supabase release config | None existed: no release tables or functions. | VERIFIED |

### Why 0.2.103 said "You have the latest version"

There were three causes:
1. **Hardcoded status** (VERIFIED). The page showed "latest" after `checkForUpdate()` no matter what it returned. A failed request also showed "latest".
2. **Release-metadata / sequencing error** (VERIFIED). Three merged changes touched native code after 0.2.103: #86 (the VoiceNote plugin), #88 (keyboard input) and #102 (`setMediaPlaybackRequiresUserGesture`). None of them bumped `native-shell.json`, so its shell stayed at 2 and every 0.2.x app counted as current.
3. **No authoritative source** (VERIFIED). The app never asked which APK was actually published. It only compared its own shell with a number compiled into the web build.

Not causes: string comparison (there was none), channel mismatch (there are no channels) and stale cache (`/version.json` is fetched with `no-store`).

## Architecture now in place

- **Release kinds** (`src/lib/releaseManifest.ts`):
  - backend, database and config: nothing needed on the phone;
  - web: over the air, picked up at a safe moment or by "Restart VYBE";
  - native: a new APK is recommended when `shell` rises;
  - critical: a new APK is required only when `min_supported` rises, and a reason is required.
- **Authoritative metadata.** CI writes `release.json` (schema v1) after checking the APK:
  - `aapt2` must confirm package `com.vybe.app` and this run's version code and name;
  - `apksigner` records the signer's SHA-256;
  - the file is validated by the same rules the app and the Worker use.
  - It is published to an immutable release `android-0.<shell>.<run>` (the newest 6 are kept) and to `android-latest`.
- **Delivery.** `GET /api/app/release` on the Worker:
  - fetches `android-latest/release.json` from GitHub, validates it and caches it at the edge for 5 minutes;
  - answers ETag/304;
  - if GitHub is down, serves the last good copy marked `stale`, or returns 503 when there is none.
  - It makes no Supabase query, and no binary goes through Supabase.
- **Decision.** `nativeVerdict`, `webVerdict` and `overall` (unit tested):
  - versions are compared as numbers;
  - the same shell with a newer build means **no** download;
  - any failed check is `offline` or `unavailable`, never "up to date".
- **Guard against the 0.2.103 bug.** `scripts/native-shell.mjs` fingerprints the native files (android/, capacitor.config.ts and the Capacitor packages). `checks.yml` fails when they change without a shell bump. Shell is now **3**: 0.2.x apps are told a new app is recommended (not required).
- **In-app installer** (`AppUpdatePlugin.java`, shell 3+). It:
  - downloads only from `https://github.com/officialdawg25-ai/Vybe/releases/download/` into the private cache, resuming partial files;
  - verifies the SHA-256 from the release;
  - checks package `com.vybe.app`, a version code higher than the installed one, and **the same signing certificate as the installed app**;
  - verifies again right before install, then opens Android's installer.
  - It asks for "install unknown apps" permission only when needed. Nothing installs silently.
  - Older apps get the versioned APK link in the browser instead.
- **Safe moments.** The existing silent reload now also waits on booking, checkout, ticket scanning and booking-detail screens, and on anything marked `data-update-hold`. It already waited on composing, chats, live and stage screens, running uploads, open dialogs and playing media.

## App Centre screen (`/download`, "App Centre" in the menu)

- Identity and introduction.
- Status: installed version, latest app, screens, last successful check, channel. A real "Check for updates" (requests are de-duplicated and the button is disabled while running).
- States: Up to date, Update ready (restart), New app available, App update required, Offline, Couldn't check.
- In-app download with real byte progress, then verified, then Install, then the permission explanation.
- "How VYBE evolves" (three kinds), and "What's new" taken from merged PRs (`src/lib/releaseNotes.ts`).
- App information: version, build, native runtime, Android version, web build, last check, update service, signing-key match, install permission. No tokens or personal data.
- Help: Report a problem / Contact support (stored in `app_problem_reports`, migration 109). App details are attached only if ticked, the exact list is shown, the database checks the keys, and staff see reports in Admin → Performance. Terms, Privacy, Guidelines, Open VYBE.

## Status of the remaining phases

| Item | Status |
|---|---|
| Expo / EAS OTA | Not applicable (not an Expo app). The live-site WebView is the OTA mechanism. **VERIFIED** |
| Expand–migrate–contract | Already practised: migrations are additive (`if not exists`, column grants), and app code tolerates missing columns (for example video replies and reports show "needs the latest update"). This release follows it: 108 and 109 only add. **VERIFIED** |
| Remote config / feature flags with targeting and rollout | **PROPOSED**, not built. The existing server-side switch is `safety_settings` (staff only). A flags table plus an edge-cached read is the next step. Security never depends on a client flag (RLS and RPC checks). |
| Staged rollouts and crash monitoring of APKs | **PROPOSED**. Direct-APK distribution has no staged rollout. Field metrics exist for the web (Admin → Performance). |
| Google Play in-app updates | **BLOCKED / not applicable**: the app is not on Google Play. |
| A support email address | **BLOCKED**: none exists in the project. "Contact support" uses the in-app report channel to staff instead of a made-up address. |
| Device testing | **PARTIALLY VERIFIED**: the native plugin compiles in the Android CI build. Install, permission and signature behaviour was exercised in a browser with a simulated bridge, not on a physical phone. Install the first 0.3.x APK once from the browser, then test an in-app update when 0.4 exists. |
| Payment, call and scan protection during updates | Reloads are deferred on those screens (above). APK installs are only started by the person. **VERIFIED in code** |

## Tests

- Unit: `tests/unit/app-centre.test.ts` covers version comparison, verdicts, manifest validation, the Worker (cache, 304, stale, 503, rejected manifest), the shell guard and release notes.
- Database: `tests/db/rls.test.ts`, migrations 108–109 (video replies own-folder only, notes readable only by owner and sender, reports RLS, diagnostics key check, packaged updates 116/117).
- Browser: `scripts/app-centre-check.mjs`, 27 checks covering web and simulated Android 0.2.103 / 0.3.150: up to date, restart, failed, offline, old-app browser download, same-shell no download, in-app download with progress, verification, permission, required update, release service down, problem report, Terms link, and 320 px with large text.
- CI: `node scripts/native-shell.mjs` and `release-manifest.mjs --self-test` run in `checks.yml`; `android.yml` verifies the package, version and signer before publishing.
