import { Link } from 'react-router-dom'
import { useState, type FormEvent } from 'react'
import { Award, Check, Gift, Plus, Target, X } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import {
  MISSION_KINDS, claimMission, communityPlans, createMission, endMission, giftPlan, members as listMembers, missions, personName, planPrice,
  reviewMission, revokePlan, savePlan, type CommunityPlan, type Home, type Mission, type MissionKind,
} from '../lib/communities'
import { Avatar, ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../ui'

/**
 * Communities Phase 5 (missions) and Phase 8 (membership plans), migration 71. Progress is counted by the database from
 * what members really did; plans are described and reviewed but never sold here (no checkout is connected).
 */
const needs = (e: unknown) => (/PGRST202|Could not find the function|does not exist/i.test(String((e as Error)?.message ?? e)) ? 'This needs the latest database update (update 75).' : errMsg(e))
const when = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null)

// ---------------------------------------------------------------- missions

export function MissionsPart({ c }: { c: Home }) {
  const q = useAsync(() => missions(c.id), [c.id])
  const [creating, setCreating] = useState(false)
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-mi">
      <div className="row between"><h2 id="cxt-mi" className="t-section">Missions</h2>
        {q.data?.can_set && <button className="btn sm" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> New mission</button>}</div>
      {q.data && q.data.my_badges.length > 0 && <div className="chips" aria-label="Your badges here">{q.data.my_badges.map(b => <span key={b} className="chip cxt-badge"><Award size={14} aria-hidden /> {b}</span>)}</div>}
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !q.data?.items.length ? <p className="t-support">No missions yet.{q.data?.can_set ? ' Set a goal for the community: progress is counted from what members actually do.' : ' Hosts and moderators set them.'}</p>
        : <ul className="stack cxt-list" style={{ gap: 10 }}>{q.data.items.map(m => <MissionCard key={m.id} m={m} onChanged={q.reload} />)}</ul>}
      {creating && <MissionForm community={c.id} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); q.reload() }} />}
    </section>
  )
}

function MissionCard({ m, onChanged }: { m: Mission; onChanged: () => void }) {
  const [busy, run] = useSubmit()
  const [note, setNote] = useState('')
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); onChanged() } catch (e) { toast(needs(e)) } })
  const unit = MISSION_KINDS.find(k => k.id === m.kind)!.unit
  const done = m.mine >= m.target
  return (
    <li className="card stack" style={{ gap: 8 }}>
      <div className="row between" style={{ gap: 8, alignItems: 'start' }}>
        <div className="stack" style={{ gap: 2 }}>
          <strong>{m.title}</strong>
          <span className="t-meta">{m.state === 'soon' ? `Starts ${when(m.starts_at)}` : m.state === 'open' ? `Until ${when(m.ends_at)}` : 'Ended'} · {m.completed} {m.completed === 1 ? 'member has' : 'members have'} done it{m.badge ? ` · Badge: ${m.badge}` : ''}</span>
        </div>
        {done ? <span className="cxt-state open"><Check size={12} aria-hidden /> Done</span> : <Target size={18} aria-hidden />}
      </div>
      {m.description && <p className="t-support" style={{ whiteSpace: 'pre-wrap' }}>{m.description}</p>}
      {m.kind !== 'custom' ? <>
        <div className="cxt-progress" role="progressbar" aria-label="Your progress" aria-valuemin={0} aria-valuemax={m.target} aria-valuenow={m.mine}><span style={{ width: `${(m.mine / m.target) * 100}%` }} /></div>
        <span className="t-meta">You: {m.mine} of {m.target} {unit}. Counted automatically from what you do here.</span>
      </> : m.my_claim === 'approved' ? <span className="t-meta">A moderator confirmed you did it.</span>
        : m.my_claim === 'pending' ? <span className="t-meta">Waiting for a moderator to confirm.</span>
        : m.state === 'open' ? <form className="row" style={{ gap: 6 }} onSubmit={(e: FormEvent) => { e.preventDefault(); act(() => claimMission(m.id, note), 'Sent to the moderators') }}>
            <input className="input grow" aria-label="What you did" placeholder={m.my_claim === 'declined' ? 'Declined. Tell them more and try again' : 'What you did'} value={note} maxLength={300} onChange={e => setNote(e.target.value)} />
            <button className="btn sm primary" disabled={busy}>I did it</button></form>
        : null}
      {m.claims && m.claims.length > 0 && <ul className="stack cxt-list" style={{ gap: 6 }} aria-label="Waiting to be confirmed">{m.claims.map(cl => (
        <li key={cl.user.id} className="cxt-entry">
          <Avatar path={cl.user.avatar_path} name={personName(cl.user)} size="sm" />
          <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><span className="t-meta">{personName(cl.user)}</span><span className="clamp-2">{cl.note || 'No note'}</span></span>
          <button className="btn sm" disabled={busy} aria-label={`Confirm ${personName(cl.user)}`} onClick={() => act(() => reviewMission(m.id, cl.user.id, true), 'Confirmed')}><Check size={14} aria-hidden /></button>
          <button className="btn sm ghost" disabled={busy} aria-label={`Decline ${personName(cl.user)}`} onClick={() => act(() => reviewMission(m.id, cl.user.id, false), 'Declined')}><X size={14} aria-hidden /></button>
        </li>))}</ul>}
      {m.can_manage && m.state !== 'ended' && <div><button className="btn sm ghost" disabled={busy} onClick={() => confirm('End this mission now?') && act(() => endMission(m.id), 'Mission ended')}>End mission</button></div>}
    </li>
  )
}

