import { useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { DECLARATION_TEXT, DISPUTE_KIND, GAP_TEXT, eventText, money, relative, rpc, when, type Assessment, type Dispute, type Evidence, type Review, type Statement } from '../../lib/booking'
import { Empty, ErrorState, Field, Spinner, Tabs, errMsg, toast } from '../../ui'

interface QRow {
  id: string; booking_id: string; kind: string; status: Dispute['status']; opened_at: string; response_due_at: string | null; appeal_until: string | null; appeal_count: number; assigned_to: string | null
  title: string; fee_cents: number; held_cents: number; high_value: boolean; conflict: boolean; needs_second: boolean; reviewed_by_me: boolean
}
interface Case {
  booking: { id: string; title: string; venue: string; starts_at: string; ends_at: string; fee_cents: number; held_cents: number; held_fee_cents: number; status: string; policy: string; artist: string; client: string }
  terms: { version: number; body: string; sha256: string }; signatures: { role: string; signed_at: string }[]; events: { kind: string; at: string }[]
}
const toCents = (v: string) => Math.round(parseFloat(v.replace(',', '.')) * 100)

function CasePanel({ q, uid, onChange }: { q: QRow; uid: string | null; onChange: () => void }) {
  const data = useAsync(async () => {
    const [c, d, s, r, e, a] = await Promise.all([
      rpc<Case>('dispute_case', { p_dispute: q.id }),
      supabase.from('booking_disputes').select('*').eq('id', q.id).single(),
      supabase.from('dispute_statements').select('id,dispute_id,party,body,created_at').eq('dispute_id', q.id).order('id'),
      supabase.from('dispute_reviews').select('*').eq('dispute_id', q.id).order('id'),
      supabase.from('booking_evidence').select('id,kind,role,file_path,sha256,size_bytes,mime,note,captured_at,created_at,verification').eq('booking_id', q.booking_id).order('created_at'),
      rpc<Assessment>('delivery_assessment', { p_booking: q.booking_id }).catch(() => null),
    ])
    return { c, d: d.data as Dispute, s: (s.data ?? []) as Statement[], r: (r.data ?? []) as Review[], e: (e.data ?? []) as Evidence[], a }
  }, [q.id, q.status, q.assigned_to])
  const [busy, setBusy] = useState(false), [art, setArt] = useState(''), [ref, setRef] = useState(''), [fee, setFee] = useState('0'), [why, setWhy] = useState('')
  const run = async (f: () => Promise<unknown>, ok: string) => { setBusy(true); try { await f(); toast(ok); onChange(); data.reload() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  const open = async (p: string) => { const { data: s, error } = await supabase.storage.from('booking-evidence').createSignedUrl(p, 60); if (error || !s) return toast('Could not open that file'); window.open(s.signedUrl, '_blank', 'noopener') }
  if (data.loading && !data.data) return <Spinner />
  if (data.error) return <p className="error" role="alert">{data.error}</p>
  const { c, d, s, r, e, a } = data.data!
  const held = Number(c.booking.held_cents), heldFee = Number(c.booking.held_fee_cents)
  const mineToRule = d.status === 'in_review' && d.assigned_to === uid && !d.ruling
  const second = d.status === 'in_review' && Boolean(d.ruling?.needs_second) && !q.reviewed_by_me
  const preset = (artistShare: number) => { setArt(((held * artistShare) / 100 / 100).toFixed(2)); setRef(((held - Math.round(held * artistShare / 100)) / 100).toFixed(2)); setFee(artistShare === 0 ? (heldFee / 100).toFixed(2) : artistShare === 100 ? '0.00' : (Math.round(heldFee * (100 - artistShare) / 100) / 100).toFixed(2)) }
  const sum = (Number.isFinite(toCents(art)) ? toCents(art) : 0) + (Number.isFinite(toCents(ref)) ? toCents(ref) : 0)

  return (
    <div className="bk-case">
      <p><b>{c.booking.title}</b> · {c.booking.artist} for {c.booking.client} · {when(c.booking.starts_at)}</p>
      <p className="t-meta">Fee {money(Number(c.booking.fee_cents))} · held {money(held + heldFee)} ({money(held)} artist’s fee + {money(heldFee)} booking fee) · policy {c.booking.policy}</p>
      <details><summary>Signed terms (version {c.terms.version}, {c.terms.sha256.slice(0, 12)}…)</summary><pre className="bk-terms">{c.terms.body}</pre><p className="t-meta">Signed: {c.signatures.map(x => `${x.role} ${when(x.signed_at)}`).join(' · ') || 'nobody'}</p></details>
      {a && <div className="bk-box" style={{ margin: '8px 0' }}>
        <p className="t-meta">Planned {a.agreed_minutes} min · artist recorded {a.recorded_minutes ?? '—'} · client recorded {a.client_observed_minutes ?? '—'} · checked in: {a.checked_in ? 'yes' : 'no'}</p>
        <p className="t-meta">Artist: {a.artist_declaration ? DECLARATION_TEXT[a.artist_declaration] : 'silent'} · Client: {a.client_declaration ? DECLARATION_TEXT[a.client_declaration] : 'silent'}{a.witness_declarations.length ? ` · Witness: ${a.witness_declarations.map(w => DECLARATION_TEXT[w] ?? w).join(', ')}` : ''}</p>
        {a.gaps.length > 0 && <ul className="vf-list">{a.gaps.map(g => <li key={g}>{GAP_TEXT[g] ?? g}</li>)}</ul>}
      </div>}
      <h4 className="t-name">Evidence ({e.length})</h4>
      <ul className="vf-list">{e.map(x => <li key={x.id}><b>{x.role}</b> · {x.kind}{x.note ? ` · ${x.note}` : ''}{x.sha256 ? <> · <code>{x.sha256.slice(0, 10)}…</code></> : ''}{x.file_path && <> · <button className="link-btn" onClick={() => void open(x.file_path!)}>Open</button></>}</li>)}{!e.length && <li>None</li>}</ul>
      <h4 className="t-name">Statements</h4>
      <ul className="bk-statements">{s.map(x => <li key={x.id} className={`bk-st bk-st-${x.party}`}><b>{x.party}</b> · {when(x.created_at)}<p>{x.body}</p></li>)}{!s.length && <li className="t-meta">None yet</li>}</ul>
      <h4 className="t-name">Timeline</h4>
      <ol className="bk-timeline">{c.events.map((x, i) => <li key={i}><span>{eventText(x.kind)}</span><span className="t-meta">{when(x.at)}</span></li>)}</ol>
      {r.length > 0 && <><h4 className="t-name">Reviews so far</h4>{r.map(x => <div key={x.id} className="bk-box" style={{ marginBottom: 6 }}><p className="t-meta">{x.stage} · {x.outcome} · artist {money(Number(x.artist_cents))} · refund {money(Number(x.refund_cents))} + fee {money(Number(x.fee_refund_cents))}</p><p style={{ whiteSpace: 'pre-wrap' }}>{x.reasoning}</p></div>)}</>}

      {['open', 'appealed'].includes(d.status) && !q.conflict && !q.reviewed_by_me && <button className="btn primary" disabled={busy} onClick={() => void run(() => rpc('claim_dispute', { p_dispute: q.id }), 'Case assigned to you')}>Take this case</button>}
      {mineToRule && (
        <div className="bk-box" style={{ marginTop: 8 }}>
          <h4 className="t-name">Your ruling{q.high_value ? ' (high value: a second reviewer must agree)' : ''}</h4>
          <p className="t-meta">Divide exactly what is held: {money(held)} of the artist’s fee, and up to {money(heldFee)} of the booking fee can be refunded.</p>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}><button className="btn sm" onClick={() => preset(100)}>Pay the artist in full</button><button className="btn sm" onClick={() => preset(50)}>Split 50 / 50</button><button className="btn sm" onClick={() => preset(0)}>Refund the client in full</button></div>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div style={{ width: 150 }}><Field id="rl-a" label="To the artist (R)"><input id="rl-a" className="input" inputMode="decimal" value={art} onChange={x => setArt(x.target.value)} /></Field></div>
            <div style={{ width: 150 }}><Field id="rl-r" label="Refund to client (R)"><input id="rl-r" className="input" inputMode="decimal" value={ref} onChange={x => setRef(x.target.value)} /></Field></div>
            <div style={{ width: 170 }}><Field id="rl-f" label="Booking fee back (R)"><input id="rl-f" className="input" inputMode="decimal" value={fee} onChange={x => setFee(x.target.value)} /></Field></div>
          </div>
          {sum !== held && <p className="error" role="status">The artist’s share and the refund must add up to {money(held)} (now {money(sum)}).</p>}
          <Field id="rl-w" label="Your reasoning" hint="Both sides will read this. At least a couple of sentences."><textarea id="rl-w" className="input" rows={4} maxLength={4000} value={why} onChange={x => setWhy(x.target.value)} /></Field>
          <button className="btn primary" disabled={busy || sum !== held || why.trim().length < 30} onClick={() => void run(() => rpc('propose_ruling', { p_dispute: q.id, p_artist_cents: toCents(art), p_refund_cents: toCents(ref), p_fee_refund_cents: toCents(fee) || 0, p_reasoning: why.trim() }), 'Ruling recorded')}>Submit ruling</button>
        </div>)}
      {second && d.ruling && (
        <div className="bk-box" style={{ marginTop: 8 }}>
          <h4 className="t-name">Second review</h4>
          <p className="t-meta">Proposed: artist {money(Number(d.ruling.artist_cents))} · refund {money(Number(d.ruling.refund_cents))} + fee {money(Number(d.ruling.fee_refund_cents))}</p>
          <p style={{ whiteSpace: 'pre-wrap' }}>{d.ruling.reasoning}</p>
          <Field id="sr-w" label="Your reasoning"><textarea id="sr-w" className="input" rows={3} maxLength={4000} value={why} onChange={x => setWhy(x.target.value)} /></Field>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || why.trim().length < 30} onClick={() => void run(() => rpc('confirm_ruling', { p_dispute: q.id, p_agree: true, p_reasoning: why.trim() }), 'Ruling confirmed')}>I agree</button>
            <button className="btn danger ghost" disabled={busy || why.trim().length < 30} onClick={() => void run(() => rpc('confirm_ruling', { p_dispute: q.id, p_agree: false, p_reasoning: why.trim() }), 'Returned to the queue')}>I disagree</button>
          </div>
        </div>)}
      {d.status === 'ruled' && d.appeal_until && (Date.parse(d.appeal_until) <= Date.now()
        ? <button className="btn primary" disabled={busy} onClick={() => void run(() => rpc('execute_ruling', { p_dispute: q.id }), 'Ruling carried out')}>Carry out the ruling now</button>
        : <p className="notice">Appeal window open until {when(d.appeal_until)} ({relative(d.appeal_until)}). The scheduled sweep carries it out afterwards.</p>)}
    </div>
  )
}

/** Resolution Centre for reviewers: independent review of disputed bookings. The database refuses a reviewer who is connected to the booking, a ruling that does not divide exactly what is held, and money moving before the appeal window closes. */
export function Resolution() {
  const { uid } = useAuth()
  const q = useAsync(() => rpc<QRow[]>('dispute_queue'), [])
  const [sel, setSel] = useState<string | null>(null)
  if (q.loading && !q.data) return <Spinner />
  if (q.error) return <ErrorState message={/forbidden/.test(q.error) ? 'The Resolution Centre is for dispute reviewers. Ask an administrator to give you the dispute reviewer role.' : q.error} onRetry={q.reload} />
  const rows = q.data ?? []
  if (!rows.length) return <Empty title="No open disputes">When a booking is disputed it appears here.</Empty>
  const groups: [string, QRow[]][] = [
    ['Waiting for a reviewer', rows.filter(r => ['open', 'appealed'].includes(r.status))],
    ['In review', rows.filter(r => r.status === 'in_review')],
    ['Ruled (appeal window)', rows.filter(r => r.status === 'ruled')],
  ]
  return (
    <>
      {groups.map(([title, list]) => list.length > 0 && (
        <section key={title} className="bk-sec" aria-label={title}>
          <h2 className="t-section">{title} ({list.length})</h2>
          <div className="list">{list.map(r => (
            <div key={r.id} className="item bk-item">
              <button className="bk-item-btn" aria-expanded={sel === r.id} onClick={() => setSel(sel === r.id ? null : r.id)}>
                <span className="row between" style={{ gap: 8 }}><span className="t-name">{r.title}</span><span className="t-meta">{money(Number(r.held_cents))} held</span></span>
                <span className="t-meta">{DISPUTE_KIND[r.kind] ?? r.kind} · opened {relative(r.opened_at)}{r.appeal_count ? ' · appeal' : ''}{r.high_value ? ' · high value' : ''}{r.conflict ? ' · you are connected to this booking' : ''}{r.assigned_to === uid ? ' · yours' : ''}{r.needs_second ? ' · needs a second reviewer' : ''}</span>
              </button>
              {sel === r.id && !r.conflict && <CasePanel q={r} uid={uid} onChange={q.reload} />}
            </div>))}</div>
        </section>))}
    </>
  )
}

interface Claim { id: string; claimant: string; organization_id: string | null; claimed_name: string; identity_type: string; evidence_note: string; file_path: string | null; created_at: string; protected_identity: string | null }
interface Due { id: string; title: string; refund_due_cents: number; status: string; updated_at: string }
interface Cfg { enabled: boolean; buyer_fee_bps: number; release_hold_hours: number; high_value_cents: number; appeal_hours: number }

/** Administrators: name claims, refunds to record after paying them back through PayFast, reconciliation, the deadline sweep, and the settings (including the master switch). */
export function BookingsAdmin() {
  const [tab, setTab] = useState<'identity' | 'money' | 'settings'>('identity')
  const claims = useAsync(async () => {
    const { data, error } = await supabase.from('identity_claims').select('id,claimant,organization_id,claimed_name,identity_type,evidence_note,file_path,created_at,protected_identity').eq('status', 'pending').order('created_at')
    if (error) throw error
    const rows = (data ?? []) as Claim[]
    const [p, o] = await Promise.all([
      rows.length ? supabase.from('profiles').select('id,username').in('id', rows.map(r => r.claimant)) : Promise.resolve({ data: [] }),
      rows.some(r => r.organization_id) ? supabase.from('organizations').select('id,name,slug').in('id', rows.map(r => r.organization_id).filter(Boolean) as string[]) : Promise.resolve({ data: [] }),
    ])
    return { rows, people: Object.fromEntries(((p.data ?? []) as { id: string; username: string }[]).map(x => [x.id, x.username])), orgs: Object.fromEntries(((o.data ?? []) as { id: string; name: string }[]).map(x => [x.id, x.name])) }
  }, [])
  const dues = useAsync(async () => {
    const { data, error } = await supabase.from('artist_bookings').select('id,title,refund_due_cents,status,updated_at').gt('refund_due_cents', 0).is('refunded_at', null).order('updated_at')
    if (error) throw error
    return (data ?? []) as Due[]
  }, [])
  const cfg = useAsync(() => rpc<Cfg>('admin_booking_config'), [])
  const [busy, setBusy] = useState(false), [reason, setReason] = useState<Record<string, string>>({}), [role, setRole] = useState<Record<string, string>>({}), [refs, setRefs] = useState<Record<string, string>>({})
  const [form, setForm] = useState<Cfg | null>(null)
  const f = form ?? cfg.data
  const run = async (fn: () => Promise<unknown>, ok: string, after: () => void) => { setBusy(true); try { await fn(); toast(ok); after() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  const open = async (p: string) => { const { data: s, error } = await supabase.storage.from('booking-evidence').createSignedUrl(p, 60); if (error || !s) return toast('Could not open that file'); window.open(s.signedUrl, '_blank', 'noopener') }

  return (
    <>
      <Tabs value={tab} onChange={setTab} items={[{ id: 'identity', label: `Name claims${claims.data?.rows.length ? ` (${claims.data.rows.length})` : ''}` }, { id: 'money', label: `Refunds & checks${dues.data?.length ? ` (${dues.data.length})` : ''}` }, { id: 'settings', label: 'Settings' }]} />
      {tab === 'identity' && (claims.loading ? <Spinner /> : claims.error ? <ErrorState message={claims.error} onRetry={claims.reload} /> : !claims.data?.rows.length ? <Empty title="No claims waiting">New name claims appear here.</Empty> :
        <div className="list">{claims.data.rows.map(c => (
          <div key={c.id} className="item bk-item">
            <p className="t-name">{c.claimed_name} <span className="t-meta">· {c.identity_type.replace(/_/g, ' ')}</span></p>
            <p className="t-meta">By @{claims.data!.people[c.claimant] ?? 'member'}{c.organization_id ? ` for the page “${claims.data!.orgs[c.organization_id] ?? ''}”` : ''} · {when(c.created_at)}{c.protected_identity ? ' · matches an existing protected name' : ''}</p>
            {c.evidence_note && <p style={{ whiteSpace: 'pre-wrap' }}>{c.evidence_note}</p>}
            {c.file_path && <button className="link-btn" onClick={() => void open(c.file_path!)}>Open the document</button>}
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 8 }}>
              <div className="grow" style={{ minWidth: 200 }}><Field id={`cr-${c.id}`} label="Reason (the member sees this)"><input id={`cr-${c.id}`} className="input" maxLength={500} value={reason[c.id] ?? ''} onChange={x => setReason(r => ({ ...r, [c.id]: x.target.value }))} /></Field></div>
              <div style={{ width: 150 }}><Field id={`cro-${c.id}`} label="Approve as"><select id={`cro-${c.id}`} className="input" value={role[c.id] ?? 'artist'} onChange={x => setRole(r => ({ ...r, [c.id]: x.target.value }))}><option value="artist">The artist</option><option value="manager">A manager</option><option value="agent">An agent</option></select></Field></div>
              <button className="btn primary" style={{ marginBottom: 16 }} disabled={busy || (reason[c.id] ?? '').trim().length < 3} onClick={() => void run(() => rpc('admin_decide_identity_claim', { p_claim: c.id, p_approve: true, p_reason: reason[c.id], p_role: role[c.id] ?? 'artist' }), 'Approved', claims.reload)}>Approve</button>
              <button className="btn danger ghost" style={{ marginBottom: 16 }} disabled={busy || (reason[c.id] ?? '').trim().length < 3} onClick={() => void run(() => rpc('admin_decide_identity_claim', { p_claim: c.id, p_approve: false, p_reason: reason[c.id], p_role: 'artist' }), 'Rejected', claims.reload)}>Reject</button>
            </div>
          </div>))}</div>)}

      {tab === 'money' && <>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await rpc<{ raised: number }>('booking_reconcile'); toast(r.raised ? `${r.raised} problem(s) raised. See Finance → exceptions.` : 'Reconciliation is clean') }, 'Checked', () => {})}>Run reconciliation</button>
          <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await rpc<{ checked: number; changed: number; errors: number }>('admin_sweep_bookings'); toast(`Checked ${r.checked}, changed ${r.changed}, errors ${r.errors}`) }, 'Sweep finished', dues.reload)}>Run the deadline sweep now</button>
        </div>
        <h2 className="t-section">Refunds to pay back through PayFast</h2>
        <p className="t-meta" style={{ marginBottom: 8 }}>Pay each refund back in the PayFast dashboard, then record PayFast’s reference here. VYBE does not move money by itself.</p>
        {dues.loading ? <Spinner /> : dues.error ? <ErrorState message={dues.error} onRetry={dues.reload} /> : !dues.data?.length ? <Empty title="No refunds waiting">Refunds appear here after a cancellation, a ruling or a late payment.</Empty> :
          <div className="list">{dues.data.map(d => (
            <div key={d.id} className="item bk-item">
              <p className="t-name">{d.title} · {money(Number(d.refund_due_cents))}</p><p className="t-meta">{d.status.replace(/_/g, ' ')} · updated {relative(d.updated_at)}</p>
              <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                <div className="grow"><Field id={`rf-${d.id}`} label="PayFast refund reference"><input id={`rf-${d.id}`} className="input" maxLength={120} value={refs[d.id] ?? ''} onChange={x => setRefs(r => ({ ...r, [d.id]: x.target.value }))} /></Field></div>
                <button className="btn primary" style={{ marginBottom: 16 }} disabled={busy || !(refs[d.id] ?? '').trim()} onClick={() => void run(() => rpc('admin_mark_artist_booking_refunded', { p_booking: d.id, p_ref: refs[d.id] }), 'Recorded', dues.reload)}>Record refund paid</button>
              </div>
            </div>))}</div>}
      </>}

      {tab === 'settings' && (cfg.loading ? <Spinner /> : cfg.error ? <ErrorState message={cfg.error} onRetry={cfg.reload} /> : f && (
        <div className="bk-box">
          <p className="notice err" role="note" style={{ marginBottom: 12 }}>Keep this switch OFF until the legal and provider questions in <code>docs/protected-booking-spec.md</code> are settled (holding customers’ money, electronic signatures, cancellation terms, privacy).</p>
          <label className="row" style={{ gap: 10, alignItems: 'center', marginBottom: 12 }}><input type="checkbox" checked={f.enabled} onChange={x => setForm({ ...f, enabled: x.target.checked })} style={{ accentColor: 'var(--brand)', width: 20, height: 20 }} /><span><b>Protected booking is on</b> for everyone</span></label>
          <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div style={{ width: 190 }}><Field id="bc-fee" label="Booking fee paid by the client (%)" hint="0 to 30"><input id="bc-fee" className="input" inputMode="decimal" value={f.buyer_fee_bps / 100} onChange={x => setForm({ ...f, buyer_fee_bps: Math.round(Number(x.target.value) * 100) })} /></Field></div>
            <div style={{ width: 190 }}><Field id="bc-hold" label="Hold before release (hours)"><input id="bc-hold" className="input" inputMode="numeric" value={f.release_hold_hours} onChange={x => setForm({ ...f, release_hold_hours: Math.round(Number(x.target.value)) })} /></Field></div>
            <div style={{ width: 190 }}><Field id="bc-app" label="Appeal window (hours)"><input id="bc-app" className="input" inputMode="numeric" value={f.appeal_hours} onChange={x => setForm({ ...f, appeal_hours: Math.round(Number(x.target.value)) })} /></Field></div>
            <div style={{ width: 230 }}><Field id="bc-hv" label="Two reviewers from this fee (R)"><input id="bc-hv" className="input" inputMode="decimal" value={f.high_value_cents / 100} onChange={x => setForm({ ...f, high_value_cents: Math.round(Number(x.target.value) * 100) })} /></Field></div>
          </div>
          <button className="btn primary" disabled={busy} onClick={() => void run(() => rpc('admin_set_booking_config', { p_enabled: f.enabled, p_buyer_fee_bps: f.buyer_fee_bps, p_release_hold_hours: f.release_hold_hours, p_high_value_cents: f.high_value_cents, p_appeal_hours: f.appeal_hours }), 'Saved', () => { setForm(null); cfg.reload() })}>Save settings</button>
          <p className="t-meta" style={{ marginTop: 8 }}>The fee applies to new bookings only. Existing bookings keep the fee in their signed terms.</p>
        </div>))}
    </>
  )
}
