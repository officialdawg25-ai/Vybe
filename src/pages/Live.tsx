import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { ReportSheet } from '../components/Report'
import { GoLiveSheet, ScheduleSheet } from '../components/LiveSheets'
import { Radio } from 'lucide-react'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../ui'
import { isMissingSchema, money } from '../lib/tickets'
import type { PublicProfile } from '../lib/types'
import { debounce } from '../lib/debounce'

interface Stream { id: string; host: string; title: string; status: 'scheduled' | 'live' | 'ended' | 'cancelled'; visibility: 'public' | 'friends'; scheduled_for: string | null; access?: 'open' | 'ticket' | 'paid'; price_cents?: number | null; event_id?: string | null; viewers_peak?: number; profiles: PublicProfile }

export default function Live() {
  const { uid } = useAuth()
  const [creating, setCreating] = useState(false)
  const [going, setGoing] = useState(false)
  const [report, setReport] = useState<string | null>(null)
  useEffect(() => { document.title = 'Live · VYBE' }, [])
  const list = useAsync(async () => {
    const cols = 'id,host,title,status,visibility,scheduled_for,access,price_cents,event_id,viewers_peak,profiles:host(id,username,display_name,avatar_path)'
    const q = (select: string) => supabase.from('live_streams').select(select).in('status', ['live', 'scheduled']).is('space_id', null).order('scheduled_for', { nullsFirst: true }).limit(50)
    let res = await q(cols)
    if (res.error && isMissingSchema(res.error)) res = await q('id,host,title,status,visibility,scheduled_for,profiles:host(id,username,display_name,avatar_path)')
    if (res.error) throw res.error
    return (res.data ?? []) as unknown as Stream[]
  }, [])
  // Streams going live or ending update this list without a refresh (Realtime respects the same row visibility rules).
  useEffect(() => {
    // Every viewer-count change fires this; a burst of them becomes one reload (no refetch storm on every open screen).
    const reload = debounce(() => list.reload(), 1500)
    const ch = supabase.channel('live-list').on('postgres_changes', { event: '*', schema: 'public', table: 'live_streams' }, () => reload()).subscribe()
    return () => { reload.cancel(); supabase.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const cancel = async (id: string) => {
    const { error } = await supabase.from('live_streams').update({ status: 'cancelled' }).eq('id', id)
    if (error) toast(errMsg(error)); else list.reload()
  }
  const live = list.data?.filter(s => s.status === 'live') ?? []
  const soon = list.data?.filter(s => s.status === 'scheduled') ?? []
  const row = (s: Stream) => (
    <div key={s.id} className="item">
      <div className="t-meta" style={{ color: s.status === 'live' ? 'var(--danger)' : 'var(--brand)', fontWeight: 600 }}>{s.status === 'live' ? `● Live now${s.viewers_peak ? ` · ${s.viewers_peak} peak` : ''}` : s.scheduled_for ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s.scheduled_for)) : 'Ready when the host is'}</div>
      <div className="t-name">{s.title}</div>
      <div className="t-meta">by <Link to={`/app/u/${s.profiles.username}`}>@{s.profiles.username}</Link>{s.visibility === 'friends' && ' · Friends only'}{s.access === 'ticket' && ' · Ticket holders'}{s.access === 'paid' && s.price_cents != null && ` · VYBE STAGE · Pass ${money(s.price_cents)}`}</div>
      <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
        {s.host === uid ? <>
          <Link className="btn primary sm" to={`/app/live/${s.id}/host`}>{s.status === 'live' ? 'Back to your stream' : 'Go live'}</Link>
          {s.access === 'paid' ? <Link className="btn sm" to={`/app/stage/${s.id}`}>Sales</Link> : <button className="btn sm danger" onClick={() => cancel(s.id)}>Cancel</button>}
        </> : <>
          {s.access === 'paid' ? <Link className={`btn sm${s.status === 'live' ? ' primary' : ''}`} to={`/app/stage/${s.id}`}>{s.status === 'live' ? 'Watch with a pass' : 'Get a pass'}</Link> : s.status === 'live' ? <Link className="btn primary sm" to={`/app/live/${s.id}`}>Watch</Link> : <Link className="btn sm" to={`/app/live/${s.id}`}>Open</Link>}
          <button className="btn ghost sm" onClick={() => setReport(s.id)}>Report</button>
        </>}
      </div>
    </div>
  )
  return (
    <>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h1 className="t-title">Live</h1>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm" onClick={() => setCreating(true)}>Schedule</button>
          <button className="btn primary sm" onClick={() => setGoing(true)}><Radio size={16} aria-hidden /> Go live now</button>
        </div>
      </div>
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : !list.data?.length ? (
        <Empty title="Nothing live or scheduled">Streams from you and the people you can see will appear here.</Empty>
      ) : (
        <>
          {live.length > 0 && <section aria-label="Live now"><h2 className="t-section">Live now</h2><div className="list">{live.map(row)}</div></section>}
          {soon.length > 0 && <section aria-label="Coming up" style={{ marginTop: 16 }}><h2 className="t-section">Coming up</h2><div className="list">{soon.map(row)}</div></section>}
        </>
      )}
      {going && <GoLiveSheet onClose={() => setGoing(false)} />}
      {creating && <ScheduleSheet onClose={() => { setCreating(false); list.reload() }} />}
      {report && <ReportSheet target={{ type: 'stream', id: report }} onClose={() => setReport(null)} />}
    </>
  )
}
