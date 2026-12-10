import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { createStage, fmtStageWhen, myStages } from '../lib/stage'
import { centsFromRand, myCommercialTerms, pct } from '../lib/commercial'
import { localTimeZone, zonedLocalToUtc } from '../lib/format'
import { money } from '../lib/tickets'
import { ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** Creator HQ → Stage: schedule a paid live stage (VYBE STAGE) and see your stages. */
export function CreatorStage() {
  const { uid } = useAuth()
  const nav = useNavigate()
  const d = useAsync(async () => { const [stages, terms] = await Promise.all([myStages(uid!), myCommercialTerms()]); return { stages, terms } }, [uid])
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState('')
  const [price, setPrice] = useState('')
  const [visibility, setVisibility] = useState<'public' | 'friends'>('public')
  const [busy, submit] = useSubmit()
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { stages, terms } = d.data!
  const rate = terms.rates.stage_ticket
  const create = () => submit(async () => {
    if (title.trim().length < 2) return toast('Give your stage a title')
    const cents = centsFromRand(price)
    if (cents == null || cents < 1000 || cents > 500000) return toast('Set a pass price between R10 and R5 000')
    try { const id = await createStage(title.trim(), when ? zonedLocalToUtc(when, localTimeZone()) : null, visibility, cents); toast('Stage created'); nav(`/app/stage/${id}`) } catch (e) { toast(errMsg(e)) }
  })
  const open = stages.filter(s => s.status === 'scheduled' || s.status === 'live')
  const past = stages.filter(s => s.status === 'ended' || s.status === 'cancelled')
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card stack" style={{ gap: 10 }} aria-labelledby="cs-new">
        <h2 id="cs-new" className="t-section">New paid stage</h2>
        <p className="t-support">Go live for fans who buy a pass. You keep {rate == null ? 'your share' : pct(10000 - rate)} of each pass after VYBE’s {pct(rate)} commission on your plan, paid out from Earnings after the stage. If you cancel or never go live, every pass is refunded.</p>
        <Field id="cs-t" label="Title"><input id="cs-t" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Album launch, live" /></Field>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field id="cs-w" label="When (your time zone)" hint="Empty: whenever you go live"><input id="cs-w" type="datetime-local" className="input" value={when} onChange={e => setWhen(e.target.value)} /></Field>
          <Field id="cs-p" label="Pass price (rand)" hint="R10 to R5 000"><input id="cs-p" className="input" inputMode="decimal" style={{ maxWidth: 140 }} value={price} onChange={e => setPrice(e.target.value)} /></Field>
          <Field id="cs-v" label="Who can see it"><select id="cs-v" className="select" value={visibility} onChange={e => setVisibility(e.target.value as 'public' | 'friends')}><option value="public">Everyone</option><option value="friends">Friends</option></select></Field>
        </div>
        <div><button className="btn primary" disabled={busy} onClick={create}>Create stage</button></div>
      </section>
      <StageList title="Your stages" rows={open} empty="No paid stages coming up." />
      {past.length > 0 && <StageList title="Past" rows={past} />}
    </div>
  )
}

function StageList({ title, rows, empty }: { title: string; rows: Awaited<ReturnType<typeof myStages>>; empty?: string }) {
  return (
    <section className="stack" style={{ gap: 8 }} aria-label={title}>
      <h2 className="t-section">{title}</h2>
      {rows.length ? <ul className="list">{rows.map(s => (
        <li key={s.id} className="item"><Link to={`/app/stage/${s.id}`} className="stack" style={{ gap: 2 }}>
          <span className="t-name">{s.title}</span><span className="t-meta">{fmtStageWhen(s)} · Pass {money(s.price_cents ?? 0)}</span>
        </Link></li>))}</ul> : <p className="t-meta">{empty}</p>}
    </section>
  )
}
