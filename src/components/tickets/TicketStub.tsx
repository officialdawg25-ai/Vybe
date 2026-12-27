import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import { MapPin, Radio } from 'lucide-react'
import { VMark } from '../../brand/Logo'
import { isHex, lighten, tierStyle, TIERS } from '../../lib/ticketTiers'
import type { AccessMode } from '../../lib/ticketAccess'
import type { TicketDesign, TierKey } from '../../lib/tickets'
import { Engraving } from './Engraving'
import './ticket.css'

const MICRO = 'VYBE · LIFE IS BETTER TOGETHER · '.repeat(9)
const plain = (s: string) => s.toLowerCase().replace(/\b(admission|tickets?|entry)\b/g, '').replace(/[^a-z0-9]/g, '')
/** A name that only says the tier again (“General”, “VIP ticket”) is printed once, as the tier. */
export const repeatsTier = (name: string, tier: TierKey) => !plain(name) || plain(name) === plain(TIERS[tier].label) || plain(name) === plain(TIERS[tier].short)

/** The ticket turns a little under the finger and the light moves across its foil. */
const tilt = (e: PointerEvent<HTMLDivElement>) => {
  const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
  e.currentTarget.style.setProperty('--x', x.toFixed(3)); e.currentTarget.style.setProperty('--y', y.toFixed(3))
}
const level = (e: PointerEvent<HTMLDivElement>) => { e.currentTarget.style.removeProperty('--x'); e.currentTarget.style.removeProperty('--y') }

/**
 * A VYBE ticket: engraved like a banknote in its tier's metal, with the V seal, microprint, a pattern of its own, and a
 * perforated stub carrying the price and whatever the screen needs there (add, quantity, a status).
 * Purely visual: prices, stock, entry and playback rules all live on the server.
 *
 * `access` is shown only where the caller knows it applies: events that have a broadcast, and online tickets.
 */
export function TicketStub({ tier, accent, design = 'aurora', name, eventTitle, price, meta, perks, stub, children, compact, spent, access, admit, seed, className = '' }: {
  tier?: TierKey; accent?: string | null; design?: TicketDesign; name: string; eventTitle?: string; price?: string; meta?: ReactNode
  perks?: string[]; stub?: ReactNode; children?: ReactNode; compact?: boolean; spent?: boolean
  /** What the ticket includes, when the event has a broadcast (or the ticket is online-only). */
  access?: AccessMode
  /** How many people one purchase admits; draws the "Admit" line. */
  admit?: number
  /** Draws the engraving: event title and ticket name, so it is the same wherever this ticket is shown. */
  seed?: string
  className?: string
}) {
  const key = tier && TIERS[tier] ? tier : 'general'
  const t = tierStyle(key, accent)
  const style = { '--tk-accent': t.accent, ...(isHex(accent) ? { '--tk-m1': accent, '--tk-m2': lighten(accent, 0.6) } : {}) } as CSSProperties
  const once = repeatsTier(name, key)
  const foot = access === 'stream' ? 'Online pass' : admit ? `Admit ${admit === 1 ? 'one' : admit}` : null
  const hasStub = stub !== undefined
  return (
    <div className="tk-sh" onPointerMove={tilt} onPointerDown={tilt} onPointerLeave={level} onPointerUp={level} onPointerCancel={level}>
      <div className={`tk tk-${design}${compact ? ' tk-compact' : ''}${spent ? ' tk-spent' : ''} ${className}`} style={style} data-tier={key}>
        {design !== 'minimal' && <Engraving seed={seed ?? `${eventTitle ?? ''}:${name}`} />}
        <svg className="tk-micro" viewBox="0 0 900 8" preserveAspectRatio="xMinYMid slice" aria-hidden focusable="false"><text x="0" y="6">{MICRO}</text></svg>
        <span className="tk-seal" aria-hidden><VMark size={compact ? 16 : 20} tone={spent ? 'dark' : 'light'} /></span>
        <div className="tk-main">
          <div className="tk-line">
            {!once && <span className="tk-class"><span className="tk-class-t">{t.label}</span></span>}
            {foot && !compact && <span className="tk-foot">{foot}</span>}
          </div>
          <div className="tk-name">{once ? t.label : name}</div>
          {eventTitle && <div className="tk-event">{eventTitle}</div>}
          {access && <AccessBand access={access} />}
          {meta && <div className="tk-meta">{meta}</div>}
          {!!perks?.length && <ul className="tk-perks" aria-label="Perks">{perks.map(p => <li key={p}>{p}</li>)}</ul>}
          {children}
          {price && !hasStub && <span className="tk-price">{price}</span>}
        </div>
        {hasStub && <div className="tk-stub">{price && <span className="tk-price">{price}</span>}{stub}</div>}
        <span className="tk-light" aria-hidden />
      </div>
    </div>
  )
}

/** What the ticket includes, printed across it. Each ticket does one thing; an earlier "venue + online" ticket says so. */
export function AccessBand({ access }: { access: AccessMode }) {
  if (access === 'stream') return <div className="tk-access stream" role="note"><span className="tk-acc-part"><Radio size={13} aria-hidden />Online ticket · no door entry</span></div>
  if (access === 'hybrid') return <div className="tk-access venue" role="note"><span className="tk-acc-part"><MapPin size={13} aria-hidden />Venue · online included</span></div>
  return <div className="tk-access venue" role="note"><span className="tk-acc-part"><MapPin size={13} aria-hidden />Venue ticket</span></div>
}
