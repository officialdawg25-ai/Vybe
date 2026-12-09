import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { AssistDraft } from '../components/AssistDraft'
import type { RecapDraft } from '../lib/intelligence'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft, Check, ChevronLeft, ChevronRight, Clapperboard, EyeOff, Flag, ImagePlus, Lock, Pause, Play, Plus, Share2, Sparkles, ThumbsDown, ThumbsUp, Trash2, Users, X,
} from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { uploadMedia } from '../lib/media'
import { hlsMode, isStreamPath, useHlsAttach, useStreamSource } from '../lib/stream'
import {
  MODES, PHOTO_MS, ROLE_LABEL, STATES, VIA_LABEL, VISIBILITY, addAsset, arrange, canContribute, capturedAt, consent, contributorLine, contributors, create, curate,
  decide, decideSuggestion, deleteChapter, friendsToInvite, getExperience, home, invite, join, leave, myEvents, myStudio, personName, playlist, priceText,
  publish, recapUrl, removeMine, saveChapter, setRole, setState, stateLabel, suggest, suggestions, thumbPath, timeline, updateExperience, updateRecap,
  version, vote, myStreams, createFromLive, shareToReels, myReels, reelable, type MyStream, type Asset, type Card, type Experience, type Member, type Mode, type State, type Visibility,
} from '../lib/recaps'
import { ReportSheet } from '../components/Report'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, Tabs, errMsg, toast, useSigned, useSignedState } from '../ui'

const dateText = (d: string) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const dayText = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const timeText = (d: string) => new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

type HubTab = 'mine' | 'join' | 'public' | 'plan'
const HUB_TABS: { id: HubTab; label: string }[] = [{ id: 'mine', label: 'Yours' }, { id: 'join', label: 'Join' }, { id: 'public', label: 'Public' }, { id: 'plan', label: 'Studio plan' }]

/** Recaps: one experience, different perspectives, one shared story. */
export default function Recaps() {
  const [params, setParams] = useSearchParams()
  const tab = (HUB_TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'mine') as HubTab
  const [making, setMaking] = useState(params.get('new') === '1')
  useEffect(() => { document.title = 'Recaps · VYBE' }, [])
  const data = useAsync(() => home(), [])
  return (
    <div className="stack rcp" style={{ gap: 16 }}>
      <header className="rcp-head">
        <div>
          <h1 className="t-title"><Clapperboard size={22} aria-hidden /> Recaps</h1>
          <p className="t-support">One experience. Different perspectives. One shared story.</p>
        </div>
        <button className="btn primary" onClick={() => setMaking(true)}><Plus size={16} aria-hidden /> New recap</button>
      </header>
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={HUB_TABS} />
      {tab === 'plan' ? <StudioPlan /> : data.loading ? <Spinner /> : data.error ? <ErrorState message={data.error} onRetry={data.reload} /> : (() => {
        const list = tab === 'mine' ? data.data!.mine : tab === 'join' ? data.data!.suggested : data.data!.public
        if (!list.length) return tab === 'mine'
          ? <Empty title="No recaps yet" action={<button className="btn primary" onClick={() => setMaking(true)}>Start one</button>}>Start a recap for something you are doing, or join one from an event you went to.</Empty>
          : tab === 'join' ? <Empty title="Nothing to join right now">When an event you registered for, bought a ticket to or checked in at starts a recap, it shows up here.</Empty>
          : <Empty title="No public recaps yet">Published recaps their creators made public show up here.</Empty>
        return <div className="rcp-grid">{list.map(c => <RecapCard key={c.id} c={c} />)}</div>
      })()}
      {making && <CreateSheet onClose={() => setMaking(false)} event={params.get('event')} stream={params.get('stream')} />}
    </div>
  )
}

function StateChip({ s }: { s: State }) {
  return <span className={`rcp-state rcp-state-${s}`}>{s === 'happening' && <span className="rcp-dot" aria-hidden />}{stateLabel(s)}</span>
}

function RecapCard({ c }: { c: Card }) {
  const cover = useSigned(c.recap.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(c.recap.cover_path) ? `${c.recap.cover_path}.jpg` : c.recap.cover_path) : null)
  return (
    <Link to={`/app/recaps/${c.short_code}`} className="rcp-card">
      <div className="rcp-cover" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>{!cover && <Clapperboard size={28} aria-hidden />}<StateChip s={c.state} /></div>
      <div className="rcp-card-body">
        <strong className="rcp-card-title">{c.title}</strong>
        <span className="t-meta">{dayText(c.starts_at)}{c.my_status === 'invited' ? ' · You are invited' : c.my_status === 'requested' ? ' · Asked to join' : ''}</span>
        <span className="t-meta rcp-people"><Users size={14} aria-hidden /> {contributorLine(c.preview, c.contributors)}</span>
      </div>
    </Link>
  )
}

