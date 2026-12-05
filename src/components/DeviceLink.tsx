import { useEffect, useRef, useState } from 'react'
import { KeyRound, Loader2, ShieldCheck, Smartphone } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { isNative } from '../lib/native'
import { answerDeviceLink, cancelDeviceLink, checkDeviceLink, deviceHoldsKey, deviceLabel, pendingDeviceLinks, refreshChatKeys, requestDeviceLink, type LinkRequest, type LinkStatus } from '../lib/chatKeys'
import { Sheet, errMsg, toast } from '../ui'

/**
 * Shown in a chat on a NEW phone or browser (the account has a chat key this device does not hold yet). Instead of asking for
 * a passphrase, the device asks the member's other devices; it opens as soon as one of them taps Allow.
 */
export function NewDeviceBanner({ onUsePassphrase }: { onUsePassphrase: () => void }) {
  const { uid } = useAuth()
  const [code, setCode] = useState<string | null>(null)
  const [status, setStatus] = useState<LinkStatus | 'error'>('pending')
  const [err, setErr] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!uid) return
    let live = true, timer = 0
    setStatus('pending'); setErr('')
    const poll = async () => {
      if (!live) return
      if (document.visibilityState === 'visible') {
        try {
          const s = await checkDeviceLink(uid)
          if (!live) return
          setStatus(s)
          if (s !== 'pending') return            // approved: the chat unlocks itself (keys refresh); denied/expired: show the choice
        } catch (e) { if (live) { setStatus('error'); setErr(errMsg(e)) } return }
      }
      timer = window.setTimeout(poll, 3000)
    }
    requestDeviceLink(uid, deviceLabel(isNative))
      .then(r => { if (!live) return; setCode(r.code); timer = window.setTimeout(poll, 2500) })
      .catch(e => { if (live) { setStatus('error'); setErr(errMsg(e)) } })
    return () => { live = false; window.clearTimeout(timer) }
  }, [uid, attempt])

  const again = () => { if (uid) void cancelDeviceLink(uid).then(() => setAttempt(a => a + 1)) }
  return (
    <div className="dm-banner dlk-new" role="region" aria-label="Secure chat on this device" aria-live="polite">
      {status === 'pending' ? <>
        <p><b><Smartphone size={16} aria-hidden /> Open VYBE on your other phone or browser to unlock your chats here.</b> Tap <b>Allow</b> there and check that it shows this code:</p>
        <p className="dlk-code" aria-label={code ? `Code ${code}` : 'Getting a code'}>{code ?? <Loader2 className="spin" size={20} aria-hidden />}</p>
      </> : status === 'approved' ? (
        <p><b><ShieldCheck size={16} aria-hidden /> This device is now set up for secure chat.</b></p>
      ) : (
        <p><b>{status === 'denied' ? 'The request was refused on your other device.' : status === 'expired' ? 'The request timed out.' : 'Could not ask your other devices.'}</b>{err ? ` ${err}` : ''}</p>
      )}
      <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {status !== 'pending' && status !== 'approved' && <button className="btn primary" onClick={again}>Ask again</button>}
        <button className="btn" onClick={onUsePassphrase}><KeyRound size={16} aria-hidden /> Use passphrase or recovery key</button>
      </span>
    </div>
  )
}

/**
 * Lives in the app shell on every device that holds the chat key: when the member signs in on a new phone or browser, it asks
 * here whether to let that device open their secure chats. The key is sealed for that device only.
 */
export function DeviceLinkApprover() {
  const { uid } = useAuth()
  const [reqs, setReqs] = useState<LinkRequest[]>([])
  const [busy, setBusy] = useState(false)
  const skipped = useRef(new Set<string>())
  useEffect(() => {
    if (!uid) return
    let live = true
    const load = async () => {
      if (!(await deviceHoldsKey(uid))) { if (live) setReqs([]); return }
      const r = await pendingDeviceLinks(uid)
      if (live) setReqs(r.filter(x => !skipped.current.has(x.id)))
    }
    void load()
    const ch = supabase.channel(`device-links-${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_device_links', filter: `user_id=eq.${uid}` }, () => void load()).subscribe()
    const onVis = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onVis)
    return () => { live = false; document.removeEventListener('visibilitychange', onVis); void supabase.removeChannel(ch) }
  }, [uid])

  const req = reqs[0]
  if (!req || !uid) return null
  const close = () => { skipped.current.add(req.id); setReqs(r => r.slice(1)) }
  const answer = async (allow: boolean) => {
    setBusy(true)
    try { await answerDeviceLink(uid, req, allow); toast(allow ? 'Your new device can now open your secure chats' : 'Request refused'); refreshChatKeys() }
    catch (e) { toast(errMsg(e)) }
    finally { setBusy(false); close() }
  }
  return (
    <Sheet title="Allow your new device?" onClose={close}>
      <div className="stack" style={{ gap: 12 }}>
        <p className="e2-lead"><Smartphone size={20} aria-hidden /> <span><b>{req.label}</b> wants to open your secure chats.</span></p>
        <p className="t-support">Only allow it if you are signing in there right now and it shows the same code:</p>
        <p className="dlk-code" aria-label={`Code ${req.code}`}>{req.code}</p>
        <p className="e2-warn"><ShieldCheck size={18} aria-hidden /> Your chat key is sealed for that device only. VYBE cannot open it.</p>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary grow" disabled={busy} onClick={() => void answer(true)}>Allow</button>
          <button className="btn grow" disabled={busy} onClick={() => void answer(false)}>Not me</button>
        </div>
      </div>
    </Sheet>
  )
}
