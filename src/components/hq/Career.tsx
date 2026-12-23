import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Award, BadgeCheck, Briefcase, ExternalLink, Eye, GraduationCap, MessageSquareQuote, Newspaper, Plus, ShieldCheck, Sparkles, Target, Trash2, Wrench } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import { VISIBILITY, addCredit, addGoal, findOrg, httpsUrl, listCredits, listGoals, removeCredit, removeGoal, setGoalStatus, type Visibility } from '../../lib/creator'
import { HIGHLIGHTS, addHighlight, creatorTrust, decideRecommendation, listHighlights, listRecommendations, removeHighlight, removeRecommendation, requestRecommendation, years, type HighlightKind, type Recommendation } from '../../lib/career'
import { friendsList, personName } from '../../lib/friends'
import { Avatar, ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../../ui'
import { Empty, Panel, Stats } from './parts'

const ICON: Record<HighlightKind, typeof Award> = { experience: Briefcase, education: GraduationCap, certification: ShieldCheck, award: Award, press: Newspaper, skill: Wrench }

/** Creator HQ → Career: everything that helps a client trust you, and your own private goals. */
export function Career() {
  const { uid, profile } = useAuth()
  const trust = useAsync(() => creatorTrust(uid!), [uid])
  const t = trust.data
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-bar">
        <p className="t-support grow">Your track record. It shows on your creator page, so people can see why to book you.</p>
        <Link className="btn" to={`/app/u/${profile?.username}?tab=work`}><Eye size={16} aria-hidden /> View as visitor</Link>
      </div>
      {t && <Stats items={[
        { label: 'Completed bookings', value: t.completed_bookings }, { label: 'Confirmed credits', value: t.confirmed_credits },
        { label: 'Releases', value: t.published_releases }, { label: 'Recommendations', value: t.recommendations },
      ]} />}
      <Recommendations onChange={trust.reload} />
      <Credits onChange={trust.reload} />
      <Highlights />
      <Goals />
    </div>
  )
}

function Recommendations({ onChange }: { onChange: () => void }) {
  const { uid } = useAuth()
  const list = useAsync(() => listRecommendations(uid!), [uid])
  const [ask, setAsk] = useState(false)
  const [busy, submit] = useSubmit()
  const act = (fn: () => Promise<unknown>, done: string) => submit(async () => { try { await fn(); toast(done); list.reload(); onChange() } catch (e) { toast(errMsg(e)) } })
  const rows = list.data ?? []
  const state = (r: Recommendation) => ({ requested: 'Asked, waiting for them', pending: 'Waiting for your approval', published: 'On your page', hidden: 'Hidden' })[r.status]
  return (
    <Panel id="rec-h" title="Recommendations" sub="Words from people who’ve worked with you. Nothing shows until you publish it."
      action={list.data !== null && <button type="button" className="btn sm primary" onClick={() => setAsk(true)}><Plus size={14} aria-hidden /> Ask for one</button>}>
      {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : list.data === null ? <p className="t-meta">Recommendations need database update 119.</p> : rows.length === 0 ? (
        <Empty icon={MessageSquareQuote} title="No recommendations yet">Ask a friend or past collaborator. Clients who complete a booking with you can also write one from your page.</Empty>
      ) : (
        <ul className="hq-recs">{rows.map(r => (
          <li key={r.id}>
            <div className="row" style={{ gap: 10 }}>
              <Avatar path={r.person?.avatar_path ?? null} uid={r.author} name={r.person ? personName(r.person) : 'Member'} />
              <div className="grow" style={{ minWidth: 0 }}><b className="clamp-1">{r.person ? personName(r.person) : 'Member'}</b><span className="t-meta">{r.relationship ? `${r.relationship} · ` : ''}{state(r)}</span></div>
              <button type="button" className="icon-btn" aria-label={`Remove recommendation from ${r.person ? personName(r.person) : 'member'}`} disabled={busy} onClick={() => { if (window.confirm('Remove this recommendation?')) act(() => removeRecommendation(r.id), 'Removed') }}><Trash2 size={16} /></button>
            </div>
            {r.body && <blockquote>{r.body}</blockquote>}
            {(r.status === 'pending' || r.status === 'hidden') && <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn sm primary" disabled={busy} onClick={() => act(() => decideRecommendation(r.id, true), 'Published on your page')}>Publish</button>
              {r.status === 'pending' && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => act(() => decideRecommendation(r.id, false), 'Hidden')}>Keep hidden</button>}
            </div>}
            {r.status === 'published' && <div><button type="button" className="btn sm ghost" disabled={busy} onClick={() => act(() => decideRecommendation(r.id, false), 'Hidden')}>Hide from page</button></div>}
          </li>))}</ul>
      )}
      {ask && <AskSheet asked={rows.map(r => r.author)} onClose={() => setAsk(false)} onAsked={() => { setAsk(false); list.reload() }} />}
    </Panel>
  )
}

