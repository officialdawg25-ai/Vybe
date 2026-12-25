import { useEffect, useState } from 'react'
import { useAsync } from '../../lib/hooks'
import { money } from '../../lib/finance'
import { BROADCAST_OFF, setSettings, usage, type BroadcastSettings } from '../../lib/broadcast'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'

/**
 * Finance → Broadcasts: what event broadcasting delivered (viewer minutes, from VYBE's own session records), what the
 * delivery charge brought in (from the priced orders), and the pricing settings. Cloudflare's own invoice is the bill;
 * the minutes here are VYBE's measure of it, not a copy of it.
 */
export function AdminBroadcasts() {
  const u = useAsync(() => usage(), [])
  if (u.loading) return <Spinner />
  if (u.error === BROADCAST_OFF) return <Empty title="Broadcasting isn’t on this server yet">Apply database update 127.</Empty>
  if (u.error) return <ErrorState message={u.error} onRetry={u.reload} />
  const d = u.data!
  const charges = new Map(d.delivery_charges.map(c => [c.month, c]))
  return (
    <>
      <section className="card" aria-labelledby="bcu" style={{ marginBottom: 16 }}>
        <h2 id="bcu" className="t-section">Delivery</h2>
        <p className="t-meta">{d.live_now} broadcast{d.live_now === 1 ? '' : 's'} live now. Minutes are counted from viewers’ heartbeats; check them against the Cloudflare Stream invoice (delivery is billed per minute watched).</p>
        {!d.months.length ? <p className="t-support">No broadcasts watched yet.</p> : <div className="fin-scroll"><table className="table">
          <thead><tr><th>Month</th><th>Broadcasts</th><th>Viewers</th><th>Minutes watched</th><th>Delivery charges</th></tr></thead>
          <tbody>{d.months.map(m => { const c = charges.get(m.month); return (
            <tr key={m.month}><td>{m.month}</td><td>{m.broadcasts}</td><td>{m.viewers}</td><td>{m.viewer_minutes.toLocaleString()}</td><td>{c ? `${money(c.cents)} (${c.tickets} tickets)` : '–'}</td></tr>) })}</tbody>
        </table></div>}
      </section>
      <SettingsCard s={d.settings} onSaved={u.reload} />
    </>
  )
}

function SettingsCard({ s, onSaved }: { s: BroadcastSettings; onSaved: () => void }) {
  const [fee, setFee] = useState((s.delivery_fee_cents / 100).toFixed(2)), [cap, setCap] = useState(String(s.free_viewer_cap))
  const [days, setDays] = useState(String(s.max_replay_days)), [per, setPer] = useState(String(s.max_per_event))
  const [busy, setBusy] = useState(false)
  useEffect(() => { setFee((s.delivery_fee_cents / 100).toFixed(2)); setCap(String(s.free_viewer_cap)); setDays(String(s.max_replay_days)); setPer(String(s.max_per_event)) }, [s])
  const save = async () => {
    const cents = Math.round(parseFloat(fee) * 100)
    if (!Number.isFinite(cents)) return toast('Enter the delivery charge in rand')
    setBusy(true)
    try { await setSettings({ delivery_fee_cents: cents, free_viewer_cap: Number(cap), max_replay_days: Number(days), max_per_event: Number(per) }); toast('Saved'); onSaved() }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <section className="card" aria-labelledby="bcs">
      <h2 id="bcs" className="t-section">Broadcast pricing</h2>
      <p className="t-meta">Changes apply to new orders only. The terms promise organisers 30 days’ notice before the delivery charge changes.</p>
      <Field id="bcs-fee" label="Delivery charge per paid online-only ticket (R)" hint="Taken from the organiser’s share, on top of the usual commission. 0 to 50."><input id="bcs-fee" className="input" inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} /></Field>
      <Field id="bcs-cap" label="Free viewers at once, per free broadcast" hint="Ticket holders are never limited. 0 to 100 000."><input id="bcs-cap" className="input" inputMode="numeric" value={cap} onChange={e => setCap(e.target.value.replace(/\D/g, ''))} /></Field>
      <Field id="bcs-days" label="Longest replay (days)" hint="0 to 30"><input id="bcs-days" className="input" inputMode="numeric" value={days} onChange={e => setDays(e.target.value.replace(/\D/g, ''))} /></Field>
      <Field id="bcs-per" label="Broadcasts per event" hint="1 to 10"><input id="bcs-per" className="input" inputMode="numeric" value={per} onChange={e => setPer(e.target.value.replace(/\D/g, ''))} /></Field>
      <button type="button" className="btn primary" disabled={busy} onClick={save}>Save</button>
    </section>
  )
}
