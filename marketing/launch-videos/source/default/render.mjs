// Renders index.html frame by frame: each frame is window.render(t) at t = i/30.
// Usage: node render.mjs <outDir> [comma-separated times for stills | "all"]
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'scenes.json'), 'utf8'));
const out = process.argv[2]; const which = process.argv[3] || 'all';
fs.mkdirSync(out, { recursive: true });
const FPS = 30, N = 600;
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--allow-file-access-from-files'] });
const pg = await (await b.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })).newPage();
await pg.addInitScript(c => { window.SCREENS = c.screens; window.TAPS = c.taps; window.S5 = c.s5; window.S5Y = c.s5y; }, cfg);
await pg.goto('file://' + path.join(here, 'index.html'));
await pg.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))); });
const bad = await pg.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.src));
if (bad.length) { console.error('missing images', bad); process.exit(1); }
const frames = which === 'all' ? [...Array(N).keys()] : which.split(',').map(s => Math.round(parseFloat(s) * FPS));
for (const i of frames) {
  await pg.evaluate(t => window.render(t), i / FPS);
  const name = which === 'all' ? `f${String(i).padStart(4, '0')}.png` : `t${(i / FPS).toFixed(2)}.png`;
  await pg.screenshot({ path: path.join(out, name), type: 'png' });
}
await b.close();
console.log('rendered', frames.length);