function CreateSheet({ onClose, event, stream = null }: { onClose: () => void; event: string | null; stream?: string | null }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const events = useAsync(() => (uid ? myEvents(uid) : Promise.resolve([])), [uid])
  const [source, setSource] = useState<'manual' | 'event' | 'live'>(event ? 'event' : stream ? 'live' : 'manual')
  const streams = useAsync(() => (source === 'live' ? myStreams() : Promise.resolve([] as MyStream[])), [source])
  const [st, setSt] = useState(stream ?? '')
  const [ev, setEv] = useState(event ?? '')
  const [title, setTitle] = useState('')
  const now = new Date()
  const [starts, setStarts] = useState(localInput(now))
  const [ends, setEnds] = useState(localInput(new Date(now.getTime() + 4 * 3600_000)))
  const [vis, setVis] = useState<Visibility>('participants')
  const [mode, setMode] = useState<Mode>('async')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      try {
        const id = source === 'live' ? await createFromLive(st, vis, mode) : await create(source === 'event'
          ? { source: 'event', event: ev, title: title || undefined, visibility: vis, mode }
          : { source: 'manual', title, starts: new Date(starts).toISOString(), ends: new Date(ends).toISOString(), visibility: vis, mode })
        const x = await getExperience(id)
        nav(`/app/recaps/${x?.short_code ?? id}`)
      } catch (err) { toast(errMsg(err)) }
    })
  }
  return (
    <Sheet title="New recap" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <div className="seg" role="radiogroup" aria-label="What is it for">
          <button type="button" role="radio" aria-checked={source === 'manual'} className={`chip${source === 'manual' ? ' on' : ''}`} onClick={() => setSource('manual')}>Something you are doing</button>
          <button type="button" role="radio" aria-checked={source === 'event'} className={`chip${source === 'event' ? ' on' : ''}`} onClick={() => setSource('event')}>An event you organise</button>
          <button type="button" role="radio" aria-checked={source === 'live'} className={`chip${source === 'live' ? ' on' : ''}`} onClick={() => setSource('live')}>A live or Stage you hosted</button>
        </div>
        {source === 'live' ? (
          <Field label="Stream" id="rcp-st" hint="People who watched, came on stage or bought a Stage pass can join. Nothing from the stream is recorded: everyone adds their own clips.">
            {streams.loading ? <Spinner /> : streams.error ? <ErrorState message={streams.error} onRetry={streams.reload} />
              : (streams.data ?? []).length === 0 ? <p className="t-support">No streams from the last 60 days without a recap. Go live first, then make its recap here.</p>
              : <select id="rcp-st" className="input" value={st} onChange={e => setSt(e.target.value)} required>
                  <option value="">Choose a stream</option>
                  {(streams.data ?? []).map(x => <option key={x.id} value={x.id}>{x.title} · {x.access === 'paid' ? 'Stage' : 'Live'} · {dayText(x.started_at)}{x.status === 'live' ? ' (live now)' : ''}</option>)}
                </select>}
          </Field>
        ) : source === 'event' ? (
          <Field label="Event" id="rcp-ev" hint="Everyone who registered, bought a ticket or checked in can join it.">
            {events.loading ? <Spinner /> : <select id="rcp-ev" className="input" value={ev} onChange={e => setEv(e.target.value)} required>
              <option value="">Choose an event</option>
              {(events.data ?? []).map(x => <option key={x.id} value={x.id}>{x.title} · {dayText(x.starts_at)}</option>)}
            </select>}
          </Field>
        ) : <>
          <Field label="Name" id="rcp-title"><input id="rcp-title" className="input" value={title} onChange={e => setTitle(e.target.value)} maxLength={120} required placeholder="Sam's 30th, road trip, graduation…" /></Field>
          <div className="row" style={{ gap: 8 }}>
            <Field label="Starts" id="rcp-s"><input id="rcp-s" className="input" type="datetime-local" value={starts} onChange={e => setStarts(e.target.value)} required /></Field>
            <Field label="Ends" id="rcp-e"><input id="rcp-e" className="input" type="datetime-local" value={ends} onChange={e => setEnds(e.target.value)} required /></Field>
          </div>
        </>}
        <Field label="Who can find it" id="rcp-vis"><select id="rcp-vis" className="input" value={vis} onChange={e => setVis(e.target.value as Visibility)}>
          {VISIBILITY.map(v => <option key={v.id} value={v.id}>{v.label}: {v.hint}</option>)}</select></Field>
        <Field label="How people collaborate" id="rcp-mode"><select id="rcp-mode" className="input" value={mode} onChange={e => setMode(e.target.value as Mode)}>
          {MODES.map(m => <option key={m.id} value={m.id}>{m.label}: {m.hint}</option>)}</select></Field>
        <button className="btn primary" disabled={busy || (source === 'event' && !ev) || (source === 'live' && !st)}>{busy ? 'Creating…' : 'Create recap'}</button>
      </form>
    </Sheet>
  )
}

