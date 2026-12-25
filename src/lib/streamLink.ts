import { PUBLIC_ORIGIN } from './native'

/** An event streamed on VYBE uses its own page as the "online link": no outside service, and no new database column. */
const ORIGIN = PUBLIC_ORIGIN.startsWith('https://') ? PUBLIC_ORIGIN : 'https://vybe.officialdawg25.workers.dev'
export const vybeStreamLink = (eventId: string) => `${ORIGIN}/app/plans/${eventId}`
export const isVybeStream = (url: string | null | undefined, eventId: string) =>
  Boolean(url) && (url === vybeStreamLink(eventId) || url === `https://vybe.officialdawg25.workers.dev/app/plans/${eventId}`)
