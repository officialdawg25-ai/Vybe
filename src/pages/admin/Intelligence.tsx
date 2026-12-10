import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { AiRefused, embedBatch } from '../../lib/intelligence'

interface Day { day: string; used: number; held: number; requests: number; refused: number }
interface Overview {
  settings: { enabled: boolean; daily_cap: number; reserve: number; free_daily: number; rollover_max_days: number; per_minute: number; bank_max: number; neurons_per_credit: number; updated_at: string }
  today: Day; days: Day[]
  features: { key: string; label: string; model: string; enabled: boolean; pool: string; ceiling: number; today_requests: number; today_neurons: number; avg_neurons: number | null }[]
  models: { id: string; cf_name: string; kind: string; neurons_in_per_m: number; neurons_out_per_m: number; zero_retention: boolean; enabled: boolean; note: string | null }[]
  members_today: number; blocked: number
  failures: { feature: string; error: string; at: string }[]
}
const rpc = async <T,>(fn: string, args: Record<string, unknown> = {}) => { const { data, error } = await supabase.rpc(fn, args); if (error) throw new Error(error.message); return data as T }

/** Admin → Intelligence: today's Neurons (measured, not estimated), switches, and the budget. Every change is audited. */
export default function AdminIntelligence() {
  const o = useAsync(() => rpc<Overview>('ai_admin_overview'), [])
  const [busy, run] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); o.reload() } catch (e) { toast(errMsg(e)) } })
  if (o.loading) return <Spinner />
  if (o.error) return <ErrorState message={o.error} onRetry={o.reload} />
  const d = o.data!
  const s = d.settings
  const pct = Math.min(100, Math.round(((d.today.used + d.today.held) / Math.max(1, s.daily_cap)) * 100))
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Today (UTC)</h2>
        <div className="ai-meter" role="meter" aria-valuemin={0} aria-valuemax={s.daily_cap} aria-valuenow={d.today.used + d.today.held} aria-label="Neurons used today">
          <span style={{ width: `${pct}%` }} />
        </div>
        <p className="t-meta">
          {d.today.used.toLocaleString()} Neurons used{d.today.held ? ` · ${d.today.held} held for requests in progress` : ''} of {s.daily_cap.toLocaleString()} ·{' '}
          {d.today.requests} requests · {d.today.refused} refused at the cap · {d.members_today} members
        </p>
        <p className="t-meta">Cloudflare gives this account 10,000 free Neurons a day. VYBE stops members at {s.daily_cap.toLocaleString()} and keeps {s.reserve.toLocaleString()} in reserve. No paid use is switched on.</p>
        <div className="row" style={{ gap: 8 }}>
          <button className={`btn sm${s.enabled ? '' : ' primary'}`} disabled={busy} onClick={() => act(() => rpc('ai_admin_set', { p_patch: { enabled: !s.enabled } }), s.enabled ? 'All AI switched off' : 'AI switched on')}>
            {s.enabled ? 'Switch all AI off' : 'Switch AI on'}
          </button>
        </div>
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Features</h2>
        <ul className="list">{d.features.map(f => (
          <li key={f.key} className="item row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="grow stack" style={{ gap: 2 }}>
              <span className="t-name">{f.label} {!f.enabled && <span className="t-meta">· off</span>}</span>
              <span className="t-meta">{f.model} · holds {f.ceiling} per request · today {f.today_requests} requests, {f.today_neurons} Neurons{f.avg_neurons != null ? ` · 7-day average ${f.avg_neurons}` : ''}</span>
            </span>
            <button className="btn sm" disabled={busy} onClick={() => act(() => rpc('ai_admin_switch', { p_kind: 'feature', p_id: f.key, p_enabled: !f.enabled }), 'Saved')}>{f.enabled ? 'Switch off' : 'Switch on'}</button>
          </li>))}</ul>
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Models</h2>
        <ul className="list">{d.models.map(m => (
          <li key={m.id} className="item row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="grow stack" style={{ gap: 2 }}>
              <span className="t-name">{m.id} {!m.enabled && <span className="t-meta">· off</span>}</span>
              <span className="t-meta">{m.kind} · {m.neurons_in_per_m.toLocaleString()} in / {m.neurons_out_per_m.toLocaleString()} out Neurons per million tokens{m.zero_retention ? ' · keeps no data' : ''}{m.note ? ` · ${m.note}` : ''}</span>
            </span>
            <button className="btn sm" disabled={busy} onClick={() => act(() => rpc('ai_admin_switch', { p_kind: 'model', p_id: m.id, p_enabled: !m.enabled }), 'Saved')}>{m.enabled ? 'Switch off' : 'Switch on'}</button>
          </li>))}</ul>
      </section>

      <Bank />
      <Matching />

      <Budget s={s} busy={busy} save={p => act(() => rpc('ai_admin_set', { p_patch: p }), 'Budget saved')} />

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Last 14 days</h2>
        {!d.days.length ? <Empty title="No AI use yet" /> : (
          <ul className="list">{d.days.map(x => <li key={x.day} className="item"><span className="t-name">{x.day}</span> <span className="t-meta">{x.used.toLocaleString()} Neurons · {x.requests} requests · {x.refused} refused</span></li>)}</ul>)}
      </section>

      {d.failures.length > 0 && <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Recent failures</h2>
        <ul className="list">{d.failures.map((f, i) => <li key={i} className="item"><span className="t-name">{f.feature}</span> <span className="t-meta">{f.at ? new Date(f.at).toLocaleString() : ''} · {f.error}</span></li>)}</ul>
      </section>}
    </div>
  )
}

