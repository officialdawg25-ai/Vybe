import { useEffect, useState, type FormEvent } from 'react'
import { AssistDraft } from '../components/AssistDraft'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, BadgeCheck, Bookmark, BookmarkCheck, Briefcase, Flag, MapPin, Search, Share2 } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { getCreator, listDisciplines, listPortfolio, type Discipline } from '../lib/creator'
import { APP_STATUS, COMPENSATION, apply, myApplications, withdraw } from '../lib/industry'
import {
  CATEGORIES, KINDS, KINDS_FOR, STATUS_LABEL, WORK_MODES, budgetText, create, explore, getOpportunity, isLive, label, mine, publishAs, save, saved,
  setStatus, shareUrl, stepProblem, toCents, unsave, update, type Category, type Draft, type ExploreFilter, type Opp,
} from '../lib/opportunities'
import { ApplicationsList } from '../components/OrgOpportunities'
import { ReportSheet } from '../components/Report'
import { NameTick } from '../components/VerifiedBadge'
import { Directory } from './Industry'
import { Avatar, Empty, ErrorState, Field, Spinner, Tabs, errMsg, toast } from '../ui'

type Tab = 'explore' | 'publish' | 'applications' | 'mine' | 'saved' | 'people'
const TABS: { id: Tab; label: string }[] = [
  { id: 'explore', label: 'Explore' }, { id: 'publish', label: 'Publish' }, { id: 'applications', label: 'Applications' },
  { id: 'mine', label: 'My opportunities' }, { id: 'saved', label: 'Saved' }, { id: 'people', label: 'People' },
]

/** Opportunities, inside Discover: find work, publish it, follow your applications and manage what you posted. */
export default function Opportunities() {
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'explore') as Tab
  useEffect(() => { document.title = 'Opportunities · VYBE' }, [])
  const disciplines = useAsync(() => listDisciplines(), [])
  return (
    <div className="stack hq opp" style={{ gap: 16 }}>
      <header className="opp-head">
        <Link to="/app/discover" className="t-meta opp-back"><ArrowLeft size={16} aria-hidden /> Discover</Link>
        <h1 className="t-title">Opportunities</h1>
        <p className="t-support">Gigs, brand deals, collaborations, jobs, castings, funding and more, posted by people and organisations on VYBE.</p>
      </header>
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={TABS} />
      {tab === 'explore' && <Explore />}
      {tab === 'publish' && <Publish editId={params.get('edit')} />}
      {tab === 'applications' && <MyApplications />}
      {tab === 'mine' && <Mine />}
      {tab === 'saved' && <SavedList />}
      {tab === 'people' && (disciplines.loading ? <Spinner /> : disciplines.error ? <ErrorState message={disciplines.error} onRetry={disciplines.reload} /> : <Directory all={disciplines.data as Discipline[]} />)}
    </div>
  )
}

// ---------------------------------------------------------------- shared pieces

const dateText = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const payText = (o: Opp) => budgetText(o) || label(COMPENSATION, o.compensation)
const whereText = (o: Opp) => (o.work_mode === 'remote' ? 'Remote' : `${o.city || 'Location on request'}${o.work_mode === 'hybrid' ? ' · hybrid' : ''}`)

/** Who posted it, with the same verification marks VYBE shows everywhere else. */
function Publisher({ o }: { o: Opp }) {
  if (o.organization) return (
    <Link to={`/app/pages/${o.organization.slug}`} className="opp-pub">
      <Avatar path={o.organization.avatar_path} name={o.organization.name} size="sm" kind="org" />
      <span className="nt"><span className="nt-t">{o.organization.name}</span>{o.organization.verified && <BadgeCheck className="vbadge" size={15} aria-label="Verified by VYBE" style={{ color: 'var(--brand)' }} />}</span>
    </Link>)
  if (o.publisher) return (
    <Link to={`/app/u/${o.publisher.username}`} className="opp-pub">
      <Avatar path={o.publisher.avatar_path} name={o.publisher.display_name || o.publisher.username} size="sm" />
      <NameTick name={o.publisher.display_name || o.publisher.username} profile={o.publisher} size={15} />
    </Link>)
  return null
}

