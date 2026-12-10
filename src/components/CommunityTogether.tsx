import { useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  BarChart3, BookMarked, CalendarDays, Check, Crown, Target, ChevronLeft, ChevronRight, ExternalLink, FolderKanban, Pin, PinOff, Plus, Sparkles, Trash2, Trophy,
} from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { fetchPosts } from '../lib/posts'
import {
  addResource, byDay, calendar, challenges, changeResource, closePoll, createChallenge, createPoll, createProject, deleteChallenge, enterChallenge,
  isHttps, joinProject, personName, polls, pollShare, projects, resources, saveTask, setShowcase, setWinner, showcase, updateProject, vote,
  type CalendarItem, type Challenge, type Home, type Poll, type Project, type ProjectStatus,
} from '../lib/communities'
import { Feed } from './Feed'
import { MissionsPart, PlansPart } from './CommunityMissions'
import { Avatar, ErrorState, Field, Sheet, Spinner, errMsg, toast } from '../ui'
import type { Post } from '../lib/types'

/**
 * Communities Phase 4 (migration 69): what members do together. Every rule (who may start a poll, set a challenge, add a
 * resource, pick a winner or feature a post) is checked by the database; the buttons shown here only mirror those rules.
 */
type Part = 'calendar' | 'missions' | 'polls' | 'challenges' | 'projects' | 'resources' | 'showcase' | 'plans'
const PARTS: { id: Part; label: string; icon: typeof Trophy }[] = [
  { id: 'calendar', label: 'Calendar', icon: CalendarDays }, { id: 'missions', label: 'Missions', icon: Target }, { id: 'polls', label: 'Polls', icon: BarChart3 },
  { id: 'challenges', label: 'Challenges', icon: Trophy }, { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'resources', label: 'Resources', icon: BookMarked }, { id: 'showcase', label: 'Showcase', icon: Sparkles }, { id: 'plans', label: 'Plans', icon: Crown },
]
const when = (d: string) => new Date(d).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const dateOnly = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
/** A datetime-local value (local time) as an ISO string, or null when empty. */
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null)
const needs = (e: unknown) => (/PGRST202|Could not find the function|does not exist/i.test(String((e as Error)?.message ?? e)) ? 'This needs the latest database update (update 73).' : errMsg(e))

