import { Link } from 'react-router-dom'
import { Briefcase, CalendarCheck, CalendarPlus, Images, MapPin, ShieldCheck, UsersRound } from 'lucide-react'
import { CommonGround } from './profile/Orbit'
import { ProfileCapsules, ProfileRecaps } from './profile/Keepsakes'
import { useAsync } from '../lib/hooks'
import { Spinner } from '../ui'
import { loadWorld, sharedFacts } from '../lib/verify'
import { kindLabel } from '../lib/plans'
import { participation } from '../lib/network'

const month = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })

/** Personal World: identity, interests, experiences, contributions and opportunities. The server returns only the
 *  sections this viewer may see (profile_world); a missing section is simply not shown. */
export function PersonalWorld({ userId, username, name, owner, friend = false, mine = [] }: { userId: string; username: string; name: string; owner: boolean; friend?: boolean; mine?: string[] }) {
  const w = useAsync(() => loadWorld(userId), [userId])
  const part = useAsync(() => participation(userId).catch(() => null), [userId])
  // Recaps and time capsules are the person's own keepsakes: shown whatever the World settings say (row security still
  // decides what this viewer may see of them).
  const keep = <><ProfileRecaps userId={userId} name={name} owner={owner} /><ProfileCapsules userId={userId} owner={owner} /></>
  if (w.loading && !w.data) return <Spinner />
  const d = w.data
  if (!d) return <div className="pw igpad">{keep}</div>
  if (!d.enabled) return <div className="pw igpad">{keep}<p className="t-meta">This part of profiles is paused for now.</p></div>
  const facts = sharedFacts(d.shared, name)
  const exp = d.experiences ?? [], opps = d.opportunities ?? [], creds = d.credentials ?? [], c = d.contributions
  const nothing = !creds.length && !(d.interests?.length) && !exp.length && !c?.communities.length && !c?.plans_hosted && !c?.memories_made && !opps.length
  return (
    <div className="pw igpad">
      {/* Someone else's world opens on what the two of you share (their interests are already in the header's signature,
          so they are not listed again), with the next step right there. */}
      {!owner && (
        <CommonGround theirs={Array.isArray(d.interests) ? d.interests : []} mine={mine} name={name} facts={facts}>
          {d.can?.book && <Link className="btn sm" to={`/app/book/${username}`}><CalendarCheck size={16} aria-hidden /> Book</Link>}
          {friend || d.shared?.friends
            ? <Link className="btn sm primary" to={`/app/plans?new=1&invite=${userId}`}><CalendarPlus size={16} aria-hidden /> Invite to a plan</Link>
            : <Link className="btn sm" to="/app/plans?new=1"><CalendarPlus size={16} aria-hidden /> Plan something</Link>}
          {d.can?.opportunities && opps[0] && <Link className="btn sm" to={`/app/discover/opportunities/${opps[0].id}`}><Briefcase size={16} aria-hidden /> Their opportunities</Link>}
        </CommonGround>
      )}

      {keep}

      {creds.length > 0 && (
        <section className="pw-sec" aria-labelledby="pw-cred"><h2 id="pw-cred" className="pw-h"><ShieldCheck size={18} aria-hidden /> Checked by VYBE</h2>
          <ul className="pw-creds">{creds.map(x => <li key={x.id}><ShieldCheck size={16} aria-hidden /><b>{x.label}</b><small className="t-meta">{x.shared ? 'Shared with you · ' : ''}until {month(x.expires_at)}</small></li>)}</ul>
        </section>
      )}
      {exp.length > 0 && (
        <section className="pw-sec" aria-labelledby="pw-exp"><h2 id="pw-exp" className="pw-h"><MapPin size={18} aria-hidden /> Experiences</h2>
          <ul className="pw-exp">{exp.map(e => (
            <li key={e.id}><Link to={e.recap ? `/app/recaps/${e.recap}` : `/app/plans/${e.id}`}>
              <b>{e.title}</b><small className="t-meta">{[month(e.starts_at), e.city, e.plan_kind !== 'experience' ? kindLabel(e.plan_kind) : null].filter(Boolean).join(' · ')}{e.recap ? ' · Memory' : ''}</small>
            </Link></li>))}</ul>
        </section>
      )}
      {c && (c.communities.length > 0 || c.plans_hosted > 0 || c.memories_made > 0) && (
        <section className="pw-sec" aria-labelledby="pw-con"><h2 id="pw-con" className="pw-h"><UsersRound size={18} aria-hidden /> Contributions</h2>
          <p className="t-meta">{[c.plans_hosted ? `Hosted ${c.plans_hosted} public plan${c.plans_hosted === 1 ? '' : 's'}` : '', c.memories_made ? `Made ${c.memories_made} shared memor${c.memories_made === 1 ? 'y' : 'ies'}` : ''].filter(Boolean).join(' · ')}</p>
          {c.communities.length > 0 && <ul className="pw-comms">{c.communities.map(x => <li key={x.id}><Link to={`/app/communities/${x.id}`}>{x.name}</Link>{x.role !== 'member' && <small className="t-meta"> · {x.role}</small>}</li>)}</ul>}
        </section>
      )}
      {opps.length > 0 && (
        <section className="pw-sec" aria-labelledby="pw-opp"><h2 id="pw-opp" className="pw-h"><Briefcase size={18} aria-hidden /> Open opportunities</h2>
          <ul className="pw-exp">{opps.map(o => <li key={o.id}><Link to={`/app/discover/opportunities/${o.id}`}><b>{o.title}</b><small className="t-meta">{o.kind.replace('_', ' ')}</small></Link></li>)}</ul>
        </section>
      )}
      <ParticipationFacts p={part.data ?? null} />
      {nothing && !hasParticipation(part.data ?? null) && <p className="t-meta"><Images size={16} aria-hidden /> {owner ? 'As you go to plans, join communities and get checked, your world fills in here.' : `${name} hasn’t shared anything here with you yet.`}</p>}
      {owner && <p className="t-meta pw-own"><Link to="/app/profile/settings/world">Choose who sees each part</Link> · <Link to="/app/profile/settings/trust">Verification and sharing</Link></p>}
    </div>
  )
}

type P = Awaited<ReturnType<typeof participation>>
const hasParticipation = (p: P) => !!p && (p.plans_attended + p.plans_hosted + p.bookings_delivered + p.bookings_made + p.opportunities_won) > 0

/** Counts of real records (attended, hosted, delivered, booked, won). Only for viewers the person chose; never a score. */
function ParticipationFacts({ p }: { p: P }) {
  if (!p || !hasParticipation(p)) return null
  const n = (v: number, one: string, many: string) => (v ? `${v} ${v === 1 ? one : many}` : '')
  const parts = [
    n(p.plans_attended, 'plan attended', 'plans attended'), n(p.plans_hosted, 'plan hosted', 'plans hosted'),
    n(p.bookings_delivered, 'booking delivered', 'bookings delivered'), n(p.bookings_made, 'booking made', 'bookings made'),
    n(p.opportunities_won, 'opportunity won', 'opportunities won'),
  ].filter(Boolean)
  return (
    <section className="pw-sec" aria-labelledby="pw-part"><h2 id="pw-part" className="pw-h"><CalendarCheck size={18} aria-hidden /> Took part</h2>
      <ul className="pw-facts">{parts.map(x => <li key={x}>{x}</li>)}</ul>
    </section>
  )
}
