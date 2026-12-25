import { useEffect, useState } from 'react'
import { LocateFixed, MapPin, Search } from 'lucide-react'
import { searchCities, type City } from '../lib/cities'
import { locateMe, type Place } from '../lib/location'
import { placeDetails, searchPlaces, useMapsConfigured, type Suggestion } from '../lib/maps'
import { Sheet } from '../ui'

/**
 * Choose a place: with Google Maps switched on, suburbs, streets and venues are suggested as you type; the built-in city
 * list is always there too. Or share the device location (asked for only when you tap the button).
 */
export function LocationPicker({ onPick, onClose, title = 'Choose a location' }: { onPick: (p: Place) => void; onClose: () => void; title?: string }) {
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const google = useMapsConfigured()
  const [found, setFound] = useState<Suggestion[]>([])
  const term = q.trim()
  useEffect(() => {
    setFound([])
    if (!google || term.length < 2) return
    let live = true
    // one request per pause, not per letter; if Google can't answer, the city list below still works
    const t = window.setTimeout(() => { searchPlaces(term.slice(0, 80)).then(r => live && setFound(r), () => {}) }, 350)
    return () => { live = false; window.clearTimeout(t) }
  }, [term, google])
  const results: City[] = searchCities(q, 12)
  const choose = async (s: Suggestion) => {
    setBusy(true); setErr('')
    try {
      const d = await placeDetails(s.place_id, s.main)
      if (d.lat == null || d.lng == null) { setErr('That place has no map position. Try another.'); return }
      onPick({ name: s.main.slice(0, 120), country: d.country ?? '', lat: d.lat, lng: d.lng }); onClose()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const here = async () => {
    setBusy(true); setErr('')
    try { onPick(await locateMe()); onClose() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <Sheet title={title} onClose={onClose}>
      <label className="row discover-search" style={{ marginBottom: 12 }}>
        <Search size={18} aria-hidden />
        <input className="input" type="search" autoFocus placeholder={google ? 'Search a place, suburb or city' : 'Search a city or country'} aria-label={google ? 'Search a place, suburb or city' : 'Search a city or country'} value={q} onChange={e => setQ(e.target.value)} />
      </label>
      <button className="btn" style={{ width: '100%', marginBottom: 8 }} onClick={here} disabled={busy}><LocateFixed size={18} aria-hidden /> {busy ? 'Locating…' : 'Use my current location'}</button>
      {err && <p className="error" role="alert">{err}</p>}
      <ul className="list" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '45vh', overflow: 'auto' }}>
        {found.map(s => (
          <li key={s.place_id}>
            <button type="button" className="item row link" disabled={busy} style={{ width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer' }} onClick={() => void choose(s)}>
              <MapPin size={18} aria-hidden /><span className="grow"><span className="t-name">{s.main}</span> <span className="t-meta">{s.secondary}</span></span>
            </button>
          </li>
        ))}
        {found.length > 0 && <li className="t-meta" style={{ padding: '2px 12px 8px', textAlign: 'right' }}>Suggestions by Google</li>}
        {results.map(c => (
          <li key={`${c.name}-${c.country}`}>
            <button className="item row link" style={{ width: '100%', background: 'none', border: 0, textAlign: 'left', cursor: 'pointer' }} onClick={() => { onPick(c); onClose() }}>
              <MapPin size={18} aria-hidden /><span className="grow"><span className="t-name">{c.name}</span> <span className="t-meta">{c.country}</span></span>
            </button>
          </li>
        ))}
        {!results.length && !found.length && <li className="t-support" style={{ padding: 12 }}>No match. Try a nearby larger city.</li>}
      </ul>
    </Sheet>
  )
}