function MissionForm({ community, onClose, onSaved }: { community: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<MissionKind>('posts')
  const [target, setTarget] = useState('3')
  const [ends, setEnds] = useState('')
  const [badge, setBadge] = useState('')
  const [description, setDescription] = useState('')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try { await createMission(community, { title: title.trim(), kind, target: Math.max(1, Number(target) || 1), endsAt: fromLocal(ends)!, badge, description }); toast('Mission set'); onSaved() } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title="New mission" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="mi-t" label="Mission"><input id="mi-t" className="input" value={title} onChange={e => setTitle(e.target.value)} maxLength={100} required placeholder="Share three works in progress" /></Field>
        <Field id="mi-k" label="What counts"><select id="mi-k" className="select" value={kind} onChange={e => setKind(e.target.value as MissionKind)}>{MISSION_KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
        {kind !== 'custom' && <Field id="mi-n" label="How many" hint="Counted from members’ real activity in this community between the dates."><input id="mi-n" className="input" type="number" min={1} max={1000} value={target} onChange={e => setTarget(e.target.value)} /></Field>}
        <Field id="mi-d" label="Details"><textarea id="mi-d" className="textarea" rows={2} value={description} onChange={e => setDescription(e.target.value)} maxLength={1000} /></Field>
        <Field id="mi-b" label="Badge" hint="Optional. Shown to members who finish it."><input id="mi-b" className="input" value={badge} onChange={e => setBadge(e.target.value)} maxLength={40} placeholder="Early bird" /></Field>
        <Field id="mi-e" label="Ends" hint="Up to 180 days from now."><input id="mi-e" className="input" type="datetime-local" value={ends} onChange={e => setEnds(e.target.value)} required /></Field>
        <button className="btn primary" disabled={busy || title.trim().length < 3 || !ends}>{busy ? 'Saving…' : 'Set mission'}</button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------- plans

const STATUS_TEXT: Record<CommunityPlan['status'], string> = { draft: 'Draft', submitted: 'With VYBE for review', approved: 'Approved', declined: 'Declined', retired: 'Retired' }

export function PlansPart({ c }: { c: Home }) {
  const q = useAsync(() => communityPlans(c.id), [c.id])
  const [editing, setEditing] = useState<CommunityPlan | 'new' | null>(null)
  const [gifting, setGifting] = useState<CommunityPlan | null>(null)
  const [busy, run] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); q.reload() } catch (e) { toast(needs(e)) } })
  const canEdit = !!q.data?.can_edit
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-pl">
      <div className="row between"><h2 id="cxt-pl" className="t-section">Membership plans</h2>
        {canEdit && <button className="btn sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden /> New plan</button>}</div>
      <p className="t-meta">{canEdit ? 'Describe plans, send them to VYBE for review and give them to members for free. A plan is sold only after VYBE approves it and puts it on sale; you are paid your share, less VYBE’s commission.' : 'Plans are paid once per period at checkout; nothing renews by itself.'}</p>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !q.data?.items.length ? <p className="t-support">{canEdit ? 'No plans yet. A plan can unlock restricted Spaces for the members who hold it.' : 'This community has no membership plans.'}</p>
        : <ul className="stack cxt-list" style={{ gap: 10 }}>{q.data.items.map(p => (
          <li key={p.id} className="card stack" style={{ gap: 8 }}>
            <div className="row between" style={{ gap: 8, alignItems: 'start' }}>
              <div className="stack" style={{ gap: 2 }}><strong>{p.name}</strong><span className="t-name">{planPrice(p)}</span></div>
              <span className={`cxt-state${p.status === 'approved' ? ' open' : ''}`}>{canEdit ? (p.status === 'approved' && p.on_sale ? 'On sale' : STATUS_TEXT[p.status]) : p.mine ? 'Yours' : p.on_sale ? 'On sale' : 'Not on sale yet'}</span>
            </div>
            {p.description && <p className="t-support">{p.description}</p>}
            {(p.benefits.length > 0 || p.spaces.length > 0) && <ul className="cxt-benefits">{p.benefits.map(b => <li key={b}>{b}</li>)}{p.spaces.map(s => <li key={s.id}>Access to “{s.name}”</li>)}</ul>}
            {p.mine && <p className="t-meta"><Gift size={12} aria-hidden /> {p.mine.source === 'gift' ? 'Given to you' : 'Your plan'}{p.mine.ends_at ? ` until ${when(p.mine.ends_at)}` : ''}.</p>}
            {!canEdit && p.status === 'approved' && p.on_sale && <Link className="btn sm primary" style={{ alignSelf: 'flex-start' }} to={`/app/checkout/plan/community/${p.id}`}>{p.mine ? 'Add time' : 'Get this plan'}</Link>}
            {canEdit && p.review_note && <p className="t-meta">VYBE: {p.review_note}</p>}
            {canEdit && <>
              {p.holders && p.holders.length > 0 && <ul className="stack cxt-list" style={{ gap: 4 }} aria-label={`${p.name} holders`}>{p.holders.map(h => (
                <li key={h.id} className="cxt-entry"><Avatar path={h.avatar_path} name={personName(h)} size="sm" /><span className="grow t-meta">{personName(h)} · {h.source === 'gift' ? 'gift' : 'paid'}{h.ends_at ? ` until ${when(h.ends_at)}` : ''}</span>
                  {h.source === 'gift' && <button className="btn sm ghost" disabled={busy} onClick={() => confirm(`Take ${p.name} back from ${personName(h)}?`) && act(() => revokePlan(p.id, h.id), 'Plan taken back')}>Take back</button>}</li>))}</ul>}
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {p.status !== 'retired' && <button className="btn sm" onClick={() => setEditing(p)}>Edit</button>}
                {(p.status === 'draft' || p.status === 'declined') && <button className="btn sm primary" disabled={busy} onClick={() => act(() => savePlan(c.id, p.id, { status: 'submitted' }), 'Sent to VYBE for review')}>Send for review</button>}
                {p.status !== 'retired' && <button className="btn sm" onClick={() => setGifting(p)}><Gift size={14} aria-hidden /> Give to a member</button>}
                {p.status !== 'retired' && <button className="btn sm ghost" disabled={busy} onClick={() => confirm(`Retire ${p.name}? Gifts already given stay until they end.`) && act(() => savePlan(c.id, p.id, { status: 'retired' }), 'Plan retired')}>Retire</button>}
              </div>
            </>}
          </li>))}</ul>}
      {editing && <PlanForm c={c} plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); q.reload() }} />}
      {gifting && <GiftSheet c={c} plan={gifting} onClose={() => setGifting(null)} onDone={() => { setGifting(null); q.reload() }} />}
    </section>
  )
}

