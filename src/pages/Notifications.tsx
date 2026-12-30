import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCheck, ChevronRight } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { Avatar, Empty, ErrorState, Spinner, toast, errMsg } from '../ui'
import { VMark } from '../brand/Logo'
import { timeAgo } from '../lib/format'
import type { PublicProfile } from '../lib/types'
import { accept, removeRow } from '../lib/friends'
import { MyPulse } from '../components/MyPulse'
import { groupNotifications, whoDid, type Group } from '../lib/notifGroups'
import { FILTERS, cta, dayBucket, href, kindOf, systemText, TEXT, type Filter } from '../lib/notifView'

interface N { id: string; type: string; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string; actor: PublicProfile | null; news?: { title: string; body: string; link: string | null } }

// Opened time capsules are announced by a server sweep; looking at notifications also runs it for you (at most every
// 10 minutes), so the news never waits on the schedule. Before migration 110 the call simply fails and is ignored.
let swept = 0
async function load(): Promise<N[]> {
  if (Date.now() - swept > 600e3) { swept = Date.now(); await Promise.resolve(supabase.rpc('my_capsule_sweep')).catch(() => null) }
  const { data, error } = await supabase.from('notifications').select('id,type,entity_type,entity_id,read_at,created_at,actor:actor_id(id,username,display_name,avatar_path)').neq('type', 'message').order('created_at', { ascending: false }).limit(50)
  if (error) throw error
  const rows = (data ?? []) as unknown as N[]
  if (rows.some(n => n.type === 'announcement')) {   // what VYBE wrote (update 134)
    const { data: a } = await supabase.rpc('my_announcements')
    if (Array.isArray(a)) for (const n of rows) if (n.type === 'announcement') n.news = a.find((x: { id: string }) => x.id === n.entity_id)
  }
  return rows
}

