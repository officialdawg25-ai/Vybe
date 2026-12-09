# VYBE Intelligence — Phase 0 audit, architecture, costs and plan

Date: 2026-12-09. **Nothing in this document has been built or changed in production.** It is for approval.

Labels: **VERIFIED** (seen in the repo, a run log, the Cloudflare account or Cloudflare's own docs today) ·
**PARTIAL** (part seen) · **INFERRED** (follows from what was seen, not checked) · **PROPOSED** (a recommendation) ·
**BLOCKED** (cannot be checked from here; says what is needed).

## 1. What exists today

| Area | Finding | Status |
| --- | --- | --- |
| AI in the app | None. No model calls, no AI SDKs, no `env.AI`, no gateway code anywhere in `src/`, `supabase/` or `scripts/`. | VERIFIED |
| The `vybe` Worker | Static assets only (`wrangler.jsonc`: `assets` + SPA fallback, observability on). No Worker code, no bindings. | VERIFIED |
| Cloudflare account | 10 Workers in the account. Besides `vybe`, two are AI-shaped by name: `ai-pulse-grow-source-ingestion` and `institutional-ai-terminal`. | VERIFIED (list) |
| Shared Workers AI allowance | The 10,000 free Neurons/day are **per account**, shared by every Worker in it. Whether the two AI Workers above use Workers AI, and how much, is not visible with the tools in this session. | VERIFIED (docs) / **BLOCKED** (their usage: Cloudflare dashboard → AI → Workers AI, or an API token with Analytics read) |
| Account plan (Workers Free or Paid) | Not visible from here. | **BLOCKED** (dashboard → Workers → Plans) |
| AI Gateway | You created one ("default" is also auto-created on first authenticated request, per your screenshot). I cannot list gateways with the tools here. | PARTIAL (your screenshot) / BLOCKED (settings) |
| Server code pattern | All server logic and secrets live in Supabase Edge Functions; workers authenticate to the database with a key in `vybe_private.workers` (email, push). | VERIFIED |
| Money | Double-entry `journal_entries` / `journal_lines` plus `ledger_entries` (append-only), payments only marked paid by verified PayFast / Ozow notifications. | VERIFIED |
| Plans | `plans` + `subscriptions` (written only by verified provider webhooks); creator plans Free / Pro / Studio with Pro and Studio **inactive and unpriced** by design. | VERIFIED |
| Admin + audit | Admin role checks (`is_admin()`), audit logs per domain. | VERIFIED |

## 2. Prices (re-verified today from developers.cloudflare.com)

| Item | Price | Status |
| --- | --- | --- |
| Workers AI | **$0.011 per 1,000 Neurons**; **10,000 Neurons/day free** on Free and Paid; Free plan cannot exceed 10,000/day (requests fail). Resets 00:00 UTC. | VERIFIED |
| Workers Paid | from **$5/month**; needed to go beyond 10,000 Neurons/day. **Not proposed** — you said not to upgrade. | VERIFIED |
| Paid-only models | kimi-k2.6, kimi-k2.7-code, glm-5.2 (and glm-5.3, inkling-2-small) need Paid or prepaid gateway credits → **excluded**. | VERIFIED |
| AI Gateway | Core features (analytics, caching, rate limiting) **free**; gateways created after 24 Sep 2026 log into Workers Logs (Workers Logs pricing). Spend limits and custom metadata exist. | VERIFIED |
| Prepaid AI Gateway credits / Unified Billing | Exists; **not proposed** (it is a paid fallback). | VERIFIED |

Per-model rates used below (Neurons per million tokens, input / output):

| Model | Input | Output | Use |
| --- | --- | --- | --- |
| `@cf/ibm-granite/granite-4.0-h-micro` | 1,542 | 10,158 | classify, short labels |
| `@cf/meta/llama-3.2-3b-instruct` | 4,625 | 30,475 | short rewrites (**planned deprecation 20 Nov 2026 — avoid**) |
| `@cf/zai-org/glm-4.7-flash` | 5,500 | 36,400 | default writer (Free plan, function calling, 100+ languages) |
| `@cf/google/gemma-4-26b-a4b-it` | 9,091 | 27,273 | longer output, vision (Free plan) |
| `@cf/baai/bge-m3` (embeddings) | 1,075 | — | Discover matching |
| `@cf/google/embeddinggemma-2` | 154 | — | cheapest embeddings |

## 3. What a request costs (INFERRED from the rates above; measured numbers replace these in Phase 2)

| Request | Tokens in / out | Neurons | USD |
| --- | --- | --- | --- |
| Caption / bio rewrite (glm-4.7-flash) | 600 / 250 | ~12.4 | ~$0.00014 |
| Recap title + description (gemma-4-26b) | 1,500 / 400 | ~24.5 | ~$0.00027 |
| Report triage label (granite micro) | 600 / 50 | ~1.4 | ~$0.00002 |
| Embed one profile or post (bge-m3) | 300 / — | ~0.3 | ~$0.000004 |

**What the proposed budget buys per day:** 7,000 Neurons ≈ 560 rewrites, or ≈ 285 recap drafts. A free user's 100
Neurons ≈ 8 rewrites. That is small: on the free allocation VYBE Intelligence is a **pilot**, not a mass feature. And if
the other two AI Workers in the account use Workers AI, VYBE's real share is less than 7,000 — the global cap must be
enforced by VYBE itself (it is, below), and the reserve protects the other Workers.

## 4. Architecture (PROPOSED)

```
App ──(Supabase JWT)──▶ Worker "vybe-intelligence"  ──env.AI.run(model, input, {gateway:{id:"default"}})──▶ Workers AI
                         │  1. verify JWT (Supabase JWKS)                  (AI Gateway: analytics, cache, rate limit)
                         │  2. ai_reserve()  ─┐
                         │  3. run model      │  Supabase (worker key, not the service role)
                         │  4. ai_settle()  ──┘  ledger, budgets, kill switches, audit
```

- **One orchestrator Worker, separate from the site Worker.** `vybe` stays static. A new Worker
  `vybe-intelligence` gets the `AI` binding (no Cloudflare API token needed) and calls models through the existing
  gateway `default`. The site calls it at its own route.
- **Model registry** in the database (`ai_models`: id, Neuron rates, enabled, Free-plan-only flag) and per-feature
  routes (`ai_features`: model, max input/output tokens, Neurons ceiling per request, enabled). Changing a model is a
  row change, not a deploy.
- **Credits ledger** (`ai_credit_ledger`, append-only like `ledger_entries`): grants, reservations, settlements and
  refunds in Neurons, each with an idempotency key `unique(user_id, idem_key)`.
  - `ai_reserve(feature, idem_key, input_tokens)` — security definer, worker key: checks kill switches, the global
    daily cap, the user's daily allowance + purchased balance, the per-request ceiling; writes a *reservation* for the
    worst case (input + max output at the model's rate) in one transaction with `for update` on the day row. Same key
    twice = same reservation (no double charge on retry).
  - `ai_settle(reservation, actual_neurons)` — books the **measured** cost (from usage the model returns) and
    releases the rest. Unsettled reservations expire after 10 minutes and are released.
  - **Not money.** Credits bought with Rands go through the existing checkout and journal; the credit grant is written
    only by the verified payment notification, referencing the order. No second payment ledger.
- **Global budget**: `ai_budget_days` (UTC day, cap 7,000, reserve 3,000, used, reserved). When the cap is reached,
  every feature returns "VYBE Intelligence is resting until 02:00 (SAST)" — the reset is 00:00 UTC.
- **Kill switches** (admin, audited): global off, per-feature off, per-model off, per-user block. Plus AI Gateway rate
  limiting as a second fence.
- **Privacy**: zero-data-retention models only (all six above are ZDR); prompts never include chat content (chats are
  end-to-end encrypted), emails or phone numbers; gateway logging set to metadata only; nothing stored but the
  output the user keeps.
- **No paid fallback.** When Workers AI errors or the budget is spent, the feature says so; nothing is routed to a
  paid provider.

## 5. Features against the five questions (PROPOSED order)

| Feature | Problem | Why AI | Measured cost | Recovery / revenue | When budget is exhausted |
| --- | --- | --- | --- | --- | --- |
| **Expression assistant** (caption, bio, event description: rewrite / shorten / tone) | blank-page posts; weak event pages sell fewer tickets | rewriting is what small LLMs do well | ~12 N/request (to be measured) | more completed events and posts; Plus allowance | button hidden with "resting" note; manual writing unchanged |
| **Recap Director** (title, description, highlight order from captions + metadata) | recaps published without context | summarising many items | ~25 N | recaps drive return visits; Creator allowance | recap publishes without suggestions |
| **Discover matching** (embeddings for people / communities / opportunities) | relevance today is rules only | semantic similarity | ~0.3 N/item, batch nightly | better retention; no per-user charge | falls back to today's rules (already built) |
| **Community assistant** (draft rules, welcome post, weekly digest for admins) | admins write the same posts repeatedly | drafting | ~15–25 N | Business / community plans later | admins write by hand |
| **Opportunity assistant** (structure a brief; applicant cover note) | unclear briefs, empty applications | drafting + structure | ~15 N | better fill rate on paid opportunities | manual |
| **Report triage** (label reports for moderators, never acts alone) | queue order | classification | ~1.5 N | moderator time | queue in date order (today) |
| **Artist assistant** (release notes, press bio) | — | drafting | ~20 N | Creator plan | manual |

Phase order: 1 = registry, ledger, budgets, kill switches, Worker, admin; 2 = Expression (measure real Neurons);
3 = Recap Director; 4 = Discover embeddings; 5 = Community; 6 = Opportunity + Report triage; 7 = Artist + plans.

## 6. Tiers and packs (PROPOSED numbers — need your commercial approval; nothing will be charged)

| Tier | Price | Daily Neurons | ≈ rewrites/day | Our cost at Paid rates/month |
| --- | --- | --- | --- | --- |
| Free | R0 | 100 | 8 | ≤ $0.03 |
| Plus | R39/month | 1,000 | 80 | ≤ $0.33 |
| Creator | R89/month | 2,500 | 200 | ≤ $0.83 |
| Studio | R179/month | 6,000 | 480 | ≤ $1.98 |
| Business | custom | contract | — | — |

The margin per tier is large, **but** any paid tier beyond the pilot needs more than the account's 10,000 free Neurons
a day, i.e. Workers Paid ($5/month + usage). On the free allocation, only ~7 Plus users at full daily use fit in
7,000 Neurons (or 70 Free users). So: tiers stay **switched off** (like Pro and Studio today) until you approve both the prices and the
Cloudflare plan. ZAR↔USD rate and payment-provider fees are **not verified** here and must be set at approval time.

## 7. What I need from you

1. **Approve the architecture** in §4 (separate `vybe-intelligence` Worker; ledger in Supabase with a worker key).
2. **Approve the budget**: global 7,000 / reserve 3,000 Neurons a day, Free users 100 a day — knowing the 10,000 is
   shared with the other Workers in the account. Or tell me those two AI Workers don't use Workers AI.
3. **Confirm the plan** (Free or Paid) from the dashboard; I will not change it.
4. **Approve Phase 1** (no user-facing AI yet: tables, functions, Worker, admin switches, tests) and **Phase 2**
   (Expression assistant for everyone on the Free allowance, measured).
5. Tiers and packs stay off until you approve prices separately.

---

## Built: Phase 1 and Phase 2 (approved)

**Phase 1 — accounting, no AI on its own** (migration 66, update 70)
- `ai_settings`: one row. Global switch, members' daily cap **7,000**, reserve **3,000**, **100** Neurons per member per day, saving up to **3 days** of unused help, 6 requests per member per minute. `ai_admin_set` refuses cap + reserve above 10,000 (no paid use).
- `ai_models` (Neuron rates from Cloudflare's price list) and `ai_features` (model, input/output token limits). A request holds the feature's worst case before the model runs and is charged the real tokens afterwards.
- `ai_wallets`: today's use plus **saved** credit. Unused allowance from the last active day and every idle day is saved, capped at `rollover_max_days × free_daily`. Charges come from today's allowance first, then saved credit. Saved credit never lets VYBE as a whole go over its cap: when the platform reaches 7,000 it rests until 00:00 UTC and saved credit waits.
- `ai_requests` + `ai_ledger` (append-only, enforced by a trigger): hold → charge or release, rollover, with `unique(user_id, idem_key)`. Stale holds are released after 5 minutes.
- `ai_reserve` / `ai_settle` are called by the Worker **as the member** (their JWT) **plus the Worker key** (`vybe_private.workers`, row `ai`). No service-role key exists in the Worker; the app cannot call them because it never has the key.
- Kill switches: global, per feature, per model, per member (`ai_admin_member`). All admin changes go to `audit_log`.
- Worker `vybe-intelligence` (`workers/intelligence`), deployed by `.github/workflows/deploy-intelligence.yml`, which reads the key from the database and stores it as the Worker secret `AI_WORKER_KEY` (masked). Calls go through AI Gateway `default` with `collectLog: false`, so drafts are not stored in gateway logs.
- Admin → Intelligence: today's measured Neurons, 14 days, per-feature average, switches, budget.

**Phase 2 — Writing help** (`src/components/WriteHelp.tsx`)
- In the post composer, the quick composer, the profile bio and the event description. Fix / clearer / shorter / warmer / rewrite, using `glm-4.7-flash` (zero data retention) with thinking off.
- Only the text in the box is sent. The suggestion is shown first; the field changes only on "Use this".
- Shows the member's remaining help (including saved), and honest "resting" and "switched off" states.

**Neurons are VYBE's only — what that needs.** The free 10,000 Neurons a day belong to the Cloudflare **account**, not to a Worker. The account also holds other projects' Workers (`ai-pulse-grow-source-ingestion`, `institutional-ai-terminal`). The first was inspected and does not call Workers AI; the second's code could not be read through the API. VYBE's ledger enforces VYBE's own 7,000 cap, but it cannot stop another Worker in the same account from using the shared 10,000. The only way to make the Neurons strictly VYBE's is a **Cloudflare account used only by VYBE** (move the `vybe` and `vybe-intelligence` Workers there, or remove AI bindings from other projects in this account).

## Built: Phases 3–7

All of these draft or label only. A person reviews every draft and decides; nothing is posted, sent, published or actioned by the model. Every request is reserved and settled in the ledger like writing help, and the Worker reads context with the member's own session (`ai_ctx`), so it can only see what that member may see. Context is checked **before** anything is reserved, so a refused request spends nothing.

| Phase | Feature | Where | Pool |
|---|---|---|---|
| 3 | Recap Director: suggested title, story note and chapter ideas from the recap's details and accepted captions | Recap studio → Settings → "Suggest title & story" (managers only) | member |
| 4 | Discover matching: `bge-m3` embeddings of public bios, interests, community and opportunity descriptions (never posts or chats); "picked for you" people and communities | Admin → Intelligence → "Update Discover matching" (batches of 16); Discover → For you | system (bank) |
| 5 | Community assistant: rules, welcome post, weekly digest | Manage community; new community post (admins / announcers) | member |
| 5 | Opportunity helper: structure a brief from notes; draft a cover note from the applicant's own notes | Publish an opportunity; apply | member |
| 6 | Report triage: a suggested label and priority on open reports | Admin → Moderation → "Label with AI" | system (bank) |
| 7 | Artist assistant: press bio, release notes from the artist's notes | Creator HQ | member |

Members without an embedding keep the usual interest-based suggestions. Embeddings are deleted when the thing they describe is gone or no longer public. Migration 72 / update 76; Worker endpoints `POST /v1/assist` and `POST /v1/embed`.
