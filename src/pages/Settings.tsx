import { useEffect, useRef, useState } from 'react'
import { myAffinity, setLearning } from '../lib/engagement'
import { forgetOne, recConfig, resetRecommendations, setPersonal } from '../lib/recs'
import { ACTION_LABEL, appeal, mySafety, reasonLabel, type MyItem } from '../lib/safety'
import { timeAgo } from '../lib/format'
import { Collapse } from '../components/Collapse'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { signOutThisTab } from '../lib/session'
import { useAuth } from '../auth/AuthProvider'
import { useAsync, useSubmit } from '../lib/hooks'
import { INTERESTS } from '../lib/friends'
import { checkAvatarFile, saveAvatar } from '../lib/avatar'
import { nameHint, nameLockedUntil } from '../lib/profile'
import { ImageCropper } from '../components/ImageCropper'
import { setSoundsEnabled, soundsEnabled, playSound } from '../lib/sounds'
import { setShowActive, showActive } from '../lib/presence'
import { describeTest, disablePush, enablePush, lastPushError, pushState, sendTestPush, type PushState } from '../lib/push'
import { Avatar, Field, Spinner, ThemeChoice, errMsg, toast } from '../ui'
import type { PublicProfile } from '../lib/types'
import { setDataMode, useDataMode, usePolicy, type DataMode } from '../lib/dataMode'
import { feedSoundPref, setFeedSoundPref } from '../lib/feedSound'

const NOTIF_TYPES: [string, string][] = [
  ['friend_request', 'Friend requests'], ['friend_accepted', 'Accepted friend requests'], ['reaction', 'Likes on my posts'],
  ['comment', 'Comments on my posts'], ['comment_reply', 'Replies to my comments'], ['comment_mention', 'Mentions of me in comments'], ['discussion_invite', 'Invitations into conversations'], ['event_invite', 'Plan invitations'], ['rsvp', 'RSVPs to my plans'], ['community_join', 'Community join activity'],
  ['new_event', 'New events from people, pages and communities I follow'], ['event_update', 'Changes or cancellations to events I’m going to'], ['live_started', 'Event broadcasts going live'],
]

