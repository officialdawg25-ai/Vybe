import { useEffect, useRef, useState } from 'react'
import { Camera, Check, UploadCloud } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { createFrameScanner } from '../../lib/qr'
import { DECLARATION_TEXT, GAP_TEXT, rpc, sha256Hex, when, type Assessment, type Booking, type Evidence, type Party } from '../../lib/booking'
import { BrandedQr } from '../tickets/BrandedQr'
import { Field, Spinner, errMsg, toast } from '../../ui'
import { Section } from './parts'

interface Milestone { kind: 'arrival' | 'start' | 'end'; role: Party; at: string }
interface Checkin { confirmed_at: string; method: string }
const KINDS = [['arrival', 'Arrived'], ['start', 'Started'], ['end', 'Ended']] as const
const MAX = 25 * 1024 * 1024

/** The artist's check-in code (60 seconds, tied to this booking), shown as a QR. A screenshot stops working. */
function ArtistCode({ id }: { id: string }) {
  const [token, setToken] = useState(''), [err, setErr] = useState(''), [on, setOn] = useState(false)
  useEffect(() => {
    if (!on) return
    let live = true, t = 0
    const go = async () => { try { const c = await rpc<{ token: string }>('request_checkin_challenge', { p_booking: id }); if (live) { setToken(c.token); setErr('') } } catch (e) { if (live) setErr(errMsg(e)) } if (live) t = window.setTimeout(go, 40_000) }
    void go()
    return () => { live = false; window.clearTimeout(t) }
  }, [on, id])
  return (
    <div>
      {!on ? <button className="btn primary" onClick={() => setOn(true)}>Show my check-in code</button> : (
        <div className="bk-qr">
          {token ? <BrandedQr value={token} size={220} label="Your check-in code for this booking" /> : <Spinner />}
          <p className="t-meta">Let the client scan this. It changes every minute and only works for this booking.</p>
          {err && <p className="error" role="alert">{err}</p>}
          <button className="btn ghost sm" onClick={() => { setOn(false); setToken('') }}>Hide</button>
        </div>)}
    </div>
  )
}

/** The client confirms the artist's arrival by scanning (or pasting) the artist's code. */
function ClientScan({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState(''), [busy, setBusy] = useState(false), [cam, setCam] = useState(false)
  const video = useRef<HTMLVideoElement>(null), busyRef = useRef(false)
  const submit = async (raw: string) => {
    const t = raw.trim(); if (!t || busyRef.current) return
    busyRef.current = true; setBusy(true)
    try { await rpc('confirm_checkin', { p_token: t, p_geo: null }); toast('Arrival confirmed'); setCam(false); onDone() } catch (e) { toast(errMsg(e)) } finally { busyRef.current = false; setBusy(false) }
  }
  useEffect(() => {
    if (!cam) return
    let stop = false, stream: MediaStream | null = null, timer = 0
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (video.current) { video.current.srcObject = stream; await video.current.play() }
        const { scan } = await createFrameScanner()
        const tick = async () => { if (stop || !video.current) return; const f = await scan(video.current); if (f) { await submit(f); return } timer = window.setTimeout(tick, 250) }
        void tick()
      } catch { toast('Camera not available. Paste the code instead.'); setCam(false) }
    })()
    return () => { stop = true; window.clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam])
  return (
    <div>
      {typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices) && <button className="btn primary" onClick={() => setCam(c => !c)}><Camera size={16} aria-hidden /> {cam ? 'Stop camera' : 'Scan the artist’s code'}</button>}
      {cam && <video ref={video} className="scan-video" playsInline muted aria-label="Camera preview for scanning the artist’s check-in code" />}
      <form className="row" style={{ alignItems: 'flex-end', gap: 8, marginTop: 8 }} onSubmit={e => { e.preventDefault(); void submit(code) }}>
        <div className="grow"><Field id="ci-code" label="Or paste the code"><input id="ci-code" className="input" autoComplete="off" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} /></Field></div>
        <button className="btn" style={{ marginBottom: 16 }} disabled={busy || !code.trim()}>Confirm</button>
      </form>
    </div>
  )
}

