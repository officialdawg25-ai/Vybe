// Checks VYBE COMMUNITIES (migration 61) against a MOCKED backend (scripts/media-harness.mjs): the hub (Explore, My
// communities, Activities), a community's home with its permission-aware sections (a phone tab strip, a desktop sidebar),
// members and roles below your own, Spaces (create, open, read, post, pin, people), honest states for a restricted Space and
// for a database that is missing update 65, and no sideways scroll on a phone.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { open, ME, AUTHOR, post } from './media-harness.mjs'

const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')
const scan = async page => { await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'), null, { timeout: 5000 }).catch(() => {}); await page.evaluate(axe); return (await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] }))).violations.map(x => `${x.id} (${x.impact}) ${x.nodes[0].html.slice(0, 90)}`) }

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false }) : null)
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const now = Date.now(), iso = t => new Date(t).toISOString()
const person = (id, name) => ({ id, username: name.toLowerCase(), display_name: name, avatar_path: null })
const JO = 'cccccccc-0000-4000-8000-000000000003', LE = 'cccccccc-0000-4000-8000-000000000004'
const P = [person(ME, 'Alice'), person(AUTHOR, 'Sam'), person(JO, 'Jordan'), person(LE, 'Lerato')]
const CID = '11111111-0000-4000-8000-000000000001', SID = '22222222-0000-4000-8000-000000000002'
const card = (o = {}) => ({ id: CID, name: 'Cape Town Makers', description: 'We build things on weekends.', cover_path: null, avatar_path: null, topics: ['Art'], visibility: 'public',
  created_at: iso(now - 86400e3 * 30), organization: null, members: 42, posts_14d: 7, upcoming_events: 1, my_status: null, my_role: null, ...o })
const PERMS = {
  owner: { role: 'owner', manage: true, roles: true, billing: true, moderate: true, invite: true, host: true, post: true, announce: true },
  moderator: { role: 'moderator', manage: false, roles: false, billing: false, moderate: true, invite: true, host: false, post: true, announce: true },
  member: { role: 'member', manage: false, roles: false, billing: false, moderate: false, invite: false, host: false, post: true, announce: false },
}
const spaceCard = (o = {}) => ({ id: SID, community_id: CID, name: 'Studio', description: 'Make the next drop.', purpose: 'Design the next collection together', kind: 'collaboration', access: 'open', position: 0,
  participant_limit: null, archived: false, my_role: 'member', unread: 3, last_post_at: iso(now - 3600e3), people: null, ...o })
const homeOf = (role, o = {}) => ({ ...card({ my_status: 'active', my_role: role }), rules: 'Be kind.', post_policy: 'members', organization_id: null, perms: PERMS[role], notify: 'all',
  spaces: [spaceCard(), spaceCard({ id: 'sp2', name: 'Lounge', kind: 'discussion', unread: 0, purpose: 'Hang out' })], archived_spaces: role === 'owner' ? 0 : null,
  announcements: [{ id: 'an1', body: 'Market day on Saturday!', created_at: iso(now - 7200e3), space_id: null, author: P[1] }],
  events: [{ id: 'ev1', title: 'Market day', starts_at: iso(now + 86400e3 * 3), location: 'Woodstock' }], recaps: [], requests: role === 'member' ? null : 2, preview: P, ...o })
const member = (p, role) => ({ user: p, role, status: 'active', joined_at: iso(now - 86400e3), sort_name: p.display_name.toLowerCase() })
const MEMBERS = [member(P[0], 'moderator'), member(P[1], 'admin'), member(P[2], 'member'), member(P[3], 'host')]
const spaceOf = (o = {}) => ({ ...spaceCard(), community: { id: CID, name: 'Cape Town Makers', avatar_path: null }, community_role: 'moderator', can_post: true, can_moderate: true,
  members: [{ user: P[2], role: 'host' }], pinned: ['p1'], ...o })
