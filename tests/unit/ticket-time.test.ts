import { describe, expect, it } from 'vitest'
import { countdown, eventOver, ticketWhen } from '../../src/lib/ticketTime'

const now = Date.parse('2026-12-23T10:00:00Z')
const at = (h: number) => new Date(now + h * 3600_000).toISOString()

describe('when a ticket is over', () => {
  it('is over once the end has passed, used or not', () => {
    expect(eventOver({ starts_at: at(-30), ends_at: at(-20) }, now)).toBe(true)
    expect(eventOver({ starts_at: at(-2), ends_at: at(3) }, now)).toBe(false)
  })
  it('gives an event without an end ten hours', () => {
    expect(eventOver({ starts_at: at(-9) }, now)).toBe(false)
    expect(eventOver({ starts_at: at(-11) }, now)).toBe(true)
  })
  it('keeps the ticket while the gates are still open', () => {
    expect(eventOver({ starts_at: at(-30), ends_at: at(-20), entry_closes_at: at(1) }, now)).toBe(false)
  })
  it('never retires a postponed event and always retires a completed one', () => {
    expect(eventOver({ starts_at: at(-500), status: 'postponed' }, now)).toBe(false)
    expect(eventOver({ starts_at: at(1), status: 'completed' }, now)).toBe(true)
  })
  it('sorts into now, this week and later', () => {
    expect(ticketWhen({ starts_at: at(-1) }, now)).toBe('now')
    expect(ticketWhen({ starts_at: at(48) }, now)).toBe('week')
    expect(ticketWhen({ starts_at: at(24 * 30) }, now)).toBe('later')
    expect(countdown({ starts_at: at(24 * 30) }, now)).toBe('In 30 days')
  })
})