function SaveButton({ o, onChange }: { o: Opp; onChange?: (saved: boolean) => void }) {
  const { uid } = useAuth()
  const [on, setOn] = useState(o.saved)
  const [busy, submit] = useSubmit()
  const toggle = () => submit(async () => {
    try { if (on) await unsave(o.id, uid!); else await save(o.id); setOn(!on); onChange?.(!on); toast(on ? 'Removed from saved' : 'Saved') } catch (e) { toast(errMsg(e)) }
  })
  return <button type="button" className="icon-btn" disabled={busy} aria-pressed={on} aria-label={on ? 'Remove from saved' : 'Save'} title={on ? 'Saved' : 'Save'} onClick={toggle}>{on ? <BookmarkCheck size={20} /> : <Bookmark size={20} />}</button>
}

async function share(o: Pick<Opp, 'id' | 'title'>) {
  const url = shareUrl(o.id)
  try { if (navigator.share) await navigator.share({ title: o.title, text: `Opportunity on VYBE: ${o.title}`, url }); else { await navigator.clipboard.writeText(url); toast('Link copied') } } catch { /* closed */ }
}

function OppCard({ o, onSavedChange }: { o: Opp; onSavedChange?: (s: boolean) => void }) {
  return (
    <li className="opp-card">
      <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
        <Link to={`/app/discover/opportunities/${o.id}`} className="grow opp-card-main">
          <span className="opp-cat">{label(CATEGORIES, o.category)} · {label(KINDS, o.kind)}</span>
          <span className="t-name opp-title">{o.title}</span>
          <span className="opp-meta"><span><MapPin size={14} aria-hidden /> {whereText(o)}</span><span>{payText(o)}</span>{o.deadline && <span>Apply by {dateText(o.deadline)}</span>}</span>
        </Link>
        <SaveButton o={o} onChange={onSavedChange} />
      </div>
      <div className="row between" style={{ gap: 8 }}>
        <Publisher o={o} />
        {o.my_application ? <span className="tag">{APP_STATUS[o.my_application.status] ?? o.my_application.status}</span> : !isLive(o) ? <span className="tag">{STATUS_LABEL[o.status]}</span> : null}
      </div>
    </li>
  )
}

// ---------------------------------------------------------------- explore

function Explore() {
  const [params] = useSearchParams()
  // Discover's Opportunities rail opens here on the category that was chosen there.
  const [f, setF] = useState<ExploreFilter>(() => { const c = params.get('category'); return c && CATEGORIES.some(([k]) => k === c) ? { category: c } : {} })
  const [q, setQ] = useState('')
  const list = useAsync(() => explore(f), [JSON.stringify(f)])
  const [more, setMore] = useState<Opp[]>([])
  const [end, setEnd] = useState(false)
  const [busy, submit] = useSubmit()
  useEffect(() => { setMore([]); setEnd(false) }, [JSON.stringify(f)])   // eslint-disable-line react-hooks/exhaustive-deps
  const all = [...(list.data ?? []), ...more]
  const loadMore = () => submit(async () => {
    const last = all[all.length - 1]; if (!last) return
    try { const next = await explore(f, last.published_at ?? last.created_at); setMore(m => [...m, ...next]); if (next.length < 30) setEnd(true) } catch (e) { toast(errMsg(e)) }
  })
  const search = (e: FormEvent) => { e.preventDefault(); setF({ ...f, q: q.trim() || undefined }) }
  return (
    <div className="stack" style={{ gap: 12 }}>
      <form role="search" aria-label="Search opportunities" onSubmit={search} className="dsearch">
        <Search size={20} aria-hidden />
        <input type="search" aria-label="Search opportunities" placeholder="Search titles and descriptions" value={q} onChange={e => setQ(e.target.value)} />
      </form>
      <div className="chips opp-cats" role="group" aria-label="Category">
        <button type="button" className={`chip${!f.category ? ' on' : ''}`} aria-pressed={!f.category} onClick={() => setF({ ...f, category: undefined })}>All</button>
        {CATEGORIES.map(([k, l]) => <button key={k} type="button" className={`chip${f.category === k ? ' on' : ''}`} aria-pressed={f.category === k} onClick={() => setF({ ...f, category: f.category === k ? undefined : k })}>{l}</button>)}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select aria-label="Where" className="input" style={{ width: 'auto' }} value={f.work_mode ?? ''} onChange={e => setF({ ...f, work_mode: e.target.value || undefined })}>
          <option value="">Anywhere</option>{WORK_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="City" className="input" style={{ width: 160 }} placeholder="City" defaultValue={f.city ?? ''} onBlur={e => setF({ ...f, city: e.target.value.trim() || undefined })} onKeyDown={e => { if (e.key === 'Enter') setF({ ...f, city: e.currentTarget.value.trim() || undefined }) }} />
        <label className="row" style={{ gap: 6, minHeight: 44 }}><input type="checkbox" checked={Boolean(f.paid)} onChange={e => setF({ ...f, paid: e.target.checked || undefined })} /> Paid only</label>
      </div>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : all.length === 0
        ? <Empty title="Nothing matches yet" action={<Link className="btn primary" to="/app/discover/opportunities?tab=publish">Publish an opportunity</Link>}>New opportunities appear here as soon as they are published.</Empty>
        : <>
            <ul className="opp-list">{all.map(o => <OppCard key={o.id} o={o} />)}</ul>
            {!end && all.length >= 30 && <button className="btn" disabled={busy} onClick={loadMore}>Show more</button>}
          </>}
    </div>
  )
}

