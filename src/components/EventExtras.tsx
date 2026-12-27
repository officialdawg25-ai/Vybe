import { screenNow } from '../lib/intelligence'
import { PayConsent } from './PayConsent'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Check, ExternalLink, Lock, MapPin, Minus, Navigation, Palette, Plus, Radio, Share2, ShieldCheck, Ticket as TicketIcon, Trash2, Users, Zap } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { directionsUrl, distanceKm } from '../lib/cities'
import { usePlace } from '../lib/location'
import { formatDistance, formatDuration, routeBetween, staticMap, useMapsConfigured, type Mode, type RouteInfo } from '../lib/maps'
import { uploadMedia, discardUploads } from '../lib/media'
import { createOrder, createSeatedOrder, releaseSeatHolds, isMissingSchema, loadTicketTypes, money, newIdempotencyKey, saleState, startPayment, submitCheckout, type Provider, type TicketDesign, type TicketType, type TierKey } from '../lib/tickets'
import { ErrorState, Field, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'
import { formatEventTime } from '../lib/format'
import { playSound } from '../lib/sounds'
import type { EventRow } from '../lib/types'
import { referralFor } from '../lib/reputation'
import { priceOrder, type FeeTerms } from '../lib/pricing'
import { rememberWatch } from '../lib/watchAfter'
import { DESIGNS, GROUP_TIERS, MAIN_TIERS, SWATCHES, TIERS, guessTier } from '../lib/ticketTiers'
import { SeatPicker, useCountdown } from './tickets/SeatPicker'
import { TicketStub } from './tickets/TicketStub'
import { VMark } from '../brand/Logo'
import { ProviderLogo, ProviderMethods } from './brand/PaymentMarks'
import { ACCESS_HINT, ACCESS_LABEL, SELLABLE_ACCESS, accessOf, type AccessMode } from '../lib/ticketAccess'

/* ------------------------------------------------------------------ where / route */
export function WhereCard({ e }: { e: EventRow }) {
  const { profile } = useAuth()
  const [place] = usePlace(profile)
  const hasPlace = e.lat != null && e.lng != null
  const g = directionsUrl(e, 'google'), a = directionsUrl(e, 'apple')
  if (!hasPlace && !e.venue && !e.address && !e.location) return null
  const km = hasPlace ? distanceKm(place, { lat: e.lat!, lng: e.lng! }) : null
  const lines = [e.venue, e.address, [e.city, e.country].filter(Boolean).join(', ')].filter(Boolean)
  const share = async () => { if (g && navigator.share) { try { await navigator.share({ title: `Directions to ${e.title}`, url: g }) } catch { /* dismissed */ } } else if (g) { await navigator.clipboard.writeText(g); toast('Directions link copied') } }
  return (
    <section className="card" aria-labelledby="where-h" style={{ marginBottom: 16 }}>
      <h2 id="where-h" className="t-section" style={{ marginBottom: 6 }}><MapPin size={16} aria-hidden style={{ verticalAlign: '-2px' }} /> Where</h2>
      {lines.map((l, i) => <p key={i} className={i === 0 ? 't-name' : 't-support'}>{l}</p>)}
      {e.location && <p className="t-meta">{e.location}</p>}
      {km != null && <p className="t-meta" style={{ marginTop: 4 }}>{km < 1 ? 'Under 1 km' : `About ${Math.round(km)} km`} from {place.name} (straight line)</p>}
      {hasPlace && e.format !== 'online' && <MapPreview e={e} origin={place} />}
      {g && (
        <div style={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)', gap: 6, marginTop: 10 }}>
          <a className="btn sm primary" style={{ padding: '0 6px', whiteSpace: 'nowrap' }} href={g} target="_blank" rel="noopener noreferrer"><Navigation size={15} aria-hidden /> Directions</a>
          {a && <a className="btn sm" style={{ padding: '0 6px', whiteSpace: 'nowrap' }} href={a} target="_blank" rel="noopener noreferrer">Apple Maps</a>}
          <button className="btn sm" style={{ padding: '0 6px', whiteSpace: 'nowrap' }} aria-label="Share route" onClick={share}><Share2 size={15} aria-hidden /> Share</button>
        </div>
      )}
    </section>
  )
}

/** Static map + a real route estimate from the viewer's chosen place. Needs the maps function; otherwise renders nothing (the address and directions link above still work). */
function MapPreview({ e, origin }: { e: EventRow; origin: { name: string; lat: number; lng: number } }) {
  const configured = useMapsConfigured()
  const [src, setSrc] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('DRIVE')
  const [route, setRoute] = useState<RouteInfo | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!configured) return
    let live = true, url: string | null = null
    staticMap([{ lat: e.lat!, lng: e.lng! }], { w: 600, h: 260, dark: document.documentElement.dataset.theme === 'dark' }).then(u => { url = u; if (live) setSrc(u); else if (u) URL.revokeObjectURL(u) })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [configured, e.lat, e.lng])
  if (!configured) return null
  const estimate = async (m: Mode) => {
    setMode(m); setBusy(true); setMsg(''); setRoute(null)
    try { setRoute(await routeBetween({ lat: origin.lat, lng: origin.lng }, { lat: e.lat!, lng: e.lng! }, m)) } catch (x) { setMsg(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <div style={{ marginTop: 10 }}>
      {src && <img className="map-img" style={{ marginBottom: 8 }} src={src} alt={`Map showing ${e.venue || e.title}`} />}
      <div className="route-row" role="group" aria-label="Travel time">
        {(['DRIVE', 'WALK', 'TRANSIT', 'BICYCLE'] as Mode[]).map(m => <button key={m} className="chip" aria-pressed={route?.mode === m || (busy && mode === m)} disabled={busy} onClick={() => estimate(m)}>{{ DRIVE: 'Drive', WALK: 'Walk', TRANSIT: 'Transit', BICYCLE: 'Cycle' }[m]}</button>)}
      </div>
      {busy && <p className="t-meta" role="status">Finding a route…</p>}
      {route && <p className="t-meta" role="status" style={{ marginTop: 6 }}>{formatDuration(route.duration_s)} · {formatDistance(route.distance_m)} from {origin.name}. Estimates change with traffic and start point.</p>}
      {msg && <p className="t-meta" role="status" style={{ marginTop: 6 }}>{msg}</p>}
    </div>
  )
}

/* ------------------------------------------------------------------ lineup */
interface Act { id: string; name: string; role: string; bio: string; image_path: string | null; sort: number; status?: 'pending' | 'confirmed' | 'changed' | 'disputed' | 'cancelled'; status_note?: string }
/** What VYBE has established about an act (migration 28). Never inferred from a tag or a poster. */
const ACT_STATUS: Record<NonNullable<Act['status']>, { label: string; hint: string }> = {
  confirmed: { label: 'Confirmed', hint: 'VYBE checked this act’s participation with a trusted source' },
  pending: { label: 'Not yet verified', hint: 'The organiser listed this act; VYBE has not confirmed it yet' },
  changed: { label: 'Changed', hint: 'This listing changed after it was confirmed and is being re-checked' },
  disputed: { label: 'Disputed', hint: 'Someone has questioned this listing; VYBE is looking into it' },
  cancelled: { label: 'Cancelled', hint: 'This act is no longer appearing' },
}
const ROLES = ['Headliner', 'Guest', 'DJ', 'Live act', 'Host / MC', 'Speaker', 'Special guest']

function ActPhoto({ path, name }: { path: string | null; name: string }) {
  const url = useSigned(path)
  return url ? <img className="act-photo" src={url} alt="" loading="lazy" decoding="async" /> : <span className="act-photo act-fallback" aria-hidden>{name.charAt(0).toUpperCase()}</span>
}

export function LineupSection({ eventId, manage }: { eventId: string; manage: boolean }) {
  const { uid } = useAuth()
  const [adding, setAdding] = useState(false)
  const acts = useAsync(async () => {
    let r = await supabase.from('event_lineup').select('id,name,role,bio,image_path,sort,status,status_note').eq('event_id', eventId).order('sort').order('created_at')
    if (r.error && isMissingSchema(r.error)) r = await supabase.from('event_lineup').select('id,name,role,bio,image_path,sort').eq('event_id', eventId).order('sort').order('created_at') as typeof r
    if (r.error) { if (isMissingSchema(r.error)) return [] as Act[]; throw r.error }
    return (r.data ?? []) as Act[]
  }, [eventId])
  const remove = async (a: Act) => {
    if (!confirm(`Remove ${a.name} from the lineup?`)) return
    const { error } = await supabase.from('event_lineup').delete().eq('id', a.id)
    if (error) return toast(errMsg(error))
    if (a.image_path && a.image_path.startsWith(`${uid}/`)) discardUploads('media', [a.image_path])
    acts.reload()
  }
  if (acts.loading) return null
  if (!acts.data?.length && !manage) return null
  return (
    <section aria-labelledby="lineup-h" style={{ marginBottom: 20 }}>
      <div className="row between"><h2 id="lineup-h" className="t-section">Lineup</h2>{manage && <button className="btn sm" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add</button>}</div>
      {acts.error ? <ErrorState message={acts.error} onRetry={acts.reload} /> : !acts.data?.length ? <p className="t-support" style={{ padding: '8px 0' }}>Add the artists, hosts and special guests people can expect.</p> : (
        <ul className="lineup">{acts.data.map(a => (
          <li key={a.id} className="act">
            <ActPhoto path={a.image_path} name={a.name} />
            <div className="grow"><div className="t-name">{a.name}{a.status && <span className={`act-status s-${a.status}`} title={ACT_STATUS[a.status].hint}>{ACT_STATUS[a.status].label}</span>}</div><div className="t-meta">{a.role}</div>{a.bio && <p className="t-support clamp-2">{a.bio}</p>}{a.status_note && a.status !== 'confirmed' && <p className="t-meta">{a.status_note}</p>}</div>
            {manage && <button className="icon-btn" aria-label={`Remove ${a.name}`} onClick={() => remove(a)}><Trash2 size={18} /></button>}
          </li>))}</ul>
      )}
      {adding && <AddAct eventId={eventId} next={(acts.data?.length ?? 0) + 1} onClose={() => { setAdding(false); acts.reload() }} />}
    </section>
  )
}

function AddAct({ eventId, next, onClose }: { eventId: string; next: number; onClose: () => void }) {
  const { uid } = useAuth()
  const [name, setName] = useState(''), [role, setRole] = useState('Guest'), [bio, setBio] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const save = () => submit(async () => {
    if (!name.trim()) return setErr('Enter a name.')
    let image_path: string | null = null
    try {
      if (file) image_path = (await uploadMedia(uid!, file)).path
      const { error } = await supabase.from('event_lineup').insert({ event_id: eventId, name: name.trim(), role, bio: bio.trim(), image_path, sort: next })
      if (error) throw error
      onClose()
    } catch (e) { if (image_path) discardUploads('media', [image_path]); setErr(errMsg(e)) }
  })
  return (
    <Sheet title="Add to lineup" onClose={onClose}>
      <Field id="a-name" label="Name"><input id="a-name" className="input" value={name} maxLength={80} onChange={e => setName(e.target.value)} /></Field>
      <Field id="a-role" label="Role"><select id="a-role" className="select" value={role} onChange={e => setRole(e.target.value)}>{ROLES.map(r => <option key={r}>{r}</option>)}</select></Field>
      <Field id="a-bio" label="About (optional)"><textarea id="a-bio" className="textarea" value={bio} maxLength={300} onChange={e => setBio(e.target.value)} /></Field>
      <Field id="a-img" label="Photo (optional)" hint="Use a photo you have the rights to share."><input id="a-img" type="file" className="input" accept="image/jpeg,image/png,image/webp" onChange={e => setFile(e.target.files?.[0] ?? null)} /></Field>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Add</button></div>
    </Sheet>
  )
}

/* ------------------------------------------------------------------ tickets */

export function TicketsSection({ e, manage }: { e: EventRow; manage: boolean }) {
  const types = useAsync(() => loadTicketTypes(e.id), [e.id])
  // With a broadcast set up, each ticket says what it includes (venue, broadcast or both). Older servers: none.
  const bc = useAsync(async () => { const { data, error } = await supabase.rpc('event_broadcasts_for', { p_event: e.id }); return !error && Array.isArray(data) && data.some((b: { status: string }) => b.status !== 'cancelled') }, [e.id])
  const broadcasting = Boolean(bc.data)
  const [qty, setQty] = useState<Record<string, number>>({})
  // Seats the buyer picked and the server is holding (migration 44), per ticket type.
  const [held, setHeld] = useState<Record<string, { seats: string[]; expires_at: string }>>({})
  const [picking, setPicking] = useState<TicketType | null>(null)
  const firstExpiry = Object.values(held).map(h => h.expires_at).sort()[0] ?? null
  const holdLeft = useCountdown(firstExpiry, () => {
    setQty(q => { const n = { ...q }; for (const id of Object.keys(held)) delete n[id]; return n })
    setHeld({}); toast('Your seat hold ended. Choose your seats again.')
  })
  const buyerSeats = (t: TicketType) => t.seating === 'reserved' && t.seat_selection === 'buyer'
  // Leaving the event page lets go of seats picked but not checked out (holds that became an order are kept by the server).
  useEffect(() => () => { void releaseSeatHolds(e.id) }, [e.id])
  const [checkout, setCheckout] = useState(false)
  const [creating, setCreating] = useState(false)
  const ended = new Date(e.ends_at ?? new Date(new Date(e.starts_at).getTime() + 6 * 3600_000)).getTime() < Date.now()
  const chosen = (types.data ?? []).filter(t => (qty[t.id] ?? 0) > 0)
  const subtotal = chosen.reduce((s, t) => s + t.price_cents * (qty[t.id] ?? 0), 0)
  const count = chosen.reduce((s, t) => s + (qty[t.id] ?? 0) * t.group_size, 0)
  // Paid sales wait for VYBE's review of the event (the server enforces it; this only explains it). Older servers: no field.
  const paidLocked = e.sales_review !== undefined && e.sales_review !== null && e.sales_review !== 'approved'

  if (types.loading) return <Spinner />
  if (types.error) return <ErrorState message={types.error} onRetry={types.reload} />
  if (!types.data?.length && !manage) return e.ticket_url ? null : null
  return (
    <section className="card" aria-labelledby="tix-h" style={{ marginBottom: 20 }}>
      <div className="row between"><h2 id="tix-h" className="t-section"><TicketIcon size={16} aria-hidden style={{ verticalAlign: '-2px' }} /> Tickets</h2>
        <Link to="/app/tickets" className="t-meta">My tickets</Link></div>
      {!types.data?.length ? <p className="t-support" style={{ padding: '8px 0' }}>No tickets yet. Add a ticket type to start selling.</p> : (
        <>{broadcasting && <p className="t-meta tix-kinds"><MapPin size={14} aria-hidden /> Venue tickets get you in at the door. <Radio size={14} aria-hidden /> Online tickets play the broadcast on VYBE. Each ticket does one of these.</p>}
        <ul className="tix tix-branded">{types.data.map(t => {
          const s = saleState(t), soldOut = t.left <= 0, locked = t.price_cents > 0 && paidLocked
          const can = !ended && e.status === 'active' && s === 'on_sale' && !soldOut && !manage && !locked
          const n = qty[t.id] ?? 0
          const state = locked ? (e.sales_review === 'suspended' ? 'Sales paused by VYBE' : 'On sale once VYBE has reviewed this event') : soldOut ? 'Sold out' : s === 'soon' ? 'Sales open soon' : s === 'closed' ? 'Sales closed' : s === 'paused' ? 'Paused' : t.left <= 10 ? `Only ${t.left} left` : `${t.left} left`
          return (
            <li key={t.id} className={`tix-item${n ? ' picked' : ''}${!can && !manage ? ' off' : ''}`}>
              <TicketStub seed={`${e.title}:${t.name}`} tier={t.tier ?? guessTier(t.name, t.kind)} accent={t.accent} design={t.design} name={t.name} price={t.price_cents ? money(t.price_cents) + (t.kind === 'group' ? ' / group' : '') : 'Free'}
                access={broadcasting ? accessOf(t) : undefined} admit={t.kind === 'group' ? t.group_size : 1}
                meta={<>{t.description && <span className="tk-desc">{t.description}</span>}<span className={`tk-left${soldOut || t.left <= 10 ? ' hot' : ''}`}>{t.kind === 'group' ? `Group of ${t.group_size} · ` : ''}{state}</span></>}
                perks={t.perks}
                stub={can && buyerSeats(t) ? (
                  <button className="btn sm tk-seats" onClick={() => setPicking(t)}>{held[t.id] ? `${held[t.id].seats.length} seat${held[t.id].seats.length === 1 ? '' : 's'} · change` : 'Choose seats'}</button>
                ) : can ? (
                  n === 0 ? (
                  <button className="tk-add" aria-label={`Add ${t.name}`} disabled={Math.min(t.max_per_order, t.left) < 1} onClick={() => setQty(q => ({ ...q, [t.id]: 1 }))}>Add</button>
                ) : (
                  <div className="tk-qty" role="group" aria-label={`Quantity of ${t.name}`}>
                    <button className="tk-qbtn" aria-label={`Fewer ${t.name}`} onClick={() => setQty(q => ({ ...q, [t.id]: n - 1 }))}><Minus size={16} aria-hidden /></button>
                    <output aria-live="polite">{n}</output>
                    <button className="tk-qbtn" aria-label={`More ${t.name}`} disabled={n >= Math.min(t.max_per_order, t.left)} onClick={() => setQty(q => ({ ...q, [t.id]: n + 1 }))}><Plus size={16} aria-hidden /></button>
                  </div>)) : manage ? <span className="tk-stub-sold"><b>{t.quantity_total - t.left}</b>/{t.quantity_total}<br />sold</span> : <span className="tk-stub-note">{soldOut ? 'SOLD OUT' : locked ? 'SOON' : '—'}</span>} />
              {manage && <ManageType t={t} onChanged={types.reload} />}
            </li>)
        })}</ul></>
      )}
      {!manage && chosen.length > 0 && (
        <div className="tix-bar">
          <span><b>{count} {count === 1 ? 'ticket' : 'tickets'}</b><span className="t-meta">{chosen.map(t => `${qty[t.id]} × ${t.name}`).join(' · ')}</span>{holdLeft && <span className="tix-hold" role="timer" aria-live="off">Seats held · {holdLeft} left</span>}</span>
          <button className="btn primary tix-cta" onClick={() => setCheckout(true)}>{subtotal ? <>Checkout · {money(subtotal)}</> : 'Get tickets'}</button>
        </div>
      )}
      {!manage && e.ticket_url && <p className="t-meta" style={{ marginTop: 8 }}>Also sold externally: <a href={e.ticket_url} target="_blank" rel="noopener noreferrer nofollow ugc" style={{ color: 'var(--brand)', fontWeight: 600 }}>ticket link <ExternalLink size={12} aria-hidden /></a></p>}
      {manage && <div style={{ marginTop: 12 }}><button className="btn sm" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> Add ticket type</button><SalesSummary eventId={e.id} /></div>}
      {checkout && <CheckoutSheet e={e} broadcast={broadcasting && chosen.some(t => accessOf(t) !== 'venue')} items={chosen.map(t => ({ ticket_type_id: t.id, qty: qty[t.id] ?? 0, name: t.name, price: t.price_cents, tier: t.tier ?? guessTier(t.name, t.kind), accent: t.accent, design: t.design, seats: held[t.id]?.seats, access: broadcasting ? accessOf(t) : undefined }))} subtotal={subtotal} units={count} onClose={() => setCheckout(false)} />}
      {picking && <SeatPicker eventId={e.id} type={picking} onClose={() => setPicking(null)}
        onHeld={h => { const id = picking.id; setHeld(x => ({ ...Object.fromEntries(Object.entries(x).filter(([k]) => k !== id)), [id]: h })); setQty(q => ({ ...q, [id]: h.seats.length })); setPicking(null) }} />}
      {creating && <NewTicketType eventId={e.id} broadcasting={broadcasting} next={(types.data?.length ?? 0) + 1} onClose={() => { setCreating(false); types.reload() }} />}
    </section>
  )
}

type CheckoutItem = { ticket_type_id: string; qty: number; name: string; price: number; tier: TierKey; accent?: string | null; design?: TicketDesign; seats?: string[]; access?: AccessMode }
/**
 * VYBE checkout: the tickets as they will look, the full price (any buyer fee shown before paying), the payment provider
 * with its official mark, and a branded hand-over while the order is reserved and the provider's secure page opens.
 * The provider's own page (card or bank details) is theirs; VYBE never sees those details.
 */
export function CheckoutSheet({ e, items, subtotal, units, onClose, broadcast, watch }: { e: EventRow; items: CheckoutItem[]; subtotal: number; units: number; onClose: () => void; broadcast?: boolean
  /** Buying from the broadcast screen: where to go once the ticket is theirs. */
  watch?: { id: string; done: () => void } }) {
  // What the buyer pays on top, from the same terms the server prices with (migration 30). Older servers: unknown (null).
  const terms = useAsync(async () => {
    if (!subtotal) return null
    const { data, error } = await supabase.rpc('buyer_fee_terms', { p_event: e.id })
    return error || !data ? null : data as Pick<FeeTerms, 'buyer_fee_enabled' | 'buyer_fee_bps' | 'buyer_fee_fixed_cents' | 'buyer_fee_per_ticket_cents'>
  }, [e.id, subtotal])
  const fee = terms.data ? priceOrder({ commission_bps: 0, commission_fixed_cents: 0, commission_per_ticket_cents: 0, ...terms.data }, subtotal, units).buyer_fee_cents : null
  const total = subtotal + (fee ?? 0)
  const nav = useNavigate()
  const [provider, setProvider] = useState<Provider>('payfast')
  const [err, setErr] = useState('')
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0)          // 0 review · 1 reserving · 2 opening provider · 3 leaving
  const [agreed, setAgreed] = useState(false)
  const key = useRef(newIdempotencyKey())
  const busy = step > 0
  const pay = async () => {
    if (busy) return
    setStep(1); setErr('')
    let orderId = ''
    try {
      const lines = items.map(i => ({ ticket_type_id: i.ticket_type_id, qty: i.qty })), ref = subtotal > 0 ? referralFor(e.id) : null
      const o = items.some(i => i.seats?.length) ? await createSeatedOrder(e.id, lines, provider, key.current, ref) : await createOrder(e.id, lines, provider, key.current, ref)
      orderId = o.id
      if (o.status === 'paid') { playSound('success'); if (watch) { onClose(); watch.done() } else nav(`/app/orders/${o.id}?welcome=1`, { replace: true }); return }
      if (watch) rememberWatch(o.id, watch.id)
      setStep(2)
      const c = await startPayment(o.id)
      setStep(3)
      window.setTimeout(() => submitCheckout(c), 450)      // leaves the page; the order page finishes the story on return
    } catch (x) {
      setErr(errMsg(x)); setStep(0)
      if (orderId) await supabase.rpc('cancel_my_order', { p_order: orderId })      // never leave stock held if we could not start paying
      key.current = newIdempotencyKey()
    }
  }
  const when = formatEventTime(e.starts_at, e.timezone)
  const pname = provider === 'ozow' ? 'Ozow' : 'PayFast'
  return (
    <Sheet title="Checkout" onClose={busy ? () => {} : onClose}>
      <div className="co">
        <div className="co-event"><span className="co-badge"><TicketIcon size={16} aria-hidden /></span><span className="grow"><b>{e.title}</b><span className="t-meta">{when}{e.venue ? ` · ${e.venue}` : ''}</span></span></div>
        <div className="co-tickets">{items.map(i => (
          <TicketStub key={i.ticket_type_id} compact tier={i.tier} accent={i.accent} design={i.design} access={i.access} name={i.name} eventTitle={e.title} price={i.price ? money(i.price) : 'Free'}
            stub={<span className="tk-stub-qty">×{i.qty}</span>} meta={i.seats?.length ? <span>{i.seats.join(' · ')}</span> : undefined} />))}</div>
        <dl className="co-sum">
          <div><dt>Tickets</dt><dd>{subtotal ? money(subtotal) : 'Free'}</dd></div>
          {fee ? <div><dt>Service fee</dt><dd>{money(fee)}</dd></div> : subtotal > 0 && terms.data ? <div><dt>Booking fee</dt><dd className="co-free">None</dd></div> : null}
          <div className="co-total"><dt>Total</dt><dd>{subtotal ? money(total) : 'Free'}</dd></div>
        </dl>
        {subtotal > 0 && (
          <fieldset className="co-pay">
            <legend>Pay with</legend>
            {(['payfast', 'ozow'] as const).map(id => (
              <label key={id} className={`co-opt${provider === id ? ' on' : ''}`}>
                <input type="radio" name="provider" checked={provider === id} disabled={busy} onChange={() => setProvider(id)} />
                <span className="co-radio" aria-hidden />
                <span className="grow"><ProviderLogo provider={id} /><ProviderMethods provider={id} /></span>
              </label>))}
          </fieldset>
        )}
        <ul className="co-trust">
          <li><Lock size={14} aria-hidden /> Paid on {subtotal ? pname : 'VYBE'}’s secure page{subtotal ? '. VYBE never sees card or bank details' : ''}</li>
          <li><Zap size={14} aria-hidden /> Tickets land in My tickets the moment payment is confirmed</li>
          <li><ShieldCheck size={14} aria-hidden /> Unused tickets can be refunded up to 48 hours before; in full if the event is cancelled or moved</li>
        </ul>
        {err && <p className="error" role="alert">{err}</p>}
        <PayConsent kind="ticket" broadcast={broadcast} agreed={agreed} onAgreed={setAgreed} disabled={busy} />
        <button className="btn primary co-cta" onClick={pay} disabled={busy || !agreed || (subtotal > 0 && terms.loading)}>
          {subtotal ? <><Lock size={16} aria-hidden /> Pay {money(total)} securely</> : 'Confirm free tickets'}
        </button>
        <button className="btn ghost co-back" onClick={onClose} disabled={busy}>Back to the event</button>
      </div>
      {busy && (
        <div className="co-hand" role="status" aria-live="polite">
          <div className="co-hand-card">
            <div className="co-orb" aria-hidden><span><VMark size={26} tone="brand" /></span></div>
            <b>{step === 3 ? `Opening ${pname}…` : 'Securing your tickets…'}</b>
            <ol className="co-steps">
              <li className={step > 1 ? 'done' : 'now'}>{step > 1 ? <Check size={14} aria-hidden /> : <span className="dot" />} Holding your tickets for 15 minutes</li>
              <li className={step > 2 ? 'done' : step === 2 ? 'now' : ''}>{step > 2 ? <Check size={14} aria-hidden /> : <span className="dot" />} Preparing {pname} secure checkout</li>
              <li className={step === 3 ? 'now' : ''}><span className="dot" /> Handing over to {pname}</li>
            </ol>
            {subtotal > 0 && <ProviderLogo provider={provider} height={18} />}
          </div>
        </div>
      )}
    </Sheet>
  )
}

