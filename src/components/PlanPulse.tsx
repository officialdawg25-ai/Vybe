import { useState } from 'react'
import { Check, CheckCircle2, Circle, ListChecks, Plus, Trash2, UserPlus, Vote, Wallet } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { Avatar, Sheet, errMsg, toast } from '../ui'
import { useAuth } from '../auth/AuthProvider'
import {
  STAGES, STAGE_TEXT, addCost, addDecision, addTask, closeDecision, deleteCost, loadPulse, rands, setTask, until, vote,
  type PulseDecision, type Stage,
} from '../lib/plans'
import './planpulse.css'

/** The lifecycle as eight named steps; the current one is marked. Worked out by the server, never a progress number. */
export function StageTrail({ stage }: { stage: Stage }) {
  if (stage === 'cancelled') return null
  const at = STAGES.indexOf(stage)
  return (
    <div className="pl-stage">
      <ol className="pl-trail" aria-label="Where this plan is">
        {STAGES.map((s, i) => (
          <li key={s} className={i < at ? 'past' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
            <span className="dot" aria-hidden /><span className="lbl">{STAGE_TEXT[s][0]}</span>
          </li>
        ))}
      </ol>
      <p className="pl-stage-now"><b>{STAGE_TEXT[stage][0]}.</b> {STAGE_TEXT[stage][1]}</p>
    </div>
  )
}

/** VYBE Pulse: decide, divide the jobs and note costs together. Only people taking part see it (enforced by RLS). */
export function PlanPulse({ eventId, reloadKey, organiser, hasGroup, onInvite }: { eventId: string; reloadKey?: unknown
  /** This member runs the plan, and whether anyone else is on it: only then are the “create” actions offered. */
  organiser?: boolean; hasGroup?: boolean; onInvite?: () => void }) {
  const { uid } = useAuth()
  const p = useAsync(() => loadPulse(eventId), [eventId, reloadKey])
  const [ask, setAsk] = useState(false)
  const [taskText, setTaskText] = useState('')
  const [cost, setCost] = useState(false)
  const [busy, setBusy] = useState('')
  const [picked, setTab] = useState<'decide' | 'jobs' | 'costs' | null>(null)
  const pulse = p.data
  if (!pulse) return null
  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key)
    try { await fn(); if (ok) toast(ok); p.reload() } catch (e) { toast(errMsg(e)) } finally { setBusy('') }
  }
  const stage = pulse.stage
  const decisions = pulse.decisions ?? [], tasks = pulse.tasks ?? [], costs = pulse.costs ?? []
  const any = decisions.length + tasks.length + costs.length > 0
  const lead = Boolean(organiser || pulse.role === 'host')
  const edit = Boolean(pulse.can_edit && pulse.enabled)
  const make = edit && lead && Boolean(hasGroup)
  // Nothing to take part in and nobody to plan with: the event page stays about the event.
  if (!pulse.role) return stage ? <section className="pl-pulse" id="pulse" aria-label="Plan stage"><StageTrail stage={stage} /></section> : null
  if (!any && !lead) return null
  if (!any && !hasGroup) return onInvite ? (
    <section className="pl-pulse pl-alone" id="pulse" aria-label="Planning together">
      <UserPlus size={20} aria-hidden /><span className="grow"><b>Plan it together</b><small>Invite people to vote, share jobs and split costs.</small></span>
      <button type="button" className="btn sm" onClick={onInvite}>Invite</button>
    </section>
  ) : null
  const open = decisions.filter(d => !d.closed_at)
  const done = decisions.filter(d => d.closed_at)
  const tabs = ([
    { id: 'decide', label: 'Decide', icon: Vote, n: open.length, has: decisions.length },
    { id: 'jobs', label: 'Jobs', icon: ListChecks, n: tasks.filter(t => !t.done_at).length, has: tasks.length },
    { id: 'costs', label: 'Costs', icon: Wallet, n: costs.length, has: costs.length },
  ] as const).filter(t => make || t.has)
  const tab = tabs.find(t => t.id === picked)?.id ?? tabs[0]?.id
  return (
    <section className="pl-pulse card pl-card" id="pulse" aria-labelledby="pulse-h">
      <h2 id="pulse-h" className="t-section">Planning together</h2>
      {stage && <StageTrail stage={stage} />}
      {!pulse.enabled && <p className="notice" role="status">Planning together is paused for now. Everything you added is kept.</p>}
      {pulse.role === 'invited' && <p className="t-meta">Say you’re going or interested to vote and take on jobs.</p>}
      <div className="pl-tabs" role="tablist" aria-label="Planning">
        {tabs.map(t => <button key={t.id} type="button" role="tab" id={`pl-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="pl-panel" onClick={() => setTab(t.id)}>
          <t.icon size={16} aria-hidden /> {t.label}{t.n > 0 && <span className="pl-n">{t.n}</span>}</button>)}
      </div>
      <div id="pl-panel" role="tabpanel" aria-labelledby={`pl-tab-${tab}`}>
        {tab === 'decide' && <>
          {!decisions.length && <p className="t-meta pl-empty">Nothing to decide yet. Ask where, when or what, and everyone votes.</p>}
          {open.map(d => <DecisionCard key={d.id} d={d} edit={edit} host={pulse.role === 'host'} busy={busy} run={run} />)}
          {done.map(d => <DecisionCard key={d.id} d={d} edit={false} host={false} busy={busy} run={run} />)}
          {make && <button className="btn block" onClick={() => setAsk(true)}><Plus size={16} aria-hidden /> Ask the group</button>}
        </>}
        {tab === 'jobs' && <>
          {!tasks.length && <p className="t-meta pl-empty">List what needs doing, and people pick what they’ll bring or sort out.</p>}
          <ul className="pl-tasks">
            {tasks.map(t => {
              const mineTask = t.assignee?.id === uid
              return (
                <li key={t.id} className={t.done_at ? 'done' : ''}>
                  <button className="pl-tick" disabled={!edit || Boolean(busy)} aria-label={t.done_at ? `Mark “${t.title}” not done` : `Mark “${t.title}” done`}
                    onClick={() => void run(t.id, () => setTask(t.id, t.done_at ? 'undo' : 'done'))}>{t.done_at ? <CheckCircle2 size={22} /> : <Circle size={22} />}</button>
                  <span className="grow"><b>{t.title}</b>{t.due_at && !t.done_at && <small className="t-meta"> · due {until(t.due_at)}</small>}</span>
                  {t.assignee ? <span className="pl-who" title={t.assignee.display_name ?? t.assignee.username}><Avatar path={t.assignee.avatar_path} name={t.assignee.display_name ?? t.assignee.username} size="sm" uid={t.assignee.id} /></span>
                    : edit && !t.done_at && <button className="btn sm" disabled={Boolean(busy)} onClick={() => void run(t.id, () => setTask(t.id, 'claim'), 'It’s yours')}>I’ll do it</button>}
                  {edit && (mineTask || t.mine || pulse.role === 'host') && <button className="icon-btn sm" aria-label={`Remove “${t.title}”`} disabled={Boolean(busy)} onClick={() => void run(t.id, () => setTask(t.id, 'delete'))}><Trash2 size={16} /></button>}
                </li>
              )
            })}
          </ul>
          {make && (
            <form className="pl-add" onSubmit={ev => { ev.preventDefault(); const v = taskText.trim(); if (v.length < 2) return; void run('task', () => addTask(eventId, v, null)).then(() => setTaskText('')) }}>
              <input className="input" aria-label="Add a job" placeholder="Add a job, like “Bring the speaker”" maxLength={140} value={taskText} onChange={e => setTaskText(e.target.value)} />
              <button className="btn" disabled={busy === 'task' || taskText.trim().length < 2}>Add</button>
            </form>
          )}
        </>}
        {tab === 'costs' && <>
          {!costs.length ? <p className="t-meta pl-empty">Note what things cost so everyone knows before they commit. Nothing is charged here.</p> : (
            <>
              <ul className="pl-costs">
                {costs.map(c => (
                  <li key={c.id}><span className="grow">{c.label}</span><b>{rands(c.amount_cents)}</b><small className="t-meta">{c.per === 'person' ? ' each' : ' total'}</small>
                    {edit && (c.mine || pulse.role === 'host') && <button className="icon-btn sm" aria-label={`Remove ${c.label}`} disabled={Boolean(busy)} onClick={() => void run(c.id, () => deleteCost(c.id))}><Trash2 size={16} /></button>}</li>
                ))}
              </ul>
              {pulse.estimate_each_cents != null && <p className="pl-each">About <b>{rands(pulse.estimate_each_cents)}</b> each, split between the {pulse.going} going.</p>}
            </>
          )}
          {make && <button className="btn block" onClick={() => setCost(true)}><Plus size={16} aria-hidden /> Add a cost</button>}
        </>}
      </div>

      {ask && <AskSheet onClose={() => setAsk(false)} onAsk={(q, opts, closes) => run('ask', () => addDecision(eventId, q, opts, closes), 'Asked. Everyone taking part can vote.').then(() => setAsk(false))} />}
      {cost && <CostSheet onClose={() => setCost(false)} onAdd={(l, c, per) => run('cost', () => addCost(eventId, l, c, per)).then(() => setCost(false))} />}
    </section>
  )
}

function DecisionCard({ d, edit, host, busy, run }: { d: PulseDecision; edit: boolean; host: boolean; busy: string; run: (k: string, fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const closed = Boolean(d.closed_at)
  const total = d.options.reduce((n, o) => n + o.votes, 0)
  return (
    <div className={`pl-dec${closed ? ' closed' : ''}`}>
      <p className="pl-q"><b>{d.question}</b>{!closed && d.closes_at && <small className="t-meta"> · closes {until(d.closes_at)}</small>}</p>
      <ul className="pl-opts" role={closed ? undefined : 'radiogroup'} aria-label={closed ? undefined : d.question}>
        {d.options.map(o => {
          const mine = d.my_vote === o.id
          const chosen = d.chosen === o.id
          return (
            <li key={o.id}>
              {closed ? <span className={`pl-opt${chosen ? ' won' : ''}`}>{chosen && <Check size={16} aria-label="Chosen" />}<span className="grow">{o.label}</span><span className="n">{o.votes}</span></span>
                : <button className={`pl-opt${mine ? ' on' : ''}`} role="radio" aria-checked={mine} disabled={!edit || Boolean(busy)}
                    onClick={() => void run(d.id, () => vote(d.id, mine ? null : o.id))}>
                    <span className="grow">{o.label}</span><span className="n" aria-label={`${o.votes} vote${o.votes === 1 ? '' : 's'}`}>{o.votes}</span>
                    {total > 0 && <span className="bar" style={{ width: `${(o.votes / total) * 100}%` }} aria-hidden />}
                  </button>}
            </li>
          )
        })}
      </ul>
      {closed ? <p className="t-meta">{d.chosen ? 'Decided.' : 'Closed without a clear winner.'}</p>
        : (d.mine || host) && edit && <button className="btn sm" disabled={Boolean(busy)} onClick={() => void run(d.id, () => closeDecision(d.id), 'Decided')}>Close and go with the most votes</button>}
    </div>
  )
}

function AskSheet({ onClose, onAsk }: { onClose: () => void; onAsk: (q: string, opts: string[], closes: string | null) => Promise<void> }) {
  const [q, setQ] = useState('')
  const [opts, setOpts] = useState(['', ''])
  const [days, setDays] = useState('')
  const clean = opts.map(o => o.trim()).filter(Boolean)
  const ok = q.trim().length >= 3 && new Set(clean.map(o => o.toLowerCase())).size >= 2
  return (
    <Sheet title="Ask the group" onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); if (ok) void onAsk(q.trim(), clean, days ? new Date(Date.now() + Number(days) * 864e5).toISOString() : null) }}>
        <label className="field"><span>Question</span><input className="input" value={q} maxLength={200} onChange={e => setQ(e.target.value)} placeholder="Where should we eat?" /></label>
        {opts.map((o, i) => <label key={i} className="field"><span>Option {i + 1}</span><input className="input" value={o} maxLength={120} onChange={e => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} /></label>)}
        {opts.length < 12 && <button type="button" className="btn sm" onClick={() => setOpts([...opts, ''])}><Plus size={16} aria-hidden /> Another option</button>}
        <label className="field"><span>Voting closes</span>
          <select className="select" value={days} onChange={e => setDays(e.target.value)}>
            <option value="">When I close it</option><option value="1">In 1 day</option><option value="2">In 2 days</option><option value="3">In 3 days</option><option value="7">In a week</option>
          </select></label>
        <button className="btn primary" disabled={!ok}>Ask</button>
      </form>
    </Sheet>
  )
}

function CostSheet({ onClose, onAdd }: { onClose: () => void; onAdd: (label: string, cents: number, per: 'total' | 'person') => Promise<void> }) {
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [per, setPer] = useState<'total' | 'person'>('total')
  const cents = Math.round(Number(amount.replace(',', '.')) * 100)
  const ok = label.trim().length >= 2 && Number.isFinite(cents) && cents >= 0 && cents <= 100000000 && amount.trim() !== ''
  return (
    <Sheet title="Add a cost" onClose={onClose}>
      <form className="stack" onSubmit={e => { e.preventDefault(); if (ok) void onAdd(label.trim(), cents, per) }}>
        <p className="t-meta">A note for planning. VYBE doesn’t collect or move this money.</p>
        <label className="field"><span>What for</span><input className="input" value={label} maxLength={120} onChange={e => setLabel(e.target.value)} placeholder="Petrol, entry, food" /></label>
        <label className="field"><span>Amount (R)</span><input className="input" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="250" /></label>
        <div className="chips" role="radiogroup" aria-label="Is this the total or per person?">
          <button type="button" role="radio" aria-checked={per === 'total'} className="chip" onClick={() => setPer('total')}>Total, shared</button>
          <button type="button" role="radio" aria-checked={per === 'person'} className="chip" onClick={() => setPer('person')}>Each person</button>
        </div>
        <button className="btn primary" disabled={!ok}>Add</button>
      </form>
    </Sheet>
  )
}
