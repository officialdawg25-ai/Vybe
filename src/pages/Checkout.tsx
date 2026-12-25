import { useEffect, useState } from 'react'
import { PayConsent } from '../components/PayConsent'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, CircleAlert, Clock } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { money, newIdempotencyKey, type Provider } from '../lib/tickets'
import { payForPlan, planOffer, planOrder, type PlanKind, type PlanOrder } from '../lib/checkout'
import { ProviderLogo } from '../components/brand/PaymentMarks'
import { ErrorState, Spinner, errMsg } from '../ui'

const KIND_LABEL: Record<PlanKind, string> = { studio: 'Studio plan', creator: 'Creator plan', community: 'Community plan' }
const back = (kind: PlanKind, communityId?: string) => kind === 'studio' ? '/app/recaps?tab=plan' : kind === 'creator' ? '/app/hq' : communityId ? `/app/communities/${communityId}` : '/app/communities'
const period = (days: number) => days === 365 ? '1 year' : `${days} days`

/** /app/checkout/plan/:kind/:id — what you are buying, for how long, and how to pay. */
export function PlanCheckout() {
  const { kind = 'studio', id = '' } = useParams() as { kind: PlanKind; id: string }
  const offer = useAsync(() => planOffer(kind, id), [kind, id])
  const [provider, setProvider] = useState<Provider>('payfast')
  const [agreed, setAgreed] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  const [busy, setBusy] = useState(false), [err, setErr] = useState('')
  const pay = async () => {
    if (busy) return
    setBusy(true); setErr('')
    try { await payForPlan(kind, id, provider, key) } catch (e) { setErr(errMsg(e)); setKey(newIdempotencyKey()); setBusy(false) }
  }
  const o = offer.data
  return (
    <div className="stack co-page" style={{ gap: 12 }}>
      <header className="row" style={{ alignItems: 'center' }}><Link className="icon-btn" to={back(kind, o?.community?.id)} aria-label="Back"><ArrowLeft size={22} /></Link><h1 className="t-title">Checkout</h1></header>
      {offer.loading ? <Spinner /> : offer.error ? <ErrorState message={offer.error} onRetry={offer.reload} /> : o && (
        <>
          <section className="card stack" style={{ gap: 6 }} aria-labelledby="co-what">
            <span className="t-meta">{KIND_LABEL[kind]}{o.community ? ` · ${o.community.name}` : ''}</span>
            <h2 id="co-what" className="t-section">{o.name}</h2>
            {o.description && <p className="t-support">{o.description}</p>}
            {!!o.benefits?.length && <ul className="cxt-benefits">{o.benefits.map(b => <li key={b}>{b}</li>)}</ul>}
            <div className="co-sum" role="group" aria-label="Order summary">
              <div className="row between"><span>{o.name} · {period(o.period_days)}</span><b>{money(o.price_cents)}</b></div>
              <div className="row between co-total"><span>Total</span><b>{money(o.price_cents)}</b></div>
            </div>
            <p className="t-meta">One payment for {period(o.period_days)}. Nothing renews by itself; paying again adds time on top.</p>
          </section>
          {!o.on_sale ? <p className="notice" role="status">{o.reason ?? 'This plan isn’t on sale yet.'}</p> : (
            <section className="card stack" style={{ gap: 10 }} aria-labelledby="co-how">
              <h2 id="co-how" className="t-section">Pay with</h2>
              <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="Payment method">
                {(['payfast', 'ozow'] as Provider[]).map(p => (
                  <label key={p} className={`cp-opt${provider === p ? ' on' : ''}`}>
                    <input type="radio" name="provider" checked={provider === p} onChange={() => setProvider(p)} style={{ accentColor: 'var(--brand)', width: 20, height: 20 }} />
                    <span className="grow"><ProviderLogo provider={p} height={18} /><span className="t-meta" style={{ display: 'block' }}>{p === 'payfast' ? 'Card or instant EFT' : 'Instant EFT from your bank'}</span></span>
                  </label>))}
              </div>
              {err && <p className="error" role="alert">{err}</p>}
              <PayConsent kind="plan" agreed={agreed} onAgreed={setAgreed} disabled={busy} />
              <button className="btn primary block" disabled={busy || !agreed} onClick={pay}>{busy ? 'Opening payment…' : `Pay ${money(o.price_cents)}`}</button>
              <p className="t-meta">You’ll be taken to the payment provider’s page. Your card or bank details never touch VYBE.</p>
            </section>
          )}
        </>
      )}
    </div>
  )
}

/** /app/checkout/:id — where the payment provider sends you back. Shows what the server recorded, not what the URL says. */
export function CheckoutResult() {
  const { id = '' } = useParams()
  const [sp] = useSearchParams()
  const cancelled = sp.get('cancelled') === '1'
  const [tries, setTries] = useState(0)
  const order = useAsync<PlanOrder | null>(() => planOrder(id), [id, tries])
  const o = order.data
  // The provider's notification can arrive a few seconds after you are back: look again for up to a minute.
  useEffect(() => {
    if (cancelled || !o || o.status !== 'pending' || tries >= 12) return
    const t = window.setTimeout(() => setTries(n => n + 1), 5000)
    return () => window.clearTimeout(t)
  }, [o, tries, cancelled])
  return (
    <div className="stack co-page" style={{ gap: 12 }}>
      <header className="row" style={{ alignItems: 'center' }}><Link className="icon-btn" to="/app" aria-label="Back"><ArrowLeft size={22} /></Link><h1 className="t-title">Your order</h1></header>
      {order.loading && !o ? <Spinner /> : order.error ? <ErrorState message={order.error} onRetry={order.reload} /> : !o ? <p className="t-support">Order not found.</p> : (
        <section className="card stack" style={{ gap: 8 }} aria-live="polite">
          {o.status === 'paid' ? <p className="co-state ok"><Check size={20} aria-hidden /> Paid. Your {KIND_LABEL[o.plan_kind].toLowerCase()} is active.</p>
            : cancelled || o.status === 'cancelled' ? <p className="co-state"><CircleAlert size={20} aria-hidden /> Payment cancelled. You haven’t been charged.</p>
            : o.status === 'failed' || o.status === 'expired' ? <p className="co-state bad"><CircleAlert size={20} aria-hidden /> The payment didn’t go through. You haven’t been charged.</p>
            : <p className="co-state"><Clock size={20} aria-hidden /> {tries >= 12 ? 'We haven’t received the confirmation yet. If you paid, your plan starts as soon as your bank confirms; it’s safe to leave this page.' : 'Confirming your payment with the provider…'}</p>}
          <div className="row between"><span className="t-meta">{KIND_LABEL[o.plan_kind]} · {period(o.period_days)} · {o.provider === 'ozow' ? 'Ozow' : 'PayFast'}</span><b>{money(o.total_cents)}</b></div>
          <Link className="btn" to={o.plan_kind === 'studio' ? '/app/recaps?tab=plan' : o.plan_kind === 'creator' ? '/app/hq' : '/app/communities'}>Done</Link>
        </section>
      )}
    </div>
  )
}
