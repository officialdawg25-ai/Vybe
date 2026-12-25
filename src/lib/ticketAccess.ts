/** What a ticket type includes (migration 119). Kept apart from lib/broadcast so ticket screens stay small. */
export type AccessMode = 'hybrid' | 'venue' | 'stream'

export const ACCESS_LABEL: Record<AccessMode, string> = { hybrid: 'Venue + broadcast', venue: 'Venue only', stream: 'Watch online only' }
export const ACCESS_HINT: Record<AccessMode, string> = {
  hybrid: 'Get in at the door, or watch the broadcast if you can’t make it.',
  venue: 'Entry at the door. Doesn’t include the broadcast.',
  stream: 'Watch the event’s broadcast on VYBE. No venue entry.',
}
export const accessOf = (t: { access_mode?: string | null }): AccessMode => (t.access_mode === 'venue' || t.access_mode === 'stream' ? t.access_mode : 'hybrid')