function StudioPlan() {
  const s = useAsync(() => myStudio(), [])
  if (s.loading) return <Spinner />
  if (s.error) return <ErrorState message={s.error} onRetry={s.reload} />
  const d = s.data!
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="card rcp-plan-now">
        <strong>Your plan: {d.plan.name}</strong>
        <span className="t-meta">{d.until ? `Until ${dayText(d.until)}` : 'Always included'} · {d.active_experiences} of {d.plan.limits.active_experiences} open recaps</span>
        <p className="t-support">Joining, contributing, watching and keeping every recap you are part of is always free. Plans only change how many recaps you run and how big they can be.</p>
      </div>
      <div className="rcp-tiers">
        {d.tiers.map(t => (
          <div key={t.id} className={`card rcp-tier${t.id === d.plan.id ? ' on' : ''}`}>
            <strong>{t.name}</strong>
            <span className="rcp-price">{priceText(t.price_cents)}</span>
            <p className="t-meta">{t.description}</p>
            <ul className="t-meta">
              <li>{t.limits.active_experiences} open recaps</li>
              <li>{t.limits.assets_per_recap?.toLocaleString()} photos and videos each</li>
              <li>{t.limits.members_per_experience?.toLocaleString()} people each</li>
            </ul>
            {t.id === d.plan.id ? <span className="t-meta"><Check size={14} aria-hidden /> Current</span>
              : <span className="t-meta">{t.active ? 'Ask VYBE to upgrade' : 'Not on sale yet'}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- one experience

type XTab = 'story' | 'timeline' | 'add' | 'studio' | 'ideas'

export function RecapPage() {
  const { key = '' } = useParams()
  const { uid } = useAuth()
  const x = useAsync(() => getExperience(key), [key])
  const [params, setParams] = useSearchParams()
  const [people, setPeople] = useState(false)
  const [report, setReport] = useState(false)
  useEffect(() => { if (x.data) document.title = `${x.data.title} · Recaps · VYBE` }, [x.data])
  if (x.loading) return <Spinner />
  if (x.error) return <ErrorState message={x.error} onRetry={x.reload} />
  const e = x.data
  if (!e) return <Empty title="This recap isn't available" action={<Link className="btn" to="/app/recaps">Recaps</Link>}>It may be private, or the link may be wrong.</Empty>
  const member = e.my_status === 'active'
  const tabs: { id: XTab; label: string }[] = [
    { id: 'story', label: 'Story' }, { id: 'timeline', label: 'Timeline' },
    ...(member && canContribute(e.state, e.my_role) ? [{ id: 'add' as XTab, label: 'Add' }] : []),
    ...(e.can_manage ? [{ id: 'studio' as XTab, label: 'Studio' }] : []),
    ...(member && e.recap.mode === 'contention' ? [{ id: 'ideas' as XTab, label: 'Suggestions' }] : []),
  ]
  const tab = (tabs.some(t => t.id === params.get('tab')) ? params.get('tab') : e.recap.published_version ? 'story' : member && canContribute(e.state, e.my_role) ? 'add' : 'timeline') as XTab
  const share = async () => {
    const url = recapUrl(e.short_code)
    try { if (navigator.share) await navigator.share({ title: e.title, url }); else { await navigator.clipboard.writeText(url); toast('Link copied') } } catch { /* closed */ }
  }
  return (
    <div className="stack rcp" style={{ gap: 14 }}>
      <Link to="/app/recaps" className="t-meta rcp-back"><ArrowLeft size={16} aria-hidden /> Recaps</Link>
      <header className="rcp-x-head">
        <div className="row" style={{ justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
          <div>
            <h1 className="t-title">{e.title}</h1>
            <p className="t-meta">{dateText(e.starts_at)} – {timeText(e.ends_at)} · by {personName(e.owner)}{e.visibility === 'private' && <> · <Lock size={12} aria-label="Private" /></>}
              {e.source === 'live' && e.stream_id && <> · <Link to={`/app/live/${e.stream_id}`}>From a live</Link></>}
              {e.source === 'event' && e.event_id && <> · <Link to={`/app/plans/${e.event_id}`}>The event</Link></>}</p>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button className="icon-btn" onClick={share} aria-label="Share"><Share2 size={18} /></button>
            {e.owner.id !== uid && <button className="icon-btn" onClick={() => setReport(true)} aria-label="Report"><Flag size={18} /></button>}
          </div>
        </div>
        {e.hidden && <p className="rcp-warn" role="status">VYBE has hidden this recap while it is reviewed.</p>}
        <Lifecycle s={e.state} />
        <button className="rcp-people-btn" onClick={() => setPeople(true)}>
          <span className="rcp-faces">{e.preview.map(p => <Avatar key={p.id} path={p.avatar_path} name={personName(p)} size="sm" uid={p.id} />)}</span>
          <span>{contributorLine(e.preview, e.contributors)}</span>
        </button>
      </header>
      {!member && <JoinPanel e={e} onDone={x.reload} />}
      {member && e.my_role !== 'viewer' && e.consented === false && <ConsentPanel e={e} onDone={x.reload} />}
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={tabs} />
      {tab === 'story' && <Story e={e} />}
      {tab === 'timeline' && <Timeline e={e} />}
      {tab === 'add' && <AddMedia e={e} onDone={x.reload} />}
      {tab === 'studio' && <StudioTab e={e} onChange={x.reload} />}
      {tab === 'ideas' && <Ideas e={e} />}
      {member && e.my_role !== 'creator' && <button className="btn ghost rcp-leave" onClick={async () => { try { await leave(e.id); toast('You left this recap'); x.reload() } catch (err) { toast(errMsg(err)) } }}>Leave this recap</button>}
      {people && <PeopleSheet e={e} onClose={() => setPeople(false)} />}
      {report && <ReportSheet target={{ type: 'recap', id: e.id }} onClose={() => setReport(false)} />}
    </div>
  )
}

/** The real lifecycle state from the server, as a stepper. */
function Lifecycle({ s }: { s: State }) {
  const at = STATES.findIndex(x => x.id === s)
  return (
    <ol className="rcp-life" aria-label={`Status: ${stateLabel(s)}`}>
      {STATES.map((x, i) => <li key={x.id} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><span>{x.label}</span></li>)}
      <p className="t-meta rcp-life-hint">{STATES[at]?.hint}</p>
    </ol>
  )
}

function JoinPanel({ e, onDone }: { e: Experience; onDone: () => void }) {
  const [agree, setAgree] = useState(false)
  const [busy, run] = useSubmit()
  if (e.state === 'preserved') return null
  const go = () => run(async () => {
    try { const s = await join(e.id, agree); toast(s === 'active' ? 'You joined' : 'Asked the creator to let you in'); onDone() } catch (err) { toast(errMsg(err)) }
  })
  if (e.my_status === 'requested') return <div className="card rcp-join"><p>You asked to join. The creator will decide.</p></div>
  if (e.my_status === 'removed') return null
  const why = e.signals?.watched ? 'You were at this live.' : e.signals?.checked_in ? 'You checked in at this event.' : e.signals?.ticket_holder ? 'You have a ticket to this event.' : e.signals?.registered ? 'You registered for this event.' : e.signals?.community_member ? 'You are in this community.' : null
  const direct = e.my_status === 'invited' || e.eligible_via
  return (
    <div className="card rcp-join stack" style={{ gap: 10 }}>
      <strong>{e.my_status === 'invited' ? 'You are invited to this recap' : direct ? 'You were there. Add your side of the story.' : 'Want to be part of this recap?'}</strong>
      {why && <span className="t-meta"><Check size={14} aria-hidden /> {why}</span>}
      {direct && <label className="rcp-consent"><input type="checkbox" checked={agree} onChange={ev => setAgree(ev.target.checked)} />
        <span>I agree to share the photos and videos I add with this recap{e.visibility === 'public' ? ', which is public' : ''}. I can remove anything I add, at any time.</span></label>}
      <button className="btn primary" disabled={busy || (Boolean(direct) && !agree)} onClick={go}>{e.my_status === 'invited' ? 'Accept invite' : direct ? 'Join' : 'Ask to join'}</button>
    </div>
  )
}

function ConsentPanel({ e, onDone }: { e: Experience; onDone: () => void }) {
  const [agree, setAgree] = useState(false)
  return (
    <div className="card rcp-join stack" style={{ gap: 10 }}>
      <label className="rcp-consent"><input type="checkbox" checked={agree} onChange={ev => setAgree(ev.target.checked)} />
        <span>Before you add anything: I agree to share the photos and videos I add with this recap. I can remove them at any time.</span></label>
      <button className="btn primary" disabled={!agree} onClick={async () => { try { await consent(e.id); onDone() } catch (err) { toast(errMsg(err)) } }}>Agree</button>
    </div>
  )
}

function PeopleSheet({ e, onClose }: { e: Experience; onClose: () => void }) {
  const [list, setList] = useState<Member[]>([])
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)
  const more = async (after: Member | null) => {
    setLoading(true)
    try { const page = await contributors(e.id, after); setList(l => (after ? [...l, ...page] : page)); setDone(page.length < 50) } catch (err) { toast(errMsg(err)) } finally { setLoading(false) }
  }
  useEffect(() => { void more(null) }, [e.id])   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet title={`${e.contributors.toLocaleString()} ${e.contributors === 1 ? 'person' : 'people'}`} onClose={onClose}>
      <ul className="rcp-people-list">
        {list.map(m => (
          <li key={m.user.id}>
            <Link to={`/app/u/${m.user.username}`} className="row" style={{ gap: 10 }}><Avatar path={m.user.avatar_path} name={personName(m.user)} size="sm" uid={m.user.id} />
              <span className="stack"><strong>{personName(m.user)}</strong><span className="t-meta">{ROLE_LABEL[m.role]} · {VIA_LABEL[m.via] ?? m.via}{m.assets ? ` · ${m.assets} in the recap` : ''}</span></span></Link>
          </li>))}
      </ul>
      {loading ? <Spinner /> : !done && <button className="btn" onClick={() => more(list[list.length - 1] ?? null)}>Show more</button>}
    </Sheet>
  )
}

// ---------------------------------------------------------------- story (published) and player

function Story({ e }: { e: Experience }) {
  const v = useAsync(() => (e.recap.published_version ? version(e.recap.id) : Promise.resolve(null)), [e.recap.id, e.recap.published_version])
  const cover = useSigned(v.data?.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(v.data.cover_path) ? `${v.data.cover_path}.jpg` : v.data.cover_path) : null)
  if (!e.recap.published_version) return <Empty title="Not published yet">{e.state === 'production' ? 'The creator is putting the story together.' : 'When the creator publishes the recap, it plays here.'}</Empty>
  if (v.loading) return <Spinner />
  if (v.error || !v.data) return <ErrorState message={v.error ?? 'Not available'} onRetry={v.reload} />
  const d = v.data
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Link to={`/app/recaps/${e.short_code}/play`} className="rcp-story-cover" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>
        <span className="rcp-play"><Play size={28} aria-hidden /></span>
        <span className="rcp-story-meta"><strong>{e.recap.title}</strong><span>{d.items.length} moments · {new Set(d.items.map(i => i.contributor.id)).size} perspectives</span></span>
      </Link>
      {e.story_note && <p>{e.story_note}</p>}
      {d.chapters.length > 0 && <ol className="rcp-chapters">{d.chapters.map(c => <li key={c.id}>{c.title}</li>)}</ol>}
      <p className="t-meta">Version {d.version} · published {dayText(d.created_at)}</p>
    </div>
  )
}

export function RecapPlayer() {
  const { key = '' } = useParams()
  const nav = useNavigate()
  const x = useAsync(async () => { const e = await getExperience(key); return e && e.recap.published_version ? { e, v: await version(e.recap.id) } : null }, [key])
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)
  const list = useMemo(() => (x.data?.v ? playlist(x.data.v) : []), [x.data])
  const next = () => setI(n => (n + 1 < list.length ? n + 1 : n))
  const prev = () => setI(n => Math.max(0, n - 1))
  const cur = list[i]
  useEffect(() => {
    if (!cur || paused || cur.item.kind !== 'image') return
    const t = window.setTimeout(() => setI(n => (n + 1 < list.length ? n + 1 : n)), PHOTO_MS)
    return () => window.clearTimeout(t)
  }, [cur, paused, list.length])
  useEffect(() => {
    const k = (ev: KeyboardEvent) => { if (ev.key === 'ArrowRight') next(); else if (ev.key === 'ArrowLeft') prev(); else if (ev.key === 'Escape') nav(-1) }
    document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k)
  })
  if (x.loading) return <div className="rcp-player"><Spinner /></div>
  if (x.error || !x.data || !cur) return <div className="rcp-player"><Empty title="This recap can't play" action={<Link className="btn" to={`/app/recaps/${key}`}>Back</Link>}>It may not be published, or everything in it was removed.</Empty></div>
  return (
    <div className="rcp-player" role="region" aria-label={`${x.data.e.title}, recap`}>
      <div className="rcp-bars" aria-hidden>{list.map((_, k) => <span key={k} className={k < i ? 'done' : k === i ? 'now' : ''} />)}</div>
      <button className="icon-btn rcp-close" onClick={() => nav(`/app/recaps/${key}`)} aria-label="Close"><X size={22} /></button>
      <div className="rcp-frame" key={cur.item.asset_id}>
        {cur.item.kind === 'image' ? <PlayerImage path={cur.item.media_path} /> : <PlayerVideo path={cur.item.media_path} paused={paused} onEnded={next} />}
      </div>
      {cur.firstOfChapter && <div className="rcp-chapter-card" key={`c${i}`}>{cur.chapter}</div>}
      <div className="rcp-caption">
        <span className="rcp-by"><Avatar path={cur.item.contributor.avatar_path} name={personName(cur.item.contributor)} size="sm" uid={cur.item.contributor.id} /> {personName(cur.item.contributor)} · {timeText(cur.item.captured_at)}</span>
        {cur.item.caption && <p>{cur.item.caption}</p>}
      </div>
      <button className="rcp-tap rcp-tap-l" onClick={prev} aria-label="Previous"><ChevronLeft size={28} /></button>
      <button className="rcp-tap rcp-tap-r" onClick={next} aria-label="Next"><ChevronRight size={28} /></button>
      <button className="icon-btn rcp-pause" onClick={() => setPaused(p => !p)} aria-label={paused ? 'Play' : 'Pause'}>{paused ? <Play size={20} /> : <Pause size={20} />}</button>
    </div>
  )
}

function PlayerImage({ path }: { path: string }) {
  const url = useSigned(path)
  return url ? <img src={url} alt="" /> : <div className="skeleton rcp-skel" />
}

function PlayerVideo({ path, paused, onEnded }: { path: string; paused: boolean; onEnded: () => void }) {
  const stream = useStreamSource(path, true)
  const hls = stream.hls
  const signed = useSignedState(!hls && !stream.pending && (!isStreamPath(path) || !stream.processing) ? path : null)
  const [el, setEl] = useState<HTMLVideoElement | null>(null)
  useHlsAttach(el, hls, false, stream.fail)
  useEffect(() => { if (el) { if (paused) el.pause(); else void el.play().catch(() => {}) } }, [el, paused])
  const src = hls ? (hlsMode() === 'native' ? hls : undefined) : signed.url ?? undefined
  if (stream.processing && !hls) return <p className="pv-msg" role="status">This video is still processing.</p>
  return (src || hls) ? <video ref={setEl} src={src} autoPlay playsInline onEnded={onEnded} onError={() => (hls ? stream.fail() : onEnded())} aria-label="Recap video" /> : <div className="skeleton rcp-skel" />
}

// ---------------------------------------------------------------- timeline

function Tile({ a, onOpen }: { a: Asset; onOpen: () => void }) {
  const url = useSigned(thumbPath(a))
  return (
    <button className="rcp-tile" onClick={onOpen} aria-label={`${a.kind === 'video' ? 'Video' : 'Photo'} by ${personName(a.contributor)} at ${timeText(a.captured_at)}`}>
      {!url ? <span className="skeleton" />
        : a.kind === 'video' && !isStreamPath(a.media_path) ? <video src={`${url}#t=0.1`} muted playsInline preload="metadata" aria-hidden />
        : <img src={url} alt="" loading="lazy" />}
      {a.kind === 'video' && <span className="rcp-tile-kind"><Play size={14} aria-hidden /></span>}
      {a.status !== 'accepted' && <span className={`rcp-tile-status ${a.status}`}>{a.status === 'submitted' ? 'Waiting' : 'Hidden'}</span>}
    </button>
  )
}

function useTimeline(recap: string, status: 'submitted' | 'accepted' | 'hidden' | null, mine: string | null) {
  const [items, setItems] = useState<Asset[]>([])
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const load = async (after: Asset | null) => {
    setLoading(true); setError(null)
    try { const page = await timeline(recap, { status, after, mine }); setItems(l => (after ? [...l, ...page] : page)); setDone(page.length < 60) } catch (err) { setError(errMsg(err)) } finally { setLoading(false) }
  }
  useEffect(() => { void load(null) }, [recap, status, mine])   // eslint-disable-line react-hooks/exhaustive-deps
  return { items, setItems, done, loading, error, more: () => load(items[items.length - 1] ?? null), reload: () => load(null) }
}

function Timeline({ e }: { e: Experience }) {
  const { uid } = useAuth()
  const [onlyMine, setOnlyMine] = useState(false)
  const t = useTimeline(e.recap.id, null, onlyMine ? uid : null)
  const [open, setOpen] = useState<Asset | null>(null)
  const names = new Map(e.chapters.map(c => [c.id, c.title]))
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="t-meta">Everyone's photos and videos, in the order they were taken.</span>
        {e.my_status === 'active' && <label className="t-meta row" style={{ gap: 6 }}><input type="checkbox" checked={onlyMine} onChange={ev => setOnlyMine(ev.target.checked)} /> Only mine</label>}
      </div>
      {t.error ? <ErrorState message={t.error} onRetry={t.reload} />
        : !t.items.length && !t.loading ? <Empty title="Nothing here yet">{e.my_status === 'active' ? 'Add the first photo or video.' : 'Contributions appear here once they are added.'}</Empty>
        : <div className="rcp-tiles">{t.items.map(a => <Tile key={a.id} a={a} onOpen={() => setOpen(a)} />)}</div>}
      {t.loading ? <Spinner /> : !t.done && <button className="btn" onClick={t.more}>Show more</button>}
      {open && <AssetSheet e={e} a={open} chapter={open.chapter_id ? names.get(open.chapter_id) ?? null : null} onClose={() => setOpen(null)}
        onChanged={a => { t.setItems(l => (a ? l.map(x => (x.id === a.id ? a : x)) : l.filter(x => x.id !== open.id))); setOpen(a) }} />}
    </div>
  )
}