function Budget({ s, busy, save }: { s: Overview['settings']; busy: boolean; save: (p: Record<string, number>) => void }) {
  const [v, setV] = useState({ daily_cap: s.daily_cap, reserve: s.reserve, free_daily: s.free_daily, rollover_max_days: s.rollover_max_days, per_minute: s.per_minute,
    bank_credits: Math.floor((s.bank_max ?? 10_000_000_000) / (s.neurons_per_credit || 10)), neurons_per_credit: s.neurons_per_credit ?? 10 })
  const num = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })
  const over = v.daily_cap + v.reserve > 10000
  const bankTooBig = v.bank_credits > 1_000_000_000
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Budget</h2>
      <div className="ai-grid">
        <Field id="ai-cap" label="Members' daily cap (Neurons)"><input id="ai-cap" className="input" inputMode="numeric" value={v.daily_cap} onChange={num('daily_cap')} /></Field>
        <Field id="ai-res" label="Reserve (Neurons)"><input id="ai-res" className="input" inputMode="numeric" value={v.reserve} onChange={num('reserve')} /></Field>
        <Field id="ai-free" label="Each member per day"><input id="ai-free" className="input" inputMode="numeric" value={v.free_daily} onChange={num('free_daily')} /></Field>
        <Field id="ai-roll" label="Days of unused help saved" hint="0 turns saving off"><input id="ai-roll" className="input" inputMode="numeric" value={v.rollover_max_days} onChange={num('rollover_max_days')} /></Field>
        <Field id="ai-pm" label="Requests per member per minute"><input id="ai-pm" className="input" inputMode="numeric" value={v.per_minute} onChange={num('per_minute')} /></Field>
        <Field id="ai-bank" label="Credit bank limit (credits)" hint="Up to 1,000,000,000 credits"><input id="ai-bank" className="input" inputMode="numeric" value={v.bank_credits} onChange={num('bank_credits')} /></Field>
        <Field id="ai-npc" label="Neurons per Studio AI credit"><input id="ai-npc" className="input" inputMode="numeric" value={v.neurons_per_credit} onChange={num('neurons_per_credit')} /></Field>
      </div>
      {over && <p className="t-meta" role="alert">Cap plus reserve can’t be more than the 10,000 free Neurons a day.</p>}
      {bankTooBig && <p className="t-meta" role="alert">The bank holds at most 1,000,000,000 credits.</p>}
      <div><button className="btn primary sm" disabled={busy || over || bankTooBig} onClick={() => { const { bank_credits, ...rest } = v; save({ ...rest, bank_max: bank_credits * v.neurons_per_credit }) }}>Save budget</button></div>
    </section>
  )
}

