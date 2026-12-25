import { useEffect, useState } from 'react'
import { ChevronRight, LocateFixed, MapPin, Search } from 'lucide-react'
import { searchCities, type City } from '../lib/cities'
import { locateMe, type Place } from '../lib/location'
import { placeDetails, searchPlaces, useMapsConfigured, type Suggestion } from '../lib/maps'
import { Sheet } from '../ui'
import './locationpicker.css'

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
  const [unanswered, setUnanswered] = useState(false)
  const term = q.trim()
  useEffect(() => {
    setFound([]); setUnanswered(false)
    if (!google || term.length < 2) return
    let live = true
    // one request per pause, not per letter; if Google can't answer, the city list below still works
    const t = window.setTimeout(() => { searchPlaces(term.slice(0, 80)).then(r => live && setFound(r), () => live && setUnanswered(true)) }, 350)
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
      {unanswered && <p className="lp-note" role="status">Suburb and village search isn’t available right now. You can still choose a city below, or use your current location.</p>}
      <div className="lp-scroll">
        {found.length > 0 && <>
          <h3 className="lp-head" id="lp-found">Places</h3>
          <ul className="lp-list" aria-labelledby="lp-found">
            {found.map(s => <Row key={s.place_id} name={s.main} detail={s.secondary} disabled={busy} onClick={() => void choose(s)} />)}
          </ul>
          <p className="lp-by">Suggestions by Google</p>
        </>}
        {results.length > 0 && <>
          <h3 className="lp-head" id="lp-cities">{term ? 'Cities' : 'Popular cities'}</h3>
          <ul className="lp-list" aria-labelledby="lp-cities">
            {results.map(c => <Row key={`${c.name}-${c.country}`} name={c.name} detail={c.country} onClick={() => { onPick(c); onClose() }} />)}
          </ul>
        </>}
        {!results.length && !found.length && <p className="lp-note">No match. Try a nearby larger city.</p>}
      </div>
    </Sheet>
  )
}

function Row({ name, detail, onClick, disabled }: { name: string; detail: string; onClick: () => void; disabled?: boolean }) {
  return (
    <li>
      <button type="button" className="lp-row" disabled={disabled} onClick={onClick}>
        <span className="lp-pin"><MapPin size={18} aria-hidden /></span>
        <span className="lp-text"><span className="lp-name">{name}</span><span className="lp-detail">{detail}</span></span>
        <ChevronRight size={18} className="lp-go" aria-hidden />
      </button>
    </li>
  )
}
