import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { BadgeCheck } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { POLICY_TEXT, feePercent, money, rpc, sha256Hex, type Eligibility, type Policy } from '../../lib/booking'
import { Field, Spinner, errMsg, toast } from '../../ui'
import { Row, Section } from './parts'

const REASON: Record<string, string> = {
  platform_off: 'Protected booking is not switched on for VYBE yet.', wrong_kind: 'Only artist pages can take bookings.', restricted: 'This page is restricted while VYBE reviews a safety concern. Contact support.',
  identity_not_verified: 'Verify that this is really you (or that you represent them). Claim the name below.', identity_review_pending: 'A look-alike name is being reviewed by VYBE. You will be told the result.',
  profile_incomplete: 'Fill in your services and fees below.', cancellation_policy_missing: 'Choose a cancellation policy below.', payout_beneficiary_not_verified: 'Add and verify your payout bank account in the Finance tab. Payments are only released to a verified account.',
  booking_not_switched_on: 'Turn on “Take bookings” below when you are ready.',
}
const TYPES: [string, string][] = [['individual_artist', 'An artist, DJ or performer (myself)'], ['public_figure', 'A public figure'], ['manager', 'I manage or represent them'], ['company', 'A company'], ['brand', 'A brand'], ['institution', 'An institution'], ['government', 'A government body']]
interface Claim { id: string; claimed_name: string; identity_type: string; status: string; review_reason: string; created_at: string }
interface Profile { services: string[]; min_fee_cents: number; lead_time_days: number; deposit_bps: number; cancellation_policy: Policy | null; booking_enabled: boolean }

