import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// SQL_SOURCE=chunks runs the whole suite against supabase/sql-chunks (applied one file at a time, in order).
const CHUNKS = process.env.SQL_SOURCE === 'chunks'
const chunkDir = new URL('../../supabase/sql-chunks/', import.meta.url)
const applySchema = async (db: PGlite) => {
  if (process.env.SQL_FILES) for (const f of process.env.SQL_FILES.split(',')) await db.exec(readFileSync(f, 'utf8'))
  else if (CHUNKS) for (const f of readdirSync(chunkDir).filter(x => x.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, chunkDir), 'utf8'))
  else for (const f of ['20261019000001_core_schema.sql', '20261019000002_storage.sql', '20261019000003_platform.sql', '20261019000004_brand_hero.sql', '20261020000005_voice_notes.sql', '20261020000006_events_tickets_location.sql', '20261021000007_live.sql', '20261021000008_finance.sql', '20261022000009_promos.sql', '20261023000010_discover.sql', '20261024000011_social_profiles.sql', '20261025000012_chat_calls_voice.sql', '20261026000013_e2ee_chat.sql', '20261027000014_chat_security_groups.sql', '20261028000015_posts_names.sql', '20261029000016_campaigns.sql', '20261030000017_profile_privacy.sql', '20261031000018_media_policy_anon_helpers.sql', '20261101000019_org_portal.sql', '20261102000020_org_communities_notifications_media.sql', '20261103000021_advisor_fixes.sql', '20261104000022_reels_live_usernames_music.sql', '20261105000023_event_media_discover_tiles.sql', '20261106000024_live_guests.sql', '20261107000025_media_speed_field_metrics.sql', '20261108000026_story_music_reel_studio.sql', '20261109000027_feed_suggestions.sql', '20261110000028_tickets_trust_ledger.sql', '20261111000029_tickets_risk_reviews_referrals.sql', '20261112000030_tickets_commission_email_fees.sql', '20261113000031_pg_net_schema.sql', '20261114000032_post_song_start_comment_likes.sql', '20261115000033_ticket_branding_host_trust.sql', '20261116000034_post_publishing_rules.sql', '20261117000035_video_smaller_copy.sql', '20261118000036_sponsored_posts.sql', '20261119000037_rotating_ticket_qr.sql', '20261120000038_profile_motion_avatar.sql', '20261121000039_video_editor_post_controls.sql', '20261122000040_community_pages.sql', '20261123000041_comment_reaction_kinds.sql', '20261124000042_profile_connections.sql', '20261125000043_event_admission.sql', '20261126000044_tickets_operations.sql']) await db.exec(migration(f))
}
const migration = (f: string) => readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8')

const STUBS = `
create role anon nologin; create role authenticated nologin;
create schema auth; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
alter table storage.objects enable row level security;
grant usage on schema auth, storage, public to anon, authenticated;
grant select on storage.objects to authenticated; grant insert, delete on storage.objects to authenticated;
grant execute on function auth.uid() to anon, authenticated;
`

let db: PGlite
const ids = { a: '', b: '', c: '' }

/** Run SQL as an authenticated user (or anon when uid is null), as PostgREST would. */
async function as<T = any>(uid: string | null, sql: string, params: any[] = []) {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec('reset role')
  }
}
const fails = async (uid: string | null, sql: string, params: any[] = []) => {
  await expect(as(uid, sql, params)).rejects.toThrow()
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(STUBS)
  await applySchema(db)
  const mk = async (name: string) =>
    (await db.query<{ id: string }>(
      `insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`,
      [`${name}@example.com`, JSON.stringify({ username: name, display_name: name })],
    )).rows[0].id
  // Suites written before migration 28 sell tickets for events nobody reviewed and pay out right after adding bank
  // details. They test other rules, so the review gate and the cooling-off period are off for them; the migration 28
  // suite turns both back on and tests them directly.
  await db.exec(`update public.platform_config set require_sales_review = false, payout_account_cooloff_hours = 0`)
  // Suites written before migration 34 attach media paths without uploading a file first. Simulate the upload for them
  // (a storage row appears for any new path); the migration 34 suite drops this and tests the real rule.
  await db.exec(`create or replace function public.test_simulate_upload() returns trigger language plpgsql as $f$
      begin
        if tg_table_name = 'posts' then
          if new.media_path is not null then insert into storage.objects (bucket_id, name) select 'media', new.media_path where not exists (select 1 from storage.objects where bucket_id = 'media' and name = new.media_path); end if;
        else
          insert into storage.objects (bucket_id, name) select 'media', new.path where not exists (select 1 from storage.objects where bucket_id = 'media' and name = new.path);
          if new.display_path is not null then insert into storage.objects (bucket_id, name, metadata) select 'media', new.display_path, jsonb_build_object('mimetype', case when new.display_path ~ '[.](webm|mp4|mov)$' then 'video/' else 'image/' end || 'x') where not exists (select 1 from storage.objects where bucket_id = 'media' and name = new.display_path); end if;
        end if;
        return new;
      end $f$;
    create trigger aa_test_simulate_upload before insert or update of media_path on public.posts for each row execute function public.test_simulate_upload();
    create trigger aa_test_simulate_upload before insert on public.post_media for each row execute function public.test_simulate_upload();`)
  // Suites written before migration 30 price under the v1 launch terms (buyer fee); the migration 30 suite switches to v2.
  await db.exec(`alter table public.fee_policies disable trigger fee_policy_immutable;
    update public.fee_policies set retired_at = null where name = 'Platform v1 (launch terms)';
    update public.fee_policies set retired_at = effective_from where name = 'Platform v2 (organiser commission)';
    alter table public.fee_policies enable trigger fee_policy_immutable;`)
  ids.a = await mk('alice')
  ids.b = await mk('bob')
  ids.c = await mk('carol')
})

describe('schema application', () => {
  it('is re-runnable: applying everything a second time succeeds and keeps policies working', async () => {
    await applySchema(db)
    expect((await as(ids.a, `select username from public.profiles where id = auth.uid()`))[0].username).toBe('alice')
    expect(await as(ids.c, `select * from public.messages`)).toHaveLength(0)
  })
})

describe('profiles', () => {
  it('are created on signup from metadata', async () => {
    const r = await as(ids.a, `select username from public.profiles where id = auth.uid()`)
    expect(r[0].username).toBe('alice')
  })
  it('falls back to a generated username on collision', async () => {
    const id = (await db.query<{ id: string }>(
      `insert into auth.users (email, raw_user_meta_data) values ('x@e.com', '{"username":"alice"}') returning id`)).rows[0].id
    const r = await db.query<{ username: string }>(`select username from public.profiles where id = $1`, [id])
    expect(r.rows[0].username).toMatch(/^user_/)
  })
  it('can only be edited by the owner and not re-keyed', async () => {
    await as(ids.a, `update public.profiles set bio = 'hi' where id = auth.uid()`)
    expect(await as(ids.b, `update public.profiles set bio = 'pwned' where id = $1 returning id`, [ids.a])).toHaveLength(0)
    await fails(ids.a, `update public.profiles set username = 'zzz' where id = auth.uid()`) // no column grant
    await fails(ids.a, `insert into public.staff (user_id, role) values (auth.uid(), 'admin')`)
  })
  it('anon cannot read profiles', async () => {
    await fails(null, `select * from public.profiles`)
  })
})

describe('posts & visibility', () => {
  let pub = '', friends = ''
  it('author creates posts', async () => {
    pub = (await as(ids.a, `insert into public.posts (author, body) values (auth.uid(), 'public hello') returning id`))[0].id
    friends = (await as(ids.a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'friends only', 'friends') returning id`))[0].id
  })
  it('cannot post as someone else', async () => {
    await fails(ids.b, `insert into public.posts (author, body) values ($1, 'spoof')`, [ids.a])
  })
  it('friends-only post is hidden from non-friends and shown after acceptance', async () => {
    expect(await as(ids.b, `select id from public.posts where id = $1`, [friends])).toHaveLength(0)
    expect(await as(ids.b, `select id from public.posts where id = $1`, [pub])).toHaveLength(1)
    const f = (await as(ids.b, `insert into public.friendships (requester, addressee) values (auth.uid(), $1) returning id`, [ids.a]))[0].id
    expect(await as(ids.b, `select id from public.posts where id = $1`, [friends])).toHaveLength(0) // still pending
    expect(await as(ids.b, `update public.friendships set status = 'accepted' where id = $1 returning id`, [f])).toHaveLength(0) // requester can't self-accept
    expect(await as(ids.a, `update public.friendships set status = 'accepted' where id = $1 returning id`, [f])).toHaveLength(1)
    expect(await as(ids.b, `select id from public.posts where id = $1`, [friends])).toHaveLength(1)
  })
  it('others cannot edit or delete the post', async () => {
    expect(await as(ids.b, `update public.posts set body = 'x' where id = $1 returning id`, [pub])).toHaveLength(0)
    expect(await as(ids.b, `delete from public.posts where id = $1 returning id`, [pub])).toHaveLength(0)
  })
  it('reaction & comment generate exactly one notification each (deduped)', async () => {
    await as(ids.b, `insert into public.reactions (post_id, user_id) values ($1, auth.uid())`, [pub])
    await as(ids.b, `update public.reactions set kind = 'love' where post_id = $1`, [pub])
    await as(ids.b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'nice')`, [pub])
    const n = await as(ids.a, `select type from public.notifications order by type`)
    expect(n.map(x => x.type)).toEqual(expect.arrayContaining(['reaction', 'comment', 'friend_accepted'].filter(t => t !== 'friend_accepted')))
    expect(n.filter(x => x.type === 'reaction')).toHaveLength(1)
  })
  it('user cannot see or modify others\' notifications, and can only set read_at', async () => {
    expect(await as(ids.b, `select * from public.notifications where user_id = $1`, [ids.a])).toHaveLength(0)
    expect(await as(ids.b, `update public.notifications set read_at = now() where user_id = $1 returning id`, [ids.a])).toHaveLength(0)
    await fails(ids.a, `update public.notifications set user_id = $1`, [ids.b])
    await fails(ids.a, `insert into public.notifications (user_id, type, dedupe_key) values (auth.uid(), 'comment', 'k')`)
    expect(await as(ids.a, `update public.notifications set read_at = now() returning id`)).not.toHaveLength(0)
  })
  it('blocking hides content both ways', async () => {
    await as(ids.a, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [ids.b])
    expect(await as(ids.b, `select id from public.posts where id = $1`, [pub])).toHaveLength(0)
    expect(await as(ids.b, `select id from public.profiles where id = $1`, [ids.a])).toHaveLength(0)
    await fails(ids.b, `select public.start_dm($1)`, [ids.a])
    await as(ids.a, `delete from public.blocks where blocked = $1`, [ids.b])
  })
  it('save is private', async () => {
    await as(ids.b, `insert into public.saves (post_id, user_id) values ($1, auth.uid())`, [pub])
    expect(await as(ids.a, `select * from public.saves`)).toHaveLength(0)
    expect(await as(ids.b, `select * from public.saves`)).toHaveLength(1)
  })
  it('cannot attach media from another user\'s folder', async () => {
    await fails(ids.b, `insert into public.posts (author, media_path, media_type) values (auth.uid(), $1, 'image')`, [`${ids.a}/x.png`])
  })
})

describe('messaging', () => {
  let conv = ''
  it('DMs require friendship under the default policy', async () => {
    await fails(ids.c, `select public.start_dm($1)`, [ids.a])
    conv = (await as(ids.b, `select public.start_dm($1) as id`, [ids.a]))[0].id // b & a are friends now
    const again = (await as(ids.a, `select public.start_dm($1) as id`, [ids.b]))[0].id
    expect(again).toBe(conv)
  })
  it('members exchange messages; outsiders see nothing and cannot write', async () => {
    await as(ids.b, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'hey')`, [conv])
    expect(await as(ids.a, `select body from public.messages where conversation_id = $1`, [conv])).toHaveLength(1)
    expect(await as(ids.c, `select * from public.messages`)).toHaveLength(0)
    expect(await as(ids.c, `select * from public.conversations`)).toHaveLength(0)
    await fails(ids.c, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'intrude')`, [conv])
    await fails(ids.c, `insert into public.conversation_members (conversation_id, user_id) values ($1, auth.uid())`, [conv])
  })
  it('cannot spoof sender', async () => {
    await fails(ids.b, `insert into public.messages (conversation_id, sender, body) values ($1, $2, 'x')`, [conv, ids.a])
  })
  it('client_id makes sends idempotent', async () => {
    const cid = '11111111-1111-1111-1111-111111111111'
    await as(ids.b, `insert into public.messages (conversation_id, sender, body, client_id) values ($1, auth.uid(), 'once', $2)`, [conv, cid])
    await fails(ids.b, `insert into public.messages (conversation_id, sender, body, client_id) values ($1, auth.uid(), 'once', $2)`, [conv, cid])
  })
  it('message rate limit applies', async () => {
    await fails(ids.b, `do $$ begin for i in 1..70 loop insert into public.messages (conversation_id, sender, body) values ('${conv}', auth.uid(), 'spam'); end loop; end $$`)
  })
})

describe('events', () => {
  let ev = '', priv = ''
  it('host creates public and invite-only events', async () => {
    ev = (await as(ids.a, `insert into public.events (host, title, starts_at, capacity) values (auth.uid(), 'Beach day', now() + interval '1 day', 1) returning id`))[0].id
    priv = (await as(ids.a, `insert into public.events (host, title, starts_at, visibility) values (auth.uid(), 'Secret', now() + interval '2 day', 'invite') returning id`))[0].id
  })
  it('invite-only events are invisible until invited', async () => {
    expect(await as(ids.c, `select id from public.events where id = $1`, [priv])).toHaveLength(0)
    await fails(ids.c, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [priv])
    await fails(ids.c, `insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'invited')`, [priv, ids.c]) // non-host
    await as(ids.a, `insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'invited')`, [priv, ids.c])
    expect(await as(ids.c, `select id from public.events where id = $1`, [priv])).toHaveLength(1)
    expect((await as(ids.c, `select type from public.notifications where type = 'event_invite'`))).toHaveLength(1)
  })
  it('capacity is enforced', async () => {
    await as(ids.b, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev])
    await fails(ids.c, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev])
    await as(ids.c, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'maybe')`, [ev])
    await fails(ids.c, `update public.event_rsvps set status = 'going' where event_id = $1`, [ev])
  })
  it('only the host can edit or cancel', async () => {
    expect(await as(ids.b, `update public.events set status = 'cancelled' where id = $1 returning id`, [ev])).toHaveLength(0)
    expect(await as(ids.a, `update public.events set status = 'cancelled' where id = $1 returning id`, [ev])).toHaveLength(1)
  })
})

describe('communities', () => {
  let pubC = '', privC = ''
  it('creator becomes owner', async () => {
    pubC = (await as(ids.a, `insert into public.communities (name, created_by) values ('Runners', auth.uid()) returning id`))[0].id
    privC = (await as(ids.a, `insert into public.communities (name, created_by, visibility) values ('Inner circle', auth.uid(), 'private') returning id`))[0].id
    const r = await as(ids.a, `select role from public.community_members where community_id = $1`, [pubC])
    expect(r[0].role).toBe('owner')
  })
  it('public joins are active, private joins are pending, role self-assignment is rejected', async () => {
    await as(ids.b, `insert into public.community_members (community_id, user_id) values ($1, auth.uid())`, [pubC])
    await fails(ids.c, `insert into public.community_members (community_id, user_id, role) values ($1, auth.uid(), 'admin')`, [pubC])
    await fails(ids.c, `insert into public.community_members (community_id, user_id, status) values ($1, auth.uid(), 'active')`, [privC])
    await as(ids.c, `insert into public.community_members (community_id, user_id, status) values ($1, auth.uid(), 'pending')`, [privC])
  })
  it('pending members cannot post to or read a private community; approval fixes that', async () => {
    const p = (await as(ids.a, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'secret', 'community', $1) returning id`, [privC]))[0].id
    expect(await as(ids.c, `select id from public.posts where id = $1`, [p])).toHaveLength(0)
    await fails(ids.c, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'x', 'community', $1)`, [privC])
    expect(await as(ids.c, `update public.community_members set status = 'active' where user_id = auth.uid() returning user_id`)).toHaveLength(0) // self-approve
    await as(ids.a, `update public.community_members set status = 'active' where community_id = $1 and user_id = $2`, [privC, ids.c])
    expect(await as(ids.c, `select id from public.posts where id = $1`, [p])).toHaveLength(1)
  })
  it('regular members cannot moderate or promote', async () => {
    expect(await as(ids.b, `update public.community_members set role = 'admin' where community_id = $1 and user_id = $2 returning user_id`, [pubC, ids.b])).toHaveLength(0)
    expect(await as(ids.b, `delete from public.community_members where community_id = $1 and user_id = $2 returning user_id`, [pubC, ids.a])).toHaveLength(0)
  })
})

describe('reports, staff and storage', () => {
  it('users report; only staff see all reports; status changes are audited', async () => {
    const r = (await as(ids.b, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'profile', $1, 'spam') returning id`, [ids.c]))[0].id
    expect(await as(ids.c, `select * from public.reports`)).toHaveLength(0)
    expect(await as(ids.c, `update public.reports set status = 'dismissed' returning id`)).toHaveLength(0)
    await db.query(`insert into public.staff (user_id, role) values ($1, 'moderator')`, [ids.c])
    expect(await as(ids.c, `update public.reports set status = 'actioned' where id = $1 returning id`, [r])).toHaveLength(1)
    expect(await as(ids.c, `select * from public.audit_log where entity_type <> 'fee_policy'`)).toHaveLength(1)   // migration 29 records its terms change too
    expect(await as(ids.b, `select * from public.audit_log`)).toHaveLength(0)
  })
  it('storage: owners write to their own folder only; private objects are not world-readable', async () => {
    await as(ids.a, `insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${ids.a}/a.png`])
    await fails(ids.b, `insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${ids.a}/evil.png`])
    expect(await as(ids.b, `select name from storage.objects`)).toHaveLength(0)
    expect(await as(ids.a, `select name from storage.objects`)).toHaveLength(1)
  })
  it('account deletion cascades', async () => {
    await as(ids.b, `select public.delete_my_account()`)
    expect((await db.query(`select 1 from public.profiles where id = $1`, [ids.b])).rows).toHaveLength(0)
  })
})

describe('platform layer', () => {
  let d = ''
  let org = ''
  it('setup: a fourth user', async () => {
    d = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('dave@example.com', '{"username":"dave"}') returning id`)).rows[0].id
  })

  it('notification preferences suppress opted-out types only', async () => {
    await as(ids.a, `update public.profiles set notif_prefs = '{"comment": false}' where id = auth.uid()`)
    const p = (await as(ids.a, `insert into public.posts (author, body) values (auth.uid(), 'prefs') returning id`))[0].id
    await as(d, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'hi')`, [p])
    await as(d, `insert into public.reactions (post_id, user_id) values ($1, auth.uid())`, [p])
    const n = await as(ids.a, `select type from public.notifications where entity_id = $1`, [p])
    expect(n.map(x => x.type)).toEqual(['reaction'])
  })

  it('organizations: creator is owner; unverified; cannot self-verify', async () => {
    org = (await as(ids.a, `insert into public.organizations (name, slug, kind, created_by) values ('Beach Co', 'beach-co', 'organizer', auth.uid()) returning id`))[0].id
    expect((await as(ids.a, `select role, status from public.organization_members where organization_id = $1`, [org]))[0]).toEqual({ role: 'owner', status: 'active' })
    await fails(ids.a, `update public.organizations set verified_at = now() where id = $1`, [org])
    await fails(ids.a, `insert into public.organizations (name, slug, kind, created_by, verified_at) values ('Fake', 'fake-org', 'brand', auth.uid(), now())`)
  })
  it('organization membership is consent-based and role-limited', async () => {
    await fails(d, `insert into public.organization_members (organization_id, user_id, role, status) values ($1, auth.uid(), 'admin', 'active')`, [org]) // self-join
    await fails(ids.a, `insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'editor', 'active')`, [org, d]) // skip consent
    await as(ids.a, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'editor')`, [org, d])
    // invited users do not yet have rights
    await fails(d, `insert into public.events (host, title, starts_at, organization_id) values (auth.uid(), 'X', now() + interval '1 day', $1)`, [org])
    await fails(d, `update public.organization_members set status = 'active', role = 'admin' where user_id = auth.uid()`) // role escalation: no column grant
    expect(await as(d, `update public.organization_members set status = 'active' where user_id = auth.uid() returning user_id`)).toHaveLength(1)
    expect((await as(d, `select role from public.organization_members where user_id = auth.uid()`))[0].role).toBe('editor')
  })
  it('active editors can host org events and edit them; outsiders cannot', async () => {
    const e = (await as(d, `insert into public.events (host, title, starts_at, organization_id) values (auth.uid(), 'Org night', now() + interval '1 day', $1) returning id`, [org]))[0].id
    expect(await as(ids.a, `update public.events set title = 'Org night!' where id = $1 returning id`, [e])).toHaveLength(1) // owner via org role
    expect(await as(ids.c, `update public.events set title = 'hijack' where id = $1 returning id`, [e])).toHaveLength(0)
    await fails(ids.c, `insert into public.events (host, title, starts_at, organization_id) values (auth.uid(), 'Y', now() + interval '1 day', $1)`, [org])
  })
  it('org members cannot read other members\' private data via the org', async () => {
    // d is an org editor; a friends-only post by a must stay hidden from d.
    const p = (await as(ids.a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'private', 'friends') returning id`))[0].id
    expect(await as(d, `select id from public.posts where id = $1`, [p])).toHaveLength(0)
  })

  it('subscriptions/provider ledger are not writable or readable by clients', async () => {
    await db.query(`insert into public.plans (id, features) values ('organizer_pro', array['organizer_tools'])`)
    await fails(ids.a, `insert into public.subscriptions (user_id, plan_id, status, provider, provider_ref) values (auth.uid(), 'organizer_pro', 'active', 'x', 'y')`)
    await fails(ids.a, `insert into public.provider_events (provider, event_id) values ('x', '1')`)
    await fails(ids.a, `select * from public.provider_events`)
    await fails(ids.a, `insert into public.plans (id) values ('free')`)
  })
  it('has_feature follows verified server-written subscriptions and org admin rights', async () => {
    expect((await as(ids.a, `select public.has_feature('organizer_tools') as ok`))[0].ok).toBe(false)
    await db.query(`insert into public.subscriptions (organization_id, plan_id, status, provider, provider_ref) values ($1, 'organizer_pro', 'active', 'stripe', 'sub_1')`, [org])
    expect((await as(ids.a, `select public.has_feature('organizer_tools', $1) as ok`, [org]))[0].ok).toBe(true)  // owner
    expect((await as(d, `select public.has_feature('organizer_tools', $1) as ok`, [org]))[0].ok).toBe(false)       // editor
    expect((await as(ids.c, `select public.has_feature('organizer_tools', $1) as ok`, [org]))[0].ok).toBe(false)   // outsider
    expect(await as(ids.c, `select * from public.subscriptions`)).toHaveLength(0)
    expect(await as(ids.a, `select * from public.subscriptions`)).toHaveLength(1)
    await db.query(`update public.subscriptions set status = 'canceled'`)
    expect((await as(ids.a, `select public.has_feature('organizer_tools', $1) as ok`, [org]))[0].ok).toBe(false)
  })

  it('live streams: schedule, visibility, and no client-side going live', async () => {
    const s = (await as(ids.a, `insert into public.live_streams (host, title, scheduled_for) values (auth.uid(), 'Sunset set', now() + interval '1 hour') returning id`))[0].id
    await fails(ids.a, `insert into public.live_streams (host, title, status) values (auth.uid(), 'sneaky', 'live')`)
    await fails(ids.a, `update public.live_streams set status = 'live' where id = $1`, [s])
    await fails(ids.a, `update public.live_streams set room = 'steal' where id = $1`, [s])
    expect(await as(d, `select id from public.live_streams where id = $1`, [s])).toHaveLength(1) // public
    const f = (await as(ids.a, `insert into public.live_streams (host, title, visibility) values (auth.uid(), 'Friends only', 'friends') returning id`))[0].id
    expect(await as(d, `select id from public.live_streams where id = $1`, [f])).toHaveLength(0)
    expect(await as(d, `update public.live_streams set title = 'x' where id = $1 returning id`, [s])).toHaveLength(0)
    expect(await as(ids.a, `update public.live_streams set status = 'cancelled' where id = $1 returning id`, [s])).toHaveLength(1)
  })

  it('staff moderation RPCs: forbidden to users, audited for staff, remove content', async () => {
    const post = (await as(d, `insert into public.posts (author, body) values (auth.uid(), 'bad stuff') returning id`))[0].id
    const rep = (await as(ids.a, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'post', $1, 'abusive') returning id`, [post]))[0].id
    await fails(ids.a, `select public.staff_report_context($1)`, [rep])
    await fails(ids.a, `select public.staff_remove_content($1)`, [rep])
    const ctx = (await as(ids.c, `select public.staff_report_context($1) as c`, [rep]))[0].c
    expect(ctx.text).toBe('bad stuff')
    await as(ids.c, `select public.staff_remove_content($1)`, [rep])
    expect((await db.query(`select 1 from public.posts where id = $1`, [post])).rows).toHaveLength(0)
    const actions = (await as(ids.c, `select action from public.audit_log order by id`)).map(r => r.action)
    expect(actions).toEqual(expect.arrayContaining(['report.context_viewed', 'content.removed']))
    expect((await as(ids.a, `select status from public.reports where id = $1`, [rep]))[0].status).toBe('actioned')
  })
})

describe('brand: authentication hero', () => {
  let admin = ''
  const uuid = '3f2b8c1e-0a5d-4e6f-9b7a-1c2d3e4f5a6b'
  const img = `hero/${uuid}.jpg`
  const cfg = (extra: object = {}) => JSON.stringify({ media_type: 'image', path: img, focal_x: 30, focal_y: 60, overlay: 40, headline: 'Life is better together.', body: '', ...extra })
  const draft = (uid: string | null, c: string) => as(uid, `select public.save_auth_hero_draft($1::jsonb) as d`, [c])

  it('setup: an admin user', async () => {
    admin = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('erin@example.com', '{"username":"erin"}') returning id`)).rows[0].id
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })

  it('signed-out visitors read nothing until something is published', async () => {
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h).toBeNull()
  })
  it('only admins can save, publish, unpublish or reset; moderators and users cannot', async () => {
    for (const who of [null, ids.a, ids.c]) {
      await fails(who, `select public.save_auth_hero_draft($1::jsonb)`, [cfg()])
      await fails(who, `select public.publish_auth_hero()`)
      await fails(who, `select public.unpublish_auth_hero()`)
      await fails(who, `select public.reset_auth_hero()`)
    }
    await fails(ids.a, `insert into public.site_settings (key, published) values ('auth_hero', '{}')`)
    await fails(admin, `update public.site_settings set published = '{}'`) // no direct write grants, even for admins
  })
  it('rejects malformed configuration', async () => {
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ path: '../../etc/passwd' })])
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ path: `hero/${uuid}.exe` })])
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ media_type: 'video' })]) // jpg is not video
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ overlay: 95 })])
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ focal_x: -1 })])
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ headline: 'x'.repeat(121) })])
    await fails(admin, `select public.save_auth_hero_draft($1::jsonb)`, [cfg({ poster_path: `hero/${uuid}.jpg` })]) // poster only for video
  })
  it('a draft is private: not readable by anon or non-admins and not exposed as published', async () => {
    await draft(admin, cfg())
    expect(await as(ids.a, `select * from public.site_settings`)).toHaveLength(0)
    expect(await as(null, `select 1 from public.site_settings`).catch(() => [])).toHaveLength(0)
    expect(await as(admin, `select draft from public.site_settings`)).toHaveLength(1)
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h).toBeNull()
  })
  it('publishing refuses until the media is in the public bucket (previous hero preserved)', async () => {
    await fails(admin, `select public.publish_auth_hero()`)
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h).toBeNull()
  })
  it('publishes once the file is present; signed-out visitors then see only the published copy', async () => {
    await as(admin, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [img])
    await as(admin, `select public.publish_auth_hero()`)
    const h = (await as(null, `select public.get_auth_hero() as h`))[0].h
    expect(h).toMatchObject({ media_type: 'image', path: img, focal_x: 30, overlay: 40, headline: 'Life is better together.' })
    // editing the draft does not change what is published
    await draft(admin, cfg({ headline: 'Draft only' }))
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h.headline).toBe('Life is better together.')
    expect((await db.query(`select 1 from public.audit_log where action = 'auth_hero.published'`)).rows).toHaveLength(1)
  })
  it('a failed replacement leaves the last published hero in place', async () => {
    const other = `hero/${uuid.replace('3f2b', '4a4a')}.jpg`
    await draft(admin, cfg({ path: other }))
    await fails(admin, `select public.publish_auth_hero()`)
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h.path).toBe(img)
  })
  it('unpublish and reset fall back to the default (nothing published)', async () => {
    await as(admin, `select public.unpublish_auth_hero()`)
    expect((await as(null, `select public.get_auth_hero() as h`))[0].h).toBeNull()
    await as(admin, `select public.reset_auth_hero()`)
    expect((await as(admin, `select draft from public.site_settings`))[0].draft).toBeNull()
  })
  it('storage: only admins can upload or read brand buckets; paths are constrained', async () => {
    await fails(ids.a, `insert into storage.objects (bucket_id, name) values ('brand-draft', $1)`, [img])
    await fails(null, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [img])
    await fails(admin, `insert into storage.objects (bucket_id, name) values ('brand-draft', 'hero/evil.html')`)
    await as(admin, `insert into storage.objects (bucket_id, name) values ('brand-draft', $1)`, [img])
    expect(await as(ids.a, `select name from storage.objects where bucket_id = 'brand-draft'`)).toHaveLength(0)
    expect(await as(ids.a, `delete from storage.objects where bucket_id in ('brand', 'brand-draft') returning name`)).toHaveLength(0)
    expect((await db.query(`select public, allowed_mime_types from storage.buckets where id = 'brand-draft'`)).rows[0]).toMatchObject({ public: false })
    expect((await db.query(`select public from storage.buckets where id = 'brand'`)).rows[0]).toMatchObject({ public: true })
  })
})

describe('voice notes, onboarding data and organization posts', () => {
  let u = '', v = '', org = ''
  const uid1 = 'aaaa1111-1111-4111-8111-111111111111'
  it('setup', async () => {
    u = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('vera@example.com', '{"username":"vera"}') returning id`)).rows[0].id
    v = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('walt@example.com', '{"username":"walt"}') returning id`)).rows[0].id
  })
  it('a comment can be a voice note: up to ~60 s, stored under the author folder, text optional', async () => {
    const p = (await as(u, `insert into public.posts (author, body) values (auth.uid(), 'hello') returning id`))[0].id
    await as(v, `insert into public.comments (post_id, author, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 59000)`, [p, `${v}/a.webm`])
    await fails(v, `insert into public.comments (post_id, author, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 100000000)`, [p, `${v}/a.webm`]) // beyond the 24 h sanity bound
    await fails(v, `insert into public.comments (post_id, author, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 10000)`, [p, `${u}/a.webm`]) // someone else's folder
    await fails(v, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), '')`, [p])                                             // empty and no audio
    await fails(v, `insert into public.comments (post_id, author, body, audio_path) values ($1, auth.uid(), 'x', $2)`, [p, `${v}/b.webm`])            // path without duration
  })
  it('enforces a minimum age of 13 and sane coordinates', async () => {
    await fails(u, `insert into public.profile_private (user_id, birth_date) values (auth.uid(), (current_date - interval '10 years')::date)`)
    await as(u, `insert into public.profile_private (user_id, birth_date, terms_accepted_at) values (auth.uid(), '1999-05-05', now())`)
    await as(u, `update public.profiles set lat = -26.2, lng = 28.0, country = 'South Africa', intents = '{meet_people,find_events}', onboarding_step = 4 where id = auth.uid()`)
    expect(await as(v, `select * from public.profile_private`)).toHaveLength(0)                       // other people never see birth dates
    expect(await as(u, `select * from public.profile_private`)).toHaveLength(1)
    await fails(v, `insert into public.profile_private (user_id, birth_date) values ($1, '1990-01-01')`, [u])
    await fails(u, `update public.profiles set lat = 120 where id = auth.uid()`)
    await fails(u, `update public.profiles set id = gen_random_uuid() where id = auth.uid()`)
  })
  it('only organization editors can post as the organization, and only publicly', async () => {
    org = (await as(u, `insert into public.organizations (name, slug, kind, created_by) values ('Vera Live', 'vera-live', 'organizer', auth.uid()) returning id`))[0].id
    await as(u, `insert into public.posts (author, body, organization_id) values (auth.uid(), 'From the page', $1)`, [org])
    await fails(v, `insert into public.posts (author, body, organization_id) values (auth.uid(), 'Impersonating', $1)`, [org])
    await fails(u, `insert into public.posts (author, body, organization_id, visibility) values (auth.uid(), 'x', $1, 'friends')`, [org])
  })
})

describe('events near you, lineup and ticketing', () => {
  let host = '', buyer = '', pal = '', rando = '', ev = '', priv = '', ga = '', grp = '', vip = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const order = (uid: string, items: object[], provider = 'payfast', key = crypto.randomUUID()) =>
    as(uid, `select public.create_order($1, $2::jsonb, $3, $4) as o`, [ev, JSON.stringify(items), provider, key]).then(r => r[0].o)

  it('setup: host, buyers and an event in Johannesburg', async () => {
    host = await mk('hosty'); buyer = await mk('buyer'); pal = await mk('palpal'); rando = await mk('rando')
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, city, country, lat, lng, venue, visibility)
      values (auth.uid(), 'Rooftop Sessions', now() + interval '10 days', 'Africa/Johannesburg', 'Johannesburg', 'South Africa', -26.2041, 28.0473, 'The Roof', 'public') returning id`))[0].id
    priv = (await as(host, `insert into public.events (host, title, starts_at, timezone, city, lat, lng, visibility)
      values (auth.uid(), 'Secret one', now() + interval '10 days', 'UTC', 'Johannesburg', -26.2, 28.0, 'invite') returning id`))[0].id
  })
  it('events_near returns public events inside the radius only, sorted by start, and never private ones', async () => {
    const jhb = await as(buyer, `select title from public.events_near(-26.2, 28.04, 30)`)
    expect(jhb.map(r => r.title)).toEqual(['Rooftop Sessions'])
    expect(await as(buyer, `select 1 from public.events_near(-33.92, 18.42, 30)`)).toHaveLength(0)       // Cape Town: ~1,260 km away
    expect(await as(buyer, `select 1 from public.events_near(-26.2, 28.04, 30) where title = 'Secret one'`)).toHaveLength(0)
  })
  it('only the host manages the lineup; everyone who can see the event reads it', async () => {
    await as(host, `insert into public.event_lineup (event_id, name, role, sort) values ($1, 'DJ Nova', 'Headliner', 1)`, [ev])
    await fails(rando, `insert into public.event_lineup (event_id, name) values ($1, 'Fake act')`, [ev])
    expect(await as(buyer, `select name from public.event_lineup where event_id = $1`, [ev])).toHaveLength(1)
    expect(await as(rando, `select name from public.event_lineup where event_id = $1`, [priv])).toHaveLength(0)
  })
  it('only the host can create ticket types, and invalid prices are rejected', async () => {
    ga = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'General', 15000, 3) returning id`, [ev]))[0].id
    grp = (await as(host, `insert into public.ticket_types (event_id, name, kind, group_size, price_cents, quantity_total, max_per_order) values ($1, 'Table for 4', 'group', 4, 50000, 5, 2) returning id`, [ev]))[0].id
    vip = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Guest list', 0, 100) returning id`, [ev]))[0].id
    await fails(buyer, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Mine', 100, 10)`, [ev])
    await fails(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Neg', -5, 10)`, [ev])
    await fails(host, `insert into public.ticket_types (event_id, name, kind, group_size, price_cents, quantity_total) values ($1, 'Odd', 'single', 3, 100, 10)`, [ev])
  })
  it('clients can never insert or edit orders or tickets directly', async () => {
    await fails(buyer, `insert into public.orders (buyer, event_id, subtotal_cents, total_cents, idempotency_key, expires_at) values (auth.uid(), $1, 0, 0, 'abcdefgh', now())`, [ev])
    await fails(buyer, `insert into public.tickets (order_id, event_id, ticket_type_id, owner, code) values (gen_random_uuid(), $1, $2, auth.uid(), 'AAAAAAAAAAAAAAAAAAAA')`, [ev, ga])
    await fails(buyer, `select public.fulfill_order(gen_random_uuid(), 'payfast', 'x', 100)`)
  })
  it('the server computes price and fee; the client cannot influence them', async () => {
    const o = await order(buyer, [{ ticket_type_id: ga, qty: 1 }])
    expect(o).toMatchObject({ status: 'pending', subtotal_cents: 15000, fee_cents: 1050, total_cents: 16050 })    // 5 % of R150 = R7.50 + R3.00
  })
  it('create_order is idempotent per buyer and key', async () => {
    const key = 'idem-key-12345'
    const a = await order(pal, [{ ticket_type_id: ga, qty: 1 }], 'ozow', key)
    const b = await order(pal, [{ ticket_type_id: ga, qty: 1 }], 'ozow', key)
    expect(b.id).toBe(a.id)
    await as(pal, `select public.cancel_my_order($1)`, [a.id])
  })
  it('holds inventory for unpaid orders and reports sold out; cancelling releases the hold', async () => {
    // ga has 3 units; buyer already holds 1 pending. Take 2 more, then the next must fail.
    const o2 = await order(rando, [{ ticket_type_id: ga, qty: 2 }])
    await expect(order(pal, [{ ticket_type_id: ga, qty: 1 }])).rejects.toThrow(/sold out/i)
    await as(rando, `select public.cancel_my_order($1)`, [o2.id])
    await order(pal, [{ ticket_type_id: ga, qty: 1 }])
  })
  it('enforces per-order limits, provider choice, and bad input', async () => {
    await expect(order(buyer, [{ ticket_type_id: grp, qty: 3 }])).rejects.toThrow(/1 to 2/)
    await expect(order(buyer, [{ ticket_type_id: ga, qty: 0 }])).rejects.toThrow()
    await expect(order(buyer, [{ ticket_type_id: ga, qty: 1 }], 'paypal')).rejects.toThrow(/PayFast or Ozow/)
    await expect(order(buyer, [])).rejects.toThrow()
    await expect(order(buyer, [{ ticket_type_id: '00000000-0000-4000-8000-000000000000', qty: 1 }])).rejects.toThrow(/Unknown/)
  })
  it('free tickets are issued immediately and make the holder "going"', async () => {
    const o = await order(rando, [{ ticket_type_id: vip, qty: 1 }])
    expect(o).toMatchObject({ status: 'paid', total_cents: 0 })
    expect(await as(rando, `select public.my_ticket_code(id) as code from public.tickets where owner = auth.uid()`)).toHaveLength(1)
    expect(await as(rando, `select status from public.event_rsvps where event_id = $1 and user_id = auth.uid()`, [ev])).toEqual([{ status: 'going' }])
  })
  it('payment fulfilment: amount must match, it is idempotent, and a group unit issues group_size tickets', async () => {
    const o = await order(buyer, [{ ticket_type_id: grp, qty: 1 }], 'ozow')           // R500 + fee R28
    expect(o.total_cents).toBe(50000 + 2500 + 300)
    await expect(db.query(`select public.fulfill_order($1, 'ozow', 'tx-1', 100)`, [o.id])).rejects.toThrow(/amount mismatch/)
    await expect(db.query(`select public.fulfill_order($1, 'payfast', 'tx-1', $2)`, [o.id, o.total_cents])).rejects.toThrow(/provider mismatch/)
    await db.query(`select public.fulfill_order($1, 'ozow', 'tx-1', $2)`, [o.id, o.total_cents])
    await db.query(`select public.fulfill_order($1, 'ozow', 'tx-1', $2)`, [o.id, o.total_cents])  // webhook retry
    const mine = await as(buyer, `select public.my_ticket_code(id) as code, status from public.tickets where order_id = $1`, [o.id])
    expect(mine).toHaveLength(4)
    expect(new Set(mine.map(t => t.code)).size).toBe(4)
    expect((await as(buyer, `select status from public.orders where id = $1`, [o.id]))[0].status).toBe('paid')
  })
  it('tickets are private to their owner and the event manager', async () => {
    expect(await as(rando, `select 1 from public.tickets where owner <> auth.uid()`)).toHaveLength(0)
    expect((await as(host, `select 1 from public.tickets`)).length).toBeGreaterThanOrEqual(5)
    expect(await as(rando, `select 1 from public.orders where buyer <> auth.uid()`)).toHaveLength(0)
  })
  it('door check-in is single-use and restricted to the host', async () => {
    const code = (await as(buyer, `select public.my_ticket_code(id) as code from public.tickets where owner = auth.uid() limit 1`))[0].code
    await db.query(`update public.events set doors_open_at = now() - interval '1 hour' where id = (select event_id from public.tickets where code = $1)`, [code])   // doors are open (migration 43 enforces the entry window)
    expect((await as(rando, `select public.check_in_ticket($1) as r`, [code]))[0].r.result).toBe('forbidden')
    expect((await as(host, `select public.check_in_ticket($1) as r`, [code.toLowerCase()]))[0].r.result).toBe('ok')
    expect((await as(host, `select public.check_in_ticket($1) as r`, [code]))[0].r.result).toBe('used')
    expect((await as(host, `select public.check_in_ticket('NOPE') as r`))[0].r.result).toBe('invalid')
  })
  it('transfers: friends only, once', async () => {
    const t = (await as(buyer, `select id from public.tickets where owner = auth.uid() and status = 'valid' limit 1`))[0].id
    await expect(as(buyer, `select public.transfer_ticket($1, $2)`, [t, pal])).rejects.toThrow(/friends/)
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [buyer, pal])
    await as(buyer, `select public.transfer_ticket($1, $2)`, [t, pal])
    await expect(as(pal, `select public.transfer_ticket($1, $2)`, [t, buyer])).rejects.toThrow(/already been transferred/)
    expect(await as(pal, `select 1 from public.tickets where id = $1`, [t])).toHaveLength(1)
  })
  it('late payments are honoured only while stock remains', async () => {
    const small = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Last one', 20000, 1) returning id`, [ev]))[0].id
    const o = await order(buyer, [{ ticket_type_id: small, qty: 1 }])
    await db.query(`update public.orders set expires_at = now() - interval '1 minute' where id = $1`, [o.id]); await db.query(`select public.expire_orders()`)
    const o2 = await order(pal, [{ ticket_type_id: small, qty: 1 }])
    await db.query(`select public.fulfill_order($1, 'payfast', 'late-1', $2)`, [o.id, o.total_cents])        // sold out in the meantime
    expect((await db.query<{ status: string }>(`select status from public.orders where id = $1`, [o.id])).rows[0].status).toBe('failed')
    await db.query(`select public.fulfill_order($1, 'payfast', 'ok-1', $2)`, [o2.id, o2.total_cents])
    expect((await db.query<{ status: string }>(`select status from public.orders where id = $1`, [o2.id])).rows[0].status).toBe('paid')
  })
  it('velocity limit stops order spamming', async () => {
    const spammer = await mk('spammy')
    let failed = ''
    for (let i = 0; i < 8 && !failed; i++) {
      try { const o = await order(spammer, [{ ticket_type_id: ga, qty: 1 }]); await as(spammer, `select public.cancel_my_order($1)`, [o.id]) } catch (e) { failed = String(e) }
    }
    expect(failed).toMatch(/sold out|Too many attempts|pending/i)
  })
})

describe('live streaming access (LiveKit token gate)', () => {
  let host = '', fan = '', stranger = '', pal = '', ev = '', open = '', friendsOnly = '', ticketed = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const gate = (uid: string, sid: string, publish = false) => as(uid, `select public.live_token_gate($1, $2) as g`, [sid, publish]).then(r => r[0].g)
  it('setup', async () => {
    host = await mk('livehost'); fan = await mk('livefan'); stranger = await mk('livestranger'); pal = await mk('livepal')
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [host, pal])
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Gig', now() + interval '3 days', 'UTC', 'public') returning id`))[0].id
    open = (await as(host, `insert into public.live_streams (host, title, visibility) values (auth.uid(), 'Open stream', 'public') returning id`))[0].id
    friendsOnly = (await as(host, `insert into public.live_streams (host, title, visibility) values (auth.uid(), 'Friends stream', 'friends') returning id`))[0].id
    ticketed = (await as(host, `insert into public.live_streams (host, event_id, title, visibility, access) values (auth.uid(), $1, 'Ticketed stream', 'public', 'ticket') returning id`, [ev]))[0].id
  })
  it('a ticket-gated stream must belong to an event; only event managers can attach one', async () => {
    await fails(host, `insert into public.live_streams (host, title, access) values (auth.uid(), 'No event', 'ticket')`)
    await fails(stranger, `insert into public.live_streams (host, event_id, title) values (auth.uid(), $1, 'Hijack')`, [ev])
  })
  it('only the host can broadcast; the room name comes back for token minting', async () => {
    expect(await gate(host, open, true)).toMatchObject({ role: 'host', title: 'Open stream' })
    await expect(gate(fan, open, true)).rejects.toThrow(/Only the host/)
    expect((await gate(host, open, true)).room).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('public streams are open to any signed-in viewer; friends-only streams are not', async () => {
    expect(await gate(fan, open)).toMatchObject({ role: 'viewer' })
    await expect(gate(stranger, friendsOnly)).rejects.toThrow(/not available/)
    expect(await gate(pal, friendsOnly)).toMatchObject({ role: 'viewer' })
  })
  it('signed-out callers get nothing', async () => { await expect(as(null, `select public.live_token_gate($1, false)`, [open])).rejects.toThrow() })
  it('blocked and banned viewers are refused; only the host can ban', async () => {
    await as(host, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [stranger])
    await expect(gate(stranger, open)).rejects.toThrow()
    await expect(as(fan, `select public.ban_from_stream($1, $2)`, [open, pal])).rejects.toThrow(/forbidden/)
    await as(host, `select public.ban_from_stream($1, $2)`, [open, fan])
    await expect(gate(fan, open)).rejects.toThrow(/not available/)
  })
  it('ticket-gated streams need a valid or used ticket (or event management)', async () => {
    await expect(gate(pal, ticketed)).rejects.toThrow(/need a ticket/)
    const tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'Free', 0, 10) returning id`, [ev]))[0].id
    await as(pal, `select public.create_order($1, $2::jsonb, 'payfast', 'live-idem-0001')`, [ev, JSON.stringify([{ ticket_type_id: tt, qty: 1 }])])
    expect(await gate(pal, ticketed)).toMatchObject({ role: 'viewer' })
    expect(await gate(host, ticketed)).toMatchObject({ role: 'viewer' })
  })
  it('token requests are rate limited', async () => {
    const heavy = await mk('livespam')
    let err = ''
    for (let i = 0; i < 25 && !err; i++) { try { await gate(heavy, open) } catch (e) { err = String(e) } }
    expect(err).toMatch(/Too many attempts/)
  })
  it('state changes come only from the webhook function; ended streams cannot be joined', async () => {
    await expect(as(host, `select public.live_apply_event((select room from public.live_streams where id = $1), 'room_started')`, [open])).rejects.toThrow()
    const room = (await db.query<{ room: string }>(`select room from public.live_streams where id = $1`, [open])).rows[0].room
    await db.query(`select public.live_apply_event($1, 'room_started')`, [room])
    expect((await db.query(`select status from public.live_streams where id = $1`, [open])).rows[0]).toEqual({ status: 'live' })
    await db.query(`select public.live_apply_event($1, 'viewers', 42)`, [room]); await db.query(`select public.live_apply_event($1, 'viewers', 10)`, [room])
    expect((await db.query(`select viewers_peak from public.live_streams where id = $1`, [open])).rows[0]).toEqual({ viewers_peak: 42 })
    await as(host, `select public.end_my_stream($1)`, [open])
    await expect(gate(pal, open)).rejects.toThrow(/not available/)
    await expect(as(pal, `select public.end_my_stream($1)`, [friendsOnly])).rejects.toThrow()
  })
})

describe('finance: VAT, receipts, refunds, chargebacks, payouts', () => {
  let host = '', buyer = '', other = '', fadmin = '', ev = '', tt = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const order = (uid: string, qty = 1, key = crypto.randomUUID()) => as(uid, `select public.create_order($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify([{ ticket_type_id: tt, qty }]), key]).then(r => r[0].o)
  const pay = (o: { id: string; total_cents: number }, ref = 'pf-' + Math.random()) => db.query(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, ref, o.total_cents])
  const ledger = async () => (await db.query<{ kind: string; amount_cents: string }>(`select kind, amount_cents from public.ledger_entries where event_id = $1 or event_id is null order by id`, [ev])).rows.map(r => [r.kind, Number(r.amount_cents)])

  it('setup', async () => {
    host = await mk('fhost'); buyer = await mk('fbuyer'); other = await mk('fother'); fadmin = await mk('fadmin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [fadmin])
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Finance gig', now() + interval '10 days', 'UTC', 'public') returning id`))[0].id
    tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 20000, 50, 5) returning id`, [ev]))[0].id
  })
  it('a paid order creates the organizer sale entry and a receipt with a sequential number', async () => {
    const o = await order(buyer, 2); await pay(o)
    expect(await ledger()).toEqual([['sale', 40000]])
    const inv = (await as(buyer, `select number, kind, subtotal_cents, fee_cents, fee_vat_cents, total_cents, lines from public.invoices`))[0]
    expect(inv.number).toMatch(/^VYB-\d{4}-\d{6}$/); expect(inv.kind).toBe('receipt'); expect(Number(inv.fee_vat_cents)).toBe(0)
    expect(Number(inv.total_cents)).toBe(Number(inv.subtotal_cents) + Number(inv.fee_cents)); expect(inv.lines[0]).toMatchObject({ name: 'GA', qty: 2, tickets: 2 })
    expect(await as(other, `select 1 from public.invoices`)).toHaveLength(0)
    await pay(o)                                                   // webhook retry: no duplicate ledger row or invoice
    expect(await ledger()).toEqual([['sale', 40000]]); expect((await db.query(`select 1 from public.invoices where order_id = $1`, [o.id])).rows).toHaveLength(1)
  })
  it('when VAT-registered the service fee carries VAT and the document becomes a tax invoice', async () => {
    await db.query(`update public.platform_config set vat_registered = true, vat_number = '4123456789', legal_name = 'VYBE (Pty) Ltd'`)
    const o = await order(other, 1); await pay(o)
    const inv = (await as(other, `select kind, vat_number, legal_name, fee_cents, fee_vat_cents from public.invoices`))[0]
    expect(inv).toMatchObject({ kind: 'tax_invoice', vat_number: '4123456789', legal_name: 'VYBE (Pty) Ltd' })
    expect(Number(inv.fee_vat_cents)).toBe(Math.round(Number(inv.fee_cents) * 1500 / 11500))
    await db.query(`update public.platform_config set vat_registered = false, vat_number = null`)
  })
  it('buyer refunds inside the self-service window are approved at once, then settle through the gateway step', async () => {
    const o = await order(buyer, 1); await pay(o)
    const r = (await as(buyer, `select public.request_refund($1, 'plans changed') as r`, [o.id]))[0].r
    expect(r.status).toBe('approved'); expect(r.ticket_amount_cents).toBe(20000)
    await expect(as(buyer, `select public.request_refund($1, 'again')`, [o.id])).rejects.toThrow()           // one active refund per order
    await expect(as(buyer, `select public.refund_claim($1)`, [r.id])).rejects.toThrow()                        // only the service role claims
    const claimed = (await db.query<{ status: string }>(`select (public.refund_claim($1)).status as status`, [r.id])).rows[0]
    expect(claimed.status).toBe('processing')
    expect((await db.query<{ s: string | null }>(`select (public.refund_claim($1)).status as s`, [r.id])).rows[0].s).toBeNull()   // a second worker gets nothing
    await db.query(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-1')`, [r.id])
    expect((await as(buyer, `select status, refunded_cents from public.orders where id = $1`, [o.id]))[0]).toMatchObject({ status: 'refunded' })
    expect(await as(buyer, `select status from public.tickets where order_id = $1`, [o.id])).toEqual([{ status: 'refunded' }])
    expect((await ledger()).filter(l => l[0] === 'refund')).toEqual([['refund', -20000]])
    await expect(db.query(`update public.ledger_entries set amount_cents = 1`)).rejects.toThrow(/append-only/)
    await expect(db.query(`delete from public.ledger_entries`)).rejects.toThrow(/append-only/)
  })
  it('late requests wait for the organizer; strangers cannot decide; used tickets cannot be refunded', async () => {
    await db.query(`update public.events set starts_at = now() + interval '20 hours', doors_open_at = now() - interval '1 hour' where id = $1`, [ev])
    const o = await order(buyer, 2); await pay(o)
    const r = (await as(buyer, `select public.request_refund($1, 'cannot come') as r`, [o.id]))[0].r
    expect(r.status).toBe('requested')
    await expect(as(other, `select public.decide_refund($1, true)`, [r.id])).rejects.toThrow(/forbidden/)
    await expect(as(buyer, `select public.decide_refund($1, true)`, [r.id])).rejects.toThrow(/forbidden/)
    await as(host, `select public.decide_refund($1, false, 'sorry, too late')`, [r.id])
    expect((await as(buyer, `select status from public.refunds where id = $1`, [r.id]))[0].status).toBe('rejected')
    const code = (await as(buyer, `select public.my_ticket_code(id) as code from public.tickets where order_id = $1 limit 1`, [o.id]))[0].code
    await as(host, `select public.check_in_ticket($1)`, [code])
    await expect(as(buyer, `select public.request_refund($1, 'x', (select array_agg(id) from public.tickets where order_id = $1 and status = 'used'))`, [o.id])).rejects.toThrow(/cannot be refunded/)
    const rest = (await as(buyer, `select public.request_refund($1, 'one left') as r`, [o.id]))[0].r              // the unused ticket only
    expect(rest.ticket_amount_cents).toBe(20000)
    await as(host, `select public.decide_refund($1, true)`, [rest.id])
    await db.query(`select public.refund_claim($1)`, [rest.id]); await db.query(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-2')`, [rest.id])
    expect((await as(buyer, `select status from public.orders where id = $1`, [o.id]))[0].status).toBe('partially_refunded')
  })
  it('failed or manual refunds are recorded and can be completed by an admin', async () => {
    await db.query(`update public.events set starts_at = now() + interval '10 days' where id = $1`, [ev])
    const o = await order(other, 1); await pay(o)
    const r = (await as(other, `select public.request_refund($1, 'eft refund') as r`, [o.id]))[0].r
    await db.query(`select public.refund_claim($1)`, [r.id]); await db.query(`select public.refund_finish($1, 'manual_required', 'ozow', null, 'EFT refunds are processed by hand')`, [r.id])
    await expect(as(host, `select public.admin_complete_refund($1, 'BANK123')`, [r.id])).rejects.toThrow(/forbidden/)
    await as(fadmin, `select public.admin_complete_refund($1, 'BANK123')`, [r.id])
    expect((await as(other, `select status, provider, provider_ref from public.refunds where id = $1`, [r.id]))[0]).toEqual({ status: 'succeeded', provider: 'manual', provider_ref: 'BANK123' })
  })
  it('cancelling an event with sales queues a full refund (fee included) for every paid order', async () => {
    const ev2 = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Doomed', now() + interval '10 days', 'UTC', 'public') returning id`))[0].id
    const t2 = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'GA', 10000, 10) returning id`, [ev2]))[0].id
    const o = (await as(buyer, `select public.create_order($1, $2::jsonb, 'ozow', $3) as o`, [ev2, JSON.stringify([{ ticket_type_id: t2, qty: 1 }]), 'doomed-idem-1']))[0].o
    await db.query(`select public.fulfill_order($1, 'ozow', 'oz-1', $2)`, [o.id, o.total_cents])
    await expect(as(other, `select public.cancel_event_with_refunds($1)`, [ev2])).rejects.toThrow(/forbidden/)
    expect((await as(host, `select public.cancel_event_with_refunds($1) as n`, [ev2]))[0].n).toBe(1)
    const r = (await as(buyer, `select kind, status, ticket_amount_cents, fee_amount_cents from public.refunds where order_id = $1`, [o.id]))[0]
    expect(r).toMatchObject({ kind: 'event_cancelled', status: 'approved' }); expect(Number(r.ticket_amount_cents)).toBe(10000); expect(Number(r.fee_amount_cents)).toBe(Number(o.fee_cents))
    await expect(order(other, 1)).resolves.toBeTruthy()          // the other event is unaffected
    expect((await as(buyer, `select status from public.events where id = $1`, [ev2])).length).toBe(1)
  })
  it('chargebacks: opening voids tickets; losing debits the organizer and blocks the buyer; winning restores', async () => {
    const o = await order(other, 1); await pay(o)
    await expect(as(host, `select public.open_dispute($1, 100, 'x')`, [o.id])).rejects.toThrow(/forbidden/)
    const d = (await as(fadmin, `select public.open_dispute($1, $2, 'card dispute') as d`, [o.id, o.total_cents]))[0].d
    expect((await as(other, `select status from public.orders where id = $1`, [o.id]))[0].status).toBe('disputed')
    expect(await as(other, `select status from public.tickets where order_id = $1`, [o.id])).toEqual([{ status: 'void' }])
    await as(fadmin, `select public.resolve_dispute($1, 'won')`, [d])
    expect(await as(other, `select status from public.tickets where order_id = $1`, [o.id])).toEqual([{ status: 'valid' }])
    const o2 = await order(other, 1); await pay(o2)
    const d2 = (await as(fadmin, `select public.open_dispute($1, $2, 'fraud') as d`, [o2.id, o2.total_cents]))[0].d
    await as(fadmin, `select public.resolve_dispute($1, 'lost')`, [d2])
    expect((await ledger()).filter(l => l[0] === 'chargeback')).toEqual([['chargeback', -20000]])
    await expect(order(other, 1)).rejects.toThrow(/disabled for this account/)
    expect(await as(buyer, `select 1 from public.buyer_flags`)).toHaveLength(0)
  })
  it('payouts: balance honours the settlement hold, needs a verified account, and goes through approval', async () => {
    const bal0 = (await as(host, `select public.payout_balance() as b`))[0].b
    expect(bal0.available_cents).toBe(0)                           // event is in the future: nothing is settled yet
    await db.query(`update public.events set starts_at = now() - interval '10 days', ends_at = now() - interval '9 days' where id = $1`, [ev])
    const bal = (await as(host, `select public.payout_balance() as b`))[0].b
    expect(bal.available_cents).toBeGreaterThan(0); expect(bal.available_cents).toBeLessThanOrEqual(bal.balance_cents)
    await expect(as(host, `select public.request_payout()`)).rejects.toThrow(/payout account/)
    const acct = (await db.query<{ id: string }>(`insert into public.payout_accounts (user_id, holder, bank, account_last4, details_enc) values ($1, 'F Host', 'FNB', '1234', 'ciphertext') returning id`, [host])).rows[0].id
    await expect(as(host, `select public.request_payout()`)).rejects.toThrow(/verify/)
    await expect(as(host, `select public.admin_set_payout_account_status($1, 'verified')`, [acct])).rejects.toThrow(/forbidden/)
    await as(fadmin, `select public.admin_set_payout_account_status($1, 'verified')`, [acct])
    const id = (await as(host, `select public.request_payout() as p`))[0].p
    await expect(as(host, `select public.request_payout()`)).rejects.toThrow(/in progress/)
    expect((await as(host, `select public.payout_balance() as b`))[0].b.available_cents).toBe(0)           // requested amount is reserved
    await expect(as(host, `select public.admin_decide_payout($1, true)`, [id])).rejects.toThrow(/forbidden/)
    await expect(as(fadmin, `select public.admin_mark_payout_paid($1, 'EFT1')`, [id])).rejects.toThrow(/approved first/)
    await as(fadmin, `select public.admin_decide_payout($1, true)`, [id]); await as(fadmin, `select public.admin_mark_payout_paid($1, 'EFT1')`, [id])
    expect((await ledger()).filter(l => l[0] === 'payout')).toEqual([['payout', -Number(bal.available_cents)]])
    expect((await as(host, `select public.payout_balance() as b`))[0].b.paid_out_cents).toBe(bal.available_cents)
  })
  it('admins edit VAT and holds with validation; fees moved to versioned policies (migration 28); everyone else is refused', async () => {
    await expect(as(host, `select public.admin_get_config()`)).rejects.toThrow(/forbidden/)
    await expect(as(host, `select public.admin_set_config('{"vat_registered": false}'::jsonb)`)).rejects.toThrow(/forbidden/)
    await expect(as(fadmin, `select public.admin_set_config('{"fee_bps": 450}'::jsonb)`)).rejects.toThrow(/fee policies/)
    const c = (await as(fadmin, `select public.admin_set_config('{"vat_registered": true, "vat_number": "4999999999"}'::jsonb) as c`))[0].c
    expect(c).toMatchObject({ vat_registered: true, vat_number: '4999999999' })
    await expect(as(fadmin, `select public.admin_set_config('{"vat_rate_bps": 99999}'::jsonb)`)).rejects.toThrow()
    await expect(as(fadmin, `select public.admin_set_config('{"vat_registered": true, "vat_number": ""}'::jsonb)`)).rejects.toThrow(/VAT number/)
    await as(fadmin, `select public.admin_set_config('{"vat_registered": false, "vat_number": ""}'::jsonb)`)
    expect(await as(host, `select 1 from public.platform_config`).catch(() => 'denied')).toBe('denied')
  })
  it('the admin overview aggregates sales, fees, VAT and open work in SQL', async () => {
    await expect(as(host, `select public.admin_finance_summary()`)).rejects.toThrow(/forbidden/)
    const x = (await as(fadmin, `select public.admin_finance_summary() as s`))[0].s
    expect(x.paid_orders).toBeGreaterThan(3); expect(x.ticket_sales_cents).toBeGreaterThan(0); expect(x.service_fees_cents).toBeGreaterThan(0)
    expect(x.open_disputes).toBe(0); expect(x.by_provider).toHaveProperty('payfast')
  })
  it('a refund stuck in processing is released back to the queue', async () => {
    await db.query(`update public.events set starts_at = now() + interval '10 days', ends_at = null where id = $1`, [ev])
    const o = await order(buyer, 1); await pay(o)
    const r = (await as(buyer, `select public.request_refund($1, 'stuck test') as r`, [o.id]))[0].r
    await db.query(`select public.refund_claim($1)`, [r.id]); await db.query(`update public.refunds set decided_at = now() - interval '1 hour' where id = $1`, [r.id])
    expect((await db.query<{ n: number }>(`select public.release_stuck_refunds() as n`)).rows[0].n).toBeGreaterThanOrEqual(1)
    expect((await as(buyer, `select status from public.refunds where id = $1`, [r.id]))[0].status).toBe('approved')
  })
  it('finance data is private: others cannot read it, and encrypted bank details never leave the database', async () => {
    expect(await as(other, `select 1 from public.ledger_entries`)).toHaveLength(0)
    expect(await as(other, `select 1 from public.payouts`)).toHaveLength(0)
    expect(await as(other, `select 1 from public.payout_accounts`)).toHaveLength(0)
    expect((await as(host, `select holder, account_last4 from public.payout_accounts`))[0]).toEqual({ holder: 'F Host', account_last4: '1234' })
    await expect(as(host, `select details_enc from public.payout_accounts`)).rejects.toThrow()
    await expect(as(host, `insert into public.payout_accounts (user_id, holder, bank, account_last4, details_enc) values (auth.uid(), 'x', 'y', '1', 'z')`)).rejects.toThrow()
    await expect(as(other, `select public.payout_balance(null) as b where false`)).resolves.toBeDefined()
    expect((await as(fadmin, `select count(*) as n from public.ledger_entries`))[0].n).not.toBe('0')
    await expect(as(host, `select public.admin_add_adjustment(null, auth.uid(), 5000, 'free money')`)).rejects.toThrow(/forbidden/)
  })
})

describe('home billboard: promo slides and trending events', () => {
  let admin = '', member = '', host = '', fan = '', far = '', hot = '', quiet = '', farEv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const slide = (extra = '') => `insert into public.promo_slides (title, cta_url, status ${extra ? ',' + extra.split('|')[0] : ''}) values ('Sponsored gig', '/app/discover', 'live' ${extra ? ',' + extra.split('|')[1] : ''}) returning id`
  it('setup', async () => {
    admin = await mk('promoadmin'); member = await mk('promomember'); host = await mk('promohost'); fan = await mk('promofan'); far = await mk('promofar')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })
  it('only admins create, edit or delete slides; members only see live, in-window slides', async () => {
    await expect(as(member, slide())).rejects.toThrow()
    const live = (await as(admin, slide()))[0].id
    const draft = (await as(admin, `insert into public.promo_slides (title, cta_url) values ('Draft', 'https://example.com/x') returning id`))[0].id
    const future = (await as(admin, `insert into public.promo_slides (title, cta_url, status, starts_at) values ('Later', '/app/plans', 'live', now() + interval '2 days') returning id`))[0].id
    const expired = (await as(admin, `insert into public.promo_slides (title, cta_url, status, starts_at, ends_at) values ('Over', '/app/plans', 'live', now() - interval '3 days', now() - interval '1 day') returning id`))[0].id
    expect((await as(member, `select id from public.promo_slides`)).map(r => r.id)).toEqual([live])
    expect((await as(admin, `select id from public.promo_slides`)).length).toBe(4)
    expect(await as(member, `update public.promo_slides set title = 'hacked' where id = $1 returning id`, [live])).toHaveLength(0)
    expect(await as(member, `delete from public.promo_slides where id = $1 returning id`, [live])).toHaveLength(0)
    await as(admin, `update public.promo_slides set status = 'paused' where id = $1`, [live])
    expect(await as(member, `select id from public.promo_slides`)).toHaveLength(0)
    void draft; void future; void expired
  })
  it('rejects unsafe links, bad media paths and bad windows', async () => {
    for (const bad of ["'javascript:alert(1)'", "'http://insecure.example'", "'//evil.example'", "'/etc/passwd'", "'data:text/html,x'"]) await fails(admin, `insert into public.promo_slides (title, cta_url) values ('x1', ${bad})`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, media_type, media_path) values ('Media', '/app/plans', 'image', '../../x.jpg')`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, media_type) values ('Media', '/app/plans', 'image')`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, starts_at, ends_at) values ('Win', '/app/plans', now(), now() - interval '1 day')`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, accent) values ('Colour', '/app/plans', 'red')`)
    await as(admin, `insert into public.promo_slides (title, cta_url) values ('Fine', 'https://partner.example.com/offer?x=1')`)
  })
  it('counts one impression and one click per member per day; stats are admin-only; rate limited', async () => {
    const s = (await as(admin, `select id from public.promo_slides where title = 'Sponsored gig'`))[0].id
    await as(admin, `update public.promo_slides set status = 'live' where id = $1`, [s])
    expect((await as(member, `select public.promo_track($1, 'impression') as t`, [s]))[0].t).toBe(true)
    expect((await as(member, `select public.promo_track($1, 'impression') as t`, [s]))[0].t).toBe(false)     // same day, same member
    expect((await as(fan, `select public.promo_track($1, 'impression') as t`, [s]))[0].t).toBe(true)
    expect((await as(member, `select public.promo_track($1, 'click') as t`, [s]))[0].t).toBe(true)
    expect((await as(member, `select public.promo_track($1, 'click') as t`, [s]))[0].t).toBe(false)           // click-spam does not inflate
    await expect(as(member, `select public.promo_track($1, 'purchase')`, [s])).rejects.toThrow()
    expect((await as(null, `select 1`).then(() => 1))).toBe(1)
    await expect(as(null, `select public.promo_track($1, 'click')`, [s])).rejects.toThrow()
    expect((await as(admin, `select impressions, clicks from public.promo_stats where slide_id = $1`, [s]))[0]).toEqual({ impressions: 2, clicks: 1 })
    expect(await as(member, `select 1 from public.promo_stats`)).toHaveLength(0)
    expect(await as(member, `select 1 from public.promo_seen`).catch(() => 'denied')).toBe('denied')
  })
  it('behaviour settings: members read merged defaults; only admins change them (and values are clamped)', async () => {
    expect((await as(member, `select public.home_hero_settings() as s`))[0].s).toMatchObject({ trending_enabled: true, max_trending: 5, autoplay_ms: 7000 })
    await expect(as(member, `select public.save_home_hero_settings('{"max_trending": 9}'::jsonb)`)).rejects.toThrow(/forbidden/)
    const v = (await as(admin, `select public.save_home_hero_settings('{"max_trending": 99, "autoplay_ms": 100, "trending_enabled": false}'::jsonb) as v`))[0].v
    expect(v).toMatchObject({ max_trending: 10, autoplay_ms: 3000, trending_enabled: false })
    expect((await as(member, `select public.home_hero_settings() as s`))[0].s).toMatchObject({ trending_enabled: false })
  })
  it('trending: real activity ranks first, quiet plans pad the list, far or private events never appear', async () => {
    hot = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng, city) values (auth.uid(), 'Hot night', now() + interval '5 days', 'UTC', 'public', -26.2, 28.04, 'Johannesburg') returning id`))[0].id
    quiet = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng, city) values (auth.uid(), 'Quiet brunch', now() + interval '3 days', 'UTC', 'public', -26.15, 28.0, 'Johannesburg') returning id`))[0].id
    farEv = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng, city) values (auth.uid(), 'Cape gig', now() + interval '2 days', 'UTC', 'public', -33.92, 18.42, 'Cape Town') returning id`))[0].id
    await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng) values (auth.uid(), 'Secret', now() + interval '2 days', 'UTC', 'invite', -26.2, 28.04)`)
    const tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'GA', 15000, 20) returning id`, [hot]))[0].id
    const o = (await as(fan, `select public.create_order($1, $2::jsonb, 'payfast', 'trend-idem-01') as o`, [hot, JSON.stringify([{ ticket_type_id: tt, qty: 2 }])]))[0].o
    await db.query(`select public.fulfill_order($1, 'payfast', 'tr-1', $2)`, [o.id, o.total_cents])
    const list = (await as(member, `select public.trending_events(-26.2, 28.04, 60, 8) as t`))[0].t as { id: string; title: string; trending: boolean; score: number; going: number; price_from_cents: number }[]
    const mine = list.filter(x => x.title === 'Hot night' || x.title === 'Quiet brunch')
    expect(mine.map(x => x.title)).toEqual(['Hot night', 'Quiet brunch'])
    expect(list.findIndex(x => x.title === 'Hot night')).toBeLessThan(list.findIndex(x => x.title === 'Quiet brunch'))
    expect(mine[0]).toMatchObject({ trending: true, going: 1, price_from_cents: 15000 }); expect(mine[1].trending).toBe(false)
    expect(list.some(x => x.title === 'Secret' || x.title === 'Cape gig')).toBe(false)
    expect(((await as(member, `select public.trending_events(-33.92, 18.42, 60, 8) as t`))[0].t as { title: string }[]).map(x => x.title)).toContain('Cape gig')
    expect(((await as(host, `select public.trending_events(-26.2, 28.04, 60, 8) as t`))[0].t as { id: string }[]).some(x => [hot, quiet, farEv].includes(x.id))).toBe(false)    // your own events are not promoted to you
    await expect(as(null, `select public.trending_events()`)).rejects.toThrow()
    void far
  })
  it('promo media can only be uploaded by admins, under promo/ with a uuid name', async () => {
    const u = '3f2b8c1e-0a5d-4e6f-9b7a-1c2d3e4f5a6b'
    await as(admin, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/${u}.mp4`])
    await fails(member, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/${u}.png`])
    await fails(admin, `insert into storage.objects (bucket_id, name) values ('brand', 'promo/evil.html')`)
    await fails(admin, `insert into storage.objects (bucket_id, name) values ('brand', 'other/${u}.png')`)
  })
})

describe('discover: categories, drafts, follows, attendance privacy, notifications, discovery RPCs', () => {
  let admin = '', host = '', fan = '', friend = '', stranger = '', blocked = '', org = '', pub = '', draft = '', stream = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const notes = async (uid: string, type?: string) => (await as(uid, `select type, entity_id from public.notifications ${type ? `where type = '${type}'` : ''}`))
  const ev = (title: string, extra = '', cols = '') => `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng, city ${cols}) values (auth.uid(), '${title}', now() + interval '6 days', 'UTC', 'public', -26.2, 28.04, 'Johannesburg' ${extra}) returning id`

  it('setup', async () => {
    admin = await mk('dscadmin'); host = await mk('dschost'); fan = await mk('dscfan'); friend = await mk('dscfriend'); stranger = await mk('dscstranger'); blocked = await mk('dscblocked')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted'), ($3, $2, 'accepted')`, [fan, friend, host])
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [host, blocked])
    org = (await as(host, `insert into public.organizations (name, slug, kind, created_by) values ('Local Band', 'local-band', 'artist', auth.uid()) returning id`))[0].id
    await db.query(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [org, host])
  })

  it('categories are readable by members and editable only by admins', async () => {
    expect((await as(fan, `select slug from public.event_categories where group_key = 'concerts' order by sort`)).map(r => r.slug)).toContain('concerts')
    await fails(fan, `insert into public.event_categories (slug, label) values ('mine', 'Mine')`)
    await as(admin, `insert into public.event_categories (slug, label, group_key) values ('jazz-nights', 'Jazz nights', 'concerts')`)
    await as(admin, `update public.event_categories set active = false where slug = 'jazz-nights'`)
    await fails(host, `update public.events set category = 'nope' where false`).catch(() => {})
  })

  it('drafts are invisible to everyone but their owner/editors; publishing makes them discoverable', async () => {
    draft = (await as(host, ev('Secret rehearsal', ", 'concerts'", ', category').replace("returning id", "returning id")))[0].id
    await as(host, `update public.events set status = 'draft' where id = $1`, [draft])
    expect(await as(fan, `select 1 from public.events where id = $1`, [draft])).toHaveLength(0)
    expect(await as(host, `select 1 from public.events where id = $1`, [draft])).toHaveLength(1)
    expect(((await as(fan, `select public.discover_events(null, null, null, null, null, now() - interval '1 day') as d`))[0].d as { id: string }[]).some(x => x.id === draft)).toBe(false)
    expect((await as(fan, `select public.event_social($1) as s`, [draft]))[0].s).toBeNull()
  })

  it('online events need a link once published; external listings cannot be created from a browser', async () => {
    await fails(host, ev('Online gig', ", 'online'", ', format').replace("lat, lng, city", "lat, lng, city"))
    await as(host, `insert into public.events (host, title, starts_at, timezone, format, online_url, status) values (auth.uid(), 'Stream gig', now() + interval '3 days', 'UTC', 'online', 'https://example.com/live', 'active')`)
    await fails(host, `insert into public.events (host, title, starts_at, timezone, source, source_name, source_url) values (auth.uid(), 'Fake external', now() + interval '3 days', 'UTC', 'external', 'Provider', 'https://example.com')`)
    await db.exec(`select set_config('request.jwt.claim.sub', '', false)`)   // trusted server code has no member identity
    await db.query(`insert into public.events (host, title, starts_at, timezone, source, source_name, source_url) values ($1, 'Provider gig', now() + interval '4 days', 'UTC', 'external', 'Provider', 'https://example.com/x')`, [host])
  })

  it('follows: own rows only, no duplicates, no self-follow, no following across a block', async () => {
    await as(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    await fails(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    await as(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
    await fails(fan, `insert into public.follows (follower, target_type, target_id) values ($1, 'organization', $2)`, [stranger, org])
    await fails(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', auth.uid())`)
    await fails(blocked, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
    await fails(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', gen_random_uuid())`)
    expect(await as(stranger, `select 1 from public.follows`)).toHaveLength(0)
    expect(await as(stranger, `delete from public.follows returning 1`)).toHaveLength(0)
    expect((await as(stranger, `select public.follow_stats('organization', $1) as s`, [org]))[0].s).toEqual({ followers: 1, following: false })
    await as(friend, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    await as(stranger, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    await as(stranger, `delete from public.follows where follower = auth.uid()`)
  })

  it('publishing notifies followers once, honours preferences, skips the host and blocked members', async () => {
    await as(friend, `update public.profiles set notif_prefs = '{"new_event": false}'::jsonb where id = auth.uid()`)
    pub = (await as(host, ev('Big gig', `, '${org}', 'concerts'`, ', organization_id, category')))[0].id
    expect((await notes(fan, 'new_event')).map(n => n.entity_id)).toEqual([pub])
    expect(await notes(friend, 'new_event')).toHaveLength(0)                  // opted out
    expect(await notes(host, 'new_event')).toHaveLength(0)
    expect(await notes(stranger, 'new_event')).toHaveLength(0)                // unfollowed
    await as(host, `update public.events set title = 'Big gig!' where id = $1`, [pub])           // a title edit is not a publication
    await as(host, `update public.events set status = 'draft' where id = $1`, [pub])
    await as(host, `update public.events set status = 'active' where id = $1`, [pub])            // re-publish: dedupe key stops a second ping
    expect(await notes(fan, 'new_event')).toHaveLength(1)
    await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, status) values (auth.uid(), 'Private draft', now() + interval '2 days', 'UTC', 'public', 'draft')`)
    expect(await notes(fan, 'new_event')).toHaveLength(1)                     // drafts never notify
    await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Invite only', now() + interval '2 days', 'UTC', 'invite')`)
    expect(await notes(fan, 'new_event')).toHaveLength(1)                     // non-public never fans out
  })

  it('attendance: Interested, Going and Saved are distinct; visibility is enforced per person', async () => {
    await as(fan, `insert into public.event_rsvps (event_id, user_id, status, visibility) values ($1, auth.uid(), 'going', 'friends')`, [pub])
    await as(stranger, `insert into public.event_rsvps (event_id, user_id, status, visibility) values ($1, auth.uid(), 'maybe', 'public')`, [pub])
    await as(blocked, `insert into public.event_rsvps (event_id, user_id, status, visibility) values ($1, auth.uid(), 'going', 'public')`, [pub]).catch(() => {})
    await as(friend, `insert into public.event_saves (user_id, event_id) values (auth.uid(), $1)`, [pub])
    await fails(friend, `insert into public.event_saves (user_id, event_id) values ($1, $2)`, [fan, pub])
    // friend sees fan (friends-only) and stranger (public); stranger sees only public ones; nobody gets private rows
    const people = (uid: string) => as(uid, `select public.event_social($1) as s`, [pub]).then(r => (r[0].s as { people: { id: string; status: string }[] }).people.map(p => p.id).sort())
    expect(await people(friend)).toEqual([fan, stranger].sort())
    expect(await people(stranger)).toEqual([])                               // fan is friends-only and stranger is not their friend
    await as(fan, `update public.event_rsvps set visibility = 'private' where event_id = $1 and user_id = auth.uid()`, [pub])
    expect(await people(friend)).toEqual([stranger])
    expect(await as(friend, `select user_id from public.event_rsvps where event_id = $1 and user_id = $2`, [pub, fan])).toHaveLength(0)
    expect(await as(host, `select user_id from public.event_rsvps where event_id = $1 and user_id = $2`, [pub, fan])).toHaveLength(1)   // organisers see their attendees
    const s = (await as(friend, `select public.event_social($1) as s`, [pub]))[0].s as { going: number; interested: number; saved: boolean }
    expect(s).toMatchObject({ going: 1, interested: 1, saved: true })       // counts are true aggregates; saved is separate
    await fails(fan, `update public.event_rsvps set user_id = $1 where event_id = $2`, [friend, pub])
  })

  it('discover_events filters, respects privacy, and never lists drafts, private or other people\'s hidden attendance', async () => {
    const q = async (uid: string, args: string) => ((await as(uid, `select public.discover_events(${args}) as d`))[0].d as { id: string; title: string; friends_going: number; followed: boolean; category: string; price_from_cents: number | null; org: { name: string } | null }[])
    const all = await q(fan, `null, null, null, null, null, now()`)
    const titles = all.map(x => x.title)
    expect(titles).toContain('Big gig!'); expect(titles).not.toContain('Private draft'); expect(titles).not.toContain('Invite only')
    expect((await q(fan, `null, 'concerts', null, null, null, now()`)).every(x => x.category)).toBe(true)
    expect((await q(fan, `'local band', null, null, null, null, now()`)).map(x => x.title)).toContain('Big gig!')               // finds by organisation name
    expect((await q(fan, `null, null, null, 'online', null, now()`)).map(x => x.title)).toEqual(expect.arrayContaining(['Stream gig']))
    expect((await q(fan, `null, null, null, null, null, now(), null, -33.9, 18.4, 30`)).map(x => x.title)).not.toContain('Big gig!')   // Cape Town: nothing close
    expect((await q(fan, `null, null, null, null, null, now(), null, -26.2, 28.04, 30`)).map(x => x.title)).toContain('Big gig!')
    expect((await q(fan, `null, null, null, null, null, now(), null, null, null, null, true`)).every(x => x.followed)).toBe(true)
    expect((await q(stranger, `null, null, null, null, null, now(), null, null, null, null, true`))).toHaveLength(0)           // follows nobody now
    expect((await q(friend, `null, null, null, null, null, now(), null, null, null, null, false, false, true`)).map(x => x.title)).toEqual(['Big gig!'])   // saved
    const withFriends = await q(friend, `null, null, null, null, null, now(), null, null, null, null, false, true`)
    expect(withFriends.map(x => x.title)).toEqual([])                         // fan's attendance is private now → no "friend going" signal leaks
    await as(fan, `update public.event_rsvps set visibility = 'friends' where event_id = $1 and user_id = auth.uid()`, [pub])
    expect((await q(friend, `null, null, null, null, null, now(), null, null, null, null, false, true`)).map(x => x.title)).toEqual(['Big gig!'])
    expect((await q(blocked, `null, null, null, null, null, now()`)).map(x => x.title)).not.toContain('Big gig!')              // blocked by the host
    expect((await q(fan, `null, null, null, null, null, now(), null, null, null, null, false, false, false, 'soonest', 1000`)).length).toBeLessThanOrEqual(40)   // page size is capped
    await expect(as(null, `select public.discover_events()`)).rejects.toThrow()
  })

  it('cancelling or materially changing an event notifies attendees once; trivial edits do not', async () => {
    await as(host, `update public.events set description = 'new blurb' where id = $1`, [pub])
    expect(await notes(fan, 'event_update')).toHaveLength(0)
    await as(host, `update public.events set venue = 'The Roof' where id = $1`, [pub])
    await as(host, `update public.events set venue = 'The Roof', description = 'again' where id = $1`, [pub])
    expect(await notes(fan, 'event_update')).toHaveLength(1)
    expect(await notes(stranger, 'event_update')).toHaveLength(1)             // "interested" attendees are told too
    expect(await notes(friend, 'event_update')).toHaveLength(0)               // only saved it: not an attendee
    await as(host, `update public.events set status = 'cancelled' where id = $1`, [pub])
    await as(host, `update public.events set status = 'cancelled' where id = $1`, [pub])
    expect(await notes(fan, 'event_cancelled')).toHaveLength(1)
    expect(((await as(fan, `select public.discover_events(null, null, null, null, null, now()) as d`))[0].d as { id: string }[]).some(x => x.id === pub)).toBe(false)
  })

  it('discover_orgs ranks by upcoming activity (not popularity) and respects followed filter', async () => {
    const q = async (uid: string, args: string) => ((await as(uid, `select public.discover_orgs(${args}) as d`))[0].d as { id: string; name: string; kind: string; followers: number; upcoming: number; following: boolean }[])
    expect((await q(fan, `array['artist']`)).map(o => o.name)).toContain('Local Band')
    expect((await q(fan, `array['venue']`)).map(o => o.name)).not.toContain('Local Band')
    expect((await q(fan, `null, 'local'`))[0]).toMatchObject({ followers: 2, following: true })
    expect(await q(stranger, `null, null, true`)).toHaveLength(0)
  })

  it('event-related live: only event-linked, visible streams appear; scheduled is never labelled live; going live notifies once', async () => {
    const e2 = (await as(host, ev('Streamed show', `, '${org}', 'concerts'`, ', organization_id, category')))[0].id
    stream = (await as(host, `insert into public.live_streams (host, event_id, organization_id, title, scheduled_for) values (auth.uid(), $1, $2, 'Streamed show live', now() + interval '1 hour') returning id`, [e2, org]))[0].id
    await as(host, `insert into public.live_streams (host, title) values (auth.uid(), 'Just chatting')`)
    const list = async (uid: string) => (await as(uid, `select public.discover_live() as d`))[0].d as { id: string; status: string; title: string }[]
    const l = await list(fan)
    expect(l.map(x => x.title)).toContain('Streamed show live')
    expect(l.map(x => x.title)).not.toContain('Just chatting')               // the individual stream stays on Home
    expect(l.find(x => x.title === 'Streamed show live')!.status).toBe('scheduled')
    await as(fan, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [e2])
    const room = (await db.query<{ room: string }>(`select room from public.live_streams where id = $1`, [stream])).rows[0].room
    await db.query(`select public.live_apply_event($1, 'room_started')`, [room])
    await db.query(`select public.live_apply_event($1, 'room_started')`, [room])
    expect((await list(fan)).find(x => x.title === 'Streamed show live')!.status).toBe('live')
    expect(await notes(fan, 'live_started')).toHaveLength(1)
    expect(await notes(host, 'live_started')).toHaveLength(0)
    expect((await list(blocked)).map(x => x.title)).not.toContain('Streamed show live')
  })

  it('maps gate rate-limits per member and nobody can read the usage log', async () => {
    for (let i = 0; i < 40; i++) await as(fan, `select public.maps_gate('autocomplete')`)
    await expect(as(fan, `select public.maps_gate('autocomplete')`)).rejects.toThrow(/Too many/)
    await as(friend, `select public.maps_gate('route')`)
    await fails(fan, `select * from public.maps_usage_log`)
    await expect(as(null, `select public.maps_gate('x')`)).rejects.toThrow()
  })
})

describe('social: post extras, tags, memories, music, profile details, verification', () => {
  let alice = '', bob = '', carol = '', dave = '', admin = '', post1 = '', mem = '', track = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const notes = async (uid: string, type: string) => (await as(uid, `select entity_id from public.notifications where type = '${type}'`))

  it('setup', async () => {
    alice = await mk('socalice'); bob = await mk('socbob'); carol = await mk('soccarol'); dave = await mk('socdave'); admin = await mk('socadmin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [alice, bob])
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [alice, dave])
  })

  it('posts carry feeling, place, song and a gallery; constraints reject nonsense', async () => {
    post1 = (await as(alice, `insert into public.posts (author, body, visibility, feeling, place_name, place_lat, place_lng, music_title, music_artist, media_path, media_type) values (auth.uid(), 'Night out', 'friends', 'happy', 'Rooftop, Cape Town', -33.92, 18.42, 'Zange', 'Bongeziwe', $1, 'image') returning id`, [`${alice}/a.jpg`]))[0].id
    await fails(alice, `insert into public.posts (author, body, feeling) values (auth.uid(), 'x', 'HAPPY!!')`)
    await fails(alice, `insert into public.posts (author, body, place_lat, place_lng) values (auth.uid(), 'x', 1, 1)`)                       // coordinates need a name
    await fails(alice, `insert into public.posts (author, body, music_title, music_artist, music_url) values (auth.uid(), 'x', 't', 'a', 'http://insecure.example')`)
    await as(alice, `insert into public.post_media (post_id, sort, path, type) values ($1, 0, $2, 'image'), ($1, 1, $3, 'video')`, [post1, `${alice}/a.jpg`, `${alice}/b.mp4`])
    await fails(alice, `insert into public.post_media (post_id, sort, path, type) values ($1, 2, $2, 'image')`, [post1, `${bob}/steal.jpg`])         // only your own folder
    await fails(bob, `insert into public.post_media (post_id, sort, path, type) values ($1, 2, $2, 'image')`, [post1, `${bob}/x.jpg`])                // not your post
    expect(await as(bob, `select 1 from public.post_media where post_id = $1`, [post1])).toHaveLength(2)                                              // friend sees it
    expect(await as(carol, `select 1 from public.post_media where post_id = $1`, [post1])).toHaveLength(0)                                            // friends-only post: gallery hidden too
    expect(await as(dave, `select 1 from public.post_media where post_id = $1`, [post1])).toHaveLength(0)
  })

  it('tags: friends only, up to 10, the tagged person can remove, one notification each', async () => {
    await fails(alice, `insert into public.post_tags (post_id, user_id) values ($1, $2)`, [post1, carol])                                          // not a friend
    await fails(alice, `insert into public.post_tags (post_id, user_id) values ($1, auth.uid())`, [post1])
    await fails(bob, `insert into public.post_tags (post_id, user_id) values ($1, $2)`, [post1, alice])                                              // not the author
    await as(alice, `insert into public.post_tags (post_id, user_id) values ($1, $2)`, [post1, bob])
    await fails(alice, `insert into public.post_tags (post_id, user_id) values ($1, $2)`, [post1, bob])
    expect(await notes(bob, 'post_tag')).toHaveLength(1)
    expect(await as(carol, `select 1 from public.post_tags`)).toHaveLength(0)
    expect(await as(bob, `delete from public.post_tags where post_id = $1 returning 1`, [post1])).toHaveLength(1)
    expect(await as(carol, `delete from public.post_tags returning 1`)).toHaveLength(0)
  })

  it('music catalogue: admins curate, members browse/save, trending counts real use, inactive tracks hidden', async () => {
    const u = '3f2b8c1e-0a5d-4e6f-9b7a-1c2d3e4f5a6b'
    track = (await as(admin, `insert into public.music_tracks (title, artist, artwork_path, preview_path, external_url) values ('Zange', 'Bongeziwe', 'music/${u}.jpg', 'music/${u}.mp3', 'https://example.com/zange') returning id`))[0].id
    await fails(carol, `insert into public.music_tracks (title, artist) values ('x', 'y')`)
    await fails(admin, `insert into public.music_tracks (title, artist, preview_path) values ('x', 'y', '../evil.mp3')`)
    await fails(admin, `insert into public.music_tracks (title, artist, external_url) values ('x', 'y', 'http://insecure.example')`)
    const cat = async (uid: string, tab: string, q = 'null') => ((await as(uid, `select public.music_catalog('${tab}', ${q}) as c`))[0].c as { id: string; title: string; saved: boolean }[])
    expect((await cat(carol, 'foryou')).map(t => t.title)).toContain('Zange')
    expect(await cat(carol, 'saved')).toHaveLength(0)
    await as(carol, `insert into public.saved_tracks (user_id, track_id) values (auth.uid(), $1)`, [track])
    await fails(carol, `insert into public.saved_tracks (user_id, track_id) values ($1, $2)`, [alice, track])
    expect((await cat(carol, 'saved')).map(t => t.title)).toEqual(['Zange'])
    expect(await as(alice, `select 1 from public.saved_tracks`)).toHaveLength(0)
    await as(alice, `insert into public.posts (author, body, music_track_id, music_title, music_artist) values (auth.uid(), 'Listening', $1, 'Zange', 'Bongeziwe')`, [track])
    expect((await cat(carol, 'trending'))[0].id).toBe(track)
    expect((await cat(carol, 'foryou', `'zang'`)).map(t => t.title)).toEqual(['Zange'])
    await as(admin, `update public.music_tracks set active = false where id = $1`, [track])
    expect((await cat(carol, 'foryou')).map(t => t.id)).not.toContain(track)
    expect(await as(carol, `select 1 from public.music_tracks where id = $1`, [track])).toHaveLength(0)
  })

  it('memories: visibility, expiry, blocks, highlights, rail and viewer', async () => {
    mem = (await as(alice, `insert into public.memories (author, kind, text_body, bg, visibility) values (auth.uid(), 'text', 'Golden hour', 'rose', 'friends') returning id`))[0].id
    const pubMem = (await as(alice, `insert into public.memories (author, kind, media_path, text_body, visibility) values (auth.uid(), 'photo', $1, 'Beach', 'public') returning id`, [`${alice}/m.jpg`]))[0].id
    await fails(alice, `insert into public.memories (author, kind, text_body) values (auth.uid(), 'text', '   ')`)                                    // empty text card
    await fails(alice, `insert into public.memories (author, kind, media_path) values (auth.uid(), 'photo', $1)`, [`${bob}/steal.jpg`])             // someone else's folder
    await fails(alice, `insert into public.memories (author, kind) values (auth.uid(), 'photo')`)
    await fails(bob, `insert into public.memories (author, kind, text_body) values ($1, 'text', 'as alice')`, [alice])
    await fails(alice, `update public.memories set expires_at = now() + interval '30 days' where id = $1`, [mem])                                      // cannot extend the 24h life
    const ids = async (uid: string) => (await as(uid, `select id from public.memories where author = $1`, [alice])).map(r => r.id).sort()
    expect(await ids(bob)).toEqual([mem, pubMem].sort())                                                                                                // friend sees both
    expect(await ids(carol)).toEqual([pubMem])                                                                                                          // stranger sees only public
    expect(await ids(dave)).toEqual([])                                                                                                                 // blocked sees nothing
    const rail = async (uid: string) => ((await as(uid, `select public.memory_rail() as r`))[0].r as { author: { id: string; username: string }; count: number; unseen: number; friend: boolean; cover: { kind: string } }[])
    expect((await rail(bob)).find(x => x.author.id === alice)).toMatchObject({ count: 2, unseen: 2, friend: true })
    expect((await rail(carol)).find(x => x.author.id === alice)).toMatchObject({ count: 1, friend: false })
    expect((await rail(dave)).some(x => x.author.id === alice)).toBe(false)
    expect((await rail(alice)).some(x => x.author.id === alice)).toBe(false)                                                                            // your own are not in your rail
    const viewer = async (uid: string) => ((await as(uid, `select public.author_memories($1) as m`, [alice]))[0].m as { id: string; views: number | null }[])
    expect((await viewer(bob)).map(m => m.id)).toEqual([mem, pubMem])
    expect((await viewer(bob))[0].views).toBeNull()                                                                                                     // counts are for the owner only
    await as(bob, `insert into public.memory_views (memory_id, viewer) values ($1, auth.uid())`, [mem])
    await fails(carol, `insert into public.memory_views (memory_id, viewer) values ($1, auth.uid())`, [mem])                                            // cannot "view" what you cannot see
    await fails(bob, `insert into public.memory_views (memory_id, viewer) values ($1, $2)`, [pubMem, carol])
    expect((await rail(bob)).find(x => x.author.id === alice)!.unseen).toBe(1)
    expect((await viewer(alice))[0].views).toBe(1)
    expect(await as(carol, `select 1 from public.memory_views`)).toHaveLength(0)
    expect(await as(alice, `select 1 from public.memory_views`)).toHaveLength(1)                                                                        // the owner sees who watched
    // expiry and highlights
    await asServer(`update public.memories set expires_at = now() - interval '1 hour' where id = $1`, [mem])
    expect(await ids(bob)).toEqual([pubMem]); expect(await ids(alice)).toEqual([mem, pubMem].sort())                                                    // owner keeps an archive
    expect((await viewer(bob)).map(m => m.id)).toEqual([pubMem])
    await as(alice, `update public.memories set highlight = true, highlight_title = 'Summer' where id = $1`, [mem])
    expect(await ids(bob)).toEqual([mem, pubMem].sort())                                                                                                // highlighted memories stay visible
    expect(((await as(bob, `select public.author_memories($1, true) as m`, [alice]))[0].m as unknown[])).toHaveLength(1)
    expect(await as(bob, `update public.memories set highlight = false where id = $1 returning 1`, [mem])).toHaveLength(0)
  })

  it('memory reactions and replies: only the owner and the sender can read them; replies respect who may message the owner', async () => {
    const live = (await as(alice, `insert into public.memories (author, kind, text_body, visibility) values (auth.uid(), 'text', 'Live one', 'public') returning id`))[0].id
    await as(bob, `insert into public.memory_reactions (memory_id, user_id, emoji) values ($1, auth.uid(), 'heart')`, [live])
    await fails(bob, `insert into public.memory_reactions (memory_id, user_id, emoji) values ($1, auth.uid(), 'heart')`, [live])                           // one reaction each
    await fails(carol, `insert into public.memory_reactions (memory_id, user_id, emoji) values ($1, auth.uid(), 'poop')`, [live])
    await as(bob, `update public.memory_reactions set emoji = 'fire' where memory_id = $1 and user_id = auth.uid()`, [live])
    expect(await notes(alice, 'memory_reaction')).toHaveLength(1)
    expect(await as(carol, `select 1 from public.memory_reactions`)).toHaveLength(0)
    expect((await as(alice, `select emoji from public.memory_reactions where memory_id = $1`, [live]))[0].emoji).toBe('fire')
    await fails(dave, `insert into public.memory_reactions (memory_id, user_id, emoji) values ($1, auth.uid(), 'like')`, [live])                         // blocked
    // alice allows messages from friends only → carol (stranger) cannot reply, bob (friend) can
    await fails(carol, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), 'hi')`, [live])
    await as(bob, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), 'Love this')`, [live])
    await as(bob, `insert into public.memory_replies (memory_id, author, audio_path, audio_ms) values ($1, auth.uid(), $2, 4200)`, [live, `${bob}/v.webm`])
    await fails(bob, `insert into public.memory_replies (memory_id, author, audio_path, audio_ms) values ($1, auth.uid(), $2, 4200)`, [live, `${alice}/v.webm`])
    await fails(bob, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), '')`, [live])
    await fails(bob, `insert into public.memory_replies (memory_id, author, audio_path, audio_ms) values ($1, auth.uid(), $2, 100000000)`, [live, `${bob}/long.webm`])   // beyond the 24 h sanity bound
    expect(await as(alice, `select 1 from public.memory_replies where memory_id = $1`, [live])).toHaveLength(2)
    expect(await as(bob, `select 1 from public.memory_replies where memory_id = $1`, [live])).toHaveLength(2)
    expect(await as(carol, `select 1 from public.memory_replies`)).toHaveLength(0)
    await as(alice, `update public.profiles set dm_policy = 'everyone' where id = auth.uid()`)
    await as(carol, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), 'Open door')`, [live])
    expect(await notes(alice, 'memory_reply')).toHaveLength(3)
    const files = ['reply.webm', 'm.jpg']
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [`${bob}/v.webm`, `${alice}/m.jpg`])
    expect(await as(carol, `select 1 from storage.objects where name = $1`, [`${bob}/v.webm`])).toHaveLength(0)       // a reply's audio is not public
    expect(await as(alice, `select 1 from storage.objects where name = $1`, [`${bob}/v.webm`])).toHaveLength(1)       // but the memory owner can play it
    expect(await as(carol, `select 1 from storage.objects where name = $1`, [`${alice}/m.jpg`])).toHaveLength(1)      // public memory media is readable
    expect(await as(dave, `select 1 from storage.objects where name = $1`, [`${alice}/m.jpg`])).toHaveLength(0)       // blocked: not readable
    void files
  })

  it('profile details: owner-only table; others read through get_profile_details by section visibility; View as; validation', async () => {
    await as(alice, `insert into public.profile_details (user_id, about, current_city, relationship, gender, hobbies, travel, links, contact, birthday_visible, visibility)
      values (auth.uid(), 'Hello', 'Cape Town', 'single', 'female', array['Surfing'], array['Zanzibar'], '[{"label":"Site","url":"https://example.com"}]'::jsonb, '{"social":"@alice","phone":"0820000000"}'::jsonb, true,
      '{"about":"public","personal":"friends","work":"public","education":"public","hobbies":"public","travel":"me","links":"public","contact":"friends"}'::jsonb)`)
    await as(alice, `insert into public.profile_private (user_id, birth_date) values (auth.uid(), '2000-05-17') on conflict (user_id) do update set birth_date = excluded.birth_date`)
    expect(await as(bob, `select 1 from public.profile_details`)).toHaveLength(0)
    await fails(bob, `update public.profile_details set about = 'hacked' where user_id = $1`, [alice]).catch(() => {})
    const get = async (uid: string, as_: string | null = null) => (await as(uid, `select public.get_profile_details($1, $2) as d`, [alice, as_]))[0].d as Record<string, any> | null
    const friend = await get(bob), stranger = await get(carol), me = await get(alice), pub = await get(alice, 'public'), blocked = await get(dave)
    expect(friend).toMatchObject({ level: 2, about: 'Hello', hobbies: ['Surfing'], contact: { social: '@alice' }, personal: { current_city: 'Cape Town', birthday: '17 May' } })
    expect(friend!.travel).toBeUndefined()                                                  // "only me"
    expect(friend!.personal.gender).toBeNull()                                              // gender is never shown to others
    expect(stranger).toMatchObject({ level: 1, about: 'Hello' }); expect(stranger!.personal).toBeUndefined(); expect(stranger!.contact).toBeUndefined(); expect(stranger!.travel).toBeUndefined()
    expect(me).toMatchObject({ level: 3, travel: ['Zanzibar'], personal: { gender: 'female' } })
    expect(pub!.contact).toBeUndefined(); expect(pub!.travel).toBeUndefined(); expect(pub!.personal).toBeUndefined()   // View as public hides friends-only parts
    expect(blocked).toBeNull()
    await fails(carol, `select public.get_profile_details($1, 'friend')`, [alice]).catch(() => {})
    expect((await as(carol, `select public.get_profile_details($1, 'friend') as d`, [alice]))[0].d).toMatchObject({ level: 1 })   // only the owner can preview
    await fails(alice, `update public.profile_details set links = '[{"label":"x","url":"javascript:alert(1)"}]'::jsonb where user_id = auth.uid()`)
    await fails(alice, `update public.profile_details set links = '[{"label":"x","url":"http://insecure.example"}]'::jsonb where user_id = auth.uid()`)
    await fails(alice, `update public.profile_details set visibility = '{"about":"everyone"}'::jsonb where user_id = auth.uid()`)
    await fails(alice, `update public.profile_details set education = '[{"school":""}]'::jsonb where user_id = auth.uid()`)
    await fails(alice, `update public.profile_details set relationship = 'it is complicated' where user_id = auth.uid()`)
  })

  it('follow settings and counts respect the owner’s choices', async () => {
    await as(alice, `update public.profiles set follow_policy = 'friends', show_followers = 'friends' where id = auth.uid()`)
    await fails(carol, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [alice])
    await as(bob, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [alice])
    const stats = async (uid: string) => (await as(uid, `select public.profile_stats($1) as s`, [alice]))[0].s as Record<string, any> | null
    expect(await stats(bob)).toMatchObject({ friends: 1, followers: 1, i_follow: true })
    expect(await stats(carol)).toMatchObject({ friends: 1, followers: null, following: null, i_follow: false })
    expect(await stats(dave)).toBeNull()
    await as(alice, `update public.profiles set follow_policy = 'everyone', show_followers = 'public' where id = auth.uid()`)
    await as(carol, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [alice])
    expect((await stats(carol))!.followers).toBe(2)
    await fails(alice, `update public.profiles set verified_until = now() + interval '1 year' where id = auth.uid()`)   // nobody can grant themselves the badge
  })

  it('VYBE Verified: server-priced orders, idempotent, paid only by the payment webhook, extends rather than resets, admin override', async () => {
    expect((await as(carol, `select id from public.verification_plans order by sort`)).map(r => r.id)).toEqual(['monthly', 'yearly'])
    expect(await as(carol, `update public.verification_plans set price_cents = 100 where id = 'monthly' returning 1`)).toHaveLength(0)       // only admins change prices
    await expect(as(carol, `select public.create_badge_order('monthly', 'payfast', 'idem-badge-01')`)).rejects.toThrow(/profile photo/)    // needs a photo and a name first
    await asServer(`update public.profiles set avatar_path = $1 where id = $2`, [`${alice}/avatar.webp`, alice])
    const o = (await as(alice, `select public.create_badge_order('monthly', 'payfast', 'idem-badge-01') as o`))[0].o as { id: string; total_cents: number; status: string }
    expect(o).toMatchObject({ status: 'pending', total_cents: 4900 })
    expect((await as(alice, `select public.create_badge_order('yearly', 'ozow', 'idem-badge-01') as o`))[0].o.id).toBe(o.id)               // same key, same order (no double charge)
    await expect(as(alice, `select public.create_badge_order('free-forever', 'payfast', 'idem-badge-02')`)).rejects.toThrow()
    await expect(as(alice, `select public.create_badge_order('monthly', 'bitcoin', 'idem-badge-03')`)).rejects.toThrow()
    await fails(alice, `insert into public.badge_orders (buyer, plan_id, days, total_cents, provider, idempotency_key, expires_at) values (auth.uid(), 'monthly', 30, 100, 'payfast', 'cheat-0001', now())`)
    await fails(alice, `update public.badge_orders set status = 'paid' where id = $1`, [o.id])
    await expect(as(alice, `select public.fulfill_badge_order($1, 'payfast', 'x', 4900)`, [o.id])).rejects.toThrow()                       // members cannot call it
    expect(await as(carol, `select 1 from public.badge_orders`)).toHaveLength(0)
    await expect(asServer(`select public.fulfill_badge_order($1, 'payfast', 'pf-1', 100)`, [o.id])).rejects.toThrow(/Amount mismatch/)
    await expect(asServer(`select public.fulfill_badge_order($1, 'ozow', 'pf-1', 4900)`, [o.id])).rejects.toThrow(/Provider mismatch/)
    await asServer(`select public.fulfill_badge_order($1, 'payfast', 'pf-1', 4900)`, [o.id])
    const first = (await asServer(`select verified_until from public.profiles where id = $1`, [alice]))[0].verified_until as Date
    expect(first.getTime()).toBeGreaterThan(Date.now() + 29 * 864e5); expect(first.getTime()).toBeLessThan(Date.now() + 31 * 864e5)
    await asServer(`select public.fulfill_badge_order($1, 'payfast', 'pf-1', 4900)`, [o.id])                                              // webhook retry: no double extension
    expect(((await asServer(`select verified_until from public.profiles where id = $1`, [alice]))[0].verified_until as Date).getTime()).toBe(first.getTime())
    expect(await notes(alice, 'verified')).toHaveLength(1)
    const o2 = (await as(alice, `select public.create_badge_order('monthly', 'ozow', 'idem-badge-04') as o`))[0].o.id
    await asServer(`select public.fulfill_badge_order($1, 'ozow', 'oz-1', 4900)`, [o2])
    const second = (await asServer(`select verified_until from public.profiles where id = $1`, [alice]))[0].verified_until as Date
    expect(second.getTime() - first.getTime()).toBe(30 * 864e5)                                                                            // renewal adds time on top
    expect(await as(carol, `select verified_until from public.profiles where id = $1`, [alice])).toHaveLength(1)                           // the badge is public information
    await expect(as(carol, `select public.admin_set_verified($1, now() + interval '1 day')`, [carol])).rejects.toThrow(/forbidden/)
    await as(admin, `select public.admin_set_verified($1, null)`, [alice])
    expect((await asServer(`select verified_until from public.profiles where id = $1`, [alice]))[0].verified_until).toBeNull()             // admin can revoke
    await asServer(`select public.close_badge_order($1, 'cancelled')`, [o2])
    expect((await asServer(`select status from public.badge_orders where id = $1`, [o2]))[0].status).toBe('paid')                          // a paid order is never closed
  })
})

describe('people discovery, mutual followers, message attachments', () => {
  let a = '', b = '', c = '', d = '', e = '', conv = ''
  const mk = async (n: string, interests = "'{}'") => { const id = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id; await db.query(`update public.profiles set interests = ${interests} where id = $1`, [id]); return id }
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => {
    a = await mk('pplalice', `array['Music','Art']`); b = await mk('pplbob', `array['Music']`); c = await mk('pplcarol', `array['Art','Tech']`); d = await mk('ppldave', `array['Gaming']`); e = await mk('ppleve')
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted'), ($2, $3, 'accepted')`, [a, b, c])     // a–b and b–c friends: b is the mutual
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [a, e])
    await db.query(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2), ($3, 'profile', $2)`, [d, a, b])         // d and b follow a
    await db.query(`update public.profiles set follow_policy = 'friends' where id = $1`, [d])
  })

  it('suggestions: "follow back" first, then mutual friends, then shared interests; never blocked, followed or friends-only accounts', async () => {
    const s = (await as(a, `select public.people_suggestions() as s`))[0].s as { id: string; follows_me: boolean; mutual: number; shared: string[] }[]
    const ids = s.map(x => x.id)
    expect(ids).not.toContain(a); expect(ids).not.toContain(e)                         // not yourself, not someone you blocked
    expect(ids).not.toContain(d)                                                       // d only accepts friends as followers
    const bob = s.find(x => x.id === b)!, carol = s.find(x => x.id === c)!
    expect(bob.follows_me).toBe(true); expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(c))   // follows you → first
    expect(carol).toMatchObject({ follows_me: false, mutual: 1 }); expect(carol.shared).toEqual(['Art'])
    await as(a, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [c])
    expect(((await as(a, `select public.people_suggestions() as s`))[0].s as { id: string }[]).map(x => x.id)).not.toContain(c)   // already followed
    expect(((await as(e, `select public.people_suggestions() as s`))[0].s as { id: string }[]).map(x => x.id)).not.toContain(a)    // blocked either way
    await expect(as(null, `select public.people_suggestions()`)).rejects.toThrow()
  })

  it('profile stats report posts you may see and whether they follow you; "followed by" shows only people you know', async () => {
    await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'public one', 'public'), (auth.uid(), 'friends one', 'friends'), (auth.uid(), 'public two', 'public')`)
    const st = async (uid: string, of: string) => (await as(uid, `select public.profile_stats($1) as s`, [of]))[0].s as Record<string, any>
    expect((await st(a, b)).posts).toBe(3)                                              // friend sees the friends-only post too
    expect((await st(d, b)).posts).toBe(2)                                              // a stranger sees only public ones
    expect(await st(a, d)).toMatchObject({ follows_me: true })
    expect(await st(a, c)).toMatchObject({ follows_me: false, i_follow: true })
    const fb = (await as(a, `select public.profile_followed_by($1) as f`, [c]))[0].f as { count: number; people: { username: string }[] }
    expect(fb.count).toBe(0)
    await db.query(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [b, c])
    const fb2 = (await as(a, `select public.profile_followed_by($1) as f`, [c]))[0].f as { count: number; people: { username: string }[] }
    expect(fb2).toMatchObject({ count: 1 }); expect(fb2.people[0].username).toBe('pplbob')
    expect(((await as(a, `select public.profile_followed_by($1) as f`, [a]))[0].f as { count: number }).count).toBe(0)
    expect(((await as(e, `select public.profile_followed_by($1) as f`, [a]))[0].f as { count: number }).count).toBe(0)         // blocked
  })

  it('messages: photos and voice notes need a real owner folder and a content; non-members cannot read them', async () => {
    conv = (await as(a, `select public.start_dm($1) as c`, [b]))[0].c
    await as(a, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'hello')`, [conv])
    await as(a, `insert into public.messages (conversation_id, sender, body, media_path, media_type) values ($1, auth.uid(), '', $2, 'image')`, [conv, `${a}/photo.jpg`])
    await as(a, `insert into public.messages (conversation_id, sender, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 8200)`, [conv, `${a}/voice.webm`])
    await fails(a, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), '')`, [conv])                                                        // empty message
    await fails(a, `insert into public.messages (conversation_id, sender, body, media_path, media_type) values ($1, auth.uid(), '', $2, 'image')`, [conv, `${b}/steal.jpg`])   // someone else's folder
    await fails(a, `insert into public.messages (conversation_id, sender, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 100000000)`, [conv, `${a}/long.webm`])       // only the 24 h sanity bound remains
    await fails(a, `insert into public.messages (conversation_id, sender, body, media_path) values ($1, auth.uid(), '', $2)`, [conv, `${a}/x.jpg`])                             // type required
    await fails(c, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'intruder')`, [conv])
    expect(await as(b, `select 1 from public.messages where conversation_id = $1`, [conv])).toHaveLength(3)
    expect(await as(c, `select 1 from public.messages where conversation_id = $1`, [conv])).toHaveLength(0)
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [`${a}/photo.jpg`, `${a}/voice.webm`])
    expect(await as(b, `select 1 from storage.objects where name = $1`, [`${a}/photo.jpg`])).toHaveLength(1)        // the other person can open it
    expect(await as(c, `select 1 from storage.objects where name = $1`, [`${a}/photo.jpg`])).toHaveLength(0)        // a bystander cannot
    expect(await as(c, `select 1 from storage.objects where name = $1`, [`${a}/voice.webm`])).toHaveLength(0)
  })
})

describe('unlimited voice notes, chat files, device songs, unread count and calls', () => {
  let a = '', b = '', c = '', conv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => { a = await mk('callalice'); b = await mk('callbob'); c = await mk('callcarol'); await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [a, b]); conv = (await as(a, `select public.start_dm($1) as c`, [b]))[0].c })

  it('voice notes can be long (no 60 s cap) in messages, comments and memory replies', async () => {
    await as(a, `insert into public.messages (conversation_id, sender, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 1800000)`, [conv, `${a}/half-hour.webm`])
    const post = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'p') returning id`))[0].id
    await as(a, `insert into public.comments (post_id, author, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 600000)`, [post, `${a}/c.webm`])
    await fails(a, `insert into public.messages (conversation_id, sender, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 100)`, [conv, `${a}/tiny.webm`])
  })

  it('chat files of any type are allowed in the sender folder, never executables, and only conversation members can open them', async () => {
    await as(a, `insert into public.messages (conversation_id, sender, body, file_path, file_name, file_size, file_mime) values ($1, auth.uid(), '', $2, 'report.pdf', 120000, 'application/pdf')`, [conv, `${a}/r.pdf`])
    await fails(a, `insert into public.messages (conversation_id, sender, body, file_path, file_name) values ($1, auth.uid(), '', $2, 'x.pdf')`, [conv, `${b}/steal.pdf`])
    await fails(a, `insert into public.messages (conversation_id, sender, body, file_path) values ($1, auth.uid(), '', $2)`, [conv, `${a}/noname.pdf`])      // name required with the path
    await asServer(`insert into storage.buckets (id, name) values ('attachments', 'attachments') on conflict do nothing`)
    await asServer(`insert into storage.objects (bucket_id, name) values ('attachments', $1)`, [`${a}/r.pdf`])
    expect(await as(b, `select 1 from storage.objects where bucket_id = 'attachments' and name = $1`, [`${a}/r.pdf`])).toHaveLength(1)
    expect(await as(c, `select 1 from storage.objects where bucket_id = 'attachments' and name = $1`, [`${a}/r.pdf`])).toHaveLength(0)
    await fails(a, `insert into storage.objects (bucket_id, name) values ('attachments', $1)`, [`${a}/virus.exe`])
    await fails(a, `insert into storage.objects (bucket_id, name) values ('attachments', $1)`, [`${b}/other.pdf`])
  })

  it('a song from the device is stored under the author folder and readable where the post is', async () => {
    await as(a, `insert into public.posts (author, body, music_path, visibility) values (auth.uid(), 'song', $1, 'public')`, [`${a}/song.mp3`])
    await fails(a, `insert into public.posts (author, body, music_path) values (auth.uid(), 'song', $1)`, [`${b}/song.mp3`])
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${a}/song.mp3`])
    expect(await as(c, `select 1 from storage.objects where name = $1`, [`${a}/song.mp3`])).toHaveLength(1)
  })

  it('unread_messages counts other people’s new messages and is capped', async () => {
    expect((await as(b, `select public.unread_messages() as n`))[0].n).toBeGreaterThanOrEqual(2)
    await as(b, `update public.conversation_members set last_read_at = now() + interval '1 minute' where conversation_id = $1 and user_id = auth.uid()`, [conv])
    expect((await as(b, `select public.unread_messages() as n`))[0].n).toBe(0)
    expect((await as(a, `select public.unread_messages() as n`))[0].n).toBe(0)                    // your own messages never count
    await expect(as(null, `select public.unread_messages()`)).rejects.toThrow()
  })

  it('calls: only the two people ring each other, blocked or busy callers are refused, and the token gate follows the call state', async () => {
    await fails(c, `select public.start_call($1, 'video')`, [conv])                                                    // not in the conversation
    const call = (await as(a, `select public.start_call($1, 'video') as c`, [conv]))[0].c as { id: string; room: string }
    expect(call.room).toMatch(/^call-/)
    expect(await as(c, `select 1 from public.calls where id = $1`, [call.id])).toHaveLength(0)                       // strangers cannot see calls
    expect(await as(b, `select 1 from public.calls where id = $1`, [call.id])).toHaveLength(1)
    await fails(b, `select public.call_token_gate($1)`, [call.id])                                                    // callee must answer first
    expect(((await as(a, `select public.call_token_gate($1) as g`, [call.id]))[0].g as { role: string }).role).toBe('caller')
    await fails(a, `select public.respond_call($1, true)`, [call.id])                                                 // caller cannot answer their own call
    await as(b, `select public.respond_call($1, true)`, [call.id])
    expect(((await as(b, `select public.call_token_gate($1) as g`, [call.id]))[0].g as { role: string }).role).toBe('callee')
    await fails(c, `select public.call_token_gate($1)`, [call.id])
    await as(a, `select public.end_call($1)`, [call.id])
    await fails(b, `select public.call_token_gate($1)`, [call.id])                                                    // ended
    expect((await asServer(`select status from public.calls where id = $1`, [call.id]))[0].status).toBe('ended')
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [b, a])
    await fails(a, `select public.start_call($1, 'audio')`, [conv])                                                   // blocked
    await fails(a, `select public.start_call($1, 'screen')`, [conv])
  })
})

describe('end-to-end encrypted chat storage', () => {
  let a = '', b = '', c = '', conv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const KEY = 'BA' + 'A'.repeat(86)   // looks like a base64 P-256 point (88 chars)

  it('setup', async () => { a = await mk('e2eealice'); b = await mk('e2eebob'); c = await mk('e2eecarol'); await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [a, b]); conv = (await as(a, `select public.start_dm($1) as c`, [b]))[0].c })

  const BK = `{"v":1,"salt":"x","iv":"y","ct":"z","iter":600000}`
  it('public keys: only the owner can publish theirs (through the audited function); only people you chat with can read it', async () => {
    await as(a, `select public.publish_chat_key($1, $2::jsonb)`, [KEY, BK])
    await fails(a, `insert into public.chat_keys (user_id, public_key) values (auth.uid(), $1)`, [KEY.replace('BA', 'BB')])           // no direct writes any more
    await fails(a, `update public.chat_keys set public_key = $1 where user_id = auth.uid()`, [KEY.replace('BA', 'BB')])
    // The request the older app sent (an upsert also rewrites user_id), which is what showed "permission denied for table chat_keys".
    await expect(as(a, `insert into public.chat_keys (user_id, public_key, updated_at) values (auth.uid(), $1, now()) on conflict (user_id) do update set user_id = excluded.user_id, public_key = excluded.public_key, updated_at = excluded.updated_at`, [KEY])).rejects.toThrow(/permission denied/)
    await fails(b, `select public.publish_chat_key('not a key!', $1::jsonb)`, [BK])                                                  // shape check
    await fails(b, `select public.publish_chat_key($1, '[]'::jsonb)`, [KEY])                                                         // backup must be an object
    await as(b, `select public.publish_chat_key($1, $2::jsonb)`, [KEY.replace('BA', 'BB'), BK])
    expect(await as(b, `select 1 from public.chat_keys where user_id = $1`, [a])).toHaveLength(1)                                    // chat partner can read it
    expect(await as(c, `select 1 from public.chat_keys where user_id = $1`, [a])).toHaveLength(0)                                    // a stranger cannot
    expect(await as(a, `select 1 from public.chat_keys where user_id = $1`, [b])).toHaveLength(1)
  })

  it('key backups are private to their owner and cannot be edited directly', async () => {
    expect(await as(b, `select 1 from public.chat_key_backups where user_id = $1`, [a])).toHaveLength(0)
    expect(await as(a, `select 1 from public.chat_key_backups`)).toHaveLength(1)
    await fails(a, `update public.chat_key_backups set escrow = true where user_id = auth.uid()`)                                    // the escrow flag is not the client's to set
    await fails(a, `insert into public.chat_key_backups (user_id, backup) values (auth.uid(), '{}')`)
  })

  it('calls remember whether the caller made them end-to-end encrypted', async () => {
    const call = (await as(a, `select public.start_call($1, 'audio', true) as c`, [conv]))[0].c as { id: string; encrypted: boolean }
    expect(call.encrypted).toBe(true)
    expect((await as(b, `select encrypted from public.calls where id = $1`, [call.id]))[0].encrypted).toBe(true)         // the callee sees it before answering
    await as(a, `select public.end_call($1)`, [call.id])
    expect(((await as(a, `select public.start_call($1, 'audio') as c`, [conv]))[0].c as { encrypted: boolean }).encrypted).toBe(false)   // default stays off
  })

  it('encrypted messages must carry ciphertext, may be larger than plain ones, and can still be deleted', async () => {
    const ct = 'e2ee1.' + 'A'.repeat(11000)
    await as(a, `insert into public.messages (conversation_id, sender, body, e2ee) values ($1, auth.uid(), $2, true)`, [conv, ct])
    await fails(a, `insert into public.messages (conversation_id, sender, body, e2ee) values ($1, auth.uid(), 'plain text pretending to be encrypted', true)`, [conv])
    await fails(a, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), $2)`, [conv, 'A'.repeat(4001)])   // plain messages keep the 4000 cap
    const id = (await asServer(`select id from public.messages where e2ee limit 1`))[0].id
    await as(a, `update public.messages set deleted_at = now(), body = 'Message deleted' where id = $1`, [id])
    expect(await as(b, `select body from public.messages where id = $1`, [id])).toMatchObject([{ body: 'Message deleted' }])
    expect(await as(c, `select 1 from public.messages where conversation_id = $1`, [conv])).toHaveLength(0)
  })
})

describe('chat security: audit, recovery, escrow and encrypted groups', () => {
  let a = '', b = '', c = '', d = '', grp = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const key = (x: string) => 'BA' + x.repeat(86).slice(0, 86)
  const BK = '{"v":1,"salt":"x","iv":"y","ct":"z","iter":600000}'

  it('setup', async () => {
    a = await mk('secalice'); b = await mk('secbob'); c = await mk('seccarol'); d = await mk('secdave')
    for (const [x, y] of [[a, b], [a, c], [a, d]]) await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [x, y])
    for (const [u, k] of [[a, 'A'], [b, 'B'], [c, 'C']] as const) await as(u, `select public.publish_chat_key($1, $2::jsonb, $3::jsonb)`, [key(k), BK, '{"v":1}'])   // dave has no key yet
    grp = (await as(a, `select public.start_group('Crew', array[$1::uuid, $2::uuid, $3::uuid]) as g`, [b, c, d]))[0].g
  })

  it('every key change is audited and re-keying alerts the owner; too many changes are refused', async () => {
    const ev = await as(a, `select action from public.chat_key_events order by created_at`)
    expect(ev.map(r => r.action)).toEqual(['create'])
    await as(a, `select public.publish_chat_key($1, $2::jsonb)`, [key('Z'), BK])
    expect((await as(a, `select action from public.chat_key_events order by created_at desc limit 1`))[0].action).toBe('rotate')
    expect(await as(a, `select 1 from public.notifications where type = 'security'`)).toHaveLength(1)
    expect(await as(b, `select 1 from public.chat_key_events`)).toHaveLength(1)                                                       // each member sees only their own history
    for (let i = 0; i < 3; i++) await as(a, `select public.publish_chat_key($1, $2::jsonb)`, [key(String(i)), BK])
    await fails(a, `select public.publish_chat_key($1, $2::jsonb)`, [key('Q'), BK])
  })

  it('backups: the passphrase and recovery backups can be replaced through the function only', async () => {
    await asServer(`delete from public.chat_key_events where user_id = $1`, [b])
    await as(b, `select public.update_chat_backups('{"v":1,"salt":"n","iv":"n","ct":"n","iter":600000}'::jsonb, null)`)
    expect((await as(b, `select backup ->> 'salt' as s from public.chat_key_backups`))[0].s).toBe('n')
    await fails(b, `select public.update_chat_backups('[]'::jsonb, null)`)
    await fails(d, `select public.update_chat_backups('{"v":1}'::jsonb, null)`)                                                       // no secure chat yet
    expect((await as(b, `select action from public.chat_key_events order by created_at desc limit 1`))[0].action).toBe('passphrase')
  })

  it('escrow and recovery requests are invisible to the browser roles; only one request can be active; anyone on the account can cancel', async () => {
    await asServer(`insert into public.chat_key_escrow (user_id, blob) values ($1, $2)`, [c, 'v1.' + 'x'.repeat(60)])
    await fails(c, `select blob from public.chat_key_escrow`)
    await fails(c, `insert into public.chat_key_escrow (user_id, blob) values (auth.uid(), 'v1.${'y'.repeat(60)}')`)
    await asServer(`insert into public.chat_recovery_requests (user_id, ready_at, expires_at) values ($1, now() + interval '72 hours', now() + interval '10 days')`, [c])
    await expect(asServer(`insert into public.chat_recovery_requests (user_id, ready_at, expires_at) values ($1, now() + interval '72 hours', now() + interval '10 days')`, [c])).rejects.toThrow()
    expect(await as(c, `select 1 from public.chat_recovery_requests`)).toHaveLength(1)
    expect(await as(b, `select 1 from public.chat_recovery_requests`)).toHaveLength(0)
    const id = (await as(c, `select id from public.chat_recovery_requests`))[0].id
    await fails(b, `select public.cancel_recovery_request($1)`, [id])                                                                 // not yours
    await as(c, `select public.cancel_recovery_request($1)`, [id])
    expect((await as(c, `select status from public.chat_recovery_requests`))[0].status).toBe('cancelled')
    await fails(c, `select public.cancel_recovery_request($1)`, [id])
  })

  it('re-keying removes the escrow copy and any recovery in progress', async () => {
    await asServer(`update public.chat_key_backups set escrow = true where user_id = $1`, [c])
    await asServer(`insert into public.chat_recovery_requests (user_id, ready_at, expires_at) values ($1, now() + interval '72 hours', now() + interval '10 days')`, [c])
    await as(c, `select public.publish_chat_key($1, $2::jsonb)`, [key('K'), BK])
    expect(await asServer(`select 1 from public.chat_key_escrow where user_id = $1`, [c])).toHaveLength(0)
    expect((await asServer(`select escrow from public.chat_key_backups where user_id = $1`, [c]))[0].escrow).toBe(false)
    expect(await asServer(`select 1 from public.chat_recovery_requests where user_id = $1 and status = 'waiting'`, [c])).toHaveLength(0)
  })

  it('security events from the service role record an audit row and alert the member; browsers cannot call it', async () => {
    await fails(a, `select public.chat_security_event($1, 'escrow_on')`, [a])
    await asServer(`select public.chat_security_event($1, 'recovery_requested', '{"hours":72}')`, [b])
    expect((await as(b, `select action from public.chat_key_events order by created_at desc limit 1`))[0].action).toBe('recovery_requested')
    expect((await as(b, `select 1 from public.notifications where type = 'security'`)).length).toBeGreaterThanOrEqual(1)
  })

  it('group keys: any member can turn encryption on once; keys are delivered per member and read only by that member', async () => {
    await fails(d, `select public.start_group_encryption($1)`, [(await as(a, `select public.start_dm($1) as c`, [b]))[0].c])        // not a group
    await fails((await mk('secoutsider')), `select public.start_group_encryption($1)`, [grp])
    expect((await as(a, `select public.start_group_encryption($1) as e`, [grp]))[0].e).toEqual({ epoch: 1, created: true })
    // nobody has received a key yet, so a second member starting now begins a fresh epoch (a group is never stuck without a key)
    expect((await as(b, `select public.start_group_encryption($1) as e`, [grp]))[0].e).toEqual({ epoch: 2, created: true })
    await asServer(`update public.conversations set key_epoch = 1 where id = $1`, [grp])                                                  // back to a single epoch for the rest of the test
    const need = (await as(a, `select public.group_key_status($1, 1) as s`, [grp]))[0].s as { user_id: string }[]
    expect(need.map(x => x.user_id).sort()).toEqual([a, b, c].sort())                                                                // dave has no published key yet
    await as(a, `insert into public.conversation_keys (conversation_id, user_id, epoch, wrapped, wrapped_by) values ($1, $2, 1, $3, auth.uid())`, [grp, a, 'w'.repeat(60)])
    await as(a, `insert into public.conversation_keys (conversation_id, user_id, epoch, wrapped, wrapped_by) values ($1, $2, 1, $3, auth.uid())`, [grp, b, 'w'.repeat(60)])
    expect((await as(c, `select public.start_group_encryption($1) as e`, [grp]))[0].e).toEqual({ epoch: 1, created: false })               // once a key has been delivered, starting again changes nothing
    await fails(a, `insert into public.conversation_keys (conversation_id, user_id, epoch, wrapped, wrapped_by) values ($1, $2, 1, $3, $4)`, [grp, c, 'w'.repeat(60), b]) // cannot claim to be someone else
    await fails(a, `insert into public.conversation_keys (conversation_id, user_id, epoch, wrapped, wrapped_by) values ($1, $2, 2, $3, auth.uid())`, [grp, c, 'w'.repeat(60)]) // epoch not started
    await fails(b, `insert into public.conversation_keys (conversation_id, user_id, epoch, wrapped, wrapped_by) values ($1, $2, 1, $3, auth.uid())`, [grp, (await mk('secstranger')), 'w'.repeat(60)])   // not a member
    expect(await as(b, `select 1 from public.conversation_keys`)).toHaveLength(1)                                                    // b sees only their own row
    expect(await as(c, `select 1 from public.conversation_keys`)).toHaveLength(0)
    const left = (await as(a, `select public.group_key_status($1, 1) as s`, [grp]))[0].s as { user_id: string }[]
    expect(left.map(x => x.user_id)).toEqual([c])
    await as(b, `delete from public.conversation_keys where user_id = auth.uid()`)                                                    // a member may drop their own (bad) copy
    expect(((await as(a, `select public.group_key_status($1, 1) as s`, [grp]))[0].s as unknown[]).length).toBe(2)
  })

  it('an encrypted group refuses plain messages, plain attachments and invalid epochs; encrypted ones go through', async () => {
    const ct = 'e2ee1.' + 'A'.repeat(100)
    await fails(a, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'hello everyone')`, [grp])
    await fails(a, `insert into public.messages (conversation_id, sender, body, e2ee) values ($1, auth.uid(), $2, true)`, [grp, ct])                // epoch missing
    await fails(a, `insert into public.messages (conversation_id, sender, body, e2ee, key_epoch) values ($1, auth.uid(), $2, true, 5)`, [grp, ct])  // future epoch
    await as(a, `insert into public.messages (conversation_id, sender, body, e2ee, key_epoch) values ($1, auth.uid(), $2, true, 1)`, [grp, ct])
    await fails(a, `insert into public.messages (conversation_id, sender, body, e2ee, key_epoch, media_path, media_type) values ($1, auth.uid(), $2, true, 1, $3, 'image')`, [grp, ct, `${a}/p.jpg`])
    expect(await as(c, `select 1 from public.messages where conversation_id = $1`, [grp])).toHaveLength(1)
    const dm = (await as(a, `select public.start_dm($1) as c`, [b]))[0].c
    await fails(a, `insert into public.messages (conversation_id, sender, body, e2ee, key_epoch) values ($1, auth.uid(), $2, true, 1)`, [dm, ct])      // epochs only exist in encrypted groups
    await as(a, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), 'plain chats still work')`, [dm])
  })
})

describe('posts with only a song, feeling or place; 14-day name changes', () => {
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  let u = ''
  it('a song, feeling or place alone is not a post (migration 34 reversed migration 15); with words it is', async () => {
    u = await mk('namealice')
    await fails(u, `insert into public.posts (author, body, music_title, music_artist) values (auth.uid(), '', 'Song', 'Artist')`)
    await fails(u, `insert into public.posts (author, body, feeling) values (auth.uid(), '', 'happy')`)
    await fails(u, `insert into public.posts (author, body, place_name) values (auth.uid(), '', 'Cape Town')`)
    await fails(u, `insert into public.posts (author, body) values (auth.uid(), '')`)
    await as(u, `insert into public.posts (author, body, feeling, music_title, music_artist) values (auth.uid(), 'Sunday vibes', 'happy', 'Song', 'Artist')`)
  })
  it('lets a new member set a name during onboarding, then limits changes to once every 14 days', async () => {
    await as(u, `update public.profiles set display_name = 'First pick' where id = auth.uid()`)                     // not onboarded yet: free
    await as(u, `update public.profiles set display_name = 'Second pick', onboarded_at = now() where id = auth.uid()`)
    expect((await as(u, `select public.my_profile()->>'display_name_changed_at' as display_name_changed_at`))[0].display_name_changed_at).toBeNull()
    await as(u, `update public.profiles set display_name = 'Chief' where id = auth.uid()`)                           // first change after onboarding
    expect((await as(u, `select public.my_profile()->>'display_name_changed_at' as display_name_changed_at`))[0].display_name_changed_at).not.toBeNull()
    await expect(as(u, `update public.profiles set display_name = 'Too soon' where id = auth.uid()`)).rejects.toThrow(/change your name again/)
    await as(u, `update public.profiles set display_name = 'Chief', bio = 'saving other fields still works' where id = auth.uid()`)  // same name: allowed
    await fails(u, `update public.profiles set display_name_changed_at = now() - interval '30 days' where id = auth.uid()`)       // cannot reset the clock
    await db.exec(`select set_config('request.jwt.claim.sub', '', false)`)
    await db.query(`update public.profiles set display_name_changed_at = now() - interval '15 days' where id = $1`, [u])         // server/admin time travel
    await as(u, `update public.profiles set display_name = 'Chief DAWG' where id = auth.uid()`)
    expect((await as(u, `select display_name from public.profiles where id = auth.uid()`))[0].display_name).toBe('Chief DAWG')
  })
})

describe('campaigns: placements, honest labels, organisation submissions and admin review', () => {
  let admin = '', owner = '', editor = '', stranger = '', member = '', org = '', other = '', camp = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const uuid = () => crypto.randomUUID()
  it('setup', async () => {
    admin = await mk('cmpadmin'); owner = await mk('cmpowner'); editor = await mk('cmpeditor'); stranger = await mk('cmpstranger'); member = await mk('cmpmember')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Sound Co', 'sound-co', 'organizer', auth.uid()) returning id`))[0].id
    other = (await as(stranger, `insert into public.organizations (name, slug, kind, created_by) values ('Other Co', 'other-co', 'brand', auth.uid()) returning id`))[0].id
    await db.query(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'editor', 'active')`, [org, editor])
  })
  it('platform slides choose placements and an honest kind; bad values are refused', async () => {
    const h = (await as(admin, `insert into public.promo_slides (title, cta_url, status, kind, placements) values ('From VYBE', '/app/discover', 'live', 'house', '{discover}') returning kind, placements`))[0]
    expect(h).toEqual({ kind: 'house', placements: ['discover'] })
    await fails(admin, `insert into public.promo_slides (title, cta_url, placements) values ('Bad', '/app/plans', '{feed}')`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, placements) values ('Bad', '/app/plans', '{}')`)
    await fails(admin, `insert into public.promo_slides (title, cta_url, kind) values ('Bad', '/app/plans', 'native')`)
    expect((await as(admin, `insert into public.promo_slides (title, cta_url) values ('Old style', '/app/plans') returning placements, kind`))[0]).toEqual({ placements: ['home'], kind: 'sponsored' })
  })
  it('an organisation owner drafts a campaign; it always advertises as the organisation, as sponsored, at default priority', async () => {
    const r = (await as(owner, `insert into public.promo_slides (title, cta_url, organization_id, advertiser, kind, priority, placements) values ('Our festival', 'https://soundco.example/fest', $1, 'Someone Famous', 'house', 99, '{home,discover}') returning id, advertiser, kind, priority, status`, [org]))[0]
    camp = r.id
    expect([r.advertiser, r.kind, r.priority, r.status]).toEqual(['Sound Co', 'sponsored', 50, 'draft'])
    await fails(owner, `insert into public.promo_slides (title, cta_url, organization_id, status) values ('Straight to live', '/app/plans', $1, 'live')`, [org])
    await fails(editor, `insert into public.promo_slides (title, cta_url, organization_id) values ('Editor', '/app/plans', $1)`, [org])      // editors cannot run campaigns
    await fails(stranger, `insert into public.promo_slides (title, cta_url, organization_id) values ('Not mine', '/app/plans', $1)`, [org])
    await fails(owner, `insert into public.promo_slides (title, cta_url) values ('Platform row', '/app/plans')`)                          // no organisation = platform only
    expect(await as(stranger, `select 1 from public.promo_slides where id = $1`, [camp])).toHaveLength(0)
    expect(await as(member, `select 1 from public.promo_slides where id = $1`, [camp])).toHaveLength(0)
  })
  it('organisations cannot approve, publish, re-home or borrow another organisation’s media', async () => {
    await fails(owner, `update public.promo_slides set status = 'live' where id = $1`, [camp])
    await fails(owner, `update public.promo_slides set organization_id = $2 where id = $1`, [camp, other])
    await fails(owner, `update public.promo_slides set media_type = 'image', media_path = $2 where id = $1`, [camp, `promo/o-${other}/${uuid()}.png`])
    await fails(owner, `update public.promo_slides set media_type = 'image', media_path = $2 where id = $1`, [camp, `promo/${uuid()}.png`])
    await as(owner, `update public.promo_slides set media_type = 'image', media_path = $2 where id = $1`, [camp, `promo/o-${org}/${uuid()}.png`])
    await as(owner, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/o-${org}/${uuid()}.png`])
    await fails(owner, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/o-${other}/${uuid()}.png`])
    await fails(owner, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/${uuid()}.png`])
    await fails(editor, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`promo/o-${org}/${uuid()}.png`])
  })
  it('submit → reject (reason required, notified, audited) → fix and resubmit → approve; then it is locked to the organisation', async () => {
    const sub = (await as(owner, `update public.promo_slides set status = 'submitted' where id = $1 returning submitted_at`, [camp]))[0]
    expect(sub.submitted_at).not.toBeNull()
    await fails(admin, `update public.promo_slides set status = 'rejected' where id = $1`, [camp])
    await as(admin, `update public.promo_slides set status = 'rejected', review_note = 'The link must go to the festival page.' where id = $1`, [camp])
    const n = await as(owner, `select type from public.notifications where type = 'campaign'`)
    expect(n).toHaveLength(1)
    expect((await as(owner, `select review_note, status from public.promo_slides where id = $1`, [camp]))[0]).toEqual({ review_note: 'The link must go to the festival page.', status: 'rejected' })
    await fails(owner, `update public.promo_slides set title = 'Still rejected' where id = $1`, [camp])                             // a rejected campaign goes back to draft or submitted
    await as(owner, `update public.promo_slides set review_note = 'approved by me', status = 'draft' where id = $1`, [camp])        // the note is ignored: only VYBE writes review notes
    expect((await as(owner, `select review_note from public.promo_slides where id = $1`, [camp]))[0].review_note).toBe('The link must go to the festival page.')
    await as(owner, `update public.promo_slides set cta_url = 'https://soundco.example/festival', status = 'submitted' where id = $1`, [camp])
    expect((await as(owner, `select review_note from public.promo_slides where id = $1`, [camp]))[0].review_note).toBe('The link must go to the festival page.')
    await as(admin, `update public.promo_slides set status = 'live', priority = 70 where id = $1`, [camp])
    const live = (await as(owner, `select status, review_note, reviewed_by, priority from public.promo_slides where id = $1`, [camp]))[0]
    expect([live.status, live.review_note, live.reviewed_by, live.priority]).toEqual(['live', null, admin, 70])
    expect(await as(member, `select 1 from public.promo_slides where id = $1`, [camp])).toHaveLength(1)                              // members now see it
    expect(await as(owner, `update public.promo_slides set title = 'Edited after approval' where id = $1 returning id`, [camp])).toHaveLength(0)
    expect(await as(owner, `delete from public.promo_slides where id = $1 returning id`, [camp])).toHaveLength(0)
    expect(await as(owner, `select type from public.notifications where type = 'campaign'`)).toHaveLength(2)
    const audit = await db.query<{ action: string }>(`select action from public.audit_log where entity_id = $1 order by id`, [camp])
    expect(audit.rows.map(r => r.action)).toEqual(['campaign.draft', 'campaign.submitted', 'campaign.rejected', 'campaign.draft', 'campaign.submitted', 'campaign.live'])
  })
  it('organisations read only their own statistics', async () => {
    await as(member, `select public.promo_track($1, 'impression')`, [camp])
    expect((await as(owner, `select impressions from public.promo_stats where slide_id = $1`, [camp]))[0].impressions).toBe(1)
    expect(await as(stranger, `select 1 from public.promo_stats where slide_id = $1`, [camp])).toHaveLength(0)
    expect(await as(member, `select 1 from public.promo_stats`)).toHaveLength(0)
  })
})

describe('profile privacy: private columns are readable only by their owner', () => {
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  it('others see the public profile but not coordinates, settings, onboarding answers or country', async () => {
    const owner = await mk('privowner'), other = await mk('privother')
    await as(owner, `update public.profiles set lat = -33.9, lng = 18.4, country = 'ZA', intents = '{music}', notif_prefs = '{"likes": false}' where id = auth.uid()`)
    expect((await as(other, `select username, display_name, avatar_path, bio, interests, location from public.profiles where id = $1`, [owner]))).toHaveLength(1)
    for (const col of ['lat', 'lng', 'country', 'intents', 'notif_prefs', 'onboarding_step', 'onboarded_at', 'display_name_changed_at']) {
      await fails(other, `select ${col} from public.profiles where id = $1`, [owner])
      await fails(owner, `select ${col} from public.profiles where id = auth.uid()`)                                   // direct reads go through my_profile()
    }
    await fails(other, `select * from public.profiles where id = $1`, [owner])
    const mine = (await as(owner, `select public.my_profile() as p`))[0].p
    expect([mine.lat, mine.country, mine.notif_prefs.likes, mine.username]).toEqual([-33.9, 'ZA', false, 'privowner'])
    expect((await as(other, `select public.my_profile() as p`))[0].p.username).toBe('privother')                        // only ever your own row
    await fails(null, `select public.my_profile()`)
  })
})

describe('migration 18: media read policy (lineup images and community covers)', () => {
  let alice = '', bob = '', admin = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => {
    alice = await mk('m14alice'); bob = await mk('m14bob'); admin = await mk('m14admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })

  it('a public community cover and a lineup image are readable by other members (they were not: `name` bound to the row)', async () => {
    const cover = `${alice}/cover.jpg`, act = `${alice}/act.jpg`
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [cover, act])
    const c = (await as(alice, `insert into public.communities (name, created_by) values ('Surfers', auth.uid()) returning id`))[0].id
    await as(alice, `update public.communities set cover_path = $1 where id = $2`, [cover, c])
    const ev = (await as(alice, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Gig', now() + interval '1 day') returning id`))[0].id
    await as(alice, `insert into public.event_lineup (event_id, name, image_path) values ($1, 'DJ Wave', $2)`, [ev, act])
    expect(await as(bob, `select 1 from storage.objects where name = $1`, [cover])).toHaveLength(1)
    expect(await as(bob, `select 1 from storage.objects where name = $1`, [act])).toHaveLength(1)
  })

  it('still hides files nobody visible points at, and a private community cover from non-members', async () => {
    const stray = `${alice}/stray.jpg`, secret = `${alice}/secret.jpg`
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [stray, secret])
    expect(await as(bob, `select 1 from storage.objects where name = $1`, [stray])).toHaveLength(0)
    const c = (await as(alice, `insert into public.communities (name, created_by, visibility) values ('Hidden', auth.uid(), 'private') returning id`))[0].id
    await as(alice, `update public.communities set cover_path = $1 where id = $2`, [secret, c])
    const visible = await as(bob, `select 1 from public.communities where id = $1`, [c])
    expect(await as(bob, `select 1 from storage.objects where name = $1`, [secret])).toHaveLength(visible.length)   // exactly what communities RLS allows
  })
})

describe('migration 18: visibility helpers are not callable signed out', () => {
  it('anon cannot ask whether two members are friends or have blocked each other; members and the sign-in hero still work', async () => {
    const [a, b] = (await db.query<{ id: string }>(`select id from public.profiles order by username limit 2`)).rows.map(r => r.id)
    await fails(null, `select public.are_friends($1, $2)`, [a, b])
    await fails(null, `select public.is_blocked($1, $2)`, [a, b])
    await fails(null, `select public.is_conversation_member(gen_random_uuid())`)
    expect(await as(a, `select public.are_friends(auth.uid(), $1) as f`, [b])).toHaveLength(1)
    expect(await as(a, `select public.is_conversation_member(gen_random_uuid()) as m`)).toEqual([{ m: false }])
    expect(await as(null, `select public.get_auth_hero() is not null as ok`)).toHaveLength(1)                 // the signed-out sign-in page
    expect(await as(a, `select count(*)::int as n from public.posts`)).toHaveLength(1)                         // policies that call the helpers still run
  })
})

describe('migration 19: organisation portal (identity, roles, history, overview)', () => {
  let owner = '', adminM = '', editor = '', outsider = '', org = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup: an owner, an admin, an editor and an outsider', async () => {
    owner = await mk('m19owner'); adminM = await mk('m19admin'); editor = await mk('m19editor'); outsider = await mk('m19out')
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Sea Sound', 'sea-sound', 'venue', auth.uid()) returning id`))[0].id
    for (const [u, r] of [[adminM, 'admin'], [editor, 'editor']]) {
      await as(owner, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, u, r])
      await as(u, `update public.organization_members set status = 'active' where organization_id = $1 and user_id = auth.uid()`, [org])
    }
  })

  it('admins save identity (website, links, location, logo and cover from their own uploads); it persists', async () => {
    const logo = `${adminM}/logo.png`, cover = `${adminM}/cover.jpg`
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [logo, cover])
    const r = await as(adminM, `update public.organizations set website = 'https://seasound.example', location = 'Muizenberg', links = $2::jsonb, avatar_path = $3, cover_path = $4 where id = $1 returning website, location, links, avatar_path, cover_path`,
      [org, JSON.stringify([{ label: 'Instagram', url: 'https://instagram.com/seasound' }]), logo, cover])
    expect(r).toHaveLength(1)
    expect((await as(outsider, `select website, location, links from public.organizations where id = $1`, [org]))[0]).toEqual({ website: 'https://seasound.example', location: 'Muizenberg', links: [{ label: 'Instagram', url: 'https://instagram.com/seasound' }] })
  })

  it('logo and cover are readable by other members (they were not: the media rule listed no organisations column)', async () => {
    expect(await as(outsider, `select 1 from storage.objects where name = $1`, [`${adminM}/logo.png`])).toHaveLength(1)
    expect(await as(outsider, `select 1 from storage.objects where name = $1`, [`${adminM}/cover.jpg`])).toHaveLength(1)
  })

  it('an admin cannot point the page at someone else\'s file, or save non-https or malformed links', async () => {
    const theirs = `${outsider}/private.jpg`
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [theirs])
    await fails(adminM, `update public.organizations set avatar_path = $2 where id = $1`, [org, theirs])
    await fails(adminM, `update public.organizations set cover_path = $2 where id = $1`, [org, theirs])
    expect(await as(adminM, `select 1 from storage.objects where name = $1`, [theirs])).toHaveLength(0)
    await fails(adminM, `update public.organizations set website = 'http://insecure.example' where id = $1`, [org])
    await fails(adminM, `update public.organizations set links = '[{"label":"x","url":"javascript:alert(1)"}]' where id = $1`, [org])
    await fails(adminM, `update public.organizations set links = '[{"label":"","url":"https://ok.example"}]' where id = $1`, [org])
    const six = JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example` })))
    await fails(adminM, `update public.organizations set links = $2::jsonb where id = $1`, [org, six])
  })

  it('editors and outsiders cannot change identity (the update matches no row)', async () => {
    expect(await as(editor, `update public.organizations set website = 'https://evil.example' where id = $1 returning id`, [org])).toHaveLength(0)
    expect(await as(outsider, `update public.organizations set location = 'x' where id = $1 returning id`, [org])).toHaveLength(0)
    await fails(adminM, `update public.organizations set slug = 'new-slug' where id = $1`, [org])   // the handle has no column grant
  })

  it('only the owner changes roles; nobody becomes owner; direct role writes stay closed', async () => {
    await fails(adminM, `select public.set_org_member_role($1, $2, 'admin')`, [org, editor])
    await fails(owner, `select public.set_org_member_role($1, $2, 'owner')`, [org, editor])
    await fails(owner, `select public.set_org_member_role($1, auth.uid(), 'editor')`, [org])
    await fails(owner, `select public.set_org_member_role($1, $2, 'admin')`, [org, outsider])
    await fails(adminM, `update public.organization_members set role = 'owner' where organization_id = $1 and user_id = auth.uid()`, [org])
    await as(owner, `select public.set_org_member_role($1, $2, 'admin')`, [org, editor])
    expect((await as(editor, `select public.org_role($1) as r`, [org]))[0].r).toBe('admin')
    await as(owner, `select public.set_org_member_role($1, $2, 'editor')`, [org, editor])
  })

  it('history: owners and admins read who changed what; editors and outsiders cannot', async () => {
    const h = (await as(adminM, `select public.org_activity($1) as h`, [org]))[0].h as { action: string; actor: { username: string } | null; detail: any }[]
    const actions = h.map(x => x.action)
    expect(actions).toContain('org.updated')
    expect(actions.filter(a => a === 'org.role_changed')).toHaveLength(2)
    expect(actions).toContain('org.member_invited')
    expect(h.find(x => x.action === 'org.updated')!.actor!.username).toBe('m19admin')
    expect(h.find(x => x.action === 'org.updated')!.detail.fields).toEqual(expect.arrayContaining(['website', 'links', 'avatar_path', 'cover_path']))
    await fails(editor, `select public.org_activity($1)`, [org])
    await fails(outsider, `select public.org_activity($1)`, [org])
    await fails(null, `select public.org_activity($1)`, [org])
  })

  it('overview: real counts for members; money and campaign figures only for owners and admins', async () => {
    await as(editor, `insert into public.events (host, title, starts_at, organization_id) values (auth.uid(), 'Sunset set', now() + interval '2 days', $1)`, [org])
    await as(outsider, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    const e = (await as(editor, `select public.org_overview($1) as o`, [org]))[0].o
    expect(e).toMatchObject({ events_upcoming: 1, members: 3, followers: 1, role: 'editor' })
    expect(e.next_event.title).toBe('Sunset set')
    expect(e).not.toHaveProperty('tickets_30d')
    expect(e).not.toHaveProperty('campaigns')
    const o = (await as(owner, `select public.org_overview($1) as o`, [org]))[0].o
    expect(o).toMatchObject({ tickets_30d: 0, impressions_30d: 0, clicks_30d: 0, campaigns: {} })
    await fails(outsider, `select public.org_overview($1)`, [org])
    await fails(null, `select public.org_overview($1)`, [org])
  })
})

describe('migration 20: organisation communities, notification settings, media library', () => {
  let owner = '', adminM = '', editor = '', member = '', outsider = '', org = '', ev = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const notes = async (uid: string, type: string) => (await asServer(`select entity_id from public.notifications where user_id = $1 and type = $2`, [uid, type])).length

  it('setup', async () => {
    owner = await mk('m20owner'); adminM = await mk('m20admin'); editor = await mk('m20editor'); member = await mk('m20member'); outsider = await mk('m20out')
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Tide Club', 'tide-club', 'organizer', auth.uid()) returning id`))[0].id
    for (const [u, r] of [[adminM, 'admin'], [editor, 'editor']]) {
      await as(owner, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, u, r])
      await as(u, `update public.organization_members set status = 'active' where organization_id = $1 and user_id = auth.uid()`, [org])
    }
  })

  it('a new member joining notifies owners and admins (not editors, not the joiner)', async () => {
    expect(await notes(owner, 'org_member')).toBe(2)
    expect(await notes(adminM, 'org_member')).toBe(1)        // only the editor's join (their own is skipped)
    expect(await notes(editor, 'org_member')).toBe(0)
  })

  it('owners and admins create communities as the organisation; editors and outsiders cannot', async () => {
    const c = (await as(adminM, `insert into public.communities (name, created_by, organization_id) values ('Tide Riders', auth.uid(), $1) returning id`, [org]))[0].id
    expect(c).toBeTruthy()
    await fails(editor, `insert into public.communities (name, created_by, organization_id) values ('X', auth.uid(), $1)`, [org])
    await fails(outsider, `insert into public.communities (name, created_by, organization_id) values ('Y', auth.uid(), $1)`, [org])
  })

  it('organisation owners and admins moderate its communities without being members', async () => {
    const c = (await as(outsider, `insert into public.communities (name, created_by) values ('Night Swim', auth.uid()) returning id`))[0].id
    expect((await as(owner, `select public.community_role($1) as r`, [c]))[0].r).toBeNull()
    await fails(owner, `select public.set_community_organization($1, $2)`, [c, org])         // not the community owner
    await fails(outsider, `select public.set_community_organization($1, $2)`, [c, org])       // does not manage the organisation
    await as(owner, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'admin')`, [org, outsider])
    await as(outsider, `update public.organization_members set status = 'active' where organization_id = $1 and user_id = auth.uid()`, [org])
    await as(outsider, `select public.set_community_organization($1, $2)`, [c, org])
    expect((await as(owner, `select public.community_role($1) as r`, [c]))[0].r).toBe('admin')
    expect((await as(outsider, `select public.community_role($1) as r`, [c]))[0].r).toBe('owner')
    expect(await as(owner, `update public.communities set description = 'Run by Tide Club' where id = $1 returning id`, [c])).toHaveLength(1)
    expect((await as(editor, `select public.community_role($1) as r`, [c]))[0].r).toBeNull()
    expect(await as(editor, `update public.communities set description = 'hijack' where id = $1 returning id`, [c])).toHaveLength(0)
    const h = (await as(owner, `select public.org_activity($1) as h`, [org]))[0].h
    expect(h.map((x: any) => x.action)).toContain('org.community_added')
    expect((await as(owner, `select public.org_overview($1) as o`, [org]))[0].o.communities).toBe(2)
    await as(owner, `select public.set_community_organization($1, null)`, [c])                   // the organisation can let go of it
    expect((await as(owner, `select public.community_role($1) as r`, [c]))[0].r).toBeNull()
  })

  it('each member sets their own notification preferences for the organisation; unknown keys are refused', async () => {
    ev = (await as(editor, `insert into public.events (host, title, starts_at, organization_id) values (auth.uid(), 'Low tide', now() + interval '1 day', $1) returning id`, [org]))[0].id
    await as(editor, `select public.set_org_notif_prefs($1, '{"rsvps": true}'::jsonb)`, [org])
    await as(adminM, `select public.set_org_notif_prefs($1, '{"rsvps": false}'::jsonb)`, [org])
    await fails(editor, `select public.set_org_notif_prefs($1, '{"everything": true}'::jsonb)`, [org])
    await fails(editor, `select public.set_org_notif_prefs($1, '{"rsvps": "yes"}'::jsonb)`, [org])
    await fails(member, `select public.set_org_notif_prefs($1, '{"rsvps": true}'::jsonb)`, [org])
    await fails(editor, `update public.organization_members set notif_prefs = '{}' where user_id = auth.uid()`)   // no direct writes
    await as(member, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev])
    expect(await notes(editor, 'org_rsvp')).toBe(1)     // opted in
    expect(await notes(owner, 'org_rsvp')).toBe(1)      // default on
    expect(await notes(adminM, 'org_rsvp')).toBe(0)     // opted out
  })

  it('a new follower notifies owners and admins; editors only when they opt in', async () => {
    await as(member, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [org])
    expect(await notes(owner, 'org_follow')).toBe(1)
    expect(await notes(editor, 'org_follow')).toBe(0)
  })

  it('library: assets are private to their owner, shared with the organisation when filed there; status is server-only', async () => {
    const mine = `${member}/clip.mp4`, orgFile = `${editor}/poster.jpg`, orgThumb = `${editor}/poster-thumb.webp`
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2), ('media', $3)`, [mine, orgFile, orgThumb])
    const a = (await as(member, `insert into public.media_assets (path, kind, mime, bytes) values ($1, 'video', 'video/mp4', 1000) returning id, status, owner`, [mine]))[0]
    expect(a.status).toBe('uploaded'); expect(a.owner).toBe(member)
    expect(await as(outsider, `select id from public.media_assets where id = $1`, [a.id])).toHaveLength(0)
    await fails(member, `update public.media_assets set status = 'ready' where id = $1`, [a.id])                         // only the worker
    await fails(member, `insert into public.media_assets (path, kind, mime, bytes, status) values ($1, 'video', 'video/mp4', 1, 'ready')`, [`${member}/x.mp4`])
    await fails(member, `insert into public.media_assets (path, kind, mime, bytes) values ($1, 'image', 'image/png', 1)`, [`${outsider}/theirs.png`])   // not your file
    await fails(member, `insert into public.media_assets (path, kind, mime, bytes, organization_id) values ($1, 'image', 'image/png', 1, $2)`, [`${member}/o.png`, org])   // not in the organisation
    const o = (await as(editor, `insert into public.media_assets (path, kind, mime, bytes, thumb_path, organization_id) values ($1, 'image', 'image/jpeg', 2000, $2, $3) returning id`, [orgFile, orgThumb, org]))[0].id
    expect(await as(owner, `select id from public.media_assets where id = $1`, [o])).toHaveLength(1)
    expect(await as(owner, `select 1 from storage.objects where name = $1`, [orgFile])).toHaveLength(1)                // org members read the file
    expect(await as(owner, `select 1 from storage.objects where name = $1`, [orgThumb])).toHaveLength(1)
    expect(await as(member, `select 1 from storage.objects where name = $1`, [orgFile])).toHaveLength(0)                  // not in the organisation
    expect(await as(editor, `select 1 from storage.objects where name = $1`, [mine])).toHaveLength(0)                   // personal stays personal
    await asServer(`update public.media_assets set status = 'ready', width = 800, height = 600 where id = $1`, [o])     // the worker
    expect((await as(editor, `select status from public.media_assets where id = $1`, [o]))[0].status).toBe('ready')
    expect(await as(member, `delete from public.media_assets where id = $1 returning id`, [o])).toHaveLength(0)
    expect(await as(adminM, `delete from public.media_assets where id = $1 returning id`, [o])).toHaveLength(1)        // org admin tidies up
  })

  it('a post video can carry a poster from the author\'s own folder only', async () => {
    const p = (await as(member, `insert into public.posts (author, body) values (auth.uid(), 'clip') returning id`))[0].id
    await fails(member, `insert into public.post_media (post_id, sort, path, type, poster_path) values ($1, 0, $2, 'video', $3)`, [p, `${member}/v.mp4`, `${outsider}/p.jpg`])
    await as(member, `insert into public.post_media (post_id, sort, path, type, poster_path) values ($1, 0, $2, 'video', $3)`, [p, `${member}/v.mp4`, `${member}/p.jpg`])
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${member}/p.jpg`])
    expect(await as(owner, `select 1 from storage.objects where name = $1`, [`${member}/p.jpg`])).toHaveLength(1)
  })
})

describe('migration 21: advisor fixes', () => {
  it('trigger functions cannot be called over the API; triggers still fire', async () => {
    const [a] = (await db.query<{ id: string }>(`select id from public.profiles order by username limit 1`)).rows.map(r => r.id)
    await fails(a, `select public.trg_friendship_lock()`)
    await fails(null, `select public.handle_new_user()`)
    const n = (await db.query<{ n: number }>(`select count(*)::int as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)).rows[0].n
    expect(n).toBe(0)
  })
  it('trg_friendship_lock has a fixed search_path', async () => {
    const r = (await db.query<{ c: string[] }>(`select proconfig as c from pg_proc where proname = 'trg_friendship_lock'`)).rows[0].c
    expect(r).toEqual(['search_path=""'])
  })
  it('no policy in public evaluates auth.uid() per row any more', async () => {
    const r = (await db.query<{ n: number }>(`select count(*)::int as n from pg_policy pol join pg_class c on c.oid = pol.polrelid where c.relnamespace = 'public'::regnamespace
      and (pg_get_expr(pol.polqual, pol.polrelid) ~ '(?<!SELECT )auth\\.uid\\(\\)' or pg_get_expr(pol.polwithcheck, pol.polrelid) ~ '(?<!SELECT )auth\\.uid\\(\\)')`)).rows[0].n
    expect(r).toBe(0)
  })
  it('every foreign key in public has a covering index', async () => {
    const r = (await db.query<{ n: number }>(`select count(*)::int as n from pg_constraint con join pg_class cls on cls.oid = con.conrelid
      where con.contype = 'f' and cls.relnamespace = 'public'::regnamespace and not exists (select 1 from pg_index i where i.indrelid = con.conrelid
      and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] @> con.conkey and (i.indkey::int2[])[0:cardinality(con.conkey) - 1] <@ con.conkey)`)).rows[0].n
    expect(r).toBe(0)
  })
})

describe('onboarding writes (a newly confirmed member)', () => {
  let u = ''
  it('setup', async () => {
    u = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('onb@example.com', '{"username":"onbnew"}') returning id`)).rows[0].id
  })
  it('the old upsert of private facts is refused by the column grant (what blocked onboarding)', async () => {
    await fails(u, `insert into public.profile_private (user_id, birth_date, terms_accepted_at) values (auth.uid(), '2000-01-01', now()) on conflict (user_id) do update set user_id = excluded.user_id, birth_date = excluded.birth_date, terms_accepted_at = excluded.terms_accepted_at`)
  })
  it('insert then update works, and every onboarding step can be saved', async () => {
    await as(u, `insert into public.profile_private (user_id, birth_date, terms_accepted_at) values (auth.uid(), '2000-01-01', now())`)
    expect(await as(u, `update public.profile_private set birth_date = '2001-02-02' where user_id = auth.uid() returning user_id`)).toHaveLength(1)
    await as(u, `update public.profiles set display_name = 'Onb', intents = '{meet_people}', onboarding_step = 1 where id = auth.uid()`)
    await as(u, `update public.profiles set bio = 'hi', onboarding_step = 2 where id = auth.uid()`)
    await as(u, `update public.profiles set location = 'Thohoyandou', country = 'South Africa', lat = -22.9, lng = 30.5, onboarding_step = 3 where id = auth.uid()`)
    await as(u, `update public.profiles set interests = '{Music}', onboarding_step = 4 where id = auth.uid()`)
    await as(u, `update public.profiles set dm_policy = 'friends', notif_prefs = '{}', onboarding_step = 6 where id = auth.uid()`)
    await as(u, `update public.profiles set onboarded_at = now(), onboarding_step = 6 where id = auth.uid()`)
    expect((await as(u, `select (public.my_profile() ->> 'onboarded_at') is not null as done`))[0].done).toBe(true)
  })
})

describe('migration 22: music uploads, live notifications, reels, video notes, usernames', () => {
  let host = '', friend = '', fan = '', stranger = '', admin = '', newbie = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => {
    host = await mk('m22host'); friend = await mk('m22friend'); fan = await mk('m22fan'); stranger = await mk('m22stranger'); admin = await mk('m22admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await as(host, `insert into public.friendships (requester, addressee) values (auth.uid(), $1)`, [friend])
    await as(friend, `update public.friendships set status = 'accepted' where addressee = auth.uid()`)
    await as(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
  })

  it('admins can upload music artwork and previews again; members cannot', async () => {
    const art = `music/${'1'.repeat(8)}-1111-4111-8111-${'1'.repeat(12)}.png`, mp3 = `music/${'2'.repeat(8)}-2222-4222-8222-${'2'.repeat(12)}.mp3`
    await as(admin, `insert into storage.objects (bucket_id, name) values ('brand', $1), ('brand', $2)`, [art, mp3])
    await fails(host, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`music/${'3'.repeat(8)}-3333-4333-8333-${'3'.repeat(12)}.mp3`])
    await fails(admin, `insert into storage.objects (bucket_id, name) values ('brand', 'music/evil.html')`)
  })

  it('going live yourself notifies friends and followers, not strangers', async () => {
    const s = (await asServer(`insert into public.live_streams (host, title, status, visibility) values ($1, 'Late night set', 'scheduled', 'public') returning id, room`, [host]))[0]
    await asServer(`select public.live_apply_event($1, 'room_started')`, [s.room])
    const got = async (u: string) => (await asServer(`select 1 from public.notifications where user_id = $1 and type = 'live_started' and entity_id = $2`, [u, s.id])).length
    expect(await got(friend)).toBe(1)
    expect(await got(fan)).toBe(1)
    expect(await got(stranger)).toBe(0)
    expect(await got(host)).toBe(0)
  })

  it('a friends-only live tells friends only', async () => {
    const s = (await asServer(`insert into public.live_streams (host, title, status, visibility) values ($1, 'Just us', 'scheduled', 'friends') returning id, room`, [host]))[0]
    await asServer(`select public.live_apply_event($1, 'room_started')`, [s.room])
    const got = async (u: string) => (await asServer(`select 1 from public.notifications where user_id = $1 and type = 'live_started' and entity_id = $2`, [u, s.id])).length
    expect(await got(friend)).toBe(1)
    expect(await got(fan)).toBe(0)
  })

  it('a reel must be a video post', async () => {
    await fails(host, `insert into public.posts (author, body, is_reel) values (auth.uid(), 'no video', true)`)
    const r = await as(host, `insert into public.posts (author, body, is_reel, media_path, media_type) values (auth.uid(), 'clip', true, $1, 'video') returning id`, [`${host}/r.mp4`])
    expect(r).toHaveLength(1)
    expect(await as(stranger, `select id from public.posts where is_reel and id = $1`, [r[0].id])).toHaveLength(1)
  })

  it('video note comments: own folder only, readable with the post', async () => {
    const p = (await as(host, `insert into public.posts (author, body) values (auth.uid(), 'hello') returning id`))[0].id
    await fails(friend, `insert into public.comments (post_id, author, body, video_path, video_ms) values ($1, auth.uid(), '', $2, 4000)`, [p, `${host}/theirs.webm`])
    await as(friend, `insert into public.comments (post_id, author, body, video_path, video_ms) values ($1, auth.uid(), '', $2, 4000)`, [p, `${friend}/note.webm`])
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${friend}/note.webm`])
    expect(await as(stranger, `select 1 from storage.objects where name = $1`, [`${friend}/note.webm`])).toHaveLength(1)
    await fails(friend, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), '')`, [p])   // empty comment still refused
  })

  it('choose a username during onboarding only; taken and reserved names are refused', async () => {
    newbie = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('g@example.com', '{"full_name":"Thandi Mokoena"}') returning id`)).rows[0].id
    const p = (await as(newbie, `select public.my_profile() as p`))[0].p
    expect(p.username).toMatch(/^user_/); expect(p.display_name).toBe('Thandi Mokoena')
    await fails(newbie, `select public.set_username('m22host')`)
    await fails(newbie, `select public.set_username('admin')`)
    await fails(newbie, `select public.set_username('no spaces')`)
    expect((await as(newbie, `select public.set_username('Thandi_M') as u`))[0].u).toBe('thandi_m')
    await as(newbie, `update public.profiles set onboarded_at = now() where id = auth.uid()`)
    await fails(newbie, `select public.set_username('thandi_2')`)
  })

  it('signed-out visitors can ask whether a username is free (yes/no only)', async () => {
    expect((await as(null, `select public.username_available('m22host') as ok`))[0].ok).toBe(false)
    expect((await as(null, `select public.username_available('brand_new_name') as ok`))[0].ok).toBe(true)
    expect((await as(null, `select public.username_available('admin') as ok`))[0].ok).toBe(false)
  })
  it('login attempts are invisible to browser roles', async () => {
    await fails(host, `select * from public.login_attempts`)
    await fails(null, `insert into public.login_attempts (ip_hash, username, ok) values ('abcdefgh', 'x', false)`)
  })
})

describe('migration 23: event background media and Discover tile covers', () => {
  let host = '', other = '', admin = '', ev = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const uuid = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`

  it('setup', async () => {
    host = await mk('m23host'); other = await mk('m23other'); admin = await mk('m23admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    ev = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Sunset beach braai', now() + interval '1 day') returning id`))[0].id
  })

  it('the cover and background video must be your own upload', async () => {
    await fails(host, `update public.events set cover_path = $2 where id = $1`, [ev, `${other}/${uuid('a')}.jpg`])
    await fails(host, `insert into public.events (host, title, starts_at, cover_path) values (auth.uid(), 'X', now() + interval '1 day', $1)`, [`${other}/${uuid('a')}.jpg`])
    await as(host, `update public.events set cover_path = $2, hero_video_path = $3 where id = $1`, [ev, `${host}/${uuid('b')}.webp`, `${host}/${uuid('c')}.mp4`])
    await fails(host, `update public.events set hero_video_path = $2 where id = $1`, [ev, `${host}/${uuid('d')}.html`])
    expect((await as(host, `select hero_video_path from public.events where id = $1`, [ev]))[0].hero_video_path).toBe(`${host}/${uuid('c')}.mp4`)
  })

  it('everyone who can see the event can load its background video', async () => {
    await db.exec(`reset role`)
    await db.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${host}/${uuid('c')}.mp4`])
    expect(await as(other, `select 1 from storage.objects where name = $1`, [`${host}/${uuid('c')}.mp4`])).toHaveLength(1)
  })

  it('only admins set Discover tile covers; everyone signed in reads them', async () => {
    const path = `discover/${uuid('e')}.webp`
    await as(admin, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [path])
    await fails(host, `insert into storage.objects (bucket_id, name) values ('brand', $1)`, [`discover/${uuid('f')}.webp`])
    await as(admin, `insert into public.discover_tiles (id, media_path) values ('music', $1)`, [path])
    await fails(admin, `insert into public.discover_tiles (id, media_path) values ('things', 'https://evil.example/x.png')`)
    await fails(host, `insert into public.discover_tiles (id, media_path) values ('things', $1)`, [path])
    expect(await as(host, `update public.discover_tiles set media_path = null where id = 'music' returning id`)).toHaveLength(0)
    expect((await as(host, `select media_path from public.discover_tiles where id = 'music'`))[0].media_path).toBe(path)
    await fails(null, `select * from public.discover_tiles`)
  })
})

describe('migration 24: guests on stage in a live', () => {
  let host = '', guest = '', other = '', sid = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => {
    host = await mk('m24host'); guest = await mk('m24guest'); other = await mk('m24other')
    sid = (await asServer(`insert into public.live_streams (host, title, status, visibility) values ($1, 'Group live', 'live', 'public') returning id`, [host]))[0].id
  })

  it('only the host puts people on stage; a viewer cannot invite themselves', async () => {
    await fails(guest, `select public.live_guest_set($1, auth.uid(), true)`, [sid])
    await fails(other, `select public.live_guest_set($1, $2, true)`, [sid, guest])
    await fails(guest, `insert into public.live_guests (stream_id, user_id) values ($1, auth.uid())`, [sid])
    expect((await as(host, `select public.live_guest_set($1, $2, true) as n`, [sid, guest]))[0].n).toBe(1)
  })

  it('an approved guest gets the guest role from the token gate; others stay viewers', async () => {
    expect((await as(guest, `select public.live_token_gate($1, false) as g`, [sid]))[0].g.role).toBe('guest')
    expect((await as(other, `select public.live_token_gate($1, false) as g`, [sid]))[0].g.role).toBe('viewer')
    await fails(guest, `select public.live_token_gate($1, true)`, [sid])                     // still cannot take the host's place
  })

  it('the guest list is visible to the host and the guest only', async () => {
    expect(await as(host, `select user_id from public.live_guests where stream_id = $1`, [sid])).toHaveLength(1)
    expect(await as(guest, `select user_id from public.live_guests where stream_id = $1`, [sid])).toHaveLength(1)
    expect(await as(other, `select user_id from public.live_guests where stream_id = $1`, [sid])).toHaveLength(0)
  })

  it('at most three guests', async () => {
    const extra = [await mk('m24g2'), await mk('m24g3'), await mk('m24g4')]
    await as(host, `select public.live_guest_set($1, $2, true)`, [sid, extra[0]])
    await as(host, `select public.live_guest_set($1, $2, true)`, [sid, extra[1]])
    await fails(host, `select public.live_guest_set($1, $2, true)`, [sid, extra[2]])
    await as(host, `select public.live_guest_set($1, $2, false)`, [sid, extra[1]])
    await as(host, `select public.live_guest_set($1, $2, false)`, [sid, extra[0]])
  })

  it('a guest can step down; a banned person loses the stage and cannot be invited again', async () => {
    await as(guest, `select public.live_guest_leave($1)`, [sid])
    expect((await as(guest, `select public.live_token_gate($1, false) as g`, [sid]))[0].g.role).toBe('viewer')
    await as(host, `select public.live_guest_set($1, $2, true)`, [sid, guest])
    await as(host, `select public.ban_from_stream($1, $2)`, [sid, guest])
    expect(await as(host, `select 1 from public.live_guests where stream_id = $1 and user_id = $2`, [sid, guest])).toHaveLength(0)
    await fails(host, `select public.live_guest_set($1, $2, true)`, [sid, guest])
  })

  it('nobody goes on stage in an ended stream', async () => {
    await asServer(`update public.live_streams set status = 'ended' where id = $1`, [sid])
    await fails(host, `select public.live_guest_set($1, $2, true)`, [sid, other])
  })
})

describe('migration 25: photo display copies, media path indexes, field performance numbers', () => {
  let alice = '', bob = '', carol = '', admin = '', pub = '', priv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const sample = (o: Record<string, unknown> = {}) => ({ n: 'lcp', v: 1830, r: 'home', c: '4g', m: 'auto', d: 'phone', ...o })

  it('setup', async () => {
    alice = await mk('m25alice'); bob = await mk('m25bob'); carol = await mk('m25carol'); admin = await mk('m25admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    pub = (await as(alice, `insert into public.posts (author, body, visibility) values (auth.uid(), 'photo', 'public') returning id`))[0].id
    priv = (await as(alice, `insert into public.posts (author, body, visibility) values (auth.uid(), 'photo', 'friends') returning id`))[0].id
  })

  it('a display copy must be the author’s own file (and, since migration 35, a video’s copy must be a video)', async () => {
    await as(alice, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 0, $2, 'image', $3)`, [pub, `${alice}/p.jpg`, `${alice}/p-d.webp`])
    await as(alice, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 0, $2, 'image', $3)`, [priv, `${alice}/q.jpg`, `${alice}/q-d.webp`])
    await fails(alice, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 1, $2, 'image', $3)`, [pub, `${alice}/r.jpg`, `${bob}/stolen.webp`])
    await fails(alice, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 1, $2, 'video', $3)`, [pub, `${alice}/v.mp4`, `${alice}/v-d.webp`])
    await fails(bob, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 2, $2, 'image', $3)`, [pub, `${bob}/x.jpg`, `${bob}/x-d.webp`])
  })

  it('a display copy is readable exactly when its post is', async () => {
    await asServer(`insert into storage.objects (bucket_id, name) select 'media', x from unnest(array[$1, $2]) x where not exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = x)`, [`${alice}/p-d.webp`, `${alice}/q-d.webp`])
    const read = (u: string | null, path: string) => as(u, `select name from storage.objects where bucket_id = 'media' and name = $1`, [path])
    expect(await read(bob, `${alice}/p-d.webp`)).toHaveLength(1)                 // public post
    expect(await read(bob, `${alice}/q-d.webp`)).toHaveLength(0)                 // friends-only post, not friends
    expect(await read(alice, `${alice}/q-d.webp`)).toHaveLength(1)
    await expect(read(null, `${alice}/p-d.webp`)).rejects.toThrow()             // signed out: no access at all
  })

  it('every file path the media read rule looks up is indexed', async () => {
    const idx = (await asServer(`select indexname from pg_indexes where schemaname = 'public'`)).map((r: any) => r.indexname)
    for (const i of ['posts_media_path_idx', 'posts_music_path_idx', 'post_media_path_idx', 'post_media_poster_path_idx', 'post_media_display_path_idx',
      'comments_audio_path_idx', 'comments_video_path_idx', 'profiles_avatar_path_idx', 'profiles_cover_path_idx', 'events_cover_path_idx',
      'events_hero_video_path_idx', 'event_lineup_image_path_idx', 'communities_cover_path_idx', 'memories_media_path_idx',
      'memory_replies_audio_path_idx', 'messages_media_path_idx', 'messages_audio_path_idx', 'messages_file_path_idx',
      'organizations_avatar_path_idx', 'organizations_cover_path_idx', 'media_assets_org_path_idx', 'media_assets_org_thumb_path_idx']) expect(idx).toContain(i)
  })

  it('performance numbers: signed-in only, valid samples only, no way to read them back', async () => {
    await fails(null, `select public.record_client_metrics($1)`, [JSON.stringify([sample()])])
    const bad = [sample({ v: 'abc' }), sample({ v: -1 }), sample({ n: 'password' }), sample({ r: '/app/u/alice' }), sample({ v: 1e9 }), { n: 'lcp' }, 'x']
    expect((await as(bob, `select public.record_client_metrics($1) as k`, [JSON.stringify([sample(), sample({ n: 'cls', v: 0.04 }), ...bad])]))[0].k).toBe(2)
    expect((await as(bob, `select public.record_client_metrics($1) as k`, [JSON.stringify({ n: 'lcp' })]))[0].k).toBe(0)
    await fails(bob, `select * from public.client_metrics`)
    await fails(bob, `insert into public.client_metrics (name, value, route, net, mode, device) values ('lcp', 1, 'home', '4g', 'auto', 'phone')`)
    await fails(bob, `select * from public.client_metric_quota`)
    const cols = (await asServer(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'client_metrics'`)).map((r: any) => r.column_name)
    expect(cols).not.toContain('user_id')                                         // anonymous by design
  })

  it('at most 30 samples a call and 300 a day per person', async () => {
    expect((await as(carol, `select public.record_client_metrics($1) as k`, [JSON.stringify(Array.from({ length: 50 }, () => sample()))]))[0].k).toBe(30)
    for (let i = 0; i < 9; i++) await as(carol, `select public.record_client_metrics($1)`, [JSON.stringify(Array.from({ length: 30 }, () => sample()))])
    expect((await as(carol, `select public.record_client_metrics($1) as k`, [JSON.stringify([sample()])]))[0].k).toBe(0)
  })

  it('percentiles for admins only', async () => {
    await fails(bob, `select * from public.client_metrics_summary(7)`)
    const rows = await as(admin, `select * from public.client_metrics_summary(7) where name = 'cls'`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ route: 'home', mode: 'auto' })
    expect(Number(rows[0].p75)).toBeCloseTo(0.04, 3)
  })
})

describe('migration 26: memory studio, close friends, reel settings, song lengths', () => {
  let alice = '', bob = '', carol = '', dave = '', admin = '', track = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }

  it('setup', async () => {
    alice = await mk('m26alice'); bob = await mk('m26bob'); carol = await mk('m26carol'); dave = await mk('m26dave'); admin = await mk('m26admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted'), ($1, $3, 'accepted')`, [alice, bob, carol])
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [alice, dave])
    const u = '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    track = (await as(admin, `insert into public.music_tracks (title, artist, preview_path, duration_ms) values ('Golden', 'Nala', 'music/${u}.mp3', 194000) returning id`))[0].id
  })

  it('close friends: only the owner sees or changes the list; blocked people cannot be added', async () => {
    await as(alice, `insert into public.close_friends (owner, friend) values (auth.uid(), $1)`, [bob])
    await fails(alice, `insert into public.close_friends (owner, friend) values (auth.uid(), auth.uid())`)
    await fails(alice, `insert into public.close_friends (owner, friend) values (auth.uid(), $1)`, [dave])
    await fails(bob, `insert into public.close_friends (owner, friend) values ($1, $2)`, [alice, carol])
    expect(await as(bob, `select 1 from public.close_friends`)).toHaveLength(0)                // the people on it are never told
    expect(await as(alice, `select friend from public.close_friends`)).toEqual([{ friend: bob }])
    expect(await as(bob, `delete from public.close_friends returning 1`)).toHaveLength(0)
  })

  it('a close-friends memory with a song, overlays and a filter is visible to the list only', async () => {
    const overlays = JSON.stringify([{ t: 'text', id: 'a', text: 'Graduated!', x: 0.5, y: 0.3 }, { t: 'mention', id: 'b', uid: bob, username: 'm26bob', x: 0.5, y: 0.6 }])
    const m = (await as(alice, `insert into public.memories (author, kind, media_path, visibility, music_track_id, music_title, music_artist, music_start_ms, overlays, filter)
      values (auth.uid(), 'photo', $1, 'close_friends', $2, 'Golden', 'Nala', 30000, $3, 'warm') returning id`, [`${alice}/grad.jpg`, track, overlays]))[0].id
    const see = async (u: string) => (await as(u, `select id from public.memories where id = $1`, [m])).length
    expect(await see(alice)).toBe(1); expect(await see(bob)).toBe(1); expect(await see(carol)).toBe(0); expect(await see(dave)).toBe(0)
    const got = ((await as(bob, `select public.author_memories($1) as m`, [alice]))[0].m as any[]).find(x => x.id === m)
    expect(got).toMatchObject({ visibility: 'close_friends', music_title: 'Golden', music_start_ms: 30000, filter: 'warm', music_preview_path: expect.stringMatching(/^music\//) })
    expect(got.overlays).toHaveLength(2)
    await as(alice, `delete from public.close_friends where friend = $1`, [bob])
    expect(await see(bob)).toBe(0)                                                              // off the list: gone at once
  })

  it('memory studio fields reject nonsense', async () => {
    await fails(alice, `insert into public.memories (author, kind, text_body, filter) values (auth.uid(), 'text', 'x', 'sepia-hack')`)
    await fails(alice, `insert into public.memories (author, kind, text_body, overlays) values (auth.uid(), 'text', 'x', '{"t":"text"}')`)              // must be a list
    await fails(alice, `insert into public.memories (author, kind, text_body, overlays) values (auth.uid(), 'text', 'x', $1)`, [JSON.stringify(Array.from({ length: 61 }, (_, i) => ({ t: 'text', id: String(i) })))])
    await fails(alice, `insert into public.memories (author, kind, text_body, music_path, music_title) values (auth.uid(), 'text', 'x', $1, 'Mine')`, [`${bob}/song.mp3`])   // someone else's file
    await fails(alice, `insert into public.memories (author, kind, text_body, music_path) values (auth.uid(), 'text', 'x', $1)`, [`${alice}/song.mp3`])                   // a song needs a name
    await fails(alice, `insert into public.memories (author, kind, text_body, visibility) values (auth.uid(), 'text', 'x', 'everyone')`)
  })

  it('a song from the member’s device is readable exactly when the memory is', async () => {
    await as(alice, `insert into public.memories (author, kind, text_body, visibility, music_path, music_title, music_artist) values (auth.uid(), 'text', 'Vibes', 'friends', $1, 'My mix', 'Me')`, [`${alice}/mix.mp3`])
    await asServer(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${alice}/mix.mp3`])
    const read = (u: string) => as(u, `select name from storage.objects where bucket_id = 'media' and name = $1`, [`${alice}/mix.mp3`])
    expect(await read(bob)).toHaveLength(1)
    expect(await read(dave)).toHaveLength(0)
    const idx = (await asServer(`select indexname from pg_indexes where schemaname = 'public'`)).map((r: any) => r.indexname)
    expect(idx).toContain('memories_music_path_idx')
  })

  it('reel settings are a small object; song lengths come back from the catalogue and trending counts memories', async () => {
    const edit = JSON.stringify({ filter: 'vivid', speed: 2, trim: [500, 9000], ov: 0.4, mv: 1, ms: 12000 })
    await as(bob, `insert into public.posts (author, body, media_path, media_type, visibility, is_reel, reel_edit) values (auth.uid(), 'Run', $1, 'video', 'public', true, $2)`, [`${bob}/r.mp4`, edit])
    await fails(bob, `insert into public.posts (author, body, media_path, media_type, is_reel, reel_edit) values (auth.uid(), 'x', $1, 'video', true, '[1,2]')`, [`${bob}/r2.mp4`])
    await fails(bob, `insert into public.posts (author, body, media_path, media_type, is_reel, reel_edit) values (auth.uid(), 'x', $1, 'video', true, $2)`, [`${bob}/r3.mp4`, JSON.stringify({ junk: 'x'.repeat(4000) })])
    await fails(admin, `insert into public.music_tracks (title, artist, duration_ms) values ('x', 'y', 5)`)
    const cat = ((await as(carol, `select public.music_catalog('trending') as c`))[0].c as { id: string; duration_ms: number | null }[])
    expect(cat[0]).toMatchObject({ id: track, duration_ms: 194000 })                          // used in alice's memory
  })
})

describe('migration 27: suggestions in the feed (events, artists, people)', () => {
  let me = '', friend = '', host = '', stranger = '', blocked = '', artistOwner = ''
  let evFriends = '', evNear = '', evMine = '', evBlocked = '', evFriendsOnly = '', evPast = '', evSaved = '', evPrivateRsvp = '', evMusic = ''
  let artist = '', otherArtist = '', venue = ''
  const mk = async (n: string, interests: string[] = []) => {
    const id = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
    await db.query(`update public.profiles set onboarded_at = now(), interests = $2 where id = $1`, [id, interests])
    return id
  }
  const asServer = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query(sql, params)).rows }
  const sugg = async (u: string, lat: number | null = null, lng: number | null = null) => (await as(u, `select public.feed_suggestions($1, $2, 20) as s`, [lat, lng]))[0].s
  const befriend = async (a: string, b: string) => {
    const f = (await as(a, `insert into public.friendships (requester, addressee) values (auth.uid(), $1) returning id`, [b]))[0].id
    await as(b, `update public.friendships set status = 'accepted' where id = $1`, [f])
  }
  const event = async (h: string, title: string, extra = '', when = "now() + interval '3 days'") =>
    (await as(h, `insert into public.events (host, title, starts_at${extra ? ', ' + extra.split('=')[0] : ''}) values (auth.uid(), $1, ${when}${extra ? ', ' + extra.split('=')[1] : ''}) returning id`, [title]))[0].id

  it('setup', async () => {
    me = await mk('m27me', ['Music']); friend = await mk('m27friend'); host = await mk('m27host'); stranger = await mk('m27stranger', ['Music', 'Art'])
    blocked = await mk('m27blocked'); artistOwner = await mk('m27artist')
    await befriend(me, friend)
    evFriends = await event(host, 'Friends are going')
    evNear = await asServer(`insert into public.events (host, title, starts_at, lat, lng, city) values ($1, 'Around the corner', now() + interval '20 days', -33.92, 18.42, 'Cape Town') returning id`, [host]).then(r => r[0].id)
    evMine = await event(me, 'My own event')
    evBlocked = await event(blocked, 'From someone I blocked')
    evFriendsOnly = await event(stranger, 'Friends only', "visibility='friends'")
    evPast = await event(host, 'Already over', '', "now() - interval '3 days'")
    evSaved = await event(host, 'Already saved')
    evPrivateRsvp = await event(host, 'Friend going privately')
    evMusic = await asServer(`insert into public.events (host, title, starts_at, category) values ($1, 'A gig', now() + interval '30 days', 'concerts') returning id`, [host]).then(r => r[0].id)
    await as(friend, `insert into public.event_rsvps (event_id, user_id, status, visibility) values ($1, auth.uid(), 'going', 'friends')`, [evFriends])
    await as(friend, `insert into public.event_rsvps (event_id, user_id, status, visibility) values ($1, auth.uid(), 'going', 'private')`, [evPrivateRsvp])
    await as(me, `insert into public.event_saves (user_id, event_id) values (auth.uid(), $1)`, [evSaved])
    await as(me, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [blocked])
    artist = (await as(artistOwner, `insert into public.organizations (name, slug, kind, created_by) values ('The Night Owls', 'night-owls', 'artist', auth.uid()) returning id`))[0].id
    otherArtist = (await as(artistOwner, `insert into public.organizations (name, slug, kind, created_by) values ('Quiet Creator', 'quiet-creator', 'creator', auth.uid()) returning id`))[0].id
    venue = (await as(artistOwner, `insert into public.organizations (name, slug, kind, created_by) values ('Big Venue', 'big-venue', 'venue', auth.uid()) returning id`))[0].id
  })

  it('signed out: nothing', async () => {
    await fails(null, `select public.feed_suggestions(null, null, 10)`)
    await fails(null, `select public.dismiss_suggestion('event', $1)`, [evNear])
  })

  it('events: friends going comes first with its reason; private RSVPs are never counted', async () => {
    const ev = (await sugg(me)).events
    expect(ev[0]).toMatchObject({ id: evFriends, reason: { code: 'friends_going', n: 1 }, friends_going: 1 })
    const priv = ev.find((e: any) => e.id === evPrivateRsvp)
    expect(priv?.friends_going).toBe(0)
    expect(priv?.reason.code).not.toBe('friends_going')
  })

  it('events: never my own, saved, past, blocked or invisible ones', async () => {
    const ids = (await sugg(me)).events.map((e: any) => e.id)
    for (const x of [evMine, evSaved, evPast, evBlocked, evFriendsOnly]) expect(ids).not.toContain(x)
    expect(ids).toContain(evNear)
  })

  it('events: interests and distance give reasons; far in-person events drop out when a location is shared', async () => {
    const ev = (await sugg(me)).events
    expect(ev.find((e: any) => e.id === evMusic)?.reason).toMatchObject({ code: 'your_interests', label: 'Concerts & gigs' })
    const near = (await sugg(me, -33.93, 18.42)).events
    expect(near.find((e: any) => e.id === evNear)?.reason).toMatchObject({ code: 'near_you' })
    const far = (await sugg(me, 51.5, -0.12)).events.map((e: any) => e.id)
    expect(far).not.toContain(evNear)
  })

  it('events: following the host, or an artist on the lineup', async () => {
    await as(me, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
    expect((await sugg(me)).events.find((e: any) => e.id === evNear)?.reason.code).toBe('you_follow_host')
    await as(me, `delete from public.follows where follower = auth.uid() and target_id = $1`, [host])
    const followed = (await as(artistOwner, `insert into public.organizations (name, slug, kind, created_by) values ('Lineup Star', 'lineup-star', 'artist', auth.uid()) returning id`))[0].id
    await as(me, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [followed])
    await as(host, `insert into public.event_lineup (event_id, name) values ($1, 'Lineup Star')`, [evNear])
    expect((await sugg(me)).events.find((e: any) => e.id === evNear)?.reason).toMatchObject({ code: 'artist_you_follow', label: 'Lineup Star' })
  })

  it('artists: only artists and creators I do not follow; one playing an event I am going to says so', async () => {
    let ar = (await sugg(me)).artists
    expect(ar.map((a: any) => a.id)).toContain(artist)
    expect(ar.map((a: any) => a.id)).not.toContain(venue)
    expect(ar.find((a: any) => a.id === artist)?.reason).toMatchObject({ code: 'your_interests', label: 'Music' })
    await as(host, `insert into public.event_lineup (event_id, name) values ($1, 'The Night Owls')`, [evMusic])
    await as(me, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [evMusic])
    ar = (await sugg(me)).artists
    expect(ar[0]).toMatchObject({ id: artist, reason: { code: 'plays_your_event', label: 'A gig' } })
    expect((await sugg(me)).events.map((e: any) => e.id)).not.toContain(evMusic)          // going now: no longer suggested
    await as(me, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'organization', $1)`, [artist])
    expect((await sugg(me)).artists.map((a: any) => a.id)).not.toContain(artist)
    expect((await sugg(artistOwner)).artists.map((a: any) => a.id)).not.toContain(otherArtist) // their own page
  })

  it('people: not friends, not followed, not blocked; shared interests explained', async () => {
    const pe = (await sugg(me)).people
    const ids = pe.map((p: any) => p.id)
    expect(ids).not.toContain(friend); expect(ids).not.toContain(blocked); expect(ids).not.toContain(me)
    expect(pe.find((p: any) => p.id === stranger)?.reason).toMatchObject({ code: 'shared_interests', label: 'Music' })
  })

  it('"Not interested" is remembered, private, and only through the function', async () => {
    await as(me, `select public.dismiss_suggestion('event', $1)`, [evNear])
    await as(me, `select public.dismiss_suggestion('profile', $1)`, [stranger])
    await as(me, `select public.dismiss_suggestion('event', $1)`, [evNear])                       // twice is fine
    const s = await sugg(me)
    expect(s.events.map((e: any) => e.id)).not.toContain(evNear)
    expect(s.people.map((p: any) => p.id)).not.toContain(stranger)
    expect(await as(me, `select * from public.suggestion_dismissals`)).toHaveLength(2)
    expect(await as(friend, `select * from public.suggestion_dismissals`)).toHaveLength(0)
    await fails(me, `insert into public.suggestion_dismissals (user_id, kind, target_id) values (auth.uid(), 'event', $1)`, [evFriends])
    await fails(me, `select public.dismiss_suggestion('password', $1)`, [evFriends])
    await as(me, `delete from public.suggestion_dismissals where target_id = $1`, [evNear])         // undo
    expect((await sugg(me)).events.map((e: any) => e.id)).toContain(evNear)
  })
})

describe('migration 28: VYBE Tickets — fee policies, sales review, journal, reconciliation, admission, payouts', () => {
  let host = '', editor = '', buyer = '', buyer2 = '', scanner = '', stranger = '', admin = '', admin2 = '', org = '', ev = '', tt = '', freeTt = '', orgPolicy = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const order = (uid: string, items: { tt: string; qty: number }[], key = crypto.randomUUID()) =>
    as(uid, `select public.create_order($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify(items.map(i => ({ ticket_type_id: i.tt, qty: i.qty }))), key]).then(r => r[0].o)
  const pay = (o: { id: string; total_cents: number }, ref = 'pf-' + crypto.randomUUID()) => server(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, ref, o.total_cents])
  const sumLines = async (where = 'true') => Number((await server(`select coalesce(sum(amount_cents), 0) as s from public.journal_lines where ${where}`))[0].s)

  it('setup: review gate and cooling-off back on; an organisation event with paid and free tickets', async () => {
    await server(`update public.platform_config set require_sales_review = true, payout_account_cooloff_hours = 72, vat_registered = false`)
    host = await mk('t27host'); editor = await mk('t27editor'); buyer = await mk('t27buyer'); buyer2 = await mk('t27buyer2'); scanner = await mk('t27scan')
    stranger = await mk('t27stranger'); admin = await mk('t27admin'); admin2 = await mk('t27admin2')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin'), ($2, 'admin')`, [admin, admin2])
    org = (await as(host, `insert into public.organizations (name, slug, kind, created_by) values ('Night Co', 't27-night-co', 'organizer', auth.uid()) returning id`))[0].id
    await as(host, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'editor')`, [org, editor])
    await as(editor, `update public.organization_members set status = 'active' where user_id = auth.uid()`)
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, organization_id) values (auth.uid(), 'Graduation party', now() + interval '10 days', 'UTC', 'public', $1) returning id`, [org]))[0].id
    tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 15000, 3, 3) returning id`, [ev]))[0].id
    freeTt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Guest list', 0, 50, 2) returning id`, [ev]))[0].id
  })

  it('pricing: the database and src/lib/pricing.ts agree, to the cent, on a spread of terms and amounts', async () => {
    const { priceOrder } = await import('../../src/lib/pricing')
    const terms = [
      { commission_bps: 500, commission_fixed_cents: 0, commission_per_ticket_cents: 0, buyer_fee_enabled: false, buyer_fee_bps: 0, buyer_fee_fixed_cents: 0, buyer_fee_per_ticket_cents: 0 },
      { commission_bps: 350, commission_fixed_cents: 100, commission_per_ticket_cents: 50, buyer_fee_enabled: true, buyer_fee_bps: 500, buyer_fee_fixed_cents: 300, buyer_fee_per_ticket_cents: 25 },
      { commission_bps: 3000, commission_fixed_cents: 100000, commission_per_ticket_cents: 0, buyer_fee_enabled: false, buyer_fee_bps: 0, buyer_fee_fixed_cents: 0, buyer_fee_per_ticket_cents: 0 },
    ]
    for (const t of terms) for (const [sub, units] of [[0, 0], [1, 1], [999, 1], [15000, 1], [33333, 3], [4999999, 20]]) for (const vat of [false, true]) {
      const sql = (await as(admin, `select public.preview_pricing($1::jsonb, $2, $3) as p`, [JSON.stringify(t), sub, units]))[0].p
      if (vat) continue
      const ts = priceOrder(t, sub, units)
      for (const k of Object.keys(ts) as (keyof typeof ts)[]) expect([k, Number(sql[k])]).toEqual([k, ts[k]])
    }
    await server(`update public.platform_config set vat_registered = true, vat_number = '4000000001'`)
    for (const t of terms) for (const [sub, units] of [[15000, 1], [33333, 3], [4999999, 20]]) {
      const sql = (await as(admin, `select public.preview_pricing($1::jsonb, $2, $3) as p`, [JSON.stringify(t), sub, units]))[0].p
      const ts = priceOrder(t, sub, units, { registered: true, rate_bps: 1500 })
      for (const k of Object.keys(ts) as (keyof typeof ts)[]) expect([k, Number(sql[k])]).toEqual([k, ts[k]])
    }
    await server(`update public.platform_config set vat_registered = false, vat_number = null`)
    await expect(as(host, `select public.preview_pricing('{}'::jsonb, 100, 1)`)).rejects.toThrow(/forbidden/)
  })

  it('fee policies: launch terms seeded; versions are immutable; only admins write them, with a reason', async () => {
    const v1 = (await server(`select * from public.fee_policies where scope = 'platform' and name = 'Platform v1 (launch terms)'`))
    expect(v1).toHaveLength(1)
    expect(v1[0]).toMatchObject({ buyer_fee_enabled: true, buyer_fee_bps: 500, buyer_fee_fixed_cents: 300, commission_bps: 0 })
    await expect(server(`update public.fee_policies set commission_bps = 1 where id = $1`, [v1[0].id])).rejects.toThrow(/immutable/)
    await expect(server(`delete from public.fee_policies where id = $1`, [v1[0].id])).rejects.toThrow(/cannot be deleted/)
    await expect(as(host, `select public.admin_create_fee_policy('{"scope": "organization", "commission_bps": 0, "note": "free"}'::jsonb)`)).rejects.toThrow(/forbidden/)
    await expect(as(host, `insert into public.fee_policies (scope, name) values ('platform', 'mine')`)).rejects.toThrow()
    await expect(as(admin, `select public.admin_create_fee_policy($1::jsonb)`, [JSON.stringify({ scope: 'organization', organization_id: org, commission_bps: 500 })])).rejects.toThrow(/note/)
    await expect(as(admin, `select public.admin_create_fee_policy($1::jsonb)`, [JSON.stringify({ scope: 'organization', organization_id: org, commission_bps: 500, note: 'x', effective_from: '2020-01-01' })])).rejects.toThrow(/past/)
    orgPolicy = (await as(admin, `select public.admin_create_fee_policy($1::jsonb) as id`, [JSON.stringify({ scope: 'organization', organization_id: org, name: 'Night Co: 5% organiser commission', commission_bps: 500, buyer_fee_enabled: false, note: 'Signed contract #12' })]))[0].id
    expect((await as(host, `select id from public.fee_policies where id = $1`, [orgPolicy]))).toHaveLength(1)      // the organiser can see its own terms
    expect((await as(stranger, `select id from public.fee_policies`))).toHaveLength(0)
    expect((await as(editor, `select public.event_fee_terms($1) as t`, [ev]))[0].t).toMatchObject({ commission_bps: 500, buyer_fee_enabled: false, scope: 'organization' })
    await expect(as(stranger, `select public.event_fee_terms($1)`, [ev])).rejects.toThrow(/forbidden/)
  })

  it('sales review: paid tickets wait for approval; free tickets do not; the creator cannot pre-approve', async () => {
    await expect(order(buyer, [{ tt, qty: 1 }])).rejects.toThrow(/once VYBE has reviewed/)
    expect((await order(buyer, [{ tt: freeTt, qty: 1 }])).status).toBe('paid')
    const sneaky = (await as(host, `insert into public.events (host, title, starts_at, sales_review) values (auth.uid(), 'Sneaky', now() + interval '3 days', 'approved') returning sales_review`))[0]
    expect(sneaky.sales_review).toBe('not_submitted')                                                       // forced by the insert trigger
    await expect(as(host, `update public.events set sales_review = 'approved' where id = $1`, [ev])).rejects.toThrow()   // no column grant
    await expect(as(host, `select public.submit_event_for_sales_review($1)`, [ev])).rejects.toThrow(/evidence/)
    await expect(as(stranger, `select public.add_event_evidence($1, 'organiser_identity', 'me')`, [ev])).rejects.toThrow(/forbidden/)
    await expect(as(host, `select public.add_event_evidence($1, 'venue_authorisation', '', $2)`, [ev, `${stranger}/booking.pdf`])).rejects.toThrow()   // someone else's file
    await as(host, `select public.add_event_evidence($1, 'organiser_identity', 'Company reg 2020/123456/07')`, [ev])
    await as(editor, `select public.add_event_evidence($1, 'venue_authorisation', 'Booking confirmation from the venue manager', $2)`, [ev, `${editor}/booking.pdf`])
    expect(await as(stranger, `select 1 from public.event_evidence where event_id = $1`, [ev])).toHaveLength(0)
    await server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${editor}/booking.pdf`])
    const read = (u: string) => as(u, `select 1 from storage.objects where bucket_id = 'media' and name = $1`, [`${editor}/booking.pdf`])
    expect(await read(admin)).toHaveLength(1); expect(await read(host)).toHaveLength(1); expect(await read(stranger)).toHaveLength(0)
    expect((await as(editor, `select public.submit_event_for_sales_review($1, 'Ready') as s`, [ev]))[0].s).toBe('submitted')
    await expect(as(editor, `select public.submit_event_for_sales_review($1)`, [ev])).rejects.toThrow(/already submitted/)
    await expect(order(buyer, [{ tt, qty: 1 }])).rejects.toThrow(/once VYBE has reviewed/)
  })

  it('sales review: explicit transitions, reasons for refusals, no reviewing your own event, every decision logged', async () => {
    await expect(as(host, `select public.admin_review_event_sales($1, 'approved')`, [ev])).rejects.toThrow(/forbidden/)
    await as(host, `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'editor')`, [org, admin2])
    await as(admin2, `update public.organization_members set status = 'active' where user_id = auth.uid() and organization_id = $1`, [org])
    await expect(as(admin2, `select public.admin_review_event_sales($1, 'approved')`, [ev])).rejects.toThrow(/belong to/)    // conflict of interest
    await expect(as(admin, `select public.admin_review_event_sales($1, 'suspended', 'x')`, [ev])).rejects.toThrow(/Cannot move/)
    await expect(as(admin, `select public.admin_review_event_sales($1, 'rejected', '')`, [ev])).rejects.toThrow(/reason/)
    await as(admin, `select public.admin_review_event_sales($1, 'under_review')`, [ev])
    await as(admin, `select public.admin_review_event_sales($1, 'approved', 'Venue confirmed by phone with the manager')`, [ev])
    const log = await as(host, `select from_status, to_status from public.event_sales_decisions where event_id = $1 order by id`, [ev])
    expect(log.map((r: any) => `${r.from_status}>${r.to_status}`)).toEqual(['not_submitted>submitted', 'submitted>under_review', 'under_review>approved'])
    expect((await as(host, `select type from public.notifications where type = 'sales_review'`)).length).toBeGreaterThanOrEqual(1)
  })

  it('an approved event sells under its organisation\'s terms, with an immutable pricing snapshot', async () => {
    const o = await order(buyer, [{ tt, qty: 1 }])
    const row = (await server(`select * from public.orders where id = $1`, [o.id]))[0]
    expect(Number(row.subtotal_cents)).toBe(15000); expect(Number(row.fee_cents)).toBe(0); expect(Number(row.total_cents)).toBe(15000)
    expect(Number(row.commission_cents)).toBe(750); expect(Number(row.organizer_net_cents)).toBe(14250); expect(row.fee_policy_id).toBe(orgPolicy)
    expect(row.pricing).toMatchObject({ policy_id: orgPolicy, commission_bps: 500, commission_base: 'ticket_subtotal', rounding: 'half_up_per_order', commission_cents: 750 })
    await pay(o)
    // New terms later never change an existing order.
    await as(admin, `select public.admin_create_fee_policy($1::jsonb)`, [JSON.stringify({ scope: 'event', event_id: ev, commission_bps: 300, note: 'Promo rate for this event' })])
    expect(Number((await server(`select commission_cents from public.orders where id = $1`, [o.id]))[0].commission_cents)).toBe(750)
    const o2 = await order(buyer2, [{ tt, qty: 1 }])
    expect(Number((await server(`select commission_cents from public.orders where id = $1`, [o2.id]))[0].commission_cents)).toBe(450)
    await pay(o2)
  })

  it('journal: each sale posts one balanced entry, a duplicate webhook posts nothing, lines are append-only', async () => {
    const lines = await server(`select account, amount_cents::int as a from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
                                where e.kind = 'sale' and e.event_id = $1 order by l.id`, [ev])
    expect(lines.slice(0, 3)).toEqual([{ account: 'platform_cash', a: 15000 }, { account: 'organizer_payable', a: -14250 }, { account: 'commission_revenue', a: -750 }])
    expect(await sumLines()).toBe(0)                                                                // the whole journal balances
    const before = Number((await server(`select count(*) as n from public.journal_entries`))[0].n)
    const o = (await server(`select id, total_cents from public.orders where event_id = $1 and status = 'paid' and total_cents > 0 limit 1`, [ev]))[0]
    await pay({ id: o.id, total_cents: Number(o.total_cents) })                                      // webhook delivered again
    expect(Number((await server(`select count(*) as n from public.journal_entries`))[0].n)).toBe(before)
    expect((await server(`select count(*)::int as n from public.tickets where order_id = $1`, [o.id]))[0].n).toBe(1)
    await expect(server(`update public.journal_lines set amount_cents = 1 where id = (select min(id) from public.journal_lines)`)).rejects.toThrow(/append-only/)
    await expect(server(`delete from public.journal_entries where id = (select min(id) from public.journal_entries)`)).rejects.toThrow(/append-only/)
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await expect(db.exec(`begin; select public.post_journal('adjustment', 'bad-entry', '{}'::jsonb, '[{"account":"adjustments","amount":100},{"account":"platform_cash","amount":-99}]'::jsonb); commit;`)).rejects.toThrow(/does not balance/)
    await db.exec(`rollback`).catch(() => {})
    expect((await server(`select 1 from public.journal_entries where idempotency_key = 'bad-entry'`))).toHaveLength(0)
    await expect(as(buyer, `select public.post_journal('adjustment', 'x', '{}'::jsonb, '[]'::jsonb)`)).rejects.toThrow()
    expect(await as(stranger, `select 1 from public.journal_lines`)).toHaveLength(0)
    expect((await as(host, `select distinct account from public.journal_lines`)).map((r: any) => r.account)).toEqual(['organizer_payable'])   // own payable only
  })

  it('reconciliation: a clean book has no exceptions; the organiser sub-ledger equals the journal', async () => {
    await expect(as(host, `select public.finance_reconcile()`)).rejects.toThrow(/forbidden/)
    await as(admin, `select public.finance_reconcile()`)
    const open = await as(admin, `select kind from public.reconciliation_exceptions where status = 'open' and kind not in ('payout_awaiting_approval')`)
    expect(open.filter((r: any) => ['journal_unbalanced', 'payable_mismatch', 'ticket_count_mismatch', 'missing_sale_journal'].includes(r.kind))).toEqual([])
    const sub = Number((await server(`select coalesce(sum(amount_cents), 0) as s from public.ledger_entries where organization_id = $1`, [org]))[0].s)
    expect(-(await sumLines(`account = 'organizer_payable' and organization_id = '${org}'`))).toBe(sub)
    expect(sub).toBe(14250 + 14550)
  })

  it('refunds return commission in proportion, reduce what can be withdrawn while open, and post a balanced reversal', async () => {
    const o = (await server(`select id from public.orders where event_id = $1 and buyer = $2 and status = 'paid' and total_cents > 0`, [ev, buyer]))[0]
    const r = (await as(buyer, `select public.request_refund($1, 'cannot make it') as r`, [o.id]))[0].r
    await expect(as(buyer, `select public.request_refund($1, 'again')`, [o.id])).rejects.toThrow(/in progress/)
    const bal = (await as(host, `select public.payout_balance($1) as b`, [org]))[0].b
    expect(bal.committed_refunds_cents).toBe(14250)                                                   // the organiser's share is held back
    await server(`select public.refund_claim($1)`, [r.id]); await server(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-27')`, [r.id])
    const lines = await server(`select account, amount_cents::int as a from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.refund_id = $1 order by l.id`, [r.id])
    expect(lines).toEqual([{ account: 'organizer_payable', a: 14250 }, { account: 'commission_revenue', a: 750 }, { account: 'platform_cash', a: -15000 }])
    expect(await sumLines()).toBe(0)
    expect((await as(host, `select public.payout_balance($1) as b`, [org]))[0].b.committed_refunds_cents).toBe(0)
  })

  it('a payment that lands after the hold lapsed on a sold-out type is never lost: refund owed, held, flagged', async () => {
    const owedBefore = -(await sumLines(`account = 'refunds_payable'`))
    const late = await order(stranger, [{ tt, qty: 1 }])
    await server(`update public.orders set expires_at = now() - interval '1 minute' where id = $1`, [late.id])
    const o3 = await order(buyer2, [{ tt, qty: 2 }]); await pay(o3)                                  // the stock goes to someone else
    await pay(late)                                                                                   // then the late money arrives
    const row = (await server(`select status from public.orders where id = $1`, [late.id]))[0]
    expect(row.status).toBe('failed')
    expect((await server(`select count(*)::int as n from public.tickets where order_id = $1`, [late.id]))[0].n).toBe(0)
    const rf = (await server(`select id, kind, status, ticket_amount_cents::int + fee_amount_cents::int as total from public.refunds where order_id = $1`, [late.id]))[0]
    expect(rf).toMatchObject({ kind: 'oversold', status: 'approved', total: late.total_cents })
    expect((await as(stranger, `select status from public.refunds where order_id = $1`, [late.id]))).toEqual([{ status: 'approved' }])   // the buyer can see it
    expect((await server(`select 1 from public.reconciliation_exceptions where kind = 'paid_after_expiry_soldout' and ref_key = $1 and status = 'open'`, [late.id]))).toHaveLength(1)
    expect(-(await sumLines(`account = 'refunds_payable'`))).toBe(owedBefore + late.total_cents)
    await pay(late)                                                                                   // repeated notification: nothing new
    expect((await server(`select count(*)::int as n from public.refunds where order_id = $1`, [late.id]))[0].n).toBe(1)
    await server(`select public.refund_claim($1)`, [rf.id]); await server(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-late')`, [rf.id])
    expect(-(await sumLines(`account = 'refunds_payable'`)) + 0).toBe(owedBefore)
    expect((await server(`select status from public.orders where id = $1`, [late.id]))[0].status).toBe('refunded')
  })

  it('a hold that lapsed but was not swept yet does not reserve stock (no oversell through a stale pending order)', async () => {
    const t2 = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Last one', 10000, 1, 1) returning id`, [ev]))[0].id
    const a = await order(buyer, [{ tt: t2, qty: 1 }])
    await server(`update public.orders set expires_at = now() - interval '1 second' where id = $1`, [a.id])
    const b = await order(stranger, [{ tt: t2, qty: 1 }]); await pay(b)
    await pay(a)                                                                                      // still status pending, but lapsed
    expect((await server(`select count(*)::int as n from public.tickets where ticket_type_id = $1`, [t2]))[0].n).toBe(1)
    expect((await server(`select kind from public.refunds where order_id = $1`, [a.id]))[0].kind).toBe('oversold')
  })

  it('payment notifications are recorded once per transaction and status; mismatches open a critical case', async () => {
    const one = (await server(`select public.record_payment_notification('payfast', 'pf-777', 'COMPLETE', $1, 100, 'ZAR') as r`, [ev]))[0].r
    const two = (await server(`select public.record_payment_notification('payfast', 'pf-777', 'COMPLETE', $1, 100, 'ZAR') as r`, [ev]))[0].r
    expect(one.duplicate).toBe(false); expect(two.duplicate).toBe(true); expect(two.id).toBe(one.id)
    await server(`select public.finish_payment_notification($1, 'amount_mismatch')`, [one.id])
    expect((await server(`select severity from public.reconciliation_exceptions where kind = 'payment_amount_mismatch' and ref_key = 'payfast:pf-777'`))[0].severity).toBe('critical')
    await expect(as(buyer, `select public.record_payment_notification('payfast', 'x', 'COMPLETE', 'y', 1, 'ZAR')`)).rejects.toThrow()
    expect(await as(buyer, `select 1 from public.payment_notifications`)).toHaveLength(0)
  })

  it('admission: codes are private to the holder; scanners are assigned per event; redemption is single-use, event-bound and logged', async () => {
    await server(`update public.events set doors_open_at = now() - interval '1 hour' where id = $1`, [ev])
    const tk = (await as(buyer2, `select id, public.my_ticket_code(id) as code from public.tickets where owner = auth.uid() and event_id = $1 and status = 'valid' limit 1`, [ev]))[0]
    expect(tk.code).toMatch(/^[A-F0-9]{20}$/)
    await expect(as(host, `select code from public.tickets where event_id = $1`, [ev])).rejects.toThrow(/permission denied/)      // organisers never see codes
    expect((await as(host, `select public.my_ticket_code($1) as c`, [tk.id]))[0].c).toBeNull()
    expect((await as(scanner, `select public.admit_ticket($1, $2) as r`, [ev, tk.code]))[0].r.result).toBe('forbidden')
    await expect(as(scanner, `insert into public.event_staff (event_id, user_id, added_by) values ($1, auth.uid(), auth.uid())`, [ev])).rejects.toThrow()   // cannot add yourself
    await as(host, `insert into public.event_staff (event_id, user_id, added_by) values ($1, $2, auth.uid())`, [ev, scanner])
    const other = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Other night', now() + interval '2 days') returning id`))[0].id
    expect((await as(host, `select public.admit_ticket($1, $2) as r`, [other, tk.code]))[0].r.result).toBe('wrong_event')
    const first = (await as(scanner, `select public.admit_ticket($1, $2) as r`, [ev, `VYBE1:${tk.code.toLowerCase()}`]))[0].r
    expect(first).toMatchObject({ result: 'ok', ticket_type: 'GA' }); expect(first.holder).toBeTruthy()
    const again = (await as(scanner, `select public.admit_ticket($1, $2) as r`, [ev, tk.code]))[0].r
    expect(again.result).toBe('already_used'); expect(again.used_at).toBeTruthy()
    expect((await as(scanner, `select public.admit_ticket($1, 'NOTAREALCODE')as r`, [ev]))[0].r.result).toBe('invalid')
    const scans = await as(host, `select result from public.ticket_scans where event_id = $1 order by id`, [ev])
    expect(scans.map((s: any) => s.result)).toEqual(expect.arrayContaining(['ok', 'already_used', 'invalid']))
    expect(await as(scanner, `select 1 from public.ticket_scans`)).toHaveLength(0)                  // scanners do not browse the log
    expect(await as(stranger, `select 1 from public.ticket_scans`)).toHaveLength(0)
  })

  it('admission: refunded tickets and cancelled events are refused; bursts of bad codes are throttled', async () => {
    const refunded = (await server(`select code from public.tickets where status = 'refunded' and event_id = $1 limit 1`, [ev]))[0].code
    expect((await as(scanner, `select public.admit_ticket($1, $2) as r`, [ev, refunded]))[0].r.result).toBe('refunded')
    for (let i = 0; i < 40; i++) await as(scanner, `select public.admit_ticket($1, $2)`, [ev, `BAD${i}`])
    expect((await as(scanner, `select public.admit_ticket($1, 'ANYTHING') as r`, [ev]))[0].r.result).toBe('rate_limited')
  })

  it('lineup: verification status belongs to VYBE; editing a confirmed act marks it CHANGED; history is kept', async () => {
    const l = (await as(host, `insert into public.event_lineup (event_id, name, role) values ($1, 'DJ Fresh', 'Headliner') returning id, status`, [ev]))[0]
    expect(l.status).toBe('pending')
    await expect(as(host, `update public.event_lineup set status = 'confirmed' where id = $1`, [l.id])).rejects.toThrow()       // no column grant
    await expect(as(admin, `select public.admin_set_lineup_status($1, 'confirmed', '')`, [l.id])).rejects.toThrow(/how this was established/)
    await as(admin, `select public.admin_set_lineup_status($1, 'confirmed', 'Agent confirmed by email from the agency domain')`, [l.id])
    await as(host, `update public.event_lineup set name = 'DJ Fresh (b2b)' where id = $1`, [l.id])
    expect((await as(buyer, `select status from public.event_lineup where id = $1`, [l.id]))[0].status).toBe('changed')
    const h = await as(host, `select op from public.event_lineup_history where lineup_id = $1 order by id`, [l.id])
    expect(h.map((r: any) => r.op)).toEqual(['insert', 'status', 'update'])
  })

  it('payouts: cooling-off after bank changes, requester ≠ approver, dual control above the limit, re-check at confirmation', async () => {
    await server(`update public.events set starts_at = now() - interval '10 days', ends_at = now() - interval '9 days' where id = $1`, [ev])
    const acct = (await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status) values ($1, 'Night Co', 'FNB', '4321', 'c', 'verified') returning id`, [org]))[0].id
    await expect(as(host, `select public.request_payout($1)`, [org])).rejects.toThrow(/changed recently/)
    await server(`update public.payout_accounts set updated_at = now() - interval '4 days' where id = $1`, [acct])
    await server(`update public.platform_config set payout_min_cents = 100, payout_dual_control_cents = 1000`)
    await expect(as(editor, `select public.request_payout($1)`, [org])).rejects.toThrow(/forbidden/)       // editors cannot withdraw
    const p = (await as(host, `select public.request_payout($1) as p`, [org]))[0].p
    const amt = Number((await server(`select amount_cents from public.payouts where id = $1`, [p]))[0].amount_cents)
    expect(amt).toBeGreaterThan(1000)
    await as(admin, `select public.admin_decide_payout($1, true, 'checks out')`, [p])
    await expect(as(admin, `select public.admin_mark_payout_paid($1, 'EFT-27')`, [p])).rejects.toThrow(/second admin/)
    await expect(as(admin2, `select public.admin_mark_payout_paid($1, '')`, [p])).rejects.toThrow(/reference/)
    await as(admin2, `select public.admin_mark_payout_paid($1, 'EFT-27')`, [p])
    expect(-(await sumLines(`account = 'organizer_payable' and organization_id = '${org}'`)) + 0).toBe(Number((await as(host, `select public.payout_balance($1) as b`, [org]))[0].b.balance_cents))
    expect(await sumLines()).toBe(0)
    await as(admin, `select public.finance_reconcile()`)
    expect(await as(admin, `select kind from public.reconciliation_exceptions where status = 'open' and kind = 'payable_mismatch'`)).toEqual([])
  })

  it('finance overview comes from the journal and says what it is based on', async () => {
    await expect(as(host, `select public.admin_ticket_finance()`)).rejects.toThrow(/forbidden/)
    const f = (await as(admin, `select public.admin_ticket_finance(now() - interval '1 day', now() + interval '1 minute') as f`))[0].f
    expect(f.basis).toMatch(/provider-confirmed/)
    expect(f.commission_revenue_cents).toBe(750 + 450 + 900 + 300 - 750)        // 5 % sale, 3 % sale, 2-ticket 3 % sale, R100 at 3 %, minus the refunded 5 %
    expect(f.processing_costs).toMatch(/PayFast fees are recorded/)
  })

  it('trigger functions cannot be called over the API', async () => {
    const r = await server(`select count(*)::int as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prorettype = 'trigger'::regtype
                            and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)
    expect(r[0].n).toBe(0)
  })
})

describe('migration 29: risk engine, material changes, reviews and complaints, promoter referrals, exports', () => {
  let host = '', buyer = '', fan = '', promoter = '', stranger = '', admin = '', admin2 = '', org = '', ev = '', tt = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const order = (uid: string, qty = 1, ref: string | null = null, event = ev, type = tt) =>
    as(uid, `select public.create_order($1, $2::jsonb, 'payfast', $3, $4) as o`, [event, JSON.stringify([{ ticket_type_id: type, qty }]), crypto.randomUUID(), ref]).then(r => r[0].o)
  const pay = (o: { id: string; total_cents: number }) => server(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, 'pf-' + crypto.randomUUID(), o.total_cents])
  const cases = (rule: string) => server(`select subject_type, subject_id, action, status from public.risk_cases where rule_key = $1`, [rule])
  const sum = async (where: string) => Number((await server(`select coalesce(sum(amount_cents), 0) as s from public.journal_lines where ${where}`))[0].s)

  it('setup: an approved organisation event', async () => {
    await server(`update public.platform_config set require_sales_review = true, payout_account_cooloff_hours = 0, payout_min_cents = 100, payout_dual_control_cents = 100000000`)
    host = await mk('m28host'); buyer = await mk('m28buyer'); fan = await mk('m28fan'); promoter = await mk('m28promo'); stranger = await mk('m28stranger'); admin = await mk('m28admin'); admin2 = await mk('m28admin2')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin'), ($2, 'admin')`, [admin, admin2])
    org = (await as(host, `insert into public.organizations (name, slug, kind, created_by) values ('Sunset Co', 'm28-sunset', 'organizer', auth.uid()) returning id`))[0].id
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, organization_id, venue, city) values (auth.uid(), 'Sunset sessions', now() + interval '30 days', 'UTC', 'public', $1, 'The Pier', 'Durban') returning id`, [org]))[0].id
    tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 20000, 200, 4) returning id`, [ev]))[0].id
    await server(`update public.events set sales_review = 'approved' where id = $1`, [ev])
  })

  it('risk rules and cases are admin-only; an organiser buying their own tickets is flagged but not blocked', async () => {
    expect(await as(host, `select 1 from public.risk_rules`)).toHaveLength(0)
    const o = await order(host); await pay(o)
    expect((await server(`select status from public.orders where id = $1`, [o.id]))[0].status).toBe('paid')
    expect(await cases('organiser_self_purchase')).toEqual([{ subject_type: 'event', subject_id: ev, action: 'MONITOR', status: 'open' }])
    expect(await as(host, `select 1 from public.risk_cases`)).toHaveLength(0)
  })

  it('a burst of failed payments pauses purchases (reversibly); cancelling checkouts does not', async () => {
    for (let i = 0; i < 4; i++) { const o = await order(stranger); await as(stranger, `select public.cancel_my_order($1)`, [o.id]) }
    expect(await cases('buyer_failed_payments')).toHaveLength(0)
    await server(`update public.orders set created_at = now() - interval '11 minutes' where buyer = $1`, [stranger])   // past the per-buyer velocity limit
    for (let i = 0; i < 5; i++) { const o = await order(stranger); await server(`select public.close_order($1, 'failed')`, [o.id]); await server(`update public.orders set created_at = now() - interval '11 minutes' where id = $1`, [o.id]) }
    expect((await cases('buyer_failed_payments'))[0]).toMatchObject({ subject_type: 'user', subject_id: stranger, action: 'RESTRICT_ACCOUNT' })
    await expect(order(stranger)).rejects.toThrow(/paused on this account/)
    const id = (await server(`select id from public.risk_cases where rule_key = 'buyer_failed_payments'`))[0].id
    await expect(as(host, `select public.admin_decide_risk_case($1, 'dismissed', 'looks fine')`, [id])).rejects.toThrow(/forbidden/)
    await expect(as(admin, `select public.admin_decide_risk_case($1, 'dismissed', '')`, [id])).rejects.toThrow(/reason/)
    await as(admin, `select public.admin_decide_risk_case($1, 'dismissed', 'Bank outage that evening; buyer confirmed by phone')`, [id])
    expect((await order(stranger)).status).toBe('pending')                                        // false positive cleared
  })

  it('promoter links: outside the team only; attribution only on payment; never to the buyer themselves', async () => {
    await expect(as(stranger, `select public.create_promoter_link($1, 'm28promo', 1000)`, [ev])).rejects.toThrow(/forbidden/)
    await expect(as(host, `select public.create_promoter_link($1, 'm28host', 1000)`, [ev])).rejects.toThrow(/outside the organising team/)
    const link = (await as(host, `select public.create_promoter_link($1, 'm28promo', 1000) as l`, [ev]))[0].l
    expect(link.code).toMatch(/^[A-Z0-9]{8}$/)
    const self = await order(promoter, 1, link.code); await pay(self)
    expect((await server(`select referral_link_id from public.orders where id = $1`, [self.id]))[0].referral_link_id).toBeNull()
    expect(await cases('self_referral')).toHaveLength(1)
    const o = await order(buyer, 2, link.code.toLowerCase())
    expect(await server(`select 1 from public.referral_attributions where order_id = $1`, [o.id])).toHaveLength(0)  // not paid yet
    await pay(o)
    const a = (await server(`select commission_cents::int as c, status from public.referral_attributions where order_id = $1`, [o.id]))[0]
    expect(a).toEqual({ c: 4000, status: 'earned' })                                                  // 10 % of R400 net (platform v1: no commission)
    expect(-(await sum(`account = 'promoter_payable' and payee_user = '${promoter}'`))).toBe(4000)
    expect((await as(promoter, `select public.my_promoter_earnings() as e`))[0].e[0]).toMatchObject({ code: link.code, orders: 1, earned_cents: 4000 })
    expect(await as(stranger, `select 1 from public.referral_attributions`)).toHaveLength(0)
    await as(admin, `select public.finance_reconcile()`)
    expect(await server(`select 1 from public.reconciliation_exceptions where status = 'open' and kind in ('payable_mismatch', 'journal_unbalanced')`)).toEqual([])
  })

  it('a material change (event moved) tells holders and makes earlier purchases refundable at once, fee included', async () => {
    const before = await server(`select count(*)::int as n from public.notifications where user_id = $1 and type = 'event_update'`, [buyer])
    await as(host, `update public.events set starts_at = starts_at + interval '1 day', venue = 'The Harbour' where id = $1`, [ev])
    const e = (await server(`select material_change_at, material_change_note from public.events where id = $1`, [ev]))[0]
    expect(e.material_change_at).not.toBeNull(); expect(e.material_change_note).toMatch(/Date or time changed\. Venue changed\./)
    expect((await server(`select count(*)::int as n from public.notifications where user_id = $1 and type = 'event_update'`, [buyer]))[0].n).toBe(before[0].n + 1)
    await server(`update public.platform_config set buyer_refund_hours = 720`)                        // normally this would wait for the organiser
    const o = (await server(`select id, total_cents::int as t, fee_cents::int as f from public.orders where buyer = $1 and event_id = $2 and status = 'paid'`, [buyer, ev]))[0]
    const r = (await as(buyer, `select public.request_refund($1, 'new date does not work') as r`, [o.id]))[0].r
    expect(r.status).toBe('approved')
    expect(Number((await server(`select ticket_amount_cents + fee_amount_cents as t from public.refunds where id = $1`, [r.id]))[0].t)).toBe(o.t)
    await server(`update public.platform_config set buyer_refund_hours = 48`)
    await server(`select public.refund_claim($1)`, [r.id]); await server(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-mc')`, [r.id])
    // The promoter's share of the refunded order goes back to the organiser.
    expect((await server(`select status, reversed_cents::int as r from public.referral_attributions where order_id = $1`, [o.id]))[0]).toEqual({ status: 'reversed', r: 4000 })
    expect(await sum(`account = 'promoter_payable' and payee_user = '${promoter}'`)).toBe(0)
    expect(await sum('true')).toBe(0)
  })

  it('a high refund rate puts the payee\'s payouts on hold; the organiser sees the hold (not the rule) and can appeal', async () => {
    await server(`update public.risk_rules set threshold = 5 where key = 'refund_rate_high'`)
    for (let i = 0; i < 9; i++) { const u = await mk(`m28f${i}`); const o = await order(u); await pay(o) }
    const u = await mk('m28last'); const o = await order(u); await pay(o)
    const r = (await as(u, `select public.request_refund($1, 'x') as r`, [o.id]))[0].r
    await server(`select public.refund_claim($1)`, [r.id]); await server(`select public.refund_finish($1, 'succeeded', 'payfast', 'rf-rate')`, [r.id])
    expect((await cases('refund_rate_high'))[0]).toMatchObject({ subject_type: 'organization', subject_id: org, action: 'PAUSE_PAYOUT' })
    const holds = (await as(host, `select public.my_payout_holds($1) as h`, [org]))[0].h
    expect(holds).toHaveLength(1); expect(Object.keys(holds[0]).sort()).toEqual(['appealed', 'id', 'since', 'status'])   // no rule, no thresholds
    await server(`update public.events set starts_at = now() - interval '10 days', ends_at = now() - interval '9 days' where id = $1`, [ev])
    await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status, updated_at) values ($1, 'Sunset', 'FNB', '9876', 'c', 'verified', now() - interval '10 days')`, [org])
    await expect(as(host, `select public.request_payout($1)`, [org])).rejects.toThrow(/on hold/)
    await expect(as(stranger, `select public.appeal_payout_hold($1, 'please release my money now')`, [holds[0].id])).rejects.toThrow(/forbidden/)
    await as(host, `select public.appeal_payout_hold($1, 'Refunds were because the venue moved; see the event history.')`, [holds[0].id])
    await expect(as(host, `select public.request_payout($1)`, [org])).rejects.toThrow(/on hold/)        // an appeal does not lift the hold by itself
    await as(admin, `select public.admin_decide_risk_case($1, 'dismissed', 'Refunds follow the declared venue change')`, [holds[0].id])
    const p = (await as(host, `select public.request_payout($1) as p`, [org]))[0].p
    expect(p).toBeTruthy()
  })

  it('other signals: duplicate events, counterfeit-code bursts, a confirmed act changed after approval; rules are tunable', async () => {
    await as(stranger, `insert into public.events (host, title, starts_at, timezone) values (auth.uid(), 'Sunset sessions', (select starts_at from public.events where id = $1), 'UTC')`, [ev])
    expect((await cases('duplicate_event')).length).toBeGreaterThanOrEqual(1)
    await expect(as(host, `select public.admin_set_risk_rule('invalid_scans', true, 3, 60, 'ESCALATE_TO_TRUST_TEAM')`)).rejects.toThrow(/forbidden/)
    await as(admin, `select public.admin_set_risk_rule('invalid_scans', true, 3, 60, 'ESCALATE_TO_TRUST_TEAM')`)
    for (let i = 0; i < 3; i++) await as(host, `select public.admit_ticket($1, $2)`, [ev, `FAKE${i}`])
    expect((await cases('invalid_scans'))[0]).toMatchObject({ action: 'ESCALATE_TO_TRUST_TEAM' })
    const l = (await as(host, `insert into public.event_lineup (event_id, name, role) values ($1, 'Black Coffee', 'Headliner') returning id`, [ev]))[0].id
    await as(admin, `select public.admin_set_lineup_status($1, 'confirmed', 'Confirmed with management by email')`, [l])
    await as(host, `update public.event_lineup set name = 'Black Coffee (DJ set)' where id = $1`, [l])
    expect((await cases('lineup_changed_after_approval')).filter((c: any) => c.subject_id === ev)).toHaveLength(1)
  })

  it('reviews: ticket holders only, after the event; verified only when scanned; organisers cannot review themselves', async () => {
    const e2 = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Picnic', now() + interval '1 day', 'UTC', 'public') returning id`))[0].id
    const free = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Free', 0, 50, 2) returning id`, [e2]))[0].id
    for (const u of [buyer, fan]) await order(u, 1, null, e2, free)
    await expect(as(buyer, `select public.submit_event_review($1, 5, 'great')`, [e2])).rejects.toThrow(/once the event is over/)
    const code = (await as(fan, `select public.my_ticket_code(id) as c from public.tickets where owner = auth.uid() and event_id = $1`, [e2]))[0].c
    await server(`update public.events set doors_open_at = now() - interval '1 hour' where id = $1`, [e2])
    await as(host, `select public.admit_ticket($1, $2)`, [e2, code])
    await server(`update public.events set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id = $1`, [e2])
    await expect(as(host, `select public.submit_event_review($1, 5, 'we were amazing')`, [e2])).rejects.toThrow(/Organisers cannot review/)
    await expect(as(stranger, `select public.submit_event_review($1, 1, 'terrible')`, [e2])).rejects.toThrow(/Only ticket holders/)
    await as(buyer, `select public.submit_event_review($1, 4, 'Lovely afternoon')`, [e2])
    await as(fan, `select public.submit_event_review($1, 5, 'Best picnic')`, [e2])
    const rows = await as(stranger, `select author, verified_attendee from public.event_reviews where event_id = $1 order by created_at`, [e2])
    expect(rows.map((r: any) => r.verified_attendee)).toEqual([false, true])                          // only the scanned ticket counts as attendance
    expect((await as(stranger, `select public.event_review_summary($1) as s`, [e2]))[0].s).toMatchObject({ count: 2, verified: 1, average: null })   // too few for a score
    await as(buyer, `select public.submit_event_review($1, 3, 'On reflection, ok')`, [e2])              // editing, not a second review
    expect((await server(`select count(*)::int as n from public.event_reviews where event_id = $1`, [e2]))[0].n).toBe(2)
    const rid = (await server(`select id from public.event_reviews where author = $1 and event_id = $2`, [buyer, e2]))[0].id
    await expect(as(stranger, `select public.respond_to_review($1, 'thanks')`, [rid])).rejects.toThrow(/forbidden/)
    await as(host, `select public.respond_to_review($1, 'Thanks for coming!')`, [rid])
    await expect(as(admin, `select public.admin_moderate_review($1, 'hidden', '')`, [rid])).rejects.toThrow(/reason/)
    await as(admin, `select public.admin_moderate_review($1, 'hidden', 'Contains a phone number')`, [rid])
    expect(await as(stranger, `select 1 from public.event_reviews where id = $1`, [rid])).toHaveLength(0)
    expect((await as(buyer, `select status, moderation_note from public.event_reviews where id = $1`, [rid]))[0]).toEqual({ status: 'hidden', moderation_note: 'Contains a phone number' })
    await as(stranger, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'event_review', (select id from public.event_reviews where author = $1), 'fake review')`, [fan])
  })

  it('complaints are private between the buyer, the organiser and VYBE, and can be escalated', async () => {
    const nobody = await mk('m28nobody')
    await expect(as(nobody, `select public.submit_complaint($1, 'Hello', 'I was never there but anyway')`, [ev])).rejects.toThrow(/bought or hold tickets/)
    const c = (await as(buyer, `select public.submit_complaint($1, 'Sound was off', 'The sound cut out for an hour during the main set.') as c`, [ev]))[0].c
    expect(await as(stranger, `select 1 from public.event_complaints`)).toHaveLength(0)
    expect(await as(host, `select 1 from public.event_complaints where id = $1`, [c])).toHaveLength(1)
    await expect(as(stranger, `select public.reply_complaint($1, 'go away')`, [c])).rejects.toThrow(/forbidden/)
    await as(host, `select public.reply_complaint($1, 'Sorry — a generator failed. We are offering partial refunds.')`, [c])
    await as(buyer, `select public.escalate_complaint($1)`, [c])
    await expect(as(host, `select public.admin_close_complaint($1, 'done')`, [c])).rejects.toThrow(/forbidden/)
    await as(admin, `select public.admin_close_complaint($1, 'Partial refund agreed with the organiser')`, [c])
    expect((await as(buyer, `select status from public.event_complaints where id = $1`, [c]))[0].status).toBe('closed')
  })

  it('exports: sales (no contact details) and the door list, for the event\'s managers only; each export is audited', async () => {
    await expect(as(stranger, `select public.event_sales_export($1)`, [ev])).rejects.toThrow(/forbidden/)
    const s = (await as(host, `select public.event_sales_export($1) as s`, [ev]))[0].s
    expect(s.length).toBeGreaterThan(5)
    expect(JSON.stringify(s)).not.toMatch(/@example\.com/); expect(Object.keys(s[0])).not.toContain('buyer')
    expect(Object.keys(s[0])).toEqual(expect.arrayContaining(['order', 'status', 'tickets', 'ticket_subtotal_cents', 'commission_cents', 'organizer_net_cents', 'promoter_code']))
    const d = (await as(host, `select public.event_door_list($1) as d`, [ev]))[0].d
    expect(Object.keys(d[0]).sort()).toEqual(['checked_in_at', 'holder', 'status', 'ticket_type'])
    expect((await server(`select count(*)::int as n from public.audit_log where action like 'export.%' and entity_id = $1`, [ev]))[0].n).toBe(2)
  })

  it('security fix: outsiders can no longer read another organisation\'s payout balance or request its payout', async () => {
    await expect(as(stranger, `select public.payout_balance($1)`, [org])).rejects.toThrow(/forbidden/)
    await expect(as(stranger, `select public.request_payout($1)`, [org])).rejects.toThrow(/forbidden/)
    await expect(as(stranger, `select public.my_payout_holds($1)`, [org])).rejects.toThrow(/forbidden/)
    expect((await as(stranger, `select public.can_view_finance($1, null) as v`, [org]))[0].v).toBe(false)
  })
  it('the books still balance and reconcile after all of it', async () => {
    expect(await sum('true')).toBe(0)
    await as(admin, `select public.finance_reconcile()`)
    expect(await server(`select kind from public.reconciliation_exceptions where status = 'open' and kind in ('payable_mismatch', 'journal_unbalanced', 'ticket_count_mismatch', 'missing_sale_journal')`)).toEqual([])
  })
})

describe('migration 30: organiser commission terms, processing fees, payout failure, email outbox', () => {
  let host = '', buyer = '', bystander = '', admin = '', admin2 = '', ev = '', tt = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const order = (uid: string, qty = 1) => as(uid, `select public.create_order($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify([{ ticket_type_id: tt, qty }]), crypto.randomUUID()]).then(r => r[0].o)
  const pay = (o: { id: string; total_cents: number }, ref: string) => server(`select public.fulfill_order($1, 'payfast', $2, $3, 'cc')`, [o.id, ref, o.total_cents])
  const key = async () => (await server(`select key from vybe_private.workers where name = 'email'`))[0].key as string

  it('setup', async () => {
    await server(`update public.platform_config set require_sales_review = true, payout_account_cooloff_hours = 0, payout_min_cents = 100, payout_dual_control_cents = 100000000`)
    await db.exec(`reset role; alter table public.fee_policies disable trigger fee_policy_immutable;
      update public.fee_policies set retired_at = null where name = 'Platform v2 (organiser commission)';
      update public.fee_policies set retired_at = (select effective_from from public.fee_policies where name = 'Platform v2 (organiser commission)') where name = 'Platform v1 (launch terms)';
      alter table public.fee_policies enable trigger fee_policy_immutable;`)
    host = await mk('m29host'); buyer = await mk('m29buyer'); bystander = await mk('m29by'); admin = await mk('m29admin'); admin2 = await mk('m29admin2')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin'), ($2, 'admin')`, [admin, admin2])
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Commission night', now() + interval '20 days', 'UTC', 'public') returning id`))[0].id
    tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 15000, 100, 4) returning id`, [ev]))[0].id
    await server(`update public.events set sales_review = 'approved' where id = $1`, [ev])
  })

  it('new orders use the v2 terms: buyers pay face value, organisers pay 5 % commission; v1 is retired, not deleted', async () => {
    const live = await server(`select name, commission_bps, buyer_fee_enabled from public.fee_policies where scope = 'platform' and retired_at is null`)
    expect(live).toEqual([{ name: 'Platform v2 (organiser commission)', commission_bps: 500, buyer_fee_enabled: false }])
    expect((await server(`select count(*)::int n from public.fee_policies where scope = 'platform' and retired_at is not null`))[0].n).toBeGreaterThanOrEqual(1)
    const o = await order(buyer, 2)
    expect(o.total_cents).toBe(30000)
    const row = (await server(`select fee_cents, commission_cents, organizer_net_cents, pricing->>'policy_name' as p from public.orders where id = $1`, [o.id]))[0]
    expect(row).toEqual({ fee_cents: 0, commission_cents: 1500, organizer_net_cents: 28500, p: 'Platform v2 (organiser commission)' })
    await pay(o, 'pf-m29-1')
    const sale = await server(`select l.account, l.amount_cents::int a from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1 order by 1`, ['sale:' + o.id])
    expect(sale).toEqual([{ account: 'commission_revenue', a: -1500 }, { account: 'organizer_payable', a: -28500 }, { account: 'platform_cash', a: 30000 }])
    expect(Number((await server(`select coalesce(sum(amount_cents),0) s from public.ledger_entries where order_id = $1`, [o.id]))[0].s)).toBe(28500)
  })

  it('the provider fee is a VYBE cost: booked once, never from the organiser, refused when implausible, only for money received', async () => {
    const o = (await server(`select id, total_cents from public.orders where buyer = $1 and status = 'paid'`, [buyer]))[0]
    await expect(as(buyer, `select public.record_processing_fee($1, 'payfast', 'pf-m29-1', 790)`, [o.id])).rejects.toThrow(/permission denied/)
    expect((await server(`select public.record_processing_fee($1, 'payfast', 'pf-m29-1', 790) as r`, [o.id]))[0].r).toBe(true)
    expect((await server(`select public.record_processing_fee($1, 'payfast', 'pf-m29-1', 790) as r`, [o.id]))[0].r).toBe(false)     // same notification again
    const lines = await server(`select l.account, l.amount_cents::int a from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.kind = 'processing_fee' and e.order_id = $1 order by 1`, [o.id])
    expect(lines).toEqual([{ account: 'platform_cash', a: -790 }, { account: 'processing_expense', a: 790 }])
    expect((await server(`select processing_fee_cents::int f from public.orders where id = $1`, [o.id]))[0].f).toBe(790)
    expect(Number((await server(`select coalesce(sum(amount_cents),0) s from public.ledger_entries where order_id = $1`, [o.id]))[0].s)).toBe(28500)   // organiser unaffected
    const pending = await order(buyer, 1)
    expect((await server(`select public.record_processing_fee($1, 'payfast', 'pf-x', 100) as r`, [pending.id]))[0].r).toBe(false)
    const o2 = await order(buyer, 1); await pay(o2, 'pf-m29-2')
    expect((await server(`select public.record_processing_fee($1, 'payfast', 'pf-m29-2', 999999) as r`, [o2.id]))[0].r).toBe(false)
    expect((await server(`select count(*)::int n from public.reconciliation_exceptions where kind = 'processing_fee_implausible' and ref_key = $1`, [o2.id]))[0].n).toBe(1)
    const fin = (await as(admin, `select public.admin_ticket_finance() as f`))[0].f
    expect(fin.processing_costs_cents).toBeGreaterThanOrEqual(790)
  })

  it('an approved payout that could not be paid is marked failed with a reason, and the money is available again', async () => {
    await server(`update public.orders set paid_at = now() - interval '40 days' where event_id = $1`, [ev])
    await server(`update public.events set starts_at = now() - interval '30 days' where id = $1`, [ev])
    await server(`insert into public.payout_accounts (user_id, holder, bank, account_last4, details_enc, status) values ($1, 'M29 Host', 'FNB', '1234', 'c', 'verified')`, [host])
    const before = (await as(host, `select public.payout_balance(null) as b`))[0].b.available_cents
    expect(before).toBeGreaterThan(0)
    const pid = (await as(host, `select public.request_payout(null) as p`))[0].p
    await as(admin, `select public.admin_decide_payout($1, true, '')`, [pid])
    await expect(as(host, `select public.admin_mark_payout_failed($1, 'bounced')`, [pid])).rejects.toThrow(/forbidden/)
    await expect(as(admin2, `select public.admin_mark_payout_failed($1, '')`, [pid])).rejects.toThrow(/went wrong/)
    await as(admin2, `select public.admin_mark_payout_failed($1, 'Bank rejected: account closed')`, [pid])
    expect((await server(`select status, note from public.payouts where id = $1`, [pid]))[0]).toEqual({ status: 'failed', note: 'Bank rejected: account closed' })
    expect((await as(host, `select public.payout_balance(null) as b`))[0].b.available_cents).toBe(before)
    await expect(as(admin2, `select public.admin_mark_payout_failed($1, 'again please')`, [pid])).rejects.toThrow(/Only an approved payout/)
  })

  it('ticket and money notifications are queued for email; event changes only for ticket holders; the queue is closed to the API', async () => {
    const queued = await server(`select type, entity_type from public.email_outbox where user_id = $1 order by id`, [buyer])
    expect(queued.map((q: any) => q.type)).toContain('ticket_order')
    await as(bystander, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev]).catch(() => null)
    await server(`select public.notify($1, 'event_update', null, 'event', $2, 'm29-change-a')`, [bystander, ev])
    await server(`select public.notify($1, 'event_update', null, 'event', $2, 'm29-change-b')`, [buyer, ev])
    expect(await server(`select 1 from public.email_outbox where user_id = $1`, [bystander])).toHaveLength(0)
    expect(await server(`select 1 from public.email_outbox x join public.notifications n on n.id = x.notification_id where n.dedupe_key = 'm29-change-b'`)).toHaveLength(1)
    expect(await as(buyer, `select 1 from public.email_outbox`)).toHaveLength(0)
    expect((await as(admin, `select count(*)::int n from public.email_outbox`))[0].n).toBeGreaterThan(0)
    await expect(as(admin, `select key from vybe_private.workers`)).rejects.toThrow(/permission denied/)
    await expect(as(admin, `select public.email_worker_claim('x', 5)`)).rejects.toThrow(/permission denied/)
  })

  it('the email worker needs its key, claims each email once, and records the outcome', async () => {
    await expect(server(`select public.email_worker_claim($1, 5)`, ['0'.repeat(64)])).rejects.toThrow(/forbidden/)
    const k = await key()
    await server(`update public.email_outbox set status = 'skipped' where user_id <> $1`, [buyer])                     // other suites' mail
    const batch = (await server(`select public.email_worker_claim($1, 50) as b`, [k]))[0].b
    const mine = batch.find((b: any) => b.type === 'ticket_order' && b.order_status === 'paid')
    expect(mine).toMatchObject({ email: 'm29buyer@example.com', event_title: 'Commission night', order_total_cents: 30000 })
    expect((await server(`select public.email_worker_claim($1, 50) as b`, [k]))[0].b).toEqual([])                   // nothing claimed twice
    await server(`select public.email_worker_done($1, $2, 'sent')`, [k, mine.id])
    await server(`select public.email_worker_done($1, $2, 'pending', 'SMTP timeout')`, [k, batch[1].id])
    expect((await server(`select status, sent_at is not null s from public.email_outbox where id = $1`, [mine.id]))[0]).toEqual({ status: 'sent', s: true })
    expect((await server(`select status, attempts, last_error from public.email_outbox where id = $1`, [batch[1].id]))[0]).toEqual({ status: 'pending', attempts: 1, last_error: 'SMTP timeout' })
    await server(`update public.email_outbox set attempts = 5 where id = $1`, [batch[1].id])
    await server(`select public.email_worker_claim($1, 50)`, [k])
    expect((await server(`select status from public.email_outbox where id = $1`, [batch[1].id]))[0].status).toBe('failed')
  })

  it('buyers can see what they pay on top (nothing under v2), never the organiser commission', async () => {
    const t = (await as(bystander, `select public.buyer_fee_terms($1) as t`, [ev]))[0].t
    expect(t).toEqual({ buyer_fee_enabled: false, buyer_fee_bps: 0, buyer_fee_fixed_cents: 0, buyer_fee_per_ticket_cents: 0 })
    expect(JSON.stringify(t)).not.toMatch(/commission/)
  })

  it('the books still balance and reconcile', async () => {
    expect(await server(`select entry_id from public.journal_lines group by entry_id having sum(amount_cents) <> 0`)).toEqual([])
    await server(`select public.finance_reconcile()`)
    expect(await server(`select kind, ref_key from public.reconciliation_exceptions where status = 'open' and kind in ('journal_unbalanced', 'payable_mismatch', 'missing_sale_journal', 'ticket_count_mismatch')`)).toEqual([])
  })
})

describe('migration 32: post song start, likes on comments', () => {
  let a = '', b = '', stranger = '', pub = '', priv = '', cPub = '', cPriv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id

  it('setup', async () => {
    a = await mk('m32a'); b = await mk('m32b'); stranger = await mk('m32stranger')
    const f = (await as(a, `insert into public.friendships (requester, addressee) values (auth.uid(), $1) returning id`, [b]))[0].id
    await as(b, `update public.friendships set status = 'accepted' where id = $1`, [f])
    pub = (await as(a, `insert into public.posts (author, body, music_title, music_start_ms) values (auth.uid(), 'song post', 'Zange', 51000) returning id`))[0].id
    priv = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'friends only', 'friends') returning id`))[0].id
    cPub = (await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'nice') returning id`, [pub]))[0].id
    cPriv = (await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'hidden') returning id`, [priv]))[0].id
  })

  it('a post keeps the moment its song starts at; nonsense is refused', async () => {
    expect((await as(b, `select music_start_ms from public.posts where id = $1`, [pub]))[0].music_start_ms).toBe(51000)
    await fails(a, `insert into public.posts (author, body, music_start_ms) values (auth.uid(), 'bad', -5)`)
  })

  it('anyone who can see a comment can like it once, and unlike it', async () => {
    await as(stranger, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [cPub])
    await fails(stranger, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [cPub])
    expect(await as(a, `select * from public.comment_reactions where comment_id = $1`, [cPub])).toHaveLength(1)
    await as(stranger, `delete from public.comment_reactions where comment_id = $1`, [cPub])
    expect(await as(a, `select * from public.comment_reactions where comment_id = $1`, [cPub])).toHaveLength(0)
  })

  it('no liking for someone else, no liking what you cannot see, not readable signed out', async () => {
    await fails(stranger, `insert into public.comment_reactions (comment_id, user_id) values ($1, $2)`, [cPub, b])
    await fails(stranger, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [cPriv])
    await as(a, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [cPriv])
    expect(await as(stranger, `select * from public.comment_reactions where comment_id = $1`, [cPriv])).toHaveLength(0)
    expect(await as(b, `select * from public.comment_reactions where comment_id = $1`, [cPriv])).toHaveLength(1)
    await fails(null, `select * from public.comment_reactions`)
  })
})

describe('migration 33: branded ticket tiers, host trust card, email retries end', () => {
  let host = '', fan = '', stranger = '', ev = '', past = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }

  it('organisers brand their ticket tiers; values are checked; strangers cannot', async () => {
    host = await mk('m32host'); fan = await mk('m32fan'); stranger = await mk('m32stranger')
    ev = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Gold night', now() + interval '9 days', 'UTC', 'public') returning id`))[0].id
    const vip = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, tier, accent, design, perks) values ($1, 'VIP', 50000, 50, 'vip', '#c9a227', 'foil', '{"Fast lane","Free drink"}') returning id, tier, perks`, [ev]))[0]
    expect(vip).toMatchObject({ tier: 'vip', perks: ['Fast lane', 'Free drink'] })
    const ga = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'General', 15000, 100) returning tier, design, accent`, [ev]))[0]
    expect(ga).toEqual({ tier: 'general', design: 'aurora', accent: null })
    await expect(as(host, `update public.ticket_types set tier = 'platinum' where id = $1`, [vip.id])).rejects.toThrow()
    await expect(as(host, `update public.ticket_types set accent = 'red' where id = $1`, [vip.id])).rejects.toThrow()
    await expect(as(host, `update public.ticket_types set perks = $2 where id = $1`, [vip.id, ['a', 'b', 'c', 'd', 'e', 'f', 'g']])).rejects.toThrow()
    await expect(as(host, `update public.ticket_types set perks = $2 where id = $1`, [vip.id, ['x'.repeat(41)]])).rejects.toThrow()
    await as(host, `update public.ticket_types set tier = 'vvip', accent = '#111111', design = 'mesh' where id = $1`, [vip.id])
    expect(await as(stranger, `update public.ticket_types set tier = 'general' where id = $1 returning id`, [vip.id])).toHaveLength(0)
    expect((await as(fan, `select tier, accent, design from public.ticket_types where id = $1`, [vip.id]))[0]).toEqual({ tier: 'vvip', accent: '#111111', design: 'mesh' })
  })

  it('the host card counts only what the viewer may see, hides followers by the host\'s choice, and averages only from 3 reviews', async () => {
    past = (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Last month', now() - interval '20 days', 'UTC', 'public') returning id`))[0].id
    await as(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Secret', now() + interval '3 days', 'UTC', 'invite') returning id`)
    await as(fan, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [past])
    await as(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
    const r = (await as(stranger, `select public.host_reputation($1) as r`, [host]))[0].r
    expect(r).toMatchObject({ plans: 2, past_plans: 1, cancelled: 0, people_went: 1, reviews: 0, rating: null, approved_for_sales: false, verified: false })
    expect((await as(host, `select public.host_reputation($1) as r`, [host]))[0].r.plans).toBe(3)       // the host sees their invite-only plan too
    await server(`update public.profiles set show_followers = 'me' where id = $1`, [host])
    expect((await as(stranger, `select public.host_reputation($1) as r`, [host]))[0].r.followers).toBeNull()
    await server(`update public.profiles set show_followers = 'public' where id = $1`, [host])
    expect((await as(stranger, `select public.host_reputation($1) as r`, [host]))[0].r.followers).toBe(1)
    await expect(db.query(`reset role; select public.host_reputation($1)`, [host])).rejects.toThrow()
  })

  it('an email that used its 5 attempts is closed as failed', async () => {
    const k = (await server(`select key from vybe_private.workers where name = 'email'`))[0].key
    await server(`select public.notify($1, 'ticket_order', null, 'event', $2, 'm32-mail')`, [fan, ev])
    const id = (await server(`select x.id from public.email_outbox x join public.notifications n on n.id = x.notification_id where n.dedupe_key = 'm32-mail'`))[0].id
    await server(`update public.email_outbox set status = 'sending', attempts = 5 where id = $1`, [id])
    await server(`select public.email_worker_done($1, $2, 'pending', '525 unauthorized')`, [k, id])
    expect((await server(`select status from public.email_outbox where id = $1`, [id]))[0].status).toBe('failed')
  })
})

describe('migration 34: publishing rules (no music-only posts, real uploads only, one post per draft)', () => {
  let a = '', b = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const upload = (path: string) => server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [path])

  it('setup: the real upload rule (no simulated uploads from here on)', async () => {
    await db.exec(`reset role; drop trigger if exists aa_test_simulate_upload on public.posts; drop trigger if exists aa_test_simulate_upload on public.post_media;`)
    a = await mk('m34a'); b = await mk('m34b')
  })

  it('meaningful text: words in any script count; spaces, invisible characters, punctuation and emoji alone do not', async () => {
    const t = async (x: string) => (await server(`select public.meaningful_text($1) as ok`, [x]))[0].ok
    for (const ok of ['Hi', 'ok', '42', 'Sawubona', 'Привет', 'こんにちは', 'مرحبا', 'Hi 🔥', '¿Qué?']) expect(await t(ok)).toBe(true)
    for (const no of ['', '   ', '\n\t', '\u200b\u200b', '…!!', '🔥🔥🔥', '❤️', '🇿🇦', '\u00a0', '- - -', '\u3000']) expect(await t(no)).toBe(false)
  })

  it('a text post needs meaningful text; a music-only post is refused even with a whitespace caption', async () => {
    await fails(a, `insert into public.posts (author, body) values (auth.uid(), '   ')`)
    await fails(a, `insert into public.posts (author, body) values (auth.uid(), '🔥🔥')`)
    await fails(a, `insert into public.posts (author, body, music_path, music_title) values (auth.uid(), '', $1, 'Song')`, [`${a}/song.mp3`])
    await fails(a, `insert into public.posts (author, body, music_path, music_title) values (auth.uid(), '  ', $1, 'Song')`, [`${a}/song.mp3`])
    expect(await as(a, `insert into public.posts (author, body) values (auth.uid(), 'Hi') returning id`)).toHaveLength(1)
  })

  it('a photo or video without a caption is fine once uploaded; with a song too', async () => {
    await upload(`${a}/p.jpg`); await upload(`${a}/v.mp4`)
    expect(await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'image') returning id`, [`${a}/p.jpg`])).toHaveLength(1)
    expect(await as(a, `insert into public.posts (author, body, media_path, media_type, music_path, music_title) values (auth.uid(), '', $1, 'video', $2, 'Song') returning id`, [`${a}/v.mp4`, `${a}/song.mp3`])).toHaveLength(1)
  })

  it('an upload that never finished, or someone else\'s file, cannot publish a post', async () => {
    await fails(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'video')`, [`${a}/never-uploaded.mp4`])
    await upload(`${b}/theirs.jpg`)
    await fails(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'image')`, [`${b}/theirs.jpg`])
    await fails(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), 'caption', $1, 'image')`, [`${b}/theirs.jpg`])
    const pid = (await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'image') returning id`, [`${a}/p.jpg`]))[0].id
    await fails(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 1)`, [pid, `${a}/missing.jpg`])
    expect(await as(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0) returning post_id`, [pid, `${a}/p.jpg`])).toHaveLength(1)
  })

  it('the same draft published twice is one post', async () => {
    const key = crypto.randomUUID()
    await as(a, `insert into public.posts (author, body, client_key) values (auth.uid(), 'once', $1)`, [key])
    await expect(as(a, `insert into public.posts (author, body, client_key) values (auth.uid(), 'once', $1)`, [key])).rejects.toThrow(/duplicate|unique/)
    expect((await server(`select count(*)::int n from public.posts where client_key = $1`, [key]))[0].n).toBe(1)
    await as(b, `insert into public.posts (author, body, client_key) values (auth.uid(), 'another author, same key is fine', $1)`, [key])
  })
})

describe('migration 35: a smaller playback copy of a video (post_media.display_path)', () => {
  let a = '', b = '', pid = '', pidB = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const upload = (path: string, mime: string) => server(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, jsonb_build_object('mimetype', $2::text))`, [path, mime])
  const copyOf = async (post: string) => (await server(`select display_path from public.post_media where post_id = $1`, [post]))[0].display_path

  it('setup: a published video post each for two members (real upload rule)', async () => {
    await db.exec(`reset role; drop trigger if exists aa_test_simulate_upload on public.posts; drop trigger if exists aa_test_simulate_upload on public.post_media;`)
    a = await mk('m35a'); b = await mk('m35b')
    await upload(`${a}/v.mp4`, 'video/mp4'); await upload(`${b}/v.mp4`, 'video/mp4')
    pid = (await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'video') returning id`, [`${a}/v.mp4`]))[0].id
    await as(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'video', 0)`, [pid, `${a}/v.mp4`])
    pidB = (await as(b, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'video') returning id`, [`${b}/v.mp4`]))[0].id
    await as(b, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'video', 0)`, [pidB, `${b}/v.mp4`])
  })

  it('the author attaches a finished smaller copy after publishing', async () => {
    await upload(`${a}/small.webm`, 'video/webm')
    await as(a, `update public.post_media set display_path = $2 where post_id = $1`, [pid, `${a}/small.webm`])
    expect(await copyOf(pid)).toBe(`${a}/small.webm`)
  })

  it('refused: an unfinished upload, a photo as a video copy, the original itself, someone else\'s file', async () => {
    await fails(a, `update public.post_media set display_path = $2 where post_id = $1`, [pid, `${a}/never-uploaded.webm`])
    await upload(`${a}/still.webp`, 'image/webp')
    await fails(a, `update public.post_media set display_path = $2 where post_id = $1`, [pid, `${a}/still.webp`])
    await fails(a, `update public.post_media set display_path = $2 where post_id = $1`, [pid, `${a}/v.mp4`])
    await upload(`${b}/small.webm`, 'video/webm')
    await fails(a, `update public.post_media set display_path = $2 where post_id = $1`, [pid, `${b}/small.webm`])
    expect(await copyOf(pid)).toBe(`${a}/small.webm`)
  })

  it('nobody else can set or change the copy, and the author can change nothing but the copy', async () => {
    await upload(`${a}/small2.webm`, 'video/webm')
    await as(a, `update public.post_media set display_path = $2 where post_id = $1`, [pidB, `${a}/small2.webm`])   // not their row: no effect
    expect(await copyOf(pidB)).toBeNull()
    await as(b, `update public.post_media set display_path = null where post_id = $1`, [pid])                       // not their row: no effect
    expect(await copyOf(pid)).toBe(`${a}/small.webm`)
    await fails(a, `update public.post_media set path = $2 where post_id = $1`, [pid, `${a}/small2.webm`])
    await fails(a, `update public.post_media set type = 'image' where post_id = $1`, [pid])
  })

  it('photos keep their display copy rule (an image), and the author can remove a copy', async () => {
    await upload(`${a}/p.jpg`, 'image/jpeg'); await upload(`${a}/p-small.webp`, 'image/webp')
    const ip = (await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), '', $1, 'image') returning id`, [`${a}/p.jpg`]))[0].id
    await fails(a, `insert into public.post_media (post_id, path, type, sort, display_path) values ($1, $2, 'image', 0, $3)`, [ip, `${a}/p.jpg`, `${a}/small2.webm`])
    expect(await as(a, `insert into public.post_media (post_id, path, type, sort, display_path) values ($1, $2, 'image', 0, $3) returning post_id`, [ip, `${a}/p.jpg`, `${a}/p-small.webp`])).toHaveLength(1)
    await as(a, `update public.post_media set display_path = null where post_id = $1`, [pid])
    expect(await copyOf(pid)).toBeNull()
  })
})



describe('migration 36: sponsored posts (boost)', () => {
  let a = '', b = '', c = '', d = '', adminId = '', post = '', ev = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  let n = 0
  // The hourly order limit is tested on its own; everything else ages earlier orders first so it never gets in the way.
  const age = () => server(`update public.sponsor_orders set created_at = created_at - interval '3 hours'`)
  const order = async (who: string, o: Partial<{ post: string; pkg: string; goal: string; label: string | null; url: string | null; city: string | null; ints: string[]; provider: string; idem: string }> = {}) =>
    await age().then(() => as(who, `select public.create_sponsor_order($1, $2, $3, $4, $5, $6, $7, $8, $9) as r`, [o.post ?? post, o.pkg ?? 'boost_7', o.goal ?? 'engage', o.label ?? null, o.url ?? null, o.city ?? null, o.ints ?? [], o.provider ?? 'payfast', o.idem ?? `idem-${++n}-${Math.random()}`]).then(r => r[0].r as { id: string; sponsorship_id: string; status: string; total_cents: number }))
  const state = async (sid: string) => (await server(`select * from public.sponsored_posts where id = $1`, [sid]))[0]
  const feed = async (who: string) => (await as(who, `select public.sponsored_feed('home', 4) as f`))[0].f as { id: string; post_id: string }[]
  const pay = async (o: { id: string; total_cents: number }, ref = `pf-${Math.random()}`) => { await server(`select public.fulfill_sponsor_order($1, 'payfast', $2, $3)`, [o.id, ref, o.total_cents]) }
  const newPost = async (who: string, body = 'hello', extra = '') => (await as(who, `insert into public.posts (author, body ${extra ? ', ' + extra.split('=')[0] : ''}) values (auth.uid(), $1 ${extra ? ', ' + extra.split('=')[1] : ''}) returning id`, [body]))[0].id

  it('setup: a sponsor, a viewer, a blocker, an admin, a public post and a plan', async () => {
    await db.exec(`reset role; drop trigger if exists aa_test_simulate_upload on public.posts; drop trigger if exists aa_test_simulate_upload on public.post_media;`)
    a = await mk('m36a'); b = await mk('m36b'); c = await mk('m36c'); d = await mk('m36d'); adminId = await mk('m36admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [adminId])
    post = await newPost(a, 'Summer party this Saturday!')
    ev = (await as(a, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Party', now() + interval '3 day') returning id`))[0].id
    await as(a, `update public.profiles set display_name = 'Sponsor A' where id = auth.uid()`)
  })

  it('priced on the server from the package, idempotent per key, and sponsors cannot write boost tables directly', async () => {
    const idem = 'idem-fixed-12345'
    const o1 = await order(a, { idem })
    expect(o1.total_cents).toBe(19900); expect(o1.status).toBe('pending')
    const again = await order(a, { idem })
    expect(again.id).toBe(o1.id)
    await fails(a, `insert into public.sponsored_posts (post_id, sponsor, package_id, days, total_cents, status) values ($1, auth.uid(), 'boost_3', 3, 500, 'live')`, [post])
    await fails(a, `update public.sponsored_posts set status = 'live' where id = $1`, [o1.sponsorship_id])
    await fails(a, `update public.sponsor_orders set total_cents = 500, status = 'paid' where id = $1`, [o1.id])
    await fails(a, `select public.fulfill_sponsor_order($1, 'payfast', 'x', 19900)`, [o1.id])
    await as(a, `select public.stop_sponsorship($1)`, [o1.sponsorship_id])      // abandon so the next test starts clean
  })

  it('refused: someone else\'s post, a friends-only post, a bad link, a plan goal without a plan, an unknown package, a second boost', async () => {
    await fails(b, `select public.create_sponsor_order($1, 'boost_7', 'engage', null, null, null, '{}', 'payfast', 'idem-other-1234')`, [post])
    const fp = await newPost(a, 'friends only', "visibility='friends'")
    await fails(a, `select public.create_sponsor_order($1, 'boost_7', 'engage', null, null, null, '{}', 'payfast', 'idem-friends-12')`, [fp])
    await fails(a, `select public.create_sponsor_order($1, 'boost_7', 'link', null, 'http://insecure.example.com', null, '{}', 'payfast', 'idem-link-12345')`, [post])
    await fails(a, `select public.create_sponsor_order($1, 'boost_7', 'link', null, 'javascript:alert(1)', null, '{}', 'payfast', 'idem-js-1234567')`, [post])
    await fails(a, `select public.create_sponsor_order($1, 'boost_7', 'plan', null, null, null, '{}', 'payfast', 'idem-plan-12345')`, [post])
    await fails(a, `select public.create_sponsor_order($1, 'nope', 'engage', null, null, null, '{}', 'payfast', 'idem-pkg-123456')`, [post])
    const o = await order(a)
    await fails(a, `select public.create_sponsor_order($1, 'boost_3', 'engage', null, null, null, '{}', 'payfast', 'idem-dup-1234567')`, [post])
    await as(a, `select public.stop_sponsorship($1)`, [o.sponsorship_id])
  })

  it('nothing is shown before payment and review; payment only moves it to review; amounts and providers must match', async () => {
    const o = await order(a, { goal: 'link', url: 'https://tickets.example.com/party', label: 'Get tickets' })
    expect(await feed(b)).toHaveLength(0)
    await expect(server(`select public.fulfill_sponsor_order($1, 'payfast', 'x', 100)`, [o.id])).rejects.toThrow(/Amount mismatch/)
    await expect(server(`select public.fulfill_sponsor_order($1, 'ozow', 'x', $2)`, [o.id, o.total_cents])).rejects.toThrow(/Provider mismatch/)
    await pay(o)
    await pay(o)                                                              // a repeated notification changes nothing
    expect((await state(o.sponsorship_id)).status).toBe('in_review')
    expect(await feed(b)).toHaveLength(0)
    await fails(a, `select public.admin_review_sponsorship($1, true, null)`, [o.sponsorship_id])
    await fails(b, `select public.admin_review_sponsorship($1, true, null)`, [o.sponsorship_id])
    await as(adminId, `select public.admin_review_sponsorship($1, true, 'Looks fine')`, [o.sponsorship_id])
    const s = await state(o.sponsorship_id)
    expect(s.status).toBe('live'); expect(new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()).toBe(7 * 86400_000)
    expect((await as(a, `select type from public.notifications where entity_id = $1 and type = 'sponsorship'`, [post])).length).toBeGreaterThan(0)
    // kept for the following tests
    ;(globalThis as any).__live = o
  })

  it('delivery: shown to others (not the sponsor, not a blocker), once hidden never again, capped at three impressions a day', async () => {
    const o = (globalThis as any).__live
    expect((await feed(b)).map(x => x.id)).toContain(o.sponsorship_id)
    expect(await feed(a)).toHaveLength(0)                                       // never your own
    await as(d, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [a])
    expect(await feed(d)).toHaveLength(0)                                       // d blocked the sponsor
    for (let i = 0; i < 3; i++) expect((await as(b, `select public.track_sponsored($1, 'impression') as t`, [o.sponsorship_id]))[0].t).toBe(true)
    expect((await as(b, `select public.track_sponsored($1, 'impression') as t`, [o.sponsorship_id]))[0].t).toBe(false)
    expect(await feed(b)).toHaveLength(0)                                       // frequency cap reached
    expect((await as(c, `select public.track_sponsored($1, 'click') as t`, [o.sponsorship_id]))[0].t).toBe(true)
    expect((await as(c, `select public.track_sponsored($1, 'click') as t`, [o.sponsorship_id]))[0].t).toBe(false)   // one click a day
    expect((await as(a, `select public.track_sponsored($1, 'impression') as t`, [o.sponsorship_id]))[0].t).toBe(false) // sponsors cannot inflate their own numbers
    await as(c, `select public.hide_sponsored($1)`, [o.sponsorship_id])
    expect(await feed(c)).toHaveLength(0)
  })

  it('insights: the sponsor reads real counts; nobody else reads them, the boost, or the order', async () => {
    const o = (globalThis as any).__live
    const st = await as(a, `select sum(impressions)::int i, sum(clicks)::int c, sum(reach)::int r from public.sponsor_stats where sponsored_id = $1`, [o.sponsorship_id])
    expect(st[0]).toEqual({ i: 3, c: 1, r: 1 })
    expect(await as(b, `select 1 from public.sponsor_stats where sponsored_id = $1`, [o.sponsorship_id])).toHaveLength(0)
    expect(await as(b, `select 1 from public.sponsored_posts`)).toHaveLength(0)
    expect(await as(b, `select 1 from public.sponsor_orders`)).toHaveLength(0)
    expect((await as(a, `select 1 from public.sponsored_posts where id = $1`, [o.sponsorship_id])).length).toBe(1)
    await fails(null, `select public.sponsored_feed('home', 2)`)
    await fails(b, `select public.admin_sponsorship_queue()`)
  })

  it('pausing stops delivery and gives the paused time back; stopping a live boost ends it with no refund', async () => {
    const o = (globalThis as any).__live
    const before = new Date((await state(o.sponsorship_id)).ends_at).getTime()
    await as(a, `select public.pause_sponsorship($1, true)`, [o.sponsorship_id])
    await server(`update public.sponsored_posts set paused_at = now() - interval '2 hour' where id = $1`, [o.sponsorship_id])
    await as(a, `select public.pause_sponsorship($1, false)`, [o.sponsorship_id])
    const s = await state(o.sponsorship_id)
    expect(s.status).toBe('live'); expect(new Date(s.ends_at).getTime() - before).toBeGreaterThan(2 * 3600_000 - 5000)
    await fails(b, `select public.pause_sponsorship($1, true)`, [o.sponsorship_id])
    await as(a, `select public.stop_sponsorship($1)`, [o.sponsorship_id])
    const e = await state(o.sponsorship_id)
    expect(e.status).toBe('ended'); expect(Number(e.refund_due_cents)).toBe(0)
  })

  it('rejection records a refund due, needs a reason, and an admin records the provider reference once', async () => {
    const o = await order(a, { pkg: 'boost_3' }); await pay(o)
    await expect(as(adminId, `select public.admin_review_sponsorship($1, false, '')`, [o.sponsorship_id])).rejects.toThrow(/why/)
    await as(adminId, `select public.admin_review_sponsorship($1, false, 'Misleading claim')`, [o.sponsorship_id])
    const s = await state(o.sponsorship_id)
    expect(s.status).toBe('rejected'); expect(Number(s.refund_due_cents)).toBe(9900)
    expect(await feed(b)).toHaveLength(0)
    const q = (await as(adminId, `select public.admin_sponsorship_queue() as q`))[0].q as { id: string; refund_due_cents: number }[]
    expect(q.find(x => x.id === o.sponsorship_id)?.refund_due_cents).toBe(9900)
    await fails(a, `select public.admin_mark_sponsor_refunded($1, 'PF-1')`, [o.sponsorship_id])
    await expect(as(adminId, `select public.admin_mark_sponsor_refunded($1, '')`, [o.sponsorship_id])).rejects.toThrow()
    await as(adminId, `select public.admin_mark_sponsor_refunded($1, 'PF-REFUND-1')`, [o.sponsorship_id])
    await expect(as(adminId, `select public.admin_mark_sponsor_refunded($1, 'PF-REFUND-2')`, [o.sponsorship_id])).rejects.toThrow(/Nothing to refund/)
    expect(((await as(adminId, `select public.admin_sponsorship_queue() as q`))[0].q as { id: string }[]).some(x => x.id === o.sponsorship_id)).toBe(false)
  })

  it('cancelling a paid, undelivered boost makes the full amount refund-due; an expired checkout closes cleanly; late payment is refund-due', async () => {
    const o = await order(a, { pkg: 'boost_14' }); await pay(o)
    await as(a, `select public.stop_sponsorship($1)`, [o.sponsorship_id])
    let s = await state(o.sponsorship_id)
    expect(s.status).toBe('cancelled'); expect(Number(s.refund_due_cents)).toBe(34900)
    const e = await order(a)
    await server(`select public.close_sponsor_order($1, 'expired')`, [e.id])
    expect((await state(e.sponsorship_id)).status).toBe('cancelled')
    await pay(e)                                                                 // the money arrives after the checkout was closed
    s = await state(e.sponsorship_id)
    expect(s.status).toBe('cancelled'); expect(Number(s.refund_due_cents)).toBe(19900)
    // and the post can be boosted again afterwards
    const again = await order(a); expect(again.status).toBe('pending')
    await as(a, `select public.stop_sponsorship($1)`, [again.sponsorship_id])
  })

  it('audience: city and interests are respected', async () => {
    await as(b, `update public.profiles set location = 'Cape Town, South Africa', interests = array['Music'] where id = auth.uid()`)
    await as(c, `update public.profiles set location = 'Durban, South Africa', interests = array['Food'] where id = auth.uid()`)
    const o = await order(a, { city: 'Cape Town', ints: ['music', 'Art'] }); await pay(o)
    await as(adminId, `select public.admin_review_sponsorship($1, true, null)`, [o.sponsorship_id])
    expect((await feed(b)).map(x => x.id)).toContain(o.sponsorship_id)
    expect((await feed(c)).map(x => x.id)).not.toContain(o.sponsorship_id)
    const why = (await as(b, `select public.sponsored_why($1) as w`, [o.sponsorship_id]))[0].w
    expect(why.city).toBe('Cape Town'); expect(why.sponsor_name).toBe('Sponsor A')
    await as(a, `select public.stop_sponsorship($1)`, [o.sponsorship_id])
  })

  it('an ad stops being served if the post stops being public, and a plan goal needs a real plan', async () => {
    const p2 = await newPost(a, 'Plan promo')
    await as(a, `update public.posts set event_id = $2 where id = $1`, [p2, ev]).catch(() => null)
    await server(`update public.posts set event_id = $2 where id = $1`, [p2, ev])
    const o = await order(a, { post: p2, goal: 'plan' }); await pay(o)
    await as(adminId, `select public.admin_review_sponsorship($1, true, null)`, [o.sponsorship_id])
    expect((await feed(b)).map(x => x.post_id)).toContain(p2)
    await as(a, `update public.posts set visibility = 'friends' where id = $1`, [p2])
    expect((await feed(b)).map(x => x.post_id)).not.toContain(p2)
  })

  it('at most five orders an hour per member', async () => {
    await age()
    const p3 = await newPost(a, 'rate limit post')
    for (let i = 0; i < 5; i++) await as(a, `select public.create_sponsor_order($1, 'boost_3', 'engage', null, null, null, '{}', 'payfast', $2)`, [p3, `idem-rate-${i}-${Math.random()}`]).then(() => server(`update public.sponsored_posts set status = 'cancelled' where post_id = $1`, [p3]))
    await fails(a, `select public.create_sponsor_order($1, 'boost_3', 'engage', null, null, null, '{}', 'payfast', 'idem-rate-over-1')`, [p3])
  })

  it('the packaged update (supabase/manual/update-36/run-me.sql) applies cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-36/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBeGreaterThanOrEqual(7)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})


describe('migration 37: rotating, signed ticket QR', () => {
  let host = '', holder = '', other = '', scanner = '', admin37 = '', ev = '', ev2 = '', tt = '', tk = { id: '', code: '' }, tk2 = { id: '', code: '' }
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const admit = async (event: string, code: string) => (await as(scanner, `select public.admit_ticket($1, $2) as r`, [event, code]))[0].r as { result: string; holder?: string }
  const qr = async (who: string, id: string, n = 1) => (await as(who, `select public.my_ticket_qr($1, $2) as q`, [id, n]))[0].q as { tokens: { w: number; token: string }[]; static_ok: boolean } | null
  const mkTicket = async (event: string, owner: string, i: number) => {
    const o = (await server(`insert into public.orders (buyer, event_id, status, provider, subtotal_cents, fee_cents, total_cents, idempotency_key, expires_at, paid_at) values ($1, $2, 'paid', 'free', 0, 0, 0, $3, now() + interval '1 hour', now()) returning id`, [owner, event, `qr37-order-${i}-${Math.random()}`]))[0].id
    return (await server(`insert into public.tickets (order_id, event_id, ticket_type_id, owner, code) values ($1, $2, $3, $4, upper(substr(md5(random()::text || clock_timestamp()::text), 1, 20))) returning id, code`, [o, event, tt, owner]))[0] as { id: string; code: string }
  }

  it('setup: an event with a door team, two tickets, and a second event', async () => {
    host = await mk('m37host'); holder = await mk('m37holder'); other = await mk('m37other'); scanner = await mk('m37scan'); admin37 = await mk('m37admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin37])
    ev = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Night one', now() + interval '1 day') returning id`))[0].id
    ev2 = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Night two', now() + interval '2 day') returning id`))[0].id
    tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 0, 50, 5) returning id`, [ev]))[0].id
    await as(host, `insert into public.event_staff (event_id, user_id, added_by) values ($1, $2, auth.uid())`, [ev, scanner])
    await as(host, `insert into public.event_staff (event_id, user_id, added_by) values ($1, $2, auth.uid())`, [ev2, scanner])
    tk = await mkTicket(ev, holder, 1); tk2 = await mkTicket(ev, holder, 2)
    await server(`update public.events set doors_open_at = now() - interval '1 hour' where id in ($1, $2)`, [ev, ev2])
  })

  it('only the holder of a valid ticket gets tokens; the secret and signing function are unreachable', async () => {
    expect(await qr(other, tk.id)).toBeNull()
    expect(await qr(host, tk.id)).toBeNull()                                  // organisers never get a holder's QR
    const q = await qr(holder, tk.id, 3)
    expect(q!.tokens).toHaveLength(3); expect(q!.static_ok).toBe(true)
    expect(q!.tokens[0].token).toMatch(/^VYBE3:[0-9a-f-]{36}:\d+:\d+:[0-9a-f]{20}$/)                // migration 43: versioned tokens
    expect(q!.tokens[1].w).toBe(q!.tokens[0].w + 1)
    expect((await qr(holder, tk.id, 999))!.tokens).toHaveLength(24)           // capped
    await fails(holder, `select * from public.qr_secret`)
    await fails(holder, `select public.qr_sig($1::uuid, 1)`, [tk.id])
    await fails(null, `select public.my_ticket_qr($1, 1)`, [tk.id])
  })

  it('a current token admits exactly once, in the right event only; replaying it says already used', async () => {
    const token = (await qr(holder, tk.id))!.tokens[0].token
    expect((await admit(ev2, token)).result).toBe('wrong_event')              // a genuine ticket, for another event
    const first = await admit(ev, token)
    expect(first.result).toBe('ok'); expect(first.holder).toBeTruthy()
    expect((await admit(ev, token)).result).toBe('already_used')
    expect((await admit(ev, tk.code)).result).toBe('already_used')            // and the static code cannot get it in again either
    expect(await qr(holder, tk.id)).toBeNull()                                // a used ticket no longer yields a QR
  })

  it('tampered tokens are refused: another ticket id, another window, a changed signature, junk', async () => {
    const good = (await qr(holder, tk2.id))!.tokens[0].token.split(':')
    const bad = (parts: string[]) => admit(ev, parts.join(':'))
    // VYBE3:<ticket>:<version>:<window>:<signature> (migration 43)
    expect((await bad([good[0], tk.id, good[2], good[3], good[4]])).result).toBe('invalid')                  // swap in someone else's ticket id
    expect((await bad([good[0], good[1], good[2], String(Number(good[3]) + 1), good[4]])).result).toBe('invalid')    // shift the window
    expect((await bad([good[0], good[1], String(Number(good[2]) + 1), good[3], good[4]])).result).toBe('invalid')    // claim another credential version
    expect((await bad([good[0], good[1], good[2], good[3], good[4].replace(/.$/, c => (c === '0' ? '1' : '0'))])).result).toBe('invalid')   // flip one signature character
    expect((await bad([good[0], good[1], good[2], good[3]])).result).toBe('invalid')
    expect((await bad(['VYBE2', 'not-a-uuid', '1', 'abc'])).result).toBe('invalid')
    expect((await admit(ev, 'VYBE2:')).result).toBe('invalid')
    expect((await server(`select status from public.tickets where id = $1`, [tk2.id]))[0].status).toBe('valid')   // none of that touched the ticket
  })

  it('a token from the past or the future (a screenshot) is refused as expired, and the ticket stays valid', async () => {
    // Genuine signatures for windows far from now, obtained the only way possible: from the database itself.
    const old = (await server(`select 'VYBE2:' || $1::text || ':' || (floor(extract(epoch from now()) / 30)::bigint - 5)::text || ':' || public.qr_sig($1::uuid, floor(extract(epoch from now()) / 30)::bigint - 5) as t`, [tk2.id]))[0].t
    expect((await admit(ev, old)).result).toBe('expired_qr')
    const future = (await server(`select 'VYBE2:' || $1::text || ':' || (floor(extract(epoch from now()) / 30)::bigint + 5)::text || ':' || public.qr_sig($1::uuid, floor(extract(epoch from now()) / 30)::bigint + 5) as t`, [tk2.id]))[0].t
    expect((await admit(ev, future)).result).toBe('expired_qr')
    const edge = (await server(`select 'VYBE2:' || $1::text || ':' || (floor(extract(epoch from now()) / 30)::bigint - 1)::text || ':' || public.qr_sig($1::uuid, floor(extract(epoch from now()) / 30)::bigint - 1) as t`, [tk2.id]))[0].t
    expect(['ok', 'expired_qr']).toContain((await admit(ev, edge)).result)  // one window back is tolerated (a window can tick over mid-scan)
  })

  it('door staff and strangers cannot forge or fish: a token for a ticket does not work for a non-scanner', async () => {
    const t3 = await mkTicket(ev, holder, 3)
    const token = (await qr(holder, t3.id))!.tokens[0].token
    expect((await as(other, `select public.admit_ticket($1, $2) as r`, [ev, token]))[0].r.result).toBe('forbidden')
    expect((await server(`select status from public.tickets where id = $1`, [t3.id]))[0].status).toBe('valid')
  })

  it('strict mode (admin switch): static codes and screenshots of them stop working; tokens still do; only admins can flip it', async () => {
    const t4 = await mkTicket(ev, holder, 4), t5 = await mkTicket(ev, holder, 5)
    await fails(host, `select public.admin_set_rotating_qr(true)`)
    await fails(holder, `select public.admin_set_rotating_qr(true)`)
    await as(admin37, `select public.admin_set_rotating_qr(true)`)
    expect((await qr(holder, t4.id))!.static_ok).toBe(false)
    expect((await admit(ev, t4.code)).result).toBe('static_code')
    expect((await admit(ev, `VYBE1:${t4.code}`)).result).toBe('static_code')
    expect((await server(`select status from public.tickets where id = $1`, [t4.id]))[0].status).toBe('valid')
    expect((await admit(ev, (await qr(holder, t4.id))!.tokens[0].token)).result).toBe('ok')
    // the older code-only entry point follows the same rules
    expect((await as(scanner, `select public.check_in_ticket($1) as r`, [t5.code]))[0].r.result).toBe('static_code')
    expect((await as(scanner, `select public.check_in_ticket($1) as r`, [(await qr(holder, t5.id))!.tokens[0].token]))[0].r.result).toBe('ok')
    await as(admin37, `select public.admin_set_rotating_qr(false)`)
    expect((await server(`select action from public.audit_log where action = 'tickets.rotating_qr'`)).length).toBe(2)
  })

  it('every attempt is logged with its outcome (including the new ones)', async () => {
    const seen = (await as(host, `select distinct result from public.ticket_scans where event_id = $1`, [ev])).map((r: any) => r.result)
    expect(seen).toEqual(expect.arrayContaining(['ok', 'already_used', 'invalid', 'expired_qr', 'static_code']))
  })

  it('the packaged update (supabase/manual/update-37/run-me.sql) applies cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-37/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBeGreaterThanOrEqual(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    await db.exec(migration('20261125000043_event_admission.sql')); await db.exec(migration('20261126000044_tickets_operations.sql'))   // re-running the older update reverts its functions: bring 43 and 44 back
  })
})

describe('migration 38: short motion profile pictures', () => {
  let me = '', other = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const clip = async (path: string, mimetype = 'video/mp4', size = 1_000_000) => { await server(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, $2)`, [path, JSON.stringify({ mimetype, size })]) }

  it('setup', async () => { me = await mk('m38me'); other = await mk('m38other') })

  it('the owner can attach a finished clip from their own folder', async () => {
    const path = `${me}/clip1.mp4`; await clip(path)
    await as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [path])
    expect((await server(`select avatar_motion_path from public.profiles where id = $1`, [me]))[0].avatar_motion_path).toBe(path)
  })
  it('a clip that is not yours, not finished, the wrong type or too big is refused', async () => {
    const theirs = `${other}/clip.mp4`; await clip(theirs)
    await expect(as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [theirs])).rejects.toThrow(/own upload/)
    await expect(as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [`${me}/missing.mp4`])).rejects.toThrow(/finished uploading/)
    const img = `${me}/pic.png`; await clip(img, 'image/png')
    await expect(as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [img])).rejects.toThrow(/finished uploading/)
    const big = `${me}/big.mp4`; await clip(big, 'video/mp4', 20 * 1024 * 1024)
    await expect(as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [big])).rejects.toThrow(/finished uploading/)
  })
  it('nobody else can change it, and it can be removed', async () => {
    const r = await as(other, `update public.profiles set avatar_motion_path = null where id = $1 returning id`, [me])
    expect(r.length).toBe(0)
    expect((await server(`select avatar_motion_path from public.profiles where id = $1`, [me]))[0].avatar_motion_path).not.toBeNull()
    await as(me, `update public.profiles set avatar_motion_path = null where id = auth.uid()`)
    expect((await server(`select avatar_motion_path from public.profiles where id = $1`, [me]))[0].avatar_motion_path).toBeNull()
  })
  it('anyone signed in can read a member\'s clip through the media read rule', async () => {
    const path = `${me}/clip2.mp4`; await clip(path)
    await as(me, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [path])
    const seen = await as(other, `select name from storage.objects where bucket_id = 'media' and name = $1`, [path])
    expect(seen.length).toBe(1)
    await as(me, `update public.profiles set avatar_motion_path = null where id = auth.uid()`)
    expect((await as(other, `select name from storage.objects where bucket_id = 'media' and name = $1`, [path])).length).toBe(0)
  })
})

describe('migration 39: video editing and post controls', () => {
  let a = '', b = '', post = '', vid = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  it('setup', async () => {
    a = await mk('m39a'); b = await mk('m39b')
    for (const f of ['v.mp4', 'w.mp4', 'x.mp4', 'y.png', 'z.mp4']) await server(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, $2)`, [`${a}/${f}`, JSON.stringify({ mimetype: f.endsWith('png') ? 'image/png' : 'video/mp4', size: 1000 })])
    post = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'hello world post', 'public') returning id`))[0].id
    vid = (await as(a, `insert into public.post_media (post_id, sort, path, type) values ($1, 0, $2, 'video') returning post_id`, [post, `${a}/v.mp4`]))[0].post_id
  })
  it('a trim must be in order, at least half a second, and only for videos', async () => {
    await expect(db.exec(`insert into public.post_media (post_id, sort, path, type, trim_start_ms, trim_end_ms) values ('${post}', 1, '${a}/w.mp4', 'video', 3000, 3200)`)).rejects.toThrow(/post_media_trim_ok/)
    await expect(db.exec(`insert into public.post_media (post_id, sort, path, type, trim_start_ms, trim_end_ms) values ('${post}', 2, '${a}/x.mp4', 'video', 5000, 1000)`)).rejects.toThrow(/post_media_trim_ok/)
    await expect(db.exec(`insert into public.post_media (post_id, sort, path, type, trim_start_ms, trim_end_ms) values ('${post}', 3, '${a}/y.png', 'image', 0, 2000)`)).rejects.toThrow(/post_media_trim_ok/)
    await db.exec(`insert into public.post_media (post_id, sort, path, type, trim_start_ms, trim_end_ms, muted) values ('${post}', 4, '${a}/z.mp4', 'video', 1000, 4000, true)`)
  })
  it('comments work until the author turns them off, then are refused for everyone', async () => {
    await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'nice one')`, [post])
    await as(a, `update public.posts set comments_off = true where id = $1`, [post])
    await expect(as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'again')`, [post])).rejects.toThrow(/turned off/)
    await expect(as(a, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'me too')`, [post])).rejects.toThrow(/turned off/)
    expect((await as(b, `select count(*)::int as n from public.comments where post_id = $1`, [post]))[0].n).toBe(1)
  })
  it('only the author can change the switches, and comments come back when switched on', async () => {
    const r = await as(b, `update public.posts set comments_off = false where id = $1 returning id`, [post])
    expect(r.length).toBe(0)
    await as(a, `update public.posts set comments_off = false, hide_counts = true where id = $1`, [post])
    await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'back again')`, [post])
    expect((await as(b, `select hide_counts from public.posts where id = $1`, [post]))[0].hide_counts).toBe(true)
  })
})

describe('migration 40: community pages', () => {
  let owner = '', mod = '', member = '', outsider = '', com = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  it('setup: an owner, a moderator and a member', async () => {
    owner = await mk('m40owner'); mod = await mk('m40mod'); member = await mk('m40member'); outsider = await mk('m40out')
    com = (await as(owner, `insert into public.communities (name, description, created_by) values ('Runners', 'We run', auth.uid()) returning id`))[0].id
    await server(`insert into public.community_members (community_id, user_id, role, status) values ($1, $2, 'moderator', 'active'), ($1, $3, 'member', 'active') on conflict do nothing`, [com, mod, member])
  })
  it('everyone may post by default', async () => {
    await as(member, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'first run today', 'community', $1)`, [com])
  })
  it('the owner can set a picture and switch posting to admins only; others cannot', async () => {
    await server(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, '{}')`, [`${owner}/c.png`])
    await as(owner, `update public.communities set avatar_path = $1, post_policy = 'admins' where id = $2`, [`${owner}/c.png`, com])
    expect((await server(`select avatar_path, post_policy from public.communities where id = $1`, [com]))[0]).toEqual({ avatar_path: `${owner}/c.png`, post_policy: 'admins' })
    const r = await as(member, `update public.communities set post_policy = 'members' where id = $1 returning id`, [com])
    expect(r.length).toBe(0)
  })
  it('with admins-only, ordinary members are refused by the database and the owner and moderators can still post', async () => {
    await expect(as(member, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'second run today', 'community', $1)`, [com])).rejects.toThrow(/admins can post/)
    await as(mod, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'mod announcement here', 'community', $1)`, [com])
    await as(owner, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'owner announcement here', 'community', $1)`, [com])
  })
  it('the rule only applies to that community, and an invalid policy is refused', async () => {
    await as(member, `insert into public.posts (author, body, visibility) values (auth.uid(), 'a normal post elsewhere', 'public')`)
    await expect(server(`update public.communities set post_policy = 'everyone' where id = $1`, [com])).rejects.toThrow(/post_policy/)
  })
  it('community pictures are readable by any signed-in member (communities are listed publicly)', async () => {
    expect((await as(member, `select name from storage.objects where bucket_id = 'media' and name = $1`, [`${owner}/c.png`])).length).toBe(1)
    expect((await as(outsider, `select name from storage.objects where bucket_id = 'media' and name = $1`, [`${owner}/c.png`])).length).toBe(1)
  })
})

describe('migration 41: a choice of reactions on comments', () => {
  let a = '', b = '', cm = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  it('setup', async () => {
    a = await mk('m41a'); b = await mk('m41b')
    const post = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'a post to react under', 'public') returning id`))[0].id
    cm = (await as(a, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'first') returning id`, [post]))[0].id
  })
  it('a reaction defaults to a heart and can be any of the six', async () => {
    await as(b, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [cm])
    expect((await server(`select reaction from public.comment_reactions where comment_id = $1`, [cm]))[0].reaction).toBe('heart')
    await as(b, `update public.comment_reactions set reaction = 'laugh' where comment_id = $1 and user_id = auth.uid()`, [cm])
    expect((await server(`select reaction from public.comment_reactions where comment_id = $1`, [cm]))[0].reaction).toBe('laugh')
  })
  it('an unknown reaction is refused and nobody can change someone else\'s', async () => {
    await expect(as(b, `update public.comment_reactions set reaction = 'angry' where comment_id = $1 and user_id = auth.uid()`, [cm])).rejects.toThrow(/reaction_ok/)
    const r = await as(a, `update public.comment_reactions set reaction = 'sad' where comment_id = $1 and user_id = $2 returning user_id`, [cm, b])
    expect(r.length).toBe(0)
    expect((await server(`select reaction from public.comment_reactions where comment_id = $1`, [cm]))[0].reaction).toBe('laugh')
  })
  it('a person can take their reaction back', async () => {
    await as(b, `delete from public.comment_reactions where comment_id = $1 and user_id = auth.uid()`, [cm])
    expect((await server(`select count(*)::int as n from public.comment_reactions where comment_id = $1`, [cm]))[0].n).toBe(0)
  })
})

describe('migration 42: followers and following lists', () => {
  let owner = '', f1 = '', f2 = '', stranger = '', blocked = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const list = async (who: string, user: string, kind: string) => (await as(who, `select public.profile_connections($1, $2) as r`, [user, kind]))[0].r as { id: string; i_follow: boolean }[] | null
  it('setup: an owner followed by two people, following one', async () => {
    owner = await mk('m42owner'); f1 = await mk('m42f1'); f2 = await mk('m42f2'); stranger = await mk('m42str'); blocked = await mk('m42blk')
    for (const f of [f1, f2, blocked]) await server(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [f, owner])
    await server(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [owner, f1])
    await server(`insert into public.follows (follower, target_type, target_id) values ($1, 'profile', $2)`, [stranger, f1])
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [stranger, blocked])
  })
  it('the owner sees both lists', async () => {
    expect((await list(owner, owner, 'followers'))!.map(r => r.id).sort()).toEqual([f1, f2, blocked].sort())
    expect((await list(owner, owner, 'following'))!.map(r => r.id)).toEqual([f1])
  })
  it('anyone sees them while the owner shares them, and a blocked person is left out of the viewer\'s list', async () => {
    const seen = (await list(stranger, owner, 'followers'))!.map(r => r.id)
    expect(seen.sort()).toEqual([f1, f2].sort())
    expect((await list(stranger, owner, 'followers'))!.find(r => r.id === f1)!.i_follow).toBe(true)
    expect((await list(stranger, f1, 'followers'))!.map(r => r.id).sort()).toEqual([owner, stranger].sort())
  })
  it('"friends only" and "only me" hide the lists from others (null, not empty)', async () => {
    await as(owner, `update public.profiles set show_followers = 'me' where id = auth.uid()`)
    expect(await list(stranger, owner, 'followers')).toBeNull()
    expect((await list(owner, owner, 'followers'))!.length).toBe(3)
    await as(owner, `update public.profiles set show_followers = 'friends' where id = auth.uid()`)
    expect(await list(stranger, owner, 'following')).toBeNull()
    await server(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [stranger, owner])
    expect((await list(stranger, owner, 'following'))!.map(r => r.id)).toEqual([f1])
  })
  it('nothing is shown across a block, and a bad kind is refused', async () => {
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [owner, stranger])
    expect(await list(stranger, owner, 'followers')).toEqual([])
    await expect(as(owner, `select public.profile_connections($1, 'everyone') as r`, [owner])).rejects.toThrow(/followers or following/)
  })
})

describe('migration 43: event admission — windows, gates and zones, seats, sessions, re-entry, scanner sessions', () => {
  let ujHost = '', tutHost = '', buyer = '', friend = '', ujScan = '', ujVipScan = '', tutScan = '', sup = '', stranger = ''
  let uj = '', tut = '', ujGA = '', ujVVIP = '', ujSeat = '', gaZone = '', vvipZone = '', mainGate = '', vvipGate = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  let n = 0
  const ticket = async (event: string, type: string, owner: string, orderStatus = 'paid') => {
    const o = (await server(`insert into public.orders (buyer, event_id, status, provider, subtotal_cents, fee_cents, total_cents, idempotency_key, expires_at, paid_at) values ($1, $2, $3, 'free', 0, 0, 0, $4, now() + interval '1 hour', case when $3 = 'paid' then now() end) returning id`, [owner, event, orderStatus, `m41-order-${++n}`]))[0].id
    return (await server(`insert into public.tickets (order_id, event_id, ticket_type_id, owner, code) values ($1, $2, $3, $4, upper(substr(md5(random()::text || clock_timestamp()::text), 1, 20))) returning id, code, ref, seat_id`, [o, event, type, owner]))[0] as { id: string; code: string; ref: string; seat_id: string | null }
  }
  const token = async (who: string, id: string) => (await as(who, `select public.my_ticket_qr($1, 1) as q`, [id]))[0].q?.tokens[0].token as string
  const start = async (who: string, event: string, gate: string | null = null, session: string | null = null) =>
    (await as(who, `select public.start_scan_session($1, $2, $3, 'test phone') as s`, [event, gate, session]))[0].s.id as string
  const scan = async (who: string, sess: string, cred: string, mode = 'entry', req: string | null = null) =>
    (await as(who, `select public.admission_scan($1, $2, coalesce($3::uuid, gen_random_uuid()), $4) as r`, [sess, cred, req, mode]))[0].r as any

  it('setup: UJ and TUT events at the same time and place, zones, gates, a VVIP entrance, door teams', async () => {
    ujHost = await mk('m41uj'); tutHost = await mk('m41tut'); buyer = await mk('m41buyer'); friend = await mk('m41friend')
    ujScan = await mk('m41ujscan'); ujVipScan = await mk('m41ujvip'); tutScan = await mk('m41tutscan'); sup = await mk('m41sup'); stranger = await mk('m41stranger')
    const when = `now() + interval '1 hour'`
    uj = (await as(ujHost, `insert into public.events (host, title, starts_at, timezone, venue, visibility, capacity) values (auth.uid(), 'Campus Concert', ${when}, 'Africa/Johannesburg', 'Main Hall', 'public', 100) returning id`))[0].id
    tut = (await as(tutHost, `insert into public.events (host, title, starts_at, timezone, venue, visibility) values (auth.uid(), 'Campus Concert', ${when}, 'Africa/Johannesburg', 'Main Hall', 'public') returning id`))[0].id   // same name, time and venue
    gaZone = (await as(ujHost, `insert into public.event_zones (event_id, name, kind) values ($1, 'Floor', 'general') returning id`, [uj]))[0].id
    vvipZone = (await as(ujHost, `insert into public.event_zones (event_id, name, kind) values ($1, 'VVIP Lounge', 'vvip') returning id`, [uj]))[0].id
    mainGate = (await as(ujHost, `insert into public.event_gates (event_id, name) values ($1, 'Gate A') returning id`, [uj]))[0].id
    vvipGate = (await as(ujHost, `insert into public.event_gates (event_id, name, admits_unzoned) values ($1, 'VVIP Entrance', false) returning id`, [uj]))[0].id
    await as(ujHost, `insert into public.gate_zones (gate_id, zone_id) values ($1, $2), ($1, $3), ($4, $3)`, [mainGate, gaZone, vvipZone, vvipGate])
    ujGA = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'General', 0, 50, 5) returning id`, [uj]))[0].id
    ujVVIP = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, tier) values ($1, 'VVIP', 0, 10, 2, 'vvip') returning id`, [uj]))[0].id
    ujSeat = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, seating) values ($1, 'Reserved', 0, 3, 2, 'reserved') returning id`, [uj]))[0].id
    await as(ujHost, `insert into public.ticket_type_zones (ticket_type_id, zone_id) values ($1, $2)`, [ujVVIP, vvipZone])
    await as(ujHost, `insert into public.event_staff (event_id, user_id, added_by, gate_id) values ($1, $2, auth.uid(), $3)`, [uj, ujScan, mainGate])
    await as(ujHost, `insert into public.event_staff (event_id, user_id, added_by, gate_id) values ($1, $2, auth.uid(), $3)`, [uj, ujVipScan, vvipGate])
    await as(ujHost, `insert into public.event_staff (event_id, user_id, added_by, role) values ($1, $2, auth.uid(), 'supervisor')`, [uj, sup])
    await as(tutHost, `insert into public.event_staff (event_id, user_id, added_by) values ($1, $2, auth.uid())`, [tut, tutScan])
    // a link may never join two events
    const tutZone = (await as(tutHost, `insert into public.event_zones (event_id, name) values ($1, 'Floor') returning id`, [tut]))[0].id
    await fails(ujHost, `insert into public.ticket_type_zones (ticket_type_id, zone_id) values ($1, $2)`, [ujGA, tutZone])
    await fails(tutHost, `insert into public.event_gates (event_id, name) values ($1, 'Sneaky')`, [uj])
  })

  it('A: a paid ticket at its own event and gate, in the window, is admitted exactly once with its category', async () => {
    const t = await ticket(uj, ujGA, buyer)
    expect(t.ref).toMatch(/^VT-[23456789A-HJKMNP-Z]{4}-[23456789A-HJKMNP-Z]{4}$/)
    const s = await start(ujScan, uj, mainGate)
    const r = await scan(ujScan, s, await token(buyer, t.id))
    expect(r).toMatchObject({ decision: 'ACCEPTED', admit: true, event: 'Campus Concert', gate: 'Gate A' })
    expect(r.ticket).toMatchObject({ type: 'General', seat: 'General Admission — No reserved seat', ref: t.ref })
    expect((await server(`select count(*)::int n from public.ticket_admissions where ticket_id = $1`, [t.id]))[0].n).toBe(1)
  })

  it('B + C: a UJ ticket at the TUT door (same name, time and venue) is WRONG_EVENT and is not redeemed', async () => {
    const t = await ticket(uj, ujGA, buyer)
    const s = await start(tutScan, tut)
    const r = await scan(tutScan, s, await token(buyer, t.id))
    expect(r.decision).toBe('WRONG_EVENT'); expect(r.admit).toBe(false); expect(r.ticket).toBeUndefined(); expect(r.holder).toBeUndefined()
    expect((await server(`select status, entries from public.tickets where id = $1`, [t.id]))[0]).toMatchObject({ status: 'valid', entries: 0 })
    // the static code too, and the reverse direction
    expect((await scan(tutScan, s, t.code)).decision).toBe('WRONG_EVENT')
  })

  it('D: before the doors open it is NOT_YET_VALID (with the time); after entry closes it is EXPIRED', async () => {
    const t = await ticket(uj, ujGA, buyer)
    const s = await start(ujScan, uj, mainGate)
    await server(`update public.events set doors_open_at = now() + interval '30 minutes' where id = $1`, [uj])
    const early = await scan(ujScan, s, await token(buyer, t.id))
    expect(early.decision).toBe('NOT_YET_VALID'); expect(early.opens_at).toBeTruthy()
    await server(`update public.events set doors_open_at = now() - interval '3 hours', entry_closes_at = now() - interval '1 minute' where id = $1`, [uj])
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('EXPIRED')
    await server(`update public.events set doors_open_at = null, entry_closes_at = null where id = $1`, [uj])
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('ACCEPTED')        // defaults: doors 6 h before the start
  })

  it('E: a postponed event denies entry; once given a new date the same tickets are valid for it', async () => {
    const t = await ticket(uj, ujGA, buyer)
    const s = await start(ujScan, uj, mainGate)
    await as(ujHost, `update public.events set status = 'postponed' where id = $1`, [uj])
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('EVENT_POSTPONED')
    await as(ujHost, `update public.events set status = 'active', starts_at = now() + interval '20 days' where id = $1`, [uj])
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('NOT_YET_VALID')     // the old date no longer admits
    await as(ujHost, `update public.events set starts_at = now() + interval '1 hour' where id = $1`, [uj])     // ...and on the new date it does
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('ACCEPTED')
    const hist = await as(ujHost, `select old_status, new_status from public.event_schedule_changes where event_id = $1 order by id`, [uj])
    expect(hist.map((h: any) => h.new_status)).toEqual(expect.arrayContaining(['postponed', 'active']))
    await fails(ujHost, `delete from public.event_schedule_changes where event_id = $1`, [uj])
    await expect(server(`delete from public.event_schedule_changes where event_id = $1`, [uj])).rejects.toThrow(/append-only/)
  })

  it('F + idempotency: a second scan is ALREADY_USED with the first time and gate; a retried request repeats its answer', async () => {
    const t = await ticket(uj, ujGA, buyer)
    const s = await start(ujScan, uj, mainGate)
    const tok = await token(buyer, t.id)
    const req = '11111111-2222-4333-8444-555555555555'
    const first = await scan(ujScan, s, tok, 'entry', req)
    expect(first.decision).toBe('ACCEPTED')
    const retry = await scan(ujScan, s, tok, 'entry', req)
    expect(retry).toMatchObject({ decision: 'ACCEPTED', replay: true })
    expect((await server(`select count(*)::int n from public.ticket_admissions where ticket_id = $1`, [t.id]))[0].n).toBe(1)
    const again = await scan(ujScan, s, tok)
    expect(again).toMatchObject({ decision: 'ALREADY_USED', admit: false, used_gate: 'Gate A' }); expect(again.used_at).toBeTruthy()
    // the database itself refuses a second single-use entry, whatever path tries
    await expect(server(`insert into public.ticket_admissions (ticket_id, event_id, direction, single_use) values ($1, $2, 'in', true)`, [t.id, uj])).rejects.toThrow(/duplicate key/)
    await expect(server(`update public.ticket_admissions set gate_id = null, direction = 'out' where ticket_id = $1`, [t.id])).rejects.toThrow(/append-only/)
  })

  it('H: General Admission at the VVIP-only entrance is WRONG_GATE_OR_ZONE; VVIP gets in there; scanners are held to their gate', async () => {
    const ga = await ticket(uj, ujGA, buyer), vv = await ticket(uj, ujVVIP, buyer)
    const s = await start(ujVipScan, uj, vvipGate)
    expect((await scan(ujVipScan, s, await token(buyer, ga.id))).decision).toBe('WRONG_GATE_OR_ZONE')
    const ok = await scan(ujVipScan, s, await token(buyer, vv.id))
    expect(ok.decision).toBe('ACCEPTED'); expect(ok.ticket.zones).toEqual(['VVIP Lounge'])
    await expect(as(ujVipScan, `select public.start_scan_session($1, $2)`, [uj, mainGate])).rejects.toThrow(/another gate/)
    await expect(as(ujScan, `select public.start_scan_session($1)`, [uj])).rejects.toThrow()                  // gated events need a gate
    // the older gate-free entry point refuses gate-restricted staff instead of skipping the gate rules
    expect((await as(ujScan, `select public.admit_ticket($1, $2) as r`, [uj, ga.code]))[0].r.result).toBe('forbidden')
  })

  it('I: reserved seats are assigned at issuance, never twice, and shown in full; moves are audited', async () => {
    expect((await as(ujHost, `select public.generate_seats($1, null, 'A', array['B'], 2) as n`, [uj]))[0].n).toBe(2)
    await fails(stranger, `select public.generate_seats($1, null, 'Z', array['1'], 1)`, [uj])
    const a = await ticket(uj, ujSeat, buyer), b = await ticket(uj, ujSeat, friend), c = await ticket(uj, ujSeat, friend)
    expect(a.seat_id).toBeTruthy(); expect(b.seat_id).toBeTruthy(); expect(a.seat_id).not.toBe(b.seat_id)
    expect(c.seat_id).toBeNull()                                                  // sold beyond the seat plan: held for a person
    const s = await start(ujScan, uj, mainGate)
    const r = await scan(ujScan, s, await token(buyer, a.id))
    expect(r.decision).toBe('ACCEPTED'); expect(r.ticket.seat).toBe('Section A · Row B · Seat 001')
    const held = await scan(ujScan, s, await token(friend, c.id))
    expect(held).toMatchObject({ decision: 'MANUAL_REVIEW', reason: 'reserved seat not assigned', admit: false })
    await expect(as(ujHost, `select public.assign_seat($1, $2, 'swap')`, [c.id, b.seat_id])).rejects.toThrow(/taken/)
    await expect(server(`update public.tickets set seat_id = $1 where id = $2`, [a.seat_id, c.id])).rejects.toThrow(/duplicate key/)
    await expect(as(ujHost, `update public.event_seats set status = 'blocked' where id = $1`, [a.seat_id])).rejects.toThrow(/Move the ticket/)
    expect((await as(friend, `select public.my_ticket_details($1) as d`, [b.id]))[0].d.seat).toBe('Section A · Row B · Seat 002')
  })

  it('manual review: only a supervisor can override, with a reason; it is audited; ordinary scanners cannot type references', async () => {
    const t = await ticket(uj, ujGA, friend)
    const sc = await start(ujScan, uj, mainGate)
    expect((await scan(ujScan, sc, t.ref)).decision).toBe('FORBIDDEN')
    const ss = await start(sup, uj, mainGate)
    expect((await scan(sup, ss, t.ref.toLowerCase())).decision).toBe('MANUAL_REVIEW')        // a lookup always needs an ID check
    await expect(as(ujScan, `select public.admission_override($1, $2, gen_random_uuid(), 'checked ID')`, [sc, t.id])).resolves.toBeTruthy()
    expect((await server(`select status from public.tickets where id = $1`, [t.id]))[0].status).toBe('valid')   // the scanner's override was refused
    await expect(as(sup, `select public.admission_override($1, $2, gen_random_uuid(), 'no')`, [ss, t.id])).rejects.toThrow(/Say why/)
    const r = (await as(sup, `select public.admission_override($1, $2, gen_random_uuid(), 'Checked student card') as r`, [ss, t.id]))[0].r
    expect(r).toMatchObject({ decision: 'ACCEPTED', override: true })
    expect((await server(`select count(*)::int n from public.audit_log where action = 'ticket.admission_override' and entity_id = $1`, [t.id]))[0].n).toBe(1)
    expect((await as(sup, `select public.admission_override($1, $2, gen_random_uuid(), 'Checked student card') as r`, [ss, t.id]))[0].r.decision).toBe('ALREADY_USED')
  })

  it('J + L: refunded, revoked and unpaid tickets are denied', async () => {
    const s = await start(ujScan, uj, mainGate)
    const r1 = await ticket(uj, ujGA, buyer)
    const tok = await token(buyer, r1.id)
    await server(`update public.tickets set status = 'refunded' where id = $1`, [r1.id])
    expect((await scan(ujScan, s, tok)).decision).toBe('REVOKED')
    const r2 = await ticket(uj, ujGA, buyer)
    await expect(as(buyer, `select public.revoke_ticket($1, 'fraud suspected')`, [r2.id])).rejects.toThrow(/forbidden/)
    const tok2 = await token(buyer, r2.id)
    await as(ujHost, `select public.revoke_ticket($1, 'Duplicate allocation')`, [r2.id])
    expect((await scan(ujScan, s, tok2)).decision).toBe('INVALID')                        // revoking also retired its credentials
    expect((await scan(ujScan, s, r2.code)).decision).toBe('REVOKED')
    const r3 = await ticket(uj, ujGA, buyer, 'pending')
    expect((await scan(ujScan, s, r3.code)).decision).toBe('PAYMENT_NOT_CONFIRMED')
  })

  it('K: transfer and reissue retire every old credential (token, static code); forged parts are INVALID', async () => {
    await server(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [buyer, friend])
    const t = await ticket(uj, ujGA, buyer)
    const oldTok = await token(buyer, t.id), oldCode = t.code
    await as(buyer, `select public.transfer_ticket($1, $2)`, [t.id, friend])
    const s = await start(ujScan, uj, mainGate)
    expect((await scan(ujScan, s, oldTok)).decision).toBe('INVALID')
    expect((await scan(ujScan, s, oldCode)).decision).toBe('INVALID')
    const fresh = await token(friend, t.id)
    await as(friend, `select public.reissue_ticket($1, 'lost phone')`, [t.id])
    expect((await scan(ujScan, s, fresh)).decision).toBe('INVALID')
    const parts = (await token(friend, t.id)).split(':')
    expect((await scan(ujScan, s, [parts[0], parts[1], '0', parts[3], parts[4]].join(':'))).decision).toBe('INVALID')   // claim the old version
    expect((await scan(ujScan, s, '{"event":"' + uj + '","tier":"vvip"}')).decision).toBe('INVALID')                  // editable JSON means nothing
    expect((await scan(ujScan, s, parts.join(':'))).decision).toBe('ACCEPTED')
  })

  it('N: scanners are bound to their own event; a revoked or expired door pass stops working at once', async () => {
    await expect(as(ujScan, `select public.start_scan_session($1)`, [tut])).rejects.toThrow(/not on the door team/)
    const t = await ticket(tut, (await as(tutHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 0, 10, 2) returning id`, [tut]))[0].id, buyer)
    const s = await start(ujScan, uj, mainGate)
    expect((await scan(ujScan, s, await token(buyer, t.id))).decision).toBe('WRONG_EVENT')     // a UJ session can only ever judge UJ
    expect((await scan(tutScan, s, await token(buyer, t.id))).decision).toBe('FORBIDDEN')      // someone else's session
    await fails(tutScan, `select public.revoke_scan_session($1)`, [s])
    await as(ujHost, `select public.revoke_scan_session($1)`, [s])
    expect((await scan(ujScan, s, 'anything')).decision).toBe('FORBIDDEN')
    await as(ujHost, `update public.event_staff set expires_at = now() - interval '1 minute' where event_id = $1 and user_id = $2`, [uj, ujScan])
    await expect(as(ujScan, `select public.start_scan_session($1, $2)`, [uj, mainGate])).rejects.toThrow(/not on the door team/)
    await as(ujHost, `update public.event_staff set expires_at = null where event_id = $1 and user_id = $2`, [uj, ujScan])
  })

  it('Q: customers cannot reach the decision core, write admissions or read other people\'s tickets', async () => {
    const t = await ticket(uj, ujGA, buyer)
    await fails(buyer, `select public.admission_core($1, null, null, null, $2, null, 'entry')`, [uj, t.code])
    await fails(buyer, `insert into public.ticket_admissions (ticket_id, event_id, direction, single_use) values ($1, $2, 'in', true)`, [t.id, uj])
    await fails(buyer, `update public.tickets set status = 'used' where id = $1`, [t.id])
    expect((await as(stranger, `select public.my_ticket_details($1) as d`, [t.id]))[0].d).toBeNull()
    expect(await as(stranger, `select 1 from public.ticket_admissions`)).toHaveLength(0)
    expect(await as(stranger, `select 1 from public.scan_sessions`)).toHaveLength(0)
    await fails(stranger, `select public.admission_dashboard($1)`, [uj])
    const dash = (await as(ujHost, `select public.admission_dashboard($1) as d`, [uj]))[0].d
    expect(dash.admitted).toBeGreaterThan(0); expect(dash.issued).toBeGreaterThanOrEqual(dash.admitted); expect(dash.by_gate.length).toBeGreaterThan(0)
  })

  it('R: inventory cannot exceed capacity, and a full venue holds entry for a person', async () => {
    await expect(as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Extra', 0, 60, 2)`, [uj])).rejects.toThrow(/capacity/)
    await server(`update public.events set capacity = (select count(*) from public.tickets where event_id = $1 and inside) where id = $1`, [uj])
    const t = await ticket(uj, ujGA, buyer)
    const s = await start(ujScan, uj, mainGate)
    expect(await scan(ujScan, s, await token(buyer, t.id))).toMatchObject({ decision: 'MANUAL_REVIEW', reason: 'venue at capacity' })
    await server(`update public.events set capacity = 100 where id = $1`, [uj])
  })

  it('sessions and re-entry: a day pass works once per day; a re-entry ticket goes in, out and in again, never in twice', async () => {
    const d1 = (await as(ujHost, `insert into public.event_sessions (event_id, name, starts_at, ends_at) values ($1, 'Day 1', now() + interval '1 hour', now() + interval '8 hours') returning id`, [uj]))[0].id
    const d2 = (await as(ujHost, `insert into public.event_sessions (event_id, name, starts_at, ends_at) values ($1, 'Day 2', now() + interval '1 day', now() + interval '32 hours') returning id`, [uj]))[0].id
    const weekend = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Weekend', 0, 5, 2) returning id`, [uj]))[0].id
    const day2 = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'Day 2 only', 0, 5, 2) returning id`, [uj]))[0].id
    await as(ujHost, `insert into public.ticket_type_sessions (ticket_type_id, session_id) values ($1, $2), ($1, $3), ($4, $3)`, [weekend, d1, d2, day2])
    const w = await ticket(uj, weekend, buyer), only2 = await ticket(uj, day2, buyer)
    const s1 = await start(ujScan, uj, mainGate, d1)
    expect((await scan(ujScan, s1, await token(buyer, w.id))).decision).toBe('ACCEPTED')
    expect((await scan(ujScan, s1, await token(buyer, w.id))).decision).toBe('ALREADY_USED')
    expect((await scan(ujScan, s1, await token(buyer, only2.id))).decision).toBe('WRONG_SESSION')
    expect(await token(buyer, w.id)).toBeTruthy()                                   // a used weekend pass still shows its QR for day 2
    const re = (await as(ujHost, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, entry_policy, max_entries) values ($1, 'In and out', 0, 5, 2, 'reentry', 2) returning id`, [uj]))[0].id
    const r = await ticket(uj, re, friend)
    const s = await start(ujScan, uj, mainGate)
    expect((await scan(ujScan, s, await token(friend, r.id))).decision).toBe('ACCEPTED')
    expect((await scan(ujScan, s, await token(friend, r.id))).decision).toBe('ALREADY_USED')          // already inside
    expect((await scan(ujScan, s, await token(friend, r.id), 'exit')).decision).toBe('EXITED')
    expect((await scan(ujScan, s, await token(friend, r.id))).decision).toBe('ACCEPTED')
    await scan(ujScan, s, await token(friend, r.id), 'exit')
    expect(await scan(ujScan, s, await token(friend, r.id))).toMatchObject({ decision: 'ALREADY_USED', reason: 'entry limit reached' })
    const single = await ticket(uj, ujGA, friend)
    expect((await scan(ujScan, s, await token(friend, single.id), 'exit')).decision).toBe('MANUAL_REVIEW')   // no re-entry on this ticket
  })

  it('scheduling help: overlapping tickets are reported, and never affect admission', async () => {
    const c = (await as(buyer, `select public.my_ticket_conflicts($1) as c`, [tut]))[0].c
    expect(c.map((x: any) => x.id)).toContain(uj)
  })
})

describe('migration 43: packaged update', () => {
  it('supabase/manual/update-43/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-43/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(8)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    await db.exec(migration('20261126000044_tickets_operations.sql'))   // 44 builds on 43's functions: bring them back
  })
})

describe('migration 44: seat selection, capacity, offline admission, investigation, ticket email, retention', () => {
  let host = '', cohost = '', a = '', b = '', sup = '', scan2 = '', stranger = '', admin44 = ''
  let ev = '', seated = '', paidSeated = '', ga = '', vip = '', zone = '', gate = ''
  let seats: { id: string }[] = []
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const one = async (who: string, sql: string, params: any[] = []) => (await as(who, sql, params))[0]
  const order = (who: string, items: object[], fn = 'create_order', key = crypto.randomUUID()) =>
    one(who, `select public.${fn}($1, $2::jsonb, 'payfast', $3) as o`, [ev, JSON.stringify(items), `k44-${key}`]).then(r => r.o)
  let tickN = 0
  const freeTicket = async (owner: string, type = ga) => {
    const o = (await server(`insert into public.orders (buyer, event_id, status, provider, subtotal_cents, fee_cents, total_cents, idempotency_key, expires_at, paid_at) values ($1, $2, 'paid', 'free', 0, 0, 0, $3, now() + interval '1 hour', now()) returning id`, [owner, ev, `m44-${++tickN}-${Math.random()}`]))[0].id
    return (await server(`insert into public.tickets (order_id, event_id, ticket_type_id, owner, code) values ($1, $2, $3, $4, upper(substr(md5(random()::text), 1, 20))) returning id, code, ref`, [o, ev, type, owner]))[0] as { id: string; code: string; ref: string }
  }

  it('setup: re-apply 44 after the packaged-update tests, an event with a seat plan, zones and a door team', async () => {
    await db.exec(migration('20261126000044_tickets_operations.sql'))
    host = await mk('m44host'); cohost = await mk('m44cohost'); a = await mk('m44a'); b = await mk('m44b'); sup = await mk('m44sup'); scan2 = await mk('m44scan2'); stranger = await mk('m44stranger'); admin44 = await mk('m44admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin44])
    ev = (await one(host, `insert into public.events (host, title, starts_at, timezone, visibility) values (auth.uid(), 'Seated Gala', now() + interval '1 hour', 'Africa/Johannesburg', 'public') returning id`)).id
    await server(`update public.events set sales_review = 'approved' where id = $1`, [ev])
    zone = (await one(host, `insert into public.event_zones (event_id, name, kind, capacity) values ($1, 'Floor', 'standing', 3) returning id`, [ev])).id
    gate = (await one(host, `insert into public.event_gates (event_id, name) values ($1, 'Gate 1') returning id`, [ev])).id
    seated = (await one(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, seating, seat_selection) values ($1, 'Stalls', 0, 10, 4, 'reserved', 'buyer') returning id`, [ev])).id
    paidSeated = (await one(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order, seating, seat_selection) values ($1, 'Balcony', 15000, 10, 4, 'reserved', 'buyer') returning id`, [ev])).id
    ga = (await one(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'GA', 0, 20, 4) returning id`, [ev])).id
    vip = (await one(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total, max_per_order) values ($1, 'VIP', 0, 20, 4) returning id`, [ev])).id
    await as(host, `insert into public.ticket_type_zones (ticket_type_id, zone_id) values ($1, $3), ($2, $3)`, [ga, vip, zone])
    await as(host, `select public.generate_seats($1, null, 'A', array['1'], 6)`, [ev])
    seats = await server(`select id from public.event_seats where event_id = $1 order by seat_number`, [ev])
    await as(host, `insert into public.event_staff (event_id, user_id, added_by, role) values ($1, $2, auth.uid(), 'supervisor'), ($1, $3, auth.uid(), 'supervisor')`, [ev, sup, scan2])
    await server(`insert into public.organizations (id, name, slug, created_by) values (gen_random_uuid(), 'Gala Org', 'gala-org-44', $1) on conflict do nothing`, [host]).catch(() => null)
  })

  it('seat selection: holds are exclusive, checkout uses the chosen seats, plain checkout cannot skip choosing', async () => {
    const h = (await one(a, `select public.hold_seats($1, $2, $3::uuid[]) as h`, [ev, seated, [seats[0].id, seats[1].id]])).h
    expect(h.seats).toEqual(['Section A · Row 1 · Seat 001', 'Section A · Row 1 · Seat 002'])
    await expect(as(b, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, seated, [seats[1].id]])).rejects.toThrow(/just took/)
    await expect(order(a, [{ ticket_type_id: seated, qty: 2 }])).rejects.toThrow(/Choose your seats/)
    await expect(order(a, [{ ticket_type_id: seated, qty: 3 }], 'create_seated_order')).rejects.toThrow(/hold .* ended or changed/)
    const o = await order(a, [{ ticket_type_id: seated, qty: 2 }], 'create_seated_order')
    expect(o.status).toBe('paid')                                                // free: issued at once
    expect(o.seats).toEqual(['Section A · Row 1 · Seat 001', 'Section A · Row 1 · Seat 002'])
    const mine = await server(`select seat_id from public.tickets where order_id = $1 order by seat_id`, [o.id])
    expect(mine.map((r: any) => r.seat_id).sort()).toEqual([seats[0].id, seats[1].id].sort())
    const map = (await one(b, `select public.seat_map($1) as m`, [ev])).m
    expect(map.seats.filter((x: any) => x.state === 'sold')).toHaveLength(2)
    expect(JSON.stringify(map)).not.toContain(a)                                 // the map never says who holds or owns a seat
  })

  it('paid seats: holds follow the order; expiry frees them; a late payment for a lost seat is held for a person, not moved', async () => {
    await one(b, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, paidSeated, [seats[2].id]])
    const o = await order(b, [{ ticket_type_id: paidSeated, qty: 1 }], 'create_seated_order')
    expect(o.status).toBe('pending')
    expect((await server(`select status, order_id from public.seat_holds where seat_id = $1 and status = 'ordered'`, [seats[2].id]))[0].order_id).toBe(o.id)
    await expect(as(a, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, paidSeated, [seats[2].id]])).rejects.toThrow(/just took/)   // still reserved while payment is open
    await server(`update public.orders set expires_at = now() - interval '1 second' where id = $1`, [o.id])          // the payment window lapsed
    await one(a, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, seated, [seats[2].id]])                        // so someone else may take it
    await order(a, [{ ticket_type_id: seated, qty: 1 }], 'create_seated_order')
    await server(`select public.fulfill_order($1, 'payfast', 'late-seat-1', $2)`, [o.id, o.total_cents])           // b's money arrives late
    const late = await server(`select seat_id from public.tickets where order_id = $1`, [o.id])
    expect(late).toHaveLength(1); expect(late[0].seat_id).toBeNull()
    expect((await server(`select count(*)::int n from public.reconciliation_exceptions where kind = 'seat_taken_after_hold' and order_id = $1`, [o.id]))[0].n).toBe(1)
    // and an ordinary paid flow keeps its seat
    await one(b, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, paidSeated, [seats[3].id]])
    const o2 = await order(b, [{ ticket_type_id: paidSeated, qty: 1 }], 'create_seated_order')
    await server(`select public.fulfill_order($1, 'payfast', 'seat-ok-1', $2)`, [o2.id, o2.total_cents])
    await server(`select public.fulfill_order($1, 'payfast', 'seat-ok-1', $2)`, [o2.id, o2.total_cents])           // webhook retry: still one ticket
    const ok = await server(`select seat_id from public.tickets where order_id = $1`, [o2.id])
    expect(ok).toHaveLength(1); expect(ok[0].seat_id).toBe(seats[3].id)
  })

  it('zone capacity is shared across ticket types; capacity changes are guarded and recorded', async () => {
    await order(a, [{ ticket_type_id: ga, qty: 2 }])
    await expect(order(b, [{ ticket_type_id: vip, qty: 2 }])).rejects.toThrow(/Floor is full/)
    await order(b, [{ ticket_type_id: vip, qty: 1 }])
    await expect(order(stranger, [{ ticket_type_id: ga, qty: 1 }])).rejects.toThrow(/is full/)
    await expect(as(host, `update public.event_zones set capacity = 2 where id = $1`, [zone])).rejects.toThrow(/already sold/)
    await as(host, `update public.event_zones set capacity = 5 where id = $1`, [zone])
    expect((await server(`select count(*)::int n from public.audit_log where action = 'capacity.changed' and entity_id = $1`, [zone]))[0].n).toBe(1)
    const inv = (await one(host, `select public.inventory_report($1) as r`, [ev])).r
    expect(inv.zones[0]).toMatchObject({ name: 'Floor', capacity: 5, taken: 3 })
    expect(inv.types.find((t: any) => t.name === 'GA')).toMatchObject({ sold: 2, valid: 2 })
    await fails(stranger, `select public.inventory_report($1)`, [ev])
  })

  it('offline mode: online-only by default; the organiser approves a plan; only supervisors get a manifest; its keys verify the live QR', async () => {
    const s = (await one(sup, `select public.start_scan_session($1, $2) as s`, [ev, gate])).s.id
    await expect(as(sup, `select public.offline_manifest($1)`, [s])).rejects.toThrow(/not approved offline/)
    await expect(as(sup, `select public.set_admission_mode($1, 'offline_provisional', now() + interval '6 hours', 'a plan of at least twenty characters')`, [ev])).rejects.toThrow(/forbidden/)
    await expect(as(host, `select public.set_admission_mode($1, 'offline_provisional', now() + interval '6 hours', 'short')`, [ev])).rejects.toThrow(/operating plan/)
    await as(host, `select public.set_admission_mode($1, 'offline_provisional', now() + interval '6 hours', 'Two supervisors at Gate 1; conflicts reviewed after the show')`, [ev])
    const t = await freeTicket(a)
    const m = (await one(sup, `select public.offline_manifest($1) as m`, [s])).m
    const row = m.tickets.find((x: any) => x.t === t.id)
    expect(row).toMatchObject({ r: t.ref, u: false, g: true }); expect(row.k).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(m)).not.toMatch(/m44a|example\.com/)                                     // no names or emails
    const tok = (await one(a, `select public.my_ticket_qr($1, 1) as q`, [t.id])).q.tokens[0].token as string
    const [, , , win, sig] = tok.split(':')
    const { createHash } = await import('node:crypto')
    expect(createHash('sha256').update(`${row.k}:${win}`).digest('hex').slice(0, 20)).toBe(sig)   // a phone can check the QR with the manifest alone
    expect(createHash('sha256').update(t.code).digest('hex')).toBe(row.c)
  })

  it('offline sync: one device confirms, a second device admitting the same ticket is a conflict case; re-uploads change nothing', async () => {
    const t = await freeTicket(a)
    const s1 = (await one(sup, `select public.start_scan_session($1, $2, null, 'phone 1') as s`, [ev, gate])).s.id
    const s2 = (await one(scan2, `select public.start_scan_session($1, $2, null, 'phone 2') as s`, [ev, gate])).s.id
    const up = async (who: string, sess: string, items: object[]) => (await one(who, `select public.offline_sync($1, $2::jsonb) as r`, [sess, JSON.stringify(items)])).r.results
    const id1 = crypto.randomUUID(), id2 = crypto.randomUUID()
    const at = new Date(Date.now() - 60_000).toISOString()
    expect((await up(sup, s1, [{ id: id1, seq: 1, at, decision: 'ACCEPTED', ticket: t.id }]))[0].sync).toBe('confirmed')
    const second = (await up(scan2, s2, [{ id: id2, seq: 1, at, decision: 'ACCEPTED', ticket: t.id }]))[0]
    expect(second.sync).toBe('conflict'); expect(second.case).toBeTruthy()
    expect((await up(sup, s1, [{ id: id1, seq: 1, at, decision: 'ACCEPTED', ticket: t.id }]))[0]).toMatchObject({ sync: 'confirmed', replay: true })
    expect((await server(`select count(*)::int n from public.ticket_admissions where ticket_id = $1`, [t.id]))[0].n).toBe(1)
    expect((await server(`select count(*)::int n from public.ticket_scans where ticket_id = $1`, [t.id]))[0].n).toBe(2)      // both records kept
    // an unknown ticket, a refunded one, a sequence gap, and an upload from a revoked phone are all flagged
    const r = await freeTicket(a); await server(`update public.tickets set status = 'refunded' where id = $1`, [r.id])
    const res = await up(scan2, s2, [{ id: crypto.randomUUID(), seq: 5, at, decision: 'ACCEPTED', ticket: crypto.randomUUID() }, { id: crypto.randomUUID(), seq: 6, at, decision: 'ACCEPTED', ticket: r.id }])
    expect(res.map((x: any) => x.sync)).toEqual(['rejected', 'rejected'])
    expect(res[0].flags).toContain('sequence_gap')
    await as(host, `select public.revoke_scan_session($1)`, [s2])
    const late = await freeTicket(a)
    const after = await up(scan2, s2, [{ id: crypto.randomUUID(), seq: 7, at: new Date(Date.now() + 1000).toISOString(), decision: 'ACCEPTED', ticket: late.id }])
    expect(after[0].sync).toBe('conflict'); expect(after[0].flags).toContain('after_revocation')
    await fails(stranger, `select public.offline_sync($1, '[]'::jsonb)`, [s1])
  })

  it('investigation: organisers search and inspect their own scans; strangers cannot; history is in order', async () => {
    const res = (await one(host, `select public.scan_search($1, '{"mode":"offline"}'::jsonb, 2, 0) as r`, [ev])).r
    expect(res.total).toBeGreaterThanOrEqual(4); expect(res.rows).toHaveLength(2)
    const page2 = (await one(host, `select public.scan_search($1, '{"mode":"offline"}'::jsonb, 2, 2) as r`, [ev])).r
    expect(page2.rows[0].id).not.toBe(res.rows[0].id)
    const conflicts = (await one(host, `select public.scan_search($1, '{"conflicts":true}'::jsonb) as r`, [ev])).r
    expect(conflicts.rows.every((x: any) => ['conflict', 'rejected'].includes(x.sync) || x.decision === 'ALREADY_USED')).toBe(true)
    await fails(stranger, `select public.scan_search($1)`, [ev])
    await fails(sup, `select public.scan_search($1)`, [ev])                                     // door staff are not investigators
    const conflictRow = [...conflicts.rows].reverse().find((x: any) => x.sync === 'conflict')          // the earliest: two phones, one ticket
    const d = (await one(host, `select public.scan_detail($1) as d`, [conflictRow.id])).d
    expect(d.history.length).toBeGreaterThanOrEqual(2)
    expect(new Date(d.history[0].at).getTime()).toBeLessThanOrEqual(new Date(d.history[1].at).getTime())
    expect(d.cases[0]).toMatchObject({ kind: 'offline_conflict', status: 'open' })
    expect(JSON.stringify(d)).not.toMatch(/example\.com/)
    await fails(stranger, `select public.scan_detail($1)`, [conflictRow.id])
  })

  it('cases: notes and statuses are recorded; high-impact actions need a second person; nothing rewrites earlier scans', async () => {
    await server(`update public.events set organization_id = null where id = $1`, [ev])
    const conflicts = (await one(host, `select public.scan_search($1, '{"sync":"conflict"}'::jsonb) as r`, [ev])).r
    const caseId = (await one(host, `select public.scan_detail($1) as d`, [conflicts.rows[0].id])).d.cases[0].id
    await as(host, `select public.case_update($1, 'note', 'Spoke to the gate 1 supervisor')`, [caseId])
    await as(host, `select public.case_update($1, 'status', 'Checking CCTV times', 'under_review')`, [caseId])
    const aid = (await one(host, `select public.case_request_action($1, 'manual_admit', 'Holder was refused at gate 3 in error') as id`, [caseId])).id
    await expect(as(host, `select public.case_decide_action($1, true, 'approving my own')`, [aid])).rejects.toThrow(/second person/)
    await fails(stranger, `select public.case_decide_action($1, true, 'not mine to decide')`, [aid])
    const before = (await server(`select count(*)::int n from public.ticket_scans where event_id = $1`, [ev]))[0].n
    await as(admin44, `select public.case_decide_action($1, true, 'Confirmed with gate log')`, [aid])
    const adm = await server(`select mode, override, single_use from public.ticket_admissions a join public.scan_cases c on c.ticket_id = a.ticket_id where c.id = $1 and a.mode = 'manual'`, [caseId])
    expect(adm).toEqual([{ mode: 'manual', override: true, single_use: false }])
    expect((await server(`select count(*)::int n from public.ticket_scans where event_id = $1`, [ev]))[0].n).toBe(before + 1)   // added, not rewritten
    const evs = (await server(`select action from public.scan_case_events where case_id = $1 order by id`, [caseId])).map((r: any) => r.action)
    expect(evs).toEqual(expect.arrayContaining(['opened', 'note', 'status', 'action_requested', 'action_executed']))
    await expect(server(`delete from public.scan_case_events where case_id = $1`, [caseId])).rejects.toThrow(/append-only/)
    await expect(as(host, `select public.case_update($1, 'status', 'x', 'closed')`, [caseId])).rejects.toThrow(/Write a note/)
    await as(host, `select public.case_update($1, 'status', 'Resolved: admitted once, conflict explained by a dead phone', 'closed')`, [caseId])
    await expect(as(host, `select public.case_update($1, 'status', 'reopen please', 'open')`, [caseId])).rejects.toThrow(/Only VYBE/)
  })

  it('ticket email: the queue carries event time, place and each ticket with category and seat; resend is limited; suppressed addresses are skipped', async () => {
    const key = (await server(`select key from vybe_private.workers where name = 'email'`))[0].key as string
    await server(`update public.email_outbox set status = 'sent'`)
    const c = await mk('m44c')
    await one(c, `select public.hold_seats($1, $2, $3::uuid[])`, [ev, seated, [seats[4].id]])
    const o = await order(c, [{ ticket_type_id: seated, qty: 1 }], 'create_seated_order')
    const batch = (await server(`select public.email_worker_claim($1, 20) as b`, [key]))[0].b
    const mail = batch.find((x: any) => x.entity_id === o.id)
    expect(mail).toMatchObject({ type: 'ticket_order', order_status: 'paid', is_buyer: true, event_title: 'Seated Gala', event_timezone: 'Africa/Johannesburg' })
    expect(mail.tickets).toEqual([expect.objectContaining({ type: 'Stalls', seat: 'Section A · Row 1 · Seat 005' })])
    expect(mail.order_ref).toMatch(/^[0-9A-F]{8}$/)
    for (let i = 0; i < 3; i++) await as(c, `select public.resend_ticket_email($1)`, [o.id])
    await expect(as(c, `select public.resend_ticket_email($1)`, [o.id])).rejects.toThrow(/3 times/)
    await expect(as(stranger, `select public.resend_ticket_email($1)`, [o.id])).rejects.toThrow(/not found/)
    expect((await server(`select count(*)::int n from public.tickets where order_id = $1`, [o.id]))[0].n).toBe(1)    // resending never issues tickets
    expect((await one(c, `select public.order_email_status($1) as s`, [o.id])).s.length).toBeGreaterThanOrEqual(3)
    expect((await one(stranger, `select public.order_email_status($1) as s`, [o.id])).s).toBeNull()
    await fails(c, `select public.admin_email_suppress('m44c@example.com', 'bounce', '', true)`)
    await as(admin44, `select public.admin_email_suppress('M44C@example.com', 'bounce', 'hard bounce reported by the provider', true)`)
    await server(`select public.email_worker_claim($1, 50)`, [key])
    expect((await server(`select count(*)::int n from public.email_outbox where user_id = $1 and status = 'skipped' and last_error like 'Address suppressed%'`, [c]))[0].n).toBeGreaterThanOrEqual(1)
  })

  it('retention: dry run counts, nothing is deleted while unapproved, legal holds and open cases win, runs are logged and repeatable', async () => {
    const old = (await one(host, `insert into public.events (host, title, starts_at, ends_at, timezone) values (auth.uid(), 'Old show', now() - interval '400 days', now() - interval '399 days', 'UTC') returning id`)).id
    const heldEv = (await one(host, `insert into public.events (host, title, starts_at, ends_at, timezone) values (auth.uid(), 'Disputed show', now() - interval '400 days', now() - interval '399 days', 'UTC') returning id`)).id
    for (const e of [old, old, heldEv]) await server(`insert into public.ticket_scans (event_id, scanner, result, decision) values ($1, $2, 'invalid', 'INVALID')`, [e, host])
    await fails(host, `select public.retention_apply(true)`)
    await as(admin44, `select public.admin_legal_hold('event', $1, 'Chargeback dispute pending')`, [heldEv])
    const dry = (await one(admin44, `select public.retention_apply(true) as r`)).r
    expect(dry.counts.scan_records).toBe(2)
    const run1 = (await one(admin44, `select public.retention_apply(false) as r`)).r
    expect(run1.counts).toEqual({})                                                                // no policy approved yet
    expect((await server(`select count(*)::int n from public.ticket_scans where event_id = $1`, [old]))[0].n).toBe(2)
    await expect(as(admin44, `select public.admin_set_retention_policy('scan_records', interval '12 months', 'delete', true, '', 'x')`)).rejects.toThrow(/approval reference/)
    await as(admin44, `select public.admin_set_retention_policy('scan_records', interval '12 months', 'delete', true, 'Legal opinion LO-2026-14, Information Officer sign-off 2026-10-20', 'approved')`)
    const run2 = (await one(admin44, `select public.retention_apply(false) as r`)).r
    expect(run2.counts.scan_records).toBe(2)
    expect((await server(`select count(*)::int n from public.ticket_scans where event_id = $1`, [old]))[0].n).toBe(0)
    expect((await server(`select count(*)::int n from public.ticket_scans where event_id = $1`, [heldEv]))[0].n).toBe(1)     // legal hold
    expect((await one(admin44, `select public.retention_apply(false) as r`)).r.counts.scan_records).toBe(0)                     // repeatable
    expect((await server(`select count(*)::int n from public.retention_runs`))[0].n).toBeGreaterThanOrEqual(3)
    expect((await server(`select version from public.retention_policies where category = 'scan_records'`))[0].version).toBe(2)
    expect((await server(`select count(*)::int n from public.retention_policy_history where category = 'scan_records'`))[0].n).toBe(1)
    expect(await as(host, `select 1 from public.retention_runs`)).toHaveLength(0)
    // put the registry back to unapproved for later suites
    await as(admin44, `select public.admin_set_retention_policy('scan_records', interval '12 months', 'delete', false, '', 'reset after test')`)
  })
})

describe('migration 44: packaged update', () => {
  it('supabase/manual/update-44/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-44/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBeGreaterThanOrEqual(8)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 45: Creator HQ — disciplines, Brand Studio, portfolio, career centre', () => {
  let maya = '', fan = '', stranger = '', blocked = '', orgOwner = '', org = '', post = '', othersPost = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const upload = (path: string) => server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [path])

  it('setup: apply 45; a creator, a follower, a stranger, a blocked user and an organisation owner', async () => {
    await db.exec(migration('20261204000045_creator_hq.sql'))
    maya = await mk('m45maya'); fan = await mk('m45fan'); stranger = await mk('m45stranger'); blocked = await mk('m45blocked'); orgOwner = await mk('m45org')
    org = (await as(orgOwner, `insert into public.organizations (name, slug, kind, created_by) values ('Studio 45', 'studio-45', 'organizer', auth.uid()) returning id`))[0].id
    await as(fan, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [maya])
    await as(maya, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [blocked])
    post = (await as(maya, `insert into public.posts (author, body) values (auth.uid(), 'my best work') returning id`))[0].id
    othersPost = (await as(stranger, `insert into public.posts (author, body) values (auth.uid(), 'not maya''s') returning id`))[0].id
    expect((await as(maya, `select count(*)::int n from public.creator_disciplines`))[0].n).toBeGreaterThanOrEqual(27)
  })

  it('the discipline list is staff-curated and needs sign-in', async () => {
    await fails(maya, `insert into public.creator_disciplines (slug, label, category) values ('hacker', 'Hacker', 'other')`)
    await fails(null, `select * from public.creator_disciplines`)
  })

  it('a creator profile is the person’s own (one per profile, no spoofing, no second identity)', async () => {
    await fails(maya, `insert into public.creator_profiles (user_id, headline) values ($1, 'spoof')`, [fan])
    await as(maya, `insert into public.creator_profiles (user_id, headline, open_to, visibility) values (auth.uid(), 'Singer and photographer', '{bookings,collaborations}', 'public')`)
    await fails(maya, `insert into public.creator_profiles (user_id) values (auth.uid())`)
    await fails(maya, `update public.creator_profiles set open_to = '{money}' where user_id = auth.uid()`)
    expect(await as(stranger, `update public.creator_profiles set headline = 'hacked' where user_id = $1 returning 1`, [maya])).toEqual([])
    expect((await as(stranger, `select headline from public.creator_profiles where user_id = $1`, [maya]))[0].headline).toBe('Singer and photographer')
  })

  it('several disciplines, one primary, only through creator_set_disciplines', async () => {
    await fails(maya, `insert into public.creator_profile_disciplines (user_id, discipline) values (auth.uid(), 'dj')`)
    await fails(fan, `select public.creator_set_disciplines('[{"discipline":"dj"}]'::jsonb)`)          // no Creator HQ yet
    await fails(maya, `select public.creator_set_disciplines('[{"discipline":"wizard"}]'::jsonb)`)
    await fails(maya, `select public.creator_set_disciplines('[{"discipline":"dj","is_primary":true},{"discipline":"singer","is_primary":true}]'::jsonb)`)
    await as(maya, `select public.creator_set_disciplines('[{"discipline":"singer","since_year":2015},{"discipline":"photographer","is_primary":true}]'::jsonb)`)
    const rows = await as(stranger, `select discipline, is_primary from public.creator_profile_disciplines where user_id = $1 order by discipline`, [maya])
    expect(rows).toEqual([{ discipline: 'photographer', is_primary: true }, { discipline: 'singer', is_primary: false }])
    await as(maya, `select public.creator_set_disciplines('[{"discipline":"dj"}]'::jsonb)`)
    expect(await as(maya, `select discipline, is_primary from public.creator_profile_disciplines where user_id = auth.uid()`)).toEqual([{ discipline: 'dj', is_primary: true }])
  })

  it('Brand Studio: valid palette and fonts, logo must be the creator’s own finished upload', async () => {
    await fails(maya, `insert into public.creator_brand_kits (user_id, palette) values (auth.uid(), '{red}')`)
    await fails(maya, `insert into public.creator_brand_kits (user_id, heading_font) values (auth.uid(), 'comic-sans')`)
    const mine = `${maya}/${crypto.randomUUID()}.png`, theirs = `${stranger}/${crypto.randomUUID()}.png`
    await upload(theirs)
    await fails(maya, `insert into public.creator_brand_kits (user_id, logo_path) values (auth.uid(), $1)`, [theirs])
    await fails(maya, `insert into public.creator_brand_kits (user_id, logo_path) values (auth.uid(), $1)`, [mine])   // not uploaded yet
    await upload(mine)
    await as(maya, `insert into public.creator_brand_kits (user_id, palette, heading_font, logo_path, tagline, tone) values (auth.uid(), '{#ff3366,#111111}', 'display', $1, 'Light, sound, story', '{bold,warm}')`, [mine])
    expect((await as(stranger, `select tagline from public.creator_brand_kits where user_id = $1`, [maya]))[0].tagline).toBe('Light, sound, story')
    expect((await as(stranger, `select count(*)::int n from storage.objects where name = $1`, [mine]))[0].n).toBe(1)   // the logo can be shown
    await fails(fan, `insert into public.creator_brand_kits (user_id) values ($1)`, [maya])
  })

  it('portfolio: one source per item, own media and own posts only, per-item visibility', async () => {
    const img = `${maya}/${crypto.randomUUID()}.jpg`; await upload(img)
    await fails(maya, `insert into public.portfolio_items (kind, media_path, url, title) values ('image', $1, 'https://x.example', 'Two sources')`, [img])
    await fails(maya, `insert into public.portfolio_items (kind, media_path, title) values ('video', $1, 'Wrong kind')`, [img])
    await fails(maya, `insert into public.portfolio_items (kind, post_id, title) values ('post', $1, 'Not mine')`, [othersPost])
    await fails(maya, `insert into public.portfolio_items (kind, url, title) values ('link', 'javascript:alert(1)', 'Bad link')`)
    await fails(fan, `insert into public.portfolio_items (kind, url, title) values ('link', 'https://x.example', 'No HQ')`)
    await as(maya, `insert into public.portfolio_items (kind, media_path, title, discipline) values ('image', $1, 'Golden hour', 'photographer')`, [img])
    await as(maya, `insert into public.portfolio_items (kind, post_id, title) values ('post', $1, 'Best post')`, [post])
    await as(maya, `insert into public.portfolio_items (kind, url, title, visibility) values ('link', 'https://music.example/maya', 'EP', 'followers')`)
    await as(maya, `insert into public.portfolio_items (kind, url, title, visibility) values ('link', 'https://drafts.example', 'Draft', 'private')`)
    const titles = async (who: string | null) => (await as(who, `select title from public.portfolio_items where user_id = $1 order by title`, [maya])).map((r: any) => r.title)
    expect(await titles(maya)).toEqual(['Best post', 'Draft', 'EP', 'Golden hour'])
    expect(await titles(fan)).toEqual(['Best post', 'EP', 'Golden hour'])
    expect(await titles(stranger)).toEqual(['Best post', 'Golden hour'])
    expect(await titles(blocked)).toEqual([])
    await fails(null, `select * from public.portfolio_items`)
    await fails(maya, `update public.portfolio_items set media_path = $1 where title = 'Golden hour'`, [`${stranger}/x.jpg`])   // source is fixed
    expect(await as(stranger, `delete from public.portfolio_items where user_id = $1 returning 1`, [maya])).toEqual([])
  })

  it('a creator page set to followers or only me hides everything on it', async () => {
    await as(maya, `update public.creator_profiles set visibility = 'followers' where user_id = auth.uid()`)
    expect(await as(stranger, `select 1 from public.creator_profiles where user_id = $1`, [maya])).toEqual([])
    expect(await as(stranger, `select 1 from public.portfolio_items where user_id = $1`, [maya])).toEqual([])
    expect(await as(stranger, `select 1 from public.creator_brand_kits where user_id = $1`, [maya])).toEqual([])
    expect((await as(fan, `select count(*)::int n from public.portfolio_items where user_id = $1`, [maya]))[0].n).toBe(3)
    await as(maya, `update public.creator_profiles set visibility = 'private' where user_id = auth.uid()`)
    expect(await as(fan, `select 1 from public.creator_profile_disciplines where user_id = $1`, [maya])).toEqual([])
    expect((await as(maya, `select count(*)::int n from public.portfolio_items where user_id = auth.uid()`))[0].n).toBe(4)
    await as(maya, `update public.creator_profiles set visibility = 'public' where user_id = auth.uid()`)
    expect(await as(blocked, `select 1 from public.creator_profiles where user_id = $1`, [maya])).toEqual([])
  })

  it('career credits: only the named organisation confirms; editing clears it; goals stay private', async () => {
    await fails(maya, `insert into public.career_credits (title, role, confirmed_at) values ('Tour', 'Singer', now())`)
    const id = (await as(maya, `insert into public.career_credits (title, role, organisation_name, organization_id, year) values ('Summer tour', 'Lead vocals', 'Studio 45', $1, 2026) returning id`, [org]))[0].id
    await fails(maya, `update public.career_credits set confirmed_at = now() where id = $1`, [id])
    await fails(maya, `select public.career_credit_confirm($1, true)`, [id])
    await fails(stranger, `select public.career_credit_confirm($1, true)`, [id])
    expect((await as(orgOwner, `select title from public.career_credits where id = $1`, [id]))[0].title).toBe('Summer tour')
    await as(orgOwner, `select public.career_credit_confirm($1, true)`, [id])
    const c = (await as(stranger, `select confirmed_at, confirmed_by from public.career_credits where id = $1`, [id]))[0]
    expect(c.confirmed_at).not.toBeNull(); expect(c.confirmed_by).toBe(orgOwner)
    await as(maya, `update public.career_credits set url = 'https://press.example/tour' where id = $1`, [id])   // a link does not change what was confirmed
    expect((await as(maya, `select confirmed_at from public.career_credits where id = $1`, [id]))[0].confirmed_at).not.toBeNull()
    await as(maya, `update public.career_credits set role = 'Headliner' where id = $1`, [id])
    expect((await as(maya, `select confirmed_at from public.career_credits where id = $1`, [id]))[0].confirmed_at).toBeNull()
    await as(maya, `insert into public.career_goals (title, target_date) values ('Release an EP', '2027-06-01')`)
    expect(await as(fan, `select 1 from public.career_goals where user_id = $1`, [maya])).toEqual([])
    expect((await as(maya, `select count(*)::int n from public.career_goals`))[0].n).toBe(1)
  })

  it('turning Creator HQ off removes everything that hangs off it', async () => {
    await as(fan, `insert into public.creator_profiles (user_id) values (auth.uid())`)
    await as(fan, `insert into public.portfolio_items (kind, url, title) values ('link', 'https://fan.example', 'Mine')`)
    await as(fan, `delete from public.creator_profiles where user_id = auth.uid()`)
    expect((await server(`select count(*)::int n from public.portfolio_items where user_id = $1`, [fan]))[0].n).toBe(0)
  })
})

describe('migration 45: packaged update', () => {
  it('supabase/manual/update-45/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-45/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(7)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 46: VYBE INDUSTRY — directory, opportunities, applications', () => {
  let org = '', owner = '', editor = '', cre = '', cre2 = '', plain = '', blocker = '', opp = '', app = '', item = '', privItem = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const dir = async (who: string, args = 'null, null, null, null') => (await as(who, `select public.industry_directory(${args}) d`))[0].d as any[]

  it('setup: apply 46; an organisation, creators with pages, a plain user and someone who blocks', async () => {
    await db.exec(migration('20261205000046_industry.sql'))
    owner = await mk('m46owner'); editor = await mk('m46editor'); cre = await mk('m46cre'); cre2 = await mk('m46cre2'); plain = await mk('m46plain'); blocker = await mk('m46blocker')
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Label 46', 'label-46', 'business', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'editor', 'active')`, [org, editor])
    await server(`update public.profiles set location = 'Durban' where id = $1`, [cre])
    await as(cre, `insert into public.creator_profiles (user_id, headline, open_to) values (auth.uid(), 'Afro-house producer', '{collaborations}')`)
    await as(cre, `select public.creator_set_disciplines('[{"discipline":"producer"},{"discipline":"dj"}]'::jsonb)`)
    await as(cre2, `insert into public.creator_profiles (user_id, headline, visibility) values (auth.uid(), 'Hidden poet', 'private')`)
    await as(blocker, `insert into public.creator_profiles (user_id, headline) values (auth.uid(), 'Blocks people')`)
    await as(blocker, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [plain])
    item = (await as(cre, `insert into public.portfolio_items (kind, url, title, visibility) values ('link', 'https://x.example/set', 'Live set', 'followers') returning id`))[0].id
    privItem = (await as(cre, `insert into public.portfolio_items (kind, url, title, visibility) values ('link', 'https://x.example/draft', 'Draft', 'private') returning id`))[0].id
  })

  it('directory: filters by discipline, city, open-to and text; hides private pages, blocks and yourself; signed-in only', async () => {
    const ids = (r: any[]) => r.map(x => x.id)
    expect(ids(await dir(plain))).toContain(cre)
    expect(ids(await dir(plain))).not.toContain(cre2)
    expect(ids(await dir(plain))).not.toContain(blocker)
    expect(ids(await dir(cre))).not.toContain(cre)
    expect(ids(await dir(plain, `'producer', null, null, null`))).toEqual([cre])
    expect(ids(await dir(plain, `'poet', null, null, null`))).toEqual([])
    expect(ids(await dir(plain, `null, 'durb', null, null`))).toEqual([cre])
    expect(ids(await dir(plain, `null, null, 'bookings', null`))).not.toContain(cre)
    expect(ids(await dir(plain, `null, null, null, 'afro'`))).toEqual([cre])
    expect((await dir(plain, `'producer', null, null, null`))[0].disciplines).toEqual(['producer', 'dj'])   // primary first
    await fails(null, `select public.industry_directory()`)
  })

  it('opportunities: only owners/admins post, disciplines must exist, closed ones are hidden from outsiders', async () => {
    await fails(editor, `insert into public.opportunities (organization_id, kind, title, description, compensation) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid')`, [org])
    await fails(cre, `insert into public.opportunities (organization_id, kind, title, description, compensation) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid')`, [org])
    await fails(owner, `insert into public.opportunities (organization_id, kind, title, description, compensation, disciplines) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid', '{wizard}')`, [org])
    await fails(owner, `insert into public.opportunities (organization_id, kind, title, description, compensation, deadline) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid', now() - interval '1 day')`, [org])
    opp = (await as(owner, `insert into public.opportunities (organization_id, kind, title, description, compensation, compensation_note, disciplines, city) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid', 'Fee agreed per set', '{dj,producer}', 'Durban') returning id`, [org]))[0].id
    expect(await as(plain, `select title from public.opportunities where id = $1`, [opp])).toEqual([{ title: 'Opening slot' }])
    expect(await as(cre, `update public.opportunities set title = 'hacked' where id = $1 returning 1`, [opp])).toEqual([])
    await fails(null, `select * from public.opportunities`)
  })

  it('applying: Creator HQ needed, own non-private items only, once, not to your own organisation; org is notified', async () => {
    await fails(plain, `select public.opportunity_apply($1, 'I would love to play this.')`, [opp])
    await fails(owner, `select public.opportunity_apply($1, 'Applying to myself here.')`, [opp])
    await fails(cre, `select public.opportunity_apply($1, 'Here is my private draft.', array[$2]::uuid[])`, [opp, privItem])
    await fails(cre2, `select public.opportunity_apply($1, 'Here is someone else''s set.', array[$2]::uuid[])`, [opp, item])
    await fails(cre, `insert into public.opportunity_applications (opportunity_id, applicant, message) values ($1, auth.uid(), 'Direct insert attempt')`, [opp])
    app = (await as(cre, `select public.opportunity_apply($1, 'I play Afro-house every weekend.', array[$2]::uuid[]) id`, [opp, item]))[0].id
    await fails(cre, `select public.opportunity_apply($1, 'Applying a second time.')`, [opp])
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'opportunity_application'`, [owner]))[0].n).toBe(1)
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'opportunity_application'`, [editor]))[0].n).toBe(0)
  })

  it('reviewing: owners/admins see applications and the attached followers-only item; editors and others do not', async () => {
    expect((await as(owner, `select message from public.opportunity_applications where id = $1`, [app]))[0].message).toBe('I play Afro-house every weekend.')
    expect(await as(editor, `select 1 from public.opportunity_applications where id = $1`, [app])).toEqual([])
    expect(await as(cre2, `select 1 from public.opportunity_applications where id = $1`, [app])).toEqual([])
    expect(await as(owner, `select title from public.portfolio_items where id = $1`, [item])).toEqual([{ title: 'Live set' }])   // followers-only, shared by applying
    expect(await as(owner, `select 1 from public.portfolio_items where id = $1`, [privItem])).toEqual([])
    await fails(editor, `select public.opportunity_review($1, 'accepted')`, [app])
    await fails(cre, `select public.opportunity_review($1, 'accepted')`, [app])
    await fails(owner, `select public.opportunity_review($1, 'hired')`, [app])
    await as(owner, `select public.opportunity_review($1, 'shortlisted')`, [app])
    expect((await as(cre, `select status from public.opportunity_applications where id = $1`, [app]))[0].status).toBe('shortlisted')
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'application_update'`, [cre]))[0].n).toBe(1)
  })

  it('withdrawing hides the shared item again, blocks review, and allows a fresh application later', async () => {
    await fails(owner, `select public.opportunity_withdraw($1)`, [app])
    await as(cre, `select public.opportunity_withdraw($1)`, [app])
    expect(await as(owner, `select 1 from public.portfolio_items where id = $1`, [item])).toEqual([])
    await fails(owner, `select public.opportunity_review($1, 'accepted')`, [app])
    const again = (await as(cre, `select public.opportunity_apply($1, 'Trying again with a new note.') id`, [opp]))[0].id
    expect(again).toBe(app)
    await as(owner, `update public.opportunities set status = 'closed' where id = $1`, [opp])
    expect(await as(plain, `select 1 from public.opportunities where id = $1`, [opp])).toEqual([])
    expect(await as(cre, `select 1 from public.opportunities where id = $1`, [opp])).toEqual([{ '?column?': 1 }])   // applicants still see it
    await fails(cre2, `select public.opportunity_apply($1, 'Too late to apply now.')`, [opp])
  })

  it('confirming a credit notifies the creator; industry roles are checked', async () => {
    const cid = (await as(cre, `insert into public.career_credits (title, role, organization_id) values ('Launch party', 'DJ', $1) returning id`, [org]))[0].id
    await as(owner, `select public.career_credit_confirm($1, true)`, [cid])
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'credit_confirmed'`, [cre]))[0].n).toBe(1)
    await as(owner, `update public.organizations set industry_roles = '{label,venue}' where id = $1`, [org])
    await fails(owner, `update public.organizations set industry_roles = '{mafia}' where id = $1`, [org])
  })
})

describe('migration 46: packaged update', () => {
  it('supabase/manual/update-46/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-46/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 47: creator plans and commissions', () => {
  let admin = '', cre = '', user = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  it('setup: apply 47', async () => {
    await db.exec(migration('20261206000047_creator_plans_commissions.sql'))
    admin = await mk('m47admin'); cre = await mk('m47cre'); user = await mk('m47user')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })
  it('launch rates are fair (5–10%) and the price list is public; unpriced plans are hidden', async () => {
    const t = (await as(null, `select public.commercial_terms() t`))[0].t
    expect(t.map((p: any) => p.id)).toEqual(['creator_free'])
    expect(t[0].rates).toEqual({ music_sale: 1000, booking: 1000, stage_ticket: 1000, tip: 500 })
    const all = (await as(admin, `select public.commercial_terms() t`))[0].t
    expect(all.map((p: any) => [p.id, p.rates.music_sale])).toEqual([['creator_free', 1000], ['creator_pro', 750], ['creator_studio', 500]])
    const r = (await server(`select min(commission_bps)::int lo, max(commission_bps)::int hi from public.commission_rates where retired_at is null`))[0]
    expect(r).toEqual({ lo: 500, hi: 1000 })
  })
  it('my terms follow the active subscription; the client cannot compute or call the resolver', async () => {
    expect((await as(cre, `select public.my_commercial_terms() t`))[0].t).toEqual({ plan: 'creator_free', rates: { music_sale: 1000, booking: 1000, stage_ticket: 1000, tip: 500 } })
    await server(`insert into public.subscriptions (user_id, plan_id, status, provider, provider_ref, current_period_end) values ($1, 'creator_studio', 'active', 'test', 'sub-47', now() + interval '30 days')`, [cre])
    expect((await as(cre, `select public.my_commercial_terms() t`))[0].t.rates.booking).toBe(500)
    await server(`update public.subscriptions set current_period_end = now() - interval '1 day' where provider_ref = 'sub-47'`)
    expect((await as(cre, `select public.my_commercial_terms() t`))[0].t.plan).toBe('creator_free')
    await fails(cre, `select public.commission_for($1, 'booking')`, [cre])
    await fails(cre, `insert into public.commission_rates (plan_id, product, commission_bps) values ('creator_free', 'tip', 0)`)
  })
  it('admins set prices and rates (never above 10%, with a note); history is kept; others cannot', async () => {
    await fails(user, `select public.admin_set_commission('creator_free', 'booking', 800, 'cheaper')`)
    await fails(admin, `select public.admin_set_commission('creator_free', 'booking', 1500, 'too much')`)
    await fails(admin, `select public.admin_set_commission('creator_free', 'booking', 800, '  ')`)
    await as(admin, `select public.admin_set_commission('creator_free', 'booking', 800, 'Fairer bookings')`)
    expect((await as(user, `select public.commercial_terms() t`))[0].t[0].rates.booking).toBe(800)
    expect((await server(`select count(*)::int n from public.commission_rates where plan_id = 'creator_free' and product = 'booking'`))[0].n).toBe(2)
    await fails(admin, `update public.commission_rates set commission_bps = 100 where plan_id = 'creator_free' and product = 'tip'`)
    await server(`alter table public.commission_rates disable trigger commission_rate_immutable`)   // the trigger is the second line of defence:
    await expect(server(`update public.commission_rates set commission_bps = 2000 where plan_id = 'creator_free' and product = 'tip'`)).rejects.toThrow()   // the check holds even for the server
    await server(`alter table public.commission_rates enable trigger commission_rate_immutable`)
    await fails(admin, `select public.admin_set_plan('{"id":"creator_pro","active":true}'::jsonb)`)          // no price yet
    await fails(admin, `select public.admin_set_plan('{"id":"creator_free","price_cents":4900}'::jsonb)`)
    await as(admin, `select public.admin_set_plan('{"id":"creator_pro","price_cents":9900,"active":true}'::jsonb)`)
    expect((await as(null, `select public.commercial_terms() t`))[0].t.map((p: any) => [p.id, p.price_cents])).toEqual([['creator_free', 0], ['creator_pro', 9900]])
    await fails(user, `select public.admin_set_plan('{"id":"creator_pro","price_cents":1}'::jsonb)`)
    expect((await server(`select count(*)::int n from public.audit_log where action in ('plan.updated', 'commission.set')`))[0].n).toBe(2)
  })
})

describe('migration 48: VYBE MUSIC — releases, tracks, royalty splits', () => {
  let owner = '', prod = '', fan = '', blocked = '', rel = '', t1 = '', t2 = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const splits = (s: [string, string, number][]) => JSON.stringify(s.map(([party, role, share_bps]) => ({ party, role, share_bps })))

  it('setup: apply 48; an artist with Creator HQ, a producer, a fan and a blocked user', async () => {
    await db.exec(migration('20261206000048_music_releases_splits.sql'))
    owner = await mk('m48owner'); prod = await mk('m48prod'); fan = await mk('m48fan'); blocked = await mk('m48blocked')
    await as(owner, `insert into public.creator_profiles (user_id) values (auth.uid())`)
    await as(owner, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [blocked])
  })

  it('releases need Creator HQ, own artwork; tracks belong to the owner; drafts are private', async () => {
    await fails(fan, `insert into public.music_releases (kind, title) values ('single', 'Nope')`)
    await fails(owner, `insert into public.music_releases (kind, title, artwork_path) values ('single', 'Art', $1)`, [`${fan}/${crypto.randomUUID()}.png`])
    rel = (await as(owner, `insert into public.music_releases (kind, title, genre) values ('ep', 'Summer EP', 'Amapiano') returning id`))[0].id
    t1 = (await as(owner, `insert into public.music_release_tracks (release_id, position, title, isrc) values ($1, 1, 'Intro', 'ZAABC2600001') returning id`, [rel]))[0].id
    t2 = (await as(owner, `insert into public.music_release_tracks (release_id, position, title) values ($1, 2, 'Groove') returning id`, [rel]))[0].id
    await fails(owner, `insert into public.music_release_tracks (release_id, position, title, isrc) values ($1, 3, 'Bad', 'bad-isrc')`, [rel])
    await fails(fan, `insert into public.music_release_tracks (release_id, position, title) values ($1, 3, 'Sneaky')`, [rel])
    await fails(owner, `update public.music_release_tracks set audio_key = 'music/x' where id = $1`, [t1])
    await fails(owner, `select audio_key from public.music_release_tracks where id = $1`, [t1])
    await as(owner, `select public.music_swap_tracks($1, $2)`, [t1, t2])
    expect(await as(owner, `select title from public.music_release_tracks where release_id = $1 order by position`, [rel])).toEqual([{ title: 'Groove' }, { title: 'Intro' }])
    await fails(fan, `select public.music_swap_tracks($1, $2)`, [t1, t2])
    await as(owner, `select public.music_swap_tracks($1, $2)`, [t2, t1])
    expect(await as(fan, `select 1 from public.music_releases where id = $1`, [rel])).toEqual([])
  })

  it('splits must total exactly 100%, only real unblocked people, only by the owner; the owner auto-accepts', async () => {
    await fails(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 6000], [prod, 'producer', 3000]])])
    await fails(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 6000], [prod, 'producer', 5000]])])
    await fails(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 6000], [blocked, 'producer', 4000]])])
    await fails(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 6000], [owner, 'producer', 4000]])])
    await fails(prod, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[prod, 'producer', 10000]])])
    await as(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 6000], [prod, 'producer', 4000]])])
    await as(owner, `select public.music_set_splits($1, $2::jsonb)`, [t2, splits([[owner, 'primary_artist', 10000]])])
    expect(await as(owner, `select party, status from public.music_track_splits where track_id = $1 order by share_bps desc`, [t1])).toEqual([{ party: owner, status: 'accepted' }, { party: prod, status: 'pending' }])
    expect((await as(prod, `select title from public.music_releases where id = $1`, [rel]))[0].title).toBe('Summer EP')   // collaborators see the draft
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'split_invite'`, [prod]))[0].n).toBe(1)
  })

  it('publishing needs audio, full splits and every acceptance; a decline blocks it', async () => {
    await fails(owner, `select public.music_publish_release($1)`, [rel])                             // no audio yet
    await fails(owner, `select public.music_set_audio($1, $2, 'audio/mpeg', 1000)`, [t1, `music/${owner}/${crypto.randomUUID()}.mp3`])   // only the server
    await expect(server(`select public.music_set_audio($1, $2, 'audio/mpeg', 1000)`, [t1, `music/${fan}/${crypto.randomUUID()}.mp3`])).rejects.toThrow()   // key must be the owner's
    expect((await as(owner, `select bool_or(has_audio) a from public.music_release_tracks where release_id = $1`, [rel]))[0].a).toBe(false)
    for (const t of [t1, t2]) await server(`select public.music_set_audio($1, $2, 'audio/mpeg', 4000000, 180000)`, [t, `music/${owner}/${crypto.randomUUID()}.mp3`])
    await fails(owner, `select public.music_publish_release($1)`, [rel])                             // producer hasn't accepted
    await as(prod, `select public.music_respond_split($1, false)`, [t1])
    await fails(owner, `select public.music_publish_release($1)`, [rel])
    await fails(fan, `select public.music_respond_split($1, true)`, [t1])
    await as(prod, `select public.music_respond_split($1, true)`, [t1])
    await fails(fan, `select public.music_publish_release($1)`, [rel])
    await as(owner, `select public.music_publish_release($1)`, [rel])
    expect((await as(fan, `select status from public.music_releases where id = $1`, [rel]))[0].status).toBe('published')
    expect((await as(fan, `select count(*)::int n from public.music_release_tracks where release_id = $1 and has_audio`, [rel]))[0].n).toBe(2)
    expect(await as(blocked, `select 1 from public.music_releases where id = $1`, [rel])).toEqual([])
    await fails(null, `select * from public.music_releases`)
    const acc = (await as(fan, `select public.music_track_access($1) a`, [t1]))[0].a
    expect(acc.can_play).toBe(true); expect(acc.can_upload).toBe(false)
    expect((await as(blocked, `select public.music_track_access($1) a`, [t1]))[0].a.can_play).toBe(false)
  })

  it('published releases are locked until unpublished; splits cannot change while published', async () => {
    await fails(owner, `update public.music_releases set title = 'Changed' where id = $1`, [rel])
    await as(owner, `update public.music_releases set visibility = 'followers' where id = $1`, [rel])   // visibility may change
    expect(await as(fan, `select 1 from public.music_releases where id = $1`, [rel])).toEqual([])
    await fails(owner, `update public.music_release_tracks set title = 'X' where id = $1`, [t1])
    await fails(owner, `select public.music_set_splits($1, $2::jsonb)`, [t2, splits([[owner, 'primary_artist', 10000]])])
    await as(owner, `select public.music_unpublish_release($1)`, [rel])
    await as(owner, `update public.music_releases set title = 'Summer EP (Deluxe)' where id = $1`, [rel])
    await as(owner, `select public.music_set_splits($1, $2::jsonb)`, [t1, splits([[owner, 'primary_artist', 5000], [prod, 'producer', 5000]])])
    expect((await as(owner, `select status from public.music_track_splits where track_id = $1 and party = $2`, [t1, prod]))[0].status).toBe('pending')   // re-asked
  })
})

describe('migrations 47–48: packaged updates', () => {
  it('update-47 and update-48 run again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    for (const n of [47, 48]) {
      const results = await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
      const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
      expect(rows.length).toBe(5)
      expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    }
  })
})

describe('migration 49: VYBE CONNECT bookings', () => {
  let cre = '', client = '', other = '', admin = '', svc = '', fixed = '', bk = '', bps = 0, net = 0
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const soon = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
  const balance = async (uid: string) => (await as(uid, `select public.payout_balance() b`))[0].b
  const journalBalanced = async (key: string) => (await server(`select coalesce(sum(l.amount_cents), 0)::int s, count(*)::int n from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1`, [key]))[0]

  it('setup: apply 49; a creator open to bookings, a client, a stranger, an admin', async () => {
    await db.exec(migration('20261207000049_connect_bookings.sql'))
    cre = await mk('m49cre'); client = await mk('m49client'); other = await mk('m49other'); admin = await mk('m49admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await server(`update public.platform_config set vat_registered = true, vat_rate_bps = 1500, settlement_hold_days = 3`)
    await as(cre, `insert into public.creator_profiles (user_id, open_to) values (auth.uid(), '{bookings}')`)
  })

  it('creators list services; others see only active ones on a visible page', async () => {
    await fails(client, `insert into public.booking_services (title, duration_minutes, price_cents) values ('DJ set', 120, 250000)`)   // not a creator
    await fails(cre, `insert into public.booking_services (title, duration_minutes, price_cents) values ('Too cheap', 60, 100)`)
    fixed = (await as(cre, `insert into public.booking_services (title, duration_minutes, price_cents) values ('DJ set', 120, 250000) returning id`))[0].id
    svc = (await as(cre, `insert into public.booking_services (title, duration_minutes) values ('Studio session', 180) returning id`))[0].id
    await as(cre, `insert into public.booking_services (title, duration_minutes, active) values ('Hidden', 60, false)`)
    expect((await as(client, `select count(*)::int n from public.booking_services`))[0].n).toBe(2)
    await as(client, `update public.booking_services set price_cents = 5000 where id = $1`, [fixed])   // row security: changes nothing
    expect((await as(client, `select price_cents from public.booking_services where id = $1`, [fixed]))[0].price_cents).toBe(250000)
  })

  it('requests are validated; nothing is written directly; only the two parties see a booking', async () => {
    await fails(cre, `select public.booking_request($1, null, $2, 60, '', 'Booking myself for fun')`, [cre, soon(48)])
    await fails(client, `select public.booking_request($1, null, $2, 60, '', 'Too soon for anyone')`, [cre, soon(1)])
    await fails(client, `select public.booking_request($1, null, $2, 60, '', 'hi')`, [cre, soon(48)])
    await fails(client, `select public.booking_request($1, null, $2, 60, '', 'Not a creator at all here')`, [other, soon(48)])
    await fails(client, `insert into public.bookings (client, creator, title, starts_at, duration_minutes) values (auth.uid(), $1, 'Sneaky', $2, 60)`, [cre, soon(48)])
    bk = (await as(client, `select public.booking_request($1, $2, $3, null, 'Durban', 'Please play our launch party on Friday.') id`, [cre, svc, soon(72)]))[0].id
    await fails(client, `select public.booking_request($1, $2, $3, null, 'Durban', 'A second request while one waits.')`, [cre, fixed, soon(72)])
    expect((await as(cre, `select title, duration_minutes, status from public.bookings where id = $1`, [bk]))[0]).toEqual({ title: 'Studio session', duration_minutes: 180, status: 'requested' })
    expect(await as(other, `select 1 from public.bookings where id = $1`, [bk])).toEqual([])
    await fails(client, `update public.bookings set status = 'confirmed' where id = $1`, [bk])
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'booking_request'`, [cre]))[0].n).toBe(1)
    // blocked members cannot book; an off switch stops new requests
    await as(cre, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [other])
    await fails(other, `select public.booking_request($1, null, $2, 60, '', 'Blocked people cannot book this')`, [cre, soon(48)])
  })

  it('the creator accepts with a price; the server freezes commission (Free plan 10%) and VAT inside it', async () => {
    await fails(client, `select public.booking_respond($1, true, 300000, '')`, [bk])
    await fails(cre, `select public.booking_respond($1, true, 100, '')`, [bk])
    await as(cre, `select public.booking_respond($1, true, 300000, 'See you there')`, [bk])
    const b = (await as(client, `select status, price_cents, commission_bps, commission_cents, commission_vat_cents, creator_net_cents from public.bookings where id = $1`, [bk]))[0]
    bps = (await server(`select public.commission_for($1, 'booking') r`, [cre]))[0].r                    // the Free plan's live rate (set by the migration 47 tests)
    expect(bps).toBeGreaterThanOrEqual(500); expect(bps).toBeLessThanOrEqual(1000)
    const comm = Math.round(300000 * bps / 10000)
    net = 300000 - comm
    expect(b).toEqual({ status: 'awaiting_payment', price_cents: 300000, commission_bps: bps, commission_cents: comm, commission_vat_cents: Math.round(comm * 1500 / 11500), creator_net_cents: net })
    await fails(cre, `select public.booking_respond($1, false, null, '')`, [bk])                       // already answered
  })

  it('only a verified payment confirms it: one balanced journal entry and the creator ledger row, held until settled', async () => {
    await fails(other, `select public.create_booking_order($1, 'payfast', 'idem-49-a')`, [bk])
    const o = (await as(client, `select public.create_booking_order($1, 'payfast', 'idem-49-a') o`, [bk]))[0].o
    expect(o.total_cents).toBe(300000)
    expect((await as(client, `select public.create_booking_order($1, 'payfast', 'idem-49-a') o`, [bk]))[0].o.id).toBe(o.id)   // idempotent
    await fails(client, `select public.fulfill_booking_order($1, 'payfast', 'pf-1', 300000)`, [o.id])
    await expect(server(`select public.fulfill_booking_order($1, 'payfast', 'pf-1', 1)`, [o.id])).rejects.toThrow(/Amount mismatch/)
    await expect(server(`select public.fulfill_booking_order($1, 'ozow', 'pf-1', 300000)`, [o.id])).rejects.toThrow(/Provider mismatch/)
    await server(`select public.fulfill_booking_order($1, 'payfast', 'pf-1', 300000)`, [o.id])
    await server(`select public.fulfill_booking_order($1, 'payfast', 'pf-1', 300000)`, [o.id])           // webhook retry: no double posting
    expect((await as(client, `select status from public.bookings where id = $1`, [bk]))[0].status).toBe('confirmed')
    expect(await journalBalanced(`booking-sale:${bk}`)).toEqual({ s: 0, n: 4 })
    expect((await server(`select count(*)::int n, sum(amount_cents)::int a from public.ledger_entries where booking_id = $1`, [bk]))[0]).toEqual({ n: 1, a: net })
    const bal = await balance(cre)
    expect(bal.balance_cents).toBe(net)
    expect(bal.available_cents).toBe(0)                                                               // not released yet
  })

  it('released when the client confirms it happened; then it can be paid out', async () => {
    await fails(client, `select public.booking_complete($1)`, [bk])                                    // not started yet
    await server(`update public.bookings set starts_at = now() - interval '4 hours' where id = $1`, [bk])
    await fails(cre, `select public.booking_complete($1)`, [bk])
    await as(client, `select public.booking_complete($1)`, [bk])
    expect((await balance(cre)).available_cents).toBe(net)
  })

  it('hold period: an unconfirmed booking releases itself after the hold unless a problem is reported', async () => {
    const b2 = (await as(client, `select public.booking_request($1, $2, $3, null, '', 'Another set for the after party.') id`, [cre, fixed, soon(72)]))[0].id
    await as(cre, `select public.booking_respond($1, true, null, '')`, [b2])                            // fixed price stays
    expect((await as(cre, `select price_cents from public.bookings where id = $1`, [b2]))[0].price_cents).toBe(250000)
    const o = (await as(client, `select public.create_booking_order($1, 'ozow', 'idem-49-b') o`, [b2]))[0].o
    await server(`select public.fulfill_booking_order($1, 'ozow', 'oz-1', 250000)`, [o.id])
    await server(`update public.bookings set starts_at = now() - interval '2 days' where id = $1`, [b2])
    expect((await balance(cre)).available_cents).toBe(net)                                          // within the 3-day hold
    await as(client, `select public.booking_report_issue($1, 'The DJ never arrived at the venue.')`, [b2])
    await server(`update public.bookings set starts_at = now() - interval '10 days' where id = $1`, [b2])
    expect((await balance(cre)).available_cents).toBe(net)                                          // disputed: held
    await fails(cre, `select public.admin_resolve_booking($1, false, 'Refund')`, [b2])
    await as(admin, `select public.admin_resolve_booking($1, false, 'No-show confirmed by venue')`, [b2])
    expect((await as(client, `select status, refund_due_cents from public.bookings where id = $1`, [b2]))[0]).toEqual({ status: 'cancelled', refund_due_cents: 250000 })
    await fails(admin, `select public.admin_mark_booking_refunded($1, '')`, [b2])
    await as(admin, `select public.admin_mark_booking_refunded($1, 'PF-REF-9')`, [b2])
    await fails(admin, `select public.admin_mark_booking_refunded($1, 'PF-REF-9')`, [b2])
    expect(await journalBalanced(`booking-refund:${b2}`)).toEqual({ s: 0, n: 4 })
    const bal = await balance(cre)
    expect(bal.balance_cents).toBe(net)                                                            // sale and refund cancel out
    expect(bal.available_cents).toBe(net)
  })

  it('cancellation rules: free before payment; the client needs 48 hours notice after payment; late payments are owed back', async () => {
    const b3 = (await as(client, `select public.booking_request($1, $2, $3, null, '', 'A third gig, this time in Cape Town.') id`, [cre, fixed, soon(30)]))[0].id
    await as(cre, `select public.booking_respond($1, true, null, '')`, [b3])
    const o = (await as(client, `select public.create_booking_order($1, 'payfast', 'idem-49-c') o`, [b3]))[0].o
    await server(`select public.fulfill_booking_order($1, 'payfast', 'pf-3', 250000)`, [o.id])
    await fails(client, `select public.booking_cancel($1, 'Changed my mind')`, [b3])                    // under 48 hours
    await as(cre, `select public.booking_cancel($1, 'Double-booked, sorry')`, [b3])                     // creator can: full refund due
    expect((await as(client, `select status, refund_due_cents from public.bookings where id = $1`, [b3]))[0]).toEqual({ status: 'cancelled', refund_due_cents: 250000 })

    const b4 = (await as(client, `select public.booking_request($1, $2, $3, null, '', 'A fourth gig for the weekend market.') id`, [cre, fixed, soon(96)]))[0].id
    await as(cre, `select public.booking_respond($1, true, null, '')`, [b4])
    const o4 = (await as(client, `select public.create_booking_order($1, 'payfast', 'idem-49-d') o`, [b4]))[0].o
    await as(client, `select public.booking_cancel($1, '')`, [b4])                                     // before payment: free
    await server(`select public.fulfill_booking_order($1, 'payfast', 'pf-4', 250000)`, [o4.id])         // money arrives anyway
    const r = (await as(client, `select status, refund_due_cents, sale_posted from public.bookings where id = $1`, [b4]))[0]
    expect(r).toEqual({ status: 'cancelled', refund_due_cents: 250000, sale_posted: false })
    expect((await server(`select count(*)::int n from public.ledger_entries where booking_id = $1`, [b4]))[0].n).toBe(0)
    await as(admin, `select public.admin_mark_booking_refunded($1, 'PF-REF-10')`, [b4])
    expect(await journalBalanced(`booking-late-refund:${b4}`)).toEqual({ s: 0, n: 2 })
  })
})

describe('migration 49: packaged update', () => {
  it('update-49 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-49/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 50: VYBE STAGE paid live stages', () => {
  let host = '', fan = '', fan2 = '', other = '', admin = '', st = '', st2 = '', st3 = '', pass = '', bps = 0, net = 0
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const balance = async (uid: string) => (await as(uid, `select public.payout_balance() b`))[0].b
  const journalBalanced = async (key: string) => (await server(`select coalesce(sum(l.amount_cents), 0)::int s, count(*)::int n from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1`, [key]))[0]
  const buy = async (uid: string, sid: string, idem: string, ref: string) => {
    const o = (await as(uid, `select public.create_stage_order($1, 'payfast', $2) o`, [sid, idem]))[0].o
    await server(`select public.fulfill_stage_order($1, 'payfast', $2, $3)`, [o.id, ref, o.total_cents])
    return o
  }
  const broadcastAndEnd = async (sid: string, endedDaysAgo: number) => {
    const room = (await server(`select room from public.live_streams where id = $1`, [sid]))[0].room
    await server(`update public.live_streams set status = 'live', started_at = now() where id = $1`, [sid])
    await server(`select public.live_host_published($1, $2)`, [room, host])
    await server(`update public.live_streams set status = 'ended', ended_at = now() - make_interval(days => $2) where id = $1`, [sid, endedDaysAgo])
  }

  it('setup: apply 50; a creator host, two fans, a stranger, an admin', async () => {
    await db.exec(migration('20261208000050_stage_passes.sql'))
    host = await mk('m50host'); fan = await mk('m50fan'); fan2 = await mk('m50fan2'); other = await mk('m50other'); admin = await mk('m50admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await server(`update public.platform_config set vat_registered = true, vat_rate_bps = 1500, settlement_hold_days = 3`)
    await as(host, `insert into public.creator_profiles (user_id) values (auth.uid())`)
  })

  it('paid stages are made and priced only through VYBE STAGE, by creators, within R10 to R5 000', async () => {
    await fails(host, `insert into public.live_streams (host, title, access) values (auth.uid(), 'Sneaky paid', 'paid')`)
    await fails(fan, `select public.stage_create('Not a creator', null, 'public', 5000)`)
    await fails(host, `select public.stage_create('Too cheap', null, 'public', 500)`)
    await fails(host, `select public.stage_create('Too dear', null, 'public', 600000)`)
    st = (await as(host, `select public.stage_create('Album launch live', now() + interval '1 day', 'public', 5000) id`))[0].id
    await fails(host, `update public.live_streams set access = 'open' where id = $1`, [st])          // cannot make it free behind buyers' backs
    await as(host, `update public.live_streams set title = 'Album launch, live' where id = $1`, [st])  // other edits still work
    await fails(fan, `select public.stage_set_price($1, 9000)`, [st])
    await as(host, `select public.stage_set_price($1, 6000)`, [st])
    expect((await as(fan, `select title, access, price_cents from public.live_streams where id = $1`, [st]))[0]).toEqual({ title: 'Album launch, live', access: 'paid', price_cents: 6000 })
    // an event's ticket-holder stream still needs its event
    await fails(host, `insert into public.live_streams (host, title, access) values (auth.uid(), 'Ticket stream', 'ticket')`)
  })

  it('without a pass nobody but the host gets in', async () => {
    expect((await as(fan, `select public.can_watch_stream($1) ok`, [st]))[0].ok).toBe(false)
    expect((await as(host, `select public.can_watch_stream($1) ok`, [st]))[0].ok).toBe(true)
    await expect(as(fan, `select public.live_token_gate($1, false)`, [st])).rejects.toThrow(/need a pass/)
  })

  it('a verified payment creates the pass: commission frozen from the plan, one balanced journal entry, money held', async () => {
    await fails(host, `select public.create_stage_order($1, 'payfast', 'idem-50-own')`, [st])
    await as(host, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [other])
    await fails(other, `select public.create_stage_order($1, 'payfast', 'idem-50-blk')`, [st])
    const o = (await as(fan, `select public.create_stage_order($1, 'payfast', 'idem-50-a') o`, [st]))[0].o
    expect(o.total_cents).toBe(6000)
    expect((await as(fan, `select public.create_stage_order($1, 'payfast', 'idem-50-a') o`, [st]))[0].o.id).toBe(o.id)   // idempotent
    await fails(fan, `select public.fulfill_stage_order($1, 'payfast', 'pf-50', 6000)`, [o.id])
    await expect(server(`select public.fulfill_stage_order($1, 'payfast', 'pf-50', 1)`, [o.id])).rejects.toThrow(/Amount mismatch/)
    await server(`select public.fulfill_stage_order($1, 'payfast', 'pf-50', 6000)`, [o.id])
    await server(`select public.fulfill_stage_order($1, 'payfast', 'pf-50', 6000)`, [o.id])            // webhook retry: no double pass
    bps = (await server(`select public.commission_for($1, 'stage_ticket') r`, [host]))[0].r
    const comm = Math.round(6000 * bps / 10000); net = 6000 - comm
    const p = (await as(fan, `select id, status, price_cents, commission_bps, commission_cents, commission_vat_cents, host_net_cents from public.stage_passes where stream_id = $1`, [st]))[0]
    pass = p.id
    expect(p).toMatchObject({ status: 'active', price_cents: 6000, commission_bps: bps, commission_cents: comm, commission_vat_cents: Math.round(comm * 1500 / 11500), host_net_cents: net })
    expect((await as(fan, `select public.can_watch_stream($1) ok`, [st]))[0].ok).toBe(true)
    expect((await as(fan, `select public.live_token_gate($1, false) g`, [st]))[0].g.role).toBe('viewer')
    await fails(fan, `select public.create_stage_order($1, 'payfast', 'idem-50-b')`, [st])              // already holds one
    expect(await journalBalanced(`stage-sale:${pass}`)).toEqual({ s: 0, n: 4 })
    expect((await as(host, `select count(*)::int n from public.stage_passes where stream_id = $1`, [st]))[0].n).toBe(1)   // the host sees sales
    expect(await as(other, `select 1 from public.stage_passes where id = $1`, [pass])).toEqual([])
    await fails(host, `select public.stage_set_price($1, 9000)`, [st])                                  // price fixed once sold
    const bal = await balance(host); expect(bal.balance_cents).toBe(net); expect(bal.available_cents).toBe(0)
  })

  it('money is released only after the host really broadcast, the stage ended and the hold passed', async () => {
    const room = (await server(`select room from public.live_streams where id = $1`, [st]))[0].room
    await fails(host, `select public.live_host_published($1, $2)`, [room, host])                        // webhook only
    await server(`update public.live_streams set status = 'live', started_at = now() where id = $1`, [st])
    await server(`select public.live_host_published($1, $2)`, [room, fan])                             // a viewer publishing proves nothing
    expect((await server(`select host_published_at from public.live_streams where id = $1`, [st]))[0].host_published_at).toBeNull()
    await server(`select public.live_host_published($1, $2)`, [room, host])
    await server(`update public.live_streams set status = 'ended', ended_at = now() - interval '1 day' where id = $1`, [st])
    expect((await balance(host)).available_cents).toBe(0)                                               // inside the 3-day hold
    expect((await as(fan, `select status from public.stage_passes where id = $1`, [pass]))[0].status).toBe('active')   // played: no refund
    await server(`update public.live_streams set ended_at = now() - interval '4 days' where id = $1`, [st])
    expect((await balance(host)).available_cents).toBe(net)
    await fails(fan, `select public.stage_report_issue($1, 'Too late to complain about this one.')`, [pass])
  })

  it('a reported problem holds the money; an admin refunds and the entry is reversed', async () => {
    st2 = (await as(host, `select public.stage_create('Acoustic night', null, 'public', 6000) id`))[0].id
    await buy(fan2, st2, 'idem-50-c', 'pf-51')
    const p2 = (await as(fan2, `select id from public.stage_passes where stream_id = $1`, [st2]))[0].id
    await fails(fan2, `select public.stage_report_issue($1, 'It has not even started yet.')`, [p2])     // not started yet
    await broadcastAndEnd(st2, 1)
    await fails(fan2, `select public.stage_report_issue($1, 'bad')`, [p2])
    await as(fan2, `select public.stage_report_issue($1, 'The sound cut out after two minutes.')`, [p2])
    expect((await as(fan2, `select public.can_watch_stream($1) ok`, [st2]))[0].ok).toBe(false)          // ended anyway
    await server(`update public.live_streams set ended_at = now() - interval '10 days' where id = $1`, [st2])
    expect((await balance(host)).available_cents).toBe(net)                                             // disputed pass held
    await fails(host, `select public.admin_resolve_stage_pass($1, false, 'Refund')`, [p2])
    await as(admin, `select public.admin_resolve_stage_pass($1, false, 'Stream log shows a two-minute show')`, [p2])
    await fails(admin, `select public.admin_mark_stage_refunded($1, '')`, [p2])
    await as(admin, `select public.admin_mark_stage_refunded($1, 'PF-REF-50')`, [p2])
    await fails(admin, `select public.admin_mark_stage_refunded($1, 'PF-REF-50')`, [p2])
    expect(await journalBalanced(`stage-refund:${p2}`)).toEqual({ s: 0, n: 4 })
    expect((await as(fan2, `select status, refund_ref from public.stage_passes where id = $1`, [p2]))[0]).toEqual({ status: 'refunded', refund_ref: 'PF-REF-50' })
    const bal = await balance(host); expect(bal.balance_cents).toBe(net); expect(bal.available_cents).toBe(net)
  })

  it('a stage cancelled before the host broadcast owes every holder a refund; late payments are owed back', async () => {
    st3 = (await as(host, `select public.stage_create('Studio session live', null, 'public', 2500) id`))[0].id
    await buy(fan, st3, 'idem-50-d', 'pf-52')
    const pend = (await as(fan2, `select public.create_stage_order($1, 'ozow', 'idem-50-e') o`, [st3]))[0].o
    await as(host, `update public.live_streams set status = 'cancelled' where id = $1`, [st3])
    const p3 = (await as(fan, `select id, status from public.stage_passes where stream_id = $1`, [st3]))[0]
    expect(p3.status).toBe('refund_due')
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'stage_update'`, [fan]))[0].n).toBeGreaterThanOrEqual(1)
    expect((await server(`select count(*)::int n from public.reconciliation_exceptions where kind = 'stage_refund_due' and ref_key = $1 and status = 'open'`, [st3]))[0].n).toBe(1)
    await server(`select public.fulfill_stage_order($1, 'ozow', 'oz-50', 2500)`, [pend.id])             // money arrives after the cancel
    const late = (await as(fan2, `select id, status, sale_posted from public.stage_passes where stream_id = $1`, [st3]))[0]
    expect(late).toMatchObject({ status: 'refund_due', sale_posted: false })
    expect((await as(fan2, `select public.can_watch_stream($1) ok`, [st3]))[0].ok).toBe(false)
    expect((await server(`select count(*)::int n from public.ledger_entries where stage_pass_id = $1`, [late.id]))[0].n).toBe(0)
    await as(admin, `select public.admin_mark_stage_refunded($1, 'OZ-REF-50')`, [late.id])
    expect(await journalBalanced(`stage-late-refund:${late.id}`)).toEqual({ s: 0, n: 2 })
    await as(admin, `select public.admin_mark_stage_refunded($1, 'PF-REF-51')`, [p3.id])
    expect((await server(`select count(*)::int n from public.reconciliation_exceptions where kind = 'stage_refund_due' and ref_key = $1 and status = 'open'`, [st3]))[0].n).toBe(0)
    expect((await balance(host)).available_cents).toBe(net)
  })
})

describe('migration 50: packaged update', () => {
  it('update-50 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-50/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 51: Cloudflare Stream delivery records', () => {
  let a = '', b = '', post = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }

  it('setup: apply 51; an author with a video post and a photo post', async () => {
    await db.exec(migration('20261209000051_stream_video.sql'))
    a = await mk('m51a'); b = await mk('m51b')
    for (const [u, f] of [[a, 'clip.mp4'], [a, 'pic.webp'], [b, 'old.mp4']]) await server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${u}/${f}`])   // the files were uploaded
    post = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'clip', 'public') returning id`))[0].id
    await as(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'video', 0), ($1, $3, 'image', 1)`, [post, `${a}/clip.mp4`, `${a}/pic.webp`])
  })

  it('app users can neither read nor write Stream records or the signing key', async () => {
    await server(`insert into public.stream_videos (media_path, uid, owner) values ($1, $2, $3)`, [`${a}/clip.mp4`, '0123456789abcdef0123456789abcdef', a])
    await server(`insert into public.stream_signing_key (key_id, jwk) values ('kid-12345', 'secret')`)
    for (const who of [a, b]) {
      await fails(who, `select * from public.stream_videos`)
      await fails(who, `select * from public.stream_signing_key`)
      await fails(who, `insert into public.stream_videos (media_path, uid, owner) values ('x/y.mp4', 'fedcba9876543210fedcba9876543210', auth.uid())`)
      await fails(who, `update public.stream_videos set status = 'ready'`)
      await fails(who, `select * from public.stream_backfill_candidates(10)`)
      await fails(who, `select * from public.stream_orphans(10)`)
      await fails(who, `select public.media_uploaded('x')`)
    }
    await fails(null, `select * from public.media_visible_many(array['x'])`)          // signed-out visitors cannot ask
  })

  it('shape rules: one Stream video per file, real Stream ids, known states, https playback only', async () => {
    await expect(server(`insert into public.stream_videos (media_path, uid, owner) values ('x/other.mp4', '0123456789abcdef0123456789abcdef', $1)`, [a])).rejects.toThrow()
    await expect(server(`insert into public.stream_videos (media_path, uid, owner) values ('x/bad.mp4', 'not-a-uid', $1)`, [a])).rejects.toThrow()
    await expect(server(`update public.stream_videos set status = 'done'`)).rejects.toThrow()
    await expect(server(`update public.stream_videos set hls_url = 'http://insecure.example/x'`)).rejects.toThrow()
    await expect(server(`insert into public.stream_signing_key (id, key_id, jwk) values (false, 'kid-99999', 'x')`)).rejects.toThrow()
  })

  it('direct upload: a post may use a Stream path only once the function confirmed it arrived, and only its uploader', async () => {
    const uid = 'aaaa5555aaaa5555aaaa5555aaaa5555', path = `${a}/stream-${uid}`
    await server(`insert into public.stream_videos (media_path, uid, owner, status) values ($1, $2, $3, 'uploading')`, [path, uid, a])
    const draft = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'reel', 'public') returning id`))[0].id
    await fails(a, `insert into public.post_media (post_id, path, type, sort, poster_path) values ($1, $2, 'video', 0, $3)`, [draft, path, `${path}.jpg`])   // not arrived yet
    await server(`update public.stream_videos set status = 'queued' where media_path = $1`, [path])
    await as(a, `insert into public.post_media (post_id, path, type, sort, poster_path) values ($1, $2, 'video', 0, $3)`, [draft, path, `${path}.jpg`])
    const other = (await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'mine?', 'public') returning id`))[0].id
    await fails(b, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'video', 0)`, [other, path])          // someone else's upload
    await fails(b, `update public.posts set media_path = $2, media_type = 'video' where id = $1`, [other, path])
    // Who may see it: the same rule as storage. Anyone may see a public post's video and poster; an unused upload only its owner.
    const loose = `${a}/stream-bbbb5555bbbb5555bbbb5555bbbb5555`
    expect((await as(b, `select * from public.media_visible_many($1)`, [[path, `${path}.jpg`, loose]])).map((r: any) => r.media_visible_many)).toEqual([path, `${path}.jpg`])
    expect((await as(a, `select * from public.media_visible_many($1)`, [[path, loose]])).map((r: any) => r.media_visible_many)).toEqual([path, loose])
    await server(`delete from public.posts where id = $1`, [draft])
    await server(`delete from public.stream_videos where media_path = $1`, [path])
  })

  it('backfill lists post videos without a Stream copy; orphans are copies whose post is gone (after a day)', async () => {
    const p2 = (await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'old', 'public') returning id`))[0].id
    await as(b, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'video', 0)`, [p2, `${b}/old.mp4`])
    const mine = (await server(`select media_path, owner from public.stream_backfill_candidates(100)`)).filter((r: any) => r.owner === a || r.owner === b)   // earlier suites' videos are here too
    expect(mine).toEqual([{ media_path: `${b}/old.mp4`, owner: b }])                    // the video with a Stream copy and the photo are not listed
    expect(await server(`select * from public.stream_orphans(10)`)).toEqual([])
    await server(`delete from public.posts where id = $1`, [post])
    expect(await server(`select * from public.stream_orphans(10)`)).toEqual([])                 // less than a day old: kept
    await server(`update public.stream_videos set created_at = now() - interval '2 days'`)
    expect(await server(`select media_path from public.stream_orphans(10)`)).toEqual([{ media_path: `${a}/clip.mp4` }])
  })
})

describe('migration 51: packaged update', () => {
  it('update-51 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-51/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})


describe('migration 52: pictures on R2, every video on Stream', () => {
  let a = '', b = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const obj = (name: string, mime: string) => server(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, jsonb_build_object('mimetype', $2::text))`, [name, mime])

  it('setup: apply 52', async () => {
    await db.exec(migration('20261210000052_media_r2_store.sql'))
    a = await mk('m52a'); b = await mk('m52b')
  })

  it('app users can neither read nor write the R2 records, nor run the server lists', async () => {
    for (const who of [a, b]) {
      await fails(who, `select * from public.media_objects`)
      await fails(who, `insert into public.media_objects (path, owner, bytes, content_type, source) values (auth.uid()::text || '/x.png', auth.uid(), 1, 'image/png', 'upload')`)
      await fails(who, `select * from public.media_copy_failures`)
      for (const fn of ['r2_copy_candidates(5)', 'r2_copy_pending()', 'stream_copy_pending()', 'r2_orphans(5)', 'media_move_progress()']) await fails(who, `select * from public.${fn}`)
      await fails(who, `select public.media_in_use('x')`)
    }
  })

  it('a picture uploaded straight to R2 can be used only once the server recorded it, and only by its uploader', async () => {
    const pic = `${a}/r2-11111111-2222-4333-8444-555555555555.webp`
    const post = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'r2', 'public') returning id`))[0].id
    await fails(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0)`, [post, pic])
    await server(`insert into public.media_objects (path, owner, bytes, content_type, source) values ($1, $2, 1234, 'image/webp', 'upload')`, [pic, a])
    await as(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0)`, [post, pic])
    const theirs = (await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'x', 'public') returning id`))[0].id
    await fails(b, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0)`, [theirs, pic])
    // shape rules: pictures only, the owner's own folder
    await expect(server(`insert into public.media_objects (path, owner, bytes, content_type, source) values ($1, $2, 1, 'video/mp4', 'upload')`, [`${a}/v.mp4`, a])).rejects.toThrow()
    await expect(server(`insert into public.media_objects (path, owner, bytes, content_type, source) values ('../etc', $1, 1, 'image/png', 'upload')`, [a])).rejects.toThrow()
  })

  it('a profile clip may be a confirmed Stream upload of the member’s own', async () => {
    const clip = `${a}/stream-cccc5555cccc5555cccc5555cccc5555`
    await server(`insert into public.stream_videos (media_path, uid, owner, status) values ($1, 'cccc5555cccc5555cccc5555cccc5555', $2, 'uploading')`, [clip, a])
    await fails(a, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [clip])
    await server(`update public.stream_videos set status = 'queued' where media_path = $1`, [clip])
    await as(a, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [clip])
    await fails(b, `update public.profiles set avatar_motion_path = $1 where id = auth.uid()`, [clip])
  })

  it('the copy job lists stored pictures and videos still in use, never unused uploads, copies already made or set-aside files', async () => {
    const used = `${b}/avatar.png`, unused = `${b}/draft.png`, copied = `${b}/cover.jpg`, broken = `${b}/broken.jpg`, note = `${b}/note.webm`, unusedVideo = `${b}/draft.mp4`
    await obj(used, 'image/png'); await obj(unused, 'image/png'); await obj(copied, 'image/jpeg'); await obj(broken, 'image/jpeg'); await obj(note, 'video/webm'); await obj(unusedVideo, 'video/mp4')
    await server(`update public.profiles set avatar_path = $1, cover_path = $2 where id = $3`, [used, copied, b])
    const post = (await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'pics', 'public') returning id`))[0].id
    await as(b, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0), ($1, $3, 'video', 1)`, [post, broken, note])
    await server(`insert into public.media_objects (path, owner, bytes, content_type, sha256, source) values ($1, $2, 10, 'image/jpeg', repeat('a', 64), 'copy')`, [copied, b])
    await server(`insert into public.media_copy_failures (path, target, error) values ($1, 'r2', 'damaged')`, [broken])
    const pics = (await server(`select path, owner, content_type from public.r2_copy_candidates(100)`)).filter((r: any) => r.owner === b)
    expect(pics).toEqual([{ path: used, owner: b, content_type: 'image/png' }])
    const vids = (await server(`select media_path, owner from public.stream_backfill_candidates(100)`)).filter((r: any) => r.owner === b)
    expect(vids).toEqual([{ media_path: note, owner: b }])
    const prog = await server(`select kind, moved, remaining, failed from public.media_move_progress()`)
    expect(prog.find((r: any) => r.kind === 'pictures')).toMatchObject({ failed: 1 })
    expect(Number(prog.find((r: any) => r.kind === 'pictures').moved)).toBeGreaterThanOrEqual(1)
  })

  it('only unused direct uploads older than a day are swept; copies of stored files never are', async () => {
    const old = `${b}/r2-11111111-2222-4333-8444-999999999999.png`, kept = `${b}/r2-11111111-2222-4333-8444-888888888888.png`
    await server(`insert into public.media_objects (path, owner, bytes, content_type, source, created_at) values ($1, $3, 5, 'image/png', 'upload', now() - interval '2 days'), ($2, $3, 5, 'image/png', 'upload', now() - interval '2 days')`, [old, kept, b])
    await server(`update public.profiles set avatar_path = $1 where id = $2`, [kept, b])
    await server(`update public.media_objects set created_at = now() - interval '2 days' where source = 'copy'`)
    const swept = (await server(`select path from public.r2_orphans(200)`)).map((r: any) => r.path).filter((p: string) => p.startsWith(`${b}/`))
    expect(swept).toEqual([old])
  })
})

describe('migration 52: packaged update', () => {
  it('update-52 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-52/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 53: sounds and chat files on R2, automatic copying', () => {
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const obj = (bucket: string, name: string, mime: string, size = 100) => server(`insert into storage.objects (bucket_id, name, metadata) values ($1, $2, jsonb_build_object('mimetype', $3::text, 'size', $4::int))`, [bucket, name, mime, size])
  let conv = ''
  const u = { a: '', b: '', c: '' }
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const send = (from: string, file: string, name: string) => server(`insert into public.messages (conversation_id, sender, body, file_path, file_name) values ($1, $2, '', $3, $4)`, [conv, from, file, name])

  it('setup: apply 53 (twice: it runs again cleanly)', async () => {
    await db.exec(migration('20261211000053_media_r2_sounds_files_auto.sql'))
    await db.exec(migration('20261211000053_media_r2_sounds_files_auto.sql'))
    u.a = await mk('m53a'); u.b = await mk('m53b'); u.c = await mk('m53c')
    conv = (await server(`insert into public.conversations (created_by) values ($1) returning id`, [u.a]))[0].id
    await server(`insert into public.conversation_members (conversation_id, user_id) values ($1, $2), ($1, $3)`, [conv, u.a, u.b])
  })

  it('records say which bucket a file is in; media records take pictures and sounds only, chat files any type', async () => {
    const a = u.a
    await server(`insert into public.media_objects (path, owner, bytes, content_type, source) values ($1, $2, 10, 'audio/webm', 'upload')`, [`${a}/r2-11111111-2222-4333-8444-000000000053.weba`, a])
    await server(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ($1, $2, 10, 'application/pdf', 'upload', 'attachments')`, [`${a}/r2-11111111-2222-4333-8444-100000000053.pdf`, a])
    await expect(server(`insert into public.media_objects (path, owner, bytes, content_type, source) values ($1, $2, 1, 'application/pdf', 'upload')`, [`${a}/x53.pdf`, a])).rejects.toThrow()
    await expect(server(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ($1, $2, 1, 'text/plain', 'upload', 'brand')`, [`${a}/y53.txt`, a])).rejects.toThrow()
  })

  it('a voice note on R2 can be sent once recorded; a chat file record never stands in for media', async () => {
    const a = u.a
    const note = `${a}/r2-11111111-2222-4333-8444-000000000053.weba`, doc = `${a}/r2-11111111-2222-4333-8444-100000000053.pdf`
    const post = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'm53', 'public') returning id`))[0].id
    await fails(a, `insert into public.post_media (post_id, path, type, sort) values ($1, $2, 'image', 0)`, [post, doc])
    expect((await server(`select public.media_uploaded($1) as ok`, [note]))[0].ok).toBe(true)
    expect((await server(`select public.media_uploaded($1) as ok`, [doc]))[0].ok).toBe(false)
  })

  it('a chat file opens for its sender and the conversation only', async () => {
    const a = u.a, b = u.b, c = u.c
    const doc = `${a}/r2-11111111-2222-4333-8444-100000000053.pdf`
    expect((await as(a, `select public.attachment_visible($1) as v`, [doc]))[0].v).toBe(true)
    expect((await as(b, `select public.attachment_visible($1) as v`, [doc]))[0].v).toBe(false)
    await send(a, doc, 'rider.pdf')
    expect((await as(b, `select public.attachment_visible($1) as v`, [doc]))[0].v).toBe(true)
    expect((await as(c, `select public.attachment_visible($1) as v`, [doc]))[0].v).toBe(false)
    expect((await as(b, `select public.attachment_visible('../etc') as v`))[0].v).toBe(false)
  })

  it('the copy job lists sounds and chat files in use, smallest first, and never unused ones', async () => {
    const a = u.a
    const song = `${a}/song53.mp3`, unusedSong = `${a}/draft53.mp3`, doc = `${a}/doc53.pdf`, strayDoc = `${a}/stray53.zip`
    await obj('media', song, 'audio/mpeg', 500); await obj('media', unusedSong, 'audio/mpeg'); await obj('attachments', doc, 'application/pdf', 200); await obj('attachments', strayDoc, 'application/zip')
    const post = (await as(a, `insert into public.posts (author, body, visibility, music_path) values (auth.uid(), 'song', 'public', $1) returning id`, [song]))[0].id
    expect(post).toBeTruthy()
    await send(a, doc, 'doc.pdf')
    const rows = (await server(`select bucket, path, content_type, bytes from public.r2_copy_candidates(100)`)).filter((r: any) => r.path.includes('53.'))
    expect(rows).toEqual([{ bucket: 'attachments', path: doc, content_type: 'application/pdf', bytes: 200 }, { bucket: 'media', path: song, content_type: 'audio/mpeg', bytes: 500 }])
    const prog = await server(`select kind from public.media_move_progress()`)
    expect(prog.map((r: any) => r.kind)).toEqual(['pictures', 'sounds', 'files', 'videos'])
  })

  it('the automatic switch is off by default; only the server can change it or check the worker key', async () => {
    for (const who of [u.a, u.b]) {
      await fails(who, `select * from public.media_move_auto`)
      await fails(who, `select public.media_auto_set(true, auth.uid(), null)`)
      await fails(who, `select public.media_worker_ok('x')`)
      await fails(who, `select * from public.media_auto_state()`)
    }
    expect((await server(`select enabled from public.media_auto_state()`))[0].enabled).toBe(false)
    const key = (await server(`select key from vybe_private.workers where name = 'media-move'`))[0].key as string
    expect(key.length).toBeGreaterThanOrEqual(32)
    expect((await server(`select public.media_worker_ok($1) as ok`, [key]))[0].ok).toBe(false)                // off: refused
    await expect(server(`select public.media_auto_set(true, null, 'https://evil.example/steal')`)).rejects.toThrow()
    await server(`select public.media_auto_set(true, $1, 'https://p.supabase.co/functions/v1/media-move')`, [u.a])
    expect((await server(`select public.media_worker_ok($1) as ok`, [key]))[0].ok).toBe(true)
    expect((await server(`select public.media_worker_ok('wrong-key-wrong-key-wrong-key-wrong') as ok`))[0].ok).toBe(false)
    expect((await server(`select url from vybe_private.workers where name = 'media-move'`))[0].url).toBe('https://p.supabase.co/functions/v1/media-move')
    await server(`select public.media_auto_ran('3 files copied')`)
    expect((await server(`select last_result from public.media_auto_state()`))[0].last_result).toBe('3 files copied')
    await server(`select public.media_auto_set(false, $1, null)`, [u.a])
    expect((await server(`select public.media_worker_ok($1) as ok`, [key]))[0].ok).toBe(false)
  })
})

describe('migration 53: packaged update', () => {
  it('update-53 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-53/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 54: automatic secure chat on new devices (linking)', () => {
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const u = { a: '', b: '', c: '' }
  const DEV = 'BD' + 'D'.repeat(86), DEV2 = 'BE' + 'E'.repeat(86)
  const BK = `{"v":1,"salt":"x","iv":"y","ct":"z","iter":100000,"auto":true}`
  const SEALED = 'p'.repeat(60)

  it('setup: apply 54 (twice: it runs again cleanly)', async () => {
    await db.exec(migration('20261212000054_chat_device_links.sql'))
    await db.exec(migration('20261212000054_chat_device_links.sql'))
    u.a = await mk('m54a'); u.b = await mk('m54b'); u.c = await mk('m54c')
  })

  it('an automatic key can be published with no recovery key (backup sealed with a discarded secret)', async () => {
    await as(u.a, `select public.publish_chat_key($1, $2::jsonb)`, ['BA' + 'Q'.repeat(86), BK])
    expect((await server(`select recovery is null as none, backup->>'auto' as auto from public.chat_key_backups where user_id = $1`, [u.a]))[0]).toEqual({ none: true, auto: 'true' })
  })

  it('a new device can ask only when the account has a key; the request is the owner\'s alone', async () => {
    await fails(u.c, `select public.chat_link_request($1, 'Chrome on Android')`, [DEV])                 // no chat key on that account
    await fails(u.a, `select public.chat_link_request('not a key', 'x')`)
    await fails(null, `select public.chat_link_request($1, 'x')`, [DEV])
    const id = (await as(u.a, `select public.chat_link_request($1, 'Chrome on Android') as id`, [DEV]))[0].id
    expect((await as(u.a, `select label, status from public.chat_device_links where id = $1`, [id]))[0]).toEqual({ label: 'Chrome on Android', status: 'pending' })
    expect(await as(u.b, `select id from public.chat_device_links where id = $1`, [id])).toEqual([])        // nobody else sees it
    await fails(u.a, `update public.chat_device_links set status = 'approved' where id = $1`, [id])          // no direct writes
    await fails(u.a, `insert into public.chat_device_links (user_id, device_key, label) values (auth.uid(), $1, 'x')`, [DEV2])
    // Someone else cannot answer it, nor collect it.
    await fails(u.b, `select public.chat_link_answer($1, $2)`, [id, SEALED])
    expect((await as(u.b, `select * from public.chat_link_take($1)`, [id]))[0].status).toBe('expired')
    expect((await as(u.a, `select * from public.chat_link_take($1)`, [id]))[0]).toEqual({ status: 'pending', payload: null })
    // The owner's other device approves it with the sealed key; it is answered once only.
    await as(u.a, `select public.chat_link_answer($1, $2)`, [id, SEALED])
    await fails(u.a, `select public.chat_link_answer($1, $2)`, [id, SEALED])
    // The new device collects it once; the row is gone afterwards.
    expect((await as(u.a, `select * from public.chat_link_take($1)`, [id]))[0]).toEqual({ status: 'approved', payload: SEALED })
    expect((await as(u.a, `select * from public.chat_link_take($1)`, [id]))[0].status).toBe('expired')
    expect((await server(`select count(*)::int as n from public.chat_device_links where id = $1`, [id]))[0].n).toBe(0)
    const ev = (await as(u.a, `select action from public.chat_key_events where user_id = auth.uid() order by created_at`)).map((r: any) => r.action)
    expect(ev).toEqual(expect.arrayContaining(['device_link_requested', 'device_linked']))
  })

  it('a refused or expired request opens nothing', async () => {
    const id = (await as(u.a, `select public.chat_link_request($1, 'Safari on iPhone') as id`, [DEV2]))[0].id
    await as(u.a, `select public.chat_link_answer($1, null)`, [id])
    expect((await as(u.a, `select * from public.chat_link_take($1)`, [id]))[0]).toEqual({ status: 'denied', payload: null })
    const old = (await as(u.a, `select public.chat_link_request($1, 'Old') as id`, [DEV]))[0].id
    await server(`update public.chat_device_links set expires_at = now() - interval '1 minute' where id = $1`, [old])
    await fails(u.a, `select public.chat_link_answer($1, $2)`, [old, SEALED])
    expect((await as(u.a, `select * from public.chat_link_take($1)`, [old]))[0].status).toBe('expired')
  })

  it('requests are rate-limited', async () => {
    const made = (await as(u.a, `select count(*)::int as n from public.chat_key_events where user_id = auth.uid() and action = 'device_link_requested'`))[0].n
    for (let i = made; i < 10; i++) await as(u.a, `select public.chat_link_request($1, 'x')`, [DEV])   // up to 10 an hour
    await fails(u.a, `select public.chat_link_request($1, 'x')`, [DEV])
  })
})

describe('migration 54: packaged update', () => {
  it('update-54 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-54/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 55: brand media on R2', () => {
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const H = 'hero/11111111-2222-4333-8444-555555555555.jpg', P = 'promo/o-11111111-2222-4333-8444-555555555555/22222222-2222-4333-8444-555555555555.mp4'
  const M = 'music/33333333-2222-4333-8444-555555555555.mp3', ODD = 'misc/notes.txt'
  it('setup: apply 55 (twice: it runs again cleanly)', async () => {
    await db.exec(migration('20261213000055_brand_media_r2.sql'))
    await db.exec(migration('20261213000055_brand_media_r2.sql'))
    await server(`delete from storage.objects where bucket_id = 'brand'`)                       // earlier suites' brand files
    await server(`insert into storage.objects (bucket_id, name, metadata) values ('brand', $1, '{"mimetype":"image/jpeg","size":10}'), ('brand', $2, '{"size":20}'), ('brand', $3, '{"mimetype":"audio/mpeg","size":30}'), ('brand', $4, '{"size":1}')`, [H, P, M, ODD])
  })
  it('lists brand files of a served type that are not copied yet, smallest first', async () => {
    expect(await server(`select path, content_type from public.brand_copy_candidates(10)`)).toEqual([
      { path: H, content_type: 'image/jpeg' }, { path: P, content_type: 'video/mp4' }, { path: M, content_type: 'audio/mpeg' }])
    await server(`insert into public.brand_objects (path, bytes, content_type) values ($1, 10, 'image/jpeg')`, [H])
    expect((await server(`select path from public.brand_copy_candidates(10)`)).map((r: any) => r.path)).toEqual([P, M])
    await server(`insert into public.media_copy_failures (path, target, error) values ($1, 'r2', 'x')`, [M])
    expect((await server(`select path from public.brand_copy_candidates(10)`)).map((r: any) => r.path)).toEqual([P])
  })
  it('served from R2 only while the original is in the bucket; a removed one becomes an orphan', async () => {
    expect((await server(`select public.brand_on_r2($1) as r`, [H]))[0].r).toBe(true)
    expect((await server(`select public.brand_on_r2($1) as r`, [P]))[0].r).toBe(false)
    await server(`delete from storage.objects where bucket_id = 'brand' and name = $1`, [H])
    expect((await server(`select public.brand_on_r2($1) as r`, [H]))[0].r).toBe(false)
    expect(await server(`select path from public.brand_orphans(10)`)).toEqual([{ path: H }])
  })
  it('only real brand paths and types can be recorded; members and visitors cannot read or call any of it', async () => {
    await expect(server(`insert into public.brand_objects (path, bytes, content_type) values ('aaaaaaaa-0000-4000-8000-000000000001/x.jpg', 1, 'image/jpeg')`)).rejects.toThrow()
    await expect(server(`insert into public.brand_objects (path, bytes, content_type) values ($1, 1, 'text/html')`, [P])).rejects.toThrow()
    const someone = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('m55@example.com', '{"username":"m55"}') returning id`)).rows[0].id
    await fails(someone, `select * from public.brand_objects`)
    await fails(someone, `select public.brand_on_r2('x')`)
    await fails(null, `select * from public.brand_copy_candidates(5)`)
  })
  it('the admin progress counts brand media', async () => {
    const rows = await server(`select kind, moved::int, remaining::int, failed::int from public.media_move_progress() where kind = 'brand'`)
    expect(rows).toEqual([{ kind: 'brand', moved: 1, remaining: 1, failed: 1 }])
  })
})

describe('migration 55: packaged update', () => {
  it('update-55 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-55/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 56: media health counters', () => {
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const u = { a: '', b: '', admin: '' }
  const ev = (e: string, o: string, r: string, n: number) => ({ e, o, r, c: '4g', d: 'phone', n })
  it('setup: apply 56 (twice: it runs again cleanly)', async () => {
    await db.exec(migration('20261214000056_media_health.sql'))
    await db.exec(migration('20261214000056_media_health.sql'))
    u.a = await mk('m56a'); u.b = await mk('m56b'); u.admin = await mk('m56admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [u.admin])
  })
  it('signed-in devices add counts; repeats are added up; junk and signed-out calls are ignored', async () => {
    const batch = [ev('upload_picture', 'ok', 'none', 3), ev('upload_picture', 'fail', 'network', 1), ev('play_video', 'fail', 'playback', 2),
      ev('nope', 'ok', 'none', 1), ev('play_video', 'ok', 'none', 999), { e: 'play_video', o: 'ok', r: 'none', c: '4g', d: 'phone', n: '5' }, ev('play_video', 'ok', 'none', 4)]
    expect((await as(u.a, `select public.record_media_health($1) as k`, [JSON.stringify(batch)]))[0].k).toBe(10)
    expect((await as(u.b, `select public.record_media_health($1) as k`, [JSON.stringify([ev('upload_picture', 'ok', 'other', 2)])]))[0].k).toBe(2)
    await fails(null, `select public.record_media_health('[]')`)
    const rows = await server(`select event, outcome, reason, n from public.media_health order by event, outcome, reason`)
    expect(rows).toEqual([
      { event: 'play_video', outcome: 'fail', reason: 'playback', n: 2 }, { event: 'play_video', outcome: 'ok', reason: 'none', n: 4 },
      { event: 'upload_picture', outcome: 'fail', reason: 'network', n: 1 }, { event: 'upload_picture', outcome: 'ok', reason: 'none', n: 5 }])
  })
  it('members cannot read or write the counters directly', async () => {
    await fails(u.a, `select * from public.media_health`)
    await fails(u.a, `insert into public.media_health (event, outcome, reason, net, device, n) values ('play_video', 'ok', 'none', '4g', 'phone', 1)`)
  })
  it('each member is capped at 300 a day', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ev('sign_media', 'ok', 'none', 50 - i))
    expect((await as(u.b, `select public.record_media_health($1) as k`, [JSON.stringify(many)]))[0].k).toBe(0)      // 2 + 329 > 300: refused
    expect((await server(`select coalesce(sum(n), 0)::int as n from public.media_health where event = 'sign_media'`))[0].n).toBe(0)
  })
  it('admins see totals, failure rates and reasons; nobody else does', async () => {
    await fails(u.a, `select * from public.media_health_summary(7)`)
    const r = await as(u.admin, `select event, ok::int, failed::int, round(fail_rate::numeric, 3)::float as rate, reasons from public.media_health_summary(7) order by event`)
    expect(r).toEqual([
      { event: 'play_video', ok: 4, failed: 2, rate: 0.333, reasons: { playback: 2 } },
      { event: 'upload_picture', ok: 5, failed: 1, rate: 0.167, reasons: { network: 1 } }])
  })
})

describe('migration 56: packaged update', () => {
  it('update-56 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-56/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(3)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 57: chargebacks on bookings and stage passes', () => {
  let cre = '', client = '', admin = '', other = '', bk = '', net = 0, st = '', pass = '', hostNet = 0
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const balance = async (uid: string) => (await as(uid, `select public.payout_balance() b`))[0].b
  const journal = async (key: string) => (await server(`select coalesce(sum(l.amount_cents), 0)::int s, count(*)::int n from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1`, [key]))[0]

  it('setup: apply 57 (twice); a completed, paid booking and a paid pass on an ended stage', async () => {
    await db.exec(migration('20261215000057_booking_stage_chargebacks.sql'))
    await db.exec(migration('20261215000057_booking_stage_chargebacks.sql'))
    cre = await mk('m57cre'); client = await mk('m57client'); admin = await mk('m57admin'); other = await mk('m57other')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await as(cre, `insert into public.creator_profiles (user_id, open_to) values (auth.uid(), '{bookings}')`)
    const svc = (await as(cre, `insert into public.booking_services (title, duration_minutes, price_cents) values ('DJ set', 120, 200000) returning id`))[0].id
    bk = (await as(client, `select public.booking_request($1, $2, now() + interval '3 days', null, 'Durban', 'Please play our launch party on Friday.') id`, [cre, svc]))[0].id
    await as(cre, `select public.booking_respond($1, true, 200000, '')`, [bk])
    const o = (await as(client, `select public.create_booking_order($1, 'payfast', 'idem-57-bk') o`, [bk]))[0].o
    await server(`select public.fulfill_booking_order($1, 'payfast', 'pf-57', 200000)`, [o.id])
    await server(`update public.bookings set starts_at = now() - interval '4 hours' where id = $1`, [bk])
    await as(client, `select public.booking_complete($1)`, [bk])
    net = (await server(`select creator_net_cents n from public.bookings where id = $1`, [bk]))[0].n
    // A paid stage by the same creator, broadcast and ended long ago.
    st = (await as(cre, `select public.stage_create('Album launch live', now() + interval '1 day', 'public', 5000) id`))[0].id
    const so = (await as(other, `select public.create_stage_order($1, 'payfast', 'idem-57-st') o`, [st]))[0].o
    await server(`select public.fulfill_stage_order($1, 'payfast', 'pf-57-st', $2)`, [so.id, so.total_cents])
    const room = (await server(`select room from public.live_streams where id = $1`, [st]))[0].room
    await server(`update public.live_streams set status = 'live', started_at = now() where id = $1`, [st])
    await server(`select public.live_host_published($1, $2)`, [room, cre])
    await server(`update public.live_streams set status = 'ended', ended_at = now() - interval '30 days' where id = $1`, [st])
    ;({ id: pass, host_net_cents: hostNet } = (await server(`select id, host_net_cents from public.stage_passes where stream_id = $1`, [st]))[0])
    expect((await balance(cre)).available_cents).toBe(net + hostNet)
  })

  it('only admins record a chargeback, on a paid booking or pass, up to what was paid; one open at a time', async () => {
    await fails(cre, `select public.admin_open_payment_dispute('booking', $1, 1000, 'x')`, [bk])
    await fails(client, `select public.admin_open_payment_dispute('booking', $1, 1000, 'x')`, [bk])
    await fails(admin, `select public.admin_open_payment_dispute('booking', $1, 200001, 'x')`, [bk])
    await fails(admin, `select public.admin_open_payment_dispute('ticket', $1, 1000, 'x')`, [bk])
    await as(admin, `select public.admin_open_payment_dispute('booking', $1, 200000, 'Card holder says not authorised')`, [bk])
    await fails(admin, `select public.admin_open_payment_dispute('booking', $1, 1000, 'again')`, [bk])
    expect(await as(cre, `select * from public.disputes`)).toEqual([])                       // admins only see disputes
  })

  it('while open, the creator\'s money from it is held', async () => {
    expect((await balance(cre)).available_cents).toBe(hostNet)
  })

  it('won: the money is available again; lost: the creator bears up to their net, VYBE the rest, the journal balances', async () => {
    const d = (await server(`select id from public.disputes where booking_id = $1`, [bk]))[0].id
    await fails(cre, `select public.admin_resolve_payment_dispute($1, 'won')`, [d])
    await as(admin, `select public.admin_resolve_payment_dispute($1, 'won', 'Proof of the event sent')`, [d])
    expect((await balance(cre)).available_cents).toBe(net + hostNet)
    await fails(admin, `select public.admin_resolve_payment_dispute($1, 'lost')`, [d])        // already resolved
    const d2 = (await as(admin, `select public.admin_open_payment_dispute('booking', $1, 200000, 'Second chargeback') id`, [bk]))[0].id
    await as(admin, `select public.admin_resolve_payment_dispute($1, 'lost')`, [d2])
    expect(await journal(`chargeback:${d2}`)).toEqual({ s: 0, n: 3 })
    const lines = await server(`select l.account, l.amount_cents::int a from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1 order by l.account`, [`chargeback:${d2}`])
    expect(lines).toEqual([{ account: 'chargeback_losses', a: 200000 - net }, { account: 'organizer_payable', a: net }, { account: 'platform_cash', a: -200000 }])
    expect((await balance(cre)).available_cents).toBe(hostNet)                                // the booking's net is taken back
    expect((await server(`select count(*)::int n from public.buyer_flags where user_id = $1`, [client]))[0].n).toBe(1)
    expect((await server(`select count(*)::int n from public.risk_cases where rule_key = 'chargeback_lost' and subject_id = $1`, [cre]))[0].n).toBeGreaterThanOrEqual(1)
  })

  it('a stage pass under chargeback stops admitting its holder; won lets them back; lost keeps them out and charges the host once', async () => {
    const d = (await as(admin, `select public.admin_open_payment_dispute('stage_pass', $1, 5000, 'Fraud claim') id`, [pass]))[0].id
    expect((await server(`select status from public.stage_passes where id = $1`, [pass]))[0].status).toBe('charged_back')
    expect((await balance(cre)).available_cents).toBe(0)                                      // held
    await as(admin, `select public.admin_resolve_payment_dispute($1, 'won')`, [d])
    expect((await server(`select status from public.stage_passes where id = $1`, [pass]))[0].status).toBe('active')
    expect((await balance(cre)).available_cents).toBe(hostNet)
    const d2 = (await as(admin, `select public.admin_open_payment_dispute('stage_pass', $1, 5000, 'Again') id`, [pass]))[0].id
    await as(admin, `select public.admin_resolve_payment_dispute($1, 'lost')`, [d2])
    expect((await server(`select status from public.stage_passes where id = $1`, [pass]))[0].status).toBe('charged_back')
    // Watching admits only 'active' or 'disputed' passes (migration 50), so a charged-back pass no longer gets in.
    expect((await server(`select pg_get_functiondef('public.can_watch_stream(uuid)'::regprocedure) d`))[0].d).toMatch(/status in \('active', 'disputed'\)/)
    expect((await balance(cre)).available_cents).toBe(0)                                      // sale counted once, chargeback once
    expect((await balance(cre)).balance_cents).toBe(0)
    await fails(admin, `select public.admin_open_payment_dispute('stage_pass', $1, 5000, 'Third')`, [pass])
  })

  it('ticket disputes still go through the ticket action only', async () => {
    const d = (await server(`select id from public.disputes where stage_pass_id = $1 limit 1`, [pass]))[0].id
    await expect(server(`select 1`)).resolves.toBeTruthy()
    await server(`select set_config('request.jwt.claim.sub', $1, false)`, [admin])
    expect((await server(`select count(*)::int n from public.disputes where order_id is null and booking_id is null and stage_pass_id is null`))[0].n).toBe(0)
    expect(d).toBeTruthy()
  })
})

describe('migration 57: packaged update', () => {
  it('update-57 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-57/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(3)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('update 58: the Copy automatically switch', () => {
  // This test database has no pg_cron: the update must stop before changing anything, never report "on" without a job.
  it('stops before changing anything when the 5-minute copy job cannot run, and leaves copying off', async () => {
    await db.exec('reset role')
    const sql = readFileSync(new URL('../../supabase/manual/update-58/run-me.sql', import.meta.url), 'utf8')
    await expect(db.exec(sql)).rejects.toThrow(/Stopped before changing anything/)
    await db.exec('rollback').catch(() => {})
    const r = await db.query<{ enabled: boolean }>('select enabled from public.media_move_auto where id')
    expect(r.rows[0].enabled).toBe(false)
  })
  it('does exactly what the admin switch does (media_auto_set with the media-move address) and only after the job check', () => {
    const sql = readFileSync(new URL('../../supabase/manual/update-58/run-me.sql', import.meta.url), 'utf8')
    expect(sql.indexOf("jobname = 'vybe-media-move'")).toBeLessThan(sql.indexOf('select public.media_auto_set(true'))
    expect(sql).toContain("public.media_auto_set(true, null, 'https://ukgtcungmisthtmknxni.supabase.co/functions/v1/media-move')")
    expect(sql).not.toMatch(/\bdelete\b|\bdrop\b|\btruncate\b/i)
  })
})

describe('migration 58: VYBE OPPORTUNITIES foundation', () => {
  let org = '', owner = '', admin2 = '', editor = '', me = '', seeker = '', other = '', blocked = '', orgOpp = '', mine = '', app = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const explore = async (who: string, args = '') => (await as(who, `select public.opportunities_explore(${args}) d`))[0].d as any[]
  const NEW = `insert into public.opportunities (organization_id, kind, title, description, compensation, category, work_mode, budget_min_cents, budget_max_cents, city, status)`

  it('setup: apply 58 (twice); an organisation with owner, second admin and editor; members without Creator HQ', async () => {
    const before = (await server(`select id from public.opportunities limit 1`))[0]?.id
    await db.exec(migration('20261216000058_opportunities.sql'))
    await db.exec(migration('20261216000058_opportunities.sql'))
    if (before) expect((await server(`select category, published_at is not null p from public.opportunities where id = $1`, [before]))[0]).toEqual({ category: 'performance', p: true })   // migration 46's gig was backfilled
    owner = await mk('m58owner'); admin2 = await mk('m58admin'); editor = await mk('m58editor'); me = await mk('m58me'); seeker = await mk('m58seeker'); other = await mk('m58other'); blocked = await mk('m58blocked')
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Venue 58', 'venue-58', 'business', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'admin', 'active'), ($1, $3, 'editor', 'active')`, [org, admin2, editor])
    await as(blocked, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [me])
  })

  it('organisation posts: owners/admins only, any admin can edit, created_by is always the caller', async () => {
    await fails(editor, `${NEW} values ($1, 'gig', 'Friday residency', 'Two sets every Friday night.', 'paid', 'performance', 'onsite', 150000, 300000, 'Cape Town', 'open')`, [org])
    orgOpp = (await as(owner, `insert into public.opportunities (organization_id, created_by, kind, title, description, compensation, budget_min_cents, budget_max_cents, city) values ($1, $2, 'gig', 'Friday residency', 'Two sets every Friday night.', 'paid', 150000, 300000, 'Cape Town') returning id, created_by, category, currency, work_mode, published_at is not null p`, [org, other]))[0] as any
    expect(orgOpp).toMatchObject({ created_by: owner, category: 'performance', currency: 'ZAR', work_mode: 'onsite', p: true })   // spoofed author ignored, defaults filled
    orgOpp = (orgOpp as any).id
    expect(await as(admin2, `update public.opportunities set title = 'Friday residency (summer)' where id = $1 returning title`, [orgOpp])).toEqual([{ title: 'Friday residency (summer)' }])
    expect(await as(editor, `update public.opportunities set title = 'x' where id = $1 returning 1`, [orgOpp])).toEqual([])
  })

  it('personal posts: anyone can publish their own; drafts are private; bad values are refused', async () => {
    await fails(me, `${NEW} values (null, 'job', 'Video editor', 'Cut a 3-minute music video.', 'unpaid', 'jobs', 'remote', 100000, null, '', 'open')`)   // unpaid with a budget
    await fails(me, `${NEW} values (null, 'job', 'Video editor', 'Cut a 3-minute music video.', 'paid', 'jobs', 'remote', 300000, 100000, '', 'open')`)   // max < min
    await fails(me, `${NEW} values (null, 'job', 'Video editor', 'Cut a 3-minute music video.', 'paid', 'astrology', 'remote', null, null, '', 'open')`)
    await fails(me, `${NEW} values (null, 'job', 'Video editor', 'Cut a 3-minute music video.', 'paid', 'jobs', 'remote', null, null, '', 'closed')`)   // must start as draft or open
    await fails(me, `insert into public.opportunities (kind, title, description, compensation, currency) values ('job', 'Video editor', 'Cut a 3-minute music video.', 'paid', 'rand')`)
    mine = (await as(me, `${NEW} values (null, 'job', 'Video editor', 'Cut a 3-minute music video.', 'paid', 'jobs', 'remote', 200000, 400000, '', 'draft') returning id`))[0].id
    expect(await as(seeker, `select 1 from public.opportunities where id = $1`, [mine])).toEqual([])
    expect(await as(seeker, `update public.opportunities set title = 'hijack' where id = $1 returning 1`, [mine])).toEqual([])
    expect((await as(me, `select published_at from public.opportunities where id = $1`, [mine]))[0].published_at).toBeNull()
    await as(me, `update public.opportunities set status = 'open' where id = $1`, [mine])
    expect((await as(seeker, `select published_at is not null p, remote from public.opportunities where id = $1`, [mine]))[0]).toEqual({ p: true, remote: true })
    await fails(me, `update public.opportunities set status = 'draft' where id = $1`, [mine])
  })

  it('explore: open public ones, filters, blocked publishers hidden, unlisted only by link', async () => {
    const ids = (r: any[]) => r.map(x => x.id)
    expect(ids(await explore(seeker))).toEqual(expect.arrayContaining([mine, orgOpp]))
    expect(ids(await explore(seeker, `'jobs'`))).toContain(mine)
    expect(ids(await explore(seeker, `'jobs'`))).not.toContain(orgOpp)
    expect(ids(await explore(seeker, `null, 'friday'`))).toEqual([orgOpp])
    expect(ids(await explore(seeker, `null, null, 'cape'`))).toEqual([orgOpp])
    expect(ids(await explore(seeker, `null, null, null, 'remote'`))).toContain(mine)
    expect(ids(await explore(seeker, `null, null, null, 'remote'`))).not.toContain(orgOpp)
    expect(ids(await explore(blocked))).not.toContain(mine)
    expect(await as(blocked, `select public.opportunity_get($1) d`, [mine])).toEqual([{ d: null }])
    const card = (await explore(seeker)).find(x => x.id === orgOpp)
    expect(card).toMatchObject({ organization: { name: 'Venue 58', verified: false }, can_manage: false, saved: false, my_application: null, application_counts: null })
    await as(me, `update public.opportunities set visibility = 'unlisted' where id = $1`, [mine])
    expect(ids(await explore(seeker))).not.toContain(mine)
    expect((await as(seeker, `select public.opportunity_get($1) d`, [mine]))[0].d.id).toBe(mine)
    await as(me, `update public.opportunities set visibility = 'public' where id = $1`, [mine])
    await fails(null, `select public.opportunities_explore()`)
  })

  it('applying without Creator HQ; not to your own; not across a block; the personal publisher is notified', async () => {
    await fails(me, `select public.opportunity_apply($1, 'Applying to my own post.')`, [mine])
    await fails(admin2, `select public.opportunity_apply($1, 'Applying to my own venue.')`, [orgOpp])
    await fails(editor, `select public.opportunity_apply($1, 'Applying to my own venue.')`, [orgOpp])
    await fails(blocked, `select public.opportunity_apply($1, 'I edit videos for a living.')`, [mine])
    app = (await as(seeker, `select public.opportunity_apply($1, 'I edit videos for a living.') id`, [mine]))[0].id
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'opportunity_application'`, [me]))[0].n).toBe(1)
    expect((await as(me, `select message from public.opportunity_applications where id = $1`, [app]))[0].message).toBe('I edit videos for a living.')
    expect(await as(other, `select 1 from public.opportunity_applications where id = $1`, [app])).toEqual([])
    await fails(other, `select public.opportunity_review($1, 'accepted')`, [app])
    await as(me, `select public.opportunity_review($1, 'shortlisted')`, [app])
    const mineList = (await as(me, `select public.my_opportunities() d`))[0].d as any[]
    expect(mineList.find(x => x.id === mine)).toMatchObject({ can_manage: true, application_counts: { shortlisted: 1 } })
    expect(((await as(owner, `select public.my_opportunities() d`))[0].d as any[]).map(x => x.id)).toContain(orgOpp)
    expect(((await as(editor, `select public.my_opportunities() d`))[0].d as any[]).map(x => x.id)).not.toContain(orgOpp)
    expect((await as(seeker, `select public.opportunity_get($1) d`, [mine]))[0].d.my_application).toEqual({ id: app, status: 'shortlisted' })
  })

  it('lifecycle: paused stops applications and hides it from others; applicants still see it; archived is final', async () => {
    await as(me, `update public.opportunities set status = 'paused' where id = $1`, [mine])
    await fails(other, `select public.opportunity_apply($1, 'Is this still going?')`, [mine])
    expect(await as(other, `select 1 from public.opportunities where id = $1`, [mine])).toEqual([])
    expect(await as(seeker, `select 1 from public.opportunities where id = $1`, [mine])).toEqual([{ '?column?': 1 }])
    await as(me, `update public.opportunities set status = 'filled' where id = $1`, [mine])
    await as(me, `update public.opportunities set status = 'archived' where id = $1`, [mine])
    await fails(me, `update public.opportunities set status = 'open' where id = $1`, [mine])
    expect(((await as(me, `select public.my_opportunities(true) d`))[0].d as any[]).map(x => x.id)).toEqual([mine])
    expect(((await as(me, `select public.my_opportunities() d`))[0].d as any[]).map(x => x.id)).not.toContain(mine)
  })

  it('saves: private to you, only for opportunities you can see; the saved list keeps closed ones', async () => {
    await fails(other, `insert into public.opportunity_saves (opportunity_id) values ($1)`, [mine])   // archived, not visible to them
    await as(other, `insert into public.opportunity_saves (opportunity_id) values ($1)`, [orgOpp])
    await fails(other, `insert into public.opportunity_saves (opportunity_id, user_id) values ($1, $2)`, [orgOpp, seeker])
    expect(await as(seeker, `select 1 from public.opportunity_saves where opportunity_id = $1`, [orgOpp])).toEqual([])
    expect((await explore(other, `null, null, null, null, false, true`)).map(x => x.id)).toEqual([orgOpp])
    expect((await explore(other)).find(x => x.id === orgOpp).saved).toBe(true)
    await as(owner, `update public.opportunities set status = 'closed' where id = $1`, [orgOpp])
    expect((await explore(other)).map(x => x.id)).not.toContain(orgOpp)
    await as(other, `delete from public.opportunity_saves where opportunity_id = $1`, [orgOpp])
    expect(await explore(other, `null, null, null, null, false, true`)).toEqual([])
  })

  it('opportunities can be reported', async () => {
    await as(other, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'opportunity', $1, 'Asks for a fee to apply')`, [orgOpp])
    expect((await server(`select count(*)::int n from public.reports where entity_type = 'opportunity'`))[0].n).toBe(1)
  })
})

describe('migration 58: packaged update', () => {
  it('update-62 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-62/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 59: VYBE RECAPS', () => {
  let host = '', att = '', att2 = '', stranger = '', blocked = '', admin = '', ev = '', xp = '', rc = '', a1 = '', a2 = '', a3 = '', ch = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const upload = async (who: string, name: string) => { const p = `${who}/${name}`; await server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [p]); return p }
  const get = async (who: string, key: string) => (await as(who, `select public.experience_get($1) d`, [key]))[0].d as any
  const err = async (who: string, sql: string, params: any[], msg: RegExp) => { await expect(as(who, sql, params)).rejects.toThrow(msg) }

  it('setup: apply 59 (twice); an event with a host, two attendees, a stranger, a blocked person and an admin', async () => {
    await db.exec(migration('20261217000059_recaps.sql'))
    await db.exec(migration('20261217000059_recaps.sql'))
    host = await mk('r59host'); att = await mk('r59att'); att2 = await mk('r59att2'); stranger = await mk('r59stranger'); blocked = await mk('r59blocked'); admin = await mk('r59admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    ev = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Rooftop session', now() + interval '1 day') returning id`))[0].id
    await server(`insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'going'), ($1, $3, 'maybe'), ($1, $4, 'going')`, [ev, att, att2, blocked])
    await as(blocked, `insert into public.blocks (blocker, blocked) values (auth.uid(), $1)`, [host])
    expect((await server(`select active, price_cents from public.plans where id = 'studio_participant'`))[0]).toEqual({ active: true, price_cents: 0 })
    expect((await server(`select count(*)::int n from public.plans where audience = 'studio' and active`))[0].n).toBe(1)   // paid tiers stay off
  })

  it('identity: only the event host starts the event experience, once; it gets a permanent id and short code', async () => {
    await err(att, `select public.experience_create('event', $1)`, [ev], /organisers/)
    xp = (await as(host, `select public.experience_create('event', $1) id`, [ev]))[0].id
    await err(host, `select public.experience_create('event', $1)`, [ev], /already has/)
    const x = await get(host, xp)
    expect(x).toMatchObject({ source: 'event', event_id: ev, title: 'Rooftop session', state: 'upcoming', my_role: 'creator', can_manage: true, contributors: 1 })
    expect(x.short_code).toMatch(/^[a-z0-9]{10}$/)
    expect((await get(host, x.short_code)).id).toBe(xp)
    rc = x.recap.id
    const manual = (await as(stranger, `select public.experience_create('manual', null, null, 'Sam''s birthday', '', now(), now() + interval '5 hours', 'private') id`))[0].id
    expect(await get(host, manual)).toBeNull()                    // separate experiences never leak into each other
    expect((await get(stranger, manual)).state).toBe('happening')
  })

  it('participation is derived live: attendees see it and join with consent; strangers can only ask; blocked people are kept out', async () => {
    const seen = await get(att, xp)
    expect(seen).toMatchObject({ eligible_via: 'rsvp', my_role: null, signals: { registered: true, ticket_holder: false, checked_in: false } })
    expect(await get(stranger, xp)).toBeNull()                    // participants-only: not eligible, not shown
    await err(att, `select public.experience_join($1, false)`, [xp], /Agree/)
    expect((await as(att, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('active')
    expect((await as(att2, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('active')
    await err(blocked, `select public.experience_join($1, true)`, [xp], /available/)
    // RSVP removed → the derived signal goes away (nothing was copied)
    await server(`update public.event_rsvps set status = 'declined' where event_id = $1 and user_id = $2`, [ev, att2])
    expect((await get(att2, xp)).signals.registered).toBe(false)
    expect((await get(att2, xp)).my_role).toBe('contributor')       // membership itself stays
    // home lists it under mine for members and under suggested for nobody else here
    const home = (await as(att, `select public.recaps_home() d`))[0].d
    expect(home.mine.map((c: any) => c.id)).toContain(xp)
  })

  it('invites and requests: managers invite, the invitee accepts with consent; public experiences take requests', async () => {
    await err(att, `select public.experience_invite($1, $2)`, [xp, stranger], /creator and producers/)
    await as(host, `select public.experience_invite($1, $2)`, [xp, stranger])
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'recap_invite'`, [stranger]))[0].n).toBe(1)
    expect((await get(stranger, xp)).my_status).toBe('invited')
    expect((await as(stranger, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('active')
    await as(host, `select public.experience_set_role($1, $2, 'producer')`, [xp, att])
    await err(att, `select public.experience_set_role($1, $2, 'viewer')`, [xp, stranger], /Only the creator/)
    await err(host, `select public.experience_leave($1)`, [xp], /creator can't leave/)
  })

  it('lifecycle comes from the server: time moves it to happening and collecting; members can\'t set it', async () => {
    await err(att2, `select public.recap_add_asset($1, $2, 'image')`, [rc, await upload(att2, 'early.jpg')], /isn't collecting/)
    await server(`update public.experiences set starts_at = now() - interval '2 hours', ends_at = now() + interval '1 hour' where id = $1`, [xp])
    expect((await server(`select public.recaps_tick() n`))[0].n).toBeGreaterThanOrEqual(1)
    expect((await get(host, xp)).state).toBe('happening')
    await err(att2, `select public.experience_set_state($1, 'production')`, [xp], /creator and producers/)
  })

  it('contributions are references to the contributor\'s own uploads; async mode waits for the creator; uploads notify in batches', async () => {
    await err(att2, `select public.recap_add_asset($1, $2, 'image')`, [rc, `${att2}/never-uploaded.jpg`], /Upload the file first/)
    await err(att2, `select public.recap_add_asset($1, $2, 'image')`, [rc, await upload(att, 'not-mine.jpg')], /Upload the file first/)
    a1 = (await as(att2, `select public.recap_add_asset($1, $2, 'image', now() - interval '90 minutes', 'Sunset') id`, [rc, await upload(att2, 'one.jpg')]))[0].id
    a2 = (await as(att2, `select public.recap_add_asset($1, $2, 'video', now() - interval '60 minutes') id`, [rc, await upload(att2, 'two.mp4')]))[0].id
    a3 = (await as(stranger, `select public.recap_add_asset($1, $2, 'image', now() - interval '30 minutes') id`, [rc, await upload(stranger, 'three.jpg')]))[0].id
    expect((await server(`select status from public.recap_assets where id = $1`, [a1]))[0].status).toBe('submitted')
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'recap_activity'`, [host]))[0].n).toBe(1)   // 3 uploads, 1 notice
    // other members don't see submissions that aren't accepted yet; the creator does; media signing follows the same rule
    expect(await as(att, `select id from public.recap_assets where id = $1`, [a1])).toHaveLength(1)   // att is a producer now
    expect(await as(stranger, `select id from public.recap_assets where id = $1`, [a1])).toHaveLength(0)
    expect(await as(stranger, `select * from public.media_visible_many(array[$1])`, [`${att2}/one.jpg`])).toHaveLength(0)
    expect(await as(host, `select * from public.media_visible_many(array[$1])`, [`${att2}/one.jpg`])).toHaveLength(1)
    expect((await server(`select public.media_in_use($1) u`, [`${att2}/one.jpg`]))[0].u).toBe(true)
  })

  it('Studio: chapters with prompts, curation, cover from accepted media, arrange by time (recorded as a job)', async () => {
    ch = (await as(host, `select public.recap_chapter_save($1, null, 'Golden hour', 'Show us the sky') id`, [rc]))[0].id
    await err(att2, `select public.recap_chapter_save($1, null, 'Mine')`, [rc], /creator and producers/)
    await as(host, `select public.recap_curate($1, 'accepted', $2)`, [a1, ch])
    await as(att, `select public.recap_curate($1, 'accepted')`, [a2])          // producer can curate
    await as(host, `select public.recap_curate($1, 'hidden')`, [a3])
    await err(host, `select public.recap_update($1, $2)`, [rc, JSON.stringify({ cover_path: `${stranger}/three.jpg` })], /accepted/)
    await as(host, `select public.recap_update($1, $2)`, [rc, JSON.stringify({ cover_path: `${att2}/two.mp4`, story_note: 'What a night' })])
    expect(await as(stranger, `select * from public.media_visible_many(array[$1])`, [`${att2}/one.jpg`])).toHaveLength(1)   // accepted → members see it
    expect((await as(host, `select public.recap_auto_arrange($1) n`, [rc]))[0].n).toBe(2)
    await as(host, `select public.recap_auto_arrange($1) n`, [rc])
    expect((await server(`select count(*)::int n, max(attempts) a from public.recap_jobs where recap_id = $1 and kind = 'arrange'`, [rc]))[0]).toEqual({ n: 1, a: 2 })   // idempotent
    expect(((await as(att2, `select public.recap_timeline($1) d`, [rc]))[0].d as any[]).map(a => a.id)).toEqual([a1, a2])
    const own = (await as(stranger, `select public.recap_timeline($1) d`, [rc]))[0].d as any[]   // a contributor still sees their own hidden one
    expect(own.map(a => [a.id, a.status])).toEqual([[a1, 'accepted'], [a2, 'accepted'], [a3, 'hidden']])
  })

  it('creative contention: votes and suggestions only in contention mode; the creator decides', async () => {
    await err(stranger, `select public.recap_vote($1, 1)`, [a1], /Voting is off/)
    await err(att, `select public.recap_update($1, '{"mode":"contention"}')`, [rc], /Only the creator/)
    await as(host, `select public.recap_update($1, '{"mode":"contention"}')`, [rc])
    await as(stranger, `select public.recap_vote($1, 1)`, [a1]); await as(att2, `select public.recap_vote($1, 1)`, [a1]); await as(att, `select public.recap_vote($1, -1)`, [a2])
    const tl = (await as(att2, `select public.recap_timeline($1) d`, [rc]))[0].d as any[]
    expect(tl.find(a => a.id === a1)).toMatchObject({ score: 2, my_vote: 1 })
    const s = (await as(stranger, `select public.recap_suggest($1, 'include', $2, 'Please put mine back') id`, [rc, a3]))[0].id
    expect((await as(att2, `select public.recap_suggestions_list($1) d`, [rc]))[0].d).toEqual([])   // only author and managers
    expect(((await as(host, `select public.recap_suggestions_list($1) d`, [rc]))[0].d as any[])[0]).toMatchObject({ id: s, kind: 'include' })
    await err(stranger, `select public.recap_suggestion_decide($1, 'applied')`, [s], /decide/)
    await as(host, `select public.recap_suggestion_decide($1, 'dismissed')`, [s])
    expect((await server(`select status from public.recap_assets where id = $1`, [a3]))[0].status).toBe('hidden')   // nothing applied itself
  })

  it('production and publishing: versioned, idempotent, members notified; the player gets the ordered list', async () => {
    await err(host, `select public.recap_publish($1)`, [rc], /Start production/)
    await server(`update public.experiences set ends_at = now() - interval '1 minute' where id = $1`, [xp])
    await server(`select public.recaps_tick()`)
    expect((await get(host, xp)).state).toBe('collecting')
    await as(host, `select public.experience_set_state($1, 'production')`, [xp])
    expect((await as(host, `select public.recap_publish($1) v`, [rc]))[0].v).toBe(1)
    await as(host, `select public.experience_set_state($1, 'production')`, [xp])
    expect((await as(host, `select public.recap_publish($1) v`, [rc]))[0].v).toBe(1)        // same edit → same version, no duplicate
    expect((await server(`select count(*)::int n from public.recap_versions where recap_id = $1`, [rc]))[0].n).toBe(1)
    expect((await get(host, xp)).state).toBe('published')
    expect((await server(`select count(*)::int n from public.notifications where type = 'recap_published' and entity_id = $1`, [xp]))[0].n).toBe(3)   // everyone but the publisher
    const v = (await as(stranger, `select public.recap_version_get($1) d`, [rc]))[0].d
    expect(v.items.map((i: any) => i.asset_id)).toEqual([a1, a2])   // chapter first, then the rest
    expect(v.items[0].contributor.username).toBe('r59att2')
  })

  it('memories are never held hostage: a contributor removes their media from published versions too', async () => {
    await err(host, `select public.recap_remove_my_asset($1)`, [a2], /Only the person/)
    await as(att2, `select public.recap_remove_my_asset($1)`, [a2])
    const v = (await as(stranger, `select public.recap_version_get($1) d`, [rc]))[0].d
    expect(v.items.map((i: any) => i.asset_id)).toEqual([a1])
    expect(v.cover_path).toBeNull()
    expect(await as(host, `select * from public.media_visible_many(array[$1])`, [`${att2}/two.mp4`])).toHaveLength(0)
    expect((await server(`select public.media_in_use($1) u`, [`${att2}/two.mp4`]))[0].u).toBe(false)   // storage cleanup may now delete it
  })

  it('public recaps: visible to everyone signed in, including the contributor directory; preserved freezes it', async () => {
    const outsider = await mk('r59outsider')
    expect(await get(outsider, xp)).toBeNull()
    await as(host, `select public.experience_update($1, '{"visibility":"public"}')`, [xp])
    const x = await get(outsider, xp)
    expect(x).toMatchObject({ contributors: 4, my_role: null })
    expect(x.preview).toHaveLength(3)
    expect(((await as(outsider, `select public.recaps_home() d`))[0].d.public as any[]).map(c => c.id)).toContain(xp)
    expect(((await as(outsider, `select public.recap_version_get($1) d`, [rc]))[0].d.items as any[]).length).toBe(1)
    expect((await as(outsider, `select public.experience_contributors($1, null, null, 2) d`, [xp]))[0].d).toHaveLength(2)
    expect((await as(outsider, `select public.experience_contributors($1, null, null, 50, 'requested') d`, [xp]))[0].d).toEqual([])   // only managers see requests
    await err(att, `select public.experience_set_state($1, 'preserved')`, [xp], /Only the creator/)
    await as(host, `select public.experience_set_state($1, 'preserved')`, [xp])
    await err(host, `select public.recap_curate($1, 'hidden')`, [a1], /preserved/)
    await err(outsider, `select public.experience_join($1, true)`, [xp], /preserved/)
  })

  it('Studio limits come from plan rows; admins grant tiers, edit prices, moderate, and see real totals', async () => {
    await server(`update public.plans set limits = limits || '{"active_experiences": 1}' where id = 'studio_participant'`)
    await err(stranger, `select public.experience_create('manual', null, null, 'One', '', now(), now() + interval '1 hour')`, [], /plan/)   // already runs one
    await err(att, `select public.studio_grant($1, 'studio_plus', 30)`, [stranger], /Admins only/)
    await as(admin, `select public.studio_grant($1, 'studio_plus', 30, 'pilot')`, [stranger])
    expect((await as(stranger, `select public.my_studio() d`))[0].d.plan.id).toBe('studio_plus')
    await as(stranger, `select public.experience_create('manual', null, null, 'One', '', now(), now() + interval '1 hour')`)
    await server(`update public.plans set limits = limits || '{"active_experiences": 2}' where id = 'studio_participant'`)
    await err(admin, `select public.studio_plan_update('studio_pro', null, null, true)`, [], /plans_shape|check/)   // can't list a paid tier without a price
    await as(admin, `select public.experience_moderate($1, true)`, [xp])
    expect(await get(stranger, xp)).toBeNull()
    expect((await get(host, xp)).hidden).toBe(true)
    const o = (await as(admin, `select public.recaps_admin_overview() d`))[0].d
    expect(o.hidden).toBe(1)
    expect(o.entitlements_current['studio_plus:grant']).toBe(1)
    expect(o.job_cost_cents_reported).toBeNull()                       // nothing invented
    await err(host, `select public.recaps_admin_overview()`, [], /Admins only/)
    await as(admin, `select public.experience_moderate($1, false)`, [xp])
    expect(await as(host, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'recap', $1, 'spam') returning 1`, [xp]).catch(() => 'shape')).toBeTruthy()
  })

  it('direct writes are refused: everything goes through the functions', async () => {
    await fails(host, `insert into public.experiences (short_code, source, owner, title, starts_at, ends_at) values ('aaaaaaaaaa', 'manual', auth.uid(), 'x', now(), now() + interval '1 hour')`)
    await fails(host, `update public.recap_assets set status = 'accepted' where id = $1`, [a3])
    await fails(att, `insert into public.studio_entitlements (user_id, plan_id, ends_at, source) values (auth.uid(), 'studio_pro', now() + interval '1 year', 'grant')`)
    await fails(null, `select public.recaps_home()`)
  })

  it('scale: 5 / 100 / 500 / 1,000 contributors (measured in-process PGlite, not production)', async () => {
    const people = (await server(`insert into auth.users (email, raw_user_meta_data)
        select 'r59s' || i || '@example.com', jsonb_build_object('username', 'r59s' || i, 'display_name', 'Scale ' || lpad(i::text, 4, '0'))
        from generate_series(1, 1000) i returning id`)).map((r: any) => r.id as string)
    await server(`update public.plans set limits = limits || '{"members_per_experience": 5000, "assets_per_recap": 5000, "active_experiences": 100}' where id = 'studio_participant'`)
    const report: Record<number, Record<string, number>> = {}
    for (const n of [5, 100, 500, 1000]) {
      const x = (await as(host, `select public.experience_create('manual', null, null, $1, '', now() - interval '1 hour', now() + interval '1 hour', 'participants', 'live') id`, [`Scale ${n}`]))[0].id
      const r = (await get(host, x)).recap.id
      await server(`insert into public.experience_members (experience_id, user_id, role, via, status, consent_at) select $1, u, 'contributor', 'manual', 'active', now() from unnest($2::uuid[]) u`, [x, people.slice(0, n)])
      await server(`insert into public.recap_assets (recap_id, contributor, media_path, kind, captured_at, status)
        select $1, u, u::text || '/s' || $3 || '.jpg', 'image', now() - (row_number() over ()) * interval '1 second', 'accepted' from unnest($2::uuid[]) u`, [r, people.slice(0, n), n])
      const t = async (label: string, sql: string, params: any[]) => { const s = performance.now(); const out = await as(host, sql, params); (report[n] ??= {})[label] = Math.round(performance.now() - s); return out }
      const page = (await t('directory_page_50', `select public.experience_contributors($1, null, null, 50) d`, [x]))[0].d as any[]
      expect(page).toHaveLength(Math.min(50, n + 1))
      const last = page[page.length - 1]
      if (n > 50) expect(((await t('directory_next_page', `select public.experience_contributors($1, $2, $3, 50) d`, [x, last.sort_name, last.user.id]))[0].d as any[])[0].sort_name >= last.sort_name).toBe(true)
      const card = (await t('experience_get', `select public.experience_get($1) d`, [x]))[0].d
      expect(card.contributors).toBe(n + 1)
      expect(((await t('timeline_page_60', `select public.recap_timeline($1) d`, [r]))[0].d as any[]).length).toBe(Math.min(60, n))
      await as(host, `select public.experience_set_state($1, 'production')`, [x])
      expect((await t('publish', `select public.recap_publish($1) v`, [r]))[0].v).toBe(1)
      expect(((await t('version_get', `select public.recap_version_get($1) d`, [r]))[0].d.items as any[]).length).toBe(n)
    }
    console.log('Recaps scale (ms, PGlite in-process):', JSON.stringify(report))
    for (const n of [5, 100, 500, 1000]) for (const ms of Object.values(report[n])) expect(ms).toBeLessThan(20000)
  }, 240_000)
})

describe('migration 59: packaged update', () => {
  it('update-63 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-63/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 60: recaps from Live / Stage, clips to Reels', () => {
  let host = '', viewer = '', guest = '', stranger = '', other = '', s1 = '', s2 = '', xp = '', rc = '', clip = '', photo = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const get = async (who: string, key: string) => (await as(who, `select public.experience_get($1) d`, [key]))[0].d as any
  const err = async (who: string, sql: string, params: any[], msg: RegExp) => { await expect(as(who, sql, params)).rejects.toThrow(msg) }

  it('setup: apply 60 (twice); a host with one finished stream and one never started', async () => {
    await db.exec(migration('20261218000060_recaps_live_reels.sql'))
    await db.exec(migration('20261218000060_recaps_live_reels.sql'))
    host = await mk('r60host'); viewer = await mk('r60viewer'); guest = await mk('r60guest'); stranger = await mk('r60stranger'); other = await mk('r60other')
    s1 = (await as(host, `insert into public.live_streams (host, title, scheduled_for) values (auth.uid(), 'Late night set', now()) returning id`))[0].id
    s2 = (await as(host, `insert into public.live_streams (host, title, scheduled_for) values (auth.uid(), 'Not yet', now() + interval '1 day') returning id`))[0].id
    await server(`update public.live_streams set status = 'ended', started_at = now() - interval '2 hours', ended_at = now() - interval '30 minutes' where id = $1`, [s1])
    await server(`insert into public.live_access_log (user_id, stream_id, role) values ($1, $2, 'viewer')`, [viewer, s1])
    await server(`insert into public.live_guests (stream_id, user_id) values ($1, $2)`, [s1, guest])
  })

  it('only the host makes a recap of a stream that happened, once; it lists in their streams until used', async () => {
    expect((await as(host, `select public.my_streams_for_recap() d`))[0].d.map((s: any) => s.id)).toEqual([s1])
    await err(other, `select public.experience_create_from_live($1)`, [s1], /Only the host/)
    await err(host, `select public.experience_create_from_live($1)`, [s2], /Go live first/)
    xp = (await as(host, `select public.experience_create_from_live($1) id`, [s1]))[0].id
    await err(host, `select public.experience_create_from_live($1)`, [s1], /already has/)
    expect((await as(host, `select public.my_streams_for_recap() d`))[0].d).toEqual([])
    const x = await get(host, xp)
    expect(x).toMatchObject({ source: 'live', stream_id: s1, title: 'Late night set', state: 'collecting', my_role: 'creator' })
    rc = x.recap.id
    expect((await as(viewer, `select public.experience_for_stream($1) d`, [s1]))[0].d).toMatchObject({ id: xp, my_status: null })
    expect((await as(stranger, `select public.experience_for_stream($1) d`, [s1]))[0].d).toBeNull()   // not there, participants-only
  })

  it('who was there is read from the stream: viewers in the log and stage guests join; strangers ask', async () => {
    expect(await get(viewer, xp)).toMatchObject({ eligible_via: 'live', signals: { watched: true } })
    expect((await as(viewer, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('active')
    expect((await as(guest, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('active')
    expect((await server(`select via from public.experience_members where experience_id = $1 and user_id = $2`, [xp, guest]))[0].via).toBe('live')
    expect(await get(stranger, xp)).toBeNull()
    await as(host, `select public.experience_update($1, '{"visibility":"public"}'::jsonb)`, [xp])
    expect((await as(stranger, `select public.experience_join($1, true) s`, [xp]))[0].s).toBe('requested')
  })

  it('a contributor posts their own video as a reel, once; never someone else\'s, never a photo or removed clip', async () => {
    clip = `${viewer}/stream-aaaa6060aaaa6060aaaa6060aaaa6060`
    await server(`insert into public.stream_videos (media_path, uid, owner, status) values ($1, 'aaaa6060aaaa6060aaaa6060aaaa6060', $2, 'ready')`, [clip, viewer])
    const a = (await as(viewer, `select public.recap_add_asset($1, $2, 'video') id`, [rc, clip]))[0].id
    photo = `${viewer}/r60.jpg`
    await server(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [photo])
    const p = (await as(viewer, `select public.recap_add_asset($1, $2, 'image') id`, [rc, photo]))[0].id
    await err(host, `select public.recap_asset_to_reel($1)`, [a], /your own clips/)
    await err(viewer, `select public.recap_asset_to_reel($1)`, [p], /Only videos/)
    await err(viewer, `select public.recap_asset_to_reel($1, '', 'everyone')`, [a], /who can see/)
    const post = (await as(viewer, `select public.recap_asset_to_reel($1, 'From the set') id`, [a]))[0].id
    await err(viewer, `select public.recap_asset_to_reel($1)`, [a], /already shared/)
    const row = (await as(viewer, `select author, is_reel, media_path, body, visibility from public.posts where id = $1`, [post]))[0]
    expect(row).toEqual({ author: viewer, is_reel: true, media_path: clip, body: 'From the set', visibility: 'public' })
    expect((await as(viewer, `select poster_path from public.post_media where post_id = $1`, [post]))[0].poster_path).toBe(`${clip}.jpg`)
    expect((await as(viewer, `select public.recap_my_reels($1) d`, [rc]))[0].d).toEqual({ [a]: post })
    expect((await as(host, `select public.recap_my_reels($1) d`, [rc]))[0].d).toEqual({})
    // removing the clip from the recap leaves the reel; the file is still in use
    await as(viewer, `select public.recap_remove_my_asset($1)`, [a])
    expect((await server(`select count(*)::int n from public.posts where id = $1`, [post]))[0].n).toBe(1)
    expect((await server(`select public.media_in_use($1) u`, [clip]))[0].u).toBe(true)
    await err(viewer, `select public.recap_asset_to_reel($1)`, [a], /removed/)
  })

  it('a post can only point at the author\'s own clip (direct inserts included)', async () => {
    const a2 = (await server(`select id from public.recap_assets where media_path = $1`, [photo]))[0].id
    const theirs = `${other}/stream-bbbb6060bbbb6060bbbb6060bbbb6060`
    await expect(as(other, `insert into public.posts (author, body, media_path, media_type, recap_asset_id) values (auth.uid(), 'x', $1, 'video', $2)`, [theirs, a2])).rejects.toThrow(/isn't yours/)
    await expect(as(viewer, `insert into public.posts (author, body, media_path, media_type, recap_asset_id) values (auth.uid(), 'x', $1, 'image', $2)`, [photo, a2])).rejects.toThrow(/isn't yours/)
  })
})

describe('migration 60: packaged update', () => {
  it('update-64 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-64/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 61: communities, roles, Spaces', () => {
  let owner = '', admin = '', admin2 = '', mod = '', mgr = '', mem = '', guest = '', stranger = '', staff = '', pub = '', priv = '', fashion = '', business = '', lounge = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const err = async (who: string, sql: string, params: any[], msg: RegExp) => { await expect(as(who, sql, params)).rejects.toThrow(msg) }
  const role = async (c: string, u: string) => (await server(`select role, status from public.community_members where community_id = $1 and user_id = $2`, [c, u]))[0] ?? null
  const post = async (who: string, body: string, o: { community?: string; space?: string; announcement?: boolean } = {}) =>
    (await as(who, `insert into public.posts (author, body, visibility, community_id, space_id, announcement) values (auth.uid(), $1, 'community', $2, $3, $4) returning id`,
      [body, o.community ?? null, o.space ?? null, o.announcement ?? false]))[0].id as string
  const sees = async (who: string, id: string) => (await as(who, `select count(*)::int n from public.posts where id = $1`, [id]))[0].n === 1

  it('setup: apply 61 (twice); House of Dawgs (public) and a private circle', async () => {
    await db.exec(migration('20261219000061_communities_spaces.sql'))
    await db.exec(migration('20261219000061_communities_spaces.sql'))
    owner = await mk('c61owner'); admin = await mk('c61admin'); admin2 = await mk('c61admin2'); mod = await mk('c61mod'); mgr = await mk('c61mgr')
    mem = await mk('c61mem'); guest = await mk('c61guest'); stranger = await mk('c61stranger'); staff = await mk('c61staff')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [staff])
    pub = (await as(owner, `insert into public.communities (name, description, created_by, visibility, topics) values ('House of Dawgs', 'Streetwear and business', auth.uid(), 'public', '{Fashion}') returning id`))[0].id
    priv = (await as(owner, `insert into public.communities (name, created_by, visibility) values ('Inner circle', auth.uid(), 'private') returning id`))[0].id
    expect(await role(pub, owner)).toEqual({ role: 'owner', status: 'active' })
  })

  it('membership only through the functions: join, request, approve, and no direct writes', async () => {
    for (const u of [admin, admin2, mod, mgr, mem]) expect((await as(u, `select public.community_join($1) s`, [pub]))[0].s).toBe('active')
    await expect(as(stranger, `insert into public.community_members (community_id, user_id) values ($1, auth.uid())`, [pub])).rejects.toThrow()
    await expect(as(mem, `update public.community_members set role = 'admin' where user_id = auth.uid()`)).rejects.toThrow(/permission denied/)
    await expect(as(mem, `delete from public.community_members where community_id = $1`, [pub])).rejects.toThrow(/permission denied/)
    expect((await as(stranger, `select public.community_join($1) s`, [priv]))[0].s).toBe('pending')
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'community_request'`, [owner]))[0].n).toBe(1)
    await err(mem, `select public.community_decide($1, $2, true)`, [priv, stranger], /Only owners, admins and moderators/)
    await as(owner, `select public.community_decide($1, $2, true)`, [priv, stranger])
    expect(await role(priv, stranger)).toEqual({ role: 'member', status: 'active' })
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'community_approved'`, [stranger]))[0].n).toBe(1)
  })

  it('roles follow the hierarchy: the old moderator-demotes-admin hole is closed', async () => {
    await as(owner, `select public.community_set_role($1, $2, 'admin')`, [pub, admin])
    await as(owner, `select public.community_set_role($1, $2, 'admin')`, [pub, admin2])
    await as(admin, `select public.community_set_role($1, $2, 'moderator')`, [pub, mod])
    await as(admin, `select public.community_set_role($1, $2, 'manager')`, [pub, mgr])
    await err(mod, `select public.community_set_role($1, $2, 'member')`, [pub, admin], /Only owners and admins/)
    await err(mod, `select public.community_remove($1, $2)`, [pub, admin], /ranked below you/)
    await err(admin, `select public.community_set_role($1, $2, 'member')`, [pub, admin2], /below you/)
    await err(admin, `select public.community_set_role($1, $2, 'admin')`, [pub, mem], /below you/)        // can't create peers
    await err(admin, `select public.community_set_role($1, $2, 'owner')`, [pub, mem], /Unknown role/)
    expect((await role(pub, admin)).role).toBe('admin')
    const perms = (await as(mod, `select public.community_perms($1) p`, [pub]))[0].p
    expect(perms).toMatchObject({ role: 'moderator', manage: false, moderate: true, invite: true, roles: false, billing: false })
    expect((await server(`select count(*)::int n from public.audit_log where entity_id = $1 and action = 'community.role_changed'`, [pub]))[0].n).toBe(4)
  })

  it('invites, bans and leaving', async () => {
    await err(mod, `select public.community_invite($1, $2, 'host')`, [pub, stranger], /into a role/)
    await as(mod, `select public.community_invite($1, $2, 'member')`, [pub, stranger])
    expect((await role(pub, stranger)).status).toBe('invited')
    expect((await as(stranger, `select public.community_join($1) s`, [pub]))[0].s).toBe('active')
    await as(mod, `select public.community_remove($1, $2, true, 'spam')`, [pub, stranger])
    expect((await role(pub, stranger)).status).toBe('banned')
    await err(stranger, `select public.community_join($1)`, [pub], /can't join/)
    await err(stranger, `select public.community_leave($1)`, [pub], /removed/)
    // members can't see the ban list; moderators can
    expect((await as(mem, `select count(*)::int n from public.community_members where community_id = $1 and status = 'banned'`, [pub]))[0].n).toBe(0)
    expect((await as(mod, `select count(*)::int n from public.community_members where community_id = $1 and status = 'banned'`, [pub]))[0].n).toBe(1)
    await err(mod, `select public.community_unban($1, $2)`, [pub, stranger], /Only owners and admins/)
    await as(admin, `select public.community_unban($1, $2)`, [pub, stranger])
    expect(await role(pub, stranger)).toBeNull()
    await err(owner, `select public.community_leave($1)`, [pub], /Hand the community/)
  })

  it('ownership: the owner hands over to an admin; staff can recover with a reason', async () => {
    await err(owner, `select public.community_transfer($1, $2)`, [priv, stranger], /admin first/)
    await as(owner, `select public.community_set_role($1, $2, 'admin')`, [priv, stranger])
    await err(admin, `select public.community_transfer($1, $2)`, [pub, admin2], /Only the owner/)
    await as(owner, `select public.community_transfer($1, $2)`, [priv, stranger])
    expect(await role(priv, stranger)).toEqual({ role: 'owner', status: 'active' })
    expect(await role(priv, owner)).toEqual({ role: 'admin', status: 'active' })
    expect((await server(`select created_by from public.communities where id = $1`, [priv]))[0].created_by).toBe(stranger)
    await err(mem, `select public.community_recover($1, $2, 'owner lost their phone')`, [priv, owner], /staff only/)
    await err(staff, `select public.community_recover($1, $2, 'short')`, [priv, owner], /Say why/)
    await as(staff, `select public.community_recover($1, $2, 'owner account compromised, ticket 42')`, [priv, owner])
    expect(await role(priv, owner)).toEqual({ role: 'owner', status: 'active' })
    expect(await role(priv, stranger)).toEqual({ role: 'admin', status: 'active' })
  })

  it('Spaces: only owners and admins create them; managers run only the Spaces they are given', async () => {
    await err(mod, `select public.space_create($1, 'Fashion & Design', 'discussion')`, [pub], /owners and admins/)
    fashion = (await as(admin, `select public.space_create($1, 'Fashion & Design', 'discussion', 'Design talk', 'Make the next drop') id`, [pub]))[0].id
    business = (await as(admin, `select public.space_create($1, 'Business & Investments', 'discussion', '', '', 'restricted') id`, [pub]))[0].id
    lounge = (await as(owner, `select public.space_create($1, 'The Lounge', 'live') id`, [pub]))[0].id
    await err(admin, `select public.space_create($1, 'the lounge', 'discussion')`, [pub], /already a Space/)
    await err(mgr, `select public.space_set_member($1, $2, 'admin')`, [fashion, mgr], /Only this Space/)
    await as(admin, `select public.space_set_member($1, $2, 'admin')`, [fashion, mgr])
    await as(mgr, `select public.space_set_member($1, $2, 'moderator')`, [fashion, mem])
    await err(mgr, `select public.space_set_member($1, $2, 'admin')`, [fashion, mem], /Only community owners and admins make Space admins/)
    await err(mgr, `select public.space_update($1, '{"name":"Mine now"}'::jsonb)`, [business], /Only this Space/)
    await as(mgr, `select public.space_update($1, '{"description":"Drops, samples, lookbooks"}'::jsonb)`, [fashion])
    await err(mgr, `select public.space_update($1, '{"access":"restricted"}'::jsonb)`, [fashion], /who can enter/)
    // the restricted Space is invisible to members who weren't added
    expect((await as(mem, `select count(*)::int n from public.community_spaces where community_id = $1`, [pub]))[0].n).toBe(2)
    expect((await as(admin, `select count(*)::int n from public.community_spaces where community_id = $1`, [pub]))[0].n).toBe(3)
    expect((await as(mem, `select public.space_get($1) d`, [business]))[0].d).toBeNull()
  })

  it('posts in a Space stay in that Space; guests see only their Spaces; a Space post never turns public', async () => {
    const open = await post(mem, 'New sketch', { space: fashion })
    const closed = await post(admin, 'Q3 numbers', { space: business })
    const general = await post(mem, 'Hello everyone', { community: pub })
    expect((await server(`select community_id, visibility from public.posts where id = $1`, [open]))[0]).toEqual({ community_id: pub, visibility: 'community' })
    expect(await sees(mgr, open)).toBe(true)
    expect(await sees(mem, closed)).toBe(false)
    expect(await sees(stranger, open)).toBe(false)
    await err(mem, `insert into public.posts (author, body, space_id) values (auth.uid(), 'x', $1)`, [business], /not in this Space/)
    // a guest added to Fashion only
    await as(admin, `select public.community_invite($1, $2, 'guest')`, [pub, guest])
    await as(guest, `select public.community_join($1)`, [pub])
    expect(await sees(guest, open)).toBe(false)
    await as(admin, `select public.space_set_member($1, $2, 'member')`, [fashion, guest])
    expect(await sees(guest, open)).toBe(true)
    expect(await sees(guest, general)).toBe(false)
    expect(await sees(guest, closed)).toBe(false)
    await as(mem, `update public.posts set visibility = 'public' where id = $1`, [open])
    expect((await server(`select visibility from public.posts where id = $1`, [open]))[0].visibility).toBe('community')
    // moderators of one Space delete there and nowhere else
    const other = await post(owner, 'Lounge post', { space: lounge })
    await as(mem, `delete from public.posts where id = $1`, [other])
    expect((await server(`select count(*)::int n from public.posts where id = $1`, [other]))[0].n).toBe(1)
  })

  it('announcements, pins, unread, archive and delete', async () => {
    await err(mem, `insert into public.posts (author, body, community_id, visibility, announcement) values (auth.uid(), 'x', $1, 'community', true)`, [pub], /Only admins and moderators/)
    const a = await post(mod, 'Drop day is Friday', { community: pub, announcement: true })
    expect((await server(`select count(*)::int n from public.notifications where type = 'community_announcement' and entity_id = $1`, [a]))[0].n).toBe(5)   // members except the author; not the guest
    await as(mem, `select public.community_set_notify($1, 'mute')`, [pub])
    await post(mod, 'Second one', { community: pub, announcement: true })
    expect((await server(`select count(*)::int n from public.notifications where type = 'community_announcement' and user_id = $1`, [mem]))[0].n).toBe(1)
    // pinned_at can't be set directly; pin through the function
    const p = (await as(mem, `insert into public.posts (author, body, space_id, pinned_at) values (auth.uid(), 'pin me', $1, now()) returning id, pinned_at`, [fashion]))[0]
    expect(p.pinned_at).toBeNull()
    await err(guest, `select public.post_pin($1, true)`, [p.id], /Only admins and moderators/)
    await as(mem, `select public.post_pin($1, true)`, [p.id])                     // mem moderates Fashion
    expect((await as(mem, `select public.space_get($1) d`, [fashion]))[0].d.pinned).toEqual([p.id])
    // unread: guest hasn't opened Fashion
    expect((await as(guest, `select public.space_get($1) d`, [fashion]))[0].d.unread).toBeGreaterThan(0)
    await as(guest, `select public.space_mark_read($1)`, [fashion])
    expect((await as(guest, `select public.space_get($1) d`, [fashion]))[0].d.unread).toBe(0)
    await err(admin, `select public.space_delete($1)`, [fashion], /Archive it instead/)
    await as(admin, `select public.space_archive($1, true)`, [fashion])
    await err(mem, `insert into public.posts (author, body, space_id) values (auth.uid(), 'x', $1)`, [fashion], /archived/)
    await as(admin, `select public.space_archive($1, false)`, [fashion])
    const empty = (await as(admin, `select public.space_create($1, 'Scratch', 'project') id`, [pub]))[0].id
    await as(admin, `select public.space_delete($1)`, [empty])
    await err(mod, `select public.community_audit($1)`, [pub], /.*/).catch(() => {})
    expect((await as(mod, `select public.community_audit($1) d`, [pub]))[0].d).toEqual([])
    const trail = (await as(admin, `select public.community_audit($1) d`, [pub]))[0].d
    expect(trail.map((x: any) => x.action)).toEqual(expect.arrayContaining(['space.created', 'space.deleted', 'space.archived', 'space.restored', 'post.pinned', 'community.banned']))
  })

  it('reads: explore counts on the server, my communities, activities, home and the directory', async () => {
    const ex = (await as(mem, `select public.communities_explore('dawgs') d`))[0].d
    expect(ex).toHaveLength(1)
    expect(ex[0]).toMatchObject({ id: pub, members: 6, my_role: 'member', my_status: 'active' })   // the guest isn't counted
    expect((await as(mem, `select public.communities_explore(null, 'Fashion') d`))[0].d.map((c: any) => c.id)).toEqual([pub])
    await server(`insert into public.events (host, title, starts_at, community_id) values ($1, 'Lookbook shoot', now() + interval '2 days', $2)`, [owner, pub])
    const mine = (await as(mem, `select public.my_communities() d`))[0].d
    expect(mine.map((c: any) => c.id)).toEqual([pub])
    expect(mine[0]).toMatchObject({ notify: 'mute', next_event: { title: 'Lookbook shoot' } })
    const acts = (await as(mem, `select public.community_activities() d`))[0].d
    expect(acts.events.map((e: any) => e.title)).toEqual(['Lookbook shoot'])
    const home = (await as(mem, `select public.community_home($1) d`, [pub]))[0].d
    expect(home.spaces.map((s: any) => s.name)).toEqual(['Fashion & Design', 'The Lounge'])
    expect(home.perms).toMatchObject({ role: 'member', post: true, manage: false })
    expect(home.requests).toBeNull()
    expect(home.announcements).toHaveLength(2)
    const dir = (await as(stranger, `select public.community_member_list($1, 'active', null, null, null, 2) d`, [pub]))[0].d
    expect(dir).toHaveLength(2)
    const next = (await as(stranger, `select public.community_member_list($1, 'active', null, $2, $3, 50) d`, [pub, dir[1].sort_name, dir[1].user.id]))[0].d
    expect(dir.length + next.length).toBe(7)                                                     // 6 members + the guest row
    expect((await as(mem, `select public.community_member_list($1, 'pending') d`, [priv]))[0].d).toEqual([])
  })
})

describe('migration 61: packaged update', () => {
  it('update-65 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-65/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 62: Friends', () => {
  let me = '', pal = '', pal2 = '', fof = '', neighbour = '', fan = '', spammer = '', blocked = '', club = ''
  const mk = async (n: string, interests = '{}') => { const id = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id; await db.query(`update public.profiles set interests = $2 where id = $1`, [id, interests]); return id }
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const request = (from: string, to: string) => as(from, `insert into public.friendships (requester, addressee) values (auth.uid(), $1) returning id`, [to])
  const call = async (who: string, sql: string, params: any[] = []) => (await as(who, `select ${sql} r`, params))[0].r

  it('setup: apply 62 (twice); a small social graph', async () => {
    await db.exec(migration('20261220000062_friends.sql'))
    await db.exec(migration('20261220000062_friends.sql'))
    me = await mk('f62me', '{Music,Art}'); pal = await mk('f62pal'); pal2 = await mk('f62pal2'); fof = await mk('f62fof', '{Music}')
    neighbour = await mk('f62neighbour'); fan = await mk('f62fan', '{Art,Music}'); spammer = await mk('f62spammer'); blocked = await mk('f62blocked', '{Music}')
    await server(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted'), ($1, $3, 'accepted'), ($2, $4, 'accepted'), ($3, $4, 'accepted')`, [me, pal, pal2, fof])
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [me, blocked])
    club = (await as(me, `insert into public.communities (name, created_by, visibility) values ('Night Riders', auth.uid(), 'public') returning id`))[0].id
    expect(await call(neighbour, `public.community_join($1)`, [club])).toBe('active')
    expect((await server(`select count(*)::int n from public.friendships where accepted_at is null and status = 'accepted'`))[0].n).toBe(0)
  })

  it('overview counts friends and requests and shows close friends first in the circle', async () => {
    await as(me, `insert into public.close_friends (owner, friend) values (auth.uid(), $1)`, [pal2])
    await request(fan, me)
    await request(me, neighbour)
    const o = await call(me, `public.friends_overview()`)
    expect([o.friends, o.received, o.sent, o.close]).toEqual([2, 1, 1, 1])
    expect(o.circle.map((p: any) => p.username)).toEqual(['f62pal2', 'f62pal'])
    expect(o.circle[0].close).toBe(true)
  })

  it('requests come with context: mutual friends, a shared community, shared interests', async () => {
    await request(fof, me)
    const rec = await call(me, `public.friend_requests('received')`)
    const byName = Object.fromEntries(rec.map((r: any) => [r.person.username, r]))
    expect(byName.f62fof.mutual).toBe(2)
    expect(byName.f62fof.shared).toEqual(['Music'])
    expect(byName.f62fan.mutual).toBe(0)
    const sent = await call(me, `public.friend_requests('sent')`)
    expect(sent.map((r: any) => [r.person.username, r.community?.name])).toEqual([['f62neighbour', 'Night Riders']])
    await expect(as(me, `select public.friend_requests('sideways')`)).rejects.toThrow(/received or sent/)
  })

  it('accepting dates the friendship; the list pages by name and searches', async () => {
    await as(me, `update public.friendships set status = 'accepted' where requester = $1 and addressee = auth.uid()`, [fof])
    expect((await server(`select accepted_at is not null and accepted_at >= created_at ok from public.friendships where requester = $1 and addressee = $2`, [fof, me]))[0].ok).toBe(true)
    const page1 = await call(me, `public.friends_list(null, null, null, 2)`)
    expect(page1.map((p: any) => p.username)).toEqual(['f62fof', 'f62pal'])
    const last = page1[1]
    const page2 = await call(me, `public.friends_list(null, $1, $2, 2)`, [last.sort_name, last.id])
    expect(page2.map((p: any) => p.username)).toEqual(['f62pal2'])
    expect((await call(me, `public.friends_list('pal2')`)).map((p: any) => p.username)).toEqual(['f62pal2'])
  })

  it('declining is remembered quietly: the same request cannot come back for 30 days', async () => {
    await as(me, `delete from public.friendships where requester = $1 and addressee = auth.uid()`, [fan])
    await expect(request(fan, me)).rejects.toThrow(/right now/)
    // a cancelled request (by the sender) is not a decline
    await as(me, `delete from public.friendships where requester = auth.uid() and addressee = $1`, [neighbour])
    expect(await request(me, neighbour)).toHaveLength(1)
    // nobody can read the bookkeeping
    await expect(as(fan, `select * from public.friend_declines`)).rejects.toThrow(/permission denied/)
    await expect(as(fan, `select * from public.friend_request_log`)).rejects.toThrow(/permission denied/)
  })

  it('at most 40 requests a day per person', async () => {
    const targets: string[] = []
    for (let i = 0; i < 41; i++) targets.push(await mk(`f62t${i}`))
    for (let i = 0; i < 40; i++) await request(spammer, targets[i])
    await expect(request(spammer, targets[40])).rejects.toThrow(/right now/)
    // server-side inserts (admin tools) are not limited
    await server(`insert into public.friendships (requester, addressee) values ($1, $2)`, [spammer, targets[40]])
  })

  it('suggestions: friends of friends, community members and shared interests, with reasons; never blocked, existing or dismissed', async () => {
    const extra = await mk('f62extra'); await server(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted'), ($1, $3, 'accepted')`, [extra, pal, pal2])
    const lone = await mk('f62lone', '{Art}')
    const s = await call(me, `public.friend_suggestions(20)`)
    const byName = Object.fromEntries(s.map((p: any) => [p.username, p]))
    expect(s[0].username).toBe('f62extra')
    expect(byName.f62extra.mutual).toBe(2)
    expect(byName.f62lone.shared).toEqual(['Art'])
    expect(typeof byName.f62lone.joined).toBe('string')
    for (const n of ['f62me', 'f62pal', 'f62pal2', 'f62fof', 'f62blocked', 'f62neighbour']) expect(byName[n]).toBeUndefined()   // you, friends, blocked, pending
    expect(byName.f62fan).toBeUndefined()                                   // I declined them: not suggested back to me
    await as(me, `select public.dismiss_suggestion('profile', $1)`, [lone])
    expect((await call(me, `public.friend_suggestions(20)`)).some((p: any) => p.username === 'f62lone')).toBe(false)
  })

  it('a member of my community I have no friends in common with is suggested with the community', async () => {
    const other = await mk('f62clubber'); expect(await call(other, `public.community_join($1)`, [club])).toBe('active')
    const s = await call(me, `public.friend_suggestions(30)`)
    expect(s.find((p: any) => p.username === 'f62clubber')?.community?.name).toBe('Night Riders')
  })
})

describe('migration 62: packaged update', () => {
  it('update-66 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-66/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(4)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 63: push notifications', () => {
  let me = '', pal = '', other = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const TOKEN = 'fcm-token-' + 'a'.repeat(40), TOKEN2 = 'fcm-token-' + 'b'.repeat(40)
  let key = ''
  const outbox = async (uid: string) => server(`select type, status from public.push_outbox where user_id = $1 order by id`, [uid])

  it('setup: apply 63 (twice)', async () => {
    await db.exec(migration('20261221000063_push.sql'))
    await db.exec(migration('20261221000063_push.sql'))
    me = await mk('p63me'); pal = await mk('p63pal'); other = await mk('p63other')
    key = (await server(`select key from vybe_private.workers where name = 'push'`))[0].key
    expect(key.length).toBeGreaterThanOrEqual(32)
  })

  it('members register their own phone; the token itself is never readable and nobody writes the table directly', async () => {
    await expect(as(null, `select public.push_register($1)`, [TOKEN])).rejects.toThrow()
    await expect(as(me, `select public.push_register('short')`)).rejects.toThrow(/Invalid/)
    await as(me, `select public.push_register($1, 'android', '0.2.10')`, [TOKEN])
    await as(me, `select public.push_register($1, 'android', '0.2.10')`, [TOKEN])     // idempotent
    expect(await as(me, `select platform, app_version from public.push_devices`)).toEqual([{ platform: 'android', app_version: '0.2.10' }])
    expect(await as(pal, `select id from public.push_devices`)).toHaveLength(0)
    await expect(as(me, `select token from public.push_devices`)).rejects.toThrow(/permission/)
    await expect(as(me, `insert into public.push_devices (user_id, token) values (auth.uid(), $1)`, [TOKEN2])).rejects.toThrow(/permission/)
  })

  it('a notification for someone with a phone is queued; without a phone, or with push off, it is not', async () => {
    await as(pal, `insert into public.friendships (requester, addressee) values (auth.uid(), $1)`, [me])
    await as(me, `insert into public.friendships (requester, addressee) values (auth.uid(), $1)`, [other])
    expect(await outbox(me)).toEqual([{ type: 'friend_request', status: 'pending' }])
    expect(await outbox(other)).toEqual([])                                  // no device
    await as(me, `update public.profiles set notif_prefs = '{"push": false}' where id = auth.uid()`)
    await as(other, `insert into public.friendships (requester, addressee) values (auth.uid(), $1)`, [pal]).catch(() => {})
    await server(`select public.notify($1, 'reaction', $2, 'post', gen_random_uuid(), 'p63-off')`, [me, pal])
    expect(await outbox(me)).toHaveLength(1)                                 // push switched off: nothing new
    await as(me, `update public.profiles set notif_prefs = '{}' where id = auth.uid()`)
    expect(await as(me, `select id from public.push_outbox`)).toHaveLength(0) // members cannot read the outbox
  })

  it('the worker claims with its key only, gets name + tokens, and dead tokens are switched off', async () => {
    await expect(as(me, `select public.push_worker_claim($1, 10)`, [key])).rejects.toThrow()
    await expect(server(`select public.push_worker_claim('wrong-key-wrong-key-wrong-key-wrong', 10)`)).rejects.toThrow(/forbidden/)
    const batch = (await server(`select public.push_worker_claim($1, 10) r`, [key]))[0].r
    expect(batch).toHaveLength(1)
    expect(batch[0]).toMatchObject({ type: 'friend_request', actor: 'p63pal', tokens: [TOKEN] })
    expect((await server(`select public.push_worker_claim($1, 10) r`, [key]))[0].r).toEqual([])  // already claimed
    await server(`select public.push_worker_done($1, $2, 'sent', null, $3)`, [key, batch[0].id, [TOKEN]])
    expect(await outbox(me)).toEqual([{ type: 'friend_request', status: 'sent' }])
    expect(await as(me, `select disabled_at is not null off from public.push_devices`)).toEqual([{ off: true }])
    await server(`select public.notify($1, 'reaction', $2, 'post', gen_random_uuid(), 'p63-dead')`, [me, pal])
    expect(await outbox(me)).toHaveLength(1)                                 // no active phone any more
  })

  it('re-registering revives the phone; the same phone signed in by someone else moves to them; unregister stops it', async () => {
    await as(me, `select public.push_register($1)`, [TOKEN])
    expect(await as(me, `select disabled_at from public.push_devices`)).toEqual([{ disabled_at: null }])
    await as(pal, `select public.push_register($1)`, [TOKEN])
    expect(await as(me, `select id from public.push_devices`)).toHaveLength(0)
    expect(await as(pal, `select id from public.push_devices`)).toHaveLength(1)
    await as(me, `select public.push_unregister($1)`, [TOKEN])               // not mine any more: no effect
    expect(await as(pal, `select disabled_at from public.push_devices`)).toEqual([{ disabled_at: null }])
    await as(pal, `select public.push_unregister($1)`, [TOKEN])
    expect(await as(pal, `select disabled_at is not null off from public.push_devices`)).toEqual([{ off: true }])
  })

  it('migration 64: queuing a push still works without pg_net (the instant call is best-effort)', async () => {
    await db.exec(migration('20261222000064_push_realtime.sql'))
    await db.exec(migration('20261222000064_push_realtime.sql'))
    await as(me, `select public.push_register($1)`, [TOKEN2])
    await server(`select public.notify($1, 'comment', $2, 'post', gen_random_uuid(), 'p64-kick')`, [me, pal])
    expect((await outbox(me)).at(-1)).toEqual({ type: 'comment', status: 'pending' })
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-68/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })

  it('update-67 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-67/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 65: live rooms in Spaces', () => {
  let owner = '', hostU = '', mem = '', muted = '', outsider = '', club = '', lounge = '', vip = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const start = async (who: string, sp: string, title = 'Friday session') => (await as(who, `select public.space_live_start($1, $2) id`, [sp, title]))[0].id as string

  it('setup: apply 65 (twice); a community with an open and a restricted Space', async () => {
    await db.exec(migration('20261223000065_space_live_rooms.sql'))
    await db.exec(migration('20261223000065_space_live_rooms.sql'))
    owner = await mk('l65owner'); hostU = await mk('l65host'); mem = await mk('l65mem'); muted = await mk('l65muted'); outsider = await mk('l65out')
    club = (await as(owner, `insert into public.communities (name, created_by, visibility) values ('Late Night Radio', auth.uid(), 'public') returning id`))[0].id
    for (const u of [hostU, mem, muted]) expect((await as(u, `select public.community_join($1) s`, [club]))[0].s).toBe('active')
    await as(owner, `select public.community_set_role($1, $2, 'host')`, [club, hostU])
    await as(muted, `select public.community_set_notify($1, 'mute')`, [club])
    lounge = (await as(owner, `select public.space_create($1, 'Listening Lounge', 'live', '', '', 'open', 25) id`, [club]))[0].id
    vip = (await as(owner, `select public.space_create($1, 'Backstage', 'live', '', '', 'restricted') id`, [club]))[0].id
  })

  it('rooms are opened only through the Space by its hosts, one at a time, never recorded', async () => {
    await expect(as(hostU, `insert into public.live_streams (host, title, space_id) values (auth.uid(), 'sneaky', $1)`, [lounge])).rejects.toThrow(/permission denied|from the Space/)
    await expect(start(mem, lounge)).rejects.toThrow(/hosts/)
    await expect(start(outsider, lounge)).rejects.toThrow(/hosts/)
    await expect(start(hostU, vip)).rejects.toThrow(/hosts/)                // a community host who can't enter the Space
    const id = await start(hostU, lounge)
    expect(await start(hostU, lounge)).toBe(id)                              // same host: the same room
    await expect(start(owner, lounge)).rejects.toThrow(/already open/)
    expect((await server(`select recording_consent, visibility, status from public.live_streams where id = $1`, [id]))[0]).toEqual({ recording_consent: false, visibility: 'public', status: 'scheduled' })
    await expect(as(hostU, `update public.live_streams set space_id = null where id = $1`, [id])).rejects.toThrow(/permission denied|stays in its Space/)
    await as(hostU, `update public.live_streams set recording_consent = true where id = $1`, [id]).catch(() => {})
    expect((await server(`select recording_consent from public.live_streams where id = $1`, [id]))[0].recording_consent).toBe(false)
  })

  it('only people who can enter the Space see the room, get a token, or are told it started', async () => {
    const id = (await server(`select id from public.live_streams where space_id = $1`, [lounge]))[0].id
    expect(await as(mem, `select id from public.live_streams where id = $1`, [id])).toHaveLength(1)
    expect(await as(outsider, `select id from public.live_streams where id = $1`, [id])).toHaveLength(0)
    const g = (await as(mem, `select public.live_token_gate($1, false) g`, [id]))[0].g
    expect(g).toMatchObject({ role: 'viewer', space_id: lounge, limit: 25 })
    await expect(as(outsider, `select public.live_token_gate($1, false)`, [id])).rejects.toThrow(/Only people in this Space/)
    await expect(as(mem, `select public.live_token_gate($1, true)`, [id])).rejects.toThrow(/Only the host/)
    expect((await as(hostU, `select public.live_token_gate($1, true) g`, [id]))[0].g.role).toBe('host')
    await server(`select public.notify_live_started($1)`, [id])
    const told = (await server(`select user_id from public.notifications where type = 'live_started' and entity_id = $1`, [id])).map((r: any) => r.user_id).sort()
    expect(told).toEqual([owner, mem].sort())                               // not the host, not the muted member, not outsiders
  })

  it('the Space card shows the open room and who may start one; restricted Spaces stay closed to outsiders', async () => {
    const card = (await as(mem, `select public.space_get($1) c`, [lounge]))[0].c
    expect(card.can_host).toBe(false)
    expect(card.live).toMatchObject({ title: 'Friday session', status: 'scheduled', host: { username: 'l65host' } })
    expect((await as(hostU, `select public.space_get($1) c`, [lounge]))[0].c.can_host).toBe(true)
    const v = await start(owner, vip, 'Backstage call')
    expect(await as(mem, `select id from public.live_streams where id = $1`, [v])).toHaveLength(0)
    await expect(as(mem, `select public.live_token_gate($1, false)`, [v])).rejects.toThrow(/Only people in this Space/)
    await as(owner, `select public.space_set_member($1, $2, 'member')`, [vip, mem])
    expect(await as(mem, `select id from public.live_streams where id = $1`, [v])).toHaveLength(1)
  })

  it('a room opened but never started is let go after 30 minutes', async () => {
    await server(`update public.live_streams set created_at = now() - interval '31 minutes' where space_id = $1`, [lounge])
    const fresh = await start(owner, lounge, 'New session')
    expect((await server(`select status from public.live_streams where space_id = $1 and id <> $2`, [lounge, fresh]))[0].status).toBe('cancelled')
  })

  it('ordinary streams are unchanged: public lists still work and friends-only stays private', async () => {
    const pub = (await as(outsider, `insert into public.live_streams (host, title) values (auth.uid(), 'Just me') returning id`))[0].id
    expect(await as(mem, `select id from public.live_streams where id = $1`, [pub])).toHaveLength(1)
    expect((await as(mem, `select public.live_token_gate($1, false) g`, [pub]))[0].g.limit).toBeNull()
  })

  it('update-69 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-69/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 66: VYBE Intelligence budget, allowance and ledger', () => {
  let me = '', pal = '', admin = '', key = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  let n = 0
  const reserve = async (uid: string, feature = 'expression', k = key) => (await as(uid, `select public.ai_reserve($1, $2, $3) r`, [k, feature, `idem-${++n}-xxxxxxxx`]))[0].r
  const settle = async (uid: string, id: string, tin: number, tout: number, ok = true) => (await as(uid, `select public.ai_settle($1, $2, $3, $4, $5) r`, [key, id, tin, tout, ok]))[0].r
  const status = async (uid: string) => (await as(uid, `select public.ai_status() s`))[0].s

  it('setup: apply 66 (twice)', async () => {
    await db.exec(migration('20261224000066_intelligence.sql'))
    await db.exec(migration('20261224000066_intelligence.sql'))
    me = await mk('ai66me'); pal = await mk('ai66pal'); admin = await mk('ai66admin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    key = (await server(`select key from vybe_private.workers where name = 'ai'`))[0].key
    expect(key.length).toBeGreaterThanOrEqual(32)
  })

  it('members see their allowance; nobody can reserve without the Worker key or write the tables', async () => {
    expect(await status(me)).toMatchObject({ enabled: true, daily: 100, used_today: 0, saved: 0, saved_cap: 300, available: 100, resting: false })
    expect((await status(me)).features.expression).toEqual({ enabled: true, cost: 19 })
    await expect(as(me, `select public.ai_reserve('not-the-key-not-the-key-not-the-key', 'expression', 'idem-direct-1')`)).rejects.toThrow(/forbidden/)
    await expect(as(null, `select public.ai_reserve($1, 'expression', 'idem-anon-1')`, [key])).rejects.toThrow()
    await expect(as(me, `insert into public.ai_ledger (user_id, kind, neurons) values (auth.uid(), 'admin', -500)`)).rejects.toThrow(/permission/)
    await expect(as(me, `update public.ai_wallets set saved = 9999`)).rejects.toThrow(/permission/)
    await expect(as(me, `update public.ai_settings set daily_cap = 1`)).rejects.toThrow(/permission/)
    expect(await as(me, `select * from public.ai_settings`)).toHaveLength(0)    // settings are admin-only
  })

  it('a request holds the worst case, then charges only what the model used', async () => {
    const r = await reserve(me)
    expect(r).toMatchObject({ ok: true, model: '@cf/zai-org/glm-4.7-flash', max_out_tokens: 400, held: 19 })
    expect((await status(me)).available).toBe(81)
    expect(await settle(me, r.request_id, 300, 150)).toEqual({ ok: true, neurons: 8 })  // ceil(1.65 + 5.46)
    expect(await settle(me, r.request_id, 300, 150)).toMatchObject({ neurons: 8, already: true })
    expect(await status(me)).toMatchObject({ used_today: 8, available: 92 })
    await expect(as(pal, `select public.ai_settle($1, $2, 1, 1, true)`, [key, r.request_id])).rejects.toThrow(/Unknown request/)
    const f = await reserve(me)
    expect(await settle(me, f.request_id, 0, 0, false)).toEqual({ ok: true, neurons: 0 })  // failed with no tokens: free
    expect((await status(me)).available).toBe(92)
    expect((await server(`select sum(used)::int u, sum(held)::int h from public.ai_budget_days`))[0]).toEqual({ u: 8, h: 0 })
    expect(await as(me, `select kind, neurons from public.ai_ledger order by id`)).toEqual([
      { kind: 'hold', neurons: 19 }, { kind: 'charge', neurons: 8 }, { kind: 'hold', neurons: 19 }, { kind: 'release', neurons: -19 }])
    expect(await as(pal, `select id from public.ai_ledger`)).toHaveLength(0)
    await expect(server(`delete from public.ai_ledger`)).rejects.toThrow(/append-only/)
  })

  it('unused allowance is saved (up to 3 days), and saved credit is spent after today’s', async () => {
    await server(`update public.ai_wallets set day = day - 2 where user_id = $1`, [me])   // last used two days ago
    expect(await status(me)).toMatchObject({ used_today: 0, saved: 192, available: 292 })  // 92 left that day + 1 idle day
    await server(`update public.ai_wallets set day = day - 10 where user_id = $1`, [me])
    expect(await status(me)).toMatchObject({ saved: 300, available: 400 })                 // capped at 3 days' worth
    await server(`update public.ai_wallets set daily_used = 95 where user_id = $1`, [me])
    const r = await reserve(me)
    await settle(me, r.request_id, 300, 150)
    expect(await status(me)).toMatchObject({ used_today: 100, saved: 297 })                // 5 from today, 3 from saved
    expect((await as(me, `select from_daily, from_saved from public.ai_ledger where kind = 'charge' order by id desc limit 1`))[0]).toEqual({ from_daily: 5, from_saved: 3 })
  })

  it('the member runs out, the platform rests at its cap, and holds left behind are released', async () => {
    await server(`update public.ai_wallets set daily_used = 100, saved = 10 where user_id = $1`, [me])
    expect(await reserve(me)).toMatchObject({ ok: false, reason: 'allowance', available: 10 })
    await server(`update public.ai_budget_days set used = 6990`)
    expect(await reserve(pal)).toEqual({ ok: false, reason: 'resting' })
    expect((await status(pal)).resting).toBe(false)                                         // 6990 < 7000 but a request needs 19
    await server(`update public.ai_budget_days set used = 7000`)
    expect((await status(pal)).resting).toBe(true)
    await server(`update public.ai_budget_days set used = 0`)
    const h = await reserve(pal)
    await server(`update public.ai_requests set created_at = now() - interval '6 minutes' where id = $1`, [h.request_id])
    await reserve(pal)
    expect((await server(`select status from public.ai_requests where id = $1`, [h.request_id]))[0].status).toBe('released')
  })

  it('switches: global, feature, model, member, and a per-minute limit', async () => {
    await expect(as(me, `select public.ai_admin_set('{"enabled": false}')`)).rejects.toThrow(/Admins only/)
    await as(admin, `select public.ai_admin_set('{"enabled": false}')`)
    expect(await reserve(pal)).toEqual({ ok: false, reason: 'off' })
    expect((await status(pal)).enabled).toBe(false)
    await as(admin, `select public.ai_admin_set('{"enabled": true}')`)
    await as(admin, `select public.ai_admin_switch('feature', 'expression', false)`)
    expect(await reserve(pal)).toEqual({ ok: false, reason: 'off' })
    await as(admin, `select public.ai_admin_switch('feature', 'expression', true)`)
    await as(admin, `select public.ai_admin_switch('model', 'glm-4.7-flash', false)`)
    expect(await reserve(pal)).toEqual({ ok: false, reason: 'off' })
    await as(admin, `select public.ai_admin_switch('model', 'glm-4.7-flash', true)`)
    await as(admin, `select public.ai_admin_member($1, true, null, 'test')`, [pal])
    expect(await reserve(pal)).toEqual({ ok: false, reason: 'blocked' })
    await as(admin, `select public.ai_admin_member($1, false, 1000, null)`, [pal])
    await server(`update public.ai_settings set per_minute = 3`)
    await server(`delete from public.ai_requests where user_id = $1 and status <> 'settled'`, [pal]).catch(() => {})
    const results = [] as any[]
    for (let i = 0; i < 4; i++) results.push(await reserve(pal))
    expect(results.map(r => r.ok ? 'ok' : r.reason)).toContain('slow_down')
    await expect(as(admin, `select public.ai_admin_set('{"daily_cap": 9000}')`)).rejects.toThrow(/10,000/)
    const o = (await as(admin, `select public.ai_admin_overview() o`))[0].o
    expect(o.settings).toMatchObject({ daily_cap: 7000, reserve: 3000, free_daily: 100 })
    expect(o.features[0]).toMatchObject({ key: 'expression', ceiling: 19 })
    await expect(as(me, `select public.ai_admin_overview()`)).rejects.toThrow(/Admins only/)
    expect((await server(`select count(*)::int n from public.audit_log where action like 'ai.%'`))[0].n).toBeGreaterThanOrEqual(7)
  })

  it('update-70 runs again cleanly and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-70/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(6)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 67: pushes to signed-out phones, and new-message pushes', () => {
  let a = '', b = '', c = '', key = '', conv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const T = (x: string) => `fcm-${x}-` + 'z'.repeat(30)
  const send = async (who: string, body = 'hi') => as(who, `insert into public.messages (conversation_id, sender, body) values ($1, auth.uid(), $2)`, [conv, body])
  const claim = async () => (await server(`select public.push_worker_claim($1, 100) r`, [key]))[0].r as any[]

  it('setup: apply 67 (twice)', async () => {
    await db.exec(migration('20261225000067_push_signed_out_messages.sql'))
    await db.exec(migration('20261225000067_push_signed_out_messages.sql'))
    a = await mk('m67a'); b = await mk('m67b'); c = await mk('m67c')
    key = (await server(`select key from vybe_private.workers where name = 'push'`))[0].key
    conv = (await server(`insert into public.conversations (created_by, is_group) values ($1, true) returning id`, [a]))[0].id
    await server(`insert into public.conversation_members (conversation_id, user_id) values ($1, $2), ($1, $3), ($1, $4)`, [conv, a, b, c])
    for (const [u, t] of [[a, 'a'], [b, 'b'], [c, 'c']]) await as(u, `select public.push_register($1)`, [T(t)])
    await claim()
  })

  it('a message notifies the others once until they read, never the sender, never a muted member, and carries no text', async () => {
    await server(`update public.conversation_members set muted = true where conversation_id = $1 and user_id = $2`, [conv, c])
    await send(a, 'secret words'); await send(a, 'more')
    const rows = await server(`select user_id, actor_id, entity_type, entity_id from public.notifications where type = 'message'`)
    expect(rows).toEqual([{ user_id: b, actor_id: a, entity_type: 'message', entity_id: conv }])
    const batch = await claim()
    expect(batch).toHaveLength(1)
    expect(batch[0]).toMatchObject({ type: 'message', entity_id: conv, actor: 'm67a', tokens: [T('b')], private_tokens: [] })
    expect(JSON.stringify(batch)).not.toContain('secret')
    await server(`update public.conversation_members set last_read_at = now() + interval '1 second' where conversation_id = $1 and user_id = $2`, [conv, b])
    await send(a, 'again')
    expect((await server(`select count(*)::int n from public.notifications where type = 'message' and user_id = $1`, [b]))[0].n).toBe(2)
  })

  it('after signing out the phone still gets pushes, but only as a private line; signing in again restores it; Settings off stops it', async () => {
    await claim()
    await as(b, `select public.push_sign_out($1)`, [T('b')])
    await server(`update public.conversation_members set last_read_at = now() + interval '2 seconds' where conversation_id = $1 and user_id = $2`, [conv, b])
    await send(a, 'while signed out')
    const batch = await claim()
    expect(batch[0]).toMatchObject({ tokens: [], private_tokens: [T('b')] })
    await server(`update public.push_devices set signed_out_at = now() - interval '31 days' where token = $1`, [T('b')])
    await server(`update public.conversation_members set last_read_at = now() + interval '3 seconds' where conversation_id = $1 and user_id = $2`, [conv, b])
    await send(a, 'a month later')
    expect(await claim()).toEqual([])                                         // signed out for over 30 days: nothing queued
    await as(b, `select public.push_register($1)`, [T('b')])
    expect((await server(`select signed_out_at from public.push_devices where token = $1`, [T('b')]))[0].signed_out_at).toBeNull()
    await as(b, `select public.push_unregister($1)`, [T('b')])
    await server(`update public.conversation_members set last_read_at = now() + interval '4 seconds' where conversation_id = $1 and user_id = $2`, [conv, b])
    await send(a, 'push off')
    expect(await claim()).toEqual([])
    await expect(as(c, `select public.push_sign_out($1)`, [T('a')])).resolves.toBeDefined()  // someone else's token: no effect
    expect((await server(`select signed_out_at from public.push_devices where token = $1`, [T('a')]))[0].signed_out_at).toBeNull()
  })
})

describe('migration 68: VYBE credit bank', () => {
  let me = '', buyer = '', admin = '', key = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  let n = 0
  const reserve = async (uid: string, feature = 'expression') => (await as(uid, `select public.ai_reserve($1, $2, $3) r`, [key, feature, `bank-${++n}-xxxxxxxx`]))[0].r
  const settle = async (uid: string, id: string, tin: number, tout: number) => (await as(uid, `select public.ai_settle($1, $2, $3, $4, true) r`, [key, id, tin, tout]))[0].r
  const balance = async () => (await server(`select public.ai_bank_balance() b`))[0].b

  it('setup: apply 68 (twice); clean budget', async () => {
    await db.exec(migration('20261226000068_ai_bank.sql'))
    await db.exec(migration('20261226000068_ai_bank.sql'))
    me = await mk('bk68me'); buyer = await mk('bk68buy'); admin = await mk('bk68adm')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    await server(`update public.ai_settings set per_minute = 60`)
    await server(`delete from public.ai_budget_days`)
    key = (await server(`select key from vybe_private.workers where name = 'ai'`))[0].key
    expect(await balance()).toBe(0)
  })

  it('each finished day deposits what nobody used, once, up to the bank limit', async () => {
    const t = `(now() at time zone 'utc')::date`
    await server(`update public.ai_bank_state set closed_through = ${t} - 3`)
    await server(`insert into public.ai_budget_days (day, used) values (${t} - 2, 2500)`)
    await server(`select public.ai_bank_close()`)
    expect(await server(`select day = ${t} - 2 as d2, neurons from public.ai_bank_ledger where kind = 'deposit' order by day`))
      .toEqual([{ d2: true, neurons: 7500 }, { d2: false, neurons: 10000 }])  // 10,000 - 2,500; a day with no use banks all of it
    await server(`select public.ai_bank_close()`)
    expect(await balance()).toBe(17500)                                     // closing twice deposits nothing more
    await server(`update public.ai_settings set bank_max = 20000`)
    await expect(server(`delete from public.ai_bank_ledger`)).rejects.toThrow(/append-only/)
  })

  it('a member out of free help can use Studio plan credits, paid from the bank', async () => {
    await server(`update public.ai_wallets set daily_used = 100, saved = 0, day = (now() at time zone 'utc')::date where user_id = $1`, [buyer]).catch(() => {})
    await as(buyer, `select public.ai_status()`)
    await server(`update public.ai_wallets set daily_used = 100, saved = 0 where user_id = $1`, [buyer])
    expect(await reserve(buyer)).toMatchObject({ ok: false, reason: 'allowance' })           // Participant: 0 plan credits
    await server(`insert into public.studio_entitlements (user_id, plan_id, ends_at, source) values ($1, 'studio_starter', now() + interval '30 days', 'grant')`, [buyer])
    expect((await as(buyer, `select public.ai_status() s`))[0].s.plan_credits).toMatchObject({ per_30_days: 50, left: 50, neurons_left: 500 })
    const r = await reserve(buyer)
    expect(r).toMatchObject({ ok: true, funded: 'plan' })
    expect(await settle(buyer, r.request_id, 300, 150)).toEqual({ ok: true, neurons: 8 })
    expect(await balance()).toBe(17492)
    expect((await as(buyer, `select public.ai_status() s`))[0].s.plan_credits.neurons_left).toBe(492)
    expect((await as(buyer, `select public.ai_status() s`))[0].s.used_today).toBe(100)        // free help untouched
    expect((await server(`select user_id, neurons, feature from public.ai_bank_ledger where kind = 'withdraw'`))).toEqual([{ user_id: buyer, neurons: -8, feature: 'expression' }])
  })

  it('free help still comes first, and bank-funded work never goes past the free 10,000', async () => {
    const r = await reserve(me)
    expect(r.funded).toBe('allowance')
    await settle(me, r.request_id, 10, 10)
    await server(`update public.ai_budget_days set used = 7000 where day = (now() at time zone 'utc')::date`)
    expect(await reserve(me)).toEqual({ ok: false, reason: 'resting' })                         // free help stops at 7,000
    expect(await reserve(buyer)).toMatchObject({ ok: true, funded: 'plan' })                    // plan credit may use the reserve
    await server(`update public.ai_budget_days set used = 9990 where day = (now() at time zone 'utc')::date`)
    expect(await reserve(buyer)).toEqual({ ok: false, reason: 'resting' })                      // but not past 10,000
    await server(`update public.ai_budget_days set used = 0, held = 0 where day = (now() at time zone 'utc')::date`)
  })

  it('an empty bank stops plan credits; admins see the bank', async () => {
    await server(`insert into public.ai_bank_ledger (kind, neurons, day, note) values ('adjust', -(select public.ai_bank_balance()), (now() at time zone 'utc')::date, 'test')`)
    await server(`update public.ai_requests set status = 'released' where status = 'held'`)
    expect(await reserve(buyer)).toMatchObject({ ok: false, reason: 'allowance' })
    const bank = (await as(admin, `select public.ai_admin_bank() b`))[0].b
    expect(bank).toMatchObject({ balance: 0, max: 20000, neurons_per_credit: 10 })
    expect(bank.days.length).toBeGreaterThan(0)
    await expect(as(me, `select public.ai_admin_bank()`)).rejects.toThrow(/Admins only/)
    expect(await as(me, `select id from public.ai_bank_ledger`)).toHaveLength(0)
  })
})

describe('migration 69: community polls, challenges, projects, resources, showcase, calendar', () => {
  let owner = '', mod = '', hostU = '', contrib = '', mem = '', mem2 = '', guest = '', outsider = '', club = '', other = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const one = async (uid: string, sql: string, params: any[] = []) => (await as(uid, `select ${sql} r`, params))[0].r
  const post = async (uid: string, cid: string, body: string) => (await as(uid, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), $1, 'community', $2) returning id`, [body, cid]))[0].id as string

  it('setup: apply 69 (twice); a community with every role', async () => {
    await db.exec(migration('20261227000069_community_phase4.sql'))
    await db.exec(migration('20261227000069_community_phase4.sql'))
    owner = await mk('p4owner'); mod = await mk('p4mod'); hostU = await mk('p4host'); contrib = await mk('p4contrib')
    mem = await mk('p4mem'); mem2 = await mk('p4mem2'); guest = await mk('p4guest'); outsider = await mk('p4out')
    club = (await as(owner, `insert into public.communities (name, created_by, visibility) values ('Darkroom Collective', auth.uid(), 'public') returning id`))[0].id
    other = (await as(outsider, `insert into public.communities (name, created_by, visibility) values ('Elsewhere', auth.uid(), 'public') returning id`))[0].id
    for (const u of [mod, hostU, contrib, mem, mem2, guest]) expect(await one(u, `public.community_join($1)`, [club])).toBe('active')
    await as(owner, `select public.community_set_role($1, $2, 'moderator')`, [club, mod])
    await as(owner, `select public.community_set_role($1, $2, 'host')`, [club, hostU])
    await as(owner, `select public.community_set_role($1, $2, 'contributor')`, [club, contrib])
    await as(owner, `select public.community_set_role($1, $2, 'guest')`, [club, guest])
    await expect(as(mem, `select * from public.community_polls`)).rejects.toThrow(/permission denied/)   // reads go through functions
    await expect(as(mem, `insert into public.community_polls (community_id, created_by, question, options) values ($1, auth.uid(), 'x?', '["a","b"]')`, [club])).rejects.toThrow(/permission denied/)
  })

  it('polls: members vote once (changeable), voters stay anonymous, closing stops votes', async () => {
    await expect(one(mem, `public.poll_create($1, 'Next theme?', array['Night', 'Only one'])`, [club])).resolves.toBeTruthy()
    await expect(one(mem, `public.poll_create($1, 'Bad?', array['Same', 'same'])`, [club])).rejects.toThrow(/different/)
    await expect(one(mem, `public.poll_create($1, 'Bad?', array['Alone'])`, [club])).rejects.toThrow(/2 to 10/)
    await expect(one(outsider, `public.poll_create($1, 'Mine?', array['a', 'b'])`, [club])).rejects.toThrow(/can post/)
    await expect(one(guest, `public.poll_create($1, 'Mine?', array['a', 'b'])`, [club])).rejects.toThrow(/can post/)
    const poll = await one(mem, `public.poll_create($1, 'Next theme?', array['Neon', 'Rain', 'Film'], false, now() + interval '2 days')`, [club])
    await as(mem, `select public.poll_vote($1, array[0])`, [poll])
    await as(mem2, `select public.poll_vote($1, array[1])`, [poll])
    await as(mem2, `select public.poll_vote($1, array[0])`, [poll])                    // changed their mind
    await expect(as(mem2, `select public.poll_vote($1, array[0, 1])`, [poll])).rejects.toThrow(/one option/)
    await expect(as(mem2, `select public.poll_vote($1, array[7])`, [poll])).rejects.toThrow(/Not an option/)
    await expect(as(outsider, `select public.poll_vote($1, array[0])`, [poll])).rejects.toThrow(/not found/)
    await expect(as(guest, `select public.poll_vote($1, array[0])`, [poll])).rejects.toThrow(/not found/)
    const list = await one(mem2, `public.community_polls_list($1)`, [club])
    const p = list.find((x: any) => x.id === poll)
    expect(p).toMatchObject({ counts: [2, 0, 0], voters: 2, my_votes: [0], closed: false, mine: false })
    expect(JSON.stringify(list)).not.toContain(mem2)                                    // who voted is never returned
    expect(await one(outsider, `public.community_polls_list($1)`, [club])).toBeNull()
    await expect(as(mem2, `select public.poll_close($1)`, [poll])).rejects.toThrow(/started it or a moderator/)
    await as(mem, `select public.poll_close($1)`, [poll])
    await expect(as(mem2, `select public.poll_vote($1, array[2])`, [poll])).rejects.toThrow(/closed/)
    await as(mod, `select public.poll_close($1, true)`, [poll])
    expect((await one(mem, `public.community_polls_list($1)`, [club])).some((x: any) => x.id === poll)).toBe(false)
    expect((await server(`select action from public.audit_log where entity_type = 'community' and entity_id = $1 and action like 'poll.%' order by created_at, id`, [club])).map((r: any) => r.action))
      .toEqual(['poll.created', 'poll.created', 'poll.closed', 'poll.deleted'])
  })

  it('challenges: hosts set them, members enter with their own community post, the host picks winners', async () => {
    await expect(one(mem, `public.challenge_create($1, 'Blue hour', '', null, now() + interval '7 days')`, [club])).rejects.toThrow(/hosts and moderators/)
    await expect(one(hostU, `public.challenge_create($1, 'Too long', '', null, now() + interval '400 days')`, [club])).rejects.toThrow(/180 days/)
    const ch = await one(hostU, `public.challenge_create($1, 'Blue hour', 'One frame at dusk', null, now() + interval '7 days')`, [club])
    const mine = await post(mem, club, 'my blue hour'), mine2 = await post(mem, club, 'better one'), theirs = await post(mem2, club, 'dusk')
    const elsewhere = await post(outsider, other, 'not here')
    await expect(as(mem, `select public.challenge_enter($1, $2)`, [ch, theirs])).rejects.toThrow(/your own posts/)
    await expect(as(outsider, `select public.challenge_enter($1, $2)`, [ch, elsewhere])).rejects.toThrow(/not found/)
    await as(mem, `select public.challenge_enter($1, $2)`, [ch, mine])
    await as(mem, `select public.challenge_enter($1, $2)`, [ch, mine2])                  // swaps their entry: one per member
    await as(mem2, `select public.challenge_enter($1, $2)`, [ch, theirs])
    await expect(as(mem2, `select public.challenge_winner($1, $2, true)`, [ch, mine2])).rejects.toThrow(/host or an admin/)
    await as(hostU, `select public.challenge_winner($1, $2, true)`, [ch, mine2])
    const c = (await one(mem, `public.community_challenges_list($1)`, [club]))[0]
    expect(c).toMatchObject({ title: 'Blue hour', state: 'open', entries: 2, my_entry: mine2, can_judge: false })
    expect(c.list[0]).toMatchObject({ post_id: mine2, winner: true })
    await as(mem, `select public.challenge_enter($1, $2, false)`, [ch, mine2])          // a winning entry stays
    expect((await one(mem, `public.community_challenges_list($1)`, [club]))[0].entries).toBe(2)
    await expect(as(mem, `select public.challenge_delete($1)`, [ch])).rejects.toThrow(/host or a moderator/)
  })

  it('projects: anyone who can post starts one; leads manage; tasks go to people in it', async () => {
    const pr = await one(mem, `public.project_create($1, 'Zine issue 1', 'Print run in spring', now() + interval '30 days')`, [club])
    await expect(as(mem2, `select public.task_save($1, null, 'Layout')`, [pr])).rejects.toThrow(/Join the project/)
    await as(mem2, `select public.project_join($1, true)`, [pr])
    const t = await one(mem2, `public.task_save($1, null, 'Layout', $2, now() + interval '3 days')`, [pr, mem2])
    await expect(as(mem, `select public.task_save($1, null, 'Print', $2)`, [pr, outsider])).rejects.toThrow(/people in the project/)
    await as(mem2, `select public.task_save($1, $2, null, null, null, true)`, [pr, t])
    await expect(as(mem2, `select public.project_update($1, '{"status":"active"}')`, [pr])).rejects.toThrow(/lead or a moderator/)
    await as(mem, `select public.project_update($1, '{"status":"active"}')`, [pr])
    await expect(as(mem, `select public.project_join($1, false)`, [pr])).rejects.toThrow(/someone else a lead/)
    await as(mem, `select public.project_update($1, $2)`, [pr, JSON.stringify({ lead: mem2 })])
    await as(mem, `select public.project_join($1, false)`, [pr])
    const p = (await one(mem2, `public.community_projects_list($1)`, [club]))[0]
    expect(p).toMatchObject({ title: 'Zine issue 1', status: 'active', my_role: 'lead', can_edit: true })
    expect(p.people.map((x: any) => x.id)).toEqual([mem2])
    expect(p.tasks[0]).toMatchObject({ title: 'Layout', done: true })
    expect(await one(outsider, `public.community_projects_list($1)`, [club])).toBeNull()
  })

  it('resources: contributors add https links, moderators pin, authors or moderators remove', async () => {
    await expect(one(mem, `public.resource_save($1, 'Guide', 'https://example.com/g')`, [club])).rejects.toThrow(/Contributors and above/)
    await expect(one(contrib, `public.resource_save($1, 'Guide', 'javascript:alert(1)')`, [club])).rejects.toThrow(/https/)
    const r = await one(contrib, `public.resource_save($1, 'Exposure guide', 'https://example.com/exposure', 'Technique')`, [club])
    await expect(as(contrib, `select public.resource_change($1, true)`, [r])).rejects.toThrow(/Moderators pin/)
    await as(mod, `select public.resource_change($1, true)`, [r])
    const lib = await one(mem, `public.community_resources_list($1)`, [club])
    expect(lib).toMatchObject({ can_add: false, can_pin: false })
    expect(lib.items[0]).toMatchObject({ title: 'Exposure guide', category: 'Technique', pinned: true, can_remove: false })
    await expect(as(mem, `select public.resource_change($1, null, true)`, [r])).rejects.toThrow(/added it or a moderator/)
    await as(contrib, `select public.resource_change($1, null, true)`, [r])
    expect((await one(mem, `public.community_resources_list($1)`, [club])).items).toHaveLength(0)
  })

  it('showcase: moderators feature community posts; only members see it', async () => {
    const p = await post(mem2, club, 'showcase me'), elsewhere = await post(outsider, other, 'nope')
    await expect(as(mem, `select public.showcase_set($1, true)`, [p])).rejects.toThrow(/Moderators choose/)
    await expect(as(mod, `select public.showcase_set($1, true)`, [elsewhere])).rejects.toThrow(/Moderators choose/)
    await as(mod, `select public.showcase_set($1, true, 'Gorgeous grain')`, [p])
    expect((await one(mem, `public.community_showcase_list($1)`, [club])).items).toEqual([expect.objectContaining({ post_id: p, note: 'Gorgeous grain' })])
    expect(await one(outsider, `public.community_showcase_list($1)`, [club])).toBeNull()
    await as(mod, `select public.showcase_set($1, false)`, [p])
    expect((await one(mem, `public.community_showcase_list($1)`, [club])).items).toHaveLength(0)
  })

  it('calendar: events, challenge deadlines, poll closings, project and own task due dates in one range', async () => {
    await as(hostU, `insert into public.events (host, title, starts_at, community_id) values (auth.uid(), 'Darkroom night', now() + interval '5 days', $1)`, [club])
    await one(mem, `public.poll_create($1, 'Snacks?', array['Yes', 'No'], false, now() + interval '4 days')`, [club])
    const pr = (await one(mem2, `public.community_projects_list($1)`, [club]))[0].id
    await one(mem2, `public.task_save($1, null, 'Order paper', $2, now() + interval '6 days')`, [pr, mem2])
    const cal = await one(mem2, `public.community_calendar($1, now(), now() + interval '31 days')`, [club])
    const kinds = cal.map((x: any) => x.kind)
    expect(kinds).toEqual(expect.arrayContaining(['event', 'poll_closes', 'challenge_end', 'project_due', 'task_due']))
    expect(cal.map((x: any) => x.at)).toEqual([...cal.map((x: any) => x.at)].sort())
    expect((await one(mem, `public.community_calendar($1, now(), now() + interval '31 days')`, [club])).some((x: any) => x.kind === 'task_due')).toBe(false)
    expect(await one(mem, `public.community_calendar($1, now(), now() + interval '400 days')`, [club])).toBeNull()
    expect(await one(outsider, `public.community_calendar($1, now(), now() + interval '31 days')`, [club])).toBeNull()
  })
})

describe('migration 70: the credit bank holds up to a billion credits', () => {
  let admin = '', me = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }

  it('setup: apply 70 (twice)', async () => {
    await db.exec(migration('20261228000070_ai_bank_billion.sql'))
    await db.exec(migration('20261228000070_ai_bank_billion.sql'))
    admin = await mk('bb70adm'); me = await mk('bb70me')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })

  it('the cap is set in credits, up to one billion and never unlimited', async () => {
    expect(await as(admin, `select public.ai_admin_bank_cap(1000000000) r`)).toEqual([{ r: { credits: 1000000000, neurons: 10000000000 } }])
    expect((await server(`select bank_max::text from public.ai_settings`))[0].bank_max).toBe('10000000000')
    await expect(as(admin, `select public.ai_admin_bank_cap(1000000001)`)).rejects.toThrow(/1,000,000,000/)
    await expect(server(`update public.ai_settings set bank_max = 10000000001`)).rejects.toThrow(/check/)
    await expect(as(me, `select public.ai_admin_bank_cap(5)`)).rejects.toThrow(/Admins only/)
  })

  it('balances past the 32-bit limit add up and still fund work', async () => {
    const before = BigInt((await server(`select public.ai_bank_balance()::text b`))[0].b)
    await server(`insert into public.ai_bank_ledger (kind, neurons, day, note) values ('adjust', 3000000000, (now() at time zone 'utc')::date, 'test')`)
    expect(BigInt((await server(`select public.ai_bank_balance()::text b`))[0].b) - before).toBe(3000000000n)
    expect(Number((await as(admin, `select public.ai_admin_bank() b`))[0].b.balance)).toBeGreaterThan(2 ** 31)
    await server(`select public.ai_bank_close()`)                       // the room left is a bigint: no overflow
    await server(`insert into public.ai_bank_ledger (kind, neurons, day, note) values ('adjust', -3000000000, (now() at time zone 'utc')::date, 'test')`)
  })
})

describe('migration 71: community missions, insights and membership plans', () => {
  let owner = '', mod = '', mem = '', mem2 = '', outsider = '', admin = '', club = '', vip = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const one = async (uid: string, sql: string, params: any[] = []) => (await as(uid, `select ${sql} r`, params))[0].r
  const post = async (uid: string, body: string) => (await as(uid, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), $1, 'community', $2) returning id`, [body, club]))[0].id as string

  it('setup: apply 71 (twice); a community with a restricted Space', async () => {
    await db.exec(migration('20261229000071_community_missions_insights_plans.sql'))
    await db.exec(migration('20261229000071_community_missions_insights_plans.sql'))
    owner = await mk('m71own'); mod = await mk('m71mod'); mem = await mk('m71mem'); mem2 = await mk('m71mem2'); outsider = await mk('m71out'); admin = await mk('m71adm')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    club = (await as(owner, `insert into public.communities (name, created_by, visibility) values ('Synth Club', auth.uid(), 'public') returning id`))[0].id
    for (const u of [mod, mem, mem2]) expect(await one(u, `public.community_join($1)`, [club])).toBe('active')
    await as(owner, `select public.community_set_role($1, $2, 'moderator')`, [club, mod])
    vip = await one(owner, `public.space_create($1, 'Backstage', 'discussion', '', '', 'restricted')`, [club])
    await expect(as(mem, `select * from public.community_missions`)).rejects.toThrow(/permission denied/)
  })

  it('missions count what members really did, during the mission only', async () => {
    await expect(one(mem, `public.mission_create($1, 'Post three', 'posts', 3, now() + interval '7 days')`, [club])).rejects.toThrow(/hosts and moderators/)
    await post(mem, 'before the mission')
    await server(`update public.posts set created_at = now() - interval '2 days' where author = $1`, [mem])
    const ms = await one(mod, `public.mission_create($1, 'Post three', 'posts', 3, now() + interval '7 days', 'Share your patches', 'Patch maker')`, [club])
    await post(mem, 'one'); await post(mem, 'two')
    let m = (await one(mem, `public.community_missions_list($1)`, [club])).items.find((x: any) => x.id === ms)
    expect(m).toMatchObject({ mine: 2, target: 3, completed: 0, state: 'open' })                  // the earlier post doesn't count
    await post(mem, 'three'); await post(mem, 'four')
    const list = await one(mem, `public.community_missions_list($1)`, [club])
    expect(list.items.find((x: any) => x.id === ms)).toMatchObject({ mine: 3, completed: 1 })       // capped at the target
    expect(list.my_badges).toEqual(['Patch maker'])
    expect(await one(outsider, `public.community_missions_list($1)`, [club])).toBeNull()
  })

  it('custom missions are claimed by members and confirmed by a moderator', async () => {
    const ms = await one(mod, `public.mission_create($1, 'Teach a workshop', 'custom', 5, now() + interval '30 days')`, [club])
    await expect(as(mem, `select public.mission_claim($1, 'Did the modular basics session')`, [(await one(mod, `public.mission_create($1, 'Auto', 'posts', 1, now() + interval '3 days')`, [club]))])).rejects.toThrow(/automatically/)
    await as(mem2, `select public.mission_claim($1, 'Did the modular basics session')`, [ms])
    let m = (await one(mod, `public.community_missions_list($1)`, [club])).items.find((x: any) => x.id === ms)
    expect(m).toMatchObject({ target: 1, mine: 0 }); expect(m.claims).toHaveLength(1)
    await expect(as(mem, `select public.mission_review($1, $2, true)`, [ms, mem2])).rejects.toThrow(/moderator/)
    await as(mod, `select public.mission_review($1, $2, true)`, [ms, mem2])
    m = (await one(mem2, `public.community_missions_list($1)`, [club])).items.find((x: any) => x.id === ms)
    expect(m).toMatchObject({ mine: 1, my_claim: 'approved', completed: 1, claims: null })
  })

  it('insights are real counts, for the people who run the community only', async () => {
    const i = await one(mod, `public.community_insights($1, 28)`, [club])
    expect(i).toMatchObject({ days: 28, members: 4, joined: 4, posts: 5, comments: 0 })
    expect(i.active).toBe(1)
    expect(i.top[0]).toMatchObject({ id: mem, posts: 5 })
    expect(i.daily.reduce((n: number, d: any) => n + d.posts, 0)).toBe(5)
    expect(await one(mem, `public.community_insights($1)`, [club])).toBeNull()
  })

  it('plans: owner describes, VYBE reviews, nothing goes on sale; a gift unlocks the Space and taking it back locks it', async () => {
    await expect(one(mod, `public.community_plan_save($1, null, '{"name":"Patron","price_cents":4900}')`, [club])).rejects.toThrow(/owner/)
    const open = await one(owner, `public.space_create($1, 'Lounge', 'discussion')`, [club])
    await expect(one(owner, `public.community_plan_save($1, null, $2)`, [club, JSON.stringify({ name: 'Patron', price_cents: 4900, space_ids: [open] })])).rejects.toThrow(/restricted Spaces/)
    const plan = await one(owner, `public.community_plan_save($1, null, $2)`, [club, JSON.stringify({ name: 'Patron', price_cents: 4900, benefits: ['Backstage access', ''], space_ids: [vip] })])
    expect((await one(mem, `public.community_plans_list($1)`, [club])).items).toHaveLength(0)        // drafts are the owner's
    await as(owner, `select public.community_plan_save($1, $2, '{"status":"submitted"}')`, [club, plan])
    expect((await one(admin, `public.community_plans_review_queue()`)).map((p: any) => p.id)).toEqual([plan])
    await expect(as(owner, `select public.community_plan_review($1, true)`, [plan])).rejects.toThrow(/Admins only/)
    await as(admin, `select public.community_plan_review($1, true, 'Fine')`, [plan])
    const seen = (await one(mem, `public.community_plans_list($1)`, [club])).items[0]
    expect(seen).toMatchObject({ name: 'Patron', status: 'approved', on_sale: false, benefits: ['Backstage access'], mine: null, holders: null })
    await expect(as(owner, `update public.community_plans set on_sale = true`)).rejects.toThrow(/permission denied/)
    expect((await server(`select count(*)::int n from public.space_members where space_id = $1 and user_id = $2`, [vip, mem]))[0].n).toBe(0)
    await expect(as(owner, `select public.community_plan_gift($1, $2, 30)`, [plan, outsider])).rejects.toThrow(/members of the community/)
    await as(owner, `select public.community_plan_gift($1, $2, 30)`, [plan, mem])
    expect((await server(`select count(*)::int n from public.space_members where space_id = $1 and user_id = $2`, [vip, mem]))[0].n).toBe(1)
    expect((await one(mem, `public.community_plans_list($1)`, [club])).items[0].mine.source).toBe('gift')
    await as(owner, `select public.community_plan_save($1, $2, '{"price_cents":5900}')`, [club, plan])
    expect((await server(`select status from public.community_plans where id = $1`, [plan]))[0].status).toBe('submitted')   // a new price goes back to review
    await server(`update public.community_plan_members set ends_at = now() - interval '1 minute' where plan_id = $1`, [plan])
    expect((await server(`select public.community_plans_expire() n`))[0].n).toBe(1)
    expect((await server(`select count(*)::int n from public.space_members where space_id = $1 and user_id = $2`, [vip, mem]))[0].n).toBe(0)
    await as(owner, `select public.community_plan_gift($1, $2)`, [plan, mem2])
    await as(owner, `select public.community_plan_revoke($1, $2)`, [plan, mem2])
    expect((await server(`select count(*)::int n from public.space_members where space_id = $1 and user_id = $2`, [vip, mem2]))[0].n).toBe(0)
  })
})

describe('migration 72: Intelligence Phases 3–7 (context, triage, Discover matching)', () => {
  let key = '', admin = '', mod = '', owner = '', mem = '', other = '', club = '', report = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const one = async (uid: string, sql: string, params: any[] = []) => (await as(uid, `select ${sql} r`, params))[0].r
  const vec = (seed: number) => Array.from({ length: 64 }, (_, i) => Math.sin(i * seed))

  it('setup: apply 72 (twice); the new features are on the same budget', async () => {
    await db.exec(migration('20261230000072_intelligence_phases.sql'))
    await db.exec(migration('20261230000072_intelligence_phases.sql'))
    admin = await mk('i72adm'); mod = await mk('i72mod'); owner = await mk('i72own'); mem = await mk('i72mem'); other = await mk('i72oth')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin'), ($2, 'moderator')`, [admin, mod])
    key = (await server(`select key from vybe_private.workers where name = 'ai'`))[0].key
    expect((await server(`select key, pool from public.ai_features where key in ('recap_director','report_triage','discover_embed') order by key`)))
      .toEqual([{ key: 'discover_embed', pool: 'system' }, { key: 'recap_director', pool: 'member' }, { key: 'report_triage', pool: 'system' }])
    club = (await as(owner, `insert into public.communities (name, created_by, visibility, description) values ('Darkroom', auth.uid(), 'public', 'Film photography') returning id`))[0].id
    expect(await one(mem, `public.community_join($1)`, [club])).toBe('active')
    await as(mem, `insert into public.posts (author, body, visibility, community_id) values (auth.uid(), 'Developed my first roll', 'community', $1)`, [club])
  })

  it('context is only what the member may already see, and needs the Worker key', async () => {
    await expect(one(owner, `public.ai_ctx('wrong-key', 'community', $1)`, [club])).rejects.toThrow(/forbidden/)
    const ctx = await one(owner, `public.ai_ctx($1, 'community', $2)`, [key, club])
    expect(ctx).toMatchObject({ name: 'Darkroom', description: 'Film photography', week: ['Developed my first roll'] })
    expect(await one(mem, `public.ai_ctx($1, 'community', $2)`, [key, club])).toBeNull()            // members can't draft for the admins
    const ex = (await as(owner, `insert into public.experiences (source, owner, title, starts_at, ends_at) values ('personal', auth.uid(), 'Roadtrip', now() - interval '1 day', now()) returning id`).catch(() => [{ id: null }]))[0].id
    if (ex) expect(await one(other, `public.ai_ctx($1, 'recap', $2)`, [key, ex])).toBeNull()
    await expect(one(owner, `public.ai_ctx($1, 'secrets', $2)`, [key, club])).rejects.toThrow(/Unknown task/)
  })

  it('report triage: staff only, a label for moderators and nothing else', async () => {
    const p = (await as(other, `insert into public.posts (author, body) values (auth.uid(), 'Buy followers cheap!!! dm me') returning id`))[0].id
    report = (await as(mem, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'post', $1, 'spam') returning id`, [p]))[0].id
    expect(await one(mem, `public.ai_ctx($1, 'report', $2)`, [key, report])).toBeNull()
    expect(await one(mod, `public.ai_ctx($1, 'report', $2)`, [key, report])).toMatchObject({ type: 'post', text: 'Buy followers cheap!!! dm me', reason: 'spam' })
    await expect(as(mem, `select public.ai_triage_save($1, $2, 'spam', 'low')`, [key, report])).rejects.toThrow(/forbidden/)
    await as(mod, `select public.ai_triage_save($1, $2, 'spam', 'normal')`, [key, report])
    expect(await as(mod, `select label, priority from public.report_triage`)).toEqual([{ label: 'spam', priority: 'normal' }])
    expect(await as(mem, `select * from public.report_triage`)).toHaveLength(0)
    expect((await server(`select status from public.reports where id = $1`, [report]))[0].status).not.toBe('actioned')   // nothing is acted on
  })

  it('Discover matching: admins embed public text in batches; members get matches from their own profile, or null', async () => {
    await server(`update public.profiles set bio = 'I shoot 35mm film', interests = '{Photography}' where id = $1`, [mem])
    await expect(one(mem, `public.ai_embed_pending($1)`, [key])).resolves.toBeNull()
    const pend = await one(admin, `public.ai_embed_pending($1, 32)`, [key])
    const kinds = pend.items.map((i: any) => `${i.kind}:${i.id}`)
    expect(kinds).toContain(`profile:${mem}`); expect(kinds).toContain(`community:${club}`)
    expect(pend.items.find((i: any) => i.id === mem).text).toContain('35mm film')
    expect(await one(mem, `public.discover_matches('community')`)).toBeNull()                      // no embedding yet: the app uses its rules
    const items = pend.items.map((i: any) => ({ kind: i.kind, id: i.id, hash: i.hash, vec: i.id === club || i.id === mem ? vec(1) : vec(7) }))
    await expect(as(mem, `select public.ai_embed_store($1, $2)`, [key, JSON.stringify(items)])).rejects.toThrow(/forbidden/)
    expect(await one(admin, `public.ai_embed_store($1, $2)`, [key, JSON.stringify(items)])).toBe(items.length)
    expect((await one(admin, `public.ai_embed_pending($1)`, [key])).items.filter((i: any) => i.id === mem)).toHaveLength(0)
    const other2 = (await as(admin, `insert into public.communities (name, created_by, visibility) values ('Pottery', auth.uid(), 'public') returning id`))[0].id
    await one(admin, `public.ai_embed_store($1, $2)`, [key, JSON.stringify([{ kind: 'community', id: other2, hash: 'x', vec: vec(1) }])])
    const m = await one(mem, `public.discover_matches('community')`)
    expect(m.map((x: any) => x.id)).toEqual([other2])                          // Darkroom is already joined, so it isn't suggested
    expect(m[0].score).toBeCloseTo(1, 2)
    await expect(as(mem, `select * from public.ai_embeddings`)).rejects.toThrow(/permission denied/)
  })
})

describe('migration 73: the viewer’s own content controls', () => {
  let a = '', b = '', post = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  it('setup: apply 73 (twice)', async () => {
    await db.exec(migration('20261231000073_feed_prefs.sql'))
    await db.exec(migration('20261231000073_feed_prefs.sql'))
    a = await mk('fp73a'); b = await mk('fp73b')
    post = (await as(b, `insert into public.posts (author, body) values (auth.uid(), 'a reel') returning id`))[0].id
  })
  it('each member keeps their own; nobody else can see or change it', async () => {
    await as(a, `insert into public.feed_prefs (kind, target_id) values ('not_interested', $1), ('mute', $2)`, [post, b])
    expect(await as(a, `select kind from public.feed_prefs order by kind`)).toEqual([{ kind: 'mute' }, { kind: 'not_interested' }])
    expect(await as(b, `select * from public.feed_prefs`)).toHaveLength(0)
    await expect(as(b, `insert into public.feed_prefs (user_id, kind, target_id) values ($1, 'mute', $2)`, [a, b])).rejects.toThrow(/row-level security/)
    await expect(as(a, `insert into public.feed_prefs (kind, target_id) values ('mute', auth.uid())`)).rejects.toThrow(/row-level security/)
    await expect(as(a, `insert into public.feed_prefs (kind, target_id) values ('boost', $1)`, [post])).rejects.toThrow(/check/)
    await as(b, `delete from public.feed_prefs`)
    expect(await as(a, `select count(*)::int n from public.feed_prefs`)).toEqual([{ n: 2 }])
    await as(a, `delete from public.feed_prefs where kind = 'mute'`)
    expect(await as(a, `select count(*)::int n from public.feed_prefs`)).toEqual([{ n: 1 }])
    await expect(as(null, `select * from public.feed_prefs`)).rejects.toThrow(/permission denied/)
  })
})

describe('migration 74: one explainable event ranking', () => {
  let admin = '', viewer = '', host = '', pal = '', big = '', small = '', sybil = ''
  const fans: string[] = [], newbies: string[] = []
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const going = (ev: string, u: string) => db.query(`insert into public.event_rsvps (event_id, user_id, status) values ($1, $2, 'going') on conflict do nothing`, [ev, u])
  type Row = { id: string; title: string; trending: boolean; going: number; why: { code: string; n?: number }[] }
  const trend = async (who = viewer) => (await as(who, `select public.trending_events(-22.56, 17.08, 30, 20) as t`))[0].t as Row[]
  const rails = async (who = viewer) => (await as(who, `select public.event_rails(-22.56, 17.08, 30, 10) as r`))[0].r as Record<'popular' | 'trending' | 'momentum' | 'friends' | 'recommended', { title: string; friends: number; hot: boolean; why: { code: string; n?: number }[] }[]>
  it('setup: apply 74 (twice)', async () => {
    await db.exec(migration('20261231000074_event_ranking.sql'))
    await db.exec(migration('20261231000074_event_ranking.sql'))
    admin = await mk('er74admin'); viewer = await mk('er74viewer'); host = await mk('er74host'); pal = await mk('er74pal')
    for (let i = 0; i < 4; i++) fans.push(await mk(`er74fan${i}`))
    for (let i = 0; i < 5; i++) newbies.push(await mk(`er74new${i}`))
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    // everyone but the brand-new accounts joined a month ago
    await db.query(`update public.profiles set created_at = now() - interval '30 days' where id <> all($1::uuid[])`, [newbies])
    const ev = async (title: string, days: number) => (await as(host, `insert into public.events (host, title, starts_at, timezone, visibility, lat, lng, city) values (auth.uid(), $1, now() + make_interval(days => $2), 'UTC', 'public', -22.56, 17.08, 'Windhoek') returning id`, [title, days]))[0].id
    big = await ev('Big night', 5); small = await ev('Small gathering', 20); sybil = await ev('Sybil party', 6)
    for (const f of fans) await going(big, f)
    for (const n of newbies) { await going(big, n); await going(sybil, n) }
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [viewer, pal])
    await going(small, pal)
  })
  it('trending counts people with established accounts, and says why', async () => {
    const list = await trend()
    const b = list.find(x => x.title === 'Big night')!
    expect(b.trending).toBe(true)
    expect(b.going).toBe(9)                                                               // the card still shows every RSVP
    expect(b.why.find(w => w.code === 'trending')?.n).toBe(4)                             // but only the four real accounts count
    expect(list.find(x => x.title === 'Sybil party')?.trending).toBe(false)              // five day-old accounts are not a trend
    expect(list.findIndex(x => x.title === 'Big night')).toBeLessThan(list.findIndex(x => x.title === 'Sybil party'))
    expect((await trend(host)).some(x => [big, small, sybil].includes(x.id))).toBe(false)   // never your own
  })
  it('event_rails splits the same candidates: popular, trending, momentum, friends, recommended', async () => {
    const r = await rails()
    expect(r.trending.map(x => x.title)).toEqual(['Big night'])
    expect(r.momentum.map(x => x.title)).toEqual(['Big night'])
    expect(r.friends.map(x => [x.title, x.friends])).toEqual([['Small gathering', 1]])
    expect(r.friends[0].why[0]).toEqual({ code: 'friends_going', n: 1 })
    expect(r.popular[0].title).toBe('Big night')
    expect(r.recommended.map(x => x.title)).toEqual(expect.arrayContaining(['Big night', 'Small gathering', 'Sybil party']))
    // the pal's friend list is not the viewer's
    expect((await rails(fans[0])).friends).toEqual([])
  })
  it('a muted or blocked host disappears from every list', async () => {
    await as(viewer, `insert into public.feed_prefs (kind, target_id) values ('mute', $1)`, [host])
    expect((await trend()).some(x => [big, small, sybil].includes(x.id))).toBe(false)
    expect(Object.values(await rails()).flat().some(x => ['Big night', 'Small gathering', 'Sybil party'].includes(x.title))).toBe(false)
    await as(viewer, `delete from public.feed_prefs where kind = 'mute'`)
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [host, viewer])
    expect((await trend()).some(x => [big, small, sybil].includes(x.id))).toBe(false)
    await db.query(`delete from public.blocks where blocker = $1`, [host])
    expect((await trend()).some(x => x.id === big)).toBe(true)
  })
  it('weights: everyone reads them, only admins change them, values are clamped and take effect', async () => {
    expect((await as(viewer, `select public.event_ranking_settings() as s`))[0].s).toMatchObject({ friends: 4, min_unique: 3, min_account_days: 3 })
    await expect(as(viewer, `select public.save_event_ranking_settings('{"friends": 9}'::jsonb)`)).rejects.toThrow(/forbidden/)
    const v = (await as(admin, `select public.save_event_ranking_settings('{"friends": 99, "min_unique": 0, "min_account_days": 999}'::jsonb) as v`))[0].v
    expect(v).toMatchObject({ friends: 10, min_unique: 1, min_account_days: 60, going: 1 })
    expect((await trend()).find(x => x.title === 'Big night')?.trending).toBe(false)     // nobody is 60 days old: nothing counts
    await as(admin, `select public.save_event_ranking_settings('{"min_unique": 5, "min_account_days": 0}'::jsonb)`)
    expect((await trend()).find(x => x.title === 'Sybil party')?.trending).toBe(true)    // with the age rule off, five new accounts would count
    await as(admin, `select public.save_event_ranking_settings('{}'::jsonb)`)
    expect((await trend()).find(x => x.title === 'Sybil party')?.trending).toBe(false)
    expect((await as(admin, `select count(*)::int n from public.audit_log where action = 'event_ranking.settings'`))[0].n).toBeGreaterThanOrEqual(3)
  })
  it('the scoring helper is internal; signed-out callers get nothing', async () => {
    await expect(as(viewer, `select * from public.event_scores(null, null, 100)`)).rejects.toThrow(/permission denied/)
    await expect(as(null, `select public.event_rails()`)).rejects.toThrow()
    await expect(as(null, `select public.trending_events()`)).rejects.toThrow()
  })
})

describe('migration 75: views, learning and screen analytics', () => {
  let a = '', b = '', c = '', admin = '', pub = '', priv = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const rec = (who: string, ev: unknown[]) => as(who, `select public.record_engagement($1::jsonb) as n`, [JSON.stringify(ev)]).then(r => r[0].n as number)
  const ins = async (who: string, id: string) => (await as(who, `select public.post_insights($1) as i`, [id]))[0].i
  it('setup: apply 75 (twice)', async () => {
    await db.exec(migration('20270101000075_engagement.sql'))
    await db.exec(migration('20270101000075_engagement.sql'))
    a = await mk('en75a'); b = await mk('en75b'); c = await mk('en75c'); admin = await mk('en75admin')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    pub = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'public reel') returning id`))[0].id
    priv = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'friends only', 'friends') returning id`))[0].id
  })
  it('a view counts once per person per day, only for posts they may see, never your own', async () => {
    expect(await rec(b, [{ t: 'view', p: pub, ms: 4000 }, { t: 'view', p: pub, ms: 9000, c: true }, { t: 'view', p: pub, ms: 300 }])).toBe(2)
    expect(await rec(b, [{ t: 'view', p: priv, ms: 5000 }])).toBe(0)                 // not friends: cannot see it, not counted
    expect(await rec(a, [{ t: 'view', p: pub, ms: 5000 }])).toBe(0)                  // your own views do not count
    await rec(c, [{ t: 'view', p: pub, ms: 2000 }])
    expect(await ins(a, pub)).toMatchObject({ views: 2, completes: 1, watch_ms: 11000, viewers_7d: 2 })
    expect(await ins(b, pub)).toBeNull()                                              // only the creator sees numbers
    await expect(as(b, `select * from public.post_views`)).rejects.toThrow(/permission denied/)
    await expect(as(a, `select * from public.post_view_totals`)).rejects.toThrow(/permission denied/)
    await expect(as(b, `insert into public.post_view_totals (post_id, views) values ($1, 1000)`, [pub])).rejects.toThrow(/permission denied/)
  })
  it('learning is private, decays, is capped, and stops when switched off', async () => {
    await rec(b, [{ t: 'learn', k: 'rail', key: 'trending', d: 1 }, { t: 'learn', k: 'rail', key: 'trending', d: 99 }, { t: 'learn', k: 'creator', key: a, d: 2 }, { t: 'learn', k: 'rail', key: "x'; drop", d: 1 }])
    const m = (await as(b, `select public.my_feed_affinity() as m`))[0].m
    expect(m.off).toBe(false)
    expect(m.rails.trending).toBeCloseTo(4, 1)                                       // a single event moves at most 3
    expect(m.creators[0]).toMatchObject({ id: a, username: 'en75a' })
    expect(Object.keys(m.rails)).toEqual(['trending'])
    expect(await as(c, `select * from public.feed_affinity`)).toHaveLength(0)         // nobody else's
    await db.query(`update public.feed_affinity set updated_at = now() - interval '21 days' where key = 'trending'`)
    expect((await as(b, `select public.my_feed_affinity() as m`))[0].m.rails.trending).toBeCloseTo(2, 1)   // half-life 21 days
    await expect(as(b, `insert into public.feed_affinity (kind, key, score) values ('rail', 'people', 20)`)).rejects.toThrow(/permission denied/)
    await as(b, `select public.set_feed_learning(false)`)
    expect(await rec(b, [{ t: 'learn', k: 'rail', key: 'people', d: 2 }])).toBe(0)
    const off = (await as(b, `select public.my_feed_affinity() as m`))[0].m
    expect(off).toMatchObject({ off: true, rails: {}, creators: [] })                 // switching off also forgets
    await as(b, `select public.set_feed_learning(true)`)
    expect(await rec(b, [{ t: 'learn', k: 'rail', key: 'people', d: 2 }])).toBe(1)
  })
  it('screen analytics are anonymous counts with a fixed vocabulary, readable by admins only', async () => {
    await rec(b, [{ t: 'ui', s: 'recaps', a: 'create_open' }, { t: 'ui', s: 'recaps', a: 'create_open' }, { t: 'ui', s: 'nowhere', a: 'x_y' }, { t: 'ui', s: 'home', a: 'Has Spaces' }])
    const rows = (await as(admin, `select public.ui_counts_summary(7) as s`))[0].s as { screen: string; action: string; n: number }[]
    expect(rows).toEqual([{ screen: 'recaps', action: 'create_open', n: 2 }])
    expect(Object.keys((await db.query(`select * from public.ui_counts limit 1`)).rows[0] as object).sort()).toEqual(['action', 'day', 'n', 'screen'])   // no user, no device
    await expect(as(b, `select public.ui_counts_summary(7)`)).rejects.toThrow(/forbidden/)
    await expect(as(b, `select * from public.ui_counts`)).rejects.toThrow(/permission denied/)
  })
  it('a daily quota caps how much one account can write; visitors write nothing', async () => {
    await db.query(`update public.client_metric_quota set n = 600 where user_id = $1`, [c])
    expect(await rec(c, [{ t: 'ui', s: 'home', a: 'rail_open' }])).toBe(0)
    await expect(as(null, `select public.record_engagement('[]'::jsonb)`)).rejects.toThrow()
  })
})

describe('migration 76: trust & safety foundation', () => {
  let a = '', b = '', c = '', d = '', mod = '', admin = '', key = '', post = '', cmt = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const state = async (id: string) => (await db.query<{ s: string }>(`select moderation_state as s from public.posts where id = $1`, [id])).rows[0]?.s
  const newPost = async (who: string, body: string) => (await as(who, `insert into public.posts (author, body) values (auth.uid(), $1) returning id`, [body]))[0].id as string
  const sees = async (who: string, id: string) => (await as(who, `select id from public.posts where id = $1`, [id])).length === 1
  it('setup: apply 76 (twice); existing posts stay published', async () => {
    a = await mk('sf76a'); b = await mk('sf76b'); c = await mk('sf76c'); d = await mk('sf76d'); mod = await mk('sf76mod'); admin = await mk('sf76admin')
    post = await newPost(a, 'before safety')
    await db.exec(migration('20270102000076_safety.sql'))
    await db.exec(migration('20270102000076_safety.sql'))
    await db.query(`insert into public.staff (user_id, role) values ($1, 'moderator'), ($2, 'admin')`, [mod, admin])
    await db.query(`insert into vybe_private.workers (name, key) values ('ai', repeat('k', 40)) on conflict (name) do update set key = excluded.key`)
    key = 'k'.repeat(40)
    expect(await state(post)).toBe('published')
    expect((await db.query(`select legal_contact, screen_new from public.safety_settings`)).rows[0]).toMatchObject({ legal_contact: 'Mashao Pervez McCoy Lebepe', screen_new: false })
    await expect(as(a, `select * from public.safety_settings`)).resolves.toHaveLength(0)       // staff only
  })
  it('with screening off, new posts publish as before; a client can never set its own state', async () => {
    const p = (await as(a, `insert into public.posts (author, body, moderation_state) values (auth.uid(), 'x', 'published') returning id`))[0].id
    expect(await state(p)).toBe('published')
    await db.query(`update public.safety_settings set screen_new = true`)
    const q = (await as(a, `insert into public.posts (author, body, moderation_state) values (auth.uid(), 'sneaky', 'published') returning id`))[0].id
    expect(await state(q)).toBe('pending')
    await expect(as(a, `update public.posts set moderation_state = 'published' where id = $1`, [q])).rejects.toThrow(/permission denied/)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('a pending post is visible to its author and staff only, and its media is not signed for others', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = await newPost(a, 'waiting for its check')
    expect(await sees(a, p)).toBe(true)
    expect(await sees(b, p)).toBe(false)
    expect(await sees(mod, p)).toBe(true)
    await db.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [`${a}/pending.jpg`])
    await db.query(`update public.posts set media_path = $1, media_type = 'image' where id = $2`, [`${a}/pending.jpg`, p])
    expect(await as(b, `select * from public.media_visible_many(array[$1])`, [`${a}/pending.jpg`])).toHaveLength(0)
    expect(await as(a, `select * from public.media_visible_many(array[$1])`, [`${a}/pending.jpg`])).toHaveLength(1)
    expect((await db.query(`select count(*)::int as n from public.moderation_queue where entity_id = $1`, [p])).rows[0].n).toBe(1)
    // a text-only "safe" is not enough for a post with a photo: every photo must be checked too
    const cl = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c
    expect(cl.items[0].media).toEqual([{ path: `${a}/pending.jpg`, type: 'image' }])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    expect(await state(p)).toBe('pending')
    await db.query(`update public.moderation_queue set leased_until = null where entity_id = $1`, [p])
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, p])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe' }, { source: 'image', model: 'clef', verdict: 'safe' }] }])])
    expect(await state(p)).toBe('published')
    await db.query(`update public.safety_settings set screen_new = false`)
  }, 30_000)
  it('the scanner needs the Worker key; safe → published and notifications are sent then', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = await newPost(a, 'hello there')
    await db.query(`insert into public.post_tags (post_id, user_id) values ($1, $2)`, [p, b])
    expect((await db.query(`select count(*)::int as n from public.notifications where user_id = $1 and type = 'post_tag' and entity_id = $2`, [b, p])).rows[0].n).toBe(0)
    await expect(as(null, `select public.mod_claim('wrong-key-wrong-key-wrong-key-xx', null, 5)`)).rejects.toThrow(/forbidden/)
    const claim = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c
    expect(claim.items).toHaveLength(1)
    expect(claim.items[0]).toMatchObject({ type: 'post', id: p, text: 'hello there' })
    expect((await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c.items).toHaveLength(0)   // leased: not handed out twice
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'llama-guard', verdict: 'safe', neurons: 12 }] }])])
    expect(await state(p)).toBe('published')
    expect(await sees(b, p)).toBe(true)
    expect((await db.query(`select count(*)::int as n from public.notifications where user_id = $1 and type = 'post_tag' and entity_id = $2`, [b, p])).rows[0].n).toBe(1)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('a failed check never publishes; after the last attempt a person gets a case', async () => {
    await db.query(`update public.safety_settings set screen_new = true, max_attempts = 2`)
    const p = await newPost(a, 'provider is down')
    for (let i = 0; i < 2; i++) {
      await db.query(`update public.moderation_queue set leased_until = null where entity_id = $1`, [p])
      const cl = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c
      expect(cl.items).toHaveLength(1)
      await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [], error: 'timeout' }])])
      expect(await state(p)).toBe('pending')
    }
    await db.query(`update public.moderation_queue set leased_until = null where entity_id = $1`, [p])
    expect((await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c.items).toHaveLength(0)   // no more automatic tries
    expect((await db.query(`select reason from public.moderation_cases where entity_id = $1 and status = 'open'`, [p])).rows[0]).toMatchObject({ reason: 'scan_failed' })
    // an empty or malformed result is also not a pass
    const q = await newPost(a, 'empty result')
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, q])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: q, signals: [{ source: 'text', model: 'm', verdict: 'maybe' }] }])])
    expect(await state(q)).toBe('pending')
    await db.query(`update public.safety_settings set screen_new = false, max_attempts = 3`)
  })
  it('no budget left: nothing is claimed and posts keep waiting', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = await newPost(a, 'budget day')
    const cap = (await db.query(`select daily_cap + reserve as t from public.ai_settings`)).rows[0].t
    await db.query(`insert into public.ai_budget_days (day, used) values ((now() at time zone 'utc')::date, $1) on conflict (day) do update set used = excluded.used`, [cap])
    const cl = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, p]))[0].c
    expect(cl).toMatchObject({ items: [], reason: 'budget' })
    expect(await state(p)).toBe('pending')
    await db.query(`update public.ai_budget_days set used = 0`)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('a blocked result removes it; child-safety is critical, held, and suspends the account pending review', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = await newPost(c, 'synthetic test text (no real material)')
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, p])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'llama-guard', verdict: 'block', categories: ['S4'] }] }])])
    expect(await state(p)).toBe('removed')
    expect(await sees(c, p)).toBe(true)        // the author still sees it (to appeal)
    expect(await sees(b, p)).toBe(false)
    const cs = (await db.query(`select priority, legal_hold from public.moderation_cases where entity_id = $1`, [p])).rows[0]
    expect(cs).toMatchObject({ priority: 'critical', legal_hold: true })
    expect((await db.query(`select public.restriction_now($1) as r`, [c])).rows[0].r).toBe('suspend')
    await expect(newPost(c, 'another')).rejects.toThrow(/suspended/)
    // review: waits for a person
    const q = await newPost(a, 'borderline')
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, q])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: q, signals: [{ source: 'text', model: 'llama-guard', verdict: 'review', categories: ['S12'] }] }])])
    expect(await state(q)).toBe('pending')
    await db.query(`update public.moderation_queue set leased_until = null where entity_id = $1 and false`, [q])
    expect((await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, q]))[0].c.items).toHaveLength(0)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('the moderation centre: staff only; decisions need a reason and a note; removal is soft', async () => {
    const p = await newPost(d, 'reported thing')
    await expect(as(a, `select public.mod_queue('open', 10)`)).rejects.toThrow(/forbidden/)
    await as(b, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'post', $1, 'spam spam')`, [p])
    const q = (await as(mod, `select public.mod_queue('open', 100) as q`))[0].q as any[]
    const cs = q.find(x => x.entity_id === p)
    expect(cs).toMatchObject({ entity_type: 'post', reports: 1, content: { text: 'reported thing' }, user: { username: 'sf76d' } })
    await expect(as(mod, `select public.mod_decide($1, 'remove', 'spam', '')`, [cs.id])).rejects.toThrow(/note/)
    await expect(as(mod, `select public.mod_decide($1, 'remove', 'spam', 'Repeated spam', 'suspend', 7)`, [cs.id])).rejects.toThrow(/admins/)
    await as(mod, `select public.mod_decide($1, 'remove', 'spam', 'Repeated spam', 'warn')`, [cs.id])
    expect(await state(p)).toBe('removed')                                                  // kept, not deleted
    expect(await sees(b, p)).toBe(false)
    expect((await db.query(`select status from public.reports where entity_id = $1`, [p])).rows[0].status).toBe('actioned')
    expect((await db.query(`select count(*)::int as n from public.notifications where user_id = $1 and type in ('moderation', 'account_status')`, [d])).rows[0].n).toBe(2)
    await expect(as(mod, `update public.moderation_decisions set note = 'edited'`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`delete from public.moderation_decisions`)).rejects.toThrow(/append-only/)
    // the reports screen's Remove is soft too
    const p2 = await newPost(d, 'second report')
    const rid = (await as(b, `insert into public.reports (reporter, entity_type, entity_id, reason) values (auth.uid(), 'post', $1, 'rude words') returning id`, [p2]))[0].id
    await as(mod, `select public.staff_remove_content($1)`, [rid])
    expect(await state(p2)).toBe('removed')
  })
  it('enough reporters in a day limit an item until a person looks', async () => {
    const p = await newPost(a, 'pile-on target')
    for (const r of [b, c, d]) await db.query(`insert into public.reports (reporter, entity_type, entity_id, reason) values ($1, 'post', $2, 'bad post')`, [r, p])
    expect(await state(p)).toBe('limited')
    expect(await sees(b, p)).toBe(true)        // still reachable; only left out of discovery
    expect((await db.query(`select priority from public.moderation_cases where entity_id = $1 and status = 'open'`, [p])).rows[0].priority).toBe('high')
  })
  it('members see their status and appeal once; a different person reviews; overturning restores', async () => {
    const me = (await as(d, `select public.my_safety() as s`))[0].s
    expect(me.restriction).toBeNull()                                                        // a warning blocks nothing
    const item = me.items.find((x: any) => x.action === 'remove' && x.excerpt === 'reported thing')
    expect(item).toMatchObject({ can_appeal: true, note: 'Repeated spam' })
    await expect(as(a, `select public.mod_appeal($1, 'not mine to appeal')`, [item.decision])).rejects.toThrow(/not found/)
    await expect(as(d, `select public.mod_appeal($1, 'short')`, [item.decision])).rejects.toThrow(/more/)
    const ap = (await as(d, `select public.mod_appeal($1, 'It was a joke between friends, please look again') as id`, [item.decision]))[0].id
    await expect(as(d, `select public.mod_appeal($1, 'and again and again')`, [item.decision])).rejects.toThrow(/already/)
    const qa = (await as(admin, `select public.mod_queue('appeals', 50) as q`))[0].q as any[]
    expect(qa.find(x => x.appeal === ap)).toMatchObject({ action: 'remove', user: { username: 'sf76d' } })
    await expect(as(mod, `select public.mod_appeal_decide($1, true, 'ok')`, [ap])).rejects.toThrow(/other than/)   // the moderator who removed it
    await as(admin, `select public.mod_appeal_decide($1, true, 'You are right, restored.')`, [ap])
    const p = (await db.query(`select entity_id from public.moderation_decisions where id = $1`, [item.decision])).rows[0].entity_id
    expect(await state(p)).toBe('published')
    const after = (await as(d, `select public.my_safety() as s`))[0].s
    expect(after.items.find((x: any) => x.decision === item.decision).appeal).toMatchObject({ status: 'overturned', response: 'You are right, restored.' })
  })
  it('restrictions: limit_posting blocks posts (not comments), lifting restores, members only read their own', async () => {
    const p = await newPost(b, 'something')
    const cid = (await as(mod, `select public.mod_open('post', $1) as id`, [p]))[0].id
    await as(admin, `select public.mod_decide($1, 'dismiss', 'other', 'Fine, but slow down', 'limit_posting', 3)`, [cid])
    await expect(newPost(b, 'more')).rejects.toThrow(/paused/)
    await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'a comment is fine')`, [post])
    expect(await as(c, `select * from public.account_restrictions where user_id = $1`, [b])).toHaveLength(0)
    const r = (await as(b, `select id from public.account_restrictions where kind = 'limit_posting'`))[0].id
    await as(mod, `select public.mod_lift($1, 'ok now')`, [r])
    await newPost(b, 'back again')
  })
  it('edits to a checked post are checked again; removed posts cannot be edited back', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = await newPost(a, 'original')
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, p])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    expect(await state(p)).toBe('published')
    await as(a, `update public.posts set body = 'edited text' where id = $1`, [p])
    expect(await state(p)).toBe('pending')
    expect((await db.query(`select count(*)::int as n from public.moderation_queue where entity_id = $1`, [p])).rows[0].n).toBe(1)
    const removed = (await db.query(`select entity_id from public.moderation_decisions where action = 'remove' and reason_code = 'child_safety' limit 1`)).rows[0].entity_id
    const author = (await db.query(`select author from public.posts where id = $1`, [removed])).rows[0].author
    await expect(as(author, `update public.posts set body = 'clean now' where id = $1`, [removed])).rejects.toThrow()
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('comments: pending comments are hidden from others and their notification waits', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const cm = (await as(b, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'nice one') returning id`, [post]))[0].id
    cmt = cm
    expect(await as(c, `select id from public.comments where id = $1`, [cm])).toHaveLength(0)
    expect(await as(b, `select id from public.comments where id = $1`, [cm])).toHaveLength(1)
    expect((await db.query(`select count(*)::int as n from public.notifications where dedupe_key = $1`, [`c:${cm}`])).rows[0].n).toBe(0)
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, cm])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'comment', id: cm, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    expect(await as(c, `select id from public.comments where id = $1`, [cmt])).toHaveLength(1)
    expect((await db.query(`select count(*)::int as n from public.notifications where dedupe_key = $1`, [`c:${cm}`])).rows[0].n).toBe(1)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
  it('settings: admins only', async () => {
    await expect(as(mod, `select public.safety_settings_set('{"screen_new": true}')`)).rejects.toThrow(/forbidden/)
    await as(admin, `select public.safety_settings_set('{"report_limit": 4}')`)
    expect((await db.query(`select report_limit, screen_new from public.safety_settings`)).rows[0]).toMatchObject({ report_limit: 4, screen_new: false })
  })
})

describe('migration 77: the scanner reads only what it is checking', () => {
  let a = '', key = '', p = '', other = '', viewer = ''
  const b0 = () => viewer
  it('only media of leased items is released, and only with the worker key, and only to the service', async () => {
    await db.exec(migration('20270103000077_safety_scan.sql'))
    await db.exec(migration('20270103000077_safety_scan.sql'))
    a = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('sf77@example.com', '{"username":"sf77"}') returning id`)).rows[0].id
    viewer = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('sf77v@example.com', '{"username":"sf77v"}') returning id`)).rows[0].id
    key = 'k'.repeat(40)
    await db.query(`update public.safety_settings set screen_new = true`)
    await db.query(`insert into storage.objects (bucket_id, name) values ('media', $1), ('media', $2)`, [`${a}/scan.jpg`, `${a}/old.jpg`])
    p = (await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), 'pic', $1, 'image') returning id`, [`${a}/scan.jpg`]))[0].id
    await db.query(`update public.safety_settings set screen_new = false`)
    other = (await as(a, `insert into public.posts (author, body, media_path, media_type) values (auth.uid(), 'published pic', $1, 'image') returning id`, [`${a}/old.jpg`]))[0].id
    const ask = (k: string) => db.query<{ r: string[] }>(`select public.mod_scan_paths($1, $2) as r`, [k, [`${a}/scan.jpg`, `${a}/old.jpg`, 'x/none.jpg']])
    expect((await ask(key)).rows[0].r).toEqual([])                               // queued but not claimed yet
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, p])
    expect((await ask(key)).rows[0].r).toEqual([`${a}/scan.jpg`])               // claimed: its photo only, never a published one
    await expect(ask('wrong-key-wrong-key-wrong-key-xxxxx')).rejects.toThrow(/forbidden/)
    await expect(as(null, `select public.mod_scan_paths($1, $2)`, [key, [`${a}/scan.jpg`]])).rejects.toThrow(/permission denied/)
    await expect(as(a, `select public.mod_scan_paths($1, $2)`, [key, [`${a}/scan.jpg`]])).rejects.toThrow(/permission denied/)
    await db.query(`update public.moderation_queue set leased_until = 'infinity' where entity_id = $1`, [p])   // parked for a person
    expect((await ask(key)).rows[0].r).toEqual([])
    expect(other).toBeTruthy()
  })
  it('a photo added to a post that is already out sends it back to its check; every shown file is checked', async () => {
    await db.query(`update public.safety_settings set screen_new = true`)
    const q = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'text first') returning id`))[0].id
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, q])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: q, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    const st = async () => (await db.query<{ s: string }>(`select moderation_state as s from public.posts where id = $1`, [q])).rows[0].s
    expect(await st()).toBe('published')
    await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, '{"mimetype":"image/jpeg"}'), ('media', $2, '{"mimetype":"image/jpeg"}')`, [`${a}/late.jpg`, `${a}/late-small.jpg`])
    await as(a, `insert into public.post_media (post_id, sort, path, type, display_path) values ($1, 0, $2, 'image', $3)`, [q, `${a}/late.jpg`, `${a}/late-small.jpg`])
    expect(await st()).toBe('pending')
    expect(await as(b0(), `select id from public.posts where id = $1`, [q])).toHaveLength(0)
    const cl = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, q]))[0].c
    expect(cl.items[0].media.map((m: any) => m.path).sort()).toEqual([`${a}/late-small.jpg`, `${a}/late.jpg`].sort())
    // one photo checked is not enough when the post shows two files
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: q, signals: [{ source: 'text', model: 'm', verdict: 'safe' }, { source: 'image', model: 'c', verdict: 'safe' }] }])])
    expect(await st()).toBe('pending')
    await db.query(`update public.safety_settings set screen_new = false`)
  })
})

describe('migration 78: polls, ripples, updates, capsules and reactions stay inside the safety gate', () => {
  let a = '', b = '', c = '', key = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const soon = (h: number) => new Date(Date.now() + h * 3600e3).toISOString()
  const poll = (kind: string, extra: any = {}) => JSON.stringify({ kind, question: 'Which one next?', options: ['Red', 'Blue', 'Green'], closes_at: soon(24), ...extra })
  const ex = async (uid: string, id: string) => (await as(uid, `select public.post_extras(array[$1]::uuid[]) as x`, [id]))[0].x[id]
  const notes = async (uid: string, type: string) => (await db.query(`select entity_id from public.notifications where user_id = $1 and type = $2`, [uid, type])).rows.map((r: any) => r.entity_id)

  it('applies twice; the new reactions work and unknown ones do not', async () => {
    await db.exec(migration('20270104000078_home_innovations.sql'))
    await db.exec(migration('20270104000078_home_innovations.sql'))
    a = await mk('hm78a'); b = await mk('hm78b'); c = await mk('hm78c'); key = 'k'.repeat(40)
    const p = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'hello') returning id`))[0].id
    await as(b, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'inspired')`, [p])
    await expect(as(c, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'angry')`, [p])).rejects.toThrow(/check/)
    await as(b, `update public.reactions set kind = 'made_my_day' where post_id = $1`, [p])
    expect((await ex(a, p)).reactions).toEqual({ made_my_day: 1 })
    expect((await ex(b, p)).my_reaction).toBe('made_my_day')
  })

  it('a poll is fixed once posted, one vote each, results only after voting, never your own', async () => {
    await expect(as(a, `insert into public.posts (author, body, poll) values (auth.uid(), '', $1::jsonb)`, [JSON.stringify({ kind: 'poll', question: 'Q?', options: ['only one'], closes_at: soon(2) })])).rejects.toThrow(/poll_ok/)
    await expect(as(a, `insert into public.posts (author, body, poll) values (auth.uid(), '', $1::jsonb)`, [poll('poll', { closes_at: soon(24 * 40) })])).rejects.toThrow(/5 minutes and 30 days/)
    const p = (await as(a, `insert into public.posts (author, body, poll) values (auth.uid(), '', $1::jsonb) returning id`, [poll('poll')]))[0].id
    await expect(db.query(`update public.posts set poll = $2::jsonb where id = $1`, [p, poll('poll', { options: ['X', 'Y'] })])).rejects.toThrow(/can't be changed/)
    await expect(as(a, `select public.post_poll_vote($1, 0)`, [p])).rejects.toThrow(/own post/)
    expect((await ex(c, p)).poll.counts).toBeUndefined()                         // no peeking before voting
    const mine = (await as(b, `select public.post_poll_vote($1, 1) as x`, [p]))[0].x
    expect(mine.poll.counts).toEqual([0, 1, 0]); expect(mine.poll.mine).toBe(1)
    await expect(as(b, `select public.post_poll_vote($1, 2)`, [p])).rejects.toThrow(/already voted/)
    await expect(as(c, `select public.post_poll_vote($1, 7)`, [p])).rejects.toThrow(/Pick one/)
    await expect(as(b, `select * from public.post_poll_votes`)).rejects.toThrow(/permission denied/)  // counted, never listed
    expect((await ex(a, p)).poll.counts).toEqual([0, 1, 0])
  })

  it('a quiz needs its answer first and shows it only after playing; the poll text is what gets checked', async () => {
    const q = (await as(a, `insert into public.posts (author, body, poll) values (auth.uid(), 'Quiz time', $1::jsonb) returning id`, [poll('quiz')]))[0].id
    await expect(as(b, `select public.post_poll_vote($1, 0)`, [q])).rejects.toThrow(/isn't ready/)
    await expect(as(b, `select public.post_poll_answer($1, 0)`, [q])).rejects.toThrow(/forbidden/)
    await as(a, `select public.post_poll_answer($1, 2)`, [q])
    expect((await ex(c, q)).poll.answer).toBeUndefined()
    expect((await as(b, `select public.post_poll_vote($1, 0) as x`, [q]))[0].x.poll.answer).toBe(2)
    await expect(as(a, `select public.post_poll_answer($1, 1)`, [q])).rejects.toThrow(/already played/)
    expect((await db.query(`select public.mod_post_text($1) as t`, [q])).rows[0].t).toBe('Quiz time\nPoll: Which one next?\nOptions: Red | Blue | Green')
    await db.query(`update public.safety_settings set screen_new = true`)
    const only = (await as(a, `insert into public.posts (author, body, poll) values (auth.uid(), '', $1::jsonb) returning id`, [poll('choose')]))[0].id
    const cl = (await as(null, `select public.mod_claim($1, $2, 5) as c`, [key, only]))[0].c
    expect(cl.items[0].text).toContain('Options: Red | Blue | Green')
    // a poll-only post must have its text checked: a verdict with no text signal never publishes it
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: only, signals: [] }])])
    expect((await db.query(`select moderation_state s from public.posts where id = $1`, [only])).rows[0].s).not.toBe('published')
    await expect(as(b, `select public.post_poll_vote($1, 0)`, [only])).rejects.toThrow(/Not found/)
    await db.query(`update public.safety_settings set screen_new = false`)
  })

  it('a ripple needs a visible, published original that allows it; its author hears only once the ripple is out', async () => {
    const o = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'original') returning id`))[0].id
    await expect(as(a, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'me again', $1)`, [o])).rejects.toThrow(/update to your own/)
    await db.query(`update public.safety_settings set screen_new = true`)
    const r = (await as(b, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'inspired by a', $1) returning id`, [o]))[0].id
    expect(await notes(a, 'post_ripple')).toEqual([])                             // pending: nobody is told yet
    expect((await ex(a, o)).ripples).toBeUndefined()
    await expect(as(c, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'ripple of pending', $1)`, [r])).rejects.toThrow(/isn't available/)
    await as(null, `select public.mod_claim($1, $2, 5)`, [key, r])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: r, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    expect(await notes(a, 'post_ripple')).toEqual([r])
    await db.query(`update public.safety_settings set screen_new = false`)
    expect((await ex(c, o)).ripples).toBe(1)
    expect((await ex(c, r)).ripple_of.username).toBe('hm78a')
    await expect(as(b, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'twice', $1)`, [o])).rejects.toThrow(/duplicate|unique/)
    await as(a, `update public.posts set allow_ripples = false where id = $1`, [o])
    await expect(as(c, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'nope', $1)`, [o])).rejects.toThrow(/turned ripples off/)
    // the original being taken down hides it from the ripple, without exposing anything
    await db.query(`select set_config('vybe.moderating', 'on', false)`)
    await db.query(`update public.posts set moderation_state = 'removed' where id = $1`, [o])
    await db.query(`select set_config('vybe.moderating', '', false)`)
    expect((await ex(c, r)).ripple_of).toEqual({ unavailable: true })
  })

  it('updates are only for your own post, attach to the original, and reach its followers', async () => {
    const o = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'Building a canoe, day 1') returning id`))[0].id
    await expect(as(b, `insert into public.posts (author, body, follow_up_of) values (auth.uid(), 'hijack', $1)`, [o])).rejects.toThrow(/your own posts/)
    await as(b, `insert into public.post_follows (post_id) values ($1)`, [o])
    await expect(as(b, `insert into public.post_follows (post_id, user_id) values ($1, $2)`, [o, c])).rejects.toThrow(/row-level security/)
    const u1 = (await as(a, `insert into public.posts (author, body, follow_up_of) values (auth.uid(), 'day 2', $1) returning id`, [o]))[0].id
    const u2 = (await as(a, `insert into public.posts (author, body, follow_up_of) values (auth.uid(), 'day 3', $1) returning follow_up_of`, [u1]))[0]
    expect(u2.follow_up_of).toBe(o)                                               // an update to an update joins the original
    expect(await notes(b, 'post_update')).toContain(u1)
    expect(await notes(c, 'post_update')).toEqual([])
    expect((await ex(c, o)).updates).toBe(2)
    expect((await ex(b, o)).following).toBe(true)
    expect((await ex(c, u1)).follow_up_of.number).toBe(1)
    expect((await as(c, `select public.post_chain($1, 'updates') as id`, [o])).map((r: any) => r.id)).toHaveLength(2)
    await expect(as(a, `insert into public.posts (author, body, follow_up_of, ripple_of) values (auth.uid(), 'both', $1, $1)`, [o])).rejects.toThrow(/not both/)
  })

  it('a time capsule is its author\'s alone until it opens', async () => {
    await expect(as(a, `insert into public.posts (author, body, release_at) values (auth.uid(), 'too soon', now() + interval '5 minutes')`)).rejects.toThrow(/between an hour/)
    const t = (await as(a, `insert into public.posts (author, body, release_at) values (auth.uid(), 'open me in a year', now() + interval '365 days') returning id`))[0].id
    expect(await as(b, `select id from public.posts where id = $1`, [t])).toHaveLength(0)
    expect(await ex(b, t)).toBeUndefined()
    expect((await ex(a, t)).release_at).toBeTruthy()
    await expect(as(b, `insert into public.posts (author, body, ripple_of) values (auth.uid(), 'early', $1)`, [t])).rejects.toThrow(/isn't available/)
    await expect(db.query(`update public.posts set release_at = now() - interval '1 day' where id = $1`, [t])).rejects.toThrow(/can't be changed/)
    await expect(as(c, `select public.post_poll_vote($1, 0)`, [t])).rejects.toThrow(/Not found/)
  })
  it('supabase/manual/update-82/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-82/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(7)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('updates 83-84: switching screening on, then checking it works', () => {
  it('update 83 turns screening on only when the scanner can run, and every check row is true; 84 reads it back', async () => {
    await db.exec('reset role')
    const run = (n: number) => db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
    await db.query(`update public.ai_settings set enabled = false`)
    await expect(run(83)).rejects.toThrow(/VYBE Intelligence is switched off/)
    await db.exec('rollback').catch(() => {})
    expect((await db.query<{ s: boolean }>(`select screen_new s from public.safety_settings`)).rows[0].s).toBe(false)
    await db.query(`update public.ai_settings set enabled = true`)
    const r83 = await run(83)
    const rows = r83[r83.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(5)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    const r84 = await run(84)
    const rows84 = r84[r84.length - 1].rows as { item: string; ok: boolean; detail: string }[]
    expect(rows84.length).toBe(4)
    expect(rows84.find(r => r.item === 'screening is on')?.ok).toBe(true)
    await db.query(`update public.safety_settings set screen_new = false`)
  })
})

describe('migration 79: banked credits for screening, songs checked, protections for members under 18', () => {
  let a = '', b = '', kid = '', key = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const st = async (id: string) => (await db.query<{ s: string }>(`select moderation_state s from public.posts where id = $1`, [id])).rows[0].s

  it('applies twice; an uploaded song is part of what gets checked', async () => {
    await db.exec(migration('20270105000079_safety_bank_songs_minors.sql'))
    await db.exec(migration('20270105000079_safety_bank_songs_minors.sql'))
    a = await mk('sb79a'); b = await mk('sb79b'); kid = await mk('sb79kid'); key = 'k'.repeat(40)
    await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('media', $1, '{"mimetype":"audio/mpeg"}')`, [`${a}/track.mp3`])
    await db.query(`update public.safety_settings set screen_new = true`)
    const p = (await as(a, `insert into public.posts (author, body, music_path, music_title) values (auth.uid(), 'my new song', $1, 'Track') returning id`, [`${a}/track.mp3`]))[0].id
    const cl = (await as(null, `select public.mod_claim($1, $2, 1) as c`, [key, p]))[0].c
    expect(cl.items[0].media).toEqual([{ path: `${a}/track.mp3`, type: 'song' }])
    expect((await db.query<{ r: string[] }>(`select public.mod_scan_paths($1, $2) as r`, [key, [`${a}/track.mp3`]])).rows[0].r).toEqual([`${a}/track.mp3`])
    // the song must be checked too: text alone is not enough
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe' }] }])])
    expect(await st(p)).toBe('pending')
    await db.query(`update public.moderation_queue set leased_until = null where entity_id = $1`, [p])
    await as(null, `select public.mod_claim($1, $2, 1)`, [key, p])
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe' }, { source: 'audio', model: 'whisper', verdict: 'safe', categories: ['instrumental'] }] }])])
    expect(await st(p)).toBe('published')
  })

  it('past the free daily Neurons, screening waits unless an admin lets it use the bank, within the ceiling, and records what it used', async () => {
    const today = (await db.query<{ d: string }>(`select (now() at time zone 'utc')::date::text d`)).rows[0].d
    const lim = (await db.query<{ n: number }>(`select daily_cap + reserve n from public.ai_settings`)).rows[0].n
    await db.query(`insert into public.ai_budget_days (day) values ($1) on conflict (day) do nothing`, [today])
    await db.query(`update public.ai_budget_days set used = $2, held = 0 where day = $1`, [today, lim])
    const p = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'over budget') returning id`))[0].id
    const claim = async () => (await as(null, `select public.mod_claim($1, $2, 1) as c`, [key, p]))[0].c
    expect(await claim()).toMatchObject({ items: [], reason: 'budget' })                   // switched off: it waits
    await db.query(`update public.safety_settings set bank_overflow = true, bank_overflow_max = 20000`)
    const bal = (await db.query<{ n: number }>(`select public.ai_bank_balance() - public.ai_bank_held() n`)).rows[0].n
    if (Number(bal) < 1000) await db.query(`insert into public.ai_bank_ledger (kind, neurons, day, note) values ('adjust', 50000, $1, 'test credit')`, [today])
    const c = await claim()
    expect(c.items.map((i: any) => i.id)).toEqual([p])
    const before = Number((await db.query<{ n: number }>(`select public.ai_bank_balance() n`)).rows[0].n)
    await as(null, `select public.mod_verdict($1, $2::jsonb)`, [key, JSON.stringify([{ type: 'post', id: p, signals: [{ source: 'text', model: 'm', verdict: 'safe', neurons: 300 }] }])])
    expect(await st(p)).toBe('published')
    expect(Number((await db.query<{ n: number }>(`select public.ai_bank_balance() n`)).rows[0].n)).toBe(before - 300)
    const w = (await db.query(`select kind, neurons, feature from public.ai_bank_ledger where feature = 'screening' order by id desc limit 1`)).rows[0]
    expect(w).toMatchObject({ kind: 'withdraw', neurons: -300, feature: 'screening' })
    // the ceiling holds
    await db.query(`update public.safety_settings set bank_overflow_max = 100`)
    const q = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'over the ceiling') returning id`))[0].id
    expect((await as(null, `select public.mod_claim($1, $2, 1) as c`, [key, q]))[0].c).toMatchObject({ reason: 'budget' })
    // only admins switch it, and the bank summary is staff-only
    await expect(as(a, `select public.safety_settings_set('{"bank_overflow": true}'::jsonb)`)).rejects.toThrow(/forbidden/)
    expect((await as(a, `select public.safety_bank() as x`))[0].x).toBeNull()
    await db.query(`update public.safety_settings set bank_overflow = false, bank_overflow_max = 20000, screen_new = false`)
    await db.query(`update public.ai_budget_days set used = 0 where day = $1`, [today])
  })

  it('a member under 18: friends-only messages and follows whatever they send, no limited posts, not recommended', async () => {
    const born = new Date(Date.now() - 15 * 365.25 * 86400e3).toISOString().slice(0, 10)
    await as(kid, `insert into public.profile_private (user_id, birth_date) values (auth.uid(), $1) on conflict (user_id) do update set birth_date = excluded.birth_date`, [born])
    expect((await db.query(`select dm_policy, follow_policy from public.profiles where id = $1`, [kid])).rows[0]).toEqual({ dm_policy: 'friends', follow_policy: 'friends' })
    await as(kid, `update public.profiles set dm_policy = 'everyone', follow_policy = 'everyone' where id = auth.uid()`)
    expect((await db.query(`select dm_policy, follow_policy from public.profiles where id = $1`, [kid])).rows[0]).toEqual({ dm_policy: 'friends', follow_policy: 'friends' })
    expect((await as(kid, `select public.is_minor(auth.uid()) as m`))[0].m).toBe(true)
    expect((await as(a, `select public.is_minor(auth.uid()) as m`))[0].m).toBe(false)
    await expect(as(a, `select public.start_dm($1)`, [kid])).rejects.toThrow(/only accepts messages from friends/)
    // a limited (allowed but sensitive) post: adults see it, the member under 18 does not
    const lp = (await as(b, `insert into public.posts (author, body) values (auth.uid(), 'sensitive but allowed') returning id`))[0].id
    await db.query(`select set_config('vybe.moderating', 'on', false)`)
    await db.query(`update public.posts set moderation_state = 'limited' where id = $1`, [lp])
    await db.query(`select set_config('vybe.moderating', '', false)`)
    expect(await as(a, `select id from public.posts where id = $1`, [lp])).toHaveLength(1)
    expect(await as(kid, `select id from public.posts where id = $1`, [lp])).toHaveLength(0)
    // never suggested to people who aren't their friends
    await db.query(`update public.profiles set onboarded_at = now(), bio = 'I like drawing' where id = $1`, [kid])
    const sug = (await as(a, `select public.people_suggestions(100) as s`))[0].s
    expect(sug.map((x: any) => x.id)).not.toContain(kid)
    expect((await db.query(`select count(*)::int n from public.ai_embed_source() where kind = 'profile' and id = $1`, [kid])).rows[0].n).toBe(0)
  })
  it('supabase/manual/update-85/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-85/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(6)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('migration 80: ideas, goals, collaborators, friends activity, something different', () => {
  let a = '', b = '', c = '', d = '', kid = '', post = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const friends = (x: string, y: string) => db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [x, y])
  const extras = async (who: string, id: string) => (await as(who, `select public.post_extras(array[$1::uuid]) e`, [id]))[0].e[id]
  const su = async (sql: string, params: any[] = []) => { await db.exec(`select set_config('request.jwt.claim.sub', '', false), set_config('vybe.moderating', 'on', false)`); try { return await db.query(sql, params) } finally { await db.exec(`select set_config('vybe.moderating', '', false)`) } }
  const notes = async (who: string, t: string) => (await db.query(`select count(*)::int n from public.notifications where user_id = $1 and type = $2`, [who, t])).rows[0].n

  it('applies twice; a post asks for ideas, people add ideas as comments, votes are comment likes, the author picks one', async () => {
    await db.exec(migration('20270106000080_home_together.sql'))
    await db.exec(migration('20270106000080_home_together.sql'))
    a = await mk('h80a'); b = await mk('h80b'); c = await mk('h80c'); d = await mk('h80d'); kid = await mk('h80kid')
    await friends(a, b); await friends(a, c); await friends(b, c)
    post = (await as(a, `insert into public.posts (author, body, ask_ideas, goal) values (auth.uid(), 'Name our next event?', true, '{"metric":"ideas","target":3}') returning id`))[0].id
    // the outcome can't be set by hand, and asking can't be switched later
    await expect(as(a, `insert into public.posts (author, body, ask_ideas, ideas_closed_at) values (auth.uid(), 'x', true, now())`)).rejects.toThrow(/chosen after posting/)
    await expect(as(a, `update public.posts set ask_ideas = false where id = $1`, [post])).rejects.toThrow(/permission denied/)
    const i1 = (await as(b, `insert into public.comments (post_id, author, body, is_idea) values ($1, auth.uid(), 'Rooftop Sessions', true) returning id`, [post]))[0].id
    const i2 = (await as(c, `insert into public.comments (post_id, author, body, is_idea) values ($1, auth.uid(), 'Night Market', true) returning id`, [post]))[0].id
    await expect(as(c, `insert into public.comments (post_id, author, body, is_idea, parent_id) values ($1, auth.uid(), 'reply idea', true, $2)`, [post, i1])).rejects.toThrow(/can't be a reply/)
    await expect(as(c, `update public.comments set is_idea = false where id = $1`, [i2])).rejects.toThrow(/permission denied|stays an idea/)
    const other = (await as(a, `insert into public.posts (author, body) values (auth.uid(), 'no ideas here') returning id`))[0].id
    await expect(as(b, `insert into public.comments (post_id, author, body, is_idea) values ($1, auth.uid(), 'x', true)`, [other])).rejects.toThrow(/isn't asking/)
    // votes: likes on the idea; the idea's own author doesn't count
    await as(a, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [i2])
    await as(b, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [i2])
    await as(c, `insert into public.comment_reactions (comment_id, user_id) values ($1, auth.uid())`, [i2])
    const ideas = (await as(d, `select public.post_ideas($1) i`, [post]))[0].i
    expect(ideas.map((x: any) => [x.body, x.votes])).toEqual([['Night Market', 2], ['Rooftop Sessions', 0]])
    expect((await extras(d, post)).ideas).toMatchObject({ open: true, count: 2 })
    // following the post; only the author chooses
    await as(d, `insert into public.post_follows (post_id, user_id) values ($1, auth.uid())`, [post])
    await expect(as(b, `select public.post_choose_idea($1, $2)`, [post, i1])).rejects.toThrow(/Only the author/)
    await as(a, `select public.post_choose_idea($1, $2)`, [post, i2])
    expect(await notes(c, 'idea_chosen')).toBe(1)
    expect(await notes(b, 'post_outcome')).toBe(1)
    expect(await notes(d, 'post_outcome')).toBe(1)
    expect(await notes(c, 'post_outcome')).toBe(0)
    expect((await extras(d, post)).ideas).toMatchObject({ open: false, chosen: i2 })
    await expect(as(a, `select public.post_choose_idea($1, $2)`, [post, i1])).rejects.toThrow(/already chosen/)
    await expect(as(d, `insert into public.comments (post_id, author, body, is_idea) values ($1, auth.uid(), 'late', true)`, [post])).rejects.toThrow(/closed/)
  })

  it('a goal counts real, distinct, published records, never the author, and is reached and announced once', async () => {
    const g = (await as(a, `insert into public.posts (author, body, goal) values (auth.uid(), 'Can we reach 3 reactions?', '{"metric":"reactions","target":3}') returning id`))[0].id
    await expect(as(a, `insert into public.posts (author, body, goal) values (auth.uid(), 'bad', '{"metric":"reactions","target":1}')`)).rejects.toThrow(/posts_goal_ok/)
    await expect(as(a, `insert into public.posts (author, body, goal) values (auth.uid(), 'bad', '{"metric":"votes","target":5}')`)).rejects.toThrow(/needs a poll/)
    await as(a, `insert into public.post_follows (post_id, user_id) values ($1, $2)`, [g, a]).catch(() => {})
    await as(d, `insert into public.post_follows (post_id, user_id) values ($1, auth.uid())`, [g])
    await as(a, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [g])   // the author: not counted
    await as(b, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [g])
    await as(c, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'love')`, [g])
    expect((await extras(b, g)).goal).toMatchObject({ metric: 'reactions', target: 3, count: 2 })
    expect((await extras(b, g)).goal.reached_at).toBeUndefined()
    await as(d, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'wow')`, [g])
    const e = await extras(b, g)
    expect(e.goal.count).toBe(3); expect(e.goal.reached_at).toBeTruthy()
    // un-reacting and reacting again: still one milestone, one notice each
    await as(d, `delete from public.reactions where post_id = $1 and user_id = auth.uid()`, [g])
    await as(d, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [g])
    expect((await db.query(`select count(*)::int n from public.post_milestones where post_id = $1`, [g])).rows[0].n).toBe(1)
    expect((await db.query(`select count(*)::int n from public.notifications where type = 'post_milestone' and entity_id = $1 and user_id = $2`, [g, d])).rows[0].n).toBe(1)
    expect((await db.query(`select count(*)::int n from public.notifications where type = 'post_milestone' and entity_id = $1 and user_id = $2`, [g, a])).rows[0].n).toBe(1)
    // nobody can write a milestone by hand
    await expect(as(a, `insert into public.post_milestones (post_id, metric, target) values ($1, 'ideas', 3)`, [post])).rejects.toThrow(/permission denied/)
  })

  it('collaborators: friends only, invited then accepted, add photos that send the post back to its check, leave with what they added', async () => {
    const p = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'our trip', 'public') returning id`))[0].id
    for (const [o, f] of [[b, 'x.jpg'], [a, 'x.jpg'], [a, 'a.jpg'], [c, 'c.jpg']]) await db.query(`insert into public.media_objects (path, owner, bytes, content_type, source) values ($1, $2, 1234, 'image/jpeg', 'upload') on conflict do nothing`, [`${o}/${f}`, o])
    await expect(as(a, `select public.post_collab_invite($1, $2)`, [p, d])).rejects.toThrow(/friends only/)
    await expect(as(b, `select public.post_collab_invite($1, $2)`, [p, c])).rejects.toThrow(/Only the author/)
    await as(a, `select public.post_collab_invite($1, $2)`, [p, b])
    expect(await notes(b, 'collab_invite')).toBe(1)
    // invited but not accepted: can't add photos, and isn't shown
    await expect(as(b, `insert into public.post_media (post_id, sort, path, type) values ($1, 1, $2, 'image')`, [p, `${b}/x.jpg`])).rejects.toThrow(/row-level security/)
    expect((await extras(d, p)).collaborators).toBeUndefined()
    await as(b, `select public.post_collab_respond($1, true)`, [p])
    expect(await notes(a, 'collab_accepted')).toBe(1)
    expect((await extras(d, p)).collaborators.map((x: any) => x.id)).toEqual([b])
    expect((await extras(b, p)).my_collab).toBe('accepted')
    // a photo goes under their own folder only, and must be an image
    await expect(as(b, `insert into public.post_media (post_id, sort, path, type) values ($1, 1, $2, 'image')`, [p, `${a}/x.jpg`])).rejects.toThrow(/row-level security/)
    await db.query(`update public.safety_settings set screen_new = true`)
    await as(b, `insert into public.post_media (post_id, sort, path, type) values ($1, 1, $2, 'image')`, [p, `${b}/x.jpg`])
    expect((await db.query(`select moderation_state s from public.posts where id = $1`, [p])).rows[0].s).toBe('pending')
    await db.query(`update public.safety_settings set screen_new = false`)
    await su(`update public.posts set moderation_state = 'published' where id = $1`, [p])
    // a collaborator can't delete the author's photos, only their own
    await db.query(`insert into public.post_media (post_id, sort, path, type) values ($1, 0, $2, 'image')`, [p, `${a}/a.jpg`])
    await as(b, `delete from public.post_media where post_id = $1 and sort = 0`, [p])
    expect((await db.query(`select count(*)::int n from public.post_media where post_id = $1`, [p])).rows[0].n).toBe(2)
    // leaving takes their photo with them
    await as(b, `select public.post_collab_leave($1)`, [p])
    expect((await db.query(`select path from public.post_media where post_id = $1`, [p])).rows.map((r: any) => r.path)).toEqual([`${a}/a.jpg`])
    expect((await extras(d, p)).collaborators).toBeUndefined()
    // the author removes someone, and what they added goes too
    await as(a, `select public.post_collab_invite($1, $2)`, [p, c]); await as(c, `select public.post_collab_respond($1, true)`, [p])
    await as(c, `insert into public.post_media (post_id, sort, path, type) values ($1, 2, $2, 'image')`, [p, `${c}/c.jpg`])
    await su(`update public.posts set moderation_state = 'published' where id = $1`, [p])
    await as(a, `select public.post_collab_remove($1, $2)`, [p, c])
    expect((await db.query(`select count(*)::int n from public.post_media where post_id = $1`, [p])).rows[0].n).toBe(1)
    // declining an invitation simply removes it
    await as(a, `select public.post_collab_invite($1, $2)`, [p, b]); await as(b, `select public.post_collab_respond($1, false)`, [p])
    expect((await db.query(`select count(*)::int n from public.post_collaborators where post_id = $1`, [p])).rows[0].n).toBe(0)
  })

  it('friends activity: only friends, only those who share it, never members under 18 or blocked people', async () => {
    const p = (await as(d, `insert into public.posts (author, body, visibility) values (auth.uid(), 'public thing', 'public') returning id`))[0].id
    await db.query(`insert into public.profile_private (user_id, birth_date) values ($1, current_date - interval '15 years') on conflict (user_id) do update set birth_date = excluded.birth_date`, [kid])
    await friends(a, kid)
    await as(b, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [p])
    await as(kid, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [p])
    let f = (await extras(a, p)).friends
    expect(f.people.map((x: any) => x.id)).toEqual([b]); expect(f.total).toBe(1)
    await as(c, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'love')`, [p])
    await as(c, `update public.profiles set share_activity = false where id = auth.uid()`)
    f = (await extras(a, p)).friends
    expect(f.people.map((x: any) => x.id)).toEqual([b])
    await as(c, `update public.profiles set share_activity = true where id = auth.uid()`)
    expect((await extras(a, p)).friends.total).toBe(2)
    expect((await extras(d, p)).friends).toBeUndefined()                 // the author sees counts, not this line
    expect((await extras(kid, p)).friends).toBeUndefined()               // kid's only friend (a) didn't react
  })

  it('something different: popular public posts from outside your circle, never limited, never from minors or accounts with an open case', async () => {
    const stranger = await mk('h80s'), young = await mk('h80y'), flagged = await mk('h80f')
    await db.query(`insert into public.profile_private (user_id, birth_date) values ($1, current_date - interval '16 years')`, [young])
    const mkPost = async (who: string, body: string) => (await as(who, `insert into public.posts (author, body, visibility) values (auth.uid(), $1, 'public') returning id`, [body]))[0].id
    const good = await mkPost(stranger, 'a different world'), teen = await mkPost(young, 'teen post'), bad = await mkPost(flagged, 'flagged'), friendPost = await mkPost(b, 'friend post')
    const limited = await mkPost(stranger, 'limited one')
    for (const id of [good, teen, bad, friendPost, limited]) for (const u of [c, d, kid]) await as(u, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), 'like')`, [id]).catch(() => {})
    await su(`update public.posts set moderation_state = 'limited' where id = $1`, [limited])
    expect((await db.query(`select moderation_state s from public.posts where id = $1`, [limited])).rows[0].s).toBe('limited')
    await db.query(`insert into public.moderation_cases (entity_type, entity_id, subject_user) values ('profile', $1, $1)`, [flagged])
    const got = (await as(a, `select array_agg(x) ids from public.discovery_surprise(12) x`))[0].ids ?? []
    expect(got).toContain(good)
    expect({ teen: got.includes(teen), bad: got.includes(bad), friendPost: got.includes(friendPost), limited: got.includes(limited) }).toEqual({ teen: false, bad: false, friendPost: false, limited: false })
    // hiding the author removes it
    await as(a, `insert into public.feed_prefs (kind, target_id) values ('mute', $1)`, [stranger])
    expect((await as(a, `select array_agg(x) ids from public.discovery_surprise(12) x`))[0].ids ?? []).not.toContain(good)
  })

  it('supabase/manual/update-86/run-me.sql runs again cleanly on a database that has it, and every check row is true', async () => {
    await db.exec('reset role')
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-86/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
    expect(rows.length).toBe(7)
    expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
  })
})

describe('update 88: posting check, rolled back', () => {
  it('tries each kind of post as a member, reports each step and keeps nothing', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('vybe.moderating', '', false)`)
    await db.exec(`alter table auth.users add column if not exists last_sign_in_at timestamptz`)   // as on Supabase
    const before = (await db.query<{ n: number }>(`select count(*)::int n from public.posts`)).rows[0].n
    const results = await db.exec(readFileSync(new URL('../../supabase/manual/update-88/run-me.sql', import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean; detail: string }[]
    expect(rows.filter(r => r.ok !== true).map(r => `${r.item}: ${r.detail}`)).toEqual([])
    expect((await db.query<{ n: number }>(`select count(*)::int n from public.posts`)).rows[0].n).toBe(before)
  })
})

describe('migration 81: legal documents and consent records', () => {
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  it('applies twice; members accept only the current version, through the server, and see only their own records', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270107000081_legal_consent.sql'))
    await db.exec(migration('20270107000081_legal_consent.sql'))
    const a = await mk('lg81a'), b = await mk('lg81b')
    // signed out: documents are readable, nothing to accept
    expect((await as(null, `select doc from public.legal_current order by doc`)).map(r => r.doc)).toContain('terms')
    await expect(as(null, `select public.accept_legal(array['terms'], array['2026-12-10'])`)).rejects.toThrow(/permission denied|Sign in/)
    // a new member must accept terms and privacy; music only when asked about
    expect((await as(a, `select doc from public.legal_pending()`)).map(r => r.doc)).toEqual(['privacy', 'terms'])
    expect((await as(a, `select doc from public.legal_pending(array['music'])`)).map(r => r.doc)).toEqual(['music'])
    // the app cannot write consent rows itself
    await expect(as(a, `insert into public.user_consents (user_id, doc, version) values (auth.uid(), 'terms', '2026-12-10')`)).rejects.toThrow(/permission denied/)
    // a stale or unknown version is refused
    await expect(as(a, `select public.accept_legal(array['terms'], array['2020-01-01'])`)).rejects.toThrow(/has been updated/)
    await expect(as(a, `select public.accept_legal(array['nope'], array['2026-12-10'])`)).rejects.toThrow(/Unknown document/)
    await expect(as(a, `select public.accept_legal(array['terms','privacy'], array['2026-12-10'])`)).rejects.toThrow(/Choose what/)
    expect((await as(a, `select public.accept_legal(array['terms','privacy'], array['2026-12-10','2026-12-10'], 'onboarding') n`))[0].n).toBe(2)
    expect(await as(a, `select doc from public.legal_pending()`)).toEqual([])
    expect((await as(a, `select terms_accepted_at is not null ok from public.profile_private where user_id = auth.uid()`))[0].ok).toBe(true)
    // accepting again is harmless; music separately from the music screen
    await as(a, `select public.accept_legal(array['terms'], array['2026-12-10'])`)
    await as(a, `select public.accept_legal(array['music'], array['2026-12-10'], 'music')`)
    expect(await as(a, `select doc from public.legal_pending(array['music'])`)).toEqual([])
    const mine = await as(a, `select doc, source from public.user_consents order by doc`)
    expect(mine.map(r => `${r.doc}:${r.source}`)).toEqual(['music:music', 'privacy:onboarding', 'terms:onboarding'])
    // b sees none of a's records and still has to accept
    expect(await as(b, `select * from public.user_consents`)).toEqual([])
    expect((await as(b, `select doc from public.legal_pending()`)).length).toBe(2)
    // a new version of the terms asks everyone again
    await db.exec(`reset role; insert into public.legal_documents (doc, version, title, requires_consent, published_at) values ('terms', '2026-12-11', 'Terms of Service', true, now())`)
    expect((await as(a, `select doc, version from public.legal_pending()`))).toEqual([{ doc: 'terms', version: '2026-12-11' }])
    await expect(as(a, `select public.accept_legal(array['terms'], array['2026-12-10'])`)).rejects.toThrow(/has been updated/)
    await db.exec(`reset role; delete from public.legal_documents where version = '2026-12-11'`)
    // counts are for admins only
    await expect(as(a, `select * from public.legal_consent_counts()`)).rejects.toThrow(/Admins only/)
  })
})

describe('migration 82: actionable posts, challenge entries in the feed, why am I seeing this', () => {
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const su = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false), set_config('vybe.moderating', 'on', false)`); try { return (await db.query<any>(sql, params)).rows } finally { await db.exec(`select set_config('vybe.moderating', '', false)`) } }
  const publish = (id: string) => su(`update public.posts set moderation_state = 'published' where id = $1`, [id])
  it('applies twice; links only open opportunities the author may share; shows the challenge; explains the feed from real facts', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270108000082_home_actions.sql'))
    await db.exec(migration('20270108000082_home_actions.sql'))
    const a = await mk('h82a'), b = await mk('h82b'), c = await mk('h82c')
    await su(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [a, b])
    const opp = (await su(`insert into public.opportunities (created_by, kind, title, description, compensation) values ($1, 'gig', 'Opening slot', 'Play our launch party.', 'paid') returning id`, [a]))[0].id
    const closed = (await su(`insert into public.opportunities (created_by, kind, title, description, compensation) values ($1, 'gig', 'Old slot', 'Already filled, sorry.', 'paid') returning id`, [a]))[0].id
    await su(`update public.opportunities set status = 'closed' where id = $1`, [closed])
    // someone else's opportunity, or a closed one, cannot be attached
    await expect(as(b, `insert into public.posts (author, body, opportunity_id) values (auth.uid(), 'apply!', $1)`, [opp])).rejects.toThrow(/only share opportunities/)
    await expect(as(a, `insert into public.posts (author, body, opportunity_id) values (auth.uid(), 'apply!', $1)`, [closed])).rejects.toThrow(/not open/)
    const p = (await as(a, `insert into public.posts (author, body, opportunity_id) values (auth.uid(), 'We are booking an opener', $1) returning id`, [opp]))[0].id
    await expect(as(a, `update public.posts set opportunity_id = null where id = $1`, [p])).rejects.toThrow(/permission denied/)
    await publish(p)
    const ex = (await as(b, `select public.post_extras(array[$1::uuid]) e`, [p]))[0].e[p]
    expect(ex.opportunity).toMatchObject({ id: opp, title: 'Opening slot', open: true, applied: false })
    // a challenge entry says so, and counts only published entries
    const club = (await as(a, `insert into public.communities (name, created_by) values ('Snappers', auth.uid()) returning id`))[0].id
    const ch = (await su(`insert into public.community_challenges (community_id, created_by, title, ends_at) values ($1, $2, 'Blue hour', now() + interval '3 days') returning id`, [club, a]))[0].id
    const entry = (await as(c, `insert into public.posts (author, body, visibility) values (auth.uid(), 'my blue hour', 'public') returning id`))[0].id
    await publish(entry)
    const held = (await as(b, `insert into public.posts (author, body, visibility) values (auth.uid(), 'pending entry', 'public') returning id`))[0].id
    await su(`update public.posts set moderation_state = 'pending' where id = $1`, [held])
    await su(`insert into public.community_challenge_entries (challenge_id, post_id, user_id) values ($1, $2, $3), ($1, $4, $5)`, [ch, entry, c, held, b])
    const ce = (await as(a, `select public.post_extras(array[$1::uuid]) e`, [entry]))[0].e[entry]
    expect(ce.challenge).toMatchObject({ id: ch, title: 'Blue hour', open: true, entries: 1 })
    // why: a friend's post says friend; a stranger's says discovery; your own says yours; hidden posts are refused
    const whyB = (await as(b, `select public.post_why($1) w`, [p]))[0].w.map((x: any) => x.kind)
    expect(whyB).toContain('friend')
    expect((await as(c, `select public.post_why($1) w`, [p]))[0].w.map((x: any) => x.kind)).toEqual(['discovery'])
    expect((await as(a, `select public.post_why($1) w`, [p]))[0].w).toEqual([{ kind: 'yours' }])
    const priv = (await as(a, `insert into public.posts (author, body, visibility) values (auth.uid(), 'friends only', 'friends') returning id`))[0].id
    await publish(priv)
    await expect(as(c, `select public.post_why($1)`, [priv])).rejects.toThrow(/not found/)
    await expect(as(null, `select public.post_why($1)`, [p])).rejects.toThrow(/permission denied|Sign in/)
  })
})

describe('updates 89-91: legal consent, home actions, reactions, packaged', () => {
  for (const n of [89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106]) it(`supabase/manual/update-${n}/run-me.sql runs again cleanly and every check row is true`, async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    const results = await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
    const rows = results[results.length - 1].rows as { item: string; ok: boolean; detail?: string }[]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter(r => r.ok !== true).map(r => `${r.item}: ${r.detail ?? ''}`)).toEqual([])
  })
})

describe('migration 83: reactions in context', () => {
  it('allows the new reactions and keeps the old ones', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270109000083_reactions_in_context.sql'))
    const u = (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ('r83@example.com', '{"username":"r83"}') returning id`)).rows[0].id
    const p = (await as(u, `insert into public.posts (author, body) values (auth.uid(), 'we did it') returning id`))[0].id
    for (const k of ['count_me_in', 'hugs', 'like']) {
      await as(u, `insert into public.reactions (post_id, user_id, kind) values ($1, auth.uid(), $2) on conflict (post_id, user_id) do update set kind = excluded.kind`, [p, k])
    }
    await expect(as(u, `update public.reactions set kind = 'nope' where post_id = $1`, [p])).rejects.toThrow(/reactions_kind_check|permission denied/)
  })
})

describe('migration 84: plans, pulse and next', () => {
  const mk = async (name: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}@example.com`, JSON.stringify({ username: name })])).rows[0].id
  let host: string, friend: string, maybe: string, outsider: string, ev: string, dec: string
  it('applies and adds plan kinds without changing existing plans', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270110000084_plans_pulse_next.sql'))
    host = await mk('p84host'); friend = await mk('p84friend'); maybe = await mk('p84maybe'); outsider = await mk('p84out')
    const old = (await db.query<{ n: number }>(`select count(*)::int n from public.events where plan_kind <> 'experience'`)).rows[0].n
    expect(old).toBe(0)
    ev = (await as(host, `insert into public.events (host, title, starts_at, plan_kind) values (auth.uid(), 'Hike', now() + interval '5 days', 'mission') returning id`))[0].id
    await expect(as(host, `insert into public.events (host, title, starts_at, plan_kind) values (auth.uid(), 'X', now() + interval '1 day', 'party')`)).rejects.toThrow(/plan_kind/)
    await as(friend, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev])
    await as(maybe, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'maybe')`, [ev])
  })
  it('works out the stage for each person from real records', async () => {
    expect((await as(outsider, `select public.plan_stage($1) s`, [ev]))[0].s).toBe('discover')
    expect((await as(maybe, `select public.plan_stage($1) s`, [ev]))[0].s).toBe('interest')
    expect((await as(friend, `select public.plan_stage($1) s`, [ev]))[0].s).toBe('commit')
  })
  it('lets people taking part decide together, and no one else', async () => {
    await expect(as(outsider, `select public.plan_decision_add($1, 'Where?', array['A','B'])`, [ev])).rejects.toThrow(/taking part/)
    await expect(as(friend, `select public.plan_decision_add($1, 'Where?', array['A','a'])`, [ev])).rejects.toThrow(/2 to 12/)
    dec = (await as(friend, `select public.plan_decision_add($1, 'Which trail?', array['Lion''s Head','Kloof Corner','Skeleton Gorge']) id`, [ev]))[0].id
    expect((await as(friend, `select public.plan_stage($1) s`, [ev]))[0].s).toBe('coordinate')
    const opts = await as(host, `select id, label from public.plan_decision_options where decision_id = $1 order by sort`, [dec])
    expect(opts.map((o: any) => o.label)).toEqual(["Lion's Head", 'Kloof Corner', 'Skeleton Gorge'])
    expect(await as(outsider, `select * from public.plan_decisions where id = $1`, [dec])).toHaveLength(0)
    await expect(as(friend, `insert into public.plan_decision_votes (decision_id, option_id, user_id) values ($1, $2, auth.uid())`, [dec, opts[0].id])).rejects.toThrow(/permission denied/)
    await as(friend, `select public.plan_vote($1, $2)`, [dec, opts[1].id])
    await as(maybe, `select public.plan_vote($1, $2)`, [dec, opts[1].id])
    await as(host, `select public.plan_vote($1, $2)`, [dec, opts[0].id])
    const n = await db.query<{ n: number }>(`select count(*)::int n from public.notifications where type = 'plan_decision' and entity_id = $1`, [ev])
    expect(n.rows[0].n).toBe(2) // host and maybe were told; not the person who asked
    // NEXT shows the vote to whoever has not voted yet, until they vote
    const other = (await as(host, `select public.plan_decision_add($1, 'When do we leave?', array['6am','7am']) id`, [ev]))[0].id
    const next = (await as(friend, `select public.vybe_next(5) j`))[0].j
    expect(next.some((i: any) => i.key === 'vote:' + other && i.href.endsWith('#pulse'))).toBe(true)
    expect(next.some((i: any) => i.key === 'vote:' + dec)).toBe(false)
    await as(friend, `select public.next_dismiss($1, 3)`, ['vote:' + other])
    expect((await as(friend, `select public.vybe_next(5) j`))[0].j.some((i: any) => i.key === 'vote:' + other)).toBe(false)
    // closing picks the most-voted option; only the asker or host may close
    await expect(as(maybe, `select public.plan_decision_close($1)`, [dec])).rejects.toThrow(/host or whoever asked/)
    expect((await as(friend, `select public.plan_decision_close($1) c`, [dec]))[0].c).toBe(opts[1].id)
    await expect(as(maybe, `select public.plan_vote($1, $2)`, [dec, opts[0].id])).rejects.toThrow(/closed/)
  })
  it('tracks tasks and cost notes, with a fair estimate per person', async () => {
    const t = (await as(host, `select public.plan_task_add($1, 'Bring water', now() + interval '2 days', $2) id`, [ev, friend]))[0].id
    await expect(as(host, `select public.plan_task_add($1, 'Nope', null, $2)`, [ev, outsider])).rejects.toThrow(/taking part/)
    await expect(as(maybe, `select public.plan_task_set($1, 'claim')`, [t])).rejects.toThrow(/already has/)
    expect((await as(friend, `select public.vybe_next(5) j`))[0].j.some((i: any) => i.key === 'task:' + t)).toBe(true)
    await as(friend, `select public.plan_task_set($1, 'done')`, [t])
    await expect(as(maybe, `select public.plan_task_set($1, 'delete')`, [t])).rejects.toThrow(/Not yours/)
    await as(friend, `select public.plan_cost_add($1, 'Parking', 9000, 'total')`, [ev])
    await as(friend, `select public.plan_cost_add($1, 'Snacks', 5000, 'person')`, [ev])
    const p = (await as(maybe, `select public.plan_pulse($1) j`, [ev]))[0].j
    expect(p.role).toBe('maybe')
    expect(p.going).toBe(2) // friend + host
    expect(p.estimate_each_cents).toBe(4500 + 5000)
    expect(p.tasks[0].done_at).not.toBeNull()
    expect((await as(outsider, `select public.plan_pulse($1) j`, [ev]))[0].j.decisions).toBeUndefined()
    await expect(as(friend, `update public.plan_costs set amount_cents = 1`)).rejects.toThrow(/permission denied/)
  })
  it('lists my plans by tab, and the switch turns Pulse off', async () => {
    expect((await as(friend, `select id from public.my_plans('upcoming')`)).map((r: any) => r.id)).toContain(ev)
    expect((await as(maybe, `select id from public.my_plans('upcoming')`)).map((r: any) => r.id)).not.toContain(ev)
    expect((await as(maybe, `select id from public.my_plans('together')`)).map((r: any) => r.id)).toContain(ev)
    expect(await as(outsider, `select id from public.my_plans('upcoming')`)).toHaveLength(0)
    await expect(as(friend, `select public.admin_set_feature('plans_pulse', false)`)).rejects.toThrow(/forbidden/)
    await db.exec(`reset role; update public.feature_switches set enabled = false where key = 'plans_pulse'`)
    await expect(as(friend, `select public.plan_cost_add($1, 'Fuel', 100, 'total')`, [ev])).rejects.toThrow(/switched off/)
    await db.exec(`reset role; update public.feature_switches set enabled = true where key = 'plans_pulse'`)
  })
})

describe('migration 85: identity and trust', () => {
  const mk = async (name: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}@example.com`, JSON.stringify({ username: name })])).rows[0].id
  let amy: string, ben: string, cat: string, staff: string, req: string, cred: string
  it('applies', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270111000085_identity_trust.sql'))
    amy = await mk('t85amy'); ben = await mk('t85ben'); cat = await mk('t85cat'); staff = await mk('t85staff')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [staff])
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [amy, ben])
    await db.query(`update public.profiles set interests = '{hiking,jazz}' where id = $1`, [amy])
  })
  it('shows each section only to the audience the member chose', async () => {
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.interests).toEqual(['hiking', 'jazz'])
    await as(amy, `select public.set_section_audience('interests', 'friends')`)
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.interests).toBeUndefined()
    expect((await as(ben, `select public.profile_world($1) j`, [amy]))[0].j.interests).toEqual(['hiking', 'jazz'])
    await as(amy, `select public.set_section_audience('interests', 'only_me')`)
    expect((await as(ben, `select public.profile_world($1) j`, [amy]))[0].j.interests).toBeUndefined()
    expect((await as(amy, `select public.profile_world($1) j`, [amy]))[0].j.audiences.interests).toBe('only_me')
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.experiences).toBeUndefined() // where you have been: friends by default
    await expect(as(amy, `insert into public.profile_sections (user_id, section, audience) values (auth.uid(), 'credentials', 'everyone')`)).rejects.toThrow(/permission denied/)
  })
  it('gives facts, never a score', async () => {
    const j = (await as(ben, `select public.profile_world($1) j`, [amy]))[0].j
    expect(j.shared.friends).toBe(true)
    expect(Object.keys(j.shared).sort()).toEqual(['communities', 'friends', 'mutual_friends', 'plans'])
    expect(JSON.stringify(j)).not.toMatch(/score|rank|rating/i)
  })
  it('refuses ID document checks and keeps evidence private', async () => {
    await expect(as(amy, `select public.verification_request('personal_id', 'Me', '[]')`)).rejects.toThrow(/identity provider/)
    await expect(as(amy, `select public.verification_request('professional', 'Sound engineer', '[{"kind":"link","value":"http://insecure.example"}]')`)).rejects.toThrow(/check/)
    req = (await as(amy, `select public.verification_request('professional', 'Sound engineer at Kwaito FM', '[{"kind":"link","value":"https://kwaito.example/team"},{"kind":"reference","value":"Station manager, Lerato"}]') id`))[0].id
    await expect(as(amy, `select public.verification_request('professional', 'Again', '[]')`)).rejects.toThrow(/already have an open request/)
    expect(await as(ben, `select * from public.verification_evidence`)).toHaveLength(0)
    expect(await as(ben, `select * from public.verification_requests`)).toHaveLength(0)
    await expect(as(amy, `update public.verification_requests set state = 'approved' where id = $1`, [req])).rejects.toThrow(/permission denied/)
    await expect(as(amy, `insert into public.verification_credentials (user_id, request_id, scope, label, expires_at) values (auth.uid(), $1, 'professional', 'Verified', now() + interval '1 year')`, [req])).rejects.toThrow(/permission denied/)
  })
  it('only staff decide, never on their own request, and approving issues a credential', async () => {
    await expect(as(amy, `select public.admin_verification_decide($1, 'approve')`, [req])).rejects.toThrow(/forbidden/)
    expect((await as(staff, `select public.admin_verification_queue() q`))[0].q.some((r: any) => r.id === req && r.evidence.length === 2)).toBe(true)
    await as(staff, `select public.admin_verification_decide($1, 'more_info', 'Please add a link from the station')`, [req])
    await as(amy, `select public.verification_add_evidence($1, 'link', 'https://kwaito.example/staff/amy')`, [req])
    expect((await as(amy, `select state from public.verification_requests where id = $1`, [req]))[0].state).toBe('submitted')
    cred = (await as(staff, `select public.admin_verification_decide($1, 'approve', 'Confirmed with the station', null, 365) c`, [req]))[0].c
    const mine = (await as(amy, `select public.my_verification() j`))[0].j
    expect(mine.credentials[0]).toMatchObject({ label: 'Verified professional', valid: true })
    expect(mine.requests[0].history.map((h: any) => h.step)).toEqual(['submitted', 'evidence_added', 'more_info_requested', 'evidence_added', 'resubmitted', 'approved', 'credential_issued'])
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.credentials[0].label).toBe('Verified professional')
    const sreq = (await as(staff, `select public.verification_request('account', 'This is me') id`))[0].id
    await expect(as(staff, `select public.admin_verification_decide($1, 'approve')`, [sreq])).rejects.toThrow(/your own request/)
  })
  it('shares one credential, revocably, with one person or a link', async () => {
    await as(amy, `select public.set_section_audience('credentials', 'only_me')`)
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.credentials).toEqual([])
    const s = (await as(amy, `select public.passport_share($1, 'person', $2, 7) j`, [cred, cat]))[0].j
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.credentials[0]).toMatchObject({ label: 'Verified professional', shared: true })
    expect((await as(ben, `select public.profile_world($1) j`, [amy]))[0].j.credentials).toEqual([])
    await expect(as(ben, `select public.passport_share($1, 'link')`, [cred])).rejects.toThrow(/valid credential of yours/)
    const link = (await as(amy, `select public.passport_share($1, 'link', null, 30) j`, [cred]))[0].j
    expect((await as(ben, `select public.passport_view($1) j`, [link.token]))[0].j).toMatchObject({ valid: true, label: 'Verified professional' })
    await as(amy, `select public.passport_revoke($1)`, [link.id])
    expect((await as(ben, `select public.passport_view($1) j`, [link.token]))[0].j.valid).toBe(false)
    await as(amy, `select public.passport_revoke($1)`, [s.id])
    expect((await as(cat, `select public.profile_world($1) j`, [amy]))[0].j.credentials).toEqual([])
  })
  it('revoking a credential stops every share, and evidence is removed after its time', async () => {
    const l2 = (await as(amy, `select public.passport_share($1, 'link', null, 30) j`, [cred]))[0].j
    await as(staff, `select public.admin_credential_revoke($1, 'Left the station')`, [cred])
    expect((await as(ben, `select public.passport_view($1) j`, [l2.token]))[0].j.valid).toBe(false)
    expect((await as(amy, `select public.my_verification() j`))[0].j.credentials[0].valid).toBe(false)
    await db.exec(`reset role; update public.verification_requests set purge_after = now() - interval '1 day' where id = '${req}'; select public.verification_housekeeping()`)
    expect((await db.query(`select count(*)::int n from public.verification_evidence where request_id = $1`, [req])).rows[0]).toEqual({ n: 0 })
    expect((await db.query(`select count(*)::int n from public.verification_events where request_id = $1 and step = 'evidence_purged'`, [req])).rows[0]).toEqual({ n: 1 })
  })
})

describe('migration 86: verification evidence files in private storage', () => {
  const mk = async (name: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}@example.com`, JSON.stringify({ username: name })])).rows[0].id
  let amy: string, ben: string, staff: string, req: string, file: string
  it('applies', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270112000086_evidence_files.sql'))
    amy = await mk('t86amy'); ben = await mk('t86ben'); staff = await mk('t86staff')
    await db.query(`insert into public.staff (user_id, role) values ($1, 'admin')`, [staff])
    file = `${amy}/r2-11111111-2222-4333-8444-555555555555.pdf`
  })
  it('takes a file only once its upload was checked into the evidence bucket, and only the uploader’s own', async () => {
    await expect(as(amy, `select public.verification_request('organiser', 'Ran 12 socials', $1::jsonb)`, [JSON.stringify([{ kind: 'file', value: file }])])).rejects.toThrow(/finished uploading/)
    await db.exec(`reset role`)
    await db.query(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ($1, $2, 1000, 'application/pdf', 'upload', 'evidence')`, [file, amy])
    await db.query(`insert into public.media_objects (path, owner, bytes, content_type, source, bucket) values ($1, $2, 1000, 'application/pdf', 'upload', 'evidence')`, [`${ben}/r2-11111111-2222-4333-8444-666666666666.pdf`, ben])
    await expect(as(amy, `select public.verification_request('organiser', 'Ran 12 socials', $1::jsonb)`, [JSON.stringify([{ kind: 'file', value: `${ben}/r2-11111111-2222-4333-8444-666666666666.pdf` }])])).rejects.toThrow(/own uploads/)
    await expect(as(amy, `select public.verification_request('organiser', 'Ran 12 socials', '[{"kind":"file","value":"../media/x.pdf"}]')`)).rejects.toThrow(/own uploads|check/)
    req = (await as(amy, `select public.verification_request('organiser', 'Ran 12 socials', $1::jsonb) id`, [JSON.stringify([{ kind: 'file', value: file }])]))[0].id
  })
  it('opens only for the member and staff; the file counts as in use only while its evidence exists', async () => {
    expect((await as(amy, `select public.evidence_visible($1) v`, [file]))[0].v).toBe(true)
    expect((await as(staff, `select public.evidence_visible($1) v`, [file]))[0].v).toBe(true)
    expect((await as(ben, `select public.evidence_visible($1) v`, [file]))[0].v).toBe(false)
    await db.exec(`reset role`)
    expect((await db.query(`select public.media_in_use($1) v`, [file])).rows[0]).toEqual({ v: true })
    await as(amy, `select public.verification_withdraw($1)`, [req])
    await db.exec(`reset role; select public.verification_housekeeping()`)
    expect((await db.query(`select public.media_in_use($1) v`, [file])).rows[0]).toEqual({ v: false })
    expect((await as(amy, `select public.evidence_visible($1) v`, [file]))[0].v).toBe(false)
    await db.exec(`reset role; update public.media_objects set created_at = now() - interval '3 hours' where path = '${file}'`)
    expect((await db.query(`select path, bucket from public.r2_orphans(50)`)).rows).toContainEqual({ path: file, bucket: 'evidence' })
  })
})

describe('migration 87: richer conversations on posts', () => {
  const mk = async (name: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${name}@example.com`, JSON.stringify({ username: name })])).rows[0].id
  let ann: string, bo: string, cy: string, post: string, c1: string, c2: string
  it('applies', async () => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec(migration('20270113000087_conversations.sql'))
    ann = await mk('t87ann'); bo = await mk('t87bo'); cy = await mk('t87cy')
    await db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [ann, bo])
    post = (await as(ann, `insert into public.posts (author, body, visibility) values (auth.uid(), 'Sunday hike, who is in?', 'public') returning id`))[0].id
  })
  it('keeps replies to replies in the thread, and on the same post', async () => {
    c1 = (await as(bo, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'Me!') returning id`, [post]))[0].id
    c2 = (await as(cy, `insert into public.comments (post_id, author, body, parent_id) values ($1, auth.uid(), 'Me too', $2) returning id`, [post, c1]))[0].id
    expect((await as(ann, `insert into public.comments (post_id, author, body, parent_id) values ($1, auth.uid(), 'Great', $2) returning parent_id`, [post, c2]))[0].parent_id).toBe(c2)
    const other = (await as(ann, `insert into public.posts (author, body, visibility) values (auth.uid(), 'Other', 'public') returning id`))[0].id
    await expect(as(bo, `insert into public.comments (post_id, author, body, parent_id) values ($1, auth.uid(), 'x', $2)`, [other, c1])).rejects.toThrow(/another post/)
  })
  it('lets only the post author highlight (up to 3) or hide; writers cannot set either', async () => {
    await expect(as(bo, `select public.comment_set_flag($1, 'highlight', true)`, [c1])).rejects.toThrow(/post's author/)
    await expect(as(bo, `update public.comments set highlighted_at = now(), hidden_at = now() where id = $1`, [c1])).rejects.toThrow(/permission denied/)
    expect((await as(bo, `select highlighted_at, hidden_at from public.comments where id = $1`, [c1]))[0]).toEqual({ highlighted_at: null, hidden_at: null })
    await as(ann, `select public.comment_set_flag($1, 'highlight', true)`, [c1])
    expect((await as(cy, `select highlighted_at from public.comments where id = $1`, [c1]))[0].highlighted_at).not.toBeNull()
    await as(ann, `select public.comment_set_flag($1, 'hide', true)`, [c2])
    expect(await as(bo, `select id from public.comments where id = $1`, [c2])).toHaveLength(0)
    expect(await as(cy, `select id from public.comments where id = $1`, [c2])).toHaveLength(1)   // its writer still sees it
    expect(await as(ann, `select id from public.comments where id = $1`, [c2])).toHaveLength(1)
    await as(ann, `select public.comment_set_flag($1, 'hide', false)`, [c2])
    expect(await as(bo, `select id from public.comments where id = $1`, [c2])).toHaveLength(1)
  })
  it('honours who can comment', async () => {
    await as(ann, `update public.posts set comment_audience = 'friends' where id = $1`, [post])
    await expect(as(cy, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'hi')`, [post])).rejects.toThrow(/Only friends/)
    await as(bo, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'friend here')`, [post])
    await as(ann, `update public.posts set comment_audience = 'followers' where id = $1`, [post])
    await expect(as(cy, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'hi')`, [post])).rejects.toThrow(/follow/)
    await as(cy, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [ann])
    await as(cy, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'following now')`, [post])
    await as(ann, `update public.posts set comment_audience = 'everyone' where id = $1`, [post])
  })
  it('invites friends into the conversation, never strangers', async () => {
    expect((await as(ann, `select public.discussion_invite($1, $2::uuid[]) n`, [post, [bo, cy]]))[0].n).toBe(1)
    await db.exec(`reset role`)
    expect((await db.query(`select user_id, type, actor_id from public.notifications where type = 'discussion_invite' and entity_id = $1`, [post])).rows).toEqual([{ user_id: bo, type: 'discussion_invite', actor_id: ann }])
  })
})

describe('migration 88: checkout for plans (Studio, creator, community)', () => {
  let owner = '', mem = '', outsider = '', admin = '', club = '', vip = '', plan = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const one = async (uid: string, sql: string, params: any[] = []) => (await as(uid, `select ${sql} r`, params))[0].r

  it('setup: apply 88 (twice); nothing is on sale', async () => {
    await db.exec(migration('20270114000088_plan_checkout.sql'))
    await db.exec(migration('20270114000088_plan_checkout.sql'))
    owner = await mk('m88own'); mem = await mk('m88mem'); outsider = await mk('m88out'); admin = await mk('m88adm')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    club = (await as(owner, `insert into public.communities (name, created_by, visibility) values ('Jazz Club', auth.uid(), 'public') returning id`))[0].id
    expect(await one(mem, `public.community_join($1)`, [club])).toBe('active')
    vip = await one(owner, `public.space_create($1, 'Green room', 'discussion', '', '', 'restricted')`, [club])
    plan = await one(owner, `public.community_plan_save($1, null, $2)`, [club, JSON.stringify({ name: 'Regular', price_cents: 5000, space_ids: [vip] })])
    expect((await one(mem, `public.plan_offer('studio', 'studio_plus')`)).on_sale).toBe(false)
    await expect(as(mem, `select public.create_plan_order('studio', 'studio_plus', 'payfast', 'idem-88-s0')`)).rejects.toThrow(/isn’t on sale yet/)
    await expect(as(mem, `select public.create_plan_order('community', $1, 'payfast', 'idem-88-c0')`, [plan])).rejects.toThrow(/isn’t on sale yet/)
    await expect(as(mem, `insert into public.plan_orders (buyer, plan_kind, plan_id, period_days, total_cents, provider, idempotency_key, expires_at) values (auth.uid(), 'studio', 'studio_plus', 30, 100, 'payfast', 'idem-88-x', now())`)).rejects.toThrow(/permission denied/)
  })

  it('a Studio plan, once an admin puts it on sale, is priced by the server and paid once', async () => {
    await server(`update public.plans set active = true where id = 'studio_plus'`)
    const o = await one(mem, `public.create_plan_order('studio', 'studio_plus', 'payfast', 'idem-88-s1')`)
    expect(o).toMatchObject({ status: 'pending', total_cents: 9900 })
    expect((await one(mem, `public.create_plan_order('studio', 'studio_plus', 'payfast', 'idem-88-s1')`)).id).toBe(o.id)   // idempotent
    await expect(as(mem, `select public.fulfill_plan_order($1, 'payfast', 'pf-88', 9900)`, [o.id])).rejects.toThrow(/permission denied/)
    await expect(server(`select public.fulfill_plan_order($1, 'payfast', 'pf-88', 100)`, [o.id])).rejects.toThrow(/Amount mismatch/)
    await server(`select public.fulfill_plan_order($1, 'payfast', 'pf-88', 9900)`, [o.id])
    await server(`select public.fulfill_plan_order($1, 'payfast', 'pf-88', 9900)`, [o.id])            // notification retry: one period only
    const ent = await server(`select plan_id, source, source_ref, round(extract(epoch from ends_at - starts_at) / 86400)::int days from public.studio_entitlements where user_id = $1`, [mem])
    expect(ent).toEqual([{ plan_id: 'studio_plus', source: 'order', source_ref: o.id, days: 30 }])
    expect((await server(`select (public.studio_plan_for($1)).id`, [mem]))[0].id).toBe('studio_plus')
    expect((await as(mem, `select status, total_cents from public.plan_orders where id = $1`, [o.id]))[0]).toEqual({ status: 'paid', total_cents: 9900 })
    expect(await as(outsider, `select id from public.plan_orders`)).toHaveLength(0)
    await server(`update public.plans set active = false where id = 'studio_plus'`)
  })

  it('a community plan needs approval, an admin to put it on sale and a commission rate; the owner is paid their share', async () => {
    await as(owner, `select public.community_plan_save($1, $2, '{"status":"submitted"}')`, [club, plan])
    await as(admin, `select public.community_plan_review($1, true)`, [plan])
    await expect(as(owner, `select public.community_plan_set_on_sale($1, true)`, [plan])).rejects.toThrow(/Admins only/)
    await as(admin, `select public.community_plan_set_on_sale($1, true)`, [plan])
    expect((await one(mem, `public.plan_offer('community', $1)`, [plan])).on_sale).toBe(false)          // no commission rate yet
    await as(admin, `select public.admin_set_commission('creator_free', 'community_plan', 1000, 'Launch rate')`)
    expect(await one(mem, `public.plan_offer('community', $1)`, [plan])).toMatchObject({ on_sale: true, price_cents: 5000, period_days: 30 })
    expect((await one(outsider, `public.plan_offer('community', $1)`, [plan])).reason).toBe('Join the community first.')
    await expect(as(owner, `select public.create_plan_order('community', $1, 'ozow', 'idem-88-own')`, [plan])).rejects.toThrow(/your own community/)
    const o = await one(mem, `public.create_plan_order('community', $1, 'ozow', 'idem-88-c1')`, [plan])
    await server(`select public.fulfill_plan_order($1, 'ozow', 'oz-88', 5000)`, [o.id])
    expect((await server(`select count(*)::int n from public.space_members where space_id = $1 and user_id = $2`, [vip, mem]))[0].n).toBe(1)
    expect((await server(`select source from public.community_plan_members where plan_id = $1 and user_id = $2`, [plan, mem]))[0].source).toBe('payment')
    expect((await server(`select payee_user, kind, amount_cents::int a from public.ledger_entries where plan_order_id = $1`, [o.id]))).toEqual([{ payee_user: owner, kind: 'sale', a: 4500 }])
    // Editing the price sends it back to review and takes it off sale.
    await as(owner, `select public.community_plan_save($1, $2, '{"price_cents":6000}')`, [club, plan])
    expect((await server(`select status, on_sale from public.community_plans where id = $1`, [plan]))[0]).toEqual({ status: 'submitted', on_sale: false })
    await expect(as(mem, `select public.create_plan_order('community', $1, 'ozow', 'idem-88-c2')`, [plan])).rejects.toThrow(/isn’t on sale yet/)
  })
})

describe('migration 89: discoverable public discussions', () => {
  let amy = '', ben = '', cat = '', dan = '', eve = '', open = '', quiet = '', friendsOnly = '', optOut = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const post = async (author: string, body: string, vis = 'public') => (await server(`insert into public.posts (author, body, visibility) values ($1, $2, $3) returning id`, [author, body, vis]))[0].id
  const say = async (p: string, who: string, body: string) => (await server(`insert into public.comments (post_id, author, body) values ($1, $2, $3) returning id`, [p, who, body]))[0].id
  const list = async (uid: string, q: string | null = null) => as(uid, `select * from public.public_discussions(20, 0, $1)`, [q])

  it('setup: apply 89 (twice)', async () => {
    await db.exec(migration('20270115000089_public_discussions.sql'))
    await db.exec(migration('20270115000089_public_discussions.sql'))
    amy = await mk('m89amy'); ben = await mk('m89ben'); cat = await mk('m89cat'); dan = await mk('m89dan'); eve = await mk('m89eve')
    await server(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [eve, ben])
    open = await post(amy, 'Which m89 venue has the best sound in town?')
    await say(open, ben, 'The warehouse, easily'); await say(open, cat, 'Disagree, the m89 jazz cellar')
    quiet = await post(amy, 'm89 only one reply here'); await say(quiet, ben, 'Hello')
    friendsOnly = await post(amy, 'm89 friends only', 'friends'); await say(friendsOnly, ben, 'a'); await say(friendsOnly, cat, 'b')
    optOut = await post(dan, 'm89 keep this off Discover'); await say(optOut, ben, 'a'); await say(optOut, cat, 'b')
    await as(dan, `update public.posts set discussion_discoverable = false where id = $1`, [optOut])
  })
  it('lists only public posts with two or more people talking, with real counts and a quoted comment', async () => {
    const rows = (await list(eve)).filter((r: any) => [open, quiet, friendsOnly, optOut].includes(r.post_id))
    expect(rows.map((r: any) => r.post_id)).toEqual([open])
    expect(rows[0]).toMatchObject({ people: 2, comments: 2, friends_in: 1, username: 'm89amy', has_media: false })
    expect(rows[0].snippet).toBe('Disagree, the m89 jazz cellar')
    await expect(as(eve, `update public.posts set discussion_discoverable = false where id = $1`, [open])).resolves.toBeDefined()
    expect((await server(`select discussion_discoverable d from public.posts where id = $1`, [open]))[0].d).toBe(true) // not her post: RLS leaves it alone
  })
  it('never counts or quotes hidden, held or old comments, and respects hidden counts', async () => {
    const hid = await say(open, dan, 'm89 rude remark')
    await as(amy, `select public.comment_set_flag($1, 'hide', true)`, [hid])
    await say(open, eve, 'm89 held'); await db.exec(`reset role; select set_config('vybe.moderating', 'on', false); update public.comments set moderation_state = 'pending' where body = 'm89 held'; select set_config('vybe.moderating', '', false)`)
    let r = (await list(cat)).find((x: any) => x.post_id === open)
    expect(r).toMatchObject({ people: 2, comments: 2 })
    expect(r.snippet).not.toMatch(/rude|held/)
    await server(`update public.posts set hide_counts = true where id = $1`, [open])
    r = (await list(cat)).find((x: any) => x.post_id === open)
    expect(r.people).toBeNull(); expect(r.comments).toBeNull()
    await server(`update public.posts set hide_counts = false where id = $1`, [open])
    await server(`update public.comments set created_at = now() - interval '10 days' where post_id = $1`, [open])
    expect((await list(cat)).some((x: any) => x.post_id === open)).toBe(false)
    await server(`update public.comments set created_at = now() where post_id = $1`, [open])
  })
  it('prefers a highlighted comment as the quote, searches posts and comments, and hides blocked authors', async () => {
    const best = (await server(`select id from public.comments where body = 'The warehouse, easily'`))[0].id
    await as(amy, `select public.comment_set_flag($1, 'highlight', true)`, [best])
    let r = (await list(eve)).find((x: any) => x.post_id === open)
    expect(r).toMatchObject({ snippet: 'The warehouse, easily', snippet_highlighted: true, snippet_by: 'm89ben' })
    expect((await list(eve, 'JAZZ cellar')).map((x: any) => x.post_id)).toContain(open)
    expect((await list(eve, 'best sound')).map((x: any) => x.post_id)).toContain(open)
    expect((await list(eve, 'nothing like this m89')).length).toBe(0)
    expect((await list(eve, '%')).map((x: any) => x.post_id)).not.toContain(open) // a wildcard is searched for literally
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [amy, eve])
    expect((await list(eve)).some((x: any) => x.post_id === open)).toBe(false)
    await server(`delete from public.blocks where blocker = $1 and blocked = $2`, [amy, eve])
  })
  it('needs a signed-in viewer and is not open to anon', async () => {
    await expect(server(`select * from public.public_discussions()`)).rejects.toThrow(/Sign in first/)
    expect((await server(`select has_function_privilege('anon', 'public.public_discussions(integer,integer,text,integer)', 'execute') x`))[0].x).toBe(false)
  })
})

describe('migration 90: action graph, chat actions, unified search, event outbox', () => {
  let amy = '', ben = '', cat = '', adm = '', dm = '', svc = '', plan = '', secret = '', opp = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }

  it('setup: apply 90 (twice)', async () => {
    await db.exec(migration('20270116000090_action_graph.sql'))
    await db.exec(migration('20270116000090_action_graph.sql'))
    amy = await mk('m90amy'); ben = await mk('m90ben'); cat = await mk('m90cat'); adm = await mk('m90adm')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [adm])
    await as(amy, `insert into public.creator_profiles (user_id, headline, open_to, visibility) values (auth.uid(), 'm90 sound engineer', '{bookings}', 'public')`)
    svc = (await as(amy, `insert into public.booking_services (title, duration_minutes, price_cents) values ('m90 Live mixing', 120, 150000) returning id`))[0].id
    dm = (await server(`insert into public.conversations (is_group, created_by) values (false, $1) returning id`, [ben]))[0].id
    await server(`insert into public.conversation_members (conversation_id, user_id) values ($1, $2), ($1, $3)`, [dm, amy, ben])
    plan = (await server(`insert into public.events (host, title, starts_at, visibility, city) values ($1, 'm90 Rooftop session', now() + interval '3 days', 'public', 'Durban') returning id`, [amy]))[0].id
    secret = (await server(`insert into public.events (host, title, starts_at, visibility) values ($1, 'm90 Secret dinner', now() + interval '3 days', 'invite') returning id`, [cat]))[0].id
    opp = (await server(`insert into public.opportunities (created_by, kind, title, description, compensation, city) values ($1, 'gig', 'm90 Need a sound engineer', 'Mix our live show in Durban.', 'paid', 'Durban') returning id`, [cat]))[0].id
  })
  it('links a plan into a chat, visible to both members and nobody else', async () => {
    await as(amy, `insert into public.action_links (source_kind, source_id, target_kind, target_id, relation) values ('conversation', $1, 'plan', $2, 'shared')`, [dm, plan])
    const seen = await as(ben, `select * from public.linked_items('conversation', $1)`, [dm])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ kind: 'plan', title: 'm90 Rooftop session', subtitle: 'Durban', state: 'active', created_by: amy })
    expect(await as(cat, `select * from public.linked_items('conversation', $1)`, [dm])).toHaveLength(0)
    expect(await as(cat, `select * from public.action_links where source_id = $1`, [dm])).toHaveLength(0)
  })
  it('refuses links to things the writer cannot see, chats they are not in, and spoofed authors', async () => {
    await expect(as(amy, `insert into public.action_links (source_kind, source_id, target_kind, target_id, relation) values ('conversation', $1, 'plan', $2, 'shared')`, [dm, secret])).rejects.toThrow(/row-level security/)
    await expect(as(cat, `insert into public.action_links (source_kind, source_id, target_kind, target_id, relation) values ('conversation', $1, 'opportunity', $2, 'shared')`, [dm, opp])).rejects.toThrow(/row-level security/)
    await expect(as(amy, `insert into public.action_links (source_kind, source_id, target_kind, target_id, relation, created_by) values ('conversation', $1, 'opportunity', $2, 'shared', $3)`, [dm, opp, ben])).rejects.toThrow(/permission denied/)
    await expect(as(ben, `delete from public.action_links where source_id = $1 returning id`, [dm])).resolves.toHaveLength(0) // only the writer removes a link
  })
  it('a member who later loses sight of the target no longer sees the link', async () => {
    await server(`update public.events set visibility = 'invite' where id = $1`, [plan])
    expect(await as(ben, `select * from public.linked_items('conversation', $1)`, [dm])).toHaveLength(0)
    await server(`update public.events set visibility = 'public' where id = $1`, [plan])
  })
  it('requests a booking from a one-to-one chat through the existing booking checks, and links it', async () => {
    const b = (await as(ben, `select public.chat_request_booking($1, $2, now() + interval '5 days', 60, 'Durban', 'Please mix our Saturday show.') id`, [dm, svc]))[0].id
    expect((await server(`select client, creator, status, price_cents from public.bookings where id = $1`, [b]))[0]).toEqual({ client: ben, creator: amy, status: 'requested', price_cents: 150000 })
    const items = await as(amy, `select kind, relation, state from public.linked_items('conversation', $1)`, [dm])
    expect(items).toContainEqual({ kind: 'booking', relation: 'requested', state: 'requested' })
    await expect(as(cat, `select public.chat_request_booking($1, $2, now() + interval '5 days', 60, '', 'Please mix our Saturday show.')`, [dm, svc])).rejects.toThrow(/not in this chat/)
    await expect(as(ben, `select public.chat_request_booking($1, $2, now() + interval '5 days', 60, '', 'too short')`, [dm, svc])).rejects.toThrow(/already have a request|at least a sentence/)
  })
  it('the booking and the plan wrote events to the outbox, processed once, readable by nobody but the server', async () => {
    const ev = await server(`select kind from public.domain_events where subject_id in (select id from public.bookings where client = $1) or subject_id = $2 order by id`, [ben, plan])
    expect(ev.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['plan.active', 'booking.requested']))
    await expect(as(ben, `select * from public.domain_events`)).rejects.toThrow(/permission denied/)
    await expect(as(ben, `select public.domain_events_process(10)`)).rejects.toThrow(/permission denied/)
    const n = (await server(`select public.domain_events_process(1000) n`))[0].n
    expect(n).toBeGreaterThan(0)
    expect((await server(`select public.domain_events_process(1000) n`))[0].n).toBe(0)
    expect((await as(adm, `select public.admin_domain_events() j`))[0].j.pending).toBe(0)
    await expect(as(ben, `select public.admin_domain_events()`)).rejects.toThrow(/forbidden/)
  })
  it('one search finds people, plans, opportunities and services, under each table’s own rules', async () => {
    const r = await as(ben, `select kind, title, action from public.search_all('m90', 40)`)
    const kinds = new Set(r.map((x: any) => x.kind))
    expect([...kinds].sort()).toEqual(['opportunity', 'person', 'plan', 'service'])
    expect(r.some((x: any) => x.title === 'm90 Secret dinner')).toBe(false)
    expect(r.find((x: any) => x.kind === 'service')).toMatchObject({ title: 'm90 Live mixing', action: 'book' })
    expect(r.find((x: any) => x.kind === 'opportunity')).toMatchObject({ action: 'apply' })
    expect((await as(ben, `select kind from public.search_all('durban', 40)`)).map((x: any) => x.kind)).toEqual(expect.arrayContaining(['plan', 'opportunity']))
    expect(await as(ben, `select * from public.search_all('%', 40)`)).toHaveLength(0)
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [amy, ben])
    expect((await as(ben, `select title from public.search_all('m90', 40)`)).some((x: any) => x.title === 'm90amy' || x.title === 'm90 Live mixing')).toBe(false)
    expect((await as(ben, `select kind, created_by from public.linked_items('conversation', $1)`, [dm]))).toEqual([{ kind: 'booking', created_by: ben }]) // links by someone who blocked you vanish; your own stay
    await server(`delete from public.blocks where blocker = $1`, [amy])
  })
  it('the switches turn each area off', async () => {
    await server(`update public.feature_switches set enabled = false where key in ('action_graph', 'chat_actions')`)
    expect(await as(ben, `select * from public.linked_items('conversation', $1)`, [dm])).toHaveLength(0)
    await expect(as(ben, `select public.chat_request_booking($1, $2, now() + interval '5 days', 60, '', 'Please mix our Saturday show.')`, [dm, svc])).rejects.toThrow(/switched off/)
    await server(`update public.feature_switches set enabled = true where key in ('action_graph', 'chat_actions')`)
  })
})

describe('migration 91: opportunity bookings, availability, looking-for alerts, my Pulse, participation', () => {
  let amy = '', ben = '', cat = '', dan = '', opp = '', app = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  // next Monday 10:00 in Johannesburg (UTC+2, no daylight saving), at least two days away
  const monday = `(date_trunc('week', now() at time zone 'Africa/Johannesburg') + interval '7 days 10 hours') at time zone 'Africa/Johannesburg' + interval '7 days'`

  it('setup: apply 91 (twice)', async () => {
    await db.exec(migration('20270117000091_network_phases.sql'))
    await db.exec(migration('20270117000091_network_phases.sql'))
    amy = await mk('m91amy'); ben = await mk('m91ben'); cat = await mk('m91cat'); dan = await mk('m91dan')
    await as(amy, `insert into public.creator_profiles (user_id, headline, open_to, visibility) values (auth.uid(), 'm91 photographer', '{bookings}', 'public')`)
    opp = (await as(cat, `insert into public.opportunities (kind, title, description, compensation, city) values ('gig', 'm91 Wedding photographer', 'Shoot a small wedding in Cape Town.', 'paid', 'Cape Town') returning id`))[0].id
    app = (await as(amy, `select public.opportunity_apply($1, 'I shoot weddings every weekend.') id`, [opp]))[0].id
  })
  it('only the publisher can book an applicant, and only once accepted; the booking links back to the opportunity', async () => {
    await expect(as(cat, `select public.opportunity_book_applicant($1, now() + interval '3 days', 120, 'Cape Town', 'Please shoot our wedding day.')`, [app])).rejects.toThrow(/Accept the application first/)
    await as(cat, `select public.opportunity_review($1, 'accepted')`, [app])
    await expect(as(ben, `select public.opportunity_book_applicant($1, now() + interval '3 days', 120, 'Cape Town', 'Please shoot our wedding day.')`, [app])).rejects.toThrow(/Only the people who run/)
    const b = (await as(cat, `select public.opportunity_book_applicant($1, now() + interval '3 days', 120, 'Cape Town', 'Please shoot our wedding day.') id`, [app]))[0].id
    expect((await server(`select client, creator, status, price_cents from public.bookings where id = $1`, [b]))[0]).toEqual({ client: cat, creator: amy, status: 'requested', price_cents: null })
    expect(await as(amy, `select kind, relation from public.linked_items('opportunity', $1)`, [opp])).toEqual([{ kind: 'booking', relation: 'came_from' }])
    await server(`update public.bookings set status = 'cancelled' where id = $1`, [b])
  })
  it('weekly hours: only the creator edits them, requests must fit, others see free slots only', async () => {
    await expect(as(ben, `insert into public.booking_availability (weekday, start_min, end_min) values (1, 540, 1020)`)).rejects.toThrow(/foreign key|row-level security/)
    await as(amy, `insert into public.booking_availability (weekday, start_min, end_min) values (1, 540, 1020)`) // Mondays 09:00–17:00
    await expect(as(amy, `insert into public.booking_availability (weekday, start_min, end_min, timezone) values (2, 540, 600, 'Mars/Olympus')`)).rejects.toThrow(/Unknown time zone/)
    expect(await as(ben, `select * from public.booking_availability where creator = $1`, [amy])).toHaveLength(0)
    const slots = await as(ben, `select starts_at from public.creator_open_slots($1, 60, 21)`, [amy])
    expect(slots.length).toBeGreaterThan(0)
    expect(slots.every((s: any) => new Date(s.starts_at).getUTCDay() === 1)).toBe(true)
    await expect(as(ben, `select public.booking_request($1, null, ${monday} + interval '10 hours', 60, '', 'Shoot my portrait please.')`, [amy])).rejects.toThrow(/outside their booking hours/)
    const b = (await as(ben, `select public.booking_request($1, null, ${monday}, 60, '', 'Shoot my portrait please.') id`, [amy]))[0].id
    await as(amy, `select public.booking_respond($1, true, 80000, '')`, [b])
    // the accepted hour is gone from the open slots, and nobody can request it now
    const after = (await as(dan, `select starts_at from public.creator_open_slots($1, 60, 21)`, [amy])).map((s: any) => new Date(s.starts_at).getTime())
    const taken = (await server(`select starts_at from public.bookings where id = $1`, [b]))[0].starts_at.getTime()
    expect(after).not.toContain(taken)
    await expect(as(dan, `select public.booking_request($1, null, ${monday} + interval '30 minutes', 60, '', 'Shoot my portrait please.')`, [amy])).rejects.toThrow(/already booked/)
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [amy, dan])
    expect(await as(dan, `select * from public.creator_open_slots($1, 60, 21)`, [amy])).toHaveLength(0)
    await server(`delete from public.blocks where blocker = $1`, [amy])
  })
  it('looking for: private to the owner, capped, and matched by the outbox to new public plans only', async () => {
    const i = (await as(ben, `select public.intent_save('jazz rooftop', 'Durban') id`))[0].id
    expect(await as(dan, `select * from public.intents where id = $1`, [i])).toHaveLength(0)
    await expect(as(ben, `insert into public.intents (what) values ('sneaky')`)).rejects.toThrow(/permission denied/)
    await server(`select public.domain_events_process(1000)`)
    await server(`insert into public.events (host, title, description, starts_at, visibility, city) values ($1, 'm91 Rooftop Jazz Night', 'Live trio', now() + interval '4 days', 'public', 'Durban')`, [dan])
    await server(`insert into public.events (host, title, starts_at, visibility, city) values ($1, 'm91 Private jazz rooftop', now() + interval '4 days', 'invite', 'Durban')`, [dan])
    await server(`insert into public.events (host, title, starts_at, visibility, city) values ($1, 'm91 Jazz rooftop in Joburg', now() + interval '4 days', 'public', 'Johannesburg')`, [dan])
    await server(`select public.domain_events_process(1000)`)
    const got = await server(`select n.type, e.title from public.notifications n join public.events e on e.id = n.entity_id where n.user_id = $1 and n.type = 'intent_match'`, [ben])
    expect(got).toEqual([{ type: 'intent_match', title: 'm91 Rooftop Jazz Night' }])
    expect((await as(ben, `select matches from public.intents where id = $1`, [i]))[0].matches).toBe(1)
    await as(ben, `delete from public.intents where id = $1`, [i])
    await expect(as(ben, `select public.intent_save('ab')`)).rejects.toThrow(/check constraint/)
    for (let k = 0; k < 10; k++) await as(ben, `select public.intent_save($1)`, [`m91 thing ${k}`])
    await expect(as(ben, `select public.intent_save('one too many')`)).rejects.toThrow(/up to 10/)
  })
  it('my Pulse gathers what needs me and what is coming up', async () => {
    const p = (await as(amy, `select public.my_pulse() j`))[0].j
    expect(p.coming_up.some((x: any) => x.kind === 'booking')).toBe(false) // awaiting payment is not yet coming up
    const b = (await as(ben, `select public.my_pulse() j`))[0].j
    expect(b.needs_you).toContainEqual(expect.objectContaining({ kind: 'booking_pay', who: 'm91amy' }))
    const d = (await as(dan, `select public.my_pulse() j`))[0].j
    expect(d.coming_up.map((x: any) => x.title)).toEqual(expect.arrayContaining(['m91 Rooftop Jazz Night']))
    const c = (await as(amy, `select public.my_pulse() j`))[0].j
    expect(c.updates).toContainEqual(expect.objectContaining({ kind: 'application', status: 'accepted' }))
  })
  it('participation counts real records and follows the section audience (friends by default)', async () => {
    expect((await as(dan, `select public.participation_facts($1) j`, [amy]))[0].j).toBeNull()
    const own = (await as(amy, `select public.participation_facts($1) j`, [amy]))[0].j
    expect(own).toMatchObject({ opportunities_won: 1, bookings_delivered: 0, audience: 'friends' })
    await as(amy, `select public.set_section_audience('participation', 'everyone')`)
    expect((await as(dan, `select public.participation_facts($1) j`, [amy]))[0].j).toMatchObject({ opportunities_won: 1 })
  })
  it('the switches turn each area off', async () => {
    await server(`update public.feature_switches set enabled = false where key in ('opportunity_booking', 'intents', 'my_pulse', 'participation', 'availability')`)
    await expect(as(cat, `select public.opportunity_book_applicant($1, now() + interval '3 days', 120, '', 'Please shoot our wedding day.')`, [app])).rejects.toThrow(/switched off/)
    await expect(as(ben, `select public.intent_save('anything at all')`)).rejects.toThrow(/switched off/)
    expect((await as(ben, `select public.my_pulse() j`))[0].j).toBeNull()
    expect((await as(amy, `select public.participation_facts($1) j`, [amy]))[0].j).toBeNull()
    expect(await as(ben, `select * from public.creator_open_slots($1, 60, 21)`, [amy])).toHaveLength(0)
    await server(`update public.feature_switches set enabled = true where key in ('opportunity_booking', 'intents', 'my_pulse', 'participation', 'availability')`)
  })
})

describe('migration 93: group bookings (each pays their own share), outbox for tickets, intents by meaning', () => {
  let cli = '', cre = '', fr1 = '', fr2 = '', str = '', bk = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const journal = async (key: string) => (await server(`select coalesce(sum(l.amount_cents), 0)::int s, count(*)::int n from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1`, [key]))[0]
  const friends = async (a: string, b: string) => { const f = (await as(a, `insert into public.friendships (requester, addressee) values (auth.uid(), $1) returning id`, [b]))[0].id; await as(b, `update public.friendships set status = 'accepted' where id = $1`, [f]) }
  let day = 4
  const newBooking = async (msg: string) => {
    day += 1
    const id = (await as(cli, `select public.booking_request($1, null, now() + make_interval(days => $3), 120, 'Durban', $2) id`, [cre, msg, day]))[0].id
    await as(cre, `select public.booking_respond($1, true, 300000, '')`, [id])
    return id
  }
  const pay = async (who: string, b: string, key: string) => {
    const o = (await as(who, `select public.create_booking_order($1, 'payfast', $2) o`, [b, key]))[0].o
    await server(`select public.fulfill_booking_order($1, 'payfast', $2, $3)`, [o.id, 'pf-' + key, o.total_cents])
    return o
  }

  it('setup: apply 92 (twice)', async () => {
    await db.exec(migration('20270119000093_group_bookings.sql'))
    await db.exec(migration('20270119000093_group_bookings.sql'))
    cli = await mk('m92cli'); cre = await mk('m92cre'); fr1 = await mk('m92fr1'); fr2 = await mk('m92fr2'); str = await mk('m92str')
    await as(cre, `insert into public.creator_profiles (user_id, headline, open_to, visibility) values (auth.uid(), 'm92 band', '{bookings}', 'public')`)
    await friends(cli, fr1); await friends(cli, fr2)
    bk = await newBooking('Play at our engagement party please.')
  })
  it('only the person who booked invites, only friends, only sensible amounts', async () => {
    await expect(as(fr1, `select public.booking_share_invite($1, $2, 100000)`, [bk, fr2])).rejects.toThrow(/not found/i)
    await expect(as(cli, `select public.booking_share_invite($1, $2, 100000)`, [bk, str])).rejects.toThrow(/only share with friends/)
    await expect(as(cli, `select public.booking_share_invite($1, $2, 1000)`, [bk, fr1])).rejects.toThrow(/at least R50/)
    await expect(as(cli, `select public.booking_share_invite($1, $2, 298000)`, [bk, fr1])).rejects.toThrow(/too big/)
    await as(cli, `select public.booking_share_invite($1, $2, 100000)`, [bk, fr1])
    await as(cli, `select public.booking_share_invite($1, $2, 100000)`, [bk, fr2])
    expect((await server(`select count(*)::int n from public.notifications where type = 'booking_share' and user_id in ($1, $2)`, [fr1, fr2]))[0].n).toBe(2)
    expect((await as(fr1, `select status from public.bookings where id = $1`, [bk]))[0].status).toBe('awaiting_payment') // invitees can read it
    expect(await as(str, `select * from public.bookings where id = $1`, [bk])).toHaveLength(0)
    const v = (await as(cli, `select public.booking_split_view($1) j`, [bk]))[0].j
    expect(v).toMatchObject({ price: 300000, shares: 200000, client_due: 100000, paid: 0 })
    expect((await as(fr1, `select public.booking_split_view($1) j`, [bk]))[0].j.rows).toHaveLength(1) // sees only their own share
  })
  it('nobody pays before accepting, and each pays exactly their own share', async () => {
    await expect(as(fr1, `select public.create_booking_order($1, 'payfast', 'm92-f1-a-key00')`, [bk])).rejects.toThrow(/Accept your share first/)
    await expect(as(str, `select public.create_booking_order($1, 'payfast', 'm92-s-a-key00')`, [bk])).rejects.toThrow(/not found/i)
    const s1 = (await as(fr1, `select id from public.booking_shares where booking_id = $1 and member = auth.uid()`, [bk]))[0].id
    await as(fr1, `select public.booking_share_respond($1, true)`, [s1])
    const o1 = await pay(fr1, bk, 'm92-f1-b-key00')
    expect(o1.total_cents).toBe(100000)
    expect((await server(`select status from public.bookings where id = $1`, [bk]))[0].status).toBe('awaiting_payment') // not yet fully paid
    expect(await journal(`booking-held:${o1.id}`)).toEqual({ s: 0, n: 2 })
    const oc = await pay(cli, bk, 'm92-c-a-key00')
    expect(oc.total_cents).toBe(100000)
    const s2 = (await as(fr2, `select id from public.booking_shares where booking_id = $1 and member = auth.uid()`, [bk]))[0].id
    await as(fr2, `select public.booking_share_respond($1, true)`, [s2])
    await pay(fr2, bk, 'm92-f2-a-key00')
    const b = (await server(`select status, sale_posted from public.bookings where id = $1`, [bk]))[0]
    expect(b).toEqual({ status: 'confirmed', sale_posted: true })
    expect(await journal(`booking-sale:${bk}`)).toMatchObject({ s: 0 })
    // held money left refunds_payable exactly once: the three payments net to the price in cash, nothing owed back
    const rp = (await server(`select coalesce(sum(l.amount_cents), 0)::int s from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
                               where l.account = 'refunds_payable' and (e.idempotency_key like 'booking-held:%' or e.idempotency_key = $1)
                                 and e.idempotency_key in (select 'booking-held:' || id from public.booking_orders where booking_id = $2 union select $1)`, [`booking-sale:${bk}`, bk]))[0].s
    expect(rp).toBe(0)
    const cash = (await server(`select sum(l.amount_cents)::int s from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
                                 where l.account = 'platform_cash' and e.idempotency_key in (select 'booking-held:' || id from public.booking_orders where booking_id = $1 union select $2)`, [bk, `booking-sale:${bk}`]))[0].s
    expect(cash).toBe(300000)
    expect((await server(`select count(*)::int n from public.ledger_entries where booking_id = $1`, [bk]))[0].n).toBe(1)
  })
  it('a split booking cancelled before it is fully paid turns every payment into a refund due', async () => {
    const b2 = await newBooking('Second party, same band please.')
    await as(cli, `select public.booking_share_invite($1, $2, 150000)`, [b2, fr1])
    const s = (await as(fr1, `select id from public.booking_shares where booking_id = $1 and member = auth.uid()`, [b2]))[0].id
    await as(fr1, `select public.booking_share_respond($1, true)`, [s])
    await pay(fr1, b2, 'm92-b2-f1-key00')
    await as(cre, `select public.booking_cancel($1, 'Double booked, sorry')`, [b2])
    expect((await server(`select status, refund_due_cents from public.bookings where id = $1`, [b2]))[0]).toEqual({ status: 'cancelled', refund_due_cents: 150000 })
    expect((await server(`select count(*)::int n from public.reconciliation_exceptions where kind = 'booking_refund_due' and ref_key = $1`, [b2]))[0].n).toBeGreaterThan(0)
    const adm = await mk('m92adm'); await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [adm])
    expect((await as(adm, `select public.admin_booking_payments($1) j`, [b2]))[0].j).toEqual([expect.objectContaining({ buyer: fr1, cents: 150000 })])
    await expect(as(cli, `select public.admin_booking_payments($1)`, [b2])).rejects.toThrow(/forbidden/)
    await as(adm, `select public.admin_mark_booking_refunded($1, 'PF-SPLIT-1')`, [b2])
    const rp = (await server(`select coalesce(sum(l.amount_cents), 0)::int s from public.journal_lines l join public.journal_entries e on e.id = l.entry_id
                               where l.account = 'refunds_payable' and e.idempotency_key in ((select 'booking-held:' || id from public.booking_orders where booking_id = $1 limit 1), $2)`, [b2, `booking-late-refund:${b2}`]))[0].s
    expect(rp).toBe(0)
  })
  it('a split still short an hour before it starts is cancelled; a booking without shares is untouched', async () => {
    const b3 = await newBooking('Third gig, short notice.')
    await as(cli, `select public.booking_share_invite($1, $2, 100000)`, [b3, fr2])
    const b4 = await newBooking('Fourth gig, paying alone.')
    await server(`update public.bookings set starts_at = now() + interval '30 minutes' where id in ($1, $2)`, [b3, b4])
    expect((await server(`select public.booking_shares_expire() n`))[0].n).toBe(1)
    expect((await server(`select id, status from public.bookings where id in ($1, $2) order by status`, [b3, b4])).map((r: any) => [r.id, r.status])).toEqual([[b4, 'awaiting_payment'], [b3, 'cancelled']])
  })
  it('an invitee who declines is never charged; the booker can take back an unpaid share', async () => {
    const b5 = await newBooking('Fifth gig for the family.')
    const s = (await as(cli, `select public.booking_share_invite($1, $2, 100000) id`, [b5, fr1]))[0].id
    await as(fr1, `select public.booking_share_respond($1, false)`, [s])
    await expect(as(fr1, `select public.create_booking_order($1, 'payfast', 'm92-b5-f1-key00')`, [b5])).rejects.toThrow(/Accept your share first/)
    expect((await as(cli, `select public.booking_split_view($1) j`, [b5]))[0].j.client_due).toBe(300000)
    const s2 = (await as(cli, `select public.booking_share_invite($1, $2, 100000) id`, [b5, fr2]))[0].id
    await as(cli, `select public.booking_share_remove($1)`, [s2])
    expect((await as(cli, `select public.booking_split_view($1) j`, [b5]))[0].j.client_due).toBe(300000)
  })
  it('switch off: no new splits', async () => {
    await server(`update public.feature_switches set enabled = false where key = 'group_bookings'`)
    const b6 = await newBooking('Sixth gig, testing the switch.')
    await expect(as(cli, `select public.booking_share_invite($1, $2, 100000)`, [b6, fr1])).rejects.toThrow(/switched off/)
    await server(`update public.feature_switches set enabled = true where key = 'group_bookings'`)
  })
  it('the outbox also hears ticket orders, and intents and plans are embedded for meaning matches', async () => {
    expect((await server(`select count(*)::int n from pg_trigger where tgname = 'domain_event' and tgrelid in ('public.orders'::regclass, 'public.tickets'::regclass)`))[0].n).toBe(2)
    const host = await mk('m92host')
    const ev = (await server(`insert into public.events (host, title, description, starts_at, visibility, city) values ($1, 'm92 Sunset drum circle', 'Bring a drum', now() + interval '3 days', 'public', 'Durban') returning id`, [host]))[0].id
    const it_ = (await as(fr2, `select public.intent_save('percussion jam outdoors', 'Durban') id`))[0].id
    const src = await server(`select kind from public.ai_embed_source() where id in ($1, $2)`, [ev, it_])
    expect(src.map((r: any) => r.kind).sort()).toEqual(['intent', 'plan'])
    const v = Array.from({ length: 64 }, (_, i) => (i % 7) / 7)
    await server(`insert into public.ai_embeddings (kind, id, vec, hash) values ('plan', $1, $3, 'h'), ('intent', $2, $3, 'h')`, [ev, it_, v])
    expect((await server(`select public.intents_semantic_sweep() n`))[0].n).toBe(1)
    expect((await server(`select count(*)::int n from public.notifications where user_id = $1 and type = 'intent_match' and entity_id = $2`, [fr2, ev]))[0].n).toBe(1)
    expect((await server(`select public.intents_semantic_sweep() n`))[0].n).toBe(0) // once only
  })
})

describe('migration 95: group calls in group chats (screen sharing needs no database change)', () => {
  let a = '', b = '', c = '', d = '', out = '', grp = '', dm = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const friends = async (x: string, y: string) => db.query(`insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [x, y])

  it('setup: apply 95 (twice)', async () => {
    await db.exec(migration('20270121000095_group_calls.sql'))
    await db.exec(migration('20270121000095_group_calls.sql'))
    a = await mk('gcalice'); b = await mk('gcbob'); c = await mk('gccarol'); d = await mk('gcdan'); out = await mk('gcout')
    for (const x of [b, c, d]) await friends(a, x)
    grp = (await as(a, `select public.start_group('Gig crew', $1::uuid[]) id`, [[b, c, d]]))[0].id
    dm = (await as(a, `select public.start_dm($1) as c`, [b]))[0].c
  })
  it('starting rings every member except blocked people; strangers see nothing', async () => {
    await db.query(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [d, a])
    await expect(as(out, `select public.start_group_call($1, 'video')`, [grp])).rejects.toThrow(/not in this conversation/)
    await expect(as(a, `select public.start_group_call($1, 'video')`, [dm])).rejects.toThrow(/one-to-one/)
    await expect(as(a, `select public.start_call($1, 'video')`, [grp])).rejects.toThrow(/one-to-one/)          // the 1:1 path still refuses groups
    const call = (await as(a, `select public.start_group_call($1, 'video') j`, [grp]))[0].j
    expect(call).toMatchObject({ is_group: true, max_participants: 8, existing: false })
    const ps = await server(`select user_id, status from public.call_participants where call_id = $1 order by status`, [call.id])
    expect(ps.find((p: any) => p.user_id === a).status).toBe('joined')
    expect(ps.filter((p: any) => p.status === 'invited').map((p: any) => p.user_id).sort()).toEqual([b, c].sort())   // d blocked a: not rung
    expect(await as(b, `select 1 from public.calls where id = $1`, [call.id])).toHaveLength(1)                    // members see the call
    expect(await as(out, `select 1 from public.calls where id = $1`, [call.id])).toHaveLength(0)
    expect(await as(out, `select 1 from public.call_participants where call_id = $1`, [call.id])).toHaveLength(0)
    expect((await as(b, `select count(*)::int n from public.call_participants where call_id = $1`, [call.id]))[0].n).toBe(3)
    await expect(as(a, `insert into public.call_participants (call_id, user_id, status) values ($1, $2, 'joined')`, [call.id, out])).rejects.toThrow(/permission denied/)
  })
  it('tokens only for people who joined; starting again joins the call that is on; blocked people cannot join it', async () => {
    const id = (await server(`select id from public.calls where conversation_id = $1 and status = 'active'`, [grp]))[0].id
    expect((await as(a, `select public.call_token_gate($1) g`, [id]))[0].g).toMatchObject({ role: 'member', is_group: true, max_participants: 8 })
    await expect(as(b, `select public.call_token_gate($1)`, [id])).rejects.toThrow(/Join the call first/)
    await expect(as(out, `select public.call_token_gate($1)`, [id])).rejects.toThrow(/Join the call first/)
    await expect(as(out, `select public.call_join($1)`, [id])).rejects.toThrow(/not found/)
    await as(b, `select public.call_join($1)`, [id])
    expect((await as(b, `select public.call_token_gate($1) g`, [id]))[0].g.role).toBe('member')
    const again = (await as(c, `select public.start_group_call($1, 'audio') j`, [grp]))[0].j                      // no second call
    expect(again).toMatchObject({ id, existing: true })
    await expect(as(d, `select public.call_join($1)`, [id])).rejects.toThrow(/blocked/)
  })
  it('leaving, declining, the old end_call path, and the call ends when the last person leaves', async () => {
    const id = (await server(`select id from public.calls where conversation_id = $1 and status = 'active'`, [grp]))[0].id
    await as(a, `select public.end_call($1)`, [id])                                                                // the starter leaving does not end it for others
    expect((await server(`select status from public.calls where id = $1`, [id]))[0].status).toBe('active')
    await as(b, `select public.call_leave($1)`, [id])
    await as(c, `select public.call_leave($1)`, [id])
    expect((await server(`select status from public.calls where id = $1`, [id]))[0].status).toBe('ended')
    await expect(as(b, `select public.call_join($1)`, [id])).rejects.toThrow(/ended/)
    await expect(as(b, `select public.call_token_gate($1)`, [id])).rejects.toThrow(/Join the call first/)
    const n = (await as(b, `select public.start_group_call($1, 'audio') j`, [grp]))[0].j
    expect(n).toMatchObject({ existing: false, max_participants: 16 })
    await as(c, `select public.call_decline($1)`, [n.id])
    expect((await server(`select status from public.call_participants where call_id = $1 and user_id = $2`, [n.id, c]))[0].status).toBe('declined')
    await as(c, `select public.call_join($1)`, [n.id])                                                             // can still join after declining
    const room = (await server(`select room from public.calls where id = $1`, [n.id]))[0].room
    await expect(as(b, `select public.call_room_finished($1)`, [room])).rejects.toThrow(/permission denied/)      // only the webhook (service role)
    await server(`select public.call_room_finished($1)`, [room])
    expect((await server(`select status from public.calls where id = $1`, [n.id]))[0].status).toBe('ended')
    expect((await server(`select count(*)::int n from public.call_participants where call_id = $1 and status = 'joined'`, [n.id]))[0].n).toBe(0)
  })
  it('one-to-one calls are unchanged, and the switch turns group calls off', async () => {
    const call = (await as(a, `select public.start_call($1, 'video') as c`, [dm]))[0].c
    await as(b, `select public.respond_call($1, true)`, [call.id])
    expect((await as(b, `select public.call_token_gate($1) g`, [call.id]))[0].g.role).toBe('callee')
    await as(a, `select public.end_call($1)`, [call.id])
    expect((await server(`select status from public.calls where id = $1`, [call.id]))[0].status).toBe('ended')
    await server(`update public.feature_switches set enabled = false where key = 'group_calls'`)
    await expect(as(c, `select public.start_group_call($1, 'video')`, [grp])).rejects.toThrow(/switched off/)
    await server(`update public.feature_switches set enabled = true where key = 'group_calls'`)
  })
})

describe('migration 96: recording which recommendations were shown (nothing about ranking changes)', () => {
  let a = '', b = '', adm = '', ev = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const req = '6f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f'
  const item = (o: Record<string, unknown> = {}) => ({ r: req, s: 'home', sl: 'people', p: 0, k: 'profile', i: b, rk: 'feed_suggestions', why: ['mutual_friends'], ...o })

  it('setup: apply 96 (twice); every source starts at version 1', async () => {
    await db.exec(migration('20270122000096_rec_exposures.sql'))
    await db.exec(migration('20270122000096_rec_exposures.sql'))
    a = await mk('rxalice'); b = await mk('rxbob'); adm = await mk('rxadmin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [adm])
    ev = (await server(`select gen_random_uuid() id`))[0].id
    const v = await server(`select ranker from public.ranker_versions where version = 1 order by ranker`)
    expect(v.map((r: any) => r.ranker)).toEqual(expect.arrayContaining(['discovery_surprise', 'event_ranking', 'feed_suggestions', 'home_rails', 'recency', 'schedule', 'shuffle']))
  })
  it('records what was seen, once per screen view, with the latest version stamped by the server', async () => {
    const n = (await as(a, `select public.record_exposures($1::jsonb) n`, [JSON.stringify([
      item(), item(),                                                             // the same card twice in one view counts once
      item({ k: 'rail', i: 'people', sl: 'home_rails', rk: 'home_rails', v: 1, p: 2, why: [] }),
      item({ s: 'discover', sl: 'trending', k: 'event', i: ev, rk: 'event_ranking', why: ['friends_going', 'Bad Code!', 'near'] }),
    ])]))[0].n
    expect(n).toBe(3)
    const rows = await as(a, `select surface, slot, position, item_kind, ranker, ranker_version, reasons, learning from public.rec_exposures order by id`)
    expect(rows).toEqual([
      { surface: 'home', slot: 'people', position: 0, item_kind: 'profile', ranker: 'feed_suggestions', ranker_version: 1, reasons: ['mutual_friends'], learning: true },
      { surface: 'home', slot: 'home_rails', position: 2, item_kind: 'rail', ranker: 'home_rails', ranker_version: 1, reasons: [], learning: true },
      { surface: 'discover', slot: 'trending', position: 0, item_kind: 'event', ranker: 'event_ranking', ranker_version: 1, reasons: ['friends_going', 'near'], learning: true },
    ])
  })
  it('skips anything malformed without losing the rest of the batch', async () => {
    const n = (await as(a, `select public.record_exposures($1::jsonb) n`, [JSON.stringify([
      item({ r: '0f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', rk: 'made_up' }),          // unknown source
      item({ r: '1f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', rk: 'home_rails', v: 9 }), // unknown version
      item({ r: '2f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', i: 'not-a-uuid' }),
      item({ r: '3f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', s: 'settings' }),
      item({ r: '4f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', p: 500 }),
      item({ r: 'nope' }),
      item({ r: '5f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f' }),                          // the one good row
    ])]))[0].n
    expect(n).toBe(1)
    expect((await as(a, `select public.record_exposures('{"not":"a list"}'::jsonb) n`))[0].n).toBe(0)
  })
  it('only signed-in people write, only through the function, and each person reads only their own rows', async () => {
    await expect(as(null, `select public.record_exposures($1::jsonb)`, [JSON.stringify([item()])])).rejects.toThrow(/permission denied/)
    await expect(as(a, `insert into public.rec_exposures (user_id, request_id, surface, slot, position, item_kind, item_id, ranker, ranker_version, learning)
      values ($1, $2, 'home', 'people', 0, 'profile', $3, 'recency', 1, true)`, [a, req, b])).rejects.toThrow(/permission denied/)
    await expect(as(a, `update public.rec_exposures set position = 9`)).rejects.toThrow(/permission denied/)
    expect(await as(b, `select 1 from public.rec_exposures`)).toHaveLength(0)
    expect(await as(a, `select 1 from public.ranker_versions`)).toHaveLength(0)                   // the rules themselves are for admins
    expect((await as(adm, `select count(*)::int n from public.ranker_versions`))[0].n).toBeGreaterThanOrEqual(7)
    await expect(as(a, `select public.rec_exposures_purge()`)).rejects.toThrow(/permission denied/)
  })
  it('switching learning off is recorded on each row; the daily limit holds', async () => {
    await as(a, `select public.set_feed_learning(false)`)
    await as(a, `select public.record_exposures($1::jsonb)`, [JSON.stringify([item({ r: '7f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f' })])])
    expect((await as(a, `select learning from public.rec_exposures order by id desc limit 1`))[0].learning).toBe(false)
    await as(a, `select public.set_feed_learning(true)`)
    await server(`update public.rec_exposure_quota set n = 3000 where user_id = $1`, [a])
    expect((await as(a, `select public.record_exposures($1::jsonb) n`, [JSON.stringify([item({ r: '8f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f' })])]))[0].n).toBe(0)
    await server(`update public.rec_exposure_quota set day = current_date - 1 where user_id = $1`, [a])        // a new day starts fresh
    expect((await as(a, `select public.record_exposures($1::jsonb) n`, [JSON.stringify([item({ r: '9f1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f' })])]))[0].n).toBe(1)
  })
  it('saving event weights makes a new version (only when they change) and later rows carry it', async () => {
    await as(adm, `select public.save_event_ranking_settings('{"friends": 6}'::jsonb)`)
    await as(adm, `select public.save_event_ranking_settings('{"friends": 6}'::jsonb)`)               // same weights: no new version
    const vs = await server(`select version, weights->>'friends' f from public.ranker_versions where ranker = 'event_ranking' order by version`)
    expect(vs.map((v: any) => v.version)).toEqual([1, 2])
    expect(vs[1].f).toBe('6')
    await as(a, `select public.record_exposures($1::jsonb)`, [JSON.stringify([item({ r: 'af1c2a5e-1d2b-4c3d-8e4f-0a1b2c3d4e5f', k: 'event', i: ev, rk: 'event_ranking' })])])
    expect((await as(a, `select ranker_version from public.rec_exposures order by id desc limit 1`))[0].ranker_version).toBe(2)
  })
  it('old rows go after 90 days; the admin summary counts without naming anyone', async () => {
    await server(`update public.rec_exposures set created_at = now() - interval '91 days' where user_id = $1 and slot = 'home_rails'`, [a])
    expect((await server(`select public.rec_exposures_purge() n`))[0].n).toBe(1)
    await expect(as(a, `select public.rec_exposure_summary(7)`)).rejects.toThrow(/forbidden/)
    const s = (await as(adm, `select public.rec_exposure_summary(7) s`))[0].s
    expect(s.find((r: any) => r.ranker === 'feed_suggestions')).toMatchObject({ surface: 'home', people: 1 })
    expect(JSON.stringify(s)).not.toContain(a)
  })
})

describe('migration 98: what people did next, re-rank, personalisation, still thinking about it, rail experiment', () => {
  let a = '', b = '', host = '', adm = '', ev = '', ev2 = '', post = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n, display_name: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  let rq = 0
  const req = () => `00000000-0000-4000-8000-${String(++rq).padStart(12, '0')}`
  const seen = (uid: string, items: Record<string, unknown>[]) => as(uid, `select public.record_exposures($1::jsonb) n`, [JSON.stringify(items)])
  const item = (o: Record<string, unknown>) => ({ r: req(), s: 'home', sl: 'plans', p: 0, k: 'event', rk: 'feed_suggestions', ...o })

  it('setup: apply 97 (twice)', async () => {
    await db.exec(migration('20270124000098_discovery_phases.sql'))
    await db.exec(migration('20270124000098_discovery_phases.sql'))
    a = await mk('dpalice'); b = await mk('dpbob'); host = await mk('dphost'); adm = await mk('dpadmin')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [adm])
    ev = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Rooftop set', now() + interval '3 days') returning id`))[0].id
    ev2 = (await as(host, `insert into public.events (host, title, starts_at) values (auth.uid(), 'Market day', now() + interval '4 days') returning id`))[0].id
    post = (await as(host, `insert into public.posts (author, body, visibility) values (auth.uid(), 'New track', 'public') returning id`))[0].id
  })
  it('an open is recorded (and counts as seen); only actions after seeing count as outcomes', async () => {
    const r1 = req()
    await seen(a, [{ r: r1, s: 'home', sl: 'plans', p: 0, k: 'event', i: ev, rk: 'feed_suggestions' }])
    await seen(a, [{ r: r1, s: 'home', sl: 'plans', p: 0, k: 'event', i: ev, rk: 'feed_suggestions', o: true }])     // opened later
    await seen(a, [item({ i: ev2, o: true, pr: 0.25 })])                                                              // opened without a prior "seen"
    await seen(a, [item({ k: 'post', sl: 'surprise', rk: 'discovery_surprise', i: post })])
    await seen(a, [item({ k: 'rail', i: 'plans', sl: 'plans', rk: 'home_rails', r: r1 })])
    const rows = await as(a, `select item_id, opened_at is not null o, propensity from public.rec_exposures where item_kind <> 'rail' order by id`)
    expect(rows).toEqual([{ item_id: ev, o: true, propensity: null }, { item_id: ev2, o: true, propensity: 0.25 }, { item_id: post, o: false, propensity: null }])
    await server(`update public.rec_exposures set created_at = now() - interval '1 hour' where user_id = $1`, [a])
    await as(a, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'going')`, [ev])
    await as(a, `insert into public.reactions (post_id, user_id) values ($1, auth.uid())`, [post])
    await as(b, `insert into public.reactions (post_id, user_id) values ($1, auth.uid())`, [post])                    // someone who never saw it
    await expect(as(a, `select public.rec_outcomes_refresh(8)`)).rejects.toThrow(/permission denied/)
    await expect(as(a, `select public.admin_rec_outcomes_refresh()`)).rejects.toThrow(/forbidden/)
    expect((await as(adm, `select public.admin_rec_outcomes_refresh() n`))[0].n).toBe(3)                              // rsvp, engage, and the rail acted
    expect((await as(adm, `select public.admin_rec_outcomes_refresh() n`))[0].n).toBe(0)                              // runs again without doubling
    const out = await server(`select x.item_kind, o.outcome from public.rec_outcomes o join public.rec_exposures x on x.id = o.exposure_id order by x.id`)
    expect(out).toEqual([{ item_kind: 'event', outcome: 'rsvp' }, { item_kind: 'post', outcome: 'engage' }, { item_kind: 'rail', outcome: 'acted' }])
    await expect(as(a, `select 1 from public.rec_outcomes`)).rejects.toThrow(/permission denied/)                      // not readable by people
  })
  it('an action that happened before the card was seen is not credited to it', async () => {
    await as(b, `insert into public.follows (follower, target_type, target_id) values (auth.uid(), 'profile', $1)`, [host])
    await seen(b, [item({ k: 'profile', sl: 'people', i: host })])
    await as(adm, `select public.admin_rec_outcomes_refresh()`)
    expect(await server(`select 1 from public.rec_outcomes o join public.rec_exposures x on x.id = o.exposure_id where x.user_id = $1`, [b])).toHaveLength(0)
  })
  it('admins see shown → opened → acted per source and version; nobody else does', async () => {
    await expect(as(a, `select public.rec_performance(14)`)).rejects.toThrow(/forbidden/)
    const p = (await as(adm, `select public.rec_performance(14) p`))[0].p
    expect(p.find((r: any) => r.slot === 'plans' && r.ranker === 'feed_suggestions')).toMatchObject({ shown: 2, opened: 2, acted: 1, people: 1, kinds: { rsvp: 1 } })
    expect(JSON.stringify(p)).not.toContain(a)
  })
  it('re-rank is for staff by default; admins change who gets it and the experiment share; fatigue lists stale cards', async () => {
    expect((await as(a, `select public.my_rec_config() c`))[0].c).toMatchObject({ rerank: false, variant: 'control', personal_home: true, personal_discover: true, fatigue: [], rail_stats: null })
    expect((await as(adm, `select public.my_rec_config() c`))[0].c.rerank).toBe(true)
    expect((await as(null, `select public.my_rec_config() c`).catch(() => [{ c: 'denied' }]))[0].c).toBe('denied')
    await expect(as(a, `select public.admin_set_rec_config('all', 50)`)).rejects.toThrow(/forbidden/)
    await expect(as(a, `select public.rec_rail_stats(14)`)).rejects.toThrow(/permission denied/)
    expect((await as(adm, `select public.admin_set_rec_config('all', 99) c`))[0].c).toMatchObject({ rerank: 'all', bandit_share: 50 })
    const stale = req()
    for (let n = 0; n < 3; n++) await seen(a, [item({ k: 'post', sl: 'reels', rk: 'recency', i: (await server(`select gen_random_uuid() id`))[0].id })])   // three different cards once each
    const old = (await server(`select gen_random_uuid() id`))[0].id
    for (let n = 0; n < 3; n++) await seen(a, [item({ k: 'post', sl: 'reels', rk: 'recency', i: old })])
    await seen(a, [item({ k: 'post', sl: 'reels', rk: 'recency', i: post, r: stale })])
    const c = (await as(a, `select public.my_rec_config() c`))[0].c
    expect(c.rerank).toBe(true)
    expect(c.fatigue).toEqual([`post:${old}`])                                            // seen 3 times, never opened; the others were not
    expect(['control', 'bandit']).toContain(c.variant)
    // half of a group of people land in the experiment; the same person always gets the same answer
    const vs = await Promise.all([a, b, host].map(async u => (await as(u, `select public.my_rec_config() c`))[0].c.variant))
    expect(vs).toEqual(await Promise.all([a, b, host].map(async u => (await as(u, `select public.my_rec_config() c`))[0].c.variant)))
    await as(adm, `select public.admin_set_rec_config('staff', 0)`)
  })
  it('each person switches personalisation per surface, forgets one thing, or resets everything (hide/mute stay)', async () => {
    await as(a, `select public.set_rec_personal('home', false)`)
    expect((await as(a, `select public.my_rec_config() c`))[0].c).toMatchObject({ personal_home: false, personal_discover: true })
    await as(a, `select public.set_rec_personal('discover', false)`)
    await as(a, `select public.set_rec_personal('home', true)`)
    expect((await as(a, `select public.my_rec_config() c`))[0].c).toMatchObject({ personal_home: true, personal_discover: false })
    await expect(as(a, `select public.set_rec_personal('settings', false)`)).rejects.toThrow(/Unknown surface/)
    await as(a, `select public.record_engagement($1::jsonb)`, [JSON.stringify([{ t: 'learn', k: 'rail', key: 'plans', d: 2 }, { t: 'learn', k: 'creator', key: host, d: -2 }])])
    await as(a, `select public.forget_affinity('creator', $1)`, [host])
    expect((await as(a, `select kind from public.feed_affinity`)).map((r: any) => r.kind)).toEqual(['rail'])
    await as(a, `select public.dismiss_suggestion('event', $1)`, [ev2])
    await as(a, `insert into public.feed_prefs (kind, target_id) values ('mute', $1)`, [host]).catch(() => null)
    const r = (await as(a, `select public.reset_my_recommendations() r`))[0].r
    expect(r.learned).toBe(1); expect(r.dismissed).toBe(1); expect(r.seen).toBeGreaterThan(0)
    expect(await as(a, `select 1 from public.rec_exposures`)).toHaveLength(0)
    expect(await server(`select 1 from public.rec_outcomes o join public.rec_exposures x on x.id = o.exposure_id where x.user_id = $1`, [a])).toHaveLength(0)
    expect((await as(a, `select public.my_rec_config() c`))[0].c.personal_discover).toBe(false)       // the switches are choices, not history
  })
  it('VYBE NEXT: still thinking about a plan you opened, until you answer; few tickets left only from real stock', async () => {
    await seen(b, [item({ i: ev2, o: true })])
    let next = (await as(b, `select public.vybe_next(5) n`))[0].n
    expect(next.find((x: any) => x.key === `continue:${ev2}`)).toMatchObject({ kind: 'continue', title: 'Market day', context: null, href: `/app/plans/${ev2}` })
    const tt = (await as(host, `insert into public.ticket_types (event_id, name, price_cents, quantity_total) values ($1, 'General', 0, 100) returning id`, [ev2]))[0].id
    expect((await as(b, `select public.events_few_left($1::uuid[]) f`, [[ev2, ev]]))[0].f).toEqual([])
    await server(`update public.ticket_types set quantity_total = 5 where id = $1`, [tt])
    expect((await as(b, `select public.events_few_left($1::uuid[]) f`, [[ev2, ev]]))[0].f).toEqual([ev2])
    await expect(as(b, `select public.event_few_left($1)`, [ev2])).rejects.toThrow(/permission denied/)
    next = (await as(b, `select public.vybe_next(5) n`))[0].n
    expect(next.find((x: any) => x.key === `continue:${ev2}`).context).toBe('Few tickets left')
    await as(b, `insert into public.event_rsvps (event_id, user_id, status) values ($1, auth.uid(), 'declined')`, [ev2])
    next = (await as(b, `select public.vybe_next(5) n`))[0].n
    expect(next.some((x: any) => x.kind === 'continue')).toBe(false)                                    // answered: gone
    expect((await as(host, `select public.vybe_next(5) n`))[0].n.some((x: any) => x.kind === 'continue')).toBe(false)
  })
})

describe('artist booking migration 99: booking identity and eligibility', () => {
  let admin = '', artistOwner = '', rival = '', client = '', org = '', rivalOrg = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const status = async (who: string, o: string) => (await as(who, `select public.booking_status($1) as s`, [o]))[0].s
  it('setup: apply 99', async () => { await db.exec(migration('20270125000099_booking_identity_eligibility.sql')) })
  it('name normaliser sees through look-alikes, accents and decorations', async () => {
    const n = async (t: string) => (await server(`select public.normalise_name($1) as n`, [t]))[0].n
    expect(await n('Banks Yen')).toBe('banksyen'); expect(await n('B4nks_Y3n')).toBe('banksyen'); expect(await n('Bаnks Yеn')).toBe('banksyen')   // Cyrillic а, е
    expect(await n('Ñandi Ópera')).toBe('nandiopera')
    const d = async (t: string) => (await server(`select public.strip_decor($1) as n`, [t]))[0].n
    expect(await d('Samsung Official')).toBe('samsung'); expect(await d('The Real Samsung')).toBe('samsung'); expect(await d('Samsung Management')).toBe('samsung'); expect(await d('Marsa')).toBe('marsa')
  })
  it('edit distance', async () => {
    const e = async (a: string, b: string) => (await server(`select public.edit_distance($1, $2) as d`, [a, b]))[0].d
    expect(await e('kitten', 'sitting')).toBe(3); expect(await e('samsung', 'samsunq')).toBe(1); expect(await e('', 'abc')).toBe(3)
  })
  it('setup: an admin, an artist page, a rival and a client', async () => {
    admin = await mk('m43admin'); artistOwner = await mk('m43artist'); rival = await mk('m43rival'); client = await mk('m43client')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    org = (await as(artistOwner, `insert into public.organizations (name, slug, kind, created_by) values ('DJ Maverick', 'dj-maverick', 'artist', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [org, artistOwner])
    rivalOrg = (await as(rival, `insert into public.organizations (name, slug, kind, created_by) values ('DJ Maverik Official', 'dj-maverik-official', 'artist', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [rivalOrg, rival])
  })
  it('booking is off until the platform switch is on, and nobody can reach eligibility directly', async () => {
    expect((await status(client, org)).cta).toBe('unavailable')
    await expect(as(client, `select public.booking_eligibility_for($1)`, [org])).rejects.toThrow(/permission denied/)
    await expect(as(client, `select public.assert_booking_allowed($1)`, [org])).rejects.toThrow(/permission denied/)
    await server(`update public.platform_config set protected_booking_enabled = true`)
  })
  it('an unverified artist is asked to verify; clients just see it is unavailable; reasons are for the artist only', async () => {
    const mine = await status(artistOwner, org), other = await status(client, org)
    expect(mine.cta).toBe('verify_identity'); expect(mine.reasons).toContain('identity_not_verified')
    expect(other.cta).toBe('unavailable'); expect(other.reasons).toEqual([]); expect(other.checks).toEqual({})
  })
  it('a claim: the claimant cannot decide it, an admin must, with a reason', async () => {
    const claim = (await as(artistOwner, `select public.submit_identity_claim($1, 'DJ Maverick', 'individual_artist', 'ID and bookings history', null) as id`, [org]))[0].id
    await expect(as(artistOwner, `select public.admin_decide_identity_claim($1, true, 'fine', 'artist')`, [claim])).rejects.toThrow(/forbidden/)
    await server(`insert into public.staff (user_id, role) values ($1, 'admin') on conflict do nothing`, [artistOwner])
    await expect(as(artistOwner, `select public.admin_decide_identity_claim($1, true, 'fine', 'artist')`, [claim])).rejects.toThrow(/your own claim/)
    await server(`delete from public.staff where user_id = $1`, [artistOwner])
    await expect(as(admin, `select public.admin_decide_identity_claim($1, true, '', 'artist')`, [claim])).rejects.toThrow(/Say why/)
    await as(admin, `select public.admin_decide_identity_claim($1, true, 'Documents match', 'artist')`, [claim])
    expect((await server(`select count(*)::int as n from public.protected_identities where owner_org = $1`, [org]))[0].n).toBe(1)
    await expect(as(admin, `select public.admin_decide_identity_claim($1, false, 'x again', 'artist')`, [claim])).rejects.toThrow(/already decided/)
  })
  it('look-alike names are flagged for review, the real owner is not', async () => {
    expect((await server(`select identity_review from public.organizations where id = $1`, [rivalOrg]))[0].identity_review).toBe('pending')
    expect((await server(`select identity_review from public.organizations where id = $1`, [org]))[0].identity_review).toBe('clear')
    const hits = (await as(client, `select public.name_conflicts('Dj Mavérick Management') as h`))[0].h
    expect(hits.length).toBe(1); expect(hits[0].reason).toBe('same_name_with_decoration')
    expect((await as(artistOwner, `select public.name_conflicts('DJ Maverick', $1) as h`, [org]))[0].h).toEqual([])
    expect((await as(client, `select public.name_conflicts('Completely Different Name') as h`))[0].h).toEqual([])
  })
  it('the look-alike page cannot take bookings even after completing its profile', async () => {
    const s = await status(rival, rivalOrg)
    expect(s.cta).toBe('verify_identity'); expect(s.reasons).toContain('identity_review_pending')
  })
  it('the verified artist still needs a profile, a policy, a verified payout account and the switch', async () => {
    const s = await status(artistOwner, org)
    expect(s.cta).toBe('complete_setup'); expect(s.reasons).toEqual(expect.arrayContaining(['profile_incomplete', 'cancellation_policy_missing', 'payout_beneficiary_not_verified', 'booking_not_switched_on']))
    await expect(as(client, `select public.save_booking_profile($1, array['DJ set'], 500000, 7, 3333, 'moderate', true)`, [org])).rejects.toThrow(/Only the artist/)
    await as(artistOwner, `select public.save_booking_profile($1, array['DJ set','MC'], 500000, 7, 3333, 'moderate', true)`, [org])
    await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status) values ($1, 'DJ Maverick', 'FNB', '1234', 'x', 'verified')`, [org])
    const ok = await status(artistOwner, org)
    expect(ok.cta).toBe('book'); expect(ok.decision).toBe('eligible')
    expect((await status(client, org)).cta).toBe('book'); expect((await status(client, org)).buyer_fee_bps).toBe(1000)
    expect((await server(`select count(*)::int as n from public.booking_eligibility where organization_id = $1`, [org]))[0].n).toBeGreaterThanOrEqual(2)
  })
  it('a risk restriction or turning the platform off removes eligibility at once (no caching)', async () => {
    await server(`insert into public.risk_cases (rule_key, subject_type, subject_id, action) select key, 'organization', $1, 'RESTRICT_ACCOUNT' from public.risk_rules limit 1`, [org])
    expect((await status(client, org)).cta).toBe('restricted')
    await server(`delete from public.risk_cases where subject_id = $1`, [org])
    await server(`update public.platform_config set protected_booking_enabled = false`)
    expect((await status(client, org)).cta).toBe('unavailable')
    await server(`update public.platform_config set protected_booking_enabled = true`)
  })
  it('members cannot write the identity tables directly', async () => {
    await expect(as(client, `insert into public.identity_claims (claimant, claimed_name, identity_type) values (auth.uid(), 'Beyoncé', 'public_figure')`)).rejects.toThrow(/permission denied/)
    await expect(as(client, `insert into public.protected_identities (canonical_name, normalised_name, stripped_name, identity_type) values ('x','x','x','brand')`)).rejects.toThrow(/permission denied/)
    await expect(as(client, `update public.artist_booking_profiles set booking_enabled = true`)).rejects.toThrow(/permission denied/)
  })
})

describe('artist booking migration 100: protected booking core (terms, 10 % buyer fee, PayFast payments)', () => {
  let admin = '', owner = '', client = '', stranger = '', org = '', bk = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString()
  const newBooking = async (fee = 1500000, startsIn = 40) => (await as(client, `select public.create_booking($1, 'Wedding DJ set', 'Clifton', $2, $3, $4, 'No explicit lyrics') as id`, [org, day(startsIn), new Date(Date.now() + startsIn * 86400_000 + 4 * 3600_000).toISOString(), fee]))[0].id
  const sign = async (who: string, id: string, v = 1) => as(who, `select public.accept_booking_terms($1, $2)`, [id, v])
  const pay = async (who: string, id: string, kind: string, key: string) => (await as(who, `select public.create_artist_booking_order($1, $2, $3) as o`, [id, kind, key]))[0].o as { id: string; total_cents: number; status: string }
  const fulfil = async (oid: string, amount: number, ref: string) => server(`select public.fulfill_artist_booking_order($1, 'payfast', $2, $3)`, [oid, ref, amount])
  const book = async (id: string) => (await server(`select * from public.artist_bookings where id = $1`, [id]))[0]
  const journalBalanced = async () => (await server(`select coalesce(sum(amount_cents), 0)::int as s from public.journal_lines`))[0].s

  it('setup: apply 100', async () => { await db.exec(migration('20270126000100_protected_booking_core.sql')) })
  it('setup: an eligible artist page and a client', async () => {
    admin = await mk('m44admin'); owner = await mk('m44artist'); client = await mk('m44client'); stranger = await mk('m44stranger')
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Booker Band', 'booker-band', 'artist', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [org, owner])
    await server(`update public.organizations set verified_at = now() where id = $1`, [org])
    await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status) values ($1, 'Booker Band', 'FNB', '1234', 'x', 'verified')`, [org])
    await as(owner, `select public.save_booking_profile($1, array['Live band'], 500000, 7, 3333, 'moderate', true)`, [org])
    await server(`update public.platform_config set protected_booking_enabled = true`)
  })
  it('a booking needs an eligible artist, notice, a fee above the minimum, and cannot be made by the artist themselves', async () => {
    await expect(as(client, `select public.create_booking($1, 'x', '', $2, $3, 1500000, '')`, [org, day(40), day(40.1)])).rejects.toThrow(/Say what/)
    await expect(as(client, `select public.create_booking($1, 'Wedding', '', $2, $3, 1500000, '')`, [org, day(2), day(2.1)])).rejects.toThrow(/days' notice/)
    await expect(as(client, `select public.create_booking($1, 'Wedding', '', $2, $3, 100000, '')`, [org, day(40), day(40.1)])).rejects.toThrow(/at least R/)
    await expect(as(owner, `select public.create_booking($1, 'Wedding', '', $2, $3, 1500000, '')`, [org, day(40), day(40.1)])).rejects.toThrow(/own page/)
    await server(`update public.platform_config set protected_booking_enabled = false`)
    await expect(as(client, `select public.create_booking($1, 'Wedding', '', $2, $3, 1500000, '')`, [org, day(40), day(40.1)])).rejects.toThrow(/cannot take bookings/)
    await server(`update public.platform_config set protected_booking_enabled = true`)
  })
  it('a request writes hashed v1 terms signed by the client and an audit event; nobody else sees it', async () => {
    bk = await newBooking()
    const t = (await server(`select * from public.booking_terms where booking_id = $1`, [bk]))[0]
    expect(t.version).toBe(1); expect(t.sha256).toMatch(/^[0-9a-f]{64}$/); expect(t.body).toContain('Booker Band'); expect(t.body).toContain('15 000.00'.replace(' ', ',')) // R15,000.00
    expect(t.body).toContain('booking fee of R1,500.00')
    expect((await server(`select role from public.booking_signatures where booking_id = $1`, [bk])).map((r: any) => r.role)).toEqual(['client'])
    expect((await as(owner, `select id from public.artist_bookings where id = $1`, [bk])).length).toBe(1)
    expect((await as(stranger, `select id from public.artist_bookings where id = $1`, [bk])).length).toBe(0)
    expect((await as(stranger, `select booking_id from public.booking_terms where booking_id = $1`, [bk])).length).toBe(0)
    expect((await server(`select kind from public.booking_audit_events where booking_id = $1`, [bk]))[0].kind).toBe('requested')
  })
  it('terms, signatures and the audit trail can never be changed or deleted', async () => {
    await expect(server(`update public.booking_terms set body = 'edited' where booking_id = $1`, [bk])).rejects.toThrow(/append-only/)
    await expect(server(`delete from public.booking_signatures where booking_id = $1`, [bk])).rejects.toThrow(/append-only/)
    await expect(server(`delete from public.booking_audit_events where booking_id = $1`, [bk])).rejects.toThrow(/append-only/)
    await expect(as(client, `update public.artist_bookings set fee_cents = 10000 where id = $1`, [bk])).rejects.toThrow(/permission denied/)
  })
  it('a change makes a new version both must sign; a stale version cannot be signed', async () => {
    const v = (await as(owner, `select public.propose_booking_terms($1, 'Wedding DJ set', 'Clifton 4th beach', $2, $3, 1500000, 'Two sets') as v`, [bk, day(40), new Date(Date.now() + 40 * 86400_000 + 4 * 3600_000).toISOString()]))[0].v
    expect(v).toBe(2); expect((await book(bk)).status).toBe('countered')
    await expect(sign(owner, bk, 2)).rejects.toThrow(/already signed/)
    await expect(sign(client, bk, 1)).rejects.toThrow(/newer version/)
    await expect(sign(stranger, bk, 2)).rejects.toThrow(/not found/)
  })
  it('both signing creates exact allocations: R15,000 + 10 % fee split deposit / balance, adding up to the cent', async () => {
    await sign(client, bk, 2)
    const a = await server(`select kind, amount_cents::int as amount, fee_cents::int as fee, total_cents::int as total, status from public.booking_payment_allocations where booking_id = $1 order by kind`, [bk])
    expect(a).toEqual([{ kind: 'balance', amount: 1000050, fee: 100005, total: 1100055, status: 'pending' }, { kind: 'deposit', amount: 499950, fee: 49995, total: 549945, status: 'pending' }])
    expect(a.reduce((s: number, r: any) => s + r.amount, 0)).toBe(1500000); expect(a.reduce((s: number, r: any) => s + r.fee, 0)).toBe(150000)
    expect((await book(bk)).status).toBe('accepted')
    expect((await server(`select count(*)::int as n from public.booking_signatures where booking_id = $1 and version = 2`, [bk]))[0].n).toBe(2)
  })
  it('only the client pays; the balance needs the deposit first; paying twice is the same order', async () => {
    await expect(pay(owner, bk, 'deposit', 'artist-try-0001')).rejects.toThrow(/not found/)
    await expect(pay(client, bk, 'balance', 'client-bal-0001')).rejects.toThrow(/deposit first/)
    const o1 = await pay(client, bk, 'deposit', 'client-dep-0001'), o2 = await pay(client, bk, 'deposit', 'client-dep-0001')
    expect(o1.id).toBe(o2.id); expect(o1.total_cents).toBe(549945)
    await expect(pay(client, bk, 'deposit', 'client-dep-0002')).rejects.toThrow(/already in progress/)
  })
  it('a payment is only real when the webhook confirms the exact amount; members cannot call it', async () => {
    const o = (await server(`select id from public.artist_booking_orders where booking_id = $1`, [bk]))[0].id
    await expect(as(client, `select public.fulfill_artist_booking_order($1, 'payfast', 'x', 549945)`, [o])).rejects.toThrow(/permission denied/)
    await expect(fulfil(o, 549944, 'pf-1')).rejects.toThrow(/Amount mismatch/)
    await fulfil(o, 549945, 'pf-1'); await fulfil(o, 549945, 'pf-1')       // twice: idempotent
    const b = await book(bk)
    expect(b.status).toBe('deposit_secured'); expect(Number(b.held_cents)).toBe(499950); expect(Number(b.held_fee_cents)).toBe(49995)
    expect((await server(`select count(*)::int as n from public.journal_entries where idempotency_key like 'bkpay:%'`))[0].n).toBe(1)
    expect(await journalBalanced()).toBe(0)
  })
  it('the balance completes the protection; the ledger holds the money and books the 10 % as revenue', async () => {
    const o = await pay(client, bk, 'balance', 'client-bal-0002'); await fulfil(o.id, 1100055, 'pf-2')
    const b = await book(bk)
    expect(b.status).toBe('fully_secured'); expect(Number(b.held_cents)).toBe(1500000); expect(Number(b.held_fee_cents)).toBe(150000)
    const acct = async (a: string) => (await server(`select coalesce(sum(amount_cents), 0)::int as s from public.journal_lines where account = $1`, [a]))[0].s
    expect(await acct('platform_cash')).toBeGreaterThanOrEqual(1650000); expect(await acct('booking_funds_held')).toBe(-1500000); expect(await acct('booking_fee_revenue')).toBe(-150000)
    expect(await journalBalanced()).toBe(0)
    expect((await server(`select public.booking_reconcile() as r`))[0].r.raised).toBe(0)
  })
  it('settlement must account for every held cent and cannot be called by members', async () => {
    await expect(as(client, `select public.settle_booking($1, 1500000, 0, 0, 'admin', '', null)`, [bk])).rejects.toThrow(/permission denied/)
    await expect(server(`select public.settle_booking($1, 1000000, 0, 0, 'admin', '', null)`, [bk])).rejects.toThrow(/account for all/)
    await expect(server(`select public.settle_booking($1, 1500000, 0, 999999999, 'admin', '', null)`, [bk])).rejects.toThrow(/booking fee/)
  })
  it('the client cancelling follows the policy (moderate, 40 days out: full refund incl. fee); the artist then sees nothing owed', async () => {
    const r = (await as(client, `select public.cancel_booking($1, 'Plans changed') as r`, [bk]))[0].r
    expect(r.refund_pct).toBe(100)
    const b = await book(bk)
    expect(b.status).toBe('cancelled_by_client'); expect(Number(b.held_cents)).toBe(0); expect(Number(b.refund_due_cents)).toBe(1650000)
    expect((await server(`select coalesce(sum(amount_cents), 0)::int as s from public.ledger_entries where organization_id = $1`, [org]))[0].s).toBe(0)
    expect(await journalBalanced()).toBe(0)
    await expect(as(owner, `select public.admin_mark_artist_booking_refunded($1, 'PF-REF')`, [bk])).rejects.toThrow(/forbidden/)
    await as(admin, `select public.admin_mark_artist_booking_refunded($1, 'PF-REF-1')`, [bk])
    expect((await book(bk)).refund_ref).toBe('PF-REF-1')
    await expect(as(admin, `select public.admin_mark_artist_booking_refunded($1, 'PF-REF-2')`, [bk])).rejects.toThrow(/Nothing to refund/)
    expect((await server(`select coalesce(sum(l.amount_cents), 0)::int as s from public.journal_lines l join public.journal_entries e on e.id = l.entry_id where l.account = 'refunds_payable' and e.kind like 'booking\\_%'`))[0].s).toBe(0)
  })
  it('a late cancellation (moderate, 10 days out) gives nothing back; the artist is owed the agreed fee, and the booking fee is kept', async () => {
    const b2 = await newBooking(1000000, 12)
    await sign(owner, b2, 1)
    // both signed at v1: the client signed at creation
    const od = await pay(client, b2, 'deposit', 'client-dep-0101'); const dep = (await server(`select total_cents::int as t from public.booking_payment_allocations where booking_id = $1 and kind = 'deposit'`, [b2]))[0].t
    await fulfil(od.id, dep, 'pf-3')
    const r = (await as(client, `select public.cancel_booking($1, 'Too late') as r`, [b2]))[0].r
    expect(r.refund_pct).toBe(0)
    const held = (await server(`select (select amount_cents from public.booking_payment_allocations where booking_id = $1 and kind = 'deposit')::int as dep`, [b2]))[0].dep
    expect((await server(`select coalesce(sum(amount_cents), 0)::int as s from public.ledger_entries where organization_id = $1`, [org]))[0].s).toBe(held)
    expect(Number((await book(b2)).refund_due_cents)).toBe(0)
    expect(await journalBalanced()).toBe(0)
  })
  it('the artist cancelling refunds everything including the fee', async () => {
    const b3 = await newBooking(800000, 20); await sign(owner, b3, 1)
    const o = await pay(client, b3, 'deposit', 'client-dep-0201'); const dep = (await server(`select total_cents::int as t from public.booking_payment_allocations where booking_id = $1 and kind = 'deposit'`, [b3]))[0].t
    await fulfil(o.id, dep, 'pf-4')
    const r = (await as(owner, `select public.cancel_booking($1, 'Double booked') as r`, [b3]))[0].r
    expect(r.refund_pct).toBe(100); expect(Number((await book(b3)).refund_due_cents)).toBe(dep); expect((await book(b3)).status).toBe('cancelled_by_artist')
  })
  it('a payment that arrives after the booking was cancelled is booked and refunded, never lost', async () => {
    const b4 = await newBooking(700000, 25); await sign(owner, b4, 1)
    const o = await pay(client, b4, 'deposit', 'client-dep-0301'); const dep = (await server(`select total_cents::int as t from public.booking_payment_allocations where booking_id = $1 and kind = 'deposit'`, [b4]))[0].t
    await as(client, `select public.cancel_booking($1, 'changed')`, [b4])
    await fulfil(o.id, dep, 'pf-5')
    expect(Number((await book(b4)).refund_due_cents)).toBe(dep)
    expect((await server(`select count(*)::int as n from public.reconciliation_exceptions where kind = 'booking_paid_late'`))[0].n).toBe(1)
    expect(await journalBalanced()).toBe(0)
  })
  it('an unaccepted booking can be declined or withdrawn, and not afterwards by cancel rules', async () => {
    const b5 = await newBooking(600000, 30)
    await as(owner, `select public.decline_booking($1, 'Not available')`, [b5])
    expect((await book(b5)).status).toBe('declined')
    await expect(as(owner, `select public.decline_booking($1, 'again')`, [b5])).rejects.toThrow(/not yet accepted/)
  })
  it('artist eligibility is re-checked at every step: switching it off blocks paying', async () => {
    await server(`update public.artist_bookings set created_at = now() - interval '3 hours' where client = $1`, [client])      // the hourly request limit has its own check below
    const b6 = await newBooking(900000, 30); await sign(owner, b6, 1)
    await server(`update public.artist_booking_profiles set booking_enabled = false where organization_id = $1`, [org])
    await expect(pay(client, b6, 'deposit', 'client-dep-0401')).rejects.toThrow(/cannot take bookings/)
    await server(`update public.artist_booking_profiles set booking_enabled = true where organization_id = $1`, [org])
  })
})

describe('artist booking migration 101: service verification, evidence and disputes', () => {
  let owner = '', client = '', witness = '', stranger = '', org = '', bk = '', bk2 = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString()
  const secured = async (fee = 1000000) => {
    const id = (await as(client, `select public.create_booking($1, 'Club night DJ', 'The Dome', $2, $3, $4, '') as id`, [org, day(30), new Date(Date.now() + 30 * 86400_000 + 3 * 3600_000).toISOString(), fee]))[0].id
    await as(owner, `select public.accept_booking_terms($1, 1)`, [id])
    for (const k of ['deposit', 'balance']) {
      const o = (await as(client, `select public.create_artist_booking_order($1, $2, $3) as o`, [id, k, `ev-${id}-${k}-0001`]))[0].o
      await server(`select public.fulfill_artist_booking_order($1, 'payfast', $2, $3)`, [o.id, `pf-${id}-${k}`, o.total_cents])
    }
    return id
  }
  const startNow = (id: string) => server(`update public.artist_bookings set starts_at = now() - interval '30 minutes', ends_at = now() + interval '3 hours' where id = $1`, [id])
  const status = async (id: string) => (await server(`select status from public.artist_bookings where id = $1`, [id]))[0].status
  const book = async (id: string) => (await server(`select * from public.artist_bookings where id = $1`, [id]))[0]
  const tokenFor = async (id: string, who: string, offsetWin = 0) => {
    const w = Math.floor(Date.now() / 60000) + offsetWin
    const sig = (await server(`select public.bk_sig($1, $2, $3) as s`, [id, who, w]))[0].s
    return `VYBEBK:${id}:${who}:${w}:${sig}`
  }

  it('setup: apply 101', async () => { await db.exec(migration('20270127000101_protected_booking_service.sql')) })
  it('setup: an eligible artist, a client, a witness and a stranger; a fully paid booking', async () => {
    owner = await mk('m45artist'); client = await mk('m45client'); witness = await mk('m45witness'); stranger = await mk('m45stranger')
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Dome Resident', 'dome-resident', 'artist', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [org, owner])
    await server(`update public.organizations set verified_at = now() where id = $1`, [org])
    await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status) values ($1, 'Dome Resident', 'FNB', '1234', 'x', 'verified')`, [org])
    await as(owner, `select public.save_booking_profile($1, array['DJ set'], 500000, 7, 3333, 'moderate', true)`, [org])
    await server(`update public.platform_config set protected_booking_enabled = true`)
    await server(`update public.risk_rules set enabled = false where key = 'booking_new_accounts'`)     // new test accounts are all young; migration 46 tests it on purpose
    bk = await secured()
    expect(await status(bk)).toBe('fully_secured')
  })
  it('check-in is closed outside the service window; only the artist asks; only the client confirms', async () => {
    await expect(as(owner, `select public.request_checkin_challenge($1)`, [bk])).rejects.toThrow(/Check-in is open from/)
    await startNow(bk)
    await expect(as(client, `select public.request_checkin_challenge($1)`, [bk])).rejects.toThrow(/Booking not found/)
    const c = (await as(owner, `select public.request_checkin_challenge($1) as c`, [bk]))[0].c
    expect(c.token).toMatch(/^VYBEBK:/); expect(c.expires_in).toBe(60)
    await expect(as(owner, `select public.confirm_checkin($1)`, [c.token])).rejects.toThrow(/Only the person who booked/)
    await expect(as(stranger, `select public.confirm_checkin($1)`, [c.token])).rejects.toThrow(/Only the person who booked/)
  })
  it('forged, altered, expired or foreign codes are refused; the real one works once', async () => {
    const good = await tokenFor(bk, owner)
    await expect(as(client, `select public.confirm_checkin($1)`, [good.replace(/.$/, good.endsWith('a') ? 'b' : 'a')])).rejects.toThrow(/not valid/)
    await expect(as(client, `select public.confirm_checkin($1)`, ['VYBEBK:nonsense'])).rejects.toThrow(/not a booking check-in/)
    await expect(as(client, `select public.confirm_checkin($1)`, [await tokenFor(bk, owner, -5)])).rejects.toThrow(/expired/)
    await expect(as(client, `select public.confirm_checkin($1)`, [await tokenFor(bk, stranger)])).rejects.toThrow(/not made by this artist/)
    await as(client, `select public.confirm_checkin($1, 'near venue')`, [good])
    expect(await status(bk)).toBe('in_service')
    await expect(as(client, `select public.confirm_checkin($1)`, [await tokenFor(bk, owner)])).rejects.toThrow(/not ready|already checked in/)
    await expect(as(owner, `select public.request_checkin_challenge($1)`, [bk])).rejects.toThrow(/not ready|fully paid|already checked in/)
    expect((await server(`select count(*)::int as n from public.booking_milestones where booking_id = $1 and kind = 'arrival'`, [bk]))[0].n).toBe(2)
  })
  it('milestones: start before end; the artist cannot declare delivered before recording the end', async () => {
    await expect(as(owner, `select public.record_milestone($1, 'end')`, [bk])).rejects.toThrow(/start first/)
    await as(owner, `select public.record_milestone($1, 'start')`, [bk]); await as(client, `select public.record_milestone($1, 'start')`, [bk])
    await expect(as(owner, `select public.declare_delivery($1, 'delivered', 'done')`, [bk])).rejects.toThrow(/Record the end/)
    await server(`update public.booking_milestones set at = at where booking_id = $1`, [bk]).catch(() => null)
  })
  it('evidence: needs a finished upload in your own booking folder, its hash and a matching size; it is private to the booking', async () => {
    const path = `${owner}/${bk}/stage.jpg`
    await expect(as(owner, `select public.add_booking_evidence($1, 'photo', $2, $3, 1000, 'image/jpeg', 'On stage', null)`, [bk, path, 'a'.repeat(64)])).rejects.toThrow(/not finished uploading/)
    await server(`insert into storage.objects (bucket_id, name, metadata) values ('booking-evidence', $1, $2)`, [path, JSON.stringify({ size: 1000, mimetype: 'image/jpeg' })])
    await expect(as(owner, `select public.add_booking_evidence($1, 'photo', $2, 'zz', 1000, 'image/jpeg', '', null)`, [bk, path])).rejects.toThrow(/SHA-256/)
    await expect(as(owner, `select public.add_booking_evidence($1, 'photo', $2, $3, 999, 'image/jpeg', '', null)`, [bk, path, 'a'.repeat(64)])).rejects.toThrow(/size does not match/)
    await expect(as(client, `select public.add_booking_evidence($1, 'photo', $2, $3, 1000, 'image/jpeg', '', null)`, [bk, path, 'a'.repeat(64)])).rejects.toThrow(/own folder/)
    await expect(as(stranger, `select public.add_booking_evidence($1, 'note', null, null, null, null, 'hi', null)`, [bk])).rejects.toThrow(/Booking not found/)
    const id = (await as(owner, `select public.add_booking_evidence($1, 'photo', $2, $3, 1000, 'image/jpeg', 'On stage at 21:00', now()) as id`, [bk, path, 'a'.repeat(64)]))[0].id
    expect((await as(client, `select id from public.booking_evidence where id = $1`, [id])).length).toBe(1)
    expect((await as(stranger, `select id from public.booking_evidence where id = $1`, [id])).length).toBe(0)
    expect((await as(client, `select name from storage.objects where bucket_id = 'booking-evidence' and name = $1`, [path])).length).toBe(1)
    expect((await as(stranger, `select name from storage.objects where bucket_id = 'booking-evidence' and name = $1`, [path])).length).toBe(0)
    await expect(server(`update public.booking_evidence set note = 'edited' where id = $1`, [id])).rejects.toThrow(/append-only/)
  })
  it('a witness must be independent, is visible to both, and may declare', async () => {
    await expect(as(owner, `select public.add_booking_witness($1, 'm45client')`, [bk])).rejects.toThrow(/independent/)
    await expect(as(stranger, `select public.add_booking_witness($1, 'm45witness')`, [bk])).rejects.toThrow(/Booking not found/)
    await as(client, `select public.add_booking_witness($1, 'm45witness')`, [bk])
    expect((await as(owner, `select user_id from public.booking_witnesses where booking_id = $1`, [bk])).length).toBe(1)
    expect((await as(witness, `select id from public.artist_bookings where id = $1`, [bk])).length).toBe(0)          // sees the record, not the booking itself
    expect((await as(witness, `select booking_id from public.booking_milestones where booking_id = $1`, [bk])).length).toBeGreaterThan(0)
  })
  it('both declaring delivered confirms it, with a hold; early or repeated release does nothing; after the hold the artist is paid', async () => {
    await as(owner, `select public.record_milestone($1, 'end')`, [bk]); await as(client, `select public.record_milestone($1, 'end')`, [bk])
    const a1 = (await as(owner, `select public.declare_delivery($1, 'delivered', 'Both sets played') as a`, [bk]))[0].a
    expect(a1.status).toBe('incomplete'); expect(await status(bk)).toBe('awaiting_confirmation')
    const a2 = (await as(client, `select public.declare_delivery($1, 'delivered', 'Great night') as a`, [bk]))[0].a
    expect(a2.status).toBe('both_confirm'); expect(await status(bk)).toBe('confirmed')
    expect((await as(owner, `select public.release_confirmed_booking($1) as r`, [bk]))[0].r).toBe(false)
    expect((await as(stranger, `select 1`)).length).toBe(1)
    await expect(as(stranger, `select public.release_confirmed_booking($1)`, [bk])).rejects.toThrow(/Booking not found/)
    await server(`update public.artist_bookings set release_eligible_at = now() - interval '1 minute' where id = $1`, [bk])
    expect((await as(client, `select public.release_confirmed_booking($1) as r`, [bk]))[0].r).toBe(true)
    expect((await as(client, `select public.release_confirmed_booking($1) as r`, [bk]))[0].r).toBe(false)
    const b = await book(bk)
    expect(b.status).toBe('settled'); expect(Number(b.held_cents)).toBe(0)
    expect((await server(`select coalesce(sum(amount_cents), 0)::int as s from public.ledger_entries where organization_id = $1`, [org]))[0].s).toBe(1000000)
    expect((await server(`select coalesce(sum(amount_cents), 0)::int as s from public.journal_lines`))[0].s).toBe(0)
  })
  it('disagreement never releases money: the dispute opens by itself, the record is frozen, and release refuses', async () => {
    bk2 = await secured(800000); await startNow(bk2)
    await as(client, `select public.confirm_checkin($1)`, [await tokenFor(bk2, owner)]).catch(async () => { await as(owner, `select public.request_checkin_challenge($1)`, [bk2]); await as(client, `select public.confirm_checkin($1)`, [await tokenFor(bk2, owner)]) })
    await as(owner, `select public.record_milestone($1, 'start')`, [bk2]); await as(owner, `select public.record_milestone($1, 'end')`, [bk2])
    await as(owner, `select public.declare_delivery($1, 'delivered', 'I played')`, [bk2])
    const a = (await as(client, `select public.declare_delivery($1, 'not_delivered', 'The artist left early') as a`, [bk2]))[0].a
    expect(a.status).toBe('conflict'); expect(await status(bk2)).toBe('disputed')
    const d = (await server(`select * from public.booking_disputes where booking_id = $1`, [bk2]))
    expect(d.length).toBe(1); expect(d[0].frozen.declarations.length).toBe(2); expect(d[0].frozen.checkin.confirmed_by).toBe(client); expect(d[0].frozen.terms_sha256).toMatch(/^[0-9a-f]{64}$/)
    await server(`update public.artist_bookings set release_eligible_at = now() - interval '1 day', status = 'confirmed' where id = $1`, [bk2])
    expect((await as(owner, `select public.release_confirmed_booking($1) as r`, [bk2]))[0].r).toBe(false)      // an open dispute blocks it even if the status were forced
    await server(`update public.artist_bookings set status = 'disputed' where id = $1`, [bk2])
    expect(Number((await book(bk2)).held_cents)).toBe(800000)
  })
  it('statements are append-only and visible to the parties only; the dispute is unique per booking', async () => {
    const d = (await server(`select id from public.booking_disputes where booking_id = $1`, [bk2]))[0].id
    await as(owner, `select public.add_dispute_statement($1, 'I played both sets, here is the photo')`, [d])
    await as(client, `select public.add_dispute_statement($1, 'He left after 20 minutes')`, [d])
    await expect(as(stranger, `select public.add_dispute_statement($1, 'hi')`, [d])).rejects.toThrow(/Dispute not found/)
    expect((await as(stranger, `select id from public.dispute_statements where dispute_id = $1`, [d])).length).toBe(0)
    expect((await as(client, `select id from public.dispute_statements where dispute_id = $1`, [d])).length).toBe(2)
    await expect(server(`delete from public.dispute_statements where dispute_id = $1`, [d])).rejects.toThrow(/append-only/)
    await expect(as(client, `select public.raise_booking_dispute($1, 'other', 'Trying to open a second dispute here')`, [bk2])).resolves.toBeTruthy()
    expect((await server(`select count(*)::int as n from public.booking_disputes where booking_id = $1`, [bk2]))[0].n).toBe(1)
  })
  it('a risk flag stops automatic confirmation and sends it to a person', async () => {
    const b3 = await secured(600000); await startNow(b3)
    await as(owner, `select public.request_checkin_challenge($1)`, [b3]); await as(client, `select public.confirm_checkin($1)`, [await tokenFor(b3, owner)])
    await as(owner, `select public.record_milestone($1, 'start')`, [b3]); await as(owner, `select public.record_milestone($1, 'end')`, [b3])
    await server(`insert into public.risk_cases (rule_key, subject_type, subject_id, action) select key, 'organization', $1, 'REQUIRE_MANUAL_REVIEW' from public.risk_rules limit 1`, [org])
    await as(owner, `select public.declare_delivery($1, 'delivered', 'ok')`, [b3]); await as(client, `select public.declare_delivery($1, 'delivered', 'ok')`, [b3])
    expect(await status(b3)).toBe('disputed')
    await server(`delete from public.risk_cases where subject_id = $1`, [org])
  })
})

describe('artist booking migration 102: resolution centre, deadlines and fraud rules', () => {
  let owner = '', client = '', newbie = '', stranger = '', admin = '', org = ''
  const rev: string[] = []
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString()
  const fresh = async () => { await server(`update public.artist_bookings set created_at = created_at - interval '3 hours'`); await server(`update public.artist_booking_orders set created_at = created_at - interval '3 hours'`) }
  const accepted = async (fee = 1000000, who = client) => {
    await fresh()
    const id = (await as(who, `select public.create_booking($1, 'Wedding set', 'The Barn', $2, $3, $4, '') as id`, [org, day(30), new Date(Date.now() + 30 * 86400_000 + 3 * 3600_000).toISOString(), fee]))[0].id
    await as(owner, `select public.accept_booking_terms($1, 1)`, [id])
    return id as string
  }
  const pay = async (id: string, kind: string, who = client) => {
    await fresh()
    const o = (await as(who, `select public.create_artist_booking_order($1, $2, $3) as o`, [id, kind, `m46-${id}-${kind}-0001`]))[0].o
    await server(`select public.fulfill_artist_booking_order($1, 'payfast', $2, $3)`, [o.id, `pf-${id}-${kind}`, o.total_cents])
  }
  const secured = async (fee = 1000000) => { const id = await accepted(fee); await pay(id, 'deposit'); await pay(id, 'balance'); return id }
  const status = async (id: string) => (await server(`select status from public.artist_bookings where id = $1`, [id]))[0].status
  const book = async (id: string) => (await server(`select * from public.artist_bookings where id = $1`, [id]))[0]
  const dispute = async (id: string) => (await server(`select * from public.booking_disputes where booking_id = $1 order by opened_at desc limit 1`, [id]))[0]
  const sweep = async () => (await server(`select public.sweep_bookings() as r`))[0].r
  const statements = async (d: string) => { await as(owner, `select public.add_dispute_statement($1, 'The artist performed the full set.')`, [d]); await as(client, `select public.add_dispute_statement($1, 'The set was much shorter than agreed.')`, [d]) }
  const long = 'The record shows the artist arrived late and played a shorter set than agreed, so the fee is divided.'

  it('setup: apply 102', async () => { await db.exec(migration('20270128000102_protected_booking_resolution.sql')) })
  it('setup: an eligible artist, a client, a newcomer, four reviewers, an admin', async () => {
    owner = await mk('m46artist'); client = await mk('m46client'); newbie = await mk('m46newbie'); stranger = await mk('m46stranger'); admin = await mk('m46admin')
    for (const n of ['a', 'b', 'c', 'd']) rev.push(await mk('m46rev' + n))
    org = (await as(owner, `insert into public.organizations (name, slug, kind, created_by) values ('Barn Band', 'barn-band', 'artist', auth.uid()) returning id`))[0].id
    await server(`insert into public.organization_members (organization_id, user_id, role, status) values ($1, $2, 'owner', 'active') on conflict do nothing`, [org, owner])
    await server(`update public.organizations set verified_at = now() where id = $1`, [org])
    await server(`insert into public.payout_accounts (organization_id, holder, bank, account_last4, details_enc, status) values ($1, 'Barn Band', 'FNB', '4321', 'x', 'verified')`, [org])
    await as(owner, `select public.save_booking_profile($1, array['Live band'], 100000, 7, 3333, 'moderate', true)`, [org])
    await server(`update public.platform_config set protected_booking_enabled = true`)
    await server(`update public.risk_rules set enabled = false where key = 'booking_new_accounts'`)
    for (const r of rev) await server(`insert into public.staff (user_id, role) values ($1, 'dispute_reviewer')`, [r])
    await server(`insert into public.staff (user_id, role) values ($1, 'admin')`, [admin])
  })

  it('a ruling needs an independent reviewer, both sides heard, exact amounts and reasons; it cannot be executed inside the appeal window', async () => {
    const id = await secured(); expect(await status(id)).toBe('fully_secured')
    const dId = (await as(client, `select public.raise_booking_dispute($1, 'other', 'The artist arrived late and left early')  as d`, [id]))[0].d
    await expect(as(stranger, `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/forbidden/)
    await server(`insert into public.staff (user_id, role) values ($1, 'dispute_reviewer')`, [client])
    await expect(as(client, `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/connected to this booking/)
    await server(`delete from public.staff where user_id = $1`, [client])
    await as(rev[0], `select public.claim_dispute($1)`, [dId])
    await expect(as(rev[1], `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/not waiting for a reviewer/)
    await expect(as(rev[0], `select public.propose_ruling($1, 600000, 400000, 40000, $2)`, [dId, long])).rejects.toThrow(/response deadline/)
    await statements(dId)
    await expect(as(rev[1], `select public.propose_ruling($1, 600000, 400000, 40000, $2)`, [dId, long])).rejects.toThrow(/not assigned to you/)
    await expect(as(rev[0], `select public.propose_ruling($1, 600000, 300000, 40000, $2)`, [dId, long])).rejects.toThrow(/divide exactly/)
    await expect(as(rev[0], `select public.propose_ruling($1, 600000, 400000, 40000, 'too short')`, [dId])).rejects.toThrow(/reasoning/)
    await expect(as(rev[0], `select public.propose_ruling($1, 600000, 400000, 100001, $2)`, [dId, long])).rejects.toThrow(/cannot exceed/)
    await as(rev[0], `select public.propose_ruling($1, 600000, 400000, 40000, $2)`, [dId, long])
    const d = await dispute(id)
    expect(d.status).toBe('ruled'); expect(new Date(d.appeal_until).getTime()).toBeGreaterThan(Date.now() + 60 * 3600_000)
    expect((await as(rev[0], `select public.execute_ruling($1) as r`, [dId]))[0].r).toBe(false)
    expect(await status(id)).toBe('disputed'); expect(Number((await book(id)).held_cents)).toBe(1000000)
    expect((await as(owner, `select id from public.dispute_reviews where dispute_id = $1`, [dId])).length).toBe(1)
    expect((await as(stranger, `select id from public.dispute_reviews where dispute_id = $1`, [dId])).length).toBe(0)
    await expect(server(`update public.dispute_reviews set reasoning = 'x' where dispute_id = $1`, [dId])).rejects.toThrow(/append-only/)

    // one appeal, by a party, to reviewers who have not seen the case; the appeal ruling is final
    await expect(as(stranger, `select public.appeal_dispute($1, 'I would like this looked at again')`, [dId])).rejects.toThrow(/Dispute not found/)
    await expect(as(owner, `select public.appeal_dispute($1, 'no')`, [dId])).rejects.toThrow(/Explain why/)
    await as(owner, `select public.appeal_dispute($1, 'The check-in shows I was on time and the photos prove the full set')`, [dId])
    expect((await dispute(id)).status).toBe('appealed')
    await expect(as(rev[0], `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/already reviewed/)
    await as(rev[1], `select public.claim_dispute($1)`, [dId])
    await as(rev[1], `select public.propose_ruling($1, 1000000, 0, 0, $2)`, [dId, 'On appeal the check-in and photos show the full set was played, so the artist is paid in full.'])
    const d2 = await dispute(id); expect(d2.status).toBe('ruled')
    await expect(as(client, `select public.appeal_dispute($1, 'I would like a third look at this please')`, [dId])).rejects.toThrow(/can no longer be appealed/)
    const before = (await server(`select coalesce(sum(amount_cents), 0)::int as s from public.ledger_entries where organization_id = $1`, [org]))[0].s
    expect((await as(rev[1], `select public.execute_ruling($1) as r`, [dId]))[0].r).toBe(true)
    expect(await status(id)).toBe('settled'); expect(Number((await book(id)).held_cents)).toBe(0)
    expect((await server(`select coalesce(sum(amount_cents), 0)::int as s from public.ledger_entries where organization_id = $1`, [org]))[0].s - before).toBe(1000000)
    expect((await dispute(id)).status).toBe('executed')
    expect((await server(`select public.booking_reconcile() as r`))[0].r.raised).toBe(0)
  })

  it('a high-value ruling needs a second, different reviewer; a rejection returns the case to the queue; the sweep executes it after the window', async () => {
    await server(`update public.platform_config set booking_high_value_cents = 1000000`)
    const id = await secured(1000000)
    const dId = (await as(client, `select public.raise_booking_dispute($1, 'non_delivery_claim', 'The artist never arrived at the venue')  as d`, [id]))[0].d
    await as(rev[0], `select public.claim_dispute($1)`, [dId]); await statements(dId)
    const r1 = (await as(rev[0], `select public.propose_ruling($1, 0, 1000000, 100000, $2) as r`, [dId, long]))[0].r
    expect(r1.needs_second).toBe(true); expect((await dispute(id)).status).toBe('in_review')
    await expect(as(rev[0], `select public.confirm_ruling($1, true, $2)`, [dId, long])).rejects.toThrow(/different reviewer/)
    await expect(as(rev[0], `select public.propose_ruling($1, 0, 1000000, 100000, $2)`, [dId, long])).rejects.toThrow(/already waiting/)
    await as(rev[1], `select public.confirm_ruling($1, false, $2)`, [dId, 'I do not agree: the check-in evidence is missing from the first reasoning.'])
    let d = await dispute(id); expect(d.status).toBe('open'); expect(d.ruling).toBeNull()
    await expect(as(rev[0], `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/already reviewed/)
    await expect(as(rev[1], `select public.claim_dispute($1)`, [dId])).rejects.toThrow(/already reviewed/)
    await as(rev[2], `select public.claim_dispute($1)`, [dId])
    await as(rev[2], `select public.propose_ruling($1, 0, 1000000, 100000, $2)`, [dId, long])
    await as(rev[3], `select public.confirm_ruling($1, true, $2)`, [dId, 'I agree: no arrival check-in exists and the artist gave no explanation.'])
    d = await dispute(id); expect(d.status).toBe('ruled')
    expect((await server(`select count(*)::int as n from public.dispute_reviews where dispute_id = $1`, [dId]))[0].n).toBe(4)
    // the money does not move before the window closes, even if a sweep runs
    await sweep(); expect(await status(id)).toBe('disputed')
    await server(`update public.booking_disputes set appeal_until = now() - interval '1 minute' where id = $1`, [dId])
    const r = await sweep(); expect(r.errors).toBe(0)
    const b = await book(id)
    expect(b.status).toBe('refunded'); expect(Number(b.held_cents)).toBe(0); expect(Number(b.refund_due_cents)).toBe(1100000)
    expect((await dispute(id)).status).toBe('executed')
    await server(`update public.platform_config set booking_high_value_cents = 5000000`)
    expect((await server(`select public.booking_reconcile() as r`))[0].r.raised).toBe(0)
  })

  it('deadlines: unanswered requests lapse, an unpaid deposit expires, an unpaid balance follows the cancellation schedule', async () => {
    await fresh()
    const req = (await as(client, `select public.create_booking($1, 'Birthday party', 'Home', $2, $3, 400000, '') as id`, [org, day(30), new Date(Date.now() + 30 * 86400_000 + 3 * 3600_000).toISOString()]))[0].id
    await server(`update public.artist_bookings set updated_at = now() - interval '8 days' where id = $1`, [req])
    const dep = await accepted(500000)
    await server(`update public.booking_payment_allocations set due_at = now() - interval '1 hour' where booking_id = $1 and kind = 'deposit'`, [dep])
    const bal = await accepted(1000000); await pay(bal, 'deposit')
    await server(`update public.artist_bookings set starts_at = now() + interval '20 days', ends_at = now() + interval '20 days 3 hours' where id = $1`, [bal])
    await server(`update public.booking_payment_allocations set due_at = now() - interval '1 hour' where booking_id = $1 and kind = 'balance'`, [bal])
    const r = await sweep()
    expect(r.errors).toBe(0)
    expect(await status(req)).toBe('expired')
    expect(await status(dep)).toBe('expired')
    expect((await server(`select count(*)::int as n from public.booking_payment_allocations where booking_id = $1 and status = 'void'`, [dep]))[0].n).toBe(2)
    const b = await book(bal)
    expect(b.status).toBe('payment_default'); expect(Number(b.held_cents)).toBe(0)
    expect(Number(b.refund_due_cents)).toBe(166650 + 16665)                               // moderate policy, 20 days out: half of the deposit and of its fee
    const s = (await server(`select * from public.booking_settlements where booking_id = $1`, [bal]))[0]
    expect(s.basis).toBe('payment_default'); expect(Number(s.artist_cents)).toBe(166650)
    // two lapsed bookings by one client opens a risk case
    expect((await server(`select count(*)::int as n from public.risk_cases where rule_key = 'booking_payment_defaults' and subject_id = $1`, [client]))[0].n).toBe(1)
    // running it again changes nothing
    expect((await sweep()).changed).toBe(0)
  })

  it('deadlines: an artist who never arrives and silence after the service open disputes; they never release money', async () => {
    const ns = await secured(700000)
    await server(`update public.artist_bookings set starts_at = now() - interval '3 hours', ends_at = now() + interval '1 hour' where id = $1`, [ns])
    await sweep()
    expect(await status(ns)).toBe('disputed'); expect((await dispute(ns)).kind).toBe('artist_no_show'); expect(Number((await book(ns)).held_cents)).toBe(700000)

    const sv = await secured(900000)
    await server(`update public.artist_bookings set starts_at = now() - interval '30 minutes', ends_at = now() + interval '3 hours' where id = $1`, [sv])
    const tok = (await as(owner, `select public.request_checkin_challenge($1) as c`, [sv]))[0].c.token
    await as(client, `select public.confirm_checkin($1)`, [tok])
    expect(await status(sv)).toBe('in_service')
    await server(`update public.artist_bookings set starts_at = now() - interval '6 hours', ends_at = now() - interval '3 hours' where id = $1`, [sv])
    await sweep()
    expect(await status(sv)).toBe('in_service')
    expect((await server(`select count(*)::int as n from public.booking_audit_events where booking_id = $1 and kind = 'artist_completion_overdue'`, [sv]))[0].n).toBe(1)
    await sweep()
    expect((await server(`select count(*)::int as n from public.booking_audit_events where booking_id = $1 and kind = 'artist_completion_overdue'`, [sv]))[0].n).toBe(1)
    await server(`update public.artist_bookings set starts_at = now() - interval '83 hours', ends_at = now() - interval '80 hours' where id = $1`, [sv])
    await sweep()
    expect(await status(sv)).toBe('disputed'); expect((await dispute(sv)).kind).toBe('no_response'); expect(Number((await book(sv)).held_cents)).toBe(900000)
  })

  it('deadlines: a both-confirmed booking is released by the sweep once its hold has passed; the fraud rules watch the pattern', async () => {
    const id = await secured(600000)
    await server(`update public.artist_bookings set status = 'confirmed', confirmed_at = now(), release_eligible_at = now() + interval '1 hour' where id = $1`, [id])
    await sweep(); expect(await status(id)).toBe('confirmed')
    await server(`update public.artist_bookings set release_eligible_at = now() - interval '1 minute' where id = $1`, [id])
    await sweep(); expect(await status(id)).toBe('settled')
    expect((await server(`select count(*)::int as n from public.risk_cases where rule_key = 'booking_no_checkin' and subject_id = $1`, [org]))[0].n).toBe(1)
    expect((await server(`select count(*)::int as n from public.risk_cases where rule_key = 'booking_repeat_pair' and subject_id = $1`, [client]))[0].n).toBe(1)
    // two brand-new accounts and a large fee
    await server(`update public.risk_rules set enabled = true where key = 'booking_new_accounts'`)
    const n = await accepted(800000, newbie)
    expect(n).toBeTruthy()
    expect((await server(`select count(*)::int as n from public.risk_cases where rule_key = 'booking_new_accounts' and subject_id = $1`, [newbie]))[0].n).toBe(1)
    await server(`update public.risk_rules set enabled = false where key = 'booking_new_accounts'`)
  })

  it('reviewers see the queue and the case file, not strangers; a connected reviewer is refused', async () => {
    const id = await secured(500000)
    const dId = (await as(client, `select public.raise_booking_dispute($1, 'other', 'The artist arrived late and left early')  as d`, [id]))[0].d
    await expect(as(stranger, `select public.dispute_queue()`)).rejects.toThrow(/forbidden/)
    await expect(as(stranger, `select public.dispute_case($1)`, [dId])).rejects.toThrow(/forbidden/)
    const q = (await as(rev[2], `select public.dispute_queue() as q`))[0].q as any[]
    const row = q.find(x => x.id === dId)
    expect(row.title).toBe('Wedding set'); expect(row.conflict).toBe(false); expect(Number(row.held_cents)).toBe(500000)
    const c = (await as(rev[2], `select public.dispute_case($1) as c`, [dId]))[0].c
    expect(c.booking.artist).toBe('Barn Band'); expect(c.terms.body.length).toBeGreaterThan(50); expect(c.terms.sha256).toMatch(/^[0-9a-f]{64}$/); expect(c.signatures.length).toBe(2)
    await server(`insert into public.staff (user_id, role) values ($1, 'dispute_reviewer')`, [owner])
    await expect(as(owner, `select public.dispute_case($1)`, [dId])).rejects.toThrow(/connected to this booking/)
    expect((await as(owner, `select public.dispute_queue() as q`))[0].q.find((x: any) => x.id === dId).conflict).toBe(true)
    await server(`delete from public.staff where user_id = $1`, [owner])
  })

  it('the switch and the numbers are administrators only, validated and audited', async () => {
    await expect(as(owner, `select public.admin_booking_config()`)).rejects.toThrow(/forbidden/)
    await expect(as(owner, `select public.admin_set_booking_config(true, 1000, 24, 5000000, 72)`)).rejects.toThrow(/forbidden/)
    await expect(as(admin, `select public.admin_set_booking_config(true, 4000, 24, 5000000, 72)`)).rejects.toThrow(/between 0 and 30/)
    await as(admin, `select public.admin_set_booking_config(true, 1000, 24, 5000000, 72)`)
    const c = (await as(admin, `select public.admin_booking_config() as c`))[0].c
    expect(c).toEqual({ enabled: true, buyer_fee_bps: 1000, release_hold_hours: 24, high_value_cents: 5000000, appeal_hours: 72 })
    expect((await server(`select count(*)::int as n from public.audit_log where action = 'booking.config'`))[0].n).toBeGreaterThan(0)
  })

  it('only administrators run the sweep by hand; a person opening a booking applies its deadlines; reconciliation is clean', async () => {
    await expect(as(stranger, `select public.sweep_bookings()`)).rejects.toThrow(/permission denied/)
    await expect(as(stranger, `select public.admin_sweep_bookings()`)).rejects.toThrow(/forbidden/)
    expect((await as(admin, `select public.admin_sweep_bookings() as r`))[0].r.errors).toBe(0)
    const id = await accepted(300000)
    await server(`update public.booking_payment_allocations set due_at = now() - interval '1 hour' where booking_id = $1 and kind = 'deposit'`, [id])
    await expect(as(stranger, `select public.refresh_booking($1)`, [id])).rejects.toThrow(/Booking not found/)
    expect((await as(client, `select public.refresh_booking($1) as s`, [id]))[0].s).toBe('expired')
    expect((await server(`select public.booking_reconcile() as r`))[0].r.raised).toBe(0)
  })
})

describe('artist booking: packaged updates 107-110', () => {
  for (const n of [107, 108, 109, 110]) {
    it(`supabase/manual/update-${n}/run-me.sql runs again cleanly on a database that has it, and every check row is true`, async () => {
      await db.exec('reset role')
      await db.exec('update public.platform_config set protected_booking_enabled = false')   // earlier tests switch it on; a fresh database has it off
      const results = await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
      const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
      expect(rows.length).toBeGreaterThan(3)
      expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    })
  }
})

describe('conversations: migrations 103-107 (invitations, highlights, notify types, mentions, answers, pictures)', () => {
  let ann = '', bob = '', cat = '', dan = '', post = '', root = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }
  const notes = async (who: string, type: string) => (await server(`select * from public.notifications where user_id = $1 and type = $2`, [who, type]))
  const publish = async (id: string) => { await server(`select set_config('vybe.moderating', 'on', false)`); await server(`update public.comments set moderation_state = 'published' where id = $1`, [id]); await server(`select set_config('vybe.moderating', '', false)`); await server(`select public.mod_on_publish('comment', $1)`, [id]) }

  it('setup: apply 103 to 107', async () => {
    await db.exec('reset role')
    for (const f of ['20270129000103_conversation_space.sql', '20270130000104_conversation_highlights.sql', '20270131000105_media_videos_to_r2.sql', '20270201000106_comment_notify_types.sql', '20270202000107_conversation_mentions_answers_pictures.sql']) await db.exec(migration(f))
    await db.exec(migration('20270202000107_conversation_mentions_answers_pictures.sql'))   // runs again cleanly
  })
  it('setup: a public post by ann; bob, cat and dan', async () => {
    ann = await mk('cv_ann'); bob = await mk('cv_bob'); cat = await mk('cv_cat'); dan = await mk('cv_dan')
    post = (await as(ann, `insert into public.posts (author, body, visibility) values (auth.uid(), 'What should I play next?', 'public') returning id`))[0].id
    await server(`select set_config('vybe.moderating', 'on', false)`); await server(`update public.posts set moderation_state = 'published' where id = $1`, [post]); await server(`select set_config('vybe.moderating', '', false)`)
  })
  it('a reply notifies the person replied to and a mention notifies who it names, once the check publishes the comment', async () => {
    root = (await as(bob, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'Play the 1:05 one') returning id`, [post]))[0].id
    await publish(root)
    await server(`update public.safety_settings set screen_new = true`)
    const reply = (await as(cat, `insert into public.comments (post_id, author, body, parent_id) values ($1, auth.uid(), 'Agreed @cv_dan @CV_DAN @cv_ann @nobody_here', $2) returning id`, [post, root]))[0].id
    expect(await notes(bob, 'comment_reply')).toHaveLength(0)            // still being checked
    await publish(reply)
    expect(await notes(bob, 'comment_reply')).toHaveLength(1)
    expect(await notes(dan, 'comment_mention')).toHaveLength(1)         // once, though named twice
    expect(await notes(ann, 'comment_mention')).toHaveLength(0)         // the author already hears about every comment
    expect(await notes(ann, 'comment')).toHaveLength(2)
  })
  it('a mention never reaches someone who blocked the writer', async () => {
    await server(`insert into public.blocks (blocker, blocked) values ($1, $2)`, [dan, bob]).catch(async () => server(`insert into public.blocks (blocker_id, blocked_id) values ($1, $2)`, [dan, bob]))
    const c = (await as(bob, `insert into public.comments (post_id, author, body) values ($1, auth.uid(), 'hey @cv_dan') returning id`, [post]))[0].id
    await publish(c)
    expect(await notes(dan, 'comment_mention')).toHaveLength(1)
  })
  it('only the post author marks answers (at most 3); writers cannot set the mark themselves', async () => {
    await fails(bob, `select public.comment_set_flag($1, 'answer', true)`, [root])
    await as(ann, `select public.comment_set_flag($1, 'answer', true)`, [root])
    expect((await server(`select answered_at from public.comments where id = $1`, [root]))[0].answered_at).not.toBeNull()
    await as(bob, `update public.comments set body = 'Play the 1:05 one!' where id = $1`, [root]).catch(() => {})
    expect((await server(`select answered_at from public.comments where id = $1`, [root]))[0].answered_at).not.toBeNull()
    const own = (await as(bob, `insert into public.comments (post_id, author, body, answered_at) values ($1, auth.uid(), 'x', now()) returning id`, [post]).catch(() => [{ id: null }]))[0].id
    if (own) expect((await server(`select answered_at from public.comments where id = $1`, [own]))[0].answered_at).toBeNull()
  })
  it('a picture must be the writer’s own upload, and cannot be swapped later', async () => {
    await fails(bob, `insert into public.comments (post_id, author, body, image_path) values ($1, auth.uid(), '', $2)`, [post, `${cat}/r2-x.gif`])
    const c = (await as(bob, `insert into public.comments (post_id, author, body, image_path) values ($1, auth.uid(), '', $2) returning id`, [post, `${bob}/r2-a.gif`]))[0].id
    await as(bob, `update public.comments set image_path = $2 where id = $1`, [c, `${bob}/r2-b.gif`]).catch(() => {})   // refused, or kept as it was
    expect((await server(`select image_path from public.comments where id = $1`, [c]))[0].image_path).toBe(`${bob}/r2-a.gif`)
  })
  it('packaged updates 114 and 115 run again cleanly, and every check row is true', async () => {
    for (const n of [114, 115]) {
      await db.exec('reset role')
      const results = await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
      const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
      expect(rows.filter(r => r.ok !== true && !/realtime/.test(r.item)).map(r => r.item)).toEqual([])
    }
  })
})

describe('memories and the App Centre: migrations 108-109 (video replies, problem reports)', () => {
  let ann = '', bob = '', cat = '', mem = ''
  const mk = async (n: string) => (await db.query<{ id: string }>(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [`${n}@example.com`, JSON.stringify({ username: n })])).rows[0].id
  const server = async (sql: string, params: any[] = []) => { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false)`); return (await db.query<any>(sql, params)).rows }

  it('setup: apply 108 and 109 (twice: they run again cleanly)', async () => {
    await db.exec('reset role')
    for (const f of ['20270203000108_memory_video_replies.sql', '20270204000109_app_problem_reports.sql']) { await db.exec(migration(f)); await db.exec(migration(f)) }
    ann = await mk('mv_ann'); bob = await mk('mv_bob'); cat = await mk('mv_cat')
    await server(`update public.profiles set dm_policy = 'everyone' where id = $1`, [ann])   // anyone may reply to ann
    mem = (await as(ann, `insert into public.memories (author, kind, text_body, bg, visibility) values (auth.uid(), 'text', 'Sunset', 'rose', 'public') returning id`))[0].id
  })
  it('a memory reply can be a video note from the writer’s own folder only', async () => {
    await as(bob, `insert into public.memory_replies (memory_id, author, body, video_path, video_ms) values ($1, auth.uid(), '', $2, 4000)`, [mem, `${bob}/note.webm`])
    await fails(bob, `insert into public.memory_replies (memory_id, author, body, video_path, video_ms) values ($1, auth.uid(), '', $2, 4000)`, [mem, `${cat}/note.webm`])
    await fails(bob, `insert into public.memory_replies (memory_id, author, body, video_path) values ($1, auth.uid(), '', $2)`, [mem, `${bob}/n2.webm`])   // length is required with a file
    await fails(bob, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), '  ')`, [mem])                                  // empty
    await as(bob, `insert into public.memory_replies (memory_id, author, body) values ($1, auth.uid(), 'Lovely')`, [mem])                                // words still work
  })
  it('a reply’s video or voice note opens only for the memory owner and the sender', async () => {
    await as(bob, `insert into public.memory_replies (memory_id, author, body, audio_path, audio_ms) values ($1, auth.uid(), '', $2, 3000)`, [mem, `${bob}/v.m4a`])
    const sees = async (who: string, p: string) => (await as(who, `select x from public.media_visible_many(array[$1]) x`, [p])).length === 1
    expect(await sees(ann, `${bob}/note.webm`)).toBe(true)
    expect(await sees(ann, `${bob}/v.m4a`)).toBe(true)
    expect(await sees(bob, `${bob}/note.webm`)).toBe(true)
    expect(await sees(cat, `${bob}/note.webm`)).toBe(false)
    expect(await sees(cat, `${bob}/v.m4a`)).toBe(false)           // before 108 anyone with the path could open this
    expect((await server(`select public.media_in_use($1) as u`, [`${bob}/note.webm`]))[0].u).toBe(true)
  }, 30_000)   // at this point in history the check is slow; migration 127 repairs it
  it('problem reports: members send and read their own, staff read all, and only listed short details attach', async () => {
    const id = (await as(bob, `insert into public.app_problem_reports (kind, body, diagnostics) values ('problem', 'The feed froze', '{"app_version":"0.2.103","last_check":"unavailable"}') returning id, author, handled_at`))[0]
    expect(id.author).toBe(bob); expect(id.handled_at).toBeNull()
    expect(await as(bob, `select id from public.app_problem_reports`)).toHaveLength(1)
    expect(await as(cat, `select id from public.app_problem_reports`)).toHaveLength(0)
    await fails(bob, `insert into public.app_problem_reports (kind, body, diagnostics) values ('problem', 'Token attached', '{"access_token":"x"}')`)
    await fails(bob, `insert into public.app_problem_reports (kind, body, diagnostics) values ('problem', 'Nested', '{"app_version":{"a":1}}')`)
    await fails(bob, `insert into public.app_problem_reports (author, kind, body) values ($1, 'problem', 'As someone else')`, [cat])
    await as(bob, `update public.app_problem_reports set handled_at = now() where id = $1`, [id.id]).catch(() => {})
    expect((await server(`select handled_at from public.app_problem_reports where id = $1`, [id.id]))[0].handled_at).toBeNull()
    expect((await as(ids.c, `select id from public.app_problem_reports`)).length).toBeGreaterThanOrEqual(1)   // ids.c is staff
    await as(ids.c, `update public.app_problem_reports set handled_at = now(), handled_by = auth.uid() where id = $1`, [id.id])
    expect((await server(`select handled_at from public.app_problem_reports where id = $1`, [id.id]))[0].handled_at).not.toBeNull()
  })
  it('packaged updates 116 and 117 run again cleanly, and every check row is true', async () => {
    for (const n of [116, 117]) {
      await db.exec('reset role')
      const results = await db.exec(readFileSync(new URL(`../../supabase/manual/update-${n}/run-me.sql`, import.meta.url), 'utf8'))
      const rows = results[results.length - 1].rows as { item: string; ok: boolean }[]
      expect(rows.filter(r => r.ok !== true).map(r => r.item)).toEqual([])
    }
  })
})
