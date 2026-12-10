// Prerenders the public landing page into dist/index.html after `vite build`, so crawlers, link previews and visitors
// without JavaScript get the real page text instead of an empty <div id="root">.
//
// The markup goes in <div id="prerender"> just before #root. It is not hydrated: the app renders into #root as before and
// Landing removes #prerender in a layout effect, before the first paint. On every other route the inline script in
// index.html marks the route so the CSS there hides #prerender before it is ever shown.
//
// Usage: node scripts/prerender-landing.mjs   (run by `npm run build`; needs dist/ from vite build)
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom/server.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = `${root}dist/index.html`
const MARK = '<div id="root"></div>'

// The markup is never hydrated, so React's warning that layout effects don't run on the server does not apply here.
const consoleError = console.error
console.error = (msg, ...rest) => { if (!String(msg).includes('useLayoutEffect does nothing on the server')) consoleError(msg, ...rest) }

const vite = await createServer({ root, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false } })
let body
try {
  const { LandingView } = await vite.ssrLoadModule('/src/pages/landing/LandingView.tsx')
  // hero: null renders the local fallback art. The published CMS hero loads in the browser, as it always has.
  body = renderToString(React.createElement(StaticRouter, { location: '/' }, React.createElement(LandingView, { hero: null })))
} finally {
  await vite.close()
}

let html = readFileSync(out, 'utf8')
if (!html.includes(MARK)) throw new Error(`prerender: ${MARK} not found in dist/index.html`)
if (html.includes('id="prerender"')) throw new Error('prerender: dist/index.html is already prerendered')

// Link the landing stylesheet so the prerendered markup is styled before the app's JavaScript arrives.
const assets = readdirSync(`${root}dist/assets`)
const css = assets.filter(f => /^Landing-.*\.css$/.test(f))
if (css.length !== 1) throw new Error(`prerender: expected one Landing-*.css in dist/assets, found ${css.length}`)
const font = assets.find(f => /^bricolage-grotesque-latin-wght-normal-.*\.woff2$/.test(f))
const links = [
  font && `<link rel="preload" href="/assets/${font}" as="font" type="font/woff2" crossorigin />`,
  `<link rel="stylesheet" href="/assets/${css[0]}" />`,
].filter(Boolean).join('\n    ')
html = html.replace('</head>', `    ${links}\n  </head>`)
html = html.replace(MARK, `<div id="prerender">${body}</div>\n    ${MARK}`)
writeFileSync(out, html)
console.log(`✓ prerendered / (${(body.length / 1024).toFixed(1)} KB of markup, ${css[0]})`)
process.exit(0) // an imported module (the Supabase client) keeps timers alive; nothing else is pending
