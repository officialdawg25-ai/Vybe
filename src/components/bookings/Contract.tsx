import { useState } from 'react'
import { FileText } from 'lucide-react'
import { dateOnly, rpc, type Booking, type Names, type Party, type Signature, type Terms } from '../../lib/booking'
import { ConfirmSheet } from '../ConfirmSheet'
import { Field, errMsg, toast } from '../../ui'
import { Section } from './parts'

const lineDiff = (a: string, b: string) => { const old = new Set(a.split('\n')); return b.split('\n').filter(l => l.trim() && !old.has(l)) }
const local = (iso: string) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16) }

/** The written terms, who signed which version (with its fingerprint), and the actions that apply while it is still being agreed. */
export function Contract({ b, party, terms, sigs, names, onChange }: { b: Booking; party: Party; terms: Terms[]; sigs: Signature[]; names: Names; onChange: () => void }) {
  const cur = terms.find(t => t.version === b.version), prev = terms.find(t => t.version === b.version - 1)
  const signed = sigs.filter(s => s.version === b.version)
  const mine = signed.some(s => s.role === party)
  const open = b.status === 'requested' || b.status === 'countered'
  const [edit, setEdit] = useState(false), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false)
  const [title, setTitle] = useState(b.title), [venue, setVenue] = useState(b.venue), [start, setStart] = useState(local(b.starts_at)), [hours, setHours] = useState(String((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 3600_000))
  const [fee, setFee] = useState(String(b.fee_cents / 100)), [notes, setNotes] = useState('')
  const act = async (f: () => Promise<unknown>, ok: string) => { setBusy(true); try { await f(); toast(ok); setEdit(false); onChange() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  if (!cur) return null
  const changes = prev ? lineDiff(prev.body, cur.body) : []
  const who = (s: Signature) => s.role === 'artist' ? names.orgs[b.artist_org]?.name ?? 'The artist' : names.people[b.client]?.display_name || names.people[b.client]?.username || 'The client'
  const download = () => { const u = URL.createObjectURL(new Blob([cur.body + `\n\nFingerprint (SHA-256): ${cur.sha256}\n`], { type: 'text/plain' })); const a = document.createElement('a'); a.href = u; a.download = `vybe-booking-terms-v${cur.version}.txt`; a.click(); URL.revokeObjectURL(u) }
  const cents = Math.round(parseFloat(fee.replace(',', '.')) * 100)

  return (
    <Section id="bk-terms" title={`Terms (version ${cur.version})`} aside={<button className="btn sm ghost" onClick={download}><FileText size={14} aria-hidden /> Save a copy</button>}>
      {changes.length > 0 && open && <div className="notice" style={{ marginBottom: 8 }}><b>What changed from the last version</b><ul className="vf-list">{changes.map(c => <li key={c}>{c}</li>)}</ul></div>}
      <pre className="bk-terms" tabIndex={0} aria-label="The booking terms">{cur.body}</pre>
      <p className="t-meta" style={{ margin: '6px 0' }}>Fingerprint (SHA-256): <code>{cur.sha256.slice(0, 16)}…{cur.sha256.slice(-8)}</code>. If these words are changed by anyone, the fingerprint no longer matches.</p>
      <ul className="vf-list" aria-label="Signatures">
        {signed.length === 0 ? <li>Nobody has signed this version yet.</li> : signed.map(s => <li key={s.role}>Signed by <b>{who(s)}</b> on {dateOnly(s.signed_at)} at {new Date(s.signed_at).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}</li>)}
      </ul>
      <p className="t-meta">A signature here means you confirmed these exact terms from your signed-in account. It is a simple electronic acceptance, recorded with the terms’ fingerprint and the time.</p>
      {open && !edit && (
        <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          {!mine && <button className="btn primary" disabled={busy} onClick={() => void act(() => rpc('accept_booking_terms', { p_booking: b.id, p_version: b.version }), 'Signed')}>Sign these terms</button>}
          <button className="btn" disabled={busy} onClick={() => setEdit(true)}>Suggest changes</button>
          <button className="btn danger ghost" disabled={busy} onClick={() => setConfirm(true)}>{party === 'client' ? 'Withdraw' : 'Decline'}</button>
        </div>)}
      {open && edit && (
        <div className="bk-box" style={{ marginTop: 12 }}>
          <h3 className="t-name">Suggest changes</h3>
          <p className="t-meta">This creates a new version. Anyone who signed the old one has to sign the new one.</p>
          <Field id="ct-t" label="What"><input id="ct-t" className="input" maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></Field>
          <Field id="ct-v" label="Venue"><input id="ct-v" className="input" maxLength={200} value={venue} onChange={e => setVenue(e.target.value)} /></Field>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div className="grow" style={{ minWidth: 200 }}><Field id="ct-s" label="Starts"><input id="ct-s" className="input" type="datetime-local" value={start} onChange={e => setStart(e.target.value)} /></Field></div>
            <div style={{ width: 110 }}><Field id="ct-h" label="Hours"><input id="ct-h" className="input" inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} /></Field></div>
            <div style={{ width: 140 }}><Field id="ct-f" label="Fee (R)"><input id="ct-f" className="input" inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} /></Field></div>
          </div>
          <Field id="ct-n" label="A note for the other side"><textarea id="ct-n" className="input" rows={2} maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || !Number.isFinite(cents) || cents < 10000 || !Number.isFinite(Date.parse(start))} onClick={() => void act(() => rpc('propose_booking_terms', {
              p_booking: b.id, p_title: title.trim(), p_venue: venue.trim(), p_starts: new Date(start).toISOString(), p_ends: new Date(Date.parse(start) + Number(hours) * 3600_000).toISOString(), p_fee_cents: cents, p_notes: notes.trim() }), 'New version sent')}>Send new version</button>
            <button className="btn ghost" onClick={() => setEdit(false)}>Cancel</button>
          </div>
        </div>)}
      {confirm && <ConfirmSheet title={party === 'client' ? 'Withdraw this request?' : 'Decline this booking?'} lead="Nothing has been paid, so nothing needs refunding."
        points={['The booking closes.', 'The other side is told.', 'You can always start a new request later.']} confirmLabel={party === 'client' ? 'Withdraw' : 'Decline'}
        onConfirm={() => act(() => rpc('decline_booking', { p_booking: b.id, p_reason: party === 'client' ? 'Withdrawn by the client' : 'Declined by the artist' }), 'Done')} onClose={() => setConfirm(false)} />}
    </Section>
  )
}
