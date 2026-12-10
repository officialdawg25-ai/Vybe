// The public landing page: renders on the server (as the build-time prerender does), every link goes somewhere real,
// and the copy keeps to what the product does (no invented numbers, sample screens are labelled as samples).
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'
import { LandingView } from '../../src/pages/landing/LandingView'
import { LEGAL_DOCS } from '../../src/lib/legal'

const html = renderToString(createElement(StaticRouter, { location: '/' }, createElement(LandingView, { hero: null })))
const text = html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, '’').replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
const hrefs = [...html.matchAll(/\shref="([^"]+)"/g)].map(m => m[1])

// Public routes declared in src/App.tsx that a signed-out visitor can open.
const ROUTES = new Set(['/', '/signin', '/signup', '/download', '/guidelines', '/legal', '/privacy', '/terms', ...LEGAL_DOCS.map(d => `/legal/${d}`)])

describe('landing page', () => {
  it('renders every section of the story, in order', () => {
    const order = [
      'There’s more happening around you than you think.',
      'Finding something worth experiencing',
      'What brings you here?',
      'One ecosystem. More ways to experience life.',
      'Your next experience could be closer than you think.',
      'Find it. Choose it. Be there.',
      'Good experiences are even better when shared.',
      'into an actual plan.',
      'Your creativity deserves room to grow.',
      'Find your people. Build something together.',
      'Discover the moment. Share the story. Keep the memory.',
      'Bring your experiences to more people.',
      'Where people, communities and opportunities meet.',
      'Connection should come with confidence.',
      'Follow one night, from first look to last memory.',
      'Life is better together.',
    ]
    let at = -1
    for (const line of order) {
      const i = text.indexOf(line, at + 1)
      expect(i, line).toBeGreaterThan(at)
      at = i
    }
  })

  it('has one h1 and a skip link to the main content', () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1)
    expect(hrefs).toContain('#main')
    expect(ids.has('main')).toBe(true)
  })

  it('links only to anchors on the page and to real public routes', () => {
    expect(hrefs.length).toBeGreaterThan(20)
    for (const h of hrefs) {
      if (h.startsWith('#')) expect(ids.has(h.slice(1)), h).toBe(true)
      else expect(ROUTES.has(h), h).toBe(true)
    }
  })

  it('makes no numeric claims about users, events or growth', () => {
    expect(text).not.toMatch(/\d[\d,.]*\s*(\+|k\b|m\b|%)|\b(million|thousands of|trusted by|testimonial)/i)
  })

  it('labels illustrative screens as samples', () => {
    expect(text).toMatch(/Sample details/)
    expect(text).toMatch(/Demonstration/)
    expect(text).toMatch(/Sample venue/)
  })
})
