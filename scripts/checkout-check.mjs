// Browser checks for plan checkout (update 96): Studio, creator and community plans use the same payment path as
// everything else VYBE sells. Run: CHROMIUM_PATH=… SHOTS=… node scripts/checkout-check.mjs (preview on :4174, mock env)
import { launch, open } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const b = await launch()
const OID = '7b1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6b', CID = '5c1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6c', PL = '6c1d2e3f-0a5d-4e6f-9b7a-1c2d3e4f5a6d'
const offer = { kind: 'community', id: PL, name: 'Regular', description: 'Back the club every month', price_cents: 5000, currency: 'ZAR', period_days: 30, benefits: ['Green room access'],
  community: { id: CID, name: 'Jazz Club' }, on_sale: true, reason: null }

// ---- An on-sale community plan: summary, provider choice, and the server prices the order
let t = await open(b, `/app/checkout/plan/community/${PL}`, {
  rpc: { plan_offer: () => offer, create_plan_order: () => ({ id: OID, status: 'pending', total_cents: 5000 }) },
  fn: { 'pay-start': () => [{ method: 'POST', action: 'https://pay.test/process', fields: { m_payment_id: OID, amount: '50.00' } }] },
})
let posted = null
await t.ctx.route('https://pay.test/**', route => { posted = route.request().postData(); return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Provider</h1>' }) })
await t.page.getByRole('heading', { name: 'Regular' }).waitFor({ timeout: 10000 }).catch(() => {})
const sum = await t.page.getByRole('group', { name: 'Order summary' }).innerText().catch(() => '')
check('the checkout says what you buy, for how long, and the total', sum.includes('Regular · 30 days') && /R\s?50[.,]00/.test(sum), sum)
check('it says nothing renews by itself', await t.page.getByText(/Nothing renews by itself/).count() === 1)
check('both payment providers are offered', await t.page.getByRole('radiogroup', { name: 'Payment method' }).getByRole('radio').count() === 2)
check('no sideways scroll (checkout, phone)', await overflow(t.page) <= 0)
await t.page.screenshot({ path: `${SHOTS}/checkout-plan.png` }).catch(() => {})
await t.page.getByRole('radio').nth(1).check()
await t.page.locator('.pcs input').first().check()
await t.page.getByRole('button', { name: /^Pay / }).click()
await t.page.waitForTimeout(800)
const co = t.seen.rpc.find(r => r.fn === 'create_plan_order')
check('paying sends only the plan, the provider and an idempotency key (the server prices it)', co?.args?.p_kind === 'community' && co.args.p_plan === PL && co.args.p_provider === 'ozow' && typeof co.args.p_idem === 'string' && !Object.keys(co.args).some(k => /amount|price|total/.test(k)), JSON.stringify(co?.args))
check('then pay-start is asked for a signed checkout for that order', (t.seen.fn ?? []).some(f => f.name === 'pay-start' && f.body?.order_id === OID))
check('and the browser is handed to the provider with a form post', Boolean(posted && posted.includes(OID)), String(posted))
check('no page errors (checkout)', t.errors.length === 0, t.errors.join(' | '))
await t.ctx.close()

// ---- A plan that is not on sale cannot be paid for
t = await open(b, `/app/checkout/plan/studio/studio_plus`, { rpc: { plan_offer: () => ({ ...offer, kind: 'studio', id: 'studio_plus', name: 'Plus', community: undefined, benefits: [], on_sale: false, reason: 'This plan isn’t on sale yet.' }) } })
await t.page.getByRole('heading', { name: 'Plus' }).waitFor({ timeout: 10000 }).catch(() => {})
check('a plan that is not on sale says so and has no pay button', await t.page.getByText('This plan isn’t on sale yet.').count() === 1 && await t.page.getByRole('button', { name: /^Pay/ }).count() === 0)
await t.ctx.close()

// ---- Coming back from the provider: what the server recorded, not what the link says
const row = s => [{ id: OID, plan_kind: 'community', plan_id: null, community_plan_id: PL, period_days: 30, total_cents: 5000, provider: 'payfast', status: s, created_at: new Date().toISOString(), paid_at: null }]
t = await open(b, `/app/checkout/${OID}`, { tables: { plan_orders: row('paid') } })
await t.page.getByText(/Paid\. Your community plan is active/).waitFor({ timeout: 10000 }).catch(() => {})
check('a paid order says the plan is active', await t.page.getByText(/Paid\. Your community plan is active/).count() === 1)
await t.page.screenshot({ path: `${SHOTS}/checkout-paid.png` }).catch(() => {})
await t.ctx.close()
t = await open(b, `/app/checkout/${OID}?cancelled=1`, { tables: { plan_orders: row('pending') } })
await t.page.getByText(/Payment cancelled/).waitFor({ timeout: 10000 }).catch(() => {})
check('a cancelled payment says you have not been charged', await t.page.getByText(/Payment cancelled\. You haven’t been charged/).count() === 1)
await t.ctx.close()
t = await open(b, `/app/checkout/${OID}`, { tables: { plan_orders: row('pending') } })
await t.page.getByText(/Confirming your payment/).waitFor({ timeout: 10000 }).catch(() => {})
check('a pending order waits for the provider’s confirmation instead of claiming success', await t.page.getByText(/Confirming your payment/).count() === 1 && await t.page.getByText(/^Paid/).count() === 0)
await t.ctx.close()

await b.close()
console.log(failed ? `${failed} checkout checks failed` : 'All checkout checks passed')
process.exit(failed ? 1 : 0)
