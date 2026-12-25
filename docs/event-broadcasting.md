# Event broadcasting, venue tickets and online tickets

Status labels: **VERIFIED** (tested here, or the code path already runs in production), **PARTIAL** (built and unit-tested, but not yet seen working against the real service), **PROPOSED** (not built).

## 1. What it is, and why it is separate from VYBE Live

VYBE Live (`/app/live/:id`) is a WebRTC room on LiveKit: a camera in the app, guests, chat, and a cost per participant-minute. That suits creators going live from a phone. It does not suit a ticketed event broadcast with 2,000 paying viewers and a production desk at the venue.

Event broadcasts are a separate system:

| | VYBE Live | Event broadcast |
|---|---|---|
| Source | Phone camera in the app | Any encoder: OBS, vMix, Wirecast, Larix, ATEM Mini Pro, Teradek/LiveU/Kiloview hardware |
| Ingest | WebRTC (LiveKit) | RTMPS or SRT into a Cloudflare Stream live input |
| Viewing | WebRTC room | Adaptive HLS from Cloudflare's CDN, signed per viewer |
| Screens | `/app/live/:id` | `/app/broadcast/:id` (watch), `/app/broadcast/:id/control` (control room), console Broadcast tab |
| Access | follow / pass / ticket (`can_watch_stream`) | `broadcast_entitlement`: the ticket's access mode, or free with a cap |
| Data | `live_streams` | `event_broadcasts`, `broadcast_sessions`, `broadcast_recordings`, `broadcast_outputs` |

Nothing in VYBE Live was removed or changed. (Migration 119 briefly stopped venue-only tickets opening ticket-gated Live rooms; migration 121 restored the original rule, any ticket to the plan, because every ticket type became a venue ticket.)

## 2. Venue tickets and online tickets (migrations 119 and 121) VERIFIED in tests

Every ticket does one thing (migration 121, update 129). A ticket that did both could be used twice at once: one person at the door while someone else watched on the same account. `ticket_types.access_mode`:
- `venue` (default): door entry only. Never plays the broadcast.
- `hybrid`: **legacy only**. Kept for types sold before migration 121 for an event with a broadcast, so buyers keep what they paid for. Every other hybrid type became `venue`. The trigger refuses `hybrid` on any new type or change.
- `stream`: the broadcast only. Refused at the door by the `trg_admission_not_stream` trigger on `ticket_admissions`, so every check-in path (scanner, manual admit, offline sync) refuses it in the database and not only in the UI. Must be unseated.

Rules enforced in the database:
- A stream-only type can be created only once the event has a non-cancelled broadcast.
- A type's access mode cannot change once any ticket of it exists.
- `create_order` refuses stream-only items when there is no broadcast.
- A broadcast with stream-only tickets sold cannot be cancelled by the organiser while the event goes ahead (support handles it, so refunds follow).

## 3. Flow

```
Encoder (OBS/vMix/Larix/ATEM) --RTMPS/SRT--> Cloudflare Stream live input (recording on, signed URLs required)
                                                   |
broadcast Edge Function  <-- organiser: setup / ingest / rotate / end / outputs (can_manage_event checked)
   |   state: GET input at most every 15 s per broadcast (claimed with a compare-and-set on state_checked_at)
   |   play:  broadcast_play_start (as the viewer, RLS + entitlement) -> sign RS256 token (45 min) -> HLS URL
   v
Postgres: broadcast_set_state (service only) -> live / interrupted / ended, one notification per ticket holder
Viewer app: hls.js (or native HLS on Safari/iOS), heartbeat every 30 s (broadcast_heartbeat), token renewed at ~41 min
```

- **Stream keys** are never stored by VYBE. The control room reads them from Cloudflare when an organiser asks. Restream keys go only to Cloudflare. VYBE stores just the destination's host name. VERIFIED in unit tests.
- **Device limit:** one active device per ticket (a group ticket allows its group size, max 10). A new device ends the oldest session. The old device learns at its next heartbeat (`replaced`). Its signed URL keeps working until it expires (at most 45 minutes); that limit is stated, not hidden.
- **Free broadcasts** (`access = 'public'`): anyone who can see the event, capped at `free_viewer_cap` distinct viewers active in the last 75 s (default 100). Ticket holders and organisers are never capped.
- **Interruptions:** when the encoder drops, the status goes to `interrupted`, viewers see "reconnecting", and the same input resumes. Three hours past the scheduled end with no signal, the broadcast ends by itself.
- **Recording and replay:** Cloudflare records automatically. On end, the function lists the input's recordings and stores their ids, or deletes them if recording is off. Replays use the same entitlement, for 0 to 30 days. `broadcast_purge` (every 15 minutes) closes stale sessions, removes recordings past the window, and after 90 days clears who watched and on which device.