function ManageType({ t, onChanged }: { t: TicketType & { left: number }; onChanged: () => void }) {
  const sold = t.quantity_total - t.left
  const [designing, setDesigning] = useState(false)
  const toggle = async () => { const { error } = await supabase.from('ticket_types').update({ status: t.status === 'active' ? 'paused' : 'active' }).eq('id', t.id); if (error) toast(errMsg(error)); else onChanged() }
  const del = async () => { if (!confirm(`Delete ${t.name}?`)) return; const { error } = await supabase.from('ticket_types').delete().eq('id', t.id); if (error) toast('Ticket types that have sales cannot be deleted. Pause it instead.'); else onChanged() }
  return (
    <div className="tk-manage">
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><button className="btn sm" onClick={() => setDesigning(true)}><Palette size={14} aria-hidden /> Design</button><button className="btn sm" onClick={toggle}>{t.status === 'active' ? 'Pause' : 'Resume'}</button>{sold === 0 && <button className="icon-btn" aria-label={`Delete ${t.name}`} onClick={del}><Trash2 size={18} /></button>}</div>
      {designing && <DesignSheet t={t} onClose={changed => { setDesigning(false); if (changed) onChanged() }} />}
    </div>
  )
}

function SalesSummary({ eventId }: { eventId: string }) {
  const s = useAsync(async () => {
    const { data, error } = await supabase.from('orders').select('subtotal_cents,fee_cents,total_cents,status').eq('event_id', eventId).eq('status', 'paid')
    if (error) throw error
    const rows = data ?? []
    return { orders: rows.length, subtotal: rows.reduce((a, r) => a + Number(r.subtotal_cents), 0), fees: rows.reduce((a, r) => a + Number(r.fee_cents), 0) }
  }, [eventId])
  if (!s.data) return null
  return <p className="t-meta" style={{ marginTop: 8 }}><Users size={12} aria-hidden /> {s.data.orders} paid orders · ticket sales {money(s.data.subtotal)} (service fees paid by buyers: {money(s.data.fees)}). Payouts: your organisation’s Finance tab, or Earnings for personal events.</p>
}