function AssetSheet({ e, a, chapter, onClose, onChanged }: { e: Experience; a: Asset; chapter: string | null; onClose: () => void; onChanged: (a: Asset | null) => void }) {
  const url = useSigned(a.kind === 'image' ? a.media_path : null)
  const [idea, setIdea] = useState('')
  const contention = e.recap.mode === 'contention' && e.my_status === 'active' && e.my_role !== 'viewer'
  const act = async (fn: () => Promise<unknown>, next: Asset | null, msg?: string) => { try { await fn(); if (msg) toast(msg); onChanged(next) } catch (err) { toast(errMsg(err)) } }
  return (
    <Sheet title={`${a.kind === 'video' ? 'Video' : 'Photo'} by ${personName(a.contributor)}`} onClose={onClose}>
      <div className="stack" style={{ gap: 10 }}>
        <div className="rcp-asset-view">{a.kind === 'image' ? (url ? <img src={url} alt={a.caption || 'Photo'} /> : <Spinner />) : <PlayerVideo path={a.media_path} paused={false} onEnded={() => {}} />}</div>
        <span className="t-meta">{dateText(a.captured_at)}{chapter ? ` · ${chapter}` : ''}{a.status !== 'accepted' ? ` · ${a.status === 'submitted' ? 'waiting for the creator' : 'hidden'}` : ''}</span>
        {a.caption && <p>{a.caption}</p>}
        {contention && (
          <div className="row" style={{ gap: 8 }}>
            <button className={`btn${a.my_vote === 1 ? ' primary' : ''}`} onClick={() => act(() => vote(a.id, a.my_vote === 1 ? 0 : 1), { ...a, my_vote: a.my_vote === 1 ? null : 1, score: a.score + (a.my_vote === 1 ? -1 : a.my_vote === -1 ? 2 : 1) })} aria-pressed={a.my_vote === 1}><ThumbsUp size={16} aria-hidden /> Keep</button>
            <button className={`btn${a.my_vote === -1 ? ' primary' : ''}`} onClick={() => act(() => vote(a.id, a.my_vote === -1 ? 0 : -1), { ...a, my_vote: a.my_vote === -1 ? null : -1, score: a.score + (a.my_vote === -1 ? 1 : a.my_vote === 1 ? -2 : -1) })} aria-pressed={a.my_vote === -1}><ThumbsDown size={16} aria-hidden /> Cut</button>
            <span className="t-meta">Score {a.score}</span>
          </div>)}
        {contention && (
          <form className="row" style={{ gap: 8 }} onSubmit={ev => { ev.preventDefault(); void act(() => suggest(e.recap.id, a.status === 'accepted' ? 'cover' : 'include', a.id, idea), a, 'Suggestion sent to the creator'); setIdea('') }}>
            <input className="input" value={idea} onChange={ev => setIdea(ev.target.value)} maxLength={500} placeholder={a.status === 'accepted' ? 'Suggest this as the cover…' : 'Suggest putting this in…'} aria-label="Your suggestion" />
            <button className="btn">Suggest</button>
          </form>)}
        {e.can_manage && a.status !== 'accepted' && <button className="btn primary" onClick={() => act(() => curate(a.id, { status: 'accepted' }), { ...a, status: 'accepted' })}><Check size={16} aria-hidden /> Accept</button>}
        {e.can_manage && a.status !== 'hidden' && <button className="btn" onClick={() => act(() => curate(a.id, { status: 'hidden' }), { ...a, status: 'hidden' })}><EyeOff size={16} aria-hidden /> Hide</button>}
        {e.can_manage && a.status === 'accepted' && <button className="btn" onClick={() => act(() => updateRecap(e.recap.id, { cover_path: a.media_path }), a, 'Cover set')}><ImagePlus size={16} aria-hidden /> Use as cover</button>}
        {e.can_manage && e.chapters.length > 0 && (
          <select className="input" value={a.chapter_id ?? ''} aria-label="Chapter" onChange={ev => act(() => curate(a.id, { chapter: ev.target.value || null }), { ...a, chapter_id: ev.target.value || null })}>
            <option value="">No chapter</option>{e.chapters.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>)}
        {reelable(a) && <ShareToReels recap={e.recap.id} a={a} />}
        {a.mine && <button className="btn danger" onClick={() => { if (confirm('Remove this from the recap? It also leaves every published version.')) void act(() => removeMine(a.id), null, 'Removed') }}><Trash2 size={16} aria-hidden /> Remove mine</button>}
      </div>
    </Sheet>
  )
}

/** Your own video, posted as a Reel from your account. Someone else's clip never: their consent covers this recap only. */
function ShareToReels({ recap, a }: { recap: string; a: Asset }) {
  const shared = useAsync(() => myReels(recap), [recap])
  const [open, setOpen] = useState(false)
  const [caption, setCaption] = useState(a.caption)
  const [vis, setVis] = useState<'public' | 'friends'>('public')
  const [busy, run] = useSubmit()
  const post = shared.data?.[a.id]
  if (shared.loading) return null
  if (post) return <Link className="btn" to={`/app/reels?start=${post}`}><Clapperboard size={16} aria-hidden /> On your Reels</Link>
  if (!open) return <button className="btn" onClick={() => setOpen(true)}><Clapperboard size={16} aria-hidden /> Share to Reels</button>
  return (
    <form className="card stack rcp-reel" style={{ gap: 8 }} onSubmit={ev => { ev.preventDefault(); void run(async () => {
      try { await shareToReels(a.id, caption, vis); toast('Shared to your Reels'); setOpen(false); shared.reload() } catch (err) { toast(errMsg(err)) }
    }) }}>
      <strong>Post this clip as a reel</strong>
      <span className="t-meta">It is posted from your account. Removing it from the recap later does not delete the reel, and deleting the reel does not change the recap.</span>
      <textarea className="input" value={caption} onChange={ev => setCaption(ev.target.value)} maxLength={2000} rows={2} placeholder="Say something about it" aria-label="Reel caption" />
      <select className="input" value={vis} onChange={ev => setVis(ev.target.value as 'public' | 'friends')} aria-label="Who can see the reel">
        <option value="public">Everyone</option><option value="friends">Friends</option>
      </select>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy}>{busy ? 'Posting…' : 'Post reel'}</button>
        <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------- add (contributors)

function AddMedia({ e, onDone }: { e: Experience; onDone: () => void }) {
  const { uid } = useAuth()
  const input = useRef<HTMLInputElement>(null)
  const [chapter, setChapter] = useState<string>('')
  const [queue, setQueue] = useState<{ name: string; state: 'waiting' | 'uploading' | 'done' | 'failed'; pct: number; error?: string }[]>([])
  const open = e.chapters.filter(c => (!c.opens_at || new Date(c.opens_at) <= new Date()) && (!c.closes_at || new Date(c.closes_at) > new Date()))
  const pick = async (files: FileList | null) => {
    if (!files || !uid) return
    const list = Array.from(files).slice(0, 30)
    setQueue(list.map(f => ({ name: f.name, state: 'waiting', pct: 0 })))
    let ok = 0
    for (let k = 0; k < list.length; k++) {
      const f = list[k]
      const set = (p: Partial<{ state: 'waiting' | 'uploading' | 'done' | 'failed'; pct: number; error: string }>) => setQueue(q => q.map((x, j) => (j === k ? { ...x, ...p } : x)))
      set({ state: 'uploading' })
      try {
        const up = await uploadMedia(uid, f, { onProgress: (s, t) => set({ pct: t ? Math.round((s / t) * 100) : 0 }) })
        await addAsset(e.recap.id, up.path, up.type, capturedAt(f), '', chapter || null)
        set({ state: 'done', pct: 100 }); ok++
      } catch (err) { set({ state: 'failed', error: errMsg(err) }) }
    }
    if (ok) { toast(e.recap.mode === 'live' || e.can_manage ? `${ok} added` : `${ok} sent to the creator`); onDone() }
    if (input.current) input.current.value = ''
  }
  return (
    <div className="stack" style={{ gap: 12 }}>
      {open.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <span className="t-meta"><Sparkles size={14} aria-hidden /> Story Director</span>
          <div className="rcp-prompts">
            <button className={`chip${chapter === '' ? ' on' : ''}`} onClick={() => setChapter('')}>Anything</button>
            {open.map(c => <button key={c.id} className={`chip${chapter === c.id ? ' on' : ''}`} onClick={() => setChapter(c.id)} title={c.prompt}>{c.title}</button>)}
          </div>
          {chapter && <p className="rcp-prompt">{open.find(c => c.id === chapter)?.prompt || 'Add to this chapter.'}</p>}
        </div>)}
      <input ref={input} type="file" accept="image/*,video/*" multiple hidden onChange={ev => void pick(ev.target.files)} />
      <button className="rcp-drop" onClick={() => input.current?.click()} disabled={queue.some(q => q.state === 'uploading')}>
        <ImagePlus size={28} aria-hidden /><strong>Add photos and videos</strong>
        <span className="t-meta">{e.recap.mode === 'live' || e.can_manage ? 'They appear in the recap straight away.' : 'The creator picks what goes in.'} Up to 30 at a time. They stay yours: remove them any time.</span>
      </button>
      {queue.length > 0 && <ul className="rcp-queue">{queue.map((q, k) => (
        <li key={k}><span className="rcp-q-name">{q.name}</span><span className={`t-meta rcp-q-${q.state}`}>{q.state === 'uploading' ? `${q.pct}%` : q.state === 'done' ? 'Added' : q.state === 'failed' ? q.error : 'Waiting'}</span></li>))}</ul>}
      <p className="t-meta">You have {e.counts.mine} in this recap.</p>
    </div>
  )
}

// ---------------------------------------------------------------- studio (creator and producers)

function StudioTab({ e, onChange }: { e: Experience; onChange: () => void }) {
  const pending = useTimeline(e.recap.id, 'submitted', null)
  const [open, setOpen] = useState<Asset | null>(null)
  const [busy, run] = useSubmit()
  const step = (label: string, fn: () => Promise<unknown>) => run(async () => { try { await fn(); toast(label); onChange() } catch (err) { toast(errMsg(err)) } })
  const creator = e.my_role === 'creator'
  return (
    <div className="stack rcp-studio" style={{ gap: 18 }}>
      <section className="card stack" style={{ gap: 8 }}>
        <h2 className="t-section">Production</h2>
        <p className="t-meta">{e.counts.accepted} accepted · {e.counts.submitted} waiting{e.limits ? ` · plan ${e.limits.plan}: ${e.limits.assets} of ${e.limits.limits.assets_per_recap} photos and videos, ${e.limits.members} of ${e.limits.limits.members_per_experience} people` : ''}</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {(e.state === 'happening' || e.state === 'collecting') && <button className="btn primary" disabled={busy} onClick={() => step('Production started: new contributions are closed', () => setState(e.id, 'production'))}>Start production</button>}
          {e.state === 'production' && <>
            <button className="btn" disabled={busy} onClick={() => step('Arranged by time', () => arrange(e.recap.id))}>Arrange by time</button>
            <button className="btn primary" disabled={busy || e.counts.accepted === 0} onClick={() => step('Published', () => publish(e.recap.id))}>Publish recap</button>
            <button className="btn" disabled={busy} onClick={() => step('Collecting again', () => setState(e.id, 'collecting'))}>Reopen for contributions</button>
          </>}
          {e.state === 'published' && <button className="btn" disabled={busy} onClick={() => step('Back in production', () => setState(e.id, 'production'))}>Edit and publish a new version</button>}
          {e.state === 'published' && creator && <button className="btn" disabled={busy} onClick={() => { if (confirm('Preserve this recap? It is kept as it is and can no longer change.')) void step('Preserved', () => setState(e.id, 'preserved')) }}>Preserve</button>}
        </div>
        <p className="t-meta"><Sparkles size={14} aria-hidden /> AI assist (tagging and suggested order) is not set up on VYBE yet. "Arrange by time" uses when each photo or video was taken.</p>
      </section>

      <section className="stack" style={{ gap: 8 }}>
        <h2 className="t-section">Waiting for you ({e.counts.submitted})</h2>
        {pending.items.length === 0 && !pending.loading ? <p className="t-meta">Nothing waiting.</p>
          : <div className="rcp-tiles">{pending.items.map(a => <Tile key={a.id} a={a} onOpen={() => setOpen(a)} />)}</div>}
        {pending.items.length > 0 && <button className="btn" disabled={busy} onClick={() => run(async () => {
          try { for (const a of pending.items) await curate(a.id, { status: 'accepted' }); toast('All accepted'); pending.reload(); onChange() } catch (err) { toast(errMsg(err)) }
        })}>Accept all shown</button>}
        {!pending.done && !pending.loading && <button className="btn" onClick={pending.more}>Show more</button>}
      </section>

      <Chapters e={e} onChange={onChange} />
      <Settings e={e} onChange={onChange} />
      <Requests e={e} onChange={onChange} />
      <InviteFriends e={e} />
      {open && <AssetSheet e={e} a={open} chapter={null} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); pending.reload(); onChange() }} />}
    </div>
  )
}

