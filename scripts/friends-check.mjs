// Checks VYBE Friends (migration 62) against a MOCKED backend (scripts/media-harness.mjs): the editorial Circle with real
// portraits (or a lettered tile, never a stock face), Connections with the database's own reasons and Accept / Decline,
// Discover with reasons and "Not interested", paging and search through the server functions, the fallback before update 66,
// phone and desktop layouts, accessibility, and no sideways scroll.
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { open, ME, AUTHOR } from './media-harness.mjs'

const axe = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8')
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
let failures = 0
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`) }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: false }) : null)
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const scan = async page => { await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'), null, { timeout: 5000 }).catch(() => {}); await page.evaluate(axe); return (await page.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] }))).violations.map(x => `${x.id} (${x.impact}) ${x.nodes[0].html.slice(0, 90)}`) }
const id = n => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`
const person = (n, name, pic = null) => ({ id: id(n), username: name.toLowerCase(), display_name: name, avatar_path: pic, verified_until: null })
const ago = d => new Date(Date.now() - d * 86400e3).toISOString()
const ALEX = person(1, 'Alex', `${AUTHOR}/portrait.jpg`), MAYA = person(2, 'Maya', `${AUTHOR}/square.jpg`), JORDAN = person(3, 'Jordan')
const FRIENDS = [ALEX, MAYA, JORDAN, person(4, 'Lerato'), person(5, 'Sipho'), person(6, 'Zanele')].map((p, i) => ({ ...p, close: i === 0, since: ago(i * 30 + 3), sort_name: p.display_name.toLowerCase() }))
const OVERVIEW = { friends: 6, received: 2, sent: 1, close: 1, circle: FRIENDS }
const RECEIVED = [
  { id: 'r1', created_at: ago(1), person: person(10, 'Taylor', `${AUTHOR}/tall.jpg`), mutual: 3, community: null, shared: [] },
  { id: 'r2', created_at: ago(2), person: person(11, 'Chris'), mutual: 0, community: { id: 'c1', name: 'Night Riders' }, shared: [] },
]
const SENT = [{ id: 's1', created_at: ago(4), person: person(12, 'Naledi'), mutual: 0, community: null, shared: ['Music', 'Art'] }]
const SUGGEST = [{ ...person(20, 'Kagiso', `${AUTHOR}/portrait.jpg`), mutual: 2, community: null, shared: [], joined: ago(400) }, { ...person(21, 'Ayanda'), mutual: 0, community: null, shared: ['Music'], joined: ago(400) },
  { ...person(22, 'Lindiwe', `${AUTHOR}/tall.jpg`), mutual: 0, community: null, shared: [], joined: ago(5) }, { ...person(23, 'Thabo'), mutual: 0, community: null, shared: [], joined: ago(400) }]
const rpc = (o = {}) => ({
  friends_overview: () => OVERVIEW,
  friends_list: a => { const all = FRIENDS.filter(f => !a?.p_q || f.username.includes(a.p_q.toLowerCase())); const start = a?.p_after_id ? all.findIndex(f => f.id === a.p_after_id) + 1 : 0; return all.slice(start, start + (a?.p_limit ?? 30)) },
  friend_requests: a => (a?.p_dir === 'sent' ? SENT : RECEIVED),
  friend_suggestions: () => SUGGEST, dismiss_suggestion: () => null,
  ...o,
})