interface Look { tier: TierKey; accent: string | null; design: TicketDesign; perks: string[] }
const lookOf = (t: Partial<TicketType>, name = ''): Look => ({ tier: t.tier ?? guessTier(name || t.name || '', t.kind), accent: t.accent ?? null, design: t.design ?? 'aurora', perks: t.perks ?? [] })

/** The live ticket, pinned at the top of the form while the organiser scrolls through the choices. */
function Preview({ look, name, price, access, admit }: { look: Look; name: string; price: string; access?: AccessMode; admit?: number }) {
  return (
    <div className="tkd-preview" aria-label="Preview of the ticket buyers will see">
      <TicketStub tier={look.tier} accent={look.accent} design={look.design} name={name || 'Ticket name'} price={price} perks={look.perks} access={access} admit={admit}
        stub={<span className="tk-stub-note">PREVIEW</span>} />
    </div>
  )
}

/** Tier, shown as the real stock each one is printed on. Table and Group are offered for group bundles. */
function TierPicker({ look, set, group }: { look: Look; set: (l: Look) => void; group?: boolean }) {
  const keys = [...MAIN_TIERS, ...(group || GROUP_TIERS.includes(look.tier) ? GROUP_TIERS : [])]
  return (
    <div className="tkd-tiers" role="radiogroup" aria-label="Ticket tier">{keys.map(k => (
      <button key={k} type="button" role="radio" aria-checked={look.tier === k} aria-label={TIERS[k].label} data-tier={k} className="tkd-mat" onClick={() => set({ ...look, tier: k })}>
        <span className="tkd-mat-chip" aria-hidden /><b>{TIERS[k].label}</b><small aria-hidden>{TIERS[k].material}</small>
      </button>))}</div>
  )
}

