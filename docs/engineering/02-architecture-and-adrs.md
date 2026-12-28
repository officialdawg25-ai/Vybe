# VYBE architecture and decisions

## Today

```mermaid
flowchart LR
  P[Phone or browser<br/>React app, Capacitor shell] --> W[Cloudflare Worker<br/>app files, signed media links]
  W --> R2[(R2 private media)]
  P --> API[Supabase API<br/>PostgREST, Auth]
  P <--> RT[Supabase Realtime]
  API --> DB[(Postgres primary<br/>row security is the boundary)]
  RT --- DB
  DB --> Q[Outbox tables<br/>push, email, domain events]
  C[pg_cron, every minute] --> Q
  Q --> F[Edge Functions] --> X[Push, email]
  PAY[PayFast, Ozow] --> F2[Payment webhooks] --> DB
  P <--> LK[LiveKit]
  P --> S[Cloudflare Stream]
```

## Proposed, in the order the numbers call for it

```mermaid
flowchart LR
  P[App] --> W[Worker: files, media]
  P --> API[Supabase API]
  API -->|writes, own data| DB[(Primary)]
  API -->|Discover, search, feeds| RR[(Read replicas)]
  DB --> RR
  DB --> Q[Outbox and notification queue] --> F[Edge Functions]
```

Only the replicas are new. Sharding, a separate search service, Kafka and Kubernetes are not proposed: nothing measured needs them.

## ADR 1. A running stock count per ticket type
- **Problem:** each order added up every earlier order while holding the lock buyers queue on: 7 orders/s after 50,000 sales.
- **Decision:** `ticket_type_units`, kept by statement-level triggers and recounted nightly by `ticket_units_reconcile`.
- **Alternatives:** Redis stock (a second source of truth for money); a counter column on `ticket_types` (payments would wait for buyers again); a waiting room (still needed above about 300 orders/s for one ticket type).
- **Result:** about 300 orders/s. **Cost:** none. **Risk:** a count that drifts; the nightly job corrects and logs it. **Rollback:** `supabase/manual/update-131/rollback.sql`.

## ADR 2. Search inside Postgres, with visibility checked in the function
- **Problem:** row security stops Postgres using an index for "contains" searches, so each search read whole tables.
- **Decision:** trigram indexes, used by functions that apply the same read rules themselves.
- **Alternatives:** Typesense, Algolia or Elasticsearch: monthly cost, a sync to run, and a second place where blocks and private posts must be enforced.
- **Result:** 27.3 s to 84 ms. **Cost:** disk, and slightly slower writes. **Risk:** the rules now live in two places; tests hold them together. **Revisit** when searches pass about 100 ms at the database, or need typo tolerance.

## ADR 3. A queue for large notification sends
- **Problem:** recipients after the first 5,000 were dropped.
- **Decision:** `notify_backlog`, groups of 5,000 sent each minute, five attempts, dedupe key per person.
- **Alternatives:** Supabase Queues or SQS: a new system for one job the existing outbox pattern covers.
- **Cost:** none. **Rollback:** the rollback file first sends what is queued, and stops if anything is left.

## ADR 4. Rank a bounded set, not everyone
- **Problem:** suggestions and trending ranked the entire table on each visit.
- **Decision:** pick likely candidates through indexes, then rank only those.
- **Alternatives:** precomputed suggestions per member (millions of rows refreshed for people who may not return); a recommendation service.
- **Trade-off:** someone with no friends, followers or recent sign-up in common is no longer suggested.

## ADR 5. No Redis or other shared cache for now
- **Problem considered:** repeated reads on Home and Discover.
- **Decision:** none yet. Suggestions differ per member and already stay 5 minutes on the phone, so a server cache would rarely be hit.
- **Revisit** when Discover's shared counts pass 30% of database time, or a plan has 50,000 or more replies: store the counts per plan, refreshed every few minutes.
