import { Suspense, lazy, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  BarChart3, Check, Radio, ChevronRight, CircleDollarSign, DoorOpen, Eye, ImagePlus, Megaphone, Pencil, ScanLine, Settings2, Share2, Sparkles,
  Ticket, UserPlus, UsersRound,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { loadTicketTypes, money } from '../../lib/tickets'
import { admissionDashboard } from '../../lib/admission'
import { countdown, launchSteps, nextStep, salesByDay, type Step, type StepId } from '../../lib/eventConsole'
import type { EventRow } from '../../lib/types'
import { LineupSection, ShareToFeed, TicketsSection } from '../EventExtras'
import { SalesReviewPanel } from '../tickets/SalesReview'
import { DoorSetupPanel } from '../tickets/DoorSetup'
import { OrganiserTools } from '../tickets/OrganiserTools'
import { ComplaintsSection, ReviewsSection } from '../tickets/EventFeedback'
import { RefundQueue } from '../RefundQueue'
import { EventRecapLink } from '../EventRecap'
import MeetingPointsEditor from '../livemap/MeetingPointsEditor'
import '../../console.css'

const BroadcastTab = lazy(() => import('../broadcast/EventBroadcasts').then(m => ({ default: m.BroadcastTab })))

export type ConsoleTab = 'overview' | 'tickets' | 'door' | 'promote' | 'audience' | 'broadcast' | 'settings'
const TABS: { id: ConsoleTab; label: string; icon: typeof Ticket }[] = [
  { id: 'overview', label: 'Overview', icon: BarChart3 }, { id: 'tickets', label: 'Tickets', icon: Ticket }, { id: 'door', label: 'Door', icon: DoorOpen },
  { id: 'promote', label: 'Promote', icon: Megaphone }, { id: 'audience', label: 'Audience', icon: UsersRound },
  { id: 'broadcast', label: 'Broadcast', icon: Radio }, { id: 'settings', label: 'Settings', icon: Settings2 },
]

export interface ConsoleActions {
  look: () => void; edit: () => void; invite: () => void; who: () => void; share: () => void; preview: () => void
  publish: () => void; cancel: () => void; del: () => void
}

/**
 * The organiser's console on their own event page: the state of the event at a glance (real tickets sold, ticket sales,
 * RSVPs, door check-ins), what to do next, and every tool grouped by job instead of one long page: Tickets (types, design,
 * VYBE's sales review), Door (entry, gates, seats, scanner team), Promote (share, promoter links, exports, telling holders
 * about a change), Audience (who's going, reviews, complaints, refunds) and Settings. "See it as guests do" shows the public
 * page. Everything here was already the organiser's to use; the server still checks each action (can_manage_event, RLS).
 */
export function EventConsole({ e, isHost, going, interested, busy, act, tab, setTab, planning }: {
  /** Planning together, shown to the organiser on the overview. */
  planning?: React.ReactNode
  e: EventRow; isHost: boolean; going: number; interested: number; busy: boolean; act: ConsoleActions
  tab: ConsoleTab; setTab: (t: ConsoleTab) => void
}) {
  const types = useAsync(() => loadTicketTypes(e.id), [e.id])
  const sales = useAsync(async () => {
    const { data, error } = await supabase.from('orders').select('subtotal_cents,created_at,status').eq('event_id', e.id).eq('status', 'paid')
    if (error) return null
    return (data ?? []) as { subtotal_cents: number; created_at: string }[]
  }, [e.id])
  const door = useAsync(() => admissionDashboard(e.id).catch(() => null), [e.id])
  const lineup = useAsync(async () => { const { count } = await supabase.from('event_lineup').select('id', { count: 'exact', head: true }).eq('event_id', e.id); return count ?? 0 }, [e.id])

  const list = types.data ?? []
  const capacity = list.reduce((a, t) => a + t.quantity_total * t.group_size, 0)
  const sold = list.reduce((a, t) => a + (t.quantity_total - t.left) * t.group_size, 0)
  const revenue = (sales.data ?? []).reduce((a, o) => a + Number(o.subtotal_cents), 0)
  const days = salesByDay(sales.data ?? [])
  const peak = Math.max(1, ...days)
  const steps = launchSteps({
    status: e.status, cover: Boolean(e.cover_path || e.hero_video_path), description: Boolean(e.description?.trim()), ticketTypes: list.length,
    paidTypes: list.filter(t => t.price_cents > 0).length, salesReview: e.sales_review, externalTickets: Boolean(e.ticket_url), lineup: lineup.data ?? 0,
  })
  const next = types.loading ? null : nextStep(steps)
  const doneCount = steps.filter(s => s.done).length
  const when = countdown(e.starts_at, e.ends_at)
  const status = e.status === 'draft' ? 'Draft' : e.status === 'cancelled' ? 'Cancelled' : e.status === 'postponed' ? 'Postponed' : when === 'Ended' ? 'Ended' : 'Live'

  const go = (id: StepId) => {
    if (id === 'look') act.look()
    else if (id === 'story') { if (isHost) act.edit(); else setTab('settings') }
    else if (id === 'publish') act.publish()
    else if (id === 'lineup') document.getElementById('ec-lineup')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    else setTab('tickets')
  }
  const live = e.status !== 'cancelled' && e.status !== 'draft'

  return (
    <section className="ec" aria-labelledby="ec-h">
      <div className="ec-head">
        <div className="grow">
          <h2 id="ec-h">Organiser console</h2>
          <p><span className={`ec-pill ${status.toLowerCase()}`}>{status}</span><span className="ec-when">{when}</span></p>
        </div>
        <button className="btn sm" onClick={act.preview}><Eye size={16} aria-hidden /> See it as guests do</button>
      </div>

      <div className="ec-stats" role="list" aria-label="Your event in numbers">
        <Stat icon={<Ticket size={18} aria-hidden />} label="Tickets sold" value={types.loading ? '…' : list.length ? <>{sold}<small> / {capacity}</small></> : '—'}
          bar={capacity ? sold / capacity : undefined} note={list.length ? `${Math.max(0, capacity - sold)} left` : 'No ticket types yet'} />
        <Stat icon={<CircleDollarSign size={18} aria-hidden />} label="Ticket sales" value={sales.loading ? '…' : sales.data ? money(revenue) : '—'}
          note={sales.data ? `${sales.data.length} paid ${sales.data.length === 1 ? 'order' : 'orders'}` : 'Not available'} />
        <Stat icon={<UsersRound size={18} aria-hidden />} label="Going" value={going} note={`${interested} interested`} onClick={act.who} />
        <Stat icon={<ScanLine size={18} aria-hidden />} label="Checked in" value={door.data ? <>{door.data.admitted}<small> / {door.data.issued}</small></> : '—'}
          note={door.data ? `${door.data.inside_now} inside now` : 'Opens with the door scanner'} />
      </div>

      {sales.data && (
        <figure className="ec-chart">
          <figcaption><b>Ticket sales, last 14 days</b><span>{money(days.reduce((a, b) => a + b, 0))}</span></figcaption>
          <div className="ec-spark" role="img" aria-label={`Ticket sales per day over the last 14 days: ${days.map(d => money(d)).join(', ')}`}>
            {days.map((d, i) => <i key={i} style={{ height: `${Math.max(4, (d / peak) * 100)}%` }} className={d ? 'on' : ''} />)}
          </div>
        </figure>
      )}

      <div className="ec-tabs" role="tablist" aria-label="Organiser tools">
        {TABS.map(t => (
          <button key={t.id} role="tab" id={`ec-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="ec-panel" className="ec-tab" onClick={() => setTab(t.id)}>
            <t.icon size={18} aria-hidden /> {t.label}
          </button>
        ))}
      </div>

      <div className="ec-body" role="tabpanel" id="ec-panel" aria-labelledby={`ec-tab-${tab}`}>
        {tab === 'overview' && <>
          {next && (
            <div className="ec-next">
              <Sparkles size={20} aria-hidden />
              <div className="grow"><span className="t-meta">Next best step</span><b>{next.title}</b><p>{next.detail}</p></div>
              <button className="btn primary sm" disabled={busy} onClick={() => go(next.id)}>{next.action}</button>
            </div>
          )}
          <h3 className="ec-sub">Ready for the doors <span>{doneCount} of {steps.length}</span></h3>
          <ol className="ec-steps">{steps.map(s => <StepRow key={s.id} s={s} onGo={() => go(s.id)} busy={busy} />)}</ol>
          {planning}
          <h3 className="ec-sub">Quick actions</h3>
          <div className="ec-grid">
            <Link className="btn" to={`/app/scan/${e.id}`}><ScanLine size={18} aria-hidden /> Scan tickets</Link>
            <button className="btn" onClick={act.share}><Share2 size={18} aria-hidden /> Share link</button>
            {isHost && live && <button className="btn" onClick={act.invite}><UserPlus size={18} aria-hidden /> Invite friends</button>}
            <button className="btn" onClick={act.look}><ImagePlus size={18} aria-hidden /> Cover &amp; video</button>
            {isHost && <button className="btn" onClick={act.edit}><Pencil size={18} aria-hidden /> Edit details</button>}
            <button className="btn" onClick={() => setTab('tickets')}><Ticket size={18} aria-hidden /> Tickets</button>
          </div>
          <div id="ec-lineup"><LineupSection eventId={e.id} manage /></div>
        </>}

        {tab === 'tickets' && <>
          {e.status === 'draft' ? <p className="notice">Publish the plan to put tickets on sale. You can set them up now.</p> : null}
          {e.status !== 'cancelled' && <TicketsSection e={e} manage />}
          {live && <SalesReviewPanel eventId={e.id} />}
        </>}

        {tab === 'door' && <div className="ec-door">
          <div className="ec-grid">
            <Link className="btn primary" to={`/app/scan/${e.id}`}><ScanLine size={18} aria-hidden /> Open the door scanner</Link>
            <Link className="btn" to={`/app/scans/${e.id}`}><Eye size={18} aria-hidden /> Scan history</Link>
          </div>
          {live ? <DoorSetupPanel eventId={e.id} /> : <p className="t-meta">Door setup opens once the plan is published.</p>}
        </div>}

        {tab === 'promote' && <>
          <div className="ec-grid">
            <button className="btn" onClick={act.share}><Share2 size={18} aria-hidden /> Share link</button>
            <ShareToFeed e={e} />
            {isHost && live && <button className="btn" onClick={act.invite}><UserPlus size={18} aria-hidden /> Invite friends</button>}
            <EventRecapLink eventId={e.id} canManage />
          </div>
          {live ? <OrganiserTools eventId={e.id} title={e.title} /> : <p className="t-meta">Promoter links and exports open once the plan is published.</p>}
        </>}

        {tab === 'audience' && <>
          <button className="ec-row" onClick={act.who} aria-haspopup="dialog">
            <UsersRound size={22} aria-hidden />
            <span className="grow"><span className="t-meta">Who’s going</span><b>{going} going{interested ? ` · ${interested} interested` : ''}</b></span>
            <ChevronRight size={20} aria-hidden />
          </button>
          {e.status !== 'draft' && <ReviewsSection eventId={e.id} manage />}
          {e.status !== 'draft' && <ComplaintsSection eventId={e.id} manage holder={false} />}
          <section aria-labelledby="rq-h" style={{ marginBottom: 20 }}><h2 id="rq-h" className="t-section">Refund requests</h2><RefundQueue eventId={e.id} /></section>
        </>}

        {tab === 'broadcast' && (e.status === 'cancelled' ? <p className="t-meta">This event was cancelled.</p>
          : <Suspense fallback={<p className="t-meta">Loading…</p>}><BroadcastTab eventId={e.id} /></Suspense>)}

        {tab === 'settings' && <div className="ec-settings">
          {e.status === 'draft' && <div className="ec-row static"><span className="grow"><b>Draft</b><span className="t-meta">Only you and your editors can see it.</span></span><button className="btn primary sm" disabled={busy} onClick={act.publish}>Publish</button></div>}
          <div className="ec-grid">
            {isHost && <button className="btn" onClick={act.edit}><Pencil size={18} aria-hidden /> Edit details</button>}
            <button className="btn" onClick={act.look}><ImagePlus size={18} aria-hidden /> Cover &amp; video</button>
          </div>
          {!isHost && <p className="t-meta">Details, cancelling and deleting are the host’s.</p>}
          {e.format !== 'online' && <MeetingPointsEditor eventId={e.id} />}
          {isHost && <div className="ec-danger">
            <h3 className="ec-sub">Careful</h3>
            {e.status !== 'cancelled' && <div className="ec-row static"><span className="grow"><b>Cancel this plan</b><span className="t-meta">Everyone going is told. Paid orders are refunded in full, service fees included.</span></span><button className="btn sm danger" onClick={act.cancel}>Cancel this plan</button></div>}
            <div className="ec-row static"><span className="grow"><b>Delete</b><span className="t-meta">Removes the plan for good.</span></span><button className="btn sm ghost danger" onClick={act.del}>Delete</button></div>
          </div>}
        </div>}
      </div>
    </section>
  )
}

function Stat({ icon, label, value, note, bar, onClick }: { icon: ReactNode; label: string; value: ReactNode; note: string; bar?: number; onClick?: () => void }) {
  const inner = <>
    <span className="ec-stat-k">{icon}{label}</span>
    <b className="ec-stat-v">{value}</b>
    {bar != null && <span className="ec-bar" aria-hidden><i style={{ width: `${Math.round(Math.min(1, bar) * 100)}%` }} /></span>}
    <span className="ec-stat-n">{note}</span>
  </>
  return onClick
    ? <button role="listitem" className="ec-stat link" onClick={onClick} aria-haspopup="dialog">{inner}</button>
    : <div role="listitem" className="ec-stat">{inner}</div>
}

function StepRow({ s, onGo, busy }: { s: Step; onGo: () => void; busy: boolean }) {
  return (
    <li className={`ec-step${s.done ? ' done' : ''}`}>
      <span className="ec-tick" aria-hidden>{s.done ? <Check size={14} /> : null}</span>
      <span className="grow"><b>{s.title}{s.optional && !s.done ? <span className="t-meta"> · optional</span> : null}</b><span className="t-meta">{s.detail}</span></span>
      <span className="sr-only">{s.done ? 'Done' : 'To do'}</span>
      {!s.done && <button className="btn sm" disabled={busy} onClick={onGo}>{s.action}</button>}
    </li>
  )
}
