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
import { problemText } from '../lib/mediaRecovery'
import { useBlankFix, useBlankGuard } from '../lib/blankVideo'
import { hlsMode, isStreamPath, useHlsAttach, useStreamSource } from '../lib/stream'
import {
  MODES, PHOTO_MS, ROLE_LABEL, STATES, VIA_LABEL, VISIBILITY, addAsset, arrange, canContribute, capturedAt, consent, contributorLine, contributors, create, curate,
  decide, decideSuggestion, deleteChapter, friendsToInvite, getExperience, home, invite, join, leave, myEvents, myStudio, personName, playlist, priceText,
  publish, recapUrl, removeMine, saveChapter, setRole, setState, stateLabel, suggest, suggestions, thumbPath, timeline, updateExperience, updateRecap,
  version, vote, myStreams, createFromLive, shareToReels, myReels, reelable, type MyStream, type Asset, type Card, type Experience, type Member, type Mode, type State, type Visibility,
} from '../lib/recaps'
import { ReportSheet } from '../components/Report'
import { RecapTile } from '../components/discover/DiscoverRails'
import { supabase } from '../lib/supabase'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, Tabs, errMsg, toast, useSigned, useSignedState } from '../ui'
import { ui } from '../lib/engagement'
import '../recaps.css'
import './recaps-plans.css'

const dateText = (d: string) => new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const dayText = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const timeText = (d: string) => new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

type HubTab = 'public' | 'mine' | 'join' | 'plan'
const HUB_TABS: { id: HubTab; label: string }[] = [{ id: 'public', label: 'Public' }, { id: 'mine', label: 'Yours' }, { id: 'join', label: 'Join' }, { id: 'plan', label: 'Studio plans' }]
type Kind = 'event' | 'live' | 'community' | 'manual'
const KIND_LABEL: [Kind, string][] = [['event', 'Events'], ['live', 'Live & VYBE Stage'], ['community', 'Communities'], ['manual', 'Personal']]

/**
 * Recaps: one experience, different perspectives, one shared story. It opens straight on public recaps (something to
 * watch); your own, the ones you can join and Studio plans sit in the same bar, and starting a recap is the one bold action.
 */
export default function Recaps() {
  const [params, setParams] = useSearchParams()
  const tab = (HUB_TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'public') as HubTab
  const [making, setMaking] = useState(params.get('new') === '1')
  useEffect(() => { document.title = 'Recaps · VYBE' }, [])
  const data = useAsync(() => home(), [])
  const go = (t: HubTab) => { ui('recaps', `tab_${t}`); setParams(t === 'public' ? {} : { tab: t }, { replace: true }) }
  return (
    <div className="stack rcp" style={{ gap: 14 }}>
      <header className="rcp-head">
        <div>
          <h1 className="t-title"><Clapperboard size={22} aria-hidden /> Recaps</h1>
          <p className="t-support">One experience. Different perspectives. One shared story.</p>
        </div>
        <button className="btn primary" onClick={() => { ui('recaps', 'create_open'); setMaking(true) }}><Plus size={16} aria-hidden /> Create a recap</button>
      </header>
      <Tabs value={tab} onChange={go} items={HUB_TABS} />
      {tab === 'plan' ? <StudioPlan /> : data.loading ? <Spinner /> : data.error ? <ErrorState message={data.error} onRetry={data.reload} />
        : tab === 'public' ? <PublicRecaps list={data.data!.public} onCreate={() => setMaking(true)} />
        : tab === 'mine' ? <YourRecaps list={data.data!.mine} onCreate={() => setMaking(true)} />
        : <JoinRecaps list={data.data!.suggested} />}
      {making && <CreateWizard onClose={() => setMaking(false)} onJoin={() => { setMaking(false); go('join') }} event={params.get('event')} stream={params.get('stream')} />}
    </div>
  )
}

