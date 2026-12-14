// Browser checks for the Home innovations (migration 78) against the mocked Supabase in media-harness:
// polls, ripples, updates, following a story, time capsules and the Reaction Spectrum.
// Run: CHROMIUM_PATH=… SHOTS=… node scripts/home-check.mjs (preview on :4174 with mock env)
import { launch, open, post, ME, me } from './media-harness.mjs'

const SHOTS = process.env.SHOTS ?? '/tmp'
let failed = 0
const check = (name, ok, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${detail && !ok ? ' — ' + detail : ''}`); if (!ok) failed++ }
const shot = (page, n) => page.screenshot({ path: `${SHOTS}/${n}.png` }).catch(() => {})
const b = await launch()
const soon = h => new Date(Date.now() + h * 3600e3).toISOString()

const P1 = '0000dd01-0000-4000-8000-000000000000', P2 = '0000dd02-0000-4000-8000-000000000000', P3 = '0000dd03-0000-4000-8000-000000000000'
const poll = { kind: 'choose', question: 'Which song do I cover next?', options: ['Ballad', 'Dance track', 'Acoustic'], closes_at: soon(20), closed: false, voters: 41, ready: true }

// 1. Home: a VYBE Choose poll, a ripple, a story with updates, and reactions
{
  let voted = false
  const extras = () => ({
    [P1]: { poll: voted ? { ...poll, voters: 42, mine: 1, counts: [10, 25, 7] } : poll, allow_ripples: true, following: voted, reactions: { like: 2, inspired: 1 } },
    [P2]: { ripple_of: { id: P1, username: 'bob', display_name: 'Bob' }, allow_ripples: true, following: false },
    [P3]: { updates: 2, ripples: 1, allow_ripples: true, following: false, reactions: { like: 3 } },
  })
  const posts = [post(P1, { body: '' }), post(P2, { body: 'My take on Bob’s idea' }), post(P3, { body: 'Building a canoe, day 1' })]
  const t = await open(b, '/app', { posts, tables: { feed_prefs: [] }, rpc: {
    post_extras: () => extras(),
    post_poll_vote: a => { voted = true; return extras()[a.p_post] },
    post_chain: () => [P2],
  } })
  await t.page.getByText('Which song do I cover next?').waitFor({ timeout: 10000 }).catch(() => {})
  const pc = t.page.locator('.pollx').first()
  const txt = await pc.innerText().catch(() => '')
  check('a poll-only post shows its question and answers', /VYBE Choose/i.test(txt) && txt.includes('Dance track'), txt)
  check('no results before you vote (no herding)', !/%/.test(txt) && txt.includes('Results show after you vote'), txt)
  await pc.getByRole('button', { name: 'Dance track' }).click()
  await t.page.waitForTimeout(400)
  const call = t.seen.rpc.find(r => r.fn === 'post_poll_vote')
  check('the vote goes to the server once', call?.args?.p_post === P1 && call.args.p_option === 1, JSON.stringify(call))
  const after = await pc.innerText().catch(() => '')
  check('after voting the results show', after.includes('60%') && after.includes('42 votes'), after)
  check('answers are disabled after voting', await pc.getByRole('button', { name: /Ballad/ }).isDisabled())
  await shot(t.page, 'home-poll')

  const rip = t.page.locator('article', { hasText: 'My take on Bob' })
  await rip.locator('.postx-link').waitFor({ timeout: 4000 }).catch(() => {})
  const ripTxt = (await rip.locator('.postx-link').innerText().catch(e => String(e))).replace(/\s+/g, ' ')
  check('a ripple says what inspired it, with a link', ripTxt.includes('Inspired by Bob') && await rip.locator(`.postx-link a[href="/app/posts/${P1}"]`).count() === 1, ripTxt)

  const story = t.page.locator('article', { hasText: 'Building a canoe' })
  check('a story shows its updates and ripples', (await story.locator('.postx-story').innerText().catch(() => '')).match(/2 updates[\s\S]*1 ripple/) !== null)
  await story.getByRole('button', { name: 'Follow story' }).click()
  await t.page.waitForTimeout(300)
  const fw = (t.seen.writes ?? []).find(w => w.table === 'post_follows')
  check('following a story saves it for you', fw?.method === 'POST' && fw.body?.post_id === P3, JSON.stringify(t.seen.writes))
  await story.getByRole('button', { name: /2 updates/ }).click()
  await t.page.getByRole('dialog', { name: 'Updates to this story' }).waitFor({ timeout: 4000 }).catch(() => {})
  await t.page.locator('.postx-chain').waitFor({ timeout: 4000 }).catch(() => {})
  const sheet = await t.page.locator('.sheet', { hasText: 'Updates to this story' }).innerText().catch(() => '')
  check('the updates open in order', sheet.includes('Update 1') && sheet.includes('My take'), sheet)
  await t.page.keyboard.press('Escape'); await t.page.getByRole('dialog', { name: 'Updates to this story' }).getByRole('button', { name: /close/i }).first().click().catch(() => {})

  // Reaction Spectrum
  await story.locator('.rctx-btn').click({ button: 'right' })
  await story.getByRole('button', { name: 'All reactions' }).click()
  await t.page.getByRole('button', { name: /Inspired/ }).click()
  await t.page.waitForTimeout(300)
  const rx = t.seen.inserts.find(i => i.table === '/rest/v1/reactions')
  check('a reaction from the spectrum is saved with its kind', rx?.post_id === P3 && rx.kind === 'inspired', JSON.stringify(t.seen.inserts))
  check('the reaction summary shows the mix', (await t.page.locator('article', { hasText: 'Building a canoe' }).locator('.reactx-sum').count()) === 0 && (await t.page.locator('.pollx').first().locator('xpath=ancestor::article').locator('.reactx-sum').innerText().catch(() => '')).includes('💡'))

  // The menu offers a ripple on someone else's published post
  await story.getByRole('button', { name: 'More options' }).click()
  check('you can ripple someone else’s post', await t.page.getByRole('group', { name: 'Quick actions' }).getByRole('button', { name: /Ripple/ }).count() === 1)
  await shot(t.page, 'home-ripple-menu')
  check('no page errors (home)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 2. Your own time capsule: only you see it, with its opening date
{
  const cap = { ...post(P1, { body: 'Open me next year' }), author: ME, profiles: { ...me }, moderation_state: 'published' }
  const t = await open(b, '/app', { posts: [cap], tables: { feed_prefs: [] }, rpc: { post_extras: () => ({ [P1]: { release_at: soon(24 * 365), allow_ripples: true } }) } })
  await t.page.locator('.postx-link.capsule').waitFor({ timeout: 10000 }).catch(() => {})
  const txt = await t.page.locator('article').first().innerText().catch(() => '')
  check('a time capsule says when it opens and that only you see it', txt.includes('Time capsule') && txt.includes('Only you can see it'), txt.slice(0, 300))
  await t.page.getByRole('button', { name: 'More options' }).click()
  check('you can post an update to your own post', await t.page.getByRole('link', { name: /Post an update/ }).count() === 1)
  check('no page errors (capsule)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 3. Composer: a quiz, then a ripple, then a time capsule
{
  const t = await open(b, '/app/create', { posts: [], tables: { feed_prefs: [] } })
  await t.page.getByRole('button', { name: 'Poll' }).click()
  await t.page.getByRole('radio', { name: 'Quiz' }).click()
  await t.page.getByLabel('Poll question').fill('Capital of South Africa’s parliament?')
  await t.page.getByLabel('Answer 1', { exact: true }).fill('Pretoria')
  await t.page.getByLabel('Answer 2', { exact: true }).fill('Cape Town')
  check('a quiz needs its right answer before posting', await t.page.getByRole('button', { name: 'Post' }).isDisabled())
  await t.page.getByLabel('Answer 2 is correct').check()
  await t.page.getByRole('button', { name: 'Add answer' }).click()
  await t.page.getByLabel('Answer 3', { exact: true }).fill('Bloemfontein')
  await shot(t.page, 'home-compose-quiz')
  check('a poll on its own can be posted', !(await t.page.getByRole('button', { name: 'Post' }).isDisabled()))
  await t.page.getByRole('button', { name: 'Post' }).click()
  await t.page.waitForTimeout(1200)
  const ins = t.seen.inserts.find(i => i.poll)
  check('the poll is saved with the post', ins?.poll?.kind === 'quiz' && ins.poll.options.join('|') === 'Pretoria|Cape Town|Bloemfontein' && Boolean(ins.poll.closes_at), JSON.stringify(t.seen.inserts))
  const ans = t.seen.rpc.find(r => r.fn === 'post_poll_answer')
  check('the right answer is stored privately', ans?.args?.p_answer === 1, JSON.stringify(ans))
  check('no page errors (compose quiz)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}
{
  const t = await open(b, `/app/create?ripple=${P1}`, { posts: [post(P1, { body: 'Bob’s original idea' })], tables: { feed_prefs: [] } })
  await t.page.locator('.cp-linked').waitFor({ timeout: 8000 }).catch(() => {})
  check('a ripple says what it is in the composer', (await t.page.locator('.cp-linked').innerText().catch(() => '')).includes('Ripple of'))
  await t.page.getByLabel("What's on your mind?").fill('Here is my version')
  await t.page.getByRole('button', { name: 'Post' }).click()
  await t.page.waitForTimeout(1200)
  check('the ripple is saved with its original', t.seen.inserts.some(i => i.ripple_of === P1 && i.body === 'Here is my version'), JSON.stringify(t.seen.inserts))
  await t.ctx.close()
}
{
  const t = await open(b, '/app/create', { posts: [], tables: { feed_prefs: [] } })
  await t.page.getByRole('button', { name: 'Time capsule' }).click()
  check('a capsule hides the poll option', await t.page.getByRole('button', { name: 'Poll' }).count() === 0)
  await t.page.getByLabel("What's on your mind?").fill('Dear future me')
  await t.page.getByRole('button', { name: 'Post' }).click()
  await t.page.waitForTimeout(1200)
  const c = t.seen.inserts.find(i => i.release_at)
  check('the capsule is saved with its opening date', c && new Date(c.release_at).getTime() > Date.now() + 20 * 86400e3, JSON.stringify(t.seen.inserts))
  check('no page errors (capsule compose)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

// 4. Ideas with votes, a goal, friends' activity and a collaboration invitation (migration 80)
{
  const ideas = [
    { id: 'i1', body: 'Night Market', votes: 7, mine_voted: false, pending: false, chosen: false, author: { id: 'u2', username: 'thandi', display_name: 'Thandi', avatar_path: null } },
    { id: 'i2', body: 'Rooftop Sessions', votes: 3, mine_voted: false, pending: false, chosen: false, author: { id: 'u3', username: 'sipho', display_name: 'Sipho', avatar_path: null } },
  ]
  const ex = {
    [P1]: { ideas: { open: true, count: 2 }, goal: { metric: 'ideas', target: 10, count: 2 }, allow_ripples: true, following: false,
      friends: { people: [{ id: 'u2', username: 'thandi', display_name: 'Thandi', avatar_path: null, did: 'idea' }], total: 1 } },
    [P2]: { my_collab: 'invited', allow_ripples: true, following: false, collaborators: [{ id: 'u3', username: 'sipho', display_name: 'Sipho' }] },
  }
  const posts = [post(P1, { body: 'Name our next event?' }), post(P2, { body: 'Our trip to the coast' })]
  const t = await open(b, '/app', { posts, tables: { feed_prefs: [], comments: [], comment_reactions: [] }, rpc: { post_extras: () => ex, post_ideas: () => ideas, post_collab_respond: () => null } })
  await t.page.locator('.ideax').first().waitFor({ timeout: 10000 }).catch(() => {})
  const box = t.page.locator('.ideax').first()
  await box.getByText('Night Market').waitFor({ timeout: 5000 }).catch(() => {})
  const txt = (await box.innerText().catch(() => '')).replace(/\s+/g, ' ')
  check('a post asking for ideas lists them with their votes', txt.includes('Night Market') && txt.includes('Rooftop Sessions') && /Asking for ideas/i.test(txt), txt)
  await box.getByRole('button', { name: /Vote for Night Market/ }).click()
  await t.page.waitForTimeout(300)
  const v = (t.seen.writes ?? []).find(w => w.table === 'comment_reactions')
  check('a vote is a like on the idea', v?.body?.comment_id === 'i1', JSON.stringify(t.seen.writes))
  check('the vote shows at once', (await box.getByRole('button', { name: /Remove your vote for Night Market/ }).count()) === 1)
  await box.getByLabel('Your idea').fill('Sunset picnic')
  await box.getByRole('button', { name: 'Add' }).click()
  await t.page.waitForTimeout(300)
  const c = (t.seen.writes ?? []).find(w => w.table === 'comments')
  check('an idea is saved as a comment marked as an idea', c?.body?.is_idea === true && c.body.body === 'Sunset picnic', JSON.stringify(t.seen.writes))
  const goal = await t.page.locator('.postx-goal').first().innerText().catch(() => '')
  check('the goal shows real progress', goal.includes('2 of 10 people with ideas'), goal)
  check('friends activity says who', (await t.page.locator('.postx-friends').first().innerText().catch(() => '')).includes('Thandi added an idea'))
  const inv = t.page.locator('article', { hasText: 'Our trip to the coast' })
  check('collaborators are named on the post', (await inv.locator('.postx-link').allInnerTexts().catch(() => [])).join(' ').replace(/\s+/g, ' ').includes('With Sipho'))
  await inv.getByRole('button', { name: 'Accept' }).click()
  await t.page.waitForTimeout(300)
  const r = t.seen.rpc.find(x => x.fn === 'post_collab_respond')
  check('accepting an invitation goes to the server', r?.args?.p_accept === true && r.args.p_post === P2, JSON.stringify(r))
  await shot(t.page, 'home-ideas')
  check('no page errors (ideas)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}
// 5. Composer: ask for ideas with a goal
{
  const t = await open(b, '/app/create', { posts: [], tables: { feed_prefs: [] } })
  await t.page.getByRole('button', { name: 'Ask for ideas' }).click()
  await t.page.getByRole('button', { name: 'Goal' }).click()
  check('asking for ideas hides the time capsule', await t.page.getByRole('button', { name: 'Time capsule' }).count() === 0)
  check('an ideas goal is offered', (await t.page.getByLabel('What counts toward the goal').inputValue()) === 'ideas')
  await t.page.getByLabel('Goal number').fill('2')
  await t.page.getByLabel("What's on your mind?").fill('What should we call the new space?')
  check('a goal under 3 can’t be posted', await t.page.getByRole('button', { name: 'Post' }).isDisabled())
  await t.page.getByLabel('Goal number').fill('20')
  await t.page.getByRole('button', { name: 'Post' }).click()
  await t.page.waitForTimeout(1200)
  const i = t.seen.inserts.find(x => x.ask_ideas)
  check('the post is saved asking for ideas with its goal', i?.goal?.metric === 'ideas' && i.goal.target === 20, JSON.stringify(t.seen.inserts))
  check('no page errors (ideas compose)', t.errors.length === 0, t.errors.join(' | '))
  await t.ctx.close()
}

await b.close()
console.log(failed ? `\n${failed} check(s) failed` : '\nAll home checks passed')
process.exit(failed ? 1 : 0)
