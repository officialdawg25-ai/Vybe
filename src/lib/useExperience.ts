import { useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getCreator } from './creator'
import { modeOf, shows, type Has, type Shows } from './experience'
import { useAsync } from './hooks'
import { supabase } from './supabase'

/** Looked up once, and again after visiting the places that can change the answer. A failed lookup shows the entry. */
/** `ready` is false until the account has been looked up, so nothing is offered to someone who already has it. */
export function useShows(): Shows & { ready: boolean } {
  const { uid, profile } = useAuth()
  const { pathname } = useLocation()
  const changing = /^\/(org|app\/(hq|book|organizations))/.test(pathname)
  const has = useAsync<Has>(async () => {
    if (!uid) return { creator: false, organisation: false, booking: false, hosting: false }
    const [creator, org, booking, hosted] = await Promise.all([
      getCreator(uid).then(Boolean, () => true),
      supabase.from('organization_members').select('organization_id').eq('user_id', uid).limit(1),
      supabase.from('bookings').select('id').or(`client.eq.${uid},creator.eq.${uid}`).limit(1),
      supabase.from('events').select('id').eq('host', uid).limit(1),
    ])
    return { creator, organisation: Boolean(org.error || org.data?.length), booking: Boolean(booking.error || booking.data?.length), hosting: Boolean(hosted.error || hosted.data?.length) }
  }, [uid, changing])
  return { ...shows(modeOf(profile?.intents), has.data ?? { creator: false, organisation: false, booking: false, hosting: false }), ready: Boolean(has.data) }
}
