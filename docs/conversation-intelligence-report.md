# VYBE Conversation Intelligence: audit and first delivery

The Supabase project the brief names, `cywttshtpktsynfopznj`, is not reachable from this session. Everything here was inspected in, and is built for, the project the app actually uses: `ukgtcungmisthtmknxni` ("Vybe"). No secrets were read, written or logged.

Labels: **VERIFIED** (read in code or the live schema, or proven by a test), **PARTIAL** (exists but incomplete), **INFERRED** (likely, not proven), **PROPOSED** (not built), **BLOCKED** (cannot be done without something this session does not have).

## Phase 0: audit (what existed before this change)

| Area | Finding | Label |
|---|---|---|
| Where comments live | A single component, `src/components/Comments.tsx`, used by the post page (`PostPage.tsx`) and a 72% bottom sheet in Reels. The feed's comment button navigated to `/app/posts/:id`. | VERIFIED |
| Data | `comments` has id, post_id, author, parent_id, body, audio_path/ms, video_path/ms, moderation_state, is_idea, highlighted_at, hidden_at, edited_at. `comment_reactions` holds (comment_id, user_id, reaction). | VERIFIED (live schema) |
| Security on comments | RLS: you can read a comment only if you can see its post (`can_view_post`) and it is published or limited, or it is yours, or you are staff. Hidden comments are visible only to their writer, the post author and staff. You can insert only as yourself. You can update only your own comments. You can delete your own comments, or any comment on your post. | VERIFIED |
| Server-side guards | Triggers already enforce: a throttle (30 comments per 5 minutes); comments-off and who-can-comment (`trg_comments_allowed`); replies must belong to the same post; writers cannot highlight themselves; moderation on insert and update; ideas and goal progress. | VERIFIED |
| Threading | Replies use `parent_id`, are shown nested 2 levels deep, and deeper ones line up flat. There were no reply counts, nothing could be collapsed, and replies sent no notification. | PARTIAL |
| Highlight / Hide | The server function is `comment_set_flag(p_comment, p_flag, p_on)`. The app called it with **`p_kind`**, so every Highlight or Hide in production failed with "function not found". | VERIFIED bug, fixed |
| Invitations | `discussion_invite(p_post, p_users)` notified up to 20 friends who can see the post. It kept no record, so there was no pending/accepted/declined state, nothing could be cancelled, and the same person could be invited again after the notification dedupe. | PARTIAL |
| Notifications | One system: `notify()` / `notify_many()` write to `notifications`, honour `profiles.notif_prefs`, and are deduped by key. Push goes through `push-send`. | VERIFIED |
| Blocking | `is_blocked(a, b)` checks both directions. It was used by invitations, but not by the comment notification. | VERIFIED |
| Post metadata available for context | event_id, community_id, space_id, organization_id, opportunity_id, ask_ideas, goal, poll, is_reel, comment_audience, comments_off | VERIFIED |
| AI | No AI provider, model key or LLM call exists anywhere in the app or its Edge Functions (`intelligence.ts` handles moderation screening, not generation). | VERIFIED |
| Pagination | One request of up to 200 comments, oldest first. Anything beyond was never shown. | VERIFIED limitation, fixed |

## What this change delivers

### Conversation Space (Phase 2): built

- Tapping the feed's comment button, or "View all comments", opens a near full-screen layer over the feed. A plain click opens it; a modified click (new tab) still goes to the post page.
- A compact header shows the author, the first line of the post and a thumbnail.
- The bottom navigation is hidden while the layer is open.
- It closes with the back arrow, Escape, the Android or browser Back button (one history entry via `lib/backClose`), or a swipe down on the header.
- The feed underneath keeps its scroll position. This is checked in the browser, opening and closing.
- The panel follows the on-screen keyboard (visual viewport height).
- Desktop: a centred two-column panel with the post on the left and the conversation on the right. It is a different layout, not the phone panel stretched.
- Reels uses the same layer instead of its old 72% sheet.
- The post page keeps its docked comments, and its comment button scrolls to them.

### Context (Phase 3): built, deterministic

- `lib/conversation.ts` `classify()` sorts a post into Ideas & Opportunities / Live / Plans & Experiences / Community / Business & Brand / General, in this order of evidence:
  1. the author's choice;
  2. post links (a plan, community, page, opportunity, idea request or goal);
  3. wording only.
- The screen says which kind of evidence was used. A wording-only result is shown as "A guess: …".
- The author can change the kind or set it back to automatic. It is saved in `posts.conversation_kind`, which only the author can update (existing RLS).
- Ordering:
  - **Most relevant / Best ideas**: author-highlighted comments first, then ideas on an ideas post, then reactions (capped at 50), then time.
  - **Newest**: always offered, and the default on Live posts.
  - **Oldest**.
  - **Most reactions**.
- Each order shows one plain sentence explaining it. Replies never count towards a comment's rank, so arguments are not rewarded.

### People (Phase 4): built

Three separate actions in "Bring people in":
- **Share**: the existing share or copy-link flow.
- **Invite to the plan**: only when the post is linked to a plan; it opens that plan's own invite flow.
- **Invite to this conversation**: see below.

