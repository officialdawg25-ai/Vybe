import { supabase } from './supabase'
import { callFunction } from './functions'

/** VYBE MUSIC (migration 48): creator-owned releases, tracks and royalty splits. The database enforces ownership,
 *  visibility, the 100% rule and acceptance; audio lives in Cloudflare R2 behind the r2-media edge function. */

export type ReleaseKind = 'single' | 'ep' | 'album'
export const RELEASE_KINDS: [ReleaseKind, string][] = [['single', 'Single'], ['ep', 'EP'], ['album', 'Album']]
export const SPLIT_ROLES = [['primary_artist', 'Primary artist'], ['featured', 'Featured artist'], ['producer', 'Producer'], ['songwriter', 'Songwriter'], ['composer', 'Composer'], ['label', 'Label'], ['other', 'Other']] as const
export type SplitRole = (typeof SPLIT_ROLES)[number][0]
export const AUDIO_EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg' }
export const MAX_AUDIO_MB = 200

export interface Release {
  id: string; owner: string; kind: ReleaseKind; title: string; description: string; genre: string; release_date: string | null
  artwork_path: string | null; upc: string | null; visibility: 'public' | 'followers' | 'private'; status: 'draft' | 'published'; published_at: string | null
}
export interface Track { id: string; release_id: string; position: number; title: string; isrc: string | null; explicit: boolean; duration_ms: number | null; has_audio: boolean }
export interface Split { track_id: string; party: string; role: SplitRole; share_bps: number; status: 'pending' | 'accepted' | 'declined'; person?: Person | null }
export interface Person { id: string; username: string; display_name: string }

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }
const REL = 'id,owner,kind,title,description,genre,release_date,artwork_path,upc,visibility,status,published_at'
const TRK = 'id,release_id,position,title,isrc,explicit,duration_ms,has_audio'

export const myReleases = async (uid: string) =>
  must(await supabase.from('music_releases').select(REL).eq('owner', uid).order('created_at', { ascending: false })) as Release[]
export const publishedReleases = async (uid: string) =>
  must(await supabase.from('music_releases').select(REL).eq('owner', uid).eq('status', 'published').order('published_at', { ascending: false })) as Release[]

export async function getRelease(id: string) {
  const rel = must(await supabase.from('music_releases').select(REL).eq('id', id).maybeSingle()) as Release | null
  if (!rel) return null
  const tracks = must(await supabase.from('music_release_tracks').select(TRK).eq('release_id', id).order('position')) as Track[]
  const ids = tracks.map(t => t.id)
  const splits = ids.length ? (must(await supabase.from('music_track_splits').select('track_id,party,role,share_bps,status').in('track_id', ids)) as Split[]) : []
  const pids = [...new Set([rel.owner, ...splits.map(s => s.party)])]
  const people = must(await supabase.from('profiles').select('id,username,display_name').in('id', pids)) as Person[]
  const byId = new Map(people.map(p => [p.id, p]))
  return {
    release: rel, owner: byId.get(rel.owner) ?? null,
    tracks,
    splits: splits.map(s => ({ ...s, person: byId.get(s.party) ?? null })),
  }
}
export type ReleaseView = NonNullable<Awaited<ReturnType<typeof getRelease>>>

export type ReleaseDraft = Pick<Release, 'kind' | 'title' | 'description' | 'genre' | 'release_date' | 'upc' | 'visibility' | 'artwork_path'>
export const createRelease = async (r: ReleaseDraft) =>
  (must(await supabase.from('music_releases').insert(clean(r)).select('id').single()) as { id: string }).id
export const updateRelease = async (id: string, r: Partial<ReleaseDraft>) => must(await supabase.from('music_releases').update(clean(r)).eq('id', id))
export const deleteRelease = async (id: string) => must(await supabase.from('music_releases').delete().eq('id', id))
const clean = (r: Partial<ReleaseDraft>) => ({
  ...r, ...(r.title != null && { title: r.title.trim().slice(0, 120) }), ...(r.description != null && { description: r.description.trim().slice(0, 2000) }),
  ...(r.genre != null && { genre: r.genre.trim().slice(0, 40) }), ...(r.upc !== undefined && { upc: r.upc?.trim() || null }),
})

/** A new track starts with the whole share on its owner, so a solo release needs no paperwork before publishing. */
export async function addTrack(release_id: string, position: number, title: string, owner?: string): Promise<string> {
  const { id } = must(await supabase.from('music_release_tracks').insert({ release_id, position, title: title.trim().slice(0, 120) }).select('id').single()) as { id: string }
  if (owner) await setSplits(id, [{ party: owner, role: 'primary_artist', share_bps: 10000 }])
  return id
}
export const updateTrack = async (id: string, p: Partial<Pick<Track, 'title' | 'isrc' | 'explicit' | 'position'>>) => must(await supabase.from('music_release_tracks').update(p).eq('id', id))
export const removeTrack = async (id: string) => must(await supabase.from('music_release_tracks').delete().eq('id', id))
/** Swap two tracks' positions (the unique position rule is checked at commit, so both updates go through one RPC). */
export const moveTrack = async (a: string, b: string) => must(await supabase.rpc('music_swap_tracks', { p_a: a, p_b: b }))