interface BankView {
  balance: number; held: number; max: number; neurons_per_credit: number; closed_through: string
  days: { day: string; deposited: number; spent: number; spent_plans: number }[]
  by_feature: Record<string, number>
}

/** The VYBE credit bank: each day's unused Neurons, and what VYBE features and Studio plan credits spent from it. */
function Bank() {
  const b = useAsync(() => rpc<BankView>('ai_admin_bank'), [])
  if (b.loading) return <Spinner />
  if (b.error) return <ErrorState message={b.error} onRetry={b.reload} />
  if (!b.data) return null
  const d = b.data
  const spent = Object.entries(d.by_feature)
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">VYBE credit bank</h2>
      <p className="t-name">{Math.floor(d.balance / d.neurons_per_credit).toLocaleString()} credits banked{d.held ? ` · ${d.held.toLocaleString()} Neurons held` : ''} <span className="t-meta">of {Math.floor(d.max / d.neurons_per_credit).toLocaleString()} credits · {d.balance.toLocaleString()} Neurons</span></p>
      <p className="t-meta">Amounts are in credits: 1 credit = {d.neurons_per_credit.toLocaleString()} Neurons, so a day when nothing was used banks the whole 10,000 Neurons as {Math.floor(10000 / d.neurons_per_credit).toLocaleString()} credits.</p>
      <p className="t-meta">Each finished UTC day, whatever nobody used of the free 10,000 is banked here. VYBE features and members’ Studio plan AI credits are paid from it. Cloudflare doesn’t carry unused Neurons over, so the bank is VYBE’s own record of spare capacity: anything paid from it still has to fit inside that day’s free 10,000, and it can never cause paid usage.</p>
      <p className="t-meta">Studio plans (sold through the existing checkout) give their AI credits once a plan is switched on with a price in Admin → Recaps.</p>
      {spent.length > 0 && <p className="t-meta">Spent in the last 30 days: {spent.map(([k, n]) => `${k} ${n.toLocaleString()}`).join(' · ')}</p>}
      {!d.days.length ? <Empty title="Nothing banked yet">The first deposit is made after today ends (UTC).</Empty> : (
        <ul className="list">{d.days.map(x => <li key={x.day} className="item"><span className="t-name">{x.day}</span> <span className="t-meta">+{x.deposited.toLocaleString()} Neurons banked ({Math.floor(x.deposited / d.neurons_per_credit).toLocaleString()} credits) · {x.spent.toLocaleString()} Neurons spent{x.spent_plans ? ` (${x.spent_plans.toLocaleString()} by plan credits)` : ''}</span></li>)}</ul>)}
    </section>
  )
}

/** Discover matching (Phase 4): embeds public profile, community and opportunity text in small batches, paid from the bank. */
function Matching() {
  const [state, setState] = useState<{ left: number; done: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const step = async () => {
    setBusy(true); setMsg('')
    try {
      const r = await embedBatch()
      setState({ left: r.left, done: r.done })
      setMsg(r.stored ? `Updated ${r.stored}.` : 'Everything is up to date.')
    } catch (e) { setMsg(e instanceof AiRefused ? e.message : errMsg(e)) }
    finally { setBusy(false) }
  }
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Discover matching</h2>
      <p className="t-meta">Turns public bios, interests, community and opportunity descriptions (never posts or chats) into embeddings, so Discover can show “Picked for you”. Each tap does one batch of up to 16, paid from the credit bank. Members without an embedding keep the usual suggestions.</p>
      {state && <p className="t-name" aria-live="polite">{state.done.toLocaleString()} matched · {state.left.toLocaleString()} waiting</p>}
      {msg && <p className="t-meta" role="status">{msg}</p>}
      <div><button type="button" className="btn" disabled={busy} onClick={step}>{busy ? 'Updating…' : state ? 'Do the next batch' : 'Update Discover matching'}</button></div>
    </section>
  )
}