/** Finish, accent and perks. */
function FinishFields({ look, set }: { look: Look; set: (l: Look) => void }) {
  const [perk, setPerk] = useState('')
  const addPerk = () => { const p = perk.trim().slice(0, 40); if (!p || look.perks.length >= 6 || look.perks.includes(p)) return; set({ ...look, perks: [...look.perks, p] }); setPerk('') }
  return (
    <>
      <div className="tkd-label">Finish</div>
      <div className="tkd-finish">{DESIGNS.map(d => <button key={d.id} type="button" aria-pressed={look.design === d.id} onClick={() => set({ ...look, design: d.id })}><b>{d.label}</b><small>{d.hint}</small></button>)}</div>
      <div className="tkd-label">Accent <span className="t-meta">(optional: the stripe and perk marks)</span></div>
      <div className="tkd-swatches">
        <button type="button" className={`tkd-sw none${look.accent ? '' : ' on'}`} aria-label="Use the tier’s own accent" aria-pressed={!look.accent} onClick={() => set({ ...look, accent: null })} />
        {SWATCHES.map(c => <button key={c} type="button" className={`tkd-sw${look.accent === c ? ' on' : ''}`} style={{ background: c }} aria-label={`Accent ${c}`} aria-pressed={look.accent === c} onClick={() => set({ ...look, accent: c })} />)}
        <label className="tkd-sw custom" aria-label="Pick any accent colour"><input type="color" value={look.accent ?? '#6a4cff'} onChange={e => set({ ...look, accent: e.target.value })} /></label>
      </div>
      <div className="tkd-label">Perks <span className="t-meta">(up to 6, e.g. Fast lane, Free drink, Meet & greet)</span></div>
      {look.perks.length > 0 && <div className="tkd-perks">{look.perks.map(p => <button key={p} type="button" className="chip" onClick={() => set({ ...look, perks: look.perks.filter(x => x !== p) })} aria-label={`Remove ${p}`}>{p} ×</button>)}</div>}
      {look.perks.length < 6 && <div className="row" style={{ gap: 6 }}><input className="input grow" aria-label="Add a perk" maxLength={40} value={perk} onChange={e => setPerk(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addPerk() } }} placeholder="Add a perk" /><button type="button" className="btn" onClick={addPerk}>Add</button></div>}
    </>
  )
}

