import { Link, useParams } from 'react-router-dom'
import { callFunction } from '../../lib/functions'
import { useAsync } from '../../lib/hooks'
import { errMsg, toast } from '../../ui'
import { Bars, Facts, Line, Load, Page, Section, Status, Table, ago, cash, dayText, monthText, num, rpc, useAsk, useMe, usePeriod, useTab, when, words, type Json } from './kit'
import { Bills } from './Money'

const API: Record<string, string> = { connected: 'Connected', needs_token: 'Needs an access token', none: 'The provider has none VYBE can use', unknown: 'Not confirmed' }
const worst = (h: Json[]) => ['down', 'degraded', 'up'].find(s => h.some(x => x.status === s)) ?? 'unknown'
async function sync(what: 'health' | 'providers', done: () => void) {
  try { const { result } = await callFunction<{ result: Record<string, string> }>('admin-ops', { task: 'run', what }); toast(Object.entries(result).map(([k, v]) => `${words(k)}: ${v}`).join(' · ').slice(0, 300) || 'Nothing to ask'); done() } catch (e) { toast(errMsg(e)) }
}

export function Providers() {
  const { can } = useMe(), q = useAsync(() => rpc<Json[]>('admin_providers'), [])
  const [tab, tabs] = useTab([['register', 'Register'], ['map', 'Dependencies'], ['live', 'Live minutes']])
  return <Page title="Infrastructure and providers" sub="Every outside service VYBE runs on. Keys are never shown here, only their names." actions={<>{can('infra.manage') && <button className="btn sm" onClick={() => void sync('health', q.reload)}>Check health now</button>}{can('costs.manage') && <button className="btn sm" onClick={() => void sync('providers', q.reload)}>Ask providers now</button>}</>}>{tabs}
    {tab === 'register' && <Load q={q}>{d => <Table label="Providers" rows={d} to={r => `/admin/providers/${r.key}`} cols={[{ h: 'Provider', v: r => r.name }, { h: 'For', v: r => r.purpose }, { h: 'Health', v: r => <Status s={worst(r.health)} label={worst(r.health) === 'unknown' ? 'No reading' : undefined} /> }, { h: 'Plan', v: r => r.plan ? words(r.plan) : 'Not chosen' }, { h: 'Billed this month', v: r => r.money.actual == null ? 'No bill' : cash(r.money.actual, r.money.actual_currency), n: true }, { h: 'Estimate', v: r => r.money.estimate == null ? 'No estimate' : cash(r.money.estimate, 'USD'), n: true }, { h: 'Owner', v: r => r.owner_name ? `@${r.owner_name}` : 'Nobody' }]} />}</Load>}
    {tab === 'map' && <Load q={q}>{d => <DependencyMap rows={d} />}</Load>}
    {tab === 'live' && <LiveMinutes />}
  </Page>
}

/** What rests on what. A service in trouble marks everything above it. */
function DependencyMap({ rows }: { rows: Json[] }) {
  const depth = (k: string, seen: string[] = []): number => { const r = rows.find(x => x.key === k); return !r || seen.includes(k) ? 0 : r.depends_on.length ? 1 + Math.max(...r.depends_on.map((d: string) => depth(d, [...seen, k]))) : 0 }
  const cols: Json[][] = []; rows.forEach(r => { (cols[depth(r.key)] ??= []).push(r) })
  const W = 230, H = 62, GX = 90, GY = 16, high = Math.max(...cols.map(c => c.length)) * (H + GY)
  const at = new Map<string, [number, number]>(); cols.forEach((c, i) => c.forEach((r, j) => at.set(r.key, [i * (W + GX), j * (H + GY) + (high - c.length * (H + GY)) / 2])))
  const hurt = (k: string, seen: string[] = []): boolean => !seen.includes(k) && Boolean(rows.find(x => x.key === k)?.depends_on.some((d: string) => ['down', 'degraded'].includes(worst(rows.find(x => x.key === d)?.health ?? [])) || hurt(d, [...seen, k])))
  return <Section title="What depends on what" hint="Each box rests on the boxes to its left that a line joins it to.">
    <div className="cc-map" tabIndex={0} role="region" aria-label="Dependency map"><div style={{ width: cols.length * (W + GX) - GX, height: high }}>
      <svg width="100%" height="100%" aria-hidden>{rows.flatMap(r => r.depends_on.map((d: string) => { const a = at.get(d), b = at.get(r.key); if (!a || !b) return null; const x1 = a[0] + W, y1 = a[1] + H / 2, x2 = b[0], y2 = b[1] + H / 2, m = (x1 + x2) / 2; return <path key={r.key + d} d={`M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}`} /> }))}</svg>
      {rows.map(r => { const [x, y] = at.get(r.key)!; return <Link key={r.key} to={`/admin/providers/${r.key}`} style={{ left: x, top: y, width: W, height: H }}><b>{r.name}</b><Status s={worst(r.health)} label={hurt(r.key) ? 'Affected by a problem below' : worst(r.health) === 'unknown' ? 'No reading' : undefined} /></Link> })}
    </div></div>
    <Table label="Dependencies" rows={rows} cols={[{ h: 'Service', v: r => r.name }, { h: 'Rests on', v: r => r.depends_on.map((k: string) => rows.find(x => x.key === k)?.name ?? k).join(', ') || 'Nothing else here' }]} />
  </Section>
}

