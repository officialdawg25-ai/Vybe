import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/**
 * Conversation Space: what kind of conversation a post is, how its comments can be ordered, and a summary taken straight
 * from the comments. Everything here runs on the device from data the member can already see: no AI call, and nothing is
 * invented. The author's own choice (posts.conversation_kind, update 111) always wins over what is worked out.
 */
export type ConvoKind = 'ideas' | 'live' | 'plans' | 'community' | 'business' | 'general'

export const KINDS: Record<ConvoKind, { label: string; prompt: string }> = {
  ideas: { label: 'Ideas & Opportunities', prompt: 'Add an idea, or build on one' },
  live: { label: 'Live', prompt: 'Say something to everyone here' },
  plans: { label: 'Plans & Experiences', prompt: 'Say if you’re in, or suggest something' },
  community: { label: 'Community', prompt: 'Add to the conversation' },
  business: { label: 'Business & Brand', prompt: 'Ask a question or share your experience' },
  general: { label: 'General', prompt: '' },
}
export const KIND_ORDER: ConvoKind[] = ['general', 'ideas', 'plans', 'community', 'business', 'live']

/** What a post can tell us about itself. Loose on purpose: feeds send different selections. */
export interface ClassifyInput {
  body?: string | null
  conversation_kind?: string | null
  event_id?: string | null; community_id?: string | null; organization_id?: string | null; space_id?: string | null
  opportunity_id?: string | null; ask_ideas?: boolean | null; goal?: unknown; poll?: unknown
}
/**
 * `source` says where the answer came from, so the screen can say so honestly:
 * creator = the author chose it; details = the post is linked to a plan, community, page, opportunity or idea request;
 * wording = only the words suggest it (a guess, shown as one); none = nothing points anywhere (General).
 */
export interface Classified { kind: ConvoKind; source: 'creator' | 'details' | 'wording' | 'none'; why: string }

const LIVE = /\b(live now|going live|i['’]?m live|we['’]?re live|streaming now|on air)\b/i
const IDEAS = /\b(ideas?|suggestions?|what should (i|we)|how would you|feedback|looking for (a|an|someone)|collab(orat\w*)?|hiring|opportunit\w+)\b/i
const PLANS = /\b(this (weekend|friday|saturday|sunday)|tonight|who['’]?s (coming|in|keen)|join us|meet ?up|road ?trip|let['’]?s (go|meet|plan))\b/i

export function classify(p: ClassifyInput): Classified {
  const chosen = p.conversation_kind as ConvoKind | null | undefined
  if (chosen && chosen in KINDS) return { kind: chosen, source: 'creator', why: 'Chosen by the author' }
  if (p.ask_ideas) return { kind: 'ideas', source: 'details', why: 'The author asked for ideas' }
  if (p.opportunity_id) return { kind: 'ideas', source: 'details', why: 'Linked to an opportunity' }
  if (p.goal) return { kind: 'ideas', source: 'details', why: 'The post has a goal' }
  if (p.event_id) return { kind: 'plans', source: 'details', why: 'Shared from a plan' }
  if (p.community_id || p.space_id) return { kind: 'community', source: 'details', why: 'Posted in a community' }
  if (p.organization_id) return { kind: 'business', source: 'details', why: 'Posted by a page' }
  const text = (p.body ?? '').slice(0, 2000)
  if (LIVE.test(text)) return { kind: 'live', source: 'wording', why: 'The post mentions being live' }
  if (IDEAS.test(text)) return { kind: 'ideas', source: 'wording', why: 'The post asks for ideas or mentions an opportunity' }
  if (PLANS.test(text)) return { kind: 'plans', source: 'wording', why: 'The post talks about meeting up' }
  return { kind: 'general', source: 'none', why: '' }
}

/** The fields of a comment the ordering and summary use. */
export interface ConvoComment {
  id: string; author: string; parent_id: string | null; body: string; created_at: string
  highlighted_at?: string | null; hidden_at?: string | null; is_idea?: boolean | null
  rx?: { user_id: string }[]; likes?: { count: number }[]
}
export type SortMode = 'relevant' | 'newest' | 'oldest' | 'top'

export const reactionCount = (c: ConvoComment) => c.rx ? c.rx.length : (c.likes?.[0]?.count ?? 0)

/** The orders offered for a kind, the default first. "Newest" is always there. */
export function sortModes(kind: ConvoKind): SortMode[] {
  return kind === 'live' ? ['newest', 'relevant', 'oldest'] : ['relevant', 'newest', 'oldest', 'top']
}
export function sortLabel(m: SortMode, kind: ConvoKind): string {
  if (m === 'relevant') return kind === 'ideas' ? 'Best ideas' : 'Most relevant'
  return m === 'newest' ? 'Newest' : m === 'oldest' ? 'Oldest' : 'Most reactions'
}
/** One plain sentence on how the chosen order works. Reactions are counted; replies are not, so arguments never rise. */
export function sortExplain(m: SortMode, kind: ConvoKind): string {
  if (m === 'relevant') return kind === 'ideas'
    ? 'Highlighted by the author first, then ideas with the most reactions, then everything else in order.'
    : 'Highlighted by the author first, then comments with the most reactions, then in the order they were written.'
  return m === 'newest' ? 'Latest comments first.' : m === 'oldest' ? 'In the order they were written.' : 'Comments with the most reactions first. Replies don’t count, so arguments don’t rise.'
}

