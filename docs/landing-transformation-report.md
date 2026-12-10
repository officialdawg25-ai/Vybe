# VYBE landing page transformation: audit, design and delivery report

Date: 2026-12-10. Branch: `ccr-12c834ed-5asm8k`, started from `main` at `dcf922f` (PR #72).

Labels used throughout:
- **VERIFIED**: seen in the current code, the live database (read-only queries through the Supabase connector), or the live Cloudflare account.
- **PARTIAL**: exists, with a gap that matters for what the landing page says.
- **PROPOSED**: not built. Either a design for later, or a feature named in the brief that does not exist.
- **BLOCKED**: needs something this session could not reach.

Sections 1 to 6 were written before any code was changed (Phase 0 to Phase 3). Sections 7 onwards record what was built and measured.

---

## 1. Technical audit (Phase 0)

### 1.1 Brief starting points against what is real

| Brief says | Found | Status |
|---|---|---|
| Branch `foundation/greenfield-v1` | Does not exist on the remote. Work lands on `main` through `claude/*` branches and PRs; `main` = `dcf922f`, working tree clean. | VERIFIED |
| Cloudflare **Pages** project `vybeaccess` | The site is a static SPA served by a Cloudflare **Worker** with static assets, `vybe` (`wrangler.jsonc`). The Worker was last deployed 2026-12-10 10:50 UTC, i.e. after the latest `main` commit, consistent with Workers Builds deploying `main`. No Pages project is used by this repo. | VERIFIED (Cloudflare account listing) |
| Supabase project `cywttshtpktsynfopznj` | The repo, the deploy workflows and the connected Supabase account all use **`ukgtcungmisthtmknxni`** ("Vybe", eu-west-2, Postgres 17). The brief's ref is not in this account or the repo. | VERIFIED |
| Frontend React + Vite | React 18, TypeScript, Vite 8 (rolldown), React Router 6, lucide icons, Inter Variable. No animation library. | VERIFIED |
| `/admin/landing-content` CMS | **Does not exist.** The landing page's only managed content is the *authentication hero* at `/admin/brand` (`site_settings.auth_hero`, draft → publish, private `brand-draft` bucket → public `brand` bucket, served through the `brand-media` edge function). The landing page already reads the published hero. | VERIFIED |
| Production canonical domain | `https://vybe.officialdawg25.workers.dev` (README auth Site URL, `capacitor.config.ts`, CSP). No custom domain is configured anywhere in the repo. | VERIFIED (repo); a custom domain, if any, is the owner's to confirm |

### 1.2 Is the database current with the repository?

`supabase_migrations.schema_migrations` holds a single row, because migrations reach production through the manual "Apply database update" workflow (`supabase/manual/update-NN/run-me.sql`), not `supabase db push`. So I checked for objects created by the newest migrations instead. All are present: `plan_orders` and `community_payee()` (88), `evidence_visible()` (86), `profile_sections` (85), `goal_ok()` (80), `event_schedule_changes` and `hold_seats()` (43). **The live database is current with the repository through migration 88.** VERIFIED.

### 1.3 Live activity (read-only counts, 2026-12-10)

| Fact | Value | What it proves |
|---|---|---|
| Ticket orders | 8, all PayFast: 4 paid, 3 expired, 1 cancelled | Paid checkout works end to end in production |
| Tickets issued | 10, all `valid` | Fulfilment issues tickets after payment |
| Ticket types by tier | general 3, early_bird 1, vip 1, vvip 1 | VIP/VVIP tiers are used, not only coded |
| Event seats configured | 600 | Reserved seating is set up on at least one event |
| Live streams | 8, all `ended` | Going live and watching have been used |
| Public upcoming events | **0** | A live "upcoming events" rail on the landing page would be empty today, so none was added |
| Profiles / posts / communities / organisations | 15 / 12 / 2 / 3 | Early-stage platform; no usage numbers belong on the landing page |
| Edge functions | 20 active, including `pay-start`, `payfast-itn`, `ozow-notify`, `refund-process`, `livekit-token`, `livekit-webhook`, `stream-video`, `media-scan`, `brand-media` | Server side of payments, live, media and safety is deployed |

### 1.4 Findings that change what the landing page may say

1. **The current landing page is wrong in two places.** It says *"Prices and ticket links are informational — VYBE doesn't process payments"* and *"Going live and watching are not available yet."* Both were true when the README's early sections were written and are now false (1.3). The README is internally inconsistent for the same reason. VERIFIED. The new page corrects both. The README's early sections are left for the owner to tidy.
2. **The landing page is invisible to crawlers and link previews.** `index.html` ships an empty `<div id="root">`; all content needs JavaScript. There is no sitemap, no canonical URL, no structured data, no Open Graph image, and `robots.txt` only disallows `/app`. VERIFIED.
3. **Every page, including the landing page, waits for one 308 KB global stylesheet** (`index-*.css`). Not changed here (it serves the whole app); noted under future work.
4. **The entrance splash** (`SplashGate`) plays once per browser session on `/`: 4.6 s full, 3 s short, skippable, an overlay that blocks nothing underneath and respects reduced motion. It is the approved brand entrance, so it is kept unchanged.
5. **No landing analytics exist, by design.** First-party analytics (`src/lib/engagement.ts`, migration 75) send nothing for signed-out visitors, and there is no third-party analytics or consent banner. See section 11.
6. **No photography or product screenshots are available to this session.** The only managed image is the admin-published hero (a JPEG, focal point 31%/32%, 36% overlay, published 2026-11-04). This container cannot reach `*.supabase.co`, `*.workers.dev` or stock libraries over HTTP, and cannot sign in to production, so no genuine app screenshots could be captured. BLOCKED; see 6.3 for how the page handles it.

### 1.5 Backend inspection summary

| Area | Implementation | Status |
|---|---|---|
| Auth | Supabase Auth: email+password, username sign-in (`username-signin`), reset, per-tab account slots. Routes `/signin`, `/signup`, `/forgot`, `/reset`, then `/app/onboarding`. | VERIFIED |
| Security boundary | Row Level Security with SECURITY DEFINER visibility helpers; the browser holds only the publishable key | VERIFIED |
| Payments | PayFast (live orders) and Ozow (code and ITN function deployed, no Ozow orders yet). Append-only ledger, VAT receipts, refunds (self-service window, organiser approval, whole-event cancellation), settlement hold, payouts by manual EFT | PayFast VERIFIED; Ozow PARTIAL (deployed, unused) |
| Media | Supabase Storage (private buckets, signed URLs); R2 buckets `vybe-public-media` and `vybe-private-media` exist; Cloudflare Stream for new videos (`stream-video`, HLS) | VERIFIED |
| AI | Worker `vybe-intelligence` (Workers AI): writing help, drafts, recap clean-up, safety screening | VERIFIED |
| Security headers | Enforced CSP with a hash-pinned inline theme script; `npm run check:headers` verifies the hash | VERIFIED |

---

## 2. Installed-skills discovery report (Part 3)

I looked in `~/.claude/skills`, `/mnt/skills/**` and the synced plugin directories, and searched every `SKILL.md` for parallax, scroll, GSAP, Framer, ScrollTrigger and animation.

| Skill | Relevant to | Read in full | How it changed the build |
|---|---|---|---|
| `frontend-design` (`/mnt/skills/public`) | Visual direction, typography, motion restraint, copy | Yes | Two-pass design plan reviewed against the brief (section 6). Distinct display face, not the app's default font. Avoided its listed tells: all-caps eyebrows above every heading, numbered markers on non-sequences, identical rounded cards, `→` appended to buttons, middle-dot meta strings. "One orchestrated moment": the V passage in the hero is the bold element and the rest stays disciplined. Screenshots used to critique while building. |
| `design:accessibility-review` | WCAG 2.1 AA | Yes | Checklist drove the tab widget, focus, 44 px targets, contrast table and reduced-motion fallbacks; axe-core run in a real browser (section 10). |
| `design:ux-copy` | CTAs, labels | Yes | Verb-first CTAs that say where they go. The same name for the same thing throughout (Plans, Recaps, Reels, Memories). Demonstrations labelled in plain words. |
| `design:design-critique` | Self-review | Yes | First-impression, hierarchy and consistency pass on the screenshots (section 9). |
| `small-business:seo-ai-visibility` | SEO and AI crawlers | Yes | Its top fix, *content must render without JavaScript*, became the prerender step; plus `llms.txt`, schema.org JSON-LD, sitemap, crawler-friendly `robots.txt`, no invented facts. |
| `data:data-visualization`, `dataviz` | Charts | Skimmed | Not used: the page has no data charts, and no real metrics may be shown. |

**Not installed:** no skill covers parallax, scroll-driven storytelling, GSAP/ScrollTrigger, Framer Motion or creative-coding effects. Following the brief ("identify that limitation and use the best compatible engineering approach"), the motion system uses native CSS scroll-driven animations with a small, dependency-free JavaScript fallback (section 6.4). No animation library was added.

---

## 3. Product capability matrix

What the landing page may present, and how. "Shown as" is the treatment on the page.

| Area | Capability | Evidence | Status | Shown as |
|---|---|---|---|---|
| Discover | Events, artists & venues, communities, live, people; filtered by place or near me; ordered by time, distance or the interests a member picks, never by engagement; Opportunities inside Discover | `discover_events/orgs/live()`, `/app/discover` | VERIFIED | Available |
| Discover | "Every item says why you're seeing it" | README, Discover rails | VERIFIED | Available |
| Profiles | Profiles with cover, handle, followers/following, highlights; per-section audience (public / friends / only me) | `profile_sections` (85), `get_profile_details()` | VERIFIED | Available |
| Friends | Friend requests, follows, people suggestions (shared interests, mutuals) | `friendships`, `follows`, `people_suggestions()` | VERIFIED | Available |
| Messaging | 1:1 and group chats, photo/video/voice/files, **end-to-end encrypted** when secure chat is on; 1:1 voice and video calls over LiveKit | `e2ee.ts`, `groupKeys.ts`, `start_call` | VERIFIED | Available, with "when secure chat is on" |
| Plans | Create a plan, invite friends, RSVP Going / Interested, time zones, capacity, calendar download, directions | `/app/plans`, `PlanDetail` | VERIFIED | Available |
| Tickets | Ticket types with tiers (General, Early bird, VIP, VVIP, Backstage, Student, Table, Group), branded ticket designs | `ticketTiers.ts`, live `ticket_types` | VERIFIED | Available |
| Tickets | Reserved seat selection with a server-held countdown | `SeatPicker`, `hold_seats()`, 600 live seats | VERIFIED | Available "where the organiser sells seats" |
| Tickets | Paid checkout | PayFast live orders; Ozow deployed but unused | VERIFIED (PayFast) / PARTIAL (Ozow) | "Checkout through PayFast"; Ozow not named |
| Tickets | Digital tickets in My tickets, transfers, signed rotating QR codes | `MyTickets`, `transfer_ticket`, `BrandedQr` | VERIFIED | Available |
| Tickets | Door scanning: gates, zones, sessions, re-entry, ADMIT/DENY/HOLD; fails closed when offline | `DoorScanner`, migration 43, admission report | VERIFIED; offline admission deliberately not built | Available; no offline claim |
| Tickets | Refunds per the Payments policy (cancelled events refunded, moved events refundable on request) | `docs/legal/payments.md`, `refund-process` | VERIFIED | Linked to the policy, not paraphrased into a guarantee |
| Organisers | Organisation pages and portal (`/org`): events (draft/publish), ticketing, door team, sales review, campaigns, communities, opportunities, credits | `OrgPortal`, `OrganiserTools`, `SalesReview` | VERIFIED | Available |
| Organisers | Payouts after the event, by manual EFT, with settlement hold | finance layer | VERIFIED | "Payouts after the event to verified bank details" |
| Artists | Creator HQ: Brand Studio (brand kit: palette, fonts, logo, tagline, tone), Portfolio, Music releases, Bookings (paid), Stage, Career goals, Plans & fees | `CreatorHQ.tsx` | VERIFIED | Available |
| Artists | Opportunities: gigs, collaborations, casting, commissions, jobs, open calls; applications | migration 46 | VERIFIED (0 open opportunities today) | Available, no counts |
| Artists | VYBE Intelligence writing help and drafts | `vybe-intelligence`, `AssistDraft` | VERIFIED | Available |
| Artists | **AI Artist Manager** | No code found | PROPOSED | "Being built" label |
| Artists | **Electronic press kits (EPK)** | No code found (Portfolio is the closest) | PROPOSED | "Being built" label |
| Artists | Monetisation | Bookings, music, Stage, paid community plans, ticket sales | VERIFIED | Named specifically, never as income promises |
| Communities | Public/private, roles, join requests, spaces, missions, together goals, paid membership plans | Communities phases 4–8, migration 88 | VERIFIED | Available |
| Content | Posts (up to 10 photos/videos, songs, tags), Reels, Memories (24 h), Recaps (one experience told in chapters by the people there), Live (LiveKit, including ticket-holder-only streams) | routes, migrations | VERIFIED | Available, each kept distinct |
| Brands | Sponsored posts (Boost, reviewed by VYBE before running), organisation campaigns submitted for review, Home billboard slides | `Boost`, `OrgCampaigns`, `promo_slides` | VERIFIED | Available; long-term brand partnerships labelled as direction |
| Trust | Report anything, block, per-post audience, moderation states with appeals, automated screening of new posts and comments before they appear, stricter under-18 defaults, E2EE chat, signed ticket QR codes | trust-safety-status.md | VERIFIED (video and voice screening BUILT, not yet exercised on real uploads) | Available; no compliance or "safe" guarantees |
| Trust | VYBE Verified tick | A **paid, time-limited badge, not identity verification** | VERIFIED | Not described as a trust or identity signal anywhere on the page |

---

## 4. Positioning and messaging

- **Category:** a social discovery and experience platform. **Line:** *Where discovery becomes experience.*
- **Brand philosophy (unchanged):** *Life is better together.* **Promise (unchanged, from `i18n`):** *Discover what moves you. Find your people. Make it happen.*
- **Hero:** "There's more happening around you than you think." Then: "Discover the people, events, communities and experiences worth showing up for."
- **Differentiation, stated as facts only:** one account covers finding something, going with friends, paying for the ticket, getting in at the door and keeping the memory. Discover is ordered by time, distance and chosen interests, not by invented popularity.
- **Never on the page:** user or event counts, testimonials, logos, "trusted by", scarcity, urgency, "safe", compliance claims, AI promises beyond what is built, or anything describing the paid tick as identity verification.

## 5. Information architecture

| # | Section (id) | Job | Primary visual |
|---|---|---|---|
| 01 | Hero (`top`) | Identity, proposition, Join | Admin hero image (or built-in art) + V passage |
| — | Pathways (`paths`) | "I'm here to…": six jumps into the page; no data collected | Text links |
| 02 | Problem (`why`) | Fragmentation, then the turn | Scattered fragments converge |
| 03 | Ecosystem (`ecosystem`) | Six areas and how they connect | Interactive tab ring |
| 04 | Discover (`discover`) | What you can find and how it's ordered | Lateral type band |
| 05 | Tickets (`tickets`) | Discover → door, in eight steps | Pinned phone with the real `TicketStub` |
| 06 | People (`people`) | Friends, follows, chats, calls, memories | Chat composition |
| 07 | Plans (`plans`) | From "we should go" to a plan | Plan card with RSVP states |
| 08 | Artists (`artists`) | Creator HQ, opportunities, money | Studio index; "being built" items labelled |
| 09 | Communities (`communities`) | Shared interests, spaces, membership | Layered type |
| 10 | Content (`content`) | Posts, Reels, Memories, Recaps, Live | Filmstrip |
| 11 | Organisers (`organisers`) | Org identity, events, tickets, door, payouts | Door screen |
| 12 | Brands (`brands`) | Sponsored posts, campaigns, direction | Split now / direction |
| 13 | Trust (`trust`) | Controls and protections that exist | Plain list |
| 14 | Journey (`journey`) | Discover → Remember, user-driven | Stepper (labelled demonstration) |
| 15 | Invitation (`join`) | Become part of VYBE | Large V + CTAs |

All CTAs go to existing routes: `/signup`, `/signin`, `/download`, `/legal/*`, `/terms`, `/privacy`, `/guidelines`, and in-page anchors. Signed-in visitors are still redirected to `/app` as before.

## 6. Creative direction and engineering plan (Phases 2–3)

### 6.1 Design plan, first pass, then revised

| | First pass | Review against the brief | Revised |
|---|---|---|---|
| Colour | Near-black ground with one violet accent | Default tell #2 ("near-black with a single bright accent"). The brief does mandate violet, white and near-black, so the palette stays, but the page shouldn't be one dark slab. | Alternating **Night** and **Paper** grounds give rhythm. Violet is used as a structural colour: the V, the active step, focus rings. |
| Type | Inter throughout | Inter is the app's default face, so the page would read as a template | **Bricolage Grotesque** (variable weight, self-hosted, 41 KB latin) for display; Inter stays for body, matching the app. |
| Layout | Feature cards per section | Tell #4 (the SaaS card kit); brief says "avoid excessive cards" | Each section has its own composition: lateral band, pinned phone, filmstrip, index list, split. No grid of identical cards. |
| Labels | Small caps eyebrow over each heading | Tell #5 | No eyebrows. Section names live in the navigation. Numbers appear only on true sequences (the ticket journey, the six-stage journey). |

Tokens: Night `#0d0d12`, Ink `#17161f`, Paper `#f6f5fb`, Violet `#8c76ff` (on dark) / `#6a4cff` (on light), Orchid `#9366a9` (wordmark only), Mist `#b4b4c0` (secondary text on dark). Body text is left-aligned throughout; only the final invitation is centred.

### 6.2 The one bold moment

The V is the doorway. In the hero a very large outlined V sits in front of the image. As the visitor scrolls, it scales past the camera and the page continues on the other side. Fragments in section 02 then gather into the V's shape. The V does not move anywhere else.

### 6.3 Imagery without fabricated screenshots

- Hero photo: the admin-managed image from `/admin/brand`, unchanged, so the owner keeps control and no new CMS is needed. When it is missing or fails to load, the built-in V art shows and the hero still reads as designed.
- Product: the actual ticket component (`TicketStub`, tier colours from `ticketTiers.ts`) and app-faithful compositions built in code, each visibly labelled *Sample*, *Sample details* or *Demonstration*. No mock is presented as a live screenshot, and no sample event, person or price uses a real name.

### 6.4 Motion system (no new dependency)

- `@property --p` (0 → 1) is driven per element by a CSS scroll timeline (`animation-timeline: view()`) where supported, which runs off the main thread in Chromium. Everywhere else, one passive, rAF-throttled listener updates only elements that IntersectionObserver reports on screen.
- Only `transform` and `opacity` animate. No scroll handler touches layout.
- `html[data-motion]`: `full`; `lite` (Save-Data, or ≤ 4 cores and ≤ 4 GB memory) drops the parallax layers and keeps the reveals; `off` (`prefers-reduced-motion`) is static, with all content visible.
- Pinned storytelling only in two places: tickets (sticky phone, ≥ 900 px; inline visuals on phones) and the brief convergence in section 02. Neither traps scrolling.

### 6.5 SEO and first paint

The landing view is **prerendered at build time** into `dist/index.html` (a sibling of `#root`, so React's lazy loading never swaps content for a spinner). When the React landing mounts, it removes the static copy. Non-landing routes hide it before first paint through the existing hash-pinned theme script; the CSP hash is updated and checked. As built, see section 8.

---

## 7. Implementation (what was built)

| File | Role |
|---|---|
| `src/pages/Landing.tsx` | Route entry. Signed-in visitors still go to `/app`. Reads the published hero through the existing `usePublishedHero()`, sets the page title, removes the prerendered copy. |
| `src/pages/landing/LandingView.tsx` | Pure view, rendered both in the browser and by the build-time prerender. Section order and the headline reveal after the splash. |
| `src/pages/landing/Hero.tsx` | Header (skip link, section nav, mobile menu with Escape and focus return), hero, the V passage, audience pathways. |
| `src/pages/landing/Story.tsx` | Problem (fragments gather into the V), ecosystem ring (WAI-ARIA tabs), Discover bands. |
| `src/pages/landing/Tickets.tsx` | "Find it. Choose it. Be there.": eight steps, sticky phone on desktop, swipeable cards on phones. |
| `src/pages/landing/Social.tsx` | People, Plans, Communities, Content. |
| `src/pages/landing/Grow.tsx` | Artists (Creator HQ index plus a "Being built" box), Organisers, Brands. |
| `src/pages/landing/Close.tsx` | Trust, the interactive six-stage journey, the final invitation, footer. |
| `src/pages/landing/visuals.tsx` | Phone frame and sample screens. Uses the real `TicketStub` component and tier colours. The QR-like code is deliberately unscannable. |
| `src/pages/landing/motion.ts` | Motion profile (`full` / `lite` / `off`), JS fallback for scroll timelines, active-step observer, CTA events. |
| `src/pages/landing/landing.css` | All landing styles, scoped under `.lx`. Loaded only with the landing chunk. |
| `scripts/prerender-landing.mjs` | Build step, see section 8. |
| `tests/unit/landing.test.ts` | Section order, one h1, skip link, every link goes to an anchor on the page or a real public route, no numeric claims, sample labels present. |

Every call to action goes to a route that exists (`/signup`, `/signin`, `/download`, `/guidelines`, `/legal/*`) or to an anchor on the page; the unit test enforces this. Nothing on the page is a dead button.

**Backend integration:** none needed and none made. No migrations, no edge-function changes, no new tables, no secrets, no auth changes. The hero photo stays under the owner's control in `/admin/brand` (`get_auth_hero()`), exactly as before. A dedicated `/admin/landing-content` editor is **PROPOSED** only (section 16); the page copy lives in code, where it is reviewed with the product it describes.

**Dependency added:** `@fontsource-variable/bricolage-grotesque` (self-hosted display face; latin subset 41 KB woff2). No animation library.

## 8. SEO and discoverability

| Item | Status | Detail |
|---|---|---|
| Prerendered HTML | VERIFIED locally | `npm run build` now ends with `node scripts/prerender-landing.mjs`. It renders `LandingView` with a `StaticRouter` and writes it into `dist/index.html` as `<div id="prerender">` before `#root`, plus a stylesheet link and a font preload. With JavaScript disabled the full page renders and reads correctly (`docs/landing-screenshots/desktop-no-javascript.jpg`). |
| Swap without a jump | VERIFIED | While the static copy exists, `#root` is laid over it at the top of the page. Landing removes it in a layout effect, before paint, so CLS is 0 (it was 1.0 before this fix). |
| Other routes | VERIFIED | The inline script marks non-`/` routes, CSS hides the copy before first paint, and `main.tsx` removes it. CSP hash updated in `public/_headers`; `npm run check:headers` passes. |
| Splash interplay | VERIFIED | When the entrance splash is about to play (first visit in a session) or the visitor was signed in last time, the static copy is held invisible so it does not flash before the splash or the redirect to `/app`. A 5 s CSS fallback reveals it if JavaScript never runs. |
| Meta | VERIFIED | Description, canonical, Open Graph (type, site name, URL, title, description, 1200×630 image with alt, locale `en_ZA`), Twitter large card. The document title stays as before for app routes; the landing sets its own descriptive title. |
| JSON-LD | VERIFIED | `Organization` and `WebSite` only, with name, URL, logo and slogan. No ratings, addresses, phone numbers or social profiles were invented. |
| `robots.txt` | VERIFIED | Keeps `Disallow: /app`, adds `/admin` and `/org`, adds the sitemap. |
| `sitemap.xml` | VERIFIED | `/`, `/download`, `/legal` and the eight policy pages. |
| `llms.txt` | VERIFIED | Plain description of what VYBE does, checked against the capability matrix, with links. |
| `og-image.jpg` | VERIFIED | Generated from the real wordmark and the hero line, 63 KB. |
| Canonical host | PARTIAL | Uses `https://vybe.officialdawg25.workers.dev/`, the only live host found. If a custom domain is added, update `index.html`, `robots.txt`, `sitemap.xml` and `llms.txt` together. |

Cost: the prerendered markup adds about 97 KB raw (about 15 KB gzipped) to `index.html`, which the Worker serves for every route as the SPA fallback.

## 9. Visual inspection and fixes (design critique)

Screenshots were taken with Playwright (Chromium) at 1440×900, 390×844 and 360×740, with and without reduced motion, without JavaScript, and on a first visit with the splash. Every section was inspected. Defects found and fixed:

| Found | Fix |
|---|---|
| Hero copy started 10% faded: the global `scroll-padding-top` inset the view timeline | Explicit `view(0px)` inset and `entry 100% exit 0%` ranges for pinned scenes |
| A blank screen of night after the V passage; the pathways stranded behind it | Problem section overlaps the passage; pathways moved after it; pin shortened |
| Fragments overlapped the problem headline (desktop) and were clipped at the right edge (phones) | Repositioned; a horizontal scale and offset for phones |
| Outlined display text showed variable-font contour overlaps | Solid pale fill instead of a stroke |
| Two phone screens overlapped mid-crossfade | Sequenced out/in transitions |
| "Experience" wrapped inside its node on small phones | Smaller label size under 720 px |
| **Reduced-motion layout broken**: fragments clipped and stacked over the V | The CSS minifier drops `translate: none`; centring moved into `transform`, which the fallback clears |
| Without JavaScript the prerendered page was hidden | Hide rule inverted to mark non-landing routes instead |
| CLS 1.0 on load | `#root` overlays the static copy until it is removed (section 8) |
| "Booking fee" wording | "Service fee": the buyer fee is optional per organiser |

Horizontal overflow is 0 at every width tested. A selection of the final screenshots is in `docs/landing-screenshots/`: desktop sections, a mobile contact sheet, reduced motion, and the page with JavaScript off.

## 10. Accessibility (WCAG 2.1 AA)

axe-core (WCAG 2.0/2.1/2.2 A and AA plus best practice) run in Chromium on the fully scrolled page: **0 violations** at 1440×900, 390×844, and 390×844 with reduced motion. It first found four issues, all fixed:
- Button text contrast was 3.4:1, because a broad link rule overrode the dark button text. The buttons are now 5.7:1.
- The pale Discover band was 1.5:1. It is now `#8a7bd1`, 3.3:1, which passes for large text.
- The logo link's name didn't match its visible text.
- Two horizontal scrollers were not keyboard-reachable. They are now focusable and labelled.

Keyboard checks (Playwright):
- The first Tab lands on "Skip to content", which moves focus to `main`.
- The mobile menu opens with Enter, closes with Escape, and returns focus to its button.
- The ecosystem and journey tablists follow the roving-tabindex pattern (arrow keys, Home, End) and update their panels.

Other:
- Reduced motion gives a fully static layout with all content visible.
- Sample screens are `aria-hidden`, with text equivalents in the copy.
- The decorative bands have a screen-reader alternative.

Not done: testing with a real screen reader (VoiceOver or TalkBack).

## 11. Analytics and consent

**PARTIAL by design.** The page dispatches a `vybe:landing` DOM event for CTA clicks and journey completion (`{ type, name }`), but **nothing is sent over the network**. The existing first-party engagement module sends nothing for signed-out visitors and there is no consent banner, so adding a collector here would introduce tracking without consent (brief Part 18, POPIA). **PROPOSED**: a consented, anonymous first-party collector that listens for these events, once a consent mechanism exists.

## 12. Performance (lab, local preview build)

Measured with PerformanceObserver in Chromium after a scroll through the page and tab interactions.

| Profile | FCP | LCP | CLS | Max interaction |
|---|---|---|---|---|
| Desktop 1440×900, no throttling | 0.18 s | 0.18 s | 0 | 160 ms |
| Phone 390×844, CPU ×4, 1.6 Mb/s, 150 ms RTT | 1.93 s | 1.93 s | 0 | 104 ms |
| Same, first visit (entrance splash plays) | 2.99 s | 2.99 s (the splash's wordmark) | 0 | 88 ms |

- Targets met for returning visits: LCP ≤ 2.5 s, CLS ≤ 0.1, interactions ≤ 200 ms.
- On a first visit, LCP is set by the existing entrance splash, which was kept unchanged as an established brand behaviour. Shortening it, or skipping it for visitors arriving from search, is a product decision (section 16).
- These are lab numbers from a local server. Field data (CrUX) could not be gathered because the live site was unreachable from this session.
- Landing chunk sizes: JS 49 KB (14 KB gz), CSS 32 KB (8 KB gz). Only `transform` and `opacity` animate.
- The pre-existing global stylesheet (308 KB) and the large main chunk were not changed.

## 13. Tests run

| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm test` (vitest) | Pass: 60 files, 1091 tests (the 1086 existing ones plus 5 new landing tests) |
| `npm run build` (including prerender) | Pass. The >500 KB chunk warning was already there. |
| `npm run check:headers` | Pass |
| axe-core, three profiles | 0 violations |
| Keyboard script | Pass |
| No-JS, splash, other-route and CLS scripts | Pass |

The repository's `scripts/*-check.mjs` live checks need the live Supabase project, which this container could not reach, so they were not run.

## 14. Deployment

**Not deployed.** The work is committed to branch `ccr-12c834ed-5asm8k`. Production deploys come from `main`, through Workers Builds (`wrangler.jsonc` runs `npm run build`) or the manual `deploy.yml` workflow. Both run the new prerender step automatically. No pull request was opened, as instructed. The live site and Supabase were unreachable over HTTP from this session, so nothing here claims to be live.

To ship:
1. Open a PR from the branch.
2. Review the preview.
3. Merge.
4. Check `/`, `/app`, `/signin` and `/legal/terms` on the live host.
5. Check the published hero photo loads.
6. Check `view-source:` shows the `#prerender` markup.

## 15. Limitations

- **BLOCKED:** real photography and app screenshots. Product visuals are coded compositions labelled as samples. Swap in real captures when they exist.
- **BLOCKED:** live-site verification, field performance data, and the published hero image in screenshots (the fallback art is shown instead).
- **PARTIAL:** Ozow is described in the README but not verified end to end, so the page names PayFast only.
- **Stale copy elsewhere:** `README.md` still says, in places, that VYBE doesn't process payments and has no live features. It was left untouched as out of scope.
- **Policy drafts:** the policy pages are drafts awaiting attorney review. The landing links to them but quotes no legal terms.

## 16. Rollback and future work

**Rollback:** revert the landing commit. Alternatively:
- restore `src/pages/Landing.tsx` from `dcf922f`;
- remove `src/pages/landing/`, `scripts/prerender-landing.mjs` and the prerender step in `package.json`;
- restore the inline script and the CSP hash in `index.html` and `public/_headers` from `dcf922f`.

No data or backend state needs undoing.

**Future work (PROPOSED):**
- Consented anonymous landing analytics.
- An OG image built from the published hero.
- A Cloudflare Stream hero video.
- A small `/admin/landing-content` editor, only if the owner wants to edit copy without a deploy.
- Real product screenshots.
- A custom domain (update the canonical and sitemap).
- Splitting the 308 KB global stylesheet.
- Reconsidering the splash for search visitors.
- A screen-reader pass on real devices.
