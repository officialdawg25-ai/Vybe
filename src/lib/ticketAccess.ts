/**
 * What a ticket type includes (migrations 119 and 121). Every ticket does one thing: a venue ticket gets you in at the door,
 * an online ticket plays the event's broadcast. 'hybrid' is only for tickets sold before migration 121 for events with a
 * broadcast; it can no longer be chosen. Kept apart from lib/broadcast so ticket screens stay small.
 */
export type AccessMode = 'venue' | 'stream' | 'hybrid'
/** The two kinds organisers can sell. */
export const SELLABLE_ACCESS = ['venue', 'stream'] as const

export const ACCESS_LABEL: Record<AccessMode, string> = { venue: 'Venue ticket', stream: 'Online ticket', hybrid: 'Venue + online (earlier ticket)' }
export const ACCESS_HINT: Record<AccessMode, string> = {
  venue: 'Entry at the door. Doesn’t include the broadcast.',
  stream: 'Watch the event’s broadcast on VYBE. Refused at the door.',
  hybrid: 'Sold before tickets were split: entry at the door, and the broadcast.',
}
/** A type's mode; servers before migration 119 have no column, and those tickets are venue tickets. */
export const accessOf = (t: { access_mode?: string | null }): AccessMode => (t.access_mode === 'stream' || t.access_mode === 'hybrid' ? t.access_mode : 'venue')