function Chapters({ e, onChange }: { e: Experience; onChange: () => void }) {
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    try { await saveChapter(e.recap.id, { title, prompt }); setTitle(''); setPrompt(''); onChange() } catch (err) { toast(errMsg(err)) }
  }
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Story Director: chapters</h2>
      <p className="t-meta">Optional. Chapters give the story a shape, and their prompts tell contributors what to capture.</p>
      {e.chapters.length > 0 && <ol className="rcp-chapter-list">{e.chapters.map(c => (
        <li key={c.id}><span className="stack"><strong>{c.title}</strong>{c.prompt && <span className="t-meta">{c.prompt}</span>}</span>
          <button className="icon-btn" aria-label={`Delete ${c.title}`} onClick={async () => { try { await deleteChapter(e.recap.id, c.id); onChange() } catch (err) { toast(errMsg(err)) } }}><Trash2 size={16} /></button></li>))}</ol>}
      <form className="stack" style={{ gap: 6 }} onSubmit={save}>
        <input className="input" value={title} onChange={ev => setTitle(ev.target.value)} maxLength={80} placeholder="Chapter name, e.g. Arrivals" aria-label="Chapter name" required />
        <input className="input" value={prompt} onChange={ev => setPrompt(ev.target.value)} maxLength={200} placeholder="Prompt, e.g. Film the moment you walk in" aria-label="Chapter prompt" />
        <button className="btn">Add chapter</button>
      </form>
    </section>
  )
}