function SavedList() {
  const list = useAsync(() => saved(), [])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="Nothing saved">Tap the bookmark on an opportunity to keep it here.</Empty>
  return <ul className="opp-list">{list.data!.map(o => <OppCard key={o.id} o={o} onSavedChange={s => { if (!s) list.setData(list.data!.filter(x => x.id !== o.id)) }} />)}</ul>
}

// ---------------------------------------------------------------- one opportunity (shareable link)

export function OpportunityPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const o = useAsync(() => getOpportunity(id!), [id])
  const [reporting, setReporting] = useState(false)
  const [showApps, setShowApps] = useState(false)
  useEffect(() => { if (o.data) document.title = `${o.data.title} · Opportunities · VYBE` }, [o.data])
  if (o.loading) return <Spinner />
  if (o.error) return <ErrorState message={o.error} onRetry={o.reload} />
  if (!o.data) return <Empty title="This opportunity isn’t available" action={<Link className="btn" to="/app/discover/opportunities">Explore opportunities</Link>}>It may have been closed or removed.</Empty>
  const x = o.data
  return (
    <article className="stack hq opp" style={{ gap: 14 }}>
      <button type="button" className="t-meta opp-back linklike" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app/discover/opportunities'))}><ArrowLeft size={16} aria-hidden /> Back</button>
      <header className="opp-hero">
        <span className="opp-cat">{label(CATEGORIES, x.category)} · {label(KINDS, x.kind)}{x.subcategory ? ` · ${x.subcategory}` : ''}</span>
        <h1 className="t-title">{x.title}</h1>
        <Publisher o={x} />
        <div className="opp-facts">
          <span><MapPin size={16} aria-hidden /> {whereText(x)}</span>
          <span><Briefcase size={16} aria-hidden /> {payText(x)}{x.openings > 1 ? ` · ${x.openings} openings` : ''}</span>
          {x.starts_at && <span>Starts {dateText(x.starts_at)}</span>}
          <span>{x.deadline ? `Apply by ${dateText(x.deadline)}` : 'No deadline'}</span>
          {!isLive(x) && <span className="tag">{STATUS_LABEL[x.status]}</span>}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <SaveButton o={x} />
          <button type="button" className="icon-btn" aria-label="Share" title="Share" onClick={() => share(x)}><Share2 size={20} /></button>
          {!x.can_manage && <button type="button" className="icon-btn" aria-label="Report" title="Report" onClick={() => setReporting(true)}><Flag size={20} /></button>}
        </div>
      </header>
      <section className="card stack" style={{ gap: 8 }}>
        <h2 className="t-section">About</h2>
        <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{x.description}</p>
        {x.requirements && <><h2 className="t-section">What you’ll need</h2><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{x.requirements}</p></>}
        {x.compensation_note && <p className="t-meta" style={{ margin: 0 }}>{label(COMPENSATION, x.compensation)}: {x.compensation_note}</p>}
        <p className="t-meta" style={{ margin: 0 }}>Amounts are what the publisher states. VYBE doesn’t take payment for opportunities; never pay a fee to apply. Paid work booked through VYBE goes through VYBE’s checkout.</p>
      </section>
      {x.can_manage
        ? <section className="card stack" style={{ gap: 8 }}>
            <div className="row between"><h2 className="t-section">Applications</h2><Link className="btn sm" to={`/app/discover/opportunities?tab=mine`}>Manage</Link></div>
            {showApps ? <ApplicationsList oppId={x.id} /> : <button className="btn" onClick={() => setShowApps(true)}>Show applications</button>}
          </section>
        : <ApplyBox o={x} onDone={o.reload} />}
      {reporting && <ReportSheet target={{ type: 'opportunity', id: x.id }} onClose={() => setReporting(false)} />}
    </article>
  )
}

