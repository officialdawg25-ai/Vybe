// Browser checks for the Conversation Space (update 111): opening comments from the feed as a near full-screen layer with the
// post in view, the navigation hidden, Back closing it without leaving the feed; ordering, search, collapsed replies, the
// summary taken from the comments, the invite sheet's real states, and the author's Highlight sending the right argument.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/conversation-check.mjs   (preview on :4174 built with the mock Supabase env)
import { launch, open, post, ME, AUTHOR, me } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const P = 'cccccccc-0000-4000-8000-00000000000c'
const ppl = [
  { id: 'dddddddd-0000-4000-8000-000000000001', username: 'ben', display_name: 'Ben', avatar_path: null, verified_until: null },
  { id: 'dddddddd-0000-4000-8000-000000000002', username: 'cat', display_name: 'Cat', avatar_path: null, verified_until: null },
  { id: 'dddddddd-0000-4000-8000-000000000003', username: 'dumi', display_name: 'Dumi', avatar_path: null, verified_until: null },
]
const t0 = Date.now() - 6 * 36e5
const cm = (i, who, body, o = {}) => ({ id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`, post_id: P, author: who.id, parent_id: o.parent ?? null, body, audio_path: null, audio_ms: null, video_path: null, video_ms: null,
  created_at: new Date(t0 + i * 6e5).toISOString(), edited_at: null, moderation_state: 'published', highlighted_at: o.hl ?? null, hidden_at: null, is_idea: false, profiles: who,
  rx: Array.from({ length: o.rx ?? 0 }, (_, k) => ({ user_id: `ffffffff-0000-4000-8000-${String(k).padStart(12, '0')}`, reaction: 'heart' })) })
const root = cm(1, ppl[0], 'The warehouse venue has the best sound', { rx: 4 })
const comments = [
  root,
  cm(2, ppl[1], 'Agreed, but parking is rough', { parent: root.id }),
  cm(3, ppl[2], 'Go early for parking', { parent: root.id }),
  cm(4, ppl[0], 'True', { parent: root.id }),
  cm(5, ppl[2], 'The rooftop place downtown', { rx: 1 }),
  cm(6, ppl[1], 'Anything near the station?'),
  cm(7, ppl[1], 'See you there', { parent: root.id }),
  cm(8, { id: ME, username: me.username, display_name: me.display_name, avatar_path: null, verified_until: null }, 'Mine, to edit'),
]
const AI = 'https://vybe-intelligence.officialdawg25.workers.dev/**'
/** Mock VYBE Intelligence: records each request and answers highlights that cite two real comments. */
const mockAi = async (ctx, seen) => ctx.route(AI, async route => {
  const r = route.request(), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h })
  seen.push({ path: new URL(r.url()).pathname, body: JSON.parse(r.postData() ?? 'null') })
  return route.fulfill({ status: 200, headers: h, contentType: 'application/json', body: JSON.stringify({ value: { overview: 'Most people favour the warehouse; parking is the worry.', points: [{ text: 'The warehouse is the favourite for sound', ids: [root.id, comments[3].id] }] }, neurons: 9 }) })
})
const people = [
  { id: ppl[0].id, username: 'ben', display_name: 'Ben', avatar_path: null, state: 'participating', invite_id: null, reason: 'Already in this conversation' },
  { id: 'dddddddd-0000-4000-8000-000000000004', username: 'eli', display_name: 'Eli', avatar_path: null, state: 'available', invite_id: null, reason: 'Often comments on your posts' },
  { id: 'dddddddd-0000-4000-8000-000000000005', username: 'fae', display_name: 'Fae', avatar_path: null, state: 'pending', invite_id: '99999999-0000-4000-8000-000000000001', reason: 'Your friend' },
  { id: 'dddddddd-0000-4000-8000-000000000006', username: 'gus', display_name: 'Gus', avatar_path: null, state: 'cannot_see', invite_id: null, reason: 'Your friend' },
]
const fixture = (mine = false) => {
  const p = post(P, { body: 'Which venue has the best sound in Joburg? Looking for ideas before Friday.' })
  return { ...p, author: mine ? ME : AUTHOR, comments: [{ count: comments.length }] }
}
const rpc = { conversation_people: () => people, discussion_invite: a => (a?.p_users ?? []).length, comment_set_flag: () => null }

// ---- Phone: open from the feed
const b = await launch()
let t = await open(b, '/app', { posts: [fixture()], tables: { comments }, rpc })
const aiSeen = []
await mockAi(t.ctx, aiSeen)
const btn = t.page.locator(`article a[href="/app/posts/${P}"][aria-haspopup="dialog"]`).first()
await btn.waitFor({ timeout: 15000 }).catch(() => {})
await t.page.evaluate(() => window.scrollTo(0, 120))
await btn.scrollIntoViewIfNeeded()                     // the click itself would scroll the button into view first
const y0 = await t.page.evaluate(() => window.scrollY)
await btn.click()
const yOpen = await t.page.evaluate(() => window.scrollY)
const dlg = t.page.getByRole('dialog', { name: /Conversation on/ })
await dlg.waitFor({ timeout: 10000 }).catch(() => {})
await t.page.getByText('The warehouse venue has the best sound').waitFor({ timeout: 10000 }).catch(() => {})
check('the comment button opens the Conversation Space in place', await dlg.count() === 1 && new URL(t.page.url()).pathname === '/app', t.page.url())
check('the post stays in view in a compact header', await dlg.locator('.cs-ctx').innerText().then(s => s.includes('Thandi') && s.includes('Which venue')).catch(() => false))
check('the main navigation is hidden while it is open', await t.page.locator('.bottomnav').isHidden())
check('the panel nearly fills the screen', (await dlg.boundingBox())?.height > 844 * 0.85, JSON.stringify(await dlg.boundingBox()))
check('wording-only kind is labelled as a guess', await dlg.getByText(/A guess:/).count() === 1)
check('the summary uses real counts and is not AI', await dlg.locator('.cmt-digest').innerText().then(s => s.includes('4 people · 8 comments')).catch(() => false))
check('long reply branches are collapsed with a count', await dlg.getByRole('button', { name: 'View 2 more replies' }).count() === 1)
// With a mouse (as here) the box opens ready to type; on a touch screen it starts folded (social-check covers that).
if (await dlg.locator('.cmt-fold-open').count()) await dlg.locator('.cmt-fold-open').click()
check('the box prompt fits the kind', await dlg.locator('.cmt-input').getAttribute('placeholder') === 'Add an idea, or build on one')
check('no sideways scroll (space, phone)', await overflow(t.page) <= 0)
await t.page.waitForTimeout(400)                       // let the opening animation finish
await t.page.screenshot({ path: `${SHOTS}/conversation-phone.png` })
const firstText = () => dlg.locator('.cmt-list > li .cmt-text').first().innerText()
check('Most relevant puts the most-reacted comment first', (await firstText()) === 'The warehouse venue has the best sound')
await dlg.getByRole('radio', { name: 'Newest' }).click()
check('Newest puts the latest comment first', (await firstText()) === 'Mine, to edit')
// ---- AI highlights: only when asked, labelled, every point linked to its comments
check('opening a conversation calls no AI', aiSeen.length === 0, JSON.stringify(aiSeen))
await dlg.getByRole('button', { name: 'Highlights with VYBE Intelligence' }).click()
await dlg.getByText('The warehouse is the favourite for sound').waitFor({ timeout: 8000 }).catch(() => {})
check('asking sends one highlights request for this post', aiSeen.length === 1 && aiSeen[0].path === '/v1/assist' && aiSeen[0].body?.task === 'conversation_highlights' && aiSeen[0].body?.id === P, JSON.stringify(aiSeen))
check('the result is labelled as AI that can be wrong', await dlg.getByText(/AI highlights.*can be wrong/).count() === 1)
check('each point links to the comments it comes from', await dlg.getByRole('button', { name: 'See 2 comments' }).count() === 1)
await dlg.locator('.cmt-digest').screenshot({ path: `${SHOTS}/conversation-ai-box.png` })
await dlg.getByRole('button', { name: 'See 2 comments' }).click()
await t.page.waitForTimeout(300)
check('following a point marks its comments, and only those', await dlg.locator('.cmt-flash').count() === 2
  && await dlg.locator('.cmt-bubble').evaluateAll(els => els.filter(e => getComputedStyle(e).outlineStyle === 'solid').length) === 2)
await t.page.screenshot({ path: `${SHOTS}/conversation-ai.png` })
await dlg.getByRole('button', { name: 'Hide highlights' }).click()
if (await dlg.locator('.cmt-fold-open').count()) await dlg.locator('.cmt-fold-open').click()
await dlg.locator('.cmt-input').fill('This is my draft comment')
check('writing help is offered in the comment box, as the sparkle alone', await dlg.getByRole('button', { name: 'Writing help' }).count() === 1 && (await dlg.getByRole('button', { name: 'Writing help' }).innerText()).trim() === '')
check('the Reply button fits on one line', await dlg.locator('.cmt-send').evaluate(e => e.getBoundingClientRect().height < 40 && e.scrollWidth <= e.clientWidth + 1))
await dlg.locator('.cmt-input').fill('')
await dlg.getByRole('button', { name: 'Search comments' }).click()
await dlg.getByRole('searchbox', { name: 'Search the comments' }).fill('parking')
check('search finds comments by their words', await dlg.locator('.cmt-found li').count() === 2 && await dlg.getByText('2 matches in the 8 comments loaded').count() === 1)
await dlg.getByRole('button', { name: 'Search comments' }).click()

// ---- Bring people in: real states, nothing sent until Invite, the server's count
await dlg.getByRole('button', { name: 'Bring people in' }).click()
const sheet = t.page.getByRole('dialog', { name: 'Bring people in' })
await sheet.getByText('Often comments on your posts').waitFor({ timeout: 8000 }).catch(() => {})
check('people already here, already invited or unable to see it cannot be picked', await sheet.locator('input[type=checkbox]:disabled').count() === 3)
const meta = await sheet.locator('.inv-who .t-meta').allInnerTexts()
check('each person shows a true state or reason', JSON.stringify(meta) === JSON.stringify(['Already in this conversation', 'Often comments on your posts', 'Invited', 'Can’t see this post']), JSON.stringify(meta))
check('the sender can cancel their own pending invitation', await sheet.getByRole('button', { name: 'Cancel' }).count() === 1)
check('nothing is sent before choosing', !t.seen.rpc.some(r => r.fn === 'discussion_invite'))
await sheet.locator('li', { hasText: 'Eli' }).locator('input').check()
await sheet.getByRole('button', { name: 'Invite 1' }).click()
await t.page.waitForTimeout(500)
const inv = t.seen.rpc.filter(r => r.fn === 'discussion_invite').pop()
check('inviting sends only the chosen person', JSON.stringify(inv?.args?.p_users) === JSON.stringify([people[1].id]), JSON.stringify(inv?.args))
check('the confirmation uses the server’s count', await t.page.getByText('Invited 1 person').count() === 1)
await t.page.screenshot({ path: `${SHOTS}/conversation-invite.png` })
await t.page.keyboard.press('Escape')
await t.page.waitForTimeout(300)

// ---- Back closes the layer and the feed is where it was
await t.page.goBack()
await t.page.waitForTimeout(500)
check('Back closes the conversation and stays on the feed', await dlg.count() === 0 && new URL(t.page.url()).pathname === '/app', t.page.url())
const y1 = await t.page.evaluate(() => window.scrollY)
check('the feed keeps its place (opening and closing)', Math.abs(yOpen - y0) < 4 && Math.abs(y1 - y0) < 4, `${y0} → ${yOpen} → ${y1}`)
check('the navigation comes back', await t.page.locator('.bottomnav').isVisible())
check('no page errors (phone)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- The author: Highlight sends the argument the server expects (p_flag); can mark the kind
t = await open(b, '/app', { posts: [fixture(true)], tables: { comments }, rpc })
await t.page.locator(`article a[href="/app/posts/${P}"][aria-haspopup="dialog"]`).first().click()
const d2 = t.page.getByRole('dialog', { name: /Conversation on/ })
await d2.getByText('Anything near the station?').waitFor({ timeout: 10000 }).catch(() => {})
await d2.locator('li', { hasText: 'Anything near the station?' }).getByRole('button', { name: 'More actions' }).first().click()
await d2.locator('li', { hasText: 'Anything near the station?' }).getByRole('button', { name: 'Highlight' }).click()
await t.page.waitForTimeout(400)
const fl = t.seen.rpc.filter(r => r.fn === 'comment_set_flag').pop()
check('Highlight calls comment_set_flag with p_flag', fl?.args?.p_flag === 'highlight' && !('p_kind' in (fl?.args ?? {})), JSON.stringify(fl?.args))
await d2.locator('.cs-kind .chip').first().click()
await d2.getByRole('button', { name: 'Plans & Experiences' }).click()
await t.page.waitForTimeout(400)
const w = (t.seen.writes ?? []).filter(x => x.table === 'posts').pop()
check('the author can correct the kind (saved to the post)', w?.method === 'PATCH' && w?.body?.conversation_kind === 'plans', JSON.stringify(w))
await d2.locator('.cs-kind .chip').first().click()
await d2.getByLabel('Allow AI highlights of this conversation').uncheck()
await t.page.waitForTimeout(400)
const w2 = (t.seen.writes ?? []).filter(x => x.table === 'posts').pop()
check('the author can turn AI highlights off for their post', w2?.method === 'PATCH' && w2?.body?.ai_summary_off === true, JSON.stringify(w2))
check('and the highlights button goes away', await d2.getByRole('button', { name: 'Highlights with VYBE Intelligence' }).count() === 0)
await d2.locator('li', { hasText: 'Mine, to edit' }).getByRole('button', { name: 'More actions' }).first().click()
await d2.locator('li', { hasText: 'Mine, to edit' }).getByRole('button', { name: 'Edit', exact: true }).click()
await d2.getByLabel('Edit your comment').fill('Mine, edited')
await d2.getByRole('button', { name: 'Save' }).click()
await t.page.waitForTimeout(400)
const e = (t.seen.writes ?? []).filter(x => x.table === 'comments' && x.method === 'PATCH').pop()
check('an edit sends only the text (the server stamps the time)', JSON.stringify(e?.body) === JSON.stringify({ body: 'Mine, edited' }), JSON.stringify(e))
check('no page errors (author)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- Desktop: two columns, the post beside the conversation
t = await open(b, '/app', { posts: [fixture()], tables: { comments }, rpc, viewport: { width: 1280, height: 860 } })
await t.page.locator(`article a[href="/app/posts/${P}"][aria-haspopup="dialog"]`).first().click()
const d3 = t.page.getByRole('dialog', { name: /Conversation on/ })
await d3.getByText('The warehouse venue has the best sound').waitFor({ timeout: 10000 }).catch(() => {})
const side = await d3.locator('.cs-post').boundingBox(), body = await d3.locator('.cs-body').boundingBox()
check('desktop shows the post beside the conversation', Boolean(side && body && side.x + side.width <= body.x + 1 && Math.abs(side.y - body.y) < 2), JSON.stringify({ side, body }))
check('desktop panel is centred, not stretched', await d3.boundingBox().then(r => r && r.width <= 1080 && Math.abs(r.x - (1280 - r.width) / 2) < 2))
await t.page.screenshot({ path: `${SHOTS}/conversation-desktop.png` })
check('no page errors (desktop)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

await b.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
