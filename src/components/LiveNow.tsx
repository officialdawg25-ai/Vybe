import { Suspense, lazy, useEffect, type ComponentProps } from 'react'
import { onSurface } from '../lib/liveSurface'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { Avatar } from '../ui'
import { debounce } from '../lib/debounce'

interface Row { id: string; host: string; title: string; event_id: string | null; profiles: { username: string; display_name: string; avatar_path: string | null } }

/**
 * "Live now" on Home: everyone you can see who is broadcasting right now (Row Level Security decides who that is: public
 * streams, and friends-only ones from friends). Updates by itself when someone starts or ends. Hidden when nobody is live.
 */
export function LiveNow() {
  const { uid } = useAuth()
  const list = useAsync(async () => {
    const { data, error } = await onSurface('home', () => supabase.from('live_streams').select('id,host,title,event_id,profiles:host(username,display_name,avatar_path)').eq('status', 'live').is('space_id', null).order('started_at', { ascending: false }).limit(20))
    if (error) return [] as Row[]
    return (data ?? []) as unknown as Row[]
  }, [uid])
  useEffect(() => {
    // Every viewer-count change fires this; a burst of them becomes one reload (no refetch storm on every open screen).
    const reload = debounce(() => list.reload(), 1500)
    const ch = supabase.channel('home-live').on('postgres_changes', { event: '*', schema: 'public', table: 'live_streams' }, () => reload()).subscribe()
    return () => { reload.cancel(); void supabase.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const rows = list.data ?? []
  if (!rows.length) return null
  return (
    <section className="livenow" aria-label="Live now">
      <h2 className="livenow-h"><span className="livenow-dot" aria-hidden /> Live now</h2>
      <ul className="livenow-list">
        {rows.map(s => (
          <li key={s.id}>
            <Link to={s.host === uid ? `/app/live/${s.id}/host` : `/app/live/${s.id}`} className="livenow-item" aria-label={`${s.profiles.display_name || s.profiles.username} is live: ${s.title}. ${s.host === uid ? 'Back to your stream' : 'Watch'}`}>
              <span className="livenow-ring"><Avatar path={s.profiles.avatar_path} uid={s.host} name={s.profiles.display_name || s.profiles.username} size="lg" /><span className="livenow-tag">LIVE</span></span>
              <span className="livenow-name clamp-1">{s.host === uid ? 'You' : s.profiles.display_name || s.profiles.username}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

// The go-live sheet lives with scheduling (and paid stages) in LiveSheets, loaded only when someone opens it, so Home's
// start-up download does not carry it.
const Sheets = lazy(() => import('./LiveSheets').then(m => ({ default: m.GoLiveSheet })))
export function GoLiveSheet(p: ComponentProps<typeof Sheets>) {
  return <Suspense fallback={null}><Sheets {...p} /></Suspense>
}
