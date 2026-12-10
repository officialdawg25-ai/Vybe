// node render.mjs <tone> <landscape|vertical> <outDir> [all | comma-separated seconds]
// Each frame is window.render(i/30); fonts and every image are loaded before the first capture.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const [tone, fmt, out, which = 'all'] = process.argv.slice(2);
const [w, h] = fmt === 'vertical' ? [1080, 1920] : [1920, 1080];
fs.mkdirSync(out, { recursive: true });
const FPS = 30, N = 600;
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', args: ['--allow-file-access-from-files'] });
const pg = await (await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })).newPage();
const errs = []; pg.on('pageerror', e => errs.push(e.message));
await pg.goto(`file://${path.join(here, 'comp.html')}?tone=${tone}&fmt=${fmt}`);
await pg.waitForFunction(() => typeof window.render === 'function');
await pg.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; }))); });
const bad = await pg.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.src));
if (bad.length || errs.length) { console.error('problem', bad, errs); process.exit(1); }
const frames = which === 'all' ? [...Array(N).keys()] : which.split(',').map(s => Math.round(parseFloat(s) * FPS));
for (const i of frames) {
  await pg.evaluate(t => window.render(t), i / FPS);
  const name = which === 'all' ? `f${String(i).padStart(4, '0')}.png` : `t${String(i).padStart(3, '0')}.png`;
  await pg.screenshot({ path: path.join(out, name), type: 'png' });
}
if (errs.length) { console.error('page errors', errs); process.exit(1); }
await b.close();
console.log('rendered', tone, fmt, frames.length);
