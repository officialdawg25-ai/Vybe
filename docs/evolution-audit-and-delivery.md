# VYBE product evolution: Phase 0 audit and delivery report

Labels: **VERIFIED** means checked in code and with a test. **PARTIAL** means it works, with a stated gap. **INFERRED** means read from the code but not exercised. **PROPOSED** means not built yet. **BLOCKED** means it needs something we do not have.

## A. Phase 0 audit (what already existed)

| Area | Finding | Label |
|---|---|---|
| Reels | Vertical snap feed with For you / Friends / VYBE Stage. Preloads the next reel and uses a smaller copy on slow links. | VERIFIED (media-check) |
| Reels | A permanent speaker button, a 2× hold, and full screen on one `<article>`, which stopped swiping in full screen. | VERIFIED, replaced in Phase 1 |
| Reels | The options sheet was a flat list: speed, quality, loop, sound, report. There were no creator tools and no "not interested". | VERIFIED, replaced |
| Autoplay | The native shells allow sound without a gesture (`Bridge.java`, iOS `mediaTypesRequiringUserActionForPlayback = []`). Browsers may refuse it. | VERIFIED |
| Discover | Opportunities appeared three times: a header pill, a band, and the hub. Recaps were not on Discover at all. | VERIFIED, consolidated |
| Recaps | The hub opened on "Mine". The plans page was a long vertical list of all five tiers. Create was one form. | VERIFIED, rebuilt |
| Studio plans | Five tiers live in `plans` (audience `studio`): Participant (free), Starter R49, Plus R99, Pro R199, Organiser (priced with you). All are `active = false` except Participant. There is no checkout. | VERIFIED, unchanged |
| Friends | Tile names could cut off with no ellipsis and push the close-friend star out of view. Photos used `cover` centred, which cut off foreheads. | VERIFIED, fixed |
| Home | Seven suggestion rails, shuffled, at most four per visit, the first after post 4 and then every 8 posts. Hiding a rail snoozes it for a week. | VERIFIED |
| Trending | `trending_events` scored ticket *quantity* plus RSVPs over 7 days. It had no protection against new accounts, and one buyer of 50 tickets counted as 50. | VERIFIED, replaced in Phase 5 |
| Personal controls | Hiding a post or muting a person in feeds was not possible. | VERIFIED, added (migration 73) |
| View counts | VYBE does not record per-reel views. | VERIFIED, shown honestly in Insights |

## B. What was delivered

**Phase 1: Reels** (PR #60, migration 73 / update 77)
- The tabs are centred, and the speaker button is gone.
- Sound is on by default. If the browser refuses sound, the reel plays muted with an unobtrusive "Tap anywhere for sound" hint, and the first tap or key turns sound on.
- Gestures:
  - Double-tap likes the reel, with a heart burst.
  - Press-and-hold opens comments; the `c` key does the same.
  - A sideways swipe opens the creator's profile, and Back returns to the same reel at the same time.
- Full screen now covers the whole feed, so swiping, comments and the menu all keep working.
- The options menu is grouped into Playback, This reel, Sharing, Your feed (Not interested, Hide, Mute), Safety (Report, Block with confirmation) and Creator tools.
- Creator tools cover visibility, caption, comments on/off, honest insights, and delete with confirmation. Each control is shown only where it applies.

**Phases 2–4: Discover, Recaps, Studio plans, the Create wizard, Friends** (PR #61)
- **Discover rails:** Discover runs Artists → Venues → Organisers → Opportunities → Recaps.
  - The category chips are built only from what is actually listed.
  - Each tile links to its one original record.
- **Recaps hub:**
  - It opens on Public: the newest recap large, then a wall of covers.
  - The tabs are Yours (shows who can find each recap), Join, and Studio plans.
  - There is one "Create a recap" button.
- **Studio plans:** your plan and usage come first, then the four paid plans side by side. On phones they scroll sideways with snapping. Nothing is for sale, and pricing is unchanged.
- **Create a recap:** three steps (What → Details → Review).
  - It offers only the kinds you can start; "An event I went to" takes you to Join.
  - Your answers survive Back, closing the sheet and reloading.
  - The recap is created only after the server answers. A refusal shows the database's reason.
- **Friends:** long names truncate with an ellipsis at 320 and 390 px. Photos use `object-fit: cover` at 50% 25%, checked with portrait, landscape, square and tall images.

**Phase 5: Home and ranking** (migration 74 / update 78)
- **One ranking, `event_scores`, shared by Home, Discover Trending and the Home billboard.** `trending_events` keeps its arguments and fields and adds `why`. `event_rails` returns Popular / Trending / Picking up / Friends going / For you.
- **Anti-manipulation:**
  - It counts people, not rows: ticket *buyers* rather than tickets.
  - Accounts younger than 3 days are ignored.
  - The host and the hosting organisation's members are excluded.
  - Growth is damped (square root and logarithm).
  - "Trending" needs at least 3 different people this week.
  - Muted or blocked hosts never appear.
- **Configurable:** admins can change the weights under Admin → Promos → Event ranking. The server clamps every value and writes each change to the audit log.
- **Home:**
  - Three new rail kinds: Trending near you, Recaps to watch, Opportunities.
  - Up to six rails per visit, and posts still lead.
  - A weighted order: reels and real trends come earlier more often, and every kind can still appear.
  - Each event card says why it is there.
- **Personal controls on Home:** "Not interested", "Hide post" and "Mute @name" in every post menu (except on your own posts). They are saved privately and applied on Home and Reels.

## C. Tests run

- Type check: passes.
- Unit tests (vitest): 978/978 pass.
- Database tests (PGlite): 548/548 pass, including the new migration 73 and 74 suites. The 74 suite covers new-account rejection, the host's own team, mute and block, clamped weights and the audit log.
- Browser checks (mocked backend): `evolution-check` reels / discover / recaps / friends / home all pass. `recaps`, `opportunities`, `discover`, `friends` and `billboard` all pass. `media-check` is unchanged against base (146/149, the same three pre-existing failures). `creator-hq`, `round3` and `round5` fail identically on base.

## D. Honest gaps

| Item | Label | Why |
|---|---|---|
| Per-reel view counts in Insights | BLOCKED | VYBE records no views. Adding them is a new analytics table, so it needs a privacy decision first. |
| Pinning a reel to a profile | PARTIAL | Pinning exists only for community posts. |
| Reel quality choice | PARTIAL | It offers only the copies that exist (original plus a smaller copy when one was made). |
| Learned personalisation | PARTIAL | The ranking is rule-based and explainable, with no ML model (as asked). Rails do not yet learn from which rails a person taps. |
| Privacy-conscious analytics for the new screens | PROPOSED | The existing failure telemetry is unchanged. Engagement analytics would need an approved schema. |
| Community activity rail on Home | PARTIAL | The existing Communities rail stays; there is no separate activity rail. |
| Browser sound policy | VERIFIED limitation | A browser can refuse sound until the first tap. We do not pretend otherwise. The native apps play with sound. |

## E. Deployment

Packaged database updates: **77** (feed_prefs) and **78** (event ranking). They are applied through the `db-update` workflow, then the app is deployed through `deploy.yml`. Each run is verified from its own log before it is reported as done.
