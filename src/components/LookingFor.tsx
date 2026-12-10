import { useState } from 'react'
import { BellPlus, X } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import { deleteIntent, myIntents, saveIntent } from '../lib/network'
import { errMsg, toast } from '../ui'

/** "Looking for": save a search and get a notification when a new public plan or open opportunity matches it. Private to
 *  you, expires after 30 days, and only ever suggests: nothing is booked, joined or sent for you. Hidden without update 99. */
export function LookingFor({ q }: { q: string }) {
  const list = useAsync(myIntents, [])
  const [city, setCity] = useState('')
  const [busy, submit] = useSubmit()
  if (list.data === null || list.error) return null
  const saved = list.data?.find(i => i.what.toLowerCase() === q.toLowerCase())
  const save = () => submit(async () => {
    try { await saveIntent(q, city.trim() || null); toast('Saved. We’ll let you know when something matches.'); list.reload() } catch (e) { toast(errMsg(e)) }
  })
  const del = (id: string) => submit(async () => { try { await deleteIntent(id); list.reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <section className="card stack looking-for" style={{ gap: 8, marginBottom: 12 }} aria-label="Looking for">
      {q.length >= 3 && !saved && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="grow t-support">Tell me when a new plan or opportunity matches “{q}”</span>
          <input className="input lf-city" aria-label="City (optional)" placeholder="City (optional)" maxLength={80} value={city} onChange={e => setCity(e.target.value)} style={{ maxWidth: 160 }} />
          <button className="btn sm" disabled={busy} onClick={save}><BellPlus size={14} aria-hidden /> Tell me</button>
        </div>)}
      {list.data && list.data.length > 0 && (
        <div className="stack" style={{ gap: 4 }}>
          <span className="t-meta">You’re looking for (only you see this)</span>
          <div className="chips">{list.data.map(i => (
            <span key={i.id} className="chip static">{i.what}{i.city ? ` · ${i.city}` : ''}
              <button className="chip-x" aria-label={`Stop looking for ${i.what}`} disabled={busy} onClick={() => del(i.id)}><X size={12} aria-hidden /></button></span>))}</div>
        </div>)}
    </section>
  )
}
