import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { CalendarCheck, CalendarPlus, UsersRound } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { useAuth } from '../../auth/AuthProvider'
import { Avatar } from '../../ui'
import { ConnectionsSheet } from '../ConnectionsSheet'
import { ProfileSheet } from './Identity'
import InvitePlanSheet from './InvitePlanSheet'
import '../../orbit.css'
import './world-tabs.css'

/** A hue for an interest, the same everywhere (and the same for everyone), from its letters. */
export const hueOf = (s: string) => { let h = 0; for (const c of s.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360; return h }
const norm = (s: string) => s.trim().toLowerCase()

type Person = { id: string; username: string; display_name: string; avatar_path: string | null }
interface Ground { friends: boolean; mutual: Person[]; plans: { id: string; title: string; starts_at: string }[] }

/** What the two of you share, from real records only: two circles with your pictures (tap yours, theirs or the overlap for
 *  the interests), then mutual friends, plans you were both at, their friends, and an invitation. */
export function CommonGround({ userId, username, name, avatar, theirs, mine, children }: {
  userId: string; username: string; name: string; avatar: string | null; theirs: string[]; mine: string[]; children?: ReactNode
}) {
  const heading = useId()
  const { uid, profile: me } = useAuth()
  const m = new Set(mine.map(norm)), t = new Set(theirs.map(norm))
  const both = theirs.filter(x => m.has(norm(x)))
  const onlyThem = theirs.filter(x => !m.has(norm(x))), onlyYou = mine.filter(x => !t.has(norm(x)))
  const [pick, setPick] = useState<'you' | 'both' | 'them'>('both')
  const [sheet, setSheet] = useState<'mutual' | 'plans' | 'friends' | 'invite' | null>(null)
  const g = useAsync(async () => {
    const { data, error } = await supabase.rpc('common_ground', { p_user: userId })
    return error ? null : (data as Ground | null)                         // null until database update 124
  }, [userId])
  const first = name.split(' ')[0]
  const shown = pick === 'both' ? both : pick === 'you' ? onlyYou : onlyThem
  const mutual = g.data?.mutual ?? [], plans = g.data?.plans ?? []
  return (
    <section className="cg" aria-labelledby={heading}>
      <h2 id={heading} className="cg-h">Common ground</h2>
      <div className="cg-pair" role="group" aria-label={`Interests: yours, shared, ${first}’s`}>
        <button type="button" className="cg-face" aria-pressed={pick === 'you'} aria-label={`Only you: ${onlyYou.length}`} onClick={() => setPick('you')}><Avatar size="lg" path={me?.avatar_path} uid={uid} name={me?.display_name || 'You'} /></button>
        <button type="button" className="cg-join" aria-pressed={pick === 'both'} aria-label={`Both: ${both.length}`} onClick={() => setPick('both')}><b>{both.length}</b></button>
        <button type="button" className="cg-face them" aria-pressed={pick === 'them'} aria-label={`Only ${first}: ${onlyThem.length}`} onClick={() => setPick('them')}><Avatar size="lg" path={avatar} uid={userId} name={name} /></button>
      </div>
      <p className="cg-cap">{pick === 'both' ? 'You’re both into' : pick === 'you' ? 'Only you' : `Only ${first}`}</p>
      <ul className="cg-list">
        {shown.length ? shown.map(x => <li key={x} style={{ ['--h' as string]: hueOf(x) }}>{x}</li>)
          : <li className="cg-none">{pick !== 'both' ? 'Nothing here.' : mine.length ? `Nothing in common yet. Ask ${first} about ${onlyThem[0] ?? 'what they’re into'}.` : <Link to="/app/profile/edit">Add what you’re into</Link>}</li>}
      </ul>
      <div className="cg-links">
        {g.data && <button type="button" onClick={() => setSheet('mutual')} aria-haspopup="dialog"><UsersRound size={18} aria-hidden /><b>{mutual.length}</b><span>mutual {mutual.length === 1 ? 'friend' : 'friends'}</span></button>}
        {g.data && <button type="button" onClick={() => setSheet('plans')} aria-haspopup="dialog"><CalendarCheck size={18} aria-hidden /><b>{plans.length}</b><span>{plans.length === 1 ? 'plan' : 'plans'} together</span></button>}
        <button type="button" onClick={() => setSheet('friends')} aria-haspopup="dialog"><UsersRound size={18} aria-hidden /><b>All</b><span>{first}’s friends</span></button>
      </div>
      <div className="cg-do">
        <button type="button" className="btn sm primary" onClick={() => setSheet('invite')}><CalendarPlus size={16} aria-hidden /> Invite to a plan</button>
        {children}
      </div>

      {sheet === 'mutual' && <ProfileSheet title="Mutual friends" onClose={() => setSheet(null)}>
        {mutual.length ? <ul className="pid-people">{mutual.map(p => <li key={p.id}><Link to={`/app/u/${p.username}`}><Avatar size="sm" path={p.avatar_path} uid={p.id} name={p.display_name || p.username} /><span>{p.display_name || p.username}</span></Link></li>)}</ul>
          : <p className="t-meta">No mutual friends yet.</p>}
      </ProfileSheet>}
      {sheet === 'plans' && <ProfileSheet title="Plans you were both at" onClose={() => setSheet(null)}>
        {plans.length ? <ul className="pid-list">{plans.map(e => <li key={e.id}><Link to={`/app/plans/${e.id}`}>{e.title} <small className="t-meta">{new Date(e.starts_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</small></Link></li>)}</ul>
          : <p className="t-meta">No plans together yet. Start the first one.</p>}
      </ProfileSheet>}
      {sheet === 'friends' && <ConnectionsSheet userId={userId} name={name} kind="friends" me={uid ?? null} onClose={() => setSheet(null)} />}
      {sheet === 'invite' && <InvitePlanSheet them={{ id: userId, username, display_name: name, avatar_path: avatar }} friend={Boolean(g.data?.friends)} mutual={mutual} onClose={() => setSheet(null)} />}
    </section>
  )
}
