import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FileText } from 'lucide-react'
import { Lockup } from '../brand/Logo'
import Markdown from '../components/Markdown'
import { useAuth } from '../auth/AuthProvider'
import { LEGAL_DOCS, LEGAL_TITLES, acceptLegal, legalHref, legalPending, type LegalDoc, type Pending } from '../lib/legal'
import { legalText } from '../lib/legalText'
import { Spinner, errMsg } from '../ui'

/** The legal centre (/legal) and each document (/terms, /privacy, /legal/:doc), with Agree and continue when it is owed. */
export default function Legal({ doc: fixed }: { doc?: LegalDoc }) {
  const params = useParams()
  const doc = (fixed ?? params.doc) as LegalDoc | undefined
  const known = doc && (LEGAL_DOCS as readonly string[]).includes(doc) && doc !== 'guidelines' ? doc : undefined
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    document.title = `${known ? LEGAL_TITLES[known] : 'Legal'} · VYBE`
    if (!known) return
    setText(null)
    void legalText(known).then(t => {
      setText(t)
      requestAnimationFrame(() => { if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView() })
    })
  }, [known])

  return (
    <div className="pub legal" style={{ maxWidth: 760, paddingBottom: 140 }}>
      <header className="pub-nav"><Link to="/" aria-label="VYBE home"><Lockup height={18} /></Link><Link to="/legal" className="t-meta">All policies</Link></header>
      <main>
        {!known ? (
          <>
            <h1 className="t-title" style={{ marginBottom: 8 }}>Terms and policies</h1>
            <p className="notice" style={{ marginBottom: 20 }}>All documents here are drafts awaiting review by a South African attorney.</p>
            <ul className="consent-docs">
              {LEGAL_DOCS.map(d => <li key={d}><Link to={legalHref(d)}><FileText size={18} aria-hidden /> <span className="grow">{LEGAL_TITLES[d]}</span></Link></li>)}
            </ul>
          </>
        ) : text === null ? <Spinner /> : <article className="md"><Markdown text={text} /></article>}
      </main>
      {known && text !== null && <AgreeBar doc={known} />}
    </div>
  )
}

/** Shown on a document the signed-in member has not agreed to yet (the terms screen also covers the privacy policy). */
function AgreeBar({ doc }: { doc: LegalDoc }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [q] = useSearchParams()
  const [pending, setPending] = useState<Pending[]>([])
  const [agree, setAgree] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(false)
  const docs: LegalDoc[] = doc === 'terms' || doc === 'privacy' ? ['terms', 'privacy'] : [doc]
  useEffect(() => { if (uid) void legalPending(uid, docs).then(setPending) }, [uid, doc]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!uid || (!pending.length && !done)) return null
  const next = q.get('next')
  const go = async () => {
    setBusy(true); setErr('')
    try {
      await acceptLegal(uid, pending, doc === 'music' ? 'music' : 'terms_page'); setDone(true)
      nav(next && next.startsWith('/app') ? next : '/app', { replace: true })
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="agree-bar" role="region" aria-label="Agree to these terms">
      <label className="consent-check"><input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} />
        <span>I have read and agree to the {pending.map(p => p.title).join(' and ')}.</span></label>
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn primary" disabled={!agree || busy || done} onClick={() => void go()}>{busy ? 'Saving…' : 'Agree and continue'}</button>
    </div>
  )
}
