import { createContext, useContext, useId, useState, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import './rail.css'

const KEY = 'vybe:rail:'
const read = (id: string) => { try { return localStorage.getItem(KEY + id) === '1' } catch { return false } }

/** Inside a World tab the tab is the fold, so sections there are always open. */
export const FlatRails = createContext(false)

/**
 * A section of the profile folded to one line. Closed until someone opens it (and remembered), and what is inside is not
 * even mounted while closed, so its pictures are not fetched.
 */
export function Rail({ id, icon: Icon, title, meta, children }: { id: string; icon: LucideIcon; title: string; meta: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => read(id))
  const body = useId(), head = useId()
  if (useContext(FlatRails)) return (
    <section className="pw-sec rail" aria-labelledby={head}>
      <h2 className="rail-h flat" id={head}><Icon size={18} aria-hidden /><span className="rail-t">{title}</span><small>{meta}</small></h2>
      <div className="rail-body">{children}</div>
    </section>
  )
  const toggle = () => { setOpen(!open); try { localStorage.setItem(KEY + id, open ? '0' : '1') } catch { /* private mode */ } }
  return (
    <section className="pw-sec rail" aria-labelledby={head}>
      <h2 className="rail-h"><button type="button" id={head} aria-expanded={open} aria-controls={body} onClick={toggle}>
        <Icon size={18} aria-hidden /><span className="rail-t">{title}</span><small>{meta}</small><ChevronDown size={18} aria-hidden className="rail-chev" />
      </button></h2>
      <div id={body} className="rail-body" hidden={!open}>{open && children}</div>
    </section>
  )
}
