import { useEffect, useMemo, useState } from 'react'
import { PayConsent } from '../components/PayConsent'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Radio, Ticket } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { PASS_LABEL, buyPass, cancelStage, fmtStageWhen, getStage, myPasses, reportStageIssue, setStagePrice, stageSales, type Pass, type Stage as StageRow } from '../lib/stage'
import { centsFromRand, pct } from '../lib/commercial'
import { money, newIdempotencyKey, submitCheckout, type Provider } from '../lib/tickets'
import { StreamRecapLink } from '../components/EventRecap'
import { Avatar, Empty, ErrorState, Field, Spinner, errMsg, toast } from '../ui'

/** VYBE STAGE: one paid live stage. Fans buy a pass here and enter the live room with it; the host sees what sold.
 *  A pass exists only once the payment provider's verified notification reached VYBE, so coming back from checkout
 *  shows "confirming" until the server says so. */
export default function Stage() {
  const { id } = useParams()
  const { uid } = useAuth()
  const [params] = useSearchParams()
  const d = useAsync(async () => {
    const s = await getStage(id!)
    if (!s) return null
    const isHost = s.host === uid
    return { s, isHost, passes: isHost ? await stageSales(s.id) : await myPasses(s.id, uid!) }
  }, [id, uid])
  const returned = params.get('order') && !params.get('cancelled')
  const holding = d.data?.passes.some(p => p.holder === uid && (p.status === 'active' || p.status === 'disputed'))
  const [checks, setChecks] = useState(0)
  useEffect(() => {
    if (!returned || !d.data || d.data.isHost || holding || checks >= 15) return
    const t = window.setTimeout(() => { setChecks(n => n + 1); d.reload() }, 4000)
    return () => window.clearTimeout(t)
  }, [returned, d.data, d.reload, holding, checks])
  useEffect(() => { if (d.data) document.title = `${d.data.s.title} · VYBE STAGE` }, [d.data])

  if (d.loading && !d.data) return <Spinner />
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />
  if (!d.data) return <Empty title="Stage not found" action={<Link className="btn" to="/app/live">Back to Live</Link>}>It may have been removed, or you may not have access.</Empty>
  const { s, isHost, passes } = d.data
  if (s.access !== 'paid') return <Empty title="This stream is free" action={<Link className="btn primary" to={`/app/live/${s.id}`}>Open the stream</Link>} />
  return (
    <div className="stack stage" style={{ gap: 16 }}>
      <Link to="/app/live" className="t-meta">← Live</Link>
      <header className="stack" style={{ gap: 4 }}>
        <span className={`t-meta st-when st-${s.status}`}><Radio size={14} aria-hidden /> VYBE STAGE · {fmtStageWhen(s)}</span>
        <h1 className="t-title">{s.title}</h1>
        <span className="t-support">Pass {money(s.price_cents!)}{s.visibility === 'friends' ? ' · Friends only' : ''}</span>
      </header>
      {s.profiles && <Link to={`/app/u/${s.profiles.username}?tab=work`} className="row card" style={{ gap: 10 }}>
        <Avatar path={s.profiles.avatar_path} name={s.profiles.display_name} /><span className="grow"><span className="t-meta" style={{ display: 'block' }}>Host</span><span className="t-name">{s.profiles.display_name}</span></span>
      </Link>}
      {(s.status === 'live' || s.status === 'ended') && <div className="row"><StreamRecapLink streamId={s.id} isHost={isHost} happened={s.status === 'ended' || s.status === 'live'} /></div>}
      {isHost ? <HostPanel s={s} sales={passes} reload={d.reload} /> : <FanPanel s={s} passes={passes} returned={Boolean(returned)} order={params.get('order')} checks={checks} cancelled={Boolean(params.get('cancelled'))} reload={d.reload} recheck={() => { setChecks(0); d.reload() }} />}
    </div>
  )
}

