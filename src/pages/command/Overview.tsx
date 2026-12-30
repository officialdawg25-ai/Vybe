import { Link } from 'react-router-dom'
import { useAsync } from '../../lib/hooks'
import { Bars, Facts, Figures, Line, Load, Page, Section, Status, Table, ago, cash, dayText, metricValue, num, rpc, useMe, useMetrics, useNow, usePeriod, useTab, words, type Json } from './kit'

const LINKS: Record<string, string> = { users_total: '/admin/people', users_new: '/admin/people', users_verified: '/admin/people?f=verified', users_restricted: '/admin/people?f=restricted', events_upcoming: '/admin/events?f=upcoming', events_live: '/admin/events?f=on+now', events_new: '/admin/events', scans_total: '/admin/events?tab=scans', scans_refused: '/admin/events?tab=scans&f=refused', orders_paid: '/admin/money?tab=orders&f=paid', payments_failed: '/admin/money?tab=orders&f=failed', refunds: '/admin/money?tab=refunds', payouts_waiting: '/admin/money?tab=payouts', reports_new: '/admin/content?tab=reports', artists_total: '/admin/partners?tab=artists', orgs_total: '/admin/partners', communities_total: '/admin/content?tab=communities', listings_live: '/admin/market', lives_started: '/admin/content?tab=live' }
export const figureLinks = LINKS

export function Overview() {
  const { can } = useMe()
  const p = usePeriod('30', true), n = useNow(60_000)
  const m = useMetrics(p.from, p.to, undefined, p.rolling), setup = useAsync(() => rpc<Json>('admin_readiness'), [])
  const live = useAsync(() => rpc<Json>('admin_live_now'), [n])
  const health = useAsync(() => rpc<Json>('admin_health'), [])
  const alerts = useAsync(() => rpc<Json>('admin_alerts', { p_status: 'live' }), [n])
  const spend = useAsync(async () => can('costs.view') ? rpc<Json>('admin_spend', { p_months: 1 }) : null, [])
  const top = useAsync(() => rpc<Json>('admin_top', { p_from: p.from, p_to: p.to }), [p.from, p.to])
  const bad = (health.data?.checks as Json[] | undefined)?.filter(c => c.status === 'down' || c.status === 'degraded') ?? []
  const checks = (health.data?.checks as Json[] | undefined) ?? []
  const month = spend.data?.months?.at(-1) as Json | undefined
  return <Page title="Executive overview" sub={p.text} actions={p.picker}>
    <div className="cc-now" aria-live="polite">
      <div><span>Active now</span><b>{live.data ? num(live.data.active_now) : live.error ? 'No data' : '…'}</b><small>in the last {live.data?.window_minutes ?? 10} minutes</small></div>
      <div><span>Live rooms</span><b>{live.data ? num(live.data.live_rooms) : '…'}</b><small>{live.data ? `${num(live.data.broadcasts)} event broadcasts · ${num(live.data.calls)} calls` : ''}</small></div>
      <div><span>Open alerts</span><b>{alerts.data ? num(alerts.data.alerts.length) : '…'}</b><small><Link to="/admin/engineering?tab=alerts">{alerts.data?.alerts.length ? 'See what needs someone' : 'Nothing needs you'}</Link></small></div>
      <div><span>Systems</span><b>{!health.data ? '…' : bad.length ? `${bad.length} with problems` : checks.some(c => c.status === 'up') ? 'No known problems' : 'Not checked yet'}</b><small>{checks.filter(c => c.status === 'unknown').length ? `${checks.filter(c => c.status === 'unknown').length} of ${checks.length} without a reading` : ''}</small></div>
    </div>
    {setup.data && setup.data.done < setup.data.total && <Section title="Still to set up" hint={`${setup.data.done} of ${setup.data.total} done. Checked against the live system.`}><Table label="Still to set up" rows={(setup.data.items as Json[]).filter(x => !x.ok)} to={r => r.to} cols={[{ h: 'What', v: r => r.name }, { h: 'Why', v: r => r.why }]} /></Section>}
    {bad.length > 0 && <Section title="Problems now"><Table label="Problems now" rows={bad} to={() => '/admin/engineering'} cols={[{ h: 'Service', v: r => r.name }, { h: 'State', v: r => <Status s={r.status} /> }, { h: 'What', v: r => r.detail }, { h: 'Since', v: r => ago(r.since) }]} /></Section>}
    <Load q={m}>{d => { const g = (area: string) => d.metrics.filter(x => x.area === area).map(x => x.key); return <>
      {d.recording_since && d.recording_since > p.from && <p className="cc-note">Visits have been recorded since {dayText(d.recording_since)}. Active people before that are worked out from posts, messages and other dated actions, so they read low.</p>}
      <Section title="People"><Figures metrics={d.metrics} keys={g('users')} links={LINKS} /></Section>
      <Section title="Platform"><Figures metrics={d.metrics} keys={g('platform')} links={LINKS} /></Section>
      <Section title="Events and tickets"><Figures metrics={d.metrics} keys={g('events')} links={LINKS} /></Section>
      {g('finance').length > 0 && <Section title="Money" actions={<Link to="/admin/money">Financial operations</Link>}><Figures metrics={d.metrics} keys={g('finance')} links={LINKS} /></Section>}
    </> }}</Load>
    {can('costs.view') && <Section title="What VYBE costs to run this month" hint="Billed amounts and estimates are never added together." actions={<Link to="/admin/money?tab=spend">Spend and budgets</Link>}>
      <Load q={spend}>{() => month ? <><Facts rows={[['Billed, in rand', month.actual_zar == null ? 'No bills recorded this month' : cash(month.actual_zar, 'ZAR')], ['Estimate at list prices', month.estimate_usd == null ? 'No estimate: choose each provider’s plan first' : cash(month.estimate_usd, 'USD')], ...(month.actual_unconverted ? [['Not converted', `${month.actual_unconverted} bills need the rand rate in Configuration`] as [string, string]] : [])]} />
        <Table label="Cost by provider" rows={month.providers} to={r => `/admin/providers/${r.key}`} cols={[{ h: 'Provider', v: r => r.name }, { h: 'Billed', v: r => r.actual == null ? 'No bill' : cash(r.actual, r.currency), n: true }, { h: 'Estimate', v: r => r.estimate == null ? 'No estimate' : cash(r.estimate, 'USD'), n: true }]} /></> : null}</Load></Section>}
    <Load q={top}>{t => <div className="cc-cols">
      <Section title="Top events" hint="By tickets issued"><Bars label="Top events" rows={t.events.map((e: Json) => ({ key: e.id, n: e.n, name: can('events.view') ? <Link to={`/admin/events/${e.id}`}>{e.name}</Link> : e.name }))} /></Section>
      <Section title="Top organisations" hint="By tickets issued"><Bars label="Top organisations" rows={t.organisations.map((e: Json) => ({ key: e.id, n: e.n, name: e.name }))} /></Section>
      <Section title="Top artists" hint="By new followers"><Bars label="Top artists" rows={t.artists.map((e: Json) => ({ key: e.id, n: e.n, name: e.name }))} /></Section>
    </div>}</Load>
  </Page>
}

