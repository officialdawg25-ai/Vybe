import { describe, expect, it, vi } from 'vitest'

const made: string[] = [], removed: string[] = []
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    channel: (topic: string) => {
      made.push(topic)
      let subscribed = false
      const ch = { topic, on: () => { if (subscribed) throw new Error('after subscribe'); return ch }, subscribe: () => { subscribed = true; return ch } }
      return ch
    },
    removeChannel: async (ch: { topic: string }) => { removed.push(ch.topic) },
  },
}))
const { join } = await import('../../src/lib/typing')

describe('typing channels', () => {
  it('are shared per chat and only removed once nobody listens', async () => {
    const a = join('c1', () => {}), b = join('c1', () => {})
    expect(made).toEqual(['typing:c1'])
    a(); expect(removed).toEqual([])
    b(); expect(removed).toEqual(['typing:c1'])
    // Re-opening the chat while the old channel is still going away waits for it, then opens a fresh one.
    const c = join('c1', () => {})
    expect(made).toHaveLength(1)
    await new Promise(r => setTimeout(r))
    expect(made).toHaveLength(2)
    c()
  })
})
