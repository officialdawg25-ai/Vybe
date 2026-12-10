import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, Clock, Heart, Sparkles, UserPlus } from 'lucide-react'
import { Lockup, VMark } from '../../brand/Logo'
import { ThemeButton } from '../../ui'
import { TicketStub } from '../../components/tickets/TicketStub'
import { SAMPLE } from './visuals'

/* ---------------------------------------------------------------- 13 trust */

const TRUST = [
  { h: 'You choose your audience', p: 'Every post can go to everyone, friends only or a community, and each part of your profile has its own setting.' },
  { h: 'Report and block', p: 'Report any post, comment, message or account, and block anyone. Blocked people can’t find or message you.' },
  { h: 'Checked before it appears', p: 'New posts and comments are screened before anyone else sees them. Decisions are logged and can be appealed.' },
  { h: 'Encrypted conversations', p: 'With secure chat on, one-to-one and group chats are encrypted on your devices before they’re sent.' },
  { h: 'Stricter defaults for under-18s', p: 'Messages and follows are friends-only and can’t be widened, and younger members are left out of people suggestions.' },
  { h: 'Tickets that can’t be copied', p: 'Ticket codes are signed and keep changing, and every scan is checked by the server against the event, gate and time.' },
]

export function Trust() {
  return (
    <section id="trust" className="lx-trust lx-paper" aria-labelledby="lx-trust-h">
      <div className="lx-wrap">
        <h2 id="lx-trust-h" className="lx-h2">Connection should come with confidence.</h2>
        <p className="lx-intro">Controls you can use today, and protections that work in the background.</p>
        <dl className="lx-trust-list">{TRUST.map(t => <div key={t.h}><dt>{t.h}</dt><dd>{t.p}</dd></div>)}</dl>
        <p className="lx-fine">
          Read the <Link to="/guidelines">community guidelines</Link>, the <Link to="/privacy">privacy policy</Link> and the <Link to="/legal/payments">payments and refunds policy</Link>.
        </p>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 14 the journey, explored by the visitor */

function Mini({ children }: { children: ReactNode }) { return <div className="lx-jv">{children}<span className="lx-sample">Demonstration</span></div> }

const STAGES: { id: string; name: string; h: string; p: string; leads: string; art: ReactNode }[] = [
  { id: 'discover', name: 'Discover', h: 'Thandi finds a show', p: 'Browsing Discover near Johannesburg, she sees a Saturday show from an artist she follows, with the reason it’s there.', leads: 'She sends it to a friend.',
    art: <Mini><p className="lx-jv-k">Discover, near you</p><ul className="lx-jv-rail"><li className="on"><b>{SAMPLE.event}</b><span><Sparkles size={11} /> You follow the headliner</span></li><li><b>Sample community meet-up</b><span>Matches your interests</span></li><li><b>Sample comedy night</b><span>This weekend</span></li></ul></Mini> },
  { id: 'connect', name: 'Connect', h: 'Her friend is in', p: 'They message, and a friend of a friend asks to join. Thandi accepts the friend request.', leads: 'They make it a plan.',
    art: <Mini><p className="lx-jv-req"><UserPlus size={16} /> <span><b>Sam</b> wants to be friends</span><em>Accept</em></p><p className="lx-bub them">Saturday? I’m in.</p><p className="lx-bub me">Making it a plan now</p></Mini> },
  { id: 'plan', name: 'Plan', h: 'Three people say yes', p: 'The plan has the time, the place and who’s coming. Everyone gets it in their calendar.', leads: 'The plan links to the tickets.',
    art: <Mini><p className="lx-jv-k">Plan</p><p className="lx-jv-big">Saturday at {SAMPLE.event}</p><p className="lx-rsvp"><span className="on"><Check size={13} /> 3 going</span><span>1 interested</span></p></Mini> },
  { id: 'tickets', name: 'Get tickets', h: 'Two VIP seats, side by side', p: 'She picks seats on the plan, pays at checkout, and the tickets land in My tickets. She transfers one to Sam.', leads: 'Saturday comes.',
    art: <Mini><TicketStub compact tier="vip" name="VIP" eventTitle={SAMPLE.event} price="Row D, Seat 6" /><TicketStub compact tier="vip" name="VIP" eventTitle="Transferred to Sam" price="Row D, Seat 7" /></Mini> },
  { id: 'experience', name: 'Experience', h: 'In through Gate 2', p: 'The door team scans both tickets. The screen says Admit. Later, the artist goes live for ticket holders who couldn’t make it.', leads: 'Afterwards, everyone has photos.',
    art: <Mini><div className="lx-admit sm"><Check size={34} strokeWidth={3} /><b>Admit</b><span>Gate 2</span></div></Mini> },
  { id: 'remember', name: 'Remember', h: 'The night becomes a recap', p: 'Thandi starts a recap and invites the others. Each adds a chapter, and it plays back like a short film.', leads: 'Their friends see it, and find their next night out.',
    art: <Mini><p className="lx-jv-k">Recap, 3 chapters</p><ol className="lx-jv-ch"><li><Clock size={12} /> Getting ready</li><li><Heart size={12} /> The headliner</li><li><Sparkles size={12} /> After</li></ol></Mini> },
]

export function Journey() {
  const [i, setI] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const go = (to: number, focus = false) => {
    setI(to)
    if (focus) tabs.current[to]?.focus()
    if (to === STAGES.length - 1) window.dispatchEvent(new CustomEvent('vybe:landing', { detail: { type: 'journey-complete' } }))
  }
  const onKey = (e: KeyboardEvent) => {
    const n = STAGES.length
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (to >= 0) { e.preventDefault(); go(to, true) }
  }
  const s = STAGES[i]
  return (
    <section id="journey" className="lx-journey" aria-labelledby="lx-jr-h">
      <div className="lx-wrap">
        <h2 id="lx-jr-h" className="lx-h2">Follow one night, from first look to last memory.</h2>
        <p className="lx-intro">A demonstration with sample people and a sample event. Step through it at your own pace.</p>
        <div role="tablist" aria-label="Stages of the journey" className="lx-jr-tabs" onKeyDown={onKey}>
          {STAGES.map((x, n) => (
            <button key={x.id} ref={el => { tabs.current[n] = el }} role="tab" id={`lx-jt-${x.id}`} aria-selected={n === i} aria-controls="lx-jr-panel"
              tabIndex={n === i ? 0 : -1} className={`lx-jr-tab${n < i ? ' done' : ''}`} onClick={() => go(n)}>
              <span className="lx-jr-n" aria-hidden="true">{n + 1}</span>{x.name}
            </button>
          ))}
        </div>
        <div id="lx-jr-panel" role="tabpanel" aria-labelledby={`lx-jt-${s.id}`} className="lx-jr-panel" key={s.id}>
          <div className="lx-jr-copy">
            <h3 className="lx-h3">{s.h}</h3>
            <p>{s.p}</p>
            <p className="lx-jr-leads">{s.leads}</p>
            <div className="lx-cta-row">
              {i > 0 && <button className="lx-btn ghost sm" onClick={() => go(i - 1)}>Previous</button>}
              {i < STAGES.length - 1
                ? <button className="lx-btn sm" onClick={() => go(i + 1)}>Next: {STAGES[i + 1].name}</button>
                : <Link className="lx-btn sm" to="/signup" data-cta="journey-join">Start your own on VYBE</Link>}
            </div>
          </div>
          <div className="lx-jr-art" aria-hidden="true">{s.art}</div>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 15 invitation and footer */

export function Invitation() {
  return (
    <section id="join" className="lx-final" aria-labelledby="lx-final-h">
      <VMark size={520} tone="light" className="lx-final-v" />
      <div className="lx-wrap lx-final-in">
        <h2 id="lx-final-h" className="lx-final-h">Life is better together.</h2>
        <p className="lx-final-p">Discover what moves you. Find your people. Make it happen.</p>
        <p className="lx-final-s">Social discovery, friends, communities, events and the memories they leave, in one connected place.</p>
        <div className="lx-cta-row center">
          <Link className="lx-btn lg light" to="/signup" data-cta="final-join">Become part of VYBE</Link>
          <a className="lx-btn lg ghost" href="#ecosystem" data-cta="final-explore">Explore the platform</a>
        </div>
        <p className="lx-final-alt"><Link to="/signin" data-cta="final-signin">I already have an account</Link> <span aria-hidden="true">/</span> <Link to="/download" data-cta="final-app">Get the app</Link></p>
      </div>
    </section>
  )
}

export function Footer() {
  return (
    <footer className="lx-foot">
      <div className="lx-wrap lx-foot-grid">
        <div className="lx-foot-brand"><Lockup height={20} tone="light" /><p>Where discovery becomes experience.</p></div>
        <nav aria-label="Explore"><h2>Explore</h2><a href="#discover">Discover</a><a href="#tickets">Tickets</a><a href="#people">Friends</a><a href="#plans">Plans</a><a href="#communities">Communities</a><a href="#content">Reels and Recaps</a></nav>
        <nav aria-label="For"><h2>For</h2><a href="#artists">Artists and creators</a><a href="#organisers">Organisers</a><a href="#brands">Brands</a><a href="#trust">Trust and safety</a></nav>
        <nav aria-label="Account"><h2>Account</h2><Link to="/signup" data-cta="footer-join">Join VYBE</Link><Link to="/signin" data-cta="footer-signin">Sign in</Link><Link to="/download" data-cta="footer-app">Get the app</Link></nav>
        <nav aria-label="Policies"><h2>Policies</h2><Link to="/terms">Terms</Link><Link to="/privacy">Privacy</Link><Link to="/guidelines">Guidelines</Link><Link to="/legal/payments">Payments and refunds</Link><Link to="/legal">All policies</Link></nav>
      </div>
      <div className="lx-wrap lx-foot-base"><p>© {new Date().getFullYear()} VYBE</p><ThemeButton /></div>
    </footer>
  )
}
