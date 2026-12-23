import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowDown, ArrowUp, Music2, Play, Trash2 } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { uploadMedia } from '../lib/media'
import { VISIBILITY } from '../lib/creator'
import { pct } from '../lib/commercial'
import {
  AUDIO_EXT, MAX_AUDIO_MB, RELEASE_KINDS, SPLIT_ROLES, addTrack, deleteRelease, findPerson, fmtDuration, getRelease, moveTrack, playUrl,
  publishRelease, removeTrack, respondSplit, setSplits, shareSum, unpublishRelease, updateRelease, updateTrack, uploadTrackAudio,
  type Person, type ReleaseView, type SplitRole, type Track,
} from '../lib/music'
import { Empty, ErrorState, Field, Spinner, errMsg, toast, useSigned } from '../ui'

const AUDIO_ACCEPT = Object.values(AUDIO_EXT).join(',') + ',.mp3,.m4a,.aac,.wav,.flac,.ogg'
const STATUS = { pending: 'waiting', accepted: 'accepted', declined: 'declined' } as const

/** One release: what fans see once it is published, and where the owner builds it while it is a draft. */
export default function ReleasePage() {
  const { id } = useParams()
  const { uid } = useAuth()
  const d = useAsync(() => getRelease(id!), [id])
  useEffect(() => { if (d.data) document.title = `${d.data.release.title} · VYBE` }, [d.data])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <Empty title="Release not found">It may be private, unpublished or removed.</Empty>
  const v = d.data
  const owner = v.release.owner === uid
  const draft = v.release.status === 'draft'
  return (
    <div className="stack rel" style={{ gap: 20 }}>
      <Header v={v} />
      {owner && draft && <Details v={v} onSaved={d.reload} />}
      <Tracks v={v} owner={owner} editable={owner && draft} reload={d.reload} />
      {owner && <OwnerActions v={v} reload={d.reload} />}
    </div>
  )
}

function Header({ v }: { v: ReleaseView }) {
  const art = useSigned(v.release.artwork_path)
  const r = v.release
  return (
    <header className="rel-head">
      <div className="rel-art">{art ? <img src={art} alt={`${r.title} artwork`} /> : <Music2 size={48} aria-hidden />}</div>
      <div className="stack" style={{ gap: 4, minWidth: 0 }}>
        <span className="t-meta">{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]}{r.genre ? ` · ${r.genre}` : ''}{r.status === 'draft' ? ' · Draft' : r.release_date ? ` · ${new Date(r.release_date).getFullYear()}` : ''}</span>
        <h1 className="t-title">{r.title}</h1>
        {v.owner && <Link to={`/app/u/${v.owner.username}?tab=work`} className="t-name">{v.owner.display_name}</Link>}
        {r.description && <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{r.description}</p>}
        {r.upc && <span className="t-meta">UPC {r.upc}</span>}
      </div>
    </header>
  )
}

