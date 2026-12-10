# VYBE Communities: Phase 0 audit, architecture and phase plan

Date: 2026-12-09. The repository (`officialdawg25-ai/Vybe`, `main` at b435073) was inspected directly. Labels:

- **VERIFIED**: inspected and confirmed.
- **PARTIAL**: some of it exists but it isn't complete.
- **INFERRED**: likely from the evidence, but not confirmed.
- **PROPOSED**: recommended new work.
- **BLOCKED**: needs access, credentials or a decision.

## 1. Corrections to the brief

| Brief says | Actually | Status |
|---|---|---|
| Supabase project `cywttshtpktsynfopznj` | The repo, the four deploy and database workflows, and `src/lib/supabase.ts` all point at `ukgtcungmisthtmknxni`. The other ref appears nowhere in the repo. Earlier audits recorded the same mismatch. | VERIFIED (repo) / BLOCKED (owner to confirm) |
| Web deployment `vybeaccess.pages.dev` | The app is deployed with `deploy.yml` to the Cloudflare **Workers** script `vybe` (`wrangler.jsonc`), served at `vybe.officialdawg25.workers.dev`. No Pages project is referenced. | VERIFIED (repo + workflow runs) |
| Supabase Realtime is in use | The client uses Realtime for chat and notifications. Communities use none today. | VERIFIED |
| LiveKit infrastructure | `livekit-token`, `livekit-control` and `livekit-webhook` edge functions exist, with short-lived tokens (host 6 h, viewer 2 h, call 4 h) issued after a database gate (`live_token_gate`, `call_token_gate`). Whether LiveKit is Cloud or self-hosted is not recorded anywhere; only `LIVEKIT_URL` is set as a secret. | VERIFIED (code) / INFERRED (hosting) |
| Live recording | No egress or recording code exists. `live_streams.recording_consent` is a flag that nothing reads. | VERIFIED |

This session can't reach the live database or the Cloudflare account through the network proxy. Everything below about the schema comes from the version-controlled migrations, which are what the database workflows apply.

## 2. What Communities is today

**Database (VERIFIED, migrations 1, 3, 10, 20 and 40):**

- `communities`:
  - Columns: name, description, rules, cover_path, avatar_path, topics[], visibility (public/private), post_policy (members/admins), organization_id, created_by.
  - Everyone signed in can read every row, private ones included. The name and description of a private community are visible by design.
- `community_members`:
  - Columns: (community_id, user_id), role (owner/admin/moderator/member), status (active/pending).
  - The client writes this table directly, governed by row-level security.
- Helpers: `community_role`, which counts owners and admins of the owning organisation as admins; `is_community_member`; `can_moderate_community`; `community_is_public`.
- Community content reuses shared tables:
  - Posts carry `community_id` with visibility `community`.
  - Events carry `community_id`.
  - Recaps (`experiences.community_id`) can start from a community.
- Throttles, reports (`entity_type = 'community'`), notifications (`community_join`) and organisation ownership are all wired in.

**App (VERIFIED, about 400 lines):**

- `Communities.tsx`: Explore and Mine, grouped by topic, and a create form.
- `CommunityDetail.tsx`: cover, join or request, and four tabs: Posts, Plans, Members, About.
- `CommunityManage.tsx`: edit details and pictures.
- Discover has a "Communities to join" rail. Onboarding suggests communities.

## 3. Feature inventory against the brief

| Area | State |
|---|---|
| Create a community, identity, cover and picture, rules, topics, public or private | VERIFIED working |
| Join, request to join, approve, leave, remove | VERIFIED, but done with direct table writes (see §5) |
| Roles | PARTIAL: four roles. Manager, host, contributor and guest don't exist. |
| Invitations | Missing |
| Ownership transfer and admin recovery | Missing |
| Audit trail of membership changes | Missing (only organisation moves are audited) |
| Spaces | Missing. A community is one feed. |
| Discussions: posts, comments with `parent_id` threading, reactions, reports | VERIFIED (shared with the feed) |
| Pinned posts, announcements, unread counts | Missing |
| Live rooms per community or space | Missing. Live streams belong to a person, optionally an event. |
| Events | VERIFIED: shared `events` table with `community_id`. A community "Plans" tab lists upcoming ones. |
| Polls, challenges, projects, missions, resources library, showcases, calendar | Missing. Live polls exist only inside a live room, over the LiveKit data channel. |
| Analytics and community intelligence | Missing |
| AI assistant | BLOCKED: no AI provider key |
| Community subscriptions and paid communities | Missing. `plans` and `subscriptions` tables exist from migration 3; the Studio tiers already use `plans`. |
| Push notifications | BLOCKED: Firebase isn't set up. In-app notifications work. |