export function CommunityTogether({ c }: { c: Home }) {
  const [params, setParams] = useSearchParams()
  const part = (PARTS.some(p => p.id === params.get('part')) ? params.get('part') : 'calendar') as Part
  const go = (p: Part) => { const next = new URLSearchParams(params); next.set('part', p); setParams(next, { replace: true }) }
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="chips cxt-parts" role="tablist" aria-label="Together">
        {PARTS.map(p => { const I = p.icon; return (
          <button key={p.id} type="button" role="tab" aria-selected={part === p.id} className={`chip${part === p.id ? ' on' : ''}`} onClick={() => go(p.id)}>
            <I size={14} aria-hidden /> {p.label}</button>) })}
      </div>
      <div role="tabpanel" aria-label={PARTS.find(p => p.id === part)!.label}>
        {part === 'calendar' ? <Calendar c={c} go={go} />
          : part === 'polls' ? <Polls c={c} />
          : part === 'challenges' ? <Challenges c={c} />
          : part === 'projects' ? <Projects c={c} />
          : part === 'resources' ? <Resources c={c} />
          : part === 'missions' ? <MissionsPart c={c} />
          : part === 'plans' ? <PlansPart c={c} />
          : <ShowcasePart c={c} />}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- calendar

const KIND_TEXT: Record<CalendarItem['kind'], string> = {
  event: 'Event', challenge_start: 'Challenge opens', challenge_end: 'Challenge ends', poll_closes: 'Poll closes', project_due: 'Project due', task_due: 'Your task is due',
}
const KIND_PART: Record<CalendarItem['kind'], Part | null> = { event: null, challenge_start: 'challenges', challenge_end: 'challenges', poll_closes: 'polls', project_due: 'projects', task_due: 'projects' }

function Calendar({ c, go }: { c: Home; go: (p: Part) => void }) {
  const [offset, setOffset] = useState(0)
  const [from, to] = useMemo(() => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth() + offset, 1), new Date(n.getFullYear(), n.getMonth() + offset + 1, 1)] }, [offset])
  const q = useAsync(() => calendar(c.id, from, to), [c.id, from.getTime()])
  const days = byDay(q.data ?? [])
  return (
    <section className="stack" style={{ gap: 10 }} aria-labelledby="cxt-cal">
      <div className="row between">
        <button className="pf-ibtn" aria-label="Previous month" onClick={() => setOffset(o => o - 1)}><ChevronLeft size={20} /></button>
        <h2 id="cxt-cal" className="t-section">{from.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <button className="pf-ibtn" aria-label="Next month" onClick={() => setOffset(o => o + 1)}><ChevronRight size={20} /></button>
      </div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !days.length ? <p className="t-support">Nothing on the calendar this month. Events, challenge deadlines, poll closings and project due dates show up here.</p>
        : <ul className="cx-agenda">{days.map(([day, items]) => { const d = new Date(`${day}T12:00:00`); return (
            <li key={day} className="cxt-day">
              <span className="cx-date"><b>{d.getDate()}</b>{d.toLocaleString(undefined, { month: 'short' })}</span>
              <ul className="grow stack cxt-list" style={{ gap: 6, minWidth: 0 }}>{items.map(i => {
                const label = <><strong className="clamp-1">{i.title}</strong><span className="t-meta clamp-1">{KIND_TEXT[i.kind]} · {new Date(i.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}{i.place ? ` · ${i.place}` : ''}{i.project ? ` · ${i.project}` : ''}</span></>
                const part = KIND_PART[i.kind]
                return <li key={`${i.kind}-${i.id}`} className="cxt-cal-item">{i.kind === 'event'
                  ? <Link to={`/app/plans/${i.id}`} className="stack" style={{ gap: 2 }}>{label}</Link>
                  : <button type="button" className="linklike stack" style={{ gap: 2, textAlign: 'left' }} onClick={() => part && go(part)}>{label}</button>}</li>
              })}</ul>
            </li>) })}</ul>}
      {offset !== 0 && <button className="linklike" onClick={() => setOffset(0)}>Back to this month</button>}
    </section>
  )
}

// ---------------------------------------------------------------- polls

function Polls({ c }: { c: Home }) {
  const q = useAsync(() => polls(c.id), [c.id])
  const [creating, setCreating] = useState(false)
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-polls">
      <div className="row between"><h2 id="cxt-polls" className="t-section">Polls</h2>
        {c.perms.post && <button className="btn sm" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> New poll</button>}</div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !q.data?.length ? <p className="t-support">No polls yet.{c.perms.post ? ' Ask the community something.' : ''}</p>
        : <ul className="stack cxt-list" style={{ gap: 10 }}>{q.data.map(p => <PollCard key={p.id} p={p} canModerate={c.perms.moderate} onChanged={q.reload} />)}</ul>}
      {creating && <PollForm community={c.id} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); q.reload() }} />}
    </section>
  )
}

