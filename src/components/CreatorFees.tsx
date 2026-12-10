import { Link } from 'react-router-dom'
import { useAsync } from '../lib/hooks'
import { PRODUCTS, commercialTerms, myCommercialTerms, pct, priceLabel } from '../lib/commercial'
import { ErrorState, Spinner } from '../ui'

/** Creator HQ → Plans & fees: what the creator is on and exactly what VYBE keeps from each kind of sale, read from the
 *  server (the same numbers the server will use). A plan an admin has put on sale (active, with a price) can be bought at
 *  checkout, once per period. */
export function CreatorFees() {
  const d = useAsync(async () => { const [mine, plans] = await Promise.all([myCommercialTerms(), commercialTerms()]); return { mine, plans } }, [])
  if (d.loading) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { mine, plans } = d.data!
  const current = plans.find(p => p.id === mine.plan)
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card stack" style={{ gap: 8 }} aria-labelledby="fees-now">
        <h2 id="fees-now" className="t-section">Your plan: {current?.name ?? 'Free'}</h2>
        <p className="t-support">When you sell through VYBE, this is the share VYBE keeps. You keep the rest, minus the payment provider’s fee shown at checkout.</p>
        <ul className="list">{PRODUCTS.map(([k, l]) => {
          const bps = mine.rates[k]
          return <li key={k} className="item row" style={{ gap: 8 }}><span className="grow">{l}</span><span className="t-meta">You keep {bps == null ? '—' : pct(10000 - bps)}</span><strong>{pct(bps)}</strong></li>
        })}</ul>
      </section>
      {plans.length > 1 && (
        <section className="stack" style={{ gap: 8 }} aria-labelledby="fees-all">
          <h2 id="fees-all" className="t-section">All creator plans</h2>
          <div className="hq-plans">{plans.map(p => (
            <article key={p.id} className={`card stack${p.id === mine.plan ? ' hq-plan-on' : ''}`} style={{ gap: 6 }}>
              <span className="t-name">{p.name}{p.id === mine.plan && <span className="t-meta"> · your plan</span>}</span>
              <strong>{priceLabel(p)}</strong>
              {p.description && <span className="t-meta">{p.description}</span>}
              <ul className="t-support" style={{ margin: 0, paddingLeft: 18 }}>{PRODUCTS.map(([k, l]) => <li key={k}>{l}: {pct(p.rates[k])}</li>)}</ul>
              {p.id !== mine.plan && p.active && (p.price_cents ?? 0) > 0 && <Link className="btn sm primary" style={{ alignSelf: 'flex-start' }} to={`/app/checkout/plan/creator/${p.id}`}>Get {p.name}</Link>}
            </article>))}</div>
          <p className="t-meta">Paid plans are bought at checkout, once per period; nothing renews by itself.</p>
        </section>
      )}
    </div>
  )
}
