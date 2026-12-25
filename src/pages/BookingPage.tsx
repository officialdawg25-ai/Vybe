import { useEffect, useMemo, useState } from 'react'
import { PayConsent } from '../components/PayConsent'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { STATUS_LABEL, bookingSplit, cancelBooking, completeBooking, fmtWhen, getBooking, inviteShare, payForBooking, removeShare, reportIssue, respond, respondShare, type BookingView, type SplitView } from '../lib/bookings'
import { friendsToInvite } from '../lib/recaps'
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
  const split = useAsync(() => bookingSplit(id!).catch(() => null), [id, d.data?.status])
  const returned = params.get('order') && !params.get('cancelled')
  // After checkout the provider's notification may take a few seconds: look again a few times, never assume success.
  const [checks, setChecks] = useState(0)
  useEffect(() => {
    if (!returned || !d.data || d.data.status !== 'awaiting_payment' || checks >= 15) return
    const t = window.setTimeout(() => { setChecks(n => n + 1); d.reload(); split.reload() }, 4000)
    return () => window.clearTimeout(t)
  }, [returned, d.data, d.reload, split.reload, checks])
  useEffect(() => { if (d.data) document.title = `${d.data.title} · Bookings · VYBE` }, [d.data])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <Empty title="Booking not found" />
  const b = d.data, isCreator = b.creator === uid, isClient = b.client === uid, other = isCreator ? b.clientP : b.creatorP
  const sv = split.data, mine = sv?.rows.find(r => r.member === uid) ?? null
  const reloadAll = () => { d.reload(); split.reload() }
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
      {b.price_cents != null && b.status !== 'requested' && <Price b={b} isCreator={isCreator} share={!isCreator && !isClient ? mine : null} split={isClient && split.data?.rows.length ? split.data : null} />}
      {sv && b.status === 'awaiting_payment' && (isClient || isCreator) && (sv.rows.length > 0 || (isClient && sv.enabled)) && <SplitPanel b={b} sv={sv} isClient={isClient} uid={uid!} reload={reloadAll} />}
      {mine && !isClient && !isCreator && <MyShare b={b} share={mine} reload={reloadAll} />}
      {returned && b.status === 'awaiting_payment' && <p className="notice" role="status">{checks < 15 ? 'Confirming your payment with the provider… This page updates when it is confirmed.' : 'The payment hasn’t been confirmed yet. If you were charged, it will show here once the provider confirms it; you can also refresh later.'}</p>}
      {params.get('cancelled') && b.status === 'awaiting_payment' && <p className="notice">Payment was cancelled. You can try again.</p>}
      <Status b={b} isCreator={isCreator} />
      {(isClient || isCreator) && <Actions b={b} isCreator={isCreator} due={sv && sv.rows.length > 0 ? sv.client_due : null} reload={reloadAll} />}
    </div>
  )
}

