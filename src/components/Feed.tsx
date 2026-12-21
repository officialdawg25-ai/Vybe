import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { primeStream } from '../lib/stream'
import type { Post } from '../lib/types'
import { PAGE, cursorOf } from '../lib/posts'
import { primeSignedUrls } from '../lib/media'
import { markFirstPost, record } from '../lib/metrics'
import { supabase } from '../lib/supabase'
import { appendPage, olderThanPage, pagePaths, prefetchMargin, videoPaths, readFeed, reconcile, withConfirmed, writeFeed } from '../lib/feedCache'
import { PostCard } from './PostCard'
import { useAds, type AdItem } from './useAds'
import { adSlot } from '../lib/sponsor'
import { Empty, ErrorState, Spinner, errMsg } from '../ui'
import { usePullToRefresh } from '../lib/pullRefresh'
import { useOnline } from '../lib/offlineMode'
import { arrange, mergeOrder, seenPosts, type ShuffleContext } from '../lib/feedShuffle'

/** Who is reading and what VYBE knows about them, for the shuffled order (lib/feedShuffle). */
export interface ShuffleBy { uid: string | null | undefined; friends?: string[] | null; creators?: { id: string; score: number }[] | null }

/** Of these post ids, the ones the viewer may still see (RLS decides). Null when the check itself failed. */
async function stillVisible(ids: string[]): Promise<Set<string> | null> {
  if (!ids.length) return new Set()
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from('posts').select('id').in('id', ids.slice(i, i + 100))
    if (error) return null
    for (const r of data ?? []) out.add(r.id as string)
  }
  return out
}

/**
 * Cursor-paginated list. `load(cursor)` returns the next page of posts (newest first).
 *
 * With a `cacheKey`, coming back to the feed shows the last snapshot (and scroll position) immediately and refreshes from the
 * server in the background; the server's answer replaces the snapshot, keeping older posts only if they are still visible.
 * The next page is fetched before you reach the end (less eagerly on data saver). `refreshOn` names a window event that
 * re-checks the server (e.g. tapping the VYBE logo while already on Home); so do pulling down at the top of a cached feed
 * and returning to the app after five minutes or more (lib/pullRefresh). `prepend` is a post the server just confirmed.
 * `after(i)` renders something (a suggestion rail) after the i-th post.
 */