export default function Notifications() {
  const { data, setData, loading, error, reload } = useAsync(load, [])
  const [filter, setFilter] = useState<Filter>('all')
  useEffect(() => { document.title = 'Notifications · VYBE' }, [])
  // Live: new notifications appear at the top as they happen, without a spinner (the shell's realtime channel signals).
  useEffect(() => {
    let seq = 0
    const live = () => { const id = ++seq; load().then(d => { if (id === seq) setData(d) }, () => {}) }
    window.addEventListener('vybe:notifications-live', live)
    return () => window.removeEventListener('vybe:notifications-live', live)
  }, [setData])
  const notify = () => window.dispatchEvent(new Event('vybe:notifications'))
  const markAll = async () => {
    const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null)
    if (error) return toast(errMsg(error))
    reload(); notify()
  }
  // Opening a group marks every notification in it as read.
  const open = async (list: N[]) => {
    const ids = list.filter(n => !n.read_at).map(n => n.id)
    if (ids.length) { await supabase.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids); notify() }
  }
  const unread = data?.filter(n => !n.read_at).length ?? 0
  const groups = groupNotifications(data ?? []).filter(g => filter === 'all' || (filter === 'unread' ? g.unread : kindOf(g.items[0]).filter === filter))
  const buckets: { title: string; rows: Group<N>[] }[] = []
  for (const g of groups) {
    const title = dayBucket(g.items[0].created_at)
    const last = buckets[buckets.length - 1]
    if (last?.title === title) last.rows.push(g); else buckets.push({ title, rows: [g] })
  }
  return (
    <div className="ntf">
      <header className="ntf-head">
        <div>
          <h1 className="t-title">Notifications</h1>
          {data && <p className="t-meta">{unread ? `${unread} new` : 'You’re up to date'}</p>}
        </div>
        {unread > 0 && <button className="btn sm ghost ntf-readall" onClick={markAll}><CheckCheck size={18} aria-hidden /> Mark all read</button>}
      </header>
      <div className="chips ntf-filters" role="group" aria-label="Show">
        {FILTERS.map(([k, l]) => <button key={k} type="button" className={`chip${filter === k ? ' on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
      </div>
      <MyPulse />
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : !groups.length ? (
        filter === 'all' ? <Empty title="You're all caught up" action={<Link className="btn primary" to="/app/discover">Find something to do</Link>}>Likes, comments, invitations and friend requests will appear here.</Empty>
          : <Empty title="Nothing here" action={<button className="btn" onClick={() => setFilter('all')}>Show everything</button>}>No notifications of this kind.</Empty>
      ) : buckets.map(b => (
        <section key={b.title} aria-labelledby={`nt-${b.title}`} className="ntf-day">
          <h2 id={`nt-${b.title}`} className="ntf-day-h">{b.title}</h2>
          <ul className="ntf-list">{b.rows.map(g => <Row key={g.key} g={g} onOpen={() => void open(g.items)} />)}</ul>
        </section>
      ))}
      {!loading && !error && <p className="ntf-foot"><Link to="/app/settings?s=notifications">Choose what you’re notified about</Link></p>}
    </div>
  )
}

function Row({ g, onOpen }: { g: Group<N>; onOpen: () => void }) {
  const n = g.items[0], many = g.items.length > 1
  const k = kindOf(n), system = n.news ? { title: n.news.title, text: n.news.body } : systemText(n)
  const to = n.news?.link ?? href(n, n.actor)
  const who = many ? whoDid(g.actors.map(a => a.display_name || a.username)) : n.actor?.display_name || n.actor?.username || 'Someone'
  return (
    <li className={`ntf-row${g.unread ? ' unread' : ''}`}>
      <span className="ntf-av">
        {system ? <span className="ntf-v" aria-hidden><VMark size={22} tone="light" /></span>
          : <Avatar path={n.actor?.avatar_path} uid={n.actor?.id} name={n.actor?.display_name || n.actor?.username || 'VYBE'} />}
        <span className={`ntf-kind ${k.tone}`} aria-hidden><k.Icon size={11} /></span>
      </span>
      <div className="ntf-main">
        {/* The whole row opens the notification; the buttons below sit above that link. */}
        <Link to={to} onClick={onOpen} className="ntf-text">
          {system ? <><b>{system.title}</b> <span>{system.text}</span></> : <><b>{who}</b> <span>{TEXT[n.type] ?? 'has an update for you'}</span></>}
        </Link>
        <p className="ntf-meta">{timeAgo(n.created_at)}{many ? ` · ${g.items.length} in total` : ''}{g.unread && <span className="sr-only"> · New</span>}</p>
        {n.type === 'friend_request' && n.actor ? <FriendActions from={n.actor} onDone={onOpen} />
          : <Link to={to} onClick={onOpen} className="ntf-cta">{cta(n)} <ChevronRight size={14} aria-hidden /></Link>}
      </div>
    </li>
  )
}

/** Answer a friend request where you read it. */
function FriendActions({ from, onDone }: { from: PublicProfile; onDone: () => void }) {
  const { uid } = useAuth()
  const req = useAsync(async () => {
    const { data } = await supabase.from('friendships').select('id,status').eq('requester', from.id).eq('addressee', uid!).maybeSingle()
    return data as { id: string; status: string } | null
  }, [from.id, uid])
  const [done, setDone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const answer = async (yes: boolean) => {
    setBusy(true)
    try { await (yes ? accept : removeRow)(req.data!.id); setDone(yes ? 'You’re now friends' : 'Request removed'); onDone() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  if (done) return <p className="ntf-done">{done}</p>
  if (req.data?.status !== 'pending') return <Link to={`/app/u/${from.username}`} onClick={onDone} className="ntf-cta">View profile <ChevronRight size={14} aria-hidden /></Link>
  return (
    <span className="ntf-actions">
      <button type="button" className="btn primary sm" disabled={busy} onClick={() => void answer(true)}>Accept</button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => void answer(false)}>Not now</button>
    </span>
  )
}
