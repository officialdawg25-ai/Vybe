import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { OPEN_TO, getCreator, listDisciplines, listPortfolio, type Discipline } from '../lib/creator'
import { APP_STATUS, COMPENSATION, OPP_KINDS, apply, directory, label, myApplications, openOpportunities, withdraw, type DirectoryEntry, type Opportunity } from '../lib/industry'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, Tabs, errMsg, toast } from '../ui'

type Tab = 'directory' | 'opportunities' | 'applications'
const TABS: { id: Tab; label: string }[] = [{ id: 'directory', label: 'Directory' }, { id: 'opportunities', label: 'Opportunities' }, { id: 'applications', label: 'My applications' }]

/** VYBE INDUSTRY: find creators, and find or apply to opportunities posted by organisations. */
export default function Industry() {
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'directory') as Tab
  useEffect(() => { document.title = 'Industry · VYBE' }, [])
  const disciplines = useAsync(() => listDisciplines(), [])
  return (
    <div className="stack hq" style={{ gap: 16 }}>
      <header>
        <h1 className="t-title">Industry</h1>
        <p className="t-support">Find creators by what they do, and work posted by labels, venues, promoters and brands on VYBE.</p>
      </header>
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={TABS} />
      {disciplines.loading ? <Spinner /> : disciplines.error ? <ErrorState message={disciplines.error} onRetry={disciplines.reload} /> : <>
        {tab === 'directory' && <Directory all={disciplines.data!} />}
        {tab === 'opportunities' && <Opportunities all={disciplines.data!} />}
        {tab === 'applications' && <MyApplications />}
      </>}
    </div>
  )
}

const discLabel = (all: Discipline[], s: string) => all.find(d => d.slug === s)?.label ?? s

export function Directory({ all }: { all: Discipline[] }) {
  const [f, setF] = useState({ discipline: '', city: '', open_to: '', q: '' })
  const [applied, setApplied] = useState(f)
  const [extra, setExtra] = useState<DirectoryEntry[]>([])
  const [more, setMore] = useSubmit()
  const list = useAsync(() => directory(applied), [applied])
  useEffect(() => setExtra([]), [applied])
  const rows = [...(list.data ?? []), ...extra]
  const search = (e: FormEvent) => { e.preventDefault(); setApplied({ ...f }) }
  return (
    <div className="stack" style={{ gap: 12 }}>
      <form className="ind-filters" onSubmit={search} role="search" aria-label="Find creators">
        <Field id="ind-q" label="Name or headline"><input id="ind-q" className="input" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} /></Field>
        <Field id="ind-d" label="Discipline"><select id="ind-d" className="input" value={f.discipline} onChange={e => setF({ ...f, discipline: e.target.value })}><option value="">Any</option>{all.map(d => <option key={d.slug} value={d.slug}>{d.label}</option>)}</select></Field>
        <Field id="ind-c" label="City"><input id="ind-c" className="input" value={f.city} onChange={e => setF({ ...f, city: e.target.value })} /></Field>
        <Field id="ind-o" label="Open to"><select id="ind-o" className="input" value={f.open_to} onChange={e => setF({ ...f, open_to: e.target.value })}><option value="">Anything</option>{OPEN_TO.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <div className="ind-go"><button className="btn primary" type="submit">Search</button></div>
      </form>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : rows.length === 0 ? <Empty title="No creators found">Try fewer filters. Only creators who share their creator page with you are listed.</Empty> : (
        <ul className="ind-grid">{rows.map(p => (
          <li key={p.id} className="card ind-card">
            <Link to={`/app/u/${p.username}?tab=work`} className="row" style={{ gap: 10, color: 'inherit', textDecoration: 'none' }}>
              <Avatar path={p.avatar_path} name={p.display_name} uid={p.id} />
              <span className="grow" style={{ minWidth: 0 }}><span className="t-name clamp-1" style={{ display: 'block' }}>{p.display_name}</span><span className="t-meta clamp-1">@{p.username}{p.location ? ` · ${p.location}` : ''}</span></span>
            </Link>
            {p.headline && <p className="clamp-2" style={{ margin: '8px 0 0' }}>{p.headline}</p>}
            <div className="chips" style={{ marginTop: 8 }}>{p.disciplines.slice(0, 3).map((d, i) => <span key={d} className={`chip static${i === 0 ? ' on' : ''}`}>{discLabel(all, d)}</span>)}</div>
            {p.open_to.length > 0 && <p className="t-meta" style={{ marginTop: 6 }}>Open to {p.open_to.map(o => label(OPEN_TO, o).toLowerCase()).join(', ')}</p>}
          </li>))}</ul>
      )}
      {(list.data?.length ?? 0) === 30 && rows.length % 30 === 0 && (
        <button className="btn" disabled={more} onClick={() => setMore(async () => { try { const r = await directory(applied, rows.length); setExtra(x => [...x, ...r]) } catch (e) { toast(errMsg(e)) } })}>Show more</button>
      )}
    </div>
  )
}

const deadlineText = (d: string | null) => (d ? `Apply by ${new Date(d).toLocaleDateString()}` : 'No deadline')