const ACCESS_ICONS: Record<AccessMode, React.ReactNode> = { venue: <MapPin size={18} aria-hidden />, stream: <Radio size={18} aria-hidden />, hybrid: <MapPin size={18} aria-hidden /> }
/** Venue ticket or online ticket: each does one thing, so one person can't use a single ticket in two places at once. */
function AccessPicker({ value, set }: { value: AccessMode; set: (a: AccessMode) => void }) {
  return (
    <div className="tka" role="radiogroup" aria-label="What this ticket includes">{SELLABLE_ACCESS.map(m => (
      <button key={m} type="button" role="radio" aria-checked={value === m} className="tka-opt" onClick={() => set(m)}>
        <span className="tka-ico">{ACCESS_ICONS[m]}</span>
        <b>{ACCESS_LABEL[m]}</b>
        <small>{ACCESS_HINT[m]}{m === 'stream' ? ' A paid online ticket carries a small delivery charge from your share (see the Broadcast tab).' : ''}</small>
      </button>))}</div>
  )
}

function DesignSheet({ t, onClose }: { t: TicketType; onClose: (changed?: boolean) => void }) {
  const [look, setLook] = useState<Look>(lookOf(t))
  const [busy, submit] = useSubmit()
  const save = () => submit(async () => {
    const { error } = await supabase.from('ticket_types').update({ tier: look.tier, accent: look.accent, design: look.design, perks: look.perks }).eq('id', t.id)
    if (error) return toast(isMissingSchema(error) ? 'Ticket design needs the latest database update.' : errMsg(error))
    toast('Ticket design saved'); onClose(true)
  })
  return (
    <Sheet title={`Design: ${t.name}`} onClose={() => onClose()}>
      <div className="tkd">
        <Preview look={look} name={t.name} price={t.price_cents ? money(t.price_cents) : 'Free'} admit={t.kind === 'group' ? t.group_size : 1} />
        <section className="tkd-sec"><h3>Tier</h3><TierPicker look={look} set={setLook} group={t.kind === 'group'} /></section>
        <section className="tkd-sec"><h3>Look</h3><FinishFields look={look} set={setLook} /></section>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button className="btn" onClick={() => onClose()}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save design</button></div>
    </Sheet>
  )
}

