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
  await t.page.locator('.cdock').waitFor({ timeout: 8000 }).catch(() => {})
  await t.page.waitForTimeout(600)
  const boxes = await t.page.evaluate(() => [...document.querySelectorAll('.cdock .btn, .cdock-sat')].map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, t: e.textContent.trim() } }))
  const overlap = boxes.some((a, i) => boxes.some((b, j) => j > i && a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1))
  check(`${w}px: follow, add friend, chat and share are all there and never overlap`, boxes.length >= 4 && !overlap, JSON.stringify(boxes))
  check(`${w}px: no horizontal overflow`, !(await t.page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)))
  check(`${w}px: every button label fits inside its button`, await t.page.evaluate(() => [...document.querySelectorAll('.cdock .btn')].every(b => b.scrollWidth <= b.clientWidth + 1)))
  const kb = await t.page.evaluate(() => { const s = document.querySelector('.knownby-stack')?.getBoundingClientRect(), x = document.querySelector('.knownby-t')?.getBoundingClientRect(); return s && x ? s.right <= x.left : false })
  check(`${w}px: “followed by” avatars never sit on the text`, kb)
  if (w === 390) await shot(t.page, 'profile-390')
  if (w === 320) await shot(t.page, 'profile-320')
  await t.ctx.close()
}

const t = await open(browser, '/app/u/sphalaphala', { profile: prof, rpc })
await t.page.locator('.vsig').waitFor({ timeout: 8000 })
check('interests show once in the header, as the signature, with shared ones marked', await t.page.locator('.vsig-tok').count() === 5 && await t.page.locator('.vsig-tok.you').count() === 2 && (await t.page.locator('.vsig-note').textContent()) === 'You share 2 of 5')
await t.page.getByRole('button', { name: /3 followers/ }).click()
await t.page.locator('.orbit-person').first().waitFor({ timeout: 5000 }).catch(() => {})
check('tapping 3 followers shows exactly those 3 people in place', await t.page.locator('.orbit-person').count() === 3 && (await t.page.locator('.orbit-tray').textContent()).includes('Banks Yen'))
const clip = await t.page.evaluate(() => { const ul = document.querySelector('.orbit-people')?.getBoundingClientRect(), av = document.querySelector('.orbit-person .avatar')?.getBoundingClientRect(); return ul && av ? Math.round(av.top - 4 - ul.top) : null })
check('the people’s rings are not cut off at the top of the tray', clip !== null && clip >= 0, String(clip))
await shot(t.page, 'profile-followers')
await t.page.getByRole('button', { name: /1 following/ }).click()
await t.page.waitForTimeout(400)
await t.page.waitForTimeout(0)
check('tapping 1 following shows that 1 person', await t.page.locator('.orbit-person').count() === 1 && (await t.page.locator('.orbit-tray').textContent()).includes('Lerato'))
await t.page.locator('.orbit-person').first().click()
await t.page.waitForURL(/\/app\/u\/p4/, { timeout: 4000 }).catch(() => {})
check('a person in the tray opens their profile', new URL(t.page.url()).pathname === '/app/u/p4')
await t.page.goto(t.page.url().replace('/app/u/p4', '/app/u/sphalaphala')); await t.page.locator('.knownby').waitFor({ timeout: 8000 })
await t.page.locator('.knownby').click(); await t.page.waitForTimeout(400)
check('“Followed by …” opens the followers', await t.page.locator('.orbit-person').count() === 3)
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
