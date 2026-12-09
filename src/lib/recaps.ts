import { supabase } from './supabase'

/**
 * VYBE RECAPS (migration 59). One experience, different perspectives, one shared story. Every rule (who can see, join,
 * contribute, curate, publish or remove) lives in the database; these helpers only call it.
 */

export type State = 'upcoming' | 'happening' | 'collecting' | 'production' | 'published' | 'preserved'
export type Mode = 'live' | 'async' | 'contention'
export type Role = 'creator' | 'producer' | 'contributor' | 'viewer'
export type Visibility = 'private' | 'participants' | 'public'

export const STATES: { id: State; label: string; hint: string }[] = [
  { id: 'upcoming', label: 'Upcoming', hint: 'Not started yet' },
  { id: 'happening', label: 'Happening', hint: 'Live now: add as it happens' },
  { id: 'collecting', label: 'Collecting', hint: 'It ended: everyone adds their photos and videos' },
  { id: 'production', label: 'Production', hint: 'The creator is putting the story together' },
  { id: 'published', label: 'Published', hint: 'The recap is out' },
  { id: 'preserved', label: 'Preserved', hint: 'Kept as it is' },
]
export const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'live', label: 'Live', hint: 'Contributions show up straight away. You can hide any of them.' },
  { id: 'async', label: 'Collect, then curate', hint: 'You accept each contribution before others see it.' },
  { id: 'contention', label: 'Creative contention', hint: 'Contributors vote and suggest. You still decide.' },
]
export const VISIBILITY: { id: Visibility; label: string; hint: string }[] = [
  { id: 'private', label: 'Private', hint: 'Only people you invite' },
  { id: 'participants', label: 'Participants', hint: 'People who went, registered or are in the community can find it and join' },
  { id: 'public', label: 'Public', hint: 'Anyone on VYBE can watch the published recap' },
]
export const ROLE_LABEL: Record<Role, string> = { creator: 'Creator', producer: 'Producer', contributor: 'Contributor', viewer: 'Viewer' }
export const VIA_LABEL: Record<string, string> = {
  creator: 'Started it', rsvp: 'Registered', ticket: 'Ticket holder', checkin: 'Checked in', community: 'Community', invite: 'Invited', request: 'Asked to join', manual: 'Added',
  live: 'Was at the live',
}
export const stateLabel = (s: State) => STATES.find(x => x.id === s)?.label ?? s
export const canContribute = (s: State, role: Role | null) => (s === 'happening' || s === 'collecting' || (s === 'production' && (role === 'creator' || role === 'producer'))) && role !== null && role !== 'viewer'

export interface Person { id: string; username: string; display_name: string; avatar_path: string | null }
export const personName = (p?: Person | null) => (p ? p.display_name || p.username : 'Someone')

export interface Card {
  id: string; short_code: string; source: 'event' | 'community' | 'manual' | 'live'; event_id: string | null; community_id: string | null; stream_id?: string | null
  title: string; description: string; starts_at: string; ends_at: string; visibility: Visibility; state: State; state_changed_at: string; hidden: boolean
  owner: Person; my_role: Role | null; my_status: 'invited' | 'requested' | 'active' | 'removed' | 'left' | null
  recap: { id: string; title: string; mode: Mode; cover_path: string | null; published_version: number | null; published_at: string | null }
  contributors: number; preview: Person[]
}
export interface Chapter { id: string; position: number; title: string; prompt: string; opens_at: string | null; closes_at: string | null }
export interface Experience extends Card {
  eligible_via: string | null
  signals: { registered: boolean; ticket_holder: boolean; checked_in: boolean; community_member: boolean; watched?: boolean } | null
  consented: boolean | null; can_manage: boolean; chapters: Chapter[]; story_note: string
  counts: { accepted: number; submitted: number; mine: number }
  requests: number | null
  limits: { plan: string; limits: Record<string, number>; members: number; assets: number } | null
}
export interface Asset {
  id: string; media_path: string; kind: 'image' | 'video'; captured_at: string; chapter_id: string | null; caption: string
  status: 'submitted' | 'accepted' | 'hidden'; position: number | null; mine: boolean; contributor: Person; score: number; my_vote: number | null
}
export interface Member { user: Person; role: Role; via: string; status: string; sort_name: string; assets: number }
export interface VersionItem { asset_id: string; media_path: string; kind: 'image' | 'video'; chapter_id: string | null; caption: string; captured_at: string; contributor: Person }
export interface Version { recap_id: string; version: number; created_at: string; chapters: { id: string; title: string; position: number }[]; cover_path: string | null; items: VersionItem[]; versions: number[] }
export interface Suggestion { id: string; kind: string; asset_id: string | null; asset_path: string | null; body: string; status: string; created_at: string; author: Person }
export interface Tier { id: string; name: string; description: string; price_cents: number | null; active: boolean; limits: Record<string, number> }
export interface Studio { plan: { id: string; name: string; limits: Record<string, number> }; until: string | null; active_experiences: number; tiers: Tier[] }

