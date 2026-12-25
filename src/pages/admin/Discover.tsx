import { useRef, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { buildTiles, loadTileMedia, resetTileMedia, setTileMedia, type TileDef } from '../../lib/tiles'
import { useAsync } from '../../lib/hooks'
import { resetCategories, type Category } from '../../lib/discover'
import { mapsConfigured, mapsUsage, resetMapsStatus, setMapsCaps, testMaps, type MapsOp } from '../../lib/maps'
import { ErrorState, Field, Spinner, errMsg } from '../../ui'

/** Admin → Discover: the category list that drives Concerts/Events filters and event forms, plus a health check for the maps integration. */
export default function AdminDiscover() {
  const cats = useAsync(async () => {
    const { data, error } = await supabase.from('event_categories').select('slug,label,group_key,sort,active').order('sort')
    if (error) throw error
    return (data ?? []) as Category[]
  }, [])
  const maps = useAsync(async () => { resetMapsStatus(); return mapsConfigured() }, [])
  const [draft, setDraft] = useState({ slug: '', label: '', group_key: 'events' as Category['group_key'] })
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) => {
    setMsg(null)
    const { error } = await fn()
    if (error) return setMsg({ kind: 'err', text: errMsg(error) })
    resetCategories(); setMsg({ kind: 'ok', text: ok }); cats.reload()
  }
  if (cats.loading && !cats.data) return <Spinner />
  if (cats.error) return <ErrorState message={cats.error} onRetry={cats.reload} />
  return (
    <div className="stack">
      <div className="notice"><b>Maps.</b> {maps.loading ? 'Checking…' : maps.data
        ? 'The maps function answers and reports a Google key. Place search, static maps and travel times are switched on.'
        : 'Maps are not configured. Discover, event pages and event creation work without them (addresses and “open in Google Maps” links still show). Set GOOGLE_MAPS_SERVER_KEY in Edge Function secrets and deploy the `maps` function.'}
        {' '}<button className="linklike" onClick={maps.reload}>Re-check</button>
        {maps.data && <MapsTest />}</div>
      <MapsBudget />
      <TileCovers cats={(cats.data ?? []).filter(c => c.active)} />
      <section className="card">
        <h2 className="t-section">Event categories</h2>
        <p className="t-meta" style={{ marginBottom: 8 }}>“Concerts &amp; shows” categories appear under the Concerts destination; every active category appears under Events and in the event form. Deactivate instead of deleting so past events keep their label.</p>
        <div className="list">
          {(cats.data ?? []).map(c => (
            <div key={c.slug} className="item row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="grow"><div className="t-name">{c.label}</div><div className="t-meta">{c.slug} · {c.group_key === 'concerts' ? 'Concerts & shows' : 'Events'} · {c.active ? 'active' : 'hidden'}</div></div>
              <button className="btn sm" onClick={() => run(() => supabase.from('event_categories').update({ active: !c.active }).eq('slug', c.slug), c.active ? 'Hidden from filters.' : 'Visible again.')}>{c.active ? 'Hide' : 'Show'}</button>
              <button className="btn sm" onClick={() => run(() => supabase.from('event_categories').update({ group_key: c.group_key === 'concerts' ? 'events' : 'concerts' }).eq('slug', c.slug), 'Moved.')}>{c.group_key === 'concerts' ? 'Move to Events' : 'Move to Concerts'}</button>
            </div>
          ))}
        </div>
      </section>
      <section className="card">
        <h2 className="t-section">Add a category</h2>
        <Field id="cat-label" label="Name"><input id="cat-label" className="input" maxLength={40} value={draft.label} onChange={e => setDraft({ ...draft, label: e.target.value, slug: draft.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) })} /></Field>
        <Field id="cat-slug" label="Identifier" hint="Lowercase letters, numbers and dashes. Cannot be changed later."><input id="cat-slug" className="input" maxLength={30} value={draft.slug} onChange={e => setDraft({ ...draft, slug: e.target.value.toLowerCase() })} /></Field>
        <Field id="cat-group" label="Show under"><select id="cat-group" className="select" value={draft.group_key} onChange={e => setDraft({ ...draft, group_key: e.target.value as Category['group_key'] })}><option value="events">Events</option><option value="concerts">Concerts &amp; shows</option></select></Field>
        <button className="btn primary" disabled={!/^[a-z0-9-]{2,30}$/.test(draft.slug) || draft.label.trim().length < 2}
          onClick={() => run(() => supabase.from('event_categories').insert({ slug: draft.slug, label: draft.label.trim(), group_key: draft.group_key, sort: 200 }), 'Category added.').then(() => setDraft({ slug: '', label: '', group_key: 'events' }))}>Add category</button>
        {msg && <p className={msg.kind === 'err' ? 'error' : 't-meta'} role={msg.kind === 'err' ? 'alert' : 'status'} style={{ marginTop: 8 }}>{msg.text}</p>}
      </section>
    </div>
  )
}