function KindChips({ list, value, onChange }: { list: Card[]; value: Kind | ''; onChange: (k: Kind | '') => void }) {
  const present = KIND_LABEL.filter(([k]) => list.some(c => c.source === k))
  if (present.length < 2) return null
  return (
    <div className="chips d-rail-chips" role="group" aria-label="Kind of recap">
      {[['', 'All'] as [Kind | '', string], ...present].map(([k, l]) => <button key={k || 'all'} type="button" className="chip" aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}
    </div>
  )
}

/** Public recaps first: the newest one large, the rest as a wall of covers. Only what creators made public is here. */
function PublicRecaps({ list, onCreate }: { list: Card[]; onCreate: () => void }) {
  const [kind, setKind] = useState<Kind | ''>('')
  if (!list.length) return <Empty title="No public recaps yet" action={<button className="btn primary" onClick={onCreate}>Create the first one</button>}>When people publish a recap for everyone, it shows up here to watch.</Empty>
  const shown = kind ? list.filter(c => c.source === kind) : list
  const [lead, ...rest] = shown
  return (
    <div className="stack" style={{ gap: 12 }}>
      <KindChips list={list} value={kind} onChange={setKind} />
      {lead && <RecapFeature c={lead} />}
      {rest.length > 0 && <div className="rcp-wall">{rest.map(c => <RecapTile key={c.id} c={c} />)}</div>}
    </div>
  )
}

function RecapFeature({ c }: { c: Card }) {
  const cover = useSigned(c.recap.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(c.recap.cover_path) ? `${c.recap.cover_path}.jpg` : c.recap.cover_path) : null)
  return (
    <Link to={`/app/recaps/${c.short_code}`} className="rcp-feature" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>
      {!cover && <Clapperboard size={40} aria-hidden />}
      <span className="rcp-feature-copy">
        <span className="rcp-feature-kind">{KIND_LABEL.find(([k]) => k === c.source)?.[1] ?? 'Recap'} · {dayText(c.starts_at)}</span>
        <strong>{c.title}</strong>
        <span><Users size={14} aria-hidden /> {contributorLine(c.preview, c.contributors)}</span>
        <span className="rcp-feature-play"><Play size={16} aria-hidden /> Watch</span>
      </span>
    </Link>
  )
}

const VIS_LABEL: Record<string, string> = Object.fromEntries(VISIBILITY.map(v => [v.id, v.label]))

function YourRecaps({ list, onCreate }: { list: Card[]; onCreate: () => void }) {
  if (!list.length) return <Empty title="No recaps yet" action={<button className="btn primary" onClick={onCreate}>Create a recap</button>}>Start a recap for something you are doing, or join one from an event you went to.</Empty>
  const running = list.filter(c => c.state !== 'published' && c.state !== 'preserved')
  const done = list.filter(c => c.state === 'published' || c.state === 'preserved')
  const group = (title: string, rows: Card[]) => rows.length > 0 && (
    <section className="stack" style={{ gap: 8 }} aria-label={title}>
      <h2 className="t-section">{title}</h2>
      <div className="rcp-grid">{rows.map(c => <RecapCard key={c.id} c={c} showVisibility />)}</div>
    </section>)
  return <div className="stack" style={{ gap: 16 }}>{group('In progress', running)}{group('Published and kept', done)}</div>
}

function JoinRecaps({ list }: { list: Card[] }) {
  if (!list.length) return <Empty title="Nothing to join right now">When an event you registered for, bought a ticket to or checked in at starts a recap, or a community you’re in starts one, it shows up here.</Empty>
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="t-support" style={{ margin: 0 }}>Recaps from things you went to or belong to. Open one to add your photos and videos; you can remove anything you add.</p>
      <div className="rcp-grid">{list.map(c => <RecapCard key={c.id} c={c} join />)}</div>
    </div>
  )
}

function StateChip({ s }: { s: State }) {
  return <span className={`rcp-state rcp-state-${s}`}>{s === 'happening' && <span className="rcp-dot" aria-hidden />}{stateLabel(s)}</span>
}

