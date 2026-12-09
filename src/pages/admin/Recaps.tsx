import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { myStudio, priceText, stateLabel, type State, type Tier } from '../../lib/recaps'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'

interface Overview {
  experiences_by_state: Record<string, number>; experiences_by_source: Record<string, number>; hidden: number; members_active: number
  assets_by_status: Record<string, number>; versions: number; jobs_by_status: Record<string, number>; job_cost_cents_reported: number | null
  entitlements_current: Record<string, number>
  recent: { id: string; short_code: string; title: string; state: State; source: string; visibility: string; hidden: boolean; created_at: string; owner: { username: string; display_name: string }; members: number; assets: number; reports: number }[]
  failed_jobs: { id: number; kind: string; recap_id: string; error: string | null; at: string }[]
}
const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw new Error(error.message); return data as T }
const pairs = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1])

/** Admin → Recaps: real totals (nothing estimated), moderation, Studio tiers and grants. Every action is audited. */
export default function AdminRecaps() {
  const o = useAsync(() => rpc<Overview>('recaps_admin_overview'), [])
  const [busy, run] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); o.reload() } catch (e) { toast(errMsg(e)) } })
  if (o.loading) return <Spinner />
  if (o.error) return <ErrorState message={o.error} onRetry={o.reload} />
  const d = o.data!
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Totals</h2>
        <div className="rcp-admin-stats">
          <Stat label="Experiences" rows={pairs(d.experiences_by_state).map(([k, n]) => [stateLabel(k as State), n])} />
          <Stat label="Started from" rows={pairs(d.experiences_by_source)} />
          <Stat label="Photos and videos" rows={pairs(d.assets_by_status)} />
          <Stat label="Other" rows={[['Active members', d.members_active], ['Published versions', d.versions], ['Hidden by VYBE', d.hidden]]} />
          <Stat label="Studio plans in force" rows={pairs(d.entitlements_current)} empty="Nobody has a paid or granted plan" />
          <Stat label="Work done" rows={pairs(d.jobs_by_status)} empty="No jobs yet" />
        </div>
        <p className="t-meta">Provider costs reported: {d.job_cost_cents_reported == null ? 'none (no paid processing is connected)' : `R${(d.job_cost_cents_reported / 100).toFixed(2)}`}.</p>
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Latest experiences</h2>
        {!d.recent.length ? <Empty title="No experiences yet" /> : (
          <ul className="list">{d.recent.map(x => (
            <li key={x.id} className="item row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <span className="grow stack" style={{ gap: 2 }}>
                <Link to={`/app/recaps/${x.short_code}`} className="t-name">{x.title}</Link>
                <span className="t-meta">{stateLabel(x.state)} · {x.source} · {x.visibility} · {x.members} people · {x.assets} items · by {x.owner.display_name || x.owner.username}{x.reports ? ` · ${x.reports} reports` : ''}{x.hidden ? ' · hidden' : ''}</span>
              </span>
              <button className="btn sm" disabled={busy} onClick={() => act(() => rpc('experience_moderate', { p_experience: x.id, p_hide: !x.hidden }), x.hidden ? 'Shown again' : 'Hidden')}>{x.hidden ? 'Unhide' : 'Hide'}</button>
            </li>))}</ul>)}
      </section>

      {d.failed_jobs.length > 0 && <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Failed jobs</h2>
        <ul className="list">{d.failed_jobs.map(j => <li key={j.id} className="item"><span className="t-name">{j.kind}</span> <span className="t-meta">{new Date(j.at).toLocaleString()} · {j.error ?? 'no detail'}</span></li>)}</ul>
      </section>}

      <Tiers />
      <Grant />
    </div>
  )
}

function Stat({ label, rows, empty = 'None' }: { label: string; rows: (readonly [string, number] | [string, number])[]; empty?: string }) {
  return (
    <div className="card stack" style={{ gap: 4 }}>
      <strong>{label}</strong>
      {rows.length ? rows.map(([k, n]) => <span key={k} className="row between t-meta"><span>{k}</span><b>{n.toLocaleString()}</b></span>) : <span className="t-meta">{empty}</span>}
    </div>
  )
}

