import type { ReactNode } from 'react'
import { CalendarDays, Check, Clock, Heart, Lock, MapPin, Mic, Play, Radio, ScanLine, Sparkles, Users } from 'lucide-react'
import { TicketStub } from '../../components/tickets/TicketStub'
import { VMark } from '../../brand/Logo'

/**
 * Product illustrations for the landing page. They are drawn in code, from the app's own ticket component and tier colours,
 * so they look like VYBE without pretending to be screenshots. Every detail is a sample: no real event, person or price.
 * Each frame carries a visible "Sample" label, and the frames are hidden from screen readers (the text beside them says the
 * same thing in words).
 */

export const SAMPLE = { event: 'Golden Hour Sessions', venue: 'Sample venue', city: 'Johannesburg', date: 'Sat 14 Mar', time: '18:00 SAST' }

export function Phone({ children, label = 'Sample', className = '' }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <div className={`lx-phone ${className}`} aria-hidden="true">
      <div className="lx-phone-bar"><span>9:41</span><span className="lx-phone-notch" /><span>VYBE</span></div>
      <div className="lx-phone-screen">{children}</div>
      <span className="lx-sample">{label}</span>
    </div>
  )
}

function Poster({ small }: { small?: boolean }) {
  return (
    <div className={`lx-poster${small ? ' sm' : ''}`}>
      <VMark size={small ? 70 : 140} tone="light" className="lx-poster-v" />
      <span className="lx-poster-date">{SAMPLE.date}</span>
    </div>
  )
}

function Faces({ n = 3 }: { n?: number }) {
  const letters = ['L', 'S', 'T', 'A', 'N']
  return <span className="lx-faces">{letters.slice(0, n).map((l, i) => <i key={l} style={{ '--i': i } as React.CSSProperties}>{l}</i>)}</span>
}

/** A QR-like pattern. Deliberately not a QR code: it cannot be scanned, so a screenshot of the page can't pass as a ticket. */
export function FakeCode({ size = 84 }: { size?: number }) {
  const cells: ReactNode[] = []
  const finder = (x: number, y: number) => x < 3 && y < 3
  for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) {
    const inFinder = finder(x, y) || finder(12 - x, y) || finder(x, 12 - y)
    if (inFinder) continue
    if (((x * 7 + y * 13 + x * y) % 5) < 2) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />)
  }
  const box = (x: number, y: number) => <g key={`f${x}${y}`}><rect x={x} y={y} width="3" height="3" fill="none" stroke="currentColor" strokeWidth=".6" /><rect x={x + 1} y={y + 1} width="1" height="1" /></g>
  return <svg className="lx-code" viewBox="-.5 -.5 14 14" width={size} height={size} fill="currentColor">{cells}{box(0, 0)}{box(10, 0)}{box(0, 10)}</svg>
}

/* ---------------------------------------------------------------- the eight ticket-journey screens */

export function ScreenEvent() {
  return (
    <div className="lx-scr">
      <Poster />
      <h4 className="lx-scr-title">{SAMPLE.event}</h4>
      <p className="lx-scr-meta"><CalendarDays size={13} /> {SAMPLE.date}, {SAMPLE.time}</p>
      <p className="lx-scr-meta"><MapPin size={13} /> {SAMPLE.venue}, {SAMPLE.city}</p>
      <p className="lx-scr-why"><Sparkles size={12} /> Because you follow live music near {SAMPLE.city}</p>
      <div className="lx-scr-row"><span className="lx-pill ghost">Interested</span><span className="lx-pill">Get tickets</span></div>
    </div>
  )
}

export function ScreenDetails() {
  return (
    <div className="lx-scr">
      <Poster small />
      <h4 className="lx-scr-title">Line-up</h4>
      <ul className="lx-scr-list">
        <li><span>Sample artist one</span><em>18:30</em></li>
        <li><span>Sample artist two</span><em>20:00</em></li>
        <li><span>Sample headliner</span><em>21:30</em></li>
      </ul>
      <p className="lx-scr-meta"><Clock size={13} /> Doors 18:00, your time zone shown</p>
      <p className="lx-scr-meta"><Users size={13} /> <Faces /> 3 friends going</p>
      <div className="lx-scr-row"><span className="lx-pill ghost">Directions</span><span className="lx-pill ghost">Add to calendar</span></div>
    </div>
  )
}

export function ScreenTiers() {
  return (
    <div className="lx-scr lx-scr-tiers">
      <h4 className="lx-scr-title">Choose tickets</h4>
      <TicketStub compact tier="early_bird" name="Early bird" price="R150" stub={<span className="lx-stub-note">Sold out</span>} spent />
      <TicketStub compact tier="general" name="General admission" price="R180" />
      <TicketStub compact tier="vip" name="VIP" price="R450" />
      <TicketStub compact tier="vvip" name="VVIP" price="R950" />
    </div>
  )
}

export function ScreenSeats() {
  const rows = 7, cols = 11
  const taken = (r: number, c: number) => ((r * 5 + c * 3) % 7) < 2
  const picked = (r: number, c: number) => r === 3 && (c === 5 || c === 6)
  return (
    <div className="lx-scr">
      <h4 className="lx-scr-title">Choose seats</h4>
      <div className="lx-stage">Stage</div>
      <svg className="lx-seats" viewBox={`0 0 ${cols * 10} ${rows * 10}`}>
        {Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => (
          <rect key={`${r}-${c}`} x={c * 10 + 1.5} y={r * 10 + 1.5} width="7" height="7" rx="2"
            className={picked(r, c) ? 'picked' : taken(r, c) ? 'taken' : 'free'} />
        )))}
      </svg>
      <ul className="lx-legend"><li><i className="free" />Available</li><li><i className="taken" />Taken</li><li><i className="picked" />Your choice</li></ul>
      <p className="lx-scr-meta">Section A, Row D, Seats 6–7</p>
    </div>
  )
}

