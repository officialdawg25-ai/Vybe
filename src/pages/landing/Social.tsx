import { Link } from 'react-router-dom'
import { ChatVignette, FILM_ITEMS, PlanVignette } from './visuals'

/* ---------------------------------------------------------------- 06 people */

export function People() {
  return (
    <section id="people" className="lx-people lx-paper" aria-labelledby="lx-people-h">
      <div className="lx-wrap lx-split">
        <div>
          <h2 id="lx-people-h" className="lx-h2">Good experiences are even better when shared.</h2>
          <p className="lx-intro">Find the people you already know, meet people who like what you like, and keep the conversation going.</p>
          <dl className="lx-defs">
            <div><dt>Friends and follows</dt><dd>Add friends, follow artists and organisers, and get suggestions based on mutual friends and shared interests.</dd></div>
            <div><dt>Profiles you control</dt><dd>Each part of your profile has its own audience: everyone, friends, or only you.</dd></div>
            <div><dt>Messages and calls</dt><dd>One-to-one and group chats with photos, videos, files and voice notes, plus voice and video calls. With secure chat on, messages are encrypted on your devices before they’re sent.</dd></div>
            <div><dt>Memories</dt><dd>Share a moment for 24 hours, keep the best as highlights, and get replies in private.</dd></div>
          </dl>
        </div>
        <div className="lx-split-art"><ChatVignette /></div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 07 plans */

export function Plans() {
  return (
    <section id="plans" className="lx-plans lx-paper" aria-labelledby="lx-plans-h">
      <div className="lx-wrap lx-split rev">
        <div className="lx-split-art"><PlanVignette /></div>
        <div>
          <h2 id="lx-plans-h" className="lx-h2">Turn “we should go” into an actual plan.</h2>
          <p className="lx-intro">A plan has a time, a place and the people coming. It’s the bridge between talking about something and doing it.</p>
          <ol className="lx-mini-steps">
            <li><b>Make the plan.</b> Set the time in the right time zone, the place, and how many people can come.</li>
            <li><b>Invite your people.</b> Invite friends or post it in a community. Invite-only plans stay invisible to everyone else.</li>
            <li><b>Get the yeses.</b> Going, interested or can’t go, each with its own visibility. Download it to your calendar and get directions.</li>
            <li><b>Go.</b> If the plan needs tickets, they’re bought on the same page.</li>
          </ol>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 09 communities */

export function Communities() {
  return (
    <section id="communities" className="lx-comm lx-paper" aria-labelledby="lx-comm-h">
      <div className="lx-wrap lx-comm-grid">
        <div className="lx-comm-copy">
          <h2 id="lx-comm-h" className="lx-h2">Find your people. Build something together.</h2>
          <p className="lx-intro">Communities gather people around a shared interest: a sound, a sport, a city, a craft. They have their own posts, plans and spaces.</p>
          <ul className="lx-ticks dark">
            <li>Public communities anyone can join, or private ones with join requests</li>
            <li>Owners, admins and moderators, with the community’s own rules</li>
            <li>Spaces for separate conversations, and plans just for members</li>
            <li>Shared missions and goals members work on together</li>
            <li>Paid membership plans, where a community offers one</li>
          </ul>
        </div>
        <div className="lx-depth" data-scroll="view" aria-hidden="true">
          <div className="lx-layer-card l1"><b>Spaces</b><span>General</span><span>Line-up talk</span><span>Lift club</span></div>
          <div className="lx-layer-card l2"><b>Plan</b><span>Members’ listening session</span><span>Fri, 19:30</span></div>
          <div className="lx-layer-card l3"><b>Mission</b><span>Bring 10 friends to a show</span><i style={{ '--w': '60%' } as React.CSSProperties} /></div>
          <span className="lx-sample">Sample</span>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 10 content */

export function Content() {
  return (
    <section id="content" className="lx-content" aria-labelledby="lx-content-h">
      <div className="lx-wrap">
        <h2 id="lx-content-h" className="lx-h2">Discover the moment. Share the story. Keep the memory.</h2>
        <p className="lx-intro">Five ways to share, each made for something different. What people share is also how others discover what to do next.</p>
      </div>
      <ul className="lx-film" data-scroll="view" tabIndex={0} aria-label="Five ways to share">
        {FILM_ITEMS.map((f, i) => (
          <li key={f.kind} className="lx-frame" style={{ '--i': i } as React.CSSProperties}>
            <span className="lx-frame-ic" aria-hidden="true">{f.icon}</span>
            <h3 className="lx-h3">{f.kind}</h3>
            <p>{f.line}</p>
          </li>
        ))}
      </ul>
      <div className="lx-wrap">
        <p className="lx-fine">Who sees each post is up to you: everyone, friends only, or a community. New posts and comments are checked before they appear. <Link to="/guidelines">Community guidelines</Link></p>
      </div>
    </section>
  )
}
