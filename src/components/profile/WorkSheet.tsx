import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth/AuthProvider'
import { chatWith, type CollabType } from '../../lib/collab'
import { errMsg, toast } from '../../ui'
import { ProfileSheet } from './Identity'
import { workKinds, type WorkFacts } from './workKinds'
import './profile-more.css'

/** One place for everything a person does: each kind of work with what you can do about it. */
export default function WorkSheet({ userId, username, name, mine, bookable, facts, onCollab, onClose }: {
  userId: string; username: string; name: string; mine: boolean; bookable: boolean; facts: WorkFacts; onCollab: (t?: CollabType) => void; onClose: () => void
}) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const first = name.split(' ')[0]
  const has = workKinds(facts)
  const work = `/app/u/${username}?tab=work`
  const ask = async (text: string) => { try { nav(await chatWith(uid!, userId, text), { replace: true }) } catch (e) { toast(errMsg(e)) } }
  const book = bookable ? <Link className="btn sm" to={`/app/book/${username}`}>Book</Link> : null
  return (
    <ProfileSheet title={mine ? 'Your work' : `${first}’s work`} onClose={onClose}>
      {has.music && <section className="wsh" aria-label="Music"><h3>Music <small>{facts.releases} {facts.releases === 1 ? 'release' : 'releases'}</small></h3>
        <div className="wsh-do"><Link className="btn sm primary" to={`/app/u/${username}/music`}>Listen</Link>
          {!mine && <button type="button" className="btn sm" onClick={() => onCollab('music_feature')}>Collab on a song</button>}{!mine && book}</div></section>}
      {has.photography && <section className="wsh" aria-label="Photography"><h3>Photography</h3>
        <div className="wsh-do"><Link className="btn sm primary" to={`${work}&d=photographer`}>See the photos</Link>
          {!mine && <button type="button" className="btn sm" onClick={() => void ask(`Hi ${first}, I’d like to buy one of your photographs. Which ones are available, and at what price?`)}>Ask to buy a photo</button>}
          {!mine && <button type="button" className="btn sm" onClick={() => onCollab('shoot')}>Request a shoot</button>}</div></section>}
      {has.art && <section className="wsh" aria-label="Art"><h3>Art</h3>
        <div className="wsh-do"><Link className="btn sm primary" to={`${work}&d=${facts.disciplines.includes('illustrator') && !facts.disciplines.includes('visual-artist') ? 'illustrator' : 'visual-artist'}`}>See the art</Link>
          {!mine && <button type="button" className="btn sm" onClick={() => void ask(`Hi ${first}, I’d like to buy a piece of your art. What is for sale, and at what price?`)}>Ask to buy a piece</button>}
          {!mine && <button type="button" className="btn sm" onClick={() => onCollab('art_commission')}>Commission a piece</button>}</div></section>}
      <section className="wsh" aria-label="Everything"><h3>Everything</h3>
        <div className="wsh-do"><Link className="btn sm" to={work}>All work and services</Link>
          {!mine && <button type="button" className="btn sm" onClick={() => onCollab()}>Talk about a collab</button>}
          {mine && <Link className="btn sm" to="/app/hq">Creator HQ</Link>}</div></section>
    </ProfileSheet>
  )
}
