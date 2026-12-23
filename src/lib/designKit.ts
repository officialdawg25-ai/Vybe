/**
 * Brand Studio's drawing engine: posts, stories, flyers, cover art, banners and business cards, composed on a canvas in
 * the creator's own colours, fonts and logo. Everything is drawn on this device; nothing is sent anywhere until the
 * creator chooses to use it.
 */
export type TemplateId = 'post' | 'story' | 'flyer' | 'cover' | 'banner' | 'card'
export type LayoutId = 'poster' | 'split' | 'frame'
export const TEMPLATES: { id: TemplateId; label: string; sub: string; w: number; h: number }[] = [
  { id: 'post', label: 'Post', sub: 'Square', w: 1080, h: 1080 },
  { id: 'story', label: 'Story', sub: 'Full screen', w: 1080, h: 1920 },
  { id: 'flyer', label: 'Gig flyer', sub: 'Date and venue', w: 1080, h: 1350 },
  { id: 'cover', label: 'Cover art', sub: 'For releases', w: 2000, h: 2000 },
  { id: 'banner', label: 'Banner', sub: 'Wide header', w: 1600, h: 900 },
  { id: 'card', label: 'Business card', sub: 'With your QR', w: 1050, h: 600 },
]
export const LAYOUTS: [LayoutId, string][] = [['poster', 'Poster'], ['split', 'Split'], ['frame', 'Frame']]

export interface Design {
  template: TemplateId; layout: LayoutId
  headline: string; sub: string; detail: string; name: string
  ink: string; paper: string
  headingFont: string; bodyFont: string
  photo: CanvasImageSource & { width: number; height: number } | null
  logo: CanvasImageSource & { width: number; height: number } | null
  qr: HTMLCanvasElement | null
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const lum = (hex: string) => { const [r, g, b] = rgb(hex).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
/** WCAG contrast ratio of two #rrggbb colours (1 to 21). */
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
/** The text colour that reads best on a background. */
export const readable = (bg: string) => (contrast(bg, '#ffffff') >= contrast(bg, '#111111') ? '#ffffff' : '#111111')

function lines(g: CanvasRenderingContext2D, text: string, max: number, limit: number) {
  const out: string[] = []
  for (const para of text.split('\n')) {
    let cur = ''
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? `${cur} ${w}` : w
      if (g.measureText(t).width > max && cur) { out.push(cur); cur = w } else cur = t
    }
    if (cur) out.push(cur)
  }
  return out.slice(0, limit)
}

/** Draws text that shrinks until it fits its box; returns the height used. */
function block(g: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, size: number, font: string, weight: number, limit: number) {
  if (!text.trim()) return 0
  let s = size, out: string[] = []
  for (; s > size * 0.45; s -= 4) {
    g.font = `${weight} ${s}px ${font}`
    out = lines(g, text, max, 99)
    if (out.length <= limit && out.every(l => g.measureText(l).width <= max)) break
  }
  out = out.slice(0, limit)
  out.forEach((l, i) => g.fillText(l, x, y + i * s * 1.12, max))
  return out.length * s * 1.12
}

function fill(g: CanvasRenderingContext2D, img: NonNullable<Design['photo']>, x: number, y: number, w: number, h: number) {
  const k = Math.max(w / img.width, h / img.height), sw = w / k, sh = h / k
  g.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h)
}

function logoAt(g: CanvasRenderingContext2D, d: Design, x: number, y: number, size: number) {
  if (!d.logo) return
  g.save(); g.beginPath(); g.roundRect(x, y, size, size, size * 0.22); g.clip()
  fill(g, d.logo, x, y, size, size); g.restore()
}

/** A gradient stands in for a photo, so a design looks finished before one is chosen. */
function art(g: CanvasRenderingContext2D, d: Design, x: number, y: number, w: number, h: number) {
  if (d.photo) return fill(g, d.photo, x, y, w, h)
  const grad = g.createLinearGradient(x, y, x + w, y + h)
  grad.addColorStop(0, d.ink); grad.addColorStop(1, d.paper)
  g.fillStyle = grad; g.fillRect(x, y, w, h)
  g.save(); g.globalAlpha = 0.16; g.fillStyle = '#ffffff'
  for (const [cx, cy, r] of [[0.78, 0.22, 0.34], [0.16, 0.74, 0.22]]) { g.beginPath(); g.arc(x + w * cx, y + h * cy, Math.min(w, h) * r, 0, Math.PI * 2); g.fill() }
  g.restore()
}

