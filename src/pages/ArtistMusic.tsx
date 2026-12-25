import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Music2, Pause, Play, Share2, SkipBack, SkipForward } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { RELEASE_KINDS, fmtDuration, playUrl, publishedReleases, publishedTracks, type PublicTrack, type Release } from '../lib/music'
import { PUBLIC_ORIGIN } from '../lib/native'
import { Empty, ErrorState, Spinner, errMsg, toast, useSigned } from '../ui'
import { shareLink } from '../components/hq/parts'
import '../creator.css'

/** /app/u/:username/music — all of a creator's published songs and beats, played one after another. */
export default function ArtistMusic() {
  const { username } = useParams()
  const d = useAsync(async () => {
    const { data: person, error } = await supabase.from('profiles').select('id,username,display_name').eq('username', (username ?? '').toLowerCase()).maybeSingle()
    if (error) throw error
    if (!person) return null
    const releases = await publishedReleases(person.id)
    return { person: person as { id: string; username: string; display_name: string }, releases, tracks: await publishedTracks(releases) }
  }, [username])
  const name = d.data?.person.display_name || d.data?.person.username || ''
  useEffect(() => { document.title = name ? `${name} · Music · VYBE` : 'Music · VYBE' }, [name])

  const audio = useRef<HTMLAudioElement>(null)
  const [at, setAt] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const wanted = useRef(0)
  const [pick, setPick] = useState<string | null>(null)
  const tracks = d.data?.tracks ?? []
  const play = async (i: number) => {
    const el = audio.current
    if (!el || !tracks[i]) return
    if (i === at) return void (el.paused ? el.play() : el.pause())
    setAt(i); const mine = ++wanted.current
    try {
      const url = await playUrl(tracks[i].id)
      if (mine !== wanted.current) return
      el.src = url; await el.play()
    } catch (e) { toast(errMsg(e)) }
  }

  if (d.loading) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <Empty title="Profile not found">This person doesn’t exist or isn’t available to you.</Empty>
  const { releases } = d.data
  const current = at == null ? null : tracks[at]
  const opened = releases.find(r => r.id === pick) ?? releases.find(r => r.id === current?.release.id) ?? releases[0]

  return (
    <div className="stack am" style={{ gap: 20 }}>
      <header className="hq-bar">
        <Link className="icon-btn" to={`/app/u/${d.data.person.username}`} aria-label="Back to profile"><ArrowLeft size={22} /></Link>
        <div className="grow" style={{ minWidth: 0 }}><h1 className="t-title clamp-1">{name}</h1><p className="t-meta">{releases.length} {releases.length === 1 ? 'release' : 'releases'} · {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}</p></div>
        {tracks.length > 0 && <button className="btn primary" onClick={() => void play(at ?? 0)}>{playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />} {playing ? 'Pause' : 'Play all'}</button>}
        <button className="icon-btn" aria-label="Share this music page" onClick={() => void shareLink(`Listen to ${name} on VYBE`, `${PUBLIC_ORIGIN}/app/u/${d.data!.person.username}/music`)}><Share2 size={18} /></button>
      </header>
      {releases.length === 0 && <Empty title="No music yet">When {name} publishes songs or beats, they play here.</Empty>}
      {RELEASE_KINDS.filter(([k]) => releases.some(r => r.kind === k)).map(([k, label]) => (
        <section key={k} className="am-shelf" aria-label={label}>
          <h2 className="t-section">{label}</h2>
          <ul className="am-rail">{releases.filter(r => r.kind === k).map(r => <li key={r.id}><ReleaseCover r={r} on={r.id === opened?.id} onOpen={() => setPick(r.id)} /></li>)}</ul>
        </section>))}
      {opened && <ReleaseBlock r={opened} tracks={tracks} at={at} playing={playing} play={i => void play(i)} />}
      <audio ref={audio} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { if (at != null && at + 1 < tracks.length) void play(at + 1) }} />
      {current && (
        <div className="am-bar card" role="region" aria-label="Now playing">
          <div className="grow" style={{ minWidth: 0 }}><b className="clamp-1">{current.title}</b><span className="t-meta clamp-1">{current.release.title}</span></div>
          <button className="icon-btn" aria-label="Previous track" disabled={at === 0} onClick={() => void play(at! - 1)}><SkipBack size={18} /></button>
          <button className="icon-btn" aria-label={playing ? 'Pause' : 'Play'} onClick={() => void play(at!)}>{playing ? <Pause size={20} /> : <Play size={20} />}</button>
          <button className="icon-btn" aria-label="Next track" disabled={at === tracks.length - 1} onClick={() => void play(at! + 1)}><SkipForward size={18} /></button>
        </div>
      )}
    </div>
  )
}

function ReleaseCover({ r, on, onOpen }: { r: Release; on: boolean; onOpen: () => void }) {
  const art = useSigned(r.artwork_path)
  return (
    <button type="button" className="am-cover" aria-pressed={on} onClick={onOpen}>
      <span className="am-cover-art">{art ? <img src={art} alt="" loading="lazy" /> : <Music2 size={28} aria-hidden />}</span>
      <b className="clamp-1">{r.title}</b><small>{r.release_date ? new Date(r.release_date).getFullYear() : r.genre ?? ''}</small>
    </button>
  )
}

function ReleaseBlock({ r, tracks, at, playing, play }: { r: Release; tracks: PublicTrack[]; at: number | null; playing: boolean; play: (i: number) => void }) {
  const art = useSigned(r.artwork_path)
  return (
    <section className="card am-release" aria-labelledby={`am-${r.id}`}>
      <Link to={`/app/music/r/${r.id}`} className="am-head">
        <span className="am-art">{art ? <img src={art} alt="" /> : <Music2 size={24} aria-hidden />}</span>
        <span style={{ minWidth: 0 }}><h2 id={`am-${r.id}`} className="t-section clamp-1">{r.title}</h2><span className="t-meta">{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]}{r.genre ? ` · ${r.genre}` : ''}{r.release_date ? ` · ${new Date(r.release_date).getFullYear()}` : ''}</span></span>
      </Link>
      <ol className="am-tracks">{tracks.map((t, i) => t.release_id !== r.id ? null : (
        <li key={t.id}>
          <button type="button" className={i === at ? 'on' : ''} aria-label={`${i === at && playing ? 'Pause' : 'Play'} ${t.title}`} onClick={() => play(i)}>
            {i === at && playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
            <span className="grow clamp-1">{t.title}{t.explicit && <span className="rel-e" aria-label="Explicit">E</span>}</span>
            <span className="t-meta">{fmtDuration(t.duration_ms)}</span>
          </button>
        </li>))}</ol>
    </section>
  )
}
