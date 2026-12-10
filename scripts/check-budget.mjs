// Performance budget (Phase 2 regression guard). Run after `npm run build`.
// Fails when the code a member must download before the app can start (the entry script, everything index.html preloads,
// and its stylesheets, gzipped) grows past the budget, or when any single lazily loaded file grows past its own limit.
// The budgets are the measured sizes when this check was added plus some headroom; raise them on purpose, never quietly.
import { readFileSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const BUDGET = { criticalKb: 270, chunkKb: 200 }          // gzipped KB
// Big libraries that are only loaded on demand (video player, live/calls, maps, …) and are allowed past chunkKb.
const KNOWN_LARGE = /^(hls|livekit|maplibre|pdf|qr|zxing|tesseract|three|ort|onnx)/i

const dist = new URL('../dist/', import.meta.url)
const html = readFileSync(new URL('index.html', dist), 'utf8')
const refs = new Set([
  ...[...html.matchAll(/<script[^>]+src="\/(assets\/[^"]+\.js)"/g)].map(m => m[1]),
  ...[...html.matchAll(/rel="modulepreload"[^>]*href="\/(assets\/[^"]+\.js)"/g)].map(m => m[1]),
  ...[...html.matchAll(/rel="stylesheet"[^>]*href="\/(assets\/[^"]+\.css)"/g)].map(m => m[1]),
])
const gz = f => gzipSync(readFileSync(new URL(f, dist)), { level: 9 }).length / 1024
let critical = 0
const rows = [...refs].map(f => { const kb = gz(f); critical += kb; return [f, kb] }).sort((a, b) => b[1] - a[1])
console.log(`Critical path: ${critical.toFixed(1)} KB gz in ${refs.size} files (budget ${BUDGET.criticalKb} KB)`)
for (const [f, kb] of rows.slice(0, 6)) console.log(`  ${kb.toFixed(1).padStart(6)} KB  ${f}`)
const big = readdirSync(new URL('assets/', dist)).filter(f => f.endsWith('.js') && !KNOWN_LARGE.test(f))
  .map(f => [f, gz(`assets/${f}`)]).filter(([, kb]) => kb > BUDGET.chunkKb)
let failed = false
if (critical > BUDGET.criticalKb) { console.error(`✗ The start-up download is ${critical.toFixed(1)} KB gz, over the ${BUDGET.criticalKb} KB budget.`); failed = true }
for (const [f, kb] of big) { console.error(`✗ ${f} is ${kb.toFixed(1)} KB gz, over the ${BUDGET.chunkKb} KB per-file budget.`); failed = true }
if (failed) process.exit(1)
console.log('✓ Within the performance budget')
