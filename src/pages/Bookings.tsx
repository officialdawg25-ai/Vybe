import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { STATUS_LABEL, fmtWhen, myBookings, type BookingView } from '../lib/bookings'
import { money } from '../lib/tickets'
import { Avatar, Empty, ErrorState, Spinner, Tabs } from '../ui'

type Tab = 'mine' | 'requests'
const OPEN = new Set(['requested', 'awaiting_payment', 'confirmed', 'disputed'])

/** VYBE CONNECT: bookings you made, and (for creators) bookings made with you. */
export default function Bookings() {
  const { uid } = useAuth()
  const list = useAsync(() => myBookings(), [])
  const [tab, setTab] = useState<Tab>('mine')
  useEffect(() => { document.title = 'Bookings · VYBE' }, [])
  useEffect(() => { if (list.data && !list.data.some(b => b.client === uid) && list.data.some(b => b.creator === uid)) setTab('requests') }, [list.data, uid])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  const rows = list.data!.filter(b => (tab === 'mine' ? b.creator !== uid : b.creator === uid)) // "I booked" includes bookings friends asked me to share
  const open = rows.filter(b => OPEN.has(b.status)), past = rows.filter(b => !OPEN.has(b.status))
  return (
    <div className="stack" style={{ gap: 16 }}>
      <h1 className="t-title">Bookings</h1>
      <Tabs value={tab} onChange={setTab} items={[{ id: 'mine', label: 'I booked' }, { id: 'requests', label: 'Booked with me' }]} />
      {rows.length === 0 ? (tab === 'mine'
        ? <Empty title="No bookings yet">Find a creator on <Link to="/app/industry">Industry</Link> or Discover and tap Book on their profile.</Empty>
        : <Empty title="No bookings with you yet">Turn on “Bookings” in <Link to="/app/hq?tab=bookings">Creator HQ</Link> and add what you offer.</Empty>) : <>
        {open.length > 0 && <List title="Open" rows={open} tab={tab} />}
        {past.length > 0 && <List title="Past" rows={past} tab={tab} />}
      </>}
    </div>
  )
}

function List({ title, rows, tab }: { title: string; rows: BookingView[]; tab: Tab }) {
  return (
    <section className="stack" style={{ gap: 8 }} aria-label={title}>
      <h2 className="t-section">{title}</h2>
      <ul className="list">{rows.map(b => {
        const who = tab === 'mine' ? b.creatorP : b.clientP
        return (
          <li key={b.id} className="item">
            <Link to={`/app/bookings/${b.id}`} className="row" style={{ gap: 10 }}>
              <Avatar path={who?.avatar_path} name={who?.display_name ?? 'Member'} />
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="t-name clamp-1" style={{ display: 'block' }}>{b.title} · {who?.display_name ?? 'Member'}</span>
                <span className="t-meta clamp-1" style={{ display: 'block' }}>{fmtWhen(b.starts_at, b.duration_minutes)}</span>
                <span className={`t-meta bk-st bk-${b.status}`}>{STATUS_LABEL[b.status]}{b.price_cents != null ? ` · ${money(b.price_cents)}` : ''}</span>
              </span>
            </Link>
          </li>)
      })}</ul>
    </section>
  )
}
