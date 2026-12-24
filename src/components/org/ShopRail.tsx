import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { LISTING_COLS, optional, type Listing } from '../../lib/org'
import { Thumb, price } from './shared'
import './org.css'

type Row = Listing & { organizations: { name: string; slug: string } | null }
/** Discover: newest things organisations have put in their showcases. Shows nothing until there is something. */
export default function ShopRail() {
  const d = useAsync(async () => await optional<Row[]>(supabase.from('org_listings').select(`${LISTING_COLS},organizations(name,slug)`).eq('status', 'published').is('removed_at', null).order('published_at', { ascending: false }).limit(12)).catch(() => null), [])
  const rows = Array.isArray(d.data) ? d.data.filter(l => l.organizations) : []
  if (!rows.length) return null
  return (
    <section className="d-sec" aria-label="From studios and shops">
      <h2 className="t-section">From studios and shops</h2>
      <ul className="os-highlight">{rows.map(l => (
        <li key={l.id}><Link className="os-card" to={`/app/pages/${l.organizations!.slug}?tab=showcase&item=${l.id}&from=discover`}>
          <Thumb path={l.images[0]} alt="" /><span className="os-card-t">{l.title}</span><span className="t-meta clamp-1">{price(l.price_cents)} · {l.organizations!.name}</span>
        </Link></li>))}</ul>
    </section>
  )
}