function AskSheet({ asked, onClose, onAsked }: { asked: string[]; onClose: () => void; onAsked: () => void }) {
  const { uid } = useAuth()
  const [q, setQ] = useState('')
  const friends = useAsync(() => friendsList(uid!, { q, limit: 30 }), [uid, q])
  const [busy, submit] = useSubmit()
  const rows = (friends.data ?? []).filter(f => !asked.includes(f.id))
  return (
    <Sheet title="Ask for a recommendation" onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <input className="input" type="search" aria-label="Search friends" placeholder="Search your friends" value={q} onChange={e => setQ(e.target.value)} />
        {friends.loading && !friends.data ? <Spinner /> : rows.length === 0 ? <p className="t-meta">No friends to ask here.</p> : (
          <ul className="list">{rows.map(f => (
            <li key={f.id} className="item row" style={{ gap: 10 }}>
              <Avatar path={f.avatar_path} uid={f.id} name={personName(f)} />
              <span className="grow clamp-1">{personName(f)}</span>
              <button type="button" className="btn sm" disabled={busy} onClick={() => submit(async () => { try { await requestRecommendation(f.id); toast(`Asked ${personName(f)}`); onAsked() } catch (e) { toast(errMsg(e)) } })}>Ask</button>
            </li>))}</ul>
        )}
      </div>
    </Sheet>
  )
}

