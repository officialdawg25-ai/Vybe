import { Link } from 'react-router-dom'
import { Clapperboard } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { experienceForEvent } from '../lib/recaps'

/** Event page entry to Recaps: open the event's recap, or (for its organisers) start one. Shows nothing otherwise. */
export function EventRecapLink({ eventId, canManage }: { eventId: string; canManage: boolean }) {
  const x = useAsync(() => experienceForEvent(eventId), [eventId])
  if (x.loading || x.error) return null
  if (x.data) return <Link className="btn sm" to={`/app/recaps/${x.data.short_code}`}><Clapperboard size={16} aria-hidden /> {x.data.state === 'published' || x.data.state === 'preserved' ? 'Watch the recap' : 'Open the recap'}</Link>
  return canManage ? <Link className="btn sm" to={`/app/recaps?new=1&event=${eventId}`}><Clapperboard size={16} aria-hidden /> Start a recap</Link> : null
}
