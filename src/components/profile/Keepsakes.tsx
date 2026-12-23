import { Link } from 'react-router-dom'
import { Clapperboard, Hourglass, LockKeyhole, Plus, Sparkles } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { stateLabel, type State } from '../../lib/recaps'
import { useSigned } from '../../ui'
import './keepsakes.css'

/** Keepsakes on a profile: the recaps someone made or is part of, and their time capsules.
 *  Everything comes through row security, so a visitor only ever sees what they could already open elsewhere: public
 *  recaps the person runs, and recaps the two of you are both in. Sealed capsules are visible to their author alone. */

interface RecapRow {
  id: string; short_code: string; title: string; state: State; starts_at: string; visibility: string; owner: string; hidden_at: string | null
  recaps: { cover_path: string | null; published_version: number | null } | { cover_path: string | null; published_version: number | null }[] | null
}
export interface ProfileRecap { id: string; code: string; title: string; state: State; starts_at: string; cover: string | null; made: boolean; published: boolean }

const XCOLS = 'id,short_code,title,state,starts_at,visibility,owner,hidden_at,recaps(cover_path,published_version)'
const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x)

/** Recaps the person created plus the ones they are an active member of, newest first, that this viewer may see. */
export async function profileRecaps(userId: string): Promise<ProfileRecap[]> {
  const [owned, joined] = await Promise.all([
    supabase.from('experiences').select(XCOLS).eq('owner', userId).is('hidden_at', null).order('starts_at', { ascending: false }).limit(24),
    supabase.from('experience_members').select(`role,experiences!inner(${XCOLS})`).eq('user_id', userId).eq('status', 'active').limit(48),
  ])
  if (owned.error) throw new Error(owned.error.message)
  // The membership list is best effort: visitors see only memberships of recaps they are in themselves.
  const rows = new Map<string, ProfileRecap>()
  const add = (x: RecapRow | null, made: boolean) => {
    if (!x || x.hidden_at || rows.has(x.id)) return
    const r = one(x.recaps)
    const cover = r?.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(r.cover_path) ? `${r.cover_path}.jpg` : r.cover_path) : null
    rows.set(x.id, { id: x.id, code: x.short_code, title: x.title, state: x.state, starts_at: x.starts_at, cover, made, published: Boolean(r?.published_version) })
  }
  for (const x of (owned.data ?? []) as unknown as RecapRow[]) add(x, true)
  for (const m of ((joined.error ? [] : joined.data) ?? []) as unknown as { role: string; experiences: RecapRow | RecapRow[] }[]) {
    const x = one(m.experiences); add(x, x?.owner === userId)
  }
  return [...rows.values()].sort((a, b) => b.starts_at.localeCompare(a.starts_at)).slice(0, 24)
}

export interface Capsule { id: string; body: string; created_at: string; release_at: string }
/** The person's time capsules this viewer can see: their own sealed and opened ones for the author, opened ones for others. */
export async function profileCapsules(userId: string): Promise<Capsule[]> {
  const { data, error } = await supabase.from('posts').select('id,body,created_at,release_at').eq('author', userId).not('release_at', 'is', null)
    .order('release_at', { ascending: true }).limit(40)
  if (error) throw new Error(error.message)
  return (data ?? []) as Capsule[]
}

