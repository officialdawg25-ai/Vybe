import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/** One active public conversation (migration 89): every count is a count of real, published, unhidden comments. */
export interface Discussion {
  post_id: string
  author_id: string
  username: string
  display_name: string | null
  avatar_path: string | null
  excerpt: string
  has_media: boolean
  posted_at: string
  /** Null when the author hid counts on the post. */
  people: number | null
  comments: number | null
  friends_in: number
  last_activity: string
  snippet: string | null
  snippet_by: string | null
  snippet_highlighted: boolean | null
}

/** Active public conversations, most active first. Null when the server doesn't have update 97 yet. */
export async function publicDiscussions(opts: { limit?: number; offset?: number; q?: string; days?: number } = {}): Promise<Discussion[] | null> {
  const { data, error } = await supabase.rpc('public_discussions', {
    p_limit: opts.limit ?? 20, p_offset: opts.offset ?? 0, p_q: opts.q?.trim() || null, p_days: opts.days ?? 7,
  })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (Array.isArray(data) ? data : []) as Discussion[]
}

/** Why it is listed, from the real numbers only. */
export function discussionWhy(d: Pick<Discussion, 'people' | 'comments' | 'friends_in'>): string {
  if (d.friends_in > 0) return d.friends_in === 1 ? 'A friend is in this conversation' : `${d.friends_in} friends are in this conversation`
  if (d.people != null) return `${d.people} people talking${d.comments != null ? ` · ${d.comments} ${d.comments === 1 ? 'comment' : 'comments'} this week` : ''}`
  return 'Active this week'
}
