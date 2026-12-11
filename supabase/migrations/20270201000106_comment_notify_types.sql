-- Migration 106 (update 114): fix. Update 111 made a reply notify the person replied to (type comment_reply), but the
-- notifications table only accepts listed types, so a reply to someone other than the post's author was refused as a
-- whole. This adds comment_reply (and comment_mention, used by the next update) to the accepted types, keeping every
-- type already accepted.
do $$
declare d text; v text[];
begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'public.notifications'::regclass and conname = 'notifications_type_check';
  select coalesce(array_agg(distinct x), '{}') into v from (select (m)[1] as x from regexp_matches(coalesce(d, ''), '''([^'']+)''', 'g') m union select unnest(array['comment_reply', 'comment_mention', 'discussion_invite'])) s;
  execute 'alter table public.notifications drop constraint if exists notifications_type_check';
  execute format('alter table public.notifications add constraint notifications_type_check check (type in (%s))', (select string_agg(quote_literal(x), ', ' order by x) from unnest(v) x));
end $$;
