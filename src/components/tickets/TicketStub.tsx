import type { CSSProperties, ReactNode } from 'react'
import { Crown, Gem, GraduationCap, MapPin, Radio, Sparkles, Star, Ticket, Users } from 'lucide-react'
import { VMark } from '../../brand/Logo'
import { tierStyle, TIERS } from '../../lib/ticketTiers'
import type { AccessMode } from '../../lib/ticketAccess'
import type { TicketDesign, TierKey } from '../../lib/tickets'
import './ticket.css'

const ICON: Record<TierKey, typeof Ticket> = { general: Ticket, early_bird: Sparkles, vip: Crown, vvip: Gem, backstage: Star, student: GraduationCap, table: Users, group: Users }

/**
 * A ticket printed on its tier's stock (ivory paper, violet card, black and gold foil, holographic obsidian, brushed
 * aluminium, white card), with the organiser's accent on the stripe, an optional finish, perks, what it includes, and a
 * perforated stub on the right for whatever the screen needs there (quantity, a status, "preview").
 * Purely visual: prices, stock, entry and playback rules all live on the server.
 *
 * `access` is shown only where the caller knows it applies: a hybrid band is drawn only for events that have a broadcast.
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
      <div className={`tk tk-${design}${compact ? ' tk-compact' : ''}${access === 'hybrid' ? ' tk-hybrid' : ''}${spent ? ' tk-spent' : ''} ${className}`} style={style} data-tier={key}>
        <span className="tk-edge" aria-hidden />
        <span className="tk-vmark" aria-hidden><VMark size={compact ? 54 : 86} tone={spent ? 'dark' : 'light'} /></span>
        <div className="tk-main">
          <div className="tk-top">
            <span className="tk-class"><Icon size={13} aria-hidden /><span className="tk-class-t">{t.label}</span></span>
            {price && <span className="tk-price">{price}</span>}
          </div>
          <div className="tk-name">{name}</div>
          {eventTitle && <div className="tk-event">{eventTitle}</div>}
          {meta && <div className="tk-meta">{meta}</div>}
          {access && <AccessBand access={access} />}
          {!!perks?.length && <ul className="tk-perks" aria-label="Perks">{perks.map(p => <li key={p}>{p}</li>)}</ul>}
          {children}
          {foot && !compact && <div className="tk-foot"><span>{foot}</span><span className="tk-brand" aria-hidden>VYBE</span></div>}
        </div>
        {stub !== undefined && <div className="tk-stub">{stub}</div>}
      </div>
    </div>
  )
}

/** What the ticket includes, printed across it. A hybrid ticket says both, with its own mark, so it can't be mistaken. */
export function AccessBand({ access }: { access: AccessMode }) {
  if (access === 'hybrid') return (
    <div className="tk-access hybrid" role="note" aria-label="Hybrid ticket: get in at the venue, or watch online">
      <span className="tk-acc-part">Venue <span className="tk-acc-plus" aria-hidden>+</span> Online</span>
      <span className="tk-acc-tag">Hybrid</span>
    </div>
  )
  if (access === 'stream') return <div className="tk-access stream" role="note"><span className="tk-acc-part"><Radio size={13} aria-hidden />Watch online only</span></div>
  return <div className="tk-access venue" role="note"><span className="tk-acc-part"><MapPin size={13} aria-hidden />Venue only</span></div>
}
