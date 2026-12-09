import { useEffect, useRef, useState } from 'react'
import { AssistDraft } from '../components/AssistDraft'
import { Link, useSearchParams } from 'react-router-dom'
import { BadgeCheck, ExternalLink, Trash2, ArrowUp, ArrowDown } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { uploadMedia, validateMedia } from '../lib/media'
import {
  FONTS, FONT_STACK, HEX, OPEN_TO, TONE, VISIBILITY,
  addCredit, addGoal, addPortfolio, findOrg, getBrandKit, getCreator, getCreatorDisciplines, httpsUrl, listCredits, listDisciplines,
  listGoals, listPortfolio, myRecentPosts, postIdFrom, removeCredit, removeGoal, removePortfolio, saveBrandKit, saveCreator,
  setDisciplines, setGoalStatus, startCreator, stopCreator, updatePortfolio,
  type BrandKit, type CreatorDiscipline, type CreatorProfile, type Discipline, type Font, type OpenTo, type PortfolioItem, type Visibility,
} from '../lib/creator'
import { Empty, ErrorState, Field, Spinner, Tabs, errMsg, toast, useSigned } from '../ui'
import { PortfolioThumb } from '../components/CreatorWork'
import { CreatorMusic } from '../components/CreatorMusic'
import { CreatorFees } from '../components/CreatorFees'
import { CreatorBookings } from '../components/CreatorBookings'
import { CreatorStage } from '../components/CreatorStage'

type Tab = 'overview' | 'brand' | 'portfolio' | 'music' | 'bookings' | 'stage' | 'career' | 'fees'
const TABS: { id: Tab; label: string }[] = [{ id: 'overview', label: 'Overview' }, { id: 'brand', label: 'Brand Studio' }, { id: 'portfolio', label: 'Portfolio' }, { id: 'music', label: 'Music' }, { id: 'bookings', label: 'Bookings' }, { id: 'stage', label: 'Stage' }, { id: 'career', label: 'Career' }, { id: 'fees', label: 'Plans & fees' }]

/** Creator HQ: the creator side of a VYBE profile. Everything here is the person's own data; nothing is invented. */
export default function CreatorHQ() {
  const { uid, profile } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'overview') as Tab
  useEffect(() => { document.title = 'Creator HQ · VYBE' }, [])
  const creator = useAsync(() => getCreator(uid!), [uid])
  const disciplines = useAsync(() => listDisciplines(), [])

  if (creator.loading || disciplines.loading) return <Spinner />
  if (creator.error || disciplines.error) return <ErrorState message={creator.error ?? disciplines.error!} onRetry={() => { creator.reload(); disciplines.reload() }} />
  if (!creator.data) return <Start all={disciplines.data!} onDone={creator.reload} />

  return (
    <div className="stack hq" style={{ gap: 20 }}>
      <header className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="grow" style={{ minWidth: 'min(100%, 220px)' }}>
          <h1 className="t-title">Creator HQ</h1>
          <p className="t-support">{creator.data.headline || 'Your creator page, brand and career in one place.'}</p>
        </div>
        <Link className="btn" to="/app/discover/opportunities">Opportunities</Link>
        {profile && <Link className="btn" to={`/app/u/${profile.username}?tab=work`}>View my creator page</Link>}
      </header>
      <Tabs value={tab} onChange={t => setParams({ tab: t }, { replace: true })} items={TABS} />
      {tab === 'overview' && <Overview c={creator.data} all={disciplines.data!} onSaved={creator.reload} />}
      {tab === 'brand' && <BrandStudio />}
      {tab === 'portfolio' && <Portfolio all={disciplines.data!} />}
      {tab === 'music' && <CreatorMusic />}
      {tab === 'bookings' && <CreatorBookings />}
      {tab === 'stage' && <CreatorStage />}
      {tab === 'career' && <Career />}
      {tab === 'fees' && <CreatorFees />}
    </div>
  )
}

