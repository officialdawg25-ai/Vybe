import { describe, expect, it } from 'vitest'
import { backStep, parentRoute } from '../../src/lib/backRoute'

describe('Android Back', () => {
  it('closes a viewer open over Home instead of leaving the app', () => {
    expect(backStep({ path: '/app', layer: true, canGoBack: true })).toEqual({ do: 'layer' })
    expect(backStep({ path: '/app', layer: true, canGoBack: false })).toEqual({ do: 'layer' })
  })
  it('leaves only from Home or sign-in with nothing open', () => {
    for (const path of ['/app', '/app/', '/', '/signin']) expect(backStep({ path, layer: false, canGoBack: true })).toEqual({ do: 'exit' })
  })
  it('goes back through the screens visited', () => {
    expect(backStep({ path: '/app/posts/1', layer: false, canGoBack: true })).toEqual({ do: 'back' })
  })
  it('goes up to the parent when the screen was opened directly', () => {
    expect(backStep({ path: '/app/messages/1', layer: false, canGoBack: false })).toEqual({ do: 'up', to: '/app/messages' })
    expect(parentRoute('/app/posts/1')).toBe('/app')
    expect(parentRoute('/app/u/maya/music')).toBe('/app/u/maya')
    expect(parentRoute('/app/u/maya')).toBe('/app')
    expect(parentRoute('/app/plans/1')).toBe('/app/plans')
    expect(parentRoute('/app/communities/c/spaces/s')).toBe('/app/communities')
    expect(parentRoute('/app/profile/settings/privacy')).toBe('/app/profile/settings')
    expect(parentRoute('/app/discover')).toBe('/app')
    expect(parentRoute('/admin/finance')).toBe('/admin')
  })
})
