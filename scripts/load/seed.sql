-- Made-up data only. :s = 1 gives 500,000 members, 1,000,000 posts, 100,000 plans, 2,500,000 reactions. u(kind, n) names a row.
create or replace function public.u(k text, i integer) returns uuid language sql immutable as $$ select md5(k || i)::uuid $$;
grant execute on function public.u(text, integer) to public;
set session_replication_role = replica;      -- no triggers while loading; the stock count is rebuilt at the end
set work_mem = '256MB';
select (500000 * :s)::int as m, (1000000 * :s)::int as p, (100000 * :s)::int as e, (20000 * :s)::int as c, (100000 * :s)::int as v \gset
insert into auth.users (id, email) select u('u', i), 'u' || i || '@example.test' from generate_series(1, :m) i;
insert into public.profiles (id, username, display_name, interests, created_at)
  select u('u', i), 'user' || i, (array['Thabo','Lerato','Sipho','Naledi','Anna','John','Zanele','Pieter'])[1 + i % 8] || ' ' || (array['Nkosi','Dlamini','Botha','Naidoo','Smith','Mokoena','Khumalo'])[1 + i % 7] || ' ' || i,
         array[(array['music','food','art','sport','tech'])[1 + i % 5], (array['hiking','film','dance'])[1 + i % 3]], now() - random() * interval '700 days' from generate_series(1, :m) i;
insert into public.friendships (requester, addressee, status, accepted_at, created_at)
  select u('u', a), u('u', b), case when random() < .9 then 'accepted' else 'pending' end, now(), now() - random() * interval '600 days'
    from (select distinct least(a, b) a, greatest(a, b) b from (select 1 + (random() * (:m - 1))::int a, 1 + (random() * (:m - 1))::int b from generate_series(1, :m * 3)) x where a <> b) y;
insert into public.follows (follower, target_type, target_id)
  select u('u', a), 'profile', u('u', b) from (select distinct 1 + (random() * (:m - 1))::int a, 1 + (power(random(), 3) * (:m - 1))::int b from generate_series(1, :m * 3)) x where a <> b;
insert into public.posts (id, author, body, visibility, created_at)
  select u('p', i), u('u', 1 + (random() * (:m - 1))::int), 'Post number ' || i || ' about life in Mzansi', (array['public','public','friends','friends','friends'])[1 + floor(random() * 5)::int], now() - random() * interval '365 days' from generate_series(1, :p) i;
insert into public.reactions (post_id, user_id, created_at)
  select u('p', a), u('u', b), now() - random() * interval '60 days' from (select distinct 1 + (random() * (:p - 1))::int a, 1 + (random() * (:m - 1))::int b from generate_series(1, (:p * 2.5)::int)) x;
insert into public.comments (post_id, author, body, created_at)
  select u('p', 1 + (random() * (:p - 1))::int), u('u', 1 + (random() * (:m - 1))::int), 'Nice one ' || i, now() - random() * interval '365 days' from generate_series(1, (:p * 0.8)::int) i;
insert into public.communities (id, name, description, created_by) select u('c', i), 'Community ' || i, 'A place for people ' || i, u('u', i) from generate_series(1, :c) i;
insert into public.community_members (community_id, user_id) select distinct u('c', 1 + (random() * (:c - 1))::int), u('u', 1 + (random() * (:m - 1))::int) from generate_series(1, :m * 2);
insert into public.events (id, host, title, description, starts_at, city, venue, lat, lng, format, sales_review)
  select u('e', i), u('u', 1 + (random() * (:m - 1))::int), (array['Jazz','Amapiano','Comedy','Market','Run club'])[1 + i % 5] || ' night ' || i, 'A lovely evening ' || i, now() + (random() * 365 - 180) * interval '1 day',
         (array['Cape Town','Durban','Johannesburg','Pretoria'])[1 + i % 4], 'Venue ' || (i % 500), -34 + random() * 8, 18 + random() * 13, 'in_person', 'approved' from generate_series(1, :e) i;
insert into public.event_rsvps (event_id, user_id, status, updated_at)
  select distinct on (1, 2) u('e', 1 + (power(random(), 2) * (:e - 1))::int), u('u', 1 + (random() * (:m - 1))::int), 'going', now() - random() * interval '40 days' from generate_series(1, :m * 2);
insert into public.notifications (user_id, type, dedupe_key, created_at, read_at)
  select u('u', 1 + (random() * (:m - 1))::int), 'comment', 'k' || i, now() - random() * interval '90 days', case when random() < .6 then now() end from generate_series(1, :m * 2) i;
insert into public.conversations (id, created_by) select u('v', i), u('u', i) from generate_series(1, :v) i;
insert into public.conversation_members (conversation_id, user_id, last_read_at)
  select distinct on (1, 2) u('v', i), u('u', case when j = 1 then i else 1 + (random() * (:m - 1))::int end), now() - random() * interval '20 days' from generate_series(1, :v) i, generate_series(1, 2) j;
insert into public.messages (conversation_id, sender, body, created_at) select u('v', 1 + i % :v), u('u', 1 + i % :v), 'hello ' || i, now() - random() * interval '200 days' from generate_series(1, :v * 10) i;

-- The ticket drop (scripts/load/drop.sql): plan 77 is tomorrow week; type 1 already has thousands of paid orders. The race: types 3 and 4.
update public.events set starts_at = now() + interval '8 days', ends_at = null, status = 'active', visibility = 'public' where id = u('e', 77);
insert into public.ticket_types (id, event_id, name, price_cents, quantity_total)
  values (u('t', 1), u('e', 77), 'Busy', 15000, 100000), (u('t', 3), u('e', 77), 'Race A', 15000, 300), (u('t', 4), u('e', 77), 'Race B', 15000, 400);
insert into public.orders (id, buyer, event_id, provider, status, subtotal_cents, total_cents, idempotency_key, paid_at, created_at, expires_at)
  select u('o', i), u('u', i), u('e', 77), 'payfast', 'paid', 15000, 15000, 'seed-drop-' || i, now() - interval '3 days', now() - interval '3 days', now() - interval '3 days' from generate_series(1, (50000 * :s)::int) i;
insert into public.order_items (order_id, ticket_type_id, qty, unit_price_cents) select u('o', i), u('t', 1), 1, 15000 from generate_series(1, (50000 * :s)::int) i;
do $$ begin
  if to_regclass('public.ticket_type_units') is not null then
    insert into public.ticket_type_units select oi.ticket_type_id, sum(oi.qty) from public.order_items oi group by 1 on conflict (ticket_type_id) do update set open_units = excluded.open_units;
  end if;
end $$;
set session_replication_role = default;
