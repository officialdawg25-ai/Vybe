import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Bookmark, ChevronDown, ChevronRight, Info, Search, X } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Empty, ErrorState, Field, Popover, Sheet, Spinner, errMsg, toast } from '../../ui'

/* ---- Data and permissions ---- */
export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}
export type Json = Record<string, any>   // rows of many shapes from the admin_* functions
export interface Me { roles: { key: string; name: string }[]; permissions: string[]; session_ok: boolean; mfa_required: boolean; reauth_hours: number; aal: string; emergency_until: string | null; legacy?: boolean }
export const MeContext = createContext<{ me: Me; reload: () => void } | null>(null)
/** What the interface may offer. The database checks every one of these again. */
export function useMe() {
  const c = useContext(MeContext)!
  const role = (...r: string[]) => c.me.roles.some(x => r.includes(x.key))
  return { ...c, can: (p: string) => p === 'super' ? role('super_admin') : p === 'dispute' ? role('super_admin', 'dispute_reviewer') : p === 'moderate' ? role('super_admin', 'trust_safety') : c.me.permissions.includes(p) }
}

/* ---- Words ---- */
const SAY: Record<string, string> = { dau: 'Daily active', wau: 'Weekly active', mau: 'Monthly active', gmv: 'Gross sales', android: 'Android', ios: 'iPhone', macos: 'Mac', windows: 'Windows', updated_at: 'Measured', api: 'API', ai: 'AI', url: 'URL' }
export const words = (s: unknown) => { if (SAY[String(s)]) return SAY[String(s)]; const t = String(s ?? '').replace(/[_.]/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1) }
export const num = (n: unknown, digits = 0) => n == null || n === '' ? '–' : Number(n).toLocaleString('en-ZA', { maximumFractionDigits: digits })
export const zar = (cents: unknown) => cents == null ? '–' : (Number(cents) / 100).toLocaleString('en-ZA', { style: 'currency', currency: 'ZAR' })
export const cash = (n: unknown, cur: string) => n == null ? '–' : Number(n).toLocaleString('en-ZA', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: Math.abs(Number(n)) < 1 && Number(n) !== 0 ? 4 : 2 })
export const bytes = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`
const TZ = 'Africa/Johannesburg'
export const when = (s: unknown) => s ? new Date(String(s)).toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '–'
export const dayText = (s: unknown) => s ? new Date(`${String(s).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'
export const monthText = (s: string) => new Date(`${s.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' })
export const ago = (s: unknown) => {
  if (!s) return 'never'
  const m = Math.round((Date.now() - +new Date(String(s))) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ })

/* ---- Page furniture ---- */
export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = `${title} · VYBE Administration` }, [title])
  return <div className="cc-page">
    <header className="cc-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{actions && <div className="cc-actions">{actions}</div>}</header>
    {children}
  </div>
}
export function Section({ title, hint, actions, children }: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <section className="cc-sec"><div className="cc-sec-h"><div><h2>{title}</h2>{hint && <p>{hint}</p>}</div>{actions && <div className="cc-actions">{actions}</div>}</div>{children}</section>
}
/** Tabs kept in the address, so a view can be linked to and reopened. */
export function useTab<T extends string>(items: [T, string, boolean?][]): [T, ReactNode] {
  const [sp, set] = useSearchParams()
  const shown = items.filter(i => i[2] !== false)
  const cur = (shown.find(i => i[0] === sp.get('tab')) ?? shown[0])?.[0]
  const bar = useRef<HTMLElement>(null)
  useEffect(() => { const b = bar.current, a = b?.querySelector<HTMLElement>('[aria-current]'); if (b && a) b.scrollLeft = a.offsetLeft - 40 }, [cur])
  return [cur, <nav key="tabs" ref={bar} className="cc-tabs" aria-label="Views">{shown.map(([k, l]) => <button key={k} type="button" aria-current={k === cur ? 'page' : undefined} onClick={() => set(k === shown[0][0] ? {} : { tab: k })}>{l}</button>)}</nav>]
}
const GOOD = /^(up|active|paid|valid|used|ok|resolved|succeeded|sent|verified|approved|completed|connected|keep|published|upcoming|on now|fulfilled|confirmed|public)$/, BAD = /^(down|failed|suspended?|cancelled|refused|rejected|critical|urgent|overdue|error|revoked|removed|expired|chargeback)$/, WARN = /^(degraded|pending|open|waiting|submitted|reviewing|under review|in review|needs token|scheduled|sending|high|warning|escalated|disputed|limit posting|soon|investigating|acknowledged|draft|refund asked|processing|requested)$/
export function Status({ s, label }: { s: unknown; label?: string }) {
  if (s == null || s === '') return <>–</>
  const t = String(s).replace(/_/g, ' ')
  return <span className={`cc-st ${GOOD.test(t) ? 'ok' : BAD.test(t) ? 'bad' : WARN.test(t) ? 'warn' : ''}`}><i aria-hidden />{label ?? words(t)}</span>
}
export function Load<T>({ q, children }: { q: { data: T | null; error: string | null; loading: boolean; reload: () => void }; children: (d: T) => ReactNode }) {
  if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />
  if (q.data == null) return q.loading ? <Spinner /> : <Empty title="Nothing here" />
  return <>{children(q.data)}</>
}
/** Pairs of facts about one record. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="cc-facts">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? '–'}</dd></div>)}</dl>
}

/* ---- Tables ---- */
export interface Col<R = Json> { h: string; v: (r: R) => ReactNode; n?: boolean; w?: string }
export function Table({ cols, rows, empty, onRow, to, label }: { cols: Col[]; rows: Json[]; empty?: string; onRow?: (r: Json) => void; to?: (r: Json) => string; label: string }) {
  const nav = useNavigate()
  if (!rows.length) return <p className="cc-none">{empty ?? 'Nothing to show.'}</p>
  const act = onRow || to
  const go = (r: Json) => (to ? nav(to(r)) : onRow?.(r))
  return <div className="cc-tw" tabIndex={0} role="region" aria-label={label}><table className="cc-t"><thead><tr>{cols.map(c => <th key={c.h} scope="col" className={c.n ? 'n' : ''}>{c.h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.id ?? r.key ?? i} className={act ? 'go' : ''} onClick={act ? e => { if (!(e.target as HTMLElement).closest('a,button,input,select')) go(r) } : undefined}>
      {cols.map((c, j) => <td key={c.h} className={c.n ? 'n' : ''}>{j === 0 && act ? (to ? <Link to={to(r)}>{c.v(r)}</Link> : <button type="button" className="cc-link" onClick={() => go(r)}>{c.v(r)}</button>) : c.v(r)}</td>)}</tr>)}</tbody></table></div>
}
/** A list of records from the server: search, filter, saved views and paging, all in the address. */
export function Records({ load, cols, filters, placeholder, to, onRow, label, note, reloadKey, k = '' }: { load: (q: string, f: string, before: Json | null) => Promise<Json[]>; cols: Col<Json>[]; filters?: string[]; placeholder: string; to?: (r: Json) => string; onRow?: (r: Json) => void; label: string; note?: ReactNode; reloadKey?: unknown; k?: string }) {
  const [sp, set] = useSearchParams()
  const q = sp.get(`${k}q`) ?? '', f = sp.get(`${k}f`) ?? filters?.[0] ?? 'all'
  const [text, setText] = useState(q)
  const [more, setMore] = useState<Json[]>([]), [end, setEnd] = useState(false)
  const [busy, run] = useSubmit()
  useEffect(() => { setText(q) }, [q])
  const first = useAsync(() => load(q, f, null), [q, f, reloadKey])
  useEffect(() => { setMore([]); setEnd(false) }, [first.data])
  const put = (o: Record<string, string>) => set(p => { const n = new URLSearchParams(p); for (const [a, b] of Object.entries(o)) if (b) n.set(k + a, b); else n.delete(k + a); return n }, { replace: true })
  const rows = [...(first.data ?? []), ...more]
  return <div className="cc-rec">
    <form className="cc-bar" role="search" onSubmit={e => { e.preventDefault(); put({ q: text.trim() }) }}>
      <label className="cc-search"><Search size={16} aria-hidden /><input value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} aria-label={placeholder} />{q && <button type="button" aria-label="Clear search" onClick={() => put({ q: '' })}><X size={14} /></button>}</label>
      {filters && <select className="cc-sel" aria-label="Filter" value={f} onChange={e => put({ f: e.target.value === filters[0] ? '' : e.target.value })}>{filters.map(x => <option key={x} value={x}>{words(x)}</option>)}</select>}
      <SavedViews />
    </form>
    {note && <p className="cc-note">{note}</p>}
    <Load q={first}>{() => <Table cols={cols} rows={rows} to={to} onRow={onRow} label={label} empty={q || f !== (filters?.[0] ?? 'all') ? 'No records match.' : 'No records yet.'} />}</Load>
    {rows.length > 0 && rows.length % 50 === 0 && !end && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { try { const n = await load(q, f, rows[rows.length - 1]); setMore(m => [...m, ...n]); if (n.length < 50) setEnd(true) } catch (e) { toast(errMsg(e)) } })}>Show more</button>}
  </div>
}
export const list = (kind: string) => (q: string, f: string, b: Json | null) => rpc<Json[]>('admin_list', { p_kind: kind, p_q: q, p_filter: f, p_before: b?.at ?? null })

/** Named searches on this page, kept per administrator. */
function SavedViews() {
  const { pathname, search } = useLocation(), nav = useNavigate()
  const page = pathname.replace(/\/$/, '')
  const v = useAsync(() => rpc<{ id: string; name: string; query: string }[]>('admin_views', { p_page: page }), [page])
  const save = async () => { const name = prompt('Name this view'); if (!name?.trim()) return; try { await rpc('admin_view_save', { p_page: page, p_name: name, p_query: search }); v.reload(); toast('View saved') } catch (e) { toast(errMsg(e)) } }
  return <Popover label="Saved views" className="cc-pop" trigger={<><Bookmark size={16} aria-hidden /> Views</>}>
    <div className="cc-views">{(Array.isArray(v.data) ? v.data : []).map(x => <div key={x.id}><button type="button" role="menuitem" onClick={() => nav(page + x.query)}>{x.name}</button><button type="button" role="menuitem" aria-label={`Remove ${x.name}`} onClick={() => void rpc('admin_view_save', { p_page: page, p_name: '', p_query: '', p_remove: x.id }).then(v.reload, e => toast(errMsg(e)))}><X size={14} /></button></div>)}
      <button type="button" role="menuitem" className="cc-views-new" onClick={() => void save()}>Save this view</button></div>
  </Popover>
}

/* ---- Time ---- */
const SPANS: [string, string, number][] = [['1', 'Today', 1], ['7', '7 days', 7], ['30', '30 days', 30], ['90', '90 days', 90]]
/** The reporting period, in South African days, kept in the address. */
export function usePeriod(initial = '30', day = false) {
  const [sp, set] = useSearchParams()
  const raw = sp.get('p') ?? initial, p = raw === '24h' && !day ? '1' : raw, rolling = p === '24h', end = today()
  const custom = p === 'custom', n = rolling ? 2 : SPANS.find(s => s[0] === p)?.[2] ?? 30
  const from = custom ? sp.get('from') ?? shift(end, -29) : shift(end, 1 - n), to = custom ? sp.get('to') ?? end : end
  const put = (o: Record<string, string>) => set(q => { const x = new URLSearchParams(q); for (const [k, v] of Object.entries(o)) x.set(k, v); return x }, { replace: true })
  const picker = <div className="cc-period" role="group" aria-label="Period">
    {day && <button type="button" aria-pressed={rolling} onClick={() => put({ p: '24h' })}>24 hours</button>}
    {SPANS.map(([k, l]) => <button key={k} type="button" aria-pressed={p === k} onClick={() => put({ p: k })}>{l}</button>)}
    <button type="button" aria-pressed={custom} onClick={() => put({ p: 'custom', from, to })}>Custom</button>
    {custom && <><input type="date" aria-label="From" value={from} max={to} onChange={e => e.target.value && put({ from: e.target.value })} /><input type="date" aria-label="To" value={to} min={from} max={end} onChange={e => e.target.value && put({ to: e.target.value })} /></>}
  </div>
  return { from, to, picker, rolling, text: rolling ? 'The last 24 hours' : from === to ? dayText(from) : `${dayText(from)} to ${dayText(to)}` }
}

/* ---- Numbers ---- */
export interface Metric { key: string; area: string; kind: 'level' | 'flow' | string; name: string; unit: string; value: number | null; previous: number | null; series: [string, number][]; source: string; method: string; definition: string; updated_at: string | null; days_measured: number; error: string | null }
export const metricValue = (m: Pick<Metric, 'unit'>, v: number | null) => v == null ? 'No data' : m.unit === 'zar_cents' ? zar(v) : m.unit === 'percent' ? `${num(v, 1)} %` : num(v)
type MetricSet = { metrics: Metric[]; recording_since: string | null }
export function useMetrics(from: string, to: string, area?: string, rolling = false) {
  return useAsync(() => rolling ? rpc<MetricSet>('admin_metrics_24h', { p_area: area ?? null }) : rpc<MetricSet>('admin_metrics', { p_from: from, p_to: to, p_area: area ?? null }), [from, to, area, rolling])
}
/** A row of figures. Each opens to its definition, source, method and time, with its history. */
export function Figures({ metrics, keys, links = {} }: { metrics: Metric[]; keys: string[]; links?: Record<string, string> }) {
  const [open, setOpen] = useState<Metric | null>(null)
  const shown = keys.map(k => metrics.find(m => m.key === k)).filter((m): m is Metric => Boolean(m))
  if (!shown.length) return <p className="cc-none">No figures you can see here.</p>
  return <>
    <div className="cc-figs">{shown.map(m => {
      const d = m.value != null && m.previous ? Math.round((m.value - m.previous) / Math.abs(m.previous) * 100) : null
      return <button key={m.key} type="button" className="cc-fig" onClick={() => setOpen(m)} aria-label={`${m.name}: ${metricValue(m, m.value)}. Open details`}>
        <span>{m.name}<Info size={13} aria-hidden /></span><b className={m.value == null ? 'none' : ''}>{metricValue(m, m.value)}</b>
        <small>{m.error ? 'Could not be measured' : d == null ? (m.kind === 'level' ? `Now · ${ago(m.updated_at)}` : 'No earlier period to compare') : `${d > 0 ? '+' : ''}${d} % on the period before`}</small>
      </button>})}</div>
    {open && <Sheet title={open.name} onClose={() => setOpen(null)}>
      <p className="cc-big">{metricValue(open, open.value)}</p>
      {open.series.length > 1 && <Line label={open.name} points={open.series} fmt={v => metricValue(open, v)} />}
      <Facts rows={[['Means', open.definition], ['Read from', open.source], ['How', open.method], ['Last measured', when(open.updated_at)], ['Days measured in this period', num(open.days_measured)], ...(open.error ? [['Problem', open.error] as [string, ReactNode]] : [])]} />
      {links[open.key] && <Link className="btn" to={links[open.key]}>See the records <ChevronRight size={16} aria-hidden /></Link>}
    </Sheet>}
  </>
}

/** One measure over days: a line with a crosshair, and the same numbers as a table. Days nobody measured leave a gap. */
export function Line({ points, label, fmt = v => num(v) }: { points: [string, number][]; label: string; fmt?: (v: number) => string }) {
  const [at, setAt] = useState<number | null>(null)
  const box = useRef<SVGSVGElement>(null)
  const id = useId()
  const W = 640, H = 180, L = 8, R = 8, T = 10, B = 4
  const max = Math.max(1, ...points.map(p => p[1])), t0 = Date.parse(points[0][0]), t1 = Date.parse(points[points.length - 1][0]) || t0 + 1
  const x = (d: string) => L + (W - L - R) * (t1 === t0 ? .5 : (Date.parse(d) - t0) / (t1 - t0)), y = (v: number) => T + (H - T - B) * (1 - v / max)
  const path = points.map((p, i) => `${i && Date.parse(p[0]) - Date.parse(points[i - 1][0]) < 1.5 * 864e5 ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')
  const move = (cx: number) => { const r = box.current!.getBoundingClientRect(), px = (cx - r.left) / r.width * W; let b = 0; points.forEach((p, i) => { if (Math.abs(x(p[0]) - px) < Math.abs(x(points[b][0]) - px)) b = i }); setAt(b) }
  const p = at == null ? null : points[at]
  return <figure className="cc-chart">
    <figcaption>{p ? <><b>{fmt(p[1])}</b> {dayText(p[0])}</> : <>Highest: <b>{fmt(max === 1 && points.every(q => q[1] === 0) ? 0 : Math.max(...points.map(q => q[1])))}</b></>}</figcaption>
    <svg ref={box} viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={id} tabIndex={0} onPointerMove={e => move(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
      onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setAt(a => Math.max(0, Math.min(points.length - 1, (a ?? (e.key === 'ArrowRight' ? -1 : points.length)) + (e.key === 'ArrowRight' ? 1 : -1)))) } }}>
      <title id={id}>{label} by day, {dayText(points[0][0])} to {dayText(points[points.length - 1][0])}</title>
      {[0, .5, 1].map(g => <line key={g} className="grid" x1={L} x2={W - R} y1={y(max * g)} y2={y(max * g)} />)}
      <path className="line" d={path} />
      {points.length < 2 || points.some((q, i) => i > 0 && Date.parse(q[0]) - Date.parse(points[i - 1][0]) >= 1.5 * 864e5) ? points.map(q => <circle key={q[0]} className="dot" cx={x(q[0])} cy={y(q[1])} r={3} />) : null}
      {p && <><line className="cross" x1={x(p[0])} x2={x(p[0])} y1={T} y2={H - B} /><circle className="dot on" cx={x(p[0])} cy={y(p[1])} r={5} /></>}
    </svg>
    <p className="cc-axis" aria-hidden><span>{dayText(points[0][0])}</span><span>{dayText(points[points.length - 1][0])}</span></p>
    <details><summary>As a table</summary><Table label={label} rows={[...points].reverse().map(q => ({ day: q[0], v: q[1] }))} cols={[{ h: 'Day', v: r => dayText(r.day) }, { h: label, v: r => fmt(r.v), n: true }]} /></details>
  </figure>
}
/** Shares of a whole or a ranking: name, bar, number. */
export function Bars({ rows, label, fmt = v => num(v), empty }: { rows: { name: ReactNode; n: number; key: string }[]; label: string; fmt?: (v: number) => string; empty?: string }) {
  const max = Math.max(...rows.map(r => r.n), 0)
  if (!rows.length) return <p className="cc-none">{empty ?? 'Nothing measured in this period.'}</p>
  return <ul className="cc-bars" aria-label={label}>{rows.map(r => <li key={r.key}><span>{r.name}</span><b>{fmt(r.n)}</b><i aria-hidden><em style={{ width: max ? `${Math.max(r.n / max * 100, r.n ? 1 : 0)}%` : 0 }} /></i></li>)}</ul>
}

/* ---- Doing things ---- */
export interface FieldDef { k: string; label: string; type?: 'text' | 'area' | 'number' | 'date' | 'datetime-local' | 'select' | 'check'; options?: [string, string][]; hint?: string; value?: unknown; optional?: boolean; min?: number; max?: number }
export interface Ask { title: string; body?: ReactNode; fields?: FieldDef[]; go: string; danger?: boolean; run: (v: Json) => Promise<unknown>; done?: string }
/** One dialog for every action: it says what will happen, collects what is needed, and shows the server's own refusal. */
export function useAsk(after?: () => void): [(a: Ask) => void, ReactNode] {
  const [ask, set] = useState<Ask | null>(null)
  return [set, ask && <AskSheet key={ask.title} ask={ask} close={() => set(null)} after={after} />]
}
function AskSheet({ ask, close, after }: { ask: Ask; close: () => void; after?: () => void }) {
  const [v, setV] = useState<Json>(() => Object.fromEntries((ask.fields ?? []).map(f => [f.k, f.value ?? (f.type === 'check' ? false : f.type === 'select' ? f.options?.[0]?.[0] ?? '' : '')])))
  const [err, setErr] = useState(''), [busy, run] = useSubmit()
  const first = useRef<HTMLFormElement>(null)
  useEffect(() => { first.current?.querySelector<HTMLElement>('input,textarea,select,button')?.focus() }, [])
  const missing = (ask.fields ?? []).some(f => !f.optional && f.type !== 'check' && String(v[f.k] ?? '').trim() === '')
  return <Sheet title={ask.title} onClose={close}><form ref={first} onSubmit={e => { e.preventDefault(); void run(async () => {
    setErr('')
    try { const r = await ask.run(v) as Json | undefined; toast(typeof r?.message === 'string' ? r.message : ask.done ?? 'Done'); close(); after?.() } catch (x) { setErr(errMsg(x)) }
  }) }}>
    {ask.body && <div className="cc-ask">{ask.body}</div>}
    {(ask.fields ?? []).map(f => { const id = `ask-${f.k}`, set = (x: unknown) => setV(o => ({ ...o, [f.k]: x }))
      return f.type === 'check' ? <label key={f.k} className="cc-check"><input type="checkbox" checked={Boolean(v[f.k])} onChange={e => set(e.target.checked)} /> <span>{f.label}{f.hint && <small>{f.hint}</small>}</span></label>
        : <Field key={f.k} id={id} label={f.optional ? `${f.label} (optional)` : f.label} hint={f.hint}>{f.type === 'area' ? <textarea id={id} className="textarea" rows={4} value={v[f.k] ?? ''} onChange={e => set(e.target.value)} />
          : f.type === 'select' ? <select id={id} className="select" value={v[f.k] ?? ''} onChange={e => set(e.target.value)}>{f.options!.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</select>
          : <input id={id} className="input" type={f.type ?? 'text'} min={f.min} max={f.max} step={f.type === 'number' ? 'any' : undefined} value={v[f.k] ?? ''} onChange={e => set(e.target.value)} />}</Field> })}
    {err && <p className="error" role="alert">{err}</p>}
    <div className="cc-actions end"><button type="button" className="btn" onClick={close}>Cancel</button><button className={`btn primary${ask.danger ? ' cc-danger' : ''}`} disabled={busy || missing}>{busy ? 'Working…' : ask.go}</button></div>
  </form></Sheet>
}
export const REASON: FieldDef = { k: 'reason', label: 'Reason', type: 'area', hint: 'Kept in the audit record.' }

export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) { return <details className="cc-fold"><summary>{title}<ChevronDown size={16} aria-hidden /></summary>{children}</details> }
/** CSV that opens cleanly in a spreadsheet; cells that would run as a formula are made plain text. */
export function csv(rows: Json[], cols: string[]) {
  const cell = (v: unknown) => { let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  return '\ufeff' + [cols, ...rows.map(r => cols.map(c => r[c]))].map(r => r.map(cell).join(',')).join('\r\n')
}
export function download(name: string, text: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export const useNow = (ms: number) => { const [n, s] = useState(0); useEffect(() => { const t = setInterval(() => document.visibilityState === 'visible' && s(x => x + 1), ms); return () => clearInterval(t) }, [ms]); return n }
