import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CalendarClock } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { isMissingSchema } from '../../lib/tickets'
import { FINISHED, money, namesFor, when, type Booking, type Names } from '../../lib/booking'
import { StatusChip } from '../../components/bookings/parts'
import { Empty, ErrorState, Spinner, Tabs } from '../../ui'

/** Every booking you are part of: ones you made, and ones for artists you manage. Also where PayFast returns you after paying. */
export default function Bookings() {
  const { uid } = useAuth()
  const [params] = useSearchParams()
  const [tab, setTab] = useState<'mine' | 'received'>('mine')
  const q = useAsync(async () => {
    const { data, error } = await supabase.from('artist_bookings').select('*').order('starts_at', { ascending: false }).limit(100)
    if (error) { if (isMissingSchema(error)) return { rows: [] as Booking[], names: { orgs: {}, people: {} } as Names }; throw error }
    const rows = (data ?? []) as Booking[]
    return { rows, names: await namesFor(rows) }
  }, [uid])
  useEffect(() => { document.title = 'Bookings · VYBE' }, [])

  const orderId = params.get('order')
  const order = useAsync(async () => {
    if (!orderId) return null
    const { data } = await supabase.from('artist_booking_orders').select('id,status,booking_id,total_cents').eq('id', orderId).maybeSingle()
    return data as { id: string; status: string; booking_id: string; total_cents: number } | null
  }, [orderId])
  useEffect(() => {          // PayFast confirms in the background; look again for a minute
    if (!order.data || order.data.status !== 'pending') return
    const t = setTimeout(() => { order.reload(); q.reload() }, 4000)
    return () => clearTimeout(t)
  })

  const mine = q.data?.rows.filter(b => b.client === uid) ?? [], received = q.data?.rows.filter(b => b.client !== uid) ?? []
  const shown = tab === 'mine' ? mine : received
  const live = shown.filter(b => !FINISHED.includes(b.status)), past = shown.filter(b => FINISHED.includes(b.status))
  const label = (b: Booking) => tab === 'mine' ? q.data?.names.orgs[b.artist_org]?.name ?? 'Artist' : q.data?.names.people[b.client]?.display_name || q.data?.names.people[b.client]?.username || 'Client'

  const Item = (b: Booking) => (
    <Link key={b.id} to={`/app/artist-bookings/${b.id}`} className="item link bk-item">
      <div className="row between" style={{ gap: 8, alignItems: 'flex-start' }}><span className="t-name clamp-1">{b.title}</span><StatusChip status={b.status} /></div>
      <div className="t-meta">{label(b)} · {when(b.starts_at)}</div>
      <div className="t-meta">{money(b.fee_cents)}{b.held_cents > 0 ? ` · ${money(b.held_cents + b.held_fee_cents)} held by VYBE` : ''}</div>
    </Link>)

  return (
    <>
      <h1 className="t-title" style={{ marginBottom: 4 }}>Bookings</h1>
      <p className="t-meta" style={{ marginBottom: 12 }}>Protected bookings: signed terms, payment held by VYBE, and a record of the day.</p>
      {orderId && order.data && (
        <p className={`notice ${order.data.status === 'paid' ? 'ok' : order.data.status === 'pending' ? '' : 'err'}`} role="status" style={{ marginBottom: 12 }}>
          {order.data.status === 'paid' ? <>Your payment of {money(order.data.total_cents)} is confirmed. <Link to={`/app/artist-bookings/${order.data.booking_id}`} style={{ textDecoration: 'underline' }}>Open the booking</Link></>
            : order.data.status === 'pending' ? <>Waiting for PayFast to confirm your payment. This usually takes a few seconds. <Link to={`/app/artist-bookings/${order.data.booking_id}`} style={{ textDecoration: 'underline' }}>Open the booking</Link></>
            : <>That payment was not completed ({order.data.status}). You have not been charged for it. <Link to={`/app/artist-bookings/${order.data.booking_id}`} style={{ textDecoration: 'underline' }}>Try again</Link></>}
        </p>)}
      <Tabs value={tab} onChange={setTab} items={[{ id: 'mine', label: `I booked${mine.length ? ` (${mine.length})` : ''}` }, { id: 'received', label: `Booking me${received.length ? ` (${received.length})` : ''}` }]} />
      {q.loading ? <Spinner /> : q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : !shown.length
        ? <Empty title={tab === 'mine' ? 'No bookings yet' : 'No one has booked you yet'}>{tab === 'mine' ? <>Find an artist on <Link to="/app/discover?cat=artists" style={{ textDecoration: 'underline' }}>Discover</Link> and choose Book.</> : 'When someone books an artist page you manage, it appears here.'}</Empty>
        : <>
          {live.length > 0 && <div className="list">{live.map(Item)}</div>}
          {past.length > 0 && <><h2 className="t-section" style={{ margin: '20px 0 4px' }}><CalendarClock size={16} aria-hidden style={{ verticalAlign: '-3px' }} /> Finished</h2><div className="list">{past.map(Item)}</div></>}
        </>}
    </>
  )
}
