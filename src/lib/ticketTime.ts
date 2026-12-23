/**
 * When is a ticket over? Pure, so it can be tested. An event is over once its end has passed (ten hours after the start
 * when no end was given), or once the gates close for good if that is later. A postponed event is never over: its old
 * date no longer means anything and the ticket stays valid for the new one.
 */
export interface TimedEvent { starts_at: string; ends_at?: string | null; entry_closes_at?: string | null; status?: string | null }

export const NO_END_HOURS = 10

export function eventEndsAt(e: TimedEvent): number {
  const end = e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + NO_END_HOURS * 3600_000
  const gates = e.entry_closes_at ? Date.parse(e.entry_closes_at) : NaN
  return Number.isFinite(gates) && gates > end ? gates : end
}

export function eventOver(e: TimedEvent, now = Date.now()): boolean {
  if (e.status === 'postponed') return false
  if (e.status === 'completed') return true
  return eventEndsAt(e) < now
}

export type TicketWhen = 'now' | 'week' | 'later' | 'postponed'
export const WHEN_TITLE: Record<TicketWhen, string> = { now: 'Happening now', week: 'This week', later: 'Coming up', postponed: 'Waiting for a new date' }

export function ticketWhen(e: TimedEvent, now = Date.now()): TicketWhen {
  if (e.status === 'postponed') return 'postponed'
  const start = Date.parse(e.starts_at)
  if (start <= now) return 'now'
  return start - now < 7 * 86400_000 ? 'week' : 'later'
}

/** "Today", "Tomorrow", "In 5 days", for the countdown on a ticket. */
export function countdown(e: TimedEvent, now = Date.now()): string {
  if (e.status === 'postponed') return 'Postponed'
  if (e.status === 'cancelled') return 'Cancelled'
  const start = Date.parse(e.starts_at)
  if (start <= now) return 'On now'
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const days = Math.round((day(start) - day(now)) / 86400_000)
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`
}
