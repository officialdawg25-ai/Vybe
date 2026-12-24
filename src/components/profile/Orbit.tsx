import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { Avatar } from '../../ui'
import '../../orbit.css'

/*
 * Built from real data only (nothing invented, no scores):
 * - KnownBy: who the viewer knows that follows this person, as one tappable line.
 * - CommonGround: what the two of you share, as an overlap of two circles (only you, both, only them) plus the facts the
 *   server returns (friends, mutual friends, plans, communities).
 */

/** A hue for an interest, the same everywhere (and the same for everyone), from its letters. */
export const hueOf = (s: string) => { let h = 0; for (const c of s.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360; return h }

const norm = (s: string) => s.trim().toLowerCase()

type Person = { username: string; display_name: string; avatar_path: string | null }
export function KnownBy({ count, people, onOpen }: { count: number; people: Person[]; onOpen: () => void }) {
  if (!(typeof count === 'number' && count > 0) || !Array.isArray(people) || !people.length) return null      // nothing to show, or not the expected answer
  const names = people.map(x => x.display_name || x.username).slice(0, 2)
  const rest = count - names.length
  return (
    <button type="button" className="knownby" onClick={onOpen} aria-haspopup="true" aria-label={`Followed by ${names.join(', ')}${rest > 0 ? ` and ${rest} more you know` : ''}. Show followers`}>
      <span className="knownby-stack" aria-hidden>{people.slice(0, 3).map(x => <Avatar key={x.username} size="sm" path={x.avatar_path} name={x.display_name || x.username} />)}</span>
      <span className="knownby-t clamp-2">Followed by <b>{names.join(', ')}</b>{rest > 0 ? <> and <b>{rest} {rest === 1 ? 'other' : 'others'}</b></> : null}</span>
      <ChevronRight size={16} aria-hidden />
    </button>
  )
}

/** Only you / both / only them, as two overlapping circles. Real interests only; nothing is scored. */
export function CommonGround({ theirs, mine, name, facts, children }: { theirs: string[]; mine: string[]; name: string; facts: string[]; children?: ReactNode }) {
  const heading = useId()
  const m = new Set(mine.map(norm)), t = new Set(theirs.map(norm))
  const both = theirs.filter(x => m.has(norm(x)))
  const onlyThem = theirs.filter(x => !m.has(norm(x)))
  const onlyYou = mine.filter(x => !t.has(norm(x)))
  const [pick, setPick] = useState<'you' | 'both' | 'them'>(both.length ? 'both' : 'them')
  const first = name.split(' ')[0]
  const shown = pick === 'both' ? both : pick === 'you' ? onlyYou : onlyThem
  const has = theirs.length > 0 || facts.length > 0
  if (!has && !children) return null
  return (
    <section className="cg" aria-labelledby={heading}>
      <h2 id={heading} className="cg-h">Common ground</h2>
      {facts.length > 0 && <ul className="cg-facts">{facts.map(f => <li key={f}>{f}</li>)}</ul>}
      {theirs.length > 0 && (mine.length > 0 ? <>
        <div className="cg-venn" role="tablist" aria-label={`Interests: only you, both, only ${first}`}>
          <button role="tab" aria-selected={pick === 'you'} className={`cg-c cg-you${pick === 'you' ? ' on' : ''}`} onClick={() => setPick('you')}><b>{onlyYou.length}</b><span>Only you</span></button>
          <button role="tab" aria-selected={pick === 'both'} className={`cg-mid${pick === 'both' ? ' on' : ''}`} onClick={() => setPick('both')}><b>{both.length}</b><span>Both</span></button>
          <button role="tab" aria-selected={pick === 'them'} aria-label={`Only ${first}: ${onlyThem.length}`} className={`cg-c cg-them${pick === 'them' ? ' on' : ''}`} onClick={() => setPick('them')}><b>{onlyThem.length}</b><span>Only them</span></button>
        </div>
        <ul className="cg-list" role="tabpanel">
          {shown.length ? shown.map(x => <li key={x} style={{ ['--h' as string]: hueOf(x) }}>{x}</li>)
            : <li className="cg-none">{pick === 'both' ? `Nothing in common yet. Ask ${first} about ${onlyThem[0] ?? 'what they’re into'}.` : 'Nothing here.'}</li>}
        </ul>
      </> : <p className="t-meta"><Link to="/app/profile/edit">Add what you’re into</Link> to see what you and {first} share.</p>)}
      {children && <div className="cg-do">{children}</div>}
    </section>
  )
}