// 1. Circle on a phone
{
  const { page, ctx, errors } = await open(browser, '/app/friends', { rpc: rpc() })
  await page.waitForSelector('.fr-grid')
  check('Circle and Connections have no header search or add button (their own search and lists cover it)', await page.locator('.fr-head .icon-btn').count() === 1 && await page.getByRole('link', { name: 'Search people on VYBE' }).count() === 0)
  await page.locator('.fr-tab', { hasText: 'Connections' }).click(); await page.waitForTimeout(200)
  check('…still none on Connections', await page.getByRole('link', { name: 'Search people on VYBE' }).count() === 0)
  await page.locator('.fr-tab', { hasText: 'Discover' }).click(); await page.waitForTimeout(200)
  check('Discover shows a search that opens people search', await page.getByRole('link', { name: 'Search people on VYBE' }).getAttribute('href') === '/app/search?tab=people')
  await page.locator('.fr-tab', { hasText: 'Circle' }).click(); await page.waitForSelector('.fr-grid')
  check('three tabs: Circle, Connections (with the waiting count), Discover', (await page.locator('.fr-tab').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim()).join('|') === 'Circle|Connections 2|Discover')
  check('Circle opens with the editorial heading', (await page.locator('.fr-kicker').first().innerText()).toLowerCase() === 'your circle' && (await page.locator('.fr-display').first().innerText()) === 'Your people.')
  check('three portraits on a phone, close friend first and starred', (await page.locator('.fr-grid li:visible').count()) === 3 && (await page.locator('.fr-tile-name').first().innerText()).startsWith('Alex') && await page.locator('.fr-tile').first().getByLabel('Close friend').count() === 1)
  await page.waitForFunction(() => document.querySelector('.fr-tile .avatar-img.ready'), null, { timeout: 8000 }).catch(() => {})
  check('a portrait shows the member’s own picture', await page.locator('.fr-tile').first().locator('.avatar-img.ready').count() === 1)
  check('someone without a picture gets their initial, not a stock face', (await page.locator('.fr-tile').nth(2).locator('.avatar-initial').innerText()) === 'J' && await page.locator('.fr-tile').nth(2).locator('img').count() === 0)
  check('all friends list comes from friends_list', (await page.locator('.fr-row').count()) === 6)
  check('Circle has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'fr-circle')
  { const v = await scan(page); check('axe: Circle', v.length === 0, v.join(' | ')) }
  check('no page errors on Circle', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 2. Circle actions: search, close friends, unfriend
{
  const { page, ctx, seen, errors } = await open(browser, '/app/friends', { rpc: rpc() })
  await page.waitForSelector('.fr-row')
  await page.getByRole('searchbox', { name: 'Search your friends' }).fill('maya')
  await page.waitForTimeout(500)
  check('search asks the server', seen.rpc.some(r => r.fn === 'friends_list' && r.args?.p_q === 'maya') && (await page.locator('.fr-row').count()) === 1)
  await page.getByRole('button', { name: 'Add Maya to Close Friends' }).click()
  await page.waitForTimeout(300)
  check('starring adds to Close Friends', (seen.writes ?? []).some(w => w.table === 'close_friends' && w.method === 'POST' && w.body?.friend === MAYA.id))
  await page.getByRole('button', { name: 'Unfriend Maya' }).click()
  await page.locator('.sheet').getByRole('button', { name: 'Unfriend' }).click()
  await page.waitForTimeout(300)
  check('unfriending deletes the friendship for this pair only', (seen.writes ?? []).some(w => w.table === 'friendships' && w.method === 'DELETE' && w.q.includes(MAYA.id) && w.q.includes(ME)))
  check('no page errors acting in Circle', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 3. Connections: reasons from the database, Accept / Decline, Sent with Cancel
{
  const { page, ctx, seen, errors } = await open(browser, '/app/friends?tab=connections', { rpc: rpc() })
  await page.waitForSelector('.fr-req')
  check('Connections headline', (await page.locator('.fr-display').innerText()).replace(/\s+/g, ' ') === 'New people, new possibilities.')
  check('Received · 2 and Sent · 1', (await page.locator('.fr-pill').allInnerTexts()).join('|') === 'Received · 2|Sent · 1')
  const cards = await page.locator('.fr-req').allInnerTexts()
  check('each request says why: mutual friends or a shared community', cards[0].includes('3 mutual friends') && cards[1].includes('Also in Night Riders') && cards.every(c => c.includes('Wants to connect with you')), cards.join(' / ').replace(/\n/g, ' '))
  check('Connections has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'fr-connections')
  { const v = await scan(page); check('axe: Connections', v.length === 0, v.join(' | ')) }
  await page.locator('.fr-req', { hasText: 'Taylor' }).getByRole('button', { name: 'Accept' }).click()
  await page.waitForTimeout(300)
  check('Accept updates the request to accepted', (seen.writes ?? []).some(w => w.table === 'friendships' && w.method === 'PATCH' && w.body?.status === 'accepted' && w.q.includes('r1')))
  check('the accepted card leaves the list', await page.locator('.fr-req', { hasText: 'Taylor' }).count() === 0)
  await page.locator('.fr-req', { hasText: 'Chris' }).getByRole('button', { name: 'Decline' }).click()
  await page.waitForTimeout(300)
  check('Decline deletes the request (the database remembers it quietly)', (seen.writes ?? []).some(w => w.table === 'friendships' && w.method === 'DELETE' && w.q.includes('r2')))
  await page.getByRole('radio', { name: 'Sent · 1' }).click()
  await page.waitForSelector('text=Naledi')
  check('Sent shows shared interests and when it was sent', (await page.locator('.fr-req').innerText()).includes('Also into Music & Art') && /Sent 4 days ago/.test(await page.locator('.fr-req').innerText()))
  check('no page errors in Connections', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 4. Discover: reasons, add friend, not interested
{
  const { page, ctx, seen, errors } = await open(browser, '/app/friends?tab=discover', { rpc: rpc() })
  await page.waitForSelector('.fr-card')
  check('Discover is an editorial portrait grid: People worth meeting.', (await page.locator('.fr-display').innerText()).replace(/\s+/g, ' ') === 'People worth meeting.' && await page.locator('.fr-discover').evaluate(g => getComputedStyle(g).gridTemplateColumns.split(' ').length) === 2)
  const cards = await page.locator('.fr-card').allInnerTexts()
  check('suggestions carry their reason, a newcomer is called new, and each links to the profile', cards[0].includes('2 mutual friends') && cards[1].includes('Also into Music') && cards[2].includes('New to VYBE') && cards[3].includes('@thabo') && await page.getByRole('link', { name: /View profile/ }).count() === 4, cards.join(' / ').replace(/\n/g, ' '))
  check('Discover has no sideways scroll', (await overflow(page)) <= 0)
  await page.getByRole('button', { name: 'Add Kagiso as a friend' }).click()
  await page.waitForTimeout(300)
  check('Add friend sends a request as me', seen.inserts.some(i => i.table === undefined && i.requester === ME && i.addressee === id(20)) || (seen.writes ?? []).some(w => w.table === 'friendships' && w.method === 'POST' && w.body?.addressee === id(20)))
  check('the add button turns into a tick, with no pop-up message', await page.getByRole('img', { name: 'Friend request sent to Kagiso' }).count() === 1 && await page.getByRole('button', { name: 'Add Kagiso as a friend' }).count() === 0 && await page.getByText('Friend request sent', { exact: true }).count() === 0)
  await page.getByRole('button', { name: 'Not interested in Ayanda' }).click()
  await page.waitForTimeout(300)
  check('Not interested is remembered by the database', seen.rpc.some(r => r.fn === 'dismiss_suggestion' && r.args?.p_target === id(21)) && await page.locator('.fr-card', { hasText: 'Ayanda' }).count() === 0)
  await page.waitForTimeout(2500)
  await shot(page, 'fr-discover')
  { const v = await scan(page); check('axe: Discover', v.length === 0, v.join(' | ')) }
  check('no page errors in Discover', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 5. Desktop: six portraits, same tabs
{
  const { page, ctx, errors } = await open(browser, '/app/friends', { rpc: rpc(), viewport: { width: 1280, height: 900 } })
  await page.waitForSelector('.fr-grid')
  check('six portraits on a desktop', (await page.locator('.fr-grid li:visible').count()) === 6)
  check('desktop has no sideways scroll', (await overflow(page)) <= 0)
  await shot(page, 'fr-desktop')
  check('no page errors on desktop', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 5b. Dark theme (the reference screens are dark): Connections reads as high-contrast cards, and passes axe
{
  const { page, ctx, errors } = await open(browser, '/app/friends?tab=connections', { rpc: rpc(), storage: { 'vybe:theme': 'dark' } })
  await page.waitForSelector('.fr-req')
  const solid = await page.locator('.fr-req .btn.fr-solid').first().evaluate(b => [getComputedStyle(b).backgroundColor, getComputedStyle(b).color])
  check('dark theme: Accept is a light button with dark text', solid[0] !== solid[1] && /255|2[0-4]\d/.test(solid[0]), solid.join(' on '))
  await shot(page, 'fr-dark')
  { const v = await scan(page); check('axe: dark Connections', v.length === 0, v.join(' | ')) }
  check('no page errors in dark theme', errors.length === 0, errors.join(' | '))
  await ctx.close()
}

// 6. Nobody yet, and the database before update 66
{
  const e = await open(browser, '/app/friends', { rpc: rpc({ friends_overview: () => ({ friends: 0, received: 0, sent: 0, close: 0, circle: [] }), friends_list: () => [] }) })
  await e.page.waitForSelector('.fr-intro')
  check('no friends yet: an invitation, not an empty list', (await e.page.locator('.fr-display').innerText()).replace(/\s+/g, ' ') === 'Your world, within reach.' && await e.page.getByRole('button', { name: /Find your people/ }).count() === 1)
  await shot(e.page, 'fr-empty')
  await e.ctx.close()
  const gone = { code: 'PGRST202', message: 'Could not find the function public.friends_overview without parameters in the schema cache' }
  const missing = { friends_overview: gone, friends_list: gone, friend_requests: gone, friend_suggestions: gone }
  const old = await open(browser, '/app/friends', { rpcError: missing, tables: { friendships: [{ id: 'f1', requester: ME, addressee: ALEX.id, status: 'accepted' }, { id: 'f2', requester: MAYA.id, addressee: ME, status: 'pending' }] } })
  await old.page.waitForSelector('.fr-tab')
  await old.page.waitForTimeout(800)
  check('before update 66 Friends still works from the old reads (no error screen; the waiting request is counted)', await old.page.locator('[role=alert]').count() === 0 && (await old.page.locator('.fr-tab').nth(1).innerText()).includes('1'), await old.page.locator('.fr').innerText().then(t => t.slice(0, 120).replace(/\n/g, ' ')))
  check('no page errors before update 66', old.errors.length === 0, old.errors.join(' | '))
  await old.ctx.close()
}

await browser.close()
console.log(failures ? `\n${failures} check(s) failed` : '\nAll friends checks passed')
process.exit(failures ? 1 : 0)
