import { isMissingSchema } from './tickets'
import { supabase } from './supabase'

/** Creator HQ (migration 45): one creator identity on top of the existing profile. Every rule is enforced in the
 *  database (row security, triggers and RPCs); these helpers only read and write through it. */

export type Visibility = 'public' | 'followers' | 'private'
export const OPEN_TO = [['bookings', 'Bookings'], ['collaborations', 'Collaborations'], ['commissions', 'Commissions'], ['teaching', 'Teaching']] as const
export type OpenTo = (typeof OPEN_TO)[number][0]
export const FONTS = [['system', 'System'], ['serif', 'Serif'], ['grotesk', 'Grotesk'], ['mono', 'Mono'], ['display', 'Display'], ['rounded', 'Rounded']] as const
export type Font = (typeof FONTS)[number][0]
export const FONT_STACK: Record<Font, string> = {
  system: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  grotesk: '"Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
  display: 'Impact, "Arial Black", sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif',
}
export const VISIBILITY: [Visibility, string][] = [['public', 'Everyone'], ['followers', 'Followers'], ['private', 'Only me']]

export interface Discipline { slug: string; label: string; category: string }
export interface CreatorProfile { user_id: string; headline: string; about: string; open_to: OpenTo[]; visibility: Visibility; collab_types?: string[] }
export interface CreatorDiscipline { discipline: string; is_primary: boolean; since_year: number | null }
export interface BrandKit { user_id: string; palette: string[]; heading_font: Font; body_font: Font; logo_path: string | null; tagline: string; tone: string[] }
export interface PortfolioItem {
  id: string; user_id: string; kind: 'image' | 'video' | 'post' | 'link'; media_path: string | null; post_id: string | null; url: string | null
  title: string; description: string; discipline: string | null; sort: number; visibility: Visibility; created_at: string
  role?: string; client?: string; year?: number | null; tags?: string[]; featured?: boolean
}
export interface CareerCredit {
  id: string; user_id: string; title: string; role: string; organisation_name: string; organization_id: string | null; year: number | null
  url: string | null; confirmed_at: string | null; organizations?: { name: string; slug: string } | null
}
export interface CareerGoal { id: string; title: string; target_date: string | null; status: 'open' | 'done' | 'dropped' }

const must = <T,>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data }

export const listDisciplines = async () =>
  must(await supabase.from('creator_disciplines').select('slug,label,category').eq('active', true).order('sort')) as Discipline[]

export const getCreator = async (uid: string) => {
  const run = (cols: string) => supabase.from('creator_profiles').select(cols).eq('user_id', uid).maybeSingle()
  let r = await run('user_id,headline,about,open_to,visibility,collab_types')
  if (r.error && isMissingSchema(r.error)) r = await run('user_id,headline,about,open_to,visibility')   // before database update 124
  return must(r) as unknown as CreatorProfile | null
}

export const getCreatorDisciplines = async (uid: string) =>
  must(await supabase.from('creator_profile_disciplines').select('discipline,is_primary,since_year').eq('user_id', uid).order('is_primary', { ascending: false })) as CreatorDiscipline[]

export async function startCreator(uid: string, headline: string, disciplines: string[]) {
  must(await supabase.from('creator_profiles').insert({ user_id: uid, headline: headline.trim().slice(0, 120) }))
  if (disciplines.length) await setDisciplines(disciplines.map((d, i) => ({ discipline: d, is_primary: i === 0, since_year: null })))
}

export const saveCreator = async (uid: string, c: Pick<CreatorProfile, 'headline' | 'about' | 'open_to' | 'visibility'>) =>
  must(await supabase.from('creator_profiles').update({ headline: c.headline.trim().slice(0, 120), about: c.about.trim().slice(0, 2000), open_to: c.open_to, visibility: c.visibility }).eq('user_id', uid))

export const setDisciplines = async (items: CreatorDiscipline[]) => must(await supabase.rpc('creator_set_disciplines', { p_items: items }))

/** Turning Creator HQ off deletes the creator page and everything on it (the profile itself stays). */
export const stopCreator = async (uid: string) => must(await supabase.from('creator_profiles').delete().eq('user_id', uid))

export const getBrandKit = async (uid: string) =>
  must(await supabase.from('creator_brand_kits').select('user_id,palette,heading_font,body_font,logo_path,tagline,tone').eq('user_id', uid).maybeSingle()) as BrandKit | null

export const HEX = /^#[0-9a-f]{6}$/
export const TONE = /^[a-z][a-z -]{1,23}$/
export async function saveBrandKit(uid: string, k: Omit<BrandKit, 'user_id'>, exists: boolean) {
  const row = { palette: k.palette.map(c => c.toLowerCase()).filter(c => HEX.test(c)).slice(0, 6), heading_font: k.heading_font, body_font: k.body_font, logo_path: k.logo_path, tagline: k.tagline.trim().slice(0, 140), tone: k.tone.map(t => t.trim().toLowerCase()).filter(t => TONE.test(t)).slice(0, 5) }
  must(exists ? await supabase.from('creator_brand_kits').update(row).eq('user_id', uid) : await supabase.from('creator_brand_kits').insert({ user_id: uid, ...row }))
}

