import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { useActiveStep } from './motion'
import { Phone, ScreenCheckout, ScreenDetails, ScreenDoor, ScreenEvent, ScreenHold, ScreenSeats, ScreenTicket, ScreenTiers } from './visuals'

const STEPS = [
  { h: 'Discover an event', p: 'It turns up in Discover, on a friend’s plan or on an organiser’s page, with the reason you’re seeing it.', Screen: ScreenEvent },
  { h: 'Explore the details', p: 'Line-up, start times in your time zone, the venue and directions, who’s hosting, and which of your friends are going.', Screen: ScreenDetails },
  { h: 'Compare ticket types', p: 'General, Early bird, VIP, VVIP and more. Each has its own price, perks and look, as the organiser sets them.', Screen: ScreenTiers },
  { h: 'See what’s available', p: 'Sold-out types say so. Where the organiser sells reserved seats, you see the seat plan and choose your own.', Screen: ScreenSeats },
  { h: 'Hold your selection', p: 'Your tickets or seats are held by the server for a few minutes while you pay. If the time runs out, they go back on sale for everyone.', Screen: ScreenHold },
  { h: 'Pay at checkout', p: 'The total, including any fee the organiser charges, is shown before you pay. Payment goes through PayFast, and a receipt follows.', Screen: ScreenCheckout },
  { h: 'Get your tickets', p: 'Tickets arrive in My tickets as soon as the payment is confirmed. If plans change, you can transfer a ticket to a friend.', Screen: ScreenTicket },
  { h: 'Walk in', p: 'The organiser’s door team scans your ticket. VYBE checks it against the event, the gate and the time, and the screen says Admit, Deny or Hold.', Screen: ScreenDoor },
]

/**
 * 05: the commercial journey. On wide screens the phone stays pinned while the steps scroll past it; on phones each step is a
 * card in a swipeable row with its own screen. Both are the same content; the text carries the meaning, the phones illustrate.
 */
export function Tickets() {
  const list = useRef<HTMLOListElement>(null)
  const active = useActiveStep(list, '.lx-step')
  return (
    <section id="tickets" className="lx-tix" aria-labelledby="lx-tix-h">
      <div className="lx-wrap">
        <h2 id="lx-tix-h" className="lx-h2">Find it. Choose it. Be there.</h2>
        <p className="lx-intro">VYBE sells tickets, takes payment and gets you through the door, so the event you found is the event you attend. Here is the whole way, with sample details.</p>
        <div className="lx-tix-grid">
          <ol ref={list} className="lx-steps" tabIndex={0} aria-label="From discovering an event to walking in">
            {STEPS.map(({ h, p, Screen }, i) => (
              <li key={h} className={`lx-step${i === active ? ' on' : ''}`}>
                <span className="lx-step-n" aria-hidden="true">{i + 1}</span>
                <h3 className="lx-h3">{h}</h3>
                <p>{p}</p>
                <div className="lx-step-phone"><Phone label="Sample details"><Screen /></Phone></div>
              </li>
            ))}
          </ol>
          <div className="lx-tix-pin">
            <Phone className="lx-tix-phone" label="Sample details">
              {STEPS.map(({ h, Screen }, i) => <div key={h} className={`lx-layer${i === active ? ' on' : ''}`}><Screen /></div>)}
            </Phone>
            <ol className="lx-dots" aria-hidden="true">{STEPS.map((s, i) => <li key={s.h} className={i === active ? 'on' : ''} />)}</ol>
          </div>
        </div>
        <p className="lx-fine">
          Refunds for cancelled or moved events follow the <Link to="/legal/payments">Payments, Tickets and Refunds policy</Link>. Organisers choose their ticket types, prices and any service fee.
        </p>
      </div>
    </section>
  )
}