const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}): Promise<T> => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

/** "Alex · Sam · Jordan · +97": the first names the viewer may see, then how many more. */
export function contributorLine(preview: Person[], total: number): string {
  const names = preview.slice(0, 3).map(personName)
  const more = total - names.length
  return names.join(' · ') + (more > 0 ? ` · +${more}` : '')
}

export const home = () => rpc<{ mine: Card[]; suggested: Card[]; public: Card[] }>('recaps_home')
export const getExperience = (key: string) => rpc<Experience | null>('experience_get', { p_key: key })
export const create = (a: { source: 'event' | 'community' | 'manual'; event?: string | null; community?: string | null; title?: string; description?: string; starts?: string | null; ends?: string | null; visibility: Visibility; mode: Mode }) =>
  rpc<string>('experience_create', {
    p_source: a.source, p_event: a.event ?? null, p_community: a.community ?? null, p_title: a.title ?? null, p_description: a.description ?? '',
    p_starts: a.starts ?? null, p_ends: a.ends ?? null, p_visibility: a.visibility, p_mode: a.mode,
  })
export const updateExperience = (id: string, patch: Partial<Pick<Card, 'title' | 'description' | 'visibility' | 'starts_at' | 'ends_at'>>) => rpc<void>('experience_update', { p_experience: id, p_patch: patch })
export const join = (id: string, consent: boolean) => rpc<'active' | 'requested'>('experience_join', { p_experience: id, p_consent: consent })
export const consent = (id: string) => rpc<void>('experience_consent', { p_experience: id })
export const leave = (id: string) => rpc<void>('experience_leave', { p_experience: id })
export const invite = (id: string, user: string, role: Exclude<Role, 'creator'> = 'contributor') => rpc<void>('experience_invite', { p_experience: id, p_user: user, p_role: role })
export const decide = (id: string, user: string, approve: boolean) => rpc<void>('experience_decide', { p_experience: id, p_user: user, p_approve: approve })
export const setRole = (id: string, user: string, role: Exclude<Role, 'creator'> | 'removed') => rpc<void>('experience_set_role', { p_experience: id, p_user: user, p_role: role })
export const setState = (id: string, state: State) => rpc<void>('experience_set_state', { p_experience: id, p_state: state })
export const contributors = (id: string, after?: Member | null, status: 'active' | 'requested' | 'invited' = 'active', limit = 50) =>
  rpc<Member[]>('experience_contributors', { p_experience: id, p_after_name: after?.sort_name ?? null, p_after_id: after?.user.id ?? null, p_limit: limit, p_status: status })

export const timeline = (recap: string, o: { status?: 'submitted' | 'accepted' | 'hidden' | null; after?: Asset | null; mine?: string | null; limit?: number } = {}) =>
  rpc<Asset[]>('recap_timeline', { p_recap: recap, p_status: o.status ?? null, p_after_at: o.after?.captured_at ?? null, p_after_id: o.after?.id ?? null, p_limit: o.limit ?? 60, p_contributor: o.mine ?? null })
export const addAsset = (recap: string, path: string, kind: 'image' | 'video', capturedAt: string | null, caption = '', chapter: string | null = null) =>
  rpc<string>('recap_add_asset', { p_recap: recap, p_media_path: path, p_kind: kind, p_captured_at: capturedAt, p_caption: caption, p_chapter: chapter })
export const removeMine = (asset: string) => rpc<void>('recap_remove_my_asset', { p_asset: asset })
export const curate = (asset: string, o: { status?: 'submitted' | 'accepted' | 'hidden'; chapter?: string | null; position?: number; caption?: string }) =>
  rpc<void>('recap_curate', { p_asset: asset, p_status: o.status ?? null, p_chapter: o.chapter ?? null, p_clear_chapter: o.chapter === null, p_position: o.position ?? null, p_caption: o.caption ?? null })
export const updateRecap = (recap: string, patch: { title?: string; mode?: Mode; story_note?: string; cover_path?: string | null }) => rpc<void>('recap_update', { p_recap: recap, p_patch: patch })
export const saveChapter = (recap: string, c: { id?: string | null; title: string; prompt?: string; position?: number | null; opens_at?: string | null; closes_at?: string | null }) =>
  rpc<string>('recap_chapter_save', { p_recap: recap, p_id: c.id ?? null, p_title: c.title, p_prompt: c.prompt ?? '', p_position: c.position ?? null, p_opens: c.opens_at ?? null, p_closes: c.closes_at ?? null, p_delete: false })
