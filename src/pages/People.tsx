import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { MoreVertical, X } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { FollowButton } from '../components/discover/FollowButton'
import { NameTick } from '../components/VerifiedBadge'
import { useChromeless } from '../lib/chrome'
import { useAsync } from '../lib/hooks'
import { supabase } from '../lib/supabase'
import { isMissingSchema } from '../lib/tickets'
import { Ban } from 'lucide-react'
import { ConfirmSheet } from '../components/ConfirmSheet'
import { Avatar, Empty, ErrorState, Sheet, Spinner, errMsg, toast } from '../ui'
import type { PublicProfile } from '../lib/types'

export interface Suggestion extends PublicProfile { follows_me: boolean; friend: boolean; mutual: number; shared: string[] }
export async function loadSuggestions(limit = 40): Promise<Suggestion[] | null> {
  const { data, error } = await supabase.rpc('people_suggestions', { p_limit: limit })
  if (error) { if (isMissingSchema(error)) return null; throw error }
  return (Array.isArray(data) ? data : []) as Suggestion[]
}
const reason = (s: Suggestion) => s.follows_me ? 'Follows you' : s.mutual > 0 ? `${s.mutual} mutual ${s.mutual === 1 ? 'friend' : 'friends'}` : s.shared.length ? `Into ${s.shared.slice(0, 2).join(' & ')}` : `@${s.username}`

/** Discover people: rails like Discover (Follow back, friends of friends, shared interests, new faces), ⋮ for more, Done at the bottom. */
export default function People() {
  const nav = useNavigate()
  const { uid } = useAuth()
  useChromeless()
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [more, setMore] = useState<Suggestion | null>(null)
  const list = useAsync(() => loadSuggestions(60), [uid])
  useEffect(() => { document.title = 'Discover people · VYBE' }, [])
  const rows = useMemo(() => (list.data ?? []).filter(s => !hidden.has(s.id)), [list.data, hidden])
  const [askBlock, setAskBlock] = useState<Suggestion | null>(null)
  const block = async (s: Suggestion) => {
    const { error } = await supabase.from('blocks').insert({ blocker: uid, blocked: s.id })
    if (error) return toast(errMsg(error)); setHidden(h => new Set(h).add(s.id)); setMore(null)
  }
  // Discover-style: a few short rails, each with its own reason, instead of one long list.
  const rails = useMemo(() => {
    const used = new Set<string>()
    const take = (title: string, pick: (s: Suggestion) => boolean) => { const r = rows.filter(s => !used.has(s.id) && pick(s)); r.forEach(s => used.add(s.id)); return { title, r } }
    return [
      take('Follow back', s => s.follows_me),
      take('Friends of friends', s => s.mutual > 0),
      take('Into what you’re into', s => s.shared.length > 0),
      take('New faces on VYBE', () => true),
    ].filter(x => x.r.length)
  }, [rows])
  return (
    <main className="ppl">
      <header className="ppl-h"><button className="icon-btn" aria-label="Close" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app'))}><X size={28} /></button><h1>Discover people</h1></header>
      <div className="ppl-body">
        {list.loading && !list.data ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : list.data === null ? <p className="notice" role="status">People suggestions need the latest update.</p>
          : !rows.length ? <Empty title="You’re all caught up">There’s nobody new to suggest right now. Check back as more people join.</Empty>
          : rails.map(rl => (
            <section key={rl.title} className="d-sec" aria-label={rl.title}>
              <h2 className="t-section">{rl.title}</h2>
              <ul className="hscroll org-rail">{rl.r.map(s => (
                <li key={s.id}><article className="org-tile ppl-tile">
                  <Link to={`/app/u/${s.username}`} className="org-tile-card" aria-label={`${s.display_name || s.username}’s profile`}>
                    <span className="fr-portrait ppl-art"><Avatar path={s.avatar_path} name={s.display_name || s.username} uid={s.id} /></span>
                    <span className="org-tile-body">
                      <span className="org-tile-name"><span className="org-tile-nm"><NameTick name={s.display_name || s.username} profile={s} /></span></span>
                      <span className="org-tile-meta">{reason(s)}</span>
                    </span>
                  </Link>
                  <button className="ppl-more" aria-label={`More about ${s.display_name || s.username}`} onClick={() => setMore(s)}><MoreVertical size={18} /></button>
                  <div className="org-tile-act"><FollowButton type="profile" id={s.id} following={false} size="md" idleText={s.follows_me ? 'Follow back' : 'Follow'} label={s.display_name || s.username} /></div>
                </article></li>))}</ul>
            </section>))}
      </div>
      <footer className="ppl-f"><button className="btn primary" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app'))}>Done</button></footer>
      {more && (
        <Sheet title={more.display_name || more.username} onClose={() => setMore(null)}>
          <div className="stack" style={{ gap: 8 }}>
            <Link className="btn" to={`/app/u/${more.username}`}>View profile</Link>
            <button className="btn" onClick={() => { setHidden(h => new Set(h).add(more.id)); setMore(null) }}>Not interested</button>
            <button className="btn danger" onClick={() => { setAskBlock(more); setMore(null) }}>Block</button>
            <button className="btn ghost" onClick={() => setMore(null)}>Close</button>
          </div>
        </Sheet>
      )}
    {askBlock && <ConfirmSheet title="Block" icon={<Ban size={26} />} lead={`Block @${askBlock.username}?`} confirmLabel={`Block @${askBlock.username}`} onClose={() => setAskBlock(null)} onConfirm={() => block(askBlock)}
        points={['They won’t be able to find you, see your posts or memories, or message you.', 'You won’t see their content either.', 'They are not told. You can unblock them any time in Settings.']} />}
    </main>
  )
}