/** The day itself: arrival check-in, start and end times, each side's declaration, a witness, and evidence. Everything here is a record of what the parties said and uploaded; VYBE does not claim to have watched the performance. */
export function Service({ b, party, onChange }: { b: Booking; party: Party; onChange: () => void }) {
  const { uid } = useAuth()
  const started = Date.now() >= Date.parse(b.starts_at)
  const data = useAsync(async () => {
    const [m, c, e, w, a] = await Promise.all([
      supabase.from('booking_milestones').select('kind,role,at').eq('booking_id', b.id),
      supabase.from('booking_checkins').select('confirmed_at,method').eq('booking_id', b.id).maybeSingle(),
      supabase.from('booking_evidence').select('id,kind,role,file_path,sha256,size_bytes,mime,note,captured_at,created_at,verification').eq('booking_id', b.id).order('created_at'),
      supabase.from('booking_witnesses').select('user_id').eq('booking_id', b.id),
      rpc<Assessment>('delivery_assessment', { p_booking: b.id }).catch(() => null),
    ])
    const ids = ((w.data ?? []) as { user_id: string }[]).map(x => x.user_id)
    const names = ids.length ? ((await supabase.from('profiles').select('id,username').in('id', ids)).data ?? []) as { id: string; username: string }[] : []
    return { milestones: (m.data ?? []) as Milestone[], checkin: (c.data ?? null) as Checkin | null, evidence: (e.data ?? []) as Evidence[], witnesses: names, assessment: a }
  }, [b.id, b.status, b.updated_at])
  const [busy, setBusy] = useState(false), [decl, setDecl] = useState('delivered'), [detail, setDetail] = useState(''), [wit, setWit] = useState('')
  const [kind, setKind] = useState('photo'), [note, setNote] = useState('')
  const run = async (f: () => Promise<unknown>, ok: string) => { setBusy(true); try { await f(); toast(ok); data.reload(); onChange() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }

  const upload = async (file: File | undefined) => {
    if (!file || !uid) return
    if (file.size > MAX) return toast('Files can be up to 25 MB.')
    await run(async () => {
      const path = `${uid}/${b.id}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_').slice(-60)}`
      const sha = await sha256Hex(file)
      const up = await supabase.storage.from('booking-evidence').upload(path, file, { contentType: file.type || undefined, upsert: false })
      if (up.error) throw up.error
      await rpc('add_booking_evidence', { p_booking: b.id, p_kind: kind, p_file: path, p_sha256: sha, p_size: file.size, p_mime: file.type || null, p_note: note.trim(), p_captured: file.lastModified ? new Date(file.lastModified).toISOString() : null })
      setNote('')
    }, 'Evidence added')
  }
  const open = async (path: string) => { const { data: s, error } = await supabase.storage.from('booking-evidence').createSignedUrl(path, 60); if (error || !s) return toast('Could not open that file'); window.open(s.signedUrl, '_blank', 'noopener') }

  if (!['fully_secured', 'in_service', 'awaiting_confirmation', 'confirmed', 'disputed'].includes(b.status)) return null
  const d = data.data, a = d?.assessment
  const mine = d?.milestones.filter(m => m.role === party) ?? []
  const myDecl = party === 'artist' ? a?.artist_declaration : a?.client_declaration
  const canDeclare = ['in_service', 'awaiting_confirmation', 'confirmed', 'disputed'].includes(b.status) && started

  return (
    <Section id="bk-day" title="The day">
      {data.loading && !d ? <Spinner /> : <>
        <h3 className="t-name">Arrival</h3>
        {d?.checkin ? <p className="notice ok" role="status"><Check size={14} aria-hidden /> The artist’s arrival was confirmed by the client at {when(d.checkin.confirmed_at)}.</p>
          : b.status === 'fully_secured' ? (started ? (party === 'artist' ? <ArtistCode id={b.id} /> : <ClientScan onDone={() => { data.reload(); onChange() }} />) : <p className="t-meta">Check-in opens shortly before the start time.</p>)
          : <p className="t-meta">No arrival check-in was recorded.</p>}

        {['in_service', 'awaiting_confirmation'].includes(b.status) && <>
          <h3 className="t-name" style={{ marginTop: 16 }}>Times</h3>
          <p className="t-meta">Each side records the start and end separately. Differences are shown to a reviewer if there is a dispute.</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', margin: '8px 0' }}>
            {KINDS.map(([k, label]) => mine.some(m => m.kind === k) ? <span key={k} className="chip static">{label} {new Date(mine.find(m => m.kind === k)!.at).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}</span>
              : <button key={k} className="btn sm" disabled={busy} onClick={() => void run(() => rpc('record_milestone', { p_booking: b.id, p_kind: k }), `${label} recorded`)}>{label} now</button>)}
          </div>
        </>}

        {canDeclare && <>
          <h3 className="t-name" style={{ marginTop: 16 }}>How did it go?</h3>
          {myDecl && <p className="t-meta">You said: <b>{DECLARATION_TEXT[myDecl] ?? myDecl}</b>. You can add to it.</p>}
          <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="Your declaration">
            {Object.entries(DECLARATION_TEXT).map(([k, t]) => <label key={k} className={`cp-opt${decl === k ? ' on' : ''}`}><input type="radio" name="decl" checked={decl === k} onChange={() => setDecl(k)} style={{ accentColor: 'var(--brand)', width: 20, height: 20 }} /><span>{t}</span></label>)}
          </div>
          <Field id="dl-detail" label="Anything to add (optional)"><textarea id="dl-detail" className="input" rows={2} maxLength={2000} value={detail} onChange={e => setDetail(e.target.value)} /></Field>
          <button className="btn primary" disabled={busy} onClick={() => void run(() => rpc('declare_delivery', { p_booking: b.id, p_declaration: decl, p_detail: detail.trim() }).then(() => setDetail('')), 'Recorded')}>Confirm my answer</button>
          <p className="t-meta" style={{ marginTop: 6 }}>Money is only released when <b>both</b> sides say it was delivered. If you disagree, a reviewer looks at the record and decides. Saying nothing never releases it.</p>
        </>}

        {a && <div className="bk-box" style={{ marginTop: 16 }}>
          <h3 className="t-name">What the record shows</h3>
          <p className="t-meta">Planned {a.agreed_minutes} min{a.recorded_minutes != null ? ` · artist recorded ${a.recorded_minutes} min` : ''}{a.client_observed_minutes != null ? ` · client recorded ${a.client_observed_minutes} min` : ''}.</p>
          <p className="t-meta">Artist: {a.artist_declaration ? DECLARATION_TEXT[a.artist_declaration] : 'not yet said'} · Client: {a.client_declaration ? DECLARATION_TEXT[a.client_declaration] : 'not yet said'}</p>
          {a.gaps.length > 0 && <ul className="vf-list">{a.gaps.map(g => <li key={g}>{GAP_TEXT[g] ?? g}</li>)}</ul>}
          <p className="t-meta">{a.evidence_items} evidence item{a.evidence_items === 1 ? '' : 's'}. This is a record of what the two sides did and said on VYBE. It is not proof that a performance took place.</p>
        </div>}

        <h3 className="t-name" style={{ marginTop: 16 }}>Witness</h3>
        {d?.witnesses.length ? <p className="t-meta">Named witness: {d.witnesses.map(w => `@${w.username}`).join(', ')}</p> : <p className="t-meta">Optionally name someone independent who was there (not you, not the artist’s team).</p>}
        {!d?.witnesses.length && <form className="row" style={{ alignItems: 'flex-end', gap: 8 }} onSubmit={e => { e.preventDefault(); void run(() => rpc('add_booking_witness', { p_booking: b.id, p_username: wit.trim().replace(/^@/, '') }).then(() => setWit('')), 'Witness added') }}>
          <div className="grow"><Field id="wt" label="Their VYBE username"><input id="wt" className="input" autoCapitalize="none" value={wit} onChange={e => setWit(e.target.value)} /></Field></div>
          <button className="btn" style={{ marginBottom: 16 }} disabled={busy || !wit.trim()}>Add</button>
        </form>}

        <h3 className="t-name" style={{ marginTop: 16 }}>Evidence</h3>
        <p className="t-meta">Photos, video, audio or documents. Each file is fingerprinted when you add it and cannot be changed or removed afterwards. Both sides and any reviewer can see it; no one else can.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ width: 150 }}><Field id="ev-k" label="Type"><select id="ev-k" className="input" value={kind} onChange={e => setKind(e.target.value)}>{['photo', 'video', 'audio', 'document', 'message', 'other'].map(k => <option key={k} value={k}>{k}</option>)}</select></Field></div>
          <div className="grow" style={{ minWidth: 180 }}><Field id="ev-n" label="Note"><input id="ev-n" className="input" maxLength={300} value={note} onChange={e => setNote(e.target.value)} /></Field></div>
          <label className="btn" style={{ marginBottom: 16 }}><UploadCloud size={16} aria-hidden /> Add a file<input type="file" hidden accept="image/*,video/*,audio/*,application/pdf,text/plain" onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} /></label>
        </div>
        <ul className="vf-list" aria-label="Evidence">
          {d?.evidence.map(e => <li key={e.id}><b>{e.role}</b> · {e.kind}{e.note ? ` · ${e.note}` : ''} · {when(e.created_at)}{e.sha256 ? <> · <code title={e.sha256}>{e.sha256.slice(0, 10)}…</code></> : ''}{e.file_path && <> · <button className="link-btn" onClick={() => void open(e.file_path!)}>Open</button></>}</li>)}
          {!d?.evidence.length && <li>No evidence added yet.</li>}
        </ul>
      </>}
    </Section>
  )
}
