import { useEffect, useState } from 'react'
import { Briefcase, CalendarClock, Check, ChevronRight, Disc3, ImagePlus, Quote, Radio, Share2, Store, Wand2 } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import {
  OPEN_TO, VISIBILITY, getBrandKit, getCreatorDisciplines, listCredits, listPortfolio, saveCreator, setDisciplines, stopCreator,
  type CreatorDiscipline, type CreatorProfile, type Discipline, type OpenTo, type Visibility,
} from '../../lib/creator'
import { myReleases } from '../../lib/music'
import { listServices, myBookings } from '../../lib/bookings'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { AssistDraft } from '../AssistDraft'
import { Field, Spinner, errMsg, toast } from '../../ui'
import { DisciplineSelect, Panel, Stats, Tile, shareLink } from './parts'
import { GoLiveSheet, ScheduleSheet } from '../LiveSheets'

const OPEN_HELP: Record<OpenTo, string> = {
  bookings: 'With Bookings on, people can book and pay you in the app.',
  collaborations: 'Other creators know you’re up for making things together.',
  commissions: 'Clients can ask for custom work.',
  teaching: 'You offer lessons, classes or mentoring.',
}

export function Overview({ c, all, onSaved, go }: { c: CreatorProfile; all: Discipline[]; onSaved: () => void; go: (tab: string) => void }) {
  const { uid, profile } = useAuth()
  const [sheet, setSheet] = useState<null | 'live' | 'schedule'>(null)
  // Each count is optional: one failing part must not blank the overview.
  const d = useAsync(async () => {
    const safe = <T,>(p: Promise<T>, empty: T) => p.catch(() => empty)
    const [items, kit, releases, services, bookings, credits] = await Promise.all([
      safe(listPortfolio(uid!), []), safe(getBrandKit(uid!), null), safe(myReleases(uid!), []), safe(listServices(uid!), []), safe(myBookings(), []), safe(listCredits(uid!), []),
    ])
    return { items, kit, releases, services, waiting: bookings.filter(b => b.creator === uid && b.status === 'requested').length, credits }
  }, [uid])
  const x = d.data
  const steps: [boolean, string, string][] = x ? [
    [Boolean(c.headline && c.about), 'Write your headline and about', 'identity'],
    [Boolean(x.kit?.logo_path || x.kit?.palette.length), 'Set your brand colours or logo', 'brand'],
    [x.items.length >= 3, 'Add at least 3 pieces to your portfolio', 'portfolio'],
    [x.releases.some(r => r.status === 'published') || x.services.length > 0, 'Publish music or list a service', x.releases.length ? 'music' : 'bookings'],
    [x.credits.length > 0, 'Add a credit so people can trust your experience', 'career'],
  ] : []
  const done = steps.filter(s => s[0]).length
  const url = `${PUBLIC_ORIGIN}/app/u/${profile?.username}?tab=work`
  const jump = (to: string) => (to === 'identity' ? document.getElementById('hq-h')?.focus() : go(to))

  return (
    <div className="stack" style={{ gap: 16 }}>
      {d.loading ? <Spinner /> : x && (
        <>
          <Stats items={[
            { label: 'Portfolio pieces', value: x.items.length },
            { label: 'Releases', value: x.releases.length },
            { label: 'Services', value: x.services.filter(s => s.active).length },
            { label: 'Requests waiting', value: x.waiting },
          ]} />
          {done < steps.length && (
            <Panel id="hq-ready" title="Get your page booking-ready" sub={`${done} of ${steps.length} done`}>
              <progress className="hq-progress" max={steps.length} value={done} aria-label="Page completeness" />
              <ul className="hq-steps">{steps.map(([ok, label, to]) => (
                <li key={label}><button type="button" disabled={ok} onClick={() => jump(to)}><span className={`hq-step-i${ok ? ' ok' : ''}`} aria-hidden>{ok && <Check size={14} />}</span><span>{label}</span>{!ok && <ChevronRight size={16} aria-hidden />}</button></li>
              ))}</ul>
            </Panel>
          )}
        </>
      )}

      <section aria-labelledby="hq-quick">
        <h2 id="hq-quick" className="t-section" style={{ marginBottom: 8 }}>Do something</h2>
        <div className="hq-tiles">
          <Tile icon={ImagePlus} title="Add work" sub="To your portfolio" onClick={() => go('portfolio')} />
          <Tile icon={Disc3} title="Upload music" sub="Single, EP or album" onClick={() => go('music')} />
          <Tile icon={Wand2} title="Make a poster" sub="Posts, flyers, covers" onClick={() => go('brand')} />
          <Tile icon={Radio} title="Go live" sub="Start right now" onClick={() => setSheet('live')} />
          <Tile icon={CalendarClock} title="Schedule a live" sub="Free or paid passes" onClick={() => setSheet('schedule')} />
          <Tile icon={Store} title="Add a service" sub="Let people book you" onClick={() => go('bookings')} />
          <Tile icon={Quote} title="Get recommended" sub="Ask friends and clients" onClick={() => go('career')} />
          <Tile icon={Briefcase} title="Find opportunities" sub="Gigs and open calls" to="/app/discover/opportunities" />
          <Tile icon={Share2} title="Share your page" sub="Send your creator link" onClick={() => void shareLink(`${profile?.display_name} on VYBE`, url)} />
        </div>
      </section>

      <Identity c={c} all={all} onSaved={onSaved} />

      {sheet === 'live' && <GoLiveSheet onClose={() => setSheet(null)} />}
      {sheet === 'schedule' && <ScheduleSheet onClose={() => setSheet(null)} />}
    </div>
  )
}

