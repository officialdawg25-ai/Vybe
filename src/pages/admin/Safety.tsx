import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAsync } from '../../lib/hooks'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../../ui'
import { timeAgo } from '../../lib/format'
import {
  ACTION_LABEL, MOD_REASONS, appealDecide, appealQueue, modDecide, modQueue, reasonLabel, safetyBank, safetySettings, setSafetySettings,
  type AccountAction, type AppealRow, type CaseRow, type ItemAction, type SafetySettings,
} from '../../lib/safety'

const WHY: Record<CaseRow['reason'], string> = {
  scan_flag: 'Flagged by the automatic check', scan_failed: 'The automatic check could not run', report: 'Reported', appeal: 'Appealed', staff: 'Opened by staff',
}
const link = (c: { entity_type: string; entity_id: string; content: CaseRow['content'] }) =>
  c.entity_type === 'post' ? `/app/posts/${c.entity_id}` : c.entity_type === 'comment' && c.content?.post_id ? `/app/posts/${c.content.post_id}` : c.entity_type === 'profile' ? `/app/u/${c.entity_id}` : null

function Content({ c }: { c: CaseRow | AppealRow }) {
  const media = c.content?.media?.length ? c.content.media : c.content?.media_path ? [{ path: c.content.media_path, type: c.content.media_type ?? 'file' }] : []
  const to = link(c)
  return (
    <>
      <blockquote className="notice" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{c.content?.text || '(no text)'}</blockquote>
      <p className="t-meta">
        {c.entity_type}{c.content?.state ? ` · ${c.content.state}` : ''}
        {media.length > 0 && ` · ${media.length} ${media.length === 1 ? media[0].type : 'attachments'}`}
        {c.content?.audio_path && ' · voice clip'}{c.content?.video_path && ' · video reply'}
        {to && <> · <Link to={to} target="_blank" rel="noreferrer">Open it</Link> (staff can see it in any state)</>}
      </p>
    </>
  )
}

function Decide({ c, admin, done }: { c: CaseRow; admin: boolean; done: () => void }) {
  const [action, setAction] = useState<ItemAction>(c.entity_type === 'post' || c.entity_type === 'comment' ? (c.content?.state === 'pending' ? 'publish' : 'remove') : 'dismiss')
  const [reason, setReason] = useState(c.reason === 'scan_flag' && c.signals.some(s => s.categories.includes('S4') || s.categories.includes('child_sexual')) ? 'child_safety' : 'other')
  const [note, setNote] = useState('')
  const [account, setAccount] = useState<AccountAction | ''>('')
  const [days, setDays] = useState(7)
  const [hold, setHold] = useState(c.legal_hold)
  const [busy, setBusy] = useState(false)
  const item = c.entity_type === 'post' || c.entity_type === 'comment'
  const go = async () => {
    setBusy(true)
    try { await modDecide(c.id, action, reason, note, account || null, account && account !== 'warn' ? days : null, hold); toast('Decision recorded'); done() }
    catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="mod-decide">
      <label className="field"><span>Decision</span>
        <select value={action} onChange={e => setAction(e.target.value as ItemAction)}>
          {item && <option value="publish">Publish (it’s fine)</option>}
          {item && <option value="limit">Limit (keep out of Home, Reels, Discover)</option>}
          {item && <option value="remove">Remove (kept for appeal and evidence)</option>}
          {item && c.content?.state === 'removed' && <option value="restore">Restore</option>}
          <option value="dismiss">No action on the item</option>
          <option value="escalate">Escalate (keep open, high priority)</option>
        </select>
      </label>
      <label className="field"><span>Reason</span>
        <select value={reason} onChange={e => setReason(e.target.value)}>{MOD_REASONS.map(r => <option key={r} value={r}>{reasonLabel(r)}</option>)}</select>
      </label>
      <label className="field"><span>Note the member will see{action === 'remove' || action === 'limit' ? ' (required)' : ''}</span>
        <textarea rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} placeholder="Which guideline, in plain words" />
      </label>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label className="field" style={{ minWidth: 160 }}><span>Account</span>
          <select value={account} onChange={e => setAccount(e.target.value as AccountAction | '')}>
            <option value="">No account action</option>
            <option value="warn">Warning</option>
            <option value="limit_posting">Pause posting</option>
            {admin && <option value="suspend">Suspend (admins)</option>}
          </select>
        </label>
        {account && account !== 'warn' && <label className="field" style={{ width: 110 }}><span>Days (0 = until lifted)</span><input type="number" min={0} max={3650} value={days} onChange={e => setDays(Number(e.target.value))} /></label>}
      </div>
      <label className="row" style={{ minHeight: 36 }}><input type="checkbox" checked={hold} onChange={e => setHold(e.target.checked)} /> <span>Legal hold (keep evidence for the legal contact)</span></label>
      <button className="btn primary sm" disabled={busy || ((action === 'remove' || action === 'limit') && !note.trim())} onClick={go}>{busy ? 'Saving…' : 'Record decision'}</button>
    </div>
  )
}