Invite to this conversation (update 111):
- New table `conversation_invites`, one row per person per post. Its states are pending, accepted, declined and cancelled; "expired" means pending past 14 days.
- RLS lets only the inviter and the invitee read a row. Nobody can write rows directly; only the functions below do.
- `conversation_people(post)` lists your friends, with blocked people removed. Each person gets their real state: available, pending, accepted, declined, expired, cancelled, participating, cannot_see, or unavailable (turned these invitations off).
- Each person also gets a truthful reason, taken from data:
  - "Member of this community";
  - "Often comments on your posts" or "Has commented on your posts" (from comment counts in the last 90 days);
  - "Follows the author";
  - otherwise "Your friend".
- `discussion_invite` keeps its signature. It now:
  - records the invitation;
  - never invites the same person twice;
  - skips people who declined, already take part, cannot see the post or turned invitations off;
  - re-opens only cancelled or expired invitations;
  - limits you to 20 a day.
  The app shows the server's count, never an assumed success.
- `conversation_invite_cancel`: the inviter can withdraw a pending invitation, and its unread notification is removed.
- `conversation_invite_respond`: the invitee chooses "Join in" or "Not now" from a banner in the conversation. **Accepting grants nothing.** Who can see or comment is still decided by `can_view_post` and `trg_comments_allowed`.

### Composer and threads: built

- The placeholder depends on the post's kind, or reads "Reply to {name}" while replying.
- Drafts are kept on the device, per account and per post. They are cleared when sent, or when the text is emptied.
- You can edit your own written comments. The existing moderation trigger checks the edited text again.
- Reply branches with more than 3 replies show 2, then "View N more replies" or "Hide replies".
- Comment search covers the loaded comments and says how many it searched. A result jumps to the comment and opens its branch.
- Pagination now loads the newest 150 comments first, then earlier pages by cursor (created_at, id). A reply whose parent is on an unloaded page is shown with "Reply to an earlier comment" instead of disappearing.

### Highlights (Phase 5): built without AI

- When a conversation has 5 or more visible comments, it shows a summary taken only from the comments themselves:
  - the number of people and comments;
  - the number of ideas;
  - how often the author replied;
  - the author's highlighted comments;
  - the most-reacted comment (needs at least 2 reactions).
- Every item links to the original comment. Nothing is generated.
- **AI summaries: BLOCKED.** There is no AI provider or key in this stack. Adding one needs your decision on the provider, cost and data processing. Basic commenting will never depend on it.

### Opportunity actions (Phase 6): links only

- When a post is linked to a plan, community, opportunity or page, the header offers "Open the plan", "Open the community", "See the opportunity" or "Visit {page}".
- These open the existing screens. Nothing is created automatically: no collaboration, plan, booking or payment.
- "Start a collaboration", "Create a plan from this conversation" and "Artist opportunities" as actions that create something are **PROPOSED**. Each should reuse the existing collab, plan and booking flows with explicit confirmation.

### Notifications: existing system only

- New type `comment_reply`: when someone replies to you, you are notified through the same `notify()`. It honours your settings, and is skipped if either person blocked the other or you are the post's author (who already gets "comment").
- Settings now offers "Replies to my comments" and "Invitations into conversations".
- Push text was added for both types. It goes live when the Edge Functions are redeployed.
- Grouping notifications is **PROPOSED**. The list currently shows one entry per event.

## Not built in this round

| Item | Label | Why |
|---|---|---|
| AI summaries, AI wording help, AI classification | BLOCKED | No AI provider or key exists. This needs your approval of a provider. |
| GIFs | PROPOSED | Needs a GIF provider (an external API and key). |
| @mentions in comments | PROPOSED | Needs a mention table, notification type and parser. |
| Pinning comments | PARTIAL | "Highlight" (up to 3, shown first, author only) already covers it. |
| "Helpful" markers, Q&A mode | PROPOSED | |
| Virtualised comment list | PROPOSED | Pages of 150 render fine. Needed for very long threads. |
| Realtime updates while open | PROPOSED | Today the list refreshes after your own actions. |
| Grouped notifications | PROPOSED | |
| Conversation analytics | PROPOSED | Measured data only, when built. |
| Android device render | INFERRED | Checked in Chromium at phone and desktop sizes. The Android app loads the same site, so it is expected to behave the same, but this was not run on a device. |

## Tests

- Unit: `tests/unit/conversation.test.ts`, 12 tests covering classification order, sort orders and their stability, the digest's honesty rules, search, which invitation states can be picked, and per-account drafts. Full suite: 74 files, 1,296 tests passed.
- Browser: `scripts/conversation-check.mjs`, 28 checks with a mocked Supabase, all passed:
  - opens in place;
  - the header keeps the post in view;
  - the navigation is hidden;
  - the panel nearly fills the screen;
  - a wording-only kind is labelled as a guess;
  - the summary counts are correct;
  - long branches are collapsed;
  - the composer prompt matches the kind;
  - both orders behave as described;
  - search works;
  - the invite sheet's states and reasons are correct, and nothing is sent until you choose;
  - only the chosen person is invited, and the confirmation uses the server's count;
  - Back closes the layer and the feed keeps its place;
  - Highlight sends `p_flag`;
  - the author can change the kind;
  - the desktop shows two columns;
  - there is no sideways scroll and no page errors.
- Database: the new functions were compiled and run against production inside a transaction that was rolled back, so nothing changed. `conversation_people` returned real friends for a real post. Update 111 ends with a table of checks: RLS on, no direct writes, no anonymous access, and the reply notification in place.
- Typecheck, production build and performance budget: passed.
