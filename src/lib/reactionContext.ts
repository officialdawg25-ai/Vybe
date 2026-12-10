import type { ReactionKind } from './postExtras'

/**
 * Which reactions a post offers, and which one a single tap gives: worked out from what the post IS (a song, a photo, a
 * video, a poll, a request for ideas, a goal, an opportunity, a challenge entry) and what it SAYS (a celebration, a hard
 * day, a joke, a question). Runs on the device, from the post alone: no AI call and nothing sent anywhere.
 * A post about loss never offers laughing or fire. Any reaction stays available under "More".
 */
export interface ReactionContextInput {
  body?: string | null
  media?: ('image' | 'video')[]
  song?: boolean; reel?: boolean
  poll?: boolean; ideas?: boolean; goal?: boolean
  opportunity?: boolean; event?: boolean; challenge?: boolean
}
export interface ReactionContext { lead: ReactionKind; offer: ReactionKind[]; mood: Mood }
export type Mood = 'grief' | 'celebration' | 'funny' | 'question' | 'scenic' | 'none'

const GRIEF = /\b(rip|rest in (peace|power)|passed away|passed on|funeral|condolences|grief|grieving|mourning|lost my|miss (you|him|her|them) so|hospital|diagnosed|so sad|heartbroken|hard (day|time|week)|lala ngoxolo|robala ka khutso)\b|💔|🕊|😢|😭/i
const CELEBRATE = /\b(congrat\w*|graduat\w*|birthday|bday|anniversary|engaged|got married|wedding|promot\w*|new job|we won|i won|won the|champions?|milestone|achiev\w*|finally (did|got|passed|made)|passed (my|the)|launch(ed|ing)?|signed (with|to)|baby (boy|girl)|halala|siyabonga|makhosi)\b|🎉|🥳|🎂|🏆|🎓/i
const FUNNY = /\b(lol|lmao|lmfao|haha\w*|hehe|joke|funny|hilarious|i can'?t even|dead 💀)\b|😂|🤣|💀/i
const QUESTION = /(\?\s*$)|\b(any(one|body) (know|recommend|got)|what do you (think|guys)|help me|recommend\w*|which (one|should)|thoughts\?)/i
const SCENIC = /\b(sunset|sunrise|view|beach|ocean|sea|mountain|skyline|golden hour|blue hour|nature|landscape|garden|flowers?)\b|🌅|🌄|🌊|⛰/i

const uniq = (xs: ReactionKind[]) => [...new Set(xs)]

export function reactionContext(p: ReactionContextInput): ReactionContext {
  const text = (p.body ?? '').slice(0, 2000)
  const mood: Mood = GRIEF.test(text) ? 'grief' : CELEBRATE.test(text) ? 'celebration' : FUNNY.test(text) ? 'funny'
    : QUESTION.test(text) ? 'question' : SCENIC.test(text) ? 'scenic' : 'none'

  // What the post is
  let base: ReactionKind[]
  if (p.challenge) base = ['fire', 'respect', 'wow', 'congrats', 'love']
  else if (p.opportunity || p.event) base = ['count_me_in', 'support', 'respect', 'inspired', 'curious']
  else if (p.goal) base = ['support', 'respect', 'count_me_in', 'congrats', 'inspired']
  else if (p.ideas) base = ['inspired', 'curious', 'support', 'count_me_in', 'respect']
  else if (p.poll) base = ['curious', 'mind_blown', 'laugh', 'respect', 'inspired']
  else if (p.song) base = ['vibing', 'fire', 'love', 'respect', 'mind_blown']
  else if (p.reel || p.media?.includes('video')) base = ['fire', 'laugh', 'wow', 'love', 'mind_blown']
  else if (p.media?.includes('image')) base = ['beautiful', 'love', 'fire', 'wow', 'made_my_day']
  else base = ['love', 'relatable', 'inspired', 'laugh', 'support']

  // What it says (leads, and can take things away)
  let offer: ReactionKind[]
  switch (mood) {
    case 'grief': offer = ['hugs', 'support', 'love', 'respect', 'relatable']; break
    case 'celebration': offer = uniq(['congrats', 'respect', 'fire', ...base]); break
    case 'funny': offer = uniq(['laugh', ...base]); break
    case 'question': offer = uniq(['curious', 'support', 'inspired', ...base]); break
    case 'scenic': offer = uniq(['beautiful', 'wow', ...base]); break
    default: offer = base
  }
  if (mood === 'grief') offer = offer.filter(k => k !== 'laugh' && k !== 'fire' && k !== 'mind_blown')
  offer = offer.slice(0, 5)
  return { lead: offer[0], offer, mood }
}

/**
 * Ways to start a reply that fit the post, from the same on-device reading as the reactions (no AI call). Tapping one only
 * fills the comment box; nothing is sent until the person sends it.
 */
export function replyStarters(p: ReactionContextInput): string[] {
  const { mood } = reactionContext(p)
  if (mood === 'grief') return ['Sending you love', 'Thinking of you', 'Here if you need anything']
  if (mood === 'celebration') return ['Congratulations!', 'So proud of you', 'Well deserved']
  if (p.event || p.opportunity) return ['I’m in', 'Count me in', 'What time?']
  if (p.ideas) return ['Idea: ', 'What about ', 'Love where this is going']
  if (mood === 'question') return ['Here’s what worked for me: ', 'Good question', 'Following for answers']
  if (mood === 'funny') return ['😂 I needed this', 'Too good', 'Not you doing this']
  if (mood === 'scenic') return ['Where is this?', 'Stunning', 'Adding this to my list']
  return ['Love this', 'Tell me more', 'So true']
}
