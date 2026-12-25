import { supabase } from './supabase'
import { readDraft, writeDraft } from './drafts'

/** The kinds of collaboration people can say they are open to (database update 124 checks the same keys), each with a
 *  first message that can be sent as it is. */
export const COLLAB_TYPES = [
  ['editorial', 'Editorial', 'a magazine, blog or publication story', (n: string) => `Hi ${n}, I’m putting together an editorial and I’d love to feature you. Are you open to it? I can send the concept, dates and how you’d be credited.`],
  ['campaign', 'Brand campaign', 'paid work for a brand or product', (n: string) => `Hi ${n}, I’m working on a brand campaign that suits your style. Could I send you the brief, the dates and the budget?`],
  ['music_feature', 'Song or feature', 'a verse, vocal or beat together', (n: string) => `Hi ${n}, I’d love to collaborate on a song with you. Can I send you a demo and hear what you think?`],
  ['production', 'Production', 'produce, mix, film or edit', (n: string) => `Hi ${n}, I have a project that needs production and I like your work. Are you taking on new projects?`],
  ['shoot', 'Photo or video shoot', 'in front of or behind the camera', (n: string) => `Hi ${n}, I’m planning a shoot and I’d like to work with you. Are you free to talk about the idea, place and dates?`],
  ['live_show', 'Live show', 'share a stage or a line-up', (n: string) => `Hi ${n}, I’m organising a live show and I’d love to have you on the line-up. Can we talk about the date and your fee?`],
  ['art_commission', 'Art commission', 'a piece made for someone', (n: string) => `Hi ${n}, I’d like to commission a piece from you. Are you taking commissions, and how do you price them?`],
  ['content', 'Content together', 'a video, series or takeover', (n: string) => `Hi ${n}, want to make something together for VYBE? I have an idea for a short piece with both of us.`],
  ['styling', 'Styling', 'fashion, hair or make-up', (n: string) => `Hi ${n}, I’m looking for styling for a project and yours stands out. Could we talk?`],
  ['workshop', 'Workshop or class', 'teach or host a session', (n: string) => `Hi ${n}, would you be open to leading a workshop or session? I can share who it’s for and when.`],
] as const
export type CollabType = (typeof COLLAB_TYPES)[number][0]

/** Opens (or starts) the chat with these words ready in the box. Nothing is sent, and anything already typed is kept. */
export async function chatWith(uid: string, other: string, text: string): Promise<string> {
  const { data, error } = await supabase.rpc('start_dm', { other })
  if (error) throw error
  const kept = readDraft(uid, data as string)
  writeDraft(uid, data as string, !kept || kept.includes(text) ? text : `${text}\n\n${kept}`, false)
  return `/app/messages/${data}`
}
