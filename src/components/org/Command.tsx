import { CalendarPlus, ImagePlus, PackagePlus, PenSquare, UserPlus } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { attentionItems, can, optional, runsEvents, sellsThings, type Access, type Attention, type Capability, type Tab } from '../../lib/org'
import { when } from './shared'

interface Recent { kind: 'order' | 'enquiry' | 'follower' | 'rsvp'; at: string; what: string | null; who: string }
const SAID: Record<Recent['kind'], (r: Recent) => string> = {
  order: r => `@${r.who} ordered ${r.what}`, enquiry: r => `@${r.who} asked: ${r.what}`, follower: r => `@${r.who} followed your page`, rsvp: r => `@${r.who} is going to ${r.what}`,
}

/** The command surface: what to do now, what needs someone, and what has happened. Performance sits below (OrgOverview). */
export function Command({ orgId, access, capabilities, go }: { orgId: string; access: Access; capabilities: Capability[] | null; go: (t: Tab, create?: boolean) => void }) {
  const d = useAsync(async () => {
    const [attention, recent] = await Promise.all([
      optional<Attention>(supabase.rpc('org_attention', { p_org: orgId })).catch(() => null),
      optional<Recent[]>(supabase.rpc('org_recent', { p_org: orgId })).catch(() => null),
    ])
    return { attention: attention && !Array.isArray(attention) ? attention : {}, recent: Array.isArray(recent) ? recent : [] }
  }, [orgId])
  const manage = access.role === 'owner' || access.role === 'admin'
  const actions: [boolean, Tab, string, typeof PenSquare][] = [
    [can(access, 'content') || can(access, 'publish'), 'posts', 'Publish', PenSquare],
    [sellsThings(capabilities) && can(access, 'commerce'), 'listings', 'Add listing', PackagePlus],
    [runsEvents(capabilities) && can(access, 'events'), 'events', 'Create event', CalendarPlus],
    [can(access, 'media') || can(access, 'commerce'), 'media', 'Upload media', ImagePlus],
    [manage, 'members', 'Invite team', UserPlus],
  ]
  const todo = d.data ? attentionItems(d.data.attention) : []
  return (
    <>
      <ul className="os-quick" aria-label="Quick actions">{actions.filter(a => a[0]).map(([, tab, label, Icon]) => <li key={tab}><button type="button" onClick={() => go(tab, tab === 'listings')}><Icon size={20} aria-hidden /><span>{label}</span></button></li>)}</ul>
      {todo.length > 0 && <section aria-labelledby="os-need"><h2 id="os-need" className="t-section os-sub">Needs your attention</h2>
        <ul className="os-list">{todo.map(t => <li key={t.key}><button type="button" className="os-row need" onClick={() => go(t.tab)}><span className="grow">{t.text}</span><span aria-hidden>›</span></button></li>)}</ul></section>}
      {d.data && d.data.recent.length > 0 && <section aria-labelledby="os-act"><h2 id="os-act" className="t-section os-sub">Recent activity</h2>
        <ul className="os-list">{d.data.recent.slice(0, 8).map((r, n) => <li key={n} className="os-row"><span className="grow"><span className="clamp-1">{SAID[r.kind](r)}</span><span className="t-meta">{when(r.at)}</span></span></li>)}</ul></section>}
    </>
  )
}
