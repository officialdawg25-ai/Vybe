import { BackSheet } from './BackSheet'
import { PayConsent } from '../PayConsent'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { money, newIdempotencyKey, startPayment, submitCheckout, type Provider } from '../../lib/tickets'
import { Field, errMsg, toast } from '../../ui'
import { ReportSheet } from '../Report'
import { ProviderLogo } from '../brand/PaymentMarks'
import { KIND_LABEL, optional, type Listing } from '../../lib/org'
import { SlotPicker, useSlots } from './Slots'
import { Thumb, price } from './shared'

export function ListingGrid({ rows, onOpen, rail }: { rows: Listing[]; onOpen: (id: string) => void; rail?: boolean }) {
  return (
    <ul className={rail ? 'os-highlight' : 'os-grid'}>
      {rows.map(l => <li key={l.id}><button type="button" className="os-card" onClick={() => onOpen(l.id)}>
        <Thumb path={l.images[0]} alt="" /><span className="os-card-t">{l.title}</span><span className="t-meta">{price(l.price_cents)} · {KIND_LABEL[l.kind]}</span>
      </button></li>)}
    </ul>
  )
}

interface ShopState { checkout: boolean; fee_bps: number; fee_fixed_cents: number }

export function ItemSheet({ listing: l, orgName, onClose }: { listing: Listing; orgName: string; onClose: () => void }) {
  const nav = useNavigate()
  const [asking, setAsking] = useState(false)
  const [buying, setBuying] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [qty, setQty] = useState(1)
  const [contact, setContact] = useState({ name: '', phone: '', address: '', note: '' })
  const [provider, setProvider] = useState<Provider>('payfast')
  const [key] = useState(newIdempotencyKey)
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const timed = l.kind === 'service' || l.kind === 'reservation'
  const slots = useSlots(timed ? l.id : null)
  const [slot, setSlot] = useState<string | null>(null)
  const hasTimes = Boolean(slots.data?.length)
  const shop = useAsync(async () => await optional<ShopState>(supabase.rpc('shop_state')).catch(() => null), [])
  const left = useAsync(async () => {
    if (l.stock == null) return null
    const { data } = await supabase.rpc('shop_units_taken', { p_listing: l.id })
    return Math.max(0, l.stock - Number(data ?? 0))
  }, [l.id])
  useEffect(() => { void supabase.rpc('record_org_view', { p_org: l.organization_id, p_listing: l.id }).then(() => {}, () => {}) }, [l.id, l.organization_id])

  const soldOut = left.data === 0
  const paid = (l.price_cents ?? 0) > 0
  const open = l.price_cents === 0 || (paid && Boolean(shop.data?.checkout))
  const ships = l.kind === 'physical' || l.kind === 'artwork'
  const sub = (l.price_cents ?? 0) * qty
  const fee = sub > 0 && shop.data ? Math.ceil((sub * shop.data.fee_bps) / 10000) + shop.data.fee_fixed_cents : 0
  const order = () => submit(async () => {
    setErr('')
    if (ships && (!contact.name.trim() || !contact.address.trim())) return setErr('Add your name and where it should go.')
    try {
      const { data, error } = await supabase.rpc('create_shop_order', { p_listing: l.id, p_qty: qty, p_provider: paid ? provider : null, p_idem: key, p_contact: contact, ...(slot ? { p_slot: slot } : {}) })
      if (error) throw new Error(error.message)
      const o = data as { id: string; status: string }
      if (o.status === 'pending') submitCheckout(await startPayment(o.id))
      else { toast('It’s yours'); nav(`/app/tickets?shop=${o.id}`) }
    } catch (e) { setErr(errMsg(e)) }
  })

  if (reporting) return <ReportSheet target={{ type: 'listing', id: l.id }} onClose={() => setReporting(false)} />
  if (asking) return <EnquirySheet orgId={l.organization_id} orgName={orgName} listing={l} chosen={slot} onClose={() => setAsking(false)} />
  return (
    <BackSheet title={l.title} onClose={onClose}>
      {l.images.length > 1 ? <ul className="os-highlight" aria-label="Pictures">{l.images.map((p, n) => <li key={p}><Thumb path={p} alt={`${l.title}, picture ${n + 1}`} /></li>)}</ul> : <Thumb path={l.images[0]} alt={l.title} />}
      <p className="os-price">{price(l.price_cents)}</p>
      <p className="t-meta">{KIND_LABEL[l.kind]} from {orgName}{left.data != null && ` · ${soldOut ? 'Sold out' : `${left.data} left`}`}</p>
      {l.description && <p style={{ whiteSpace: 'pre-wrap', margin: '10px 0' }}>{l.description}</p>}
      {l.delivery_note && <p className="t-support">{l.delivery_note}</p>}
      {hasTimes && <SlotPicker slots={slots.data!} value={slot} onChange={setSlot} />}
      {buying && <div className="os-buy">
        {ships && <Field id="by-q" label="Quantity"><input id="by-q" className="input" type="number" min={1} max={Math.min(20, left.data ?? 20)} value={qty} onChange={e => setQty(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} /></Field>}
        {ships && <>
          <Field id="by-n" label="Your name"><input id="by-n" className="input" autoComplete="name" maxLength={80} value={contact.name} onChange={e => setContact({ ...contact, name: e.target.value })} /></Field>
          <Field id="by-p" label="Phone (optional)"><input id="by-p" className="input" type="tel" autoComplete="tel" maxLength={30} value={contact.phone} onChange={e => setContact({ ...contact, phone: e.target.value })} /></Field>
          <Field id="by-a" label="Deliver to"><textarea id="by-a" className="textarea" autoComplete="street-address" maxLength={300} value={contact.address} onChange={e => setContact({ ...contact, address: e.target.value })} /></Field>
        </>}
        <Field id="by-note" label="Note to the seller (optional)"><input id="by-note" className="input" maxLength={500} value={contact.note} onChange={e => setContact({ ...contact, note: e.target.value })} /></Field>
        {paid && <>
          <p className="t-meta">{money(sub)} + {money(fee)} VYBE service fee = <b>{money(sub + fee)}</b>. {orgName} sees the details above to deliver your order.</p>
          <div className="os-actions" role="radiogroup" aria-label="Pay with">{(['payfast', 'ozow'] as const).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} className={`chip${provider === p ? ' on' : ''}`} onClick={() => setProvider(p)}><ProviderLogo provider={p} /></button>)}</div>
        </>}
      </div>}
      {open && !soldOut && (buying || !ships && !paid) && <PayConsent kind="shop" agreed={agreed} onAgreed={setAgreed} disabled={busy} />}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="os-actions">
        {open && !soldOut && (buying || !ships && !paid
          ? <button type="button" className="btn primary" disabled={busy || !agreed || (hasTimes && !slot)} onClick={order}>{paid ? `Pay ${money(sub + fee)}` : 'Get it free'}</button>
          : <button type="button" className="btn primary" onClick={() => setBuying(true)}>{paid ? (l.kind === 'reservation' || l.kind === 'service' ? 'Book and pay' : 'Buy') : 'Order'}</button>)}
        <button type="button" className={open && !soldOut ? 'btn' : 'btn primary'} onClick={() => setAsking(true)}>{l.kind === 'reservation' ? 'Request a time' : l.kind === 'service' ? 'Ask for a commission or quote' : 'Enquire'}</button>
      </div>
      <button type="button" className="linklike t-meta" onClick={() => setReporting(true)}>Report this listing</button>
    </BackSheet>
  )
}

