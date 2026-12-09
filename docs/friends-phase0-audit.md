# VYBE Friends: Phase 0 audit and plan

Written 2026-12-09 against `main` at 07e9d9a. Everything here comes from the repository (code, migrations, tests). The production
database was **not** inspected: this session cannot run SQL against it, so row counts and real data sizes are unknown.

The three reference images (an editorial "Friends." introduction, a Circle / Connections / Discover screen, and a Connections
screen with Received / Sent and Accept / Decline cards) are the visual direction. Their sample faces and names are illustrative;
the app shows only real members and their own uploaded pictures, with a lettered tile when someone has no picture.

## 1. What exists today

| Piece | Where | State |
|---|---|---|
| `friendships` (requester, addressee, status pending/accepted, created_at) | migration 1 | Sound. One row per pair (unique on the unordered pair), indexed both ways. |
| Row security on `friendships` | migration 1 | Sound. You see only your own rows; you can only request as yourself, never to/from a blocked person; only the addressee can accept; either side can delete. Parties are immutable (trigger). |
| `are_friends`, `is_blocked` | migration 1 | Used everywhere for friends-only posts, memories, plans, live, chat. Reused as is. |
| Notifications `friend_request`, `friend_accepted` | migration 1 trigger | Work; user can switch them off in Settings. Reused. |
| `close_friends` (owner, friend) | migration 26 | Used by memories' Close Friends audience. No place in Friends to see or manage it. |
| `people_suggestions` | migration 11 | Follow suggestions (follows you, mutual friends, shared interests). Built for following, not friending: it hides people you follow and ignores communities. |
| `suggestion_dismissals` + `dismiss_suggestion` | migration 27 | "Not interested", capped per person. Reused. |
| `profile_stats` friend count | migration 11 | Reused. |
| `src/pages/Friends.tsx` | app | Three plain tabs (Friends, Requests, Find people) of identical rows. |
| `src/components/FriendButton.tsx` | app | Add / Requested · Cancel / Accept + Decline / Friends (unfriend sheet). Used on Friends and profiles. |
| `src/pages/People.tsx` | app | Full-screen follow suggestions. Kept. |

## 2. Problems found

| # | Severity | Finding |
|---|---|---|
| F1 | Medium (abuse) | **No limit on friend requests.** A script can send requests to every member. Declining deletes the row, so the same person can request again immediately and repeatedly. |
| F2 | Medium (scale) | **Friends loads the whole graph in the browser**: up to 1000 friendship rows, then every friend's profile with one `id=in.(…)` filter. Past a few hundred friends the URL gets too long and the request fails; past 1000 friends are silently missing. No search, no paging. |
| F3 | Low | **Requests carry no context.** No mutual friends, shared community or shared interests, so people accept or decline blind. There is no list of requests you sent. |
| F4 | Low | **"Find people" is a weaker copy of People**: a raw profile query on overlapping interests, then "newest members" padding, with nothing about mutual friends or communities. |
| F5 | Low | No record of when a friendship started (only when it was requested), so "most recent friends" can't be ordered honestly. |
| F6 | Low | Close Friends can only be managed from the memory composer. |

## 3. Reuse, improve, build

- **Reuse unchanged:** `friendships` and its row security, `are_friends`, `is_blocked`, the notification trigger, `close_friends`,
  `dismiss_suggestion`, `FollowButton`, `Avatar`, sheets, tabs.
- **Improve:** `friendships` gains `accepted_at` (backfilled from `created_at`). Requests are checked by a trigger on insert (so
  every client, old or new, is covered): at most 40 requests a day, and a declined request blocks the same request for 30 days.
  Declining records that quietly (the requester is not told).
- **Build:** read functions that page on the server: `friends_overview` (counts and a small "circle"), `friends_list` (search,
  keyset paging), `friend_requests` (received or sent, with mutual friends, a shared community and shared interests), and
  `friend_suggestions` (friends of friends, people in your communities, shared interests, each with its reason). A new Friends
  screen in the reference style: Circle, Connections (Received / Sent) and Discover, with Close Friends managed in Circle.

No new service, no paid dependency, no polling, no realtime channel. Every list is bounded (at most 50 rows a call) and served by
existing indexes plus the new `(requester, created_at)` one. Cost impact: a handful of small indexed queries per visit, replacing
one 1000-row read; expected to go down, not up.

## 4. Phases

| Phase | Scope | Status |
|---|---|---|
| 0 | This audit | DONE |
| 1 | Migration 62 / update 66: `accepted_at`, request limits and decline cooldown (trigger), the four read functions; DB tests | BUILT, 9 DB tests + 4 update checks pass |
| 2 | Friends screen (Circle, Connections, Discover) in the reference style; FriendButton keeps working before and after the update | BUILT |
| 3 | Unit and browser checks (phone and desktop, accessibility), visual review, docs | DONE on a mocked backend; live after update 66 |

### What was built

- **Circle:** "Your circle / Your people." with large portraits of your circle: close friends first, then the newest. Three
  portraits on a phone, six on a desktop, each with how long you've been friends. Below that, every friend, searched and paged
  on the server, with a star for Close Friends and unfriend.
- **Connections:** "New people, new possibilities." Received and Sent counts, and cards with a reason the database worked out
  (mutual friends, a shared community, shared interests), Accept / Decline, or Cancel request for ones you sent.
- **Discover:** "People worth meeting." A two-column portrait grid. Each card has a reason (mutual friends, community,
  interests, or "New to VYBE" for people who joined in the last 30 days), View profile, Add as a friend, and Not interested
  (remembered by the database). It links on to People to follow.
- Portraits are the member's own picture through the shared identity store, or their initial on a tinted tile. The reference
  faces are illustrative and are never used.
- Before update 66 is applied, every list falls back to the original reads, so Friends keeps working (tested).
- Tests: `tests/unit/friends.test.ts`, and 40 browser checks in `scripts/friends-check.mjs`. These cover phone, desktop and dark
  theme, axe on every tab, and the pre-update fallback.
- Not verified: nothing has run against the production database (update 66 has not been applied).

Not in scope without approval: anything that deletes friendships in production, or changes how existing friends-only content is
shared.
