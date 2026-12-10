import { useState } from 'react'
import { FileText } from 'lucide-react'
import { errMsg, toast } from '../ui'
import { openEvidence, type Evidence } from '../lib/verify'

/** One piece of verification evidence. A file opens through a 10-minute private link, for its owner and VYBE staff only. */
export function EvidenceItem({ e, label }: { e: Evidence; label?: boolean }) {
  const [busy, setBusy] = useState(false)
  const open = async () => {
    // Open the tab first (inside the tap), then point it at the signed link, so pop-up blockers allow it.
    const w = window.open('', '_blank')
    if (w) w.opener = null
    setBusy(true)
    try { const url = await openEvidence(e.value); if (w) w.location.href = url; else window.location.href = url }
    catch (x) { w?.close(); toast(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <li>
      {label && <span className="t-meta">{e.kind}: </span>}
      {e.kind === 'link' ? <a href={e.value} target="_blank" rel="noopener noreferrer nofollow">{e.value}</a>
        : e.kind === 'file' ? <button type="button" className="btn sm" disabled={busy} onClick={() => void open()}><FileText size={16} aria-hidden /> Open file</button>
        : e.value}
    </li>
  )
}
