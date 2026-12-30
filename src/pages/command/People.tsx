import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { callFunction } from '../../lib/functions'
import { useAsync, useSubmit } from '../../lib/hooks'
import { MOD_REASONS, reasonLabel } from '../../lib/safety'
import { Avatar, errMsg, toast } from '../../ui'
import { Facts, Load, Page, REASON, Records, Section, Status, Table, ago, num, rpc, useAsk, useMe, useTab, when, words, zar, type Json } from './kit'

export function People() {
  const { can } = useMe()
  return <Page title="Users and identity" sub="Every account. One record per person, shared with the rest of VYBE.">
    <Records label="People" k="" placeholder={can('users.private') ? 'Username, name, id or full email address' : 'Username, name or id'} filters={['all', 'verified', 'restricted', 'flagged', 'creators', 'staff']} to={r => `/admin/people/${r.id}`}
      load={(q, f, b) => rpc<Json[]>('admin_users', { p_q: q || null, p_filter: f, p_before: b?.created_at ?? null, p_before_id: b?.id ?? null })}
      cols={[{ h: 'Person', v: r => <span className="cc-who"><b>{r.display_name || r.username}</b> <small>@{r.username}</small></span> }, { h: 'State', v: r => r.restriction ? <Status s={r.restriction} /> : r.staff ? 'Staff' : r.verified ? <Status s="verified" /> : 'Active account' }, { h: 'Country', v: r => r.country || '–' }, { h: 'Joined', v: r => when(r.created_at) }, { h: 'Last active', v: r => ago(r.last_active) }]} />
  </Page>
}

const CODES = MOD_REASONS.map(r => [r, reasonLabel(r)] as [string, string])
export function Person() {
  const { id = '' } = useParams(), { can } = useMe()
  const q = useAsync(() => rpc<Json>('admin_user', { p_id: id }), [id])
  const [tab, tabs] = useTab([['profile', 'Profile'], ['timeline', 'Timeline'], ['safety', 'Safety'], ['orders', 'Transactions', can('finance.view')], ['private', 'Contact and sign-ins', can('users.private')]])
  const [ask, dialog] = useAsk(q.reload)
  const u = q.data
  const recover = () => ask({ title: 'Send a recovery link', go: 'Send link', body: <p>VYBE emails a password link to the address on this account. You won’t see the address.</p>, fields: [REASON], done: 'Link sent', run: v => callFunction('admin-ops', { task: 'recover', user_id: id, reason: v.reason }) })
  const restrict = () => ask({ title: `Restrict @${u!.username}`, go: 'Apply', danger: true, body: <p>They are told, and can appeal. Suspended people can’t use VYBE; their tickets stay valid.</p>, fields: [{ k: 'kind', label: 'What', type: 'select', options: [['warning', 'Warn'], ['limit_posting', 'Stop them posting'], ['suspend', 'Suspend the account']] }, { k: 'code', label: 'Why', type: 'select', options: CODES }, { k: 'days', label: 'Days', type: 'number', min: 1, max: 3650, optional: true, hint: 'Leave empty for no end date.' }, { k: 'note', label: 'What happened', type: 'area', hint: 'The person sees this with the decision.' }],
    run: v => rpc('admin_user_restrict', { p_id: id, p_kind: v.kind, p_days: v.days ? Number(v.days) : null, p_reason_code: v.code, p_note: v.note }), done: 'Restriction applied' })
  return <Page title={u ? u.display_name || u.username : 'Person'} sub={u && <>@{u.username} · joined {when(u.created_at)} · <Link to={`/app/u/${u.username}`}>public profile</Link></>} actions={u && <>
    {can('users.recover') && <button className="btn sm" onClick={recover}>Recovery link</button>}
    {can('users.restrict') && <button className="btn sm" onClick={() => ask({ title: 'Sign out everywhere', go: 'Sign out', danger: true, body: <p>Ends every session of this account on every device.</p>, fields: [REASON], run: v => rpc('admin_user_end_sessions', { p_id: id, p_reason: v.reason }), done: 'Signed out everywhere' })}>Sign out everywhere</button>}
    {can('users.restrict') && !u.roles.length && <button className="btn sm danger" onClick={restrict}>Restrict</button>}</>}>
    {dialog}{tabs}
    <Load q={q}>{d => <>
      {d.restriction && <p className="notice err">This account is {d.restriction === 'suspend' ? 'suspended' : 'stopped from posting'}.</p>}
      {tab === 'profile' && <>
        <div className="cc-id"><Avatar path={d.avatar_path} name={d.display_name || d.username} size="lg" uid={d.id} /><p>{d.bio || 'No bio.'}</p></div>
        <Facts rows={[['Email', d.email_masked ?? 'None'], ['Country', d.country || 'Not given'], ['Verified until', d.verified_until ? when(d.verified_until) : 'Not verified'], ['Last active', ago(d.activity?.last)], ['Active days in 30', num(d.activity?.days30)], ['Device', d.activity?.platform ? String(d.activity.platform).split(' · ').map(words).join(', ') : 'Not recorded yet'], ['Finished sign-up', d.onboarded_at ? when(d.onboarded_at) : 'No'], ['Administrator roles', d.roles.map(words).join(', ') || 'None'], ...Object.entries(d.counts).map(([k, v]) => [words(k), num(v)] as [string, string])]} />
        <Section title="Organisations"><Table label="Organisations" rows={d.organisations} empty="Belongs to no organisation." cols={[{ h: 'Name', v: r => r.name }, { h: 'Kind', v: r => words(r.kind) }, { h: 'Role', v: r => words(r.role) }, { h: 'State', v: r => <Status s={r.status} /> }]} /></Section>
        <Section title="Verification" actions={<Link to="/admin/verification">Verification queue</Link>}><Table label="Verification" rows={d.verification} empty="Never asked for verification." cols={[{ h: 'For', v: r => words(r.scope) }, { h: 'State', v: r => <Status s={r.state} /> }, { h: 'Sent', v: r => when(r.at) }]} /></Section></>}
      {tab === 'timeline' && <Timeline id={id} />}
      {tab === 'safety' && <>
        <Section title="Restrictions"><Table label="Restrictions" rows={d.restrictions} empty="No restrictions, past or present." cols={[{ h: 'What', v: r => words(r.kind) }, { h: 'Why', v: r => <>{words(r.reason_code)}<small className="cc-l2">{r.note}</small></> }, { h: 'By', v: r => r.automatic ? 'Automatic' : `@${r.by}` }, { h: 'From', v: r => when(r.starts_at) }, { h: 'Until', v: r => r.lifted_at ? `Lifted ${when(r.lifted_at)}` : r.ends_at ? when(r.ends_at) : 'No end date' },
          { h: 'Act', v: r => can('users.restrict') && !r.lifted_at && r.kind !== 'warning' && (!r.ends_at || new Date(r.ends_at) > new Date()) ? <button className="btn sm" onClick={() => ask({ title: 'Lift this restriction', go: 'Lift it', fields: [{ ...REASON, k: 'note' }], run: v => rpc('admin_user_reinstate', { p_restriction: r.id, p_note: v.note }), done: 'Restriction lifted' })}>Lift</button> : '' }]} /></Section>
        <Section title="Risk"><Facts rows={[['Flagged as a buyer', d.buyer_flag ?? 'No'], ['Reports about them', num(d.counts.reports_about)], ['Reports they made', num(d.counts.reports_made)]]} /><Table label="Risk cases" rows={d.risk} empty="No risk cases." cols={[{ h: 'Case', v: r => `#${r.id}` }, { h: 'State', v: r => <Status s={r.status} /> }, { h: 'Opened', v: r => when(r.at) }]} /></Section></>}
      {tab === 'orders' && <Table label="Transactions" rows={d.orders ?? []} empty="No orders." to={r => `/admin/money?tab=orders&q=${r.id}`} cols={[{ h: 'Order', v: r => `${words(r.kind)} ${String(r.id).slice(0, 8).toUpperCase()}` }, { h: 'State', v: r => <Status s={r.status} /> }, { h: 'Paid with', v: r => words(r.provider) }, { h: 'Total', v: r => zar(r.total_cents), n: true }, { h: 'Made', v: r => when(r.created_at) }]} />}
      {tab === 'private' && <Private id={id} />}
    </>}</Load>
  </Page>
}