function PollCard({ p, canModerate, onChanged }: { p: Poll; canModerate: boolean; onChanged: () => void }) {
  const [pick, setPick] = useState<number[]>(p.my_votes)
  const [busy, run] = useSubmit()
  const share = pollShare(p)
  const voted = p.my_votes.length > 0
  const showResults = voted || p.closed
  const toggle = (i: number) => setPick(x => (p.multi ? (x.includes(i) ? x.filter(y => y !== i) : [...x, i]) : [i]))
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); onChanged() } catch (e) { toast(needs(e)) } })
  return (
    <li className="card stack cxt-poll" style={{ gap: 10 }}>
      <div className="stack" style={{ gap: 2 }}>
        <strong>{p.question}</strong>
        <span className="t-meta">{personName(p.by)} · {p.voters} {p.voters === 1 ? 'voter' : 'voters'} · {p.closed ? 'Closed' : p.closes_at ? `Closes ${when(p.closes_at)}` : 'Open'}{p.multi ? ' · Pick any' : ''}</span>
      </div>
      <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }} disabled={p.closed || busy}>
        <legend className="sr-only">{p.question}</legend>
        {p.options.map((o, i) => (
          <label key={i} className={`cxt-opt${pick.includes(i) ? ' on' : ''}`}>
            <input type={p.multi ? 'checkbox' : 'radio'} name={`poll-${p.id}`} checked={pick.includes(i)} onChange={() => toggle(i)} />
            <span className="grow">{o}</span>
            {showResults && <span className="t-meta">{share[i]}% · {p.counts[i]}</span>}
            {showResults && <span className="cxt-bar" style={{ width: `${share[i]}%` }} aria-hidden />}
          </label>))}
      </fieldset>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {!p.closed && <button className="btn sm primary" disabled={busy || !pick.length || (pick.length === p.my_votes.length && pick.every(x => p.my_votes.includes(x)))}
          onClick={() => act(() => vote(p.id, pick), voted ? 'Vote changed' : 'Voted')}>{voted ? 'Change vote' : 'Vote'}</button>}
        {!p.closed && voted && <button className="btn sm ghost" disabled={busy} onClick={() => act(async () => { await vote(p.id, []); setPick([]) }, 'Vote removed')}>Remove my vote</button>}
        {!p.closed && (p.mine || canModerate) && <button className="btn sm ghost" disabled={busy} onClick={() => confirm('Close this poll? Nobody can vote after this.') && act(() => closePoll(p.id), 'Poll closed')}>Close</button>}
        {(p.mine || canModerate) && <button className="btn sm ghost" disabled={busy} aria-label="Delete poll" onClick={() => confirm('Delete this poll and its votes?') && act(() => closePoll(p.id, true), 'Poll deleted')}><Trash2 size={14} aria-hidden /></button>}
      </div>
      <span className="t-meta">Votes are anonymous: only totals are shown.</span>
    </li>
  )
}

function PollForm({ community, onClose, onSaved }: { community: string; onClose: () => void; onSaved: () => void }) {
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [multi, setMulti] = useState(false)
  const [closes, setCloses] = useState('')
  const [busy, run] = useSubmit()
  const filled = options.map(o => o.trim()).filter(Boolean)
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try { await createPoll(community, { question: question.trim(), options: filled, multi, closesAt: fromLocal(closes) }); toast('Poll posted'); onSaved() } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title="New poll" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="pl-q" label="Question"><input id="pl-q" className="input" value={question} onChange={e => setQuestion(e.target.value)} maxLength={200} required placeholder="Which theme for next month?" /></Field>
        <div className="stack" style={{ gap: 6 }}>
          <span className="t-meta cxt-label">Options</span>
          {options.map((o, i) => <div key={i} className="row" style={{ gap: 6 }}>
            <input className="input grow" aria-label={`Option ${i + 1}`} value={o} maxLength={80} onChange={e => setOptions(x => x.map((y, j) => (j === i ? e.target.value : y)))} />
            {options.length > 2 && <button type="button" className="btn ghost sm" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(x => x.filter((_, j) => j !== i))}><Trash2 size={14} aria-hidden /></button>}
          </div>)}
          {options.length < 10 && <button type="button" className="linklike" style={{ alignSelf: 'start' }} onClick={() => setOptions(x => [...x, ''])}>Add an option</button>}
        </div>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={multi} onChange={e => setMulti(e.target.checked)} /> People can pick more than one</label>
        <Field id="pl-close" label="Closes" hint="Optional. Between 5 minutes and 90 days from now."><input id="pl-close" className="input" type="datetime-local" value={closes} onChange={e => setCloses(e.target.value)} /></Field>
        <button className="btn primary" disabled={busy || question.trim().length < 3 || filled.length < 2}>{busy ? 'Posting…' : 'Post poll'}</button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------- challenges

