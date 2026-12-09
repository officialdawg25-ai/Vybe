import { useState } from 'react'
import { useAsync } from '../lib/hooks'
import { change, insights, personName, type Home } from '../lib/communities'
import { Avatar, ErrorState, Spinner, errMsg } from '../ui'

/**
 * Communities Phase 6 (migration 71): what is happening in the community, for the people who run it. Every number is
 * counted by the database from real posts, comments, reactions, RSVPs and memberships; nothing is estimated.
 */
const needs = (e: unknown) => (/PGRST202|Could not find the function|does not exist/i.test(String((e as Error)?.message ?? e)) ? 'Insights need the latest database update (update 75).' : errMsg(e))

export function CommunityInsights({ c }: { c: Home }) {
  const [days, setDays] = useState(28)
  const q = useAsync(() => insights(c.id, days), [c.id, days])
  const d = q.data
  const delta = d ? change(d.posts, d.posts_before) : null
  const peak = Math.max(1, ...(d?.daily ?? []).map(x => x.posts + x.comments))
  const busiest = d?.hours.length ? [...d.hours].sort((a, b) => b.posts - a.posts)[0] : null
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="t-section">Insights</h2>
        <div className="chips" role="group" aria-label="Period">{[7, 28, 90].map(n => <button key={n} type="button" className={`chip${days === n ? ' on' : ''}`} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div>
      </div>
      {q.loading && !d ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} /> : !d ? <p className="t-support">Insights are for the people who run this community.</p> : <>
        <dl className="cxi-tiles">
          <div><dt>Members</dt><dd>{d.members.toLocaleString()}</dd><dd className="t-meta cxi-sub">+{d.joined} joined · {d.left} left{d.pending ? ` · ${d.pending} waiting` : ''}</dd></div>
          <div><dt>Active members</dt><dd>{d.active.toLocaleString()}</dd><dd className="t-meta cxi-sub">{d.members ? `${Math.round((d.active / d.members) * 100)}% posted, commented or reacted` : 'No members yet'}</dd></div>
          <div><dt>Posts</dt><dd>{d.posts.toLocaleString()}</dd><dd className="t-meta cxi-sub">{delta === null ? 'Nothing to compare with yet' : `${delta >= 0 ? '+' : ''}${delta}% on the ${d.days} days before`}</dd></div>
          <div><dt>Comments · reactions</dt><dd>{d.comments.toLocaleString()} · {d.reactions.toLocaleString()}</dd></div>
        </dl>
        <section className="stack" style={{ gap: 6 }} aria-labelledby="cxi-daily">
          <h3 id="cxi-daily" className="t-meta cxt-label">Posts and comments each day</h3>
          <div className="cxi-bars" role="img" aria-label={`Daily posts and comments over ${d.days} days, highest ${peak} in a day`}>
            {d.daily.map(x => <span key={x.day} title={`${x.day}: ${x.posts} posts, ${x.comments} comments`} style={{ height: `${((x.posts + x.comments) / peak) * 100}%` }} />)}
          </div>
          {busiest && <span className="t-meta">Most posts go up around {String(busiest.hour).padStart(2, '0')}:00 UTC.</span>}
        </section>
        {d.top.length > 0 && <section className="stack" style={{ gap: 6 }} aria-labelledby="cxi-top">
          <h3 id="cxi-top" className="t-meta cxt-label">Most active</h3>
          <ul className="stack cxt-list" style={{ gap: 6 }}>{d.top.map(p => <li key={p.id} className="cxt-entry"><Avatar path={p.avatar_path} name={personName(p)} size="sm" /><span className="grow">{personName(p)}</span><span className="t-meta">{p.posts} posts · {p.comments} comments</span></li>)}</ul>
        </section>}
        {d.spaces.length > 0 && <section className="stack" style={{ gap: 6 }} aria-labelledby="cxi-sp">
          <h3 id="cxi-sp" className="t-meta cxt-label">Spaces</h3>
          <ul className="stack cxt-list" style={{ gap: 4 }}>{d.spaces.map(s => <li key={s.id} className="row between"><span>{s.name}</span><span className="t-meta">{s.posts} posts</span></li>)}</ul>
        </section>}
        <dl className="cxi-tiles small">
          <div><dt>Upcoming events</dt><dd>{d.events.upcoming}</dd></div>
          <div><dt>New “going”</dt><dd>{d.events.going}</dd></div>
          <div><dt>Poll votes</dt><dd>{d.together.poll_votes}</dd></div>
          <div><dt>Challenge entries</dt><dd>{d.together.challenge_entries}</dd></div>
          <div><dt>Tasks done</dt><dd>{d.together.tasks_done}</dd></div>
        </dl>
      </>}
    </div>
  )
}
