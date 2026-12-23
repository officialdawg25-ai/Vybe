// Builds supabase/manual/update-19|20|21/run-me.sql: migrations 19, 20 and 21 as all-or-nothing files for the Supabase SQL
// editor. Each refuses to run until the migration before it is in place and ends with a table of checks.
// Usage: node scripts/sql-updates.mjs   (rerun after changing any of these migrations)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

const UPDATES = [
  { n: 19, file: '20261101000019_org_portal.sql', title: 'Organisation Portal (identity, roles, history, overview)',
    need: ["(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%l.image_path = objects.name%'", 'apply migrations 14-18 (supabase/manual/update-14-to-18) first.'],
    checks: [
      ['identity columns', "exists (select 1 from information_schema.columns where table_name = 'organizations' and column_name = 'cover_path') and exists (select 1 from information_schema.columns where table_name = 'organizations' and column_name = 'links')"],
      ['image and link guard', "exists (select 1 from pg_trigger where tgname = 'org_guard')"],
      ['audit triggers', "exists (select 1 from pg_trigger where tgname = 'org_audit') and exists (select 1 from pg_trigger where tgname = 'org_member_audit')"],
      ['portal functions (members only)', "has_function_privilege('authenticated', 'public.org_overview(uuid)', 'execute') and not has_function_privilege('anon', 'public.org_overview(uuid)', 'execute') and exists (select 1 from pg_proc where proname = 'set_org_member_role') and exists (select 1 from pg_proc where proname = 'org_activity')"],
      ['media read rule includes organisation logos and covers', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%organizations%'"],
    ] },
  { n: 20, file: '20261102000020_org_communities_notifications_media.sql', title: 'Organisation communities, notification settings, media library',
    need: ["exists (select 1 from pg_trigger where tgname = 'org_guard')", 'apply migration 19 (supabase/manual/update-19) first.'],
    checks: [
      ['communities.organization_id', "exists (select 1 from information_schema.columns where table_name = 'communities' and column_name = 'organization_id')"],
      ['per-organisation notification settings', "exists (select 1 from information_schema.columns where table_name = 'organization_members' and column_name = 'notif_prefs') and exists (select 1 from pg_trigger where tgname = 'org_rsvp_notify')"],
      ['media library with server-only status', "to_regclass('public.media_assets') is not null and not has_column_privilege('authenticated', 'public.media_assets', 'status', 'update')"],
      ['video posters', "exists (select 1 from information_schema.columns where table_name = 'post_media' and column_name = 'poster_path')"],
    ] },
  { n: 21, file: '20261103000021_advisor_fixes.sql', title: 'Database advisor fixes (security and performance)',
    need: ["to_regclass('public.media_assets') is not null", 'apply migration 20 (supabase/manual/update-20) first.'],
    checks: [
      ['trigger functions not callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
      ['trg_friendship_lock search_path fixed', "(select proconfig from pg_proc where proname = 'trg_friendship_lock') is not null"],
      ['no policy evaluates auth.uid() per row', "not exists (select 1 from pg_policy pol join pg_class c on c.oid = pol.polrelid where c.relnamespace = 'public'::regnamespace and (pg_get_expr(pol.polqual, pol.polrelid) ~ '(?<!SELECT )auth\\.uid\\(\\)' or pg_get_expr(pol.polwithcheck, pol.polrelid) ~ '(?<!SELECT )auth\\.uid\\(\\)'))"],
      ['every foreign key has an index', "not exists (select 1 from pg_constraint con join pg_class cls on cls.oid = con.conrelid where con.contype = 'f' and cls.relnamespace = 'public'::regnamespace and not exists (select 1 from pg_index i where i.indrelid = con.conrelid and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] @> con.conkey and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] <@ con.conkey))"],
    ] },
  { n: 22, file: '20261104000022_reels_live_usernames_music.sql', title: 'Reels, video notes, live notifications, usernames, admin music uploads',
    need: ["exists (select 1 from pg_policy where polname = 'media_select_visible') and to_regclass('public.media_assets') is not null", 'apply migrations 19-21 first.'],
    checks: [
      ['admin music uploads allowed again', "(select pg_get_expr(polwithcheck, polrelid) from pg_policy where polname = 'brand_admin_insert') like '%music/%'"],
      ['reels', "exists (select 1 from information_schema.columns where table_name = 'posts' and column_name = 'is_reel')"],
      ['video notes', "exists (select 1 from information_schema.columns where table_name = 'comments' and column_name = 'video_path') and exists (select 1 from information_schema.columns where table_name = 'messages' and column_name = 'video_note')"],
      ['usernames', "exists (select 1 from pg_proc where proname = 'set_username') and has_function_privilege('anon', 'public.username_available(text)', 'execute')"],
      ['sign-in throttle table is server-only', "to_regclass('public.login_attempts') is not null and not has_table_privilege('authenticated', 'public.login_attempts', 'select')"],
    ] },
  { n: 23, file: '20261105000023_event_media_discover_tiles.sql', title: 'Event background media and Discover tile covers',
    need: ["exists (select 1 from information_schema.columns where table_name = 'comments' and column_name = 'video_path')", 'apply migration 22 (supabase/manual/update-22) first.'],
    checks: [
      ['event background video', "exists (select 1 from information_schema.columns where table_name = 'events' and column_name = 'hero_video_path')"],
      ['event media must be your own upload', "exists (select 1 from pg_trigger where tgname = 'event_media_guard')"],
      ['background video readable with the event', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%hero_video_path%'"],
      ['Discover tile covers (admins only)', "to_regclass('public.discover_tiles') is not null and (select pg_get_expr(polwithcheck, polrelid) from pg_policy where polname = 'brand_admin_insert') like '%discover/%'"],
    ] },
  { n: 24, file: '20261106000024_live_guests.sql', title: 'Group lives: guests on stage',
    need: ["to_regclass('public.discover_tiles') is not null", 'apply migration 23 (supabase/manual/update-23) first.'],
    checks: [
      ['guest list table (host and guest can read; nobody writes directly)', "to_regclass('public.live_guests') is not null and not has_table_privilege('authenticated', 'public.live_guests', 'insert')"],
      ['host-only stage control', "exists (select 1 from pg_proc where proname = 'live_guest_set') and exists (select 1 from pg_proc where proname = 'live_guest_leave')"],
      ['token gate knows guests', "(select prosrc from pg_proc where proname = 'live_token_gate') like '%guest%'"],
    ] },
  { n: 25, file: '20261107000025_media_speed_field_metrics.sql', title: 'Faster media checks, photo display copies, field performance numbers',
    need: ["to_regclass('public.live_guests') is not null", 'apply migration 24 (supabase/manual/update-24) first.'],
    checks: [
      ['file-path indexes for the media read rule', "(select count(*) from pg_indexes where schemaname = 'public' and indexname in ('posts_media_path_idx', 'post_media_path_idx', 'profiles_avatar_path_idx', 'comments_audio_path_idx', 'messages_media_path_idx', 'media_assets_org_path_idx')) = 6"],
      ['photo display copies readable with their post', "exists (select 1 from information_schema.columns where table_name = 'post_media' and column_name = 'display_path') and (select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%display_path%'"],
      ['performance numbers: no direct access, no user id', "to_regclass('public.client_metrics') is not null and not has_table_privilege('authenticated', 'public.client_metrics', 'select') and not exists (select 1 from information_schema.columns where table_name = 'client_metrics' and column_name = 'user_id')"],
      ['performance functions for signed-in members only', "not has_function_privilege('anon', 'public.record_client_metrics(jsonb)', 'execute') and has_function_privilege('authenticated', 'public.client_metrics_summary(integer)', 'execute')"],
    ] },
  { n: 26, file: '20261108000026_story_music_reel_studio.sql', title: 'Memory studio (music, overlays, effects, Close Friends), reel settings, song lengths',
    need: ["to_regclass('public.client_metrics') is not null", 'apply migration 25 (supabase/manual/update-25) first.'],
    checks: [
      ['Close Friends list (owner only)', "to_regclass('public.close_friends') is not null and has_table_privilege('authenticated', 'public.close_friends', 'insert') and not has_table_privilege('anon', 'public.close_friends', 'select')"],
      ['memory song, overlays and effect', "(select count(*) from information_schema.columns where table_name = 'memories' and column_name in ('music_track_id', 'music_title', 'music_path', 'music_start_ms', 'overlays', 'filter')) = 6"],
      ['Close Friends audience understood by the visibility rule', "(select prosrc from pg_proc where proname = 'can_view_memory') like '%close_friends%'"],
      ['memory songs readable with their memory', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%m.music_path%'"],
      ['reel settings and song lengths', "exists (select 1 from information_schema.columns where table_name = 'posts' and column_name = 'reel_edit') and exists (select 1 from information_schema.columns where table_name = 'music_tracks' and column_name = 'duration_ms')"],
    ] },
  { n: 27, file: '20261109000027_feed_suggestions.sql', title: 'Ranked Home feed suggestions (events, artists, people) with reasons',
    need: ["to_regclass('public.close_friends') is not null", 'apply migration 26 (supabase/manual/update-26) first.'],
    checks: [
      ['ranked suggestions for signed-in members only', "has_function_privilege('authenticated', 'public.feed_suggestions(double precision, double precision, integer)', 'execute') and not has_function_privilege('anon', 'public.feed_suggestions(double precision, double precision, integer)', 'execute')"],
      ['"Not interested" is private and written only through the function', "to_regclass('public.suggestion_dismissals') is not null and (select relrowsecurity from pg_class where oid = 'public.suggestion_dismissals'::regclass) and not has_table_privilege('authenticated', 'public.suggestion_dismissals', 'insert')"],
    ] },
  { n: 28, file: '20261110000028_tickets_trust_ledger.sql', title: 'VYBE Tickets: fee policies, sales review, double-entry journal, reconciliation, admission, payout controls',
    need: ["to_regclass('public.suggestion_dismissals') is not null", 'apply migration 27 (supabase/manual/update-27) first.'],
    checks: [
      ['launch terms carried over as fee policy v1 (buyer fee as before, no commission)', "exists (select 1 from public.fee_policies f, public.platform_config c where f.scope = 'platform' and f.buyer_fee_bps = c.fee_bps and f.buyer_fee_fixed_cents = c.fee_fixed_cents and f.commission_bps = 0)"],
      ['every journal entry balances', "not exists (select 1 from public.journal_lines group by entry_id having sum(amount_cents) <> 0)"],
      ['paid ticket sales need review; nobody can pre-approve their own event', "(select require_sales_review from public.platform_config) and exists (select 1 from pg_trigger where tgname = 'event_review_insert') and not has_column_privilege('authenticated', 'public.events', 'sales_review', 'update')"],
      ['ticket codes are no longer readable by organisers or scanners', "not has_column_privilege('authenticated', 'public.tickets', 'code', 'select') and has_function_privilege('authenticated', 'public.my_ticket_code(uuid)', 'execute')"],
      ['payment notifications and reconciliation are server-only', "not has_table_privilege('authenticated', 'public.payment_notifications', 'insert') and not has_function_privilege('authenticated', 'public.record_payment_notification(text, text, text, text, bigint, text)', 'execute')"],
      ['event-bound admission and door teams', "has_function_privilege('authenticated', 'public.admit_ticket(uuid, text)', 'execute') and to_regclass('public.event_staff') is not null and to_regclass('public.ticket_scans') is not null"],
      ['no trigger function callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
    ] },
  { n: 29, file: '20261111000029_tickets_risk_reviews_referrals.sql', title: 'VYBE Tickets: risk engine, payout holds, material changes, reviews and complaints, promoter referrals, exports',
    need: ["to_regclass('public.journal_entries') is not null", 'apply migration 28 (supabase/manual/update-28) first.'],
    checks: [
      ['finance views closed to outsiders (security fix)', "(select prosrc from pg_proc where proname = 'can_view_finance') like '%coalesce%'"],
      ['risk rules seeded; cases are admin-only', "(select count(*) from public.risk_rules) >= 10 and (select relrowsecurity from pg_class where oid = 'public.risk_cases'::regclass)"],
      ['risk signals cannot be raised over the API', "not has_function_privilege('authenticated', 'public.risk_signal(text, text, uuid, jsonb)', 'execute')"],
      ['reviews only through the eligibility check', "to_regclass('public.event_reviews') is not null and not has_table_privilege('authenticated', 'public.event_reviews', 'insert') and has_function_privilege('authenticated', 'public.submit_event_review(uuid, integer, text)', 'execute')"],
      ['complaints and promoter links', "to_regclass('public.event_complaints') is not null and to_regclass('public.promoter_links') is not null and has_function_privilege('authenticated', 'public.create_order(uuid, jsonb, text, text, text)', 'execute')"],
      ['journal knows promoter payable', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'journal_lines_account_known') like '%promoter_payable%'"],
      ['every journal entry balances', "not exists (select 1 from public.journal_lines group by entry_id having sum(amount_cents) <> 0)"],
      ['no trigger function callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
    ] },
  { n: 30, file: '20261112000030_tickets_commission_email_fees.sql', title: 'VYBE Tickets: organiser commission terms, processing fees, transactional email, payout failures',
    need: ["to_regclass('public.risk_rules') is not null", 'apply migration 29 (supabase/manual/update-29) first.'],
    checks: [
      ['new orders: 5 % organiser commission, no buyer fee', "exists (select 1 from public.fee_policies where scope = 'platform' and retired_at is null and commission_bps = 500 and not buyer_fee_enabled) and (select count(*) from public.fee_policies where scope = 'platform' and retired_at is null) = 1"],
      ['provider fees can be booked (server only)', "has_function_privilege('authenticated', 'public.record_processing_fee(uuid, text, text, bigint)', 'execute') = false and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'journal_lines_account_known') like '%processing_expense%'"],
      ['email queue closed to the API; worker key not reachable', "to_regclass('public.email_outbox') is not null and not has_table_privilege('anon', 'public.email_outbox', 'select') and not has_schema_privilege('authenticated', 'vybe_private', 'usage') and not has_function_privilege('authenticated', 'public.email_worker_claim(text, integer)', 'execute')"],
      ['admins can record a payout that could not be paid', "has_function_privilege('authenticated', 'public.admin_mark_payout_failed(uuid, text)', 'execute')"],
      ['every journal entry balances', "not exists (select 1 from public.journal_lines group by entry_id having sum(amount_cents) <> 0)"],
      ['no trigger function callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
    ] },
  { n: 31, file: '20261113000031_pg_net_schema.sql', title: 'Move pg_net out of the public schema',
    need: ["to_regclass('public.email_outbox') is not null", 'apply migration 30 (supabase/manual/update-30) first.'],
    checks: [
      ['pg_net is not in public', "not exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_net' and n.nspname = 'public')"],
      ['the email job can still call out', "not exists (select 1 from pg_extension where extname = 'pg_net') or to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null"],
    ] },
  { n: 32, file: '20261114000032_post_song_start_comment_likes.sql', title: 'Where a post song starts, likes on comments',
    need: ["not exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_net' and n.nspname = 'public')", 'apply migration 31 (supabase/manual/update-31) first.'],
    checks: [
      ['post song start', "exists (select 1 from information_schema.columns where table_name = 'posts' and column_name = 'music_start_ms')"],
      ['comment likes: readable with the comment, written only by yourself', "to_regclass('public.comment_reactions') is not null and (select relrowsecurity from pg_class where oid = 'public.comment_reactions'::regclass) and not has_table_privilege('anon', 'public.comment_reactions', 'select') and not has_table_privilege('authenticated', 'public.comment_reactions', 'update')"],
      ['online status: friends only', "to_regclass('realtime.messages') is null or (select count(*) from pg_policies where schemaname = 'realtime' and tablename = 'messages' and policyname in ('vybe_online_listen', 'vybe_online_announce')) = 2"],
    ] },
  { n: 33, file: '20261115000033_ticket_branding_host_trust.sql', title: 'Branded ticket tiers, host trust card, email retries end',
    need: ["exists (select 1 from information_schema.columns where table_name = 'posts' and column_name = 'music_start_ms')", 'apply migration 32 (supabase/manual/update-32) first.'],
    checks: [
      ['ticket types carry tier, colour, design and perks', "(select count(*) from information_schema.columns where table_name = 'ticket_types' and column_name in ('tier', 'accent', 'design', 'perks')) = 4 and has_column_privilege('authenticated', 'public.ticket_types', 'tier', 'update')"],
      ['host card for signed-in members only', "has_function_privilege('authenticated', 'public.host_reputation(uuid)', 'execute') and not has_function_privilege('anon', 'public.host_reputation(uuid)', 'execute')"],
      ['no email stuck after its last attempt', "not exists (select 1 from public.email_outbox where status in ('pending', 'sending') and attempts >= 5)"],
    ] },
  { n: 34, file: '20261116000034_post_publishing_rules.sql', title: 'Publishing rules: no song-only posts, own finished uploads, no duplicate publish',
    need: ["exists (select 1 from information_schema.columns where table_name = 'ticket_types' and column_name = 'tier')", 'apply migration 33 (supabase/manual/update-33) first.'],
    checks: [
      ['a post needs meaningful text or a photo/video', "exists (select 1 from pg_constraint where conname = 'posts_has_meaningful_content' and convalidated) and not exists (select 1 from pg_constraint where conname = 'posts_has_content') and not public.meaningful_text(' … 🔥 ') and public.meaningful_text('Hi')"],
      ['a post only uses files its author uploaded', "exists (select 1 from pg_constraint where conname = 'posts_media_path_owner' and convalidated)"],
      ['unfinished uploads are refused', "exists (select 1 from pg_trigger where tgname = 'posts_media_uploaded') and exists (select 1 from pg_trigger where tgname = 'post_media_uploaded') and not has_function_privilege('authenticated', 'public.media_uploaded(text)', 'execute')"],
      ['a retried publish cannot duplicate', "exists (select 1 from pg_indexes where indexname = 'posts_author_client_key')"],
      ['no trigger function callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
    ] },
  { n: 35, file: '20261117000035_video_smaller_copy.sql', title: 'Smaller playback copy of a video (quality choice)',
    need: ["exists (select 1 from pg_indexes where indexname = 'posts_author_client_key')", 'apply migration 34 (supabase/manual/update-34) first.'],
    checks: [
      ['authors can set only the copy column', "has_column_privilege('authenticated', 'public.post_media', 'display_path', 'update') and not has_column_privilege('authenticated', 'public.post_media', 'path', 'update') and not has_column_privilege('authenticated', 'public.post_media', 'type', 'update') and exists (select 1 from pg_policies where tablename = 'post_media' and policyname = 'post_media_upd_display')"],
      ['the copy must be a finished upload of the right kind', "exists (select 1 from pg_trigger where tgname = 'post_media_display_ok')"],
      ['existing copies are all photos', "not exists (select 1 from public.post_media where display_path is not null and type <> 'image')"],
      ['no trigger function callable over the API', "not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))"],
    ] },
  { n: 36, file: '20261118000036_sponsored_posts.sql', title: 'Sponsored posts (boost): packages, paid orders, review, delivery, insights, refunds owed',
    need: ["exists (select 1 from pg_trigger where tgname = 'post_media_display_ok') and exists (select 1 from pg_proc where proname = 'can_manage_campaigns')", 'apply migration 35 (supabase/manual/update-35) first.'],
    checks: [
      ['packages exist', "exists (select 1 from public.boost_packages where active)"],
      ['boosts and orders cannot be written directly by members', "not has_table_privilege('authenticated', 'public.sponsored_posts', 'insert') and not has_table_privilege('authenticated', 'public.sponsored_posts', 'update') and not has_table_privilege('authenticated', 'public.sponsor_orders', 'insert') and not has_table_privilege('authenticated', 'public.sponsor_orders', 'update')"],
      ['settling a payment is server-only', "not has_function_privilege('authenticated', 'public.fulfill_sponsor_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.fulfill_sponsor_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('authenticated', 'public.close_sponsor_order(uuid,text)', 'execute')"],
      ['delivery is for signed-in members; review is admin-checked', "has_function_privilege('authenticated', 'public.sponsored_feed(text,integer)', 'execute') and not has_function_privilege('anon', 'public.sponsored_feed(text,integer)', 'execute') and not has_function_privilege('anon', 'public.admin_review_sponsorship(uuid,boolean,text)', 'execute')"],
      ['one open boost per post', "exists (select 1 from pg_indexes where indexname = 'sponsored_posts_open_key')"],
      ['boost notifications are allowed', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check') like '%sponsorship%'"],
      ['members cannot read boosts that are not theirs', "not exists (select 1 from pg_policies where tablename = 'sponsored_posts' and policyname = 'sponsored_posts_read' and qual not like '%is_admin()%')"],
    ] },
  { n: 37, file: '20261119000037_rotating_ticket_qr.sql', title: 'Rotating, signed ticket QR (anti-screenshot, anti-tamper)',
    need: ["to_regclass('public.sponsored_posts') is not null and exists (select 1 from pg_proc where proname = 'admit_ticket')", 'apply migration 36 (supabase/manual/update-36) first.'],
    checks: [
      ['the signing secret exists and is unreadable by members', "(select count(*) from public.qr_secret) = 1 and not has_table_privilege('authenticated', 'public.qr_secret', 'select') and not has_table_privilege('anon', 'public.qr_secret', 'select')"],
      ['nobody outside the database can sign', "not has_function_privilege('authenticated', 'public.qr_sig(uuid,bigint)', 'execute') and not has_function_privilege('anon', 'public.qr_sig(uuid,bigint)', 'execute')"],
      ['holders can fetch their QR tokens; signed-out visitors cannot', "has_function_privilege('authenticated', 'public.my_ticket_qr(uuid,integer)', 'execute') and not has_function_privilege('anon', 'public.my_ticket_qr(uuid,integer)', 'execute')"],
      ['the admin switch exists and starts off (static codes still work until you turn it on)', "exists (select 1 from public.platform_config where id and require_rotating_qr = false) and has_function_privilege('authenticated', 'public.admin_set_rotating_qr(boolean)', 'execute') and not has_function_privilege('anon', 'public.admin_set_rotating_qr(boolean)', 'execute')"],
      ['door log accepts the new answers', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'ticket_scans_result_check') like '%expired_qr%' and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'ticket_scans_result_check') like '%static_code%'"],
      ['redemption is still members-with-door-access only', "has_function_privilege('authenticated', 'public.admit_ticket(uuid,text)', 'execute') and not has_function_privilege('anon', 'public.admit_ticket(uuid,text)', 'execute')"],
    ] },
  { n: 38, file: '20261120000038_profile_motion_avatar.sql', title: 'Short motion profile pictures',
    need: ["exists (select 1 from pg_proc where proname = 'my_ticket_qr')", 'apply migration 37 (supabase/manual/update-37) first.'],
    checks: [
      ['profiles have the motion picture column and everyone can read it', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'avatar_motion_path') and has_column_privilege('authenticated', 'public.profiles', 'avatar_motion_path', 'select')"],
      ['only the owner can set it (column update grant plus the ownership trigger)', "has_column_privilege('authenticated', 'public.profiles', 'avatar_motion_path', 'update') and exists (select 1 from pg_trigger where tgname = 'profiles_motion_ok')"],
      ['clips can be read by people who can read the profile', "exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'media_select_visible' and qual like '%avatar_motion_path%')"],
    ] },
  { n: 39, file: '20261121000039_video_editor_post_controls.sql', title: 'Video editing and post controls',
    need: ["exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'avatar_motion_path')", 'apply migration 38 (supabase/manual/update-38) first.'],
    checks: [
      ['videos can store a trim and sound-off choice', "(select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'post_media' and column_name in ('trim_start_ms', 'trim_end_ms', 'muted')) = 3 and exists (select 1 from pg_constraint where conname = 'post_media_trim_ok')"],
      ['posts can switch comments off and hide counts', "(select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'posts' and column_name in ('comments_off', 'hide_counts')) = 2"],
      ['the database refuses comments on a post with comments off', "exists (select 1 from pg_trigger where tgname = 'comments_allowed')"],
      ['authors can change both switches on their own posts', "has_column_privilege('authenticated', 'public.posts', 'comments_off', 'update') and has_column_privilege('authenticated', 'public.posts', 'hide_counts', 'update')"],
    ] },
  { n: 40, file: '20261122000040_community_pages.sql', title: 'Community pages: picture and who may post',
    need: ["exists (select 1 from pg_trigger where tgname = 'comments_allowed')", 'apply migration 39 (supabase/manual/update-39) first.'],
    checks: [
      ['communities have a picture and a posting rule', "(select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'communities' and column_name in ('avatar_path', 'post_policy')) = 2"],
      ['the database enforces who may post', "exists (select 1 from pg_trigger where tgname = 'community_post_policy')"],
      ['owners and admins can change both (row security limits it to them)', "has_column_privilege('authenticated', 'public.communities', 'avatar_path', 'update') and has_column_privilege('authenticated', 'public.communities', 'post_policy', 'update')"],
      ['community pictures can be read by people who can see the community', "exists (select 1 from pg_policies where schemaname = 'storage' and policyname = 'media_select_visible' and qual like '%c.avatar_path%')"],
    ] },
  { n: 41, file: '20261123000041_comment_reaction_kinds.sql', title: 'A choice of reactions on comments',
    need: ["to_regclass('public.comment_reactions') is not null and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'communities' and column_name = 'post_policy')", 'apply migration 40 (supabase/manual/update-40) first.'],
    checks: [
      ['comment reactions say which reaction they are', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comment_reactions' and column_name = 'reaction')"],
      ['only the six known reactions are allowed', "exists (select 1 from pg_constraint where conname = 'comment_reactions_reaction_ok')"],
      ['people can switch their own reaction (and only their own)', "has_column_privilege('authenticated', 'public.comment_reactions', 'reaction', 'update') and exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'comment_reactions' and policyname = 'comment_reactions_update')"],
    ] },
  { n: 42, file: '20261124000042_profile_connections.sql', title: 'Followers and following lists',
    need: ["exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comment_reactions' and column_name = 'reaction')", 'apply migration 41 (supabase/manual/update-41) first.'],
    checks: [
      ['the followers / following list exists for signed-in members only', "has_function_privilege('authenticated', 'public.profile_connections(uuid,text,integer,integer)', 'execute') and not has_function_privilege('anon', 'public.profile_connections(uuid,text,integer,integer)', 'execute')"],
    ] },
  { n: 43, file: '20261125000043_event_admission.sql', title: 'Event admission: entry windows, sessions, zones and gates, reserved seats, scanner sessions',
    need: ["to_regprocedure('public.profile_connections(uuid,text,integer,integer)') is not null and exists (select 1 from pg_proc where proname = 'my_ticket_qr')", 'apply migration 42 (supabase/manual/update-42) first.'],
    checks: [
      ['events: postponed status and entry window', "exists (select 1 from information_schema.columns where table_name = 'events' and column_name = 'doors_open_at') and pg_get_constraintdef((select oid from pg_constraint where conname = 'events_status_check')) like '%postponed%'"],
      ['sessions, zones, gates and seats with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('event_sessions', 'event_zones', 'event_gates', 'event_seats', 'gate_zones', 'ticket_type_zones', 'ticket_type_sessions') and relrowsecurity) = 7"],
      ['every ticket has a unique reference', "not exists (select 1 from public.tickets where ref is null) and exists (select 1 from pg_indexes where indexname = 'tickets_ref_key')"],
      ['a seat can hold one live ticket; a ticket enters once', "exists (select 1 from pg_indexes where indexname = 'tickets_live_seat_key') and exists (select 1 from pg_indexes where indexname = 'ticket_admissions_once')"],
      ['admission history is append-only and not writable over the API', "exists (select 1 from pg_trigger where tgname = 'append_only' and tgrelid = 'public.ticket_admissions'::regclass) and not has_table_privilege('authenticated', 'public.ticket_admissions', 'insert')"],
      ['the decision core is server-only; the door API is members-only', "not has_function_privilege('authenticated', 'public.admission_core(uuid,uuid,uuid,uuid,text,uuid,text,text)', 'execute') and has_function_privilege('authenticated', 'public.admission_scan(uuid,text,uuid,text)', 'execute') and not has_function_privilege('anon', 'public.admission_scan(uuid,text,uuid,text)', 'execute')"],
      ['older entry points run through the new rules', "(select prosrc from pg_proc where proname = 'admit_ticket') like '%admission_core%' and (select prosrc from pg_proc where proname = 'my_ticket_qr') like '%VYBE3%'"],
      ['tickets redeemed before this update count as entered', "not exists (select 1 from public.tickets t where t.status = 'used' and not exists (select 1 from public.ticket_admissions a where a.ticket_id = t.id))"],
    ] },
  { n: 44, file: '20261126000044_tickets_operations.sql', title: 'VYBE Tickets operations: seat selection, zone capacity, offline admission, investigation, ticket email, retention',
    need: ["to_regprocedure('public.admission_scan(uuid,text,uuid,text)') is not null", 'apply migration 43 (supabase/manual/update-43) first.'],
    checks: [
      ['seat holds: one live hold per seat, not writable over the API', "exists (select 1 from pg_indexes where indexname = 'seat_holds_one_live') and not has_table_privilege('authenticated', 'public.seat_holds', 'insert')"],
      ['checkout with chosen seats and zone/session capacity at checkout', "has_function_privilege('authenticated', 'public.create_seated_order(uuid,jsonb,text,text,text)', 'execute') and exists (select 1 from pg_trigger where tgname = 'order_item_capacity')"],
      ['admission modes default to online-only', "(select column_default from information_schema.columns where table_name = 'events' and column_name = 'admission_mode') like '%online_only%'"],
      ['offline manifests and sync (supervisors / own sessions only)', "has_function_privilege('authenticated', 'public.offline_manifest(uuid)', 'execute') and has_function_privilege('authenticated', 'public.offline_sync(uuid,jsonb,text)', 'execute') and not has_function_privilege('anon', 'public.offline_sync(uuid,jsonb,text)', 'execute')"],
      ['investigation: cases, append-only case history, two-person actions', "to_regclass('public.scan_cases') is not null and exists (select 1 from pg_trigger where tgname = 'append_only' and tgrelid = 'public.scan_case_events'::regclass) and exists (select 1 from pg_constraint where conrelid = 'public.scan_case_actions'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%decided_by <> requested_by%')"],
      ['ticket email: suppressions and resend', "to_regclass('public.email_suppressions') is not null and has_function_privilege('authenticated', 'public.resend_ticket_email(uuid)', 'execute')"],
      ['retention registry: nothing approved by this update', "(select count(*) from public.retention_policies) >= 12 and not exists (select 1 from public.retention_policies where approved and approval_reference = '')"],
      ['retention and investigation data are admin/investigator-only', "not has_table_privilege('authenticated', 'public.retention_runs', 'insert') and not has_table_privilege('anon', 'public.scan_cases', 'select')"],
    ] },
  { n: 45, file: '20261204000045_creator_hq.sql', title: 'Creator HQ foundation: disciplines, Brand Studio, portfolio, career centre',
    need: ["to_regclass('public.seat_holds') is not null", 'apply migration 44 (supabase/manual/update-44) first.'],
    checks: [
      ['creator tables with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('creator_disciplines', 'creator_profiles', 'creator_profile_disciplines', 'creator_brand_kits', 'portfolio_items', 'career_credits', 'career_goals')) = 7"],
      ['discipline list seeded (no creators, portfolios or numbers)', "(select count(*) from public.creator_disciplines) >= 27"],
      ['disciplines only through creator_set_disciplines', "not has_table_privilege('authenticated', 'public.creator_profile_disciplines', 'insert') and has_function_privilege('authenticated', 'public.creator_set_disciplines(jsonb)', 'execute')"],
      ['credit confirmation only by the organisation', "not has_column_privilege('authenticated', 'public.career_credits', 'confirmed_at', 'update') and has_function_privilege('authenticated', 'public.career_credit_confirm(uuid,boolean)', 'execute')"],
      ['own uploads only for portfolio media and logos', "exists (select 1 from pg_trigger where tgname = 'creator_media_guard' and tgrelid = 'public.portfolio_items'::regclass)"],
      ['nothing readable signed out', "not has_table_privilege('anon', 'public.creator_profiles', 'select') and not has_table_privilege('anon', 'public.portfolio_items', 'select')"],
      ['media read rule includes portfolio and logos', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%portfolio_items%'"],
    ] },
  { n: 46, file: '20261205000046_industry.sql', title: 'VYBE INDUSTRY: directory, organisation industry roles, opportunities and applications',
    need: ["to_regclass('public.creator_profiles') is not null", 'apply migration 45 (supabase/manual/update-45) first.'],
    checks: [
      ['opportunities and applications with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('opportunities', 'opportunity_applications')) = 2"],
      ['applications only through the functions', "not has_table_privilege('authenticated', 'public.opportunity_applications', 'insert') and has_function_privilege('authenticated', 'public.opportunity_apply(uuid,text,uuid[])', 'execute') and has_function_privilege('authenticated', 'public.opportunity_review(uuid,text)', 'execute')"],
      ['directory for signed-in people only', "has_function_privilege('authenticated', 'public.industry_directory(text,text,text,text,integer,integer)', 'execute') and not has_function_privilege('anon', 'public.industry_directory(text,text,text,text,integer,integer)', 'execute')"],
      ['organisation industry roles', "exists (select 1 from information_schema.columns where table_name = 'organizations' and column_name = 'industry_roles')"],
      ['new notification types', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%opportunity_application%'"],
    ] },
  { n: 47, file: '20261206000047_creator_plans_commissions.sql', title: 'Commercial model: creator plans and transparent commissions (admin-configurable, never above 10%)',
    need: ["to_regclass('public.opportunities') is not null", 'apply migration 46 (supabase/manual/update-46) first.'],
    checks: [
      ['creator plans: Free on, Pro and Studio off until an admin prices them', "exists (select 1 from public.plans where id = 'creator_free' and active and price_cents = 0) and exists (select 1 from public.plans where id = 'creator_pro') and not exists (select 1 from public.plans where audience = 'creator' and id not like 'creator%')"],
      ['every plan has a live rate for every product', "(select count(*) from public.commission_rates where retired_at is null) >= 12"],
      ['no rate can exceed 10%', "not exists (select 1 from public.commission_rates where commission_bps > 1000) and pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.commission_rates'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%commission_bps%')) like '%1000%'"],
      ['rates are versioned and immutable', "exists (select 1 from pg_trigger where tgname = 'commission_rate_immutable')"],
      ['admin-only changes; public price list', "has_function_privilege('authenticated', 'public.admin_set_commission(text,text,integer,text,timestamp with time zone)', 'execute') and has_function_privilege('anon', 'public.commercial_terms()', 'execute') and not has_function_privilege('authenticated', 'public.commission_for(uuid,text,timestamp with time zone)', 'execute')"],
    ] },
  { n: 48, file: '20261206000048_music_releases_splits.sql', title: 'VYBE MUSIC: releases, tracks and royalty splits',
    need: ["to_regclass('public.commission_rates') is not null", 'apply migration 47 (supabase/manual/update-47) first.'],
    checks: [
      ['releases, tracks and splits with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('music_releases', 'music_release_tracks', 'music_track_splits')) = 3"],
      ['splits only through the functions', "not has_table_privilege('authenticated', 'public.music_track_splits', 'insert') and has_function_privilege('authenticated', 'public.music_set_splits(uuid,jsonb)', 'execute')"],
      ['audio recorded only by the server', "not has_function_privilege('authenticated', 'public.music_set_audio(uuid,text,text,bigint,integer)', 'execute') and not has_column_privilege('authenticated', 'public.music_release_tracks', 'audio_key', 'update') and not has_column_privilege('authenticated', 'public.music_release_tracks', 'audio_key', 'select')"],
      ['nothing readable signed out', "not has_table_privilege('anon', 'public.music_releases', 'select')"],
      ['media read rule includes release artwork', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'media_select_visible') like '%music_releases%'"],
    ] },
  { n: 49, file: '20261207000049_connect_bookings.sql', title: 'VYBE CONNECT: book creators in the app (payments, commission, payouts)',
    need: ["to_regclass('public.music_releases') is not null", 'apply migration 48 (supabase/manual/update-48) first.'],
    checks: [
      ['services, bookings and booking orders with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('booking_services', 'bookings', 'booking_orders')) = 3"],
      ['bookings change only through the functions', "not has_table_privilege('authenticated', 'public.bookings', 'insert') and not has_table_privilege('authenticated', 'public.bookings', 'update') and has_function_privilege('authenticated', 'public.booking_request(uuid,uuid,timestamp with time zone,integer,text,text)', 'execute')"],
      ['only verified payments confirm a booking', "not has_function_privilege('authenticated', 'public.fulfill_booking_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.fulfill_booking_order(uuid,text,text,bigint)', 'execute')"],
      ['booking money joins the payout balance', "exists (select 1 from information_schema.columns where table_name = 'ledger_entries' and column_name = 'booking_id') and pg_get_functiondef('public.payout_balance(uuid)'::regprocedure) like '%booking_settled%'"],
      ['new notification types', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%booking_request%'"],
    ] },
  { n: 50, file: '20261208000050_stage_passes.sql', title: 'VYBE STAGE: paid live stages (passes, commission, payouts)',
    need: ["to_regclass('public.bookings') is not null", 'apply migration 49 (supabase/manual/update-49) first.'],
    checks: [
      ['stage passes and orders with row security, changed only by functions', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('stage_passes', 'stage_orders')) = 2 and not has_table_privilege('authenticated', 'public.stage_passes', 'insert') and not has_table_privilege('authenticated', 'public.stage_passes', 'update')"],
      ['only verified payments create a pass', "not has_function_privilege('authenticated', 'public.fulfill_stage_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.fulfill_stage_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('authenticated', 'public.live_host_published(text,text)', 'execute')"],
      ['paid stages admit pass holders only', "pg_get_functiondef('public.can_watch_stream(uuid)'::regprocedure) like '%stage_passes%' and exists (select 1 from pg_trigger where tgname = 'stage_guard')"],
      ['stage money joins the payout balance', "exists (select 1 from information_schema.columns where table_name = 'ledger_entries' and column_name = 'stage_pass_id') and pg_get_functiondef('public.payout_balance(uuid)'::regprocedure) like '%stage_settled%'"],
      ['new notification types', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%stage_pass%'"],
    ] },
  { n: 51, file: '20261209000051_stream_video.sql', title: 'Cloudflare Stream: direct video uploads and delivery',
    need: ["to_regclass('public.post_media') is not null", 'apply the earlier migrations first.'],
    checks: [
      ['Stream records and the signing key exist with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('stream_videos', 'stream_signing_key')) = 2"],
      ['app users cannot read or write them', "not has_table_privilege('authenticated', 'public.stream_videos', 'select') and not has_table_privilege('anon', 'public.stream_videos', 'select') and not has_table_privilege('authenticated', 'public.stream_signing_key', 'select') and not has_table_privilege('authenticated', 'public.stream_videos', 'insert')"],
      ['backfill and orphan lists are for the server only', "not has_function_privilege('authenticated', 'public.stream_backfill_candidates(integer)', 'execute') and not has_function_privilege('authenticated', 'public.stream_orphans(integer)', 'execute')"],
      ['direct uploads count as uploaded once confirmed; visibility check for members only', "pg_get_functiondef('public.media_uploaded(text)'::regprocedure) like '%stream_videos%' and has_function_privilege('authenticated', 'public.media_visible_many(text[])', 'execute') and not has_function_privilege('anon', 'public.media_visible_many(text[])', 'execute') and not has_function_privilege('authenticated', 'public.media_uploaded(text)', 'execute')"],
    ] },
  { n: 52, file: '20261210000052_media_r2_store.sql', title: 'Pictures on Cloudflare R2, every video on Stream (nothing deleted)',
    need: ["to_regclass('public.stream_videos') is not null", 'apply update 51 first.'],
    checks: [
      ['R2 records and copy failures exist with row security', "(select count(*) from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity and relname in ('media_objects', 'media_copy_failures')) = 2"],
      ['app users cannot read or write them', "not has_table_privilege('authenticated', 'public.media_objects', 'select') and not has_table_privilege('authenticated', 'public.media_objects', 'insert') and not has_table_privilege('anon', 'public.media_objects', 'select') and not has_table_privilege('authenticated', 'public.media_copy_failures', 'select')"],
      ['copy lists and progress are for the server only', "not has_function_privilege('authenticated', 'public.r2_copy_candidates(integer)', 'execute') and not has_function_privilege('authenticated', 'public.media_move_progress()', 'execute') and not has_function_privilege('authenticated', 'public.media_in_use(text)', 'execute') and not has_function_privilege('authenticated', 'public.r2_orphans(integer)', 'execute')"],
      ['R2 uploads count as uploaded once recorded', "pg_get_functiondef('public.media_uploaded(text)'::regprocedure) like '%media_objects%'"],
    ] },
  { n: 53, file: '20261211000053_media_r2_sounds_files_auto.sql', title: 'Voice notes, songs and chat files on R2; automatic copying switch (off)',
    need: ["to_regclass('public.media_objects') is not null", 'apply update 52 first.'],
    checks: [
      ['R2 records know their bucket', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'media_objects' and column_name = 'bucket')"],
      ['chat files open only for the sender and the conversation', "has_function_privilege('authenticated', 'public.attachment_visible(text)', 'execute') and not has_function_privilege('anon', 'public.attachment_visible(text)', 'execute')"],
      ['the automatic switch exists, starts off and is for the server only', "(select count(*) from public.media_move_auto) = 1 and not has_table_privilege('authenticated', 'public.media_move_auto', 'select') and not has_function_privilege('authenticated', 'public.media_auto_set(boolean, uuid, text)', 'execute') and not has_function_privilege('authenticated', 'public.media_worker_ok(text)', 'execute')"],
      ['the copy list covers chat files', "pg_get_functiondef('public.r2_copy_pending()'::regprocedure) like '%attachments%'"],
    ] },
  { n: 54, file: '20261212000054_chat_device_links.sql', title: 'Automatic secure chat on new devices (approve from another device)',
    need: ["to_regclass('public.chat_key_events') is not null", 'apply update 14 first.'],
    checks: [
      ['new-device requests exist with row security', "to_regclass('public.chat_device_links') is not null and (select relrowsecurity from pg_class where oid = 'public.chat_device_links'::regclass)"],
      ['members cannot write requests directly', "not has_table_privilege('authenticated', 'public.chat_device_links', 'insert') and not has_table_privilege('authenticated', 'public.chat_device_links', 'update')"],
      ['only signed-in members can ask, answer and collect', "has_function_privilege('authenticated', 'public.chat_link_request(text, text)', 'execute') and not has_function_privilege('anon', 'public.chat_link_answer(uuid, text)', 'execute') and not has_function_privilege('anon', 'public.chat_link_take(uuid)', 'execute')"],
      ['linking is recorded in the security activity', "pg_get_constraintdef((select oid from pg_constraint where conname = 'chat_key_events_action_check')) like '%device_linked%'"],
    ] },
  { n: 55, file: '20261213000055_brand_media_r2.sql', title: 'Brand media (hero, billboards, promos, tiles, music catalogue) served from Cloudflare R2',
    need: ["to_regclass('public.media_objects') is not null and to_regprocedure('public.r2_copy_pending()') is not null", 'apply updates 52 and 53 first.'],
    checks: [
      ['brand copies are recorded, out of reach of members', "to_regclass('public.brand_objects') is not null and (select relrowsecurity from pg_class where oid = 'public.brand_objects'::regclass) and not has_table_privilege('authenticated', 'public.brand_objects', 'select')"],
      ['only the server decides where a brand file is served from', "to_regprocedure('public.brand_on_r2(text)') is not null and not has_function_privilege('anon', 'public.brand_on_r2(text)', 'execute')"],
      ['the copy job can list brand files to copy', "to_regprocedure('public.brand_copy_candidates(integer)') is not null and to_regprocedure('public.brand_orphans(integer)') is not null"],
      ['the admin progress shows brand media', "pg_get_functiondef('public.media_move_progress()'::regprocedure) like '%brand%'"],
    ] },
  { n: 56, file: '20261214000056_media_health.sql', title: 'Media health: upload and playback success and failure counts for admins',
    need: ["to_regprocedure('public.is_admin()') is not null", 'apply update 1 first.'],
    checks: [
      ['media health counters exist with row security', "to_regclass('public.media_health') is not null and (select relrowsecurity from pg_class where oid = 'public.media_health'::regclass)"],
      ['members can only report through the function', "has_function_privilege('authenticated', 'public.record_media_health(jsonb)', 'execute') and not has_table_privilege('authenticated', 'public.media_health', 'select') and not has_function_privilege('anon', 'public.record_media_health(jsonb)', 'execute')"],
      ['admins can read the summary', "to_regprocedure('public.media_health_summary(integer)') is not null"],
    ] },
  { n: 57, file: '20261215000057_booking_stage_chargebacks.sql', title: 'Chargebacks on bookings and stage passes (held while open; lost ones charged to the creator up to their net)',
    need: ["to_regclass('public.bookings') is not null and to_regclass('public.stage_passes') is not null", 'apply updates 49 and 50 first.'],
    checks: [
      ['chargebacks can be recorded on bookings and stage passes', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'disputes' and column_name = 'booking_id') and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'disputes' and column_name = 'stage_pass_id')"],
      ['only staff can record and resolve them', "to_regprocedure('public.admin_open_payment_dispute(text, uuid, bigint, text)') is not null and not has_function_privilege('anon', 'public.admin_resolve_payment_dispute(uuid, text, text)', 'execute')"],
      ['money under an open chargeback is held', "pg_get_functiondef('public.booking_settled(public.bookings, integer)'::regprocedure) like '%disputes%' and pg_get_functiondef('public.stage_settled(public.stage_passes, public.live_streams, integer)'::regprocedure) like '%disputes%'"],
    ] },
  // An operational switch, not a schema change: no migration file, so a fresh database never turns copying on by itself.
  // Exactly what Admin → Performance → Media storage → "Copy automatically" does (media-url 'auto'): turn it on and tell the
  // database the media-move function's address. It only copies (never deletes); turning it off again is the same switch.
  { n: 58, sql: `do $$ begin
  if not exists (select 1 from cron.job where jobname = 'vybe-media-move') then
    raise exception 'Stopped before changing anything: the 5-minute copy job (pg_cron) is not scheduled on this database.';
  end if;
end $$;
select public.media_auto_set(true, null, 'https://ukgtcungmisthtmknxni.supabase.co/functions/v1/media-move');`,
    title: 'Turn on automatic copying to R2 and Stream (the Copy automatically switch)',
    need: ["to_regprocedure('public.media_auto_set(boolean, uuid, text)') is not null and to_regclass('cron.job') is not null and exists (select 1 from pg_extension where extname = 'pg_net')", 'apply update 53 first; pg_cron and pg_net must be enabled.'],
    checks: [
      ['automatic copying is on', "(select enabled from public.media_move_auto where id)"],
      ['the database knows where the copy function is', "(select url from vybe_private.workers where name = 'media-move') = 'https://ukgtcungmisthtmknxni.supabase.co/functions/v1/media-move'"],
      ['the 5-minute copy job is scheduled', "exists (select 1 from cron.job where jobname = 'vybe-media-move' and active)"],
    ] },
  // Read-only: changes nothing. Run it any time to confirm automatic copying is really working.
  { n: 59, sql: `select 1;`,
    title: 'Check that automatic copying is running (read-only)',
    need: ["to_regclass('public.media_move_auto') is not null", 'apply update 53 first.'],
    checks: [
      ['automatic copying is on', "coalesce((select enabled from public.media_move_auto where id), false)"],
      ['the copy job ran in the last 15 minutes', "coalesce((select last_run_at > now() - interval '15 minutes' from public.media_move_auto where id), false)"],
      ['R2 and Stream are both set up for it', "coalesce((select last_result not like '%not set up%' from public.media_move_auto where id), false)"],
      ['its last run had no errors', "coalesce((select last_result ~ '^[0-9]+ files copied · [0-9]+ videos sent$' from public.media_move_auto where id), false)"],
    ] },
  // Read-only diagnostics for the native overhaul audit: changes nothing and reads only counts (no names, emails or amounts per
  // person). "ok" is true when that area looks healthy; "detail" carries the counts behind it.
  { n: 60, sql: `select 1;`,
    title: 'Diagnose stage passes, live endings and billboard media (read-only)',
    need: ["to_regclass('public.stage_orders') is not null and to_regclass('public.brand_objects') is not null", 'apply updates 50 and 55 first.'],
    checks: [
      ['every paid stage order has a pass', "not exists (select 1 from public.stage_orders o where o.status = 'paid' and not exists (select 1 from public.stage_passes p where p.order_id = o.id))",
        "(select coalesce(string_agg(status || ': ' || n, ', ' order by status), 'no stage orders') from (select status, count(*) n from public.stage_orders group by status) x)"],
      ['passes of paid orders are active', "not exists (select 1 from public.stage_passes p where p.status = 'refund_due')",
        "(select coalesce(string_agg(status || ': ' || n, ', ' order by status), 'no passes') from (select status, count(*) n from public.stage_passes group by status) x)"],
      ['no pending stage order older than an hour', "not exists (select 1 from public.stage_orders where status = 'pending' and created_at < now() - interval '1 hour')",
        "(select 'pending > 1h: ' || count(*) from public.stage_orders where status = 'pending' and created_at < now() - interval '1 hour')"],
      ['stage payment notifications were all settled', "not exists (select 1 from public.payment_notifications n join public.stage_orders o on o.id::text = n.order_ref where n.outcome not in ('fulfilled', 'closed', 'ignored'))",
        "(select coalesce(string_agg(outcome || ': ' || n, ', ' order by outcome), 'no stage notifications') from (select n.outcome, count(*) n from public.payment_notifications n join public.stage_orders o on o.id::text = n.order_ref group by n.outcome) x)"],
      ['no paid stage the holder cannot enter', "not exists (select 1 from public.stage_passes p join public.live_streams s on s.id = p.stream_id where p.status in ('active', 'disputed') and s.access <> 'paid')",
        "(select 'stages by status: ' || coalesce(string_agg(status || ' ' || n, ', ' order by status), 'none') from (select status, count(*) n from public.live_streams where access = 'paid' group by status) x)"],
      ['no stream left live for over 12 hours', "not exists (select 1 from public.live_streams where status = 'live' and coalesce(started_at, created_at) < now() - interval '12 hours')",
        "(select 'live now: ' || count(*) filter (where status = 'live') || ', live > 12h: ' || count(*) filter (where status = 'live' and coalesce(started_at, created_at) < now() - interval '12 hours') || ', ended by host: ' || count(*) filter (where ended_reason = 'host') || ', ended other: ' || count(*) filter (where status = 'ended' and ended_reason is distinct from 'host') from public.live_streams)"],
      ['every live billboard file exists in storage', "not exists (select 1 from public.promo_slides s where s.status = 'live' and s.media_path is not null and not exists (select 1 from storage.objects o where o.bucket_id = 'brand' and o.name = s.media_path))",
        "(select 'live slides: ' || count(*) || ', with media: ' || count(media_path) || ', video: ' || count(*) filter (where media_type = 'video') || ', file missing: ' || count(*) filter (where media_path is not null and not exists (select 1 from storage.objects o where o.bucket_id = 'brand' and o.name = media_path)) || ', on R2: ' || count(*) filter (where media_path is not null and public.brand_on_r2(media_path)) from public.promo_slides where status = 'live')"],
    ] },
  // Read-only, aggregates only: does any payment gateway reach us at all, and where did the one stage order stop?
  { n: 61, sql: `select 1;`,
    title: 'Diagnose payment notifications and the stage order flow (read-only)',
    need: ["to_regclass('public.payment_notifications') is not null and to_regclass('public.stage_orders') is not null", 'apply updates 28 and 50 first.'],
    checks: [
      ['gateway notifications have ever arrived', "exists (select 1 from public.payment_notifications)",
        "(select coalesce(string_agg(provider || '/' || outcome || '/' || coalesce(order_kind, 'other') || ': ' || n || ' (last ' || to_char(last, 'YYYY-MM-DD') || ')', ', '), 'none ever') from (select provider, outcome, order_kind, count(*) n, max(last_seen_at) last from public.payment_notifications group by 1, 2, 3) x)"],
      ['ticket orders get paid', "exists (select 1 from public.orders where status = 'paid')",
        "(select coalesce(string_agg(status || ': ' || n, ', '), 'no orders') from (select status, count(*) n from public.orders group by status) x)"],
      ['stage orders reached a gateway', "not exists (select 1 from public.stage_orders where provider is null)",
        "(select coalesce(string_agg(coalesce(provider, 'no provider') || ' ' || status || ' ' || total_cents || 'c, made ' || to_char(created_at, 'YYYY-MM-DD HH24:MI') || ', expires ' || coalesce(to_char(expires_at, 'YYYY-MM-DD HH24:MI'), '-'), '; '), 'none') from public.stage_orders)"],
      ['paid stages started and ended normally', "true",
        "(select coalesce(string_agg(status || ', ' || price_cents || 'c, started ' || coalesce(to_char(started_at, 'YYYY-MM-DD HH24:MI'), 'never') || ', ended ' || coalesce(ended_reason, '-') || ', host on camera ' || (host_published_at is not null), '; '), 'none') from public.live_streams where access = 'paid')"],
    ] },
  { n: 62, file: '20261216000058_opportunities.sql', title: 'VYBE OPPORTUNITIES foundation: personal posts, categories, budgets, lifecycle, saves (migration 58)',
    need: ["to_regclass('public.opportunity_applications') is not null", 'apply migration 46 (supabase/manual/update-46) first.'],
    checks: [
      ['opportunities have categories, budgets and a lifecycle', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'opportunities' and column_name = 'category' and is_nullable = 'NO') and pg_get_constraintdef((select oid from pg_constraint where conname = 'opportunities_status_check')) like '%archived%'"],
      ['saved opportunities are private', "(select relrowsecurity from pg_class where oid = 'public.opportunity_saves'::regclass) and not has_table_privilege('anon', 'public.opportunity_saves', 'select')"],
      ['reads run as the caller and need sign-in', "has_function_privilege('authenticated', 'public.opportunities_explore(text,text,text,text,boolean,boolean,timestamptz,integer)', 'execute') and not has_function_privilege('anon', 'public.opportunities_explore(text,text,text,text,boolean,boolean,timestamptz,integer)', 'execute') and not (select prosecdef from pg_proc where oid = 'public.opp_json(public.opportunities)'::regprocedure)"],
      ['opportunities can be reported', "pg_get_constraintdef((select oid from pg_constraint where conname = 'reports_entity_type_check')) like '%opportunity%'"],
    ] },
  { n: 63, file: '20261217000059_recaps.sql', title: 'VYBE RECAPS: experiences, members, recaps, chapters, contributions, versions, Studio tiers (migration 59)',
    need: ["to_regclass('public.opportunity_saves') is not null and to_regclass('public.media_objects') is not null", 'apply update 62 (supabase/manual/update-62) first.'],
    checks: [
      ['experiences and recaps exist with row security on', "(select bool_and(relrowsecurity) from pg_class where oid in ('public.experiences'::regclass, 'public.experience_members'::regclass, 'public.recaps'::regclass, 'public.recap_assets'::regclass, 'public.recap_versions'::regclass, 'public.studio_entitlements'::regclass))"],
      ['members can only write through the functions', "not has_table_privilege('authenticated', 'public.recap_assets', 'insert') and not has_table_privilege('authenticated', 'public.experiences', 'update') and not has_table_privilege('anon', 'public.experiences', 'select')"],
      ['recap media is signed for members and counts as in use', "pg_get_functiondef('public.media_visible_many(text[])'::regprocedure) like '%recap_assets%' and pg_get_functiondef('public.media_in_use(text)'::regprocedure) like '%recap_assets%'"],
      ['only the free Studio tier is on sale', "(select count(*) from public.plans where audience = 'studio' and active) = 1 and exists (select 1 from public.plans where id = 'studio_participant' and active and price_cents = 0)"],
      ['recaps can be reported', "pg_get_constraintdef((select oid from pg_constraint where conname = 'reports_entity_type_check')) like '%recap_asset%'"],
    ] },
  { n: 64, file: '20261218000060_recaps_live_reels.sql', title: 'VYBE RECAPS: Live / Stage streams as a source; your recap clips to Reels (migration 60)',
    need: ["to_regclass('public.experiences') is not null", 'apply update 63 (supabase/manual/update-63) first.'],
    checks: [
      ['experiences can come from a stream', "pg_get_constraintdef((select oid from pg_constraint where conname = 'experiences_source_check')) like '%live%' and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'experiences' and column_name = 'stream_id')"],
      ['who watched is read from the stream', "pg_get_functiondef('public.experience_signals(uuid,uuid)'::regprocedure) like '%live_access_log%'"],
      ['a reel can only point at a clip its author added', "exists (select 1 from pg_trigger where tgname = 'post_recap_link' and tgrelid = 'public.posts'::regclass)"],
      ['the sharing functions exist', "to_regprocedure('public.recap_asset_to_reel(uuid,text,text)') is not null and to_regprocedure('public.experience_create_from_live(uuid,text,text)') is not null"],
    ] },
  { n: 65, file: '20261219000061_communities_spaces.sql', title: 'VYBE Communities: eight roles, membership through functions, Spaces, discussions (migration 61)',
    need: ["to_regclass('public.experiences') is not null", 'apply update 63 (supabase/manual/update-63) first. Deploy the app first: it switches membership to the new functions.'],
    checks: [
      ['members can only change membership through the functions', "not has_table_privilege('authenticated', 'public.community_members', 'insert') and not has_table_privilege('authenticated', 'public.community_members', 'update') and not has_table_privilege('authenticated', 'public.community_members', 'delete')"],
      ['eight roles and bans', "pg_get_constraintdef((select oid from pg_constraint where conname = 'community_members_role_check')) like '%guest%' and pg_get_constraintdef((select oid from pg_constraint where conname = 'community_members_status_check')) like '%banned%'"],
      ['Spaces exist with row security on', "(select bool_and(relrowsecurity) from pg_class where oid in ('public.community_spaces'::regclass, 'public.space_members'::regclass, 'public.space_reads'::regclass))"],
      ['posts in a Space are visible only inside it', "pg_get_functiondef('public.can_view_post(public.posts)'::regprocedure) like '%space_role%'"],
      ['the community functions exist', "to_regprocedure('public.community_join(uuid)') is not null and to_regprocedure('public.community_transfer(uuid,uuid)') is not null and to_regprocedure('public.space_create(uuid,text,text,text,text,text,integer)') is not null"],
    ] },
  { n: 66, file: '20261220000062_friends.sql', title: 'VYBE Friends: request limits, quiet decline cooldown, Circle / Connections / Discover lists (migration 62)',
    need: ["to_regclass('public.community_spaces') is not null", 'apply update 65 (supabase/manual/update-65) first.'],
    checks: [
      ['friendships record when they started', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'friendships' and column_name = 'accepted_at')"],
      ['requests are limited and declines remembered (trigger)', "exists (select 1 from pg_trigger where tgname = 'friendship_request_guard') and exists (select 1 from pg_trigger where tgname = 'friendship_decline_log')"],
      ['nobody can read the decline and request logs directly', "not has_table_privilege('authenticated', 'public.friend_declines', 'select') and not has_table_privilege('authenticated', 'public.friend_request_log', 'select')"],
      ['the Friends functions exist', "to_regprocedure('public.friends_overview()') is not null and to_regprocedure('public.friend_requests(text,timestamp with time zone,integer)') is not null and to_regprocedure('public.friend_suggestions(integer)') is not null and to_regprocedure('public.friends_list(text,text,uuid,integer)') is not null"],
    ] },
  { n: 67, file: '20261221000063_push.sql', title: 'Android push notifications: devices, outbox and the push-send worker (migration 63)',
    need: ["to_regprocedure('public.friends_overview()') is not null", 'apply update 66 (supabase/manual/update-66) first.'],
    checks: [
      ['device tokens: owner-only reads, no direct writes', "to_regclass('public.push_devices') is not null and (select relrowsecurity from pg_class where oid = 'public.push_devices'::regclass) and not has_table_privilege('authenticated', 'public.push_devices', 'insert') and not has_column_privilege('authenticated', 'public.push_devices', 'token', 'select')", "''"],
      ['push outbox filled by a trigger, invisible to members', "exists (select 1 from pg_trigger where tgname = 'push_outbox') and not has_table_privilege('anon', 'public.push_outbox', 'select')", "''"],
      ['register / unregister for members; worker functions for the server only', "has_function_privilege('authenticated', 'public.push_register(text,text,text)', 'execute') and not has_function_privilege('authenticated', 'public.push_worker_claim(text,integer)', 'execute') and not has_function_privilege('anon', 'public.push_register(text,text,text)', 'execute')", "''"],
      ['push worker key exists', "exists (select 1 from vybe_private.workers where name = 'push')", "case when exists (select 1 from vybe_private.workers where name = 'push' and url is not null) then 'worker URL set' else 'worker URL not set yet (email worker has none)' end"],
      ['scheduler (informational)', 'true', "case when not exists (select 1 from pg_extension where extname = 'pg_cron') then 'pg_cron not installed' when not exists (select 1 from pg_extension where extname = 'pg_net') then 'pg_net not installed' else 'pg_cron + pg_net on' end"],
    ] },
  { n: 68, file: '20261222000064_push_realtime.sql', title: 'Push notifications sent instantly (migration 64)',
    need: ["to_regclass('public.push_outbox') is not null", 'apply update 67 (supabase/manual/update-67) first.'],
    checks: [
      ['a new push row calls push-send straight away', "exists (select 1 from pg_trigger where tgname = 'push_kick')", "case when exists (select 1 from pg_extension where extname = 'pg_net') then 'pg_net on' else 'pg_net missing: pushes wait for the cron job' end"],
      ['the trigger function is not callable over the API', "not has_function_privilege('authenticated', 'public.trg_push_kick()', 'execute')", "''"],
    ] },
  { n: 69, file: '20261223000065_space_live_rooms.sql', title: 'Live rooms inside community Spaces (migration 65)',
    need: ["to_regclass('public.community_spaces') is not null and to_regprocedure('public.live_token_gate(uuid,boolean)') is not null", 'apply update 65 (supabase/manual/update-65) first.'],
    checks: [
      ['streams can belong to a Space', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'live_streams' and column_name = 'space_id')"],
      ['Space rooms are made only through the function and never recorded', "exists (select 1 from pg_trigger where tgname = 'space_live_guard') and has_function_privilege('authenticated', 'public.space_live_start(uuid,text)', 'execute')"],
      ['only people in the Space can see or join its room', "(select pg_get_expr(polqual, polrelid) from pg_policy where polname = 'live_select') like '%space_role%' and (select prosrc from pg_proc where proname = 'can_watch_stream') like '%space_id%'"],
      ['the token gate passes the Space limit', "(select prosrc from pg_proc where proname = 'live_token_gate') like '%participant_limit%'"],
      ['Space members are told when a room starts', "(select prosrc from pg_proc where proname = 'notify_live_started') like '%community_members%'"],
    ] },
  { n: 70, file: '20261224000066_intelligence.sql', title: 'VYBE Intelligence: Neuron budget, allowance with rollover, usage ledger, switches (migration 66)',
    need: ["to_regclass('vybe_private.workers') is not null and to_regprocedure('public.is_admin()') is not null", 'apply update 67 (supabase/manual/update-67) first.'],
    checks: [
      ['the platform budget stays inside the free 10,000 Neurons', "(select daily_cap + reserve <= 10000 from public.ai_settings)"],
      ['the usage ledger is append-only', "exists (select 1 from pg_trigger where tgname = 'ai_ledger_append_only')"],
      ['members cannot write AI tables directly', "not has_table_privilege('authenticated', 'public.ai_ledger', 'insert') and not has_table_privilege('authenticated', 'public.ai_wallets', 'update') and not has_table_privilege('authenticated', 'public.ai_settings', 'update')"],
      ['the Worker has its key', "exists (select 1 from vybe_private.workers where name = 'ai' and char_length(key) >= 32)"],
      ['reserve and settle need the Worker key', "(select prosrc from pg_proc where proname = 'ai_reserve') like '%ai_worker_ok%' and (select prosrc from pg_proc where proname = 'ai_settle') like '%ai_worker_ok%'"],
      ['only free-plan models are enabled', "not exists (select 1 from public.ai_models where enabled and id in ('kimi-k2.6', 'kimi-k2.7-code', 'glm-5.2', 'glm-5.3'))"],
    ] },
  { n: 71, file: '20261225000067_push_signed_out_messages.sql', title: 'Pushes to signed-out phones, and new-message pushes (migration 67)',
    need: ["to_regclass('public.push_devices') is not null and to_regclass('public.push_outbox') is not null", 'apply update 67 (supabase/manual/update-67) first.'],
    checks: [
      ['signing out keeps private pushes', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'push_devices' and column_name = 'signed_out_at') and has_function_privilege('authenticated', 'public.push_sign_out(text)', 'execute')"],
      ['signed-out phones get a separate token list', "(select prosrc from pg_proc where proname = 'push_worker_claim') like '%private_tokens%'"],
      ['new messages notify the conversation', "exists (select 1 from pg_trigger where tgname = 'message_notify')"],
      ['message notifications never read chat text', "(select prosrc from pg_proc where proname = 'trg_message_notify') not like '%body%'"],
    ] },
  { n: 72, file: '20261226000068_ai_bank.sql', title: 'VYBE credit bank: unused Neurons banked for VYBE features and Studio plan credits (migration 68)',
    need: ["to_regclass('public.ai_settings') is not null and to_regprocedure('public.studio_limit(uuid,text)') is not null", 'apply update 70 (supabase/manual/update-70) first.'],
    checks: [
      ['the bank ledger is append-only', "exists (select 1 from pg_trigger where tgname = 'ai_bank_append_only')"],
      ['members cannot write the bank', "not has_table_privilege('authenticated', 'public.ai_bank_ledger', 'insert')"],
      ['bank-funded work stays inside the free 10,000', "(select prosrc from pg_proc where proname = 'ai_reserve') like '%s.daily_cap + case when v_funded%' and (select daily_cap + reserve <= 10000 from public.ai_settings)"],
      ['plan credits come from Studio plans', "(select prosrc from pg_proc where proname = 'ai_plan_left') like '%ai_credits%'"],
      ['nothing is banked for days before the bank', "(select closed_through >= (now() at time zone 'utc')::date - 1 from public.ai_bank_state)"],
    ] },
  { n: 73, file: '20261227000069_community_phase4.sql', title: 'Communities Phase 4: polls, challenges, projects, resources, showcase, calendar (migration 69)',
    need: ["to_regprocedure('public.community_perms(uuid)') is not null and to_regprocedure('public.community_log(uuid,text,jsonb)') is not null", 'apply update 65 (supabase/manual/update-65) first.'],
    checks: [
      ['members cannot write the new tables directly', "not has_table_privilege('authenticated', 'public.community_polls', 'insert') and not has_table_privilege('authenticated', 'public.community_resources', 'insert')"],
      ['poll votes are not readable directly', "not has_table_privilege('authenticated', 'public.community_poll_votes', 'select')"],
      ['row level security is on', "(select bool_and(relrowsecurity) from pg_class where oid in ('public.community_polls'::regclass, 'public.community_challenges'::regclass, 'public.community_projects'::regclass, 'public.community_resources'::regclass, 'public.community_showcase'::regclass))"],
      ['visitors cannot call the functions', "not has_function_privilege('anon', 'public.community_calendar(uuid,timestamptz,timestamptz)', 'execute')"],
      ['only members create things', "(select prosrc from pg_proc where proname = 'cx_can') like '%cx_member%'"],
    ] },
  { n: 74, file: '20261228000070_ai_bank_billion.sql', title: 'VYBE credit bank holds up to one billion credits (migration 70)',
    need: ["to_regclass('public.ai_bank_ledger') is not null", 'apply update 72 (supabase/manual/update-72) first.'],
    checks: [
      ['the bank amounts are 64-bit', "(select data_type from information_schema.columns where table_schema = 'public' and table_name = 'ai_bank_ledger' and column_name = 'neurons') = 'bigint' and pg_get_function_result('public.ai_bank_balance()'::regprocedure) = 'bigint'"],
      ['the bank is capped at one billion credits, not unlimited', "exists (select 1 from pg_constraint where conname = 'ai_settings_bank_max_billion')"],
      ['the cap is a billion credits now', "(select bank_max >= 1000000000::bigint * neurons_per_credit or bank_max <> 100000 from public.ai_settings)"],
      ['bank-funded work still stays inside the free 10,000', "(select prosrc from pg_proc where proname = 'ai_reserve') like '%s.daily_cap + case when v_funded%'"],
    ] },
  { n: 75, file: '20261229000071_community_missions_insights_plans.sql', title: 'Communities Phases 5, 6 and 8: missions, insights, membership plans not on sale (migration 71)',
    need: ["to_regprocedure('public.cx_can(uuid,text)') is not null", 'apply update 73 (supabase/manual/update-73) first.'],
    checks: [
      ['members cannot write missions or plans directly', "not has_table_privilege('authenticated', 'public.community_missions', 'insert') and not has_table_privilege('authenticated', 'public.community_plans', 'update')"],
      ['nobody can give themselves a plan', "not has_table_privilege('authenticated', 'public.community_plan_members', 'insert')"],
      ['no plan is on sale', "not exists (select 1 from public.community_plans where on_sale)"],
      ['insights are for staff of the community', "(select prosrc from pg_proc where proname = 'community_insights') like '%cx_can(p_community, ''manage'')%'"],
      ['visitors cannot call the functions', "not has_function_privilege('anon', 'public.community_insights(uuid,integer)', 'execute')"],
    ] },
  { n: 76, file: '20261230000072_intelligence_phases.sql', title: 'VYBE Intelligence Phases 3–7: drafting helpers, report labels, Discover matching (migration 72)',
    need: ["to_regprocedure('public.ai_worker_ok(text)') is not null and to_regprocedure('public.cx_can(uuid,text)') is not null", 'apply updates 70 and 73 (supabase/manual/update-70, update-73) first.'],
    checks: [
      ['new features are listed', "(select count(*) from public.ai_features where key in ('recap_director','community_assist','opportunity_assist','artist_assist','report_triage','discover_embed')) = 6"],
      ['context needs the Worker key', "(select prosrc from pg_proc where proname = 'ai_ctx') like '%ai_worker_ok(p_key)%'"],
      ['members cannot read embeddings', "not has_table_privilege('authenticated', 'public.ai_embeddings', 'select')"],
      ['report labels are read-only to staff', "not has_table_privilege('authenticated', 'public.report_triage', 'insert') and exists (select 1 from pg_policies where tablename = 'report_triage' and policyname = 'report_triage_staff')"],
      ['visitors cannot call the functions', "not has_function_privilege('anon', 'public.discover_matches(text,integer)', 'execute')"],
    ] },
  { n: 77, file: '20261231000073_feed_prefs.sql', title: 'Reels and Home: Not interested, Hide and Mute, private to each member (migration 73)',
    need: ["to_regclass('public.posts') is not null", 'apply the earlier updates first.'],
    checks: [
      ['row level security is on', "(select relrowsecurity from pg_class where oid = 'public.feed_prefs'::regclass)"],
      ['members only see their own', "exists (select 1 from pg_policies where tablename = 'feed_prefs' and policyname = 'feed_prefs_own_select' and qual like '%auth.uid()%')"],
      ['nobody can change someone else’s', "not has_table_privilege('authenticated', 'public.feed_prefs', 'update')"],
      ['visitors have no access', "not has_table_privilege('anon', 'public.feed_prefs', 'select')"],
    ] },
  { n: 78, file: '20261231000074_event_ranking.sql', title: 'One explainable event ranking: popular, trending, momentum, friends, recommended (migration 74)',
    need: ["to_regclass('public.feed_prefs') is not null", 'apply update 77 first.'],
    checks: [
      ['ranking weights can be stored', "pg_get_constraintdef((select oid from pg_constraint where conname = 'site_settings_key_check')) like '%event_ranking%'"],
      ['members can read the event rails', "has_function_privilege('authenticated', 'public.event_rails(double precision, double precision, double precision, integer)', 'execute')"],
      ['visitors cannot', "not has_function_privilege('anon', 'public.event_rails(double precision, double precision, double precision, integer)', 'execute')"],
      ['the scoring helper stays internal', "not has_function_privilege('authenticated', 'public.event_scores(double precision, double precision, double precision)', 'execute')"],
      ['trending uses the new ranking', "pg_get_functiondef('public.trending_events(double precision, double precision, double precision, integer)'::regprocedure) like '%event_scores%'"],
    ] },
  { n: 79, file: '20270101000075_engagement.sql', title: 'Views, learning from taps, and anonymous screen analytics (migration 75)',
    need: ["to_regclass('public.client_metric_quota') is not null", 'apply the earlier updates first.'],
    checks: [
      ['views are private to the server', "not has_table_privilege('authenticated', 'public.post_views', 'select') and not has_table_privilege('anon', 'public.post_views', 'select')"],
      ['view totals are private to the server', "not has_table_privilege('authenticated', 'public.post_view_totals', 'select')"],
      ['what VYBE learned is visible only to its owner', "(select relrowsecurity from pg_class where oid = 'public.feed_affinity'::regclass) and exists (select 1 from pg_policies where tablename = 'feed_affinity' and policyname = 'feed_affinity_own_select')"],
      ['nobody writes learning directly', "not has_table_privilege('authenticated', 'public.feed_affinity', 'insert') and not has_table_privilege('authenticated', 'public.feed_affinity', 'update')"],
      ['screen counts hold no user', "not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ui_counts' and column_name not in ('day', 'screen', 'action', 'n'))"],
      ['visitors cannot record', "not has_function_privilege('anon', 'public.record_engagement(jsonb)', 'execute')"],
    ] },
  { n: 80, file: '20270102000076_safety.sql', title: 'Trust & Safety foundation: moderation state, cases, decisions, restrictions, appeals (migration 76)',
    need: ["to_regclass('public.post_views') is not null and to_regclass('vybe_private.workers') is not null", 'apply the earlier updates first.'],
    checks: [
      ['every existing post and comment is still published', "not exists (select 1 from public.posts where moderation_state <> 'published' and moderated_at is null and created_at < now() - interval '5 minutes') and not exists (select 1 from public.comments where moderation_state <> 'published' and moderated_at is null and created_at < now() - interval '5 minutes')"],
      ['screening of new posts starts switched off', "not (select screen_new from public.safety_settings)"],
      ['the legal contact is recorded', "(select legal_contact from public.safety_settings) <> ''"],
      ['members cannot change a moderation state', "not has_column_privilege('authenticated', 'public.posts', 'moderation_state', 'update') and not has_column_privilege('authenticated', 'public.comments', 'moderation_state', 'update')"],
      ['decisions are append-only', "exists (select 1 from pg_trigger where tgname = 'mod_decisions_append_only' and not tgisinternal)"],
      ['cases and signals are staff-only', "(select relrowsecurity from pg_class where oid = 'public.moderation_cases'::regclass) and (select relrowsecurity from pg_class where oid = 'public.moderation_signals'::regclass) and not has_table_privilege('authenticated', 'public.moderation_cases', 'insert')"],
      ['the scan queue is private', "not has_table_privilege('authenticated', 'public.moderation_queue', 'select') and not has_table_privilege('anon', 'public.moderation_queue', 'select')"],
      ['the scanner calls need the Worker key', "position('ai_worker_ok' in pg_get_functiondef('public.mod_claim(text, uuid, integer)'::regprocedure)) > 0 and position('ai_worker_ok' in pg_get_functiondef('public.mod_verdict(text, jsonb)'::regprocedure)) > 0"],
      ['removal from reports no longer deletes posts', "position('delete from public.posts' in pg_get_functiondef('public.staff_remove_content(uuid)'::regprocedure)) = 0"],
    ] },
  { n: 81, file: '20270103000077_safety_scan.sql', title: 'Trust & Safety scanner: every shown file is checked; the scanner reads only what it is checking (migration 77)',
    need: ["to_regclass('public.moderation_queue') is not null", 'apply update 80 first.'],
    checks: [
      ['screening is still switched off', "not (select screen_new from public.safety_settings)"],
      ['the scanner can only be released media through the service', "not has_function_privilege('anon', 'public.mod_scan_paths(text, text[])', 'execute') and not has_function_privilege('authenticated', 'public.mod_scan_paths(text, text[])', 'execute')"],
      ['media release needs the Worker key and a claimed item', "position('ai_worker_ok' in pg_get_functiondef('public.mod_scan_paths(text, text[])'::regprocedure)) > 0 and position('leased_until' in pg_get_functiondef('public.mod_scan_paths(text, text[])'::regprocedure)) > 0"],
      ['a file added to a published post sends it back to its check', "exists (select 1 from pg_trigger where tgname = 'mod_media' and tgrelid = 'public.post_media'::regclass and not tgisinternal)"],
      ['claim and verdict count every shown file', "position('mod_post_media' in pg_get_functiondef('public.mod_claim(text, uuid, integer)'::regprocedure)) > 0 and position('mod_post_media' in pg_get_functiondef('public.mod_verdict(text, jsonb)'::regprocedure)) > 0"],
    ] },
  { n: 82, file: '20270104000078_home_innovations.sql', title: 'Home: polls, ripples, updates, time capsules and more reactions, all inside the safety check (migration 78)',
    need: ["to_regprocedure('public.mod_scan_paths(text, text[])') is not null", 'apply update 81 first.'],
    checks: [
      ['the new reactions are allowed', "pg_get_constraintdef((select oid from pg_constraint where conname = 'reactions_kind_check')) like '%made_my_day%'"],
      ['votes and quiz answers are private', "not has_table_privilege('authenticated', 'public.post_poll_votes', 'select') and not has_table_privilege('authenticated', 'public.post_poll_answers', 'select') and not has_table_privilege('anon', 'public.post_poll_votes', 'select')"],
      ['polls, ripples and updates cannot be changed after posting', "exists (select 1 from pg_trigger where tgname = 'post_links' and tgrelid = 'public.posts'::regclass and not tgisinternal) and not has_column_privilege('authenticated', 'public.posts', 'poll', 'update')"],
      ['a time capsule stays hidden until it opens', "position('release_at' in pg_get_functiondef('public.can_view_post(public.posts)'::regprocedure)) > 0"],
      ['the scanner reads poll text too', "position('mod_post_text' in pg_get_functiondef('public.mod_claim(text, uuid, integer)'::regprocedure)) > 0 and position('mod_post_text' in pg_get_functiondef('public.mod_verdict(text, jsonb)'::regprocedure)) > 0"],
      ['the community digest reads only published posts', "position('moderation_state' in pg_get_functiondef('public.ai_ctx(text, text, uuid)'::regprocedure)) > 0"],
      ['ripple and update notices wait for publishing', "position('published' in pg_get_functiondef('public.trg_post_links_notify()'::regprocedure)) > 0"],
    ] },
  // The owner's instruction: every new post and comment, text-only ones from established accounts included, waits for its
  // check (fail closed). Switched on only after updates 80-81, the media-scan function and the Worker self-test were verified.
  { n: 83, sql: `do $$ begin
  if not coalesce((select enabled from public.ai_settings), false) then
    raise exception 'Stopped before changing anything: VYBE Intelligence is switched off, so nothing would ever be checked.';
  end if;
  if not exists (select 1 from vybe_private.workers where name = 'ai' and char_length(key) >= 32) then
    raise exception 'Stopped before changing anything: the Worker key is not set, so the scanner cannot claim anything.';
  end if;
end $$;
update public.safety_settings set screen_new = true;`,
    title: 'Switch screening on: every new post and comment waits for its check',
    need: ["to_regprocedure('public.mod_scan_paths(text, text[])') is not null", 'apply update 81 first.'],
    checks: [
      ['screening is on', "(select screen_new from public.safety_settings)"],
      ['VYBE Intelligence is on, with a daily budget', "coalesce((select enabled and daily_cap + reserve > 0 from public.ai_settings), false)",
        "(select 'cap ' || daily_cap || ' + reserve ' || reserve || ' neurons a day' from public.ai_settings)"],
      ['the Worker key is set', "exists (select 1 from vybe_private.workers where name = 'ai' and char_length(key) >= 32)"],
      ['the Worker can claim and report without a member session', "has_function_privilege('anon', 'public.mod_claim(text, uuid, integer)', 'execute') and has_function_privilege('anon', 'public.mod_verdict(text, jsonb)', 'execute')"],
      ['anything the check cannot clear goes to a person', "(select max_attempts from public.safety_settings) between 1 and 10"],
    ] },
  // Read-only: changes nothing. Run it any time to confirm the scanner is really picking up what waits.
  { n: 84, sql: `select 1;`,
    title: 'Check that screening is working (read-only)',
    need: ["to_regclass('public.moderation_queue') is not null", 'apply update 80 first.'],
    checks: [
      ['screening is on', "coalesce((select screen_new from public.safety_settings), false)"],
      ['nothing has waited 10 minutes without being looked at', "not exists (select 1 from public.moderation_queue where attempts = 0 and created_at < now() - interval '10 minutes')",
        "(select count(*) || ' waiting, ' || count(*) filter (where attempts = 0) || ' not yet looked at, ' || count(*) filter (where leased_until = 'infinity') || ' with a person' from public.moderation_queue)"],
      ['the scanner has reported in the last day (or nothing was posted)', "exists (select 1 from public.moderation_signals where created_at > now() - interval '1 day') or not exists (select 1 from public.moderation_queue)",
        "(select count(*) || ' signals in 24 h: ' || coalesce(string_agg(distinct verdict, ', '), 'none') from public.moderation_signals where created_at > now() - interval '1 day')"],
      ['the budget for today still has room', "coalesce((select b.used + b.held < s.daily_cap + s.reserve from public.ai_budget_days b, public.ai_settings s where b.day = (now() at time zone 'utc')::date), true)",
        "coalesce((select b.used || ' used + ' || b.held || ' held of ' || (s.daily_cap + s.reserve) || ', refused ' || b.refused from public.ai_budget_days b, public.ai_settings s where b.day = (now() at time zone 'utc')::date), 'nothing used today')"],
    ] },
  { n: 85, file: '20270105000079_safety_bank_songs_minors.sql', title: 'Banked credits for screening (off until an admin turns it on), songs checked, stricter defaults for members under 18 (migration 79)',
    need: ["to_regprocedure('public.post_extras(uuid[])') is not null", 'apply update 82 first.'],
    checks: [
      ['screening past the free Neurons starts off', "not (select bank_overflow from public.safety_settings)"],
      ['spending past the free Neurons is drawn from the bank', "position('ai_bank_ledger' in pg_get_functiondef('public.mod_verdict(text, jsonb)'::regprocedure)) > 0"],
      ['songs are checked', "position('music_path' in pg_get_functiondef('public.mod_post_media(uuid)'::regprocedure)) > 0"],
      ['members under 18 get friends-only messages and follows', "to_regprocedure('public.is_minor(uuid)') is not null and exists (select 1 from pg_trigger where tgname = 'minor_profile' and tgrelid = 'public.profiles'::regclass and not tgisinternal)"],
      ['limited posts are kept from members under 18', "position('is_minor' in pg_get_functiondef('public.can_view_post(public.posts)'::regprocedure)) > 0"],
      ['the bank report is for staff only', "not has_function_privilege('anon', 'public.safety_bank()', 'execute')"],
    ] },
  { n: 86, file: '20270106000080_home_together.sql', title: 'Home together: ask for ideas, goals, collaborators, friends activity and something different (migration 80)',
    need: ["to_regprocedure('public.is_minor(uuid)') is not null", 'apply update 85 first.'],
    checks: [
      ['ideas are comments that are checked like any comment', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name = 'is_idea') and exists (select 1 from pg_trigger where tgname = 'comment_idea' and not tgisinternal)"],
      ['only the author picks an idea, and it cannot be set by hand', "not has_column_privilege('authenticated', 'public.posts', 'chosen_idea', 'update') and to_regprocedure('public.post_choose_idea(uuid, uuid)') is not null"],
      ['goals are counted from published records and recorded once', "position('published' in pg_get_functiondef('public.post_goal_count(uuid)'::regprocedure)) > 0 and not has_table_privilege('authenticated', 'public.post_milestones', 'insert')"],
      ['collaborators add photos only once accepted', "position('accepted' in (select pg_get_expr(polwithcheck, polrelid) from pg_policy where polname = 'post_media_ins' and polrelid = 'public.post_media'::regclass)) > 0"],
      ['friends activity respects the setting and leaves out minors', "position('share_activity' in pg_get_functiondef('public.post_friend_activity(uuid)'::regprocedure)) > 0 and position('is_minor' in pg_get_functiondef('public.post_friend_activity(uuid)'::regprocedure)) > 0"],
      ['something different shows only published public posts', "position('published' in pg_get_functiondef('public.discovery_surprise(integer)'::regprocedure)) > 0 and not has_function_privilege('anon', 'public.discovery_surprise(integer)', 'execute')"],
      ['the new notices are allowed', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%collab_invite%'"],
    ] },
  // Read-only: why uploads fail. Reports the app's own upload telemetry (media_health) and what reached the database.
  { n: 87, sql: `select 1;`,
    title: 'Check uploads (read-only)',
    need: ["to_regclass('public.media_health') is not null", 'apply update 60 first.'],
    checks: [
      ['uploads in the last 3 days', "true",
        "(select coalesce(string_agg(event || ' ' || outcome || ' ' || reason || ' x' || total, '; ' order by event, outcome, reason), 'none') from (select event, outcome, reason, sum(n) total from public.media_health where day > current_date - 3 and event like 'upload%' group by 1, 2, 3) h)"],
      ['signing in the last 3 days', "true",
        "(select coalesce(string_agg(outcome || ' ' || reason || ' x' || total, '; '), 'none') from (select outcome, reason, sum(n) total from public.media_health where day > current_date - 3 and event in ('sign_media', 'play_video') group by 1, 2) h)"],
      ['files recorded in the last 3 days', "true",
        "(select count(*) || ' media_objects; newest ' || coalesce(max(created_at)::text, 'never') from public.media_objects where created_at > now() - interval '3 days')"],
      ['posts in the last 3 days', "true",
        "(select count(*) || ' posts (' || count(*) filter (where media_path is not null or exists (select 1 from public.post_media m where m.post_id = p.id)) || ' with media, ' || count(*) filter (where music_path is not null) || ' with a song); states: ' || coalesce((select string_agg(moderation_state || ' ' || c, ', ') from (select moderation_state, count(*) c from public.posts where created_at > now() - interval '3 days' group by 1) s), '-') from public.posts p where created_at > now() - interval '3 days')"],
      ['last post overall', "true", "(select coalesce(max(created_at)::text, 'never') from public.posts)"],
      ['moderation queue', "true", "(select count(*) || ' waiting; oldest ' || coalesce(min(created_at)::text, '-') || '; errors: ' || coalesce(string_agg(distinct left(last_error, 80), ' | '), 'none') from public.moderation_queue)"],
    ] },
  // Read-only in effect: as a real member, try each kind of post inside a block that is always rolled back, and report
  // the database's own error for any step that fails. Nothing is kept.
  { n: 88, sql: `create temp table if not exists vybe_smoke (step text primary key, ok boolean, detail text);
truncate vybe_smoke;
do $$
declare u uuid; pid uuid; step text; k text := 'smoke-' || md5(random()::text);
begin
  select p.id into u from public.profiles p join auth.users au on au.id = p.id
   where not public.is_minor(p.id) and public.restriction_now(p.id) is null order by au.last_sign_in_at desc nulls last limit 1;
  if u is null then insert into vybe_smoke values ('member', false, 'no member found'); return; end if;
  insert into vybe_smoke values ('member', true, 'tested as the most recently signed-in member');
  foreach step in array array['text post', 'photo post', 'song post', 'comment'] loop
    begin
      insert into public.media_objects (path, owner, bytes, content_type, source) values (u || '/' || k || '.jpg', u, 1000, 'image/jpeg', 'upload'), (u || '/' || k || '.mp3', u, 1000, 'audio/mpeg', 'upload') on conflict do nothing;
      perform set_config('request.jwt.claim.sub', u::text, true);
      perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
      perform set_config('role', 'authenticated', true);
      if step = 'text post' then
        insert into public.posts (author, body) values (u, 'Checking that posting works') returning id into pid;
      elsif step = 'photo post' then
        insert into public.posts (author, body, media_path, media_type) values (u, 'Photo check', u || '/' || k || '.jpg', 'image') returning id into pid;
        insert into public.post_media (post_id, sort, path, type) values (pid, 0, u || '/' || k || '.jpg', 'image');
      elsif step = 'song post' then
        insert into public.posts (author, body, music_path, music_title) values (u, 'Song check', u || '/' || k || '.mp3', 'Check') returning id into pid;
      elsif step = 'comment' then
        select id into pid from public.posts where moderation_state = 'published' and public.can_view_post(posts) limit 1;
        if pid is not null then insert into public.comments (post_id, author, body) values (pid, u, 'Checking comments'); end if;
      end if;
      raise exception 'vybe-smoke-ok';
    exception when others then
      insert into vybe_smoke values (step, sqlerrm = 'vybe-smoke-ok', case when sqlerrm = 'vybe-smoke-ok' then 'works (rolled back)' else sqlstate || ': ' || sqlerrm end);
    end;
  end loop;
end $$;`,
    title: 'Try posting as a member, then undo (read-only in effect)',
    need: ["to_regclass('public.media_objects') is not null", 'apply update 52 first.'],
    checks: [
      ['a member to test with', "coalesce((select ok from vybe_smoke where step = 'member'), false)", "coalesce((select detail from vybe_smoke where step = 'member'), '')"],
      ['text post', "coalesce((select ok from vybe_smoke where step = 'text post'), false)", "coalesce((select detail from vybe_smoke where step = 'text post'), 'not run')"],
      ['photo post', "coalesce((select ok from vybe_smoke where step = 'photo post'), false)", "coalesce((select detail from vybe_smoke where step = 'photo post'), 'not run')"],
      ['song post', "coalesce((select ok from vybe_smoke where step = 'song post'), false)", "coalesce((select detail from vybe_smoke where step = 'song post'), 'not run')"],
      ['comment', "coalesce((select ok from vybe_smoke where step = 'comment'), false)", "coalesce((select detail from vybe_smoke where step = 'comment'), 'not run')"],
      ['nothing was kept', "not exists (select 1 from public.posts where body in ('Checking that posting works', 'Photo check', 'Song check') and created_at > now() - interval '10 minutes')"],
    ] },
  { n: 89, file: '20270107000081_legal_consent.sql', title: 'Legal documents and consent records: Agree and continue for the terms, privacy policy and music (migration 81)',
    need: ["to_regclass('public.profile_private') is not null", 'the profile_private table is missing.'],
    checks: [
      ['the documents are published', "(select count(*) from public.legal_current) >= 8 and exists (select 1 from public.legal_current where doc = 'terms' and requires_consent)"],
      ['members cannot write consent records themselves', "not has_table_privilege('authenticated', 'public.user_consents', 'insert') and not has_table_privilege('authenticated', 'public.user_consents', 'update')"],
      ['members see only their own consent records', "(select relrowsecurity from pg_class where oid = 'public.user_consents'::regclass) and exists (select 1 from pg_policy where polname = 'user_consents_own')"],
      ['only the current version can be accepted', "position('has been updated' in pg_get_functiondef('public.accept_legal(text[], text[], text)'::regprocedure)) > 0 and not has_function_privilege('anon', 'public.accept_legal(text[], text[], text)', 'execute')"],
    ] },
  { n: 90, file: '20270108000082_home_actions.sql', title: 'Home: posts that link to an opportunity, challenge entries in the feed, and why am I seeing this (migration 82)',
    need: ["to_regprocedure('public.post_friend_activity(uuid)') is not null", 'apply update 86 first.'],
    checks: [
      ['a post links only to an open opportunity its author may share', "exists (select 1 from pg_trigger where tgname = 'post_opportunity' and not tgisinternal) and has_column_privilege('authenticated', 'public.posts', 'opportunity_id', 'insert') and not has_column_privilege('authenticated', 'public.posts', 'opportunity_id', 'update')"],
      ['cards show the opportunity and the challenge entry', "position('opportunity' in pg_get_functiondef('public.post_extras(uuid[])'::regprocedure)) > 0 and position('community_challenge_entries' in pg_get_functiondef('public.post_extras(uuid[])'::regprocedure)) > 0"],
      ['why am I seeing this is for signed-in readers who can see the post', "position('can_view_post' in pg_get_functiondef('public.post_why(uuid)'::regprocedure)) > 0 and not has_function_privilege('anon', 'public.post_why(uuid)', 'execute')"],
    ] },
  { n: 91, file: '20270109000083_reactions_in_context.sql', title: 'Reactions that fit each post: fire, congrats, beautiful, hugs, vibing and count me in (migration 83)',
    need: ["to_regprocedure('public.post_extras(uuid[])') is not null", 'apply update 82 first.'],
    checks: [
      ['the new reactions are allowed and the old ones still are', "pg_get_constraintdef((select oid from pg_constraint where conname = 'reactions_kind_check')) like '%count_me_in%' and pg_get_constraintdef((select oid from pg_constraint where conname = 'reactions_kind_check')) like '%made_my_day%'"],
    ] },
  { n: 92, file: '20270110000084_plans_pulse_next.sql', title: 'Plans as shared experiences: five kinds, lifecycle, Pulse (decisions, jobs, costs) and What is next (migration 84)',
    need: ["to_regclass('public.user_consents') is not null", 'apply update 89 first.'],
    checks: [
      ['plans have a kind and existing plans are experiences', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'events' and column_name = 'plan_kind') and not exists (select 1 from public.events where plan_kind is null)"],
      ['only people taking part can read the planning', "(select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('plan_decisions', 'plan_decision_options', 'plan_decision_votes', 'plan_tasks', 'plan_costs', 'next_dismissals') and c.relnamespace = 'public'::regnamespace) and (select count(*) from pg_class c where c.relname in ('plan_decisions', 'plan_decision_options', 'plan_decision_votes', 'plan_tasks', 'plan_costs', 'next_dismissals') and c.relnamespace = 'public'::regnamespace) = 6"],
      ['members cannot write planning rows directly', "not has_table_privilege('authenticated', 'public.plan_decision_votes', 'insert') and not has_table_privilege('authenticated', 'public.plan_costs', 'update') and not has_table_privilege('authenticated', 'public.plan_tasks', 'delete')"],
      ['the planning and next functions exist and are not open to visitors', "to_regprocedure('public.plan_pulse(uuid)') is not null and to_regprocedure('public.vybe_next(integer)') is not null and not has_function_privilege('anon', 'public.plan_vote(uuid,uuid)', 'execute')"],
      ['the switches are on', "(select count(*) from public.feature_switches where key in ('plans_pulse', 'vybe_next') and enabled) = 2"],
    ] },
  { n: 93, file: '20270111000085_identity_trust.sql', title: 'Identity and trust: Personal World with per-section audiences, scoped verification, Trust Passport, shared facts (migration 85)',
    need: ["to_regclass('public.feature_switches') is not null", 'apply update 92 first.'],
    checks: [
      ['verification tables are private and members cannot write them', "(select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('verification_requests', 'verification_evidence', 'verification_events', 'verification_credentials', 'trust_shares', 'profile_sections') and c.relnamespace = 'public'::regnamespace) and not has_table_privilege('authenticated', 'public.verification_credentials', 'insert') and not has_table_privilege('authenticated', 'public.verification_requests', 'update')"],
      ['ID document checks are refused until a provider is connected', "pg_get_functiondef('public.verification_request(text,text,jsonb,uuid)'::regprocedure) like '%identity provider%'"],
      ['evidence links must be https', "pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.verification_evidence'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%https%')) like '%https%'"],
      ['only staff can decide', "pg_get_functiondef('public.admin_verification_decide(uuid,text,text,text,integer)'::regprocedure) like '%is_admin()%' and not has_function_privilege('anon', 'public.profile_world(uuid)', 'execute')"],
      ['the switches are on', "(select count(*) from public.feature_switches where key in ('identity_world', 'verification_centre', 'trust_passport') and enabled) = 3"],
    ] },
  { n: 94, file: '20270112000086_evidence_files.sql', title: 'Verification evidence files, in the private bucket only, opened by the member and staff only (migration 86)',
    need: ["to_regclass('public.verification_evidence') is not null", 'apply update 93 first.'],
    checks: [
      ['evidence files are allowed and stored only under the private evidence bucket', "pg_get_constraintdef((select oid from pg_constraint where conname = 'media_objects_bucket_check')) like '%evidence%' and pg_get_constraintdef((select oid from pg_constraint where conname = 'verification_evidence_file_path')) like '%r2-%'"],
      ['only the member and staff can open them', "to_regprocedure('public.evidence_visible(text)') is not null and not has_function_privilege('anon', 'public.evidence_visible(text)', 'execute')"],
      ['a file is checked before it can be evidence', "exists (select 1 from pg_trigger where tgname = 'verification_evidence_guard' and not tgisinternal)"],
      ['purged evidence files are swept from storage', "pg_get_functiondef('public.media_in_use(text)'::regprocedure) like '%verification_evidence%'"],
    ] },
  { n: 95, file: '20270113000087_conversations.sql', title: 'Richer conversations: threads, highlighted and hidden comments, who can comment, discussion invitations (migration 87)',
    need: ["to_regclass('public.comments') is not null", 'apply update 94 first.'],
    checks: [
      ['comments can be highlighted or hidden, and posts say who can comment', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name = 'highlighted_at') and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'posts' and column_name = 'comment_audience') and not exists (select 1 from public.posts where comment_audience <> 'everyone')"],
      ['hidden comments are seen only by their writer, the post author and staff', "exists (select 1 from pg_policies where tablename = 'comments' and policyname = 'comments_not_hidden' and permissive = 'RESTRICTIVE')"],
      ['only the post author can highlight or hide', "pg_get_functiondef('public.comment_set_flag(uuid,text,boolean)'::regprocedure) like '%post''''s author%' and not has_function_privilege('anon', 'public.comment_set_flag(uuid,text,boolean)', 'execute')"],
      ['discussion invitations reach friends only', "pg_get_functiondef('public.discussion_invite(uuid,uuid[])'::regprocedure) like '%are_friends%'"],
    ] },
  { n: 96, file: '20270114000088_plan_checkout.sql', title: 'Checkout for plans: Studio, creator and community plans pay through the same payment path (migration 88)',
    need: ["to_regclass('public.community_plans') is not null and to_regclass('public.studio_entitlements') is not null", 'apply updates 72 (communities) and 63 (recaps) first.'],
    checks: [
      ['plan orders exist, and people cannot write them directly', "to_regclass('public.plan_orders') is not null and not has_table_privilege('authenticated', 'public.plan_orders', 'insert') and not has_table_privilege('anon', 'public.plan_orders', 'select')"],
      ['only the payment notifications can fulfil a plan order', "not has_function_privilege('authenticated', 'public.fulfill_plan_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('anon', 'public.fulfill_plan_order(uuid,text,text,bigint)', 'execute')"],
      ['nothing was put on sale by this update', "not exists (select 1 from public.community_plans where on_sale) and not exists (select 1 from public.commission_rates where product = 'community_plan')"],
      ['an edited community plan goes off sale', "exists (select 1 from pg_trigger where tgname = 'community_plan_off_sale' and not tgisinternal)"],
    ] },
  { n: 97, file: '20270115000089_public_discussions.sql', title: 'Discoverable public discussions: active conversations on public posts, listed on Discover (migration 89)',
    need: ["exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name = 'hidden_at') and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'posts' and column_name = 'moderation_state')", 'apply updates 95 (conversations) and 80 (safety) first.'],
    checks: [
      ['authors can keep a conversation off Discover', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'posts' and column_name = 'discussion_discoverable')"],
      ['signed-in people can list discussions, anonymous visitors cannot', "has_function_privilege('authenticated', 'public.public_discussions(integer,integer,text,integer)', 'execute') and not has_function_privilege('anon', 'public.public_discussions(integer,integer,text,integer)', 'execute')"],
      ['recent comments are indexed', "to_regclass('public.comments_recent_idx') is not null"],
    ] },
  { n: 98, file: '20270116000090_action_graph.sql', title: 'Connected foundation: action links, chat actions, one search and the event outbox (migration 90)',
    need: ["to_regclass('public.feature_switches') is not null and to_regclass('public.bookings') is not null and to_regclass('public.opportunities') is not null", 'apply updates 92 (plans and Pulse) and 49 (bookings) first.'],
    checks: [
      ['links exist and people cannot set who wrote one', "to_regclass('public.action_links') is not null and not has_column_privilege('authenticated', 'public.action_links', 'created_by', 'insert')"],
      ['the event outbox exists and only the server reads it', "to_regclass('public.domain_events') is not null and not has_table_privilege('authenticated', 'public.domain_events', 'select')"],
      ['only the server runs the outbox consumer', "not has_function_privilege('authenticated', 'public.domain_events_process(integer)', 'execute')"],
      ['visibility checks run as the reader', "not (select prosecdef from pg_proc where oid = 'public.entity_visible(text,uuid)'::regprocedure) and not (select prosecdef from pg_proc where oid = 'public.search_all(text,integer)'::regprocedure)"],
      ['every new area has an off switch', "(select count(*) from public.feature_switches where key in ('action_graph', 'chat_actions', 'unified_search')) = 3"],
    ] },
  { n: 99, file: '20270117000091_network_phases.sql', title: 'Network: book from opportunities, booking hours, looking-for alerts, my Pulse, participation (migration 91)',
    need: ["to_regclass('public.action_links') is not null and to_regclass('public.domain_events') is not null and to_regclass('public.profile_sections') is not null", 'apply update 98 (connected foundation) and 93 (identity and trust) first.'],
    checks: [
      ['booking hours exist and only their owner reads them', "to_regclass('public.booking_availability') is not null and not has_column_privilege('authenticated', 'public.booking_availability', 'creator', 'insert')"],
      ['looking-for alerts are private and written only through intent_save', "to_regclass('public.intents') is not null and not has_table_privilege('authenticated', 'public.intents', 'insert')"],
      ['requests are checked against hours and accepted bookings', "exists (select 1 from pg_trigger where tgname = 'booking_time' and tgrelid = 'public.bookings'::regclass)"],
      ['alerts can be sent', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%intent_match%'"],
      ['participation is a Passport section, friends by default', "public.section_audience(gen_random_uuid(), 'participation') = 'friends'"],
      ['every new area has an off switch', "(select count(*) from public.feature_switches where key in ('opportunity_booking', 'availability', 'intents', 'my_pulse', 'participation')) = 5"],
    ] },
  { n: 100, file: '20270118000092_r2_display_copies.sql', title: 'Photo posts with R2 display copies (migration 92)',
    need: ["to_regclass('public.media_objects') is not null and exists (select 1 from pg_trigger where tgname = 'post_media_display_ok')", 'apply the R2 media updates (migrations 51–52) first.'],
    checks: [
      ['photo display copies in R2 are accepted', "(select prosrc from pg_proc where proname = 'trg_post_media_display_ok') like '%media_objects%'"],
      ['profile clips in R2 are accepted', "(select prosrc from pg_proc where proname = 'trg_profiles_motion_ok') like '%media_objects%'"],
      ['both checks still run as triggers', "exists (select 1 from pg_trigger where tgname = 'post_media_display_ok') and exists (select 1 from pg_trigger where tgname = 'profiles_motion_ok')"],
      ['not callable over the API', "not has_function_privilege('authenticated', 'public.trg_post_media_display_ok()', 'execute')"],
    ] },
  { n: 101, file: '20270119000093_group_bookings.sql', title: 'Group bookings where each person pays their own share, outbox for ticket orders, looking-for by meaning (migration 93)',
    need: ["to_regclass('public.intents') is not null and to_regclass('public.booking_orders') is not null and to_regclass('public.ai_embeddings') is not null", 'apply update 99 (network phases) and the intelligence update (embeddings) first.'],
    checks: [
      ['shares exist and only the server writes them', "to_regclass('public.booking_shares') is not null and not has_table_privilege('authenticated', 'public.booking_shares', 'insert')"],
      ['payments only through the checked functions', "not has_function_privilege('authenticated', 'public.fulfill_booking_order(uuid,text,text,bigint)', 'execute') and has_column_privilege('authenticated', 'public.booking_orders', 'share_id', 'select')"],
      ['unpaid splits are released as refunds', "exists (select 1 from pg_trigger where tgname = 'booking_release_held' and tgrelid = 'public.bookings'::regclass)"],
      ['ticket orders and tickets write outbox events', "(select count(*) from pg_trigger where tgname = 'domain_event' and tgrelid in ('public.orders'::regclass, 'public.tickets'::regclass)) = 2"],
      ['share invitations can be sent', "pg_get_constraintdef((select oid from pg_constraint where conname = 'notifications_type_check')) like '%booking_share%'"],
      ['group bookings have an off switch', "exists (select 1 from public.feature_switches where key = 'group_bookings')"],
    ] },
  { n: 102, file: '20270120000094_r2_video_objects.sql', title: 'Videos stored in R2 (migration 94)',
    need: ["(select prosrc from pg_proc where proname = 'trg_post_media_display_ok') like '%media_objects%'", 'apply update 100 first.'],
    checks: [
      ['R2 videos can be recorded', "pg_get_constraintdef((select oid from pg_constraint where conname = 'media_objects_content_type_check')) like '%video/(mp4|quicktime|webm)%'"],
      ['pictures and sounds still allowed', "pg_get_constraintdef((select oid from pg_constraint where conname = 'media_objects_content_type_check')) like '%image/(jpeg|png|webp|gif)%'"],
    ] },  { n: 103, file: '20270121000095_group_calls.sql', title: 'Voice and video calls in group chats (migration 95)',
    need: ["to_regclass('public.calls') is not null and to_regclass('public.feature_switches') is not null", 'apply the calls update (migration 12) and update 92 (feature switches) first.'],
    checks: [
      ['group calls are recorded with their people', "to_regclass('public.call_participants') is not null and not has_table_privilege('authenticated', 'public.call_participants', 'insert')"],
      ['joining and leaving only through the checked functions', "has_function_privilege('authenticated', 'public.call_join(uuid)', 'execute') and has_function_privilege('authenticated', 'public.start_group_call(uuid,text)', 'execute')"],
      ['only the LiveKit webhook closes rooms', "not has_function_privilege('authenticated', 'public.call_room_finished(text)', 'execute')"],
      ['the token gate knows group calls', "(select prosrc from pg_proc where proname = 'call_token_gate') like '%call_participants%'"],
      ['one-to-one calls still need a callee', "exists (select 1 from pg_constraint where conname = 'calls_callee_shape')"],
      ['group calls have an off switch', "exists (select 1 from public.feature_switches where key = 'group_calls')"],
    ] },
  { n: 104, file: '20270122000096_rec_exposures.sql', title: 'Record which recommendations were shown, and the version of the rules behind them (migration 96)',
    need: ["to_regprocedure('public.event_ranking_settings()') is not null and to_regclass('public.feed_affinity') is not null", 'apply the event ranking update (migration 74) and the engagement update (migration 75) first.'],
    checks: [
      ['ranking rules are versioned', "(select count(*) from public.ranker_versions where version = 1) >= 7"],
      ['exposures are written only through the checked function', "to_regclass('public.rec_exposures') is not null and not has_table_privilege('authenticated', 'public.rec_exposures', 'insert') and has_function_privilege('authenticated', 'public.record_exposures(jsonb)', 'execute')"],
      ['signed-out visitors cannot record anything', "not has_function_privilege('anon', 'public.record_exposures(jsonb)', 'execute')"],
      ['each person sees only their own rows', "exists (select 1 from pg_policies where tablename = 'rec_exposures' and policyname = 'rec_exposures_own')"],
      ['saving event weights makes a new version', "exists (select 1 from pg_trigger where tgname = 'event_ranking_version')"],
      ['the purge is not callable by people', "not has_function_privilege('authenticated', 'public.rec_exposures_purge()', 'execute')"],
    ] },
  { n: 105, file: '20270123000097_rum_tiers.sql', title: 'Field performance by network tier (migration 97)',
    need: ["to_regclass('public.client_metrics') is not null and to_regprocedure('public.record_client_metrics(jsonb)') is not null", 'apply the field metrics update (migration 25) first.'],
    checks: [
      ['samples can carry a network tier', "exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'client_metrics' and column_name = 'tier')"],
      ['feed timings are accepted', "pg_get_constraintdef((select oid from pg_constraint where conname = 'client_metrics_name_check')) like '%feed_next_page%'"],
      ['only signed-in members can send samples', "has_function_privilege('authenticated', 'public.record_client_metrics(jsonb)', 'execute') and not has_function_privilege('anon', 'public.record_client_metrics(jsonb)', 'execute')"],
      ['tier summary is for admins only', "not has_function_privilege('anon', 'public.client_metrics_by_tier(integer)', 'execute')"],
    ] },
  { n: 106, file: '20270124000098_discovery_phases.sql', title: 'Recommendations: what people did next, re-rank, personalisation switches, still thinking about it, Home rail experiment (migration 98)',
    need: ["to_regclass('public.rec_exposures') is not null and to_regprocedure('public.vybe_next(integer)') is not null", 'apply update 104 (recommendations shown) and update 92 (VYBE NEXT) first.'],
    checks: [
      ['opens and outcomes are recorded', "exists (select 1 from information_schema.columns where table_name = 'rec_exposures' and column_name = 'opened_at') and to_regclass('public.rec_outcomes') is not null"],
      ['outcomes are worked out by the server only', "not has_function_privilege('authenticated', 'public.rec_outcomes_refresh(integer)', 'execute') and has_function_privilege('authenticated', 'public.admin_rec_outcomes_refresh()', 'execute')"],
      ['re-rank starts with staff only and the experiment starts at 0', "exists (select 1 from public.rec_config where rerank = 'staff' and bandit_share = 0) or exists (select 1 from public.rec_config where updated_by is not null)"],
      ['each person can switch personalisation and reset', "has_function_privilege('authenticated', 'public.set_rec_personal(text,boolean)', 'execute') and has_function_privilege('authenticated', 'public.reset_my_recommendations()', 'execute')"],
      ['global rail counts are not readable directly', "not has_function_privilege('authenticated', 'public.rec_rail_stats(integer)', 'execute')"],
      ['VYBE NEXT knows still thinking about it', "(select prosrc from pg_proc where proname = 'vybe_next') like '%continue:%'"],
      ['re-rank and rail version 2 are recorded', "exists (select 1 from public.ranker_versions where ranker = 'rerank' and version = 1) and exists (select 1 from public.ranker_versions where ranker = 'home_rails' and version = 2)"],
    ] },
  { n: 107, file: '20270125000099_booking_identity_eligibility.sql', title: 'Protected Booking 1: identity and eligibility',
    need: ["to_regclass('public.organizations') is not null and to_regclass('public.notifications') is not null and to_regclass('public.risk_rules') is not null", 'apply the earlier updates first (up to supabase/manual/update-106).'],
    checks: [
      ['identity, claims, representatives, booking profiles and eligibility history exist', "to_regclass('public.protected_identities') is not null and to_regclass('public.identity_claims') is not null and to_regclass('public.artist_representatives') is not null and to_regclass('public.artist_booking_profiles') is not null and to_regclass('public.booking_eligibility') is not null"],
      ['booking is switched off until you turn it on, with a 10 % buyer fee', "exists (select 1 from public.platform_config where id and protected_booking_enabled = false and booking_buyer_fee_bps = 1000)"],
      ['eligibility cannot be called directly by members (only through booking functions)', "not has_function_privilege('authenticated', 'public.booking_eligibility_for(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.assert_booking_allowed(uuid)', 'execute')"],
      ['members cannot write identity tables directly', "not has_table_privilege('authenticated', 'public.protected_identities', 'insert') and not has_table_privilege('authenticated', 'public.identity_claims', 'insert') and not has_table_privilege('authenticated', 'public.artist_booking_profiles', 'insert')"],
      ['new organisation names are checked against protected names', "exists (select 1 from pg_trigger where tgname = 'organizations_identity_review')"],
    ] },
  { n: 108, file: '20270126000100_protected_booking_core.sql', title: 'Protected Booking 2-3: bookings, signed terms and PayFast payments (10 % buyer fee)',
    need: ["to_regclass('public.booking_eligibility') is not null", 'apply migration 107 (supabase/manual/update-107) first.'],
    checks: [
      ['bookings, terms, signatures, audit, allocations, orders and settlements exist', "to_regclass('public.artist_bookings') is not null and to_regclass('public.booking_terms') is not null and to_regclass('public.booking_signatures') is not null and to_regclass('public.booking_audit_events') is not null and to_regclass('public.booking_payment_allocations') is not null and to_regclass('public.artist_booking_orders') is not null and to_regclass('public.booking_settlements') is not null"],
      ['contract versions, signatures, audit events and settlements are append-only', "(select count(*) from pg_trigger where tgname in ('booking_terms_immutable', 'booking_signatures_immutable', 'booking_audit_immutable', 'booking_settlements_immutable')) = 4"],
      ['members cannot write booking tables directly', "not has_table_privilege('authenticated', 'public.artist_bookings', 'insert') and not has_table_privilege('authenticated', 'public.artist_bookings', 'update') and not has_table_privilege('authenticated', 'public.artist_booking_orders', 'insert') and not has_table_privilege('authenticated', 'public.booking_payment_allocations', 'update')"],
      ['only the payment webhook (service role) can confirm a booking payment or settle money', "not has_function_privilege('authenticated', 'public.fulfill_artist_booking_order(uuid,text,text,bigint)', 'execute') and not has_function_privilege('authenticated', 'public.settle_booking(uuid,bigint,bigint,bigint,text,text,uuid)', 'execute')"],
      ['the ledger knows the booking accounts', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'journal_lines_account_known') like '%booking_funds_held%' and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'journal_lines_account_known') like '%booking_fee_revenue%'"],
    ] },
  { n: 109, file: '20270127000101_protected_booking_service.sql', title: 'Protected Booking 4: service verification, evidence and dispute records',
    need: ["to_regclass('public.artist_bookings') is not null", 'apply migration 108 (supabase/manual/update-108) first.'],
    checks: [
      ['check-ins, milestones, evidence, declarations, disputes and statements exist', "to_regclass('public.booking_checkins') is not null and to_regclass('public.booking_milestones') is not null and to_regclass('public.booking_evidence') is not null and to_regclass('public.booking_verifications') is not null and to_regclass('public.booking_disputes') is not null and to_regclass('public.dispute_statements') is not null"],
      ['evidence, declarations, milestones, check-ins and statements are append-only', "(select count(*) from pg_trigger where tgname in ('booking_evidence_immutable', 'booking_verifications_immutable', 'dispute_statements_immutable', 'booking_milestones_immutable', 'booking_checkins_immutable')) = 5"],
      ['the evidence bucket is private', "exists (select 1 from storage.buckets where id = 'booking-evidence' and public = false)"],
      ['members cannot write these tables directly or sign check-in codes', "not has_table_privilege('authenticated', 'public.booking_evidence', 'insert') and not has_table_privilege('authenticated', 'public.booking_disputes', 'insert') and not has_function_privilege('authenticated', 'public.bk_sig(uuid,uuid,bigint)', 'execute')"],
      ['dispute reviewers can be added as staff', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'staff_role_check') like '%dispute_reviewer%'"],
    ] },
  { n: 110, file: '20270128000102_protected_booking_resolution.sql', title: 'Protected Booking 5-6: resolution centre, deadlines sweep and fraud rules',
    need: ["to_regclass('public.booking_disputes') is not null", 'apply migration 109 (supabase/manual/update-109) first.'],
    checks: [
      ['dispute reviews exist and are append-only', "to_regclass('public.dispute_reviews') is not null and exists (select 1 from pg_trigger where tgname = 'dispute_reviews_immutable')"],
      ['only reviewers and administrators can rule; the sweep is not public', "not has_function_privilege('anon', 'public.propose_ruling(uuid,bigint,bigint,bigint,text)', 'execute') and not has_function_privilege('authenticated', 'public.sweep_bookings()', 'execute') and not has_function_privilege('authenticated', 'public.touch_booking(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.execute_ruling_internal(uuid)', 'execute')"],
      ['booking fraud rules exist', "(select count(*) from public.risk_rules where key like 'booking\\_%') = 4"],
      ['bookings re-check risk when their status changes', "exists (select 1 from pg_trigger where tgname = 'bookings_risk')"],
    ] },
  { n: 111, file: '20270129000103_conversation_space.sql', title: 'Conversation Space: invitation lifecycle, people to bring in, reply notifications, conversation kind',
    need: ["to_regclass('public.dispute_reviews') is not null", 'apply migration 110 (supabase/manual/update-110) first.'],
    checks: [
      ['posts.conversation_kind with its allowed values', "exists (select 1 from pg_constraint where conname = 'posts_conversation_kind_check')"],
      ['invitations are readable only by the two people and written only by functions', "to_regclass('public.conversation_invites') is not null and (select relrowsecurity from pg_class where oid = 'public.conversation_invites'::regclass) and not has_table_privilege('authenticated', 'public.conversation_invites', 'insert') and not has_table_privilege('authenticated', 'public.conversation_invites', 'update') and not has_table_privilege('anon', 'public.conversation_invites', 'select')"],
      ['invite functions for signed-in people only', "has_function_privilege('authenticated', 'public.conversation_people(uuid,text,integer)', 'execute') and not has_function_privilege('anon', 'public.conversation_people(uuid,text,integer)', 'execute') and not has_function_privilege('anon', 'public.discussion_invite(uuid,uuid[])', 'execute') and has_function_privilege('authenticated', 'public.conversation_invite_respond(uuid,boolean)', 'execute') and has_function_privilege('authenticated', 'public.conversation_invite_cancel(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.conversation_can_see(uuid,uuid)', 'execute')"],
      ['replies notify the person replied to', "(select prosrc from pg_proc where proname = 'trg_comment_notify') like '%comment_reply%'"],
    ] },
  { n: 112, file: '20270130000104_conversation_highlights.sql', title: 'Conversation highlights (VYBE Intelligence); fixes: conversation kind can be saved, comment edits stamp edited_at',
    need: ["to_regclass('public.conversation_invites') is not null", 'apply migration 111 (supabase/manual/update-111) first.'],
    checks: [
      ['authors can save the conversation kind and the highlights switch', "has_column_privilege('authenticated', 'public.posts', 'conversation_kind', 'update') and has_column_privilege('authenticated', 'public.posts', 'ai_summary_off', 'update')"],
      ['comment edits are stamped by the server', "exists (select 1 from pg_trigger where tgname = 'comments_edited') and not has_column_privilege('authenticated', 'public.comments', 'edited_at', 'update')"],
      ['highlights feature on the Intelligence budget', "exists (select 1 from public.ai_features where key = 'conversation_highlights' and enabled and pool = 'member')"],
      ['the Worker can read a conversation only as the member', "(select prosrc from pg_proc where proname = 'ai_ctx') like '%can_view_post(pp)%'"],
    ] },
  { n: 113, file: '20270131000105_media_videos_to_r2.sql', title: 'Stored videos are copied to R2 too; Stream back-fill includes R2-only videos, fetched from R2',
    need: ["exists (select 1 from pg_trigger where tgname = 'comments_edited')", 'apply migration 112 (supabase/manual/update-112) first.'],
    checks: [
      ['the copy job includes stored videos', "(select prosrc from pg_proc where proname = 'r2_copy_pending') like '%video/webm%'"],
      ['the copy list is server-only', "not has_function_privilege('authenticated', 'public.r2_copy_pending()', 'execute') and not has_function_privilege('anon', 'public.r2_copy_pending()', 'execute')"],
      ['Stream back-fill includes videos only in R2', "(select prosrc from pg_proc where proname = 'stream_copy_pending') like '%public.media_objects%' and not has_function_privilege('authenticated', 'public.stream_copy_pending()', 'execute')"],
    ] },
  { n: 114, file: '20270201000106_comment_notify_types.sql', title: 'Fix: replies to a comment can be saved (reply and mention notifications are accepted types)',
    need: ["exists (select 1 from pg_trigger where tgname = 'comments_edited')", 'apply migration 112 (supabase/manual/update-112) first.'],
    checks: [
      ['reply and mention notifications are accepted', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check') like '%comment_reply%' and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check') like '%comment_mention%' and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check') like '%verification_update%'"],
    ] },
  { n: 115, file: '20270202000107_conversation_mentions_answers_pictures.sql', title: 'Conversations: @mentions, answers, pictures and GIFs in comments, live updates; fix: reply notifications with the safety check on',
    need: ["(select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check') like '%comment_mention%'", 'apply migration 114 (supabase/manual/update-114) first.'],
    checks: [
      ['comments have a picture and an answer mark that members cannot set themselves', "has_column_privilege('authenticated', 'public.comments', 'image_path', 'insert') and not has_column_privilege('authenticated', 'public.comments', 'answered_at', 'update') and (select prosrc from pg_proc where proname = 'trg_comments_allowed') like '%answered_at := null%' and (select prosrc from pg_proc where proname = 'trg_comments_keep_flags') like '%answered_at := old.answered_at%' and exists (select 1 from pg_constraint where conname = 'comments_image_valid')"],
      ['replies and mentions are told when the check publishes a comment', "(select prosrc from pg_proc where proname = 'mod_on_publish') like '%comment_notify_people%' and (select prosrc from pg_proc where proname = 'trg_comment_notify') like '%comment_notify_people%' and not has_function_privilege('authenticated', 'public.comment_notify_people(uuid)', 'execute')"],
      ['mentions reach only people who can see the post', "(select prosrc from pg_proc where proname = 'comment_notify_people') like '%conversation_can_see%'"],
      ['a comment picture is checked like a post photo and readable like a voice note', "(select prosrc from pg_proc where proname = 'mod_claim') like '%c.image_path%' and (select prosrc from pg_proc where proname = 'mod_verdict') like '%c.image_path%' and (select prosrc from pg_proc where proname = 'mod_scan_paths') like '%c.image_path%' and (select prosrc from pg_proc where proname = 'media_visible_many') like '%c.image_path%'"],
      ['authors can mark answers', "(select prosrc from pg_proc where proname = 'comment_set_flag') like '%answer%'"],
      ['comments are in realtime', "exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'comments')"],
    ] },
  { n: 116, file: '20270203000108_memory_video_replies.sql', title: 'Memories: video note replies; reply notes readable only by the sender and the memory owner',
    need: ["exists (select 1 from pg_constraint where conname = 'comments_image_valid')", 'apply migration 115 (supabase/manual/update-115) first.'],
    checks: [
      ['a memory reply can be a video note (own folder only)', "has_column_privilege('authenticated', 'public.memory_replies', 'video_path', 'insert') and exists (select 1 from pg_constraint where conname = 'memory_replies_video_valid') and exists (select 1 from pg_constraint where conname = 'memory_replies_has_content')"],
      ['reply notes are readable only by the memory owner (and the sender)', "(select prosrc from pg_proc where proname = 'media_visible_many') like '%r.video_path = x) and mm.author%' and (select prosrc from pg_proc where proname = 'media_in_use') like '%r.video_path = x%'"],
    ] },
  { n: 117, file: '20270204000109_app_problem_reports.sql', title: 'App Centre: Report a problem and Ask for help reach staff',
    need: ['true', ''],
    checks: [
      ['members send and read only their own reports; staff read all', "exists (select 1 from pg_policies where tablename = 'app_problem_reports' and policyname = 'app_problem_reports_read') and has_column_privilege('authenticated', 'public.app_problem_reports', 'body', 'insert') and not has_column_privilege('authenticated', 'public.app_problem_reports', 'author', 'insert')"],
      ['only short, listed app details can be attached', "public.app_diagnostics_ok('{\"app_version\": \"0.3.1\"}'::jsonb) and not public.app_diagnostics_ok('{\"token\": \"x\"}'::jsonb)"],
    ] },  { n: 118, file: '20270205000110_keepsakes_plans_live_momentum.sql', title: 'Fairer free Studio plan (existing recaps keep their room), ten-year time capsules with an opening reminder, live momentum',
    need: ["to_regclass('public.app_problem_reports') is not null", 'apply migration 117 (supabase/manual/update-117) first.'],
    checks: [
      ['free plan: 2 open recaps, 100 photos and videos, 25 people', "(select limits ->> 'assets_per_recap' from public.plans where id = 'studio_participant') = '100'"],
      ['recaps made before keep their room', "not exists (select 1 from public.experiences where created_at < now() - interval '1 minute' and limit_floor = '{}'::jsonb) and (select prosrc from pg_proc where proname = 'recap_add_asset') like '%experience_limit(x.id%'"],
      ['time capsules up to ten years, opening reminder', "(select prosrc from pg_proc where proname = 'trg_post_links') like '%10 years%' and has_function_privilege('authenticated', 'public.my_capsule_sweep()', 'execute') and not has_function_privilege('authenticated', 'public.capsule_sweep(uuid)', 'execute')"],
      ['live momentum is server-side only', "has_function_privilege('authenticated', 'public.live_hearts(uuid, integer)', 'execute') and not has_table_privilege('authenticated', 'public.live_watchers', 'insert') and not has_function_privilege('authenticated', 'public.live_momentum_check(uuid)', 'execute')"],
    ] },
  { n: 119, file: '20270206000111_drafts_typing_sounds_creator_trust.sql', title: 'Saved chat drafts, typing indicator, admin-managed sounds, creator upload fixes, career highlights and recommendations',
    need: ["to_regclass('public.live_watchers') is not null", 'apply migration 118 (supabase/manual/update-118) first.'],
    checks: [
      ['artwork, portfolio and logo accept the current upload names', "(select pg_get_constraintdef(oid) from pg_constraint where conname = 'portfolio_items_media_path_check') like '%stream-%' and (select pg_get_constraintdef(oid) from pg_constraint where conname = 'music_releases_artwork_path_check') like '%r2-%'"],
      ['drafts are private to their author', "exists (select 1 from pg_policies where tablename = 'message_drafts' and policyname = 'message_drafts_own')"],
      ['only administrators change sounds', "exists (select 1 from pg_policies where tablename = 'app_sounds' and policyname = 'app_sounds_admin')"],
      ['recommendations are written only through functions', "not has_table_privilege('authenticated', 'public.creator_recommendations', 'insert') and has_function_privilege('authenticated', 'public.creator_trust(uuid)', 'execute')"],
    ] },
]

for (const u of UPDATES) {
  const body = u.sql ?? readFileSync(new URL(`../supabase/migrations/${u.file}`, import.meta.url), 'utf8').trim()
  const text = `-- MIGRATION ${u.n}: ${u.title}
-- Generated by scripts/sql-updates.mjs from ${u.file ? `supabase/migrations/${u.file}` : 'its inline SQL'}; do not edit by hand.
-- Paste the WHOLE file into the Supabase SQL editor with nothing selected, then Run. Check the last line you pasted is
-- "-- END OF MIGRATION ${u.n}". It runs all or nothing and is safe to run again; the table at the end should say true on every row.

begin;

do $$ begin
  if not (${u.need[0]}) then
    raise exception 'Stopped before changing anything: ${u.need[1]}';
  end if;
end $$;

${body}

commit;

${u.checks.some(c => c[2]) ? `select item, ok, detail from (values
${u.checks.map(([i, c, d]) => `  ('${i}', ${c}, ${d ?? "''"}::text)`).join(',\n')}
) as v(item, ok, detail);` : `select item, ok from (values
${u.checks.map(([i, c]) => `  ('${i}', ${c})`).join(',\n')}
) as v(item, ok);`}
-- END OF MIGRATION ${u.n}
`
  mkdirSync(new URL(`../supabase/manual/update-${u.n}/`, import.meta.url), { recursive: true })
  writeFileSync(new URL(`../supabase/manual/update-${u.n}/run-me.sql`, import.meta.url), text)
  console.log(`update-${u.n}/run-me.sql: ${text.split('\n').length} lines`)
}
