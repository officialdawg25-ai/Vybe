import { bearer, json, preflight, service, whoami, type Deps } from '../http.ts'
import { parseServiceAccount, sendToToken, type PushMessage } from '../fcm.ts'

/**
 * Android push for VYBE notifications (migration 63). pg_cron calls this every minute while push_outbox has rows; it
 * claims a batch with the push worker key, writes a short message (who + what, never message text or chat content),
 * sends it to each of the person's phones and reports the result, switching off tokens FCM says are gone.
 */
export interface Outgoing { id: number; type: string; entity_type: string | null; entity_id: string | null; actor: string | null; tokens: string[]; private_tokens?: string[] }

const clip = (s: string, n: number) => { const t = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t }

const TEXT: Record<string, (who: string) => string> = {
  friend_request: w => `${w} sent you a friend request`, friend_accepted: w => `${w} accepted your friend request`,
  reaction: w => `${w} reacted to your post`, comment: w => `${w} commented on your post`, comment_reply: w => `${w} replied to your comment`, comment_mention: w => `${w} mentioned you in a comment`,
  discussion_invite: w => `${w} invited you into a conversation`, post_tag: w => `${w} tagged you in a post`,
  memory_reaction: w => `${w} reacted to your memory`, memory_reply: w => `${w} replied to your memory`,
  event_invite: w => `${w} invited you to an event`, rsvp: w => `${w} is going to your event`, new_event: w => `${w} posted a new event`,
  event_update: () => 'An event you are going to was updated', event_cancelled: () => 'An event you are going to was cancelled',
  live_started: w => `${w} is live now`, live_trending: w => `${w}’s live is taking off. Jump in`, capsule_opened: () => 'Your time capsule just opened', community_join: w => `${w} joined your community`, community_invite: w => `${w} invited you to a community`,
  community_request: w => `${w} asked to join your community`, community_approved: () => 'You are in: your request to join was approved',
  community_role: () => 'Your role in a community changed', community_announcement: w => `New announcement from ${w}`,
  ticket_order: () => 'Your ticket order was updated', refund_update: () => 'Your refund was updated', payout_update: () => 'Your payout was updated',
  sales_review: () => 'Your event ticket sales were reviewed', event_feedback: () => 'How was the event? Leave feedback',
  opportunity_application: w => `${w} applied to your opportunity`, application_update: () => 'Your application was updated',
  booking_request: w => `${w} sent you a booking request`, booking_update: () => 'Your booking was updated',
  split_invite: w => `${w} invited you to a release split`, split_response: w => `${w} answered your split invite`,
  release_published: w => `${w} released new music`, credit_confirmed: w => `${w} confirmed your credit`,
  stage_pass: w => `${w} got a Stage pass`, stage_update: () => 'Stage update', org_member: () => 'You were added to an organisation',
  org_order: () => 'Your organisation has a new order', org_enquiry: w => `${w} sent your organisation an enquiry`, shop_update: () => 'Your shop order was updated', enquiry_reply: () => 'Your enquiry has a reply',
  org_rsvp: w => `${w} is going to your organisation's event`, org_follow: w => `${w} followed your organisation`,
  recap_invite: w => `${w} invited you to a recap`, recap_request: w => `${w} asked to join your recap`, recap_joined: w => `${w} joined your recap`,
  recap_activity: w => `${w} added to a recap`, recap_published: w => `${w} published a recap`,
  verified: () => 'Your account is verified', security: () => 'Security alert on your VYBE account',
  circle_invite: w => `${w} invited you to their trusted circle`, circle_accepted: w => `${w} joined your trusted circle`,
  location_shared: w => `${w} is sharing their location with you`,
  broadcast_live: () => 'An event you have a ticket for is broadcasting live now',
  broadcast_budget: () => 'Your free broadcast viewing is nearly used up this month',
  broadcast_budget_platform: () => 'Free broadcast viewing across VYBE is nearly used up this month',
  admin_alert: () => 'VYBE Administration: an alert needs you', support_reply: () => 'VYBE support answered you', announcement: () => 'News from VYBE',
  message: w => `${w} sent you a message`,
}

/** Where a tap opens. */
function routeFor(o: Outgoing) {
  if (o.type === 'message' && o.entity_id && /^[0-9a-f-]{36}$/i.test(o.entity_id)) return `/app/messages/${o.entity_id}`
  return '/app/notifications'
}

/** What a signed-out phone sees: no names, nothing about the content. */
function privateLine(type: string) {
  if (type === 'message') return 'You have a new message on VYBE. Sign in to read it.'
  if (type === 'live_started') return 'Someone you follow is live on VYBE now.'
  if (type === 'live_trending') return 'A live you follow is popular right now.'
  if (type === 'capsule_opened') return 'A time capsule you sealed has opened.'
  if (type === 'location_shared') return 'Someone in your trusted circle shared their location with you.'
  if (type === 'broadcast_live') return 'An event broadcast you can watch is live on VYBE now.'
  return 'You have new activity on VYBE. Sign in to see it.'
}

/** The words on the phone. Unknown types get a neutral line instead of being dropped. */
export function compose(o: Outgoing, signedOut = false): PushMessage {
  if (signedOut) return { title: 'VYBE', body: privateLine(o.type), route: routeFor(o) }
  const who = clip(o.actor || 'Someone', 40)
  const line = (TEXT[o.type] ?? (() => 'You have a new notification'))(who)
  return { title: 'VYBE', body: clip(line, 120), route: routeFor(o) }
}

export interface PushDeps extends Deps {}
const LIMIT = 50

