import { Link } from 'react-router-dom'
import { Music2 } from 'lucide-react'
import { useAsync } from '../../lib/hooks'
import { newReleases, type Person, type Release } from '../../lib/music'
import { useSigned } from '../../ui'
import '../../creator.css'

/** Discover → the newest songs and beats from creators. Hidden when there are none. */
export function NewMusic() {
  const d = useAsync(() => newReleases().catch(() => []), [])
  if (!d.data?.length) return null
  return (
    <section aria-labelledby="d-music" className="dnm">
      <h2 id="d-music" className="t-section">New music from creators</h2>
      <ul>{d.data.map(r => <Item key={r.id} r={r} />)}</ul>
    </section>
  )
}

function Item({ r }: { r: Release & { person: Person } }) {
  const art = useSigned(r.artwork_path)
  const who = r.person.display_name || r.person.username
  return (
    <li>
      <Link to={`/app/u/${r.person.username}/music`} aria-label={`${r.title} by ${who}`}>
        <span className="dnm-art">{art ? <img src={art} alt="" loading="lazy" /> : <Music2 size={28} aria-hidden />}</span>
        <b className="clamp-1">{r.title}</b><span className="t-meta clamp-1">{who}</span>
      </Link>
    </li>
  )
}