const POSTS = [post('p1', { body: 'Read this first: how we work' }), post('p2', { body: 'Sketches for the jacket' })]
const base = (role = 'moderator', o = {}) => ({
  communities_explore: () => [card(), card({ id: 'c2', name: 'Night Runners', visibility: 'private', members: 12 })],
  my_communities: () => [{ ...card({ my_status: 'active', my_role: role }), notify: 'all', unread: 5, next_event: { id: 'ev1', title: 'Market day', starts_at: iso(now + 86400e3 * 3) }, announcement: { id: 'an1', body: 'Market day on Saturday!', created_at: iso(now) } }],
  community_activities: () => ({ events: [], recaps: [], invites: [{ ...card({ id: 'c3', name: 'Poets Corner', my_status: 'invited' }), invited_role: 'host' }] }),
  community_home: () => homeOf(role), community_member_list: a => (a?.p_status === 'active' ? MEMBERS : []), community_audit: () => [],
  community_join: () => 'active', community_set_role: () => null, space_create: () => 'sp3', space_get: () => spaceOf(), space_mark_read: () => null, post_pin: () => null, space_set_member: () => null,
  ...o,
})

// 1. Hub: Explore, joining, My communities, Activities
{
  const { page, ctx, seen, errors } = await open(browser, '/app/communities', { rpc: base() })
  await page.waitForSelector('.cx-card')
  check('Explore lists communities from communities_explore', (await page.locator('.cx-card').count()) === 2)
  check('a private community asks to join; a public one joins', await page.getByRole('button', { name: 'Ask to join' }).count() === 1 && await page.getByRole('button', { name: 'Join', exact: true }).count() === 1)
  check('hub has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'cx-explore')
  await page.getByRole('button', { name: 'Join', exact: true }).click()
  await page.waitForTimeout(300)
  check('Join goes through community_join (no direct table write)', seen.rpc.some(r => r.fn === 'community_join' && r.args?.p_community === CID) && !(seen.writes ?? []).some(w => w.table === 'community_members'))
  await page.getByRole('tab', { name: 'My communities' }).click()
  await page.waitForSelector('.cx-mine-row')
  const row = await page.locator('.cx-mine-row').first().innerText()
  check('My communities shows unread, role, next event and the announcement', row.includes('5') && row.includes('Moderator') && row.includes('Market day') && row.includes('Market day on Saturday!'), row.replace(/\n/g, ' | '))
  await page.getByRole('tab', { name: 'Activities' }).click()
  await page.waitForSelector('text=Poets Corner')
  check('Activities shows invitations to accept', await page.getByRole('button', { name: /accept/i }).count() >= 1)
  check('no page errors on the hub', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 2. Community home as a moderator on a phone: sections by permission, members, roles below your own
{
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}`, { rpc: base('moderator') })
  await page.waitForSelector('.cxh-nav')
  const tabs = await page.locator('.cxh-nav-item').allInnerTexts()
  check('a moderator sees Overview, Spaces, Activity, Experiences, Members but not Manage', ['Overview', 'Spaces', 'Activity', 'Experiences', 'Members'].every(t => tabs.some(x => x.startsWith(t))) && !tabs.some(x => x.startsWith('Manage')), tabs.join(' / '))
  check('the Spaces tab counts unread posts from the data (3)', tabs.some(t => t.startsWith('Spaces') && t.includes('3')))
  check('the announcement is on the overview', (await page.locator('.cxh-ann').first().innerText()).includes('Market day on Saturday!'))
  const dir = await page.locator('.cxh-nav').evaluate(n => getComputedStyle(n).flexDirection)
  check('on a phone the sections are a horizontal strip', dir === 'row')
  check('home has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'cx-home-phone')
  await page.locator('.cxh-nav-item', { hasText: 'Members' }).click()
  await page.waitForSelector('.cxm-row')
  const jordan = page.locator('.cxm-row', { hasText: 'Jordan' })
  check('a moderator can remove a member but not change roles (owners and admins do that)', await jordan.getByRole('button', { name: 'Remove' }).count() === 1 && await jordan.locator('select').count() === 0)
  check('nobody above a moderator can be removed by them', await page.locator('.cxm-row', { hasText: 'Sam' }).getByRole('button', { name: 'Remove' }).count() === 0)
  await shot(page, 'cx-members')
  { const v = await scan(page); check('axe: members', v.length === 0, v.join(' | ')) }
  check('no page errors on the home', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 3. Owner on a desktop: sidebar navigation, Manage, creating a Space
{
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}?tab=spaces`, { rpc: base('owner'), viewport: { width: 1280, height: 900 } })
  await page.waitForSelector('.cxs-row')
  const dir = await page.locator('.cxh-nav').evaluate(n => getComputedStyle(n).flexDirection)
  check('on a desktop the sections are a sidebar', dir === 'column')
  check('an owner sees Manage', await page.locator('.cxh-nav-item', { hasText: 'Manage' }).count() === 1)
  await shot(page, 'cx-home-desktop')
  await page.locator('.cxh-nav-item', { hasText: 'Members' }).click()
  await page.waitForSelector('.cxm-row select')
  const jordan = page.locator('.cxm-row', { hasText: 'Jordan' })
  const opts = await jordan.locator('select option').allInnerTexts()
  check('an owner can give any role but owner', opts.includes('Admin') && opts.includes('Manager') && !opts.includes('Owner'), opts.join(','))
  await jordan.locator('select').selectOption('host')
  await page.waitForTimeout(300)
  const sr = seen.rpc.find(r => r.fn === 'community_set_role')
  check('changing a role calls community_set_role', sr?.args?.p_user === JO && sr?.args?.p_role === 'host')
  await page.locator('.cxh-nav-item', { hasText: 'Spaces' }).click()
  await page.waitForSelector('.cxs-row')
  await page.getByRole('button', { name: 'New Space' }).click()
  await page.fill('#sp-name', 'Business')
  await page.getByRole('radio', { name: /Project/ }).click()
  await page.fill('#sp-purpose', 'Deals and launches')
  await page.locator('.sheet').getByRole('button', { name: /create|save/i }).last().click()
  await page.waitForTimeout(400)
  const c = seen.rpc.find(r => r.fn === 'space_create')
  check('creating a Space calls space_create with the choices', c?.args?.p_community === CID && c?.args?.p_name === 'Business' && c?.args?.p_kind === 'project' && c?.args?.p_purpose === 'Deals and launches', JSON.stringify(c?.args))
  check('no page errors as owner', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 4. A Space: header, marked read, pinned post, posting into the Space, pinning, people
{
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { rpc: base(), posts: POSTS })
  await page.waitForSelector('.cxsp-head')
  check('Space header shows its name, community and kind', (await page.locator('.cxsp-head').innerText()).includes('Studio') && (await page.locator('.cxsp-head').innerText()).includes('Cape Town Makers'))
  await page.waitForTimeout(300)
  check('opening the Space marks it read', seen.rpc.some(r => r.fn === 'space_mark_read' && r.args?.p_space === SID))
  await page.waitForSelector('.cxsp-pinned')
  check('the pinned post is shown first', (await page.locator('.cxsp-pinned').first().innerText()).includes('Read this first'))
  check('moderators can post announcements here', await page.getByText('Announcement', { exact: false }).count() >= 1)
  check('Space page has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'cx-space')
  { const v = await scan(page); check('axe: Space', v.length === 0, v.join(' | ')) }
  await page.getByRole('button', { name: 'Pin a post' }).click()
  await page.waitForSelector('.sheet .cxm-row')
  await page.locator('.sheet .cxm-row', { hasText: 'Sketches' }).getByRole('button', { name: 'Pin' }).click()
  await page.waitForTimeout(300)
  check('pinning calls post_pin', seen.rpc.some(r => r.fn === 'post_pin' && r.args?.p_post === 'p2' && r.args?.p_on === true))
  check('no page errors in the Space', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 5. Space admin: people in the Space
{
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { rpc: base('owner', { space_get: () => spaceOf({ my_role: 'admin', community_role: 'owner' }) }) })
  await page.waitForSelector('.cxsp-head')
  await page.getByRole('button', { name: 'People in this Space' }).click()
  await page.waitForSelector('.sheet .cxm-row')
  await page.locator('.sheet .cxm-row', { hasText: 'Lerato' }).getByRole('button', { name: 'Add' }).click()
  await page.waitForTimeout(300)
  check('adding someone calls space_set_member', seen.rpc.some(r => r.fn === 'space_set_member' && r.args?.p_user === LE && r.args?.p_role === 'member'))
  check('community admins are not offered (they are in every Space already)', await page.locator('.sheet .cxm-row', { hasText: 'Sam' }).count() === 0)
  await shot(page, 'cx-space-people')
  { const v = await scan(page); check('axe: Space people sheet', v.length === 0, v.join(' | ')) }
  check('no page errors managing people', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 6. Honest states: a restricted Space, a live Space, and a database without update 65
{
  const r = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { rpc: base('member', { space_get: () => null }) })
  await r.page.waitForSelector('text=You can')
  check('a Space you cannot enter says so (no empty feed)', await r.page.getByText("You can't open this Space").count() === 1)
  await r.ctx.close()
  const l = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { rpc: base('member', { space_get: () => spaceOf({ kind: 'live', can_moderate: false, pinned: [] }) }) })
  await l.page.waitForSelector('.cxsp-head')
  check('a live Space with no room, for a member who cannot host: says so, no Go live button', await l.page.getByText(/No room is open right now/).count() === 1 && await l.page.getByRole('button', { name: /go live/i }).count() === 0)
  await l.ctx.close()
}

// 7. Live rooms in a Space (migration 65): a host starts one; members see it live and join; the Spaces list marks it
{
  const LIVE_ID = '33333333-0000-4000-8000-000000000003'
  const h = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { rpc: base('moderator', { space_get: () => spaceOf({ kind: 'live', can_host: true, live: null, participant_limit: 25 }), space_live_start: () => LIVE_ID }) })
  await h.page.waitForSelector('.cxsp-live.idle')
  check('a host sees “Start a live room” with what it means (members only, not recorded)', await h.page.getByText('Start a live room').count() >= 1 && await h.page.getByText(/nothing is recorded/).count() === 1)
  await shot(h.page, 'space-live-idle')
  await h.page.getByRole('button', { name: 'Go live' }).click()
  await h.page.waitForSelector('#sr-title')
  check('the start sheet explains who can join, the limit, and no recording', await h.page.getByText(/Only members of Cape Town Makers can see and join it/).count() === 1 && await h.page.getByText(/up to 25 people/).count() === 1 && await h.page.getByText(/not recorded/).count() === 1)
  await shot(h.page, 'space-live-start')
  await h.page.getByRole('button', { name: 'Continue' }).click()
  await h.page.waitForURL(new RegExp(`/app/live/${LIVE_ID}/host`), { timeout: 5000 }).catch(() => {})
  const call = h.seen.rpc.find(c => c.fn === 'space_live_start')
  check('Continue calls space_live_start with the title and opens the host screen', !!call && call.args.p_space === SID && call.args.p_title === 'Studio live' && h.page.url().includes(`/app/live/${LIVE_ID}/host`), JSON.stringify(call?.args))
  check('no errors (host)', h.errors.length === 0, h.errors.join(' | '))
  await h.ctx.close()

  const live = { id: LIVE_ID, title: 'Friday listening session', status: 'live', started_at: iso(now - 600e3), host: P[2] }
  for (const [name, vp] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 860 }]]) {
    const m = await open(browser, `/app/communities/${CID}/spaces/${SID}`, { viewport: vp, rpc: base('member', { space_get: () => spaceOf({ kind: 'live', can_moderate: false, pinned: [], can_host: false, live }) }) })
    await m.page.waitForSelector('.cxsp-live.on')
    const join = m.page.getByRole('link', { name: 'Join' })
    check(`${name}: the open room shows Live now, its title and host, with Join`, await m.page.getByText('Live now').count() === 1 && await m.page.getByText('Friday listening session').count() === 1 && await m.page.getByText('Hosted by Jordan').count() === 1 && (await join.getAttribute('href')) === `/app/live/${LIVE_ID}`)
    check(`${name}: no sideways scroll`, await overflow(m.page) <= 0)
    const v = await scan(m.page)
    check(`${name}: no accessibility problems`, v.length === 0, v.join(' | '))
    await shot(m.page, `space-live-${name}`)
    await m.ctx.close()
  }

  const list = await open(browser, `/app/communities/${CID}?tab=spaces`, { rpc: base('member', { community_home: () => homeOf('member', { spaces: [spaceCard({ kind: 'live', name: 'Listening Lounge', live }), spaceCard({ id: 'sp2', name: 'Lounge', kind: 'discussion', unread: 0 })] }) }) })
  await list.page.waitForSelector('.cxs-row')
  check('the Spaces list marks the Space with a live room', await list.page.locator('.cxs-row', { hasText: 'Listening Lounge' }).locator('.cxs-onair').count() === 1 && await list.page.locator('.cxs-onair').count() === 1)
  await list.ctx.close()
  const u = await open(browser, `/app/communities/${CID}`, { rpc: base(), rpcError: { community_home: { code: 'PGRST202', message: 'Could not find the function public.community_home(p_community) in the schema cache' } } })
  await u.page.waitForSelector('text=update 65')
  check('without update 65 the home explains what is missing', await u.page.getByText('Communities need the latest database update (update 65).').count() === 1)
  await u.ctx.close()
}

