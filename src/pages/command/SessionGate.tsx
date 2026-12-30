import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { signOutThisTab } from '../../lib/session'
import { ErrorState, Field, Spinner, errMsg, toast } from '../../ui'
import { useMe } from './kit'

/** Shown in place of the administration when the session is not strong or fresh enough. */
export function SessionGate() {
  const { me, reload } = useMe()
  const go = useNavigate()
  const second = me.mfa_required && me.aal !== 'aal2'
  return <main className="portal-main cc-gate"><h1 className="t-title">{second ? 'Confirm it’s you' : 'Sign in again'}</h1>
    <p>{second ? 'VYBE Administration asks for a code from your authenticator app.' : `Administrators sign in again after ${me.reauth_hours} hours.`}</p>
    {second ? <SecondFactor onDone={reload} /> : <button className="btn primary" onClick={() => void signOutThisTab().then(ok => ok && go('/admin', { replace: true }))}>Sign out and in again</button>}
  </main>
}

/** Codes from an authenticator app, through Supabase Auth: set up, confirm, remove. */
export function SecondFactor({ onDone, manage }: { onDone: () => void; manage?: boolean }) {
  const f = useAsync(async () => { const { data, error } = await supabase.auth.mfa.listFactors(); if (error) throw error; return data.totp.filter(x => x.status === 'verified') }, [])
  const [setup, setSetup] = useState<{ id: string; qr: string; secret: string } | null>(null)
  const [code, setCode] = useState(''), [err, setErr] = useState(''), [busy, run] = useSubmit()
  useEffect(() => { setErr('') }, [code])
  if (f.error) return <ErrorState message={f.error} onRetry={f.reload} />
  if (!f.data) return <Spinner />
  const have = f.data[0]
  const begin = () => run(async () => {
    setErr('')
    const old = await supabase.auth.mfa.listFactors()
    for (const x of old.data?.all ?? []) if (x.factor_type === 'totp' && x.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: x.id })
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Authenticator app' })
    if (error) setErr(errMsg(error)); else setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
  })
  const verify = (id: string) => run(async () => {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: id, code: code.replace(/\s/g, '') })
    if (error) { setErr(errMsg(error)); return }
    setSetup(null); setCode(''); toast('Confirmed'); f.reload(); onDone()
  })
  const form = (id: string) => <form onSubmit={e => { e.preventDefault(); void verify(id) }}><Field id="mfa-code" label="6-digit code"><input id="mfa-code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={e => setCode(e.target.value)} /></Field>
    <button className="btn primary" disabled={busy || code.replace(/\D/g, '').length !== 6}>Confirm</button></form>
  return <div className="cc-mfa">
    {setup ? <><p>Scan this with an authenticator app, then enter the code it shows.</p><img src={setup.qr} alt="QR code for your authenticator app" width={180} height={180} /><p className="t-meta">Can’t scan? Enter this key: <code>{setup.secret}</code></p>{form(setup.id)}</>
      : have ? manage ? <><p>An authenticator app protects your account.</p><button className="btn" disabled={busy} onClick={() => { if (confirm('Remove the authenticator app from your account? You may lose access to the administration.')) void run(async () => { const { error } = await supabase.auth.mfa.unenroll({ factorId: have.id }); if (error) setErr(errMsg(error)); else { f.reload(); onDone() } }) }}>Remove it</button></> : form(have.id)
      : <><p>You don’t have an authenticator app on this account yet.</p><button className="btn primary" disabled={busy} onClick={() => void begin()}>Set one up</button></>}
    {err && <p className="error" role="alert">{err}</p>}
  </div>
}
