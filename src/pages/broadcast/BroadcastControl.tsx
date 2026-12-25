import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Copy, Eye, EyeOff, KeyRound, Play, Plus, Radio, Share2, Square, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { money } from '../../lib/finance'
import {
  ACCESS_LABEL, BROADCAST_OFF, ENCODERS, ENCODER_SETTINGS, STATUS_LABEL, addOutput, configured, dashboard, endBroadcast, ingest, listBroadcasts,
  outputs, removeOutput, rotate, setOutput, setup, state, updateBroadcast, type BroadcastItem, type BroadcastStatus, type Ingest, type Output,
} from '../../lib/broadcast'
import { Empty, ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { CostEstimate } from '../../components/broadcast/CostEstimate'
import '../../components/broadcast/broadcast.css'

/**
 * The organiser's control room for one broadcast: where the encoder connects, whether it is live, who is watching,
 * restreaming, and the broadcast's settings. Everything is checked again on the server (can_manage_event).
 */
export default function BroadcastControl() {
  const { id = '' } = useParams()
  const info = useAsync(async () => {
    const { data, error } = await supabase.from('event_broadcasts').select('id,event_id').eq('id', id).maybeSingle()
    if (error && /does not exist|schema cache/i.test(error.message)) throw new Error(BROADCAST_OFF)
    if (!data) return null
    const [{ data: ev }, list, manage, on] = await Promise.all([
      supabase.from('events').select('id,title').eq('id', data.event_id).maybeSingle(),
      listBroadcasts(data.event_id),
      supabase.rpc('can_manage_event', { eid: data.event_id }).then(r => r.data === true),
      configured(),
    ])
    return { ev: ev as { id: string; title: string } | null, b: list.find(x => x.id === id) ?? null, manage, on }
  }, [id])
  useEffect(() => { document.title = `Control room · ${info.data?.b?.title ?? 'Broadcast'} · VYBE` }, [info.data?.b?.title])
  if (info.loading) return <div className="bc-page"><Spinner /></div>
  if (info.error === BROADCAST_OFF) return <div className="bc-page"><Empty title="Broadcasts aren’t available yet">This part of VYBE is still being switched on.</Empty></div>
  if (info.error) return <div className="bc-page"><ErrorState message={info.error} onRetry={info.reload} /></div>
  if (!info.data?.b || !info.data.ev) return <div className="bc-page"><Empty title="Broadcast not found" /></div>
  if (!info.data.manage) return <div className="bc-page"><Empty title="Organisers only">Only the event’s organisers can open the control room.</Empty></div>
  return <Room b={info.data.b} ev={info.data.ev} on={info.data.on} reload={info.reload} />
}

function Room({ b, ev, on, reload }: { b: BroadcastItem; ev: { id: string; title: string }; on: boolean; reload: () => void }) {
  const [status, setStatus] = useState<BroadcastStatus>(b.status)
  const [ing, setIng] = useState<Ingest | null>(null)
  const [busy, setBusy] = useState('')
  const stats = useAsync(() => dashboard(b.id), [b.id])
  const over = status === 'ended' || status === 'cancelled'

  // Live state and numbers every 15 s while this screen is open and visible.
  useEffect(() => {
    if (over) return
    const tick = async () => {
      if (document.hidden) return
      const s = await state(b.id).catch(() => null)
      if (s) setStatus(s)
      stats.reload()
    }
    const t = window.setInterval(tick, 15_000)
    return () => window.clearInterval(t)
  }, [b.id, over])  // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (what: string, f: () => Promise<void>) => { setBusy(what); try { await f() } catch (e) { toast(errMsg(e)) } finally { setBusy('') } }
  const getIngest = () => run('ingest', async () => {
    const r = b.status === 'setup' && status === 'setup' ? await setup(b.id) : await ingest(b.id)
    setIng(r.ingest)
    if (status === 'setup') setStatus('ready')
  })
  const newKey = () => { if (confirm('Make a new stream key? The old key stops working, so update your encoder.')) void run('rotate', async () => { setIng((await rotate(b.id)).ingest); toast('New key ready') }) }
  const end = () => { if (confirm('End the broadcast for everyone? Your encoder is disconnected and viewers see that it has ended.')) void run('end', async () => { await endBroadcast(b.id); setStatus('ended'); toast('Broadcast ended'); reload() }) }

  const d = stats.data
  const live = status === 'live'
  return (
    <div className="bc-page">
      <header className="bc-head">
        <Link to={`/app/plans/${ev.id}`} className="icon-btn" aria-label={`Back to ${ev.title}`}><ArrowLeft size={20} aria-hidden /></Link>
        <div className="bc-head-text"><h1 className="clamp-1">{b.title}</h1><span className="t-meta clamp-1">Control room · {ev.title}</span></div>
        <span className={`bc-pill${live ? ' on' : ''}`} role="status">{live ? <><i aria-hidden /> LIVE</> : STATUS_LABEL[status]}</span>
      </header>

      {!on && <p className="notice err" role="alert">Broadcasting isn’t switched on for this server yet (Cloudflare Stream isn’t configured). Contact VYBE support.</p>}

      <section className="card bc-card" aria-labelledby="bc-now">
        <h2 id="bc-now" className="t-section">Right now</h2>
        <div className="bc-stats">
          <div><b>{d?.watching ?? '–'}</b><span>watching</span></div>
          <div><b>{d?.peak ?? '–'}</b><span>most at once</span></div>
          <div><b>{d ? d.viewer_minutes.toLocaleString() : '–'}</b><span>minutes watched</span></div>
          <div><b>{d?.replay_views ?? '–'}</b><span>replay plays</span></div>
        </div>
        <p className="t-meta">{status === 'ready' ? 'Waiting for your encoder. Start streaming from it and this changes to LIVE within about 15 seconds.'
          : status === 'interrupted' ? 'Your encoder disconnected. Viewers are waiting; start it again with the same details.'
          : live ? 'You’re live. Viewers with a ticket that includes the broadcast can watch now.' : status === 'setup' ? 'Get your stream details below to begin.' : ''}</p>
        {!over && <div className="row wrap" style={{ gap: 8 }}>
          <Link className="btn" to={`/app/broadcast/${b.id}`}><Play size={16} aria-hidden /> Preview as a viewer</Link>
          {(live || status === 'interrupted' || status === 'ready') && <button type="button" className="btn danger" disabled={busy === 'end'} onClick={end}><Square size={16} aria-hidden /> End broadcast</button>}
        </div>}
        {d && <p className="t-meta">Tickets that include this broadcast: {(d.tickets.hybrid ?? 0) + (d.tickets.stream ?? 0)} ({d.tickets.hybrid ?? 0} venue + broadcast, {d.tickets.stream ?? 0} online only). Venue only: {d.tickets.venue ?? 0}.</p>}
      </section>

      {!over && <section className="card bc-card" aria-labelledby="bc-ingest">
        <h2 id="bc-ingest" className="t-section">Connect your encoder</h2>
        <p className="t-support">Use any broadcasting software or hardware that streams RTMPS or SRT. Keep these details private: anyone with the key can broadcast as you.</p>
        {!ing ? <button type="button" className="btn primary" disabled={!on || busy === 'ingest'} onClick={getIngest}><KeyRound size={16} aria-hidden /> {status === 'setup' ? 'Create stream details' : 'Show stream details'}</button> : <>
          {ing.rtmps && <div className="bc-creds" aria-label="RTMPS">
            <h3>RTMPS (most software)</h3>
            <Secret label="Server" value={ing.rtmps.url} plain />
            <Secret label="Stream key" value={ing.rtmps.key} />
          </div>}
          {ing.srt && <div className="bc-creds" aria-label="SRT">
            <h3>SRT (best on unreliable networks)</h3>
            <Secret label="URL" value={ing.srt.url} plain />
            <Secret label="Stream ID" value={ing.srt.stream_id} />
            <Secret label="Passphrase" value={ing.srt.passphrase} />
          </div>}
          {(status === 'ready' || status === 'setup') && <button type="button" className="btn" disabled={busy === 'rotate'} onClick={newKey}>Make a new key</button>}
        </>}
        <details className="bc-guide">
          <summary>How to set up OBS, vMix, a phone and others</summary>
          <ul>{ENCODERS.map(e => <li key={e.name}><b>{e.name}.</b> {e.how}</li>)}</ul>
          <p className="t-name">Settings that work well</p>
          <ul>{ENCODER_SETTINGS.map(s => <li key={s}>{s}</li>)}</ul>
        </details>
      </section>}

      {!over && on && status !== 'setup' && <Restream id={b.id} />}
      {!over && <Settings b={b} live={Boolean(b.went_live_at) || live} onSaved={reload} />}

      <section className="card bc-card" aria-labelledby="bc-money">
        <h2 id="bc-money" className="t-section">What it costs</h2>
        <p className="t-support">No setup or monthly fee. Buyers pay the ticket price you set. VYBE’s usual ticket commission applies to every ticket.
          Each paid online-only ticket also carries a {money(d?.delivery_fee_cents ?? 500)} broadcast delivery charge from your share, which pays for the video delivery.
          Venue tickets have no extra charge. Free viewing can have up to {d?.free_viewer_cap ?? 100} viewers at once and has a monthly limit.</p>
        {!over && <CostEstimate eventId={ev.id} free={b.access === 'public'} />}
        <Link to="/legal/broadcasts" className="linklike">Event Broadcast Terms</Link>
      </section>
    </div>
  )
}

function Secret({ label, value, plain }: { label: string; value: string; plain?: boolean }) {
  const [show, setShow] = useState(Boolean(plain))
  const copy = async () => { try { await navigator.clipboard.writeText(value); toast(`${label} copied`) } catch { toast('Copy it by hand') } }
  return (
    <div className="bc-secret">
      <span className="t-name">{label}</span>
      <code aria-label={show ? `${label}: ${value}` : `${label}, hidden`}>{show ? value : '•'.repeat(Math.min(24, Math.max(8, value.length)))}</code>
      {!plain && <button type="button" className="icon-btn" aria-label={show ? `Hide ${label}` : `Show ${label}`} onClick={() => setShow(s => !s)}>{show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}</button>}
      <button type="button" className="icon-btn" aria-label={`Copy ${label}`} onClick={copy}><Copy size={16} aria-hidden /></button>
    </div>
  )
}

function Restream({ id }: { id: string }) {
  const list = useAsync(() => outputs(id), [id])
  const [adding, setAdding] = useState(false)
  const [label, setLabel] = useState(''), [url, setUrl] = useState(''), [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    try { await addOutput(id, { label: label.trim(), url: url.trim(), key: key.trim() }); setAdding(false); setLabel(''); setUrl(''); setKey(''); list.reload(); toast('Destination added') }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const toggle = async (o: Output) => { try { await setOutput(id, o.id, !o.enabled); list.reload() } catch (e) { toast(errMsg(e)) } }
  const remove = async (o: Output) => { if (!confirm(`Stop restreaming to ${o.label}?`)) return; try { await removeOutput(id, o.id); list.reload() } catch (e) { toast(errMsg(e)) } }
  return (
    <section className="card bc-card" aria-labelledby="bc-re">
      <h2 id="bc-re" className="t-section"><Share2 size={18} aria-hidden /> Restream</h2>
      <p className="t-support">Send the same broadcast to YouTube, Facebook or any RTMP server at the same time. Restreamed copies are public on those platforms, outside VYBE’s ticketing.</p>
      {list.loading ? <Spinner /> : <ul className="bc-outs">{(list.data ?? []).map(o => (
        <li key={o.id}><span className="grow"><b>{o.label}</b><span className="t-meta"> · {o.url_host}</span></span>
          <label className="bc-switch"><input type="checkbox" checked={o.enabled} onChange={() => toggle(o)} /> <span>{o.enabled ? 'On' : 'Off'}</span></label>
          <button type="button" className="icon-btn" aria-label={`Remove ${o.label}`} onClick={() => remove(o)}><Trash2 size={16} aria-hidden /></button></li>))}
        {!list.data?.length && <li className="t-meta">No destinations yet.</li>}</ul>}
      {!adding ? <button type="button" className="btn" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add a destination</button> : <div className="bc-add">
        <Field id="ro-label" label="Name"><input id="ro-label" className="input" value={label} maxLength={40} placeholder="YouTube" onChange={e => setLabel(e.target.value)} /></Field>
        <Field id="ro-url" label="Server URL" hint="From the platform’s live settings, e.g. rtmps://a.rtmps.youtube.com/live2"><input id="ro-url" className="input" value={url} onChange={e => setUrl(e.target.value)} inputMode="url" autoComplete="off" /></Field>
        <Field id="ro-key" label="Stream key" hint="Sent to Cloudflare only. VYBE doesn’t keep it."><input id="ro-key" className="input" type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off" /></Field>
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button><button type="button" className="btn primary" disabled={busy || !url} onClick={add}>Add</button></div>
      </div>}
    </section>
  )
}

function Settings({ b, live, onSaved }: { b: BroadcastItem; live: boolean; onSaved: () => void }) {
  const [title, setTitle] = useState(b.title), [access, setAccess] = useState(b.access), [record, setRecord] = useState(b.record), [days, setDays] = useState(String(b.replay_days))
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { await updateBroadcast(b.id, { title: title.trim(), access, ...(live ? {} : { record }), replay_days: record ? Number(days) || 0 : 0 }); toast('Saved'); onSaved() }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <section className="card bc-card" aria-labelledby="bc-set">
      <h2 id="bc-set" className="t-section"><Radio size={18} aria-hidden /> Broadcast settings</h2>
      <Field id="bs-title" label="Name"><input id="bs-title" className="input" value={title} maxLength={80} onChange={e => setTitle(e.target.value)} /></Field>
      <Field id="bs-access" label="Who can watch"><select id="bs-access" className="select" value={access} onChange={e => setAccess(e.target.value as 'tickets' | 'public')}>
        <option value="tickets">Ticket holders</option>
        <option value="public">Anyone on VYBE, free</option></select></Field>
      <p className="t-meta">Ticket holders means people with an {ACCESS_LABEL.stream.toLowerCase()} (and anyone who bought a venue + online ticket before tickets were split). Free broadcasts have a limit on viewers at once.</p>
      <label className="row" style={{ gap: 8, margin: '8px 0' }}><input type="checkbox" checked={record} disabled={live} onChange={e => setRecord(e.target.checked)} />
        <span>Record for replay{live ? ' (fixed once live)' : ''}</span></label>
      {record && <Field id="bs-days" label="Replay for (days)" hint="0 to 30. The same people can watch it again."><input id="bs-days" className="input" inputMode="numeric" value={days} onChange={e => setDays(e.target.value.replace(/\D/g, '').slice(0, 2))} /></Field>}
      <button type="button" className="btn primary" disabled={busy} onClick={save}>Save</button>
    </section>
  )
}