export const setSplits = async (track: string, splits: { party: string; role: SplitRole; share_bps: number }[]) =>
  must(await supabase.rpc('music_set_splits', { p_track: track, p_splits: splits }))
export const respondSplit = async (track: string, accept: boolean) => must(await supabase.rpc('music_respond_split', { p_track: track, p_accept: accept }))
export const publishRelease = async (id: string) => must(await supabase.rpc('music_publish_release', { p_release: id }))
export const unpublishRelease = async (id: string) => must(await supabase.rpc('music_unpublish_release', { p_release: id }))

export const findPerson = async (username: string) =>
  must(await supabase.from('profiles').select('id,username,display_name').ilike('username', username.trim().replace(/^@/, '')).maybeSingle()) as Person | null

/** Splits I've been asked to accept, newest first. */
export async function mySplitInvites(uid: string) {
  const rows = must(await supabase.from('music_track_splits').select('track_id,role,share_bps,status,music_release_tracks(title,release_id,music_releases(title,owner))').eq('party', uid).eq('status', 'pending').limit(50)) as unknown as
    { track_id: string; role: SplitRole; share_bps: number; status: string; music_release_tracks: { title: string; release_id: string; music_releases: { title: string; owner: string } | null } | null }[]
  return rows.filter(r => r.music_release_tracks?.music_releases && r.music_release_tracks.music_releases.owner !== uid)
}

// ---------------------------------------------------------------- audio (R2 through the r2-media edge function)
export const audioExt = (f: File) => { const e = f.name.split('.').pop()?.toLowerCase() ?? ''; return AUDIO_EXT[e] ? e : null }

function measureDuration(f: File): Promise<number | null> {
  return new Promise(resolve => {
    try {
      const a = new Audio(), url = URL.createObjectURL(f)
      const done = (v: number | null) => { URL.revokeObjectURL(url); resolve(v) }
      a.preload = 'metadata'; a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : null); a.onerror = () => done(null)
      a.src = url; setTimeout(() => done(null), 8000)
    } catch { resolve(null) }
  })
}

/** PUT the file straight to R2 with a 15-minute signed URL, then ask the server to check and record it. */
export async function uploadTrackAudio(trackId: string, f: File, onProgress?: (pct: number) => void) {
  const ext = audioExt(f)
  if (!ext) throw new Error('Upload MP3, M4A, AAC, WAV, FLAC or OGG audio')
  if (f.size > MAX_AUDIO_MB * 1024 * 1024) throw new Error(`Audio files can be up to ${MAX_AUDIO_MB} MB`)
  const duration_ms = await measureDuration(f)
  const s = await callFunction<{ url: string; headers: Record<string, string> }>('r2-media', { action: 'upload-url', track_id: trackId, ext })
  await new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('PUT', s.url)
    for (const [k, v] of Object.entries(s.headers)) x.setRequestHeader(k, v)
    x.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)) }
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`Upload failed (${x.status})`)))
    x.onerror = () => reject(new Error('Upload failed. Check your connection.'))
    x.send(f)
  })
  return callFunction<{ ok: true; bytes: number }>('r2-media', { action: 'confirm', track_id: trackId, ext, duration_ms })
}
export const playUrl = async (trackId: string) => (await callFunction<{ url: string }>('r2-media', { action: 'play-url', track_id: trackId })).url

export const shareSum = (s: { share_bps: number }[]) => s.reduce((n, x) => n + (Number.isFinite(x.share_bps) ? x.share_bps : 0), 0)
export const fmtDuration = (ms: number | null) => ms == null ? '' : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`

/** 'My Song (final).mp3' → 'My Song (final)'. */
export const titleFromFile = (name: string) => name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 120) || 'Untitled'
export const kindForCount = (n: number): ReleaseKind => (n <= 1 ? 'single' : n <= 6 ? 'ep' : 'album')

export type PublicTrack = Track & { release: Release }
/** Everything a creator has published that the viewer may hear, newest release first, in running order. */
export async function publishedTracks(releases: Release[]): Promise<PublicTrack[]> {
  if (!releases.length) return []
  const rows = must(await supabase.from('music_release_tracks').select(TRK).in('release_id', releases.map(r => r.id)).order('position')) as Track[]
  return releases.flatMap(release => rows.filter(t => t.release_id === release.id && t.has_audio).map(t => ({ ...t, release })))
}
/** The newest public releases on VYBE, with who made them (for Discover). */
export async function newReleases(limit = 12) {
  const rows = must(await supabase.from('music_releases').select(REL).eq('status', 'published').order('published_at', { ascending: false }).limit(limit)) as Release[]
  if (!rows.length) return []
  const people = must(await supabase.from('profiles').select('id,username,display_name').in('id', [...new Set(rows.map(r => r.owner))])) as Person[]
  const by = new Map(people.map(p => [p.id, p]))
  return rows.flatMap(r => { const owner = by.get(r.owner); return owner ? [{ ...r, person: owner }] : [] })
}
