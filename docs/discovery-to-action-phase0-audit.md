# VYBE Intelligence — Discovery-to-Action Engine: Phase 0 audit

Date: 2026-12-10. Status: **report only, awaiting approval.** No production code, migration, infrastructure or deployment was changed for this audit.

This one document stands in for the twelve files the brief lists (VYBE_INTELLIGENCE_AUDIT.md and the others). The brief allows this so the repository does not gain duplicate documentation. AI usage, models, prices and the budget are already covered in `docs/vybe-intelligence-phase0.md` (2026-12-09), so they are referenced here rather than repeated.

Labels: **VERIFIED** (seen in code, migrations, workflow logs or a primary source), **PARTIALLY VERIFIED**, **INFERRED**, **PROPOSED**, **BLOCKED** (could not be checked from this session).

---

## A. Executive assessment

- **VERIFIED.** VYBE already runs a working, explainable, rule-based discovery stack. It is built from Postgres functions under Row Level Security. Parts of it:
  - event ranking: `trending_events`, `event_rails`
  - suggestions: `feed_suggestions`
  - semantic matches: `discover_matches` over bge-m3 embeddings
  - learned rail and creator affinity: `feed_affinity`, with decay and member controls
  - post explanations: `post_why`
  - surprise discovery: `discovery_surprise`
  - next actions: `vybe_next`
  - intent matching: `intents`, `intents_semantic_sweep`
  - sponsored delivery with frequency caps
  - a domain-events outbox
- **INFERRED.** The real gap is not ranking itself. It is the loop between *what was shown*, *what the person did next*, and *whether it led to a real outcome* (a ticket, a booking, a join or an application). Nothing records which recommendations were shown, from which ranker version, in which position, or what they led to. Because of that, the existing rankers cannot be evaluated, compared or tuned safely.
- **PROPOSED.** Extend the existing systems rather than replace them, in three layers:
  - **PULSE:** collect signals and record exposures.
  - **DISCOVER:** candidate generation and ranking, reusing today's functions as candidate sources.
  - **MOMENTUM:** move from discovery to action through existing flows. Nothing is booked, paid or sent without an explicit tap from the person.
- No large language model is used as the primary ranker. Learning starts with transparent weights and offline evaluation. A bandit comes only after exposure logs exist.

## B. Verified environment

