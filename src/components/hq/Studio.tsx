import { useCallback, useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { Copy, Download, ImagePlus, Images, Pipette, Upload, Wand2 } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync, useSubmit } from '../../lib/hooks'
import { signedUrl, uploadMedia, validateMedia } from '../../lib/media'
import { FONTS, FONT_STACK, HEX, TONE, addPortfolio, getBrandKit, getCreator, listPortfolio, saveBrandKit, type BrandKit, type Font } from '../../lib/creator'
import { myReleases, updateRelease } from '../../lib/music'
import { PUBLIC_ORIGIN } from '../../lib/native'
import { LAYOUTS, TEMPLATES, contrast, drawDesign, exportImage, paletteFrom, saveFile, type Design, type LayoutId, type TemplateId } from '../../lib/designKit'
import { ErrorState, Field, Spinner, errMsg, toast, useSigned } from '../../ui'
import { Panel } from './parts'

type Kit = Omit<BrandKit, 'user_id'>
const EMPTY_KIT: Kit = { palette: [], heading_font: 'system', body_font: 'system', logo_path: null, tagline: '', tone: [] }
const PRESETS: [string, string[]][] = [['Midnight', ['#0f0b1f', '#8b6cff', '#f4f1ff']], ['Sunset', ['#2b0f1e', '#ff6b4a', '#ffd9a0']], ['Forest', ['#10241b', '#5fbf7f', '#eef7e9']], ['Mono', ['#111111', '#f5f5f5', '#9a9a9a']], ['Electric', ['#05102e', '#00d1ff', '#ff2d95']]]
const TONES = ['bold', 'warm', 'playful', 'refined', 'raw', 'dreamy', 'confident', 'honest']
type Img = HTMLImageElement | ImageBitmap

/** A picture by address, fetched as data so the canvas stays exportable. */
async function loadImage(src: string | Blob): Promise<Img> {
  const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src
  return createImageBitmap(blob)
}

/** Brand Studio: design your own posts, flyers and cover art, and keep the brand they are built from. */
export function Studio() {
  const { uid } = useAuth()
  const kit = useAsync(() => getBrandKit(uid!), [uid])
  const [k, setK] = useState<Kit | null>(null)
  const [view, setView] = useState<'create' | 'kit'>('create')
  useEffect(() => { if (!kit.loading && k === null) setK(kit.data ? { ...kit.data } : { ...EMPTY_KIT }) }, [kit.loading, kit.data, k])
  if (kit.error) return <ErrorState message={kit.error} onRetry={kit.reload} />
  if (kit.loading && !k) return <Spinner />
  if (!k) return <Spinner />
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-seg" role="group" aria-label="Studio area">
        <button type="button" aria-pressed={view === 'create'} onClick={() => setView('create')}><Wand2 size={16} aria-hidden /> Create</button>
        <button type="button" aria-pressed={view === 'kit'} onClick={() => setView('kit')}><Pipette size={16} aria-hidden /> Brand kit</button>
      </div>
      {view === 'create' ? <Create k={k} onKit={() => setView('kit')} /> : <BrandKitEditor k={k} setK={setK} exists={Boolean(kit.data)} onSaved={kit.reload} />}
    </div>
  )
}

