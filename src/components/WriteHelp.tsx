import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { Sheet, Spinner } from '../ui'
import { aiStatus, AiRefused, planUsesLeft, usesLeft, writeHelp, WRITE_ACTIONS, type AiStatus, type WriteAction, type WriteContext } from '../lib/intelligence'

/**
 * "Writing help" for a text field. It edits only what the member has written, shows the suggestion first, and
 * changes the field only when they tap "Use this". Unused daily help is saved for later days (shown in the sheet).
 */
export function WriteHelp({ value, onChange, context, max, compact }: { value: string; onChange: (v: string) => void; context: WriteContext; max?: number; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [busy, setBusy] = useState<WriteAction | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [err, setErr] = useState('')

  const load = () => { setLoadErr(''); aiStatus().then(setStatus, e => setLoadErr(e instanceof Error ? e.message : 'Couldn’t load')) }
  const show = () => { setOpen(true); setResult(null); setErr(''); load() }
  const run = async (a: WriteAction) => {
    setBusy(a); setErr(''); setResult(null)
    try {
      const r = await writeHelp(value, a, context)
      setResult(max ? r.text.slice(0, max) : r.text)
    } catch (e) {
      setErr(e instanceof AiRefused ? e.message : 'Writing help couldn’t finish that. Try again.')
    } finally { setBusy(null); load() }
  }

  const feature = status?.features.expression
  const off = status && (!status.enabled || !feature?.enabled)
  const empty = !value.trim()
  return (
    <>
      {/* compact: the sparkle alone, for tight tool rows; its name stays for screen readers and on hover. */}
      <button type="button" className={compact ? 'icon-btn cmt-tool wh-btn wh-compact' : 'btn sm ghost wh-btn'} onClick={show} disabled={empty}
        aria-label={compact ? 'Writing help' : undefined} title={empty ? 'Write something first' : compact ? 'Writing help' : undefined}>
        <Sparkles size={compact ? 19 : 16} aria-hidden />{!compact && ' Writing help'}
      </button>
      {open && (
        <Sheet title="Writing help" onClose={() => setOpen(false)}>
          <div className="stack" style={{ gap: 12 }}>
            {!status && !loadErr && <Spinner />}
            {loadErr && <p className="t-meta" role="alert">{loadErr}</p>}
            {off && <p className="t-meta">Writing help is switched off right now.</p>}
            {status && !off && (
              <>
                {status.resting
                  ? <p className="wh-note" role="status">VYBE’s free writing help is resting until midnight UTC. Your saved help is kept.{status.plan_credits?.neurons_left ? ' Your Studio plan credits still work.' : ''}</p>
                  : <p className="t-meta" aria-live="polite">About {usesLeft(status)} left today{status.saved > 0 ? ` (including ${status.saved} saved from earlier days)` : ''}. Unused help is saved, up to {status.saved_cap}.</p>}
                {(status.plan_credits?.per_30_days ?? 0) > 0 && <p className="t-meta">Your Studio plan: {status.plan_credits!.left} AI credits left this month (about {planUsesLeft(status)} more uses after today’s free help).</p>}
                <div className="wh-actions" role="group" aria-label="What should it do?">
                  {WRITE_ACTIONS.map(a => (
                    <button key={a.id} type="button" className="btn sm" disabled={!!busy || (status.resting && !(status.plan_credits?.neurons_left)) || empty} onClick={() => run(a.id)}>
                      {busy === a.id ? 'Working…' : a.label}
                    </button>
                  ))}
                </div>
              </>
            )}
            {err && <p className="t-meta" role="alert">{err}</p>}
            {result != null && (
              <div className="stack" style={{ gap: 8 }}>
                <p className="t-meta">Suggestion — check it before you use it:</p>
                <div className="wh-result" aria-live="polite">{result}</div>
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn primary sm" onClick={() => { onChange(result); setOpen(false) }}>Use this</button>
                  <button type="button" className="btn sm ghost" onClick={() => setResult(null)}>Keep mine</button>
                </div>
              </div>
            )}
            <p className="t-meta wh-fine">Only the text in this box is sent, to a model that keeps nothing. AI can be wrong.</p>
          </div>
        </Sheet>
      )}
    </>
  )
}
