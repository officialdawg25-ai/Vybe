import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Briefcase, CalendarCheck, Eye, FolderOpen, LayoutDashboard, Music2, Palette, Radio, Receipt, Share2, Sparkles } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { VISIBILITY, getCreator, listDisciplines, startCreator, type Discipline } from '../lib/creator'
import { PUBLIC_ORIGIN } from '../lib/native'
import { Avatar, ErrorState, Field, Spinner, errMsg, toast } from '../ui'
import { CreatorFees } from '../components/CreatorFees'
import { DisciplineSelect, shareLink } from '../components/hq/parts'
import { Overview } from '../components/hq/Overview'
import { Studio } from '../components/hq/Studio'
import { Portfolio } from '../components/hq/Portfolio'
import { Music } from '../components/hq/Music'
import { Bookings } from '../components/hq/Bookings'
import { Stage } from '../components/hq/Stage'
import { Career } from '../components/hq/Career'
import '../creator.css'

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'brand', label: 'Brand Studio', icon: Palette },
  { id: 'portfolio', label: 'Portfolio', icon: FolderOpen }, { id: 'music', label: 'Music', icon: Music2 },
  { id: 'bookings', label: 'Bookings', icon: CalendarCheck }, { id: 'stage', label: 'Stage', icon: Radio },
  { id: 'career', label: 'Career', icon: Briefcase }, { id: 'fees', label: 'Plans & fees', icon: Receipt },
] as const
type Tab = (typeof TABS)[number]['id']

/** Creator HQ: the creator side of a VYBE profile. Everything here is the person's own data; nothing is invented. */
export default function CreatorHQ() {
  const { uid, profile } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'overview') as Tab
  useEffect(() => { document.title = 'Creator HQ · VYBE' }, [])
  const creator = useAsync(() => getCreator(uid!), [uid])
  const disciplines = useAsync(() => listDisciplines(), [])
  const go = (t: string) => setParams({ tab: t }, { replace: true })
  useEffect(() => { document.getElementById(`hq-tab-${tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [tab, creator.data])

  if ((creator.loading && !creator.data) || disciplines.loading) return <Spinner />
  if (creator.error || disciplines.error) return <ErrorState message={creator.error ?? disciplines.error!} onRetry={() => { creator.reload(); disciplines.reload() }} />
  if (!creator.data) return <Start all={disciplines.data!} onDone={creator.reload} />
  const c = creator.data
  const name = profile?.display_name || profile?.username || 'You'

  return (
    <div className="stack hq" style={{ gap: 16 }}>
      <header className="card hq-head">
        <Avatar path={profile?.avatar_path ?? null} uid={uid!} name={name} size="lg" />
        <div className="hq-head-t">
          <p className="hq-kicker">Creator HQ</p>
          <h1 className="t-title clamp-1">{name}</h1>
          <p className="t-support clamp-2">{c.headline || 'Your creator page, brand and career in one place.'}</p>
          <span className="hq-pill">{VISIBILITY.find(v => v[0] === c.visibility)?.[1]}</span>
        </div>
        <div className="hq-head-a">
          {profile && <Link className="btn primary" to={`/app/u/${profile.username}?tab=work`}><Eye size={16} aria-hidden /> View my creator page</Link>}
          {profile && <button type="button" className="btn" onClick={() => void shareLink(`${name} on VYBE`, `${PUBLIC_ORIGIN}/app/u/${profile.username}?tab=work`)}><Share2 size={16} aria-hidden /> Share</button>}
          <Link className="btn" to="/app/discover/opportunities"><Sparkles size={16} aria-hidden /> Opportunities</Link>
        </div>
      </header>
      <div className="hq-nav" role="tablist" aria-label="Creator HQ sections">
        {TABS.map(t => <button key={t.id} id={`hq-tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} onClick={() => go(t.id)}><t.icon size={18} aria-hidden /><span>{t.label}</span></button>)}
      </div>
      <div role="tabpanel" aria-labelledby={`hq-tab-${tab}`}>
        {tab === 'overview' && <Overview c={c} all={disciplines.data!} onSaved={creator.reload} go={go} />}
        {tab === 'brand' && <Studio />}
        {tab === 'portfolio' && <Portfolio all={disciplines.data!} />}
        {tab === 'music' && <Music />}
        {tab === 'bookings' && <Bookings />}
        {tab === 'stage' && <Stage />}
        {tab === 'career' && <Career />}
        {tab === 'fees' && <CreatorFees />}
      </div>
    </div>
  )
}

function Start({ all, onDone }: { all: Discipline[]; onDone: () => void }) {
  const { uid } = useAuth()
  const [headline, setHeadline] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, submit] = useSubmit()
  const go = () => submit(async () => {
    try { await startCreator(uid!, headline, picked); toast('Creator HQ is on'); onDone() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack hq" style={{ gap: 16, maxWidth: 640 }}>
      <h1 className="t-title">Creator HQ</h1>
      <p className="t-support">Turn your VYBE profile into a creator page: a portfolio, your music, bookings, paid stages and a track record people can trust. It uses your existing account; you can turn it off at any time.</p>
      <div className="card hq-panel">
        <Field id="hq-headline" label="Headline" hint="One line, e.g. “Singer-songwriter and photographer from Durban”.">
          <input id="hq-headline" className="input" maxLength={120} value={headline} onChange={e => setHeadline(e.target.value)} />
        </Field>
        <DisciplineSelect all={all} picked={picked} onChange={setPicked} />
        <div><button className="btn primary" disabled={busy || picked.length === 0} onClick={go}>Turn on Creator HQ</button></div>
      </div>
    </div>
  )
}
