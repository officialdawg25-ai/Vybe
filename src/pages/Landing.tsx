import { useEffect, useLayoutEffect } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { usePublishedHero } from '../lib/hero'
import { LandingView } from './landing/LandingView'

export const LANDING_TITLE = 'VYBE: discover events, get tickets and find your people'

/** The build-time copy of this page (see scripts/prerender-landing.mjs); once React has drawn the live one it goes. */
export function dropPrerender() { document.getElementById('prerender')?.remove() }

export default function Landing() {
  const { session } = useAuth()
  const { hero } = usePublishedHero()
  useLayoutEffect(dropPrerender, [])
  useEffect(() => { document.title = LANDING_TITLE }, [])
  if (session) return <Navigate to="/app" replace />
  return <LandingView hero={hero} />
}