/** Admin → Discover → tile covers: a picture or short silent video for each category tile (shown on Discover and at the top
 *  of the category's screen). Without one, a tile shows the artwork of a real upcoming plan, or its colour and icon. */
function TileCovers({ cats }: { cats: Category[] }) {
  const media = useAsync(async () => { resetTileMedia(); return loadTileMedia() }, [])
  const tiles = buildTiles(cats)
  return (
    <section className="card">
      <h2 className="t-section">Category tile covers</h2>
      <p className="t-meta" style={{ marginBottom: 12 }}>A photo (JPG, PNG or WebP) or a short silent loop (MP4 or WebM, up to 50 MB) for each tile. Portrait images around 600 × 800 look best. Changes show on Discover straight away.</p>
      <div className="tile-admin">{tiles.map(t => <TileCover key={t.id} t={t} url={media.data?.get(t.id)?.url ?? null} video={Boolean(media.data?.get(t.id)?.video)} onChanged={media.reload} />)}</div>
    </section>
  )
}

function TileCover({ t, url, video, onChanged }: { t: TileDef; url: string | null; video: boolean; onChanged: () => void }) {
  const pick = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [pct, setPct] = useState(0)
  const [err, setErr] = useState('')
  const run = async (file: File | null) => {
    setBusy(true); setErr(''); setPct(0)
    try { await setTileMedia(t.id, file, (a, b) => setPct(b ? Math.round((a / b) * 100) : 0)); onChanged() } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  const Icon = t.icon
  return (
    <div className="tile-admin-row">
      <div className="crail-tile has-art" style={{ ['--tile' as string]: t.accent, ...(url && !video ? { backgroundImage: `url(${url})` } : {}), width: 84, height: 112, padding: 8, borderRadius: 14 }} aria-hidden>
        {url && video && <video className="crail-video" src={url} muted loop autoPlay playsInline />}
        <span className="crail-ico" style={{ width: 28, height: 28, borderRadius: 9 }}><Icon size={16} /></span>
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="t-name">{t.label}</div>
        <div className="t-meta">{url ? (video ? 'Video cover' : 'Photo cover') : 'Automatic (event artwork or colour)'}</div>
        <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
          <button className="btn sm" disabled={busy} onClick={() => pick.current?.click()}><ImagePlus size={16} aria-hidden /> {busy ? `Uploading ${pct}%` : url ? 'Replace' : 'Upload'}</button>
          {url && <button className="btn sm ghost" disabled={busy} onClick={() => void run(null)} aria-label={`Remove the ${t.label} cover`}><Trash2 size={16} aria-hidden /> Remove</button>}
        </div>
        {err && <p className="error" role="alert" style={{ marginTop: 6 }}>{err}</p>}
      </div>
      <input ref={pick} type="file" hidden accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" aria-label={`Cover for ${t.label}`} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(f) }} />
    </div>
  )
}

/** A saved key is not a working key: this makes one real request to each Google service and says which ones answer. */
function MapsTest() {
  const [res, setRes] = useState<Awaited<ReturnType<typeof testMaps>> | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div style={{ marginTop: 8 }}>
      <button className="btn sm" disabled={busy} onClick={async () => { setBusy(true); setRes(await testMaps()); setBusy(false) }}>{busy ? 'Asking Google…' : 'Test Google now'}</button>
      {res && <ul role="status" style={{ margin: '8px 0 0', paddingLeft: 18 }}>{res.map(r => <li key={r.label}><b>{r.label}:</b> {r.ok ? 'working' : `not working. ${r.why}`}</li>)}</ul>}
      {res?.some(r => !r.ok) && <p className="t-meta" style={{ marginTop: 6 }}>Google’s exact reason is in the maps function’s log. In Google Cloud, check billing, that the API is enabled, and the key’s API restrictions.</p>}
    </div>
  )
}
const OPS: { id: MapsOp; label: string; sku: string }[] = [
  { id: 'autocomplete', label: 'Place search', sku: 'Places Autocomplete (billed per session when a place is picked)' },
  { id: 'place', label: 'Place details', sku: 'Place Details Essentials' },
  { id: 'route', label: 'Travel times', sku: 'Compute Routes Essentials' },
  { id: 'static', label: 'Map previews', sku: 'Static Maps' },
]
/** Today's Google Maps calls against the daily ceiling for everyone combined. The ceiling is VYBE's own stop (calls past it
 *  are refused before Google is asked); Google's budgets only send alerts. Defaults are each free monthly cap / 31. */
