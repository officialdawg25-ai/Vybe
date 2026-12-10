import { Link } from 'react-router-dom'
import { BadgeCheck, ExternalLink, FileText, Image as ImageIcon, Link2, Video } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { FONT_STACK, OPEN_TO, getBrandKit, getCreator, type PortfolioItem, getCreatorDisciplines, listCredits, listDisciplines, listPortfolio } from '../lib/creator'
import { publishedReleases, RELEASE_KINDS, type Release } from '../lib/music'
import { Music2 } from 'lucide-react'
import { Empty, ErrorState, Spinner, useSigned } from '../ui'

/** Does this person have a creator page the viewer may see? (Row security answers; null = none or hidden.) */
export const useCreatorPage = (userId?: string) => useAsync(() => (userId ? getCreator(userId) : Promise.resolve(null)), [userId])

/** The "Work" tab on a profile: brand header, disciplines, portfolio and credits, as the database lets the viewer see them. */
export function CreatorWork({ userId, name, owner }: { userId: string; name: string; owner: boolean }) {
  const d = useAsync(async () => {
    const [c, mine, all, kit, items, credits, releases] = await Promise.all([getCreator(userId), getCreatorDisciplines(userId), listDisciplines(), getBrandKit(userId), listPortfolio(userId), listCredits(userId), publishedReleases(userId)])
    return { c, mine, all, kit, items, credits, releases }
  }, [userId])
  const logo = useSigned(d.data?.kit?.logo_path)
  if (d.loading) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { c, mine, all, kit, items, credits, releases } = d.data!
  if (!c) return <Empty title="No creator page">{owner ? <Link to="/app/hq">Set up Creator HQ</Link> : `${name} hasn’t shared a creator page with you.`}</Empty>
  const label = (s: string) => all.find(x => x.slug === s)?.label ?? s
  const [fg, bg] = [kit?.palette[0], kit?.palette[1]]

  return (
    <div className="stack igpad hq-work" style={{ gap: 16 }}>
      <header className="hq-preview" style={{ background: bg ?? undefined, color: fg ?? undefined }}>
        {logo && <img src={logo} alt={`${name} logo`} className="hq-logo" />}
        <div style={{ fontFamily: kit ? FONT_STACK[kit.heading_font] : undefined, fontSize: 22, fontWeight: 800 }}>{c.headline || name}</div>
        {kit?.tagline && <div style={{ fontFamily: FONT_STACK[kit.body_font], opacity: 0.85 }}>{kit.tagline}</div>}
      </header>
      {mine.length > 0 && <div className="chips" aria-label="Disciplines">{mine.map(m => <span key={m.discipline} className={`chip${m.is_primary ? ' on' : ''}`}>{label(m.discipline)}</span>)}</div>}
      {c.about && <p style={{ whiteSpace: 'pre-wrap' }}>{c.about}</p>}
      {c.open_to.length > 0 && <p className="t-meta">Open to {c.open_to.map(o => OPEN_TO.find(x => x[0] === o)?.[1].toLowerCase()).join(', ')}</p>}
      {owner && <Link className="btn" to="/app/hq">Manage in Creator HQ</Link>}

      {releases.length > 0 && (
        <section aria-labelledby="w-mu">
          <h2 id="w-mu" className="t-section" style={{ marginBottom: 8 }}>Music</h2>
          <ul className="hq-releases">{releases.map(r => <ReleaseCard key={r.id} r={r} />)}</ul>
        </section>
      )}
      <section aria-labelledby="w-pf">
        <h2 id="w-pf" className="t-section" style={{ marginBottom: 8 }}>Portfolio</h2>
        {items.length === 0 ? <p className="t-support">Nothing here yet.</p> : (
          <ul className="hq-portfolio">{items.map(it => (
            <li key={it.id} className="card hq-item">
              <PortfolioThumb it={it} />
              <div style={{ padding: 10 }}><span className="t-name clamp-1" style={{ display: 'block' }}>{it.title}</span>{it.description && <span className="t-meta clamp-2">{it.description}</span>}</div>
            </li>))}</ul>
        )}
      </section>
      {credits.length > 0 && (
        <section aria-labelledby="w-cr">
          <h2 id="w-cr" className="t-section" style={{ marginBottom: 8 }}>Credits</h2>
          <ul className="list">{credits.map(x => (
            <li key={x.id} className="item row" style={{ gap: 8 }}>
              <span className="grow"><span className="t-name">{x.title}</span>{x.confirmed_at && <BadgeCheck size={16} aria-label="Confirmed by the organisation" className="hq-ok" />}
                <span className="t-meta" style={{ display: 'block' }}>{[x.role, x.organizations ? x.organizations.name : x.organisation_name, x.year].filter(Boolean).join(' · ')}</span></span>
              {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${x.title}`}><ExternalLink size={16} /></a>}
            </li>))}</ul>
        </section>
      )}
    </div>
  )
}

export function PortfolioThumb({ it }: { it: PortfolioItem }) {
  const url = useSigned(it.kind === 'image' || it.kind === 'video' ? it.media_path : null)
  if (it.kind === 'image') return url ? <img className="hq-thumb" src={url} alt={it.title} loading="lazy" /> : <div className="hq-thumb hq-thumb-icon"><ImageIcon aria-hidden /></div>
  if (it.kind === 'video') return url ? <video className="hq-thumb" src={url} muted playsInline preload="metadata" controls aria-label={it.title} /> : <div className="hq-thumb hq-thumb-icon"><Video aria-hidden /></div>
  if (it.kind === 'post') return <Link className="hq-thumb hq-thumb-icon" to={`/app/posts/${it.post_id}`} aria-label={`Open post: ${it.title}`}><FileText aria-hidden /></Link>
  let host = ''
  try { host = new URL(it.url!).hostname } catch { /* stored urls are validated */ }
  return <a className="hq-thumb hq-thumb-icon" href={it.url!} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link: ${it.title}`}><Link2 aria-hidden /><span className="t-meta">{host}</span></a>
}


function ReleaseCard({ r }: { r: Release }) {
  const art = useSigned(r.artwork_path)
  return (
    <li className="card hq-item">
      <Link to={`/app/music/r/${r.id}`} className="stack" style={{ gap: 0 }}>
        <div className="hq-rel-art">{art ? <img src={art} alt="" /> : <Music2 size={32} aria-hidden />}</div>
        <div style={{ padding: 10 }}><span className="t-name clamp-1" style={{ display: 'block' }}>{r.title}</span>
          <span className="t-meta">{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]}{r.release_date ? ` · ${new Date(r.release_date).getFullYear()}` : ''}</span></div>
      </Link>
    </li>
  )
}
