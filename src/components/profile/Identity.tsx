import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeftRight, Globe2, LayoutGrid, Lock, UserRound, X } from 'lucide-react'
import { useBackClose } from '../../lib/backClose'
import { compactNumber } from '../../lib/social'
import { Sheet } from '../../ui'
import './identity.css'

/*
 * The profile's identity composition: the portrait with followers and following either side of it, the three sections
 * (World, Content, About), and one kind of bottom sheet for everything that only needs to show when asked. Real data only.
 */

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

export type Tab = 'world' | 'posts' | 'shots' | 'tagged' | 'work' | 'about'
const NAV = [['world', Globe2, 'World'], ['content', LayoutGrid, 'Content'], ['about', UserRound, 'About']] as const
const CONTENT = [['posts', 'Posts'], ['shots', 'Shots'], ['tagged', 'Tagged']] as const
const ABOUT = [['about', 'About'], ['work', 'Work']] as const

/** World, Content and About; inside Content and About a switch moves between their parts. Work is offered only where
 *  there is (or the owner has chosen to build) professional work. */
export function ProfileNav({ tab, onTab, posts, work }: { tab: Tab; onTab: (t: Tab) => void; posts: number | null; work: boolean }) {
  const on = tab === 'world' ? 'world' : tab === 'about' || tab === 'work' ? 'about' : 'content'
  const parts: readonly (readonly [Tab, string])[] = on === 'content' ? CONTENT : on === 'about' && (work || tab === 'work') ? ABOUT : []
  return (
    <div className="pid-nav">
      <div className="igtabs pf-tabs" role="tablist" aria-label="Profile sections">
        {NAV.map(([k, Ico, label]) => (
          <button key={k} role="tab" aria-selected={on === k} className={`igtab pf-tab${on === k ? ' on' : ''}`}
            onClick={() => { if (on !== k) onTab(k === 'content' ? 'posts' : k) }}><Ico size={20} strokeWidth={1.7} aria-hidden /><span>{label}</span></button>
        ))}
      </div>
      {parts.length > 0 && (
        <div className="pid-seg" role="group" aria-label={on === 'content' ? 'Content' : 'About'}>
          {parts.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={tab === k} onClick={() => onTab(k)}>
              {label}{k === 'posts' && posts != null ? <small> {compactNumber(posts)}</small> : null}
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