## 4. What's verified, what isn't

| Item | Status |
|---|---|
| DB rules: access modes, gate refusal, entitlements, device and free caps, notifications, pricing, replay window (tests/db/broadcasts.test.ts, 16 scenarios) | VERIFIED (PGlite) |
| Edge Function: auth, manager checks, input creation with signed URLs and recording, key never stored, token claims and expiry, state gating, end and collect, restream validation (tests/unit/broadcast.test.ts) | VERIFIED (fake Cloudflare) |
| Cloudflare Stream account and token in production | VERIFIED for video uploads (stream-video). **Not yet for live inputs**: the token needs Stream Edit, which covers live inputs, but this hasn't been seen working |
| Signed playback of a live input's HLS by input id | **PARTIAL**: Cloudflare documents `requireSignedURLs` on live inputs and signed tokens for the manifest. Confirm on the first real broadcast |
| Live status values (`connected`, `reconnecting`, …) | PARTIAL: parsed defensively from both documented shapes |
| Browser go-live (WHIP) from the control room | PROPOSED: needs Cloudflare's WebRTC input to be verified first. Phones use Larix for now |
| Low-latency HLS | PROPOSED: standard HLS (around 10 to 20 s behind) |
| Live chat on the broadcast screen | PROPOSED: reuse the existing comment system, not a new one |

## 5. Cost model (Cloudflare Stream list prices, checked 2026-12-25)

- Live ingest: free. Encoding: free.
- Delivery: **$1 per 1,000 minutes watched**.
- Storage: **$5 per 1,000 minutes stored** a month (prepaid). Recordings count while they are kept.

Examples:
- One viewer watching 3 hours = 180 minutes = **$0.18**.
- 1,000 viewers × 2 hours = 120,000 minutes = **$120**.
- A 3-hour recording kept for its 30-day minimum = 180 stored minutes ≈ **$0.90**.

VYBE's own running cost is small:
- one state request to Cloudflare per broadcast per 15 s, only while someone has the page open;
- one Postgres call per viewer per 30 s;
- no media passes through Supabase.

## 6. Pricing (made for growth)

- **No setup or monthly fee.** Any organiser can try broadcasting.
- **Usual commission** on every ticket (platform policy, currently 5% from the organiser's share). Buyers pay the price shown.
- **Delivery charge: R5.00 per paid online-only ticket**, from the organiser's share, added to VYBE's commission on the order (`pricing.broadcast_delivery_cents`). At about R18.50 to the dollar, R5 ≈ $0.27 ≈ 270 viewer-minutes of delivery at list price, so it covers one viewer for about 4.5 hours. The 5% commission on the same ticket (R4 on an R80 ticket) comes on top, so a typical evening event earns more than its delivery costs. A viewer who watches a 10-hour festival day plus the replay can cost more than one ticket brings in; the usage table in Admin → Finance → Broadcasts shows whether that is happening. The rate depends on the exchange rate: admins should review it if the rand moves a lot. Hybrid and venue tickets carry no extra charge, so offering hybrid tickets costs organisers nothing more. A hybrid holder who watches is covered by the commission, which at an R200 ticket (R10) pays for about 9 hours of delivery.
- **Free broadcasts** are capped at 100 concurrent free viewers (admin-adjustable). That keeps free use from turning into an unbounded bill, and gives organisers a reason to sell tickets.
- Admins change the charge, the cap, the maximum replay length and the broadcasts per event in **Admin → Finance → Broadcasts**. The terms promise organisers 30 days' notice before the charge changes.

## 6a. Money protections (migration 120, update 128)

Free viewing (free tickets and public broadcasts, live and replay) has a limit at once and a monthly budget of minutes:
10,000 per organiser and 100,000 across VYBE to start with (about $10 and $100 of delivery), set in Admin → Finance →
Broadcasts. Alerts go out at 80 % and 100 %. Paid ticket holders are never limited. Minutes come from players' heartbeats,
so Cloudflare's invoice remains the bill. A viewer already watching keeps their current link (up to 45 minutes).

## 7. Owner actions

1. Confirm that the Cloudflare Stream API token can create live inputs (Stream Edit). Then run one test broadcast from OBS to an event with a hybrid ticket, and check that signed playback works.
2. Optional: set `STREAM_CUSTOMER_ORIGIN` (the `https://customer-….cloudflarestream.com` origin) as a function secret. Without it, the origin is read from an existing video, or from Cloudflare.
3. Legal review of `docs/legal/broadcasts.md` (DRAFT), especially music licensing (SAMRO, CAPASSO, SAMPRA) and the refund standard for failed broadcasts.
4. Set a Cloudflare billing notification for Stream usage. A notification does not stop billing.
