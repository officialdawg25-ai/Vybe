import { describe, expect, it } from 'vitest'
import { FINISHED, canCancel, canDispute, eventText, feePercent, nextStep, priceBreakdown, relative, sha256Hex, statusTone, type Allocation } from '../../src/lib/booking'

const alloc = (kind: 'deposit' | 'balance', status: Allocation['status']): Allocation => ({ id: kind, booking_id: 'b', kind, amount_cents: 1, fee_cents: 0, total_cents: 1, due_at: '2030-01-01T10:00:00Z', status, secured_at: null })

describe('protected booking: the price preview matches the database arithmetic', () => {
  it('R15,000 with a 10 % buyer fee and a 33.33 % deposit', () => {
    const p = priceBreakdown(1_500_000, 1000, 3333)
    expect(p.fee).toBe(150_000); expect(p.total).toBe(1_650_000)
    expect(p.deposit).toBe(499_950); expect(p.depositFee).toBe(49_995); expect(p.depositTotal).toBe(549_945)
    expect(p.balance).toBe(1_000_050); expect(p.balanceFee).toBe(100_005); expect(p.balanceTotal).toBe(1_100_055)
    expect(p.depositTotal + p.balanceTotal).toBe(p.total)                                    // every cent is accounted for
  })
  it('a full deposit leaves no balance, and the parts always add up', () => {
    const p = priceBreakdown(250_000, 1000, 10000)
    expect(p.balance).toBe(0); expect(p.depositTotal).toBe(275_000)
    for (const fee of [10_000, 12_345, 99_999, 1_000_001]) for (const dep of [1000, 3333, 5000, 9999]) { const q = priceBreakdown(fee, 1000, dep); expect(q.depositTotal + q.balanceTotal).toBe(q.total) }
  })
  it('formats the fee percentage', () => { expect(feePercent(1000)).toBe('10 %'); expect(feePercent(750)).toBe('7.5 %') })
})

describe('protected booking: next step and actions', () => {
  const t0 = Date.parse('2030-06-01T10:00:00Z')
  const b = (status: string, starts = '2030-07-01T10:00:00Z', ends = '2030-07-01T13:00:00Z') => ({ status, starts_at: starts, ends_at: ends }) as never
  it('tells each side what to do', () => {
    expect(nextStep(b('requested'), 'artist', [], false, t0)?.title).toMatch(/sign/i)
    expect(nextStep(b('requested'), 'client', [], true, t0)?.title).toMatch(/waiting/i)
    expect(nextStep(b('accepted'), 'client', [alloc('deposit', 'pending')], true, t0)?.title).toMatch(/Pay the deposit/)
    expect(nextStep(b('deposit_secured'), 'client', [alloc('deposit', 'secured'), alloc('balance', 'pending')], true, t0)?.title).toMatch(/Pay the balance/)
    expect(nextStep(b('fully_secured'), 'artist', [], true, t0)?.title).toMatch(/Nothing to do yet/)
    expect(nextStep(b('fully_secured'), 'artist', [], true, Date.parse('2030-07-01T10:30:00Z'))?.title).toMatch(/Check in/)
    expect(nextStep(b('fully_secured'), 'client', [], true, Date.parse('2030-07-01T10:30:00Z'))?.title).toMatch(/Confirm the artist/)
    expect(nextStep(b('disputed'), 'client', [], true, t0)?.detail).toMatch(/stays held/)
    expect(nextStep(b('settled'), 'client', [], true, t0)).toBeNull()
  })
  it('cancel and dispute are only offered when they make sense', () => {
    expect(canCancel({ status: 'fully_secured', starts_at: '2030-07-01T10:00:00Z' }, t0)).toBe(true)
    expect(canCancel({ status: 'fully_secured', starts_at: '2030-05-01T10:00:00Z' }, t0)).toBe(false)
    expect(canCancel({ status: 'requested', starts_at: '2030-07-01T10:00:00Z' }, t0)).toBe(false)
    expect(canDispute({ status: 'fully_secured', held_cents: 100 })).toBe(true)
    expect(canDispute({ status: 'settled', held_cents: 0 })).toBe(false)
    expect(canDispute({ status: 'in_service', held_cents: 0 })).toBe(false)
  })
  it('statuses are grouped sensibly', () => {
    expect(FINISHED).toContain('settled'); expect(FINISHED).not.toContain('disputed')
    expect(statusTone('disputed')).toBe('bad'); expect(statusTone('fully_secured')).toBe('ok'); expect(statusTone('requested')).toBe('warn'); expect(statusTone('expired')).toBe('idle')
  })
})

describe('protected booking: small helpers', () => {
  it('describes deadlines in the past and the future', () => {
    const now = Date.parse('2030-06-01T10:00:00Z')
    expect(relative('2030-06-01T12:00:00Z', now)).toBe('in 2 h'); expect(relative('2030-05-30T10:00:00Z', now)).toBe('2 days ago'); expect(relative('2030-06-01T10:20:00Z', now)).toBe('in 20 min')
  })
  it('names every timeline event, even unknown ones', () => { expect(eventText('payment_secured')).toMatch(/secured/); expect(eventText('declared_delivered')).toBe('Declared: delivered'); expect(eventText('refund_paid')).toMatch(/refund/i) })
  it('fingerprints a file the same way the database expects (SHA-256, lower-case hex)', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})
