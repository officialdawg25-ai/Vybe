import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsync, useSubmit } from '../../lib/hooks'
import { adminOpenPasses, adminPassRefunded, adminResolvePass, type AdminPass } from '../../lib/stage'
import { money } from '../../lib/tickets'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'

/** Admin → Finance → Stage: problems reported on VYBE STAGE passes, and refunds owed to pass holders (a stage that was
 *  cancelled or never went live, or a payment that arrived too late). Refund at the provider first, then record the
 *  provider's reference here. Every action is audited. */
export function AdminStage() {
  const list = useAsync(() => adminOpenPasses(), [])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="Nothing to do">No reported problems or refunds owed on stage passes.</Empty>
  return <ul className="list">{list.data!.map(p => <Row key={p.id} p={p} reload={list.reload} />)}</ul>
}

function Row({ p, reload }: { p: AdminPass; reload: () => void }) {
  const [note, setNote] = useState('')
  const [ref, setRef] = useState('')
  const [busy, submit] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => submit(async () => { try { await fn(); toast(ok); reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <li className="item stack" style={{ gap: 8 }}>
      <span className="t-name"><Link to={`/app/stage/${p.stream_id}`}>{p.live_streams?.title ?? 'Stage'}</Link> · {money(p.price_cents)}</span>
      <span className="t-meta">Stage {p.live_streams?.status ?? ''} · pass bought {new Date(p.created_at).toLocaleDateString()}</span>
      {p.status === 'disputed' ? <>
        <p className="notice err" style={{ margin: 0 }}>Problem: “{p.issue_note}”</p>
        <Field id={`as-n-${p.id}`} label="Resolution (kept in the audit log)"><input id={`as-n-${p.id}`} className="input" maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></Field>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" disabled={busy} onClick={() => act(() => adminResolvePass(p.id, true, note), 'Released to the host')}>Release to host</button>
          <button className="btn danger" disabled={busy} onClick={() => act(() => adminResolvePass(p.id, false, note), 'Refund due to the holder')}>Refund the holder</button>
        </div>
      </> : <>
        <p className="notice" style={{ margin: 0 }}>Refund owed to the pass holder: <strong>{money(p.price_cents)}</strong>. Refund it at the payment provider, then record the reference.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field id={`as-r-${p.id}`} label="Provider refund reference"><input id={`as-r-${p.id}`} className="input" maxLength={120} value={ref} onChange={e => setRef(e.target.value)} /></Field>
          <button className="btn primary" disabled={busy} onClick={() => act(() => adminPassRefunded(p.id, ref), 'Refund recorded')}>Mark refunded</button>
        </div>
      </>}
    </li>
  )
}
