import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { isMissingSchema } from '../../lib/tickets'
import { ErrorState, Spinner, Tabs, errMsg, toast } from '../../ui'
import { callFunction } from '../../lib/functions'

interface Row { name: string; route: string; mode: string; n: number; p50: number; p75: number; p95: number }
type Days = '1' | '7' | '30'

const LABELS: Record<string, { label: string; unit: 'ms' | 'score' | 'count' }> = {
  first_post: { label: 'First post on screen', unit: 'ms' },
  lcp: { label: 'Largest content painted (LCP)', unit: 'ms' },
  fcp: { label: 'First content painted (FCP)', unit: 'ms' },
  inp: { label: 'Slowest tap response (INP)', unit: 'ms' },
  cls: { label: 'Layout shift (CLS)', unit: 'score' },
  ttfb: { label: 'Server first byte (TTFB)', unit: 'ms' },
  reel_start: { label: 'Reel start-up', unit: 'ms' },
  reel_stall_ms: { label: 'Reel stall length', unit: 'ms' },
  live_first_frame: { label: 'Live: first video frame', unit: 'ms' },
  live_reconnect: { label: 'Live: reconnections', unit: 'count' },
  feed_first_page: { label: 'Feed: first page loaded', unit: 'ms' },
  feed_next_page: { label: 'Feed: next page loaded', unit: 'ms' },
}
const fmt = (v: number, unit: string) => unit === 'score' ? v.toFixed(3) : unit === 'count' ? String(Math.round(v)) : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`

/**
 * Admin → Performance: what real devices measure, as percentiles (p75 is the usual target). Numbers come from one session
 * in four, anonymously (lib/metrics.ts, migration 25); rows with few samples are shown but marked, never extrapolated.
 */
export default function AdminPerformance() {
  const [days, setDays] = useState<Days>('7')
  const rows = useAsync(async () => {
    const { data, error } = await supabase.rpc('client_metrics_summary', { days: Number(days) })
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as Row[]
  }, [days])
  const groups = new Map<string, Row[]>()
  for (const r of rows.data ?? []) groups.set(r.name, [...(groups.get(r.name) ?? []), r])
  const order = Object.keys(LABELS).filter(k => groups.has(k))
  return (
    <div className="stack">
      <ProblemReports />
      <StreamPanel />
      <ScreenActivity />
      <Recommendations />
      <MediaHealthPanel days={days} />
      <TierPanel days={days} />
      <Tabs value={days} onChange={setDays} items={[{ id: '1', label: '24 hours' }, { id: '7', label: '7 days' }, { id: '30', label: '30 days' }]} />
      {rows.loading && !rows.data ? <Spinner />
        : rows.error ? <ErrorState message={rows.error} onRetry={rows.reload} />
        : rows.data === null ? <p className="notice" role="status">Performance numbers need database update 25.</p>
        : !order.length ? <p className="notice" role="status">No samples yet for this period. One visit in four from signed-in members reports its numbers, so they appear as people use the app.</p>
        : order.map(name => {
            const { label, unit } = LABELS[name]
            return (
              <section key={name} className="card">
                <h2 className="t-section">{label}</h2>
                <table className="fin-table">
                  <thead><tr><th scope="col">Screen · data mode</th><th scope="col">Samples</th><th scope="col">p50</th><th scope="col">p75</th><th scope="col">p95</th></tr></thead>
                  <tbody>{groups.get(name)!.map(r => (
                    <tr key={`${r.route}-${r.mode}`}>
                      <th scope="row">{r.route} · {r.mode}{r.n < 20 && <span className="t-meta"> (few samples)</span>}</th>
                      <td>{r.n}</td><td>{fmt(r.p50, unit)}</td><td>{fmt(r.p75, unit)}</td><td>{fmt(r.p95, unit)}</td>
                    </tr>))}</tbody>
                </table>
              </section>
            )
          })}
    </div>
  )
}

const TIER_ORDER = ['excellent', 'good', 'moderate', 'poor', 'critical', 'offline', 'unknown']
/** By measured network tier (migration 97): the same percentiles, split by how good the member's connection was. */
function TierPanel({ days }: { days: Days }) {
  const r = useAsync(async () => {
    const { data, error } = await supabase.rpc('client_metrics_by_tier', { days: Number(days) })
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as { name: string; route: string; tier: string; n: number; p50: number; p75: number; p95: number }[]
  }, [days])
  const keys = ['first_post', 'lcp', 'inp', 'reel_start', 'reel_stall_ms', 'feed_next_page']
  const rows = (r.data ?? []).filter(x => keys.includes(x.name)).sort((a, b) => keys.indexOf(a.name) - keys.indexOf(b.name) || a.route.localeCompare(b.route) || TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier))
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-tier">
      <h2 className="t-section" id="ap-tier">By network (measured on the device)</h2>
      {r.loading && !r.data ? <Spinner /> : r.error ? <ErrorState message={r.error} onRetry={r.reload} />
        : r.data === null ? <p className="notice" role="status">Needs database update 105.</p>
        : !rows.length ? <p className="t-meta">No samples with a network tier yet.</p>
        : <table className="fin-table">
            <thead><tr><th scope="col">Measure · screen · network</th><th scope="col">Samples</th><th scope="col">p50</th><th scope="col">p75</th><th scope="col">p95</th></tr></thead>
            <tbody>{rows.map(x => { const u = LABELS[x.name]?.unit ?? 'ms'; return (
              <tr key={`${x.name}-${x.route}-${x.tier}`}>
                <th scope="row">{LABELS[x.name]?.label ?? x.name} · {x.route} · {x.tier}{x.n < 20 && <span className="t-meta"> (few samples)</span>}</th>
                <td>{x.n}</td><td>{fmt(x.p50, u)}</td><td>{fmt(x.p75, u)}</td><td>{fmt(x.p95, u)}</td>
              </tr>) })}</tbody>
          </table>}
    </section>
  )
}

/** Screen activity (migration 75): anonymous daily tallies per screen and action. No person, device or post is recorded. */
function ScreenActivity() {
  const [days, setDays] = useState('14')
  const r = useAsync(async () => {
    const { data, error } = await supabase.rpc('ui_counts_summary', { p_days: Number(days) })
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as { screen: string; action: string; n: number }[]
  }, [days])
  const by = new Map<string, { action: string; n: number }[]>()
  for (const x of r.data ?? []) by.set(x.screen, [...(by.get(x.screen) ?? []), x])
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-ui">
      <div className="row between"><h2 id="ap-ui" className="t-section">Screen activity</h2>
        <select className="input" style={{ width: 'auto' }} value={days} onChange={e => setDays(e.target.value)} aria-label="Period"><option value="1">24 hours</option><option value="14">14 days</option><option value="90">90 days</option></select></div>
      <p className="t-meta">How often each action happened. Anonymous totals only: no person, device or post is stored.</p>
      {r.loading && !r.data ? <Spinner /> : r.error ? <ErrorState message={r.error} onRetry={r.reload} />
        : r.data === null ? <p className="notice" role="status">Needs database update 79.</p>
        : !by.size ? <p className="t-meta">Nothing recorded yet for this period.</p>
        : [...by].map(([screen, rows]) => (
          <table key={screen} className="fin-table">
            <caption className="t-name" style={{ textAlign: 'left' }}>{screen}</caption>
            <thead><tr><th scope="col">Action</th><th scope="col">Times</th></tr></thead>
            <tbody>{rows.map(x => <tr key={x.action}><th scope="row">{x.action.replace(/_/g, ' ')}</th><td>{x.n.toLocaleString()}</td></tr>)}</tbody>
          </table>))}
    </section>
  )
}

interface RecRow { surface: string; slot: string; ranker: string; ranker_version: number; shown: number; people: number; opened: number; acted: number; kinds: Record<string, number> }
const RANKER_LABEL: Record<string, string> = {
  home_rails: 'Home rail order', feed_suggestions: 'Suggestions (interests, friends, place)', event_ranking: 'Event ranking', discovery_surprise: 'Something different',
  recency: 'Newest first', shuffle: 'Random order', schedule: 'Soonest first', rerank: 'Shared re-rank',
}
const rate = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(n / d < 0.01 ? 2 : 1)}%` : '–')

