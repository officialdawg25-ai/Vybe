import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Ban, CalendarCheck, Camera, ChevronLeft, EllipsisVertical, Heart, Images, Link2, MessageCircle, Pencil, Play, Settings2, Share2, SquarePlus, Sparkles, ChevronRight } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../auth/AuthProvider'
import { useAsync } from '../lib/hooks'
import { useChromeless } from '../lib/chrome'
import { loadRelations } from '../lib/friends'
import { MOTION_MAX_SECONDS, checkAvatarFile, readClip, saveAvatar, saveCover, saveMotionAvatar } from '../lib/avatar'
import { compactNumber, getProfileDetails, isVerified, profileStats } from '../lib/social'
import { isMissingSchema } from '../lib/tickets'
import { FriendButton } from '../components/FriendButton'
import { FollowButton } from '../components/discover/FollowButton'
import { ReportSheet } from '../components/Report'
import { ConfirmSheet } from '../components/ConfirmSheet'
import { ConnectionsSheet } from '../components/ConnectionsSheet'
import { ImageCropper } from '../components/ImageCropper'
import { DetailsCard } from '../components/ProfileDetails'
import { VerifiedBadge } from '../components/VerifiedBadge'
import { CreatorWork, useCreatorPage } from '../components/CreatorWork'
import { publishedReleases } from '../lib/music'
import { OPEN_TO, getCreatorDisciplines, listPortfolio } from '../lib/creator'
import CollabSheet from '../components/profile/CollabSheet'
import WorkSheet from '../components/profile/WorkSheet'
import MoreSheet from '../components/profile/MoreSheet'
import { workLabel } from '../components/profile/workKinds'
import type { CollabType } from '../lib/collab'
import { Avatar, Empty, ErrorState, Spinner, errMsg, toast, useSigned, useSignedState } from '../ui'
import type { Profile } from '../lib/types'
import { PersonalWorld } from '../components/PersonalWorld'
import { Portrait, ProfileNav, ProfileSheet, type Tab } from '../components/profile/Identity'
import { PUBLIC_ORIGIN } from '../lib/native'
import { playSound } from '../lib/sounds'
import { inviteToCreate, modeOf } from '../lib/experience'
import { CreatorInvite } from '../components/profile/CreatorInvite'
import '../creator.css'

const OPEN_LABEL: Record<string, string> = Object.fromEntries(OPEN_TO.map(([k, l]) => [k, l.toLowerCase()]))
const COLS = 'id,username,display_name,bio,avatar_path,location,interests,dm_policy'
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** VYBE Identity: the portrait (ringed when there are live memories) between followers and following, the name and bio, the
 *  actions, then World, Content and About. Everything else opens when asked. */
