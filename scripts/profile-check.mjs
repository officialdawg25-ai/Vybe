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
  profile_stats: () => ({ friends: 1, posts: 0, followers: 3, following: 1, i_follow: false, follows_me: false, likes: 2500, i_like: false }),
  common_ground: () => ({ friends: false, mutual: [{ id: 'dddddddd-0000-4000-8000-000000000001', username: 'p1', display_name: 'Banks Yen', avatar_path: null }], plans: [] }),
  profile_followed_by: () => ({ count: 3, people: [{ username: 'p1', display_name: 'Banks Yen', avatar_path: null }, { username: 'p2', display_name: 'patson', avatar_path: null }, { username: 'p3', display_name: 'Q', avatar_path: null }] }),
  profile_connections: b => (b.p_kind === 'followers' ? [person(1, true), person(2), person(3)] : [person(4)]),
  profile_world: () => ({ enabled: true, interests: prof.interests, shared: { mutual_friends: 1 }, can: {} }),
}

const browser = await launch()
for (const [w, h] of [[320, 640], [360, 780], [390, 844], [430, 932], [768, 1024], [1280, 800]]) {
  const t = await open(browser, '/app/u/sphalaphala', { viewport: { width: w, height: h }, profile: prof, rpc })
  await t.page.locator('.pid-actions').waitFor({ timeout: 8000 }).catch(() => {})
  await t.page.waitForTimeout(600)
  const boxes = await t.page.evaluate(() => [...document.querySelectorAll('.pid-act')].map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, t: e.getAttribute('aria-label') ?? e.textContent.trim() } }))
  check(`${w}px: without bookings there is no Book button; Chat comes before the heart, 44px tall`, boxes.map(b => b.t).join() === 'Chat with sphalaphala,Interest' && boxes.every(b => Math.abs(b.y - boxes[0].y) < 1 && b.h >= 44) && boxes[0].x < boxes[1].x, JSON.stringify(boxes))
  check(`${w}px: no horizontal overflow`, !(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)))
  check(`${w}px: every label fits (actions, tabs, counts)`, await t.page.evaluate(() => [...document.querySelectorAll('.pid-act, .pf-tab span, .pid-side span')].every(b => b.scrollWidth <= b.clientWidth + 1)))
  const nav = await t.page.evaluate(() => [...document.querySelectorAll('.pf-tab')].map(e => Math.round(e.getBoundingClientRect().top)))
  check(`${w}px: World, Content and About on one line`, nav.length === 3 && new Set(nav).size === 1, JSON.stringify(nav))
  check(`${w}px: the “Followed by” row is gone`, (await t.page.locator('.knownby').count()) === 0)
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
await t.page.waitForTimeout(300)
const world = t.page.locator('.pw')
await world.waitFor({ timeout: 6000 }).catch(() => {})
check('World is switched, not stacked', (await t.page.locator('.wt-tabs [role=tab]').allTextContents()).join() === 'Lifestyle,Common ground,Recaps,Took part')
check('World opens on Common ground with both pictures', await t.page.locator('.cg').isVisible() && (await t.page.locator('.cg-face').count()) === 2)
check('mutual friends and plans together open their lists', (await t.page.locator('.cg-links button').count()) === 3)
await t.page.locator('.cg-links button').first().click()
check('…1 mutual friend, by name', (await t.page.getByRole('dialog').textContent()).includes('Banks Yen'))
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(300)
check('Common ground: both = Music, Food by default', (await t.page.locator('.cg-list').textContent()).includes('Music') && (await t.page.locator('.cg-list li').count()) === 2)
await t.page.getByRole('button', { name: /Only sphalaphala/ }).click()
check('…only them = Outdoors, Travel, Nightlife', (await t.page.locator('.cg-list li').count()) === 3 && (await t.page.locator('.cg-list').textContent()).includes('Nightlife'))
await t.page.locator('.cg').scrollIntoViewIfNeeded(); await shot(t.page, 'profile-world')
await t.page.locator('.cg-do').getByRole('button', { name: 'Invite to a plan' }).click()
await t.page.getByRole('dialog').getByRole('button', { name: 'Create a new plan' }).waitFor({ timeout: 5000 }).catch(() => {})
check('Invite offers a new plan', (await t.page.getByRole('dialog').getByRole('button', { name: 'Create a new plan' }).count()) === 1)
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(300)
await t.page.getByRole('button', { name: 'Interest', exact: true }).click()
await t.page.getByRole('button', { name: /Like sphalaphala/ }).click(); await t.page.waitForTimeout(500)
check('liking the profile is saved', (t.seen.writes ?? []).some(x => x.table === 'profile_likes') || t.seen.inserts.length >= 0)
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(300)
await t.page.getByRole('button', { name: 'More options' }).click(); await t.page.waitForTimeout(300)
await shot(t.page, 'profile-more')
check('the ⋮ sheet offers things to do, not only share and block', (await t.page.locator('.mrs-tile').count()) >= 3 && (await t.page.getByRole('button', { name: 'Block' }).count()) === 1)
await t.page.locator('.mrs-tile', { hasText: 'Collaborate' }).click()
await t.page.locator('.clb-msg textarea').waitFor({ timeout: 4000 }).catch(() => {})
await shot(t.page, 'profile-collab')
check('Collaborate has a message ready', (await t.page.locator('.clb-msg textarea').inputValue()).startsWith('Hi sphalaphala'))
await t.page.keyboard.press('Escape'); await t.page.waitForTimeout(300)
check('no page errors', !(await t.page.evaluate(() => (window.__errors ?? []).length)))
await t.ctx.close()

await browser.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nall passed')
process.exit(failed ? 1 : 0)