function RecapCard({ c, showVisibility, join }: { c: Card; showVisibility?: boolean; join?: boolean }) {
  const cover = useSigned(c.recap.cover_path ? (/\/stream-[0-9a-f]{32}$/.test(c.recap.cover_path) ? `${c.recap.cover_path}.jpg` : c.recap.cover_path) : null)
  const status = c.my_status === 'invited' ? 'You are invited' : c.my_status === 'requested' ? 'Asked to join' : c.my_status === 'active' ? 'You’re in' : null
  return (
    <Link to={`/app/recaps/${c.short_code}`} className="rcp-card">
      <div className="rcp-cover" style={cover ? { backgroundImage: `url("${cover}")` } : undefined}>{!cover && <Clapperboard size={28} aria-hidden />}<StateChip s={c.state} /></div>
      <div className="rcp-card-body">
        <strong className="rcp-card-title">{c.title}</strong>
        <span className="t-meta">{dayText(c.starts_at)}{showVisibility ? ` · ${VIS_LABEL[c.visibility] ?? c.visibility}` : ''}{status ? ` · ${status}` : ''}</span>
        <span className="t-meta rcp-people"><Users size={14} aria-hidden /> {contributorLine(c.preview, c.contributors)}</span>
        {join && c.my_status !== 'active' && <span className="rcp-join-cta">{c.my_status === 'requested' ? 'Waiting for the organiser' : 'Open to join'} <ChevronRight size={14} aria-hidden /></span>}
      </div>
    </Link>
  )
}

// ---------------------------------------------------------------- create: three steps
type Source = 'event' | 'live' | 'community' | 'manual'
interface Draft { source: Source | null; event: string; stream: string; community: string; title: string; description: string; starts: string; ends: string; vis: Visibility; mode: Mode }
const DRAFT_KEY = 'vybe:recap-draft'

/**
 * Create a recap in three steps: what it is (only kinds you can actually start), the details that kind needs (picking an
 * existing event, stream or community instead of retyping it), then a review. Creating publishes nothing: the recap
 * collects photos and videos, and you publish it from the Studio. The answers survive Back and closing the sheet.
 */
