import type { LegalDoc } from './legal'

/**
 * Loads a document's text (split out of the main bundle). Kept apart from lib/legal, which the app loads at start-up,
 * so the list of document files stays out of the first download too.
 */
export async function legalText(doc: LegalDoc): Promise<string> {
  const all = import.meta.glob('../../docs/legal/*.md', { query: '?raw', import: 'default' })
  const load = all[`../../docs/legal/${doc}.md`]
  return load ? String(await load()) : ''
}