function Create({ k, onKit }: { k: Kit; onKit: () => void }) {
  const { uid, profile } = useAuth()
  const name = profile?.display_name || profile?.username || 'Your name'
  const [template, setTemplate] = useState<TemplateId>('post')
  const [layout, setLayout] = useState<LayoutId>('poster')
  const [headline, setHeadline] = useState(name)
  const [sub, setSub] = useState(k.tagline)
  const [detail, setDetail] = useState('')
  const [ink, setInk] = useState(k.palette[0] ?? '#2a1a6e')
  const [paper, setPaper] = useState(k.palette[1] ?? '#f4f1ff')
  const [photo, setPhoto] = useState<Img | null>(null)
  const [logo, setLogo] = useState<Img | null>(null)
  const [qr, setQr] = useState<HTMLCanvasElement | null>(null)
  const [busy, submit] = useSubmit()
  const canvas = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const releases = useAsync(() => myReleases(uid!).catch(() => []), [uid])
  const drafts = (releases.data ?? []).filter(r => r.status === 'draft')
  const [release, setRelease] = useState('')

  useEffect(() => {
    if (!k.logo_path) return setLogo(null)
    let live = true
    signedUrl(k.logo_path).then(u => (u ? loadImage(u) : null)).then(i => { if (live) setLogo(i) }).catch(() => { /* design without it */ })
    return () => { live = false }
  }, [k.logo_path])
  useEffect(() => {
    let live = true
    const c = document.createElement('canvas')
    QRCode.toCanvas(c, `${PUBLIC_ORIGIN}/app/u/${profile?.username ?? ''}?tab=work`, { margin: 0, width: 420 }).then(() => { if (live) setQr(c) }).catch(() => { /* card without it */ })
    return () => { live = false }
  }, [profile?.username])

  const design = useCallback((): Design => ({ template, layout, headline, sub, detail, name, ink, paper, headingFont: FONT_STACK[k.heading_font], bodyFont: FONT_STACK[k.body_font], photo, logo, qr }), [template, layout, headline, sub, detail, name, ink, paper, k.heading_font, k.body_font, photo, logo, qr])
  useEffect(() => { if (canvas.current) drawDesign(canvas.current, design()) }, [design])

  const pick = async (f: File) => {
    if (!f.type.startsWith('image/')) return toast('Choose a picture')
    try { setPhoto(await loadImage(f)) } catch { toast('That picture could not be opened') }
  }
  const png = () => exportImage(canvas.current!, `${headline || name}-${template}`.replace(/[^\w-]+/g, '-').slice(0, 50))
  const save = () => submit(async () => { try { await saveFile(await png()) } catch (e) { toast(errMsg(e)) } })
  const toPortfolio = () => submit(async () => {
    try {
      const up = await uploadMedia(uid!, await png())
      const items = await listPortfolio(uid!).catch(() => [])
      await addPortfolio(uid!, { kind: 'image', media_path: up.path, title: headline.trim() || TEMPLATES.find(t => t.id === template)!.label, description: sub.trim(), discipline: null, visibility: 'public' }, items.length)
      toast('Added to your portfolio')
    } catch (e) { toast(errMsg(e)) }
  })
  const asArtwork = () => submit(async () => {
    try {
      const up = await uploadMedia(uid!, await png())
      await updateRelease(release, { artwork_path: up.path })
      toast('Artwork set on your release')
    } catch (e) { toast(/artwork_path_check/.test(errMsg(e)) ? 'Saving artwork needs database update 119.' : errMsg(e)) }
  })

  return (
    <div className="hq-studio">
      <div className="hq-stage-col">
        <div className="hq-artboard"><canvas ref={canvas} role="img" aria-label={`Preview of your ${TEMPLATES.find(t => t.id === template)!.label.toLowerCase()}: ${headline}`} /></div>
        <div className="row hq-art-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={save}><Download size={16} aria-hidden /> Save image</button>
          <button type="button" className="btn" disabled={busy} onClick={toPortfolio}><Images size={16} aria-hidden /> Add to portfolio</button>
        </div>
        {template === 'cover' && (drafts.length ? (
          <div className="row hq-art-actions">
            <select className="input" aria-label="Release to use this artwork on" value={release} onChange={e => setRelease(e.target.value)}><option value="">Choose a draft release…</option>{drafts.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</select>
            <button type="button" className="btn" disabled={busy || !release} onClick={asArtwork}>Use as artwork</button>
          </div>
        ) : <p className="t-meta">Create a release under Music to set this as its artwork.</p>)}
      </div>

      <div className="stack" style={{ gap: 16, minWidth: 0 }}>
        <div className="hq-tmpl" role="radiogroup" aria-label="What are you making?">
          {TEMPLATES.map(t => (
            <button key={t.id} type="button" role="radio" aria-checked={template === t.id} onClick={() => setTemplate(t.id)}>
              <span className="hq-tmpl-shape" style={{ aspectRatio: `${t.w} / ${t.h}` }} aria-hidden /><b>{t.label}</b><small>{t.sub}</small>
            </button>
          ))}
        </div>
        <Panel id="st-words" title="Words and picture">
          {template !== 'card' && <div className="chips" role="radiogroup" aria-label="Layout">{LAYOUTS.map(([id, l]) => <button key={id} type="button" role="radio" aria-checked={layout === id} className={`chip${layout === id ? ' on' : ''}`} onClick={() => setLayout(id)}>{l}</button>)}</div>}
          <Field id="st-h" label="Headline"><input id="st-h" className="input" maxLength={60} value={headline} onChange={e => setHeadline(e.target.value)} /></Field>
          <Field id="st-s" label={template === 'card' ? 'What you do' : 'Second line'}><input id="st-s" className="input" maxLength={90} value={sub} onChange={e => setSub(e.target.value)} placeholder={template === 'flyer' ? 'Fri 12 March · 20:00' : ''} /></Field>
          <Field id="st-d" label={template === 'flyer' ? 'Venue and price' : 'Small print'}><input id="st-d" className="input" maxLength={120} value={detail} onChange={e => setDetail(e.target.value)} placeholder={template === 'card' ? 'Phone, email or website' : ''} /></Field>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {template !== 'card' && <button type="button" className="btn sm" onClick={() => file.current?.click()}><ImagePlus size={14} aria-hidden /> {photo ? 'Change photo' : 'Add a photo'}</button>}
            {photo && template !== 'card' && <button type="button" className="btn sm ghost" onClick={() => setPhoto(null)}>Remove photo</button>}
            <input ref={file} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f) }} />
          </div>
        </Panel>
        <Panel id="st-col" title="Colours" sub="From your brand kit" action={<button type="button" className="btn sm ghost" onClick={onKit}>Edit kit</button>}>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <label className="hq-colour"><input type="color" value={ink} onChange={e => setInk(e.target.value)} /> Accent</label>
            <label className="hq-colour"><input type="color" value={paper} onChange={e => setPaper(e.target.value)} /> Background</label>
          </div>
          {k.palette.length > 0 && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Your palette">{k.palette.map(c => <button key={c} type="button" className="hq-swatch" style={{ background: c }} aria-label={`Use ${c} as accent`} onClick={() => setInk(c)} />)}</div>}
        </Panel>
      </div>
    </div>
  )
}

