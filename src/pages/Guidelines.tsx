import { useEffect } from 'react'
import { Lockup } from '../brand/Logo'
import { Link } from 'react-router-dom'

/**
 * VYBE Community Guidelines. Written for VYBE (not copied from another platform). DRAFT: it must be reviewed by a lawyer,
 * including South Africa's POPIA, the Films and Publications Act and the Cybercrimes Act, before it is relied on.
 */
const RULES: [string, string, string][] = [
  ['child-safety', 'Children are protected, always', 'Nothing that sexualises a child, ever — including drawings, “jokes” and AI images. No grooming, no asking a minor for images or to meet. We remove it, keep what the law requires us to keep, suspend the account and report it to the authorities. You must be 13 or older to use VYBE.'],
  ['violence', 'No violence or threats', 'No threats, no encouraging anyone to hurt people or animals, no praising attacks, and no graphic gore shared to shock. News and documentary content may be limited rather than removed.'],
  ['hate', 'No hate', 'No attacks on people for their race, ethnicity, nationality, religion, caste, sex, gender, sexual orientation, disability or serious illness — including slurs and dehumanising “jokes”.'],
  ['harassment', 'No bullying or harassment', 'No targeting someone again and again, no pile-ons, no sharing someone’s private information (phone, address, ID) or private images, and no threats to do so.'],
  ['sexual', 'No sexual content', 'No nudity or sexual acts in posts, reels, comments or profile pictures. Art and health information may be limited rather than removed.'],
  ['self-harm', 'Self-harm and suicide', 'Sharing your own struggles is allowed and you are not alone. Content that encourages or shows how to self-harm is not. If you are in danger now: SAPS 10111, or 112 from a mobile. SADAG Suicide Crisis Line 0800 567 567. Childline 116.'],
  ['scams', 'No scams, spam or fake engagement', 'No fake giveaways, pyramid schemes, phishing links, fake tickets, buying or selling followers, or posting the same thing over and over.'],
  ['dangerous', 'No dangerous goods or acts', 'No selling weapons, drugs or other illegal goods, and no challenges that risk serious injury.'],
  ['impersonation', 'Be yourself', 'Don’t pretend to be another person, brand or organisation. Parody must be clearly labelled.'],
  ['ip', 'Respect other people’s work', 'Only post music, photos and videos you made or have the right to share.'],
  ['misinformation', 'No harmful false information', 'No false claims that can cause real harm, for example about health, emergencies or elections.'],
]

export default function Guidelines() {
  useEffect(() => { document.title = 'Community Guidelines · VYBE'; if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView() }, [])
  return (
    <div className="pub" style={{ maxWidth: 680, paddingBottom: 64 }}>
      <header className="pub-nav"><Link to="/" aria-label="VYBE home"><Lockup height={18} /></Link></header>
      <main>
        <h1 className="t-title" style={{ marginBottom: 8 }}>Community Guidelines</h1>
        <p className="notice" style={{ marginBottom: 24 }}>Draft. These guidelines have not yet been reviewed by a lawyer and may change.</p>
        <p className="t-support" style={{ marginBottom: 20 }}>VYBE is for meeting people, going out and sharing what you love. These rules keep it safe for everyone. They apply to posts, reels, comments, messages that are reported, profiles, communities, events and live streams.</p>
        <div className="stack" style={{ gap: 20 }}>
          {RULES.map(([id, title, body]) => <section key={id} id={id}><h2 className="t-section">{title}</h2><p className="t-support">{body}</p></section>)}
          <section id="how"><h2 className="t-section">How we check</h2><p className="t-support">New posts and comments can be checked automatically before others see them; until then only you can see yours (it says “Checking”). An automatic check can be wrong, so anything it is unsure about goes to a person. People can report anything from its ⋯ menu; when several people report the same thing, it may be kept out of Home, Reels and Discover until someone looks.</p></section>
          <section id="what-happens"><h2 className="t-section">What can happen</h2><p className="t-support">Depending on how serious it is: a post is limited (left out of Home, Reels and Discover), removed (only you can still see it, so you can appeal), you get a warning, posting is paused for a while, or the account is suspended. Removed posts are kept for a time for appeals and, where the law requires, as evidence.</p></section>
          <section id="appeals"><h2 className="t-section">Appeals</h2><p className="t-support">If you think we got it wrong, open Settings › Account status and tap Appeal within 30 days. A different person from the one who decided will look again and tell you the outcome.</p></section>
          <section><h2 className="t-section">More</h2><p className="t-support">See also the <Link to="/terms">Terms of Service</Link>, the <Link to="/privacy">Privacy Policy</Link> and <Link to="/legal">all policies</Link>.</p></section>
        </div>
      </main>
    </div>
  )
}
