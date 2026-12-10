import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Lock, Mic, MicOff, MonitorUp, MonitorX, Phone, PhoneOff, Users, Video, VideoOff } from 'lucide-react'
import type { Room as LkRoom, RemoteParticipant, Participant } from 'livekit-client'
import { supabase } from '../lib/supabase'
import { callFunction } from '../lib/functions'
import { useAuth } from '../auth/AuthProvider'
import { Avatar, errMsg, toast } from '../ui'
import { startRingtone } from '../lib/sounds'
import { peerPublicKey, useChatKeys } from '../lib/chatKeys'
import { labelledKey } from '../lib/e2ee'
import type { PublicProfile } from '../lib/types'

export interface CallRow { id: string; conversation_id: string; caller: string; callee: string | null; kind: 'audio' | 'video'; status: string; room: string; created_at: string; encrypted?: boolean; is_group?: boolean; max_participants?: number | null }
interface Ctx {
  /** One-to-one chats ring the other person; group chats (opts.group) start the group call, or join the one already on. */
  start: (conversationId: string, kind: 'audio' | 'video', opts?: { group?: boolean; title?: string }) => Promise<void>
  /** Join a group call that is already on (from the chat's "Join" banner). */
  join: (call: CallRow, title: string) => Promise<void>
  inCall: boolean
  activeId: string | null
}
const CallCtx = createContext<Ctx>({ start: async () => {}, join: async () => {}, inCall: false, activeId: null })
export const useCalls = () => useContext(CallCtx)

const RING_MS = 60_000
const COLS = '*'
const fresh = (c: CallRow) => c.status === 'ringing' && Date.now() - new Date(c.created_at).getTime() < RING_MS
const freshInvite = (at: string) => Date.now() - new Date(at).getTime() < RING_MS
/** Screen sharing needs the browser's screen picker; Android's in-app web view does not have one. */
export const canShareScreen = () => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
type Incoming = { call: CallRow; peer: PublicProfile | null; group?: string; at: string }
type Active = { call: CallRow; peer: PublicProfile | null; e2eeKey?: string | null; group?: string }

