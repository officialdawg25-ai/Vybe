import { useRef, useState } from 'react'
import { BadgeCheck, Check, FileUp, MapPin, UserRound } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { uploadMedia } from '../../lib/media'
import { saveOrganiser, saveVenueProof, type SellerCheck } from '../../lib/trust'
import { Field, errMsg, toast } from '../../ui'
import './sellerchecks.css'

export const fileSha = async (f: File) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join('')
const STATE: Record<string, string> = { pending: 'Waiting for VYBE to check', verified: 'Verified', rejected: 'Changes needed', expired: 'Out of date: save again' }

function FilePick({ file, has, label, onPick }: { file: File | null; has: boolean; label: string; onPick: (f: File | null) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label={label} onChange={e => onPick(e.target.files?.[0] ?? null)} />
      <button type="button" className={`sc-file${file || has ? ' has' : ''}`} onClick={() => ref.current?.click()}>
        {file || has ? <Check size={18} aria-hidden /> : <FileUp size={18} aria-hidden />}<span><b>{label}</b><small>{file ? file.name : has ? 'On file. Tap to replace' : 'Required: a clear photo'}</small></span>
      </button>
    </>
  )
}

/**
 * Before paid tickets: who is organising (saved once, reused for every event) and the venue booking for this event.
 * The server requires both and VYBE checks them; nothing here approves anything.
 */
export function SellerChecks({ eventId, data, venue, locked, canSubmit, busy, onChanged, onSubmit }: {
  eventId: string; data: SellerCheck; venue: string; locked: boolean; canSubmit: boolean; busy: boolean; onChanged: () => void; onSubmit: () => void
}) {
  const c = data.credential, v = data.venue
  const okWho = Boolean(c && (c.status === 'verified' || c.status === 'pending')), okVenue = Boolean(v)
  const [open, setOpen] = useState<'who' | 'venue' | null>(!okWho ? 'who' : !okVenue && !locked ? 'venue' : null)
  return (
    <div className="sc">
      <Step n={1} icon={<UserRound size={18} aria-hidden />} title="Who is organising" done={okWho} open={open === 'who'} onToggle={() => setOpen(open === 'who' ? null : 'who')}
        summary={c ? `${c.legal_name} · ${STATE[c.status]}` : 'Saved once, used for all your events'}>
        {c?.status === 'rejected' && c.review_reason && <p className="notice err">VYBE: {c.review_reason}</p>}
        <Organiser eventId={eventId} data={data} onSaved={() => { setOpen(okVenue ? null : 'venue'); onChanged() }} />
      </Step>
      <Step n={2} icon={<MapPin size={18} aria-hidden />} title="This event’s venue booking" done={okVenue} open={open === 'venue'} onToggle={() => setOpen(open === 'venue' ? null : 'venue')}
        summary={v ? `${v.venue_name} · ref ${v.booking_ref}` : 'Needed for every new event'}>
        {locked ? <p className="t-meta">Locked while VYBE’s decision stands.</p> : <Venue eventId={eventId} data={data} venue={venue} onSaved={() => { setOpen(null); onChanged() }} />}
      </Step>
      {canSubmit && <button type="button" className="btn primary" disabled={busy || !okWho || !okVenue} onClick={onSubmit}>Submit for review</button>}
      <p className="t-meta">Only VYBE reviewers and this event’s managers can see these documents. False documents end ticket sales and the account.</p>
    </div>
  )
}

function Step({ n, icon, title, summary, done, open, onToggle, children }: { n: number; icon: React.ReactNode; title: string; summary: string; done: boolean; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section className={`sc-step${done ? ' done' : ''}`}>
      <button type="button" className="sc-head" aria-expanded={open} onClick={onToggle}>
        <span className="sc-n" aria-hidden>{done ? <BadgeCheck size={18} /> : n}</span>
        <span className="grow"><b>{title}</b><small>{summary}</small></span>{icon}
      </button>
      {open && <div className="sc-body">{children}</div>}
    </section>
  )
}

