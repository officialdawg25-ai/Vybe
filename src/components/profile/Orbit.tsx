import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Lock, MessageCircle, Share2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { isMissingSchema } from '../../lib/tickets'
import { compactNumber } from '../../lib/social'
import { Avatar, Spinner } from '../../ui'
import { NameTick } from '../VerifiedBadge'
import '../../orbit.css'

/*
 * VYBE's own profile identity, built from real data only (nothing invented, no scores):
 * - VibeSignature: the person's interests drawn as a waveform that is unique to them (its shape comes from the words they
 *   chose), with each interest as a lit token on it. Interests the viewer shares glow and are marked "you too".
 * - KnownBy: who the viewer knows that follows them, as one tappable line that opens those followers.
 * - ConnectDock: one split capsule (follow | friend) with chat and share docked beside it. A fixed grid, so nothing can
 *   overlap at any width; on the narrowest phones the satellites drop under the capsule.
 * - OrbitCounts: posts, followers and following as three orbs. Tapping followers or following opens an orbit tray right
 *   there with the actual people (the same list and the same privacy rules as the full sheet), and "See all" for the rest.
 * - CommonGround: on someone else's World, what the two of you share, as an overlap of two circles (only you, both, only
 *   them) plus the facts the server returns (friends, mutual friends, plans, communities). Replaces the repeated "Into".
 */

/** A hue for an interest, the same everywhere (and the same for everyone), from its letters. */
export const hueOf = (s: string) => { let h = 0; for (const c of s.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360; return h }

/** The waveform: a smooth line whose bumps come from the interests' letters, so two people never share one. */
export function signaturePath(words: string[], w = 320, h = 56): string {
  const seed = words.join('|') || 'vybe'
  const n = Math.max(6, Math.min(14, words.length * 2 + 4))
  const pts: [number, number][] = []
  for (let i = 0; i <= n; i++) {
    const c = seed.charCodeAt(i % seed.length) + seed.charCodeAt((i * 7) % seed.length)
    const amp = 0.18 + ((c % 37) / 37) * 0.32
    pts.push([(i / n) * w, h / 2 + (i % 2 ? -1 : 1) * amp * h])
  }
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], mx = (x0 + x1) / 2
    d += ` C ${mx.toFixed(1)} ${y0.toFixed(1)}, ${mx.toFixed(1)} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`
  }
  return d
}

const norm = (s: string) => s.trim().toLowerCase()