/** Owns call state for the whole app: incoming-call banner, the active call screen, and realtime updates. */
export function CallProvider({ children }: { children: ReactNode }) {
  const { uid } = useAuth()
  const keys = useChatKeys()
  const [incoming, setIncoming] = useState<Incoming | null>(null)
  const [active, setActive] = useState<Active | null>(null)
  const activeRef = useRef(active); activeRef.current = active

  const peerOf = useCallback(async (c: CallRow) => {
    const id = c.caller === uid ? c.callee : c.caller
    if (!id) return null
    const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path,verified_until').eq('id', id).maybeSingle()
    return (data as PublicProfile | null) ?? null
  }, [uid])

  const ring = useCallback(async (c: CallRow) => {
    if (!fresh(c) || activeRef.current) return
    setIncoming({ call: c, peer: await peerOf(c), at: c.created_at })
  }, [peerOf])

  // A group call invitation (migration 95): ring only while it is fresh and the call is still on.
  const ringGroup = useCallback(async (callId: string, invitedAt: string) => {
    if (!freshInvite(invitedAt) || activeRef.current) return
    const { data } = await supabase.from('calls').select(COLS).eq('id', callId).maybeSingle()
    const c = data as CallRow | null
    if (!c || !c.is_group || c.status !== 'active') return
    const [peer, conv] = await Promise.all([
      supabase.from('profiles').select('id,username,display_name,avatar_path,verified_until').eq('id', c.caller).maybeSingle(),
      supabase.from('conversations').select('title').eq('id', c.conversation_id).maybeSingle(),
    ])
    if (activeRef.current) return
    setIncoming({ call: c, peer: (peer.data as PublicProfile | null) ?? null, group: (conv.data as { title: string | null } | null)?.title || 'Group', at: invitedAt })
  }, [])

  useEffect(() => {
    if (!uid) return
    const load = async () => {
      const { data } = await supabase.from('calls').select(COLS).eq('callee', uid).eq('status', 'ringing').gt('created_at', new Date(Date.now() - RING_MS).toISOString()).order('created_at', { ascending: false }).limit(1)
      const c = (data as CallRow[] | null)?.[0]; if (c) void ring(c)
      const inv = await supabase.from('call_participants').select('call_id,invited_at').eq('user_id', uid).eq('status', 'invited').gt('invited_at', new Date(Date.now() - RING_MS).toISOString()).order('invited_at', { ascending: false }).limit(1)
      const g = (inv.data as { call_id: string; invited_at: string }[] | null)?.[0]; if (!c && g) void ringGroup(g.call_id, g.invited_at)   // absent before migration 95: no rows
    }
    void load()
    const onRow = (c: CallRow) => {
      if (c.callee === uid && c.status === 'ringing') void ring(c)
      setIncoming(cur => (cur && cur.call.id === c.id && c.status !== 'ringing' ? null : cur))
      if (activeRef.current?.call.id === c.id && ['declined', 'ended', 'missed', 'cancelled'].includes(c.status)) { setActive(null); if (c.status === 'declined') toast('Call declined') }
    }
    const ch = supabase.channel(`calls:${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calls', filter: `callee=eq.${uid}` }, p => onRow(p.new as CallRow))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'calls', filter: `caller=eq.${uid}` }, p => onRow(p.new as CallRow))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'call_participants', filter: `user_id=eq.${uid}` }, p => {
        const r = p.new as { call_id: string; status: string; invited_at: string }
        if (r.status === 'invited') void ringGroup(r.call_id, r.invited_at)
        else setIncoming(cur => (cur && cur.call.id === r.call_id ? null : cur))
      })
      .subscribe()
    const vis = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', vis)
    return () => { document.removeEventListener('visibilitychange', vis); supabase.removeChannel(ch) }
  }, [uid, ring, ringGroup])

  // An unanswered incoming call stops ringing after a minute.
  useEffect(() => {
    if (!incoming) return
    const stop = startRingtone('incoming')
    const t = window.setTimeout(() => setIncoming(null), Math.max(1000, RING_MS - (Date.now() - new Date(incoming.at).getTime())))
    return () => { stop(); window.clearTimeout(t) }
  }, [incoming])

  /** Derives this call's end-to-end key from my private key and the other person's public key; null when either side cannot. */
  const callKey = useCallback(async (callId: string, peerId: string | undefined): Promise<string | null> => {
    if (!peerId || keys.state !== 'ready' || !keys.privateKey) return null
    const pub = await peerPublicKey(peerId).catch(() => null)
    return pub ? labelledKey(keys.privateKey, pub, `call:${callId}`) : null
  }, [keys.state, keys.privateKey])

  const start = useCallback(async (conversationId: string, kind: 'audio' | 'video', opts?: { group?: boolean; title?: string }) => {
    if (activeRef.current) return toast('You are already on a call')
    if (opts?.group) {
      // Group calls are not end-to-end encrypted; they use LiveKit's normal transport encryption.
      const res = await supabase.rpc('start_group_call', { p_conversation: conversationId, p_kind: kind })
      if (res.error) return toast(/start_group_call|schema cache/i.test(res.error.message) ? 'Group calls are not available yet.' : errMsg(res.error))
      const c = res.data as { id: string; room: string; kind: 'audio' | 'video'; max_participants: number; existing: boolean }
      if (c.existing) toast('Joining the call that is already on')
      setActive({ call: { id: c.id, conversation_id: conversationId, caller: uid!, callee: null, kind: c.kind, status: 'active', room: c.room, created_at: new Date().toISOString(), is_group: true, max_participants: c.max_participants }, peer: null, group: opts.title || 'Group' })
      return
    }
    const { data: mem } = await supabase.from('conversation_members').select('profiles:user_id(id,username,display_name,avatar_path,verified_until)').eq('conversation_id', conversationId).neq('user_id', uid!).limit(1)
    const peer = ((mem as unknown as { profiles: PublicProfile }[] | null)?.[0]?.profiles) ?? null
    // Calls are end-to-end encrypted when both people have secure chat on and the browser supports it.
    const lk = await import('livekit-client')
    const wantE2ee = Boolean(peer && keys.state === 'ready' && lk.isE2EESupported() && await peerPublicKey(peer.id).catch(() => null))
    let res = await supabase.rpc('start_call', { p_conversation: conversationId, p_kind: kind, p_encrypted: wantE2ee })
    if (res.error && /start_call|function|schema cache/i.test(res.error.message) && !/on another call|blocked|Too many/i.test(res.error.message)) res = await supabase.rpc('start_call', { p_conversation: conversationId, p_kind: kind })   // database without migration 13
    if (res.error) return toast(errMsg(res.error))
    const c = res.data as { id: string; room: string; kind: 'audio' | 'video'; encrypted?: boolean }
    const call: CallRow = { id: c.id, conversation_id: conversationId, caller: uid!, callee: peer?.id ?? '', kind: c.kind, status: 'ringing', room: c.room, created_at: new Date().toISOString(), encrypted: Boolean(c.encrypted) }
    setActive({ call, peer, e2eeKey: call.encrypted ? await callKey(call.id, peer?.id) : null })
  }, [uid, keys.state, callKey])

  const join = useCallback(async (call: CallRow, title: string) => {
    if (activeRef.current) return toast('You are already on a call')
    const { error } = await supabase.rpc('call_join', { p_call: call.id })
    if (error) return toast(errMsg(error))
    setIncoming(cur => (cur?.call.id === call.id ? null : cur))
    setActive({ call, peer: null, group: title })
  }, [])

  const accept = async () => {
    if (!incoming) return
    const { call, peer } = incoming
    if (call.is_group) return join(call, incoming.group || 'Group')
    let e2eeKey: string | null = null
    if (call.encrypted) {
      // An encrypted call can only be answered on a phone that holds the keys.
      const lk = await import('livekit-client')
      e2eeKey = lk.isE2EESupported() ? await callKey(call.id, call.caller) : null
      if (!e2eeKey) { toast('This call uses secure chat. Turn on secure chat on this device (open the chat) and ask them to call again.'); return decline() }
    }
    const { error } = await supabase.rpc('respond_call', { p_call: call.id, p_accept: true })
    if (error) { setIncoming(null); return toast(errMsg(error)) }
    setIncoming(null); setActive({ call: { ...call, status: 'active' }, peer, e2eeKey })
  }
  const decline = async () => {
    if (!incoming) return
    const { id, is_group } = incoming.call; setIncoming(null)
    if (is_group) await supabase.rpc('call_decline', { p_call: id })
    else await supabase.rpc('respond_call', { p_call: id, p_accept: false })
  }
  const hangUp = async () => {
    const cur = activeRef.current; setActive(null)
    if (cur) await supabase.rpc(cur.call.is_group ? 'call_leave' : 'end_call', { p_call: cur.call.id })
  }

  const value = useMemo(() => ({ start, join, inCall: Boolean(active), activeId: active?.call.id ?? null }), [start, join, active])
  return (
    <CallCtx.Provider value={value}>
      {children}
      {incoming && !active && (
        <div className="call-in" role="alertdialog" aria-label="Incoming call">
          <Link to={`/app/messages/${incoming.call.conversation_id}`} className="call-in-who"><Avatar size="lg" path={incoming.peer?.avatar_path} uid={incoming.peer?.id} name={incoming.peer?.display_name || incoming.peer?.username || '?'} />
            <span><b>{incoming.group ? incoming.group : incoming.peer?.display_name || incoming.peer?.username || 'Someone'}</b>
              <small>{incoming.group ? `${incoming.peer?.display_name || incoming.peer?.username || 'Someone'} started a group ${incoming.call.kind === 'video' ? 'video' : 'voice'} call…` : `${incoming.call.encrypted ? '🔒 ' : ''}Incoming ${incoming.call.kind} call…`}</small></span></Link>
          <button className="call-btn decline" aria-label="Decline call" onClick={decline}><PhoneOff size={22} /></button>
          <button className="call-btn accept" aria-label={incoming.group ? 'Join call' : 'Answer call'} onClick={accept}>{incoming.call.kind === 'video' ? <Video size={22} /> : <Phone size={22} />}</button>
        </div>
      )}
      {active && (active.call.is_group
        ? <GroupCallScreen key={active.call.id} call={active.call} title={active.group || 'Group'} uid={uid!} onEnd={hangUp} />
        : <CallScreen key={active.call.id} call={active.call} peer={active.peer} uid={uid!} e2eeKey={active.e2eeKey ?? null} onEnd={hangUp} />)}
    </CallCtx.Provider>
  )
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function CallScreen({ call, peer, uid, e2eeKey, onEnd }: { call: CallRow; peer: PublicProfile | null; uid: string; e2eeKey: string | null; onEnd: () => void }) {
  const remote = useRef<HTMLDivElement>(null), local = useRef<HTMLDivElement>(null)
  const room = useRef<LkRoom | null>(null)
  const [phase, setPhase] = useState<'connecting' | 'ringing' | 'connected' | 'reconnecting' | 'error'>('connecting')
  const [err, setErr] = useState('')
  const [mic, setMic] = useState(true)
  const [cam, setCam] = useState(call.kind === 'video')
  const [secs, setSecs] = useState(0)
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false)
  const [sharing, setSharing] = useState(false)
  const isCaller = call.caller === uid
  const name = peer?.display_name || peer?.username || 'Call'

  useEffect(() => {
    let live = true
    const stopRing = isCaller ? startRingtone('outgoing') : () => {}
    ;(async () => {
      try {
        const t = await callFunction<{ token: string; url: string }>('livekit-token', { call_id: call.id })
        if (!t?.token || !t?.url) throw new Error('Calls are not set up yet.')
        const lk = await import('livekit-client')
        if (call.encrypted && !e2eeKey) throw new Error('This call uses secure chat, but this device does not hold the keys. Open the chat and turn on secure chat.')
        let e2ee: { keyProvider: InstanceType<typeof lk.ExternalE2EEKeyProvider>; worker: Worker } | undefined = undefined
        if (call.encrypted && e2eeKey) {
          const keyProvider = new lk.ExternalE2EEKeyProvider()
          await keyProvider.setKey(e2eeKey)
          e2ee = { keyProvider, worker: new Worker(new URL('livekit-client/e2ee-worker', import.meta.url), { type: 'module' }) }
        }
        const r = new lk.Room({ adaptiveStream: true, dynacast: true, disconnectOnPageLeave: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, ...(e2ee ? { e2ee } : {}) })
        if (e2ee) await r.setE2EEEnabled(true)
        room.current = r
        // Our own record of which element shows which track: LiveKit may already have detached a track by the time it says
        // it was unsubscribed (a screen share that stops), so its detach() cannot be relied on to find the element.
        const shown = new Map<string, HTMLMediaElement>()
        const attach = (track: { kind: string; source?: string; sid?: string; attach: () => HTMLMediaElement }) => {
          if (track.sid && shown.has(track.sid)) return
          const el = track.attach(); el.setAttribute('playsinline', '')
          if (track.sid) shown.set(track.sid, el)
          if (track.kind === 'video') {
            setHasRemoteVideo(true)
            // A shared screen fills the view (shown whole, not cropped); their camera becomes the small picture.
            if (track.source === 'screen_share') { el.className = 'call-video call-share'; el.setAttribute('aria-label', 'Their shared screen'); remote.current?.prepend(el); return }
            el.className = 'call-video'
          }
          remote.current?.appendChild(el)
        }
        r.on(lk.RoomEvent.TrackSubscribed, track => attach(track as never))
        r.on(lk.RoomEvent.LocalTrackUnpublished, pub => { if (pub.source === lk.Track.Source.ScreenShare) setSharing(false) })
        r.on(lk.RoomEvent.TrackUnsubscribed, (track, pub) => {
          const gone = new Set<Element>((track as { detach: () => HTMLElement[] }).detach())
          const sid = pub?.trackSid ?? track.sid
          const mine = sid ? shown.get(sid) : undefined
          if (mine) { gone.add(mine); shown.delete(sid!) }
          gone.forEach(e => e.remove())
          if (track.kind === 'video') setHasRemoteVideo(Boolean(remote.current?.querySelector('video')))
        })
        r.on(lk.RoomEvent.ParticipantConnected, () => { if (live) { setPhase('connected'); stopRing() } })
        r.on(lk.RoomEvent.ParticipantDisconnected, (_p: RemoteParticipant) => { if (live) onEnd() })
        r.on(lk.RoomEvent.Reconnecting, () => setPhase('reconnecting'))
        r.on(lk.RoomEvent.Reconnected, () => setPhase('connected'))
        r.on(lk.RoomEvent.Disconnected, () => { if (live && room.current === r) onEnd() })
        await r.connect(t.url, t.token)
        if (!live) { void r.disconnect(); return }
        r.remoteParticipants.forEach(p => p.trackPublications.forEach(pub => { if (pub.track) attach(pub.track as never) }))
        await r.localParticipant.setMicrophoneEnabled(true)
        if (call.kind === 'video') {
          await r.localParticipant.setCameraEnabled(true)
          const camTrack = [...r.localParticipant.trackPublications.values()].find(p => p.kind === 'video')?.track
          if (camTrack && local.current) { const el = (camTrack as unknown as { attach: () => HTMLMediaElement }).attach(); el.className = 'call-self'; el.setAttribute('playsinline', ''); local.current.replaceChildren(el) }
        }
        setPhase(r.remoteParticipants.size ? 'connected' : 'ringing')
      } catch (e) {
        if (!live) return
        const m = errMsg(e); setErr(/configured|set up/i.test(m) ? 'Calls are not set up yet. Ask the VYBE team to finish the LiveKit setup.' : m); setPhase('error')
      }
    })()
    // Nobody picked up within a minute: stop calling.
    const giveUp = isCaller ? window.setTimeout(() => { if (live && !room.current?.remoteParticipants.size) { toast('No answer'); onEnd() } }, 62_000) : 0
    return () => { live = false; stopRing(); window.clearTimeout(giveUp); const r = room.current; room.current = null; void r?.disconnect(); remote.current?.replaceChildren() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (phase !== 'connected') return; const t = window.setInterval(() => setSecs(s => s + 1), 1000); return () => window.clearInterval(t) }, [phase])

  const toggleMic = async () => { await room.current?.localParticipant.setMicrophoneEnabled(!mic); setMic(m => !m) }
  const toggleCam = async () => {
    const r = room.current; if (!r) return
    await r.localParticipant.setCameraEnabled(!cam); setCam(c => !c)
    if (!cam) { const t = [...r.localParticipant.trackPublications.values()].find(p => p.kind === 'video')?.track; if (t && local.current) { const el = (t as unknown as { attach: () => HTMLMediaElement }).attach(); el.className = 'call-self'; local.current.replaceChildren(el) } }
  }
  const toggleShare = () => shareScreen(room.current, sharing, setSharing)
  const status = phase === 'connected' ? clock(secs) : phase === 'ringing' ? (isCaller ? 'Calling…' : 'Connecting…') : phase === 'reconnecting' ? 'Reconnecting…' : phase === 'error' ? err : 'Connecting…'

  return (
    <div className="call" role="dialog" aria-modal="true" aria-label={`Call with ${name}`}>
      <div ref={remote} className="call-remote" />
      {!hasRemoteVideo && (
        <div className="call-id"><Avatar size="lg" path={peer?.avatar_path} uid={peer?.id} name={name} /><h2>{name}</h2><p role="status" aria-live="polite">{status}</p>{call.encrypted && <p className="call-lock"><Lock size={14} aria-hidden /> Secure call · encrypted on your devices</p>}</div>
      )}
      {hasRemoteVideo && <p className="call-chip" role="status">{call.encrypted && <Lock size={12} aria-hidden />} {name} · {status}</p>}
      {sharing && <p className="call-chip call-chip-low" role="status">You are sharing your screen</p>}
      {call.kind === 'video' && phase !== 'error' && <div ref={local} className={`call-local${cam ? '' : ' off'}`} aria-label="Your camera" />}
      <div className="call-bar">
        <button className={`call-btn${mic ? '' : ' off'}`} aria-pressed={!mic} aria-label={mic ? 'Mute microphone' : 'Unmute microphone'} onClick={toggleMic} disabled={phase === 'error'}>{mic ? <Mic size={24} /> : <MicOff size={24} />}</button>
        {call.kind === 'video' && <button className={`call-btn${cam ? '' : ' off'}`} aria-pressed={!cam} aria-label={cam ? 'Turn camera off' : 'Turn camera on'} onClick={toggleCam} disabled={phase === 'error'}>{cam ? <Video size={24} /> : <VideoOff size={24} />}</button>}
        {canShareScreen() && <ShareButton sharing={sharing} onClick={toggleShare} disabled={phase !== 'connected'} />}
        <button className="call-btn decline" aria-label="End call" onClick={onEnd}><PhoneOff size={26} /></button>
      </div>
    </div>
  )
}

/** Live screen sharing: the browser asks which screen, window or tab; nothing is recorded or stored. */
async function shareScreen(r: LkRoom | null, sharing: boolean, set: (v: boolean) => void) {
  if (!r) return
  try { await r.localParticipant.setScreenShareEnabled(!sharing, { audio: false }); set(!sharing) }
  catch (e) { if (!/NotAllowed|Permission|denied|cancel/i.test(String((e as Error)?.name) + String((e as Error)?.message))) toast(errMsg(e)) }   // picking nothing is not an error
}
function ShareButton({ sharing, onClick, disabled }: { sharing: boolean; onClick: () => void; disabled?: boolean }) {
  return <button className={`call-btn${sharing ? ' off' : ''}`} aria-pressed={sharing} aria-label={sharing ? 'Stop sharing your screen' : 'Share your screen'} onClick={onClick} disabled={disabled}>{sharing ? <MonitorX size={24} /> : <MonitorUp size={24} />}</button>
}

type Lk = typeof import('livekit-client')
/** One person's square in a group call: their camera (or their initial), their sound, and a mic-off mark. */
function Tile({ p, lk, self, version }: { p: Participant; lk: Lk; self?: boolean; version: number }) {
  const v = useRef<HTMLVideoElement>(null), a = useRef<HTMLAudioElement>(null)
  const cam = p.getTrackPublication(lk.Track.Source.Camera)
  const mic = p.getTrackPublication(lk.Track.Source.Microphone)
  const camOn = Boolean(cam?.track && !cam.isMuted)
  // Attach once per track (not on every update): LiveKit's adaptive streaming pauses video it thinks nobody is watching, so the
  // element stays in the layout at full size and is only covered by the avatar while the camera is off.
  const vt = cam?.track, at = self ? undefined : mic?.track
  useEffect(() => { const el = v.current; if (!vt || !el) return; vt.attach(el); return () => { vt.detach(el) } }, [vt])
  useEffect(() => { const el = a.current; if (!at || !el) return; at.attach(el); return () => { at.detach(el) } }, [at])
  void version
  const name = self ? 'You' : p.name || 'Someone'
  return (
    <figure className={`gcall-tile${p.isSpeaking ? ' speaking' : ''}`} aria-label={name}>
      <video ref={v} className={self ? 'call-self' : ''} playsInline muted autoPlay aria-hidden={!camOn} />
      {!camOn && <span className="gcall-cover"><Avatar size="lg" uid={self ? undefined : p.identity} name={name} /></span>}
      {!self && <audio ref={a} autoPlay />}
      <figcaption>{mic?.isMuted || !mic ? <MicOff size={12} aria-label="microphone off" /> : null} {name}</figcaption>
    </figure>
  )
}
function ScreenStage({ p, lk, version }: { p: Participant; lk: Lk; version: number }) {
  const v = useRef<HTMLVideoElement>(null)
  const pub = p.getTrackPublication(lk.Track.Source.ScreenShare)
  const st = pub?.track
  useEffect(() => { const el = v.current; if (!st || !el) return; st.attach(el); return () => { st.detach(el) } }, [st])
  void version
  return <div className="gcall-stage"><video ref={v} playsInline autoPlay muted aria-label={`${p.isLocal ? 'Your' : `${p.name || 'Someone'}’s`} shared screen`} /></div>
}

/**
 * Group call (migration 95): up to 8 people on video, 16 on voice, in a group chat. Leaving does not end it for the others;
 * it ends when the last person leaves. Not end-to-end encrypted (LiveKit's transport encryption only).
 */
function GroupCallScreen({ call, title, uid, onEnd }: { call: CallRow; title: string; uid: string; onEnd: () => void }) {
  const room = useRef<LkRoom | null>(null)
  const [lk, setLk] = useState<Lk | null>(null)
  const [phase, setPhase] = useState<'connecting' | 'connected' | 'reconnecting' | 'error'>('connecting')
  const [err, setErr] = useState('')
  const [mic, setMic] = useState(true)
  const [cam, setCam] = useState(call.kind === 'video')
  const [sharing, setSharing] = useState(false)
  const [secs, setSecs] = useState(0)
  const [version, setVersion] = useState(0)
  const bump = useCallback(() => setVersion(n => n + 1), [])

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const t = await callFunction<{ token: string; url: string }>('livekit-token', { call_id: call.id })
        if (!t?.token || !t?.url) throw new Error('Calls are not set up yet.')
        const m = await import('livekit-client')
        const r = new m.Room({ adaptiveStream: true, dynacast: true, disconnectOnPageLeave: true, audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        room.current = r
        for (const ev of [m.RoomEvent.ParticipantConnected, m.RoomEvent.ParticipantDisconnected, m.RoomEvent.TrackSubscribed, m.RoomEvent.TrackUnsubscribed,
          m.RoomEvent.TrackMuted, m.RoomEvent.TrackUnmuted, m.RoomEvent.LocalTrackPublished, m.RoomEvent.LocalTrackUnpublished, m.RoomEvent.ActiveSpeakersChanged]) r.on(ev, bump)
        r.on(m.RoomEvent.LocalTrackUnpublished, pub => { if (pub.source === m.Track.Source.ScreenShare) setSharing(false) })
        r.on(m.RoomEvent.Reconnecting, () => setPhase('reconnecting'))
        r.on(m.RoomEvent.Reconnected, () => setPhase('connected'))
        r.on(m.RoomEvent.Disconnected, () => { if (live && room.current === r) onEnd() })
        await r.connect(t.url, t.token)
        if (!live) { void r.disconnect(); return }
        setLk(m)
        await r.localParticipant.setMicrophoneEnabled(true)
        if (call.kind === 'video') await r.localParticipant.setCameraEnabled(true).catch(() => setCam(false))
        setPhase('connected'); bump()
      } catch (e) {
        if (!live) return
        const m = errMsg(e); setErr(/configured|set up/i.test(m) ? 'Calls are not set up yet. Ask the VYBE team to finish the LiveKit setup.' : m); setPhase('error')
      }
    })()
    return () => { live = false; const r = room.current; room.current = null; void r?.disconnect() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (phase !== 'connected') return; const t = window.setInterval(() => setSecs(s => s + 1), 1000); return () => window.clearInterval(t) }, [phase])

  const r = room.current
  const people: Participant[] = r && lk ? [r.localParticipant, ...r.remoteParticipants.values()] : []
  const sharer = lk ? people.find(p => p.getTrackPublication(lk.Track.Source.ScreenShare)?.track) : undefined
  const toggleMic = async () => { await r?.localParticipant.setMicrophoneEnabled(!mic); setMic(x => !x) }
  const toggleCam = async () => { await r?.localParticipant.setCameraEnabled(!cam).catch(e => toast(errMsg(e))); setCam(x => !x) }
  const status = phase === 'connected' ? `${people.length} in call · ${clock(secs)}` : phase === 'reconnecting' ? 'Reconnecting…' : phase === 'error' ? err : 'Connecting…'
  void uid

  return (
    <div className="call gcall" role="dialog" aria-modal="true" aria-label={`Group call in ${title}`}>
      <header className="gcall-head"><Users size={16} aria-hidden /><b>{title}</b><span role="status" aria-live="polite">{status}</span></header>
      {sharer && lk && <ScreenStage p={sharer} lk={lk} version={version} />}
      {lk && people.length > 0 && (
        <div className={`gcall-grid n${Math.min(people.length, 9)}${sharer ? ' strip' : ''}`}>
          {people.map(p => <Tile key={p.identity} p={p} lk={lk} self={p.isLocal} version={version} />)}
        </div>
      )}
      {phase === 'connected' && people.length === 1 && <p className="gcall-wait">Waiting for others to join…</p>}
      {phase === 'error' && <p className="gcall-wait" role="alert">{err}</p>}
      <div className="call-bar">
        <button className={`call-btn${mic ? '' : ' off'}`} aria-pressed={!mic} aria-label={mic ? 'Mute microphone' : 'Unmute microphone'} onClick={toggleMic} disabled={phase === 'error'}>{mic ? <Mic size={24} /> : <MicOff size={24} />}</button>
        {call.kind === 'video' && <button className={`call-btn${cam ? '' : ' off'}`} aria-pressed={!cam} aria-label={cam ? 'Turn camera off' : 'Turn camera on'} onClick={toggleCam} disabled={phase === 'error'}>{cam ? <Video size={24} /> : <VideoOff size={24} />}</button>}
        {canShareScreen() && <ShareButton sharing={sharing} onClick={() => shareScreen(room.current, sharing, setSharing)} disabled={phase !== 'connected'} />}
        <button className="call-btn decline" aria-label="Leave call" onClick={onEnd}><PhoneOff size={26} /></button>
      </div>
    </div>
  )
}
