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
      {advice.length > 0 && <><h2 className="t-section os-sub">Suggested next steps</h2>
        <ul className="os-list">{advice.map(a => <li key={a.text}><button type="button" className="os-row" onClick={() => go(a.tab)}><span className="grow">{a.text}</span><span aria-hidden>›</span></button></li>)}</ul></>}
      <p className="t-meta">A visitor or view counts once per person per day. Your own team is not counted. Every figure comes from VYBE’s records.</p>
    </section>
  )
}
