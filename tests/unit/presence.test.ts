import { describe, expect, it, vi } from 'vitest'

// Behaves like Supabase: one channel per topic, and listeners cannot be added once it is subscribed.
const open: { topic: string; on: () => unknown; subscribe: () => unknown; presenceState: () => object }[] = []
let finish: () => void = () => {}
const make = (topic: string) => {
  let subscribed = false
  const ch = { topic, presenceState: () => ({}), on: () => { if (subscribed) throw new Error('cannot add presence callbacks after subscribe()'); return ch }, subscribe: () => { subscribed = true; return ch } }
  open.push(ch); return ch
}
vi.mock('../../src/lib/supabase', () => ({ supabase: {
  getChannels: () => open,
  channel: (name: string) => open.find(c => c.topic === `realtime:${name}`) ?? make(`realtime:${name}`),
  removeChannel: (ch: { topic: string }) => new Promise<void>(done => { finish = () => { open.splice(open.findIndex(c => c.topic === ch.topic), 1); done() } }),
} }))
const { watch, unwatch } = await import('../../src/lib/presence')

describe('watching who is online', () => {
  it('waits for a closing channel instead of reusing it', async () => {
    watch('friend'); unwatch('friend')
    expect(() => watch('friend')).not.toThrow()
    const old = open[0]
    finish(); await new Promise(r => setTimeout(r, 0))
    expect(open).toHaveLength(1)
    expect(open[0]).not.toBe(old)
  })
  it('leaves a channel someone else already holds alone', () => {
    make('realtime:online:me').subscribe()
    expect(() => watch('me')).not.toThrow()
  })
})
