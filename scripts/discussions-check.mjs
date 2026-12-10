// Browser checks for discoverable public discussions (update 97): the Discover rail, the full list with search, and
// the author's "keep off Discover" control. Run: CHROMIUM_PATH=… SHOTS=… node scripts/discussions-check.mjs (preview on :4174, mock env)
import { launch, open } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const b = await launch()
const P1 = '8a1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a01', P2 = '8a1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a02', A = '8a1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a0a'
const now = Date.now()
const rows = [
  { post_id: P1, author_id: A, username: 'lerato', display_name: 'Lerato', avatar_path: null, excerpt: 'Which venue has the best sound in Joburg?', has_media: false,
    posted_at: new Date(now - 864e5).toISOString(), people: 4, comments: 9, friends_in: 0, last_activity: new Date(now - 3 * 36e5).toISOString(),
    snippet: 'The warehouse, easily', snippet_by: 'Ben', snippet_highlighted: true },
  { post_id: P2, author_id: A, username: 'lerato', display_name: 'Lerato', avatar_path: null, excerpt: 'Best late-night food after a show?', has_media: true,
    posted_at: new Date(now - 2 * 864e5).toISOString(), people: null, comments: null, friends_in: 2, last_activity: new Date(now - 20 * 6e4).toISOString(),
    snippet: 'Bunny chow, always', snippet_by: 'Cat', snippet_highlighted: false },
]

// ---- The full list: real counts, the reason, a quoted comment, and search goes to the server
let t = await open(b, '/app/discussions', { rpc: { public_discussions: a => (a?.p_q ? rows.filter(r => r.excerpt.toLowerCase().includes(String(a.p_q).toLowerCase())) : rows) } })
await t.page.getByRole('heading', { name: 'Conversations' }).waitFor({ timeout: 10000 }).catch(() => {})
await t.page.getByText('The warehouse, easily').waitFor({ timeout: 10000 }).catch(() => {})
const cards = t.page.locator('.disc-card')
check('each active conversation is listed', await cards.count() === 2, String(await cards.count()))
check('the reason uses the real counts', await t.page.getByText('4 people talking · 9 comments this week').count() === 1)
check('friends in a conversation are named as the reason', await t.page.getByText('2 friends are in this conversation').count() === 1)
check('a highlighted comment is marked as chosen by the author', await t.page.getByText('Highlighted by the author').count() === 1)
check('hidden counts stay hidden (no number shown for that post)', !(await cards.nth(1).innerText()).match(/\d+ people/))
check('cards open the original post', await cards.first().getAttribute('href') === `/app/posts/${P1}`)
check('no sideways scroll (conversations, phone)', await overflow(t.page) <= 0)
await t.page.screenshot({ path: `${SHOTS}/discussions.png` }).catch(() => {})
await t.page.getByRole('searchbox', { name: 'Search conversations' }).fill('late-night')
await t.page.getByRole('searchbox', { name: 'Search conversations' }).press('Enter')
await t.page.waitForTimeout(600)
const s = t.seen.rpc.filter(r => r.fn === 'public_discussions').pop()
check('searching asks the server with the words typed', s?.args?.p_q === 'late-night', JSON.stringify(s?.args))
check('and shows only what matched', await cards.count() === 1 && await t.page.getByText('Bunny chow, always').count() === 1)
check('no page errors (conversations)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- Nothing active: an honest empty state, no invented conversations
t = await open(b, '/app/discussions', { rpc: { public_discussions: () => [] } })
await t.page.getByText('No conversations this week yet').waitFor({ timeout: 10000 }).catch(() => {})
check('a quiet week says so instead of filling the page', await t.page.getByText('No conversations this week yet').count() === 1 && await t.page.locator('.disc-card').count() === 0)
await t.ctx.close()

// ---- Discover shows the rail only when there is something to show
t = await open(b, '/app/discover', { rpc: { public_discussions: () => rows } })
await t.page.getByRole('heading', { name: 'Conversations' }).waitFor({ timeout: 12000 }).catch(() => {})
check('Discover has a Conversations rail with See all', await t.page.getByRole('heading', { name: 'Conversations' }).count() === 1 && await t.page.locator('#d-discussions').locator('xpath=..').getByRole('link', { name: 'See all' }).count() === 1)
check('no sideways scroll (Discover, phone)', await overflow(t.page) <= 0)
await t.page.locator('#d-discussions').scrollIntoViewIfNeeded().catch(() => {})
await t.page.screenshot({ path: `${SHOTS}/discover-conversations.png` }).catch(() => {})
await t.ctx.close()
t = await open(b, '/app/discover', { rpc: { public_discussions: () => [] } })
await t.page.waitForTimeout(2500)
check('with no active conversations the rail is not shown', await t.page.getByRole('heading', { name: 'Conversations' }).count() === 0)
await t.ctx.close()

await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
