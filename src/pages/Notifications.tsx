import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { Avatar, Empty, ErrorState, Spinner, toast, errMsg } from '../ui'
import { timeAgo } from '../lib/format'
import type { PublicProfile } from '../lib/types'
import { MyPulse } from '../components/MyPulse'
import { groupNotifications, whoDid } from '../lib/notifGroups'

interface N { id: string; type: string; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string; actor: PublicProfile | null }

const TEXT: Record<string, string> = {
  friend_request: 'sent you a friend request',
  friend_accepted: 'accepted your friend request',
  reaction: 'liked your post',
  comment: 'commented on your post',
  comment_reply: 'replied to your comment',
  comment_mention: 'mentioned you in a comment',
  event_invite: 'invited you to a plan',
  rsvp: "is going to your plan",
  community_join: 'wants to join or joined your community',
  new_event: 'published a new event you may like',
  event_update: 'changed the details of an event you’re going to',
  event_cancelled: 'cancelled an event you were going to',
  live_started: 'is live now',
  live_trending: 'is live and it’s taking off. People are joining',
  org_member: 'joined your organisation’s team',
  ticket_order: 'updated your ticket order',
  refund_update: 'updated a refund on your order',
  sales_review: 'reviewed ticket sales for your event',
  payout_update: 'updated your payout',
  org_rsvp: 'is going to your organisation’s event',
  org_follow: 'followed your organisation’s page',
  opportunity_application: 'applied to your opportunity',
  application_update: 'updated your application',
  credit_confirmed: 'confirmed your career credit',
  split_invite: 'offered you a royalty split on a release',
  split_response: 'responded to your royalty split',
  release_published: 'published a release you’re credited on',
  booking_request: 'sent you a booking request',
  booking_update: 'updated a booking',
  stage_pass: 'confirmed your stage pass',
  stage_update: 'updated a stage you have a pass for',
  recap_invite: 'invited you to a recap',
  recap_request: 'asked to join your recap',
  recap_joined: 'joined a recap',
  recap_activity: 'added photos and videos to your recap',
  recap_published: 'published a recap you are part of',
  post_ripple: 'rippled your post',
  post_update: 'posted an update to a story you follow',
  idea_chosen: 'chose your idea',
  post_outcome: 'chose an idea on a post you took part in',
  post_milestone: 'reached the goal on a post you follow',
  collab_invite: 'invited you to collaborate on a post',
  collab_accepted: 'is now collaborating on your post',
  plan_decision: 'asked the group something on a plan you’re part of',
  plan_task: 'gave you a job on a plan',
  discussion_invite: 'invited you into the conversation on a post',
  intent_match: 'posted something that matches what you’re looking for',
  booking_share: 'asked you to share a booking, or answered your request to share one',
}
function href(n: N, actor?: PublicProfile | null) {
  if (n.type === 'security') return '/app/settings/chat-security'
  if (n.type === 'moderation' || n.type === 'account_status' || n.type === 'appeal_update') return '/app/settings#account-status'
  if (n.type === 'campaign') return '/org'
  if (n.type === 'sponsorship') return '/app/boost'
  if (n.type === 'opportunity_application') return n.entity_id ? `/app/discover/opportunities/${n.entity_id}` : '/app/discover/opportunities?tab=mine'
  if (n.type === 'application_update') return n.entity_id ? `/app/discover/opportunities/${n.entity_id}` : '/app/discover/opportunities?tab=applications'
  if (n.entity_type === 'opportunity' && n.entity_id) return `/app/discover/opportunities/${n.entity_id}`
  if (n.type === 'credit_confirmed') return '/app/hq?tab=career'
  if (n.type === 'verification_update') return '/app/profile/settings/trust'
  if ((n.type === 'plan_decision' || n.type === 'plan_task') && n.entity_id) return `/app/plans/${n.entity_id}#pulse`
  if (n.entity_type === 'experience') return `/app/recaps/${n.entity_id}${n.type === 'recap_activity' || n.type === 'recap_request' ? '?tab=studio' : ''}`
  if (n.entity_type === 'music_release') return `/app/music/r/${n.entity_id}`
  if (n.entity_type === 'booking') return `/app/bookings/${n.entity_id}`
  if (n.entity_type === 'stage') return `/app/stage/${n.entity_id}`
  if (n.entity_type === 'artist_booking') return `/app/artist-bookings/${n.entity_id}`
  if (n.type === 'identity_claim') return '/org'
  if (n.entity_type === 'order') return `/app/orders/${n.entity_id}`
  if (n.type === 'payout_update') return '/app/earnings'
  if (n.type === 'org_member' || n.type === 'org_follow') return '/org'
  if (n.entity_type === 'post') return `/app/posts/${n.entity_id}`
  if (n.entity_type === 'live') return `/app/live/${n.entity_id}`
  if (n.entity_type === 'event') return `/app/plans/${n.entity_id}`
  if (n.entity_type === 'community') return `/app/communities/${n.entity_id}`
  if (n.type.startsWith('friend') && actor) return `/app/u/${actor.username}`
  return '/app'
}