export function Timeline({ id }: { id: string }) {
  const [rows, setRows] = useState<Json[]>([]), [end, setEnd] = useState(false), [busy, run] = useSubmit()
  const q = useAsync(async () => { const r = await rpc<Json[]>('admin_user_timeline', { p_id: id }); setRows(r); setEnd(r.length < 50); return r }, [id])
  return <Load q={q}>{() => <><ol className="cc-tl">{rows.map((r, i) => <li key={i}><time>{when(r.at)}</time><b>{words(r.kind)}</b><span>{r.text}</span></li>)}</ol>
    {!end && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { try { const n = await rpc<Json[]>('admin_user_timeline', { p_id: id, p_before: rows.at(-1)!.at }); setRows(x => [...x, ...n]); if (n.length < 50) setEnd(true) } catch (e) { toast(errMsg(e)) } })}>Show earlier</button>}</>}</Load>
}
function Private({ id }: { id: string }) {
  const [d, setD] = useState<Json | null>(null), [ask, dialog] = useAsk()
  if (!d) return <Section title="Contact details and sign-ins" hint="Personal information. Opening it is recorded with your reason.">{dialog}<button className="btn" onClick={() => ask({ title: 'Open personal details', go: 'Open', fields: [REASON], run: async v => { setD(await rpc<Json>('admin_user_private', { p_id: id, p_reason: v.reason })) }, done: 'Opened and recorded' })}>Open with a reason</button></Section>
  return <><Facts rows={[['Email', d.email], ['Email confirmed', when(d.email_confirmed_at)], ['Phone', d.phone ?? 'None'], ['Last sign-in', when(d.last_sign_in_at)], ['Signs in with', (d.providers ?? []).map(words).join(', ') || '–']]} />
    <Section title="Sessions">{d.sessions ? <Table label="Sessions" rows={d.sessions} empty="No open sessions." cols={[{ h: 'Device', v: r => r.agent || 'Unknown' }, { h: 'Started', v: r => when(r.started) }, { h: 'Last used', v: r => when(r.last) }, { h: 'Second factor', v: r => r.second_factor ? 'Yes' : 'No' }]} /> : <p className="cc-none">Session records can’t be read on this database.</p>}</Section></>
}
