import { BackSheet } from './BackSheet'
import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus, Star, Trash2, Upload } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { listAssets, registerAsset } from '../../lib/library'
import { uploadAttachment, uploadToR2, validateMedia } from '../../lib/media'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { KIND_LABEL, LISTING_COLS, can, kindsFor, optional, type Access, type Capability, type Listing, type ListingKind } from '../../lib/org'
import { SlotEditor } from './Slots'
import { NeedsUpdate, Thumb, price } from './shared'

const STATUS: Record<Listing['status'], string> = { draft: 'Draft', pending: 'Awaiting approval', published: 'Live', archived: 'Archived' }

export function Listings({ orgId, access, capabilities }: { orgId: string; access: Access; capabilities: Capability[] | null }) {
  const [params, setParams] = useSearchParams()
  // The Overview's “Add listing” arrives with ?new=1 and opens straight into the editor.
  const [editing, setEditing] = useState<Listing | 'new' | null>(params.has('new') ? 'new' : null)
  const [show, setShow] = useState<'active' | 'archived'>('active')
  const list = useAsync(async () => await optional<Listing[]>(supabase.from('org_listings').select(LISTING_COLS).eq('organization_id', orgId).order('created_at', { ascending: false }).limit(200)), [orgId])
  if (list.loading && !list.data) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data) return <NeedsUpdate />
  const rows = list.data.filter(l => (l.status === 'archived') === (show === 'archived'))
  return (
    <section aria-labelledby="os-li">
      <div className="os-head"><h2 id="os-li" className="t-section">Listings</h2>
        <button type="button" className="btn primary sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden /> Add listing</button></div>
      <div className="os-chips" role="group" aria-label="Which listings">
        <button type="button" className="chip" aria-pressed={show === 'active'} onClick={() => setShow('active')}>Current</button>
        <button type="button" className="chip" aria-pressed={show === 'archived'} onClick={() => setShow('archived')}>Archived</button>
      </div>
      {!rows.length ? <Empty title={show === 'archived' ? 'Nothing archived' : 'Your showcase is empty'}>Add a product, artwork, download, service or reservation. It appears on your public page once published.</Empty> : (
        <ul className="os-grid">
          {rows.map(l => (
            <li key={l.id}><button type="button" className="os-card" onClick={() => setEditing(l)}>
              <Thumb path={l.images[0]} alt="" />
              <span className="os-card-t">{l.featured && <Star size={12} aria-label="Featured" />} {l.title}</span>
              <span className="t-meta">{price(l.price_cents)} · {KIND_LABEL[l.kind]}</span>
              <span className={`os-state ${l.removed_at ? 'bad' : l.status}`}>{l.removed_at ? 'Removed by VYBE' : STATUS[l.status]}{l.stock != null && ` · ${l.stock} in stock`}</span>
            </button></li>))}
        </ul>
      )}
      {editing && <Editor orgId={orgId} access={access} capabilities={capabilities} listing={editing === 'new' ? null : editing} onClose={changed => { setEditing(null); if (params.has('new')) setParams({ tab: 'listings' }, { replace: true }); if (changed) list.reload() }} />}
    </section>
  )
}

