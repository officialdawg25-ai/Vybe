select t.name, t.quantity_total as capacity, public.ticket_units_taken(t.id) as counted,
       (select coalesce(sum(oi.qty), 0) from order_items oi join orders o on o.id = oi.order_id where oi.ticket_type_id = t.id and (o.status in ('paid', 'partially_refunded') or (o.status = 'pending' and o.expires_at > now()))) as added_up,
       (select count(*) from tickets k where k.ticket_type_id = t.id) as tickets_issued
  from ticket_types t where t.id in (u('t', 3), u('t', 4)) order by 1;
select count(*) as paid_orders_with_wrong_tickets from orders o where o.idempotency_key like 'race-%' and o.status = 'paid'
   and (select count(*) from tickets where order_id = o.id) <> (select sum(qty) from order_items where order_id = o.id);
