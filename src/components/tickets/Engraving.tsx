import { useId, useMemo } from 'react'

/**
 * Security engraving, as on banknotes: rosettes and interfering waves worked out from a seed, so every ticket type has a
 * pattern of its own that is the same wherever it is shown. Decorative only; entry is checked by the signed code.
 */
export const seedOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }

function rosette(cx: number, cy: number, r: number, petals: number, rings: number, twist: number) {
  let d = ''
  for (let i = 0; i < rings; i++) {
    const base = r - i * (r / (rings + 2)), amp = base * 0.17
    for (let s = 0; s <= 240; s++) {
      const a = (s / 240) * Math.PI * 2, rr = base + amp * Math.cos(petals * a + i * twist)
      d += `${s ? 'L' : 'M'}${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`
    }
  }
  return d
}
function waves(seed: number, lines: number, w: number, h: number) {
  const f = 34 + (seed % 23), g = 97 + ((seed >>> 5) % 61), p = (seed >>> 11) % 7
  let d = ''
  for (let i = 0; i < lines; i++) for (let x = 0; x <= w; x += 4) {
    const y = (h / (lines - 1)) * i + 13 * Math.sin(x / f + i * 0.42 + p) * Math.sin(x / g + p)
    d += `${x ? 'L' : 'M'}${x} ${y.toFixed(1)}`
  }
  return d
}

export function Engraving({ seed, rosetteAt = 34 }: { seed: string; rosetteAt?: number }) {
  const id = useId()
  const p = useMemo(() => {
    const n = seedOf(seed), petals = 9 + (n % 8), twist = 0.35 + ((n >>> 7) % 40) / 100
    return { waves: waves(n, 17, 400, 120), seal: rosette(rosetteAt, 60, 40, petals, 6, twist), far: rosette(372, 8 + (n % 30), 74, petals + 3, 9, twist * 0.7) }
  }, [seed, rosetteAt])
  return (
    <svg className="eng" viewBox="0 0 400 120" preserveAspectRatio="xMinYMid slice" aria-hidden focusable="false">
      <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="400" y2="120">
        <stop offset="0" style={{ stopColor: 'var(--tk-m1)' }} /><stop offset=".5" style={{ stopColor: 'var(--tk-m2)' }} /><stop offset="1" style={{ stopColor: 'var(--tk-m1)' }} />
      </linearGradient></defs>
      <g fill="none" stroke={`url(#${id})`}>
        <path className="eng-waves" d={p.waves} strokeWidth=".35" />
        <path className="eng-far" d={p.far} strokeWidth=".35" />
        <path className="eng-seal" d={p.seal} strokeWidth=".45" />
      </g>
    </svg>
  )
}
