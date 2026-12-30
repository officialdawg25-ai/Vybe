# VYBE administration: test report (Phase 9)

Date: 2026-12-30.

**What these results mean.** Everything below was tested on a copy: all 126 migrations applied to a real Postgres engine in
memory, with made-up people. **Nothing has been applied to production.** "VERIFIED" means proven on that copy. No figure from the live
VYBE was read, and no provider was contacted.

## The 20 acceptance criteria

| # | Criterion | Result | Evidence and limits |
| --- | --- | --- | --- |
| 1 | Real registered-user figures | VERIFIED | The screen's figure equals the count in the database |
| 2 | Correct DAU, WAU, MAU | VERIFIED | Visits placed 0, 3, 6, 20, 29 and 30 days ago give 1, 2 and 4, as they should. Live figures start on the day update 132 is applied; earlier activity was never recorded and is not guessed |
| 3 | User administration does authorised operations | VERIFIED | Suspend and lift, from the screen and in the database; staff are protected; refused without permission |
| 4 | Financial reports use actual billing information | **PARTIAL** | Invoices entered by hand are shown as billed. The Cloudflare importer is tested against pretend answers only: it needs a token from the owner. Supabase, LiveKit, Google and Firebase are entered by hand |
| 5 | Provider usage attributed to the right service | VERIFIED | Charges and usage land on their own provider in the importer tests. Real Cloudflare answers still need checking once the token exists |
| 6 | LiveKit usage measurable | VERIFIED | Minutes per person, counted once even when messages repeat. Not yet compared with a LiveKit invoice |
| 7 | AI spend attributable | VERIFIED | Per provider, feature, model and member, from VYBE's own request log; totals checked against known requests. The money figure is an estimate until Cloudflare billing is connected |
| 8 | Settings change without a release | VERIFIED | Posts per 10 minutes set to 2; the third post was refused at once |
| 9 | Settings versioned and reversible | VERIFIED | History with who, before, after and why; put back to the first version |
| 10 | Feature switches work | VERIFIED | Everyone, share of people, beta group and off; enforced in the database too |
| 11 | Permissions enforced on the server | VERIFIED | Every administration function was called as an ordinary member; none answered with data. Per-role refusals tested in the database |
| 12 | Audit records for sensitive actions | VERIFIED | Changing, deleting and emptying the record is refused, even for the server |
| 13 | Alerts work | VERIFIED | A budget at 83% opened one alert, notified, was taken and resolved. The other 13 rules all run without error but were not each set off |
| 14 | Provider failures handled | VERIFIED | One provider failing leaves the others; no token means "not connected", not zero |
| 15 | Reports use verified data | VERIFIED | All 13 reports run from source tables; exports are recorded |
| 16 | Existing functions still work | VERIFIED | See the regression table |
| 17 | Keys never reach the browser | VERIFIED | The built files were searched for keys and secret names; provider answers contain none; the key register holds names and dates |
| 18 | Critical workflows tested | VERIFIED | 30 checks in a real browser against the real functions |
| 19 | Changes documented | VERIFIED | [Architecture](admin-command-centre-architecture.md), [audit](admin-command-centre-audit.md), this report |
| 20 | Production deployment verified | **BLOCKED** | Not deployed. Needs the owner's approval |

## Parts of the brief that are not complete

| Item | Result |
| --- | --- |
| Separate environments for settings; staged deployment | NOT IMPLEMENTED. There is one Supabase project and no staging. A switch for a share of people is the only staged release |
| Error tracking and request tracing | NOT IMPLEMENTED. No such service is connected |
| Billing APIs for Supabase, LiveKit, Google, Firebase | NOT IMPLEMENTED. Entered as invoices |
| Rotating keys from the administration | NOT IMPLEMENTED on purpose. The register reminds; rotation happens at the provider |
| 24-hour rolling window | PARTIAL. Shown as "Today" (South African day) |
| Requiring a second factor | PARTIAL. Enforcement is tested; adding an authenticator app was not tested against the real sign-in service |
| Sending campaigns by email | PARTIAL. In-app delivery is tested; email goes through the existing outbox but no real email was sent |
| Ten million users | PARTIAL. See below |

## Speed with a large copy

100,001 people and about 750,000 recorded visits:

| Action | Time |
| --- | --- |
| Overview, 30 days | 20 ms |
| People, first page | 8 ms |
| People, search by username | 2 ms (124 ms before a fix made during this test) |
| Recalculating every figure for today (background job) | 0.7 s |

Lists are paged and pages read stored daily figures. Nothing was measured at ten million people. The monthly-active count is the slowest
figure and grows with the number of visits, so it should be measured again at around one million members.

## Regression

| Suite | Result |
| --- | --- |
| Unit and database tests | 1,584 passed, 0 failed (49 of them new) |
| Packaged updates 131 to 134 run a second time | Every check true |
| Administration in a browser, with accessibility | 30 passed |
| Every app route on a phone and a computer | Clean after one fix: an existing verification panel stopped working when its data came back empty |
| 28 other browser checks touching changed screens | 26 passed; the other two are below. One of the 26 (`round3`) needed the portal's new file name to keep testing a failed load |
| `app-centre` | Fails in the same places on `main`, before this work |
| `intelligence` | One contrast failure on a member screen this work does not touch; already failing on `main` |
| Start-up download | 268.5 KB of a 270 KB budget (268.8 KB before this work) |

## Problems found and fixed while testing

1. With a required second factor, a session without one produced "unknown" instead of "no", and older functions treated that as permission. It now always answers yes or no.
2. Opening the overview could start a heavy recalculation on a large database. Only the background job does that now, once there are 200,000 members.
3. Searching people by account number stopped every search from using its index.
4. Turning all notifications on would have cleared a person's email choice. News by email is now separate and off until chosen.

## How to run it again

```
npx vitest run tests/db/command-centre.test.ts tests/unit/admin-ops.test.ts
CHROMIUM_PATH=… node scripts/command-check.mjs     # after a build with the pretend Supabase address, served on port 4174
```