// Opened time capsules are announced by a server sweep; looking at notifications also runs it for you (at most every
// 10 minutes), so the news never waits on the schedule.
let swept = 0
async function load(): Promise<N[]> {
  if (Date.now() - swept > 600e3) { swept = Date.now(); await Promise.resolve(supabase.rpc('my_capsule_sweep')).catch(() => null) }
  const { data, error } = await supabase.from('notifications').select('id,type,entity_type,entity_id,read_at,created_at,actor:actor_id(id,username,display_name,avatar_path)').neq('type', 'message').order('created_at', { ascending: false }).limit(50)
  if (error) throw error
  return (data ?? []) as unknown as N[]
}

export default function Notifications() {
  const { data, setData, loading, error, reload } = useAsync(load, [])
  useEffect(() => { document.title = 'Notifications · VYBE' }, [])
  // Live: new notifications appear at the top as they happen, without a spinner (the shell's realtime channel signals).
  useEffect(() => {
    let seq = 0
    const live = () => { const id = ++seq; load().then(d => { if (id === seq) setData(d) }, () => {}) }
    window.addEventListener('vybe:notifications-live', live)
    return () => window.removeEventListener('vybe:notifications-live', live)
  }, [setData])
  const notify = () => window.dispatchEvent(new Event('vybe:notifications'))
  const markAll = async () => {
    const { error } = await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null)
    if (error) return toast(errMsg(error))
    reload(); notify()
  }
  // Opening a group marks every notification in it as read.
  const open = async (list: N[]) => {
    const ids = list.filter(n => !n.read_at).map(n => n.id)
    if (ids.length) { await supabase.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids); notify() }
  }
  const unread = data?.some(n => !n.read_at)
  return (
    <>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h1 className="t-title">Notifications</h1>
        {unread && <button className="btn sm" onClick={markAll}>Mark all read</button>}
      </div>
      <MyPulse />
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={reload} /> : !data?.length ? <Empty title="You're all caught up">Likes, comments, invitations and friend requests will appear here.</Empty> : (
        <div className="list">
          {groupNotifications(data).map(g => { const n = g.items[0], many = g.items.length > 1; return (
            <Link key={g.key} to={href(n, n.actor)} onClick={() => open(g.items)} className="item row link" style={{ padding: '12px 8px', background: g.unread ? 'var(--brand-soft)' : undefined }}>
              {n.type === 'campaign' || n.type === 'sponsorship' || ['artist_booking_update', 'artist_booking_payment', 'artist_booking_dispute', 'identity_claim', 'moderation', 'account_status', 'appeal_update'].includes(n.type) || ['ticket_order', 'refund_update', 'sales_review', 'payout_update', 'event_feedback'].includes(n.type) || (n.type === 'event_update' && !n.actor) || (['booking_update', 'stage_pass', 'stage_update', 'post_milestone'].includes(n.type) && !n.actor) || n.type === 'capsule_opened' ? <Avatar path={null} name="VYBE" /> : <Avatar path={n.actor?.avatar_path} uid={n.actor?.id} name={n.actor?.display_name || n.actor?.username || '?'} />}
              <div className="grow">
                {n.type === 'moderation'
                  ? <p><b>VYBE Safety</b> — a decision was made about {n.entity_type === 'comment' ? 'one of your comments' : 'one of your posts'}. Tap to see why and, if you disagree, appeal.</p>
                  : n.type === 'account_status'
                  ? <p><b>VYBE Safety</b> — there is a change to your account status. Tap to see it.</p>
                  : n.type === 'appeal_update'
                  ? <p><b>VYBE Safety</b> — your appeal was reviewed. Tap to see the outcome.</p>
                  : n.type === 'post_milestone' && !n.actor
                  ? <p><b>Goal reached</b> — your post reached its goal. Tap to see it.</p>
                  : n.type === 'security'
                  ? <p><b>Security alert</b> — your chat keys or recovery settings changed. If this wasn’t you, tap to review and cancel any recovery.</p>
                  : ['ticket_order', 'refund_update', 'sales_review', 'payout_update'].includes(n.type)
                  ? <p><b>VYBE Tickets</b> — {{ ticket_order: 'your order was updated. Tap to see your tickets or what happened to the payment.', refund_update: 'there is news about a refund on your order.', sales_review: 'VYBE reviewed ticket sales for your event. Tap to see the decision.', payout_update: 'there is news about your payout. Tap to see it.' }[n.type as 'ticket_order']}</p>
                  : n.type === 'event_feedback'
                  ? <p><b>VYBE Tickets</b> — there is news about a complaint for an event. Tap to open it.</p>
                  : n.type === 'event_update' && !n.actor
                  ? <p><b>VYBE Tickets</b> — an event you have tickets for changed. Tap to see what changed and your refund options.</p>
                  : ['artist_booking_update', 'artist_booking_payment', 'artist_booking_dispute', 'identity_claim'].includes(n.type)
                  ? <p><b>VYBE Bookings</b> — {{ artist_booking_update: 'there is news about a booking. Tap to see the next step.', artist_booking_payment: 'a booking payment changed. Tap to see what is due or held.', artist_booking_dispute: 'there is news about a booking dispute. Tap to read it.', identity_claim: 'VYBE reviewed your name claim.' }[n.type]}</p>
                  : n.type === 'booking_update' && !n.actor
                  ? <p><b>VYBE CONNECT</b> — there is news about a booking. Tap to open it.</p>
                  : n.type === 'stage_pass' && !n.actor
                  ? <p><b>VYBE STAGE</b> — your pass is confirmed. Tap to open the stage.</p>
                  : n.type === 'stage_update' && !n.actor
                  ? <p><b>VYBE STAGE</b> — there is news about a stage pass. Tap to see it.</p>
                  : n.type === 'sponsorship'
                  ? <p><b>VYBE</b> — there is news about your boosted post. Tap to see its status and results.</p>
                  : n.type === 'verification_update'
                  ? <p><b>VYBE Trust</b> — there is news about your verification. Tap to see it.</p>
                  : n.type === 'capsule_opened'
                  ? <p><b>Time capsule</b> — one you sealed has opened. Tap to read what you wrote.</p>
                  : n.type === 'campaign'
                  ? <p><b>VYBE</b> reviewed one of your organisation’s campaigns. Open the organisation’s Campaigns tab to see the decision.</p>
                  : many
                  ? <p><b>{whoDid(g.actors.map(a => a.display_name || a.username))}</b> {TEXT[n.type] ?? 'did something'}</p>
                  : <p><b>{n.actor?.display_name || n.actor?.username || 'Someone'}</b> {TEXT[n.type] ?? 'did something'}</p>}
                <p className="t-meta">{timeAgo(n.created_at)}{many ? ` · ${g.items.length} notifications` : ''}{g.unread && ' · New'}</p>
              </div>
            </Link>
          ) })}
        </div>
      )}
    </>
  )
}
