import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Bell, CalendarClock, CalendarPlus, Check, Globe2, Lock, Radio, Share2, Ticket, Users, Eye, House, Mic2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { createStage } from '../lib/stage'
import { getCreator } from '../lib/creator'
import { centsFromRand, myCommercialTerms, pct } from '../lib/commercial'
import { localTimeZone, zonedLocalToUtc } from '../lib/format'
import { isMissingSchema, money } from '../lib/tickets'
import { PUBLIC_ORIGIN } from '../lib/native'
import { Field, Sheet, errMsg, toast } from '../ui'
import type { Surface } from '../lib/liveSurface'
import './live-sheets.css'

/** Going live and scheduling, in one place: start now, or plan a free, ticket-holder or paid (VYBE STAGE) stream.
 *  Everything uses what already exists: live_streams rows, plan tickets, and stage_create for paid passes (the server
 *  sets the commission and refunds every pass if the stage never happens). */

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, m => `\\${m}`)
/** An .ics "Add to calendar" file (works on Android, iOS, Outlook and Google Calendar without any account link). */
function downloadCalendar(o: { id: string; title: string; starts_at: string; minutes?: number; url: string; description?: string }) {
  const start = new Date(o.starts_at), end = new Date(start.getTime() + (o.minutes ?? 60) * 60_000)
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//VYBE//Live//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
    `UID:${o.id}@vybe`, `DTSTAMP:${icsDate(new Date())}`, `DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`, `SUMMARY:${icsText(o.title)}`,
    `DESCRIPTION:${icsText(`${(o.description ?? '').slice(0, 400)}\n${o.url}`.trim())}`, `URL:${o.url}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([body], { type: 'text/calendar;charset=utf-8' }))
  a.download = `${o.title.replace(/[^\w]+/g, '-').slice(0, 40) || 'live'}.ics`
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

const IDEAS = ['Q&A', 'Behind the scenes', 'Studio session', 'Just hanging out', 'Performance', 'Teaching something']
type Vis = 'public' | 'friends'

function Audience({ value, onChange }: { value: Vis; onChange: (v: Vis) => void }) {
  return (
    <div className="gl-aud" role="radiogroup" aria-label="Who can watch">
      <button type="button" role="radio" aria-checked={value === 'public'} className={`gl-opt${value === 'public' ? ' on' : ''}`} onClick={() => onChange('public')}>
        <Globe2 size={18} aria-hidden /><b>Everyone</b><small>Friends and followers are told</small>
      </button>
      <button type="button" role="radio" aria-checked={value === 'friends'} className={`gl-opt${value === 'friends' ? ' on' : ''}`} onClick={() => onChange('friends')}>
        <Lock size={18} aria-hidden /><b>Friends only</b><small>Only friends can watch and are told</small>
      </button>
    </div>
  )
}

function Ideas({ onPick, prefix = '' }: { onPick: (t: string) => void; prefix?: string }) {
  return <select className="input gl-ideas" aria-label="Ideas for a title" value="" onChange={e => { if (e.target.value) onPick(prefix ? `${prefix}: ${e.target.value}` : e.target.value) }}>
    <option value="">Need a title? Pick an idea</option>{IDEAS.map(i => <option key={i} value={i}>{i}</option>)}</select>
}

/** Start broadcasting right away, or switch to scheduling (free or paid) without leaving the sheet. */
export function GoLiveSheet({ onClose, initial = 'now', surface = 'home' }: { onClose: () => void; initial?: 'now' | 'schedule' | 'paid'; surface?: Surface }) {
  const [mode, setMode] = useState(initial)
  if (mode !== 'now') return <ScheduleSheet onClose={onClose} initialKind={mode === 'paid' ? 'paid' : 'free'} surface={surface} />
  return <GoNow surface={surface} onClose={onClose} onSchedule={k => setMode(k)} />
}

/** A casual live (Home) or a STAGE show (Reels). Separate from who may watch. */
function Where({ value, onChange }: { value: Surface; onChange: (v: Surface) => void }) {
  return (
    <div className="gl-aud" role="radiogroup" aria-label="Where it shows">
      <button type="button" role="radio" aria-checked={value === 'home'} className={`gl-opt${value === 'home' ? ' on' : ''}`} onClick={() => onChange('home')}>
        <House size={18} aria-hidden /><b>Casual live</b><small>Shows on Home</small>
      </button>
      <button type="button" role="radio" aria-checked={value === 'stage'} className={`gl-opt${value === 'stage' ? ' on' : ''}`} onClick={() => onChange('stage')}>
        <Mic2 size={18} aria-hidden /><b>STAGE show</b><small>Shows in Reels, STAGE</small>
      </button>
    </div>
  )
}

/** Saves a stream with where it shows; a database without that column yet (before update 120) still takes the rest. */
async function insertStream(row: Record<string, unknown>, surface: Surface) {
  const run = (r: Record<string, unknown>) => supabase.from('live_streams').insert(r).select('id').single()
  const res = await run({ ...row, surface })
  return res.error && isMissingSchema(res.error) ? run(row) : res
}

function GoNow({ onClose, onSchedule, surface }: { onClose: () => void; onSchedule: (k: 'schedule' | 'paid') => void; surface: Surface }) {
  const [where, setWhere] = useState(surface)
  const { uid, profile } = useAuth()
  const nav = useNavigate()
  const me = profile?.display_name || profile?.username
  const [title, setTitle] = useState(me ? `${me} is live` : 'I’m live')
  const [visibility, setVisibility] = useState<Vis>('public')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async () => {
    if (title.trim().length < 2) return setErr('Give your stream a title.')
    setBusy(true); setErr('')
    const { data, error } = await insertStream({ host: uid, title: title.trim().slice(0, 120), visibility }, where)
    setBusy(false)
    if (error) return setErr(errMsg(error))
    onClose(); nav(`/app/live/${data.id}/host`)
  }
  return (
    <Sheet title="Go live" onClose={onClose}>
      <div className="gl">
        <Field id="gl-title" label="What’s happening?"><input id="gl-title" className="input" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></Field>
        <Ideas onPick={t => setTitle(me ? `${me}: ${t}` : t)} />
        <span className="t-name gl-lbl">Where it shows</span>
        <Where value={where} onChange={setWhere} />
        <span className="t-name gl-lbl">Who can watch</span>
        <Audience value={visibility} onChange={setVisibility} />
        <p className="gl-reach"><Bell size={16} aria-hidden /> {visibility === 'public' ? 'Every friend and follower gets a notification the moment you start.' : 'Every friend gets a notification the moment you start.'} You check your camera before anyone sees you.</p>
        {err && <p className="error" role="alert">{err}</p>}
        <button className="btn primary gl-go" disabled={busy} onClick={() => void go()}><Radio size={18} aria-hidden /> {busy ? 'Starting…' : 'Go live now'}</button>
        <div className="gl-more" role="group" aria-label="More ways to go live">
          <button type="button" className="gl-more-btn" onClick={() => onSchedule('schedule')}><CalendarClock size={18} aria-hidden /><span><b>Schedule for later</b><small>Pick a time, share the link, add it to calendars</small></span></button>
          <button type="button" className="gl-more-btn" onClick={() => onSchedule('paid')}><Ticket size={18} aria-hidden /><span><b>Sell passes</b><small>A paid live on VYBE STAGE. Refunded if it doesn’t happen</small></span></button>
        </div>
        <button type="button" className="btn gl-watch" onClick={() => { onClose(); nav('/app/live') }}><Eye size={18} aria-hidden /> Watch live streams</button>
        <button type="button" className="btn ghost gl-cancel" onClick={onClose}>Not now</button>
      </div>
    </Sheet>
  )
}

type Kind = 'free' | 'tickets' | 'paid'
interface Made { id: string; title: string; when: string | null; kind: Kind; price: number | null }

const at = (days: number, h: number, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d }
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
function quickTimes(): { label: string; value: string }[] {
  const now = new Date(), out: { label: string; value: string }[] = []
  const tonight = at(0, 20); if (tonight.getTime() > now.getTime() + 30 * 60000) out.push({ label: 'Tonight 20:00', value: local(tonight) })
  out.push({ label: 'Tomorrow 19:00', value: local(at(1, 19)) })
  const sat = (6 - now.getDay() + 7) % 7 || 7; out.push({ label: 'Saturday 18:00', value: local(at(sat, 18)) })
  return out
}

/** Schedule a stream: free, for a plan's ticket holders, or with paid passes (VYBE STAGE). */
export function ScheduleSheet({ onClose, initialKind = 'free', surface = 'home' }: { onClose: () => void; initialKind?: Kind; surface?: Surface }) {
  const [where, setWhere] = useState(surface)
  const { uid } = useAuth()
  const [kind, setKind] = useState<Kind>(initialKind)
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState('')
  const [visibility, setVisibility] = useState<Vis>('public')
  const [eventId, setEventId] = useState('')
  const [price, setPrice] = useState('50')
  const [consent, setConsent] = useState(false)
  const [err, setErr] = useState('')
  const [made, setMade] = useState<Made | null>(null)
  const [busy, submit] = useSubmit()
  const events = useAsync(async () => {
    const { data } = await supabase.from('events').select('id,title,host,organization_id').eq('status', 'active').gte('starts_at', new Date(Date.now() - 12 * 3600_000).toISOString()).order('starts_at').limit(50)
    const mine = (data ?? []) as { id: string; title: string; host: string; organization_id: string | null }[]
    const manageable = await Promise.all(mine.map(async e => e.host === uid || (e.organization_id ? Boolean((await supabase.rpc('can_manage_event', { eid: e.id })).data) : false)))
    return mine.filter((_, i) => manageable[i])
  }, [uid])
  // Selling passes needs a Creator HQ page and a stage commission; both are checked again by the server.
  const seller = useAsync(async () => {
    const [creator, terms] = await Promise.all([getCreator(uid!).catch(() => null), myCommercialTerms().catch(() => null)])
    return { creator: Boolean(creator), rate: terms?.rates.stage_ticket ?? null }
  }, [uid])
  const plans = events.data ?? []
  const cents = centsFromRand(price)
  const canSell = Boolean(seller.data?.creator)

  const save = () => submit(async () => {
    setErr('')
    if (title.trim().length < 2) return setErr('Give your stream a title.')
    const iso = when ? zonedLocalToUtc(when, localTimeZone()) : null
    if (iso && new Date(iso).getTime() < Date.now() - 5 * 60000) return setErr('Pick a time that hasn’t passed.')
    try {
      if (kind === 'paid') {
        if (!canSell) return setErr('Set up Creator HQ first to sell passes.')
        if (cents == null || cents < 1000 || cents > 500000) return setErr('Set a pass price between R10 and R5 000.')
        const id = await createStage(title.trim(), iso, visibility, cents)
        setMade({ id, title: title.trim(), when: iso, kind, price: cents })
      } else {
        if (kind === 'tickets' && !eventId) return setErr('Choose the plan whose ticket holders can watch.')
        const row: Record<string, unknown> = { host: uid, title: title.trim(), visibility, scheduled_for: iso, recording_consent: consent }
        if (kind === 'tickets') { row.event_id = eventId; row.access = 'ticket' }
        const { data, error } = await insertStream(row, kind === 'free' ? where : 'stage')
        if (error) return setErr(errMsg(error))
        setMade({ id: data.id, title: title.trim(), when: iso, kind, price: null })
      }
    } catch (e) { setErr(errMsg(e)) }
  })

  if (made) return <Scheduled m={made} onClose={onClose} />
  const kinds: { id: Kind; icon: typeof Radio; label: string; sub: string; hidden?: boolean }[] = [
    { id: 'free', icon: Users, label: 'Free', sub: 'Anyone you choose below can watch' },
    { id: 'paid', icon: Ticket, label: 'Paid passes', sub: 'Fans buy a pass on VYBE STAGE' },
    { id: 'tickets', icon: CalendarPlus, label: 'Plan ticket holders', sub: 'Only people with a ticket to your plan', hidden: !plans.length },
  ]
  return (
    <Sheet title="Schedule a stream" onClose={onClose}>
      <div className="gl">
        <div className="gl-kinds" role="radiogroup" aria-label="Kind of stream">
          {kinds.filter(k => !k.hidden).map(k => (
            <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} className={`gl-opt${kind === k.id ? ' on' : ''}`} onClick={() => setKind(k.id)}>
              <k.icon size={18} aria-hidden /><b>{k.label}</b><small>{k.sub}</small>
            </button>
          ))}
        </div>

        <Field id="l-title" label="Title"><input id="l-title" className="input" value={title} maxLength={120} placeholder={kind === 'paid' ? 'e.g. Album launch, live' : 'What’s it about?'} onChange={e => setTitle(e.target.value)} /></Field>
        <Ideas onPick={setTitle} />

        <span className="t-name gl-lbl" id="l-when-lbl">When</span>
        <div className="gl-ideas" role="group" aria-labelledby="l-when-lbl">
          {quickTimes().map(t => <button key={t.label} type="button" className="chip" aria-pressed={when === t.value} onClick={() => setWhen(t.value)}>{t.label}</button>)}
          <button type="button" className="chip" aria-pressed={!when} onClick={() => setWhen('')}>When I’m ready</button>
        </div>
        <Field id="l-when" label="Or pick a time (your time zone)"><input id="l-when" type="datetime-local" className="input" value={when} onChange={e => setWhen(e.target.value)} /></Field>

        {kind === 'paid' && (
          <section className="gl-paid" aria-labelledby="gl-paid-h">
            <h3 id="gl-paid-h" className="t-name">Pass price</h3>
            {!seller.loading && !canSell ? (
              <p className="t-meta">Paid passes are sold through your Creator HQ page, so fans know who they are paying and you can be paid out. <Link to="/app/hq?tab=stage" onClick={onClose}>Set up Creator HQ</Link></p>
            ) : (
              <>
                <div className="gl-price">
                  <span aria-hidden>R</span><input id="l-price" className="input" inputMode="decimal" aria-label="Pass price in rand" value={price} onChange={e => setPrice(e.target.value)} />
                  {['30', '50', '100'].map(v => <button key={v} type="button" className="chip" aria-pressed={price === v} onClick={() => setPrice(v)}>R{v}</button>)}
                </div>
                <p className="t-meta">R10 to R5 000. {seller.data?.rate != null ? `You keep ${pct(10000 - seller.data.rate)} of each pass after VYBE’s ${pct(seller.data.rate)} commission, paid out from Earnings after the stage.` : 'Your share is shown on the stage once it is created.'} If you cancel or never go live, every pass is refunded.</p>
              </>
            )}
          </section>
        )}
        {kind === 'tickets' && (
          <Field id="l-ev" label="Which plan’s ticket holders"><select id="l-ev" className="select" value={eventId} onChange={e => setEventId(e.target.value)}><option value="">Choose a plan</option>{plans.map(e => <option key={e.id} value={e.id}>{e.title}</option>)}</select></Field>
        )}

        {kind === 'free' && <><span className="t-name gl-lbl">Where it shows</span><Where value={where} onChange={setWhere} /></>}
        <span className="t-name gl-lbl">Who can {kind === 'paid' ? 'see it' : 'watch'}</span>
        <Audience value={visibility} onChange={setVisibility} />
        {kind !== 'paid' && <label className="row gl-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /> <span>I’d like this stream recorded for replay <small className="t-meta">(recordings aren’t switched on yet)</small></span></label>}
        <p className="gl-reach"><Bell size={16} aria-hidden /> {visibility === 'public' ? 'Friends and followers' : 'Friends'} are told the moment you go live. Share the link now so people can plan for it.</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="gl-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || (kind === 'paid' && !canSell)} onClick={save}>{kind === 'paid' ? <><Ticket size={16} aria-hidden /> Create paid stage</> : <><CalendarClock size={16} aria-hidden /> Schedule</>}</button>
        </div>
      </div>
    </Sheet>
  )
}

function Scheduled({ m, onClose }: { m: Made; onClose: () => void }) {
  const url = `${PUBLIC_ORIGIN}/app/${m.kind === 'paid' ? 'stage' : 'live'}/${m.id}`
  const whenText = m.when ? new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(m.when)) : 'Whenever you’re ready'
  const share = async () => {
    try { if (navigator.share) await navigator.share({ title: m.title, url }); else { await navigator.clipboard.writeText(url); toast('Link copied') } } catch { /* closed */ }
  }
  return (
    <Sheet title={m.kind === 'paid' ? 'Your stage is ready' : 'Stream scheduled'} onClose={onClose}>
      <div className="gl gl-done">
        <span className="gl-done-ico" aria-hidden><Check size={26} /></span>
        <b className="gl-done-t">{m.title}</b>
        <span className="t-meta">{whenText}{m.kind === 'paid' && m.price != null ? ` · Pass ${money(m.price)}` : ''}{m.kind === 'tickets' ? ' · Ticket holders' : ''}</span>
        <div className="gl-more">
          <button type="button" className="gl-more-btn" onClick={() => void share()}><Share2 size={18} aria-hidden /><span><b>Share the link</b><small>{m.kind === 'paid' ? 'Fans can buy a pass from it' : 'People can open it and get ready'}</small></span></button>
          {m.when && <button type="button" className="gl-more-btn" onClick={() => downloadCalendar({ id: m.id, title: m.title, starts_at: m.when!, url })}><CalendarPlus size={18} aria-hidden /><span><b>Add to calendar</b><small>So you don’t miss your own stream</small></span></button>}
        </div>
        <div className="gl-foot">
          <Link className="btn" to={m.kind === 'paid' ? `/app/stage/${m.id}` : `/app/live/${m.id}/host`} onClick={onClose}>{m.kind === 'paid' ? 'Open stage and sales' : 'Open the stream'}</Link>
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </Sheet>
  )
}
