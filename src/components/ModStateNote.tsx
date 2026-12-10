import { Link } from 'react-router-dom'
import { stateNote, type ModState } from '../lib/safety'

/** Shown to the author only, on their own post, while it isn't fully public (Trust & Safety, migration 76). */
export function ModStateNote({ state }: { state?: ModState | null }) {
  const n = stateNote(state)
  if (!n) return null
  return <Link to="/app/settings#account-status" className={`mod-note t-${n.tone}`} role="status">{n.label}</Link>
}