export function CasesTab({ tab, admin }: { tab: 'open' | 'closed' | 'held'; admin: boolean }) {
  const q = useAsync(() => modQueue(tab), [tab])
  const [openId, setOpenId] = useState<string | null>(null)
  if (q.loading) return <Spinner />
  if (q.error) return <ErrorState message={q.error.includes('mod_queue') ? 'Needs database update 80.' : q.error} onRetry={q.reload} />
  if (!q.data?.length) return <Empty title={tab === 'open' ? 'No open cases' : 'Nothing here'}>{tab === 'open' ? 'Reports, flagged posts and failed checks appear here.' : 'Cases appear here once decided.'}</Empty>
  return (
    <div className="list">{q.data.map(c => (
      <div key={c.id} className={`item stack mod-case p-${c.priority}`} style={{ gap: 6 }}>
        <div className="t-meta"><b className={`mod-pri p-${c.priority}`}>{c.priority}</b> · {WHY[c.reason]}{c.reports > 0 && ` · ${c.reports} report${c.reports === 1 ? '' : 's'}`} · {timeAgo(c.created_at)}{c.legal_hold && ' · legal hold'}</div>
        {c.user && <p className="t-meta">By <Link to={`/app/u/${c.user.username ?? c.user.id}`} target="_blank" rel="noreferrer">@{c.user.username ?? '…'}</Link>{c.user.past > 0 && ` · ${c.user.past} earlier action${c.user.past === 1 ? '' : 's'}`}{c.user.restriction && ` · ${ACTION_LABEL[c.user.restriction]}`}</p>}
        <Content c={c} />
        {c.signals.length > 0 && <p className="t-meta">Automatic check: {c.signals.map(s => `${s.source} ${s.verdict}${s.categories.length ? ` (${s.categories.join(', ')})` : ''}`).join(' · ')}</p>}
        {c.report_reasons.length > 0 && <p className="t-meta">Reports: {c.report_reasons.map(r => `“${r}”`).join(' · ')}</p>}
        {c.history.length > 0 && <p className="t-meta">History: {c.history.map(h => `${ACTION_LABEL[h.action] ?? h.action} (${reasonLabel(h.reason)}${h.auto ? ', automatic' : ''}) ${timeAgo(h.at)}`).join(' · ')}</p>}
        {c.status === 'open' && (openId === c.id ? <Decide c={c} admin={admin} done={() => { setOpenId(null); q.reload() }} />
          : <div className="row"><button className="btn sm" onClick={() => setOpenId(c.id)}>Decide</button></div>)}
      </div>))}
    </div>
  )
}

