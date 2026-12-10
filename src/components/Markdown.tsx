import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

/**
 * A small renderer for VYBE's own legal texts (docs/legal/*.md): headings, paragraphs, lists, tables, quotes, bold and
 * links. Everything is rendered as React text (never as HTML), so the text cannot inject markup.
 */
function inline(s: string, key = 0): ReactNode[] {
  const out: ReactNode[] = []
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0, m: RegExpExecArray | null, k = key
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index))
    if (m[1]) out.push(<strong key={k++}>{m[1]}</strong>)
    else {
      const href = m[3]
      out.push(href.startsWith('/') ? <Link key={k++} to={href}>{m[2]}</Link>
        : /^https:\/\//.test(href) ? <a key={k++} href={href} target="_blank" rel="noopener noreferrer">{m[2]}</a> : m[2])
    }
    last = re.lastIndex
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)

export default function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n')
  const blocks: ReactNode[] = []
  let i = 0, k = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!l.trim()) { i++; continue }
    const h = /^(#{1,3})\s+(.*)$/.exec(l)
    if (h) {
      const lvl = h[1].length, t = h[2]
      blocks.push(lvl === 1 ? <h1 key={k++} className="t-title">{t}</h1> : lvl === 2 ? <h2 key={k++} id={slug(t)} className="t-section md-h2">{inline(t)}</h2> : <h3 key={k++} className="md-h3">{inline(t)}</h3>)
      i++; continue
    }
    if (l.startsWith('>')) {
      const q: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) q.push(lines[i++].replace(/^>\s?/, ''))
      blocks.push(<p key={k++} className="notice">{inline(q.join(' '))}</p>); continue
    }
    if (l.startsWith('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].startsWith('|')) { const r = lines[i++]; if (!/^\|[\s|:-]+\|$/.test(r)) rows.push(r.slice(1, -1).split('|').map(c => c.trim())) }
      const [head, ...body] = rows
      blocks.push(<div key={k++} className="md-table-wrap"><table className="md-table"><thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
        <tbody>{body.map((r, j) => <tr key={j}>{r.map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody></table></div>); continue
    }
    if (/^(-|\d+\.)\s/.test(l)) {
      const ordered = /^\d+\./.test(l), items: string[] = []
      while (i < lines.length && /^(-|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^(-|\d+\.)\s+/, ''))
      const li = items.map((t, j) => <li key={j}>{inline(t)}</li>)
      blocks.push(ordered ? <ol key={k++} className="md-list">{li}</ol> : <ul key={k++} className="md-list">{li}</ul>); continue
    }
    const p: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|>|\||-\s|\d+\.\s)/.test(lines[i])) p.push(lines[i++])
    blocks.push(<p key={k++} className="t-support md-p">{inline(p.join(' '))}</p>)
  }
  return <Fragment>{blocks}</Fragment>
}
