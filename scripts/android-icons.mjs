// Renders the Android launcher icons and splash screens from public/brand/vybe-mark.svg (run after changing the mark):
//   CHROMIUM_PATH=... node scripts/android-icons.mjs
import { chromium } from 'playwright'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const svg = readFileSync('public/brand/vybe-mark.svg', 'utf8')
const res = 'android/app/src/main/res'
const sizes = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const page = await b.newPage()
const render = async (file, w, h, { bg = 'transparent', mark = 0.5, round = false } = {}) => {
  await page.setViewportSize({ width: w, height: h })
  await page.setContent(`<html><body style="margin:0;width:${w}px;height:${h}px;display:grid;place-items:center;background:transparent">
    <div style="width:${w}px;height:${h}px;display:grid;place-items:center;background:${bg};border-radius:${round ? '50%' : '0'}">
    <div style="width:${Math.min(w, h) * mark}px">${svg.replace('<svg ', '<svg style="width:100%;height:auto;display:block" ')}</div></div></body></html>`)
  await page.screenshot({ path: file, omitBackground: true })
}
for (const [d, s] of Object.entries(sizes)) {
  await render(`${res}/mipmap-${d}/ic_launcher_foreground.png`, 108 * s, 108 * s, { mark: 0.42 })
  await render(`${res}/mipmap-${d}/ic_launcher.png`, 48 * s, 48 * s, { bg: '#ffffff', mark: 0.62 })
  await render(`${res}/mipmap-${d}/ic_launcher_round.png`, 48 * s, 48 * s, { bg: '#ffffff', mark: 0.58, round: true })
}
for (const dir of readdirSync(res).filter(x => x.startsWith('drawable'))) {
  for (const f of readdirSync(`${res}/${dir}`).filter(x => x === 'splash.png')) {
    const out = execFileSync('python3', ['-c', `import struct;d=open('${res}/${dir}/${f}','rb').read();print(*struct.unpack('>II',d[16:24]))`]).toString().trim().split(' ').map(Number)
    await render(`${res}/${dir}/${f}`, out[0], out[1], { bg: '#ffffff', mark: 0.28 })
  }
}
await b.close()
