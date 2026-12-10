import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { RELEASE_KINDS, SPLIT_ROLES, createRelease, myReleases, mySplitInvites, respondSplit, type ReleaseKind } from '../lib/music'
import { pct } from '../lib/commercial'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** Creator HQ → Music: your releases, new releases and the royalty splits others have offered you. */
export function CreatorMusic() {
  const { uid } = useAuth()
  const nav = useNavigate()
  const list = useAsync(() => myReleases(uid!), [uid])
  const invites = useAsync(() => mySplitInvites(uid!), [uid])
  const [kind, setKind] = useState<ReleaseKind>('single')
  const [title, setTitle] = useState('')
  const [genre, setGenre] = useState('')
  const [busy, submit] = useSubmit()
  const create = () => submit(async () => {
    if (!title.trim()) return toast('Give the release a title')
    try { const id = await createRelease({ kind, title, genre, description: '', release_date: null, upc: null, visibility: 'public', artwork_path: null }); nav(`/app/music/r/${id}`) } catch (e) { toast(errMsg(e)) }
  })
  const respond = (track: string, accept: boolean) => submit(async () => { try { await respondSplit(track, accept); toast(accept ? 'Split accepted' : 'Split declined'); invites.reload() } catch (e) { toast(errMsg(e)) } })

  return (
    <div className="stack" style={{ gap: 16 }}>
      {invites.data && invites.data.length > 0 && (
        <section className="card stack" style={{ gap: 8 }} aria-labelledby="mu-inv">
          <h2 id="mu-inv" className="t-section">Splits waiting for you</h2>
          <ul className="list">{invites.data.map(i => (
            <li key={i.track_id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="grow" style={{ minWidth: 0 }}>
                <Link to={`/app/music/r/${i.music_release_tracks!.release_id}`} className="t-name">{i.music_release_tracks!.title}</Link>
                <span className="t-meta" style={{ display: 'block' }}>{i.music_release_tracks!.music_releases!.title} · {SPLIT_ROLES.find(r => r[0] === i.role)?.[1]} · {pct(i.share_bps)}</span>
              </span>
              <button className="btn sm primary" disabled={busy} onClick={() => respond(i.track_id, true)}>Accept</button>
              <button className="btn sm ghost" disabled={busy} onClick={() => respond(i.track_id, false)}>Decline</button>
            </li>))}</ul>
        </section>
      )}

      <section className="card stack" style={{ gap: 10 }} aria-labelledby="mu-new">
        <h2 id="mu-new" className="t-section">New release</h2>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field id="mu-k" label="Type"><select id="mu-k" className="input" value={kind} onChange={e => setKind(e.target.value as ReleaseKind)}>{RELEASE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field id="mu-t" label="Title"><input id="mu-t" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></Field>
          <Field id="mu-g" label="Genre (optional)"><input id="mu-g" className="input" maxLength={40} value={genre} onChange={e => setGenre(e.target.value)} /></Field>
          <button className="btn primary" disabled={busy} onClick={create}>Create draft</button>
        </div>
        <p className="t-meta">Drafts are private to you and the people on your splits. You publish when every track has audio and everyone has accepted their share.</p>
      </section>

      <section className="stack" style={{ gap: 8 }} aria-labelledby="mu-list">
        <h2 id="mu-list" className="t-section">Your releases</h2>
        {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : list.data!.length === 0 ? <Empty title="No releases yet">Create a single, EP or album above.</Empty> : (
          <ul className="list">{list.data!.map(r => (
            <li key={r.id} className="item row" style={{ gap: 8 }}>
              <Link to={`/app/music/r/${r.id}`} className="grow" style={{ minWidth: 0 }}><span className="t-name clamp-1" style={{ display: 'block' }}>{r.title}</span>
                <span className="t-meta">{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]} · {r.status === 'published' ? `Published ${r.published_at ? new Date(r.published_at).toLocaleDateString() : ''}` : 'Draft'}</span></Link>
            </li>))}</ul>
        )}
      </section>
    </div>
  )
}
