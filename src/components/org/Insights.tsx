import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { money } from '../../lib/tickets'
import { ErrorState, Spinner } from '../../ui'
import { optional, recommendations, type Insights as Data, type Tab } from '../../lib/org'
import { NeedsUpdate } from './shared'

export function Insights({ orgId, go }: { orgId: string; go: (t: Tab) => void }) {
  const [days, setDays] = useState(30)
  const d = useAsync(async () => await optional<Data>(supabase.rpc('org_insights', { p_org: orgId, p_days: days })), [orgId, days])
  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  const i = d.data
  if (!i || typeof i.page_views !== 'number') return <NeedsUpdate />
  const groups: [string, [string, number | string][]][] = [
    ['Discovery', [['Page visitors', i.page_views], ['Listing views', i.listing_views], ['Followers', i.followers], ['New followers', i.new_followers]]],
    ['Content', [['Publications', i.posts], ['Reactions', i.reactions], ['Comments', i.comments]]],
    ['Demand', [['Enquiries', i.enquiries], ['Orders', i.orders], ['Going to events', i.rsvps], ...(i.sales_cents != null ? [['Sales', money(i.sales_cents)] as [string, string]] : [])]],
  ]
  const advice = recommendations(i)
  return (
    <section aria-label="Insights">
      <div className="os-chips" role="group" aria-label="Period">{[7, 30, 90].map(n => <button key={n} type="button" className="chip" aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div>
      {groups.map(([title, rows]) => <div key={title}><h2 className="t-section os-sub">{title}</h2>
        <dl className="os-nums">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{typeof v === 'number' ? v.toLocaleString() : v}</dd></div>)}</dl></div>)}
      {i.top_listings.length > 0 && <><h2 className="t-section os-sub">Listings people look at</h2>
        <ul className="os-list">{i.top_listings.map(l => <li key={l.id} className="os-row"><span className="grow"><b>{l.title}</b><span className="t-meta">{l.views} views · {l.enquiries} enquiries · {l.sold} sold</span></span></li>)}</ul></>}
      <Behaviour orgId={orgId} days={days} />
      {advice.length > 0 && <><h2 className="t-section os-sub">Suggested next steps</h2>
        <ul className="os-list">{advice.map(a => <li key={a.text}><button type="button" className="os-row" onClick={() => go(a.tab)}><span className="grow">{a.text}</span><span aria-hidden>›</span></button></li>)}</ul></>}
      <p className="t-meta">A visitor or view counts once per person per day. Your own team is not counted. Every figure comes from VYBE’s records.</p>
    </section>
  )
}

interface Habits {
  visitors: number; enough: boolean; returning?: number; following?: number; looked?: number; asked?: number; bought?: number
  sources?: Record<string, number>; hours?: number[]; weekdays?: number[]; interests?: { name: string; people: number }[]
}
const SOURCE: Record<string, string> = { discover: 'From Discover', link: 'Opened a shared link', app: 'Found you elsewhere in VYBE' }
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const top = (a: number[]) => a.indexOf(Math.max(...a))

/** How visitors behave, as totals only. */
function Behaviour({ orgId, days }: { orgId: string; days: number }) {
  const d = useAsync(async () => await optional<Habits>(supabase.rpc('org_behaviour', { p_org: orgId, p_days: days, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone })).catch(() => null), [orgId, days])
  const b = d.data
  if (!b || typeof b.visitors !== 'number') return null
  if (!b.enough) return <p className="t-meta">Visitor behaviour appears once at least five people have visited in this period.</p>
  const share = (n = 0) => `${n} (${Math.round((n / b.visitors) * 100)}%)`
  const hours = b.hours ?? [], weekdays = b.weekdays ?? [], max = Math.max(1, ...hours)
  const nums = (rows: [string, string][]) => <dl className="os-nums">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  return (
    <>
      <h2 className="t-section os-sub">From visit to order</h2>
      {nums([['Visitors', String(b.visitors)], ['Opened a listing', share(b.looked)], ['Sent an enquiry', share(b.asked)], ['Paid or claimed', share(b.bought)]])}
      <h2 className="t-section os-sub">Who comes back</h2>
      {nums([['Visited on more than one day', share(b.returning)], ['Already follow you', share(b.following)]])}
      {Object.keys(b.sources ?? {}).length > 0 && <><h2 className="t-section os-sub">How they arrive</h2>
        {nums(Object.entries(b.sources!).map(([k, v]) => [SOURCE[k] ?? k, `${v} visits`]))}</>}
      {hours.some(Boolean) && <><h2 className="t-section os-sub">When they visit</h2>
        <div className="os-bars" role="img" aria-label={`Busiest around ${top(hours)}:00, on ${DAYS[top(weekdays)]}`}>{hours.map((h, i) => <i key={i} style={{ height: `${(h / max) * 100}%` }} />)}</div>
        <p className="t-meta">Midnight to midnight. Busiest around {top(hours)}:00, and on {DAYS[top(weekdays)]}s.</p></>}
      {(b.interests?.length ?? 0) > 0 && <><h2 className="t-section os-sub">What visitors are into</h2>
        {nums(b.interests!.map(i => [i.name, `${i.people} people`]))}</>}
      <p className="t-meta">Only totals are shown. Nobody can see who did what.</p>
    </>
  )
}
