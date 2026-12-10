import { useEffect } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ShieldAlert, ShieldCheck } from 'lucide-react'
import { useAsync } from '../lib/hooks'
import { Avatar, ErrorState, Spinner } from '../ui'
import { scopeLabel, viewPassport } from '../lib/verify'

const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '')

/** A credential someone shared with a private link: what it says, who holds it, whether it is valid now. */
export default function Passport() {
  const { token } = useParams()
  useEffect(() => { document.title = 'Shared credential · VYBE' }, [])
  const p = useAsync(() => viewPassport(token ?? ''), [token])
  if (p.loading) return <Spinner />
  if (p.error || !p.data) return <ErrorState message={p.error ?? 'Could not load'} onRetry={p.reload} />
  const d = p.data
  return (
    <div className="pp">
      {d.valid && d.holder ? (
        <div className="pp-card ok">
          <ShieldCheck size={36} aria-hidden />
          <h1>{d.label}</h1>
          <Link className="pp-who" to={`/app/u/${d.holder.username}`}><Avatar path={d.holder.avatar_path} name={d.holder.display_name ?? d.holder.username} uid={d.holder.id} /><b>{d.holder.display_name ?? d.holder.username}</b><span className="t-meta">@{d.holder.username}</span></Link>
          <dl>
            <dt>Checked by</dt><dd>VYBE ({scopeLabel(d.scope ?? '')})</dd>
            <dt>Issued</dt><dd>{date(d.issued_at)}</dd>
            <dt>Valid until</dt><dd>{date(d.expires_at)}</dd>
            <dt>Shared until</dt><dd>{date(d.shared_until)}</dd>
          </dl>
          <p className="t-meta">Valid right now. This confirms only what is named above.</p>
        </div>
      ) : (
        <div className="pp-card">
          <ShieldAlert size={36} aria-hidden />
          <h1>Not valid</h1>
          <p>{d.reason ?? 'This link was stopped or has expired.'}</p>
          {d.holder && <p className="t-meta">Held by @{d.holder.username}</p>}
        </div>
      )}
    </div>
  )
}
