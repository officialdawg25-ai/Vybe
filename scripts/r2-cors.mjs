// Makes sure the app may upload to and read from VYBE's R2 buckets in the browser (CORS). Without these rules every
// picture, sound and chat-file upload is refused by R2 before it starts. Rules already on a bucket are kept; VYBE's rule
// is added only when no rule already allows the app's origins to PUT.
// Env: CF_ACCOUNT, CF_TOKEN (an API token with R2 edit), optional APP_ORIGIN. Usage: node scripts/r2-cors.mjs [--check]
const { CF_ACCOUNT, CF_TOKEN, APP_ORIGIN } = process.env
if (!CF_ACCOUNT || !CF_TOKEN) { console.error('CF_ACCOUNT and CF_TOKEN are required'); process.exit(1) }
const check = process.argv.includes('--check')
const BUCKETS = ['vybe-private-media', 'vybe-public-media']
const origins = [...new Set(['https://vybe.officialdawg25.workers.dev', APP_ORIGIN].filter(o => o && /^https:\/\/[a-z0-9.-]+$/.test(o)))]
const api = (b, init = {}) => fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/r2/buckets/${b}/cors`,
  { ...init, headers: { authorization: `Bearer ${CF_TOKEN}`, 'content-type': 'application/json' } })
const rule = { id: 'vybe-app', allowed: { origins, methods: ['GET', 'PUT', 'HEAD'], headers: ['content-type', 'range'] }, exposeHeaders: ['ETag', 'Content-Length', 'Content-Range'], maxAgeSeconds: 3600 }

let bad = false
for (const b of BUCKETS) {
  const g = await api(b)
  const body = await g.json().catch(() => ({}))
  const missing = body?.errors?.some(e => e.code === 10059)
  if (!g.ok && !missing) { console.log(`${b}: could not read the rules (${g.status}) ${JSON.stringify(body?.errors ?? [])}`); bad = true; continue }
  const rules = (body?.result?.rules ?? []).filter(r => r.id !== 'vybe-app')
  const covered = rules.some(r => r.allowed?.methods?.includes('PUT') && origins.every(o => r.allowed?.origins?.includes(o) || r.allowed?.origins?.includes('*')))
  const ours = (body?.result?.rules ?? []).find(r => r.id === 'vybe-app')
  const same = ours && JSON.stringify(ours.allowed?.origins?.slice().sort()) === JSON.stringify(origins.slice().sort())
  if (covered || same) { console.log(`${b}: browser uploads allowed for ${origins.join(', ')}`); continue }
  if (check) { console.log(`${b}: NO rule lets the app upload`); bad = true; continue }
  const p = await api(b, { method: 'PUT', body: JSON.stringify({ rules: [...rules, rule] }) })
  const pr = await p.json().catch(() => ({}))
  if (p.ok && pr.success !== false) console.log(`${b}: added the app's upload rule (${origins.join(', ')}); ${rules.length} existing rule(s) kept`)
  else { console.log(`${b}: could not save the rule (${p.status}) ${JSON.stringify(pr?.errors ?? [])}`); bad = true }
}
process.exit(bad ? 1 : 0)
