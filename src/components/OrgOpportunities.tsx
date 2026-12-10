import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { bookApplicant } from '../lib/network'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { httpsUrl, listDisciplines } from '../lib/creator'
import { APP_STATUS, COMPENSATION, INDUSTRY_ROLES, OPP_KINDS, applicationsFor, getIndustryRoles, label, orgOpportunities, postOpportunity, review, setIndustryRoles, setOpportunityStatus, type Compensation, type NewOpportunity, type OppKind } from '../lib/industry'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** Organisation portal → Opportunities: industry roles, posting opportunities and reviewing applications (owners/admins). */
export function OrgOpportunities({ orgId }: { orgId: string }) {
  const list = useAsync(() => orgOpportunities(orgId), [orgId])
  const [posting, setPosting] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, submit] = useSubmit()
  return (
    <div className="stack" style={{ gap: 16 }}>
      <IndustryRoles orgId={orgId} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h2 className="t-section grow">Opportunities</h2>
        <Link className="btn" to="/app/discover/opportunities?tab=publish">Full publisher</Link>
        {!posting && <button className="btn primary" onClick={() => setPosting(true)}>Post an opportunity</button>}
      </div>
      {posting && <PostForm orgId={orgId} onDone={() => { setPosting(false); list.reload() }} onCancel={() => setPosting(false)} />}
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : list.data!.length === 0 ? <Empty title="No opportunities yet">Post gigs, collaborations, castings or open calls for creators on VYBE.</Empty> : (
        <ul className="list">{list.data!.map(o => (
          <li key={o.id} className="item stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="grow" style={{ minWidth: 0 }}><span className="t-name">{o.title}</span>
                <span className="t-meta" style={{ display: 'block' }}>{label(OPP_KINDS, o.kind)} · {label(COMPENSATION, o.compensation)} · {o.status}{o.deadline ? ` · until ${new Date(o.deadline).toLocaleDateString()}` : ''}</span></span>
              <button className="btn sm" onClick={() => setOpenId(openId === o.id ? null : o.id)} aria-expanded={openId === o.id}>Applications</button>
              <button className="btn sm ghost" disabled={busy} onClick={() => submit(async () => { try { await setOpportunityStatus(o.id, o.status === 'open' ? 'closed' : 'open'); list.reload() } catch (e) { toast(errMsg(e)) } })}>{o.status === 'open' ? 'Close' : 'Reopen'}</button>
            </div>
            {openId === o.id && <ApplicationsList oppId={o.id} />}
          </li>))}</ul>
      )}
    </div>
  )
}

function IndustryRoles({ orgId }: { orgId: string }) {
  const roles = useAsync(() => getIndustryRoles(orgId), [orgId])
  const [busy, submit] = useSubmit()
  if (roles.loading) return <Spinner />
  if (roles.error) return <ErrorState message={roles.error} onRetry={roles.reload} />
  const cur = roles.data!
  const toggle = (k: string) => submit(async () => { const next = cur.includes(k) ? cur.filter(x => x !== k) : [...cur, k]; try { await setIndustryRoles(orgId, next); roles.setData(next) } catch (e) { toast(errMsg(e)) } })
  return (
    <fieldset className="hq-fieldset">
      <legend className="t-section">What you do in the industry</legend>
      <div className="chips" role="group" aria-label="Industry roles">{INDUSTRY_ROLES.map(([k, l]) => <button key={k} type="button" disabled={busy} className={`chip${cur.includes(k) ? ' on' : ''}`} aria-pressed={cur.includes(k)} onClick={() => toggle(k)}>{l}</button>)}</div>
    </fieldset>
  )
}

const EMPTY: NewOpportunity = { kind: 'gig', title: '', description: '', disciplines: [], city: '', remote: false, compensation: 'paid', compensation_note: '', deadline: null }