function Details({ v, onSaved }: { v: ReleaseView; onSaved: () => void }) {
  const { uid } = useAuth()
  const r = v.release
  const [f, setF] = useState({ kind: r.kind, title: r.title, description: r.description, genre: r.genre, release_date: r.release_date ?? '', upc: r.upc ?? '', visibility: r.visibility })
  const [busy, submit] = useSubmit()
  const file = useRef<HTMLInputElement>(null)
  const save = () => submit(async () => {
    if (f.upc && !/^\d{12,13}$/.test(f.upc.trim())) return toast('A UPC is 12 or 13 digits')
    try { await updateRelease(r.id, { ...f, release_date: f.release_date || null, upc: f.upc || null }); toast('Saved'); onSaved() } catch (e) { toast(errMsg(e)) }
  })
  const artwork = (fl: File) => submit(async () => {
    if (!/^image\/(jpeg|png|webp|avif)$/.test(fl.type)) return toast('Artwork must be a JPEG, PNG, WebP or AVIF image')
    try { const up = await uploadMedia(uid!, fl); await updateRelease(r.id, { artwork_path: up.path }); toast('Artwork updated'); onSaved() } catch (e) { toast(/artwork_path_check/.test(errMsg(e)) ? 'Saving artwork needs database update 119.' : errMsg(e)) }
  })
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby="rel-d">
      <h2 id="rel-d" className="t-section">Release details</h2>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id="rd-k" label="Type"><select id="rd-k" className="input" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value as typeof f.kind })}>{RELEASE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field id="rd-t" label="Title"><input id="rd-t" className="input" maxLength={120} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
        <Field id="rd-g" label="Genre"><input id="rd-g" className="input" maxLength={40} value={f.genre} onChange={e => setF({ ...f, genre: e.target.value })} /></Field>
      </div>
      <Field id="rd-desc" label="About this release"><textarea id="rd-desc" className="input" rows={3} maxLength={2000} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <Field id="rd-date" label="Release date"><input id="rd-date" type="date" className="input" value={f.release_date} onChange={e => setF({ ...f, release_date: e.target.value })} /></Field>
        <Field id="rd-upc" label="UPC (optional)" hint="From your distributor"><input id="rd-upc" className="input" inputMode="numeric" maxLength={13} value={f.upc} onChange={e => setF({ ...f, upc: e.target.value })} /></Field>
        <Field id="rd-v" label="Who can see it once published"><select id="rd-v" className="input" value={f.visibility} onChange={e => setF({ ...f, visibility: e.target.value as typeof f.visibility })}>{VISIBILITY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={busy} onClick={save}>Save details</button>
        <button className="btn" disabled={busy} onClick={() => file.current?.click()}>{r.artwork_path ? 'Replace artwork' : 'Upload artwork'}</button>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden onChange={e => { const fl = e.target.files?.[0]; e.target.value = ''; if (fl) artwork(fl) }} />
      </div>
    </section>
  )
}

