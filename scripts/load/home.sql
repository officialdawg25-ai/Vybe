\set me random(1, :members)
begin;
select set_config('request.jwt.claim.sub', u('u', :me)::text, true);
set local role authenticated;
select p.id, p.body, p.created_at, (select count(*) from reactions r where r.post_id = p.id), (select count(*) from comments c where c.post_id = p.id) from posts p where p.is_reel = false and p.moderation_state in ('published', 'pending') order by p.created_at desc, p.id desc limit 15;
select feed_suggestions(-33.9, 18.4, 10);
select vybe_next(5);
select count(*) from notifications where read_at is null and type <> 'message' and user_id = auth.uid();
select unread_messages();
select id from my_plans('upcoming');
commit;
