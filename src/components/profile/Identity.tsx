import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeftRight, Briefcase, Clapperboard, Globe2, LayoutGrid, Lock, UserRound, UserSquare, X } from 'lucide-react'
import { useBackClose } from '../../lib/backClose'
import { compactNumber } from '../../lib/social'
import { Sheet } from '../../ui'
import './identity.css'

/*
 * The profile's identity composition: the portrait with followers and following either side of it, a compact line of what
 * they're into, three equal actions, the six destinations on one line (in three groups), and one kind of bottom sheet for
 * everything that only needs to show when asked. Real data only.
 */

const norm = (s: string) => s.trim().toLowerCase()

/** Theirs that are also mine first, then the rest, in the order they chose them. */
export function orderInterests(theirs: string[], mine: string[]): { words: string[]; shared: Set<string> } {
  const m = new Set(mine.map(norm))
  const shared = theirs.filter(w => m.has(norm(w)))
  return { words: [...shared, ...theirs.filter(w => !m.has(norm(w)))], shared: new Set(shared) }
}

function Side({ n, label, onOpen }: { n: number | null; label: string; onOpen: () => void }) {
  return (
    <button type="button" className="pid-side" disabled={n == null} onClick={onOpen} aria-haspopup="dialog"
      aria-label={n == null ? `${label} are private` : `${n} ${label.toLowerCase()}. Show who`}>
      <b>{n == null ? <Lock size={16} aria-hidden /> : compactNumber(n)}</b><span>{label}</span>
    </button>
  )
}

/** Followers | portrait | following, with the switch between the two lists sitting on the portrait's lower edge. */
export function Portrait({ followers, following, onOpen, children }: {
  followers: number | null; following: number | null; onOpen: (k: 'followers' | 'following') => void; children: ReactNode
}) {
  return (
    <div className="pid-orbit">
      <Side n={followers} label="Followers" onOpen={() => onOpen('followers')} />
      <div className="pid-portrait">
        {children}
        {(followers != null || following != null) && (
          <button type="button" className="pid-switch" aria-haspopup="dialog" aria-label="Followers and following"
            onClick={() => onOpen(followers != null ? 'followers' : 'following')}><ArrowLeftRight size={16} aria-hidden /></button>
        )}
      </div>
      <Side n={following} label="Following" onOpen={() => onOpen('following')} />
    </div>
  )
}

/** Up to three interests, the shared ones first, and how many you share. The whole list opens on a tap. */
export function InterestRow({ theirs, mine, self, onOpen }: { theirs: string[]; mine: string[]; self: boolean; onOpen: () => void }) {
  if (!theirs.length) return null
  const { words, shared } = orderInterests(theirs, self ? [] : mine)
  const more = words.length - 3
  return (
    <button type="button" className="pid-into" onClick={onOpen} aria-haspopup="dialog"
      aria-label={`Into ${words.join(', ')}.${shared.size ? ` You share ${shared.size}.` : ''} Show all`}>
      {words.slice(0, 3).map(w => <span key={w} className={shared.has(w) ? 'you' : undefined}>{w}</span>)}
      {more > 0 && <span className="pid-more">+{more}</span>}
      {shared.size > 0 && <small>{shared.size} shared</small>}
    </button>
  )
}

export type Tab = 'world' | 'posts' | 'shots' | 'tagged' | 'work' | 'about'
const NAV = [['world', Globe2, 'World'], ['posts', LayoutGrid, 'Posts'], ['shots', Clapperboard, 'Shots'], ['tagged', UserSquare, 'Tagged'], ['work', Briefcase, 'Work'], ['about', UserRound, 'About']] as const
const GROUPS: { name: string; tabs: Tab[] }[] = [{ name: 'Content', tabs: ['posts', 'shots', 'tagged'] }, { name: 'Profile', tabs: ['work', 'about'] }]

/** All six destinations on one line; inside Content and Profile, a switch moves between the neighbours. */
export function ProfileNav({ tab, onTab, posts }: { tab: Tab; onTab: (t: Tab) => void; posts: number | null }) {
  const group = GROUPS.find(g => g.tabs.includes(tab))
  return (
    <div className="pid-nav">
      <div className="igtabs pf-tabs" role="tablist" aria-label="Profile sections">
        {NAV.map(([k, Ico, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} aria-label={label} title={label} onClick={() => onTab(k)}
            className={`igtab pf-tab${tab === k ? ' on' : ''}${k === 'posts' || k === 'work' ? ' first' : ''}`}><Ico size={20} strokeWidth={1.7} /><span>{label}</span></button>
        ))}
      </div>
      {group && (
        <div className="pid-seg" role="group" aria-label={group.name}>
          {group.tabs.map(k => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => onTab(k)}>
              {NAV.find(n => n[0] === k)![2]}{k === 'posts' && posts != null ? <small> {compactNumber(posts)}</small> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Pull the sheet down this far to dismiss it. */
const DRAG_CLOSE = 90

/**
 * The profile's one bottom sheet. It is a step in history (Back closes it, lib/backClose), the page underneath keeps its
 * place, it can be pulled down by its handle, and links inside it close it before going on.
 */
export function ProfileSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const close = useBackClose(onClose)
  const nav = useNavigate()
  const box = useRef<HTMLDivElement>(null)
  const x = useRef<HTMLButtonElement>(null)
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null)
  useEffect(() => {
    const was = document.activeElement as HTMLElement | null
    x.current?.focus({ preventScroll: true })
    return () => was?.focus?.({ preventScroll: true })
  }, [])
  useEffect(() => {
    const sheet = box.current?.closest<HTMLElement>('.sheet')
    if (sheet) sheet.style.transform = drag?.dy ? `translateY(${drag.dy}px)` : ''
  }, [drag])
  const follow = (e: React.MouseEvent) => {
    const a = (e.target as Element).closest('a[href^="/"]')
    if (!a) return
    e.preventDefault()
    const to = a.getAttribute('href')!
    window.addEventListener('popstate', () => window.setTimeout(() => nav(to), 0), { once: true })
    close()
  }
  const end = () => { if (drag && drag.dy > DRAG_CLOSE) close(); setDrag(null) }
  return (
    <Sheet title={title} onClose={close}>
      <div ref={box} className="pid-sheet" onClickCapture={follow}>
        <span className="pid-grab" aria-hidden onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ from: e.clientY, dy: 0 }) }}
          onPointerMove={e => drag && setDrag({ ...drag, dy: Math.max(0, e.clientY - drag.from) })} onPointerUp={end} onPointerCancel={() => setDrag(null)} />
        <button ref={x} type="button" className="icon-btn pid-x" aria-label="Close" onClick={close}><X size={20} /></button>
        {children}
      </div>
    </Sheet>
  )
}
