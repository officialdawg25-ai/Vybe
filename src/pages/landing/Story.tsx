import { useRef, useState, type KeyboardEvent } from 'react'
import { CalendarDays, Compass, MessageCircle, Share2, Sprout, Ticket } from 'lucide-react'
import { VMark } from '../../brand/Logo'

/* ---------------------------------------------------------------- 02 the problem */

/** Where a night out usually lives today. Generic on purpose: no other service is named or compared. */
const FRAGMENTS = [
  { t: 'A screenshot of a flyer', x: 22, y: -30, r: -6 },
  { t: 'A group chat that went quiet', x: 30, y: -6, r: 4 },
  { t: 'A ticket link from someone’s story', x: -32, y: 12, r: 3 },
  { t: 'A payment app', x: 40, y: 14, r: -3 },
  { t: 'A pin somebody dropped', x: -26, y: 28, r: 5 },
  { t: 'An artist you follow somewhere else', x: 26, y: 35, r: -5 },
  { t: 'A calendar invite nobody answered', x: -4, y: 34, r: 2, wide: true },
  { t: 'A camera roll full of the night', x: 40, y: -20, r: -2, wide: true },
]

export function Problem() {
  return (
    <section id="why" className="lx-why" data-scroll="pin" aria-labelledby="lx-why-h">
      <div className="lx-why-stage">
        <h2 id="lx-why-h" className="lx-h2 lx-why-h">Finding something worth experiencing shouldn’t mean navigating a dozen disconnected places.</h2>
        <ul className="lx-frags" aria-label="Where plans usually end up">
          {FRAGMENTS.map((f, i) => (
            <li key={f.t} className={`lx-frag${f.wide ? ' wide' : ''}`} style={{ '--x': `${f.x}vw`, '--y': `${f.y}vh`, '--r': `${f.r}deg`, '--i': i } as React.CSSProperties}>{f.t}</li>
          ))}
        </ul>
        <div className="lx-why-v" aria-hidden="true"><VMark size={180} tone="light" /></div>
        <p className="lx-why-turn">Imagine bringing more of those experiences together.</p>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 03 the ecosystem */

const AREAS = [
  { id: 'discover', name: 'Discover', icon: Compass, href: '#discover',
    line: 'Find events, people, artists, communities and opportunities, near you or anywhere you choose.',
    items: ['Events, concerts and shows', 'Artists, venues and organisers', 'Communities and people', 'Live broadcasts and opportunities'], next: 'Something catches your eye, so you bring someone along.' },
  { id: 'connect', name: 'Connect', icon: MessageCircle, href: '#people',
    line: 'Friends, follows and conversations that carry on before and after the plan.',
    items: ['Friend requests and follows', 'One-to-one and group chats', 'Voice and video calls', 'Memories that last 24 hours'], next: 'A conversation turns into a date and a time.' },
  { id: 'plan', name: 'Plan', icon: CalendarDays, href: '#plans',
    line: 'Turn “we should” into a plan people can actually say yes to.',
    items: ['Plans with a time, place and time zone', 'Invites and RSVPs', 'Calendar download and directions', 'Plans inside communities'], next: 'If it needs a ticket, you get it in the same place.' },
  { id: 'experience', name: 'Experience', icon: Ticket, href: '#tickets',
    line: 'Tickets, seats, checkout and the door, from the event page to walking in.',
    items: ['Ticket types from General to VVIP', 'Reserved seats where offered', 'Checkout through PayFast', 'Signed tickets scanned at the door'], next: 'Then the night happens, and people want to keep it.' },
  { id: 'share', name: 'Share', icon: Share2, href: '#content',
    line: 'Posts, Reels, Memories, Recaps and Live: different ways to tell what happened.',
    items: ['Photo and video posts with songs', 'Reels', 'Recaps told in chapters', 'Live broadcasts'], next: 'What you share is how other people discover what to do next.' },
  { id: 'grow', name: 'Grow', icon: Sprout, href: '#artists',
    line: 'Tools for artists, creators, communities and organisers to build an audience and earn.',
    items: ['Creator HQ and Brand Studio', 'Bookings and opportunities', 'Organisation pages and ticketing', 'Paid community memberships'], next: 'Which brings new things for everyone else to discover.' },
]

/** Tabs drawn as a ring: arrow keys move between areas (roving tabindex), the panel says what each one holds and what it leads to. */
export function Ecosystem() {
  const [active, setActive] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const onKey = (e: KeyboardEvent) => {
    const n = AREAS.length
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (active + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (active + n - 1) % n
      : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (to < 0) return
    e.preventDefault(); setActive(to); tabs.current[to]?.focus()
  }
  const a = AREAS[active]
  return (
    <section id="ecosystem" className="lx-eco" aria-labelledby="lx-eco-h">
      <div className="lx-wrap">
        <h2 id="lx-eco-h" className="lx-h2">One ecosystem. More ways to experience life.</h2>
        <p className="lx-intro">Six parts of VYBE, one account. Each leads into the next, so finding something and actually going are never far apart.</p>
        <div className="lx-eco-grid">
          <div className="lx-ring" style={{ '--a': active } as React.CSSProperties}>
            <svg className="lx-ring-lines" viewBox="-100 -100 200 200" aria-hidden="true">
              <circle r="78" />
              {AREAS.map((_, i) => {
                const ang = (i / AREAS.length) * Math.PI * 2 - Math.PI / 2
                return <line key={i} x1="0" y1="0" x2={Math.cos(ang) * 78} y2={Math.sin(ang) * 78} className={i === active ? 'on' : ''} />
              })}
            </svg>
            <div className="lx-ring-core" aria-hidden="true"><VMark size={54} tone="light" /></div>
            <div role="tablist" aria-label="Parts of VYBE" aria-orientation="horizontal" className="lx-ring-tabs" onKeyDown={onKey}>
              {AREAS.map((x, i) => (
                <button key={x.id} ref={el => { tabs.current[i] = el }} role="tab" id={`lx-tab-${x.id}`} aria-selected={i === active} aria-controls="lx-eco-panel"
                  tabIndex={i === active ? 0 : -1} className="lx-node" style={{ '--n': i } as React.CSSProperties} onClick={() => setActive(i)}>
                  <x.icon size={20} aria-hidden /><span>{x.name}</span>
                </button>
              ))}
            </div>
          </div>
          <div id="lx-eco-panel" role="tabpanel" aria-labelledby={`lx-tab-${a.id}`} className="lx-eco-panel" key={a.id}>
            <h3 className="lx-h3">{a.name}</h3>
            <p className="lx-eco-line">{a.line}</p>
            <ul className="lx-ticks">{a.items.map(t => <li key={t}>{t}</li>)}</ul>
            <p className="lx-eco-next">{a.next}</p>
            <a className="lx-textlink" href={a.href}>More about {a.name.toLowerCase()}</a>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 04 discover */

const BAND_A = ['Events', 'Concerts & shows', 'Artists & venues', 'Communities', 'Live']
const BAND_B = ['People', 'Opportunities', 'Reels', 'Recaps', 'Plans near you']

export function Discover() {
  return (
    <section id="discover" className="lx-disc lx-paper" aria-labelledby="lx-disc-h">
      <div className="lx-wrap">
        <h2 id="lx-disc-h" className="lx-h2">Your next experience could be closer than you think.</h2>
        <p className="lx-intro">Discover is where VYBE shows you what’s beyond your circle: things to do, people to meet and places to be.</p>
      </div>
      <div className="lx-bands" data-scroll="view" aria-hidden="true">
        <p className="lx-band a">{[...BAND_A, ...BAND_A].map((w, i) => <span key={i}>{w}</span>)}</p>
        <p className="lx-band b">{[...BAND_B, ...BAND_B].map((w, i) => <span key={i}>{w}</span>)}</p>
      </div>
      <p className="lx-sr">In Discover: events, concerts and shows, artists and venues, communities, live broadcasts, people, opportunities, Reels, Recaps and plans near you.</p>
      <div className="lx-wrap">
        <dl className="lx-facts">
          <div><dt>Choose where</dt><dd>All locations, a place you pick, or near you. Your device location is only read when you choose Near me.</dd></div>
          <div><dt>Ordered honestly</dt><dd>By date, by distance, or by the interests you choose, never by an invented popularity score.</dd></div>
          <div><dt>Always explained</dt><dd>Suggestions say why you’re seeing them, and rails you don’t want can be hidden.</dd></div>
        </dl>
      </div>
    </section>
  )
}
