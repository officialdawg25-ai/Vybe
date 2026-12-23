import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Disc3, Headphones, Music2, Share2, Upload, X } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import {
  AUDIO_EXT, MAX_AUDIO_MB, RELEASE_KINDS, SPLIT_ROLES, addTrack, audioExt, createRelease, kindForCount, myReleases, mySplitInvites, respondSplit,
  titleFromFile, uploadTrackAudio, type Release, type ReleaseKind,
} from '../../lib/music'
import { pct } from '../../lib/commercial'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { ErrorState, Field, Spinner, errMsg, toast, useSigned } from '../../ui'
import { Empty, Panel, Stats, shareLink } from './parts'

const draftRelease = (kind: ReleaseKind, title: string, genre: string) => ({ kind, title, genre, description: '', release_date: null, upc: null, visibility: 'public' as const, artwork_path: null })

/** Creator HQ → Music: upload, manage and share your releases. */
export function Music() {
  const { uid, profile } = useAuth()
  const list = useAsync(() => myReleases(uid!), [uid])
  const invites = useAsync(() => mySplitInvites(uid!), [uid])
  const [busy, submit] = useSubmit()
  const respond = (track: string, accept: boolean) => submit(async () => { try { await respondSplit(track, accept); toast(accept ? 'Split accepted' : 'Split declined'); invites.reload() } catch (e) { toast(errMsg(e)) } })
  const releases = list.data ?? []
  const live = releases.filter(r => r.status === 'published').length
  const listen = `/app/u/${profile?.username}/music`

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-bar">
        <p className="t-support grow">Your releases, playable by fans from your profile and Discover.</p>
        <Link className="btn" to={listen}><Headphones size={16} aria-hidden /> Listening page</Link>
        <button className="btn" onClick={() => void shareLink(`Listen to ${profile?.display_name} on VYBE`, `${PUBLIC_ORIGIN}${listen}`)}><Share2 size={16} aria-hidden /> Share</button>
      </div>
      {releases.length > 0 && <Stats items={[{ label: 'Releases', value: releases.length }, { label: 'Published', value: live }, { label: 'Drafts', value: releases.length - live }, { label: 'Splits to answer', value: invites.data?.length ?? 0 }]} />}

      {invites.data && invites.data.length > 0 && (
        <Panel id="mu-inv" title="Splits waiting for you" sub="Accept your share so the release can go out">
          <ul className="list">{invites.data.map(i => (
            <li key={i.track_id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="grow" style={{ minWidth: 0 }}>
                <Link to={`/app/music/r/${i.music_release_tracks!.release_id}`} className="t-name">{i.music_release_tracks!.title}</Link>
                <span className="t-meta" style={{ display: 'block' }}>{i.music_release_tracks!.music_releases!.title} · {SPLIT_ROLES.find(r => r[0] === i.role)?.[1]} · {pct(i.share_bps)}</span>
              </span>
              <button className="btn sm primary" disabled={busy} onClick={() => respond(i.track_id, true)}>Accept</button>
              <button className="btn sm ghost" disabled={busy} onClick={() => respond(i.track_id, false)}>Decline</button>
            </li>))}</ul>
        </Panel>
      )}

      <Uploader onDraft={list.reload} />

      <section aria-labelledby="mu-list">
        <h2 id="mu-list" className="t-section" style={{ marginBottom: 8 }}>Your releases</h2>
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : releases.length === 0 ? (
          <Empty icon={Disc3} title="No releases yet">Upload your first songs or beats above. They stay private until you publish.</Empty>
        ) : <ul className="hq-releases">{releases.map(r => <Card key={r.id} r={r} />)}</ul>}
      </section>
    </div>
  )
}

function Card({ r }: { r: Release }) {
  const art = useSigned(r.artwork_path)
  return (
    <li className="card hq-item">
      <Link to={`/app/music/r/${r.id}`} className="stack" style={{ gap: 0, color: 'inherit', textDecoration: 'none' }}>
        <div className="hq-rel-art">{art ? <img src={art} alt="" /> : <Music2 size={32} aria-hidden />}</div>
        <div className="stack" style={{ padding: 10, gap: 4 }}>
          <span className="t-name clamp-1">{r.title}</span>
          <span className="t-meta">{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]}{r.genre ? ` · ${r.genre}` : ''}</span>
          <span className={`hq-pill${r.status === 'published' ? ' ok' : ''}`}>{r.status === 'published' ? `Published ${r.published_at ? new Date(r.published_at).toLocaleDateString() : ''}` : 'Draft · finish and publish'}</span>
        </div>
      </Link>
    </li>
  )
}