function BrandKitEditor({ k, setK, exists, onSaved }: { k: Kit; setK: (k: Kit) => void; exists: boolean; onSaved: () => void }) {
  const { uid, profile } = useAuth()
  const creator = useAsync(() => getCreator(uid!).catch(() => null), [uid])
  const [newColor, setNewColor] = useState('#7c3aed')
  const [toneIn, setToneIn] = useState('')
  const [busy, submit] = useSubmit()
  const [uploading, setUploading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const logo = useSigned(k.logo_path)

  const upload = async (f: File) => {
    const check = validateMedia(f)
    if (!check.ok || check.type !== 'image') return toast(check.ok ? 'Choose a picture for the logo' : check.error)
    setUploading(true)
    try { const r = await uploadMedia(uid!, f); setK({ ...k, logo_path: r.path }) } catch (e) { toast(errMsg(e)) } finally { setUploading(false) }
  }
  const fromLogo = () => submit(async () => {
    try {
      const img = await loadImage(logo!)
      const c = document.createElement('canvas'); c.width = c.height = 64
      const g = c.getContext('2d')!; g.drawImage(img, 0, 0, 64, 64)
      const found = paletteFrom(g.getImageData(0, 0, 64, 64).data)
      if (!found.length) return toast('No clear colours in that logo')
      setK({ ...k, palette: found }); toast('Palette taken from your logo. Save to keep it.')
    } catch { toast('Could not read the logo’s colours') }
  })
  const addTone = (word: string) => { const t = word.trim().toLowerCase(); if (!TONE.test(t)) return toast('Use 2–24 letters'); if (k.tone.length >= 5 || k.tone.includes(t)) return; setK({ ...k, tone: [...k.tone, t] }); setToneIn('') }
  const save = () => submit(async () => {
    try { await saveBrandKit(uid!, k, exists); toast('Brand kit saved'); onSaved() } catch (e) { toast(/logo_path_check/.test(errMsg(e)) ? 'Saving a logo needs database update 119.' : errMsg(e)) }
  })
  const [primary, secondary] = [k.palette[0] ?? '#111111', k.palette[1] ?? '#f5f5f5']
  const ratio = HEX.test(primary) && HEX.test(secondary) ? contrast(primary, secondary) : 21
  const bio = [creator.data?.headline, creator.data?.about, k.tagline && `“${k.tagline}”`].filter(Boolean).join('\n\n')
  const sheet = () => submit(async () => {
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1350
    const g = c.getContext('2d')!
    g.fillStyle = secondary; g.fillRect(0, 0, 1080, 1350); g.fillStyle = primary; g.textBaseline = 'top'
    g.font = `800 72px ${FONT_STACK[k.heading_font]}`; g.fillText(profile?.display_name ?? '', 80, 80, 920)
    g.font = `500 36px ${FONT_STACK[k.body_font]}`; g.fillText(k.tagline, 80, 180, 920)
    if (logo) { try { g.drawImage(await loadImage(logo), 80, 270, 260, 260) } catch { /* sheet without the logo */ } }
    k.palette.forEach((col, i) => { g.fillStyle = col; g.fillRect(80 + i * 155, 600, 140, 140); g.fillStyle = primary; g.font = '600 24px ui-monospace, monospace'; g.fillText(col, 80 + i * 155, 756) })
    g.fillStyle = primary
    g.font = `800 48px ${FONT_STACK[k.heading_font]}`; g.fillText(`Headings · ${FONTS.find(f => f[0] === k.heading_font)?.[1]}`, 80, 860, 920)
    g.font = `500 36px ${FONT_STACK[k.body_font]}`; g.fillText(`Body text · ${FONTS.find(f => f[0] === k.body_font)?.[1]}`, 80, 940, 920)
    if (k.tone.length) g.fillText(`Voice · ${k.tone.join(', ')}`, 80, 1020, 920)
    try { await saveFile(await exportImage(c, 'brand-sheet')) } catch (e) { toast(errMsg(e)) }
  })

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="hq-grid">
        <div className="stack" style={{ gap: 16 }}>
          <Panel id="bk-h" title="Colours" sub="Up to 6. The first two are your main colours.">
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {k.palette.map(c => <button key={c} type="button" className="hq-swatch" style={{ background: c }} aria-label={`Remove colour ${c}`} title={`${c} · tap to remove`} onClick={() => setK({ ...k, palette: k.palette.filter(x => x !== c) })} />)}
              {k.palette.length < 6 && <>
                <input type="color" aria-label="New colour" value={newColor} onChange={e => setNewColor(e.target.value)} className="hq-color" />
                <button type="button" className="btn sm" onClick={() => { const c = newColor.toLowerCase(); if (HEX.test(c) && !k.palette.includes(c)) setK({ ...k, palette: [...k.palette, c] }) }}>Add colour</button>
              </>}
              {logo && <button type="button" className="btn sm ghost" disabled={busy} onClick={fromLogo}><Pipette size={14} aria-hidden /> Take from logo</button>}
            </div>
            <div className="hq-presets" role="group" aria-label="Ready-made palettes">{PRESETS.map(([n, cols]) => (
              <button key={n} type="button" onClick={() => setK({ ...k, palette: cols })}><span aria-hidden>{cols.map(c => <i key={c} style={{ background: c }} />)}</span>{n}</button>
            ))}</div>
            {k.palette.length > 1 && <p className={`hq-contrast${ratio >= 4.5 ? ' ok' : ''}`}>{ratio >= 4.5 ? 'Easy to read' : ratio >= 3 ? 'Readable in large text only' : 'Hard to read'} · contrast {ratio.toFixed(1)}:1 between your main colours</p>}
          </Panel>
          <Panel id="bk-type" title="Type">
            <div className="hq-two">
              <Field id="bk-hf" label="Heading font"><select id="bk-hf" className="input" value={k.heading_font} onChange={e => setK({ ...k, heading_font: e.target.value as Font })}>{FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
              <Field id="bk-bf" label="Body font"><select id="bk-bf" className="input" value={k.body_font} onChange={e => setK({ ...k, body_font: e.target.value as Font })}>{FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            </div>
          </Panel>
          <Panel id="bk-voice" title="Voice">
            <Field id="bk-t" label="Tagline"><input id="bk-t" className="input" maxLength={140} value={k.tagline} onChange={e => setK({ ...k, tagline: e.target.value })} /></Field>
            <div className="chips" role="group" aria-label="Tone of voice">
              {[...k.tone, ...TONES.filter(t => !k.tone.includes(t))].map(t => {
                const on = k.tone.includes(t)
                return <button key={t} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => (on ? setK({ ...k, tone: k.tone.filter(x => x !== t) }) : addTone(t))}>{t}</button>
              })}
            </div>
            {k.tone.length < 5 && <div className="row" style={{ gap: 8 }}>
              <input className="input grow" aria-label="Tone word" placeholder="Your own word" maxLength={24} value={toneIn} onChange={e => setToneIn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addTone(toneIn) } }} />
              <button type="button" className="btn sm" onClick={() => addTone(toneIn)}>Add</button>
            </div>}
          </Panel>
          <Panel id="bk-logo" title="Logo">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn sm" disabled={uploading} onClick={() => file.current?.click()}><Upload size={14} aria-hidden /> {uploading ? 'Uploading…' : k.logo_path ? 'Replace logo' : 'Upload logo'}</button>
              {k.logo_path && <button type="button" className="btn sm ghost" onClick={() => setK({ ...k, logo_path: null })}>Remove</button>}
            </div>
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/avif" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
          </Panel>
          <div><button className="btn primary" disabled={busy || uploading} onClick={save}>Save brand kit</button></div>
        </div>
        <div className="stack" style={{ gap: 16 }}>
          <Panel id="bk-p" title="Preview" sub="The top of your creator page">
            <div className="hq-preview" style={{ background: secondary, color: primary }}>
              {logo ? <img src={logo} alt="Your logo" className="hq-logo" /> : <div className="hq-logo hq-logo-empty" style={{ borderColor: primary }} aria-hidden>{(profile?.display_name ?? '?').slice(0, 1)}</div>}
              <div style={{ fontFamily: FONT_STACK[k.heading_font], fontSize: 26, fontWeight: 800, lineHeight: 1.1 }}>{profile?.display_name}</div>
              <div style={{ fontFamily: FONT_STACK[k.body_font], opacity: 0.85 }}>{k.tagline || 'Your tagline appears here'}</div>
              <div className="row" style={{ gap: 6, marginTop: 6 }}>{k.palette.map(c => <span key={c} className="hq-dot" style={{ background: c }} />)}</div>
            </div>
          </Panel>
          <Panel id="bk-press" title="Press kit" sub="For bookers, blogs and venues">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn sm" disabled={busy} onClick={sheet}><Download size={14} aria-hidden /> Brand sheet</button>
              <button type="button" className="btn sm" disabled={!bio} onClick={() => void navigator.clipboard.writeText(bio).then(() => toast('Bio copied'), () => toast('Could not copy'))}><Copy size={14} aria-hidden /> Copy bio</button>
              <button type="button" className="btn sm" onClick={() => void navigator.clipboard.writeText(`${PUBLIC_ORIGIN}/app/u/${profile?.username}?tab=work`).then(() => toast('Link copied'), () => toast('Could not copy'))}><Copy size={14} aria-hidden /> Copy page link</button>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  )
}
