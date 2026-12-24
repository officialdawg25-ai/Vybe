import { useArtwork } from '../../lib/imgCache'
import { Link } from 'react-router-dom'
import { BadgeCheck } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { discoverOrgs, ORG_KIND_LABEL, type OrgCard } from '../../lib/discover'
import { useKeptAsync } from '../../lib/keptAsync'
import { FollowButton } from './FollowButton'

type WithArt = OrgCard & { cover_path?: string | null; location?: string | null }

/**
 * One horizontal rail per kind of page (Artists, Venues, Organisers…). Each card is the page's own cover (or logo) with
 * its name, kind, place and real counts on it, and a Follow button. Hidden when there is nothing of that kind yet.
 */
export function OrgRail({ title, kinds, seeAll }: { title: string; kinds: string[]; seeAll: () => void }) {
  const list = useKeptAsync(`discover:orgs:${kinds.join(',')}`, async () => {
    const rows = (await discoverOrgs({ kinds, limit: 12 }).catch(() => null)) ?? []
    if (!rows.length) return [] as WithArt[]
    // Covers and place (organisation identity, migration 19). Older servers simply have none.
    const { data } = await supabase.from('organizations').select('id,cover_path,location').in('id', rows.map(r => r.id))
    const extra = new Map(((data ?? []) as { id: string; cover_path: string | null; location: string | null }[]).map(x => [x.id, x]))
    return rows.map(r => ({ ...r, ...(extra.get(r.id) ?? {}) })) as WithArt[]
  }, [kinds.join(',')])
  if (!list.data?.length) return null
  return (
    <section className="d-sec" aria-label={title}>
      <div className="row between"><h2 className="t-section">{title}</h2><button className="linklike t-meta" onClick={seeAll}>See all</button></div>
      <ul className="hscroll org-rail">{list.data.map(o => <li key={o.id}><OrgTile o={o} /></li>)}</ul>
    </section>
  )
}

export function OrgTile({ o }: { o: WithArt }) {
  // Only a decoded picture is shown, so a cover never paints in strips as it downloads.
  const c = useArtwork(o.cover_path ?? null), l = useArtwork(o.avatar_path)
  const cover = c.ok ? c.url : null, logo = l.ok ? l.url : null
  const art = cover ?? logo
  const kind = ORG_KIND_LABEL[o.kind] ?? o.kind
  // The whole cover is shown (contain), over a softly blurred copy of itself so wide banners and square logos both fill the
  // frame without being cropped. Name, handle and counts sit below the picture, inside the card, so nothing overlaps.
  return (
    <article className="org-tile">
      <Link to={`/app/pages/${o.slug}?from=discover`} className="org-tile-card" aria-label={`${o.name}, ${kind}`}>
        <span className="org-tile-cover">
          {art ? <>
            <span className="org-tile-blur" style={{ backgroundImage: `url(${art})` }} aria-hidden />
            <img src={art} alt="" loading="lazy" decoding="async" />
          </> : <span className="poster-initial" aria-hidden>{o.name.charAt(0).toUpperCase()}</span>}
          <span className="org-tile-kind">{kind}</span>
        </span>
        <span className="org-tile-body">
          {logo && cover && <span className="org-tile-logo" style={{ backgroundImage: `url(${logo})` }} aria-hidden />}
          <span className="org-tile-name"><span className="org-tile-nm">{o.name}</span>{o.verified && <BadgeCheck size={14} aria-label="Verified by VYBE" />}</span>
          <span className="org-tile-meta">@{o.slug} · {o.followers} {o.followers === 1 ? 'follower' : 'followers'}</span>
          <span className="org-tile-meta">{o.location ? `${o.location} · ` : ''}{o.upcoming ? `${o.upcoming} upcoming` : 'Nothing scheduled'}</span>
        </span>
      </Link>
      <div className="org-tile-act"><FollowButton type="organization" id={o.id} following={o.following} label={o.name} /></div>
    </article>
  )
}