export function EnquirySheet({ orgId, orgName, listing, chosen = null, onClose }: { orgId: string; orgName: string; listing?: Listing; chosen?: string | null; onClose: () => void }) {
  const timed = listing?.kind === 'service' || listing?.kind === 'reservation'
  const slots = useSlots(timed ? listing!.id : null)
  const [slot, setSlot] = useState(chosen)
  const [message, setMessage] = useState('')
  const [time, setTime] = useState('')
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const send = () => submit(async () => {
    setErr('')
    if (!message.trim()) return setErr('Write your message.')
    const { error } = await supabase.rpc('submit_enquiry', { p_org: orgId, p_message: message.trim(), p_listing: listing?.id ?? null, p_preferred: time ? new Date(time).toISOString() : null, ...(slot ? { p_slot: slot } : {}) })
    if (error) return setErr(error.code === 'PGRST202' ? 'Enquiries are not available yet.' : errMsg(error))
    toast('Sent. Replies appear under My Tickets.'); onClose()
  })
  return (
    <BackSheet title={listing ? `About ${listing.title}` : `Message ${orgName}`} onClose={onClose}>
      <Field id="en-m" label="Your message"><textarea id="en-m" className="textarea" rows={4} maxLength={1000} value={message} onChange={e => setMessage(e.target.value)} /></Field>
      {slots.data?.length ? <SlotPicker slots={slots.data} value={slot} onChange={setSlot} />
        : listing?.kind === 'reservation' && <Field id="en-t" label="Preferred date and time"><input id="en-t" className="input" type="datetime-local" value={time} onChange={e => setTime(e.target.value)} /></Field>}
      {err && <p className="error" role="alert">{err}</p>}
      <div className="os-actions"><button type="button" className="btn primary" disabled={busy} onClick={send}>Send</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
    </BackSheet>
  )
}
