import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth/AuthProvider'
import { COLLAB_TYPES, chatWith, type CollabType } from '../../lib/collab'
import { errMsg, toast } from '../../ui'
import { ProfileSheet } from './Identity'
import './profile-more.css'

/** "Talk about a collab": pick the kind, keep or change the ready message, and it waits in the chat box to be sent. */
export default function CollabSheet({ userId, name, types, start, onClose }: { userId: string; name: string; types: string[]; start?: CollabType; onClose: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const first = name.split(' ')[0]
  const chosenByThem = COLLAB_TYPES.filter(t => types.includes(t[0]))
  const offered = chosenByThem.length ? chosenByThem : COLLAB_TYPES
  const initial = (start && COLLAB_TYPES.find(t => t[0] === start)) || offered[0]
  const [pick, setPick] = useState<CollabType>(initial[0])
  const [text, setText] = useState(() => initial[3](first))
  const [busy, setBusy] = useState(false)
  const choose = (k: CollabType) => { setPick(k); setText(COLLAB_TYPES.find(t => t[0] === k)![3](first)) }
  const go = async () => {
    setBusy(true)
    try { nav(await chatWith(uid!, userId, text.trim()), { replace: true }) } catch (e) { toast(errMsg(e)); setBusy(false) }
  }
  const list = offered.some(t => t[0] === initial[0]) ? offered : [initial, ...offered]
  return (
    <ProfileSheet title={`Collaborate with ${first}`} onClose={onClose}>
      <p className="t-meta">{chosenByThem.length ? `What ${first} is open to` : 'What do you have in mind?'}</p>
      <div className="clb-kinds" role="radiogroup" aria-label="Kind of collaboration">
        {list.map(([k, label, sub]) => <button key={k} type="button" role="radio" aria-checked={pick === k} className="clb-kind" onClick={() => choose(k)}><b>{label}</b><small>{sub}</small></button>)}
      </div>
      <label className="clb-msg">Your message<textarea className="input" rows={4} maxLength={2000} value={text} onChange={e => setText(e.target.value)} /></label>
      <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={() => void go()}>{busy ? 'Opening…' : 'Open chat with this message'}</button>
      <p className="t-meta">It waits in the chat box. Nothing is sent until you press send.</p>
    </ProfileSheet>
  )
}
