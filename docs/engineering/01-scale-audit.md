# VYBE scale audit

Date: 2026-12-28. Branch `claude/laughing-darwin-n90hz2`, starting at `75aa73c`. Companion files: [02-architecture-and-adrs](02-architecture-and-adrs.md), [03-capacity-and-cost](03-capacity-and-cost.md), [04-operations](04-operations.md).

## Verdict: PRODUCTION READY WITH RESTRICTIONS

VYBE can run at its present size. It is **not** shown to handle 10 million registered users, and this report does not claim it.

Restrictions:

1. **Update 131 is not applied to production.** Without it, four main screens time out by 500,000 members (measured below), and event-wide notifications silently stop after 5,000 people.
2. **No load test has run on real infrastructure.** Every number here comes from Postgres 16 on a 4-core container shared with the load generator. Production is Postgres 17 behind Supabase's API layer, which was not tested.
3. **More than about 10,000 people online at once** needs a Supabase Enterprise realtime limit first ([03](03-capacity-and-cost.md)).
4. The open items at the end.

Labels: **VERIFIED** (measured, tested or read in code this session), **PARTIAL**, **INFERRED**, **PROPOSED**, **BLOCKED**.

## How it was measured

`scripts/load/setup.sh` builds a throwaway local database from all migrations and fills it with made-up data; `scripts/load/run.sh` measures it. Both refuse any host but the local machine. The main database had 500,000 members, 1.5 M friendships, 1.56 M follows, 1 M posts, 2.5 M reactions, 100,000 plans, 1 M RSVPs, 800,000 comments, and 1 M each of notifications, messages and queued events (3.6 GB). Calls ran as a signed-in member with the 8-second limit used as the failure line. The big database was seeded by hand with the same statements the scripts now hold; the scripts themselves were run end to end at 50,000 members.

## What was found and fixed (VERIFIED, update 131)

"After" includes about 40 ms to open a connection.

| Area | Before | After | Cause |
|---|---|---|---|
| Home suggestions (`feed_suggestions`) | over 8 s, times out | 148 ms | ranked every member and every plan |
| People you may know | over 30 s | 108 ms | counted mutual friends for every member |
| What's worth doing next | 8–10.5 s | 53 ms | started from every upcoming plan |
| Search, all kinds | 4.8–6.9 s | 61 ms | row security keeps "contains" searches off any index |
| Search posts | 27.3 s | 84 ms | same |
| Discover search | 6.4 s | 166 ms | same |
| Discover's popular posts | 2.9–3.6 s | 91 ms | counted reactions on 21 days of posts |
| Public discussions | 418 ms | 89 ms | friendship checked per comment |
| Trending | 1,054 ms | 102 ms | six counts per plan; read every past plan |
| Ticket sales, 32 buyers at once, 50,000 already sold | 7 orders/s | about 300 orders/s | added up every order while holding the stock lock |
| Issuing tickets on payment | 10.3 ms | 2.7 ms | counted every sale of the last hour |

Defects, not only speed:

| Defect | Effect | Evidence |
|---|---|---|
| **`notify_many` dropped everyone after the first 5,000 recipients** | People would not hear that their event was cancelled | Test sends to 12,003 and reaches everyone once; 59,998 delivered in 2.7 s locally |
| **Payments and buyers could deadlock** on orders with two ticket types | A payment confirmation fails and waits for the provider to retry | 32 buyers, payments and expiries at once: 30 failures in 88 before, 0 in 85,468 after |
| **Trending took the 400 soonest plans in the country, then kept the nearby ones** | The more VYBE lists elsewhere, the fewer local plans a member sees (7 near Cape Town where 329 qualified) | Test: 450 sooner plans far away no longer hide a nearby one |
| Event queue drained 500 a minute | A backlog never clears on a busy day | Now up to 20,000 a minute, stopping after 40 s |