function NewTicketType({ eventId, next, onClose, broadcasting }: { eventId: string; next: number; onClose: () => void; broadcasting: boolean }) {
  const [access, setAccess] = useState<AccessMode>('venue')
  const [name, setName] = useState(''), [desc, setDesc] = useState(''), [kind, setKind] = useState<'single' | 'group'>('single')
  const [size, setSize] = useState('4'), [price, setPrice] = useState(''), [qty, setQty] = useState('100'), [max, setMax] = useState('6')
  const [look, setLook] = useState<Look>(lookOf({}, ''))
  const [touched, setTouched] = useState(false)                    // until the organiser picks a tier, follow the name
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const shown = touched ? look : { ...look, tier: guessTier(name, kind) }
  const save = () => submit(async () => {
    const cents = Math.round(parseFloat(price || '0') * 100)
    if (!Number.isFinite(cents) || cents < 0) return setErr('Enter a valid price in rand.')
    if (cents > 0 && cents < 500) return setErr('Paid tickets must cost at least R5.00 (the gateways’ minimum).')
    const row = {
      event_id: eventId, name: name.trim() || TIERS[shown.tier].label, description: desc.trim(), kind, group_size: kind === 'group' ? Math.min(20, Math.max(2, parseInt(size, 10) || 2)) : 1,
      price_cents: cents, quantity_total: Math.max(1, parseInt(qty, 10) || 1), max_per_order: Math.min(20, Math.max(1, parseInt(max, 10) || 1)), sort: next,
      ...(broadcasting ? { access_mode: access } : {}),
    }
    let { error } = await supabase.from('ticket_types').insert({ ...row, tier: shown.tier, accent: shown.accent, design: shown.design, perks: shown.perks })
    if (error && isMissingSchema(error)) ({ error } = await supabase.from('ticket_types').insert(row))        // server before migration 32
    if (error) return setErr(errMsg(error))
    onClose()
  })
  return (
    <Sheet title="New ticket type" onClose={onClose}>
      <div className="tkd">
        <Preview look={shown} name={name || TIERS[shown.tier].label} price={price && parseFloat(price) > 0 ? money(Math.round(parseFloat(price) * 100)) : 'Free'} access={broadcasting ? access : undefined} admit={kind === 'group' ? Math.max(2, parseInt(size, 10) || 2) : 1} />
        <section className="tkd-sec" aria-labelledby="tn-h"><h3 id="tn-h">The ticket</h3>
          <div className="tkd-label">Tier</div>
          <TierPicker look={shown} set={l => { setTouched(true); setLook(l) }} group={kind === 'group'} />
          <Field id="t-name" label="Your own name for it (optional)" hint={`Leave empty and the ticket says ${TIERS[shown.tier].label}.`}><input id="t-name" className="input" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="Golden circle, Table for 4…" /></Field>
          <Field id="t-kind" label="Sold as"><select id="t-kind" className="select" value={kind} onChange={e => setKind(e.target.value as 'single' | 'group')}><option value="single">Individual ticket</option><option value="group">Group bundle (one purchase, several tickets)</option></select></Field>
          {kind === 'group' && <Field id="t-size" label="Tickets per bundle"><input id="t-size" inputMode="numeric" className="input" value={size} onChange={e => setSize(e.target.value.replace(/\D/g, ''))} /></Field>}
          <Field id="t-desc" label="Description (optional)"><input id="t-desc" className="input" value={desc} maxLength={300} onChange={e => setDesc(e.target.value)} placeholder="What’s included, the dress code, the entrance…" /></Field>
        </section>
        <section className="tkd-sec" aria-labelledby="ti-h"><h3 id="ti-h">What it includes</h3>
          {broadcasting ? <><AccessPicker value={access} set={setAccess} /><p className="t-meta" style={{ margin: 0 }}>Selling both? Add a venue ticket and an online ticket as two ticket types.</p></>
            : <p className="t-meta" style={{ margin: 0 }}>Entry at the venue. Want to sell tickets that also include watching online? Set up a broadcast in the Broadcast tab first, then come back here.</p>}
        </section>
        <section className="tkd-sec" aria-labelledby="tp-h"><h3 id="tp-h">Price and quantity</h3>
          <Field id="t-price" label={kind === 'group' ? 'Price per bundle (R)' : 'Price (R)'} hint="0 for free. VYBE’s commission comes out of ticket sales; buyers pay the price you set."><input id="t-price" inputMode="decimal" className="input" value={price} onChange={e => setPrice(e.target.value)} /></Field>
          <div className="row"><div className="grow"><Field id="t-qty" label={kind === 'group' ? 'Bundles for sale' : 'Quantity for sale'}><input id="t-qty" inputMode="numeric" className="input" value={qty} onChange={e => setQty(e.target.value.replace(/\D/g, ''))} /></Field></div>
            <div className="grow"><Field id="t-max" label="Max per order"><input id="t-max" inputMode="numeric" className="input" value={max} onChange={e => setMax(e.target.value.replace(/\D/g, ''))} /></Field></div></div>
        </section>
        <section className="tkd-sec" aria-labelledby="tl-h"><h3 id="tl-h">Look</h3><FinishFields look={shown} set={l => { setTouched(true); setLook(l) }} /></section>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Add</button></div>
    </Sheet>
  )
}

