import { useEffect } from 'react'

let holders = 0

/**
 * Hides the app's top bar on phones for screens that bring their own (profile, chat, people). The tab bar stays.
 * Counted, so a screen inside another one (VYBE STAGE inside Watch) closing doesn't bring the bar back for its parent.
 */
export function useChromeless(on = true) {
  useEffect(() => {
    if (!on) return
    holders++
    document.documentElement.classList.add('chromeless')
    return () => { holders = Math.max(0, holders - 1); if (!holders) document.documentElement.classList.remove('chromeless') }
  }, [on])
}