/** Organisation dashboard → Bookings: can this page take protected bookings, what is still missing, the booking terms, and the name claim. */
export function ArtistSetup({ orgId, orgName }: { orgId: string; orgName: string }) {
  const { uid } = useAuth()
  const st = useAsync(() => rpc<Eligibility>('booking_status', { p_org: orgId }), [orgId])
  const prof = useAsync(async () => {
    const { data } = await supabase.from('artist_booking_profiles').select('services,min_fee_cents,lead_time_days,deposit_bps,cancellation_policy,booking_enabled').eq('organization_id', orgId).maybeSingle()
    return (data ?? null) as Profile | null
  }, [orgId])
  const claims = useAsync(async () => {
    const { data } = await supabase.from('identity_claims').select('id,claimed_name,identity_type,status,review_reason,created_at').eq('organization_id', orgId).order('created_at', { ascending: false }).limit(10)
    return (data ?? []) as Claim[]
  }, [orgId])
  const [services, setServices] = useState(''), [minFee, setMinFee] = useState('1000'), [lead, setLead] = useState('7'), [dep, setDep] = useState('33'), [policy, setPolicy] = useState<Policy>('moderate'), [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [cName, setCName] = useState(orgName), [cType, setCType] = useState('individual_artist'), [cNote, setCNote] = useState(''), [cFile, setCFile] = useState<File | null>(null)
  useEffect(() => {
    const p = prof.data; if (!p) return
    setServices(p.services.join(', ')); setMinFee(String(p.min_fee_cents / 100)); setLead(String(p.lead_time_days)); setDep(String(Math.round(p.deposit_bps / 100))); if (p.cancellation_policy) setPolicy(p.cancellation_policy); setOn(p.booking_enabled)
  }, [prof.data])

  const save = async () => {
    setBusy(true)
    try {
      await rpc('save_booking_profile', { p_org: orgId, p_services: services.split(',').map(s => s.trim()).filter(Boolean), p_min_fee_cents: Math.round(parseFloat(minFee.replace(',', '.')) * 100) || 0, p_lead_days: Math.round(Number(lead)) || 7, p_deposit_bps: Math.round(Number(dep) * 100), p_policy: policy, p_enabled: on })
      toast('Saved'); st.reload(); prof.reload()
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const claim = async () => {
    if (!uid) return
    setBusy(true)
    try {
      let path: string | null = null
      if (cFile) {
        if (cFile.size > 10 * 1024 * 1024) throw new Error('The document can be up to 10 MB.')
        path = `${uid}/identity/${Date.now()}-${cFile.name.replace(/[^\w.-]+/g, '_').slice(-60)}`
        await sha256Hex(cFile)
        const up = await supabase.storage.from('booking-evidence').upload(path, cFile, { contentType: cFile.type || undefined })
        if (up.error) throw up.error
      }
      await rpc('submit_identity_claim', { p_org: orgId, p_name: cName.trim(), p_type: cType, p_note: cNote.trim(), p_file: path })
      toast('Sent to VYBE for review'); setCNote(''); setCFile(null); claims.reload(); st.reload()
    } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }

  const el = st.data
  return (
    <>
      <Section id="as-st" title="Protected bookings">
        {st.loading ? <Spinner /> : st.error ? <p className="error" role="alert">{st.error}</p> : el && <>
          {el.cta === 'book'
            ? <p className="notice ok" role="status"><BadgeCheck size={16} aria-hidden style={{ verticalAlign: '-3px' }} /> <b>{orgName} can take protected bookings.</b> People see a Book button on this page. They pay a {feePercent(el.buyer_fee_bps)} booking fee on top of your fee. You receive your full agreed fee.</p>
            : <div className="notice" role="status"><b>Not taking bookings yet.</b><ul className="vf-list">{el.reasons.length ? el.reasons.map(r => <li key={r}>{REASON[r] ?? r}</li>) : <li>{REASON.platform_off}</li>}</ul></div>}
          <p className="t-meta" style={{ marginTop: 8 }}>Bookings for this page: <Link to="/app/artist-bookings" style={{ textDecoration: 'underline' }}>open Bookings</Link>.</p>
        </>}
      </Section>
      <Section id="as-set" title="Your booking terms">
        <Field id="as-sv" label="What you offer" hint="Separate with commas, e.g. DJ set, Live band, MC"><input id="as-sv" className="input" value={services} onChange={e => setServices(e.target.value)} /></Field>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <div style={{ width: 150 }}><Field id="as-mf" label="Minimum fee (R)"><input id="as-mf" className="input" inputMode="decimal" value={minFee} onChange={e => setMinFee(e.target.value)} /></Field></div>
          <div style={{ width: 150 }}><Field id="as-ld" label="Notice (days)"><input id="as-ld" className="input" inputMode="numeric" value={lead} onChange={e => setLead(e.target.value)} /></Field></div>
          <div style={{ width: 150 }}><Field id="as-dp" label="Deposit (%)" hint="10 to 100"><input id="as-dp" className="input" inputMode="numeric" value={dep} onChange={e => setDep(e.target.value)} /></Field></div>
        </div>
        <Field id="as-po" label="Cancellation policy" hint="Shown to clients and written into every booking’s terms."><select id="as-po" className="input" value={policy} onChange={e => setPolicy(e.target.value as Policy)}>{(['flexible', 'moderate', 'strict'] as Policy[]).map(p => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></Field>
        <p className="t-meta" style={{ marginBottom: 8 }}>{POLICY_TEXT[policy]}</p>
        <label className="row" style={{ gap: 10, alignItems: 'center', margin: '8px 0' }}><input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} style={{ accentColor: 'var(--brand)', width: 20, height: 20 }} /><span>Take bookings on this page</span></label>
        <button className="btn primary" disabled={busy} onClick={() => void save()}>Save booking terms</button>
        <p className="t-meta" style={{ marginTop: 8 }}>You are paid after the service is confirmed by both sides (or a reviewer decides), through your verified payout account. If you cancel, the client is refunded in full.</p>
      </Section>
      <Section id="as-id" title="Your name">
        <p className="t-meta">Bookings only work for names VYBE has verified, so nobody can book a fake page. Claim your name once. VYBE reviews it and may ask for a document.</p>
        {claims.data && claims.data.length > 0 && <ul className="vf-list" aria-label="Your claims">{claims.data.map(c => <li key={c.id}><b>{c.claimed_name}</b> · {c.status}{c.review_reason ? ` · ${c.review_reason}` : ''}</li>)}</ul>}
        <Field id="ic-n" label="Name you are claiming"><input id="ic-n" className="input" maxLength={80} value={cName} onChange={e => setCName(e.target.value)} /></Field>
        <Field id="ic-t" label="Who is this?"><select id="ic-t" className="input" value={cType} onChange={e => setCType(e.target.value)}>{TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        <Field id="ic-o" label="Anything that shows it is you" hint="Links to your other profiles, press, a booking agency page…"><textarea id="ic-o" className="input" rows={3} maxLength={2000} value={cNote} onChange={e => setCNote(e.target.value)} /></Field>
        <Field id="ic-f" label="A document (optional)" hint="An ID or letter of authority. Only VYBE’s reviewers can open it."><input id="ic-f" type="file" accept="image/*,application/pdf" onChange={e => setCFile(e.target.files?.[0] ?? null)} /></Field>
        <button className="btn" disabled={busy || cName.trim().length < 2} onClick={() => void claim()}>Send claim to VYBE</button>
      </Section>
      <div className="bk-box"><Row k="Booking fee (paid by the client)" v={el ? feePercent(el.buyer_fee_bps) : '…'} /><Row k="Example: a R10 000 fee" v={el ? `client pays ${money(10000_00 + Math.round(10000_00 * el.buyer_fee_bps / 10000))}; you receive ${money(10000_00)}` : '…'} /></div>
    </>
  )
}
