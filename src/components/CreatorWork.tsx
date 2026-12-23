import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { BadgeCheck, ExternalLink, FileText, Image as ImageIcon, Link2, Video } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import { HIGHLIGHTS, creatorTrust, listHighlights, listRecommendations, writeRecommendation, years, type Recommendation } from '../lib/career'
import { fmtLength, listServices, type Service } from '../lib/bookings'
import { fmtStageWhen, myStreams, type Stage as Stream } from '../lib/stage'
import { money } from '../lib/tickets'
import { FONT_STACK, OPEN_TO, getBrandKit, getCreator, type PortfolioItem, getCreatorDisciplines, listCredits, listDisciplines, listPortfolio } from '../lib/creator'
import { publishedReleases, RELEASE_KINDS, type Release } from '../lib/music'
import { Music2 } from 'lucide-react'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'

/** Does this person have a creator page the viewer may see? (Row security answers; null = none or hidden.) */
export const useCreatorPage = (userId?: string) => useAsync(() => (userId ? getCreator(userId) : Promise.resolve(null)), [userId])

/** The "Work" tab on a profile: the creator's public page, as far as the database lets this viewer see it. */
export function CreatorWork({ userId, name, owner }: { userId: string; name: string; owner: boolean }) {
  const d = useAsync(async () => {
    const [c, mine, all, kit, items, credits, releases] = await Promise.all([getCreator(userId), getCreatorDisciplines(userId), listDisciplines(), getBrandKit(userId), listPortfolio(userId), listCredits(userId), publishedReleases(userId)])
    // Extras: each is left out, never an error, if the server has nothing to say.
    const [trust, highlights, recs, services, lives] = c ? await Promise.all([
      creatorTrust(userId).catch(() => null), listHighlights(userId).catch(() => null), listRecommendations(userId).catch(() => null),
      c.open_to.includes('bookings') ? listServices(userId).then(x => x.filter(s => s.active)).catch(() => []) : Promise.resolve([] as Service[]),
      myStreams(userId).then(x => x.filter(s => s.status === 'scheduled' || s.status === 'live')).catch(() => [] as Stream[]),
    ]) : [null, null, null, [] as Service[], [] as Stream[]]
    return { c, mine, all, kit, items, credits, releases, trust, highlights, recs, services, lives }
  }, [userId])
  const logo = useSigned(d.data?.kit?.logo_path)
  const { profile } = useAuth()
  const [filter, setFilter] = useState('')
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { c, mine, all, kit, items, credits, releases, trust, highlights, recs, services, lives } = d.data!
  if (!c) return <Empty title="No creator page">{owner ? <Link to="/app/hq">Set up Creator HQ</Link> : `${name} hasn’t shared a creator page with you.`}</Empty>
  const label = (s: string) => all.find(x => x.slug === s)?.label ?? s
  const [fg, bg] = [kit?.palette[0], kit?.palette[1]]
  const used = [...new Set(items.map(i => i.discipline).filter(Boolean))] as string[]
  const featured = items.filter(i => i.featured)
  const rest = items.filter(i => !i.featured && (!filter || i.discipline === filter))
  const published = (recs ?? []).filter(r => r.status === 'published')
  const proof = trust ? [
    trust.completed_bookings > 0 && [trust.completed_bookings, trust.completed_bookings === 1 ? 'booking done' : 'bookings done'],
    trust.confirmed_credits > 0 && [trust.confirmed_credits, trust.confirmed_credits === 1 ? 'confirmed credit' : 'confirmed credits'],
    trust.published_releases > 0 && [trust.published_releases, trust.published_releases === 1 ? 'release' : 'releases'],
    trust.stages_held > 0 && [trust.stages_held, trust.stages_held === 1 ? 'stage held' : 'stages held'],
    trust.recommendations > 0 && [trust.recommendations, trust.recommendations === 1 ? 'recommendation' : 'recommendations'],
    trust.member_since && [new Date(trust.member_since).getFullYear(), 'on VYBE since'],
  ].filter(Boolean) as [number, string][] : []

  const piece = (it: PortfolioItem) => (
    <li key={it.id} className="card hq-item">
      <PortfolioThumb it={it} />
      <div style={{ padding: 10 }}><span className="t-name clamp-1" style={{ display: 'block' }}>{it.title}</span>
        {(it.role || it.client || it.year) && <span className="t-meta clamp-1">{[it.role, it.client, it.year].filter(Boolean).join(' · ')}</span>}
        {it.description && <span className="t-meta clamp-2">{it.description}</span>}
        {Boolean(it.tags?.length) && <span className="hq-tags">{it.tags!.map(t => <i key={t}>{t}</i>)}</span>}
      </div>
    </li>
  )

  return (
    <div className="stack igpad hq-work" style={{ gap: 20 }}>
      <header className="hq-preview" style={{ background: bg ?? undefined, color: fg ?? undefined }}>
        {logo && <img src={logo} alt={`${name} logo`} className="hq-logo" />}
        <div style={{ fontFamily: kit ? FONT_STACK[kit.heading_font] : undefined, fontSize: 22, fontWeight: 800 }}>{c.headline || name}</div>
        {kit?.tagline && <div style={{ fontFamily: FONT_STACK[kit.body_font], opacity: 0.85 }}>{kit.tagline}</div>}
      </header>
      {proof.length > 0 && <ul className="hq-proof" aria-label="Track record">{proof.map(([n, l]) => <li key={l}><b>{n}</b><span>{l}</span></li>)}</ul>}
      {mine.length > 0 && <div className="chips" aria-label="Disciplines">{mine.map(m => <span key={m.discipline} className={`chip${m.is_primary ? ' on' : ''}`}>{label(m.discipline)}</span>)}</div>}
      {c.about && <p style={{ whiteSpace: 'pre-wrap' }}>{c.about}</p>}
      {c.open_to.length > 0 && <p className="t-meta">Open to {c.open_to.map(o => OPEN_TO.find(x => x[0] === o)?.[1].toLowerCase()).join(', ')}</p>}
      {owner && <Link className="btn" to="/app/hq">Manage in Creator HQ</Link>}

      {lives.length > 0 && (
        <section aria-labelledby="w-lv">
          <h2 id="w-lv" className="t-section" style={{ marginBottom: 8 }}>Live and coming up</h2>
          <ul className="hq-rows">{lives.map(l => (
            <li key={l.id} className="hq-row">
              <Link to={l.access === 'paid' ? `/app/stage/${l.id}` : `/app/live/${l.id}`} className="hq-row-main"><span className="t-name clamp-1">{l.title}</span><span className="t-meta">{fmtStageWhen(l)}{l.access === 'paid' ? ` · Pass ${money(l.price_cents ?? 0)}` : ''}</span></Link>
              <Link className="btn sm" to={l.access === 'paid' ? `/app/stage/${l.id}` : `/app/live/${l.id}`}>{l.status === 'live' ? 'Watch' : l.access === 'paid' ? 'Get a pass' : 'Details'}</Link>
            </li>))}</ul>
        </section>
      )}
      {services.length > 0 && (
        <section aria-labelledby="w-sv">
          <h2 id="w-sv" className="t-section" style={{ marginBottom: 8 }}>Services</h2>
          <ul className="hq-services">{services.map(s => (
            <li key={s.id} className="hq-service">
              <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}><b className="grow">{s.title}</b><span className="hq-price">{s.price_cents == null ? 'Price on request' : money(s.price_cents)}</span></div>
              <p className="t-meta">{fmtLength(s.duration_minutes)}</p>
              {s.description && <p className="t-support clamp-2">{s.description}</p>}
              {!owner && <BookLink service={s.id} />}
            </li>))}</ul>
        </section>
      )}
      {releases.length > 0 && (
        <section aria-labelledby="w-mu">
          <div className="row" style={{ gap: 8, marginBottom: 8 }}><h2 id="w-mu" className="t-section grow">Music</h2><ListenLink /></div>
          <ul className="hq-releases">{releases.map(r => <ReleaseCard key={r.id} r={r} />)}</ul>
        </section>
      )}
      {featured.length > 0 && (
        <section aria-labelledby="w-ft">
          <h2 id="w-ft" className="t-section" style={{ marginBottom: 8 }}>Featured work</h2>
          <ul className="hq-portfolio featured">{featured.map(piece)}</ul>
        </section>
      )}
      <section aria-labelledby="w-pf">
        <h2 id="w-pf" className="t-section" style={{ marginBottom: 8 }}>Portfolio</h2>
        {used.length > 1 && <div className="chips" role="group" aria-label="Filter portfolio" style={{ marginBottom: 8 }}>
          {['', ...used].map(u => <button key={u || 'all'} type="button" className={`chip${filter === u ? ' on' : ''}`} aria-pressed={filter === u} onClick={() => setFilter(u)}>{u ? label(u) : 'All'}</button>)}
        </div>}
        {items.length === 0 ? <p className="t-support">Nothing here yet.</p> : <ul className="hq-portfolio">{rest.map(piece)}</ul>}
      </section>
      {credits.length > 0 && (
        <section aria-labelledby="w-cr">
          <h2 id="w-cr" className="t-section" style={{ marginBottom: 8 }}>Credits</h2>
          <ul className="hq-rows">{credits.map(x => (
            <li key={x.id} className="hq-row">
              <span className="hq-row-main"><span className="t-name">{x.title}{x.confirmed_at && <BadgeCheck size={16} aria-label="Confirmed by the organisation" className="hq-ok" />}</span>
                <span className="t-meta" style={{ display: 'block' }}>{[x.role, x.organizations ? x.organizations.name : x.organisation_name, x.year].filter(Boolean).join(' · ')}</span></span>
              {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${x.title}`}><ExternalLink size={16} /></a>}
            </li>))}</ul>
        </section>
      )}
      {(highlights?.length ?? 0) > 0 && HIGHLIGHTS.map(h => {
        const rows = highlights!.filter(x => x.kind === h.kind)
        if (!rows.length) return null
        return (
          <section key={h.kind} aria-labelledby={`w-${h.kind}`}>
            <h2 id={`w-${h.kind}`} className="t-section" style={{ marginBottom: 8 }}>{h.plural}</h2>
            {h.kind === 'skill' ? <div className="chips">{rows.map(r => <span key={r.id} className="chip">{r.title}{r.year_from ? ` · since ${r.year_from}` : ''}</span>)}</div> : (
              <ul className="hq-rows">{rows.map(r => (
                <li key={r.id} className="hq-row">
                  <span className="hq-row-main"><span className="t-name">{r.title}</span><span className="t-meta" style={{ display: 'block' }}>{[r.organisation, years(r)].filter(Boolean).join(' · ')}</span>{r.description && <span className="t-meta" style={{ display: 'block' }}>{r.description}</span>}</span>
                  {r.url && <a className="icon-btn" href={r.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${r.title}`}><ExternalLink size={16} /></a>}
                </li>))}</ul>
            )}
          </section>)
      })}
      {recs !== null && (!owner || published.length > 0) && <Recommendations userId={userId} name={name} owner={owner} rows={published} requested={recs.some(r => r.status === 'requested' && r.author === profile?.id)} reload={d.reload} />}
    </div>
  )
}

