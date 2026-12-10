import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { Avatar, Spinner, errMsg, toast } from '../../ui'
import { scopeLabel, type Evidence, type Scope } from '../../lib/verify'
import { EvidenceItem } from '../EvidenceItem'

type Item = { id: string; scope: Scope; claim: string; state: string; submitted_at: string; evidence: Evidence[]
  user: { id: string; username: string; display_name: string | null; avatar_path: string | null; joined: string }; organization: { id: string; name: string; slug: string } | null }

/** Staff review of scoped verification requests. Approving is the only way a credential is issued (admin_verification_decide). */
export function VerificationQueue() {
  const q = useAsync(async () => {
    const { data, error } = await supabase.rpc('admin_verification_queue')
    if (error) throw error
    return (Array.isArray(data) ? data : []) as Item[]
  }, [])
  const [note, setNote] = useState<Record<string, string>>({})
  const [days, setDays] = useState<Record<string, string>>({})
  const decide = async (it: Item, decision: 'review' | 'more_info' | 'reject' | 'approve') => {
    const { error } = await supabase.rpc('admin_verification_decide', { p_request: it.id, p_decision: decision, p_note: note[it.id] ?? '', p_label: null, p_valid_days: Number(days[it.id] || 365) })
    if (error) return toast(errMsg(error))
    toast(decision === 'approve' ? 'Approved: credential issued' : decision === 'review' ? 'Marked as in review' : 'Sent to the member'); q.reload()
  }
  return (
    <section className="card" aria-labelledby="vq-h">
      <h2 id="vq-h" className="t-section">Verification requests</h2>
      <p className="t-meta">Check each link, file or reference yourself. Files open from private storage for 10 minutes. Approve only what the evidence shows. You can’t review your own request.</p>
      {q.loading ? <Spinner /> : q.error ? <p className="error">{q.error}</p> : !q.data?.length ? <p className="t-support">Nothing waiting.</p> : (
        <ul className="vq">
          {q.data.map(it => (
            <li key={it.id} className="vq-item">
              <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                <Avatar path={it.user.avatar_path} name={it.user.display_name ?? it.user.username} uid={it.user.id} size="sm" />
                <span className="grow"><b>@{it.user.username}</b> <span className="t-meta">· joined {new Date(it.user.joined).toLocaleDateString()} · sent {new Date(it.submitted_at).toLocaleDateString()}</span></span>
                <span className="tc-state">{it.state === 'in_review' ? 'In review' : 'New'}</span>
              </div>
              <p><b>{scopeLabel(it.scope)}:</b> {it.claim}{it.organization ? <> · <a href={`/${it.organization.slug}`}>{it.organization.name}</a></> : null}</p>
              <ul className="tc-ev">{it.evidence.map((e, i) => <EvidenceItem key={i} e={e} label />)}</ul>
              <label className="field"><span>Note to the member (needed to ask for more or decline)</span><input className="input" value={note[it.id] ?? ''} maxLength={1000} onChange={e => setNote({ ...note, [it.id]: e.target.value })} /></label>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {it.state === 'submitted' && <button className="btn sm" onClick={() => void decide(it, 'review')}>Start review</button>}
                <button className="btn sm" onClick={() => void decide(it, 'more_info')}>Ask for more</button>
                <button className="btn sm danger" onClick={() => void decide(it, 'reject')}>Decline</button>
                <select className="select" style={{ width: 'auto' }} aria-label="Valid for" value={days[it.id] ?? '365'} onChange={e => setDays({ ...days, [it.id]: e.target.value })}>
                  <option value="90">90 days</option><option value="365">1 year</option><option value="730">2 years</option>
                </select>
                <button className="btn sm primary" onClick={() => void decide(it, 'approve')}>Approve</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Kill switches for the plans, identity and trust areas (feature_switches). */
export function FeatureSwitches() {
  const s = useAsync(async () => {
    const { data, error } = await supabase.from('feature_switches').select('key,enabled,note').order('key')
    if (error) throw error
    return (data ?? []) as { key: string; enabled: boolean; note: string }[]
  }, [])
  const flip = async (key: string, enabled: boolean) => {
    const { error } = await supabase.rpc('admin_set_feature', { p_key: key, p_enabled: enabled })
    if (error) return toast(errMsg(error))
    toast(enabled ? 'Switched on' : 'Switched off'); s.reload()
  }
  if (!s.data?.length) return null
  return (
    <section className="card" aria-labelledby="fs-h">
      <h2 id="fs-h" className="t-section">Switches</h2>
      <ul className="list">{s.data.map(x => (
        <li key={x.key} className="item row" style={{ alignItems: 'center' }}>
          <span className="grow"><b>{x.note || x.key}</b><span className="t-meta" style={{ display: 'block' }}>{x.key}</span></span>
          <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={x.enabled} onChange={e => void flip(x.key, e.target.checked)} /> {x.enabled ? 'On' : 'Off'}</label>
        </li>))}</ul>
      <OutboxHealth />
    </section>
  )
}

/** The event outbox (migration 90): counts only, never contents. */
function OutboxHealth() {
  const o = useAsync(async () => {
    const { data, error } = await supabase.rpc('admin_domain_events')
    if (error) return null
    return data as { pending: number; failed: number; oldest_pending: string | null; last_day: Record<string, number> }
  }, [])
  if (!o.data) return null
  const kinds = Object.entries(o.data.last_day).sort((a, b) => b[1] - a[1])
  return (
    <div className="stack" style={{ gap: 4, marginTop: 12 }} aria-label="Event outbox">
      <h3 className="t-name">Event outbox</h3>
      <p className="t-meta">{o.data.pending} waiting · {o.data.failed} failed after 5 tries{o.data.oldest_pending ? ` · oldest waiting since ${new Date(o.data.oldest_pending).toLocaleString()}` : ''}</p>
      {kinds.length > 0 && <p className="t-meta">Last 24 hours: {kinds.map(([k, n]) => `${k} ${n}`).join(' · ')}</p>}
    </div>
  )
}
