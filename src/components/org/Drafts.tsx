import { useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { errMsg, toast } from '../../ui'
import { optional } from '../../lib/org'
import { when } from './shared'

interface Draft { id: string; author: string; body: string; status: 'draft' | 'pending'; updated_at: string }

/** Drafts and approvals: write now, publish later, or ask someone with publishing access to publish it. */
export function Drafts({ orgId, publisher, onPublished }: { orgId: string; publisher: boolean; onPublished: () => void }) {
  const { uid } = useAuth()
  const [body, setBody] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, submit] = useSubmit()
  const list = useAsync(async () => await optional<Draft[]>(supabase.from('org_drafts').select('id,author,body,status,updated_at').eq('organization_id', orgId).in('status', ['draft', 'pending']).order('updated_at', { ascending: false }).limit(50)), [orgId])
  if (!list.data) return null   // loading, or the database update has not run
  const save = (status: 'draft' | 'pending') => submit(async () => {
    if (!body.trim()) return toast('Write something first')
    const q = editing ? supabase.from('org_drafts').update({ body: body.trim(), status }).eq('id', editing)
      : supabase.from('org_drafts').insert({ organization_id: orgId, author: uid, body: body.trim(), status })
    const { error } = await q
    if (error) return toast(errMsg(error))
    setBody(''); setEditing(null); toast(status === 'pending' ? 'Sent for approval' : 'Draft saved'); list.reload()
  })
  const publish = (id: string) => submit(async () => {
    const { error } = await supabase.rpc('publish_org_draft', { p_draft: id })
    if (error) return toast(errMsg(error))
    toast('Published'); list.reload(); onPublished()
  })
  const remove = (id: string) => submit(async () => { const { error } = await supabase.from('org_drafts').delete().eq('id', id); if (error) toast(errMsg(error)); else list.reload() })
  return (
    <details className="os-drafts" open={!publisher || list.data.some(d => d.status === 'pending') || undefined}>
      <summary>Drafts and approvals{list.data.length > 0 && ` (${list.data.length})`}</summary>
      <label className="sr-only" htmlFor="os-draft">Draft text</label>
      <textarea id="os-draft" className="textarea" rows={3} maxLength={5000} placeholder="Draft a publication" value={body} onChange={e => setBody(e.target.value)} />
      <div className="os-actions">
        <button type="button" className="btn sm" disabled={busy} onClick={() => save('draft')}>Save draft</button>
        {!publisher && <button type="button" className="btn sm primary" disabled={busy} onClick={() => save('pending')}>Send for approval</button>}
      </div>
      <ul className="os-list">{list.data.map(d => (
        <li key={d.id} className="os-enq">
          <p style={{ whiteSpace: 'pre-wrap' }}>{d.body}</p>
          <p className="t-meta">{d.status === 'pending' ? 'Awaiting approval' : 'Draft'} · {when(d.updated_at)}</p>
          <div className="os-actions">
            {publisher && <button type="button" className="btn sm primary" disabled={busy} onClick={() => publish(d.id)}>{d.status === 'pending' ? 'Approve and publish' : 'Publish'}</button>}
            {(d.author === uid || publisher) && <><button type="button" className="btn sm ghost" onClick={() => { setEditing(d.id); setBody(d.body) }}>Edit</button><button type="button" className="btn sm ghost" disabled={busy} onClick={() => remove(d.id)}>Delete</button></>}
          </div>
        </li>))}</ul>
    </details>
  )
}