// The Work tab lives on /app/u/:username, so the address already says whose page this is.
function BookLink({ service }: { service: string }) {
  const { username } = useParams()
  return username ? <Link className="btn sm primary" to={`/app/book/${username}?service=${service}`}>Request this</Link> : null
}
function ListenLink() {
  const { username } = useParams()
  return username ? <Link className="btn sm" to={`/app/u/${username}/music`}>Listen to all</Link> : null
}

function Recommendations({ userId, name, owner, rows, requested, reload }: { userId: string; name: string; owner: boolean; rows: Recommendation[]; requested: boolean; reload: () => void }) {
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState(false)
  const [relationship, setRelationship] = useState('')
  const [body, setBody] = useState('')
  const [busy, submit] = useSubmit()
  const asked = params.get('recommend') === '1'
  useEffect(() => { if (asked && !owner) setOpen(true) }, [asked, owner])
  const close = () => { setOpen(false); if (asked) { params.delete('recommend'); setParams(params, { replace: true }) } }
  const send = () => submit(async () => {
    if (body.trim().length < 20) return toast('Write at least 20 characters')
    try { await writeRecommendation(userId, relationship.trim(), body.trim()); toast(`Sent to ${name} to publish`); setBody(''); close(); reload() } catch (e) { toast(errMsg(e)) }
  })
  return (
    <section aria-labelledby="w-rc">
      <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        <h2 id="w-rc" className="t-section grow">Recommendations</h2>
        {!owner && <button type="button" className={`btn sm${requested ? ' primary' : ''}`} onClick={() => setOpen(true)}>Write a recommendation</button>}
      </div>
      {rows.length === 0 ? <p className="t-support">Worked with {name}? Be the first to vouch for them.</p> : (
        <ul className="hq-recs">{rows.map(r => (
          <li key={r.id}>
            <blockquote>{r.body}</blockquote>
            <div className="row" style={{ gap: 8 }}>
              <Avatar path={r.person?.avatar_path ?? null} uid={r.author} name={r.person?.display_name || r.person?.username || 'Member'} />
              <div>{r.person ? <Link to={`/app/u/${r.person.username}`}><b>{r.person.display_name || r.person.username}</b></Link> : <b>Member</b>}<span className="t-meta" style={{ display: 'block' }}>{r.relationship}</span></div>
            </div>
          </li>))}</ul>
      )}
      {open && (
        <Sheet title={`Recommend ${name}`} onClose={close}>
          <div className="stack" style={{ gap: 12 }}>
            <p className="t-meta">{name} chooses whether it appears on their page.</p>
            <Field id="rc-r" label="How do you know them?"><input id="rc-r" className="input" maxLength={80} value={relationship} onChange={e => setRelationship(e.target.value)} placeholder="e.g. Booked them for our wedding" /></Field>
            <Field id="rc-b" label="Your recommendation" hint={`${body.length}/800`}><textarea id="rc-b" className="input" rows={5} maxLength={800} value={body} onChange={e => setBody(e.target.value)} /></Field>
            <div className="row" style={{ gap: 8 }}><button type="button" className="btn primary" disabled={busy} onClick={send}>Send</button><button type="button" className="btn ghost" onClick={close}>Cancel</button></div>
          </div>
        </Sheet>
      )}
    </section>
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
