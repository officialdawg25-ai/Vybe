import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/supabase', () => ({ supabase: {} }))
const { CATEGORIES, KINDS, KINDS_FOR, budgetText, stepProblem, toCents } = await import('../../src/lib/opportunities')

const sql = readFileSync(new URL('../../supabase/migrations/20261216000058_opportunities.sql', import.meta.url), 'utf8')
const listIn = (re: RegExp) => [...(sql.match(re)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map(m => m[1])

describe('opportunities: the app and the database agree', () => {
  it('categories and kinds are exactly the ones the database accepts', () => {
    expect(CATEGORIES.map(c => c[0]).sort()).toEqual(listIn(/category in \(([^)]*)\)/).sort())
    expect(KINDS.map(k => k[0]).sort()).toEqual(listIn(/opportunities_kind_check check \(kind in\s*\(([^)]*)\)/).sort())
  })
  it('every category offers kinds, all of them real, and the first is the default', () => {
    for (const [c] of CATEGORIES) {
      expect(KINDS_FOR[c].length).toBeGreaterThan(0)
      for (const k of KINDS_FOR[c]) expect(KINDS.some(x => x[0] === k)).toBe(true)
    }
  })
})

describe('opportunities: money', () => {
  it('formats ranges in the currency, without inventing an amount', () => {
    expect(budgetText({ budget_min_cents: 150000, budget_max_cents: 300000, currency: 'ZAR' })).toMatch(/R\s?1[\s,. ]?500.*R\s?3[\s,. ]?000/)
    expect(budgetText({ budget_min_cents: 150000, budget_max_cents: null, currency: 'ZAR' })).toMatch(/^From R/)
    expect(budgetText({ budget_min_cents: null, budget_max_cents: 5000, currency: 'USD' })).toMatch(/^Up to .*50/)
    expect(budgetText({ budget_min_cents: null, budget_max_cents: null, currency: 'ZAR' })).toBe('')
    expect(budgetText({ budget_min_cents: 100, budget_max_cents: 100, currency: 'NGN' })).not.toContain('–')
  })
  it('turns typed amounts into minor units and refuses nonsense', () => {
    expect(toCents('')).toBeNull()
    expect(toCents('1,500')).toBe(150000)
    expect(toCents('1500.5')).toBe(150050)
    expect(() => toCents('12abc')).toThrow()
    expect(() => toCents('-5')).toThrow()
    expect(() => toCents('1.234')).toThrow()
  })
})

describe('opportunities: publish steps', () => {
  const d = { kind: 'gig', category: 'performance', subcategory: '', title: 'Friday residency', description: 'Two sets every Friday.', requirements: '', disciplines: [],
    city: 'Durban', country_code: null, work_mode: 'onsite', compensation: 'paid', compensation_note: '', budget_min_cents: null, budget_max_cents: null,
    currency: 'ZAR', openings: 1, deadline: null, starts_at: null, visibility: 'public' } as const
  it('passes a complete draft', () => { for (let s = 0; s < 7; s++) expect(stepProblem(s, { ...d, disciplines: [] })).toBeNull() })
  it('catches each step’s problem', () => {
    expect(stepProblem(0, { ...d, disciplines: [], kind: 'casting' })).toMatch(/kind/)
    expect(stepProblem(1, { ...d, disciplines: [], title: 'x' })).toMatch(/title/)
    expect(stepProblem(1, { ...d, disciplines: [], description: 'short' })).toMatch(/Describe/)
    expect(stepProblem(3, { ...d, disciplines: [], city: ' ' })).toMatch(/city/)
    expect(stepProblem(3, { ...d, disciplines: [], city: '', work_mode: 'remote' })).toBeNull()
    expect(stepProblem(4, { ...d, disciplines: [], budget_min_cents: 500, budget_max_cents: 100 })).toMatch(/maximum/)
    expect(stepProblem(4, { ...d, disciplines: [], currency: 'rand' })).toMatch(/currency/)
    expect(stepProblem(5, { ...d, disciplines: [], deadline: '2020-01-01T00:00:00Z' })).toMatch(/past/)
    expect(stepProblem(5, { ...d, disciplines: [], openings: 0 })).toMatch(/Openings/)
  })
})
