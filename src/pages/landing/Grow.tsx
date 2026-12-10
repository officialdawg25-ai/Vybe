import { Link } from 'react-router-dom'
import { DoorVignette } from './visuals'

/* ---------------------------------------------------------------- 08 artists and creators */

const HQ = [
  { name: 'Brand Studio', line: 'Your palette, fonts, logo, tagline and tone in one brand kit.' },
  { name: 'Portfolio', line: 'Your best work and credits, on your profile.' },
  { name: 'Music', line: 'Release your music on VYBE, with its own release page and player.' },
  { name: 'Bookings', line: 'Take booking requests, agree a price and get paid through VYBE.' },
  { name: 'Stage', line: 'A place in Watch for performances and sets.' },
  { name: 'Opportunities', line: 'Gigs, collaborations, casting, commissions, jobs and open calls from organisations, with applications.' },
  { name: 'Career', line: 'Goals you set and track for yourself.' },
  { name: 'VYBE Intelligence', line: 'Writing help and first drafts that you review before anything is used.' },
]

export function Artists() {
  return (
    <section id="artists" className="lx-artists" aria-labelledby="lx-art-h">
      <div className="lx-wrap lx-art-grid">
        <div className="lx-art-head">
          <h2 id="lx-art-h" className="lx-h2">Your creativity deserves room to grow.</h2>
          <p className="lx-intro">Creator HQ is where artists and creators build an identity, find an audience and turn work into income.</p>
          <Link className="lx-btn" to="/signup" data-cta="artists-join">Start your Creator HQ</Link>
        </div>
        <div>
          <ul className="lx-index">
            {HQ.map(h => <li key={h.name}><h3>{h.name}</h3><p>{h.line}</p></li>)}
          </ul>
          <div className="lx-soon" aria-labelledby="lx-soon-h">
            <p id="lx-soon-h" className="lx-soon-h"><span className="lx-tag">Being built</span> Not available yet</p>
            <ul>
              <li><b>AI Artist Manager</b>, to help plan releases, bookings and next steps.</li>
              <li><b>Electronic press kits</b>, generated from your profile, portfolio and brand kit.</li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 11 organisers */

const ORG = [
  { h: 'Set up', p: 'An organisation page with its own identity, separate from your personal profile, and a team with owner, admin and editor roles.' },
  { h: 'Create', p: 'Draft an event, add the line-up, artwork and venue, then publish. Followers and community members are told once.' },
  { h: 'Sell', p: 'Ticket types and tiers, branded tickets, reserved seating, zones, sessions and re-entry rules, with sales you can review.' },
  { h: 'Admit', p: 'Door staff scan at named gates. If the connection drops, the scanner says Not verified rather than letting anyone through.' },
  { h: 'Get paid', p: 'Payouts after the event to your verified bank details, less the fees shown in the app.' },
]

export function Organisers() {
  return (
    <section id="organisers" className="lx-org lx-paper" aria-labelledby="lx-org-h">
      <div className="lx-wrap lx-split">
        <div>
          <h2 id="lx-org-h" className="lx-h2">Bring your experiences to more people.</h2>
          <p className="lx-intro">For promoters, venues, collectives and brands that put on events. Everything from the listing to the door runs in the organisation portal.</p>
          <ol className="lx-mini-steps">{ORG.map(o => <li key={o.h}><b>{o.h}.</b> {o.p}</li>)}</ol>
          <Link className="lx-btn dark" to="/signup" data-cta="organisers-join">Create an organiser account</Link>
        </div>
        <div className="lx-split-art"><DoorVignette /></div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 12 brands */

export function Brands() {
  return (
    <section id="brands" className="lx-brands" aria-labelledby="lx-brands-h">
      <div className="lx-wrap">
        <h2 id="lx-brands-h" className="lx-h2">Where people, communities and opportunities meet.</h2>
        <div className="lx-two-col">
          <div>
            <h3 className="lx-h3">Available now</h3>
            <dl className="lx-defs on-dark">
              <div><dt>Sponsored posts</dt><dd>Boost a public post to reach people by city and interest. VYBE reviews every boost before it runs, labels it as sponsored, and never shows sponsors who saw it.</dd></div>
              <div><dt>Organisation campaigns</dt><dd>Organisations promote their events or page on the Home billboard and the Discover hero. Every campaign is reviewed first and labelled “Sponsored” with the organisation’s name.</dd></div>
              <div><dt>Opportunities</dt><dd>Post gigs, collaborations, casting calls and commissions, and work with artists through paid bookings.</dd></div>
            </dl>
          </div>
          <div>
            <h3 className="lx-h3">Where it’s going</h3>
            <p className="lx-direction">The direction is for brands to work with the communities, creators and events their audiences already care about, in ways that are labelled, reviewed and useful to the people seeing them. Partnerships beyond what is listed here are not offered yet.</p>
          </div>
        </div>
      </div>
    </section>
  )
}