function Editor({ orgId, access, capabilities, listing, onClose }: { orgId: string; access: Access; capabilities: Capability[] | null; listing: Listing | null; onClose: (changed?: boolean) => void }) {
  const { uid } = useAuth()
  const kinds = kindsFor(capabilities)
  const [id, setId] = useState(listing?.id ?? null)
  const [kind, setKind] = useState<ListingKind>(listing?.kind ?? kinds[0])
  const [title, setTitle] = useState(listing?.title ?? '')
  const [description, setDescription] = useState(listing?.description ?? '')
  const [rand, setRand] = useState(listing?.price_cents == null ? '' : String(listing.price_cents / 100))
  const [stock, setStock] = useState(listing?.stock == null ? '' : String(listing.stock))
  const [note, setNote] = useState(listing?.delivery_note ?? '')
  const [images, setImages] = useState<string[]>(listing?.images ?? [])
  const [featured, setFeatured] = useState(listing?.featured ?? false)
  const [picking, setPicking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, submit] = useSubmit()
  const pics = useRef<HTMLInputElement>(null)
  const publisher = can(access, 'publish')

  const addPictures = async (files: FileList | null) => {
    if (!files || !uid) return
    setUploading(true); setErr('')
    try {
      for (const f of Array.from(files).slice(0, 8 - images.length)) {
        const c = validateMedia(f)
        if (!c.ok || !f.type.startsWith('image/')) { setErr(`${f.name}: ${c.ok ? 'Choose a picture' : c.error}`); continue }
        const path = await uploadToR2(uid, f)
        // One upload, reused: the same file is listed in the organisation's library.
        await registerAsset({ path, kind: 'image', mime: f.type, bytes: f.size, organization_id: orgId, title: f.name }).catch(() => null)
        setImages(x => [...x, path])
      }
    } catch (e) { setErr(errMsg(e)) } finally { setUploading(false) }
  }

  const save = (status?: Listing['status']) => submit(async () => {
    setErr('')
    if (title.trim().length < 2) return setErr('Give it a title.')
    const cents = rand.trim() === '' ? null : Math.round(Number(rand.replace(',', '.')) * 100)
    if (cents != null && (!Number.isFinite(cents) || (cents !== 0 && (cents < 500 || cents > 10_000_000)))) return setErr('Price: leave empty for “on request”, 0 for free, or R5 to R100 000.')
    const n = stock.trim() === '' ? null : Number(stock)
    if (n != null && (!Number.isInteger(n) || n < 0)) return setErr('Stock must be a whole number.')
    const row = { kind, title: title.trim(), description: description.trim(), price_cents: cents, stock: n, delivery_note: note.trim(), images, featured, ...(status ? { status } : {}) }
    const q = id ? supabase.from('org_listings').update(row).eq('id', id).select('id').single()
      : supabase.from('org_listings').insert({ ...row, organization_id: orgId, created_by: uid }).select('id').single()
    const { data, error } = await q
    if (error) return setErr(errMsg(error))
    setId(data.id as string)
    // A digital item stays open after its first save so its file can be added.
    if (!id && kind === 'digital' && !status) { toast('Saved. Now add the file buyers get.'); return }
    toast(status === 'published' ? 'Published' : status === 'pending' ? 'Sent for approval' : status === 'archived' ? 'Archived' : 'Saved')
    onClose(true)
  })

  if (preview) return (
    <BackSheet key="preview" title="Preview" onClose={() => setPreview(false)}>
      <Thumb path={images[0]} alt="" />
      <h3 className="t-title">{title || 'Untitled'}</h3>
      <p className="os-price">{rand.trim() === '' ? price(null) : price(Math.round(Number(rand.replace(',', '.')) * 100))}</p>
      <p style={{ whiteSpace: 'pre-wrap' }}>{description}</p>
      {note && <p className="t-meta">{note}</p>}
      <button type="button" className="btn" onClick={() => setPreview(false)}>Back to editing</button>
    </BackSheet>
  )
  return (
    <BackSheet key="edit" title={listing ? 'Edit listing' : 'New listing'} onClose={() => onClose(Boolean(id && !listing))}>
      <Field id="li-kind" label="What is it?"><select id="li-kind" className="select" value={kind} onChange={e => setKind(e.target.value as ListingKind)}>
        {[...new Set([...kinds, kind])].map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></Field>
      <Field id="li-title" label="Title"><input id="li-title" className="input" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></Field>
      <Field id="li-desc" label="Description"><textarea id="li-desc" className="textarea" rows={4} value={description} maxLength={3000} onChange={e => setDescription(e.target.value)} /></Field>
      <div className="os-two">
        <Field id="li-price" label="Price (R)" hint="Empty: on request. 0: free."><input id="li-price" className="input" inputMode="decimal" value={rand} onChange={e => setRand(e.target.value)} /></Field>
        {(kind === 'physical' || kind === 'artwork') && <Field id="li-stock" label="Stock" hint="Empty: not limited."><input id="li-stock" className="input" inputMode="numeric" value={stock} onChange={e => setStock(e.target.value)} /></Field>}
      </div>
      <Field id="li-note" label="Delivery or booking note" hint="How and when someone receives it."><input id="li-note" className="input" value={note} maxLength={500} onChange={e => setNote(e.target.value)} /></Field>
      <fieldset className="os-pics"><legend>Pictures</legend>
        <ul>{images.map(p => <li key={p}><Thumb path={p} alt="Listing picture" /><button type="button" aria-label="Remove picture" onClick={() => setImages(x => x.filter(y => y !== p))}><Trash2 size={14} aria-hidden /></button></li>)}</ul>
        {images.length < 8 && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn sm" disabled={uploading} onClick={() => pics.current?.click()}><Upload size={14} aria-hidden /> {uploading ? 'Uploading…' : 'Upload'}</button>
          <button type="button" className="btn sm ghost" aria-expanded={picking} onClick={() => setPicking(!picking)}>From media library</button>
        </div>}
        <input ref={pics} type="file" className="sr-only" aria-label="Upload pictures" accept="image/jpeg,image/png,image/webp,image/gif" multiple onChange={e => { void addPictures(e.target.files); e.target.value = '' }} />
        {picking && <Picker orgId={orgId} chosen={images} onPick={p => setImages(x => (x.includes(p) || x.length >= 8 ? x : [...x, p]))} />}
      </fieldset>
      {kind === 'digital' && (id ? <Files listingId={id} /> : <p className="t-meta">Save as a draft to add the file buyers receive.</p>)}
      {(kind === 'service' || kind === 'reservation') && (id && listing ? <SlotEditor listingId={id} /> : <p className="t-meta">Save it first, then open it to add available times.</p>)}
      <label className="row" style={{ gap: 8, margin: '8px 0' }}><input type="checkbox" checked={featured} onChange={e => setFeatured(e.target.checked)} /> Feature at the top of the page</label>
      {err && <p className="error" role="alert">{err}</p>}
      <div className="os-actions">
        {listing?.status === 'published'
          ? <button type="button" className="btn primary" disabled={busy || uploading} onClick={() => save()}>Save changes</button>
          : <button type="button" className="btn primary" disabled={busy || uploading} onClick={() => save(publisher ? 'published' : 'pending')}>{publisher ? (listing?.status === 'pending' ? 'Approve and publish' : 'Publish') : 'Send for approval'}</button>}
        {listing?.status !== 'published' && <button type="button" className="btn" disabled={busy || uploading} onClick={() => save(listing ? undefined : 'draft')}>Save draft</button>}
        <button type="button" className="btn ghost" onClick={() => setPreview(true)}>Preview</button>
        {listing && listing.status !== 'archived' && <button type="button" className="btn ghost" disabled={busy} onClick={() => save('archived')}>Archive</button>}
        {listing?.status === 'archived' && <button type="button" className="btn ghost" disabled={busy} onClick={() => save('draft')}>Restore to drafts</button>}
      </div>
    </BackSheet>
  )
}

function Picker({ orgId, chosen, onPick }: { orgId: string; chosen: string[]; onPick: (path: string) => void }) {
  const assets = useAsync(async () => (await listAssets(orgId))?.filter(a => a.kind === 'image' && a.status !== 'failed') ?? [], [orgId])
  if (assets.loading) return <Spinner />
  if (!assets.data?.length) return <p className="t-meta">The library has no pictures yet.</p>
  return <ul className="os-picker">{assets.data.filter(a => !chosen.includes(a.path)).map(a => <li key={a.id}><button type="button" aria-label={`Add ${a.title || 'picture'}`} onClick={() => onPick(a.path)}><Thumb path={a.thumb_path ?? a.path} alt="" /></button></li>)}</ul>
}

function Files({ listingId }: { listingId: string }) {
  const { uid } = useAuth()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const files = useAsync(async () => (await optional<{ id: string; name: string }[]>(supabase.from('org_listing_files').select('id,name').eq('listing_id', listingId).order('created_at'))) ?? [], [listingId])
  const add = async (f: File | undefined) => {
    if (!f || !uid) return
    setBusy(true)
    try {
      const up = await uploadAttachment(uid, f)
      const { error } = await supabase.from('org_listing_files').insert({ listing_id: listingId, path: up.path, name: up.name.slice(0, 200), bytes: up.size })
      if (error) throw error
      files.reload()
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const remove = async (id: string) => { const { error } = await supabase.from('org_listing_files').delete().eq('id', id); if (error) toast(errMsg(error)); else files.reload() }
  return (
    <fieldset className="os-pics"><legend>File buyers receive</legend>
      {files.data?.map(f => <p key={f.id} className="row between"><span className="clamp-1">{f.name}</span><button type="button" className="btn sm ghost" onClick={() => void remove(f.id)}>Remove</button></p>)}
      <button type="button" className="btn sm" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} aria-hidden /> {busy ? 'Uploading…' : 'Add file'}</button>
      <input ref={input} type="file" className="sr-only" aria-label="Add the file buyers receive" onChange={e => { void add(e.target.files?.[0]); e.target.value = '' }} />
      <p className="t-meta">Private: only your team and people who have paid for this can download it.</p>
    </fieldset>
  )
}
