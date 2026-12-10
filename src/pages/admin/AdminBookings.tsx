import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsync, useSubmit } from '../../lib/hooks'
import { adminBookingPayments, adminOpenBookings, adminRefunded, adminResolve, fmtWhen, type BookingView } from '../../lib/bookings'
import { money } from '../../lib/tickets'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'

/** Admin → Finance → Bookings: problems reported on paid bookings, and refunds owed to clients. Refunds are paid at the
 *  provider (PayFast / Ozow dashboard) first, then recorded here with the provider's reference. Every action is audited. */
export function AdminBookings() {
  const list = useAsync(() => adminOpenBookings(), [])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="Nothing to do">No reported problems or refunds owed on bookings.</Empty>
  return <ul className="list">{list.data!.map(b => <Row key={b.id} b={b} reload={list.reload} />)}</ul>
}

function Row({ b, reload }: { b: BookingView; reload: () => void }) {
  const [note, setNote] = useState('')
  const [ref, setRef] = useState('')
  const [busy, submit] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => submit(async () => { try { await fn(); toast(ok); reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <li className="item stack" style={{ gap: 8 }}>
      <span className="t-name"><Link to={`/app/bookings/${b.id}`}>{b.title}</Link> · {money(b.price_cents ?? 0)}</span>
      <span className="t-meta">{b.clientP?.display_name ?? 'Client'} booked {b.creatorP?.display_name ?? 'creator'} · {fmtWhen(b.starts_at, b.duration_minutes)}</span>
      {b.status === 'disputed' ? <>
        <p className="notice err" style={{ margin: 0 }}>Problem: “{b.issue_note}”</p>
        <Field id={`ab-n-${b.id}`} label="Resolution (kept in the audit log)"><input id={`ab-n-${b.id}`} className="input" maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></Field>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" disabled={busy} onClick={() => act(() => adminResolve(b.id, true, note), 'Released to the creator')}>Release to creator</button>
          <button className="btn danger" disabled={busy} onClick={() => act(() => adminResolve(b.id, false, note), 'Refund due to the client')}>Refund the client</button>
        </div>
      </> : <>
        <p className="notice" style={{ margin: 0 }}>Refund owed: <strong>{money(b.refund_due_cents)}</strong>{b.cancel_reason ? ` (“${b.cancel_reason}”)` : ''}. Refund each payment below at its provider, then record the reference.</p>
        <Payments id={b.id} />
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field id={`ab-r-${b.id}`} label="Provider refund reference"><input id={`ab-r-${b.id}`} className="input" maxLength={120} value={ref} onChange={e => setRef(e.target.value)} /></Field>
          <button className="btn primary" disabled={busy} onClick={() => act(() => adminRefunded(b.id, ref), 'Refund recorded')}>Mark refunded</button>
        </div>
      </>}
    </li>
  )
}

/** Every payment on a booking (a split booking has one per person), so each is refunded to whoever made it. */
function Payments({ id }: { id: string }) {
  const p = useAsync(() => adminBookingPayments(id).catch(() => null), [id])
  if (!p.data?.length) return null
  return <ul className="list">{p.data.map(x => <li key={x.order} className="item t-meta">@{x.username} paid {money(x.cents)} by {x.provider === 'payfast' ? 'PayFast' : 'Ozow'}{x.provider_ref ? ` · ref ${x.provider_ref}` : ''}{x.share ? ' · share' : ''}</li>)}</ul>
}