function CreateWizard({ onClose, onJoin, event, stream = null }: { onClose: () => void; onJoin: () => void; event: string | null; stream?: string | null }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const now = new Date()
  const blank: Draft = { source: event ? 'event' : stream ? 'live' : null, event: event ?? '', stream: stream ?? '', community: '', title: '', description: '',
    starts: localInput(now), ends: localInput(new Date(now.getTime() + 4 * 3600_000)), vis: 'participants', mode: 'async' }
  const [d, setD] = useState<Draft>(() => { if (event || stream) return blank; try { return { ...blank, ...JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}') } } catch { return blank } })
  const [step, setStep] = useState(d.source ? 1 : 0)
  useEffect(() => { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)) } catch { /* this visit only */ } }, [d])
  const set = (p: Partial<Draft>) => setD(x => ({ ...x, ...p }))
  const events = useAsync(() => (uid ? myEvents(uid) : Promise.resolve([])), [uid])
  const streams = useAsync(() => myStreams().catch(() => [] as MyStream[]), [])
  const communities = useAsync(async () => {
    const { data, error } = await supabase.from('community_members').select('role, communities!inner(id,name)').eq('user_id', uid!).in('role', ['owner', 'admin', 'moderator']).eq('status', 'active')
    if (error) return []
    return ((data ?? []) as unknown as { communities: { id: string; name: string } }[]).map(r => r.communities)
  }, [uid])
  const [busy, run] = useSubmit()
  const [err, setErr] = useState('')

  const picked = d.source === 'event' ? events.data?.find(x => x.id === d.event) : null
  const pickedStream = d.source === 'live' ? streams.data?.find(x => x.id === d.stream) : null
  const pickedCommunity = d.source === 'community' ? communities.data?.find(x => x.id === d.community) : null
  const name = d.source === 'event' ? (d.title || picked?.title || '') : d.source === 'live' ? (pickedStream?.title ?? '') : d.title
  const problem = (): string | null => {
    if (d.source === 'event' && !d.event) return 'Choose the event'
    if (d.source === 'live' && !d.stream) return 'Choose the live or Stage session'
    if (d.source === 'community' && !d.community) return 'Choose the community'
    if ((d.source === 'manual' || d.source === 'community') && d.title.trim().length < 2) return 'Give it a name'
    if ((d.source === 'manual' || d.source === 'community') && (!d.starts || !d.ends || new Date(d.ends) <= new Date(d.starts))) return 'Set when it starts and ends (the end after the start)'
    return null
  }
  const next = () => { const p = step === 1 ? problem() : null; if (p) { setErr(p); return } setErr(''); setStep(s => s + 1) }
  const submit = () => void run(async () => {
    setErr('')
    try {
      const id = d.source === 'live' ? await createFromLive(d.stream, d.vis, d.mode)
        : d.source === 'event' ? await create({ source: 'event', event: d.event, title: d.title.trim() || undefined, description: d.description.trim(), visibility: d.vis, mode: d.mode })
        : await create({ source: d.source as 'manual' | 'community', community: d.source === 'community' ? d.community : null, title: d.title.trim(), description: d.description.trim(), starts: new Date(d.starts).toISOString(), ends: new Date(d.ends).toISOString(), visibility: d.vis, mode: d.mode })
      // Only once the server has answered with the new recap: then the draft is cleared and the recap opens.
      const x = await getExperience(id)
      try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* nothing kept */ }
      ui('recaps', 'create_done')
      nav(`/app/recaps/${x?.short_code ?? id}`)
    } catch (e) { ui('recaps', 'create_failed'); setErr(errMsg(e)) }
  })

  const CHOICES: { id: Source | 'attended'; title: string; hint: string; show: boolean }[] = [
    { id: 'event', title: 'An event I organised', hint: 'Everyone who registered, bought a ticket or checked in can add to it', show: (events.data?.length ?? 0) > 0 || d.source === 'event' },
    { id: 'live', title: 'A live or VYBE Stage session', hint: 'People who watched or came on stage add their own clips; nothing is recorded', show: (streams.data?.length ?? 0) > 0 || d.source === 'live' },
    { id: 'community', title: 'A community experience', hint: 'For a community you run; its members can join', show: (communities.data?.length ?? 0) > 0 },
    { id: 'manual', title: 'Something I’m doing with people', hint: 'A trip, a birthday, a graduation: you invite who you want', show: true },
    { id: 'attended', title: 'An event I went to', hint: 'Join the organiser’s recap and add your perspective', show: true },
  ]
  const loadingChoices = events.loading || streams.loading || communities.loading
  return (
    <Sheet title="Create a recap" onClose={onClose}>
      <div className="rcw">
        <ol className="rcw-steps" aria-label="Steps">
          {['What', 'Details', 'Review'].map((l, i) => <li key={l} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}><span>{i < step ? <Check size={12} aria-hidden /> : i + 1}</span>{l}</li>)}
        </ol>
        {step === 0 && (
          <div className="stack" style={{ gap: 10 }}>
            <h3 className="rcw-q">What would you like to bring back to life?</h3>
            {loadingChoices ? <Spinner /> : CHOICES.filter(c => c.show).map(c => (
              <button key={c.id} type="button" className={`cp-opt${d.source === c.id ? ' on' : ''}`} aria-pressed={d.source === c.id}
                onClick={() => { ui('recaps', `create_pick_${c.id}`); if (c.id === 'attended') return onJoin(); set({ source: c.id }); setErr(''); setStep(1) }}>
                <span className="grow"><b>{c.title}</b><span className="t-meta" style={{ display: 'block' }}>{c.hint}</span></span><ChevronRight size={18} aria-hidden />
              </button>))}
          </div>
        )}
        {step === 1 && (
          <div className="stack" style={{ gap: 12 }}>
            {d.source === 'event' && <>
              <Field label="Which event?" id="rcw-ev">
                {events.loading ? <Spinner /> : <select id="rcw-ev" className="input" value={d.event} onChange={e => set({ event: e.target.value })}>
                  <option value="">Choose an event</option>
                  {(events.data ?? []).map(x => <option key={x.id} value={x.id}>{x.title} · {dayText(x.starts_at)}</option>)}
                </select>}
              </Field>
              <Field label="Recap title (optional)" id="rcw-t" hint="Leave empty to use the event’s name"><input id="rcw-t" className="input" value={d.title} onChange={e => set({ title: e.target.value })} maxLength={120} placeholder={picked?.title ?? ''} /></Field>
            </>}
            {d.source === 'live' && (
              <Field label="Which session?" id="rcw-st" hint="Streams from the last 60 days without a recap. Nothing from the stream is recorded: viewers and guests add their own photos and clips.">
                {streams.loading ? <Spinner /> : !(streams.data ?? []).length ? <p className="t-support">No streams from the last 60 days without a recap. Go live first, then make its recap here.</p>
                  : <select id="rcw-st" className="input" value={d.stream} onChange={e => set({ stream: e.target.value })}>
                    <option value="">Choose a session</option>
                    {(streams.data ?? []).map(x => <option key={x.id} value={x.id}>{x.title} · {x.access === 'paid' ? 'Stage' : 'Live'} · {dayText(x.started_at)}{x.status === 'live' ? ' (live now)' : ''}</option>)}
                  </select>}
              </Field>)}
            {d.source === 'community' && (
              <Field label="Which community?" id="rcw-cm">
                <select id="rcw-cm" className="input" value={d.community} onChange={e => set({ community: e.target.value })}>
                  <option value="">Choose a community</option>
                  {(communities.data ?? []).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>)}
            {(d.source === 'manual' || d.source === 'community') && <>
              <Field label="Name" id="rcw-n"><input id="rcw-n" className="input" value={d.title} onChange={e => set({ title: e.target.value })} maxLength={120} placeholder="Sam’s 30th, road trip, graduation…" /></Field>
              <div className="row rcw-dates" style={{ gap: 8 }}>
                <Field label="Starts" id="rcw-s"><input id="rcw-s" className="input" type="datetime-local" value={d.starts} onChange={e => set({ starts: e.target.value })} /></Field>
                <Field label="Ends" id="rcw-e"><input id="rcw-e" className="input" type="datetime-local" value={d.ends} onChange={e => set({ ends: e.target.value })} /></Field>
              </div>
            </>}
            {d.source !== 'live' && <Field label="A line about it (optional)" id="rcw-d"><textarea id="rcw-d" className="input" rows={2} maxLength={500} value={d.description} onChange={e => set({ description: e.target.value })} /></Field>}
            <fieldset className="cm-opts"><legend className="t-name">Who can find it</legend>
              {VISIBILITY.map(v => <button key={v.id} type="button" className={`cp-opt${d.vis === v.id ? ' on' : ''}`} aria-pressed={d.vis === v.id} onClick={() => set({ vis: v.id })}><span className="grow"><b>{v.label}</b><span className="t-meta" style={{ display: 'block' }}>{v.hint}</span></span></button>)}
            </fieldset>
            <Field label="How people add to it" id="rcw-m"><select id="rcw-m" className="input" value={d.mode} onChange={e => set({ mode: e.target.value as Mode })}>
              {MODES.map(m => <option key={m.id} value={m.id}>{m.label}: {m.hint}</option>)}</select></Field>
          </div>
        )}
        {step === 2 && (
          <div className="stack" style={{ gap: 10 }}>
            <div className="rcw-preview">
              <span className="rcw-preview-art"><Clapperboard size={30} aria-hidden /></span>
              <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                <strong className="clamp-2">{name || 'Untitled recap'}</strong>
                <span className="t-meta">{d.source === 'event' ? `Event: ${picked?.title ?? ''}` : d.source === 'live' ? `Session: ${pickedStream?.title ?? ''}` : d.source === 'community' ? `Community: ${pickedCommunity?.name ?? ''}` : 'With the people you invite'}</span>
                {(d.source === 'manual' || d.source === 'community') && <span className="t-meta">{dateText(new Date(d.starts).toISOString())} – {dateText(new Date(d.ends).toISOString())}</span>}
              </div>
            </div>
            <dl className="rcw-review">
              <div><dt>Who can find it</dt><dd>{VIS_LABEL[d.vis]}</dd></div>
              <div><dt>How people add to it</dt><dd>{MODES.find(m => m.id === d.mode)?.label}</dd></div>
              {d.description.trim() && <div><dt>About</dt><dd>{d.description.trim()}</dd></div>}
            </dl>
            <p className="t-meta" style={{ margin: 0 }}>Creating it publishes nothing. People add photos and videos first; you publish the recap from its Studio when it’s ready.</p>
          </div>
        )}
        {err && <p className="cp-problem" role="alert">{err}</p>}
        {step > 0 && (
          <div className="row rcw-nav" style={{ gap: 8 }}>
            <button type="button" className="btn ghost" onClick={() => { setErr(''); setStep(s => s - 1) }}><ChevronLeft size={16} aria-hidden /> Back</button>
            {step < 2 ? <button type="button" className="btn primary grow" onClick={next}>Continue</button>
              : <button type="button" className="btn primary grow" disabled={busy} onClick={submit}>{busy ? 'Creating…' : 'Create recap'}</button>}
          </div>
        )}
      </div>
    </Sheet>
  )
}