function Challenges({ c }: { c: Home }) {
  const q = useAsync(() => challenges(c.id), [c.id])
  const [creating, setCreating] = useState(false)
  const canSet = c.perms.host || c.perms.moderate
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-ch">
      <div className="row between"><h2 id="cxt-ch" className="t-section">Challenges</h2>
        {canSet && <button className="btn sm" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> New challenge</button>}</div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !q.data?.length ? <p className="t-support">No challenges yet.{canSet ? ' Set one for the community.' : ' Hosts and moderators set them.'}</p>
        : <ul className="stack cxt-list" style={{ gap: 10 }}>{q.data.map(ch => <ChallengeCard key={ch.id} ch={ch} community={c.id} onChanged={q.reload} />)}</ul>}
      {creating && <ChallengeForm community={c.id} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); q.reload() }} />}
    </section>
  )
}

function ChallengeCard({ ch, community, onChanged }: { ch: Challenge; community: string; onChanged: () => void }) {
  const [busy, run] = useSubmit()
  const [picking, setPicking] = useState(false)
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); onChanged() } catch (e) { toast(needs(e)) } })
  const mineWon = ch.list.some(e => e.post_id === ch.my_entry && e.winner)
  return (
    <li className="card stack" style={{ gap: 8 }}>
      <div className="row between" style={{ gap: 8, alignItems: 'start' }}>
        <div className="stack" style={{ gap: 2 }}>
          <strong>{ch.title}</strong>
          <span className="t-meta">{ch.state === 'soon' ? `Opens ${when(ch.starts_at)}` : ch.state === 'open' ? `Open until ${when(ch.ends_at)}` : `Ended ${dateOnly(ch.ends_at)}`} · {ch.entries} {ch.entries === 1 ? 'entry' : 'entries'} · set by {personName(ch.by)}</span>
        </div>
        <span className={`cxt-state ${ch.state}`}>{ch.state === 'soon' ? 'Soon' : ch.state === 'open' ? 'Open' : 'Ended'}</span>
      </div>
      {ch.description && <p className="t-support" style={{ whiteSpace: 'pre-wrap' }}>{ch.description}</p>}
      {ch.list.length > 0 && <ul className="stack cxt-list" style={{ gap: 6 }}>{ch.list.map(e => (
        <li key={e.post_id} className="cxt-entry">
          <Avatar path={e.by.avatar_path} name={personName(e.by)} size="sm" />
          <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><span className="t-meta">{personName(e.by)}{e.winner ? ' · Winner' : ''}</span><span className="clamp-1">{e.body || 'Photo or video post'}</span></span>
          {e.winner && <Trophy size={16} aria-label="Winner" />}
          {ch.can_judge && <button className="btn sm ghost" disabled={busy} onClick={() => act(() => setWinner(ch.id, e.post_id, !e.winner), e.winner ? 'Win taken back' : 'Winner picked')}>{e.winner ? 'Undo win' : 'Pick as winner'}</button>}
        </li>))}</ul>}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {ch.state === 'open' && <button className="btn sm primary" disabled={busy} onClick={() => setPicking(true)}>{ch.my_entry ? 'Change my entry' : 'Enter with a post'}</button>}
        {ch.my_entry && !mineWon && <button className="btn sm ghost" disabled={busy} onClick={() => act(() => enterChallenge(ch.id, null, false), 'Entry withdrawn')}>Withdraw</button>}
        {ch.can_delete && <button className="btn sm ghost" disabled={busy} aria-label="Delete challenge" onClick={() => confirm('Delete this challenge? The posts stay in the community.') && act(() => deleteChallenge(ch.id), 'Challenge deleted')}><Trash2 size={14} aria-hidden /></button>}
      </div>
      {picking && <PostPicker title="Enter with one of your posts" community={community} own empty="Post something in this community first, then enter it here."
        action="Enter" onClose={() => setPicking(false)} onPick={post => act(async () => { await enterChallenge(ch.id, post.id); setPicking(false) }, 'Entered')} />}
    </li>
  )
}