/** Orders top-level comments. Pure, so the same input always gives the same order. */
export function sortRoots<T extends ConvoComment>(roots: T[], mode: SortMode, kind: ConvoKind): T[] {
  const t = (c: T) => Date.parse(c.created_at) || 0
  const byTime = (a: T, b: T) => t(a) - t(b) || a.id.localeCompare(b.id)
  const list = [...roots]
  if (mode === 'newest') return list.sort((a, b) => -byTime(a, b))
  if (mode === 'oldest') return list.sort(byTime)
  if (mode === 'top') return list.sort((a, b) => reactionCount(b) - reactionCount(a) || byTime(a, b))
  const hl = (c: T) => c.highlighted_at ? 0 : 1
  const idea = (c: T) => kind === 'ideas' && c.is_idea ? 0 : 1
  return list.sort((a, b) => hl(a) - hl(b) || (a.highlighted_at ?? '').localeCompare(b.highlighted_at ?? '')
    || idea(a) - idea(b) || Math.min(reactionCount(b), 50) - Math.min(reactionCount(a), 50) || byTime(a, b))
}

/** A summary built only from the comments themselves (not AI): counts, the author's picks and the most-reacted comment. */
export interface Digest { comments: number; people: number; authorReplies: number; ideas: number; highlighted: string[]; mostReacted: { id: string; count: number } | null }
export function digest(list: ConvoComment[], postAuthor: string): Digest {
  const shown = list.filter(c => !c.hidden_at)
  let best: { id: string; count: number } | null = null
  for (const c of shown) { const n = reactionCount(c); if (n >= 2 && (!best || n > best.count)) best = { id: c.id, count: n } }
  return {
    comments: shown.length,
    people: new Set(shown.map(c => c.author)).size,
    authorReplies: shown.filter(c => c.author === postAuthor && c.parent_id).length,
    ideas: shown.filter(c => c.is_idea).length,
    highlighted: shown.filter(c => c.highlighted_at).map(c => c.id),
    mostReacted: best,
  }
}

/** Comments whose words or writer match a search, newest first. Searches what is loaded on the device. */
export function searchComments<T extends ConvoComment & { profiles?: { username?: string; display_name?: string | null } }>(list: T[], q: string): T[] {
  const s = q.trim().toLowerCase()
  if (!s) return []
  return list.filter(c => c.body.toLowerCase().includes(s) || (c.profiles?.display_name ?? '').toLowerCase().includes(s) || (c.profiles?.username ?? '').toLowerCase().includes(s))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

/** Drafts survive closing the panel, per account and post, on this device only. */
const draftKey = (uid: string, post: string) => `vybe:draft:${uid}:${post}`
export function loadDraft(uid: string | null | undefined, post: string): string {
  if (!uid) return ''
  try { return localStorage.getItem(draftKey(uid, post)) ?? '' } catch { return '' }
}
export function saveDraft(uid: string | null | undefined, post: string, body: string) {
  if (!uid) return
  try { if (body.trim()) localStorage.setItem(draftKey(uid, post), body.slice(0, 2000)); else localStorage.removeItem(draftKey(uid, post)) } catch { /* storage full or blocked: drafts are a convenience */ }
}

// ── People: invitations (update 111) ──
export type InviteState = 'available' | 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled' | 'participating' | 'cannot_see' | 'unavailable'
export interface Person { id: string; username: string; display_name: string; avatar_path: string | null; state: InviteState; invite_id: string | null; reason: string }

/** Can this person be picked in the invite sheet? Expired and cancelled invitations can be sent again. */
export const invitable = (s: InviteState) => s === 'available' || s === 'expired' || s === 'cancelled'
export const STATE_LABEL: Record<InviteState, string> = {
  available: '', expired: 'Earlier invitation expired', cancelled: '',
  pending: 'Invited', accepted: 'Accepted', declined: 'Declined', participating: 'Already here',
  cannot_see: 'Can’t see this post', unavailable: 'Not taking invitations',
}

/** My friends for this post with their real state. Null when the server doesn't have update 111 yet. */
export async function conversationPeople(post: string, q: string): Promise<Person[] | null> {
  const { data, error } = await supabase.rpc('conversation_people', { p_post: post, p_q: q.trim() || null, p_limit: 50 })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return ((data ?? []) as (Omit<Person, 'display_name'> & { display_name: string | null })[]).map(p => ({ ...p, display_name: p.display_name ?? '' }))
}
export async function cancelInvite(id: string): Promise<string> {
  const { data, error } = await supabase.rpc('conversation_invite_cancel', { p_invite: id })
  if (error) throw error
  return String(data)
}
export async function respondInvite(id: string, accept: boolean): Promise<string> {
  const { data, error } = await supabase.rpc('conversation_invite_respond', { p_invite: id, p_accept: accept })
  if (error) throw error
  return String(data)
}
export interface MyInvite { id: string; status: string; expires_at: string; inviter: { username: string; display_name: string | null } | null }
/** An open invitation to me for this post, if any. */
export async function myInvite(uid: string, post: string): Promise<MyInvite | null> {
  const { data, error } = await supabase.from('conversation_invites').select('id,status,expires_at,inviter:profiles!inviter(username,display_name)')
    .eq('post_id', post).eq('invitee', uid).eq('status', 'pending').gt('expires_at', new Date().toISOString()).maybeSingle()
  if (error) return null
  return data as unknown as MyInvite | null
}
