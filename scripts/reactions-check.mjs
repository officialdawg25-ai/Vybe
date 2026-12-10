// Browser checks for contextual reactions: one reaction button whose emoji fits the post, a hold for the strip, no heart+smiley pair.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/reactions-check.mjs (preview on :4174 with mock env)
import { launch, open, post } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const b = await launch()
const P1 = '0000ac21-0000-4000-8000-000000000000', P2 = '0000ac22-0000-4000-8000-000000000000', P3 = '0000ac23-0000-4000-8000-000000000000'
const t = await open(b, '/app', { viewport: { width: 390, height: 844 }, tables: { feed_prefs: [] },
  posts: [post(P1, { body: 'Congrats to my sister on graduating today!' }), post(P2, { body: 'Rest in peace grandma, we will miss you' }), post(P3, { body: 'this is hilarious lol 😂' })] })
await t.page.getByText('graduating today').waitFor({ timeout: 10000 }).catch(() => {})
const card = txt => t.page.locator('article', { hasText: txt })
const grad = card('graduating today'), grief = card('Rest in peace'), fun = card('hilarious')

check('the old heart and smiley-plus pair is gone', await t.page.getByRole('button', { name: 'Like', exact: true }).count() === 0 && await t.page.getByRole('button', { name: 'More reactions', exact: true }).count() === 0)
check('each post has exactly one reaction button', await grad.locator('.rctx-btn').count() === 1 && await grief.locator('.rctx-btn').count() === 1)
check('a celebration leads with Congrats', (await grad.locator('.rctx-btn').getAttribute('aria-label'))?.startsWith('React Congrats'), await grad.locator('.rctx-btn').getAttribute('aria-label'))
check('a loss leads with hugs', (await grief.locator('.rctx-btn').getAttribute('aria-label'))?.startsWith('React Sending hugs'), await grief.locator('.rctx-btn').getAttribute('aria-label'))
check('a joke leads with Haha', (await fun.locator('.rctx-btn').getAttribute('aria-label'))?.startsWith('React Haha'))
await t.page.screenshot({ path: `${SHOTS}/reactions-feed.png` }).catch(() => {})

// Hold (right-click stands in for a long press) shows the strip for this post
await grief.locator('.rctx-btn').click({ button: 'right' })
const strip = grief.getByRole('group', { name: 'Reactions for this post' })
await strip.waitFor({ timeout: 3000 }).catch(() => {})
const labels = await strip.getByRole('button').evaluateAll(els => els.map(e => e.getAttribute('aria-label')))
check('holding shows reactions picked for this post', labels.length === 6 && labels[0] === 'Sending hugs' && labels.at(-1) === 'All reactions', labels.join(','))
check('a loss never offers Haha, Fire or Mind blown', !labels.some(l => ['Haha', 'Fire', 'Mind blown'].includes(l)), labels.join(','))
await grief.scrollIntoViewIfNeeded(); await t.page.screenshot({ path: `${SHOTS}/reactions-strip.png` }).catch(() => {})
await strip.getByRole('button', { name: 'Support' }).click(); await t.page.waitForTimeout(300)
const rx = t.seen.inserts.filter(i => i.table === '/rest/v1/reactions')
check('picking from the strip saves that kind for this post', rx.some(r => r.post_id === P2 && r.kind === 'support'), JSON.stringify(rx))
check('the button then shows your reaction', (await grief.locator('.rctx-btn').getAttribute('aria-label'))?.startsWith('Your reaction: Support'))

// One tap reacts with the lead
await grad.locator('.rctx-btn').click(); await t.page.waitForTimeout(300)
check('one tap reacts with the lead for that post', t.seen.inserts.some(i => i.table === '/rest/v1/reactions' && i.post_id === P1 && i.kind === 'congrats'))
check('no page errors', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()
await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll reaction checks passed')
process.exit(failed ? 1 : 0)
