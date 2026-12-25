import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trash2, Upload } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { listAssets, registerAsset } from '../../lib/library'
import { uploadMedia, validateMedia } from '../../lib/media'
import { Field, errMsg, toast, useSigned } from '../../ui'
import { optional } from '../../lib/org'
import { BackSheet } from './BackSheet'
import { Thumb, when } from './shared'

export interface Media { path: string; type: 'image' | 'video' }
interface Draft { id: string; author: string; body: string; media: Media[] | null; status: 'draft' | 'pending' | 'scheduled'; publish_at: string | null; publish_error: string | null; updated_at: string }
interface Pub { id: string; body: string; at: string; has_media: boolean; views: number; completes: number; reactions: number; comments: number }

function Video({ path }: { path: string }) {
  const url = useSigned(path)
  return url ? <video className="os-video" src={url} controls playsInline preload="metadata" /> : <p className="t-meta">Video (it may still be processing)</p>
}
const Files = ({ media }: { media: Media[] }) => (
  media[0]?.type === 'video' ? <Video path={media[0].path} />
    : media.length ? <ul className="os-highlight" aria-label="Pictures">{media.map((m, n) => <li key={m.path}><Thumb path={m.path} alt={`Picture ${n + 1}`} /></li>)}</ul> : null
)

async function share(id: string) {
  const url = `${location.origin}/app/posts/${id}`
  try {
    if (navigator.share) await navigator.share({ url })
    else { await navigator.clipboard.writeText(url); toast('Link copied') }
  } catch { /* the share sheet was closed */ }
}