// ---------------------------------------------------------------- start
function Start({ all, onDone }: { all: Discipline[]; onDone: () => void }) {
  const { uid } = useAuth()
  const [headline, setHeadline] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, submit] = useSubmit()
  const go = () => submit(async () => {
    try { await startCreator(uid!, headline, picked); toast('Creator HQ is on'); onDone() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack hq" style={{ gap: 16, maxWidth: 640 }}>
      <h1 className="t-title">Creator HQ</h1>
      <p className="t-support">Turn your VYBE profile into a creator page: list what you do, build a brand kit, curate a portfolio and keep your credits in one place. It uses your existing account; you can turn it off at any time.</p>
      <Field id="hq-headline" label="Headline" hint="One line, e.g. “Singer-songwriter and photographer from Durban”.">
        <input id="hq-headline" className="input" maxLength={120} value={headline} onChange={e => setHeadline(e.target.value)} />
      </Field>
      <DisciplinePicker all={all} picked={picked} onChange={setPicked} />
      <div><button className="btn primary" disabled={busy || picked.length === 0} onClick={go}>Turn on Creator HQ</button></div>
    </div>
  )
}

function DisciplinePicker({ all, picked, onChange }: { all: Discipline[]; picked: string[]; onChange: (v: string[]) => void }) {
  const toggle = (s: string) => onChange(picked.includes(s) ? picked.filter(x => x !== s) : picked.length >= 8 ? picked : [...picked, s])
  return (
    <fieldset className="hq-fieldset">
      <legend className="t-section">What do you do?</legend>
      <p className="t-meta" style={{ marginBottom: 8 }}>Pick up to 8. The first one you pick is your main discipline.</p>
      <div className="chips" role="group" aria-label="Disciplines">
        {all.map(d => {
          const i = picked.indexOf(d.slug)
          return <button key={d.slug} type="button" className={`chip${i >= 0 ? ' on' : ''}`} aria-pressed={i >= 0} onClick={() => toggle(d.slug)}>{d.label}{i === 0 ? ' · main' : ''}</button>
        })}
      </div>
    </fieldset>
  )
}

// ---------------------------------------------------------------- overview
function Overview({ c, all, onSaved }: { c: CreatorProfile; all: Discipline[]; onSaved: () => void }) {
  const { uid } = useAuth()
  const [headline, setHeadline] = useState(c.headline)
  const [about, setAbout] = useState(c.about)
  const [openTo, setOpenTo] = useState<OpenTo[]>(c.open_to)
  const [vis, setVis] = useState<Visibility>(c.visibility)
  const mine = useAsync(() => getCreatorDisciplines(uid!), [uid])
  const [picked, setPicked] = useState<string[] | null>(null)
  useEffect(() => { if (mine.data && picked === null) setPicked(mine.data.map(d => d.discipline)) }, [mine.data, picked])
  const [busy, submit] = useSubmit()

  const save = () => submit(async () => {
    try {
      await saveCreator(uid!, { headline, about, open_to: openTo, visibility: vis })
      if (picked) {
        const years = new Map((mine.data ?? []).map(d => [d.discipline, d.since_year]))
        await setDisciplines(picked.map((d, i): CreatorDiscipline => ({ discipline: d, is_primary: i === 0, since_year: years.get(d) ?? null })))
        mine.reload()
      }
      toast('Saved'); onSaved()
    } catch (e) { toast(errMsg(e)) }
  })
  const off = () => submit(async () => {
    if (!window.confirm('Turn off Creator HQ? Your creator page, brand kit, portfolio, credits and goals will be deleted. Your profile and posts stay.')) return
    try { await stopCreator(uid!); toast('Creator HQ is off'); onSaved() } catch (e) { toast(errMsg(e)) }
  })

  return (
    <div className="hq-grid">
      <section className="stack" style={{ gap: 14 }} aria-labelledby="hq-id">
        <h2 id="hq-id" className="t-section">Creator identity</h2>
        <Field id="hq-h" label="Headline"><input id="hq-h" className="input" maxLength={120} value={headline} onChange={e => setHeadline(e.target.value)} /></Field>
        <Field id="hq-a" label="About" hint={`${about.length}/2000`}><textarea id="hq-a" className="input" rows={6} maxLength={2000} value={about} onChange={e => setAbout(e.target.value)} /></Field>
        <div className="wh-row"><AssistDraft task="artist_bio" label="Write a press bio" title="Press bio" notes notesLabel="Your notes"
          notesHint="Where you’re from, your sound, releases, shows, collaborators. Only what you write here is used." useLabel="Use as About" onUse={t => setAbout(t.slice(0, 2000))} /></div>
        {mine.loading || picked === null ? <Spinner /> : <DisciplinePicker all={all} picked={picked} onChange={setPicked} />}
      </section>
      <section className="stack" style={{ gap: 14 }} aria-labelledby="hq-open">
        <h2 id="hq-open" className="t-section">Open to</h2>
        <div className="chips" role="group" aria-label="Open to">
          {OPEN_TO.map(([k, label]) => <button key={k} type="button" className={`chip${openTo.includes(k) ? ' on' : ''}`} aria-pressed={openTo.includes(k)} onClick={() => setOpenTo(openTo.includes(k) ? openTo.filter(x => x !== k) : [...openTo, k])}>{label}</button>)}
        </div>
        <p className="t-meta">Shown on your creator page so people know what to reach out about. With Bookings on, people can book and pay you in the app (set up what you offer under the Bookings tab).</p>
        <h2 className="t-section" style={{ marginTop: 8 }}>Who can see your creator page</h2>
        <VisibilityPicker id="hq-vis" value={vis} onChange={setVis} />
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <button className="btn primary" disabled={busy || (picked?.length ?? 0) === 0} onClick={save}>Save</button>
          <button className="btn danger" disabled={busy} onClick={off}>Turn off Creator HQ</button>
        </div>
      </section>
    </div>
  )
}

function VisibilityPicker({ id, value, onChange }: { id: string; value: Visibility; onChange: (v: Visibility) => void }) {
  return (
    <select id={id} className="input" value={value} onChange={e => onChange(e.target.value as Visibility)} aria-label="Who can see this">
      {VISIBILITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
}

// ---------------------------------------------------------------- Brand Studio
const EMPTY_KIT: Omit<BrandKit, 'user_id'> = { palette: [], heading_font: 'system', body_font: 'system', logo_path: null, tagline: '', tone: [] }

function BrandStudio() {
  const { uid, profile } = useAuth()
  const kit = useAsync(() => getBrandKit(uid!), [uid])
  const [k, setK] = useState<Omit<BrandKit, 'user_id'> | null>(null)
  const [newColor, setNewColor] = useState('#7c3aed')
  const [toneIn, setToneIn] = useState('')
  const [busy, submit] = useSubmit()
  const [uploading, setUploading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!kit.loading && k === null) setK(kit.data ? { ...kit.data } : { ...EMPTY_KIT }) }, [kit.loading, kit.data, k])
  const logo = useSigned(k?.logo_path)
  if (kit.loading || !k) return <Spinner />
  if (kit.error) return <ErrorState message={kit.error} onRetry={kit.reload} />

  const upload = async (f: File) => {
    const check = validateMedia(f)
    if (!check.ok || check.type !== 'image') return toast(check.ok ? 'Choose a picture for the logo' : check.error)
    setUploading(true)
    try { const r = await uploadMedia(uid!, f); setK({ ...k, logo_path: r.path }) } catch (e) { toast(errMsg(e)) } finally { setUploading(false) }
  }
  const addTone = () => { const t = toneIn.trim().toLowerCase(); if (!TONE.test(t)) return toast('Use 2–24 letters'); if (k.tone.length >= 5 || k.tone.includes(t)) return; setK({ ...k, tone: [...k.tone, t] }); setToneIn('') }
  const save = () => submit(async () => { try { await saveBrandKit(uid!, k, Boolean(kit.data)); toast('Brand kit saved'); kit.reload() } catch (e) { toast(errMsg(e)) } })
  const [primary, secondary] = [k.palette[0] ?? '#111111', k.palette[1] ?? '#f5f5f5']

  return (
    <div className="hq-grid">
      <section className="stack" style={{ gap: 14 }} aria-labelledby="bk-h">
        <h2 id="bk-h" className="t-section">Brand kit</h2>
        <fieldset className="hq-fieldset">
          <legend className="t-name">Palette</legend>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {k.palette.map(c => (
              <button key={c} type="button" className="hq-swatch" style={{ background: c }} aria-label={`Remove colour ${c}`} title={`${c} · tap to remove`} onClick={() => setK({ ...k, palette: k.palette.filter(x => x !== c) })} />
            ))}
            {k.palette.length < 6 && <>
              <input type="color" aria-label="New colour" value={newColor} onChange={e => setNewColor(e.target.value)} className="hq-color" />
              <button type="button" className="btn sm" onClick={() => { const c = newColor.toLowerCase(); if (HEX.test(c) && !k.palette.includes(c)) setK({ ...k, palette: [...k.palette, c] }) }}>Add colour</button>
            </>}
          </div>
          <p className="t-meta">Up to 6. The first two are used as your main colours.</p>
        </fieldset>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Field id="bk-hf" label="Heading font"><select id="bk-hf" className="input" value={k.heading_font} onChange={e => setK({ ...k, heading_font: e.target.value as Font })}>{FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
          <Field id="bk-bf" label="Body font"><select id="bk-bf" className="input" value={k.body_font} onChange={e => setK({ ...k, body_font: e.target.value as Font })}>{FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </div>
        <Field id="bk-t" label="Tagline"><input id="bk-t" className="input" maxLength={140} value={k.tagline} onChange={e => setK({ ...k, tagline: e.target.value })} /></Field>
        <fieldset className="hq-fieldset">
          <legend className="t-name">Tone of voice</legend>
          <div className="chips">{k.tone.map(t => <button key={t} type="button" className="chip on" aria-label={`Remove ${t}`} onClick={() => setK({ ...k, tone: k.tone.filter(x => x !== t) })}>{t} ×</button>)}</div>
          {k.tone.length < 5 && <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <input className="input" aria-label="Tone word" placeholder="e.g. bold" maxLength={24} value={toneIn} onChange={e => setToneIn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addTone() } }} />
            <button type="button" className="btn sm" onClick={addTone}>Add</button>
          </div>}
        </fieldset>
        <fieldset className="hq-fieldset">
          <legend className="t-name">Logo</legend>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" disabled={uploading} onClick={() => file.current?.click()}>{uploading ? 'Uploading…' : k.logo_path ? 'Replace logo' : 'Upload logo'}</button>
            {k.logo_path && <button type="button" className="btn sm ghost" onClick={() => setK({ ...k, logo_path: null })}>Remove</button>}
          </div>
          <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
        </fieldset>
        <div><button className="btn primary" disabled={busy || uploading} onClick={save}>Save brand kit</button></div>
      </section>
      <section aria-labelledby="bk-p">
        <h2 id="bk-p" className="t-section" style={{ marginBottom: 8 }}>Preview</h2>
        <div className="hq-preview" style={{ background: secondary, color: primary }}>
          {logo ? <img src={logo} alt="Your logo" className="hq-logo" /> : <div className="hq-logo hq-logo-empty" style={{ borderColor: primary }} aria-hidden>{(profile?.display_name ?? '?').slice(0, 1)}</div>}
          <div style={{ fontFamily: FONT_STACK[k.heading_font], fontSize: 26, fontWeight: 800, lineHeight: 1.1 }}>{profile?.display_name}</div>
          <div style={{ fontFamily: FONT_STACK[k.body_font], opacity: 0.85 }}>{k.tagline || 'Your tagline appears here'}</div>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>{k.palette.map(c => <span key={c} className="hq-dot" style={{ background: c }} />)}</div>
        </div>
        <p className="t-meta" style={{ marginTop: 8 }}>This is how your brand kit appears at the top of your creator page.</p>
      </section>
    </div>
  )
}

// ---------------------------------------------------------------- portfolio
function Portfolio({ all }: { all: Discipline[] }) {
  const { uid } = useAuth()
  const items = useAsync(() => listPortfolio(uid!), [uid])
  const [adding, setAdding] = useState(false)
  const [busy, submit] = useSubmit()
  if (items.loading) return <Spinner />
  if (items.error) return <ErrorState message={items.error} onRetry={items.reload} />
  const list = items.data!
  const move = (i: number, d: -1 | 1) => submit(async () => {
    const j = i + d; if (j < 0 || j >= list.length) return
    try { await Promise.all(list.map((it, n) => { const s = n === i ? j : n === j ? i : n; return it.sort === s ? null : updatePortfolio(it.id, { sort: s }) })); items.reload() } catch (e) { toast(errMsg(e)) }
  })
  const del = (it: PortfolioItem) => submit(async () => {
    if (!window.confirm(`Remove “${it.title}” from your portfolio? The original upload or post stays.`)) return
    try { await removePortfolio(it.id); items.reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <p className="t-support grow">Pick the work you want people to see first. Each item can be shown to everyone, followers or only you.</p>
        {!adding && <button className="btn primary" onClick={() => setAdding(true)}>Add to portfolio</button>}
      </div>
      {adding && <AddPortfolio all={all} sort={list.length} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); items.reload() }} />}
      {list.length === 0 && !adding && <Empty title="Your portfolio is empty">Add photos, videos, your posts or links to your work.</Empty>}
      <ul className="hq-portfolio">
        {list.map((it, i) => (
          <li key={it.id} className="card hq-item">
            <PortfolioThumb it={it} />
            <div className="stack" style={{ gap: 4, padding: 10 }}>
              <span className="t-name clamp-1">{it.title}</span>
              <span className="t-meta">{all.find(d => d.slug === it.discipline)?.label ?? kindLabel(it.kind)} · {VISIBILITY.find(v => v[0] === it.visibility)?.[1]}</span>
              <div className="row" style={{ gap: 4 }}>
                <button className="icon-btn" aria-label={`Move ${it.title} earlier`} disabled={busy || i === 0} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
                <button className="icon-btn" aria-label={`Move ${it.title} later`} disabled={busy || i === list.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
                <select className="input sm" aria-label={`Who can see ${it.title}`} value={it.visibility} onChange={e => submit(async () => { try { await updatePortfolio(it.id, { visibility: e.target.value as Visibility }); items.reload() } catch (er) { toast(errMsg(er)) } })}>
                  {VISIBILITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <button className="icon-btn" aria-label={`Remove ${it.title}`} disabled={busy} onClick={() => del(it)}><Trash2 size={16} /></button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

const kindLabel = (k: PortfolioItem['kind']) => ({ image: 'Photo', video: 'Video', post: 'Post', link: 'Link' })[k]

function AddPortfolio({ all, sort, onClose, onAdded }: { all: Discipline[]; sort: number; onClose: () => void; onAdded: () => void }) {
  const { uid } = useAuth()
  const [kind, setKind] = useState<'media' | 'post' | 'link'>('media')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [discipline, setDiscipline] = useState('')
  const [vis, setVis] = useState<Visibility>('public')
  const [fileSel, setFileSel] = useState<File | null>(null)
  const [postRef, setPostRef] = useState('')
  const [url, setUrl] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [busy, submit] = useSubmit()
  const posts = useAsync(() => (kind === 'post' ? myRecentPosts(uid!) : Promise.resolve([])), [kind, uid])

  const add = () => submit(async () => {
    if (!title.trim()) return toast('Give it a title')
    const base = { title, description, discipline: discipline || null, visibility: vis }
    try {
      if (kind === 'media') {
        if (!fileSel) return toast('Choose a photo or video')
        const check = validateMedia(fileSel); if (!check.ok) return toast(check.error)
        setProgress(0)
        const r = await uploadMedia(uid!, fileSel, { onProgress: (s, t) => setProgress(Math.round((s / t) * 100)) })
        await addPortfolio(uid!, { ...base, kind: r.type, media_path: r.path }, sort)
      } else if (kind === 'post') {
        const id = postIdFrom(postRef); if (!id) return toast('Choose one of your posts')
        await addPortfolio(uid!, { ...base, kind: 'post', post_id: id }, sort)
      } else {
        const u = httpsUrl(url); if (!u) return toast('Use a full https:// link')
        await addPortfolio(uid!, { ...base, kind: 'link', url: u }, sort)
      }
      toast('Added to your portfolio'); onAdded()
    } catch (e) { toast(errMsg(e)) } finally { setProgress(null) }
  })

  return (
    <section className="card stack" style={{ gap: 12, padding: 16 }} aria-labelledby="pf-add">
      <h2 id="pf-add" className="t-section">Add to portfolio</h2>
      <div className="chips" role="radiogroup" aria-label="Type">
        {([['media', 'Photo or video'], ['post', 'One of my posts'], ['link', 'Link']] as const).map(([k, l]) => <button key={k} role="radio" aria-checked={kind === k} className={`chip${kind === k ? ' on' : ''}`} onClick={() => setKind(k)}>{l}</button>)}
      </div>
      {kind === 'media' && <Field id="pf-file" label="Photo or video" hint={fileSel ? fileSel.name : 'JPG, PNG, WebP, MP4, WebM or MOV'}><input id="pf-file" type="file" className="input" accept="image/*,video/mp4,video/webm,video/quicktime" onChange={e => setFileSel(e.target.files?.[0] ?? null)} /></Field>}
      {kind === 'post' && (posts.loading ? <Spinner /> : (posts.data?.length ?? 0) === 0 ? <p className="t-meta">You haven’t posted anything yet.</p> : (
        <Field id="pf-post" label="Post"><select id="pf-post" className="input" value={postRef} onChange={e => { setPostRef(e.target.value); const p = posts.data!.find(x => x.id === e.target.value); if (p && !title) setTitle(p.body.slice(0, 80) || 'Post') }}>
          <option value="">Choose…</option>
          {posts.data!.map(p => <option key={p.id} value={p.id}>{new Date(p.created_at).toLocaleDateString()} · {(p.body || (p.media_path ? 'Photo/video' : 'Post')).slice(0, 60)}</option>)}
        </select></Field>))}
      {kind === 'link' && <Field id="pf-url" label="Link" hint="https:// only"><input id="pf-url" className="input" inputMode="url" placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} /></Field>}
      <Field id="pf-title" label="Title"><input id="pf-title" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></Field>
      <Field id="pf-desc" label="Description (optional)"><textarea id="pf-desc" className="input" rows={3} maxLength={1000} value={description} onChange={e => setDescription(e.target.value)} /></Field>
      <div className="wh-row"><AssistDraft task="artist_release" label="Write release notes" title="Release notes" notes notesLabel="About the release"
        notesHint="Title, what it is, who worked on it, when it’s out. Only what you write here is used." useLabel="Use as description" onUse={t => setDescription(t.slice(0, 1000))} /></div>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id="pf-disc" label="Discipline"><select id="pf-disc" className="input" value={discipline} onChange={e => setDiscipline(e.target.value)}><option value="">—</option>{all.map(d => <option key={d.slug} value={d.slug}>{d.label}</option>)}</select></Field>
        <Field id="pf-vis" label="Who can see it"><VisibilityPicker id="pf-vis" value={vis} onChange={setVis} /></Field>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy} onClick={add}>{progress !== null ? `Uploading ${progress}%` : 'Add'}</button>
        <button className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- career centre
function Career() {
  const { uid } = useAuth()
  const credits = useAsync(() => listCredits(uid!), [uid])
  const goals = useAsync(() => listGoals(), [])
  const [busy, submit] = useSubmit()
  const [c, setC] = useState({ title: '', role: '', organisation_name: '', org_slug: '', year: '', url: '' })
  const [g, setG] = useState({ title: '', date: '' })

  const addC = () => submit(async () => {
    if (!c.title.trim() || !c.role.trim()) return toast('Add a title and your role')
    const year = c.year ? Number(c.year) : null
    if (year !== null && (!Number.isInteger(year) || year < 1900 || year > 2100)) return toast('Year looks wrong')
    const url = c.url.trim() ? httpsUrl(c.url) : null
    if (c.url.trim() && !url) return toast('Use a full https:// link')
    try {
      const org = c.org_slug.trim() ? await findOrg(c.org_slug) : null
      if (c.org_slug.trim() && !org) return toast('No VYBE page with that handle')
      await addCredit(uid!, { title: c.title.trim(), role: c.role.trim(), organisation_name: (org?.name ?? c.organisation_name).trim(), organization_id: org?.id ?? null, year, url })
      setC({ title: '', role: '', organisation_name: '', org_slug: '', year: '', url: '' }); credits.reload(); toast('Credit added')
    } catch (e) { toast(errMsg(e)) }
  })
  const addG = () => submit(async () => {
    if (!g.title.trim()) return
    try { await addGoal(uid!, g.title, g.date || null); setG({ title: '', date: '' }); goals.reload() } catch (e) { toast(errMsg(e)) }
  })

  return (
    <div className="hq-grid">
      <section className="stack" style={{ gap: 12 }} aria-labelledby="cr-h">
        <h2 id="cr-h" className="t-section">Credits</h2>
        <p className="t-meta">Work you’ve done. If you name an organisation’s VYBE page, its owner or admins can confirm the credit; changing a confirmed credit removes the confirmation.</p>
        {credits.loading ? <Spinner /> : credits.error ? <ErrorState message={credits.error} onRetry={credits.reload} /> : credits.data!.length === 0 ? <p className="t-support">No credits yet.</p> : (
          <ul className="list">{credits.data!.map(x => (
            <li key={x.id} className="item row" style={{ gap: 8 }}>
              <span className="grow">
                <span className="t-name">{x.title}</span>{x.confirmed_at && <BadgeCheck size={16} aria-label="Confirmed by the organisation" className="hq-ok" />}
                <span className="t-meta" style={{ display: 'block' }}>{[x.role, x.organizations ? x.organizations.name : x.organisation_name, x.year].filter(Boolean).join(' · ')}{x.organization_id && !x.confirmed_at ? ' · awaiting confirmation' : ''}</span>
              </span>
              {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${x.title}`}><ExternalLink size={16} /></a>}
              <button className="icon-btn" aria-label={`Delete credit ${x.title}`} disabled={busy} onClick={() => submit(async () => { if (window.confirm('Delete this credit?')) { try { await removeCredit(x.id); credits.reload() } catch (e) { toast(errMsg(e)) } } })}><Trash2 size={16} /></button>
            </li>))}</ul>
        )}
        <details className="card" style={{ padding: 12 }}>
          <summary className="t-name">Add a credit</summary>
          <div className="stack" style={{ gap: 10, marginTop: 10 }}>
            <Field id="cr-t" label="Project or work"><input id="cr-t" className="input" maxLength={140} value={c.title} onChange={e => setC({ ...c, title: e.target.value })} /></Field>
            <Field id="cr-r" label="Your role"><input id="cr-r" className="input" maxLength={80} value={c.role} onChange={e => setC({ ...c, role: e.target.value })} /></Field>
            <Field id="cr-o" label="Organisation (optional)"><input id="cr-o" className="input" maxLength={120} value={c.organisation_name} onChange={e => setC({ ...c, organisation_name: e.target.value })} /></Field>
            <Field id="cr-s" label="Organisation’s VYBE page handle (optional)" hint="Lets them confirm the credit, e.g. studio-45"><input id="cr-s" className="input" maxLength={40} value={c.org_slug} onChange={e => setC({ ...c, org_slug: e.target.value })} /></Field>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
              <Field id="cr-y" label="Year"><input id="cr-y" className="input" inputMode="numeric" maxLength={4} value={c.year} onChange={e => setC({ ...c, year: e.target.value.replace(/\D/g, '') })} /></Field>
              <Field id="cr-u" label="Link (optional)"><input id="cr-u" className="input" inputMode="url" placeholder="https://" value={c.url} onChange={e => setC({ ...c, url: e.target.value })} /></Field>
            </div>
            <div><button className="btn primary" disabled={busy} onClick={addC}>Add credit</button></div>
          </div>
        </details>
      </section>
      <section className="stack" style={{ gap: 12 }} aria-labelledby="gl-h">
        <h2 id="gl-h" className="t-section">Goals</h2>
        <p className="t-meta">Private to you.</p>
        {goals.loading ? <Spinner /> : goals.error ? <ErrorState message={goals.error} onRetry={goals.reload} /> : goals.data!.length === 0 ? <p className="t-support">No goals yet.</p> : (
          <ul className="list">{goals.data!.map(x => (
            <li key={x.id} className="item row" style={{ gap: 8 }}>
              <input type="checkbox" aria-label={`Mark ${x.title} done`} checked={x.status === 'done'} disabled={busy} onChange={e => submit(async () => { try { await setGoalStatus(x.id, e.target.checked ? 'done' : 'open'); goals.reload() } catch (er) { toast(errMsg(er)) } })} />
              <span className="grow" style={{ textDecoration: x.status === 'done' ? 'line-through' : undefined }}>{x.title}{x.target_date && <span className="t-meta"> · by {new Date(x.target_date + 'T00:00:00').toLocaleDateString()}</span>}</span>
              <button className="icon-btn" aria-label={`Delete goal ${x.title}`} disabled={busy} onClick={() => submit(async () => { try { await removeGoal(x.id); goals.reload() } catch (e) { toast(errMsg(e)) } })}><Trash2 size={16} /></button>
            </li>))}</ul>
        )}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="input grow" aria-label="New goal" placeholder="e.g. Release an EP" maxLength={140} value={g.title} onChange={e => setG({ ...g, title: e.target.value })} />
          <input className="input" type="date" aria-label="Target date" value={g.date} onChange={e => setG({ ...g, date: e.target.value })} />
          <button className="btn" disabled={busy || !g.title.trim()} onClick={addG}>Add goal</button>
        </div>
      </section>
    </div>
  )
}
