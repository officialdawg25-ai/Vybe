import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Briefcase, Clapperboard, Users } from 'lucide-react'
import { useKeptAsync } from '../../lib/keptAsync'
import { budgetText, CATEGORIES, explore, label, type Opp } from '../../lib/opportunities'
import { home as recapsHome, type Card } from '../../lib/recaps'
import { useArtwork } from '../../lib/imgCache'
import { ui } from '../../lib/engagement'

/**
 * Discover's Opportunities and Recaps sections, in the same language as Artists and Organisers: a heading with See all,
 * a row of category chips, and one horizontal rail. Chips come from what is actually published (a category with nothing
 * in it isn't offered), and every card opens the one original record; nothing is copied for Discover.
 */
function Chips<T extends string>({ label: aria, items, value, onChange }: { label: string; items: [T | '', string][]; value: T | ''; onChange: (v: T | '') => void }) {
  if (items.length <= 2) return null
  return (
    <div className="chips d-rail-chips" role="group" aria-label={aria}>
      {items.map(([k, l]) => <button key={k || 'all'} type="button" className="chip" aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  )
}

export function OpportunityRail() {
  const list = useKeptAsync('discover:opps', () => explore({}).catch(() => [] as Opp[]), [])
  const [cat, setCat] = useState<string>('')
  const all = list.data ?? []
  const present = useMemo(() => CATEGORIES.filter(([k]) => all.some(o => o.category === k)), [all])
  if (!all.length) return null
  const shown = (cat ? all.filter(o => o.category === cat) : all).slice(0, 10)
  return (
    <section className="d-sec" aria-labelledby="d-opps">
      <div className="row between"><h2 id="d-opps" className="t-section">Opportunities</h2>
        <Link to={`/app/discover/opportunities${cat ? `?category=${cat}` : ''}`} className="t-meta">See all</Link></div>
      <Chips label="Kind of opportunity" items={[['', 'All'], ...present.map(([k, l]) => [k, l] as [string, string])]} value={cat} onChange={k => { ui('discover', 'opp_chip'); setCat(k) }} />
      <ul className="hscroll opp-rail">
        {shown.map(o => (
          <li key={o.id}>
            <Link to={`/app/discover/opportunities/${o.id}`} className="opp-tile" onClick={() => ui('discover', 'opp_open')}>
              <span className="opp-cat">{label(CATEGORIES, o.category)}</span>
              <b>{o.title}</b>
              <span className="opp-by">{o.organization?.name ?? o.publisher?.display_name ?? o.publisher?.username ?? ''}</span>
              <span>{o.work_mode === 'remote' ? 'Remote' : o.city || 'In person'}{budgetText(o) ? ` · ${budgetText(o)}` : ''}</span>
            </Link>
          </li>))}
        <li><Link to="/app/discover/opportunities?tab=publish" className="opp-tile opp-tile-cta"><Briefcase size={22} aria-hidden /><b>Publish an opportunity</b><span>Gigs, brand deals, jobs and more</span></Link></li>
      </ul>
    </section>
  )
}

type RecapKind = 'event' | 'live' | 'community' | 'manual'
const RECAP_KINDS: [RecapKind, string][] = [['event', 'Events'], ['live', 'Live & VYBE Stage'], ['community', 'Communities'], ['manual', 'Personal']]

export function RecapRail() {
  const list = useKeptAsync('discover:recaps', async () => (await recapsHome().catch(() => null))?.public ?? [], [])
  const [kind, setKind] = useState<RecapKind | ''>('')
  const all = list.data ?? []
  if (!all.length) return null
  const present = RECAP_KINDS.filter(([k]) => all.some(c => c.source === k))
  const shown = (kind ? all.filter(c => c.source === kind) : all).slice(0, 10)
  return (
    <section className="d-sec" aria-labelledby="d-recaps">
      <div className="row between"><h2 id="d-recaps" className="t-section">Recaps</h2><Link to="/app/recaps" className="t-meta">See all</Link></div>
      <Chips label="Kind of recap" items={[['', 'All'], ...present]} value={kind} onChange={k => { ui('discover', 'recap_chip'); setKind(k) }} />
      <ul className="hscroll org-rail" onClickCapture={e => { if ((e.target as HTMLElement).closest('a')) ui('discover', 'recap_open') }}>{shown.map(c => <li key={c.id}><RecapTile c={c} /></li>)}</ul>
    </section>
  )
}

/** A public recap as a rail card: its cover, title, who made it and how many people added to it (real counts). */
export function RecapTile({ c }: { c: Card }) {
  const art = useArtwork(c.recap.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(c.recap.cover_path) ? `${c.recap.cover_path}.jpg` : c.recap.cover_path) : null)
  const cover = art.ok ? art.url : null
  const by = c.owner.display_name || c.owner.username
  return (
    <Link to={`/app/recaps/${c.short_code}`} className="recap-tile" aria-label={`${c.title}, a recap by ${by}`}>
      <span className="recap-tile-art" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>{!cover && <Clapperboard size={28} aria-hidden />}</span>
      <span className="recap-tile-body">
        <b className="clamp-2">{c.title}</b>
        <span className="t-meta clamp-1">by {by}</span>
        <span className="t-meta"><Users size={13} aria-hidden /> {c.contributors} {c.contributors === 1 ? 'person' : 'people'}</span>
      </span>
    </Link>
  )
}
