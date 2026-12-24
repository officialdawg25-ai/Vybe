import { money } from '../../lib/tickets'
import { useSigned } from '../../ui'
import { Image as ImageIcon } from 'lucide-react'

export function Thumb({ path, alt }: { path?: string | null; alt: string }) {
  const url = useSigned(path ?? null)
  return <span className="os-thumb">{url ? <img src={url} alt={alt} loading="lazy" decoding="async" /> : <ImageIcon size={22} aria-hidden />}</span>
}
export const price = (cents: number | null) => (cents == null ? 'Price on request' : cents === 0 ? 'Free' : money(cents))
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const NeedsUpdate = () => <p className="notice" role="status">This section needs the latest database update.</p>
