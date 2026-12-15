/**
 * The organiser console's reading of an event (components/plans/EventConsole). Pure, so it is unit-tested: every step and
 * number comes from the event's own fields and the server's rows, nothing is estimated.
 */
export type StepId = 'look' | 'story' | 'tickets' | 'review' | 'publish' | 'lineup'
export interface Step { id: StepId; done: boolean; optional?: boolean; title: string; detail: string; action: string }

export interface ConsoleFacts {
  status: string
  cover: boolean
  description: boolean
  ticketTypes: number
  paidTypes: number
  salesReview: string | null | undefined
  externalTickets: boolean
  lineup: number
}

/** What an organiser needs before the doors open, in the order it matters. */
export function launchSteps(f: ConsoleFacts): Step[] {
  // In the order an organiser needs them: something to sell first, then what makes people come.
  const steps: Step[] = [
    { id: 'tickets', done: f.ticketTypes > 0 || f.externalTickets, title: 'Tickets', detail: f.ticketTypes > 0 ? `${f.ticketTypes} ticket ${f.ticketTypes === 1 ? 'type' : 'types'} set up.` : f.externalTickets ? 'Sold through your external ticket link.' : 'Add early bird, general, VIP or group tickets, free or paid.', action: 'Add tickets' },
  ]
  if (f.paidTypes > 0) steps.push({ id: 'review', done: f.salesReview === 'approved', title: 'Paid sales checked by VYBE',
    detail: f.salesReview === 'approved' ? 'Approved: paid tickets are on sale.' : f.salesReview === 'pending' ? 'Waiting for VYBE’s review. Paid tickets go on sale once it is approved.' : f.salesReview === 'suspended' ? 'Paid sales are paused by VYBE. Open Tickets to see why.' : f.salesReview === 'rejected' ? 'Not approved yet. Open Tickets to see what VYBE needs.' : 'Send your evidence (who is organising, the venue booking) so paid tickets can go on sale.',
    action: 'Open the review' })
  steps.push(
    { id: 'look', done: f.cover, title: 'Cover photo or video', detail: f.cover ? 'Your plan stands out in Discover and the feed.' : 'Plans with a cover get noticed in Discover and the feed. Add a photo or a short silent clip.', action: 'Add a cover' },
    { id: 'story', done: f.description, title: 'Tell people what to expect', detail: f.description ? 'Your description is on the page.' : 'A few lines on the vibe, dress code, age limit and parking answer most questions before they are asked.', action: 'Write it' })
  steps.push({ id: 'publish', done: f.status !== 'draft', title: 'Published', detail: f.status === 'draft' ? 'Only you and your editors can see it. Publishing tells your followers.' : 'People can find it and RSVP.', action: 'Publish' })
  steps.push({ id: 'lineup', done: f.lineup > 0, optional: true, title: 'Line-up', detail: f.lineup > 0 ? `${f.lineup} on the line-up.` : 'Name the artists, DJs, MCs or speakers: people follow who they know.', action: 'Add the line-up' })
  return steps
}

/** The first required step still open, else the first optional one, else none. */
export const nextStep = (steps: Step[]) => steps.find(s => !s.done && !s.optional) ?? steps.find(s => !s.done) ?? null

/** "9 days to go", "Tomorrow", "Today", "Happening now", "Ended". */
export function countdown(startsAt: string, endsAt: string | null | undefined, now = Date.now()): string {
  const start = Date.parse(startsAt), end = endsAt ? Date.parse(endsAt) : start + 6 * 3600_000
  if (now >= end) return 'Ended'
  if (now >= start) return 'Happening now'
  // Calendar days on this device's clock: tonight is "Today", tomorrow evening "Tomorrow".
  const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  const days = Math.round((midnight(start) - midnight(now)) / 86400_000)
  if (days <= 0) return 'Today'
  return days === 1 ? 'Tomorrow' : `${days} days to go`
}

/** Paid ticket sales per day over the last `days` days (oldest first), from paid orders. */
export function salesByDay(orders: { subtotal_cents: number | string; created_at: string }[], days = 14, now = Date.now()): number[] {
  const out = new Array<number>(days).fill(0)
  const today = new Date(now); today.setHours(0, 0, 0, 0)
  for (const o of orders) {
    const d = new Date(o.created_at); d.setHours(0, 0, 0, 0)
    const ago = Math.round((today.getTime() - d.getTime()) / 86400_000)
    if (ago >= 0 && ago < days) out[days - 1 - ago] += Number(o.subtotal_cents) || 0
  }
  return out
}