Same answers as before: country-wide ranking identical for all 400 plans for 5 members; Home suggestions identical for the member compared; stock equals a full recount after every state change and after the race. Deliberate differences, at scale only: Discover's popular posts use the newest 20,000 reactions, discussions the newest 50,000 comments, and suggested people come from friends of friends, recent followers and the 1,000 newest members. The Plans search tab now lists upcoming plans only.

## The five core systems

| System | State | Evidence |
|---|---|---|
| Caching | **VERIFIED, kept.** Files at the edge through the signed media Worker; suggestions kept 5 minutes on the phone; Home and billboard shown from cache and then refreshed. No shared cache was added: after the fixes nothing measured needs one ([ADR 5](02-architecture-and-adrs.md)) | code |
| Background queues | **VERIFIED, extended.** Outbox tables for push, email and domain events, run by pg_cron. Added a queue for large notification sends | tests |
| Database indexes and queries | **VERIFIED.** Table above | load scripts |
| Reliable event delivery | **VERIFIED.** Payments use idempotency keys, a repeated provider notice issues tickets once, outboxes retry with an attempt limit, notifications carry a dedupe key | race test, `tests/db` |
| Horizontal scaling | **PARTIAL.** The app and media tiers have no state and scale by themselves. The database is one primary; read replicas are the next step and are not in place | [03](03-capacity-and-cost.md) |

## Security and privacy

| Check | Result |
|---|---|
| Tables without row security | 0 (VERIFIED on a database built from the migrations) |
| Privileged functions without a fixed `search_path` | 0 (VERIFIED) |
| Privileged functions a signed-out visitor can call | 9: public settings, a username check, and AI-worker calls that require a key (VERIFIED) |
| New search functions | Apply the read rules of people, posts and plans; tests cover blocks, friends-only and removed posts, and invited guests (VERIFIED) |
| New tables and jobs | Members get "permission denied" (VERIFIED) |
| Card details | No card number or CVV columns (VERIFIED); PayFast and Ozow collect them |
| Known dependency vulnerabilities | 0 in shipped packages (VERIFIED, `npm audit`) |
| `is_blocked` can be used to probe who blocked whom (V-15) | Open, not checked again |
| POPIA: retention, deletion and export on live data | **BLOCKED**: production is not reachable from this session. Not a legal opinion |

## Mobile and weak connections

The start-up download is 268.8 KB compressed against a 270 KB limit (VERIFIED). Little room is left: the next feature needs a saving first. Request time limits, data-saver behaviour and duplicate-post protection were already in place. Nothing was measured on a real phone (**BLOCKED**, needs a device).

## Tests run on the final code

| Check | Result |
|---|---|
| Types, headers, production build, size budget | pass |
| Unit tests | 701 pass |
| Database tests | 845 pass, 16 of them new |
| Browser checks (network, share, discover, social), against a mocked server | all pass; run after the client change, before the last database-only edits |
| Ticket race: 32 at once buying, paying twice and expiring | stock never oversold, every paid order has the right tickets |
| Undo update 131, then apply it again | every function restored exactly |

## Open risks and blockers

| # | Item | Status |
|---|---|---|
| 1 | Apply update 131 to production | Needs the owner's approval |
| 2 | Load test on a Supabase staging project of production size, including 50,000 and 250,000 people at once | **BLOCKED**: no authorised staging project |
| 3 | Realtime limit of 10,000 connections | Needs a Supabase contract before that size |
| 4 | Crash reporting (V-12) | Open, **PROPOSED** |
| 5 | Long feeds are not trimmed (V-04) | Open |
| 6 | 118 foreign keys have no index. Slow only when the row they point to is deleted | **PROPOSED**: add when a delete is seen to be slow |
| 7 | A restore from backup has never been rehearsed | **PROPOSED**, see [04](04-operations.md) |
| 8 | A very popular plan (50,000 or more replies) makes Trending count them all | INFERRED; store the counts when plans reach that size |