const NO_CREDIT = { title: '', role: '', organisation_name: '', org_slug: '', year: '', url: '' }
function Credits({ onChange }: { onChange: () => void }) {
  const { uid } = useAuth()
  const credits = useAsync(() => listCredits(uid!), [uid])
  const [open, setOpen] = useState(false)
  const [c, setC] = useState(NO_CREDIT)
  const [busy, submit] = useSubmit()
  const add = () => submit(async () => {
    if (!c.title.trim() || !c.role.trim()) return toast('Add a title and your role')
    const year = c.year ? Number(c.year) : null
    if (year !== null && (year < 1900 || year > 2100)) return toast('Year looks wrong')
    const url = c.url.trim() ? httpsUrl(c.url) : null
    if (c.url.trim() && !url) return toast('Use a full https:// link')
    try {
      const org = c.org_slug.trim() ? await findOrg(c.org_slug) : null
      if (c.org_slug.trim() && !org) return toast('No VYBE page with that handle')
      await addCredit(uid!, { title: c.title.trim(), role: c.role.trim(), organisation_name: (org?.name ?? c.organisation_name).trim(), organization_id: org?.id ?? null, year, url })
      setC(NO_CREDIT); setOpen(false); credits.reload(); onChange(); toast('Credit added')
    } catch (e) { toast(errMsg(e)) }
  })
  return (
    <Panel id="cr-h" title="Credits" sub="Work you’ve done. Name an organisation’s VYBE page and its owner or admins can confirm it."
      action={<button type="button" className="btn sm primary" onClick={() => setOpen(true)}><Plus size={14} aria-hidden /> Add a credit</button>}>
      {credits.loading && !credits.data ? <Spinner /> : credits.error ? <ErrorState message={credits.error} onRetry={credits.reload} /> : credits.data!.length === 0 ? (
        <Empty icon={BadgeCheck} title="No credits yet">A confirmed credit is the strongest proof you can show.</Empty>
      ) : (
        <ul className="hq-rows">{credits.data!.map(x => (
          <li key={x.id} className="hq-row">
            <span className="hq-date" aria-hidden><b>{x.year ? `’${String(x.year).slice(2)}` : '–'}</b></span>
            <span className="hq-row-main">
              <span className="t-name">{x.title}{x.confirmed_at && <BadgeCheck size={16} aria-label="Confirmed by the organisation" className="hq-ok" />}</span>
              <span className="t-meta">{[x.role, x.organizations ? x.organizations.name : x.organisation_name, x.year].filter(Boolean).join(' · ')}{x.organization_id && !x.confirmed_at ? ' · awaiting confirmation' : ''}</span>
            </span>
            {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${x.title}`}><ExternalLink size={16} /></a>}
            <button type="button" className="icon-btn" aria-label={`Delete credit ${x.title}`} disabled={busy} onClick={() => submit(async () => { if (window.confirm('Delete this credit?')) { try { await removeCredit(x.id); credits.reload(); onChange() } catch (e) { toast(errMsg(e)) } } })}><Trash2 size={16} /></button>
          </li>))}</ul>
      )}
      {open && (
        <Sheet title="Add a credit" onClose={() => setOpen(false)}>
          <div className="stack" style={{ gap: 12 }}>
            <Field id="cr-t" label="Project or work"><input id="cr-t" className="input" maxLength={140} value={c.title} onChange={e => setC({ ...c, title: e.target.value })} /></Field>
            <Field id="cr-r" label="Your role"><input id="cr-r" className="input" maxLength={80} value={c.role} onChange={e => setC({ ...c, role: e.target.value })} /></Field>
            <Field id="cr-o" label="Organisation (optional)"><input id="cr-o" className="input" maxLength={120} value={c.organisation_name} onChange={e => setC({ ...c, organisation_name: e.target.value })} /></Field>
            <Field id="cr-s" label="Organisation’s VYBE page handle (optional)" hint="Lets them confirm the credit, e.g. studio-45"><input id="cr-s" className="input" maxLength={40} value={c.org_slug} onChange={e => setC({ ...c, org_slug: e.target.value })} /></Field>
            <div className="hq-two">
              <Field id="cr-y" label="Year"><input id="cr-y" className="input" inputMode="numeric" maxLength={4} value={c.year} onChange={e => setC({ ...c, year: e.target.value.replace(/\D/g, '') })} /></Field>
              <Field id="cr-u" label="Link (optional)"><input id="cr-u" className="input" inputMode="url" placeholder="https://" value={c.url} onChange={e => setC({ ...c, url: e.target.value })} /></Field>
            </div>
            <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" disabled={busy} onClick={add}>Add credit</button><button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button></div>
          </div>
        </Sheet>
      )}
    </Panel>
  )
}

const NO_HL = { title: '', organisation: '', from: '', to: '', description: '', url: '', visibility: 'public' as Visibility }
function Highlights() {
  const { uid } = useAuth()
  const list = useAsync(() => listHighlights(uid!), [uid])
  const [kind, setKind] = useState<HighlightKind | null>(null)
  const [f, setF] = useState(NO_HL)
  const [busy, submit] = useSubmit()
  const meta = HIGHLIGHTS.find(h => h.kind === kind)
  const rows = list.data ?? []
  const add = () => submit(async () => {
    if (!f.title.trim()) return toast('Add a title')
    const y = (v: string) => (v ? Number(v) : null)
    const from = y(f.from), to = y(f.to)
    if ([from, to].some(v => v !== null && (v < 1900 || v > 2100)) || (from && to && to < from)) return toast('Check the years')
    const url = f.url.trim() ? httpsUrl(f.url) : null
    if (f.url.trim() && !url) return toast('Use a full https:// link')
    try {
      await addHighlight(uid!, { kind: kind!, title: f.title.trim(), organisation: f.organisation.trim(), year_from: from, year_to: to, description: f.description.trim(), url, visibility: f.visibility })
      setKind(null); setF(NO_HL); list.reload(); toast('Added')
    } catch (e) { toast(errMsg(e)) }
  })
  if (list.data === null && !list.loading && !list.error) return <Panel id="hl-h" title="Career highlights"><p className="t-meta">Experience, education, awards and press need database update 119.</p></Panel>
  return (
    <Panel id="hl-h" title="Career highlights" sub="Experience, education, certificates, awards, press and skills">
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      <div className="hq-tiles small" role="group" aria-label="Add to your career">
        {HIGHLIGHTS.map(h => { const I = ICON[h.kind]; return <button key={h.kind} type="button" className="hq-tile" onClick={() => { setF(NO_HL); setKind(h.kind) }}><span className="hq-tile-i" aria-hidden><I size={18} /></span><span className="hq-tile-t"><b>Add {h.label.toLowerCase()}</b><small>{h.hint}</small></span></button> })}
      </div>
      {list.loading && !list.data ? <Spinner /> : HIGHLIGHTS.map(h => {
        const mine = rows.filter(r => r.kind === h.kind)
        if (!mine.length) return null
        return (
          <section key={h.kind} aria-label={h.plural} className="hq-hl">
            <h3 className="t-name">{h.plural}</h3>
            <ul className="hq-rows">{mine.map(r => (
              <li key={r.id} className="hq-row">
                <span className="hq-row-main">
                  <span className="t-name">{r.title}</span>
                  <span className="t-meta">{[r.organisation, years(r), r.visibility !== 'public' && VISIBILITY.find(v => v[0] === r.visibility)?.[1]].filter(Boolean).join(' · ')}</span>
                  {r.description && <span className="t-meta">{r.description}</span>}
                </span>
                {r.url && <a className="icon-btn" href={r.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${r.title}`}><ExternalLink size={16} /></a>}
                <button type="button" className="icon-btn" aria-label={`Delete ${r.title}`} disabled={busy} onClick={() => submit(async () => { if (window.confirm(`Delete “${r.title}”?`)) { try { await removeHighlight(r.id); list.reload() } catch (e) { toast(errMsg(e)) } } })}><Trash2 size={16} /></button>
              </li>))}</ul>
          </section>)
      })}
      {meta && (
        <Sheet title={`Add ${meta.label.toLowerCase()}`} onClose={() => setKind(null)}>
          <div className="stack" style={{ gap: 12 }}>
            <Field id="hl-t" label={meta.title}><input id="hl-t" className="input" maxLength={140} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
            {meta.org && <Field id="hl-o" label={meta.org}><input id="hl-o" className="input" maxLength={120} value={f.organisation} onChange={e => setF({ ...f, organisation: e.target.value })} /></Field>}
            <div className="hq-two">
              <Field id="hl-f" label={kind === 'skill' ? 'Since (year)' : 'From (year)'}><input id="hl-f" className="input" inputMode="numeric" maxLength={4} value={f.from} onChange={e => setF({ ...f, from: e.target.value.replace(/\D/g, '') })} /></Field>
              {kind !== 'skill' && <Field id="hl-u" label="To (year)"><input id="hl-u" className="input" inputMode="numeric" maxLength={4} value={f.to} onChange={e => setF({ ...f, to: e.target.value.replace(/\D/g, '') })} /></Field>}
            </div>
            <Field id="hl-d" label="Details (optional)"><textarea id="hl-d" className="input" rows={3} maxLength={600} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
            <Field id="hl-l" label="Proof link (optional)" hint="https:// only"><input id="hl-l" className="input" inputMode="url" placeholder="https://" value={f.url} onChange={e => setF({ ...f, url: e.target.value })} /></Field>
            <Field id="hl-v" label="Who can see it"><select id="hl-v" className="input" value={f.visibility} onChange={e => setF({ ...f, visibility: e.target.value as Visibility })}>{VISIBILITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" disabled={busy} onClick={add}>Add</button><button type="button" className="btn ghost" onClick={() => setKind(null)}>Cancel</button></div>
          </div>
        </Sheet>
      )}
    </Panel>
  )
}