/** Studio plans: your plan and how much of it you use, then every plan as a full-width card, read top to bottom. Each
 *  card leads with what it changes for you (how many times more than your plan), so the next step is easy to judge. */
const PLAN_ROWS: [string, string, (n: number) => string][] = [
  ['active_experiences', 'recaps open at once', n => n.toLocaleString()],
  ['assets_per_recap', 'photos and videos per recap', n => n.toLocaleString()],
  ['members_per_experience', 'people per recap', n => n.toLocaleString()],
  ['ai_credits', 'AI credits every 30 days', n => n.toLocaleString()],
]
const times = (a: number | undefined, b: number | undefined) => (a && b && b > a ? (b / a >= 2 ? `${Math.floor(b / a)}× yours` : `+${(b - a).toLocaleString()}`) : null)

function StudioPlan() {
  const s = useAsync(() => myStudio(), [])
  const compare = useRef<HTMLDivElement>(null)
  if (s.loading) return <Spinner />
  if (s.error) return <ErrorState message={s.error} onRetry={s.reload} />
  const d = s.data!
  // The comparison is the paid plans; the free plan everyone starts on is shown in full as "Your plan" above.
  const tiers = (d.tiers ?? []).filter(t => t.price_cents !== 0)
  const mine = d.plan.limits
  const used = d.active_experiences, cap = mine.active_experiences
  const full = cap != null && used >= cap
  // The next plan up that is on sale: suggested by rule (more open recaps than yours), never by popularity.
  const next = tiers.find(t => t.id !== d.plan.id && t.active && (t.price_cents ?? 0) > 0 && (t.limits.active_experiences ?? 0) > (cap ?? 0))
  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card rcp-plan-now" aria-labelledby="rcp-now">
        <div className="rcp-now-head">
          <div><span className="t-meta">Your plan</span><strong id="rcp-now" className="rcp-plan-name">{d.plan.name}</strong></div>
          <span className="rcp-now-until">{d.until ? `Until ${dayText(d.until)}` : 'Free, always'}</span>
        </div>
        {cap != null && <div className="rcp-usage" aria-label={`${used} of ${cap} open recaps used`}>
          <span className="rcp-usage-row"><span>Open recaps</span><b>{used} of {cap}</b></span>
          <span className={`rcp-usage-bar${full ? ' full' : ''}`} aria-hidden><span style={{ width: `${Math.min(100, Math.round((used / Math.max(1, cap)) * 100))}%` }} /></span>
          {full && <span className="t-meta">You’re using every open recap on this plan. Preserve a finished one to free a space{next ? `, or move to ${next.name} for ${next.limits.active_experiences}` : ''}.</span>}
        </div>}
        <ul className="rcp-perks">{PLAN_ROWS.map(([k, label, f]) => mine[k] != null && <li key={k}><b>{f(mine[k])}</b><span>{label}</span></li>)}</ul>
        <p className="rcp-free-note"><Check size={14} aria-hidden /> Joining, adding to, watching and keeping every recap you’re part of is always free, on every plan.</p>
        {next && <button className="btn primary" onClick={() => compare.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>See what {next.name} adds</button>}
      </section>
      {tiers.length > 0 && (
        <section ref={compare} aria-labelledby="rcp-cmp" className="stack" style={{ gap: 10 }}>
          <h2 id="rcp-cmp" className="t-section">Studio plans</h2>
          <div className="rcp-plans" role="list">
            {tiers.map(t => {
              const on = t.id === d.plan.id, free = t.price_cents === 0
              return (
                <article key={t.id} role="listitem" className={`rcp-pl${on ? ' on' : ''}${next?.id === t.id ? ' next' : ''}`} aria-current={on ? 'true' : undefined} aria-label={t.name}>
                  <header className="rcp-pl-head">
                    <div className="rcp-pl-name"><strong>{t.name}</strong>{on ? <span className="rcp-pl-flag">Your plan</span> : next?.id === t.id ? <span className="rcp-pl-flag soft">Next step up</span> : null}</div>
                    <div className="rcp-pl-price">{free ? <b>Free</b> : t.price_cents == null ? <b>{priceText(null)}</b> : <><b>{priceText(t.price_cents).replace(' / 30 days', '')}</b><small>/ 30 days</small></>}</div>
                  </header>
                  {t.description && <p className="rcp-pl-desc">{t.description}</p>}
                  <ul className="rcp-pl-rows">{PLAN_ROWS.map(([k, label, f]) => {
                    const v = t.limits[k]; if (v == null) return null
                    const up = on ? null : times(mine[k], v)
                    return <li key={k}><b>{f(v)}</b><span>{label}</span>{up && <em>{up}</em>}</li>
                  })}</ul>
                  <div className="rcp-pl-foot">{on ? <span className="rcp-pl-cur"><Check size={16} aria-hidden /> You’re on this plan</span>
                    : free ? <span className="t-meta">Everyone starts here</span>
                    : t.active && (t.price_cents ?? 0) > 0 ? <Link className={`btn ${next?.id === t.id ? 'primary' : ''}`} to={`/app/checkout/plan/studio/${t.id}`}>Get {t.name}</Link>
                    : t.active ? <span className="t-meta">Ask VYBE to switch you</span> : <span className="t-meta">Not on sale yet</span>}</div>
                </article>
              )
            })}
          </div>
          <p className="t-meta">Prices are in rand for 30 days, paid once at checkout. Nothing renews by itself, and moving to a smaller plan never removes anything you’ve made.</p>
        </section>
      )}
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
  const fix = useBlankFix(path), [blank, setBlank] = useState(false)
  useEffect(() => setBlank(false), [path])
  useHlsAttach(el, hls, fix.light, stream.fail)
  useBlankGuard(el, !paused, () => void fix.next({ hls: Boolean(hls), fail: stream.fail, rescue: stream.rescue, hasCopy: false, giveUp: () => setBlank(true) }))
  const done = useRef(onEnded); done.current = onEnded
  useEffect(() => { if (!blank || paused) return; const t = window.setTimeout(() => done.current(), 2500); return () => window.clearTimeout(t) }, [blank, paused])   // the recap goes on
  useEffect(() => { if (el) { if (paused) el.pause(); else void el.play().catch(() => {}) } }, [el, paused])
  const src = hls ? (hlsMode() === 'native' ? hls : undefined) : signed.url ?? undefined
  if (stream.processing && !hls) return <p className="pv-msg" role="status">This video is still processing.</p>
  if (blank) return <p className="pv-msg" role="alert">{problemText('format')}</p>
  return (src || hls) ? <video key={hls ? `hls${fix.light ? '-light' : ''}` : 'file'} ref={setEl} src={src} autoPlay playsInline onEnded={onEnded} onError={() => (hls ? stream.fail() : onEnded())} aria-label="Recap video" /> : <div className="skeleton rcp-skel" />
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

/** How full this recap is (photos and videos, people), with the way to more room once it is nearly full. */
function RoomMeters({ l, owner }: { l: NonNullable<Experience['limits']>; owner: boolean }) {
  const rows: [string, number, number | undefined][] = [['Photos and videos', l.assets, l.limits.assets_per_recap], ['People', l.members, l.limits.members_per_experience]]
  const tight = rows.some(([, u, c]) => c != null && c > 0 && u / c >= 0.8)
  return (
    <div className="rcp-room" aria-label={`Room on the ${l.plan} plan`}>
      {rows.map(([label, u, c]) => c == null ? null : (
        <div key={label} className="rcp-usage">
          <span className="rcp-usage-row"><span>{label}</span><b>{u.toLocaleString()} of {c.toLocaleString()}</b></span>
          <span className={`rcp-usage-bar${u >= c ? ' full' : u / Math.max(1, c) >= 0.8 ? ' warn' : ''}`} aria-hidden><span style={{ width: `${Math.min(100, Math.round((u / Math.max(1, c)) * 100))}%` }} /></span>
        </div>
      ))}
      {tight && (owner
        ? <p className="t-meta">This recap is nearly full on {l.plan}. <Link to="/app/recaps?tab=plan">See plans with more room</Link></p>
        : <p className="t-meta">This recap is nearly full. Its creator can make room with a bigger Studio plan.</p>)}
    </div>
  )
}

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
        <p className="t-meta">{e.counts.accepted} accepted · {e.counts.submitted} waiting</p>
        {e.limits && <RoomMeters l={e.limits} owner={creator} />}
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