function LiveMinutes() {
  const p = usePeriod(), q = useAsync(() => rpc<Json>('admin_live_usage', { p_from: p.from, p_to: p.to }), [p.from, p.to])
  return <Section title="Participant minutes" hint="One person connected for one minute, from LiveKit’s signed join and leave messages." actions={p.picker}><Load q={q}>{d => <>
    {d.first_day == null ? <p className="cc-none">No minutes recorded yet. Counting starts with the first live room after this update is live.</p> : <>
      <Facts rows={[['Minutes in this period', num(d.minutes, 1)], ['Counting since', dayText(d.first_day)], ['Connected now', num(d.in_progress)]]} />
      {d.days.length > 0 && <Line label="Participant minutes" points={d.days} fmt={v => num(v, 1)} />}
      <div className="cc-cols"><Section title="By kind"><Bars label="By kind" rows={d.kinds.map((r: Json) => ({ key: r.kind, name: words(r.kind), n: r.minutes }))} fmt={v => num(v, 1)} /></Section>
        <Section title="By event"><Bars label="By event" rows={d.events.map((r: Json) => ({ key: r.event_id, name: <Link to={`/admin/events/${r.event_id}`}>{r.title}</Link>, n: r.minutes }))} fmt={v => num(v, 1)} /></Section>
        <Section title="By organisation"><Bars label="By organisation" rows={d.organisations.map((r: Json) => ({ key: r.organization_id, name: r.name, n: r.minutes }))} fmt={v => num(v, 1)} /></Section></div></>}
  </>}</Load></Section>
}