/* ------------------------------------------------------------------ share to feed */
export function ShareToFeed({ e }: { e: EventRow }) {
  const { uid } = useAuth()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [vis, setVis] = useState<'public' | 'friends'>(e.visibility === 'public' ? 'public' : 'friends')
  const [busy, submit] = useSubmit()
  const allowed = e.visibility !== 'invite' || e.host === uid
  const post = () => submit(async () => {
    const { data, error } = await supabase.from('posts').insert({ author: uid, body: text.trim() || `I'm looking at “${e.title}”`, visibility: vis, event_id: e.id }).select('id').single()
    if (error) return toast(errMsg(error))
    screenNow(data?.id)
    playSound('share'); toast('Shared to your feed'); setOpen(false)
  })
  if (!allowed) return null
  return (
    <>
      <button className="btn sm" onClick={() => setOpen(true)}><Share2 size={16} aria-hidden /> Share to feed</button>
      {open && (
        <Sheet title="Share this plan" onClose={() => setOpen(false)}>
          <Field id="sh-text" label="Say something (optional)"><textarea id="sh-text" className="textarea" value={text} maxLength={500} onChange={ev => setText(ev.target.value)} /></Field>
          <Field id="sh-vis" label="Who can see this post"><select id="sh-vis" className="select" value={vis} onChange={ev => setVis(ev.target.value as 'public' | 'friends')}>{e.visibility === 'public' && <option value="public">Public</option>}<option value="friends">Friends</option></select></Field>
          <p className="t-meta" style={{ marginBottom: 12 }}>People still need permission to see the plan itself.</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary" disabled={busy} onClick={post}>Share</button></div>
        </Sheet>
      )}
    </>
  )
}