function FanPanel({ s, passes, returned, order, checks, cancelled, reload, recheck }: { s: StageRow; passes: Pass[]; returned: boolean; order: string | null; checks: number; cancelled: boolean; reload: () => void; recheck: () => void }) {
  const [busy, submit] = useSubmit()
  const [provider, setProvider] = useState<Provider>('payfast')
  const [issue, setIssue] = useState('')
  const [open, setOpen] = useState(false)
  const key = useMemo(() => newIdempotencyKey(), [])
  const [agreed, setAgreed] = useState(false)
  const held = passes.find(p => p.status === 'active' || p.status === 'disputed')
  const past = passes.filter(p => p !== held)
  const running = s.status === 'scheduled' || s.status === 'live'
  const pay = () => submit(async () => { try { submitCheckout(await buyPass(s.id, provider, key)) } catch (e) { toast(errMsg(e)) } })
  const report = (p: Pass) => submit(async () => { try { await reportStageIssue(p.id, issue); toast('Reported. VYBE will review it.'); setOpen(false); reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <div className="stack" style={{ gap: 12 }}>
      {held && <section className="card stack st-pass" style={{ gap: 8 }} aria-label="Your pass">
        <span className="t-name"><Ticket size={18} aria-hidden /> {PASS_LABEL[held.status]} · {money(held.price_cents)}</span>
        {held.status === 'disputed' && <p className="notice" style={{ margin: 0 }}>You reported: “{held.issue_note}”. The host’s payment is on hold while VYBE reviews it.</p>}
        {running && <Link className="btn primary st-enter" to={`/app/live/${s.id}`}>{s.status === 'live' ? 'Enter the stage' : 'Open the stage (waits for the host)'}</Link>}
        {held.status === 'active' && (s.status === 'live' || s.status === 'ended') && (open
          ? <div className="stack" style={{ gap: 8 }}><Field id="st-i" label="What went wrong?"><textarea id="st-i" className="input" rows={3} maxLength={1000} value={issue} onChange={e => setIssue(e.target.value)} /></Field>
              <div className="row" style={{ gap: 8 }}><button className="btn danger" disabled={busy} onClick={() => report(held)}>Report problem</button><button className="btn ghost" onClick={() => setOpen(false)}>Back</button></div></div>
          : <button className="btn ghost" onClick={() => setOpen(true)}>Report a problem</button>)}
      </section>}
      {past.map(p => <p key={p.id} className="notice" style={{ margin: 0 }}>{PASS_LABEL[p.status]}: {money(p.price_cents)}{p.status === 'refunded' && p.refund_ref ? ` (reference ${p.refund_ref})` : ''}{p.status === 'refund_due' ? '. VYBE refunds it to how you paid.' : ''}</p>)}
      {!held && returned && running && (checks < 15
        ? <p className="notice" role="status">Confirming your payment with the provider… Your pass appears here when it is confirmed.</p>
        : <div className="notice stack" role="status" style={{ gap: 8 }}>
            <span>The payment hasn’t been confirmed yet. If you were charged, your pass appears here once the provider confirms it. Don’t pay again: a second payment for the same stage is refunded.</span>
            {order && /^[0-9a-f-]{36}$/i.test(order) && <span className="t-meta">Order reference: {order.slice(0, 8).toUpperCase()}</span>}
            <button className="btn" onClick={recheck}>Check again</button>
          </div>)}
      {!held && cancelled && running && <p className="notice">Payment was cancelled. You can try again.</p>}
      {!held && running && (
        <section className="card stack" style={{ gap: 10 }} aria-labelledby="st-buy">
          <h2 id="st-buy" className="t-section">Get a pass · {money(s.price_cents!)}</h2>
          <div className="chips" role="radiogroup" aria-label="Payment method">
            {(['payfast', 'ozow'] as Provider[]).map(p => <button key={p} type="button" role="radio" aria-checked={provider === p} className={`chip${provider === p ? ' on' : ''}`} onClick={() => setProvider(p)}>{p === 'payfast' ? 'Card (PayFast)' : 'Instant EFT (Ozow)'}</button>)}
          </div>
          <PayConsent kind="pass" agreed={agreed} onAgreed={setAgreed} disabled={busy} />
          <button className="btn primary" disabled={busy || !agreed} onClick={pay}>Pay securely</button>
          <span className="t-meta">No fee is added: VYBE’s commission comes out of the host’s share. If the stage is cancelled, or the host never goes live, you get a full refund.</span>
        </section>
      )}
      {!held && !running && !past.length && <p className="notice">{s.status === 'ended' ? 'This stage has ended.' : 'This stage was cancelled.'}</p>}
    </div>
  )
}

function HostPanel({ s, sales, reload }: { s: StageRow; sales: Pass[]; reload: () => void }) {
  const [busy, submit] = useSubmit()
  const [price, setPrice] = useState('')
  const sold = sales.filter(p => p.status === 'active' || p.status === 'disputed')
  const refunds = sales.filter(p => p.status === 'refund_due' || p.status === 'refunded')
  const net = sold.reduce((n, p) => n + p.host_net_cents, 0)          // stored per pass by the server
  const commission = sold.reduce((n, p) => n + p.commission_cents, 0)
  const rate = sold[0]?.commission_bps
  const act = (fn: () => Promise<unknown>, ok: string) => submit(async () => { try { await fn(); toast(ok); reload() } catch (e) { toast(errMsg(e)) } })
  const reprice = () => { const c = centsFromRand(price); if (c == null || c < 1000 || c > 500000) return toast('Set a price between R10 and R5 000'); act(() => setStagePrice(s.id, c), 'Price updated') }
  return (
    <div className="stack" style={{ gap: 12 }}>
      {(s.status === 'scheduled' || s.status === 'live') && <Link className="btn primary" to={`/app/live/${s.id}/host`}>{s.status === 'live' ? 'Back to your stage' : 'Go live'}</Link>}
      <section className="card stack" style={{ gap: 6 }} aria-label="Sales">
        <div className="row"><span className="grow">Passes sold</span><strong>{sold.length}</strong></div>
        {sold.length > 0 && <>
          <div className="row t-meta"><span className="grow">VYBE commission{rate != null ? ` (${pct(rate)})` : ''}</span><span>−{money(commission)}</span></div>
          <div className="row"><span className="grow">You receive</span><strong>{money(net)}</strong></div>
        </>}
        {refunds.length > 0 && <div className="row t-meta"><span className="grow">Refunded or being refunded</span><span>{refunds.length}</span></div>}
        <span className="t-meta">The money joins your Earnings balance after you’ve gone live, the stage has ended and the hold period has passed. If you cancel, or never go live, every pass is refunded in full.</span>
      </section>
      {s.status === 'scheduled' && sold.length === 0 && (
        <div className="row" style={{ gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <Field id="st-p" label="Change the pass price (rand)" hint="Possible until someone buys a pass"><input id="st-p" className="input" inputMode="decimal" style={{ maxWidth: 140 }} value={price} onChange={e => setPrice(e.target.value)} placeholder={String((s.price_cents ?? 0) / 100)} /></Field>
          <button className="btn" disabled={busy} onClick={reprice}>Save price</button>
        </div>
      )}
      {s.status === 'scheduled' && <button className="btn ghost" disabled={busy} onClick={() => {
        if (window.confirm(sold.length ? `Cancel “${s.title}”? All ${sold.length} pass holders will be refunded in full.` : `Cancel “${s.title}”?`)) act(() => cancelStage(s.id), 'Stage cancelled')
      }}>Cancel stage</button>}
    </div>
  )
}
