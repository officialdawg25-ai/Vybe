import { useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { LEGAL_TITLES, acceptLegal, legalPending, type LegalDoc } from '../lib/legal'
import { legalText } from '../lib/legalText'
import Markdown from './Markdown'
import { Sheet, Spinner } from '../ui'
import './payconsent.css'

export type PayKind = 'ticket' | 'booking' | 'pass' | 'plan' | 'badge' | 'boost' | 'shop'
const DOCS: Record<PayKind, LegalDoc[]> = {
  ticket: ['payments', 'terms'], booking: ['payments', 'terms'], pass: ['payments', 'terms', 'guidelines'],
  plan: ['payments', 'terms'], badge: ['payments', 'terms'], boost: ['payments', 'terms', 'guidelines'], shop: ['payments', 'terms', 'privacy'],
}
/** The points of the policies that matter for this kind of purchase, in plain words. */
const POINTS: Record<PayKind, string[]> = {
  ticket: ['Your contract for the event is with the organiser.', 'If the event is cancelled you are refunded; if it moves and you can’t make it, you may ask for a refund.', 'Keep your QR code to yourself: each one works once.'],
  booking: ['Your contract for the service is with the creator.', 'VYBE holds the money and releases it when the work is done.', 'The cancellation terms shown on this booking decide what comes back.'],
  pass: ['A pass is for one stage.', 'If the stage is cancelled, or the host never goes live, you get a full refund.', 'Community Guidelines apply in the room.'],
  plan: ['One payment for the period shown. Nothing renews unless the checkout says so.'],
  badge: ['The blue tick is paid. It is not an identity check.', 'One payment for the period shown.'],
  boost: ['Boosts are reviewed. One that VYBE does not approve is refunded in full.', 'Your post must follow the Community Guidelines.'],
  shop: ['Your contract for the item or service is with the seller.', 'The seller receives the delivery details you give, to fulfil the order.', 'Consumer protection law still applies to you.'],
}
const href = (d: LegalDoc) => (d === 'guidelines' ? '/guidelines' : `/legal/${d}`)

/** The box every purchase needs ticked, with what applies to this one and the whole text a tap away. */
/** Tickets that include an event broadcast also carry the broadcast terms. */
const BROADCAST_POINTS = ['The broadcast plays on one device at a time per ticket. Recording or restreaming it isn’t allowed.', 'If the broadcast is cancelled or never starts, Watch online tickets are refunded.']
export function PayConsent({ kind, agreed, onAgreed, disabled, broadcast }: { kind: PayKind; agreed: boolean; onAgreed: (v: boolean) => void; disabled?: boolean; broadcast?: boolean }) {
  const { uid } = useAuth()
  const [read, setRead] = useState<LegalDoc | null>(null)
  const [text, setText] = useState<string | null>(null)
  const docs: LegalDoc[] = broadcast ? [...DOCS[kind], 'broadcasts'] : DOCS[kind]
  const points = broadcast ? [...POINTS[kind], ...BROADCAST_POINTS] : POINTS[kind]
  const open = (d: LegalDoc) => {
    setRead(d); setText(null)
    if (d !== 'guidelines') void legalText(d).then(setText)
  }
  const tick = (v: boolean) => {
    onAgreed(v)
    if (!v || !uid) return
    // The record is best effort: a slow or older server never stands between a member and the box they ticked.
    void supabase.from('purchase_consents').insert({ kind, docs }).then(() => {}, () => {})
    void legalPending(uid, docs).then(p => (p.length ? acceptLegal(uid, p, `checkout-${kind}`) : undefined)).catch(() => {})
  }
  return (
    <div className="pcs">
      <label><input type="checkbox" checked={agreed} disabled={disabled} onChange={e => tick(e.target.checked)} />
        <span>I agree to the {docs.map(d => LEGAL_TITLES[d]).join(', ').replace(/, ([^,]*)$/, ' and $1')}.</span></label>
      <button type="button" className="linklike" onClick={() => open(docs[0])} aria-haspopup="dialog">Read before you agree</button>
      {read && <Sheet title="What you’re agreeing to" onClose={() => setRead(null)}>
        <ul className="pcs-points">{points.map(p => <li key={p}>{p}</li>)}</ul>
        <div className="pcs-tabs" role="tablist" aria-label="Documents">{docs.map(d => <button key={d} type="button" role="tab" aria-selected={read === d} className="chip" onClick={() => open(d)}>{LEGAL_TITLES[d]}</button>)}</div>
        <div className="pcs-doc md">{read === 'guidelines' ? <p><a href={href(read)} target="_blank" rel="noopener">Open the Community Guidelines</a></p> : text === null ? <Spinner /> : <Markdown text={text} />}</div>
        <button type="button" className="btn primary" onClick={() => { tick(true); setRead(null) }}>I agree</button>
      </Sheet>}
    </div>
  )
}