function ApplyBox({ o, onDone }: { o: Opp; onDone: () => void }) {
  const { uid } = useAuth()
  const creator = useAsync(() => getCreator(uid!), [uid])
  const items = useAsync(() => (creator.data ? listPortfolio(uid!) : Promise.resolve([])), [creator.data, uid])
  const [msg, setMsg] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, submit] = useSubmit()
  if (o.my_application && o.my_application.status !== 'withdrawn') return (
    <section className="card"><p style={{ margin: 0 }}>You applied. Status: <b>{APP_STATUS[o.my_application.status]}</b>. <Link to="/app/discover/opportunities?tab=applications">Your applications</Link></p></section>)
  if (!isLive(o)) return <section className="card"><p className="t-meta" style={{ margin: 0 }}>This opportunity isn’t taking applications.</p></section>
  const send = () => submit(async () => {
    if (msg.trim().length < 10) return toast('Write at least a sentence about why you’re a fit')
    try { await apply(o.id, msg, picked); toast('Application sent'); onDone() } catch (e) { toast(errMsg(e)) }
  })
  const usable = (items.data ?? []).filter(i => i.visibility !== 'private')
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby="ap-h">
      <h2 id="ap-h" className="t-section">Apply</h2>
      <Field id="ap-msg" label="Your message" hint={`${msg.length}/2000`}><textarea id="ap-msg" className="input" rows={5} maxLength={2000} value={msg} onChange={e => setMsg(e.target.value)} /></Field>
      <div className="wh-row"><AssistDraft task="opportunity_cover" id={o.id} label="Draft my note" title="Draft a cover note" notes
        notesLabel="About you" notesHint="Your experience, what you’d bring, when you’re free. Only what you write here is used." onUse={t => setMsg(t.slice(0, 2000))} /></div>
      {usable.length > 0
        ? <fieldset className="hq-fieldset"><legend className="t-name">Attach portfolio items (optional, up to 6)</legend>
            <div className="chips">{usable.map(i => <button key={i.id} type="button" className={`chip${picked.includes(i.id) ? ' on' : ''}`} aria-pressed={picked.includes(i.id)} onClick={() => setPicked(picked.includes(i.id) ? picked.filter(x => x !== i.id) : picked.length < 6 ? [...picked, i.id] : picked)}>{i.title}</button>)}</div>
            <p className="t-meta">Whoever manages this opportunity can see the items you attach, including ones you show to followers only.</p></fieldset>
        : !creator.loading && !creator.data && <p className="t-meta">Want to attach your work? <Link to="/app/hq">Turn on Creator HQ</Link> to build a portfolio.</p>}
      <div><button className="btn primary" disabled={busy} onClick={send}>Send application</button></div>
    </section>
  )
}

// ---------------------------------------------------------------- your applications

