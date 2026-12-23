import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowUp, ChevronLeft, Eye, FileText, FolderPlus, Images, Link2, Pencil, Plus, Share2, Star, Trash2, Upload } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import { uploadMedia, validateMedia } from '../../lib/media'
import { VISIBILITY, addPortfolio, httpsUrl, listPortfolio, myRecentPosts, postIdFrom, removePortfolio, updatePortfolio, type Discipline, type PortfolioItem, type Visibility } from '../../lib/creator'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { AssistDraft } from '../AssistDraft'
import { PortfolioThumb } from '../CreatorWork'
import { ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../../ui'
import { Empty, Stats, shareLink } from './parts'

export const KIND_LABEL: Record<PortfolioItem['kind'], string> = { image: 'Photo', video: 'Video', post: 'Post', link: 'Link' }

export function Portfolio({ all }: { all: Discipline[] }) {
  const { uid, profile } = useAuth()
  const items = useAsync(() => listPortfolio(uid!), [uid])
  const [sheet, setSheet] = useState<null | 'new' | PortfolioItem>(null)
  const [filter, setFilter] = useState('')
  const [busy, submit] = useSubmit()
  const list = useMemo(() => items.data ?? [], [items.data])
  if (items.loading && !items.data) return <Spinner />
  if (items.error) return <ErrorState message={items.error} onRetry={items.reload} />
  const label = (s: string | null) => all.find(d => d.slug === s)?.label
  const used = [...new Set(list.map(i => i.discipline).filter(Boolean))] as string[]
  const shown = filter ? list.filter(i => i.discipline === filter) : list
  const move = (it: PortfolioItem, by: -1 | 1) => submit(async () => {
    const i = list.findIndex(x => x.id === it.id), j = i + by
    if (j < 0 || j >= list.length) return
    try { await Promise.all(list.map((x, n) => { const s = n === i ? j : n === j ? i : n; return x.sort === s ? null : updatePortfolio(x.id, { sort: s }) })); items.reload() } catch (e) { toast(errMsg(e)) }
  })
  const feature = (it: PortfolioItem) => submit(async () => { try { await updatePortfolio(it.id, { featured: !it.featured }); items.reload() } catch (e) { toast(errMsg(e)) } })
  const del = (it: PortfolioItem) => submit(async () => {
    if (!window.confirm(`Remove “${it.title}” from your portfolio? The original upload or post stays.`)) return
    try { await removePortfolio(it.id); items.reload() } catch (e) { toast(errMsg(e)) }
  })
  const url = `${PUBLIC_ORIGIN}/app/u/${profile?.username}?tab=work`

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-bar">
        <p className="t-support grow">Your best work, presented like a professional portfolio on your creator page.</p>
        <button className="btn primary" onClick={() => setSheet('new')}><Plus size={16} aria-hidden /> Add to portfolio</button>
        <Link className="btn" to={`/app/u/${profile?.username}?tab=work`}><Eye size={16} aria-hidden /> View as visitor</Link>
        <button className="btn" onClick={() => void shareLink(`${profile?.display_name}’s portfolio`, url)}><Share2 size={16} aria-hidden /> Share</button>
      </div>
      {list.length > 0 && <Stats items={[
        { label: 'Pieces', value: list.length }, { label: 'Featured', value: list.filter(i => i.featured).length },
        { label: 'Public', value: list.filter(i => i.visibility === 'public').length }, { label: 'Disciplines', value: used.length },
      ]} />}
      {used.length > 1 && (
        <div className="chips" role="group" aria-label="Filter by discipline">
          <button type="button" className={`chip${filter ? '' : ' on'}`} aria-pressed={!filter} onClick={() => setFilter('')}>All</button>
          {used.map(s => <button key={s} type="button" className={`chip${filter === s ? ' on' : ''}`} aria-pressed={filter === s} onClick={() => setFilter(s)}>{label(s)}</button>)}
        </div>
      )}
      {list.length === 0 ? (
        <Empty icon={FolderPlus} title="Your portfolio is empty" action={<button className="btn primary sm" onClick={() => setSheet('new')}>Add your first piece</button>}>
          Show bookers and collaborators what you can do: photos and videos of your work, your VYBE posts, or links to releases, articles and sites.
        </Empty>
      ) : (
        <ul className="hq-portfolio">
          {shown.map(it => {
            const i = list.indexOf(it)
            return (
              <li key={it.id} className="card hq-item">
                <div className="hq-item-media">
                  <PortfolioThumb it={it} />
                  <button type="button" className={`hq-star${it.featured ? ' on' : ''}`} aria-pressed={Boolean(it.featured)} aria-label={`Feature ${it.title}`} disabled={busy} onClick={() => feature(it)}><Star size={16} aria-hidden /></button>
                </div>
                <div className="stack" style={{ gap: 4, padding: 12 }}>
                  <span className="t-name clamp-1">{it.title}</span>
                  <span className="t-meta clamp-1">{[it.role, it.client, it.year].filter(Boolean).join(' · ') || label(it.discipline) || KIND_LABEL[it.kind]}</span>
                  <span className="t-meta">{VISIBILITY.find(v => v[0] === it.visibility)?.[1]}</span>
                  <div className="row hq-item-tools">
                    <button className="icon-btn" aria-label={`Edit ${it.title}`} onClick={() => setSheet(it)}><Pencil size={16} /></button>
                    <button className="icon-btn" aria-label={`Move ${it.title} earlier`} disabled={busy || i === 0} onClick={() => move(it, -1)}><ArrowUp size={16} /></button>
                    <button className="icon-btn" aria-label={`Move ${it.title} later`} disabled={busy || i === list.length - 1} onClick={() => move(it, 1)}><ArrowDown size={16} /></button>
                    <button className="icon-btn" aria-label={`Remove ${it.title}`} disabled={busy} onClick={() => del(it)}><Trash2 size={16} /></button>
                  </div>
                </div>
              </li>)
          })}
        </ul>
      )}
      {sheet && <Editor all={all} item={sheet === 'new' ? null : sheet} sort={list.length} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); items.reload() }} />}
    </div>
  )
}

