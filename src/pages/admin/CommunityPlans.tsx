import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsync, useSubmit } from '../../lib/hooks'
import { planPrice, planQueue, plansForSale, reviewPlan, setOnSale } from '../../lib/communities'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../../ui'

/**
 * Admin → Community plans: membership plans owners sent for review (Communities Phase 8). Approving checks the price,
 * wording and what it unlocks; it does NOT put anything on sale. An approved plan goes on sale only when an admin puts
 * it on sale here, and only while a "Community plans" commission rate is set (Commercial). Editing a plan takes it off sale.
 */
export default function AdminCommunityPlans() {
  const q = useAsync(() => planQueue(), [])
  const sale = useAsync(() => plansForSale(), [])
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, run] = useSubmit()
  const decide = (id: string, approve: boolean) => run(async () => {
    try { await reviewPlan(id, approve, notes[id]?.trim() || null); toast(approve ? 'Plan approved (still not on sale)' : 'Plan declined'); q.reload(); sale.reload() } catch (e) { toast(errMsg(e)) }
  })
  const toggleSale = (id: string, on: boolean) => run(async () => {
    try { await setOnSale(id, on); toast(on ? 'On sale: members can now pay for this plan' : 'Taken off sale'); sale.reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="notice" role="status">Approving a plan does not sell it. A plan is sold only after you put it on sale below, and only while a “Community plans” commission rate is set.</p>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={q.error} onRetry={q.reload} />
        : !q.data?.length ? <Empty title="Nothing to review">Plans that community owners send for review appear here.</Empty>
        : <ul className="list">{q.data.map(p => (
          <li key={p.id} className="item stack" style={{ gap: 6, alignItems: 'stretch' }}>
            <div className="row between"><strong>{p.name}</strong><span className="t-name">{planPrice(p)}</span></div>
            <span className="t-meta">From <Link to={`/app/communities/${p.community.id}`}>{p.community.name}</Link> · sent {new Date(p.updated_at).toLocaleDateString()}</span>
            {p.description && <p className="t-support">{p.description}</p>}
            {p.benefits.length > 0 && <ul className="cxt-benefits">{p.benefits.map(b => <li key={b}>{b}</li>)}</ul>}
            <input className="input" aria-label={`Note to the owner about ${p.name}`} placeholder="Note to the owner (optional)" value={notes[p.id] ?? ''} onChange={e => setNotes(n => ({ ...n, [p.id]: e.target.value }))} />
            <div className="row" style={{ gap: 8 }}>
              <button className="btn sm primary" disabled={busy} onClick={() => decide(p.id, true)}>Approve</button>
              <button className="btn sm ghost" disabled={busy} onClick={() => decide(p.id, false)}>Decline</button>
            </div>
          </li>))}</ul>}
      <h2 className="t-section" style={{ marginTop: 12 }}>Approved plans</h2>
      {sale.loading && !sale.data ? <Spinner /> : sale.error ? <ErrorState message={sale.error} onRetry={sale.reload} />
        : !sale.data?.length ? <p className="t-support">No approved plans yet.</p>
        : <ul className="list">{sale.data.map(p => (
          <li key={p.id} className="item row between" style={{ gap: 8 }}>
            <span className="stack" style={{ gap: 2 }}><strong>{p.name}</strong><span className="t-meta">{planPrice(p)} · <Link to={`/app/communities/${p.community.id}`}>{p.community.name}</Link>{p.on_sale ? ' · on sale' : ''}</span></span>
            <button className={`btn sm${p.on_sale ? ' ghost' : ' primary'}`} disabled={busy} onClick={() => (p.on_sale || confirm(`Put ${p.name} on sale? Members of ${p.community.name} will be able to pay for it.`)) && toggleSale(p.id, !p.on_sale)}>{p.on_sale ? 'Take off sale' : 'Put on sale'}</button>
          </li>))}</ul>}
    </div>
  )
}
