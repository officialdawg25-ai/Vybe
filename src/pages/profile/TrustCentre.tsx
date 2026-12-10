import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, BadgeCheck, Copy, FileText, Link2, Lock, Plus, ShieldCheck, UserRound } from 'lucide-react'
import { EvidenceItem } from '../../components/EvidenceItem'
import { useAsync } from '../../lib/hooks'
import { Empty, ErrorState, Sheet, Spinner, errMsg, toast } from '../../ui'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../auth/AuthProvider'
import {
  EVIDENCE_ACCEPT, EVIDENCE_MAX_MB, SCOPES, STATE_TEXT, STEP_TEXT, addEvidence, myVerification, requestVerification, scopeLabel, share, stopSharing, uploadEvidence, withdraw,
  type Credential, type Evidence, type Scope,
} from '../../lib/verify'

const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** Verification Centre: ask VYBE to check one specific thing, follow each step, and share what was checked only with whom you choose. */
export default function TrustCentre() {
  const v = useAsync(myVerification, [])
  const [asking, setAsking] = useState(false)
  const [sharing, setSharing] = useState<Credential | null>(null)
  const [more, setMore] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); toast(ok); v.reload() } catch (e) { toast(errMsg(e)) } }
  if (v.loading && !v.data) return <Spinner />
  if (v.error || !v.data) return <ErrorState message={v.error ?? 'Could not load'} onRetry={v.reload} />
  const d = v.data
  const open = d.requests.filter(r => ['submitted', 'in_review', 'more_info'].includes(r.state))
  const closed = d.requests.filter(r => !open.includes(r))
  return (
    <div className="tc">
      <header className="row" style={{ alignItems: 'center', marginBottom: 12 }}>
        <Link className="icon-btn" to="/app/profile/settings" aria-label="Back"><ArrowLeft size={22} /></Link><h1 className="t-title">Verification and sharing</h1>
      </header>
      <p className="t-support">Ask VYBE to check one thing at a time, like your role or your organisation. A person at VYBE reviews it. What’s checked shows on your profile only to the people you choose.</p>
      <p className="notice">The blue <b>VYBE Verified</b> tick is bought separately and does not check identity. These checks are different.</p>

      <section className="tc-sec" aria-labelledby="tc-cred">
        <h2 id="tc-cred" className="t-section">Your credentials</h2>
        {!d.credentials.length ? <p className="t-meta">None yet. When a request is approved, it shows here.</p> : (
          <ul className="tc-list">
            {d.credentials.map(c => (
              <li key={c.id} className={`tc-cred${c.valid ? '' : ' off'}`}>
                <ShieldCheck size={22} aria-hidden />
                <span className="grow"><b>{c.label}</b><small className="t-meta">{c.valid ? `Valid until ${date(c.expires_at)}` : c.revoked ? 'Revoked' : 'Expired'}</small></span>
                {c.valid && d.passport && <button className="btn sm" onClick={() => setSharing(c)}>Share</button>}
              </li>
            ))}
          </ul>
        )}
        <Link className="t-meta tc-link" to="/app/profile/settings/world">Choose who sees your credentials on your profile</Link>
      </section>

      {d.shares.some(s => !s.revoked && new Date(s.expires_at) > new Date()) && (
        <section className="tc-sec" aria-labelledby="tc-share">
          <h2 id="tc-share" className="t-section">Shared</h2>
          <ul className="tc-list">
            {d.shares.filter(s => !s.revoked && new Date(s.expires_at) > new Date()).map(s => {
              const c = d.credentials.find(x => x.id === s.credential_id)
              const url = s.token ? `${PUBLIC_ORIGIN}/app/passport/${s.token}` : ''
              return (
                <li key={s.id} className="tc-cred">
                  {s.audience === 'link' ? <Link2 size={20} aria-hidden /> : <UserRound size={20} aria-hidden />}
                  <span className="grow"><b>{c?.label ?? 'Credential'}</b><small className="t-meta">{s.audience === 'link' ? `Anyone with the link · opened ${s.views} time${s.views === 1 ? '' : 's'}` : `With ${s.target_name ?? 'someone'}`} · until {date(s.expires_at)}</small></span>
                  {url && <button className="icon-btn sm" aria-label="Copy the link" onClick={() => void navigator.clipboard?.writeText(url).then(() => toast('Link copied'))}><Copy size={16} /></button>}
                  <button className="btn sm" onClick={() => void run(() => stopSharing(s.id), 'Stopped sharing')}>Stop</button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section className="tc-sec" aria-labelledby="tc-req">
        <div className="row between"><h2 id="tc-req" className="t-section">Requests</h2>{d.enabled && <button className="btn sm primary" onClick={() => setAsking(true)}><Plus size={16} aria-hidden /> Ask for a check</button>}</div>
        {!d.enabled && <p className="notice" role="status">New requests are paused for now.</p>}
        {!d.requests.length ? <Empty title="No requests yet">Ask for one check at a time, with links or a reference that show it.</Empty> : (
          <ul className="tc-reqs">
            {[...open, ...closed].map(r => (
              <li key={r.id} className="tc-req">
                <div className="row between"><b>{scopeLabel(r.scope)}</b><span className={`tc-state s-${r.state}`}>{STATE_TEXT[r.state]}</span></div>
                <p>{r.claim}</p>
                {r.state === 'more_info' && r.note && <p className="notice"><b>VYBE asked:</b> {r.note}</p>}
                {r.state === 'rejected' && r.note && <p className="t-meta"><b>Reason:</b> {r.note}</p>}
                {r.evidence.length > 0 && <ul className="tc-ev">{r.evidence.map((e, i) => <EvidenceItem key={i} e={e} />)}</ul>}
                {r.purge_after && r.evidence.length > 0 && <p className="t-meta">Evidence is deleted on {date(r.purge_after)}.</p>}
                <ol className="tc-hist" aria-label="What happened">{r.history.map((h, i) => <li key={i}><span>{STEP_TEXT[h.step] ?? h.step}</span><time>{date(h.at)}</time></li>)}</ol>
                {open.includes(r) && (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {r.state !== 'in_review' && <button className="btn sm" onClick={() => setMore(r.id)}>Add evidence</button>}
                    <button className="btn sm" onClick={() => { if (confirm('Withdraw this request? Its evidence is deleted now.')) void run(() => withdraw(r.id), 'Withdrawn') }}>Withdraw</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="tc-sec t-meta" aria-label="How your information is handled">
        <p><Lock size={14} aria-hidden /> Only you and VYBE reviewers can see your requests and evidence. Files are kept in private storage only. Evidence is deleted 90 days after a decision, or straight away if you withdraw.</p>
        <p>VYBE does not collect ID documents, selfies or other biometric data. Personal ID checks will only be offered once an accredited identity provider is connected.</p>
      </section>

      {asking && <AskSheet onClose={() => setAsking(false)} onDone={() => { setAsking(false); v.reload() }} />}
      {more && <EvidenceSheet onClose={() => setMore(null)} onAdd={e => run(() => addEvidence(more, e), 'Added').then(() => setMore(null))} />}
      {sharing && <ShareSheet c={sharing} onClose={() => setSharing(null)} onDone={() => { setSharing(null); v.reload() }} />}
    </div>
  )
}

function EvidenceRow({ e, onChange }: { e: Evidence; onChange: (e: Evidence) => void }) {
  const { uid } = useAuth()
  const [pct, setPct] = useState<number | null>(null)
  const pick = async (f: File | undefined) => {
    if (!f) return
    if (!EVIDENCE_ACCEPT.split(',').includes(f.type)) return toast('Use a PDF, JPG, PNG or WebP file.')
    if (f.size > EVIDENCE_MAX_MB * 1024 * 1024) return toast(`Evidence files must be ${EVIDENCE_MAX_MB} MB or smaller.`)
    setPct(0)
    try { onChange({ kind: 'file', value: await uploadEvidence(uid!, f), name: f.name }) } catch (x) { toast(errMsg(x)) } finally { setPct(null) }
  }
  return (
    <div className="tc-evrow">
      <select className="select" aria-label="Kind of evidence" value={e.kind} onChange={x => onChange({ kind: x.target.value as Evidence['kind'], value: '' })}>
        <option value="link">Link (https)</option><option value="file">File (PDF or picture)</option><option value="reference">Someone who can confirm</option><option value="note">Note</option>
      </select>
      {e.kind === 'file'
        ? (e.value ? <span className="tc-file"><FileText size={16} aria-hidden /> {e.name ?? 'File added'}</span>
          : <label className="btn sm tc-file-pick">{pct !== null ? 'Uploading…' : 'Choose a file'}
              <input type="file" accept={EVIDENCE_ACCEPT} aria-label="Evidence file" disabled={pct !== null} onChange={x => void pick(x.target.files?.[0])} hidden /></label>)
        : <input className="input" aria-label="Evidence" value={e.value} maxLength={500} placeholder={e.kind === 'link' ? 'https://' : e.kind === 'reference' ? 'Name and how to reach them' : 'Anything that helps'} onChange={x => onChange({ ...e, value: x.target.value })} />}
    </div>
  )
}
const evOk = (e: Evidence) => e.kind === 'file' ? Boolean(e.value) : e.value.trim().length >= 3 && (e.kind !== 'link' || /^https:\/\/\S+$/i.test(e.value.trim()))

function AskSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [scope, setScope] = useState<Scope>('professional')
  const [claim, setClaim] = useState('')
  const [org, setOrg] = useState('')
  const [ev, setEv] = useState<Evidence[]>([{ kind: 'link', value: '' }])
  const [busy, setBusy] = useState(false)
  const { uid } = useAuth()
  const orgs = useAsync(async () => {
    const { data } = await supabase.from('organization_members').select('role, organizations:organization_id(id,name)').eq('user_id', uid!).eq('status', 'active').in('role', ['owner', 'admin'])
    return ((data ?? []) as unknown as { role: string; organizations: { id: string; name: string } | null }[]).filter(m => m.organizations).map(m => ({ ...m.organizations!, role: m.role }))
  }, [uid])
  const s = SCOPES.find(x => x.id === scope)!
  const filled = ev.filter(e => e.value.trim())
  const ok = !s.blocked && claim.trim().length >= 3 && filled.length > 0 && filled.every(evOk) && (scope !== 'organisation' || org)
  const send = async () => {
    setBusy(true)
    try { await requestVerification(scope, claim.trim(), filled.map(e => ({ kind: e.kind, value: e.value.trim() })), scope === 'organisation' ? org : null); toast('Sent. A person at VYBE will review it.'); onDone() }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet title="Ask for a check" onClose={onClose}>
      <div className="stack">
        <div className="tc-scopes" role="radiogroup" aria-label="What should VYBE check?">
          {SCOPES.map(x => (
            <button key={x.id} type="button" role="radio" aria-checked={scope === x.id} className={`tc-scope${scope === x.id ? ' on' : ''}`} onClick={() => setScope(x.id)}>
              <b>{x.label}</b><small>{x.blocked ? 'Not available yet' : x.text}</small>
            </button>
          ))}
        </div>
        {s.blocked ? <p className="notice" role="status">{s.blocked}</p> : <>
          <label className="field"><span>What should we confirm?</span><input className="input" value={claim} maxLength={200} onChange={e => setClaim(e.target.value)} placeholder={scope === 'professional' ? 'Sound engineer at Kwaito FM' : 'In one line'} /></label>
          {scope === 'organisation' && (
            <label className="field"><span>Organisation</span>
              <select className="select" value={org} onChange={e => setOrg(e.target.value)}>
                <option value="">Choose one you own or run</option>
                {(orgs.data ?? []).filter(o => ['owner', 'admin'].includes(o.role)).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select></label>
          )}
          <p className="t-meta">Evidence that shows it. For example: {s.example}. Links must start with https. Files (PDF or picture, up to {EVIDENCE_MAX_MB} MB) are kept in VYBE’s private storage, never public.</p>
          {ev.map((e, i) => <EvidenceRow key={i} e={e} onChange={n => setEv(ev.map((x, j) => (j === i ? n : x)))} />)}
          {ev.length < 10 && <button type="button" className="btn sm" onClick={() => setEv([...ev, { kind: 'link', value: '' }])}><Plus size={16} aria-hidden /> More evidence</button>}
          <p className="t-meta">Don’t add ID numbers, ID photos or bank details. We don’t need them for this.</p>
          <button className="btn primary" disabled={!ok || busy} onClick={() => void send()}><BadgeCheck size={18} aria-hidden /> Send for review</button>
        </>}
      </div>
    </Sheet>
  )
}

function EvidenceSheet({ onClose, onAdd }: { onClose: () => void; onAdd: (e: Evidence) => Promise<void> }) {
  const [e, setE] = useState<Evidence>({ kind: 'link', value: '' })
  return (
    <Sheet title="Add evidence" onClose={onClose}>
      <div className="stack"><EvidenceRow e={e} onChange={setE} /><button className="btn primary" disabled={!evOk(e)} onClick={() => void onAdd({ kind: e.kind, value: e.value.trim() })}>Add</button></div>
    </Sheet>
  )
}

function ShareSheet({ c, onClose, onDone }: { c: Credential; onClose: () => void; onDone: () => void }) {
  const [audience, setAudience] = useState<'person' | 'link'>('person')
  const [handle, setHandle] = useState('')
  const [days, setDays] = useState(30)
  const [link, setLink] = useState('')
  const go = async () => {
    try {
      let target: string | null = null
      if (audience === 'person') {
        const { data } = await supabase.from('profiles').select('id').eq('username', handle.trim().replace(/^@/, '').toLowerCase()).maybeSingle()
        if (!data) return toast('No one with that username')
        target = (data as { id: string }).id
      }
      const r = await share(c.id, audience, target, days)
      if (r.token) setLink(`${PUBLIC_ORIGIN}/app/passport/${r.token}`)
      else { toast('Shared'); onDone() }
    } catch (e) { toast(errMsg(e)) }
  }
  return (
    <Sheet title={`Share “${c.label}”`} onClose={link ? onDone : onClose}>
      {link ? (
        <div className="stack">
          <p>Anyone signed in to VYBE with this link sees this credential, your name and whether it’s still valid. Nothing else.</p>
          <input className="input" readOnly value={link} aria-label="Share link" onFocus={e => e.target.select()} />
          <button className="btn primary" onClick={() => void navigator.clipboard?.writeText(link).then(() => toast('Link copied'))}><Copy size={18} aria-hidden /> Copy link</button>
        </div>
      ) : (
        <div className="stack">
          <div className="chips" role="radiogroup" aria-label="Share with">
            <button type="button" role="radio" aria-checked={audience === 'person'} className="chip" onClick={() => setAudience('person')}>One person</button>
            <button type="button" role="radio" aria-checked={audience === 'link'} className="chip" onClick={() => setAudience('link')}>A private link</button>
          </div>
          {audience === 'person' && <label className="field"><span>Username</span><input className="input" value={handle} onChange={e => setHandle(e.target.value)} placeholder="@username" /></label>}
          <label className="field"><span>For how long</span>
            <select className="select" value={days} onChange={e => setDays(Number(e.target.value))}><option value={1}>1 day</option><option value={7}>A week</option><option value={30}>30 days</option><option value={90}>90 days</option></select></label>
          <p className="t-meta">You can stop sharing at any time.</p>
          <button className="btn primary" disabled={audience === 'person' && handle.trim().length < 2} onClick={() => void go()}>Share</button>
        </div>
      )}
    </Sheet>
  )
}
