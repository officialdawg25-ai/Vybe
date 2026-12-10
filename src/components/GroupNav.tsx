import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface NavItem { key: string; label: string; to?: string; onSelect?: () => void; active: boolean }
export interface NavGroup { label: string; items: NavItem[] }

/**
 * A short horizontal bar of categories instead of one long list. A category with one page is a plain link; a category
 * with several opens a small panel of its pages. The open category shows which page you are on. Closes on Escape
 * (focus returns), outside click, or choosing a page; arrow keys move inside the panel.
 */
export function GroupNav({ groups, label, tone = 'light' }: { groups: NavGroup[]; label: string; tone?: 'light' | 'dark' }) {
  const shown = groups.filter(g => g.items.length)
  return (
    <nav className={`gnav gnav-${tone}`} aria-label={label}>
      {shown.map(g => g.items.length === 1
        ? <Single key={g.label} item={g.items[0]} />
        : <Group key={g.label} g={g} />)}
    </nav>
  )
}

function Single({ item }: { item: NavItem }) {
  const cls = `gnav-btn${item.active ? ' active' : ''}`
  return item.to
    ? <Link to={item.to} className={cls} aria-current={item.active ? 'page' : undefined}>{item.label}</Link>
    : <button type="button" className={cls} aria-current={item.active ? 'page' : undefined} onClick={item.onSelect}>{item.label}</button>
}

function Group({ g }: { g: NavGroup }) {
  const [open, setOpen] = useState(false)
  const [shift, setShift] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const loc = useLocation()
  const current = g.items.find(i => i.active)
  useEffect(() => { setOpen(false) }, [loc.pathname, loc.search])
  useLayoutEffect(() => {
    if (!open || !panel.current) return setShift(0)
    const r = panel.current.getBoundingClientRect()
    setShift(r.right > window.innerWidth - 8 ? window.innerWidth - 8 - r.right : r.left < 8 ? 8 - r.left : 0)
  }, [open])
  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLElement>('[aria-current="page"], a, button')?.focus()
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  const onPanelKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const els = [...(panel.current?.querySelectorAll<HTMLElement>('a, button') ?? [])]
    const i = els.indexOf(document.activeElement as HTMLElement)
    els[(i + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length]?.focus()
    e.preventDefault()
  }
  return (
    <div className="gnav-group" ref={root}>
      <button ref={btn} type="button" className={`gnav-btn${current ? ' active' : ''}`} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(o => !o)}>
        {g.label}{current && <span className="gnav-cur">{`: ${current.label}`}</span>}<ChevronDown size={14} aria-hidden className="gnav-chev" />
      </button>
      {open && (
        <div id={id} ref={panel} className="gnav-panel" onKeyDown={onPanelKey} style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
          <ul role="list" aria-label={g.label}>
            {g.items.map(i => (
              <li key={i.key}>
                {i.to
                  ? <Link to={i.to} className="gnav-item" aria-current={i.active ? 'page' : undefined} onClick={() => setOpen(false)}>{i.label}{i.active && <Check size={16} aria-hidden />}</Link>
                  : <button type="button" className="gnav-item" aria-current={i.active ? 'page' : undefined} onClick={() => { i.onSelect?.(); setOpen(false) }}>{i.label}{i.active && <Check size={16} aria-hidden />}</button>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
