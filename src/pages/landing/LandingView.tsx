import { useLayoutEffect, useRef } from 'react'
import type { AuthHero } from '../../lib/hero'
import { useCtaEvents, useLandingMotion } from './motion'
import { Header, Hero, Pathways } from './Hero'
import { Discover, Ecosystem, Problem } from './Story'
import { Tickets } from './Tickets'
import { Communities, Content, People, Plans } from './Social'
import { Artists, Brands, Organisers } from './Grow'
import { Footer, Invitation, Journey, Trust } from './Close'
import './landing.css'

/**
 * The headline's one-time reveal. It plays only when nothing was on screen yet: after the entrance splash (which hides the
 * page while it runs), or on an in-app navigation to "/". When the prerendered copy is already showing, the page stays
 * still, so the headline never vanishes and comes back.
 */
function useIntro(root: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = root.current
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const splash = () => document.querySelector('[data-testid="splash"]')
    if (splash()) {
      el.dataset.intro = 'wait'
      const mo = new MutationObserver(() => { if (!splash()) { el.dataset.intro = 'play'; mo.disconnect() } })
      mo.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true })
      return () => mo.disconnect()
    }
    if (!document.getElementById('prerender')) el.dataset.intro = 'play'
  }, [root])
}

/**
 * The public landing page. Pure presentation: it renders the same on the server (the build-time prerender in
 * scripts/prerender-landing.mjs) and in the browser, and reads nothing from the window while rendering.
 */
export function LandingView({ hero }: { hero: AuthHero | null }) {
  const root = useRef<HTMLDivElement>(null)
  useIntro(root)
  useLandingMotion(root)
  useCtaEvents(root)
  return (
    <div className="lx" ref={root}>
      <Header />
      <main id="main" tabIndex={-1}>
        <Hero hero={hero} />
        <Problem />
        <Pathways />
        <Ecosystem />
        <Discover />
        <Tickets />
        <People />
        <Plans />
        <Artists />
        <Communities />
        <Content />
        <Organisers />
        <Brands />
        <Trust />
        <Journey />
        <Invitation />
      </main>
      <Footer />
    </div>
  )
}
