import type { CSSProperties, ReactNode } from 'react'
import { Crown, Gem, GraduationCap, MapPin, Radio, Sparkles, Star, Ticket, Users } from 'lucide-react'
import { VMark } from '../../brand/Logo'
import { tierStyle, TIERS } from '../../lib/ticketTiers'
import type { AccessMode } from '../../lib/ticketAccess'
import type { TicketDesign, TierKey } from '../../lib/tickets'
import './ticket.css'

const ICON: Record<TierKey, typeof Ticket> = { general: Ticket, early_bird: Sparkles, vip: Crown, vvip: Gem, backstage: Star, student: GraduationCap, table: Users, group: Users }

/**
 * A ticket worn as a wristband, woven in its tier's stock (ivory paper, violet card, black and gold foil, holographic obsidian, brushed
 * aluminium, white card), with the organiser's accent at the snap end, an optional finish, perks, what it includes, and a
 * tail past the keeper on the right for whatever the screen needs there (quantity, a status, "preview").
 * Purely visual: prices, stock, entry and playback rules all live on the server.
 *
 * `access` is shown only where the caller knows it applies: events that have a broadcast, and online tickets.
 */
export function TicketStub({ tier, accent, design = 'aurora', name, eventTitle, price, meta, perks, stub, children, compact, spent, access, admit, className = '' }: {
  tier?: TierKey; accent?: string | null; design?: TicketDesign; name: string; eventTitle?: string; price?: string; meta?: ReactNode
  perks?: string[]; stub?: ReactNode; children?: ReactNode; compact?: boolean; spent?: boolean
  /** What the ticket includes, when the event has a broadcast (or the ticket is online-only). */
  access?: AccessMode
  /** How many people one purchase admits; draws the "Admit" line. */
  admit?: number
  className?: string
}) {
  const key = tier && TIERS[tier] ? tier : 'general'
  const t = tierStyle(key, accent)
  const Icon = ICON[key] ?? Ticket
  const style = { '--tk-accent': t.accent } as CSSProperties
  const foot = access === 'stream' ? 'Online pass' : admit ? `Admit ${admit === 1 ? 'one' : admit}` : null
  return (
    <div className="tk-sh">
      <div className={`tk tk-${design}${compact ? ' tk-compact' : ''}${spent ? ' tk-spent' : ''} ${className}`} style={style} data-tier={key}>
        <span className="tk-edge" aria-hidden />
        <span className="tk-snap" aria-hidden />
        <span className="tk-vmark" aria-hidden><VMark size={compact ? 46 : 64} tone={spent ? 'dark' : 'light'} /></span>
        <div className="tk-main">
          <div className="tk-top">
            <div className="tk-name">{name}</div>
            {price && <span className="tk-price">{price}</span>}
          </div>
          <div className="tk-line">
            <span className="tk-class"><Icon size={12} aria-hidden /><span className="tk-class-t">{t.label}</span></span>
            {access && <AccessBand access={access} />}
            {foot && !compact && <span className="tk-foot">{foot}</span>}
          </div>
          {eventTitle && <div className="tk-event">{eventTitle}</div>}
          {meta && <div className="tk-meta">{meta}</div>}
          {!!perks?.length && <ul className="tk-perks" aria-label="Perks">{perks.map(p => <li key={p}>{p}</li>)}</ul>}
          {children}
        </div>
        {stub !== undefined && <div className="tk-stub">{stub}</div>}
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
