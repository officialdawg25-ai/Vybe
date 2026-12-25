import { Link } from 'react-router-dom'
import { Ban, CalendarCheck, CalendarPlus, Flag, Images, Link2, Share2, Sparkles, UsersRound, type LucideIcon } from 'lucide-react'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { toast } from '../../ui'
import { ProfileSheet } from './Identity'
import './profile-more.css'

async function send(path: string, title: string) {
  const url = `${PUBLIC_ORIGIN}${path}`
  try {
    if (navigator.share) await navigator.share({ url, title })
    else { await navigator.clipboard.writeText(url); toast('Link copied') }
  } catch (e) { if ((e as DOMException)?.name !== 'AbortError') toast('Couldn’t share from here.') }
}

/** The ⋮ sheet on someone's profile: things to do with them first, safety last. */
export default function MoreSheet({ userId, username, name, friend, bookable, hasWork, onCollab, onReport, onBlock, onClose }: {
  userId: string; username: string; name: string; friend: boolean; bookable: boolean; hasWork: boolean
  onCollab: () => void; onReport: () => void; onBlock: () => void; onClose: () => void
}) {
  const first = name.split(' ')[0]
  const base = `/app/u/${username}`
  const share: [LucideIcon, string, string, string][] = [
    [Share2, 'Profile', base, name],
    ...(hasWork ? [[Sparkles, 'Their work', `${base}?tab=work`, `${name}’s work`]] as [LucideIcon, string, string, string][] : []),
    [Images, 'Lifestyle', `${base}?w=life`, `A day with ${name}`],
    ...(bookable ? [[CalendarCheck, 'Booking link', `/app/book/${username}`, `Book ${name}`]] as [LucideIcon, string, string, string][] : []),
  ]
  return (
    <ProfileSheet title={name} onClose={onClose}>
      <p className="mrs-h">Do something together</p>
      <div className="mrs-grid">
        <button type="button" className="mrs-tile" onClick={onCollab}><Sparkles size={20} aria-hidden /><span>Collaborate</span></button>
        <Link className="mrs-tile" to={friend ? `/app/plans?new=1&invite=${userId}` : '/app/plans?new=1'}><CalendarPlus size={20} aria-hidden /><span>{friend ? 'Invite to a plan' : 'Plan something'}</span></Link>
        {bookable && <Link className="mrs-tile" to={`/app/book/${username}`}><CalendarCheck size={20} aria-hidden /><span>Book {first}</span></Link>}
        <Link className="mrs-tile" to={`${base}?w=common`}><UsersRound size={20} aria-hidden /><span>Common ground</span></Link>
      </div>
      <p className="mrs-h">Share</p>
      <div className="mrs-chips">
        {share.map(([Ico, label, path, title]) => <button key={label} type="button" className="chip" aria-label={`Share ${label.toLowerCase()}`} onClick={() => void send(path, title)}><Ico size={16} aria-hidden /> {label}</button>)}
        <button type="button" className="chip" onClick={() => void navigator.clipboard.writeText(`${PUBLIC_ORIGIN}${base}`).then(() => toast('Link copied'), () => toast('Couldn’t copy from here.'))}><Link2 size={16} aria-hidden /> Copy link</button>
      </div>
      <div className="mrs-safe">
        <button type="button" className="btn ghost" onClick={onReport}><Flag size={16} aria-hidden /> Report</button>
        <button type="button" className="btn ghost danger" onClick={onBlock}><Ban size={16} aria-hidden /> Block</button>
      </div>
    </ProfileSheet>
  )
}
