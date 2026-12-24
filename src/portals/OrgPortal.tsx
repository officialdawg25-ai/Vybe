import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { BadgeCheck, Eye } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { OrgCredits } from '../components/OrgCredits'
import { OrgOpportunities } from '../components/OrgOpportunities'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast, useSigned } from '../ui'
import { PlanForm } from '../components/PlanForm'
import { formatEventTime } from '../lib/format'
import { Composer } from '../components/Composer'
import { Feed } from '../components/Feed'
import { fetchPosts } from '../lib/posts'
import { DoorScanner } from '../components/tickets/DoorScanner'
import { FinancePanel } from '../components/FinancePanel'
import { RefundQueue } from '../components/RefundQueue'
import { OrgCampaigns } from '../components/OrgCampaigns'
import { ArtistSetup } from '../components/bookings/ArtistSetup'
import { OrgHistory, OrgNotifPrefs, OrgOverview } from '../components/OrgOverview'
import { OrgCommunities } from '../components/OrgCommunities'
import { MediaLibrary } from '../components/MediaLibrary'
import { OrgIdentity, type OrgIdentityRow } from '../components/OrgIdentity'
import { isMissingSchema } from '../lib/tickets'
import type { Post } from '../lib/types'
import type { EventRow } from '../lib/types'
import { PortalShell } from './PortalShell'
import OrgList from '../pages/Organizations'
import { AREA_LABEL, PERMS, PRESETS, can, presetOf, sections, type Access, type Capability, type Perm, type Tab } from '../lib/org'
import { ORG_KIND_LABEL } from '../lib/discover'
import { Command } from '../components/org/Command'
import { Listings } from '../components/org/Listings'
import { Collections } from '../components/org/Collections'
import { Orders } from '../components/org/Orders'
import { Calendar } from '../components/org/Slots'
import { Enquiries, People } from '../components/org/Audience'
import { Insights } from '../components/org/Insights'
import { Drafts } from '../components/org/Drafts'
import { PageOptions } from '../components/org/PageOptions'
import { centreSelected } from '../components/org/centre'
import '../components/org/org.css'

interface Org extends OrgIdentityRow { kind: string; verified_at: string | null; category?: string | null; capabilities?: Capability[] | null; primary_tab?: string | null }
const BASE = 'id,name,slug,kind,description,verified_at,avatar_path'

/** /org — for people who run organizations (organizers, venues, brands). Separate from the user portal and the admin portal. */
export function OrgPortal() {
  useEffect(() => { document.title = 'Organizations · VYBE' }, [])
  return <PortalShell kind="org" label="Organizations" nav={[{ to: '/org', label: 'My organizations', end: true }]} />
}

export { OrgList }

