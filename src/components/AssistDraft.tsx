import { useEffect, useState, type ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import { Sheet, Spinner } from '../ui'
import { aiStatus, AiRefused, assist, TASK_FEATURE, usesLeft, type AiStatus, type AssistTask } from '../lib/intelligence'

/**
 * A "Draft with VYBE Intelligence" button. The draft is shown first; it only goes anywhere when the member taps
 * "Use this" (which hands it to `onUse`). With `notes`, the member writes a few notes the draft is built from.
 */
export function AssistDraft<T = string>({ task, id, label, title, notes, notesLabel, notesHint, onUse, useLabel = 'Use this', show }: {
  task: AssistTask; id?: string | null; label: string; title: string
  notes?: boolean; notesLabel?: string; notesHint?: string
  onUse: (draft: T) => void; useLabel?: string
  /** How to show a structured draft (default: the text itself). */
  show?: (draft: T) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<T | null>(null)
  const [err, setErr] = useState('')
  const feature = TASK_FEATURE[task]

  useEffect(() => { if (open) aiStatus().then(setStatus, () => setStatus(null)) }, [open])
  const run = async () => {
    setBusy(true); setErr(''); setDraft(null)
    try { setDraft(await assist(task, id, notes ? note : undefined) as T) }
    catch (e) { setErr(e instanceof AiRefused ? e.message : 'VYBE Intelligence couldn’t finish that. Try again.') }
    finally { setBusy(false); aiStatus().then(setStatus, () => {}) }
  }
  const f = status?.features[feature]
  const off = status && (!status.enabled || !f?.enabled)
  return (
    <>
      <button type="button" className="btn sm ghost wh-btn" onClick={() => { setOpen(true); setDraft(null); setErr('') }}>
        <Sparkles size={16} aria-hidden /> {label}
      </button>
      {open && (
        <Sheet title={title} onClose={() => setOpen(false)}>
          <div className="stack" style={{ gap: 12 }}>
            {off && <p className="t-meta">This is switched off right now.</p>}
            {status && !off && <p className="t-meta" aria-live="polite">About {usesLeft(status, feature)} left today.</p>}
            {notes && (
              <label className="field">
                <span>{notesLabel ?? 'Your notes'}</span>
                <textarea rows={5} maxLength={2000} value={note} onChange={e => setNote(e.target.value)} />
                {notesHint && <span className="t-meta">{notesHint}</span>}
              </label>
            )}
            <button type="button" className="btn primary sm" onClick={run} disabled={busy || !!off || (notes && !note.trim())}>
              {busy ? 'Drafting…' : draft ? 'Try again' : 'Draft it'}
            </button>
            {busy && <Spinner />}
            {err && <p className="t-meta" role="alert">{err}</p>}
            {draft != null && (
              <div className="stack" style={{ gap: 8 }}>
                <p className="t-meta">Draft — check it before you use it:</p>
                <div className="wh-result" aria-live="polite">{show ? show(draft) : String(draft)}</div>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn primary sm" onClick={() => { onUse(draft); setOpen(false) }}>{useLabel}</button>
                  <button type="button" className="btn sm ghost" onClick={() => setOpen(false)}>Close</button>
                </div>
              </div>
            )}
            <p className="t-meta wh-fine">Drafts come from a model that keeps nothing. AI can be wrong: nothing is posted until you do it.</p>
          </div>
        </Sheet>
      )}
    </>
  )
}
