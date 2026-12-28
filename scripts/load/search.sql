\set me random(1, :members)
\set n random(1, :members)
begin;
select set_config('request.jwt.claim.sub', u('u', :me)::text, true);
set local role authenticated;
select kind, id from search_all('user' || :n, 30);
commit;
