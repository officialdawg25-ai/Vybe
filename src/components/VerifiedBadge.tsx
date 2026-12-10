import { BadgeCheck } from 'lucide-react'
import { isVerified } from '../lib/social'
import type { PublicProfile } from '../lib/types'

/** Blue tick shown only while a paid VYBE Verified period is active (verified_until in the future). */
/** What the blue tick is, said wherever it shows: it is bought, and VYBE has not checked who the person is. */
export const PAID_TICK = 'VYBE Verified: paid, identity not checked'

export function VerifiedBadge({ profile, size = 16 }: { profile?: Pick<PublicProfile, 'verified_until'> | null; size?: number }) {
  if (!isVerified(profile)) return null
  return <BadgeCheck className="vbadge" size={size} fill="#1d9bf0" color="#fff" strokeWidth={2} role="img" aria-label={PAID_TICK}><title>{PAID_TICK}</title></BadgeCheck>
}

/**
 * A name with its tick on one line. The name shortens with "…" only when it truly does not fit, and the tick (and anything
 * placed after this, like a Follow button) always stays visible beside it, however long the name is.
 */
export function NameTick({ name, profile, size = 16 }: { name: string; profile?: Pick<PublicProfile, 'verified_until'> | null; size?: number }) {
  return <span className="nt"><span className="nt-t">{name}</span><VerifiedBadge profile={profile} size={size} /></span>
}
