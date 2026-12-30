import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CloudOff, Download as DownloadIcon, FileText, HelpCircle, Layers, Loader2, MonitorSmartphone, RefreshCw, Server, ShieldCheck, Smartphone, Sparkles, Wrench, type LucideIcon } from 'lucide-react'
import { VMark } from '../brand/Logo'
import { useAuth } from '../auth/AuthProvider'
import { isNative } from '../lib/native'
import { supabase } from '../lib/supabase'
import { timeAgo } from '../lib/format'
import { Sheet, errMsg, toast } from '../ui'
import { APK_URL, canSelfInstall, cancelDownload, downloadUpdate, installUpdate, nativeDetails, nativeInfo, restartNow, runUpdateCheck, updateStore, type NativeInfo } from '../lib/appUpdate'
import type { ReleaseManifest, Status } from '../lib/releaseManifest'
import { RELEASE_NOTES, type ReleaseNote } from '../lib/releaseNotes'

interface InstallPrompt extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
type Details = Awaited<ReturnType<typeof nativeDetails>>

/**
 * VYBE App Centre (/download; "About the app" in the menu). Everything it says comes from a real check:
 *  - the deployed web build (/version.json) against the one running: new screens arrive by themselves, at most a restart;
 *  - in the Android app, the newest app release (/api/app/release, written and checked by CI) against the installed app's
 *    native layer: a new APK is offered only when the native layer changed, and required only below the minimum supported.
 * A check that fails says so ("couldn't check"), never "up to date". On the website the same page also offers the app.
 */