function Settings({ e, onChange }: { e: Experience; onChange: () => void }) {
  const [title, setTitle] = useState(e.recap.title)
  const [note, setNote] = useState(e.story_note)
  const [mode, setMode] = useState<Mode>(e.recap.mode)
  const [vis, setVis] = useState<Visibility>(e.visibility)
  const creator = e.my_role === 'creator'
  const save = async (ev: FormEvent) => {
    ev.preventDefault()
    try {
      await updateRecap(e.recap.id, { title, story_note: note, ...(creator && mode !== e.recap.mode ? { mode } : {}) })
      if (creator && vis !== e.visibility) await updateExperience(e.id, { visibility: vis })
      toast('Saved'); onChange()
    } catch (err) { toast(errMsg(err)) }
  }
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">Recap settings</h2>
      <form className="stack" style={{ gap: 8 }} onSubmit={save}>
        <Field label="Title" id="rcp-st"><input id="rcp-st" className="input" value={title} onChange={ev => setTitle(ev.target.value)} maxLength={120} /></Field>
        <Field label="Story note" id="rcp-sn"><textarea id="rcp-sn" className="input" value={note} onChange={ev => setNote(ev.target.value)} maxLength={1000} rows={3} /></Field>
        <div className="wh-row">
          <AssistDraft<RecapDraft> task="recap_story" id={e.id} label="Suggest title & story" title="Recap Director"
            useLabel="Use title & story" onUse={d => { if (d.title) setTitle(d.title); if (d.story_note) setNote(d.story_note) }}
            show={d => <div className="stack" style={{ gap: 6 }}>
              {d.title && <p><b>{d.title}</b></p>}
              {d.story_note && <p>{d.story_note}</p>}
              {d.chapters.length > 0 && <p className="t-meta">Chapter ideas: {d.chapters.join(' · ')}</p>}
            </div>} />
        </div>
        {creator && <>
          <Field label="How people collaborate" id="rcp-sm"><select id="rcp-sm" className="input" value={mode} onChange={ev => setMode(ev.target.value as Mode)}>{MODES.map(m => <option key={m.id} value={m.id}>{m.label}: {m.hint}</option>)}</select></Field>
          <Field label="Who can find it" id="rcp-sv"><select id="rcp-sv" className="input" value={vis} onChange={ev => setVis(ev.target.value as Visibility)}>{VISIBILITY.map(v => <option key={v.id} value={v.id}>{v.label}: {v.hint}</option>)}</select></Field>
        </>}
        <button className="btn">Save</button>
      </form>
    </section>
  )
}