interface Pick_ { file: File; title: string }

/** Choose the audio first; VYBE makes the release, the tracks and your 100% split, then uploads each file. */
function Uploader({ onDraft }: { onDraft: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [picked, setPicked] = useState<Pick_[]>([])
  const [kind, setKind] = useState<ReleaseKind>('single')
  const [title, setTitle] = useState('')
  const [genre, setGenre] = useState('')
  const [progress, setProgress] = useState<{ n: number; pct: number } | null>(null)
  const [busy, submit] = useSubmit()
  const input = useRef<HTMLInputElement>(null)

  const choose = (files: FileList | null) => {
    const all = [...(files ?? [])]
    const ok = all.filter(f => audioExt(f) && f.size <= MAX_AUDIO_MB * 1024 * 1024)
    if (ok.length < all.length) toast(`Only ${Object.keys(AUDIO_EXT).join(', ').toUpperCase()} files up to ${MAX_AUDIO_MB} MB can be added`)
    if (!ok.length) return
    const next = [...picked, ...ok.map(file => ({ file, title: titleFromFile(file.name) }))].slice(0, 50)
    setPicked(next); setKind(kindForCount(next.length)); if (!title) setTitle(next[0].title)
  }

  const go = () => submit(async () => {
    if (!title.trim()) return toast('Give the release a title')
    let id = ''
    try {
      id = await createRelease(draftRelease(kind, title, genre))
      for (const [n, p] of picked.entries()) {
        setProgress({ n, pct: 0 })
        const track = await addTrack(id, n + 1, p.title || `Track ${n + 1}`, uid!)
        await uploadTrackAudio(track, p.file, pc => setProgress({ n, pct: pc }))
      }
      if (picked.length) toast('Uploaded. Add artwork and publish when you’re ready.')
      nav(`/app/music/r/${id}`)
    } catch (e) {
      toast(errMsg(e))
      if (id) { onDraft(); nav(`/app/music/r/${id}`) }      // the draft is kept, so nothing has to be started again
    } finally { setProgress(null) }
  })

  return (
    <Panel id="mu-new" title="New release" sub="Songs or beats: a single, EP or album">
      <button type="button" className="hq-drop" disabled={busy} onClick={() => input.current?.click()}>
        <Upload size={22} aria-hidden /><b>{picked.length ? 'Add more tracks' : 'Upload music'}</b>
        <small>{Object.keys(AUDIO_EXT).join(', ').toUpperCase()} · up to {MAX_AUDIO_MB} MB each · pick several for an EP or album</small>
      </button>
      <input ref={input} id="mu-files" type="file" multiple hidden accept={'audio/*,' + Object.keys(AUDIO_EXT).map(e => `.${e}`).join(',')} onChange={e => { choose(e.target.files); e.target.value = '' }} />
      {picked.length > 0 && (
        <ol className="hq-files">{picked.map((p, i) => (
          <li key={`${p.file.name}-${i}`}>
            <span className="t-meta">{i + 1}</span>
            <input className="input" aria-label={`Title of track ${i + 1}`} maxLength={120} value={p.title} disabled={busy} onChange={e => setPicked(picked.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            {progress?.n === i ? <span className="t-meta" role="status">{progress.pct}%</span>
              : <button type="button" className="icon-btn" aria-label={`Remove ${p.title}`} disabled={busy} onClick={() => setPicked(picked.filter((_, j) => j !== i))}><X size={16} /></button>}
          </li>))}</ol>
      )}
      <div className="hq-three">
        <Field id="mu-k" label="Type"><select id="mu-k" className="input" value={kind} onChange={e => setKind(e.target.value as ReleaseKind)}>{RELEASE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field id="mu-t" label="Title"><input id="mu-t" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></Field>
        <Field id="mu-g" label="Genre (optional)"><input id="mu-g" className="input" maxLength={40} value={genre} onChange={e => setGenre(e.target.value)} /></Field>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {picked.length > 0
          ? <button className="btn primary" disabled={busy} onClick={go}>{progress ? `Uploading ${progress.n + 1} of ${picked.length}…` : `Upload ${picked.length} ${picked.length === 1 ? 'track' : 'tracks'}`}</button>
          : <button className="btn" disabled={busy} onClick={go}>Create draft without files</button>}
      </div>
      <p className="t-meta">Drafts are private to you and the people on your splits. Publishing needs audio on every track; collaborators accept their share first.</p>
    </Panel>
  )
}
