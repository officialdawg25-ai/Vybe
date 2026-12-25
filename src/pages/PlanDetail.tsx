import { Suspense, lazy, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { EventRecapLink } from '../components/EventRecap'
import { ArrowLeft, Bookmark, BookmarkCheck, CalendarPlus, ExternalLink, Eye, Globe, ImagePlus, MapPin, Share2, Ticket, UsersRound } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { friendIds } from '../lib/posts'
import { PlanForm } from '../components/PlanForm'
import { LineupSection, LiveCard, ShareToFeed, TicketsSection, WhereCard } from '../components/EventExtras'
import { HostCard } from '../components/plans/HostCard'
import { RsvpPanel } from '../components/plans/RsvpPanel'
import { ComplaintsSection, ReviewsSection } from '../components/tickets/EventFeedback'
import { TicketConflicts } from '../components/tickets/TicketConflicts'
import { rememberReferral } from '../lib/reputation'
import { processApprovedForEvent } from '../lib/finance'
import { ReportSheet } from '../components/Report'
import { EventMediaSheet } from '../components/EventMedia'
import { useChromeless } from '../lib/chrome'
import { Avatar, Empty, ErrorState, Sheet, Spinner, errMsg, toast, useSigned } from '../ui'
import { directionsUrl } from '../lib/cities'
import { dayOfWeek, downloadIcs, eventSocial, fullDate, setSaved, startTime, useCategories, type Social } from '../lib/discover'
import { formatPrice } from '../lib/format'
import { playSound } from '../lib/sounds'
import type { EventRow, PublicProfile } from '../lib/types'
import { PUBLIC_ORIGIN } from '../lib/native'
import { PlanPulse } from '../components/PlanPulse'
import { isVybeStream } from '../lib/streamLink'
import { EventConsole, type ConsoleTab } from '../components/plans/EventConsole'
import CircleCard from '../components/livemap/CircleCard'

const BroadcastCard = lazy(() => import('../components/broadcast/EventBroadcasts').then(m => ({ default: m.BroadcastCard })))
import { kindLabel } from '../lib/plans'

type Status = 'going' | 'maybe' | 'declined'
type Vis = 'public' | 'friends' | 'private'
interface Rsvp { user_id: string; status: string; profiles: PublicProfile }
interface OrgBrief { id: string; name: string; slug: string; kind: string; verified_at: string | null }

export default function PlanDetail() {
  const { id } = useParams()
  const { uid } = useAuth()
  const nav = useNavigate()
  const cats = useCategories()
  const [editing, setEditing] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [look, setLook] = useState(false)
  const [who, setWho] = useState(false)
  // Organisers get their console; "See it as guests do" shows the public page until they go back.
  const [preview, setPreview] = useState(false)
  const [busy, submit] = useSubmit()
  const [params] = useSearchParams()
  const [tab, setTab] = useState<ConsoleTab>(params.get('tab') === 'broadcast' ? 'broadcast' : 'overview')
  useEffect(() => { if (id) rememberReferral(id, params.get('ref')) }, [id, params])

  const ev = useAsync(async () => {
    const { data, error } = await supabase.from('events').select('*, profiles:host(id,username,display_name,avatar_path)').eq('id', id!).maybeSingle()
    if (error) throw error
    return data as unknown as EventRow | null
  }, [id])
  const rsvps = useAsync(async () => {
    const { data, error } = await supabase.from('event_rsvps').select('user_id,status,profiles:user_id(id,username,display_name,avatar_path)').eq('event_id', id!).limit(500)
    if (error) throw error
    return (data ?? []) as unknown as Rsvp[]
  }, [id])
  const social = useAsync<Social | null>(() => eventSocial(id!), [id])
  // Has this member bought or held a ticket here (for complaints)? Their own orders and tickets only, by RLS.
  const holder = useAsync(async () => {
    const [o, t] = await Promise.all([
      supabase.from('orders').select('id', { count: 'exact', head: true }).eq('event_id', id!).eq('buyer', uid!).not('status', 'in', '(pending,cancelled)'),
      supabase.from('tickets').select('id', { count: 'exact', head: true }).eq('event_id', id!).eq('owner', uid!),
    ])
    return (o.count ?? 0) + (t.count ?? 0) > 0
  }, [id, uid])
  const org = useAsync(async () => {
    if (!ev.data?.organization_id) return null
    const { data } = await supabase.from('organizations').select('id,name,slug,kind,verified_at').eq('id', ev.data.organization_id).maybeSingle()
    return (data ?? null) as OrgBrief | null
  }, [ev.data?.organization_id])
  const hostFollow = useAsync(async () => {
    if (!ev.data || ev.data.host === uid) return false
    const { data } = await supabase.from('follows').select('follower').eq('follower', uid!).eq('target_type', 'profile').eq('target_id', ev.data.host).maybeSingle()
    return Boolean(data)
  }, [ev.data?.host, uid])
  const orgFollow = useAsync(async () => {
    if (!ev.data?.organization_id) return false
    const { data } = await supabase.from('follows').select('follower').eq('follower', uid!).eq('target_type', 'organization').eq('target_id', ev.data.organization_id).maybeSingle()
    return Boolean(data)
  }, [ev.data?.organization_id, uid])
  const cover = useSigned(ev.data?.cover_path)
  const video = useSigned(ev.data?.hero_video_path)
  useChromeless()
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const managed = useAsync(async () => { const { data } = await supabase.rpc('can_manage_event', { eid: id! }); return Boolean(data) }, [id])
  useEffect(() => { document.title = ev.data ? `${ev.data.title} · VYBE` : 'Plan · VYBE' }, [ev.data])

  if (ev.loading) return <Spinner />
  if (ev.error) return <ErrorState message={ev.error} onRetry={ev.reload} />
  const e = ev.data
  if (!e) return <Empty title="Plan not found">It may have been removed, or it's private and you haven't been invited.</Empty>
  if (editing) return <PlanForm initial={e} onSaved={() => { setEditing(false); ev.reload() }} onCancel={() => setEditing(false)} />

  const sc = social.data
  const mineStatus = sc?.mine?.status ?? rsvps.data?.find(r => r.user_id === uid)?.status
  const mineVis: Vis = (sc?.mine?.visibility as Vis) ?? 'friends'
  const goingCount = sc?.going ?? rsvps.data?.filter(r => r.status === 'going').length ?? 0
  const interestedCount = sc?.interested ?? rsvps.data?.filter(r => r.status === 'maybe').length ?? 0
  const isHost = e.host === uid
  const canManage = isHost || Boolean(managed.data)
  const full = e.capacity != null && goingCount >= e.capacity && mineStatus !== 'going'
  const cancelled = e.status === 'cancelled'
  const isDraft = e.status === 'draft'
  const format = e.format ?? 'in_person'
  const categoryLabel = cats.find(c => c.slug === e.category)?.label
  const attending = canManage || mineStatus === 'going'
  const dirs = format !== 'online' ? directionsUrl(e, 'google') : null
  const past = new Date(e.ends_at ?? e.starts_at).getTime() < Date.now()
  const eyebrow = cancelled ? 'CANCELLED' : `${past ? 'Past' : 'Upcoming'} ${(categoryLabel ?? 'plan').toLowerCase()}${e.plan_kind && e.plan_kind !== 'experience' ? ` · ${kindLabel(e.plan_kind)}` : ''}`.toUpperCase()
  const where = [e.venue, e.city].filter(Boolean).join(' · ') || (format === 'online' ? 'Online' : e.location || '')

  const rsvp = (status: Status) => submit(async () => {
    const { error } = mineStatus
      ? await supabase.from('event_rsvps').update({ status }).eq('event_id', e.id).eq('user_id', uid!)
      : await supabase.from('event_rsvps').insert({ event_id: e.id, user_id: uid, status })
    if (error) return toast(error.message.includes('capacity') ? 'This plan is full.' : errMsg(error))
    if (status !== 'declined') playSound('success')
    rsvps.reload(); social.reload()
  })
  const setVisibility = (visibility: Vis) => submit(async () => {
    const { error } = await supabase.from('event_rsvps').update({ visibility }).eq('event_id', e.id).eq('user_id', uid!)
    if (error) return toast(errMsg(error))
    social.reload(); rsvps.reload()
  })
  const toggleSave = () => submit(async () => {
    try { await setSaved(e.id, uid!, !sc?.saved); playSound(sc?.saved ? 'unlike' : 'like'); social.reload() } catch (x) { toast(errMsg(x)) }
  })
  const publish = () => submit(async () => {
    if (format !== 'in_person' && !e.online_url) return toast('Add the online link before publishing.')
    const { error } = await supabase.from('events').update({ status: 'active' }).eq('id', e.id)
    if (error) return toast(errMsg(error))
    toast('Published. People who follow you have been notified.'); ev.reload()
  })
  const cancelPlan = async () => {
    const { count } = await supabase.from('orders').select('id', { count: 'exact', head: true }).eq('event_id', e.id).in('status', ['paid', 'partially_refunded'])
    if (count) {
      if (!confirm(`Cancel this plan? ${count} paid ${count === 1 ? 'order' : 'orders'} will be refunded in full, service fees included.`)) return
      const { error } = await supabase.rpc('cancel_event_with_refunds', { p_event: e.id })
      if (error) return toast(errMsg(error))
      const r = await processApprovedForEvent(e.id)
      toast(`Plan cancelled. ${r.done} refunded${r.manual ? `, ${r.manual} being completed by VYBE staff` : ''}${r.failed ? `, ${r.failed} will retry` : ''}.`); ev.reload(); return
    }
    if (!confirm('Cancel this plan? Attendees will be told it was cancelled.')) return
    const { error } = await supabase.from('events').update({ status: 'cancelled' }).eq('id', e.id)
    if (error) toast(errMsg(error)); else ev.reload()
  }
  const share = async () => {
    const url = `${PUBLIC_ORIGIN}/app/plans/${e.id}`
    if (navigator.share) { try { await navigator.share({ url, title: e.title }) } catch { /* dismissed */ } } else { await navigator.clipboard.writeText(url); toast('Link copied') }
  }
  const del = async () => { if (confirm('Delete this plan permanently?')) { const { error } = await supabase.from('events').delete().eq('id', e.id); if (error) toast(errMsg(error)); else nav('/app/plans', { replace: true }) } }
  const consoleOn = canManage && !preview
  const toTickets = () => {
    if (consoleOn) { setTab('tickets'); document.getElementById('ec-h')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return }
    const el = document.getElementById('tickets-anchor'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else if (e.ticket_url) window.open(e.ticket_url, '_blank', 'noopener,noreferrer') }

  return (
    <>
      <header className={`ev-hero${cover || video ? ' has-media' : ''}`}>
        <div className="ev-hero-media" aria-hidden>
          {cover && <img src={cover} alt="" decoding="async" />}
          {video && !calm && <video src={video} poster={cover ?? undefined} autoPlay muted loop playsInline preload="auto" />}
          {!cover && !video && <span className="ev-hero-mark">{e.title.charAt(0).toUpperCase()}</span>}
        </div>
        <div className="ev-top">
          <button className="icon-btn" aria-label="Back" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app/discover'))}><ArrowLeft size={22} /></button>
          <span className="grow" />
          {canManage && <button className="icon-btn" aria-label="Change the cover photo and background video" onClick={() => setLook(true)}><ImagePlus size={20} /></button>}
          <button className="icon-btn" aria-label="Share" onClick={() => void share()}><Share2 size={20} /></button>
        </div>
        {canManage && !cover && !video && <button className="ev-addlook" onClick={() => setLook(true)}><ImagePlus size={18} aria-hidden /> Add a cover photo or video</button>}
        <div className="ev-hero-copy">
          <span className="ev-eyebrow">{eyebrow}</span>
          <h1>{e.title}</h1>
          <p className="ev-hero-meta">{fullDate(e.starts_at, e.timezone)}{where ? <><span aria-hidden> · </span>{where}</> : ''}</p>
          {goingCount + interestedCount > 0 && (
            <button className="ev-going" onClick={() => setWho(true)} aria-haspopup="dialog" aria-label={`${goingCount} going${interestedCount ? `, ${interestedCount} interested` : ''}. See who’s going`}>
              <UsersRound size={16} aria-hidden /> <b>{goingCount}</b> going{interestedCount ? <><span aria-hidden> · </span><b>{interestedCount}</b> interested</> : null}
            </button>
          )}
          {e.material_change_at && e.material_change_note && !cancelled && <p className="notice" role="status" style={{ marginBottom: 12 }}><b>Changed {new Date(e.material_change_at).toLocaleDateString()}:</b> {e.material_change_note} If you bought before this, you can get your money back from My tickets.</p>}
      {e.status === 'postponed' && <p className="notice" role="status" style={{ marginBottom: 12 }}><b>Postponed.</b> The organiser will set a new date; tickets stay valid for it and holders are told when it is set.</p>}
      {!cancelled && !isDraft && <TicketConflicts eventId={e.id} />}
      {consoleOn ? (
            <div className="ev-hero-actions">
              <button className="btn" onClick={toTickets}><Ticket size={18} aria-hidden /> Tickets</button>
              <button className="btn" onClick={() => void share()}><Share2 size={18} aria-hidden /> Share</button>
            </div>
          ) : (
            <div className="ev-hero-actions">
              <button className="btn" onClick={toTickets}><Ticket size={18} aria-hidden /> {e.price_cents === 0 || (!e.ticket_url && e.price_cents == null) ? 'Details' : 'Tickets'}</button>
              <button className="btn" aria-pressed={Boolean(sc?.saved)} disabled={busy || !sc} onClick={toggleSave}>{sc?.saved ? <><BookmarkCheck size={18} aria-hidden /> Saved</> : <><Bookmark size={18} aria-hidden /> Save</>}</button>
            </div>
          )}
        </div>
      </header>

      {isDraft && !consoleOn && <div className="notice" role="status" style={{ marginBottom: 12 }}><b>Draft.</b> Only you and your organisation’s editors can see this. {canManage && <button className="btn sm primary" style={{ marginLeft: 8 }} disabled={busy} onClick={publish}>Publish</button>}</div>}
      {canManage && preview && <div className="ec-preview" role="status"><Eye size={18} aria-hidden /><span className="grow">You’re seeing the page as guests do.</span><button className="btn sm primary" onClick={() => setPreview(false)}>Back to the console</button></div>}
      {cancelled && <p className="notice err" role="status" style={{ marginBottom: 12 }}>This plan has been cancelled.</p>}
      {e.source === 'external' && e.source_url && <p className="notice" style={{ marginBottom: 12 }}>Listed by {e.source_name ?? 'an external provider'} and not independently verified by VYBE. <a href={e.source_url} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline' }}>View original listing</a></p>}

      {consoleOn ? (
        <EventConsole e={e} isHost={isHost} going={goingCount} interested={interestedCount} busy={busy} tab={tab} setTab={setTab}
          act={{ look: () => setLook(true), edit: () => setEditing(true), invite: () => setInviting(true), who: () => setWho(true), share: () => void share(),
            preview: () => { setPreview(true); window.scrollTo({ top: 0 }) }, publish, cancel: () => void cancelPlan(), del: () => void del() }} />
      ) : <>
      <section className="guide" aria-label="Event guide">
        <div className="guide-row">
          <div className="grow"><span className="t-meta">{dayOfWeek(e.starts_at, e.timezone)}</span><b>{fullDate(e.starts_at, e.timezone)} · Starts at {startTime(e.starts_at, e.timezone)}</b></div>
          <button className="guide-act" aria-label="Add to calendar" onClick={() => downloadIcs({ ...e, venue: e.venue, address: e.address, city: e.city, online_url: attending ? e.online_url : null })}><CalendarPlus size={24} aria-hidden /></button>
        </div>
        {format !== 'online' && (e.venue || e.address || e.location || e.lat != null) && (
          <div className="guide-row">
            <div className="grow"><span className="t-meta">{e.city || 'Location'}</span><b>{[e.venue, e.address].filter(Boolean).join(', ') || e.location}</b></div>
            {dirs && <a className="guide-act" href={dirs} target="_blank" rel="noopener noreferrer" aria-label="Open directions in Google Maps"><MapPin size={24} aria-hidden /></a>}
          </div>
        )}
        {format !== 'in_person' && (
          <div className="guide-row">
            <div className="grow"><span className="t-meta">{format === 'hybrid' ? 'Also online' : 'Online event'}</span>
              {isVybeStream(e.online_url, e.id) ? <><b>Streamed on VYBE</b>{canManage
                ? <button type="button" className="linklike" style={{ color: 'var(--brand)', fontWeight: 600 }} onClick={() => { setTab('broadcast'); setTimeout(() => document.getElementById('ec-panel')?.scrollIntoView({ block: 'start' }), 60) }}>Set up your stream</button>
                : <span className="t-meta">Watch from this page, in the Broadcast section, once it’s set up.</span>}</>
              : e.online_url && attending ? <b><a href={e.online_url} target="_blank" rel="noopener noreferrer nofollow ugc" style={{ color: 'var(--brand)' }}>Join online <ExternalLink size={14} aria-hidden /></a></b> : <b>Link shared with people who are going</b>}
            </div>
            <span className="guide-act" aria-hidden><Globe size={24} /></span>
          </div>
        )}
        <div className="guide-row">
          <div className="grow"><span className="t-meta">Price</span><b>{formatPrice(e.price_cents, e.currency)}</b>{e.ticket_url && <span className="t-meta">Tickets are sold by an external provider; VYBE does not process this payment. <a href={e.ticket_url} target="_blank" rel="noopener noreferrer nofollow ugc" style={{ color: 'var(--brand)', fontWeight: 600 }}>Open the ticket page <ExternalLink size={12} aria-hidden /></a></span>}</div>
        </div>
      </section>

      <HostCard host={{ id: e.host, username: e.profiles.username, display_name: e.profiles.display_name, avatar_path: e.profiles.avatar_path }} isHost={isHost}
        following={Boolean(hostFollow.data)} onFollow={() => hostFollow.reload()} salesApproved={e.sales_review === 'approved'}
        org={org.data} orgFollowing={Boolean(orgFollow.data)} onOrgFollow={() => orgFollow.reload()} />

      {e.description && <p style={{ whiteSpace: 'pre-wrap', marginBottom: 16 }}>{e.description}</p>}
      {!isDraft && <PlanPulse eventId={e.id} reloadKey={mineStatus} />}
      <WhereCard e={e} />
      {!isDraft && !cancelled && format !== 'online' && <CircleCard eventId={e.id} reloadKey={mineStatus} />}
      <LineupSection eventId={e.id} manage={false} />
      {!isDraft && <Suspense fallback={null}><BroadcastCard eventId={e.id} reloadKey={mineStatus} /></Suspense>}
      <LiveCard eventId={e.id} />
      {/* The guest view: organisers previewing see exactly what guests see (their tools live in the console). */}
      <div id="tickets-anchor">{!cancelled && !isDraft && <TicketsSection e={e} manage={false} />}</div>
      {!isDraft && <ReviewsSection eventId={e.id} manage={false} />}
      {!isDraft && <ComplaintsSection eventId={e.id} manage={false} holder={!canManage && Boolean(holder.data)} />}

      {!cancelled && !isDraft && !isHost && (
        <RsvpPanel status={mineStatus} visibility={mineVis} startsAt={e.starts_at} going={goingCount} interested={interestedCount} people={sc?.people ?? []}
          full={full} busy={busy} invited={mineStatus === 'invited'} onRsvp={rsvp} onVisibility={setVisibility} onWho={() => setWho(true)}
          onCalendar={() => downloadIcs({ ...e, venue: e.venue, address: e.address, city: e.city, online_url: attending ? e.online_url : null })} onShare={share} />
      )}
      <div className="ev-actions">
        <button className="btn sm" onClick={share}><Share2 size={16} aria-hidden /> Share link</button>
        <ShareToFeed e={e} />
        {!isDraft && <EventRecapLink eventId={e.id} canManage={false} />}
        {!canManage && <button className="btn ghost sm" onClick={() => setReporting(true)}>Report</button>}
      </div>

      {(cancelled || isDraft) && <section className="guide" aria-label="Who's going">
        <button className="guide-row ev-who" onClick={() => setWho(true)} aria-haspopup="dialog" aria-label={`See who’s going: ${goingCount} going${interestedCount ? `, ${interestedCount} interested` : ''}`}>
          <UsersRound size={22} aria-hidden />
          <div className="grow"><span className="t-meta">Who’s going</span><b>{goingCount} going{interestedCount ? ` · ${interestedCount} interested` : ''}</b></div>
          <span className="t-meta">See</span>
        </button>
      </section>}
      </>}
      {inviting && <InviteSheet eventId={e.id} already={new Set(rsvps.data?.map(r => r.user_id))} onClose={() => { setInviting(false); rsvps.reload() }} />}
      {reporting && <ReportSheet target={{ type: 'event', id: e.id }} onClose={() => setReporting(false)} />}
      {look && <EventMediaSheet eventId={e.id} cover={e.cover_path} video={e.hero_video_path ?? null} onSaved={ev.reload} onClose={() => setLook(false)} />}
      {who && <WhoSheet social={sc} going={goingCount} interested={interestedCount} fallback={rsvps.data ?? []} onClose={() => setWho(false)} />}
    </>
  )
}

/**
 * Who's going, on request: the count is public, the names follow each person's own choice (everyone, friends, or only them
 * and the host). The server only returns the people this viewer is allowed to see; the rest are counted, never named.
 */
function WhoSheet({ social, going, interested, fallback, onClose }: { social: Social | null | undefined; going: number; interested: number; fallback: Rsvp[]; onClose: () => void }) {
  const [tab, setTab] = useState<'going' | 'maybe'>('going')
  const people = social?.people ?? fallback.filter(r => r.status === 'going' || r.status === 'maybe').map(r => ({ id: r.user_id, username: r.profiles.username, display_name: r.profiles.display_name, avatar_path: r.profiles.avatar_path, status: r.status as 'going' | 'maybe', friend: false }))
  const shown = people.filter(p => p.status === tab).sort((a, b) => Number(b.friend) - Number(a.friend))
  const total = tab === 'going' ? going : interested
  const hidden = Math.max(0, total - shown.length)
  return (
    <Sheet title="Who’s going" onClose={onClose}>
      <div className="seg" role="tablist" aria-label="Attendance" style={{ marginBottom: 12 }}>
        <button role="tab" className="chip" aria-selected={tab === 'going'} aria-pressed={tab === 'going'} onClick={() => setTab('going')}>{going} going</button>
        <button role="tab" className="chip" aria-selected={tab === 'maybe'} aria-pressed={tab === 'maybe'} onClick={() => setTab('maybe')}>{interested} interested</button>
      </div>
      {shown.length > 0 && <div className="list" style={{ maxHeight: '55vh', overflow: 'auto' }}>{shown.map(p => (
        <Link key={p.id} to={`/app/u/${p.username}`} className="item row link" onClick={onClose}>
          <Avatar size="sm" path={p.avatar_path} name={p.display_name || p.username} />
          <span className="grow">{p.display_name || p.username}</span>{p.friend && <span className="t-meta">Friend</span>}
        </Link>))}</div>}
      <p className="t-meta" style={{ marginTop: shown.length ? 10 : 0 }}>
        {total === 0 ? (tab === 'going' ? 'No one yet. Be the first.' : 'No one has marked this as interested yet.')
          : hidden ? `${hidden} ${hidden === 1 ? 'person keeps' : 'people keep'} this private or share it only with their friends.` : 'Everyone here chose to show it.'}
      </p>
    </Sheet>
  )
}

function InviteSheet({ eventId, already, onClose }: { eventId: string; already: Set<string>; onClose: () => void }) {
  const { uid } = useAuth()
  const [sel, setSel] = useState<string[]>([])
  const [busy, submit] = useSubmit()
  const friends = useAsync(async () => {
    const ids = await friendIds(uid!)
    if (!ids.length) return [] as PublicProfile[]
    const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids)
    return (data ?? []) as PublicProfile[]
  }, [uid])
  const send = () => submit(async () => {
    const { error } = await supabase.from('event_rsvps').insert(sel.map(user_id => ({ event_id: eventId, user_id, status: 'invited' })))
    if (error) return toast(errMsg(error))
    toast(`Invited ${sel.length} ${sel.length === 1 ? 'friend' : 'friends'}`); onClose()
  })
  const options = (friends.data ?? []).filter(f => !already.has(f.id))
  return (
    <Sheet title="Invite friends" onClose={onClose}>
      {friends.loading ? <Spinner /> : options.length === 0 ? <p className="t-support">No friends left to invite.</p> : (
        <div className="list" style={{ maxHeight: '50vh', overflow: 'auto' }}>{options.map(f => (
          <label key={f.id} className="item row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={sel.includes(f.id)} onChange={() => setSel(c => c.includes(f.id) ? c.filter(x => x !== f.id) : [...c, f.id])} />
            <Avatar size="sm" path={f.avatar_path} name={f.display_name || f.username} /><span>{f.display_name || f.username}</span>
          </label>))}</div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 16 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !sel.length} onClick={send}>Send invites</button></div>
    </Sheet>
  )
}
