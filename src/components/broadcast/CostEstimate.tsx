import { useState } from 'react'
import { useAsync } from '../../lib/hooks'
import { estimateDelivery, freeBudget } from '../../lib/broadcast'
import { Field } from '../../ui'

/** Before a broadcast: what the expected audience would use, and how much free viewing is left this month. */
export function CostEstimate({ eventId, free }: { eventId: string; free: boolean }) {
  const [viewers, setViewers] = useState('100')
  const [hours, setHours] = useState('2')
  const budget = useAsync(() => freeBudget(eventId), [eventId])
  const e = estimateDelivery(Number(viewers), Number(hours))
  const b = budget.data
  const left = b?.limit != null ? Math.max(0, b.limit - (b.used ?? 0)) : null
  const digits = (v: string) => v.replace(/[^0-9.]/g, '').slice(0, 7)
  return (
    <div className="bc-estimate">
      <div className="row" style={{ gap: 8 }}>
        <Field id="ce-v" label="Expected viewers"><input id="ce-v" className="input" inputMode="numeric" value={viewers} onChange={x => setViewers(digits(x.target.value))} /></Field>
        <Field id="ce-h" label="Hours"><input id="ce-h" className="input" inputMode="decimal" value={hours} onChange={x => setHours(digits(x.target.value))} /></Field>
      </div>
      <p className="t-meta" role="status">About {e.minutes.toLocaleString()} viewing minutes (estimated delivery cost R{Math.round(e.rand).toLocaleString()}). {free
        ? 'Free viewing is paid for by VYBE, up to a monthly limit.'
        : 'Paid online-only tickets cover this through the delivery charge; free tickets use your monthly free limit.'}</p>
      {left != null && <p className="t-meta">Free viewing left this month: {left.toLocaleString()} of {b!.limit!.toLocaleString()} minutes.</p>}
      {b?.platform_out && <p className="notice err" role="alert">Free viewing is used up across VYBE this month. Paid tickets still play.</p>}
      {free && left != null && e.minutes > left && <p className="notice err" role="alert">This audience is more than your free limit. Later free viewers will be turned away; paid tickets still play.</p>}
    </div>
  )
}