/** /org/:slug — the workspace for one organisation. Access is by active membership (RLS decides what is returned). */
export function OrgDashboard() {
  const { slug } = useParams()
  const { uid } = useAuth()
  const [params, setParams] = useSearchParams()
  const org = useAsync(async () => {
    // Columns arrive with migrations 19 and 113; until then the portal works with the original ones.
    let identity = true
    const cols = `${BASE},cover_path,website,links,location`
    let r = await supabase.from('organizations').select(`${cols},category,capabilities,primary_tab`).ilike('slug', slug ?? '').maybeSingle()
    if (r.error && isMissingSchema(r.error)) r = await supabase.from('organizations').select(cols).ilike('slug', slug ?? '').maybeSingle()
    if (r.error && isMissingSchema(r.error)) { identity = false; r = await supabase.from('organizations').select(BASE).ilike('slug', slug ?? '').maybeSingle() }
    if (r.error) throw r.error
    if (!r.data) return null
    const data = { cover_path: null, website: null, links: [], location: null, ...(r.data as unknown as Partial<Org>) } as Org
    const mine = (cols: string) => supabase.from('organization_members').select(cols).eq('organization_id', data.id).eq('user_id', uid!).maybeSingle()
    let m = await mine('role,status,permissions')
    if (m.error && isMissingSchema(m.error)) m = await mine('role,status')
    if (m.error) throw m.error
    const row = m.data as unknown as { role: string; status: string; permissions?: Perm[] | null } | null
    const access: Access = { role: row?.status === 'active' ? row.role : null, permissions: row?.permissions ?? null }
    return { org: data, identity, access }
  }, [slug, uid])
  const main = useRef<HTMLDivElement>(null)

  if (org.loading && !org.data) return <Spinner />
  if (org.error) return <ErrorState message={org.error} onRetry={org.reload} />
  if (!org.data) return <Empty title="Organization not found" action={<Link className="btn" to="/org">Back to my organizations</Link>}>It may have been removed, or the handle is wrong.</Empty>
  if (!org.data.access.role) return <Empty title="You’re not a member" action={<Link className="btn" to="/org">Back to my organizations</Link>}>Only active members can open an organization’s dashboard.</Empty>
  const { org: o, access, identity } = org.data
  const role = access.role!
  const manage = role === 'owner' || role === 'admin'
  const all = sections(access, o)
  const current = all.find(s => s.id === params.get('tab')) ?? all[0]
  const tab: Tab = current.id
  const areas = [...new Set(all.map(s => s.area))]
  const inArea = all.filter(s => s.area === current.area)
  const go = (t: Tab, create?: boolean) => { setParams(create ? { tab: t, new: '1' } : { tab: t }, { replace: true }); main.current?.scrollIntoView({ block: 'start' }) }
  return (
    <div className="os">
      <WorkspaceHeader org={o} role={role} />
      <div ref={main} className="os-anchor" />
      <nav ref={centreSelected} className="os-rail" aria-label="Organization sections">
        {areas.map(a => <button key={a} type="button" aria-current={current.area === a ? 'page' : undefined} onClick={() => go(all.find(s => s.area === a)!.id)}>{AREA_LABEL[a]}</button>)}
      </nav>
      {inArea.length > 1 && <div ref={centreSelected} className="os-sections" role="group" aria-label={`${AREA_LABEL[current.area]} sections`}>
        {inArea.map(s => <button key={s.id} type="button" className="chip" aria-pressed={tab === s.id} onClick={() => go(s.id)}>{s.label}</button>)}
      </div>}
      <div className="os-body">
        {tab === 'overview' && <><Command orgId={o.id} access={access} capabilities={o.capabilities ?? null} go={go} /><h2 className="t-section os-sub">At a glance</h2><OrgOverview orgId={o.id} slug={o.slug} /></>}
        {tab === 'events' && <OrgEvents org={o} />}
        {tab === 'posts' && <OrgPosts org={o} access={access} />}
        {tab === 'communities' && <OrgCommunities orgId={o.id} orgName={o.name} manage={manage} />}
        {tab === 'media' && <MediaLibrary orgId={o.id} canManage={manage} />}
        {tab === 'checkin' && <OrgCheckIn org={o} />}
        {tab === 'listings' && <Listings orgId={o.id} access={access} capabilities={o.capabilities ?? null} />}
        {tab === 'collections' && <Collections orgId={o.id} />}
        {tab === 'orders' && <Orders orgId={o.id} />}
        {tab === 'calendar' && <Calendar orgId={o.id} />}
        {tab === 'bookings' && <ArtistSetup orgId={o.id} orgName={o.name} />}
        {tab === 'campaigns' && <OrgCampaigns orgId={o.id} orgName={o.name} />}
        {tab === 'finance' && <><FinancePanel orgId={o.id} /><h2 className="t-section" style={{ margin: '24px 0 8px' }}>Refund requests</h2><RefundQueue orgId={o.id} /></>}
        {tab === 'audience' && <People orgId={o.id} showCustomers={can(access, 'commerce')} />}
        {tab === 'enquiries' && <Enquiries orgId={o.id} />}
        {tab === 'insights' && <Insights orgId={o.id} go={go} />}
        {tab === 'opportunities' && <OrgOpportunities orgId={o.id} />}
        {tab === 'credits' && <OrgCredits orgId={o.id} />}
        {tab === 'members' && <>
          <OrgMembers org={o} manage={manage} owner={role === 'owner'} />
          <div style={{ marginTop: 24 }}><OrgNotifPrefs orgId={o.id} role={role} /></div>
        </>}
        {tab === 'settings' && <>
          <PageOptions orgId={o.id} onSaved={org.reload} />
          <h2 className="t-section os-sub">Identity</h2>
          <OrgIdentity key={`${o.avatar_path}|${o.cover_path}`} org={o} identity={identity} onSaved={org.reload} />
          <h2 className="t-section" style={{ margin: '28px 0 8px' }}>History</h2>
          <OrgHistory orgId={o.id} />
        </>}
      </div>
    </div>
  )
}