function PostForm({ orgId, onDone, onCancel }: { orgId: string; onDone: () => void; onCancel: () => void }) {
  const { uid } = useAuth()
  const all = useAsync(() => listDisciplines(), [])
  const [o, setO] = useState<NewOpportunity>(EMPTY)
  const [date, setDate] = useState('')
  const [busy, submit] = useSubmit()
  const post = () => submit(async () => {
    if (o.title.trim().length < 3) return toast('Add a title')
    if (o.description.trim().length < 10) return toast('Describe the opportunity')
    const deadline = date ? new Date(`${date}T23:59:00`).toISOString() : null
    if (deadline && Date.parse(deadline) < Date.now()) return toast('The deadline is in the past')
    try { await postOpportunity(orgId, uid!, { ...o, deadline }); toast('Opportunity posted'); onDone() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby="op-new">
      <h3 id="op-new" className="t-section">New opportunity</h3>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id="op-k" label="Type"><select id="op-k" className="input" value={o.kind} onChange={e => setO({ ...o, kind: e.target.value as OppKind })}>{OPP_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field id="op-c" label="Compensation"><select id="op-c" className="input" value={o.compensation} onChange={e => setO({ ...o, compensation: e.target.value as Compensation })}>{COMPENSATION.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <Field id="op-t" label="Title"><input id="op-t" className="input" maxLength={120} value={o.title} onChange={e => setO({ ...o, title: e.target.value })} /></Field>
      <Field id="op-desc" label="Description" hint={`${o.description.length}/4000`}><textarea id="op-desc" className="input" rows={5} maxLength={4000} value={o.description} onChange={e => setO({ ...o, description: e.target.value })} /></Field>
      <Field id="op-n" label="Compensation details (optional)" hint="In your own words, e.g. “R2,500 per set” or “50/50 split”. VYBE doesn’t process this payment."><input id="op-n" className="input" maxLength={200} value={o.compensation_note} onChange={e => setO({ ...o, compensation_note: e.target.value })} /></Field>
      {all.data && <fieldset className="hq-fieldset"><legend className="t-name">Disciplines (up to 8)</legend>
        <div className="chips">{all.data.map(d => <button key={d.slug} type="button" className={`chip${o.disciplines.includes(d.slug) ? ' on' : ''}`} aria-pressed={o.disciplines.includes(d.slug)} onClick={() => setO({ ...o, disciplines: o.disciplines.includes(d.slug) ? o.disciplines.filter(x => x !== d.slug) : o.disciplines.length < 8 ? [...o.disciplines, d.slug] : o.disciplines })}>{d.label}</button>)}</div></fieldset>}
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <Field id="op-city" label="City"><input id="op-city" className="input" maxLength={80} value={o.city} onChange={e => setO({ ...o, city: e.target.value })} /></Field>
        <Field id="op-dl" label="Deadline (optional)"><input id="op-dl" className="input" type="date" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <label className="row" style={{ gap: 6, minHeight: 44 }}><input type="checkbox" checked={o.remote} onChange={e => setO({ ...o, remote: e.target.checked })} /> Remote is fine</label>
      </div>
      <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={busy} onClick={post}>Post</button><button className="btn ghost" disabled={busy} onClick={onCancel}>Cancel</button></div>
    </section>
  )
}

/** Applications to one opportunity, for the people who manage it (organisation owners/admins, or the person who posted it). */
export function ApplicationsList({ oppId }: { oppId: string }) {
  const list = useAsync(() => applicationsFor(oppId), [oppId])
  const [busy, submit] = useSubmit()
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <p className="t-meta">No applications yet.</p>
  const act = (id: string, s: 'shortlisted' | 'declined' | 'accepted') => submit(async () => { try { await review(id, s); toast(APP_STATUS[s]); list.reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <ul className="list">{list.data!.map(a => (
      <li key={a.id} className="card stack" style={{ gap: 6 }}>
        <span className="t-name">{a.person ? <Link to={`/app/u/${a.person.username}?tab=work`}>{a.person.display_name}</Link> : 'An applicant'} <span className="t-meta">· {APP_STATUS[a.status]}</span></span>
        <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{a.message}</p>
        {a.items.length > 0 && <div className="chips">{a.items.map(i => i.kind === 'link' && i.url && httpsUrl(i.url) ? <a key={i.id} className="chip" href={i.url} target="_blank" rel="noopener noreferrer nofollow">{i.title}</a> : i.kind === 'post' ? <Link key={i.id} className="chip" to={`/app/posts/${i.post_id}`}>{i.title}</Link> : <Link key={i.id} className="chip" to={`/app/u/${a.person?.username}?tab=work`}>{i.title}</Link>)}</div>}
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {a.status !== 'shortlisted' && <button className="btn sm" disabled={busy} onClick={() => act(a.id, 'shortlisted')}>Shortlist</button>}
          {a.status !== 'accepted' && <button className="btn sm primary" disabled={busy} onClick={() => act(a.id, 'accepted')}>Accept</button>}
          {a.status !== 'declined' && <button className="btn sm ghost" disabled={busy} onClick={() => act(a.id, 'declined')}>Decline</button>}
        </div>
        {a.status === 'accepted' && <BookApplicant appId={a.id} name={a.person?.display_name ?? 'them'} />}
      </li>))}</ul>
  )
}

/** After accepting someone who takes bookings: request a booking with them. It is a request through the normal booking
 *  flow: they accept and set the price, then you pay inside the booking. Nothing is charged here. */
function BookApplicant({ appId, name }: { appId: string; name: string }) {
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(''), [time, setTime] = useState(''), [hours, setHours] = useState('2'), [where, setWhere] = useState(''), [msg, setMsg] = useState('')
  const [busy, submit] = useSubmit()
  if (!open) return <button className="btn sm" onClick={() => setOpen(true)}>Request a booking with {name}</button>
  const send = () => submit(async () => {
    const start = new Date(`${date}T${time}`), mins = Math.round(Number(hours) * 60)
    if (!date || !time || Number.isNaN(start.getTime())) return toast('Pick a date and time')
    if (!Number.isFinite(mins) || mins < 15 || mins > 1440) return toast('How long? (15 minutes to 24 hours)')
    if (msg.trim().length < 10) return toast('Say what the booking is for')
    try { const id = await bookApplicant(appId, start.toISOString(), mins, where, msg); toast('Request sent'); nav(`/app/bookings/${id}`) } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack opp-book" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Field id={`ob-d-${appId}`} label="Date"><input id={`ob-d-${appId}`} type="date" className="input" value={date} onChange={e => setDate(e.target.value)} /></Field>
        <Field id={`ob-t-${appId}`} label="Start"><input id={`ob-t-${appId}`} type="time" className="input" value={time} onChange={e => setTime(e.target.value)} /></Field>
        <Field id={`ob-h-${appId}`} label="Hours"><input id={`ob-h-${appId}`} className="input" inputMode="decimal" style={{ maxWidth: 80 }} value={hours} onChange={e => setHours(e.target.value)} /></Field>
      </div>
      <Field id={`ob-w-${appId}`} label="Where (optional)"><input id={`ob-w-${appId}`} className="input" maxLength={200} value={where} onChange={e => setWhere(e.target.value)} /></Field>
      <Field id={`ob-m-${appId}`} label="What is it for?"><textarea id={`ob-m-${appId}`} className="input" rows={3} maxLength={2000} value={msg} onChange={e => setMsg(e.target.value)} /></Field>
      <p className="t-support" style={{ margin: 0 }}>Nothing is charged now. {name} accepts and sets the price first; you pay inside the booking.</p>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn sm primary" disabled={busy} onClick={send}>Send booking request</button>
        <button className="btn sm ghost" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  )
}
