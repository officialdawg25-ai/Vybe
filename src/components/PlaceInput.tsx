import { useEffect, useId, useState } from 'react'
import { MapPin } from 'lucide-react'
import { searchPlaces, useMapsConfigured, type Suggestion } from '../lib/maps'
import { searchCities } from '../lib/cities'
import './placeinput.css'

/**
 * An address box that suggests as you type. With Google Maps switched on (GOOGLE_MAPS_SERVER_KEY in the Supabase function
 * secrets) the suggestions are Places results through the `maps` function; without it, the built-in city list. What is
 * typed is always accepted, so a place Google does not know can still be written.
 */
export function PlaceInput({ id, value, onChange, placeholder, maxLength = 200 }: { id: string; value: string; onChange: (v: string) => void; placeholder?: string; maxLength?: number }) {
  const google = useMapsConfigured()
  const list = useId()
  const [open, setOpen] = useState(false)
  const [found, setFound] = useState<Suggestion[]>([])
  const q = value.trim()
  useEffect(() => {
    if (!open || q.length < 2) return setFound([])
    let live = true
    const local = () => searchCities(q, 5).map(c => ({ place_id: `city:${c.name}:${c.country}`, text: `${c.name}, ${c.country}`, main: c.name, secondary: c.country }))
    if (!google) { setFound(local()); return }
    const t = window.setTimeout(() => { searchPlaces(q.slice(0, 80)).then(r => live && setFound(r), () => live && setFound(local())) }, 300)   // one request per pause, not per letter
    return () => { live = false; window.clearTimeout(t) }
  }, [q, open, google])
  const shown = open ? found.filter(s => s.text !== value) : []
  return (
    <div className="plc">
      <input id={id} className="input" role="combobox" aria-expanded={shown.length > 0} aria-controls={list} aria-autocomplete="list" autoComplete="off" required maxLength={maxLength} value={value} placeholder={placeholder}
        onChange={e => { setOpen(true); onChange(e.target.value) }} onBlur={() => window.setTimeout(() => setOpen(false), 150)} onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }} />
      {shown.length > 0 && <ul id={list} role="listbox" aria-label="Suggested places" className="plc-list">{shown.map(s => (
        <li key={s.place_id}><button type="button" role="option" aria-selected={false} onMouseDown={e => e.preventDefault()} onClick={() => { onChange(s.text.slice(0, maxLength)); setOpen(false) }}>
          <MapPin size={16} aria-hidden /><span><b>{s.main}</b>{s.secondary && <small>{s.secondary}</small>}</span></button></li>))}
        {google && <li className="plc-by">Suggestions by Google</li>}</ul>}
    </div>
  )
}