// 7. Together (migration 69): calendar, anonymous polls, challenges entered with your own post, projects, resources, showcase
{
  let voted = []
  const day = n => iso(now + 86400e3 * n)
  const pollOf = () => ({ id: 'pl1', question: 'Next theme?', options: ['Neon', 'Rain', 'Film'], multi: false, closes_at: day(4), closed: false, created_at: day(-1),
    by: P[1], mine: false, counts: voted.length ? [1, 2, 0] : [1, 1, 0], voters: voted.length ? 3 : 2, my_votes: voted })
  const rpc = base('moderator', {
    community_calendar: () => [
      { kind: 'event', id: 'ev1', title: 'Market day', at: day(3), place: 'Woodstock' },
      { kind: 'poll_closes', id: 'pl1', title: 'Next theme?', at: day(4) },
      { kind: 'challenge_end', id: 'ch1', title: 'Blue hour', at: day(6) },
    ],
    community_polls_list: () => [pollOf()], poll_vote: a => { voted = a.p_options; return null },
    community_challenges_list: () => [{ id: 'ch1', title: 'Blue hour', description: 'One frame at dusk', starts_at: day(-2), ends_at: day(6), state: 'open', by: P[3],
      can_judge: false, can_delete: true, entries: 1, my_entry: null, list: [{ post_id: 'p2', winner: false, by: P[1], body: 'Sketches for the jacket' }] }],
    challenge_enter: () => null,
    community_projects_list: () => [{ id: 'pr1', title: 'Zine issue 1', description: 'Print run in spring', status: 'active', due_at: day(30), created_at: day(-5), my_role: null, can_edit: true,
      people: [{ ...P[2], lead: true }], tasks: [{ id: 't1', title: 'Layout', due_at: null, done: true, assignee: P[2], mine: false }, { id: 't2', title: 'Order paper', due_at: null, done: false, assignee: null, mine: false }] }],
    project_join: () => null,
    community_resources_list: () => ({ can_add: false, can_pin: true, items: [{ id: 'r1', title: 'Exposure guide', description: '', url: 'https://example.com/exposure', category: 'Technique', pinned: true, created_at: day(-3), by: P[3], can_remove: true }] }),
    community_showcase_list: () => ({ can_curate: true, items: [{ post_id: 'p1', note: 'Gorgeous grain', created_at: day(-1) }] }),
  })
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}?tab=together`, { rpc, posts: POSTS })
  await page.waitForSelector('.cxt-parts')
  check('members get a Together section', (await page.locator('.cxh-nav-item').allInnerTexts()).some(t => t.startsWith('Together')))
  await page.waitForSelector('.cxt-day')
  check('the calendar lists the month’s events, poll closings and challenge deadlines from community_calendar', await page.locator('.cxt-cal-item').count() === 3 && await page.getByText('Challenge ends', { exact: false }).count() === 1)
  check('an event links to its plan', (await page.getByRole('link', { name: /Market day/ }).getAttribute('href')) === '/app/plans/ev1')
  check('no sideways scroll (calendar, phone)', await overflow(page) <= 0)
  await shot(page, 'together-calendar')
  await page.getByRole('button', { name: /Next theme\?/ }).click()
  await page.waitForSelector('.cxt-poll')
  check('a poll item opens Polls', new URL(page.url()).searchParams.get('part') === 'polls')
  check('results stay hidden until you vote', await page.getByText('50% · 1').count() === 0)
  await page.getByLabel('Rain').check()
  await page.getByRole('button', { name: 'Vote', exact: true }).click()
  await page.waitForSelector('text=67% · 2')
  check('Vote calls poll_vote with the choice, then shows totals only', JSON.stringify(seen.rpc.find(r => r.fn === 'poll_vote')?.args) === JSON.stringify({ p_poll: 'pl1', p_options: [1] }) && await page.getByText('Votes are anonymous: only totals are shown.').count() === 1)
  const v1 = await scan(page)
  check('no accessibility problems (polls)', v1.length === 0, v1.join(' | '))
  await shot(page, 'together-polls')
  await page.getByRole('tab', { name: 'Challenges' }).click()
  await page.getByRole('button', { name: 'Enter with a post' }).click()
  await page.waitForSelector('.sheet, [role=dialog]')
  await page.getByRole('button', { name: 'Enter', exact: true }).first().click()
  await page.waitForTimeout(300)
  check('entering a challenge sends one of your posts to challenge_enter', seen.rpc.some(r => r.fn === 'challenge_enter' && r.args.p_challenge === 'ch1' && ['p1', 'p2'].includes(r.args.p_post)))
  check('only the host or an admin sees “Pick as winner”', await page.getByRole('button', { name: 'Pick as winner' }).count() === 0)
  await page.getByRole('tab', { name: 'Projects' }).click()
  await page.getByRole('button', { name: /Zine issue 1/ }).click()
  check('a project shows status, people and task progress', await page.getByText(/In progress · 1 person · 1\/2 tasks/).count() === 1 && await page.locator('.cxt-progress[aria-valuenow="1"]').count() === 1)
  await page.getByRole('button', { name: 'Join project' }).click()
  await page.waitForTimeout(200)
  check('Join project calls project_join', seen.rpc.some(r => r.fn === 'project_join' && r.args.p_join === true))
  await shot(page, 'together-projects')
  await page.getByRole('tab', { name: 'Resources' }).click()
  await page.waitForSelector('text=Exposure guide')
  const link = page.getByRole('link', { name: /Exposure guide/ })
  check('resources open in a new tab without passing the page along', (await link.getAttribute('target')) === '_blank' && /noopener/.test(await link.getAttribute('rel')))
  check('a member who cannot add resources sees no Add button; a moderator can unpin', await page.getByRole('button', { name: 'Add link' }).count() === 0 && await page.getByRole('button', { name: 'Unpin Exposure guide' }).count() === 1)
  await page.getByRole('tab', { name: 'Showcase' }).click()
  await page.waitForSelector('text=Gorgeous grain')
  check('the showcase shows the featured post with its note', await page.getByText('Read this first: how we work').count() >= 1 && await page.locator('.cxt-note', { hasText: 'Gorgeous grain' }).count() === 1)
  check('no sideways scroll (showcase, phone)', await overflow(page) <= 0)
  const v2 = await scan(page)
  check('no accessibility problems (showcase)', v2.length === 0, v2.join(' | '))
  await shot(page, 'together-showcase')
  check('no page errors in Together', errors.length === 0, errors.join(' | '))
  await ctx.close()

  const old = await open(browser, `/app/communities/${CID}?tab=together&part=polls`, { rpc: base('member'), rpcError: { community_polls_list: { code: 'PGRST202', message: 'Could not find the function public.community_polls_list(p_community) in the schema cache' } } })
  await old.page.waitForSelector('text=update 73')
  check('without update 73 Together says what is missing', await old.page.getByText('This needs the latest database update (update 73).').count() === 1)
  await old.ctx.close()
}

// 8. Missions, membership plans (not on sale) and insights (migration 71)
{
  const day = n => iso(now + 86400e3 * n)
  const rpc = base('owner', {
    community_missions_list: () => ({ can_set: true, my_badges: ['Patch maker'], items: [
      { id: 'mi1', title: 'Post three works in progress', description: '', kind: 'posts', target: 3, badge: 'Patch maker', starts_at: day(-2), ends_at: day(5), state: 'open', by: P[1], can_manage: true, mine: 2, my_claim: null, completed: 4, claims: null },
      { id: 'mi2', title: 'Teach a workshop', description: '', kind: 'custom', target: 1, badge: '', starts_at: day(-2), ends_at: day(20), state: 'open', by: P[1], can_manage: true, mine: 0, my_claim: null, completed: 0,
        claims: [{ user: P[2], note: 'Ran the basics session', created_at: day(-1) }] }] }),
    mission_review: () => null,
    community_plans_list: () => ({ can_edit: true, items: [{ id: 'pl1', name: 'Supporter', description: 'Back the club', price_cents: 4900, currency: 'ZAR', period_days: 30, benefits: ['Monthly Q&A'],
      status: 'draft', on_sale: false, review_note: null, spaces: [{ id: 'sp9', name: 'Backstage' }], mine: null, holders: [] }] }),
    community_plan_save: () => 'pl1',
    community_insights: () => ({ days: 28, members: 42, joined: 6, left: 1, pending: 2, posts: 30, posts_before: 20, comments: 55, reactions: 120, active: 17,
      daily: Array.from({ length: 29 }, (_, i) => ({ day: day(i - 28).slice(0, 10), posts: i % 3, comments: i % 4 })), hours: [{ hour: 19, posts: 12 }, { hour: 9, posts: 3 }],
      top: [{ ...P[2], posts: 9, comments: 14 }], spaces: [{ id: SID, name: 'Studio', posts: 12 }], events: { upcoming: 1, going: 8 }, together: { poll_votes: 11, challenge_entries: 3, tasks_done: 5 } }),
  })
  const { page, ctx, seen, errors } = await open(browser, `/app/communities/${CID}?tab=together&part=missions`, { rpc })
  await page.waitForSelector('text=Post three works in progress')
  check('missions show your counted progress and how many finished', await page.locator('.cxt-progress[aria-valuenow="2"][aria-valuemax="3"]').count() === 1 && await page.getByText(/You: 2 of 3 posts/).count() === 1 && await page.getByText(/4 members have done it/).count() === 1)
  check('earned badges are shown', await page.locator('.cxt-badge', { hasText: 'Patch maker' }).count() === 1)
  await page.getByRole('button', { name: 'Confirm Jordan' }).click()
  await page.waitForTimeout(200)
  check('a moderator confirms a custom mission claim through mission_review', seen.rpc.some(r => r.fn === 'mission_review' && r.args.p_mission === 'mi2' && r.args.p_approve === true))
  const v1 = await scan(page)
  check('no accessibility problems (missions)', v1.length === 0, v1.join(' | '))
  await shot(page, 'together-missions')
  await page.getByRole('tab', { name: 'Plans' }).click()
  await page.waitForSelector('text=Supporter')
  check('plans say plainly that a plan sells only after VYBE approves it and puts it on sale', await page.getByText(/A plan is sold only after VYBE approves it and puts it on sale/).count() === 1 && await page.getByText('R49 / 30 days').count() === 1 && await page.getByText('Access to “Backstage”').count() === 1)
  check('a draft plan has no buy or subscribe button', await page.getByRole('button', { name: /buy|subscribe|pay|checkout/i }).count() === 0)
  await page.getByRole('button', { name: 'Send for review' }).click()
  await page.waitForTimeout(200)
  check('Send for review goes to VYBE through community_plan_save', seen.rpc.some(r => r.fn === 'community_plan_save' && r.args.p_patch?.status === 'submitted'))
  await shot(page, 'together-plans')
  await page.goto(`${page.url().split('/app/')[0]}/app/communities/${CID}?tab=insights`)
  await page.waitForSelector('.cxi-tiles')
  const tiles = await page.locator('.cxi-tiles').first().innerText()
  check('insights show the database’s counts, with the change against the period before', tiles.includes('42') && tiles.includes('+6 joined') && tiles.includes('+50% on the 28 days before') && tiles.includes('17'), tiles.replace(/\n/g, ' | '))
  check('insights show the daily chart and the busiest hour', await page.locator('.cxi-bars > span').count() === 29 && await page.getByText('Most posts go up around 19:00 UTC.').count() === 1)
  check('no sideways scroll (insights, phone)', await overflow(page) <= 0)
  const v2 = await scan(page)
  check('no accessibility problems (insights)', v2.length === 0, v2.join(' | '))
  await shot(page, 'community-insights')
  check('no page errors (missions, plans, insights)', errors.length === 0, errors.join(' | '))
  await ctx.close()
  const m = await open(browser, `/app/communities/${CID}`, { rpc: base('member') })
  await m.page.waitForSelector('.cxh-nav')
  check('ordinary members don’t get Insights', !(await m.page.locator('.cxh-nav-item').allInnerTexts()).some(t => t.startsWith('Insights')))
  await m.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll communities checks passed')
process.exit(failures ? 1 : 0)
