export interface Profile {
  id: string
  username: string
  display_name: string
  bio: string
  avatar_path: string | null
  location: string | null
  interests: string[]
  dm_policy: 'friends' | 'everyone'
  notif_prefs?: Record<string, boolean>
  onboarded_at: string | null
  display_name_changed_at?: string | null
  country?: string | null
  lat?: number | null
  lng?: number | null
  intents?: string[]
  onboarding_step?: number
  cover_path?: string | null
  avatar_motion_path?: string | null
  verified_until?: string | null
  follow_policy?: 'everyone' | 'friends'
  show_followers?: 'public' | 'friends' | 'me'
}
export type PublicProfile = Pick<Profile, 'id' | 'username' | 'display_name' | 'avatar_path'> & { verified_until?: string | null }

export interface Post {
  id: string
  author: string
  body: string
  media_path: string | null
  media_type: 'image' | 'video' | null
  visibility: 'public' | 'friends' | 'community'
  community_id: string | null
  event_id: string | null
  created_at: string
  edited_at: string | null
  organization_id?: string | null
  org?: { id: string; name: string; slug: string } | null
  event?: { id: string; title: string; starts_at: string; timezone: string; city: string | null; venue: string | null; status: string } | null
  profiles: PublicProfile
  reactions: { count: number }[]
  comments: { count: number }[]
  mine_reaction: { user_id: string }[]
  mine_save: { user_id: string }[]
  feeling?: string | null
  place_name?: string | null
  place_lat?: number | null
  place_lng?: number | null
  music_track_id?: string | null
  music_title?: string | null
  music_artist?: string | null
  music_url?: string | null
  music_path?: string | null
  /** Where the song starts, in ms (update 32). */
  music_start_ms?: number | null
  post_media?: { path: string; type: 'image' | 'video'; sort: number; poster_path?: string | null; display_path?: string | null; trim_start_ms?: number | null; trim_end_ms?: number | null; muted?: boolean }[]
  tags?: { profiles: PublicProfile }[]
  track?: { preview_path: string | null; artwork_path: string | null } | null
  /** Reel playback settings (migration 26). */
  reel_edit?: unknown
  /** Author's post controls (update 39): no new comments / likes and comment counts hidden from others. */
  comments_off?: boolean
  /** Update 95: who may comment. */
  comment_audience?: 'everyone' | 'followers' | 'friends'
  hide_counts?: boolean
  /** Migration 89: the author lets an active conversation on this public post be listed on Discover (on by default). */
  discussion_discoverable?: boolean
  /** Update 111: the kind of conversation the author chose for this post (null: worked out on the device). */
  conversation_kind?: 'ideas' | 'live' | 'plans' | 'community' | 'business' | 'general' | null
  /** Update 112: the author turned off AI highlights of this post's conversation. */
  ai_summary_off?: boolean
  /** Trust & Safety (migration 76). Only the author ever receives a post that isn't published or limited. */
  moderation_state?: 'pending' | 'published' | 'limited' | 'removed'
}

export interface EventRow {
  id: string
  host: string
  title: string
  description: string
  cover_path: string | null
  hero_video_path?: string | null
  starts_at: string
  ends_at: string | null
  timezone: string
  location: string | null
  visibility: 'public' | 'friends' | 'invite'
  capacity: number | null
  community_id: string | null
  price_cents: number | null
  currency: string | null
  ticket_url: string | null
  status: 'draft' | 'active' | 'postponed' | 'cancelled' | 'completed'
  category?: string | null
  plan_kind?: 'spontaneous' | 'experience' | 'open_invite' | 'mission' | 'gathering'
  format?: 'in_person' | 'online' | 'hybrid'
  online_url?: string | null
  source?: 'vybe' | 'external'
  source_name?: string | null
  source_url?: string | null
  organization_id?: string | null
  /** Ticket-sales review (migration 28). */
  sales_review?: 'not_submitted' | 'submitted' | 'under_review' | 'approved' | 'rejected' | 'suspended' | null
  material_change_at?: string | null
  material_change_note?: string | null
  city?: string | null
  country?: string | null
  venue?: string | null
  address?: string | null
  lat?: number | null
  lng?: number | null
  profiles: PublicProfile
}

export interface Community {
  id: string
  name: string
  description: string
  organization_id?: string | null
  org?: { name: string; slug: string } | null
  rules: string
  cover_path: string | null
  avatar_path?: string | null
  post_policy?: 'members' | 'admins'
  topics: string[]
  visibility: 'public' | 'private'
  created_by: string
}
