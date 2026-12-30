# VYBE administration: test report (Phase 9)

Date: 2026-12-30.

**What these results mean.** Tested in three places: an in-memory copy with made-up people; a complete back end on one machine with the
real Supabase Auth server, the real API server, Postgres 16 and its scheduler (`scripts/real-stack.sh`); and, for what is live, read-only
checks of production. Updates 131 to 134 are live. **Update 135 (error list, last 24 hours, setup checklist, repairs) is tested and not yet applied to production.**

## The 20 acceptance criteria

| # | Criterion | Result | Evidence and limits |
| --- | --- | --- | --- |
| 1 | Real registered-user figures | VERIFIED | The screen's figure equals the count in the database |
| 2 | Correct DAU, WAU, MAU | VERIFIED | Visits placed 0, 3, 6, 20, 29 and 30 days ago give 1, 2 and 4, as they should. Live figures start on the day update 132 is applied; earlier activity was never recorded and is not guessed |
| 3 | User administration does authorised operations | VERIFIED | Suspend and lift, from the screen and in the database; staff are protected; refused without permission |
| 4 | Financial reports use actual billing information | **PARTIAL** | Invoices entered by hand are shown as billed. The Cloudflare importer needs a token with Billing: Read from the owner; the token VYBE has today was refused for billing. Supabase, LiveKit, Google and Firebase are entered by hand |
| 5 | Provider usage attributed to the right service | VERIFIED | Charges and usage land on their own provider in the importer tests. The usage questions were also asked of the real Cloudflare service, which accepted all four (Workers, R2 storage, R2 operations, Stream) |
| 6 | LiveKit usage measurable | VERIFIED | Minutes per person, counted once even when messages repeat. Not yet compared with a LiveKit invoice |
| 7 | AI spend attributable | VERIFIED | Per provider, feature, model and member, from VYBE's own request log; totals checked against known requests. The money figure is an estimate until Cloudflare billing is connected |
| 8 | Settings change without a release | VERIFIED | Posts per 10 minutes set to 2; the third post was refused at once |
| 9 | Settings versioned and reversible | VERIFIED | History with who, before, after and why; put back to the first version |
| 10 | Feature switches work | VERIFIED | Everyone, share of people, beta group and off; enforced in the database too |
| 11 | Permissions enforced on the server | VERIFIED | Every administration function was called as an ordinary member; none answered with data. Per-role refusals tested in the database |
| 12 | Audit records for sensitive actions | VERIFIED | Changing, deleting and emptying the record is refused, even for the server |
| 13 | Alerts work | VERIFIED | A budget at 83% opened one alert, notified, was taken and resolved. Each of the 15 rules was then set off with real rows, and stayed quiet just below its limit |
| 14 | Provider failures handled | VERIFIED | One provider failing leaves the others; no token means "not connected", not zero |
| 15 | Reports use verified data | VERIFIED | All 13 reports run from source tables; exports are recorded |
| 16 | Existing functions still work | VERIFIED | See the regression table |
| 17 | Keys never reach the browser | VERIFIED | The built files were searched for keys and secret names; provider answers contain none; the key register holds names and dates |
| 18 | Critical workflows tested | VERIFIED | 33 checks in a real browser against the real functions, and 24 more against the real Auth and API servers |
| 19 | Changes documented | VERIFIED | [Architecture](admin-command-centre-architecture.md), [audit](admin-command-centre-audit.md), this report |
| 20 | Production deployment verified | VERIFIED for updates 131 to 134 | Applied 2026-12-30 with every check true; functions active; web release and smoke check passed; all scheduled jobs running with no failures. Update 135 is waiting to be applied |

## Parts of the brief that are not complete

| Item | Result |
| --- | --- |
| Separate environments; staged deployment | PARTIAL. The update and deploy workflows can now target staging, and a new database was built from the repository alone (127 migrations). The staging project itself does not exist: the owner has to create it |
| Error tracking | VERIFIED on the copy. Errors in the app and crashes in server functions reach one list, without anything about the person. Request tracing across services is NOT IMPLEMENTED |
| Billing APIs for Supabase, LiveKit, Google, Firebase | NOT IMPLEMENTED. Entered as invoices |
| Rotating keys from the administration | NOT IMPLEMENTED on purpose. The register reminds; rotation happens at the provider |
| 24-hour rolling window | VERIFIED. "24 hours" on the overview, measured every 10 minutes |
| Requiring a second factor | VERIFIED with the real Auth server: set up with a real code, wrong code refused, a session without the code refused by the database |
| Account recovery and ending sessions | VERIFIED with the real Auth server: a real email with a link, and a renewed session refused after an administrator ended it |
| Sending campaigns by email | VERIFIED up to handing the message to the mail server: only people who asked for news get it. No campaign was sent to real members |
| Ten million users | PARTIAL. Measured at one million, below |

## Speed with a large copy

Postgres 16 on one machine, 1,000,000 people and 4.5 million recorded visits:

| Action | Time |
| --- | --- |
| Overview, 30 days | 30 ms |
| Overview, 24 hours | 25 ms |
| People: first page, username, name | 8, 9 and 6 ms |
| Search across everything | 11 ms |
| All alert rules | 18 ms |
| The last-24-hours figures (background, every 10 minutes) | 0.6 s |
| Today's figures (background, every 10 minutes) | 0.35 s. It was 24 s at first; the weekly and monthly counts now run hourly above 200,000 people |

Nothing was measured at ten million people. What grows with size runs in the background, not while someone waits.

## Regression

| Suite | Result |
| --- | --- |
| Unit tests | 711 passed |
| Database tests | 895 tests. One timed out at 5 seconds while another check was using the machine; it passed on its own with a longer limit |
| Packaged updates 131 to 135 run a second time | Every check true |
| Administration in a browser, with accessibility | 33 passed |
| Administration against real servers (`real-check`) | 24 passed |
| Every app route on a phone and a computer | Clean before the first release; administration, home, organiser and download routes checked again after |
| `app-centre`, `intelligence` | Both pass now. The first expected wording that had changed; the second measured colours in the middle of an animation |
| Start-up download | 268.5 KB of a 270 KB budget (268.8 KB before this work) |

## Problems found and fixed while testing

1. With a required second factor, a session without one produced "unknown" instead of "no", and older functions treated that as permission. It now always answers yes or no.
2. Opening the overview could start a heavy recalculation on a large database. Only the background job does that now, once there are 200,000 members.
3. Searching people by account number stopped every search from using its index.
4. Turning all notifications on would have cleared a person's email choice. News by email is now separate and off until chosen.

5. Files someone may not open took seconds to refuse, because every recap photo was examined first. Repaired in update 135.
6. The job that moves videos gave up after 5 seconds, every 5 minutes, in production. Update 135 gives it 60.
7. Errors in the administration itself were not being recorded; the listener now covers the whole app.

## Open in production

A refund has been stuck since 2026-12-12 (reconciliation difference `refund_stuck`). It needs a person: Administration, Payouts & refunds.

## How to run it again

```
bash scripts/real-stack.sh <dir> && DIR=<dir> node --experimental-strip-types scripts/real-check.mjs
npx vitest run tests/db/command-centre.test.ts tests/unit/admin-ops.test.ts
CHROMIUM_PATH=… node scripts/command-check.mjs     # after a build with the pretend Supabase address, served on port 4174
```
