-- Migration 89: discoverable public discussions, read from the existing posts and comments (no second comments system).
--
-- A "discussion" is a public post whose comment thread is active: at least two different people wrote published,
-- unhidden comments on it in the last few days. Discover lists them, most active first, with the reason it is listed.
--   * Only posts anyone signed in can already open: visibility public, not in a community space, published, released,
--     and not from someone the viewer blocked or who blocked the viewer.
--   * Comments that were removed, held for moderation or hidden by the post's author are never counted or quoted.
--   * The author decides: posts.discussion_discoverable (on by default for public posts) keeps a conversation off
--     Discover without changing who can see or comment on the post. "Hide counts" is respected: counts come back empty.
--   * Nothing is invented: every count is a count of real rows, and a quiet week returns an empty list.

alter table public.posts add column if not exists discussion_discoverable boolean not null default true;
grant insert (discussion_discoverable) on public.posts to authenticated;
grant update (discussion_discoverable) on public.posts to authenticated;

create index if not exists comments_recent_idx on public.comments (created_at desc, post_id);

create or replace function public.public_discussions(p_limit integer default 20, p_offset integer default 0,
                                                     p_q text default null, p_days integer default 7)
returns table (
  post_id uuid, author_id uuid, username text, display_name text, avatar_path text,
  excerpt text, has_media boolean, posted_at timestamptz,
  people integer, comments integer, friends_in integer, last_activity timestamptz,
  snippet text, snippet_by text, snippet_highlighted boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  q text := nullif(btrim(coalesce(p_q, '')), '');
  pat text;
  since timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30));
begin
  if u is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if q is not null then
    q := left(q, 80);
    pat := '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
  with active as (
    select c.post_id as pid,
           count(distinct c.author)::integer as ppl,
           count(*)::integer as n,
           max(c.created_at) as last_at,
           count(distinct c.author) filter (where c.author <> u and public.are_friends(u, c.author))::integer as fr
    from public.comments c
    where c.created_at >= since and c.moderation_state = 'published' and c.hidden_at is null
    group by c.post_id
    having count(distinct c.author) >= 2
  ),
  visible as (
    select p.*, a.ppl, a.n, a.last_at, a.fr
    from active a join public.posts p on p.id = a.pid
    where p.visibility = 'public' and p.space_id is null and p.moderation_state = 'published'
      and (p.release_at is null or p.release_at <= now())
      and p.discussion_discoverable
      and not public.is_blocked(u, p.author)
      and (pat is null or p.body ilike pat or exists (
        select 1 from public.comments m where m.post_id = p.id and m.moderation_state = 'published'
          and m.hidden_at is null and m.body ilike pat))
  )
  select v.id, v.author, pr.username, pr.display_name, pr.avatar_path,
         left(v.body, 280), v.media_path is not null, v.created_at,
         case when v.hide_counts then null else v.ppl end,
         case when v.hide_counts then null else v.n end,
         v.fr, v.last_at,
         s.body, s.by_name, s.hl
  from visible v
  join public.profiles pr on pr.id = v.author
  left join lateral (
    select left(c.body, 200) as body, coalesce(nullif(cp.display_name, ''), cp.username) as by_name,
           c.highlighted_at is not null as hl
    from public.comments c join public.profiles cp on cp.id = c.author
    where c.post_id = v.id and c.moderation_state = 'published' and c.hidden_at is null
      and not public.is_blocked(u, c.author)
    order by (c.highlighted_at is not null) desc, c.created_at desc
    limit 1
  ) s on true
  order by ((v.ppl * 3 + v.n + v.fr * 4)::numeric
            / power(extract(epoch from (now() - v.last_at)) / 3600 + 2, 1.2)) desc, v.last_at desc, v.id
  limit least(greatest(coalesce(p_limit, 20), 1), 50) offset greatest(coalesce(p_offset, 0), 0);
end $$;
revoke execute on function public.public_discussions(integer, integer, text, integer) from public, anon;
grant execute on function public.public_discussions(integer, integer, text, integer) to authenticated;
