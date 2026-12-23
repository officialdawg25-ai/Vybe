import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Clapperboard, MapPin } from 'lucide-react'
import { artStyle, useArtwork } from '../../lib/imgCache'
import { kindLabel } from '../../lib/plans'
import type { World } from '../../lib/verify'
import './experiences.css'

type Exp = NonNullable<World['experiences']>[number]

const monthYear = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
const span = (list: Exp[]) => {
  if (!list.length) return ''
  const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  const a = fmt(list[list.length - 1].starts_at), b = fmt(list[0].starts_at)
  return a === b ? a : `${a} – ${b}`
}
/** A steady colour per plan for cards without artwork: one of a few hues that sit well with VYBE's purple, picked from the
 *  plan's id (FNV-1a), so it never changes between visits and neighbouring cards rarely match. */
const HUES = [262, 286, 318, 228, 196, 340, 24, 160]
const hue = (id: string) => { let h = 0x811c9dc5; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return HUES[(h >>> 0) % HUES.length] }

/**
 * Where someone has been: the plans they went to or hosted (profile_world, newest first, up to 12, only what this viewer
 * may see). The latest is a large cover; the rest are cards grouped by month, and when they span more than one town the
 * places become a filter. Every line is from the record: title, date, town, kind, and whether it has a shared recap.
 */
export function ProfileExperiences({ list, name, owner }: { list: Exp[]; name: string; owner: boolean }) {
  const places = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of list) if (e.city) m.set(e.city, (m.get(e.city) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [list])
  const [place, setPlace] = useState('')
  const [all, setAll] = useState(false)
  const shown = place ? list.filter(e => e.city === place) : list
  const [lead, ...rest] = shown
  const LIMIT = 6
  const more = rest.length > LIMIT && !all
  const groups = useMemo(() => {
    const out: { label: string; items: Exp[] }[] = []
    for (const e of more ? rest.slice(0, LIMIT) : rest) {
      const label = monthYear(e.starts_at)
      if (out[out.length - 1]?.label === label) out[out.length - 1].items.push(e)
      else out.push({ label, items: [e] })
    }
    return out
  }, [rest, more])
  const memories = list.filter(e => e.recap).length
  const facts = [
    `${list.length} ${list.length === 1 ? 'plan' : 'plans'}${list.length >= 12 ? ' (latest)' : ''}`,
    places.length ? `${places.length} ${places.length === 1 ? 'town' : 'towns'}` : '',
    memories ? `${memories} with a recap` : '',
    span(list),
  ].filter(Boolean)

  return (
    <section className="pw-sec wx" aria-labelledby="pw-exp">
      <div className="wx-head">
        <h2 id="pw-exp" className="pw-h"><MapPin size={18} aria-hidden /> Experiences</h2>
        <p className="wx-facts t-meta">{facts.join(' · ')}</p>
      </div>
      {places.length > 1 && (
        <div className="wx-places" role="group" aria-label={owner ? 'Your experiences by town' : `${name}’s experiences by town`}>
          <button type="button" className="chip" aria-pressed={!place} onClick={() => setPlace('')}>Everywhere</button>
          {places.map(([c, n]) => <button key={c} type="button" className="chip" aria-pressed={place === c} onClick={() => setPlace(p => p === c ? '' : c)}>{c} <span className="wx-n">{n}</span></button>)}
        </div>
      )}
      {lead && <ExpCard e={lead} lead />}
      {groups.map(g => (
        <div key={g.label} className="wx-group">
          <h3 className="wx-month">{g.label}</h3>
          <ul className="wx-grid">{g.items.map(e => <li key={e.id}><ExpCard e={e} /></li>)}</ul>
        </div>
      ))}
      {more && <button type="button" className="btn ghost sm wx-all" onClick={() => setAll(true)}>Show all {shown.length}</button>}
    </section>
  )
}

function ExpCard({ e, lead = false }: { e: Exp; lead?: boolean }) {
  const { url, ok } = useArtwork(e.cover_path)
  const at = new Date(e.starts_at)
  const kind = e.plan_kind && e.plan_kind !== 'experience' ? kindLabel(e.plan_kind) : null
  const line = [e.city, kind].filter(Boolean).join(' · ')
  return (
    <Link to={e.recap ? `/app/recaps/${e.recap}` : `/app/plans/${e.id}`} className={`wx-card${lead ? ' lead' : ''}${ok && url ? ' has-art' : ''}`}
      style={{ ...artStyle(url, ok), ['--wx-h' as string]: hue(e.id) }}
      aria-label={`${e.title}, ${monthYear(e.starts_at)}${e.city ? `, ${e.city}` : ''}${e.recap ? ', with a recap' : ''}`}>
      <span className="wx-date" aria-hidden><b>{at.getDate()}</b>{at.toLocaleDateString(undefined, { month: 'short' })}</span>
      {e.recap && <span className="wx-recap"><Clapperboard size={12} aria-hidden /> Recap</span>}
      {!(ok && url) && <span className="wx-initial" aria-hidden>{e.title.trim().charAt(0).toUpperCase()}</span>}
      <span className="wx-copy">
        {lead && <small className="wx-kicker">Latest</small>}
        <b className="clamp-2">{e.title}</b>
        {line && <small className="clamp-1">{line}</small>}
      </span>
    </Link>
  )
}