export default function Download() {
  useEffect(() => { document.title = 'VYBE App Centre' }, [])
  const st = useSyncExternalStore(updateStore.subscribe, updateStore.get)
  const [info, setInfo] = useState<NativeInfo | null>(null)
  const [details, setDetails] = useState<Details>(null)
  const [requests, setRequests] = useState(() => new URLSearchParams(location.search).has('requests'))
  const [reporting, setReporting] = useState<'problem' | 'question' | null>(null)
  useEffect(() => {
    void nativeInfo().then(setInfo); void nativeDetails().then(setDetails)
    // Opening the App Centre checks once; opening it again within a minute shows that result instead of asking again.
    if (!st.result || Date.now() - st.result.at > 60_000) void runUpdateCheck()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const r = st.result

  const [allNotes, setAllNotes] = useState(false)
  const notes = allNotes ? RELEASE_NOTES : RELEASE_NOTES.slice(0, 3)

  return (
    <div className="dl ac">
      <main className="dl-main" id="main">
        <header className="ac-id">
          <VMark size={40} />
          <div>
            <h1>VYBE App Centre</h1>
            <p className="ac-tag">Your VYBE, always evolving.</p>
          </div>
        </header>

        <section className="ac-status" aria-labelledby="ac-st" aria-busy={st.checking}>
          <h2 id="ac-st" className="sr-only">Update status</h2>
          <StatusLine status={st.checking ? 'checking' : r?.status ?? null} />
          {isNative && r?.manifest && (r.native?.kind === 'recommended' || r.native?.kind === 'required') && <NativeUpdate m={r.manifest} required={r.native.kind === 'required'} reason={r.native.reason} installed={info} details={details} />}
          {r?.status === 'restart' && <p className="t-meta">Restarting loads the newest VYBE. You stay signed in, and anything you were writing elsewhere is kept as a draft where VYBE saves drafts.</p>}
          <div className="ac-actions">
            {r?.status === 'restart' && <button className="btn primary" onClick={restartNow}><RefreshCw size={18} aria-hidden /> Restart VYBE</button>}
            <button className={`btn${r?.status === 'restart' || r?.status === 'native-recommended' || r?.status === 'native-required' ? '' : ' primary'}`} disabled={st.checking} onClick={() => void runUpdateCheck()}>
              {st.checking ? <><Loader2 size={18} className="spin" aria-hidden /> Checking…</> : <><RefreshCw size={18} aria-hidden /> Check for updates</>}
            </button>
          </div>
          {r?.manifestStale && <p className="t-meta">VYBE’s release service didn’t answer, so this uses the last release it confirmed.</p>}
        </section>

        {!isNative && <GetTheApp />}

        <section aria-labelledby="ac-ver">
          <h2 id="ac-ver" className="set-group-h t-meta">{isNative ? 'This app' : 'This version'}</h2>
          <dl className="ac-rows ac-card">
            {isNative && <Row k="Installed app" v={info ? `${info.version} (build ${info.build})` : 'Unknown'} />}
            {isNative && <Row k="Latest app" v={r?.manifest ? `${r.manifest.version}${r.native?.kind === 'current' ? ' · no app changes for you' : ''}` : st.checking ? '…' : 'Couldn’t verify'} />}
            {isNative && r?.manifest && r.manifest.min_supported_shell > 1 && <Row k="Minimum supported" v={`0.${r.manifest.min_supported_shell}.x`} />}
            <Row k="Screens and features" v={r ? r.web.kind === 'current' ? 'Newest' : r.web.kind === 'ready' ? 'Newer version ready' : 'Couldn’t verify' : st.checking ? '…' : 'Not checked'} />
            <Row k="Last successful check" v={st.lastSuccessAt ? timeAgo(new Date(st.lastSuccessAt).toISOString()) : 'Never'} />
          </dl>
        </section>

        <section aria-labelledby="ac-new">
          <h2 id="ac-new" className="set-group-h t-meta">What’s new</h2>
          <div className="ac-notes ac-card">{notes.map((n, i) => <Note key={`${n.date}-${n.title}`} n={n} open={i === 0} />)}</div>
          {RELEASE_NOTES.length > 3 && <button className="btn ghost sm ac-all" onClick={() => setAllNotes(v => !v)}>{allNotes ? 'Show fewer' : `See all ${RELEASE_NOTES.length} updates`}</button>}
        </section>

        <section aria-labelledby="ac-more-h">
          <h2 id="ac-more-h" className="set-group-h t-meta">About</h2>
          <div className="ac-card">
            <details className="ac-more">
              <summary><span className="set-ic"><Layers size={20} aria-hidden /></span><span className="grow"><b>How updates work</b><span className="t-meta">Most arrive by themselves</span></span><ChevronDown size={18} className="ac-chev" aria-hidden /></summary>
              <ul className="ac-how">
                <li><Server size={20} aria-hidden /><div><b>On VYBE’s servers</b><p>Backend, security and recommendation changes go live with nothing to install.</p></div></li>
                <li><Sparkles size={20} aria-hidden /><div><b>Over the air</b><p>New screens, features and fixes arrive the next time VYBE opens, or after a restart.</p></div></li>
                <li><Smartphone size={20} aria-hidden /><div><b>New app</b><p>Only changes to the app itself (permissions, camera, sound, icons) need a download. VYBE tells you when and why.</p></div></li>
              </ul>
            </details>
            <details className="ac-more">
              <summary><span className="set-ic"><Wrench size={20} aria-hidden /></span><span className="grow"><b>App information</b><span className="t-meta">Version and support details</span></span><ChevronDown size={18} className="ac-chev" aria-hidden /></summary>
              <dl className="ac-rows">
                <Row k="Version" v={isNative ? info?.version ?? 'Unknown' : `Web · ${__BUILT_AT__ ? new Date(__BUILT_AT__).toLocaleDateString() : 'current'}`} />
                <Row k="Last check" v={st.lastCheckAt ? `${timeAgo(new Date(st.lastCheckAt).toISOString())} · ${STATUS_WORD[st.lastStatus ?? 'unavailable']}` : 'Never'} />
              </dl>
              <div className="ac-support">
                <p className="t-meta">If support asks for technical details, copy them here and paste them into your message. Nothing is sent until you do.</p>
                <button type="button" className="btn ghost sm" onClick={() => copyDetails([
                  isNative && `App ${info?.version ?? '?'} (build ${info?.build ?? '?'}, shell ${info?.shell ?? '?'})`,
                  details && `Android ${details.osVersion} (API ${details.sdk})`,
                  `Web build ${__BUILD_ID__}${r?.deployed && r.deployed.build !== __BUILD_ID__ ? ` (deployed ${r.deployed.build})` : ''}`,
                  `Update service ${!r ? 'not checked' : r.status === 'offline' ? 'offline' : r.status === 'unavailable' ? 'unreachable' : r.manifestStale ? 'reachable, cached release' : 'reachable'}`,
                  details && r?.manifest?.signer_sha256 && `Signing ${details.signer === r.manifest.signer_sha256 ? 'matches' : 'differs'}`,
                  details && `Install permission ${details.canInstall ? 'allowed' : 'asked'}`,
                ])}>Copy details for support</button>
              </div>
            </details>
          </div>
        </section>

        <section aria-labelledby="ac-help">
          <h2 id="ac-help" className="set-group-h t-meta">Help &amp; legal</h2>
          <ul className="ps-list">
            <LinkRow icon={AlertTriangle} label="Report a problem" onClick={() => setReporting('problem')} />
            <LinkRow icon={HelpCircle} label="Contact support" onClick={() => setReporting('question')} />
            <LinkRow icon={FileText} label="Your requests" onClick={() => setRequests(true)} />
            <LinkRow icon={Sparkles} label="Community Guidelines" to="/guidelines" />
            <LinkRow icon={FileText} label="Terms of Service" to="/terms" />
            <LinkRow icon={ShieldCheck} label="Privacy Policy" to="/privacy" />
            <LinkRow icon={MonitorSmartphone} label="Open VYBE" to="/app" />
          </ul>
        </section>
      </main>
      {requests && <Suspense fallback={null}><MyRequests onClose={() => setRequests(false)} /></Suspense>}
      {reporting && <ReportProblem kind={reporting} info={info} details={details} onClose={() => setReporting(null)} />}
    </div>
  )
}

function LinkRow({ icon: Icon, label, to, onClick }: { icon: LucideIcon; label: string; to?: string; onClick?: () => void }) {
  const body = <><span className="set-ic"><Icon size={20} aria-hidden /></span><span className="grow"><b>{label}</b></span><ChevronRight size={20} aria-hidden className="set-chev" /></>
  return <li>{to ? <Link className="ps-row ac-row" to={to}>{body}</Link> : <button className="ps-row ac-row" onClick={onClick}>{body}</button>}</li>
}

const STATUS_WORD: Record<Status, string> = {
  'up-to-date': 'up to date', restart: 'update ready', 'native-recommended': 'new app available', 'native-required': 'update required', offline: 'offline', unavailable: 'couldn’t check',
}

function StatusLine({ status }: { status: Status | 'checking' | null }) {
  const s = status ?? 'checking'
  const [icon, title, text] = {
    checking: [<Loader2 key="i" size={22} className="spin" />, 'Checking for updates…', 'Asking VYBE’s release service.'],
    'up-to-date': [<CheckCircle2 key="i" size={22} />, 'Up to date', isNative ? 'You have the newest VYBE app and the newest screens.' : 'You have the newest VYBE.'],
    restart: [<Sparkles key="i" size={22} />, 'Update ready', 'A newer VYBE was released. Restart to start using it; no download.'],
    'native-recommended': [<Smartphone key="i" size={22} />, 'New app available', 'A newer Android app is ready. Your current app keeps working.'],
    'native-required': [<AlertTriangle key="i" size={22} />, 'App update required', 'This version of the app is no longer supported.'],
    offline: [<CloudOff key="i" size={22} />, 'You’re offline', 'Couldn’t check for updates. Your version wasn’t verified.'],
    unavailable: [<AlertTriangle key="i" size={22} />, 'Couldn’t check for updates', 'VYBE’s release service didn’t answer, so your version wasn’t verified. Try again in a moment.'],
  }[s]
  return (
    <div className={`ac-state ${s}`} role="status" aria-live="polite">
      <span className="ac-state-i" aria-hidden>{icon}</span>
      <div><b>{title}</b><p>{text}</p></div>
    </div>
  )
}

async function copyDetails(lines: (string | false | null | undefined | '')[]) {
  const text = lines.filter(Boolean).join('\n')
  try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into your message to support.') }
  catch { toast('Couldn’t copy on this device. Tell support your version number instead.') }
}
function Row({ k, v }: { k: string; v: string }) { return <div><dt>{k}</dt><dd>{v}</dd></div> }

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

/** Offering a new Android app: in-app (download, verify, Android's installer) on shell 5+, the browser before that. */
function NativeUpdate({ m, required, reason, installed, details }: { m: ReleaseManifest; required: boolean; reason: string | null; installed: NativeInfo | null; details: Details }) {
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'verified' | 'installing' | 'permission' | 'failed'>('idle')
  const [got, setGot] = useState<{ received: number; total: number } | null>(null)
  const [err, setErr] = useState('')
  const busy = useRef(false)
  const signerOk = !m.signer_sha256 || !details || details.signer === m.signer_sha256
  const canInApp = canSelfInstall(installed?.shell) && m.signed && signerOk
  const download = async () => {
    if (busy.current) return
    busy.current = true; setErr(''); setPhase('downloading'); setGot(null)
    try { await downloadUpdate(m, (received, total) => setGot({ received, total })); setPhase('verified') }
    catch (e) { setErr(errMsg(e)); setPhase('failed') }
    finally { busy.current = false }
  }
  const install = async () => {
    setErr(''); setPhase('installing')
    try { const r = await installUpdate(m); setPhase(r.needsPermission ? 'permission' : 'verified') }
    catch (e) { setErr(errMsg(e)); setPhase('failed') }
  }
  const pct = got && got.total > 0 ? Math.min(100, Math.round((got.received / got.total) * 100)) : null
  return (
    <div className={`ac-native${required ? ' required' : ''}`}>
      <p className="ac-native-h"><b>{required ? 'Update required' : 'New VYBE app'}: {installed?.version ?? 'this app'} → {m.version}</b></p>
      {reason && <p>{required ? reason : `What changes: ${reason}`}</p>}
      <p className="t-meta">{mb(m.apk.size)} · published {new Date(m.published_at).toLocaleDateString()} · installs over this app and keeps you signed in.</p>
      <p className="t-meta">Google Play Protect checks apps installed from outside the Play Store. If it stops this update, tap OK: your current app keeps working, with all your account and content.</p>
      {!signerOk && <p className="error" role="alert">This app was signed with a different key from VYBE’s releases, so Android can’t update it in place. Install from the download page; you may need to remove this copy first.</p>}
      {canInApp ? (
        <>
          {phase === 'idle' && <button className="btn primary" onClick={() => void download()}><DownloadIcon size={18} aria-hidden /> Download new VYBE app</button>}
          {phase === 'downloading' && <div className="ac-prog" role="progressbar" aria-label="Downloading the new app" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
            <div className="ac-bar"><i style={pct != null ? { width: `${pct}%` } : undefined} className={pct == null ? 'indet' : ''} /></div>
            <span className="t-meta">{got ? `${mb(got.received)}${got.total > 0 ? ` of ${mb(got.total)}` : ''}` : 'Starting…'}</span>
            <button className="btn ghost sm" onClick={() => void cancelDownload()}>Stop</button>
          </div>}
          {(phase === 'verified' || phase === 'installing') && <>
            <p className="ac-ok"><ShieldCheck size={18} aria-hidden /> Downloaded and verified: VYBE’s checksum and signing key match.</p>
            <button className="btn primary" disabled={phase === 'installing'} onClick={() => void install()}>{phase === 'installing' ? 'Opening the installer…' : 'Install'}</button>
            <p className="t-meta">Android shows its own install screen; tap Install there. VYBE restarts on the new version.</p>
          </>}
          {phase === 'permission' && <>
            <p>Android needs your OK for VYBE to install updates. Turn on <b>Allow from this source</b>, come back, then tap Install.</p>
            <button className="btn primary" onClick={() => void install()}>Install</button>
          </>}
          {phase === 'failed' && <>
            <p className="error" role="alert">{err || 'The update didn’t download.'}</p>
            <button className="btn" onClick={() => void download()}>Try again</button>
          </>}
        </>
      ) : (
        <>
          <a className="btn primary" href={m.apk.url}><DownloadIcon size={18} aria-hidden /> Download new VYBE app</a>
          <p className="t-meta">{installed && installed.shell >= 3 ? 'This app’s own installer has a fault, fixed in this update. ' : 'This app is too old to install updates by itself. '}The download opens in your browser: open <b>{m.apk.url.split('/').pop()}</b> and tap Install. If Android asks, allow installs from your browser. From the next app on, updates install from here.</p>
        </>
      )}
    </div>
  )
}

function Note({ n, open }: { n: ReleaseNote; open: boolean }) {
  const groups: [string, string[] | undefined][] = [['New', n.features], ['Improved', n.improvements], ['Fixed', n.fixes], ['Security', n.security]]
  return (
    <details className="ac-note" open={open}>
      <summary>
        <span className="ac-note-t"><b>{n.title}</b><span className="t-meta">{new Date(`${n.date}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}{n.pr ? ` · #${n.pr}` : ''} · {n.delivery === 'app' ? 'needs the new app' : n.delivery === 'server' ? 'on VYBE’s servers' : 'arrived by itself'}</span></span>
        <ChevronDown size={18} className="ac-chev" aria-hidden />
      </summary>
      {groups.filter(([, l]) => l?.length).map(([h, l]) => <div key={h} className="ac-note-g"><h3>{h}</h3><ul>{l!.map(x => <li key={x}>{x}</li>)}</ul></div>)}
    </details>
  )
}

/** On the website: the Android app as a download, or VYBE installed from the browser. */
function GetTheApp() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null)
  const [installed, setInstalled] = useState(false)
  const android = /Android/i.test(navigator.userAgent)
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  useEffect(() => {
    const onPrompt = (e: Event) => { e.preventDefault(); setPrompt(e as InstallPrompt) }
    const onInstalled = () => { setInstalled(true); setPrompt(null) }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    if (matchMedia('(display-mode: standalone)').matches) setInstalled(true)
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled) }
  }, [])
  const install = async () => { if (!prompt) return; await prompt.prompt(); const r = await prompt.userChoice; if (r.outcome === 'accepted') setInstalled(true); setPrompt(null) }
  return (
    <>
      <section className={`dl-card${android ? ' first' : ''}`} aria-labelledby="dl-android">
        <Smartphone size={28} aria-hidden />
        <h2 id="dl-android">Android</h2>
        <p>Download the app in Chrome (or any browser) and open the file to install it. It updates itself after that.</p>
        <a className="btn primary lg" href={APK_URL} download><DownloadIcon size={18} aria-hidden /> Download for Android</a>
        <ol className="dl-steps">
          <li>Tap <b>Download for Android</b>. If Chrome asks, choose <b>Download anyway</b>.</li>
          <li>Open the downloaded <b>vybe.apk</b> and tap <b>Install</b>. The first time, Android asks you to allow installs from Chrome: turn it on and go back.</li>
          <li>Already have VYBE? It installs over it and keeps you signed in.</li>
        </ol>
      </section>
      <section className="dl-card" aria-labelledby="dl-web">
        <MonitorSmartphone size={28} aria-hidden />
        <h2 id="dl-web">{ios ? 'iPhone and iPad' : 'Install from your browser'}</h2>
        {installed ? <p>VYBE is installed on this device. Open it from your home screen or app list.</p>
          : prompt ? <>
            <p>Add VYBE to this {android || ios ? 'phone' : 'computer'} as an app: its own icon, full screen, no browser bar.</p>
            <button className="btn lg" onClick={() => void install()}><DownloadIcon size={18} aria-hidden /> Install VYBE</button>
          </>
          : ios ? <p>In Safari, tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</p>
          : <p>In Chrome, open the menu (⋮) and choose <b>Install app</b> or <b>Add to Home screen</b>.</p>}
      </section>
    </>
  )
}

