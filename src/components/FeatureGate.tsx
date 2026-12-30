import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { FEATURES } from '../lib/features'
import { useActivityPing } from '../lib/activityPing'

/** Takes switched-off areas out of the app: their links disappear and their screens say so. Loaded after start-up.
 *  If the switches cannot be read everything is shown; the database still refuses what is off. */
export function FeatureGate() {
  const { pathname } = useLocation()
  useActivityPing()
  const [off, setOff] = useState<string[]>([])
  useEffect(() => {
    let live = true
    const load = async () => {
      // Which are off for this person (update 131: some are on for a share of people only); before it, off for everyone.
      const mine = await supabase.rpc('my_features_off')
      if (Array.isArray(mine.data) && mine.data.every(k => typeof k === 'string')) { if (live) setOff(mine.data as string[]); return }
      const { data } = await supabase.from('feature_switches').select('key').eq('enabled', false)
      if (live && data) setOff((data as { key: string }[]).map(r => r.key))
    }
    const seen = () => { if (document.visibilityState === 'visible') void load() }
    void load()
    document.addEventListener('visibilitychange', seen)
    window.addEventListener('vybe:features', load)
    return () => { live = false; document.removeEventListener('visibilitychange', seen); window.removeEventListener('vybe:features', load) }
  }, [])

  const gone = FEATURES.filter(f => f.key !== 'auto_suspend' && off.includes(f.key))
  if (!gone.length) return null
  const hide = gone.flatMap(f => f.hide ?? []).map(p => `a[href^="${p}"]`)
  if (off.includes('stage_live')) hide.push('a[href*="feed=stage"]')
  if (off.includes('live') && off.includes('stage_live')) hide.push('[data-dock="live"]')
  const closed = gone.find(f => f.hide?.some(p => pathname.startsWith(p)))
  return (
    <>
      <style>{`${hide.length ? `${hide.join(',')}{display:none!important}` : ''}${closed ? '#main>:not(.ft-off){display:none!important}' : ''}`}</style>
      {closed && <section className="ft-off empty" role="alert"><h1 className="t-title">{closed.name} is unavailable</h1><p className="t-meta">VYBE has switched this off for now.</p><Link className="btn primary" to="/app">Back to Home</Link></section>}
    </>
  )
}