function Requests({ e, onChange }: { e: Experience; onChange: () => void }) {
  const list = useAsync(() => contributors(e.id, null, 'requested'), [e.id, e.requests])
  const all = useAsync(() => contributors(e.id, null, 'active', 200), [e.id])
  const creator = e.my_role === 'creator'
  return (
    <section className="stack" style={{ gap: 8 }}>
      <h2 className="t-section">People</h2>
      {(list.data ?? []).map(m => (
        <div key={m.user.id} className="row rcp-req">
          <Avatar path={m.user.avatar_path} name={personName(m.user)} size="sm" uid={m.user.id} /><span className="grow">{personName(m.user)} asked to join</span>
          <button className="btn primary" onClick={async () => { try { await decide(e.id, m.user.id, true); list.reload(); onChange() } catch (err) { toast(errMsg(err)) } }}>Let in</button>
          <button className="btn" onClick={async () => { try { await decide(e.id, m.user.id, false); list.reload(); onChange() } catch (err) { toast(errMsg(err)) } }}>Decline</button>
        </div>))}
      {creator && (all.data ?? []).filter(m => m.role !== 'creator').map(m => (
        <div key={m.user.id} className="row rcp-req">
          <Avatar path={m.user.avatar_path} name={personName(m.user)} size="sm" uid={m.user.id} /><span className="grow">{personName(m.user)}</span>
          <select className="input rcp-role" value={m.role} aria-label={`Role for ${personName(m.user)}`} onChange={async ev => {
            const r = ev.target.value as 'producer' | 'contributor' | 'viewer' | 'removed'
            if (r === 'removed' && !confirm(`Remove ${personName(m.user)} from this recap? What they added stays theirs and they can still remove it.`)) return
            try { await setRole(e.id, m.user.id, r); all.reload(); onChange() } catch (err) { toast(errMsg(err)) }
          }}>
            <option value="producer">Producer</option><option value="contributor">Contributor</option><option value="viewer">Viewer</option><option value="removed">Remove</option>
          </select>
        </div>))}
    </section>
  )
}