export function ScreenHold() {
  return (
    <div className="lx-scr">
      <h4 className="lx-scr-title">Your selection</h4>
      <ul className="lx-scr-list">
        <li><span>VIP, Row D, Seat 6</span><em>R450</em></li>
        <li><span>VIP, Row D, Seat 7</span><em>R450</em></li>
      </ul>
      <p className="lx-hold"><Clock size={14} /> Seats held for you <b>07:42</b></p>
      <p className="lx-scr-fine">The hold comes from the server. If it runs out, the seats go back on sale.</p>
      <div className="lx-scr-row"><span className="lx-pill wide">Continue to checkout</span></div>
    </div>
  )
}

export function ScreenCheckout() {
  return (
    <div className="lx-scr">
      <h4 className="lx-scr-title">Checkout</h4>
      <ul className="lx-scr-list">
        <li><span>2 × VIP</span><em>R900</em></li>
        <li><span>Service fee</span><em>R36</em></li>
        <li className="total"><span>Total</span><em>R936</em></li>
      </ul>
      <p className="lx-scr-fine">Any fee the organiser charges is shown before you pay. A receipt follows the payment.</p>
      <div className="lx-scr-row"><span className="lx-pill wide"><Lock size={13} /> Pay with PayFast</span></div>
    </div>
  )
}

export function ScreenTicket() {
  return (
    <div className="lx-scr lx-scr-ticket">
      <h4 className="lx-scr-title">My tickets</h4>
      <TicketStub tier="vip" design="foil" name="VIP" eventTitle={SAMPLE.event} meta={<>{SAMPLE.date}, Row D, Seat 6</>} stub={<FakeCode size={64} />} />
      <p className="lx-scr-fine">The code on a real ticket is signed and keeps changing, so a screenshot won't get anyone in.</p>
    </div>
  )
}

export function ScreenDoor() {
  return (
    <div className="lx-scr lx-scr-door">
      <p className="lx-scr-meta"><ScanLine size={13} /> Gate 2, entry</p>
      <div className="lx-admit"><Check size={48} strokeWidth={3} /><b>Admit</b><span>VIP, Row D, Seat 6</span></div>
      <p className="lx-scr-fine">Admit, deny or hold, always in words and an icon as well as a colour.</p>
    </div>
  )
}

/* ---------------------------------------------------------------- vignettes for other sections */

export function ChatVignette() {
  return (
    <div className="lx-chat" aria-hidden="true">
      <div className="lx-chat-head"><Faces n={1} /><b>Lerato</b><span className="lx-e2e"><Lock size={11} /> Encrypted</span></div>
      <p className="lx-bub them">Golden Hour on Saturday?</p>
      <p className="lx-bub me">I'm in. Making it a plan</p>
      <div className="lx-bub me card"><CalendarDays size={14} /><span><b>{SAMPLE.event}</b><br />Sat, 18:00, 3 going</span></div>
      <p className="lx-bub them voice"><Mic size={13} /><span className="lx-wave" /> 0:12</p>
      <span className="lx-sample">Sample</span>
    </div>
  )
}

export function PlanVignette() {
  return (
    <div className="lx-plan" aria-hidden="true">
      <p className="lx-plan-k">Plan</p>
      <h4>Sunday picnic, then the open-air film</h4>
      <p className="lx-scr-meta"><CalendarDays size={13} /> Sun 15 Mar, 14:00 SAST</p>
      <p className="lx-scr-meta"><MapPin size={13} /> Sample park</p>
      <div className="lx-rsvp"><span className="on"><Check size={13} /> Going</span><span>Interested</span><span>Can't go</span></div>
      <p className="lx-scr-meta"><Faces n={4} /> 4 going, 2 invited</p>
      <span className="lx-sample">Sample</span>
    </div>
  )
}

const FILM: { kind: string; line: string; icon: ReactNode }[] = [
  { kind: 'Post', line: 'Up to ten photos and videos, a song, the people you were with.', icon: <Heart size={18} /> },
  { kind: 'Reel', line: 'Short vertical video, full screen, sound on.', icon: <Play size={18} /> },
  { kind: 'Memory', line: 'Shared for 24 hours, unless you keep it as a highlight.', icon: <Clock size={18} /> },
  { kind: 'Recap', line: 'One experience told in chapters by the people who were there.', icon: <Sparkles size={18} /> },
  { kind: 'Live', line: 'Broadcast as it happens, to everyone, friends or ticket holders.', icon: <Radio size={18} /> },
]
export const FILM_ITEMS = FILM

export function DoorVignette() {
  return (
    <div className="lx-door" aria-hidden="true">
      <div className="lx-door-head"><span>Gate 2</span><span className="lx-online">Online</span></div>
      <div className="lx-admit"><Check size={40} strokeWidth={3} /><b>Admit</b><span>General admission</span></div>
      <ul className="lx-door-log">
        <li><Check size={12} /> Admit, VIP</li>
        <li className="deny"><span>✕</span> Deny, already used at 19:02</li>
        <li><Check size={12} /> Admit, General</li>
      </ul>
      <span className="lx-sample">Sample</span>
    </div>
  )
}