const MyRequests = lazy(() => import('../components/MyRequests'))

/**
 * Report a problem / contact support: goes to VYBE's staff (app_problem_reports, migration 109). App details are attached
 * only if the person ticks the box, and the list of exactly what is sent is shown next to it. Never tokens or account data.
 */
function ReportProblem({ kind: start, info, details, onClose }: { kind: 'problem' | 'question'; info: NativeInfo | null; details: Details; onClose: () => void }) {
  const { uid } = useAuth()
  const st = updateStore.get()
  const [kind, setKind] = useState(start)
  const [body, setBody] = useState('')
  const [attach, setAttach] = useState(true)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<string | null>(null)
  const conn = (navigator as { connection?: { effectiveType?: string } }).connection?.effectiveType
  const diag: Record<string, string | number | null> = {
    platform: isNative ? 'android-app' : 'web', app_version: info?.version ?? null, app_build: info?.build ?? null, native_shell: info?.shell ?? null,
    os_version: details?.osVersion ?? null, web_build: __BUILD_ID__, channel: 'production', last_check: st.lastStatus, last_check_at: st.lastCheckAt ? new Date(st.lastCheckAt).toISOString() : null,
    network: conn ?? null, screen: 'app-centre',
  }
  const shown = Object.entries(diag).filter(([, v]) => v != null)
  const send = async () => {
    if (!uid || busy || body.trim().length < 5) return
    setBusy(true)
    const { data, error } = await supabase.from('app_problem_reports').insert({ kind, body: body.trim(), diagnostics: attach ? Object.fromEntries(shown) : null }).select('id').single()
    setBusy(false)
    if (error) { toast(/app_problem_reports|schema cache|relation/i.test(error.message) ? 'Reporting isn’t switched on yet. Please try again later.' : errMsg(error)); return }
    setSent(String(data?.id ?? 'sent'))
  }
  return (
    <Sheet title={kind === 'problem' ? 'Report a problem' : 'Contact support'} onClose={onClose}>
      {!uid ? <p>Please <Link to="/app">sign in to VYBE</Link> first, so the team can reply to you.</p>
        : sent ? <div className="stack" style={{ gap: 10 }}>
          <p className="ac-ok"><CheckCircle2 size={18} aria-hidden /> Sent to the VYBE team. You’ll find it, and the answer, under Your requests.</p>
          <button className="btn" onClick={onClose}>Done</button>
        </div>
        : <div className="stack" style={{ gap: 12 }}>
          <div className="ac-seg" role="radiogroup" aria-label="What is it about">
            <button role="radio" aria-checked={kind === 'problem'} onClick={() => setKind('problem')}>Something’s wrong</button>
            <button role="radio" aria-checked={kind === 'question'} onClick={() => setKind('question')}>A question</button>
          </div>
          <textarea className="textarea" rows={5} maxLength={2000} aria-label="Describe it" placeholder={kind === 'problem' ? 'What happened, and what did you expect?' : 'How can the team help?'} value={body} onChange={e => setBody(e.target.value)} />
          <label className="ac-check"><input type="checkbox" checked={attach} onChange={e => setAttach(e.target.checked)} /> <span>Attach app details to help fix it</span></label>
          {attach && <p className="t-meta">Sent: {shown.map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ')}. Never your messages, account details or sign-in.</p>}
          <button className="btn primary" disabled={busy || body.trim().length < 5} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</button>
        </div>}
    </Sheet>
  )
}