## 4. Reuse map (nothing gets duplicated)

| Need | Reuse |
|---|---|
| Identity and authentication | Supabase Auth with `profiles` |
| Discussion rooms | `posts`, `comments` (threads through `parent_id`), `reactions` and `reports`, scoped by a new `posts.space_id`. Not chat: chat is end-to-end encrypted, so it can't be moderated, searched or reported server-side, and group keys don't scale to large rooms. |
| Live rooms (phase 3) | `live_streams` with `space_id`, plus the existing LiveKit token gate, webhook and data-channel chat |
| Events and calendar | `events.community_id`, RSVPs and tickets |
| Recaps | `experiences.community_id` |
| Payments (phase 8) | The existing checkout (`pay-start`, PayFast and Ozow notifications, `provider_events` idempotency, `ledger_entries`). Community tiers become `plans` rows. |
| Media | R2 and Stream through the `media-url` signer and `media_visible_many` |
| Notifications | `notifications` plus `notify()` |
| Audit | `audit_log` |

## 5. Security assessment

1. **HIGH: moderators can demote or remove admins.**
   - The cause is in the `cm_manage` policy: `using (can_moderate_community(id) and role <> 'owner')` lets a moderator update any non-owner row.
   - Its `with check` accepts `role = 'member'` from anyone, so a moderator can demote an admin to member.
   - `cm_leave_or_remove` lets a moderator delete an admin's row.
   - Fix (phase 2): drop the direct write policies and do membership through definer functions with an explicit hierarchy.
2. **MEDIUM: there is no ban.** A removed member of a public community can rejoin straight away.
3. **LOW: names and descriptions of private communities are readable by every signed-in user.** This is by design for discovery; posts, members and events stay members-only.
4. **LOW: the member counts on the list download every membership row** (up to 5,000) to count them in the browser. That's a performance and privacy smell, fixed by counting on the server.

## 6. Performance and cost assessment

- Communities issue 2–3 REST calls per screen today and no Realtime subscriptions. Counts are computed in the browser.
- Cost drivers in the brief, ranked by risk:
  1. LiveKit participant-minutes.
  2. Stream minutes stored and delivered.
  3. R2 egress (free on R2; only class A and B operations are billed).
  4. Database size.
- **Cost controls built into the design:**
  - Discussion spaces create no LiveKit room.
  - Live rooms are created only on "Go live".
  - Empty rooms close through the existing webhook path.
  - Presence uses LiveKit, not database writes.
  - Unread state is one row per person per space, written only when a space is opened.
  - All lists use keyset paging.
- **Prices:** no provider prices are in the repo and none were fetched, so no cost figures are stated. The cost model (phase 8) needs:
  - the LiveKit plan, or the self-hosted server cost,
  - the Cloudflare Stream plan,
  - the Supabase plan.
- **BLOCKED:** the owner must supply those three items.

## 7. Target architecture (modular monolith on what exists)

```
communities ──< community_members (role: owner|admin|manager|moderator|host|contributor|member|guest; status: active|pending|invited|banned)
     │
     ├──< community_spaces (kind: live|discussion|collaboration|learning|event|project; access: open|restricted; archived_at)
     │        ├──< space_members (role: admin|moderator|host|contributor|member) — per-space authority (managers act here)
     │        ├──< posts.space_id (discussions; announcement, pinned_at)
     │        ├──< space_reads (unread state)
     │        └──< live_streams.space_id (phase 3, on demand)
     ├──< events.community_id (existing) ── experiences.community_id (existing Recaps)
     └── audit_log (every membership / role / space change)
```

- **Permissions:** every rule is in Postgres (definer write functions, invoker reads, row-level security). The app only hides controls the database would refuse.
- **Space access:**
  - A community owner or admin has every space.
  - Otherwise the explicit space role applies.
  - Otherwise, in an open space, community members are `member`.
  - Guests reach only the spaces they are added to.
  - A moderator of one space has no rights in another.

## 8. Risk register