/** "in 9 years", "in 3 months", "in 12 days", "in 5 hours": the coarsest unit that is at least one. */
export function untilText(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now
  if (ms <= 0) return 'now'
  const h = ms / 3600e3, d = h / 24, mo = d / 30.44, y = d / 365.25
  const pick = y >= 1 ? [Math.floor(y), 'year'] : mo >= 1 ? [Math.floor(mo), 'month'] : d >= 1 ? [Math.floor(d), 'day'] : [Math.max(1, Math.floor(h)), 'hour']
  return `in ${pick[0]} ${pick[1]}${pick[0] === 1 ? '' : 's'}`
}
/** How far along a capsule is between being sealed and opening, 0 to 1. */
export const sealedProgress = (c: Pick<Capsule, 'created_at' | 'release_at'>, now = Date.now()) => {
  const a = new Date(c.created_at).getTime(), b = new Date(c.release_at).getTime()
  return b <= a ? 1 : Math.min(1, Math.max(0, (now - a) / (b - a)))
}
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function RecapCard({ r }: { r: ProfileRecap }) {
  const cover = useSigned(r.cover)
  return (
    <li><Link to={`/app/recaps/${r.code}`} className="ks-recap" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>
      {!cover && <Clapperboard size={28} aria-hidden className="ks-recap-ico" />}
      <span className="ks-recap-badge">{r.made ? 'Made' : 'In it'}</span>
      <span className="ks-recap-copy"><b className="clamp-2">{r.title}</b><small>{r.published ? 'Ready to watch' : stateLabel(r.state)} · {new Date(r.starts_at).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</small></span>
    </Link></li>
  )
}

export function ProfileRecaps({ userId, name, owner }: { userId: string; name: string; owner: boolean }) {
  const q = useAsync(() => profileRecaps(userId), [userId])
  const rows = q.data ?? []
  if (q.loading && !q.data) return null
  if (q.error || (!rows.length && !owner)) return null
  const made = rows.filter(r => r.made).length
  return (
    <section className="pw-sec ks" aria-labelledby="ks-rc">
      <div className="ks-head">
        <h2 id="ks-rc" className="pw-h"><Clapperboard size={18} aria-hidden /> Recaps</h2>
        {rows.length > 0 && <span className="t-meta">{made > 0 && `${made} made`}{made > 0 && rows.length - made > 0 && ' · '}{rows.length - made > 0 && `${rows.length - made} joined`}</span>}
      </div>
      {rows.length > 0
        ? <ul className="ks-rail" aria-label={owner ? 'Your recaps' : `${name}’s recaps you can see`}>{rows.map(r => <RecapCard key={r.id} r={r} />)}
          {owner && <li><Link to="/app/recaps?new=1" className="ks-recap ks-new"><Plus size={22} aria-hidden /><span>Start a recap</span></Link></li>}</ul>
        : <div className="ks-empty"><p className="t-meta">Recaps you make or join show here, so people can relive them with you.</p><Link className="btn sm primary" to="/app/recaps?new=1"><Plus size={16} aria-hidden /> Start a recap</Link></div>}
      {!owner && <p className="t-meta ks-note">Only recaps you’re allowed to open are shown.</p>}
    </section>
  )
}

export function ProfileCapsules({ userId, owner }: { userId: string; owner: boolean }) {
  const q = useAsync(() => profileCapsules(userId), [userId])
  const all = q.data ?? []
  if (q.loading && !q.data) return null
  if (q.error) return null
  const now = Date.now()
  const sealed = all.filter(c => new Date(c.release_at).getTime() > now)
  const opened = all.filter(c => new Date(c.release_at).getTime() <= now).reverse()
  if (!owner && !opened.length) return null
  return (
    <section className="pw-sec ks" aria-labelledby="ks-tc">
      <div className="ks-head">
        <h2 id="ks-tc" className="pw-h"><Hourglass size={18} aria-hidden /> Time capsules</h2>
        {owner && <Link className="btn sm" to="/app/create?capsule=1"><Plus size={16} aria-hidden /> Seal one</Link>}
      </div>
      {owner && sealed.length > 0 && (
        <ul className="ks-caps" aria-label="Sealed">{sealed.map(c => {
          const p = sealedProgress(c, now)
          return (
            <li key={c.id}><Link to={`/app/posts/${c.id}`} className="ks-cap sealed">
              <LockKeyhole size={18} aria-hidden />
              <span className="ks-cap-copy"><b>Opens {untilText(c.release_at, now)}</b><small>Sealed {day(c.created_at)} · opens {day(c.release_at)}</small>
                <span className="ks-cap-bar" role="progressbar" aria-label="Time until it opens" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)}><span style={{ width: `${Math.max(3, Math.round(p * 100))}%` }} /></span>
              </span>
            </Link></li>
          )
        })}</ul>
      )}
      {opened.length > 0 && (
        <ul className="ks-caps" aria-label="Opened">{opened.map(c => (
          <li key={c.id}><Link to={`/app/posts/${c.id}`} className="ks-cap open">
            <Sparkles size={18} aria-hidden />
            <span className="ks-cap-copy"><b className="clamp-2">{c.body.trim() || 'A capsule with media'}</b><small>Sealed {day(c.created_at)} · opened {day(c.release_at)}</small></span>
          </Link></li>
        ))}</ul>
      )}
      {owner && !all.length && <div className="ks-empty"><p className="t-meta">Write to your future self: a goal, a promise, a moment. It stays sealed, only you can see it, and it opens on the day you choose.</p></div>}
      {owner && sealed.length > 0 && <p className="t-meta ks-note">Only you can see sealed capsules. Visitors see them once they open.</p>}
    </section>
  )
}