function MyApplications() {
  const { uid } = useAuth()
  const list = useAsync(() => myApplications(uid!), [uid])
  const [busy, submit] = useSubmit()
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="No applications yet" action={<Link className="btn" to="/app/discover/opportunities">Explore opportunities</Link>}>Everything you apply for is tracked here.</Empty>
  return (
    <ul className="list">{list.data!.map(a => (
      <li key={a.id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Link to={`/app/discover/opportunities/${a.opportunity_id}`} className="grow" style={{ minWidth: 0, color: 'inherit', textDecoration: 'none' }}>
          <span className="t-name">{a.opportunity?.title ?? 'Opportunity'}</span>
          <span className="t-meta" style={{ display: 'block' }}>Applied {dateText(a.created_at)} · <b>{APP_STATUS[a.status]}</b>{a.opportunity && a.opportunity.status !== 'open' ? ` · ${STATUS_LABEL[a.opportunity.status] ?? a.opportunity.status}` : ''}</span>
        </Link>
        {(a.status === 'submitted' || a.status === 'shortlisted') && <button className="btn sm" disabled={busy} onClick={() => submit(async () => { if (!window.confirm('Withdraw this application?')) return; try { await withdraw(a.id); list.reload() } catch (e) { toast(errMsg(e)) } })}>Withdraw</button>}
      </li>))}</ul>
  )
}

// ---------------------------------------------------------------- what you manage

const NEXT: Record<Opp['status'], [Opp['status'], string][]> = {
  draft: [['open', 'Publish']], open: [['paused', 'Pause'], ['filled', 'Mark filled'], ['closed', 'Close']],
  paused: [['open', 'Resume'], ['closed', 'Close']], closed: [['open', 'Reopen'], ['archived', 'Archive']], filled: [['open', 'Reopen'], ['archived', 'Archive']], archived: [],
}

function Mine() {
  const [archived, setArchived] = useState(false)
  const list = useAsync(() => mine(archived), [archived])
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, submit] = useSubmit()
  const nav = useNavigate()
  const act = (o: Opp, s: Opp['status']) => submit(async () => {
    if (s === 'archived' && !window.confirm('Archive this opportunity? Archived ones can’t be reopened.')) return
    try { await setStatus(o.id, s); toast(STATUS_LABEL[s]); list.reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="row" style={{ gap: 6, minHeight: 44 }}><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} /> Show archived</label>
        <Link className="btn primary" to="/app/discover/opportunities?tab=publish">Publish an opportunity</Link>
      </div>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : !list.data!.length
        ? <Empty title={archived ? 'Nothing archived' : 'You haven’t published anything yet'}>Opportunities you post, and those of organisations you manage, appear here.</Empty>
        : <ul className="list">{list.data!.map(o => {
            const counts = o.application_counts ?? {}
            const total = Object.values(counts).reduce((s, n) => s + n, 0)
            return (
              <li key={o.id} className="item stack" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Link to={`/app/discover/opportunities/${o.id}`} className="grow" style={{ minWidth: 0, color: 'inherit', textDecoration: 'none' }}>
                    <span className="t-name">{o.title}</span>
                    <span className="t-meta" style={{ display: 'block' }}>{o.organization ? o.organization.name : 'You'} · <b>{STATUS_LABEL[o.status]}</b>{o.visibility === 'unlisted' ? ' · link only' : ''} · {total} application{total === 1 ? '' : 's'}{counts.submitted ? ` (${counts.submitted} new)` : ''}</span>
                  </Link>
                </div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {o.status !== 'archived' && <button className="btn sm" onClick={() => nav(`/app/discover/opportunities?tab=publish&edit=${o.id}`)}>Edit</button>}
                  {o.status !== 'draft' && <button className="btn sm" onClick={() => setOpenId(openId === o.id ? null : o.id)} aria-expanded={openId === o.id}>Applications</button>}
                  {NEXT[o.status].map(([s, l]) => <button key={s} className={`btn sm${s === 'open' ? ' primary' : ' ghost'}`} disabled={busy} onClick={() => act(o, s)}>{l}</button>)}
                  {o.status !== 'draft' && <button className="btn sm ghost" onClick={() => share(o)}><Share2 size={14} aria-hidden /> Share</button>}
                </div>
                {openId === o.id && <ApplicationsList oppId={o.id} />}
              </li>)
          })}</ul>}
    </div>
  )
}

// ---------------------------------------------------------------- publish (7 steps)

