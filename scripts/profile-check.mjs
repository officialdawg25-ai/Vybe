// Profile identity (components/profile/Orbit) against a MOCKED backend: the vibe signature, "followed by", the connect dock,
// the orbit counts that open the real followers / following in place, and Common ground on the World tab. Fits every width.
import { launch, open, me } from './media-harness.mjs'

let failed = 0
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !extra ? '' : ` — ${extra}`}`); if (!ok) failed++ }
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }) : null)

me.interests = ['Music', 'Food', 'Art']
const ID = 'cccccccc-0000-4000-8000-000000000003'
const prof = { id: ID, username: 'sphalaphala', display_name: 'sphalaphala', bio: '', avatar_path: null, location: null, interests: ['Music', 'Food', 'Outdoors', 'Travel', 'Nightlife'], dm_policy: 'everyone', cover_path: null, verified_until: null, follow_policy: 'everyone' }
const person = (n, follow = false) => ({ id: `dddddddd-0000-4000-8000-00000000000${n}`, username: `p${n}`, display_name: ['Banks Yen', 'patson', 'Q', 'Lerato'][n - 1], avatar_path: null, verified_until: null, i_follow: follow })
const rpc = {
  profile_stats: () => ({ friends: 1, posts: 0, followers: 3, following: 1, i_follow: false, follows_me: false }),
  profile_followed_by: () => ({ count: 3, people: [{ username: 'p1', display_name: 'Banks Yen', avatar_path: null }, { username: 'p2', display_name: 'patson', avatar_path: null }, { username: 'p3', display_name: 'Q', avatar_path: null }] }),
  profile_connections: b => (b.p_kind === 'followers' ? [person(1, true), person(2), person(3)] : [person(4)]),
  profile_world: () => ({ enabled: true, interests: prof.interests, shared: { mutual_friends: 1 }, can: {} }),
}

const browser = await launch()
for (const [w, h] of [[320, 640], [360, 780], [390, 844], [430, 932], [768, 1024], [1280, 800]]) {
  const t = await open(browser, '/app/u/sphalaphala', { viewport: { width: w, height: h }, profile: prof, rpc })
  await t.page.locator('.pid-actions').waitFor({ timeout: 8000 }).catch(() => {})
  await t.page.waitForTimeout(600)
  const boxes = await t.page.evaluate(() => [...document.querySelectorAll('.pid-act')].map(e => { const r = e.getBoundingClientRect(), g = e.closest('.pid-actions').getBoundingClientRect(); return { x: r.x, y: r.y, h: r.height, right: r.right, t: e.textContent.trim(), gl: g.x, gr: g.right } }))
  check(`${w}px: without bookings there is no Book button; Interest and Chat sit on the right, 44px tall`, boxes.map(b => b.t).join() === 'Interest,Chat' && boxes.every(b => Math.abs(b.y - boxes[0].y) < 1 && b.h >= 44) && Math.abs(boxes[1].right - boxes[1].gr) < 1 && boxes[0].x - boxes[0].gl > 20, JSON.stringify(boxes))
  check(`${w}px: no horizontal overflow`, !(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)))
  check(`${w}px: every label fits (actions, tabs, counts)`, await t.page.evaluate(() => [...document.querySelectorAll('.pid-act, .pf-tab span, .pid-side span')].every(b => b.scrollWidth <= b.clientWidth + 1)))
  const nav = await t.page.evaluate(() => [...document.querySelectorAll('.pf-tab')].map(e => Math.round(e.getBoundingClientRect().top)))
  check(`${w}px: World, Content and About on one line`, nav.length === 3 && new Set(nav).size === 1, JSON.stringify(nav))
  const kb = await t.page.evaluate(() => { const s = document.querySelector('.knownby-stack')?.getBoundingClientRect(), x = document.querySelector('.knownby-t')?.getBoundingClientRect(); return s && x ? s.right <= x.left : false })
  check(`${w}px: “followed by” avatars never sit on the text`, kb)
  if (w === 390) await shot(t.page, 'profile-390')
  if (w === 320) await shot(t.page, 'profile-320')
  await t.ctx.close()
}

const t = await open(browser, '/app/u/sphalaphala', { profile: prof, rpc })
await t.page.locator('.pid-actions').waitFor({ timeout: 8000 })
check('the handle line and interest chips are gone from the header', (await t.page.locator('.pf-handle, .pid-into').count()) === 0)
const where = () => new URL(t.page.url()).search
await t.page.getByRole('tab', { name: 'Content' }).click()
check('Content opens on Posts with Shots and Tagged beside it', where() === '?tab=posts' && (await t.page.locator('.pid-seg button').allTextContents()).map(x => x.split(' ')[0]).join() === 'Posts,Shots,Tagged')
await t.page.locator('.pid-seg').getByRole('button', { name: 'Tagged' }).click()
check('the switch moves to Tagged and stays in Content', where() === '?tab=tagged' && (await t.page.getByRole('tab', { name: 'Content' }).getAttribute('aria-selected')) === 'true')
await t.page.getByRole('tab', { name: 'About' }).click()
check('About carries the username; no Work without a creator page', (await t.page.locator('.pid-facts').textContent()).includes('@sphalaphala') && (await t.page.locator('.pid-seg').count()) === 0)
await t.page.getByRole('tab', { name: 'World' }).click()
await t.page.getByRole('button', { name: /3 followers/ }).click()
await t.page.locator('.conn-row').first().waitFor({ timeout: 5000 }).catch(() => {})
check('tapping 3 followers shows exactly those 3 people', (await t.page.locator('.conn-row').count()) === 3 && (await t.page.getByRole('dialog').textContent()).includes('Banks Yen'))
await shot(t.page, 'profile-followers')
await t.page.getByRole('dialog').getByRole('button', { name: 'Following', exact: true }).click(); await t.page.waitForTimeout(500)
check('the switch moves to Following', (await t.page.locator('.conn-row').count()) === 1 && (await t.page.getByRole('dialog').textContent()).includes('Lerato'))
await t.page.keyboard.press('Escape')
await t.page.locator('.knownby').click(); await t.page.waitForTimeout(400)
check('“Followed by …” opens the people you know', (await t.page.locator('.pid-people li').count()) === 3)
await t.page.locator('.pid-people a').first().click(); await t.page.waitForURL(/\/app\/u\/p1/, { timeout: 4000 }).catch(() => {})
check('a person there opens their profile', new URL(t.page.url()).pathname === '/app/u/p1' && (await t.page.locator('.sheet').count()) === 0)
await t.page.goto(t.page.url().replace('/app/u/p1', '/app/u/sphalaphala'))
const world = t.page.locator('.pw')
await world.waitFor({ timeout: 6000 }).catch(() => {})
check('World no longer repeats “Into”', await t.page.locator('#pw-int').count() === 0)
check('World opens on Common ground with the real shared facts', await t.page.locator('.cg').isVisible() && (await t.page.locator('.cg-facts').textContent()).includes('1 mutual friend'))
check('Common ground: both = Music, Food by default', (await t.page.locator('.cg-list').textContent()).includes('Music') && (await t.page.locator('.cg-list li').count()) === 2)
await t.page.getByRole('tab', { name: /Only sphalaphala/ }).click()
check('…only them = Outdoors, Travel, Nightlife', (await t.page.locator('.cg-list li').count()) === 3 && (await t.page.locator('.cg-list').textContent()).includes('Nightlife'))
check('Plan something is right there', await t.page.locator('.cg-do').getByText('Plan something').isVisible())
await t.page.locator('.cg').scrollIntoViewIfNeeded(); await shot(t.page, 'profile-world')
check('no page errors', !(await t.page.evaluate(() => (window.__errors ?? []).length)))
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
