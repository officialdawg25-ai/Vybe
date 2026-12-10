import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { HELD_LABEL, POLICY_TEXT, feePercent, money, priceBreakdown, rpc, type Eligibility } from '../../lib/booking'
import { HeldNote, Row, Section } from '../../components/bookings/parts'
import { Empty, ErrorState, Field, Spinner, errMsg } from '../../ui'

/** Ask an artist for a protected booking: what, where, when and for how much. The artist sees exactly these terms and must sign them before anything is paid. */
export default function BookingRequest() {
  const { slug } = useParams()
  const nav = useNavigate()
  const data = useAsync(async () => {
    const { data: org, error } = await supabase.from('organizations').select('id,name,slug').ilike('slug', slug!).maybeSingle()
    if (error) throw error
    if (!org) return null
    const el = await rpc<Eligibility>('booking_status', { p_org: org.id })
    return { org: org as { id: string; name: string; slug: string }, el }
  }, [slug])
  const [title, setTitle] = useState(''), [venue, setVenue] = useState(''), [start, setStart] = useState(''), [hours, setHours] = useState('3'), [fee, setFee] = useState(''), [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false), [err, setErr] = useState('')
  useEffect(() => { document.title = 'Book an artist · VYBE' }, [])

  const el = data.data?.el
  const cents = Math.round(parseFloat(fee.replace(',', '.')) * 100)
  const valid = Number.isFinite(cents) && cents >= 10000
  const pb = useMemo(() => (valid && el ? priceBreakdown(cents, el.buyer_fee_bps, el.deposit_bps ?? 3333) : null), [valid, cents, el])
  const minFee = el?.min_fee_cents ?? 0
  const startMs = start ? Date.parse(start) : NaN
  const lead = el?.lead_time_days ?? 0
  const startOk = Number.isFinite(startMs) && startMs >= Date.now() + lead * 86400_000
  const ready = title.trim().length >= 3 && startOk && Number(hours) >= 0.5 && Number(hours) <= 24 && valid && cents >= minFee

  if (data.loading) return <Spinner />
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />
  if (!data.data) return <Empty title="Page not found">It may have been removed or the link is wrong.</Empty>
  const { org } = data.data

  const send = async () => {
    if (!ready || busy || !el) return
    setBusy(true); setErr('')
    try {
      const ends = new Date(startMs + Number(hours) * 3600_000).toISOString()
      const id = await rpc<string>('create_booking', { p_org: org.id, p_title: title.trim(), p_venue: venue.trim(), p_starts: new Date(startMs).toISOString(), p_ends: ends, p_fee_cents: cents, p_notes: notes.trim() })
      nav(`/app/artist-bookings/${id}`)
    } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }

  return (
    <>
      <header className="row" style={{ alignItems: 'center', marginBottom: 12 }}>
        <button className="icon-btn" aria-label="Back" onClick={() => nav(-1)}><ArrowLeft size={22} /></button>
        <h1 className="t-title">Book {org.name}</h1>
      </header>
      {el?.cta !== 'book' ? (
        <Empty title="Protected booking isn’t available for this page">
          {el?.cta === 'complete_setup' || el?.cta === 'verify_identity'
            ? <>Finish setting up protected bookings for this page in the <Link to={`/org/${org.slug}?tab=bookings`} style={{ textDecoration: 'underline' }}>organisation dashboard</Link>.</>
            : 'This page is not taking protected bookings right now. You can still message them.'}
        </Empty>
      ) : (
        <>
          <p className="t-support" style={{ marginBottom: 12 }}>Nothing is charged now. The artist reviews your request and both of you sign the same written terms. Only then is a deposit due, and it is held until the service is confirmed.</p>
          <Section id="bk-what" title="The booking">
            {el.services.length > 0 && <p className="t-meta" style={{ marginBottom: 8 }}>Offers: {el.services.join(' · ')}</p>}
            <Field id="bk-title" label="What are you booking them for?" hint="For example: Wedding reception DJ set"><input id="bk-title" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></Field>
            <Field id="bk-venue" label="Venue (optional)"><input id="bk-venue" className="input" maxLength={200} value={venue} onChange={e => setVenue(e.target.value)} /></Field>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <div className="grow" style={{ minWidth: 200 }}><Field id="bk-start" label="Starts" hint={`At least ${lead} days from now`}><input id="bk-start" className="input" type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></Field></div>
              <div style={{ width: 120 }}><Field id="bk-hours" label="Hours"><input id="bk-hours" className="input" inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} /></Field></div>
            </div>
            {start && !startOk && <p className="error" role="alert">This artist needs at least {lead} days’ notice.</p>}
            <Field id="bk-notes" label="Anything the artist should know (optional)"><textarea id="bk-notes" className="input" rows={3} maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
          </Section>
          <Section id="bk-price" title="Price">
            <Field id="bk-fee" label="Fee you agree to pay the artist (R)" hint={minFee ? `This artist’s minimum is ${money(minFee)}.` : 'The artist can accept or send changes.'}><input id="bk-fee" className="input" inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} /></Field>
            {pb && el && (
              <div className="bk-box" aria-live="polite">
                <Row k="Artist’s fee" v={money(cents)} />
                <Row k={`VYBE booking fee (${feePercent(el.buyer_fee_bps)}, paid by you)`} v={money(pb.fee)} />
                <Row strong k="Total you pay" v={money(pb.total)} />
                {pb.balance > 0 && <>
                  <Row k={`Deposit when both have signed (${feePercent(el.deposit_bps ?? 3333)} of the fee, plus its share of the booking fee)`} v={money(pb.depositTotal)} />
                  <Row k="Balance, due before the date" v={money(pb.balanceTotal)} />
                </>}
                <p className="t-meta" style={{ marginTop: 6 }}>The artist’s fee is not reduced by the booking fee. Amounts are finalised by VYBE when you send the request.</p>
              </div>)}
            <p className="t-meta" style={{ marginTop: 10 }}>{el.cancellation_policy ? POLICY_TEXT[el.cancellation_policy] : ''} If the artist cancels, you always get everything back, booking fee included.</p>
          </Section>
          <HeldNote />
          {err && <p className="error" role="alert">{err}</p>}
          <button className="btn primary" style={{ width: '100%', marginTop: 12 }} disabled={!ready || busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send booking request'}</button>
          <p className="t-meta" style={{ marginTop: 8 }}>{HELD_LABEL} until the service is confirmed. You can withdraw the request any time before both of you sign.</p>
        </>)}
    </>
  )
}
