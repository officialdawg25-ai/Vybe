\set me random(1, :members)
begin;
select set_config('request.jwt.claim.sub', u('u', :me)::text, true);
set local role authenticated;
select trending_events(-33.9, 18.4, 100, 20);
select count(*) from public_discussions(20, 0, null, 7);
select count(*) from discovery_surprise(8);
commit;