function Opportunities({ all }: { all: Discipline[] }) {
  const { uid } = useAuth()
  const [disc, setDisc] = useState('')
  const list = useAsync(() => openOpportunities(disc || undefined), [disc])
  const creator = useAsync(() => getCreator(uid!), [uid])
  const [open, setOpen] = useState<Opportunity | null>(null)
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label htmlFor="op-d" className="t-meta">Discipline</label>
        <select id="op-d" className="input" style={{ width: 'auto' }} value={disc} onChange={e => setDisc(e.target.value)}><option value="">Any</option>{all.map(d => <option key={d.slug} value={d.slug}>{d.label}</option>)}</select>
      </div>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : list.data!.length === 0 ? <Empty title="No open opportunities">When organisations post gigs, collaborations, castings and open calls, they appear here.</Empty> : (
        <ul className="list">{list.data!.map(o => (
          <li key={o.id} className="item"><button className="ind-opp" onClick={() => setOpen(o)}>
            <span className="t-name">{o.title}</span>
            <span className="t-meta" style={{ display: 'block' }}>{o.organizations?.name ?? 'Organisation'} · {label(OPP_KINDS, o.kind)} · {label(COMPENSATION, o.compensation)}{o.city ? ` · ${o.city}` : ''}{o.remote ? ' · remote OK' : ''}</span>
            <span className="t-meta" style={{ display: 'block' }}>{deadlineText(o.deadline)}</span>
          </button></li>))}</ul>
      )}
      {open && <OpportunitySheet o={open} all={all} canApply={Boolean(creator.data)} onClose={() => setOpen(null)} />}
    </div>
  )
}

function OpportunitySheet({ o, all, canApply, onClose }: { o: Opportunity; all: Discipline[]; canApply: boolean; onClose: () => void }) {
  const { uid } = useAuth()
  const [msg, setMsg] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, submit] = useSubmit()
  const items = useAsync(() => (canApply ? listPortfolio(uid!) : Promise.resolve([])), [canApply, uid])
  const send = () => submit(async () => {
    if (msg.trim().length < 10) return toast('Write at least a sentence about why you’re a fit')
    try { await apply(o.id, msg, picked); toast('Application sent'); onClose() } catch (e) { toast(errMsg(e)) }
  })
  const usable = (items.data ?? []).filter(i => i.visibility !== 'private')
  return (
    <Sheet title={o.title} onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <p className="t-meta">{o.organizations ? <Link to={`/app/pages/${o.organizations.slug}`}>{o.organizations.name}</Link> : 'Organisation'} · {label(OPP_KINDS, o.kind)} · {deadlineText(o.deadline)}</p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{o.description}</p>
        <p className="t-meta">{label(COMPENSATION, o.compensation)}{o.compensation_note ? `: ${o.compensation_note}` : ''}. Terms are agreed directly with the organisation; VYBE doesn’t handle payment for opportunities.</p>
        {o.disciplines.length > 0 && <div className="chips">{o.disciplines.map(d => <span key={d} className="chip static">{discLabel(all, d)}</span>)}</div>}
        {!canApply ? <p className="t-support"><Link to="/app/hq">Turn on Creator HQ</Link> to apply with your portfolio.</p> : <>
          <Field id="ap-msg" label="Your message" hint={`${msg.length}/2000`}><textarea id="ap-msg" className="input" rows={4} maxLength={2000} value={msg} onChange={e => setMsg(e.target.value)} /></Field>
          {usable.length > 0 && <fieldset className="hq-fieldset"><legend className="t-name">Attach portfolio items (up to 6)</legend>
            <div className="chips">{usable.map(i => <button key={i.id} type="button" className={`chip${picked.includes(i.id) ? ' on' : ''}`} aria-pressed={picked.includes(i.id)} onClick={() => setPicked(picked.includes(i.id) ? picked.filter(x => x !== i.id) : picked.length < 6 ? [...picked, i.id] : picked)}>{i.title}</button>)}</div>
            <p className="t-meta">The organisation can see the items you attach, including ones you show to followers only.</p></fieldset>}
          <div><button className="btn primary" disabled={busy} onClick={send}>Send application</button></div>
        </>}
      </div>
    </Sheet>
  )
}

function MyApplications() {
  const { uid } = useAuth()
  const list = useAsync(() => myApplications(uid!), [uid])
  const [busy, submit] = useSubmit()
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="No applications yet">Apply to opportunities from the Opportunities tab.</Empty>
  return (
    <ul className="list">{list.data!.map(a => (
      <li key={a.id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="t-name">{a.opportunity?.title ?? 'Opportunity'}</span>
          <span className="t-meta" style={{ display: 'block' }}>{a.opportunity?.organizations?.name ?? ''}{a.opportunity?.status === 'closed' ? ' · closed' : ''} · {APP_STATUS[a.status]}</span>
        </span>
        {(a.status === 'submitted' || a.status === 'shortlisted') && <button className="btn sm" disabled={busy} onClick={() => submit(async () => { if (!window.confirm('Withdraw this application?')) return; try { await withdraw(a.id); list.reload() } catch (e) { toast(errMsg(e)) } })}>Withdraw</button>}
      </li>))}</ul>
  )
}
