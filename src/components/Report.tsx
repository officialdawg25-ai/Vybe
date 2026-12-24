import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { Field, Sheet, errMsg, toast } from '../ui'
import { useSubmit } from '../lib/hooks'
import { useAuth } from '../auth/AuthProvider'
import { Link } from 'react-router-dom'

/** Categories from the Community Guidelines; the chosen one leads the report so moderators can sort quickly. */
const KINDS: [string, string][] = [['spam', 'Spam or scam'], ['harassment', 'Bullying or harassment'], ['hate', 'Hate'], ['violence', 'Violence or threats'], ['sexual', 'Sexual content'], ['child_safety', 'A child may be at risk'], ['self_harm', 'Self-harm'], ['impersonation', 'Pretending to be someone'], ['other', 'Something else']]

export type ReportTarget = { type: 'profile' | 'post' | 'comment' | 'message' | 'community' | 'event' | 'stream' | 'opportunity' | 'recap' | 'recap_asset' | 'listing'; id: string }

export function ReportSheet({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const { uid } = useAuth()
  const [reason, setReason] = useState('')
  const [kind, setKind] = useState('')
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const label = KINDS.find(k => k[0] === kind)?.[1]
  const full = (label ? `${label}${reason.trim() ? ': ' + reason.trim() : ''}` : reason.trim()).slice(0, 1000)
  const send = () => submit(async () => {
    const { error } = await supabase.from('reports').insert({ reporter: uid, entity_type: target.type, entity_id: target.id, reason: full })
    if (error) return setErr(error.code === '23505' ? 'You have already reported this.' : errMsg(error))
    toast('Report submitted. Thank you.')
    onClose()
  })
  return (
    <Sheet title={`Report ${target.type}`} onClose={onClose}>
      <div className="report-kinds" role="group" aria-label="What kind of problem?">
        {KINDS.map(([k, l]) => <button key={k} type="button" className={`chip${kind === k ? ' on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(x => (x === k ? '' : k))}>{l}</button>)}
      </div>
      {kind === 'child_safety' && <p className="notice" style={{ margin: '8px 0' }}>If a child is in danger right now, call SAPS on 10111 (or 112 from a mobile), or Childline on 116.</p>}
      <Field id="reason" label={kind ? 'Anything else we should know? (optional)' : "What's wrong?"} hint="A person reviews reports. The person won't be told who reported them.">
        <textarea id="reason" className="textarea" value={reason} onChange={e => setReason(e.target.value)} maxLength={1000} />
      </Field>
      <p className="t-meta" style={{ marginTop: 6 }}><Link to="/guidelines" target="_blank" rel="noreferrer">Community Guidelines</Link></p>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || full.length < 3} onClick={send}>Submit report</button>
      </div>
    </Sheet>
  )
}