type Source = 'media' | 'post' | 'link'
const SOURCES: { id: Source; icon: typeof Images; label: string; sub: string }[] = [
  { id: 'media', icon: Images, label: 'Photo or video', sub: 'A shoot, performance, design or behind the scenes' },
  { id: 'post', icon: FileText, label: 'One of my posts', sub: 'Work you already shared on VYBE' },
  { id: 'link', icon: Link2, label: 'Link', sub: 'A release, article, website or showreel' },
]

/** Add or edit one piece: first what it is, then the story that makes it mean something to a client. */
function Editor({ all, item, sort, onClose, onSaved }: { all: Discipline[]; item: PortfolioItem | null; sort: number; onClose: () => void; onSaved: () => void }) {
  const { uid } = useAuth()
  const [source, setSource] = useState<Source | null>(item ? (item.kind === 'image' || item.kind === 'video' ? 'media' : item.kind) : null)
  const [f, setF] = useState({
    title: item?.title ?? '', description: item?.description ?? '', discipline: item?.discipline ?? '', visibility: (item?.visibility ?? 'public') as Visibility,
    role: item?.role ?? '', client: item?.client ?? '', year: item?.year ? String(item.year) : '', tags: (item?.tags ?? []).join(', '), featured: item?.featured ?? false,
  })
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState('')
  const [postRef, setPostRef] = useState('')
  const [url, setUrl] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [busy, submit] = useSubmit()
  const posts = useAsync(() => (source === 'post' && !item ? myRecentPosts(uid!) : Promise.resolve([])), [source, uid])
  const set = (p: Partial<typeof f>) => setF(v => ({ ...v, ...p }))
  useEffect(() => {
    if (!file) return setPreview('')
    const u = URL.createObjectURL(file); setPreview(u)
    return () => URL.revokeObjectURL(u)
  }, [file])

  const save = () => submit(async () => {
    if (!f.title.trim()) return toast('Give it a title')
    const year = f.year ? Number(f.year) : null
    if (year !== null && (year < 1900 || year > 2100)) return toast('Year looks wrong')
    const tags = [...new Set(f.tags.split(',').map(t => t.trim()).filter(Boolean))].slice(0, 8).map(t => t.slice(0, 24))
    const details = { role: f.role.trim(), client: f.client.trim(), year, tags, featured: f.featured }
    const base = { title: f.title, description: f.description, discipline: f.discipline || null, visibility: f.visibility }
    try {
      if (item) {
        const changed = Object.fromEntries(Object.entries(details).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((item as unknown as Record<string, unknown>)[k] ?? (k === 'tags' ? [] : k === 'year' ? null : k === 'featured' ? false : ''))))
        await updatePortfolio(item.id, { ...base, title: f.title.trim(), ...changed })
      } else if (source === 'media') {
        if (!file) return toast('Choose a photo or video')
        const check = validateMedia(file); if (!check.ok) return toast(check.error)
        setProgress(0)
        const r = await uploadMedia(uid!, file, { onProgress: (s, t) => setProgress(Math.round((s / t) * 100)) })
        await addPortfolio(uid!, { ...base, ...details, kind: r.type, media_path: r.path }, sort)
      } else if (source === 'post') {
        const id = postIdFrom(postRef); if (!id) return toast('Choose one of your posts')
        await addPortfolio(uid!, { ...base, ...details, kind: 'post', post_id: id }, sort)
      } else {
        const u = httpsUrl(url); if (!u) return toast('Use a full https:// link')
        await addPortfolio(uid!, { ...base, ...details, kind: 'link', url: u }, sort)
      }
      toast(item ? 'Saved' : 'Added to your portfolio'); onSaved()
    } catch (e) { toast(/portfolio_(items_media_path|media_kind)/.test(errMsg(e)) ? 'Uploading to your portfolio needs database update 119.' : errMsg(e)) } finally { setProgress(null) }
  })

  return (
    <Sheet title={item ? 'Edit piece' : 'Add to portfolio'} onClose={busy ? () => {} : onClose}>
      {!source ? (
        <div className="stack" style={{ gap: 8 }}>
          <p className="t-meta">What are you adding?</p>
          {SOURCES.map(s => <button key={s.id} type="button" className="hq-pick" onClick={() => setSource(s.id)}><span className="hq-tile-i" aria-hidden><s.icon size={20} /></span><span><b>{s.label}</b><small>{s.sub}</small></span></button>)}
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          {!item && <button type="button" className="linklike hq-back" onClick={() => setSource(null)}><ChevronLeft size={16} aria-hidden /> Change type</button>}
          {!item && source === 'media' && (
            <label className="hq-drop">
              {preview ? (file?.type.startsWith('video/') ? <video src={preview} muted playsInline controls /> : <img src={preview} alt="Chosen file" />) : <><Upload size={22} aria-hidden /><b>Choose a photo or video</b><small>JPG, PNG, WebP, MP4, WebM or MOV</small></>}
              <input id="pf-file" type="file" aria-label="Photo or video" accept="image/*,video/mp4,video/webm,video/quicktime" onChange={e => setFile(e.target.files?.[0] ?? null)} />
            </label>
          )}
          {!item && source === 'post' && (posts.loading ? <Spinner /> : (posts.data?.length ?? 0) === 0 ? <p className="t-meta">You haven’t posted anything yet.</p> : (
            <Field id="pf-post" label="Post"><select id="pf-post" className="input" value={postRef} onChange={e => { setPostRef(e.target.value); const p = posts.data!.find(x => x.id === e.target.value); if (p && !f.title) set({ title: p.body.slice(0, 80) || 'Post' }) }}>
              <option value="">Choose…</option>
              {posts.data!.map(p => <option key={p.id} value={p.id}>{new Date(p.created_at).toLocaleDateString()} · {(p.body || (p.media_path ? 'Photo/video' : 'Post')).slice(0, 60)}</option>)}
            </select></Field>))}
          {!item && source === 'link' && <Field id="pf-url" label="Link" hint="https:// only"><input id="pf-url" className="input" inputMode="url" placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} /></Field>}
          <Field id="pf-title" label="Title"><input id="pf-title" className="input" maxLength={120} value={f.title} onChange={e => set({ title: e.target.value })} placeholder="e.g. Summer campaign for Studio 45" /></Field>
          <Field id="pf-desc" label="The story" hint="The brief, what you did and how it turned out"><textarea id="pf-desc" className="input" rows={4} maxLength={1000} value={f.description} onChange={e => set({ description: e.target.value })} /></Field>
          <div className="wh-row"><AssistDraft task="artist_release" label="Help me write it" title="Project notes" notes notesLabel="Your notes"
            notesHint="What it was, what you did, who it was for. Only what you write here is used." useLabel="Use as the story" onUse={t => set({ description: t.slice(0, 1000) })} /></div>
          <div className="hq-two">
            <Field id="pf-role" label="Your role"><input id="pf-role" className="input" maxLength={80} value={f.role} onChange={e => set({ role: e.target.value })} placeholder="e.g. Director" /></Field>
            <Field id="pf-client" label="For (client or project)"><input id="pf-client" className="input" maxLength={120} value={f.client} onChange={e => set({ client: e.target.value })} /></Field>
            <Field id="pf-year" label="Year"><input id="pf-year" className="input" inputMode="numeric" maxLength={4} value={f.year} onChange={e => set({ year: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field id="pf-disc" label="Discipline"><select id="pf-disc" className="input" value={f.discipline} onChange={e => set({ discipline: e.target.value })}><option value="">Not set</option>{all.map(d => <option key={d.slug} value={d.slug}>{d.label}</option>)}</select></Field>
          </div>
          <Field id="pf-tags" label="Skills and tools used" hint="Separate with commas, up to 8"><input id="pf-tags" className="input" value={f.tags} onChange={e => set({ tags: e.target.value })} placeholder="e.g. Lightroom, portrait, studio lighting" /></Field>
          <Field id="pf-vis" label="Who can see it"><select id="pf-vis" className="input" value={f.visibility} onChange={e => set({ visibility: e.target.value as Visibility })}>{VISIBILITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <label className="switch-row"><input type="checkbox" checked={f.featured} onChange={e => set({ featured: e.target.checked })} /> <span>Feature this at the top of my portfolio</span></label>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy} onClick={save}>{progress !== null ? `Uploading ${progress}%` : item ? 'Save' : 'Add'}</button>
            <button className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
          </div>
        </div>
      )}
    </Sheet>
  )
}
