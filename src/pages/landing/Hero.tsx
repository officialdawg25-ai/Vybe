import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Menu, X } from 'lucide-react'
import { BOUNDS, Lockup, V } from '../../brand/Logo'
import { HeroMedia } from '../../brand/HeroMedia'
import type { AuthHero } from '../../lib/hero'

export const NAV = [
  { href: '#discover', label: 'Discover' },
  { href: '#tickets', label: 'Tickets' },
  { href: '#people', label: 'Friends & plans' },
  { href: '#artists', label: 'Artists' },
  { href: '#organisers', label: 'Organisers' },
]

/** Transparent over the hero, solid once the visitor has scrolled past it (watched by a sentinel, not a scroll listener). */
export function Header() {
  const [open, setOpen] = useState(false)
  const [solid, setSolid] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const s = document.getElementById('lx-solid-at')
    if (!s) return
    const io = new IntersectionObserver(([e]) => setSolid(!e.isIntersecting && e.boundingClientRect.top < 0))
    io.observe(s)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); toggle.current?.focus() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <header className={`lx-hdr${solid || open ? ' solid' : ''}`}>
      <a className="lx-skip" href="#main">Skip to content</a>
      <div className="lx-hdr-in">
        <Link to="/" className="lx-logo"><Lockup height={18} tone="light" /></Link>
        <nav className="lx-links" aria-label="Sections">{NAV.map(n => <a key={n.href} href={n.href}>{n.label}</a>)}</nav>
        <div className="lx-hdr-act">
          <Link to="/signin" data-cta="header-signin">Sign in</Link>
          <Link className="lx-btn sm" to="/signup" data-cta="header-join">Join VYBE</Link>
        </div>
        <button ref={toggle} className="lx-menu-btn" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} aria-controls="lx-menu" onClick={() => setOpen(o => !o)}>
          {open ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>
      {open && (
        <nav id="lx-menu" className="lx-menu" aria-label="Menu" onClick={e => { if ((e.target as HTMLElement).closest('a')) setOpen(false) }}>
          {NAV.map(n => <a key={n.href} href={n.href}>{n.label}</a>)}
          <a href="#communities">Communities</a>
          <a href="#trust">Trust &amp; safety</a>
          <Link to="/download" data-cta="menu-app">Get the app</Link>
          <Link to="/signin" data-cta="menu-signin">Sign in</Link>
          <Link className="lx-btn" to="/signup" data-cta="menu-join">Join VYBE</Link>
        </nav>
      )}
    </header>
  )
}

/** The V's outline, very large. Scrolling carries the visitor through it (scale), then the story continues on the other side. */
function PassageV() {
  return (
    <svg className="lx-passage" viewBox={`-20 -20 ${V.w + 40} ${BOUNDS.h + 40}`} aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMid meet">
      <path d={V.d} fill="none" stroke="currentColor" strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function Hero({ hero }: { hero: AuthHero | null }) {
  return (
    <div className="lx-hero-pin" data-scroll="pin">
      <section className="lx-hero" aria-labelledby="lx-h1">
        <div className="lx-hero-bg"><HeroMedia hero={hero} className="lx-hero-media" /></div>
        <PassageV />
        <div className="lx-hero-copy">
          <h1 id="lx-h1" className="lx-h1">
            <span style={{ '--i': 0 } as React.CSSProperties}>There’s more</span>{' '}
            <span style={{ '--i': 1 } as React.CSSProperties}>happening around you</span>{' '}
            <span style={{ '--i': 2 } as React.CSSProperties}>than you think.</span>
          </h1>
          <p className="lx-lead" style={{ '--i': 3 } as React.CSSProperties}>Discover the people, events, communities and experiences worth showing up for.</p>
          <p className="lx-hero-sub" style={{ '--i': 4 } as React.CSSProperties}>
            VYBE is where discovery becomes experience: find something, bring your people, get the tickets and keep the memory, all in one place.
          </p>
          <div className="lx-cta-row" style={{ '--i': 5 } as React.CSSProperties}>
            <Link className="lx-btn lg" to="/signup" data-cta="hero-join">Join VYBE</Link>
            <a className="lx-btn lg ghost" href="#why" data-cta="hero-explore">Explore the VYBE experience</a>
          </div>
        </div>
      </section>
      <span id="lx-solid-at" className="lx-sentinel" aria-hidden="true" />
    </div>
  )
}

const PATHS = [
  { href: '#tickets', label: 'Find events and get tickets' },
  { href: '#people', label: 'Connect with friends' },
  { href: '#communities', label: 'Join communities' },
  { href: '#artists', label: 'Grow as an artist or creator' },
  { href: '#organisers', label: 'Create and sell events' },
  { href: '#brands', label: 'Reach people as a brand' },
]

/** "What brings you here?": jumps into the page. Nothing is stored and nothing is personalised. */
export function Pathways() {
  return (
    <nav className="lx-paths" aria-labelledby="lx-paths-h">
      <div className="lx-wrap">
        <h2 id="lx-paths-h" className="lx-paths-h">What brings you here?</h2>
        <ul>{PATHS.map(p => <li key={p.href}><a href={p.href} data-cta={`path-${p.href.slice(1)}`}>{p.label}</a></li>)}</ul>
      </div>
    </nav>
  )
}
