\set b random(1, :members)
begin;
select set_config('request.jwt.claim.sub', u('u', :b)::text, true);
select create_order(u('e', 77), jsonb_build_array(jsonb_build_object('ticket_type_id', u('t', 1), 'qty', 1)), 'payfast', 'drop-' || gen_random_uuid());
commit;
