import { Link } from 'react-router-dom'
import { useAsync } from '../lib/hooks'
import { myPulse, pulsePath, pulseText, type PulseItem } from '../lib/network'

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** My Pulse: what needs me and what is coming up, across bookings, plans and opportunities. Read-only; each row opens the
 *  real page where the action happens. Hidden when there is nothing, when switched off, or on a server without update 99. */
export function MyPulse() {
  const d = useAsync(myPulse, [])
  const p = d.data
  if (!p || (!p.needs_you.length && !p.coming_up.length && !p.updates.length)) return null
  const group = (title: string, rows: PulseItem[], showWhen: boolean) => rows.length > 0 && (
    <div className="stack" style={{ gap: 4 }}>
      <h3 className="t-meta pulse-h">{title}</h3>
      <ul className="list">{rows.slice(0, 6).map(i => (
        <li key={`${i.kind}-${i.id}`} className="item"><Link to={pulsePath(i)} className="stack" style={{ gap: 2 }}>
          <span className="t-name">{pulseText(i)}</span>
          {showWhen && <span className="t-meta">{when(i.at)}{i.place ? ` · ${i.place}` : ''}</span>}
        </Link></li>))}</ul>
    </div>)
  return (
    <section className="card stack my-pulse" style={{ gap: 10, marginBottom: 16 }} aria-label="My Pulse">
      <h2 className="t-section">My Pulse</h2>
      {group('Needs you', p.needs_you, false)}
      {group('Coming up in the next two weeks', p.coming_up, true)}
      {group('Updates', p.updates, false)}
    </section>
  )
}
