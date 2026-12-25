import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { friendIds } from '../../lib/posts'
import { Avatar, Spinner, toast } from '../../ui'
import { ProfileSheet } from './Identity'
import './world-tabs.css'

interface P { id: string; username: string; display_name: string; avatar_path: string | null }

/** Invite from someone's profile: pick who comes (them, your mutual friends, your close friends), then add everyone to a
 *  plan you are hosting or to a new one, where the invitations go out when it is published. */
export default function InvitePlanSheet({ them, friend, mutual, onClose }: { them: P; friend: boolean; mutual: P[]; onClose: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const first = (them.display_name || them.username).split(' ')[0]
  const [picked, setPicked] = useState<string[]>(friend ? [them.id] : [])
  const [busy, setBusy] = useState('')
  const d = useAsync(async () => {
    const [close, mine, plans] = await Promise.all([
      supabase.from('close_friends').select('friend').eq('owner', uid!),
      friendIds(uid!).catch(() => [] as string[]),
      supabase.from('events').select('id,title,starts_at').eq('host', uid!).eq('status', 'active').gte('starts_at', new Date().toISOString()).order('starts_at').limit(8),
    ])
    const friends = new Set(mine)
    const closeIds = ((close.data ?? []) as { friend: string }[]).map(c => c.friend).filter(id => friends.has(id))
    const known = new Set([them.id, ...mutual.map(m => m.id)])
    const extra = closeIds.filter(id => !known.has(id))
    const more = extra.length ? ((await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', extra)).data ?? []) as P[] : []
    return { closeIds: new Set(closeIds), people: [...(friend ? [them] : []), ...mutual, ...more], plans: (plans.data ?? []) as { id: string; title: string; starts_at: string }[] }
  }, [uid, them.id])
  const toggle = (id: string) => setPicked(c => c.includes(id) ? c.filter(x => x !== id) : [...c, id])
  const addAll = (ids: string[]) => setPicked(c => [...new Set([...c, ...ids])])
  const invite = async (eventId: string) => {
    setBusy(eventId)
    let sent = 0
    for (const user_id of picked) {
      const { error } = await supabase.from('event_rsvps').insert({ event_id: eventId, user_id, status: 'invited' })
      if (!error || error.code === '23505') sent++
    }
    setBusy('')
    if (!sent) return toast('The invitations didn’t go through. You can only invite friends.')
    toast(sent < picked.length ? `${sent} of ${picked.length} invited` : `${sent === 1 ? 'Invitation' : `${sent} invitations`} sent`)
    nav(`/app/plans/${eventId}`, { replace: true })
  }
  return (
    <ProfileSheet title="Invite to a plan" onClose={onClose}>
      {d.loading || !d.data ? <Spinner /> : <>
        {!friend && <p className="t-meta">Add {first} as a friend to invite them. You can still bring your mutual friends.</p>}
        {d.data.people.length > 0 && <>
          <p className="ivp-h">Who’s coming <small>{picked.length} chosen</small></p>
          <ul className="ivp-people">{d.data.people.map(p => (
            <li key={p.id}><button type="button" aria-pressed={picked.includes(p.id)} onClick={() => toggle(p.id)}>
              <Avatar path={p.avatar_path} uid={p.id} name={p.display_name || p.username} /><span className="clamp-1">{(p.display_name || p.username).split(' ')[0]}</span></button></li>))}</ul>
          <div className="ivp-quick">
            {mutual.length > 0 && <button type="button" className="chip" onClick={() => addAll(mutual.map(m => m.id))}>All mutual friends</button>}
            {d.data.closeIds.size > 0 && <button type="button" className="chip" onClick={() => addAll([...d.data!.closeIds])}>My close friends</button>}
          </div></>}
        <button type="button" className="btn primary" disabled={Boolean(busy)} onClick={() => nav(`/app/plans?new=1${picked.length ? `&invite=${picked.join(',')}` : ''}`, { replace: true })}>Create a new plan</button>
        {picked.length > 0 && <p className="t-meta">Invitations go out when the plan is published.</p>}
        {d.data.plans.length > 0 && <>
          <p className="ivp-h">Or add to a plan you’re hosting</p>
          <ul className="ivp-plans">{d.data.plans.map(e => (
            <li key={e.id}><span><b className="clamp-1">{e.title}</b><small>{new Date(e.starts_at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</small></span>
              <button type="button" className="btn sm" disabled={!picked.length || Boolean(busy)} aria-label={`Invite to ${e.title}`} onClick={() => void invite(e.id)}>{busy === e.id ? 'Inviting…' : 'Invite'}</button></li>))}</ul></>}
      </>}
    </ProfileSheet>
  )
}