export function Provider() {
  const { key = '' } = useParams(), { can } = useMe(), q = useAsync(async () => (await rpc<Json[]>('admin_providers')).find(p => p.key === key) ?? null, [key]), [ask, dialog] = useAsk(q.reload)
  const r = q.data
  return <Page title={r?.name ?? 'Provider'} sub={r?.purpose} actions={r && <><Link className="btn sm" to="/admin/providers">All providers</Link>{can('infra.manage') && <button className="btn sm" onClick={() => ask({ title: `Edit ${r.name}`, go: 'Save', done: 'Saved', fields: [...(r.plans.length ? [{ k: 'plan', label: 'The plan VYBE is on', type: 'select' as const, value: r.plan ?? '', options: [['', 'Not chosen'], ...r.plans.map((x: string) => [x, words(x)])] as [string, string][], optional: true, hint: 'Used for estimates only.' }] : []), { k: 'owner', label: 'Who looks after it (username)', value: r.owner_name ?? '', optional: true }, { k: 'note', label: 'Notes', type: 'area' as const, value: r.note, optional: true, hint: 'Never write a key or password here.' }, { k: 'active', label: 'In use', type: 'check' as const, value: r.active }], run: v => rpc('admin_provider_set', { p_key: key, p_plan: v.plan || null, p_owner: v.owner || null, p_note: v.note ?? '', p_active: v.active }) })}>Edit</button>}</>}>
    {dialog}<Load q={q}>{d => <>
      {d.last_error && <p className="notice err">The last request to this provider failed {ago(d.last_sync_at)}: {d.last_error}. {d.failures >= 5 ? 'VYBE waits an hour between tries until it answers. ' : ''}Figures below may be out of date.</p>}
      <Facts rows={[['Group', `${d.family} · ${d.category}`], ['Environment', words(d.environment)], ['State', d.active ? 'In use' : 'Not in use'], ['Plan', d.plan ? words(d.plan) : 'Not chosen'], ['Charges by', d.billing_model], ['Currency and cycle', `${d.currency}, ${d.billing_cycle}`], ['Looked after by', d.owner_name ? `@${d.owner_name}` : 'Nobody yet'], ['Use reported', <>{API[d.usage_api] ?? words(d.usage_api)}<small className="cc-l2">{d.usage_note}</small></>], ['Billing reported', <>{API[d.billing_api] ?? words(d.billing_api)}<small className="cc-l2">{d.billing_note}</small></>], ['Last answered', ago(d.last_ok_at)], ['Rests on', d.depends_on.map(words).join(', ') || 'Nothing else here'], ['Keys used (names only)', d.secrets.join(', ') || 'None'], ...(d.note ? [['Notes', d.note] as [string, string]] : []), ...(d.docs_url ? [['Provider’s documentation', <a href={d.docs_url} target="_blank" rel="noreferrer">Open</a>] as [string, React.ReactNode]] : [])]} />
      <Section title="Health"><Table label="Health" rows={d.health} empty="No check for this provider." cols={[{ h: 'Check', v: x => x.name }, { h: 'State', v: x => <Status s={x.status} label={x.status === 'unknown' ? 'No reading' : undefined} /> }, { h: 'Detail', v: x => x.detail || '–' }, { h: 'Answer time', v: x => x.latency_ms == null ? '–' : `${num(x.latency_ms)} ms`, n: true }, { h: 'Checked', v: x => ago(x.checked_at) }]} />{d.last_failure && <p className="cc-note">Last failure: {typeof d.last_failure === 'object' ? `${d.last_failure.name ?? ''} ${d.last_failure.detail ?? d.last_failure.last_failure ?? ''}, ${when(d.last_failure.at ?? d.last_failure.last_failure_at)}` : d.last_failure}</p>}</Section>
      {can('costs.view') && <Section title={`Cost in ${monthText(d.money.month)}`}><Facts rows={[['Billed', d.money.actual == null ? 'No bill or billing data' : cash(d.money.actual, d.money.actual_currency)], ['Estimate at list prices', d.money.estimate == null ? d.money.estimate_reason ?? 'Not enough measured use' : `${cash(d.money.estimate, 'USD')}${d.money.estimate_incomplete ? `, with ${d.money.estimate_incomplete} kinds of use not measured` : ''}`], ['Budget', d.budget ? cash(d.budget.monthly_amount ?? d.budget, d.budget.currency ?? 'USD') : 'None']]} />
        {d.money.estimate_lines.length > 0 && <Table label="Estimate" rows={d.money.estimate_lines} cols={[{ h: 'Use', v: x => x.label }, { h: 'Measured', v: x => x.metric === 'plan' ? '–' : x.qty == null ? 'Not measured' : `${num(x.qty, 2)} ${x.unit ?? ''}`, n: true }, { h: 'Included', v: x => x.metric === 'plan' ? '–' : num(x.free, 0), n: true }, { h: 'List price', v: x => `$${x.usd}${x.per > 1 ? ` per ${num(x.per)}` : ''}`, n: true }, { h: 'Estimate', v: x => x.cost == null ? 'No data' : cash(x.cost, 'USD'), n: true }, { h: 'Price checked', v: x => x.source_url ? <a href={x.source_url} target="_blank" rel="noreferrer">{x.verified_on}</a> : x.verified_on }]} />}</Section>}
      <Section title="Measured use"><Table label="Use" rows={d.usage} empty="Nothing measured yet. That is not the same as no use." cols={[{ h: 'Measure', v: x => words(x.metric) }, { h: 'Today', v: x => num(x.today, 2), n: true }, { h: 'This month', v: x => num(x.month, 2), n: true }, { h: 'Latest', v: x => num(x.last, 2), n: true }, { h: 'Unit', v: x => x.unit }, { h: 'From', v: x => words(x.source) }, { h: 'Measured', v: x => ago(x.updated_at) }]} /></Section>
      {key === 'livekit' && <LiveMinutes />}
      {can('costs.view') && <Bills provider={key} />}
    </>}</Load>
  </Page>
}