function InviteFriends({ e }: { e: Experience }) {
  const { uid } = useAuth()
  const [show, setShow] = useState(false)
  const friends = useAsync(() => (show && uid ? friendsToInvite(uid) : Promise.resolve([])), [show, uid])
  const [sent, setSent] = useState<Set<string>>(new Set())
  if (!show) return <button className="btn" onClick={() => setShow(true)}><Users size={16} aria-hidden /> Invite friends</button>
  return (
    <section className="stack" style={{ gap: 6 }}>
      <h2 className="t-section">Invite friends</h2>
      {friends.loading ? <Spinner /> : !(friends.data ?? []).length ? <p className="t-meta">No friends to invite yet.</p> : (friends.data ?? []).map(p => (
        <div key={p.id} className="row rcp-req">
          <Avatar path={p.avatar_path} name={personName(p)} size="sm" uid={p.id} /><span className="grow">{personName(p)}</span>
          <button className="btn" disabled={sent.has(p.id)} onClick={async () => { try { await invite(e.id, p.id); setSent(s => new Set(s).add(p.id)) } catch (err) { toast(errMsg(err)) } }}>{sent.has(p.id) ? 'Invited' : 'Invite'}</button>
        </div>))}
    </section>
  )
}

function Ideas({ e }: { e: Experience }) {
  const list = useAsync(() => suggestions(e.recap.id), [e.recap.id])
  const [body, setBody] = useState('')
  const send = async (ev: FormEvent) => {
    ev.preventDefault()
    try { await suggest(e.recap.id, 'note', null, body); setBody(''); toast('Sent to the creator'); list.reload() } catch (err) { toast(errMsg(err)) }
  }
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="t-meta">Creative contention: vote on photos and videos in the timeline and suggest changes here. {e.can_manage ? 'You decide what to apply.' : 'The creator decides.'}</p>
      <form className="row" style={{ gap: 8 }} onSubmit={send}>
        <input className="input" value={body} onChange={ev => setBody(ev.target.value)} maxLength={500} placeholder="An idea for the story…" aria-label="Your idea" required />
        <button className="btn">Suggest</button>
      </form>
      {list.loading ? <Spinner /> : !(list.data ?? []).length ? <p className="t-meta">No open suggestions.</p> : (list.data ?? []).map(s => (
        <div key={s.id} className="card rcp-idea">
          <span className="t-meta">{personName(s.author)} · {s.kind === 'cover' ? 'cover' : s.kind === 'include' ? 'put this in' : s.kind === 'exclude' ? 'leave this out' : 'idea'}</span>
          {s.body && <p>{s.body}</p>}
          {e.can_manage && <div className="row" style={{ gap: 8 }}>
            <button className="btn" onClick={async () => { try { await decideSuggestion(s.id, 'applied'); list.reload() } catch (err) { toast(errMsg(err)) } }}>Mark applied</button>
            <button className="btn ghost" onClick={async () => { try { await decideSuggestion(s.id, 'dismissed'); list.reload() } catch (err) { toast(errMsg(err)) } }}>Dismiss</button>
          </div>}
        </div>))}
    </div>
  )
}