function Tiers() {
  const s = useAsync(() => myStudio(), [])
  if (s.loading) return <Spinner />
  if (s.error) return <ErrorState message={s.error} onRetry={s.reload} />
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Studio tiers</h2>
      <p className="t-meta">Prices and limits are data, not code. Paid tiers are off until the owner approves selling them; turning one on does not take payment by itself (there is no Studio checkout yet).</p>
      {s.data!.tiers.map(t => <TierRow key={t.id} t={t} reload={s.reload} />)}
    </section>
  )
}

function TierRow({ t, reload }: { t: Tier; reload: () => void }) {
  const [price, setPrice] = useState(t.price_cents == null ? '' : String(t.price_cents / 100))
  const [limits, setLimits] = useState(JSON.stringify(t.limits))
  const [active, setActive] = useState(t.active)
  const [busy, run] = useSubmit()
  const save = () => run(async () => {
    try {
      const l = JSON.parse(limits)
      await rpc('studio_plan_update', { p_plan: t.id, p_price_cents: price === '' ? null : Math.round(Number(price) * 100), p_limits: l, p_active: active })
      toast('Saved'); reload()
    } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="card stack" style={{ gap: 6 }}>
      <strong>{t.name} · {priceText(t.price_cents)}{t.active ? '' : ' · off'}</strong>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Field id={`tp-${t.id}`} label="Price (R per 30 days)"><input id={`tp-${t.id}`} className="input" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Priced with them" /></Field>
        <label className="row t-meta" style={{ gap: 6 }}><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> On sale</label>
      </div>
      <Field id={`tl-${t.id}`} label="Limits (JSON)"><input id={`tl-${t.id}`} className="input" value={limits} onChange={e => setLimits(e.target.value)} /></Field>
      <button className="btn sm" disabled={busy} onClick={() => { if (!active || t.active || t.price_cents === 0 || confirm(`Put ${t.name} on sale? Only do this with the owner's approval.`)) save() }}>Save</button>
    </div>
  )
}

function Grant() {
  const [username, setUsername] = useState('')
  const [plan, setPlan] = useState('studio_starter')
  const [days, setDays] = useState('30')
  const [note, setNote] = useState('')
  const [busy, run] = useSubmit()
  const go = () => run(async () => {
    try {
      const { data, error } = await supabase.from('profiles').select('id').ilike('username', username.trim().replace(/^@/, '')).maybeSingle()
      if (error || !data) throw new Error('No one with that username')
      await rpc('studio_grant', { p_user: (data as { id: string }).id, p_plan: plan, p_days: Number(days), p_note: note })
      toast('Granted'); setUsername(''); setNote('')
    } catch (e) { toast(errMsg(e)) }
  })
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Grant a Studio plan</h2>
      <p className="t-meta">For pilots, partners and support. No money changes hands; the grant is audited.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Field id="sg-u" label="Username"><input id="sg-u" className="input" value={username} onChange={e => setUsername(e.target.value)} /></Field>
        <Field id="sg-p" label="Plan"><select id="sg-p" className="input" value={plan} onChange={e => setPlan(e.target.value)}>
          {['studio_starter', 'studio_plus', 'studio_pro', 'studio_organiser'].map(p => <option key={p} value={p}>{p.replace('studio_', '')}</option>)}</select></Field>
        <Field id="sg-d" label="Days"><input id="sg-d" className="input" inputMode="numeric" value={days} onChange={e => setDays(e.target.value)} /></Field>
      </div>
      <Field id="sg-n" label="Note"><input id="sg-n" className="input" value={note} maxLength={300} onChange={e => setNote(e.target.value)} /></Field>
      <button className="btn sm" disabled={busy || !username.trim()} onClick={go}>Grant</button>
    </section>
  )
}