export function Ai() {
  const p = usePeriod(), { can } = useMe(), q = useAsync(() => rpc<Json>('admin_ai_usage', { p_from: p.from, p_to: p.to }), [p.from, p.to]), [tab, tabs] = useTab([['agents', 'Agents'], ['use', 'Use and cost'], ['runs', 'Runs'], ['safe', 'Safeguards']])
  const usd = (n: number, d: Json) => d.usd_per_neuron ? cash(n * d.usd_per_neuron, 'USD') : '–'
  const rules = useAsync(async () => { const r = await rpc<Json>('admin_alerts', { p_status: 'live' }); return (r.rules as Json[]).filter(x => x.area === 'ai') }, [])
  return <Page title="AI and automation" sub="Every VYBE Intelligence feature, what it runs on, and what it uses." actions={<>{can('ai.manage') && <Link className="btn sm" to="/admin/intelligence">Limits and switches</Link>}{p.picker}</>}>{tabs}<Load q={q}>{d => <>
    {tab === 'agents' && <Table label="Agents" rows={d.features} cols={[{ h: 'Agent', v: r => r.label }, { h: 'State', v: r => !r.enabled ? 'Off' : r.requests ? <Status s={r.failed > r.requests * .1 ? 'degraded' : 'active'} label={r.failed > r.requests * .1 ? 'Failing often' : 'Working'} /> : 'On, not used in this period' }, { h: 'Model', v: r => <>{r.model}<small className="cc-l2">Cloudflare Workers AI</small></> }, { h: 'Runs', v: r => num(r.requests), n: true }, { h: 'Worked', v: r => r.requests ? `${num(r.succeeded / r.requests * 100)} %` : '–', n: true }, { h: 'Average time', v: r => r.avg_ms == null ? '–' : `${num(r.avg_ms / 1000, 1)} s`, n: true }, { h: 'Last run', v: r => ago(r.last_run) }]} />}
    {tab === 'use' && <><p className="cc-note">Neurons are measured per request. The dollar figure is an <b>estimate</b> as if every Neuron were charged; Cloudflare gives 10,000 free each day, so the real bill is lower.</p>
      <Section title="By agent"><Table label="By agent" rows={d.features.filter((r: Json) => r.requests)} empty="No requests in this period." cols={[{ h: 'Agent', v: r => r.label }, { h: 'Requests', v: r => num(r.requests), n: true }, { h: 'Tokens in', v: r => num(r.tokens_in), n: true }, { h: 'Tokens out', v: r => num(r.tokens_out), n: true }, { h: 'Neurons', v: r => num(r.neurons, 1), n: true }, { h: 'Estimate', v: r => usd(r.neurons, d), n: true }]} /></Section>
      <div className="cc-cols"><Section title="By model"><Bars label="By model" rows={d.models.map((r: Json) => ({ key: r.model, name: r.model, n: Number(r.neurons ?? 0) }))} fmt={v => `${num(v, 1)} Neurons`} /></Section>{d.people && <Section title="People using most"><Bars label="By person" rows={d.people.map((r: Json) => ({ key: r.user_id, name: <Link to={`/admin/people/${r.user_id}`}>@{r.username}</Link>, n: Number(r.neurons ?? 0) }))} fmt={v => `${num(v, 1)} Neurons`} /></Section>}</div>
      {d.days.length > 0 && <Section title="Neurons a day"><Line label="Neurons" points={d.days.map((r: Json) => [r.day, Number(r.used)])} /></Section>}</>}
    {tab === 'runs' && <Table label="Runs" rows={d.recent} empty="No runs yet." cols={[{ h: 'When', v: r => when(r.created_at) }, { h: 'Agent', v: r => words(r.feature) }, { h: 'Model', v: r => r.model }, { h: 'Result', v: r => r.error ? <Status s="failed" label={r.error} /> : r.status === 'settled' ? <Status s="completed" /> : words(r.status) }, { h: 'Neurons', v: r => num(r.neurons, 1), n: true }, { h: 'Time', v: r => r.ms == null ? '–' : `${num(r.ms / 1000, 1)} s`, n: true }]} />}
    {tab === 'safe' && <><Section title="What agents can never do"><p>No agent can move money, change an account or sign anything. They write suggestions; a person decides. Every request reserves its Neurons first, so the daily limit holds even if something loops.</p></Section>
      <Section title="Automatic stops" hint="Change them in Engineering, Alert rules."><Load q={rules}>{r => <Table label="AI alerts" rows={r} to={() => '/admin/engineering?tab=rules'} cols={[{ h: 'Rule', v: x => x.name }, { h: 'Opens at', v: x => `${num(x.threshold)} ${x.unit}` }, { h: 'Now', v: x => x.last_value == null ? 'Not read' : num(x.last_value, 1) }, { h: 'On its own', v: x => x.auto_action === 'pause_ai' ? 'Pauses all AI' : 'Only tells people' }]} />}</Load></Section></>}
  </>}</Load></Page>
}