function Identity({ c, all, onSaved }: { c: CreatorProfile; all: Discipline[]; onSaved: () => void }) {
  const { uid } = useAuth()
  const [headline, setHeadline] = useState(c.headline)
  const [about, setAbout] = useState(c.about)
  const [openTo, setOpenTo] = useState<OpenTo[]>(c.open_to)
  const [vis, setVis] = useState<Visibility>(c.visibility)
  const mine = useAsync(() => getCreatorDisciplines(uid!), [uid])
  const [picked, setPicked] = useState<string[] | null>(null)
  useEffect(() => { if (mine.data && picked === null) setPicked(mine.data.map(d => d.discipline)) }, [mine.data, picked])
  const [busy, submit] = useSubmit()

  const save = () => submit(async () => {
    try {
      await saveCreator(uid!, { headline, about, open_to: openTo, visibility: vis })
      if (picked) {
        const since = new Map((mine.data ?? []).map(d => [d.discipline, d.since_year]))
        await setDisciplines(picked.map((d, i): CreatorDiscipline => ({ discipline: d, is_primary: i === 0, since_year: since.get(d) ?? null })))
        mine.reload()
      }
      toast('Saved'); onSaved()
    } catch (e) { toast(errMsg(e)) }
  })
  const off = () => submit(async () => {
    if (!window.confirm('Turn off Creator HQ? Your creator page, brand kit, portfolio, credits and goals will be deleted. Your profile and posts stay.')) return
    try { await stopCreator(uid!); toast('Creator HQ is off'); onSaved() } catch (e) { toast(errMsg(e)) }
  })

  return (
    <>
      <div className="hq-grid">
        <Panel id="hq-id" title="Creator identity" sub="The top of your creator page">
          <Field id="hq-h" label="Headline" hint="One line people remember you by"><input id="hq-h" className="input" maxLength={120} value={headline} onChange={e => setHeadline(e.target.value)} /></Field>
          <Field id="hq-a" label="About" hint={`${about.length}/2000`}><textarea id="hq-a" className="input" rows={6} maxLength={2000} value={about} onChange={e => setAbout(e.target.value)} /></Field>
          <div className="wh-row"><AssistDraft task="artist_bio" label="Write a press bio" title="Press bio" notes notesLabel="Your notes"
            notesHint="Where you’re from, your sound, releases, shows, collaborators. Only what you write here is used." useLabel="Use as About" onUse={t => setAbout(t.slice(0, 2000))} /></div>
          {mine.loading || picked === null ? <Spinner /> : <DisciplineSelect all={all} picked={picked} onChange={setPicked} />}
        </Panel>
        <Panel id="hq-open" title="Availability and privacy" sub="What people can approach you for">
          <div className="hq-toggles" role="group" aria-label="Open to">
            {OPEN_TO.map(([k, label]) => {
              const on = openTo.includes(k)
              return <button key={k} type="button" className={`hq-toggle${on ? ' on' : ''}`} aria-pressed={on} aria-label={label} onClick={() => setOpenTo(on ? openTo.filter(y => y !== k) : [...openTo, k])}>
                <span className="hq-toggle-t"><b>{label}</b><small>{OPEN_HELP[k]}</small></span><span className="hq-switch" aria-hidden />
              </button>
            })}
          </div>
          <Field id="hq-vis" label="Who can see your creator page">
            <select id="hq-vis" className="input" value={vis} onChange={e => setVis(e.target.value as Visibility)}>{VISIBILITY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </Field>
        </Panel>
      </div>
      <div className="hq-save">
        <button className="btn primary" disabled={busy || (picked?.length ?? 0) === 0} onClick={save}>Save</button>
        <button className="btn ghost sm hq-off" disabled={busy} onClick={off}>Turn off Creator HQ</button>
      </div>
    </>
  )
}