/** One test per person a minute (per running instance; a test only ever reaches the caller's own phones). */
const lastTest = new Map<string, number>()
const TEST_GAP_MS = 60_000

/**
 * "Send a test notification" in Settings: the signed-in member asks for one push to their own active phones and gets the
 * exact outcome back (how many phones, how many Firebase accepted, Firebase's error codes). Never a token or a key.
 */
async function handleTest(req: Request, deps: PushDeps): Promise<Response> {
  const me = await whoami(deps, req)
  if (!me) return json({ error: 'Sign in first.' }, 401)
  const sa = parseServiceAccount(deps.env.FCM_SERVICE_ACCOUNT_JSON)
  if (!sa) return json({ error: 'Push is not set up on VYBE’s server yet.', code: 'NOT_CONFIGURED' }, 503)
  const now = deps.now?.() ?? Date.now()
  if (now - (lastTest.get(me.id) ?? 0) < TEST_GAP_MS) return json({ error: 'Wait a minute before sending another test.', code: 'TOO_SOON' }, 429)
  lastTest.set(me.id, now)
  const svc = service(deps)
  const r = await svc.rest(`/rest/v1/push_devices?select=token&user_id=eq.${encodeURIComponent(me.id)}&disabled_at=is.null&signed_out_at=is.null&limit=10`)
  if (!r.ok) return json({ error: 'Couldn’t read your phones. Try again.', code: 'DB' }, 502)
  const tokens = [...new Set(((await r.json().catch(() => [])) as { token: string }[]).map(d => d.token))]
  if (!tokens.length) return json({ phones: 0, sent: 0, codes: [] })
  const m: PushMessage = { title: 'VYBE', body: 'Test notification: push works on this phone.', route: '/app/notifications' }
  const projectId = deps.env.FCM_PROJECT_ID || sa.project_id, dead: string[] = [], codes: string[] = []
  let sent = 0
  for (const t of tokens) {
    try {
      const x = await sendToToken(sa, projectId, t, m, deps)
      if (x.result === 'sent') sent++; else if (x.result === 'dead') dead.push(t)
      if (x.code) codes.push(x.code)
    } catch (e) { codes.push(clip(String((e as Error)?.message ?? e), 120)) }
  }
  if (dead.length) await svc.rest(`/rest/v1/push_devices?token=in.${encodeURIComponent(`(${dead.map(t => `"${t.replace(/"/g, '')}"`).join(',')})`)}&user_id=eq.${encodeURIComponent(me.id)}`,
    { method: 'PATCH', body: JSON.stringify({ disabled_at: new Date(now).toISOString() }), headers: { prefer: 'return=minimal' } }).catch(() => null)
  return json({ phones: tokens.length, sent, removed: dead.length, codes: [...new Set(codes)] })
}

export async function handlePushSend(req: Request, deps: PushDeps): Promise<Response> {
  const pre = preflight(req); if (pre) return pre
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const raw = await req.clone().text().catch(() => '')
  if (/"test"\s*:\s*true/.test(raw)) return handleTest(req, deps)
  const key = bearer(req)
  if (key.length < 32) return json({ error: 'forbidden' }, 403)
  const sa = parseServiceAccount(deps.env.FCM_SERVICE_ACCOUNT_JSON)
  if (!sa) return json({ error: 'Push is not configured: FCM_SERVICE_ACCOUNT_JSON is missing or not a service-account key' }, 503)
  const projectId = deps.env.FCM_PROJECT_ID || sa.project_id
  const svc = service(deps)
  let sent = 0, skipped = 0, retry = 0, failed = 0, claimed = 0
  // Called the moment rows are queued (migration 64) and every minute as a backstop: keep claiming until the queue is
  // empty, for at most 10 batches per call.
  for (let round = 0; round < 10; round++) {
  const claim = await svc.rpc('push_worker_claim', { p_key: key, p_limit: LIMIT })
  if (claim.status === 401 || claim.status === 403) return json({ error: 'forbidden' }, 403)
  if (!claim.ok) { if (round === 0) return json({ error: 'claim failed' }, 502); break }
  const batch = ((await claim.json().catch(() => [])) ?? []) as Outgoing[]
  claimed += batch.length
  for (const o of batch) {
    const done = (p_status: string, p_error: string | null = null, dead: string[] = []) =>
      svc.rpc('push_worker_done', { p_key: key, p_id: o.id, p_status, p_error, p_dead_tokens: dead })
    const tokens = [...new Set(o.tokens ?? [])]
    const hidden = [...new Set(o.private_tokens ?? [])].filter(t => !tokens.includes(t))
    const all = [...tokens, ...hidden]
    if (!all.length) { skipped++; await done('skipped', 'no active device'); continue }
    const full = compose(o), quiet = compose(o, true), dead: string[] = [], codes: string[] = []
    let ok = 0, again = 0
    for (const t of all) {
      try {
        const r = await sendToToken(sa, projectId, t, tokens.includes(t) ? full : quiet, deps)
        if (r.result === 'sent') ok++; else if (r.result === 'dead') dead.push(t); else if (r.result === 'retry') again++
        if (r.code) codes.push(r.code)
      } catch (e) { again++; codes.push(clip(String((e as Error)?.message ?? e), 120)) }   // never includes the key or tokens
    }
    const err = codes.length ? [...new Set(codes)].join(', ') : null
    if (ok) { sent++; await done('sent', err, dead) }
    else if (again) { retry++; await done('pending', err, dead) }                // up to 5 attempts
    else { failed++; await done(dead.length === all.length ? 'skipped' : 'failed', err, dead) }
  }
  if (batch.length < LIMIT) break
  }
  return json({ claimed, sent, skipped, retry, failed })
}
