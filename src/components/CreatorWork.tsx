import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BadgeCheck, CalendarCheck, CheckCircle2, Circle, ExternalLink, FileText, Image as ImageIcon, Link2, MessageCircle, Music2, Play, Plus, Quote, Radio, Share2, ShieldCheck, Video } from 'lucide-react'
import { useAsync, useSubmit } from '../lib/hooks'
import { useAuth } from '../auth/AuthProvider'
import CollabSheet from './profile/CollabSheet'
import { COLLAB_TYPES, type CollabType } from '../lib/collab'
import { HIGHLIGHTS, creatorTrust, listHighlights, listRecommendations, writeRecommendation, years, type Recommendation } from '../lib/career'
import { fmtStageWhen, myStreams, type Stage as Stream } from '../lib/stage'
import { FONT_STACK, OPEN_TO, getBrandKit, getCreator, type CareerCredit, type PortfolioItem, getCreatorDisciplines, listCredits, listDisciplines, listPortfolio } from '../lib/creator'
import { publishedReleases, RELEASE_KINDS, type Release } from '../lib/music'
import { fmtLength, listServices, type Service } from '../lib/bookings'
import { participation } from '../lib/network'
import { loadWorld } from '../lib/verify'
import { isMissingSchema, money } from '../lib/tickets'
import { supabase } from '../lib/supabase'
import { artStyle, useArtwork } from '../lib/imgCache'
import { isStreamPath } from '../lib/stream'
import { PostMedia } from './PostMedia'
import { Avatar, Empty, ErrorState, Field, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'
import '../creator.css'
import './work.css'

/** Does this person have a creator page the viewer may see? (Row security answers; null = none or hidden.) */
export const useCreatorPage = (userId?: string) => useAsync(() => (userId ? getCreator(userId) : Promise.resolve(null)), [userId])

type PostMediaRow = { id: string; media_path: string | null; media_type: 'image' | 'video' | null }
type Shown = PortfolioItem & { post?: PostMediaRow | null }

/** What a portfolio piece shows as its picture: the file itself, a stream video's still, or the linked post's media. */
function mediaOf(it: Shown): { path: string | null; type: 'image' | 'video' | null; still: string | null } {
  const path = it.kind === 'post' ? it.post?.media_path ?? null : it.kind === 'image' || it.kind === 'video' ? it.media_path : null
  const type = it.kind === 'post' ? it.post?.media_type ?? null : it.kind === 'image' ? 'image' : it.kind === 'video' ? 'video' : null
  const still = !path ? null : type === 'image' ? path : isStreamPath(path) && !path.endsWith('.jpg') ? `${path}.jpg` : null
  return { path, type, still }
}

/**
 * The "Work" tab: a portfolio someone can be trusted and booked from. In order of what a visitor needs:
 * 1. who they are as a creator (disciplines and since when, in their own brand colours, kept quiet),
 * 2. proof from records VYBE holds (credits organisations confirmed, bookings delivered, checks by VYBE): counts, never scores,
 * 3. the next step (book, talk about a collaboration, share), and what they offer with real prices,
 * 4. the work itself, media first, filterable by discipline, then music, then who they have worked with.
 * Everything is what row security lets this viewer see; a part with nothing in it is not shown.
 */
export function CreatorWork({ userId, name, owner, username }: { userId: string; name: string; owner: boolean; username?: string }) {
  const d = useAsync(async () => {
    const [c, mine, all, kit, items, credits, releases, services, facts, world] = await Promise.all([
      getCreator(userId), getCreatorDisciplines(userId), listDisciplines(), getBrandKit(userId), listPortfolio(userId), listCredits(userId), publishedReleases(userId),
      listServices(userId).catch(() => [] as Service[]), participation(userId).catch(() => null), loadWorld(userId).catch(() => null),
    ])
    // Pieces that are posts show the post's own picture or video (only posts this viewer may open come back).
    const postIds = items.filter(i => i.kind === 'post' && i.post_id).map(i => i.post_id!)
    const posts = postIds.length ? (await supabase.from('posts').select('id,media_path,media_type').in('id', postIds)).data as PostMediaRow[] | null : null
    const byId = new Map((posts ?? []).map(p => [p.id, p]))
    const shown: Shown[] = items.map(i => ({ ...i, post: i.post_id ? byId.get(i.post_id) ?? null : undefined }))
    // Career extras and stages: each is left out, never an error, if the server has nothing to say.
    const [trust, highlights, recs, lives] = c ? await Promise.all([
      creatorTrust(userId).catch(() => null), listHighlights(userId).catch(() => null), listRecommendations(userId).catch(() => null),
      myStreams(userId).then(x => x.filter(s => s.status === 'scheduled' || s.status === 'live')).catch(() => [] as Stream[]),
    ]) : [null, null, null, [] as Stream[]]
    return { c, mine, all, kit, items: shown, credits, releases, services: services.filter(s => s.active), facts, creds: world?.credentials ?? [], trust, highlights, recs, lives }
  }, [userId])
  const { profile } = useAuth()
  const logo = useSigned(d.data?.kit?.logo_path)
  const [params, setParams] = useSearchParams()
  const [disc, setDisc] = useState(() => params.get('d') ?? '')
  const view = params.get('v') === 'music' ? 'music' : params.get('v') === 'stage' ? 'stage' : 'work'
  const setView = (v: string) => setParams(q => { const n = new URLSearchParams(q); if (v === 'work') n.delete('v'); else n.set('v', v); return n }, { replace: true })
  const [collabAt, setCollabAt] = useState<{ start?: CollabType } | null>(null)
  const [types, setTypes] = useState<string[] | null>(null)
  const [open, setOpen] = useState<Shown | null>(null)
  const label = (s: string) => d.data?.all.find(x => x.slug === s)?.label ?? s

  const groups = useMemo(() => {
    const out = new Map<string, CareerCredit[]>()
    for (const x of d.data?.credits ?? []) { const k = x.year ? String(x.year) : 'Other'; out.set(k, [...(out.get(k) ?? []), x]) }
    return [...out.entries()].sort((a, b) => (b[0] === 'Other' ? -1 : a[0] === 'Other' ? 1 : Number(b[0]) - Number(a[0])))
  }, [d.data?.credits])

  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const { c, mine, kit, items, credits, releases, services, facts, creds, trust, highlights, recs, lives } = d.data!
  if (!c) return <Empty title="No creator page">{owner ? <Link to="/app/hq">Set up Creator HQ</Link> : `${name} hasn’t shared a creator page with you.`}</Empty>

  const [fg, bg] = [kit?.palette[0], kit?.palette[1]]
  const primary = mine.find(m => m.is_primary) ?? mine[0]
  const since = mine.map(m => m.since_year).filter((y): y is number => !!y).sort()[0]
  const confirmed = credits.filter(x => x.confirmed_at)
  const partners = [...new Map(confirmed.filter(x => x.organizations).map(x => [x.organizations!.slug, x.organizations!])).values()]
  const takesBookings = c.open_to.includes('bookings')
  const disciplinesInWork = [...new Set(items.map(i => i.discipline).filter((x): x is string => !!x))]
  // Pieces the creator featured lead; the rest keep their order.
  const work = (disc ? items.filter(i => i.discipline === disc) : [...items]).sort((a, b) => Number(!!b.featured) - Number(!!a.featured))
  const published = (recs ?? []).filter(r => r.status === 'published')
  const [feature, ...more] = work
  const fromPrice = services.map(s => s.price_cents).filter((p): p is number => p != null && p > 0).sort((a, b) => a - b)[0]

  const proof = [
    facts?.bookings_delivered ? { n: facts.bookings_delivered, t: facts.bookings_delivered === 1 ? 'booking delivered' : 'bookings delivered', i: CalendarCheck } : null,
    confirmed.length ? { n: confirmed.length, t: confirmed.length === 1 ? 'credit confirmed' : 'credits confirmed', i: BadgeCheck } : null,
    creds.length ? { n: creds.length, t: creds.length === 1 ? 'check by VYBE' : 'checks by VYBE', i: ShieldCheck } : null,
    published.length ? { n: published.length, t: published.length === 1 ? 'recommendation' : 'recommendations', i: Quote } : null,
  ].filter(Boolean) as { n: number; t: string; i: typeof CalendarCheck }[]
  const held = trust?.stages_held ?? 0
  const views = [
    ['work', items.length, items.length === 1 ? 'piece of work' : 'pieces of work', ImageIcon],
    ['music', releases.length, releases.length === 1 ? 'release' : 'releases', Music2],
    ['stage', held, held === 1 ? 'stage held' : 'stages held', Radio],
  ] as const
  const chosenTypes: string[] = types ?? c.collab_types ?? []
  const toggleType = async (k: string) => {
    const next = chosenTypes.includes(k) ? chosenTypes.filter(x => x !== k) : [...chosenTypes, k]
    setTypes(next)
    const open_to = next.length && !c.open_to.includes('collaborations') ? [...c.open_to, 'collaborations'] : c.open_to
    const { error } = await supabase.from('creator_profiles').update({ collab_types: next, open_to }).eq('user_id', userId)
    if (error) { setTypes(chosenTypes); toast(isMissingSchema(error) ? 'This needs the latest VYBE update on the server.' : errMsg(error)) }
  }

  const share = async () => {
    const url = `${location.origin}/app/u/${username ?? ''}?tab=work`
    try {
      if (navigator.share) await navigator.share({ title: `${name} · Work on VYBE`, url })
      else { await navigator.clipboard.writeText(url); toast('Link to this portfolio copied') }
    } catch (e) { if ((e as DOMException)?.name !== 'AbortError') toast('Couldn’t share from here. Copy the address instead.') }
  }

  const steps = owner ? [
    { done: items.length > 0, t: 'Add your best work, photos or videos first', to: '/app/hq?tab=portfolio' },
    { done: credits.length > 0, t: 'List who you’ve worked with', to: '/app/hq?tab=career' },
    { done: confirmed.length > 0, t: 'Ask a page you worked with to confirm a credit', to: '/app/hq?tab=career' },
    { done: services.length > 0, t: 'Say what you offer and for how much', to: '/app/hq?tab=bookings' },
    { done: takesBookings, t: 'Turn on bookings so people can book and pay in the app', to: '/app/hq?tab=overview' },
  ] : []
  const left = steps.filter(s => !s.done)

  return (
    <div className="wk igpad">
      {/* 1. Identity: their brand, kept calm so the work leads. */}
      <header className="wk-id" style={{ ['--wk-bg' as string]: bg ?? undefined, ['--wk-fg' as string]: fg ?? undefined }}>
        <span className="wk-mark" aria-hidden>{logo ? <img src={logo} alt="" /> : (name.trim().charAt(0) || '?').toUpperCase()}</span>
        <div className="wk-id-copy">
          {primary && <p className="wk-kicker">{[label(primary.discipline), ...mine.filter(m => m !== primary).slice(0, 2).map(m => label(m.discipline))].join(' · ')}{since ? ` · since ${since}` : ''}</p>}
          <h2 className="wk-headline" style={{ fontFamily: kit ? FONT_STACK[kit.heading_font] : undefined }}>{c.headline || name}</h2>
          {kit?.tagline && <p className="wk-tagline" style={{ fontFamily: kit ? FONT_STACK[kit.body_font] : undefined }}>{kit.tagline}</p>}
        </div>
      </header>
      {c.open_to.length > 0 && (
        <ul className="wk-open" aria-label="Open to">{c.open_to.map(o => <li key={o}><span className="wk-dot" aria-hidden />{OPEN_TO.find(x => x[0] === o)?.[1]}</li>)}</ul>
      )}

      {/* 2. Proof: real counts from records. */}
      {proof.length > 0 && (
        <ul className="wk-proof" aria-label="Proof of work">{proof.map(p => <li key={p.t}><p.i size={16} aria-hidden /><b>{p.n}</b><span>{p.t}</span></li>)}</ul>
      )}

      {/* 3. Next step. */}
      {owner ? (
        <div className="wk-cta">
          <Link className="btn primary" to="/app/hq?tab=portfolio"><Plus size={16} aria-hidden /> Add work</Link>
          <Link className="btn" to="/app/hq">Creator HQ</Link>
          <button type="button" className="btn icon-only" onClick={share} aria-label="Share your portfolio"><Share2 size={18} aria-hidden /></button>
        </div>
      ) : (
        <div className="wk-cta">
          {takesBookings && username && <Link className="btn primary" to={`/app/book/${username}`}><CalendarCheck size={16} aria-hidden /> Book {fromPrice ? `· from ${money(fromPrice)}` : ''}</Link>}
          <button type="button" className={`btn${takesBookings ? '' : ' primary'}`} onClick={() => setCollabAt({})}><MessageCircle size={16} aria-hidden /> Collaborate</button>
          <button type="button" className="btn icon-only" onClick={share} aria-label={`Share ${name}’s portfolio`}><Share2 size={18} aria-hidden /></button>
        </div>
      )}

      {owner && left.length > 0 && (
        <section className="wk-steps" aria-labelledby="wk-steps-h">
          <h3 id="wk-steps-h">Make your work easier to trust <span className="t-meta">{steps.length - left.length} of {steps.length}</span></h3>
          <ul>{steps.map(s => <li key={s.t} className={s.done ? 'done' : ''}>{s.done ? <CheckCircle2 size={16} aria-hidden /> : <Circle size={16} aria-hidden />}{s.done ? <span>{s.t}</span> : <Link to={s.to}>{s.t}</Link>}</li>)}</ul>
        </section>
      )}

      {/* Services with real prices: one tap into booking that service. */}
      {services.length > 0 && (
        <section className="wk-sec" aria-labelledby="wk-svc">
          <h3 id="wk-svc" className="wk-h">What {owner ? 'you offer' : `${name.split(' ')[0]} offers`}</h3>
          <ul className="wk-svcs" aria-label="Services">{services.map(s => (
            <li key={s.id} className="wk-svc">
              <div className="wk-svc-copy"><b>{s.title}</b>{s.description && <p className="clamp-2">{s.description}</p>}<small>{fmtLength(s.duration_minutes)}</small></div>
              <div className="wk-svc-side">
                <b className="wk-price">{s.price_cents != null && s.price_cents > 0 ? money(s.price_cents) : 'Ask for a quote'}</b>
                {!owner && takesBookings && username && <Link className="btn sm" to={`/app/book/${username}?service=${s.id}`}>Book this</Link>}
              </div>
            </li>))}</ul>
        </section>
      )}

      {(owner || chosenTypes.length > 0) && (
        <section className="wk-sec" aria-labelledby="wk-collab">
          <h3 id="wk-collab" className="wk-h">{owner ? 'Collaborations you’re open to' : 'Collaborate on'}</h3>
          <div className="wk-collabs">{COLLAB_TYPES.filter(t => owner || chosenTypes.includes(t[0])).map(([k, l]) => owner
            ? <button key={k} type="button" className="chip" aria-pressed={chosenTypes.includes(k)} onClick={() => void toggleType(k)}>{l}</button>
            : <button key={k} type="button" className="chip" onClick={() => setCollabAt({ start: k })}>{l}</button>)}</div>
          {owner && <p className="t-meta">Visitors tap one and get a message ready to send you.</p>}
        </section>
      )}

      <div className="wk-views" role="tablist" aria-label="Work, music and stages">
        {views.map(([k, n, l, Ico]) => <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}><Ico size={16} aria-hidden /><b>{n}</b><span>{l}</span></button>)}
      </div>

      {view === 'stage' && lives.length === 0 && <p className="t-meta">{held ? `${held} ${held === 1 ? 'stage' : 'stages'} held so far. Nothing coming up right now.` : owner ? 'Your stages show here once you hold one.' : 'No stages yet.'}</p>}
      {view === 'stage' && lives.length > 0 && (
        <section className="wk-sec" aria-labelledby="wk-lv">
          <h3 id="wk-lv" className="wk-h">Live and coming up</h3>
          <ul className="hq-rows">{lives.map(l => {
            const to = l.access === 'paid' ? `/app/stage/${l.id}` : `/app/live/${l.id}`
            return (
              <li key={l.id} className="hq-row">
                <Link to={to} className="hq-row-main"><span className="t-name clamp-1">{l.title}</span><span className="t-meta">{fmtStageWhen(l)}{l.access === 'paid' ? ` · Pass ${money(l.price_cents ?? 0)}` : ''}</span></Link>
                <Link className="btn sm" to={to}>{l.status === 'live' ? 'Watch' : l.access === 'paid' ? 'Get a pass' : 'Details'}</Link>
              </li>)
          })}</ul>
        </section>
      )}

      {/* 4. The work, media first. */}
      {view === 'work' && <section className="wk-sec" aria-labelledby="wk-pf">
        <div className="wk-sec-head"><h3 id="wk-pf" className="wk-h">Selected work</h3>{items.length > 0 && <span className="t-meta">{items.length}</span>}</div>
        {disciplinesInWork.length > 1 && (
          <div className="wk-filter" role="group" aria-label="Filter work by discipline">
            <button type="button" className="chip" aria-pressed={!disc} onClick={() => setDisc('')}>All</button>
            {disciplinesInWork.map(x => <button key={x} type="button" className="chip" aria-pressed={disc === x} onClick={() => setDisc(v => v === x ? '' : x)}>{label(x)}</button>)}
          </div>
        )}
        {items.length === 0 ? (
          owner
            ? <Link to="/app/hq?tab=portfolio" className="wk-empty"><Plus size={22} aria-hidden /><b>Add your first piece</b><span>Photos and videos of your work are what people look at first.</span></Link>
            : <p className="t-meta">{name} hasn’t added work here yet.</p>
        ) : (
          <>
            {feature && <WorkTile it={feature} feature label={label} onOpen={setOpen} />}
            {more.length > 0 && <ul className="wk-grid">{more.map(it => <li key={it.id}><WorkTile it={it} label={label} onOpen={setOpen} /></li>)}</ul>}
          </>
        )}
      </section>}

      {view === 'music' && releases.length === 0 && <p className="t-meta">{owner ? 'Publish a release in Creator HQ and it plays here.' : 'No releases yet.'}</p>}
      {view === 'music' && releases.length > 0 && (
        <section className="wk-sec" aria-labelledby="wk-mu">
          <div className="wk-sec-head"><h3 id="wk-mu" className="wk-h">Music</h3>{username ? <Link className="btn sm" to={`/app/u/${username}/music`}>Listen to all</Link> : <span className="t-meta">{releases.length}</span>}</div>
          {RELEASE_KINDS.filter(([k]) => releases.some(r => r.kind === k)).map(([k, l]) => (
            <div key={k}><p className="t-meta">{l}</p><ul className="wk-rail" aria-label={l}>{releases.filter(r => r.kind === k).map(r => <ReleaseCard key={r.id} r={r} />)}</ul></div>))}
        </section>
      )}

      {credits.length > 0 && (
        <section className="wk-sec" aria-labelledby="wk-cr">
          <div className="wk-sec-head"><h3 id="wk-cr" className="wk-h">Worked with</h3><span className="t-meta">{confirmed.length ? `${confirmed.length} of ${credits.length} confirmed` : `${credits.length}`}</span></div>
          {partners.length > 0 && <ul className="wk-partners" aria-label="Pages that confirmed working with them">{partners.map(o => <li key={o.slug}><Link to={`/app/pages/${o.slug}`}><BadgeCheck size={14} aria-hidden />{o.name}</Link></li>)}</ul>}
          <ol className="wk-timeline">{groups.map(([year, list]) => (
            <li key={year}>
              <span className="wk-year">{year}</span>
              <ul>{list.map(x => (
                <li key={x.id} className="wk-credit">
                  <div><b>{x.title}</b>
                    <small>{[x.role, x.organizations ? x.organizations.name : x.organisation_name].filter(Boolean).join(' · ')}</small>
                    <small className={x.confirmed_at ? 'wk-ok' : 'wk-self'}>{x.confirmed_at ? <><BadgeCheck size={13} aria-hidden /> Confirmed by {x.organizations?.name ?? 'the organisation'}</> : 'Added by them, not confirmed yet'}</small>
                  </div>
                  {x.url && <a className="icon-btn" href={x.url} target="_blank" rel="noopener noreferrer nofollow" aria-label={`Open link for ${x.title}`}><ExternalLink size={16} /></a>}
                </li>))}</ul>
            </li>))}</ol>
        </section>
      )}

      {(highlights?.length ?? 0) > 0 && HIGHLIGHTS.map(h => {
        const rows = highlights!.filter(x => x.kind === h.kind)
        if (!rows.length) return null
        return (
          <section key={h.kind} className="wk-sec" aria-labelledby={`wk-${h.kind}`}>
            <h3 id={`wk-${h.kind}`} className="wk-h">{h.plural}</h3>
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

      {c.about && <About text={c.about} name={owner ? 'you' : name.split(' ')[0]} />}

      {collabAt && <CollabSheet userId={userId} name={name} types={chosenTypes} start={collabAt.start} onClose={() => setCollabAt(null)} />}
      {open && <PieceSheet it={open} label={label} onClose={() => setOpen(null)} />}
    </div>
  )
}

function About({ text, name }: { text: string; name: string }) {
  const [full, setFull] = useState(false)
  const long = text.length > 280
  return (
    <section className="wk-sec" aria-labelledby="wk-about">
      <h3 id="wk-about" className="wk-h">About {name === 'you' ? 'your work' : `${name}’s work`}</h3>
      <p className={`wk-about${long && !full ? ' clamp-4' : ''}`}>{text}</p>
      {long && <button type="button" className="linklike t-meta" onClick={() => setFull(v => !v)}>{full ? 'Show less' : 'Read more'}</button>}
    </section>
  )
}

function WorkTile({ it, feature = false, label, onOpen }: { it: Shown; feature?: boolean; label: (s: string) => string; onOpen: (it: Shown) => void }) {
  const m = mediaOf(it)
  const art = useArtwork(m.still)
  const raw = useSigned(m.type === 'video' && !m.still ? m.path : null)
  const Icon = it.kind === 'link' ? Link2 : it.kind === 'post' ? FileText : it.kind === 'video' ? Video : ImageIcon
  let host = ''
  if (it.kind === 'link') { try { host = new URL(it.url!).hostname.replace(/^www\./, '') } catch { /* stored urls are validated */ } }
  const body = (
    <>
      <span className="wk-art" style={artStyle(art.url, art.ok)}>
        {!art.ok && raw && <video src={`${raw}#t=0.1`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} />}
        {!art.ok && !raw && <span className="wk-art-icon"><Icon size={feature ? 34 : 26} aria-hidden />{host && <small>{host}</small>}</span>}
        {m.type === 'video' && <span className="wk-play" aria-hidden><Play size={feature ? 22 : 16} fill="currentColor" /></span>}
        {it.discipline && <span className="wk-tag">{label(it.discipline)}</span>}
      </span>
      <span className="wk-cap"><b className="clamp-1">{it.title}</b>{it.description && <small className={feature ? 'clamp-2' : 'clamp-1'}>{it.description}</small>}</span>
    </>
  )
  const cls = `wk-tile${feature ? ' feature' : ''}`
  if (it.kind === 'link') return <a className={cls} href={it.url!} target="_blank" rel="noopener noreferrer nofollow" aria-label={`${it.title}, opens ${host || 'a link'}`}>{body}</a>
  if (it.kind === 'post' && !m.path) return <Link className={cls} to={`/app/posts/${it.post_id}`} aria-label={`Open post: ${it.title}`}>{body}</Link>
  return <button type="button" className={cls} onClick={() => onOpen(it)} aria-label={`${m.type === 'video' ? 'Play' : 'Open'}: ${it.title}`}>{body}</button>
}

function PieceSheet({ it, label, onClose }: { it: Shown; label: (s: string) => string; onClose: () => void }) {
  const m = mediaOf(it)
  return (
    <Sheet title={it.title} onClose={onClose}>
      <div className="wk-piece">
        {m.path && m.type && <PostMedia items={[{ path: m.path, type: m.type }]} liked={false} onDoubleTap={() => {}} />}
        {(it.discipline || it.description || it.role || it.client || it.year || it.tags?.length) && <div className="wk-piece-copy">
          {it.discipline && <span className="chip on">{label(it.discipline)}</span>}
          {(it.role || it.client || it.year) && <p className="t-meta">{[it.role, it.client, it.year].filter(Boolean).join(' · ')}</p>}
          {it.description && <p>{it.description}</p>}
          {Boolean(it.tags?.length) && <span className="hq-tags">{it.tags!.map(t => <i key={t}>{t}</i>)}</span>}
        </div>}
        {it.kind === 'post' && it.post_id && <Link className="btn" to={`/app/posts/${it.post_id}`}><FileText size={16} aria-hidden /> Open the post</Link>}
      </div>
    </Sheet>
  )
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
    <section className="wk-sec" aria-labelledby="wk-rc">
      <div className="wk-sec-head">
        <h3 id="wk-rc" className="wk-h">Recommendations</h3>
        {!owner && <button type="button" className={`btn sm${requested ? ' primary' : ''}`} onClick={() => setOpen(true)}>Write a recommendation</button>}
      </div>
      {rows.length === 0 ? <p className="t-meta">Worked with {name}? Be the first to vouch for them.</p> : (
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

/** Kept for Creator HQ's portfolio editor. */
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
  const a = useArtwork(r.artwork_path)
  return (
    <li className="wk-rel">
      <Link to={`/app/music/r/${r.id}`}>
        <span className="wk-rel-art" style={artStyle(a.url, a.ok)}>{!a.ok && <Music2 size={28} aria-hidden />}</span>
        <b className="clamp-1">{r.title}</b>
        <small>{RELEASE_KINDS.find(k => k[0] === r.kind)?.[1]}{r.release_date ? ` · ${new Date(r.release_date).getFullYear()}` : ''}</small>
      </Link>
    </li>
  )
}