function Price({ b, isCreator, share, split }: { b: BookingView; isCreator: boolean; share: SplitView['rows'][number] | null; split?: SplitView | null }) {
  return (
    <section className="card stack" style={{ gap: 6 }} aria-label="Price">
      <div className="row"><span className="grow">{isCreator ? 'Client pays' : share || split ? 'Booking price' : 'You pay'}</span><strong>{money(b.price_cents!)}</strong></div>
      {split && <div className="row"><span className="grow">Your part after friends’ shares</span><strong>{money(split.client_due)}</strong></div>}
      {share && <div className="row"><span className="grow">Your share</span><strong>{money(share.cents)}</strong></div>}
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

function Actions({ b, isCreator, due, reload }: { b: BookingView; isCreator: boolean; due: number | null; reload: () => void }) {
  const [busy, submit] = useSubmit()
  const [price, setPrice] = useState('')
  const [note, setNote] = useState('')
  const [provider, setProvider] = useState<Provider>('payfast')
  const [agreed, setAgreed] = useState(false)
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
      {!isCreator && b.status === 'awaiting_payment' && due === 0 && <p className="notice">Your part is covered by the shares. The booking is confirmed once everyone has paid.</p>}
      {!isCreator && b.status === 'awaiting_payment' && due !== 0 && (
        <section className="card stack" style={{ gap: 10 }} aria-labelledby="bk-pay">
          <h2 id="bk-pay" className="t-section">Pay {money(due ?? b.price_cents!)}{due != null ? ' (your part)' : ''}</h2>
          <div className="chips" role="radiogroup" aria-label="Payment method">
            {(['payfast', 'ozow'] as Provider[]).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} className={`chip${provider === p ? ' on' : ''}`} onClick={() => setProvider(p)}>{p === 'payfast' ? 'Card (PayFast)' : 'Instant EFT (Ozow)'}</button>)}
          </div>
          <PayConsent kind="booking" agreed={agreed} onAgreed={setAgreed} disabled={busy} />
          <button className="btn primary" disabled={busy || !agreed} onClick={pay}>Pay securely</button>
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

const SHARE_STATUS: Record<string, string> = { invited: 'Invited', accepted: 'Accepted, not paid yet', declined: 'Declined', paid: 'Paid' }

/** The person who booked splits the price with friends. Each friend pays only their own share, and only after saying yes. */
function SplitPanel({ b, sv, isClient, uid, reload }: { b: BookingView; sv: SplitView; isClient: boolean; uid: string; reload: () => void }) {
  const [adding, setAdding] = useState(false)
  const [who, setWho] = useState(''), [amount, setAmount] = useState('')
  const friends = useAsync(async () => (adding ? friendsToInvite(uid) : []), [adding, uid])
  const [busy, submit] = useSubmit()
  const add = () => submit(async () => {
    const cents = centsFromRand(amount)
    if (!who) return toast('Choose a friend')
    if (cents == null || cents < 5000) return toast('Each share must be at least R50')
    try { await inviteShare(b.id, who, cents); toast('Invited. They pay nothing unless they accept.'); setAdding(false); setWho(''); setAmount(''); reload() } catch (e) { toast(errMsg(e)) }
  })
  const del = (id: string) => submit(async () => { try { await removeShare(id); reload() } catch (e) { toast(errMsg(e)) } })
  const taken = new Set(sv.rows.filter(r => r.status !== 'declined').map(r => r.member))
  return (
    <section className="card stack bk-split" style={{ gap: 10 }} aria-labelledby="bk-split">
      <h2 id="bk-split" className="t-section">Split with friends</h2>
      {isClient && <p className="t-support" style={{ margin: 0 }}>Each friend you add gets their own share to accept or decline, and pays it themselves. Nobody is charged unless they say yes, and nobody pays for anyone else. If the booking isn’t fully paid an hour before it starts, it is cancelled and everyone who paid is refunded.</p>}
      {sv.rows.length > 0 && <ul className="list">{sv.rows.map(r => (
        <li key={r.id} className="item row" style={{ gap: 10 }}>
          <Avatar path={r.avatar_path} name={r.name} />
          <span className="grow"><span className="t-name" style={{ display: 'block' }}>{r.name}</span><span className="t-meta">{money(r.cents)} · {SHARE_STATUS[r.status]}</span></span>
          {isClient && r.status !== 'paid' && r.status !== 'declined' && <button className="btn sm ghost" disabled={busy} onClick={() => del(r.id)} aria-label={`Remove ${r.name}’s share`}>Remove</button>}
        </li>))}</ul>}
      <div className="row t-meta"><span className="grow">Paid so far</span><span>{money(sv.paid)} of {money(sv.price)}</span></div>
      {isClient && sv.enabled && (adding
        ? <div className="stack" style={{ gap: 8 }}>
            <Field id="bk-sw" label="Friend"><select id="bk-sw" className="input" value={who} onChange={e => setWho(e.target.value)}>
              <option value="">{friends.loading ? 'Loading friends…' : 'Choose a friend'}</option>
              {(friends.data ?? []).filter(f => !taken.has(f.id) && f.id !== b.creator).map(f => <option key={f.id} value={f.id}>{f.display_name || f.username}</option>)}
            </select></Field>
            <Field id="bk-sa" label="Their share (rand)" hint={`What’s left for you now: ${money(sv.client_due)}. Leave you nothing or at least R50.`}><input id="bk-sa" className="input" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="e.g. 500" /></Field>
            <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={busy} onClick={add}>Invite</button><button className="btn ghost" onClick={() => setAdding(false)}>Cancel</button></div>
          </div>
        : <button className="btn" onClick={() => setAdding(true)}>Add a friend’s share</button>)}
    </section>
  )
}

/** An invited friend: say yes or no to the share, then pay exactly that amount. */
function MyShare({ b, share, reload }: { b: BookingView; share: SplitView['rows'][number]; reload: () => void }) {
  const [busy, submit] = useSubmit()
  const [provider, setProvider] = useState<Provider>('payfast')
  const key = useMemo(() => newIdempotencyKey(), [])
  const who = b.clientP?.display_name ?? 'A friend'
  const [agreed, setAgreed] = useState(false)
  const answer = (yes: boolean) => submit(async () => { try { await respondShare(share.id, yes); toast(yes ? 'Accepted. You can pay your share now.' : 'Declined. You won’t be charged.'); reload() } catch (e) { toast(errMsg(e)) } })
  const pay = () => submit(async () => { try { const c = await payForBooking(b.id, provider, key); submitCheckout(c) } catch (e) { toast(errMsg(e)) } })
  if (b.status !== 'awaiting_payment' && share.status !== 'paid') return <p className="notice">This booking is no longer waiting for payment.</p>
  return (
    <section className="card stack bk-myshare" style={{ gap: 10 }} aria-labelledby="bk-ms">
      <h2 id="bk-ms" className="t-section">Your share: {money(share.cents)}</h2>
      {share.status === 'invited' && <>
        <p className="t-support" style={{ margin: 0 }}>{who} asked you to pay {money(share.cents)} of this booking. Nothing is charged unless you accept and then pay. If the booking falls through, you get your money back.</p>
        <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={busy} onClick={() => answer(true)}>Accept my share</button><button className="btn ghost" disabled={busy} onClick={() => answer(false)}>Decline</button></div>
      </>}
      {share.status === 'accepted' && b.status === 'awaiting_payment' && <>
        <div className="chips" role="radiogroup" aria-label="Payment method">
          {(['payfast', 'ozow'] as Provider[]).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} className={`chip${provider === p ? ' on' : ''}`} onClick={() => setProvider(p)}>{p === 'payfast' ? 'Card (PayFast)' : 'Instant EFT (Ozow)'}</button>)}
        </div>
        <PayConsent kind="booking" agreed={agreed} onAgreed={setAgreed} disabled={busy} />
        <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={busy || !agreed} onClick={pay}>Pay {money(share.cents)}</button><button className="btn ghost" disabled={busy} onClick={() => answer(false)}>Decline</button></div>
        <span className="t-meta">Your share counts once the payment provider confirms it to VYBE.</span>
      </>}
      {share.status === 'paid' && <p className="t-support" style={{ margin: 0 }}>Paid. {b.status === 'confirmed' ? 'The booking is confirmed.' : 'The booking is confirmed once everyone has paid.'}</p>}
    </section>
  )
}
