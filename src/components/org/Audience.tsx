import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { optional, profilesById, type Enquiry } from '../../lib/org'
import { NeedsUpdate, when } from './shared'

/** Followers (public follows) and, for the commerce team, the people who have ordered. */
export function People({ orgId, showCustomers }: { orgId: string; showCustomers: boolean }) {
  const d = useAsync(async () => {
    const { data, error, count } = await supabase.from('follows').select('follower,created_at', { count: 'exact' }).eq('target_type', 'organization').eq('target_id', orgId).order('created_at', { ascending: false }).limit(50)
    if (error) throw new Error(error.message)
    const orders = showCustomers ? (await optional<{ buyer: string }[]>(supabase.from('shop_orders').select('buyer').eq('organization_id', orgId).eq('status', 'paid').limit(500))) ?? [] : []
    const bought = new Map<string, number>()
    for (const o of orders) bought.set(o.buyer, (bought.get(o.buyer) ?? 0) + 1)
    const followers = (data ?? []).map(f => f.follower as string)
    return { followers, total: count ?? followers.length, bought, people: await profilesById([...followers, ...bought.keys()]) }
  }, [orgId, showCustomers])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { followers, total, bought, people } = d.data!
  const row = (id: string, meta?: string) => { const p = people.get(id); if (!p) return null
    return <li key={id}><Link className="os-row" to={`/app/u/${p.username}`}><Avatar size="sm" path={p.avatar_path} name={p.display_name || p.username} /><span className="grow"><b>{p.display_name || p.username}</b><span className="t-meta">{meta ?? `@${p.username}`}</span></span></Link></li> }
  return (
    <section aria-label="People">
      {bought.size > 0 && <><div className="os-head"><h2 className="t-section">Customers</h2></div>
        <ul className="os-list">{[...bought].sort((a, b) => b[1] - a[1]).map(([id, n]) => row(id, `${n} ${n === 1 ? 'order' : 'orders'}`))}</ul></>}
      <div className="os-head"><h2 className="t-section">Followers</h2><span className="t-meta">{total.toLocaleString()}</span></div>
      {!followers.length ? <Empty title="No followers yet">People who follow your page show here.</Empty> : <ul className="os-list">{followers.map(id => row(id))}</ul>}
    </section>
  )
}

export function Enquiries({ orgId }: { orgId: string }) {
  const d = useAsync(async () => {
    const rows = await optional<(Enquiry & { org_listings: { title: string } | null })[]>(supabase.from('org_enquiries').select('id,organization_id,listing_id,from_user,message,preferred_at,status,reply,created_at,org_listings(title)').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(100))
    if (!rows) return null
    return { rows, people: await profilesById(rows.map(r => r.from_user)) }
  }, [orgId])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <NeedsUpdate />
  return (
    <section aria-labelledby="os-en">
      <div className="os-head"><h2 id="os-en" className="t-section">Enquiries and requests</h2></div>
      {!d.data.rows.length ? <Empty title="No enquiries yet">Questions, commissions and reservation requests from your public page arrive here.</Empty>
        : <ul className="os-list">{d.data.rows.map(e => <Item key={e.id} e={e} who={d.data!.people.get(e.from_user)?.username ?? 'someone'} onDone={d.reload} />)}</ul>}
    </section>
  )
}

function Item({ e, who, onDone }: { e: Enquiry & { org_listings: { title: string } | null }; who: string; onDone: () => void }) {
  const [reply, setReply] = useState('')
  const [busy, submit] = useSubmit()
  const send = (status: Enquiry['status']) => submit(async () => {
    if (status === 'answered' && !reply.trim()) return toast('Write a reply first')
    const { error } = await supabase.rpc('answer_enquiry', { p_id: e.id, p_reply: reply, p_status: status })
    if (error) return toast(errMsg(error))
    setReply(''); toast('Sent'); onDone()
  })
  return (
    <li className="os-enq">
      <p className="t-meta"><Link to={`/app/u/${who}`}>@{who}</Link> · {when(e.created_at)}{e.org_listings && ` · ${e.org_listings.title}`}</p>
      <p style={{ whiteSpace: 'pre-wrap' }}>{e.message}</p>
      {e.preferred_at && <p className="t-meta">Asked for {when(e.preferred_at)}</p>}
      {e.reply && <p className="os-reply">{e.reply}</p>}
      <span className={`os-state ${e.status === 'open' ? 'pending' : e.status === 'declined' ? 'bad' : 'published'}`}>{e.status === 'open' ? 'Waiting for you' : e.status}</span>
      {e.status !== 'closed' && <>
        <Field id={`r-${e.id}`} label="Reply"><textarea id={`r-${e.id}`} className="textarea" rows={2} maxLength={1000} value={reply} onChange={x => setReply(x.target.value)} /></Field>
        <div className="os-actions">
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => send('answered')}>Send reply</button>
          {e.preferred_at && <><button type="button" className="btn sm" disabled={busy} onClick={() => send('confirmed')}>Confirm time</button><button type="button" className="btn sm ghost" disabled={busy} onClick={() => send('declined')}>Decline</button></>}
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => send('closed')}>Close</button>
        </div>
      </>}
    </li>
  )
}
