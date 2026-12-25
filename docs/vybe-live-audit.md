# VYBE Live: audit and commercial feasibility (Phases 0 and 1)

Date: 2026-12-25, against `main` 3413881. Labels: **VERIFIED** (inspected, or tested against fakes where stated),
**PARTIAL**, **INFERRED**, **PROPOSED**, **BLOCKED**. No production data was changed. No test broadcast has been run.

## Corrections to the brief
- Production Supabase is `ukgtcungmisthtmknxni` (deploys, database updates and app code). `cywttshtpktsynfopznj` is not
  used by this repository.
- Hosting is Cloudflare Workers Builds, not Pages.
- Most of the broadcasting core already exists (#123, `docs/event-broadcasting.md`): database update 127 applied
  (run 51779701575) and the `broadcast` function deployed (run 51779836476). The last 24 h of logs show no calls to it,
  so it has **never been seen working with a real encoder**.

## Capability matrix
| Capability | What exists | Status | Action |
|---|---|---|---|
| Events, organisations, ticketing | Existing tables, roles, RLS; ticket types with sales and quantities | VERIFIED | Keep |
| Online / hybrid / venue tickets | `ticket_types.access_mode`, door refusal in the database | VERIFIED (PGlite) | Keep |
| Payments, refunds, commission | PayFast, Ozow, orders, journal, processing fee per order | VERIFIED (existing) | Keep; test a broadcast purchase |
| Refund when a broadcast never happens | Promised in the draft terms; no automatic step | PARTIAL | Build |
| Ingest | Cloudflare live input, RTMPS and SRT, per broadcast, key never stored, rotate | PARTIAL (fake Cloudflare) | Test with OBS |
| Playback | Signed HLS (45 min), hls.js, reconnect | PARTIAL | Confirm signed live playback |
| Access control | Server entitlement, one device per ticket, heartbeat revocation | VERIFIED (PGlite) | Keep |
| Lifecycle | setup, ready, live, interrupted, ended, cancelled; state polled every 15 s only while a page is open | PARTIAL | Add scheduled check or webhooks |
| Control room | State, viewers, peak, minutes, restream | PARTIAL | Add health (bitrate, resolution) if the API gives it |
| Recording and replay | Automatic, 0–30 days, purge | PARTIAL | Add approve-before-publish |
| Rights and consent | Terms acceptance (DRAFT, needs legal review) | PARTIAL | Record rights holder, recording consent, downloads |
| Discovery | Card on the event page; not listed in STAGE or Discover | PARTIAL | Add |
| Notifications | One "live now" per ticket holder | VERIFIED (PGlite) | Add reminders |
| Chat, reactions, polls, announcements | None on the broadcast screen (VYBE comments and Realtime exist) | PROPOSED | Reuse them |
| Cost and revenue intelligence | Viewer minutes and delivery charges by month | PARTIAL | Per-event profit, estimate, budget, alerts |
| Organiser packages and streaming credits | Flat pricing: no setup fee, R5 per paid online-only ticket | PROPOSED | Owner decision |
| Sponsorship | Sponsored posts exist; nothing on broadcasts | PROPOSED | Later |
| VYBE-assisted production marketplace | None | PROPOSED | Later |
| Provider abstraction | The function calls Cloudflare directly | PROPOSED | Only if a second provider is chosen |

## Money risks found in the built system
1. **Free broadcasts have no funding source or total limit.** The cap is 100 viewers *at once*. A 4-hour free broadcast
   kept full is 24,000 minutes = $24 (about R444), paid by VYBE, and each event can have four.
2. **Free replays have no cap at all** (`broadcast_play_start` applies the limit only to live viewing).
3. **Long events can cost more than the R5 charge**: R5 covers about 4.5 hours of watching per online ticket.
4. **No spending alert** inside VYBE; a Cloudflare billing notification does not stop billing.

## Providers
| | Cloudflare Stream | AWS IVS | Mux | Dacast | Vimeo OTT |
|---|---|---|---|---|---|
| Ingest | RTMPS, SRT | RTMPS (check SRT) | RTMP, SRT (check) | RTMP | Enterprise for live |
| Delivery price | $1 per 1,000 minutes | per hour by resolution and region: **not retrieved** | 1080p about $1 per 1,000; first 100,000 minutes a month free | plan, then $0.09–0.30 per GB | quote |
| Encoding | free | input per hour (about $2 standard) | $0.025–0.05 per minute (sources disagree) | in plan | in plan |
| Storage | $5 per 1,000 minutes a month | S3 | about $3 per 1,000 minutes a month | per GB | in plan |
| Already in VYBE | yes, built | no | no | no | no |

Prices come from search results of the vendors' own sites on 2026-12-25; their pricing pages could not be opened from
this session (network policy), so confirm before contracting. SRT and protocol support for IVS, Mux and Dacast, DRM, geo
limits and South African playback quality were not verified (BLOCKED). Dacast and Vimeo are ready-made platforms that
would take over parts VYBE already owns.

Sources: [Cloudflare Stream Live](https://developers.cloudflare.com/stream/stream-live/),
[Cloudflare pricing](https://www.cloudflare.com/pricing.md), [Amazon IVS](https://aws.amazon.com/ivs/pricing/),
[Mux](https://www.mux.com/docs/pricing/overview), [Dacast](https://www.dacast.com/live-streaming-pricing-plans/),
[Vimeo OTT](https://vimeo.com/ott/pricing).

**Recommendation: stay on Cloudflare Stream.** It is built in, has one simple price and no encoding charge. Mux is
cheaper for small audiences because of its free minutes; revisit if monthly minutes stay under about 100,000.

## What a broadcast costs on Cloudflare (delivery, R18.50 to the dollar, assumed)
| Viewers | 1 h | 2 h | 4 h | 4 h if viewers stay 60% |
|---|---|---|---|---|
| 50 | $3 (R56) | $6 (R111) | $12 (R222) | $7 (R133) |
| 500 | $30 (R555) | $60 (R1,110) | $120 (R2,220) | $72 (R1,332) |
| 5,000 | $300 (R5,550) | $600 (R11,100) | $1,200 (R22,200) | $720 (R13,320) |
| 20,000 | $1,200 (R22,200) | $2,400 (R44,400) | $4,800 (R88,800) | $2,880 (R53,280) |
| 50,000 | $3,000 (R55,500) | $6,000 (R111,000) | $12,000 (R222,000) | $7,200 (R133,200) |

### Two-hour event, delivery only, other providers (same viewers, everyone stays):

| Viewers | Cloudflare | Mux 1080p | Dacast extra data |
|---|---|---|---|
| 50 | $6 | $3–6 | $12–40 |
| 500 | $60 | $3–6 | $122–405 |
| 5,000 | $600 | $503–506 | $1,215–4,050 |
| 20,000 | $2,400 | $2,303–2,306 | $4,860–16,200 |
| 50,000 | $6,000 | $5,903–5,906 | $12,150–40,500 |

Dacast assumes about 3 Mbps (22.5 MB a minute), before its plan's included data. Cloudflare's price does not change with
resolution. A 4-hour recording kept 30 days adds about $1.20. A replay watched by a fifth of the audience for half the
event adds about 10 %. Payment fees are separate and depend on the PayFast and Ozow agreements (recorded per order).

**Break-even per online viewer:** 2 hours R2.22, 4 hours R4.44, 8 hours R8.88. The current income is R5 plus the usual
5 % commission on the ticket.

## Proposed order of work (each needs your approval)
1. **Prove it works:** one test broadcast from OBS to a real event (no code).
2. **Close the money leaks:** a monthly free-minutes budget per organiser and platform, a cap on free replays, alerts,
   and a cost estimate before set-up. Database change.
3. **Viewer side:** list event broadcasts in STAGE and Discover, chat and announcements, reminders.
4. **Organiser side:** per-event profit view, replay approval, rights record, automatic refunds when a broadcast fails.
5. **Later:** packages and credits, sponsorship, production partners.
