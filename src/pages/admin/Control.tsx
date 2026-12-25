import { useState } from 'react'
import { BadgeCheck, Briefcase, ChevronRight, MessageCircle, Radio, Search, ShieldCheck, Users, Wallet } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { AREAS, FEATURES, type Area, type Feature } from '../../lib/features'
import { ErrorState, Sheet, Spinner, errMsg, toast } from '../../ui'
import './control.css'

const ICONS = { social: Users, chat: MessageCircle, live: Radio, money: Wallet, work: Briefcase, identity: BadgeCheck, safety: ShieldCheck }
interface Suspension { id: string; username: string; display_name: string | null; reason_code: string; since: string; automatic: boolean }

/** /admin/control — every switch on VYBE in one place: seven areas, a search, and who is suspended right now. */
export function AdminControl() {
  const [open, setOpen] = useState<Area | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const rows = useAsync(async () => {
    const [s, h] = await Promise.all([supabase.from('feature_switches').select('key,enabled,note').order('key'), supabase.rpc('admin_suspensions')])
    if (s.error) throw s.error
    return { switches: s.data as { key: string; enabled: boolean; note: string }[], held: h.error ? null : (h.data as Suspension[]) }
  }, [])
  if (rows.loading && !rows.data) return <Spinner />
  if (rows.error || !rows.data) return <ErrorState message={rows.error ?? 'Could not load the switches.'} onRetry={rows.reload} />

  const on = new Map(rows.data.switches.map(r => [r.key, r.enabled]))
  // Only switches this database really has; any the app does not know yet still appear, under smart tools. 'unified_search' is left out: nothing checks it.
  const known = FEATURES.filter(f => on.has(f.key))
  const extra: Feature[] = rows.data.switches.filter(r => r.key !== 'unified_search' && !FEATURES.some(f => f.key === r.key)).map(r => ({ area: 'identity', key: r.key, name: r.key.replace(/_/g, ' '), off: r.note }))
  const all = [...known, ...extra]

  const set = async (list: Feature[], enabled: boolean) => {
    setBusy(true)
    for (const f of list) {
      const { error } = await supabase.rpc('admin_set_feature', { p_key: f.key, p_enabled: enabled })
      if (error) { toast(errMsg(error)); break }
    }
    setBusy(false); rows.reload(); window.dispatchEvent(new Event('vybe:features'))
  }
  const flip = (f: Feature) => {
    const next = !on.get(f.key)
    if (f.key === 'auto_suspend' ? next && !confirm('Accounts will be suspended by the automatic check before anyone has looked. It can be wrong. Turn it on?') : !next && !confirm(`Switch off “${f.name}” for everyone?\n${f.off}`)) return
    void set([f], next)
  }
  const lift = async (s: Suspension) => {
    if (!confirm(`Lift the suspension on @${s.username}?`)) return
    const { error } = await supabase.rpc('mod_lift', { p_restriction: s.id, p_note: 'Lifted from the control centre' })
    if (error) return toast(errMsg(error))
    toast(`@${s.username} can use VYBE again`); rows.reload()
  }
  const row = (f: Feature) => (
    <li key={f.key}>
      <button role="switch" aria-checked={Boolean(on.get(f.key))} disabled={busy} className="ct-sw" onClick={() => flip(f)}>
        <span><b>{f.name}</b>{f.regulated && <em>Regulated</em>}<small>{f.key === 'auto_suspend' ? f.off : on.get(f.key) ? `Off: ${f.off}` : f.off}</small></span><i aria-hidden />
      </button>
    </li>
  )
  const found = q.trim() ? all.filter(f => `${f.name} ${f.off} ${f.key}`.toLowerCase().includes(q.trim().toLowerCase())) : null
  const sheet = open && all.filter(f => f.area === open)
  const offCount = all.filter(f => f.area !== 'safety' && !on.get(f.key)).length

  return (
    <div className="ct">
      <header><h1 className="t-title">Control centre</h1><p className="t-meta">{offCount ? `${offCount} switched off` : 'Everything is on'} · changes apply to everyone at once</p></header>
      <label className="ct-find"><Search size={16} aria-hidden /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a feature" aria-label="Find a feature" /></label>
      {found ? (found.length ? <ul className="ct-list">{found.map(row)}</ul> : <p className="t-meta">No feature matches.</p>) : (
        <ul className="ct-grid">{AREAS.map(a => {
          const list = all.filter(f => f.area === a.id), I = ICONS[a.id], live = list.filter(f => on.get(f.key)).length
          return (
            <li key={a.id}><button className={`ct-tile${a.id !== 'safety' && live < list.length ? ' some' : ''}`} onClick={() => setOpen(a.id)}>
              <I size={20} aria-hidden /><b>{a.name}</b><small>{a.hint}</small>
              <span className="ct-dots" aria-hidden>{list.map(f => <i key={f.key} className={on.get(f.key) ? 'on' : ''} />)}</span>
              <span className="ct-count">{live} of {list.length} on <ChevronRight size={14} aria-hidden /></span>
            </button></li>
          )
        })}</ul>
      )}
      <section aria-label="Suspended accounts" className="ct-held">
        <h2 className="t-name">Suspended now {rows.data.held ? `· ${rows.data.held.length}` : ''}</h2>
        {rows.data.held === null ? <p className="t-meta">The list needs database update 123.</p> : !rows.data.held.length ? <p className="t-meta">No account is suspended.</p> : (
          <ul className="ct-list">{rows.data.held.map(s => (
            <li key={s.id} className="ct-who"><span><b>{s.display_name || s.username}</b><small>@{s.username} · {s.automatic ? 'Automatic' : 'By staff'} · {s.reason_code.replace(/_/g, ' ')} · {new Date(s.since).toLocaleDateString()}</small></span>
              <button className="btn sm ghost" onClick={() => void lift(s)}>Lift</button></li>
          ))}</ul>
        )}
      </section>
      {open && sheet && (
        <Sheet title={AREAS.find(a => a.id === open)!.name} onClose={() => setOpen(null)}>
          {open === 'money' && <p className="t-meta">Keep an area off until you have the registration or licence it needs.</p>}
          <ul className="ct-list">{sheet.map(row)}</ul>
          <div className="row" style={{ gap: 8, marginTop: 12 }}>
            {open !== 'safety' && <button className="btn ghost" disabled={busy || sheet.every(f => !on.get(f.key))} onClick={() => confirm(`Switch off everything in this area for everyone?`) && void set(sheet.filter(f => on.get(f.key)), false)}>Pause all</button>}
            {open !== 'safety' && <button className="btn ghost" disabled={busy || sheet.every(f => on.get(f.key))} onClick={() => void set(sheet.filter(f => !on.get(f.key)), true)}>Turn all on</button>}
            <span className="grow" /><button className="btn primary" onClick={() => setOpen(null)}>Done</button>
          </div>
        </Sheet>
      )}
    </div>
  )
}