export function Feed({ load, deps, prepend, empty, cacheKey, refreshOn, after, ads, hidden, shuffle }: {
  load: (cursor?: string) => Promise<Post[]>
  deps: unknown[]
  prepend?: Post | null
  empty: { title: string; text: string; action?: ReactNode }
  cacheKey?: string
  refreshOn?: string
  after?: (index: number) => ReactNode
  /** Show this member's boosted posts (clearly labelled "Sponsored") at fixed slots between posts. */
  ads?: 'home' | 'discover'
  /** Posts the reader hid, said they're not interested in, or whose author they muted (lib/feedPrefs): kept out of view. */
  hidden?: (p: Post) => boolean
  /** Show posts in a shuffled order with new, unseen posts first (lib/feedShuffle). Paging still follows the server's order. */
  shuffle?: ShuffleBy
}) {
  // Hidden or muted from a post's menu during this visit: gone straight away (the server keeps it for next time).
  const [gone, setGone] = useState<{ ids: Set<string>; authors: Set<string> }>({ ids: new Set(), authors: new Set() })
  const snap = readFeed(cacheKey)
  const [posts, setPosts] = useState<Post[]>(() => withConfirmed(snap?.posts ?? [], prepend))
  const [loading, setLoading] = useState(!snap)
  const [refreshing, setRefreshing] = useState(false)
  const [more, setMore] = useState(false)
  const [done, setDone] = useState(snap?.done ?? false)
  const [error, setError] = useState('')
  const gen = useRef(0)                       // bumps on every refresh, so a late answer never overwrites a newer one
  const latest = useRef({ posts, done })
  latest.current = { posts, done }
  const confirmed = useRef(prepend)
  confirmed.current = prepend
  const sentinel = useRef<HTMLDivElement>(null)
  const adQ = useAds(ads)
  const [adItems, setAdItems] = useState<AdItem[]>([])
  useEffect(() => { if (adQ.data) setAdItems(adQ.data) }, [adQ.data])
  const failed = useRef<'first' | 'next'>('first')

  // The order on screen. Kept while the reader comes and goes (so the scroll position still points at the same post) and
  // drawn again on a fresh visit, a pull to refresh or a tap on the logo; posts that arrive later are placed in it.
  const [order, setOrder] = useState<string[] | null>(() => (shuffle ? snap?.order ?? null : null))
  const redraw = useRef(false)
  const by = useRef(shuffle)
  by.current = shuffle
  const context = (): ShuffleContext => {
    const s = by.current
    return { now: Date.now(), uid: s?.uid, seen: seenPosts(s?.uid), friends: new Set(s?.friends ?? []), creators: new Map((s?.creators ?? []).map(c => [c.id, c.score])) }
  }
  const shuffling = Boolean(shuffle)
  useLayoutEffect(() => {
    if (!shuffling) return
    setOrder(cur => {
      if (!posts.length) return cur
      if (!cur || redraw.current) { redraw.current = false; return arrange(posts, context()).map(p => p.id) }
      const known = new Set(cur)
      if (cur.length === posts.length && posts.every(p => known.has(p.id))) return cur
      return mergeOrder(cur, posts, context()).map(p => p.id)
    })
  }, [posts, shuffling]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (() => {
    if (!order) return posts
    const byId = new Map(posts.map(p => [p.id, p]))
    const list = order.map(id => byId.get(id)).filter((p): p is Post => Boolean(p))
    if (list.length === posts.length) return list
    const ordered = new Set(order)
    return [...posts.filter(p => !ordered.has(p.id)), ...list]
  })()
  const latestOrder = useRef(order)
  latestOrder.current = order

  const first = useCallback(() => {
    const id = ++gen.current
    const had = latest.current.posts
    if (had.length) setRefreshing(true); else setLoading(true)
    setError('')
    ;(async () => {
      const t0 = performance.now()
      const fresh = await load()
      record('feed_first_page_ms', performance.now() - t0)          // field timing (migration 97)
      // One batched signing call for the page's pictures, started now but not waited for: the posts (text, names,
      // layout) render straight away and each picture picks up its signed address as soon as the batch answers.
      void primeSignedUrls(pagePaths(fresh))
      primeStream(videoPaths(fresh))
      const recheck = olderThanPage(fresh, had, PAGE)
      const visible = recheck.length ? await stillVisible(recheck) : new Set<string>()
      if (id !== gen.current) return
      const list = withConfirmed(reconcile(fresh, had, visible ?? new Set(), PAGE), confirmed.current)
      setPosts(list)
      setDone(fresh.length < PAGE)
    })().catch(e => { if (id === gen.current) { failed.current = 'first'; setError(errMsg(e)) } })   // keeps whatever is on screen
      .finally(() => { if (id === gen.current) { setLoading(false); setRefreshing(false) } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => { first(); return () => { gen.current++ } }, [first])
  useEffect(() => { if (prepend) setPosts(p => withConfirmed(p, prepend)) }, [prepend])
  useEffect(() => { if (posts.length) markFirstPost() }, [posts.length])

  // Pull down at the top (touch), or come back after a while in the background: re-check without blanking the feed.
  const { pull, armed } = usePullToRefresh(useCallback(() => { redraw.current = true; first() }, [first]), Boolean(cacheKey))
  const online = useOnline()

  // Re-check the server on request (logo tap on Home), without blanking the feed.
  useEffect(() => {
    if (!refreshOn) return
    const on = () => { redraw.current = true; first() }
    window.addEventListener(refreshOn, on)
    return () => window.removeEventListener(refreshOn, on)
  }, [refreshOn, first])

  const next = useCallback(async () => {
    const { posts: cur, done: finished } = latest.current
    if (more || finished || !cur.length || navigator.onLine === false) return
    const id = gen.current
    setMore(true)
    try {
      const t0 = performance.now()
      const p = await load(cursorOf(cur[cur.length - 1]))
      record('feed_next_page_ms', performance.now() - t0)
      void primeSignedUrls(pagePaths(p))
      primeStream(videoPaths(p))
      if (id !== gen.current) return
      setPosts(c => appendPage(c, p))
      setDone(p.length < PAGE)
    } catch (e) { if (id === gen.current) { failed.current = 'next'; setError(errMsg(e)) } } finally { setMore(false) }
  }, [load, more])

  // Fetch the next page before the reader gets there.
  useEffect(() => {
    const el = sentinel.current
    if (!el || done || loading || typeof IntersectionObserver !== 'function') return
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) void next() }, { rootMargin: prefetchMargin() })
    io.observe(el)
    return () => io.disconnect()
  }, [next, done, loading, posts.length])

  // Keep the snapshot current while the feed is open (not only when leaving it), so an app that is closed or killed still
  // opens with these posts (Home is also kept on the device for offline use, lib/feedCache).
  useEffect(() => {
    if (!cacheKey || !posts.length) return
    const k = window.setTimeout(() => writeFeed(cacheKey, { posts, done, scrollY: window.scrollY, order: latestOrder.current ?? undefined }), 1000)
    return () => window.clearTimeout(k)
  }, [cacheKey, posts, done, order])
  // Remember the feed and where the reader was, and put them back on return.
  useEffect(() => () => writeFeed(cacheKey, { ...latest.current, scrollY: window.scrollY, order: latestOrder.current ?? undefined }), [cacheKey])
  useLayoutEffect(() => { if (snap?.scrollY) window.scrollTo(0, snap.scrollY) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <Spinner />
  if (error && !posts.length) return <ErrorState message={online ? error : 'You’re offline, and nothing from this feed is saved on this device yet. It loads when you’re back online.'} onRetry={first} />
  if (!posts.length) return <Empty title={empty.title} action={empty.action}>{empty.text}</Empty>
  return (
    <div aria-busy={refreshing || undefined}>
      {pull > 0 && !refreshing && <div className="feed-pull" style={{ height: pull }} aria-hidden><span className={armed ? 'armed' : ''}>{armed ? 'Release to refresh' : 'Pull to refresh'}</span></div>}
      {refreshing && <div className="feed-refresh" role="status">Checking for new posts…</div>}
      {(() => {
        // Computed once per render, not once per row: ads never repeat a post that is already in the feed.
        const here = new Set(posts.map(x => x.id))
        const freeAds = adItems.filter(x => !here.has(x.post.id))
        return shown.map((p, i) => (
        <Fragment key={p.id}>
          {!(hidden?.(p) || gone.ids.has(p.id) || gone.authors.has(p.author)) && <PostCard post={p}
            onChange={n => setPosts(cur => cur.map(x => (x.id === n.id ? n : x)))}
            onDeleted={id => setPosts(cur => cur.filter(x => x.id !== id))}
            onHidden={() => setGone(g => ({ ...g, ids: new Set(g.ids).add(p.id) }))}
            onMuted={a => setGone(g => ({ ...g, authors: new Set(g.authors).add(a) }))} />}
          {after?.(i)}
          {(() => {
            const k = adSlot(i)
            const it = k >= 0 ? freeAds[k] : undefined
            return it ? <PostCard key={`ad-${it.ad.id}`} post={it.post} ad={it.ad}
              onChange={n => setAdItems(cur => cur.map(x => (x.post.id === n.id ? { ...x, post: n } : x)))}
              onDeleted={id => setAdItems(cur => cur.filter(x => x.post.id !== id))}
              onHidden={() => setAdItems(cur => cur.filter(x => x.ad.id !== it.ad.id))} /> : null
          })()}
        </Fragment>
      ))
      })()}
      {error && online && <p className="error" role="alert">{error} <button className="linklike" onClick={() => { setError(''); if (failed.current === 'next') void next(); else first() }}>Try again</button></p>}
      {!done && online && <div ref={sentinel} style={{ textAlign: 'center', padding: 16 }}><button className="btn" onClick={() => void next()} disabled={more}>{more ? 'Loading…' : 'Load more'}</button></div>}
    </div>
  )
}

/** Videos on a page of posts (asked about together: which have an adaptive Stream copy). */
