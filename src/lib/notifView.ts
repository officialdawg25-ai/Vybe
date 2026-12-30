import { AtSign, Bell, Briefcase, CalendarDays, Clapperboard, Heart, Hourglass, MessageCircle, Music, Radio, ShieldCheck, Sparkles, Ticket, UserPlus, Users, Wallet, type LucideIcon } from 'lucide-react'

/** How a notification looks and where it leads: wording, the call to action, its filter and its badge. */
export interface Note { type: string; entity_type: string | null; entity_id: string | null; actor: { username: string } | null }

export type Filter = 'all' | 'unread' | 'people' | 'events' | 'vybe'
export const FILTERS: [Filter, string][] = [['all', 'All'], ['unread', 'New'], ['people', 'People'], ['events', 'Events & tickets'], ['vybe', 'From VYBE']]

export const TEXT: Record<string, string> = {
  friend_request: 'sent you a friend request',
  friend_accepted: 'accepted your friend request',
  reaction: 'liked your post',
  comment: 'commented on your post',
  comment_reply: 'replied to your comment',
  comment_mention: 'mentioned you in a comment',
  post_tag: 'tagged you in a post',
  memory_reaction: 'reacted to your memory',
  memory_reply: 'replied to your memory',
  event_invite: 'invited you to a plan',
  rsvp: 'is going to your plan',
  community_join: 'wants to join or joined your community',
  community_invite: 'invited you to a community',
  community_request: 'asked to join your community',
  community_approved: 'approved your request to join a community',
  community_role: 'changed your role in a community',
  community_announcement: 'posted a community announcement',
  new_event: 'published a new event you may like',
  event_update: 'changed the details of an event you’re going to',
  event_cancelled: 'cancelled an event you were going to',
  live_started: 'is live now',
  circle_invite: 'invited you to their trusted circle', circle_accepted: 'joined your trusted circle', location_shared: 'is sharing their location with you', broadcast_live: 'is broadcasting their event live now',
  broadcast_budget: 'says your free broadcast viewing is nearly or fully used this month', broadcast_budget_platform: 'says free broadcast viewing is nearly or fully used across VYBE this month',
  live_trending: 'is live and it’s taking off. People are joining',
  org_member: 'joined your organisation’s team',
  org_order: 'placed an order', org_enquiry: 'sent an enquiry', shop_update: 'updated your shop order', enquiry_reply: 'replied to your enquiry',
  ticket_order: 'updated your ticket order',
  refund_update: 'updated a refund on your order',
  sales_review: 'reviewed ticket sales for your event',
  payout_update: 'updated your payout',
  org_rsvp: 'is going to your organisation’s event',
  org_follow: 'followed your organisation’s page',
  opportunity_application: 'applied to your opportunity',
  application_update: 'updated your application',
  credit_confirmed: 'confirmed your career credit',
  recommendation_request: 'asked you to recommend their work',
  recommendation_received: 'wrote you a recommendation',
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

/** Notifications that come from VYBE itself carry the VYBE V and a named sender, never a member's picture. */
export function systemText(n: Note): { title: string; text: string } | null {
  const t = (title: string, text: string) => ({ title, text })
  switch (n.type) {
    case 'security': return t('Security alert', 'Your chat keys or recovery settings changed. If this wasn’t you, review it and cancel any recovery.')
    case 'moderation': return t('VYBE Safety', `A decision was made about ${n.entity_type === 'comment' ? 'one of your comments' : 'one of your posts'}. You can see why and appeal.`)
    case 'admin_alert': return t('VYBE Administration', 'An alert needs you.')
    case 'support_reply': return t('VYBE support', 'The team answered your request.')
    case 'announcement': return t('VYBE', 'There is news from VYBE.')
    case 'account_status': return t('VYBE Safety', 'There is a change to your account status.')
    case 'appeal_update': return t('VYBE Safety', 'Your appeal was reviewed.')
    case 'ticket_order': return t('VYBE Tickets', 'Your order was updated: your tickets, or what happened to the payment.')
    case 'refund_update': return t('VYBE Tickets', 'There is news about a refund on your order.')
    case 'sales_review': return t('VYBE Tickets', 'VYBE reviewed ticket sales for your event.')
    case 'payout_update': return t('VYBE Tickets', 'There is news about your payout.')
    case 'event_feedback': return t('VYBE Tickets', 'There is news about a complaint for an event.')
    case 'artist_booking_update': return t('VYBE Bookings', 'There is news about a booking.')
    case 'artist_booking_payment': return t('VYBE Bookings', 'A booking payment changed. See what is due or held.')
    case 'artist_booking_dispute': return t('VYBE Bookings', 'There is news about a booking dispute.')
    case 'identity_claim': return t('VYBE Bookings', 'VYBE reviewed your name claim.')
    case 'sponsorship': return t('VYBE', 'There is news about your boosted post.')
    case 'campaign': return t('VYBE', 'One of your organisation’s campaigns was reviewed.')
    case 'verified': return t('VYBE', 'Your verification is active.')
    case 'verification_update': return t('VYBE Trust', 'There is news about your verification.')
    case 'capsule_opened': return t('Time capsule', 'One you sealed has opened. Read what you wrote.')
    case 'broadcast_budget': return t('VYBE Broadcasts', 'You’ve used 80% or more of this month’s free viewing. Paid tickets are never limited.')
    case 'broadcast_budget_platform': return t('VYBE Broadcasts', 'Free viewing across VYBE is at 80% or more of this month’s limit.')
  }
  if (n.actor) return null
  switch (n.type) {
    case 'post_milestone': return t('Goal reached', 'Your post reached its goal.')
    case 'event_update': return t('VYBE Tickets', 'An event you have tickets for changed. See what changed and your refund options.')
    case 'booking_update': return t('VYBE CONNECT', 'There is news about a booking.')
    case 'stage_pass': return t('VYBE STAGE', 'Your pass is confirmed.')
    case 'stage_update': return t('VYBE STAGE', 'There is news about a stage pass.')
  }
  return t('VYBE', TEXT[n.type] ? `Someone ${TEXT[n.type]}.` : 'There is an update for you.')
}

export function href(n: Note & { actor: { username: string } | null }, actor?: { username: string } | null) {
  if (n.type === 'security') return '/app/settings/chat-security'
  if (n.type === 'moderation' || n.type === 'account_status' || n.type === 'appeal_update') return '/app/settings#account-status'
  if (n.type === 'campaign') return '/org'
  if (n.type === 'admin_alert') return '/admin/engineering?tab=alerts'
  if (n.type === 'support_reply') return '/download?requests=1'
  if (n.type === 'announcement') return '/app/notifications'
  if (n.type === 'broadcast_budget_platform') return '/admin'
  if (n.type === 'sponsorship') return '/app/boost'
  if (n.type === 'opportunity_application') return n.entity_id ? `/app/discover/opportunities/${n.entity_id}` : '/app/discover/opportunities?tab=mine'
  if (n.type === 'application_update') return n.entity_id ? `/app/discover/opportunities/${n.entity_id}` : '/app/discover/opportunities?tab=applications'
  if (n.entity_type === 'opportunity' && n.entity_id) return `/app/discover/opportunities/${n.entity_id}`
  if (n.type === 'credit_confirmed' || n.type === 'recommendation_received') return '/app/hq?tab=career'
  if (n.type === 'recommendation_request') return n.actor ? `/app/u/${n.actor.username}?tab=work&recommend=1` : '/app/notifications'
  if (n.type === 'circle_invite' || n.type === 'circle_accepted' || n.type === 'location_shared') return '/app/find'
  if (n.type === 'verification_update') return '/app/profile/settings/trust'
  if ((n.type === 'plan_decision' || n.type === 'plan_task') && n.entity_id) return `/app/plans/${n.entity_id}#pulse`
  if (n.entity_type === 'experience') return `/app/recaps/${n.entity_id}${n.type === 'recap_activity' || n.type === 'recap_request' ? '?tab=studio' : ''}`
  if (n.entity_type === 'music_release') return `/app/music/r/${n.entity_id}`
  if (n.entity_type === 'booking') return `/app/bookings/${n.entity_id}`
  if (n.entity_type === 'stage') return `/app/stage/${n.entity_id}`
  if (n.entity_type === 'artist_booking') return `/app/artist-bookings/${n.entity_id}`
  if (n.type === 'identity_claim' || n.type === 'org_order' || n.type === 'org_enquiry') return '/org'
  if (n.type === 'shop_update' || n.type === 'enquiry_reply') return '/app/tickets#shop'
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

/** The words on the button: what the reader will be able to do there. */
export function cta(n: Note): string {
  const by: Record<string, string> = {
    admin_alert: 'See the alert', support_reply: 'Read the answer', security: 'Review security', moderation: 'See why or appeal', account_status: 'View account status', appeal_update: 'See the outcome',
    recommendation_request: 'Write it', recommendation_received: 'Review it',
    friend_accepted: 'View profile', reaction: 'View post', comment: 'Reply', comment_reply: 'Reply', comment_mention: 'Reply', post_tag: 'View post',
    event_invite: 'View plan', rsvp: 'See who’s going', new_event: 'Get tickets or RSVP', event_update: 'See what changed', event_cancelled: 'See details',
    live_started: 'Watch live', broadcast_live: 'Watch the broadcast', live_trending: 'Join the live', circle_invite: 'Answer', circle_accepted: 'See your circle', location_shared: 'See where they are', capsule_opened: 'Read it', ticket_order: 'View order', refund_update: 'Track refund', sales_review: 'See the decision', payout_update: 'View payout',
    community_join: 'Open community', community_invite: 'Open invitation', community_request: 'Review request', community_approved: 'Say hello', community_announcement: 'Read announcement',
    opportunity_application: 'Review application', application_update: 'Check status', booking_request: 'Respond', booking_update: 'View booking', artist_booking_update: 'Next step',
    artist_booking_payment: 'See payment', artist_booking_dispute: 'Read dispute', split_invite: 'Review offer', release_published: 'Listen',
    recap_invite: 'Open recap', recap_request: 'Review request', recap_activity: 'See new moments', recap_published: 'Watch recap',
    collab_invite: 'Review invite', plan_decision: 'Answer', plan_task: 'View your job', discussion_invite: 'Join in', stage_pass: 'Open stage', sponsorship: 'See results', campaign: 'Open campaigns', org_order: 'See order', org_enquiry: 'Reply', shop_update: 'Track order', enquiry_reply: 'Read reply',
  }
  return by[n.type] ?? 'Open'
}

export function kindOf(n: Note): { filter: 'people' | 'events' | 'vybe'; Icon: LucideIcon; tone: string } {
  const k = (filter: 'people' | 'events' | 'vybe', Icon: LucideIcon, tone: string) => ({ filter, Icon, tone })
  const t = n.type
  if (t === 'security' || t === 'moderation' || t === 'account_status' || t === 'appeal_update' || t === 'verification_update' || t === 'verified') return k('vybe', ShieldCheck, 'warn')
  if (t === 'admin_alert') return k('vybe', ShieldCheck, 'warn')
  if (t === 'support_reply' || t === 'announcement') return k('vybe', Sparkles, 'vybe')
  if (t === 'campaign' || t === 'sponsorship' || t === 'identity_claim') return k('vybe', Sparkles, 'vybe')
  if (t === 'payout_update') return k('events', Wallet, 'money')
  if (['ticket_order', 'refund_update', 'sales_review', 'event_feedback', 'stage_pass', 'stage_update', 'org_order', 'shop_update'].includes(t)) return k('events', Ticket, 'money')
  if (['event_invite', 'rsvp', 'new_event', 'event_update', 'event_cancelled', 'org_rsvp', 'plan_decision', 'plan_task'].includes(t)) return k('events', CalendarDays, 'event')
  if (t === 'live_started' || t === 'live_trending' || t === 'broadcast_live' || t.startsWith('broadcast_budget')) return k('events', Radio, 'live')
  if (t === 'capsule_opened') return k('vybe', Hourglass, 'vybe')
  if (t === 'circle_invite' || t === 'circle_accepted' || t === 'location_shared') return k('people', ShieldCheck, 'people')
  if (t === 'reaction' || t === 'memory_reaction' || t === 'post_ripple') return k('people', Heart, 'like')
  if (['comment', 'comment_reply', 'memory_reply', 'discussion_invite'].includes(t)) return k('people', MessageCircle, 'talk')
  if (t === 'comment_mention' || t === 'post_tag') return k('people', AtSign, 'talk')
  if (t === 'friend_request' || t === 'friend_accepted' || t === 'org_follow' || t === 'org_member') return k('people', UserPlus, 'people')
  if (t.startsWith('community_')) return k('people', Users, 'people')
  if (t.startsWith('recap_')) return k('people', Clapperboard, 'event')
  if (t === 'split_invite' || t === 'split_response' || t === 'release_published') return k('people', Music, 'money')
  if (t.includes('booking') || t.includes('application') || t === 'credit_confirmed') return k('events', Briefcase, 'money')
  return k('people', Bell, 'vybe')
}

/** Section heading for a date: Today, Yesterday, This week, Earlier. */
export function dayBucket(iso: string, now = Date.now()): string {
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const days = Math.round((day(now) - day(Date.parse(iso))) / 86400_000)
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : 'Earlier'
}
