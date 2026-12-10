import { useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { eventText, money, namesFor, nextStep, rpc, when, type Allocation, type AuditEvent, type Booking, type Party, type Signature, type Terms } from '../../lib/booking'
import { Contract } from '../../components/bookings/Contract'
import { Payments } from '../../components/bookings/Payments'
import { Service } from '../../components/bookings/Service'
import { DisputePanel } from '../../components/bookings/DisputePanel'
import { Section, StatusChip } from '../../components/bookings/parts'
import { Empty, ErrorState, Spinner } from '../../ui'

/** One booking: its terms, money, the day itself, any dispute, and a plain timeline of everything that happened. */
export default function BookingDetail() {
  const { id } = useParams()
  const { uid } = useAuth()
  const nav = useNavigate()
  const q = useAsync(async () => {
    await rpc('refresh_booking', { p_booking: id }).catch(() => null)         // apply any deadline that has passed before showing anything
    const { data: b, error } = await supabase.from('artist_bookings').select('*').eq('id', id!).maybeSingle()
    if (error) throw error
    if (!b) return null
    const [t, s, a, e, p] = await Promise.all([
      supabase.from('booking_terms').select('booking_id,version,proposed_by,body,sha256,created_at').eq('booking_id', id!).order('version'),
      supabase.from('booking_signatures').select('booking_id,version,role,signer,terms_sha256,signed_at').eq('booking_id', id!),
      supabase.from('booking_payment_allocations').select('*').eq('booking_id', id!).order('kind'),
      supabase.from('booking_audit_events').select('id,kind,detail,created_at').eq('booking_id', id!).order('id'),
      rpc<Party | null>('booking_party', { p_booking: id }).catch(() => null),
    ])
    const booking = b as Booking
    return { b: booking, terms: (t.data ?? []) as Terms[], sigs: (s.data ?? []) as Signature[], allocs: (a.data ?? []) as Allocation[], events: (e.data ?? []) as AuditEvent[], party: (p ?? (booking.client === uid ? 'client' : 'artist')) as Party, names: await namesFor([booking]) }
  }, [id, uid])
  useEffect(() => { document.title = q.data ? `${q.data.b.title} · VYBE` : 'Booking · VYBE' }, [q.data])
  useEffect(() => {            // PayFast confirms in the background: look again shortly after a payment started
    const last = q.data?.events.at(-1)
    if (!q.data || last?.kind !== 'payment_started' || Date.now() - Date.parse(last.created_at) > 15 * 60_000) return
    const t = setTimeout(q.reload, 6000)
    return () => clearTimeout(t)
  })

  if (q.loading && !q.data) return <Spinner />
  if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />
  if (!q.data) return <Empty title="Booking not found">It may not be yours, or the link is wrong.</Empty>
  const { b, terms, sigs, allocs, events, party, names } = q.data
  const artist = names.orgs[b.artist_org], client = names.people[b.client]
  const step = nextStep(b, party, allocs, sigs.some(s => s.version === b.version && s.role === party))
  const fee = Math.round(b.fee_cents * b.buyer_fee_bps / 10000)

  return (
    <>
      <header className="row" style={{ alignItems: 'center', marginBottom: 8 }}>
        <button className="icon-btn" aria-label="Back" onClick={() => nav('/app/artist-bookings')}><ArrowLeft size={22} /></button>
        <h1 className="t-title grow clamp-2">{b.title}</h1>
      </header>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}><StatusChip status={b.status} /><span className="t-meta">{when(b.starts_at)}{b.venue ? ` · ${b.venue}` : ''}</span></div>
      <p className="t-meta" style={{ marginBottom: 12 }}>
        {artist ? <Link to={`/app/pages/${artist.slug}`} style={{ textDecoration: 'underline' }}>{artist.name}</Link> : 'Artist'} · booked by {client ? <Link to={`/app/u/${client.username}`} style={{ textDecoration: 'underline' }}>{client.display_name || client.username}</Link> : 'a client'} · {money(b.fee_cents)} + {money(fee)} booking fee
      </p>
      {step && <div className="notice bk-next" role="status"><b>{step.title}</b><span className="t-meta" style={{ display: 'block' }}>{step.detail}</span></div>}
      <Contract b={b} party={party} terms={terms} sigs={sigs} names={names} onChange={q.reload} />
      <Payments b={b} party={party} allocs={allocs} onChange={q.reload} />
      <Service b={b} party={party} onChange={q.reload} />
      <DisputePanel b={b} party={party} onChange={q.reload} />
      <Section id="bk-tl" title="Timeline">
        <ol className="bk-timeline" aria-label="What happened">
          {[...events].reverse().map(e => <li key={e.id}><span>{eventText(e.kind)}</span><span className="t-meta">{when(e.created_at)}</span></li>)}
        </ol>
      </Section>
    </>
  )
}