export function VibeSignature({ interests, mine, self }: { interests: string[]; mine: string[]; self: boolean }) {
  const words = interests.slice(0, 8)
  const shared = useMemo(() => new Set(mine.map(norm)), [mine])
  const d = useMemo(() => signaturePath(words), [words.join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!words.length) return null
  const both = self ? 0 : words.filter(w => shared.has(norm(w))).length
  const stops = words.map((w, i) => <stop key={w} offset={`${words.length === 1 ? 50 : (i / (words.length - 1)) * 100}%`} stopColor={`hsl(${hueOf(w)} 85% 66%)`} />)
  return (
    <section className="vsig" aria-label="Vibe signature">
      <ul className="vsig-tokens" aria-label="Into">
        {words.map(w => {
          const you = !self && shared.has(norm(w))
          return <li key={w} className={`vsig-tok${you ? ' you' : ''}`} style={{ ['--h' as string]: hueOf(w) }}><i aria-hidden />{w}{you && <small> · you too</small>}</li>
        })}
      </ul>
      <svg className="vsig-wave" viewBox="0 0 320 56" preserveAspectRatio="none" aria-hidden>
        <defs><linearGradient id="vsig-g" x1="0" x2="1" y1="0" y2="0">{stops}</linearGradient></defs>
        <path d={d} fill="none" stroke="url(#vsig-g)" strokeWidth="6" strokeLinecap="round" opacity=".28" />
        <path d={d} fill="none" stroke="url(#vsig-g)" strokeWidth="2.2" strokeLinecap="round" className="vsig-line" />
      </svg>
      {both > 0 && <p className="vsig-note">You share {both} of {words.length}</p>}
    </section>
  )
}

type Person = { username: string; display_name: string; avatar_path: string | null }
export function KnownBy({ count, people, onOpen }: { count: number; people: Person[]; onOpen: () => void }) {
  if (!(typeof count === 'number' && count > 0) || !Array.isArray(people) || !people.length) return null      // nothing to show, or not the expected answer
  const names = people.map(x => x.display_name || x.username).slice(0, 2)
  const rest = count - names.length
  return (
    <button type="button" className="knownby" onClick={onOpen} aria-haspopup="true" aria-label={`Followed by ${names.join(', ')}${rest > 0 ? ` and ${rest} more you know` : ''}. Show followers`}>
      <span className="knownby-stack" aria-hidden>{people.slice(0, 3).map(x => <Avatar key={x.username} size="sm" path={x.avatar_path} name={x.display_name || x.username} />)}</span>
      <span className="knownby-t clamp-2">Followed by <b>{names.join(', ')}</b>{rest > 0 ? <> and <b>{rest} {rest === 1 ? 'other' : 'others'}</b></> : null}</span>
      <ChevronRight size={16} aria-hidden />
    </button>
  )
}

export function ConnectDock({ follow, friend, onMessage, onShare, name, book }: { follow: ReactNode; friend: ReactNode; onMessage: () => void; onShare: () => void; name: string; book?: ReactNode }) {
  return (
    <div className="cdock">
      {book && <div className="cdock-book">{book}</div>}
      <div className="cdock-capsule" role="group" aria-label={`Connect with ${name}`}>
        <div className="cdock-half">{follow}</div>
        <div className="cdock-half">{friend}</div>
      </div>
      <div className="cdock-sats">
        <button className="cdock-sat" onClick={onMessage} aria-label={`Message ${name}`}><MessageCircle size={20} /></button>
        <button className="cdock-sat" onClick={onShare} aria-label="Share profile"><Share2 size={20} /></button>
      </div>
    </div>
  )
}

interface Conn { id: string; username: string; display_name: string; avatar_path: string | null; verified_until: string | null; i_follow: boolean }
type Kind = 'followers' | 'following'

export function OrbitCounts({ userId, name, posts, followers, following, onPosts, onSeeAll, open, setOpen }: {
  userId: string; name: string; posts: number | null; followers: number | null; following: number | null
  onPosts: () => void; onSeeAll: (k: Kind) => void; open: Kind | null; setOpen: (k: Kind | null) => void
}) {
  const orb = (k: 'posts' | Kind, n: number | null, label: string) => {
    const on = open === k
    const privateList = n == null
    return (
      <li>
        <button type="button" className={`orb${on ? ' on' : ''}`} disabled={k !== 'posts' && privateList}
          aria-expanded={k === 'posts' ? undefined : on} aria-controls={k === 'posts' ? undefined : 'orbit-tray'}
          aria-label={k === 'posts' ? `${n ?? 0} posts. Show posts` : privateList ? `${label} are private` : `${n} ${label.toLowerCase()}. ${on ? 'Hide' : 'Show'} who`}
          onClick={() => (k === 'posts' ? onPosts() : setOpen(on ? null : k))}>
          <span className="orb-ring" aria-hidden />
          <b>{n != null ? compactNumber(n) : <Lock size={14} aria-hidden />}</b>
          <span>{label}</span>
        </button>
      </li>
    )
  }
  return (
    <div className="orbit">
      <ul className="orbit-counts" aria-label="Profile statistics">
        {orb('posts', posts, 'Posts')}
        {orb('followers', followers, 'Followers')}
        {orb('following', following, 'Following')}
      </ul>
      {open && <OrbitTray key={open} userId={userId} name={name} kind={open} total={open === 'followers' ? followers : following} onSeeAll={() => onSeeAll(open)} />}
    </div>
  )
}

/** The people behind a count, in place: the same server list (and privacy) as the full sheet. */
function OrbitTray({ userId, name, kind, total, onSeeAll }: { userId: string; name: string; kind: Kind; total: number | null; onSeeAll: () => void }) {
  const list = useAsync(async () => {
    const { data, error } = await supabase.rpc('profile_connections', { p_user: userId, p_kind: kind, p_limit: 24, p_offset: 0 })
    if (error) { if (isMissingSchema(error)) return 'old' as const; throw error }
    return (data as Conn[] | null) ?? ('private' as const)
  }, [userId, kind])
  const people = Array.isArray(list.data) ? list.data : []
  const more = (total ?? people.length) > people.length
  return (
    <div id="orbit-tray" className="orbit-tray" role="region" aria-label={kind === 'followers' ? `People who follow ${name}` : `People ${name} follows`}>
      {list.loading && !list.data ? <Spinner />
        : list.error ? <p className="t-meta">Couldn’t load this list. <button className="btn sm ghost" onClick={list.reload}>Try again</button></p>
        : list.data === 'private' ? <p className="t-meta"><Lock size={14} aria-hidden /> {name} keeps this private.</p>
        : list.data === 'old' ? <p className="t-meta">This list needs the latest VYBE update on the server.</p>
        : !people.length ? <p className="t-meta">{kind === 'followers' ? `No one follows ${name} yet.` : `${name} isn’t following anyone yet.`}</p>
        : <ul className="orbit-people">
            {people.map((p, i) => (
              <li key={p.id} style={{ ['--i' as string]: i }}>
                <Link to={`/app/u/${p.username}`} className="orbit-person">
                  <Avatar size="lg" path={p.avatar_path} uid={p.id} name={p.display_name || p.username} />
                  <span className="clamp-1"><NameTick name={p.display_name || p.username} profile={p} size={12} /></span>
                  {p.i_follow && <small>You follow</small>}
                </Link>
              </li>
            ))}
            {more && <li><button type="button" className="orbit-person orbit-all" onClick={onSeeAll}><span className="orbit-all-n">+{compactNumber((total ?? 0) - people.length)}</span><span>See all</span></button></li>}
          </ul>}
      {people.length > 0 && !more && <button type="button" className="btn sm ghost orbit-full" onClick={onSeeAll}>Open full list</button>}
    </div>
  )
}

/** Only you / both / only them, as two overlapping circles. Real interests only; nothing is scored. */
export function CommonGround({ theirs, mine, name, facts, children }: { theirs: string[]; mine: string[]; name: string; facts: string[]; children?: ReactNode }) {
  const m = new Set(mine.map(norm)), t = new Set(theirs.map(norm))
  const both = theirs.filter(x => m.has(norm(x)))
  const onlyThem = theirs.filter(x => !m.has(norm(x)))
  const onlyYou = mine.filter(x => !t.has(norm(x)))
  const [pick, setPick] = useState<'you' | 'both' | 'them'>(both.length ? 'both' : 'them')
  const first = name.split(' ')[0]
  const shown = pick === 'both' ? both : pick === 'you' ? onlyYou : onlyThem
  const has = theirs.length > 0 || facts.length > 0
  if (!has && !children) return null
  return (
    <section className="cg" aria-labelledby="cg-h">
      <h2 id="cg-h" className="cg-h">Common ground</h2>
      {facts.length > 0 && <ul className="cg-facts">{facts.map(f => <li key={f}>{f}</li>)}</ul>}
      {theirs.length > 0 && (mine.length > 0 ? <>
        <div className="cg-venn" role="tablist" aria-label={`Interests: only you, both, only ${first}`}>
          <button role="tab" aria-selected={pick === 'you'} className={`cg-c cg-you${pick === 'you' ? ' on' : ''}`} onClick={() => setPick('you')}><b>{onlyYou.length}</b><span>Only you</span></button>
          <button role="tab" aria-selected={pick === 'both'} className={`cg-mid${pick === 'both' ? ' on' : ''}`} onClick={() => setPick('both')}><b>{both.length}</b><span>Both</span></button>
          <button role="tab" aria-selected={pick === 'them'} aria-label={`Only ${first}: ${onlyThem.length}`} className={`cg-c cg-them${pick === 'them' ? ' on' : ''}`} onClick={() => setPick('them')}><b>{onlyThem.length}</b><span>Only them</span></button>
        </div>
        <ul className="cg-list" role="tabpanel">
          {shown.length ? shown.map(x => <li key={x} style={{ ['--h' as string]: hueOf(x) }}>{x}</li>)
            : <li className="cg-none">{pick === 'both' ? `Nothing in common yet. Ask ${first} about ${onlyThem[0] ?? 'what they’re into'}.` : 'Nothing here.'}</li>}
        </ul>
      </> : <p className="t-meta"><Link to="/app/profile/edit">Add what you’re into</Link> to see what you and {first} share.</p>)}
      {children && <div className="cg-do">{children}</div>}
    </section>
  )
}
