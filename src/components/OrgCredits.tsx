import { Link } from 'react-router-dom'
import { useAsync, useSubmit } from '../lib/hooks'
import { confirmCredit, orgCredits } from '../lib/creator'
import { Empty, ErrorState, Spinner, errMsg, toast } from '../ui'

/** Credits creators have listed against this organisation; owners and admins confirm or withdraw them. */
export function OrgCredits({ orgId }: { orgId: string }) {
  const list = useAsync(() => orgCredits(orgId), [orgId])
  const [busy, submit] = useSubmit()
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data!.length) return <Empty title="No credits yet">When creators list work they did with you, it shows up here for you to confirm.</Empty>
  const act = (id: string, on: boolean) => submit(async () => { try { await confirmCredit(id, on); toast(on ? 'Confirmed' : 'Confirmation withdrawn'); list.reload() } catch (e) { toast(errMsg(e)) } })
  return (
    <ul className="list">{list.data!.map(x => (
      <li key={x.id} className="item row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="grow">
          <span className="t-name">{x.title}</span>
          <span className="t-meta" style={{ display: 'block' }}>{x.person ? <Link to={`/app/u/${x.person.username}`}>{x.person.display_name}</Link> : 'A creator'} · {x.role}{x.year ? ` · ${x.year}` : ''}{x.confirmed_at ? ' · confirmed' : ''}</span>
        </span>
        {x.confirmed_at
          ? <button className="btn sm" disabled={busy} onClick={() => act(x.id, false)}>Withdraw</button>
          : <button className="btn sm primary" disabled={busy} onClick={() => act(x.id, true)}>Confirm</button>}
      </li>))}</ul>
  )
}