function MapsBudget() {
  const u = useAsync(mapsUsage, [])
  const [edit, setEdit] = useState<Partial<Record<MapsOp, string>>>({})
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  if (u.loading && !u.data) return null
  if (u.error) return <ErrorState message={u.error} onRetry={u.reload} />
  if (!u.data) return <div className="notice">Daily map limits arrive with database update 126.</div>
  const save = async () => {
    setMsg(null)
    const caps: Partial<Record<MapsOp, number>> = {}
    for (const o of OPS) { const v = edit[o.id]; if (v != null && v !== '') caps[o.id] = Number(v) }
    if (Object.values(caps).some(v => !Number.isInteger(v) || v < 0 || v > 100000)) return setMsg({ kind: 'err', text: 'Each limit must be a whole number from 0 to 100000.' })
    try { await setMapsCaps(caps); setEdit({}); setMsg({ kind: 'ok', text: 'Saved. New limits apply to the next map call.' }); u.reload() } catch (e) { setMsg({ kind: 'err', text: errMsg(e) }) }
  }
  return (
    <section className="card" aria-labelledby="maps-budget-h">
      <h2 id="maps-budget-h" className="t-section">Google Maps: today’s calls</h2>
      <p className="t-meta" style={{ marginBottom: 8 }}>Counted by VYBE’s server (UTC day). When a limit is reached, maps answer “try again tomorrow” and addresses still show. Google budget alerts don’t stop spending; these limits do. Check Google Cloud billing for the actual charges.</p>
      <div className="fin-scroll"><table className="fin-table">
        <thead><tr><th scope="col">Call</th><th scope="col">Today</th><th scope="col">Daily limit</th></tr></thead>
        <tbody>{OPS.map(o => (
          <tr key={o.id}>
            <td style={{ whiteSpace: 'normal', minWidth: 140 }}>{o.label}<div className="t-meta">{o.sku}</div></td>
            <td>{u.data!.used[o.id] ?? 0}</td>
            <td><input className="input" style={{ width: 84 }} inputMode="numeric" aria-label={`Daily limit for ${o.label}`} value={edit[o.id] ?? String(u.data!.caps[o.id] ?? '')} onChange={e => setEdit(x => ({ ...x, [o.id]: e.target.value.replace(/[^0-9]/g, '') }))} /></td>
          </tr>))}</tbody>
      </table></div>
      <div className="row" style={{ gap: 8, marginTop: 8 }}><button className="btn sm primary" disabled={!Object.keys(edit).length} onClick={() => void save()}>Save limits</button></div>
      {msg && <p className={msg.kind === 'err' ? 'notice err' : 'notice'} role="status" style={{ marginTop: 8 }}>{msg.text}</p>}
    </section>
  )
}