function ChallengeForm({ community, onClose, onSaved }: { community: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [starts, setStarts] = useState('')
  const [ends, setEnds] = useState('')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try { await createChallenge(community, { title: title.trim(), description, startsAt: fromLocal(starts), endsAt: fromLocal(ends)! }); toast('Challenge set'); onSaved() } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title="New challenge" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="ch-t" label="Title"><input id="ch-t" className="input" value={title} onChange={e => setTitle(e.target.value)} maxLength={100} required placeholder="Blue hour week" /></Field>
        <Field id="ch-d" label="What to make" hint="Members enter with a post they share in this community."><textarea id="ch-d" className="textarea" rows={3} value={description} onChange={e => setDescription(e.target.value)} maxLength={2000} /></Field>
        <Field id="ch-s" label="Opens" hint="Leave empty to open now."><input id="ch-s" className="input" type="datetime-local" value={starts} onChange={e => setStarts(e.target.value)} /></Field>
        <Field id="ch-e" label="Closes" hint="Up to 180 days after it opens."><input id="ch-e" className="input" type="datetime-local" value={ends} onChange={e => setEnds(e.target.value)} required /></Field>
        <button className="btn primary" disabled={busy || title.trim().length < 3 || !ends}>{busy ? 'Saving…' : 'Set challenge'}</button>
      </form>
    </Sheet>
  )
}

/** Lists recent posts in this community (the caller's own when `own`) to pick one. Row security decides what is visible. */
function PostPicker({ title, community, own, empty, action, onClose, onPick }: {
  title: string; community: string; own?: boolean; empty: string; action: string; onClose: () => void; onPick: (p: Post) => void
}) {
  const { uid } = useAuth()
  const q = useAsync(() => fetchPosts({ uid: uid!, communityId: community, ...(own ? { author: uid! } : {}) }), [community, own])
  return (
    <Sheet title={title} onClose={onClose}>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={errMsg(q.error)} onRetry={q.reload} />
        : !q.data?.length ? <p className="t-support">{empty}</p>
        : <ul className="stack cxt-list" style={{ gap: 8 }}>{q.data.map(p => (
          <li key={p.id} className="cxt-entry">
            <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><span className="t-meta">{p.profiles ? personName(p.profiles as never) : 'Someone'} · {dateOnly(p.created_at)}</span><span className="clamp-2">{p.body || (p.media_type === 'video' ? 'Video post' : 'Photo post')}</span></span>
            <button className="btn sm" onClick={() => onPick(p)}>{action}</button>
          </li>))}</ul>}
    </Sheet>
  )
}

// ---------------------------------------------------------------- projects

const STATUS: { id: ProjectStatus; label: string }[] = [{ id: 'planning', label: 'Planning' }, { id: 'active', label: 'In progress' }, { id: 'done', label: 'Done' }]

function Projects({ c }: { c: Home }) {
  const q = useAsync(() => projects(c.id), [c.id])
  const [creating, setCreating] = useState(false)
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-pr">
      <div className="row between"><h2 id="cxt-pr" className="t-section">Projects</h2>
        {c.perms.post && <button className="btn sm" onClick={() => setCreating(true)}><Plus size={16} aria-hidden /> New project</button>}</div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !q.data?.length ? <p className="t-support">No projects yet.{c.perms.post ? ' Start one and invite people to help.' : ''}</p>
        : <ul className="stack cxt-list" style={{ gap: 10 }}>{q.data.map(p => <ProjectCard key={p.id} p={p} onChanged={q.reload} />)}</ul>}
      {creating && <ProjectForm community={c.id} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); q.reload() }} />}
    </section>
  )
}

