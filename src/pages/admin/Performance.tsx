import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { isMissingSchema } from '../../lib/tickets'
import { ErrorState, Spinner, Tabs, errMsg } from '../../ui'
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
      <StreamPanel />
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

/**
 * Cloudflare Stream (migration 51): copy existing post and reel videos to Stream in batches, so they play as adaptive HLS.
 * Copies only; the stored originals are never touched. New videos are copied automatically when they are published.
 * "Remove orphans" deletes Stream copies whose post was deleted (more than a day ago).
 */
function StreamPanel() {
  const [busy, setBusy] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const say = (m: string) => setLog(l => [m, ...l].slice(0, 8))
  const run = async (action: 'backfill' | 'cleanup') => {
    setBusy(true)
    try {
      if (action === 'cleanup') { const r = await callFunction<{ removed: number }>('stream-video', { action, limit: 50 }); say(`Removed ${r.removed} orphaned Stream ${r.removed === 1 ? 'copy' : 'copies'}.`); return }
      const r = await callFunction<{ videos: Record<string, string>; more: boolean }>('stream-video', { action, limit: 20 })
      const vals = Object.values(r.videos), ok = vals.filter(v => v === 'queued').length, bad = vals.length - ok
      say(vals.length ? `Sent ${ok} ${ok === 1 ? 'video' : 'videos'} to Stream${bad ? `; ${bad} could not be sent (${[...new Set(vals.filter(v => v !== 'queued'))].join('; ')})` : ''}.${r.more ? ' More remain: run again.' : ' All videos have been sent.'}` : 'Every video already has a Stream copy.')
    } catch (e) { say(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <section className="card stack" style={{ gap: 8 }} aria-labelledby="ap-stream">
      <h2 id="ap-stream" className="t-section">Video streaming (Cloudflare Stream)</h2>
      <p className="t-support">New videos get an adaptive Stream copy when they are published. Existing videos are copied in batches of 20; the stored originals are never changed or deleted. A video plays from Stream once Cloudflare has finished processing it, and from the stored file until then.</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn primary" disabled={busy} onClick={() => run('backfill')}>Copy existing videos</button>
        <button className="btn" disabled={busy} onClick={() => run('cleanup')}>Remove orphaned copies</button>
      </div>
      {log.length > 0 && <ul className="t-meta" role="status" style={{ margin: 0, paddingLeft: 18 }}>{log.map((m, i) => <li key={i}>{m}</li>)}</ul>}
    </section>
  )
}

