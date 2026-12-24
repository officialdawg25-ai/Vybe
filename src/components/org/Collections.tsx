import { BackSheet } from './BackSheet'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { LISTING_COLS, optional, type Collection, type Listing } from '../../lib/org'
import { NeedsUpdate, Thumb, price } from './shared'

export function Collections({ orgId }: { orgId: string }) {
  const [editing, setEditing] = useState<Collection | 'new' | null>(null)
  const data = useAsync(async () => {
    const cols = await optional<Collection[]>(supabase.from('org_collections').select('id,title,description,status,org_collection_items(listing_id,position)').eq('organization_id', orgId).order('created_at', { ascending: false }))
    if (!cols) return null
    const listings = (await optional<Listing[]>(supabase.from('org_listings').select(LISTING_COLS).eq('organization_id', orgId).neq('status', 'archived'))) ?? []
    return { cols, listings }
  }, [orgId])
  if (data.loading && !data.data) return <Spinner />
  if (data.error) return <ErrorState message={data.error} onRetry={data.reload} />
  if (!data.data) return <NeedsUpdate />
  const { cols, listings } = data.data
  return (
    <section aria-labelledby="os-co">
      <div className="os-head"><h2 id="os-co" className="t-section">Collections</h2><button type="button" className="btn primary sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden /> New collection</button></div>
      {!cols.length ? <Empty title="No collections yet">Group listings into a drop, a series or a bundle people can browse together.</Empty> : (
        <ul className="os-list">{cols.map(c => (
          <li key={c.id}><button type="button" className="os-row" onClick={() => setEditing(c)}>
            <span className="grow"><b>{c.title}</b><span className="t-meta">{c.org_collection_items?.length ?? 0} listings</span></span>
            <span className={`os-state ${c.status}`}>{c.status === 'published' ? 'Live' : c.status === 'draft' ? 'Draft' : 'Archived'}</span>
          </button></li>))}</ul>
      )}
      {editing && <Editor orgId={orgId} listings={listings} collection={editing === 'new' ? null : editing} onClose={changed => { setEditing(null); if (changed) data.reload() }} />}
    </section>
  )
}

function Editor({ orgId, listings, collection, onClose }: { orgId: string; listings: Listing[]; collection: Collection | null; onClose: (changed?: boolean) => void }) {
  const [title, setTitle] = useState(collection?.title ?? '')
  const [description, setDescription] = useState(collection?.description ?? '')
  const [picked, setPicked] = useState<string[]>(() => [...(collection?.org_collection_items ?? [])].sort((a, b) => a.position - b.position).map(i => i.listing_id))
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const save = (status: Collection['status']) => submit(async () => {
    setErr('')
    if (title.trim().length < 2) return setErr('Give it a title.')
    const row = { title: title.trim(), description: description.trim(), status }
    const r = collection ? await supabase.from('org_collections').update(row).eq('id', collection.id).select('id').single()
      : await supabase.from('org_collections').insert({ ...row, organization_id: orgId }).select('id').single()
    if (r.error) return setErr(errMsg(r.error))
    const id = r.data.id as string
    const del = await supabase.from('org_collection_items').delete().eq('collection_id', id)
    if (del.error) return setErr(errMsg(del.error))
    if (picked.length) { const ins = await supabase.from('org_collection_items').insert(picked.map((listing_id, position) => ({ collection_id: id, listing_id, position }))); if (ins.error) return setErr(errMsg(ins.error)) }
    toast(status === 'published' ? 'Collection is live' : 'Saved'); onClose(true)
  })
  return (
    <BackSheet title={collection ? 'Edit collection' : 'New collection'} onClose={() => onClose()}>
      <Field id="co-t" label="Title"><input id="co-t" className="input" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} /></Field>
      <Field id="co-d" label="Description"><textarea id="co-d" className="textarea" value={description} maxLength={500} onChange={e => setDescription(e.target.value)} /></Field>
      <fieldset className="os-pics"><legend>Listings in it</legend>
        {!listings.length ? <p className="t-meta">Add listings first.</p> : listings.map(l => (
          <label key={l.id} className="os-row"><input type="checkbox" checked={picked.includes(l.id)} onChange={e => setPicked(x => (e.target.checked ? [...x, l.id] : x.filter(y => y !== l.id)))} />
            <Thumb path={l.images[0]} alt="" /><span className="grow"><b>{l.title}</b><span className="t-meta">{price(l.price_cents)}{l.status !== 'published' && ' · not live yet'}</span></span></label>))}
      </fieldset>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="os-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={() => save('published')}>Publish</button>
        <button type="button" className="btn" disabled={busy} onClick={() => save('draft')}>Save draft</button>
        {collection && <button type="button" className="btn ghost" disabled={busy} onClick={() => save('archived')}>Archive</button>}
      </div>
    </BackSheet>
  )
}
