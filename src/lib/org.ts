import { supabase } from './supabase'
import { isMissingSchema } from './tickets'

/** The organisation workspace and storefront (migration 113). The database enforces every rule here; this file only mirrors it. */

export type Perm = 'content' | 'publish' | 'media' | 'events' | 'commerce' | 'finance' | 'audience' | 'insights'
export interface Access { role: string | null; permissions: Perm[] | null }
/** Mirrors org_can() in Postgres. */
export function can(a: Access, p: Perm): boolean {
  if (!a.role) return false
  if (a.role === 'owner' || a.role === 'admin') return true
  if (a.permissions == null) return p === 'content' || p === 'publish' || p === 'media' || p === 'events' || p === 'audience'
  return a.permissions.includes(p)
}

export const PERMS: { id: Perm; label: string; hint: string }[] = [
  { id: 'content', label: 'Write', hint: 'Draft publications' },
  { id: 'publish', label: 'Publish', hint: 'Post as the organisation and approve drafts and listings' },
  { id: 'media', label: 'Media', hint: 'Upload to the library' },
  { id: 'events', label: 'Events', hint: 'Create events, tickets and check-in' },
  { id: 'commerce', label: 'Commerce', hint: 'Listings, orders and stock' },
  { id: 'finance', label: 'Sales figures', hint: 'See sales totals in Insights' },
  { id: 'audience', label: 'Customers', hint: 'Followers and enquiries' },
  { id: 'insights', label: 'Insights', hint: 'Performance, read only' },
]
export const PRESETS: { id: string; label: string; permissions: Perm[] | null }[] = [
  { id: 'editor', label: 'Editor', permissions: null },
  { id: 'content', label: 'Content manager', permissions: ['content', 'publish', 'media'] },
  { id: 'contributor', label: 'Contributor (needs approval)', permissions: ['content', 'media'] },
  { id: 'commerce', label: 'Commerce manager', permissions: ['commerce', 'media', 'audience', 'insights', 'finance'] },
  { id: 'events', label: 'Event manager', permissions: ['events', 'audience'] },
  { id: 'analyst', label: 'Analyst (read only)', permissions: ['insights'] },
]
export function presetOf(permissions: Perm[] | null): string {
  const key = (p: Perm[] | null) => (p == null ? '*' : [...p].sort().join())
  return PRESETS.find(x => key(x.permissions) === key(permissions))?.id ?? 'custom'
}

export type ListingKind = 'physical' | 'digital' | 'artwork' | 'service' | 'reservation'
export const KIND_LABEL: Record<ListingKind, string> = { physical: 'Product', digital: 'Digital', artwork: 'Artwork', service: 'Service', reservation: 'Reservation' }
export type Capability = 'products' | 'digital' | 'services' | 'reservations' | 'events'
export const CAPABILITIES: { id: Capability; label: string; hint: string }[] = [
  { id: 'products', label: 'Products and artwork', hint: 'Goods you send or hand over' },
  { id: 'digital', label: 'Digital creations', hint: 'Files people download' },
  { id: 'services', label: 'Services', hint: 'Commissions and creative work' },
  { id: 'reservations', label: 'Reservations', hint: 'Appointments and scheduled sessions' },
  { id: 'events', label: 'Events and tickets', hint: 'Plans, tickets and check-in' },
]
const KIND_CAP: Record<ListingKind, Capability> = { physical: 'products', artwork: 'products', digital: 'digital', service: 'services', reservation: 'reservations' }
/** The listing kinds offered in the editor for what this organisation says it does (null: everything). */
export const kindsFor = (caps: Capability[] | null | undefined): ListingKind[] => {
  const all = Object.keys(KIND_LABEL) as ListingKind[]
  const some = all.filter(k => !caps?.length || caps.includes(KIND_CAP[k]))
  return some.length ? some : all
}
export const sellsThings = (caps: Capability[] | null | undefined) => !caps?.length || caps.some(c => c !== 'events')
export const runsEvents = (caps: Capability[] | null | undefined) => !caps?.length || caps.includes('events')

export type Area = 'overview' | 'publish' | 'commerce' | 'audience' | 'insights' | 'manage'
export const AREA_LABEL: Record<Area, string> = { overview: 'Overview', publish: 'Publish', commerce: 'Commerce', audience: 'Audience', insights: 'Insights', manage: 'Manage' }
export type Tab = 'overview' | 'posts' | 'events' | 'communities' | 'media' | 'checkin' | 'campaigns'
  | 'listings' | 'collections' | 'orders' | 'calendar' | 'finance' | 'bookings'
  | 'audience' | 'enquiries' | 'insights'
  | 'settings' | 'members' | 'opportunities' | 'credits'
