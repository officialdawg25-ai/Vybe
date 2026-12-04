import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { STATUS_LABEL, cancelBooking, completeBooking, fmtWhen, getBooking, payForBooking, reportIssue, respond, type BookingView } from '../lib/bookings'
import { centsFromRand, pct } from '../lib/commercial'
import { money, newIdempotencyKey, submitCheckout, type Provider } from '../lib/tickets'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** One booking, for the client and the creator. Every action is a database function; payment is confirmed only by the
 *  payment provider's verified notification, so coming back from checkout shows "confirming" until the server says so. */
export default function BookingPage() {
  const { id } = useParams()
  const { uid } = useAuth()
  const [params] = useSearchParams()
  const d = useAsync(() => getBooking(id!), [id])
  const returned = params.get('order') && !params.get('cancelled')
  // After checkout the provider's notification may take a few seconds: look again a few times, never assume success.
  const [checks, setChecks] = useState(0)
  useEffect(() => {
    if (!returned || !d.data || d.data.status !== 'awaiting_payment' || checks >= 15) return
    const t = window.setTimeout(() => { setChecks(n => n + 1); d.reload() }, 4000)
    return () => window.clearTimeout(t)
  }, [returned, d.data, d.reload, checks])
  useEffect(() => { if (d.data) document.title = `${d.data.title} · Bookings · VYBE` }, [d.data])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <Empty title="Booking not found" />
  const b = d.data, isCreator = b.creator === uid, other = isCreator ? b.clientP : b.creatorP
  return (
    <div className="stack bk" style={{ gap: 16 }}>
      <Link to="/app/bookings" className="t-meta">← All bookings</Link>
      <header className="stack" style={{ gap: 4 }}>
        <span className={`t-meta bk-st bk-${b.status}`}>{STATUS_LABEL[b.status]}</span>
        <h1 className="t-title">{b.title}</h1>
        <span className="t-support">{fmtWhen(b.starts_at, b.duration_minutes)}{b.location ? ` · ${b.location}` : ''}</span>
      </header>
      {other && <Link to={`/app/u/${other.username}${isCreator ? '' : '?tab=work'}`} className="row card" style={{ gap: 10 }}>
        <Avatar path={other.avatar_path} name={other.display_name} /><span className="grow"><span className="t-meta" style={{ display: 'block' }}>{isCreator ? 'Booked by' : 'Creator'}</span><span className="t-name">{other.display_name}</span></span>
      </Link>}
      <section className="card stack" style={{ gap: 6 }} aria-label="Request">
        <span className="t-name">Request</span>
        <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{b.message}</p>
        {b.creator_note && <><span className="t-name" style={{ marginTop: 8 }}>Note from the creator</span><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{b.creator_note}</p></>}
      </section>
      {b.price_cents != null && b.status !== 'requested' && <Price b={b} isCreator={isCreator} />}
      {returned && b.status === 'awaiting_payment' && <p className="notice" role="status">{checks < 15 ? 'Confirming your payment with the provider… This page updates when it is confirmed.' : 'The payment hasn’t been confirmed yet. If you were charged, it will show here once the provider confirms it; you can also refresh later.'}</p>}
      {params.get('cancelled') && b.status === 'awaiting_payment' && <p className="notice">Payment was cancelled. You can try again.</p>}
      <Status b={b} isCreator={isCreator} />
      <Actions b={b} isCreator={isCreator} reload={d.reload} />
    </div>
  )
}

function Price({ b, isCreator }: { b: BookingView; isCreator: boolean }) {
  return (
    <section className="card stack" style={{ gap: 6 }} aria-label="Price">
      <div className="row"><span className="grow">{isCreator ? 'Client pays' : 'You pay'}</span><strong>{money(b.price_cents!)}</strong></div>
      {isCreator && b.creator_net_cents != null && <>
        <div className="row t-meta"><span className="grow">VYBE commission ({pct(b.commission_bps)}{b.commission_vat_cents ? `, incl. VAT ${money(b.commission_vat_cents)}` : ''})</span><span>−{money(b.commission_cents ?? 0)}</span></div>
        <div className="row"><span className="grow">You receive</span><strong>{money(b.creator_net_cents)}</strong></div>
      </>}
      {!isCreator && <span className="t-meta">No booking fee is added. VYBE’s commission comes out of the creator’s share.</span>}
    </section>
  )
}

function Status({ b, isCreator }: { b: BookingView; isCreator: boolean }) {
  const text = b.status === 'confirmed' ? (isCreator ? 'Paid. The money is held by VYBE and released to you after the booking, once the client confirms or the hold period passes.' : 'Paid and confirmed. After the booking, confirm it happened, or report a problem if it didn’t.')
    : b.status === 'completed' ? (isCreator ? 'Completed. The payment counts towards your available balance in Earnings.' : 'Completed. Thank you!')
    : b.status === 'disputed' ? `A problem was reported: “${b.issue_note}”. The creator’s payment is on hold while VYBE reviews it.`
    : b.status === 'cancelled' ? `Cancelled${b.cancel_reason ? `: “${b.cancel_reason}”` : ''}.${b.refund_due_cents > 0 ? (b.refunded_at ? ` ${money(b.refund_due_cents)} was refunded.` : ` A refund of ${money(b.refund_due_cents)} is being processed.`) : ''}`
    : b.status === 'declined' ? 'The creator declined this request.' : null
  return text ? <p className="notice">{text}</p> : null
}

