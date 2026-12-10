import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Search } from 'lucide-react'
import { publicDiscussions, type Discussion } from '../lib/discussions'
import { DiscussionCard } from '../components/discover/Discussions'
import { Empty, ErrorState, Spinner, errMsg } from '../ui'
import { ui } from '../lib/engagement'

const PAGE = 20

/** All active public conversations, with search across the posts and their comments (migration 89). */
export default function Discussions() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const [draft, setDraft] = useState(q)
  const [rows, setRows] = useState<Discussion[] | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = async (offset: number) => {
    setBusy(true); setError(null)
    try {
      const page = await publicDiscussions({ q, limit: PAGE, offset })
      if (page === null) { setMissing(true); setRows([]); return }
      setRows(prev => offset === 0 ? page : [...(prev ?? []), ...page])
      setMore(page.length === PAGE)
    } catch (e) { setError(errMsg(e)) } finally { setBusy(false) }
  }
  useEffect(() => { setRows(null); setDraft(q); void load(0) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e: FormEvent) => {
    e.preventDefault(); ui('discover', 'discussion_search')
    const next = draft.trim()
    setParams(next ? { q: next } : {}, { replace: true })
  }

  return (
    <div className="page discussions">
      <h1 className="t-title">Conversations</h1>
      <p className="t-meta">Public posts people are talking about this week. Only published comments count, and authors can keep a post’s conversation off this list.</p>
      <form className="disc-search" role="search" onSubmit={submit}>
        <Search size={18} aria-hidden />
        <input type="search" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" maxLength={80} />
      </form>
      {error && <ErrorState message={error} onRetry={() => void load(0)} />}
      {missing && <p className="notice" role="status">Conversations need the latest database update.</p>}
      {rows === null && !error && <Spinner />}
      {rows && !rows.length && !missing && !error && (
        <Empty title={q ? `No conversations about “${q}”` : 'No conversations this week yet'}>
          {q ? 'Try other words.' : 'When two or more people start talking under a public post, it shows here.'}
        </Empty>)}
      {rows && rows.length > 0 && <ul className="disc-list">{rows.map(d => <li key={d.post_id}><DiscussionCard d={d} wide /></li>)}</ul>}
      {more && <button className="btn" disabled={busy} onClick={() => void load(rows?.length ?? 0)}>{busy ? 'Loading…' : 'Show more'}</button>}
    </div>
  )
}
