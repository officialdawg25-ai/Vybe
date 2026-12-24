import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarClock, Radio, Share2, Ticket } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import { cancelStage, fmtStageWhen, myStreams, passTotals, type Stage as Stream } from '../../lib/stage'
import { myCommercialTerms, pct } from '../../lib/commercial'
import { money } from '../../lib/tickets'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { GoLiveSheet } from '../LiveSheets'
import { ErrorState, Spinner, errMsg, toast } from '../../ui'
import { Empty, Panel, Stats, Tile, shareLink } from './parts'

const ACCESS = { open: 'Free', ticket: 'Plan ticket holders', paid: 'Paid passes' } as const

/** Creator HQ → Stage: the same three ways to go live as the Go live button, and everything they create. */
export function Stage() {
  const { uid } = useAuth()
  const d = useAsync(async () => {
    const [streams, terms] = await Promise.all([myStreams(uid!), myCommercialTerms()])
    const passes = await passTotals(streams.filter(s => s.access === 'paid').map(s => s.id)).catch(() => [])
    return { streams, terms, passes }
  }, [uid])
  const [sheet, setSheet] = useState<null | 'now' | 'schedule' | 'paid'>(null)
  const [busy, submit] = useSubmit()
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { streams, terms, passes } = d.data!
  const rate = terms.rates.stage_ticket
  const sold = passes.filter(p => p.status === 'active')
  const open = streams.filter(s => s.status === 'live' || s.status === 'scheduled')
  const past = streams.filter(s => s.status === 'ended' || s.status === 'cancelled')
  const cancel = (s: Stream) => submit(async () => {
    if (!window.confirm(`Cancel “${s.title}”?${s.access === 'paid' ? ' Every pass is refunded.' : ''}`)) return
    try { await cancelStage(s.id); toast('Cancelled'); d.reload() } catch (e) { toast(errMsg(e)) }
  })
  const row = (s: Stream) => {
    const mine = sold.filter(p => p.stream_id === s.id)
    const to = s.access === 'paid' ? `/app/stage/${s.id}` : s.status === 'ended' || s.status === 'cancelled' ? `/app/live/${s.id}` : `/app/live/${s.id}/host`
    return (
      <li key={s.id} className="hq-row">
        <Link to={to} className="hq-row-main">
          <span className="t-name clamp-1">{s.title}</span>
          <span className="t-meta">{fmtStageWhen(s)} · {s.access === 'paid' ? `Pass ${money(s.price_cents ?? 0)}` : ACCESS[s.access]} · {s.visibility === 'public' ? 'Everyone' : 'Friends'}{s.access === 'paid' && mine.length ? ` · ${mine.length} sold` : ''}</span>
        </Link>
        <span className={`hq-pill${s.status === 'live' ? ' live' : s.status === 'scheduled' ? ' ok' : ''}`}>{s.status === 'live' ? 'Live' : s.status === 'scheduled' ? 'Coming up' : s.status === 'ended' ? 'Ended' : 'Cancelled'}</span>
        {(s.status === 'scheduled' || s.status === 'live') && <button type="button" className="icon-btn" aria-label={`Share ${s.title}`} onClick={() => void shareLink(s.title, `${PUBLIC_ORIGIN}${s.access === 'paid' ? `/app/stage/${s.id}` : `/app/live/${s.id}`}`)}><Share2 size={16} /></button>}
        {s.status === 'scheduled' && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => cancel(s)}>Cancel</button>}
      </li>
    )
  }
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-tiles" role="group" aria-label="Start a stream">
        <Tile icon={Radio} title="Go live now" sub="Start broadcasting straight away" onClick={() => setSheet('now')} />
        <Tile icon={CalendarClock} title="Schedule a stream" sub="Free, with a link to share" onClick={() => setSheet('schedule')} />
        <Tile icon={Ticket} title="Sell passes" sub="A paid live on VYBE STAGE" onClick={() => setSheet('paid')} />
      </div>
      <Stats items={[
        { label: 'Coming up', value: open.length }, { label: 'Past', value: past.filter(s => s.status === 'ended').length },
        { label: 'Passes sold', value: sold.length }, { label: 'Your share', value: money(sold.reduce((n, p) => n + p.host_net_cents, 0)) },
      ]} />
      <p className="t-meta">On paid stages you keep {rate == null ? 'your share' : pct(10000 - rate)} of each pass after VYBE’s {pct(rate)} commission on your plan, paid out from Earnings after the stage. If you cancel or never go live, every pass is refunded.</p>
      <Panel id="cs-up" title="Your stages" sub="Everything you’ve set up here or from Go live">
        {open.length ? <ul className="hq-rows">{open.map(row)}</ul> : <Empty icon={Radio} title="Nothing coming up">Schedule a stream or sell passes, and it shows here.</Empty>}
      </Panel>
      {past.length > 0 && <Panel id="cs-past" title="Past"><ul className="hq-rows">{past.map(row)}</ul></Panel>}
      {sheet && <GoLiveSheet surface="stage" initial={sheet} onClose={() => { setSheet(null); d.reload() }} />}
    </div>
  )
}
