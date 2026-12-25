import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { PlanForm } from '../components/PlanForm'
import { PlanCard } from '../components/PlanCard'
import { CategoryRail, type Tile } from '../components/discover/CategoryRail'
import { buildTiles } from '../lib/tiles'
import { useCategories } from '../lib/discover'
import { Empty, ErrorState, Spinner, toast } from '../ui'
import type { EventRow } from '../lib/types'
import { NextPanel } from '../components/NextPanel'
import { PLAN_KINDS, type PlanKind } from '../lib/plans'

type Tab = 'discover' | 'upcoming' | 'together' | 'past'
const SEL = '*, profiles:host(id,username,display_name,avatar_path)'

const BLURB: Record<Tab, string> = {
  discover: 'What’s coming up. Say you’re going and your friends can see.',
  upcoming: 'Plans you’re going to or hosting, drafts included.',
  together: 'Plans with a decision or a job still open. Vote and pitch in.',
  past: 'Where you’ve been. Add to the shared memories.',
}
const EMPTY: Record<Tab, [string, string]> = {
  discover: ['No upcoming plans', 'Start something and invite your people.'],
  upcoming: ['Nothing coming up', 'Say you’re going to a plan from Discover and it will appear here.'],
  together: ['Nothing to plan together', 'Open a plan you’re going to and ask the group a question or add a job.'],
  past: ['No experiences yet', 'Plans you went to show up here afterwards.'],
}

export default function Plans() {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>('discover')
  useEffect(() => { document.title = 'Plans · VYBE' }, [])

  const cats = useCategories()
  const [kind, setKind] = useState<PlanKind | ''>('')
  const list = useAsync(async () => {
    if (tab !== 'discover') {
      // The member's own plans, worked out on the server (migration 84): going or hosting, planning together, or past.
      const { data, error } = await supabase.rpc('my_plans', { p_tab: tab }).select(SEL)
      if (error) throw error
      return (data ?? []) as unknown as (EventRow & { _rsvp?: string })[]
    }
    let q = supabase.from('events').select(SEL).gte('starts_at', new Date().toISOString()).eq('status', 'active').order('starts_at').limit(50)
    if (kind) q = q.eq('plan_kind', kind)
    const { data, error } = await q
    if (error) throw error
    return (data ?? []) as unknown as (EventRow & { _rsvp?: string })[]
  }, [tab, uid, kind])

  if (params.get('new')) {
    // "Invite to a plan" from a friend's profile: once the plan is saved, they are invited to it (the same invite the
    // plan's Invite friends sheet sends; the database only lets hosts invite their friends).
    const invite = params.get('invite')
    const saved = async (id: string, opts?: { setUpStream?: boolean }) => {
      const ids = (invite ?? '').split(',').filter(x => /^[0-9a-f-]{36}$/.test(x)).slice(0, 50)
      if (ids.length) {
        let sent = 0                                     // one at a time, so one that is refused does not stop the rest
        for (const user_id of ids) if (!(await supabase.from('event_rsvps').insert({ event_id: id, user_id, status: 'invited' })).error) sent++
        toast(sent === ids.length ? (sent === 1 ? 'Plan saved and your friend is invited' : `Plan saved and ${sent} friends are invited`)
          : sent ? `Plan saved. ${sent} of ${ids.length} invited` : 'The plan is saved, but the invite didn’t go through. Use Invite friends on the plan.')
      }
      nav(`/app/plans/${id}${opts?.setUpStream ? '?tab=broadcast' : ''}`, { replace: true })
    }
    return <PlanForm onSaved={(id, opts) => void saved(id, opts)} onCancel={() => setParams({})} />
  }
  const TABS: { id: Tab; label: string }[] = [{ id: 'discover', label: 'Discover' }, { id: 'upcoming', label: 'Your upcoming' }, { id: 'together', label: 'Planning together' }, { id: 'past', label: 'Your experiences' }]
  return (
    <div className="shz">
      <header className="shz-head">
        <div className="row between">
          <h1 className="t-display-sm">Plans</h1>
          <button className="btn primary sm" onClick={() => setParams({ new: '1' })}><Plus size={18} aria-hidden /> New plan</button>
        </div>
        <p className="shz-blurb">{BLURB[tab]}</p>
        <div className="dfilters" role="tablist" aria-label="Plans">
          {TABS.map(t => <button key={t.id} role="tab" type="button" className="dfilter" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
        </div>
        {tab === 'discover' && (
          <div className="chips pl-kinds" role="radiogroup" aria-label="Kind of plan">
            <button type="button" role="radio" aria-checked={!kind} className="chip" onClick={() => setKind('')}>All</button>
            {PLAN_KINDS.map(k => <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} className="chip" onClick={() => setKind(k.id)}>{k.label}</button>)}
          </div>
        )}
      </header>
      <NextPanel />
      {list.loading ? <Spinner /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : !list.data?.length ? (
        <Empty title={EMPTY[tab][0]} action={<button className="btn primary" onClick={() => setParams({ new: '1' })}>Create a plan</button>}>
          {EMPTY[tab][1]}
        </Empty>
      ) : (() => {
        // Category by category, like Discover: a gliding row of categories, then one swipeable row per category.
        const label = new Map(cats.map(c => [c.slug, c.label]))
        const groups = new Map<string, typeof list.data>()
        for (const e of list.data) { const k = e.category && label.has(e.category) ? e.category : 'other'; groups.set(k, [...(groups.get(k) ?? []), e]) }
        const order = [...cats.map(c => c.slug), 'other'].filter(k => groups.has(k))
        const defs = new Map(buildTiles(cats).map(t => [t.id, t]))
        const tiles: Tile[] = order.map(k => { const d = defs.get(k); return { id: k, label: k === 'other' ? 'More plans' : label.get(k) ?? k, icon: d?.icon ?? Plus, accent: d?.accent ?? '#7c4dff' } })
        const jump = (k: string) => document.getElementById(`sec-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        return (
          <>
            {tiles.length > 1 && <CategoryRail tiles={tiles} label="Plan categories" onPick={jump} />}
            {order.map(k => (
              <section key={k} className="sec" aria-labelledby={`h-${k}`}>
                <h2 id={`sec-${k}`} className="sec-h"><span id={`h-${k}`}>{k === 'other' ? 'More plans' : label.get(k)}</span></h2>
                <ul className="hscroll">{groups.get(k)!.map(e => <li key={e.id}><PlanCard e={e} rsvp={e._rsvp} /></li>)}</ul>
              </section>
            ))}
          </>
        )
      })()}
    </div>
  )
}
