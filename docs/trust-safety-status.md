# VYBE Trust & Safety + Home: delivery status

Updated: 2026-12-09. This report follows on from the Phase 0 audit (`docs/trust-safety-phase0.md`, on branch `claude/trust-safety-phase0`).

**Labels**
- **VERIFIED**: deployed and confirmed in production. The evidence is a workflow log: the update's check rows, a deploy version ID, or the Worker self-test.
- **BUILT**: merged or in an open PR and tested, but not yet in production.
- **PARTIAL**: works, with a known gap.
- **BLOCKED**: needs you or a third party.
- **NOT BUILT**: no work done yet.

Nothing in this report claims legal compliance. The community guidelines and the moderation process still need review by a South African lawyer (POPIA, the Films and Publications Act and child-protection duties).

## Trust & Safety

| Phase | What | Status | Evidence |
|---|---|---|---|
| 1 | Moderation state on posts and comments (pending / published / limited / removed). RLS hides anything that isn't published from everyone but the author. Members can't change the state themselves. | VERIFIED | Update 80: every check true (PR #63) |
| 1 | Cases, an append-only decision log, account restrictions (warn / limit / suspend), and appeals (one per decision, handled by a different moderator). | VERIFIED | Update 80; site version 83361a19 |
| 1 | Moderation centre (admin), Account status and appeals (settings), and the Community Guidelines page | VERIFIED (deployed) | `safety-check.mjs` 20/20 |
| 1 | Removal from reports keeps the row, so there is evidence for appeals, instead of deleting it | VERIFIED | Update 80 check |
| 1 | Legal contact recorded: Mashao Pervez McCoy Lebepe | VERIFIED | Update 80 check |
| 2 | Text check (Llama Guard 3 plus Clef-flash) | VERIFIED | Worker self-test returned real signals: `"ok": true` |
| 2 | Photo check (Clef-flash): PNG, JPEG and WebP. Other formats go to a person. | VERIFIED (self-test image) | Self-test |
| 2 | Video check: Clef-omni on the MP4 when it is 60 s or shorter; four frames when longer, which always goes to a person | BUILT; not yet exercised on a real upload | Unit tests |
| 2 | Voice notes: Whisper transcript, then the text checks | BUILT; not yet exercised on a real upload | Unit tests |
| 2 | Scanner reads only the media of items it has claimed, through `media-scan` with the Worker key | VERIFIED | Update 81; `media-scan` refuses a wrong key (HTTP 403) |
| 2 | A photo added to an already-published post sends the post back to its check | VERIFIED | Update 81 check |
| 2 | **Screening switched on.** Every new post and comment waits, text-only posts from established accounts included. | VERIFIED (switched on) | Update 83: every check true |
| 2 | Real posts being scanned end to end | PENDING | Update 84 baseline: 0 posts since the switch. Re-run update 84 to confirm. |
| 3 | Known-CSAM hash matching (Cloudflare CSAM Scanning Tool) | BLOCKED (your dashboard action) | You said you would enable it. It covers only content served through a Cloudflare zone's cache. |
| 4 | Uploaded songs (`music_path`) scanned: Whisper reads the lyrics, then the text checks. A song with no words passes as instrumental; a voice note with no speech still goes to a person. | BUILT (migration 79, update 85) | Unit + DB tests |
| 5 | Under-18 defaults, enforced in the database: messages and follows are friends-only and can't be widened, members under 18 never see posts that are *limited*, and they are left out of people suggestions and AI profile matching | BUILT (migration 79, update 85) | DB tests |
| 5 | Age assurance | PARTIAL | Age comes only from the birth date the member gives (owner-only, under-13 refused). A member with no birth date gets the general defaults: messages already default to friends-only. No verification provider is connected. |
| 2 | Screening past the free daily Neurons, paid from the credit bank | BUILT; **off** until an admin turns it on | Admin › Moderation › Settings. Each Neuron past the free 10,000 is withdrawn from the bank and recorded (`ai_bank_ledger`, feature `screening`), up to a daily ceiling (default 20,000). |

### Known limits

- **AI budget.** Screening shares 10,000 neurons a day (7,000 cap + 3,000 reserve) with other AI features. When it runs out, new posts **wait** until the next UTC day or until a person clears them. This is fail-closed, as you instructed. An admin can let screening continue with banked credits instead. The bank records free capacity VYBE didn't use, but Cloudflare doesn't carry free Neurons over: anything past 10,000 a day is real usage, billed on Workers Paid ($0.011 per 1,000 Neurons) and refused on the free plan. That is why the switch ships off and has a ceiling.
- **Language coverage.** Llama Guard officially supports 8 languages. Its accuracy on isiZulu, isiXhosa, Afrikaans, Sesotho and other South African languages is unknown.
- **Mistakes both ways.** Automated checks miss things and flag innocent posts. No claim of zero errors is made. Removals can be appealed.
- **Workers free plan CPU.** Encoding large media can exceed the Worker's CPU limit. If it does, the item is retried and then goes to a person; it never publishes unchecked.

## Home innovations (Phases 6–7)

All of these are built on the one `posts` table and inside the safety gate (PR #66, migration 78, update 82).

| Feature | Status |
|---|---|
| Polls in posts: poll, VYBE Choose, prediction, quiz | BUILT (PR #66) |
| Ripple ("inspired by") | BUILT (PR #66) |
| Follow-through updates and following a story | BUILT (PR #66) |
| Time capsule | BUILT (PR #66) |
| Reactions in context: one reaction button per post whose emoji fits what the post is and says (celebration, loss, humour, question, scenery, song, video, opportunity, challenge); hold for five picked for the post, then all 17. A loss never offers Haha, Fire or Mind blown. Replaces the separate heart and smiley buttons | BUILT (migration 83, update 91) |
| AI community digest reads only published posts | BUILT (PR #66) |
| Ask for ideas (Living Feed): ideas are ordinary comments marked as ideas, so each is checked; votes are comment likes; the author chooses one, and every contributor and follower is told once | BUILT (migration 80, update 86) |
| Goals (Collective Milestones): ideas, votes, ripples or reactions, counted by the server from real, distinct, published records (never the author); reached and announced once | BUILT (migration 80) |
| Collaborators: the author invites up to 5 friends; accepted collaborators are named on the post and can add photos, each of which sends the post back to its check; leaving or removal takes their photos with them | BUILT (migration 80) |
| Friends' activity (Social Discovery): "Thandi added an idea" on posts the reader can already see; only friends, switchable in Settings › Privacy, never members under 18 | BUILT (migration 80) |
| Something different (Unexpected Discovery): an occasional, labelled rail of published public posts from outside the reader's circle and communities, never from minors, restricted accounts or accounts with an open safety case | BUILT (migration 80) |
| Actionable Posts: a post can share an open opportunity its author (or their organisation) published; the card shows Apply / Applied / Closed from the real application | BUILT (migration 82, update 90) |
| Challenges in the feed: a post that is a community challenge entry says so, with the count of published entries and a link to join in | BUILT (migration 82) |
| Feed intelligence: "Why am I seeing this?" on every post, worked out by the server from real relationships only (friend, following, community, collaborator, your reactions, same city, popular, or a labelled suggestion); "More like this" next to "Not interested" | BUILT (migration 82) |

## Uploads, legal drafts and consent (December 2026)

| Item | Status | Evidence |
|---|---|---|
| Why uploads failed: both R2 buckets had **no CORS configuration**, so the browser's PUT of every picture, song, voice note and chat file was refused (preflight 403). Database inserts were fine (update 88: text, photo, song and comment inserts all succeed for a real member, rolled back). | DIAGNOSED | Cloudflare API: "The CORS configuration does not exist" on both buckets; preflight from the app origin answers 403 |
| Fix: `scripts/r2-cors.mjs` adds the app's rule (GET, PUT, HEAD from the app origin), keeping any existing rules; runs from "Apply database update" with `r2-cors` and on every functions deploy | VERIFIED (applied 10 Dec 2026 with your approval) | Both buckets report the rule; a preflight PUT from the app origin now returns Access-Control-Allow-Origin (logs mode, run on main) |
| Password show/hide eye on sign in, sign up, reset and chat passphrases | BUILT | Browser check |
| Terms of Service, Privacy Policy (POPIA), Music Library and Player Terms, Copyright and Takedown, Child Safety, Payments/Tickets/Refunds, Cookies | DRAFTS, awaiting South African legal review. Placeholders in [square brackets] must be completed (entity details, Information Officer, contact emails, ECTA s43 information) | `docs/legal/*.md`, shown at /legal |
| Agree and continue: on the terms screen, inside the app for members who have not agreed, and before the music library and the VYBE music player; the server records doc, version, time and where | BUILT (migration 81, update 89) | DB tests; browser check |

| Reels and feed error "more than one relationship was found for posts and comments" (migration 80 added a second link) | FIXED: the embeds name `comments_post_id_fkey` | Live since site version 45529bce |
| Deployed 10 Dec 2026: PR #69 (main 2e05da9); updates 89, 90, 91 every check true; site version 45529bce; functions redeployed | VERIFIED | GitHub Actions logs |
