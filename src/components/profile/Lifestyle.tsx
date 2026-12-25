import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Play, Plus, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { isMissingSchema } from '../../lib/tickets'
import { isStreamPath } from '../../lib/stream'
import { PostMedia } from '../PostMedia'
import { Sheet, Spinner, errMsg, toast, useSigned } from '../../ui'
import { ProfileSheet } from './Identity'
import './lifestyle.css'

/*
 * "A day with …": a person's own posts, placed in the part of the day they belong to, and played through in order.
 * Nothing is stored twice (a moment is a post), and the server caps it at 12 moments, 4 of them video.
 */
export const PARTS = [['morning', 'Morning'], ['day', 'Day'], ['evening', 'Evening'], ['night', 'Night']] as const
export type Part = (typeof PARTS)[number][0]
export const MOMENT_SECONDS = 15
const PICTURE_SECONDS = 4

interface Row { id: string; body: string; lifestyle: Part | null; media_path: string | null; media_type: 'image' | 'video' | null; post_media: { path: string; type: 'image' | 'video'; sort: number }[] | null }
interface Moment { id: string; body: string; part: Part | null; path: string; type: 'image' | 'video' }
const COLS = 'id,body,lifestyle,media_path,media_type,post_media(path,type,sort)'
const toMoment = (r: Row): Moment | null => {
  const m = [...(r.post_media ?? [])].sort((a, b) => a.sort - b.sort)[0] ?? (r.media_path && r.media_type ? { path: r.media_path, type: r.media_type } : null)
  return m ? { id: r.id, body: r.body, part: r.lifestyle, path: m.path, type: m.type } : null
}
const partOf = (h: number): Part => (h < 5 ? 'night' : h < 11 ? 'morning' : h < 17 ? 'day' : h < 21 ? 'evening' : 'night')

function Still({ m }: { m: Moment }) {
  const still = m.type === 'image' ? m.path : isStreamPath(m.path) ? `${m.path}.jpg` : null
  const url = useSigned(still ?? m.path)
  if (!url) return <span className="ls-still" aria-hidden />
  return still ? <img className="ls-still" src={url} alt="" loading="lazy" /> : <video className="ls-still" src={`${url}#t=0.1`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} />
}

export function Lifestyle({ userId, name, owner, sells }: { userId: string; name: string; owner: boolean; sells?: string | null }) {
  const first = name.split(' ')[0]
  const q = useAsync(async () => {
    const { data, error } = await supabase.from('posts').select(COLS).eq('author', userId).not('lifestyle', 'is', null).is('archived_at', null).order('created_at', { ascending: false }).limit(12)
    if (error) { if (isMissingSchema(error)) return null; throw new Error(error.message) }
    return ((data ?? []) as unknown as Row[]).map(toMoment).filter((x): x is Moment => Boolean(x))
  }, [userId])
  const [part, setPart] = useState<Part | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  if (q.loading && !q.data) return <Spinner />
  if (q.error) return <p className="t-meta" role="alert">Moments didn’t load. <button type="button" className="linklike" onClick={q.reload}>Try again</button></p>
  if (q.data === null) return <p className="t-meta">Lifestyle moments arrive with the next VYBE update.</p>
  const all = [...(q.data ?? [])].sort((a, b) => PARTS.findIndex(p => p[0] === a.part) - PARTS.findIndex(p => p[0] === b.part))
  const count = (p: Part) => all.filter(m => m.part === p).length
  const now = partOf(new Date().getHours())
  const sel = part ?? (count(now) ? now : all[0]?.part ?? now)
  const shown = all.filter(m => m.part === sel)
  return (
    <section className="ls" aria-label={owner ? 'Your day' : `A day with ${first}`}>
      <div className="ls-head"><h2>{owner ? 'Your day' : `A day with ${first}`}</h2>
        {all.length > 0 && <button type="button" className="btn sm primary" onClick={() => setAt(0)}><Play size={14} aria-hidden /> Play the day</button>}</div>
      <div className="ls-dial" role="tablist" aria-label="Part of the day">
        {PARTS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={sel === k} className={`ls-part ${k}${count(k) ? ' has' : ''}`} onClick={() => setPart(k)}><i aria-hidden /><span>{label}</span><small>{count(k) || '–'}</small></button>)}
      </div>
      {shown.length > 0
        ? <ul className="ls-rail">{shown.map(m => <li key={m.id}><button type="button" onClick={() => setAt(all.indexOf(m))} aria-label={`${m.type === 'video' ? 'Play' : 'Open'}: ${m.body.slice(0, 60) || 'moment'}`}>
            <Still m={m} />{m.type === 'video' && <Play size={18} fill="currentColor" className="ls-play" aria-hidden />}{m.body && <span className="clamp-2">{m.body}</span>}</button></li>)}</ul>
        : <p className="t-meta ls-empty">{owner ? `Nothing in this part of your day yet. Show what it looks like.` : all.length ? `${first} hasn’t shown this part of the day.` : `${first} hasn’t shared their day yet.`}</p>}
      {owner && <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add a moment <small>{all.length}/12</small></button>}
      {!owner && sells && <Link className="btn" to={sells}>Explore all of {first}’s work for sale</Link>}
      {at != null && all[at] && <DayPlayer list={all} at={at} first={first} owner={owner} onAt={setAt} onClose={() => setAt(null)} onRemoved={() => { setAt(null); q.reload() }} />}
      {adding && <AddMoment userId={userId} start={sel} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); q.reload() }} />}
    </section>
  )
}