export default function Settings() {
  const [staff, setStaff] = useState(false)
  useEffect(() => { supabase.rpc('is_staff').then(({ data }) => setStaff(Boolean(data))) }, [])
  const { uid, profile, refreshProfile, session } = useAuth()
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [bio, setBio] = useState('')
  const [location, setLocation] = useState('')
  const [interests, setInterests] = useState<string[]>([])
  const [dm, setDm] = useState<'friends' | 'everyone'>('friends')
  const [prefs, setPrefs] = useState<Record<string, boolean>>({})
  const [busy, submit] = useSubmit()
  const [sounds, setSounds] = useState(soundsEnabled)
  const [active, setActive] = useState(showActive)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    document.title = 'Settings · VYBE'
    if (profile) { setName(profile.display_name); setBio(profile.bio); setLocation(profile.location ?? ''); setInterests(profile.interests); setDm(profile.dm_policy); setPrefs(profile.notif_prefs ?? {}) }
  }, [profile])

  const blocked = useAsync(async () => {
    const { data: b, error } = await supabase.from('blocks').select('blocked')
    if (error) throw error
    const ids = (b ?? []).map(x => x.blocked)
    if (!ids.length) return [] as PublicProfile[]
    // profiles RLS hides blocked accounts in both directions, so fall back to a placeholder row to keep unblock possible.
    const { data } = await supabase.from('profiles').select('id,username,display_name,avatar_path').in('id', ids)
    const found = (data ?? []) as PublicProfile[]
    return ids.map(id => found.find(f => f.id === id) ?? ({ id, username: 'unavailable', display_name: 'Blocked account', avatar_path: null } as PublicProfile))
  }, [])

  const save = () => submit(async () => {
    const { error } = await supabase.from('profiles').update({ ...(name.trim().slice(0, 60) !== profile?.display_name ? { display_name: name.trim().slice(0, 60) } : {}), bio: bio.trim(), location: location.trim() || null, interests, dm_policy: dm, notif_prefs: prefs }).eq('id', uid!)
    if (error) return toast(errMsg(error))
    await refreshProfile(); toast('Saved')
  })
  const [cropping, setCropping] = useState<File | null>(null)
  const pick = (f?: File) => { if (!f) return; const bad = checkAvatarFile(f); if (bad) toast(bad); else setCropping(f) }
  const avatar = (f: File) => submit(async () => {
    setCropping(null)
    try { await saveAvatar(uid!, f, profile?.avatar_path); await refreshProfile(); toast('Photo updated') } catch (e) { toast(errMsg(e)) }
  })
  const unblock = async (id: string) => { const { error } = await supabase.from('blocks').delete().eq('blocker', uid!).eq('blocked', id); if (error) toast(errMsg(error)); else blocked.reload() }
  const signOut = async () => { if (await signOutThisTab()) nav('/', { replace: true }) }
  const exportData = () => submit(async () => {
    const [p, posts, saves, ev] = await Promise.all([
      supabase.rpc('my_profile').then(r => (r.error || !r.data || Array.isArray(r.data) ? supabase.from('profiles').select('*').eq('id', uid!).single() : r)),
      supabase.from('posts').select('*').eq('author', uid!),
      supabase.from('saves').select('*'),
      supabase.from('events').select('*').eq('host', uid!),
    ])
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), email: session?.user.email, profile: p.data, posts: posts.data, saves: saves.data, plans_hosted: ev.data }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'vybe-export.json'; a.click(); URL.revokeObjectURL(a.href)
  })
  const del = async () => {
    if (prompt('This permanently deletes your account and content. Type DELETE to confirm.') !== 'DELETE') return
    const { error } = await supabase.rpc('delete_my_account')
    if (error) return toast(errMsg(error))
    await supabase.auth.signOut({ scope: 'local' }); nav('/', { replace: true })
  }

  if (!profile) return <Spinner />
  const nameLock = nameLockedUntil(profile)
  return (
    <div className="stack" style={{ gap: 32 }}>
      <h1 className="t-title">Settings</h1>
      <nav aria-label="More" className="chips">
        <Link className="chip" to="/app/profile/edit">Edit profile</Link>
        <Link className="chip" to="/app/profile/settings">Profile settings</Link>
        <Link className="chip" to="/app/hq">Creator HQ</Link>
        <Link className="chip" to="/app/industry">Industry</Link>
        <Link className="chip" to="/app/live">Live</Link>
        <Link className="chip" to="/org">Organization portal</Link>
        <Link className="chip" to="/app/settings/chat-security">Chat security</Link>
        <Link className="chip" to="/terms">Terms of Service</Link>
        <Link className="chip" to="/privacy">Privacy Policy</Link>
        <Link className="chip" to="/legal">All policies</Link>
        {staff && <Link className="chip" to="/admin">Admin portal</Link>}
      </nav>
      <section aria-labelledby="s-profile">
        <h2 id="s-profile" className="t-section" style={{ marginBottom: 12 }}>Profile</h2>
        <div className="row" style={{ marginBottom: 16 }}>
          <Avatar size="lg" path={profile.avatar_path} name={profile.display_name || profile.username} />
          <input ref={file} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif" onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} />
          <button className="btn sm" onClick={() => file.current?.click()}>Change photo</button>
        </div>
        <Field id="st-dn" label="Display name" hint={nameHint(nameLock)}><input id="st-dn" className="input" value={name} maxLength={60} disabled={Boolean(nameLock)} onChange={e => setName(e.target.value)} /></Field>
        <Field id="st-user" label="Username" hint="Usernames are permanent for now."><input id="st-user" className="input" value={`@${profile.username}`} disabled /></Field>
        <Field id="st-bio" label="Bio"><textarea id="st-bio" className="textarea" value={bio} maxLength={500} onChange={e => setBio(e.target.value)} /></Field>
        <Field id="st-loc" label="City or area"><input id="st-loc" className="input" value={location} maxLength={120} onChange={e => setLocation(e.target.value)} /></Field>
        <div className="field"><span id="st-int" style={{ fontWeight: 600, fontSize: '.875rem' }}>Interests</span>
          <Collapse title="Choose interests" summary={interests.length ? `${interests.length} selected` : 'None yet'}>
            <div className="chips" role="group" aria-labelledby="st-int">{INTERESTS.map(i => <button key={i} className="chip" aria-pressed={interests.includes(i)} onClick={() => setInterests(c => c.includes(i) ? c.filter(x => x !== i) : c.length < 20 ? [...c, i] : c)}>{i}</button>)}</div>
          </Collapse></div>
        <h2 className="t-section" style={{ margin: '24px 0 12px' }}>Privacy</h2>
        <Field id="st-dm" label="Who can message you" hint="Blocked people can never message you, whatever this is set to.">
          <select id="st-dm" className="select" value={dm} onChange={e => setDm(e.target.value as 'friends' | 'everyone')}><option value="friends">Friends only</option><option value="everyone">Anyone on VYBE</option></select>
        </Field>
        {profile && 'share_activity' in profile && <ShareActivity uid={uid!} initial={(profile as { share_activity?: boolean }).share_activity !== false} />}
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 16px' }}>
          <legend className="t-section" style={{ margin: '24px 0 8px' }}>Notifications</legend>
          <PushSwitch />
          {NOTIF_TYPES.map(([key, label]) => (
            <label key={key} className="row" style={{ minHeight: 44 }}>
              <input type="checkbox" checked={prefs[key] !== false} onChange={e => setPrefs(p => ({ ...p, [key]: e.target.checked }))} /> <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <button className="btn primary" disabled={busy} onClick={save}>Save changes</button>
      </section>
      <section aria-labelledby="s-look">
        <h2 id="s-look" className="t-section" style={{ marginBottom: 12 }}>Appearance &amp; sound</h2>
        <ThemeChoice />
        <label className="row" style={{ minHeight: 44, marginTop: 8 }}>
          <input type="checkbox" checked={sounds} onChange={e => { setSounds(e.target.checked); setSoundsEnabled(e.target.checked); if (e.target.checked) playSound('success') }} /> <span>Interface sounds (likes, comments, shares, notifications)</span>
        </label>
        <FeedSoundSwitch />
        <label className="row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={active} onChange={e => { setActive(e.target.checked); setShowActive(e.target.checked) }} /> <span>Show my friends when I’m active (the green dot in Messages)</span>
        </label>
      </section>
      <DataChoice />
      <FeedLearning />
      <AccountStatus />
      <section aria-labelledby="s-blocked">
        <h2 id="s-blocked" className="t-section">Blocked accounts</h2>
        {blocked.loading ? <Spinner /> : !blocked.data?.length ? <p className="t-support" style={{ marginTop: 8 }}>You haven't blocked anyone.</p> : (
          <div className="list">{blocked.data.map(b => <div key={b.id} className="item row"><Avatar path={b.avatar_path} name={b.display_name} /><span className="grow">{b.display_name}</span><button className="btn sm" onClick={() => unblock(b.id)}>Unblock</button></div>)}</div>
        )}
      </section>
      <section aria-labelledby="s-account">
        <h2 id="s-account" className="t-section" style={{ marginBottom: 8 }}>Account</h2>
        <p className="t-support" style={{ marginBottom: 12 }}>Signed in as {session?.user.email}</p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn" onClick={signOut}>Sign out</button>
          <button className="btn" onClick={exportData} disabled={busy}>Export my data</button>
          <button className="btn danger" onClick={del}>Delete account</button>
        </div>
      </section>
      {cropping && <ImageCropper file={cropping} onCancel={() => setCropping(null)} onDone={avatar} />}
    </div>
  )
}

const MODES: { id: DataMode; label: string; text: string }[] = [
  { id: 'auto', label: 'Automatic', text: 'Adapts to your connection and device.' },
  { id: 'high', label: 'High quality', text: 'Best picture: photos as uploaded, and Full HD live when your device can capture it.' },
  { id: 'saver', label: 'Data saver', text: 'Feed videos start when you tap them, live video is lighter, and less is loaded ahead.' },
  { id: 'device', label: 'Device saver', text: 'For older phones: one video at a time and lighter live video.' },
]
/** Data & video, for this device only (a phone and a laptop usually want different things). */
function DataChoice() {
  const mode = useDataMode()
  const p = usePolicy()
  return (
    <section aria-labelledby="s-data">
      <h2 id="s-data" className="t-section" style={{ marginBottom: 4 }}>Data &amp; video</h2>
      <p className="t-meta" style={{ marginBottom: 10 }}>On this device only.</p>
      <div className="data-modes" role="radiogroup" aria-labelledby="s-data">
        {MODES.map(m => (
          <label key={m.id} className={`data-mode${mode === m.id ? ' on' : ''}`}>
            <input type="radio" name="data-mode" checked={mode === m.id} onChange={() => setDataMode(m.id)} />
            <span><b>{m.label}</b><span className="t-meta">{m.text}</span></span>
          </label>
        ))}
      </div>
      {mode === 'auto' && (p.saver || p.lowEnd) && <p className="t-meta" style={{ marginTop: 8 }}>Right now this works as {p.saver ? 'Data saver (your browser asked to save data or the connection is slow)' : 'Device saver (this device has little memory)'}.</p>}
    </section>
  )
}

const RAIL_NAME: Record<string, string> = { people: 'People to follow', reels: 'Reels', memories: 'Memories', plans: 'Plans near you', artists: 'Artists', communities: 'Communities',
  live: 'Upcoming lives', trending: 'Trending events', recaps: 'Recaps', opportunities: 'Opportunities' }
/** What VYBE learned from your taps (migration 75): only you can see it; switching it off also forgets it. */
// Trust & Safety (migration 76): what VYBE decided about your posts or account, and appeals.
function AccountStatus() {
  const a = useAsync(mySafety, [])
  const ref = useRef<HTMLElement>(null)
  useEffect(() => { if (location.hash === '#account-status' && a.data) ref.current?.scrollIntoView({ block: 'start' }) }, [a.data])
  const d = a.data
  const active = d?.restrictions.filter(r => !r.lifted && r.kind !== 'warning' && (!r.ends_at || Date.parse(r.ends_at) > Date.now())) ?? []
  return (
    <section aria-labelledby="s-status" id="account-status" ref={ref}>
      <h2 id="s-status" className="t-section" style={{ marginBottom: 4 }}>Account status</h2>
      <p className="t-meta" style={{ marginBottom: 10 }}>Decisions about your posts, comments or account, and your appeals. Read the <Link to="/guidelines">Community Guidelines</Link>.</p>
      {a.loading ? <Spinner /> : !d ? <p className="t-meta">Not available yet.</p> : <>
        {active.length > 0 ? active.map(r => (
          <p key={r.id} className="notice t-danger">{r.kind === 'suspend' ? 'Your account is suspended' : 'Posting is paused on your account'}{r.ends_at ? ` until ${new Date(r.ends_at).toLocaleDateString()}` : ''} — {reasonLabel(r.reason)}.{r.note ? ` ${r.note}` : ''}</p>
        )) : <p className="t-meta">Your account is in good standing.</p>}
        {d.pending > 0 && <p className="t-meta">{d.pending} of your posts {d.pending === 1 ? 'is' : 'are'} being checked. Only you can see {d.pending === 1 ? 'it' : 'them'} until then.</p>}
        {d.items.length > 0 && <ul className="mod-items">{d.items.map(it => <MyDecision key={it.decision} it={it} done={a.reload} />)}</ul>}
      </>}
    </section>
  )
}

function MyDecision({ it, done }: { it: MyItem; done: () => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    try { await appeal(it.decision, text); toast('Appeal sent. A different person will review it.'); setOpen(false); done() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const what = it.entity_type === 'profile' ? 'Your account' : it.entity_type === 'comment' ? 'Your comment' : 'Your post'
  return (
    <li className="mod-item">
      <p><b>{ACTION_LABEL[it.action] ?? it.action}</b> · {what} · {timeAgo(it.at)}{it.auto ? ' · automatic' : ''}</p>
      <p className="t-meta">{reasonLabel(it.reason)}{it.note ? ` — ${it.note}` : ''}</p>
      {it.excerpt && <p className="t-meta clamp-2">“{it.excerpt}”</p>}
      {it.entity_type === 'post' && <Link className="t-meta" to={`/app/posts/${it.entity_id}`}>Open the post</Link>}
      {it.appeal ? <p className="t-meta">Appeal: {it.appeal.status === 'open' ? 'waiting for review' : it.appeal.status === 'overturned' ? 'accepted' : 'decision kept'}{it.appeal.response ? ` — ${it.appeal.response}` : ''}</p>
        : it.can_appeal && (open ? (
          <div className="stack" style={{ gap: 6 }}>
            <label className="field"><span>Why should we look again?</span><textarea rows={3} maxLength={1000} value={text} onChange={e => setText(e.target.value)} /></label>
            <div className="row"><button className="btn sm" onClick={() => setOpen(false)}>Cancel</button><button className="btn sm primary" disabled={busy || text.trim().length < 10} onClick={send}>Send appeal</button></div>
          </div>) : <button className="btn sm" onClick={() => setOpen(true)}>Appeal</button>)}
    </li>
  )
}

function FeedLearning() {
  const a = useAsync(() => myAffinity(true), [])
  const [busy, setBusy] = useState(false)
  const flip = async (on: boolean) => { setBusy(true); try { await setLearning(on); await a.reload() } catch (e) { toast(errMsg(e)) } finally { setBusy(false) } }
  const d = a.data
  const rails = d ? Object.entries(d.rails).filter(([, v]) => Math.abs(v) >= 0.25).sort((x, y) => y[1] - x[1]) : []
  const more = d?.creators.filter(c => c.score > 0).slice(0, 5) ?? [], less = d?.creators.filter(c => c.score < 0).slice(0, 5) ?? []
  return (
    <section aria-labelledby="s-learn">
      <h2 id="s-learn" className="t-section" style={{ marginBottom: 4 }}>Your feed</h2>
      <p className="t-meta" style={{ marginBottom: 10 }}>VYBE learns from what you open, hide, like and watch to the end, so Home and Reels show more of what you enjoy. Only you can see this. It fades over a few weeks.</p>
      {a.loading ? <Spinner /> : !d ? <p className="t-meta">Not available yet.</p> : <>
        <label className="row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={!d.off} disabled={busy} onChange={e => void flip(e.target.checked)} /> <span>Learn from what I tap and watch</span>
        </label>
        {d.off ? <p className="t-meta">Off. Nothing is learned, and what was learned before has been forgotten.</p>
          : !rails.length && !more.length && !less.length ? <p className="t-meta">Nothing learned yet.</p>
          : <dl className="learn-list">
              {rails.length > 0 && <div><dt>On Home</dt><dd>{rails.map(([k, v]) => `${RAIL_NAME[k] ?? k} ${v > 0 ? 'more' : 'less'}`).join(' · ')}</dd></div>}
              {more.length > 0 && <div><dt>More from</dt><dd className="learn-chips">{more.map(c => <Forget key={c.id} label={`@${c.username ?? '…'}`} onForget={() => forget(c.id)} />)}</dd></div>}
              {less.length > 0 && <div><dt>Less from</dt><dd className="learn-chips">{less.map(c => <Forget key={c.id} label={`@${c.username ?? '…'}`} onForget={() => forget(c.id)} />)}</dd></div>}
            </dl>}
        {!d.off && (rails.length > 0 || more.length > 0 || less.length > 0) && <button className="btn sm" disabled={busy} onClick={async () => { await flip(false); await flip(true); toast('Forgotten. VYBE starts learning again from now.') }}>Forget what VYBE learned</button>}
      </>}
      <Personalisation />
    </section>
  )
  async function forget(id: string) {
    setBusy(true)
    try { await forgetOne('creator', id); await a.reload(); toast('Forgotten') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
}

function Forget({ label, onForget }: { label: string; onForget: () => void }) {
  return <span className="learn-chip">{label}<button type="button" className="linklike" aria-label={`Forget ${label}`} onClick={onForget}>Forget</button></span>
}

/** Personalisation per surface, and resetting everything recommendations know (migration 98). */
function Personalisation() {
  const c = useAsync(() => recConfig(true), [])
  const [busy, setBusy] = useState(false)
  const flip = async (surface: 'home' | 'discover', on: boolean) => {
    setBusy(true)
    try { await setPersonal(surface, on); await c.reload(); toast(on ? 'Personalised again' : 'Not personalised') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const reset = async () => {
    if (!window.confirm('Reset your recommendations? VYBE forgets what it learned, the suggestions you hid and what you were shown. Posts you hid or people you muted or blocked stay that way.')) return
    setBusy(true)
    try { await resetRecommendations(); await c.reload(); toast('Reset. Recommendations start fresh from now.') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
  }
  const d = c.data
  return (
    <div className="stack" style={{ gap: 4, marginTop: 14 }}>
      <h3 className="t-name">Recommendations</h3>
      <p className="t-meta">Turn personalisation off to see what everyone nearby sees: no ranking by your interests, friends or what VYBE learned.</p>
      {!d ? <Spinner /> : <>
        <label className="row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={d.personal_home} disabled={busy} onChange={e => void flip('home', e.target.checked)} /> <span>Personalise suggestions on Home</span>
        </label>
        <label className="row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={d.personal_discover} disabled={busy} onChange={e => void flip('discover', e.target.checked)} /> <span>Personalise Trending in Discover</span>
        </label>
        <button className="btn sm" style={{ justifySelf: 'start' }} disabled={busy} onClick={() => void reset()}>Reset all recommendations</button>
      </>}
    </div>
  )
}

/** Phone notifications for this phone (Android app only). The choices below still decide which kinds you get. */
function PushSwitch() {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { void pushState().then(setState) }, [])
  if (!state || state === 'unsupported') return null
  if (state === 'update') return <p className="t-meta" style={{ margin: '0 0 8px' }}>Push notifications need the latest VYBE app for Android. <Link to="/download">Download the update</Link>, install it over this one (you stay signed in), then turn them on here.</p>
  const change = async (on: boolean) => {
    setBusy(true)
    try { if (on) { await enablePush(); toast('Push notifications are on for this phone.') } else await disablePush() }
    catch (e) { toast((e as Error).message) }
    finally { setState(await pushState()); setBusy(false) }
  }
  return (
    <>
      <label className="row" style={{ minHeight: 44 }}>
        <input type="checkbox" checked={state === 'on'} disabled={busy || state === 'blocked'} onChange={e => void change(e.target.checked)} />
        <span>Push notifications on this phone</span>
      </label>
      {state === 'blocked' && <p className="t-meta" style={{ margin: '0 0 8px' }}>Notifications are blocked for VYBE. Allow them in your phone settings (Apps → VYBE → Notifications), then come back here.</p>}
      {state !== 'on' && lastPushError() && <p className="error" role="alert" style={{ margin: '0 0 8px' }}>Last attempt: {lastPushError()}</p>}
      {state === 'on' && <PushTestButton />}
    </>
  )
}

/** Sends a real push to this member's phones through Firebase and says exactly what happened. */
function PushTestButton() {
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(0)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const test = async () => {
    setBusy(true); setResult(null)
    // A few seconds to leave VYBE: Android puts a push in the notification panel only when the app is not on screen.
    for (let n = 5; n > 0; n--) { setCount(n); await new Promise(r => setTimeout(r, 1000)) }
    setCount(0)
    try { const r = await sendTestPush(); setResult({ ok: r.sent > 0, text: describeTest(r) }) }
    catch (e) { setResult({ ok: false, text: (e as Error).message }) }
    finally { setBusy(false) }
  }
  return (
    <div className="stack" style={{ gap: 6, margin: '0 0 12px' }}>
      <button className="btn sm" disabled={busy} onClick={() => void test()}>{count ? `Sending in ${count}…` : busy ? 'Sending…' : 'Send a test notification'}</button>
      <span className="t-meta" aria-live="polite">{count ? 'Go to your home screen now to see it arrive in the notification panel.' : 'It is sent after 5 seconds, so you can leave VYBE and watch the notification panel. If VYBE is open, it shows at the bottom of the screen instead.'}</span>
      {result && <p className={result.ok ? 't-meta' : 'error'} role="status" style={{ margin: 0 }}>{result.text}</p>}
    </div>
  )
}

/** Whether friends see "Thandi reacted" on posts they can already see (migration 80). Saved at once; never shown for members under 18. */
function ShareActivity({ uid, initial }: { uid: string; initial: boolean }) {
  const [on, setOn] = useState(initial)
  const change = async (v: boolean) => {
    setOn(v)
    const { error } = await supabase.from('profiles').update({ share_activity: v }).eq('id', uid)
    if (error) { setOn(!v); toast(errMsg(error)) } else toast(v ? 'Friends can see what you react to.' : 'Your activity is hidden from friends’ feeds.')
  }
  return (
    <label className="row" style={{ minHeight: 44, marginBottom: 12 }}>
      <input type="checkbox" checked={on} onChange={e => void change(e.target.checked)} />
      <span>Show friends when I react to, ripple or add an idea to a post they can see<span className="t-meta" style={{ display: 'block' }}>Only friends, only posts they can already see. Members under 18 are never shown.</span></span>
    </label>
  )
}

/** Feed videos and songs play with sound unless the member turns it off here (this device only). */
function FeedSoundSwitch() {
  const [on, setOn] = useState(feedSoundPref)
  return (
    <label className="row" style={{ minHeight: 44 }}>
      <input type="checkbox" checked={on} onChange={e => { setOn(e.target.checked); setFeedSoundPref(e.target.checked) }} /> <span>Play feed videos with sound</span>
    </label>
  )
}
