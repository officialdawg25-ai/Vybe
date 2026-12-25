import { useState } from 'react'
import { PayConsent } from '../PayConsent'
import { CreditCard } from 'lucide-react'
import { POLICY_TEXT, canCancel, feePercent, money, relative, rpc, when, type Allocation, type Booking, type Party } from '../../lib/booking'
import { newIdempotencyKey, startPayment, submitCheckout } from '../../lib/tickets'
import { ConfirmSheet } from '../ConfirmSheet'
import { errMsg, toast } from '../../ui'
import { HeldNote, Row, Section } from './parts'

const STATE: Record<Allocation['status'], string> = { pending: 'Due', secured: 'Paid and held by VYBE', released: 'Released', refund_due: 'Refund owed', refunded: 'Refunded', void: 'Cancelled' }

/** The money: what was agreed, what is due and when, what VYBE is holding, and the cancellation terms that apply. */
export function Payments({ b, party, allocs, onChange }: { b: Booking; party: Party; allocs: Allocation[]; onChange: () => void }) {
  const [busy, setBusy] = useState(''), [keys, setKeys] = useState<Record<string, string>>({}), [confirm, setConfirm] = useState(false), [err, setErr] = useState('')
  const [agreed, setAgreed] = useState(false)
  const fee = Math.round(b.fee_cents * b.buyer_fee_bps / 10000)
  const depositPaid = allocs.some(a => a.kind === 'deposit' && a.status === 'secured')
  const pay = async (a: Allocation) => {
    setBusy(a.id); setErr('')
    const key = keys[a.id] ?? newIdempotencyKey(); setKeys(k => ({ ...k, [a.id]: key }))
    try {
      const o = await rpc<{ id: string; status: string }>('create_artist_booking_order', { p_booking: b.id, p_kind: a.kind, p_idem: key })
      if (o.status !== 'pending') { setKeys(k => { const n = { ...k }; delete n[a.id]; return n }); throw new Error(`That payment is already ${o.status}.`) }
      submitCheckout(await startPayment(o.id))
    } catch (e) { setErr(errMsg(e)); setBusy('') }
  }
  const cancel = async () => {
    try { const r = await rpc<{ refund_cents: number; fee_refund_cents: number }>('cancel_booking', { p_booking: b.id, p_reason: party === 'artist' ? 'Cancelled by the artist' : 'Cancelled by the client' }); toast(r.refund_cents + r.fee_refund_cents > 0 ? `Cancelled. ${money(r.refund_cents + r.fee_refund_cents)} is owed back to the client.` : 'Cancelled'); onChange() }
    catch (e) { toast(errMsg(e)) }
  }
  if (!allocs.length && !b.held_cents) return null
  return (
    <Section id="bk-pay" title="Payments">
      <div className="bk-box">
        <Row k="Artist’s agreed fee" v={money(b.fee_cents)} />
        <Row k={`VYBE booking fee (${feePercent(b.buyer_fee_bps)}, paid by the client)`} v={money(fee)} />
        <Row strong k="Total" v={money(b.fee_cents + fee)} />
      </div>
      <div className="list" role="list" style={{ margin: '12px 0' }}>
        {allocs.map(a => (
          <div key={a.id} role="listitem" className="item bk-item">
            <div className="row between" style={{ gap: 8 }}><span className="t-name">{a.kind === 'deposit' ? 'Deposit' : 'Balance'} · {money(a.total_cents)}</span><span className={`bk-chip bk-${a.status === 'secured' || a.status === 'released' ? 'ok' : a.status === 'pending' ? 'warn' : 'idle'}`}>{STATE[a.status]}</span></div>
            <div className="t-meta">{money(a.amount_cents)} for the artist + {money(a.fee_cents)} booking fee{a.status === 'pending' ? ` · due ${when(a.due_at)} (${relative(a.due_at)})` : ''}</div>
            {party === 'client' && a.status === 'pending' && (a.kind === 'deposit' || depositPaid) && ['accepted', 'deposit_secured'].includes(b.status) &&
              <button className="btn primary" style={{ marginTop: 8 }} disabled={Boolean(busy) || !agreed} onClick={() => void pay(a)}><CreditCard size={16} aria-hidden /> {busy === a.id ? 'Opening PayFast…' : `Pay ${money(a.total_cents)} with PayFast`}</button>}
          </div>))}
      </div>
      {party === 'client' && allocs.some(a => a.status === 'pending') && ['accepted', 'deposit_secured'].includes(b.status) && <PayConsent kind="booking" agreed={agreed} onAgreed={setAgreed} />}
      {err && <p className="error" role="alert">{err}</p>}
      {b.held_cents > 0 && <p className="notice ok" role="status"><b>{money(b.held_cents + b.held_fee_cents)}</b> is held by VYBE for this booking.</p>}
      {b.refund_due_cents > 0 && (
        <p className="notice" role="status">{b.refunded_at
          ? <>A refund of <b>{money(b.refund_due_cents)}</b> was paid back to the client{b.refund_ref ? ` (reference ${b.refund_ref})` : ''}.</>
          : <>A refund of <b>{money(b.refund_due_cents)}</b> is owed to the client. VYBE pays it back through PayFast and records the reference here.</>}</p>)}
      <HeldNote />
      <p className="t-meta" style={{ marginTop: 6 }}>{POLICY_TEXT[b.cancellation_policy]}</p>
      {canCancel(b) && <button className="btn danger ghost" style={{ marginTop: 10 }} onClick={() => setConfirm(true)}>Cancel this booking</button>}
      {confirm && <ConfirmSheet title="Cancel this booking?" lead={party === 'artist' ? 'The client gets everything back, booking fee included.' : 'The cancellation terms you signed decide what is refunded.'}
        points={party === 'artist' ? ['The client is refunded in full.', 'The booking closes.'] : [POLICY_TEXT[b.cancellation_policy], 'The booking closes and the artist is told.']} confirmLabel="Cancel booking" onConfirm={cancel} onClose={() => setConfirm(false)} />}
    </Section>
  )
}