function DayPlayer({ list, at, first, owner, onAt, onClose, onRemoved }: { list: Moment[]; at: number; first: string; owner: boolean; onAt: (i: number) => void; onClose: () => void; onRemoved: () => void }) {
  const m = list[at]
  const seconds = m.type === 'video' ? MOMENT_SECONDS : PICTURE_SECONDS
  useEffect(() => {
    if (at >= list.length - 1) return
    const t = window.setTimeout(() => onAt(at + 1), seconds * 1000)
    return () => window.clearTimeout(t)
  }, [at, seconds, list.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async () => {
    const { error } = await supabase.rpc('lifestyle_set', { p_post: m.id, p_part: null })
    if (error) return toast(errMsg(error))
    toast('Taken out of your day. The post stays.'); onRemoved()
  }
  return (
    <Sheet title={`${PARTS.find(p => p[0] === m.part)?.[1] ?? 'Moment'} · ${owner ? 'your day' : first}`} onClose={onClose}>
      <div className="ls-player">
        <div className="ls-bars" aria-hidden>{list.map((x, i) => <i key={x.id} className={i < at ? 'done' : i === at ? 'now' : ''} style={i === at ? { ['--s' as string]: `${seconds}s` } : undefined} />)}</div>
        <div key={m.id} className="ls-stage"><PostMedia items={[{ path: m.path, type: m.type }]} liked={false} onDoubleTap={() => {}} /></div>
        {m.body && <p className="clamp-2">{m.body}</p>}
        <div className="ls-nav">
          <button type="button" className="icon-btn" aria-label="Previous moment" disabled={at === 0} onClick={() => onAt(at - 1)}><ChevronLeft size={22} /></button>
          <Link className="btn sm" to={`/app/posts/${m.id}`}>Open post</Link>
          {owner && <button type="button" className="btn sm ghost" onClick={() => void remove()}><X size={14} aria-hidden /> Take out</button>}
          <button type="button" className="icon-btn" aria-label="Next moment" disabled={at >= list.length - 1} onClick={() => onAt(at + 1)}><ChevronRight size={22} /></button>
        </div>
      </div>
    </Sheet>
  )
}

/** Choose one of your own picture or video posts and say which part of the day it shows. */
function AddMoment({ userId, start, onClose, onAdded }: { userId: string; start: Part; onClose: () => void; onAdded: () => void }) {
  const [part, setPart] = useState<Part>(start)
  const [busy, setBusy] = useState('')
  const q = useAsync(async () => {
    const { data, error } = await supabase.from('posts').select(COLS).eq('author', userId).is('lifestyle', null).is('archived_at', null).is('community_id', null).order('created_at', { ascending: false }).limit(30)
    if (error) throw new Error(error.message)
    return ((data ?? []) as unknown as Row[]).map(toMoment).filter((x): x is Moment => Boolean(x))
  }, [userId])
  const add = async (id: string) => {
    setBusy(id)
    const { error } = await supabase.rpc('lifestyle_set', { p_post: id, p_part: part })
    setBusy('')
    if (error) return toast(errMsg(error))
    toast('Added to your day'); onAdded()
  }
  return (
    <ProfileSheet title="Add a moment" onClose={onClose}>
      <div className="ls-pick-part" role="radiogroup" aria-label="Part of the day">{PARTS.map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={part === k} className="chip" onClick={() => setPart(k)}>{label}</button>)}</div>
      <p className="t-meta">Pick a post. Up to 12 moments, 4 of them video; each video plays for {MOMENT_SECONDS} seconds here.</p>
      {q.loading ? <Spinner /> : !q.data?.length ? <p className="t-meta">No picture or video posts to choose from yet.</p>
        : <ul className="ls-pick">{q.data.map(m => <li key={m.id}><button type="button" disabled={Boolean(busy)} onClick={() => void add(m.id)} aria-label={`Add ${m.body.slice(0, 40) || (m.type === 'video' ? 'this video' : 'this picture')}`}><Still m={m} />{m.type === 'video' && <Play size={16} fill="currentColor" className="ls-play" aria-hidden />}</button></li>)}</ul>}
      <Link className="btn" to="/app/create">Create a new post first</Link>
    </ProfileSheet>
  )
}