export const deleteChapter = (recap: string, id: string) => rpc<string>('recap_chapter_save', { p_recap: recap, p_id: id, p_delete: true })
export const vote = (asset: string, value: -1 | 0 | 1) => rpc<void>('recap_vote', { p_asset: asset, p_value: value })
export const suggest = (recap: string, kind: 'include' | 'exclude' | 'cover' | 'chapter' | 'note', asset: string | null, body: string) => rpc<string>('recap_suggest', { p_recap: recap, p_kind: kind, p_asset: asset, p_body: body })
export const suggestions = (recap: string, status: 'open' | 'applied' | 'dismissed' | null = 'open') => rpc<Suggestion[]>('recap_suggestions_list', { p_recap: recap, p_status: status })
export const decideSuggestion = (id: string, status: 'applied' | 'dismissed') => rpc<void>('recap_suggestion_decide', { p_id: id, p_status: status })
export const arrange = (recap: string) => rpc<number>('recap_auto_arrange', { p_recap: recap })
export const publish = (recap: string) => rpc<number>('recap_publish', { p_recap: recap })
export const version = (recap: string, v: number | null = null) => rpc<Version | null>('recap_version_get', { p_recap: recap, p_version: v })
export const myStudio = () => rpc<Studio>('my_studio')

/** Live / Stage streams you hosted in the last 60 days that have no recap yet (migration 60). */
export interface MyStream { id: string; title: string; status: 'live' | 'ended'; access: 'open' | 'ticket' | 'paid'; started_at: string; ended_at: string | null }
export const myStreams = () => rpc<MyStream[]>('my_streams_for_recap')
export const createFromLive = (stream: string, visibility: Visibility, mode: Mode) => rpc<string>('experience_create_from_live', { p_stream: stream, p_visibility: visibility, p_mode: mode })
export const experienceForStream = (stream: string) => rpc<{ id: string; short_code: string; state: State; my_status: string | null } | null>('experience_for_stream', { p_stream: stream })
/** Post one of your own recap videos as a Reel (your clip, your post). Returns the new post id. */
export const shareToReels = (asset: string, caption: string, visibility: 'public' | 'friends') => rpc<string>('recap_asset_to_reel', { p_asset: asset, p_caption: caption, p_visibility: visibility })
/** Which of your clips in this recap are already reels: asset id → post id. */
export const myReels = (recap: string) => rpc<Record<string, string>>('recap_my_reels', { p_recap: recap })
/** Only Stream videos can be reels (the Reels player plays Stream). */
export const reelable = (a: Pick<Asset, 'kind' | 'media_path' | 'mine'>) => a.mine && a.kind === 'video' && /^[0-9a-f-]{36}\/stream-[0-9a-f]{32}$/.test(a.media_path)

/** Events you organise that could get an experience (newest first). */
export async function myEvents(uid: string): Promise<{ id: string; title: string; starts_at: string }[]> {
  const { data, error } = await supabase.from('events').select('id,title,starts_at').eq('host', uid).order('starts_at', { ascending: false }).limit(30)
  if (error) throw new Error(error.message)
  return (data ?? []) as { id: string; title: string; starts_at: string }[]
}
/** The experience for an event, if there is one you can see. */
export async function experienceForEvent(event: string): Promise<{ id: string; short_code: string; state: State } | null> {
  const { data, error } = await supabase.from('experiences').select('id,short_code,state').eq('event_id', event).maybeSingle()
  if (error) throw new Error(error.message)
  return data as { id: string; short_code: string; state: State } | null
}
/** Your accepted friends, to invite. */
export async function friendsToInvite(uid: string): Promise<Person[]> {
  const { data, error } = await supabase.from('friendships').select('requester,addressee').eq('status', 'accepted').limit(1000)
  if (error) throw new Error(error.message)
  const ids = (data ?? []).map((f: { requester: string; addressee: string }) => (f.requester === uid ? f.addressee : f.requester))
  if (!ids.length) return []
  const p = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids).order('display_name')
  if (p.error) throw new Error(p.error.message)
  return (p.data ?? []) as Person[]
}

/** When a photo or video was taken, from the file's own date (falls back to now on the server). */
export const capturedAt = (f: File): string | null => (f.lastModified ? new Date(f.lastModified).toISOString() : null)

/** Where a recap is shared from. */
export const recapUrl = (code: string) => `${location.origin}/app/recaps/${code}`

/** Poster for a timeline tile: Stream videos have a .jpg poster next to them; pictures are their own thumbnail. */
export const thumbPath = (a: { media_path: string; kind: 'image' | 'video' }) => (a.kind === 'video' && /\/stream-[0-9a-f]{32}$/.test(a.media_path) ? `${a.media_path}.jpg` : a.media_path)

/** Plays a version in order: how long a picture stays on screen, and the chapter shown with each item. */
export const PHOTO_MS = 4000
export function playlist(v: Version): { item: VersionItem; chapter: string | null; firstOfChapter: boolean }[] {
  const names = new Map(v.chapters.map(c => [c.id, c.title]))
  let last: string | null | undefined
  return v.items.map(item => {
    const chapter = item.chapter_id ? names.get(item.chapter_id) ?? null : null
    const first = chapter !== last
    last = chapter
    return { item, chapter, firstOfChapter: first && chapter !== null }
  })
}


export const priceText = (cents: number | null) => (cents == null ? 'Priced with you' : cents === 0 ? 'Included' : `R${(cents / 100).toFixed(cents % 100 ? 2 : 0)} / 30 days`)