function Actions({ b, isCreator, reload }: { b: BookingView; isCreator: boolean; reload: () => void }) {
  const [busy, submit] = useSubmit()
  const [price, setPrice] = useState('')
  const [note, setNote] = useState('')
  const [provider, setProvider] = useState<Provider>('payfast')
  const [reason, setReason] = useState('')
  const [issue, setIssue] = useState('')
  const [open, setOpen] = useState<null | 'cancel' | 'issue'>(null)
  const key = useMemo(() => newIdempotencyKey(), [])
  const act = (fn: () => Promise<unknown>, ok: string) => submit(async () => { try { await fn(); toast(ok); setOpen(null); reload() } catch (e) { toast(errMsg(e)) } })
  const started = new Date(b.starts_at).getTime() <= Date.now()

  const accept = () => {
    const cents = b.price_cents ?? centsFromRand(price)
    if (cents == null || cents < 5000) return toast('Set a price of at least R50')
    act(() => respond(b.id, true, b.price_cents == null ? cents : null, note), 'Accepted. The client can now pay.')
  }
  const pay = () => submit(async () => {
    try { const c = await payForBooking(b.id, provider, key); submitCheckout(c) } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 10 }}>
      {isCreator && b.status === 'requested' && (
        <section className="card stack" style={{ gap: 10 }} aria-labelledby="bk-resp">
          <h2 id="bk-resp" className="t-section">Respond</h2>
          {b.price_cents == null
            ? <Field id="bk-p" label="Your price (rand)" hint="What the client pays. VYBE’s commission comes out of it; you see the exact split after accepting."><input id="bk-p" className="input" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="e.g. 2500" /></Field>
            : <p className="t-support">Fixed price: <strong>{money(b.price_cents)}</strong></p>}
          <Field id="bk-n" label="Note to the client (optional)"><textarea id="bk-n" className="input" rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} /></Field>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn primary" disabled={busy} onClick={accept}>Accept</button>
            <button className="btn ghost" disabled={busy} onClick={() => act(() => respond(b.id, false, null, note), 'Declined')}>Decline</button>
          </div>
        </section>
      )}
      {!isCreator && b.status === 'awaiting_payment' && (
        <section className="card stack" style={{ gap: 10 }} aria-labelledby="bk-pay">
          <h2 id="bk-pay" className="t-section">Pay {money(b.price_cents!)}</h2>
          <div className="chips" role="radiogroup" aria-label="Payment method">
            {(['payfast', 'ozow'] as Provider[]).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} className={`chip${provider === p ? ' on' : ''}`} onClick={() => setProvider(p)}>{p === 'payfast' ? 'Card (PayFast)' : 'Instant EFT (Ozow)'}</button>)}
          </div>
          <button className="btn primary" disabled={busy} onClick={pay}>Pay securely</button>
          <span className="t-meta">Your booking is confirmed when the payment provider confirms the payment to VYBE.</span>
        </section>
      )}
      {!isCreator && b.status === 'confirmed' && started && <button className="btn primary" disabled={busy} onClick={() => act(() => completeBooking(b.id), 'Thanks! The creator will be paid.')}>It happened, release the payment</button>}
      {!isCreator && b.status === 'confirmed' && (open === 'issue'
        ? <div className="card stack" style={{ gap: 8 }}><Field id="bk-i" label="What went wrong?"><textarea id="bk-i" className="input" rows={3} maxLength={1000} value={issue} onChange={e => setIssue(e.target.value)} /></Field>
            <div className="row" style={{ gap: 8 }}><button className="btn danger" disabled={busy} onClick={() => act(() => reportIssue(b.id, issue), 'Reported. VYBE will review it.')}>Report problem</button><button className="btn ghost" onClick={() => setOpen(null)}>Back</button></div></div>
        : <button className="btn ghost" onClick={() => setOpen('issue')}>Report a problem</button>)}
      {['requested', 'awaiting_payment', 'confirmed'].includes(b.status) && (open === 'cancel'
        ? <div className="card stack" style={{ gap: 8 }}>
            {b.status === 'confirmed' && <p className="t-meta">{isCreator ? 'The client is refunded in full.' : 'Up to 48 hours before the start you are refunded in full. Closer than that, report a problem instead.'}</p>}
            <Field id="bk-c" label="Reason"><input id="bk-c" className="input" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field>
            <div className="row" style={{ gap: 8 }}><button className="btn danger" disabled={busy} onClick={() => act(() => cancelBooking(b.id, reason), 'Booking cancelled')}>Cancel booking</button><button className="btn ghost" onClick={() => setOpen(null)}>Back</button></div></div>
        : <button className="btn ghost" onClick={() => setOpen('cancel')}>Cancel booking</button>)}
    </div>
  )
}
