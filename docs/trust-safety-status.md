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
| 4 | Uploaded songs (`music_path`) scanned | NOT BUILT | Known gap |
| 5 | Teen defaults (private by default, DM limits for under-18s) | NOT BUILT | Needs age assurance beyond a self-declared birth date |

### Known limits

- **AI budget.** Screening shares 10,000 neurons a day (7,000 cap + 3,000 reserve) with other AI features. When it runs out, new posts **wait** until the next UTC day or until a person clears them. This is fail-closed, as you instructed.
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
| Reaction Spectrum (11 reactions) | BUILT (PR #66) |
| AI community digest reads only published posts | BUILT (PR #66) |
| Living Feed contributions, Social Discovery, Collaborative Posts, Collective Milestones, Unexpected Discovery | NOT BUILT |
| Actionable Posts, new challenges | NOT BUILT as new work. Opportunities and community challenges already exist. |