function ProjectCard({ p, onChanged }: { p: Project; onChanged: () => void }) {
  const { uid } = useAuth()
  const [busy, run] = useSubmit()
  const [task, setTask] = useState('')
  const [open, setOpen] = useState(false)
  const act = (fn: () => Promise<unknown>, ok?: string) => run(async () => { try { await fn(); if (ok) toast(ok); onChanged() } catch (e) { toast(needs(e)) } })
  const done = p.tasks.filter(t => t.done).length
  const inIt = !!p.my_role
  const addTask = (e: FormEvent) => { e.preventDefault(); if (task.trim()) act(async () => { await saveTask(p.id, { title: task.trim() }); setTask('') }) }
  return (
    <li className="card stack" style={{ gap: 8 }}>
      <button type="button" className="row between cxt-head" style={{ gap: 8 }} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="stack" style={{ gap: 2 }}><strong>{p.title}</strong>
          <span className="t-meta">{STATUS.find(s => s.id === p.status)!.label} · {p.people.length} {p.people.length === 1 ? 'person' : 'people'} · {done}/{p.tasks.length} tasks{p.due_at ? ` · due ${dateOnly(p.due_at)}` : ''}</span></span>
        <ChevronRight size={18} aria-hidden style={{ transform: open ? 'rotate(90deg)' : undefined }} />
      </button>
      {p.tasks.length > 0 && <div className="cxt-progress" role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={p.tasks.length} aria-valuenow={done}><span style={{ width: `${(done / p.tasks.length) * 100}%` }} /></div>}
      {open && <div className="stack" style={{ gap: 10 }}>
        {p.description && <p className="t-support" style={{ whiteSpace: 'pre-wrap' }}>{p.description}</p>}
        <ul className="chips cxt-list" aria-label="People in this project">{p.people.map(m => <li key={m.id} className="chip cxt-who"><Avatar path={m.avatar_path} name={personName(m)} size="sm" />{personName(m)}{m.lead ? ' · Lead' : ''}</li>)}</ul>
        <ul className="stack cxt-list" style={{ gap: 4 }}>{p.tasks.map(t => (
          <li key={t.id} className="cxt-task">
            <label className="row grow" style={{ gap: 8, minWidth: 0 }}>
              <input type="checkbox" checked={t.done} disabled={busy || !(inIt || p.can_edit)} onChange={e => act(() => saveTask(p.id, { id: t.id, done: e.target.checked }))} />
              <span className={`clamp-1${t.done ? ' cxt-done' : ''}`}>{t.title}</span>
            </label>
            <span className="t-meta">{t.assignee ? personName(t.assignee) : ''}{t.due_at ? ` · ${dateOnly(t.due_at)}` : ''}</span>
            {inIt && !t.assignee && !t.done && <button className="btn sm ghost" disabled={busy} onClick={() => act(() => saveTask(p.id, { id: t.id, assignee: uid }), 'Task is yours')}>Take it</button>}
            {(t.mine || p.can_edit) && <button className="btn sm ghost" disabled={busy} aria-label={`Remove task ${t.title}`} onClick={() => act(() => saveTask(p.id, { id: t.id, remove: true }))}><Trash2 size={14} aria-hidden /></button>}
          </li>))}</ul>
        {(inIt || p.can_edit) && <form className="row" style={{ gap: 6 }} onSubmit={addTask}>
          <input className="input grow" aria-label="New task" placeholder="Add a task" value={task} maxLength={200} onChange={e => setTask(e.target.value)} />
          <button className="btn sm" disabled={busy || !task.trim()}><Plus size={14} aria-hidden /> Add</button></form>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!inIt && <button className="btn sm primary" disabled={busy} onClick={() => act(() => joinProject(p.id, true), 'You joined the project')}>Join project</button>}
          {inIt && <button className="btn sm ghost" disabled={busy} onClick={() => confirm('Leave this project?') && act(() => joinProject(p.id, false), 'You left the project')}>Leave</button>}
          {p.can_edit && <select className="select" aria-label="Project status" value={p.status} disabled={busy} onChange={e => act(() => updateProject(p.id, { status: e.target.value as ProjectStatus }), 'Status updated')}>
            {STATUS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select>}
          {p.can_edit && <button className="btn sm ghost" disabled={busy} aria-label="Delete project" onClick={() => confirm('Delete this project and its tasks?') && act(() => updateProject(p.id, { delete: true }), 'Project deleted')}><Trash2 size={14} aria-hidden /></button>}
        </div>
      </div>}
    </li>
  )
}
function ProjectForm({ community, onClose, onSaved }: { community: string; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [due, setDue] = useState('')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try { await createProject(community, { title: title.trim(), description, dueAt: fromLocal(due) }); toast('Project started'); onSaved() } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title="New project" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="pr-t" label="Name"><input id="pr-t" className="input" value={title} onChange={e => setTitle(e.target.value)} maxLength={100} required placeholder="Community zine, issue 1" /></Field>
        <Field id="pr-d" label="Goal"><textarea id="pr-d" className="textarea" rows={3} value={description} onChange={e => setDescription(e.target.value)} maxLength={2000} /></Field>
        <Field id="pr-due" label="Due" hint="Optional."><input id="pr-due" className="input" type="datetime-local" value={due} onChange={e => setDue(e.target.value)} /></Field>
        <button className="btn primary" disabled={busy || title.trim().length < 3}>{busy ? 'Saving…' : 'Start project'}</button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------- resources

function Resources({ c }: { c: Home }) {
  const q = useAsync(() => resources(c.id), [c.id])
  const [adding, setAdding] = useState(false)
  const [busy, run] = useSubmit()
  const act = (fn: () => Promise<unknown>, ok: string) => run(async () => { try { await fn(); toast(ok); q.reload() } catch (e) { toast(needs(e)) } })
  const groups = useMemo(() => {
    const items = q.data?.items ?? []
    const m = new Map<string, typeof items>()
    for (const r of items) { const k = r.pinned ? 'Pinned' : r.category; m.set(k, [...(m.get(k) ?? []), r]) }
    return [...m.entries()]
  }, [q.data])
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-res">
      <div className="row between"><h2 id="cxt-res" className="t-section">Resources</h2>
        {q.data?.can_add && <button className="btn sm" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Add link</button>}</div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !groups.length ? <p className="t-support">No resources yet. {q.data?.can_add ? 'Share guides, tools and references the community keeps coming back to.' : 'Contributors and above add guides and references here.'}</p>
        : groups.map(([name, items]) => (
          <div key={name} className="stack" style={{ gap: 6 }}>
            <h3 className="t-meta cxt-label">{name}</h3>
            <ul className="stack cxt-list" style={{ gap: 6 }}>{items.map(r => (
              <li key={r.id} className="cxt-entry">
                <a className="grow stack" style={{ gap: 0, minWidth: 0 }} href={r.url} target="_blank" rel="noopener noreferrer nofollow">
                  <strong className="clamp-1">{r.title} <ExternalLink size={12} aria-hidden /></strong>
                  <span className="t-meta clamp-1">{r.description || new URL(r.url).hostname} · {personName(r.by)}</span>
                </a>
                {q.data!.can_pin && <button className="btn sm ghost" disabled={busy} aria-label={r.pinned ? `Unpin ${r.title}` : `Pin ${r.title}`} onClick={() => act(() => changeResource(r.id, { pin: !r.pinned }), r.pinned ? 'Unpinned' : 'Pinned')}>{r.pinned ? <PinOff size={14} aria-hidden /> : <Pin size={14} aria-hidden />}</button>}
                {r.can_remove && <button className="btn sm ghost" disabled={busy} aria-label={`Remove ${r.title}`} onClick={() => confirm(`Remove “${r.title}”?`) && act(() => changeResource(r.id, { remove: true }), 'Removed')}><Trash2 size={14} aria-hidden /></button>}
              </li>))}</ul>
          </div>))}
      {adding && <ResourceForm community={c.id} categories={[...new Set((q.data?.items ?? []).map(r => r.category))]} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); q.reload() }} />}
    </section>
  )
}

