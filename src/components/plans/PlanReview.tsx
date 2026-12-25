import { useState } from 'react'
import { LayoutGrid, List, Pencil } from 'lucide-react'
import './planreview.css'

export interface ReviewItem { label: string; value: string; at: string; icon: React.ReactNode; wide?: boolean }
type View = 'overview' | 'list'
const KEY = 'vybe:review-view'
const saved = (): View => { try { return localStorage.getItem(KEY) === 'list' ? 'list' : 'overview' } catch { return 'overview' } }

/** Every answer before publishing: an at-a-glance board by default, or the long list. Tapping an answer goes back to its step. */
export function PlanReview({ items, go }: { items: ReviewItem[]; go: (at: string) => void }) {
  const [view, setView] = useState<View>(saved)
  const pick = (v: View) => { setView(v); try { localStorage.setItem(KEY, v) } catch { /* the choice just isn't remembered */ } }
  return (
    <div className="pr">
      <div className="pr-toggle" role="group" aria-label="How to preview">
        <button type="button" aria-pressed={view === 'overview'} onClick={() => pick('overview')}><LayoutGrid size={16} aria-hidden /> Overview</button>
        <button type="button" aria-pressed={view === 'list'} onClick={() => pick('list')}><List size={16} aria-hidden /> List</button>
      </div>
      <dl className={`wz-review pr-${view}`}>
        {items.map(i => (
          <div key={i.label} className={i.wide ? 'wide' : undefined}>
            <span><dt>{i.icon}{i.label}</dt><dd>{i.value}</dd></span>
            <button type="button" aria-label={`Change ${i.label}`} onClick={() => go(i.at)}>{view === 'list' ? 'Change' : <Pencil size={14} aria-hidden />}</button>
          </div>
        ))}
      </dl>
    </div>
  )
}