export function drawDesign(canvas: HTMLCanvasElement, d: Design) {
  const t = TEMPLATES.find(x => x.id === d.template)!
  canvas.width = t.w; canvas.height = t.h
  const g = canvas.getContext('2d')
  if (!g) return
  const { w, h } = t, u = Math.min(w, h) / 100, m = u * 7
  g.textBaseline = 'top'; g.textAlign = 'left'
  g.fillStyle = d.paper; g.fillRect(0, 0, w, h)

  if (d.template === 'card') {
    g.fillStyle = d.ink; g.fillRect(0, 0, u * 3, h)
    logoAt(g, d, m * 1.6, m, u * 22)
    g.fillStyle = readable(d.paper)
    let y = d.logo ? m + u * 28 : m + u * 6
    const max = w - (d.qr ? u * 48 : 0) - m * 2.6
    y += block(g, d.headline || d.name, m * 1.6, y, max, u * 13, d.headingFont, 800, 2) + u * 2
    y += block(g, d.sub, m * 1.6, y, max, u * 7, d.bodyFont, 500, 2) + u * 2
    block(g, d.detail, m * 1.6, y, max, u * 5.5, d.bodyFont, 500, 2)
    if (d.qr) { const s = u * 40; g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(w - s - m, (h - s) / 2, s, s, u * 3); g.fill(); g.drawImage(d.qr, w - s - m + u * 2, (h - s) / 2 + u * 2, s - u * 4, s - u * 4) }
    return
  }

  const wide = w > h
  if (d.layout === 'poster') {
    art(g, d, 0, 0, w, h)
    const shade = g.createLinearGradient(0, h * 0.3, 0, h)
    shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, 'rgba(0,0,0,.82)')
    g.fillStyle = shade; g.fillRect(0, 0, w, h)
    logoAt(g, d, m, m, u * 13)
    // Laid out from the bottom up, so the text block always sits on the shade.
    g.fillStyle = '#ffffff'
    const rows = (d.detail ? u * 8 : 0) + (d.sub ? u * 9 : 0)
    let y = h - m - rows - u * 26
    g.fillStyle = d.paper; g.fillRect(m, y - u * 3, u * 14, u * 1.2)
    g.fillStyle = '#ffffff'
    y += block(g, d.headline, m, y, w - m * 2, u * 12, d.headingFont, 800, 2) + u * 2
    y += block(g, d.sub, m, y, w - m * 2, u * 5.4, d.bodyFont, 600, 2) + u * 1.5
    block(g, d.detail, m, y, w - m * 2, u * 4.2, d.bodyFont, 500, 2)
  } else if (d.layout === 'split') {
    const pw = wide ? w * 0.55 : w, ph = wide ? h : h * 0.56
    art(g, d, 0, 0, pw, ph)
    const x = wide ? pw + m : m, max = wide ? w - pw - m * 2 : w - m * 2
    let y = wide ? m * 1.4 : ph + m * 0.8
    g.fillStyle = readable(d.paper)
    y += block(g, d.headline, x, y, max, u * 11, d.headingFont, 800, 3) + u * 3
    y += block(g, d.sub, x, y, max, u * 5.2, d.bodyFont, 600, 3) + u * 2
    block(g, d.detail, x, y, max, u * 4, d.bodyFont, 500, 3)
    logoAt(g, d, w - m - u * 11, h - m - u * 11, u * 11)
  } else {
    g.strokeStyle = d.ink; g.lineWidth = u * 1.2; g.strokeRect(m / 2, m / 2, w - m, h - m)
    g.textAlign = 'center'; g.fillStyle = readable(d.paper)
    let y = m * 1.5
    y += block(g, d.headline, w / 2, y, w - m * 3, u * 10.5, d.headingFont, 800, 2) + u * 3
    const reserve = u * (d.detail ? 22 : 14)
    const ph = Math.max(0, h - y - reserve - m), pw = w - m * 3
    if (ph > u * 10) { g.save(); g.beginPath(); g.roundRect(m * 1.5, y, pw, ph, u * 3); g.clip(); art(g, d, m * 1.5, y, pw, ph); g.restore() }
    y += ph + u * 3
    g.fillStyle = readable(d.paper)
    y += block(g, d.sub, w / 2, y, w - m * 3, u * 5, d.bodyFont, 700, 1) + u * 1.5
    block(g, d.detail, w / 2, y, w - m * 3, u * 3.8, d.bodyFont, 500, 2)
    logoAt(g, d, m, m, u * 9)
  }
}

/** The main colours of a picture, most common first (for building a palette from a logo). */
export function paletteFrom(pixels: Uint8ClampedArray, max = 5): string[] {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 200) continue
    const key = ((pixels[i] >> 5) << 6) | ((pixels[i + 1] >> 5) << 3) | (pixels[i + 2] >> 5)
    const b = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 }
    b.n++; b.r += pixels[i]; b.g += pixels[i + 1]; b.b += pixels[i + 2]
    buckets.set(key, b)
  }
  const out: string[] = []
  for (const b of [...buckets.values()].sort((x, y) => y.n - x.n)) {
    const c = [b.r, b.g, b.b].map(v => Math.round(v / b.n))
    if (out.some(o => rgb(o).reduce((s, v, i) => s + Math.abs(v - c[i]), 0) < 80)) continue
    out.push('#' + c.map(v => v.toString(16).padStart(2, '0')).join(''))
    if (out.length >= max) break
  }
  return out
}

/** Saves through the device's share sheet where it takes files (phones), otherwise downloads. */
export async function exportImage(canvas: HTMLCanvasElement, name: string): Promise<File> {
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('Could not make the picture'))), 'image/png'))
  return new File([blob], `${name}.png`, { type: 'image/png' })
}
export async function saveFile(file: File) {
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ files: [file] }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
  }
  const url = URL.createObjectURL(file), a = document.createElement('a')
  a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