const PORTFOLIO_COLS = 'id,user_id,kind,media_path,post_id,url,title,description,discipline,sort,visibility,created_at'
const DETAIL_COLS = `${PORTFOLIO_COLS},role,client,year,tags,featured`
/** True when the database has not had update 119 yet (a column, table or function it adds is missing). */
export const notYet = (e: { code?: string; message?: string } | null | undefined) => Boolean(e) && /42703|42P01|42883|PGRST20[245]|does not exist|schema cache/i.test(`${e!.code} ${e!.message}`)

export async function listPortfolio(uid: string): Promise<PortfolioItem[]> {
  const q = (cols: string) => supabase.from('portfolio_items').select(cols).eq('user_id', uid).order('sort').order('created_at', { ascending: false })
  let r = await q(DETAIL_COLS)
  if (r.error && notYet(r.error)) r = await q(PORTFOLIO_COLS)
  if (r.error) throw new Error(r.error.message)
  return (r.data ?? []) as unknown as PortfolioItem[]
}

export interface PortfolioDetails { role?: string; client?: string; year?: number | null; tags?: string[]; featured?: boolean }
export type NewPortfolioItem = Pick<PortfolioItem, 'kind' | 'title' | 'description' | 'discipline' | 'visibility'> & PortfolioDetails & { media_path?: string; post_id?: string; url?: string }
/** Only the details that were actually filled in, so a plain entry still saves before update 119. */
const filled = (d: PortfolioDetails) => Object.fromEntries(Object.entries(d).filter(([, v]) => (Array.isArray(v) ? v.length : v)))
export const addPortfolio = async (uid: string, it: NewPortfolioItem, sort: number) => {
  const { role, client, year, tags, featured, ...base } = it
  const { error } = await supabase.from('portfolio_items').insert({ user_id: uid, ...base, ...filled({ role, client, year, tags, featured }), title: it.title.trim().slice(0, 120), description: it.description.trim().slice(0, 1000), sort })
  if (error) throw new Error(notYet(error) ? 'Project details need database update 119. Clear them to save now.' : error.message)
}
export const updatePortfolio = async (id: string, p: Partial<Pick<PortfolioItem, 'title' | 'description' | 'discipline' | 'visibility' | 'sort' | 'role' | 'client' | 'year' | 'tags' | 'featured'>>) => {
  const { error } = await supabase.from('portfolio_items').update(p).eq('id', id)
  if (error) throw new Error(notYet(error) ? 'That needs database update 119.' : error.message)
}
export const removePortfolio = async (id: string) => must(await supabase.from('portfolio_items').delete().eq('id', id))

/** Accepts a VYBE post link (…/app/posts/<id>) or a bare id. */
export const postIdFrom = (s: string) => s.trim().match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1]?.toLowerCase() ?? null
export const httpsUrl = (s: string) => { try { const u = new URL(s.trim()); return u.protocol === 'https:' && u.hostname.includes('.') ? u.toString() : null } catch { return null } }

export const myRecentPosts = async (uid: string) =>
  must(await supabase.from('posts').select('id,body,media_path,created_at').eq('author', uid).order('created_at', { ascending: false }).limit(30)) as { id: string; body: string; media_path: string | null; created_at: string }[]

const CREDIT_COLS = 'id,user_id,title,role,organisation_name,organization_id,year,url,confirmed_at,organizations:organization_id(name,slug)'
export const listCredits = async (uid: string) =>
  must(await supabase.from('career_credits').select(CREDIT_COLS).eq('user_id', uid).order('year', { ascending: false, nullsFirst: false })) as unknown as CareerCredit[]
export const addCredit = async (uid: string, c: Pick<CareerCredit, 'title' | 'role' | 'organisation_name' | 'organization_id' | 'year' | 'url'>) =>
  must(await supabase.from('career_credits').insert({ user_id: uid, ...c }))
export const removeCredit = async (id: string) => must(await supabase.from('career_credits').delete().eq('id', id))

/** Credits that name this organisation (visible to its owner and admins only), for confirming. */
export async function orgCredits(orgId: string) {
  const rows = must(await supabase.from('career_credits').select('id,user_id,title,role,year,url,confirmed_at').eq('organization_id', orgId).order('created_at', { ascending: false })) as CareerCredit[]
  const ids = [...new Set(rows.map(r => r.user_id))]
  const people = ids.length ? (must(await supabase.from('profiles').select('id,username,display_name').in('id', ids)) as { id: string; username: string; display_name: string }[]) : []
  return rows.map(r => ({ ...r, person: people.find(p => p.id === r.user_id) ?? null }))
}
export const confirmCredit = async (id: string, confirm: boolean) => must(await supabase.rpc('career_credit_confirm', { p_credit: id, p_confirm: confirm }))

export const findOrg = async (slug: string) =>
  must(await supabase.from('organizations').select('id,name,slug').ilike('slug', slug.trim()).maybeSingle()) as { id: string; name: string; slug: string } | null

export const listGoals = async () => must(await supabase.from('career_goals').select('id,title,target_date,status').order('created_at', { ascending: false })) as CareerGoal[]
export const addGoal = async (uid: string, title: string, target_date: string | null) => must(await supabase.from('career_goals').insert({ user_id: uid, title: title.trim().slice(0, 140), target_date }))
export const setGoalStatus = async (id: string, status: CareerGoal['status']) => must(await supabase.from('career_goals').update({ status }).eq('id', id))
export const removeGoal = async (id: string) => must(await supabase.from('career_goals').delete().eq('id', id))
