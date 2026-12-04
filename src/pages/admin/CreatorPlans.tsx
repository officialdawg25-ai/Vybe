import { useState } from 'react'
import { useAsync, useSubmit } from '../../lib/hooks'
import { PRODUCTS, adminSetCommission, adminSetPlan, bpsFromPercent, centsFromRand, commercialTerms, pct, priceLabel, rateHistory, type Plan, type Product } from '../../lib/commercial'
import { ErrorState, Field, Spinner, errMsg, toast } from '../../ui'

/** Admin → Finance → Creator plans: subscription prices and what VYBE keeps from creators' sales. The database caps
 *  every rate at 10%, keeps the Free plan free, versions every change and writes it to the audit log. */
export function CreatorPlans() {
  const plans = useAsync(() => commercialTerms(), [])
  const hist = useAsync(() => rateHistory(), [])
  const reload = () => { plans.reload(); hist.reload() }
  if (plans.loading) return <Spinner />
  if (plans.error) return <ErrorState message={plans.error} onRetry={plans.reload} />
  return (
    <div className="stack" style={{ gap: 16 }}>
      <p className="notice">Creators see these prices and rates in Creator HQ → Plans &amp; fees. A rate change starts a new version: sales already made keep the rate they were made at. Rates can be set from 0% to 10%.</p>
      {plans.data!.map(p => <PlanCard key={p.id} p={p} onSaved={reload} />)}
      <section className="card stack" style={{ gap: 8 }} aria-labelledby="cp-h">
        <h2 id="cp-h" className="t-section">Rate history</h2>
        {hist.loading ? <Spinner /> : hist.error ? <ErrorState message={hist.error} onRetry={hist.reload} /> : (
          <div style={{ overflowX: 'auto' }}><table className="fin-table">
            <thead><tr><th>Plan</th><th>Product</th><th>Rate</th><th>From</th><th>Until</th><th>Why</th></tr></thead>
            <tbody>{hist.data!.map(r => (
              <tr key={r.id}><td>{plans.data!.find(p => p.id === r.plan_id)?.name ?? r.plan_id}</td><td>{PRODUCTS.find(x => x[0] === r.product)?.[1]}</td><td>{pct(r.commission_bps)}</td>
                <td>{new Date(r.effective_from).toLocaleDateString()}</td><td>{r.retired_at ? new Date(r.retired_at).toLocaleDateString() : 'Current'}</td><td>{r.note}</td></tr>))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  )
}

function PlanCard({ p, onSaved }: { p: Plan; onSaved: () => void }) {
  const free = p.id === 'creator_free'
  const [name, setName] = useState(p.name)
  const [desc, setDesc] = useState(p.description)
  const [price, setPrice] = useState(p.price_cents == null ? '' : String(p.price_cents / 100))
  const [interval, setInterval] = useState(p.billing_interval)
  const [busy, submit] = useSubmit()
  const save = (active?: boolean) => submit(async () => {
    const cents = price.trim() === '' ? null : centsFromRand(price)
    if (!free && price.trim() !== '' && cents == null) return toast('Enter the price in rand, e.g. 99 or 99.50')
    if (active && !free && cents == null) return toast('Set a price before switching the plan on')
    try {
      await adminSetPlan({ id: p.id, name, description: desc, ...(free ? {} : { price_cents: cents, billing_interval: interval }), ...(active != null && { active }) })
      toast('Plan saved'); onSaved()
    } catch (e) { toast(errMsg(e)) }
  })
  const id = `pl-${p.id}`
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby={id}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h2 id={id} className="t-section grow">{p.name} <span className="t-meta">· {priceLabel(p)} · {p.active ? 'available' : 'off'}</span></h2>
        {!free && <button className="btn sm" disabled={busy} onClick={() => save(!p.active)}>{p.active ? 'Switch off' : 'Switch on'}</button>}
      </div>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id={`${id}-n`} label="Name"><input id={`${id}-n`} className="input" maxLength={60} value={name} onChange={e => setName(e.target.value)} /></Field>
        {!free && <Field id={`${id}-p`} label="Price (rand)" hint="Including VAT"><input id={`${id}-p`} className="input" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="e.g. 99" /></Field>}
        {!free && <Field id={`${id}-i`} label="Billed"><select id={`${id}-i`} className="input" value={interval} onChange={e => setInterval(e.target.value as 'month' | 'year')}><option value="month">Monthly</option><option value="year">Yearly</option></select></Field>}
      </div>
      <Field id={`${id}-d`} label="Description"><textarea id={`${id}-d`} className="input" rows={2} maxLength={500} value={desc} onChange={e => setDesc(e.target.value)} /></Field>
      {free && <p className="t-meta">The Free plan always stays free and available.</p>}
      <div><button className="btn primary" disabled={busy} onClick={() => save()}>Save plan</button></div>
      <h3 className="t-name">Commission VYBE keeps</h3>
      <ul className="list">{PRODUCTS.map(([k, l]) => <RateRow key={k} plan={p.id} product={k} label={l} bps={p.rates[k] ?? null} onSaved={onSaved} />)}</ul>
    </section>
  )
}

function RateRow({ plan, product, label, bps, onSaved }: { plan: string; product: Product; label: string; bps: number | null; onSaved: () => void }) {
  const [edit, setEdit] = useState(false)
  const [val, setVal] = useState(bps == null ? '' : String(bps / 100))
  const [note, setNote] = useState('')
  const [busy, submit] = useSubmit()
  const save = () => submit(async () => {
    const next = bpsFromPercent(val)
    if (next == null) return toast('Enter a rate from 0 to 10 (%)')
    if (!note.trim()) return toast('Say why the rate is changing')
    try { await adminSetCommission(plan, product, next, note); toast(`${label}: ${pct(next)}`); setEdit(false); setNote(''); onSaved() } catch (e) { toast(errMsg(e)) }
  })
  const id = `r-${plan}-${product}`
  return (
    <li className="item stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8 }}><span className="grow">{label}</span><strong>{pct(bps)}</strong>
        <button className="btn sm ghost" onClick={() => setEdit(!edit)} aria-expanded={edit}>{edit ? 'Cancel' : 'Change'}</button></div>
      {edit && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field id={`${id}-v`} label="New rate (%)"><input id={`${id}-v`} className="input" inputMode="decimal" value={val} onChange={e => setVal(e.target.value)} style={{ maxWidth: 110 }} /></Field>
          <Field id={`${id}-w`} label="Why (kept in the history)"><input id={`${id}-w`} className="input" maxLength={500} value={note} onChange={e => setNote(e.target.value)} /></Field>
          <button className="btn primary" disabled={busy} onClick={save}>Set rate</button>
        </div>
      )}
    </li>
  )
}