| Item | Finding | Label |
|---|---|---|
| App | React 18 + Vite web app wrapped in Capacitor 8.6.3 (Android/iOS). `package.json` contains no `expo` or `react-native`. **The brief's "Expo/React Native" does not match.** | VERIFIED |
| Hosting | Cloudflare Worker `vybe` (static assets), deployed by `.github/workflows/deploy.yml`. The brief's `vybeaccess.pages.dev` appears only in old docs; the current deploy does not use Pages. | VERIFIED |
| Database | Supabase project `ukgtcungmisthtmknxni`, used by every workflow. **The brief names `cywttshtpktsynfopznj`, which is not referenced by this repository's workflows.** Please confirm which project is meant. | VERIFIED (repo) / BLOCKED (whether the other project exists) |
| DB access from this session | Only through GitHub Actions (`db-update.yml` and others). I have no direct SQL access to production, so row counts, real volumes and live query plans were **not** inspected. | VERIFIED limitation |
| Edge functions | Supabase functions with shared handlers (`supabase/functions/_shared/handlers/*`), deployed by `deploy-functions.yml`. | VERIFIED |
| AI | Cloudflare Workers AI through the intelligence Worker, with a budget, ledger and credit bank (see `docs/vybe-intelligence-phase0.md`); embeddings are bge-m3. | VERIFIED (code) |
| Realtime/media | Supabase Realtime; LiveKit for live rooms and calls; Cloudflare Stream and R2 for media. | VERIFIED (code) |
| Migrations | 95 numbered migrations, applied through the numbered manual updates in `scripts/sql-updates.mjs` (latest: update 103, pending in PR #85). | VERIFIED |

## C. Existing functionality (discovery and personalisation)

| Capability | Where | What it does | Label |
|---|---|---|---|
| Home feed | `src/lib/feeds.ts`, `Home.tsx` | Newest first, everything RLS allows. `homeReason` explains each post. Suggestion rails sit at fixed slots in a weighted random order. | VERIFIED |
| Learned rail weights | migration 75, `engagement.ts` | `feed_affinity` (rail and creator scores, 21-day half-life, clamped −10..20). Members can read, clear or switch off learning (`my_feed_affinity`, `set_feed_learning`). | VERIFIED |
| View tracking | migration 75 | `post_views` kept for 90 days, `post_view_totals`, `post_insights` for authors, anonymous daily `ui_counts`. | VERIFIED |
| Feed controls | migration 73, `feedPrefs.ts` | Hide post, not interested, mute. | VERIFIED |
| Why / more like this | migrations 80 and 82 | `post_why` explains a post from real relationships. Friend activity is opt-in and excludes minors. | VERIFIED |
| Surprise | `discovery_surprise` | Content from outside your usual graph. | VERIFIED |
| Events ranking | migration 74, `eventRanking.ts`, `Discover.tsx` | `trending_events`, `event_rails`, `event_scores` with anti-manipulation rules. Weights live in `site_settings`, so they are explainable. Radius search by lat/lng. | VERIFIED |
| People/org suggestions | migration 27 | `feed_suggestions` for events, artist/creator orgs and profiles, ranked by shared interests and place, with dismissals. | VERIFIED |
| Semantic matching | migrations 72 and 93 | `ai_embeddings` (bge-m3), `discover_matches(kind)`, `intents_semantic_sweep`. Intents and plans are embedded. | VERIFIED |
| Next action | migration 84 | `vybe_next`: rule-based next steps with dismiss and snooze, behind `feature_switches`. | VERIFIED |
| Pulse / intents | migration 91 | `intents`, `my_pulse`, participation. | VERIFIED |
| Search | migration 90 | `search_all` (keyword), `action_links`, and the `domain_events` outbox. | VERIFIED |
| Sponsored | migration 36 | Paid boosts with admin review, `sponsored_feed` with a frequency cap, hide, `sponsored_why`, and impression and click counts (aggregates only). | VERIFIED |
| Opportunities | migrations 46 and 58 | Opportunities and applications. Matching goes through `discover_matches`. | VERIFIED |
| Safety | migration 76 | Moderation state, cases, restrictions and appeals; restricted content can be kept out of discovery. | VERIFIED |

## D. Missing capabilities

| Gap | Why it matters | Label |
|---|---|---|
| **Recommendation exposure log** (request id, surface, item, position, ranker and version, score, reason codes) | Without it, nothing can be evaluated, debiased or rolled back. Sponsored has counts only. | VERIFIED absent |
| **Outcome attribution** (exposure → open → save → RSVP/ticket/booking/join/apply) | The `domain_events` outbox exists but is not joined to exposures. | VERIFIED absent (join) |
| **Ranker versioning and offline evaluation** | Weights in `site_settings` are changed in place, with no versions or replay. | VERIFIED absent |
| **Unified candidate → rank → re-rank pipeline** | Each surface has its own function. There is no shared diversity, fatigue or fairness re-rank. | VERIFIED |
| **"Less like this" for creator/topic, and reset-all across surfaces** | `feed_affinity` covers rails and creators on Home. Events and Discover use separate dismissals. There is no single preference centre. | PARTIALLY VERIFIED |
| **Non-personalised mode switch for every surface** | Home is newest-first by default. Event rails still use location. No global "don't personalise" switch was found. | PARTIALLY VERIFIED |
| **Exploration policy** (bandit) | Rails use weighted random order but do not record propensities, so learning from them is biased. | VERIFIED |
| **Cold start for new creators/events** | Only `discovery_surprise` and recency help; there is no guaranteed exposure budget. | INFERRED |
| Real volumes and latencies | Needed for capacity and cost figures. | BLOCKED (no production SQL access) |

## E. Architecture recommendation (PROPOSED)

**PULSE — signals and exposures**
- One `rec_exposures` table, partitioned by day and kept 90 days to match `post_views`. Writes go through a single `record_exposures(jsonb)` definer function, batched like `record_engagement`, with rate limits and no PII beyond the user id.
- Outcomes reuse the `domain_events` outbox. A nightly job links an event to the latest exposure of the same item for the same user within an attribution window.
- Existing consent is respected: `set_feed_learning` off means exposures are still logged for safety/audit counts but are not used for personal learning.

**DISCOVER — candidates, ranking, re-ranking**
- Candidate sources are today's functions, unchanged: `event_rails`, `feed_suggestions`, `discover_matches`, `discovery_surprise`, friends' activity, communities and opportunities.
- A ranker function per surface scores with **versioned, explainable feature weights** stored in a new `ranker_versions` table (not overwritten in `site_settings`). Every score keeps its reason codes so `post_why`-style explanations stay true.
- A shared re-rank step enforces:
  - safety filters (moderation state)
  - blocks and mutes
  - creator diversity
  - fatigue (seen recently)
  - a small exploration share with logged propensity
  - a cold-start exposure floor for new creators/events
- Learning order: offline replay of logs → A/B by `ranker_versions` → only then an ε-greedy or LinUCB-style bandit on a few interpretable features (Li et al., 2010). No LLM in the ranking path. An LLM may only phrase an explanation from reason codes that already exist.

**MOMENTUM — discovery to action**
- Every recommended card can carry a real `action_link` that already exists: RSVP, buy a ticket through existing checkout, request a booking, join a community, apply. The action opens the normal flow with its confirmations.
- `vybe_next` becomes the "continue" surface: saved but not acted on, plans with friends, events close to selling out (from real stock only).
- **Never** auto-book, auto-pay, auto-message or auto-RSVP. Reminders and notifications respect the existing notification preferences and frequency caps.

## F. Data and event architecture (PROPOSED)

- `rec_exposures(id, user_id, surface, request_id, item_kind, item_id, position, ranker, ranker_version, score, reasons text[], propensity real, created_at)`, with RLS select only for the user and service role, and no client insert except through the function.
- `rec_outcomes` (materialised nightly): `exposure_id, outcome kind, occurred_at`, drawn from `domain_events`.
- `ranker_versions(ranker, version, weights jsonb, created_by, created_at, active)`, admin-only.
- Preference centre: extend `feed_affinity` kinds (topic, place, event category) and add `reset_my_recommendations()`, which clears affinity, dismissals and the exposure-derived personal features.
- Retention: exposures 90 days; outcome aggregates kept without user ids after that.
- Analytics are built only from real logged rows; there are no seeded or estimated numbers.

## G. Security and privacy assessment

- **VERIFIED.** Today's functions run as security definer with an explicit `search_path`, check `auth.uid()`, honour blocks, and keep minors out of friend activity. Clients cannot write affinity directly.
- **PROPOSED rules for the new work:**
  - No inference of protected or sensitive characteristics (health, religion, sexuality, ethnicity, political views) and no targeting on them.
  - Interests come only from what a person states or does on VYBE.
  - Minors get no behavioural personalisation beyond follows, and no sponsored targeting.
  - Location is used at city/radius precision only, never stored per exposure.
  - Exposure logs carry no free text or tokens.
  - No service keys or AI keys reach the client.
- **Legal (INFERRED, needs legal review).**
  - VYBE takes payments through PayFast and Ozow, so South Africa's POPIA is likely relevant.
  - If VYBE serves EU users, DSA Article 27 (explain the main recommender parameters and the options to change them) would apply to online platforms. Article 38 (a non-profiling option) applies only to very large platforms.
  - I make **no compliance claim**. A preference centre and a "not personalised" option are proposed because they are good practice.

## H. Cost and scalability assessment

- **INFERRED.** Exposure logging is the main new write load: roughly (cards shown per session × sessions). A batched function with day partitions keeps it within Postgres. Real numbers are **BLOCKED** until production counts are read (for example through a read-only workflow).
- **VERIFIED.** Ranking stays in SQL, so it adds no per-request AI cost. Embeddings already exist and are budgeted under the intelligence ledger.
- **PROPOSED.** Nightly outcome joins and offline replay run as a scheduled workflow or cron function. Bandit updates are small matrix operations per feature set, not model training.
- No plan, billing or paid AI fallback changes are proposed.

## I. Phased implementation plan (PROPOSED)

| Phase | Scope | Exit check |
|---|---|---|
| 1 | Exposure logging on Home rails, Discover event rails and suggestions; `ranker_versions` seeded from current weights (behaviour unchanged) | DB tests; logs appear; feed output identical before and after |
| 2 | Outcome linking from `domain_events`; admin view of real CTR → action rates per surface/version | Numbers reproduced from raw rows in tests |
| 3 | Shared re-rank (safety, diversity, fatigue, cold-start floor) behind a feature switch | Offline replay shows no safety regressions; switch on for staff first |
| 4 | Preference centre: less like this (creator/topic/category), reset all, not-personalised mode per surface | Browser checks; reset verified in DB |
| 5 | MOMENTUM: action links on recommended cards, `vybe_next` continuation, real-stock urgency only | No action without a tap; existing checkout and booking paths unchanged |
| 6 | Controlled experiments by version; small exploration bandit on interpretable features | Pre-registered metrics; rollback by version |

Success targets are not invented here. They will be set from the Phase 2 baselines.

## J. Approval requirements

Before any work begins I need:
1. **Approval of the approach** (extend, don't replace; no LLM ranking) and of Phase 1.
2. **Which Supabase project** is meant: `ukgtcungmisthtmknxni` (used by every workflow) or `cywttshtpktsynfopznj` (named in the brief).
3. Approval to add the new tables `rec_exposures` and `ranker_versions` (additive, non-destructive) with 90-day retention.
4. Whether a "not personalised" option should be on every surface, or only where personalisation happens.
5. Legal review of POPIA/DSA wording before any public explanation page.

## Research sources (verified on 2026-12-10)

- Covington, Adams, Sargin. "Deep Neural Networks for YouTube Recommendations." RecSys 2016. Two-stage candidate generation and ranking. https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/
- Liu et al. (ByteDance). "Monolith: Real Time Recommendation System With Collisionless Embedding Table." arXiv:2209.07663, 2022 (ORSUM @ RecSys 2022). Online training. https://arxiv.org/abs/2209.07663
- Meta. "How AI Influences What You See on Facebook and Instagram" (June 2023, 22 system cards) and the Transparency Center "Our approach to explaining ranking." https://about.fb.com/news/2023/06/how-ai-ranks-content-on-facebook-and-instagram/ · https://transparency.meta.com/features/explaining-ranking
- Li, Chu, Langford, Schapire. "A Contextual-Bandit Approach to Personalized News Article Recommendation." WWW 2010, doi:10.1145/1772690.1772758. LinUCB. https://arxiv.org/abs/1003.0146
- Singh, Joachims. "Fairness of Exposure in Rankings." KDD 2018, doi:10.1145/3219819.3220088. https://arxiv.org/abs/1802.07281
- EU Digital Services Act Arts. 27 and 38, and the EDPB guidelines 3/2025 on the DSA–GDPR interplay (v2). https://www.edpb.europa.eu/system/files/2026-09/edpb_guidelines_202503_interplay-dsa-gdpr_v2_en.pdf (secondary; check the primary text on EUR-Lex before relying on it).
- TikTok's own production ranking details are not published beyond Monolith and its public "How TikTok recommends videos" pages. I did not verify those pages in this session (**BLOCKED/INFERRED**).

---

## Phase 1 status (approved 2026-12-10)

Built in migration 96 / update 104:
- `ranker_versions` records the rules of each source as version 1: `home_rails`, `feed_suggestions`, `event_ranking`, `discovery_surprise`, `recency`, `shuffle` and `schedule`. Saving event weights creates a new `event_ranking` version, but only when the weights actually change.
- `rec_exposures` is written only through `record_exposures(jsonb)`:
  - signed-in people only, at most 100 items per batch and 3,000 per day
  - duplicates within one screen view are ignored
  - the server stamps the latest version
  - learning-off is recorded on each row
  - rows are kept 90 days (trimmed on each write and by a daily purge where pg_cron exists)
  - people can read only their own rows
  - `rec_exposure_summary` gives admins counts only
- On the client, `src/lib/exposures.ts` records a card once it is at least half on screen: Home rails (the rail and each card) and Discover → Trending (every tab).
- Ranking and order are unchanged. Browser checks confirm Trending keeps the same order and that Home, Discover and social still pass.

## Phases 2–6 status (2026-12-10, migration 98 / update 106)

- **Phase 2, outcomes:**
  - Tapping a recommended card records an open, both for the card and for its rail.
  - Every hour, `rec_outcomes_refresh` matches each card that was seen to the strongest real action taken within 7 days *after* it was seen. The actions are a paid ticket, an RSVP (going or maybe), a follow, a community join, an application, or a reaction, save or comment. A rail counts as "acted" when any card in it led to an action.
  - Admin → Performance → Recommendations shows shown → opened → acted for each surface, area, source and version, with rates. It also has "Match actions now".
- **Phase 3, shared re-rank** (`rerank` v1, `src/lib/recs.ts`). It never drops anything:
  - A card seen in 3 or more separate views over 7 days without being opened moves to the end.
  - The same owner never appears twice in a row when another fits within 3 places.
  - One item from the last 72 hours gets a place in the top 3.
  - Who gets it is set in `rec_config`: off, staff (the default) or everyone. Re-ranked rows are tagged `reranked`.
- **Phase 4, preference centre** (Settings → Your feed → Recommendations):
  - Personalisation can be switched off separately for Home suggestions and for Discover Trending. Off means base weights only, no People rail, no interest- or friend-based suggestions, and Trending shows plain counts with no Friends going.
  - Each learned creator can be forgotten on its own.
  - "Reset all recommendations" asks for confirmation first. It keeps hidden posts, mutes, blocks and the learning switch.
- **Phase 5, momentum:**
  - VYBE NEXT now includes "Still thinking about it?" for plans someone opened from a recommendation in the last 14 days but hasn't answered or bought. It's always the lowest priority, and dismiss and snooze work as usual.
  - "Few tickets left" appears only when real inventory has at most 10 units, or 10%, still on sale. It shows on Trending cards and in that VYBE NEXT item.
  - Nothing is booked, paid or sent automatically.
- **Phase 6, experiment:**
  - `home_rails` v2 multiplies each rail kind's weight by an upper-confidence factor from real action rates across everyone, clamped to between 0.5 and 2. Kinds with fewer than 20 shows keep weight 1.
  - People are assigned by a deterministic hash. The share starts at 0%; admins set 10, 20 or 50%.
  - Every rail exposure now records the probability it had of being placed where it was, so versions can be compared fairly.

Defaults when this went live: re-rank for staff only, experiment not running. Both are changed in Admin → Performance → Recommendations.
