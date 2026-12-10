import { Link } from 'react-router-dom'
import { Clapperboard } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { experienceForEvent, experienceForStream } from '../lib/recaps'

/** Event page entry to Recaps: open the event's recap, or (for its organisers) start one. Shows nothing otherwise. */
export function EventRecapLink({ eventId, canManage }: { eventId: string; canManage: boolean }) {
  const x = useAsync(() => experienceForEvent(eventId), [eventId])
  if (x.loading || x.error) return null
  if (x.data) return <Link className="btn sm" to={`/app/recaps/${x.data.short_code}`}><Clapperboard size={16} aria-hidden /> {x.data.state === 'published' || x.data.state === 'preserved' ? 'Watch the recap' : 'Open the recap'}</Link>
  return canManage ? <Link className="btn sm" to={`/app/recaps?new=1&event=${eventId}`}><Clapperboard size={16} aria-hidden /> Start a recap</Link> : null
}

/** Live / Stage entry to Recaps (migration 60): open the stream's recap, or (for its host, once it has happened) make one. */
export function StreamRecapLink({ streamId, isHost, happened }: { streamId: string; isHost: boolean; happened: boolean }) {
  const x = useAsync(() => experienceForStream(streamId), [streamId])
  if (x.loading || x.error) return null
  if (x.data) return <Link className="btn sm" to={`/app/recaps/${x.data.short_code}`}><Clapperboard size={16} aria-hidden /> {x.data.state === 'published' || x.data.state === 'preserved' ? 'Watch the recap' : 'Open the recap'}</Link>
  return isHost && happened ? <Link className="btn sm" to={`/app/recaps?new=1&stream=${streamId}`}><Clapperboard size={16} aria-hidden /> Make a recap</Link> : null
}