function AppealCard({ a, done }: { a: AppealRow; done: () => void }) {
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (overturn: boolean) => {
    setBusy(true)
    try { await appealDecide(a.appeal, overturn, reply); toast(overturn ? 'Overturned' : 'Upheld'); done() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <div className="item stack" style={{ gap: 6 }}>
      <p className="t-meta"><b>@{a.user.username ?? '…'}</b> appealed “{ACTION_LABEL[a.action] ?? a.action}: {reasonLabel(a.reason)}” · {timeAgo(a.created_at)}</p>
      {a.note && <p className="t-meta">Original note: {a.note}</p>}
      <p style={{ whiteSpace: 'pre-wrap' }}>“{a.body}”</p>
      <Content c={a} />
      {a.decided_by_me && <p className="notice">You made the original decision. Another moderator should review this (admins can override).</p>}
      <label className="field"><span>Reply the member will see</span><textarea rows={2} maxLength={1000} value={reply} onChange={e => setReply(e.target.value)} /></label>
      <div className="row"><button className="btn sm" disabled={busy || !reply.trim()} onClick={() => go(false)}>Uphold</button><button className="btn sm primary" disabled={busy || !reply.trim()} onClick={() => go(true)}>Overturn</button></div>
    </div>
  )
}

export function AppealsTab() {
  const q = useAsync(appealQueue, [])
  if (q.loading) return <Spinner />
  if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />
  if (!q.data?.length) return <Empty title="No open appeals">Members can appeal a removal, limit or account action within 30 days.</Empty>
  return <div className="list">{q.data.map(a => <AppealCard key={a.appeal} a={a} done={q.reload} />)}</div>
}

export function SafetySettingsCard({ admin }: { admin: boolean }) {
  const s = useAsync(safetySettings, [])
  const [busy, setBusy] = useState(false)
  if (s.loading) return <Spinner />
  if (s.error || !s.data) return <ErrorState message={s.error ?? 'Needs database update 80.'} onRetry={s.reload} />
  const set = async (p: Parameters<typeof setSafetySettings>[0]) => {
    setBusy(true); try { await setSafetySettings(p); await s.reload() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const d = s.data
  return (
    <section className="card stack" style={{ gap: 10 }} aria-labelledby="sf-settings">
      <h2 id="sf-settings" className="t-section">Safety settings</h2>
      <label className="row" style={{ minHeight: 44 }}>
        <input type="checkbox" checked={d.screen_new} disabled={!admin || busy} onChange={e => {
          if (e.target.checked && !confirm('Every new post and comment will wait until the automatic check passes. If the check can’t run, they keep waiting. Switch on?')) return
          void set({ screen_new: e.target.checked })
        }} />
        <span>Check every new post and comment before anyone else sees it</span>
      </label>
      <p className="t-meta">{d.screen_new ? 'On. Waiting items are checked by VYBE Intelligence; anything it can’t clear waits for a person here.' : 'Off. New posts publish straight away; reports still open cases here.'}</p>
      {d.bank_overflow !== undefined && <BankOverflow d={d} admin={admin} busy={busy} set={set} />}
      <dl className="learn-list">
        <div><dt>Legal contact</dt><dd>{d.legal_contact || 'Not set'}</dd></div>
        <div><dt>Reports that limit an item</dt><dd>{d.report_limit} people in 24 hours</dd></div>
        <div><dt>Automatic tries</dt><dd>{d.max_attempts}, then a person decides</dd></div>
      </dl>
      {!admin && <p className="t-meta">Only admins change these.</p>}
    </section>
  )
}

/**
 * Screening past the free daily Neurons, paid from the credit bank (migration 79). Off by default: the bank records free
 * capacity VYBE didn't use, and Cloudflare doesn't carry that over, so this is real usage above the free allowance.
 */
function BankOverflow({ d, admin, busy, set }: { d: SafetySettings; admin: boolean; busy: boolean; set: (p: Partial<SafetySettings>) => Promise<void> }) {
  const bank = useAsync(safetyBank, [])
  const [max, setMax] = useState(String(d.bank_overflow_max ?? 20000))
  const n = (x: number) => new Intl.NumberFormat().format(Math.round(x))
  return (
    <div className="stack" style={{ gap: 6 }}>
      <label className="row" style={{ minHeight: 44 }}>
        <input type="checkbox" checked={Boolean(d.bank_overflow)} disabled={!admin || busy} onChange={e => {
          if (e.target.checked && !confirm('When today’s free 10,000 Neurons are used up, screening will keep checking posts with banked credits, up to the daily ceiling below.\n\nCloudflare bills Neurons above the free 10,000 a day on the Workers Paid plan. On the free plan those checks are refused, and the posts wait for a person.\n\nSwitch on?')) return
          void set({ bank_overflow: e.target.checked })
        }} />
        <span>When the free daily Neurons run out, keep checking with banked credits</span>
      </label>
      <p className="t-meta">{d.bank_overflow
        ? 'On. Past the free 10,000 a day, checks are paid from the bank and recorded there. Cloudflare may bill this usage.'
        : 'Off. When the free daily Neurons run out, new posts wait until the next day or until a person clears them.'}</p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="t-meta row" style={{ gap: 6 }} htmlFor="sf-bank-max">Daily ceiling (Neurons)
          <input id="sf-bank-max" className="input" style={{ width: 130 }} inputMode="numeric" value={max} disabled={!admin || busy} onChange={e => setMax(e.target.value.replace(/\D/g, ''))} />
        </label>
        <button className="btn sm" disabled={!admin || busy || Number(max) === d.bank_overflow_max || Number(max) > 1000000} onClick={() => void set({ bank_overflow_max: Number(max) })}>Save ceiling</button>
      </div>
      {bank.data && <p className="t-meta">Bank: {n(bank.data.balance)} Neurons available · screening used {n(bank.data.today)} today, {n(bank.data.last_30_days)} in 30 days.</p>}
    </div>
  )
}