| Risk | Mitigation |
|---|---|
| Changing the post visibility rule (`can_view_post`) | Additive clause only for posts in a space; DB tests for every audience |
| Revoking direct writes on `community_members` breaks old clients | The web app and native shell load the same deployed bundle, so the client change ships with the migration. The packaged update says to deploy first. |
| LiveKit cost runaway | On-demand rooms, participant limits per plan, live-minute logging (phase 3) |
| Payment changes | Phase 8 reuses the checkout and needs owner approval before anything goes on sale |
| Legal and POPIA | Consent texts and retention are written, but compliance isn't claimed without legal review |

## 9. Phase plan and status

| Phase | Scope | Status |
|---|---|---|
| 0 | This audit | DONE |
| 1 | Communities hub (Explore, My Communities, Activities), Community Home with internal navigation, server-side counts | BUILT, tested on a mocked backend; live after update 65 |
| 2 | Roles (eight), invitations, requests, bans, ownership transfer, admin recovery, audit trail, Spaces (create, edit, archive, restore, delete when empty, per-space roles), discussions with announcements, pins, unread, moderation fix | BUILT, tested (database and mocked backend); live after update 65 |
| 3 | Live rooms per space (open gathering, stage, workshop) on the LiveKit gate; capacity; no recording without approval | BUILT; real-device testing needs the owner |
| 4 | Polls, challenges, projects, resources, showcases, calendar | BUILT; live after update 73 |
| 5 | Missions: progress counted by the database from real activity (posts, comments, going to events, challenge entries, poll votes, tasks); custom missions are claimed and confirmed by a host; badges | BUILT; live after update 75 |
| 6 | Community insights for admins and moderators: members joined/left, posts, comments, reactions, active members, daily chart, busiest hour, top contributors, Spaces, events. Counts only, no private content | BUILT; live after update 75 |
| 7 | AI assistant: draft rules, welcome post and weekly digest (VYBE Intelligence, Workers AI) | BUILT; live after update 76 and the Worker deploy |
| 8 | Community plans: admins define plans tied to restricted Spaces, VYBE reviews them (Admin → Community plans), admins may give a plan to members. **Not on sale**: no checkout, no charging; `on_sale` cannot be set by any function | BUILT (no charging); selling needs explicit approval and checkout wiring |
| 9–11 | Ecosystem, hardening, final QA | Ongoing per phase |

### Phases 1–2: what was built and how it was tested

- **Database (migration 61, packaged as update 65):** eight roles with a rank ladder; every membership change goes through an audited function (`community_join`, `community_leave`, `community_decide`, `community_invite`, `community_set_role`, `community_remove` with optional ban, `community_unban`, `community_transfer`, `community_recover`, `community_set_notify`), and direct writes to `community_members` are revoked. This closes the HIGH finding: a moderator can no longer demote or remove an admin, because people can only act on those ranked below them. Spaces (`community_spaces`, `space_members`, `space_reads`) are read through row security and written only through functions. Space posts reuse `posts` (with `space_id`, `announcement` and `pinned_at`), so comments, reactions, reports and moderation are the existing ones. Unread counts are capped at 99 and computed on the server, member lists page by name (keyset), and announcements notify at most 2000 members who have not muted the community. There is no polling and no presence writing.
- **App:** a hub with Explore (search, topics, ordering, paging), My communities (unread, role, next event, latest announcement) and Activities (invitations, upcoming events, recaps). A community home whose sections come from `community_perms`: a horizontal strip on a phone and a sidebar from 960px. Members management offers only the roles the database would accept, and Manage is for owners and admins. A Space page has a discussion, pinned posts, people and settings. A live Space says that live sessions come in Phase 3 and shows no fake button.
- **Tests:** 9 database tests plus 5 packaged-update checks (PGlite, 483 database tests in total), `tests/unit/communities.test.ts` (the app's roles, ranks, kinds and Space roles are read from the migration and must match), and `scripts/communities-check.mjs` (35 browser checks on a mocked backend, including phone and desktop layouts, accessibility scans and the missing-update-65 message). `scripts/round18-check.mjs` now checks the new hub and home instead of the screens they replaced.
- **Not verified:** nothing here has run against the production database, because update 65 has not been applied. Until then the app falls back to the old direct join and shows "Communities need the latest database update (update 65)" in place of the new screens. Deploy the app first, then run update 65 (after 62, 63 and 64).