function Goals() {
  const { uid } = useAuth()
  const goals = useAsync(() => listGoals(), [])
  const [g, setG] = useState({ title: '', date: '' })
  const [busy, submit] = useSubmit()
  const add = () => submit(async () => {
    if (!g.title.trim()) return
    try { await addGoal(uid!, g.title, g.date || null); setG({ title: '', date: '' }); goals.reload() } catch (e) { toast(errMsg(e)) }
  })
  const rows = goals.data ?? []
  const done = rows.filter(x => x.status === 'done').length
  return (
    <Panel id="gl-h" title="Goals" sub={rows.length ? `Private to you · ${done} of ${rows.length} done` : 'Private to you'}>
      {rows.length > 0 && <progress className="hq-progress" max={rows.length} value={done} aria-label="Goals done" />}
      {goals.loading && !goals.data ? <Spinner /> : goals.error ? <ErrorState message={goals.error} onRetry={goals.reload} /> : rows.length === 0 ? <Empty icon={Target} title="No goals yet">Name the next thing you want to achieve.</Empty> : (
        <ul className="hq-rows">{rows.map(x => (
          <li key={x.id} className="hq-row">
            <input type="checkbox" aria-label={`Mark ${x.title} done`} checked={x.status === 'done'} disabled={busy} onChange={e => submit(async () => { try { await setGoalStatus(x.id, e.target.checked ? 'done' : 'open'); goals.reload() } catch (er) { toast(errMsg(er)) } })} />
            <span className="hq-row-main" style={{ textDecoration: x.status === 'done' ? 'line-through' : undefined }}><span>{x.title}</span>{x.target_date && <span className="t-meta">by {new Date(x.target_date + 'T00:00:00').toLocaleDateString()}</span>}</span>
            <button type="button" className="icon-btn" aria-label={`Delete goal ${x.title}`} disabled={busy} onClick={() => submit(async () => { try { await removeGoal(x.id); goals.reload() } catch (e) { toast(errMsg(e)) } })}><Trash2 size={16} /></button>
          </li>))}</ul>
      )}
      {!rows.length && <div className="chips" role="group" aria-label="Goal ideas">{['Release an EP', 'Land 3 paid bookings', 'Finish my portfolio', 'Play a festival'].map(i => <button key={i} type="button" className="chip" onClick={() => setG({ ...g, title: i })}><Sparkles size={13} aria-hidden /> {i}</button>)}</div>}
      <div className="hq-goal-add">
        <input className="input" aria-label="New goal" placeholder="e.g. Release an EP" maxLength={140} value={g.title} onChange={e => setG({ ...g, title: e.target.value })} />
        <input className="input" type="date" aria-label="Target date" value={g.date} onChange={e => setG({ ...g, date: e.target.value })} />
        <button type="button" className="btn" disabled={busy || !g.title.trim()} onClick={add}>Add goal</button>
      </div>
    </Panel>
  )
}