function Organiser({ eventId, data, onSaved }: { eventId: string; data: SellerCheck; onSaved: () => void }) {
  const { uid } = useAuth(), c = data.credential
  const [kind, setKind] = useState(c?.kind ?? 'individual')
  const [name, setName] = useState(c?.legal_name ?? ''), [reg, setReg] = useState(c?.registration_number ?? ''), [phone, setPhone] = useState(c?.phone ?? '')
  const [file, setFile] = useState<File | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return
    if (!file && !c) return setErr('Attach a photo of the proof document.')
    setBusy(true); setErr('')
    try {
      const path = file ? (await uploadMedia(uid!, file)).path : null
      await saveOrganiser(eventId, { kind, name, registration: reg, phone, path })
      toast('Organiser details saved'); setFile(null); onSaved()
    } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={save}>
      <div className="sc-seg" role="radiogroup" aria-label="Organising as">{(['individual', 'business'] as const).map(k => <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>{k === 'individual' ? 'Myself' : 'A business'}</button>)}</div>
      <Field id="sc-name" label={kind === 'business' ? 'Registered business name' : 'Your full name, as on your ID'}><input id="sc-name" className="input" required value={name} maxLength={120} onChange={e => setName(e.target.value)} /></Field>
      {kind === 'business' && <Field id="sc-reg" label="Registration number"><input id="sc-reg" className="input" required value={reg} maxLength={60} onChange={e => setReg(e.target.value)} placeholder="2020/123456/07" /></Field>}
      <Field id="sc-phone" label="Phone number VYBE can call"><input id="sc-phone" className="input" type="tel" required value={phone} maxLength={20} onChange={e => setPhone(e.target.value)} /></Field>
      <FilePick file={file} has={Boolean(c)} label={kind === 'business' ? 'Registration certificate' : 'Your ID or proof of address'} onPick={setFile} />
      {c?.status === 'verified' && <p className="t-meta">Changing anything sends your details to be checked again.</p>}
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save my details'}</button>
    </form>
  )
}

function Venue({ eventId, data, venue, onSaved }: { eventId: string; data: SellerCheck; venue: string; onSaved: () => void }) {
  const { uid } = useAuth(), v = data.venue
  const [name, setName] = useState(v?.venue_name ?? venue), [contact, setContact] = useState(v?.contact_name ?? ''), [phone, setPhone] = useState(v?.contact_phone ?? ''), [ref, setRef] = useState(v?.booking_ref ?? '')
  const [file, setFile] = useState<File | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return
    if (!file && !v) return setErr('Attach the venue’s written confirmation.')
    setBusy(true); setErr('')
    try {
      const path = file ? (await uploadMedia(uid!, file)).path : null
      await saveVenueProof(eventId, { venue: name, contact, phone, reference: ref, path, sha: file ? await fileSha(file) : '' })
      toast('Venue booking saved'); setFile(null); onSaved()
    } catch (x) { setErr(errMsg(x)) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={save}>
      <Field id="sv-name" label="Venue"><input id="sv-name" className="input" required value={name} maxLength={120} onChange={e => setName(e.target.value)} /></Field>
      <Field id="sv-contact" label="Who confirmed your booking"><input id="sv-contact" className="input" required value={contact} maxLength={120} onChange={e => setContact(e.target.value)} placeholder="Manager’s full name" /></Field>
      <Field id="sv-phone" label="Their phone number" hint="VYBE calls them. It can’t be your own number."><input id="sv-phone" className="input" type="tel" required value={phone} maxLength={20} onChange={e => setPhone(e.target.value)} /></Field>
      <Field id="sv-ref" label="Booking reference or invoice number"><input id="sv-ref" className="input" required value={ref} maxLength={80} onChange={e => setRef(e.target.value)} /></Field>
      <FilePick file={file} has={Boolean(v)} label="Booking confirmation or invoice" onPick={setFile} />
      {err && <p className="error" role="alert">{err}</p>}
      <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save venue booking'}</button>
    </form>
  )
}
