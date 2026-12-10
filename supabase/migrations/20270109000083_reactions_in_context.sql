-- Migration 83: reactions that fit the post. Six more kinds so the app can offer reactions that match what a post is
-- (a song, a celebration, a hard day, an invitation): fire, congrats, beautiful, hugs, vibing, count_me_in.
-- The constraint only widens (every existing reaction stays valid). Which ones a post offers is decided in the app from
-- the post's type and words; any kind stays allowed on any post, so nothing a member already chose is lost.
alter table public.reactions drop constraint if exists reactions_kind_check;
alter table public.reactions add constraint reactions_kind_check check (kind in
  ('like', 'love', 'laugh', 'wow', 'inspired', 'relatable', 'respect', 'curious', 'support', 'mind_blown', 'made_my_day',
   'fire', 'congrats', 'beautiful', 'hugs', 'vibing', 'count_me_in'));
