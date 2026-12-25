import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, Search, X } from 'lucide-react'
import { localTimeZone } from '../lib/format'
import { cityOf, matchZones, offsetOf, timeIn } from '../lib/timezones'
import './timezones.css'

/** The app's own time zone list: searchable, in the theme's colours, instead of the phone's grey picker. */
export function TimeZonePicker({ value, zones, onChange }: { value: string; zones: string[]; onChange: (z: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="tz-field" aria-haspopup="dialog" aria-label={`Time zone: ${value}. Change`} onClick={() => setOpen(true)}>
        <span><b>{cityOf(value)}</b><small>{value.split('/')[0]} · {offsetOf(value)}</small></span><ChevronRight size={18} aria-hidden />
      </button>
      {open && createPortal(<ZoneSheet value={value} zones={zones} onClose={() => setOpen(false)} onPick={z => { onChange(z); setOpen(false) }} />, document.body)}
    </>
  )
}

function ZoneSheet({ value, zones, onPick, onClose }: { value: string; zones: string[]; onPick: (z: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  useEffect(() => {                                   // Escape closes this list only, not the form behind it
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose() } }
    document.addEventListener('keydown', k, true); return () => document.removeEventListener('keydown', k, true)
  }, [onClose])
  const groups = useMemo(() => {
    const found = matchZones(zones, q)
    const out: [string, string[]][] = []
    if (!q.trim()) out.push(['Suggested', [...new Set([value, localTimeZone(), 'Africa/Johannesburg'])]])
    const by = new Map<string, string[]>()
    for (const z of found) { const r = z.includes('/') ? z.split('/')[0] : 'Other'; by.set(r, [...(by.get(r) ?? []), z]) }
    if (out.length) by.set('Other', (by.get('Other') ?? []).filter(z => !out[0][1].includes(z)))   // UTC isn't listed twice
    return [...out, ...by].filter(([, list]) => list.length)
  }, [zones, q, value])
  return (
    <div className="sheet-backdrop tz-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet tz-sheet" role="dialog" aria-modal="true" aria-label="Time zone">
        <header><h2 className="t-title">Time zone</h2><button type="button" className="icon-btn" aria-label="Close time zones" onClick={onClose}><X size={22} /></button></header>
        <div className="tz-search"><Search size={18} aria-hidden /><input type="search" aria-label="Search time zones" placeholder="Search a city or country" value={q} onChange={e => setQ(e.target.value)} autoComplete="off" /></div>
        <div className="tz-list">
          {groups.length === 0 && <p className="t-meta" role="status">No time zone matches “{q.trim()}”. Try the nearest big city.</p>}
          {groups.map(([name, list]) => (
            <section key={name} aria-label={name}>
              <h3>{name}</h3>
              <ul>{list.map(z => (
                <li key={z}><button type="button" aria-pressed={z === value} onClick={() => onPick(z)}>
                  <span><b>{cityOf(z)}</b><small>{offsetOf(z)} · {timeIn(z)} now</small></span>{z === value && <Check size={20} aria-hidden />}
                </button></li>
              ))}</ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
