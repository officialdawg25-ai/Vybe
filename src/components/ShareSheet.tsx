import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, Newspaper, Search, Share2, Users } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { useAsync } from '../lib/hooks'
import { readDraft, writeDraft } from '../lib/drafts'
import { friendIds } from '../lib/posts'
import { mine as myCommunities } from '../lib/communities'
import { publishAs } from '../lib/opportunities'
import type { ShareTarget } from '../lib/shareSheet'
import { Avatar, Sheet, errMsg, toast } from '../ui'
import './share.css'

interface Person { id: string; username: string; display_name: string | null; avatar_path: string | null }
interface Chat { id: string; title: string; group: boolean; avatar: Person | null; at: string }

/** Chats and groups you are in (most recent first), plus friends you have no one-to-one chat with yet. */
async function destinations(uid: string): Promise<{ chats: Chat[]; friends: Person[] }> {
  const { data: mine, error } = await supabase.from('conversation_members').select('conversation_id,conversations(id,is_group,title)').eq('user_id', uid).limit(200)
  if (error) throw error
  const convs = (mine ?? []) as unknown as { conversation_id: string; conversations: { id: string; is_group: boolean; title: string | null } | null }[]
  const ids = convs.map(c => c.conversation_id)
  const [people, recent, fids] = await Promise.all([
    ids.length ? supabase.from('conversation_members').select('conversation_id,profiles:user_id(id,username,display_name,avatar_path)').in('conversation_id', ids).neq('user_id', uid) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from('messages').select('conversation_id,created_at').in('conversation_id', ids).order('created_at', { ascending: false }).limit(300) : Promise.resolve({ data: [] }),
    friendIds(uid).catch(() => [] as string[]),
  ])
  const p = ((people.data ?? []) as unknown as { conversation_id: string; profiles: Person | null }[])
  const last = new Map<string, string>()
  for (const m of (recent.data ?? []) as { conversation_id: string; created_at: string }[]) if (!last.has(m.conversation_id)) last.set(m.conversation_id, m.created_at)
  const chats = convs.filter(c => c.conversations).map(c => {
    const others = p.filter(x => x.conversation_id === c.conversation_id && x.profiles).map(x => x.profiles!)
    return { id: c.conversation_id, group: c.conversations!.is_group, avatar: others[0] ?? null, at: last.get(c.conversation_id) ?? '',
      title: c.conversations!.title || others.map(o => o.display_name || o.username).join(', ') || 'Conversation' }
  }).sort((a, b) => b.at.localeCompare(a.at))
  const withChat = new Set(chats.filter(c => !c.group && c.avatar).map(c => c.avatar!.id))
  const rest = fids.filter(f => !withChat.has(f) && f !== uid).slice(0, 200)
  const friends = rest.length ? ((await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', rest)).data ?? []) as Person[] : []
  friends.sort((a, b) => (a.display_name || a.username).localeCompare(b.display_name || b.username))
  return { chats, friends }
}

/** VYBE's share sheet: send to a chat or group, post it to your feed, a community or a page you run, copy it, or use another app. */
export default function ShareSheet({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const { uid } = useAuth()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')
  const dest = useAsync(() => (uid ? destinations(uid) : Promise.resolve({ chats: [] as Chat[], friends: [] as Person[] })), [uid])
  const comms = useAsync(() => (uid ? myCommunities().then(l => (l ?? []).filter(c => c.my_status === 'active')).catch(() => []) : Promise.resolve([])), [uid])
  const pages = useAsync(() => (uid ? publishAs(uid).catch(() => [] as { id: string; name: string }[]) : Promise.resolve([] as { id: string; name: string }[])), [uid])
  const match = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const chats = useMemo(() => (dest.data?.chats ?? []).filter(c => match(c.title)), [dest.data, q]) // eslint-disable-line react-hooks/exhaustive-deps
  const friends = useMemo(() => (dest.data?.friends ?? []).filter(f => match(f.display_name || f.username) || match(f.username)), [dest.data, q]) // eslint-disable-line react-hooks/exhaustive-deps
  const what = target.kind === 'reel' ? 'reel' : target.kind === 'photo' ? 'photo' : target.kind === 'video' ? 'video' : target.kind === 'post' ? 'post' : 'link'

  // The link goes into the chat's own message box, and the chat sends it the way it sends everything (end-to-end encrypted where the chat is).
  // It is kept on this device only, never as a server-side draft.
  const toChat = (id: string) => {
    const prev = readDraft(uid!, id).trim()
    writeDraft(uid!, id, prev.includes(target.url) ? prev : prev ? `${prev}\n${target.url}` : target.url, false)
    onClose(); nav(`/app/messages/${id}`)
    toast(`The ${what} is in the message box. Add a note or tap send.`)
  }
  const toFriend = async (p: Person) => {
    setBusy(p.id)
    const { data, error } = await supabase.rpc('start_dm', { other: p.id })
    setBusy('')
    if (error) return toast(errMsg(error))
    toChat(data as string)
  }
  const compose = (extra: string) => { onClose(); nav(`/app/create?${extra}${extra ? '&' : ''}text=${encodeURIComponent(target.url)}`) }
  const copy = async () => {
    try { await navigator.clipboard.writeText(target.url); toast('Link copied') } catch { toast('Couldn’t copy the link') }
    onClose()
  }
  const other = async () => {
    try { await navigator.share({ url: target.url, text: target.text, title: target.title }); onClose() } catch { /* cancelled */ }
  }

  const people = [...chats.map(c => ({ key: c.id, name: c.title, path: c.avatar?.avatar_path ?? null, uid: c.avatar?.id ?? null, group: c.group, run: () => toChat(c.id) })),
    ...friends.map(f => ({ key: f.id, name: f.display_name || f.username, path: f.avatar_path, uid: f.id, group: false, run: () => void toFriend(f) }))]

  return (
    <Sheet title={`Share this ${what}`} onClose={onClose}>
      {(target.image || target.text) && <div className="vsh-preview">
        {target.image && <img src={target.image} alt="" />}
        {target.text && <p>{target.text}</p>}
      </div>}
      {uid && <>
        <label className="vsh-search"><Search size={16} aria-hidden /><input className="input" placeholder="Search chats and friends" value={q} onChange={e => setQ(e.target.value)} aria-label="Search chats and friends" /></label>
        <section aria-labelledby="vsh-chats">
          <h3 id="vsh-chats" className="vsh-h">Send in a chat</h3>
          {dest.loading && !dest.data ? <p className="t-meta">Loading your chats…</p> : dest.error ? <p className="t-meta">Couldn’t load your chats. <button className="btn sm" onClick={dest.reload}>Try again</button></p>
            : !people.length ? <p className="t-meta">{q ? 'No chat or friend by that name.' : 'No chats yet. Add friends to send things to them.'}</p>
            : <ul className="vsh-people" aria-label="Chats and friends">{people.slice(0, 40).map(p => (
              <li key={p.key}><button className="vsh-person" disabled={busy === p.key} onClick={p.run}>
                <span className="vsh-av">{p.group ? <span className="vsh-group"><Users size={22} aria-hidden /></span> : <Avatar path={p.path} name={p.name} uid={p.uid} size="lg" />}</span>
                <span className="vsh-name">{p.name}</span>{p.group && <span className="sr-only">, group</span>}
              </button></li>))}</ul>}
        </section>
        <section aria-labelledby="vsh-post">
          <h3 id="vsh-post" className="vsh-h">Post it in</h3>
          <ul className="vsh-list">
            <li><button className="vsh-row" onClick={() => compose('')}><span className="vsh-ic"><Newspaper size={18} aria-hidden /></span><span><b>Your feed</b><span className="t-meta">A post with the link, for your friends or everyone</span></span></button></li>
            {(comms.data ?? []).map(c => <li key={c.id}><button className="vsh-row" onClick={() => compose(`community=${c.id}`)}><Avatar path={c.avatar_path} name={c.name} /><span><b>{c.name}</b><span className="t-meta">Community · {c.members} member{c.members === 1 ? '' : 's'}</span></span></button></li>)}
            {(pages.data ?? []).map(o => <li key={o.id}><button className="vsh-row" onClick={() => compose(`org=${o.id}`)}><Avatar name={o.name} kind="org" /><span><b>{o.name}</b><span className="t-meta">Page you run</span></span></button></li>)}
          </ul>
        </section>
      </>}
      <section aria-labelledby="vsh-more">
        <h3 id="vsh-more" className="vsh-h">{uid ? 'Other ways' : 'Share'}</h3>
        <div className="vsh-more">
          <button className="btn" onClick={() => void copy()}><Copy size={16} aria-hidden /> Copy link</button>
          {typeof navigator.share === 'function' && <button className="btn" onClick={() => void other()}><Share2 size={16} aria-hidden /> Other apps</button>}
        </div>
      </section>
    </Sheet>
  )
}
