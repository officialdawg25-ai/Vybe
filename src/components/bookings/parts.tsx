import type { ReactNode } from 'react'
import { ShieldCheck } from 'lucide-react'
import { HELD_LABEL, STATUS_TEXT, statusTone, type BookingStatus } from '../../lib/booking'

export function StatusChip({ status }: { status: BookingStatus }) {
  return <span className={`bk-chip bk-${statusTone(status)}`}>{STATUS_TEXT[status]}</span>
}

export function Section({ id, title, children, aside }: { id: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="bk-sec">
      <div className="row between" style={{ alignItems: 'baseline' }}><h2 id={id} className="t-section">{title}</h2>{aside}</div>
      {children}
    </section>
  )
}

export function Row({ k, v, strong }: { k: ReactNode; v: ReactNode; strong?: boolean }) {
  return <div className={`bk-row${strong ? ' strong' : ''}`}><span>{k}</span><span>{v}</span></div>
}

/** The plain-language promise, shown wherever money is involved. It states what VYBE holds and what it does not claim. */
export function HeldNote() {
  return (
    <p className="t-meta bk-held"><ShieldCheck size={13} aria-hidden style={{ verticalAlign: '-2px' }} /> <b>{HELD_LABEL}.</b> PayFast collects your payment into VYBE’s account and VYBE holds it until the service is confirmed by both sides or a reviewer decides. It is not a bank escrow account. A payment is only released when both sides confirm, or after a reviewer’s ruling and the appeal window.</p>
  )
}