/** Recommendations (migrations 96 and 98): what was shown, opened and acted on, per surface, source and version, plus who
 *  gets the shared re-rank and how many people are in the Home rail experiment. Real rows only; no person is named. */
function Recommendations() {
  const [days, setDays] = useState('14')
  const [busy, setBusy] = useState(false)
  const perf = useAsync(async () => {
    const { data, error } = await supabase.rpc('rec_performance', { p_days: Number(days) })
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as RecRow[]
  }, [days])
  const conf = useAsync(async () => {
    const { data, error } = await supabase.rpc('admin_rec_config')
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return data as { rerank: 'off' | 'staff' | 'all'; bandit_share: number; updated_at: string }
  }, [])
  const save = async (rerank: string, share: number) => {
    setBusy(true)
    try {
      const { error } = await supabase.rpc('admin_set_rec_config', { p_rerank: rerank, p_bandit_share: share })
      if (error) throw error
      await conf.reload()
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const refresh = async () => {
    setBusy(true)
    try { const { error } = await supabase.rpc('admin_rec_outcomes_refresh'); if (error) throw error; await perf.reload() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const c = conf.data
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-rec">
      <div className="row between"><h2 id="ap-rec" className="t-section">Recommendations</h2>
        <select className="input" style={{ width: 'auto' }} value={days} onChange={e => setDays(e.target.value)} aria-label="Recommendations period"><option value="1">24 hours</option><option value="14">14 days</option><option value="90">90 days</option></select></div>
      <p className="t-meta">Cards people actually saw (at least half on screen), how many they opened, and how many led to a real action within 7 days: a ticket, an RSVP, a follow, a join, an application, or a reaction, save or comment. Actions are matched every hour.</p>
      {c && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <label className="field" style={{ minWidth: 200 }}><span>Shared re-rank</span>
            <select className="input" value={c.rerank} disabled={busy} onChange={e => void save(e.target.value, c.bandit_share)}>
              <option value="off">Off</option><option value="staff">Staff only</option><option value="all">Everyone</option>
            </select></label>
          <label className="field" style={{ minWidth: 200 }}><span>Home rail experiment (version 2)</span>
            <select className="input" value={String(c.bandit_share)} disabled={busy} onChange={e => void save(c.rerank, Number(e.target.value))}>
              {[0, 10, 20, 50].map(n => <option key={n} value={n}>{n ? `${n}% of people` : 'Not running'}</option>)}
            </select></label>
          <button className="btn sm" disabled={busy} onClick={() => void refresh()} style={{ alignSelf: 'end' }}>Match actions now</button>
        </div>)}
      {perf.loading && !perf.data ? <Spinner /> : perf.error ? <ErrorState message={perf.error} onRetry={perf.reload} />
        : perf.data === null ? <p className="notice" role="status">Needs database update 106.</p>
        : !perf.data.length ? <p className="t-meta">Nothing recorded yet for this period. Rows appear as signed-in people use Home and Trending.</p>
        : <table className="fin-table">
            <thead><tr><th scope="col">Where</th><th scope="col">Source · version</th><th scope="col">Shown</th><th scope="col">People</th><th scope="col">Opened</th><th scope="col">Acted</th></tr></thead>
            <tbody>{perf.data.map(r => (
              <tr key={`${r.surface}:${r.slot}:${r.ranker}:${r.ranker_version}`}>
                <th scope="row">{r.surface} · {r.slot.replace(/_/g, ' ')}</th>
                <td>{RANKER_LABEL[r.ranker] ?? r.ranker} · v{r.ranker_version}</td>
                <td>{r.shown.toLocaleString()}</td><td>{r.people.toLocaleString()}</td>
                <td>{r.opened.toLocaleString()} <span className="t-meta">({rate(r.opened, r.shown)})</span></td>
                <td>{r.acted.toLocaleString()} <span className="t-meta">({rate(r.acted, r.shown)})</span></td>
              </tr>))}</tbody>
          </table>}
      <p className="t-meta">To compare versions, read the same place and source across versions; small counts (under a few hundred shown) are too noisy to decide on.</p>
    </section>
  )
}

const HEALTH_LABEL: Record<string, string> = {
  upload_picture: 'Picture uploads', upload_sound: 'Voice note and song uploads', upload_file: 'Chat file uploads', upload_video: 'Video uploads',
  play_video: 'Videos starting to play', sign_media: 'Media links (signing)',
}
const REASON_LABEL: Record<string, string> = { network: 'connection dropped', rejected: 'refused', server: 'service error', offline: 'offline', playback: 'could not play', slow: 'too slow', other: 'other' }
interface Health { event: string; ok: number; failed: number; fail_rate: number | null; reasons: Record<string, number>; by_net: Record<string, number> }

/** Media health (migration 56): how often uploads, playback and media links worked on real devices, and why they failed. */
function MediaHealthPanel({ days }: { days: Days }) {
  const rows = useAsync(async () => {
    const { data, error } = await supabase.rpc('media_health_summary', { days: Number(days) })
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as Health[]
  }, [days])
  const pct = (v: number | null) => (v == null ? '–' : `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`)
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-health">
      <h2 id="ap-health" className="t-section">Media health</h2>
      <p className="t-support">Counts from every signed-in device: uploads, videos starting to play and media links, and why the failures happened. A sudden rise in failures usually means R2, Stream or the media function is having trouble.</p>
      {rows.loading && !rows.data ? <Spinner />
        : rows.error ? <ErrorState message={rows.error} onRetry={rows.reload} />
        : rows.data === null ? <p className="notice" role="status">Media health needs database update 56.</p>
        : !rows.data.length ? <p className="notice" role="status">Nothing reported for this period yet. Counts appear as members upload and watch.</p>
        : <table className="fin-table">
            <thead><tr><th scope="col">What</th><th scope="col">Worked</th><th scope="col">Failed</th><th scope="col">Failure rate</th><th scope="col">Why it failed</th></tr></thead>
            <tbody>{rows.data.map(r => {
              const alarm = (r.fail_rate ?? 0) >= 0.05 && r.ok + r.failed >= 20
              const why = Object.entries(r.reasons ?? {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${REASON_LABEL[k] ?? k} ${n}`).join(', ')
              return (
                <tr key={r.event}>
                  <th scope="row">{HEALTH_LABEL[r.event] ?? r.event}{r.ok + r.failed < 20 && <span className="t-meta"> (few reports)</span>}</th>
                  <td>{r.ok}</td><td>{r.failed}</td>
                  <td className={alarm ? 'mh-alarm' : undefined}>{pct(r.fail_rate)}{alarm && <span className="sr-only"> (high)</span>}</td>
                  <td className="t-meta">{why || '–'}</td>
                </tr>
              )
            })}</tbody>
          </table>}
    </section>
  )
}

/**
 * Cloudflare Stream (migration 51): copy existing post and reel videos to Stream in batches, so they play as adaptive HLS.
 * Copies only; the stored originals are never touched. New videos are copied automatically when they are published.
 * "Remove orphans" deletes Stream copies whose post was deleted (more than a day ago).
 */
/** Moving member media off Supabase Storage (migrations 51 and 52): pictures to R2, videos to Stream. Nothing is deleted. */
type Progress = { kind: 'pictures' | 'sounds' | 'files' | 'brand' | 'videos'; moved: number; remaining: number; failed: number }
type Auto = { enabled: boolean; changed_at: string | null; last_run_at: string | null; last_result: string | null }
const KIND_LABEL: Record<Progress['kind'], string> = { pictures: 'Pictures on R2', sounds: 'Voice notes and songs on R2', files: 'Chat files on R2', brand: 'Brand media (hero, billboards, promos, tiles, music catalogue) on R2', videos: 'Videos on Stream' }
function StreamPanel() {
  const [busy, setBusy] = useState<string | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [progress, setProgress] = useState<Progress[] | null>(null)
  const [auto, setAuto] = useState<Auto | null>(null)
  const stop = useRef(false)
  const say = (m: string) => setLog(l => [m, ...l].slice(0, 10))
  const refresh = useCallback(async () => {
    try { const r = await callFunction<{ progress: Progress[]; auto: Auto | null }>('media-url', { action: 'progress' }); setProgress(r.progress); setAuto(r.auto) } catch (e) { say(errMsg(e)) }
  }, [])
  // Automatic copying: the database runs one batch every 5 minutes while this is on.
  const toggleAuto = async () => {
    const on = !auto?.enabled
    setBusy('auto')
    try { await callFunction('media-url', { action: 'auto', on }); say(on ? 'Automatic copying is on: a batch runs every 5 minutes.' : 'Automatic copying is off.') } catch (e) { say(errMsg(e)) } finally { setBusy(null); void refresh() }
  }
  useEffect(() => { void refresh() }, [refresh])
  // Copies in batches until nothing is left (or Stop): each batch is one short server call.
  const move = async (what: 'pictures' | 'videos') => {
    setBusy(what); stop.current = false
    let copied = 0, other = 0
    try {
      for (let round = 0; round < 500 && !stop.current; round++) {
        const r = await callFunction<{ pictures?: Record<string, string>; videos?: Record<string, string>; more: boolean }>('media-url', { action: what === 'pictures' ? 'copy-pictures' : 'copy-videos', limit: what === 'pictures' ? 15 : 10 })
        const vals = Object.values((what === 'pictures' ? r.pictures : r.videos) ?? {})
        const ok = vals.filter(v => v === 'copied' || v === 'queued').length
        copied += ok; other += vals.length - ok
        say(`${what === 'pictures' ? 'Pictures, sounds, files and brand media' : 'Videos'}: ${copied} copied${other ? `, ${other} set aside or to retry` : ''}${r.more ? '…' : '. Done.'}`)
        void refresh()
        if (!r.more || !vals.length || ok === 0) break
      }
    } catch (e) { say(errMsg(e)) } finally { setBusy(null); void refresh() }
  }
  const cleanup = async () => {
    setBusy('cleanup')
    try {
      const [a, b] = await Promise.all([callFunction<{ removed: number }>('media-url', { action: 'cleanup', limit: 25 }), callFunction<{ removed: number }>('stream-video', { action: 'cleanup', limit: 50 })])
      say(`Removed ${a.removed} unused ${a.removed === 1 ? 'upload' : 'uploads'} from R2 and ${b.removed} unused ${b.removed === 1 ? 'video' : 'videos'} from Stream.`)
    } catch (e) { say(errMsg(e)) } finally { setBusy(null) }
  }
  const row = (k: Progress['kind']) => progress?.find(p => p.kind === k)
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-stream">
      <h2 id="ap-stream" className="t-section">Media storage (Cloudflare R2 and Stream)</h2>
      <p className="t-support">Everything new goes straight to Cloudflare: pictures, voice notes, songs and chat files to R2, videos to Stream. Supabase Storage no longer receives new files. Existing ones are copied in batches (by hand below, or automatically): each copy is checked by size before Cloudflare serves it, and until then the file is served from Supabase Storage as before. Nothing is deleted from Supabase Storage.</p>
      {progress && <ul className="t-meta" style={{ margin: 0, paddingLeft: 18 }}>
        {(['pictures', 'sounds', 'files', 'brand', 'videos'] as const).map(k => { const p = row(k); return p ? <li key={k}>{KIND_LABEL[k]}: {p.moved} copied, {p.remaining} still to copy{p.failed ? `, ${p.failed} set aside (damaged or missing originals)` : ''}</li> : null })}
      </ul>}
      <label className="row" style={{ gap: 10, alignItems: 'center' }}>
        <input type="checkbox" role="switch" aria-checked={Boolean(auto?.enabled)} checked={Boolean(auto?.enabled)} disabled={!auto || Boolean(busy)} onChange={() => void toggleAuto()} />
        <span><b>Copy automatically</b><span className="t-meta" style={{ display: 'block' }}>{auto?.enabled ? 'On: pictures, sounds, files and videos are copied in the background every 5 minutes.' : 'Off: copy with the buttons below.'}{auto?.last_run_at ? ` Last run ${new Date(auto.last_run_at).toLocaleString()}${auto.last_result ? `: ${auto.last_result}` : ''}.` : ''}</span></span>
      </label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={Boolean(busy)} onClick={() => move('pictures')}>{busy === 'pictures' ? 'Copying to R2…' : 'Copy pictures, sounds, files and brand media to R2'}</button>
        <button className="btn primary" disabled={Boolean(busy)} onClick={() => move('videos')}>{busy === 'videos' ? 'Copying videos…' : 'Copy videos to Stream'}</button>
        {busy && busy !== 'cleanup' && busy !== 'auto' && <button className="btn" onClick={() => { stop.current = true }}>Stop after this batch</button>}
        <button className="btn" disabled={Boolean(busy)} onClick={cleanup}>Remove unused uploads</button>
      </div>
      {log.length > 0 && <ul className="t-meta" role="status" style={{ margin: 0, paddingLeft: 18 }}>{log.map((m, i) => <li key={i}>{m}</li>)}</ul>}
    </section>
  )
}


interface Report { id: string; kind: 'problem' | 'question'; body: string; diagnostics: Record<string, unknown> | null; created_at: string; handled_at: string | null; profiles: { username: string; display_name: string | null } | null }
/** From the App Centre's Report a problem / Contact support (migration 109). Only staff can read these. */
function ProblemReports() {
  const [all, setAll] = useState(false)
  const list = useAsync(async () => {
    let q = supabase.from('app_problem_reports').select('id,kind,body,diagnostics,created_at,handled_at,profiles:author(username,display_name)').order('created_at', { ascending: false }).limit(50)
    if (!all) q = q.is('handled_at', null)
    const { data, error } = await q
    if (error) { if (isMissingSchema(error)) return null; throw error }
    return (data ?? []) as unknown as Report[]
  }, [all])
  const done = async (id: string) => {
    const { data: u } = await supabase.auth.getUser()
    const { error } = await supabase.from('app_problem_reports').update({ handled_at: new Date().toISOString(), handled_by: u.user?.id ?? null }).eq('id', id)
    if (error) return toast(errMsg(error))
    list.reload()
  }
  return (
    <section className="card">
      <h2 className="t-section">App problem reports</h2>
      <label className="row" style={{ gap: 8, marginBottom: 8 }}><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Include handled</label>
      {list.loading && !list.data ? <Spinner />
        : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
        : list.data === null ? <p className="notice" role="status">Problem reports need database update 117.</p>
        : !list.data.length ? <p className="t-meta">No {all ? '' : 'open '}reports.</p>
        : <div className="stack" style={{ gap: 10 }}>{list.data.map(r => (
          <div key={r.id} className="stack" style={{ gap: 4, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <p className="t-meta">{r.kind === 'problem' ? 'Problem' : 'Question'} · @{r.profiles?.username ?? 'unknown'} · {new Date(r.created_at).toLocaleString()} · ref {r.id.slice(0, 8)}</p>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{r.body}</p>
            {r.diagnostics && <p className="t-meta">{Object.entries(r.diagnostics).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</p>}
            {r.handled_at ? <p className="t-meta">Handled {new Date(r.handled_at).toLocaleString()}</p> : <button className="btn sm" style={{ justifySelf: 'start' }} onClick={() => void done(r.id)}>Mark handled</button>}
          </div>))}</div>}
    </section>
  )
}
