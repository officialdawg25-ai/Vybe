import { Link, useSearchParams } from 'react-router-dom'
import { Briefcase, CalendarCheck, Images, ShieldCheck, UsersRound } from 'lucide-react'
import { CommonGround } from './profile/Orbit'
import { Lifestyle } from './profile/Lifestyle'
import { FlatRails } from './profile/Rail'
import './profile/world-tabs.css'
import { ProfileCapsules, ProfileRecaps } from './profile/Keepsakes'
import { ProfileExperiences } from './profile/Experiences'
import { useAsync } from '../lib/hooks'
import { Spinner } from '../ui'
import { loadWorld } from '../lib/verify'
import { participation } from '../lib/network'

const month = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })

type WorldTab = 'life' | 'common' | 'recaps' | 'part'

/** Personal World, one part at a time: their day, what you share, recaps, and where they took part. The server returns
 *  only the sections this viewer may see (profile_world); a missing section is simply not shown. */
export function PersonalWorld({ userId, username, name, avatar, owner, sells, mine = [] }: {
  userId: string; username: string; name: string; avatar: string | null; owner: boolean; sells?: string | null; mine?: string[]
}) {
  const [params, setParams] = useSearchParams()
  const w = useAsync(() => loadWorld(userId), [userId])
  const part = useAsync(() => participation(userId).catch(() => null), [userId])
  const tabs: [WorldTab, string][] = [['life', 'Lifestyle'], ...(owner ? [] : [['common', 'Common ground'] as [WorldTab, string]]), ['recaps', 'Recaps'], ['part', 'Took part']]
  const tab = tabs.find(t => t[0] === params.get('w'))?.[0] ?? (owner ? 'life' : 'common')
  const setTab = (t: WorldTab) => setParams(q => { const n = new URLSearchParams(q); n.set('w', t); return n }, { replace: true })
  if (w.loading && !w.data) return <Spinner />
  const d = w.data
  const exp = d?.experiences ?? [], opps = d?.opportunities ?? [], creds = d?.credentials ?? [], c = d?.contributions
  const contributed = Boolean(c && (c.communities.length > 0 || c.plans_hosted > 0 || c.memories_made > 0))
  const nothing = !exp.length && !creds.length && !contributed && !opps.length && !hasParticipation(part.data ?? null)
  return (
    <div className="pw igpad">
      <div className="wt-tabs" role="tablist" aria-label="World">
        {tabs.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      <FlatRails.Provider value={true}>
        {tab === 'life' && <Lifestyle userId={userId} name={name} owner={owner} sells={sells} />}
        {tab === 'common' && (d && !d.enabled ? <p className="t-meta">This part of profiles is paused for now.</p>
          : <CommonGround userId={userId} username={username} name={name} avatar={avatar} theirs={Array.isArray(d?.interests) ? d.interests : []} mine={mine}>
              {d?.can?.opportunities && opps[0] && <Link className="btn sm" to={`/app/discover/opportunities/${opps[0].id}`}><Briefcase size={16} aria-hidden /> Their opportunities</Link>}
            </CommonGround>)}
        {/* Recaps and time capsules are the person's own keepsakes: shown whatever the World settings say (row security
            still decides what this viewer may see of them). */}
        {tab === 'recaps' && <><ProfileRecaps userId={userId} name={name} owner={owner} /><ProfileCapsules userId={userId} owner={owner} /></>}
        {tab === 'part' && <>
          {d && !d.enabled && <p className="t-meta">This part of profiles is paused for now.</p>}
          {exp.length > 0 && <ProfileExperiences list={exp} name={name} owner={owner} />}
          {creds.length > 0 && (
            <section className="pw-sec" aria-labelledby="pw-cred"><h2 id="pw-cred" className="pw-h"><ShieldCheck size={18} aria-hidden /> Checked by VYBE</h2>
              <ul className="pw-creds">{creds.map(x => <li key={x.id}><ShieldCheck size={16} aria-hidden /><b>{x.label}</b><small className="t-meta">{x.shared ? 'Shared with you · ' : ''}until {month(x.expires_at)}</small></li>)}</ul>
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
          {nothing && <p className="t-meta"><Images size={16} aria-hidden /> {owner ? 'As you go to plans, join communities and get checked, this fills in.' : `Nothing from ${name} to show you here yet.`}</p>}
        </>}
      </FlatRails.Provider>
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
