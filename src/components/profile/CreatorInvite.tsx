import { useState } from 'react'
import { Link } from 'react-router-dom'

const KEY = 'vybe:creator-invite'
const dismissed = () => { try { return localStorage.getItem(KEY) === 'no' } catch { return false } }

/** Offered once on your own posts, and gone for good when declined. Nothing changes unless you choose it. */
export function CreatorInvite() {
  const [hidden, setHidden] = useState(dismissed)
  if (hidden) return null
  return (
    <div className="pid-invite" role="note">
      <p>You post often. Creator tools are there if you want them.</p>
      <Link className="btn sm" to="/app/settings?s=experience">Explore</Link>
      <button type="button" className="btn ghost sm" onClick={() => { setHidden(true); try { localStorage.setItem(KEY, 'no') } catch { /* private mode */ } }}>No thanks</button>
    </div>
  )
}
