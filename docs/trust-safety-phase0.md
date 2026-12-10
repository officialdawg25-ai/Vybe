# VYBE Trust & Safety + Home Feed Revolution: Phase 0 audit

Date: 2026-12-09. Read-only audit. **No production change was made for this report.**

Labels: **VERIFIED** (seen in this repository's code or migrations, or in vendor documentation) · **PARTIAL** (exists, but incomplete for this goal) · **INFERRED** (likely, not proven) · **PROPOSED** (new work) · **BLOCKED** (needs something only you or a third party can provide).

Limits of this audit:
- I read the repository and its 75 migrations.
- I cannot query the production database from this container. The connected Supabase tool points at a different project, so I did not use it.
- I cannot open the live site, because the proxy returns 403.
- Production row counts, report volumes and moderator workload are therefore **unknown**. I have not estimated them.

---

## 1. What already exists (verified findings)

| Area | What is there | Label |
|---|---|---|
| Staff roles | `staff(user_id, role ∈ moderator/admin)`. This is separate from profiles, so it can't be self-granted. Exposed via `is_staff()` and `is_admin()`. | VERIFIED |
| Reports | `reports(reporter, entity_type, entity_id, reason, status ∈ submitted/reviewing/actioned/dismissed/escalated)`, one per reporter per item. Entity types: profile, post, comment, message, community, event, stream, event_review, opportunity, recap, recap_asset. | VERIFIED |
| Report UI | `ReportSheet` in the app. Admin › Reports has open/closed tabs, context view (`staff_report_context`, which is audited), Remove, Dismiss, and "Label with AI". | VERIFIED |
| AI triage | `report_triage`: a label (spam/harassment/hate/sexual/violence/self_harm/scam/other/not_violating) and a priority. It uses the Workers AI intelligence worker with the budget ledger. It produces labels only; a human decides. | VERIFIED |
| Removal | `staff_remove_content` **hard-deletes** posts, comments and communities. Messages are blanked; reviews are hidden. It writes `audit_log`. | VERIFIED — **gap, see risks** |
| Blocking / muting | `blocks` (enforced in `can_view_post` and `is_blocked`) and `feed_prefs` (hide post, mute person, not interested). | VERIFIED |
| Live | `live_bans`, host-only moderation, and LiveKit removal through an edge function. | VERIFIED |
| Communities | Roles; member status includes `banned`; `can_moderate_community`; `experience_moderate` and `recap_asset_moderate` for recaps. | VERIFIED |
| Events / tickets | Risk engine (`risk_rules` with actions such as RESTRICT_ACCOUNT and ESCALATE_TO_TRUST_TEAM), `event_complaints`, and a sales review lifecycle (submitted → approved/rejected/suspended) with a decision log. | VERIFIED. This is the best existing pattern to copy. |
| Age | `profile_private.birth_date`, readable and writable by the owner only. A trigger refuses anyone under 13. There is no age assurance beyond the self-declared date, and no teen defaults. | PARTIAL |
| Media | Images upload to R2 via the `media-url` function (signed URLs) and videos go to Cloudflare Stream. Voice and video comments, chat files and songs go to R2. **Nothing is scanned before or after publishing.** | VERIFIED — gap |
| Posts | One canonical `posts` table, with reels as `is_reel`. Visibility is public/friends/community, enforced by RLS `can_view_post`. There is **no moderation state column**: a post is live as soon as it is inserted. | VERIFIED — gap |
| Accounts | No account suspension, restriction, strike or appeal tables for social content. Suspension exists only for event ticket sales. | VERIFIED — gap |
| Policies | `/privacy` page and admin privacy tools. **No published community guidelines page** was found. | VERIFIED — gap |
| AI provider | Cloudflare Workers AI through one worker (`workers/intelligence`). Models registered: glm-4.7-flash (on), granite, gemma (off) and bge-m3 (on). There is a daily Neuron budget with rollover. | VERIFIED |
| Engagement (new, PR #62) | Per-person daily views, private learning and anonymous screen counters. These feed safety-aware ranking later. | VERIFIED in code; production pending update 79 |

## 2. Provider options and cost

| Need | Option | Facts | Label |
|---|---|---|---|
| Text classification (posts, comments, bios, chat reports) | `@cf/meta/llama-guard-3-8b` on Workers AI | Zero data retention. Costs $0.484 per million input tokens and $0.03 per million output. Covers hazard categories S1–S14, including S4 (child sexual exploitation), S10 (hate), S11 (self-harm) and S12 (sexual). Officially supports **English, French, German, Hindi, Italian, Portuguese, Spanish and Thai only**; isiZulu, isiXhosa, Afrikaans, Sesotho and so on are not covered, so their accuracy is unknown. Source: Cloudflare docs. | VERIFIED (docs). Cost per post is INFERRED at under $0.0001 for 200 tokens. |
| Known CSAM image matching | Cloudflare **CSAM Scanning Tool** | Free and enabled per zone. Hashes images **as they pass through the Cloudflare cache** against NCMEC lists, blocks the URL and emails the owner. It only covers content served through a Cloudflare zone's cache. Whether VYBE's signed R2 / Stream URLs pass through such a zone must be checked in the dashboard. | VERIFIED (docs); applicability to VYBE is INFERRED. **BLOCKED**: you must enable it in the Cloudflare dashboard and accept its terms. |
| PhotoDNA, Thorn Safer and similar | Hash matching at upload time | Needs an application and approval by the vendor. | BLOCKED (third-party approval) |
| Image nudity / violence classification | No dedicated classifier in the Workers AI catalogue that I could verify. Vision LLMs (for example llama-4-scout) could describe images but are not calibrated classifiers. | | PROPOSED with caution. Do not rely on them as the sole gate. |
| Audio (voice notes, songs) | `whisper-large-v3-turbo` transcription, then the text classifier. | Model listed in Cloudflare docs. | PROPOSED |
| Video | Stream thumbnails or keyframes, then the image path; audio, then the audio path. | | PROPOSED; cost depends on volume |

No new paid provider is proposed without your approval. Llama Guard runs on the existing Workers AI account and budget ledger.

## 3. Architecture recommendations (no duplicates)

1. **Quarantine without a second posts table.** Add `posts.moderation_state` with the values `published` / `pending` / `limited` / `removed` / `under_appeal`.
   - Default it to `published` for every existing row, so it is non-destructive.
   - `can_view_post` adds: the author always sees their own post; everyone else sees it only when the state is `published` (and `limited` posts stay out of ranking and Discover).
   - The state can only be set by SECURITY DEFINER functions. The client never supplies it, and a column grant stops direct updates.
   - Apply the same column to `comments` and later `recap_assets`.
2. **Soft removal replaces hard delete.** Change `staff_remove_content` to set the state to `removed` and keep the row for appeal and evidence. Retention then purges removed items after N days, using the existing `retention_policies` cron.
3. **One decision log.** A new `moderation_cases` table plus `moderation_decisions`, modelled on the event sales-review decision log. It is linked to `reports`, not a replacement for them. AI signals are stored per case (model, category, score); human decisions are stored separately. `report_triage` remains and feeds cases.
4. **Fail closed.** If a scan can't run (provider outage or budget exhausted), new **media** posts stay `pending` and the author sees "Checking your post". Text-only posts from established accounts may publish while a retry queue runs. That rule is yours to approve.
5. **Account enforcement.** `account_restrictions(user_id, kind ∈ warn/limit_posting/suspend, until, case_id)`, checked in the post and comment insert policies. Appeals go to `moderation_appeals`, one per decision.
6. **Child safety.** CSAM is never stored in VYBE test fixtures. Tests use synthetic labels and mocked provider responses only. A real match goes to a restricted evidence hold with legal reporting, following Cloudflare's guidance; this needs a named responsible person (BLOCKED).
7. **Home revolution.** Build it on existing tables: the `posts` + `post_views` + `feed_affinity` ranking from this PR, community polls and challenges (migration 69) and recaps. Ranking simply excludes anything not `published` and downweights `limited`.

## 4. Risks

- **Hard deletes today** destroy evidence and make appeals impossible. This is the highest-priority fix.
- **No pre-publication scanning.** Harmful media is visible until someone reports it.
- **Language coverage.** Llama Guard is weak or unknown for South African languages. Expect false negatives; keep human review and reporting. No zero-error claim is made.
- **Under-13 check is self-declared.** Real age assurance needs a vendor and legal review (POPIA s.35 on children's information). BLOCKED on legal advice.
- **Guidelines** must be written for VYBE and reviewed by a lawyer (POPIA, Films and Publications Act, Cybercrimes Act). I can draft them, labelled "draft, not legal advice".
- **Cost.** Scanning every view would be wasteful, so scan once per upload. Image and video scanning at volume could exceed the free Neuron allowance; the existing budget ledger caps spend.

## 5. Implementation sequence (each phase is tested on PGlite and in the browser, then needs your approval to go live)

| Phase | Scope | Production impact |
|---|---|---|
| 1 | `moderation_state` on posts and comments (default `published`), `can_view_post` update, soft removal, cases/decisions/audit, admin case view | Additive migration. Existing content unchanged. |
| 2 | Text scanning on create (Llama Guard via the existing worker), `pending` → `published`/`limited` rules, fail-closed for media | Uses Workers AI budget; needs your OK on thresholds |
| 3 | Account restrictions, warnings, appeals UI, notifications using the existing notifications table | Additive |
| 4 | Media: Cloudflare CSAM tool (you enable it), image/video keyframe checks, audio transcription | Dashboard action by you; possible cost |
| 5 | Community guidelines page (draft, pending legal review), teen defaults | Content needs legal sign-off |
| 6–7 | Home innovations (Choose, Ripple, Challenges, Time Capsule, Reaction Spectrum and so on), safety-aware ranking | Feature work on existing tables |

## 6. Status of the 18 deliverables

| # | Deliverable | Status |
|---|---|---|
| 1 | Infrastructure audit | VERIFIED (this document; production data counts BLOCKED) |
| 2 | Community guidelines | PROPOSED (draft needs legal review) |
| 3 | Quarantine lifecycle | PROPOSED (§3.1) |
| 4 | Text moderation | PROPOSED (Llama Guard, §2) |
| 5 | Image moderation | PROPOSED / BLOCKED (CSAM tool needs you; no calibrated classifier verified) |
| 6 | Video moderation | PROPOSED |
| 7 | Audio moderation | PROPOSED |
| 8 | Decision engine | PROPOSED (§3.3–3.4) |
| 9 | Moderator centre | PARTIAL (Admin › Reports exists) |
| 10 | Reporting | PARTIAL (exists; needs categories and case links) |
| 11 | Appeals | PROPOSED; impossible today because of hard deletes |
| 12 | Enforcement | PARTIAL (blocks, live bans, community bans; no account restrictions) |
| 13 | Child safety / age assurance | PARTIAL (13+ self-declared) / BLOCKED (vendor, legal) |
| 14 | Home feed innovations | PROPOSED (Phase 6–7) |
| 15 | Safety-aware ranking | PARTIAL (learning and views shipped in PR #62; state filter pending) |
| 16 | DB/RLS plan | PROPOSED (§3) |
| 17 | Cost plan | PROPOSED (§2, existing budget ledger) |
| 18 | Testing plan | PROPOSED (PGlite RLS tests, mocked provider responses, no real harmful material) |

## 7. Decisions needed from you before Phase 1

1. Approve Phase 1: an additive migration on `posts`/`comments`, with soft removal replacing hard delete.
2. Fail-closed rule: should text-only posts from established accounts publish while a scan is pending, or wait?
3. Will you enable Cloudflare's CSAM Scanning Tool on the VYBE zone (a dashboard action with terms only you can accept)?
4. Who is the named person for legal reporting and evidence holds?