export interface Section { id: Tab; label: string; area: Area }

/** What this member can open, in order. Old ?tab= links keep working because the ids did not change. */
export function sections(a: Access, o: { kind: string; capabilities?: Capability[] | null }): Section[] {
  const manage = a.role === 'owner' || a.role === 'admin'
  const sells = sellsThings(o.capabilities), events = runsEvents(o.capabilities)
  const list: [boolean, Tab, string, Area][] = [
    [true, 'overview', 'Overview', 'overview'],
    [can(a, 'content') || can(a, 'publish'), 'posts', 'Publications', 'publish'],
    [events && can(a, 'events'), 'events', 'Events', 'publish'],
    [events && can(a, 'events'), 'checkin', 'Check-in', 'publish'],
    [can(a, 'content'), 'communities', 'Communities', 'publish'],
    [can(a, 'media') || can(a, 'commerce'), 'media', 'Media', 'publish'],
    [manage, 'campaigns', 'Campaigns', 'publish'],
    [sells && can(a, 'commerce'), 'listings', 'Listings', 'commerce'],
    [sells && can(a, 'commerce'), 'collections', 'Collections', 'commerce'],
    [sells && can(a, 'commerce'), 'orders', 'Orders', 'commerce'],
    [sells && can(a, 'commerce') && kindsFor(o.capabilities ?? null).some(k => k === 'service' || k === 'reservation'), 'calendar', 'Calendar', 'commerce'],
    [manage && o.kind === 'artist', 'bookings', 'Artist bookings', 'commerce'],
    [manage, 'finance', 'Finance & refunds', 'commerce'],
    [can(a, 'audience'), 'audience', 'People', 'audience'],
    [can(a, 'audience') || can(a, 'commerce'), 'enquiries', 'Enquiries', 'audience'],
    [can(a, 'insights'), 'insights', 'Insights', 'insights'],
    [manage, 'settings', 'Profile', 'manage'],
    [true, 'members', 'Team', 'manage'],
    [manage, 'opportunities', 'Opportunities', 'manage'],
    [manage, 'credits', 'Credits', 'manage'],
  ]
  return list.filter(x => x[0]).map(([, id, label, area]) => ({ id, label, area }))
}

export interface Listing {
  id: string; organization_id: string; kind: ListingKind; title: string; description: string; price_cents: number | null; images: string[]
  stock: number | null; delivery_note: string; status: 'draft' | 'pending' | 'published' | 'archived'; featured: boolean; published_at: string | null; removed_at: string | null
}
export const LISTING_COLS = 'id,organization_id,kind,title,description,price_cents,images,stock,delivery_note,status,featured,published_at,removed_at'
export interface Collection { id: string; title: string; description: string; status: 'draft' | 'published' | 'archived'; org_collection_items?: { listing_id: string; position: number }[] }
export interface ShopOrder {
  id: string; buyer: string; organization_id: string; listing_id: string; title: string; kind: ListingKind; qty: number; subtotal_cents: number; fee_cents: number; total_cents: number
  status: 'pending' | 'paid' | 'failed' | 'cancelled' | 'expired' | 'refunded'; fulfilment: 'new' | 'confirmed' | 'shipped' | 'delivered' | 'completed'
  contact: { name?: string; phone?: string; address?: string; note?: string }; created_at: string; refund_requested_at: string | null; refund_reason: string | null
}
export const ORDER_COLS = 'id,buyer,organization_id,listing_id,title,kind,qty,subtotal_cents,fee_cents,total_cents,status,fulfilment,contact,created_at,refund_requested_at,refund_reason'
export const FULFILMENT_LABEL: Record<ShopOrder['fulfilment'], string> = { new: 'Received', confirmed: 'Confirmed', shipped: 'On its way', delivered: 'Delivered', completed: 'Completed' }
/** The steps a seller can still take on a paid order. */
export function nextSteps(o: Pick<ShopOrder, 'status' | 'fulfilment' | 'kind' | 'refund_requested_at'>): { state: 'confirmed' | 'shipped' | 'delivered'; label: string }[] {
  if (o.status !== 'paid' || o.refund_requested_at) return []
  const ship = o.kind === 'physical' || o.kind === 'artwork'
  if (o.fulfilment === 'new') return [{ state: 'confirmed', label: 'Confirm order' }]
  if (o.fulfilment === 'confirmed') return ship ? [{ state: 'shipped', label: 'Mark as sent' }] : [{ state: 'delivered', label: 'Mark as delivered' }]
  if (o.fulfilment === 'shipped') return [{ state: 'delivered', label: 'Mark as delivered' }]
  return []
}
export interface Enquiry {
  id: string; organization_id: string; listing_id: string | null; from_user: string; message: string; preferred_at: string | null
  status: 'open' | 'answered' | 'confirmed' | 'declined' | 'closed'; reply: string | null; created_at: string
}