/** One publishing flow: draft, preview, approve or schedule, publish, share, then see how it did. */
export function Drafts({ orgId, publisher, onPublished }: { orgId: string; publisher: boolean; onPublished: () => void }) {
  const { uid } = useAuth()
  const [body, setBody] = useState('')
  const [media, setMedia] = useState<Media[]>([])
  const [editing, setEditing] = useState<Draft | null>(null)
  const [preview, setPreview] = useState<{ body: string; media: Media[] } | null>(null)
  const [timing, setTiming] = useState<Draft | null>(null)
  const [at, setAt] = useState('')
  const [picking, setPicking] = useState(false)
  const [progress, setProgress] = useState('')
  const [busy, submit] = useSubmit()
  const input = useRef<HTMLInputElement>(null)
  const list = useAsync(async () => {
    await supabase.rpc('publish_due_org_drafts', { p_org: orgId }).then(() => {}, () => {})   // anything due goes out now, not at the next 5 minutes
    return await optional<Draft[]>(supabase.from('org_drafts').select('id,author,body,media,status,publish_at,publish_error,updated_at').eq('organization_id', orgId).in('status', ['draft', 'pending', 'scheduled']).order('updated_at', { ascending: false }).limit(50))
  }, [orgId])
  const pubs = useAsync(async () => (await optional<Pub[]>(supabase.rpc('org_publications', { p_org: orgId })).catch(() => null)) ?? [], [orgId, list.data?.length])
  if (!list.data) return null   // loading, or the database update has not run
  // Files stay the writer's: someone reviewing another person's draft edits the words only.
  const mine = !editing || editing.author === uid

  const reset = () => { setBody(''); setMedia([]); setEditing(null); setPicking(false) }
  const add = (m: Media) => setMedia(x => (m.type === 'video' ? [m] : x.some(y => y.path === m.path) ? x : [...x.filter(y => y.type === 'image'), m].slice(0, 10)))
  const upload = async (files: FileList | null) => {
    if (!files || !uid) return
    try {
      for (const f of Array.from(files).slice(0, 10)) {
        const c = validateMedia(f)
        if (!c.ok) { toast(`${f.name}: ${c.error}`); continue }
        setProgress('Uploading…')
        const up = await uploadMedia(uid, f, { onProgress: (s, t) => setProgress(`Uploading ${Math.round((s / t) * 100)}%`) })
        await registerAsset({ path: up.path, kind: up.type, mime: f.type, bytes: f.size, organization_id: orgId, title: f.name }).catch(() => null)
        add({ path: up.path, type: up.type })
      }
    } catch (e) { toast(errMsg(e)) } finally { setProgress('') }
  }
  const save = (status: 'draft' | 'pending') => submit(async () => {
    if (!body.trim() && !media.length) return toast('Write something or add a photo first')
    const q = editing ? supabase.from('org_drafts').update({ body: body.trim(), media, status: editing.status === 'scheduled' ? 'scheduled' as const : status }).eq('id', editing.id)
      : supabase.from('org_drafts').insert({ organization_id: orgId, author: uid, body: body.trim(), media, status })
    const { error } = await q
    if (error) return toast(errMsg(error))
    toast(status === 'pending' ? 'Sent for approval' : 'Draft saved'); reset(); list.reload()
  })
  const rpc = (fn: string, args: Record<string, unknown>, done: string, after?: () => void) => submit(async () => {
    const { error } = await supabase.rpc(fn, args)
    if (error) return toast(errMsg(error))
    toast(done); setTiming(null); list.reload(); after?.()
  })
  const remove = (id: string) => submit(async () => { const { error } = await supabase.from('org_drafts').delete().eq('id', id); if (error) toast(errMsg(error)); else list.reload() })

  return (
    <>
      <details className="os-drafts" open={!publisher || list.data.some(d => d.status !== 'draft') || undefined}>
        <summary>Drafts and approvals{list.data.length > 0 && ` (${list.data.length})`}</summary>
        <label className="sr-only" htmlFor="os-draft">Draft text</label>
        <textarea id="os-draft" className="textarea" rows={3} maxLength={5000} placeholder="Draft a publication" value={body} onChange={e => setBody(e.target.value)} />
        {media.length > 0 && <ul className="os-picker" aria-label="Attached">{media.map((m, n) => <li key={m.path}>
          {m.type === 'video' ? <span className="t-meta">Video attached</span> : <Thumb path={m.path} alt={`Attached picture ${n + 1}`} />}
          {mine && <button type="button" className="btn sm ghost" aria-label={`Remove attachment ${n + 1}`} onClick={() => setMedia(x => x.filter(y => y.path !== m.path))}><Trash2 size={14} aria-hidden /></button>}
        </li>)}</ul>}
        {mine && <div className="os-actions">
          <button type="button" className="btn sm ghost" disabled={Boolean(progress)} onClick={() => input.current?.click()}><Upload size={14} aria-hidden /> {progress || 'Photo or video'}</button>
          <button type="button" className="btn sm ghost" aria-expanded={picking} onClick={() => setPicking(!picking)}>From media library</button>
          <input ref={input} type="file" className="sr-only" aria-label="Attach photos or a video" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" multiple onChange={e => { void upload(e.target.files); e.target.value = '' }} />
        </div>}
        {picking && mine && <Library orgId={orgId} uid={uid!} chosen={media} onPick={add} />}
        <div className="os-actions">
          <button type="button" className="btn sm" disabled={busy || Boolean(progress)} onClick={() => save('draft')}>Save draft</button>
          {!publisher && <button type="button" className="btn sm primary" disabled={busy || Boolean(progress)} onClick={() => save('pending')}>Send for approval</button>}
          {(body.trim() || media.length > 0) && <button type="button" className="btn sm ghost" onClick={() => setPreview({ body: body.trim(), media })}>Preview</button>}
          {editing && <button type="button" className="btn sm ghost" onClick={reset}>Cancel editing</button>}
        </div>
        <ul className="os-list">{list.data.map(d => (
          <li key={d.id} className="os-enq">
            {d.body && <p style={{ whiteSpace: 'pre-wrap' }}>{d.body}</p>}
            <p className="t-meta">{d.status === 'scheduled' && d.publish_at ? `Scheduled for ${when(d.publish_at)}` : d.status === 'pending' ? 'Awaiting approval' : 'Draft'}
              {d.media && d.media.length > 0 && ` · ${d.media[0].type === 'video' ? 'video' : `${d.media.length} photo${d.media.length > 1 ? 's' : ''}`}`} · {when(d.updated_at)}</p>
            {d.publish_error && <p className="error" role="alert">Did not publish: {d.publish_error}</p>}
            <div className="os-actions">
              <button type="button" className="btn sm ghost" onClick={() => setPreview({ body: d.body, media: d.media ?? [] })}>Preview</button>
              {publisher && <button type="button" className="btn sm primary" disabled={busy} onClick={() => rpc('publish_org_draft', { p_draft: d.id }, 'Published', onPublished)}>{d.status === 'pending' ? 'Approve and publish' : d.status === 'scheduled' ? 'Publish now' : 'Publish'}</button>}
              {publisher && <button type="button" className="btn sm ghost" onClick={() => { setTiming(d); setAt('') }}>{d.status === 'scheduled' ? 'Change time' : 'Schedule'}</button>}
              {(publisher || (d.author === uid && d.status !== 'scheduled')) && <>
                <button type="button" className="btn sm ghost" onClick={() => { setEditing(d); setBody(d.body); setMedia(d.media ?? []) }}>Edit</button>
                <button type="button" className="btn sm ghost" disabled={busy} onClick={() => remove(d.id)}>Delete</button></>}
            </div>
          </li>))}</ul>
      </details>
      {(pubs.data?.length ?? 0) > 0 && <details className="os-drafts">
        <summary>How publications did</summary>
        <ul className="os-list">{pubs.data!.map(p => <li key={p.id} className="os-enq">
          <p className="clamp-2"><Link to={`/app/posts/${p.id}`}>{p.body || (p.has_media ? 'Photo or video' : 'Publication')}</Link></p>
          <p className="t-meta">{when(p.at)} · {p.views} {p.views === 1 ? 'view' : 'views'}{p.completes > 0 && ` · ${p.completes} watched through`} · {p.reactions} reactions · {p.comments} comments</p>
          <div className="os-actions"><button type="button" className="btn sm ghost" onClick={() => void share(p.id)}>Share link</button><button type="button" className="btn sm ghost" onClick={async () => {
            const { error } = await supabase.rpc('post_archive', { p_post: p.id, p_on: true })
            if (error) return toast(errMsg(error))
            toast('Archived. Restore it from your Profile settings › Manage posts'); pubs.reload()
          }}>Archive</button></div>
        </li>)}</ul>
        <p className="t-meta">The latest 20. A view counts once per person per day.</p>
      </details>}
      {preview && <BackSheet key="preview" title="Preview" onClose={() => setPreview(null)}>
        <Files media={preview.media} />
        {preview.body && <p style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{preview.body}</p>}
        <p className="t-meta">This is what followers will see, under your page’s name.</p>
        <button type="button" className="btn" onClick={() => setPreview(null)}>Back</button>
      </BackSheet>}
      {timing && <BackSheet key="timing" title="Schedule" onClose={() => setTiming(null)}>
        <Field id="os-at" label="Publish on" hint="It goes out within five minutes of this time."><input id="os-at" className="input" type="datetime-local" value={at} onChange={e => setAt(e.target.value)} /></Field>
        <div className="os-actions">
          <button type="button" className="btn primary" disabled={busy || !at} onClick={() => rpc('schedule_org_draft', { p_draft: timing.id, p_at: new Date(at).toISOString() }, 'Scheduled')}>Schedule</button>
          {timing.status === 'scheduled' && <button type="button" className="btn ghost" disabled={busy} onClick={() => rpc('schedule_org_draft', { p_draft: timing.id, p_at: null }, 'Back to drafts')}>Cancel schedule</button>}
        </div>
      </BackSheet>}
    </>
  )
}

function Library({ orgId, uid, chosen, onPick }: { orgId: string; uid: string; chosen: Media[]; onPick: (m: Media) => void }) {
  const d = useAsync(async () => (await listAssets(orgId))?.filter(a => a.owner === uid && a.status !== 'failed') ?? [], [orgId, uid])
  const rows = (d.data ?? []).filter(a => !chosen.some(m => m.path === a.path))
  if (d.loading) return <p className="t-meta">Loading…</p>
  if (!rows.length) return <p className="t-meta">No other uploads of yours in the library.</p>
  return <ul className="os-picker">{rows.map(a => <li key={a.id}><button type="button" aria-label={`Attach ${a.title || a.kind}`} onClick={() => onPick({ path: a.path, type: a.kind })}>
    {a.kind === 'video' ? <span className="t-meta">▶ {a.title || 'Video'}</span> : <Thumb path={a.path} alt="" />}</button></li>)}</ul>
}
