import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsync, useSubmit } from '../../lib/hooks'
import { planPrice, planQueue, reviewPlan } from '../../lib/communities'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../../ui'

/**
 * Admin → Community plans: membership plans owners sent for review (Communities Phase 8). Approving checks the price,
 * wording and what it unlocks; it does NOT put anything on sale. Selling needs checkout connected with separate approval.
 */
export default function AdminCommunityPlans() {
  const q = useAsync(() => planQueue(), [])
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, run] = useSubmit()
  const decide = (id: string, approve: boolean) => run(async () => {
    try { await reviewPlan(id, approve, notes[id]?.trim() || null); toast(approve ? 'Plan approved (still not on sale)' : 'Plan declined'); q.reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="notice" role="status">Approving a plan does not sell it. No payment is taken for community plans until checkout is connected with your explicit approval.</p>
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
    </div>
  )
}
