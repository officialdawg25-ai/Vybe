# VYBE capacity and cost

**Measured** and **estimated** are kept apart. Registered users, monthly active users (MAU) and people online at the same moment are three different numbers.

## Measured

4 CPU cores, shared with the load generator, on the same machine as the database. 500,000 members except where noted.

| Load | At once | Per second | Average response |
|---|---|---|---|
| Open Home (6 queries) | 8 | 77 | 104 ms |
| Search | 16 | 572 | 28 ms |
| Discover (3 queries) | 8 | 37 | 217 ms |
| Ticket drop on one ticket type | 32 | 292 orders | 110 ms |
| Ticket race (small types, 50,000 members) | 32 | 2,050 actions | 95% within 53 ms |

Before the Trending and suggestion work, Home managed 49 a second on this machine. A ticket drop with 10,042 lapsed holds waiting fell to 28 orders/s and recovered when they were expired, so the every-minute expiry job matters.

**Not tested (BLOCKED):** anything on Supabase itself, the API layer, realtime, soak tests, and 10,000, 50,000 or 250,000 real connections.

## Estimated: how much database is needed

Assumptions to replace with real figures: 20% of MAU open the app each day, 5 times; one visit costs 150 ms of CPU (Home about 52 ms, the rest browsing); the busiest moment is 5 times the average; the database stays at or under half load. One Supabase vCPU is assumed equal to one core here.

| Scenario | Visits/s at peak | Cores needed | Supabase size |
|---|---|---|---|
| 10,000 MAU | 0.6 | under 1 | Small |
| 100,000 MAU | 6 | 2 | XL (4 vCPU) |
| 1 million MAU | 58 | 17 | 8XL (32), one replica |
| 10 million registered (3 million MAU) | 174 | 52 | 16XL (64), one replica |

People online at once, each doing something every 30 seconds at 20 ms:

| Online at once | Cores in use | What it needs |
|---|---|---|
| 10,000 | 7 | 4XL. At the published realtime limit |
| 50,000 | 33 | 16XL. Enterprise realtime limit |
| 250,000 | 167 | More than one 16XL: at least 5 replicas at half load. Enterprise limits. Not shown to work |

**First ceiling: realtime.** Every open app holds a connection. Supabase publishes 10,000 at once for Pro without a spend cap, and for Team. With 5-minute visits that is roughly 600,000 MAU, before the database runs out.

**One ticket type sells about 300 orders/s.** A drop with more demand needs a waiting room.

## Estimated: monthly cost in US dollars

| | 10k MAU | 100k MAU | 1M MAU | 10M registered (3M MAU) |
|---|---|---|---|---|
| Supabase plan | 25 | 25 | 25 | 25 |
| Database, with replica from 1M | 15 | 200 | 3,740 | 7,460 |
| Active-user charge ($0.00325 above 100k) | 0 | 0 | 2,925 | 9,425 |
| API traffic (150 KB a visit, $0.09/GB above 250) | 0 | 20 | 380 | 1,190 |
| Realtime ($10 per 1,000 at peak above 500) | 0 | 15 | 170 | 520 |
| Media storage (50 MB per MAU, $0.015/GB) | 10 | 75 | 750 | 2,250 |
| Media reads and Worker requests (50 per visit) | 10 | 90 | 990 | 2,970 |
| **Total, rounded** | **60** | **425** | **9,000** | **24,000** |

Not included: LiveKit, Cloudflare Stream, email, SMS, maps, AI moderation, payment fees, a Team or Enterprise plan, and staff. Video and live streaming could cost more than everything above. Large customers negotiate; treat these as list-price order of magnitude.

Prices checked 2026-12-28: [Supabase pricing](https://supabase.com/pricing), [Supabase compute](https://supabase.com/docs/guides/platform/compute-and-disk), [Supabase realtime limits](https://supabase.com/docs/guides/realtime/limits), [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/), [Cloudflare Workers](https://developers.cloudflare.com/workers/platform/pricing/). The replica price (same as the primary) comes from a third-party page.

## Repeat the measurement

```bash
SCALE=1 scripts/load/setup.sh vybe_load     # 500,000 members, several minutes; SCALE=0.1 takes 30 seconds
scripts/load/run.sh vybe_load               # about a minute
```

Needs a local Postgres 16 or newer with the citext, pgcrypto and pg_trgm extensions.
