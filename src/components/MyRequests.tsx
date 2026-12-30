import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { timeAgo } from '../lib/format'
import { supabase } from '../lib/supabase'
import { Empty, ErrorState, Sheet, Spinner, errMsg, toast } from '../ui'

interface Req { id: string; ref: string; subject: string; status: string; updated_at: string; messages: { id: number; staff: boolean; body: string; at: string }[] | null }
const STATE: Record<string, string> = { open: 'With the team', waiting: 'Waiting for you', resolved: 'Resolved' }

/** What this person asked the VYBE team, with the answers (update 134). */
export default function MyRequests({ onClose }: { onClose: () => void }) {
  const { uid } = useAuth()
  const q = useAsync(async () => {
    if (!uid) return []
    const { data, error } = await supabase.rpc('my_support_cases')
    if (error) throw new Error(/schema cache|does not exist/i.test(error.message) ? 'Your requests can’t be shown yet. The team still receives them.' : error.message)
    return (Array.isArray(data) ? data : []) as Req[]
  }, [uid])
  const [open, setOpen] = useState<string | null>(null), [text, setText] = useState(''), [busy, run] = useSubmit()
  const r = q.data?.find(x => x.id === open)
  const send = () => run(async () => {
    const { error } = await supabase.rpc('my_support_reply', { p_case: open, p_body: text.trim() })
    if (error) { toast(errMsg(error)); return }
    setText(''); q.reload()
  })
  return <Sheet title={r ? r.ref : 'Your requests'} onClose={onClose}>
    {!uid ? <p>Please <Link to="/app">sign in to VYBE</Link> first.</p> : q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : !q.data ? <Spinner />
      : r ? <div className="stack" style={{ gap: 12 }}>
        <p className="t-meta">{STATE[r.status] ?? r.status}</p>
        {(r.messages ?? []).map(m => <div key={m.id} className="notice"><b>{m.staff ? 'VYBE team' : 'You'}</b> <span className="t-meta">{timeAgo(m.at)}</span><p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{m.body}</p></div>)}
        <textarea className="textarea" rows={3} maxLength={2000} aria-label="Reply" placeholder="Reply to the team" value={text} onChange={e => setText(e.target.value)} />
        <div style={{ display: 'flex', gap: 8 }}><button className="btn" onClick={() => setOpen(null)}>All requests</button><button className="btn primary" disabled={busy || !text.trim()} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</button></div>
      </div>
      : q.data.length ? <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 8 }}>{q.data.map(x => <li key={x.id}><button className="card" style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit' }} onClick={() => setOpen(x.id)}><b>{x.subject}</b><br /><span className="t-meta">{x.ref} · {STATE[x.status] ?? x.status} · {timeAgo(x.updated_at)}</span></button></li>)}</ul>
        : <Empty title="No requests yet">When you report a problem or contact support, the answers appear here.</Empty>}
  </Sheet>
}
