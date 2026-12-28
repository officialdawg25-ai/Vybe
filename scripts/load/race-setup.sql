-- Buyers, lapsing holds and payment notices that arrive twice, all at once on two small ticket types (300 and 400).
create or replace function public.load_race(i integer, members integer) returns text language plpgsql as $$
declare o uuid; f integer := i % 2;
begin
  if i % 5 = 0 then
    update public.orders set expires_at = now() - interval '1 second' where id in (select id from public.orders where event_id = u('e', 77) and status = 'pending' and idempotency_key like 'race-%' limit 3 for update skip locked);
    perform public.expire_orders();
  elsif i % 5 in (1, 2) then
    select id into o from public.orders where event_id = u('e', 77) and status = 'pending' and idempotency_key like 'race-%' order by random() limit 1;
    if o is not null then
      for k in 1..2 loop perform public.fulfill_order(o, 'payfast', 'r-' || o, (select total_cents from public.orders where id = o), 'card'); end loop;
    end if;
  else
    begin
      perform set_config('request.jwt.claim.sub', u('u', 1 + (random() * (members - 1))::int)::text, true);
      perform public.create_order(u('e', 77), jsonb_build_array(jsonb_build_object('ticket_type_id', u('t', 3 + f), 'qty', 1 + i % 3), jsonb_build_object('ticket_type_id', u('t', 4 - f), 'qty', 1)), 'payfast', 'race-' || gen_random_uuid());
    exception when raise_exception then return 'refused';      -- sold out, or the buyer's own limits
    end;
  end if;
  return 'ok';
end $$;