/** Who you are working as, compact: artwork, name, handle, category, and a switch when you run more than one. */
function WorkspaceHeader({ org: o, role }: { org: Org; role: string }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const cover = useSigned(o.cover_path)
  const mine = useAsync(async () => {
    const { data } = await supabase.from('organization_members').select('organizations(name,slug)').eq('user_id', uid!).eq('status', 'active')
    return ((data ?? []) as unknown as { organizations: { name: string; slug: string } | null }[]).map(m => m.organizations).filter((x): x is { name: string; slug: string } => Boolean(x?.slug))
  }, [uid])
  return (
    <header className="os-hdr">
      <div className="os-cover" style={cover ? { backgroundImage: `url(${cover})` } : undefined} aria-hidden />
      <div className="os-id">
        <Avatar path={o.avatar_path} name={o.name} size="lg" kind="org" />
        <div className="grow">
          <h1 className="t-title">{o.name}{o.verified_at && <BadgeCheck size={18} aria-label="Verified by VYBE" />}</h1>
          <p className="t-meta">@{o.slug} · {o.category || ORG_KIND_LABEL[o.kind] || o.kind} · you are {role}</p>
        </div>
      </div>
      {o.description && <p className="os-desc clamp-2">{o.description}</p>}
      {(o.location || o.website) && <p className="t-meta os-where">{o.location}{o.location && o.website && ' · '}{o.website && <a href={o.website} target="_blank" rel="noopener noreferrer nofollow">{o.website.replace(/^https:\/\//, '').replace(/\/$/, '')}</a>}</p>}
      <div className="os-hdr-actions">
        <Link className="btn sm" to={`/app/pages/${o.slug}`}><Eye size={16} aria-hidden /> View public page</Link>
        {(mine.data?.length ?? 0) > 1 && <label className="os-switch"><span className="sr-only">Switch organization</span>
          <select className="select" value={o.slug} onChange={e => nav(`/org/${e.target.value}`)}>{mine.data!.map(x => <option key={x.slug} value={x.slug}>{x.name}</option>)}</select></label>}
      </div>
    </header>
  )
}

function OrgEvents({ org }: { org: Org }) {
  const [creating, setCreating] = useState(false)
  const events = useAsync(async () => {
    const { data, error } = await supabase.from('events').select('*').eq('organization_id', org.id).order('starts_at', { ascending: false }).limit(50)
    if (error) throw error
    return (data ?? []) as EventRow[]
  }, [org.id])
  if (creating) return <PlanForm organizationId={org.id} onSaved={() => { setCreating(false); events.reload(); toast('Event created') }} onCancel={() => setCreating(false)} />
  return (
    <>
      <div className="row between" style={{ marginBottom: 8 }}><h2 className="t-section">Hosted events</h2><button className="btn primary sm" onClick={() => setCreating(true)}>New event</button></div>
      {events.loading ? <Spinner /> : events.error ? <ErrorState message={events.error} onRetry={events.reload} /> : !events.data?.length
        ? <Empty title="No events yet" action={<button className="btn primary" onClick={() => setCreating(true)}>Create your first event</button>}>Events you host as {org.name} appear here and on Discover when public.</Empty>
        : <div className="list">{events.data.map(e => (
            <Link key={e.id} to={`/app/plans/${e.id}`} className="item link" style={{ display: 'block' }}>
              <div className="t-name">{e.title}{e.status === 'cancelled' && <span className="t-meta"> · Cancelled</span>}</div>
              <div className="t-meta">{formatEventTime(e.starts_at, e.timezone)}{e.location ? ` · ${e.location}` : ''} · {e.visibility}</div>
            </Link>))}</div>}
    </>
  )
}

interface Member { user_id: string; role: string; status: string; permissions?: Perm[] | null; profiles: { username: string; display_name: string } }

function OrgMembers({ org, manage, owner }: { org: Org; manage: boolean; owner: boolean }) {
  const { uid } = useAuth()
  const [username, setUsername] = useState('')
  const [role, setRole] = useState<'admin' | 'editor'>('editor')
  const [err, setErr] = useState('')
  const [busy, submit] = useSubmit()
  const members = useAsync(async () => {
    const q = (cols: string) => supabase.from('organization_members').select(cols).eq('organization_id', org.id)
    let { data, error } = await q('user_id,role,status,permissions,profiles(username,display_name)')
    if (error && isMissingSchema(error)) ({ data, error } = await q('user_id,role,status,profiles(username,display_name)'))
    if (error) throw error
    return (data ?? []) as unknown as Member[]
  }, [org.id])
  const invite = () => submit(async () => {
    setErr('')
    const u = username.trim().toLowerCase().replace(/^@/, '')
    if (!u) return setErr('Enter a username.')
    const { data: p, error: e1 } = await supabase.from('profiles').select('id').eq('username', u).maybeSingle()
    if (e1) return setErr(errMsg(e1))
    if (!p) return setErr('No one on VYBE has that username.')
    const { error } = await supabase.from('organization_members').insert({ organization_id: org.id, user_id: p.id, role, status: 'invited' })
    if (error) return setErr(error.code === '23505' ? 'They are already invited or a member.' : errMsg(error))
    setUsername(''); toast('Invitation sent'); members.reload()
  })
  // Owners only; the server re-checks (set_org_member_role) and records the change in the organisation's history.
  const setMemberRole = async (m: Member, next: string) => {
    const { error } = await supabase.rpc('set_org_member_role', { p_org: org.id, p_user: m.user_id, p_role: next })
    if (error) toast(error.code === 'PGRST202' ? 'Changing roles needs the latest database update.' : errMsg(error)); else { toast(`@${m.profiles.username} is now ${next === 'admin' ? 'an admin' : 'an editor'}`); members.reload() }
  }
  // Owners and admins: what an editor may do. The database enforces it (migration 113).
  const setAccess = async (m: Member, id: string) => {
    const preset = PRESETS.find(p => p.id === id)
    const permissions = id === 'custom' ? m.permissions ?? [] : preset?.permissions ?? null
    const { error } = await supabase.rpc('set_org_member_permissions', { p_org: org.id, p_user: m.user_id, p_permissions: permissions })
    if (error) toast(error.code === 'PGRST202' ? 'Changing access needs the latest database update.' : errMsg(error)); else members.reload()
  }
  const [custom, setCustom] = useState<string | null>(null)
  const toggle = async (m: Member, p: Perm, on: boolean) => {
    const next = on ? [...(m.permissions ?? []), p] : (m.permissions ?? []).filter(x => x !== p)
    const { error } = await supabase.rpc('set_org_member_permissions', { p_org: org.id, p_user: m.user_id, p_permissions: next })
    if (error) toast(errMsg(error)); else members.reload()
  }
  const remove = async (m: Member) => {
    if (!confirm(`Remove @${m.profiles.username} from ${org.name}?`)) return
    const { error } = await supabase.from('organization_members').delete().eq('organization_id', org.id).eq('user_id', m.user_id)
    if (error) toast(errMsg(error)); else members.reload()
  }
  return (
    <>
      {manage && (
        <section aria-label="Invite a member" style={{ marginBottom: 20 }}>
          <h2 className="t-section" style={{ marginBottom: 8 }}>Invite someone</h2>
          <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div className="grow" style={{ minWidth: 160 }}><Field id="m-user" label="Username"><input id="m-user" className="input" value={username} autoCapitalize="none" onChange={e => setUsername(e.target.value)} /></Field></div>
            <Field id="m-role" label="Role"><select id="m-role" className="select" value={role} onChange={e => setRole(e.target.value as 'admin' | 'editor')}><option value="editor">Editor</option><option value="admin">Admin</option></select></Field>
            <button className="btn primary" style={{ marginBottom: 16 }} disabled={busy} onClick={invite}>Send invite</button>
          </div>
          <p className="t-meta">Editors publish and host events; set narrower access once they are in. Admins can also manage members and settings. Membership never exposes anyone’s private account data.</p>
          {err && <p className="error" role="alert">{err}</p>}
        </section>
      )}
      <h2 className="t-section" style={{ marginBottom: 4 }}>Members</h2>
      {members.loading ? <Spinner /> : members.error ? <ErrorState message={members.error} onRetry={members.reload} /> : (
        <div className="list">{members.data?.map(m => (
          <div key={m.user_id} className="item row os-member">
            <div className="grow"><div className="t-name">{m.profiles?.display_name || m.profiles?.username}</div><div className="t-meta">@{m.profiles?.username} · {m.role}{m.status === 'invited' ? ' · Invited' : ''}</div></div>
            {owner && m.role !== 'owner' && m.user_id !== uid && m.status === 'active' && (
              <select className="select" style={{ width: 'auto', minHeight: 36 }} aria-label={`Role for @${m.profiles?.username}`} value={m.role} onChange={e => void setMemberRole(m, e.target.value)}>
                <option value="editor">Editor</option><option value="admin">Admin</option>
              </select>
            )}
            {(manage && m.role !== 'owner' && m.user_id !== uid) && <button className="btn sm danger" onClick={() => remove(m)}>{m.status === 'invited' ? 'Cancel invite' : 'Remove'}</button>}
            {manage && m.role === 'editor' && m.user_id !== uid && m.permissions !== undefined && (
              <div className="os-access">
                <label><span className="t-meta">Access</span>
                  <select className="select" aria-label={`Access for @${m.profiles?.username}`} value={custom === m.user_id ? 'custom' : presetOf(m.permissions)}
                    onChange={e => { if (e.target.value === 'custom') setCustom(m.user_id); else { setCustom(null); void setAccess(m, e.target.value) } }}>
                    {PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}<option value="custom">Choose exactly…</option>
                  </select></label>
                {(custom === m.user_id || presetOf(m.permissions) === 'custom') && <fieldset className="os-pics"><legend className="sr-only">Exact access</legend>
                  {PERMS.map(p => <label key={p.id} className="os-check"><input type="checkbox" checked={(m.permissions ?? []).includes(p.id)} onChange={e => void toggle(m, p.id, e.target.checked)} /><span><b>{p.label}</b><span className="t-meta">{p.hint}</span></span></label>)}
                </fieldset>}
              </div>
            )}
          </div>))}</div>
      )}
    </>
  )
}

/** Posts published as the organization (its "page"). Anyone on VYBE can see them in Home; publishing access is required. */
function OrgPosts({ org, access }: { org: Org; access: Access }) {
  const { uid } = useAuth()
  const [fresh, setFresh] = useState<Post | null>(null)
  const [n, setN] = useState(0)
  const load = useMemo(() => (cursor?: string) => fetchPosts({ uid: uid!, cursor, organizationId: org.id }), [uid, org.id])
  const publisher = can(access, 'publish')
  return (
    <>
      <p className="t-meta" style={{ marginBottom: 8 }}>{publisher ? <>Posts here appear as <b>{org.name}</b> and are always public.</> : 'Draft a publication and send it to someone who can publish it.'}</p>
      {publisher && <Composer organizationId={org.id} placeholder={`Post as ${org.name}`} onPosted={setFresh} />}
      {can(access, 'content') && <Drafts orgId={org.id} publisher={publisher} onPublished={() => setN(x => x + 1)} />}
      <Feed load={load} deps={[org.id, n]} prepend={fresh} empty={{ title: 'No page posts yet', text: 'Announce a lineup, a ticket release or a recap.' }} />
    </>
  )
}

/** Door check-in: choose the event, then type or scan. The scanner itself is shared with door staff (/app/scan/:event). */
function OrgCheckIn({ org }: { org: Org }) {
  const [eventId, setEventId] = useState('')
  const events = useAsync(async () => {
    const { data, error } = await supabase.from('events').select('id,title,starts_at,timezone').eq('organization_id', org.id).eq('status', 'active').order('starts_at', { ascending: false }).limit(30)
    if (error) throw error
    return (data ?? []) as Pick<EventRow, 'id' | 'title' | 'starts_at' | 'timezone'>[]
  }, [org.id])
  return (
    <>
      <Field id="ci-ev" label="Event"><select id="ci-ev" className="select" value={eventId} onChange={e => setEventId(e.target.value)}>
        <option value="">Choose the event at the door</option>{events.data?.map(e => <option key={e.id} value={e.id}>{e.title} · {formatEventTime(e.starts_at, e.timezone)}</option>)}</select></Field>
      {eventId ? <DoorScanner key={eventId} eventId={eventId} /> : <p className="t-support">Tickets are checked against one event, so a ticket for another night is refused at the door.</p>}
      {eventId && <p className="t-meta" style={{ marginTop: 12 }}>Door staff who are not members of {org.name} can scan too: add them on the event page under <b>Ticket sales &amp; door</b>.</p>}
    </>
  )
}
