import { supabase } from './supabase'

/** VYBE's legal documents. The text lives in docs/legal/<doc>.md (one source for the app and for review). */
export const LEGAL_DOCS = ['terms', 'privacy', 'guidelines', 'music', 'copyright', 'child-safety', 'payments', 'cookies'] as const
export type LegalDoc = typeof LEGAL_DOCS[number]
export const LEGAL_TITLES: Record<LegalDoc, string> = {
  terms: 'Terms of Service', privacy: 'Privacy Policy', guidelines: 'Community Guidelines', music: 'Music Library and Player Terms',
  copyright: 'Copyright and Takedown Policy', 'child-safety': 'Child Safety Policy', payments: 'Payments, Tickets and Refunds Policy',
  cookies: 'Cookies and Device Storage Notice',
}
export const legalHref = (d: LegalDoc) => (d === 'guidelines' ? '/guidelines' : `/legal/${d}`)

export interface Pending { doc: LegalDoc; version: string; title: string }

const accepted = new Set<string>()          // "<uid>|<doc>|<version>" accepted on this device in this session

/**
 * What the signed-in member still has to agree to: the given documents, or by default every one that needs consent
 * (terms and privacy). If the check itself fails (offline, or the server not updated yet) nothing is asked: the record is
 * the server's, and a gate that cannot reach it must not lock members out of the app.
 */
export async function legalPending(uid: string, docs?: LegalDoc[]): Promise<Pending[]> {
  const { data, error } = await supabase.rpc('legal_pending', docs ? { p_docs: docs } : {})
  if (error || !Array.isArray(data)) return []
  return (data as Pending[]).filter(p => !accepted.has(`${uid}|${p.doc}|${p.version}`))
}

/** Records agreement to exactly the versions shown. The server refuses a version that is no longer current. */
export async function acceptLegal(uid: string, items: Pending[], source: string): Promise<void> {
  const { error } = await supabase.rpc('accept_legal', { p_docs: items.map(i => i.doc), p_versions: items.map(i => i.version), p_source: source })
  if (error) throw new Error(error.message)
  for (const i of items) accepted.add(`${uid}|${i.doc}|${i.version}`)
}

/** Loads a document's text (split out of the main bundle). */
export async function legalText(doc: LegalDoc): Promise<string> {
  const all = import.meta.glob('../../docs/legal/*.md', { query: '?raw', import: 'default' })
  const load = all[`../../docs/legal/${doc}.md`]
  return load ? String(await load()) : ''
}