const pct = (a: number, b: number) => b ? `${num(a / b * 100, 1)} %` : '–'
export function Analytics() {
  const p = usePeriod()
  const [tab, tabs] = useTab([['people', 'People'], ['platform', 'Platform'], ['use', 'Features used'], ['retention', 'Retention']])
  const m = useMetrics(p.from, p.to), a = useAsync(() => rpc<Json>('admin_audience', { p_from: p.from, p_to: p.to }), [p.from, p.to]), t = useAsync(() => rpc<Json>('admin_top', { p_from: p.from, p_to: p.to }), [p.from, p.to])
  const charts = (keys: string[]) => <Load q={m}>{d => <div className="cc-cols">{keys.map(k => d.metrics.find(x => x.key === k)).map(x => x && <Section key={x.key} title={x.name} hint={x.definition}>{x.series.length ? <Line label={x.name} points={x.series} fmt={v => metricValue(x, v)} /> : <p className="cc-none">Not measured in this period.</p>}</Section>)}</div>}</Load>
  return <Page title="Platform intelligence" sub={p.text} actions={p.picker}>{tabs}
    {tab === 'people' && <>{charts(['dau', 'users_new', 'wau', 'mau'])}<Load q={a}>{d => <div className="cc-cols">
      <Section title="Countries" hint="From profiles. Fewer than 5 people are grouped."><Bars label="Countries" rows={d.countries.map((r: Json) => ({ key: r.label, name: r.label, n: r.n }))} /></Section>
      <Section title="App or web" hint="People active in the period, from recorded visits."><Bars label="Platforms" rows={d.platforms.map((r: Json) => ({ key: r.label, name: r.label === 'web' ? 'Web' : r.label === 'android' ? 'Android app' : r.label, n: r.n }))} /></Section>
      <Section title="Operating system" hint="From recorded visits."><Bars label="Operating systems" rows={d.systems.map((r: Json) => ({ key: r.label, name: words(r.label), n: r.n }))} /></Section>
    </div>}</Load></>}
    {tab === 'platform' && charts(['posts_new', 'comments_new', 'messages_new', 'lives_started', 'events_new', 'tickets_sold'])}
    {tab === 'use' && <Load q={t}>{d => <div className="cc-cols"><Section title="Most opened screens" hint="Counts of screens opened, with no link to a person."><Bars label="Most opened" rows={d.screens.map((r: Json) => ({ key: r.name, name: r.name, n: r.n }))} /></Section><Section title="Least opened screens" hint="Only screens opened at least once appear."><Bars label="Least opened" rows={d.quiet_screens.map((r: Json) => ({ key: r.name, name: r.name, n: r.n }))} /></Section></div>}</Load>}
    {tab === 'retention' && <Section title="Who comes back" hint="Of the people who joined each week, how many were active again 1 to 7 days later, and 22 to 30 days later."><Load q={a}>{d => <Table label="Retention" rows={d.retention} cols={[{ h: 'Joined in the week of', v: r => dayText(r.week) }, { h: 'Joined', v: r => num(r.joined), n: true }, { h: 'Back in week 1', v: r => r.week1_done ? pct(r.week1, r.joined) : 'Too early', n: true }, { h: 'Back in week 4', v: r => r.week4_done ? pct(r.week4, r.joined) : 'Too early', n: true }]} />}</Load></Section>}
  </Page>
}
