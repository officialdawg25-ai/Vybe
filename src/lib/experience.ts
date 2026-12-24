/*
 * What someone's VYBE should show. Identity stays one account; a chosen experience (kept with the onboarding answers, so
 * no new database column) and what they actually have (a creator page, an organisation, bookings) decide which tools are
 * offered. This only tidies the interface: who may do what is still enforced by the database.
 */
export type Mode = 'social' | 'share' | 'pro' | 'org'
export const MODES: [Mode, string, string][] = [
  ['social', 'Discover and connect', 'Follow people, watch, chat and go to things'],
  ['share', 'Share and express myself', 'Creator tools for what you publish'],
  ['pro', 'Build a creative or professional presence', 'Your work, bookings and opportunities'],
  ['org', 'Represent an organisation', 'Run a page for a venue, brand or collective'],
]
const PREFIX = 'mode:'
export const modeOf = (intents: string[] | null | undefined): Mode | null =>
  (MODES.find(([m]) => (intents ?? []).includes(PREFIX + m))?.[0]) ?? null
/** Someone who posts this much, and hasn't chosen or started anything creative, may be told creator tools exist. */
export const INVITE_POSTS = 10
export const inviteToCreate = (mode: Mode | null, creator: boolean, posts: number) => !creator && mode !== 'share' && mode !== 'pro' && mode !== 'org' && posts >= INVITE_POSTS

/** The onboarding answers with the chosen experience in place of any earlier one (the database allows 8). */
export const withMode = (intents: string[] | null | undefined, mode: Mode | null): string[] => {
  const rest = (intents ?? []).filter(i => !i.startsWith(PREFIX))
  return mode ? [...rest.slice(0, 7), PREFIX + mode] : rest
}

export interface Has { creator: boolean; organisation: boolean; booking: boolean; hosting: boolean }
export interface Shows { hq: boolean; industry: boolean; bookings: boolean; org: boolean; earnings: boolean }
export function shows(mode: Mode | null, has: Has): Shows {
  const making = mode === 'share' || mode === 'pro' || has.creator
  return { hq: making, industry: making || mode === 'org' || has.organisation, bookings: mode === 'pro' || has.booking, org: mode === 'org' || has.organisation,
    earnings: making || has.booking || has.hosting }
}
