import { useState } from 'react'
import { Scale } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAsync } from '../../lib/hooks'
import { DISPUTE_KIND, canDispute, money, relative, rpc, when, type Booking, type Dispute, type Party, type Review, type Statement } from '../../lib/booking'
import { Field, Spinner, errMsg, toast } from '../../ui'
import { Section } from './parts'

const STATUS: Record<Dispute['status'], string> = { open: 'Waiting for a reviewer', in_review: 'A reviewer is looking at it', ruled: 'A ruling was made', appealed: 'Appealed. Waiting for a new reviewer', executed: 'Carried out', closed: 'Closed' }
const KINDS = ['non_delivery_claim', 'artist_no_show', 'delivery_claim', 'payment', 'other'] as const

/** Problems and how they are decided: statements from both sides, the reviewer’s reasoning, the appeal window and the outcome. */
export function DisputePanel({ b, party, onChange }: { b: Booking; party: Party; onChange: () => void }) {
  const data = useAsync(async () => {
    const { data: ds } = await supabase.from('booking_disputes').select('*').eq('booking_id', b.id).order('opened_at', { ascending: false })
    const list = (ds ?? []) as Dispute[]
    const cur = list[0]
    if (!cur) return { list, cur: null, statements: [] as Statement[], reviews: [] as Review[] }
    const [s, r] = await Promise.all([
      supabase.from('dispute_statements').select('id,dispute_id,party,body,created_at').eq('dispute_id', cur.id).order('id'),
      supabase.from('dispute_reviews').select('*').eq('dispute_id', cur.id).order('id'),
    ])
    return { list, cur, statements: (s.data ?? []) as Statement[], reviews: (r.data ?? []) as Review[] }
  }, [b.id, b.status, b.updated_at])
  const [busy, setBusy] = useState(false), [text, setText] = useState(''), [kind, setKind] = useState<string>('non_delivery_claim'), [reason, setReason] = useState(''), [appeal, setAppeal] = useState('')
  const run = async (f: () => Promise<unknown>, ok: string) => { setBusy(true); try { await f(); toast(ok); data.reload(); onChange() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  const d = data.data?.cur
  const live = d && ['open', 'in_review', 'ruled', 'appealed'].includes(d.status)
  if (data.loading && !data.data) return null
  if (!d && !canDispute(b)) return null

  return (
    <Section id="bk-disp" title="Problems and disputes">
      {!d && <>
        <p className="t-meta">If something went wrong, tell VYBE. The payment stays held while a reviewer who has no stake in this booking looks at the record and both sides’ statements.</p>
        <div className="stack" style={{ gap: 6 }} role="radiogroup" aria-label="What went wrong">
          {KINDS.map(k => <label key={k} className={`cp-opt${kind === k ? ' on' : ''}`}><input type="radio" name="dk" checked={kind === k} onChange={() => setKind(k)} style={{ accentColor: 'var(--brand)', width: 20, height: 20 }} /><span>{DISPUTE_KIND[k]}</span></label>)}
        </div>
        <Field id="dp-r" label="Describe what happened" hint="At least a sentence. The other side will see this."><textarea id="dp-r" className="input" rows={3} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} /></Field>
        <button className="btn danger" disabled={busy || reason.trim().length < 10} onClick={() => void run(() => rpc('raise_booking_dispute', { p_booking: b.id, p_kind: kind, p_reason: reason.trim() }), 'Sent to the Resolution Centre')}><Scale size={16} aria-hidden /> Raise a dispute</button>
      </>}
      {d && <>
        <p className={`notice ${d.status === 'executed' ? 'ok' : ''}`} role="status"><b>{STATUS[d.status]}.</b> {DISPUTE_KIND[d.kind] ?? d.kind}.{d.reason ? ` “${d.reason}”` : ''}
          {d.status === 'open' && d.response_due_at && <> Both sides can add statements until {when(d.response_due_at)} ({relative(d.response_due_at)}).</>}</p>
        <ul className="bk-statements" aria-label="Statements">
          {data.data!.statements.map(s => <li key={s.id} className={`bk-st bk-st-${s.party}`}><b>{s.party === 'artist' ? 'Artist' : s.party === 'client' ? 'Client' : s.party}</b> · {when(s.created_at)}<p>{s.body}</p></li>)}
        </ul>
        {['open', 'in_review', 'appealed'].includes(d.status) && <>
          <Field id="dp-s" label="Add a statement"><textarea id="dp-s" className="input" rows={3} maxLength={4000} value={text} onChange={e => setText(e.target.value)} /></Field>
          <button className="btn" disabled={busy || !text.trim()} onClick={() => void run(() => rpc('add_dispute_statement', { p_dispute: d.id, p_body: text.trim() }).then(() => setText('')), 'Statement added')}>Add statement</button>
          <p className="t-meta" style={{ marginTop: 6 }}>Statements cannot be edited or deleted. Add evidence in “The day” above.</p>
        </>}
        {data.data!.reviews.filter(r => r.outcome !== 'rejected').map(r => (
          <div key={r.id} className="bk-box" style={{ marginTop: 12 }}>
            <h3 className="t-name">{r.stage.startsWith('appeal') ? 'Appeal ruling (final)' : r.stage === 'second' ? 'Second reviewer agreed' : 'Reviewer’s ruling'}</h3>
            <p className="t-meta">Artist receives {money(r.artist_cents)} · Client is refunded {money(r.refund_cents)}{r.fee_refund_cents > 0 ? ` + ${money(r.fee_refund_cents)} booking fee` : ''}</p>
            <p style={{ whiteSpace: 'pre-wrap' }}>{r.reasoning}</p>
          </div>))}
        {d.status === 'ruled' && d.appeal_until && (
          <div className="notice" style={{ marginTop: 12 }}>
            {d.appeal_count === 0 && Date.parse(d.appeal_until) > Date.now()
              ? <>
                <p>The ruling is carried out {when(d.appeal_until)} ({relative(d.appeal_until)}) unless it is appealed. One appeal is allowed. It goes to reviewers who have not seen the case, and their ruling is final.</p>
                <Field id="dp-a" label={`Appeal as the ${party}`}><textarea id="dp-a" className="input" rows={3} maxLength={2000} value={appeal} onChange={e => setAppeal(e.target.value)} placeholder="Explain what the reviewer missed or got wrong" /></Field>
                <button className="btn" disabled={busy || appeal.trim().length < 20} onClick={() => void run(() => rpc('appeal_dispute', { p_dispute: d.id, p_reason: appeal.trim() }), 'Appeal sent')}>Appeal this ruling</button>
              </>
              : <p>This ruling is final and is being carried out.</p>}
          </div>)}
        {live && d.status === 'in_review' && <p className="t-meta" style={{ marginTop: 8 }}>A reviewer is working on it. You will be notified when they rule.</p>}
      </>}
      {data.loading && <Spinner />}
    </Section>
  )
}