/** Turns a missing table or function (the database update has not run yet) into null instead of an error. */
export async function optional<T>(q: PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<T | null> {
  const { data, error } = await q
  if (error) {
    if (isMissingSchema(error) || error.code === 'PGRST202') return null
    throw new Error(error.message)
  }
  return data as T
}
export async function profilesById(ids: string[]): Promise<Map<string, { username: string; display_name: string; avatar_path: string | null }>> {
  const u = [...new Set(ids)]
  if (!u.length) return new Map()
  const { data, error } = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', u)
  if (error) throw new Error(error.message)
  return new Map((data ?? []).map(p => [p.id as string, p as { username: string; display_name: string; avatar_path: string | null }]))
}

export interface Insights {
  page_views: number; listing_views: number; followers: number; new_followers: number; posts: number; reactions: number; comments: number; enquiries: number
  orders: number; rsvps: number; listings_live: number; sales_cents?: number; top_listings: { id: string; title: string; views: number; enquiries: number; sold: number }[]
}
export type Attention = Partial<Record<'orders_new' | 'refunds_asked' | 'listings_incomplete' | 'sold_out' | 'drafts_pending' | 'listings_pending' | 'enquiries_open' | 'events_incomplete', number>>
const ATTENTION: { key: keyof Attention; tab: Tab; one: string; many: string }[] = [
  { key: 'refunds_asked', tab: 'orders', one: 'refund was asked for', many: 'refunds were asked for' },
  { key: 'orders_new', tab: 'orders', one: 'order is waiting for you to confirm', many: 'orders are waiting for you to confirm' },
  { key: 'enquiries_open', tab: 'enquiries', one: 'enquiry has no reply', many: 'enquiries have no reply' },
  { key: 'drafts_pending', tab: 'posts', one: 'publication is waiting for approval', many: 'publications are waiting for approval' },
  { key: 'listings_pending', tab: 'listings', one: 'listing is waiting for approval', many: 'listings are waiting for approval' },
  { key: 'sold_out', tab: 'listings', one: 'listing is sold out', many: 'listings are sold out' },
  { key: 'listings_incomplete', tab: 'listings', one: 'live listing has no picture or description', many: 'live listings have no picture or description' },
  { key: 'events_incomplete', tab: 'events', one: 'coming event is missing a cover or a venue', many: 'coming events are missing a cover or a venue' },
]
export const attentionItems = (a: Attention) => ATTENTION.filter(x => (a[x.key] ?? 0) > 0).map(x => ({ key: x.key, tab: x.tab, text: `${a[x.key]} ${a[x.key] === 1 ? x.one : x.many}` }))

/** Advice that follows from the organisation's own counts. Nothing is estimated; with nothing to say it says nothing. */
export function recommendations(i: Insights): { text: string; tab: Tab }[] {
  const out: { text: string; tab: Tab }[] = []
  if (!i.posts) out.push({ text: 'Nothing was published in this period. A short update keeps followers coming back.', tab: 'posts' })
  if (!i.listings_live) out.push({ text: 'Your page has nothing in its showcase yet. Add a listing people can open.', tab: 'listings' })
  const quiet = i.top_listings.find(l => l.views >= 10 && !l.enquiries && !l.sold)
  if (quiet) out.push({ text: `“${quiet.title}” was opened ${quiet.views} times with no enquiry or sale. Check its price, pictures and description.`, tab: 'listings' })
  if (i.page_views >= 20 && i.new_followers * 10 < i.page_views) out.push({ text: `${i.page_views} page visits brought ${i.new_followers} new ${i.new_followers === 1 ? 'follower' : 'followers'}. Feature your best work at the top of your page.`, tab: 'settings' })
  return out
}