function Tracks({ v, owner, editable, reload }: { v: ReleaseView; owner: boolean; editable: boolean; reload: () => void }) {
  const { uid } = useAuth()
  const [title, setTitle] = useState('')
  const [busy, submit] = useSubmit()
  const add = () => submit(async () => {
    if (!title.trim()) return toast('Give the track a title')
    try { await addTrack(v.release.id, (v.tracks.at(-1)?.position ?? 0) + 1, title, v.release.owner); setTitle(''); reload() } catch (e) { toast(errMsg(e)) }
  })
  const mySplits = v.splits.filter(s => s.party === uid && s.status === 'pending' && !owner)
  return (
    <section className="stack" style={{ gap: 10 }} aria-labelledby="rel-t">
      <h2 id="rel-t" className="t-section">Tracks</h2>
      {mySplits.length > 0 && v.release.status === 'draft' && <p className="notice">{v.owner?.display_name ?? 'The artist'} has offered you a share of {mySplits.length === 1 ? 'a track' : `${mySplits.length} tracks`}. Accept or decline it below.</p>}
      {v.tracks.length === 0 && <p className="t-support">{editable ? 'Add your first track below.' : 'No tracks yet.'}</p>}
      <ol className="list rel-tracks">{v.tracks.map((t, i) => (
        <TrackRow key={t.id} t={t} v={v} owner={owner} editable={editable} reload={reload}
          up={i > 0 ? v.tracks[i - 1].id : null} down={i < v.tracks.length - 1 ? v.tracks[i + 1].id : null} />))}</ol>
      {editable && v.tracks.length < 50 && (
        <div className="row" style={{ gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <Field id="rt-new" label="New track title"><input id="rt-new" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} /></Field>
          <button className="btn" disabled={busy} onClick={add}>Add track</button>
        </div>
      )}
    </section>
  )
}

function TrackRow({ t, v, owner, editable, reload, up, down }: { t: Track; v: ReleaseView; owner: boolean; editable: boolean; reload: () => void; up: string | null; down: string | null }) {
  const { uid } = useAuth()
  const [open, setOpen] = useState(false)
  const [busy, submit] = useSubmit()
  const splits = v.splits.filter(s => s.track_id === t.id)
  const mine = splits.find(s => s.party === uid)
  const act = (fn: () => Promise<unknown>, ok?: string) => submit(async () => { try { await fn(); if (ok) toast(ok); reload() } catch (e) { toast(errMsg(e)) } })
  const total = shareSum(splits), accepted = splits.length > 0 && splits.every(s => s.status === 'accepted')
  return (
    <li className="item stack" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="t-meta" style={{ width: 22 }}>{t.position}</span>
        <span className="grow" style={{ minWidth: 'min(60%, 160px)' }}>
          <span className="t-name">{t.title}</span>{t.explicit && <span className="rel-e" aria-label="Explicit">E</span>}
          <span className="t-meta" style={{ display: 'block' }}>{[fmtDuration(t.duration_ms), t.isrc && `ISRC ${t.isrc}`, owner && !t.has_audio && 'no audio yet', owner && (total !== 10000 ? 'splits not set' : !accepted && 'waiting for acceptances')].filter(Boolean).join(' · ')}</span>
        </span>
        {t.has_audio && <Player trackId={t.id} title={t.title} />}
        {editable && !t.has_audio && !open && <QuickUpload trackId={t.id} reload={reload} />}
        {(owner || splits.length > 0) && <button className="btn sm ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{editable ? 'Edit' : 'Splits'}</button>}
        {editable && <>
          <button className="icon-btn" disabled={busy || !up} aria-label={`Move ${t.title} up`} onClick={() => up && act(() => moveTrack(t.id, up))}><ArrowUp size={16} /></button>
          <button className="icon-btn" disabled={busy || !down} aria-label={`Move ${t.title} down`} onClick={() => down && act(() => moveTrack(t.id, down))}><ArrowDown size={16} /></button>
        </>}
      </div>
      {mine && !owner && mine.status !== 'accepted' && v.release.status === 'draft' && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="grow t-support">Your share: <strong>{pct(mine.share_bps)}</strong> as {SPLIT_ROLES.find(r => r[0] === mine.role)?.[1].toLowerCase()} ({STATUS[mine.status]})</span>
          <button className="btn sm primary" disabled={busy} onClick={() => act(() => respondSplit(t.id, true), 'Split accepted')}>Accept</button>
          {mine.status !== 'declined' && <button className="btn sm ghost" disabled={busy} onClick={() => act(() => respondSplit(t.id, false), 'Split declined')}>Decline</button>}
        </div>
      )}
      {open && (editable ? <TrackEditor t={t} v={v} reload={reload} /> : <SplitList splits={splits} />)}
    </li>
  )
}

/** A track with no sound yet offers it right on its row, not behind Edit. */
function QuickUpload({ trackId, reload }: { trackId: string; reload: () => void }) {
  const [progress, setProgress] = useState<number | null>(null)
  const [busy, submit] = useSubmit()
  const file = useRef<HTMLInputElement>(null)
  return <>
    <button type="button" className="btn sm primary" disabled={busy} onClick={() => file.current?.click()}>{progress != null ? `Uploading ${progress}%` : 'Upload audio'}</button>
    <input ref={file} type="file" accept={AUDIO_ACCEPT} hidden onChange={e => {
      const fl = e.target.files?.[0]; e.target.value = ''
      if (fl) void submit(async () => { setProgress(0); try { await uploadTrackAudio(trackId, fl, setProgress); toast('Audio uploaded'); reload() } catch (er) { toast(errMsg(er)) } finally { setProgress(null) } })
    }} />
  </>
}

function SplitList({ splits }: { splits: ReleaseView['splits'] }) {
  if (!splits.length) return <p className="t-meta">No splits set.</p>
  return <ul className="t-support" style={{ margin: 0, paddingLeft: 18 }}>{splits.map(s => <li key={s.party}>{s.person?.display_name ?? 'A member'} · {SPLIT_ROLES.find(r => r[0] === s.role)?.[1]} · {pct(s.share_bps)} · {STATUS[s.status]}</li>)}</ul>
}

function TrackEditor({ t, v, reload }: { t: Track; v: ReleaseView; reload: () => void }) {
  const [f, setF] = useState({ title: t.title, isrc: t.isrc ?? '', explicit: t.explicit })
  const [progress, setProgress] = useState<number | null>(null)
  const [busy, submit] = useSubmit()
  const file = useRef<HTMLInputElement>(null)
  const save = () => submit(async () => {
    const isrc = f.isrc.trim().toUpperCase().replace(/-/g, '')
    if (isrc && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) return toast('An ISRC looks like ZAABC2600001')
    try { await updateTrack(t.id, { title: f.title, isrc: isrc || null, explicit: f.explicit }); toast('Track saved'); reload() } catch (e) { toast(errMsg(e)) }
  })
  const upload = (fl: File) => submit(async () => {
    setProgress(0)
    try { await uploadTrackAudio(t.id, fl, setProgress); toast('Audio uploaded'); reload() } catch (e) { toast(errMsg(e)) } finally { setProgress(null) }
  })
  const remove = () => { if (window.confirm(`Delete “${t.title}” and its splits?`)) submit(async () => { try { await removeTrack(t.id); reload() } catch (e) { toast(errMsg(e)) } }) }
  return (
    <div className="stack rel-edit" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <Field id={`te-t-${t.id}`} label="Title"><input id={`te-t-${t.id}`} className="input" maxLength={120} value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
        <Field id={`te-i-${t.id}`} label="ISRC (optional)"><input id={`te-i-${t.id}`} className="input" maxLength={15} value={f.isrc} onChange={e => setF({ ...f, isrc: e.target.value })} /></Field>
        <label className="row" style={{ gap: 6, minHeight: 44 }}><input type="checkbox" checked={f.explicit} onChange={e => setF({ ...f, explicit: e.target.checked })} /> Explicit</label>
        <button className="btn sm primary" disabled={busy} onClick={save}>Save</button>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn sm" disabled={busy} onClick={() => file.current?.click()}>{progress != null ? `Uploading ${progress}%` : t.has_audio ? 'Replace audio' : 'Upload audio'}</button>
        <span className="t-meta grow">{Object.keys(AUDIO_EXT).join(', ').toUpperCase()} · up to {MAX_AUDIO_MB} MB</span>
        <button className="btn sm ghost" disabled={busy} onClick={remove}><Trash2 size={14} aria-hidden /> Delete track</button>
        <input ref={file} type="file" accept={AUDIO_ACCEPT} hidden onChange={e => { const fl = e.target.files?.[0]; e.target.value = ''; if (fl) upload(fl) }} />
      </div>
      <SplitEditor t={t} v={v} reload={reload} />
    </div>
  )
}

type Row = { person: Person; role: SplitRole; percent: string }
const toBps = (s: string) => { const t = s.trim().replace(',', '.'); return /^\d{1,3}(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : NaN }

function SplitEditor({ t, v, reload }: { t: Track; v: ReleaseView; reload: () => void }) {
  const current = v.splits.filter(s => s.track_id === t.id)
  const [rows, setRows] = useState<Row[]>(() => current.length
    ? current.map(s => ({ person: s.person ?? { id: s.party, username: '', display_name: 'A member' }, role: s.role, percent: String(s.share_bps / 100) }))
    : v.owner ? [{ person: v.owner, role: 'primary_artist', percent: '100' }] : [])
  const [who, setWho] = useState('')
  const [busy, submit] = useSubmit()
  const total = rows.reduce((n, r) => n + (toBps(r.percent) || 0), 0)
  const valid = rows.length > 0 && rows.every(r => toBps(r.percent) >= 1) && total === 10000
  const add = () => submit(async () => {
    try {
      const p = await findPerson(who)
      if (!p) return toast('No member with that username')
      if (rows.some(r => r.person.id === p.id)) return toast('Already on this split')
      setRows([...rows, { person: p, role: 'featured', percent: '0' }]); setWho('')
    } catch (e) { toast(errMsg(e)) }
  })
  const save = () => submit(async () => {
    try { await setSplits(t.id, rows.map(r => ({ party: r.person.id, role: r.role, share_bps: toBps(r.percent) }))); toast('Splits saved. Everyone else has been asked to accept.'); reload() } catch (e) { toast(errMsg(e)) }
  })
  const set = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  return (
    <fieldset className="hq-fieldset stack" style={{ gap: 8 }}>
      <legend className="t-name">Royalty splits</legend>
      <p className="t-meta">Who owns what share of this track. Shares must add up to exactly 100%. Saving asks everyone except you to accept again.</p>
      {current.length > 0 && <SplitList splits={current} />}
      <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 8 }}>{rows.map((r, i) => (
        <li key={r.person.id} className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <span className="grow t-name" style={{ minWidth: 120 }}>{r.person.display_name}{r.person.username && <span className="t-meta"> @{r.person.username}</span>}</span>
          <Field id={`sp-r-${t.id}-${i}`} label="Role"><select id={`sp-r-${t.id}-${i}`} className="input" value={r.role} onChange={e => set(i, { role: e.target.value as SplitRole })}>{SPLIT_ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field id={`sp-p-${t.id}-${i}`} label="Share %"><input id={`sp-p-${t.id}-${i}`} className="input" inputMode="decimal" style={{ maxWidth: 90 }} value={r.percent} onChange={e => set(i, { percent: e.target.value })} /></Field>
          {r.person.id !== v.release.owner && <button className="icon-btn" aria-label={`Remove ${r.person.display_name}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button>}
        </li>))}</ul>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
        <Field id={`sp-who-${t.id}`} label="Add a collaborator by username"><input id={`sp-who-${t.id}`} className="input" value={who} onChange={e => setWho(e.target.value)} placeholder="@username" /></Field>
        <button className="btn sm" disabled={busy || !who.trim() || rows.length >= 20} onClick={add}>Add</button>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className={`grow ${total === 10000 ? 'hq-ok' : 't-meta'}`} role="status">Total {pct(total)}{total !== 10000 && ' (must be 100%)'}</span>
        <button className="btn sm primary" disabled={busy || !valid} onClick={save}>Save splits</button>
      </div>
    </fieldset>
  )
}

function Player({ trackId, title }: { trackId: string; title: string }) {
  const [url, setUrl] = useState<string | null>(null)
  const [busy, submit] = useSubmit()
  if (url) return <audio className="rel-audio" src={url} controls autoPlay aria-label={`Play ${title}`} />
  return <button className="icon-btn" disabled={busy} aria-label={`Play ${title}`} onClick={() => submit(async () => { try { setUrl(await playUrl(trackId)) } catch (e) { toast(errMsg(e)) } })}><Play size={16} /></button>
}

function OwnerActions({ v, reload }: { v: ReleaseView; reload: () => void }) {
  const nav = useNavigate()
  const [busy, submit] = useSubmit()
  const r = v.release
  const missing = [
    v.tracks.length === 0 && 'Add at least one track',
    ...v.tracks.filter(t => !t.has_audio).map(t => `Upload audio for “${t.title}”`),
    ...v.tracks.filter(t => shareSum(v.splits.filter(s => s.track_id === t.id)) !== 10000).map(t => `Set splits for “${t.title}”`),
    ...v.tracks.filter(t => v.splits.some(s => s.track_id === t.id && s.status !== 'accepted')).map(t => `Everyone on “${t.title}” must accept`),
  ].filter(Boolean) as string[]
  const act = (fn: () => Promise<unknown>, ok: string) => submit(async () => { try { await fn(); toast(ok); reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby="rel-pub">
      <h2 id="rel-pub" className="t-section">{r.status === 'published' ? 'Published' : 'Publish'}</h2>
      {r.status === 'published' ? <>
        <p className="t-support">Live on your creator page for {VISIBILITY.find(x => x[0] === r.visibility)?.[1].toLowerCase()}. To change tracks, details or splits, unpublish it first.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select className="input" style={{ width: 'auto' }} aria-label="Who can see it" value={r.visibility} disabled={busy} onChange={e => act(() => updateRelease(r.id, { visibility: e.target.value as typeof r.visibility }), 'Visibility updated')}>{VISIBILITY.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <button className="btn" disabled={busy} onClick={() => act(() => unpublishRelease(r.id), 'Back to draft')}>Unpublish</button>
        </div>
      </> : <>
        {missing.length ? <ul className="t-support" style={{ margin: 0, paddingLeft: 18 }}>{missing.map(m => <li key={m}>{m}</li>)}</ul> : <p className="t-support">Everything is ready.</p>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" disabled={busy || missing.length > 0} onClick={() => act(() => publishRelease(r.id), 'Published')}>Publish release</button>
          <button className="btn ghost" disabled={busy} onClick={() => { if (window.confirm(`Delete the draft “${r.title}”?`)) submit(async () => { try { await deleteRelease(r.id); nav('/app/hq?tab=music') } catch (e) { toast(errMsg(e)) } }) }}>Delete draft</button>
        </div>
      </>}
    </section>
  )
}
