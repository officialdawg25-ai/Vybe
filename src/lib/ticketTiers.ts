import type { TicketDesign, TierKey } from './tickets'

/**
 * How each ticket tier looks. Organisers pick the tier (and optionally their own accent colour, a design and perks) on
 * the ticket type; buyers see the same branded stub in the event, at checkout, on the success screen and in My tickets.
 */
export interface TierLook {
  label: string; short: string
  /** The stock the ticket is printed on, shown to organisers when they pick a tier. */
  material: string
  /** The tier's own accent: the stripe, the access band and the perforation marks. */
  accent: string
}
/** Each tier is a different physical stock, not just a colour; the look itself lives in components/tickets/ticket.css. */
export const TIERS: Record<TierKey, TierLook> = {
  early_bird: { label: 'Early bird', short: 'EARLY', material: 'Ivory paper',      accent: '#6a4cff' },
  general:    { label: 'General',    short: 'GA',    material: 'VYBE violet card', accent: '#c9bcff' },
  vip:        { label: 'VIP',        short: 'VIP',   material: 'Black, gold foil', accent: '#d9b45a' },
  vvip:       { label: 'VVIP',       short: 'VVIP',  material: 'Obsidian, holographic', accent: '#b9a8ff' },
  backstage:  { label: 'Backstage',  short: 'BACK',  material: 'Brushed aluminium', accent: '#6a4cff' },
  student:    { label: 'Student',    short: 'STU',   material: 'White card',       accent: '#4a35c9' },
  table:      { label: 'Table',      short: 'TABLE', material: 'Graphite card',    accent: '#c0c4cc' },
  group:      { label: 'Group',      short: 'GROUP', material: 'Deep violet card', accent: '#c9bcff' },
}
export const TIER_KEYS = Object.keys(TIERS) as TierKey[]
/** The tiers organisers choose from; Table and Group are offered for group bundles (and kept for tickets that use them). */
export const MAIN_TIERS: TierKey[] = ['early_bird', 'general', 'vip', 'vvip', 'backstage', 'student']
export const GROUP_TIERS: TierKey[] = ['table', 'group']
export const DESIGNS: { id: TicketDesign; label: string; hint: string }[] = [
  { id: 'aurora', label: 'Classic', hint: 'The tier’s own stock, nothing added.' },
  { id: 'foil', label: 'Foil shine', hint: 'A slow light catches the ticket, like real foil.' },
  { id: 'mesh', label: 'Security print', hint: 'Fine line-work, as on banknotes and printed tickets.' },
  { id: 'minimal', label: 'Plain', hint: 'Plain card in the app’s colours, with the tier stripe.' },
]
/** Accent swatches offered to organisers (any #rrggbb is accepted by the database). */
export const SWATCHES = ['#6a4cff', '#c9bcff', '#d9b45a', '#c0c4cc', '#e11d48', '#10b981', '#0ea5e9', '#f4efe4']

export const isHex = (s: string | null | undefined): s is string => Boolean(s && /^#[0-9a-fA-F]{6}$/.test(s))
/** A lighter companion for an organiser's accent, for the gradient's second stop. */
export function lighten(hex: string, amount = 0.35) {
  const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255
  const m = (v: number) => Math.round(v + (255 - v) * amount)
  return `#${((1 << 24) | (m(r) << 16) | (m(g) << 8) | m(b)).toString(16).slice(1)}`
}
/** Relative luminance (WCAG); picks readable ink for a custom accent. */
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  const ch = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * ch(n >> 16) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255)
}
/** The tier's look, with the organiser's accent (if a valid colour) in place of the tier's own. */
export function tierStyle(tier: TierKey | undefined, accent?: string | null): TierLook {
  const t = TIERS[tier ?? 'general'] ?? TIERS.general
  return isHex(accent) ? { ...t, accent } : t
}
/** Best guess of a tier from a ticket name, for servers before migration 32 and for new ticket forms. */
export function guessTier(name: string, kind?: string): TierKey {
  if (/\bvvip\b/i.test(name)) return 'vvip'
  if (/\bvip\b/i.test(name)) return 'vip'
  if (/early\s*bird/i.test(name)) return 'early_bird'
  if (/backstage/i.test(name)) return 'backstage'
  if (/student/i.test(name)) return 'student'
  if (/\btable\b/i.test(name)) return 'table'
  return kind === 'group' ? 'group' : 'general'
}
