import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronDown, Search, X, type LucideIcon } from 'lucide-react'
import type { Discipline } from '../../lib/creator'
import { toast } from '../../ui'
import '../../creator.css'

/** Shared building blocks, so every Creator HQ tab looks and behaves like part of one place. */
export function Panel({ id, title, sub, action, children, className = '' }: { id: string; title: string; sub?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <section className={`card hq-panel ${className}`} aria-labelledby={id}>
      <header className="hq-panel-h">
        <div style={{ minWidth: 0 }}><h2 id={id} className="t-section">{title}</h2>{sub && <p className="t-meta">{sub}</p>}</div>
        {action && <div className="hq-panel-a">{action}</div>}
      </header>
      {children}
    </section>
  )
}

export function Stats({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="hq-stats">{items.map(i => <div key={i.label}><dt>{i.label}</dt><dd>{i.value}</dd></div>)}</dl>
}

export function Tile({ icon: Icon, title, sub, to, onClick }: { icon: LucideIcon; title: string; sub: string; to?: string; onClick?: () => void }) {
  const inner = <><span className="hq-tile-i" aria-hidden><Icon size={20} /></span><span className="hq-tile-t"><b>{title}</b><small>{sub}</small></span></>
  return to ? <Link className="hq-tile" to={to}>{inner}</Link> : <button type="button" className="hq-tile" onClick={onClick}>{inner}</button>
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="hq-empty">
      <span className="hq-tile-i" aria-hidden><Icon size={22} /></span>
      <b>{title}</b>
      <p className="t-meta">{children}</p>
      {action}
    </div>
  )
}

export async function shareLink(title: string, url: string) {
  try {
    if (navigator.share) await navigator.share({ title, url })
    else { await navigator.clipboard.writeText(url); toast('Link copied') }
  } catch { /* share sheet closed */ }
}

const MAX = 8
const CATEGORY: Record<string, string> = { music: 'Music', visual: 'Photo and art', film: 'Film and video', performance: 'Performance', writing: 'Writing', design: 'Design', fashion: 'Fashion and beauty', digital: 'Digital', culinary: 'Food and drink', other: 'Other' }

/** "What do you do?" as a searchable drop-down: what is picked stays visible, the long list stays out of the way. */
export function DisciplineSelect({ all, picked, onChange }: { all: Discipline[]; picked: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key) }
  }, [open])
  const label = (s: string) => all.find(d => d.slug === s)?.label ?? s
  const toggle = (s: string) => {
    if (picked.includes(s)) return onChange(picked.filter(x => x !== s))
    if (picked.length >= MAX) return toast(`Pick up to ${MAX}`)
    onChange([...picked, s])
  }
  const found = all.filter(d => d.label.toLowerCase().includes(q.trim().toLowerCase()))
  const groups = [...new Set(found.map(d => d.category))]
  return (
    <div className="hq-disc" ref={box}>
      <span className="t-name" id="hq-disc-l">What do you do?</span>
      <button type="button" className="hq-disc-btn input" aria-haspopup="listbox" aria-expanded={open} aria-describedby="hq-disc-l" onClick={() => setOpen(!open)}>
        <span>{picked.length ? `${picked.length} of ${MAX} chosen` : 'Choose what you do'}</span><ChevronDown size={18} aria-hidden />
      </button>
      {open && (
        <div className="hq-disc-pop card">
          <label className="hq-disc-q"><Search size={16} aria-hidden /><input type="search" aria-label="Search disciplines" placeholder="Search: DJ, photographer, chef…" value={q} onChange={e => setQ(e.target.value)} /></label>
          <div className="hq-disc-list" role="listbox" aria-multiselectable="true" aria-label="Disciplines">
            {groups.map(g => (
              <div key={g} role="group" aria-label={CATEGORY[g] ?? g}>
                <span className="hq-disc-g">{CATEGORY[g] ?? g}</span>
                {found.filter(d => d.category === g).map(d => {
                  const on = picked.includes(d.slug)
                  return <button key={d.slug} type="button" role="option" aria-selected={on} className={on ? 'on' : ''} onClick={() => toggle(d.slug)}>{d.label}{on && <Check size={16} aria-hidden />}</button>
                })}
              </div>
            ))}
            {!found.length && <p className="t-meta" style={{ padding: 8 }}>Nothing matches “{q}”.</p>}
          </div>
          <button type="button" className="btn sm primary" onClick={() => setOpen(false)}>Done</button>
        </div>
      )}
      {picked.length > 0 && (
        <ul className="hq-picked" aria-label="Your disciplines">{picked.map((s, i) => (
          <li key={s} className={i === 0 ? 'first' : ''}>
            {i === 0 ? <span>{label(s)} · main</span> : <button type="button" title="Make this your main discipline" aria-label={`Make ${label(s)} your main discipline`} onClick={() => onChange([s, ...picked.filter(x => x !== s)])}>{label(s)}</button>}
            <button type="button" className="hq-picked-x" aria-label={`Remove ${label(s)}`} onClick={() => toggle(s)}><X size={14} aria-hidden /></button>
          </li>))}</ul>
      )}
      <p className="t-meta">The first is your main discipline. Tap another to make it main.</p>
    </div>
  )
}