function ResourceForm({ community, categories, onClose, onSaved }: { community: string; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState('')
  const [url, setUrl] = useState('')
  const [category, setCategory] = useState('General')
  const [description, setDescription] = useState('')
  const [busy, run] = useSubmit()
  const submit = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    try { await addResource(community, { title: title.trim(), url: url.trim(), category: category.trim(), description }); toast('Added to resources'); onSaved() } catch (err) { toast(needs(err)) }
  }) }
  return (
    <Sheet title="Add a resource" onClose={onClose}>
      <form className="stack" style={{ gap: 12 }} onSubmit={submit}>
        <Field id="rs-t" label="Title"><input id="rs-t" className="input" value={title} onChange={e => setTitle(e.target.value)} maxLength={120} required placeholder="Film development times" /></Field>
        <Field id="rs-u" label="Link" hint="A full https:// address."><input id="rs-u" className="input" type="url" inputMode="url" value={url} onChange={e => setUrl(e.target.value)} maxLength={1000} required placeholder="https://" /></Field>
        <Field id="rs-c" label="Category"><input id="rs-c" className="input" list="rs-cats" value={category} onChange={e => setCategory(e.target.value)} maxLength={40} />
          <datalist id="rs-cats">{categories.map(x => <option key={x} value={x} />)}</datalist></Field>
        <Field id="rs-d" label="Note" hint="Optional: why it's useful."><input id="rs-d" className="input" value={description} onChange={e => setDescription(e.target.value)} maxLength={500} /></Field>
        <button className="btn primary" disabled={busy || title.trim().length < 2 || !isHttps(url)}>{busy ? 'Adding…' : 'Add'}</button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------- showcase

function ShowcasePart({ c }: { c: Home }) {
  const { uid } = useAuth()
  const q = useAsync(() => showcase(c.id), [c.id])
  const [picking, setPicking] = useState(false)
  const [busy, run] = useSubmit()
  const ids = (q.data?.items ?? []).map(i => i.post_id)
  const notes = new Map((q.data?.items ?? []).map(i => [i.post_id, i.note]))
  const shown = useRef<Post[]>([])   // the posts the feed actually shows, so each note sits under its own post
  const feature = (p: Post) => run(async () => {
    const note = prompt('A short note for the showcase (optional)', '') ?? ''
    try { await setShowcase(p.id, true, note); toast('Added to the showcase'); setPicking(false); q.reload() } catch (e) { toast(needs(e)) }
  })
  const unfeature = (id: string) => run(async () => { try { await setShowcase(id, false); toast('Taken out of the showcase'); q.reload() } catch (e) { toast(needs(e)) } })
  return (
    <section className="stack" style={{ gap: 12 }} aria-labelledby="cxt-sc">
      <div className="row between"><h2 id="cxt-sc" className="t-section">Showcase</h2>
        {q.data?.can_curate && <button className="btn sm" onClick={() => setPicking(true)}><Plus size={16} aria-hidden /> Feature a post</button>}</div>
      {q.loading && !q.data ? <Spinner /> : q.error ? <ErrorState message={needs(q.error)} onRetry={q.reload} />
        : !ids.length ? <p className="t-support">Nothing featured yet. {q.data?.can_curate ? 'Feature the best work members share here.' : 'Moderators feature the best work members share.'}</p>
        : <>
          {q.data!.can_curate && <ul className="stack cxt-list" style={{ gap: 6 }}>{q.data!.items.map(i => (
            <li key={i.post_id} className="cxt-entry"><Check size={14} aria-hidden /><span className="grow clamp-1 t-meta">{i.note || 'Featured'} · {dateOnly(i.created_at)}</span>
              <button className="btn sm ghost" disabled={busy} onClick={() => unfeature(i.post_id)}>Remove</button></li>))}</ul>}
          <Feed load={cur => (cur ? Promise.resolve([]) : fetchPosts({ uid: uid!, ids }).then(ps => (shown.current = ps.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)))))} deps={[c.id, ids.join()]}
            after={i => { const n = notes.get(shown.current[i]?.id ?? ''); return n ? <p className="t-meta cxt-note"><Sparkles size={12} aria-hidden /> {n}</p> : null }}
            empty={{ title: 'Nothing to show', text: 'The featured posts were removed.' }} />
        </>}
      {picking && <PostPicker title="Feature a post" community={c.id} empty="No posts in this community yet." action="Feature" onClose={() => setPicking(false)} onPick={feature} />}
    </section>
  )
}