export default function ProfilePage() {
  const { username } = useParams()
  const [params, setParams] = useSearchParams()
  const { uid, refreshProfile, profile: me } = useAuth()
  const nav = useNavigate()
  useChromeless()
  const [report, setReport] = useState(false)
  const [blocking, setBlocking] = useState(false)
  const [people, setPeople] = useState<'followers' | 'following' | 'friends' | null>(null)
  const [sheet, setSheet] = useState<'interest' | 'open' | 'work' | null>(null)
  const [collab, setCollab] = useState<{ start?: CollabType } | null>(null)
  const gridTop = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState(false)
  // A profile opens on the person's world. The section is in the address (?tab=), so links keep working and coming back
  // returns to it; switching replaces the address, so Back leaves the profile rather than stepping through sections.
  const asked = params.get('tab')
  const tab: Tab = asked === 'posts' || asked === 'shots' || asked === 'tagged' || asked === 'about' || asked === 'work' ? asked : 'world'
  const setTab = (t: Tab) => setParams(q => { const n = new URLSearchParams(q); if (t === 'world') n.delete('tab'); else n.set('tab', t); return n }, { replace: true })
  const [crop, setCrop] = useState<{ file: File; kind: 'avatar' | 'cover' } | null>(null)
  const avatarIn = useRef<HTMLInputElement>(null), coverIn = useRef<HTMLInputElement>(null)
  const viewAs = params.get('as') === 'public' ? 'public' : params.get('as') === 'friend' ? 'friend' : null

  const prof = useAsync(async () => {
    const run = (cols: string) => supabase.from('profiles').select(cols).eq('username', (username ?? '').toLowerCase()).maybeSingle()
    let { data, error } = await run(`${COLS},cover_path,verified_until,follow_policy,avatar_motion_path`)
    if (error && isMissingSchema(error)) ({ data, error } = await run(`${COLS},cover_path,verified_until,follow_policy`))
    if (error && isMissingSchema(error)) ({ data, error } = await run(COLS))
    if (error) throw error
    return data as unknown as Profile | null
  }, [username])
  const p = prof.data
  const rel = useAsync(async () => (await loadRelations(uid!)).get(p?.id ?? ''), [uid, p?.id])
  const stats = useAsync(() => (p ? profileStats(p.id) : Promise.resolve(null)), [p?.id])
  const details = useAsync(() => (p ? getProfileDetails(p.id, p.id === uid ? viewAs : null) : Promise.resolve(null)), [p?.id, viewAs])
  const creatorPage = useCreatorPage(p?.id)
  // What the one "work" button can open. Only what this viewer may actually see is counted.
  const facts = useAsync(async () => {
    if (!p || !creatorPage.data) return null
    const [releases, mine, pieces] = await Promise.all([publishedReleases(p.id).catch(() => []), getCreatorDisciplines(p.id).catch(() => []), listPortfolio(p.id).catch(() => [])])
    return { releases: releases.length, disciplines: mine.map(m => m.discipline), pieces: pieces.length }
  }, [p?.id, Boolean(creatorPage.data)])
  const memories = useAsync(async () => {
    if (!p) return { live: [] as { id: string; seen: boolean }[], hl: [] as { id: string; kind: string; media_path: string | null; text_body: string; bg: string; highlight_title: string | null }[] }
    const [live, hl] = await Promise.all([supabase.rpc('author_memories', { p_author: p.id, p_highlights: false }), supabase.rpc('author_memories', { p_author: p.id, p_highlights: true })])
    return { live: (Array.isArray(live.data) ? live.data : []) as { id: string; seen: boolean }[], hl: (Array.isArray(hl.data) ? hl.data : []) as { id: string; kind: string; media_path: string | null; text_body: string; bg: string; highlight_title: string | null }[] }
  }, [p?.id])
  const cover = useSignedState(p?.cover_path, { pin: true }).url          // pinned: the cover is there on every visit (lib/media)
  const motion = useSigned(p?.avatar_motion_path)
  const art = useSigned(p?.avatar_path)
  const [busy, setBusy] = useState(false)
  const [liking, setLiking] = useState(false)
  useEffect(() => { document.title = p ? `${p.display_name || p.username} · VYBE` : 'Profile · VYBE' }, [p])

  if (prof.loading) return <Spinner />
  if (prof.error) return <ErrorState message={prof.error} onRetry={prof.reload} />
  if (!p) return <Empty title="Profile not found">This person doesn't exist or isn't available to you.</Empty>
  const mine = p.id === uid
  const preview = mine && viewAs
  const owner = mine && !preview
  const name = p.display_name || p.username
  const s = stats.data
  const live = memories.data?.live ?? []
  const hasStory = live.length > 0
  const link = details.data?.links?.[0]

  const like = async (on: boolean) => {
    setLiking(true)
    const { error } = on ? await supabase.from('profile_likes').insert({ user_id: uid, profile_id: p.id })
      : await supabase.from('profile_likes').delete().eq('user_id', uid!).eq('profile_id', p.id)
    if (error && error.code !== '23505') toast(errMsg(error)); else playSound(on ? 'like' : 'unlike')
    stats.reload(); setLiking(false)
  }
  const message = async () => {
    const { data, error } = await supabase.rpc('start_dm', { other: p.id })
    if (error) return toast(errMsg(error))
    nav(`/app/messages/${data}`)
  }
  const block = async () => {
    const { error } = await supabase.from('blocks').insert({ blocker: uid, blocked: p.id })
    if (error) return toast(errMsg(error))
    toast('Blocked'); nav('/app', { replace: true })
  }
  const share = async () => { const url = `${PUBLIC_ORIGIN}/app/u/${p.username}`; if (navigator.share) { try { await navigator.share({ url, title: name }) } catch { /* dismissed */ } } else { await navigator.clipboard.writeText(url); toast('Profile link copied') } }
  const pickImage = async (kind: 'avatar' | 'cover', f?: File) => {
    if (!f) return
    if (kind === 'cover' && !/^image\/(jpeg|png|webp)$/.test(f.type)) return toast('A cover is a photo: choose a JPG, PNG or WebP image.')
    const bad = checkAvatarFile(f); if (bad) return toast(bad)
    if (kind === 'avatar' && f.type.startsWith('video/')) {                    // a short clip: still frame for the app, the clip for this screen
      setBusy(true)
      try {
        const { seconds, poster } = await readClip(f)
        if (seconds > MOTION_MAX_SECONDS) throw new Error(`Choose a clip of about 5 seconds (yours is ${Math.round(seconds)} s).`)
        await saveMotionAvatar(uid!, f, poster, { avatar: p!.avatar_path, motion: p!.avatar_motion_path })
        await refreshProfile(); prof.reload(); toast('Profile clip updated')
      } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
      return
    }
    if (kind === 'avatar' && f.type === 'image/gif') {                         // a GIF is kept as it is (cropping would flatten it)
      setBusy(true)
      try { await saveAvatar(uid!, f, p!.avatar_path); await refreshProfile(); prof.reload(); toast('Photo updated') } catch (e) { toast(errMsg(e)) } finally { setBusy(false) }
      return
    }
    setCrop({ file: f, kind })
  }
  const doneCrop = async (f: File) => {
    const k = crop!.kind; setCrop(null)
    try { if (k === 'avatar') await saveAvatar(uid!, f, p.avatar_path); else await saveCover(uid!, f, p.cover_path); await refreshProfile(); prof.reload(); toast(k === 'avatar' ? 'Photo updated' : 'Cover updated') } catch (e) { toast(errMsg(e)) }
  }
  const avatarTap = () => { if (hasStory) nav(`/app/memories/${p.id}`); else if (owner) avatarIn.current?.click() }

  const avatarMedia = (
    <span className="pf-av-media">
      <Avatar size="lg" path={p.avatar_path} name={name} />
      {motion && !reduced() && <video className="pf-av-video" src={motion} poster={art ?? undefined} muted loop autoPlay playsInline preload="auto" aria-hidden />}
    </span>
  )
  const mineInterests = Array.isArray(me?.interests) ? me.interests : []
  const openTo = creatorPage.data?.open_to ?? []
  const bookable = openTo.includes('bookings')
  const asking = rel.data?.status === 'pending' && !rel.data.outgoing
  const first = name.split(' ')[0]
  const myMode = modeOf(me?.intents)
  const work = facts.data ? workLabel(facts.data, first, mine) : null
  // Work belongs to people with a creator page, and to an owner who chose to build one.
  const hasWork = Boolean(creatorPage.data) || (owner && (myMode === 'share' || myMode === 'pro'))
  const openPeople = (k: 'followers' | 'following') => setPeople(k)
  return (
    <div className="igprof pf">
      <div className={`pid-top${cover ? ' has-cover' : ''}`}>
        <div className="pid-back" style={cover ? { backgroundImage: `url(${cover})` } : undefined} aria-hidden />
        <header className="pid-bar">
          <button className="pid-ib" aria-label="Back" onClick={() => (window.history.length > 1 ? nav(-1) : nav('/app'))}><ChevronLeft size={24} /></button><span className="grow" />
          {owner || preview
            ? <>{owner && <button className="pid-ib" aria-label={cover ? 'Change cover photo' : 'Add a cover photo'} title={cover ? 'Change cover photo' : 'Add a cover photo'} onClick={() => coverIn.current?.click()}><Camera size={22} /></button>}
                <Link className="pid-ib" to="/app/create" aria-label="Create a post"><SquarePlus size={22} /></Link>
                <Link className="pid-ib" to="/app/profile/settings" aria-label="Profile settings"><Settings2 size={22} /></Link></>
            : <button className="pid-ib" aria-label="More options" onClick={() => setMenu(true)}><EllipsisVertical size={22} /></button>}
        </header>
      </div>
      {preview && <div className="notice prof-as" role="status"><span>Viewing your profile as <b>{viewAs === 'public' ? 'the public' : 'a friend'}</b>.</span><button className="btn sm" onClick={() => setParams({}, { replace: true })}>Exit</button></div>}

      <section className="pf-card" aria-label="Profile">
        <Portrait followers={s ? s.followers : null} following={s ? s.following : null} onOpen={openPeople}>
          <button className={`ig-ring pf-ring${hasStory ? (live.some(m => !m.seen) && !mine ? ' new' : ' seen') : ''}${busy ? ' busy' : ''}`} onClick={avatarTap} disabled={busy} aria-label={hasStory ? `View ${mine ? 'your' : `${name}'s`} memories` : owner ? 'Change profile photo' : `${name}'s photo`}>
            {avatarMedia}
          </button>
          {owner && <button className="ig-plus pf-av-plus" aria-label="Change profile picture, GIF or short clip" onClick={() => avatarIn.current?.click()}><Camera size={14} strokeWidth={2.4} /></button>}
        </Portrait>
        <h1 className="pf-name">{name}<VerifiedBadge profile={p} size={20} /></h1>
        {isVerified(p) && <p className="pf-paid">Blue tick: paid, identity not checked</p>}
        {s?.likes != null && (s.likes > 0 || !mine) && (mine
          ? <p className="pf-likes"><Heart size={13} aria-hidden /> {compactNumber(s.likes)} {s.likes === 1 ? 'like' : 'likes'}</p>
          : <button type="button" className="pf-likes" onClick={() => setSheet('interest')} aria-haspopup="dialog"><Heart size={13} aria-hidden /> {compactNumber(s.likes)} {s.likes === 1 ? 'like' : 'likes'}</button>)}
        {p.bio && <p className="pf-bio">{p.bio}</p>}
        {link && <a className="igbio-link" href={link.url} target="_blank" rel="noopener noreferrer nofollow ugc"><Link2 size={14} aria-hidden /> {link.label || link.url.replace(/^https:\/\//, '')}</a>}
        {!preview && (mine
          ? <div className="pid-actions" role="group" aria-label="Your profile">
              <Link className="pid-act primary" to="/app/profile/edit"><Pencil size={16} aria-hidden /> Edit</Link>
              <span className="pid-right"><button className="pid-act" onClick={share}><Share2 size={16} aria-hidden /> Share</button></span>
            </div>
          : <div className="pid-actions" role="group" aria-label={`Connect with ${name}`}>
              {bookable && <Link className="pid-act primary" to={`/app/book/${p.username}`} aria-label={`Book ${name}`}><CalendarCheck size={16} aria-hidden /> Book</Link>}
              <span className="pid-right">
                <button className={`pid-act${bookable ? '' : ' primary'}`} onClick={message} aria-label={`Chat with ${name}`}><MessageCircle size={16} aria-hidden /> Chat</button>
                <button className={`pid-act pf-heart${s?.i_like ? ' on' : ''}`} onClick={() => setSheet('interest')} aria-haspopup="dialog" aria-label={asking ? `Interest. ${name} sent you a friend request` : 'Interest'}>
                  <Heart size={20} aria-hidden />{asking && <i aria-hidden />}</button>
              </span>
            </div>)}
        {(openTo.length > 0 || work) && (
          <div className="pf-strip">
            {openTo.length > 0 && <button type="button" className="pf-cell pf-open" onClick={() => setSheet('open')} aria-haspopup="dialog">
              <small><i aria-hidden /> Open to</small><b className="clamp-1">{openTo.map(o => OPEN_LABEL[o] ?? o).join(', ')}</b></button>}
            {work && <button type="button" className="pf-cell pf-work" onClick={() => setSheet('work')} aria-haspopup="dialog">
              <Sparkles size={16} aria-hidden /><b className="clamp-1">{work}</b><ChevronRight size={16} aria-hidden /></button>}
          </div>
        )}
      </section>

      {(memories.data?.hl.length ?? 0) > 0 && (
        <section aria-label="Highlights" className="prof-hl"><ul className="hscroll">{memories.data!.hl.map(h => <li key={h.id}><HighlightTile h={h} authorId={p.id} /></li>)}</ul></section>
      )}

      <ProfileNav tab={tab} onTab={setTab} posts={s?.posts ?? null} work={hasWork} />

      <div ref={gridTop} className="pf-grid-top" />
      {tab === 'posts' && owner && !creatorPage.loading && inviteToCreate(myMode, Boolean(creatorPage.data), s?.posts ?? 0) && <CreatorInvite />}
      {tab === 'about' && (
        <div className="prof-side igpad" aria-label="About">
          <p className="pid-facts">@{p.username}{s && s.friends > 0 ? ` · ${compactNumber(s.friends)} ${s.friends === 1 ? 'friend' : 'friends'}` : ''}</p>
          {details.loading ? <Spinner /> : <DetailsCard d={details.data} interests={p.interests} empty={owner ? 'Add your details from Edit profile.' : `${name} hasn’t shared details with you.`} />}
          {owner && <Link className="btn" to="/app/profile/edit">Edit details</Link>}
        </div>
      )}
      {tab === 'work' && (creatorPage.loading ? <Spinner /> : creatorPage.data ? <CreatorWork userId={p.id} name={name} owner={owner} username={p.username} />
        : <Empty title={owner ? 'Show your work' : 'No work here yet'} action={owner ? <Link className="btn primary" to="/app/hq">Open Creator HQ</Link> : undefined}>{owner ? 'Set up your creator page to add projects and services.' : `${name} hasn’t shared work you can see.`}</Empty>)}
      {tab === 'world' && <PersonalWorld userId={p.id} username={p.username} name={name} avatar={p.avatar_path} owner={owner} mine={mineInterests}
        sells={facts.data && (facts.data.disciplines.some(x => x === 'photographer' || x === 'visual-artist' || x === 'illustrator')) ? `/app/u/${p.username}?tab=work` : null} />}
      {tab !== 'about' && tab !== 'work' && tab !== 'world' && <Grid authorId={p.id} kind={tab} publicOnly={Boolean(preview && viewAs === 'public')} owner={owner} name={name} />}

      {sheet === 'interest' && !mine && (
        <ProfileSheet title={`You and ${first}`} onClose={() => setSheet(null)}>
          {s?.likes != null && <button type="button" className={`btn pf-like${s.i_like ? ' on' : ''}`} aria-pressed={Boolean(s.i_like)} disabled={liking} onClick={() => void like(!s.i_like)}>
            <Heart size={18} aria-hidden fill={s.i_like ? 'currentColor' : 'none'} /> {s.i_like ? 'You like this profile' : `Like ${first}’s profile`} <small>{compactNumber(s.likes)}</small></button>}
          {s?.follows_me && <p className="t-meta">{first} follows you.</p>}
          {asking && <p className="t-meta" role="status">{name} sent you a friend request.</p>}
          <div className="pid-two">
            <FollowButton type="profile" id={p.id} following={Boolean(s?.i_follow)} onChange={() => stats.reload()} label={name} size="md" idleText={s?.follows_me ? 'Follow back' : 'Follow'} />
            <FriendButton name={name} other={p.id} rel={rel.data ?? undefined} onChanged={() => { rel.reload(); stats.reload() }} />
          </div>
          <Link className="btn" to={`/app/u/${p.username}?w=common`}>See your common ground</Link>
          <Link className="btn" to={rel.data?.status === 'accepted' ? `/app/plans?new=1&invite=${p.id}` : '/app/plans?new=1'}>{rel.data?.status === 'accepted' ? 'Invite to a plan' : 'Plan something'}</Link>
        </ProfileSheet>
      )}
      {sheet === 'open' && (
        <ProfileSheet title="Availability" onClose={() => setSheet(null)}>
          {openTo.length > 0 ? <ul className="pid-list">{openTo.map(o => <li key={o}>{OPEN_TO.find(x => x[0] === o)?.[1] ?? o}</li>)}</ul> : <p className="t-meta">{name} hasn’t said they’re available for anything yet.</p>}
          
          {bookable && !mine && <Link className="btn primary" to={`/app/book/${p.username}`}>Book {first}</Link>}
          {creatorPage.data && <Link className="btn" to={`/app/u/${p.username}?tab=work`}>See their work</Link>}
        </ProfileSheet>
      )}
      {sheet === 'work' && facts.data && <WorkSheet userId={p.id} username={p.username} name={name} mine={mine} bookable={bookable} facts={facts.data}
        onCollab={start => { setSheet(null); window.setTimeout(() => setCollab({ start }), 60) }} onClose={() => setSheet(null)} />}
      {menu && <MoreSheet userId={p.id} username={p.username} name={name} friend={rel.data?.status === 'accepted'} bookable={bookable} hasWork={Boolean(creatorPage.data)} onClose={() => setMenu(false)}
        onCollab={() => { setMenu(false); window.setTimeout(() => setCollab({}), 60) }} onReport={() => { setMenu(false); window.setTimeout(() => setReport(true), 60) }} onBlock={() => { setMenu(false); window.setTimeout(() => setBlocking(true), 60) }} />}
      {collab && <CollabSheet userId={p.id} name={name} types={creatorPage.data?.collab_types ?? []} start={collab.start} onClose={() => setCollab(null)} />}
      {people && <ConnectionsSheet userId={p.id} name={name} kind={people} me={uid ?? null} onKind={setPeople} onClose={() => setPeople(null)} />}
      {report && <ReportSheet target={{ type: 'profile', id: p.id }} onClose={() => setReport(false)} />}
      {blocking && <ConfirmSheet title="Block" icon={<Ban size={26} />} lead={`Block @${p.username}?`} confirmLabel={`Block @${p.username}`} onClose={() => setBlocking(false)} onConfirm={block}
        points={['They won’t be able to find you, see your posts or memories, or message you.', 'You won’t see their content either, and any friendship or follow between you is removed.', 'They are not told. You can unblock them any time in Settings.']} />}
      {crop && <ImageCropper file={crop.file} shape={crop.kind} onCancel={() => setCrop(null)} onDone={doneCrop} />}
      <input ref={avatarIn} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" onChange={e => { void pickImage('avatar', e.target.files?.[0]); e.target.value = '' }} />
      <input ref={coverIn} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={e => { void pickImage('cover', e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}

function HighlightTile({ h, authorId }: { h: { id: string; kind: string; media_path: string | null; text_body: string; bg: string; highlight_title: string | null }; authorId: string }) {
  const url = useSigned(h.kind === 'photo' ? h.media_path : null)
  return (
    <Link to={`/app/memories/${authorId}?h=1&m=${h.id}`} className="hl" aria-label={`Highlight ${h.highlight_title ?? ''}`}>
      <span className="hl-art" style={url ? { backgroundImage: `url(${url})` } : { background: 'linear-gradient(160deg, #7a5cff, #3b2a8f)' }}>{h.kind === 'video' && <Play size={18} fill="currentColor" aria-hidden />}</span>
      <span className="hl-label clamp-1">{h.highlight_title || 'Highlight'}</span>
    </Link>
  )
}

interface Cell { id: string; body: string; created_at: string; media_path: string | null; media_type: string | null; post_media?: { path: string; type: 'image' | 'video'; sort: number; poster_path?: string | null; display_path?: string | null }[]; reactions?: { count: number }[] }
const CELL = 'id,body,created_at,media_path,media_type,reactions(count)'

/** The media grid: posts (text posts get a text tile), shots (videos) or posts the person is tagged in. Counts are real reaction counts. */
function Grid({ authorId, kind, publicOnly, owner, name }: { authorId: string; kind: 'posts' | 'shots' | 'tagged'; publicOnly: boolean; owner: boolean; name: string }) {
  const list = useAsync(async () => {
    // Gallery with stills (posters, display copies: migrations 20 and 25), without them, or none on an older database.
    const fetchCells = async (gallery: string | null) => {
      const cols = gallery ? `${CELL},post_media(${gallery})` : CELL
      if (kind === 'tagged') {
        const r = await supabase.from('post_tags').select(`post_id,posts!inner(${cols})`).eq('user_id', authorId).limit(90)
        return { data: ((r.data ?? []) as unknown as { posts: Cell }[]).map(x => x.posts), error: r.error }
      }
      let q = supabase.from('posts').select(cols).eq('author', authorId).order('created_at', { ascending: false }).limit(90)
      if (publicOnly) q = q.eq('visibility', 'public')
      if (kind === 'shots') q = q.eq('media_type', 'video')
      const r = await q
      return { data: (r.data ?? []) as unknown as Cell[], error: r.error }
    }
    let r = await fetchCells('path,type,sort,poster_path,display_path')
    if (r.error && isMissingSchema(r.error)) r = await fetchCells('path,type,sort,poster_path')
    if (r.error && isMissingSchema(r.error)) r = await fetchCells('path,type,sort')
    if (r.error && isMissingSchema(r.error)) r = kind === 'tagged' ? { data: [], error: null } : await fetchCells(null)
    if (r.error) throw r.error
    return r.data.sort((a, b) => b.created_at.localeCompare(a.created_at))
  }, [authorId, kind, publicOnly])
  if (list.loading) return <Spinner />
  if (list.error) return <ErrorState message={list.error} onRetry={list.reload} />
  if (!list.data?.length) {
    return (
      <div className="igempty">
        <Empty title={kind === 'posts' ? (owner ? 'Create your first post' : 'No posts yet') : kind === 'shots' ? 'No shots yet' : 'No tagged posts'}
          action={owner && kind !== 'tagged' ? <Link className="btn primary" to="/app/create">Create a post</Link> : undefined}>
          {kind === 'posts' ? (owner ? 'Give this space some love.' : `${name} hasn’t shared anything you can see yet.`) : kind === 'shots' ? 'Short videos from posts appear here.' : 'Posts friends tag this person in appear here.'}
        </Empty>
      </div>
    )
  }
  return <ul className={`shots${kind === 'shots' ? ' tall' : ''}`} aria-label={kind}>{list.data.map(c => <li key={c.id}><Tile c={c} tall={kind === 'shots'} /></li>)}</ul>
}

function Tile({ c, tall }: { c: Cell; tall: boolean }) {
  const first: NonNullable<Cell['post_media']>[number] | { path: string; type: 'image' | 'video'; poster_path?: undefined; display_path?: undefined } | null =
    c.post_media?.length ? [...c.post_media].sort((a, b) => a.sort - b.sort)[0] : c.media_path && c.media_type ? { path: c.media_path, type: c.media_type as 'image' | 'video' } : null
  // A tile is small: a photo's display copy, or a video's poster, instead of the original file (a video otherwise loads its first frame).
  const still = first ? (first.type === 'image' ? first.display_path : first.poster_path) ?? null : null
  const url = useSigned(still ?? first?.path)
  const multi = (c.post_media?.length ?? 0) > 1
  const likes = c.reactions?.[0]?.count ?? 0
  return (
    <Link to={`/app/posts/${c.id}`} className={`shot${tall ? ' v' : ''}`} aria-label={first ? (first.type === 'video' ? 'Open video post' : 'Open photo post') : 'Open post'}>
      {!first ? <span className="shot-text clamp-4">{c.body}</span>
        : !url ? <span className="skeleton" style={{ position: 'absolute', inset: 0 }} />
        : first.type === 'video' && !still ? <video src={`${url}#t=0.1`} preload="metadata" muted playsInline aria-hidden /> : <img src={url} alt="" loading="lazy" decoding="async" />}
      {multi && <span className="shot-multi" aria-label="Several photos"><Images size={16} /></span>}
      {first?.type === 'video' && !multi && <span className="shot-multi" aria-label="Video"><Play size={16} fill="currentColor" /></span>}
      {likes > 0 && <span className="shot-likes"><Heart size={14} fill="currentColor" aria-hidden /> {compactNumber(likes)}</span>}
    </Link>
  )
}
