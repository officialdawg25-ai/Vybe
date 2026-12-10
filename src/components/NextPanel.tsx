import { useState } from 'react'
import { Link } from 'react-router-dom'
import { BellOff, Bookmark, CalendarClock, ChevronRight, Images, ListChecks, Mail, Vote, X } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { NEXT_VERB, dismissNext, loadNext, until, type NextItem, type NextKind } from '../lib/plans'
import { errMsg, toast } from '../ui'

const ICON: Record<NextKind, typeof Vote> = { vote: Vote, task: ListChecks, prepare: CalendarClock, invite: Mail, poll: Vote, recap: Images, continue: Bookmark }

/** VYBE NEXT: "What’s worth doing next?" Ranked by rules on the server from the member’s own plans, invites and polls.
 *  Shows nothing when there is nothing to do; never filler. */
export function NextPanel({ limit = 3 }: { limit?: number }) {
  const list = useAsync(() => loadNext(limit), [limit])
  const [gone, setGone] = useState<string[]>([])
  const [menu, setMenu] = useState<string | null>(null)
  const items = (list.data ?? []).filter(i => !gone.includes(i.key))
  if (!items.length) return null
  const hide = async (i: NextItem, hours: number | null) => {
    setMenu(null); setGone(g => [...g, i.key])
    try { await dismissNext(i.key, hours); toast(hours ? 'Snoozed' : 'Hidden') } catch (e) { setGone(g => g.filter(k => k !== i.key)); toast(errMsg(e)) }
  }
  return (
    <section className="nx" aria-labelledby="nx-h">
      <h2 id="nx-h" className="nx-h">What’s next</h2>
      <ul>
        {items.map(i => {
          const Icon = ICON[i.kind] ?? Vote
          const when = i.at ? until(i.at) : ''
          return (
            <li key={i.key} className="nx-item">
              <Link to={i.href} className="nx-link">
                <span className={`nx-ico k-${i.kind}`} aria-hidden><Icon size={18} /></span>
                <span className="grow"><small>{NEXT_VERB[i.kind]}{when ? ` · ${when}` : ''}</small><b>{i.title}</b>{i.context && <small className="t-meta">{i.context}</small>}</span>
                <ChevronRight size={18} aria-hidden />
              </Link>
              <button className="icon-btn sm" aria-label={`Not now: ${i.title}`} aria-expanded={menu === i.key} onClick={() => setMenu(menu === i.key ? null : i.key)}><X size={16} /></button>
              {menu === i.key && (
                <span className="nx-menu" role="group" aria-label="Hide this">
                  <button className="btn sm" onClick={() => void hide(i, 3)}><BellOff size={14} aria-hidden /> Later today</button>
                  <button className="btn sm" onClick={() => void hide(i, 24)}>Tomorrow</button>
                  <button className="btn sm" onClick={() => void hide(i, null)}>Don’t show again</button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
