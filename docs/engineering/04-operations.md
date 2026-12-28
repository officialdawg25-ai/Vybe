# VYBE: releasing update 131, undoing it, and recovering from failure

## Release

The app works with or without update 131, so order does not matter. Database first is better.

1. Take a backup, or note the point-in-time recovery time.
2. Choose a quiet time. Building the indexes and counting stock block writes to those tables briefly: seconds at today's size, minutes with millions of rows (then build the indexes `concurrently` beforehand).
3. Run the **db-update** workflow with `131`, or paste `supabase/manual/update-131/run-me.sql`. It runs all or nothing. All 5 rows must say true.
4. Check: open Home and Discover, search for a person, and buy a test ticket.
5. Merge the branch to release the app.

## Undo

- **App:** redeploy the previous commit.
- **Database:** run `supabase/manual/update-131/rollback.sql`. It restores the earlier functions exactly (checked by comparing every function) and removes the new tables. The old limits come back with it.

## Watch

| Signal | Query or place | Act when |
|---|---|---|
| Lapsed holds | `select count(*) from orders where status = 'pending' and expires_at < now() - interval '5 minutes'` | over 100: the expiry job has stopped, and sales slow about tenfold at 10,000 |
| Notification queue | `select count(*), max(attempts) from notify_backlog` | not falling, or attempts reach 5 |
| Event queue | `select count(*) from domain_events where processed_at is null` | over 20,000 |
| Stock corrections | `audit_log` rows with `ticket_units.corrected` | any: find the cause |
| Failed jobs | `cron.job_run_details` | any failure |
| Slow calls | Supabase query performance | 95% slower than 500 ms |

None of these raise an alert yet (**PROPOSED**).

## When something fails

| Failure | What happens now | Recovery |
|---|---|---|
| Payment notice arrives twice | Tickets are issued once (VERIFIED) | none |
| Payment arrives after the hold lapsed | Honoured if stock remains; otherwise a full refund is queued and a person told (VERIFIED) | Admin, refunds |
| Expiry or queue job stops | Rows wait; nothing is lost | restart the job; it catches up |
| Database down | Cached screens stay; new actions fail | Supabase restore; the time it takes is not known |
| Media bucket or Worker down | App opens, pictures missing | redeploy the Worker |
| Data deleted by mistake | depends on the Supabase plan | point-in-time recovery, **if switched on: not confirmed** |

**Do before growth:** switch on point-in-time recovery, restore into a separate project once, and write down how long it took. Suggested targets: lose at most 5 minutes of data, be back within 1 hour (**PROPOSED**).
