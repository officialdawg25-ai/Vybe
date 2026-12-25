/** Every switch in feature_switches, grouped for the control centre. `hide` = links and pages that go when it is off.
 *  The database is what enforces a switch; this only decides what people are shown. Imported by lazy screens only. */
export interface Feature { key: string; name: string; off: string; area: Area; regulated?: boolean; hide?: string[] }
export type Area = 'social' | 'chat' | 'live' | 'money' | 'work' | 'identity' | 'safety'

export const AREAS: { id: Area; name: string; hint: string }[] = [
  { id: 'social', name: 'Posts & social', hint: 'Posting, reels, comments, memories' },
  { id: 'chat', name: 'Chat & calls', hint: 'Messages, groups, calls' },
  { id: 'live', name: 'Live & music', hint: 'Live, STAGE, releases' },
  { id: 'money', name: 'Money', hint: 'Sales, payments, payouts' },
  { id: 'work', name: 'Plans & work', hint: 'Events, opportunities, organisations' },
  { id: 'identity', name: 'Identity & smart tools', hint: 'Verification, Passport, AI, search' },
  { id: 'safety', name: 'Safety', hint: 'Automatic action on accounts' },
]

const f = (area: Area, key: string, name: string, off: string, hide?: string[], regulated?: boolean): Feature => ({ area, key, name, off, hide, regulated })
const money = (key: string, name: string, off: string, hide?: string[]) => f('money', key, name, off, hide, true)

export const FEATURES: Feature[] = [
  f('social', 'posting', 'New posts', 'Nobody can publish a new post.'),
  f('social', 'reels', 'Reels', 'No new reels, and the Reels screen (STAGE included) is closed.', ['/app/reels', '/app/videos']),
  f('social', 'comments', 'Comments', 'No new comments.'),
  f('social', 'memories', 'Memories', 'No new Memories, and the Memories screens are closed.', ['/app/memories']),
  f('social', 'recaps', 'Recaps', 'No new Recaps, and the Recaps screens are closed.', ['/app/recaps']),
  f('social', 'friend_requests', 'Friend requests', 'No new friend requests.'),
  f('social', 'communities', 'Communities', 'No creating or joining, and Communities is closed.', ['/app/communities']),
  f('chat', 'messaging', 'Messages', 'No messages can be sent, and Messages is closed.', ['/app/messages']),
  f('chat', 'group_chats', 'New group chats', 'No new groups. Existing groups keep working.'),
  f('chat', 'calls', 'Voice & video calls', 'No new calls.'),
  f('chat', 'group_calls', 'Group calls', 'No calls in group chats.'),
  f('chat', 'chat_actions', 'Actions in chat', 'No sharing plans or booking requests from a chat.'),
  f('live', 'live', 'Live on Home', 'Nobody can go live on Home.', ['/app/live']),
  f('live', 'stage_live', 'STAGE', 'Nobody can go live on STAGE.'),
  f('live', 'music', 'Music releases', 'No new releases, and the music screens are closed.', ['/app/music']),
  money('ticket_sales', 'Tickets', 'No tickets can be bought or claimed.'),
  money('paid_stage', 'Paid STAGE passes', 'No passes can be bought.'),
  money('shop', 'Organisation shop', 'No shop orders.'),
  money('creator_bookings', 'Creator bookings', 'No new bookings of creators.', ['/app/book/']),
  money('artist_bookings', 'Artist bookings', 'No new artist bookings.', ['/app/book-artist']),
  money('group_bookings', 'Split payments', 'Friends cannot be invited to pay a share.'),
  money('paid_plans', 'Subscriptions', 'No paid plans can be bought.'),
  money('paid_badges', 'Paid verification', 'No badges can be bought.'),
  money('boost', 'Paid promotion', 'Posts cannot be boosted.', ['/app/boost']),
  money('promoters', 'Promoter commissions', 'No new commission links.'),
  money('payouts', 'Payout accounts', 'Nobody can add bank details for payouts.'),
  f('work', 'events', 'Plans & events', 'No new plans or events. Existing ones stay.'),
  f('work', 'plans_pulse', 'Planning together', 'No votes, tasks or cost notes on plans.'),
  f('work', 'opportunities', 'Opportunities', 'No new posts or applications.', ['/app/discover/opportunities']),
  f('work', 'opportunity_booking', 'Book from an opportunity', 'Applicants cannot be booked from an opportunity.'),
  f('work', 'availability', 'Booking hours', 'Creators cannot set weekly hours.'),
  f('work', 'new_organisations', 'New organisations', 'No new organisations can be created.'),
  f('identity', 'verification_centre', 'Verification requests', 'No new requests.'),
  f('identity', 'trust_passport', 'Passport sharing', 'Credentials cannot be shared.'),
  f('identity', 'participation', 'Participation facts', 'Not shown on Passport.'),
  f('identity', 'identity_world', 'Personal World', 'Hidden from profiles.'),
  f('identity', 'ai_tools', 'AI tools', 'No AI writing or assistant requests.'),
  f('identity', 'unified_search', 'Search everything', 'Search stops looking across every area at once.'),
  f('identity', 'vybe_next', 'VYBE Next', 'No “worth doing next” suggestions.'),
  f('identity', 'my_pulse', 'My Pulse', 'No summary of what needs you.'),
  f('identity', 'intents', 'Looking for', 'No private match alerts.'),
  f('identity', 'action_graph', 'Linked actions', 'Plans, bookings and chats are not linked.'),
  f('safety', 'auto_suspend', 'Suspend accounts automatically', 'Flagged content is still removed at once and a critical case opened, but a person decides about the account.'),
]
