import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FileText, ShieldCheck } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { acceptLegal, legalHref, legalPending, takeLegalPending, type LegalDoc, type Pending } from '../lib/legal'
import { Spinner, errMsg } from '../ui'

/**
 * Asks the member to read and agree to the current version of the given documents (default: the terms and privacy policy)
 * before showing what they cover. The agreement is recorded by the server with the exact version; this screen only asks.
 */
export default function ConsentGate({ docs, source, title, intro, children }: {
  docs?: LegalDoc[]; source: string; title?: string; intro?: string; children: ReactNode
}) {
  const { uid } = useAuth()
  const [pending, setPending] = useState<Pending[] | null>(null)
  const [agree, setAgree] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const key = (docs ?? []).join(',')
  useEffect(() => {
    let live = true
    if (!uid) { setPending([]); return }
    void ((!docs && takeLegalPending(uid)) || legalPending(uid, docs)).then(p => { if (live) setPending(p) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, key])

  if (pending === null) return <Spinner />
  if (!pending.length) return <>{children}</>
  const go = async () => {
    setBusy(true); setErr('')
    try { await acceptLegal(uid!, pending, source); setPending([]) } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <section className="consent" aria-labelledby="consent-h">
      <div className="consent-card">
        <ShieldCheck size={28} aria-hidden className="consent-ic" />
        <h1 id="consent-h" className="t-title">{title ?? 'Before you continue'}</h1>
        <p className="t-support">{intro ?? 'Please read and agree to the following. You can open each one in full.'}</p>
        <ul className="consent-docs">
          {pending.map(p => (
            <li key={p.doc}><Link to={legalHref(p.doc)} target="_blank" rel="noopener"><FileText size={18} aria-hidden /> <span className="grow">{p.title}</span><span className="t-meta">Version {p.version}</span></Link></li>
          ))}
        </ul>
        <p className="t-meta">These documents are drafts awaiting legal review and may be updated. If they change in a way that matters, we will ask you again.</p>
        <label className="consent-check"><input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} />
          <span>I have read and agree to the {pending.map(p => p.title).join(' and ')}.</span></label>
        {err && <p className="error" role="alert">{err}</p>}
        <button className="btn primary block" disabled={!agree || busy} onClick={() => void go()}>{busy ? 'Saving…' : 'Agree and continue'}</button>
      </div>
    </section>
  )
}