const STEPS = ['Type', 'Basics', 'Details', 'Location', 'Pay', 'Timing', 'Review']
const BLANK: Draft = {
  kind: 'gig', category: 'performance', subcategory: '', title: '', description: '', requirements: '', disciplines: [], city: '', country_code: null,
  work_mode: 'onsite', compensation: 'paid', compensation_note: '', budget_min_cents: null, budget_max_cents: null, currency: 'ZAR', openings: 1,
  deadline: null, starts_at: null, visibility: 'public',
}
const toDraft = (o: Opp): Draft => ({ ...BLANK, ...Object.fromEntries(Object.keys(BLANK).map(k => [k, o[k as keyof Opp]])) } as Draft)
const dayInput = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : '')
const fromDay = (v: string, end = true) => (v ? new Date(`${v}T${end ? '23:59:00' : '09:00:00'}`).toISOString() : null)
const centsInput = (c: number | null) => (c == null ? '' : String(c / 100))

function Publish({ editId }: { editId: string | null }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const orgs = useAsync(() => publishAs(uid!), [uid])
  const all = useAsync(() => listDisciplines(), [])
  const existing = useAsync(() => (editId ? getOpportunity(editId) : Promise.resolve(null)), [editId])
  const [step, setStep] = useState(0)
  const [d, setD] = useState<Draft>(BLANK)
  const [as, setAs] = useState<string>('')   // '' = yourself
  const [money, setMoney] = useState({ min: '', max: '' })
  const [busy, submit] = useSubmit()
  useEffect(() => {
    const o = existing.data
    if (o) { setD(toDraft(o)); setAs(o.organization_id ?? ''); setMoney({ min: centsInput(o.budget_min_cents), max: centsInput(o.budget_max_cents) }); setStep(0) }
  }, [existing.data])
  if (editId && existing.loading) return <Spinner />
  if (editId && !existing.data?.can_manage) return <ErrorState message="You can’t edit this opportunity." />
  const editing = existing.data
  const set = (p: Partial<Draft>) => setD(x => ({ ...x, ...p }))
  const withMoney = (): Draft => ({ ...d, budget_min_cents: d.compensation === 'unpaid' ? null : toCents(money.min), budget_max_cents: d.compensation === 'unpaid' ? null : toCents(money.max) })
  const go = (to: number) => {
    if (to > step) {
      let full: Draft
      try { full = withMoney() } catch (e) { return toast(errMsg(e)) }
      for (let s = step; s < to; s++) { const p = stepProblem(s, full); if (p) { setStep(s); return toast(p) } }
    }
    setStep(to); window.scrollTo({ top: 0 })
  }
  const finish = (publish: boolean) => submit(async () => {
    let full: Draft
    try { full = withMoney() } catch (e) { return toast(errMsg(e)) }
    for (let s = 0; s < 6; s++) { const p = stepProblem(s, full); if (p) { setStep(s); return toast(p) } }
    try {
      if (editing) {
        await update(editing.id, full)
        if (publish && editing.status === 'draft') await setStatus(editing.id, 'open')
        toast('Saved'); nav(`/app/discover/opportunities/${editing.id}`)
      } else {
        const id = await create(as || null, full, publish)
        toast(publish ? 'Published' : 'Draft saved'); nav(publish ? `/app/discover/opportunities/${id}` : '/app/discover/opportunities?tab=mine')
      }
    } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 14 }}>
      <ol className="opp-steps" aria-label="Steps">
        {STEPS.map((s, i) => <li key={s}><button type="button" className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined} onClick={() => go(i)}>{i + 1}<span>{s}</span></button></li>)}
      </ol>
      <section className="card stack" style={{ gap: 12 }} aria-label={STEPS[step]}>
        {step === 0 && <>
          <h2 className="t-section">What are you offering?</h2>
          <div className="chips opp-cats" role="group" aria-label="Category">
            {CATEGORIES.map(([k, l]) => <button key={k} type="button" className={`chip${d.category === k ? ' on' : ''}`} aria-pressed={d.category === k} onClick={() => set({ category: k, kind: KINDS_FOR[k as Category].includes(d.kind) ? d.kind : KINDS_FOR[k as Category][0] })}>{l}</button>)}
          </div>
          <Field id="pb-kind" label="Kind"><select id="pb-kind" className="input" value={d.kind} onChange={e => set({ kind: e.target.value as Draft['kind'] })}>{KINDS_FOR[d.category].map(k => <option key={k} value={k}>{label(KINDS, k)}</option>)}</select></Field>
          <Field id="pb-sub" label="Speciality (optional)" hint="For example: wedding DJ, product shoot, U-19 trials"><input id="pb-sub" className="input" maxLength={60} value={d.subcategory} onChange={e => set({ subcategory: e.target.value })} /></Field>
          {!editing && <Field id="pb-as" label="Publish as">
            <select id="pb-as" className="input" value={as} onChange={e => setAs(e.target.value)} disabled={orgs.loading}>
              <option value="">Yourself</option>{(orgs.data ?? []).map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select></Field>}
        </>}
        {step === 1 && <>
          <h2 className="t-section">The basics</h2>
          <Field id="pb-t" label="Title" hint={`${d.title.length}/120`}><input id="pb-t" className="input" maxLength={120} value={d.title} onChange={e => set({ title: e.target.value })} /></Field>
          <Field id="pb-d" label="Description" hint={`What it is, who it’s for, what happens next. ${d.description.length}/4000`}><textarea id="pb-d" className="input" rows={7} maxLength={4000} value={d.description} onChange={e => set({ description: e.target.value })} /></Field>
          <div className="wh-row"><AssistDraft task="opportunity_brief" label="Structure from notes" title="Write the brief" notes
            notesLabel="Your notes" notesHint="Rough notes are fine: what it is, who you need, where, when, pay." onUse={t => set({ description: t.slice(0, 4000) })} /></div>
        </>}
        {step === 2 && <>
          <h2 className="t-section">Who you’re looking for</h2>
          <Field id="pb-r" label="Requirements (optional)" hint={`Experience, equipment, availability, age limits… ${d.requirements.length}/2000`}><textarea id="pb-r" className="input" rows={5} maxLength={2000} value={d.requirements} onChange={e => set({ requirements: e.target.value })} /></Field>
          {all.data && <fieldset className="hq-fieldset"><legend className="t-name">Disciplines (optional, up to 8)</legend>
            <div className="chips">{all.data.map(x => <button key={x.slug} type="button" className={`chip${d.disciplines.includes(x.slug) ? ' on' : ''}`} aria-pressed={d.disciplines.includes(x.slug)}
              onClick={() => set({ disciplines: d.disciplines.includes(x.slug) ? d.disciplines.filter(s => s !== x.slug) : d.disciplines.length < 8 ? [...d.disciplines, x.slug] : d.disciplines })}>{x.label}</button>)}</div></fieldset>}
        </>}
        {step === 3 && <>
          <h2 className="t-section">Where</h2>
          <div className="chips" role="radiogroup" aria-label="Where the work happens">{WORK_MODES.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={d.work_mode === k} className={`chip${d.work_mode === k ? ' on' : ''}`} onClick={() => set({ work_mode: k })}>{l}</button>)}</div>
          {d.work_mode !== 'remote' && <Field id="pb-city" label="City"><input id="pb-city" className="input" maxLength={80} value={d.city} onChange={e => set({ city: e.target.value })} /></Field>}
          <Field id="pb-cc" label="Country code (optional)" hint="Two letters, like ZA or NG"><input id="pb-cc" className="input" style={{ width: 90 }} maxLength={2} value={d.country_code ?? ''} onChange={e => set({ country_code: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') || null })} /></Field>
        </>}
        {step === 4 && <>
          <h2 className="t-section">Pay</h2>
          <div className="chips" role="radiogroup" aria-label="Compensation">{COMPENSATION.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={d.compensation === k} className={`chip${d.compensation === k ? ' on' : ''}`} onClick={() => set({ compensation: k })}>{l}</button>)}</div>
          {d.compensation !== 'unpaid' && <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
            <Field id="pb-cur" label="Currency"><input id="pb-cur" className="input" style={{ width: 90 }} maxLength={3} value={d.currency} onChange={e => set({ currency: e.target.value.toUpperCase() })} /></Field>
            <Field id="pb-min" label="From (optional)"><input id="pb-min" className="input" inputMode="decimal" style={{ width: 140 }} value={money.min} onChange={e => setMoney({ ...money, min: e.target.value })} /></Field>
            <Field id="pb-max" label="Up to (optional)"><input id="pb-max" className="input" inputMode="decimal" style={{ width: 140 }} value={money.max} onChange={e => setMoney({ ...money, max: e.target.value })} /></Field>
          </div>}
          <Field id="pb-note" label="Pay details (optional)" hint="In your own words, e.g. “per set, plus transport”."><input id="pb-note" className="input" maxLength={200} value={d.compensation_note} onChange={e => set({ compensation_note: e.target.value })} /></Field>
          <p className="t-meta">VYBE shows these amounts as you enter them and doesn’t take payment for opportunities. Never ask applicants for a fee.</p>
        </>}
        {step === 5 && <>
          <h2 className="t-section">Timing and reach</h2>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <Field id="pb-dl" label="Applications close (optional)"><input id="pb-dl" type="date" className="input" value={dayInput(d.deadline)} onChange={e => set({ deadline: fromDay(e.target.value) })} /></Field>
            <Field id="pb-st" label="Work starts (optional)"><input id="pb-st" type="date" className="input" value={dayInput(d.starts_at)} onChange={e => set({ starts_at: fromDay(e.target.value, false) })} /></Field>
            <Field id="pb-op" label="Openings"><input id="pb-op" type="number" min={1} max={500} className="input" style={{ width: 100 }} value={d.openings} onChange={e => set({ openings: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} /></Field>
          </div>
          <div className="chips" role="radiogroup" aria-label="Who can find it">
            <button type="button" role="radio" aria-checked={d.visibility === 'public'} className={`chip${d.visibility === 'public' ? ' on' : ''}`} onClick={() => set({ visibility: 'public' })}>Everyone on VYBE</button>
            <button type="button" role="radio" aria-checked={d.visibility === 'unlisted'} className={`chip${d.visibility === 'unlisted' ? ' on' : ''}`} onClick={() => set({ visibility: 'unlisted' })}>Only people with the link</button>
          </div>
        </>}
        {step === 6 && <Review d={d} money={money} as={as ? orgs.data?.find(g => g.id === as)?.name ?? 'Organisation' : editing?.organization?.name ?? 'You'} />}
      </section>
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn ghost" disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
        {step < 6
          ? <button className="btn primary" onClick={() => go(step + 1)}>Next</button>
          : <div className="row" style={{ gap: 8 }}>
              {(!editing || editing.status === 'draft') && <button className="btn" disabled={busy} onClick={() => finish(false)}>Save draft</button>}
              <button className="btn primary" disabled={busy} onClick={() => finish(!editing || editing.status === 'draft')}>{editing && editing.status !== 'draft' ? 'Save changes' : 'Publish'}</button>
            </div>}
      </div>
    </div>
  )
}

function Review({ d, money, as }: { d: Draft; money: { min: string; max: string }; as: string }) {
  let pay = label(COMPENSATION, d.compensation)
  try { const b = budgetText({ budget_min_cents: toCents(money.min), budget_max_cents: toCents(money.max), currency: d.currency || 'ZAR' }); if (b && d.compensation !== 'unpaid') pay = `${pay} · ${b}` } catch { /* shown on Next */ }
  const rows: [string, string][] = [
    ['Publisher', as], ['Category', `${label(CATEGORIES, d.category)} · ${label(KINDS, d.kind)}${d.subcategory ? ` · ${d.subcategory}` : ''}`], ['Title', d.title],
    ['Where', d.work_mode === 'remote' ? 'Remote' : `${d.city}${d.country_code ? `, ${d.country_code}` : ''} (${label(WORK_MODES, d.work_mode)})`], ['Pay', pay],
    ['Applications close', d.deadline ? dateText(d.deadline) : 'No deadline'], ['Openings', String(d.openings)], ['Visible to', d.visibility === 'public' ? 'Everyone on VYBE' : 'Only people with the link'],
  ]
  return <>
    <h2 className="t-section">Check and publish</h2>
    <dl className="opp-review">{rows.map(([k, v]) => <div key={k}><dt className="t-meta">{k}</dt><dd>{v}</dd></div>)}</dl>
    <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{d.description}</p>
  </>
}
