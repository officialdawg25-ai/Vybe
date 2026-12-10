import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/hooks'
import { ErrorState, Spinner, errMsg, toast } from '../../ui'
import { SECTIONS, loadWorld, setAudience, type Audience, type Section } from '../../lib/verify'

const AUD: { v: Audience; label: string }[] = [{ v: 'everyone', label: 'Everyone' }, { v: 'friends', label: 'Friends' }, { v: 'only_me', label: 'Only me' }]

/** Who sees each part of your Personal World. Enforced by the server (profile_world), not just hidden here. */
export default function WorldPrivacy() {
  const { uid } = useAuth()
  const w = useAsync(() => loadWorld(uid!), [uid])
  const [saving, setSaving] = useState<Section | null>(null)
  const [local, setLocal] = useState<Partial<Record<Section, Audience>>>({})
  if (w.loading && !w.data) return <Spinner />
  if (w.error || !w.data) return <ErrorState message={w.error ?? 'Could not load'} onRetry={w.reload} />
  const aud = { experiences: 'friends', participation: 'friends', ...(w.data.audiences ?? {}), ...local } as Record<Section, Audience>
  const pick = async (s: Section, a: Audience) => {
    setSaving(s); setLocal(l => ({ ...l, [s]: a }))
    try { await setAudience(s, a); toast('Saved') } catch (e) { setLocal(l => ({ ...l, [s]: undefined })); toast(errMsg(e)) } finally { setSaving(null) }
  }
  return (
    <>
      <header className="row" style={{ alignItems: 'center', marginBottom: 12 }}>
        <Link className="icon-btn" to="/app/profile/settings" aria-label="Back"><ArrowLeft size={22} /></Link><h1 className="t-title">Your world on your profile</h1>
      </header>
      <p className="t-support">Choose who sees each part. Blocked people never see any of it. If you’re under 18, only friends see these, whatever you choose.</p>
      <ul className="wp-list">
        {SECTIONS.map(s => (
          <li key={s.id} className="wp-row">
            <div><b>{s.label}</b><small className="t-meta">{s.text}</small></div>
            <div className="wp-seg" role="radiogroup" aria-label={`Who sees your ${s.label.toLowerCase()}`}>
              {AUD.map(a => <button key={a.v} type="button" role="radio" aria-checked={aud[s.id] === a.v} disabled={saving === s.id} className={`wp-seg-b${aud[s.id] === a.v ? ' on' : ''}`} onClick={() => void pick(s.id, a.v)}>{a.label}</button>)}
            </div>
          </li>
        ))}
      </ul>
      <p className="t-meta" style={{ marginTop: 12 }}>You can also share a single credential with one person, whatever you choose here, from <Link to="/app/profile/settings/trust">Verification and sharing</Link>.</p>
    </>
  )
}
