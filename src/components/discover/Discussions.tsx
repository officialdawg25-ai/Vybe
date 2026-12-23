import { Link } from 'react-router-dom'
import { Image, MessageCircle, Star } from 'lucide-react'
import { useKeptAsync } from '../../lib/keptAsync'
import { discussionWhy, publicDiscussions, type Discussion } from '../../lib/discussions'
import { timeAgo } from '../../lib/format'
import { ui } from '../../lib/engagement'
import { Avatar } from '../../ui'

/**
 * Discoverable public discussions (migration 89): public posts where at least two people are talking this week.
 * Every card opens the original post and its comments; nothing is copied, and every number is a real count.
 */
export function DiscussionCard({ d, wide = false }: { d: Discussion; wide?: boolean }) {
  const name = d.display_name || d.username
  return (
    <Link to={`/app/posts/${d.post_id}`} className={`disc-card${wide ? ' wide' : ''}`} onClick={() => ui('discover', 'discussion_open')}
      aria-label={`Conversation on ${name}’s post: ${discussionWhy(d)}`}>
      <span className="disc-why"><MessageCircle size={14} aria-hidden /> {discussionWhy(d)}</span>
      <span className="disc-post">
        <Avatar path={d.avatar_path} name={name} size="sm" />
        <span className="disc-post-text">
          <b className="clamp-1">{name}</b>
          <span className={wide ? 'clamp-3' : 'clamp-2'}>{d.excerpt || (d.has_media ? 'Shared a photo or video' : '')}{d.has_media && d.excerpt ? <Image size={13} aria-label="with media" className="disc-media" /> : null}</span>
        </span>
      </span>
      {d.snippet && (
        <span className={`disc-quote${d.snippet_highlighted ? ' disc-is-hl' : ''}`}>
          {d.snippet_highlighted && <span className="disc-badge"><Star size={11} aria-hidden /> Highlighted by the author</span>}
          <span className={wide ? 'clamp-3' : 'clamp-2'}><b>{d.snippet_by}</b> {d.snippet}</span>
        </span>)}
      <span className="t-meta">{lastReply(d.last_activity)}</span>
    </Link>
  )
}

function lastReply(iso: string) {
  const t = timeAgo(iso)
  return t === 'now' ? 'Last reply just now' : /^\d+[mhd]$/.test(t) ? `Last reply ${t} ago` : `Last reply ${t}`
}

/** Discover rail: only shown when there really are active public conversations. */
export function DiscussionRail() {
  const list = useKeptAsync('discover:talk', () => publicDiscussions({ limit: 10 }).catch(() => null), [])
  const all = list.data ?? []
  if (!all.length) return null
  return (
    <section className="d-sec" aria-labelledby="d-discussions">
      <div className="row between"><h2 id="d-discussions" className="t-section">Conversations</h2><Link to="/app/discussions" className="t-meta">See all</Link></div>
      <ul className="hscroll disc-rail">{all.map(d => <li key={d.post_id}><DiscussionCard d={d} /></li>)}</ul>
    </section>
  )
}