/* ------------------------------------------------------------------ live */
export function LiveCard({ eventId }: { eventId: string }) {
  const live = useAsync(async () => {
    const { data } = await supabase.from('live_streams').select('id,title,status,scheduled_for,access').eq('event_id', eventId).in('status', ['scheduled', 'live']).order('scheduled_for').limit(3)
    return (data ?? []) as { id: string; title: string; status: string; scheduled_for: string | null; access?: string }[]
  }, [eventId])
  if (!live.data?.length) return null
  return (
    <section className="card" aria-labelledby="live-h" style={{ marginBottom: 16 }}>
      <h2 id="live-h" className="t-section">Live stream</h2>
      {live.data.map(s => (
        <div key={s.id} className="row" style={{ margin: '6px 0' }}>
          <span className="grow t-support">{s.status === 'live' ? '● Live now' : s.scheduled_for ? formatEventTime(s.scheduled_for, Intl.DateTimeFormat().resolvedOptions().timeZone) : 'Scheduled'} · {s.title}{s.access === 'ticket' ? ' · ticket holders' : ''}</span>
          <Link className={`btn sm${s.status === 'live' ? ' primary' : ''}`} to={`/app/live/${s.id}`}>{s.status === 'live' ? 'Watch' : 'Open'}</Link>
        </div>))}
    </section>
  )
}

