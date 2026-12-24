import { isMissingSchema } from './tickets'

/** Where a live shows: casual ones on Home, STAGE shows (and anything paid) in Reels > STAGE. */
export type Surface = 'home' | 'stage'

interface Filterable<Q> { eq(column: string, value: string): Q; neq(column: string, value: string): Q; or(filters: string): Q }
type Result = { data: unknown; error: { code?: string; message?: string } | null }

export const onlySurface = <Q extends Filterable<Q>>(q: Q, surface: Surface): Q =>
  surface === 'home' ? q.eq('surface', 'home').neq('access', 'paid') : q.or('surface.eq.stage,access.eq.paid')

/** Runs a list of lives for one surface. Until the database has the column (update 120), everything shows everywhere. */
export async function onSurface<Q extends Filterable<Q> & PromiseLike<Result>>(surface: Surface, query: () => Q) {
  const r = await onlySurface(query(), surface)
  return r.error && isMissingSchema(r.error) ? await query() : r
}