function PlanForm({ c, plan, onClose, onSaved }: { c: Home; plan: CommunityPlan | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(plan?.name ?? '')
  const [description, setDescription] = useState(plan?.description ?? '')
  const [price, setPrice] = useState(plan ? String(plan.price_cents / 100) : '')
  const [period, setPeriod] = useState<number>(plan?.period_days ?? 30)
  const [benefits, setBenefits] = useState((plan?.benefits ?? []).join('\n'))
  const [spaces, setSpaces] = useState<string[]>(plan?.spaces.map(s => s.id) ?? [])
  const [busy, run] = useSubmit()
  const restricted = c.spaces.filter(s => s.access === 'restricted')
  const cents = Math.round(Number(price.replace(',', '.')) * 100)
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try {
      await savePlan(c.id, plan?.id ?? null, { name: name.trim(), description, price_cents: cents, period_days: period, benefits: benefits.split('\n').map(b => b.trim()).filter(Boolean).slice(0, 10), space_ids: spaces })
      toast(plan?.status === 'approved' ? 'Saved. Price or access changes go back to VYBE for review.' : 'Plan saved'); onSaved()
    } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title={plan ? 'Edit plan' : 'New plan'} onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="cp-n" label="Name"><input id="cp-n" className="input" value={name} onChange={e => setName(e.target.value)} maxLength={60} required placeholder="Supporter" /></Field>
        <div className="row" style={{ gap: 8 }}>
          <Field id="cp-p" label="Price (R)"><input id="cp-p" className="input" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} required placeholder="49" /></Field>
          <Field id="cp-d" label="Every"><select id="cp-d" className="select" value={period} onChange={e => setPeriod(Number(e.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>365 days</option></select></Field>
        </div>
        <Field id="cp-desc" label="Description"><textarea id="cp-desc" className="textarea" rows={2} value={description} onChange={e => setDescription(e.target.value)} maxLength={1000} /></Field>
        <Field id="cp-b" label="Benefits" hint="One per line, up to 10. Only promise what members really get."><textarea id="cp-b" className="textarea" rows={3} value={benefits} onChange={e => setBenefits(e.target.value)} /></Field>
        <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
          <legend className="t-meta cxt-label">Spaces it unlocks</legend>
          {restricted.length ? restricted.map(s => <label key={s.id} className="row" style={{ gap: 8 }}><input type="checkbox" checked={spaces.includes(s.id)} onChange={e => setSpaces(x => (e.target.checked ? [...x, s.id] : x.filter(y => y !== s.id)))} /> {s.name}</label>)
            : <span className="t-meta">Make a Space “Only the people you add” to unlock it with a plan.</span>}
        </fieldset>
        <button className="btn primary" disabled={busy || name.trim().length < 2 || !Number.isFinite(cents) || cents < 0}>{busy ? 'Saving…' : 'Save plan'}</button>
      </form>
    </Sheet>
  )
}

function GiftSheet({ c, plan, onClose, onDone }: { c: Home; plan: CommunityPlan; onClose: () => void; onDone: () => void }) {
  const people = useAsync(() => listMembers(c.id, { limit: 50 }), [c.id])
  const [days, setDays] = useState('30')
  const [busy, run] = useSubmit()
  const give = (user: string, name: string) => run(async () => {
    try { await giftPlan(plan.id, user, days ? Number(days) : null); toast(`${plan.name} given to ${name}`); onDone() } catch (e) { toast(needs(e)) }
  })
  return (
    <Sheet title={`Give ${plan.name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 12 }}>
        <Field id="gf-d" label="For how long"><select id="gf-d" className="select" value={days} onChange={e => setDays(e.target.value)}>
          <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="365">365 days</option><option value="">Until I take it back</option></select></Field>
        {people.loading && !people.data ? <Spinner /> : <ul className="stack cxt-list" style={{ gap: 6 }}>{(people.data ?? []).filter(m => m.role !== 'guest').map(m => (
          <li key={m.user.id} className="cxt-entry"><Avatar path={m.user.avatar_path} name={personName(m.user)} size="sm" /><span className="grow">{personName(m.user)}</span>
            <button className="btn sm" disabled={busy} onClick={() => give(m.user.id, personName(m.user))}>Give</button></li>))}</ul>}
      </div>
    </Sheet>
  )
}
