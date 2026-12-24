import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAsync, useSubmit } from '../../lib/hooks'
import { Field, errMsg, toast } from '../../ui'
import { CAPABILITIES, optional, type Capability } from '../../lib/org'

export interface Options { category: string | null; capabilities: Capability[] | null; primary_tab: string | null }

/** What this organisation does (which tools and public sections appear) and how its page opens. */
export function PageOptions({ orgId, onSaved }: { orgId: string; onSaved: () => void }) {
  const d = useAsync(async () => await optional<Options>(supabase.from('organizations').select('category,capabilities,primary_tab').eq('id', orgId).maybeSingle()), [orgId])
  if (!d.data) return null
  return <Form orgId={orgId} initial={d.data} onSaved={onSaved} />
}
function Form({ orgId, initial, onSaved }: { orgId: string; initial: Options; onSaved: () => void }) {
  const [category, setCategory] = useState(initial.category ?? '')
  const [caps, setCaps] = useState<Capability[]>(initial.capabilities ?? CAPABILITIES.map(c => c.id))
  const [tab, setTab] = useState(initial.primary_tab ?? 'world')
  const [busy, submit] = useSubmit()
  const save = () => submit(async () => {
    const { error } = await supabase.from('organizations').update({ category: category.trim() || null, capabilities: caps.length && caps.length < CAPABILITIES.length ? caps : null, primary_tab: tab }).eq('id', orgId)
    if (error) return toast(errMsg(error))
    toast('Saved'); onSaved()
  })
  return (
    <section aria-labelledby="os-opt">
      <h2 id="os-opt" className="t-section os-sub">How your organisation works</h2>
      <Field id="os-cat" label="Category" hint="Shown under your name, e.g. Creative studio · Art and design."><input id="os-cat" className="input" maxLength={60} value={category} onChange={e => setCategory(e.target.value)} /></Field>
      <fieldset className="os-pics"><legend>What you do</legend>
        {CAPABILITIES.map(c => <label key={c.id} className="os-check"><input type="checkbox" checked={caps.includes(c.id)} onChange={e => setCaps(x => (e.target.checked ? [...x, c.id] : x.filter(y => y !== c.id)))} /><span><b>{c.label}</b><span className="t-meta">{c.hint}</span></span></label>)}
      </fieldset>
      <Field id="os-tab" label="Your public page opens on"><select id="os-tab" className="select" value={tab} onChange={e => setTab(e.target.value)}>
        <option value="world">World (introduction and highlights)</option><option value="content">Content</option><option value="showcase">Showcase</option><option value="events">Events</option></select></Field>
      <button type="button" className="btn primary" disabled={busy} onClick={save}>Save</button>
    </section>
  )
}
